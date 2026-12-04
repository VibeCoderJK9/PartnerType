"""Orders that wait for a person: review reasons on arrival and every approval path."""
import pytest

from api import affiliate
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, conversions, enable, link_for, login, post_webhook,
    set_affiliate_settings,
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
