"""Comments that carry a workflow decision stay; every deletion is audited;
comment input is bounded and type-checked."""
import pytest

from api import audit, comments, leads
from api.db import get_conn
from api.tests.integration.affiliate_helpers import login


def _comment_rows(lead_id):
    conn = get_conn()
    try:
        return [dict(r) for r in conn.execute(
            "SELECT id, body, user_id FROM lead_comments WHERE lead_id = ? ORDER BY id",
            (lead_id,),
        ).fetchall()]
    finally:
        conn.close()


def _revision(lead_id):
    conn = get_conn()
    try:
        return conn.execute("SELECT revision FROM leads WHERE id = ?", (lead_id,)).fetchone()[0]
    finally:
        conn.close()


def test_the_reason_for_a_rejection_cannot_be_deleted(sample_lead, admin_user, manager_user):
    leads.apply_registration_action(
        sample_lead["id"], admin_user, "reject", message="Duplikat zgłoszenia.",
        expected_revision=_revision(sample_lead["id"]), operation_id="reject-1",
    )
    reason = _comment_rows(sample_lead["id"])[0]

    status, body = comments.handle_delete(None, manager_user, reason["id"])

    assert status == 403, body
    assert _comment_rows(sample_lead["id"]) == [reason]


def test_a_partner_cannot_delete_his_answer_to_an_information_request(
    sample_lead, admin_user, partner_user
):
    leads.apply_registration_action(
        sample_lead["id"], admin_user, "request_info", message="Podaj NIP.",
        expected_revision=_revision(sample_lead["id"]), operation_id="info-1",
    )
    leads.respond_to_information(
        sample_lead["id"], partner_user, message="NIP 1234567890.",
        expected_revision=_revision(sample_lead["id"]), operation_id="answer-1",
    )
    answer = next(row for row in _comment_rows(sample_lead["id"])
                  if row["user_id"] == partner_user["id"])

    with pytest.raises(PermissionError):
        comments.delete_comment(answer["id"], partner_user)

    assert answer in _comment_rows(sample_lead["id"])


def test_an_ordinary_comment_is_deleted_with_an_audit_entry(sample_lead, partner_user):
    created = comments.create_comment(sample_lead["id"], partner_user, "Zwykła notatka")

    comments.delete_comment(created["id"], partner_user)

    assert _comment_rows(sample_lead["id"]) == []
    action = audit.log.call_args.args[1]
    detail = audit.log.call_args.args[4]
    assert action == "comment.delete"
    assert "Zwykła notatka" not in detail


@pytest.mark.parametrize("body", [
    {"body": "x" * (comments.MAX_COMMENT_LENGTH + 1)},
    {"body": 12345},
    {"body": ["lista"]},
    ["not", "an", "object"],
])
def test_comment_input_is_bounded_and_type_checked(sample_lead, partner_user, body):
    status, response = comments.handle_create(None, partner_user, sample_lead["id"], body)

    assert status == 400, response
    assert _comment_rows(sample_lead["id"]) == []


def test_both_sides_see_that_the_request_was_answered(sample_lead, admin_user, partner_user, call_api):
    """The status stays "information requested", so the answer needs a mark of its own."""
    lead_id = sample_lead["id"]

    def seen():
        views = []
        for user in (admin_user, partner_user):
            token = login(call_api, user)
            for path in ("/api/leads", "/api/leads?page=1"):
                views.append(call_api("GET", path, token=token)[1]["leads"][0]["information_answered"])
            views.append(call_api("GET", f"/api/leads/{lead_id}", token=token)[1]["lead"]["information_answered"])
        return set(views)

    assert seen() == {False}
    leads.apply_registration_action(
        lead_id, admin_user, "request_info", message="Podaj telefon.",
        expected_revision=_revision(lead_id), operation_id="info-2")
    assert seen() == {False}
    leads.respond_to_information(
        lead_id, partner_user, message="600 111 222",
        expected_revision=_revision(lead_id), operation_id="answer-2")
    assert seen() == {True}
    leads.apply_registration_action(
        lead_id, admin_user, "accept", expected_revision=_revision(lead_id), operation_id="accept-2")
    assert seen() == {False}
