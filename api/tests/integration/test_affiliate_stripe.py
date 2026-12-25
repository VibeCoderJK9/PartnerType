"""The Stripe receiver: Checkout sessions in, refunds matched by payment intent."""
import json
import time

import pytest

from api import affiliate
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    click_for, client, conversions, coupon_for, link_for, login, set_affiliate_settings,
)
from api.tests.integration.webhook_helpers import endpoint_for, outbox

STRIPE_SECRET = "whsec_" + "test" * 7  # a made-up fixture, built so scanners do not flag it


@pytest.fixture
def stripe(admin_user, call_api):
    set_affiliate_settings(shop_url="https://shop.example.com/")
    status, _ = call_api("PUT", "/api/affiliate/stripe-secret", body={"secret": STRIPE_SECRET},
                         token=login(call_api, admin_user))
    assert status == 200


def _send(event, secret=STRIPE_SECRET, timestamp=None):
    body = json.dumps(event).encode()
    header = affiliate.sign(secret, body, timestamp or int(time.time()))
    return client().post("/api/affiliate/stripe", data=body, headers={
        "Content-Type": "application/json", "Stripe-Signature": header + ",v0=ignored"})


def _session(ref=None, session_id="cs_test_1", total=24600, tax=4600, currency="pln",
             paid="paid", event_type="checkout.session.completed", metadata=None,
             discounts=None):
    event = {
        "id": "evt_1", "type": event_type,
        "data": {"object": {
            "id": session_id, "object": "checkout.session", "client_reference_id": ref,
            "metadata": metadata or {}, "amount_total": total,
            "total_details": {"amount_tax": tax}, "currency": currency,
            "payment_intent": f"pi_{session_id}", "payment_status": paid,
            "created": int(time.time()) - 60,
            "customer_details": {"email": "buyer@example.test", "name": "Buyer Example"},
        }},
    }
    if discounts is not None:
        event["data"]["object"]["discounts"] = discounts
    return event


PROMOTION = "promo_1MiM6KLkdIwHu7ixrIaX4wgn"


def _promoted(promotion_id=PROMOTION):
    return [{"coupon": None, "promotion_code": promotion_id}]


def _refund(session_id="cs_test_1", refunded=24600, amount=24600):
    return {"id": "evt_2", "type": "charge.refunded", "data": {"object": {
        "id": "ch_1", "object": "charge", "payment_intent": f"pi_{session_id}",
        "amount": amount, "amount_refunded": refunded, "currency": "pln"}}}


def test_a_paid_session_with_a_reference_is_pending(stripe, partner_user):
    link = link_for(partner_user)
    response = _send(_session(ref=link["code"]))
    assert response.status_code == 200
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["order_id"], row["source"], row["payment_ref"]) == (
        "cs_test_1", "stripe", "pi_cs_test_1")
    assert row["amount"] == 200
    assert row["partner_id"] == partner_user["id"]

def test_a_session_with_a_mapped_promotion_code_goes_to_the_code_partner(stripe, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    response = _send(_session(ref=None, discounts=_promoted()))
    assert response.status_code == 200
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert row["attribution"] == "code"
    assert row["coupon_id"] == coupon["id"]
    assert row["coupon_ref"] == PROMOTION
    assert row["amount"] == 200


def test_the_buyer_details_in_the_event_are_not_kept(stripe):
    _send(_session())
    [row] = conversions()
    stored = " ".join(str(value) for value in row.values())
    assert "buyer@example.test" not in stored and "Buyer Example" not in stored


def test_the_reference_may_come_from_metadata(stripe, partner_user):
    link = link_for(partner_user)
    assert _send(_session(metadata={"pt_ref": link["code"]})).get_json()["status"] == "pending"


def test_an_odd_reference_leaves_the_order_unattributed(stripe):
    assert _send(_session(ref="user 42 / campaign")).get_json()["status"] == "unattributed"


def test_an_unpaid_session_waits_for_the_async_payment(stripe):
    response = _send(_session(paid="unpaid"))
    assert response.get_json() == {"status": "ignored"}
    assert conversions() == []
    later = _send(_session(event_type="checkout.session.async_payment_succeeded"))
    assert later.get_json()["status"] == "unattributed"


def test_another_event_type_is_acknowledged_and_ignored(stripe):
    response = _send({"id": "evt_3", "type": "customer.created", "data": {"object": {}}})
    assert response.status_code == 200
    assert response.get_json() == {"status": "ignored"}


def test_a_zero_decimal_currency_is_not_divided(stripe):
    with get_conn() as conn:
        conn.execute("INSERT INTO settings (key, value) VALUES ('currency', 'JPY') "
                     "ON CONFLICT (key) DO UPDATE SET value = 'JPY'")
    _send(_session(total=5000, tax=0, currency="jpy"))
    assert conversions()[0]["amount"] == 5000


def test_a_session_in_another_currency_is_acknowledged_and_not_stored(stripe):
    response = _send(_session(currency="eur"))
    assert response.status_code == 200
    assert response.get_json() == {"status": "ignored"}
    assert conversions() == []


def test_a_referral_sale_in_another_currency_is_acknowledged_and_logged(stripe, partner_user,
                                                                       caplog):
    response = _send(_session(ref=link_for(partner_user)["code"], currency="eur"))
    assert response.status_code == 200
    assert response.get_json() == {"status": "unsupported_currency"}
    assert conversions() == []
    assert "affiliate_stripe_unsupported_currency" in caplog.text


@pytest.mark.parametrize("carrier", ["promotion", "metadata"])
def test_a_discount_code_sale_in_another_currency_is_acknowledged_and_logged(
        stripe, partner_user, caplog, carrier):
    coupon_for(partner_user, promotion_id=PROMOTION)
    if carrier == "promotion":
        session = _session(currency="eur", discounts=_promoted())
    else:
        session = _session(currency="eur", metadata={"pt_coupon": "SUMMER10"})
    response = _send(session)
    assert response.status_code == 200
    assert response.get_json() == {"status": "unsupported_currency"}
    assert conversions() == []
    assert "affiliate_stripe_unsupported_currency" in caplog.text


def test_a_wrong_or_old_stripe_signature_is_refused(stripe):
    assert _send(_session(), secret="whsec_other").status_code == 401
    assert _send(_session(), timestamp=int(time.time()) - 600).status_code == 401
    assert conversions() == []


def test_without_a_stripe_secret_nothing_is_accepted(admin_user):
    set_affiliate_settings()
    assert _send(_session()).status_code == 401


def test_switched_off_is_404(stripe):
    set_affiliate_settings(enabled="0")
    assert _send(_session()).status_code == 404


def test_a_retried_event_is_one_conversion(stripe):
    _send(_session())
    assert _send(_session()).status_code == 200
    assert len(conversions()) == 1


def test_a_full_refund_before_approval_ends_the_order(stripe):
    _send(_session())
    response = _send(_refund())
    assert response.get_json()["status"] == "refunded"


def test_a_partial_refund_is_converted_to_the_net_amount(stripe, partner_user):
    _send(_session(ref=link_for(partner_user)["code"]))
    response = _send(_refund(refunded=12300))
    assert response.get_json()["status"] == "pending"
    assert conversions()[0]["refunded_amount"] == 100


def _held():
    with get_conn() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT source, ref FROM affiliate_early_refunds").fetchall()]


def test_a_refund_of_an_unknown_payment_is_acknowledged(stripe):
    response = _send(_refund(session_id="cs_never"))
    assert response.status_code == 200
    assert response.get_json() == {"status": "ignored"}


def test_a_refund_before_its_session_makes_the_order_start_refunded(stripe, partner_user):
    assert _send(_refund()).get_json() == {"status": "ignored"}
    response = _send(_session(ref=link_for(partner_user)["code"]))
    assert response.get_json()["status"] == "refunded"
    [row] = conversions()
    assert row["refunded_amount"] == 200
    assert _held() == []


def test_a_partial_refund_before_its_session_is_kept_in_proportion(stripe, partner_user):
    _send(_refund(refunded=12300))
    response = _send(_session(ref=link_for(partner_user)["code"]))
    assert response.get_json()["status"] == "pending"
    assert conversions()[0]["refunded_amount"] == 100


def test_a_stripe_refund_after_approval_sends_one_refunded_event(
    stripe, partner_user, admin_user,
):
    _send(_session(ref=link_for(partner_user)["code"]))
    affiliate.approve(admin_user, [conversions()[0]["id"]])
    endpoint_for(events=("affiliate.conversion_refunded",))

    assert _send(_refund(refunded=12300)).get_json()["status"] == "refund_after_approval"
    [event] = outbox()
    data = json.loads(event["body"])["data"]
    assert (event["type"], data["status"], data["refunded_amount"], data["order_id"]) == (
        "affiliate.conversion_refunded", "refund_after_approval", "100.00", "cs_test_1")

    _send(_refund(refunded=12300))
    assert len(outbox()) == 1


def test_a_refund_held_for_a_stripe_payment_is_sent_when_its_session_arrives(
    stripe, partner_user,
):
    endpoint_for(events=("affiliate.conversion_created", "affiliate.conversion_refunded"))

    assert _send(_refund()).get_json() == {"status": "ignored"}
    assert outbox() == []
    response = _send(_session(ref=link_for(partner_user)["code"]))
    assert response.get_json()["status"] == "refunded"

    events = outbox()
    assert [event["type"] for event in events] == [
        "affiliate.conversion_created", "affiliate.conversion_refunded"]
    data = json.loads(events[1]["body"])["data"]
    assert (data["status"], data["refunded_amount"]) == ("refunded", "200.00")


def test_a_stripe_order_paid_within_seconds_of_its_click_sends_created_then_flagged(
    stripe, partner_user,
):
    endpoint_for(events=(
        "affiliate.conversion_created", "affiliate.conversion_flagged"))
    # The session is stamped a minute ago, so a click 62 seconds old is two seconds before it.
    click = click_for(link_for(partner_user), partner_user, age_seconds=62)

    response = _send(_session(ref=click))

    assert response.status_code == 200
    assert response.get_json()["status"] == "pending"
    assert conversions()[0]["flags"] == ["fast_purchase"]
    events = outbox()
    assert [event["type"] for event in events] == [
        "affiliate.conversion_created", "affiliate.conversion_flagged"]
    created, flagged = (json.loads(event["body"])["data"] for event in events)
    assert flagged == created
    assert (flagged["status"], flagged["order_id"]) == ("pending", "cs_test_1")
    for event in events:
        assert "fast_purchase" not in event["body"] and "flags" not in event["body"]


def test_a_rejected_stripe_order_sends_one_rejected_event(stripe, partner_user, admin_user):
    _send(_session(ref=link_for(partner_user)["code"]))
    endpoint_for(events=("affiliate.conversion_rejected",))

    affiliate.reject(admin_user, [conversions()[0]["id"]])

    [event] = outbox()
    data = json.loads(event["body"])["data"]
    assert event["type"] == "affiliate.conversion_rejected"
    assert (data["status"], data["previous_status"], data["order_id"]) == (
        "rejected", "pending", "cs_test_1")


def test_an_order_uses_up_every_refund_held_for_its_payment(stripe, partner_user):
    # A session with an invoice names both the payment intent and the invoice,
    # and so does its refund; the order must use up the refund under both.
    refund = _refund(refunded=12300)
    refund["data"]["object"]["invoice"] = "in_one_off_1"
    _send(refund)
    assert len(_held()) == 2
    session = _session(ref=link_for(partner_user)["code"])
    session["data"]["object"]["invoice"] = "in_one_off_1"
    assert _send(session).get_json()["status"] == "pending"
    assert conversions()[0]["refunded_amount"] == 100
    assert _held() == []


def test_a_refund_in_another_currency_is_not_kept(stripe):
    event = _refund(session_id="cs_eur")
    event["data"]["object"]["currency"] = "eur"
    assert _send(event).get_json() == {"status": "ignored"}
    assert _held() == []


@pytest.mark.parametrize("raw", [b"not json", b"[]", b'{"type": 5}'])
def test_a_malformed_event_is_refused(stripe, raw):
    header = affiliate.sign(STRIPE_SECRET, raw)
    response = client().post("/api/affiliate/stripe", data=raw,
                             headers={"Stripe-Signature": header})
    assert response.status_code == 400


@pytest.mark.parametrize("secret", ["", "ptw_not_stripe", "whsec_", "whsec_" + "a" * 300, 42])
def test_the_stripe_secret_must_look_like_one(admin_user, call_api, secret):
    status, _ = call_api("PUT", "/api/affiliate/stripe-secret", body={"secret": secret},
                         token=login(call_api, admin_user))
    assert status == 400


def test_only_the_administrator_sets_the_stripe_secret(manager_user, call_api):
    status, _ = call_api("PUT", "/api/affiliate/stripe-secret", body={"secret": STRIPE_SECRET},
                         token=login(call_api, manager_user))
    assert status == 403


def test_the_settings_show_the_stripe_address_and_fingerprint_only(stripe, admin_user, call_api):
    _, body = call_api("GET", "/api/affiliate/settings", token=login(call_api, admin_user))
    assert body["stripe_webhook_url"] == "http://localhost:8000/api/affiliate/stripe"
    assert body["stripe_secret"]["fingerprint"] == STRIPE_SECRET[:12]
    assert STRIPE_SECRET not in json.dumps(body)


def _subscription(ref=None, session_id="cs_sub_1", sub_id="sub_1", invoice_id="in_sub_1",
                  total=24600, tax=4600, paid="paid", created=None):
    event = _session(ref=ref, session_id=session_id, total=total, tax=tax, paid=paid)
    event["data"]["object"].update(
        mode="subscription",
        payment_intent=None,
        invoice=invoice_id,
        subscription=sub_id,
    )
    if created is not None:
        event["data"]["object"]["created"] = created
    return event


def _subscriptions():
    with get_conn() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT * FROM affiliate_subscriptions ORDER BY id").fetchall()]


def _invoice_pre_basil(sub_id="sub_1", invoice_id="in_ren_1", amount_paid=24600, total=24600,
                       tax_amounts=None, tax=None, total_excluding_tax=None,
                       billing_reason="subscription_cycle", currency="pln",
                       payment_intent="pi_ren_1", charge="ch_ren_1",
                       paid_at=None, created=None):
    now = int(time.time())
    obj = {
        "id": invoice_id,
        "object": "invoice",
        "billing_reason": billing_reason,
        "subscription": sub_id,
        "amount_paid": amount_paid,
        "total": total,
        "currency": currency,
        "payment_intent": payment_intent,
        "charge": charge,
        "created": now - 60 if created is None else created,
        "status_transitions": {"paid_at": now - 30 if paid_at is None else paid_at},
        "customer": "cus_pre_basil_1",
        "customer_email": "prebasil@example.test",
        "customer_name": "Pre Basil Buyer",
    }
    if total_excluding_tax is not None:
        obj["total_excluding_tax"] = total_excluding_tax
    if tax_amounts is not None:
        obj["total_tax_amounts"] = tax_amounts
    elif tax is not None:
        obj["tax"] = tax
    elif total_excluding_tax is None:
        obj["total_tax_amounts"] = [{"amount": 4600}]
    return {"id": f"evt_{invoice_id}", "type": "invoice.paid", "data": {"object": obj}}


def _invoice_basil(sub_id="sub_1", invoice_id="in_basil_1", amount_paid=24600, total=24600,
                   total_excluding_tax=20000, total_taxes=None,
                   billing_reason="subscription_cycle", currency="pln",
                   payments=None, paid_at=None, created=None):
    now = int(time.time())
    obj = {
        "id": invoice_id,
        "object": "invoice",
        "billing_reason": billing_reason,
        "parent": {
            "type": "subscription_details",
            "subscription_details": {"subscription": sub_id},
        },
        "amount_paid": amount_paid,
        "total": total,
        "total_excluding_tax": total_excluding_tax,
        "total_taxes": [{"amount": 4600}] if total_taxes is None else total_taxes,
        "currency": currency,
        "created": now - 120 if created is None else created,
        "status_transitions": {"paid_at": now - 30 if paid_at is None else paid_at},
        "customer": "cus_basil_1",
        "customer_email": "basil@example.test",
        "customer_name": "Basil Buyer",
    }
    if payments is not None:
        obj["payments"] = {"object": "list", "data": payments}
    return {"id": f"evt_{invoice_id}", "type": "invoice.paid", "data": {"object": obj}}


def _invoice_refund(refunded=24600):
    event = _refund(session_id="invoice_charge", refunded=refunded)
    event["data"]["object"]["invoice"] = "in_sub_1"
    return event


def test_a_subscription_refund_is_matched_through_its_invoice(stripe, partner_user):
    _send(_subscription(ref=link_for(partner_user)["code"]))
    [row] = conversions()
    assert row["payment_ref"] == "in_sub_1"
    assert _send(_invoice_refund()).get_json()["status"] == "refunded"


def test_a_subscription_refund_before_its_session_is_kept(stripe, partner_user):
    _send(_invoice_refund(refunded=12300))
    response = _send(_subscription(ref=link_for(partner_user)["code"]))
    assert response.get_json()["status"] == "pending"
    assert conversions()[0]["refunded_amount"] == 100


def test_a_subscription_order_is_never_approved_automatically(stripe, partner_user):
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    _send(_subscription(ref=link_for(partner_user)["code"]))
    [row] = conversions()
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET occurred_at = now() - interval '20 days', "
                     "received_at = now() - interval '20 days'")
    assert affiliate.auto_approve() == 0
    assert conversions()[0]["status"] == "pending"


def test_first_subscription_payment_counts_once_in_either_delivery_order(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]

    # Checkout arrives first, then invoice.paid(subscription_create).
    r1 = _send(_subscription(ref=code, session_id="cs_ord_1", sub_id="sub_ord_1",
                             invoice_id="in_ord_1"))
    assert r1.status_code == 200
    assert r1.get_json()["status"] == "pending"
    r2 = _send(_invoice_basil(sub_id="sub_ord_1", invoice_id="in_ord_1",
                              billing_reason="subscription_create"))
    assert r2.status_code == 200
    assert r2.get_json() == {"status": "ignored"}

    # invoice.paid(subscription_create) arrives first, then Checkout.
    r3 = _send(_invoice_pre_basil(sub_id="sub_ord_2", invoice_id="in_ord_2",
                                  billing_reason="subscription_create"))
    assert r3.status_code == 200
    assert r3.get_json() == {"status": "ignored"}
    r4 = _send(_subscription(ref=code, session_id="cs_ord_2", sub_id="sub_ord_2",
                             invoice_id="in_ord_2"))
    assert r4.status_code == 200
    assert r4.get_json()["status"] == "pending"

    subs = _subscriptions()
    assert [s["subscription_id"] for s in subs] == ["sub_ord_1", "sub_ord_2"]
    rows = conversions()
    assert len(rows) == 2
    assert [(r["order_id"], r["payment_ref"], r["is_renewal"]) for r in rows] == [
        ("cs_ord_1", "in_ord_1", False),
        ("cs_ord_2", "in_ord_2", False),
    ]
    assert rows[0]["subscription_id"] == subs[0]["id"]
    assert rows[1]["subscription_id"] == subs[1]["id"]


def test_invoice_id_matching_existing_checkout_payment_ref_is_not_duplicated(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    first = _send(_subscription(ref=code, session_id="cs_dedupe", sub_id="sub_dedupe",
                                invoice_id="in_dedupe_1"))
    assert first.status_code == 200
    first_id = first.get_json()["conversion_id"]

    # Even if an invoice arrives with billing_reason=subscription_cycle and the
    # same invoice id already stored as payment_ref, no duplicate row is created.
    dup = _send(_invoice_basil(sub_id="sub_dedupe", invoice_id="in_dedupe_1",
                               billing_reason="subscription_cycle"))
    assert dup.status_code == 200
    assert dup.get_json()["conversion_id"] == first_id
    assert len(conversions()) == 1


def test_pre_basil_invoice_paid_renewals_exclude_tax_and_handle_partial_payments(
        stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_pre_1", sub_id="sub_pre_1",
                        invoice_id="in_pre_0"))

    # Full payment with total_tax_amounts.
    r1 = _send(_invoice_pre_basil(sub_id="sub_pre_1", invoice_id="in_pre_1",
                                  amount_paid=24600, total=24600,
                                  tax_amounts=[{"amount": 4600}]))
    assert r1.status_code == 200
    assert r1.get_json()["status"] == "pending"

    # Partial payment proportional net: 12300 / 24600 of 200.00 = 100.00.
    r2 = _send(_invoice_pre_basil(sub_id="sub_pre_1", invoice_id="in_pre_2",
                                  amount_paid=12300, total=24600,
                                  tax_amounts=[{"amount": 4600}],
                                  payment_intent="pi_pre_2", charge="ch_pre_2"))
    assert r2.status_code == 200

    # Legacy scalar tax field fallback without total_tax_amounts.
    r3 = _send(_invoice_pre_basil(sub_id="sub_pre_1", invoice_id="in_pre_3",
                                  amount_paid=12300, total=12300, tax=2300,
                                  payment_intent="pi_pre_3", charge="ch_pre_3"))
    assert r3.status_code == 200

    rows = conversions()
    assert len(rows) == 4
    renewals = rows[1:]
    assert [(r["order_id"], float(r["amount"]), r["is_renewal"], r["partner_id"])
            for r in renewals] == [
        ("in_pre_1", 200.0, True, partner_user["id"]),
        ("in_pre_2", 100.0, True, partner_user["id"]),
        ("in_pre_3", 100.0, True, partner_user["id"]),
    ]


def test_basil_invoice_paid_renewals_parse_parent_taxes_partial_and_paid_at(
        stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_basil_0", sub_id="sub_basil_1",
                        invoice_id="in_basil_0"))

    paid_ts = int(time.time()) - 3600
    created_ts = paid_ts - 7200
    # Full payment with total_excluding_tax.
    r1 = _send(_invoice_basil(sub_id="sub_basil_1", invoice_id="in_basil_1",
                              amount_paid=24600, total=24600, total_excluding_tax=20000,
                              paid_at=paid_ts, created=created_ts))
    assert r1.status_code == 200

    # Partial payment proportional net with total_excluding_tax.
    r2 = _send(_invoice_basil(sub_id="sub_basil_1", invoice_id="in_basil_2",
                              amount_paid=12300, total=24600, total_excluding_tax=20000))
    assert r2.status_code == 200

    # Fallback to total_taxes when total_excluding_tax is null.
    r3 = _send(_invoice_basil(sub_id="sub_basil_1", invoice_id="in_basil_3",
                              amount_paid=24600, total=24600, total_excluding_tax=None,
                              total_taxes=[{"amount": 4600}]))
    assert r3.status_code == 200

    rows = conversions()
    renewals = rows[1:]
    assert [(r["order_id"], float(r["amount"]), r["payment_ref"], r["is_renewal"])
            for r in renewals] == [
        ("in_basil_1", 200.0, "in_basil_1", True),
        ("in_basil_2", 100.0, "in_basil_2", True),
        ("in_basil_3", 200.0, "in_basil_3", True),
    ]
    assert int(renewals[0]["occurred_at"].timestamp()) == paid_ts


def test_free_trial_checkout_and_first_paid_cycle_work_even_when_recurring_zero(
        stripe, partner_user):
    # recurring_months defaults to 0.
    code = link_for(partner_user)["code"]

    # Unattributed free trial is ignored and stores nothing.
    unattrib = _send(_subscription(ref=None, session_id="cs_trial_none",
                                   sub_id="sub_trial_none", invoice_id="in_trial_none",
                                   total=0, tax=0, paid="no_payment_required"))
    assert unattrib.status_code == 200
    assert unattrib.get_json() == {"status": "ignored"}
    assert _subscriptions() == []
    assert conversions() == []

    # Attributed free trial stores subscription only, zero conversions.
    trial = _send(_subscription(ref=code, session_id="cs_trial_1",
                                sub_id="sub_trial_1", invoice_id="in_trial_0",
                                total=0, tax=0, paid="no_payment_required"))
    assert trial.status_code == 200
    assert trial.get_json() == {"status": "subscription_recorded"}
    assert len(_subscriptions()) == 1
    assert conversions() == []

    # First paid cycle after free trial counts with is_renewal=False even when recurring_months=0.
    first_paid = _send(_invoice_basil(sub_id="sub_trial_1", invoice_id="in_trial_paid_1"))
    assert first_paid.status_code == 200
    assert first_paid.get_json()["status"] == "pending"
    [conv1] = conversions()
    assert (conv1["order_id"], conv1["is_renewal"], conv1["partner_id"]) == (
        "in_trial_paid_1", False, partner_user["id"])

    # Second paid cycle is a renewal, ignored while recurring_months == 0.
    second_ignored = _send(_invoice_basil(sub_id="sub_trial_1", invoice_id="in_trial_paid_2"))
    assert second_ignored.status_code == 200
    assert second_ignored.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1

    # Enabling recurring_months=12 records the subsequent renewal with is_renewal=True.
    set_affiliate_settings(recurring_months="12")
    third_paid = _send(_invoice_basil(sub_id="sub_trial_1", invoice_id="in_trial_paid_3"))
    assert third_paid.status_code == 200
    assert third_paid.get_json()["status"] == "pending"
    rows = conversions()
    assert len(rows) == 2
    assert (rows[1]["order_id"], rows[1]["is_renewal"]) == ("in_trial_paid_3", True)


def test_renewal_window_boundary_idempotent_retry_billing_reason_and_inactive_partner(
        stripe, partner_user, caplog):
    from datetime import datetime, timedelta, timezone

    set_affiliate_settings(recurring_months="1")
    code = link_for(partner_user)["code"]

    # Pick an anchor so the 1-month + 3-day grace deadline (+ 10s) is in the past.
    now = datetime.now(timezone.utc).replace(microsecond=0)
    anchor = now - timedelta(days=45)
    while affiliate._add_months(anchor, 1) + timedelta(days=3, seconds=10) >= now:
        anchor -= timedelta(days=1)
    deadline = affiliate._add_months(anchor, 1) + timedelta(days=3)

    _send(_subscription(ref=code, session_id="cs_win_1", sub_id="sub_win_1",
                        invoice_id="in_win_0", created=int(anchor.timestamp())))

    # Non-cycle billing reasons and zero-amount invoices are ignored.
    assert _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_upd",
                                billing_reason="subscription_update")).get_json() == {
        "status": "ignored"}
    assert _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_zero",
                                amount_paid=0, total=0,
                                total_excluding_tax=0)).get_json() == {"status": "ignored"}

    # Foreign currency: unknown sub is ignored; known sub logs unsupported_currency.
    assert _send(_invoice_basil(sub_id="sub_unknown", invoice_id="in_eur_unknown",
                                currency="eur")).get_json() == {"status": "ignored"}
    eur_known = _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_eur_known",
                                     currency="eur"))
    assert eur_known.get_json() == {"status": "unsupported_currency"}
    assert "affiliate_stripe_unsupported_currency" in caplog.text

    # Exact calendar-month plus 3-day grace boundary is accepted.
    at_boundary = _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_ok",
                                       paid_at=int(deadline.timestamp()),
                                       created=int(deadline.timestamp())))
    assert at_boundary.status_code == 200
    assert at_boundary.get_json()["status"] == "pending"
    ok_id = at_boundary.get_json()["conversion_id"]

    # 1 second past the grace boundary is ignored and not stored.
    past_boundary = _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_late",
                                         paid_at=int((deadline + timedelta(seconds=1)).timestamp()),
                                         created=int((deadline + timedelta(seconds=1)).timestamp())))
    assert past_boundary.status_code == 200
    assert past_boundary.get_json() == {"status": "ignored"}

    # Retry of already-recorded renewal stays idempotent even after recurring_months=0.
    set_affiliate_settings(recurring_months="0")
    retry = _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_ok",
                                 paid_at=int(deadline.timestamp()),
                                 created=int(deadline.timestamp())))
    assert retry.status_code == 200
    assert retry.get_json()["conversion_id"] == ok_id

    # Deactivating the partner stops future renewals even when recurring_months is re-enabled.
    set_affiliate_settings(recurring_months="12")
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    after_deact = _send(_invoice_basil(sub_id="sub_win_1", invoice_id="in_win_inactive"))
    assert after_deact.status_code == 200
    assert after_deact.get_json() == {"status": "ignored"}
    assert len(conversions()) == 2


def test_stripe_renewal_grace_window_created_timestamp_and_twelve_month_plans(
        stripe, partner_user):
    from datetime import datetime, timedelta, timezone

    set_affiliate_settings(recurring_months="1")
    code = link_for(partner_user)["code"]
    now = datetime.now(timezone.utc).replace(microsecond=0)
    anchor = now - timedelta(days=50)
    anniversary = affiliate._add_months(anchor, 1)

    _send(_subscription(ref=code, session_id="cs_gr_0", sub_id="sub_gr_1",
                        invoice_id="in_gr_0", created=int(anchor.timestamp())))

    # Invoice finalized 1 hour past the calendar anniversary is accepted inside the 3-day grace window.
    one_hour = anniversary + timedelta(hours=1)
    r_hour = _send(_invoice_basil(
        sub_id="sub_gr_1", invoice_id="in_gr_hour",
        created=int(one_hour.timestamp()), paid_at=int(one_hour.timestamp()),
    ))
    assert r_hour.status_code == 200
    assert r_hour.get_json()["status"] == "pending"

    # Smart Retries delaying paid_at by 7 days still qualify because created is on time;
    # occurred_at continues to record paid_at.
    retry_paid = anniversary + timedelta(days=7)
    r_retry = _send(_invoice_basil(
        sub_id="sub_gr_1", invoice_id="in_gr_retry",
        created=int(anniversary.timestamp()), paid_at=int(retry_paid.timestamp()),
    ))
    assert r_retry.status_code == 200
    assert r_retry.get_json()["status"] == "pending"

    # Created 1 second past the 3-day grace window is ignored.
    too_late = anniversary + timedelta(days=3, seconds=1)
    r_late = _send(_invoice_basil(
        sub_id="sub_gr_1", invoice_id="in_gr_late",
        created=int(too_late.timestamp()), paid_at=int(too_late.timestamp()),
    ))
    assert r_late.status_code == 200
    assert r_late.get_json() == {"status": "ignored"}

    gr_rows = {r["order_id"]: r for r in conversions() if r["order_id"].startswith("in_gr_")}
    assert set(gr_rows) == {"in_gr_hour", "in_gr_retry"}
    assert gr_rows["in_gr_hour"]["is_renewal"] is True
    assert gr_rows["in_gr_retry"]["is_renewal"] is True
    assert gr_rows["in_gr_retry"]["occurred_at"] == retry_paid
    assert affiliate.RENEWAL_WINDOW_GRACE_DAYS == 3

    # Monthly N=12: 12 monthly renewals (including 12th at +12m + 1h) accepted, 13th ignored.
    set_affiliate_settings(recurring_months="12")
    start = affiliate._add_months(now - timedelta(days=2), -12)
    _send(_subscription(ref=code, session_id="cs_sm12_0", sub_id="sub_sm12",
                        invoice_id="in_sm12_0"))
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (start, "sub_sm12"),
        )
    for month_num in range(1, 13):
        ts = affiliate._add_months(start, month_num)
        if month_num == 12:
            ts += timedelta(hours=1)
        res = _send(_invoice_basil(
            sub_id="sub_sm12", invoice_id=f"in_sm12_{month_num}",
            created=int(ts.timestamp()), paid_at=int(ts.timestamp()),
        ))
        assert res.status_code == 200
        assert res.get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (affiliate._add_months(start, -1), "sub_sm12"),
        )
    ts_13 = now - timedelta(minutes=1)
    r13 = _send(_invoice_basil(
        sub_id="sub_sm12", invoice_id="in_sm12_13",
        created=int(ts_13.timestamp()), paid_at=int(ts_13.timestamp()),
    ))
    assert r13.status_code == 200
    assert r13.get_json() == {"status": "ignored"}

    sm12_rows = [r for r in conversions() if r["order_id"].startswith(("cs_sm12_", "in_sm12_"))]
    assert len(sm12_rows) == 13
    assert sm12_rows[0]["is_renewal"] is False
    assert all(r["is_renewal"] is True for r in sm12_rows[1:])

    # Annual N=12: 1st annual renewal (+12m + 1h) accepted, 2nd (+24m) ignored.
    _send(_subscription(ref=code, session_id="cs_sy12_0", sub_id="sub_sy12",
                        invoice_id="in_sy12_0"))
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (start, "sub_sy12"),
        )
    ts_y1 = affiliate._add_months(start, 12) + timedelta(hours=1)
    ry1 = _send(_invoice_basil(
        sub_id="sub_sy12", invoice_id="in_sy12_1",
        created=int(ts_y1.timestamp()), paid_at=int(ts_y1.timestamp()),
    ))
    assert ry1.status_code == 200
    assert ry1.get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (affiliate._add_months(now - timedelta(days=2), -24), "sub_sy12"),
        )
    ts_y2 = now - timedelta(minutes=1)
    ry2 = _send(_invoice_basil(
        sub_id="sub_sy12", invoice_id="in_sy12_2",
        created=int(ts_y2.timestamp()), paid_at=int(ts_y2.timestamp()),
    ))
    assert ry2.status_code == 200
    assert ry2.get_json() == {"status": "ignored"}

    sy12_rows = [r for r in conversions() if r["order_id"].startswith(("cs_sy12_", "in_sy12_"))]
    assert [(r["order_id"], r["is_renewal"]) for r in sy12_rows] == [
        ("cs_sy12_0", False), ("in_sy12_1", True),
    ]


def test_renewal_refunds_match_pi_charge_invoice_early_and_never_auto_approve(
        stripe, partner_user):
    set_affiliate_settings(recurring_months="12", auto_approve="1", auto_approve_days="14")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_ref_0", sub_id="sub_ref_1",
                        invoice_id="in_ref_0"))

    # 1. Pre-basil renewal with pi_ref_1: never auto-approved, refunded via pi_.
    _send(_invoice_pre_basil(sub_id="sub_ref_1", invoice_id="in_ref_1",
                             payment_intent="pi_ref_1", charge="ch_ref_1"))
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET occurred_at = now() - interval '20 days', "
                     "received_at = now() - interval '20 days'")
    assert affiliate.auto_approve() == 0

    pi_refund = {"id": "evt_r1", "type": "charge.refunded", "data": {"object": {
        "id": "ch_ref_1", "object": "charge", "payment_intent": "pi_ref_1",
        "amount": 24600, "amount_refunded": 24600, "currency": "pln"}}}
    assert _send(pi_refund).get_json()["status"] == "refunded"

    # 2. Basil expanded-payment renewal with charge only (no pi): never auto-approved, refunded via ch_.
    _send(_invoice_basil(
        sub_id="sub_ref_1", invoice_id="in_ref_2",
        payments=[{"payment": {"type": "charge", "charge": "ch_ref_2"}}],
    ))
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET occurred_at = now() - interval '20 days', "
                     "received_at = now() - interval '20 days'")
    assert affiliate.auto_approve() == 0

    ch_refund = {"id": "evt_r2", "type": "charge.refunded", "data": {"object": {
        "id": "ch_ref_2", "object": "charge", "payment_intent": None,
        "amount": 24600, "amount_refunded": 24600, "currency": "pln"}}}
    assert _send(ch_refund).get_json()["status"] == "refunded"

    # 3. Unexpanded basil renewal matched when charge.refunded carries invoice id.
    _send(_invoice_basil(sub_id="sub_ref_1", invoice_id="in_ref_3"))
    in_refund = {"id": "evt_r3", "type": "charge.refunded", "data": {"object": {
        "id": "ch_ref_3", "object": "charge", "payment_intent": None, "invoice": "in_ref_3",
        "amount": 24600, "amount_refunded": 24600, "currency": "pln"}}}
    assert _send(in_refund).get_json()["status"] == "refunded"

    # 4. Early refund before invoice.paid (expanded payment_intent).
    early_pi_refund = {"id": "evt_r4", "type": "charge.refunded", "data": {"object": {
        "id": "ch_early_1", "object": "charge", "payment_intent": "pi_early_1",
        "amount": 24600, "amount_refunded": 24600, "currency": "pln"}}}
    assert _send(early_pi_refund).get_json() == {"status": "ignored"}
    early_inv = _send(_invoice_basil(
        sub_id="sub_ref_1", invoice_id="in_early_1",
        payments=[{"payment": {"type": "payment_intent", "payment_intent": "pi_early_1"}}],
    ))
    assert early_inv.get_json()["status"] == "refunded"
    assert _held() == []

    # 5. Early refund before invoice.paid (charge-only, no pi or invoice).
    early_ch_refund = {"id": "evt_r5", "type": "charge.refunded", "data": {"object": {
        "id": "ch_early_2", "object": "charge", "payment_intent": None,
        "amount": 24600, "amount_refunded": 24600, "currency": "pln"}}}
    assert _send(early_ch_refund).get_json() == {"status": "ignored"}
    early_ch_inv = _send(_invoice_basil(
        sub_id="sub_ref_1", invoice_id="in_early_2",
        payments=[{"payment": {"type": "charge", "charge": "ch_early_2"}}],
    ))
    assert early_ch_inv.get_json()["status"] == "refunded"
    assert _held() == []


def test_invoice_paid_negative_auth_disabled_malformed_and_no_pii(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_neg_0", sub_id="sub_neg_1",
                        invoice_id="in_neg_0"))

    # Wrong signature -> 401.
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_unauth"),
                 secret="whsec_other").status_code == 401

    # Malformed invoice id, boolean/negative amount_paid, tax exceeding paid -> 400.
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="bad id")).status_code == 400
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_bool",
                                amount_paid=True)).status_code == 400
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_minus",
                                amount_paid=-100)).status_code == 400
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_tax",
                                amount_paid=1000, total=1000, total_excluding_tax=None,
                                total_taxes=[{"amount": 2000}])).status_code == 400

    # Valid renewals store zero buyer PII in subscriptions or conversions.
    assert _send(_invoice_pre_basil(sub_id="sub_neg_1", invoice_id="in_neg_pre")).status_code == 200
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_basil")).status_code == 200
    dumped = " ".join(str(v) for row in (_subscriptions() + conversions()) for v in row.values())
    for forbidden in (
        "cus_pre_basil_1", "prebasil@example.test", "Pre Basil Buyer",
        "cus_basil_1", "basil@example.test", "Basil Buyer",
        "buyer@example.test", "Buyer Example",
    ):
        assert forbidden not in dumped

    # Disabled programme -> 404.
    set_affiliate_settings(enabled="0")
    assert _send(_invoice_basil(sub_id="sub_neg_1", invoice_id="in_neg_off")).status_code == 404


def test_unrelated_non_affiliate_invoice_is_ignored_before_validation(stripe):
    # Unrelated subscriptions must return 200 ignored even if invoice fields or
    # tax entries would fail validation on a tracked subscription.
    bad_id = _invoice_basil(sub_id="sub_other_1", invoice_id="bad id")
    assert _send(bad_id).status_code == 200
    assert _send(bad_id).get_json() == {"status": "ignored"}

    bad_tax = _invoice_basil(
        sub_id="sub_other_2", invoice_id="in_other_2",
        amount_paid=1000, total=1000, total_excluding_tax=None,
        total_taxes=[{"amount": -460}, {"amount": "unexpected"}],
    )
    res_tax = _send(bad_tax)
    assert res_tax.status_code == 200
    assert res_tax.get_json() == {"status": "ignored"}

    missing_paid = _invoice_basil(sub_id="sub_other_3", invoice_id="in_other_3")
    missing_paid["data"]["object"].pop("amount_paid")
    res_missing = _send(missing_paid)
    assert res_missing.status_code == 200
    assert res_missing.get_json() == {"status": "ignored"}
    assert conversions() == []


def test_renewal_invoice_allows_negative_proration_tax_entries(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_pror_0", sub_id="sub_pror_1",
                        invoice_id="in_pror_0"))

    # Positive charge + negative proration tax credit -> net tax 690, net amount 100.00.
    r1 = _send(_invoice_basil(
        sub_id="sub_pror_1", invoice_id="in_pror_1",
        amount_paid=10690, total=10690, total_excluding_tax=None,
        total_taxes=[{"amount": 1150}, {"amount": -460}],
    ))
    assert r1.status_code == 200
    assert r1.get_json()["status"] == "pending"

    # Negative net tax across proration credits clamps tax to zero so net never exceeds paid.
    r2 = _send(_invoice_pre_basil(
        sub_id="sub_pror_1", invoice_id="in_pror_2",
        amount_paid=10000, total=10000,
        tax_amounts=[{"amount": 200}, {"amount": -500}],
        payment_intent="pi_pror_2", charge="ch_pror_2",
    ))
    assert r2.status_code == 200
    assert r2.get_json()["status"] == "pending"

    # Boolean tax entry is still rejected as invalid.
    r_bad = _send(_invoice_basil(
        sub_id="sub_pror_1", invoice_id="in_pror_bool",
        amount_paid=10000, total=10000, total_excluding_tax=None,
        total_taxes=[{"amount": True}],
    ))
    assert r_bad.status_code == 400

    renewals = conversions()[1:]
    assert [(r["order_id"], float(r["amount"])) for r in renewals] == [
        ("in_pror_1", 100.0),
        ("in_pror_2", 100.0),
    ]


def test_stripe_event_with_colliding_payment_ref_is_idempotent(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_col_0", sub_id="sub_col_1",
                        invoice_id="in_col_0"))

    first = _send(_invoice_pre_basil(
        sub_id="sub_col_1", invoice_id="in_col_1",
        payment_intent="pi_col_shared", charge="ch_col_1",
    ))
    assert first.status_code == 200
    first_id = first.get_json()["conversion_id"]

    # Another Stripe event with a different order_id carrying the same payment_ref
    # must return idempotent 200 instead of raising a unique constraint 500.
    colliding = _send(_invoice_basil(
        sub_id="sub_col_1", invoice_id="in_col_2",
        payments=[{"status": "paid", "payment": {
            "type": "payment_intent", "payment_intent": "pi_col_shared",
        }}],
    ))
    assert colliding.status_code == 200
    assert colliding.get_json()["conversion_id"] == first_id
    assert len(conversions()) == 2


def test_invoice_payment_refs_skip_non_paid_attempts(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    _send(_subscription(ref=code, session_id="cs_att_0", sub_id="sub_att_1",
                        invoice_id="in_att_0"))

    res = _send(_invoice_basil(
        sub_id="sub_att_1", invoice_id="in_att_1",
        payments=[
            {"status": "open", "payment": {
                "type": "payment_intent", "payment_intent": "pi_att_open",
            }},
            {"status": "canceled", "payment": {
                "type": "payment_intent", "payment_intent": "pi_att_canceled",
            }},
            {"status": "paid", "payment": {
                "type": "payment_intent", "payment_intent": "pi_att_paid",
            }},
        ],
    ))
    assert res.status_code == 200
    renewal = conversions()[1]
    assert renewal["payment_ref"] == "pi_att_paid"

    # Refunding the failed attempt does not match; refunding the paid intent does.
    failed_refund = {"id": "evt_att_r1", "type": "charge.refunded", "data": {"object": {
        "id": "ch_att_open", "object": "charge", "payment_intent": "pi_att_open",
        "amount": 24600, "amount_refunded": 24600, "currency": "pln",
    }}}
    assert _send(failed_refund).get_json() == {"status": "ignored"}

    paid_refund = {"id": "evt_att_r2", "type": "charge.refunded", "data": {"object": {
        "id": "ch_att_paid", "object": "charge", "payment_intent": "pi_att_paid",
        "amount": 24600, "amount_refunded": 24600, "currency": "pln",
    }}}
    assert _send(paid_refund).get_json()["status"] == "refunded"


@pytest.mark.parametrize("cancel_mode", [
    "refunded", "rejected", "reversed", "refund_after_approval",
])
def test_cancelled_initial_checkout_stops_stripe_renewals(
        stripe, admin_user, partner_user, cancel_mode):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]
    sub_id = f"sub_st_can_{cancel_mode}"
    inv0 = f"in_st_can0_{cancel_mode}"

    first = _send(_subscription(
        ref=code, session_id=f"cs_st_can_{cancel_mode}",
        sub_id=sub_id, invoice_id=inv0,
    ))
    assert first.status_code == 200
    first_id = first.get_json()["conversion_id"]

    full_refund = {"id": f"evt_ref_{cancel_mode}", "type": "charge.refunded", "data": {"object": {
        "id": f"ch_can_{cancel_mode}", "object": "charge",
        "payment_intent": f"pi_can_{cancel_mode}", "invoice": inv0,
        "amount": 24600, "amount_refunded": 24600, "currency": "pln",
    }}}
    if cancel_mode == "refunded":
        assert _send(full_refund).get_json()["status"] == "refunded"
    elif cancel_mode == "rejected":
        affiliate.reject(admin_user, [first_id])
    elif cancel_mode == "reversed":
        affiliate.approve(admin_user, [first_id])
        assert _send(full_refund).get_json()["status"] == "refund_after_approval"
        affiliate.reverse(admin_user, first_id)
    elif cancel_mode == "refund_after_approval":
        affiliate.approve(admin_user, [first_id])
        assert _send(full_refund).get_json()["status"] == "refund_after_approval"

    renewal = _send(_invoice_basil(sub_id=sub_id, invoice_id=f"in_st_ren_{cancel_mode}"))
    assert renewal.status_code == 200
    assert renewal.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_stripe_partial_initial_refund_allows_renewals_and_trial_first_paid_cancel_stops_them(
        stripe, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    code = link_for(partner_user)["code"]

    # Partial refund on initial Checkout payment does not stop renewals.
    first = _send(_subscription(
        ref=code, session_id="cs_st_part", sub_id="sub_st_part", invoice_id="in_st_part0",
    ))
    assert first.status_code == 200
    first_id = first.get_json()["conversion_id"]
    partial_refund = {"id": "evt_part_1", "type": "charge.refunded", "data": {"object": {
        "id": "ch_st_part", "object": "charge",
        "payment_intent": "pi_st_part", "invoice": "in_st_part0",
        "amount": 24600, "amount_refunded": 12300, "currency": "pln",
    }}}
    assert _send(partial_refund).get_json()["status"] == "pending"

    r1 = _send(_invoice_basil(sub_id="sub_st_part", invoice_id="in_st_part_ren1"))
    assert r1.status_code == 200
    assert r1.get_json()["status"] == "pending"

    # Partial refund_after_approval also allows renewals.
    first_b = _send(_subscription(
        ref=code, session_id="cs_st_part_b", sub_id="sub_st_part_b", invoice_id="in_st_part_b0",
    ))
    first_b_id = first_b.get_json()["conversion_id"]
    affiliate.approve(admin_user, [first_b_id])
    partial_raa = {"id": "evt_part_b", "type": "charge.refunded", "data": {"object": {
        "id": "ch_st_part_b", "object": "charge",
        "payment_intent": "pi_st_part_b", "invoice": "in_st_part_b0",
        "amount": 24600, "amount_refunded": 12300, "currency": "pln",
    }}}
    assert _send(partial_raa).get_json()["status"] == "refund_after_approval"
    r2 = _send(_invoice_basil(sub_id="sub_st_part_b", invoice_id="in_st_part_b_ren1"))
    assert r2.status_code == 200
    assert r2.get_json()["status"] == "pending"

    # Free trial: first paid subscription_cycle succeeds (is_renewal=False); rejecting it stops the next.
    trial = _send(_subscription(
        ref=code, session_id="cs_st_ft_can", sub_id="sub_st_ft_can",
        invoice_id="in_st_ft_0", total=0, tax=0, paid="no_payment_required",
    ))
    assert trial.get_json() == {"status": "subscription_recorded"}
    first_paid = _send(_invoice_basil(sub_id="sub_st_ft_can", invoice_id="in_st_ft_1"))
    assert first_paid.status_code == 200
    first_paid_id = first_paid.get_json()["conversion_id"]
    by_id = {r["id"]: r for r in conversions()}
    assert by_id[first_paid_id]["is_renewal"] is False

    affiliate.reject(admin_user, [first_paid_id])
    next_cycle = _send(_invoice_basil(sub_id="sub_st_ft_can", invoice_id="in_st_ft_2"))
    assert next_cycle.status_code == 200
    assert next_cycle.get_json() == {"status": "ignored"}
    assert all(r["order_id"] != "in_st_ft_2" for r in conversions())
    assert first_id != first_b_id


def test_assigning_unattributed_stripe_checkout_subscription_attributes_future_renewals(
        stripe, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)

    first = _send(_subscription(
        ref="unknownref1", session_id="cs_assign_st_1",
        sub_id="sub_assign_st", invoice_id="in_assign_st_0",
    ))
    assert first.status_code == 200
    first_body = first.get_json()
    assert first_body["status"] == "unattributed"
    conv_id = first_body["conversion_id"]
    assert _subscriptions() == []
    initial_occurred_at = conversions()[0]["occurred_at"]

    assigned = affiliate.assign(admin_user, conv_id, partner_user["id"])
    assert assigned == {"id": conv_id, "status": "pending",
                        "partner_id": partner_user["id"], "flags": []}

    [sub] = _subscriptions()
    assert (sub["source"], sub["subscription_id"], sub["partner_id"], sub["link_id"]) == (
        "stripe", "sub_assign_st", partner_user["id"], link["id"])
    assert sub["started_at"] == initial_occurred_at

    [conv_after] = conversions()
    assert conv_after["subscription_id"] == sub["id"]
    assert conv_after["is_renewal"] is False

    renewal = _send(_invoice_basil(sub_id="sub_assign_st", invoice_id="in_assign_st_1"))
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "pending"

    rows = conversions()
    assert len(rows) == 2
    assert (rows[1]["order_id"], rows[1]["partner_id"], rows[1]["is_renewal"],
            rows[1]["subscription_id"]) == (
        "in_assign_st_1", partner_user["id"], True, sub["id"])


def _revoke_coupon(coupon):
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (coupon["id"],))


def test_the_discount_code_text_in_metadata_maps_when_there_is_no_promotion_code(
        stripe, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    response = _send(_session(metadata={"pt_coupon": "summer10"}))
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"], row["coupon_id"], row["coupon_ref"]) == (
        partner_user["id"], "code", coupon["id"], "summer10")


def test_a_promotion_code_wins_over_the_metadata_discount_code(
        stripe, partner_user, partner_user_bronze):
    mapped = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    coupon_for(partner_user_bronze, discount_code="WINTER10")
    _send(_session(discounts=_promoted(), metadata={"pt_coupon": "WINTER10"}))
    [row] = conversions()
    assert (row["partner_id"], row["coupon_id"]) == (partner_user["id"], mapped["id"])


def test_an_async_payment_with_a_promotion_code_is_pending_for_the_code_partner(
        stripe, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    assert _send(_session(discounts=_promoted(), paid="unpaid")).get_json() == {
        "status": "ignored"}
    response = _send(_session(discounts=_promoted(), event_type=(
        "checkout.session.async_payment_succeeded")))
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"]) == (partner_user["id"], "code")


def test_the_first_mapped_promotion_code_of_several_decides(
        stripe, partner_user, partner_user_bronze):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id="promo_first")
    coupon_for(partner_user_bronze, discount_code="WINTER10", promotion_id="promo_second")
    discounts = [
        {"coupon": None, "promotion_code": "promo_unknown"},
        {"coupon": None, "promotion_code": "promo_second"},
        {"coupon": None, "promotion_code": "promo_first"},
    ]
    _send(_session(discounts=discounts))
    [row] = conversions()
    assert row["partner_id"] == partner_user_bronze["id"]
    assert row["coupon_ref"] == "promo_second"


@pytest.mark.parametrize("discounts", [
    None,
    "promo_1MiM6KLkdIwHu7ixrIaX4wgn",
    {"promotion_code": PROMOTION},
    7,
    [None, "promo_x", {}, {"promotion_code": None}, {"promotion_code": 7}],
    [{"promotion_code": "promo bad"}, {"promotion_code": "promo_"}, {"promotion_code": ""},
     {"promotion_code": "promo_" + "a" * 123}, {"promotion_code": ["promo_x"]},
     {"promotion_code": {"id": 5}}, {"coupon": PROMOTION}],
])
def test_malformed_discounts_never_raise_and_store_nothing(stripe, partner_user, discounts):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    event = _session()
    event["data"]["object"]["discounts"] = discounts
    response = _send(event)
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"], row["coupon_id"], row["coupon_ref"]) == (
        None, None, None, None)


def test_only_the_first_ten_discounts_are_read(stripe, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id="promo_late")
    discounts = [{"promotion_code": f"promo_n{index}"} for index in range(10)]
    discounts.append({"promotion_code": "promo_late"})
    _send(_session(discounts=discounts))
    [row] = conversions()
    assert row["partner_id"] is None


def test_an_expanded_promotion_code_object_maps_by_its_id(stripe, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    discounts = [{"coupon": {"id": "co_1"}, "promotion_code": {"id": PROMOTION, "code": "X"}}]
    _send(_session(discounts=discounts))
    [row] = conversions()
    assert (row["partner_id"], row["coupon_id"], row["coupon_ref"]) == (
        partner_user["id"], coupon["id"], PROMOTION)


def test_the_stripe_coupon_behind_a_promotion_code_is_not_used_for_attribution(
        stripe, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    discounts = [{"coupon": {"id": PROMOTION}, "promotion_code": None}]
    _send(_session(discounts=discounts))
    [row] = conversions()
    assert row["partner_id"] is None


def test_a_revoked_promotion_code_leaves_the_order_unattributed_and_keeps_the_id(
        stripe, partner_user):
    _revoke_coupon(coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION))
    response = _send(_session(discounts=_promoted()))
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"], row["coupon_id"], row["coupon_ref"]) == (
        None, None, None, PROMOTION)


def test_a_promotion_code_of_an_inactive_partner_leaves_the_order_unattributed(
        stripe, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    assert _send(_session(discounts=_promoted())).get_json()["status"] == "unattributed"
    [row] = conversions()
    assert (row["partner_id"], row["coupon_ref"]) == (None, PROMOTION)


def test_a_revoked_promotion_code_lets_a_live_link_decide(
        stripe, partner_user, partner_user_bronze):
    _revoke_coupon(coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION))
    link = link_for(partner_user_bronze)
    response = _send(_session(ref=link["code"], discounts=_promoted()))
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"], row["link_id"], row["coupon_ref"]) == (
        partner_user_bronze["id"], "link", link["id"], PROMOTION)


def test_a_promotion_code_beats_another_partners_link(
        stripe, partner_user, partner_user_bronze):
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    link = link_for(partner_user_bronze)
    _send(_session(ref=link["code"], discounts=_promoted()))
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert (row["attribution"], row["coupon_id"]) == ("code", coupon["id"])
    assert row["link_id"] is None
    assert row["link_partner_id"] == partner_user_bronze["id"]


def test_a_subscription_started_with_a_promotion_code_renews_for_the_same_partner(
        stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    event = _subscription(session_id="cs_sub_code", sub_id="sub_code", invoice_id="in_code_1")
    event["data"]["object"]["discounts"] = _promoted()
    assert _send(event).get_json()["status"] == "pending"
    [sub] = _subscriptions()
    assert (sub["partner_id"], sub["attribution"], sub["coupon_id"]) == (
        partner_user["id"], "code", coupon["id"])

    renewal = _send(_invoice_basil(sub_id="sub_code", invoice_id="in_code_2"))
    assert renewal.get_json()["status"] == "pending"
    first, second = conversions()
    assert first["is_renewal"] is False and second["is_renewal"] is True
    for row in (first, second):
        assert (row["partner_id"], row["attribution"], row["coupon_id"]) == (
            partner_user["id"], "code", coupon["id"])


def test_a_stripe_renewal_still_arrives_after_its_code_is_revoked(stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    event = _subscription(session_id="cs_sub_rev", sub_id="sub_rev", invoice_id="in_rev_1")
    event["data"]["object"]["discounts"] = _promoted()
    assert _send(event).get_json()["status"] == "pending"
    _revoke_coupon(coupon)
    renewal = _send(_invoice_basil(sub_id="sub_rev", invoice_id="in_rev_2"))
    assert renewal.get_json()["status"] == "pending"
    assert conversions()[-1]["partner_id"] == partner_user["id"]


def test_a_free_trial_started_with_a_promotion_code_marks_the_subscription(
        stripe, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon = coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    event = _subscription(session_id="cs_trial_code", sub_id="sub_trial_code",
                          invoice_id="in_trial_code", total=0, tax=0, paid="no_payment_required")
    event["data"]["object"]["discounts"] = _promoted()
    assert _send(event).get_json() == {"status": "subscription_recorded"}
    [sub] = _subscriptions()
    assert (sub["partner_id"], sub["attribution"], sub["coupon_id"]) == (
        partner_user["id"], "code", coupon["id"])


def test_a_checkout_order_is_timed_by_the_stripe_event_not_by_its_session(stripe, partner_user):
    # The session was opened a minute ago, before the click; the payment came
    # thirty seconds after the click.
    click = click_for(link_for(partner_user), partner_user, age_seconds=30)
    event = _session(ref=click)
    event["created"] = int(time.time())
    assert _send(event).get_json()["status"] == "pending"
    [row] = conversions()
    assert row["flags"] == []


def test_a_checkout_paid_seconds_after_the_click_is_flagged(stripe, partner_user):
    click = click_for(link_for(partner_user), partner_user, age_seconds=3)
    event = _session(ref=click)
    event["created"] = int(time.time())
    assert _send(event).get_json()["status"] == "pending"
    [row] = conversions()
    assert row["flags"] == ["fast_purchase"]


def test_a_checkout_without_an_event_time_falls_back_to_the_session_time(stripe, partner_user):
    # The session was created 60 s ago, 5 s after this click; the arrival time
    # would lie 65 s after it and give no fast purchase.
    click = click_for(link_for(partner_user), partner_user, age_seconds=65)
    assert _send(_session(ref=click)).get_json()["status"] == "pending"
    [row] = conversions()
    assert row["flags"] == ["fast_purchase"]


def _buyer(event, details=..., customer_email=...):
    """Set the e-mail fields of a Checkout event; leave a field out of the
    call to keep what the helper made."""
    obj = event["data"]["object"]
    if details is not ...:
        obj["customer_details"] = details
    if customer_email is not ...:
        obj["customer_email"] = customer_email
    return event


def _flags():
    return [row["flags"] for row in conversions()]


def test_a_checkout_with_the_partners_email_in_its_details_is_flagged(stripe, partner_user):
    event = _buyer(_session(ref=link_for(partner_user)["code"]),
                   details={"email": " Partner.Gold@Test.PL ", "name": "Buyer Example"})
    assert _send(event).get_json()["status"] == "pending"
    assert _flags() == [["self_referral"]]


def test_a_checkout_with_the_partners_email_in_customer_email_is_flagged(stripe, partner_user):
    event = _buyer(_session(ref=link_for(partner_user)["code"]),
                   details=None, customer_email="partner.gold@test.pl")
    assert _send(event).get_json()["status"] == "pending"
    assert _flags() == [["self_referral"]]


def test_a_checkout_through_a_discount_code_is_compared_as_well(stripe, partner_user):
    coupon_for(partner_user, discount_code="SUMMER10", promotion_id=PROMOTION)
    event = _buyer(_session(discounts=_promoted()), details={"email": "partner.gold@test.pl"})
    assert _send(event).get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["attribution"], row["flags"]) == ("code", ["self_referral"])


@pytest.mark.parametrize("details, customer_email", [
    ({"email": "other@test.pl"}, "other@test.pl"),
    ({"email": "partner.gold+shop@test.pl"}, None),
    (None, "partner.gold+shop@test.pl"),
    ({"email": 123}, None),
    ({"email": {"value": "partner.gold@test.pl"}}, None),
    ({"email": ["partner.gold@test.pl"]}, 456),
    ({"email": None}, None),
    ("partner.gold@test.pl", None),
    (None, None),
    ({}, ""),
])
def test_any_other_address_or_a_value_that_is_not_text_leaves_the_order_unflagged(
        stripe, partner_user, details, customer_email):
    event = _buyer(_session(ref=link_for(partner_user)["code"]),
                   details=details, customer_email=customer_email)
    assert _send(event).get_json()["status"] == "pending"
    assert _flags() == [[]]


def test_a_checkout_without_any_email_field_is_not_checked(stripe, partner_user):
    event = _session(ref=link_for(partner_user)["code"])
    del event["data"]["object"]["customer_details"]
    assert _send(event).get_json()["status"] == "pending"
    assert _flags() == [[]]


def test_the_switch_ends_the_stripe_check_too(stripe, partner_user):
    set_affiliate_settings(flag_self_referral="0")
    event = _buyer(_session(ref=link_for(partner_user)["code"]),
                   details={"email": "partner.gold@test.pl"})
    assert _send(event).get_json()["status"] == "pending"
    assert _flags() == [[]]


def _trial(partner_user, sub_id):
    set_affiliate_settings(recurring_months="12")
    trial = _send(_subscription(ref=link_for(partner_user)["code"],
                                session_id=f"cs_{sub_id}", sub_id=sub_id,
                                invoice_id=f"in_{sub_id}_0", total=0, tax=0,
                                paid="no_payment_required"))
    assert trial.get_json() == {"status": "subscription_recorded"}


@pytest.mark.parametrize("make", [_invoice_basil, _invoice_pre_basil])
def test_the_first_paid_invoice_after_a_trial_is_compared_by_its_customer_email(
        stripe, partner_user, make):
    _trial(partner_user, "sub_self")
    first = make(sub_id="sub_self", invoice_id="in_self_1")
    first["data"]["object"]["customer_email"] = "Partner.Gold@Test.PL"
    assert _send(first).get_json()["status"] == "pending"
    later = make(sub_id="sub_self", invoice_id="in_self_2")
    later["data"]["object"]["customer_email"] = "partner.gold@test.pl"
    if "payment_intent" in later["data"]["object"]:
        later["data"]["object"].update(payment_intent="pi_self_2", charge="ch_self_2")
    assert _send(later).get_json()["status"] == "pending"
    rows = {row["order_id"]: (row["is_renewal"], row["flags"]) for row in conversions()}
    assert rows == {"in_self_1": (False, ["self_referral"]), "in_self_2": (True, [])}


@pytest.mark.parametrize("make", [_invoice_basil, _invoice_pre_basil])
def test_the_first_paid_invoice_of_another_buyer_is_not_flagged(stripe, partner_user, make):
    _trial(partner_user, "sub_other")
    first = make(sub_id="sub_other", invoice_id="in_other_1")
    assert _send(first).get_json()["status"] == "pending"
    assert _flags() == [[]]


@pytest.mark.parametrize("value", [123, {"a": 1}, None, ""])
def test_a_customer_email_that_is_not_text_on_an_invoice_is_ignored(
        stripe, partner_user, value):
    _trial(partner_user, "sub_junk")
    first = _invoice_basil(sub_id="sub_junk", invoice_id="in_junk_1")
    first["data"]["object"]["customer_email"] = value
    assert _send(first).get_json()["status"] == "pending"
    assert _flags() == [[]]
