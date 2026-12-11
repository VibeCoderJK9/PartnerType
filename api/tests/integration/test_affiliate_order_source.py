"""Where each affiliate order came from, as the staff list reads it."""
import json

import pytest

from api import affiliate
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, campaign_for, conversions, coupon_for, enable, link_for, login, post_webhook,
    set_affiliate_settings,
)

CONVERSIONS = "/api/affiliate/conversions"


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
