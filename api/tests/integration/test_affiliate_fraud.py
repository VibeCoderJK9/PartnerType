"""Orders that wait for a person: review reasons on arrival and every approval path."""
import contextvars
import threading
from datetime import datetime, timedelta, timezone

import pytest

from api import affiliate
from api.db import get_conn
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

    assert _results(affiliate.approve(admin_user, [renewal])) == [(renewal, "flagged")]
    _age("HELD-2", 30)
    assert affiliate.auto_approve() == 0
    assert _row(renewal)["status"] == "pending"

    [result] = affiliate.approve(admin_user, [renewal], confirm_flagged=True)
    assert result["result"] == "approved"
    assert _row(renewal)["status"] == "approved"
    assert _row(first)["status"] == "pending"


def test_the_hold_lifts_when_the_first_payment_is_approved(
        secret, recurring, partner_user, admin_user):
    first = _subscription_order(secret, "LIFT-1", "sub-lift", ref=recurring)
    flag_order(first, "click_orders")
    one = _subscription_order(secret, "LIFT-2", "sub-lift")
    two = _subscription_order(secret, "LIFT-3", "sub-lift")

    assert _results(affiliate.approve(admin_user, [one, two])) == [
        (one, "flagged"), (two, "flagged")]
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


def test_an_order_assigned_by_hand_starts_without_reasons(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(auto_approve="1")
    conversion_id = post_webhook(secret, {**ORDER, "order_id": "HAND-1",
                                          "ref": "unknown-click-0123456789"}
                                 ).get_json()["conversion_id"]
    status, body = call_api("POST", f"/api/affiliate/conversions/{conversion_id}/assign",
                            body={"partner_id": partner_user["id"]},
                            token=login(call_api, admin_user))
    assert status == 200 and body["status"] == "pending"
    assert _row(conversion_id)["flags"] == []
    assert _results(affiliate.approve(admin_user, [conversion_id])) == [
        (conversion_id, "approved")]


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
