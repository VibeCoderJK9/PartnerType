"""The audit, affiliate, webhook, integration and knowledge screens' tests run
on contracts/operations_screens.json. These tests keep that file honest: each
address answers through the real router with the same fields and kinds of
values, and every request body the screens send is accepted."""
import json
from pathlib import Path

import pytest

from api import audit, webhook_http, webhooks
from api.gateway import calllog
from api.postgres import system_context
from api.db import get_conn
from api.tests.integration import affiliate_helpers as ah
from api.tests.integration import gateway_helpers as gh
from api.tests.integration import webhook_helpers as wh

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "operations_screens.json").read_text("utf-8")
)
WRITES = CONTRACT["writes"]
# Their fields depend on the recorded data, not on the screen's needs.
FREE = {"labels", "detail_params", "account"}
# The suite silences the log for every test; the audit screen needs it.
WRITE_AUDIT = audit.log


def fits(kept, live, path=""):
    """Compare two JSON values: the same fields and the same kinds of values."""
    if kept is None or live is None:
        return
    number = (int, float)
    if isinstance(kept, number) and not isinstance(kept, bool):
        assert isinstance(live, number) and not isinstance(live, bool), path
        return
    assert type(kept) is type(live), path
    if isinstance(kept, dict):
        if path.rsplit(".", 1)[-1] in FREE:
            return
        assert set(kept) == set(live), path
        for name in kept:
            fits(kept[name], live[name], f"{path}.{name}")
    elif isinstance(kept, list) and kept:
        assert live, f"{path} is empty"
        fits(kept[0], live[0], f"{path}[]")


@pytest.fixture
def ask(call_api):
    """Ask the router as a user; the answer must have the expected status."""
    tokens = {}

    def _ask(user, method, path, body=None, status=200):
        if user["id"] not in tokens:
            tokens[user["id"]] = gh.session_token(call_api, user)
        got, answer = call_api(method, path, token=tokens[user["id"]], body=body)
        assert got == status, (method, path, answer)
        return json.loads(json.dumps(answer))
    return _ask


def audit_and_people(ask, admin, partner):
    lead = gh.make_lead(partner, client_email=WRITES["person"]["email"])
    ask(admin, "POST", f"/api/leads/{lead['id']}/registration", {
        "action": "accept", "expected_revision": 0, "operation_id": "contract-accept"})
    seen = {"audit": ask(admin, "GET", "/api/audit?limit=50&offset=0")}
    ask(admin, "GET", "/api/audit?limit=50&offset=0&scope=all&user=Test&from=2026-01-01&to=2099-01-01")
    seen["person_export"] = ask(admin, "POST", "/api/data-requests/export", WRITES["person"])
    seen["erasure_preview"] = ask(admin, "POST", "/api/data-requests/erasure-preview", WRITES["person"])
    seen["erased"] = ask(admin, "POST", "/api/data-requests/erase", WRITES["erase"])
    return seen


def affiliate_screens(ask, admin, partner):
    seen = {"affiliate_settings": ask(admin, "PATCH", "/api/affiliate/settings", WRITES["affiliate_settings"])}
    seen["affiliate_secret"] = ask(admin, "POST", "/api/affiliate/secret", {})
    seen["affiliate_test_event"] = ask(admin, "POST", "/api/affiliate/test-event", {})
    ask(admin, "PUT", "/api/affiliate/stripe-secret", WRITES["stripe_secret"])
    seen["coupon"] = ask(admin, "POST", "/api/affiliate/coupons",
                         {**WRITES["coupon"], "partner_id": partner["id"]}, 201)
    seen["coupons"] = ask(admin, "GET", "/api/affiliate/coupons?page=1")
    ask(partner, "POST", "/api/affiliate/me/link", {})
    ask(partner, "POST", "/api/affiliate/me/links", WRITES["partner_link"], 201)
    seen["admin_link"] = ask(admin, "POST", "/api/affiliate/links",
                             {**WRITES["admin_link"], "partner_id": partner["id"]}, 201)
    link = seen["admin_link"].get("link", seen["admin_link"])
    secret = seen["affiliate_secret"]["secret"]
    click = ah.click_for(link, partner)
    for order in ("A-1", "A-2", "A-3"):
        sent = {**ah.ORDER, "order_id": order}
        if order != "A-3":
            sent["ref"] = click
        assert ah.post_webhook(secret, sent).status_code == 200
    by_order = {row["order_id"]: row["id"] for row in ah.conversions()}
    ah.flag_order(by_order["A-1"], "self_referral")
    seen["conversions"] = ask(admin, "GET", "/api/affiliate/conversions?page=1")
    ask(admin, "GET", "/api/affiliate/conversions?page=1&review=1")
    ask(admin, "GET", "/api/affiliate/conversions?page=1&status=pending")
    seen["links"] = ask(admin, "GET", f"/api/affiliate/links?page=1&partner_id={partner['id']}&status=live")
    seen["affiliate_me"] = ask(partner, "GET", "/api/affiliate/me")
    seen["decided"] = ask(admin, "POST", "/api/affiliate/conversions/approve", {"ids": [by_order["A-1"], by_order["A-2"]]})
    ask(admin, "POST", "/api/affiliate/conversions/approve", {"ids": [by_order["A-1"]], "confirm_flagged": True})
    seen["assigned"] = ask(admin, "POST", f"/api/affiliate/conversions/{by_order['A-3']}/assign", {"partner_id": partner["id"]})
    ask(admin, "POST", "/api/affiliate/conversions/reject", {"ids": [by_order["A-3"]]})
    refund = {"event": "order.refunded", "order_id": "A-2", "amount": "1000.00"}
    assert ah.post_webhook(secret, refund).status_code == 200
    seen["reversed"] = ask(admin, "POST", f"/api/affiliate/conversions/{by_order['A-2']}/reverse", {})
    ask(admin, "POST", f"/api/affiliate/links/{link['id']}/revoke", {})
    ask(admin, "POST", f"/api/affiliate/coupons/{seen['coupons']['items'][0]['id']}/revoke", {})
    return seen


def webhook_screen(ask, admin, partner):
    seen = {"webhook_created": ask(admin, "POST", "/api/webhooks", WRITES["webhook"], 201)}
    endpoint = seen["webhook_created"]["endpoint"]["id"]
    # A new address waits switched off.
    ask(admin, "PATCH", f"/api/webhooks/{endpoint}", WRITES["webhook_on"])
    gh.make_lead(partner)
    webhooks.tick()
    seen["webhooks"] = ask(admin, "GET", "/api/webhooks")
    seen["deliveries"] = ask(admin, "GET", f"/api/webhooks/{endpoint}/deliveries?limit=50")
    first = seen["deliveries"]["deliveries"][0]
    with system_context("test: a failed delivery"), get_conn() as conn:
        conn.execute("UPDATE webhook_deliveries SET status = 'failed' WHERE id = ?", (first["id"],))
    seen["resent"] = ask(admin, "POST", f"/api/webhooks/deliveries/{first['id']}/resend", {})
    seen["webhook_secret"] = ask(admin, "POST", f"/api/webhooks/{endpoint}/secret", {})
    ask(admin, "PATCH", f"/api/webhooks/{endpoint}", WRITES["webhook"])
    seen["webhook_changed"] = ask(admin, "PATCH", f"/api/webhooks/{endpoint}", WRITES["webhook_off"])
    seen["webhook_test"] = ask(admin, "POST", f"/api/webhooks/{endpoint}/test", {})
    ask(admin, "DELETE", f"/api/webhooks/{endpoint}")
    return seen


def integration_screens(ask, admin, partner, call_api):
    settings = "/api/integrations/settings"
    ask(admin, "PATCH", settings, WRITES["integrations_on"])
    ask(admin, "PATCH", settings, WRITES["integrations_partners"])
    ask(admin, "PATCH", settings, WRITES["integrations_fields"])
    ask(admin, "PATCH", settings, WRITES["integrations_limits"])
    seen = {"integrations": ask(admin, "GET", settings)}
    seen["api_key"] = ask(partner, "POST", "/api/integrations/keys", WRITES["api_key"], 201)
    client = gh.client()
    registered = gh.register_client(client)
    _, challenge = gh.pkce_pair()
    request_id = gh.request_id_from(gh.authorize(client, registered["client_id"], gh.CLAUDE_CALLBACK, challenge))
    seen["consent_request"] = ask(partner, "GET", f"/api/oauth/requests/{request_id}")
    seen["consent_answer"] = ask(partner, "POST", f"/api/oauth/requests/{request_id}/decision", WRITES["consent"])
    gone = ask(partner, "GET", f"/api/oauth/requests/{request_id}", status=404)
    assert gone["code"] == "request_expired"
    key = seen["api_key"]
    assert client.get("/api/v1/leads", headers=gh.bearer(key["key"])).status_code == 200
    seen["integrations_me"] = ask(partner, "GET", "/api/integrations/me")
    seen["integration_connections"] = ask(admin, "GET", "/api/integrations/admin/connections")
    seen["integration_log"] = ask(admin, "GET", "/api/integrations/admin/log?limit=50")
    assert calllog.usage_summary()
    seen["integration_usage"] = ask(admin, "GET", "/api/integrations/admin/usage?days=30")
    ask(partner, "DELETE", f"/api/integrations/keys/{key['id']}")
    grant = seen["integrations_me"]["connections"][0]["id"]
    ask(admin, "DELETE", f"/api/integrations/connections/{grant}")
    ask(admin, "PATCH", settings, WRITES["integrations_off"])
    refused = ask(partner, "GET", "/api/integrations/me")
    assert refused["can_connect"] is False and refused["refusal_code"] == "integrations_disabled"
    return seen


def knowledge_screens(ask, admin, partner):
    seen = {"knowledge_added": ask(admin, "POST", "/api/knowledge", WRITES["knowledge_new"], 201)}
    seen["knowledge"] = ask(admin, "GET", "/api/knowledge")
    seen["knowledge_partner"] = ask(partner, "GET", "/api/knowledge")
    document = seen["knowledge"]["documents"][0]["id"]
    ask(admin, "PATCH", f"/api/knowledge/{document}", WRITES["knowledge_edit"])
    ask(admin, "DELETE", f"/api/knowledge/{document}")
    return seen


def _check(seen):
    for name, live in seen.items():
        fits(CONTRACT[name], live, name)


def test_audit_and_personal_data(ask, admin_user, partner_user, monkeypatch):
    monkeypatch.setattr(audit, "log", WRITE_AUDIT)
    _check(audit_and_people(ask, admin_user, partner_user))


def test_affiliate(ask, admin_user, partner_user):
    _check(affiliate_screens(ask, admin_user, partner_user))


def test_webhooks(ask, admin_user, partner_user, monkeypatch):
    # A receiver that answers 500, without touching the network.
    monkeypatch.setattr(webhook_http, "send", wh.recording_sender(500)[0])
    _check(webhook_screen(ask, admin_user, partner_user))


def test_integrations(ask, admin_user, partner_user, call_api):
    _check(integration_screens(ask, admin_user, partner_user, call_api))


def test_knowledge(ask, admin_user, partner_user):
    _check(knowledge_screens(ask, admin_user, partner_user))
