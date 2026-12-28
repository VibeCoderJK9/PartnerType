"""The CSV of leads holds what the list on the screen shows, in the reader's language."""
import csv
import io

import pytest

from api import leads
from api.tests.integration.conftest import lead_payload
from api.tests.lead_steps import decide


def _token(call_api, user):
    _, body = call_api("POST", "/api/auth/login", body={
        "email": user["email"], "password": user["plain_password"]})
    return body["token"]


@pytest.fixture
def rows(call_api_raw):
    def read(token, query="", language="pl"):
        handler = call_api_raw(
            "GET", f"/api/export/leads{query}", token=token, headers={"Accept-Language": language})
        handler.send_response.assert_called_once_with(200)
        text = b"".join(call.args[0] for call in handler.wfile.write.call_args_list).decode("utf-8-sig")
        return list(csv.DictReader(io.StringIO(text)))
    return read


@pytest.fixture
def two_leads(call_api, partner_user, admin_user):
    token = _token(call_api, partner_user)
    made = []
    for company, nip, value in (("Alfa", "5260001246", 5000), ("Beta", "7740001454", 90000)):
        status, body = call_api("POST", "/api/leads", token=token, body=lead_payload(
            company=company, nip=nip, website=f"{company.lower()}.pl", value=value, quantity=3))
        assert status == 201, body
        made.append(body["lead"])
    decide(made[0]["id"], admin_user, "accept")
    return made


def test_the_file_holds_the_filtered_list(call_api, rows, two_leads, admin_user):
    token = _token(call_api, admin_user)
    assert {row["Firma klienta"] for row in rows(token)} == {"Alfa", "Beta"}
    for query in ("?registration_status=pending", "?q=beta", "?min_value=10000"):
        assert [row["Firma klienta"] for row in rows(token, query)] == ["Beta"], query


def test_the_file_names_the_client_and_the_product(call_api, rows, two_leads, admin_user):
    [row] = rows(_token(call_api, admin_user), "?q=beta")
    assert (row["NIP"], row["Strona www"], row["Produkt"], row["Ilość"]) == (
        "7740001454", "beta.pl", "Wdrożenie ERP", "3")


def test_the_status_is_in_the_language_of_the_file(call_api, rows, two_leads, admin_user):
    won = next(stage for stage in leads.lead_stages.get_all() if stage["kind"] == "win")
    leads.update_lead(two_leads[0]["id"], admin_user, {"status": won["key"]})
    token = _token(call_api, admin_user)
    assert rows(token, "?q=alfa")[0]["Status"] == won["name"]
    assert rows(token, "?q=alfa", "en")[0]["Status"] == won["name_en"] != won["name"]


def test_the_panel_language_wins_over_the_browsers(call_api, rows, two_leads, admin_user):
    """A download is a plain link: the browser sends its own language with it."""
    [row] = rows(_token(call_api, admin_user), "?q=beta&lang=en", "pl")
    assert row["Status"] == "Pending"


def test_a_partner_exports_only_his_own_leads(call_api, rows, two_leads, partner_user, partner_user_bronze):
    query = f"?partner_id={partner_user['id']}"
    assert rows(_token(call_api, partner_user_bronze), query) == []


def test_a_bad_filter_is_refused(call_api, two_leads, admin_user):
    status, body = call_api("GET", "/api/export/leads?min_value=abc", token=_token(call_api, admin_user))
    assert status == 400 and "error" in body
