"""The Settings screen tests run on contracts/settings_screen.json. These tests
keep that file honest: responses carry the keys the API returns, and every
request body the screen sends is really stored."""
import json
from pathlib import Path

import pyotp

from api import blocks, branding, lead_fields, mfa, registration_fields, settings_api
from api.bonus_defs import create_bonus, delete_bonus, get_all as all_bonuses
from api.commission_tiers import create_tier, delete_tier, get_all as all_tiers
from api.lead_stages import create_stage, delete_stage, get_all as all_stages

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "settings_screen.json").read_text("utf-8")
)
WRITES = CONTRACT["writes"]


def _stored(sent, row):
    return {key: row[key] for key in sent}


def test_settings_keys_and_saves(admin_user):
    # get_all() also carries internal bookkeeping rows; the screen reads these.
    assert set(CONTRACT["settings"]) == set(settings_api.DEFAULTS)
    # Codes for the whole team can be required only by somebody who has one.
    started = mfa.begin_enrolment(admin_user)
    mfa.confirm_enrolment(admin_user, pyotp.TOTP(started["secret"]).now())
    for body in (WRITES[name] for name in (
        "company", "currency", "links", "security", "deadline", "commission", "queue", "reject", "lead_form",
    )):
        status, data = settings_api.handle_update(None, admin_user, dict(body))
        assert status == 200
        assert _stored(body, data["settings"]) == body


def test_branding_keys(test_db_path):
    assert set(CONTRACT["branding"]) == set(branding.public_info())


def test_stage(admin_user):
    for stage in [s for s in all_stages() if not s["is_terminal"]][5:]:
        delete_stage(stage["id"], admin_user)
    row = create_stage(dict(WRITES["stage"]), admin_user)
    assert set(CONTRACT["stage"]) == set(row)
    assert _stored(WRITES["stage"], row) == WRITES["stage"]


def test_tier_and_bonus(admin_user):
    delete_tier(all_tiers()[-1]["id"], admin_user)  # a fresh database starts at both limits
    delete_bonus([b for b in all_bonuses() if b["type"] == "cash"][-1]["id"], admin_user)
    for name, create in (("tier", create_tier), ("bonus", create_bonus)):
        row = create(dict(WRITES[name]), admin_user)
        assert set(CONTRACT[name]) == set(row)
        assert _stored(WRITES[name], row) == WRITES[name]


def test_fields(admin_user):
    for name, module in (("lead_field", lead_fields), ("registration_field", registration_fields)):
        row = module.create_field(dict(WRITES[name]), admin_user)
        assert set(CONTRACT[name]) == set(row)
        assert _stored(WRITES[name], row) == WRITES[name]


def test_block(admin_user):
    listed = {row["id"]: row for row in blocks.list_blocks()}[CONTRACT["block"]["id"]]
    assert set(CONTRACT["block"]) == set(listed)
    assert set(CONTRACT["block"]["config"]) == set(listed["config"])
    assert CONTRACT["block"]["config_fields"][0].keys() == listed["config_fields"][0].keys()
    status, data = blocks.handle_update(None, admin_user, listed["id"], WRITES["block"])
    assert (status, data["block"]["config"]) == (200, WRITES["block"]["config"])
    status, data = blocks.handle_run(None, admin_user, listed["id"])
    assert status == 200
    assert set(CONTRACT["block_run"]["result"]) == set(data["result"])
