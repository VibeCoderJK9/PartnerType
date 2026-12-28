"""Steps of a lead's life for tests: each one reads the current version first, like the screens do."""
import uuid

from api import leads
from api.db import get_conn


def _envelope(lead_id):
    conn = get_conn()
    try:
        row = conn.execute("SELECT revision FROM leads WHERE id = ?", (lead_id,)).fetchone()
    finally:
        conn.close()
    return {"expected_revision": row["revision"], "operation_id": uuid.uuid4().hex}


def stage(kind):
    """The key of the first stage of this kind: "progress", "win" or "lose"."""
    return next(one["key"] for one in leads.lead_stages.get_all() if one["kind"] == kind)


def decide(lead_id, actor, action, message=None):
    return leads.apply_registration_action(lead_id, actor, action, message, **_envelope(lead_id))


def close_as_partner(lead_id, partner, kind):
    return leads.move_partner_lead(lead_id, partner, {
        "target_stage": stage(kind), "confirmed_terminal": True, **_envelope(lead_id)})


def reopen(lead_id, admin, reason):
    return leads.reopen_lead(lead_id, admin, stage("progress"), reason=reason, confirmed=True, **_envelope(lead_id))
