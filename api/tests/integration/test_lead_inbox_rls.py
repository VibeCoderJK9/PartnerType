"""Lead inbox tables under row-level security (migration 0031), with raw SQL."""
import pytest
from psycopg import errors

from api.db import get_conn
from api.postgres import no_context, system_context, user_context


def _one(conn, sql, params=()):
    return conn.execute(sql, params).fetchone()[0]


@pytest.fixture
def drafts(partner_user, partner_user_bronze):
    ids = []
    with system_context("seed"), get_conn() as conn:
        for partner in (partner_user, partner_user_bronze):
            ids.append(conn.execute(
                "INSERT INTO lead_drafts (partner_id, subject, body, fields_json, received_at) "
                "VALUES (?, 'secret', 'secret', '{}', now()) RETURNING id", (partner["id"],)).fetchone()["id"])
        conn.execute("INSERT INTO lead_inbox_log (message_key, outcome) VALUES ('k', 'draft')")
    return ids


def test_a_partner_reaches_only_his_own_drafts(drafts, partner_user):
    mine, other = drafts
    with user_context(partner_user), get_conn() as conn:
        assert [row["id"] for row in conn.execute("SELECT id FROM lead_drafts").fetchall()] == [mine]
        assert conn.execute("UPDATE lead_drafts SET subject = 'x' WHERE id = ?", (other,)).rowcount == 0
        assert conn.execute("UPDATE lead_drafts SET subject = 'x' WHERE id = ?", (mine,)).rowcount == 1


def test_a_partner_cannot_write_or_hand_over_a_draft(drafts, partner_user, partner_user_bronze):
    with user_context(partner_user), get_conn() as conn, pytest.raises(errors.InsufficientPrivilege):
        conn.execute("INSERT INTO lead_drafts (partner_id, received_at) VALUES (?, now())", (partner_user["id"],))
    with user_context(partner_user), get_conn() as conn, pytest.raises(errors.InsufficientPrivilege):
        conn.execute("UPDATE lead_drafts SET partner_id = ? WHERE id = ?", (partner_user_bronze["id"], drafts[0]))


def test_a_partner_sees_neither_the_log_nor_the_state(drafts, partner_user):
    with user_context(partner_user), get_conn() as conn:
        assert _one(conn, "SELECT count(*) FROM lead_inbox_log") == 0
        assert _one(conn, "SELECT count(*) FROM lead_inbox_state") == 0
        assert conn.execute("UPDATE lead_inbox_state SET enabled = true").rowcount == 0


def test_staff_never_see_a_draft(drafts, admin_user, manager_user):
    for user in (admin_user, manager_user):
        with user_context(user), get_conn() as conn:
            assert _one(conn, "SELECT count(*) FROM lead_drafts") == 0
            assert conn.execute("UPDATE lead_drafts SET subject = 'x'").rowcount == 0
            assert conn.execute("DELETE FROM lead_drafts").rowcount == 0


def test_only_the_administrator_reads_and_switches_the_inbox(admin_user, manager_user, drafts):
    with user_context(admin_user), get_conn() as conn:
        assert _one(conn, "SELECT count(*) FROM lead_inbox_log") == 1
        assert conn.execute("UPDATE lead_inbox_state SET enabled = true").rowcount == 1
    with user_context(manager_user), get_conn() as conn:
        assert _one(conn, "SELECT count(*) FROM lead_inbox_state") == 0
        assert conn.execute("UPDATE lead_inbox_state SET enabled = true").rowcount == 0


@pytest.mark.parametrize("table", ["lead_drafts", "lead_inbox_log", "lead_inbox_state"])
def test_nobody_in_particular_sees_nothing(drafts, table):
    with no_context(), get_conn() as conn:
        assert _one(conn, f"SELECT count(*) FROM {table}") == 0


def test_the_inbox_starts_switched_off():
    with get_conn() as conn:
        rows = conn.execute("SELECT enabled, uid_validity FROM lead_inbox_state").fetchall()
        assert [tuple(row.values()) for row in rows] == [(False, None)]
    with get_conn() as conn, pytest.raises(errors.UniqueViolation):
        conn.execute("INSERT INTO lead_inbox_state (id) VALUES (1)")


def test_a_closed_draft_cannot_keep_the_mail(drafts):
    with get_conn() as conn, pytest.raises(errors.CheckViolation):
        conn.execute("UPDATE lead_drafts SET status = 'discarded'")
    with get_conn() as conn:
        conn.execute("UPDATE lead_drafts SET status = 'discarded', subject = '', body = '', fields_json = '{}'")


def test_deleting_the_partner_deletes_his_drafts(drafts, partner_user):
    with get_conn() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (partner_user["id"],))
        assert _one(conn, "SELECT count(*) FROM lead_drafts") == 1
