"""Outgoing webhooks: transactional outbox, signing secrets and delivery loop.

An event is a compact, immutable JSON notice carrying identifiers, stages,
amounts and currency without personal data. Domain functions append events
inside their own transaction through `emit` / `enqueue`; a savepoint isolates
any failure so an outbox error never rolls back or breaks a CRM write.

Delivery is at-least-once and runs outside request threads in `tick()`, which
fans unfanned events out to subscribed endpoints, claims due deliveries under
a short lease, signs and sends each attempt in a small network-only pool, and
records outcomes or retry times.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import secrets
import threading
import time
import uuid

from cryptography.fernet import Fernet, InvalidToken

from api import audit
from api import notifications as notif
from api.config import secret as config_secret
from api.db import get_conn
from api.i18n import t
from api.postgres import system_context
from api import webhook_http


EVENTS = (
    "lead.created",
    "lead.stage_changed",
    "lead.won",
    "lead.lost",
    "affiliate.conversion_created",
    "affiliate.conversion_approved",
    "affiliate.conversion_reversed",
    "affiliate.conversion_rejected",
    "affiliate.conversion_refunded",
    "affiliate.conversion_flagged",
    "payout.paid",
    "partner.activated",
)
CONVERSION_CREATED_KEYS = (
    "conversion_id",
    "status",
    "partner_id",
    "amount",
    "currency",
    "is_renewal",
    "source",
    "attribution",
    "order_id",
)
CONVERSION_REJECTED_KEYS = (
    "conversion_id",
    "status",
    "previous_status",
    "partner_id",
    "amount",
    "currency",
    "order_id",
)
CONVERSION_REFUNDED_KEYS = (
    "conversion_id",
    "status",
    "partner_id",
    "lead_id",
    "amount",
    "refunded_amount",
    "currency",
    "is_renewal",
    "order_id",
)
CONVERSION_FLAGGED_KEYS = CONVERSION_CREATED_KEYS
TEST_EVENT = "webhook.test"
API_VERSION = 1
SECRET_PREFIX = "ptwh_"
FINGERPRINT_CHARS = 12
RETRY_DELAYS = (60, 300, 1800, 7200, 21600, 43200, 86400)
MAX_ATTEMPTS = len(RETRY_DELAYS) + 1
LEASE_SECONDS = 60
CLAIM_BATCH = 20
FANOUT_BATCH = 200
SEND_THREADS = 4
MAX_PENDING_PER_ENDPOINT = 1000
DISABLE_AFTER_FAILURES = 10
DISABLE_AFTER_SECONDS = 24 * 3600
MAX_ENDPOINTS = 10
MIN_URL = 12
MAX_DESCRIPTION = 100
DEFAULT_DELIVERIES_LIMIT = 50
MAX_DELIVERIES_LIMIT = 100
TEST_RATE_LIMIT = 5
TEST_RATE_WINDOW = 60
POLL_SECONDS = 3.0
SWEEP_EVERY_SECONDS = 3600
RETENTION_DAYS = 30

logger = logging.getLogger(__name__)

_send_pool = None
_send_pool_lock = threading.Lock()
_worker = None
_worker_lock = threading.Lock()
_stop = threading.Event()


def _pool():
    global _send_pool
    if _send_pool is None:
        with _send_pool_lock:
            if _send_pool is None:
                _send_pool = ThreadPoolExecutor(
                    max_workers=SEND_THREADS,
                    thread_name_prefix="webhook-send",
                )
    return _send_pool


# ─── SECRETS ─────────────────────────────────────────────────────────────────

def _cipher():
    """Fernet cipher derived from the instance session secret with its own label."""
    material = config_secret("PARTNERTYPE_SESSION_SECRET", True).encode()
    digest = hashlib.sha256(b"partnertype-webhook:" + material).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def new_secret():
    return SECRET_PREFIX + secrets.token_urlsafe(32)


def _fingerprint(raw):
    return raw[:FINGERPRINT_CHARS]


# ─── FORMATTING ──────────────────────────────────────────────────────────────

def _utc_iso(moment=None):
    moment = datetime.now(timezone.utc) if moment is None else moment.astimezone(timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _money(value):
    if value is None:
        return None
    from api import affiliate
    return str(affiliate.money(value))


def _instance_currency(conn):
    row = conn.execute("SELECT value FROM settings WHERE key = 'currency'").fetchone()
    value = row["value"] if row else None
    return (value or "PLN").strip().upper()


def _safe_order_id(value):
    if value is None or "@" in str(value):
        return None
    return value


# ─── OUTBOX ──────────────────────────────────────────────────────────────────

def emit(conn, event_types, build):
    """Append wanted events to the outbox inside the caller's transaction. Never raises."""
    try:
        conn.begin()
        conn.execute("SAVEPOINT webhook_enqueue")
        try:
            wanted = {
                event_type
                for event_type in event_types
                if conn.execute(
                    "SELECT webhooks_wanted(?) AS wanted", (event_type,),
                ).fetchone()["wanted"]
            }
            if wanted:
                created = _utc_iso()
                for event_type, data in build(conn):
                    if event_type not in wanted:
                        continue
                    event_id = "evt_" + uuid.uuid4().hex
                    body = json.dumps(
                        {
                            "id": event_id,
                            "type": event_type,
                            "api_version": API_VERSION,
                            "created": created,
                            "data": data,
                        },
                        separators=(",", ":"),
                        sort_keys=True,
                    )
                    conn.execute(
                        "INSERT INTO webhook_events (id, type, body) VALUES (?, ?, ?)",
                        (event_id, event_type, body),
                    )
            conn.execute("RELEASE SAVEPOINT webhook_enqueue")
        except Exception:
            conn.execute("ROLLBACK TO SAVEPOINT webhook_enqueue")
            conn.execute("RELEASE SAVEPOINT webhook_enqueue")
            raise
    except Exception as exc:
        logger.warning("webhook_enqueue_failed type=%s", type(exc).__name__)


def enqueue(conn, event_type, data):
    """Append one pre-built event to the outbox inside the caller's transaction."""
    emit(conn, (event_type,), lambda _conn: [(event_type, data)])


def on_lead_created(conn, lead_id):
    """Append lead.created for `lead_id` inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, partner_id, status, registration_status, source, value, product_id
                 FROM leads WHERE id = ?""",
            (lead_id,),
        ).fetchone()
        if row is None:
            return []
        return [(
            "lead.created",
            {
                "lead_id": row["id"],
                "partner_id": row["partner_id"],
                "stage": row["status"],
                "registration_status": row["registration_status"],
                "source": row["source"],
                "value": _money(row["value"]),
                "currency": _instance_currency(c),
                "product_id": row["product_id"],
            },
        )]

    emit(conn, ("lead.created",), _build)


def on_lead_stage(conn, lead_id, from_stage):
    """Append lead.stage_changed (plus lead.won or lead.lost) inside the caller's transaction."""
    previous = from_stage or None

    def _build(c):
        row = c.execute(
            """SELECT l.id, l.partner_id, l.status, l.value, l.commission, l.source, s.kind
                 FROM leads l
                 LEFT JOIN lead_stages s ON s.key = l.status
                WHERE l.id = ?""",
            (lead_id,),
        ).fetchone()
        if row is None or not row["status"] or row["status"] == previous:
            return []
        events = [(
            "lead.stage_changed",
            {
                "lead_id": row["id"],
                "partner_id": row["partner_id"],
                "from_stage": previous,
                "to_stage": row["status"],
                "kind": row["kind"],
                "source": row["source"],
            },
        )]
        if row["kind"] == "win":
            events.append((
                "lead.won",
                {
                    "lead_id": row["id"],
                    "partner_id": row["partner_id"],
                    "stage": row["status"],
                    "value": _money(row["value"]),
                    "commission": _money(row["commission"]),
                    "currency": _instance_currency(c),
                    "source": row["source"],
                },
            ))
        elif row["kind"] == "lose":
            events.append((
                "lead.lost",
                {
                    "lead_id": row["id"],
                    "partner_id": row["partner_id"],
                    "stage": row["status"],
                    "value": _money(row["value"]),
                    "currency": _instance_currency(c),
                    "source": row["source"],
                },
            ))
        return events

    emit(conn, ("lead.stage_changed", "lead.won", "lead.lost"), _build)


def on_conversion_created(conn, conversion_id):
    """Append affiliate.conversion_created inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, status, partner_id, amount, currency, is_renewal,
                      source, attribution, order_id
                 FROM affiliate_conversions
                WHERE id = ?""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        values = {
            "conversion_id": row["id"],
            "status": row["status"],
            "partner_id": row["partner_id"],
            "amount": _money(row["amount"]),
            "currency": row["currency"],
            "is_renewal": bool(row["is_renewal"]),
            "source": row["source"],
            "attribution": row["attribution"],
            "order_id": _safe_order_id(row["order_id"]),
        }
        return [(
            "affiliate.conversion_created",
            {key: values[key] for key in CONVERSION_CREATED_KEYS},
        )]

    emit(conn, ("affiliate.conversion_created",), _build)


def on_conversion_approved(conn, conversion_id, automatic):
    """Append affiliate.conversion_approved inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT c.id, c.partner_id, c.lead_id, c.amount, c.currency,
                      c.is_renewal, c.order_id, l.commission
                 FROM affiliate_conversions c
                 LEFT JOIN leads l ON l.id = c.lead_id
                WHERE c.id = ?""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        return [(
            "affiliate.conversion_approved",
            {
                "conversion_id": row["id"],
                "partner_id": row["partner_id"],
                "lead_id": row["lead_id"],
                "amount": _money(row["amount"]),
                "currency": row["currency"],
                "commission": _money(row["commission"]),
                "is_renewal": bool(row["is_renewal"]),
                "order_id": _safe_order_id(row["order_id"]),
                "automatic": bool(automatic),
            },
        )]

    emit(conn, ("affiliate.conversion_approved",), _build)


def on_conversion_reversed(conn, conversion_id, commission):
    """Append affiliate.conversion_reversed inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, partner_id, lead_id, amount, currency, order_id
                 FROM affiliate_conversions
                WHERE id = ?""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        return [(
            "affiliate.conversion_reversed",
            {
                "conversion_id": row["id"],
                "partner_id": row["partner_id"],
                "lead_id": row["lead_id"],
                "amount": _money(row["amount"]),
                "currency": row["currency"],
                "commission": _money(commission),
                "order_id": _safe_order_id(row["order_id"]),
            },
        )]

    emit(conn, ("affiliate.conversion_reversed",), _build)


def on_conversion_rejected(conn, conversion_id, previous_status):
    """Append affiliate.conversion_rejected inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, status, partner_id, amount, currency, order_id
                 FROM affiliate_conversions
                WHERE id = ? AND status = 'rejected'""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        values = {
            "conversion_id": row["id"],
            "status": row["status"],
            "previous_status": previous_status,
            "partner_id": row["partner_id"],
            "amount": _money(row["amount"]),
            "currency": row["currency"],
            "order_id": _safe_order_id(row["order_id"]),
        }
        return [(
            "affiliate.conversion_rejected",
            {key: values[key] for key in CONVERSION_REJECTED_KEYS},
        )]

    emit(conn, ("affiliate.conversion_rejected",), _build)


def on_conversion_refunded(conn, conversion_id):
    """Append affiliate.conversion_refunded inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, status, partner_id, lead_id, amount, refunded_amount,
                      currency, is_renewal, order_id
                 FROM affiliate_conversions
                WHERE id = ? AND refunded_amount > 0""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        values = {
            "conversion_id": row["id"],
            "status": row["status"],
            "partner_id": row["partner_id"],
            "lead_id": row["lead_id"],
            "amount": _money(row["amount"]),
            "refunded_amount": _money(row["refunded_amount"]),
            "currency": row["currency"],
            "is_renewal": bool(row["is_renewal"]),
            "order_id": _safe_order_id(row["order_id"]),
        }
        return [(
            "affiliate.conversion_refunded",
            {key: values[key] for key in CONVERSION_REFUNDED_KEYS},
        )]

    emit(conn, ("affiliate.conversion_refunded",), _build)


def on_conversion_flagged(conn, conversion_id):
    """Append affiliate.conversion_flagged inside the caller's transaction; the event names no review reason."""
    def _build(c):
        row = c.execute(
            """SELECT id, status, partner_id, amount, currency, is_renewal,
                      source, attribution, order_id
                 FROM affiliate_conversions
                WHERE id = ? AND status = 'pending' AND cardinality(flags) > 0""",
            (conversion_id,),
        ).fetchone()
        if row is None:
            return []
        values = {
            "conversion_id": row["id"],
            "status": row["status"],
            "partner_id": row["partner_id"],
            "amount": _money(row["amount"]),
            "currency": row["currency"],
            "is_renewal": bool(row["is_renewal"]),
            "source": row["source"],
            "attribution": row["attribution"],
            "order_id": _safe_order_id(row["order_id"]),
        }
        return [(
            "affiliate.conversion_flagged",
            {key: values[key] for key in CONVERSION_FLAGGED_KEYS},
        )]

    emit(conn, ("affiliate.conversion_flagged",), _build)


def on_payout_paid(conn, payout_id):
    """Append payout.paid inside the caller's transaction."""
    def _build(c):
        row = c.execute(
            """SELECT id, partner_id, period_type, period_key, amount, lead_count
                 FROM commission_payouts
                WHERE id = ?""",
            (payout_id,),
        ).fetchone()
        if row is None:
            return []
        return [(
            "payout.paid",
            {
                "payout_id": row["id"],
                "partner_id": row["partner_id"],
                "period_type": row["period_type"],
                "period_key": row["period_key"],
                "amount": _money(row["amount"]),
                "currency": _instance_currency(c),
                "lead_count": row["lead_count"],
            },
        )]

    emit(conn, ("payout.paid",), _build)


def on_partner_activated(conn, partner_id):
    """Append partner.activated inside the caller's transaction."""
    emit(
        conn,
        ("partner.activated",),
        lambda _c: [("partner.activated", {"partner_id": partner_id})],
    )


# ─── DELIVERY LOOP ───────────────────────────────────────────────────────────

def _now(moment):
    return datetime.now(timezone.utc) if moment is None else moment


def _fan_out(now):
    created = 0
    with get_conn() as conn:
        conn.begin()
        rows = conn.execute(
            """SELECT id, type FROM webhook_events
                WHERE fanned_out_at IS NULL
                ORDER BY created_at
                LIMIT ?
                FOR UPDATE SKIP LOCKED""",
            (FANOUT_BATCH,),
        ).fetchall()
        for row in rows:
            event_id, event_type = row["id"], row["type"]
            cur = conn.execute(
                """INSERT INTO webhook_deliveries (
                       event_id, endpoint_id, status, last_error, next_attempt_at
                   )
                   SELECT ?,
                          ep.id,
                          CASE WHEN ep.pending_count >= ? THEN 'failed' ELSE 'pending' END,
                          CASE WHEN ep.pending_count >= ? THEN 'queue_full' ELSE NULL END,
                          ?
                     FROM (
                         SELECT e.id,
                                (SELECT COUNT(*)
                                   FROM webhook_deliveries wd
                                  WHERE wd.endpoint_id = e.id
                                    AND wd.status = 'pending') AS pending_count
                           FROM webhook_endpoints e
                          WHERE e.enabled AND ? = ANY(e.events)
                     ) ep
                   ON CONFLICT (event_id, endpoint_id) DO NOTHING""",
                (
                    event_id,
                    MAX_PENDING_PER_ENDPOINT,
                    MAX_PENDING_PER_ENDPOINT,
                    now,
                    event_type,
                ),
            )
            has_delivery = cur.rowcount > 0 or conn.execute(
                "SELECT 1 FROM webhook_deliveries WHERE event_id = ? LIMIT 1",
                (event_id,),
            ).fetchone() is not None
            if has_delivery:
                conn.execute(
                    "UPDATE webhook_events SET fanned_out_at = ? WHERE id = ?",
                    (now, event_id),
                )
                created += cur.rowcount
            else:
                conn.execute("DELETE FROM webhook_events WHERE id = ?", (event_id,))
    return created


def _claim(now):
    lease_until = now + timedelta(seconds=LEASE_SECONDS)
    with get_conn() as conn:
        conn.begin()
        claimed_rows = conn.execute(
            """UPDATE webhook_deliveries d
                  SET locked_until = ?, attempts = d.attempts + 1, last_attempt_at = ?
                WHERE d.id IN (
                    SELECT wd.id
                      FROM webhook_deliveries wd
                     WHERE wd.status = 'pending'
                       AND NOT wd.is_test
                       AND wd.next_attempt_at <= ?
                       AND (wd.locked_until IS NULL OR wd.locked_until < ?)
                       AND EXISTS (
                           SELECT 1 FROM webhook_endpoints we
                            WHERE we.id = wd.endpoint_id AND we.enabled
                       )
                     ORDER BY wd.next_attempt_at, wd.id
                     LIMIT ?
                     FOR UPDATE SKIP LOCKED
                )
               RETURNING d.id, d.event_id, d.endpoint_id, d.attempts""",
            (lease_until, now, now, now, CLAIM_BATCH),
        ).fetchall()
        if not claimed_rows:
            return []
        ids = [row["id"] for row in claimed_rows]
        details = conn.execute(
            """SELECT d.id, d.event_id, d.endpoint_id, d.attempts, d.is_test,
                      e.type AS event_type, e.body,
                      ep.url, ep.secret_ciphertext
                 FROM webhook_deliveries d
                 JOIN webhook_events e ON e.id = d.event_id
                 JOIN webhook_endpoints ep ON ep.id = d.endpoint_id
                WHERE d.id = ANY(?)
                ORDER BY d.id""",
            (ids,),
        ).fetchall()
        return [dict(row) for row in details]


def _send_batch(claimed, *, send=None):
    from api import affiliate

    sender = send if send is not None else webhook_http.send
    cipher = _cipher()
    futures = []
    results = []

    for item in claimed:
        try:
            secret = cipher.decrypt(item["secret_ciphertext"].encode()).decode()
        except InvalidToken:
            results.append((item, webhook_http.SendResult(False, None, "secret_unreadable")))
            continue
        headers = {
            "PartnerType-Event-Id": item["event_id"],
            "PartnerType-Event-Type": item["event_type"],
            "PartnerType-Delivery-Attempt": str(item["attempts"]),
        }
        body_bytes = item["body"].encode("utf-8")
        futures.append((
            item,
            _pool().submit(
                sender,
                item["url"],
                body_bytes,
                headers,
                lambda raw, s=secret: affiliate.sign(s, raw),
            ),
        ))

    for item, future in futures:
        try:
            result = future.result()
        except Exception:
            result = webhook_http.SendResult(False, None, "connect")
        results.append((item, result))

    return results


def _host_of(url):
    try:
        return webhook_http.parse_webhook_url(url)[0]
    except ValueError:
        return ""


def _announce_disabled(endpoint_id, host):
    try:
        notif.notify_all_admins(
            "warning",
            t("A webhook address was switched off: {host}", host=notif.quoted(host)),
            t(
                "Deliveries to this address failed for 24 hours. Check the receiver, "
                "then switch the address on again in Settings, Integrations."
            ),
            "settings.html",
            title_key="ntf_webhook_disabled_title",
            body_key="ntf_webhook_disabled_body",
            params={"host": host},
        )
    except Exception as exc:
        logger.warning(
            "webhook_disabled_notification_failed type=%s",
            type(exc).__name__,
        )
    audit.log(None, "webhook.disabled", "webhook_endpoint", str(endpoint_id), host)


def _record(results, now):
    delivered = 0
    retrying = 0
    failed = 0
    disabled = []
    disable_cutoff = now - timedelta(seconds=DISABLE_AFTER_SECONDS)
    endpoint_ids = sorted({item["endpoint_id"] for item, _ in results})
    with get_conn() as conn:
        conn.begin()
        enabled_by_endpoint = {}
        if endpoint_ids:
            # Lock endpoints in ascending order before touching deliveries so lock order
            # matches _update() and _resend().
            ep_rows = conn.execute(
                """SELECT id, enabled
                     FROM webhook_endpoints
                    WHERE id = ANY(?)
                    ORDER BY id
                      FOR UPDATE""",
                (endpoint_ids,),
            ).fetchall()
            enabled_by_endpoint = {row["id"]: bool(row["enabled"]) for row in ep_rows}

        for item, result in results:
            endpoint_id = item["endpoint_id"]
            if result.ok:
                row = conn.execute(
                    """UPDATE webhook_deliveries
                          SET status = 'delivered',
                              delivered_at = ?,
                              last_status = ?,
                              last_error = NULL,
                              locked_until = NULL
                        WHERE id = ?
                          AND status = 'pending'
                          AND attempts = ?
                       RETURNING is_test""",
                    (now, result.status, item["id"], item["attempts"]),
                ).fetchone()
                if row is None:
                    continue
                delivered += 1
                is_test = bool(item.get("is_test") or row["is_test"])
                if not is_test and enabled_by_endpoint.get(endpoint_id, False):
                    conn.execute(
                        """UPDATE webhook_endpoints
                              SET consecutive_failures = 0,
                                  failing_since = NULL,
                                  last_success_at = ?
                            WHERE id = ?
                              AND enabled""",
                        (now, endpoint_id),
                    )
            else:
                ep_enabled = enabled_by_endpoint.get(endpoint_id, False)
                if item["attempts"] >= MAX_ATTEMPTS:
                    row = conn.execute(
                        """UPDATE webhook_deliveries
                              SET status = 'failed',
                                  last_status = ?,
                                  last_error = ?,
                                  locked_until = NULL
                            WHERE id = ?
                              AND status = 'pending'
                              AND attempts = ?
                           RETURNING is_test""",
                        (result.status, result.error, item["id"], item["attempts"]),
                    ).fetchone()
                    if row is None:
                        continue
                    failed += 1
                elif not ep_enabled:
                    row = conn.execute(
                        """UPDATE webhook_deliveries
                              SET status = 'failed',
                                  last_status = ?,
                                  last_error = 'endpoint_disabled',
                                  locked_until = NULL
                            WHERE id = ?
                              AND status = 'pending'
                              AND attempts = ?
                           RETURNING is_test""",
                        (result.status, item["id"], item["attempts"]),
                    ).fetchone()
                    if row is None:
                        continue
                    failed += 1
                else:
                    next_at = now + timedelta(seconds=RETRY_DELAYS[item["attempts"] - 1])
                    row = conn.execute(
                        """UPDATE webhook_deliveries
                              SET status = 'pending',
                                  next_attempt_at = ?,
                                  last_status = ?,
                                  last_error = ?,
                                  locked_until = NULL
                            WHERE id = ?
                              AND status = 'pending'
                              AND attempts = ?
                           RETURNING is_test""",
                        (next_at, result.status, result.error, item["id"], item["attempts"]),
                    ).fetchone()
                    if row is None:
                        continue
                    retrying += 1
                is_test = bool(item.get("is_test") or row["is_test"])
                if not is_test and ep_enabled:
                    conn.execute(
                        """UPDATE webhook_endpoints
                              SET consecutive_failures = consecutive_failures + 1,
                                  failing_since = COALESCE(failing_since, ?)
                            WHERE id = ?
                              AND enabled""",
                        (now, endpoint_id),
                    )
                    switched_off = conn.execute(
                        """UPDATE webhook_endpoints
                              SET enabled = FALSE,
                                  disabled_reason = 'failing',
                                  disabled_at = ?
                            WHERE id = ?
                              AND enabled
                              AND consecutive_failures >= ?
                              AND failing_since <= ?
                           RETURNING id, url""",
                        (
                            now,
                            endpoint_id,
                            DISABLE_AFTER_FAILURES,
                            disable_cutoff,
                        ),
                    ).fetchone()
                    if switched_off is not None:
                        enabled_by_endpoint[endpoint_id] = False
                        disabled.append((switched_off["id"], switched_off["url"]))
        for endpoint_id, _url in disabled:
            conn.execute(
                """UPDATE webhook_deliveries
                      SET status = 'failed',
                          last_error = 'endpoint_disabled',
                          locked_until = NULL
                    WHERE endpoint_id = ?
                      AND status = 'pending'
                      AND NOT is_test""",
                (endpoint_id,),
            )
    for endpoint_id, url in disabled:
        _announce_disabled(endpoint_id, _host_of(url))
    return delivered, retrying, failed


def tick(now=None, send=None):
    """Run one fan-out, claim, send and record cycle inside a system context."""
    with system_context("webhook delivery"):
        fanned_out = _fan_out(_now(now))
        claimed = _claim(_now(now))
        if not claimed:
            return {
                "fanned_out": fanned_out,
                "claimed": 0,
                "delivered": 0,
                "retrying": 0,
                "failed": 0,
            }
        results = _send_batch(claimed, send=send)
        delivered, retrying, failed = _record(results, _now(now))
        return {
            "fanned_out": fanned_out,
            "claimed": len(claimed),
            "delivered": delivered,
            "retrying": retrying,
            "failed": failed,
        }


# ─── RETENTION & BACKGROUND WORKER ───────────────────────────────────────────

def sweep(conn, now=None):
    """Delete webhook events older than RETENTION_DAYS (deliveries cascade)."""
    cutoff = _now(now) - timedelta(days=RETENTION_DAYS)
    return conn.execute(
        "DELETE FROM webhook_events WHERE created_at < ?",
        (cutoff,),
    ).rowcount


def _run():
    last_sweep = time.monotonic()
    while not _stop.is_set():
        try:
            tick()
        except Exception as exc:
            logger.error("webhook_tick_failed type=%s", type(exc).__name__)
        now_mono = time.monotonic()
        if now_mono - last_sweep >= SWEEP_EVERY_SECONDS:
            last_sweep = now_mono
            try:
                with system_context("webhook retention"), get_conn() as conn:
                    sweep(conn)
            except Exception as exc:
                logger.error("webhook_sweep_failed type=%s", type(exc).__name__)
        _stop.wait(POLL_SECONDS)


def start_worker(config):
    """Start the background delivery thread once per process (skipped in test)."""
    if getattr(config, "environment", None) == "test":
        return None
    global _worker
    with _worker_lock:
        if _worker is not None and _worker.is_alive():
            return _worker
        _stop.clear()
        thread = threading.Thread(
            target=_run,
            name="webhook-worker",
            daemon=True,
        )
        thread.start()
        _worker = thread
        return _worker


def stop_worker(timeout=2.0):
    """Stop the background delivery thread and wait for it to finish."""
    global _worker
    with _worker_lock:
        thread = _worker
        _stop.set()
    if thread is not None:
        thread.join(timeout=timeout)
    with _worker_lock:
        if _worker is thread and (thread is None or not thread.is_alive()):
            _worker = None


# ─── ADMIN API ───────────────────────────────────────────────────────────────

class WebhookError(Exception):
    """A refusal with the HTTP status, a stable code and optional retry delay."""

    def __init__(self, status, code, message, *, retry_after=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after


def _require_admin(user):
    from api.authz import can_manage_integrations
    if not can_manage_integrations(user):
        raise PermissionError(t("Only the administrator manages webhooks."))


def _parse_id(raw, *, not_found_message=None):
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise WebhookError(404, "not_found", not_found_message or t("Webhook address not found."))
    if value <= 0:
        raise WebhookError(404, "not_found", not_found_message or t("Webhook address not found."))
    return value


def _require_body(body, allowed_fields):
    if not isinstance(body, dict):
        raise WebhookError(
            400,
            "invalid_field",
            t("Field '{field}' must be an object.", field="body"),
        )
    unknown = sorted(set(body) - set(allowed_fields))
    if unknown:
        raise WebhookError(
            400,
            "invalid_field",
            t("Unknown fields: {fields}", fields=", ".join(unknown)),
        )
    return body


def _clean_url(value):
    message = t(
        "Enter an https address with a host name, for example https://hooks.example.com/partnertype."
    )
    if not isinstance(value, str):
        raise WebhookError(400, "invalid_url", message)
    cleaned = value.strip(" ")
    if len(cleaned) < MIN_URL:
        raise WebhookError(400, "invalid_url", message)
    try:
        webhook_http.parse_webhook_url(cleaned)
    except ValueError:
        raise WebhookError(400, "invalid_url", message)
    return cleaned


def _clean_events(value):
    message = t("Choose one or more events from the list.")
    if not isinstance(value, list) or not value:
        raise WebhookError(400, "invalid_events", message)
    seen = set()
    cleaned = []
    for item in value:
        if not isinstance(item, str) or item not in EVENTS or item in seen:
            raise WebhookError(400, "invalid_events", message)
        seen.add(item)
        cleaned.append(item)
    return cleaned


def _clean_description(value):
    if value is None:
        return ""
    message = t("Enter a short description of up to 100 characters.")
    if not isinstance(value, str):
        raise WebhookError(400, "invalid_description", message)
    if any(ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in value):
        raise WebhookError(400, "invalid_description", message)
    cleaned = value.strip(" ")
    if len(cleaned) > MAX_DESCRIPTION:
        raise WebhookError(400, "invalid_description", message)
    return cleaned


def _iso(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return _utc_iso(value)
    return str(value)


def _endpoint_view(row, pending=0):
    return {
        "id": row["id"],
        "url": row["url"],
        "description": row["description"],
        "events": list(row["events"]),
        "enabled": bool(row["enabled"]),
        "secret_fingerprint": row["secret_fingerprint"],
        "disabled_reason": row["disabled_reason"],
        "disabled_at": _iso(row["disabled_at"]),
        "consecutive_failures": int(row["consecutive_failures"]),
        "last_success_at": _iso(row["last_success_at"]),
        "created_at": _iso(row["created_at"]),
        "pending": int(pending),
    }


def _delivery_view(row):
    return {
        "id": row["id"],
        "event_id": row["event_id"],
        "type": row["type"],
        "status": row["status"],
        "attempts": int(row["attempts"]),
        "last_status": row["last_status"],
        "last_error": row["last_error"],
        "last_attempt_at": _iso(row["last_attempt_at"]),
        "next_attempt_at": _iso(row["next_attempt_at"]),
        "delivered_at": _iso(row["delivered_at"]),
        "is_test": bool(row["is_test"]),
        "created_at": _iso(row["created_at"]),
    }


def _qs_int(qs, name, *, default=None, minimum=1, maximum=None):
    values = qs.get(name) if isinstance(qs, dict) else None
    if not values or values[0] == "":
        return default
    try:
        value = int(values[0])
    except (TypeError, ValueError):
        raise WebhookError(
            400,
            "invalid_field",
            t("Field '{field}' has an invalid value.", field=name),
        )
    if value < minimum or (maximum is not None and value > maximum):
        raise WebhookError(
            400,
            "invalid_field",
            t("Field '{field}' has an invalid value.", field=name),
        )
    return value


def _list(user, groups, qs, body):
    _require_admin(user)
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT e.id, e.url, e.description, e.events, e.enabled,
                      e.secret_fingerprint, e.disabled_reason, e.disabled_at,
                      e.consecutive_failures, e.last_success_at, e.created_at,
                      (SELECT COUNT(*)
                         FROM webhook_deliveries wd
                        WHERE wd.endpoint_id = e.id
                          AND wd.status = 'pending'
                          AND NOT wd.is_test) AS pending
                 FROM webhook_endpoints e
                ORDER BY e.created_at DESC, e.id DESC"""
        ).fetchall()
    return 200, {
        "endpoints": [_endpoint_view(row, row["pending"]) for row in rows],
        "events": list(EVENTS),
        "max_endpoints": MAX_ENDPOINTS,
    }


def _create(user, groups, qs, body):
    _require_admin(user)
    payload = _require_body(body, {"url", "events", "description"})
    url = _clean_url(payload.get("url"))
    events = _clean_events(payload.get("events"))
    description = _clean_description(payload.get("description", ""))

    raw_secret = new_secret()
    ciphertext = _cipher().encrypt(raw_secret.encode()).decode()
    fingerprint = _fingerprint(raw_secret)

    with get_conn() as conn:
        conn.begin()
        conn.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended('webhook_endpoints:create', 0))"
        )
        count = conn.execute(
            "SELECT COUNT(*) AS count FROM webhook_endpoints"
        ).fetchone()["count"]
        if count >= MAX_ENDPOINTS:
            raise WebhookError(
                409,
                "too_many_endpoints",
                t("At most {count} webhook addresses are allowed.", count=MAX_ENDPOINTS),
            )
        row = conn.execute(
            """INSERT INTO webhook_endpoints (
                   url, description, events, secret_ciphertext,
                   secret_fingerprint, enabled, created_by
               )
               VALUES (?, ?, ?, ?, ?, FALSE, ?)
               RETURNING id, url, description, events, enabled, secret_fingerprint,
                         disabled_reason, disabled_at, consecutive_failures,
                         last_success_at, created_at""",
            (url, description, events, ciphertext, fingerprint, user.get("id")),
        ).fetchone()
    audit.log(user, "webhook.create", "webhook_endpoint", str(row["id"]), _host_of(row["url"]))
    return 201, {"endpoint": _endpoint_view(row, 0), "secret": raw_secret}


def _test(user, groups, qs, body):
    from api import affiliate
    from api.gateway import limits

    _require_admin(user)
    endpoint_id = _parse_id(groups["id"])

    with get_conn() as conn:
        endpoint = conn.execute(
            "SELECT id, url, secret_ciphertext FROM webhook_endpoints WHERE id = ?",
            (endpoint_id,),
        ).fetchone()
    if endpoint is None:
        raise WebhookError(404, "not_found", t("Webhook address not found."))

    allowed, retry_after = limits.consume(
        f"webhooks:test:{endpoint_id}",
        TEST_RATE_LIMIT,
        TEST_RATE_WINDOW,
    )
    if not allowed:
        raise WebhookError(
            429,
            "rate_limited",
            t("Too many requests. Try again shortly."),
            retry_after=retry_after,
        )

    now = datetime.now(timezone.utc)
    event_id = "evt_" + uuid.uuid4().hex
    event_body = json.dumps(
        {
            "id": event_id,
            "type": TEST_EVENT,
            "api_version": API_VERSION,
            "created": _utc_iso(now),
            "data": {"endpoint_id": endpoint_id},
        },
        separators=(",", ":"),
        sort_keys=True,
    )

    with get_conn() as conn:
        conn.begin()
        conn.execute(
            """INSERT INTO webhook_events (id, type, body, fanned_out_at)
               VALUES (?, ?, ?, ?)""",
            (event_id, TEST_EVENT, event_body, now),
        )
        delivery_row = conn.execute(
            """INSERT INTO webhook_deliveries (
                   event_id, endpoint_id, status, attempts,
                   next_attempt_at, last_attempt_at, is_test
               )
               VALUES (?, ?, 'pending', 1, ?, ?, TRUE)
               RETURNING id""",
            (event_id, endpoint_id, now, now),
        ).fetchone()
        delivery_id = delivery_row["id"]

    try:
        raw_secret = _cipher().decrypt(endpoint["secret_ciphertext"].encode()).decode()
    except InvalidToken:
        result = webhook_http.SendResult(False, None, "secret_unreadable")
    else:
        headers = {
            "PartnerType-Event-Id": event_id,
            "PartnerType-Event-Type": TEST_EVENT,
            "PartnerType-Delivery-Attempt": "1",
        }
        try:
            result = webhook_http.send(
                endpoint["url"],
                event_body.encode("utf-8"),
                headers,
                lambda raw, s=raw_secret: affiliate.sign(s, raw),
            )
        except Exception:
            result = webhook_http.SendResult(False, None, "connect")

    finished_at = datetime.now(timezone.utc)
    with get_conn() as conn:
        conn.begin()
        if result.ok:
            conn.execute(
                """UPDATE webhook_deliveries
                      SET status = 'delivered',
                          delivered_at = ?,
                          last_status = ?,
                          last_error = NULL
                    WHERE id = ?""",
                (finished_at, result.status, delivery_id),
            )
        else:
            conn.execute(
                """UPDATE webhook_deliveries
                      SET status = 'failed',
                          last_status = ?,
                          last_error = ?
                    WHERE id = ?""",
                (result.status, result.error, delivery_id),
            )

    audit.log(user, "webhook.test", "webhook_endpoint", str(endpoint_id), _host_of(endpoint["url"]))
    return 200, {
        "delivered": bool(result.ok),
        "status": result.status,
        "error": result.error,
        "delivery_id": delivery_id,
        "event_id": event_id,
    }


def _update(user, groups, qs, body):
    _require_admin(user)
    endpoint_id = _parse_id(groups["id"])
    payload = _require_body(body, {"url", "description", "events", "enabled"})

    new_url = _clean_url(payload["url"]) if "url" in payload else None
    new_description = _clean_description(payload["description"]) if "description" in payload else None
    new_events = _clean_events(payload["events"]) if "events" in payload else None
    if "enabled" in payload and not isinstance(payload["enabled"], bool):
        raise WebhookError(
            400,
            "invalid_field",
            t("Field '{field}' must be true or false.", field="enabled"),
        )

    with get_conn() as conn:
        conn.begin()
        existing = conn.execute(
            """SELECT id, url, description, events, enabled
                 FROM webhook_endpoints
                WHERE id = ?
                  FOR UPDATE""",
            (endpoint_id,),
        ).fetchone()
        if existing is None:
            raise WebhookError(404, "not_found", t("Webhook address not found."))

        url = new_url if "url" in payload else existing["url"]
        description = new_description if "description" in payload else existing["description"]
        events = new_events if "events" in payload else list(existing["events"])
        enabled = payload["enabled"] if "enabled" in payload else bool(existing["enabled"])

        turning_on = (not existing["enabled"]) and enabled
        turning_off = "enabled" in payload and not enabled

        if turning_on:
            updated = conn.execute(
                """UPDATE webhook_endpoints
                      SET url = ?,
                          description = ?,
                          events = ?,
                          enabled = TRUE,
                          consecutive_failures = 0,
                          failing_since = NULL,
                          disabled_reason = NULL,
                          disabled_at = NULL
                    WHERE id = ?
                   RETURNING id, url, description, events, enabled, secret_fingerprint,
                             disabled_reason, disabled_at, consecutive_failures,
                             last_success_at, created_at""",
                (url, description, events, endpoint_id),
            ).fetchone()
        else:
            updated = conn.execute(
                """UPDATE webhook_endpoints
                      SET url = ?,
                          description = ?,
                          events = ?,
                          enabled = ?
                    WHERE id = ?
                   RETURNING id, url, description, events, enabled, secret_fingerprint,
                             disabled_reason, disabled_at, consecutive_failures,
                             last_success_at, created_at""",
                (url, description, events, enabled, endpoint_id),
            ).fetchone()

        if turning_off:
            conn.execute(
                """UPDATE webhook_deliveries
                      SET status = 'failed',
                          last_error = 'endpoint_disabled',
                          locked_until = NULL
                    WHERE endpoint_id = ?
                      AND status = 'pending'
                      AND NOT is_test""",
                (endpoint_id,),
            )

        pending = conn.execute(
            """SELECT COUNT(*) AS count
                 FROM webhook_deliveries
                WHERE endpoint_id = ?
                  AND status = 'pending'
                  AND NOT is_test""",
            (endpoint_id,),
        ).fetchone()["count"]

    audit.log(user, "webhook.update", "webhook_endpoint", str(updated["id"]), _host_of(updated["url"]))
    return 200, {"endpoint": _endpoint_view(updated, pending)}


def _delete(user, groups, qs, body):
    _require_admin(user)
    endpoint_id = _parse_id(groups["id"])
    with get_conn() as conn:
        conn.begin()
        row = conn.execute(
            "DELETE FROM webhook_endpoints WHERE id = ? RETURNING id, url",
            (endpoint_id,),
        ).fetchone()
    if row is None:
        raise WebhookError(404, "not_found", t("Webhook address not found."))
    audit.log(user, "webhook.delete", "webhook_endpoint", str(row["id"]), _host_of(row["url"]))
    return 200, {"deleted": True}


def _rotate(user, groups, qs, body):
    _require_admin(user)
    endpoint_id = _parse_id(groups["id"])
    raw_secret = new_secret()
    ciphertext = _cipher().encrypt(raw_secret.encode()).decode()
    fingerprint = _fingerprint(raw_secret)
    with get_conn() as conn:
        conn.begin()
        row = conn.execute(
            """UPDATE webhook_endpoints
                  SET secret_ciphertext = ?, secret_fingerprint = ?
                WHERE id = ?
               RETURNING id""",
            (ciphertext, fingerprint, endpoint_id),
        ).fetchone()
    if row is None:
        raise WebhookError(404, "not_found", t("Webhook address not found."))
    audit.log(user, "webhook.secret", "webhook_endpoint", str(endpoint_id), fingerprint)
    return 200, {"secret": raw_secret, "secret_fingerprint": fingerprint}


def _deliveries(user, groups, qs, body):
    _require_admin(user)
    endpoint_id = _parse_id(groups["id"])
    limit = _qs_int(
        qs,
        "limit",
        default=DEFAULT_DELIVERIES_LIMIT,
        minimum=1,
        maximum=MAX_DELIVERIES_LIMIT,
    )
    before = _qs_int(qs, "before", default=None, minimum=1)

    with get_conn() as conn:
        exists = conn.execute(
            "SELECT 1 FROM webhook_endpoints WHERE id = ?",
            (endpoint_id,),
        ).fetchone()
        if exists is None:
            raise WebhookError(404, "not_found", t("Webhook address not found."))
        if before is None:
            rows = conn.execute(
                """SELECT d.id, d.event_id, e.type, d.status, d.attempts,
                          d.last_status, d.last_error, d.last_attempt_at,
                          d.next_attempt_at, d.delivered_at, d.is_test, d.created_at
                     FROM webhook_deliveries d
                     JOIN webhook_events e ON e.id = d.event_id
                    WHERE d.endpoint_id = ?
                    ORDER BY d.id DESC
                    LIMIT ?""",
                (endpoint_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT d.id, d.event_id, e.type, d.status, d.attempts,
                          d.last_status, d.last_error, d.last_attempt_at,
                          d.next_attempt_at, d.delivered_at, d.is_test, d.created_at
                     FROM webhook_deliveries d
                     JOIN webhook_events e ON e.id = d.event_id
                    WHERE d.endpoint_id = ?
                      AND d.id < ?
                    ORDER BY d.id DESC
                    LIMIT ?""",
                (endpoint_id, before, limit),
            ).fetchall()

    return 200, {"deliveries": [_delivery_view(row) for row in rows]}


def _resend(user, groups, qs, body):
    _require_admin(user)
    not_found = t("Webhook delivery not found.")
    delivery_id = _parse_id(groups["id"], not_found_message=not_found)
    now = datetime.now(timezone.utc)

    with get_conn() as conn:
        conn.begin()
        lookup = conn.execute(
            "SELECT endpoint_id FROM webhook_deliveries WHERE id = ?",
            (delivery_id,),
        ).fetchone()
        if lookup is None:
            raise WebhookError(404, "not_found", not_found)

        # Lock the endpoint row before the delivery row so lock order matches _update().
        ep_row = conn.execute(
            """SELECT enabled
                 FROM webhook_endpoints
                WHERE id = ?
                  FOR SHARE""",
            (lookup["endpoint_id"],),
        ).fetchone()
        if ep_row is None:
            raise WebhookError(404, "not_found", not_found)

        row = conn.execute(
            """SELECT d.id, d.event_id, d.endpoint_id, d.status, d.is_test,
                      e.type
                 FROM webhook_deliveries d
                 JOIN webhook_events e ON e.id = d.event_id
                WHERE d.id = ?
                  FOR UPDATE OF d""",
            (delivery_id,),
        ).fetchone()
        if row is None:
            raise WebhookError(404, "not_found", not_found)
        if row["is_test"]:
            raise WebhookError(
                409,
                "test_delivery",
                t("Send a new test from the endpoint instead."),
            )
        if not ep_row["enabled"]:
            raise WebhookError(
                409,
                "endpoint_off",
                t("Switch the webhook address on before sending again."),
            )
        if row["status"] == "pending":
            raise WebhookError(
                409,
                "already_pending",
                t("This delivery is already queued to be sent."),
            )
        updated = conn.execute(
            """UPDATE webhook_deliveries
                  SET status = 'pending',
                      attempts = 0,
                      next_attempt_at = ?,
                      locked_until = NULL,
                      last_status = NULL,
                      last_error = NULL,
                      delivered_at = NULL
                WHERE id = ?
               RETURNING id, event_id, status, attempts, last_status, last_error,
                         last_attempt_at, next_attempt_at, delivered_at,
                         is_test, created_at""",
            (now, delivery_id),
        ).fetchone()

    audit.log(user, "webhook.resend", "webhook_delivery", str(delivery_id), str(delivery_id))
    view_row = {**dict(updated), "type": row["type"]}
    return 200, {"delivery": _delivery_view(view_row)}


_ROUTES = {
    "webhooks_list": _list,
    "webhooks_create": _create,
    "webhooks_update": _update,
    "webhooks_delete": _delete,
    "webhooks_secret": _rotate,
    "webhooks_test": _test,
    "webhooks_deliveries": _deliveries,
    "webhooks_resend": _resend,
}


def handle_route(action, user, groups, qs, body):
    """Run one routed webhook action; refusals become their status codes."""
    try:
        return _ROUTES[action](user, groups, qs, body)
    except WebhookError as exc:
        payload = {"error": exc.message, "code": exc.code}
        if exc.retry_after is not None:
            payload["retry_after"] = exc.retry_after
        return exc.status, payload
    except PermissionError as exc:
        return 403, {"error": str(exc)}
    except ValueError as exc:
        return 400, {"error": str(exc)}
