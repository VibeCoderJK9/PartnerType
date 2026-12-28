"""Who hears about what: comments, payouts, an activated account, a win to confirm,
and the reason behind the vendor's decision."""
import html
import re

import pytest

from api import comments, email_service, leads, notifications, payouts, users
from api.db import get_conn
from api.tests.lead_steps import close_as_partner, decide, stage

# Taken before the autouse fixture mutes them.
REAL_CREATE = notifications.create_notification
REAL_NOTIFY_ADMINS = notifications.notify_all_admins
REAL_CHANGED = email_service.send_lead_status_changed


@pytest.fixture(autouse=True)
def real_notifications(monkeypatch, mute_side_effects):
    monkeypatch.setattr(notifications, "create_notification", REAL_CREATE)
    monkeypatch.setattr(notifications, "notify_all_admins", REAL_NOTIFY_ADMINS)


@pytest.fixture
def outbox(monkeypatch, mute_side_effects):
    sent = []
    monkeypatch.setattr(email_service, "send", lambda *args, **more: sent.append(args) or {"sent": True})
    monkeypatch.setattr(email_service, "send_lead_status_changed", REAL_CHANGED)
    return sent


def _told(user, title_key):
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM notifications WHERE user_id = ? AND title_key = ?", (user["id"], title_key)
        ).fetchall()
        return [notifications._decoded_notification(row) for row in rows]
    finally:
        conn.close()


def _count():
    conn = get_conn()
    try:
        return conn.execute("SELECT COUNT(*) AS n FROM notifications").fetchone()["n"]
    finally:
        conn.close()


def _words(mail):
    page = re.sub(r"<(head|style).*?</\1>", " ", mail[2], flags=re.S)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page)))


@pytest.fixture
def confirmed_win(sample_lead, admin_user):
    decide(sample_lead["id"], admin_user, "accept")
    leads.update_lead(sample_lead["id"], admin_user, {"status": stage("win")})
    payouts.confirm_wins([sample_lead["id"]], admin_user)
    return leads.get_lead(sample_lead["id"], admin_user)


class TestComments:
    def test_the_partner_hears_about_the_vendors_answer(self, sample_lead, admin_user, partner_user):
        comments.create_comment(sample_lead["id"], admin_user, "Wyślijcie proszę skan umowy.")

        [note] = _told(partner_user, "ntf_comment_title")
        assert note["link"] == f"leads.html?lead={sample_lead['id']}"
        assert note["params"] == {
            "client": "Test Client", "author": "Test Admin", "text": "Wyślijcie proszę skan umowy."}

    def test_the_vendor_hears_about_the_partners_comment(
        self, call_api, sample_lead, admin_user, partner_user
    ):
        # Through the router: a partner's request cannot read the vendor's accounts.
        _, login = call_api("POST", "/api/auth/login", body={
            "email": partner_user["email"], "password": partner_user["plain_password"]})
        status, _ = call_api("POST", f"/api/leads/{sample_lead['id']}/comments",
                             body={"body": "Klient pyta o termin."}, token=login["token"])

        assert status == 201
        [note] = _told(admin_user, "ntf_comment_title")
        assert note["params"]["text"] == "Klient pyta o termin."
        assert _told(partner_user, "ntf_comment_title") == []

    def test_an_internal_note_reaches_nobody(self, sample_lead, admin_user):
        before = _count()
        comments.create_comment(sample_lead["id"], admin_user, "Uwaga na rabaty.", is_internal=True)
        assert _count() == before

    def test_a_long_comment_is_shortened(self, sample_lead, admin_user, partner_user):
        comments.create_comment(sample_lead["id"], admin_user, "a" * 1500)
        [note] = _told(partner_user, "ntf_comment_title")
        assert len(note["params"]["text"]) == 200 and note["params"]["text"].endswith("…")

    def test_a_failing_notification_keeps_the_comment(self, sample_lead, admin_user, monkeypatch):
        def broken(*_args, **_kwargs):
            raise RuntimeError("notifications down")
        monkeypatch.setattr(notifications, "create_notification", broken)

        assert comments.create_comment(sample_lead["id"], admin_user, "Dzień dobry")["body"] == "Dzień dobry"


class TestMoney:
    def test_the_partner_hears_about_a_payout_and_about_its_reversal(
        self, confirmed_win, admin_user, partner_user
    ):
        paid = payouts.record_payout({
            "partner_id": partner_user["id"], "period_type": "month",
            "period_key": confirmed_win["won_at"][:7]}, admin_user)

        [note] = _told(partner_user, "ntf_payout_title")
        assert note["link"] == "earnings.html"
        assert note["params"]["amount"] == "700.00"

        payouts.reverse_payout(paid["id"], {}, admin_user)
        [note] = _told(partner_user, "ntf_payout_reversed_title")
        assert note["params"]["amount"] == "700.00"

    def test_the_vendor_hears_about_a_win_to_confirm(self, sample_lead, admin_user, partner_user):
        decide(sample_lead["id"], admin_user, "accept")
        close_as_partner(sample_lead["id"], partner_user, "win")

        [note] = _told(admin_user, "ntf_win_to_confirm_title")
        assert note["link"] == "commissions.html"
        assert note["params"]["client"] == "Test Client"


class TestAccount:
    def _set(self, partner, admin, status):
        users.update_user(partner["id"], {"account_status": status}, admin)

    def test_an_activated_partner_gets_a_mail_with_the_sign_in_address(
        self, partner_user, admin_user, outbox
    ):
        self._set(partner_user, admin_user, "pending")
        self._set(partner_user, admin_user, "active")

        [mail] = outbox
        assert mail[0] == partner_user["email"]
        assert "http://localhost:8000/index.html" in mail[2] and "http://localhost:8000/index.html" in mail[3]
        assert "aktywne" in _words(mail)

    def test_other_changes_of_an_active_account_send_nothing(self, partner_user, admin_user, outbox):
        users.update_user(partner_user["id"], {"company": "Nowa nazwa"}, admin_user)
        self._set(partner_user, admin_user, "suspended")
        assert outbox == []


class TestDecisionReason:
    def test_the_rejection_mail_says_why_for_whom_and_where(self, sample_lead, admin_user, outbox):
        decide(
            sample_lead["id"], admin_user, "reject", "Pracujemy już z <tą> firmą.")

        [mail] = outbox
        said = _words(mail)
        assert "Pracujemy już z <tą> firmą." in said and "<tą>" not in mail[2]
        assert "Test Co" in said and "Test Client" in said
        assert f"http://localhost:8000/partner/leads?lead={sample_lead['id']}" in mail[2]
        assert "Pracujemy już z <tą> firmą." in mail[3]

    def test_the_question_is_in_the_mail(self, sample_lead, admin_user, outbox):
        decide(
            sample_lead["id"], admin_user, "request_info", "Ilu będzie użytkowników?")
        assert "Ilu będzie użytkowników?" in _words(outbox[0])

    def test_an_edit_that_rejects_says_why_as_well(self, sample_lead, admin_user, partner_user, outbox):
        leads.update_lead(sample_lead["id"], admin_user, {
            "registration_status": "rejected", "registration_message": "Klient spoza regionu."})
        assert "Klient spoza regionu." in _words(outbox[0])
        [note] = _told(partner_user, "ntf_lead_rejected_title")
        assert note["params"]["reason"] == "Klient spoza regionu."

    @pytest.mark.parametrize("action, title_key", [
        ("reject", "ntf_bulk_rejected_title"), ("request_info", "ntf_bulk_needs_info_title")])
    def test_the_notification_carries_the_vendors_words(
        self, sample_lead, admin_user, partner_user, action, title_key
    ):
        decide(sample_lead["id"], admin_user, action, "Proszę o NIP klienta.")
        [note] = _told(partner_user, title_key)
        assert note["params"]["reason"] == "Proszę o NIP klienta."
        assert "Proszę o NIP klienta." in note["body"]
