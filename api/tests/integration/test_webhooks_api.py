"""Outgoing webhooks: what the administrator can do through the API."""
import functools
import json

import pytest

from api import affiliate, webhook_http, webhooks
from api.db import get_conn
from api.tests.integration.affiliate_helpers import login
from api.tests.integration.webhook_helpers import (
    deliveries,
    fake_resolver,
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
