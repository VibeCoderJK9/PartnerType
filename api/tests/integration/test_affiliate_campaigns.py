"""Named referral links: creating them, where they lead and what they count."""
from urllib.parse import parse_qs, urlsplit

import pytest

from api.config import Config
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    client, login, set_affiliate_settings,
)

SHOP = "https://shop.example.com/"


@pytest.fixture
def enabled(admin_user):
    set_affiliate_settings(shop_url=SHOP)


def _clicks():
    with get_conn() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT * FROM affiliate_clicks ORDER BY id").fetchall()]


def test_a_named_link_lands_on_its_page_of_the_shop(enabled, partner_user, call_api):
    token = login(call_api, partner_user)
    status, body = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": " Newsletter ", "landing_path": "/pricing?utm_source=newsletter"},
        token=token,
    )
    assert status == 201, body
    code = body["code"]
    assert len(code) == 10 and code.isalnum() and code.islower()
    assert body["url"] == f"{Config.load().base_url}/r/{code}"
    assert body["name"] == "Newsletter"
    assert body["is_default"] is False
    assert body["landing_path"] == "/pricing?utm_source=newsletter"
    assert body["partner_id"] == partner_user["id"]
    assert body["status"] == "live"
    assert body["created_at"]
    assert body["revoked_at"] is None

    with get_conn() as conn:
        row = conn.execute(
            "SELECT created_by FROM affiliate_links WHERE id = ?", (body["id"],)
        ).fetchone()
    assert row["created_by"] == partner_user["id"]

    response = client().get(f"/r/{code}")
    assert response.status_code == 302
    assert response.headers["Cache-Control"] == "no-store"
    target = urlsplit(response.headers["Location"])
    assert f"{target.scheme}://{target.netloc}{target.path}" == "https://shop.example.com/pricing"
    [click] = _clicks()
    assert click["link_id"] == body["id"]
    assert click["partner_id"] == partner_user["id"]
    assert parse_qs(target.query) == {
        "utm_source": ["newsletter"],
        "pt_ref": [code],
        "pt_click": [click["click_id"]],
    }


@pytest.mark.parametrize("payload", [
    {"name": "Main campaign"},
    {"name": "Blank landing", "landing_path": ""},
])
def test_a_named_link_without_landing_path_uses_the_configured_shop_address(
        admin_user, partner_user, call_api, payload):
    set_affiliate_settings(shop_url="https://shop.example.com/offer?utm_medium=affiliate")
    token = login(call_api, partner_user)
    status, body = call_api("POST", "/api/affiliate/me/links", body=payload, token=token)
    assert status == 201, body
    assert body["landing_path"] is None

    response = client().get(f"/r/{body['code']}")
    assert response.status_code == 302
    target = urlsplit(response.headers["Location"])
    assert f"{target.scheme}://{target.netloc}{target.path}" == "https://shop.example.com/offer"
    [click] = _clicks()
    assert click["link_id"] == body["id"]
    assert parse_qs(target.query) == {
        "utm_medium": ["affiliate"],
        "pt_ref": [body["code"]],
        "pt_click": [click["click_id"]],
    }


def test_named_link_cannot_be_created_while_the_programme_is_off(
        admin_user, partner_user, call_api):
    status, body = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter"},
        token=login(call_api, partner_user),
    )
    assert status == 404
    assert body["code"] == "affiliate_disabled"


@pytest.mark.parametrize("who", ["admin_user", "manager_user"])
def test_staff_cannot_use_the_partner_link_create_endpoint(enabled, who, request, call_api):
    user = request.getfixturevalue(who)
    status, _ = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter"},
        token=login(call_api, user),
    )
    assert status == 403


def test_signed_out_cannot_create_a_named_link(enabled, call_api):
    status, _ = call_api("POST", "/api/affiliate/me/links", body={"name": "Newsletter"})
    assert status == 401
