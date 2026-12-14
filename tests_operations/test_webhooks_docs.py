"""Verify the outgoing webhook guide: the worked example, the event tables and the lists of events."""
import ast
import hashlib
import hmac
import json
from pathlib import Path
import re


PROJECT_ROOT = Path(__file__).resolve().parent.parent
GUIDE = PROJECT_ROOT / "docs" / "WEBHOOKS.md"
WEBHOOKS_CODE = PROJECT_ROOT / "api" / "webhooks.py"
OLD_MIGRATION = PROJECT_ROOT / "migrations" / "versions" / "0024_webhooks.py"
NEW_MIGRATION = PROJECT_ROOT / "migrations" / "versions" / "0027_webhook_order_events.py"
PANEL = PROJECT_ROOT / "frontend" / "src" / "pages" / "admin" / "AdminWebhooksPanel.tsx"
LOCALES = PROJECT_ROOT / "locales"
ORDER_EVENT_KEYS = {
    "affiliate.conversion_rejected": "CONVERSION_REJECTED_KEYS",
    "affiliate.conversion_refunded": "CONVERSION_REFUNDED_KEYS",
    "affiliate.conversion_flagged": "CONVERSION_FLAGGED_KEYS",
}

EXAMPLE_SECRET = "ptwh_example_secret"
EXAMPLE_TIMESTAMP = 1700000000
EXAMPLE_BODY = (
    b'{"api_version":1,"created":"2023-11-14T22:13:20Z",'
    b'"data":{"partner_id":7},'
    b'"id":"evt_00000000000000000000000000000001",'
    b'"type":"partner.activated"}'
)


def _signature_section():
    text = GUIDE.read_text(encoding="utf-8")
    match = re.search(
        r"^## Verifying the signature\s*$(.*?)(?=^## |\Z)",
        text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, "Missing '## Verifying the signature' section in docs/WEBHOOKS.md"
    return match.group(1)


def _extract_python_snippet(section):
    match = re.search(r"```python\n(.*?)\n```", section, flags=re.DOTALL)
    assert match is not None, "Missing fenced python block under '## Verifying the signature'"
    return match.group(1)


def _extract_example_header(section):
    match = re.search(r"t=1700000000,v1=[0-9a-f]{64}", section)
    assert match is not None, "Missing worked example header under '## Verifying the signature'"
    return match.group(0)


def test_documented_example_header_matches_hmac():
    section = _signature_section()
    documented_header = _extract_example_header(section)
    expected_sig = hmac.new(
        EXAMPLE_SECRET.encode("utf-8"),
        f"{EXAMPLE_TIMESTAMP}.".encode("ascii") + EXAMPLE_BODY,
        hashlib.sha256,
    ).hexdigest()
    assert documented_header == f"t={EXAMPLE_TIMESTAMP},v1={expected_sig}"


def test_python_snippet_accepts_example_and_refuses_tampered_or_stale():
    section = _signature_section()
    header = _extract_example_header(section)
    code = _extract_python_snippet(section)

    namespace = {}
    exec(code, namespace)
    verify = namespace["verify"]

    assert verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP) is True
    tampered = EXAMPLE_BODY.replace(b'"partner_id":7', b'"partner_id":8')
    assert verify(header, tampered, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP) is False
    assert verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP + 301) is False
    assert verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP - 301) is False

    sig = header.split("v1=", 1)[1]
    multi = f"t={EXAMPLE_TIMESTAMP},v1={'0' * 64},v1={sig}"
    assert verify(multi, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP) is True


def _constant(path, name):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign):
            if any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
                if isinstance(node.value, ast.Name):
                    return _constant(path, node.value.id)
                return ast.literal_eval(node.value)
    raise AssertionError(f"Missing module-level {name} in {path.name}")


def _section(title):
    text = GUIDE.read_text(encoding="utf-8")
    match = re.search(
        rf"^## {re.escape(title)}\s*$(.*?)(?=^## |\Z)",
        text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, f"Missing '## {title}' section in docs/WEBHOOKS.md"
    return match.group(1)


def _event_rows():
    rows = {}
    for line in _section("Events").splitlines():
        row = re.match(r"^\| `([a-z_.]+)` \| (.*) \| (.*) \|$", line)
        if row:
            rows[row.group(1)] = row.group(3)
    return rows


def test_every_event_has_a_row_in_the_events_table():
    events = _constant(WEBHOOKS_CODE, "EVENTS")
    assert len(events) == 12
    assert set(_event_rows()) == set(events)


def test_the_documented_keys_of_the_order_lifecycle_events_match_the_code():
    rows = _event_rows()
    for event, constant in ORDER_EVENT_KEYS.items():
        code_keys = list(_constant(WEBHOOKS_CODE, constant))
        documented = re.findall(r"`([a-z_]+)`", rows[event])
        assert documented == code_keys, event


def test_the_order_lifecycle_section_names_every_affiliate_order_event_and_the_ordering_rules():
    section = _section("Order lifecycle")
    events = _constant(WEBHOOKS_CODE, "EVENTS")
    for event in events:
        if event.startswith("affiliate.conversion_"):
            assert f"`{event}`" in section, event
    for phrase in (
        "total refunded so far",
        "PartnerType-Event-Id",
        "one-second",
        "delivers them concurrently",
        "any two events of one change can arrive in a different order",
        "first attempt as well as after a retry",
        "keep the highest `refunded_amount`",
        "Take `status` from the event with the highest `refunded_amount`",
        "usually, but not always",
    ):
        assert phrase in section, phrase
    for stale in (
        "Retries can deliver an older event",
        "act on the `status` of the latest event",
        "share the same value",
    ):
        assert stale not in section, stale
    lowered = section.lower()
    assert "refund_share" not in lowered
    assert "refund share" not in lowered


def test_the_events_section_points_receivers_of_flagged_orders_to_the_refunded_event():
    section = _section("Events")
    assert "also sends `affiliate.conversion_refunded`" in section
    assert "subscribe to both events to see the refunded total" in section


def test_the_database_accepts_exactly_the_events_the_server_offers():
    events = _constant(WEBHOOKS_CODE, "EVENTS")
    first = _constant(OLD_MIGRATION, "EVENT_TYPES")
    old = _constant(NEW_MIGRATION, "OLD_EVENTS")
    new = _constant(NEW_MIGRATION, "NEW_EVENTS")
    assert tuple(old) == tuple(first)
    assert set(old) | set(new) == set(events)
    assert len(old) + len(new) == len(events) == 12


def test_the_panel_offers_every_event_with_a_label_in_both_languages():
    events = _constant(WEBHOOKS_CODE, "EVENTS")
    source = PANEL.read_text(encoding="utf-8")
    block = re.search(r"const DEFAULT_EVENTS = \[(.*?)\];", source, flags=re.DOTALL)
    assert block is not None, "Missing DEFAULT_EVENTS in AdminWebhooksPanel.tsx"
    assert tuple(re.findall(r"['\"]([a-z_.]+)['\"]", block.group(1))) == tuple(events)
    for language in ("en", "pl"):
        messages = json.loads(
            (LOCALES / f"{language}.json").read_text(encoding="utf-8")
        )["messages"]
        for event in events:
            key = "wh_event_" + event.replace(".", "_")
            assert str(messages.get(key, "")).strip(), f"{language}: {key}"
