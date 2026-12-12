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
REFUNDED = "affiliate.conversion_refunded"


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


def _refund(secret, order_id, amount=None):
    payload = {"event": "order.refunded", "order_id": order_id}
    if amount is not None:
        payload["amount"] = amount
    response = post_webhook(secret, payload)
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def _refunded(conversion_id, status, refunded_amount, order_id, *, partner_id,
              lead_id=None, amount="1000.00"):
    return {
        "conversion_id": conversion_id,
        "status": status,
        "partner_id": partner_id,
        "lead_id": lead_id,
        "amount": amount,
        "refunded_amount": refunded_amount,
        "currency": "PLN",
        "is_renewal": False,
        "order_id": order_id,
    }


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


def test_a_batch_rejection_sends_one_event_per_order_it_rejected(
    call_api, admin_user, partner_user, secret,
):
    link = link_for(partner_user)
    pending = _order(secret, "BATCH-P", link["code"])
    unattributed = _order(secret, "BATCH-U")
    approved = _order(secret, "BATCH-A", link["code"])
    affiliate.approve(admin_user, [approved])
    assert _row(approved)["status"] == "approved"
    endpoint_for(events=(REJECTED,))

    status, body = _reject(
        call_api, login(call_api, admin_user),
        [pending, unattributed, approved, 999999],
    )

    assert status == 200, body
    assert body["results"] == [
        {"id": pending, "result": "rejected"},
        {"id": unattributed, "result": "rejected"},
        {"id": approved, "result": "skipped", "status": "approved"},
        {"id": 999999, "result": "skipped", "status": None},
    ]
    assert _sent(REJECTED) == [
        {
            "conversion_id": pending,
            "status": "rejected",
            "previous_status": "pending",
            "partner_id": partner_user["id"],
            "amount": "1000.00",
            "currency": "PLN",
            "order_id": "BATCH-P",
        },
        {
            "conversion_id": unattributed,
            "status": "rejected",
            "previous_status": "unattributed",
            "partner_id": None,
            "amount": "1000.00",
            "currency": "PLN",
            "order_id": "BATCH-U",
        },
    ]
    assert _row(approved)["status"] == "approved"


def test_rejecting_an_order_twice_sends_one_event(call_api, admin_user, secret):
    conv_id = _order(secret, "TWICE-1")
    endpoint_for(events=(REJECTED,))
    token = login(call_api, admin_user)

    status, body = _reject(call_api, token, [conv_id, conv_id])
    assert status == 200, body
    assert [item["result"] for item in body["results"]] == ["rejected"]
    assert _types() == [REJECTED]

    status, body = _reject(call_api, token, [conv_id])
    assert status == 200, body
    assert body["results"] == [{"id": conv_id, "result": "skipped", "status": "rejected"}]
    assert _types() == [REJECTED]


def test_a_rejection_that_rolls_back_leaves_no_event(admin_user, secret):
    pending = _order(secret, "ROLL-P")
    unattributed = _order(secret, "ROLL-U")
    endpoint_for(events=(REJECTED,))

    with patch.object(
        webhooks, "on_conversion_rejected",
        side_effect=_stop_after("on_conversion_rejected"),
    ):
        with pytest.raises(RuntimeError):
            affiliate.reject(admin_user, [pending, unattributed])

    for conv_id in (pending, unattributed):
        row = _row(conv_id)
        assert row["status"] in ("pending", "unattributed")
        assert row["decided_at"] is None
    assert outbox() == []

    affiliate.reject(admin_user, [pending])
    assert _types() == [REJECTED]
    assert _row(pending)["status"] == "rejected"


def test_an_address_that_listens_to_other_events_receives_no_rejection(
    call_api, admin_user, secret,
):
    conv_id = _order(secret, "OTHER-1")
    created_only = endpoint_for(
        url="https://hooks.example.test/created",
        events=("affiliate.conversion_created",),
    )
    rejected_only = endpoint_for(
        url="https://hooks.example.test/rejected", events=(REJECTED,),
    )

    status, body = _reject(call_api, login(call_api, admin_user), [conv_id])
    assert status == 200, body
    assert webhooks.tick(send=recording_sender()[0])["delivered"] == 1

    sent = deliveries()
    assert len(sent) == 1
    assert sent[0]["endpoint_id"] == rejected_only["id"]
    assert sent[0]["endpoint_id"] != created_only["id"]
    assert _types() == [REJECTED]


def test_only_an_administrator_rejection_sends_an_event(
    call_api, admin_user, manager_user, partner_user, secret,
):
    conv_id = _order(secret, "ROLE-1")
    endpoint_for(events=(REJECTED,))

    for user in (manager_user, partner_user):
        status, _ = _reject(call_api, login(call_api, user), [conv_id])
        assert status == 403
    status, _ = call_api("POST", REJECT, body={"ids": [conv_id]})
    assert status == 401
    assert _row(conv_id)["status"] == "unattributed"
    assert outbox() == []

    status, body = _reject(call_api, login(call_api, admin_user), [conv_id])
    assert status == 200, body
    assert _types() == [REJECTED]


# ─── Refunds ─────────────────────────────────────────────────────────────────


def test_every_growth_of_a_refund_after_approval_reaches_an_address_subscribed_to_refunds(
    call_api, admin_user, partner_user, secret, caplog,
):
    caplog.set_level(logging.WARNING, logger="api.webhooks")
    link = link_for(partner_user)
    conv_id = _order(secret, "RF-1", link["code"])
    [approved] = affiliate.approve(admin_user, [conv_id])
    with get_conn() as conn:
        lead_before = dict(conn.execute(
            "SELECT commission, commission_paid_at, status FROM leads WHERE id = ?",
            (approved["lead_id"],),
        ).fetchone())
    _subscribe(call_api, admin_user, list(webhooks.EVENTS))

    assert _refund(secret, "RF-1", "300.00") == {
        "status": "refund_after_approval", "conversion_id": conv_id}
    assert _refund(secret, "RF-1")["status"] == "refund_after_approval"
    _refund(secret, "RF-1")

    assert _types() == [REFUNDED, REFUNDED]
    assert _sent(REFUNDED) == [
        _refunded(conv_id, "refund_after_approval", "300.00", "RF-1",
                  partner_id=partner_user["id"], lead_id=approved["lead_id"]),
        _refunded(conv_id, "refund_after_approval", "1000.00", "RF-1",
                  partner_id=partner_user["id"], lead_id=approved["lead_id"]),
    ]
    with get_conn() as conn:
        lead_after = dict(conn.execute(
            "SELECT commission, commission_paid_at, status FROM leads WHERE id = ?",
            (approved["lead_id"],),
        ).fetchone())
    assert lead_after == lead_before

    send_fn, _calls = recording_sender()
    assert webhooks.tick(send=send_fn)["delivered"] == 2
    _no_lost_event(caplog)
