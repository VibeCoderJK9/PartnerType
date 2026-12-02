"""Outgoing webhooks: the outbox, its database guarantees and the events the domain writes."""
import logging

import pytest
from psycopg import errors

from api import leads, webhooks
from api.db import get_conn
from api.postgres import IntegrityError, user_context
from api.tests.integration.webhook_helpers import endpoint_for, outbox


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


@pytest.mark.parametrize("bad_type", ["lead.deleted", "payout.reversed", ""])
def test_event_type_must_be_in_the_allowed_ten(bad_type):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "3" * 32, event_type=bad_type)
    assert exc.value.diag.constraint_name == "webhook_events_type_check"


def test_webhook_test_is_an_accepted_event_type():
    with get_conn() as conn:
        _insert_event(conn, event_id="evt_" + "4" * 32, event_type="webhook.test")


@pytest.mark.parametrize("bad_events", [
    [],
    ["lead.deleted"],
    ["webhook.test"],
    list(webhooks.EVENTS) + ["extra.event"],
    list(webhooks.EVENTS) + ["lead.created"],
])
def test_endpoint_events_must_be_one_to_nine_known_names(bad_events):
    with pytest.raises(errors.CheckViolation) as exc, get_conn() as conn:
        _insert_endpoint(conn, events=bad_events)
    assert exc.value.diag.constraint_name == "webhook_endpoints_events_check"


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
