"""The page shell, sign-up and team screens' tests run on
contracts/shell_accounts.json. These tests keep that file honest: responses
carry the keys the API returns, and every request body the screens send is
accepted by the real handler."""
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from api import (
    agent, agent_actions, agent_tools, invitations, notifications,
    password_reset, registration_fields, users,
)

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "shell_accounts.json").read_text("utf-8")
)
WRITES = CONTRACT["writes"]


def _ok(answer, status=200):
    assert answer[0] == status, answer[1]
    return answer[1]


def _notes(user):
    return _ok(notifications.handle_list(None, user, {}))


def _token(url):
    return parse_qs(urlsplit(url).query)["token"][0]


@pytest.fixture
def region():
    admin = {"id": 1, "role": "admin", "name": "Admin"}
    field = _ok(registration_fields.handle_create(
        None, admin, {"label": "Region działania", "label_en": "Region", "max_length": 80}), 201)["field"]
    # A new question waits switched off until the vendor turns it on.
    _ok(registration_fields.handle_update(None, admin, field["id"], {"active": 1}))
    return field["id"]


def test_notifications(admin_user):
    for link in ("leads.html", "partners.html"):
        notifications._insert_notification(admin_user["id"], "info", "t", "b", link)
    listed = _notes(admin_user)
    assert set(CONTRACT["notifications"]) == set(listed)
    assert set(CONTRACT["notifications"]["notifications"][0]) == set(listed["notifications"][0])
    assert listed["unread"] == 2
    one = {**WRITES["mark_one"], "id": listed["notifications"][0]["id"]}
    marked = _ok(notifications.handle_mark_read(None, admin_user, {}, one))
    assert set(CONTRACT["marked"]) == set(marked) and marked["unread"] == 1
    assert _ok(notifications.handle_mark_read(None, admin_user, {}, WRITES["mark_all"]))["unread"] == 0


def test_assistant(admin_user, sample_lead, monkeypatch):
    monkeypatch.setattr(agent, "ai_enabled", lambda: False)
    assert set(CONTRACT["assistant_off"]) == set(_ok(agent.handle_status(None, admin_user)))
    for decision, name in (("cancel", "cancelled"), ("confirm", "confirmed")):
        card = agent_tools._prepare_registration_decision(
            admin_user, sample_lead["id"], "accepted", None, "en")["action"]
        assert set(CONTRACT["proposal"]) == set(card)
        assert {"label", "value"} == set(card["summary"][0])
        answer = _ok(getattr(agent_actions, f"handle_{decision}")(None, admin_user, card["id"]))
        assert set(CONTRACT[name]) == set(answer)


def test_registration(admin_user, region):
    fields = _ok(registration_fields.handle_public_list(None, {}))["fields"]
    assert set(CONTRACT["registration_fields"]["fields"][0]) == set(fields[0])
    body = {**WRITES["register"], "custom_fields": {str(region): "EU"}}
    users.register_partner(body)


def test_a_waiting_partner_is_linked_to_the_partners_screen(admin_user, monkeypatch):
    sent = []
    monkeypatch.setattr(users.notif, "notify_all_admins", lambda *args, **kw: sent.append(args))
    users.register_partner({**WRITES["register"], "custom_fields": {}})
    assert [args[3] for args in sent] == ["partners.html?status=pending"]


def test_team_and_new_password(admin_user, monkeypatch):
    invited = _ok(invitations.handle_create_team_invite(None, admin_user, WRITES["team_invite"]), 201)
    assert set(CONTRACT["team_invitation"]) <= set(invited)
    assert set(CONTRACT["team_member"]) <= set(users.list_team()[0])
    refused = {**WRITES["team_invite"], "role": "admin"}
    assert invitations.handle_create_team_invite(None, admin_user, refused)[0] == 400

    token = _token(invited["invite_url"])
    preview = _ok(invitations.handle_preview(None, token))
    assert set(CONTRACT["invitation"]["invitation"]) == set(preview["invitation"])
    notes = []
    monkeypatch.setattr(invitations.notif, "create_notification", lambda *args, **kw: notes.append(args))
    _ok(invitations.handle_accept(None, token, WRITES["new_password"]))
    assert notes[0][4] == "users.html"
    _ok(users.handle_update(None, admin_user, invited["user"]["id"], WRITES["role"]))


def test_an_accepted_partner_invitation_links_to_the_partners_screen(admin_user, monkeypatch):
    body = {"name": "Ola", "email": "ola@test.pl", "company": "Ola Sp."}
    invited = _ok(invitations.handle_create(None, admin_user, body), 201)
    notes = []
    monkeypatch.setattr(invitations.notif, "create_notification", lambda *args, **kw: notes.append(args))
    _ok(invitations.handle_accept(None, _token(invited["invite_url"]), WRITES["new_password"]))
    assert notes[0][4] == "partners.html"


def test_the_reset_link_carries_its_secret_as_token(partner_user):
    link = password_reset.build_reset_link(password_reset.request_reset(partner_user["email"]))
    assert parse_qs(urlsplit(link).query)["reset"] == ["1"]
    _ok(password_reset.handle_complete(None, _token(link), WRITES["new_password"]))
