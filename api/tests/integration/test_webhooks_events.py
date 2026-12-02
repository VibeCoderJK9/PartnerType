"""Outgoing webhooks: the outbox, its database guarantees and the events the domain writes."""
import pytest
from psycopg import errors

from api import webhooks
from api.db import get_conn
from api.postgres import IntegrityError
from api.tests.integration.webhook_helpers import endpoint_for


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
