"""Outgoing webhook events that tell how an affiliate order ends: rejected, refunded or waiting for review."""
import logging
from unittest.mock import patch

import pytest

from api import affiliate, webhooks
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, enable, link_for, login, post_webhook,
)
from api.tests.integration.test_webhooks_events import _assert_event
from api.tests.integration.webhook_helpers import (
    deliveries, endpoint_for, outbox, recording_sender,
)

REJECT = "/api/affiliate/conversions/reject"
REJECTED = "affiliate.conversion_rejected"


@pytest.fixture
def secret(admin_user):
    return enable(admin_user)


def _subscribe(call_api, user, events, url="https://hooks.example.test/orders"):
    token = login(call_api, user)
    status, body = call_api(
        "POST", "/api/webhooks", token=token,
        body={"url": url, "events": list(events), "description": ""},
    )
    assert status == 201, body
    endpoint = body["endpoint"]
    status, switched = call_api(
        "PATCH", f"/api/webhooks/{endpoint['id']}", token=token, body={"enabled": True},
    )
    assert status == 200, switched
    return switched["endpoint"]


def _types():
    return [event["type"] for event in outbox()]


def _sent(event_type):
    return [_assert_event(event) for event in outbox() if event["type"] == event_type]


def _row(conversion_id):
    with get_conn() as conn:
        return dict(conn.execute(
            "SELECT * FROM affiliate_conversions WHERE id = ?", (conversion_id,),
        ).fetchone())


def _no_lost_event(caplog):
    lost = [
        record for record in caplog.records
        if record.name == "api.webhooks"
        and record.getMessage().startswith("webhook_enqueue_failed")
    ]
    assert lost == []


def _stop_after(builder_name):
    """A replacement for a webhooks builder that runs the real one, checks it
    wrote an event on the caller's connection, then fails."""
    real = getattr(webhooks, builder_name)

    def _count(conn):
        return conn.execute("SELECT count(*) AS n FROM webhook_events").fetchone()["n"]

    def _wrapper(conn, *args, **kwargs):
        before = _count(conn)
        real(conn, *args, **kwargs)
        assert _count(conn) == before + 1
        raise RuntimeError("stopped after the event")

    return _wrapper


def _order(secret, order_id, ref=None):
    payload = {**ORDER, "order_id": order_id}
    if ref:
        payload["ref"] = ref
    response = post_webhook(secret, payload)
    assert response.status_code == 200, response.get_json()
    return response.get_json()["conversion_id"]


def _reject(call_api, token, ids):
    return call_api("POST", REJECT, token=token, body={"ids": list(ids)})


# ─── Rejected orders ─────────────────────────────────────────────────────────


def test_a_rejected_order_reaches_an_address_subscribed_to_rejections(
    call_api, admin_user, partner_user, secret, caplog,
):
    caplog.set_level(logging.WARNING, logger="api.webhooks")
    endpoint = _subscribe(call_api, admin_user, [REJECTED])
    link = link_for(partner_user)
    conv_id = _order(secret, "REJ-1", link["code"])
    assert _row(conv_id)["status"] == "pending"

    status, body = _reject(call_api, login(call_api, admin_user), [conv_id])

    assert status == 200, body
    assert body == {"results": [{"id": conv_id, "result": "rejected"}]}
    assert _types() == [REJECTED]
    assert _sent(REJECTED) == [{
        "conversion_id": conv_id,
        "status": "rejected",
        "previous_status": "pending",
        "partner_id": partner_user["id"],
        "amount": "1000.00",
        "currency": "PLN",
        "order_id": "REJ-1",
    }]

    send_fn, calls = recording_sender()
    assert webhooks.tick(send=send_fn)["delivered"] == 1
    assert calls[0]["url"] == endpoint["url"]
    assert calls[0]["body"].decode("utf-8") == outbox()[0]["body"]
    _no_lost_event(caplog)
