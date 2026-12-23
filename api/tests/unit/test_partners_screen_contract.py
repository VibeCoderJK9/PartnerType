"""The partners, bonuses and profile screens' tests run on
contracts/partners_screen.json. These tests keep that file honest: responses
carry the keys the API returns, and every request body the screens send is
accepted by the real handler."""
import json
import re
from pathlib import Path

import pyotp
import pytest

from api import bonus_awards, invitations, mfa, partner_bonuses, users
from api.bonus_defs import get_all as all_bonuses
from api.commission_tiers import get_all as all_tiers

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "partners_screen.json").read_text("utf-8")
)
WRITES = CONTRACT["writes"]


def _ok(answer, status=200):
    assert answer[0] == status, answer[1]
    return answer[1]


def _bonus(kind):
    return next(b["id"] for b in all_bonuses() if b["type"] == kind and b["active"])


@pytest.fixture
def rewarded(admin_user, partner_user):
    """A partner with one percentage bonus and one unpaid cash award."""
    pid = partner_user["id"]
    body = {**WRITES["assign"], "bonus_def_id": _bonus("percent")}
    _ok(partner_bonuses.handle_assign(None, admin_user, pid, body))
    body = {**WRITES["award"], "partner_ids": [pid], "bonus_def_id": _bonus("cash")}
    awards = _ok(bonus_awards.handle_grant(None, admin_user, body), 201)
    return partner_user, awards


def test_partner_lists_and_card(admin_user, rewarded):
    partner, awards = rewarded
    roster = _ok(partner_bonuses.handle_list_partners(None, admin_user, {"scope": ["roster"]}))
    assert set(CONTRACT["roster_row"]) == set(roster["partners"][0])
    summary = _ok(partner_bonuses.handle_list_partners(None, admin_user, {}))
    assert set(CONTRACT["summary_row"]) == set(summary["partners"][0])
    card = _ok(partner_bonuses.handle_get_partner(None, admin_user, partner["id"]))["partner"]
    assert set(CONTRACT["card"]) == set(card)
    for kind in ("bonus_percent", "bonus_cash"):
        assert set(CONTRACT["card"][kind][0]) == set(card[kind][0])
    assert card["bonus_percent"][0]["effective_value"] == WRITES["assign"]["custom_value"]
    assert set(CONTRACT["awards"]["awards"][0]) == set(awards["awards"][0])


def test_award_is_taken_back(admin_user, rewarded):
    partner, awards = rewarded
    _ok(bonus_awards.handle_revoke(None, admin_user, awards["awards"][0]["id"]))
    card = _ok(partner_bonuses.handle_get_partner(None, admin_user, partner["id"]))["partner"]
    assert card["bonus_cash"] == []


def test_award_belongs_to_the_administrator(manager_user, partner_user):
    body = {**WRITES["award"], "partner_ids": [partner_user["id"]], "bonus_def_id": _bonus("cash")}
    assert bonus_awards.handle_grant(None, manager_user, body)[0] == 403


def test_tier_and_bulk(admin_user, partner_user):
    pid, tier = partner_user["id"], all_tiers()[0]["id"]
    card = _ok(partner_bonuses.handle_update_tier(None, admin_user, pid, {"tier_id": tier}))
    assert set(CONTRACT["card"]) == set(card["partner"])
    for name in ("bulk_assign", "bulk_remove"):
        body = {**WRITES[name], "partner_ids": [pid], "bonus_def_id": _bonus("percent")}
        data = _ok(partner_bonuses.handle_bulk(None, admin_user, body))
        assert set(CONTRACT["bulk"]) == set(data)
        assert data["processed"] == 1
    refused = {**WRITES["bulk_assign"], "partner_ids": [pid], "bonus_def_id": _bonus("cash")}
    data = _ok(partner_bonuses.handle_bulk(None, admin_user, refused))
    assert set(CONTRACT["bulk"]["errors"][0]) == set(data["errors"][0])
    body = {**WRITES["bulk_tier"], "partner_ids": [pid], "tier_id": tier}
    data = _ok(partner_bonuses.handle_bulk(None, admin_user, body))
    assert set(CONTRACT["bulk_tier"]) == set(data)


def test_account_changes_by_a_moderator(manager_user, partner_user):
    pid = partner_user["id"]
    for name in ("suspend", "activate", "reject", "activate"):
        saved = _ok(users.handle_update(None, manager_user, pid, dict(WRITES[name])))["user"]
        assert saved["account_status"] == WRITES[name]["account_status"]
    saved = _ok(users.handle_update(None, manager_user, pid, dict(WRITES["details"])))["user"]
    assert {key: saved[key] for key in WRITES["details"]} == WRITES["details"]
    account = _ok(users.handle_get(None, partner_user, pid))["user"]
    assert set(CONTRACT["account"]) == set(account)


def test_invitation(admin_user):
    body = {**WRITES["invite"], "tier_id": all_tiers()[0]["id"]}
    data = _ok(invitations.handle_create(None, admin_user, body), 201)
    assert set(CONTRACT["invitation"]) == set(data)
    assert set(CONTRACT["invitation"]["user"]) == set(data["user"])
    assert data["sent"] is False


def test_password(partner_user):
    body = {**WRITES["password"], "current_password": partner_user["plain_password"]}
    _ok(users.handle_password(None, partner_user, partner_user["id"], body))


def test_two_factor(partner_user):
    begun = _ok(mfa.handle_begin(None, partner_user))
    assert set(CONTRACT["mfa_begin"]) == set(begun)
    # The screen redraws the code from the size and the one path of this drawing.
    for drawing in (CONTRACT["mfa_begin"]["qr_svg"], begun["qr_svg"]):
        assert re.search(r'<svg [^>]*width="\d+" height="\d+"', drawing)
        assert drawing.count("<path") == 1
        assert re.search(r'<path transform="scale\(4\)" [^>]*d="M[^"]+"', drawing)
    totp = pyotp.TOTP(begun["secret"])
    codes = _ok(mfa.handle_confirm(None, partner_user, {"code": totp.now()}))
    assert set(CONTRACT["mfa_codes"]) == set(codes)
    issued = _ok(mfa.handle_backup_codes(None, partner_user, {"code": codes["backup_codes"][0]}))
    assert set(CONTRACT["mfa_codes"]) == set(issued)
    assert set(issued["backup_codes"]).isdisjoint(codes["backup_codes"])
    status = _ok(mfa.handle_status(None, partner_user))
    assert set(CONTRACT["mfa"]) == set(status)
    assert status["backup_codes_left"] == len(issued["backup_codes"])
