"""Outgoing webhook events that tell how an affiliate order ends: rejected, refunded or waiting for review."""
import logging
from unittest.mock import patch

import pytest

from api import affiliate, webhooks
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, enable, link_for, login, post_webhook, set_affiliate_settings,
)
from api.tests.integration.test_webhooks_events import _assert_event
from api.tests.integration.webhook_helpers import (
    deliveries, endpoint_for, outbox, recording_sender,
)

REJECT = "/api/affiliate/conversions/reject"
REJECTED = "affiliate.conversion_rejected"
CREATED = "affiliate.conversion_created"
REFUNDED = "affiliate.conversion_refunded"
FLAGGED = "affiliate.conversion_flagged"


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


def test_a_refund_before_approval_sends_the_status_and_the_total_refunded(
    partner_user, secret,
):
    link = link_for(partner_user)
    conv_id = _order(secret, "RB-1", link["code"])
    endpoint_for(events=(REFUNDED,))

    assert _refund(secret, "RB-1", "300.00")["status"] == "pending"
    assert _sent(REFUNDED) == [
        _refunded(conv_id, "pending", "300.00", "RB-1", partner_id=partner_user["id"]),
    ]

    assert _refund(secret, "RB-1")["status"] == "refunded"
    assert _sent(REFUNDED) == [
        _refunded(conv_id, "pending", "300.00", "RB-1", partner_id=partner_user["id"]),
        _refunded(conv_id, "refunded", "1000.00", "RB-1", partner_id=partner_user["id"]),
    ]

    assert _refund(secret, "RB-1")["status"] == "refunded"
    assert len(_sent(REFUNDED)) == 2


def test_a_refund_on_an_unattributed_order_is_sent_with_a_null_partner(secret):
    conv_id = _order(secret, "RU-1")
    assert _row(conv_id)["status"] == "unattributed"
    endpoint_for(events=(REFUNDED,))

    assert _refund(secret, "RU-1", "250.00")["status"] == "unattributed"

    assert _sent(REFUNDED) == [
        _refunded(conv_id, "unattributed", "250.00", "RU-1", partner_id=None),
    ]


def test_a_repeated_zero_or_smaller_refund_sends_nothing(partner_user, secret):
    conv_id = _order(secret, "RZ-1", link_for(partner_user)["code"])
    endpoint_for(events=(REFUNDED,))

    _refund(secret, "RZ-1", "500.00")
    assert len(_sent(REFUNDED)) == 1

    for amount in ("500.00", "0.00", "200.00"):
        _refund(secret, "RZ-1", amount)
    assert len(_sent(REFUNDED)) == 1
    assert _row(conv_id)["refunded_amount"] == 500


def test_a_refund_on_a_rejected_order_changes_nothing_and_sends_nothing(
    admin_user, partner_user, secret,
):
    link = link_for(partner_user)
    rejected = _order(secret, "RR-1", link["code"])
    affiliate.reject(admin_user, [rejected])
    other = _order(secret, "RR-2", link["code"])
    endpoint_for(events=(REFUNDED,))

    _refund(secret, "RR-1")
    row = _row(rejected)
    assert row["status"] == "rejected"
    assert row["refunded_amount"] is None
    assert row["refunded_at"] is None

    _refund(secret, "RR-2", "500.00")
    assert [event["conversion_id"] for event in _sent(REFUNDED)] == [other]
    assert len(outbox()) == 1


def test_a_refund_on_a_reversed_order_changes_nothing_and_sends_nothing(
    admin_user, partner_user, secret,
):
    conv_id = _order(secret, "RV-1", link_for(partner_user)["code"])
    affiliate.approve(admin_user, [conv_id])
    endpoint_for(events=(REFUNDED,))

    _refund(secret, "RV-1")
    assert [event["refunded_amount"] for event in _sent(REFUNDED)] == ["1000.00"]
    assert affiliate.reverse(admin_user, conv_id)["status"] == "reversed"
    before = _row(conv_id)

    assert _refund(secret, "RV-1")["status"] == "reversed"

    after = _row(conv_id)
    assert after["status"] == "reversed"
    assert after["refunded_amount"] == 1000
    assert after["refunded_at"] == before["refunded_at"]
    assert len(_sent(REFUNDED)) == 1


def test_a_refund_on_a_reversed_row_with_a_partial_total_changes_nothing_and_sends_nothing(
    partner_user, secret,
):
    link = link_for(partner_user)
    reversed_id = _order(secret, "RV-2", link["code"])
    other = _order(secret, "RV-3", link["code"])
    endpoint_for(events=(REFUNDED,))
    # A state reverse() never produces; it stands for a row written by hand.
    with get_conn() as conn:
        conn.execute(
            """UPDATE affiliate_conversions
                  SET status = 'reversed', refunded_amount = 300, refunded_at = now()
                WHERE id = ?""",
            (reversed_id,),
        )
    before = _row(reversed_id)

    _refund(secret, "RV-2", "500.00")

    after = _row(reversed_id)
    assert after["status"] == "reversed"
    assert after["refunded_amount"] == 300
    assert after["refunded_at"] == before["refunded_at"]

    _refund(secret, "RV-3", "500.00")
    assert [event["conversion_id"] for event in _sent(REFUNDED)] == [other]
    assert len(outbox()) == 1


def test_a_refund_kept_before_its_order_is_sent_when_the_order_arrives(
    partner_user, secret,
):
    code = link_for(partner_user)["code"]
    endpoint_for(events=(CREATED, REFUNDED))

    assert _refund(secret, "HELD-F")["status"] == "refund_before_order"
    assert outbox() == []
    full = post_webhook(secret, {**ORDER, "order_id": "HELD-F", "ref": code}).get_json()
    assert full["status"] == "refunded"

    assert _refund(secret, "HELD-P", "300.00")["status"] == "refund_before_order"
    partial = post_webhook(secret, {**ORDER, "order_id": "HELD-P", "ref": code}).get_json()
    assert partial["status"] == "pending"

    assert _types() == [CREATED, REFUNDED, CREATED, REFUNDED]
    assert _sent(REFUNDED) == [
        _refunded(full["conversion_id"], "refunded", "1000.00", "HELD-F",
                  partner_id=partner_user["id"]),
        _refunded(partial["conversion_id"], "pending", "300.00", "HELD-P",
                  partner_id=partner_user["id"]),
    ]


def test_a_refund_that_rolls_back_leaves_no_event(partner_user, secret):
    conv_id = _order(secret, "RX-1", link_for(partner_user)["code"])
    endpoint_for(events=(REFUNDED,))

    with patch.object(
        webhooks, "on_conversion_refunded",
        side_effect=_stop_after("on_conversion_refunded"),
    ):
        response = post_webhook(secret, {"event": "order.refunded", "order_id": "RX-1"})
    assert response.status_code == 500

    row = _row(conv_id)
    assert row["status"] == "pending"
    assert row["refunded_amount"] is None
    assert outbox() == []

    assert _refund(secret, "RX-1")["status"] == "refunded"
    assert _types() == [REFUNDED]


def test_an_arrival_that_rolls_back_keeps_the_held_refund_and_sends_nothing(
    partner_user, secret,
):
    code = link_for(partner_user)["code"]
    endpoint_for(events=(CREATED, REFUNDED))
    _refund(secret, "HELD-X", "300.00")
    order = {**ORDER, "order_id": "HELD-X", "ref": code}

    with patch.object(
        webhooks, "on_conversion_refunded",
        side_effect=_stop_after("on_conversion_refunded"),
    ):
        response = post_webhook(secret, order)
    assert response.status_code == 500

    with get_conn() as conn:
        assert conn.execute(
            "SELECT count(*) AS n FROM affiliate_conversions WHERE order_id = 'HELD-X'",
        ).fetchone()["n"] == 0
        assert conn.execute(
            "SELECT count(*) AS n FROM affiliate_early_refunds WHERE ref = 'HELD-X'",
        ).fetchone()["n"] == 1
    assert outbox() == []

    response = post_webhook(secret, order)
    assert response.status_code == 200
    assert response.get_json()["status"] == "pending"
    assert _types() == [CREATED, REFUNDED]
    assert _sent(REFUNDED)[0]["refunded_amount"] == "300.00"


# ─── Orders to review ────────────────────────────────────────────────────────


def test_an_order_that_arrives_with_a_review_reason_reaches_an_address_subscribed_to_review(
    call_api, admin_user, partner_user, secret, caplog,
):
    caplog.set_level(logging.WARNING, logger="api.webhooks")
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=2)
    _subscribe(call_api, admin_user, [CREATED, FLAGGED])

    response = post_webhook(secret, {**ORDER, "order_id": "FLAG-1", "ref": click})

    assert response.status_code == 200, response.get_json()
    body = response.get_json()
    assert body["status"] == "pending"
    assert "fast_purchase" in _row(body["conversion_id"])["flags"]
    assert _types() == [CREATED, FLAGGED]
    created = _sent(CREATED)[0]
    assert _sent(FLAGGED)[0] == created
    assert created["status"] == "pending"
    assert created["partner_id"] == partner_user["id"]
    assert created["order_id"] == "FLAG-1"
    assert set(webhooks.CONVERSION_FLAGGED_KEYS) == set(created)
    for event in outbox():
        for word in (*affiliate.FLAG_CODES, "flags", "reason"):
            assert word not in event["body"]

    assert webhooks.tick(send=recording_sender()[0])["delivered"] == 2
    _no_lost_event(caplog)


def test_an_order_with_no_review_reason_sends_no_review_event(
    call_api, admin_user, partner_user, secret,
):
    link = link_for(partner_user)
    _subscribe(call_api, admin_user, [CREATED, FLAGGED])

    _order(secret, "CLEAN-1", link["code"])
    _order(secret, "CLEAN-2")
    assert _types() == [CREATED, CREATED]

    click = click_for(link, partner_user, age_seconds=2)
    flagged = _order(secret, "CLEAN-3", click)

    assert _types() == [CREATED, CREATED, CREATED, FLAGGED]
    assert _sent(FLAGGED)[0]["order_id"] == "CLEAN-3"
    assert _sent(FLAGGED)[0]["conversion_id"] == flagged


def test_a_retried_order_sends_one_review_event(
    call_api, admin_user, partner_user, secret,
):
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    _subscribe(call_api, admin_user, [CREATED, FLAGGED])
    payload = {**ORDER, "order_id": "RETRY-1", "ref": click}

    first = post_webhook(secret, payload)
    second = post_webhook(secret, payload)

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.get_json()["conversion_id"] == first.get_json()["conversion_id"]
    assert _types() == [CREATED, FLAGGED]


def test_a_renewal_sends_no_review_event(
    call_api, admin_user, partner_user, secret,
):
    set_affiliate_settings(recurring_months="12")
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    _subscribe(call_api, admin_user, [CREATED, FLAGGED])

    first = post_webhook(
        secret,
        {**ORDER, "order_id": "SUB-1", "subscription_id": "sub-review-1", "ref": click},
    )
    assert first.status_code == 200, first.get_json()
    assert _types() == [CREATED, FLAGGED]

    renewal = post_webhook(
        secret, {**ORDER, "order_id": "SUB-2", "subscription_id": "sub-review-1"},
    )
    assert renewal.status_code == 200, renewal.get_json()
    assert renewal.get_json()["status"] == "pending"
    assert _row(renewal.get_json()["conversion_id"])["flags"] == []
    assert _types() == [CREATED, FLAGGED, CREATED]


def test_an_order_that_arrives_fully_refunded_sends_no_review_event(
    call_api, admin_user, partner_user, secret,
):
    link = link_for(partner_user)
    _subscribe(call_api, admin_user, [CREATED, REFUNDED, FLAGGED])
    assert _refund(secret, "FULL-1")["status"] == "refund_before_order"

    click = click_for(link, partner_user, age_seconds=2)
    response = post_webhook(secret, {**ORDER, "order_id": "FULL-1", "ref": click})

    assert response.status_code == 200, response.get_json()
    assert response.get_json()["status"] == "refunded"
    assert _types() == [CREATED, REFUNDED]


def test_an_order_that_arrives_partly_refunded_and_to_review_sends_three_events_in_order(
    call_api, admin_user, partner_user, secret,
):
    link = link_for(partner_user)
    _subscribe(call_api, admin_user, [CREATED, REFUNDED, FLAGGED])
    assert _refund(secret, "PART-1", "300.00")["status"] == "refund_before_order"

    click = click_for(link, partner_user, age_seconds=2)
    response = post_webhook(secret, {**ORDER, "order_id": "PART-1", "ref": click})

    assert response.status_code == 200, response.get_json()
    body = response.get_json()
    assert body["status"] == "pending"
    assert _row(body["conversion_id"])["flags"] != []
    assert _types() == [CREATED, REFUNDED, FLAGGED]
    assert _sent(REFUNDED)[0]["refunded_amount"] == "300.00"
    assert _sent(FLAGGED)[0] == _sent(CREATED)[0]


def test_approving_an_order_to_review_sends_no_second_review_event(
    call_api, admin_user, partner_user, secret,
):
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    _subscribe(call_api, admin_user, [FLAGGED, "affiliate.conversion_approved"])
    conv_id = _order(secret, "APPR-1", click)
    assert _types() == [FLAGGED]

    [approved] = affiliate.approve(admin_user, [conv_id], confirm_flagged=True)

    assert approved["result"] == "approved"
    assert _types() == [FLAGGED, "affiliate.conversion_approved"]


def test_an_arrival_that_rolls_back_after_the_review_event_stores_nothing(
    call_api, admin_user, partner_user, secret,
):
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    _subscribe(call_api, admin_user, [CREATED, FLAGGED])
    payload = {**ORDER, "order_id": "ROLL-1", "ref": click}

    with patch.object(
        webhooks, "on_conversion_flagged",
        side_effect=_stop_after("on_conversion_flagged"),
    ):
        response = post_webhook(secret, payload)
    assert response.status_code == 500

    with get_conn() as conn:
        assert conn.execute(
            "SELECT count(*) AS n FROM affiliate_conversions WHERE order_id = 'ROLL-1'",
        ).fetchone()["n"] == 0
    assert outbox() == []

    retry = post_webhook(secret, payload)
    assert retry.status_code == 200
    assert retry.get_json()["status"] == "pending"
    assert _types() == [CREATED, FLAGGED]
