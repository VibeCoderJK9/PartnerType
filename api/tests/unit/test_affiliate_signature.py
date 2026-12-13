"""The shop signature window is checked against a fixed clock, so the result
never depends on when the test runs."""
import pytest

from api import affiliate

FIXED = 1_700_000_000
BODY = b'{"event": "order.paid", "order_id": "A-1", "amount": "10.00"}'
SECRET = "ptw_unit-secret"


def _header(secret=SECRET):
    return affiliate.sign(secret, BODY, FIXED)


def _refusal(header, now):
    with pytest.raises(affiliate.AffiliateError) as caught:
        affiliate.verify_signature(header, BODY, SECRET, now=now)
    return caught.value.status, caught.value.code


@pytest.mark.parametrize("now", [FIXED, FIXED + 300, FIXED - 300, FIXED + 300.9])
def test_the_edge_of_the_window_is_accepted(now):
    assert affiliate.verify_signature(_header(), BODY, SECRET, now=now) is None


@pytest.mark.parametrize("now", [FIXED + 301, FIXED - 301])
def test_one_second_beyond_the_window_is_refused(now):
    assert _refusal(_header(), now) == (401, "stale_signature")


def test_the_window_stays_five_minutes():
    assert affiliate.SIGNATURE_TOLERANCE_SECONDS == 300


@pytest.mark.parametrize("header", ["", None])
def test_a_missing_signature_is_refused_whatever_the_clock(header):
    assert _refusal(header, FIXED + 10_000) == (401, "bad_signature")


def test_the_age_check_runs_before_the_mac_check():
    wrong_mac = _header("ptw_other-secret")
    assert _refusal(wrong_mac, FIXED + 301) == (401, "stale_signature")
    assert _refusal(wrong_mac, FIXED) == (401, "bad_signature")
