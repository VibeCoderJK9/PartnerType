"""The leads screens' tests run on contracts/leads_screen.json. These tests keep
that file honest: responses carry the keys the API returns, and every request
body the screens send is accepted by the real handler."""
import json
from pathlib import Path

import pytest

from api import comments, lead_fields, leads
from api.db import get_conn
from api.lead_stages import get_all as all_stages
from api.products import create_product

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "leads_screen.json").read_text("utf-8")
)
WRITES = CONTRACT["writes"]


def _ok(answer, status=200):
    assert answer[0] == status, answer[1]
    return answer[1]


def _envelope(lead, name):
    return {"expected_revision": lead["revision"], "operation_id": f"{name}-{lead['id']}"}


@pytest.fixture
def product(admin_user):
    return create_product({"name": "ERP", "code": "ERP-1", "category": "Licencja",
                           "base_price": 1000, "offered": True}, admin_user)


@pytest.fixture
def field(admin_user):
    return lead_fields.create_field(
        {"label": "Budżet", "field_type": "text", "partner_editable": 1}, admin_user
    )


@pytest.fixture
def lead(partner_user, product, field):
    body = {
        **WRITES["create"],
        "product_id": product["id"],
        "lead_field_values": {str(field["id"]): "tak"},
        "lead_fields_version": lead_fields.schema_version(),
    }
    return _ok(leads.handle_create(None, partner_user, body), 201)["lead"]


def _decide(user, lead, name):
    body = {**WRITES[name], **_envelope(lead, name)}
    return _ok(leads.handle_registration(None, user, lead["id"], body))["lead"]


def _accepted(admin, lead):
    return _decide(admin, lead, "accept")


def _stage(kind):
    return next(s["key"] for s in all_stages() if s["kind"] == kind and s["active"])


def test_responses(admin_user, partner_user, lead, field):
    query = {name: [value] for name, value in CONTRACT["list_query"].items()}
    page = _ok(leads.handle_list(None, admin_user, query))
    assert set(CONTRACT["list"]) == set(page)
    assert set(CONTRACT["row"]) == set(page["leads"][0])
    detail = _ok(leads.handle_get(None, partner_user, lead["id"]))["lead"]
    assert set(CONTRACT["detail"]) == set(detail)
    assert detail["permissions"] == {"edit_details": True}
    assert set(CONTRACT["detail"]["field_schema"][0]) == set(detail["field_schema"][0])
    assert set(CONTRACT["detail"]["field_values"][0]) == set(detail["field_values"][0])
    assert set(CONTRACT["lead_fields"]) == set(_ok(lead_fields.handle_list(None, partner_user, {})))


def test_filters_are_the_ones_the_server_reads(admin_user, lead):
    filters = CONTRACT["filters"]
    _ok(leads.handle_list(None, admin_user, {name: [value] for name, value in filters.items()}))
    assert set(filters) <= set(leads._LEAD_FILTER_FIELDS)
    for column in CONTRACT["sort_columns"]:
        assert column in leads._LEAD_SORT_COLUMNS


def test_precheck(partner_user, partner_user_bronze, lead):
    data = _ok(leads.handle_precheck(None, partner_user_bronze, dict(WRITES["precheck"])))
    assert set(CONTRACT["precheck"]) == set(data)
    assert data["duplicate"] is True
    own = _ok(leads.handle_precheck(None, partner_user, dict(WRITES["precheck"])))
    assert set(CONTRACT["precheck_own"]) == set(own)


def test_question_answer_reject_and_undo(admin_user, partner_user, lead):
    asked = _decide(admin_user, lead, "request_info")
    assert asked["registration_status"] == "needs_info"
    body = {**WRITES["information"], **_envelope(asked, "answer")}
    answered = _ok(leads.handle_information(None, partner_user, lead["id"], body))["lead"]
    rejected = _decide(admin_user, answered, "reject")
    assert rejected["registration_status"] == "rejected"
    assert _decide(admin_user, rejected, "undo_reject")["registration_status"] == "pending"


def test_partner_edits_details(partner_user, lead, field):
    detail = _ok(leads.handle_get(None, partner_user, lead["id"]))["lead"]
    body = {
        **WRITES["details"],
        "lead_field_values": {str(field["id"]): None},
        "schema_revision": detail["schema_revision"],
        **_envelope(detail, "details"),
    }
    saved = _ok(leads.handle_details(None, partner_user, lead["id"], body))["lead"]
    assert saved["notes"] == WRITES["details"]["notes"]
    assert saved["field_values"] == []


def test_partner_moves_stage(admin_user, partner_user, lead):
    accepted = _accepted(admin_user, lead)
    body = {**WRITES["stage"], "target_stage": _stage("win"), **_envelope(accepted, "stage")}
    assert _ok(leads.handle_move_stage(None, partner_user, lead["id"], body))["lead"]["won_at"]


def test_admin_corrections_win_and_reopening(admin_user, lead):
    current = _accepted(admin_user, lead)
    for name in ("rate", "rate_clear", "deal_value", "commission"):
        body = {**WRITES[name], **_envelope(current, name)}
        current = _ok(leads.handle_update(None, admin_user, lead["id"], body))["lead"]
    body = {"status": _stage("win"), **_envelope(current, "win")}
    won = _ok(leads.handle_update(None, admin_user, lead["id"], body))["lead"]
    conn = get_conn()
    conn.execute("UPDATE leads SET settlement_status='unknown' WHERE id=?", (lead["id"],))
    conn.commit()
    conn.close()
    body = {**WRITES["settlement_review"], **_envelope(won, "review")}
    reviewed = _ok(leads.handle_reopen_eligibility(None, admin_user, lead["id"], body))["lead"]
    assert reviewed["settlement_status"] == "unpaid"
    body = {**WRITES["reopen"], "target_stage": accepted_stage(), **_envelope(reviewed, "reopen")}
    assert _ok(leads.handle_reopen(None, admin_user, lead["id"], body))["lead"]["won_at"] is None


def accepted_stage():
    return next(s["key"] for s in all_stages() if s["active"] and not s["is_terminal"])


def test_bulk(admin_user, lead):
    item = {"id": lead["id"], **_envelope(lead, "bulk"), "message": WRITES["reject"]["message"]}
    data = _ok(leads.handle_bulk(None, admin_user, {"action": "reject", "items": [item]}))
    assert set(CONTRACT["bulk"]) == set(data)
    assert [row["id"] for row in data["ok"]] == [lead["id"]]
    stale = _ok(leads.handle_bulk(None, admin_user, {"action": "reject", "items": [
        {**item, "operation_id": "again"}]}))
    assert set(CONTRACT["bulk"]["error"][0]) == set(stale["error"][0])


def test_assign(admin_user, partner_user, product, field):
    body = {
        **WRITES["assign"],
        "partner_id": partner_user["id"],
        "product_id": product["id"],
        "lead_field_values": {str(field["id"]): "tak"},
        "schema_revision": lead_fields.schema_version(),
    }
    created = _ok(leads.handle_assign(None, admin_user, body), 201)["lead"]
    assert created["registration_status"] == "accepted"


def test_comments(admin_user, lead):
    sent = WRITES["comment"]
    row = comments.create_comment(lead["id"], admin_user, sent["body"], sent["is_internal"])
    assert set(CONTRACT["comment"]) == set(row)
    assert row["is_internal"] == 1
