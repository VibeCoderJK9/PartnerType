"""Lead inbox: from a partner's e-mail to a draft lead, and from a draft to a lead.

A mail never creates a lead. It creates a draft that only its partner sees; the
partner checks it and submits it through the same code as the lead form. The
worker looks into the mailbox every minute, one worker at a time, and remembers
in the database how far it got, so a crash loses no message and repeats none.
"""
import hashlib
import json
import logging
import os
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from psycopg import errors

from api import agent, agent_providers, audit, authz, email_service, lead_form, leads
from api import notifications as notif
from api.db import get_conn
from api.i18n import t, use_language
from api.lead_inbox import imap, mail, reader
from api.postgres import system_context
from api.settings_api import DEFAULTS as SETTING_DEFAULTS, get as get_setting
from api.validation import ValidationError

logger = logging.getLogger(__name__)

DRAFTS_PER_DAY = 30         # per partner
MESSAGES_PER_LOOK = 25
DRAFT_DAYS = 14             # an untouched draft is deleted
CLOSED_DAYS = 30            # the empty row of a finished one
LOG_DAYS = 60
_REREAD = timedelta(days=2)
_LOCK_KEY = "partnertype_lead_inbox"
_WORKER_WAIT_SECONDS = 10
_MAX_ID = 2 ** 63 - 1

_stop = threading.Event()
_worker = None
_worker_lock = threading.Lock()


# ─── RECEIVING ───────────────────────────────────────────────────────────────

def _partner(conn, address):
    row = conn.execute(
        "SELECT id, email, name, company, phone FROM users "
        "WHERE email = ? AND role = 'partner' AND active = 1 AND account_status = 'active'",
        (address,)).fetchone() if address else None
    return dict(row) if row else None


def _refusal(conn, message, partner, config):
    """Why this mail gives no draft, or None when it does."""
    if partner is None:
        return "unknown_sender"
    if message.automatic:
        return "automatic"
    if config.authserv_id and not mail.is_authenticated(message, config.authserv_id):
        return "unverified"
    if not message.text:
        return "empty"
    recent = conn.execute(
        "SELECT count(*) AS n FROM lead_drafts WHERE partner_id = ? AND received_at > now() - INTERVAL '1 day'",
        (partner["id"],)).fetchone()["n"]
    return "limit" if recent >= DRAFTS_PER_DAY else None


def _context(conn, partner, config):
    products = [dict(row) for row in conn.execute(
        "SELECT id, name, name_en, code FROM products WHERE active = 1 AND offered = 1 ORDER BY id").fetchall()]
    return reader.Context(partner=partner, inbox_address=config.address, products=products,
                          currency=get_setting("currency") or SETTING_DEFAULTS["currency"])


def _store(uid, key, outcome, partner=None, message=None, reading=None):
    """Remember the message, its draft and the position in one transaction.

    Returns the id of the new draft, or None. A key seen before changes nothing
    but the position.
    """
    draft_id = None
    with get_conn() as conn:
        conn.begin()
        fresh = conn.execute(
            "INSERT INTO lead_inbox_log (message_key, outcome) VALUES (?, ?) ON CONFLICT DO NOTHING",
            (key, outcome)).rowcount
        if fresh and reading is not None:
            draft_id = conn.execute(
                """INSERT INTO lead_drafts (partner_id, subject, body, fields_json, source, attachments, received_at)
                   VALUES (?, ?, ?, ?, ?, ?, now()) RETURNING id""",
                (partner["id"], message.subject, message.text,
                 json.dumps(reading.fields, ensure_ascii=False), reading.source, message.attachments),
            ).fetchone()["id"]
        conn.execute("UPDATE lead_inbox_state SET last_uid = ?", (uid,))
    return draft_id


def _missing(fields):
    with get_conn() as conn:
        return reader.missing(fields, lead_form.optional(conn))


def _announce(draft_id, partner, message, reading):
    """The notification in the app and the receipt by mail; a failure loses neither the draft nor the other."""
    def in_app():
        with use_language(message.language):
            notif.create_notification(
                partner["id"], "info", t("A draft lead from your e-mail is ready"),
                t("Check it and submit it: {subject}", subject=notif.quoted(message.subject)),
                f"new-lead.html?draft={draft_id}", title_key="ntf_lead_draft_title",
                body_key="ntf_lead_draft_body", params={"subject": notif.quoted(message.subject)})

    def by_mail():
        base = os.environ.get("PARTNERTYPE_BASE_URL", "").strip().rstrip("/")
        with use_language(message.language):
            email_service.send_lead_draft_receipt(
                partner["email"], partner["name"], f"{base}/partner/new-lead?draft={draft_id}",
                reading.fields, _missing(reading.fields))

    for step in (in_app, by_mail):
        try:
            step()
        except Exception as exc:
            logger.warning("lead_inbox_announce_failed step=%s type=%s", step.__name__, type(exc).__name__)


def _take(uid, raw, config):
    """Handle one message and move the position past it. Returns the outcome."""
    partner = reading = None
    try:
        message = mail.parse(raw)
    except Exception as exc:
        logger.warning("lead_inbox_unreadable type=%s", type(exc).__name__)
        _store(uid, hashlib.sha256(raw).hexdigest(), "unreadable")
        return "unreadable"
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM lead_inbox_log WHERE message_key = ?", (message.key,)).fetchone():
            outcome = "repeated"
        else:
            partner = _partner(conn, message.sender)
            outcome = _refusal(conn, message, partner, config)
            context = None if outcome else _context(conn, partner, config)
    if outcome is None:
        # The model can take a minute; no connection is held meanwhile.
        try:
            reading, outcome = reader.read(message, context, ask=agent.structured_answer), "draft"
        except Exception as exc:
            logger.warning("lead_inbox_unreadable type=%s", type(exc).__name__)
            outcome = "unreadable"
    if outcome == "repeated":
        with get_conn() as conn:
            conn.execute("UPDATE lead_inbox_state SET last_uid = ?", (uid,))
        return outcome
    try:
        draft_id = _store(uid, message.key, outcome, partner, message, reading)
    except (errors.DataError, UnicodeError) as exc:
        # Text the database refuses. Without this the mail would come back on
        # every look and hold up everything behind it.
        logger.warning("lead_inbox_unreadable type=%s", type(exc).__name__)
        draft_id, outcome = None, "unreadable"
        _store(uid, message.key, outcome)
    if draft_id is not None:
        _announce(draft_id, partner, message, reading)
    return outcome


def _new_messages(mailbox, state):
    """The messages to take now, after settling where to start."""
    if state["uid_validity"] == mailbox.validity:
        return mailbox.uids_after(state["last_uid"])
    if state["uid_validity"] is None:
        # Just switched on: what was in the mailbox before is not ours to read.
        uids, start = [], mailbox.next_uid - 1
    else:
        # The server renumbered the mailbox. Recent mail is read again and the
        # log keeps the messages already taken from being taken twice.
        uids = mailbox.uids_since((state["ok_at"] or datetime.now(timezone.utc)) - _REREAD)
        start = uids[0] - 1 if uids else mailbox.next_uid - 1
    with get_conn() as conn:
        conn.execute("UPDATE lead_inbox_state SET uid_validity = ?, last_uid = ?", (mailbox.validity, start))
    return uids


@contextmanager
def _mailbox_lock():
    """One reader at a time across all worker processes of the instance."""
    conn = get_conn()
    acquired = False
    try:
        acquired = conn.execute(
            "SELECT pg_try_advisory_lock(hashtextextended(?, 0)) AS locked", (_LOCK_KEY,)).fetchone()["locked"]
        yield acquired
    finally:
        if acquired:
            try:
                conn.execute("SELECT pg_advisory_unlock(hashtextextended(?, 0))", (_LOCK_KEY,))
            except Exception:
                pass
        conn.close()


def _state():
    with get_conn() as conn:
        return dict(conn.execute("SELECT * FROM lead_inbox_state").fetchone())


def _is_due(state, config, force):
    if not state["enabled"]:
        return False
    return (force or state["checked_at"] is None
            or datetime.now(timezone.utc) - state["checked_at"] >= timedelta(seconds=config.poll_seconds))


def tick(force=False):
    """Look into the mailbox once. Returns {outcome: count}, or None when it was not opened."""
    config = imap.settings()
    if config is None:
        return None
    with system_context("lead inbox"):
        if not _is_due(_state(), config, force):
            return None
        with _mailbox_lock() as acquired:
            # Asked again under the lock: another worker may have just finished.
            if not acquired or not _is_due(state := _state(), config, force):
                return None
            taken, error = {}, ""
            try:
                with imap.open_mailbox(config) as mailbox:
                    for uid in _new_messages(mailbox, state)[:MESSAGES_PER_LOOK]:
                        if not _state()["enabled"]:
                            break  # switched off meanwhile
                        raw = mailbox.fetch(uid)
                        if raw is not None:
                            outcome = _take(uid, raw, config)
                            taken[outcome] = taken.get(outcome, 0) + 1
            except imap.MailboxError as exc:
                error = exc.code
                logger.warning("lead_inbox_mailbox_failed code=%s", error)
            with get_conn() as conn:
                conn.execute(
                    "UPDATE lead_inbox_state SET checked_at = now(), error = ?, "
                    "ok_at = CASE WHEN ? = '' THEN now() ELSE ok_at END", (error, error))
            return taken


def sweep(conn):
    """Delete what is no longer needed. Returns (drafts, log rows)."""
    drafts = conn.execute(
        """DELETE FROM lead_drafts
            WHERE (status = 'open' AND received_at < now() - make_interval(days => ?))
               OR (status <> 'open' AND closed_at < now() - make_interval(days => ?))""",
        (DRAFT_DAYS, CLOSED_DAYS)).rowcount
    log = conn.execute("DELETE FROM lead_inbox_log WHERE created_at < now() - make_interval(days => ?)",
                       (LOG_DAYS,)).rowcount
    return drafts, log


def _run():
    while not _stop.is_set():
        try:
            tick()
        except Exception as exc:
            logger.error("lead_inbox_tick_failed type=%s", type(exc).__name__)
        _stop.wait(_WORKER_WAIT_SECONDS)


def start_worker(config):
    """Start the background reader once per process, when a mailbox is configured (never in tests)."""
    global _worker
    if config.environment == "test":
        return None
    try:
        if imap.settings() is None:
            return None
    except imap.MailboxError:
        logger.error("lead_inbox_not_configured_correctly: check the PARTNERTYPE_INBOX_* settings")
        return None
    with _worker_lock:
        if _worker is None or not _worker.is_alive():
            _stop.clear()
            _worker = threading.Thread(target=_run, name="lead-inbox", daemon=True)
            _worker.start()
        return _worker


# ─── THE PARTNER ─────────────────────────────────────────────────────────────

class _NotFound(Exception):
    pass


def _parse_id(value):
    number = int(value) if str(value).isdecimal() and len(str(value)) <= 19 else 0
    if not 0 < number <= _MAX_ID:
        raise _NotFound
    return number


def _advertised():
    """The address partners write to, or None while the inbox is not in use."""
    try:
        config = imap.settings()
    except imap.MailboxError:
        return None
    if config is None:
        return None
    with system_context("lead inbox address for a partner"):
        return {"address": config.address} if _state()["enabled"] else None


def _open_draft(conn, user, draft_id, columns, lock=""):
    row = conn.execute(
        f"SELECT {columns} FROM lead_drafts WHERE id = ? AND partner_id = ? AND status = 'open' {lock}",
        (draft_id, user["id"])).fetchone()
    if row is None:
        raise _NotFound
    return row


def _close(conn, draft_id, status):
    conn.execute(
        "UPDATE lead_drafts SET status = ?, subject = '', body = '', fields_json = '{}', closed_at = now() "
        "WHERE id = ?", (status, draft_id))


def list_drafts(user):
    with get_conn() as conn:
        found = conn.execute(
            "SELECT id, subject, fields_json, received_at FROM lead_drafts "
            "WHERE partner_id = ? AND status = 'open' ORDER BY received_at DESC, id DESC LIMIT 100",
            (user["id"],)).fetchall()
        optional = lead_form.optional(conn)
    drafts = []
    for row in found:
        fields = json.loads(row["fields_json"])
        drafts.append({"id": row["id"], "subject": row["subject"], "received_at": row["received_at"].isoformat(),
                       "client_name": fields.get("client_name", ""), "company": fields.get("company", ""),
                       "missing": reader.missing(fields, optional)})
    return {"inbox": _advertised(), "drafts": drafts}


def get_draft(user, draft_id):
    with get_conn() as conn:
        row = _open_draft(conn, user, draft_id, "id, subject, body, fields_json, source, attachments, received_at")
    fields = json.loads(row["fields_json"])
    return {"draft": {"id": row["id"], "subject": row["subject"], "body": row["body"], "fields": fields,
                      "missing": _missing(fields), "source": row["source"],
                      "attachments": row["attachments"], "received_at": row["received_at"].isoformat()}}


def submit_draft(user, draft_id, body):
    """Submit the lead the partner checked; the draft closes only when the lead exists.

    The row stays locked while the lead is saved, so a second click finds it
    taken. When the lead is refused the draft stays open with everything in it.
    """
    with get_conn() as conn:
        conn.begin()
        try:
            _open_draft(conn, user, draft_id, "id", lock="FOR UPDATE NOWAIT")
        except errors.LockNotAvailable:
            conn.rollback()
            return 409, {"error": t("This draft is being submitted right now."), "code": "draft_busy"}
        status, data = leads.handle_create(None, user, body)
        if status == 201:
            _close(conn, draft_id, "submitted")
    return status, data


def discard_draft(user, draft_id):
    with get_conn() as conn:
        conn.begin()
        _open_draft(conn, user, draft_id, "id", lock="FOR UPDATE")
        _close(conn, draft_id, "discarded")
    return {"ok": True}


# ─── THE ADMINISTRATOR ───────────────────────────────────────────────────────

def _reader_name():
    try:
        return agent_providers.active_provider_name() if agent.ai_enabled() else "rules"
    except ValueError:
        return "rules"


def status(user):
    """The state of the inbox. Counts and times only, never a word of a mail."""
    if not authz.can_manage_integrations(user):
        raise PermissionError(t("Only an administrator manages integrations."))
    state, error = _state(), None
    try:
        config = imap.settings()
    except imap.MailboxError as exc:
        config, error = None, exc.code
    with get_conn() as conn:
        outcomes = {row["outcome"]: row["n"] for row in conn.execute(
            "SELECT outcome, count(*) AS n FROM lead_inbox_log "
            "WHERE created_at > now() - INTERVAL '30 days' GROUP BY outcome ORDER BY outcome").fetchall()}
    return {
        "configured": config is not None or error is not None,
        "enabled": state["enabled"],
        "address": config.address if config else "",
        "error": error or state["error"],
        "checked_at": state["checked_at"].isoformat() if state["checked_at"] else None,
        "ok_at": state["ok_at"].isoformat() if state["ok_at"] else None,
        "verifies_senders": bool(config and config.authserv_id),
        "reader": _reader_name(),
        "outcomes": outcomes,
    }


def switch(user, enabled):
    """Turn the inbox on or off. Switching on starts from the mail that comes next."""
    if not authz.can_manage_integrations(user):
        raise PermissionError(t("Only an administrator manages integrations."))
    with get_conn() as conn:
        changed = conn.execute(
            "UPDATE lead_inbox_state SET enabled = ?, uid_validity = NULL, last_uid = 0, checked_at = NULL, "
            "ok_at = NULL, error = '' WHERE enabled <> ?", (enabled, enabled)).rowcount
    if changed and enabled:
        audit.log(user, "lead_inbox.enabled", "settings", "lead_inbox", "1")
    elif changed:
        audit.log(user, "lead_inbox.disabled", "settings", "lead_inbox", "0")


def _switch_route(user, body):
    if set(body) != {"enabled"} or not isinstance(body["enabled"], bool):
        raise ValidationError(t("The switch must be true or false."))
    if body["enabled"]:
        try:
            configured = imap.settings() is not None
        except imap.MailboxError:
            configured = False
        if not configured:
            return 409, {"error": t("The operator of this server has to set up the mailbox first."),
                         "code": "not_configured"}
    switch(user, body["enabled"])
    return 200, status(user)


def _test_connection():
    """Sign in to the mailbox and open the folder, reading nothing."""
    try:
        config = imap.settings()
        if config is None:
            return {"ok": False, "error": "configuration"}
        with imap.open_mailbox(config):
            return {"ok": True, "error": ""}
    except imap.MailboxError as exc:
        return {"ok": False, "error": exc.code}


def handle_route(action, user, groups, body):
    """Run one routed action. Access by role is decided by the route table."""
    try:
        if action == "lead_drafts_list":
            return 200, list_drafts(user)
        if action == "lead_drafts_get":
            return 200, get_draft(user, _parse_id(groups["id"]))
        if action == "lead_drafts_submit":
            return submit_draft(user, _parse_id(groups["id"]), body)
        if action == "lead_drafts_discard":
            return 200, discard_draft(user, _parse_id(groups["id"]))
        if action == "lead_inbox_get":
            return 200, status(user)
        if action == "lead_inbox_update":
            return _switch_route(user, body)
        return 200, _test_connection()
    except _NotFound:
        return 404, {"error": t("This draft no longer exists.")}
    except PermissionError as exc:
        return 403, {"error": str(exc)}
