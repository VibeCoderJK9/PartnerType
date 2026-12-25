"""Test-only helpers for the affiliate programme: settings, secrets and signed
webhook calls through the real Flask app. Everything writes to the per-test
database from api/tests/conftest.py."""
import json
import secrets
import time

from api import affiliate
from api.db import get_conn

ORDER = {"event": "order.paid", "order_id": "A-1001", "amount": "1000.00", "currency": "PLN"}
BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def set_affiliate_settings(**values):
    values = {"enabled": "1", **values}
    with get_conn() as conn:
        for name, value in values.items():
            conn.execute(
                """INSERT INTO settings (key, value) VALUES (?, ?)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
                (f"affiliate_{name}", str(value)),
            )


def enable(admin):
    """Switch the programme on and return a fresh webhook secret."""
    set_affiliate_settings(shop_url="https://shop.example.com/")
    return affiliate.create_webhook_secret(admin)["secret"]


def client():
    import server
    from api.tests.http_client import make_client
    test_client = make_client(server.create_app())
    test_client.environ_base["HTTP_USER_AGENT"] = BROWSER_UA
    return test_client


def post_webhook(secret, payload, *, timestamp=None, signature=None, raw=None, headers=None,
                 address=None):
    body = raw if raw is not None else json.dumps(payload).encode()
    sent = {"Content-Type": "application/json"}
    if signature is not False:
        sent[affiliate.SIGNATURE_HEADER] = signature or affiliate.sign(
            secret, body, timestamp if timestamp is not None else int(time.time()))
    sent.update(headers or {})
    environ = {"REMOTE_ADDR": address} if address else {}
    return client().post("/api/affiliate/webhook", data=body, headers=sent, environ_base=environ)


def conversions():
    with get_conn() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT * FROM affiliate_conversions ORDER BY id").fetchall()]


def link_for(partner):
    with get_conn() as conn:
        code = "".join(c for c in f"p{partner['id']}xxxxxxxxxx".lower() if c.isalnum())[:10]
        return dict(conn.execute(
            "INSERT INTO affiliate_links (partner_id, code) VALUES (?, ?) RETURNING id, code",
            (partner["id"], code)).fetchone())


def click_for(link, partner, click_id=None, age_seconds=3600, created_at=None):
    """Record one click of `link` and return its click id.

    The click is `age_seconds` old unless `created_at` (an aware datetime)
    says exactly when it happened, so an order paid on it later is not taken
    for one paid within seconds of the click.
    """
    click_id = click_id or f"click-{secrets.token_hex(8)}"
    with get_conn() as conn:
        if created_at is not None:
            conn.execute(
                "INSERT INTO affiliate_clicks (click_id, link_id, partner_id, created_at) "
                "VALUES (?, ?, ?, ?)", (click_id, link["id"], partner["id"], created_at))
        else:
            conn.execute(
                "INSERT INTO affiliate_clicks (click_id, link_id, partner_id, created_at) "
                "VALUES (?, ?, ?, now() - make_interval(secs => ?))",
                (click_id, link["id"], partner["id"], age_seconds))
    return click_id


def set_fraud_settings(**values):
    """Set review signal settings, for example `flag_fast_purchase="0"` or
    `fast_purchase_seconds="1"`."""
    set_affiliate_settings(**values)


def flag_order(conversion_id, *codes):
    """Give an order review reasons directly, for tests where the signal
    itself is not under test."""
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_conversions SET flags = CAST(? AS text[]) WHERE id = ?",
            (list(codes), conversion_id))


def campaign_for(partner, name, landing_path=None):
    with get_conn() as conn:
        code = "".join(
            c for c in f"c{partner['id']}{name}".lower() if c.isascii() and c.isalnum()
        ).ljust(10, "x")[:10]
        return dict(conn.execute(
            """INSERT INTO affiliate_links (partner_id, code, name, landing_path)
               VALUES (?, ?, ?, ?)
            RETURNING id, code, name, landing_path""",
            (partner["id"], code, name, landing_path)).fetchone())


def coupon_for(partner, discount_code="SUMMER10", promotion_id=None):
    with get_conn() as conn:
        return dict(conn.execute(
            """INSERT INTO affiliate_coupons (code, partner_id, stripe_promotion_code_id)
               VALUES (?, ?, ?)
               RETURNING id, code, partner_id, stripe_promotion_code_id""",
            (discount_code, partner["id"], promotion_id)).fetchone())


def login(call_api, user):
    _, body = call_api("POST", "/api/auth/login", body={
        "email": user["email"], "password": user["plain_password"], "role": user["role"]})
    return body["token"]
