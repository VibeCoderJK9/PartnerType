"""Outgoing webhooks: the outbox, its database guarantees and the events the domain writes."""
from datetime import datetime, timedelta, timezone
import json
import logging
import re
import socket
import time
import types
from unittest.mock import MagicMock, patch

import pytest
from psycopg import errors

from api import affiliate, lead_fields, leads, payouts, users, webhooks
from api.agent_actions import confirm_action
from api.agent_tools import execute_tool
from api.db import get_conn
from api.postgres import IntegrityError, user_context
from api.tests.integration.affiliate_helpers import (
    ORDER, click_for, client, enable, flag_order, link_for, login, post_webhook,
    set_affiliate_settings,
)
from api.tests.integration.conftest import lead_payload
from api.tests.integration.webhook_helpers import endpoint_for, outbox, recording_sender


ENVELOPE_KEYS = {"api_version", "created", "data", "id", "type"}

ORDER_LIFECYCLE_EVENTS = (
    "affiliate.conversion_rejected",
    "affiliate.conversion_refunded",
    "affiliate.conversion_flagged",
)

ACCEPTED_EVENTS = (
    "lead.created",
    "lead.stage_changed",
    "lead.won",
    "lead.lost",
    "affiliate.conversion_created",
    "affiliate.conversion_approved",
    "affiliate.conversion_reversed",
    "affiliate.conversion_rejected",
    "affiliate.conversion_refunded",
    "affiliate.conversion_flagged",
    "payout.paid",
    "partner.activated",
)

EXPECTED_KEYS = {
    "lead.created": {
        "lead_id", "partner_id", "stage", "registration_status",
        "source", "value", "currency", "product_id",
    },
    "lead.stage_changed": {
        "lead_id", "partner_id", "from_stage", "to_stage", "kind", "source",
    },
    "lead.won": {
        "lead_id", "partner_id", "stage", "value", "commission", "currency", "source",
    },
    "lead.lost": {
        "lead_id", "partner_id", "stage", "value", "currency", "source",
    },
    "affiliate.conversion_created": {
        "conversion_id", "status", "partner_id", "amount", "currency",
        "is_renewal", "source", "attribution", "order_id",
    },
    "affiliate.conversion_approved": {
        "conversion_id", "partner_id", "lead_id", "amount", "currency",
        "commission", "is_renewal", "order_id", "automatic",
    },
    "affiliate.conversion_reversed": {
        "conversion_id", "partner_id", "lead_id", "amount", "currency",
        "commission", "order_id",
    },
    "affiliate.conversion_rejected": {
        "conversion_id", "status", "previous_status", "partner_id",
        "amount", "currency", "order_id",
    },
    "affiliate.conversion_refunded": {
        "conversion_id", "status", "partner_id", "lead_id", "amount",
        "refunded_amount", "currency", "is_renewal", "order_id",
    },
    "affiliate.conversion_flagged": {
        "conversion_id", "status", "partner_id", "amount", "currency",
        "is_renewal", "source", "attribution", "order_id",
    },
    "payout.paid": {
        "payout_id", "partner_id", "period_type", "period_key",
        "amount", "currency", "lead_count",
    },
    "partner.activated": {
        "partner_id",
    },
}


def _insert_event(conn, event_id=None, event_type="lead.created", body="{}"):
    event_id = event_id or ("evt_" + "0" * 32)
    conn.execute(
        "INSERT INTO webhook_events (id, type, body) VALUES (?, ?, ?)",
        (event_id, event_type, body),
    )
    return event_id


def _insert_endpoint(conn, *, url="https://hooks.example.test/in", events=None,
                     description="", disabled_reason=None):
    events = ["lead.created"] if events is None else list(events)
    return conn.execute(
        """INSERT INTO webhook_endpoints
               (url, description, events, secret_ciphertext, secret_fingerprint, disabled_reason)
           VALUES (?, ?, ?, 'cipher', 'ptwh_1234567', ?)
           RETURNING id""",
        (url, description, events, disabled_reason),
    ).fetchone()["id"]


def _insert_delivery(conn, event_id, endpoint_id, *, status="pending", last_error=None):
    return conn.execute(
        """INSERT INTO webhook_deliveries
               (event_id, endpoint_id, status, next_attempt_at, last_error)
           VALUES (?, ?, ?, now(), ?)
           RETURNING id""",
        (event_id, endpoint_id, status, last_error),
    ).fetchone()["id"]


@pytest.mark.parametrize("bad_id", [
    "bad",
    "evt_123",
    "evt_" + "g" * 32,
    "evt_" + "A" * 32,
    "evt_" + "0" * 31,
    "evt_" + "0" * 33,
])
def test_event_id_must_match_evt_prefix_and_32_hex_chars(bad_id):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_event(conn, event_id=bad_id)
    assert exc.value.diag.constraint_name == "webhook_events_id_check"


def test_event_body_length_is_capped_at_16384_chars():
    with get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "1" * 32, body="x" * 16384)
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "2" * 32, body="x" * 16385)
    assert exc.value.diag.constraint_name == "webhook_events_body_check"


@pytest.mark.parametrize("bad_type", [
    "lead.deleted", "payout.reversed", "", "affiliate.conversion_paid",
])
def test_event_type_must_be_a_known_event_or_the_test_event(bad_type):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "3" * 32, event_type=bad_type)
    assert exc.value.diag.constraint_name == "webhook_events_type_check"


def test_webhook_test_is_an_accepted_event_type():
    with get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "4" * 32, event_type="webhook.test")


@pytest.mark.parametrize("event_type", ORDER_LIFECYCLE_EVENTS)
def test_each_order_lifecycle_event_type_is_accepted(event_type):
    with get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "5" * 32, event_type=event_type)


@pytest.mark.parametrize("bad_events", [
    [],
    ["lead.deleted"],
    ["webhook.test"],
    list(ACCEPTED_EVENTS) + ["extra.event"],
    list(ACCEPTED_EVENTS) + ["lead.created"],
])
def test_endpoint_events_must_be_one_to_twelve_known_names(bad_events):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_endpoint(conn, events=bad_events)
    assert exc.value.diag.constraint_name == "webhook_endpoints_events_check"


def test_an_endpoint_may_listen_to_all_twelve_events():
    with get_conn() as conn:
        endpoint_id = _insert_endpoint(conn, events=ACCEPTED_EVENTS)
        row = conn.execute(
            "SELECT events FROM webhook_endpoints WHERE id = ?", (endpoint_id,),
        ).fetchone()
    assert row["events"] == list(ACCEPTED_EVENTS)


@pytest.mark.parametrize("bad_url", [
    "https://a.b",
    "https://hooks.example.test/" + "a" * 474,
])
def test_endpoint_url_length_must_be_between_12_and_500_chars(bad_url):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_endpoint(conn, url=bad_url)
    assert exc.value.diag.constraint_name == "webhook_endpoints_url_check"


def test_endpoint_description_is_capped_at_100_chars():
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_endpoint(conn, description="d" * 101)
    assert exc.value.diag.constraint_name == "webhook_endpoints_description_check"


def test_endpoint_disabled_reason_allows_only_failing():
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_endpoint(conn, disabled_reason="manual")
    assert exc.value.diag.constraint_name == "webhook_endpoints_disabled_reason_check"


def test_delivery_status_must_be_in_the_allowed_list():
    ep = endpoint_for()
    with get_conn() as conn:
        event_id = _insert_event(conn, event_id="evt_" + "5" * 32)
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_delivery(conn, event_id, ep["id"], status="queued")
    assert exc.value.diag.constraint_name == "webhook_deliveries_status_check"


def test_delivery_last_error_must_be_in_the_allowed_list():
    ep = endpoint_for()
    with get_conn() as conn:
        event_id = _insert_event(conn, event_id="evt_" + "6" * 32)
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_delivery(conn, event_id, ep["id"], last_error="ConnectionRefusedError")
    assert exc.value.diag.constraint_name == "webhook_deliveries_last_error_check"


def test_second_delivery_for_same_event_and_endpoint_is_refused():
    ep = endpoint_for()
    with get_conn() as conn:
        event_id = _insert_event(conn, event_id="evt_" + "7" * 32)
        _insert_delivery(conn, event_id, ep["id"])
    with pytest.raises(IntegrityError) as exc, get_conn() as conn:
        _insert_delivery(conn, event_id, ep["id"])
    assert exc.value.diag.constraint_name == "webhook_deliveries_event_id_endpoint_id_key"


def test_deleting_an_endpoint_cascades_to_its_deliveries():
    ep = endpoint_for()
    with get_conn() as conn:
        event_id = _insert_event(conn, event_id="evt_" + "8" * 32)
        delivery_id = _insert_delivery(conn, event_id, ep["id"])
        conn.execute("DELETE FROM webhook_endpoints WHERE id = ?", (ep["id"],))
        assert conn.execute(
            "SELECT count(*) FROM webhook_deliveries WHERE id = ?", (delivery_id,)
        ).fetchone()[0] == 0
        assert conn.execute(
            "SELECT count(*) FROM webhook_events WHERE id = ?", (event_id,)
        ).fetchone()[0] == 1


def test_deleting_an_event_cascades_to_its_deliveries():
    ep = endpoint_for()
    with get_conn() as conn:
        event_id = _insert_event(conn, event_id="evt_" + "9" * 32)
        delivery_id = _insert_delivery(conn, event_id, ep["id"])
        conn.execute("DELETE FROM webhook_events WHERE id = ?", (event_id,))
        assert conn.execute(
            "SELECT count(*) FROM webhook_deliveries WHERE id = ?", (delivery_id,)
        ).fetchone()[0] == 0
        assert conn.execute(
            "SELECT count(*) FROM webhook_endpoints WHERE id = ?", (ep["id"],)
        ).fetchone()[0] == 1


# ─── OUTBOX GUARANTEES ───────────────────────────────────────────────────────

def _lead_payload(suffix="1"):
    return {
        "client_name": f"Client {suffix}",
        "client_email": f"client{suffix}@test.pl",
        "company": f"Co {suffix}",
        "value": 5000,
    }


def test_the_outbox_writes_only_what_an_enabled_endpoint_wants(partner_user):
    leads.create_lead(partner_user, _lead_payload("none"))
    assert outbox() == []

    endpoint_for(events=("lead.created",), enabled=False)
    leads.create_lead(partner_user, _lead_payload("disabled"))
    assert outbox() == []

    endpoint_for(events=("payout.paid",), enabled=True)
    leads.create_lead(partner_user, _lead_payload("other"))
    assert outbox() == []

    built = []
    with get_conn() as conn:
        webhooks.emit(conn, ("lead.created",), lambda _c: built.append(1) or [])
    assert built == []

    endpoint_for(events=("lead.created",), enabled=True)
    leads.create_lead(partner_user, _lead_payload("enabled"))
    events = outbox()
    assert len(events) == 1
    assert events[0]["type"] == "lead.created"


def test_the_outbox_isolates_a_failing_enqueue_and_logs_the_type_only(caplog):
    endpoint_for(events=("lead.created",), enabled=True)
    with caplog.at_level(logging.WARNING, logger="api.webhooks"):
        with get_conn() as conn:
            conn.begin()
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('outbox_isolation', 'kept')"
            )
            webhooks.enqueue(conn, "lead.created", {"blob": "a" * 20000})
            conn.commit()

    with get_conn() as conn:
        row = conn.execute(
            "SELECT value FROM settings WHERE key = 'outbox_isolation'"
        ).fetchone()
    assert row["value"] == "kept"
    assert outbox() == []

    records = [r for r in caplog.records if r.name == "api.webhooks"]
    assert len(records) == 1
    assert records[0].getMessage() == "webhook_enqueue_failed type=CheckViolation"
    assert all("aaaa" not in r.getMessage() for r in caplog.records)


def test_the_outbox_isolates_a_raising_builder_and_logs_the_type_only(caplog):
    endpoint_for(events=("lead.created",), enabled=True)

    def broken_builder(_conn):
        raise RuntimeError("Zofia Prywatna")

    with caplog.at_level(logging.WARNING, logger="api.webhooks"):
        with get_conn() as conn:
            conn.begin()
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('outbox_builder', 'kept')"
            )
            webhooks.emit(conn, ("lead.created",), broken_builder)
            conn.commit()

    with get_conn() as conn:
        row = conn.execute(
            "SELECT value FROM settings WHERE key = 'outbox_builder'"
        ).fetchone()
    assert row["value"] == "kept"
    assert outbox() == []

    records = [r for r in caplog.records if r.name == "api.webhooks"]
    assert len(records) == 1
    assert records[0].getMessage() == "webhook_enqueue_failed type=RuntimeError"
    assert all("Zofia" not in r.getMessage() for r in caplog.records)


def test_the_outbox_rolls_back_with_its_write(partner_user):
    endpoint_for(events=("lead.created",), enabled=True)
    clean = leads._validate_lead_create(_lead_payload("rollback"))
    clean.pop("lead_field_values", None)
    clean.pop("lead_fields_version", None)

    conn = get_conn()
    try:
        conn.begin()
        new_id, _ = leads._insert_lead_in_transaction(
            conn,
            clean,
            owner_id=partner_user["id"],
            prepared_field_values={},
            status=None,
            registration_status="pending",
        )
        webhooks.on_lead_created(conn, new_id)
        assert conn.execute("SELECT count(*) FROM webhook_events").fetchone()[0] == 1
        conn.rollback()
    finally:
        conn.close()

    assert outbox() == []
    with get_conn() as conn:
        assert conn.execute(
            "SELECT count(*) FROM leads WHERE id = ?", (new_id,)
        ).fetchone()[0] == 0


def test_each_order_lifecycle_event_is_stored_through_the_outbox(caplog):
    caplog.set_level(logging.WARNING, logger="api.webhooks")
    endpoint_for(events=ORDER_LIFECYCLE_EVENTS, enabled=True)
    for name in ORDER_LIFECYCLE_EVENTS:
        with get_conn() as conn:
            webhooks.enqueue(conn, name, {"conversion_id": 1})
            conn.commit()

    assert [event["type"] for event in outbox()] == list(ORDER_LIFECYCLE_EVENTS)
    assert not [
        record for record in caplog.records
        if record.name == "api.webhooks"
        and record.getMessage().startswith("webhook_enqueue_failed")
    ]


def test_the_outbox_opens_a_transaction_when_none_is_open():
    endpoint_for(events=("lead.created",), enabled=True)
    conn = get_conn()
    try:
        assert not conn.in_transaction
        webhooks.enqueue(conn, "lead.created", {"lead_id": "LD-IDLE"})
        assert conn.in_transaction
        conn.commit()
    finally:
        conn.close()

    events = outbox()
    assert len(events) == 1
    assert events[0]["type"] == "lead.created"


def test_a_partners_write_appends_to_the_outbox(partner_user):
    endpoint_for(events=("lead.created",), enabled=True)
    with user_context(partner_user):
        lead = leads.create_lead(partner_user, _lead_payload("partner"))

    events = outbox()
    assert len(events) == 1
    assert events[0]["type"] == "lead.created"
    assert lead["id"] in events[0]["body"]


# ─── DOMAIN EVENTS ───────────────────────────────────────────────────────────

_MONEY_RE = re.compile(r"^-?\d+\.\d{2}$")


def _stage_key(kind):
    with get_conn() as conn:
        row = conn.execute(
            """SELECT key FROM lead_stages
                WHERE kind = ? AND active = 1
                ORDER BY sort_order ASC, id ASC LIMIT 1""",
            (kind,),
        ).fetchone()
    assert row is not None, f"no active stage of kind {kind}"
    return row["key"]


def _lead_revision(lead_id):
    with get_conn() as conn:
        return conn.execute(
            "SELECT revision FROM leads WHERE id = ?", (lead_id,),
        ).fetchone()["revision"]


def _accept_lead(call_api, admin_token, lead_id, operation_id=None):
    return call_api(
        "POST",
        f"/api/leads/{lead_id}/registration",
        token=admin_token,
        body={
            "action": "accept",
            "expected_revision": _lead_revision(lead_id),
            "operation_id": operation_id or f"op-accept-{lead_id}",
        },
    )


def _assert_event(event_row):
    parsed = json.loads(event_row["body"])
    assert set(parsed.keys()) == ENVELOPE_KEYS
    assert parsed["id"] == event_row["id"]
    assert parsed["type"] == event_row["type"]
    assert parsed["api_version"] == 1
    assert set(parsed["data"].keys()) == EXPECTED_KEYS[event_row["type"]]
    return parsed["data"]


def test_accepting_and_winning_a_lead_delivers_stage_changed_and_won(
    call_api, admin_user, sample_lead,
):
    endpoint_for(
        events=("lead.stage_changed", "lead.won", "lead.lost"),
        enabled=True,
    )
    admin_token = login(call_api, admin_user)
    first_progress = _stage_key("progress")
    first_win = _stage_key("win")

    status, body = _accept_lead(call_api, admin_token, sample_lead["id"])
    assert status == 200, body

    after_accept = outbox()
    assert [e["type"] for e in after_accept] == ["lead.stage_changed"]
    accept_data = _assert_event(after_accept[0])
    assert accept_data == {
        "lead_id": sample_lead["id"],
        "partner_id": sample_lead["partner_id"],
        "from_stage": None,
        "to_stage": first_progress,
        "kind": "progress",
        "source": "partner",
    }

    status, body = call_api(
        "PATCH",
        f"/api/leads/{sample_lead['id']}",
        token=admin_token,
        body={"status": first_win},
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "lead.stage_changed",
        "lead.stage_changed",
        "lead.won",
    ]
    win_stage_data = _assert_event(stored[1])
    assert win_stage_data == {
        "lead_id": sample_lead["id"],
        "partner_id": sample_lead["partner_id"],
        "from_stage": first_progress,
        "to_stage": first_win,
        "kind": "win",
        "source": "partner",
    }
    won_data = _assert_event(stored[2])
    assert won_data["lead_id"] == sample_lead["id"]
    assert won_data["partner_id"] == sample_lead["partner_id"]
    assert won_data["stage"] == first_win
    assert _MONEY_RE.match(won_data["value"])
    assert won_data["commission"] is None or _MONEY_RE.match(won_data["commission"])
    assert won_data["currency"] == "PLN"
    assert won_data["source"] == "partner"

    send_fn, calls = recording_sender()
    summary = webhooks.tick(send=send_fn)
    assert summary["delivered"] == 3
    assert summary["failed"] == 0
    assert len(calls) == 3
    assert {c["body"].decode("utf-8") for c in calls} == {e["body"] for e in stored}


def test_moving_an_accepted_lead_to_a_lose_stage_emits_stage_changed_and_lost(
    call_api, admin_user, partner_user,
):
    lead = leads.create_lead(partner_user, _lead_payload("lose"))
    endpoint_for(
        events=("lead.stage_changed", "lead.won", "lead.lost"),
        enabled=True,
    )
    admin_token = login(call_api, admin_user)
    first_progress = _stage_key("progress")
    first_lose = _stage_key("lose")

    status, body = _accept_lead(call_api, admin_token, lead["id"])
    assert status == 200, body

    status, body = call_api(
        "PATCH",
        f"/api/leads/{lead['id']}",
        token=admin_token,
        body={"status": first_lose},
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "lead.stage_changed",
        "lead.stage_changed",
        "lead.lost",
    ]
    lose_stage_data = _assert_event(stored[1])
    assert lose_stage_data == {
        "lead_id": lead["id"],
        "partner_id": partner_user["id"],
        "from_stage": first_progress,
        "to_stage": first_lose,
        "kind": "lose",
        "source": "partner",
    }
    lost_data = _assert_event(stored[2])
    assert lost_data == {
        "lead_id": lead["id"],
        "partner_id": partner_user["id"],
        "stage": first_lose,
        "value": "5000.00",
        "currency": "PLN",
        "source": "partner",
    }


def _progress_stages():
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT key FROM lead_stages
                WHERE kind = 'progress' AND active = 1
                ORDER BY sort_order ASC, id ASC"""
        ).fetchall()
    return [row["key"] for row in rows]


def _days_ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _backdate_conversion(conversion_id, days):
    with get_conn() as conn:
        conn.execute(
            "UPDATE affiliate_conversions SET received_at = now() - make_interval(days => ?) WHERE id = ?",
            (days, conversion_id),
        )


def _post_stripe_event(secret, event):
    body = json.dumps(event).encode("utf-8")
    header = affiliate.sign(secret, body, int(time.time()))
    return client().post(
        "/api/affiliate/stripe",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Stripe-Signature": header + ",v0=ignored",
        },
    )


def _stripe_checkout_session(ref=None, session_id="cs_wh_1", total=24600, tax=4600, currency="pln"):
    return {
        "id": f"evt_{session_id}",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": session_id,
                "object": "checkout.session",
                "client_reference_id": ref,
                "metadata": {},
                "amount_total": total,
                "total_details": {"amount_tax": tax},
                "currency": currency,
                "payment_intent": f"pi_{session_id}",
                "payment_status": "paid",
                "created": int(time.time()) - 60,
                "customer_details": {"email": "buyer@example.test", "name": "Buyer Example"},
            }
        },
    }


def test_assigning_a_lead_emits_lead_created_and_stage_changed(
    call_api, admin_user, partner_user,
):
    endpoint_for(events=webhooks.EVENTS, enabled=True)
    admin_token = login(call_api, admin_user)
    first_progress = _stage_key("progress")

    payload = lead_payload(
        client_name="Klient Przypisany",
        client_email="klient.przypisany@test.pl",
        company="Firma Przypisana",
        nip="5252248481",
        website="klient-przypisany.pl",
    )
    payload.update({
        "partner_id": partner_user["id"],
        "schema_revision": lead_fields.schema_version(),
        "confirm_accept": True,
        "operation_id": "op-assign-wh-1",
    })
    status, body = call_api("POST", "/api/leads/assign", token=admin_token, body=payload)
    assert status == 201, body
    lead_id = body["lead"]["id"]

    stored = outbox()
    assert [e["type"] for e in stored] == ["lead.created", "lead.stage_changed"]
    created_data = _assert_event(stored[0])
    assert created_data == {
        "lead_id": lead_id,
        "partner_id": partner_user["id"],
        "stage": first_progress,
        "registration_status": "accepted",
        "source": "partner",
        "value": "10000.00",
        "currency": "PLN",
        "product_id": 1,
    }
    stage_data = _assert_event(stored[1])
    assert stage_data == {
        "lead_id": lead_id,
        "partner_id": partner_user["id"],
        "from_stage": None,
        "to_stage": first_progress,
        "kind": "progress",
        "source": "partner",
    }

    status, replay = call_api("POST", "/api/leads/assign", token=admin_token, body=payload)
    assert status == 201, replay
    assert len(outbox()) == 2


def test_partner_stage_move_emits_stage_changed_from_partner_context(
    call_api, admin_user, partner_user, sample_lead,
):
    admin_token = login(call_api, admin_user)
    partner_token = login(call_api, partner_user)
    progress = _progress_stages()
    assert len(progress) >= 2
    first_progress, second_progress = progress[0], progress[1]

    status, body = _accept_lead(call_api, admin_token, sample_lead["id"])
    assert status == 200, body

    endpoint_for(events=("lead.stage_changed",), enabled=True)

    status, body = call_api(
        "PATCH",
        f"/api/leads/{sample_lead['id']}/stage",
        token=partner_token,
        body={
            "target_stage": second_progress,
            "expected_revision": _lead_revision(sample_lead["id"]),
            "operation_id": "op-partner-move-1",
        },
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == ["lead.stage_changed"]
    assert _assert_event(stored[0]) == {
        "lead_id": sample_lead["id"],
        "partner_id": partner_user["id"],
        "from_stage": first_progress,
        "to_stage": second_progress,
        "kind": "progress",
        "source": "partner",
    }


def test_bulk_accept_emits_stage_changed_per_lead(call_api, admin_user, partner_user):
    lead_a = leads.create_lead(partner_user, _lead_payload("bulk-a"))
    lead_b = leads.create_lead(partner_user, _lead_payload("bulk-b"))
    admin_token = login(call_api, admin_user)
    first_progress = _stage_key("progress")

    endpoint_for(events=("lead.stage_changed",), enabled=True)

    status, body = call_api(
        "POST",
        "/api/leads/bulk",
        token=admin_token,
        body={
            "action": "accept",
            "items": [
                {
                    "id": lead_a["id"],
                    "expected_revision": _lead_revision(lead_a["id"]),
                    "operation_id": f"op-bulk-{lead_a['id']}",
                },
                {
                    "id": lead_b["id"],
                    "expected_revision": _lead_revision(lead_b["id"]),
                    "operation_id": f"op-bulk-{lead_b['id']}",
                },
            ],
        },
    )
    assert status == 200, body
    assert body["error"] == []

    stored = outbox()
    assert [e["type"] for e in stored] == ["lead.stage_changed", "lead.stage_changed"]
    emitted_by_lead = {
        _assert_event(e)["lead_id"]: _assert_event(e) for e in stored
    }
    assert set(emitted_by_lead.keys()) == {lead_a["id"], lead_b["id"]}
    for lead_id, data in emitted_by_lead.items():
        assert data == {
            "lead_id": lead_id,
            "partner_id": partner_user["id"],
            "from_stage": None,
            "to_stage": first_progress,
            "kind": "progress",
            "source": "partner",
        }


def test_reopening_a_won_lead_emits_stage_changed_only(
    call_api, admin_user, sample_lead,
):
    admin_token = login(call_api, admin_user)
    first_progress = _stage_key("progress")
    first_win = _stage_key("win")

    assert _accept_lead(call_api, admin_token, sample_lead["id"])[0] == 200
    status, body = call_api(
        "PATCH",
        f"/api/leads/{sample_lead['id']}",
        token=admin_token,
        body={"status": first_win},
    )
    assert status == 200, body
    status, body = call_api(
        "POST",
        f"/api/leads/{sample_lead['id']}/reopen-eligibility",
        token=admin_token,
        body={
            "result": "unpaid",
            "reason": "Zweryfikowano brak rozliczenia",
            "confirmed": True,
            "expected_revision": _lead_revision(sample_lead["id"]),
            "operation_id": "op-review-reopen-wh",
        },
    )
    assert status == 200, body

    endpoint_for(events=("lead.stage_changed", "lead.won", "lead.lost"), enabled=True)

    status, body = call_api(
        "POST",
        f"/api/leads/{sample_lead['id']}/reopen",
        token=admin_token,
        body={
            "target_stage": first_progress,
            "reason": "Korekta etapu",
            "confirmed": True,
            "expected_revision": _lead_revision(sample_lead["id"]),
            "operation_id": "op-reopen-wh",
        },
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == ["lead.stage_changed"]
    assert _assert_event(stored[0]) == {
        "lead_id": sample_lead["id"],
        "partner_id": sample_lead["partner_id"],
        "from_stage": first_win,
        "to_stage": first_progress,
        "kind": "progress",
        "source": "partner",
    }


def test_ai_confirmed_stage_change_emits_stage_changed(
    call_api, admin_user, sample_lead,
):
    admin_token = login(call_api, admin_user)
    progress = _progress_stages()
    assert len(progress) >= 2
    first_progress, second_progress = progress[0], progress[1]

    assert _accept_lead(call_api, admin_token, sample_lead["id"])[0] == 200
    endpoint_for(events=("lead.stage_changed",), enabled=True)

    prepared = execute_tool(
        admin_user,
        "prepare_update_lead_status",
        {"lead_id": sample_lead["id"], "new_status": second_progress},
    )
    assert prepared["action"] is not None
    assert outbox() == []

    confirm_action(admin_user, prepared["action"]["id"])

    stored = outbox()
    assert [e["type"] for e in stored] == ["lead.stage_changed"]
    assert _assert_event(stored[0]) == {
        "lead_id": sample_lead["id"],
        "partner_id": sample_lead["partner_id"],
        "from_stage": first_progress,
        "to_stage": second_progress,
        "kind": "progress",
        "source": "partner",
    }


def test_non_stage_writes_and_replays_emit_no_stage_changed(
    call_api, admin_user, partner_user,
):
    lead_reject = leads.create_lead(partner_user, _lead_payload("reject"))
    lead_info = leads.create_lead(partner_user, _lead_payload("info"))
    lead_patch = leads.create_lead(partner_user, _lead_payload("patch"))
    admin_token = login(call_api, admin_user)
    progress = _progress_stages()
    assert len(progress) >= 2
    second_progress = progress[1]

    assert _accept_lead(call_api, admin_token, lead_patch["id"])[0] == 200
    endpoint_for(events=("lead.stage_changed", "lead.won", "lead.lost"), enabled=True)

    status, body = call_api(
        "POST",
        f"/api/leads/{lead_reject['id']}/registration",
        token=admin_token,
        body={
            "action": "reject",
            "message": "Brak dopasowania.",
            "expected_revision": _lead_revision(lead_reject["id"]),
            "operation_id": "op-reject-wh",
        },
    )
    assert status == 200, body

    status, body = call_api(
        "POST",
        f"/api/leads/{lead_info['id']}/registration",
        token=admin_token,
        body={
            "action": "request_info",
            "message": "Uzupełnij zakres projektu.",
            "expected_revision": _lead_revision(lead_info["id"]),
            "operation_id": "op-info-wh",
        },
    )
    assert status == 200, body

    status, body = call_api(
        "PATCH",
        f"/api/leads/{lead_patch['id']}",
        token=admin_token,
        body={"value": 12500},
    )
    assert status == 200, body
    assert outbox() == []

    rev_before = _lead_revision(lead_patch["id"])
    move_body = {
        "status": second_progress,
        "expected_revision": rev_before,
        "operation_id": "op-replay-patch-1",
    }
    status, body = call_api(
        "PATCH", f"/api/leads/{lead_patch['id']}", token=admin_token, body=move_body,
    )
    assert status == 200, body
    assert len(outbox()) == 1

    status, replay_body = call_api(
        "PATCH", f"/api/leads/{lead_patch['id']}", token=admin_token, body=move_body,
    )
    assert status == 200, replay_body
    assert len(outbox()) == 1


def test_shop_orders_emit_conversion_created_once_across_webhook_and_stripe(
    call_api, admin_user, partner_user,
):
    secret = enable(admin_user)
    stripe_secret = "whsec_" + "test" * 7
    status, body = call_api(
        "PUT",
        "/api/affiliate/stripe-secret",
        token=login(call_api, admin_user),
        body={"secret": stripe_secret},
    )
    assert status == 200, body

    link = link_for(partner_user)
    endpoint_for(events=("affiliate.conversion_created",), enabled=True)

    attributed_payload = {**ORDER, "order_id": "ORD-ATTR-1", "ref": link["code"]}
    first_resp = post_webhook(secret, attributed_payload)
    assert first_resp.status_code == 200
    first_id = first_resp.get_json()["conversion_id"]

    retry_resp = post_webhook(secret, attributed_payload)
    assert retry_resp.status_code == 200

    unattributed_resp = post_webhook(secret, {**ORDER, "order_id": "ORD-UNATTR-1"})
    assert unattributed_resp.status_code == 200
    unattributed_id = unattributed_resp.get_json()["conversion_id"]

    stripe_event = _stripe_checkout_session(ref=link["code"], session_id="cs_wh_order_1")
    stripe_resp = _post_stripe_event(stripe_secret, stripe_event)
    assert stripe_resp.status_code == 200
    stripe_id = stripe_resp.get_json()["conversion_id"]
    assert _post_stripe_event(stripe_secret, stripe_event).status_code == 200

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "affiliate.conversion_created",
        "affiliate.conversion_created",
        "affiliate.conversion_created",
    ]
    assert _assert_event(stored[0]) == {
        "conversion_id": first_id,
        "status": "pending",
        "partner_id": partner_user["id"],
        "amount": "1000.00",
        "currency": "PLN",
        "is_renewal": False,
        "source": "webhook",
        "attribution": "link",
        "order_id": "ORD-ATTR-1",
    }
    assert _assert_event(stored[1]) == {
        "conversion_id": unattributed_id,
        "status": "unattributed",
        "partner_id": None,
        "amount": "1000.00",
        "currency": "PLN",
        "is_renewal": False,
        "source": "webhook",
        "attribution": None,
        "order_id": "ORD-UNATTR-1",
    }
    assert _assert_event(stored[2]) == {
        "conversion_id": stripe_id,
        "status": "pending",
        "partner_id": partner_user["id"],
        "amount": "200.00",
        "currency": "PLN",
        "is_renewal": False,
        "source": "stripe",
        "attribution": "link",
        "order_id": "cs_wh_order_1",
    }


def test_approving_and_auto_approving_orders_emit_lead_events_and_conversion_approved(
    call_api, admin_user, partner_user,
):
    secret = enable(admin_user)
    set_affiliate_settings(auto_approve="1", auto_approve_days="14")
    link = link_for(partner_user)
    first_win = _stage_key("win")

    manual_id = post_webhook(
        secret, {**ORDER, "order_id": "ORD-MAN-1", "ref": link["code"]},
    ).get_json()["conversion_id"]
    auto_id = post_webhook(
        secret,
        {**ORDER, "order_id": "ORD-AUTO-1", "ref": link["code"], "occurred_at": _days_ago(20)},
    ).get_json()["conversion_id"]
    _backdate_conversion(auto_id, 20)

    endpoint_for(events=webhooks.EVENTS, enabled=True)

    status, body = call_api(
        "POST",
        "/api/affiliate/conversions/approve",
        token=login(call_api, admin_user),
        body={"ids": [manual_id]},
    )
    assert status == 200, body
    manual_lead_id = body["results"][0]["lead_id"]

    after_manual = outbox()
    assert [e["type"] for e in after_manual] == [
        "lead.created",
        "lead.stage_changed",
        "lead.won",
        "affiliate.conversion_approved",
    ]
    assert _assert_event(after_manual[0]) == {
        "lead_id": manual_lead_id,
        "partner_id": partner_user["id"],
        "stage": first_win,
        "registration_status": "accepted",
        "source": "affiliate",
        "value": "1000.00",
        "currency": "PLN",
        "product_id": None,
    }
    assert _assert_event(after_manual[1]) == {
        "lead_id": manual_lead_id,
        "partner_id": partner_user["id"],
        "from_stage": None,
        "to_stage": first_win,
        "kind": "win",
        "source": "affiliate",
    }
    won_data = _assert_event(after_manual[2])
    assert won_data["lead_id"] == manual_lead_id
    assert won_data["partner_id"] == partner_user["id"]
    assert won_data["stage"] == first_win
    assert won_data["value"] == "1000.00"
    assert _MONEY_RE.match(won_data["commission"])
    assert won_data["currency"] == "PLN"
    assert won_data["source"] == "affiliate"

    approved_data = _assert_event(after_manual[3])
    assert approved_data == {
        "conversion_id": manual_id,
        "partner_id": partner_user["id"],
        "lead_id": manual_lead_id,
        "amount": "1000.00",
        "currency": "PLN",
        "commission": won_data["commission"],
        "is_renewal": False,
        "order_id": "ORD-MAN-1",
        "automatic": False,
    }

    assert affiliate.auto_approve() == 1
    after_auto = outbox()[4:]
    assert [e["type"] for e in after_auto] == [
        "lead.created",
        "lead.stage_changed",
        "lead.won",
        "affiliate.conversion_approved",
    ]
    auto_approved = _assert_event(after_auto[3])
    assert auto_approved["conversion_id"] == auto_id
    assert auto_approved["automatic"] is True
    assert auto_approved["order_id"] == "ORD-AUTO-1"
    assert _MONEY_RE.match(auto_approved["commission"])


def test_reversing_a_refunded_order_emits_stage_changed_lost_and_conversion_reversed(
    call_api, admin_user, partner_user,
):
    secret = enable(admin_user)
    link = link_for(partner_user)
    first_win = _stage_key("win")
    first_lose = _stage_key("lose")

    conv_id = post_webhook(
        secret, {**ORDER, "order_id": "ORD-REV-1", "ref": link["code"]},
    ).get_json()["conversion_id"]
    [approved] = affiliate.approve(admin_user, [conv_id])
    prior_commission = str(affiliate.money(approved["commission"]))
    refund_resp = post_webhook(
        secret, {"event": "order.refunded", "order_id": "ORD-REV-1"},
    )
    assert refund_resp.status_code == 200
    assert refund_resp.get_json()["status"] == "refund_after_approval"

    endpoint_for(events=webhooks.EVENTS, enabled=True)

    status, body = call_api(
        "POST",
        f"/api/affiliate/conversions/{conv_id}/reverse",
        token=login(call_api, admin_user),
        body={},
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "lead.stage_changed",
        "lead.lost",
        "affiliate.conversion_reversed",
    ]
    assert _assert_event(stored[0]) == {
        "lead_id": approved["lead_id"],
        "partner_id": partner_user["id"],
        "from_stage": first_win,
        "to_stage": first_lose,
        "kind": "lose",
        "source": "affiliate",
    }
    assert _assert_event(stored[1]) == {
        "lead_id": approved["lead_id"],
        "partner_id": partner_user["id"],
        "stage": first_lose,
        "value": "1000.00",
        "currency": "PLN",
        "source": "affiliate",
    }
    assert _assert_event(stored[2]) == {
        "conversion_id": conv_id,
        "partner_id": partner_user["id"],
        "lead_id": approved["lead_id"],
        "amount": "1000.00",
        "currency": "PLN",
        "commission": prior_commission,
        "order_id": "ORD-REV-1",
    }


def test_order_id_with_at_sign_is_nulled_in_conversion_created_and_conversion_approved(
    admin_user, partner_user,
):
    secret = enable(admin_user)
    link = link_for(partner_user)
    endpoint_for(
        events=(
            "affiliate.conversion_created",
            "affiliate.conversion_approved",
            "affiliate.conversion_reversed",
        ),
        enabled=True,
    )

    conv_id = post_webhook(
        secret, {**ORDER, "order_id": "buyer@example.test", "ref": link["code"]},
    ).get_json()["conversion_id"]
    affiliate.approve(admin_user, [conv_id])
    post_webhook(secret, {"event": "order.refunded", "order_id": "buyer@example.test"})
    affiliate.reverse(admin_user, conv_id)

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "affiliate.conversion_created",
        "affiliate.conversion_approved",
        "affiliate.conversion_reversed",
    ]
    for event_row in stored:
        data = _assert_event(event_row)
        assert data["order_id"] is None
        assert "buyer@example.test" not in event_row["body"]


def test_recording_a_payout_emits_payout_paid(call_api, admin_user, partner_user):
    secret = enable(admin_user)
    link = link_for(partner_user)
    conv_id = post_webhook(
        secret, {**ORDER, "order_id": "ORD-PAY-1", "ref": link["code"]},
    ).get_json()["conversion_id"]
    [approved] = affiliate.approve(admin_user, [conv_id])
    expected_amount = str(affiliate.money(approved["commission"]))
    with get_conn() as conn:
        won_at = conn.execute(
            "SELECT won_at FROM leads WHERE id = ?", (approved["lead_id"],),
        ).fetchone()["won_at"]
    period_key = payouts.month_key(won_at)

    endpoint_for(events=webhooks.EVENTS, enabled=True)

    status, body = call_api(
        "POST",
        "/api/payouts",
        token=login(call_api, admin_user),
        body={
            "partner_id": partner_user["id"],
            "period_type": "month",
            "period_key": period_key,
        },
    )
    assert status == 201, body

    stored = outbox()
    assert [e["type"] for e in stored] == ["payout.paid"]
    assert _assert_event(stored[0]) == {
        "payout_id": body["payout"]["id"],
        "partner_id": partner_user["id"],
        "period_type": "month",
        "period_key": period_key,
        "amount": expected_amount,
        "currency": "PLN",
        "lead_count": 1,
    }


def _register_pending_partner(email, *, name="Partner Oczekujący", company="Partnerska Sp. z o.o."):
    users.register_partner({
        "name": name,
        "email": email,
        "password": "PartnerPass123!",
        "company": company,
        "phone": "+48 500 100 200",
    })
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE email = ?", (email.lower(),),
        ).fetchone()
    assert row is not None
    return dict(row)


def test_partner_activated_on_user_approval_restore_and_non_partner_silence(
    call_api, admin_user, manager_user,
):
    admin_token = login(call_api, admin_user)
    manager_token = login(call_api, manager_user)
    endpoint_for(events=("partner.activated",), enabled=True)

    p1 = _register_pending_partner("pending-admin@test.pl")
    p2 = _register_pending_partner("pending-manager@test.pl")
    assert outbox() == []

    status, body = call_api(
        "PATCH", f"/api/users/{p1['id']}", token=admin_token, body={"account_status": "active"},
    )
    assert status == 200, body

    status, body = call_api(
        "PATCH", f"/api/users/{p2['id']}", token=manager_token, body={"account_status": "active"},
    )
    assert status == 200, body

    status, body = call_api(
        "PATCH", f"/api/users/{p1['id']}", token=admin_token, body={"account_status": "suspended"},
    )
    assert status == 200, body
    assert len(outbox()) == 2

    status, body = call_api(
        "PATCH", f"/api/users/{p1['id']}", token=admin_token, body={"account_status": "active"},
    )
    assert status == 200, body

    status, body = call_api(
        "PATCH", f"/api/users/{p1['id']}", token=admin_token, body={"name": "Zmieniona Nazwa"},
    )
    assert status == 200, body

    pending_manager = users.create_user(
        {
            "name": "Pending Manager",
            "email": "pending-manager-staff@test.pl",
            "password": "ManagerPass123!",
            "role": "manager",
            "account_status": "pending",
        },
        require_company=False,
    )
    status, body = call_api(
        "PATCH",
        f"/api/users/{pending_manager['id']}",
        token=admin_token,
        body={"account_status": "active"},
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == [
        "partner.activated",
        "partner.activated",
        "partner.activated",
    ]
    assert [_assert_event(e) for e in stored] == [
        {"partner_id": p1["id"]},
        {"partner_id": p2["id"]},
        {"partner_id": p1["id"]},
    ]


def test_partner_activated_on_partner_invitation_acceptance_only(call_api, admin_user):
    admin_token = login(call_api, admin_user)
    endpoint_for(events=("partner.activated",), enabled=True)

    status, invite_body = call_api(
        "POST",
        "/api/users/invite",
        token=admin_token,
        body={
            "name": "Zaproszony Partner",
            "email": "invited-partner@test.pl",
            "company": "Zaproszeni Sp. z o.o.",
        },
    )
    assert status == 201, invite_body
    invited_partner_id = invite_body["user"]["id"]
    raw_token = invite_body["invite_url"].split("token=")[1]
    assert outbox() == []

    status, body = call_api(
        "POST",
        f"/api/invitations/{raw_token}/accept",
        body={"password": "AcceptedPass123!"},
    )
    assert status == 200, body

    stored = outbox()
    assert [e["type"] for e in stored] == ["partner.activated"]
    assert _assert_event(stored[0]) == {"partner_id": invited_partner_id}

    status, _ = call_api(
        "POST",
        f"/api/invitations/{raw_token}/accept",
        body={"password": "AcceptedPass123!"},
    )
    assert status == 404
    assert len(outbox()) == 1

    status, team_body = call_api(
        "POST",
        "/api/users/team-invite",
        token=admin_token,
        body={
            "name": "Zaproszony Moderator",
            "email": "invited-manager@test.pl",
            "role": "manager",
        },
    )
    assert status == 201, team_body
    team_token = team_body["invite_url"].split("token=")[1]
    status, body = call_api(
        "POST",
        f"/api/invitations/{team_token}/accept",
        body={"password": "ManagerAccept123!"},
    )
    assert status == 200, body
    assert len(outbox()) == 1


def test_partner_activated_on_active_partner_creation_only():
    endpoint_for(events=("partner.activated",), enabled=True)

    active_partner = users.create_user({
        "name": "Aktywny Partner",
        "email": "active-created@test.pl",
        "password": "PartnerPass123!",
        "company": "Aktywna Sp. z o.o.",
        "role": "partner",
        "account_status": "active",
    })
    users.create_user({
        "name": "Oczekujący Partner",
        "email": "pending-created@test.pl",
        "password": "PartnerPass123!",
        "company": "Oczekująca Sp. z o.o.",
        "role": "partner",
        "account_status": "pending",
    })
    users.create_user(
        {
            "name": "Aktywny Moderator",
            "email": "active-manager-created@test.pl",
            "password": "ManagerPass123!",
            "role": "manager",
            "account_status": "active",
        },
        require_company=False,
    )
    _register_pending_partner("self-reg-created@test.pl")

    stored = outbox()
    assert [e["type"] for e in stored] == ["partner.activated"]
    assert _assert_event(stored[0]) == {"partner_id": active_partner["id"]}


def _exercise_every_event(
    call_api,
    admin_user,
    *,
    partner_email,
    admin_token=None,
    secret=None,
):
    admin_token = admin_token or login(call_api, admin_user)
    secret = secret or enable(admin_user)
    first_win = _stage_key("win")
    first_lose = _stage_key("lose")

    pending = _register_pending_partner(
        partner_email, name="Partner Nazwiskowy", company="Partner Co",
    )
    status, body = call_api(
        "PATCH",
        f"/api/users/{pending['id']}",
        token=admin_token,
        body={"account_status": "active"},
    )
    assert status == 200, body
    partner = body["user"]

    personal_lead = {
        "client_name": "Zofia Prywatna",
        "client_email": "zofia.prywatna@klient.test",
        "client_phone": "+48 600 700 800",
        "company": "Tajna Firma Sp. z o.o.",
        "notes": "notatka-poufna",
        "value": 10000,
    }
    lead_won = leads.create_lead(partner, dict(personal_lead))
    status, body = _accept_lead(call_api, admin_token, lead_won["id"], "op-sweep-accept-1")
    assert status == 200, body
    status, body = call_api(
        "PATCH",
        f"/api/leads/{lead_won['id']}",
        token=admin_token,
        body={
            "status": first_win,
            "expected_revision": _lead_revision(lead_won["id"]),
            "operation_id": "op-sweep-win-1",
        },
    )
    assert status == 200, body

    status, body = call_api(
        "POST",
        "/api/payouts/confirm-wins",
        token=admin_token,
        body={"lead_ids": [lead_won["id"]]},
    )
    assert status == 200, body
    with get_conn() as conn:
        won_at = conn.execute(
            "SELECT won_at FROM leads WHERE id = ?", (lead_won["id"],),
        ).fetchone()["won_at"]
    status, payout_body = call_api(
        "POST",
        "/api/payouts",
        token=admin_token,
        body={
            "partner_id": partner["id"],
            "period_type": "month",
            "period_key": payouts.month_key(won_at),
        },
    )
    assert status == 201, payout_body

    lead_lost = leads.create_lead(partner, dict(personal_lead))
    status, body = _accept_lead(call_api, admin_token, lead_lost["id"], "op-sweep-accept-2")
    assert status == 200, body
    status, body = call_api(
        "PATCH",
        f"/api/leads/{lead_lost['id']}",
        token=admin_token,
        body={
            "status": first_lose,
            "expected_revision": _lead_revision(lead_lost["id"]),
            "operation_id": "op-sweep-lose-2",
        },
    )
    assert status == 200, body

    link = link_for(partner)
    order_resp = post_webhook(
        secret, {**ORDER, "order_id": "buyer@example.test", "ref": link["code"]},
    )
    assert order_resp.status_code == 200, order_resp.get_json()
    conv_id = order_resp.get_json()["conversion_id"]

    status, approve_body = call_api(
        "POST",
        "/api/affiliate/conversions/approve",
        token=admin_token,
        body={"ids": [conv_id]},
    )
    assert status == 200, approve_body

    refund_resp = post_webhook(
        secret, {"event": "order.refunded", "order_id": "buyer@example.test"},
    )
    assert refund_resp.status_code == 200, refund_resp.get_json()
    status, reverse_body = call_api(
        "POST",
        f"/api/affiliate/conversions/{conv_id}/reverse",
        token=admin_token,
        body={},
    )
    assert status == 200, reverse_body

    rejected_resp = post_webhook(secret, {**ORDER, "order_id": "reject.buyer@example.test"})
    assert rejected_resp.status_code == 200, rejected_resp.get_json()
    rejected_id = rejected_resp.get_json()["conversion_id"]
    status, reject_body = call_api(
        "POST",
        "/api/affiliate/conversions/reject",
        token=admin_token,
        body={"ids": [rejected_id]},
    )
    assert status == 200, reject_body
    assert reject_body["results"] == [{"id": rejected_id, "result": "rejected"}]

    click = click_for(link, partner, age_seconds=2)
    flagged_resp = post_webhook(
        secret, {**ORDER, "order_id": "flag.buyer@example.test", "ref": click},
    )
    assert flagged_resp.status_code == 200, flagged_resp.get_json()
    assert flagged_resp.get_json()["status"] == "pending"
    flagged_id = flagged_resp.get_json()["conversion_id"]
    flag_order(flagged_id, *affiliate.FLAG_CODES)
    part_refund = post_webhook(
        secret,
        {"event": "order.refunded", "order_id": "flag.buyer@example.test",
         "amount": "100.00"},
    )
    assert part_refund.status_code == 200, part_refund.get_json()
    status, flagged_reject = call_api(
        "POST",
        "/api/affiliate/conversions/reject",
        token=admin_token,
        body={"ids": [flagged_id]},
    )
    assert status == 200, flagged_reject
    assert flagged_reject["results"] == [{"id": flagged_id, "result": "rejected"}]

    return {
        "partner_id": partner["id"],
        "lead_won_id": lead_won["id"],
        "lead_lost_id": lead_lost["id"],
        "conversion_id": conv_id,
        "rejected_id": rejected_id,
        "flagged_id": flagged_id,
        "payout_id": payout_body["payout"]["id"],
    }


def test_privacy_sweep_keeps_all_personal_data_out_of_every_event(
    call_api, admin_user,
):
    endpoint_for(events=webhooks.EVENTS, enabled=True)
    _exercise_every_event(
        call_api, admin_user, partner_email="partner.nazwiskowy@test.pl",
    )

    stored = outbox()
    assert {e["type"] for e in stored} == set(webhooks.EVENTS)
    for event_row in stored:
        _assert_event(event_row)

    combined = "\n".join(e["body"] for e in stored)
    combined_lower = combined.lower()
    forbidden = (
        "Zofia Prywatna",
        "Zofia",
        "Prywatna",
        "zofia.prywatna@klient.test",
        "+48 600 700 800",
        "600 700 800",
        "Tajna Firma Sp. z o.o.",
        "Tajna Firma",
        "notatka-poufna",
        "Partner Nazwiskowy",
        "Nazwiskowy",
        "partner.nazwiskowy@test.pl",
        "buyer@example.test",
        "reject.buyer@example.test",
        "flag.buyer@example.test",
        *affiliate.FLAG_CODES,
        "flags",
        "reason",
        "fraud",
    )
    for secret_value in forbidden:
        assert secret_value not in combined
        assert secret_value.lower() not in combined_lower


def test_never_breaks_any_write_when_network_functions_raise(
    call_api, admin_user,
):
    admin_token = login(call_api, admin_user)
    secret = enable(admin_user)
    endpoint_for(events=webhooks.EVENTS, enabled=True)

    real_getaddrinfo = socket.getaddrinfo
    dns_mock = MagicMock(side_effect=AssertionError("dns lookup forbidden"))
    conn_mock = MagicMock(side_effect=AssertionError("tcp connect forbidden"))
    webhook_socket = types.SimpleNamespace(
        **{
            **vars(socket),
            "getaddrinfo": dns_mock,
            "create_connection": conn_mock,
        }
    )
    non_db_dns_calls = []

    def _guard_global_dns(host, port, *args, **kwargs):
        if host == "db" and str(port) == "5432":
            return real_getaddrinfo(host, port, *args, **kwargs)
        non_db_dns_calls.append((host, port))
        raise AssertionError(f"unexpected dns lookup: {host}:{port}")

    with (
        patch(
            "api.webhook_http.send",
            side_effect=AssertionError("network send forbidden"),
        ) as send_mock,
        patch("api.webhook_http.socket", webhook_socket),
        patch("socket.getaddrinfo", side_effect=_guard_global_dns),
        patch("socket.create_connection", conn_mock),
        # Mail has its own connection and its own tests; here only a webhook could dial out.
        patch("api.email_service.send"),
    ):
        ids = _exercise_every_event(
            call_api,
            admin_user,
            partner_email="partner.netfail@test.pl",
            admin_token=admin_token,
            secret=secret,
        )

    stored = outbox()
    assert {e["type"] for e in stored} == set(webhooks.EVENTS)
    assert send_mock.call_count == 0
    assert dns_mock.call_count == 0
    assert conn_mock.call_count == 0
    assert non_db_dns_calls == []
    with get_conn() as conn:
        assert conn.execute(
            "SELECT account_status FROM users WHERE id = ?", (ids["partner_id"],),
        ).fetchone()["account_status"] == "active"
        assert conn.execute(
            "SELECT status FROM affiliate_conversions WHERE id = ?", (ids["conversion_id"],),
        ).fetchone()["status"] == "reversed"
        assert conn.execute(
            "SELECT status FROM affiliate_conversions WHERE id = ?", (ids["rejected_id"],),
        ).fetchone()["status"] == "rejected"
        flagged = conn.execute(
            "SELECT status, refunded_amount, cardinality(flags) AS reasons "
            "FROM affiliate_conversions WHERE id = ?", (ids["flagged_id"],),
        ).fetchone()
        assert flagged["status"] == "rejected"
        assert flagged["refunded_amount"] == 100
        assert flagged["reasons"] > 0
        assert conn.execute(
            "SELECT id FROM commission_payouts WHERE id = ?", (ids["payout_id"],),
        ).fetchone() is not None


def test_never_breaks_any_write_when_outbox_fails(call_api, admin_user):
    admin_token = login(call_api, admin_user)
    secret = enable(admin_user)
    endpoint_for(events=webhooks.EVENTS, enabled=True)

    with patch(
        "api.webhooks.uuid.uuid4", side_effect=RuntimeError("outbox failure"),
    ) as uuid_mock:
        ids = _exercise_every_event(
            call_api,
            admin_user,
            partner_email="partner.outboxfail@test.pl",
            admin_token=admin_token,
            secret=secret,
        )

    assert uuid_mock.call_count > 0
    assert outbox() == []
    with get_conn() as conn:
        assert conn.execute(
            "SELECT account_status FROM users WHERE id = ?", (ids["partner_id"],),
        ).fetchone()["account_status"] == "active"
        assert conn.execute(
            "SELECT commission_paid_at FROM leads WHERE id = ?", (ids["lead_won_id"],),
        ).fetchone()["commission_paid_at"] is not None
        assert conn.execute(
            "SELECT status FROM affiliate_conversions WHERE id = ?", (ids["conversion_id"],),
        ).fetchone()["status"] == "reversed"
        assert conn.execute(
            "SELECT status FROM affiliate_conversions WHERE id = ?", (ids["rejected_id"],),
        ).fetchone()["status"] == "rejected"
        flagged = conn.execute(
            "SELECT status, refunded_amount, cardinality(flags) AS reasons "
            "FROM affiliate_conversions WHERE id = ?", (ids["flagged_id"],),
        ).fetchone()
        assert flagged["status"] == "rejected"
        assert flagged["refunded_amount"] == 100
        assert flagged["reasons"] > 0
        assert conn.execute(
            "SELECT id FROM commission_payouts WHERE id = ?", (ids["payout_id"],),
        ).fetchone() is not None
