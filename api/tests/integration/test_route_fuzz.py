"""No route answers a malformed request with a 500.

Every route is driven with path parameters that match its own pattern but are
semantically bad (a missing or out-of-range id, odd characters), and write
routes also with malformed bodies (wrong types, control characters, unknown
fields). A handler may answer 400, 401, 403, 404, 409, 413 or 422 -- any
considered refusal -- but never a 500: an unhandled exception on plainly bad
input is a bug, and a 500 with a correlation id is a poor answer to it.
"""
import json
import re

import pytest

from api.router import ROUTES


_GROUP = re.compile(r"\(\?P<\w+>")
# Tokens tried for each path group; only those that still match the route's
# own sub-pattern are kept, so the request always reaches the handler.
_TOKENS = ["(", "0", "999999999999999999", "LD-ZZZZZZ", "zzz", "x",
           "a@b.pl", "-1", "..", "%2e", "AAAAAAAAAAAAAAAA" * 2]
# Malformed bodies for write methods.
_BODIES = [
    {},
    {"status": {"nested": "object"}},
    {"id": [], "value": "NaN", "amount": "not-a-number"},
    {"name": 12345, "email": ["x"], "active": "yes"},
    {"\u0000": "nul-key", "note": "a\u0000b"},
    {"data": "!!!!not-base64!!!!"},
]


def _group_spans(pattern):
    spans, i = [], 0
    while True:
        m = _GROUP.search(pattern, i)
        if not m:
            return spans
        start, depth, k = m.start(), 0, m.start()
        while k < len(pattern):
            if pattern[k] == "\\":
                k += 2
                continue
            if pattern[k] == "(":
                depth += 1
            elif pattern[k] == ")":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        spans.append((start, k + 1))
        i = k + 1


def _concrete_urls(pattern):
    spans = _group_spans(pattern)
    if not spans:
        return [pattern.strip("^$")]
    urls = set()
    for token in _TOKENS:
        built = pattern
        for (s, e) in reversed(spans):
            built = built[:s] + token + built[e:]
        candidate = built.strip("^$")
        if "/" in token:
            continue
        if re.match(pattern, candidate) and re.fullmatch(pattern.strip("^$"),
                                                          candidate):
            urls.add(candidate)
    return sorted(urls)


def _login(call_api, user):
    status, body = call_api("POST", "/api/auth/login", body={
        "email": user["email"], "password": user["plain_password"],
        "role": user["role"],
    })
    assert status == 200, body
    return body["token"]


def test_no_route_answers_malformed_input_with_a_500(
    call_api, admin_user, partner_user
):
    tokens = {
        "admin": _login(call_api, admin_user),
        "partner": _login(call_api, partner_user),
        "anon": None,
    }
    offenders = []
    exercised = 0
    grouped_without_urls = []
    for method, pattern, _access, _action in ROUTES:
        urls = _concrete_urls(pattern)
        if "(?P<" in pattern and not urls:
            grouped_without_urls.append(f"{method} {pattern}")
        for url in urls:
            if url.startswith("/api/auth/login"):
                continue  # covered by its own tests; avoid lockout noise here
            bodies = _BODIES if method in ("POST", "PUT", "PATCH", "DELETE") else [None]
            exercised += 1
            for who, token in tokens.items():
                for body in bodies:
                    try:
                        status, data = call_api(
                            method, url, body=body, token=token)
                    except Exception as exc:  # a raised exception is a 500 too
                        offenders.append(
                            f"{method} {url} [{who}] body={json.dumps(body)[:40]}"
                            f" -> RAISED {type(exc).__name__}: {exc}")
                        continue
                    if status == 500:
                        offenders.append(
                            f"{method} {url} [{who}] body={json.dumps(body)[:40]}"
                            f" -> 500 {json.dumps(data)[:80]}")
    assert not grouped_without_urls, (
        "the URL generator produced nothing for grouped routes (the fuzz would "
        "be a false green):\n" + "\n".join(grouped_without_urls))
    assert exercised >= 150, (
        f"only {exercised} route/url combinations exercised; expected the whole "
        "table -- the generator or the ROUTES import is broken")
    assert not offenders, "routes answered 500 on malformed input:\n" + "\n".join(
        sorted(set(offenders)))
