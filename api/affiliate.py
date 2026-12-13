"""Affiliate programme: referral links and shop orders that earn commission.

A partner shares a personal link (/r/<code>). The producer's shop remembers the
code after the visitor's consent and, when that visitor pays, sends a signed
webhook here. The order becomes a conversion: PENDING until a person (or the
administrator's auto-approval after the refund window) approves it, and then a
won lead of the partner, so the existing commission rules, payouts and
statistics apply to it unchanged (api/leads.py, create_affiliate_lead).

The webhook is its own door, not the read-only /api/v1 gateway, and it has no
session or API key: the shop proves itself with an HMAC-SHA256 signature made
with the instance's affiliate secret.

    PartnerType-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>

An order keeps only its order id, net amount, currency, time, partner code or
click id and a keyed HMAC-SHA256 digest of the body. The buyer's e-mail, when the shop sends
its SHA-256 (as `buyer_email_sha256`) or Stripe sends the address itself, is
read in memory for one comparison with the partner's e-mail and stored
nowhere; the buyer's name and IP address are never read. See
docs/AFFILIATE.md.
"""
import base64
import calendar
import hashlib
import hmac
import io
import ipaddress
import json
import logging
import re
import secrets
import string
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken
import segno

from api import audit
from api import webhooks
from api.config import secret as config_secret
from api.db import get_conn
from api.i18n import N_, t
from api.postgres import IntegrityError, system_context

logger = logging.getLogger(__name__)

SIGNATURE_HEADER = "PartnerType-Signature"
SIGNATURE_TOLERANCE_SECONDS = 300
MAX_BODY_BYTES = 64 * 1024
WEBHOOK_PER_MINUTE = 120
CLICKS_PER_MINUTE_PER_VISITOR = 30
CLICKS_PER_MINUTE = 1200
# Clicks are kept for counting and for click-id attribution, then swept by
# api.db.run_maintenance.
CLICK_RETENTION_DAYS = 400
MAX_SHOP_URL = 500
SNIPPET_FILE = Path(__file__).resolve().parent.parent / "js" / "pt-ref.js"

SECRET_PREFIX = "ptw_"
FINGERPRINT_CHARS = 8
CODE_LENGTH = 10
_CODE_ALPHABET = string.ascii_lowercase + string.digits
MAX_ORDER_ID = 128
# The oldest order a shop may still report; anything older is a mistake.
MAX_ORDER_AGE_DAYS = 365
# A refund that arrives before its order waits for it as long as that order
# may still be reported: a refund comes after its order was placed, so this
# covers any order the shop may yet send. Forgetting it sooner would let a
# late order (a re-sent backlog) look payable and be approved automatically.
EARLY_REFUND_RETENTION_DAYS = MAX_ORDER_AGE_DAYS

KEY_ENABLED = "affiliate_enabled"
KEY_SHOP_URL = "affiliate_shop_url"
KEY_COOKIE_DAYS = "affiliate_cookie_days"
KEY_AUTO_APPROVE = "affiliate_auto_approve"
KEY_AUTO_APPROVE_DAYS = "affiliate_auto_approve_days"
KEY_RECURRING_MONTHS = "affiliate_recurring_months"
MAX_RECURRING_MONTHS = 60
KEY_MAX_LINKS = "affiliate_max_links"
MAX_LINKS_LIMIT = 100
KEY_FLAG_FAST_PURCHASE = "affiliate_flag_fast_purchase"
KEY_FAST_PURCHASE_SECONDS = "affiliate_fast_purchase_seconds"
FAST_PURCHASE_MAX_SECONDS = 120
KEY_FLAG_CLICK_ORDERS = "affiliate_flag_click_orders"
KEY_CLICK_ORDERS_LIMIT = "affiliate_click_orders_limit"
KEY_FLAG_REFUND_SHARE = "affiliate_flag_refund_share"
KEY_REFUND_SHARE_PERCENT = "affiliate_refund_share_percent"
KEY_REFUND_SHARE_WINDOW = "affiliate_refund_share_window"
KEY_REFUND_SHARE_MIN_ORDERS = "affiliate_refund_share_min_orders"
KEY_FLAG_SELF_REFERRAL = "affiliate_flag_self_referral"
MAX_LINK_ROWS = 500
# Calendar grace days beyond the configured renewal months so anniversary invoices
# finalized a few hours late still qualify.
RENEWAL_WINDOW_GRACE_DAYS = 3

DEFAULTS = {
    KEY_ENABLED: "0",
    KEY_SHOP_URL: "",
    KEY_COOKIE_DAYS: "30",
    KEY_AUTO_APPROVE: "0",
    KEY_AUTO_APPROVE_DAYS: "14",
    KEY_RECURRING_MONTHS: "0",
    KEY_MAX_LINKS: "10",
    KEY_FLAG_FAST_PURCHASE: "1",
    KEY_FAST_PURCHASE_SECONDS: "10",
    KEY_FLAG_CLICK_ORDERS: "1",
    KEY_CLICK_ORDERS_LIMIT: "3",
    KEY_FLAG_REFUND_SHARE: "1",
    KEY_REFUND_SHARE_PERCENT: "30",
    KEY_REFUND_SHARE_WINDOW: "20",
    KEY_REFUND_SHARE_MIN_ORDERS: "5",
    KEY_FLAG_SELF_REFERRAL: "1",
}

CONVERSION_STATUSES = (
    "pending", "unattributed", "approved", "rejected", "refunded",
    "refund_after_approval", "reversed",
)
# Reason codes an order may carry (in display order); an order with any code
# waits for a person and is never approved automatically.
FLAG_CODES = ("self_referral", "click_orders", "refund_share", "fast_purchase")

STRIPE_SIGNATURE_HEADER = "Stripe-Signature"
STRIPE_PAID_EVENTS = ("checkout.session.completed", "checkout.session.async_payment_succeeded")
STRIPE_INVOICE_EVENT = "invoice.paid"
STRIPE_REFUND_EVENT = "charge.refunded"
# Currencies Stripe counts in whole units rather than hundredths.
STRIPE_ZERO_DECIMAL = frozenset(
    "BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF".split())
_STRIPE_SECRET_RE = re.compile(r"^whsec_[A-Za-z0-9+/=_-]{8,200}$")
# A Stripe promotion code id, the same shape the coupon table accepts.
_PROMO_RE = re.compile(r"^promo_[A-Za-z0-9_]{1,122}$")
# Most discount entries read from one Checkout session.
MAX_STRIPE_DISCOUNTS = 10

ORDER_PAID = "order.paid"
ORDER_REFUNDED = "order.refunded"
PING = "ping"
EVENTS = (ORDER_PAID, ORDER_REFUNDED, PING)
_EVENT_FIELDS = {
    "event", "order_id", "amount", "currency", "ref", "occurred_at", "subscription_id",
    "coupon", "buyer_email_sha256",
}

_ORDER_ID_RE = re.compile(r"^[\x21-\x7e]{1,128}$")
_REF_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_AMOUNT_RE = re.compile(r"^\d{1,12}(\.\d{1,2})?$")
# The SHA-256 of a buyer e-mail, as hex; always used with `fullmatch`.
_BUYER_HASH_RE = re.compile(r"[0-9A-Fa-f]{64}")
# The longest e-mail address there is; anything longer is not hashed.
MAX_EMAIL_LENGTH = 320


def money(value):
    """An amount as an exact two-place Decimal, from text, int or float.

    The database layer hands NUMERIC back as int or float; going through its
    text form keeps 99.99 from turning into 99.98999...
    """
    return Decimal(str(value)).quantize(Decimal("0.01"))


class AffiliateError(Exception):
    """A refusal with the HTTP status and a stable code for the caller."""

    def __init__(self, status, code, message, headers=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.headers = headers or {}


# ─── SETTINGS ────────────────────────────────────────────────────────────────

def _read_settings(conn):
    rows = conn.execute(
        "SELECT key, value FROM settings WHERE key = ANY(?)",
        (list(DEFAULTS) + ["currency"],),
    ).fetchall()
    stored = {row["key"]: row["value"] for row in rows}
    values = {key: stored.get(key, default) for key, default in DEFAULTS.items()}
    values["currency"] = (stored.get("currency") or "PLN").strip().upper()
    return values


def current_settings():
    """The affiliate settings with their defaults, and the instance currency."""
    conn = get_conn()
    try:
        return _read_settings(conn)
    finally:
        conn.close()


def is_enabled():
    return current_settings()[KEY_ENABLED] == "1"


def _parse_switch(value, field):
    if not isinstance(value, bool):
        raise ValueError(t("Field '{field}' must be true or false.", field=field))
    return "1" if value else "0"


def _parse_days(value, field):
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 365:
        raise ValueError(t("Field '{field}' must be a whole number of days from 1 to 365.",
                           field=field))
    return str(value)


def _parse_months(value, field):
    if (isinstance(value, bool) or not isinstance(value, int)
            or not 0 <= value <= MAX_RECURRING_MONTHS):
        raise ValueError(t("Field '{field}' must be a whole number of months from 0 to {max}.",
                           field=field, max=MAX_RECURRING_MONTHS))
    return str(value)


def _int_range(low, high):
    """A settings parser for a whole number from `low` to `high`."""
    def parse(value, field):
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise ValueError(t("Field '{field}' must be a whole number from {min} to {max}.",
                               field=field, min=low, max=high))
        return str(value)
    return parse


_parse_max_links = _int_range(1, MAX_LINKS_LIMIT)


def parse_shop_url(value):
    """The one address /r/ may send a visitor to.

    https only (plain http just for a shop on this machine), no credentials and
    no fragment, so the redirect cannot be bent into anything else.
    """
    if not isinstance(value, str):
        raise ValueError(t("Enter the shop address."))
    value = value.strip()
    if value == "":
        return ""
    invalid = ValueError(t("Enter the full shop address, starting with https://."))
    if len(value) > MAX_SHOP_URL or any(ord(char) < 33 for char in value):
        raise invalid
    try:
        parts = urlsplit(value)
        host = parts.hostname or ""
        port = parts.port
    except ValueError:
        raise invalid
    local = host in ("localhost", "127.0.0.1")
    if (parts.scheme not in ("https", "http") or (parts.scheme == "http" and not local)
            or not host or parts.username is not None or parts.password is not None
            or parts.fragment or port == 0):
        raise invalid
    return value


_SETTING_FIELDS = {
    "enabled": (KEY_ENABLED, _parse_switch),
    "shop_url": (KEY_SHOP_URL, lambda value, field: parse_shop_url(value)),
    "cookie_days": (KEY_COOKIE_DAYS, _parse_days),
    "auto_approve": (KEY_AUTO_APPROVE, _parse_switch),
    "auto_approve_days": (KEY_AUTO_APPROVE_DAYS, _parse_days),
    "recurring_months": (KEY_RECURRING_MONTHS, _parse_months),
    "max_links": (KEY_MAX_LINKS, _parse_max_links),
    "flag_fast_purchase": (KEY_FLAG_FAST_PURCHASE, _parse_switch),
    "fast_purchase_seconds": (KEY_FAST_PURCHASE_SECONDS,
                              _int_range(1, FAST_PURCHASE_MAX_SECONDS)),
    "flag_click_orders": (KEY_FLAG_CLICK_ORDERS, _parse_switch),
    "click_orders_limit": (KEY_CLICK_ORDERS_LIMIT, _int_range(2, 50)),
    "flag_refund_share": (KEY_FLAG_REFUND_SHARE, _parse_switch),
    "refund_share_percent": (KEY_REFUND_SHARE_PERCENT, _int_range(1, 100)),
    "refund_share_window": (KEY_REFUND_SHARE_WINDOW, _int_range(5, 100)),
    "refund_share_min_orders": (KEY_REFUND_SHARE_MIN_ORDERS, _int_range(1, 100)),
    "flag_self_referral": (KEY_FLAG_SELF_REFERRAL, _parse_switch),
}


def _require_settings_admin(user):
    from api.authz import can_manage_integrations
    if not can_manage_integrations(user):
        raise PermissionError(t("Only the administrator configures the affiliate programme."))


def snippet(cookie_days):
    """The code the administrator pastes into the shop."""
    source = SNIPPET_FILE.read_text(encoding="utf-8")
    return (f"<script>window.PartnerTypeRefDays = {int(cookie_days)};</script>\n"
            f"<script>\n{source}</script>\n")


def settings_view(user):
    """Everything the Affiliate settings screen shows; never a secret."""
    from api.config import Config
    _require_settings_admin(user)
    conn = get_conn()
    try:
        values = _read_settings(conn)
        secrets_ = secret_state(conn)
    finally:
        conn.close()
    base = Config.load().base_url

    def described(kind):
        state = secrets_.get(kind)
        return None if state is None else {
            "fingerprint": state["fingerprint"],
            "created_at": _iso(state["created_at"])}

    return {
        "enabled": values[KEY_ENABLED] == "1",
        "shop_url": values[KEY_SHOP_URL],
        "cookie_days": int(values[KEY_COOKIE_DAYS]),
        "auto_approve": values[KEY_AUTO_APPROVE] == "1",
        "auto_approve_days": int(values[KEY_AUTO_APPROVE_DAYS]),
        "recurring_months": int(values[KEY_RECURRING_MONTHS]),
        "max_links": int(values[KEY_MAX_LINKS]),
        "flag_fast_purchase": values[KEY_FLAG_FAST_PURCHASE] == "1",
        "fast_purchase_seconds": int(values[KEY_FAST_PURCHASE_SECONDS]),
        "flag_click_orders": values[KEY_FLAG_CLICK_ORDERS] == "1",
        "click_orders_limit": int(values[KEY_CLICK_ORDERS_LIMIT]),
        "flag_refund_share": values[KEY_FLAG_REFUND_SHARE] == "1",
        "refund_share_percent": int(values[KEY_REFUND_SHARE_PERCENT]),
        "refund_share_window": int(values[KEY_REFUND_SHARE_WINDOW]),
        "refund_share_min_orders": int(values[KEY_REFUND_SHARE_MIN_ORDERS]),
        "flag_self_referral": values[KEY_FLAG_SELF_REFERRAL] == "1",
        "currency": values["currency"],
        "webhook_url": f"{base}/api/affiliate/webhook",
        "stripe_webhook_url": f"{base}/api/affiliate/stripe",
        "stripe_secret": described("stripe"),
        "secret": described("webhook"),
        "snippet": snippet(values[KEY_COOKIE_DAYS]),
    }


def update_settings(user, data):
    """Change any of the affiliate settings; each value that changes is
    audited, and a value saved again as it was leaves no entry."""
    _require_settings_admin(user)
    if not isinstance(data, dict) or not data:
        raise ValueError(t("No data to update."))
    unknown = sorted(set(data) - set(_SETTING_FIELDS))
    if unknown:
        raise ValueError(t("Unknown field: {field}.", field=unknown[0][:40]))
    updates = {}
    for name, value in data.items():
        key, parse = _SETTING_FIELDS[name]
        updates[key] = parse(value, name)
    with get_conn() as conn:
        # The pair is judged as it will be stored: an incoming value together
        # with the stored other one.
        stored = _read_settings(conn)
        merged = {**stored, **updates}
        window = int(merged[KEY_REFUND_SHARE_WINDOW])
        if int(merged[KEY_REFUND_SHARE_MIN_ORDERS]) > window:
            raise ValueError(t(
                "The minimum number of orders can be at most the number of recent orders "
                "counted ({max}).", max=window))
        for key, value in updates.items():
            conn.execute(
                """INSERT INTO settings (key, value) VALUES (?, ?)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
                (key, value))
    for key, value in updates.items():
        if stored.get(key) != value:
            audit.log(user, "affiliate.settings", "settings", key, value)
    return settings_view(user)


def send_test_event(user):
    """Sign a ping with the stored secret and run it through the webhook
    exactly as a shop's request would go; report what the shop would see."""
    _require_settings_admin(user)
    conn = get_conn()
    try:
        secret = _load_secret(conn, "webhook")
    finally:
        conn.close()
    if secret is None:
        raise AffiliateError(409, "no_secret", t("Create the signing secret first."))
    body = json.dumps({"event": PING}).encode()
    try:
        status, payload = receive_webhook({SIGNATURE_HEADER: sign(secret, body)}, body,
                                          test_event=True)
    except AffiliateError as exc:
        return {"ok": False, "status": exc.status, "code": exc.code, "error": exc.message}
    return {"ok": status == 200, "status": status, "response": payload}


# ─── SECRETS ─────────────────────────────────────────────────────────────────

def _cipher():
    """A key derived from the instance session secret, never stored.

    A signature can only be checked with the secret itself, so unlike an API
    key it is kept encrypted rather than hashed (the same scheme as second
    factor secrets, with its own derivation). Rotating the session secret makes
    it unreadable; the administrator then creates a new one.
    """
    material = config_secret("PARTNERTYPE_SESSION_SECRET", True).encode()
    digest = hashlib.sha256(b"partnertype-affiliate:" + material).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _body_digest(body):
    """The keyed digest of a received order body that is kept with the order.

    An HMAC-SHA256 under a key derived from the instance session secret (its
    own derivation), so a reader of the database who guesses a buyer e-mail
    cannot rebuild a body that carries it (the generic `buyer_email_sha256`
    field or Stripe's own e-mail fields) and test the guess against the
    stored value. Nothing compares stored digests; a rotated session secret
    only changes the digests of later orders.
    """
    material = config_secret("PARTNERTYPE_SESSION_SECRET", True).encode()
    key = hashlib.sha256(b"partnertype-affiliate-body:" + material).digest()
    return hmac.new(key, body, hashlib.sha256).hexdigest()


def _fingerprint(raw):
    return raw[:len(SECRET_PREFIX) + FINGERPRINT_CHARS]


def _store_secret(conn, kind, raw, user_id):
    conn.execute(
        """INSERT INTO affiliate_secrets (kind, ciphertext, fingerprint, created_by)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (kind) DO UPDATE
              SET ciphertext = EXCLUDED.ciphertext,
                  fingerprint = EXCLUDED.fingerprint,
                  created_at = now(),
                  created_by = EXCLUDED.created_by""",
        (kind, _cipher().encrypt(raw.encode()).decode(), _fingerprint(raw), user_id),
    )


def create_webhook_secret(user):
    """Create or rotate the shop's signing secret; the only time it is shown.

    The previous secret stops working at once.
    """
    _require_settings_admin(user)
    raw = SECRET_PREFIX + secrets.token_urlsafe(32)
    with get_conn() as conn:
        _store_secret(conn, "webhook", raw, user["id"])
    audit.log(user, "affiliate.secret", "settings", "affiliate", _fingerprint(raw))
    return {"secret": raw, "fingerprint": _fingerprint(raw)}


def set_stripe_secret(user, raw):
    """Store the signing secret of the Stripe endpoint, pasted from Stripe."""
    _require_settings_admin(user)
    raw = raw.strip() if isinstance(raw, str) else ""
    if not _STRIPE_SECRET_RE.fullmatch(raw):
        raise ValueError(t("Paste the endpoint's signing secret from Stripe; "
                           "it starts with whsec_."))
    with get_conn() as conn:
        _store_secret(conn, "stripe", raw, user["id"])
    audit.log(user, "affiliate.stripe_secret", "settings", "affiliate", _fingerprint(raw))
    return settings_view(user)


def secret_state(conn):
    """{kind: {fingerprint, created_at}} without the secrets themselves."""
    rows = conn.execute(
        "SELECT kind, fingerprint, created_at FROM affiliate_secrets").fetchall()
    return {row["kind"]: {"fingerprint": row["fingerprint"],
                          "created_at": row["created_at"]} for row in rows}


def _load_secret(conn, kind):
    row = conn.execute(
        "SELECT ciphertext FROM affiliate_secrets WHERE kind = ?", (kind,)).fetchone()
    if row is None:
        return None
    try:
        return _cipher().decrypt(row["ciphertext"].encode()).decode()
    except InvalidToken:
        logger.error("affiliate_secret_unreadable kind=%s", kind)
        return None


# ─── LINKS ───────────────────────────────────────────────────────────────────

MAX_LINK_NAME = 60
MAX_LANDING_PATH = 300
_LINK_FIELDS = {"name", "landing_path"}
_ADMIN_LINK_FIELDS = {"partner_id", "name", "landing_path"}
_UNSET = object()
_BIDI_CONTROLS = frozenset((
    0x061C, 0x200B, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A), 0xFEFF,
))
_PERCENT_RE = re.compile(r"%([0-9A-Fa-f]{2})?")
_DEFAULT_PORTS = {"https": 443, "http": 80}


def _new_code():
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(CODE_LENGTH))


def _live_link(conn, partner_id):
    return conn.execute(
        """SELECT id, code, created_at FROM affiliate_links
            WHERE partner_id = ? AND revoked_at IS NULL AND name IS NULL""",
        (partner_id,),
    ).fetchone()


def parse_link_name(value):
    """Validate and trim a referral link name."""
    invalid = ValueError(t("A link name has 1 to 60 characters."))
    if not isinstance(value, str):
        raise invalid
    if any(unicodedata.category(ch) == "Cc" or ord(ch) in _BIDI_CONTROLS for ch in value):
        raise invalid
    value = value.strip()
    if not value or len(value) > MAX_LINK_NAME:
        raise invalid
    return value


def parse_landing_path(value):
    """Validate an optional landing path on the configured shop origin.

    Only a relative path (with an optional query string) is stored; never a
    scheme, host, backslash, fragment, userinfo marker or control escape.
    """
    if value is None:
        return None
    invalid = ValueError(t(
        "A page in the shop is a path that starts with a single /, "
        "for example /pricing or /offer?utm_source=newsletter."
    ))
    if not isinstance(value, str):
        raise invalid
    value = value.strip(" ")
    if value == "":
        return None
    if len(value) > MAX_LANDING_PATH:
        raise invalid
    if not value.startswith("/") or value.startswith("//") or value.startswith("/\\"):
        raise invalid
    if "\\" in value or "#" in value:
        raise invalid
    if any(not (0x21 <= ord(ch) <= 0x7E) for ch in value):
        raise invalid
    path_part, _, _ = value.partition("?")
    if "@" in path_part:
        raise invalid
    if any(segment in (".", "..") for segment in path_part.split("/")):
        raise invalid
    for match in _PERCENT_RE.finditer(value):
        digits = match.group(1)
        if digits is None:
            raise invalid
        byte = int(digits, 16)
        if byte <= 0x1F or byte == 0x7F:
            raise invalid
        if match.start() < len(path_part) and byte in (0x2F, 0x5C, 0x2E):
            raise invalid
    return value


def same_origin(target, shop_url):
    """True only when target stays on the exact scheme, host and port of shop_url."""
    if not isinstance(target, str) or not isinstance(shop_url, str):
        return False
    try:
        t_parts = urlsplit(target)
        s_parts = urlsplit(shop_url)
        t_port = t_parts.port
        s_port = s_parts.port
    except ValueError:
        return False
    if t_parts.scheme not in _DEFAULT_PORTS or s_parts.scheme not in _DEFAULT_PORTS:
        return False
    if not t_parts.hostname or not s_parts.hostname:
        return False
    if t_parts.username is not None or t_parts.password is not None:
        return False
    if s_parts.username is not None or s_parts.password is not None:
        return False
    t_effective = _DEFAULT_PORTS[t_parts.scheme] if t_port is None else t_port
    s_effective = _DEFAULT_PORTS[s_parts.scheme] if s_port is None else s_port
    return (
        t_parts.scheme == s_parts.scheme
        and t_parts.hostname.lower() == s_parts.hostname.lower()
        and t_effective == s_effective
    )


def redirect_target(shop_url, code, landing_path=None, click_id=None):
    """Build the shop redirect URL for a link, always keeping the shop origin.

    Re-validates the stored landing path and checks the final origin against
    shop_url; any mismatch falls back to the plain configured shop address.
    """
    plain = shop_address(shop_url, code, click_id)
    if not same_origin(plain, shop_url):
        return None
    if landing_path is None:
        return plain
    try:
        clean = parse_landing_path(landing_path)
    except ValueError:
        return plain
    if clean is None:
        return plain
    parts = urlsplit(shop_url)
    target = shop_address(f"{parts.scheme}://{parts.netloc}{clean}", code, click_id)
    return target if same_origin(target, shop_url) else plain


def _link_view(row, base_url):
    view = {
        "id": row["id"],
        "code": row["code"],
        "url": f"{base_url}/r/{row['code']}",
        "name": row["name"],
        "is_default": row["name"] is None,
        "landing_path": row["landing_path"],
        "partner_id": row["partner_id"],
        "created_at": _iso(row["created_at"]),
        "revoked_at": _iso(row["revoked_at"]),
        "status": "revoked" if row["revoked_at"] is not None else "live",
    }
    keys = row.keys() if hasattr(row, "keys") else row
    if "partner_name" in keys:
        view["partner_name"] = row["partner_name"]
    if "partner_active" in keys:
        view["partner_active"] = bool(row["partner_active"])
    return view


def _require_link_admin(user):
    from api.authz import can_pay_commission
    if not can_pay_commission(user):
        raise PermissionError(
            t("Only the administrator creates and switches off links for partners."))


def _require_free_link_row(conn, partner_id):
    """Cap total stored link rows per partner across live and switched-off rows.

    The caller already holds the per-partner advisory lock.
    """
    rows = conn.execute(
        "SELECT count(*) AS n FROM affiliate_links WHERE partner_id = ?",
        (partner_id,),
    ).fetchone()["n"]
    if rows >= MAX_LINK_ROWS:
        raise AffiliateError(
            409, "link_rows_exhausted",
            t("This partner has used all {max} links the programme keeps.",
              max=MAX_LINK_ROWS))


def create_link(user, data, partner_id=_UNSET):
    """Create a named referral link for a partner (partner or administrator path)."""
    if not isinstance(data, dict):
        data = {}
    admin_path = partner_id is not _UNSET or (
        "partner_id" in data and (user or {}).get("role") != "partner"
    )
    if admin_path:
        _require_link_admin(user)
        unknown = sorted(set(data) - _ADMIN_LINK_FIELDS)
        if unknown:
            raise ValueError(t("Unknown field: {field}.", field=str(unknown[0])[:40]))
        raw_partner_id = data.get("partner_id") if partner_id is _UNSET else partner_id
        if (isinstance(raw_partner_id, bool)
                or not isinstance(raw_partner_id, int)
                or raw_partner_id <= 0):
            raise ValueError(t("Choose an active partner."))
        owner_id = raw_partner_id
    else:
        if (user or {}).get("role") != "partner":
            raise PermissionError(t("Only a partner has a referral link."))
        if not is_enabled():
            raise AffiliateError(404, "affiliate_disabled",
                                 t("The affiliate programme is switched off."))
        unknown = sorted(set(data) - _LINK_FIELDS)
        if unknown:
            raise ValueError(t("Unknown field: {field}.", field=str(unknown[0])[:40]))
        owner_id = user["id"]
    name = parse_link_name(data.get("name"))
    landing = parse_landing_path(data.get("landing_path"))
    conn = get_conn()
    try:
        conn.begin()
        if admin_path:
            partner = conn.execute(
                "SELECT id, active, role FROM users WHERE id = ?",
                (owner_id,),
            ).fetchone()
            if partner is None or not partner["active"] or partner["role"] != "partner":
                raise ValueError(t("Choose an active partner."))
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
                     (f"affiliate-link:{owner_id}",))
        limit = int(_read_settings(conn)[KEY_MAX_LINKS])
        live = conn.execute(
            "SELECT count(*) AS n FROM affiliate_links "
            "WHERE partner_id = ? AND revoked_at IS NULL",
            (owner_id,),
        ).fetchone()["n"]
        if live >= limit:
            raise AffiliateError(
                409, "link_limit_reached",
                t("All {max} active links are in use. Switch one off to create a new one.",
                  max=limit))
        _require_free_link_row(conn, owner_id)
        for _ in range(5):
            conn.execute("SAVEPOINT affiliate_link_code")
            try:
                row = conn.execute(
                    """INSERT INTO affiliate_links
                              (partner_id, code, name, landing_path, created_by)
                       VALUES (?, ?, ?, ?, ?)
                    RETURNING id, code, name, landing_path, partner_id,
                              created_at, revoked_at""",
                    (owner_id, _new_code(), name, landing, user["id"]),
                ).fetchone()
                break
            except IntegrityError as exc:
                constraint = getattr(exc.diag, "constraint_name", None)
                if constraint == "affiliate_links_code_key":
                    conn.execute("ROLLBACK TO SAVEPOINT affiliate_link_code")
                    continue
                if constraint == "affiliate_links_name_live_idx":
                    conn.rollback()
                    raise AffiliateError(
                        409, "link_name_taken",
                        t("This name is already used by an active link."))
                raise
        else:
            raise RuntimeError("no free referral code")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.link_create", "affiliate_link", row["id"],
              f"{row['code']} → {owner_id}")
    from api.config import Config
    return _link_view(row, Config.load().base_url)


def revoke_link(user, link_id, own=False):
    """Switch off a named referral link for good.

    The default link (name IS NULL) stays active for as long as the partner
    takes part in the programme; only named links may be switched off here.
    """
    if own:
        if (user or {}).get("role") != "partner":
            raise PermissionError(t("Only a partner has a referral link."))
        if not is_enabled():
            raise AffiliateError(404, "affiliate_disabled",
                                 t("The affiliate programme is switched off."))
    else:
        _require_link_admin(user)
    link_id = None if isinstance(link_id, bool) else _positive_int(link_id)
    if link_id is None:
        raise ValueError(t("Invalid link."))
    conn = get_conn()
    try:
        conn.begin()
        if own:
            row = conn.execute(
                """UPDATE affiliate_links SET revoked_at = now()
                    WHERE id = ? AND partner_id = ?
                      AND revoked_at IS NULL AND name IS NOT NULL
                RETURNING id, code, name, partner_id, revoked_at""",
                (link_id, user["id"]),
            ).fetchone()
        else:
            row = conn.execute(
                """UPDATE affiliate_links SET revoked_at = now()
                    WHERE id = ? AND revoked_at IS NULL AND name IS NOT NULL
                RETURNING id, code, name, partner_id, revoked_at""",
                (link_id,),
            ).fetchone()
        if row is None:
            existing = conn.execute(
                "SELECT revoked_at, name, partner_id FROM affiliate_links WHERE id = ?",
                (link_id,),
            ).fetchone()
            if existing is None or (own and existing["partner_id"] != user["id"]):
                raise AffiliateError(404, "not_found", t("Link not found."))
            if existing["revoked_at"] is not None:
                raise AffiliateError(
                    409, "already_revoked", t("This link is already switched off."))
            if existing["name"] is None:
                raise AffiliateError(
                    409, "default_link",
                    t("The main link stays active for as long as the partner takes part in "
                      "the programme."))
            raise AffiliateError(
                409, "already_revoked", t("This link is already switched off."))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.link_revoke", "affiliate_link", link_id, str(row["code"]))
    return {
        "id": row["id"],
        "code": str(row["code"]),
        "name": row["name"],
        "status": "revoked",
        "revoked_at": _iso(row["revoked_at"]),
    }


def ensure_link(user):
    """The partner's live referral link, created on first use."""
    if (user or {}).get("role") != "partner":
        raise PermissionError(t("Only a partner has a referral link."))
    if not is_enabled():
        raise AffiliateError(404, "affiliate_disabled",
                             t("The affiliate programme is switched off."))
    conn = get_conn()
    try:
        conn.begin()
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
                     (f"affiliate-link:{user['id']}",))
        link = _live_link(conn, user["id"])
        if link is None:
            _require_free_link_row(conn, user["id"])
            # The partner's own context cannot see other partners' codes, so
            # only the unique constraint can tell a collision; draw again then.
            for _ in range(5):
                conn.execute("SAVEPOINT affiliate_link_code")
                try:
                    conn.execute(
                        "INSERT INTO affiliate_links (partner_id, code, created_by) VALUES (?, ?, ?)",
                        (user["id"], _new_code(), user["id"]),
                    )
                    break
                except IntegrityError as exc:
                    if getattr(exc.diag, "constraint_name", None) != "affiliate_links_code_key":
                        raise
                    conn.execute("ROLLBACK TO SAVEPOINT affiliate_link_code")
            else:
                raise RuntimeError("no free referral code")
            link = _live_link(conn, user["id"])
        conn.commit()
        return dict(link)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ─── SIGNATURE ───────────────────────────────────────────────────────────────

def sign(secret, body, timestamp=None):
    """The header value a shop sends for `body` (bytes); used by tests and
    the "send test event" button, and documented for shop developers."""
    timestamp = int(time.time()) if timestamp is None else int(timestamp)
    mac = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256)
    return f"t={timestamp},v1={mac.hexdigest()}"


def _parse_signature(header):
    timestamp, candidates = None, []
    for part in (header or "").split(","):
        name, _, value = part.strip().partition("=")
        if name == "t" and value.isdigit() and len(value) <= 12:
            timestamp = int(value)
        elif name == "v1" and re.fullmatch(r"[0-9a-f]{64}", value):
            candidates.append(value)
    return timestamp, candidates


def verify_signature(header, body, secret, now=None):
    """Raise AffiliateError(401) unless `header` signs `body` with `secret`
    within the allowed clock difference. Constant-time comparison."""
    timestamp, candidates = _parse_signature(header)
    if timestamp is None or not candidates or not secret:
        raise AffiliateError(401, "bad_signature", t("The signature is missing or invalid."))
    now = int(time.time()) if now is None else int(now)
    if abs(now - timestamp) > SIGNATURE_TOLERANCE_SECONDS:
        raise AffiliateError(401, "stale_signature",
                             t("The signature is too old or from the future."))
    expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + body,
                        hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, candidate) for candidate in candidates):
        raise AffiliateError(401, "bad_signature", t("The signature is missing or invalid."))


# ─── EVENTS ──────────────────────────────────────────────────────────────────

def _bad(message, **params):
    return AffiliateError(400, "invalid_body", t(message, **params))


def _parse_time(value, now):
    if value is None:
        return now
    if not isinstance(value, str) or len(value) > 40:
        raise _bad(N_("Field '{field}' must be an ISO 8601 date and time."), field="occurred_at")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise _bad(N_("Field '{field}' must be an ISO 8601 date and time."), field="occurred_at")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    if parsed > now + timedelta(seconds=SIGNATURE_TOLERANCE_SECONDS):
        raise _bad(N_("The order time is in the future."))
    if parsed < now - timedelta(days=MAX_ORDER_AGE_DAYS):
        raise _bad(N_("The order is older than a year."))
    return parsed


def _parse_amount(value, required):
    if value is None and not required:
        return None
    if not isinstance(value, str) or not _AMOUNT_RE.fullmatch(value):
        raise _bad(N_("Field '{field}' must be a decimal number written as text, "
                   "for example \"199.00\"."), field="amount")
    try:
        return Decimal(value).quantize(Decimal("0.01"))
    except InvalidOperation:
        raise _bad(N_("Field '{field}' must be a decimal number written as text, "
                   "for example \"199.00\"."), field="amount")


def parse_event(body, currency, now=None):
    """Validate a decoded webhook body; return the clean event.

    Unknown fields are refused rather than ignored, so a shop that sends buyer
    data by mistake learns it at once instead of believing it is stored. The
    one buyer field accepted is `buyer_email_sha256` (a value on `order.paid`
    only; `null` or "" counts as not sent on any event): a hash used once for
    the self-referral comparison and never stored.
    """
    now = now or datetime.now(timezone.utc)
    if not isinstance(body, dict):
        raise _bad(N_("The body must be a JSON object."))
    unknown = sorted(set(body) - _EVENT_FIELDS)
    if unknown:
        raise _bad(N_("Unknown field: {field}."), field=unknown[0][:40])
    event = body.get("event")
    if event not in EVENTS:
        raise _bad(N_("Field 'event' must be one of: {values}."), values=", ".join(EVENTS))
    # `null` or an empty string counts as not sent on every event, so a shop
    # that serialises one order shape for all events keeps its refunds working.
    if body.get("buyer_email_sha256") not in (None, "") and event != ORDER_PAID:
        raise _bad(N_("Field 'buyer_email_sha256' belongs to order.paid only."))
    if event == PING:
        return {"event": PING}
    order_id = body.get("order_id")
    if not isinstance(order_id, str) or not _ORDER_ID_RE.fullmatch(order_id):
        raise _bad(N_("Field 'order_id' is required: up to {max} printable ASCII characters."),
                   max=MAX_ORDER_ID)
    amount = _parse_amount(body.get("amount"), required=event == ORDER_PAID)
    sent_currency = body.get("currency")
    if sent_currency is not None:
        if not isinstance(sent_currency, str) or not re.fullmatch(r"[A-Za-z]{3}", sent_currency):
            raise _bad(N_("Field 'currency' must be a three-letter code such as {currency}."),
                       currency=currency)
        if sent_currency.upper() != currency:
            raise AffiliateError(
                422, "unsupported_currency",
                t("This instance accepts orders in {currency} only.", currency=currency))
    ref = body.get("ref")
    if ref is not None and ref != "":
        if not isinstance(ref, str) or not _REF_RE.fullmatch(ref):
            raise _bad(N_("Field 'ref' must be a partner code or a click id."))
    else:
        ref = None
    sub_id = body.get("subscription_id")
    if sub_id is not None and sub_id != "":
        if not isinstance(sub_id, str) or not _ORDER_ID_RE.fullmatch(sub_id):
            raise _bad(N_("Field 'subscription_id' must be up to {max} printable ASCII characters."),
                       max=MAX_ORDER_ID)
    else:
        sub_id = None
    buyer_hash = body.get("buyer_email_sha256")
    if buyer_hash is None or buyer_hash == "":
        buyer_hashes = ()
    elif isinstance(buyer_hash, str) and _BUYER_HASH_RE.fullmatch(buyer_hash):
        buyer_hashes = (buyer_hash.lower(),)
    else:
        # No parameters: the refused value is never echoed back.
        raise _bad(N_("Field 'buyer_email_sha256' must be 64 hexadecimal characters: "
                      "the SHA-256 of the trimmed, lower-case buyer e-mail."))
    # Junk is dropped, not refused: a 400 would make the shop retry a paid
    # order for good and lose its link commission too. A value that is not
    # text (a number, list, object or bool) is junk as well.
    coupon = _coupon_text(body.get("coupon"))
    return {
        "event": event,
        "order_id": order_id,
        "amount": amount,
        "currency": currency,
        "ref": ref,
        "coupon": coupon,
        "subscription_id": sub_id,
        "buyer_email_hashes": buyer_hashes,
        "occurred_at": _parse_time(body.get("occurred_at"), now),
    }


def _email_hash(value):
    """The SHA-256 (lower-case hex) of an e-mail address once trimmed and
    lower-cased, or None when `value` is not usable text.

    The address is normalised and hashed in memory for one comparison and is
    never kept; the function never puts the value into any message.
    """
    if not isinstance(value, str):
        return None
    text = value.strip().lower()
    if not text or len(text) > MAX_EMAIL_LENGTH:
        return None
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _stripe_buyer_hashes(*values):
    """The distinct hashes of the e-mail addresses among `values`, as a tuple.

    Anything that is not usable text is skipped. The raw addresses are hashed
    here and neither kept nor returned.
    """
    hashes = []
    for value in values:
        digest = _email_hash(value)
        if digest is not None and digest not in hashes:
            hashes.append(digest)
    return tuple(hashes)


def _attribution(conn, ref):
    """(partner_id, link_id, click_id) for a code or click id, or Nones.

    Only a live link of an active partner counts; anything else leaves the
    order unattributed for the administrator to assign by hand.
    """
    if not ref:
        return None, None, None
    row = conn.execute(
        """SELECT l.id AS link_id, l.partner_id, NULL AS click_id
             FROM affiliate_links l
            WHERE l.code = ? AND l.revoked_at IS NULL
           UNION ALL
           SELECT c.link_id, c.partner_id, c.click_id
             FROM affiliate_clicks c
             JOIN affiliate_links l ON l.id = c.link_id AND l.revoked_at IS NULL
            WHERE c.click_id = ?
            LIMIT 1""",
        (ref.lower() if len(ref) == CODE_LENGTH else ref, ref),
    ).fetchone()
    if row is None:
        return None, None, None
    partner = conn.execute(
        "SELECT active, role FROM users WHERE id = ?", (row["partner_id"],)).fetchone()
    if partner is None or not partner["active"] or partner["role"] != "partner":
        return None, None, None
    return row["partner_id"], row["link_id"], row["click_id"]


def _coupon_text(value):
    """The discount code text a buyer typed, trimmed, or None.

    A code typed by a buyer may be anything. Text outside the allowed
    characters can never match an issued code and is dropped so it is never
    stored (an e-mail typed into the code box contains "@" and ".").
    """
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text if _REF_RE.fullmatch(text) else None


def _coupon_attribution(conn, coupon, promotion_ids):
    """(coupon_id, partner_id, matched_value) of a live discount code, or Nones.

    Stripe promotion code ids are tried first, then the code text, which the
    case-insensitive column matches in any letter case. A revoked code, a code
    without a partner and a code of an inactive partner count as no code, just
    as a revoked link does.
    """
    candidates = [
        ("SELECT id, partner_id FROM affiliate_coupons "
         "WHERE stripe_promotion_code_id = ? AND revoked_at IS NULL", promotion_id)
        for promotion_id in promotion_ids
    ]
    if coupon:
        candidates.append((
            "SELECT id, partner_id FROM affiliate_coupons "
            "WHERE code = ? AND revoked_at IS NULL", coupon))
    for sql, value in candidates:
        row = conn.execute(sql, (value,)).fetchone()
        if (row is not None and row["partner_id"] is not None
                and _partner_is_active(conn, row["partner_id"])):
            return row["id"], row["partner_id"], value
    return None, None, None


def _resolve_attribution(conn, event):
    """Who gets an order: a live discount code first, a live link second.

    Returns a dict with partner_id, link_id, click_id, attribution, coupon_id,
    coupon_ref and link_partner_id. When the code and the link belong to
    different partners the code's partner gets the order; the link's ids stay
    empty so per-link numbers never count an order that went elsewhere, and
    link_partner_id records whose link it was. A dead code lets a live link
    decide. The presented code text is always kept.
    """
    coupon = event.get("coupon")
    promotion_ids = event.get("promotion_ids") or ()
    coupon_id, coupon_partner, matched = _coupon_attribution(conn, coupon, promotion_ids)
    link_partner, link_id, click_id = _attribution(conn, event.get("ref"))
    result = {
        "partner_id": None, "link_id": None, "click_id": None, "attribution": None,
        "coupon_id": None,
        "coupon_ref": matched or coupon or (promotion_ids[0] if promotion_ids else None),
        "link_partner_id": None,
    }
    if coupon_partner is not None:
        result.update(partner_id=coupon_partner, attribution="code", coupon_id=coupon_id)
        if link_partner == coupon_partner:
            result.update(link_id=link_id, click_id=click_id)
        elif link_partner is not None:
            result["link_partner_id"] = link_partner
    elif link_partner is not None:
        result.update(
            partner_id=link_partner, link_id=link_id, click_id=click_id, attribution="link")
    return result


def _conversion_result(row):
    return {"status": row["status"], "conversion_id": row["id"]}


def _lock(conn, name):
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", (name,))


def _payment_lock(conn, payment_ref):
    """Serialises a Stripe order and a refund of the same payment that may
    arrive in either order."""
    _lock(conn, f"affiliate-payment:{payment_ref}")


def _hold_refund(conn, source, ref, amount=None, charged=None, refunded=None):
    """Keep a refund whose order has not arrived yet, inside the caller's
    transaction and lock. A generic refund carries the total refunded so far
    (None: in full); a Stripe one the charge and its refunded part."""
    conn.execute(
        """INSERT INTO affiliate_early_refunds
                  (source, ref, amount, charged_minor, refunded_minor)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (source, ref) DO UPDATE
              SET amount = CASE WHEN affiliate_early_refunds.amount IS NULL
                                  OR EXCLUDED.amount IS NULL THEN NULL
                                ELSE GREATEST(affiliate_early_refunds.amount,
                                              EXCLUDED.amount) END,
                  charged_minor = EXCLUDED.charged_minor,
                  refunded_minor = GREATEST(affiliate_early_refunds.refunded_minor,
                                            EXCLUDED.refunded_minor)""",
        (source, ref, amount, charged, refunded))


def _take_held_refund(conn, source, refs, order_amount):
    """(refunded amount, when it arrived) of a refund held for this order
    under any of `refs`, or (None, None); every held row is used up, so none
    is left waiting for an order that has already come."""
    if not refs:
        return None, None
    rows = conn.execute(
        "DELETE FROM affiliate_early_refunds WHERE source = ? AND ref = ANY(?) RETURNING *",
        (source, list(refs))).fetchall()
    if not rows:
        return None, None
    # The ids of one payment hold the same refund; the largest total is the
    # latest one Stripe reported.
    held = max(rows, key=lambda row: row["refunded_minor"] or 0)
    if source == "stripe":
        charged, refunded = held["charged_minor"], held["refunded_minor"]
        amount = (order_amount if not charged or refunded >= charged else
                  (order_amount * Decimal(refunded) / Decimal(charged)).quantize(Decimal("0.01")))
    else:
        amount = (order_amount if held["amount"] is None
                  else min(money(held["amount"]), order_amount))
    return amount, held["received_at"]


def sweep_early_refunds(conn):
    """Forget held refunds whose order never came; called by the daily
    maintenance."""
    return conn.execute(
        "DELETE FROM affiliate_early_refunds "
        "WHERE received_at < now() - make_interval(days => ?)",
        (EARLY_REFUND_RETENTION_DAYS,)).rowcount


def _add_months(moment, months):
    """Add exact calendar months to `moment`, clamping the day to month length."""
    total_months = (moment.month - 1) + months
    year = moment.year + total_months // 12
    month = total_months % 12 + 1
    day = min(moment.day, calendar.monthrange(year, month)[1])
    return moment.replace(year=year, month=month, day=day)


def _find_subscription(conn, source, external_id):
    return conn.execute(
        """SELECT id, source, subscription_id, partner_id, link_id, click_id, started_at,
                  attribution, coupon_id
             FROM affiliate_subscriptions
            WHERE source = ? AND subscription_id = ?""",
        (source, external_id),
    ).fetchone()


def _ensure_subscription(conn, source, external_id, partner_id, link_id, click_id, started_at,
                         attribution=None, coupon_id=None):
    """Record a subscription once and return its row id.

    `attribution` and `coupon_id` say how the first order found its partner;
    a subscription assigned by hand leaves both empty.
    """
    row = conn.execute(
        """INSERT INTO affiliate_subscriptions
                  (source, subscription_id, partner_id, link_id, click_id, started_at,
                   attribution, coupon_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (source, subscription_id) DO NOTHING
           RETURNING id""",
        (source, external_id, partner_id, link_id, click_id, started_at,
         attribution, coupon_id),
    ).fetchone()
    if row is not None:
        return row["id"]
    existing = _find_subscription(conn, source, external_id)
    return existing["id"] if existing is not None else None


_INVALID_INITIAL_COND = (
    "(init.status IN ('refunded', 'rejected', 'reversed')"
    " OR (init.status = 'refund_after_approval'"
    " AND init.refunded_amount IS NOT NULL"
    " AND init.refunded_amount >= init.amount))"
)


def _subscription_first_payment_invalid(conn, sub_id):
    """Return True when the subscription's initial payment was fully refunded,
    rejected, reversed, or fully refunded after approval."""
    return conn.execute(
        f"""SELECT 1 FROM affiliate_conversions init
             WHERE init.subscription_id = ? AND NOT init.is_renewal
               AND {_INVALID_INITIAL_COND}
             LIMIT 1""",
        (sub_id,),
    ).fetchone() is not None


def _held_by_first_payment_cond(alias):
    """SQL condition: a renewal whose subscription's first payment is pending
    and carries review reasons. The renewal waits behind it, evaluated live
    from the first payment and never stored on the renewal. `alias` is the
    name or alias of the outer conversions table."""
    return (f"({alias}.is_renewal AND {alias}.subscription_id IS NOT NULL"
            " AND EXISTS (SELECT 1 FROM affiliate_conversions h"
            f" WHERE h.subscription_id = {alias}.subscription_id"
            " AND NOT h.is_renewal AND h.status = 'pending'"
            " AND cardinality(h.flags) > 0))")


def owned_link_join(alias):
    """SQL join: the link row of an order or subscription, joined only when
    that link belongs to the same partner, so no reader shows another
    partner's link. `alias` is the outer table alias, always a literal from
    code; anything other than a plain SQL identifier is refused."""
    if not isinstance(alias, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", alias):
        raise ValueError(f"not a table alias: {alias!r}")
    return (f"LEFT JOIN affiliate_links al ON al.id = {alias}.link_id"
            f" AND al.partner_id = {alias}.partner_id")


def _first_payment_flags(conn, subscription_id):
    """The review reasons of the subscription's pending first payment, or an
    empty list when that payment is decided or has none."""
    row = conn.execute(
        """SELECT flags FROM affiliate_conversions
            WHERE subscription_id = ? AND NOT is_renewal AND status = 'pending'
              AND cardinality(flags) > 0
            ORDER BY id LIMIT 1""",
        (subscription_id,)).fetchone()
    return list(row["flags"]) if row else []


def _fully_refunded(row):
    """Whether an order ended in a full refund: refunded or reversed, or
    refunded in full after its approval. A partial refund, a rejection and a
    pending or approved order do not count."""
    status = row["status"]
    if status in ("refunded", "reversed"):
        return True
    return (status == "refund_after_approval"
            and money(row["refunded_amount"] or 0) >= money(row["amount"]))


def _refund_share_hit(rows, percent, min_orders, window):
    """Whether the share of fully refunded orders among the latest `window`
    of `rows` (newest first) reaches `percent`, with at least `min_orders`
    of them (never more than the window itself). Whole numbers only."""
    judged = list(rows)[:window]
    total = len(judged)
    if total == 0 or total < min(min_orders, window):
        return False
    refunded = sum(1 for row in judged if _fully_refunded(row))
    return refunded * 100 >= percent * total


def _fraud_flags(conn, settings, event, partner_id, click_id, attribution):
    """The review reasons of an order that has just arrived or is being
    assigned by hand, in `FLAG_CODES` order; an order with any reason waits
    for a person.

    Fast purchase: a link order with a click id whose payment time lies at or
    after its click and less than the configured number of seconds after it
    is flagged. A payment time before the click (a coarse `occurred_at` such
    as a bare date, or a shop clock running behind) gives no signal. The
    payment time is the event's `paid_at` when it has one, else its
    `occurred_at`. Renewals, discount-code orders and orders without a click
    row are never flagged for this reason.

    Several orders from one click: a link order is flagged when the orders
    already stored for its click (renewals excluded, any status or
    attribution) plus this one reach the configured limit. The caller holds
    the click lock while this counts.

    Refund share: when the partner's latest orders (renewals left out, the
    order being judged not yet among them) ended in a full refund often
    enough, the new link or code order of that partner is flagged. Nothing
    about it is stored.

    Self-referral: an order whose buyer e-mail hash (sent by the shop, or made
    in memory from Stripe's own e-mail fields) equals the hash of the
    partner's login e-mail is flagged, link and discount-code orders alike.
    Both sides are hashed here and compared in Python; no hash reaches SQL.

    Reads through the caller's open `conn` and never commits.
    """
    flags = []
    hashes = event.get("buyer_email_hashes")
    if settings[KEY_FLAG_SELF_REFERRAL] == "1" and partner_id and hashes:
        owner = conn.execute(
            "SELECT email FROM users WHERE id = ?", (partner_id,)).fetchone()
        partner_hash = _email_hash(owner["email"]) if owner is not None else None
        if partner_hash is not None and any(
                hmac.compare_digest(partner_hash, buyer) for buyer in hashes):
            flags.append("self_referral")
    if settings[KEY_FLAG_CLICK_ORDERS] == "1" and attribution == "link" and click_id:
        prior = conn.execute(
            """SELECT count(*) AS n FROM affiliate_conversions
                WHERE click_id = ? AND NOT is_renewal""", (click_id,)).fetchone()["n"]
        if prior + 1 >= int(settings[KEY_CLICK_ORDERS_LIMIT]):
            flags.append("click_orders")
    if settings[KEY_FLAG_REFUND_SHARE] == "1" and partner_id:
        recent = conn.execute(
            """SELECT status, amount, refunded_amount FROM affiliate_conversions
                WHERE partner_id = ? AND NOT is_renewal
                ORDER BY id DESC LIMIT ?""",
            (partner_id, int(settings[KEY_REFUND_SHARE_WINDOW]))).fetchall()
        if _refund_share_hit(recent, int(settings[KEY_REFUND_SHARE_PERCENT]),
                             int(settings[KEY_REFUND_SHARE_MIN_ORDERS]),
                             int(settings[KEY_REFUND_SHARE_WINDOW])):
            flags.append("refund_share")
    if settings[KEY_FLAG_FAST_PURCHASE] == "1" and attribution == "link" and click_id:
        # Payment times arrive in whole seconds, so the click is read at the
        # same precision: a payment in the click's own second counts as 0.
        row = conn.execute(
            """SELECT EXTRACT(EPOCH FROM (CAST(? AS timestamptz)
                                          - date_trunc('second', created_at))) AS seconds
                 FROM affiliate_clicks WHERE click_id = ?""",
            (event.get("paid_at") or event["occurred_at"], click_id)).fetchone()
        if row is not None and 0 <= row["seconds"] < int(settings[KEY_FAST_PURCHASE_SECONDS]):
            flags.append("fast_purchase")
    return [code for code in FLAG_CODES if code in flags]


def _review_flags(conn, event, partner_id, click_id, attribution, is_renewal):
    """The review reasons of an order that is about to wait for a person,
    whether a shop order that has just arrived or an order an administrator
    assigns by hand; a renewal gets none.

    Reads through the caller's open `conn` and never commits.

    A caller that already holds conversion row locks passes `click_id=None`:
    the click lock is taken here and must come after every other lock.
    """
    if is_renewal:
        return []
    if click_id:
        # Taken last, and only here: concurrent orders of one click are
        # counted one after the other.
        _lock(conn, f"affiliate-click:{click_id}")
    return _fraud_flags(
        conn, _read_settings(conn), event, partner_id, click_id, attribution)


def record_order(event, body_sha256, source="webhook", payment_ref=None, other_refs=(),
                 subscription_id=None, require_subscription=False, window_at=None):
    """Store one paid order once; return (status code, response body).

    `payment_ref` is the Stripe id a later refund is matched by; `other_refs`
    are further ids of the same payment, under which a refund that came first
    may also be held.

    The same order id with the same amount and currency is a retry and
    answers with the conversion it already created; with different data it is
    refused (409) and nothing changes. A refund that arrived first is applied
    at once, so the order starts out refunded (or partly) and never waits as
    if it were payable.

    When `subscription_id` is present, the first attributed order records the
    subscription (a zero-amount trial records the subscription without a
    conversion) and later renewals inherit the partner for the configured
    number of calendar months.
    """
    external_sub = subscription_id or event.get("subscription_id") or None
    conn = get_conn()
    try:
        conn.begin()
        if external_sub is not None:
            _lock(conn, f"affiliate-sub:{source}:{external_sub}")
        _lock(conn, f"affiliate-order:{event['order_id']}")
        payment_refs = sorted({ref for ref in (payment_ref, *other_refs) if ref})
        # Sorted, as the refund side takes them, so the two never wait on
        # each other in a cycle.
        for ref in payment_refs:
            _payment_lock(conn, ref)
        existing = conn.execute(
            "SELECT id, status, amount, currency FROM affiliate_conversions WHERE order_id = ?",
            (event["order_id"],),
        ).fetchone()
        if existing is not None:
            conn.rollback()
            if (money(existing["amount"]) != event["amount"]
                    or existing["currency"] != event["currency"]):
                raise AffiliateError(
                    409, "order_conflict",
                    t("This order id was already reported with a different amount or currency."))
            return 200, _conversion_result(existing)
        if source == "stripe":
            # Stripe Checkout and invoice.paid events can reference the same
            # payment under different order ids; match any shared payment ref
            # before inserting so the unique payment_ref index never fails.
            lookup_refs = sorted({event["order_id"], *payment_refs})
            by_payment = conn.execute(
                """SELECT id, status FROM affiliate_conversions
                    WHERE source = 'stripe' AND payment_ref = ANY(?) LIMIT 1""",
                (lookup_refs,),
            ).fetchone()
            if by_payment is not None:
                conn.rollback()
                return 200, _conversion_result(by_payment)
        sub_row_id = None
        is_renewal = False
        attribution = coupon_id = coupon_ref = link_partner_id = None
        if external_sub is not None:
            sub = _find_subscription(conn, source, external_sub)
            if sub is not None:
                if event["amount"] == 0:
                    conn.rollback()
                    return 200, {"status": "ignored"}
                has_prior = conn.execute(
                    "SELECT 1 FROM affiliate_conversions WHERE subscription_id = ? LIMIT 1",
                    (sub["id"],),
                ).fetchone() is not None
                is_renewal = has_prior
                if is_renewal:
                    recurring_months = int(_read_settings(conn)[KEY_RECURRING_MONTHS])
                    deadline = (
                        _add_months(sub["started_at"], recurring_months)
                        + timedelta(days=RENEWAL_WINDOW_GRACE_DAYS)
                    )
                    if (recurring_months <= 0
                            or (window_at or event["occurred_at"]) > deadline
                            or _subscription_first_payment_invalid(conn, sub["id"])):
                        conn.rollback()
                        return 200, {"status": "ignored"}
                if sub["partner_id"] is None or not _partner_is_active(conn, sub["partner_id"]):
                    conn.rollback()
                    return 200, {"status": "ignored"}
                partner_id, link_id, click_id = sub["partner_id"], sub["link_id"], sub["click_id"]
                attribution, coupon_id = sub["attribution"], sub["coupon_id"]
                sub_row_id = sub["id"]
            elif require_subscription:
                conn.rollback()
                return 200, {"status": "ignored"}
            else:
                resolved = _resolve_attribution(conn, event)
                partner_id, link_id, click_id = (
                    resolved["partner_id"], resolved["link_id"], resolved["click_id"])
                attribution, coupon_id = resolved["attribution"], resolved["coupon_id"]
                coupon_ref, link_partner_id = resolved["coupon_ref"], resolved["link_partner_id"]
                if partner_id is not None:
                    sub_row_id = _ensure_subscription(
                        conn, source, external_sub, partner_id, link_id, click_id,
                        event["occurred_at"],
                        attribution=resolved["attribution"], coupon_id=resolved["coupon_id"],
                    )
                    if event["amount"] == 0:
                        conn.commit()
                        return 200, {"status": "subscription_recorded"}
                elif event["amount"] == 0:
                    conn.rollback()
                    return 200, {"status": "ignored"}
        else:
            resolved = _resolve_attribution(conn, event)
            partner_id, link_id, click_id = (
                resolved["partner_id"], resolved["link_id"], resolved["click_id"])
            attribution, coupon_id = resolved["attribution"], resolved["coupon_id"]
            coupon_ref, link_partner_id = resolved["coupon_ref"], resolved["link_partner_id"]
        status = "pending" if partner_id else "unattributed"
        refunded, refunded_at = _take_held_refund(
            conn, source, [event["order_id"]] if source == "webhook" else payment_refs,
            event["amount"])
        if refunded is not None and refunded >= event["amount"]:
            status = "refunded"
        flags = (_review_flags(conn, event, partner_id, click_id, attribution, is_renewal)
                 if status == "pending" else [])
        row = conn.execute(
            """INSERT INTO affiliate_conversions
                      (order_id, source, status, amount, currency, occurred_at, ref,
                       partner_id, link_id, click_id, body_sha256, payment_ref,
                       refunded_amount, refunded_at, subscription_id, is_renewal,
                       external_subscription_id, attribution, coupon_id, coupon_ref,
                       link_partner_id, flags)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                       CAST(? AS text[]))
               RETURNING id, status""",
            (event["order_id"], source, status, event["amount"], event["currency"],
             event["occurred_at"], event["ref"], partner_id, link_id, click_id,
             body_sha256, payment_ref, refunded, refunded_at, sub_row_id, is_renewal,
             external_sub, attribution, coupon_id, coupon_ref, link_partner_id, flags),
        ).fetchone()
        webhooks.on_conversion_created(conn, row["id"])
        if refunded is not None and refunded > 0:
            webhooks.on_conversion_refunded(conn, row["id"])
        if flags:
            webhooks.on_conversion_flagged(conn, row["id"])
        conn.commit()
        if flags:
            _announce_flags(row["id"], event["order_id"], flags)
        return 200, _conversion_result(row)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def record_refund(event):
    """Apply a refund the shop reports; return (status code, response body).

    `amount`, when given, is the total refunded so far. A full refund before
    approval ends the conversion (nothing was paid or created); after approval
    it is flagged for the administrator, who decides. A partial refund is only
    recorded: no integration ever changes an amount on its own. Every growth of
    the refunded total is announced to subscribed webhook addresses in the same
    transaction, with the order's status and the total refunded so far.
    """
    conn = get_conn()
    try:
        conn.begin()
        _lock(conn, f"affiliate-order:{event['order_id']}")
        row = conn.execute(
            """SELECT id, status, amount, refunded_amount FROM affiliate_conversions
                WHERE order_id = ? FOR UPDATE""",
            (event["order_id"],),
        ).fetchone()
        nothing = event["amount"] is not None and event["amount"] == 0
        if row is None:
            # Deliveries are not ordered: keep the refund for its order rather
            # than acknowledge it and lose it, which would let that order be
            # approved (even automatically) as if nothing had been refunded.
            if not nothing:
                _hold_refund(conn, "webhook", event["order_id"], amount=event["amount"])
            conn.commit()
            return 200, {"status": "refund_before_order", "conversion_id": None}
        order_amount = money(row["amount"])
        refunded = order_amount if event["amount"] is None else min(event["amount"], order_amount)
        previous = None if row["refunded_amount"] is None else money(row["refunded_amount"])
        if previous is not None:
            refunded = max(refunded, previous)
        if refunded == 0 or refunded == previous:
            # Nothing new was refunded (a refund of nothing, or the same total
            # sent again): it must not flag an approved order or make a pending
            # one wait for a person.
            conn.rollback()
            return 200, _conversion_result(row)
        full = refunded >= order_amount
        status = row["status"]
        if status in ("pending", "unattributed") and full:
            status = "refunded"
        elif status == "approved":
            status = "refund_after_approval"
        if status in ("rejected", "refunded", "reversed") and row["status"] == status:
            conn.rollback()
            return 200, _conversion_result(row)
        conn.execute(
            """UPDATE affiliate_conversions
                  SET status = ?, refunded_amount = ?,
                      refunded_at = COALESCE(refunded_at, now())
                WHERE id = ?""",
            (status, refunded, row["id"]),
        )
        webhooks.on_conversion_refunded(conn, row["id"])
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    if status == "refund_after_approval" and row["status"] == "approved":
        _notify_admins_of_late_refund(event["order_id"])
    return 200, {"status": status, "conversion_id": row["id"]}


def _announce_flags(conversion_id, order_id, flags, *, skip_admin_id=None):
    """Tell the administrators that an order waits for review; never raises.

    One bell notification to every active administrator and one audit entry
    of the system, both written after the order is committed (shop arrival or
    assignment) so that a failing side effect cannot undo the order. The bell
    names the order only; the reasons are read in the order list. The audit
    detail is the order id and the reason codes. The administrator who
    assigned the order by hand is left out of the bell because the assign
    answer already told them; the audit entry stays the system's.
    """
    from api import notifications as notif
    extra = {} if skip_admin_id is None else {"exclude_user_id": skip_admin_id}
    for effect in (
        lambda: notif.notify_all_admins(
            "warning",
            t("Order to review: {order}", order=order_id),
            t("Open the order under Affiliate to see the reasons."),
            "affiliate.html?status=review",
            title_key="ntf_affiliate_flagged_title",
            body_key="ntf_affiliate_flagged_body",
            params={"order": order_id},
            **extra),
        lambda: audit.log(None, "affiliate.flag", "affiliate_conversion", conversion_id,
                          f"{order_id} | {','.join(flags)}"),
    ):
        try:
            effect()
        except Exception as exc:
            logger.warning("affiliate_flag_effect_failed type=%s", type(exc).__name__)


def _notify_admins_of_late_refund(order_id):
    from api import notifications as notif
    try:
        notif.notify_all_admins(
            "warning",
            t("Refund after approval: order {order}", order=order_id),
            t("Check the order under Affiliate and reverse the commission if it is unpaid."),
            "affiliate.html?status=refund_after_approval",
            title_key="ntf_affiliate_refund_title",
            body_key="ntf_affiliate_refund_body",
            params={"order": order_id},
        )
    except Exception as exc:
        logger.warning("affiliate_refund_notification_failed type=%s", type(exc).__name__)


def _visitor_key(address):
    """The sender an address stands for: an IPv4 address itself, an IPv6
    one by its /64 network, because a single IPv6 host normally holds a
    whole /64 and can change its source address at will."""
    try:
        ip = ipaddress.ip_address(address or "")
    except ValueError:
        return "unknown"
    if ip.version == 6 and ip.ipv4_mapped is not None:
        return str(ip.ipv4_mapped)
    if ip.version == 6:
        return str(ipaddress.IPv6Network((int(ip) >> 64 << 64, 64)))
    return str(ip)


def _visitor_bucket(address, door="click"):
    """A per-visitor rate bucket for one door that does not keep the IP
    address itself."""
    material = config_secret("PARTNERTYPE_SESSION_SECRET", True).encode()
    digest = hmac.new(material, _visitor_key(address).encode(), hashlib.sha256)
    return f"affiliate:{door}:" + digest.hexdigest()[:32]


def shop_address(shop_url, code, click_id=None):
    """The shop URL with pt_ref (and pt_click, when a click was counted)
    added to its own query."""
    parts = urlsplit(shop_url)
    query = [(name, value) for name, value in parse_qsl(parts.query, keep_blank_values=True)
             if name not in ("pt_ref", "pt_click")]
    query.append(("pt_ref", code))
    if click_id:
        query.append(("pt_click", click_id))
    return urlunsplit((parts.scheme, parts.netloc, parts.path or "/", urlencode(query), ""))


_BOT_TOKEN_RE = re.compile(r"bot(?:[/;).\-]|\s\(|$)")
_BOT_SUBSTRINGS = (
    "crawler",
    "spider",
    "slurp",
    "slackbot",
    "facebookexternalhit",
    "facebot",
    "whatsapp/",
    "skypeuripreview",
    "bingpreview",
    "web preview",
    "link preview",
    "embedly",
    "iframely",
    "vkshare",
    "outbrain",
    "quora link preview",
    "chatgpt-user",
    "mediapartners-google",
    "google-inspectiontool",
    "lighthouse",
    "headlesschrome",
    "phantomjs",
    "python-requests",
    "python-urllib",
    "aiohttp",
    "httpx",
    "curl/",
    "wget/",
    "go-http-client",
    "java/",
    "apache-httpclient",
    "libwww-perl",
    "node-fetch",
    "axios/",
    "postmanruntime",
    "uptimerobot",
    "pingdom",
    "statuscake",
    "site24x7",
    "ahrefs",
    "semrush",
    "mj12",
    "dotbot",
    "petalbot",
    "bytespider",
    "perplexity",
)


def is_bot(method, user_agent):
    """Whether a redirect visit comes from a crawler, link preview or HEAD check.

    The User-Agent is read for this one decision and never stored or logged.
    """
    if str(method or "").upper() == "HEAD":
        return True
    if not isinstance(user_agent, str):
        return True
    ua = user_agent.strip().lower()
    if not ua:
        return True
    if _BOT_TOKEN_RE.search(ua):
        return True
    return any(token in ua for token in _BOT_SUBSTRINGS)


def follow_link(code, address, method="GET", user_agent=""):
    """Count one click on a live link; return the shop address to send the
    visitor to, or None when the link does not work (any reason, one answer).

    The code, the request method and the User-Agent are the inputs; only the
    code and the stored landing path shape the address, so the redirect can
    never point anywhere but the shop. Crawlers and link previews still reach
    the shop without spending click budget or writing a click row.
    """
    if not isinstance(code, str) or not re.fullmatch(r"[a-z0-9]{10}", code):
        return None
    bot = is_bot(method, user_agent)
    with system_context("affiliate link redirect"):
        settings = current_settings()
        if settings[KEY_ENABLED] != "1":
            return None
        try:
            shop_url = parse_shop_url(settings[KEY_SHOP_URL])
        except ValueError:
            return None
        if not shop_url:
            return None
        if bot:
            counted = False
        else:
            # The limits stop inflated click counts, never a visit: many real
            # buyers share one address (mobile carriers, offices, public Wi-Fi),
            # and the shop address is fixed, so over a limit the visitor is still
            # sent on and only the click goes uncounted. The visitor's own limit
            # comes first, so one sender over it never spends the instance-wide
            # budget that every buyer shares.
            from api.gateway import limits
            counted, _ = limits.consume(_visitor_bucket(address), CLICKS_PER_MINUTE_PER_VISITOR, 60)
            if counted:
                counted, _ = limits.consume("affiliate:clicks", CLICKS_PER_MINUTE, 60)
        with get_conn() as conn:
            link = conn.execute(
                """SELECT l.id, l.partner_id, l.landing_path FROM affiliate_links l
                     JOIN users u ON u.id = l.partner_id
                    WHERE l.code = ? AND l.revoked_at IS NULL
                      AND u.active = 1 AND u.role = 'partner'""",
                (code,)).fetchone()
            if link is None:
                return None
            if not counted:
                # The code alone still attributes the order.
                return redirect_target(shop_url, code, link["landing_path"])
            click_id = secrets.token_urlsafe(16)
            conn.execute(
                "INSERT INTO affiliate_clicks (click_id, link_id, partner_id) VALUES (?, ?, ?)",
                (click_id, link["id"], link["partner_id"]))
        return redirect_target(shop_url, code, link["landing_path"], click_id)


def sweep_clicks(conn):
    """Delete clicks past their retention; called by the daily maintenance."""
    return conn.execute(
        "DELETE FROM affiliate_clicks WHERE created_at < now() - make_interval(days => ?)",
        (CLICK_RETENTION_DAYS,)).rowcount


def _rate_limit(bucket, limit):
    from api.gateway import limits
    allowed, retry_after = limits.consume(bucket, limit, 60)
    if not allowed:
        raise AffiliateError(429, "rate_limited", t("Too many requests. Try again shortly."),
                             headers={"Retry-After": str(retry_after)})


def _signed_door(door, headers, header_name, body, address):
    """The checks every shop door shares, in a deliberate order; raises the
    refusal or returns once the body is known to come from the shop.

    Only a request that fails the signature check counts against its sender,
    and the door's own shared limit is spent only by signed ones. Shops often
    deliver from addresses many other customers share (Shopify, Zapier, Make),
    so counting signed deliveries per sender would let anyone's unsigned junk
    from the same address lock the real shop out.
    """
    if len(body) > MAX_BODY_BYTES:
        raise AffiliateError(413, "too_large", t("The request body is too large."))
    conn = get_conn()
    try:
        secret = _load_secret(conn, door)
    finally:
        conn.close()
    try:
        verify_signature(headers.get(header_name), body, secret)
    except AffiliateError:
        _rate_limit(_visitor_bucket(address, f"{door}:fail"), WEBHOOK_PER_MINUTE)
        raise
    _rate_limit(f"affiliate:{door}", WEBHOOK_PER_MINUTE)


def receive_webhook(headers, body, address=None, test_event=False):
    """Handle one generic shop webhook; return (status, response body).

    The order of checks is deliberate: a switched-off programme answers 404
    before anything is read, the size is checked before the signature, and the
    body is parsed only once it is known to come from the shop.

    `test_event` is only for the settings screen's own signed ping: it may
    pass while the programme is off, so the administrator can check the
    secret before switching on; anything but a ping is still refused then.
    """
    with system_context("affiliate webhook"):
        settings = current_settings()
        disabled = AffiliateError(404, "affiliate_disabled",
                                  t("The affiliate programme is switched off."))
        enabled = settings[KEY_ENABLED] == "1"
        if not enabled and not test_event:
            raise disabled
        _signed_door("webhook", headers, SIGNATURE_HEADER, body, address)
        try:
            decoded = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise _bad(N_("The body must be a JSON object."))
        event = parse_event(decoded, settings["currency"])
        if event["event"] == PING:
            return 200, {"status": "ok"}
        if not enabled:
            raise disabled
        body_sha256 = _body_digest(body)
        if event["event"] == ORDER_PAID:
            return record_order(event, body_sha256)
        return record_refund(event)


# ─── STRIPE ──────────────────────────────────────────────────────────────────

def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _is_non_negative_int(value):
    return _is_int(value) and value >= 0


def _stripe_amount(value, currency):
    if not _is_non_negative_int(value):
        raise _bad(N_("The Stripe event has no valid amount."))
    exponent = 0 if currency in STRIPE_ZERO_DECIMAL else 2
    return (Decimal(value) / (Decimal(10) ** exponent)).quantize(Decimal("0.01"))


def _stripe_timestamp(raw, now):
    occurred = (datetime.fromtimestamp(raw, timezone.utc)
                if isinstance(raw, int) and not isinstance(raw, bool)
                and 0 < raw <= now.timestamp() + SIGNATURE_TOLERANCE_SECONDS else now)
    return max(occurred, now - timedelta(days=MAX_ORDER_AGE_DAYS))


def _stripe_promotion_ids(obj):
    """Promotion code ids on a Checkout session, in order and without repeats.

    A Checkout session lists the promotion codes used by id only (API version
    2025-01-27.acacia and newer), so no Stripe call is needed. Anything of the
    wrong shape is skipped. The coupon behind a promotion code is ignored: one
    coupon can sit behind many promotion codes, each given to a different
    partner.
    """
    discounts = obj.get("discounts")
    if not isinstance(discounts, list):
        return ()
    found = []
    for entry in discounts[:MAX_STRIPE_DISCOUNTS]:
        if not isinstance(entry, dict):
            continue
        promotion = entry.get("promotion_code")
        if isinstance(promotion, dict):
            promotion = promotion.get("id")
        if (isinstance(promotion, str) and _PROMO_RE.fullmatch(promotion)
                and promotion not in found):
            found.append(promotion)
    return tuple(found)


def _stripe_order(obj, currency, body, event_created=None):
    """A paid Checkout session (or free-trial subscription checkout); an unpaid
    session waits for its async event.

    `event_created` is the time of the Stripe event that reported it, which is
    when the payment completed; the session itself was opened earlier."""
    is_sub = obj.get("mode") == "subscription"
    sub_id = _stripe_id(obj.get("subscription")) if is_sub else None
    payment_status = obj.get("payment_status")
    free_trial = payment_status == "no_payment_required" and is_sub and sub_id is not None
    if payment_status != "paid" and not free_trial:
        return 200, {"status": "ignored"}
    metadata = obj.get("metadata") if isinstance(obj.get("metadata"), dict) else {}
    ref = obj.get("client_reference_id") or metadata.get("pt_ref")
    if str(obj.get("currency") or "").upper() != currency:
        # The account sends every sale, so a refusal here would make Stripe
        # retry and in the end disable the endpoint for the sales that count.
        # Without a referral or a discount code it is simply not ours; with
        # either it is lost commission, worth a line in the log.
        ours = (bool(ref) or _coupon_text(metadata.get("pt_coupon")) is not None
                or bool(_stripe_promotion_ids(obj)))
        if not ours:
            return 200, {"status": "ignored"}
        logger.warning("affiliate_stripe_unsupported_currency currency=%s",
                       re.sub(r"[^A-Za-z]", "", str(obj.get("currency")))[:3])
        return 200, {"status": "unsupported_currency"}
    session_id = obj.get("id")
    if not isinstance(session_id, str) or not _ORDER_ID_RE.fullmatch(session_id):
        raise _bad(N_("The Stripe event has no valid session id."))
    raw_total = obj.get("amount_total")
    if free_trial and not isinstance(raw_total, bool) and (raw_total is None or raw_total == 0):
        net = Decimal("0.00")
    else:
        details = obj.get("total_details") if isinstance(obj.get("total_details"), dict) else {}
        tax = details.get("amount_tax") or 0
        net = _stripe_amount(raw_total, currency) - _stripe_amount(tax, currency)
        if net < 0:
            raise _bad(N_("The Stripe event has no valid amount."))
    now = datetime.now(timezone.utc)
    payment = obj.get("payment_intent")
    customer = obj.get("customer_details") if isinstance(obj.get("customer_details"), dict) else {}
    event = {
        "event": ORDER_PAID,
        "order_id": session_id,
        "amount": net,
        "currency": currency,
        "ref": ref if isinstance(ref, str) and _REF_RE.fullmatch(ref) else None,
        "coupon": _coupon_text(metadata.get("pt_coupon")),
        "promotion_ids": _stripe_promotion_ids(obj),
        "buyer_email_hashes": _stripe_buyer_hashes(
            customer.get("email"), obj.get("customer_email")),
        "occurred_at": _stripe_timestamp(obj.get("created"), now),
    }
    event["paid_at"] = (
        _stripe_timestamp(event_created, now)
        if isinstance(event_created, int) and not isinstance(event_created, bool)
        and event_created > 0 else event["occurred_at"])
    # A subscription session has no payment intent of its own; its first
    # invoice is the only handle a later refund can be matched by.
    invoice = _stripe_id(obj.get("invoice"))
    payment_ref = _stripe_id(payment) or invoice
    return record_order(event, _body_digest(body), source="stripe",
                        payment_ref=payment_ref, other_refs=(invoice,),
                        subscription_id=sub_id)


def _stripe_id(value):
    return value if isinstance(value, str) and 0 < len(value) <= 128 else None


def _stripe_invoice_subscription(obj):
    parent = obj.get("parent")
    if isinstance(parent, dict) and parent.get("type") == "subscription_details":
        details = parent.get("subscription_details")
        if isinstance(details, dict):
            sub = _stripe_id(details.get("subscription"))
            if sub:
                return sub
    return _stripe_id(obj.get("subscription"))


def _stripe_invoice_net(obj, currency):
    """Extract the tax-excluded net amount paid on a Stripe invoice across both
    legacy and API 2025-03-31.basil+ shapes."""
    amount_paid = obj.get("amount_paid")
    if not _is_non_negative_int(amount_paid):
        raise _bad(N_("The Stripe event has no valid amount."))
    if amount_paid == 0:
        return Decimal("0.00")
    paid = _stripe_amount(amount_paid, currency)
    total = obj.get("total")
    has_total = _is_non_negative_int(total) and total > 0
    excl = obj.get("total_excluding_tax")
    if has_total and _is_non_negative_int(excl) and excl <= total:
        if amount_paid == total:
            return _stripe_amount(excl, currency)
        return (paid * Decimal(excl) / Decimal(total)).quantize(Decimal("0.01"))
    if isinstance(obj.get("total_taxes"), list):
        tax_entries = obj["total_taxes"]
    elif isinstance(obj.get("total_tax_amounts"), list):
        tax_entries = obj["total_tax_amounts"]
    else:
        tax_entries = None
    if tax_entries is not None:
        tax_minor = 0
        for entry in tax_entries:
            if isinstance(entry, dict):
                amt = entry.get("amount")
                if _is_int(amt):
                    tax_minor += amt
                elif amt is not None:
                    raise _bad(N_("The Stripe event has no valid amount."))
    else:
        raw_tax = obj.get("tax")
        if raw_tax is None:
            tax_minor = 0
        elif _is_int(raw_tax):
            tax_minor = raw_tax
        else:
            raise _bad(N_("The Stripe event has no valid amount."))
    tax_minor = max(0, tax_minor)
    if has_total and amount_paid != total:
        net_total = total - tax_minor
        if net_total < 0:
            raise _bad(N_("The Stripe event has no valid amount."))
        return (paid * Decimal(net_total) / Decimal(total)).quantize(Decimal("0.01"))
    net = paid - _stripe_amount(tax_minor, currency)
    if net < 0:
        raise _bad(N_("The Stripe event has no valid amount."))
    return net


def _stripe_invoice_payment_refs(obj, invoice_id):
    pis, chs = [], []
    top_pi = _stripe_id(obj.get("payment_intent"))
    top_ch = _stripe_id(obj.get("charge"))
    if top_pi:
        pis.append(top_pi)
    if top_ch:
        chs.append(top_ch)
    payments = obj.get("payments")
    if isinstance(payments, dict) and isinstance(payments.get("data"), list):
        for entry in payments["data"]:
            if not isinstance(entry, dict):
                continue
            status = entry.get("status")
            if status is not None and status != "paid":
                continue
            payment = entry.get("payment")
            if not isinstance(payment, dict):
                continue
            entry_pi = _stripe_id(payment.get("payment_intent"))
            entry_ch = _stripe_id(payment.get("charge"))
            if entry_pi and entry_pi not in pis:
                pis.append(entry_pi)
            if entry_ch and entry_ch not in chs:
                chs.append(entry_ch)
    all_refs = [*pis, *chs, invoice_id]
    primary = all_refs[0]
    others = tuple(dict.fromkeys(r for r in all_refs[1:] if r and r != primary))
    return primary, others


def _stripe_invoice(obj, currency, body):
    """A paid subscription cycle invoice (renewal, or first paid invoice after
    a free trial). Initial subscription_create invoices are always ignored so
    the first payment is counted once via Checkout."""
    if obj.get("billing_reason") != "subscription_cycle":
        return 200, {"status": "ignored"}
    sub_id = _stripe_invoice_subscription(obj)
    if not sub_id:
        return 200, {"status": "ignored"}
    with get_conn() as conn:
        known = _find_subscription(conn, "stripe", sub_id) is not None
    if not known:
        return 200, {"status": "ignored"}
    if str(obj.get("currency") or "").upper() != currency:
        logger.warning("affiliate_stripe_unsupported_currency currency=%s",
                       re.sub(r"[^A-Za-z]", "", str(obj.get("currency")))[:3])
        return 200, {"status": "unsupported_currency"}
    invoice_id = obj.get("id")
    if not isinstance(invoice_id, str) or not _ORDER_ID_RE.fullmatch(invoice_id):
        raise _bad(N_("The Stripe event has no valid invoice id."))
    net = _stripe_invoice_net(obj, currency)
    if net == 0:
        return 200, {"status": "ignored"}
    now = datetime.now(timezone.utc)
    transitions = obj.get("status_transitions")
    paid_at = transitions.get("paid_at") if isinstance(transitions, dict) else None
    raw_ts = (paid_at if isinstance(paid_at, int) and not isinstance(paid_at, bool) and paid_at > 0
              else obj.get("created"))
    primary, others = _stripe_invoice_payment_refs(obj, invoice_id)
    event = {
        "event": ORDER_PAID,
        "order_id": invoice_id,
        "amount": net,
        "currency": currency,
        "ref": None,
        "buyer_email_hashes": _stripe_buyer_hashes(obj.get("customer_email")),
        "occurred_at": _stripe_timestamp(raw_ts, now),
    }
    created_raw = obj.get("created")
    window_at = (
        _stripe_timestamp(created_raw, now)
        if isinstance(created_raw, int) and not isinstance(created_raw, bool) and created_raw > 0
        else event["occurred_at"]
    )
    return record_order(
        event, _body_digest(body), source="stripe",
        payment_ref=primary, other_refs=others, subscription_id=sub_id,
        require_subscription=True, window_at=window_at,
    )


def _stripe_refund(obj, currency):
    """A refunded charge, matched to its order through the payment intent,
    charge id or invoice; a partial refund is converted to the net amount in
    proportion.

    The account sends every refund, most of them not for referral sales, so a
    charge that matches no order is acknowledged and ignored. One in the
    instance currency may still be an order that has not arrived yet; it is
    held quietly so that order starts out refunded."""
    pi = _stripe_id(obj.get("payment_intent"))
    invoice = _stripe_id(obj.get("invoice"))
    charge = _stripe_id(obj.get("id"))
    refs = sorted({ref for ref in (pi, invoice, charge) if ref})
    hold_refs = sorted({ref for ref in (pi, invoice) if ref}) or ([charge] if charge else [])
    charged, refunded = obj.get("amount"), obj.get("amount_refunded")
    valid = all(_is_non_negative_int(value) for value in (charged, refunded))
    if not refs:
        return 200, {"status": "ignored"}
    conn = get_conn()
    try:
        conn.begin()
        for ref in refs:
            _payment_lock(conn, ref)
        row = conn.execute(
            """SELECT order_id, amount FROM affiliate_conversions
                WHERE payment_ref = ANY(?)
                   OR (source = 'stripe' AND order_id = ANY(?))""",
            (refs, refs),
        ).fetchone()
        if row is None:
            ours = str(obj.get("currency") or "").upper() == currency
            if ours and valid and refunded > 0:
                for ref in hold_refs:
                    _hold_refund(conn, "stripe", ref, charged=charged, refunded=refunded)
            conn.commit()
            return 200, {"status": "ignored"}
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    if not valid:
        raise _bad(N_("The Stripe event has no valid amount."))
    amount = None
    if charged and refunded < charged:
        amount = (money(row["amount"]) * Decimal(refunded) / Decimal(charged)).quantize(
            Decimal("0.01"))
    return record_refund({"event": ORDER_REFUNDED, "order_id": row["order_id"],
                          "amount": amount})


def receive_stripe(headers, body, address=None):
    """Handle one Stripe event; return (status, response body). Every event
    type other than the ones it needs is acknowledged and ignored, so Stripe
    does not retry it."""
    with system_context("affiliate stripe webhook"):
        settings = current_settings()
        if settings[KEY_ENABLED] != "1":
            raise AffiliateError(404, "affiliate_disabled",
                                 t("The affiliate programme is switched off."))
        _signed_door("stripe", headers, STRIPE_SIGNATURE_HEADER, body, address)
        try:
            decoded = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise _bad(N_("The body must be a JSON object."))
        data = decoded.get("data") if isinstance(decoded, dict) else None
        obj = data.get("object") if isinstance(data, dict) else None
        kind = decoded.get("type") if isinstance(decoded, dict) else None
        if not isinstance(kind, str) or not isinstance(obj, dict):
            raise _bad(N_("The body is not a Stripe event."))
        if kind in STRIPE_PAID_EVENTS:
            return _stripe_order(obj, settings["currency"], body,
                                 event_created=decoded.get("created"))
        if kind == STRIPE_INVOICE_EVENT:
            return _stripe_invoice(obj, settings["currency"], body)
        if kind == STRIPE_REFUND_EVENT:
            return _stripe_refund(obj, settings["currency"])
        return 200, {"status": "ignored"}


# ─── DECISIONS ───────────────────────────────────────────────────────────────

MAX_BATCH = 100


def _require_decider(user):
    from api.authz import can_pay_commission
    if not can_pay_commission(user):
        raise PermissionError(t("Only the administrator decides on shop orders."))


def _parse_ids(value):
    if (not isinstance(value, list) or not value or len(value) > MAX_BATCH
            or any(isinstance(item, bool) or not isinstance(item, int) or item <= 0
                   for item in value)):
        raise ValueError(t("Choose between 1 and {max} orders.", max=MAX_BATCH))
    return list(dict.fromkeys(value))


def _positive_int(value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _parse_id(value):
    number = _positive_int(value)
    if number is None:
        raise ValueError(t("Invalid order."))
    return number


def _locked(conn, ids):
    rows = conn.execute(
        "SELECT * FROM affiliate_conversions WHERE id = ANY(?) ORDER BY id FOR UPDATE",
        (ids,),
    ).fetchall()
    return {row["id"]: row for row in rows}


def _partner_is_active(conn, partner_id):
    partner = conn.execute(
        "SELECT active, role FROM users WHERE id = ?", (partner_id,)).fetchone()
    return partner is not None and bool(partner["active"]) and partner["role"] == "partner"


def _approve(conn, ids, actor_id, automatic=False, confirm_flagged=False):
    """Approve the pending conversions among `ids` inside the caller's
    transaction; return one result per id, in order. An automatic approval
    also leaves alone any order with a refund or a review reason, which
    waits for a person. An order with a review reason answers `flagged` and
    stays pending, unless `confirm_flagged` is true and it is the only id of
    the request: a flagged order is approved one at a time.

    A renewal whose first payment is pending with review reasons answers
    `held_by_first_payment` (`skipped` when automatic), whatever
    `confirm_flagged` says: the decision belongs to the first payment, and
    the renewal follows it once it is made."""
    from api import leads
    recurring_months = int(_read_settings(conn)[KEY_RECURRING_MONTHS])
    rows = _locked(conn, ids)
    results = []
    for conversion_id in ids:
        row = rows.get(conversion_id)
        if (row is None or row["status"] != "pending"
                or (automatic and (row["refunded_amount"] is not None or row["flags"]))):
            results.append({"id": conversion_id, "result": "skipped",
                            "status": row["status"] if row else None})
            continue
        if row["partner_id"] is None or not _partner_is_active(conn, row["partner_id"]):
            # Money follows the link: a partner who was deactivated, erased or
            # deleted after the purchase earns nothing new. The order stays
            # pending, and the list tells the administrator why.
            results.append({"id": conversion_id, "result": "partner_inactive",
                            "status": row["status"]})
            continue
        if (row["is_renewal"] and row["subscription_id"] is not None
                and _subscription_first_payment_invalid(conn, row["subscription_id"])):
            results.append({"id": conversion_id, "result": "initial_order_cancelled",
                            "status": row["status"]})
            continue
        if row["is_renewal"] and recurring_months <= 0:
            results.append({"id": conversion_id, "result": "recurring_disabled",
                            "status": row["status"]})
            continue
        if (row["is_renewal"] and row["subscription_id"] is not None
                and _first_payment_flags(conn, row["subscription_id"])):
            results.append({"id": conversion_id,
                            "result": "skipped" if automatic else "held_by_first_payment",
                            "status": row["status"]})
            continue
        reasons = list(row["flags"] or [])
        if reasons and (automatic or not (confirm_flagged is True and len(ids) == 1)):
            results.append({"id": conversion_id,
                            "result": "skipped" if automatic else "flagged",
                            "status": row["status"]})
            continue
        value = money(row["amount"]) - money(row["refunded_amount"] or 0)
        lead_id, commission = leads.create_affiliate_lead(
            conn, partner_id=row["partner_id"], order_id=row["order_id"],
            value=value, actor_id=actor_id)
        conn.execute(
            """UPDATE affiliate_conversions
                  SET status = 'approved', lead_id = ?, decided_at = now(), decided_by = ?
                WHERE id = ?""",
            (lead_id, actor_id, conversion_id),
        )
        webhooks.on_conversion_approved(conn, conversion_id, automatic)
        results.append({"id": conversion_id, "result": "approved", "lead_id": lead_id,
                        "commission": commission, "currency": row["currency"],
                        "partner_id": row["partner_id"],
                        "order_id": row["order_id"], "flags": reasons})
    return results


def _after_approval(results, user, actor_id):
    """Notify and log what an approval committed; never raises."""
    from api import blocks
    from api import notifications as notif
    for item in results:
        if item["result"] != "approved":
            continue
        shown = f"{item['commission']:.2f} {item['currency']}"
        for effect in (
            lambda: notif.create_notification(
                item["partner_id"], "success",
                t("Purchase approved: order {order}", order=item["order_id"]),
                t("Your commission: {amount}", amount=shown),
                "affiliate.html",
                title_key="ntf_affiliate_approved_title",
                body_key="ntf_affiliate_approved_body",
                params={"order": item["order_id"], "amount": shown}),
            lambda: audit.log(user, "affiliate.approve", "lead", item["lead_id"],
                              f"{item['order_id']} | {item['commission']:.2f}"
                              + (f" | {','.join(item['flags'])}" if item.get("flags") else "")),
        ):
            try:
                effect()
            except Exception as exc:
                logger.warning("affiliate_effect_failed type=%s", type(exc).__name__)
        blocks.emit("affiliate.conversion", item["lead_id"], actor_id)


def _public_results(results):
    return [{key: value for key, value in item.items() if key not in ("partner_id", "flags")}
            for item in results]


def approve(user, ids, confirm_flagged=False):
    """The administrator approves the selected pending orders, all or none.

    An order with a review reason is approved one at a time, with
    `confirm_flagged` true; in a request with several ids such orders answer
    `flagged` and stay pending. A renewal behind a first payment that waits
    for review answers `held_by_first_payment` until that payment is decided."""
    _require_decider(user)
    ids = _parse_ids(ids)
    if not isinstance(confirm_flagged, bool):
        raise ValueError(t("Field '{field}' accepts only true or false.",
                           field="confirm_flagged"))
    conn = get_conn()
    try:
        conn.begin()
        results = _approve(conn, ids, user["id"], confirm_flagged=confirm_flagged)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    _after_approval(results, user, user["id"])
    return _public_results(results)


@system_context("maintenance: affiliate auto-approval")
def auto_approve():
    """Approve pending orders older than the refund window, when the
    administrator has switched that on. The window starts at the later of
    the shop's order time and its arrival here, so an order reported late
    (or paid late, as with bank debits) still gets the whole window. Orders
    with any refund or any review reason wait for a person, and so do Stripe
    subscription orders and renewals (whose refunds newer Stripe API versions
    do not expose reliably on webhooks), renewals whose first payment waits
    for review, and renewals when recurring commission is switched off. Returns how many were approved."""
    settings = current_settings()
    if settings[KEY_ENABLED] != "1" or settings[KEY_AUTO_APPROVE] != "1":
        return 0
    days = int(settings[KEY_AUTO_APPROVE_DAYS])
    recurring_months = int(settings[KEY_RECURRING_MONTHS])
    conn = get_conn()
    try:
        conn.begin()
        # Selected and locked in one statement: a refund arriving meanwhile
        # either commits first (and the row no longer matches) or waits, and a
        # row someone else holds is left for the next run.
        ids = [row["id"] for row in conn.execute(
            f"""SELECT id FROM affiliate_conversions
                WHERE status = 'pending' AND refunded_amount IS NULL
                  AND cardinality(flags) = 0
                  AND partner_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM users u WHERE u.id = partner_id
                                 AND u.active = 1 AND u.role = 'partner')
                  AND (source <> 'stripe' OR (left(payment_ref, 3) = 'pi_'
                                              AND subscription_id IS NULL
                                              AND external_subscription_id IS NULL
                                              AND NOT is_renewal))
                  AND (? > 0 OR NOT is_renewal)
                  AND (NOT is_renewal OR subscription_id IS NULL
                       OR NOT EXISTS (SELECT 1 FROM affiliate_conversions init
                                       WHERE init.subscription_id = affiliate_conversions.subscription_id
                                         AND NOT init.is_renewal
                                         AND {_INVALID_INITIAL_COND}))
                  AND NOT {_held_by_first_payment_cond("affiliate_conversions")}
                  AND GREATEST(occurred_at, received_at) <= now() - make_interval(days => ?)
                ORDER BY id LIMIT 1000
                FOR UPDATE SKIP LOCKED""",
            (recurring_months, days)).fetchall()]
        results = _approve(conn, ids, None, automatic=True) if ids else []
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    _after_approval(results, None, None)
    return sum(1 for item in results if item["result"] == "approved")


def reject(user, ids):
    """The administrator rejects pending or unattributed orders.

    Each order actually rejected is announced to subscribed webhook addresses
    in the same transaction."""
    _require_decider(user)
    ids = _parse_ids(ids)
    # Pooled connections autocommit, so the row lock only holds inside an
    # explicit transaction; without it an approval could land between the
    # check and the update and be overwritten, leaving a payable lead behind.
    conn = get_conn()
    try:
        conn.begin()
        rows = _locked(conn, ids)
        results = []
        for conversion_id in ids:
            row = rows.get(conversion_id)
            if row is None or row["status"] not in ("pending", "unattributed"):
                results.append({"id": conversion_id, "result": "skipped",
                                "status": row["status"] if row else None})
                continue
            changed = conn.execute(
                """UPDATE affiliate_conversions
                      SET status = 'rejected', decided_at = now(), decided_by = ?
                    WHERE id = ? AND status IN ('pending', 'unattributed')""",
                (user["id"], conversion_id),
            ).rowcount
            if changed == 1:
                webhooks.on_conversion_rejected(conn, conversion_id, row["status"])
            results.append({"id": conversion_id, "result": "rejected"})
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    for item in results:
        if item["result"] == "rejected":
            audit.log(user, "affiliate.reject", "affiliate_conversion", item["id"], "")
    return results


def assign(user, conversion_id, partner_id):
    """Give an unattributed order to a partner; it then waits for approval, or
    for review when a reason that can be computed at assignment applies.

    The attribution stays empty and no click or buyer data exists for such an
    order, so only the partner's refund share can give a reason. The answer
    carries the reasons; the other administrators get the bell. An assignment
    that leaves the order waiting for review is announced to subscribed
    webhook addresses in the same transaction, without the reasons.
    """
    _require_decider(user)
    conversion_id = _parse_id(conversion_id)
    if isinstance(partner_id, bool) or not isinstance(partner_id, int) or partner_id <= 0:
        raise ValueError(t("Choose an active partner."))
    not_unattributed = AffiliateError(409, "not_unattributed",
                                      t("Only an order without a partner can be assigned."))
    # A real transaction, as in reject(): a rejected or refunded order must
    # never come back to life as pending (and then be auto-approved).
    conn = get_conn()
    try:
        conn.begin()
        # Lock the subscription before locking conversion rows, matching
        # record_order and record_refund so concurrent deliveries cannot cycle.
        meta = conn.execute(
            "SELECT source, external_subscription_id FROM affiliate_conversions WHERE id = ?",
            (conversion_id,),
        ).fetchone()
        if meta is None:
            raise AffiliateError(404, "not_found", t("Order not found."))
        existing_sub = None
        prior_initial_ids = []
        if meta["external_subscription_id"]:
            _lock(conn, f"affiliate-sub:{meta['source']}:{meta['external_subscription_id']}")
            existing_sub = _find_subscription(
                conn, meta["source"], meta["external_subscription_id"],
            )
            if existing_sub is not None and existing_sub["partner_id"] == partner_id:
                prior_initial_ids = [
                    r["id"] for r in conn.execute(
                        """SELECT id FROM affiliate_conversions
                            WHERE subscription_id = ? AND NOT is_renewal""",
                        (existing_sub["id"],),
                    ).fetchall()
                ]
        lock_ids = sorted({conversion_id, *prior_initial_ids})
        rows = _locked(conn, lock_ids)
        row = rows.get(conversion_id)
        if row is None:
            raise AffiliateError(404, "not_found", t("Order not found."))
        if row["status"] != "unattributed":
            raise not_unattributed
        partner = conn.execute(
            "SELECT id, active, role FROM users WHERE id = ?", (partner_id,)).fetchone()
        if partner is None or not partner["active"] or partner["role"] != "partner":
            raise ValueError(t("Choose an active partner."))
        sub_row_id = row["subscription_id"]
        is_renewal = bool(row["is_renewal"])
        if row["external_subscription_id"] and sub_row_id is None:
            if existing_sub is None:
                link = _live_link(conn, partner_id)
                sub_row_id = _ensure_subscription(
                    conn, row["source"], row["external_subscription_id"], partner_id,
                    link["id"] if link else None, row["click_id"], row["occurred_at"],
                )
            elif existing_sub["partner_id"] == partner_id:
                sub_row_id = existing_sub["id"]
                prior_initials = sorted(
                    [rows[i] for i in prior_initial_ids
                     if i in rows and i != conversion_id and not rows[i]["is_renewal"]],
                    key=lambda r: (r["occurred_at"], r["id"]),
                )
                if prior_initials:
                    earliest = prior_initials[0]
                    if row["occurred_at"] < earliest["occurred_at"]:
                        is_renewal = False
                        # Demote later initial rows strictly on is_renewal; never alter
                        # status, lead_id, or already-approved commission.
                        conn.execute(
                            "UPDATE affiliate_conversions SET is_renewal = TRUE WHERE id = ANY(?)",
                            ([r["id"] for r in prior_initials],),
                        )
                        conn.execute(
                            """UPDATE affiliate_subscriptions
                                  SET started_at = LEAST(started_at, ?)
                                WHERE id = ?""",
                            (row["occurred_at"], sub_row_id),
                        )
                    else:
                        is_renewal = True
                else:
                    is_renewal = False
                    conn.execute(
                        """UPDATE affiliate_subscriptions
                              SET started_at = LEAST(started_at, ?)
                            WHERE id = ?""",
                        (row["occurred_at"], sub_row_id),
                    )
        # Computed while the order is still without a partner, so it is not
        # among the history the refund share reads. No click is passed: no
        # click lock is ever taken while the row locks above are held.
        flags = _review_flags(
            conn, {"occurred_at": row["occurred_at"]}, partner_id, None, None, is_renewal)
        changed = conn.execute(
            """UPDATE affiliate_conversions
                  SET status = 'pending', partner_id = ?, subscription_id = ?, is_renewal = ?,
                      flags = CAST(? AS text[])
                WHERE id = ? AND status = 'unattributed'""",
            (partner_id, sub_row_id, is_renewal, flags, conversion_id)).rowcount
        if changed == 0:
            raise not_unattributed
        if flags:
            webhooks.on_conversion_flagged(conn, conversion_id)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.assign", "affiliate_conversion", conversion_id,
              f"{row['order_id']} → {partner_id}")
    if flags:
        _announce_flags(conversion_id, row["order_id"], flags, skip_admin_id=user["id"])
    return {"id": conversion_id, "status": "pending", "partner_id": partner_id,
            "flags": flags}


def reverse(user, conversion_id):
    """Undo the unpaid commission of an order refunded after approval."""
    from api import leads
    _require_decider(user)
    conversion_id = _parse_id(conversion_id)
    conn = get_conn()
    try:
        conn.begin()
        row = conn.execute(
            "SELECT * FROM affiliate_conversions WHERE id = ? FOR UPDATE",
            (conversion_id,)).fetchone()
        if row is None:
            raise AffiliateError(404, "not_found", t("Order not found."))
        if row["status"] != "refund_after_approval" or not row["lead_id"]:
            raise AffiliateError(409, "not_refunded",
                                 t("Only an approved order that was refunded can be reversed."))
        if money(row["refunded_amount"] or 0) < money(row["amount"]):
            raise AffiliateError(
                409, "partial_refund",
                t("Only part of this order was refunded. Correct the lead's commission by hand "
                  "if needed."))
        try:
            partner_id, commission = leads.reverse_affiliate_lead(
                conn, row["lead_id"], user["id"])
        except leads.LeadWorkflowConflict as exc:
            raise AffiliateError(409, exc.code, str(exc))
        conn.execute(
            """UPDATE affiliate_conversions
                  SET status = 'reversed', decided_at = now(), decided_by = ?
                WHERE id = ?""",
            (user["id"], conversion_id))
        webhooks.on_conversion_reversed(conn, conversion_id, commission)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.reverse", "lead", row["lead_id"],
              f"{row['order_id']} | {commission or 0:.2f}")
    return {"id": conversion_id, "status": "reversed", "lead_id": row["lead_id"]}


# ─── HTTP ────────────────────────────────────────────────────────────────────

def _json_response(status, payload, headers=None):
    from fastapi import Response
    return Response(
        content=json.dumps(payload, ensure_ascii=False),
        status_code=status,
        headers=headers or {},
        media_type="application/json; charset=utf-8",
    )


def _error_response(exc):
    return _json_response(exc.status, {"error": exc.message, "code": exc.code}, exc.headers)


def _declared_length(headers):
    raw = headers.get("content-length")
    if raw is None:
        return None
    try:
        value = int(raw)
        return value if value >= 0 else None
    except ValueError:
        return None


async def _read_bounded_body(request, limit):
    chunks = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > limit:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


def register(app, config):
    """The shop-facing doors. They carry no session cookie, so they live
    outside the cookie router (which refuses a POST without a browser origin)
    and must be registered before its /api routes."""
    from fastapi import Request, Response
    from fastapi.concurrency import run_in_threadpool
    from api.i18n import language_from_header, use_language

    def _run_webhook(headers, raw_body, remote_addr):
        with use_language(language_from_header(headers.get("Accept-Language"))):
            try:
                status, payload = receive_webhook(headers, raw_body, remote_addr)
            except AffiliateError as exc:
                return _error_response(exc)
            return _json_response(status, payload)

    async def affiliate_webhook(request: Request):
        declared = _declared_length(request.headers)
        if declared is not None and declared > MAX_BODY_BYTES:
            with use_language(language_from_header(request.headers.get("Accept-Language"))):
                return _error_response(AffiliateError(
                    413, "too_large", t("The request body is too large.")))
        raw_body = await _read_bounded_body(request, MAX_BODY_BYTES)
        if raw_body is None:
            with use_language(language_from_header(request.headers.get("Accept-Language"))):
                return _error_response(AffiliateError(
                    413, "too_large", t("The request body is too large.")))
        remote_addr = request.client.host if request.client else None
        return await run_in_threadpool(_run_webhook, request.headers, raw_body, remote_addr)

    async def affiliate_redirect(code: str, request: Request):
        remote_addr = request.client.host if request.client else None
        target = await run_in_threadpool(
            follow_link,
            code,
            remote_addr,
            request.method,
            request.headers.get("User-Agent", ""),
        )
        if target is None:
            return Response(status_code=404)
        return Response(status_code=302, headers={"Location": target, "Cache-Control": "no-store"})

    def _run_stripe(headers, raw_body, remote_addr):
        with use_language(language_from_header(headers.get("Accept-Language"))):
            try:
                status, payload = receive_stripe(headers, raw_body, remote_addr)
            except AffiliateError as exc:
                return _error_response(exc)
            return _json_response(status, payload)

    async def affiliate_stripe(request: Request):
        declared = _declared_length(request.headers)
        if declared is not None and declared > MAX_BODY_BYTES:
            with use_language(language_from_header(request.headers.get("Accept-Language"))):
                return _error_response(AffiliateError(
                    413, "too_large", t("The request body is too large.")))
        raw_body = await _read_bounded_body(request, MAX_BODY_BYTES)
        if raw_body is None:
            with use_language(language_from_header(request.headers.get("Accept-Language"))):
                return _error_response(AffiliateError(
                    413, "too_large", t("The request body is too large.")))
        remote_addr = request.client.host if request.client else None
        return await run_in_threadpool(_run_stripe, request.headers, raw_body, remote_addr)

    app.add_api_route("/api/affiliate/webhook", affiliate_webhook, methods=["POST"], name="affiliate_webhook")
    app.add_api_route("/api/affiliate/stripe", affiliate_stripe, methods=["POST"], name="affiliate_stripe")
    app.add_api_route("/r/{code}", affiliate_redirect, methods=["GET", "HEAD"], name="affiliate_redirect")


# ─── PARTNER AND ADMIN API (cookie router) ───────────────────────────────────

def _fetch_link_activity(conn, link_ids):
    """Fetch per-link click counts and link-attributed conversion rows."""
    ids = list(dict.fromkeys(link_ids))
    if not ids:
        return [], [], []
    click_rows = conn.execute(
        """SELECT link_id, count(*) AS n
             FROM affiliate_clicks
            WHERE link_id = ANY(?)
            GROUP BY link_id""",
        (ids,),
    ).fetchall()
    order_rows = conn.execute(
        """SELECT c.id, c.link_id, c.partner_id, c.status, c.amount,
                  c.refunded_amount, c.is_renewal, l.commission
             FROM affiliate_conversions c
             LEFT JOIN leads l ON l.id = c.lead_id
            WHERE c.attribution = 'link'
              AND c.link_id = ANY(?)
              AND c.status IN ('pending', 'approved', 'refund_after_approval')""",
        (ids,),
    ).fetchall()
    return ids, click_rows, order_rows


def _price_link_results(ids, click_rows, order_rows, forecast=None, pending_by_id=None):
    """Aggregate fetched click and order rows into per-link counters and money."""
    from api import leads
    if not ids:
        return {}
    results = {
        link_id: {
            "clicks": 0,
            "purchases": 0,
            "renewals": 0,
            "pending_count": 0,
            "pending_commission": Decimal("0"),
            "approved_commission": Decimal("0"),
        }
        for link_id in ids
    }
    for row in click_rows:
        entry = results.get(row["link_id"])
        if entry is not None:
            entry["clicks"] = row["n"]
    if forecast is None:
        forecast = leads.affiliate_commission_forecaster()
    for row in order_rows:
        entry = results.get(row["link_id"])
        if entry is None:
            continue
        if row["is_renewal"]:
            entry["renewals"] += 1
        else:
            entry["purchases"] += 1
        if row["status"] == "pending":
            entry["pending_count"] += 1
            if row["partner_id"] is not None:
                if pending_by_id is not None and row["id"] in pending_by_id:
                    amount = pending_by_id[row["id"]]
                else:
                    net = money(row["amount"]) - money(row["refunded_amount"] or 0)
                    amount = Decimal(str(forecast(row["partner_id"], net)))
                entry["pending_commission"] += amount
        else:
            entry["approved_commission"] += money(row["commission"] or 0)
    for entry in results.values():
        entry["pending_commission"] = f"{money(entry['pending_commission']):.2f}"
        entry["approved_commission"] = f"{money(entry['approved_commission']):.2f}"
    return results


def link_results(conn, link_ids):
    """Per-link clicks, purchases, renewals and commission for `link_ids`.

    Counts only link-attributed orders (`attribution = 'link'`) so discount code
    orders and manually assigned orders stay outside every link row. Pending
    commission is priced using the same commission rules as
    leads.affiliate_commission_forecast without opening a nested connection.
    """
    from api import leads
    ids, click_rows, order_rows = _fetch_link_activity(conn, link_ids)
    if not ids:
        return {}
    return _price_link_results(
        ids, click_rows, order_rows,
        forecast=leads.affiliate_commission_forecaster(conn=conn),
    )


def _links_of(conn, partner_id):
    return conn.execute(
        """SELECT id, code, name, landing_path, partner_id, created_at, revoked_at
             FROM affiliate_links
            WHERE partner_id = ?
            ORDER BY (revoked_at IS NULL) DESC, (name IS NULL) DESC, id DESC""",
        (partner_id,),
    ).fetchall()


def my_summary(user):
    """The partner's own link and what it brought, for his dashboard."""
    from api import leads
    settings = current_settings()
    conn = get_conn()
    try:
        link = _live_link(conn, user["id"])
        partner_links = _links_of(conn, user["id"])
        link_ids, click_rows, link_order_rows = _fetch_link_activity(
            conn, [row["id"] for row in partner_links],
        )
        clicks = conn.execute(
            "SELECT count(*) AS n FROM affiliate_clicks WHERE partner_id = ?",
            (user["id"],)).fetchone()["n"]
        rows = conn.execute(
            """SELECT c.id, c.status, c.amount, c.refunded_amount, c.is_renewal, l.commission
                 FROM affiliate_conversions c
                 LEFT JOIN leads l ON l.id = c.lead_id
                WHERE c.partner_id = ?
                  AND c.status IN ('pending', 'approved', 'refund_after_approval')""",
            (user["id"],)).fetchall()
        # RLS already limits a partner to his own rows; the WHERE is belt and braces.
        coupons = conn.execute(
            """SELECT id, code, created_at FROM affiliate_coupons
                WHERE partner_id = ? AND revoked_at IS NULL ORDER BY id""",
            (user["id"],)).fetchall()
    finally:
        conn.close()
    forecast = leads.affiliate_commission_forecaster()
    pending = [row for row in rows if row["status"] == "pending"]
    renewals = sum(1 for row in rows if row["is_renewal"])
    pending_by_id = {
        row["id"]: Decimal(str(forecast(
            user["id"], money(row["amount"]) - money(row["refunded_amount"] or 0),
        )))
        for row in pending
    }
    pending_commission = sum(pending_by_id.values(), Decimal("0"))
    approved_commission = sum(
        money(row["commission"] or 0) for row in rows if row["status"] != "pending")
    per_link = _price_link_results(
        link_ids, click_rows, link_order_rows,
        forecast=forecast, pending_by_id=pending_by_id,
    )
    from api.config import Config
    base_url = Config.load().base_url
    link = dict(link) if link else None
    if link:
        link["url"] = f"{base_url}/r/{link['code']}"
    max_links = int(settings[KEY_MAX_LINKS])
    live_count = sum(1 for row in partner_links if row["revoked_at"] is None)
    return {
        "enabled": settings[KEY_ENABLED] == "1",
        "link": link,
        "links": [{**_link_view(row, base_url), **per_link[row["id"]]}
                  for row in partner_links],
        "max_links": max_links,
        "link_slots_left": max(0, max_links - live_count),
        "coupons": [{"id": c["id"], "code": str(c["code"]),
                     "created_at": _iso(c["created_at"])} for c in coupons],
        "clicks": clicks,
        "purchases": len(rows) - renewals,
        "renewals": renewals,
        "recurring_months": int(settings[KEY_RECURRING_MONTHS]),
        "pending_count": len(pending),
        "pending_commission": f"{money(pending_commission):.2f}",
        "approved_commission": f"{money(approved_commission):.2f}",
        "currency": settings["currency"],
        "orders": _read_orders(user, limit=20, forecast=forecast),
    }


PAGE_SIZE = 50


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def list_conversions(user, filters):
    """Orders for the producer's staff, newest first, with the commission
    each one earned (approved) or would earn (pending)."""
    from api import gdpr, leads
    from api.authz import is_staff
    if not is_staff(user):
        raise PermissionError(t("Access denied."))
    status = filters.get("status")
    if status is not None and status not in CONVERSION_STATUSES:
        raise ValueError(t("Unknown order status."))
    partner_id = filters.get("partner_id")
    if partner_id is not None:
        partner_id = _positive_int(partner_id)
        if partner_id is None:
            raise ValueError(t("Invalid partner."))
    review = filters.get("review")
    if review is not None and review != "1":
        raise ValueError(t("Field 'review' must be 1."))
    page = filters.get("page") or "1"
    page = int(page) if str(page).isdigit() and 0 < int(page) <= 10000 else 1
    where, params = [], []
    if status:
        where.append("c.status = ?")
        params.append(status)
    if partner_id:
        where.append("c.partner_id = ?")
        params.append(partner_id)
    if review:
        # Pending orders with reasons of their own, or whose renewal waits
        # behind a pending first payment that has reasons.
        where.append("c.status = 'pending' AND (cardinality(c.flags) > 0"
                     f" OR {_held_by_first_payment_cond('c')})")
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    conn = get_conn()
    try:
        settings = _read_settings(conn)
        total = conn.execute(
            f"SELECT count(*) AS n FROM affiliate_conversions c {clause}", params
        ).fetchone()["n"]
        rows = conn.execute(
            f"""SELECT c.id, c.order_id, c.source, c.status, c.amount, c.refunded_amount,
                       c.currency, c.occurred_at, c.received_at, c.partner_id,
                       c.is_renewal, c.flags,
                       (SELECT h.flags FROM affiliate_conversions h
                         WHERE c.status = 'pending' AND c.is_renewal
                           AND c.subscription_id IS NOT NULL
                           AND h.subscription_id = c.subscription_id
                           AND NOT h.is_renewal AND h.status = 'pending'
                           AND cardinality(h.flags) > 0
                         ORDER BY h.id LIMIT 1) AS flags_inherited,
                       (c.is_renewal AND c.subscription_id IS NOT NULL
                        AND EXISTS (SELECT 1 FROM affiliate_conversions init
                                     WHERE init.subscription_id = c.subscription_id
                                       AND NOT init.is_renewal
                                       AND {_INVALID_INITIAL_COND}))
                           AS initial_order_cancelled,
                       u.name AS partner_name, u.email AS partner_email,
                       (u.active = 1 AND u.role = 'partner') AS partner_active,
                       c.lead_id, c.decided_at,
                       c.attribution, c.coupon_id, c.coupon_ref,
                       k.code AS coupon_code, lp.name AS link_partner_name,
                       al.id AS link_id, al.name AS link_name,
                       (al.revoked_at IS NOT NULL) AS link_revoked,
                       l.commission, l.commission_paid_at
                  FROM affiliate_conversions c
                  LEFT JOIN users u ON u.id = c.partner_id
                  LEFT JOIN affiliate_coupons k ON k.id = c.coupon_id
                  {owned_link_join("c")}
                  LEFT JOIN users lp ON lp.id = c.link_partner_id
                  LEFT JOIN leads l ON l.id = c.lead_id
                  {clause}
                 ORDER BY c.received_at DESC, c.id DESC
                 LIMIT ? OFFSET ?""",
            params + [PAGE_SIZE, (page - 1) * PAGE_SIZE],
        ).fetchall()
    finally:
        conn.close()
    forecast = leads.affiliate_commission_forecaster()
    items = []
    for row in rows:
        item = dict(row)
        # Which kind of "not active" decides what the screen may suggest: an
        # erased account must never be reactivated to be paid. None: the order
        # has no partner (never had one, or the account was deleted).
        email = item.pop("partner_email")
        if row["partner_id"] is None:
            partner_state = None
        elif email == gdpr.erased_email(row["partner_id"]):
            partner_state = "erased"
        else:
            partner_state = "active" if row["partner_active"] else "inactive"
        net = money(row["amount"]) - money(row["refunded_amount"] or 0)
        if row["status"] == "pending":
            # A deleted partner leaves a pending order with nobody to earn on it.
            commission = (None if row["partner_id"] is None
                          else forecast(row["partner_id"], net))
        else:
            commission = row["commission"]
        item.update({
            "amount": f"{money(row['amount']):.2f}",
            "refunded_amount": (None if row["refunded_amount"] is None
                                else f"{money(row['refunded_amount']):.2f}"),
            "commission": None if commission is None else f"{money(commission):.2f}",
            "commission_paid": bool(row["commission_paid_at"]),
            "is_renewal": bool(row["is_renewal"]),
            "link_revoked": bool(row["link_revoked"]),
            "flags": list(row["flags"] or []),
            "flags_inherited": list(row["flags_inherited"] or []),
            "initial_order_cancelled": bool(row["initial_order_cancelled"]),
            "partner_active": bool(row["partner_active"]),
            "partner_state": partner_state,
            "occurred_at": _iso(row["occurred_at"]),
            "received_at": _iso(row["received_at"]),
            "decided_at": _iso(row["decided_at"]),
        })
        item.pop("commission_paid_at")
        items.append(item)
    return {
        "items": items,
        "page": page,
        "per_page": PAGE_SIZE,
        "total": total,
        "recurring_months": int(settings[KEY_RECURRING_MONTHS]),
    }


# ─── DISCOUNT CODES ──────────────────────────────────────────────────────────

_COUPON_CODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$")
_COUPON_FIELDS = {"partner_id", "code", "stripe_promotion_code_id"}


def _require_coupon_admin(user):
    from api.authz import can_pay_commission
    if not can_pay_commission(user):
        raise PermissionError(t("Only the administrator assigns and revokes discount codes."))


def _coupon_view(row):
    view = {
        "id": row["id"],
        "code": str(row["code"]),
        "partner_id": row["partner_id"],
        "stripe_promotion_code_id": row["stripe_promotion_code_id"],
        "created_at": _iso(row["created_at"]),
        "revoked_at": _iso(row["revoked_at"]),
        "status": "revoked" if row["revoked_at"] is not None else "live",
    }
    keys = row.keys() if hasattr(row, "keys") else row
    if "partner_name" in keys:
        view["partner_name"] = row["partner_name"]
    if "partner_active" in keys:
        view["partner_active"] = bool(row["partner_active"])
    return view


def create_coupon(user, data):
    """Give a partner a discount code. Only the administrator does this; the
    code text stays reserved for good, also after it is revoked."""
    _require_coupon_admin(user)
    if not isinstance(data, dict):
        data = {}
    unknown = sorted(set(data) - _COUPON_FIELDS)
    if unknown:
        raise ValueError(t("Unknown field: {field}.", field=str(unknown[0])[:40]))
    partner_id = data.get("partner_id")
    if isinstance(partner_id, bool) or not isinstance(partner_id, int) or partner_id <= 0:
        raise ValueError(t("Choose an active partner."))
    code = data.get("code")
    code = code.strip() if isinstance(code, str) else None
    if code is None or not _COUPON_CODE_RE.match(code):
        raise ValueError(t("A discount code has 3 to 40 letters, digits, dashes or "
                           "underscores and starts with a letter or a digit."))
    promotion_id = data.get("stripe_promotion_code_id")
    if promotion_id is None or (isinstance(promotion_id, str) and not promotion_id.strip()):
        promotion_id = None
    else:
        promotion_id = promotion_id.strip() if isinstance(promotion_id, str) else None
        if promotion_id is None or not _PROMO_RE.match(promotion_id):
            raise ValueError(t("A Stripe promotion code id starts with promo_ followed by "
                               "letters, digits or underscores."))
    conn = get_conn()
    try:
        conn.begin()
        partner = conn.execute(
            "SELECT id, active, role FROM users WHERE id = ?", (partner_id,)).fetchone()
        if partner is None or not partner["active"] or partner["role"] != "partner":
            raise ValueError(t("Choose an active partner."))
        try:
            row = conn.execute(
                """INSERT INTO affiliate_coupons
                          (code, partner_id, stripe_promotion_code_id, created_by)
                   VALUES (?, ?, ?, ?)
                RETURNING id, code, partner_id, stripe_promotion_code_id,
                          created_at, revoked_at""",
                (code, partner_id, promotion_id, user["id"])).fetchone()
        except IntegrityError as exc:
            conn.rollback()
            constraint = getattr(exc.diag, "constraint_name", None)
            if constraint == "affiliate_coupons_code_key":
                raise AffiliateError(
                    409, "code_taken",
                    t("This discount code is taken. A code stays reserved after it is "
                      "revoked, so choose another text."))
            if constraint == "affiliate_coupons_promo_idx":
                raise AffiliateError(
                    409, "promotion_taken",
                    t("This Stripe promotion code id already belongs to another "
                      "discount code."))
            raise
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.coupon_create", "affiliate_coupon", row["id"],
              f"{code} → {partner_id}")
    return _coupon_view(row)


def list_coupons(user, filters):
    """Discount codes for the producer's staff: live ones first, newest first."""
    from api.authz import is_staff
    if not is_staff(user):
        raise PermissionError(t("Access denied."))
    status = filters.get("status")
    if status is not None and status not in ("live", "revoked"):
        raise ValueError(t("Unknown discount code status."))
    partner_id = filters.get("partner_id")
    if partner_id is not None:
        partner_id = _positive_int(partner_id)
        if partner_id is None:
            raise ValueError(t("Invalid partner."))
    page = filters.get("page") or "1"
    page = int(page) if str(page).isdigit() and 0 < int(page) <= 10000 else 1
    where, params = [], []
    if status == "live":
        where.append("k.revoked_at IS NULL")
    elif status == "revoked":
        where.append("k.revoked_at IS NOT NULL")
    if partner_id:
        where.append("k.partner_id = ?")
        params.append(partner_id)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    conn = get_conn()
    try:
        total = conn.execute(
            f"SELECT count(*) AS n FROM affiliate_coupons k {clause}", params
        ).fetchone()["n"]
        rows = conn.execute(
            f"""SELECT k.id, k.code, k.partner_id, k.stripe_promotion_code_id,
                       k.created_at, k.revoked_at, u.name AS partner_name,
                       (u.active = 1 AND u.role = 'partner') AS partner_active
                  FROM affiliate_coupons k
                  LEFT JOIN users u ON u.id = k.partner_id
                  {clause}
                 ORDER BY (k.revoked_at IS NULL) DESC, k.id DESC
                 LIMIT ? OFFSET ?""",
            params + [PAGE_SIZE, (page - 1) * PAGE_SIZE],
        ).fetchall()
    finally:
        conn.close()
    return {
        "items": [_coupon_view(row) for row in rows],
        "page": page,
        "per_page": PAGE_SIZE,
        "total": total,
    }


def revoke_coupon(user, coupon_id):
    """Stop a discount code for good. There is no way back and no delete: the
    text stays reserved, so a new code is issued instead."""
    _require_coupon_admin(user)
    coupon_id = _positive_int(coupon_id)
    if coupon_id is None:
        raise ValueError(t("Invalid discount code."))
    conn = get_conn()
    try:
        conn.begin()
        row = conn.execute(
            """UPDATE affiliate_coupons SET revoked_at = now(), revoked_by = ?
                WHERE id = ? AND revoked_at IS NULL
            RETURNING id, code, revoked_at""",
            (user["id"], coupon_id)).fetchone()
        if row is None:
            exists = conn.execute(
                "SELECT 1 FROM affiliate_coupons WHERE id = ?", (coupon_id,)).fetchone()
            if exists is None:
                raise AffiliateError(404, "not_found", t("Discount code not found."))
            raise AffiliateError(409, "already_revoked",
                                 t("This discount code is already revoked."))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    audit.log(user, "affiliate.coupon_revoke", "affiliate_coupon", coupon_id, str(row["code"]))
    return {"id": row["id"], "code": str(row["code"]), "status": "revoked",
            "revoked_at": _iso(row["revoked_at"])}


def _list_links(user, filters, per_page=PAGE_SIZE):
    """Referral links for the producer's staff: live ones first, newest first."""
    from api.authz import is_staff
    if not is_staff(user):
        raise PermissionError(t("Access denied."))
    filters = filters or {}
    status = filters.get("status")
    if status is not None and status not in ("live", "revoked"):
        raise ValueError(t("Unknown link status."))
    partner_id = filters.get("partner_id")
    if partner_id is not None:
        partner_id = None if isinstance(partner_id, bool) else _positive_int(partner_id)
        if partner_id is None:
            raise ValueError(t("Invalid partner."))
    page = filters.get("page") or "1"
    page = int(page) if str(page).isascii() and str(page).isdigit() and 0 < int(page) <= 10000 else 1
    where, params = [], []
    if status == "live":
        where.append("k.revoked_at IS NULL")
    elif status == "revoked":
        where.append("k.revoked_at IS NOT NULL")
    if partner_id:
        where.append("k.partner_id = ?")
        params.append(partner_id)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    conn = get_conn()
    try:
        settings = _read_settings(conn)
        total = conn.execute(
            f"SELECT count(*) AS n FROM affiliate_links k {clause}", params
        ).fetchone()["n"]
        rows = conn.execute(
            f"""SELECT k.id, k.code, k.name, k.landing_path, k.partner_id,
                       k.created_at, k.revoked_at, u.name AS partner_name,
                       (u.active = 1 AND u.role = 'partner') AS partner_active
                  FROM affiliate_links k
                  LEFT JOIN users u ON u.id = k.partner_id
                  {clause}
                 ORDER BY (k.revoked_at IS NULL) DESC, k.id DESC
                 LIMIT ? OFFSET ?""",
            params + [per_page, (page - 1) * per_page],
        ).fetchall()
        link_ids, click_rows, order_rows = _fetch_link_activity(
            conn, [row["id"] for row in rows],
        )
    finally:
        conn.close()
    results = _price_link_results(link_ids, click_rows, order_rows)
    from api.config import Config
    base_url = Config.load().base_url
    return {
        "items": [{**_link_view(row, base_url), **results[row["id"]]} for row in rows],
        "page": page,
        "per_page": per_page,
        "total": total,
        "currency": settings["currency"],
    }


def list_links(user, filters):
    """Referral links for the producer's staff: live ones first, newest first."""
    return _list_links(user, filters, per_page=PAGE_SIZE)


def _route_my_link(user, groups, qs, body):
    ensure_link(user)
    return 200, my_summary(user)


def _route_my_link_create(user, groups, qs, body):
    return 201, create_link(user, body)


def _route_my_link_revoke(user, groups, qs, body):
    return 200, revoke_link(user, groups["id"], own=True)


def _route_links(user, groups, qs, body):
    return 200, list_links(user, _first(qs))


def _route_link_create(user, groups, qs, body):
    data = body if isinstance(body, dict) else {}
    return 201, create_link(user, data, partner_id=data.get("partner_id"))


def _route_link_revoke(user, groups, qs, body):
    return 200, revoke_link(user, groups["id"])


_QR_CONTENT_TYPES = {
    "svg": "image/svg+xml",
    "png": "image/png",
}


def qr_bytes(url, fmt):
    """Encode `url` as a QR code in SVG or PNG bytes using segno."""
    if fmt not in _QR_CONTENT_TYPES:
        raise ValueError(t("Choose the svg or png format."))
    buffer = io.BytesIO()
    qr = segno.make(url, error="m")
    if fmt == "svg":
        qr.save(buffer, kind="svg", scale=8, border=4, dark="#111827")
    else:
        qr.save(buffer, kind="png", scale=10, border=4)
    return buffer.getvalue()


def handle_link_qr(handler, user, raw_id, qs):
    """Stream one live referral link's QR code as an SVG or PNG attachment.

    Encodes only `<base_url>/r/<code>` so partner-typed names and landing paths
    never enter the downloaded file or filename. Returns `(None, None)` once the
    raw image bytes have been written.
    """
    from api.authz import is_partner, is_staff_or_partner
    if not is_staff_or_partner(user):
        return 403, {"error": t("Access denied.")}
    if is_partner(user) and not is_enabled():
        return 404, {
            "error": t("The affiliate programme is switched off."),
            "code": "affiliate_disabled",
        }
    fmt = (qs.get("format") or ["svg"])[0] if qs else "svg"
    if fmt not in _QR_CONTENT_TYPES:
        return 400, {"error": t("Choose the svg or png format.")}
    link_id = None if isinstance(raw_id, bool) else _positive_int(raw_id)
    if link_id is None:
        return 404, {"error": t("Link not found.")}
    conn = get_conn()
    try:
        row = conn.execute(
            """SELECT id, code, partner_id
                 FROM affiliate_links
                WHERE id = ? AND revoked_at IS NULL""",
            (link_id,),
        ).fetchone()
    finally:
        conn.close()
    if row is None or (is_partner(user) and row["partner_id"] != user["id"]):
        return 404, {"error": t("Link not found.")}
    from api.config import Config
    from api.knowledge import DOWNLOAD_POLICY
    url = f"{Config.load().base_url}/r/{row['code']}"
    data = qr_bytes(url, fmt)
    handler.send_response(200)
    handler.send_header("Content-Type", _QR_CONTENT_TYPES[fmt])
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header(
        "Content-Disposition",
        f'attachment; filename="partnertype-link-{row["code"]}.{fmt}"',
    )
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Content-Security-Policy", DOWNLOAD_POLICY)
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(data)
    return None, None


def _route_me(user, groups, qs, body):
    return 200, my_summary(user)


def _read_orders(user, status=None, limit=20, forecast=None, with_link=False):
    from api import leads
    role = (user or {}).get("role")
    if role not in ("admin", "manager", "partner"):
        raise PermissionError(t("Access denied."))
    if status is not None and status not in CONVERSION_STATUSES:
        raise ValueError(t("Unknown order status."))
    limit = max(1, min(int(limit), PAGE_SIZE))
    if role != "partner":
        filters = {"status": status} if status else {}
        return list_conversions(user, filters)["items"][:limit]
    where = "WHERE c.partner_id = ?" + (" AND c.status = ?" if status else "")
    params = [user["id"]] + ([status] if status else [])
    conn = get_conn()
    try:
        rows = conn.execute(
            f"""SELECT c.id, c.order_id, c.status, c.amount, c.refunded_amount, c.currency,
                       c.occurred_at, c.is_renewal, c.attribution, l.commission,
                       al.id AS link_id, al.name AS link_name
                  FROM affiliate_conversions c
                  LEFT JOIN leads l ON l.id = c.lead_id
                  {owned_link_join("c")}
                  {where}
                 ORDER BY c.received_at DESC, c.id DESC LIMIT ?""",
            params + [limit]).fetchall()
    finally:
        conn.close()
    if forecast is None:
        forecast = leads.affiliate_commission_forecaster()
    items = []
    for row in rows:
        net = money(row["amount"]) - money(row["refunded_amount"] or 0)
        commission = (forecast(user["id"], net)
                      if row["status"] == "pending" else row["commission"])
        item = {
            "id": row["id"], "order_id": row["order_id"], "status": row["status"],
            "amount": f"{money(row['amount']):.2f}", "currency": row["currency"],
            "occurred_at": _iso(row["occurred_at"]),
            "commission": None if commission is None else f"{money(commission):.2f}",
            "is_renewal": bool(row["is_renewal"]),
            "attribution": row["attribution"],
        }
        if with_link:
            item["link_id"] = row["link_id"]
            item["link_name"] = row["link_name"]
        items.append(item)
    return items


def read_orders(user, status=None, limit=20):
    """Orders the user may see, newest first, for the AI assistant and the
    gateway. Each order carries its link id and name. Reading only: no
    decision is ever made through here."""
    return _read_orders(user, status=status, limit=limit, with_link=True)


def read_links(user, status=None, partner_id=None, limit=20):
    """Referral links the user may see with their results, for the assistant
    and the gateway. Reading only: no link is created or switched off here."""
    role = (user or {}).get("role")
    if role not in ("admin", "manager", "partner"):
        raise PermissionError(t("Access denied."))
    if status is not None and status not in ("live", "revoked"):
        raise ValueError(t("Unknown link status."))
    if partner_id is not None:
        partner_id = None if isinstance(partner_id, bool) else _positive_int(partner_id)
        if partner_id is None:
            raise ValueError(t("Invalid partner."))
    if limit is None:
        limit = 20
    if isinstance(limit, (bool, float)):
        raise ValueError(t("The limit must be an integer."))
    try:
        limit = int(limit)
    except (TypeError, ValueError):
        raise ValueError(t("The limit must be an integer."))
    limit = max(1, min(limit, PAGE_SIZE))
    if role != "partner":
        filters = {}
        if status is not None:
            filters["status"] = status
        if partner_id is not None:
            filters["partner_id"] = partner_id
        listing = _list_links(user, filters, per_page=limit)
        currency = listing["currency"]
        return [{**item, "currency": currency} for item in listing["items"]]
    if partner_id is not None and partner_id != user["id"]:
        return []
    conn = get_conn()
    try:
        settings = _read_settings(conn)
        rows = _links_of(conn, user["id"])
        if status == "live":
            rows = [row for row in rows if row["revoked_at"] is None]
        elif status == "revoked":
            rows = [row for row in rows if row["revoked_at"] is not None]
        rows = rows[:limit]
        link_ids, click_rows, order_rows = _fetch_link_activity(
            conn, [row["id"] for row in rows],
        )
    finally:
        conn.close()
    results = _price_link_results(link_ids, click_rows, order_rows)
    currency = settings["currency"]
    from api.config import Config
    base_url = Config.load().base_url
    return [
        {**_link_view(row, base_url), **results[row["id"]], "currency": currency}
        for row in rows
    ]


def _route_stripe_secret(user, groups, qs, body):
    return 200, set_stripe_secret(user, body.get("secret"))


def _first(qs):
    return {name: values[0] for name, values in (qs or {}).items() if values}


def _route_conversions(user, groups, qs, body):
    return 200, list_conversions(user, _first(qs))


def _route_approve(user, groups, qs, body):
    return 200, {"results": approve(user, body.get("ids"), body.get("confirm_flagged", False))}


def _route_reject(user, groups, qs, body):
    return 200, {"results": reject(user, body.get("ids"))}


def _route_assign(user, groups, qs, body):
    return 200, assign(user, groups["id"], body.get("partner_id"))


def _route_reverse(user, groups, qs, body):
    return 200, reverse(user, groups["id"])


def _route_coupons(user, groups, qs, body):
    return 200, list_coupons(user, _first(qs))


def _route_coupon_create(user, groups, qs, body):
    return 201, create_coupon(user, body)


def _route_coupon_revoke(user, groups, qs, body):
    return 200, revoke_coupon(user, groups["id"])


def _route_settings(user, groups, qs, body):
    return 200, settings_view(user)


def _route_settings_update(user, groups, qs, body):
    return 200, update_settings(user, body)


def _route_secret(user, groups, qs, body):
    return 200, create_webhook_secret(user)


def _route_test_event(user, groups, qs, body):
    return 200, send_test_event(user)


_ROUTES = {
    "affiliate_settings": _route_settings,
    "affiliate_settings_update": _route_settings_update,
    "affiliate_secret": _route_secret,
    "affiliate_test_event": _route_test_event,
    "affiliate_stripe_secret": _route_stripe_secret,
    "affiliate_me": _route_me,
    "affiliate_my_link": _route_my_link,
    "affiliate_my_link_create": _route_my_link_create,
    "affiliate_my_link_revoke": _route_my_link_revoke,
    "affiliate_links": _route_links,
    "affiliate_link_create": _route_link_create,
    "affiliate_link_revoke": _route_link_revoke,
    "affiliate_conversions": _route_conversions,
    "affiliate_approve": _route_approve,
    "affiliate_reject": _route_reject,
    "affiliate_assign": _route_assign,
    "affiliate_reverse": _route_reverse,
    "affiliate_coupons": _route_coupons,
    "affiliate_coupon_create": _route_coupon_create,
    "affiliate_coupon_revoke": _route_coupon_revoke,
}


def handle_route(action, user, groups, qs, body):
    """Run one routed affiliate action; refusals become their status codes."""
    from api.leads import LeadWorkflowConflict
    try:
        return _ROUTES[action](user, groups, qs, body)
    except LeadWorkflowConflict as exc:
        return 409, {"error": str(exc), "code": exc.code}
    except AffiliateError as exc:
        return exc.status, {"error": exc.message, "code": exc.code}
    except PermissionError as exc:
        return 403, {"error": str(exc)}
    except ValueError as exc:
        return 400, {"error": str(exc)}
