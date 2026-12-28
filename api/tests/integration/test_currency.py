"""The currency chosen in the settings is the one every amount is shown in."""
import csv
import io

import pytest

from api import agent_tools, branding, email_service, export, settings_api
from api.db import get_conn
from api.validation import ValidationError

# The suite replaces the mailer with a stand-in; this is the real one.
REAL_SEND_LEAD_STATUS_CHANGED = email_service.send_lead_status_changed


@pytest.fixture
def euro():
    conn = get_conn()
    try:
        conn.execute("INSERT INTO settings (key, value) VALUES ('currency', 'EUR') "
                     "ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        conn.commit()
    finally:
        conn.close()


def test_the_panel_learns_the_currency_with_the_brand(euro):
    assert branding.public_info()["currency"] == "EUR"


def test_exports_name_the_currency_in_their_headings(euro, sample_lead, admin_user):
    for text in (export._leads_csv(admin_user, None), export._commissions_csv(admin_user)):
        headings = next(csv.reader(io.StringIO(text)))
        assert [h for h in headings if h.endswith("(EUR)")] == [h for h in headings if "(" in h] != []


def test_the_assistant_and_the_mails_use_it(euro, monkeypatch):
    assert agent_tools._currency(1200) == "1,200.00 EUR"
    sent = []
    monkeypatch.setattr(email_service, "run_in_background", lambda task, *args: sent.append(args))
    REAL_SEND_LEAD_STATUS_CHANGED("p@example.test", "Jan", "LD-1", "Klient", "won", 600)
    assert "600,00 EUR" in sent[0][2]


def test_a_new_lead_tells_the_producer_the_value_in_it(euro, partner_user, monkeypatch):
    from api import leads
    told = []
    monkeypatch.setattr(leads.notif, "notify_all_admins", lambda *args, **more: told.append((args, more)))
    leads.create_lead(partner_user, {"client_name": "Anna", "client_email": "a@example.test",
                                     "company": "Acme", "value": 2000})
    args, more = told[0]
    assert "2000,00 EUR" in args[2]
    assert more["params"]["currency"] == "EUR"


@pytest.mark.parametrize("details", [
    {"currency": ""}, {"currency": "zloty"}, {"currency": None},
    {"company_email": "biuro"}, {"company_url": "to nie adres"}, {"company_url": "javascript:alert(1)"},
])
def test_company_details_that_make_no_sense_are_refused(admin_user, details):
    with pytest.raises(ValidationError):
        settings_api.set_many(details, admin_user)


def test_company_details_may_be_emptied(admin_user):
    settings_api.set_many({"company_name": "", "company_email": "", "company_url": ""}, admin_user)
    assert settings_api.get("company_email") == ""
