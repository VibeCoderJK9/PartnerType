"""Verify the outgoing webhook guide's worked example and Python snippet."""
import hashlib
import hmac
from pathlib import Path
import re


PROJECT_ROOT = Path(__file__).resolve().parent.parent
GUIDE = PROJECT_ROOT / "docs" / "WEBHOOKS.md"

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
