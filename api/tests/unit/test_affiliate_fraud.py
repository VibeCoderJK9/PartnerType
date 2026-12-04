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


def _row(status, amount="100.00", refunded_amount=None):
    return {"status": status, "amount": amount, "refunded_amount": refunded_amount}


@pytest.mark.parametrize("row, expected", [
    (_row("refunded"), True),
    (_row("reversed"), True),
    (_row("refund_after_approval", refunded_amount="100.00"), True),
    (_row("refund_after_approval", refunded_amount="100"), True),
    (_row("refund_after_approval", refunded_amount="40.00"), False),
    (_row("refund_after_approval"), False),
    (_row("rejected"), False),
    (_row("pending", refunded_amount="40.00"), False),
    (_row("approved"), False),
])
def test_only_a_full_refund_ends_an_order_in_a_refund(row, expected):
    assert affiliate._fully_refunded(row) is expected


def _window(total, refunded):
    return ([_row("refunded")] * refunded) + ([_row("approved")] * (total - refunded))


@pytest.mark.parametrize("total, refunded, percent, min_orders, window, expected", [
    (5, 2, 30, 5, 20, True),       # 40 percent of the minimum five
    (4, 4, 30, 5, 20, False),      # below the minimum
    (20, 6, 30, 5, 20, True),      # exactly 30 percent
    (20, 5, 30, 5, 20, False),     # 25 percent
    (10, 3, 30, 5, 20, True),
    (10, 3, 31, 5, 20, False),
    (20, 10, 30, 50, 20, True),    # the minimum never exceeds the window
    (19, 19, 30, 50, 20, False),
    (0, 0, 30, 5, 20, False),
    (5, 0, 30, 5, 20, False),
    (100, 100, 100, 100, 100, True),
])
def test_the_refund_share_is_an_exact_integer_comparison(
        total, refunded, percent, min_orders, window, expected):
    assert affiliate._refund_share_hit(
        _window(total, refunded), percent, min_orders, window) is expected


def test_only_the_last_orders_of_the_window_are_judged():
    rows = _window(5, 0) + _window(15, 15)
    assert affiliate._refund_share_hit(rows, 30, 5, 5) is False
    assert affiliate._refund_share_hit(rows, 30, 5, 20) is True


def test_the_email_hash_matches_the_pinned_vector():
    assert affiliate._email_hash(" Anna@Example.com ") == (
        "f7d54c22dda5b1780276601cd005909b70543fc4a6ba72d735b4cb9bbb611f01")
    assert affiliate._email_hash("anna@example.com") == affiliate._email_hash("ANNA@EXAMPLE.COM")


@pytest.mark.parametrize("value", [None, 123, "", "   ", "a" * 321, ["anna@example.com"], b"a@b.c"])
def test_a_value_without_a_usable_email_has_no_hash(value):
    assert affiliate._email_hash(value) is None


def test_an_email_of_the_longest_valid_size_is_hashed():
    assert affiliate._email_hash("a" * 320) is not None
