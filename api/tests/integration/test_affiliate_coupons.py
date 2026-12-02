"""Discount codes: what the database guarantees, and the administrator's codes API."""
import os

import pytest
from psycopg import connect

from api.db import get_conn
from api.postgres import IntegrityError
from api.tests.integration.affiliate_helpers import (
    ORDER, conversions, coupon_for, enable, login, post_webhook,
)


def _insert_code(conn, code, partner_id=None, promotion_id=None):
    return conn.execute(
        "INSERT INTO affiliate_coupons (code, partner_id, stripe_promotion_code_id) "
        "VALUES (?, ?, ?) RETURNING id",
        (code, partner_id, promotion_id),
    ).fetchone()["id"]


def test_code_text_is_unique_whatever_the_letter_case(partner_user, partner_user_bronze):
    coupon_for(partner_user, discount_code="Summer10")
    with pytest.raises(IntegrityError) as exc, get_conn() as conn:
        _insert_code(conn, "SUMMER10", partner_user_bronze["id"])
    assert exc.value.diag.constraint_name == "affiliate_coupons_code_key"


def test_a_revoked_code_keeps_its_text_reserved(partner_user, partner_user_bronze):
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (coupon["id"],))
    for partner in (partner_user, partner_user_bronze):
        with pytest.raises(IntegrityError) as exc, get_conn() as conn:
            _insert_code(conn, "summer10", partner["id"])
        assert exc.value.diag.constraint_name == "affiliate_coupons_code_key"


@pytest.mark.parametrize("code", ["a b", "ab", "-abc", "x" * 41, "kod!"])
def test_the_database_refuses_a_malformed_code(partner_user, code):
    with pytest.raises(IntegrityError) as exc, get_conn() as conn:
        _insert_code(conn, code, partner_user["id"])
    assert exc.value.diag.constraint_name == "affiliate_coupons_code_check"


def test_a_promotion_code_id_maps_to_one_discount_code_only(partner_user):
    promotion_id = "promo_1MiM6KLkdIwHu7ixrIaX4wgn"
    coupon_for(partner_user, discount_code="FIRST10", promotion_id=promotion_id)
    with pytest.raises(IntegrityError) as exc, get_conn() as conn:
        _insert_code(conn, "SECOND10", partner_user["id"], promotion_id)
    assert exc.value.diag.constraint_name == "affiliate_coupons_promo_idx"
    for malformed in ("promo-1", "coupon_x"):
        with pytest.raises(IntegrityError) as exc, get_conn() as conn:
            _insert_code(conn, "THIRD10", partner_user["id"], malformed)
        assert exc.value.diag.constraint_name == "affiliate_coupons_stripe_promotion_code_id_check"
    with get_conn() as conn:
        _insert_code(conn, "FOURTH10", partner_user["id"])
        _insert_code(conn, "FIFTH10", partner_user["id"])
        assert conn.execute(
            "SELECT count(*) FROM affiliate_coupons WHERE stripe_promotion_code_id IS NULL"
        ).fetchone()[0] == 2


def test_orders_keep_only_clean_code_text_and_known_markers(partner_user):
    insert = """INSERT INTO affiliate_conversions
                       (order_id, source, status, amount, currency, occurred_at,
                        partner_id, body_sha256, {column})
                VALUES (?, 'webhook', 'pending', 1, 'PLN', now(), ?, ?, ?)"""
    for column, value in (("coupon_ref", "a@b.pl"), ("attribution", "manual")):
        with pytest.raises(IntegrityError) as exc, get_conn() as conn:
            conn.execute(insert.format(column=column),
                         (f"order-{column}", partner_user["id"], "0" * 64, value))
        assert exc.value.diag.constraint_name == f"affiliate_conversions_{column}_check"


def test_deleting_a_partner_keeps_his_code_reserved(partner_user):
    with get_conn() as conn:
        leaver_id = conn.execute(
            "INSERT INTO users (email, password, name, role) "
            "VALUES ('leaver@example.test', 'x', 'Leaver', 'partner') RETURNING id"
        ).fetchone()["id"]
        coupon_id = _insert_code(conn, "LEAVER10", leaver_id)
    with get_conn() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (leaver_id,))
    with get_conn() as conn:
        row = conn.execute(
            "SELECT code, partner_id FROM affiliate_coupons WHERE id = ?", (coupon_id,)
        ).fetchone()
    assert row["partner_id"] is None
    assert row["code"] == "LEAVER10"
    with pytest.raises(IntegrityError) as exc, get_conn() as conn:
        _insert_code(conn, "leaver10", partner_user["id"])
    assert exc.value.diag.constraint_name == "affiliate_coupons_code_key"


def test_upgrade_marks_existing_link_orders(partner_user, test_db_path):
    from alembic import command
    from alembic.config import Config as AlembicConfig

    config = AlembicConfig("alembic.ini")
    command.downgrade(config, "0022_affiliate_conv_sub_ref")
    pid = partner_user["id"]
    with connect(os.environ["MIGRATION_DATABASE_URL"]) as conn:
        link_id = conn.execute(
            "INSERT INTO affiliate_links (partner_id, code) VALUES (%s, 'legacylk01') "
            "RETURNING id", (pid,)).fetchone()[0]

        def subscription(external_id, with_link=True):
            return conn.execute(
                """INSERT INTO affiliate_subscriptions
                          (source, subscription_id, partner_id, link_id, started_at)
                   VALUES ('webhook', %s, %s, %s, now()) RETURNING id""",
                (external_id, pid, link_id if with_link else None)).fetchone()[0]

        def conversion(order_id, *, link=False, sub_id=None, renewal=False, partner=True):
            return conn.execute(
                """INSERT INTO affiliate_conversions
                          (order_id, source, status, amount, currency, occurred_at,
                           partner_id, link_id, body_sha256, subscription_id, is_renewal)
                   VALUES (%s, 'webhook', %s, 100, 'PLN', now(), %s, %s, %s, %s, %s)
                   RETURNING id""",
                (order_id, "pending" if partner else "unattributed", pid if partner else None,
                 link_id if link else None, "0" * 64, sub_id, renewal)).fetchone()[0]

        one_time = conversion("legacy-one-time", link=True)
        started_sub = subscription("legacy-sub-link")
        started_first = conversion("legacy-sub-link-1", link=True, sub_id=started_sub)
        started_renewal = conversion("legacy-sub-link-2", link=True, sub_id=started_sub,
                                     renewal=True)
        assigned_sub = subscription("legacy-sub-assigned")
        assigned_first = conversion("legacy-sub-assigned-1", sub_id=assigned_sub)
        assigned_renewal = conversion("legacy-sub-assigned-2", link=True, sub_id=assigned_sub,
                                      renewal=True)
        unattributed = conversion("legacy-unattributed", partner=False)
        conn.commit()
    command.upgrade(config, "head")
    with connect(os.environ["MIGRATION_DATABASE_URL"]) as conn:
        marked = dict(conn.execute(
            "SELECT id, attribution FROM affiliate_conversions").fetchall())
        subs = dict(conn.execute(
            "SELECT id, attribution FROM affiliate_subscriptions").fetchall())
    assert marked[one_time] == "link"
    assert marked[started_first] == "link"
    assert marked[started_renewal] == "link"
    assert marked[assigned_first] is None
    assert marked[assigned_renewal] is None
    assert marked[unattributed] is None
    assert subs[started_sub] == "link"
    assert subs[assigned_sub] is None


# ─── The administrator's codes API ───────────────────────────────────────────

CODES = "/api/affiliate/coupons"
# The test client answers in the default language of the application.
CHOOSE_PARTNER = "Wybierz aktywnego partnera."


@pytest.fixture
def admin_token(admin_user, call_api):
    return login(call_api, admin_user)


def _code_count():
    with get_conn() as conn:
        return conn.execute("SELECT count(*) FROM affiliate_coupons").fetchone()[0]


def _create(call_api, token, **body):
    return call_api("POST", CODES, token=token, body=body)


def test_a_code_the_administrator_assigns_attributes_the_next_order(
        admin_user, admin_token, partner_user, call_api, mocker):
    # The real audit trail is wanted here, not the muted one.
    mocker.stopall()
    secret = enable(admin_user)
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"],
                           code=" Summer10 ")
    assert status == 201, body
    assert body["code"] == "Summer10"
    assert body["partner_id"] == partner_user["id"]
    assert body["stripe_promotion_code_id"] is None
    assert body["revoked_at"] is None
    assert body["status"] == "live"
    assert body["created_at"]
    with get_conn() as conn:
        entries = conn.execute(
            "SELECT action, entity, entity_id, user_id FROM audit_log "
            "WHERE action = 'affiliate.coupon_create'").fetchall()
        stored = conn.execute(
            "SELECT created_by FROM affiliate_coupons WHERE id = ?", (body["id"],)).fetchone()
    assert [(e["entity"], e["entity_id"], e["user_id"]) for e in entries] == [
        ("affiliate_coupon", str(body["id"]), admin_user["id"])]
    assert stored["created_by"] == admin_user["id"]

    response = post_webhook(secret, {**ORDER, "coupon": "SUMMER10"})
    assert response.get_json()["status"] == "pending"
    [row] = conversions()
    assert row["partner_id"] == partner_user["id"]
    assert row["coupon_id"] == body["id"]
    assert row["attribution"] == "code"


def test_codes_can_be_prepared_while_the_programme_is_off(
        admin_token, partner_user, call_api):
    status, _ = _create(call_api, admin_token, partner_id=partner_user["id"], code="EARLY10")
    assert status == 201


def test_a_promotion_code_id_is_stored_with_the_code(admin_token, partner_user, call_api):
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"],
                           code="PROMO10", stripe_promotion_code_id=" promo_ABC123 ")
    assert status == 201
    assert body["stripe_promotion_code_id"] == "promo_ABC123"
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"],
                           code="PLAIN10", stripe_promotion_code_id="  ")
    assert status == 201
    assert body["stripe_promotion_code_id"] is None


def test_the_same_text_in_another_letter_case_is_taken(
        admin_token, partner_user, partner_user_bronze, call_api):
    assert _create(call_api, admin_token, partner_id=partner_user["id"],
                   code="Summer10")[0] == 201
    for partner in (partner_user, partner_user_bronze):
        status, body = _create(call_api, admin_token, partner_id=partner["id"], code="SUMMER10")
        assert (status, body["code"]) == (409, "code_taken")
    assert _code_count() == 1


def test_a_revoked_text_stays_reserved(admin_token, partner_user, partner_user_bronze, call_api):
    coupon = coupon_for(partner_user, discount_code="OLD10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (coupon["id"],))
    status, body = _create(call_api, admin_token, partner_id=partner_user_bronze["id"],
                           code="old10")
    assert (status, body["code"]) == (409, "code_taken")
    assert _code_count() == 1


def test_a_promotion_code_id_maps_to_one_code_only(admin_token, partner_user, call_api):
    coupon_for(partner_user, discount_code="FIRST10", promotion_id="promo_one")
    before = _code_count()
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"],
                           code="SECOND10", stripe_promotion_code_id="promo_one")
    assert (status, body["code"]) == (409, "promotion_taken")
    assert _code_count() == before


@pytest.mark.parametrize("code", ["ab", "a b", "-abc", "x" * 41, 123, None, True, ["abc"]])
def test_a_malformed_code_is_refused(admin_token, partner_user, call_api, code):
    status, _ = _create(call_api, admin_token, partner_id=partner_user["id"], code=code)
    assert status == 400
    assert _code_count() == 0


@pytest.mark.parametrize("promotion_id", ["promo-1", "coupon_x", 5, "promo_", "promo_" + "a" * 123])
def test_a_malformed_promotion_code_id_is_refused(
        admin_token, partner_user, call_api, promotion_id):
    status, _ = _create(call_api, admin_token, partner_id=partner_user["id"],
                        code="GOOD10", stripe_promotion_code_id=promotion_id)
    assert status == 400
    assert _code_count() == 0


@pytest.mark.parametrize("partner_id", [True, "5", 0, -1, 99999, None, 1.5])
def test_a_wrong_partner_id_is_refused(admin_token, call_api, partner_id):
    status, body = _create(call_api, admin_token, partner_id=partner_id, code="GOOD10")
    assert status == 400
    assert body["error"] == CHOOSE_PARTNER
    assert _code_count() == 0


def test_only_an_active_partner_can_hold_a_code(
        admin_user, admin_token, manager_user, partner_user, call_api):
    for other in (admin_user, manager_user):
        status, body = _create(call_api, admin_token, partner_id=other["id"], code="GOOD10")
        assert (status, body["error"]) == (400, CHOOSE_PARTNER)
    with get_conn() as conn:
        conn.execute("UPDATE users SET active = 0 WHERE id = ?", (partner_user["id"],))
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"], code="GOOD10")
    assert (status, body["error"]) == (400, CHOOSE_PARTNER)
    assert _code_count() == 0


def test_an_unknown_field_is_refused(admin_token, partner_user, call_api):
    status, body = _create(call_api, admin_token, partner_id=partner_user["id"],
                           code="GOOD10", note="hi")
    assert status == 400
    assert "note" in body["error"]
    assert _code_count() == 0


# ─── Listing, revoking, permissions, the partner's own codes ─────────────────

def _revoke(call_api, token, coupon_id):
    return call_api("POST", f"{CODES}/{coupon_id}/revoke", token=token, body={})


@pytest.fixture
def observer_token(call_api, admin_token):
    status, body = call_api("POST", "/api/users", token=admin_token, body={
        "name": "Test Obserwator", "email": "obserwator@test.pl",
        "password": "ObserwatorPass123!", "company": "PartnerType", "role": "observer"})
    assert status == 201, body
    _, session = call_api("POST", "/api/auth/login", body={
        "email": "obserwator@test.pl", "password": "ObserwatorPass123!", "role": "observer"})
    return session["token"]


def test_staff_list_the_codes_live_first_and_newest_first(
        admin_token, partner_user, partner_user_bronze, call_api):
    first = coupon_for(partner_user, discount_code="FIRST10")
    second = coupon_for(partner_user_bronze, discount_code="SECOND10", promotion_id="promo_two")
    third = coupon_for(partner_user, discount_code="THIRD10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (third["id"],))
    status, body = call_api("GET", CODES, token=admin_token)
    assert status == 200
    assert (body["page"], body["per_page"], body["total"]) == (1, 50, 3)
    assert [item["id"] for item in body["items"]] == [second["id"], first["id"], third["id"]]
    item = body["items"][0]
    assert set(item) == {"id", "code", "partner_id", "partner_name", "partner_active",
                         "stripe_promotion_code_id", "created_at", "revoked_at", "status"}
    assert item["partner_name"] == partner_user_bronze["name"]
    assert item["partner_active"] is True
    assert item["stripe_promotion_code_id"] == "promo_two"
    assert [i["status"] for i in body["items"]] == ["live", "live", "revoked"]
    assert body["items"][2]["revoked_at"]


def test_the_manager_may_read_the_list(manager_user, partner_user, call_api):
    coupon_for(partner_user)
    status, body = call_api("GET", CODES, token=login(call_api, manager_user))
    assert status == 200
    assert body["total"] == 1


def test_the_list_filters_by_status_and_partner(
        admin_token, partner_user, partner_user_bronze, call_api):
    live = coupon_for(partner_user, discount_code="LIVE10")
    gone = coupon_for(partner_user_bronze, discount_code="GONE10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (gone["id"],))

    def ids(query):
        status, body = call_api("GET", f"{CODES}?{query}", token=admin_token)
        assert status == 200
        return [item["id"] for item in body["items"]]

    assert ids("status=live") == [live["id"]]
    assert ids("status=revoked") == [gone["id"]]
    assert ids(f"partner_id={partner_user_bronze['id']}") == [gone["id"]]
    assert ids(f"partner_id={partner_user['id']}&status=revoked") == []
    for query in ("status=other", "partner_id=x", "partner_id=0"):
        status, _ = call_api("GET", f"{CODES}?{query}", token=admin_token)
        assert status == 400, query


def test_revoking_a_code_stops_it_and_keeps_its_text(
        admin_user, admin_token, partner_user, partner_user_bronze, call_api, mocker):
    mocker.stopall()
    secret = enable(admin_user)
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    status, body = _revoke(call_api, admin_token, coupon["id"])
    assert status == 200, body
    assert (body["id"], body["code"], body["status"]) == (coupon["id"], "SUMMER10", "revoked")
    assert body["revoked_at"]
    with get_conn() as conn:
        stored = conn.execute(
            "SELECT revoked_at, revoked_by FROM affiliate_coupons WHERE id = ?",
            (coupon["id"],)).fetchone()
        entries = conn.execute(
            "SELECT entity, entity_id, detail, user_id FROM audit_log "
            "WHERE action = 'affiliate.coupon_revoke'").fetchall()
    assert stored["revoked_at"] is not None
    assert stored["revoked_by"] == admin_user["id"]
    assert [(e["entity"], e["entity_id"], e["detail"], e["user_id"]) for e in entries] == [
        ("affiliate_coupon", str(coupon["id"]), "SUMMER10", admin_user["id"])]

    # The next order with the code and no link belongs to nobody, and keeps the text.
    response = post_webhook(secret, {**ORDER, "coupon": "SUMMER10"})
    assert response.get_json()["status"] == "unattributed"
    [row] = conversions()
    assert row["partner_id"] is None
    assert row["coupon_id"] is None
    assert row["coupon_ref"] == "SUMMER10"

    # The text stays reserved for everybody.
    for partner in (partner_user, partner_user_bronze):
        status, body = _create(call_api, admin_token, partner_id=partner["id"], code="summer10")
        assert (status, body["code"]) == (409, "code_taken")


def test_a_code_is_revoked_once_and_an_unknown_one_is_not_found(
        admin_token, partner_user, call_api):
    coupon = coupon_for(partner_user)
    assert _revoke(call_api, admin_token, coupon["id"])[0] == 200
    with get_conn() as conn:
        revoked_at = conn.execute(
            "SELECT revoked_at FROM affiliate_coupons WHERE id = ?", (coupon["id"],)
        ).fetchone()[0]
    status, body = _revoke(call_api, admin_token, coupon["id"])
    assert (status, body["code"]) == (409, "already_revoked")
    status, body = _revoke(call_api, admin_token, 99999)
    assert (status, body["code"]) == (404, "not_found")
    with get_conn() as conn:
        assert conn.execute(
            "SELECT revoked_at FROM affiliate_coupons WHERE id = ?", (coupon["id"],)
        ).fetchone()[0] == revoked_at


def test_a_revoked_code_does_not_hide_a_live_link(
        admin_user, admin_token, partner_user, partner_user_bronze, call_api):
    from api.tests.integration.affiliate_helpers import link_for
    secret = enable(admin_user)
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    link = link_for(partner_user_bronze)
    _revoke(call_api, admin_token, coupon["id"])
    post_webhook(secret, {**ORDER, "coupon": "SUMMER10", "ref": link["code"]})
    [row] = conversions()
    assert row["partner_id"] == partner_user_bronze["id"]
    assert row["attribution"] == "link"


@pytest.mark.parametrize("who", ["manager_user", "partner_user", "observer"])
def test_only_the_administrator_writes_codes(
        who, request, admin_token, partner_user, partner_user_bronze, call_api):
    if who == "observer":
        token = request.getfixturevalue("observer_token")
    else:
        token = login(call_api, request.getfixturevalue(who))
    coupon = coupon_for(partner_user_bronze, discount_code="KEEP10")
    before = _code_count()
    status, _ = _create(call_api, token, partner_id=partner_user["id"], code="NEW10")
    assert status == 403
    status, _ = _revoke(call_api, token, coupon["id"])
    assert status == 403
    assert _code_count() == before
    with get_conn() as conn:
        assert conn.execute("SELECT revoked_at FROM affiliate_coupons WHERE id = ?",
                            (coupon["id"],)).fetchone()[0] is None


@pytest.mark.parametrize("who", ["partner_user", "observer"])
def test_partners_and_observers_do_not_list_codes(who, request, partner_user, call_api):
    coupon_for(partner_user)
    token = (request.getfixturevalue("observer_token") if who == "observer"
             else login(call_api, request.getfixturevalue(who)))
    status, _ = call_api("GET", CODES, token=token)
    assert status == 403


def test_signed_out_callers_get_401_on_every_route(partner_user, call_api):
    coupon = coupon_for(partner_user)
    for method, path, body in (("GET", CODES, None),
                               ("POST", CODES, {"partner_id": partner_user["id"], "code": "X10"}),
                               ("POST", f"{CODES}/{coupon['id']}/revoke", {})):
        status, _ = call_api(method, path, body=body)
        assert status == 401, path
    assert _code_count() == 1


def test_a_partner_sees_only_his_own_live_codes(
        partner_user, partner_user_bronze, call_api):
    mine = coupon_for(partner_user, discount_code="MINE10")
    also_mine = coupon_for(partner_user, discount_code="MINE20")
    gone = coupon_for(partner_user, discount_code="GONE10")
    theirs = coupon_for(partner_user_bronze, discount_code="THEIRS10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (gone["id"],))
    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert status == 200
    assert [c["id"] for c in body["coupons"]] == [mine["id"], also_mine["id"]]
    assert all(set(c) == {"id", "code", "created_at"} for c in body["coupons"])
    assert [c["code"] for c in body["coupons"]] == ["MINE10", "MINE20"]
    status, body = call_api("GET", "/api/affiliate/me",
                            token=login(call_api, partner_user_bronze))
    assert [c["id"] for c in body["coupons"]] == [theirs["id"]]


def test_a_partner_without_codes_sees_an_empty_list(partner_user, call_api):
    status, body = call_api("GET", "/api/affiliate/me", token=login(call_api, partner_user))
    assert (status, body["coupons"]) == (200, [])


# ─── Personal data requests ──────────────────────────────────────────────────

def test_the_export_lists_the_partners_own_discount_codes(
        admin_user, partner_user, partner_user_bronze):
    from api import gdpr
    live = coupon_for(partner_user, discount_code="MINE10", promotion_id="promo_mine")
    gone = coupon_for(partner_user, discount_code="GONE10")
    coupon_for(partner_user_bronze, discount_code="THEIRS10")
    with get_conn() as conn:
        conn.execute("UPDATE affiliate_coupons SET revoked_at = now() WHERE id = ?",
                     (gone["id"],))
    document = gdpr.export_person(partner_user["email"], admin_user)
    codes = document["affiliate_coupons"]
    assert [c["id"] for c in codes] == [live["id"], gone["id"]]
    assert all(set(c) == {"id", "code", "stripe_promotion_code_id", "created_at", "revoked_at"}
               for c in codes)
    assert [c["code"] for c in codes] == ["MINE10", "GONE10"]
    assert codes[0]["stripe_promotion_code_id"] == "promo_mine"
    assert codes[0]["revoked_at"] is None
    assert codes[1]["revoked_at"] is not None
    assert gdpr.export_person(partner_user_bronze["email"], admin_user)[
        "affiliate_coupons"][0]["code"] == "THEIRS10"


def test_erasing_a_partner_stops_his_codes_but_keeps_their_text_and_his_orders(
        admin_user, partner_user, partner_user_bronze, call_api):
    from api import gdpr
    secret = enable(admin_user)
    coupon = coupon_for(partner_user, discount_code="SUMMER10")
    other = coupon_for(partner_user_bronze, discount_code="OTHER10")
    assert post_webhook(secret, {**ORDER, "coupon": "SUMMER10"}).get_json()["status"] == "pending"
    with get_conn() as conn:
        conn.execute(
            """INSERT INTO affiliate_subscriptions
                      (source, subscription_id, partner_id, started_at, attribution, coupon_id)
               VALUES ('webhook', 'sub-gdpr-code', ?, now(), 'code', ?)""",
            (partner_user["id"], coupon["id"]))
    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)
    with get_conn() as conn:
        rows = {r["id"]: r["revoked_at"] for r in conn.execute(
            "SELECT id, revoked_at FROM affiliate_coupons").fetchall()}
        sub = conn.execute(
            "SELECT partner_id, coupon_id FROM affiliate_subscriptions").fetchone()
    assert rows[coupon["id"]] is not None
    assert rows[other["id"]] is None
    assert (sub["partner_id"], sub["coupon_id"]) == (None, None)
    [kept] = conversions()
    assert kept["partner_id"] == partner_user["id"]
    assert kept["coupon_id"] == coupon["id"]

    # The code no longer pays anybody, and nobody can take its text.
    again = post_webhook(secret, {**ORDER, "order_id": "A-1002", "coupon": "summer10"})
    assert again.get_json()["status"] == "unattributed"
    assert conversions()[1]["coupon_ref"] == "summer10"
    token = login(call_api, admin_user)
    status, body = _create(call_api, token, partner_id=partner_user_bronze["id"],
                           code="Summer10")
    assert (status, body["code"]) == (409, "code_taken")
