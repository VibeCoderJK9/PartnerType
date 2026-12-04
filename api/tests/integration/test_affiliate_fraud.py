"""Orders that wait for a person: review reasons on arrival and every approval path."""
from datetime import datetime, timedelta, timezone

import pytest

from api import affiliate
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, conversions, coupon_for, enable, link_for, login, post_webhook,
    set_affiliate_settings, set_fraud_settings,
)


@pytest.fixture
def secret(admin_user):
    return enable(admin_user)


def _report(secret, order_id, click_id, **extra):
    response = post_webhook(secret, {**ORDER, "order_id": order_id, "ref": click_id, **extra})
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def _flags_of(order_id):
    row = next(row for row in conversions() if row["order_id"] == order_id)
    return row.get("flags")


def _age(order_id, days):
    """Pretend the order was paid and reached PartnerType `days` ago."""
    with get_conn() as conn:
        conn.execute(
            """UPDATE affiliate_conversions
                  SET occurred_at = now() - make_interval(days => ?),
                      received_at = now() - make_interval(days => ?)
                WHERE order_id = ?""", (days, days, order_id))


def test_an_order_paid_seconds_after_its_click_waits_for_a_person(
        secret, partner_user, admin_user, call_api):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    link = link_for(partner_user)
    fast_click = click_for(link, partner_user, age_seconds=2)
    slow_click = click_for(link, partner_user, age_seconds=3600)

    fast = _report(secret, "FAST-1", fast_click)
    slow = _report(secret, "SLOW-1", slow_click)

    # A flagged order is a plain pending order; the reason lives next to it.
    assert fast["status"] == "pending"
    assert slow["status"] == "pending"
    assert _flags_of("FAST-1") == ["fast_purchase"]
    assert _flags_of("SLOW-1") == []

    # Staff see the reason in the order list.
    token = login(call_api, admin_user)
    status, body = call_api("GET", "/api/affiliate/conversions?status=pending", token=token)
    assert status == 200
    by_order = {item["order_id"]: item for item in body["items"]}
    assert by_order["FAST-1"]["flags"] == ["fast_purchase"]
    assert by_order["FAST-1"]["status"] == "pending"
    assert by_order["SLOW-1"]["flags"] == []

    # The daily approval leaves the flagged order for a person, also well past
    # the refund window, and approves the clean one of the same age.
    _age("FAST-1", 30)
    _age("SLOW-1", 30)
    assert affiliate.auto_approve() == 1
    statuses = {row["order_id"]: (row["status"], row["lead_id"]) for row in conversions()}
    assert statuses["SLOW-1"][0] == "approved" and statuses["SLOW-1"][1]
    assert statuses["FAST-1"] == ("pending", None)

    status, body = call_api("GET", "/api/affiliate/conversions", token=token)
    assert status == 200
    by_order = {item["order_id"]: item for item in body["items"]}
    assert by_order["SLOW-1"]["flags"] == []
    assert by_order["FAST-1"]["flags"] == ["fast_purchase"]


def _moment():
    """A whole-second moment an hour ago, to pin a click and its order to."""
    return (datetime.now(timezone.utc) - timedelta(hours=1)).replace(microsecond=0)


def _iso(moment):
    return moment.isoformat().replace("+00:00", "Z")


@pytest.mark.parametrize("seconds, expected", [
    (9, ["fast_purchase"]),
    (10, []),
    (11, []),
    (-5, ["fast_purchase"]),
])
def test_fast_purchase_is_judged_by_the_seconds_between_click_and_payment(
        secret, partner_user, seconds, expected):
    clicked_at = _moment()
    click = click_for(link_for(partner_user), partner_user, created_at=clicked_at)
    _report(secret, "ORDER-1", click, occurred_at=_iso(clicked_at + timedelta(seconds=seconds)))
    assert _flags_of("ORDER-1") == expected


def test_a_discount_code_order_is_not_checked_for_a_fast_purchase(secret, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10")
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    result = _report(secret, "CODE-1", click, coupon="SUMMER10")
    assert result["status"] == "pending"
    [row] = conversions()
    assert row["attribution"] == "code"
    assert row["flags"] == []


def test_an_order_without_a_click_id_is_not_checked(secret, partner_user):
    link = link_for(partner_user)
    result = _report(secret, "LINK-1", link["code"])
    assert result["status"] == "pending"
    assert _flags_of("LINK-1") == []


def test_an_unattributed_order_is_not_checked(secret, partner_user):
    result = _report(secret, "NOBODY-1", "unknown-click-0123456789")
    assert result["status"] == "unattributed"
    assert _flags_of("NOBODY-1") == []


def test_a_renewal_is_never_checked_for_a_fast_purchase(secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    _report(secret, "SUB-1", click, subscription_id="sub_1")
    renewal = post_webhook(secret, {**ORDER, "order_id": "SUB-2", "subscription_id": "sub_1"})
    assert renewal.get_json()["status"] == "pending"
    assert _flags_of("SUB-1") == ["fast_purchase"]
    assert _flags_of("SUB-2") == []
    assert [row["is_renewal"] for row in conversions()] == [False, True]


def test_a_first_paid_order_after_a_trial_whose_click_is_gone_is_not_flagged(
        secret, partner_user):
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    trial = _report(secret, "TRIAL-1", click, subscription_id="sub_trial", amount="0.00")
    assert trial == {"status": "subscription_recorded"}
    with get_conn() as conn:
        conn.execute("DELETE FROM affiliate_clicks WHERE click_id = ?", (click,))
    paid = post_webhook(secret, {**ORDER, "order_id": "TRIAL-PAID-1", "amount": "150.00",
                                 "subscription_id": "sub_trial"})
    assert paid.get_json()["status"] == "pending"
    assert _flags_of("TRIAL-PAID-1") == []


def test_an_order_that_arrives_already_refunded_is_not_flagged(secret, partner_user):
    click = click_for(link_for(partner_user), partner_user, age_seconds=2)
    refund = post_webhook(secret, {"event": "order.refunded", "order_id": "EARLY-1"})
    assert refund.status_code == 200
    result = _report(secret, "EARLY-1", click)
    assert result["status"] == "refunded"
    assert _flags_of("EARLY-1") == []


def test_a_changed_setting_applies_to_later_orders_only(secret, partner_user):
    link = link_for(partner_user)
    _report(secret, "BEFORE-1", click_for(link, partner_user, age_seconds=2))
    assert _flags_of("BEFORE-1") == ["fast_purchase"]

    set_fraud_settings(fast_purchase_seconds="1")
    _report(secret, "SHORT-1", click_for(link, partner_user, age_seconds=5))
    assert _flags_of("SHORT-1") == []

    set_fraud_settings(flag_fast_purchase="0", fast_purchase_seconds="10")
    _report(secret, "OFF-1", click_for(link, partner_user, age_seconds=2))
    assert _flags_of("OFF-1") == []
    assert _flags_of("BEFORE-1") == ["fast_purchase"]
