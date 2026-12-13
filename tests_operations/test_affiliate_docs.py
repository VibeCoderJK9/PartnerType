"""The named-link guide shows the cases the validator is tested with."""
from pathlib import Path
import hashlib
import re


PROJECT_ROOT = Path(__file__).resolve().parent.parent
GUIDE = PROJECT_ROOT / "docs" / "AFFILIATE.md"
LANDING_TESTS = PROJECT_ROOT / "api" / "tests" / "unit" / "test_affiliate_landing.py"
AFFILIATE_CODE = PROJECT_ROOT / "api" / "affiliate.py"
FLAGS_MIGRATION = (
    PROJECT_ROOT / "migrations" / "versions" / "0026_affiliate_fraud_flags.py"
)

REVIEW_CODES = ("self_referral", "click_orders", "refund_share", "fast_purchase")
REVIEW_SETTINGS = (
    "flag_self_referral",
    "flag_click_orders",
    "click_orders_limit",
    "flag_refund_share",
    "refund_share_percent",
    "refund_share_window",
    "refund_share_min_orders",
    "flag_fast_purchase",
    "fast_purchase_seconds",
)

REQUIRED_ROUTES = (
    "POST /api/affiliate/me/links",
    "POST /api/affiliate/me/links/<id>/revoke",
    "GET /api/affiliate/links",
    "POST /api/affiliate/links",
    "POST /api/affiliate/links/<id>/revoke",
    "GET /api/affiliate/links/<id>/qr",
)


def _guide_section(heading):
    text = GUIDE.read_text(encoding="utf-8")
    match = re.search(
        rf"^## {re.escape(heading)}\s*$(.*?)(?=^## |\Z)",
        text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, f"Missing '## {heading}' section in docs/AFFILIATE.md"
    return match.group(1)


def _named_links_section():
    return _guide_section("Named links")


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


def test_orders_to_review_section_names_every_reason_and_setting():
    section = _guide_section("Orders to review")
    missing = [
        name for name in REVIEW_CODES + REVIEW_SETTINGS if f"`{name}`" not in section
    ]
    assert not missing, (
        f"Missing in '## Orders to review' of docs/AFFILIATE.md: {missing}"
    )


def test_the_guide_explains_what_the_data_export_withholds_and_who_answers():
    section = _guide_section("Orders to review")
    paragraph = re.search(r"\*\*The data export\.\*\*(.*?)(?=\n\n\*\*|\Z)", section, flags=re.DOTALL)
    assert paragraph is not None, "Missing the '**The data export.**' paragraph in '## Orders to review'"
    missing = [
        part for part in ("controller", "Article 15(4)", "supervisory authority", "UODO",
                          "judicial remedy", "C-203/22", "Polish and English")
        if part not in paragraph.group(1)
    ]
    assert not missing, f"Missing in the data export paragraph of docs/AFFILIATE.md: {missing}"


def test_the_guide_says_what_is_checked_when_an_order_is_assigned_by_hand():
    section = _guide_section("Orders to review")
    paragraph = re.search(r"\*\*Orders assigned by hand\.\*\*(.*?)(?=\n\n\*\*|\Z)", section, flags=re.DOTALL)
    assert paragraph is not None, "Missing the '**Orders assigned by hand.**' paragraph in '## Orders to review'"
    missing = [
        part for part in ("`refund_share`", "`click_orders`", "`fast_purchase`",
                          "The self-referral check cannot run at assignment because no buyer data is stored",
                          "**To review**", "renewal")
        if part not in paragraph.group(1)
    ]
    assert not missing, f"Missing in the assigned-by-hand paragraph of docs/AFFILIATE.md: {missing}"


def test_the_documented_hash_example_is_correct():
    section = _guide_section("Orders to review")
    match = re.search(r"SHA-256 of `([^`]+)` is `([0-9a-f]{64})`", section)
    assert match is not None, (
        "Missing the 'SHA-256 of `<e-mail>` is `<hex>`' line in '## Orders to review'"
    )
    email, documented = match.groups()
    expected = hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()
    assert documented == expected


def test_the_hash_field_is_documented_and_accepted():
    section = _guide_section("Generic webhook")
    assert re.search(r"^\| `buyer_email_sha256` \|", section, flags=re.MULTILINE), (
        "Missing the `buyer_email_sha256` row in the field table of '## Generic webhook'"
    )
    source = AFFILIATE_CODE.read_text(encoding="utf-8")
    fields = re.search(r"^_EVENT_FIELDS\s*=\s*\{(.*?)^\}", source,
                       flags=re.MULTILINE | re.DOTALL)
    assert fields is not None, "Missing _EVENT_FIELDS in api/affiliate.py"
    assert '"buyer_email_sha256"' in fields.group(1)


def test_documented_reasons_match_the_database():
    migration = FLAGS_MIGRATION.read_text(encoding="utf-8")
    array = re.search(r"ARRAY\[(.*?)\]", migration, flags=re.DOTALL)
    assert array is not None, "Missing the ARRAY[...] list in the 0026 migration"
    stored = set(re.findall(r"'([a-z_]+)'", array.group(1)))
    section = _guide_section("Orders to review")
    documented = set()
    for line in section.splitlines():
        row = re.match(r"^\| `([a-z_]+)` \|", line)
        if row and row.group(1) in stored | set(REVIEW_CODES):
            documented.add(row.group(1))
    assert stored, "No reason codes found in the 0026 migration"
    assert documented == stored


def _code_number(name):
    source = AFFILIATE_CODE.read_text(encoding="utf-8")
    match = re.search(rf"^{name} = (\d+)$", source, re.MULTILINE)
    assert match is not None, f"Missing {name} in api/affiliate.py"
    return match.group(1)


def test_the_guide_records_that_click_ids_have_no_foreign_key():
    months = _code_number("MAX_RECURRING_MONTHS")
    days = _code_number("CLICK_RETENTION_DAYS")
    section = " ".join(_guide_section("What is stored").split())
    assert "keep the click id as plain text without a foreign key" in section
    assert f"{months} months" in section
    assert f"{days} days" in section
    assert "success answer" in section


# Plain SQL (`references affiliate_clicks`, quoted or schema-qualified) and the
# SQLAlchemy spellings (`ForeignKey("affiliate_clicks.click_id")`,
# `ForeignKeyConstraint([...], ["affiliate_clicks.click_id"])`).
FOREIGN_KEY_TO_CLICKS = re.compile(
    r"references\s+[\"'`\w.]*affiliate_clicks|foreignkey[^)]*affiliate_clicks", re.DOTALL)


def test_the_foreign_key_pattern_reads_every_common_spelling():
    for text in (
        "references affiliate_clicks (click_id)",
        'references "affiliate_clicks"(click_id)',
        "references public.affiliate_clicks",
        'sa.foreignkey("affiliate_clicks.click_id")',
        'sa.foreignkeyconstraint(["click_id"], ["affiliate_clicks.click_id"])',
    ):
        assert FOREIGN_KEY_TO_CLICKS.search(text), text
    assert not FOREIGN_KEY_TO_CLICKS.search("create index on affiliate_clicks (click_id)")


def test_no_migration_points_a_foreign_key_at_the_clicks():
    files = sorted((PROJECT_ROOT / "migrations" / "versions").glob("*.py"))
    assert files, "No migration files found"
    offenders = [
        path.name for path in files
        if FOREIGN_KEY_TO_CLICKS.search(path.read_text(encoding="utf-8").lower())
    ]
    assert offenders == []
