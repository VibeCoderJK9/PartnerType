"""Outgoing webhooks: what the administrator can do through the API."""
from datetime import datetime, timedelta, timezone
import functools
import json
import threading
import uuid

import pytest

from api import affiliate, audit, webhook_http, webhooks
from api.db import get_conn
from api.leads import create_lead
from api.tests.integration.affiliate_helpers import login
from api.tests.integration.test_webhooks_events import ACCEPTED_EVENTS
from api.tests.integration.webhook_helpers import (
    deliveries,
    fake_resolver,
    outbox,
    recording_sender,
    tls_receiver,
    tls_sender,
)


WEBHOOKS = "/api/webhooks"

ENDPOINT_KEYS = {
    "id",
    "url",
    "description",
    "events",
    "enabled",
    "secret_fingerprint",
    "disabled_reason",
    "disabled_at",
    "consecutive_failures",
    "last_success_at",
    "created_at",
    "pending",
}

TEST_RESULT_KEYS = {"delivered", "status", "error", "delivery_id", "event_id"}


@pytest.fixture
def admin_token(admin_user, call_api):
    return login(call_api, admin_user)


def _endpoint_count():
    with get_conn() as conn:
        return conn.execute("SELECT count(*) FROM webhook_endpoints").fetchone()[0]


def _endpoint_row(endpoint_id):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM webhook_endpoints WHERE id = ?",
            (endpoint_id,),
        ).fetchone()
    return dict(row) if row else None


def test_create_endpoint_and_signed_test_delivery(admin_token, call_api, monkeypatch):
    with tls_receiver("hooks.example.test") as receiver:
        url = f"https://hooks.example.test:{receiver.port}/in"
        status, created = call_api(
            "POST",
            WEBHOOKS,
            token=admin_token,
            body={
                "url": f"  {url}  ",
                "events": ["lead.created"],
                "description": "Zapier",
            },
        )
        assert status == 201, created
        assert set(created) == {"endpoint", "secret"}
        secret = created["secret"]
        endpoint = created["endpoint"]
        assert secret.startswith("ptwh_")
        assert set(endpoint) == ENDPOINT_KEYS
        assert endpoint["url"] == url
        assert endpoint["description"] == "Zapier"
        assert endpoint["events"] == ["lead.created"]
        assert endpoint["enabled"] is False
        assert endpoint["secret_fingerprint"] == secret[:12]
        assert endpoint["disabled_reason"] is None
        assert endpoint["disabled_at"] is None
        assert endpoint["consecutive_failures"] == 0
        assert endpoint["last_success_at"] is None
        assert endpoint["pending"] == 0
        assert endpoint["created_at"].endswith("Z")

        stored = _endpoint_row(endpoint["id"])
        assert stored["secret_ciphertext"] != secret
        assert secret not in stored["secret_ciphertext"]

        monkeypatch.setattr(webhook_http, "send", tls_sender(receiver))
        test_status, result = call_api(
            "POST",
            f"{WEBHOOKS}/{endpoint['id']}/test",
            token=admin_token,
            body={},
        )
        assert test_status == 200, result
        assert set(result) == TEST_RESULT_KEYS
        assert result["delivered"] is True
        assert result["status"] == 200
        assert result["error"] is None
        assert isinstance(result["delivery_id"], int)
        assert result["event_id"].startswith("evt_")

        assert len(receiver.requests) == 1
        method, path, headers, raw_body = receiver.requests[0]
        assert method == "POST"
        assert path == "/in"
        lower_headers = {k.lower(): v for k, v in headers.items()}
        assert lower_headers["partnertype-event-type"] == "webhook.test"
        assert lower_headers["partnertype-event-id"] == result["event_id"]
        assert lower_headers["partnertype-delivery-attempt"] == "1"
        affiliate.verify_signature(
            lower_headers["partnertype-signature"],
            raw_body,
            secret,
        )
        envelope = json.loads(raw_body.decode("utf-8"))
        assert envelope["id"] == result["event_id"]
        assert envelope["type"] == "webhook.test"
        assert envelope["api_version"] == 1
        assert envelope["data"] == {"endpoint_id": endpoint["id"]}

        rows = deliveries()
        assert len(rows) == 1
        assert rows[0]["id"] == result["delivery_id"]
        assert rows[0]["is_test"] is True
        assert rows[0]["status"] == "delivered"
        assert rows[0]["attempts"] == 1
        assert rows[0]["last_status"] == 200
        assert rows[0]["last_error"] is None
        assert rows[0]["delivered_at"] is not None

        after = _endpoint_row(endpoint["id"])
        assert after["consecutive_failures"] == 0
        assert after["failing_since"] is None
        assert after["last_success_at"] is None

        tick_result = webhooks.tick(send=tls_sender(receiver))
        assert tick_result["claimed"] == 0
        assert len(receiver.requests) == 1


def test_test_delivery_reports_receiver_500_without_body_or_counter_bump(
    admin_token, call_api, monkeypatch
):
    with tls_receiver("hooks.example.test") as receiver:
        receiver.respond(status=500, body=b"SENSITIVE_RECEIVER_TRACEBACK")
        url = f"https://hooks.example.test:{receiver.port}/in"
        status, created = call_api(
            "POST",
            WEBHOOKS,
            token=admin_token,
            body={"url": url, "events": ["lead.created"]},
        )
        assert status == 201
        endpoint_id = created["endpoint"]["id"]

        monkeypatch.setattr(webhook_http, "send", tls_sender(receiver))
        test_status, result = call_api(
            "POST",
            f"{WEBHOOKS}/{endpoint_id}/test",
            token=admin_token,
            body={},
        )
        assert test_status == 200
        assert set(result) == TEST_RESULT_KEYS
        assert result["delivered"] is False
        assert result["status"] == 500
        assert result["error"] == "http_status"
        assert "SENSITIVE_RECEIVER_TRACEBACK" not in json.dumps(result)

        rows = deliveries()
        assert len(rows) == 1
        assert rows[0]["is_test"] is True
        assert rows[0]["status"] == "failed"
        assert rows[0]["last_status"] == 500
        assert rows[0]["last_error"] == "http_status"

        stored = _endpoint_row(endpoint_id)
        assert stored["consecutive_failures"] == 0
        assert stored["failing_since"] is None


def test_test_delivery_blocks_private_resolved_address_ssrf(
    admin_token, call_api, monkeypatch
):
    status, created = call_api(
        "POST",
        WEBHOOKS,
        token=admin_token,
        body={"url": "https://hooks.example.test/in", "events": ["lead.created"]},
    )
    assert status == 201
    endpoint_id = created["endpoint"]["id"]

    private_resolver = fake_resolver({"hooks.example.test": ["10.0.0.5"]})
    monkeypatch.setattr(
        webhook_http,
        "send",
        functools.partial(webhook_http.send, resolver=private_resolver),
    )

    test_status, result = call_api(
        "POST",
        f"{WEBHOOKS}/{endpoint_id}/test",
        token=admin_token,
        body={},
    )
    assert test_status == 200
    assert result["delivered"] is False
    assert result["status"] is None
    assert result["error"] == "blocked_address"
    assert private_resolver.calls == 1

    rows = deliveries()
    assert len(rows) == 1
    assert rows[0]["is_test"] is True
    assert rows[0]["status"] == "failed"
    assert rows[0]["last_error"] == "blocked_address"
    assert _endpoint_row(endpoint_id)["consecutive_failures"] == 0


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://hooks.example.com/x",
        "https://127.0.0.1/x",
        "https://localhost/x",
        "https://169.254.169.254/latest/meta-data",
        "https://intranet/hook",
        "https://hooks.example.local/in",
        "https://a.b",
        "",
        None,
        123,
        True,
    ],
)
def test_create_refuses_invalid_url_ssrf(admin_token, call_api, bad_url):
    status, body = call_api(
        "POST",
        WEBHOOKS,
        token=admin_token,
        body={"url": bad_url, "events": ["lead.created"]},
    )
    assert status == 400
    assert body["code"] == "invalid_url"
    assert _endpoint_count() == 0


DELIVERY_KEYS = {
    "id",
    "event_id",
    "type",
    "status",
    "attempts",
    "last_status",
    "last_error",
    "last_attempt_at",
    "next_attempt_at",
    "delivered_at",
    "is_test",
    "created_at",
}


@pytest.fixture
def observer_token(call_api, admin_token):
    status, body = call_api(
        "POST",
        "/api/users",
        token=admin_token,
        body={
            "name": "Test Observer",
            "email": "observer.wh@test.pl",
            "password": "ObserverPass123!",
            "company": "PartnerType",
            "role": "observer",
        },
    )
    assert status == 201, body
    _, session = call_api(
        "POST",
        "/api/auth/login",
        body={
            "email": "observer.wh@test.pl",
            "password": "ObserverPass123!",
            "role": "observer",
        },
    )
    return session["token"]


def _create_endpoint(
    call_api,
    token,
    url="https://hooks.example.test/in",
    events=None,
    description="",
):
    status, body = call_api(
        "POST",
        WEBHOOKS,
        token=token,
        body={
            "url": url,
            "events": ["lead.created"] if events is None else events,
            "description": description,
        },
    )
    assert status == 201, body
    return body


def _seed_delivery(endpoint_id, *, event_type="lead.created", status="pending", is_test=False):
    now = datetime.now(timezone.utc)
    event_id = "evt_" + uuid.uuid4().hex
    payload = json.dumps(
        {
            "id": event_id,
            "type": event_type,
            "api_version": 1,
            "created": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "data": {"lead_id": "LD-001"},
        },
        separators=(",", ":"),
        sort_keys=True,
    )
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO webhook_events (id, type, body, fanned_out_at) VALUES (?, ?, ?, ?)",
            (event_id, event_type, payload, now),
        )
        row = conn.execute(
            """INSERT INTO webhook_deliveries (
                   event_id, endpoint_id, status, attempts,
                   next_attempt_at, last_attempt_at, last_status, last_error, is_test
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               RETURNING id""",
            (
                event_id,
                endpoint_id,
                status,
                0 if status == "pending" else 1,
                now,
                None if status == "pending" else now,
                200 if status == "delivered" else (500 if status == "failed" else None),
                "http_status" if status == "failed" else None,
                is_test,
            ),
        ).fetchone()
    return row["id"], event_id, payload


def test_list_endpoints_newest_first_without_secrets_and_with_pending_count(
    admin_token, call_api
):
    first = _create_endpoint(
        call_api, admin_token, url="https://first.example.test/in", description="First"
    )
    second = _create_endpoint(
        call_api, admin_token, url="https://second.example.test/in", description="Second"
    )
    _seed_delivery(first["endpoint"]["id"], status="pending")
    _seed_delivery(first["endpoint"]["id"], status="pending")
    _seed_delivery(first["endpoint"]["id"], status="delivered")
    _seed_delivery(first["endpoint"]["id"], status="failed")

    status, body = call_api("GET", WEBHOOKS, token=admin_token)
    assert status == 200, body
    assert set(body) == {"endpoints", "events", "max_endpoints"}
    assert body["events"] == list(webhooks.EVENTS)
    assert body["events"] == list(ACCEPTED_EVENTS)
    assert body["max_endpoints"] == 10
    assert [ep["id"] for ep in body["endpoints"]] == [
        second["endpoint"]["id"],
        first["endpoint"]["id"],
    ]
    for ep in body["endpoints"]:
        assert set(ep) == ENDPOINT_KEYS
        assert "secret" not in ep
        assert "secret_ciphertext" not in ep
    assert body["endpoints"][0]["pending"] == 0
    assert body["endpoints"][1]["pending"] == 2
    dumped = json.dumps(body)
    assert first["secret"] not in dumped
    assert second["secret"] not in dumped


def test_an_address_can_listen_to_all_twelve_events_and_others_keep_theirs(
    admin_token, call_api
):
    everything = _create_endpoint(
        call_api,
        admin_token,
        url="https://everything.example.test/in",
        events=list(webhooks.EVENTS),
    )
    assert everything["endpoint"]["events"] == list(ACCEPTED_EVENTS)
    assert len(everything["endpoint"]["events"]) == 12

    widened = _create_endpoint(
        call_api,
        admin_token,
        url="https://widened.example.test/in",
        events=["lead.created"],
    )
    widened_id = widened["endpoint"]["id"]
    status, updated = call_api(
        "PATCH",
        f"{WEBHOOKS}/{widened_id}",
        token=admin_token,
        body={"events": list(webhooks.EVENTS)},
    )
    assert status == 200, updated
    assert updated["endpoint"]["events"] == list(ACCEPTED_EVENTS)
    assert list(_endpoint_row(widened_id)["events"]) == list(ACCEPTED_EVENTS)

    narrow = _create_endpoint(
        call_api,
        admin_token,
        url="https://narrow.example.test/in",
        events=["payout.paid"],
    )

    status, listing = call_api("GET", WEBHOOKS, token=admin_token)
    assert status == 200, listing
    by_id = {ep["id"]: ep["events"] for ep in listing["endpoints"]}
    assert by_id[narrow["endpoint"]["id"]] == ["payout.paid"]
    assert by_id[everything["endpoint"]["id"]] == list(ACCEPTED_EVENTS)
    assert by_id[widened_id] == list(ACCEPTED_EVENTS)


def test_update_endpoint_fields_and_validation(admin_token, call_api):
    created = _create_endpoint(
        call_api,
        admin_token,
        url="https://hooks.example.test/v1",
        events=["lead.created"],
        description="Initial",
    )
    ep_id = created["endpoint"]["id"]

    status, updated = call_api(
        "PATCH",
        f"{WEBHOOKS}/{ep_id}",
        token=admin_token,
        body={
            "url": " https://hooks.example.test/v2 ",
            "description": "Updated desc",
            "events": ["lead.created", "lead.won"],
        },
    )
    assert status == 200, updated
    assert set(updated) == {"endpoint"}
    assert updated["endpoint"]["url"] == "https://hooks.example.test/v2"
    assert updated["endpoint"]["description"] == "Updated desc"
    assert updated["endpoint"]["events"] == ["lead.created", "lead.won"]

    bad_cases = [
        ({"url": "https://169.254.169.254/x"}, "invalid_url"),
        ({"events": []}, "invalid_events"),
        ({"events": ["lead.deleted"]}, "invalid_events"),
        ({"events": ["lead.created", "lead.created"]}, "invalid_events"),
        ({"events": ["webhook.test"]}, "invalid_events"),
        ({"description": "x" * 101}, "invalid_description"),
        ({"description": "bad\nline"}, "invalid_description"),
        ({"colour": "red"}, "invalid_field"),
        ({"enabled": "true"}, "invalid_field"),
    ]
    for bad_body, expected_code in bad_cases:
        err_status, err_body = call_api(
            "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body=bad_body
        )
        assert err_status == 400, (bad_body, err_body)
        assert err_body["code"] == expected_code

    stored = _endpoint_row(ep_id)
    assert stored["url"] == "https://hooks.example.test/v2"
    assert stored["description"] == "Updated desc"
    assert list(stored["events"]) == ["lead.created", "lead.won"]


def test_enable_switched_off_failing_endpoint_resets_counters(admin_token, call_api):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    earlier = datetime.now(timezone.utc) - timedelta(hours=25)
    with get_conn() as conn:
        conn.execute(
            """UPDATE webhook_endpoints
                  SET enabled = FALSE,
                      consecutive_failures = 10,
                      failing_since = ?,
                      disabled_reason = 'failing',
                      disabled_at = ?
                WHERE id = ?""",
            (earlier, datetime.now(timezone.utc), ep_id),
        )

    status, body = call_api(
        "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body={"enabled": True}
    )
    assert status == 200, body
    ep = body["endpoint"]
    assert ep["enabled"] is True
    assert ep["consecutive_failures"] == 0
    assert ep["disabled_reason"] is None
    assert ep["disabled_at"] is None

    stored = _endpoint_row(ep_id)
    assert stored["enabled"] is True
    assert stored["consecutive_failures"] == 0
    assert stored["failing_since"] is None
    assert stored["disabled_reason"] is None
    assert stored["disabled_at"] is None


def test_disable_endpoint_marks_pending_deliveries_endpoint_disabled(admin_token, call_api):
    first = _create_endpoint(call_api, admin_token, url="https://first.example.test/in")
    second = _create_endpoint(call_api, admin_token, url="https://second.example.test/in")
    for ep in (first, second):
        st, _ = call_api(
            "PATCH",
            f"{WEBHOOKS}/{ep['endpoint']['id']}",
            token=admin_token,
            body={"enabled": True},
        )
        assert st == 200

    d1, _, _ = _seed_delivery(first["endpoint"]["id"], status="pending")
    d2, _, _ = _seed_delivery(second["endpoint"]["id"], status="pending")

    status, body = call_api(
        "PATCH",
        f"{WEBHOOKS}/{first['endpoint']['id']}",
        token=admin_token,
        body={"enabled": False},
    )
    assert status == 200, body
    assert body["endpoint"]["enabled"] is False
    assert body["endpoint"]["pending"] == 0

    rows = {row["id"]: row for row in deliveries()}
    assert rows[d1]["status"] == "failed"
    assert rows[d1]["last_error"] == "endpoint_disabled"
    assert rows[d2]["status"] == "pending"
    assert rows[d2]["last_error"] is None


def test_rotate_secret_immediately_replaces_signing_secret(
    admin_token, call_api, monkeypatch
):
    with tls_receiver("hooks.example.test") as receiver:
        url = f"https://hooks.example.test:{receiver.port}/in"
        created = _create_endpoint(call_api, admin_token, url=url)
        ep_id = created["endpoint"]["id"]
        old_secret = created["secret"]

        status, rotated = call_api(
            "POST", f"{WEBHOOKS}/{ep_id}/secret", token=admin_token, body={}
        )
        assert status == 200, rotated
        assert set(rotated) == {"secret", "secret_fingerprint"}
        new_secret = rotated["secret"]
        assert new_secret.startswith("ptwh_")
        assert new_secret != old_secret
        assert rotated["secret_fingerprint"] == new_secret[:12]

        monkeypatch.setattr(webhook_http, "send", tls_sender(receiver))
        test_status, result = call_api(
            "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
        )
        assert test_status == 200
        assert result["delivered"] is True

        _, _, headers, raw_body = receiver.requests[-1]
        sig = {k.lower(): v for k, v in headers.items()}["partnertype-signature"]
        affiliate.verify_signature(sig, raw_body, new_secret)
        with pytest.raises(affiliate.AffiliateError):
            affiliate.verify_signature(sig, raw_body, old_secret)

        with get_conn() as conn:
            conn.execute(
                "UPDATE webhook_endpoints SET secret_ciphertext = 'not-a-fernet-token' WHERE id = ?",
                (ep_id,),
            )
        bad_status, bad_result = call_api(
            "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
        )
        assert bad_status == 200
        assert bad_result["delivered"] is False
        assert bad_result["status"] is None
        assert bad_result["error"] == "secret_unreadable"


def test_delete_endpoint_removes_deliveries_and_second_delete_is_404(admin_token, call_api):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    _seed_delivery(ep_id, status="failed")
    _seed_delivery(ep_id, status="delivered", is_test=True)
    assert len(deliveries()) == 2

    status, body = call_api("DELETE", f"{WEBHOOKS}/{ep_id}", token=admin_token)
    assert status == 200
    assert body == {"deleted": True}
    assert _endpoint_count() == 0
    assert deliveries() == []

    second_status, second_body = call_api("DELETE", f"{WEBHOOKS}/{ep_id}", token=admin_token)
    assert second_status == 404
    assert second_body["code"] == "not_found"


def test_create_endpoint_limit_refuses_eleventh(admin_token, call_api):
    for i in range(10):
        _create_endpoint(call_api, admin_token, url=f"https://hooks{i}.example.test/in")
    assert _endpoint_count() == 10

    status, body = call_api(
        "POST",
        WEBHOOKS,
        token=admin_token,
        body={"url": "https://hooks10.example.test/in", "events": ["lead.created"]},
    )
    assert status == 409
    assert body["code"] == "too_many_endpoints"
    assert _endpoint_count() == 10


def test_deliveries_history_default_limit_before_and_no_body(
    admin_token, call_api, monkeypatch
):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    seeded_ids = []
    for _ in range(55):
        did, _, _ = _seed_delivery(ep_id, status="delivered")
        seeded_ids.append(did)

    send_fn, _ = recording_sender(200)
    monkeypatch.setattr(webhook_http, "send", send_fn)
    test_status, test_result = call_api(
        "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
    )
    assert test_status == 200
    test_delivery_id = test_result["delivery_id"]

    status, page1 = call_api("GET", f"{WEBHOOKS}/{ep_id}/deliveries", token=admin_token)
    assert status == 200, page1
    assert set(page1) == {"deliveries"}
    items = page1["deliveries"]
    assert len(items) == 50
    assert items[0]["id"] == test_delivery_id
    assert items[0]["is_test"] is True
    assert items[0]["type"] == "webhook.test"
    for item in items:
        assert set(item) == DELIVERY_KEYS
        assert "body" not in item

    status, small = call_api(
        "GET", f"{WEBHOOKS}/{ep_id}/deliveries?limit=10", token=admin_token
    )
    assert status == 200
    assert len(small["deliveries"]) == 10
    cursor = small["deliveries"][-1]["id"]

    status, older = call_api(
        "GET",
        f"{WEBHOOKS}/{ep_id}/deliveries?limit=10&before={cursor}",
        token=admin_token,
    )
    assert status == 200
    assert len(older["deliveries"]) == 10
    assert all(item["id"] < cursor for item in older["deliveries"])
    assert [item["id"] for item in older["deliveries"]] == sorted(
        [item["id"] for item in older["deliveries"]], reverse=True
    )

    for bad_qs in ("limit=0", "limit=101", "limit=abc", "before=0", "before=abc"):
        bad_status, bad_body = call_api(
            "GET", f"{WEBHOOKS}/{ep_id}/deliveries?{bad_qs}", token=admin_token
        )
        assert bad_status == 400, bad_qs
        assert bad_body["code"] == "invalid_field"


def test_resend_requeues_same_event_and_enforces_conflicts(
    admin_token, partner_user, call_api, monkeypatch
):
    with tls_receiver("hooks.example.test") as receiver:
        receiver.respond(status=500)
        url = f"https://hooks.example.test:{receiver.port}/in"
        created = _create_endpoint(call_api, admin_token, url=url, events=["lead.created"])
        ep_id = created["endpoint"]["id"]
        st, _ = call_api(
            "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body={"enabled": True}
        )
        assert st == 200

        create_lead(
            partner_user,
            {
                "client_name": "Resend Client",
                "client_email": "resend@test.pl",
                "company": "Resend Co",
                "value": 5000,
            },
        )
        events_before = outbox()
        assert len(events_before) == 1
        original_event_id = events_before[0]["id"]
        original_body = events_before[0]["body"].encode("utf-8")

        webhooks.tick(send=tls_sender(receiver))
        row = deliveries()[0]
        with get_conn() as conn:
            conn.execute(
                """UPDATE webhook_deliveries
                      SET status = 'failed',
                          attempts = 8,
                          last_status = 500,
                          last_error = 'http_status'
                    WHERE id = ?""",
                (row["id"],),
            )

        status, resent = call_api(
            "POST",
            f"{WEBHOOKS}/deliveries/{row['id']}/resend",
            token=admin_token,
            body={},
        )
        assert status == 200, resent
        assert set(resent) == {"delivery"}
        d_view = resent["delivery"]
        assert set(d_view) == DELIVERY_KEYS
        assert d_view["id"] == row["id"]
        assert d_view["event_id"] == original_event_id
        assert d_view["status"] == "pending"
        assert d_view["attempts"] == 0
        assert d_view["last_status"] is None
        assert d_view["last_error"] is None
        assert d_view["delivered_at"] is None
        assert d_view["next_attempt_at"] is not None

        # Pending delivery cannot be resent again.
        pending_status, pending_body = call_api(
            "POST",
            f"{WEBHOOKS}/deliveries/{row['id']}/resend",
            token=admin_token,
            body={},
        )
        assert pending_status == 409
        assert pending_body["code"] == "already_pending"

        # Next tick sends the exact same event id and body bytes as attempt 1.
        receiver.requests.clear()
        receiver.respond(status=200)
        tick_res = webhooks.tick(send=tls_sender(receiver))
        assert tick_res["delivered"] == 1
        assert len(receiver.requests) == 1
        _, _, headers, raw_body = receiver.requests[0]
        lower = {k.lower(): v for k, v in headers.items()}
        assert lower["partnertype-event-id"] == original_event_id
        assert lower["partnertype-delivery-attempt"] == "1"
        assert raw_body == original_body

        # A delivered delivery can also be resent while the endpoint is on.
        delivered_resend, delivered_body = call_api(
            "POST",
            f"{WEBHOOKS}/deliveries/{row['id']}/resend",
            token=admin_token,
            body={},
        )
        assert delivered_resend == 200
        assert delivered_body["delivery"]["status"] == "pending"
        assert delivered_body["delivery"]["attempts"] == 0

        # Test delivery cannot be resent.
        monkeypatch.setattr(webhook_http, "send", tls_sender(receiver))
        t_st, t_body = call_api(
            "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
        )
        assert t_st == 200
        test_resend, test_err = call_api(
            "POST",
            f"{WEBHOOKS}/deliveries/{t_body['delivery_id']}/resend",
            token=admin_token,
            body={},
        )
        assert test_resend == 409
        assert test_err["code"] == "test_delivery"

        # Disabling the endpoint refuses resend with endpoint_off.
        off_st, _ = call_api(
            "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body={"enabled": False}
        )
        assert off_st == 200
        off_resend, off_err = call_api(
            "POST",
            f"{WEBHOOKS}/deliveries/{row['id']}/resend",
            token=admin_token,
            body={},
        )
        assert off_resend == 409
        assert off_err["code"] == "endpoint_off"


def test_test_button_rate_limit_blocks_sixth_within_minute(
    admin_token, call_api, call_api_details, monkeypatch
):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    send_fn, calls = recording_sender(200)
    monkeypatch.setattr(webhook_http, "send", send_fn)

    for _ in range(5):
        status, body = call_api(
            "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
        )
        assert status == 200
        assert body["delivered"] is True

    limited_status, limited_body, limited_headers, _ = call_api_details(
        "POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={}
    )
    assert limited_status == 429
    assert limited_body["code"] == "rate_limited"
    assert isinstance(limited_body["retry_after"], int)
    assert limited_body["retry_after"] >= 1
    assert limited_headers.get("Retry-After") == str(limited_body["retry_after"])
    assert len(calls) == 5


def test_non_admin_roles_forbidden_and_unknown_ids_not_found(
    admin_token, manager_user, partner_user, observer_token, call_api
):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    delivery_id, _, _ = _seed_delivery(ep_id, status="failed")

    routes = [
        ("GET", WEBHOOKS, None),
        ("POST", WEBHOOKS, {"url": "https://hooks.example.test/a", "events": ["lead.created"]}),
        ("PATCH", f"{WEBHOOKS}/{ep_id}", {"description": "Nope"}),
        ("DELETE", f"{WEBHOOKS}/{ep_id}", None),
        ("POST", f"{WEBHOOKS}/{ep_id}/secret", {}),
        ("POST", f"{WEBHOOKS}/{ep_id}/test", {}),
        ("GET", f"{WEBHOOKS}/{ep_id}/deliveries", None),
        ("POST", f"{WEBHOOKS}/deliveries/{delivery_id}/resend", {}),
    ]

    for method, path, body in routes:
        anon_status, _ = call_api(method, path, body=body)
        assert anon_status == 401, (method, path)

    role_tokens = [
        ("manager", login(call_api, manager_user)),
        ("observer", observer_token),
        ("partner", login(call_api, partner_user)),
    ]
    for role, token in role_tokens:
        for method, path, body in routes:
            st, _ = call_api(method, path, token=token, body=body)
            assert st == 403, (role, method, path)

    # Handler-level guard enforces admin-only even when invoked directly.
    for role in ("manager", "observer", "partner"):
        actor = {"id": 999, "role": role}
        for action in (
            "webhooks_list",
            "webhooks_create",
            "webhooks_update",
            "webhooks_delete",
            "webhooks_secret",
            "webhooks_test",
            "webhooks_deliveries",
            "webhooks_resend",
        ):
            st, _ = webhooks.handle_route(action, actor, {"id": str(ep_id)}, {}, {})
            assert st == 403, (role, action)

    # Unknown ids return 404 across every id-based route.
    missing_routes = [
        ("PATCH", f"{WEBHOOKS}/999999", {"description": "x"}),
        ("DELETE", f"{WEBHOOKS}/999999", None),
        ("POST", f"{WEBHOOKS}/999999/secret", {}),
        ("POST", f"{WEBHOOKS}/999999/test", {}),
        ("GET", f"{WEBHOOKS}/999999/deliveries", None),
        ("POST", f"{WEBHOOKS}/deliveries/999999/resend", {}),
    ]
    for method, path, body in missing_routes:
        st, resp = call_api(method, path, token=admin_token, body=body)
        assert st == 404, (method, path, resp)
        assert resp["code"] == "not_found"


def test_audit_logs_every_admin_action_with_host_fingerprint_or_delivery_id_only(
    admin_user, admin_token, call_api, monkeypatch
):
    secret_url = "https://hooks.example.test/s3cr3t-path?k=v"
    send_fn, _ = recording_sender(200)
    monkeypatch.setattr(webhook_http, "send", send_fn)

    recorded_calls = []

    audit.log.reset_mock()
    status, created = call_api(
        "POST",
        WEBHOOKS,
        token=admin_token,
        body={"url": secret_url, "events": ["lead.created"], "description": "Audit"},
    )
    assert status == 201
    ep_id = created["endpoint"]["id"]
    first_secret = created["secret"]
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.create",
        "webhook_endpoint",
        str(ep_id),
        "hooks.example.test",
    )

    audit.log.reset_mock()
    status, _ = call_api(
        "PATCH",
        f"{WEBHOOKS}/{ep_id}",
        token=admin_token,
        body={"description": "Audit changed", "enabled": True},
    )
    assert status == 200
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.update",
        "webhook_endpoint",
        str(ep_id),
        "hooks.example.test",
    )

    audit.log.reset_mock()
    status, _ = call_api("POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={})
    assert status == 200
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.test",
        "webhook_endpoint",
        str(ep_id),
        "hooks.example.test",
    )

    audit.log.reset_mock()
    status, rotated = call_api(
        "POST", f"{WEBHOOKS}/{ep_id}/secret", token=admin_token, body={}
    )
    assert status == 200
    second_secret = rotated["secret"]
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.secret",
        "webhook_endpoint",
        str(ep_id),
        rotated["secret_fingerprint"],
    )

    delivery_id, _, _ = _seed_delivery(ep_id, status="failed")
    audit.log.reset_mock()
    status, _ = call_api(
        "POST", f"{WEBHOOKS}/deliveries/{delivery_id}/resend", token=admin_token, body={}
    )
    assert status == 200
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.resend",
        "webhook_delivery",
        str(delivery_id),
        str(delivery_id),
    )

    audit.log.reset_mock()
    status, _ = call_api("DELETE", f"{WEBHOOKS}/{ep_id}", token=admin_token)
    assert status == 200
    assert audit.log.call_count == 1
    recorded_calls.append(audit.log.call_args)
    actor, action, entity, entity_id, detail = audit.log.call_args.args
    assert actor["id"] == admin_user["id"]
    assert (action, entity, entity_id, detail) == (
        "webhook.delete",
        "webhook_endpoint",
        str(ep_id),
        "hooks.example.test",
    )

    forbidden_substrings = ("s3cr3t-path", "k=v", first_secret, second_secret)
    for call in recorded_calls:
        serialised = repr(call.args) + repr(call.kwargs)
        for forbidden in forbidden_substrings:
            assert forbidden not in serialised


def test_audit_writes_nothing_on_refused_requests(
    admin_token, partner_user, call_api, monkeypatch
):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    failed_id, _, _ = _seed_delivery(ep_id, status="failed")
    test_id, _, _ = _seed_delivery(ep_id, status="delivered", is_test=True)
    partner_tok = login(call_api, partner_user)

    send_fn, _ = recording_sender(200)
    monkeypatch.setattr(webhook_http, "send", send_fn)
    for _ in range(5):
        st, _ = call_api("POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={})
        assert st == 200

    audit.log.reset_mock()

    # 400 invalid_url and invalid_field
    st, _ = call_api(
        "POST",
        WEBHOOKS,
        token=admin_token,
        body={"url": "http://hooks.example.test/in", "events": ["lead.created"]},
    )
    assert st == 400
    st, _ = call_api(
        "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body={"colour": "red"}
    )
    assert st == 400

    # 403 non-admin
    st, _ = call_api("DELETE", f"{WEBHOOKS}/{ep_id}", token=partner_tok)
    assert st == 403

    # 404 unknown id
    st, _ = call_api("DELETE", f"{WEBHOOKS}/999999", token=admin_token)
    assert st == 404
    st, _ = call_api("POST", f"{WEBHOOKS}/999999/secret", token=admin_token, body={})
    assert st == 404
    st, _ = call_api("POST", f"{WEBHOOKS}/999999/test", token=admin_token, body={})
    assert st == 404
    st, _ = call_api("POST", f"{WEBHOOKS}/deliveries/999999/resend", token=admin_token, body={})
    assert st == 404

    # 409 conflicts (endpoint_off, test_delivery)
    st, _ = call_api(
        "POST", f"{WEBHOOKS}/deliveries/{failed_id}/resend", token=admin_token, body={}
    )
    assert st == 409
    st, _ = call_api(
        "POST", f"{WEBHOOKS}/deliveries/{test_id}/resend", token=admin_token, body={}
    )
    assert st == 409

    # 429 rate_limited
    st, _ = call_api("POST", f"{WEBHOOKS}/{ep_id}/test", token=admin_token, body={})
    assert st == 429

    assert audit.log.call_count == 0


def test_create_serializes_concurrent_requests_at_endpoint_cap(admin_token, call_api):
    for i in range(9):
        _create_endpoint(call_api, admin_token, url=f"https://hooks{i}.example.test/in")
    assert _endpoint_count() == 9

    holder = get_conn()
    holder.begin()
    holder.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('webhook_endpoints:create', 0))"
    )
    raw_secret = webhooks.new_secret()
    holder.execute(
        """INSERT INTO webhook_endpoints (
               url, description, events, secret_ciphertext, secret_fingerprint, enabled
           )
           VALUES (?, '', ?, ?, ?, FALSE)""",
        (
            "https://hooks9.example.test/in",
            ["lead.created"],
            webhooks._cipher().encrypt(raw_secret.encode()).decode(),
            webhooks._fingerprint(raw_secret),
        ),
    )

    outcomes = []
    errors = []

    def create_eleventh():
        try:
            outcomes.append(
                call_api(
                    "POST",
                    WEBHOOKS,
                    token=admin_token,
                    body={"url": "https://hooks10.example.test/in", "events": ["lead.created"]},
                )
            )
        except Exception as exc:
            errors.append(exc)

    thread = threading.Thread(target=create_eleventh)
    thread.start()
    try:
        thread.join(timeout=0.25)
        assert thread.is_alive()
        holder.commit()
    finally:
        holder.close()
        thread.join(timeout=10)

    assert errors == []
    assert len(outcomes) == 1
    status, body = outcomes[0]
    assert status == 409, body
    assert body["code"] == "too_many_endpoints"
    assert _endpoint_count() == 10


def test_resend_waits_for_endpoint_lock_and_refuses_concurrent_switch_off(
    admin_token, call_api
):
    created = _create_endpoint(call_api, admin_token)
    ep_id = created["endpoint"]["id"]
    st, _ = call_api(
        "PATCH", f"{WEBHOOKS}/{ep_id}", token=admin_token, body={"enabled": True}
    )
    assert st == 200
    delivery_id, _, _ = _seed_delivery(ep_id, status="failed")

    holder = get_conn()
    holder.begin()
    holder.execute(
        "SELECT enabled FROM webhook_endpoints WHERE id = ? FOR UPDATE",
        (ep_id,),
    )
    holder.execute(
        "UPDATE webhook_endpoints SET enabled = FALSE WHERE id = ?",
        (ep_id,),
    )

    outcomes = []
    errors = []

    def resend_delivery():
        try:
            outcomes.append(
                call_api(
                    "POST",
                    f"{WEBHOOKS}/deliveries/{delivery_id}/resend",
                    token=admin_token,
                    body={},
                )
            )
        except Exception as exc:
            errors.append(exc)

    thread = threading.Thread(target=resend_delivery)
    thread.start()
    try:
        thread.join(timeout=0.25)
        assert thread.is_alive()
        holder.commit()
    finally:
        holder.close()
        thread.join(timeout=10)

    assert errors == []
    assert len(outcomes) == 1
    status, body = outcomes[0]
    assert status == 409, body
    assert body["code"] == "endpoint_off"

    row = [r for r in deliveries() if r["id"] == delivery_id][0]
    assert row["status"] == "failed"
