"""The producer decides which optional fields the lead form asks for."""
import pytest

from api import lead_fields, settings_api
from api.i18n import t
from api.tests.integration.conftest import lead_payload

OPTIONAL = ("client_phone", "website", "quantity", "sector", "notes")


@pytest.fixture()
def tokens(call_api, admin_user, partner_user):
    def login(user):
        status, body = call_api("POST", "/api/auth/login", body={
            "email": user["email"], "password": user["plain_password"], "role": user["role"]})
        assert status == 200, body
        return body["token"]
    return {"admin": login(admin_user), "partner": login(partner_user)}


def _short(**overrides):
    body = lead_payload(**overrides)
    return {key: value for key, value in body.items() if key not in OPTIONAL or key in overrides}


def _place(call_api, tokens, **places):
    return call_api("PATCH", "/api/settings", token=tokens["admin"],
                    body={f"lead_form_{field}": place for field, place in places.items()})


def test_six_fields_are_enough_and_one_piece_is_assumed(call_api, tokens):
    status, body = call_api("POST", "/api/leads", body=_short(), token=tokens["partner"])
    assert status == 201, body
    assert (body["lead"]["quantity"], body["lead"]["website"]) == (1, "")


def test_the_form_tells_the_partner_where_each_field_stands(call_api, tokens):
    status, _ = _place(call_api, tokens, website="required", notes="hidden", sector="start")
    assert status == 200
    status, body = call_api("GET", "/api/lead-fields", token=tokens["partner"])
    assert status == 200
    assert body["standard"] == {"client_phone": "details", "website": "required", "quantity": "details",
                                "sector": "start", "notes": "hidden"}


@pytest.mark.parametrize("field,label", [("website", "Website"), ("client_phone", "Client phone"), ("notes", "Notes")])
def test_a_field_the_producer_requires_cannot_be_skipped(call_api, tokens, partner_user, field, label):
    _place(call_api, tokens, **{field: "required"})
    refused = t("Field '{field}' is required.", field=t(label, lang="pl"), lang="pl")
    status, body = call_api("POST", "/api/leads", body=_short(), token=tokens["partner"])
    assert (status, body["error"]) == (400, refused)
    status, body = call_api("POST", "/api/leads/assign", token=tokens["admin"], body={
        **_short(), "partner_id": partner_user["id"], "schema_revision": lead_fields.schema_version(),
        "confirm_accept": True, "operation_id": "form-1"})
    assert (status, body["error"]) == (400, refused)


def test_a_hidden_field_is_not_collected(call_api, tokens):
    _place(call_api, tokens, client_phone="hidden", quantity="hidden")
    status, body = call_api("POST", "/api/leads", token=tokens["partner"],
                            body=_short(client_phone="600 100 200", quantity=7))
    assert status == 201, body
    assert (body["lead"]["client_phone"], body["lead"]["quantity"]) == ("", 1)


def test_the_partner_s_own_lead_says_which_fields_are_hidden(call_api, tokens):
    _place(call_api, tokens, client_phone="hidden")
    status, body = call_api("POST", "/api/leads", body=_short(), token=tokens["partner"])
    assert status == 201, body
    status, body = call_api("GET", f"/api/leads/{body['lead']['id']}", token=tokens["partner"])
    assert status == 200
    assert body["lead"]["field_places"]["client_phone"] == "hidden"


def test_a_form_drawn_before_the_change_is_sent_back(call_api, tokens):
    before = lead_fields.schema_version()
    _place(call_api, tokens, website="start")
    assert lead_fields.schema_version() != before
    status, body = call_api("POST", "/api/leads", token=tokens["partner"],
                            body=_short(lead_fields_version=before))
    assert status == 409, body


def test_an_unknown_place_is_refused(call_api, tokens):
    status, body = _place(call_api, tokens, website="somewhere")
    assert status == 400
    assert "lead_form_website" in body["error"]
    assert settings_api.get("lead_form_website") == "details"


def test_a_client_is_recognised_by_the_tax_number_alone(call_api, tokens):
    status, _ = call_api("POST", "/api/leads", body=_short(nip="5260001246"), token=tokens["partner"])
    assert status == 201
    status, body = call_api("POST", "/api/leads/precheck", body={"nip": "526-000-12-46"}, token=tokens["partner"])
    assert status == 200
    assert body["duplicate"] is True
