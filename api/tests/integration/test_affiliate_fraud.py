"""Orders that wait for a person: review reasons on arrival and every approval path."""
import contextvars
import hashlib
import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from api import affiliate, webhooks
from api.db import get_conn
from api.postgres import Cursor
from api.tests.integration.test_affiliate_stripe import (  # noqa: F401  (fixture `stripe`)
    _invoice_basil as _stripe_invoice, _send as _stripe_send, _session as _stripe_session,
    _subscription as _stripe_subscription, stripe,
)
from api.tests.integration.webhook_helpers import endpoint_for, outbox
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, conversions, coupon_for, enable, flag_order, link_for, login,
    post_webhook, set_affiliate_settings, set_fraud_settings,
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


def test_the_third_order_from_one_click_waits_for_a_person(secret, partner_user):
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=3600)

    for number in (1, 2, 3, 4):
        assert _report(secret, f"C-{number}", click)["status"] == "pending"

    assert _flags_of("C-1") == []
    assert _flags_of("C-2") == []
    assert _flags_of("C-3") == ["click_orders"]
    assert _flags_of("C-4") == ["click_orders"]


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
    (0, ["fast_purchase"]),
    (9, ["fast_purchase"]),
    (10, []),
    (11, []),
    (-1, []),
    (-5, []),
])
def test_fast_purchase_is_judged_by_the_seconds_between_click_and_payment(
        secret, partner_user, seconds, expected):
    clicked_at = _moment()
    click = click_for(link_for(partner_user), partner_user, created_at=clicked_at)
    _report(secret, "ORDER-1", click, occurred_at=_iso(clicked_at + timedelta(seconds=seconds)))
    assert _flags_of("ORDER-1") == expected


def test_a_payment_in_the_same_second_as_its_click_is_a_fast_purchase(
        secret, partner_user):
    # Clicks carry fractions of a second; shops report whole seconds.
    paid_at = _moment()
    click = click_for(link_for(partner_user), partner_user,
                      created_at=paid_at + timedelta(milliseconds=700))
    _report(secret, "SAME-SECOND-1", click, occurred_at=_iso(paid_at))
    assert _flags_of("SAME-SECOND-1") == ["fast_purchase"]


def test_a_date_only_payment_time_before_the_click_is_not_a_fast_purchase(
        secret, partner_user):
    # A bare date reads as midnight, hours before a click later that day.
    day = (datetime.now(timezone.utc) - timedelta(days=1)).date()
    clicked_at = datetime(day.year, day.month, day.day, 6, tzinfo=timezone.utc)
    click = click_for(link_for(partner_user), partner_user, created_at=clicked_at)
    result = _report(secret, "DAY-1", click, occurred_at=day.isoformat())
    assert result["status"] == "pending"
    assert _flags_of("DAY-1") == []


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


# ─── Several orders from one click ───────────────────────────────────────────

def test_renewals_neither_count_nor_get_flagged_for_the_click(
        secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    click = click_for(link_for(partner_user), partner_user)
    _subscription_order(secret, "RN-1", "sub-rn", ref=click)
    for number in (2, 3, 4):
        _subscription_order(secret, f"RN-{number}", "sub-rn")
    assert [row["is_renewal"] for row in conversions()] == [False, True, True, True]
    assert [_flags_of(f"RN-{number}") for number in (1, 2, 3, 4)] == [[], [], [], []]

    # Only the first payment of the subscription counts toward the click.
    _report(secret, "RN-L2", click)
    _report(secret, "RN-L3", click)
    assert _flags_of("RN-L2") == []
    assert _flags_of("RN-L3") == ["click_orders"]


def test_every_click_has_its_own_count(secret, partner_user):
    link = link_for(partner_user)
    first, second = click_for(link, partner_user), click_for(link, partner_user)
    for number in (1, 2):
        _report(secret, f"K1-{number}", first)
    for number in (1, 2):
        _report(secret, f"K2-{number}", second)
    assert [_flags_of(f"K1-{number}") for number in (1, 2)] == [[], []]
    assert [_flags_of(f"K2-{number}") for number in (1, 2)] == [[], []]
    _report(secret, "K2-3", second)
    assert _flags_of("K2-3") == ["click_orders"]
    _report(secret, "K1-3", first)
    assert _flags_of("K1-3") == ["click_orders"]


def test_a_discount_code_order_on_the_click_counts_without_being_flagged(
        secret, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10")
    click = click_for(link_for(partner_user), partner_user)
    _report(secret, "CODE-1", click)
    code_order = _report(secret, "CODE-2", click, coupon="SUMMER10")
    assert code_order["status"] == "pending"
    assert next(row for row in conversions()
                if row["order_id"] == "CODE-2")["attribution"] == "code"
    _report(secret, "CODE-3", click, coupon="SUMMER10")
    assert _flags_of("CODE-2") == []
    assert _flags_of("CODE-3") == []

    _report(secret, "CODE-4", click)
    assert _flags_of("CODE-4") == ["click_orders"]


def test_the_limit_decides_which_order_waits(secret, partner_user):
    link = link_for(partner_user)
    set_fraud_settings(click_orders_limit="2")
    click = click_for(link, partner_user)
    _report(secret, "LIM-1", click)
    _report(secret, "LIM-2", click)
    assert _flags_of("LIM-1") == []
    assert _flags_of("LIM-2") == ["click_orders"]

    set_fraud_settings(click_orders_limit="5")
    _report(secret, "LIM-3", click)
    assert _flags_of("LIM-3") == []
    assert _flags_of("LIM-2") == ["click_orders"]


def test_a_switched_off_click_count_flags_nothing_and_keeps_earlier_flags(
        secret, partner_user):
    click = click_for(link_for(partner_user), partner_user)
    for number in (1, 2, 3):
        _report(secret, f"OFF-{number}", click)
    assert _flags_of("OFF-3") == ["click_orders"]

    set_fraud_settings(flag_click_orders="0")
    _report(secret, "OFF-4", click)
    _report(secret, "OFF-5", click)
    assert _flags_of("OFF-4") == []
    assert _flags_of("OFF-5") == []
    assert _flags_of("OFF-3") == ["click_orders"]


def test_orders_that_arrive_together_are_counted_one_after_the_other(
        secret, partner_user, monkeypatch):
    click = click_for(link_for(partner_user), partner_user)
    _report(secret, "RACE-1", click)

    original = affiliate._fraud_flags
    second = {}
    started = []

    def second_arrival():
        second["response"] = post_webhook(
            secret, {**ORDER, "order_id": "RACE-3", "ref": click})

    def racing(*args, **kwargs):
        # The first order has taken the click lock and is about to count; the
        # second one arrives now and has to wait for it.
        if not started:
            thread = threading.Thread(
                target=contextvars.copy_context().run, args=(second_arrival,))
            started.append(thread)
            thread.start()
            thread.join(timeout=1.5)
        return original(*args, **kwargs)

    monkeypatch.setattr(affiliate, "_fraud_flags", racing)
    _report(secret, "RACE-2", click)
    started[0].join(timeout=30)
    assert not started[0].is_alive()

    assert second["response"].status_code == 200
    assert second["response"].get_json()["status"] == "pending"
    assert [row["order_id"] for row in conversions()] == ["RACE-1", "RACE-2", "RACE-3"]
    assert _flags_of("RACE-2") == []
    assert _flags_of("RACE-3") == ["click_orders"]


# ─── A partner whose orders are often refunded ───────────────────────────────

def _order(secret, order_id, code, **extra):
    """An order reported under the partner's link code (no click row)."""
    response = post_webhook(secret, {**ORDER, "order_id": order_id, "ref": code, **extra})
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def _arrive(secret, code, prefix, count):
    for number in range(1, count + 1):
        _order(secret, f"{prefix}-{number}", code)


def _refund(secret, order_id, amount=None):
    payload = {"event": "order.refunded", "order_id": order_id}
    if amount is not None:
        payload["amount"] = amount
    assert post_webhook(secret, payload).status_code == 200


def _status_of(order_id):
    return next(row["status"] for row in conversions() if row["order_id"] == order_id)


def test_a_partner_with_many_refunded_orders_gets_his_next_order_flagged(
        secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "RS", 5)
    _refund(secret, "RS-1")
    _refund(secret, "RS-2")
    assert [_status_of(f"RS-{n}") for n in (1, 2, 3)] == ["refunded", "refunded", "pending"]

    assert _order(secret, "RS-6", code)["status"] == "pending"
    assert _flags_of("RS-6") == ["refund_share"]
    assert [_flags_of(f"RS-{n}") for n in (1, 2, 3, 4, 5)] == [[]] * 5


def test_a_discount_code_order_is_flagged_for_the_refund_share_too(secret, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10")
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "RC", 5)
    _refund(secret, "RC-1")
    _refund(secret, "RC-2")

    result = post_webhook(secret, {**ORDER, "order_id": "RC-6", "coupon": "SUMMER10"})
    assert result.get_json()["status"] == "pending"
    assert next(row for row in conversions() if row["order_id"] == "RC-6")[
        "attribution"] == "code"
    assert _flags_of("RC-6") == ["refund_share"]


def test_partial_refunds_do_not_count(secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "PR", 5)
    _refund(secret, "PR-1", amount="100.00")
    _refund(secret, "PR-2", amount="999.00")
    _order(secret, "PR-6", code)
    assert _flags_of("PR-6") == []


def test_refunds_after_approval_count_only_when_they_are_full(
        secret, partner_user, admin_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "AP", 5)
    ids = {row["order_id"]: row["id"] for row in conversions()}
    for order_id in ("AP-1", "AP-2"):
        [result] = affiliate.approve(admin_user, [ids[order_id]])
        assert result["result"] == "approved"
    _refund(secret, "AP-1")
    _refund(secret, "AP-2", amount="100.00")
    assert [_status_of(f"AP-{n}") for n in (1, 2)] == ["refund_after_approval"] * 2

    _order(secret, "AP-6", code)
    assert _flags_of("AP-6") == []

    _refund(secret, "AP-2")
    _order(secret, "AP-7", code)
    assert _flags_of("AP-7") == ["refund_share"]


def test_rejected_orders_do_not_count_as_refunded(secret, partner_user, admin_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "RJ", 5)
    ids = {row["order_id"]: row["id"] for row in conversions()}
    affiliate.reject(admin_user, [ids["RJ-1"], ids["RJ-2"], ids["RJ-3"]])
    _order(secret, "RJ-6", code)
    assert _flags_of("RJ-6") == []


def test_four_refunded_orders_are_below_the_minimum(secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "MN", 4)
    for number in (1, 2, 3, 4):
        _refund(secret, f"MN-{number}")
    _order(secret, "MN-5", code)
    assert _flags_of("MN-5") == []


def test_another_partners_refunded_orders_do_not_count(
        secret, partner_user, partner_user_bronze):
    other = link_for(partner_user_bronze)["code"]
    mine = link_for(partner_user)["code"]
    _arrive(secret, other, "OT", 5)
    for number in (1, 2, 3, 4, 5):
        _refund(secret, f"OT-{number}")
    _arrive(secret, mine, "MY", 5)
    _order(secret, "MY-6", mine)
    assert _flags_of("MY-6") == []
    # His own record is bad, though.
    _order(secret, "OT-6", other)
    assert _flags_of("OT-6") == ["refund_share"]


def test_renewals_neither_enter_the_share_nor_get_judged(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _subscription_order(secret, "RW-1", "sub-rw", ref=code)
    _arrive(secret, code, "RW-X", 4)
    _refund(secret, "RW-X-1")
    _refund(secret, "RW-X-2")

    # Forty percent of the first five orders, yet a renewal is never flagged.
    _subscription_order(secret, "RW-R1", "sub-rw")
    assert _flags_of("RW-R1") == []


def test_refunded_renewals_stay_out_of_the_numerator(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _subscription_order(secret, "RD-1", "sub-rd", ref=code)
    _arrive(secret, code, "RD-X", 4)
    _refund(secret, "RD-X-1")
    for number in (1, 2, 3):
        _subscription_order(secret, f"RD-R{number}", "sub-rd")
        _refund(secret, f"RD-R{number}")
    _order(secret, "RD-6", code)
    assert _flags_of("RD-6") == []


def test_the_percentage_decides(secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "PC", 5)
    _refund(secret, "PC-1")
    _refund(secret, "PC-2")
    set_fraud_settings(refund_share_percent="50")
    _order(secret, "PC-6", code)
    assert _flags_of("PC-6") == []
    set_fraud_settings(refund_share_percent="33")
    _order(secret, "PC-7", code)
    assert _flags_of("PC-7") == ["refund_share"]


def test_the_window_and_the_minimum_decide(secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "WN", 10)
    for number in (1, 2, 3, 4):
        _refund(secret, f"WN-{number}")

    # Four of the ten orders: forty percent with the default window of 20.
    set_fraud_settings(refund_share_window="5")
    _order(secret, "WN-11", code)
    assert _flags_of("WN-11") == []

    set_fraud_settings(refund_share_window="20", refund_share_min_orders="12")
    _order(secret, "WN-12", code)
    assert _flags_of("WN-12") == []

    set_fraud_settings(refund_share_min_orders="5")
    _order(secret, "WN-13", code)
    assert _flags_of("WN-13") == ["refund_share"]


def test_a_switched_off_refund_share_flags_nothing_and_keeps_earlier_flags(
        secret, partner_user):
    code = link_for(partner_user)["code"]
    _arrive(secret, code, "SW", 5)
    _refund(secret, "SW-1")
    _refund(secret, "SW-2")
    _order(secret, "SW-6", code)
    assert _flags_of("SW-6") == ["refund_share"]

    set_fraud_settings(flag_refund_share="0")
    _order(secret, "SW-7", code)
    assert _flags_of("SW-7") == []
    assert _flags_of("SW-6") == ["refund_share"]


def test_both_count_signals_can_flag_one_order(secret, partner_user):
    link = link_for(partner_user)
    _arrive(secret, link["code"], "BO", 5)
    for number in (1, 2, 3):
        _refund(secret, f"BO-{number}")
    click = click_for(link, partner_user)
    _report(secret, "BO-C1", click)
    _report(secret, "BO-C2", click)
    _report(secret, "BO-C3", click)
    assert _flags_of("BO-C3") == ["click_orders", "refund_share"]


# ─── Deciding on flagged orders ──────────────────────────────────────────────

APPROVE = "/api/affiliate/conversions/approve"
REJECT = "/api/affiliate/conversions/reject"


def _row(conversion_id):
    return next(row for row in conversions() if row["id"] == conversion_id)


def _pending(secret, partner_user, order_id, *codes):
    """A pending order of the partner, with the given review reasons."""
    with get_conn() as conn:
        link = conn.execute("SELECT code FROM affiliate_links WHERE partner_id = ?",
                            (partner_user["id"],)).fetchone()
    code = link["code"] if link else link_for(partner_user)["code"]
    result = _report(secret, order_id, code)
    flag_order(result["conversion_id"], *codes)
    return result["conversion_id"]


def _lead_count():
    with get_conn() as conn:
        return conn.execute("SELECT count(*) AS n FROM leads WHERE source = 'affiliate'"
                            ).fetchone()["n"]


def test_a_flagged_order_is_approved_alone_after_a_confirmation(
        secret, partner_user, admin_user, call_api):
    flagged = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    token = login(call_api, admin_user)

    status, body = call_api("POST", APPROVE, body={"ids": [flagged]}, token=token)
    assert status == 200
    assert body == {"results": [{"id": flagged, "result": "flagged", "status": "pending"}]}
    assert _row(flagged)["status"] == "pending"
    assert _lead_count() == 0

    status, body = call_api("POST", APPROVE,
                            body={"ids": [flagged], "confirm_flagged": True}, token=token)
    assert status == 200
    [result] = body["results"]
    assert result["result"] == "approved"
    assert result["lead_id"] and result["commission"] is not None
    assert _row(flagged)["status"] == "approved"
    assert _row(flagged)["lead_id"] == result["lead_id"]
    assert _lead_count() == 1


def test_bulk_approval_takes_the_clean_orders_and_leaves_the_flagged_ones(
        secret, partner_user, admin_user, call_api):
    flagged = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    clean = _pending(secret, partner_user, "CLEAN-1")
    token = login(call_api, admin_user)

    status, body = call_api("POST", APPROVE, body={"ids": [flagged, clean]}, token=token)
    assert status == 200
    assert [(item["id"], item["result"]) for item in body["results"]] == [
        (flagged, "flagged"), (clean, "approved")]
    assert _row(flagged)["status"] == "pending"
    assert _row(clean)["status"] == "approved"


def test_a_confirmation_does_not_approve_several_orders_at_once(
        secret, partner_user, admin_user, call_api):
    first = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    second = _pending(secret, partner_user, "FLAG-2", "self_referral", "click_orders")
    clean = _pending(secret, partner_user, "CLEAN-1")
    token = login(call_api, admin_user)

    status, body = call_api("POST", APPROVE, body={"ids": [first, second, clean],
                                                   "confirm_flagged": True}, token=token)
    assert status == 200
    assert [(item["id"], item["result"]) for item in body["results"]] == [
        (first, "flagged"), (second, "flagged"), (clean, "approved")]
    assert [_row(i)["status"] for i in (first, second, clean)] == [
        "pending", "pending", "approved"]


@pytest.mark.parametrize("confirmation", ["yes", 1, None, "true", [True]])
def test_a_confirmation_that_is_not_a_boolean_is_refused(
        secret, partner_user, admin_user, call_api, confirmation):
    flagged = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    status, _ = call_api("POST", APPROVE,
                         body={"ids": [flagged], "confirm_flagged": confirmation},
                         token=login(call_api, admin_user))
    assert status == 400
    assert _row(flagged)["status"] == "pending"
    assert _lead_count() == 0


def test_a_flagged_order_is_rejected_like_any_pending_order(
        secret, partner_user, admin_user, call_api):
    flagged = _pending(secret, partner_user, "FLAG-1", "refund_share")
    status, body = call_api("POST", REJECT, body={"ids": [flagged]},
                            token=login(call_api, admin_user))
    assert status == 200
    assert body["results"] == [{"id": flagged, "result": "rejected"}]
    assert _row(flagged)["status"] == "rejected"


def test_an_automatic_approval_skips_a_flagged_order(secret, partner_user):
    flagged = _pending(secret, partner_user, "FLAG-1", "click_orders")
    conn = get_conn()
    try:
        conn.begin()
        [result] = affiliate._approve(conn, [flagged], None, automatic=True)
        conn.commit()
    finally:
        conn.close()
    assert result == {"id": flagged, "result": "skipped", "status": "pending"}
    assert _row(flagged)["status"] == "pending"


def test_only_the_administrator_and_signed_in_users_decide_on_flagged_orders(
        secret, partner_user, manager_user, call_api):
    flagged = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    body = {"ids": [flagged], "confirm_flagged": True}
    for user in (manager_user, partner_user):
        status, _ = call_api("POST", APPROVE, body=body, token=login(call_api, user))
        assert status == 403
    status, _ = call_api("POST", APPROVE, body=body)
    assert status == 401
    assert _row(flagged)["status"] == "pending"


def test_the_audit_entry_of_a_flagged_approval_names_the_reasons(
        secret, partner_user, admin_user, mocker):
    flagged = _pending(secret, partner_user, "FLAG-1", "self_referral", "fast_purchase")
    clean = _pending(secret, partner_user, "CLEAN-1")
    mocker.stopall()
    [result] = affiliate.approve(admin_user, [flagged], confirm_flagged=True)
    [clean_result] = affiliate.approve(admin_user, [clean])
    with get_conn() as conn:
        details = {row["entity_id"]: row["detail"] for row in conn.execute(
            "SELECT entity_id, detail FROM audit_log WHERE action = 'affiliate.approve'"
        ).fetchall()}
    assert details[str(result["lead_id"])] == (
        f"FLAG-1 | {result['commission']:.2f} | self_referral,fast_purchase")
    assert details[str(clean_result["lead_id"])] == f"CLEAN-1 | {clean_result['commission']:.2f}"


def test_the_answer_never_carries_the_reasons_or_the_partner(
        secret, partner_user, admin_user, call_api):
    flagged = _pending(secret, partner_user, "FLAG-1", "fast_purchase")
    clean = _pending(secret, partner_user, "CLEAN-1")
    status, body = call_api("POST", APPROVE,
                            body={"ids": [clean, flagged], "confirm_flagged": True},
                            token=login(call_api, admin_user))
    assert status == 200
    for item in body["results"]:
        assert "partner_id" not in item and "flags" not in item


# ─── Renewals behind a flagged first payment ─────────────────────────────────

def _subscription_order(secret, order_id, subscription_id, ref=None):
    payload = {**ORDER, "order_id": order_id, "subscription_id": subscription_id}
    if ref:
        payload["ref"] = ref
    response = post_webhook(secret, payload)
    assert response.status_code == 200, response.get_json()
    assert response.get_json()["status"] == "pending"
    return response.get_json()["conversion_id"]


def _id_of(order_id):
    return next(row["id"] for row in conversions() if row["order_id"] == order_id)


def _results(items):
    return [(item["id"], item["result"]) for item in items]


def link_id(code):
    with get_conn() as conn:
        return conn.execute("SELECT id FROM affiliate_links WHERE code = ?",
                            (code,)).fetchone()["id"]


@pytest.fixture
def recurring(secret, partner_user):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    return link_for(partner_user)["code"]


def test_a_renewal_waits_behind_a_flagged_first_payment(
        secret, recurring, partner_user, admin_user):
    click = click_for({"id": link_id(recurring)}, partner_user, age_seconds=2)
    first = _subscription_order(secret, "HELD-1", "sub-held-1", ref=click)
    renewal = _subscription_order(secret, "HELD-2", "sub-held-1")
    assert _flags_of("HELD-1") == ["fast_purchase"]
    assert _flags_of("HELD-2") == []

    assert _results(affiliate.approve(admin_user, [renewal])) == [
        (renewal, "held_by_first_payment")]
    _age("HELD-2", 30)
    assert affiliate.auto_approve() == 0
    assert _row(renewal)["status"] == "pending"

    # A confirmation decides nothing for the renewal: the first payment decides.
    assert affiliate.approve(admin_user, [renewal], confirm_flagged=True) == [
        {"id": renewal, "result": "held_by_first_payment", "status": "pending"}]
    assert _row(renewal)["status"] == "pending"
    assert _row(first)["status"] == "pending"
    assert _lead_count() == 0


def test_a_held_renewal_is_left_by_bulk_and_automatic_approval(
        secret, recurring, partner_user, admin_user):
    first = _subscription_order(secret, "BULK-1", "sub-bulk", ref=recurring)
    flag_order(first, "click_orders")
    renewal = _subscription_order(secret, "BULK-2", "sub-bulk")
    clean = _pending(secret, partner_user, "BULK-CLEAN")

    assert _results(affiliate.approve(admin_user, [renewal, clean], confirm_flagged=True)) == [
        (renewal, "held_by_first_payment"), (clean, "approved")]
    conn = get_conn()
    try:
        conn.begin()
        [result] = affiliate._approve(conn, [renewal], None, automatic=True)
        conn.commit()
    finally:
        conn.close()
    assert result == {"id": renewal, "result": "skipped", "status": "pending"}
    assert _row(renewal)["status"] == "pending"


def test_a_held_renewal_is_rejected_like_any_pending_order(
        secret, recurring, partner_user, admin_user, call_api):
    first = _subscription_order(secret, "NO-1", "sub-no", ref=recurring)
    flag_order(first, "fast_purchase")
    renewal = _subscription_order(secret, "NO-2", "sub-no")
    status, body = call_api("POST", REJECT, body={"ids": [renewal]},
                            token=login(call_api, admin_user))
    assert status == 200
    assert body["results"] == [{"id": renewal, "result": "rejected"}]
    assert _row(renewal)["status"] == "rejected"
    assert _row(first)["status"] == "pending"


def test_the_hold_lifts_when_the_first_payment_is_approved(
        secret, recurring, partner_user, admin_user):
    first = _subscription_order(secret, "LIFT-1", "sub-lift", ref=recurring)
    flag_order(first, "click_orders")
    one = _subscription_order(secret, "LIFT-2", "sub-lift")
    two = _subscription_order(secret, "LIFT-3", "sub-lift")

    assert _results(affiliate.approve(admin_user, [one, two])) == [
        (one, "held_by_first_payment"), (two, "held_by_first_payment")]
    assert _results(affiliate.approve(admin_user, [one], confirm_flagged=True)) == [
        (one, "held_by_first_payment")]
    [approved] = affiliate.approve(admin_user, [first], confirm_flagged=True)
    assert approved["result"] == "approved"

    assert _results(affiliate.approve(admin_user, [one])) == [(one, "approved")]
    _age("LIFT-3", 30)
    assert affiliate.auto_approve() == 1
    assert _row(two)["status"] == "approved"


def test_a_renewal_follows_the_existing_rule_when_the_first_payment_is_rejected(
        secret, recurring, partner_user, admin_user):
    first = _subscription_order(secret, "GONE-1", "sub-gone", ref=recurring)
    flag_order(first, "refund_share")
    renewal = _subscription_order(secret, "GONE-2", "sub-gone")
    affiliate.reject(admin_user, [first])

    assert _results(affiliate.approve(admin_user, [renewal])) == [
        (renewal, "initial_order_cancelled")]
    assert _results(affiliate.approve(admin_user, [renewal], confirm_flagged=True)) == [
        (renewal, "initial_order_cancelled")]
    _age("GONE-2", 30)
    assert affiliate.auto_approve() == 0
    assert _row(renewal)["status"] == "pending"


def test_a_renewal_of_a_clean_first_payment_is_approved_as_before(
        secret, recurring, partner_user, admin_user):
    _subscription_order(secret, "CLEAN-A1", "sub-clean-a", ref=recurring)
    pending_renewal = _subscription_order(secret, "CLEAN-A2", "sub-clean-a")
    assert _results(affiliate.approve(admin_user, [pending_renewal])) == [
        (pending_renewal, "approved")]

    first = _subscription_order(secret, "CLEAN-B1", "sub-clean-b", ref=recurring)
    affiliate.approve(admin_user, [first])
    later = _subscription_order(secret, "CLEAN-B2", "sub-clean-b")
    _age("CLEAN-B2", 30)
    assert affiliate.auto_approve() == 1
    assert _row(later)["status"] == "approved"


# ─── Orders assigned by hand ─────────────────────────────────────────────────

def _partner_with_refunds(secret, partner, prefix, count=5, refunded=2):
    """Orders `{prefix}-1`.. of a partner under his link code, the first
    `refunded` of them fully refunded; returns the partner's link."""
    link = link_for(partner)
    _arrive(secret, link["code"], prefix, count)
    for number in range(1, refunded + 1):
        _refund(secret, f"{prefix}-{number}")
    return link


def _without_partner(secret, order_id, **extra):
    """An order that reached no partner; returns its conversion id."""
    response = post_webhook(secret, {**ORDER, "order_id": order_id,
                                     "ref": "unknown-click-0123456789", **extra})
    assert response.status_code == 200, response.get_json()
    assert response.get_json()["status"] == "unattributed"
    return response.get_json()["conversion_id"]


def _assign_by_hand(call_api, user, conversion_id, partner_id):
    return call_api("POST", f"/api/affiliate/conversions/{conversion_id}/assign",
                    body={"partner_id": partner_id}, token=login(call_api, user))


def test_an_assigned_order_that_waits_for_review_reaches_an_address_subscribed_to_review(
        secret, admin_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "WF")
    hand = _without_partner(secret, "HAND-W")
    endpoint_for(events=("affiliate.conversion_flagged",))

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200, body
    assert body["flags"] == ["refund_share"]
    [event] = outbox()
    assert event["type"] == "affiliate.conversion_flagged"
    assert json.loads(event["body"])["data"] == {
        "conversion_id": hand, "status": "pending", "partner_id": partner_user["id"],
        "amount": "1000.00", "currency": "PLN", "is_renewal": False,
        "source": "webhook", "attribution": None, "order_id": "HAND-W"}
    assert _reasons_in(event["body"]) == []


def test_an_assignment_with_no_reason_sends_no_event(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    _partner_with_refunds(secret, partner_user, "WN")
    plain = _without_partner(secret, "HAND-N1")
    held = _without_partner(secret, "HAND-N2")
    endpoint_for(events=webhooks.EVENTS)

    status, body = _assign_by_hand(call_api, admin_user, plain, partner_user_bronze["id"])
    assert status == 200, body
    assert body["flags"] == []
    assert outbox() == []

    status, body = _assign_by_hand(call_api, admin_user, held, partner_user["id"])
    assert status == 200, body
    [event] = outbox()
    assert event["type"] == "affiliate.conversion_flagged"
    assert json.loads(event["body"])["data"]["conversion_id"] == held


def test_an_assignment_that_rolls_back_after_the_review_event_stores_nothing(
        secret, admin_user, partner_user):
    _partner_with_refunds(secret, partner_user, "WR")
    hand = _without_partner(secret, "HAND-X")
    endpoint_for(events=("affiliate.conversion_flagged",))
    real = webhooks.on_conversion_flagged

    def _then_fail(conn, conversion_id):
        real(conn, conversion_id)
        raise RuntimeError("stopped after the event")

    with patch.object(webhooks, "on_conversion_flagged", side_effect=_then_fail):
        with pytest.raises(RuntimeError):
            affiliate.assign(admin_user, hand, partner_user["id"])

    row = _row(hand)
    assert row["status"] == "unattributed"
    assert row["partner_id"] is None
    assert row["flags"] == []
    assert outbox() == []

    assert affiliate.assign(admin_user, hand, partner_user["id"])["flags"] == ["refund_share"]
    assert [event["type"] for event in outbox()] == ["affiliate.conversion_flagged"]


def test_an_order_assigned_to_a_partner_with_many_refunds_waits_for_review(
        secret, admin_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "AR")
    hand = _without_partner(secret, "HAND-R")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert (status, body) == (200, {"id": hand, "status": "pending",
                                    "partner_id": partner_user["id"],
                                    "flags": ["refund_share"]})
    row = _row(hand)
    assert row["status"] == "pending"
    assert row["flags"] == ["refund_share"]
    assert row["partner_id"] == partner_user["id"]
    assert row["attribution"] is None
    assert row["click_id"] is None
    listed = _staff_list(call_api, admin_user, "?review=1")["items"]
    assert [item["order_id"] for item in listed] == ["HAND-R"]
    assert listed[0]["flags"] == ["refund_share"]
    assert listed[0]["attribution"] is None


def test_an_order_assigned_to_a_partner_without_refunds_waits_for_approval_as_before(
        secret, admin_user, partner_user, call_api, bell):
    notify, log = bell
    set_affiliate_settings(auto_approve="1")
    conversion_id = _without_partner(secret, "HAND-1")

    status, body = _assign_by_hand(call_api, admin_user, conversion_id, partner_user["id"])

    assert status == 200 and body["status"] == "pending"
    assert body["flags"] == []
    assert _row(conversion_id)["flags"] == []
    assert not any(call.kwargs.get("title_key") == "ntf_affiliate_flagged_title"
                   for call in notify.call_args_list)
    assert _flag_entries(log) == []
    assert _results(affiliate.approve(admin_user, [conversion_id])) == [
        (conversion_id, "approved")]


def test_the_order_being_assigned_is_not_counted_in_its_partners_refund_share(
        secret, admin_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "OB", count=4, refunded=2)
    hand = _without_partner(secret, "HAND-O")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == []
    assert _row(hand)["flags"] == []


def test_a_switched_off_refund_share_checks_nothing_at_assignment(
        secret, admin_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "SO")
    set_fraud_settings(flag_refund_share="0")
    hand = _without_partner(secret, "HAND-SO")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == []
    assert _row(hand)["flags"] == []


def test_click_reasons_stay_silent_at_assignment_even_with_a_fresh_click_for_its_ref(
        secret, admin_user, partner_user, call_api):
    link = _partner_with_refunds(secret, partner_user, "CK", count=1, refunded=0)
    set_fraud_settings(click_orders_limit="2")
    paid = _moment()
    hand = _without_partner(secret, "HAND-C", ref="click-0123456789abcdef",
                            occurred_at=_iso(paid))
    click_for(link, partner_user, click_id="click-0123456789abcdef",
              created_at=paid - timedelta(seconds=2))

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == []
    row = _row(hand)
    assert row["flags"] == []
    assert row["click_id"] is None
    assert row["attribution"] is None


def test_an_order_assigned_as_a_renewal_gets_no_reason(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12")
    _partner_with_refunds(secret, partner_user, "RN")
    first = _without_partner(secret, "HS-1", subscription_id="sub-hand-renewal")
    second = _without_partner(secret, "HS-2", subscription_id="sub-hand-renewal")

    status, body = _assign_by_hand(call_api, admin_user, first, partner_user["id"])
    assert status == 200 and body["flags"] == ["refund_share"]
    assert _row(first)["is_renewal"] is False

    status, body = _assign_by_hand(call_api, admin_user, second, partner_user["id"])
    assert status == 200 and body["flags"] == []
    assert _row(second)["is_renewal"] is True
    assert _row(second)["flags"] == []


def test_automatic_approval_skips_an_assigned_order_that_waits_for_review(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    _partner_with_refunds(secret, partner_user, "AA")
    hand = _without_partner(secret, "HAND-A")
    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])
    assert status == 200 and body["flags"] == ["refund_share"]
    _age("HAND-A", 30)
    _age("AA-3", 30)

    assert affiliate.auto_approve() == 1

    assert _row(hand)["status"] == "pending"
    assert _status_of("AA-3") == "approved"


def test_an_assigned_order_with_a_reason_is_approved_alone_after_a_confirmation(
        secret, admin_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "PP")
    hand = _without_partner(secret, "HAND-P")
    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])
    assert status == 200 and body["flags"] == ["refund_share"]
    pp3, pp4 = _id_of("PP-3"), _id_of("PP-4")
    token = login(call_api, admin_user)

    status, body = call_api("POST", APPROVE, body={"ids": [hand, pp3]}, token=token)
    assert status == 200
    assert dict(_results(body["results"])) == {hand: "flagged", pp3: "approved"}

    status, body = call_api("POST", APPROVE,
                            body={"ids": [hand, pp4], "confirm_flagged": True}, token=token)
    assert status == 200
    assert dict(_results(body["results"])) == {hand: "flagged", pp4: "approved"}
    assert _row(hand)["status"] == "pending"

    status, body = call_api("POST", APPROVE,
                            body={"ids": [hand], "confirm_flagged": True}, token=token)
    assert status == 200
    assert dict(_results(body["results"])) == {hand: "approved"}
    assert _row(hand)["status"] == "approved"
    assert _row(hand)["lead_id"]


def test_the_assign_audit_entry_names_no_reason(
        secret, admin_user, partner_user, call_api, bell):
    notify, log = bell
    _partner_with_refunds(secret, partner_user, "AL")
    hand = _without_partner(secret, "HAND-L")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == ["refund_share"]
    [entry] = [call.args for call in log.call_args_list if call.args[1] == "affiliate.assign"]
    assert entry[4] == f"HAND-L → {partner_user['id']}"
    assert not any(code in entry[4] for code in affiliate.FLAG_CODES)


def test_a_partners_export_holds_no_reason_after_a_flagged_assignment(
        secret, admin_user, partner_user, call_api, mocker):
    from api import gdpr
    mocker.stopall()
    _partner_with_refunds(secret, partner_user, "GE")
    hand = _without_partner(secret, "HAND-G")
    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])
    assert status == 200 and body["flags"] == ["refund_share"]
    with get_conn() as conn:
        assert conn.execute(
            "SELECT count(*) AS n FROM audit_log WHERE action = 'affiliate.flag'"
        ).fetchone()["n"] == 1

    document = gdpr.export_person(partner_user["email"])

    assert "HAND-G" in [row["order_id"] for row in document["affiliate_orders"]]
    assert _reasons_in(document) == []


def test_only_the_administrator_assigns_an_order(
        secret, admin_user, manager_user, partner_user, call_api):
    _partner_with_refunds(secret, partner_user, "PM")
    hand = _without_partner(secret, "HAND-M")

    for user in (manager_user, partner_user):
        status, _ = _assign_by_hand(call_api, user, hand, partner_user["id"])
        assert status == 403
    status, _ = call_api("POST", f"/api/affiliate/conversions/{hand}/assign",
                         body={"partner_id": partner_user["id"]})
    assert status == 401

    row = _row(hand)
    assert row["status"] == "unattributed"
    assert row["flags"] == []
    assert row["partner_id"] is None


# ─── The staff list: reasons and the "to review" filter ──────────────────────

LIST = "/api/affiliate/conversions"


@pytest.fixture
def observer_token(call_api, admin_user):
    status, body = call_api("POST", "/api/users", token=login(call_api, admin_user), body={
        "name": "Test Obserwator", "email": "obserwator@test.pl",
        "password": "ObserwatorPass123!", "company": "PartnerType", "role": "observer"})
    assert status == 201, body
    _, session = call_api("POST", "/api/auth/login", body={
        "email": "obserwator@test.pl", "password": "ObserwatorPass123!", "role": "observer"})
    return session["token"]


@pytest.fixture
def review_data(secret, recurring, partner_user, admin_user):
    """A pending flagged order A, a pending clean order B, an approved order C
    and a rejected order D that carry reasons, and a subscription whose pending
    first payment E is flagged and whose renewal F is pending."""
    _pending(secret, partner_user, "A", "fast_purchase")
    _pending(secret, partner_user, "B")
    approved = _pending(secret, partner_user, "C")
    affiliate.approve(admin_user, [approved])
    flag_order(approved, "click_orders")
    rejected = _pending(secret, partner_user, "D")
    affiliate.reject(admin_user, [rejected])
    flag_order(rejected, "self_referral")
    first = _subscription_order(secret, "E", "sub-review", ref=recurring)
    flag_order(first, "fast_purchase")
    _subscription_order(secret, "F", "sub-review")


def _staff_list(call_api, user, query=""):
    status, body = call_api("GET", f"{LIST}{query}", token=login(call_api, user))
    assert status == 200, body
    return body


@pytest.mark.parametrize("who", ["admin_user", "manager_user"])
def test_staff_read_own_and_inherited_reasons(who, request, review_data, call_api):
    body = _staff_list(call_api, request.getfixturevalue(who))
    by_order = {item["order_id"]: item for item in body["items"]}
    assert (by_order["A"]["flags"], by_order["A"]["flags_inherited"]) == (["fast_purchase"], [])
    assert (by_order["B"]["flags"], by_order["B"]["flags_inherited"]) == ([], [])
    assert (by_order["C"]["flags"], by_order["C"]["flags_inherited"]) == (["click_orders"], [])
    assert (by_order["D"]["flags"], by_order["D"]["flags_inherited"]) == (["self_referral"], [])
    assert (by_order["E"]["flags"], by_order["E"]["flags_inherited"]) == (["fast_purchase"], [])
    assert (by_order["F"]["flags"], by_order["F"]["flags_inherited"]) == ([], ["fast_purchase"])


@pytest.mark.parametrize("who", ["admin_user", "manager_user"])
def test_the_review_filter_lists_exactly_the_orders_waiting_for_a_person(
        who, request, review_data, call_api):
    body = _staff_list(call_api, request.getfixturevalue(who), "?review=1")
    assert sorted(item["order_id"] for item in body["items"]) == ["A", "E", "F"]
    assert body["total"] == 3


def test_the_review_filter_combines_with_the_other_filters(
        review_data, admin_user, partner_user_bronze, call_api):
    body = _staff_list(call_api, admin_user, "?review=1&status=approved")
    assert (body["items"], body["total"]) == ([], 0)
    body = _staff_list(call_api, admin_user, f"?review=1&partner_id={partner_user_bronze['id']}")
    assert (body["items"], body["total"]) == ([], 0)
    body = _staff_list(call_api, admin_user, "?review=1&status=pending")
    assert body["total"] == 3


def test_a_renewal_stops_waiting_once_its_first_payment_is_decided(
        review_data, admin_user, call_api):
    affiliate.approve(admin_user, [_id_of("E")], confirm_flagged=True)
    body = _staff_list(call_api, admin_user, "?review=1")
    assert sorted(item["order_id"] for item in body["items"]) == ["A"]
    by_order = {item["order_id"]: item for item in _staff_list(call_api, admin_user)["items"]}
    assert by_order["F"]["flags_inherited"] == []


@pytest.mark.parametrize("value", ["0", "true", "2", "yes"])
def test_any_other_review_value_is_refused(value, review_data, admin_user, call_api):
    status, body = call_api("GET", f"{LIST}?review={value}", token=login(call_api, admin_user))
    assert status == 400
    assert body["error"] == "Pole 'review' musi mieć wartość 1."


def test_a_blank_review_is_dropped_before_it_reaches_the_list(
        review_data, admin_user, call_api):
    plain = _staff_list(call_api, admin_user)
    blank = _staff_list(call_api, admin_user, "?review=")
    assert blank["total"] == plain["total"] == 6
    assert [item["id"] for item in blank["items"]] == [item["id"] for item in plain["items"]]


@pytest.mark.parametrize("who", ["partner_user", "observer"])
def test_partners_and_observers_never_read_the_reasons(who, request, review_data, call_api):
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    for query in ("", "?review=1"):
        status, _ = call_api("GET", f"{LIST}{query}", token=token)
        assert status == 403
    status, _ = call_api("GET", LIST)
    assert status == 401


def _sha(email):
    return hashlib.sha256(email.encode("utf-8")).hexdigest()


def test_an_order_with_the_partners_own_email_waits_for_review(secret, partner_user):
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=3600)
    own = _sha(partner_user["email"])

    assert _report(secret, "S-CLICK", click, buyer_email_sha256=own)["status"] == "pending"
    assert _report(secret, "S-CODE", link["code"], buyer_email_sha256=own)["status"] == "pending"

    assert _flags_of("S-CLICK") == ["self_referral"]
    assert _flags_of("S-CODE") == ["self_referral"]


def test_an_order_with_another_buyers_hash_is_not_flagged(secret, partner_user):
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=3600)

    _report(secret, "S-OTHER", click, buyer_email_sha256=_sha("anna@example.com"))

    assert _flags_of("S-OTHER") == []


def test_an_order_without_a_buyer_hash_is_not_checked(secret, partner_user):
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=3600)

    _report(secret, "S-NONE", click)

    assert _flags_of("S-NONE") == []


def _own_hash(partner_user):
    return _sha(partner_user["email"])


def test_the_hash_may_come_in_upper_case_hex(secret, partner_user):
    link = link_for(partner_user)
    _report(secret, "U-1", link["code"], buyer_email_sha256=_own_hash(partner_user).upper())
    assert _flags_of("U-1") == ["self_referral"]


def test_the_partners_email_is_normalised_like_the_buyers(secret, partner_user):
    with get_conn() as conn:
        conn.execute("UPDATE users SET email = ? WHERE id = ?",
                     (" Partner.Gold@Test.PL ", partner_user["id"]))
    link = link_for(partner_user)
    _report(secret, "N-1", link["code"], buyer_email_sha256=_sha("partner.gold@test.pl"))
    assert _flags_of("N-1") == ["self_referral"]
    # A shop that hashes the address as typed, without trimming and lower-casing,
    # sends another value.
    _report(secret, "N-2", link["code"],
            buyer_email_sha256=hashlib.sha256(b"Partner.Gold@Test.PL").hexdigest())
    assert _flags_of("N-2") == []


@pytest.mark.parametrize("value", [None, ""])
def test_an_empty_hash_means_it_was_not_sent(secret, partner_user, value):
    link = link_for(partner_user)
    _report(secret, "E-1", link["code"], buyer_email_sha256=value)
    assert _flags_of("E-1") == []


def test_a_discount_code_order_of_the_partner_is_flagged(secret, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10")
    _report(secret, "K-1", None, coupon="SUMMER10", buyer_email_sha256=_own_hash(partner_user))
    [row] = conversions()
    assert (row["attribution"], row["flags"]) == ("code", ["self_referral"])


def test_the_hash_of_another_partners_email_is_not_flagged(
        secret, partner_user, partner_user_bronze):
    link = link_for(partner_user)
    _report(secret, "O-1", link["code"], buyer_email_sha256=_sha(partner_user_bronze["email"]))
    assert _flags_of("O-1") == []


@pytest.mark.parametrize("email", [
    "other@test.pl",
    "partner.gold+shop@test.pl",
    "partner.gold@test.pl.example",
    "artner.gold@test.pl",
])
def test_only_the_full_login_email_matches(secret, partner_user, email):
    assert partner_user["email"] == "partner.gold@test.pl"
    link = link_for(partner_user)
    _report(secret, "F-1", link["code"], buyer_email_sha256=_sha(email))
    assert _flags_of("F-1") == []


def test_the_switch_ends_the_check_for_later_orders_and_keeps_earlier_flags(
        secret, partner_user):
    link = link_for(partner_user)
    young = click_for(link, partner_user, age_seconds=2)
    _report(secret, "W-1", young, buyer_email_sha256=_own_hash(partner_user))
    assert _flags_of("W-1") == ["self_referral", "fast_purchase"]

    set_fraud_settings(flag_self_referral="0")
    _report(secret, "W-2", click_for(link, partner_user, age_seconds=2),
            buyer_email_sha256=_own_hash(partner_user))
    assert _flags_of("W-2") == ["fast_purchase"]
    assert _flags_of("W-1") == ["self_referral", "fast_purchase"]


def test_a_retry_with_the_field_answers_the_stored_order_and_changes_nothing(
        secret, partner_user):
    link = link_for(partner_user)
    first = _report(secret, "R-1", link["code"])
    again = _report(secret, "R-1", link["code"], buyer_email_sha256=_own_hash(partner_user))
    assert again["conversion_id"] == first["conversion_id"]
    assert len(conversions()) == 1
    assert _flags_of("R-1") == []


def test_an_order_without_a_partner_has_nothing_to_compare(secret, partner_user):
    response = post_webhook(secret, {**ORDER, "order_id": "X-1",
                                     "buyer_email_sha256": _own_hash(partner_user)})
    assert response.status_code == 200
    [row] = conversions()
    assert (row["status"], row["flags"]) == ("unattributed", [])


# ─── The buyer e-mail leaves no trace ───────────────────────────────────────

BUYER = "buyer@example.test"
STORED_TABLES = (
    "affiliate_conversions", "affiliate_subscriptions", "affiliate_clicks",
    "affiliate_early_refunds", "audit_log", "notifications", "webhook_events",
    "webhook_deliveries",
)
# Tables that never hold a login e-mail; the audit log may (sign-in entries).
NO_LOGIN_EMAIL_TABLES = tuple(name for name in STORED_TABLES if name != "audit_log")


def _texts(value):
    """Every scalar inside a SQL parameter, as text."""
    if isinstance(value, (list, tuple, set, frozenset)):
        for item in value:
            yield from _texts(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _texts(item)
    else:
        yield str(value)


def _forms(*addresses):
    """The address and the hex SHA-256 of it, in every letter case."""
    found = []
    for address in addresses:
        digest = _sha(address)
        found += [address, address.upper(), digest, digest.upper()]
    return found


def _hashes_only(*addresses):
    return [form for address in addresses for form in (_sha(address), _sha(address).upper())]


def _dump(tables):
    text = []
    with get_conn() as conn:
        for name in tables:
            for row in conn.execute(f"SELECT * FROM {name}").fetchall():
                text.append(" ".join(str(value) for value in dict(row).values()))
    return "\n".join(text)


@pytest.fixture
def probe(mocker, caplog):
    """Real audit and notifications, every log record, and every SQL parameter."""
    mocker.stopall()
    caplog.set_level(logging.DEBUG)
    seen = []
    original = Cursor.execute

    def record(self, sql, params=()):
        seen.extend(_texts(params))
        return original(self, sql, params)

    mocker.patch.object(Cursor, "execute", autospec=True, side_effect=record)
    return seen


def _subscribe_to_conversions():
    with get_conn() as conn:
        conn.execute(
            """INSERT INTO webhook_endpoints
                   (url, description, events, secret_ciphertext, secret_fingerprint, enabled)
               VALUES ('https://hooks.example.test/in', '', ARRAY['affiliate.conversion_created'],
                       'cipher', 'ptwh_1234567', TRUE)""")


def _assert_nothing_kept(partner, probe, caplog, answers):
    own = partner["email"]
    everywhere = _forms(BUYER) + _hashes_only(own)
    assert len(probe) > 0
    dumped = _dump(STORED_TABLES)
    plain_tables = _dump(NO_LOGIN_EMAIL_TABLES)
    sql_text = "\n".join(probe)
    answered = "\n".join(answers)
    for forbidden in everywhere:
        assert forbidden not in dumped, "stored"
        assert forbidden not in sql_text, "sent to the database"
        assert forbidden not in caplog.text, "logged"
        assert forbidden not in answered, "answered"
    for forbidden in (own, own.upper()):
        assert forbidden not in plain_tables, "stored next to the orders"
        assert forbidden not in answered, "answered"
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM webhook_events").fetchone()["n"] > 0
        # The sweep covers the bell and the flag audit entry of the flagged order.
        assert conn.execute(
            "SELECT count(*) AS n FROM notifications "
            "WHERE title_key = 'ntf_affiliate_flagged_title'").fetchone()["n"] > 0
        assert conn.execute(
            "SELECT count(*) AS n FROM audit_log WHERE action = 'affiliate.flag'"
        ).fetchone()["n"] > 0
    assert any("self_referral" in (row["flags"] or []) for row in conversions())


def test_the_generic_door_keeps_no_buyer_email_or_hash(
        secret, partner_user, probe, caplog):
    _subscribe_to_conversions()
    code = link_for(partner_user)["code"]
    answers = []
    for order_id, sent in (("P-1", _sha(partner_user["email"])), ("P-2", _sha(BUYER))):
        response = post_webhook(secret, {
            **ORDER, "order_id": order_id, "ref": code, "buyer_email_sha256": sent})
        assert response.status_code == 200
        answers.append(response.get_data(as_text=True))
    refused = post_webhook(secret, {
        **ORDER, "order_id": "P-3", "ref": code, "buyer_email_sha256": BUYER})
    assert refused.status_code == 400
    answers.append(refused.get_data(as_text=True))

    assert _flags_of("P-1") == ["self_referral"]
    assert _flags_of("P-2") == []
    assert all(row["order_id"] != "P-3" for row in conversions())
    _assert_nothing_kept(partner_user, probe, caplog, answers)


def test_the_stripe_door_keeps_no_buyer_email_or_hash(
        stripe, partner_user, probe, caplog):
    code = link_for(partner_user)["code"]
    _subscribe_to_conversions()
    answers = []

    checkout = _stripe_session(ref=code, session_id="cs_priv_1")
    checkout["data"]["object"]["customer_details"] = {"email": BUYER, "name": "Buyer Example"}
    checkout["data"]["object"]["customer_email"] = partner_user["email"]
    answers.append(_stripe_send(checkout).get_data(as_text=True))

    _stripe_send(_stripe_subscription(
        ref=code, session_id="cs_priv_t", sub_id="sub_priv", invoice_id="in_priv_0",
        total=0, tax=0, paid="no_payment_required"))
    invoice = _stripe_invoice(sub_id="sub_priv", invoice_id="in_priv_1")
    invoice["data"]["object"]["customer_email"] = BUYER
    answers.append(_stripe_send(invoice).get_data(as_text=True))

    assert _flags_of("cs_priv_1") == ["self_referral"]
    assert _flags_of("in_priv_1") == []
    _assert_nothing_kept(partner_user, probe, caplog, answers)


def _stored_digest(order_id):
    return next(row for row in conversions() if row["order_id"] == order_id)["body_sha256"]


def test_the_stored_digest_of_a_body_with_a_buyer_hash_needs_the_instance_key(
        secret, partner_user):
    code = link_for(partner_user)["code"]
    raw = json.dumps({**ORDER, "order_id": "D-1", "ref": code,
                      "buyer_email_sha256": _sha(BUYER)}).encode()
    assert post_webhook(secret, None, raw=raw).status_code == 200

    stored = _stored_digest("D-1")
    # A guessed e-mail rebuilds the same body, and its plain SHA-256 matches nothing.
    assert stored != hashlib.sha256(raw).hexdigest()
    assert stored == affiliate._body_digest(raw)


def test_the_stored_digest_of_a_stripe_event_with_a_buyer_email_needs_the_instance_key(
        stripe, partner_user):
    code = link_for(partner_user)["code"]
    checkout = _stripe_session(ref=code, session_id="cs_digest_1")
    checkout["data"]["object"]["customer_email"] = BUYER
    raw = json.dumps(checkout).encode()
    assert _stripe_send(checkout).status_code == 200

    stored = _stored_digest("cs_digest_1")
    assert stored != hashlib.sha256(raw).hexdigest()
    assert stored == affiliate._body_digest(raw)


# ─── The administrators' bell and the audit log ──────────────────────────────

REVIEW_LINK = "affiliate.html?status=review"


@pytest.fixture
def bell(mocker):
    """The two mocks the global fixture installs for the bell and the audit log."""
    from api import audit, notifications
    return notifications.notify_all_admins, audit.log


def _flag_entries(log):
    """The audit calls of flagged arrivals (the fixtures log other actions too)."""
    return [call.args for call in log.call_args_list if call.args[1] == "affiliate.flag"]


def _fast_click(partner):
    return click_for(link_for(partner), partner, age_seconds=2)


def test_a_flagged_order_rings_the_bell_and_is_audited(secret, partner_user, bell):
    notify, log = bell
    _report(secret, "BELL-1", _fast_click(partner_user))
    assert _flags_of("BELL-1") == ["fast_purchase"]
    conversion_id = _id_of("BELL-1")

    notify.assert_called_once_with(
        "warning", "Order to review: BELL-1",
        "Open the order under Affiliate to see the reasons.", REVIEW_LINK,
        title_key="ntf_affiliate_flagged_title", body_key="ntf_affiliate_flagged_body",
        params={"order": "BELL-1"})
    assert _flag_entries(log) == [
        (None, "affiliate.flag", "affiliate_conversion", conversion_id,
         "BELL-1 | fast_purchase")]


def test_the_bell_texts_exist_in_polish():
    from api.i18n import t, use_language
    with use_language("pl"):
        assert t("Order to review: {order}", order="A-1") == "Zamówienie do sprawdzenia: A-1"
        assert t("Open the order under Affiliate to see the reasons.") == (
            "Otwórz zamówienie w Afiliacji, aby zobaczyć powody.")


def test_every_reason_of_the_order_is_in_the_audit_detail(secret, partner_user, bell):
    notify, log = bell
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=2)
    for number in (1, 2, 3):
        _report(secret, f"TWO-{number}", click)
    # The first two orders carry one reason each, the third has two.
    assert _flags_of("TWO-3") == ["click_orders", "fast_purchase"]
    assert notify.call_count == 3
    assert _flag_entries(log)[-1] == (
        None, "affiliate.flag", "affiliate_conversion", _id_of("TWO-3"),
        "TWO-3 | click_orders,fast_purchase")


def test_a_retried_delivery_says_nothing_more(secret, partner_user, bell):
    notify, log = bell
    click = _fast_click(partner_user)
    first = _report(secret, "RETRY-1", click)
    again = _report(secret, "RETRY-1", click)
    assert again["conversion_id"] == first["conversion_id"]
    assert notify.call_count == 1
    assert len(_flag_entries(log)) == 1


def test_a_clean_order_rings_no_bell(secret, partner_user, bell):
    notify, log = bell
    _report(secret, "CLEAN-1", click_for(link_for(partner_user), partner_user, age_seconds=3600))
    assert _flags_of("CLEAN-1") == []
    notify.assert_not_called()
    assert _flag_entries(log) == []


def test_an_order_without_a_partner_rings_no_bell(secret, bell):
    notify, log = bell
    assert post_webhook(secret, {**ORDER, "order_id": "NOBODY-1"}).status_code == 200
    notify.assert_not_called()
    assert _flag_entries(log) == []


def test_a_renewal_behind_a_flagged_first_payment_rings_no_bell(
        secret, recurring, partner_user, bell):
    notify, log = bell
    click = click_for({"id": link_id(recurring)}, partner_user, age_seconds=2)
    _subscription_order(secret, "BELL-HELD-1", "sub-bell", ref=click)
    assert notify.call_count == 1 and len(_flag_entries(log)) == 1

    _subscription_order(secret, "BELL-HELD-2", "sub-bell")
    assert _flags_of("BELL-HELD-2") == []
    assert notify.call_count == 1
    assert len(_flag_entries(log)) == 1


def test_an_order_that_arrives_already_refunded_rings_no_bell(secret, partner_user, bell):
    notify, log = bell
    click = _fast_click(partner_user)
    post_webhook(secret, {"event": "order.refunded", "order_id": "BELL-EARLY"})
    assert _report(secret, "BELL-EARLY", click)["status"] == "refunded"
    notify.assert_not_called()
    assert _flag_entries(log) == []


def test_a_flagged_stripe_order_rings_the_bell_and_is_audited(stripe, partner_user, bell):
    notify, log = bell
    code = link_for(partner_user)["code"]
    checkout = _stripe_session(ref=code, session_id="cs_bell_1")
    checkout["data"]["object"]["customer_email"] = partner_user["email"]
    assert _stripe_send(checkout).status_code == 200
    assert _flags_of("cs_bell_1") == ["self_referral"]

    assert notify.call_count == 1
    assert notify.call_args.kwargs["params"] == {"order": "cs_bell_1"}
    assert _flag_entries(log) == [
        (None, "affiliate.flag", "affiliate_conversion", _id_of("cs_bell_1"),
         "cs_bell_1 | self_referral")]


def test_every_active_administrator_gets_one_bell_and_nobody_else(
        secret, partner_user, admin_user, manager_user, mocker, call_api):
    mocker.stopall()
    with get_conn() as conn:
        conn.execute(
            """INSERT INTO users (email, password, name, role, level, active)
               VALUES ('admin.two@test.pl', 'x', 'Second Admin', 'admin', 'bronze', 1),
                      ('admin.gone@test.pl', 'x', 'Former Admin', 'admin', 'bronze', 0)""")
    link = link_for(partner_user)
    _report(secret, "REAL-1", click_for(link, partner_user, age_seconds=2))
    _report(secret, "REAL-CLEAN", click_for(link, partner_user))

    with get_conn() as conn:
        rows = [dict(row) for row in conn.execute(
            """SELECT n.user_id, u.role, u.active, n.type, n.link, n.title_key, n.body_key,
                      n.params, n.title
                 FROM notifications n JOIN users u ON u.id = n.user_id
                WHERE n.title_key = 'ntf_affiliate_flagged_title'""").fetchall()]
        audit_rows = [dict(row) for row in conn.execute(
            "SELECT * FROM audit_log WHERE action = 'affiliate.flag'").fetchall()]
        admins = {row["id"] for row in conn.execute(
            "SELECT id FROM users WHERE role = 'admin' AND active = 1").fetchall()}
    assert len(admins) == 2
    assert {row["user_id"] for row in rows} == admins
    assert len(rows) == 2
    for row in rows:
        assert (row["type"], row["link"], row["body_key"]) == (
            "warning", REVIEW_LINK, "ntf_affiliate_flagged_body")
        assert json.loads(row["params"]) == {"order": "REAL-1"}
        assert "REAL-1" in row["title"]
    assert len(audit_rows) == 1
    entry = audit_rows[0]
    assert entry["user_id"] is None
    assert (entry["entity"], entry["entity_id"]) == ("affiliate_conversion", str(_id_of("REAL-1")))
    assert entry["detail"] == "REAL-1 | fast_purchase"


def test_an_assigned_order_with_a_reason_rings_the_bell_for_the_other_administrators(
        secret, admin_user, partner_user, call_api, bell):
    notify, log = bell
    _partner_with_refunds(secret, partner_user, "BA")
    hand = _without_partner(secret, "HAND-B")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == ["refund_share"]
    notify.assert_called_once_with(
        "warning", "Zamówienie do sprawdzenia: HAND-B",
        "Otwórz zamówienie w Afiliacji, aby zobaczyć powody.", REVIEW_LINK,
        title_key="ntf_affiliate_flagged_title", body_key="ntf_affiliate_flagged_body",
        params={"order": "HAND-B"}, exclude_user_id=admin_user["id"])
    assert _flag_entries(log) == [
        (None, "affiliate.flag", "affiliate_conversion", hand, "HAND-B | refund_share")]


def _flag_bells_and_audit():
    with get_conn() as conn:
        rows = [dict(row) for row in conn.execute(
            """SELECT user_id, params FROM notifications
                WHERE title_key = 'ntf_affiliate_flagged_title' ORDER BY id""").fetchall()]
        audit_rows = [dict(row) for row in conn.execute(
            "SELECT * FROM audit_log WHERE action = 'affiliate.flag'").fetchall()]
    return rows, audit_rows


def test_the_assigning_administrator_gets_no_bell_and_another_administrator_gets_one(
        secret, admin_user, partner_user, call_api, mocker):
    mocker.stopall()
    with get_conn() as conn:
        second = conn.execute(
            """INSERT INTO users (email, password, name, role, level, active)
               VALUES ('admin.two@test.pl', 'x', 'Second Admin', 'admin', 'bronze', 1)
               RETURNING id""").fetchone()["id"]
    _partner_with_refunds(secret, partner_user, "BT")
    hand = _without_partner(secret, "HAND-T")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == ["refund_share"]
    rows, audit_rows = _flag_bells_and_audit()
    assert [row["user_id"] for row in rows] == [second]
    assert json.loads(rows[0]["params"]) == {"order": "HAND-T"}
    assert len(audit_rows) == 1
    assert audit_rows[0]["user_id"] is None
    assert audit_rows[0]["detail"] == "HAND-T | refund_share"


def test_a_sole_administrator_who_assigns_gets_no_bell_and_the_audit_keeps_the_entry(
        secret, admin_user, partner_user, call_api, mocker):
    mocker.stopall()
    _partner_with_refunds(secret, partner_user, "BS")
    hand = _without_partner(secret, "HAND-S")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == ["refund_share"]
    rows, audit_rows = _flag_bells_and_audit()
    assert rows == []
    assert [row["detail"] for row in audit_rows] == ["HAND-S | refund_share"]
    listed = _staff_list(call_api, admin_user, "?review=1")["items"]
    assert [item["order_id"] for item in listed] == ["HAND-S"]


def test_a_failing_bell_never_fails_an_assignment(
        secret, admin_user, partner_user, call_api, bell):
    notify, log = bell
    notify.side_effect = RuntimeError("bell down")
    _partner_with_refunds(secret, partner_user, "BF")
    hand = _without_partner(secret, "HAND-F")

    status, body = _assign_by_hand(call_api, admin_user, hand, partner_user["id"])

    assert status == 200 and body["flags"] == ["refund_share"]
    assert _row(hand)["status"] == "pending"
    assert _row(hand)["flags"] == ["refund_share"]
    assert _flag_entries(log) == [
        (None, "affiliate.flag", "affiliate_conversion", hand, "HAND-F | refund_share")]


def test_a_failing_bell_never_fails_the_order(secret, partner_user, bell, caplog):
    notify, log = bell
    notify.side_effect = RuntimeError("buyer-secret-detail")
    caplog.set_level(logging.DEBUG)

    result = _report(secret, "BROKEN-1", _fast_click(partner_user))

    assert result["status"] == "pending"
    assert _flags_of("BROKEN-1") == ["fast_purchase"]
    assert len(_flag_entries(log)) == 1
    assert "affiliate_flag_effect_failed type=RuntimeError" in caplog.text
    assert "buyer-secret-detail" not in caplog.text


def test_a_failing_audit_write_never_fails_the_order(secret, partner_user, bell):
    notify, log = bell
    log.side_effect = RuntimeError("audit down")

    result = _report(secret, "BROKEN-2", _fast_click(partner_user))

    assert result["status"] == "pending"
    assert _flags_of("BROKEN-2") == ["fast_purchase"]
    notify.assert_called_once()


# ─── Partners never learn a reason ───────────────────────────────────────────

PARTNER_ORDER_KEYS = {
    "id", "order_id", "status", "amount", "currency", "occurred_at", "commission",
    "is_renewal", "attribution"}
PARTNER_READ_KEYS = PARTNER_ORDER_KEYS | {"link_id", "link_name"}


def _reasons_in(value):
    """The reason codes found in the text of `value`."""
    text = json.dumps(value, default=str, ensure_ascii=False)
    return [code for code in affiliate.FLAG_CODES if code in text]


@pytest.fixture
def flagged_and_clean(secret, partner_user, admin_user):
    """A pending order of the partner carrying every reason, and an approved clean one."""
    link = link_for(partner_user)
    clean = _report(secret, "SAFE-1", click_for(link, partner_user, age_seconds=3600))
    flagged = _report(secret, "SAFE-2", click_for(link, partner_user, age_seconds=3600))
    flag_order(flagged["conversion_id"], *affiliate.FLAG_CODES)
    [approved] = affiliate.approve(admin_user, [clean["conversion_id"]])
    assert approved["result"] == "approved"
    return flagged["conversion_id"], clean["conversion_id"]


def test_the_partner_list_shows_a_flagged_order_as_plain_pending(
        flagged_and_clean, partner_user, call_api):
    flagged_id, clean_id = flagged_and_clean

    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))

    assert status == 200
    shown = {item["order_id"]: item for item in body["orders"]}
    assert set(shown) == {"SAFE-1", "SAFE-2"}
    assert shown["SAFE-2"]["status"] == "pending"
    assert shown["SAFE-1"]["status"] == "approved"
    for item in shown.values():
        assert set(item) == PARTNER_ORDER_KEYS
    assert "flags" not in json.dumps(body)
    assert _reasons_in(body) == []


def test_read_orders_gives_a_partner_the_same_plain_items(flagged_and_clean, partner_user):
    items = affiliate.read_orders(partner_user)
    assert {item["order_id"]: item["status"] for item in items} == {
        "SAFE-1": "approved", "SAFE-2": "pending"}
    for item in items:
        assert set(item) == PARTNER_READ_KEYS
    assert _reasons_in(items) == []


def test_the_gdpr_export_of_a_partner_holds_no_reason(secret, partner_user, mocker):
    from api import gdpr
    mocker.stopall()
    link = link_for(partner_user)
    flagged = _report(secret, "GDPR-1", click_for(link, partner_user, age_seconds=2))
    flag_order(flagged["conversion_id"], *affiliate.FLAG_CODES)
    with get_conn() as conn:
        assert conn.execute(
            "SELECT count(*) AS n FROM audit_log WHERE action = 'affiliate.flag'"
        ).fetchone()["n"] == 1

    document = gdpr.export_person(partner_user["email"])

    assert [row["order_id"] for row in document["affiliate_orders"]] == ["GDPR-1"]
    assert all("flags" not in row for row in document["affiliate_orders"])
    assert _reasons_in(document) == []


def test_the_gdpr_export_leaves_out_the_reasons_an_e_mail_in_the_order_id_would_pull_in(
        secret, partner_user, admin_user, mocker):
    from api import gdpr
    mocker.stopall()
    order_id = f"{partner_user['email'].upper()}-7"
    arrived = _report(secret, order_id, _fast_click(partner_user))
    assert _flags_of(order_id) == ["fast_purchase"]
    with get_conn() as conn:
        [flag_row] = conn.execute(
            "SELECT detail FROM audit_log WHERE action = 'affiliate.flag'").fetchall()
    assert partner_user["email"].upper() in flag_row["detail"]
    [approved] = affiliate.approve(admin_user, [arrived["conversion_id"]], confirm_flagged=True)
    assert approved["result"] == "approved"
    with get_conn() as conn:
        [raw] = conn.execute(
            "SELECT detail FROM audit_log WHERE action = 'affiliate.approve'").fetchall()
    assert raw["detail"].endswith(" | fast_purchase")

    document = gdpr.export_person(partner_user["email"])

    assert "affiliate.flag" not in [entry["action"] for entry in document["audit_entries"]]
    [approval] = [entry for entry in document["audit_entries"]
                  if entry["action"] == "affiliate.approve"]
    assert approval["detail"].endswith(f" | {approved['commission']:.2f}")
    assert _reasons_in(document) == []
    assert document["notice"]["pl"] and document["notice"]["en"]
    [row] = document["affiliate_orders"]
    assert row["id"] == arrived["conversion_id"]
    assert row["order_id"] is None


def test_outgoing_events_of_a_flagged_order_carry_no_reason(
        secret, partner_user, admin_user):
    from api.tests.integration.test_webhooks_events import EXPECTED_KEYS
    link = link_for(partner_user)
    endpoint_for(events=(
        "affiliate.conversion_created", "affiliate.conversion_flagged",
        "affiliate.conversion_approved", "affiliate.conversion_refunded",
        "affiliate.conversion_rejected"))

    arrived = _report(secret, "EVENT-1", click_for(link, partner_user, age_seconds=2))
    assert _flags_of("EVENT-1") == ["fast_purchase"]
    assert [event["type"] for event in outbox()] == [
        "affiliate.conversion_created", "affiliate.conversion_flagged"]

    [approved] = affiliate.approve(admin_user, [arrived["conversion_id"]], confirm_flagged=True)
    assert approved["result"] == "approved"
    refund = post_webhook(secret, {"event": "order.refunded", "order_id": "EVENT-1"})
    assert refund.get_json()["status"] == "refund_after_approval"

    second = _report(secret, "EVENT-2", click_for(link, partner_user, age_seconds=2))
    flag_order(second["conversion_id"], *affiliate.FLAG_CODES)
    [rejected] = affiliate.reject(admin_user, [second["conversion_id"]])
    assert rejected["result"] == "rejected"

    stored = outbox()
    assert {event["type"] for event in stored} == {
        "affiliate.conversion_created", "affiliate.conversion_flagged",
        "affiliate.conversion_approved", "affiliate.conversion_refunded",
        "affiliate.conversion_rejected"}
    for event in stored:
        data = json.loads(event["body"])["data"]
        assert set(data) == EXPECTED_KEYS[event["type"]]
        assert "flags" not in data
        assert _reasons_in(event["body"]) == []


def test_the_partner_is_told_nothing_about_a_reason(
        secret, partner_user, admin_user, mocker):
    mocker.stopall()
    arrived = _report(secret, "TOLD-1", _fast_click(partner_user))
    flag_order(arrived["conversion_id"], *affiliate.FLAG_CODES)
    affiliate.approve(admin_user, [arrived["conversion_id"]], confirm_flagged=True)

    with get_conn() as conn:
        rows = [dict(row) for row in conn.execute(
            "SELECT * FROM notifications WHERE user_id = ?", (partner_user["id"],)).fetchall()]
        flagged_bells = conn.execute(
            "SELECT count(*) AS n FROM notifications WHERE title_key = ?",
            ("ntf_affiliate_flagged_title",)).fetchone()["n"]
    assert flagged_bells == 1
    assert all(row["title_key"] != "ntf_affiliate_flagged_title" for row in rows)
    assert _reasons_in(rows) == []
