"""What a person reads in a mail, a notification and the journal: words, never stored codes."""
import html
import re

import pytest

from api import audit, email_service, i18n, lead_stages, leads, partner_bonuses, bonus_defs
from api.i18n import use_language

# Taken before the autouse fixture mutes them.
CREATED = email_service.send_lead_created
CHANGED = email_service.send_lead_status_changed
REAL_LOG = audit.log


@pytest.fixture
def outbox(monkeypatch):
    sent = []
    monkeypatch.setattr(email_service, "send", lambda *args, **more: sent.append(args) or {"sent": True})
    monkeypatch.setattr(email_service, "run_in_background", lambda task, *args: task(*args))
    return sent


def _text(mail):
    """Subject, visible words of the page and the plain text, as one line."""
    _to, subject, page, plain = mail
    words = html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<(head|style).*?</\1>", " ", page, flags=re.S)))
    return re.sub(r"\s+", " ", f"{subject} | {words} | {plain}")


@pytest.mark.parametrize("status, polish, english", [
    ("accepted", "Zaakceptowany", "Accepted"),
    ("rejected", "Odrzucony", "Rejected"),
    ("needs_info", "Prośba o dodatkowe informacje", "More information requested"),
    ("won", "Wygrany", "Won"),
    ("lost", "Przegrany", "Lost"),
])
def test_a_status_is_named_in_the_mail(outbox, status, polish, english):
    for lang, word in (("pl", polish), ("en", english)):
        with use_language(lang):
            CHANGED("p@example.test", "Jan", "LD-1", "Klient", status)
        said = _text(outbox.pop())
        assert said.count(word) >= 3, said
        assert status == word.lower() or f" {status}" not in said


def test_a_sales_stage_is_named_the_way_the_board_names_it(outbox, admin_user):
    stage = lead_stages.create_stage({"name": "Audyt", "name_en": "Site visit"}, admin_user)
    for lang, word in (("pl", "Audyt"), ("en", "Site visit")):
        with use_language(lang):
            CHANGED("p@example.test", "Jan", "LD-1", "Klient", stage["key"])
        said = _text(outbox.pop())
        assert word in said and stage["key"] not in said


def test_the_commission_is_written_the_way_the_reader_writes_money(outbox):
    for lang, amount in (("pl", "3937,50 PLN"), ("en", "3,937.50 PLN")):
        with use_language(lang):
            CHANGED("p@example.test", "Jan", "LD-1", "Klient", "won", 3937.5)
        assert amount in _text(outbox.pop())
    with use_language("pl"):
        assert i18n.format_amount(1234567.5) == "1\u00a0234\u00a0567,50"


def test_a_company_with_an_ampersand_reads_the_same_everywhere(outbox):
    for assigned in (False, True):
        CREATED("p@example.test", "Jan", "LD-1", "A&B", assigned=assigned)
        _to, subject, page, plain = outbox.pop()
        assert "&amp;" not in subject + plain
        assert "A&B" in plain and "A&amp;B" in page and "&amp;amp;" not in page


def test_the_polish_mail_has_no_english_label(outbox):
    with use_language("pl"):
        CREATED("p@example.test", "Jan", "LD-1", "Klient")
    said = _text(outbox.pop())
    assert "Lead ID" not in said and "czeka na decyzję" in said


def test_an_assigned_lead_is_reported_as_accepted(outbox):
    with use_language("en"):
        CREATED("p@example.test", "Jan", "LD-1", "Klient", assigned=True)
    said = _text(outbox.pop())
    assert "New lead from the vendor" in said and "Accepted" in said and "Pending" not in said


@pytest.mark.parametrize("role, polish", [
    ("admin", "Administrator"), ("manager", "Moderator"), ("observer", "Przeglądający"),
])
def test_a_team_invitation_names_the_role_that_was_given(outbox, role, polish):
    with use_language("pl"):
        email_service.send_team_invitation("a@example.test", "Ola", "Jan", "https://x.test/i", role)
    _to, _subject, page, plain = outbox.pop()
    assert polish in page and polish in plain


def test_the_journal_names_the_bonus(admin_user, partner_user, monkeypatch):
    monkeypatch.setattr(audit, "log", REAL_LOG)
    bonus = bonus_defs.create_bonus({"name": "Webinar", "type": "percent", "default_value": 2}, admin_user)
    partner_bonuses.bulk_assign([partner_user["id"]], bonus["id"], None, admin_user)
    partner_bonuses.bulk_remove([partner_user["id"]], bonus["id"], admin_user)
    rows = [row for row in audit.get_logs()[1] if row["action"].startswith("bonus.") and row["entity"] == "partner"]
    assert len(rows) == 4
    assert all("Webinar" in row["detail"] and "bonus_def_id" not in row["detail"] for row in rows)
    assert {row["detail_params"].get("bonus") for row in rows if ".bulk_" in row["action"]} == {"Webinar"}


def test_notices_keep_the_cents(partner_user, monkeypatch):
    told = []
    monkeypatch.setattr(leads.notif, "notify_all_admins", lambda *args, **more: told.append(more))
    leads.create_lead(partner_user, {"client_name": "Anna", "client_email": "a@example.test",
                                     "company": "Acme", "value": 2000.5})
    assert told[0]["params"]["value"] == "2,000.50"


def test_a_stored_sentence_writes_money_in_its_own_language(partner_user, monkeypatch):
    told = []
    monkeypatch.setattr(leads.notif, "notify_all_admins", lambda *args, **more: told.append(args))
    with use_language("pl"):
        leads.create_lead(partner_user, {"client_name": "Anna", "client_email": "a@example.test",
                                         "company": "Acme", "value": 12000})
    assert "12\u00a0000,00 PLN" in told[0][2]


@pytest.mark.parametrize("company, ending", [
    ("Alfa sp. z o.o.", "w imieniu Alfa sp. z o.o."), ("Alfa", "w imieniu Alfa."),
])
def test_the_footer_ends_with_one_full_stop(monkeypatch, company, ending):
    monkeypatch.setattr(email_service, "get", lambda key: company if key == "company_name" else "")
    with use_language("pl"):
        words = html.unescape(re.sub(r"<[^>]+>", " ", email_service._base_html("Tytuł", "Treść")))
    assert re.search(re.escape(ending) + r"\s*$", words), words[-200:]
