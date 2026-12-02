"""Outgoing webhooks: the delivery loop and the sender on the wire."""
from datetime import datetime, timedelta, timezone
import functools
import json
import re

from api import affiliate, webhook_http, webhooks
from api.leads import create_lead
from api.tests.integration.webhook_helpers import (
    deliveries,
    endpoint_for,
    fake_resolver,
    outbox,
    tls_receiver,
    tls_sender,
)


def _header(headers, name):
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def test_a_partners_new_lead_reaches_the_receiver_signed(partner_user):
    with tls_receiver() as receiver:
        endpoint = endpoint_for(
            url=f"https://hooks.example.test:{receiver.port}/in",
            events=("lead.created",),
        )
        lead = create_lead(
            partner_user,
            {
                "client_name": "Test Client",
                "client_email": "client@test.pl",
                "company": "Test Co",
                "value": 10000,
            },
        )

        # No HTTP request runs during the partner's write.
        assert receiver.requests == []

        events = outbox()
        assert len(events) == 1
        event = events[0]
        assert event["type"] == "lead.created"
        assert re.fullmatch(r"evt_[0-9a-f]{32}", event["id"])
        assert event["fanned_out_at"] is None
        assert deliveries() == []

        first_tick = webhooks.tick(send=tls_sender(receiver))
        assert first_tick == {
            "fanned_out": 1,
            "claimed": 1,
            "delivered": 1,
            "retrying": 0,
            "failed": 0,
        }

        assert len(receiver.requests) == 1
        method, path, headers, body = receiver.requests[0]
        assert method == "POST"
        assert path == "/in"
        assert _header(headers, "Host") == f"hooks.example.test:{receiver.port}"
        assert _header(headers, "Content-Type") == "application/json"
        assert _header(headers, "User-Agent") == "PartnerType-Webhooks/1"
        assert _header(headers, "PartnerType-Event-Id") == event["id"]
        assert _header(headers, "PartnerType-Event-Type") == "lead.created"
        assert _header(headers, "PartnerType-Delivery-Attempt") == "1"

        assert body == event["body"].encode("utf-8")
        affiliate.verify_signature(
            _header(headers, "PartnerType-Signature"), body, endpoint["secret"],
        )

        payload = json.loads(body.decode("utf-8"))
        assert set(payload.keys()) == {"api_version", "created", "data", "id", "type"}
        assert payload["api_version"] == 1
        assert payload["id"] == event["id"]
        assert payload["type"] == "lead.created"
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", payload["created"])
        assert payload["data"] == {
            "lead_id": lead["id"],
            "partner_id": partner_user["id"],
            "stage": None,
            "registration_status": "pending",
            "source": "partner",
            "value": "10000.00",
            "currency": "PLN",
            "product_id": lead["product_id"],
        }
        assert b"Test Client" not in body
        assert b"client@test.pl" not in body
        assert b"Test Co" not in body

        rows = deliveries()
        assert len(rows) == 1
        assert rows[0]["status"] == "delivered"
        assert rows[0]["attempts"] == 1
        assert rows[0]["last_status"] == 200
        assert rows[0]["last_error"] is None
        assert rows[0]["delivered_at"] is not None

        second_tick = webhooks.tick(send=tls_sender(receiver))
        assert second_tick["claimed"] == 0
        assert len(receiver.requests) == 1


def test_no_endpoint_means_no_event_is_kept(partner_user):
    create_lead(
        partner_user,
        {
            "client_name": "Test Client",
            "client_email": "client@test.pl",
            "company": "Test Co",
            "value": 10000,
        },
    )
    assert outbox() == []
    assert deliveries() == []


def _create_sample_lead(partner_user):
    return create_lead(
        partner_user,
        {
            "client_name": "Test Client",
            "client_email": "client@test.pl",
            "company": "Test Co",
            "value": 10000,
        },
    )


def test_a_name_pointing_at_the_metadata_address_is_never_contacted(partner_user, mocker):
    endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)

    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    resolver = fake_resolver({"hooks.example.test": ["169.254.169.254"]})
    connect_spy = mocker.spy(webhook_http.socket, "create_connection")

    summary = webhooks.tick(
        now=now,
        send=functools.partial(webhook_http.send, resolver=resolver),
    )
    assert summary == {
        "fanned_out": 1,
        "claimed": 1,
        "delivered": 0,
        "retrying": 1,
        "failed": 0,
    }
    assert connect_spy.call_count == 0
    assert resolver.calls == 1

    rows = deliveries()
    assert len(rows) == 1
    assert rows[0]["status"] == "pending"
    assert rows[0]["attempts"] == 1
    assert rows[0]["last_error"] == "blocked_address"
    assert rows[0]["last_status"] is None
    assert rows[0]["next_attempt_at"] == now + timedelta(seconds=60)


def test_one_private_answer_blocks_the_whole_attempt(partner_user, mocker):
    endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)

    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    resolver = fake_resolver({"hooks.example.test": ["93.184.216.34", "10.0.0.5"]})
    connect_spy = mocker.spy(webhook_http.socket, "create_connection")

    summary = webhooks.tick(
        now=now,
        send=functools.partial(webhook_http.send, resolver=resolver),
    )
    assert summary == {
        "fanned_out": 1,
        "claimed": 1,
        "delivered": 0,
        "retrying": 1,
        "failed": 0,
    }
    assert connect_spy.call_count == 0
    assert resolver.calls == 1

    rows = deliveries()
    assert len(rows) == 1
    assert rows[0]["status"] == "pending"
    assert rows[0]["attempts"] == 1
    assert rows[0]["last_error"] == "blocked_address"
    assert rows[0]["last_status"] is None
    assert rows[0]["next_attempt_at"] == now + timedelta(seconds=60)


def test_each_attempt_connects_only_to_the_address_it_vetted(partner_user, mocker):
    with tls_receiver() as receiver:
        endpoint_for(
            url=f"https://hooks.example.test:{receiver.port}/in",
            events=("lead.created",),
        )
        _create_sample_lead(partner_user)

        now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
        blocked_resolver = fake_resolver({"hooks.example.test": ["169.254.169.254"]})
        connect_spy = mocker.spy(webhook_http.socket, "create_connection")

        first = webhooks.tick(
            now=now,
            send=functools.partial(webhook_http.send, resolver=blocked_resolver),
        )
        assert first["retrying"] == 1
        assert connect_spy.call_count == 0
        assert blocked_resolver.calls == 1
        assert receiver.requests == []
        assert receiver.sni == []

        allowed_resolver = fake_resolver({"hooks.example.test": ["127.0.0.1"]})
        second = webhooks.tick(
            now=now + timedelta(seconds=61),
            send=tls_sender(receiver, resolver=allowed_resolver),
        )
        assert second == {
            "fanned_out": 0,
            "claimed": 1,
            "delivered": 1,
            "retrying": 0,
            "failed": 0,
        }
        assert allowed_resolver.calls == 1
        assert connect_spy.call_count == 1
        assert connect_spy.call_args[0][0] == ("127.0.0.1", receiver.port)
        assert receiver.sni == ["hooks.example.test"]
        assert len(receiver.requests) == 1

        rows = deliveries()
        assert len(rows) == 1
        assert rows[0]["status"] == "delivered"
        assert rows[0]["attempts"] == 2
        assert rows[0]["last_status"] == 200
        assert rows[0]["last_error"] is None
