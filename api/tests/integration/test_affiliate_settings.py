"""Settings › Integrations › Affiliate: who configures it, and the secret shown once."""
import pytest

from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, login, post_webhook, set_affiliate_settings,
)


@pytest.fixture
def admin_token(admin_user, call_api):
    return login(call_api, admin_user)


def test_everything_is_off_by_default(admin_token, call_api):
    status, body = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert status == 200
    assert body["enabled"] is False
    assert body["auto_approve"] is False
    assert (body["cookie_days"], body["auto_approve_days"]) == (30, 14)
    assert body["recurring_months"] == 0
    assert body["max_links"] == 10
    assert body["shop_url"] == ""
    assert body["secret"] is None
    assert body["currency"] == "PLN"
    assert body["webhook_url"] == "http://localhost:8000/api/affiliate/webhook"
    assert "PartnerTypeRef" in body["snippet"]
    assert "window.PartnerTypeRefDays = 30;" in body["snippet"]


def test_review_signals_are_on_by_default(admin_token, call_api):
    status, body = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert status == 200
    assert body["flag_fast_purchase"] is True
    assert body["fast_purchase_seconds"] == 10
    assert body["flag_click_orders"] is True
    assert body["click_orders_limit"] == 3
    assert body["flag_refund_share"] is True
    assert body["refund_share_percent"] == 30
    assert body["refund_share_window"] == 20
    assert body["refund_share_min_orders"] == 5
    assert body["flag_self_referral"] is True


def test_the_administrator_changes_the_settings(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={
        "enabled": True, "shop_url": "https://shop.example.com/", "cookie_days": 45,
        "auto_approve": True, "auto_approve_days": 21})
    assert status == 200
    assert (body["enabled"], body["shop_url"], body["cookie_days"],
            body["auto_approve"], body["auto_approve_days"]) == (
        True, "https://shop.example.com/", 45, True, 21)
    assert "window.PartnerTypeRefDays = 45;" in body["snippet"]


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_nobody_else_configures_it(who, request, admin_user, call_api):
    token = login(call_api, request.getfixturevalue(who))
    for method, path, body in (("GET", "/api/affiliate/settings", None),
                               ("PATCH", "/api/affiliate/settings", {"enabled": True}),
                               ("POST", "/api/affiliate/secret", {}),
                               ("POST", "/api/affiliate/test-event", {})):
        status, _ = call_api(method, path, body=body, token=token)
        assert status == 403, path


@pytest.mark.parametrize("body", [
    {},
    {"enabled": "yes"},
    {"cookie_days": 0},
    {"cookie_days": 366},
    {"cookie_days": True},
    {"auto_approve_days": "14"},
    {"recurring_months": -1},
    {"recurring_months": 61},
    {"recurring_months": True},
    {"recurring_months": False},
    {"recurring_months": "12"},
    {"recurring_months": None},
    {"max_links": 0},
    {"max_links": 101},
    {"max_links": True},
    {"max_links": False},
    {"max_links": "10"},
    {"max_links": None},
    {"max_links": 1.5},
    {"fast_purchase_seconds": 0},
    {"fast_purchase_seconds": 121},
    {"fast_purchase_seconds": True},
    {"fast_purchase_seconds": "10"},
    {"fast_purchase_seconds": None},
    {"fast_purchase_seconds": 1.5},
    {"flag_fast_purchase": "yes"},
    {"flag_fast_purchase": 1},
    {"flag_fast_purchase": None},
    {"click_orders_limit": 1},
    {"click_orders_limit": 51},
    {"click_orders_limit": True},
    {"click_orders_limit": "3"},
    {"click_orders_limit": None},
    {"click_orders_limit": 2.5},
    {"flag_click_orders": "no"},
    {"refund_share_percent": 0},
    {"refund_share_percent": 101},
    {"refund_share_percent": True},
    {"refund_share_percent": "30"},
    {"refund_share_percent": None},
    {"refund_share_percent": 1.5},
    {"refund_share_window": 4},
    {"refund_share_window": 101},
    {"refund_share_window": True},
    {"refund_share_window": "20"},
    {"refund_share_window": None},
    {"refund_share_window": 1.5},
    {"refund_share_min_orders": 0},
    {"refund_share_min_orders": 101},
    {"refund_share_min_orders": True},
    {"refund_share_min_orders": "5"},
    {"refund_share_min_orders": None},
    {"refund_share_min_orders": 1.5},
    {"flag_refund_share": "no"},
    {"currency": "EUR"},
    {"shop_url": "http://shop.example.com/"},
    {"shop_url": "javascript:alert(1)"},
    {"shop_url": "https://user:pass@shop.example.com/"},
    {"shop_url": "https://shop.example.com/#top"},
    {"shop_url": "https:///path"},
    {"shop_url": "https://shop.example.com/a b"},
    {"shop_url": "https://shop.example.com/" + "a" * 500},
])
def test_invalid_settings_are_refused(admin_token, call_api, body):
    status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body=body)
    assert status == 400
    assert response["error"]


@pytest.mark.parametrize("months", [0, 12, 60])
def test_recurring_months_saves_within_bounds_and_is_audited(admin_token, call_api, mocker, months):
    mocker.stopall()
    set_affiliate_settings(recurring_months="1")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"recurring_months": months})
    assert status == 200
    assert body["recurring_months"] == months
    get_status, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert get_status == 200
    assert view["recurring_months"] == months
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_recurring_months'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_recurring_months", str(months))


def _settings_audit_keys():
    with get_conn() as conn:
        return [row["entity_id"] for row in conn.execute(
            "SELECT entity_id FROM audit_log WHERE action = 'affiliate.settings' ORDER BY id"
        ).fetchall()]


def test_only_the_values_that_change_are_audited(admin_token, call_api, mocker):
    mocker.stopall()
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    form = {name: view[name] for name in (
        "shop_url", "cookie_days", "recurring_months", "max_links", "auto_approve",
        "auto_approve_days", "flag_self_referral", "flag_click_orders", "click_orders_limit",
        "flag_refund_share", "refund_share_percent", "refund_share_window",
        "refund_share_min_orders", "flag_fast_purchase", "fast_purchase_seconds")}
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body=form)
    assert status == 200
    assert _settings_audit_keys() == []

    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={**form, "flag_self_referral": False})
    assert status == 200 and body["flag_self_referral"] is False
    assert _settings_audit_keys() == ["affiliate_flag_self_referral"]


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_non_admin_cannot_change_recurring_months(who, request, admin_user, call_api):
    token = login(call_api, request.getfixturevalue(who))
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=token,
                         body={"recurring_months": 12})
    assert status == 403


@pytest.mark.parametrize("limit", [1, 10, 100])
def test_max_links_saves_within_bounds_and_is_audited(admin_token, call_api, mocker, limit):
    mocker.stopall()
    set_affiliate_settings(max_links="2")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"max_links": limit})
    assert status == 200
    assert body["max_links"] == limit
    get_status, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert get_status == 200
    assert view["max_links"] == limit
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_max_links'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_max_links", str(limit))


@pytest.mark.parametrize("seconds", [1, 10, 120])
def test_fast_purchase_seconds_saves_within_bounds_and_is_audited(
        admin_token, call_api, mocker, seconds):
    mocker.stopall()
    set_affiliate_settings(fast_purchase_seconds="2")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"fast_purchase_seconds": seconds})
    assert status == 200
    assert body["fast_purchase_seconds"] == seconds
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["fast_purchase_seconds"] == seconds
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_fast_purchase_seconds'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_fast_purchase_seconds", str(seconds))


@pytest.mark.parametrize("switch", [True, False])
def test_the_fast_purchase_switch_saves_and_is_audited(admin_token, call_api, mocker, switch):
    mocker.stopall()
    set_affiliate_settings(flag_fast_purchase="0" if switch else "1")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"flag_fast_purchase": switch})
    assert status == 200
    assert body["flag_fast_purchase"] is switch
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["flag_fast_purchase"] is switch
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_flag_fast_purchase'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_flag_fast_purchase", "1" if switch else "0")


def test_invalid_fast_purchase_values_leave_the_stored_values_unchanged(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={
        "fast_purchase_seconds": 30, "flag_fast_purchase": False})
    assert status == 200
    assert (body["fast_purchase_seconds"], body["flag_fast_purchase"]) == (30, False)
    for bad in (0, 121, True, False, "10", None, 1.5):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"fast_purchase_seconds": bad})
        assert status == 400, bad
        assert response["error"]
    for bad in ("yes", 1, None, "true"):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"flag_fast_purchase": bad})
        assert status == 400, bad
        assert response["error"]
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert (view["fast_purchase_seconds"], view["flag_fast_purchase"]) == (30, False)


@pytest.mark.parametrize("limit", [2, 3, 50])
def test_click_orders_limit_saves_within_bounds_and_is_audited(
        admin_token, call_api, mocker, limit):
    mocker.stopall()
    set_affiliate_settings(click_orders_limit="4")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"click_orders_limit": limit})
    assert status == 200
    assert body["click_orders_limit"] == limit
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["click_orders_limit"] == limit
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_click_orders_limit'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_click_orders_limit", str(limit))


@pytest.mark.parametrize("switch", [True, False])
def test_the_click_orders_switch_saves_and_is_audited(admin_token, call_api, mocker, switch):
    mocker.stopall()
    set_affiliate_settings(flag_click_orders="0" if switch else "1")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"flag_click_orders": switch})
    assert status == 200
    assert body["flag_click_orders"] is switch
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["flag_click_orders"] is switch
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_flag_click_orders'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None and entry["detail"] == ("1" if switch else "0")


def test_invalid_click_orders_values_leave_the_stored_values_unchanged(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={
        "click_orders_limit": 7, "flag_click_orders": False})
    assert status == 200
    assert (body["click_orders_limit"], body["flag_click_orders"]) == (7, False)
    for bad in (1, 51, True, False, "3", None, 2.5):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"click_orders_limit": bad})
        assert status == 400, bad
        assert response["error"]
    for bad in ("no", 1, None, "true"):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"flag_click_orders": bad})
        assert status == 400, bad
        assert response["error"]
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert (view["click_orders_limit"], view["flag_click_orders"]) == (7, False)


@pytest.mark.parametrize("field, low, high", [
    ("refund_share_percent", 1, 100),
    ("refund_share_window", 5, 100),
    ("refund_share_min_orders", 1, 100),
])
@pytest.mark.parametrize("edge", ["low", "high"])
def test_refund_share_numbers_save_within_bounds_and_are_audited(
        admin_token, call_api, mocker, field, low, high, edge):
    mocker.stopall()
    value = low if edge == "low" else high
    # The minimum of orders reaches its top only with as many recent orders counted.
    sent = {field: value}
    if field == "refund_share_min_orders":
        sent["refund_share_window"] = high
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body=sent)
    assert status == 200
    assert body[field] == value
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view[field] == value
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings' AND entity_id = ?
                ORDER BY id DESC LIMIT 1""", (f"affiliate_{field}",),
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", f"affiliate_{field}", str(value))


@pytest.mark.parametrize("switch", [True, False])
def test_the_refund_share_switch_saves_and_is_audited(admin_token, call_api, mocker, switch):
    mocker.stopall()
    set_affiliate_settings(flag_refund_share="0" if switch else "1")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"flag_refund_share": switch})
    assert status == 200
    assert body["flag_refund_share"] is switch
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["flag_refund_share"] is switch
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_flag_refund_share'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None and entry["detail"] == ("1" if switch else "0")


def test_invalid_refund_share_values_leave_the_stored_values_unchanged(admin_token, call_api):
    stored = {"refund_share_percent": 45, "refund_share_window": 30,
              "refund_share_min_orders": 8, "flag_refund_share": False}
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body=stored)
    assert status == 200
    assert {name: body[name] for name in stored} == stored
    refused = {
        "refund_share_percent": (0, 101, True, False, "30", None, 1.5),
        "refund_share_window": (0, 4, 101, True, "20", None, 1.5),
        "refund_share_min_orders": (0, 101, True, "5", None, 1.5),
        "flag_refund_share": ("no", 1, None, "true"),
    }
    for name, bad_values in refused.items():
        for bad in bad_values:
            status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                        body={name: bad})
            assert status == 400, (name, bad)
            assert response["error"]
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert {name: view[name] for name in stored} == stored


def test_the_minimum_of_orders_may_reach_the_recent_orders_counted(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={
        "refund_share_window": 20, "refund_share_min_orders": 20})
    assert status == 200
    assert (body["refund_share_window"], body["refund_share_min_orders"]) == (20, 20)


@pytest.mark.parametrize("sent", [
    {"refund_share_min_orders": 21},
    {"refund_share_window": 19},
    {"refund_share_window": 10, "refund_share_min_orders": 11},
])
def test_a_minimum_of_orders_above_the_recent_orders_counted_is_refused(
        admin_token, call_api, sent):
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={
        "refund_share_window": 20, "refund_share_min_orders": 20})
    assert status == 200
    status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                body=sent)
    assert status == 400
    assert response["error"].startswith("Minimalna liczba zamówień może wynosić najwyżej")
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert (view["refund_share_window"], view["refund_share_min_orders"]) == (20, 20)


def test_the_minimum_of_orders_message_exists_in_polish():
    from api.i18n import t, use_language
    with use_language("pl"):
        assert t("The minimum number of orders can be at most the number of recent orders "
                 "counted ({max}).", max=20) == (
            "Minimalna liczba zamówień może wynosić najwyżej tyle, ile ostatnich zamówień "
            "jest branych pod uwagę (20).")


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_non_admin_cannot_change_the_fast_purchase_settings(who, request, admin_user, call_api):
    token = login(call_api, request.getfixturevalue(who))
    for body in ({"fast_purchase_seconds": 5}, {"flag_fast_purchase": False}):
        status, _ = call_api("PATCH", "/api/affiliate/settings", token=token, body=body)
        assert status == 403


def test_invalid_max_links_leaves_stored_value_unchanged(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"max_links": 7})
    assert status == 200 and body["max_links"] == 7
    for bad in (0, 101, True, False, "10", None, 1.5):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"max_links": bad})
        assert status == 400, bad
        assert response["error"]
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["max_links"] == 7


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_non_admin_cannot_change_max_links(who, request, admin_user, call_api):
    token = login(call_api, request.getfixturevalue(who))
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=token,
                         body={"max_links": 5})
    assert status == 403


def test_a_local_shop_may_use_plain_http(admin_token, call_api):
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"shop_url": "http://localhost:3000/"})
    assert status == 200 and body["shop_url"] == "http://localhost:3000/"


def test_the_secret_is_shown_once_and_rotating_it_stops_the_old_one(admin_token, call_api):
    call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={"enabled": True})
    status, created = call_api("POST", "/api/affiliate/secret", body={}, token=admin_token)
    assert status == 200
    secret = created["secret"]
    assert secret.startswith("ptw_") and len(secret) > 40
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["secret"]["fingerprint"] == created["fingerprint"]
    assert secret not in str(view)
    assert post_webhook(secret, ORDER).status_code == 200
    _, rotated = call_api("POST", "/api/affiliate/secret", body={}, token=admin_token)
    assert rotated["secret"] != secret
    assert post_webhook(secret, {**ORDER, "order_id": "B-2"}).status_code == 401
    assert post_webhook(rotated["secret"], {**ORDER, "order_id": "B-2"}).status_code == 200


def test_the_test_event_runs_the_real_webhook(admin_token, call_api):
    status, body = call_api("POST", "/api/affiliate/test-event", body={}, token=admin_token)
    assert status == 409 and body["code"] == "no_secret"
    _, created = call_api("POST", "/api/affiliate/secret", body={}, token=admin_token)
    # The guide tests the connection before switching the programme on.
    _, body = call_api("POST", "/api/affiliate/test-event", body={}, token=admin_token)
    assert body == {"ok": True, "status": 200, "response": {"status": "ok"}}
    # The shop's own requests still meet a closed door until then.
    assert post_webhook(created["secret"], {"event": "ping"}).status_code == 404
    call_api("PATCH", "/api/affiliate/settings", token=admin_token, body={"enabled": True})
    _, body = call_api("POST", "/api/affiliate/test-event", body={}, token=admin_token)
    assert body == {"ok": True, "status": 200, "response": {"status": "ok"}}
    with get_conn() as conn:
        assert conn.execute("SELECT count(*) AS n FROM affiliate_conversions").fetchone()["n"] == 0


def test_settings_changes_are_audited(admin_token, call_api, mocker):
    log = mocker.patch("api.audit.log")
    call_api("PATCH", "/api/affiliate/settings", token=admin_token,
             body={"enabled": True, "cookie_days": 10})
    actions = [call.args[1] for call in log.call_args_list]
    assert actions.count("affiliate.settings") == 2


@pytest.mark.parametrize("switch", [True, False])
def test_the_self_referral_switch_saves_and_is_audited(admin_token, call_api, mocker, switch):
    mocker.stopall()
    set_affiliate_settings(flag_self_referral="0" if switch else "1")
    status, body = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                            body={"flag_self_referral": switch})
    assert status == 200
    assert body["flag_self_referral"] is switch
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["flag_self_referral"] is switch
    with get_conn() as conn:
        entry = conn.execute(
            """SELECT action, entity, entity_id, detail FROM audit_log
                WHERE action = 'affiliate.settings'
                  AND entity_id = 'affiliate_flag_self_referral'
                ORDER BY id DESC LIMIT 1""",
        ).fetchone()
    assert entry is not None
    assert (entry["action"], entry["entity"], entry["entity_id"], entry["detail"]) == (
        "affiliate.settings", "settings", "affiliate_flag_self_referral", "1" if switch else "0")


def test_invalid_self_referral_values_leave_the_stored_value_unchanged(admin_token, call_api):
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                         body={"flag_self_referral": False})
    assert status == 200
    for bad in ("yes", 1, None, "true"):
        status, response = call_api("PATCH", "/api/affiliate/settings", token=admin_token,
                                    body={"flag_self_referral": bad})
        assert status == 400, bad
        assert response["error"]
    _, view = call_api("GET", "/api/affiliate/settings", token=admin_token)
    assert view["flag_self_referral"] is False


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_non_admin_cannot_change_the_self_referral_switch(who, request, admin_user, call_api):
    token = login(call_api, request.getfixturevalue(who))
    status, _ = call_api("PATCH", "/api/affiliate/settings", token=token,
                         body={"flag_self_referral": False})
    assert status == 403
