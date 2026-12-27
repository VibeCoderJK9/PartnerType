"""The panel's screen tests run on contracts/panel_figures.json. These tests
keep that file honest: every key in it is a key the API really returns."""
import json
from pathlib import Path

from api.db import get_conn
from api.payouts import (
    attach_pipeline_forecast,
    get_evidence,
    get_outstanding_summary,
    get_partner_earnings,
    get_partner_history,
    record_payout,
)
from api.stats import get_admin_stats

CONTRACT = json.loads(
    (Path(__file__).parents[1] / "contracts" / "panel_figures.json").read_text("utf-8")
)


def _won_lead(partner, lead_id, won_at):
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO leads (id, partner_id, client_name, client_email, company, "
            "registration_status, status, value, commission, won_at, created_at, "
            "win_confirmed_at) VALUES (?, ?, 'Klient', 'k@example.test', 'Firma', "
            "'accepted', 'won', 10000, 700, ?, ?, ?)",
            (lead_id, partner["id"], won_at, won_at, won_at),
        )
        conn.commit()
    finally:
        conn.close()


def _pay_one_and_leave_one(partner, admin):
    _won_lead(partner, "LD-C1", "2026-02-10T00:00:00")
    _won_lead(partner, "LD-C2", "2026-03-10T00:00:00")
    record_payout(
        {"partner_id": partner["id"], "period_type": "month", "period_key": "2026-02"}, admin
    )


def test_admin_stats_keys(partner_user, admin_user):
    _pay_one_and_leave_one(partner_user, admin_user)
    stats = get_admin_stats()
    expected = CONTRACT["admin_stats"]
    assert set(expected) == set(stats)
    assert set(expected["channel"]) == set(stats["channel"])
    assert set(expected["partner_ranking"][0]) == set(stats["partner_ranking"][0])
    stage = next(row for row in stats["pipeline_dist"] if "kind" in row)
    assert set(expected["pipeline_dist"][0]) == set(stage)


def test_partner_earnings_keys(partner_user, admin_user):
    _pay_one_and_leave_one(partner_user, admin_user)
    earnings = attach_pipeline_forecast(get_partner_earnings(partner_user["id"]), [])
    expected = CONTRACT["partner_earnings"]
    assert set(expected) == set(earnings)
    assert set(expected["totals"]) == set(earnings["totals"])
    assert set(expected["payouts"][0]) == set(earnings["payouts"][0])


def test_settlement_keys(partner_user, admin_user):
    _pay_one_and_leave_one(partner_user, admin_user)
    owed = get_outstanding_summary()[0]
    assert set(CONTRACT["outstanding_partner"]) == set(owed)
    assert set(CONTRACT["outstanding_partner"]["months"][0]) == set(owed["months"][0])
    evidence = get_evidence()
    assert set(CONTRACT["evidence"]) == set(evidence)
    assert set(CONTRACT["evidence"]["entries"][0]) == set(evidence["entries"][0])
    assert set(CONTRACT["evidence"]["payouts"][0]) == set(evidence["payouts"][0])
    history = get_partner_history(partner_user["id"])
    assert set(CONTRACT["partner_history"]) == set(history)
    assert set(CONTRACT["partner_history"]["payouts"][0]) == set(history["payouts"][0])
