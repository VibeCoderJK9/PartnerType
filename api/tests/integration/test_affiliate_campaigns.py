"""Named referral links: creating them, where they lead and what they count."""
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import threading
from urllib.parse import parse_qs, urlsplit

import pytest

from api import affiliate, leads
from api.config import Config
from api.db import get_conn
from api.postgres import user_context
from api.tests.integration.affiliate_helpers import (
    ORDER, campaign_for, client, conversions, coupon_for, link_for, login,
    post_webhook, set_affiliate_settings,
)

SHOP = "https://shop.example.com/"
ADMIN_LINKS = "/api/affiliate/links"
CHOOSE_PARTNER = "Wybierz aktywnego partnera."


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
    chr(0x200B),
    "Newsletter" + chr(0x200B),
    chr(0xFEFF) + "Promo",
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


@pytest.fixture
def observer_token(call_api, admin_user):
    admin_token = login(call_api, admin_user)
    status, body = call_api("POST", "/api/users", token=admin_token, body={
        "name": "Test Obserwator", "email": "obserwator-links@test.pl",
        "password": "ObserwatorPass123!", "company": "PartnerType", "role": "observer"})
    assert status == 201, body
    _, session = call_api("POST", "/api/auth/login", body={
        "email": "obserwator-links@test.pl", "password": "ObserwatorPass123!",
        "role": "observer"})
    return session["token"]


def test_admin_creates_a_named_link_for_a_partner_even_when_programme_is_off(
        admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    status, body = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_user["id"], "name": " Fair 2027 ", "landing_path": "/fair"},
    )
    assert status == 201, body
    code = body["code"]
    assert len(code) == 10 and code.isalnum() and code.islower()
    assert body["url"] == f"{Config.load().base_url}/r/{code}"
    assert body["name"] == "Fair 2027"
    assert body["is_default"] is False
    assert body["landing_path"] == "/fair"
    assert body["partner_id"] == partner_user["id"]
    assert body["status"] == "live"
    assert body["created_at"]
    assert body["revoked_at"] is None
    with get_conn() as conn:
        stored = conn.execute(
            "SELECT created_by FROM affiliate_links WHERE id = ?", (body["id"],)
        ).fetchone()
    assert stored["created_by"] == admin_user["id"]


def test_admin_created_link_counts_toward_the_partners_limit(
        enabled, admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    partner_token = login(call_api, partner_user)
    assert call_api(
        "PATCH", "/api/affiliate/settings", token=admin_token, body={"max_links": 2},
    )[0] == 200
    assert call_api("POST", "/api/affiliate/me/link", body={}, token=partner_token)[0] == 200
    status, admin_link = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_user["id"], "name": "Fair 2027"},
    )
    assert status == 201, admin_link

    before = _link_count()
    status, partner_refused = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Own"}, token=partner_token,
    )
    assert (status, partner_refused["code"]) == (409, "link_limit_reached")
    status, admin_refused = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_user["id"], "name": "Another"},
    )
    assert (status, admin_refused["code"]) == (409, "link_limit_reached")
    assert _link_count() == before


@pytest.mark.parametrize("partner_id", [True, "5", 0, -1, 99999, None, 1.5])
def test_admin_link_create_refuses_bad_partner_id_with_nothing_stored(
        admin_user, call_api, partner_id):
    admin_token = login(call_api, admin_user)
    before = _link_count()
    status, body = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_id, "name": "Fair 2027"},
    )
    assert (status, body["error"]) == (400, CHOOSE_PARTNER)
    assert _link_count() == before


def test_admin_link_create_refuses_missing_partner_id_and_non_active_partners(
        admin_user, manager_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    before = _link_count()

    status, body = call_api("POST", ADMIN_LINKS, token=admin_token, body={"name": "Fair 2027"})
    assert (status, body["error"]) == (400, CHOOSE_PARTNER)

    for other in (admin_user, manager_user):
        status, body = call_api(
            "POST", ADMIN_LINKS, token=admin_token,
            body={"partner_id": other["id"], "name": "Fair 2027"},
        )
        assert (status, body["error"]) == (400, CHOOSE_PARTNER)

    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    status, body = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_user["id"], "name": "Fair 2027"},
    )
    assert (status, body["error"]) == (400, CHOOSE_PARTNER)
    assert _link_count() == before


def test_admin_link_create_refuses_unknown_field_invalid_values_and_duplicate_name(
        admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    pid = partner_user["id"]

    before = _link_count()
    status, _ = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": pid, "name": "Fair", "note": "extra"},
    )
    assert status == 400
    status, _ = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": pid, "name": "   "},
    )
    assert status == 400
    status, _ = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": pid, "name": "Fair", "landing_path": "//evil.example"},
    )
    assert status == 400
    assert _link_count() == before

    status, created = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": pid, "name": "Fair 2027"},
    )
    assert status == 201, created
    before_dup = _link_count()
    status, dup = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": pid, "name": "FAIR 2027"},
    )
    assert (status, dup["code"]) == (409, "link_name_taken")
    assert _link_count() == before_dup


@pytest.mark.parametrize("who", ["manager_user", "partner_user", "observer"])
def test_only_the_administrator_creates_links_for_partners(
        who, request, admin_user, partner_user, partner_user_bronze, call_api):
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    before = _link_count()
    status, _ = call_api(
        "POST", ADMIN_LINKS, token=token,
        body={"partner_id": partner_user_bronze["id"], "name": "Fair 2027"},
    )
    assert status == 403
    assert _link_count() == before


def test_signed_out_cannot_call_admin_link_create(partner_user, call_api):
    before = _link_count()
    status, _ = call_api(
        "POST", ADMIN_LINKS,
        body={"partner_id": partner_user["id"], "name": "Fair 2027"},
    )
    assert status == 401
    assert _link_count() == before


def test_direct_admin_create_link_refuses_non_admin_callers(
        manager_user, partner_user, partner_user_bronze):
    before = _link_count()
    for caller in (manager_user, partner_user):
        with user_context(caller), pytest.raises(PermissionError):
            affiliate.create_link(
                caller, {"name": "Direct"}, partner_id=partner_user_bronze["id"],
            )
    assert _link_count() == before


def test_concurrent_creates_at_limit_minus_one_store_only_one_link(
        enabled, admin_user, partner_user):
    with user_context(admin_user):
        affiliate.update_settings(admin_user, {"max_links": 3})
    link_for(partner_user)
    campaign_for(partner_user, "Existing")

    barrier = threading.Barrier(2)

    def attempt(name):
        with user_context(partner_user):
            barrier.wait(timeout=5)
            try:
                return ("ok", affiliate.create_link(partner_user, {"name": name}))
            except affiliate.AffiliateError as exc:
                return ("err", exc.status, exc.code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, ("Race A", "Race B")))

    created = [r for r in results if r[0] == "ok"]
    refused = [r for r in results if r[0] == "err"]
    assert len(created) == 1
    assert refused == [("err", 409, "link_limit_reached")]
    with get_conn() as conn:
        live = conn.execute(
            "SELECT count(*) FROM affiliate_links WHERE partner_id = ? AND revoked_at IS NULL",
            (partner_user["id"],),
        ).fetchone()[0]
    assert live == 3


def test_row_cap_blocks_named_link_creates_even_when_rows_are_switched_off(
        enabled, admin_user, partner_user, call_api, monkeypatch):
    monkeypatch.setattr(affiliate, "MAX_LINK_ROWS", 3)
    first = campaign_for(partner_user, "One")
    second = campaign_for(partner_user, "Two")
    campaign_for(partner_user, "Three")
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_links SET revoked_at = now() WHERE id IN (?, ?)",
            (first["id"], second["id"]),
        )

    before = _link_count()
    assert before == 3
    status, body = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Four"},
        token=login(call_api, partner_user),
    )
    assert (status, body["code"]) == (409, "link_rows_exhausted")
    status, body = call_api(
        "POST", ADMIN_LINKS,
        body={"partner_id": partner_user["id"], "name": "Four"},
        token=login(call_api, admin_user),
    )
    assert (status, body["code"]) == (409, "link_rows_exhausted")
    assert _link_count() == before


def test_row_cap_bounds_new_default_link_while_live_default_keeps_returning(
        enabled, partner_user, partner_user_bronze, call_api, monkeypatch):
    monkeypatch.setattr(affiliate, "MAX_LINK_ROWS", 3)

    # Partner with three switched-off rows and no live default cannot draw a new default.
    link_for(partner_user)
    campaign_for(partner_user, "One")
    campaign_for(partner_user, "Two")
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_links SET revoked_at = now() WHERE partner_id = ?",
            (partner_user["id"],),
        )
    before_a = _link_count()
    status, refused = call_api(
        "POST", "/api/affiliate/me/link", body={}, token=login(call_api, partner_user),
    )
    assert (status, refused["code"]) == (409, "link_rows_exhausted")
    assert _link_count() == before_a

    # Partner with a live default plus two switched-off rows still gets the same default (200).
    bronze_token = login(call_api, partner_user_bronze)
    status, initial = call_api("POST", "/api/affiliate/me/link", body={}, token=bronze_token)
    assert status == 200
    default_code = initial["link"]["code"]
    first_b = campaign_for(partner_user_bronze, "One")
    second_b = campaign_for(partner_user_bronze, "Two")
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_links SET revoked_at = now() WHERE id IN (?, ?)",
            (first_b["id"], second_b["id"]),
        )
    before_b = _link_count()
    status, again = call_api("POST", "/api/affiliate/me/link", body={}, token=bronze_token)
    assert status == 200
    assert again["link"]["code"] == default_code
    assert _link_count() == before_b


def test_partner_and_admin_link_creation_are_audited(
        enabled, admin_user, partner_user, call_api, mocker):
    mocker.stopall()
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)

    status, partner_link = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter"},
        token=partner_token,
    )
    assert status == 201, partner_link

    status, admin_link = call_api(
        "POST", ADMIN_LINKS,
        body={"partner_id": partner_user["id"], "name": "Fair 2027"},
        token=admin_token,
    )
    assert status == 201, admin_link

    with get_conn() as conn:
        entries = conn.execute(
            """SELECT action, entity, entity_id, user_id, detail
                 FROM audit_log
                WHERE action = 'affiliate.link_create'
                ORDER BY id""",
        ).fetchall()

    assert [(e["entity"], e["entity_id"], e["user_id"], e["detail"]) for e in entries] == [
        ("affiliate_link", str(partner_link["id"]), partner_user["id"],
         f"{partner_link['code']} → {partner_user['id']}"),
        ("affiliate_link", str(admin_link["id"]), admin_user["id"],
         f"{admin_link['code']} → {partner_user['id']}"),
    ]
    for entry in entries:
        assert "Newsletter" not in entry["detail"]
        assert "Fair 2027" not in entry["detail"]


PREVIEW_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
MAIN_LINK_REFUSED = "Link główny działa przez cały czas udziału partnera w programie."


def test_a_partner_switches_off_his_link_and_its_history_stays(
        admin_user, partner_user, call_api):
    set_affiliate_settings(shop_url=SHOP, recurring_months="12")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    token = login(call_api, partner_user)

    status, created = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter", "landing_path": "/pricing"},
        token=token,
    )
    assert status == 201, created
    link_id, code = created["id"], created["code"]

    visit = client().get(f"/r/{code}")
    assert visit.status_code == 302
    assert len(_clicks()) == 1
    assert _clicks()[0]["link_id"] == link_id

    order_resp = post_webhook(secret, {
        **ORDER, "order_id": "SW-1", "ref": code, "subscription_id": "sub-sw-1",
    })
    assert order_resp.status_code == 200
    assert order_resp.get_json()["status"] == "pending"

    status, revoked = call_api(
        "POST", f"/api/affiliate/me/links/{link_id}/revoke", body={}, token=token,
    )
    assert status == 200, revoked
    assert revoked["id"] == link_id
    assert revoked["code"] == code
    assert revoked["name"] == "Newsletter"
    assert revoked["status"] == "revoked"
    assert revoked["revoked_at"]

    app = client()
    assert app.get(f"/r/{code}").status_code == 404
    assert app.get(f"/r/{code}", headers={"User-Agent": PREVIEW_UA}).status_code == 404
    assert app.head(f"/r/{code}").status_code == 404
    assert len(_clicks()) == 1
    assert _clicks()[0]["link_id"] == link_id

    [conv] = conversions()
    assert conv["link_id"] == link_id
    assert conv["status"] == "pending"
    with get_conn() as conn:
        sub = conn.execute(
            "SELECT link_id FROM affiliate_subscriptions WHERE subscription_id = 'sub-sw-1'",
        ).fetchone()
    assert sub["link_id"] == link_id


def test_partner_revoke_is_one_way_and_refuses_bad_foreign_and_missing_ids(
        enabled, partner_user, partner_user_bronze, call_api):
    token = login(call_api, partner_user)
    own = campaign_for(partner_user, "Newsletter")
    foreign = campaign_for(partner_user_bronze, "Foreign")

    status, first = call_api(
        "POST", f"/api/affiliate/me/links/{own['id']}/revoke", body={}, token=token,
    )
    assert status == 200, first

    status, again = call_api(
        "POST", f"/api/affiliate/me/links/{own['id']}/revoke", body={}, token=token,
    )
    assert (status, again["code"]) == (409, "already_revoked")

    non_numeric = client().post(
        "/api/affiliate/me/links/abc/revoke",
        json={},
        headers={"Origin": "http://localhost:8000", "Cookie": f"ph_test_test_session={token}"},
    )
    assert non_numeric.status_code == 404

    status, zero = call_api("POST", "/api/affiliate/me/links/0/revoke", body={}, token=token)
    assert status == 400
    assert zero["error"] == "Nieprawidłowy link."

    with user_context(partner_user), pytest.raises(ValueError):
        affiliate.revoke_link(partner_user, "abc", own=True)
    with user_context(partner_user), pytest.raises(ValueError):
        affiliate.revoke_link(partner_user, 0, own=True)

    status, foreign_resp = call_api(
        "POST", f"/api/affiliate/me/links/{foreign['id']}/revoke", body={}, token=token,
    )
    assert (status, foreign_resp["code"]) == (404, "not_found")
    assert client().get(f"/r/{foreign['code']}").status_code == 302
    with get_conn() as conn:
        foreign_row = conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (foreign["id"],),
        ).fetchone()
    assert foreign_row["revoked_at"] is None

    status, missing = call_api(
        "POST", "/api/affiliate/me/links/999999/revoke", body={}, token=token,
    )
    assert (status, missing["code"]) == (404, "not_found")
    assert foreign_resp == missing


def test_partner_cannot_switch_off_default_link(enabled, partner_user, call_api):
    token = login(call_api, partner_user)
    status, summary = call_api("POST", "/api/affiliate/me/link", body={}, token=token)
    assert status == 200
    default_id = summary["link"]["id"]
    default_code = summary["link"]["code"]

    status, refused = call_api(
        "POST", f"/api/affiliate/me/links/{default_id}/revoke", body={}, token=token,
    )
    assert (status, refused["code"]) == (409, "default_link")
    assert refused["error"] == MAIN_LINK_REFUSED

    assert client().get(f"/r/{default_code}").status_code == 302
    with get_conn() as conn:
        row = conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (default_id,),
        ).fetchone()
    assert row["revoked_at"] is None


def test_switching_off_a_named_link_frees_the_slot_at_the_limit(
        enabled, admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    partner_token = login(call_api, partner_user)

    assert call_api(
        "PATCH", "/api/affiliate/settings", token=admin_token, body={"max_links": 2},
    )[0] == 200
    assert call_api("POST", "/api/affiliate/me/link", body={}, token=partner_token)[0] == 200
    status, first = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Newsletter"}, token=partner_token,
    )
    assert status == 201, first

    status, blocked = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Blog"}, token=partner_token,
    )
    assert (status, blocked["code"]) == (409, "link_limit_reached")

    status, revoked = call_api(
        "POST", f"/api/affiliate/me/links/{first['id']}/revoke", body={}, token=partner_token,
    )
    assert status == 200, revoked

    status, replacement = call_api(
        "POST", "/api/affiliate/me/links", body={"name": "Blog"}, token=partner_token,
    )
    assert status == 201, replacement
    assert replacement["name"] == "Blog"


@pytest.mark.parametrize("who", ["admin_user", "manager_user", "observer"])
def test_non_partner_cannot_use_partner_link_revoke_endpoint(
        enabled, who, request, partner_user, call_api):
    own = campaign_for(partner_user, "Newsletter")
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    status, _ = call_api(
        "POST", f"/api/affiliate/me/links/{own['id']}/revoke", body={}, token=token,
    )
    assert status == 403
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (own["id"],),
        ).fetchone()["revoked_at"] is None


def test_signed_out_cannot_use_partner_link_revoke_endpoint(enabled, partner_user, call_api):
    own = campaign_for(partner_user, "Newsletter")
    status, _ = call_api("POST", f"/api/affiliate/me/links/{own['id']}/revoke", body={})
    assert status == 401
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (own["id"],),
        ).fetchone()["revoked_at"] is None


def test_admin_switches_off_any_partners_named_link_and_refuses_repeat_missing_and_default(
        enabled, admin_user, partner_user, call_api):
    admin_token = login(call_api, admin_user)
    default_link = link_for(partner_user)
    named = campaign_for(partner_user, "Fair 2027", "/fair")

    status, revoked = call_api(
        "POST", f"{ADMIN_LINKS}/{named['id']}/revoke", body={}, token=admin_token,
    )
    assert status == 200, revoked
    assert revoked["id"] == named["id"]
    assert revoked["code"] == named["code"]
    assert revoked["name"] == "Fair 2027"
    assert revoked["status"] == "revoked"
    assert revoked["revoked_at"]
    assert client().get(f"/r/{named['code']}").status_code == 404

    status, again = call_api(
        "POST", f"{ADMIN_LINKS}/{named['id']}/revoke", body={}, token=admin_token,
    )
    assert (status, again["code"]) == (409, "already_revoked")

    status, missing = call_api(
        "POST", f"{ADMIN_LINKS}/999999/revoke", body={}, token=admin_token,
    )
    assert (status, missing["code"]) == (404, "not_found")

    status, zero = call_api("POST", f"{ADMIN_LINKS}/0/revoke", body={}, token=admin_token)
    assert status == 400
    assert zero["error"] == "Nieprawidłowy link."

    non_numeric = client().post(
        f"{ADMIN_LINKS}/abc/revoke",
        json={},
        headers={"Origin": "http://localhost:8000", "Cookie": f"ph_test_test_session={admin_token}"},
    )
    assert non_numeric.status_code == 404

    status, default_refused = call_api(
        "POST", f"{ADMIN_LINKS}/{default_link['id']}/revoke", body={}, token=admin_token,
    )
    assert (status, default_refused["code"]) == (409, "default_link")
    assert default_refused["error"] == MAIN_LINK_REFUSED
    assert client().get(f"/r/{default_link['code']}").status_code == 302
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (default_link["id"],),
        ).fetchone()["revoked_at"] is None


@pytest.mark.parametrize("who", ["manager_user", "partner_user", "observer"])
def test_only_the_administrator_switches_off_links_on_admin_route(
        enabled, who, request, partner_user_bronze, call_api):
    named = campaign_for(partner_user_bronze, "Fair 2027")
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    status, _ = call_api(
        "POST", f"{ADMIN_LINKS}/{named['id']}/revoke", body={}, token=token,
    )
    assert status == 403
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (named["id"],),
        ).fetchone()["revoked_at"] is None


def test_signed_out_and_direct_non_admin_cannot_revoke_via_admin_path(
        enabled, manager_user, partner_user, partner_user_bronze, call_api):
    named = campaign_for(partner_user_bronze, "Fair 2027")
    status, _ = call_api("POST", f"{ADMIN_LINKS}/{named['id']}/revoke", body={})
    assert status == 401
    for caller in (manager_user, partner_user):
        with user_context(caller), pytest.raises(PermissionError):
            affiliate.revoke_link(caller, named["id"])
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (named["id"],),
        ).fetchone()["revoked_at"] is None


def test_partner_and_admin_link_switch_off_are_audited(
        enabled, admin_user, partner_user, call_api, mocker):
    mocker.stopall()
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)
    first = campaign_for(partner_user, "Newsletter")
    second = campaign_for(partner_user, "Fair 2027")

    status, _ = call_api(
        "POST", f"/api/affiliate/me/links/{first['id']}/revoke", body={}, token=partner_token,
    )
    assert status == 200
    status, _ = call_api(
        "POST", f"{ADMIN_LINKS}/{second['id']}/revoke", body={}, token=admin_token,
    )
    assert status == 200

    with get_conn() as conn:
        entries = conn.execute(
            """SELECT action, entity, entity_id, user_id, detail
                 FROM audit_log
                WHERE action = 'affiliate.link_revoke'
                ORDER BY id""",
        ).fetchall()

    assert [(e["entity"], e["entity_id"], e["user_id"], e["detail"]) for e in entries] == [
        ("affiliate_link", str(first["id"]), partner_user["id"], first["code"]),
        ("affiliate_link", str(second["id"]), admin_user["id"], second["code"]),
    ]


def test_gdpr_export_lists_link_names_and_paths_and_erasure_blanks_them(
        enabled, admin_user, partner_user, partner_user_bronze, call_api):
    from api import gdpr

    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)
    default_link = link_for(partner_user)
    live_named = campaign_for(partner_user, "Newsletter", "/pricing?utm=nl")
    revoked_named = campaign_for(partner_user, "Winter", "/winter")
    other_link = campaign_for(partner_user_bronze, "Bronze", "/bronze")

    status, _ = call_api(
        "POST", f"/api/affiliate/me/links/{revoked_named['id']}/revoke",
        body={}, token=partner_token,
    )
    assert status == 200
    with get_conn() as conn:
        earlier_revoked_at = conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (revoked_named["id"],),
        ).fetchone()["revoked_at"]

    order_resp = post_webhook(secret, {**ORDER, "order_id": "GDPR-LINK-1", "ref": live_named["code"]})
    assert order_resp.status_code == 200
    assert order_resp.get_json()["status"] == "pending"

    document = gdpr.export_person(partner_user["email"], admin_user)
    exported = document["affiliate_links"]
    expected_keys = {"id", "code", "name", "landing_path", "created_at", "revoked_at"}
    assert [set(item) for item in exported] == [expected_keys, expected_keys, expected_keys]
    assert [(item["id"], item["code"], item["name"], item["landing_path"], item["revoked_at"] is not None)
            for item in exported] == [
        (default_link["id"], default_link["code"], None, None, False),
        (live_named["id"], live_named["code"], "Newsletter", "/pricing?utm=nl", False),
        (revoked_named["id"], revoked_named["code"], "Winter", "/winter", True),
    ]
    assert other_link["id"] not in {item["id"] for item in exported}

    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)

    with get_conn() as conn:
        erased_rows = conn.execute(
            """SELECT id, name, landing_path, revoked_at
                 FROM affiliate_links
                WHERE partner_id = ?
                ORDER BY id""",
            (partner_user["id"],),
        ).fetchall()
        other_row = conn.execute(
            "SELECT name, landing_path, revoked_at FROM affiliate_links WHERE id = ?",
            (other_link["id"],),
        ).fetchone()

    assert len(erased_rows) == 3
    for row in erased_rows:
        assert row["revoked_at"] is not None
        assert row["name"] is None
        assert row["landing_path"] is None
    assert erased_rows[2]["revoked_at"] == earlier_revoked_at

    assert other_row["name"] == "Bronze"
    assert other_row["landing_path"] == "/bronze"
    assert other_row["revoked_at"] is None

    [conv] = conversions()
    assert conv["order_id"] == "GDPR-LINK-1"
    assert conv["link_id"] == live_named["id"]


def test_order_from_revoked_links_click_is_unattributed_while_live_link_attributes(
        enabled, admin_user, partner_user, call_api):
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)
    stopped = campaign_for(partner_user, "Spring", "/spring")
    still_live = campaign_for(partner_user, "Summer", "/summer")

    visit = client().get(f"/r/{stopped['code']}")
    assert visit.status_code == 302
    click_id = parse_qs(urlsplit(visit.headers["Location"]).query)["pt_click"][0]

    status, _ = call_api(
        "POST", f"/api/affiliate/me/links/{stopped['id']}/revoke", body={}, token=partner_token,
    )
    assert status == 200

    unattr = post_webhook(secret, {**ORDER, "order_id": "POST-REV-1", "ref": click_id})
    assert unattr.status_code == 200
    assert unattr.get_json()["status"] == "unattributed"

    live_order = post_webhook(secret, {**ORDER, "order_id": "POST-REV-2", "ref": still_live["code"]})
    assert live_order.status_code == 200
    assert live_order.get_json()["status"] == "pending"

    rows = conversions()
    assert [(r["order_id"], r["status"], r["partner_id"], r["link_id"], r["click_id"])
            for r in rows] == [
        ("POST-REV-1", "unattributed", None, None, None),
        ("POST-REV-2", "pending", partner_user["id"], still_live["id"], None),
    ]


# ─── Per-link results in partner summary ─────────────────────────────────────

def test_each_link_shows_its_own_clicks_orders_and_commission(
        admin_user, partner_user, call_api):
    set_affiliate_settings(shop_url=SHOP, recurring_months="12")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)

    # Old-style default link gets two browser clicks and one order before any named link exists.
    default_link = link_for(partner_user)
    assert client().get(f"/r/{default_link['code']}").status_code == 302
    assert client().get(f"/r/{default_link['code']}").status_code == 302
    def_order = post_webhook(secret, {
        **ORDER, "order_id": "HIST-DEF-1", "amount": "1000.00", "ref": default_link["code"],
    })
    assert def_order.status_code == 200 and def_order.get_json()["status"] == "pending"

    # Named link gets one click, one first payment (approved) and one subscription renewal (pending).
    status, newsletter = call_api(
        "POST", "/api/affiliate/me/links",
        body={"name": "Newsletter", "landing_path": "/pricing"},
        token=partner_token,
    )
    assert status == 201, newsletter
    assert client().get(f"/r/{newsletter['code']}").status_code == 302

    first_sub = post_webhook(secret, {
        **ORDER, "order_id": "NL-FIRST-1", "amount": "2000.00",
        "ref": newsletter["code"], "subscription_id": "sub-nl-1",
    })
    assert first_sub.status_code == 200 and first_sub.get_json()["status"] == "pending"
    first_conv_id = first_sub.get_json()["conversion_id"]

    renewal = post_webhook(secret, {
        **ORDER, "order_id": "NL-REN-1", "amount": "500.00", "subscription_id": "sub-nl-1",
    })
    assert renewal.status_code == 200 and renewal.get_json()["status"] == "pending"

    status, approved = call_api(
        "POST", "/api/affiliate/conversions/approve",
        body={"ids": [first_conv_id]},
        token=admin_token,
    )
    assert status == 200, approved
    [approved_item] = approved["results"]
    assert approved_item["result"] == "approved"
    with get_conn() as conn:
        won_commission = conn.execute(
            "SELECT commission FROM leads WHERE id = ?", (approved_item["lead_id"],),
        ).fetchone()["commission"]

    status, summary = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200, summary
    assert summary["max_links"] == 10
    assert summary["link_slots_left"] == 8
    assert len(summary["links"]) == 2

    def_row, nl_row = summary["links"]
    assert def_row["id"] == default_link["id"]
    assert def_row["is_default"] is True
    assert def_row["name"] is None
    assert def_row["status"] == "live"
    assert def_row["clicks"] == 2
    assert def_row["purchases"] == 1
    assert def_row["renewals"] == 0
    assert def_row["pending_count"] == 1
    expected_def_pending = f"{Decimal(str(leads.affiliate_commission_forecast(partner_user['id'], Decimal('1000.00')))):.2f}"
    assert def_row["pending_commission"] == expected_def_pending
    assert def_row["approved_commission"] == "0.00"

    assert nl_row["id"] == newsletter["id"]
    assert nl_row["is_default"] is False
    assert nl_row["name"] == "Newsletter"
    assert nl_row["landing_path"] == "/pricing"
    assert nl_row["status"] == "live"
    assert nl_row["clicks"] == 1
    assert nl_row["purchases"] == 1
    assert nl_row["renewals"] == 1
    assert nl_row["pending_count"] == 1
    expected_nl_pending = f"{Decimal(str(leads.affiliate_commission_forecast(partner_user['id'], Decimal('500.00')))):.2f}"
    assert nl_row["pending_commission"] == expected_nl_pending
    assert nl_row["approved_commission"] == f"{Decimal(str(won_commission)):.2f}"


def test_code_attributed_and_manually_assigned_orders_stay_outside_link_rows(
        admin_user, partner_user, call_api):
    set_affiliate_settings(shop_url=SHOP, recurring_months="12")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)

    default_link = link_for(partner_user)
    named = campaign_for(partner_user, "Newsletter", "/pricing")
    coupon_for(partner_user, discount_code="PARTNER10")

    # Same-partner order carrying both discount code and named link ref -> attribution = 'code' with link_id set.
    code_resp = post_webhook(secret, {
        **ORDER, "order_id": "CODE-AND-LINK-1", "amount": "1000.00",
        "coupon": "PARTNER10", "ref": named["code"],
    })
    assert code_resp.status_code == 200 and code_resp.get_json()["status"] == "pending"

    # Unattributed order later assigned manually by admin -> attribution IS NULL.
    manual_resp = post_webhook(secret, {
        **ORDER, "order_id": "MANUAL-1", "amount": "600.00",
    })
    assert manual_resp.status_code == 200 and manual_resp.get_json()["status"] == "unattributed"
    manual_id = manual_resp.get_json()["conversion_id"]
    status, _ = call_api(
        "POST", f"/api/affiliate/conversions/{manual_id}/assign",
        body={"partner_id": partner_user["id"]},
        token=admin_token,
    )
    assert status == 200

    # Confirm the code order indeed stored link_id on the conversion row so the test proves attribution filtering.
    rows = {r["order_id"]: r for r in conversions()}
    assert rows["CODE-AND-LINK-1"]["attribution"] == "code"
    assert rows["CODE-AND-LINK-1"]["link_id"] == named["id"]
    assert rows["MANUAL-1"]["attribution"] is None

    status, summary = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200, summary
    assert summary["purchases"] == 2
    assert summary["pending_count"] == 2
    expected_total_pending = (
        Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("1000.00"))))
        + Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("600.00"))))
    )
    assert summary["pending_commission"] == f"{expected_total_pending:.2f}"

    assert [row["id"] for row in summary["links"]] == [default_link["id"], named["id"]]
    for link_row in summary["links"]:
        assert link_row["clicks"] == 0
        assert link_row["purchases"] == 0
        assert link_row["renewals"] == 0
        assert link_row["pending_count"] == 0
        assert link_row["pending_commission"] == "0.00"
        assert link_row["approved_commission"] == "0.00"


def test_link_results_price_partial_refund_pending_and_exclude_non_payable_statuses(
        admin_user, partner_user, call_api):
    set_affiliate_settings(shop_url=SHOP)
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)
    named = campaign_for(partner_user, "Campaign")

    # Pending order with partial refund -> net 700.00 priced by forecast.
    pending_id = post_webhook(secret, {
        **ORDER, "order_id": "STAT-PEND", "amount": "1000.00", "ref": named["code"],
    }).get_json()["conversion_id"]
    post_webhook(secret, {
        "event": "order.refunded", "order_id": "STAT-PEND",
        "amount": "300.00", "currency": "PLN",
    })

    # Approved order later refunded -> status 'refund_after_approval', stays in purchases + approved_commission.
    raa_id = post_webhook(secret, {
        **ORDER, "order_id": "STAT-RAA", "amount": "500.00", "ref": named["code"],
    }).get_json()["conversion_id"]
    status, approved = call_api(
        "POST", "/api/affiliate/conversions/approve", body={"ids": [raa_id]}, token=admin_token,
    )
    assert status == 200
    raa_lead_id = approved["results"][0]["lead_id"]
    post_webhook(secret, {
        "event": "order.refunded", "order_id": "STAT-RAA",
        "amount": "500.00", "currency": "PLN",
    })

    # Rejected and fully refunded pending orders -> excluded from link rows.
    rej_id = post_webhook(secret, {
        **ORDER, "order_id": "STAT-REJ", "amount": "400.00", "ref": named["code"],
    }).get_json()["conversion_id"]
    assert call_api(
        "POST", "/api/affiliate/conversions/reject", body={"ids": [rej_id]}, token=admin_token,
    )[0] == 200

    post_webhook(secret, {
        **ORDER, "order_id": "STAT-REF", "amount": "400.00", "ref": named["code"],
    })
    post_webhook(secret, {
        "event": "order.refunded", "order_id": "STAT-REF",
        "amount": "400.00", "currency": "PLN",
    })

    with get_conn() as conn:
        raa_commission = conn.execute(
            "SELECT commission FROM leads WHERE id = ?", (raa_lead_id,),
        ).fetchone()["commission"]

    status, summary = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200
    [row] = summary["links"]
    assert row["id"] == named["id"]
    assert row["purchases"] == 2
    assert row["renewals"] == 0
    assert row["pending_count"] == 1
    expected_pending = f"{Decimal(str(leads.affiliate_commission_forecast(partner_user['id'], Decimal('700.00')))):.2f}"
    assert row["pending_commission"] == expected_pending
    assert row["approved_commission"] == f"{Decimal(str(raa_commission)):.2f}"


def test_partner_summary_orders_links_and_keeps_revoked_numbers_and_slots(
        admin_user, partner_user, call_api):
    set_affiliate_settings(shop_url=SHOP, max_links="4")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    partner_token = login(call_api, partner_user)

    default_link = link_for(partner_user)
    older_live = campaign_for(partner_user, "Older")
    newer_live = campaign_for(partner_user, "Newer")
    revoked_link = campaign_for(partner_user, "Stopped")

    assert client().get(f"/r/{revoked_link['code']}").status_code == 302
    assert post_webhook(secret, {
        **ORDER, "order_id": "REV-ORD-1", "amount": "800.00", "ref": revoked_link["code"],
    }).status_code == 200

    status, _ = call_api(
        "POST", f"/api/affiliate/me/links/{revoked_link['id']}/revoke",
        body={}, token=partner_token,
    )
    assert status == 200

    status, summary = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200
    assert [row["id"] for row in summary["links"]] == [
        default_link["id"], newer_live["id"], older_live["id"], revoked_link["id"],
    ]
    assert [row["status"] for row in summary["links"]] == ["live", "live", "live", "revoked"]
    assert summary["links"][3]["revoked_at"] is not None
    assert summary["links"][3]["clicks"] == 1
    assert summary["links"][3]["purchases"] == 1
    assert summary["max_links"] == 4
    assert summary["link_slots_left"] == 1

    # Lowering max_links below active count clamps link_slots_left at 0.
    set_affiliate_settings(shop_url=SHOP, max_links="2")
    status, lowered = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200
    assert lowered["max_links"] == 2
    assert lowered["link_slots_left"] == 0


def test_empty_partner_summary_and_two_partner_link_isolation(
        admin_user, partner_user, partner_user_bronze, call_api):
    set_affiliate_settings(shop_url=SHOP, max_links="7")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]

    other_default = link_for(partner_user_bronze)
    other_named = campaign_for(partner_user_bronze, "Bronze Promo")
    assert client().get(f"/r/{other_named['code']}").status_code == 302
    assert post_webhook(secret, {
        **ORDER, "order_id": "BRONZE-1", "amount": "500.00", "ref": other_named["code"],
    }).status_code == 200

    status, empty = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert empty["links"] == []
    assert empty["max_links"] == 7
    assert empty["link_slots_left"] == 7

    own_named = campaign_for(partner_user, "Gold Promo")
    status, gold = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert [row["id"] for row in gold["links"]] == [own_named["id"]]
    assert gold["link_slots_left"] == 6

    status, bronze = call_api(
        "GET", "/api/affiliate/me", token=login(call_api, partner_user_bronze),
    )
    assert status == 200
    assert [row["id"] for row in bronze["links"]] == [other_default["id"], other_named["id"]]
    assert bronze["link_slots_left"] == 5


# ─── Staff list of all partners' links ───────────────────────────────────────

def test_staff_list_links_live_first_with_partner_info_and_exact_partner_numbers(
        admin_user, manager_user, partner_user, partner_user_bronze, call_api):
    set_affiliate_settings(shop_url=SHOP, recurring_months="12")
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    admin_token = login(call_api, admin_user)
    manager_token = login(call_api, manager_user)
    partner_token = login(call_api, partner_user)

    default_a = link_for(partner_user)
    named_a = campaign_for(partner_user, "Newsletter", "/pricing")
    revoked_a = campaign_for(partner_user, "Old Campaign", "/old")
    named_b = campaign_for(partner_user_bronze, "Bronze Fair", "/fair")

    assert client().get(f"/r/{named_a['code']}").status_code == 302
    assert client().get(f"/r/{revoked_a['code']}").status_code == 302

    first_id = post_webhook(secret, {
        **ORDER, "order_id": "STAFF-NL-1", "amount": "1200.00",
        "ref": named_a["code"], "subscription_id": "sub-staff-nl",
    }).get_json()["conversion_id"]
    post_webhook(secret, {
        **ORDER, "order_id": "STAFF-NL-2", "amount": "400.00", "subscription_id": "sub-staff-nl",
    })
    assert call_api(
        "POST", "/api/affiliate/conversions/approve",
        body={"ids": [first_id]}, token=admin_token,
    )[0] == 200
    post_webhook(secret, {
        **ORDER, "order_id": "STAFF-OLD-1", "amount": "300.00", "ref": revoked_a["code"],
    })
    assert call_api(
        "POST", f"/api/affiliate/me/links/{revoked_a['id']}/revoke",
        body={}, token=partner_token,
    )[0] == 200

    # Deactivate partner_user_bronze to confirm partner_active reflects account state.
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user_bronze["id"],))

    status, partner_summary = call_api("GET", "/api/affiliate/me", token=partner_token)
    assert status == 200
    partner_by_id = {row["id"]: row for row in partner_summary["links"]}

    expected_keys = {
        "id", "code", "url", "name", "is_default", "landing_path", "partner_id",
        "partner_name", "partner_active", "created_at", "revoked_at", "status",
        "clicks", "purchases", "renewals", "pending_count",
        "pending_commission", "approved_commission",
    }
    for token in (admin_token, manager_token):
        status, listing = call_api("GET", ADMIN_LINKS, token=token)
        assert status == 200, listing
        assert (listing["page"], listing["per_page"], listing["total"]) == (1, 50, 4)
        assert listing["currency"] == "PLN"
        assert [item["id"] for item in listing["items"]] == [
            named_b["id"], named_a["id"], default_a["id"], revoked_a["id"],
        ]
        assert [item["status"] for item in listing["items"]] == [
            "live", "live", "live", "revoked",
        ]
        for item in listing["items"]:
            assert set(item) == expected_keys
        by_id = {item["id"]: item for item in listing["items"]}
        assert by_id[named_b["id"]]["partner_name"] == partner_user_bronze["name"]
        assert by_id[named_b["id"]]["partner_active"] is False
        assert by_id[named_a["id"]]["partner_name"] == partner_user["name"]
        assert by_id[named_a["id"]]["partner_active"] is True
        for link_id, partner_row in partner_by_id.items():
            staff_row = by_id[link_id]
            for metric in ("clicks", "purchases", "renewals", "pending_count",
                           "pending_commission", "approved_commission"):
                assert staff_row[metric] == partner_row[metric]


def test_staff_links_list_filters_by_status_partner_and_pages_by_fifty(
        admin_user, partner_user, partner_user_bronze, call_api):
    admin_token = login(call_api, admin_user)
    live_a = campaign_for(partner_user, "Live A")
    revoked_b = campaign_for(partner_user_bronze, "Revoked B")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_links SET revoked_at = now() WHERE id = ?",
                     (revoked_b["id"],))

    def ids(query):
        status, body = call_api("GET", f"{ADMIN_LINKS}?{query}", token=admin_token)
        assert status == 200, body
        return [item["id"] for item in body["items"]]

    assert ids("status=live") == [live_a["id"]]
    assert ids("status=revoked") == [revoked_b["id"]]
    assert ids(f"partner_id={partner_user_bronze['id']}") == [revoked_b["id"]]
    assert ids(f"partner_id={partner_user['id']}&status=live") == [live_a["id"]]
    assert ids(f"partner_id={partner_user['id']}&status=revoked") == []

    status, bad_status = call_api("GET", f"{ADMIN_LINKS}?status=other", token=admin_token)
    assert status == 400
    assert bad_status["error"] == "Nieznany status linku."

    for bad_partner in ("x", "0", "-3"):
        status, err = call_api(
            "GET", f"{ADMIN_LINKS}?partner_id={bad_partner}", token=admin_token,
        )
        assert status == 400, bad_partner
        assert err["error"] == "Nieprawidłowy partner."

    # Insert 50 more live links (total 52) to test paging by 50.
    with get_conn() as conn:
        for i in range(50):
            code = f"pg{i:08d}"
            conn.execute(
                "INSERT INTO affiliate_links (partner_id, code, name) VALUES (?, ?, ?)",
                (partner_user["id"], code, f"Paged {i}"),
            )

    status, p1 = call_api("GET", f"{ADMIN_LINKS}?page=1", token=admin_token)
    assert status == 200
    assert (p1["page"], p1["per_page"], p1["total"]) == (1, 50, 52)
    assert len(p1["items"]) == 50

    status, p2 = call_api("GET", f"{ADMIN_LINKS}?page=2", token=admin_token)
    assert status == 200
    assert (p2["page"], p2["per_page"], p2["total"]) == (2, 50, 52)
    assert len(p2["items"]) == 2
    assert p2["items"][1]["id"] == revoked_b["id"]
    assert set(i["id"] for i in p1["items"]).isdisjoint(i["id"] for i in p2["items"])


@pytest.mark.parametrize("who", ["partner_user", "observer"])
def test_partners_and_observers_cannot_list_all_links(
        who, request, partner_user, call_api):
    campaign_for(partner_user, "Newsletter")
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    status, _ = call_api("GET", ADMIN_LINKS, token=token)
    assert status == 403


def test_signed_out_and_direct_non_staff_cannot_list_all_links(partner_user, call_api):
    campaign_for(partner_user, "Newsletter")
    status, _ = call_api("GET", ADMIN_LINKS)
    assert status == 401
    with user_context(partner_user), pytest.raises(PermissionError):
        affiliate.list_links(partner_user, {})


# ─── QR code download per link ───────────────────────────────────────────────

def _raw_response(handler):
    status = handler.send_response.call_args_list[0][0][0]
    headers = dict(call.args for call in handler.send_header.call_args_list)
    body = handler.wfile.write.call_args_list[0][0][0]
    return status, headers, body


def test_partner_downloads_qr_as_svg_and_png_encoding_only_the_short_link(
        enabled, partner_user, call_api, call_api_raw):
    token = login(call_api, partner_user)
    link = campaign_for(partner_user, "Fair 2027", "/pricing?utm_source=print")
    expected_url = f"{Config.load().base_url}/r/{link['code']}"

    svg_status, svg_headers, svg_body = _raw_response(
        call_api_raw("GET", f"{ADMIN_LINKS}/{link['id']}/qr", token=token),
    )
    assert svg_status == 200
    assert svg_headers["Content-Type"] == "image/svg+xml"
    assert svg_headers["Content-Length"] == str(len(svg_body))
    assert svg_headers["Content-Disposition"] == (
        f'attachment; filename="partnertype-link-{link["code"]}.svg"'
    )
    assert svg_headers["X-Content-Type-Options"] == "nosniff"
    assert svg_headers["Cache-Control"] == "no-store"
    assert "default-src 'none'" in svg_headers["Content-Security-Policy"]
    assert "sandbox" in svg_headers["Content-Security-Policy"]
    assert svg_body.startswith((b"<?xml", b"<svg"))
    assert svg_body == affiliate.qr_bytes(expected_url, "svg")
    assert b"/pricing" not in svg_body
    assert b"Fair 2027" not in svg_body

    png_status, png_headers, png_body = _raw_response(
        call_api_raw("GET", f"{ADMIN_LINKS}/{link['id']}/qr?format=png", token=token),
    )
    assert png_status == 200
    assert png_headers["Content-Type"] == "image/png"
    assert png_headers["Content-Length"] == str(len(png_body))
    assert png_headers["Content-Disposition"] == (
        f'attachment; filename="partnertype-link-{link["code"]}.png"'
    )
    assert png_headers["X-Content-Type-Options"] == "nosniff"
    assert png_headers["Cache-Control"] == "no-store"
    assert "sandbox" in png_headers["Content-Security-Policy"]
    assert png_body.startswith(b"\x89PNG\r\n\x1a\n")
    assert png_body == affiliate.qr_bytes(expected_url, "png")

    # Real Flask transport preserves the sandboxed download policy on the SVG response.
    app_client = client()
    assert app_client.post(
        "/api/auth/login",
        json={
            "email": partner_user["email"],
            "password": partner_user["plain_password"],
            "role": partner_user["role"],
        },
        headers={"Origin": "http://localhost:8000"},
    ).status_code == 200
    flask_resp = app_client.get(f"{ADMIN_LINKS}/{link['id']}/qr")
    assert flask_resp.status_code == 200
    assert flask_resp.headers["Content-Type"] == "image/svg+xml"
    assert "sandbox" in flask_resp.headers["Content-Security-Policy"]
    assert "default-src 'none'" in flask_resp.headers["Content-Security-Policy"]
    assert flask_resp.headers["Cache-Control"] == "no-store"
    assert flask_resp.data == svg_body


def test_qr_refuses_unknown_format_revoked_missing_and_foreign_links(
        enabled, admin_user, partner_user, partner_user_bronze, call_api):
    partner_token = login(call_api, partner_user)
    admin_token = login(call_api, admin_user)
    own = campaign_for(partner_user, "Own")
    stopped = campaign_for(partner_user, "Stopped")
    foreign = campaign_for(partner_user_bronze, "Foreign")

    assert call_api(
        "POST", f"/api/affiliate/me/links/{stopped['id']}/revoke", body={}, token=partner_token,
    )[0] == 200

    status, bad_fmt = call_api(
        "GET", f"{ADMIN_LINKS}/{own['id']}/qr?format=gif", token=partner_token,
    )
    assert status == 400
    assert bad_fmt["error"] == "Wybierz format svg albo png."

    status, foreign_resp = call_api(
        "GET", f"{ADMIN_LINKS}/{foreign['id']}/qr", token=partner_token,
    )
    assert status == 404
    status, missing_resp = call_api(
        "GET", f"{ADMIN_LINKS}/999999/qr", token=partner_token,
    )
    assert status == 404
    assert foreign_resp == missing_resp

    status, zero_resp = call_api("GET", f"{ADMIN_LINKS}/0/qr", token=partner_token)
    assert status == 404

    for token in (partner_token, admin_token):
        status, revoked_resp = call_api(
            "GET", f"{ADMIN_LINKS}/{stopped['id']}/qr", token=token,
        )
        assert status == 404
        assert revoked_resp["error"] == missing_resp["error"]


def test_qr_allows_admin_and_manager_and_blocks_observer_and_signed_out(
        enabled, admin_user, manager_user, partner_user, observer_token, call_api, call_api_raw):
    link = campaign_for(partner_user, "Shared")
    expected_url = f"{Config.load().base_url}/r/{link['code']}"

    for staff in (admin_user, manager_user):
        token = login(call_api, staff)
        status, headers, body = _raw_response(
            call_api_raw("GET", f"{ADMIN_LINKS}/{link['id']}/qr?format=png", token=token),
        )
        assert status == 200
        assert headers["Content-Type"] == "image/png"
        assert body == affiliate.qr_bytes(expected_url, "png")

    status, _ = call_api("GET", f"{ADMIN_LINKS}/{link['id']}/qr", token=observer_token)
    assert status == 403

    status, _ = call_api("GET", f"{ADMIN_LINKS}/{link['id']}/qr")
    assert status == 401


def test_link_pricing_never_nests_db_connections_and_batches_partner_rate_lookups(
        admin_user, partner_user, partner_user_bronze, monkeypatch):
    from api import partner_bonuses, postgres

    set_affiliate_settings(shop_url=SHOP)
    secret = affiliate.create_webhook_secret(admin_user)["secret"]
    default_a = link_for(partner_user)
    named_a = campaign_for(partner_user, "Newsletter", "/pricing")
    named_b = campaign_for(partner_user_bronze, "Bronze", "/bronze")

    orders = [
        ("POOL-A1", default_a["code"], "1000.00"),
        ("POOL-A2", default_a["code"], "500.00"),
        ("POOL-A3", named_a["code"], "750.00"),
        ("POOL-A4", named_a["code"], "250.00"),
        ("POOL-B1", named_b["code"], "600.00"),
        ("POOL-B2", named_b["code"], "400.00"),
    ]
    for order_id, ref, amount in orders:
        resp = post_webhook(secret, {**ORDER, "order_id": order_id, "ref": ref, "amount": amount})
        assert resp.status_code == 200 and resp.get_json()["status"] == "pending"

    expected_default_a = (
        Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("1000.00"))))
        + Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("500.00"))))
    )
    expected_named_a = (
        Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("750.00"))))
        + Decimal(str(leads.affiliate_commission_forecast(partner_user["id"], Decimal("250.00"))))
    )
    expected_named_b = (
        Decimal(str(leads.affiliate_commission_forecast(partner_user_bronze["id"], Decimal("600.00"))))
        + Decimal(str(leads.affiliate_commission_forecast(partner_user_bronze["id"], Decimal("400.00"))))
    )

    state = {"active": 0, "max_depth": 0}
    orig_init = postgres.Connection.__init__
    orig_close = postgres.Connection.close

    def tracked_init(self):
        orig_init(self)
        state["active"] += 1
        state["max_depth"] = max(state["max_depth"], state["active"])

    def tracked_close(self):
        was_closed = self.closed
        orig_close(self)
        if not was_closed:
            state["active"] -= 1

    monkeypatch.setattr(postgres.Connection, "__init__", tracked_init)
    monkeypatch.setattr(postgres.Connection, "close", tracked_close)

    summary_calls = []
    orig_summary = partner_bonuses.get_partner_summary

    def spy_summary(partner_id):
        summary_calls.append(partner_id)
        return orig_summary(partner_id)

    queue_calls = []
    orig_get_setting = leads.get_setting

    def spy_setting(key):
        if key == "lead_queue_shares":
            queue_calls.append(key)
        return orig_get_setting(key)

    monkeypatch.setattr(partner_bonuses, "get_partner_summary", spy_summary)
    monkeypatch.setattr(leads, "get_setting", spy_setting)

    def reset_counters():
        state["active"] = 0
        state["max_depth"] = 0
        summary_calls.clear()
        queue_calls.clear()

    # 1. Partner dashboard summary: 4 pending orders across 2 links -> depth <= 1, 1 lookup.
    reset_counters()
    with user_context(partner_user):
        summary = affiliate.my_summary(partner_user)
    assert state == {"active": 0, "max_depth": 1}
    assert summary_calls == [partner_user["id"]]
    assert queue_calls == ["lead_queue_shares"]
    assert summary["pending_commission"] == f"{expected_default_a + expected_named_a:.2f}"
    by_id = {row["id"]: row for row in summary["links"]}
    assert by_id[default_a["id"]]["pending_commission"] == f"{expected_default_a:.2f}"
    assert by_id[named_a["id"]]["pending_commission"] == f"{expected_named_a:.2f}"

    # 2. Staff list_links: 6 pending orders across 2 partners -> depth <= 1, 1 lookup per partner.
    reset_counters()
    with user_context(admin_user):
        listing = affiliate.list_links(admin_user, {})
    assert state == {"active": 0, "max_depth": 1}
    assert sorted(summary_calls) == sorted([partner_user["id"], partner_user_bronze["id"]])
    assert queue_calls == ["lead_queue_shares"]
    staff_by_id = {row["id"]: row for row in listing["items"]}
    assert staff_by_id[default_a["id"]]["pending_commission"] == f"{expected_default_a:.2f}"
    assert staff_by_id[named_a["id"]]["pending_commission"] == f"{expected_named_a:.2f}"
    assert staff_by_id[named_b["id"]]["pending_commission"] == f"{expected_named_b:.2f}"

    # 3. Partner and staff read_links: depth <= 1, 1 lookup per partner.
    reset_counters()
    with user_context(partner_user):
        partner_rows = affiliate.read_links(partner_user)
    assert state == {"active": 0, "max_depth": 1}
    assert summary_calls == [partner_user["id"]]
    assert queue_calls == ["lead_queue_shares"]
    assert {r["id"]: r["pending_commission"] for r in partner_rows} == {
        default_a["id"]: f"{expected_default_a:.2f}",
        named_a["id"]: f"{expected_named_a:.2f}",
    }

    reset_counters()
    with user_context(admin_user):
        staff_rows = affiliate.read_links(admin_user)
    assert state == {"active": 0, "max_depth": 1}
    assert sorted(summary_calls) == sorted([partner_user["id"], partner_user_bronze["id"]])
    assert queue_calls == ["lead_queue_shares"]
    assert {r["id"]: r["pending_commission"] for r in staff_rows} == {
        default_a["id"]: f"{expected_default_a:.2f}",
        named_a["id"]: f"{expected_named_a:.2f}",
        named_b["id"]: f"{expected_named_b:.2f}",
    }

    # 4. Direct link_results(conn, ids) keeps depth <= 1 without checking out a nested connection.
    reset_counters()
    with user_context(admin_user), get_conn() as conn:
        direct = affiliate.link_results(conn, [default_a["id"], named_a["id"], named_b["id"]])
    assert state == {"active": 0, "max_depth": 1}
    assert summary_calls == []
    assert queue_calls == []
    assert direct[default_a["id"]]["pending_commission"] == f"{expected_default_a:.2f}"
    assert direct[named_a["id"]]["pending_commission"] == f"{expected_named_a:.2f}"
    assert direct[named_b["id"]]["pending_commission"] == f"{expected_named_b:.2f}"


def test_partner_cannot_revoke_or_download_qr_while_programme_is_off_while_staff_can(
        admin_user, manager_user, partner_user, call_api, call_api_raw):
    admin_token = login(call_api, admin_user)
    manager_token = login(call_api, manager_user)
    partner_token = login(call_api, partner_user)

    # Admin creates a named link in advance while the affiliate programme is off.
    status, created = call_api(
        "POST", ADMIN_LINKS, token=admin_token,
        body={"partner_id": partner_user["id"], "name": "Prelaunch"},
    )
    assert status == 201, created

    # Partner cannot revoke the link or download its QR code while the programme is off.
    status, rev_body = call_api(
        "POST", f"/api/affiliate/me/links/{created['id']}/revoke",
        body={}, token=partner_token,
    )
    assert (status, rev_body["code"]) == (404, "affiliate_disabled")
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_links WHERE id = ?", (created["id"],),
        ).fetchone()["revoked_at"] is None

    status, qr_body = call_api(
        "GET", f"{ADMIN_LINKS}/{created['id']}/qr", token=partner_token,
    )
    assert (status, qr_body["code"]) == (404, "affiliate_disabled")

    # Staff can still download QR codes and the administrator can still switch the link off.
    expected_url = f"{Config.load().base_url}/r/{created['code']}"
    for staff_token in (admin_token, manager_token):
        qr_status, qr_headers, qr_data = _raw_response(
            call_api_raw("GET", f"{ADMIN_LINKS}/{created['id']}/qr?format=svg", token=staff_token),
        )
        assert qr_status == 200
        assert qr_headers["Content-Type"] == "image/svg+xml"
        assert qr_data == affiliate.qr_bytes(expected_url, "svg")

    status, admin_rev = call_api(
        "POST", f"{ADMIN_LINKS}/{created['id']}/revoke", body={}, token=admin_token,
    )
    assert status == 200 and admin_rev["status"] == "revoked"


def test_read_links_validates_limit_and_caps_staff_query_size(
        enabled, admin_user, partner_user, monkeypatch):
    from api.i18n import use_language

    for bad_limit in ("abc", [], True, False, 1.5):
        with user_context(admin_user), pytest.raises(ValueError) as caught:
            affiliate.read_links(admin_user, limit=bad_limit)
        assert str(caught.value) == "Limit musi być liczbą całkowitą."

    with use_language("en"), user_context(admin_user), pytest.raises(ValueError) as caught_en:
        affiliate.read_links(admin_user, limit="abc")
    assert str(caught_en.value) == "The limit must be an integer."

    for idx in range(6):
        campaign_for(partner_user, f"Cap-{idx}")

    seen_ids = []
    orig_fetch = affiliate._fetch_link_activity

    def spy_fetch(conn, link_ids):
        seen_ids.append(list(link_ids))
        return orig_fetch(conn, link_ids)

    monkeypatch.setattr(affiliate, "_fetch_link_activity", spy_fetch)
    with user_context(admin_user):
        items = affiliate.read_links(admin_user, limit=2)
    assert len(items) == 2
    assert len(seen_ids) == 1
    assert len(seen_ids[0]) == 2


def test_staff_list_links_and_read_links_report_configured_currency(
        enabled, admin_user, partner_user, call_api):
    campaign_for(partner_user, "Euro Campaign", "/eur")
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('currency', 'EUR') "
            "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
        )
    admin_token = login(call_api, admin_user)
    status, listing = call_api("GET", ADMIN_LINKS, token=admin_token)
    assert status == 200, listing
    assert listing["currency"] == "EUR"

    with user_context(admin_user):
        staff_rows = affiliate.read_links(admin_user)
    with user_context(partner_user):
        partner_rows = affiliate.read_links(partner_user)
    assert staff_rows and all(item["currency"] == "EUR" for item in staff_rows)
    assert partner_rows and all(item["currency"] == "EUR" for item in partner_rows)
