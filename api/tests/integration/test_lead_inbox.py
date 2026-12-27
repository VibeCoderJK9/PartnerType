"""From an e-mail in the mailbox to a lead the producer sees."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from api import agent, audit, email_service, gdpr, leads
from api import notifications as notif
from api.db import get_conn, run_maintenance
from api.lead_inbox import reader, service
from api.postgres import no_context, user_context
from api.tests.integration.affiliate_helpers import login
from api.tests.integration.conftest import lead_payload
from api.tests.integration.lead_inbox_helpers import PASSWORD, USER, FakeMailbox, partner_mail

NIP = "5260250995"
BODY = (f"Dzień dobry, nowy klient: Budex Sp. z o.o., NIP {NIP}, www.budex.example\n"
        "Kontakt: Jan Kowalski, jan@budex.example, tel. 501 502 503\n"
        "Chcą 20 licencji, budżet 40 tys. zł. Wdrożenie ERP.")


@pytest.fixture
def box(monkeypatch):
    server = FakeMailbox()
    for name, value in {"HOST": "127.0.0.1", "PORT": str(server.port), "USER": USER,
                        "PASSWORD": PASSWORD, "TLS": "off"}.items():
        monkeypatch.setenv(f"PARTNERTYPE_INBOX_{name}", value)
    monkeypatch.setenv("PARTNERTYPE_AI", "off")
    yield server
    server.close()


@pytest.fixture
def receipts(monkeypatch):
    sent = []
    monkeypatch.setattr(email_service, "send", lambda to, subject, html, text="", **more: sent.append(
        {"to": to, "subject": subject, "html": html, "text": text, **more}) or {"sent": True})
    return sent


@pytest.fixture
def inbox(box, receipts, admin_user):
    """A mailbox that is switched on and has been looked at once."""
    service.switch(admin_user, True)
    assert service.tick(force=True) == {}
    return box


def rows(sql, params=()):
    with get_conn() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def outcomes():
    return sorted(row["outcome"] for row in rows("SELECT outcome FROM lead_inbox_log"))


def one_draft(inbox, partner, body=BODY, **more):
    inbox.add(partner_mail(partner["email"], body, **more))
    service.tick(force=True)
    return rows("SELECT * FROM lead_drafts ORDER BY id DESC LIMIT 1")[0]


# ─── receiving ───────────────────────────────────────────────────────────────

def test_a_partners_mail_becomes_a_draft_and_no_lead(inbox, partner_user, receipts):
    draft = one_draft(inbox, partner_user)
    assert (draft["partner_id"], draft["status"], draft["source"]) == (partner_user["id"], "open", "rules")
    fields = json.loads(draft["fields_json"])
    assert (fields["company"], fields["nip"], fields["quantity"]) == ("Budex Sp. z o.o.", NIP, 20)
    assert draft["body"] == BODY
    assert rows("SELECT id FROM leads") == []


def test_the_partner_gets_a_notification_and_a_receipt(inbox, partner_user, receipts):
    draft = one_draft(inbox, partner_user, body="Klient: Alfa Sp. z o.o., proszę o ofertę")
    call = notif.create_notification.call_args
    assert call.args[0] == partner_user["id"]
    assert call.args[4] == f"new-lead.html?draft={draft['id']}"
    assert call.kwargs["title_key"] == "ntf_lead_draft_title"
    [receipt] = receipts
    assert receipt["to"] == partner_user["email"]
    assert f"/partner/new-lead?draft={draft['id']}" in receipt["text"]
    assert "NIP" in receipt["text"] and "Szkic" in receipt["subject"]
    # Two robots must never talk to each other.
    assert receipt["headers"]["Auto-Submitted"] == "auto-replied"


def test_the_receipt_is_written_in_the_language_of_the_mail(inbox, partner_user, receipts):
    one_draft(inbox, partner_user, body="Hello, new client: Acme Ltd", subject="New client")
    assert "draft" in receipts[0]["subject"].lower()


def test_a_client_name_with_markup_is_escaped_in_the_receipt(inbox, partner_user, receipts):
    one_draft(inbox, partner_user, body="Firma: <img src=x onerror=alert(1)>")
    assert "<img src=x" not in receipts[0]["html"]


def test_a_failing_receipt_does_not_lose_the_draft(inbox, partner_user, monkeypatch):
    monkeypatch.setattr(email_service, "send", lambda *a, **k: 1 / 0)
    assert one_draft(inbox, partner_user)["status"] == "open"


@pytest.mark.parametrize("sender,headers,body,outcome", [
    ("nobody@evil.test", (), BODY, "unknown_sender"),
    ("PARTNER", (("Auto-Submitted", "auto-replied"),), BODY, "automatic"),
    ("PARTNER", (("List-Id", "<x.y>"),), BODY, "automatic"),
    ("PARTNER", (), " ", "empty"),
    (USER, (), BODY, "unknown_sender"),
])
def test_other_mail_leaves_only_an_outcome(inbox, partner_user, receipts, sender, headers, body, outcome):
    sender = partner_user["email"] if sender == "PARTNER" else sender
    inbox.add(partner_mail(sender, body, headers=headers))
    service.tick(force=True)
    assert outcomes() == [outcome]
    assert rows("SELECT id FROM lead_drafts") == []
    assert receipts == []


@pytest.mark.parametrize("change", ["active = 0", "account_status = 'suspended'", "role = 'manager'"])
def test_only_an_active_partner_may_write(inbox, partner_user, change):
    with get_conn() as conn:
        conn.execute(f"UPDATE users SET {change} WHERE id = ?", (partner_user["id"],))
    inbox.add(partner_mail(partner_user["email"], BODY))
    service.tick(force=True)
    assert outcomes() == ["unknown_sender"]


def test_with_a_verifying_server_a_forged_sender_is_refused(inbox, partner_user, monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_AUTHSERV_ID", "mx.producent.test")
    domain = partner_user["email"].split("@")[1]
    inbox.add(partner_mail(partner_user["email"], BODY))
    inbox.add(partner_mail(partner_user["email"], BODY + " 2", headers=[
        ("Authentication-Results", f"mx.producent.test; dmarc=pass header.from={domain}")]))
    service.tick(force=True)
    assert outcomes() == ["draft", "unverified"]


def test_a_flood_from_one_partner_stops_at_the_daily_limit(inbox, partner_user, receipts, monkeypatch):
    monkeypatch.setattr(service, "DRAFTS_PER_DAY", 2)
    for number in range(4):
        inbox.add(partner_mail(partner_user["email"], f"{BODY} {number}"))
    service.tick(force=True)
    assert outcomes() == ["draft", "draft", "limit", "limit"]
    assert len(receipts) == 2


def test_a_message_that_cannot_be_read_does_not_block_the_next(inbox, partner_user, monkeypatch):
    real = service.mail.parse
    monkeypatch.setattr(service.mail, "parse", lambda raw: 1 / 0 if b"boom" in raw else real(raw))
    inbox.add(partner_mail(partner_user["email"], "boom"))
    inbox.add(partner_mail(partner_user["email"], BODY))
    service.tick(force=True)
    assert outcomes() == ["draft", "unreadable"]


def test_the_model_reads_the_mail_when_the_instance_has_one(inbox, partner_user, monkeypatch):
    asked = []
    monkeypatch.setattr(agent, "structured_answer", lambda system, data, schema: asked.append(data) or {
        "client_name": "Jan Kowalski", "company": "Budex", "notes": "Pilne."})
    draft = one_draft(inbox, partner_user)
    assert draft["source"] == "ai"
    assert json.loads(draft["fields_json"])["notes"] == "Pilne."
    assert len(asked) == 1


# ─── every message once ──────────────────────────────────────────────────────

def test_mail_from_before_the_switch_on_is_never_read(box, receipts, admin_user, partner_user):
    box.add(partner_mail(partner_user["email"], BODY))
    service.switch(admin_user, True)
    service.tick(force=True)
    service.tick(force=True)
    assert outcomes() == []
    assert not any("FETCH" in command for command in box.commands)


def test_switched_off_the_mailbox_is_not_even_opened(box, admin_user):
    service.tick(force=True)
    assert box.commands == []


def test_mail_that_came_while_the_inbox_was_off_is_skipped(inbox, admin_user, partner_user):
    service.switch(admin_user, False)
    inbox.add(partner_mail(partner_user["email"], BODY))
    service.switch(admin_user, True)
    service.tick(force=True)
    inbox.add(partner_mail(partner_user["email"], BODY + " nowy"))
    service.tick(force=True)
    assert outcomes() == ["draft"]


def test_a_message_is_taken_once(inbox, partner_user):
    one_draft(inbox, partner_user)
    service.tick(force=True)
    inbox.add(partner_mail(partner_user["email"], BODY, message_id="<same@x>"))
    inbox.add(partner_mail(partner_user["email"], BODY, message_id="<same@x>"))
    service.tick(force=True)
    assert outcomes() == ["draft", "draft"]


def test_a_crash_between_two_messages_loses_none_and_repeats_none(inbox, partner_user, monkeypatch):
    for number in range(3):
        inbox.add(partner_mail(partner_user["email"], f"{BODY} {number}"))
    real, calls = service._store, []

    def crash_on_second(*args):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("database went away")
        return real(*args)
    monkeypatch.setattr(service, "_store", crash_on_second)
    with pytest.raises(RuntimeError):
        service.tick(force=True)
    monkeypatch.setattr(service, "_store", real)
    service.tick(force=True)
    assert outcomes() == ["draft"] * 3
    assert len(rows("SELECT id FROM lead_drafts")) == 3


def test_a_rebuilt_mailbox_is_reread_without_repeating_anything(inbox, partner_user):
    one_draft(inbox, partner_user)
    inbox.validity = 222
    inbox.messages = {7: inbox.messages[1], 9: partner_mail(partner_user["email"], BODY + " nowy")}
    inbox.arrived = {7: inbox.arrived[1], 9: inbox.arrived[1]}
    inbox.next_uid = 10
    service.tick(force=True)
    assert len(rows("SELECT id FROM lead_drafts")) == 2
    assert rows("SELECT uid_validity, last_uid FROM lead_inbox_state") == [{"uid_validity": 222, "last_uid": 9}]


def test_one_look_takes_a_bounded_number_of_messages(inbox, partner_user, monkeypatch):
    monkeypatch.setattr(service, "MESSAGES_PER_LOOK", 2)
    for number in range(3):
        inbox.add(partner_mail(partner_user["email"], f"{BODY} {number}"))
    service.tick(force=True)
    assert len(outcomes()) == 2
    service.tick(force=True)
    assert len(outcomes()) == 3


def test_two_workers_never_read_the_mailbox_together(inbox, partner_user):
    with service._mailbox_lock() as acquired:
        assert acquired
        with ThreadPoolExecutor(1) as pool:
            from api.postgres import system_context

            def other_worker():
                with system_context("test worker"):
                    return service.tick(force=True)
            assert pool.submit(other_worker).result() is None


def test_the_mailbox_is_left_alone_until_the_next_look_is_due(inbox):
    before = len(inbox.commands)
    assert service.tick() is None
    assert len(inbox.commands) == before


def test_the_worker_names_its_own_database_context(inbox, partner_user):
    inbox.add(partner_mail(partner_user["email"], BODY))
    with no_context():
        service.tick(force=True)
    assert outcomes() == ["draft"]


def test_a_mailbox_failure_is_remembered_and_cleared(inbox, admin_user, monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_PASSWORD", "wrong")
    service.tick(force=True)
    assert service.status(admin_user)["error"] == "sign_in"
    monkeypatch.setenv("PARTNERTYPE_INBOX_PASSWORD", PASSWORD)
    service.tick(force=True)
    assert service.status(admin_user)["error"] == ""


# ─── the partner's side ──────────────────────────────────────────────────────

@pytest.fixture
def token(partner_user, call_api):
    return login(call_api, partner_user)


def complete(draft, **more):
    return lead_payload(**{"nip": NIP, "website": "budex.example", "company": "Budex", **more})


def test_the_partner_reads_the_draft_and_what_is_missing(inbox, partner_user, call_api, token):
    draft = one_draft(inbox, partner_user, body=f"Klient Budex Sp. z o.o., NIP {NIP}")
    status, data = call_api("GET", "/api/lead-drafts", token=token)
    assert status == 200
    assert data["inbox"] == {"address": USER}
    [row] = data["drafts"]
    assert row["id"] == draft["id"] and row["company"] == "Budex Sp. z o.o." and "body" not in row
    status, data = call_api("GET", f"/api/lead-drafts/{draft['id']}", token=token)
    assert status == 200
    assert data["draft"]["body"].startswith("Klient Budex")
    assert data["draft"]["fields"]["nip"] == NIP
    assert "client_email" in data["draft"]["missing"]


def test_submitting_makes_one_ordinary_lead_and_forgets_the_mail(inbox, partner_user, call_api, token):
    draft = one_draft(inbox, partner_user)
    status, data = call_api("POST", f"/api/lead-drafts/{draft['id']}/submit", complete(draft), token=token)
    assert status == 201
    [lead] = rows("SELECT id, partner_id, registration_status, company FROM leads")
    assert lead == {"id": data["lead"]["id"], "partner_id": partner_user["id"],
                    "registration_status": "pending", "company": "Budex"}
    [closed] = rows("SELECT status, subject, body, fields_json FROM lead_drafts")
    assert closed == {"status": "submitted", "subject": "", "body": "", "fields_json": "{}"}
    status, data = call_api("POST", f"/api/lead-drafts/{draft['id']}/submit", complete(draft), token=token)
    assert status == 404
    assert len(rows("SELECT id FROM leads")) == 1


def test_an_incomplete_lead_keeps_the_draft_open(inbox, partner_user, call_api, token):
    draft = one_draft(inbox, partner_user)
    status, data = call_api("POST", f"/api/lead-drafts/{draft['id']}/submit",
                            complete(draft, nip=""), token=token)
    assert status == 400 and "NIP" in data["error"]
    assert rows("SELECT status FROM lead_drafts") == [{"status": "open"}]


def test_two_clicks_at_once_make_one_lead(inbox, partner_user, monkeypatch):
    draft = one_draft(inbox, partner_user)
    real, answers = leads.handle_create, []

    def slow(handler, user, body):
        # The second click lands while the first one is being saved.
        with ThreadPoolExecutor(1) as pool:
            def second():
                with user_context(partner_user):
                    return service.submit_draft(partner_user, draft["id"], body)
            answers.append(pool.submit(second).result())
        return real(handler, user, body)
    monkeypatch.setattr(leads, "handle_create", slow)
    with user_context(partner_user):
        status, _ = service.submit_draft(partner_user, draft["id"], complete(draft))
    assert status == 201
    assert answers[0][0] == 409
    assert len(rows("SELECT id FROM leads")) == 1


def test_discarding_forgets_the_mail(inbox, partner_user, call_api, token):
    draft = one_draft(inbox, partner_user)
    assert call_api("DELETE", f"/api/lead-drafts/{draft['id']}", token=token)[0] == 200
    assert rows("SELECT status, body FROM lead_drafts") == [{"status": "discarded", "body": ""}]
    assert call_api("GET", "/api/lead-drafts", token=token)[1]["drafts"] == []
    assert call_api("DELETE", f"/api/lead-drafts/{draft['id']}", token=token)[0] == 404


def test_another_partners_draft_does_not_exist(inbox, partner_user, partner_user_bronze, call_api):
    draft = one_draft(inbox, partner_user)
    other = login(call_api, partner_user_bronze)
    address = f"/api/lead-drafts/{draft['id']}"
    assert call_api("GET", "/api/lead-drafts", token=other)[1]["drafts"] == []
    assert call_api("GET", address, token=other)[0] == 404
    assert call_api("POST", address + "/submit", complete(draft), token=other)[0] == 404
    assert call_api("DELETE", address, token=other)[0] == 404
    assert rows("SELECT status FROM lead_drafts") == [{"status": "open"}]


@pytest.mark.parametrize("number", ["0", "99999999999999999999999999", "9223372036854775808"])
def test_an_impossible_number_is_not_found(call_api, token, number):
    assert call_api("GET", f"/api/lead-drafts/{number}", token=token)[0] == 404


def test_staff_have_no_drafts_and_guests_must_sign_in(call_api, admin_user):
    assert call_api("GET", "/api/lead-drafts", token=login(call_api, admin_user))[0] == 403
    assert call_api("GET", "/api/lead-drafts")[0] == 401


def test_without_a_mailbox_the_partner_hears_nothing_of_it(call_api, token):
    assert call_api("GET", "/api/lead-drafts", token=token) == (200, {"inbox": None, "drafts": []})


def test_a_configured_mailbox_that_is_off_is_not_advertised(box, call_api, token):
    assert call_api("GET", "/api/lead-drafts", token=token)[1]["inbox"] is None


# ─── the administrator's side ────────────────────────────────────────────────

def test_the_administrator_sees_the_state_without_any_mail(inbox, partner_user, admin_user, call_api):
    one_draft(inbox, partner_user)
    inbox.add(partner_mail("nobody@evil.test", BODY))
    service.tick(force=True)
    status, data = call_api("GET", "/api/lead-inbox", token=login(call_api, admin_user))
    assert status == 200
    assert data.pop("checked_at") and data.pop("ok_at")
    assert data == {"configured": True, "enabled": True, "address": USER, "error": "",
                    "verifies_senders": False, "reader": "rules",
                    "outcomes": {"draft": 1, "unknown_sender": 1}}


def test_the_switch_needs_a_mailbox_and_is_audited(call_api, admin_user, monkeypatch):
    token = login(call_api, admin_user)
    assert call_api("GET", "/api/lead-inbox", token=token)[1]["configured"] is False
    status, data = call_api("PATCH", "/api/lead-inbox", {"enabled": True}, token=token)
    assert (status, data["code"]) == (409, "not_configured")
    monkeypatch.setenv("PARTNERTYPE_INBOX_HOST", "imap.producent.test")
    monkeypatch.setenv("PARTNERTYPE_INBOX_USER", USER)
    status, data = call_api("PATCH", "/api/lead-inbox", {"enabled": True}, token=token)
    assert (status, data["enabled"]) == (200, True)
    assert audit.log.call_args.args[1] == "lead_inbox.enabled"
    monkeypatch.delenv("PARTNERTYPE_INBOX_HOST")
    assert call_api("PATCH", "/api/lead-inbox", {"enabled": False}, token=token)[0] == 200
    assert audit.log.call_args.args[1] == "lead_inbox.disabled"


@pytest.mark.parametrize("body", [{}, {"enabled": 1}, {"enabled": "true"}, {"enabled": True, "x": 1}])
def test_the_switch_takes_only_a_plain_yes_or_no(box, call_api, admin_user, body):
    assert call_api("PATCH", "/api/lead-inbox", body, token=login(call_api, admin_user))[0] == 400


def test_the_connection_test_reports_the_reason(box, call_api, admin_user, monkeypatch):
    token = login(call_api, admin_user)
    assert call_api("POST", "/api/lead-inbox/test", {}, token=token) == (200, {"ok": True, "error": ""})
    monkeypatch.setenv("PARTNERTYPE_INBOX_PASSWORD", "wrong")
    assert call_api("POST", "/api/lead-inbox/test", {}, token=token) == (200, {"ok": False, "error": "sign_in"})
    monkeypatch.setenv("PARTNERTYPE_INBOX_PORT", "0")
    assert call_api("GET", "/api/lead-inbox", token=token)[1]["error"] == "configuration"


@pytest.mark.parametrize("who", ["manager_user", "partner_user"])
def test_only_the_administrator_manages_the_inbox(call_api, who, request):
    token = login(call_api, request.getfixturevalue(who))
    assert call_api("GET", "/api/lead-inbox", token=token)[0] == 403
    assert call_api("PATCH", "/api/lead-inbox", {"enabled": True}, token=token)[0] == 403
    assert call_api("POST", "/api/lead-inbox/test", {}, token=token)[0] == 403


# ─── privacy ─────────────────────────────────────────────────────────────────

def test_old_drafts_and_log_rows_are_swept(inbox, partner_user):
    one_draft(inbox, partner_user)
    one_draft(inbox, partner_user, body=BODY + " świeży")
    with get_conn() as conn:
        first = rows("SELECT min(id) AS id FROM lead_drafts")[0]["id"]
        conn.execute("UPDATE lead_drafts SET received_at = now() - INTERVAL '15 days' WHERE id = ?", (first,))
        conn.execute("INSERT INTO lead_inbox_log (message_key, outcome, created_at) "
                     "VALUES ('old', 'automatic', now() - INTERVAL '61 days')")
    removed = run_maintenance()
    assert (removed["old_lead_drafts"], removed["old_lead_inbox_log"]) == (1, 1)
    assert len(rows("SELECT id FROM lead_drafts")) == 1


def test_an_export_shows_the_partners_drafts_and_the_clients(inbox, partner_user, admin_user):
    one_draft(inbox, partner_user)
    for person in (partner_user["email"], "jan@budex.example"):
        document = gdpr.export_person(person, admin_user)
        assert [row["subject"] for row in document["lead_drafts"]] == ["Nowy klient"]
    assert gdpr.export_person("stranger@example.test", admin_user)["lead_drafts"] == []


def test_erasing_the_client_or_the_partner_removes_the_draft(inbox, partner_user, admin_user):
    one_draft(inbox, partner_user)
    assert gdpr.erasure_preview("jan@budex.example")["drafts_to_delete"] == 1
    assert gdpr.erasure_preview("stranger@example.test")["drafts_to_delete"] == 0
    removed = gdpr.erase_person("jan@budex.example", admin_user, confirm=True)
    assert removed["drafts_deleted"] == 1
    one_draft(inbox, partner_user, body=BODY + " drugi")
    gdpr.erase_person(partner_user["email"], admin_user, confirm=True)
    assert rows("SELECT id FROM lead_drafts") == []


def test_nothing_from_the_mail_reaches_the_server_log(inbox, partner_user, caplog):
    caplog.set_level("DEBUG")
    one_draft(inbox, partner_user)
    assert "Budex" not in caplog.text and partner_user["email"] not in caplog.text


def test_the_administrators_data_requests_reach_the_drafts(inbox, partner_user, admin_user, call_api):
    """Through the API the request runs as the administrator, who cannot read a draft himself."""
    one_draft(inbox, partner_user)
    token = login(call_api, admin_user)
    person = {"email": "jan@budex.example"}
    status, document = call_api("POST", "/api/data-requests/export", person, token=token)
    assert status == 200 and len(document["lead_drafts"]) == 1
    status, preview = call_api("POST", "/api/data-requests/erasure-preview", person, token=token)
    assert status == 200 and preview["drafts_to_delete"] == 1
    status, removed = call_api("POST", "/api/data-requests/erase", {**person, "confirm": True}, token=token)
    assert status == 200 and removed["drafts_deleted"] == 1


def test_the_answers_have_the_shape_the_screens_are_tested_with(inbox, partner_user, admin_user, call_api, token):
    """The front end's tests read the same file, so neither side can drift alone."""
    contract = json.loads((Path(__file__).parents[1] / "contracts" / "lead_inbox.json").read_text())
    draft = one_draft(inbox, partner_user)
    listed = call_api("GET", "/api/lead-drafts", token=token)[1]
    shown = call_api("GET", f"/api/lead-drafts/{draft['id']}", token=token)[1]
    state = call_api("GET", "/api/lead-inbox", token=login(call_api, admin_user))[1]
    assert set(listed) == set(contract["list"])
    assert set(listed["drafts"][0]) == set(contract["list"]["drafts"][0])
    assert set(shown["draft"]) == set(contract["draft"]["draft"])
    assert set(contract["draft"]["draft"]["fields"]) <= set(reader.FIELDS)
    assert set(state) == set(contract["status"])


def test_a_mail_the_database_refuses_does_not_block_the_inbox(inbox, partner_user, monkeypatch):
    monkeypatch.setattr(agent, "structured_answer",
                        lambda system, data, schema: {"notes": "half a character \ud800"} if "boom" in data else None)
    inbox.add(partner_mail(partner_user["email"], BODY + " boom"))
    inbox.add(partner_mail(partner_user["email"], BODY))
    service.tick(force=True)
    assert outcomes() == ["draft", "unreadable"]


def test_switching_off_stops_a_look_that_is_under_way(inbox, partner_user, admin_user, monkeypatch):
    for number in range(3):
        inbox.add(partner_mail(partner_user["email"], f"{BODY} {number}"))
    real = service._announce

    def switch_off(*args):
        service.switch(admin_user, False)
        return real(*args)
    monkeypatch.setattr(service, "_announce", switch_off)
    service.tick(force=True)
    assert outcomes() == ["draft"]


def test_the_partner_and_the_administrator_reach_it_over_http(inbox, partner_user, admin_user, call_api, token):
    """Through the web server itself, which has a dispatcher of its own."""
    import server
    from api.tests.http_client import make_client

    draft = one_draft(inbox, partner_user)
    origin = {"Origin": "http://localhost:8000"}

    def signed_in(session):
        client = make_client(server.create_app())
        client.set_cookie("ph_test_test_session", session)
        return client
    partner, admin = signed_in(token), signed_in(login(call_api, admin_user))
    assert partner.get("/api/lead-drafts").get_json()["drafts"][0]["id"] == draft["id"]
    assert partner.get(f"/api/lead-drafts/{draft['id']}").get_json()["draft"]["subject"] == "Nowy klient"
    sent = partner.post(f"/api/lead-drafts/{draft['id']}/submit", json=complete(draft), headers=origin)
    assert sent.status_code == 201
    assert admin.get("/api/lead-inbox").get_json()["outcomes"] == {"draft": 1}
    assert admin.post("/api/lead-inbox/test", json={}, headers=origin).get_json()["ok"] is True
    switched = admin.patch("/api/lead-inbox", json={"enabled": False}, headers=origin)
    assert switched.get_json()["enabled"] is False
    assert partner.get("/api/lead-inbox").status_code == 403
