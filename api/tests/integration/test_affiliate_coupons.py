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
