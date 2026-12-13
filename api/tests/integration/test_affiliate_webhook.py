"""The shop's signed webhook: who may report an order, and what is kept.

Requests go through the real Flask app, so the route, its place before the
cookie router and the JSON error shape are tested as a shop would meet them.
"""
import calendar
import hashlib
import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from api import affiliate
from api.db import get_conn, run_maintenance
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, conversions, coupon_for, enable, link_for, post_webhook,
    set_affiliate_settings,
)


@pytest.fixture
def secret(admin_user):
    return enable(admin_user)


def test_a_signed_order_with_a_partner_code_is_pending(secret, partner_user):
    link = link_for(partner_user)
    response = post_webhook(secret, {**ORDER, "ref": link["code"]})
    assert response.status_code == 200
    body = response.get_json()
    assert body["status"] == "pending"
    [row] = conversions()
    assert body["conversion_id"] == row["id"]
    assert row["partner_id"] == partner_user["id"]
    assert row["link_id"] == link["id"]
    assert row["amount"] == 1000
    assert row["currency"] == "PLN"
    assert row["source"] == "webhook"
    assert row["lead_id"] is None


def test_a_discount_code_without_a_click_gives_the_order_to_its_partner(secret, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    response = post_webhook(secret, {**ORDER, "coupon": "summer10"})
    assert response.status_code == 200
    body = response.get_json()
    assert body["status"] == "pending"
    [row] = conversions()
    assert body["conversion_id"] == row["id"]
    assert row["partner_id"] == partner_user["id"]
    assert row["attribution"] == "code"
    assert row["coupon_id"] == coupon["id"]
    assert row["coupon_ref"] == "summer10"
    assert row["link_id"] is None
    assert row["click_id"] is None
    assert row["link_partner_id"] is None


def test_a_link_order_is_marked_as_link(secret, partner_user):
    link = link_for(partner_user)
    assert post_webhook(secret, {**ORDER, "ref": link["code"]}).status_code == 200
    [row] = conversions()
    assert row["attribution"] == "link"
    assert row["link_id"] == link["id"]
    assert row["coupon_id"] is None
    assert row["coupon_ref"] is None


def test_only_the_order_facts_and_a_hash_of_the_body_are_kept(secret, partner_user):
    link = link_for(partner_user)
    # Relative to now: the webhook refuses orders older than a year.
    occurred = (datetime.now(timezone.utc) - timedelta(days=1)).replace(microsecond=0)
    payload = {**ORDER, "ref": link["code"],
               "occurred_at": occurred.isoformat().replace("+00:00", "Z")}
    raw = json.dumps(payload).encode()
    assert post_webhook(secret, None, raw=raw).status_code == 200
    [row] = conversions()
    assert row["body_sha256"] == affiliate._body_digest(raw)
    assert row["body_sha256"] != hashlib.sha256(raw).hexdigest()
    assert row["occurred_at"] == occurred
    stored = " ".join(str(value) for value in row.values())
    assert raw.decode() not in stored


def test_a_buyer_field_is_refused_and_nothing_is_stored(secret):
    response = post_webhook(secret, {**ORDER, "email": "buyer@example.test"})
    assert response.status_code == 400
    assert response.get_json()["code"] == "invalid_body"
    assert conversions() == []


def test_a_wrong_signature_is_refused(secret):
    response = post_webhook("ptw_not-the-secret", ORDER)
    assert response.status_code == 401
    assert response.get_json()["code"] == "bad_signature"
    assert conversions() == []


def test_a_missing_signature_is_refused(secret):
    assert post_webhook(secret, ORDER, signature=False).status_code == 401
    assert conversions() == []


# The exact edge is checked with a fixed clock in api/tests/unit/test_affiliate_signature.py;
# over HTTP the server reads its own clock a moment after the test, so these cases stay 60 seconds beyond it.
@pytest.mark.parametrize("offset", [-360, 360])
def test_an_old_or_future_signature_is_refused(secret, offset):
    response = post_webhook(secret, ORDER, timestamp=int(time.time()) + offset)
    assert response.status_code == 401
    assert response.get_json()["code"] == "stale_signature"
    assert conversions() == []


def test_a_signature_for_another_body_is_refused(secret):
    signature = affiliate.sign(secret, json.dumps({**ORDER, "amount": "1.00"}).encode())
    assert post_webhook(secret, ORDER, signature=signature).status_code == 401
    assert conversions() == []


def test_the_rotated_secret_stops_working_at_once(secret, admin_user):
    affiliate.create_webhook_secret(admin_user)
    assert post_webhook(secret, ORDER).status_code == 401


def test_the_secret_is_stored_encrypted(secret):
    with get_conn() as conn:
        row = conn.execute("SELECT ciphertext, fingerprint FROM affiliate_secrets").fetchone()
    assert secret not in row["ciphertext"]
    assert row["fingerprint"] == secret[:12]


def test_switched_off_answers_404_even_with_a_valid_signature(secret):
    set_affiliate_settings(enabled="0")
    response = post_webhook(secret, ORDER)
    assert response.status_code == 404
    assert response.get_json()["code"] == "affiliate_disabled"
    assert conversions() == []


def test_off_by_default(admin_user):
    raw = json.dumps(ORDER).encode()
    response = post_webhook("ptw_any", None, raw=raw)
    assert response.status_code == 404


def test_a_body_over_64_kb_is_refused(secret):
    raw = json.dumps({**ORDER, "ref": "x" * (65 * 1024)}).encode()
    response = post_webhook(secret, None, raw=raw)
    assert response.status_code == 413
    assert conversions() == []


def test_the_same_order_twice_is_one_conversion(secret, partner_user):
    link = link_for(partner_user)
    first = post_webhook(secret, {**ORDER, "ref": link["code"]}).get_json()
    second = post_webhook(secret, {**ORDER, "ref": link["code"]})
    assert second.status_code == 200
    assert second.get_json() == first
    assert len(conversions()) == 1


def test_the_same_order_with_another_amount_is_a_conflict(secret):
    post_webhook(secret, ORDER)
    response = post_webhook(secret, {**ORDER, "amount": "999.00"})
    assert response.status_code == 409
    assert response.get_json()["code"] == "order_conflict"
    [row] = conversions()
    assert row["amount"] == 1000


def test_another_currency_is_refused_with_a_clear_message(secret):
    response = post_webhook(secret, {**ORDER, "currency": "EUR"})
    assert response.status_code == 422
    assert "PLN" in response.get_json()["error"]
    assert conversions() == []


def test_the_instance_currency_setting_decides(secret):
    with get_conn() as conn:
        conn.execute("INSERT INTO settings (key, value) VALUES ('currency', 'EUR') "
                     "ON CONFLICT (key) DO UPDATE SET value = 'EUR'")
    assert post_webhook(secret, {**ORDER, "currency": "eur"}).status_code == 200
    assert post_webhook(secret, {**ORDER, "order_id": "B-1", "currency": "PLN"}).status_code == 422


@pytest.mark.parametrize("ref", [None, "unknowncod", "no-such-click-id-at-all"])
def test_an_unknown_or_missing_code_is_stored_unattributed(secret, ref):
    payload = dict(ORDER)
    if ref:
        payload["ref"] = ref
    response = post_webhook(secret, payload)
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert row["partner_id"] is None


def test_a_click_id_attributes_the_order_to_its_partner(secret, partner_user):
    link = link_for(partner_user)
    with get_conn() as conn:
        conn.execute("INSERT INTO affiliate_clicks (click_id, link_id, partner_id) "
                     "VALUES ('click-0123456789abcdef', ?, ?)", (link["id"], partner_user["id"]))
    response = post_webhook(secret, {**ORDER, "ref": "click-0123456789abcdef"})
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["partner_id"], row["click_id"]) == (partner_user["id"], "click-0123456789abcdef")


def test_an_inactive_partner_or_a_revoked_link_attributes_nothing(secret, partner_user,
                                                                   partner_user_bronze):
    inactive, revoked = link_for(partner_user), link_for(partner_user_bronze)
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
        conn.execute("UPDATE affiliate_links SET revoked_at = now() WHERE id = ?", (revoked["id"],))
    for number, link in enumerate((inactive, revoked)):
        response = post_webhook(secret, {**ORDER, "order_id": f"X-{number}", "ref": link["code"]})
        assert response.get_json()["status"] == "unattributed"


def _click_of(link, partner, click_id="click-0123456789abcdef"):
    with get_conn() as conn:
        conn.execute("INSERT INTO affiliate_clicks (click_id, link_id, partner_id) "
                     "VALUES (?, ?, ?)", (click_id, link["id"], partner["id"]))
    return click_id


def test_a_discount_code_is_matched_in_any_letter_case_with_spaces_trimmed(secret, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    response = post_webhook(secret, {**ORDER, "coupon": "  summer10 "})
    assert response.status_code == 200
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert row["coupon_id"] == coupon["id"]
    assert row["coupon_ref"] == "summer10"


@pytest.mark.parametrize("by_click", [False, True])
def test_a_discount_code_and_a_link_of_the_same_partner_keep_the_link(
        secret, partner_user, by_click):
    link = link_for(partner_user)
    coupon = coupon_for(partner_user)
    ref = _click_of(link, partner_user) if by_click else link["code"]
    assert post_webhook(secret, {**ORDER, "ref": ref, "coupon": "SUMMER10"}).status_code == 200
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert row["attribution"] == "code"
    assert row["coupon_id"] == coupon["id"]
    assert row["link_id"] == link["id"]
    assert row["click_id"] == (ref if by_click else None)
    assert row["link_partner_id"] is None


@pytest.mark.parametrize("by_click", [False, True])
def test_a_discount_code_wins_over_another_partners_link(
        secret, partner_user, partner_user_bronze, by_click):
    coupon = coupon_for(partner_user)
    link = link_for(partner_user_bronze)
    ref = _click_of(link, partner_user_bronze) if by_click else link["code"]
    assert post_webhook(secret, {**ORDER, "ref": ref, "coupon": "SUMMER10"}).status_code == 200
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert row["attribution"] == "code"
    assert row["coupon_id"] == coupon["id"]
    assert row["coupon_ref"] == "SUMMER10"
    assert row["link_id"] is None
    assert row["click_id"] is None
    assert row["link_partner_id"] == partner_user_bronze["id"]
    assert row["ref"] == ref


def _kill_discount_code(how, coupon, partner):
    """Make the code dead in one of the four ways the rules name."""
    with get_conn() as conn:
        if how == "revoked":
            conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                         (coupon["id"],))
        elif how == "inactive":
            conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner["id"],))
        elif how == "not_a_partner":
            conn.execute("UPDATE users SET role = 'manager' WHERE id = ?", (partner["id"],))


@pytest.mark.parametrize("how", ["revoked", "unknown", "inactive", "not_a_partner"])
def test_a_dead_discount_code_lets_the_live_link_decide(
        secret, partner_user, partner_user_bronze, how):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    link = link_for(partner_user_bronze)
    _kill_discount_code(how, coupon, partner_user)
    presented = "NOSUCH10" if how == "unknown" else "SUMMER10"
    assert post_webhook(
        secret, {**ORDER, "ref": link["code"], "coupon": presented}).status_code == 200
    [row] = conversions()
    assert row["status"] == "pending"
    assert row["partner_id"] == partner_user_bronze["id"]
    assert row["attribution"] == "link"
    assert row["link_id"] == link["id"]
    assert row["coupon_id"] is None
    assert row["coupon_ref"] == presented
    assert row["link_partner_id"] is None


@pytest.mark.parametrize("how", ["revoked", "unknown", "inactive", "not_a_partner"])
def test_a_dead_discount_code_alone_leaves_the_order_unattributed(secret, partner_user, how):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    _kill_discount_code(how, coupon, partner_user)
    presented = "NOSUCH10" if how == "unknown" else "SUMMER10"
    response = post_webhook(secret, {**ORDER, "coupon": presented})
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert row["partner_id"] is None
    assert row["attribution"] is None
    assert row["coupon_id"] is None
    assert row["coupon_ref"] == presented


NOT_TEXT = [2024, 10.5, True, None, ["SUMMER10"], [{"code": "SUMMER10"}], {"code": "SUMMER10"}]


@pytest.mark.parametrize("value", NOT_TEXT)
def test_a_discount_code_that_is_not_text_is_ignored_and_the_order_kept(
        secret, partner_user, value):
    coupon_for(partner_user)
    response = post_webhook(secret, {**ORDER, "coupon": value})
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert (row["partner_id"], row["attribution"]) == (None, None)
    assert (row["coupon_id"], row["coupon_ref"]) == (None, None)


@pytest.mark.parametrize("value", NOT_TEXT)
def test_a_discount_code_that_is_not_text_leaves_the_link_to_decide(secret, partner_user, value):
    link = link_for(partner_user)
    response = post_webhook(secret, {**ORDER, "ref": link["code"], "coupon": value})
    assert response.status_code == 200
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert (row["attribution"], row["coupon_id"], row["coupon_ref"]) == ("link", None, None)


def test_a_refund_with_a_discount_code_that_is_not_text_is_applied(secret, partner_user):
    link = link_for(partner_user)
    assert post_webhook(secret, {**ORDER, "ref": link["code"]}).status_code == 200
    refund = post_webhook(secret, {
        "event": "order.refunded", "order_id": ORDER["order_id"], "coupon": ["SUMMER10"]})
    assert refund.status_code == 200
    [row] = conversions()
    assert row["status"] == "refunded"
    assert (row["attribution"], row["coupon_ref"]) == ("link", None)


@pytest.mark.parametrize("junk", ["a b", "buyer@example.test", "x" * 65, "kod!", "   "])
def test_junk_discount_code_text_is_dropped_and_the_order_kept(secret, partner_user, junk):
    coupon_for(partner_user)
    response = post_webhook(secret, {**ORDER, "coupon": junk})
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert row["coupon_ref"] is None
    assert row["coupon_id"] is None
    stored = " ".join(str(value) for value in row.values())
    if junk.strip():
        assert junk.strip() not in stored


def test_an_empty_discount_code_counts_as_absent(secret, partner_user):
    link = link_for(partner_user)
    assert post_webhook(secret, {**ORDER, "ref": link["code"], "coupon": ""}).status_code == 200
    [row] = conversions()
    assert (row["attribution"], row["coupon_id"], row["coupon_ref"]) == ("link", None, None)


def test_a_hostile_discount_code_is_dropped_before_it_reaches_the_database(secret, partner_user):
    coupon_for(partner_user)
    response = post_webhook(secret, {**ORDER, "coupon": "x' OR '1'='1"})
    assert response.status_code == 200
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert row["coupon_ref"] is None


def test_a_retry_that_adds_a_discount_code_returns_the_stored_order(secret, partner_user):
    coupon_for(partner_user)
    first = post_webhook(secret, ORDER)
    assert first.get_json()["status"] == "unattributed"
    retry = post_webhook(secret, {**ORDER, "coupon": "SUMMER10"})
    assert retry.status_code == 200
    assert retry.get_json() == first.get_json()
    [row] = conversions()
    assert row["partner_id"] is None
    assert row["attribution"] is None
    assert row["coupon_id"] is None


def test_a_refund_that_carries_a_discount_code_is_applied_as_before(secret, partner_user):
    coupon_for(partner_user)
    assert post_webhook(secret, {**ORDER, "coupon": "SUMMER10"}).status_code == 200
    refund = post_webhook(secret, {
        "event": "order.refunded", "order_id": ORDER["order_id"], "coupon": "SUMMER10"})
    assert refund.status_code == 200
    [row] = conversions()
    assert row["status"] == "refunded"
    assert row["attribution"] == "code"


@pytest.mark.parametrize("presented", ["SUMMER10", "NOSUCH10"])
def test_a_discount_code_never_shows_in_the_answer(secret, partner_user, presented):
    coupon_for(partner_user)
    response = post_webhook(secret, {**ORDER, "coupon": presented})
    assert response.status_code == 200
    assert set(response.get_json()) == {"status", "conversion_id"}


@pytest.mark.parametrize("payload", [
    {**ORDER, "amount": 1000},
    {**ORDER, "amount": "-1.00"},
    {**ORDER, "amount": "1.234"},
    {key: value for key, value in ORDER.items() if key != "amount"},
    {**ORDER, "order_id": ""},
    {**ORDER, "order_id": "x" * 129},
    {**ORDER, "order_id": "order-\u00fc"},
    {**ORDER, "event": "order.created"},
    {**ORDER, "occurred_at": "yesterday"},
    {**ORDER, "occurred_at": "2099-01-01T00:00:00Z"},
    {**ORDER, "ref": "<script>"},
])
def test_an_invalid_body_is_refused(secret, payload):
    response = post_webhook(secret, payload)
    assert response.status_code == 400
    assert response.get_json()["error"]
    assert conversions() == []


_GOOD_HASH = "f7d54c22dda5b1780276601cd005909b70543fc4a6ba72d735b4cb9bbb611f01"


@pytest.mark.parametrize("sent", [
    _GOOD_HASH[:63],
    _GOOD_HASH + "0",
    "g" * 64,
    "partner.gold@test.pl",
    " " + _GOOD_HASH,
    12345,
    [_GOOD_HASH],
    {"hash": _GOOD_HASH},
    True,
])
def test_a_malformed_buyer_hash_is_refused_without_echoing_it(secret, sent):
    response = post_webhook(secret, {**ORDER, "buyer_email_sha256": sent})
    assert response.status_code == 400
    body = response.get_json()
    assert body["code"] == "invalid_body"
    assert "buyer_email_sha256" in body["error"]
    assert str(sent) not in response.get_data(as_text=True)
    if isinstance(sent, str):
        assert sent.strip() not in response.get_data(as_text=True)
    assert conversions() == []


@pytest.mark.parametrize("sent", [_GOOD_HASH, _GOOD_HASH.upper(), "not a hash", 0, False, []])
@pytest.mark.parametrize("event", ["order.refunded", "ping"])
def test_the_buyer_hash_belongs_to_order_paid_only(secret, event, sent):
    payload = {"event": event, "buyer_email_sha256": sent}
    if event == "order.refunded":
        payload["order_id"] = ORDER["order_id"]
    response = post_webhook(secret, payload)
    assert response.status_code == 400
    assert response.get_json()["code"] == "invalid_body"
    assert "buyer_email_sha256" in response.get_json()["error"]
    assert conversions() == []


@pytest.mark.parametrize("sent", [None, ""])
def test_an_empty_buyer_hash_on_a_ping_counts_as_not_sent(secret, sent):
    response = post_webhook(secret, {"event": "ping", "buyer_email_sha256": sent})
    assert response.status_code == 200
    assert response.get_json() == {"status": "ok"}


@pytest.mark.parametrize("sent", [None, ""])
def test_an_empty_buyer_hash_on_a_refund_counts_as_not_sent(secret, partner_user, sent):
    link = link_for(partner_user)
    assert post_webhook(secret, {**ORDER, "ref": link["code"]}).status_code == 200
    response = post_webhook(secret, {"event": "order.refunded", "order_id": ORDER["order_id"],
                                     "buyer_email_sha256": sent})
    assert response.status_code == 200
    [row] = conversions()
    assert row["status"] == "refunded"


@pytest.mark.parametrize("sent", [_GOOD_HASH, _GOOD_HASH.upper(), None, ""])
def test_a_well_formed_buyer_hash_is_accepted_and_never_shown(secret, sent):
    response = post_webhook(secret, {**ORDER, "buyer_email_sha256": sent})
    assert response.status_code == 200
    assert set(response.get_json()) == {"status", "conversion_id"}
    [row] = conversions()
    stored = " ".join(str(value) for value in row.values()).lower()
    assert _GOOD_HASH not in stored


@pytest.mark.parametrize("raw", [b"not json", b"[1, 2]", b"\xff\xfe"])
def test_a_body_that_is_not_a_json_object_is_refused(secret, raw):
    assert post_webhook(secret, None, raw=raw).status_code == 400


def test_a_ping_checks_the_connection_and_stores_nothing(secret):
    response = post_webhook(secret, {"event": "ping"})
    assert response.status_code == 200
    assert response.get_json() == {"status": "ok"}
    assert conversions() == []


def test_too_many_calls_are_limited(secret, monkeypatch):
    monkeypatch.setattr(affiliate, "WEBHOOK_PER_MINUTE", 2)
    for number in range(2):
        assert post_webhook(secret, {**ORDER, "order_id": f"R-{number}"}).status_code == 200
    response = post_webhook(secret, {**ORDER, "order_id": "R-3"})
    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) >= 1


def test_unsigned_traffic_cannot_use_up_the_shops_limit(secret, monkeypatch):
    monkeypatch.setattr(affiliate, "WEBHOOK_PER_MINUTE", 2)
    for _ in range(5):
        assert post_webhook(None, ORDER, signature=False,
                            address="203.0.113.9").status_code in (401, 429)
    for number in range(2):
        response = post_webhook(secret, {**ORDER, "order_id": f"S-{number}"},
                                address="198.51.100.4")
        assert response.status_code == 200, response.get_json()


def test_a_shop_sharing_its_address_with_unsigned_traffic_is_not_locked_out(secret, monkeypatch):
    # Shopify, Zapier and Make deliver many customers' webhooks from the same
    # addresses, so junk from that address must not cost the real shop anything.
    monkeypatch.setattr(affiliate, "WEBHOOK_PER_MINUTE", 2)
    shared = "203.0.113.20"
    refused = [post_webhook(None, ORDER, signature=False, address=shared).status_code
               for _ in range(4)]
    assert refused == [401, 401, 429, 429]
    for number in range(2):
        response = post_webhook(secret, {**ORDER, "order_id": f"Z-{number}"}, address=shared)
        assert response.status_code == 200, response.get_json()


def test_the_stripe_receiver_has_its_own_limit(secret, admin_user, monkeypatch):
    from api.tests.integration.affiliate_helpers import client
    stripe_secret = "whsec_" + "test" * 7
    affiliate.set_stripe_secret(admin_user, stripe_secret)
    monkeypatch.setattr(affiliate, "WEBHOOK_PER_MINUTE", 2)
    for number in range(2):
        assert post_webhook(secret, {**ORDER, "order_id": f"G-{number}"},
                            address=f"198.51.100.{number + 1}").status_code == 200
    assert post_webhook(secret, {**ORDER, "order_id": "G-9"},
                        address="198.51.100.9").status_code == 429
    body = json.dumps({"id": "evt_1", "type": "customer.created",
                       "data": {"object": {}}}).encode()
    response = client().post("/api/affiliate/stripe", data=body, headers={
        "Stripe-Signature": affiliate.sign(stripe_secret, body)})
    assert response.status_code == 200


def test_the_webhook_needs_no_browser_origin_or_session(secret):
    response = post_webhook(secret, ORDER, headers={"Origin": "https://evil.example.com"})
    assert response.status_code == 200


def test_the_webhook_takes_post_only(secret):
    from api.tests.integration.affiliate_helpers import client
    assert client().get("/api/affiliate/webhook").status_code in (404, 405)


def test_subscription_renewal_inherits_partner_without_ref(secret, admin_user, partner_user):
    updated = affiliate.update_settings(admin_user, {"recurring_months": 12})
    assert updated["recurring_months"] == 12
    link = link_for(partner_user)
    first_at = (datetime.now(timezone.utc) - timedelta(days=31)).replace(microsecond=0)
    renewal_at = (datetime.now(timezone.utc) - timedelta(days=1)).replace(microsecond=0)

    first = post_webhook(secret, {
        **ORDER,
        "order_id": "SUB-1",
        "subscription_id": "sub_1",
        "ref": link["code"],
        "occurred_at": first_at.isoformat().replace("+00:00", "Z"),
    })
    assert first.status_code == 200
    assert first.get_json()["status"] == "pending"

    renewal = post_webhook(secret, {
        **ORDER,
        "order_id": "SUB-2",
        "subscription_id": "sub_1",
        "occurred_at": renewal_at.isoformat().replace("+00:00", "Z"),
    })
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "pending"

    rows = conversions()
    assert len(rows) == 2
    with get_conn() as conn:
        subs = [dict(r) for r in conn.execute(
            "SELECT * FROM affiliate_subscriptions ORDER BY id").fetchall()]
    assert len(subs) == 1
    sub = subs[0]
    assert (sub["source"], sub["subscription_id"]) == ("webhook", "sub_1")
    assert (sub["partner_id"], sub["link_id"]) == (partner_user["id"], link["id"])
    assert sub["started_at"] == first_at

    assert (rows[0]["order_id"], rows[0]["partner_id"], rows[0]["link_id"]) == (
        "SUB-1", partner_user["id"], link["id"])
    assert (rows[0]["subscription_id"], rows[0]["is_renewal"]) == (sub["id"], False)
    assert (rows[1]["order_id"], rows[1]["partner_id"], rows[1]["link_id"]) == (
        "SUB-2", partner_user["id"], link["id"])
    assert (rows[1]["subscription_id"], rows[1]["is_renewal"]) == (sub["id"], True)


def _subscriptions():
    with get_conn() as conn:
        return [dict(r) for r in conn.execute(
            "SELECT * FROM affiliate_subscriptions ORDER BY id").fetchall()]


def test_a_renewal_is_recorded_after_the_click_of_its_subscription_is_swept(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    click = click_for(link, partner_user, age_seconds=3600)

    first = post_webhook(secret, {
        **ORDER, "order_id": "SWEPT-1", "subscription_id": "sub_swept", "ref": click})
    assert first.status_code == 200
    assert first.get_json()["status"] == "pending"
    first_id = first.get_json()["conversion_id"]
    [sub] = _subscriptions()
    assert sub["click_id"] == click

    with get_conn() as conn:
        conn.execute("UPDATE affiliate_clicks SET created_at = now() - interval '401 days'")
    assert run_maintenance()["old_affiliate_clicks"] == 1
    with get_conn() as conn:
        left = conn.execute(
            "SELECT count(*) AS n FROM affiliate_clicks WHERE click_id = ?", (click,)
        ).fetchone()["n"]
    assert left == 0

    renewal = post_webhook(secret, {
        **ORDER, "order_id": "SWEPT-2", "subscription_id": "sub_swept"})
    assert renewal.status_code == 200
    renewal_id = renewal.get_json()["conversion_id"]
    assert isinstance(renewal_id, int)
    assert renewal.get_json() == {"status": "pending", "conversion_id": renewal_id}

    row = next(r for r in conversions() if r["order_id"] == "SWEPT-2")
    assert row["id"] == renewal_id
    assert row["is_renewal"] is True
    assert row["partner_id"] == partner_user["id"]
    assert row["link_id"] == link["id"]
    assert row["click_id"] == click
    assert row["subscription_id"] == sub["id"]
    assert row["flags"] == []

    results = affiliate.approve(admin_user, [first_id, renewal_id])
    assert [item["result"] for item in results] == ["approved", "approved"]


def test_orders_and_subscriptions_keep_the_click_id_without_a_foreign_key():
    """Clicks are deleted after 400 days while renewals keep their click id, so the column carries no foreign key."""
    with get_conn() as conn:
        pointing_at_clicks = conn.execute(
            "SELECT conname FROM pg_constraint "
            "WHERE contype = 'f' AND confrelid = 'affiliate_clicks'::regclass").fetchall()
        definitions = [row["def"] for row in conn.execute(
            "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint "
            "WHERE contype = 'f' AND conrelid IN "
            "('affiliate_conversions'::regclass, 'affiliate_subscriptions'::regclass)"
        ).fetchall()]
        columns = [(row["table_name"], row["data_type"]) for row in conn.execute(
            "SELECT table_name, data_type FROM information_schema.columns "
            "WHERE column_name = 'click_id' AND table_schema = current_schema() "
            "AND table_name IN ('affiliate_conversions', 'affiliate_subscriptions') "
            "ORDER BY table_name").fetchall()]
    assert pointing_at_clicks == []
    assert [d for d in definitions if "click_id" in d] == []
    assert columns == [("affiliate_conversions", "text"), ("affiliate_subscriptions", "text")]


def _iso_utc(moment):
    return moment.isoformat().replace("+00:00", "Z")


def test_add_months_calendar_clamping_and_year_rollover():
    assert affiliate._add_months(
        datetime(2025, 1, 31, 12, 0, 0, tzinfo=timezone.utc), 1
    ) == datetime(2025, 2, 28, 12, 0, 0, tzinfo=timezone.utc)
    assert affiliate._add_months(
        datetime(2024, 1, 31, 12, 0, 0, tzinfo=timezone.utc), 1
    ) == datetime(2024, 2, 29, 12, 0, 0, tzinfo=timezone.utc)
    assert affiliate._add_months(
        datetime(2024, 2, 29, 12, 0, 0, tzinfo=timezone.utc), 12
    ) == datetime(2025, 2, 28, 12, 0, 0, tzinfo=timezone.utc)
    assert affiliate._add_months(
        datetime(2025, 3, 31, 8, 15, 30, tzinfo=timezone.utc), 1
    ) == datetime(2025, 4, 30, 8, 15, 30, tzinfo=timezone.utc)
    assert affiliate._add_months(
        datetime(2025, 11, 30, 23, 59, 59, tzinfo=timezone.utc), 2
    ) == datetime(2026, 1, 30, 23, 59, 59, tzinfo=timezone.utc)


def test_recurring_months_zero_ignores_subsequent_renewals(secret, partner_user):
    link = link_for(partner_user)
    first = post_webhook(secret, {
        **ORDER, "order_id": "DEF-1", "subscription_id": "sub_def", "ref": link["code"],
    })
    assert first.status_code == 200
    assert first.get_json()["status"] == "pending"

    second = post_webhook(secret, {
        **ORDER, "order_id": "DEF-2", "subscription_id": "sub_def",
    })
    assert second.status_code == 200
    assert second.get_json() == {"status": "ignored"}

    [row] = conversions()
    assert row["order_id"] == "DEF-1"
    assert row["is_renewal"] is False


def test_renewal_window_accepts_exact_calendar_boundary_and_ignores_one_second_past(
        secret, partner_user):
    set_affiliate_settings(recurring_months="1")
    link = link_for(partner_user)
    # Pick the most recent 31st whose following month has fewer than 31 days and
    # whose clamped deadline plus the 3-day grace window (+ 1s) is already in the past.
    now = datetime.now(timezone.utc).replace(microsecond=0)
    year, month = now.year, now.month
    while True:
        next_year = year + (1 if month == 12 else 0)
        next_month = 1 if month == 12 else month + 1
        if (calendar.monthrange(year, month)[1] == 31
                and calendar.monthrange(next_year, next_month)[1] < 31):
            candidate = datetime(year, month, 31, 12, 0, 0, tzinfo=timezone.utc)
            if affiliate._add_months(candidate, 1) + timedelta(days=3, seconds=1) < now:
                started_at = candidate
                break
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    anniversary = affiliate._add_months(started_at, 1)
    assert anniversary.day < 31
    deadline = anniversary + timedelta(days=3)

    assert post_webhook(secret, {
        **ORDER, "order_id": "WIN-1", "subscription_id": "sub_win",
        "ref": link["code"], "occurred_at": _iso_utc(started_at),
    }).status_code == 200

    one_hour_late = post_webhook(secret, {
        **ORDER, "order_id": "WIN-2", "subscription_id": "sub_win",
        "occurred_at": _iso_utc(anniversary + timedelta(hours=1)),
    })
    assert one_hour_late.status_code == 200
    assert one_hour_late.get_json()["status"] == "pending"

    at_grace_boundary = post_webhook(secret, {
        **ORDER, "order_id": "WIN-3", "subscription_id": "sub_win",
        "occurred_at": _iso_utc(deadline),
    })
    assert at_grace_boundary.status_code == 200
    assert at_grace_boundary.get_json()["status"] == "pending"

    past_boundary = post_webhook(secret, {
        **ORDER, "order_id": "WIN-4", "subscription_id": "sub_win",
        "occurred_at": _iso_utc(deadline + timedelta(seconds=1)),
    })
    assert past_boundary.status_code == 200
    assert past_boundary.get_json() == {"status": "ignored"}

    rows = conversions()
    assert [(r["order_id"], r["is_renewal"]) for r in rows] == [
        ("WIN-1", False), ("WIN-2", True), ("WIN-3", True),
    ]
    assert affiliate.RENEWAL_WINDOW_GRACE_DAYS == 3


def test_recurring_months_twelve_monthly_and_annual_windows(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    now = datetime.now(timezone.utc).replace(microsecond=0)
    start = affiliate._add_months(now - timedelta(days=2), -12)

    # Monthly subscription: 12 monthly renewals (including 12th at +12m + 1h) accepted, 13th ignored.
    assert post_webhook(secret, {
        **ORDER, "order_id": "M12-0", "subscription_id": "sub_m12", "ref": link["code"],
    }).status_code == 200
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (start, "sub_m12"),
        )
    for month_num in range(1, 13):
        ts = affiliate._add_months(start, month_num)
        if month_num == 12:
            ts += timedelta(hours=1)
        res = post_webhook(secret, {
            **ORDER, "order_id": f"M12-{month_num}", "subscription_id": "sub_m12",
            "occurred_at": _iso_utc(ts),
        })
        assert res.status_code == 200
        assert res.get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (affiliate._add_months(start, -1), "sub_m12"),
        )
    thirteenth = post_webhook(secret, {
        **ORDER, "order_id": "M12-13", "subscription_id": "sub_m12",
        "occurred_at": _iso_utc(now - timedelta(minutes=1)),
    })
    assert thirteenth.status_code == 200
    assert thirteenth.get_json() == {"status": "ignored"}

    m12_rows = [r for r in conversions() if r["order_id"].startswith("M12-")]
    assert len(m12_rows) == 13
    assert m12_rows[0]["is_renewal"] is False
    assert all(r["is_renewal"] is True for r in m12_rows[1:])

    # Annual subscription: 1st annual renewal (+12m + 1h) accepted, 2nd (+24m) ignored.
    assert post_webhook(secret, {
        **ORDER, "order_id": "Y12-0", "subscription_id": "sub_yr12", "ref": link["code"],
    }).status_code == 200
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (start, "sub_yr12"),
        )
    first_annual = post_webhook(secret, {
        **ORDER, "order_id": "Y12-1", "subscription_id": "sub_yr12",
        "occurred_at": _iso_utc(affiliate._add_months(start, 12) + timedelta(hours=1)),
    })
    assert first_annual.status_code == 200
    assert first_annual.get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_subscriptions SET started_at = ? WHERE subscription_id = ?",
            (affiliate._add_months(now - timedelta(days=2), -24), "sub_yr12"),
        )
    second_annual = post_webhook(secret, {
        **ORDER, "order_id": "Y12-2", "subscription_id": "sub_yr12",
        "occurred_at": _iso_utc(now - timedelta(minutes=1)),
    })
    assert second_annual.status_code == 200
    assert second_annual.get_json() == {"status": "ignored"}

    y12_rows = [r for r in conversions() if r["order_id"].startswith("Y12-")]
    assert [(r["order_id"], r["is_renewal"]) for r in y12_rows] == [
        ("Y12-0", False), ("Y12-1", True),
    ]


def test_free_trial_records_subscription_without_zero_conversion_and_credits_first_paid(
        secret, partner_user):
    link = link_for(partner_user)
    trial = post_webhook(secret, {
        **ORDER, "order_id": "TRIAL-1", "amount": "0.00",
        "subscription_id": "sub_trial", "ref": link["code"],
    })
    assert trial.status_code == 200
    assert trial.get_json() == {"status": "subscription_recorded"}
    assert conversions() == []
    [sub] = _subscriptions()
    assert sub["partner_id"] == partner_user["id"]

    # Repeating the zero-amount trial event stays a no-op.
    retry_trial = post_webhook(secret, {
        **ORDER, "order_id": "TRIAL-1", "amount": "0.00",
        "subscription_id": "sub_trial", "ref": link["code"],
    })
    assert retry_trial.status_code == 200
    assert retry_trial.get_json() == {"status": "ignored"}
    assert conversions() == []

    # First paid order after a trial is not a renewal and counts even at recurring_months=0.
    first_paid = post_webhook(secret, {
        **ORDER, "order_id": "TRIAL-PAID-1", "amount": "150.00",
        "subscription_id": "sub_trial",
    })
    assert first_paid.status_code == 200
    assert first_paid.get_json()["status"] == "pending"
    [row] = conversions()
    assert (row["order_id"], row["partner_id"], row["subscription_id"], row["is_renewal"]) == (
        "TRIAL-PAID-1", partner_user["id"], sub["id"], False)

    # The next paid order is a renewal and is ignored while recurring_months=0.
    second_paid = post_webhook(secret, {
        **ORDER, "order_id": "TRIAL-PAID-2", "amount": "150.00",
        "subscription_id": "sub_trial",
    })
    assert second_paid.status_code == 200
    assert second_paid.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_zero_amount_renewal_and_unattributed_zero_trial_are_ignored(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    unattributed_trial = post_webhook(secret, {
        **ORDER, "order_id": "NO-REF-0", "amount": "0.00", "subscription_id": "sub_anon",
    })
    assert unattributed_trial.status_code == 200
    assert unattributed_trial.get_json() == {"status": "ignored"}
    assert _subscriptions() == []
    assert conversions() == []

    link = link_for(partner_user)
    assert post_webhook(secret, {
        **ORDER, "order_id": "ZERO-1", "subscription_id": "sub_zero", "ref": link["code"],
    }).status_code == 200
    zero_renewal = post_webhook(secret, {
        **ORDER, "order_id": "ZERO-2", "amount": "0.00", "subscription_id": "sub_zero",
    })
    assert zero_renewal.status_code == 200
    assert zero_renewal.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_inactive_role_changed_or_deleted_partner_stops_new_renewals(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    assert post_webhook(secret, {
        **ORDER, "order_id": "ACT-1", "subscription_id": "sub_act", "ref": link["code"],
    }).status_code == 200

    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    res = post_webhook(secret, {**ORDER, "order_id": "ACT-2", "subscription_id": "sub_act"})
    assert res.status_code == 200 and res.get_json() == {"status": "ignored"}

    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 1, role = 'manager' WHERE id = ?",
                     (partner_user["id"],))
    res = post_webhook(secret, {**ORDER, "order_id": "ACT-3", "subscription_id": "sub_act"})
    assert res.status_code == 200 and res.get_json() == {"status": "ignored"}

    with get_conn() as conn:
        conn.execute("UPDATE users SET role = 'partner' WHERE id = ?", (partner_user["id"],))
        conn.execute("UPDATE affiliate_subscriptions SET partner_id = NULL "
                     "WHERE subscription_id = 'sub_act'")
    res = post_webhook(secret, {**ORDER, "order_id": "ACT-4", "subscription_id": "sub_act"})
    assert res.status_code == 200 and res.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_retry_of_recorded_renewal_is_idempotent_after_toggle_off_and_window_expiry(
        secret, partner_user):
    set_affiliate_settings(recurring_months="1")
    link = link_for(partner_user)
    assert post_webhook(secret, {
        **ORDER, "order_id": "IDEM-1", "subscription_id": "sub_idem", "ref": link["code"],
    }).status_code == 200
    first_renewal = post_webhook(secret, {
        **ORDER, "order_id": "IDEM-2", "amount": "100.00", "subscription_id": "sub_idem",
    })
    assert first_renewal.status_code == 200
    expected = first_renewal.get_json()
    assert expected["status"] == "pending"

    set_affiliate_settings(recurring_months="0")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_subscriptions SET started_at = now() - interval '180 days' "
                     "WHERE subscription_id = 'sub_idem'")

    retry = post_webhook(secret, {
        **ORDER, "order_id": "IDEM-2", "amount": "100.00", "subscription_id": "sub_idem",
    })
    assert retry.status_code == 200
    assert retry.get_json() == expected
    assert len(conversions()) == 2

    conflict = post_webhook(secret, {
        **ORDER, "order_id": "IDEM-2", "amount": "99.00", "subscription_id": "sub_idem",
    })
    assert conflict.status_code == 409
    assert conflict.get_json()["code"] == "order_conflict"
    assert conversions()[1]["amount"] == 100


def test_early_refund_before_renewal_is_applied_immediately(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    assert post_webhook(secret, {
        **ORDER, "order_id": "EARLY-1", "subscription_id": "sub_early", "ref": link["code"],
    }).status_code == 200

    early = post_webhook(secret, {"event": "order.refunded", "order_id": "EARLY-2"})
    assert early.status_code == 200
    assert early.get_json() == {"status": "refund_before_order", "conversion_id": None}

    renewal = post_webhook(secret, {
        **ORDER, "order_id": "EARLY-2", "subscription_id": "sub_early",
    })
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "refunded"
    rows = conversions()
    assert len(rows) == 2
    assert (rows[1]["status"], rows[1]["is_renewal"], rows[1]["partner_id"]) == (
        "refunded", True, partner_user["id"])
    assert rows[1]["refunded_amount"] == 1000


@pytest.mark.parametrize("bad_sub", [
    "sub with spaces",
    "sub\n1",
    "sub\t1",
    "x" * 129,
    "sub-\u00fc",
    123,
    True,
    {"id": "sub_1"},
])
def test_invalid_subscription_id_is_refused(secret, bad_sub):
    response = post_webhook(secret, {**ORDER, "subscription_id": bad_sub})
    assert response.status_code == 400
    assert response.get_json()["code"] == "invalid_body"
    assert conversions() == []
    assert _subscriptions() == []


def test_empty_subscription_id_and_unknown_subscription_without_ref(secret, partner_user):
    link = link_for(partner_user)
    empty_res = post_webhook(secret, {
        **ORDER, "order_id": "EMP-1", "subscription_id": "", "ref": link["code"],
    })
    assert empty_res.status_code == 200
    assert empty_res.get_json()["status"] == "pending"

    unknown_res = post_webhook(secret, {
        **ORDER, "order_id": "UNK-1", "subscription_id": "sub_unknown",
    })
    assert unknown_res.status_code == 200
    assert unknown_res.get_json()["status"] == "unattributed"

    assert _subscriptions() == []
    rows = conversions()
    assert len(rows) == 2
    assert (rows[0]["partner_id"], rows[0]["subscription_id"], rows[0]["is_renewal"]) == (
        partner_user["id"], None, False)
    assert (rows[1]["partner_id"], rows[1]["subscription_id"], rows[1]["is_renewal"]) == (
        None, None, False)


def test_hostile_ascii_subscription_id_is_parameterized_safely(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    hostile = "sub';DROP/**/TABLE/**/users;--"
    assert post_webhook(secret, {
        **ORDER, "order_id": "SQL-1", "subscription_id": hostile, "ref": link["code"],
    }).status_code == 200
    renewal = post_webhook(secret, {
        **ORDER, "order_id": "SQL-2", "subscription_id": hostile,
    })
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "pending"
    [sub] = _subscriptions()
    assert sub["subscription_id"] == hostile
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] >= 1


def test_unsigned_and_disabled_renewal_requests_are_refused(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    assert post_webhook(secret, {
        **ORDER, "order_id": "AUTH-1", "subscription_id": "sub_auth", "ref": link["code"],
    }).status_code == 200

    unsigned = post_webhook(secret, {
        **ORDER, "order_id": "AUTH-2", "subscription_id": "sub_auth",
    }, signature=False)
    assert unsigned.status_code == 401

    set_affiliate_settings(enabled="0")
    disabled = post_webhook(secret, {
        **ORDER, "order_id": "AUTH-3", "subscription_id": "sub_auth",
    })
    assert disabled.status_code == 404
    assert disabled.get_json()["code"] == "affiliate_disabled"
    assert len(conversions()) == 1


def test_same_subscription_id_across_webhook_and_stripe_do_not_collide(
        secret, partner_user, partner_user_bronze):
    set_affiliate_settings(recurring_months="12")
    link_a = link_for(partner_user)
    link_b = link_for(partner_user_bronze)

    assert post_webhook(secret, {
        **ORDER, "order_id": "SRC-1", "subscription_id": "sub_shared", "ref": link_a["code"],
    }).status_code == 200

    with get_conn() as conn:
        conn.execute(
            """INSERT INTO affiliate_subscriptions
                      (source, subscription_id, partner_id, link_id, started_at)
               VALUES ('stripe', 'sub_shared', ?, ?, now())""",
            (partner_user_bronze["id"], link_b["id"]),
        )

    renewal = post_webhook(secret, {
        **ORDER, "order_id": "SRC-2", "subscription_id": "sub_shared",
    })
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "pending"
    subs = _subscriptions()
    assert [(s["source"], s["subscription_id"], s["partner_id"]) for s in subs] == [
        ("webhook", "sub_shared", partner_user["id"]),
        ("stripe", "sub_shared", partner_user_bronze["id"]),
    ]
    rows = conversions()
    assert rows[1]["partner_id"] == partner_user["id"]
    assert rows[1]["is_renewal"] is True


@pytest.mark.parametrize("cancel_mode", [
    "refunded", "rejected", "reversed", "refund_after_approval",
])
def test_cancelled_initial_payment_stops_subsequent_webhook_renewals(
        secret, admin_user, partner_user, cancel_mode):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    first = post_webhook(secret, {
        **ORDER, "order_id": f"CAN-{cancel_mode}-1",
        "subscription_id": f"sub_can_{cancel_mode}", "ref": link["code"],
    })
    assert first.status_code == 200
    first_id = first.get_json()["conversion_id"]

    if cancel_mode == "refunded":
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": f"CAN-{cancel_mode}-1",
        }).status_code == 200
    elif cancel_mode == "rejected":
        affiliate.reject(admin_user, [first_id])
    elif cancel_mode == "reversed":
        affiliate.approve(admin_user, [first_id])
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": f"CAN-{cancel_mode}-1",
        }).status_code == 200
        affiliate.reverse(admin_user, first_id)
    elif cancel_mode == "refund_after_approval":
        affiliate.approve(admin_user, [first_id])
        assert post_webhook(secret, {
            "event": "order.refunded", "order_id": f"CAN-{cancel_mode}-1",
        }).status_code == 200

    renewal = post_webhook(secret, {
        **ORDER, "order_id": f"CAN-{cancel_mode}-2",
        "subscription_id": f"sub_can_{cancel_mode}",
    })
    assert renewal.status_code == 200
    assert renewal.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_partial_refund_on_initial_payment_does_not_stop_webhook_renewals(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)

    # 1. Partial refund while pending, then approved after partial refund.
    first_a = post_webhook(secret, {
        **ORDER, "order_id": "PART-A1", "amount": "1000.00",
        "subscription_id": "sub_part_a", "ref": link["code"],
    })
    assert first_a.status_code == 200
    first_a_id = first_a.get_json()["conversion_id"]
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "PART-A1", "amount": "400.00",
    }).status_code == 200

    ren_pending = post_webhook(secret, {
        **ORDER, "order_id": "PART-A2", "subscription_id": "sub_part_a",
    })
    assert ren_pending.status_code == 200
    assert ren_pending.get_json()["status"] == "pending"

    affiliate.approve(admin_user, [first_a_id])
    ren_after_approved = post_webhook(secret, {
        **ORDER, "order_id": "PART-A3", "subscription_id": "sub_part_a",
    })
    assert ren_after_approved.status_code == 200
    assert ren_after_approved.get_json()["status"] == "pending"

    # 2. Partial refund_after_approval.
    first_b = post_webhook(secret, {
        **ORDER, "order_id": "PART-B1", "amount": "1000.00",
        "subscription_id": "sub_part_b", "ref": link["code"],
    })
    assert first_b.status_code == 200
    first_b_id = first_b.get_json()["conversion_id"]
    affiliate.approve(admin_user, [first_b_id])
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "PART-B1", "amount": "400.00",
    }).status_code == 200

    ren_partial_raa = post_webhook(secret, {
        **ORDER, "order_id": "PART-B2", "subscription_id": "sub_part_b",
    })
    assert ren_partial_raa.status_code == 200
    assert ren_partial_raa.get_json()["status"] == "pending"
    by_order = {r["order_id"]: r for r in conversions()}
    assert by_order["PART-A2"]["is_renewal"] is True
    assert by_order["PART-A3"]["is_renewal"] is True
    assert by_order["PART-B2"]["is_renewal"] is True


def test_free_trial_first_paid_cancellation_stops_later_webhook_renewals(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)

    trial = post_webhook(secret, {
        **ORDER, "order_id": "FT-CAN-0", "amount": "0.00",
        "subscription_id": "sub_ft_can", "ref": link["code"],
    })
    assert trial.status_code == 200
    assert trial.get_json() == {"status": "subscription_recorded"}

    first_paid = post_webhook(secret, {
        **ORDER, "order_id": "FT-CAN-1", "amount": "200.00",
        "subscription_id": "sub_ft_can",
    })
    assert first_paid.status_code == 200
    assert first_paid.get_json()["status"] == "pending"
    assert conversions()[0]["is_renewal"] is False

    # Refunding the first paid order after a free trial stops later renewals.
    assert post_webhook(secret, {
        "event": "order.refunded", "order_id": "FT-CAN-1",
    }).status_code == 200
    later = post_webhook(secret, {
        **ORDER, "order_id": "FT-CAN-2", "amount": "200.00",
        "subscription_id": "sub_ft_can",
    })
    assert later.status_code == 200
    assert later.get_json() == {"status": "ignored"}
    assert len(conversions()) == 1


def test_assigning_unattributed_first_subscription_order_records_subscription_for_renewals(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)

    first = post_webhook(secret, {
        **ORDER, "order_id": "UNATTR-SUB-1", "subscription_id": "sub_assign_wh",
    })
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
        "webhook", "sub_assign_wh", partner_user["id"], link["id"])
    assert sub["started_at"] == initial_occurred_at

    [conv_after] = conversions()
    assert conv_after["subscription_id"] == sub["id"]
    assert conv_after["is_renewal"] is False

    renewal = post_webhook(secret, {
        **ORDER, "order_id": "UNATTR-SUB-2", "subscription_id": "sub_assign_wh",
    })
    assert renewal.status_code == 200
    assert renewal.get_json()["status"] == "pending"

    rows = conversions()
    assert len(rows) == 2
    assert (rows[1]["order_id"], rows[1]["partner_id"], rows[1]["is_renewal"],
            rows[1]["subscription_id"]) == (
        "UNATTR-SUB-2", partner_user["id"], True, sub["id"])


def _sub_event(order_id, subscription, **extra):
    return {**ORDER, "order_id": order_id, "subscription_id": subscription, **extra}


def _subscription(subscription_id):
    return next(row for row in _subscriptions() if row["subscription_id"] == subscription_id)


def _conversion_of(order_id):
    return next(row for row in conversions() if row["order_id"] == order_id)


def test_a_discount_code_subscription_keeps_its_partner_and_marker_for_renewals(
        secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    first = post_webhook(secret, _sub_event("DC-1", "sub-code-1", coupon="SUMMER10"))
    assert first.get_json()["status"] == "pending"
    sub = _subscription("sub-code-1")
    assert (sub["partner_id"], sub["attribution"], sub["coupon_id"]) == (
        partner_user["id"], "code", coupon["id"])

    renewal = post_webhook(secret, _sub_event("DC-2", "sub-code-1"))
    assert renewal.get_json()["status"] == "pending"
    first_row, renewal_row = _conversion_of("DC-1"), _conversion_of("DC-2")
    assert first_row["is_renewal"] is False
    assert renewal_row["is_renewal"] is True
    for row in (first_row, renewal_row):
        assert (row["partner_id"], row["attribution"], row["coupon_id"]) == (
            partner_user["id"], "code", coupon["id"])
    assert renewal_row["coupon_ref"] is None


def test_a_discount_code_free_trial_marks_the_subscription_and_the_first_payment(
        secret, partner_user):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    trial = post_webhook(secret, _sub_event(
        "DT-0", "sub-code-trial", amount="0.00", coupon="SUMMER10"))
    assert trial.get_json() == {"status": "subscription_recorded"}
    assert conversions() == []
    sub = _subscription("sub-code-trial")
    assert (sub["attribution"], sub["coupon_id"]) == ("code", coupon["id"])

    paid = post_webhook(secret, _sub_event("DT-1", "sub-code-trial", amount="150.00"))
    assert paid.get_json()["status"] == "pending"
    row = _conversion_of("DT-1")
    assert (row["partner_id"], row["is_renewal"], row["attribution"], row["coupon_id"]) == (
        partner_user["id"], False, "code", coupon["id"])


def test_revoking_a_discount_code_does_not_stop_renewals_it_started(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    assert post_webhook(secret, _sub_event(
        "DR-1", "sub-code-revoke", coupon="SUMMER10")).get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (coupon["id"],))

    renewal = post_webhook(secret, _sub_event("DR-2", "sub-code-revoke"))
    assert renewal.get_json()["status"] == "pending"
    row = _conversion_of("DR-2")
    assert (row["partner_id"], row["attribution"], row["coupon_id"], row["is_renewal"]) == (
        partner_user["id"], "code", coupon["id"], True)


def test_deactivating_the_partner_still_stops_discount_code_renewals(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    coupon_for(partner_user, discount_code="SUMMER10")
    assert post_webhook(secret, _sub_event(
        "DA-1", "sub-code-off", coupon="SUMMER10")).get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))

    renewal = post_webhook(secret, _sub_event("DA-2", "sub-code-off"))
    assert renewal.status_code == 200
    assert renewal.get_json() == {"status": "ignored"}
    assert [row["order_id"] for row in conversions()] == ["DA-1"]


def test_a_renewal_carrying_another_partners_discount_code_keeps_the_subscriptions_partner(
        secret, partner_user, partner_user_bronze):
    set_affiliate_settings(recurring_months="12")
    first = coupon_for(partner_user, discount_code="SUMMER10")
    coupon_for(partner_user_bronze, discount_code="WINTER10")
    link = link_for(partner_user_bronze)
    assert post_webhook(secret, _sub_event(
        "DO-1", "sub-code-own", coupon="SUMMER10")).get_json()["status"] == "pending"

    renewal = post_webhook(secret, _sub_event(
        "DO-2", "sub-code-own", coupon="WINTER10", ref=link["code"]))
    assert renewal.get_json()["status"] == "pending"
    row = _conversion_of("DO-2")
    assert (row["partner_id"], row["attribution"], row["coupon_id"]) == (
        partner_user["id"], "code", first["id"])
    assert row["coupon_ref"] is None and row["link_partner_id"] is None


def test_a_link_started_subscription_and_its_renewal_are_marked_as_link(secret, partner_user):
    set_affiliate_settings(recurring_months="12")
    link = link_for(partner_user)
    assert post_webhook(secret, _sub_event(
        "DL-1", "sub-link", ref=link["code"])).get_json()["status"] == "pending"
    sub = _subscription("sub-link")
    assert (sub["attribution"], sub["coupon_id"]) == ("link", None)

    assert post_webhook(secret, _sub_event("DL-2", "sub-link")).get_json()["status"] == "pending"
    row = _conversion_of("DL-2")
    assert (row["attribution"], row["coupon_id"], row["is_renewal"]) == ("link", None, True)


def test_assigning_a_subscription_order_by_hand_leaves_the_marker_empty(
        secret, admin_user, partner_user):
    set_affiliate_settings(recurring_months="12")
    conversion_id = post_webhook(secret, _sub_event(
        "DM-1", "sub-manual")).get_json()["conversion_id"]
    affiliate.assign(admin_user, conversion_id, partner_user["id"])
    sub = _subscription("sub-manual")
    assert (sub["partner_id"], sub["attribution"], sub["coupon_id"]) == (
        partner_user["id"], None, None)

    assert post_webhook(secret, _sub_event("DM-2", "sub-manual")).get_json()["status"] == "pending"
    row = _conversion_of("DM-2")
    assert (row["partner_id"], row["attribution"], row["coupon_id"]) == (
        partner_user["id"], None, None)
