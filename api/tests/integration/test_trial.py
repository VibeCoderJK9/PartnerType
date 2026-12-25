"""What the app says about a trial set by the operator of the instance."""
import pytest

URL = "https://panel.example.test/plan/firma-a"


def _sign_in(call_api, user, role):
    _, body = call_api("POST", "/api/auth/login", body={
        "email": user["email"], "password": user["plain_password"], "role": role})
    return body["token"]


@pytest.fixture
def admin_token(call_api, admin_user):
    return _sign_in(call_api, admin_user, "admin")


@pytest.fixture
def partner_token(call_api, partner_user):
    return _sign_in(call_api, partner_user, "partner")


@pytest.fixture
def trial(monkeypatch):
    def put(ends="2027-01-08", url=URL):
        monkeypatch.setenv("PARTNERTYPE_TRIAL_ENDS", ends)
        monkeypatch.setenv("PARTNERTYPE_BILLING_URL", url)
    return put


def test_the_administrator_sees_the_last_day_and_the_payment_page(call_api, admin_token, trial):
    trial()
    assert call_api("GET", "/api/trial", token=admin_token) == (
        200, {"trial": {"ends_on": "2027-01-08", "billing_url": URL}})


def test_an_instance_without_a_trial_says_so(call_api, admin_token, monkeypatch):
    monkeypatch.delenv("PARTNERTYPE_TRIAL_ENDS", raising=False)
    assert call_api("GET", "/api/trial", token=admin_token) == (200, {"trial": None})


def test_a_partner_is_not_told_about_the_producers_plan(call_api, partner_token, trial):
    trial()
    status, body = call_api("GET", "/api/trial", token=partner_token)
    assert status == 403 and "trial" not in body


@pytest.mark.parametrize("ends,url,expected", [
    ("soon", URL, None),
    ("2027-01-08", "", {"ends_on": "2027-01-08", "billing_url": None}),
    ("2027-01-08", "javascript:alert(1)", {"ends_on": "2027-01-08", "billing_url": None}),
])
def test_a_wrong_setting_never_reaches_the_page(call_api, admin_token, trial, ends, url, expected):
    trial(ends, url)
    assert call_api("GET", "/api/trial", token=admin_token) == (200, {"trial": expected})
