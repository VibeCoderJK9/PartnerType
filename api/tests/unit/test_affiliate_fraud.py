"""Review reasons of affiliate orders: pure rules, no database."""
import re
from pathlib import Path

import pytest

from api import affiliate

MIGRATION = (Path(__file__).resolve().parents[3]
             / "migrations" / "versions" / "0026_affiliate_fraud_flags.py")


@pytest.mark.parametrize("value", [1, 10, 120])
def test_a_whole_number_inside_the_range_is_kept_as_text(value):
    assert affiliate._int_range(1, 120)(value, "fast_purchase_seconds") == str(value)


@pytest.mark.parametrize("value", [0, 121, -1, True, False, "10", None, 1.5, [10]])
def test_anything_else_is_refused(value):
    with pytest.raises(ValueError):
        affiliate._int_range(1, 120)(value, "fast_purchase_seconds")


def test_the_refusal_names_the_field_and_the_range():
    with pytest.raises(ValueError) as refused:
        affiliate._int_range(1, 120)(0, "fast_purchase_seconds")
    message = str(refused.value)
    assert "fast_purchase_seconds" in message and "1" in message and "120" in message


def test_the_reason_codes_match_the_database_constraint():
    sql = MIGRATION.read_text(encoding="utf-8")
    listed = re.search(r"flags <@ ARRAY\[(.*?)\]::text\[\]", sql, re.S).group(1)
    assert tuple(re.findall(r"'([a-z_]+)'", listed)) == affiliate.FLAG_CODES
