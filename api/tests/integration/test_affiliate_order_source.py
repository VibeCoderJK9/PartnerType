"""Where each affiliate order came from, as the staff list reads it."""
import json

import pytest

from api import affiliate, audit, gdpr
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, campaign_for, conversions, coupon_for, enable, link_for, login, post_webhook,
    set_affiliate_settings,
)

CONVERSIONS = "/api/affiliate/conversions"

ORDER_EXPORT_KEYS = {
    "id", "order_id", "status", "amount", "refunded_amount", "currency", "occurred_at",
    "lead_id", "is_renewal", "attribution", "coupon_id", "coupon_ref", "link_id",
    "link_name", "external_subscription_id",
}
SUBSCRIPTION_EXPORT_KEYS = {
    "id", "source", "subscription_id", "link_id", "started_at", "created_at",
    "attribution", "coupon_id",
}


@pytest.fixture
def secret(admin_user):
    return enable(admin_user)


def _item(call_api, user, conversion_id):
    status, body = call_api("GET", CONVERSIONS, token=login(call_api, user))
    assert status == 200, body
    return next(item for item in body["items"] if item["id"] == conversion_id)


def test_the_admin_list_names_the_link_that_brought_an_order(
        secret, admin_user, manager_user, partner_user, call_api):
    campaign = campaign_for(partner_user, "Newsletter", "/pricing")
    response = post_webhook(secret, {**ORDER, "ref": campaign["code"]})
    assert response.status_code == 200, response.get_json()
    conversion_id = response.get_json()["conversion_id"]
    for staff in (admin_user, manager_user):
        item = _item(call_api, staff, conversion_id)
        assert item["attribution"] == "link"
        assert item["link_id"] == campaign["id"]
        assert item["link_name"] == "Newsletter"
        assert item["link_revoked"] is False


def _order(secret, order_id, **extra):
    response = post_webhook(secret, {**ORDER, "order_id": order_id, **extra})
    assert response.status_code == 200, response.get_json()
    return response.get_json()["conversion_id"]


def _stored(conversion_id):
    return next(row for row in conversions() if row["id"] == conversion_id)


def test_an_order_of_the_main_link_has_no_link_name(
        secret, admin_user, partner_user, call_api):
    main = link_for(partner_user)
    conversion_id = _order(secret, "MAIN-1", ref=main["code"])
    item = _item(call_api, admin_user, conversion_id)
    assert item["link_id"] == main["id"]
    assert item["link_name"] is None
    assert item["link_revoked"] is False


def test_a_link_switched_off_after_the_order_keeps_its_name(
        secret, admin_user, partner_user, call_api):
    campaign = campaign_for(partner_user, "Newsletter")
    conversion_id = _order(secret, "OFF-1", ref=campaign["code"])
    affiliate.revoke_link(admin_user, campaign["id"])
    item = _item(call_api, admin_user, conversion_id)
    assert item["link_id"] == campaign["id"]
    assert item["link_name"] == "Newsletter"
    assert item["link_revoked"] is True


def test_a_hand_assigned_order_and_its_renewal_carry_no_attribution(
        secret, admin_user, partner_user, call_api):
    set_affiliate_settings(recurring_months="12")
    main = link_for(partner_user)
    first_id = _order(secret, "HAND-1", subscription_id="sub-hand-1", ref="unknown-ref")
    token = login(call_api, admin_user)
    status, body = call_api("POST", f"{CONVERSIONS}/{first_id}/assign",
                            body={"partner_id": partner_user["id"]}, token=token)
    assert status == 200, body
    renewal_id = _order(secret, "HAND-2", subscription_id="sub-hand-1")

    first = _item(call_api, admin_user, first_id)
    assert first["partner_id"] == partner_user["id"]
    assert first["attribution"] is None
    assert first["link_id"] is None
    renewal = _item(call_api, admin_user, renewal_id)
    assert renewal["is_renewal"] is True
    assert renewal["partner_id"] == partner_user["id"]
    assert renewal["attribution"] is None
    assert renewal["link_id"] == main["id"]
    assert _stored(first_id)["attribution"] is None
    assert _stored(first_id)["link_id"] is None


def test_a_code_order_names_the_link_of_the_same_partner(
        secret, admin_user, partner_user, call_api):
    coupon_for(partner_user)
    campaign = campaign_for(partner_user, "Newsletter")
    conversion_id = _order(secret, "CODE-1", coupon="SUMMER10", ref=campaign["code"])
    item = _item(call_api, admin_user, conversion_id)
    assert item["attribution"] == "code"
    assert item["link_name"] == "Newsletter"


def test_the_list_never_shows_the_link_of_another_partner(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    own = link_for(partner_user)
    foreign = campaign_for(partner_user_bronze, "Bronze secret campaign")
    conversion_id = _order(secret, "FOREIGN-1", ref=own["code"])
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET link_id = ? WHERE id = ?",
                     (foreign["id"], conversion_id))
    status, body = call_api("GET", CONVERSIONS, token=login(call_api, admin_user))
    assert status == 200, body
    item = next(row for row in body["items"] if row["id"] == conversion_id)
    assert item["link_id"] is None
    assert item["link_name"] is None
    assert item["link_revoked"] is False
    assert "Bronze secret campaign" not in json.dumps(body)


def test_the_link_join_takes_a_plain_table_alias_only():
    assert "al.id = c.link_id AND al.partner_id = c.partner_id" in affiliate.owned_link_join("c")
    for alias in ("c.link_id OR 1=1 --", "s; DROP TABLE x", "", "1c", None):
        with pytest.raises(ValueError):
            affiliate.owned_link_join(alias)


def test_an_unattributed_order_has_no_link_fields(secret, admin_user, call_api):
    conversion_id = _order(secret, "NONE-1", ref="unknown-ref")
    item = _item(call_api, admin_user, conversion_id)
    assert item["partner_id"] is None
    assert item["link_id"] is None
    assert item["link_name"] is None
    assert item["link_revoked"] is False


def test_the_list_keeps_the_newest_received_order_first(
        secret, admin_user, partner_user, call_api):
    campaign = campaign_for(partner_user, "Newsletter")
    ids = [_order(secret, f"SEQ-{n}", ref=campaign["code"]) for n in range(3)]
    status, body = call_api("GET", CONVERSIONS, token=login(call_api, admin_user))
    assert status == 200, body
    assert [item["id"] for item in body["items"]] == ids[::-1]


def _exported_order(document, order_id):
    return next(row for row in document["affiliate_orders"] if row["id"] == order_id)


def test_a_partners_export_shows_where_each_order_came_from(
        secret, admin_user, partner_user, partner_user_bronze, call_api):
    set_affiliate_settings(recurring_months="12")
    main = link_for(partner_user)
    newsletter = campaign_for(partner_user, "Newsletter")
    coupon = coupon_for(partner_user)
    bronze_campaign = campaign_for(partner_user_bronze, "Bronze Promo")

    newsletter_id = _order(secret, "N-1", ref=newsletter["code"], subscription_id="sub-nl-1")
    code_id = _order(secret, "C-1", coupon="SUMMER10")
    email_id = _order(secret, "buyer@example.com", ref=newsletter["code"])
    main_id = _order(secret, "S-1", ref=main["code"], subscription_id="sub@example.com")
    hand_id = _order(secret, "H-1", ref="unknown-ref")
    status, body = call_api("POST", f"{CONVERSIONS}/{hand_id}/assign",
                            body={"partner_id": partner_user["id"]},
                            token=login(call_api, admin_user))
    assert status == 200, body
    foreign_id = _order(secret, "F-1", ref=main["code"])
    bronze_order_id = _order(secret, "B-1", ref=bronze_campaign["code"])
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_conversions SET link_id = ? WHERE id = ?",
                     (bronze_campaign["id"], foreign_id))
        conn.execute("UPDATE affiliate_subscriptions SET link_id = ? WHERE subscription_id = ?",
                     (bronze_campaign["id"], "sub-nl-1"))

    document = gdpr.export_person(partner_user["email"], admin_user)

    assert document["affiliate_orders"], "the partner has orders"
    for row in document["affiliate_orders"]:
        assert set(row) == ORDER_EXPORT_KEYS
    assert document["affiliate_subscriptions"], "the partner has subscriptions"
    for row in document["affiliate_subscriptions"]:
        assert set(row) == SUBSCRIPTION_EXPORT_KEYS

    via_link = _exported_order(document, newsletter_id)
    assert via_link["attribution"] == "link"
    assert via_link["link_id"] == newsletter["id"]
    assert via_link["link_name"] == "Newsletter"
    assert via_link["external_subscription_id"] == "sub-nl-1"
    via_code = _exported_order(document, code_id)
    assert via_code["attribution"] == "code"
    assert via_code["coupon_id"] == coupon["id"]
    assert via_code["coupon_ref"] == "SUMMER10"

    assert _exported_order(document, email_id)["order_id"] is None
    assert _exported_order(document, email_id)["id"] == email_id
    via_main = _exported_order(document, main_id)
    assert via_main["order_id"] == "S-1"
    assert via_main["external_subscription_id"] is None
    assert sorted(row["subscription_id"] or "" for row in document["affiliate_subscriptions"]) \
        == ["", "sub-nl-1"]
    assert "sub@example.com" not in json.dumps(document, default=str)

    by_hand = _exported_order(document, hand_id)
    for key in ("attribution", "link_id", "coupon_id", "coupon_ref"):
        assert by_hand[key] is None

    foreign = _exported_order(document, foreign_id)
    assert foreign["link_id"] is None
    assert foreign["link_name"] is None
    for subscription in document["affiliate_subscriptions"]:
        assert subscription["link_id"] != bronze_campaign["id"]
        assert subscription["link_id"] in (None, main["id"], newsletter["id"])
    for row in document["affiliate_orders"] + document["affiliate_subscriptions"]:
        assert not [key for key in row if key.startswith("link_partner")]
    text = json.dumps(document, default=str)
    for other in (partner_user_bronze["name"], partner_user_bronze["email"], "Bronze Promo"):
        assert other not in text

    order_ids = [row["id"] for row in document["affiliate_orders"]]
    assert order_ids == sorted(order_ids)
    assert bronze_order_id not in order_ids
    subscription_ids = [row["id"] for row in document["affiliate_subscriptions"]]
    assert subscription_ids == sorted(subscription_ids)


def test_the_export_of_another_partner_holds_only_his_own_orders(
        secret, partner_user, partner_user_bronze):
    bronze_campaign = campaign_for(partner_user_bronze, "Bronze Promo")
    campaign = campaign_for(partner_user, "Newsletter")
    own_id = _order(secret, "B-1", ref=bronze_campaign["code"])
    _order(secret, "N-1", ref=campaign["code"])

    document = gdpr.export_person(partner_user_bronze["email"])

    assert [row["id"] for row in document["affiliate_orders"]] == [own_id]
    only = document["affiliate_orders"][0]
    assert only["link_name"] == "Bronze Promo"
    text = json.dumps(document, default=str)
    assert partner_user["name"] not in text
    assert partner_user["email"] not in text
    assert "Newsletter" not in text


def test_a_purchase_through_another_partner_stays_out_of_the_buyers_export(
        secret, admin_user, partner_user, partner_user_bronze, call_api, mocker):
    mocker.stopall()
    order_id = f"{partner_user['email']}-991"
    conversion_id = _order(secret, order_id, ref="unknown-ref")
    status, body = call_api("POST", f"{CONVERSIONS}/{conversion_id}/assign",
                            body={"partner_id": partner_user_bronze["id"]},
                            token=login(call_api, admin_user))
    assert status == 200, body
    [approved] = affiliate.approve(admin_user, [conversion_id])
    assert approved["result"] == "approved"
    audit.log(admin_user, "lead.update", "lead", approved["lead_id"],
              f"{order_id} → Won | {approved['commission']:.2f}")
    with get_conn() as conn:
        written = [row["action"] for row in conn.execute(
            "SELECT action FROM audit_log WHERE strpos(detail, ?) > 0 ORDER BY id",
            (order_id,)).fetchall()]
    assert written == ["affiliate.assign", "affiliate.approve", "lead.update"]

    document = gdpr.export_person(partner_user["email"])

    assert document["affiliate_orders"] == []
    assert not [entry for entry in document["audit_entries"]
                if entry["action"].startswith(("affiliate.", "lead."))]
    text = json.dumps(document, default=str)
    assert order_id not in text
    assert f"→ {partner_user_bronze['id']}" not in text
    assert f"{approved['commission']:.2f}" not in text
    assert partner_user_bronze["name"] not in text

    own = gdpr.export_person(partner_user_bronze["email"])
    assert [entry["action"] for entry in own["audit_entries"]
            if entry["action"].startswith("affiliate.")] == ["affiliate.assign",
                                                             "affiliate.approve"]


def test_a_buyers_address_in_an_approved_order_id_leaves_the_export_as_a_placeholder(
        secret, admin_user, partner_user, call_api, mocker):
    mocker.stopall()
    campaign = campaign_for(partner_user, "Newsletter")
    conversion_id = _order(secret, "buyer@example.com-17", ref=campaign["code"])
    [approved] = affiliate.approve(admin_user, [conversion_id])
    assert approved["result"] == "approved"
    with get_conn() as conn:
        [stored] = conn.execute(
            "SELECT title FROM notifications WHERE user_id = ?",
            (partner_user["id"],)).fetchall()
    assert "buyer@example.com-17" in stored["title"]

    document = gdpr.export_person(partner_user["email"])

    [notice] = document["notifications"]
    assert "[e-mail]-17" in notice["title"]
    [approval] = [entry for entry in document["audit_entries"]
                  if entry["action"] == "affiliate.approve"]
    assert approval["detail"] == f"[e-mail]-17 | {approved['commission']:.2f}"
    assert _exported_order(document, conversion_id)["order_id"] is None
    assert "buyer@example.com" not in json.dumps(document, default=str)


def test_a_partner_without_orders_gets_empty_order_and_subscription_lists(partner_user):
    document = gdpr.export_person(partner_user["email"])
    assert document["affiliate_orders"] == []
    assert document["affiliate_subscriptions"] == []
