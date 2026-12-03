"""Named referral links: creating them, where they lead and what they count."""
from urllib.parse import parse_qs, urlsplit

import pytest

from api import affiliate
from api.config import Config
from api.db import get_conn
from api.tests.integration.affiliate_helpers import (
    ORDER, campaign_for, client, conversions, link_for, login, post_webhook,
    set_affiliate_settings,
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


def _link_count():
    with get_conn() as conn:
        return conn.execute("SELECT count(*) FROM affiliate_links").fetchone()[0]


REFUSED_LANDING_PATHS = [
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "https://evil.example/x",
    "evil.example",
    "/a\\b",
    "/a/%2e%2e/b",
    "/a/%2E/b",
    "/a%2Fb",
    "/a%2fb",
    "/a%5cb",
    "/a/../b",
    "/a/./b",
    "/..",
    "/a@evil.example",
    "/@evil.example",
    "/a#frag",
    "/a b",
    "/a\tb",
    "/a\x00b",
    "/a\r\nLocation: x",
    "/a%00b",
    "/a%0d%0ab",
    "/a%7fb",
    "/p?x=%0d%0a",
    "/ł",
    "/a%",
    "/a%zz",
    "/" + "a" * 300,
    12,
    ["/a"],
]


@pytest.mark.parametrize("landing_path", REFUSED_LANDING_PATHS)
def test_hostile_or_malformed_landing_path_is_refused_with_nothing_stored(
        enabled, partner_user, call_api, landing_path):
    before = _link_count()
    status, _ = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Campaign", "landing_path": landing_path},
        token=login(call_api, partner_user),
    )
    assert status == 400
    assert _link_count() == before


@pytest.mark.parametrize("name", [
    "a" * 61,
    "",
    "   ",
    "a" + chr(0x202E) + "b",
    "a\x07b",
    None,
    123,
])
def test_invalid_link_name_is_refused_with_nothing_stored(enabled, partner_user, call_api, name):
    before = _link_count()
    status, _ = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": name},
        token=login(call_api, partner_user),
    )
    assert status == 400
    assert _link_count() == before


@pytest.mark.parametrize("name", ["A", "a" * 60])
def test_boundary_link_names_are_accepted(enabled, partner_user, call_api, name):
    status, body = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": name},
        token=login(call_api, partner_user),
    )
    assert status == 201, body
    assert body["name"] == name


def test_duplicate_live_name_in_another_letter_case_is_409(enabled, partner_user, call_api):
    token = login(call_api, partner_user)
    status, _ = call_api("POST", "/api/affiliate/me/links", body={"name": "Newsletter"}, token=token)
    assert status == 201
    before = _link_count()
    status, body = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "NEWSLETTER"}, token=token)
    assert status == 409
    assert body["code"] == "link_name_taken"
    assert _link_count() == before


def test_unknown_field_in_link_create_is_refused(enabled, partner_user, call_api):
    before = _link_count()
    status, _ = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Promo", "url": "https://shop.example.com/promo"},
        token=login(call_api, partner_user),
    )
    assert status == 400
    assert _link_count() == before


def test_default_link_and_named_link_redirect_count_and_attribute_separately(
        admin_user, partner_user):
    set_affiliate_settings(shop_url="https://shop.example.com/shop?utm=default")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    default_link = link_for(partner_user)
    named_link = campaign_for(partner_user, "Pricing", "/pricing?utm=pricing")

    default_resp = client().get(f"/r/{default_link['code']}")
    named_resp = client().get(f"/r/{named_link['code']}")
    assert default_resp.status_code == 302
    assert named_resp.status_code == 302

    default_target = urlsplit(default_resp.headers["Location"])
    named_target = urlsplit(named_resp.headers["Location"])
    assert f"{default_target.scheme}://{default_target.netloc}{default_target.path}" == (
        "https://shop.example.com/shop"
    )
    assert f"{named_target.scheme}://{named_target.netloc}{named_target.path}" == (
        "https://shop.example.com/pricing"
    )
    default_query = parse_qs(default_target.query)
    named_query = parse_qs(named_target.query)
    assert default_query["utm"] == ["default"]
    assert named_query["utm"] == ["pricing"]

    clicks = _clicks()
    assert [c["link_id"] for c in clicks] == [default_link["id"], named_link["id"]]

    r1 = post_webhook(secret, {**ORDER, "order_id": "DEF-1", "ref": default_query["pt_click"][0]})
    r2 = post_webhook(secret, {**ORDER, "order_id": "NAM-1", "ref": named_query["pt_click"][0]})
    assert r1.get_json()["status"] == "pending"
    assert r2.get_json()["status"] == "pending"
    rows = conversions()
    assert [(r["order_id"], r["partner_id"], r["link_id"]) for r in rows] == [
        ("DEF-1", partner_user["id"], default_link["id"]),
        ("NAM-1", partner_user["id"], named_link["id"]),
    ]


def test_the_partners_next_link_is_refused_at_the_limit(
        enabled, admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    partner_token = login(call_api, partner_user)

    status, settings = call_api(
        "PATCH", "/api/affiliate/settings", token=admin_token, body={"max_links": 2},
    )
    assert status == 200 and settings["max_links"] == 2

    status, default_body = call_api("POST", "/api/affiliate/me/link", body={}, token=partner_token)
    assert status == 200 and default_body["link"]["code"]

    status, named = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Newsletter"}, token=partner_token,
    )
    assert status == 201, named

    before = _link_count()
    status, refused = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Blog"}, token=partner_token,
    )
    assert status == 409
    assert refused["code"] == "link_limit_reached"
    assert _link_count() == before

    # Switching a link off frees its slot.
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_links SET revoked_at = now() WHERE id = ?", (named["id"],))
    status, created = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Blog"}, token=partner_token,
    )
    assert status == 201, created


def test_lowering_max_links_keeps_existing_links_live_and_blocks_new_ones(
        enabled, admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    partner_token = login(call_api, partner_user)

    status, _ = call_api(
        "PATCH", "/api/affiliate/settings", token=admin_token, body={"max_links": 2},
    )
    assert status == 200
    status, default_body = call_api("POST", "/api/affiliate/me/link", body={}, token=partner_token)
    assert status == 200
    default_code = default_body["link"]["code"]
    status, named = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter", "landing_path": "/pricing"},
        token=partner_token,
    )
    assert status == 201

    status, lowered = call_api(
        "PATCH", "/api/affiliate/settings", token=admin_token, body={"max_links": 1},
    )
    assert status == 200 and lowered["max_links"] == 1

    with get_conn() as conn:
        revoked = conn.execute(
            "SELECT count(*) FROM affiliate_links WHERE partner_id = ? AND revoked_at IS NOT NULL",
            (partner_user["id"],),
        ).fetchone()[0]
    assert revoked == 0
    assert client().get(f"/r/{default_code}").status_code == 302
    assert client().get(f"/r/{named['code']}").status_code == 302

    before = _link_count()
    status, refused = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Second"}, token=partner_token,
    )
    assert status == 409
    assert refused["code"] == "link_limit_reached"
    assert _link_count() == before
