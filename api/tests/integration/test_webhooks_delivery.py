"""Outgoing webhooks: the delivery loop and the sender on the wire."""
from datetime import datetime, timedelta, timezone
import functools
import json
import logging
import re
import threading
import time
from types import SimpleNamespace

import pytest

import server
from api import affiliate, audit, i18n, notifications as notif, webhook_http, webhooks
from api.db import get_conn, run_maintenance
from api.leads import create_lead
from api.postgres import system_context

REAL_NOTIFY_ALL_ADMINS = notif.notify_all_admins
from api.tests.integration.webhook_helpers import (
    deliveries,
    endpoint_for,
    fake_resolver,
    outbox,
    plain_http_receiver,
    recording_sender,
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


def _dummy_sign(body):
    return affiliate.sign("ptwh_test_secret", body, timestamp=1700000000)


@pytest.mark.parametrize(
    "status,location",
    [
        (302, "https://127.0.0.1/"),
        (307, "https://127.0.0.1/other"),
    ],
)
def test_redirect_is_not_followed_and_records_redirect_error(status, location):
    with tls_receiver() as receiver:
        receiver.redirect(status, location)
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
        )
        assert result == webhook_http.SendResult(False, status, "redirect")
        assert result.error in webhook_http.ERRORS
        assert len(receiver.requests) == 1


@pytest.mark.parametrize(
    "status,expected",
    [
        (404, webhook_http.SendResult(False, 404, "http_status")),
        (500, webhook_http.SendResult(False, 500, "http_status")),
        (204, webhook_http.SendResult(True, 204, None)),
    ],
)
def test_status_codes_map_non_2xx_to_http_status_and_204_to_ok(status, expected):
    with tls_receiver() as receiver:
        receiver.respond(status=status)
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
        )
        assert result == expected
        assert result.error is None or result.error in webhook_http.ERRORS
        assert len(receiver.requests) == 1


def test_timeout_aborts_a_slow_receiver_within_deadline():
    with tls_receiver() as receiver:
        receiver.delay(3.0)
        started = time.monotonic()
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
            deadline=1.0,
        )
        elapsed = time.monotonic() - started
        assert result == webhook_http.SendResult(False, None, "timeout")
        assert elapsed < 2.5


def test_drip_headers_timeout_within_total_deadline():
    with tls_receiver() as receiver:
        receiver.drip_headers(interval=0.3, seconds=5.0)
        started = time.monotonic()
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
            deadline=1.0,
        )
        elapsed = time.monotonic() - started
        assert result == webhook_http.SendResult(False, None, "timeout")
        assert elapsed < 2.5


def test_response_cap_stops_reading_a_large_streaming_body():
    with tls_receiver() as receiver:
        receiver.large_body(content_length=10_000_000, chunk_interval=0.05)
        started = time.monotonic()
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
        )
        elapsed = time.monotonic() - started
        assert result == webhook_http.SendResult(True, 200, None)
        assert elapsed < 2.0
        assert receiver.bytes_sent < 65536


def test_tls_rejects_certificate_for_another_hostname():
    with tls_receiver(cert_name="other.example.test") as receiver:
        resolver = fake_resolver({"hooks.example.test": ["127.0.0.1"]})
        result = tls_sender(receiver, resolver=resolver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
        )
        assert result == webhook_http.SendResult(False, None, "tls")
        assert receiver.sni == ["hooks.example.test"]
        assert receiver.requests == []


def test_tls_rejects_self_signed_certificate_under_default_context():
    with tls_receiver(cert_name="hooks.example.test") as receiver:
        resolver = fake_resolver({"hooks.example.test": ["127.0.0.1"]})
        result = webhook_http.send(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
            resolver=resolver,
            policy=lambda ip: ip == "127.0.0.1",
            context=None,
        )
        assert result == webhook_http.SendResult(False, None, "tls")
        assert receiver.requests == []


def test_tls_rejects_plain_http_server():
    with plain_http_receiver() as receiver:
        resolver = fake_resolver({"hooks.example.test": ["127.0.0.1"]})
        result = webhook_http.send(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
            resolver=resolver,
            policy=lambda ip: ip == "127.0.0.1",
        )
        assert result == webhook_http.SendResult(False, None, "tls")


def test_proxy_environment_variables_are_ignored(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9")
    monkeypatch.setenv("https_proxy", "http://127.0.0.1:9")
    monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:9")

    with tls_receiver() as receiver:
        result = tls_sender(receiver)(
            f"https://hooks.example.test:{receiver.port}/in",
            b"{}",
            {},
            _dummy_sign,
        )
        assert result == webhook_http.SendResult(True, 200, None)
        assert len(receiver.requests) == 1


def test_url_path_and_query_never_leak_into_results_or_logs(caplog):
    with caplog.at_level(logging.DEBUG), tls_receiver() as receiver:
        url = f"https://hooks.example.test:{receiver.port}/hook/s3cr3t-path?k=v"
        results = []

        results.append(tls_sender(receiver)(url, b"{}", {}, _dummy_sign))

        receiver.redirect(302, "https://127.0.0.1/")
        results.append(tls_sender(receiver)(url, b"{}", {}, _dummy_sign))

        receiver.respond(status=500)
        results.append(tls_sender(receiver)(url, b"{}", {}, _dummy_sign))

        receiver.delay(2.0)
        results.append(tls_sender(receiver)(url, b"{}", {}, _dummy_sign, deadline=0.5))

        receiver.respond(status=200)
        results.append(
            webhook_http.send(
                url,
                b"{}",
                {},
                _dummy_sign,
                resolver=fake_resolver({"hooks.example.test": ["127.0.0.1"]}),
                policy=lambda ip: ip == "127.0.0.1",
                context=None,
            )
        )
        results.append(
            webhook_http.send(
                url,
                b"{}",
                {},
                _dummy_sign,
                resolver=fake_resolver({"hooks.example.test": ["169.254.169.254"]}),
            )
        )

        for result in results:
            assert result.error is None or result.error in webhook_http.ERRORS
            text = repr(result)
            assert "s3cr3t-path" not in text
            assert "k=v" not in text

        assert "s3cr3t-path" not in caplog.text
        assert "k=v" not in caplog.text
        for record in caplog.records:
            assert "s3cr3t-path" not in record.getMessage()
            assert "k=v" not in record.getMessage()
            assert "s3cr3t-path" not in repr(record.args)
            assert "k=v" not in repr(record.args)


def _endpoint_row(endpoint_id):
    with system_context("test webhook endpoint row"), get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM webhook_endpoints WHERE id = ?",
            (endpoint_id,),
        ).fetchone()
    return dict(row) if row is not None else None


def test_retry_then_success_updates_counters_and_resigns_each_attempt(partner_user, mocker):
    endpoint = endpoint_for(
        url="https://hooks.example.test/in",
        events=("lead.created",),
    )
    _create_sample_lead(partner_user)
    event = outbox()[0]

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    send_500, calls_500 = recording_sender(status=500)
    send_200, calls_200 = recording_sender(status=200)

    mocker.patch("api.affiliate.time.time", return_value=1700000000)
    first = webhooks.tick(now=t0, send=send_500)
    assert first == {
        "fanned_out": 1,
        "claimed": 1,
        "delivered": 0,
        "retrying": 1,
        "failed": 0,
    }

    row = deliveries()[0]
    assert row["status"] == "pending"
    assert row["attempts"] == 1
    assert row["last_status"] == 500
    assert row["last_error"] == "http_status"
    assert row["next_attempt_at"] == t0 + timedelta(seconds=60)
    assert row["locked_until"] is None

    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 1
    assert ep["failing_since"] == t0
    assert ep["last_success_at"] is None

    # A tick before next_attempt_at sends nothing.
    early = webhooks.tick(now=t0 + timedelta(seconds=30), send=send_200)
    assert early["claimed"] == 0
    assert calls_200 == []

    # Next attempt hours later gets a fresh signature timestamp and identical body.
    mocker.patch("api.affiliate.time.time", return_value=1700003600)
    t_ok = t0 + timedelta(seconds=61)
    second = webhooks.tick(now=t_ok, send=send_200)
    assert second == {
        "fanned_out": 0,
        "claimed": 1,
        "delivered": 1,
        "retrying": 0,
        "failed": 0,
    }

    row = deliveries()[0]
    assert row["status"] == "delivered"
    assert row["attempts"] == 2
    assert row["last_status"] == 200
    assert row["last_error"] is None
    assert row["delivered_at"] == t_ok
    assert row["locked_until"] is None

    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 0
    assert ep["failing_since"] is None
    assert ep["last_success_at"] == t_ok

    assert len(calls_500) == 1
    assert len(calls_200) == 1
    first_call, second_call = calls_500[0], calls_200[0]
    assert first_call["body"] == second_call["body"]
    assert first_call["body"] == event["body"].encode("utf-8")
    assert first_call["headers"]["PartnerType-Event-Id"] == event["id"]
    assert second_call["headers"]["PartnerType-Event-Id"] == event["id"]
    assert first_call["headers"]["PartnerType-Delivery-Attempt"] == "1"
    assert second_call["headers"]["PartnerType-Delivery-Attempt"] == "2"

    sig1 = first_call["headers"]["PartnerType-Signature"]
    sig2 = second_call["headers"]["PartnerType-Signature"]
    assert sig1.startswith("t=1700000000,v1=")
    assert sig2.startswith("t=1700003600,v1=")
    affiliate.verify_signature(sig1, first_call["body"], endpoint["secret"], now=1700000000)
    affiliate.verify_signature(sig2, second_call["body"], endpoint["secret"], now=1700003600)


def test_retry_schedule_exhausts_after_eight_attempts(partner_user):
    endpoint = endpoint_for(
        url="https://hooks.example.test/in",
        events=("lead.created",),
    )
    _create_sample_lead(partner_user)
    send_500, calls = recording_sender(status=500)

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    current = t0
    gaps = []

    for attempt in range(1, 9):
        summary = webhooks.tick(now=current, send=send_500)
        assert summary["claimed"] == 1
        row = deliveries()[0]
        assert row["attempts"] == attempt
        assert calls[-1]["headers"]["PartnerType-Delivery-Attempt"] == str(attempt)

        ep = _endpoint_row(endpoint["id"])
        assert ep["consecutive_failures"] == attempt
        assert ep["failing_since"] == t0

        if attempt < 8:
            assert summary["retrying"] == 1
            assert summary["failed"] == 0
            assert row["status"] == "pending"
            gaps.append(int((row["next_attempt_at"] - current).total_seconds()))
            # One second before the scheduled retry must not claim.
            early = webhooks.tick(
                now=row["next_attempt_at"] - timedelta(seconds=1),
                send=send_500,
            )
            assert early["claimed"] == 0
            current = row["next_attempt_at"]
        else:
            assert summary["retrying"] == 0
            assert summary["failed"] == 1
            assert row["status"] == "failed"

    assert gaps == [60, 300, 1800, 7200, 21600, 43200, 86400]
    assert len(calls) == 8

    later = webhooks.tick(now=current + timedelta(days=2), send=send_500)
    assert later["claimed"] == 0
    assert len(calls) == 8


def test_lease_skips_in_flight_delivery_and_recovers_after_expiry(partner_user):
    endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    with system_context("test webhook lease"):
        assert webhooks._fan_out(t0) == 1
        claimed = webhooks._claim(t0)

    assert len(claimed) == 1
    assert claimed[0]["attempts"] == 1

    row = deliveries()[0]
    assert row["status"] == "pending"
    assert row["attempts"] == 1
    assert row["locked_until"] == t0 + timedelta(seconds=60)

    send_200, calls = recording_sender(status=200)
    during = webhooks.tick(now=t0 + timedelta(seconds=10), send=send_200)
    assert during["claimed"] == 0
    assert calls == []

    at_boundary = webhooks.tick(now=t0 + timedelta(seconds=60), send=send_200)
    assert at_boundary["claimed"] == 0
    assert calls == []

    after = webhooks.tick(now=t0 + timedelta(seconds=61), send=send_200)
    assert after == {
        "fanned_out": 0,
        "claimed": 1,
        "delivered": 1,
        "retrying": 0,
        "failed": 0,
    }
    assert len(calls) == 1
    assert calls[0]["headers"]["PartnerType-Delivery-Attempt"] == "2"

    row = deliveries()[0]
    assert row["status"] == "delivered"
    assert row["attempts"] == 2
    assert row["locked_until"] is None


def test_concurrent_ticks_deliver_each_due_row_once(partner_user):
    endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    for _ in range(5):
        _create_sample_lead(partner_user)

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    with system_context("test webhook concurrent fanout"):
        assert webhooks._fan_out(t0) == 5

    due_rows = deliveries()
    assert len(due_rows) == 5
    delivery_by_event = {row["event_id"]: row["id"] for row in due_rows}

    seen_ids = []
    seen_lock = threading.Lock()

    def slow_send(url, body, headers, sign):
        sign(body)
        time.sleep(0.2)
        event_id = headers["PartnerType-Event-Id"]
        with seen_lock:
            seen_ids.append(delivery_by_event[event_id])
        return webhook_http.SendResult(True, 200, None)

    barrier = threading.Barrier(2)
    outcomes = []
    errors = []

    def worker():
        try:
            barrier.wait(timeout=5)
            outcomes.append(webhooks.tick(now=t0, send=slow_send))
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)

    assert errors == []
    assert len(outcomes) == 2
    assert sum(item["claimed"] for item in outcomes) == 5
    assert sum(item["delivered"] for item in outcomes) == 5
    assert len(seen_ids) == 5
    assert set(seen_ids) == set(delivery_by_event.values())

    final_rows = deliveries()
    assert all(row["status"] == "delivered" and row["attempts"] == 1 for row in final_rows)


def test_queue_full_back_pressure_isolates_flooded_endpoint(partner_user):
    flooded = endpoint_for(
        url="https://flooded.example.test/in",
        events=("lead.created",),
    )
    healthy = endpoint_for(
        url="https://healthy.example.test/in",
        events=("lead.created",),
    )

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    future = t0 + timedelta(hours=1)
    with system_context("test webhook backlog"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               SELECT 'evt_' || md5(g::text), 'lead.created', '{}', ?
                 FROM generate_series(1, ?) AS g""",
            (t0, webhooks.MAX_PENDING_PER_ENDPOINT),
        )
        conn.execute(
            """INSERT INTO webhook_deliveries (event_id, endpoint_id, status, next_attempt_at)
               SELECT 'evt_' || md5(g::text), ?, 'pending', ?
                 FROM generate_series(1, ?) AS g""",
            (flooded["id"], future, webhooks.MAX_PENDING_PER_ENDPOINT),
        )

    _create_sample_lead(partner_user)
    new_event = [e for e in outbox() if e["fanned_out_at"] is None][0]

    send_200, calls = recording_sender(status=200)
    summary = webhooks.tick(now=t0, send=send_200)
    assert summary == {
        "fanned_out": 2,
        "claimed": 1,
        "delivered": 1,
        "retrying": 0,
        "failed": 0,
    }

    with system_context("test webhook queue_full check"), get_conn() as conn:
        new_rows = {
            row["endpoint_id"]: dict(row)
            for row in conn.execute(
                "SELECT * FROM webhook_deliveries WHERE event_id = ?",
                (new_event["id"],),
            ).fetchall()
        }

    assert new_rows[flooded["id"]]["status"] == "failed"
    assert new_rows[flooded["id"]]["last_error"] == "queue_full"
    assert new_rows[flooded["id"]]["attempts"] == 0

    assert new_rows[healthy["id"]]["status"] == "delivered"
    assert new_rows[healthy["id"]]["last_error"] is None
    assert new_rows[healthy["id"]]["attempts"] == 1

    assert len(calls) == 1
    assert calls[0]["url"] == healthy["url"]

    # Another tick still never sends the queue_full delivery.
    again = webhooks.tick(now=t0 + timedelta(minutes=5), send=send_200)
    assert again["claimed"] == 0
    assert len(calls) == 1


def test_counters_ignore_test_deliveries(partner_user):
    endpoint = endpoint_for(
        url="https://hooks.example.test/in",
        events=("lead.created",),
    )
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)

    with system_context("test webhook test delivery"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'webhook.test', '{}', ?)""",
            ("evt_" + "a" * 32, t0),
        )
        test_delivery_id = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at, is_test)
               VALUES (?, ?, 'pending', 1, ?, TRUE)
               RETURNING id""",
            ("evt_" + "a" * 32, endpoint["id"], t0),
        ).fetchone()["id"]

    # Claim skips is_test deliveries altogether.
    send_500, calls = recording_sender(status=500)
    tick_summary = webhooks.tick(now=t0, send=send_500)
    assert tick_summary["claimed"] == 0
    assert calls == []

    # Recording a failed test delivery leaves endpoint counters untouched.
    with system_context("test webhook record test failure"):
        webhooks._record(
            [
                (
                    {
                        "id": test_delivery_id,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                        "is_test": True,
                    },
                    webhook_http.SendResult(False, 500, "http_status"),
                )
            ],
            t0,
        )

    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 0
    assert ep["failing_since"] is None
    assert ep["last_success_at"] is None

    # A real failure raises the counter; a succeeding test delivery does not reset it.
    _create_sample_lead(partner_user)
    webhooks.tick(now=t0, send=send_500)
    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 1
    assert ep["failing_since"] == t0

    with system_context("test webhook record test success"):
        webhooks._record(
            [
                (
                    {
                        "id": test_delivery_id,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                    },
                    webhook_http.SendResult(True, 200, None),
                )
            ],
            t0 + timedelta(seconds=10),
        )

    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 1
    assert ep["failing_since"] == t0
    assert ep["last_success_at"] is None


def test_auto_disable_after_ten_failures_and_24_hours_notifies_and_audits(partner_user):
    failing_ep = endpoint_for(
        url="https://hooks.example.test/s3cr3t-path?k=v",
        events=("lead.created",),
    )
    other_ep = endpoint_for(
        url="https://other.example.test/in",
        events=("lead.created",),
    )

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    seen_urls = []

    def mixed_send(url, body, headers, sign):
        sign(body)
        seen_urls.append(url)
        if "hooks.example.test" in url:
            return webhook_http.SendResult(False, 500, "http_status")
        return webhook_http.SendResult(True, 200, None)

    # First failure at T starts the streak.
    _create_sample_lead(partner_user)
    webhooks.tick(now=t0, send=mixed_send)
    ep = _endpoint_row(failing_ep["id"])
    assert ep["consecutive_failures"] == 1
    assert ep["failing_since"] == t0
    assert ep["enabled"] is True

    # Eight new leads plus the retry of the first reach 10 failures in a row, still under 24h.
    t23 = t0 + timedelta(hours=23)
    for _ in range(8):
        _create_sample_lead(partner_user)
    webhooks.tick(now=t23, send=mixed_send)

    ep = _endpoint_row(failing_ep["id"])
    assert ep["consecutive_failures"] == 10
    assert ep["failing_since"] == t0
    assert ep["enabled"] is True
    assert ep["disabled_reason"] is None
    assert ep["disabled_at"] is None

    # Seed one future pending delivery on failing_ep and one on other_ep so we can
    # verify only failing_ep's pending queue is closed at switch-off time.
    future = t0 + timedelta(hours=30)
    with system_context("test webhook pending siblings"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'lead.created', '{}', ?), (?, 'lead.created', '{}', ?)""",
            ("evt_" + "b" * 32, t23, "evt_" + "c" * 32, t23),
        )
        failing_future_id = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, next_attempt_at)
               VALUES (?, ?, 'pending', ?)
               RETURNING id""",
            ("evt_" + "b" * 32, failing_ep["id"], future),
        ).fetchone()["id"]
        other_future_id = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, next_attempt_at)
               VALUES (?, ?, 'pending', ?)
               RETURNING id""",
            ("evt_" + "c" * 32, other_ep["id"], future),
        ).fetchone()["id"]

    notif.notify_all_admins.reset_mock()
    audit.log.reset_mock()
    seen_urls.clear()

    # The next failed attempt at T+24h switches the endpoint off.
    t24 = t0 + timedelta(hours=24)
    webhooks.tick(now=t24, send=mixed_send)

    ep = _endpoint_row(failing_ep["id"])
    assert ep["enabled"] is False
    assert ep["disabled_reason"] == "failing"
    assert ep["disabled_at"] == t24

    all_rows = deliveries()
    failing_rows = [row for row in all_rows if row["endpoint_id"] == failing_ep["id"]]
    assert all(row["status"] == "failed" for row in failing_rows)
    assert all(row["locked_until"] is None for row in failing_rows)

    by_id = {row["id"]: row for row in all_rows}
    assert by_id[failing_future_id]["status"] == "failed"
    assert by_id[failing_future_id]["last_error"] == "endpoint_disabled"
    assert by_id[other_future_id]["status"] == "pending"
    assert by_id[other_future_id]["last_error"] is None

    # One notification and one audit entry, carrying only the host.
    assert notif.notify_all_admins.call_count == 1
    ntf_call = notif.notify_all_admins.call_args
    assert ntf_call.args[0] == "warning"
    assert ntf_call.args[3] == "settings.html"
    assert ntf_call.kwargs["title_key"] == "ntf_webhook_disabled_title"
    assert ntf_call.kwargs["body_key"] == "ntf_webhook_disabled_body"
    assert ntf_call.kwargs["params"] == {"host": "hooks.example.test"}
    assert "s3cr3t-path" not in repr(ntf_call)
    assert "k=v" not in repr(ntf_call)

    audit.log.assert_called_once_with(
        None,
        "webhook.disabled",
        "webhook_endpoint",
        str(failing_ep["id"]),
        "hooks.example.test",
    )
    assert "s3cr3t-path" not in repr(audit.log.call_args)
    assert "k=v" not in repr(audit.log.call_args)

    # Later ticks send nothing to the switched-off endpoint.
    seen_urls.clear()
    _create_sample_lead(partner_user)
    webhooks.tick(now=t24 + timedelta(hours=2), send=mixed_send)
    assert all("hooks.example.test" not in url for url in seen_urls)


def test_auto_disable_thresholds_require_both_count_and_duration_and_ignore_test(partner_user):
    fast_ep = endpoint_for(
        url="https://fast.example.test/in",
        events=("lead.created",),
    )
    slow_ep = endpoint_for(
        url="https://slow.example.test/in",
        events=("lead.created",),
    )

    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    t48 = t0 + timedelta(hours=48)
    send_500, _ = recording_sender(status=500)

    # 10 failures within 23h59m (streak started 23h59m before t48) never disable.
    # 9 failures over two full days (streak started 48h before t48) never disable.
    with system_context("test webhook threshold setup"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """UPDATE webhook_endpoints
                  SET consecutive_failures = 9, failing_since = ?
                WHERE id = ?""",
            (t48 - timedelta(hours=23, minutes=59), fast_ep["id"]),
        )
        conn.execute(
            """UPDATE webhook_endpoints
                  SET consecutive_failures = 8, failing_since = ?
                WHERE id = ?""",
            (t0, slow_ep["id"]),
        )
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'lead.created', '{}', ?), (?, 'lead.created', '{}', ?)""",
            ("evt_" + "d" * 32, t0, "evt_" + "e" * 32, t0),
        )
        conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, next_attempt_at)
               VALUES (?, ?, 'pending', ?), (?, ?, 'pending', ?)""",
            ("evt_" + "d" * 32, fast_ep["id"], t48, "evt_" + "e" * 32, slow_ep["id"], t48),
        )

    notif.notify_all_admins.reset_mock()
    audit.log.reset_mock()

    webhooks.tick(now=t48, send=send_500)
    fast_row = _endpoint_row(fast_ep["id"])
    assert fast_row["consecutive_failures"] == 10
    assert fast_row["enabled"] is True
    assert fast_row["disabled_reason"] is None

    slow_row = _endpoint_row(slow_ep["id"])
    assert slow_row["consecutive_failures"] == 9
    assert slow_row["enabled"] is True
    assert slow_row["disabled_reason"] is None

    # A failing test delivery on the 9-failure, 48h endpoint never counts toward disable.
    with system_context("test webhook test failure no disable"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'webhook.test', '{}', ?)""",
            ("evt_" + "f" * 32, t0),
        )
        test_id = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at, is_test)
               VALUES (?, ?, 'pending', 1, ?, TRUE)
               RETURNING id""",
            ("evt_" + "f" * 32, slow_ep["id"], t48),
        ).fetchone()["id"]
    with system_context("test webhook record test failure"):
        webhooks._record(
            [
                (
                    {
                        "id": test_id,
                        "endpoint_id": slow_ep["id"],
                        "attempts": 1,
                        "is_test": True,
                    },
                    webhook_http.SendResult(False, 500, "http_status"),
                )
            ],
            t48,
        )

    slow_row = _endpoint_row(slow_ep["id"])
    assert slow_row["consecutive_failures"] == 9
    assert slow_row["enabled"] is True
    assert notif.notify_all_admins.call_count == 0
    assert audit.log.call_count == 0


def test_auto_disable_commits_and_logs_when_notification_fails(partner_user, caplog):
    endpoint = endpoint_for(
        url="https://hooks.example.test/s3cr3t-path?k=v",
        events=("lead.created",),
    )
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    t24 = t0 + timedelta(hours=24)

    with system_context("test webhook notify fail setup"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """UPDATE webhook_endpoints
                  SET consecutive_failures = 9, failing_since = ?
                WHERE id = ?""",
            (t0, endpoint["id"]),
        )
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'lead.created', '{}', ?)""",
            ("evt_" + "1" * 32, t0),
        )
        conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, next_attempt_at)
               VALUES (?, ?, 'pending', ?)""",
            ("evt_" + "1" * 32, endpoint["id"], t24),
        )

    notif.notify_all_admins.reset_mock()
    notif.notify_all_admins.side_effect = RuntimeError("sensitive-token-detail")
    audit.log.reset_mock()

    send_500, _ = recording_sender(status=500)
    with caplog.at_level(logging.WARNING):
        webhooks.tick(now=t24, send=send_500)

    ep = _endpoint_row(endpoint["id"])
    assert ep["enabled"] is False
    assert ep["disabled_reason"] == "failing"
    assert ep["disabled_at"] == t24

    assert "webhook_disabled_notification_failed type=RuntimeError" in caplog.text
    assert "sensitive-token-detail" not in caplog.text
    assert "s3cr3t-path" not in caplog.text
    assert "k=v" not in caplog.text

    audit.log.assert_called_once_with(
        None,
        "webhook.disabled",
        "webhook_endpoint",
        str(endpoint["id"]),
        "hooks.example.test",
    )


def test_worker_lifecycle_idempotence_error_survival_and_test_env_skip(monkeypatch, caplog):
    assert webhooks.start_worker(SimpleNamespace(environment="test")) is None
    assert not any(t.name == "webhook-worker" for t in threading.enumerate())

    tick_calls = 0
    sweep_calls = 0
    enough_ticks = threading.Event()
    enough_sweeps = threading.Event()

    def fake_tick():
        nonlocal tick_calls
        tick_calls += 1
        if tick_calls == 1:
            raise RuntimeError("Zofia")
        if tick_calls >= 3:
            enough_ticks.set()
        return {"fanned_out": 0, "claimed": 0, "delivered": 0, "retrying": 0, "failed": 0}

    def fake_sweep(conn, now=None):
        nonlocal sweep_calls
        sweep_calls += 1
        if sweep_calls == 1:
            raise ValueError("Zofia")
        enough_sweeps.set()
        return 0

    monkeypatch.setattr(webhooks, "POLL_SECONDS", 0.05)
    monkeypatch.setattr(webhooks, "SWEEP_EVERY_SECONDS", 0.0)
    monkeypatch.setattr(webhooks, "tick", fake_tick)
    monkeypatch.setattr(webhooks, "sweep", fake_sweep)

    dev_config = SimpleNamespace(environment="development")
    with caplog.at_level(logging.ERROR):
        try:
            first = webhooks.start_worker(dev_config)
            assert isinstance(first, threading.Thread)
            assert first.daemon is True
            assert first.name == "webhook-worker"

            second = webhooks.start_worker(dev_config)
            assert second is first

            worker_threads = [t for t in threading.enumerate() if t.name == "webhook-worker"]
            assert len(worker_threads) == 1

            assert enough_ticks.wait(timeout=5.0)
            assert enough_sweeps.wait(timeout=5.0)
        finally:
            webhooks.stop_worker(timeout=2.0)

    assert not first.is_alive()
    assert tick_calls >= 2
    assert sweep_calls >= 2
    assert "webhook_tick_failed type=RuntimeError" in caplog.text
    assert "webhook_sweep_failed type=ValueError" in caplog.text
    assert "Zofia" not in caplog.text
    for record in caplog.records:
        assert "Zofia" not in record.getMessage()
        assert "Zofia" not in repr(record.args)


def test_worker_tick_in_fresh_thread_enters_system_context(partner_user):
    endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)

    send_200, calls = recording_sender(status=200)
    results = []
    errors = []

    def run_in_fresh_thread():
        try:
            results.append(webhooks.tick(send=send_200))
        except Exception as exc:
            errors.append(exc)

    thread = threading.Thread(target=run_in_fresh_thread)
    thread.start()
    thread.join(timeout=10.0)

    assert errors == []
    assert len(results) == 1
    assert results[0]["delivered"] == 1
    assert len(calls) == 1
    assert deliveries()[0]["status"] == "delivered"


def test_create_app_in_test_env_starts_no_worker(test_db_path):
    app = server.create_app()
    assert app is not None
    assert not any(t.name == "webhook-worker" for t in threading.enumerate())


def test_sweep_removes_old_events_and_cascades_deliveries(partner_user):
    endpoint = endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    t_now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    old_id = "evt_" + "2" * 32
    exact_id = "evt_" + "3" * 32
    fresh_id = "evt_" + "4" * 32

    with system_context("test webhook sweep setup"), get_conn() as conn:
        conn.begin()
        for event_id, age_days in ((old_id, 31), (exact_id, 30), (fresh_id, 29)):
            created = t_now - timedelta(days=age_days)
            conn.execute(
                """INSERT INTO webhook_events (id, type, body, created_at, fanned_out_at)
                   VALUES (?, 'lead.created', '{}', ?, ?)""",
                (event_id, created, created),
            )
            conn.execute(
                """INSERT INTO webhook_deliveries
                       (event_id, endpoint_id, status, next_attempt_at, created_at)
                   VALUES (?, ?, 'delivered', ?, ?)""",
                (event_id, endpoint["id"], created, created),
            )

    with system_context("test webhook sweep run"), get_conn() as conn:
        removed = webhooks.sweep(conn, now=t_now)

    assert removed == 1
    remaining_events = {row["id"] for row in outbox()}
    remaining_deliveries = {row["event_id"] for row in deliveries()}
    assert remaining_events == {exact_id, fresh_id}
    assert remaining_deliveries == {exact_id, fresh_id}


def test_run_maintenance_sweeps_old_webhook_events(partner_user):
    endpoint = endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    now_utc = datetime.now(timezone.utc)
    old_one = "evt_" + "5" * 32
    old_two = "evt_" + "6" * 32
    recent = "evt_" + "7" * 32

    with system_context("test webhook maintenance setup"), get_conn() as conn:
        conn.begin()
        for event_id, age_days in ((old_one, 31), (old_two, 45), (recent, 1)):
            created = now_utc - timedelta(days=age_days)
            conn.execute(
                """INSERT INTO webhook_events (id, type, body, created_at, fanned_out_at)
                   VALUES (?, 'lead.created', '{}', ?, ?)""",
                (event_id, created, created),
            )
            conn.execute(
                """INSERT INTO webhook_deliveries
                       (event_id, endpoint_id, status, next_attempt_at, created_at)
                   VALUES (?, ?, 'delivered', ?, ?)""",
                (event_id, endpoint["id"], created, created),
            )

    removed = run_maintenance()
    assert removed["old_webhook_events"] == 2
    assert {row["id"] for row in outbox()} == {recent}
    assert {row["event_id"] for row in deliveries()} == {recent}


def test_switching_endpoint_off_mid_flight_keeps_delivery_failed_without_counter_bump(
    admin_user, partner_user
):
    endpoint = endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)

    with system_context("test webhook mid-flight claim"):
        assert webhooks._fan_out(t0) == 1
        claimed = webhooks._claim(t0)
    assert len(claimed) == 1

    # Admin switches the endpoint off while the claimed attempt is in flight.
    status, updated = webhooks.handle_route(
        "webhooks_update",
        admin_user,
        {"id": str(endpoint["id"])},
        {},
        {"enabled": False},
    )
    assert status == 200
    assert updated["endpoint"]["enabled"] is False

    # Late failure result must not resurrect the row to pending or bump counters.
    with system_context("test webhook mid-flight record"):
        counts = webhooks._record(
            [(claimed[0], webhook_http.SendResult(False, 500, "http_status"))],
            t0 + timedelta(seconds=5),
        )
    assert counts == (0, 0, 0)

    row = deliveries()[0]
    assert row["status"] == "failed"
    assert row["last_error"] == "endpoint_disabled"
    assert row["locked_until"] is None

    ep = _endpoint_row(endpoint["id"])
    assert ep["enabled"] is False
    assert ep["consecutive_failures"] == 0
    assert ep["failing_since"] is None

    # A row still pending on a disabled endpoint is marked failed/endpoint_disabled
    # rather than requeued to pending, and still leaves counters untouched.
    with system_context("test webhook disabled pending row"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'lead.created', '{}', ?)""",
            ("evt_" + "8" * 32, t0),
        )
        pending_id = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at)
               VALUES (?, ?, 'pending', 1, ?)
               RETURNING id""",
            ("evt_" + "8" * 32, endpoint["id"], t0),
        ).fetchone()["id"]

    with system_context("test webhook record on disabled endpoint"):
        counts = webhooks._record(
            [
                (
                    {
                        "id": pending_id,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                        "is_test": False,
                    },
                    webhook_http.SendResult(False, 502, "http_status"),
                )
            ],
            t0 + timedelta(seconds=6),
        )
    assert counts == (0, 0, 1)

    by_id = {r["id"]: r for r in deliveries()}
    assert by_id[pending_id]["status"] == "failed"
    assert by_id[pending_id]["last_status"] == 502
    assert by_id[pending_id]["last_error"] == "endpoint_disabled"
    assert by_id[pending_id]["locked_until"] is None
    assert _endpoint_row(endpoint["id"])["consecutive_failures"] == 0


def test_stale_attempt_after_lease_expiry_cannot_overwrite_delivered_row(partner_user):
    endpoint = endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    _create_sample_lead(partner_user)
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)

    with system_context("test webhook stale claim"):
        assert webhooks._fan_out(t0) == 1
        stale_claimed = webhooks._claim(t0)
    assert len(stale_claimed) == 1
    assert stale_claimed[0]["attempts"] == 1

    # Lease expires and a second tick delivers attempt 2.
    send_200, _ = recording_sender(status=200)
    t_delivered = t0 + timedelta(seconds=61)
    summary = webhooks.tick(now=t_delivered, send=send_200)
    assert summary["delivered"] == 1

    # Stale attempt 1 finishes late with a timeout and must be ignored completely.
    with system_context("test webhook stale record"):
        counts = webhooks._record(
            [(stale_claimed[0], webhook_http.SendResult(False, None, "timeout"))],
            t0 + timedelta(seconds=65),
        )
    assert counts == (0, 0, 0)

    row = deliveries()[0]
    assert row["status"] == "delivered"
    assert row["attempts"] == 2
    assert row["delivered_at"] == t_delivered
    assert row["last_status"] == 200
    assert row["last_error"] is None

    ep = _endpoint_row(endpoint["id"])
    assert ep["consecutive_failures"] == 0
    assert ep["last_success_at"] == t_delivered


def test_mixed_batch_auto_disable_preserves_failing_state_and_spares_in_flight_test(partner_user):
    endpoint = endpoint_for(url="https://hooks.example.test/in", events=("lead.created",))
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    t24 = t0 + timedelta(hours=24)

    with system_context("test webhook mixed batch setup"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """UPDATE webhook_endpoints
                  SET consecutive_failures = 9, failing_since = ?
                WHERE id = ?""",
            (t0, endpoint["id"]),
        )
        for ev_id, ev_type in (
            ("evt_" + "a1" * 16, "lead.created"),
            ("evt_" + "a2" * 16, "lead.created"),
            ("evt_" + "a3" * 16, "lead.created"),
            ("evt_" + "a4" * 16, "webhook.test"),
        ):
            conn.execute(
                """INSERT INTO webhook_events (id, type, body, fanned_out_at)
                   VALUES (?, ?, '{}', ?)""",
                (ev_id, ev_type, t0),
            )
        d_fail_trigger = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at)
               VALUES (?, ?, 'pending', 1, ?)
               RETURNING id""",
            ("evt_" + "a1" * 16, endpoint["id"], t24),
        ).fetchone()["id"]
        d_later_ok = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at)
               VALUES (?, ?, 'pending', 1, ?)
               RETURNING id""",
            ("evt_" + "a2" * 16, endpoint["id"], t24),
        ).fetchone()["id"]
        d_later_fail = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at)
               VALUES (?, ?, 'pending', 1, ?)
               RETURNING id""",
            ("evt_" + "a3" * 16, endpoint["id"], t24),
        ).fetchone()["id"]
        d_in_flight_test = conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, attempts, next_attempt_at, is_test)
               VALUES (?, ?, 'pending', 1, ?, TRUE)
               RETURNING id""",
            ("evt_" + "a4" * 16, endpoint["id"], t24),
        ).fetchone()["id"]

    with system_context("test webhook mixed batch record"):
        counts = webhooks._record(
            [
                (
                    {
                        "id": d_fail_trigger,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                        "is_test": False,
                    },
                    webhook_http.SendResult(False, 500, "http_status"),
                ),
                (
                    {
                        "id": d_later_ok,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                        "is_test": False,
                    },
                    webhook_http.SendResult(True, 200, None),
                ),
                (
                    {
                        "id": d_later_fail,
                        "endpoint_id": endpoint["id"],
                        "attempts": 1,
                        "is_test": False,
                    },
                    webhook_http.SendResult(False, 503, "http_status"),
                ),
            ],
            t24,
        )
    assert counts == (1, 1, 1)

    ep = _endpoint_row(endpoint["id"])
    assert ep["enabled"] is False
    assert ep["disabled_reason"] == "failing"
    assert ep["disabled_at"] == t24
    assert ep["consecutive_failures"] == 10
    assert ep["failing_since"] == t0
    assert ep["last_success_at"] is None

    by_id = {row["id"]: row for row in deliveries()}
    assert by_id[d_fail_trigger]["status"] == "failed"
    assert by_id[d_fail_trigger]["last_error"] == "endpoint_disabled"
    assert by_id[d_later_ok]["status"] == "delivered"
    assert by_id[d_later_ok]["last_status"] == 200
    assert by_id[d_later_fail]["status"] == "failed"
    assert by_id[d_later_fail]["last_status"] == 503
    assert by_id[d_later_fail]["last_error"] == "endpoint_disabled"
    assert by_id[d_in_flight_test]["status"] == "pending"
    assert by_id[d_in_flight_test]["last_error"] is None


def test_auto_disable_notifies_admins_for_long_hostname(admin_user, caplog):
    long_host = ("a" * 52 + ".") * 4 + "example.test"
    assert 200 < len(long_host) <= 253
    endpoint = endpoint_for(
        url=f"https://{long_host}/hook",
        events=("lead.created",),
    )
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    t24 = t0 + timedelta(hours=24)

    with system_context("test webhook long host setup"), get_conn() as conn:
        conn.begin()
        conn.execute(
            """UPDATE webhook_endpoints
                  SET consecutive_failures = 9, failing_since = ?
                WHERE id = ?""",
            (t0, endpoint["id"]),
        )
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, 'lead.created', '{}', ?)""",
            ("evt_" + "b1" * 16, t0),
        )
        conn.execute(
            """INSERT INTO webhook_deliveries
                   (event_id, endpoint_id, status, next_attempt_at)
               VALUES (?, ?, 'pending', ?)""",
            ("evt_" + "b1" * 16, endpoint["id"], t24),
        )

    notif.notify_all_admins.reset_mock()
    notif.notify_all_admins.side_effect = REAL_NOTIFY_ALL_ADMINS
    send_500, _ = recording_sender(status=500)

    with caplog.at_level(logging.WARNING):
        with i18n.use_language("en"):
            webhooks.tick(now=t24, send=send_500)
        with i18n.use_language("pl"):
            webhooks._announce_disabled(endpoint["id"], long_host)

    assert "webhook_disabled_notification_failed" not in caplog.text

    rows = notif.list_notifications(admin_user["id"])
    assert len(rows) == 2
    for row in rows:
        assert len(row["title"]) <= 200
        assert row["title"].endswith("…")
        assert row["title_key"] == "ntf_webhook_disabled_title"
        assert row["body_key"] == "ntf_webhook_disabled_body"
        assert row["params"] == {"host": long_host}
