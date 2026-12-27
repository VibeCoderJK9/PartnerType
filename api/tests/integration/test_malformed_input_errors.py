"""Malformed input is refused with a clean 4xx, never a 500.

A lead id in the URL that is not LD-shaped, and a sign-in e-mail carrying a
control character, used to raise an exception the router could only turn into
a 500 with a correlation id: noise in the log and a confusing answer to a
plainly bad request. Both are now refused as the bad input they are.
"""
import pytest


def _login(call_api, user):
    status, body = call_api("POST", "/api/auth/login", body={
        "email": user["email"], "password": user["plain_password"],
        "role": user["role"],
    })
    assert status == 200, body
    return body["token"]


@pytest.mark.parametrize("bad_id", ["(", "LD", "ld-1", "99999", "\U0001f600"])
def test_get_lead_with_a_malformed_id_is_a_clean_400(call_api, admin_user, bad_id):
    token = _login(call_api, admin_user)
    status, body = call_api("GET", f"/api/leads/{bad_id}", token=token)
    assert status == 400, body


def test_get_lead_with_a_malformed_id_is_400_for_a_partner_too(call_api, partner_user):
    token = _login(call_api, partner_user)
    status, body = call_api("GET", "/api/leads/(", token=token)
    assert status == 400, body


def test_login_with_a_control_character_in_the_email_is_refused_not_500(call_api):
    status, body = call_api("POST", "/api/auth/login", body={
        "email": "a\x00@example.test", "password": "whatever", "role": "partner",
    })
    assert status == 401, body
