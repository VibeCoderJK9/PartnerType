"""Where each affiliate order came from, as the staff list reads it."""
import pytest

from api.tests.integration.affiliate_helpers import (
    ORDER, campaign_for, enable, login, post_webhook,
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
