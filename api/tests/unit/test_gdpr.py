"""Answering a person's request about their own data.

The hard part is not deleting rows; it is deleting exactly the rows that can
afford to go, and being able to say truthfully what survived and why.
"""
import json

import pytest

from api import affiliate, gdpr
from api.db import get_conn


def _lead(lead_id, email, *, commission=None, partner_id=None, status=None):
    conn = get_conn()
    try:
        conn.execute(
            """INSERT INTO leads (id, client_name, client_email, client_phone,
                                  company, nip, website, notes, value, commission,
                                  partner_id, status, registration_status)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'accepted')""",
            (lead_id, "Jan Klient", email, "+48 500 600 700", "Firma Klienta",
             "5260250274", "https://klient.example", "Notatka handlowca",
             5000.0, commission, partner_id, status),
        )
        conn.execute(
            """INSERT INTO lead_workflow_events (lead_id, actor_id, event_type,
                                                 payload_json, created_at)
               VALUES (?,?,?,?,?)""",
            (lead_id, partner_id, "lead.created",
             json.dumps({"client_email": email, "client_phone": "+48 500 600 700"}),
             "2026-01-01T00:00:00"),
        )
        conn.commit()
    finally:
        conn.close()


class TestExport:
    def test_it_gathers_the_person_from_every_table_that_mentions_them(self, partner_user):
        _lead("LD-801", "klient@example.test", partner_id=partner_user["id"])

        document = gdpr.export_person("klient@example.test")

        assert document["subject"] == "klient@example.test"
        assert [row["id"] for row in document["leads"]] == ["LD-801"]
        assert document["lead_history"], "historia zmian niesie migawki danych klienta"

    def test_a_partner_asking_about_their_own_account_gets_it_too(self, partner_user):
        document = gdpr.export_person(partner_user["email"])

        assert document["account"]["email"].lower() == partner_user["email"].lower()

    def test_an_address_nobody_knows_yields_an_empty_but_honest_document(self):
        document = gdpr.export_person("nieznany@example.test")

        assert document["account"] is None
        assert document["leads"] == []


def _audit_row(action, detail, entity="lead", entity_id="7"):
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO audit_log (user_id, user_name, user_role, action, entity, "
            "entity_id, detail, ip, created_at) VALUES (NULL, 'System', '', ?, ?, ?, ?, "
            "'1.2.3.4', '2026-01-01T00:00:00')", (action, entity, entity_id, detail))
        conn.commit()
    finally:
        conn.close()


def _details(document, action):
    return [e["detail"] for e in document["audit_entries"] if e["action"] == action]


def _approval(partner, detail, lead_id="LD-7"):
    """An approval entry on a lead the partner owns, as approving writes it."""
    _lead(lead_id, "klient@example.test", commission=12.5, status="won",
          partner_id=partner["id"])
    _audit_row("affiliate.approve", detail, "lead", lead_id)


class TestWithheldReviewReasons:
    def test_every_export_carries_the_notice_in_both_languages_after_the_subject(self):
        document = gdpr.export_person("nieznany@example.test")

        assert document["notice"] == {"pl": gdpr.NOTICE_PL, "en": gdpr.NOTICE_EN}
        assert list(document)[:3] == ["generated_at", "subject", "notice"]

    def test_the_english_text_names_what_is_withheld_why_and_where_to_turn(self):
        for part in ("Article 15(4)", "controller", "supervisory authority", "UODO",
                     "judicial remedy"):
            assert part in gdpr.NOTICE_EN

    def test_the_polish_text_names_what_is_withheld_why_and_where_to_turn(self):
        for part in ("Art. 15 ust. 4 RODO", "administratora danych", "organu nadzorczego",
                     "UODO", "przed sądem"):
            assert part in gdpr.NOTICE_PL

    def test_neither_text_carries_a_reason_code(self):
        for code in affiliate.FLAG_CODES:
            assert code not in gdpr.NOTICE_EN
            assert code not in gdpr.NOTICE_PL

    def test_a_flag_entry_naming_the_address_stays_with_staff(self, partner_user):
        _audit_row("affiliate.flag", f"{partner_user['email'].upper()}-1 | fast_purchase",
                   "affiliate_conversion", "3")
        _audit_row("user.login_failed", f"{partner_user['email']} (partner)", "user", "")

        document = gdpr.export_person(partner_user["email"])

        assert [e["action"] for e in document["audit_entries"]] == ["user.login_failed"]

    @pytest.mark.parametrize("code", affiliate.FLAG_CODES)
    def test_an_approval_loses_a_single_trailing_reason(self, partner_user, code):
        _approval(partner_user, f"{partner_user['email']}-1 | 12.50 | {code}")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == [f"{partner_user['email']}-1 | 12.50"]

    def test_an_approval_loses_all_four_reasons_together(self, partner_user):
        _approval(partner_user,
                  f"{partner_user['email']}-1 | 12.50 | {','.join(affiliate.FLAG_CODES)}")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == [f"{partner_user['email']}-1 | 12.50"]

    def test_an_order_id_with_a_bar_keeps_its_own_text(self, partner_user):
        _approval(partner_user, f"{partner_user['email']}|2 | 12.50 | refund_share")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == [f"{partner_user['email']}|2 | 12.50"]

    @pytest.mark.parametrize("codes", ["retired_signal", "fast_purchase,renamed-check2"])
    def test_an_approval_loses_a_reason_whose_code_is_not_in_todays_list(
            self, partner_user, codes):
        assert codes.split(",")[-1] not in affiliate.FLAG_CODES
        _approval(partner_user, f"{partner_user['email']}-1 | 12.50 | {codes}")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == [f"{partner_user['email']}-1 | 12.50"]

    def test_an_order_id_that_looks_like_an_amount_keeps_its_own_text(self, partner_user):
        _approval(partner_user, "ORD | 3.00 | x | 12.50 | refund_share")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == ["ORD | 3.00 | x | 12.50"]

    def test_every_audit_write_that_names_reasons_is_withheld_or_cut(self):
        import pathlib
        import re
        source = pathlib.Path(affiliate.__file__).read_text()
        calls = []
        for chunk in source.split("audit.log(")[1:]:
            action = re.match(r'\s*\w+,\s*"([\w.]+)"', chunk)
            if action:
                arguments = re.split(r"\n\s*\n|\n\s*\)\s*:|\n\s*(?:def|return|for|if) ", chunk)[0]
                calls.append((action.group(1), arguments))
        assert len(calls) > 5, "the affiliate module writes audit entries"
        naming_reasons = {action for action, arguments in calls
                          if re.search(r"\b(flags|reasons)\b", arguments)}
        assert naming_reasons, "the approval writes the reasons of a reviewed order"
        for action in naming_reasons:
            assert action == "affiliate.flag" or action in gdpr._REASON_STRIPPED_ACTIONS, action

    def test_an_approval_without_reasons_and_other_actions_stay_as_written(self, partner_user):
        plain = f"{partner_user['email']}-2 | 7.00"
        _approval(partner_user, plain)
        _audit_row("lead.updated", f"{partner_user['email']} | fast_purchase")

        document = gdpr.export_person(partner_user["email"])

        assert _details(document, "affiliate.approve") == [plain]
        assert _details(document, "lead.updated") == [f"{partner_user['email']} | fast_purchase"]


class TestOtherAddressesInText:
    SUBJECT = "partner.gold@test.pl"

    @pytest.mark.parametrize("text, shown", [
        ("Purchase approved: order buyer@example.com", "Purchase approved: order [e-mail]"),
        ("buyer@example.com-991 | 12.50", "[e-mail]-991 | 12.50"),
        ("PARTNER.GOLD@TEST.PL-7 | 12.50", "PARTNER.GOLD@TEST.PL-7 | 12.50"),
        ("xpartner.gold@test.pl", "[e-mail]"),
        ("partner.gold@test.pl.example.org", "[e-mail]"),
        ("Jan.Nowak+shop@firma.co.uk.", "[e-mail]."),
        ("Order A-1001", "Order A-1001"),
    ])
    def test_every_address_other_than_the_subjects_reads_as_a_placeholder(self, text, shown):
        assert gdpr._mask_other_emails(text, self.SUBJECT) == shown

    def test_a_notification_keeps_the_subjects_address_and_hides_others(self, partner_user):
        conn = get_conn()
        try:
            conn.execute(
                "INSERT INTO notifications (user_id, type, title, body) VALUES (?, ?, ?, ?)",
                (partner_user["id"], "info", "Order buyer@example.com-3",
                 f"Sent to {partner_user['email']} and anna@example.org"))
            conn.commit()
        finally:
            conn.close()

        [notice] = gdpr.export_person(partner_user["email"])["notifications"]

        assert notice["title"] == "Order [e-mail]-3"
        assert notice["body"] == f"Sent to {partner_user['email']} and [e-mail]"


class TestOtherPartnersOrders:
    def test_entries_of_another_partners_order_stay_out_when_its_id_holds_the_address(
            self, partner_user, partner_user_bronze):
        _approval(partner_user_bronze, f"{partner_user['email']}-991 | 33.00", "LD-9")
        _audit_row("affiliate.reverse", f"{partner_user['email']}-991 | 33.00", "lead", "LD-9")
        _audit_row("affiliate.assign", f"{partner_user['email']}-991 → {partner_user_bronze['id']}",
                   "affiliate_conversion", "991")

        document = gdpr.export_person(partner_user["email"])

        assert document["audit_entries"] == []
        assert "33.00" not in json.dumps(document, default=str)

    def test_the_partners_own_order_entries_come_in_without_the_address(self, partner_user):
        _approval(partner_user, "ORDER-5 | 9.00")
        _audit_row("affiliate.reverse", "ORDER-5 | 9.00", "lead", "LD-7")

        document = gdpr.export_person(partner_user["email"])

        assert [e["action"] for e in document["audit_entries"]] == [
            "affiliate.approve", "affiliate.reverse"]


class TestPreview:
    def test_it_separates_what_goes_from_what_has_to_stay(self, partner_user):
        _lead("LD-802", "klient@example.test", partner_id=partner_user["id"])
        _lead("LD-803", "klient@example.test", commission=500.0, status="won",
              partner_id=partner_user["id"])

        preview = gdpr.erasure_preview("klient@example.test")

        assert preview["leads_to_delete"] == ["LD-802"]
        assert preview["leads_to_anonymise"] == ["LD-803"]
        assert "prowizj" in preview["keeps"].lower()

    def test_the_preview_changes_nothing(self, partner_user):
        _lead("LD-804", "klient@example.test", partner_id=partner_user["id"])

        gdpr.erasure_preview("klient@example.test")

        conn = get_conn()
        try:
            assert conn.execute("SELECT COUNT(*) AS c FROM leads").fetchone()["c"] == 1
        finally:
            conn.close()


class TestErasure:
    def test_erasing_without_confirmation_is_refused(self, partner_user):
        _lead("LD-805", "klient@example.test", partner_id=partner_user["id"])

        with pytest.raises(ValueError):
            gdpr.erase_person("klient@example.test")

    def test_an_unsettled_lead_is_removed_with_its_comments_and_history(self, partner_user):
        _lead("LD-806", "klient@example.test", partner_id=partner_user["id"])

        removed = gdpr.erase_person("klient@example.test", confirm=True)

        assert removed["leads_deleted"] == 1
        conn = get_conn()
        try:
            assert conn.execute("SELECT COUNT(*) AS c FROM leads").fetchone()["c"] == 0
            assert conn.execute(
                "SELECT COUNT(*) AS c FROM lead_workflow_events").fetchone()["c"] == 0
        finally:
            conn.close()

    def test_a_settled_lead_keeps_its_money_and_loses_the_person(self, partner_user):
        _lead("LD-807", "klient@example.test", commission=500.0, status="won",
              partner_id=partner_user["id"])

        gdpr.erase_person("klient@example.test", confirm=True)

        conn = get_conn()
        try:
            row = conn.execute(
                "SELECT client_name, client_email, client_phone, notes, nip, "
                "value, commission FROM leads WHERE id = 'LD-807'").fetchone()
        finally:
            conn.close()
        assert row["value"] == 5000.0
        assert row["commission"] == 500.0
        for column in ("client_email", "client_phone", "notes", "nip"):
            assert row[column] == "", column
        assert row["client_name"] == "[usunięto na żądanie]"

    def test_the_history_payload_is_scrubbed_too(self, partner_user):
        """Clearing the lead row alone would leave the same e-mail and phone
        number sitting one table away, inside the event payload."""
        _lead("LD-808", "klient@example.test", commission=500.0, status="won",
              partner_id=partner_user["id"])

        gdpr.erase_person("klient@example.test", confirm=True)

        conn = get_conn()
        try:
            payloads = [r["payload_json"] for r in conn.execute(
                "SELECT payload_json FROM lead_workflow_events").fetchall()]
        finally:
            conn.close()
        assert all("klient@example.test" not in payload for payload in payloads)

    def test_a_partner_account_is_anonymised_and_locked_out(self, partner_user):
        removed = gdpr.erase_person(partner_user["email"], confirm=True)

        assert removed["account_anonymised"] is True
        conn = get_conn()
        try:
            row = conn.execute("SELECT email, name, active, phone FROM users WHERE id = ?",
                               (partner_user["id"],)).fetchone()
        finally:
            conn.close()
        assert partner_user["email"].lower() not in row["email"].lower()
        assert row["active"] == 0
        assert row["phone"] == ""

    def test_nothing_of_the_person_survives_a_search(self, partner_user):
        """The test a producer would actually run when asked to prove it."""
        _lead("LD-809", "klient@example.test", partner_id=partner_user["id"])
        _lead("LD-810", "klient@example.test", commission=500.0, status="won",
              partner_id=partner_user["id"])

        gdpr.erase_person("klient@example.test", confirm=True)

        conn = get_conn()
        try:
            hits = conn.execute(
                """SELECT COUNT(*) AS c FROM leads
                    WHERE client_email = 'klient@example.test'
                       OR client_phone = '+48 500 600 700'
                       OR nip = '5260250274'""").fetchone()["c"]
        finally:
            conn.close()
        assert hits == 0


class TestMixedCaseClientAddress:
    """Leads keep the client's address as it was typed; the request may use
    any spelling of the same address."""

    MIXED = "Jan.Kowalski@Firma.example"

    def test_the_export_finds_a_lead_typed_with_capitals(self, partner_user):
        _lead("LD-821", self.MIXED, partner_id=partner_user["id"])

        document = gdpr.export_person("jan.kowalski@firma.example")

        assert [row["id"] for row in document["leads"]] == ["LD-821"]

    def test_the_preview_lists_it(self, partner_user):
        _lead("LD-822", self.MIXED, partner_id=partner_user["id"])
        _lead("LD-823", self.MIXED, commission=500.0, status="won",
              partner_id=partner_user["id"])

        preview = gdpr.erasure_preview("JAN.KOWALSKI@FIRMA.EXAMPLE")

        assert preview["leads_to_delete"] == ["LD-822"]
        assert preview["leads_to_anonymise"] == ["LD-823"]

    def test_erasure_removes_and_anonymises_it(self, partner_user):
        _lead("LD-824", self.MIXED, partner_id=partner_user["id"])
        _lead("LD-825", self.MIXED, commission=500.0, status="won",
              partner_id=partner_user["id"])

        removed = gdpr.erase_person("jan.kowalski@firma.example", confirm=True)

        assert removed["leads_deleted"] == 1
        assert removed["leads_anonymised"] == 1
        conn = get_conn()
        try:
            hits = conn.execute(
                "SELECT COUNT(*) AS c FROM leads WHERE lower(client_email) = ?",
                ("jan.kowalski@firma.example",)).fetchone()["c"]
        finally:
            conn.close()
        assert hits == 0


def _comment_and_answer(lead_id, user_id):
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO lead_comments (lead_id, user_id, body) VALUES (?, ?, ?)",
            (lead_id, user_id, "Klient prosi o kontakt na prywatny numer 500 600 700"))
        field_id = conn.execute(
            "INSERT INTO lead_fields (label) VALUES ('Stanowisko kontaktu') RETURNING id"
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO lead_field_values (lead_id, field_id, value) VALUES (?, ?, ?)",
            (lead_id, field_id, "Dyrektor finansowy"))
        conn.commit()
    finally:
        conn.close()


class TestCompleteness:
    """Every table that names the person is in the export, and nothing that
    names them survives an erasure."""

    def test_a_settled_lead_loses_its_comments_and_answers_too(self, partner_user):
        _lead("LD-831", "klient@example.test", commission=500.0, status="won",
              partner_id=partner_user["id"])
        _comment_and_answer("LD-831", partner_user["id"])

        gdpr.erase_person("klient@example.test", confirm=True)

        conn = get_conn()
        try:
            comments = conn.execute(
                "SELECT COUNT(*) AS n FROM lead_comments WHERE lead_id = 'LD-831'").fetchone()["n"]
            answers = conn.execute(
                "SELECT COUNT(*) AS n FROM lead_field_values WHERE lead_id = 'LD-831'"
            ).fetchone()["n"]
        finally:
            conn.close()
        assert (comments, answers) == (0, 0)

    def test_the_export_carries_lead_answers(self, partner_user):
        _lead("LD-832", "klient@example.test", partner_id=partner_user["id"])
        _comment_and_answer("LD-832", partner_user["id"])

        document = gdpr.export_person("klient@example.test")

        assert [(a["lead_id"], a["label"], a["value"]) for a in document["lead_answers"]] == [
            ("LD-832", "Stanowisko kontaktu", "Dyrektor finansowy")]

    def test_the_export_carries_audit_rows_and_sign_in_attempts_naming_the_address(
        self, partner_user, admin_user
    ):
        conn = get_conn()
        try:
            conn.execute(
                "INSERT INTO audit_log (user_id, user_name, user_role, action, entity, "
                "entity_id, detail, ip, created_at) VALUES (NULL, 'System', '', "
                "'user.login_failed', 'user', '', ?, '1.2.3.4', '2026-01-01T00:00:00')",
                (f"{partner_user['email'].upper()} (partner)",))
            conn.execute(
                "INSERT INTO login_attempts (email, ip, succeeded) VALUES (?, '1.2.3.4', false)",
                (partner_user["email"],))
            conn.commit()
        finally:
            conn.close()

        document = gdpr.export_person(partner_user["email"])

        assert [e["action"] for e in document["audit_entries"]] == ["user.login_failed"]
        assert [a["ip"] for a in document["login_attempts"]] == ["1.2.3.4"]

    def test_erasure_removes_backup_codes_and_revokes_api_keys(self, partner_user):
        conn = get_conn()
        try:
            conn.execute(
                "INSERT INTO user_mfa_backup_codes (user_id, code_hash) VALUES (?, 'x')",
                (partner_user["id"],))
            conn.execute(
                "INSERT INTO api_keys (user_id, name, display_prefix, token_hash, expires_at) "
                "VALUES (?, 'k', 'pt_', 'hash-1', now() + interval '30 days')",
                (partner_user["id"],))
            conn.commit()
        finally:
            conn.close()

        gdpr.erase_person(partner_user["email"], confirm=True)

        conn = get_conn()
        try:
            codes = conn.execute(
                "SELECT COUNT(*) AS n FROM user_mfa_backup_codes WHERE user_id = ?",
                (partner_user["id"],)).fetchone()["n"]
            live_keys = conn.execute(
                "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL",
                (partner_user["id"],)).fetchone()["n"]
        finally:
            conn.close()
        assert (codes, live_keys) == (0, 0)


class TestAccess:
    @pytest.mark.parametrize("role", ["partner", "manager", "observer"])
    def test_only_the_owner_may_handle_data_requests(self, role):
        user = {"id": 99, "role": role}

        for handler in (gdpr.handle_export, gdpr.handle_erasure_preview, gdpr.handle_erase):
            status, _body = handler(None, user, {"email": "ktos@example.test"})
            assert status == 403, (handler.__name__, role)
