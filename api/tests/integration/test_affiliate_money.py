"""Approving shop orders into commission, and every way back out.

The commission an approved order earns must be exactly what a normal won lead
of the same partner and value earns, because it is computed by the same code;
payouts must then see it without knowing where it came from.
"""
import contextvars
import json
import threading
from datetime import datetime, timedelta, timezone

import pytest

from api import affiliate, payouts
from api.db import get_conn, run_maintenance
from api.leads import create_lead, update_lead
from api.tests.integration.affiliate_helpers import (
    ORDER, conversions, coupon_for, enable, link_for, login, post_webhook,
    set_affiliate_settings,
)


@pytest.fixture
def secret(admin_user):
    return enable(admin_user)


@pytest.fixture
def order(secret, partner_user):
    """Report one paid order with the partner's code; return its id."""
    link = link_for(partner_user)

    def _report(order_id="A-1001", amount="1000.00", occurred_at=None):
        payload = {**ORDER, "order_id": order_id, "amount": amount, "ref": link["code"]}
        if occurred_at:
            payload["occurred_at"] = occurred_at
        response = post_webhook(secret, payload)
        assert response.status_code == 200, response.get_json()
        return response.get_json()["conversion_id"]
    return _report


def _refund(secret, order_id="A-1001", amount=None):
    payload = {"event": "order.refunded", "order_id": order_id}
    if amount:
        payload["amount"] = amount
    response = post_webhook(secret, payload)
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def _conversion(conversion_id):
    return next(row for row in conversions() if row["id"] == conversion_id)


def _lead(lead_id):
    with get_conn() as conn:
        return dict(conn.execute("SELECT * FROM leads WHERE id = ?", (lead_id,)).fetchone())


def _normal_won_commission(partner, admin, value):
    lead = create_lead(partner, {"client_name": "Anna Example", "client_email": "anna@example.com",
                                 "company": "Example Ltd", "value": value})
    update_lead(lead["id"], admin, {"registration_status": "accepted"})
    return update_lead(lead["id"], admin, {"status": "won"})["commission"]


def test_an_approved_order_becomes_a_won_lead_of_its_partner(order, admin_user, partner_user):
    conversion_id = order()
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result["result"] == "approved"
    lead = _lead(result["lead_id"])
    assert lead["partner_id"] == partner_user["id"]
    assert lead["source"] == "affiliate"
    assert lead["external_order_id"] == "A-1001"
    assert lead["registration_status"] == "accepted"
    assert lead["value"] == 1000
    assert lead["won_at"] and lead["win_confirmed_at"]
    assert lead["win_confirmed_by"] == admin_user["id"]
    assert lead["settlement_status"] == "unpaid"
    # No buyer data reaches the lead.
    assert (lead["client_email"], lead["company"], lead["nip"], lead["website"]) == ("", "", "", "")
    with get_conn() as conn:
        stage = conn.execute("SELECT kind FROM lead_stages WHERE key = ?",
                             (lead["status"],)).fetchone()
    assert stage["kind"] == "win"
    row = _conversion(conversion_id)
    assert (row["status"], row["lead_id"], row["decided_by"]) == (
        "approved", result["lead_id"], admin_user["id"])


@pytest.mark.parametrize("currency", ["PLN", "EUR"])
def test_the_partner_bell_names_the_commission_with_its_currency(
        secret, partner_user, admin_user, mocker, currency):
    if currency != "PLN":
        with get_conn() as conn:
            conn.execute("INSERT INTO settings (key, value) VALUES ('currency', ?) "
                         "ON CONFLICT (key) DO UPDATE SET value = ?", (currency, currency))
    response = post_webhook(secret, {**ORDER, "currency": currency,
                                     "ref": link_for(partner_user)["code"]})
    assert response.status_code == 200, response.get_json()
    conversion_id = response.get_json()["conversion_id"]
    mocker.stopall()

    [result] = affiliate.approve(admin_user, [conversion_id])

    assert result["result"] == "approved"
    assert result["currency"] == currency
    shown = f"{result['commission']:.2f} {currency}"
    with get_conn() as conn:
        [notice] = conn.execute(
            "SELECT body, params FROM notifications WHERE user_id = ? AND body_key = ?",
            (partner_user["id"], "ntf_affiliate_approved_body")).fetchall()
        audit_row = conn.execute(
            "SELECT detail FROM audit_log WHERE action = 'affiliate.approve' AND entity_id = ?",
            (str(result["lead_id"]),)).fetchone()
    assert json.loads(notice["params"]) == {"order": ORDER["order_id"], "amount": shown}
    assert notice["body"].endswith(shown)
    assert audit_row["detail"] == f"{ORDER['order_id']} | {result['commission']:.2f}"


def test_commission_equals_a_normal_won_lead_of_the_same_partner_and_value(
        order, admin_user, partner_user, attach_partner_bonus):
    attach_partner_bonus(partner_user, "percent", 1.5)
    expected = _normal_won_commission(partner_user, admin_user, 1000)
    [result] = affiliate.approve(admin_user, [order()])
    assert expected and expected > 0
    assert _lead(result["lead_id"])["commission"] == expected
    assert result["commission"] == expected


def test_commission_is_stamped_even_with_automatic_commission_off(order, admin_user, partner_user):
    expected = _normal_won_commission(partner_user, admin_user, 1000)
    with get_conn() as conn:
        conn.execute("UPDATE settings SET value = '0' WHERE key = 'lead_auto_commission'")
    [result] = affiliate.approve(admin_user, [order()])
    assert _lead(result["lead_id"])["commission"] == expected


def test_payouts_show_the_approved_commission(order, admin_user, partner_user):
    [result] = affiliate.approve(admin_user, [order()])
    outstanding = payouts.get_partner_outstanding(partner_user["id"])
    assert outstanding["lead_count"] == 1
    assert outstanding["commission_total"] == result["commission"]
    summary = payouts.get_outstanding_summary()
    assert any(row["partner_id"] == partner_user["id"] for row in summary)


def test_a_pending_order_is_not_payable(order, partner_user):
    order()
    assert payouts.get_partner_outstanding(partner_user["id"])["lead_count"] == 0


def test_approving_twice_creates_one_lead(order, admin_user):
    conversion_id = order()
    affiliate.approve(admin_user, [conversion_id])
    [again] = affiliate.approve(admin_user, [conversion_id])
    assert again == {"id": conversion_id, "result": "skipped", "status": "approved"}
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM leads WHERE source = 'affiliate'"
                            ).fetchone()["n"] == 1


def test_approval_is_all_or_nothing(order, admin_user):
    first, second = order("A-1"), order("A-2")
    with get_conn() as conn:
        conn.execute("UPDATE lead_stages SET active = 0 WHERE kind = 'win'")
    with pytest.raises(Exception) as caught:
        affiliate.approve(admin_user, [first, second])
    assert getattr(caught.value, "code", None) == "no_win_stage"
    assert {row["status"] for row in conversions()} == {"pending"}


def test_only_the_administrator_decides(order, admin_user, manager_user, partner_user, call_api):
    conversion_id = order()
    for user in (manager_user, partner_user):
        status, _ = call_api("POST", "/api/affiliate/conversions/approve",
                             body={"ids": [conversion_id]}, token=login(call_api, user))
        assert status == 403
    status, body = call_api("POST", "/api/affiliate/conversions/approve",
                            body={"ids": [conversion_id]}, token=login(call_api, admin_user))
    assert status == 200
    assert body["results"][0]["result"] == "approved"
    assert "partner_id" not in body["results"][0]


def test_staff_list_the_orders_but_the_observer_does_not(order, admin_user, manager_user,
                                                        partner_user, call_api):
    order()
    status, body = call_api("GET", "/api/affiliate/conversions?status=pending",
                            token=login(call_api, manager_user))
    assert status == 200
    [item] = body["items"]
    assert item["partner_name"] == partner_user["name"]
    assert item["amount"] == "1000.00"
    assert item["commission"] is not None
    status, _ = call_api("GET", "/api/affiliate/conversions", token=login(call_api, partner_user))
    assert status == 403


def test_a_bad_partner_filter_names_the_partner(admin_user, call_api):
    status, body = call_api("GET", "/api/affiliate/conversions?partner_id=abc",
                            token=login(call_api, admin_user))
    assert status == 400
    assert body["error"] == "Nieprawidłowy partner."


@pytest.mark.parametrize("ids", [[], "1", [0], [True], list(range(1, 102))])
def test_a_bad_selection_is_refused(order, admin_user, ids, call_api):
    status, _ = call_api("POST", "/api/affiliate/conversions/approve", body={"ids": ids},
                         token=login(call_api, admin_user))
    assert status == 400


def test_reject_ends_a_pending_order(order, admin_user):
    conversion_id = order()
    [result] = affiliate.reject(admin_user, [conversion_id])
    assert result["result"] == "rejected"
    assert _conversion(conversion_id)["status"] == "rejected"
    [again] = affiliate.approve(admin_user, [conversion_id])
    assert again["result"] == "skipped"


def _interleave(monkeypatch, other):
    """Run `other` in a second thread right after the decision under test has
    read and locked its rows, as a second click or the nightly job would, and
    give it a moment to finish. Returns the thread, to be joined."""
    original = affiliate._locked
    started = []

    def locked_then_race(conn, ids):
        rows = original(conn, ids)
        if not started:
            thread = threading.Thread(target=contextvars.copy_context().run, args=(other,))
            started.append(thread)
            thread.start()
            thread.join(timeout=1.5)
        return rows
    monkeypatch.setattr(affiliate, "_locked", locked_then_race)
    return started


def _affiliate_leads():
    with get_conn() as conn:
        return conn.execute(
            "SELECT count(*) AS n FROM leads WHERE source = 'affiliate'").fetchone()["n"]


def test_a_reject_racing_an_approval_never_leaves_a_payable_lead(order, admin_user, monkeypatch):
    conversion_id = order()
    outcome = {}
    started = _interleave(
        monkeypatch, lambda: outcome.update(approve=affiliate.approve(admin_user, [conversion_id])))
    [result] = affiliate.reject(admin_user, [conversion_id])
    started[0].join(timeout=15)
    row = _conversion(conversion_id)
    if row["status"] == "rejected":
        assert result["result"] == "rejected"
        assert row["lead_id"] is None and _affiliate_leads() == 0
        assert outcome["approve"][0]["result"] == "skipped"
    else:
        assert row["status"] == "approved" and result["result"] == "skipped"


def test_an_assignment_racing_a_reject_does_not_revive_the_order(secret, admin_user,
                                                                 partner_user, monkeypatch):
    conversion_id = post_webhook(secret, ORDER).get_json()["conversion_id"]
    started = _interleave(monkeypatch, lambda: affiliate.reject(admin_user, [conversion_id]))
    try:
        affiliate.assign(admin_user, conversion_id, partner_user["id"])
    except affiliate.AffiliateError as exc:
        assert exc.status == 409
    started[0].join(timeout=15)
    row = _conversion(conversion_id)
    assert row["status"] == "rejected"
    assert affiliate.approve(admin_user, [conversion_id])[0]["result"] == "skipped"


def test_an_unattributed_order_can_be_assigned_by_hand(secret, admin_user, partner_user,
                                                       call_api):
    conversion_id = post_webhook(secret, ORDER).get_json()["conversion_id"]
    token = login(call_api, admin_user)
    status, body = call_api("POST", f"/api/affiliate/conversions/{conversion_id}/assign",
                            body={"partner_id": partner_user["id"]}, token=token)
    assert status == 200 and body["status"] == "pending"
    status, _ = call_api("POST", f"/api/affiliate/conversions/{conversion_id}/assign",
                         body={"partner_id": partner_user["id"]}, token=token)
    assert status == 409
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert _lead(result["lead_id"])["partner_id"] == partner_user["id"]


def test_an_order_cannot_be_assigned_to_staff_or_an_inactive_partner(
        secret, admin_user, partner_user, call_api):
    conversion_id = post_webhook(secret, ORDER).get_json()["conversion_id"]
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    token = login(call_api, admin_user)
    for partner_id in (partner_user["id"], admin_user["id"], 99999):
        status, _ = call_api("POST", f"/api/affiliate/conversions/{conversion_id}/assign",
                             body={"partner_id": partner_id}, token=token)
        assert status == 400
    assert _conversion(conversion_id)["status"] == "unattributed"


def test_a_refund_before_approval_ends_the_order_and_creates_nothing(secret, order, admin_user):
    conversion_id = order()
    assert _refund(secret)["status"] == "refunded"
    assert affiliate.approve(admin_user, [conversion_id])[0]["result"] == "skipped"
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM leads WHERE source = 'affiliate'"
                            ).fetchone()["n"] == 0
    assert _refund(secret)["status"] == "refunded"


def test_a_partial_refund_is_recorded_and_the_approval_pays_on_the_rest(secret, order,
                                                                        admin_user):
    conversion_id = order()
    assert _refund(secret, amount="250.00")["status"] == "pending"
    assert _conversion(conversion_id)["refunded_amount"] == 250
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert _lead(result["lead_id"])["value"] == 750


def test_a_refund_after_approval_is_flagged_and_changes_no_amount(secret, order, admin_user,
                                                                  mocker):
    notify = mocker.patch("api.notifications.notify_all_admins")
    [result] = affiliate.approve(admin_user, [order()])
    before = _lead(result["lead_id"])
    assert _refund(secret)["status"] == "refund_after_approval"
    after = _lead(result["lead_id"])
    assert (after["commission"], after["value"], after["status"]) == (
        before["commission"], before["value"], before["status"])
    notify.assert_called_once()


def test_reversing_an_unpaid_commission_takes_the_order_out_of_payouts(
        secret, order, admin_user, partner_user, call_api):
    conversion_id = order()
    [result] = affiliate.approve(admin_user, [conversion_id])
    _refund(secret)
    status, body = call_api("POST", f"/api/affiliate/conversions/{conversion_id}/reverse",
                            body={}, token=login(call_api, admin_user))
    assert status == 200 and body["status"] == "reversed"
    lead = _lead(result["lead_id"])
    assert (lead["commission"], lead["won_at"], lead["win_confirmed_at"]) == (None, None, None)
    with get_conn() as conn:
        kind = conn.execute("SELECT kind FROM lead_stages WHERE key = ?",
                            (lead["status"],)).fetchone()["kind"]
        events = [row["event_type"] for row in conn.execute(
            "SELECT event_type FROM lead_workflow_events WHERE lead_id = ?",
            (result["lead_id"],)).fetchall()]
    assert kind == "lose"
    assert events == ["affiliate.approve", "affiliate.reverse"]
    assert payouts.get_partner_outstanding(partner_user["id"])["lead_count"] == 0


def test_a_paid_commission_is_never_touched(secret, order, admin_user, partner_user):
    conversion_id = order()
    [result] = affiliate.approve(admin_user, [conversion_id])
    period = payouts.month_key(_lead(result["lead_id"])["won_at"])
    payouts.record_payout({"partner_id": partner_user["id"], "period_type": "month",
                           "period_key": period}, admin_user)
    paid = _lead(result["lead_id"])
    assert paid["commission_paid_at"]
    assert _refund(secret)["status"] == "refund_after_approval"
    with pytest.raises(affiliate.AffiliateError) as caught:
        affiliate.reverse(admin_user, conversion_id)
    assert (caught.value.status, caught.value.code) == (409, "settlement_paid")
    assert _lead(result["lead_id"]) == paid
    assert _conversion(conversion_id)["status"] == "refund_after_approval"


def test_only_a_refunded_approval_can_be_reversed(order, admin_user):
    conversion_id = order()
    affiliate.approve(admin_user, [conversion_id])
    with pytest.raises(affiliate.AffiliateError) as caught:
        affiliate.reverse(admin_user, conversion_id)
    assert caught.value.status == 409


def test_a_refund_before_its_order_is_kept_and_the_order_starts_refunded(secret, order,
                                                                       admin_user):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    assert _refund(secret, "EARLY-1") == {"status": "refund_before_order", "conversion_id": None}
    conversion_id = order("EARLY-1", occurred_at=_days_ago(20))
    _backdate(conversion_id, 20)
    row = _conversion(conversion_id)
    assert (row["status"], row["refunded_amount"]) == ("refunded", 1000)
    assert row["refunded_at"] is not None
    assert affiliate.auto_approve() == 0
    assert affiliate.approve(admin_user, [conversion_id])[0]["result"] == "skipped"
    assert _affiliate_leads() == 0


def test_a_partial_refund_before_its_order_waits_for_a_person(secret, order, admin_user):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    _refund(secret, "EARLY-2", amount="100.00")
    _refund(secret, "EARLY-2", amount="250.00")
    conversion_id = order("EARLY-2", occurred_at=_days_ago(20))
    _backdate(conversion_id, 20)
    row = _conversion(conversion_id)
    assert (row["status"], row["refunded_amount"]) == ("pending", 250)
    assert affiliate.auto_approve() == 0
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert _lead(result["lead_id"])["value"] == 750


def test_a_refund_held_for_an_order_that_never_came_is_swept(secret):
    _refund(secret, "NEVER-1")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_early_refunds SET received_at = now() - interval '366 days'")
    assert run_maintenance()["old_affiliate_early_refunds"] == 1


def test_a_refund_waits_as_long_as_its_order_may_still_be_reported(secret, partner_user):
    # A shop may re-send a backlog up to a year late; the refund that came
    # first must still be there, or the order would look payable.
    _refund(secret, "LATE-1")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_early_refunds SET received_at = now() - interval '200 days'")
    assert run_maintenance()["old_affiliate_early_refunds"] == 0
    response = post_webhook(secret, {**ORDER, "order_id": "LATE-1",
                                     "ref": link_for(partner_user)["code"],
                                     "occurred_at": _days_ago(250)})
    assert response.get_json()["status"] == "refunded"


def _days_ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _backdate(conversion_id, days):
    """Pretend the order also reached PartnerType `days` ago."""
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET received_at = now() - make_interval("
                     "days => ?) WHERE id = ?", (days, conversion_id))


def test_auto_approval_is_off_by_default(order):
    order(occurred_at=_days_ago(30))
    assert affiliate.auto_approve() == 0
    assert {row["status"] for row in conversions()} == {"pending"}


def test_auto_approval_waits_for_the_refund_window(secret, order):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    old, recent, refunded = (order("OLD", occurred_at=_days_ago(15)),
                             order("NEW", occurred_at=_days_ago(13)),
                             order("PART", occurred_at=_days_ago(20)))
    for conversion_id, days in ((old, 15), (recent, 13), (refunded, 20)):
        _backdate(conversion_id, days)
    _refund(secret, "PART", amount="10.00")
    assert run_maintenance()["affiliate_auto_approved"] == 1
    statuses = {row["id"]: row["status"] for row in conversions()}
    assert statuses == {old: "approved", recent: "pending", refunded: "pending"}
    lead = _lead(_conversion(old)["lead_id"])
    assert lead["win_confirmed_at"] and lead["win_confirmed_by"] is None


def test_a_late_reported_order_still_gets_the_whole_refund_window(order):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    conversion_id = order(occurred_at=_days_ago(13 + 30))
    _backdate(conversion_id, 13)
    assert affiliate.auto_approve() == 0
    _backdate(conversion_id, 15)
    assert affiliate.auto_approve() == 1
    assert _conversion(conversion_id)["status"] == "approved"


def test_auto_approval_never_takes_an_order_refunded_while_it_runs(secret, order):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    conversion_id = order(occurred_at=_days_ago(15))
    _backdate(conversion_id, 15)
    refund = get_conn()
    try:
        refund.begin()
        refund.execute("UPDATE affiliate_conversions SET refunded_amount = 10 WHERE id = ?",
                       (conversion_id,))
        outcome = {}
        thread = threading.Thread(target=contextvars.copy_context().run, args=(
            lambda: outcome.update(approved=affiliate.auto_approve()),))
        thread.start()
        thread.join(timeout=1.5)
        refund.commit()
    finally:
        refund.close()
    thread.join(timeout=15)
    assert outcome["approved"] == 0
    assert _conversion(conversion_id)["status"] == "pending"


@pytest.mark.parametrize("change", ["UPDATE users SET active = 0 WHERE id = ?",
                                    "UPDATE users SET role = 'manager' WHERE id = ?"])
def test_an_order_of_a_partner_who_left_waits_with_a_reason(order, admin_user, partner_user,
                                                            change, call_api):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    conversion_id = order(occurred_at=_days_ago(20))
    _backdate(conversion_id, 20)
    with get_conn() as conn:
        conn.execute(change, (partner_user["id"],))
    assert affiliate.auto_approve() == 0
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result == {"id": conversion_id, "result": "partner_inactive", "status": "pending"}
    assert _conversion(conversion_id)["status"] == "pending"
    assert _affiliate_leads() == 0
    _, body = call_api("GET", "/api/affiliate/conversions", token=login(call_api, admin_user))
    [item] = body["items"]
    assert item["partner_active"] is False
    assert item["partner_state"] == "inactive"


def test_an_erased_partners_order_is_never_approved(order, admin_user, partner_user, call_api):
    from api import gdpr
    conversion_id = order()
    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)
    assert affiliate.approve(admin_user, [conversion_id])[0]["result"] == "partner_inactive"
    assert _affiliate_leads() == 0
    # The screen must not suggest bringing an erased account back to pay it.
    _, body = call_api("GET", "/api/affiliate/conversions", token=login(call_api, admin_user))
    [item] = body["items"]
    assert item["partner_active"] is False
    assert item["partner_state"] == "erased"
    assert "partner_email" not in item


def test_an_order_whose_partner_was_deleted_says_so(order, admin_user, partner_user, call_api):
    conversion_id = order()
    with get_conn() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (partner_user["id"],))
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result == {"id": conversion_id, "result": "partner_inactive", "status": "pending"}
    assert _affiliate_leads() == 0
    status, body = call_api("GET", "/api/affiliate/conversions", token=login(call_api, admin_user))
    assert status == 200, body
    [item] = body["items"]
    assert item["status"] == "pending"
    assert item["partner_id"] is None
    assert item["partner_active"] is False
    assert item["partner_state"] is None


def test_the_list_says_whose_partner_is_active(order, admin_user, call_api):
    order()
    _, body = call_api("GET", "/api/affiliate/conversions", token=login(call_api, admin_user))
    assert body["items"][0]["partner_active"] is True
    assert body["items"][0]["partner_state"] == "active"


def test_the_partner_sees_his_pending_and_approved_commission(order, admin_user, partner_user,
                                                             call_api):
    first, _second = order("A-1"), order("A-2", amount="500.00")
    [approved] = affiliate.approve(admin_user, [first])
    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert body["purchases"] == 2 and body["pending_count"] == 1
    assert body["approved_commission"] == f"{approved['commission']:.2f}"
    assert float(body["pending_commission"]) == pytest.approx(approved["commission"] / 2)


def test_a_partial_refund_after_approval_is_information_only(secret, order, admin_user):
    conversion_id = order()
    [result] = affiliate.approve(admin_user, [conversion_id])
    before = _lead(result["lead_id"])
    assert _refund(secret, amount="100.00")["status"] == "refund_after_approval"
    with pytest.raises(affiliate.AffiliateError) as caught:
        affiliate.reverse(admin_user, conversion_id)
    assert (caught.value.status, caught.value.code) == (409, "partial_refund")
    assert _lead(result["lead_id"]) == before


def test_a_refund_of_nothing_changes_nothing(secret, order, admin_user, mocker):
    notify = mocker.patch("api.notifications.notify_all_admins")
    pending, approved = order("Z-1"), order("Z-2")
    affiliate.approve(admin_user, [approved])
    assert _refund(secret, "Z-1", amount="0.00")["status"] == "pending"
    assert _refund(secret, "Z-2", amount="0.00")["status"] == "approved"
    assert _conversion(pending)["refunded_amount"] is None
    assert _conversion(approved)["refunded_amount"] is None
    notify.assert_not_called()
    late = order("Z-4")
    _refund(secret, "Z-4", amount="100.00")
    affiliate.approve(admin_user, [late])
    assert _refund(secret, "Z-4", amount="100.00")["status"] == "approved"
    notify.assert_not_called()
    _refund(secret, "Z-3", amount="0.00")
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM affiliate_early_refunds"
                            ).fetchone()["n"] == 0


def test_a_repeated_refund_keeps_the_first_refund_time(secret, order):
    conversion_id = order()
    _refund(secret, amount="100.00")
    first = _conversion(conversion_id)["refunded_at"]
    _refund(secret, amount="200.00")
    row = _conversion(conversion_id)
    assert row["refunded_at"] == first and row["refunded_amount"] == 200


def test_auto_approval_is_audited_as_the_system(secret, order, mocker):
    log = mocker.patch("api.audit.log")
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    _backdate(order(occurred_at=_days_ago(15)), 15)
    assert affiliate.auto_approve() == 1
    [call] = [c for c in log.call_args_list if c.args[1] == "affiliate.approve"]
    assert call.args[0] is None


def test_statistics_count_an_approved_order_like_any_won_lead(order, admin_user, partner_user):
    from api import stats
    before = stats.get_channel_metrics()["deals_won"]
    [result] = affiliate.approve(admin_user, [order()])
    assert stats.get_channel_metrics()["deals_won"] == before + 1
    mine = stats.get_partner_stats(partner_user["id"])
    assert mine["accepted_leads"] == 1
    assert mine["total_earnings"] == result["commission"]


def test_a_partners_data_export_and_erasure_cover_his_affiliate_data(order, admin_user,
                                                                    partner_user):
    from api import gdpr
    order()
    with get_conn() as conn:
        link = conn.execute("SELECT id FROM affiliate_links WHERE partner_id = ?",
                            (partner_user["id"],)).fetchone()
        conn.execute("INSERT INTO affiliate_clicks (click_id, link_id, partner_id) "
                     "VALUES ('click-export-00000000', ?, ?)", (link["id"], partner_user["id"]))
    document = gdpr.export_person(partner_user["email"], admin_user)
    assert len(document["affiliate_links"]) == 1
    assert [c["click_id"] for c in document["affiliate_clicks"]] == ["click-export-00000000"]
    assert [o["order_id"] for o in document["affiliate_orders"]] == ["A-1001"]
    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM affiliate_links WHERE partner_id = ? "
                            "AND revoked_at IS NULL", (partner_user["id"],)).fetchone()["n"] == 0
        assert conn.execute("SELECT count(*) AS n FROM affiliate_clicks WHERE partner_id = ?",
                            (partner_user["id"],)).fetchone()["n"] == 0
    assert len(conversions()) == 1


def _sub_order(secret, order_id, sub_id, ref=None, amount="1000.00", occurred_at=None):
    payload = {**ORDER, "order_id": order_id, "amount": amount, "subscription_id": sub_id}
    if ref is not None:
        payload["ref"] = ref
    if occurred_at is not None:
        payload["occurred_at"] = occurred_at
    response = post_webhook(secret, payload)
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def test_turning_off_recurring_months_blocks_manual_and_auto_approval_of_renewals(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    code = link_for(partner_user)["code"]

    first_id = _sub_order(secret, "SUB-1", "sub-guard-1", ref=code,
                          occurred_at=_days_ago(25))["conversion_id"]
    renewal_id = _sub_order(secret, "SUB-2", "sub-guard-1",
                            occurred_at=_days_ago(20))["conversion_id"]
    other_initial_id = _sub_order(secret, "SUB-3", "sub-guard-2", ref=code,
                                  occurred_at=_days_ago(2))["conversion_id"]
    _backdate(first_id, 25)
    _backdate(renewal_id, 20)

    # Switch recurring_months back to 0: renewal cannot be approved manually or automatically,
    # while initial (non-renewal) conversions still approve normally.
    set_affiliate_settings(recurring_months="0")
    [blocked] = affiliate.approve(admin_user, [renewal_id])
    assert blocked == {"id": renewal_id, "result": "recurring_disabled", "status": "pending"}
    assert _conversion(renewal_id)["status"] == "pending"
    assert _affiliate_leads() == 0

    # Auto-approval approves the aged initial conversion, skipping the aged renewal.
    assert affiliate.auto_approve() == 1
    assert _conversion(first_id)["status"] == "approved"
    assert _conversion(renewal_id)["status"] == "pending"

    # Manual approval of a non-renewal conversion still succeeds while recurring_months == 0.
    [ok_initial] = affiliate.approve(admin_user, [other_initial_id])
    assert ok_initial["result"] == "approved"

    # Re-enabling recurring_months allows manual approval of the pending renewal with full commission.
    expected = _normal_won_commission(partner_user, admin_user, 1000)
    set_affiliate_settings(recurring_months="12")
    [ok_renewal] = affiliate.approve(admin_user, [renewal_id])
    assert ok_renewal["result"] == "approved"
    assert _conversion(renewal_id)["status"] == "approved"
    lead = _lead(ok_renewal["lead_id"])
    assert lead["partner_id"] == partner_user["id"]
    assert lead["source"] == "affiliate"
    assert lead["external_order_id"] == "SUB-2"
    assert lead["commission"] == expected


def test_generic_renewal_auto_approves_while_stripe_pi_renewal_never_does(
        secret, admin_user, partner_user, call_api):
    import json
    import time

    stripe_secret = "whsec_" + "guard" * 6
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    status, _ = call_api("PUT", "/api/affiliate/stripe-secret", body={"secret": stripe_secret},
                         token=login(call_api, admin_user))
    assert status == 200
    code = link_for(partner_user)["code"]

    # Generic webhook renewal auto-approves once the refund window passes.
    gen_1 = _sub_order(secret, "GEN-1", "sub-auto-gen", ref=code,
                       occurred_at=_days_ago(25))["conversion_id"]
    gen_2 = _sub_order(secret, "GEN-2", "sub-auto-gen",
                       occurred_at=_days_ago(20))["conversion_id"]
    _backdate(gen_1, 25)
    _backdate(gen_2, 20)

    # Stripe renewal with an expanded pi_ payment_ref still never auto-approves.
    from api.tests.integration.affiliate_helpers import client
    now = int(time.time())

    def send_stripe(payload):
        body = json.dumps(payload).encode()
        header = affiliate.sign(stripe_secret, body, now)
        res = client().post("/api/affiliate/stripe", data=body, headers={
            "Content-Type": "application/json", "Stripe-Signature": header})
        assert res.status_code == 200, res.get_json()
        return res.get_json()

    send_stripe({"id": "evt_s1", "type": "checkout.session.completed", "data": {"object": {
        "id": "cs_auto_sub", "object": "checkout.session", "mode": "subscription",
        "subscription": "sub_auto_stripe", "invoice": "in_auto_0",
        "client_reference_id": code, "amount_total": 24600,
        "total_details": {"amount_tax": 4600}, "currency": "pln",
        "payment_intent": None, "payment_status": "paid", "created": now - 60,
    }}})
    stripe_ren = send_stripe({"id": "evt_s2", "type": "invoice.paid", "data": {"object": {
        "id": "in_auto_1", "object": "invoice", "billing_reason": "subscription_cycle",
        "parent": {"type": "subscription_details",
                   "subscription_details": {"subscription": "sub_auto_stripe"}},
        "amount_paid": 24600, "total": 24600, "total_excluding_tax": 20000,
        "currency": "pln", "created": now - 60,
        "payments": {"object": "list", "data": [
            {"payment": {"type": "payment_intent", "payment_intent": "pi_auto_ren_1"}}
        ]},
    }}})["conversion_id"]
    assert _conversion(stripe_ren)["payment_ref"] == "pi_auto_ren_1"
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET occurred_at = now() - interval '20 days', "
                     "received_at = now() - interval '20 days' WHERE source = 'stripe'")

    assert affiliate.auto_approve() == 2
    assert _conversion(gen_1)["status"] == "approved"
    assert _conversion(gen_2)["status"] == "approved"
    assert _conversion(stripe_ren)["status"] == "pending"


@pytest.mark.parametrize("mode", ["deactivate", "role_change", "gdpr_erase"])
def test_inactive_or_erased_partner_blocks_renewal_approvals_and_future_renewals(
        secret, admin_user, partner_user, mode):
    from api import gdpr

    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    code = link_for(partner_user)["code"]
    _sub_order(secret, "CUT-1", "sub-cut-1", ref=code, occurred_at=_days_ago(25))
    renewal_id = _sub_order(secret, "CUT-2", "sub-cut-1",
                            occurred_at=_days_ago(20))["conversion_id"]
    _backdate(renewal_id, 20)

    if mode == "deactivate":
        with get_conn() as conn:
            conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    elif mode == "role_change":
        with get_conn() as conn:
            conn.execute("UPDATE users SET role = 'manager' WHERE id = ?", (partner_user["id"],))
    else:
        gdpr.erase_person(partner_user["email"], admin_user, confirm=True)

    assert affiliate.auto_approve() == 0
    [blocked] = affiliate.approve(admin_user, [renewal_id])
    assert blocked == {"id": renewal_id, "result": "partner_inactive", "status": "pending"}
    assert _affiliate_leads() == 0

    # Subsequent renewal webhook for the same subscription is ignored and not stored.
    later = _sub_order(secret, "CUT-3", "sub-cut-1")
    assert later == {"status": "ignored"}
    assert len(conversions()) == 2


def test_gdpr_export_includes_affiliate_subscriptions_and_is_renewal(
        secret, admin_user, partner_user):
    from api import gdpr

    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _sub_order(secret, "GDPR-1", "sub-gdpr-1", ref=code)
    _sub_order(secret, "GDPR-2", "sub-gdpr-1")

    document = gdpr.export_person(partner_user["email"], admin_user)
    assert len(document["affiliate_subscriptions"]) == 1
    sub = document["affiliate_subscriptions"][0]
    assert sub["source"] == "webhook"
    assert sub["subscription_id"] == "sub-gdpr-1"
    assert sub["link_id"] is not None
    assert sub["started_at"] is not None
    assert sub["created_at"] is not None
    assert [(o["order_id"], o["is_renewal"]) for o in document["affiliate_orders"]] == [
        ("GDPR-1", False),
        ("GDPR-2", True),
    ]


def test_conversions_list_and_read_orders_expose_is_renewal_and_recurring_months(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _sub_order(secret, "READ-1", "sub-read-1", ref=code)
    _sub_order(secret, "READ-2", "sub-read-1")

    admin_token = login(call_api, admin_user)
    status, body = call_api("GET", "/api/affiliate/conversions", token=admin_token)
    assert status == 200
    assert body["recurring_months"] == 12
    assert [(i["order_id"], i["is_renewal"]) for i in body["items"]] == [
        ("READ-2", True),
        ("READ-1", False),
    ]

    staff_orders = affiliate.read_orders(admin_user)
    assert [(o["order_id"], o["is_renewal"]) for o in staff_orders] == [
        ("READ-2", True),
        ("READ-1", False),
    ]

    partner_orders = affiliate.read_orders(partner_user)
    assert [(o["order_id"], o["is_renewal"]) for o in partner_orders] == [
        ("READ-2", True),
        ("READ-1", False),
    ]
    assert set(partner_orders[0].keys()) == {
        "id", "order_id", "status", "amount", "currency", "occurred_at", "commission", "is_renewal",
        "attribution", "link_id", "link_name",
    }

    set_affiliate_settings(recurring_months="0")
    status, body_off = call_api("GET", "/api/affiliate/conversions", token=admin_token)
    assert status == 200
    assert body_off["recurring_months"] == 0


def test_partner_summary_exposes_renewals_recurring_months_and_isolated_orders(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    set_affiliate_settings(recurring_months="12")
    code_a = link_for(partner_user)["code"]
    code_b = link_for(partner_user_bronze)["code"]

    id_a1 = _sub_order(secret, "PA-1", "sub-pa", ref=code_a)["conversion_id"]
    id_a2 = _sub_order(secret, "PA-2", "sub-pa")["conversion_id"]
    id_a3 = _sub_order(secret, "PA-3", "sub-pa")["conversion_id"]
    _sub_order(secret, "PB-1", "sub-pb", ref=code_b)
    _sub_order(secret, "PB-2", "sub-pb")

    # Reject PA-3 so only active-status renewals count toward summary['renewals'].
    affiliate.reject(admin_user, [id_a3])

    # Equal received_at verifies deterministic newest-first tie-breaking by id DESC.
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_conversions SET received_at = '2026-05-01T10:00:00+00:00' "
            "WHERE id = ANY(?)",
            ([id_a1, id_a2, id_a3],),
        )

    status, body_a = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert body_a["recurring_months"] == 12
    assert body_a["purchases"] == 1
    assert body_a["renewals"] == 1
    assert [(o["order_id"], o["is_renewal"]) for o in body_a["orders"]] == [
        ("PA-3", True),
        ("PA-2", True),
        ("PA-1", False),
    ]
    assert all(not o["order_id"].startswith("PB-") for o in body_a["orders"])

    status, body_b = call_api("GET", "/api/affiliate/me",
                              token=login(call_api, partner_user_bronze))
    assert status == 200
    assert body_b["purchases"] == 1
    assert body_b["renewals"] == 1
    assert [(o["order_id"], o["is_renewal"]) for o in body_b["orders"]] == [
        ("PB-2", True),
        ("PB-1", False),
    ]


def test_partner_summary_purchases_excludes_renewals_while_commissions_include_both(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    from decimal import Decimal
    from api import leads

    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]

    def _one_time(order_id, amount):
        response = post_webhook(secret, {**ORDER, "order_id": order_id, "amount": amount,
                                         "ref": code})
        assert response.status_code == 200, response.get_json()
        return response.get_json()["conversion_id"]

    # 1 approved one-time order + 1 pending initial subscription order -> purchases == 2
    one_time_approved_id = _one_time("MIX-OT-APP", "1000.00")
    [res_ot] = affiliate.approve(admin_user, [one_time_approved_id])
    assert res_ot["result"] == "approved"

    _sub_order(secret, "MIX-SUB-INIT", "sub-mix-1", ref=code, amount="600.00")

    # 1 pending renewal + 1 approved renewal -> renewals == 2
    _sub_order(secret, "MIX-SUB-REN-PEND", "sub-mix-1", amount="400.00")
    ren_approved_id = _sub_order(secret, "MIX-SUB-REN-APP", "sub-mix-1",
                                 amount="500.00")["conversion_id"]
    [res_ren] = affiliate.approve(admin_user, [ren_approved_id])
    assert res_ren["result"] == "approved"

    # Rejected one-time and rejected renewal must not count in purchases, renewals, or commissions.
    ot_rejected_id = _one_time("MIX-OT-REJ", "800.00")
    ren_rejected_id = _sub_order(secret, "MIX-SUB-REN-REJ", "sub-mix-1",
                                 amount="300.00")["conversion_id"]
    affiliate.reject(admin_user, [ot_rejected_id, ren_rejected_id])

    expected_pending = (
        Decimal(str(leads.affiliate_commission_forecast(
            partner_user["id"], affiliate.money("600.00"))))
        + Decimal(str(leads.affiliate_commission_forecast(
            partner_user["id"], affiliate.money("400.00"))))
    ).quantize(Decimal("0.01"))
    expected_approved = (
        Decimal(str(res_ot["commission"])) + Decimal(str(res_ren["commission"]))
    ).quantize(Decimal("0.01"))
    assert expected_pending > Decimal("0.00")
    assert expected_approved > Decimal("0.00")

    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert body["purchases"] == 2
    assert body["renewals"] == 2
    assert body["pending_count"] == 2
    assert Decimal(body["pending_commission"]) == expected_pending
    assert Decimal(body["approved_commission"]) == expected_approved

    # Another partner sees zero of the first partner's purchases, renewals, or commissions.
    status_other, body_other = call_api("GET", "/api/affiliate/me",
                                        token=login(call_api, partner_user_bronze))
    assert status_other == 200
    assert body_other["purchases"] == 0
    assert body_other["renewals"] == 0
    assert body_other["pending_count"] == 0
    assert body_other["pending_commission"] == "0.00"
    assert body_other["approved_commission"] == "0.00"


def test_renewal_permissions_forbid_partner_list_approve_and_manager_approve(
        secret, manager_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _sub_order(secret, "PERM-1", "sub-perm", ref=code)
    renewal_id = _sub_order(secret, "PERM-2", "sub-perm")["conversion_id"]

    partner_token = login(call_api, partner_user)
    manager_token = login(call_api, manager_user)

    status, _ = call_api("GET", "/api/affiliate/conversions", token=partner_token)
    assert status == 403
    status, _ = call_api("POST", "/api/affiliate/conversions/approve",
                         body={"ids": [renewal_id]}, token=partner_token)
    assert status == 403
    status, _ = call_api("POST", "/api/affiliate/conversions/approve",
                         body={"ids": [renewal_id]}, token=manager_token)
    assert status == 403
    assert _conversion(renewal_id)["status"] == "pending"


def test_gdpr_erasure_detaches_affiliate_subscriptions_and_scrubs_click_id(
        secret, admin_user, partner_user):
    from api import gdpr

    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO affiliate_clicks (click_id, link_id, partner_id) "
            "VALUES ('click_erase_00000001', ?, ?)",
            (link["id"], partner_user["id"]),
        )
    _sub_order(secret, "ERASE-SUB-1", "sub-erase-1", ref="click_erase_00000001")

    with get_conn() as conn:
        before = conn.execute(
            "SELECT partner_id, link_id, click_id FROM affiliate_subscriptions "
            "WHERE subscription_id = 'sub-erase-1'"
        ).fetchone()
    assert (before["partner_id"], before["link_id"], before["click_id"]) == (
        partner_user["id"], link["id"], "click_erase_00000001")

    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)

    with get_conn() as conn:
        after = conn.execute(
            "SELECT partner_id, link_id, click_id FROM affiliate_subscriptions "
            "WHERE subscription_id = 'sub-erase-1'"
        ).fetchone()
    assert after is not None
    assert (after["partner_id"], after["link_id"], after["click_id"]) == (None, None, None)

    # Even if an account were reactivated by mistake, detached subscriptions ignore renewals.
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 1 WHERE id = ?", (partner_user["id"],))
    assert _sub_order(secret, "ERASE-SUB-2", "sub-erase-1") == {"status": "ignored"}
    assert len(conversions()) == 1


@pytest.mark.parametrize("cancel_mode", [
    "refunded", "rejected", "reversed", "refund_after_approval",
])
def test_cancelled_initial_payment_blocks_manual_and_auto_approval_of_pending_renewals(
        secret, admin_user, partner_user, call_api, cancel_mode):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    code = link_for(partner_user)["code"]
    init_order = f"BLK-{cancel_mode}-1"
    ren_order = f"BLK-{cancel_mode}-2"
    sub_id = f"sub-blk-{cancel_mode}"

    init_id = _sub_order(secret, init_order, sub_id, ref=code,
                         occurred_at=_days_ago(25))["conversion_id"]
    renewal_id = _sub_order(secret, ren_order, sub_id,
                            occurred_at=_days_ago(20))["conversion_id"]
    _backdate(renewal_id, 20)

    if cancel_mode == "refunded":
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": init_order,
        }).status_code == 200
    elif cancel_mode == "rejected":
        affiliate.reject(admin_user, [init_id])
    elif cancel_mode == "reversed":
        affiliate.approve(admin_user, [init_id])
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": init_order,
        }).status_code == 200
        affiliate.reverse(admin_user, init_id)
    elif cancel_mode == "refund_after_approval":
        affiliate.approve(admin_user, [init_id])
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": init_order,
        }).status_code == 200

    leads_before = _affiliate_leads()
    [blocked] = affiliate.approve(admin_user, [renewal_id])
    assert blocked == {
        "id": renewal_id, "result": "initial_order_cancelled", "status": "pending",
    }
    assert _conversion(renewal_id)["status"] == "pending"
    assert _conversion(renewal_id)["lead_id"] is None
    assert _affiliate_leads() == leads_before

    assert affiliate.auto_approve() == 0
    assert _conversion(renewal_id)["status"] == "pending"
    assert _affiliate_leads() == leads_before

    admin_token = login(call_api, admin_user)
    status, body = call_api("GET", "/api/affiliate/conversions", token=admin_token)
    assert status == 200
    by_id = {item["id"]: item for item in body["items"]}
    assert by_id[renewal_id]["initial_order_cancelled"] is True
    assert by_id[init_id]["initial_order_cancelled"] is False

    # Partner read_orders keeps its exact key set without leaking internal flags.
    partner_orders = affiliate.read_orders(partner_user)
    assert set(partner_orders[0].keys()) == {
        "id", "order_id", "status", "amount", "currency", "occurred_at", "commission", "is_renewal",
        "attribution", "link_id", "link_name",
    }


def test_partial_refund_on_initial_payment_keeps_pending_renewals_approvable(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    code = link_for(partner_user)["code"]

    # Case 1: initial pending with partial refund -> manual approve of renewal succeeds.
    init_a = _sub_order(secret, "PR-A1", "sub-pr-a", ref=code, amount="1000.00")["conversion_id"]
    ren_a = _sub_order(secret, "PR-A2", "sub-pr-a", amount="1000.00")["conversion_id"]
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "PR-A1", "amount": "400.00",
    }).status_code == 200

    # Case 2: initial approved after partial refund -> auto_approve of aged renewal succeeds.
    init_b = _sub_order(secret, "PR-B1", "sub-pr-b", ref=code, amount="1000.00")["conversion_id"]
    ren_b = _sub_order(secret, "PR-B2", "sub-pr-b", amount="1000.00",
                       occurred_at=_days_ago(20))["conversion_id"]
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "PR-B1", "amount": "400.00",
    }).status_code == 200
    affiliate.approve(admin_user, [init_b])
    _backdate(ren_b, 20)

    # Case 3: initial in partial refund_after_approval -> auto_approve of aged renewal succeeds.
    init_c = _sub_order(secret, "PR-C1", "sub-pr-c", ref=code, amount="1000.00")["conversion_id"]
    ren_c = _sub_order(secret, "PR-C2", "sub-pr-c", amount="1000.00",
                       occurred_at=_days_ago(20))["conversion_id"]
    affiliate.approve(admin_user, [init_c])
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "PR-C1", "amount": "400.00",
    }).status_code == 200
    _backdate(ren_c, 20)

    admin_token = login(call_api, admin_user)
    status, body = call_api("GET", "/api/affiliate/conversions", token=admin_token)
    assert status == 200
    by_id = {item["id"]: item for item in body["items"]}
    assert by_id[ren_a]["initial_order_cancelled"] is False
    assert by_id[ren_b]["initial_order_cancelled"] is False
    assert by_id[ren_c]["initial_order_cancelled"] is False
    assert by_id[init_a]["initial_order_cancelled"] is False

    [manual_ok] = affiliate.approve(admin_user, [ren_a])
    assert manual_ok["result"] == "approved"
    assert _conversion(ren_a)["status"] == "approved"

    assert affiliate.auto_approve() == 2
    assert _conversion(ren_b)["status"] == "approved"
    assert _conversion(ren_c)["status"] == "approved"


def test_assign_non_subscription_order_leaves_subscriptions_empty(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    conv_id = post_webhook(secret, {**ORDER, "order_id": "OT-UNATTR"}).get_json()["conversion_id"]
    assert _conversion(conv_id)["status"] == "unattributed"

    affiliate.assign(admin_user, conv_id, partner_user["id"])

    row = _conversion(conv_id)
    assert row["status"] == "pending"
    assert row["partner_id"] == partner_user["id"]
    assert row["subscription_id"] is None
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) FROM affiliate_subscriptions").fetchone()[0] == 0


def test_assign_unattributed_subscription_without_partner_link_and_reject_interplay(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")

    # Partner has not created a referral link yet (_live_link returns None).
    conv_id = _sub_order(secret, "NOLINK-1", "sub-nolink")["conversion_id"]
    assert _conversion(conv_id)["status"] == "unattributed"

    affiliate.assign(admin_user, conv_id, partner_user["id"])
    with get_conn() as conn:
        sub = conn.execute(
            "SELECT * FROM affiliate_subscriptions WHERE subscription_id = 'sub-nolink'"
        ).fetchone()
    assert sub is not None
    assert (sub["source"], sub["partner_id"], sub["link_id"]) == (
        "webhook", partner_user["id"], None)
    assert _conversion(conv_id)["subscription_id"] == sub["id"]

    # Renewal attributes cleanly even when link_id is NULL.
    ren = _sub_order(secret, "NOLINK-2", "sub-nolink")
    assert ren["status"] == "pending"
    assert _conversion(ren["conversion_id"])["partner_id"] == partner_user["id"]
    assert _conversion(ren["conversion_id"])["is_renewal"] is True

    # Rejecting the assigned initial subscription payment stops subsequent renewals.
    affiliate.reject(admin_user, [conv_id])
    after_reject = _sub_order(secret, "NOLINK-3", "sub-nolink")
    assert after_reject == {"status": "ignored"}
    assert len(conversions()) == 2


def test_assign_does_not_hijack_other_or_erased_partner_subscription_and_relinks_same_partner(
        secret, admin_user, partner_user, partner_user_bronze):
    from api import gdpr

    set_affiliate_settings(recurring_months="12")
    code_a = link_for(partner_user)["code"]

    # (a) Different partner already owns sub_owned: assigning unattributed row to partner B
    # must NOT overwrite affiliate_subscriptions or link subscription_id.
    unattr_owned = _sub_order(secret, "OWN-UNATTR", "sub_owned")["conversion_id"]
    _sub_order(secret, "OWN-A1", "sub_owned", ref=code_a)

    affiliate.assign(admin_user, unattr_owned, partner_user_bronze["id"])
    with get_conn() as conn:
        sub_owned = conn.execute(
            "SELECT * FROM affiliate_subscriptions WHERE subscription_id = 'sub_owned'"
        ).fetchone()
    assert sub_owned["partner_id"] == partner_user["id"]
    row_owned = _conversion(unattr_owned)
    assert row_owned["status"] == "pending"
    assert row_owned["partner_id"] == partner_user_bronze["id"]
    assert row_owned["subscription_id"] is None

    ren_owned = _sub_order(secret, "OWN-REN", "sub_owned")
    assert ren_owned["status"] == "pending"
    assert _conversion(ren_owned["conversion_id"])["partner_id"] == partner_user["id"]

    # (b) Same partner already owns sub_same: assigning links existing row without duplicating.
    unattr_same = _sub_order(secret, "SAME-UNATTR", "sub_same")["conversion_id"]
    _sub_order(secret, "SAME-A1", "sub_same", ref=code_a)
    affiliate.assign(admin_user, unattr_same, partner_user["id"])
    with get_conn() as conn:
        same_subs = conn.execute(
            "SELECT * FROM affiliate_subscriptions WHERE subscription_id = 'sub_same'"
        ).fetchall()
    assert len(same_subs) == 1
    assert _conversion(unattr_same)["subscription_id"] == same_subs[0]["id"]

    # (c) Erased partner (partner_id IS NULL): assigning to partner B must NOT hijack it.
    unattr_erased = _sub_order(secret, "ERASE-UNATTR", "sub_erased")["conversion_id"]
    _sub_order(secret, "ERASE-A1", "sub_erased", ref=code_a)
    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)

    affiliate.assign(admin_user, unattr_erased, partner_user_bronze["id"])
    with get_conn() as conn:
        sub_erased = conn.execute(
            "SELECT * FROM affiliate_subscriptions WHERE subscription_id = 'sub_erased'"
        ).fetchone()
    assert sub_erased["partner_id"] is None
    row_erased = _conversion(unattr_erased)
    assert row_erased["status"] == "pending"
    assert row_erased["partner_id"] == partner_user_bronze["id"]
    assert row_erased["subscription_id"] is None

    ren_erased = _sub_order(secret, "ERASE-REN", "sub_erased")
    assert ren_erased == {"status": "ignored"}


def test_assign_locks_subscription_before_conversion_row(
        secret, admin_user, partner_user, monkeypatch):
    set_affiliate_settings(recurring_months="12")
    sub_conv = _sub_order(secret, "LOCK-SUB-1", "sub-lock-order")["conversion_id"]
    one_time = post_webhook(secret, {**ORDER, "order_id": "LOCK-OT-1"}).get_json()["conversion_id"]

    orig_lock = affiliate._lock
    orig_locked = affiliate._locked
    events = []

    def trace_lock(conn, key):
        events.append(("lock", key))
        return orig_lock(conn, key)

    def trace_locked(conn, ids):
        events.append(("locked", list(ids)))
        return orig_locked(conn, ids)

    monkeypatch.setattr(affiliate, "_lock", trace_lock)
    monkeypatch.setattr(affiliate, "_locked", trace_locked)

    affiliate.assign(admin_user, sub_conv, partner_user["id"])
    assert events == [
        ("lock", "affiliate-sub:webhook:sub-lock-order"),
        ("locked", [sub_conv]),
    ]

    events.clear()
    affiliate.assign(admin_user, one_time, partner_user["id"])
    assert events == [("locked", [one_time])]

    events.clear()
    with pytest.raises(affiliate.AffiliateError) as caught:
        affiliate.assign(admin_user, 999999, partner_user["id"])
    assert (caught.value.status, caught.value.code) == (404, "not_found")
    assert events == []


def test_assign_second_unattributed_order_for_same_subscription_marks_it_renewal(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12")
    first_id = _sub_order(secret, "UNATTR-M1", "sub-two-unattr")["conversion_id"]
    second_id = _sub_order(secret, "UNATTR-M2", "sub-two-unattr")["conversion_id"]
    assert _conversion(first_id)["is_renewal"] is False
    assert _conversion(second_id)["is_renewal"] is False

    affiliate.assign(admin_user, first_id, partner_user["id"])
    first_row = _conversion(first_id)
    assert first_row["subscription_id"] is not None
    assert first_row["is_renewal"] is False

    affiliate.assign(admin_user, second_id, partner_user["id"])
    second_row = _conversion(second_id)
    assert second_row["subscription_id"] == first_row["subscription_id"]
    assert second_row["is_renewal"] is True

    status, summary = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert summary["purchases"] == 1
    assert summary["renewals"] == 1

    # Rejecting the second order (a renewal) must not invalidate future renewals.
    affiliate.reject(admin_user, [second_id])
    third = _sub_order(secret, "UNATTR-M3", "sub-two-unattr")
    assert third["status"] == "pending"
    third_row = _conversion(third["conversion_id"])
    assert third_row["partner_id"] == partner_user["id"]
    assert third_row["is_renewal"] is True

    status, listing = call_api("GET", "/api/affiliate/conversions",
                               token=login(call_api, admin_user))
    assert status == 200
    by_id = {item["id"]: item for item in listing["items"]}
    assert by_id[third["conversion_id"]]["initial_order_cancelled"] is False
    assert affiliate.approve(admin_user, [third["conversion_id"]])[0]["result"] == "approved"


def test_unlinked_stripe_subscription_conversion_never_auto_approves(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    import json
    import time
    from api.tests.integration.affiliate_helpers import client

    stripe_secret = "whsec_" + "unlnk" * 6
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    status, _ = call_api("PUT", "/api/affiliate/stripe-secret", body={"secret": stripe_secret},
                         token=login(call_api, admin_user))
    assert status == 200
    code_a = link_for(partner_user)["code"]
    now = int(time.time())

    def send_stripe(payload):
        body = json.dumps(payload).encode()
        header = affiliate.sign(stripe_secret, body, now)
        res = client().post("/api/affiliate/stripe", data=body, headers={
            "Content-Type": "application/json", "Stripe-Signature": header})
        assert res.status_code == 200, res.get_json()
        return res.get_json()

    # First an unattributed Stripe subscription checkout carrying a pi_ reference arrives
    # before Partner A's attributed checkout claims sub_stripe_unlinked.
    unlinked_id = send_stripe({"id": "evt_u1", "type": "checkout.session.completed",
                               "data": {"object": {
        "id": "cs_unlnk_other", "object": "checkout.session", "mode": "subscription",
        "subscription": "sub_stripe_unlinked", "invoice": "in_unlnk_1",
        "client_reference_id": None, "amount_total": 24600,
        "total_details": {"amount_tax": 4600}, "currency": "pln",
        "payment_intent": "pi_unlnk_sub_1", "payment_status": "paid", "created": now - 60,
    }}})["conversion_id"]

    # Partner A now owns sub_stripe_unlinked.
    send_stripe({"id": "evt_u2", "type": "checkout.session.completed", "data": {"object": {
        "id": "cs_unlnk_owner", "object": "checkout.session", "mode": "subscription",
        "subscription": "sub_stripe_unlinked", "invoice": "in_unlnk_2",
        "client_reference_id": code_a, "amount_total": 24600,
        "total_details": {"amount_tax": 4600}, "currency": "pln",
        "payment_intent": None, "payment_status": "paid", "created": now - 60,
    }}})

    # Assigning the unattributed Stripe subscription checkout to Partner B leaves
    # subscription_id NULL (no hijack) while external_subscription_id remains set.
    affiliate.assign(admin_user, unlinked_id, partner_user_bronze["id"])
    unlinked = _conversion(unlinked_id)
    assert unlinked["source"] == "stripe"
    assert unlinked["payment_ref"] == "pi_unlnk_sub_1"
    assert unlinked["subscription_id"] is None
    assert unlinked["external_subscription_id"] == "sub_stripe_unlinked"
    assert unlinked["is_renewal"] is False

    # A genuine one-time Stripe pi_ checkout still auto-approves once aged.
    onetime_id = send_stripe({"id": "evt_u3", "type": "checkout.session.completed",
                              "data": {"object": {
        "id": "cs_unlnk_onetime", "object": "checkout.session", "mode": "payment",
        "client_reference_id": code_a, "amount_total": 24600,
        "total_details": {"amount_tax": 4600}, "currency": "pln",
        "payment_intent": "pi_unlnk_onetime_3", "payment_status": "paid", "created": now - 60,
    }}})["conversion_id"]

    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET occurred_at = now() - interval '20 days', "
                     "received_at = now() - interval '20 days' WHERE source = 'stripe'")

    assert affiliate.auto_approve() == 1
    assert _conversion(onetime_id)["status"] == "approved"
    assert _conversion(unlinked_id)["status"] == "pending"


def test_assign_out_of_order_promotes_earlier_payment_and_enforces_refund_guard(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    t1, t2, t3 = _days_ago(90), _days_ago(60), _days_ago(30)
    o1_id = _sub_order(secret, "OOO-1", "sub-ooo-1", occurred_at=t1)["conversion_id"]
    o2_id = _sub_order(secret, "OOO-2", "sub-ooo-1", occurred_at=t2)["conversion_id"]

    affiliate.assign(admin_user, o2_id, partner_user["id"])
    affiliate.assign(admin_user, o1_id, partner_user["id"])

    o1_row = _conversion(o1_id)
    o2_row = _conversion(o2_id)
    assert o1_row["is_renewal"] is False
    assert o2_row["is_renewal"] is True
    assert o1_row["subscription_id"] is not None
    assert o2_row["subscription_id"] == o1_row["subscription_id"]
    with get_conn() as conn:
        sub = conn.execute(
            "SELECT started_at FROM affiliate_subscriptions WHERE id = ?",
            (o1_row["subscription_id"],),
        ).fetchone()
    assert sub["started_at"] == o1_row["occurred_at"]

    _backdate(o2_id, 20)
    _refund(secret, "OOO-1")

    assert affiliate.approve(admin_user, [o2_id]) == [
        {"id": o2_id, "result": "initial_order_cancelled", "status": "pending"},
    ]
    assert _conversion(o2_id)["status"] == "pending"
    assert _affiliate_leads() == 0

    assert affiliate.auto_approve() == 0
    assert _conversion(o2_id)["status"] == "pending"

    status, listing = call_api("GET", "/api/affiliate/conversions",
                               token=login(call_api, admin_user))
    assert status == 200
    by_id = {item["id"]: item for item in listing["items"]}
    assert by_id[o2_id]["initial_order_cancelled"] is True
    assert by_id[o1_id]["initial_order_cancelled"] is False

    o3 = _sub_order(secret, "OOO-3", "sub-ooo-1", occurred_at=t3)
    assert o3 == {"status": "ignored"}
    assert len(conversions()) == 2


def test_assign_earlier_order_when_later_already_approved_preserves_lead_and_updates_summary(
        secret, admin_user, partner_user, call_api):
    from decimal import Decimal

    set_affiliate_settings(recurring_months="12")
    o1_id = _sub_order(secret, "OOA-1", "sub-ooo-approved", amount="1000.00",
                       occurred_at=_days_ago(90))["conversion_id"]
    o2_id = _sub_order(secret, "OOA-2", "sub-ooo-approved", amount="1000.00",
                       occurred_at=_days_ago(60))["conversion_id"]

    affiliate.assign(admin_user, o2_id, partner_user["id"])
    [approved] = affiliate.approve(admin_user, [o2_id])
    assert approved["result"] == "approved"
    lead_id = approved["lead_id"]
    original_commission = _lead(lead_id)["commission"]

    affiliate.assign(admin_user, o1_id, partner_user["id"])

    o1_row = _conversion(o1_id)
    o2_row = _conversion(o2_id)
    assert o1_row["is_renewal"] is False
    assert o1_row["status"] == "pending"
    assert o1_row["subscription_id"] is not None
    assert o1_row["subscription_id"] == o2_row["subscription_id"]

    assert o2_row["is_renewal"] is True
    assert o2_row["status"] == "approved"
    assert o2_row["lead_id"] == lead_id
    assert _lead(lead_id)["commission"] == original_commission

    with get_conn() as conn:
        sub = conn.execute(
            "SELECT started_at FROM affiliate_subscriptions WHERE id = ?",
            (o1_row["subscription_id"],),
        ).fetchone()
    assert sub["started_at"] == o1_row["occurred_at"]

    status, summary = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert summary["purchases"] == 1
    assert summary["renewals"] == 1
    assert summary["pending_count"] == 1
    assert Decimal(summary["pending_commission"]) == Decimal(str(original_commission))
    assert Decimal(summary["approved_commission"]) == Decimal(str(original_commission))

    _refund(secret, "OOA-1")
    assert _conversion(o2_id)["status"] == "approved"
    assert _conversion(o2_id)["lead_id"] == lead_id
    assert _lead(lead_id)["commission"] == original_commission
    assert _sub_order(secret, "OOA-3", "sub-ooo-approved",
                      occurred_at=_days_ago(30)) == {"status": "ignored"}


def test_assign_out_of_order_db_insert_ascending_locks_and_three_order_reverse(
        secret, admin_user, partner_user, monkeypatch):
    set_affiliate_settings(recurring_months="12")

    # Out-of-order DB insertion: later order inserted first (o2_id < o1_id)
    # while o1 occurred earlier than o2.
    o2_id = _sub_order(secret, "OOID-2", "sub-ooo-dbid",
                       occurred_at=_days_ago(60))["conversion_id"]
    o1_id = _sub_order(secret, "OOID-1", "sub-ooo-dbid",
                       occurred_at=_days_ago(90))["conversion_id"]
    assert o2_id < o1_id

    affiliate.assign(admin_user, o2_id, partner_user["id"])

    orig_lock = affiliate._lock
    orig_locked = affiliate._locked
    events = []

    def trace_lock(conn, key):
        events.append(("lock", key))
        return orig_lock(conn, key)

    def trace_locked(conn, ids):
        events.append(("locked", list(ids)))
        return orig_locked(conn, ids)

    monkeypatch.setattr(affiliate, "_lock", trace_lock)
    monkeypatch.setattr(affiliate, "_locked", trace_locked)

    affiliate.assign(admin_user, o1_id, partner_user["id"])
    assert events == [
        ("lock", "affiliate-sub:webhook:sub-ooo-dbid"),
        ("locked", [o2_id, o1_id]),
    ]
    assert _conversion(o1_id)["is_renewal"] is False
    assert _conversion(o2_id)["is_renewal"] is True
    with get_conn() as conn:
        sub_dbid = conn.execute(
            "SELECT started_at FROM affiliate_subscriptions WHERE subscription_id = 'sub-ooo-dbid'"
        ).fetchone()
    assert sub_dbid["started_at"] == _conversion(o1_id)["occurred_at"]

    # Three-order reverse assignment: O-3 -> O-2 -> O-1 leaves O-1 as sole initial payment.
    t_o1 = _sub_order(secret, "OOT-1", "sub-ooo-three",
                      occurred_at=_days_ago(90))["conversion_id"]
    t_o2 = _sub_order(secret, "OOT-2", "sub-ooo-three",
                      occurred_at=_days_ago(60))["conversion_id"]
    t_o3 = _sub_order(secret, "OOT-3", "sub-ooo-three",
                      occurred_at=_days_ago(30))["conversion_id"]

    affiliate.assign(admin_user, t_o3, partner_user["id"])
    affiliate.assign(admin_user, t_o2, partner_user["id"])
    affiliate.assign(admin_user, t_o1, partner_user["id"])

    assert _conversion(t_o1)["is_renewal"] is False
    assert _conversion(t_o2)["is_renewal"] is True
    assert _conversion(t_o3)["is_renewal"] is True
    with get_conn() as conn:
        sub_three = conn.execute(
            "SELECT id, started_at FROM affiliate_subscriptions "
            "WHERE subscription_id = 'sub-ooo-three'"
        ).fetchone()
        initial_count = conn.execute(
            "SELECT count(*) AS n FROM affiliate_conversions "
            "WHERE subscription_id = ? AND NOT is_renewal",
            (sub_three["id"],),
        ).fetchone()["n"]
    assert initial_count == 1
    assert sub_three["started_at"] == _conversion(t_o1)["occurred_at"]


def _code_order(secret, order_id="DC-1", amount="1000.00", code="SUMMER10", **extra):
    response = post_webhook(secret, {
        **ORDER, "order_id": order_id, "amount": amount, "coupon": code, **extra})
    assert response.status_code == 200, response.get_json()
    return response.get_json()["conversion_id"]


def test_a_discount_code_order_is_approved_like_a_link_order(
        secret, admin_user, partner_user, attach_partner_bonus):
    attach_partner_bonus(partner_user, "percent", 1.5)
    coupon_for(partner_user, discount_code="SUMMER10")
    expected = _normal_won_commission(partner_user, admin_user, 1000)
    conversion_id = _code_order(secret)
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result["result"] == "approved"
    lead = _lead(result["lead_id"])
    assert (lead["partner_id"], lead["source"]) == (partner_user["id"], "affiliate")
    assert expected and lead["commission"] == expected
    row = _conversion(conversion_id)
    assert (row["status"], row["attribution"]) == ("approved", "code")


def test_a_discount_code_order_is_taken_by_automatic_approval(secret, partner_user):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    coupon_for(partner_user, discount_code="SUMMER10")
    conversion_id = _code_order(secret, occurred_at=_days_ago(15))
    _backdate(conversion_id, 15)
    assert run_maintenance()["affiliate_auto_approved"] == 1
    assert _conversion(conversion_id)["status"] == "approved"


def test_an_inactive_partner_cannot_be_paid_for_a_discount_code_order(
        secret, admin_user, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10")
    conversion_id = _code_order(secret)
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result["result"] == "partner_inactive"
    assert _conversion(conversion_id)["status"] == "pending"
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM leads WHERE source = 'affiliate'"
                            ).fetchone()["n"] == 0


def test_a_pending_order_of_a_since_revoked_discount_code_stays_approvable(
        secret, admin_user, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    conversion_id = _code_order(secret)
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (coupon["id"],))
    [result] = affiliate.approve(admin_user, [conversion_id])
    assert result["result"] == "approved"


ATTRIBUTION_KEYS = ("attribution", "coupon_id", "coupon_code", "coupon_ref", "link_partner_name")


def test_staff_see_how_each_order_was_attributed(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    link = link_for(partner_user_bronze)
    conflict = _code_order(secret, "CF-1", ref=link["code"])
    by_link = post_webhook(secret, {
        **ORDER, "order_id": "LK-1", "ref": link["code"]}).get_json()["conversion_id"]
    dead = _code_order(secret, "DD-1", code="GONE99")

    status, body = call_api("GET", "/api/affiliate/conversions", token=login(call_api, admin_user))
    assert status == 200
    items = {item["id"]: item for item in body["items"]}
    assert {key: items[conflict][key] for key in ATTRIBUTION_KEYS} == {
        "attribution": "code", "coupon_id": coupon["id"], "coupon_code": "SUMMER10",
        "coupon_ref": "SUMMER10", "link_partner_name": partner_user_bronze["name"]}
    assert {key: items[by_link][key] for key in ATTRIBUTION_KEYS} == {
        "attribution": "link", "coupon_id": None, "coupon_code": None,
        "coupon_ref": None, "link_partner_name": None}
    assert {key: items[dead][key] for key in ATTRIBUTION_KEYS} == {
        "attribution": None, "coupon_id": None, "coupon_code": None,
        "coupon_ref": "GONE99", "link_partner_name": None}


def test_a_partner_sees_only_the_kind_of_attribution_of_his_orders(
        secret, partner_user, partner_user_bronze, call_api):
    coupon_for(partner_user, discount_code="SUMMER10")
    link = link_for(partner_user_bronze)
    conflict = _code_order(secret, "CF-2", ref=link["code"])

    [item] = affiliate.read_orders(partner_user)
    assert item["id"] == conflict and item["attribution"] == "code"
    assert set(item) == {
        "id", "order_id", "status", "amount", "currency", "occurred_at", "commission",
        "is_renewal", "attribution", "link_id", "link_name"}
    assert item["link_id"] is None and item["link_name"] is None

    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    [shown] = body["orders"]
    assert shown["attribution"] == "code"
    for hidden in ("coupon_ref", "coupon_code", "coupon_id", "link_partner_id",
                   "link_partner_name"):
        assert hidden not in shown

    # The partner whose link lost never sees the order.
    assert affiliate.read_orders(partner_user_bronze) == []
    status, body = call_api("GET", "/api/affiliate/me",
                            token=login(call_api, partner_user_bronze))
    assert status == 200 and body["orders"] == []
