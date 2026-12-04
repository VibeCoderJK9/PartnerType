"""The named-link guide shows the cases the validator is tested with."""
from pathlib import Path
import re


PROJECT_ROOT = Path(__file__).resolve().parent.parent
GUIDE = PROJECT_ROOT / "docs" / "AFFILIATE.md"
LANDING_TESTS = PROJECT_ROOT / "api" / "tests" / "unit" / "test_affiliate_landing.py"

REQUIRED_ROUTES = (
    "POST /api/affiliate/me/links",
    "POST /api/affiliate/me/links/<id>/revoke",
    "GET /api/affiliate/links",
    "POST /api/affiliate/links",
    "POST /api/affiliate/links/<id>/revoke",
    "GET /api/affiliate/links/<id>/qr",
)


def _named_links_section():
    text = GUIDE.read_text(encoding="utf-8")
    match = re.search(
        r"^## Named links\s*$(.*?)(?=^## |\Z)",
        text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, "Missing '## Named links' section in docs/AFFILIATE.md"
    return match.group(1)


def _extract_bullet_examples(section, heading):
    pattern = rf"^\*\*{re.escape(heading)}\*\*\s*\n+((?:^- .*\n?)+)"
    match = re.search(pattern, section, flags=re.MULTILINE)
    assert match is not None, (
        f"Missing bullet list under '**{heading}**' in '## Named links'"
    )
    examples = []
    for line in match.group(1).splitlines():
        found = re.findall(r"`([^`]+)`", line)
        assert found, f"Missing backticked example on line: {line!r}"
        examples.extend(found)
    assert examples, f"Empty example list under '**{heading}**'"
    return examples


def _extract_test_list_block(name):
    source = LANDING_TESTS.read_text(encoding="utf-8")
    match = re.search(
        rf"^{re.escape(name)}\s*=\s*\[(.*?)^\]",
        source,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, f"Missing {name} list in {LANDING_TESTS.name}"
    return match.group(1)


def _has_string_literal(block, value):
    return re.search(rf"""["']{re.escape(value)}["']""", block) is not None


def test_accepted_landing_examples_are_pinned_in_unit_tests():
    section = _named_links_section()
    examples = _extract_bullet_examples(section, "Pages a link may open")
    assert len(examples) >= 3
    accepted_block = _extract_test_list_block("ACCEPTED_LANDING_PATHS")
    missing = [ex for ex in examples if not _has_string_literal(accepted_block, ex)]
    assert not missing, (
        f"Accepted examples in docs/AFFILIATE.md missing from "
        f"ACCEPTED_LANDING_PATHS in {LANDING_TESTS.name}: {missing}"
    )


def test_refused_landing_examples_are_pinned_in_unit_tests():
    section = _named_links_section()
    examples = _extract_bullet_examples(section, "Pages a link refuses")
    assert len(examples) >= 6
    refused_block = _extract_test_list_block("REFUSED_LANDING_PATHS")
    missing = [ex for ex in examples if not _has_string_literal(refused_block, ex)]
    assert not missing, (
        f"Refused examples in docs/AFFILIATE.md missing from "
        f"REFUSED_LANDING_PATHS in {LANDING_TESTS.name}: {missing}"
    )


def test_named_links_section_names_every_link_route_and_setting():
    section = _named_links_section()
    missing_routes = [route for route in REQUIRED_ROUTES if route not in section]
    assert not missing_routes, (
        f"Missing routes in '## Named links' of docs/AFFILIATE.md: {missing_routes}"
    )
    assert "max_links" in section, "Missing setting name 'max_links' in '## Named links'"
