"""Unit checks for FastAPI route registration, Pydantic validation, and zero Flask imports."""
import ast
from pathlib import Path

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

import server
from api import router as domain_router
from api.fastapi_routes import _pattern_to_fastapi_path

REPO_ROOT = Path(__file__).resolve().parents[3]
BASE = "http://localhost:8000"
ORIGIN = {"Origin": BASE}


def _iter_api_routes(routes):
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
            continue
        for value in vars(route).values():
            if isinstance(value, list) and value and isinstance(value[0], APIRoute):
                yield from value
            elif hasattr(value, "routes"):
                yield from _iter_api_routes(value.routes)


def test_every_route_table_entry_is_registered_on_fastapi_app():
    app = server.create_app()
    registered = {
        (method, route.path): route.name
        for route in _iter_api_routes(app.routes)
        for method in (route.methods or ())
    }

    for method, pattern, _access, action in domain_router.ROUTES:
        path, _validators = _pattern_to_fastapi_path(pattern)
        assert "(?P<" not in path and "(" not in path, (action, pattern, path)
        assert (method, path) in registered, f"Missing FastAPI route for {action}: {method} {path}"
        assert registered[(method, path)] in (action, f"route_{action}"), (
            action,
            registered[(method, path)],
        )


def test_pydantic_validation_errors_return_localized_400_json(partner_user):
    client = TestClient(server.create_app(), base_url=BASE)
    login = client.post(
        "/api/auth/login",
        json={
            "email": partner_user["email"],
            "password": partner_user["plain_password"],
            "role": "partner",
        },
        headers=ORIGIN,
    )
    assert login.status_code == 200

    # Empty prompt in Polish and English
    for lang, expected in (
        ("pl", "Wpisz wiadomość do asystenta."),
        ("en", "Type a message to the assistant."),
    ):
        resp = client.post(
            "/api/agent/chat",
            json={"prompt": "   "},
            headers={**ORIGIN, "Accept-Language": lang},
        )
        assert resp.status_code == 400
        assert resp.json() == {"error": expected}

    # Oversized prompt rejected by Pydantic before hitting the assistant backend
    too_long = client.post(
        "/api/agent/chat",
        json={"prompt": "a" * 4001},
        headers={**ORIGIN, "Accept-Language": "en"},
    )
    assert too_long.status_code == 400
    assert "4000" in too_long.json()["error"]

    # Non-string prompt rejected cleanly as 400 rather than 422
    wrong_type = client.post(
        "/api/agent/chat",
        json={"prompt": ["not", "a", "string"]},
        headers={**ORIGIN, "Accept-Language": "en"},
    )
    assert wrong_type.status_code == 400
    assert wrong_type.json() == {"error": "Type a message to the assistant."}


def test_fastapi_docs_and_openapi_are_disabled():
    client = TestClient(server.create_app(), base_url=BASE)
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_runtime_modules_have_no_flask_or_werkzeug_imports():
    forbidden = {"flask", "werkzeug", "gunicorn"}
    targets = [REPO_ROOT / "server.py", REPO_ROOT / "uvicorn_server.py"]
    for path in (REPO_ROOT / "api").rglob("*.py"):
        if "tests" in path.parts:
            continue
        targets.append(path)

    offenders = []
    for file_path in targets:
        tree = ast.parse(file_path.read_text(encoding="utf-8"), filename=str(file_path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".", 1)[0]
                    if root in forbidden:
                        offenders.append((str(file_path.relative_to(REPO_ROOT)), alias.name))
            elif isinstance(node, ast.ImportFrom) and node.module:
                root = node.module.split(".", 1)[0]
                if root in forbidden:
                    offenders.append((str(file_path.relative_to(REPO_ROOT)), node.module))

    assert offenders == [], f"Unexpected legacy web framework imports: {offenders}"


def test_the_web_server_knows_what_to_do_with_every_route(monkeypatch):
    """The route table is shared, the dispatcher is not: a new action must be added to it."""
    from collections import defaultdict
    from unittest.mock import MagicMock

    from api import fastapi_routes

    monkeypatch.setattr(fastapi_routes, "domain_router", MagicMock())

    def known(action):
        try:
            answer = fastapi_routes._dispatch_action(action, MagicMock(), {"id": 1}, defaultdict(lambda: "1"), {}, {})
        except Exception:
            return True  # it reached a handler, which is a stand-in here
        return not (isinstance(answer, tuple) and answer[0] == 404)

    assert [action for *_, action in domain_router.ROUTES if not known(action)] == []
    assert not known("made_up_action")
