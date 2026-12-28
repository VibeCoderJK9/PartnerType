"""Exercise the real FastAPI HTTP boundary using only synthetic files and databases."""

import asyncio
import base64
import json

import pytest
from fastapi import Request, Response
from fastapi.testclient import TestClient

import server
from api import db


@pytest.fixture
def http_app(tmp_path, monkeypatch):
    root = tmp_path / "portal"
    root.mkdir()
    public = {
        "manifest.json": b'{}',
        "sw.js": b"// worker",
        "js/pt-ref.js": b"// public shop snippet",
        "css/main.css": b"body {}",
        "img/logo.svg": b"<svg></svg>",
    }
    spa_index = b'<!DOCTYPE html><html lang="en"><body><div id="root"></div></body></html>'
    spa_bundle = b"// compiled react spa bundle"
    dist_app = root / "dist" / "app"
    (dist_app / "assets").mkdir(parents=True, exist_ok=True)
    (dist_app / "index.html").write_bytes(spa_index)
    (dist_app / "assets" / "index-abc.js").write_bytes(spa_bundle)
    private = [
        "database.db", "database.db-wal", "database.db-shm", ".env",
        ".git/config", ".planning/STATE.md", "backups/customer.db",
        "server.py", "requirements.txt", "node_modules/package/index.js",
        "js/__tests__/app.test.js", "js/private.db", "img/.secret.svg",
        "pages/admin/notes.txt",
    ]
    for path, data in list(public.items()) + [(p, b"PRIVATE-CANARY") for p in private]:
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    sibling = tmp_path / "portal-private"
    sibling.mkdir()
    (sibling / "secret.js").write_bytes(b"PRIVATE-CANARY")
    (root / "js" / "outside.js").symlink_to(sibling / "secret.js")
    (root / "js" / "inside.js").symlink_to(root / "database.db")
    (root / "js" / "alias.js").symlink_to(root / "js" / "pt-ref.js")

    monkeypatch.setattr(server, "STATIC_DIR", root)
    monkeypatch.setattr(server, "DIST_APP_DIR", dist_app)
    client = TestClient(server.create_app(), raise_server_exceptions=False)

    def request(path):
        response = client.get(path, follow_redirects=False)
        return response.status_code, response.headers, response.content

    return request, public, spa_index


def test_public_pages_and_assets_still_load(http_app):
    request, public, spa_index = http_app
    for path, contents in public.items():
        status, headers, body = request("/" + path + "?v=123")
        assert status == 200, path
        assert body == contents
        assert headers["X-Content-Type-Options"] == "nosniff"
    for spa_path in (
        "/", "/index.html", "/register", "/register.html", "/set-password.html",
        "/partner/dashboard", "/admin/settings", "/pages/admin/settings.html",
        "/pages/oauth/consent.html",
    ):
        status, headers, body = request(spa_path)
        assert status == 200, spa_path
        assert body == spa_index
        assert headers["X-Content-Type-Options"] == "nosniff"
    asset_status, asset_headers, asset_body = request("/assets/index-abc.js")
    assert asset_status == 200
    assert asset_body == b"// compiled react spa bundle"
    assert "immutable" in asset_headers["Cache-Control"]


@pytest.mark.parametrize("path", [
    "/database.db", "/database.db-wal", "/database.db-shm", "/.env",
    "/.git/config", "/.planning/STATE.md", "/backups/customer.db",
    "/server.py", "/requirements.txt", "/node_modules/package/index.js",
    "/js/__tests__/app.test.js", "/js/private.db", "/img/.secret.svg",
    "/pages/admin/notes.txt", "/js/outside.js", "/js/inside.js",
    "/../portal-private/secret.js", "/js/../../portal-private/secret.js",
    "/js/../database.db", "/js/%2e%2e/database.db", "/%2eenv",
    "/js/%2f..%2fdatabase.db", "/js/app.js%00", "/js//app.js",
])
def test_private_files_and_traversal_are_not_served(http_app, path):
    status, _, body = http_app[0](path)
    assert status == 404
    assert b"PRIVATE-CANARY" not in body


def test_missing_files_return_404_instead_of_the_login_page(http_app):
    request = http_app[0]
    for path in ("/js/missing.js", "/pages/admin/missing.html", "/missing", "/css/"):
        assert request(path)[0] == 404


def test_symlink_to_a_public_asset_remains_available(http_app):
    assert http_app[0]("/js/alias.js")[2] == b"// public shop snippet"


def test_health_is_public_uncached_json(http_app):
    status, headers, body = http_app[0]("/health")
    assert status == 200
    assert json.loads(body) == {"status": "ok"}
    assert headers["Content-Type"].startswith("application/json")
    assert headers["Cache-Control"] == "no-store"
    assert int(headers["Content-Length"]) == len(body)


def test_health_reports_unavailable_without_disclosing_data(http_app, monkeypatch):
    def unavailable():
        raise RuntimeError('PRIVATE-CANARY')
    monkeypatch.setattr(db, 'check_schema', unavailable)
    status, headers, body = http_app[0]('/health')
    assert status == 503
    assert b'PRIVATE-CANARY' not in body
    assert headers['Cache-Control'] == 'no-store'


def test_unknown_api_is_json_404_not_empty_success(http_app):
    status, headers, body = http_app[0]('/api/does-not-exist')
    assert status == 404
    assert headers['Cache-Control'] == 'no-store'


def test_real_fastapi_login_cookie_csrf_and_no_store(admin_user):
    client = TestClient(server.create_app(), base_url="http://localhost:8000")
    body = {'email': admin_user['email'], 'password': admin_user['plain_password'], 'role': 'admin'}
    assert client.post('/api/auth/login', json=body).status_code == 403
    response = client.post('/api/auth/login', json=body, headers={'Origin': 'http://localhost:8000'})
    assert response.status_code == 200
    assert 'HttpOnly' in response.headers['Set-Cookie']
    assert 'SameSite=Strict' in response.headers['Set-Cookie']
    assert response.headers['Cache-Control'] == 'no-store'
    assert client.get('/api/auth/me').status_code == 200
    assert client.patch('/api/settings', json={'company_name': 'attack'}, headers={'Origin': 'https://evil.example'}).status_code == 403


def test_transport_error_never_logs_url_cookie_or_exception_text(caplog):
    app = server.create_app()

    @app.get("/api/__crash/{secret}")
    def crash(secret: str):
        raise RuntimeError("SECRET-EXCEPTION-CANARY")
    app.router.routes.insert(0, app.router.routes.pop())

    client = TestClient(app, raise_server_exceptions=False)
    response = client.get(
        "/api/__crash/SECRET-PATH-CANARY",
        headers={"Cookie": "secret=SECRET-COOKIE-CANARY"},
    )
    assert response.status_code == 500
    server_logs = "\n".join(
        r.getMessage() for r in caplog.records if not r.name.startswith("httpx")
    )
    assert "transport_error" in server_logs
    assert "SECRET-" not in server_logs
    assert b"SECRET-" not in response.content


def test_every_response_carries_the_browser_side_defences(admin_user):
    """Headers the application cannot enforce on its own: framing, referrer
    leakage, and where scripts, styles and form posts may come from or go."""
    response = TestClient(server.create_app()).get('/index.html')

    policy = response.headers['Content-Security-Policy']
    assert "frame-ancestors 'none'" in policy
    assert "object-src 'none'" in policy
    assert "form-action 'self'" in policy
    assert "base-uri 'self'" in policy
    assert "script-src 'self'" in policy
    assert "script-src 'self' 'unsafe-inline'" not in policy
    assert "style-src-elem 'self'" in policy
    assert "style-src-elem 'self' 'unsafe-inline'" not in policy
    assert "style-src-attr 'unsafe-inline'" in policy
    assert "style-src 'self' 'unsafe-inline'" in policy
    assert "connect-src 'self'" in policy
    assert "font-src 'self'" in policy
    assert "https://" not in policy
    assert response.headers['X-Frame-Options'] == 'DENY'
    assert response.headers['Referrer-Policy'] == 'no-referrer'
    assert 'camera=()' in response.headers['Permissions-Policy']


def test_the_api_carries_them_too_and_still_forbids_caching(admin_user):
    response = TestClient(server.create_app()).get('/api/auth/me')

    assert response.headers['Cache-Control'] == 'no-store'
    assert "frame-ancestors 'none'" in response.headers['Content-Security-Policy']


@pytest.mark.parametrize("hops,expected", [(None, "172.18.0.1"), ("2", "203.0.113.7")])
def test_the_client_address_survives_the_proxies_in_front(monkeypatch, hops, expected):
    if hops:
        monkeypatch.setenv("PARTNERTYPE_PROXY_HOPS", hops)
    else:
        monkeypatch.delenv("PARTNERTYPE_PROXY_HOPS", raising=False)
    app = server.create_app()

    @app.get("/__probe")
    def probe(request: Request):
        return Response(content=request.client.host if request.client else "", media_type="text/plain")
    app.router.routes.insert(0, app.router.routes.pop())

    response = TestClient(app, client=("172.18.0.5", 0)).get(
        "/__probe",
        headers={"X-Forwarded-For": "203.0.113.7, 172.18.0.1", "X-Forwarded-Proto": "https"},
    )

    assert response.text == expected


def test_locales_script_serves_every_locale_file():
    from pathlib import Path as _Path

    response = TestClient(server.create_app()).get('/locales.js')
    assert response.status_code == 200
    assert response.headers['content-type'].split(';')[0] == 'text/javascript'
    body = response.text
    assert body.startswith('window.PT_LOCALES = {')
    shipped = json.loads(body[len('window.PT_LOCALES = '):].rstrip().rstrip(';'))
    on_disk = {path.stem for path in (_Path(server.__file__).parent / 'locales').glob('*.json')}
    assert set(shipped) == on_disk
    assert shipped['pl']['meta']['name'] == 'Polski'


def test_only_the_document_upload_may_send_more_than_one_megabyte(admin_user):
    client = TestClient(server.create_app(), base_url="http://localhost:8000")
    origin = {'Origin': 'http://localhost:8000'}
    body = {'email': admin_user['email'], 'password': admin_user['plain_password'], 'role': 'admin'}
    assert client.post('/api/auth/login', json=body, headers=origin).status_code == 200
    pdf = b'%PDF-1.4\n' + b'0' * (2 * 1024 * 1024)
    upload = {'title': 'Large price list', 'filename': 'price-list.pdf', 'data': base64.b64encode(pdf).decode()}
    response = client.post('/api/knowledge', json=upload, headers=origin)
    assert response.status_code == 201, response.json()
    doc_id = response.json()['id']

    chunks = []
    with client.stream('GET', f"/api/knowledge/{doc_id}/file") as streamed:
        assert streamed.status_code == 200
        assert streamed.headers['Content-Length'] == str(len(pdf))
        assert streamed.headers['Content-Type'] == 'application/pdf'
        assert streamed.headers['Content-Disposition'].startswith('attachment;')
        assert streamed.headers['Cache-Control'] == 'no-store'
        assert 'sandbox' in streamed.headers['Content-Security-Policy']
        for part in streamed.iter_bytes():
            chunks.append(part)
    assert len(chunks) > 1
    assert b"".join(chunks) == pdf

    assert client.patch('/api/settings', json={'company_name': 'x' * (1024 * 1024 + 1)},
                        headers=origin).status_code == 413


def _signed_in(user):
    app = server.create_app()
    client = TestClient(app, base_url="http://localhost:8000")
    body = {'email': user['email'], 'password': user['plain_password'], 'role': user['role']}
    resp = client.post('/api/auth/login', json=body, headers={'Origin': 'http://localhost:8000'})
    assert resp.status_code == 200
    cookie = resp.headers['set-cookie'].split(';', 1)[0]
    return app, client, cookie


def _send_unread_asgi(app, size: int, *, cookie: str | None = None, origin: str = 'http://localhost:8000'):
    """Invoke the ASGI app with a declared Content-Length and a receive() that fails if called."""
    raw_headers = [
        (b"host", b"localhost:8000"),
        (b"content-type", b"application/json"),
        (b"content-length", str(size).encode("ascii")),
        (b"origin", origin.encode("latin-1")),
    ]
    if cookie:
        raw_headers.append((b"cookie", cookie.encode("latin-1")))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/knowledge",
        "raw_path": b"/api/knowledge",
        "query_string": b"",
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("localhost", 8000),
    }

    async def unread_receive():
        raise AssertionError("the request body was read")

    captured = {"status": None, "body": bytearray()}

    async def capture_send(message):
        if message["type"] == "http.response.start":
            captured["status"] = message["status"]
        elif message["type"] == "http.response.body":
            captured["body"].extend(message.get("body", b""))

    asyncio.run(app(scope, unread_receive, capture_send))
    return captured["status"], json.loads(captured["body"].decode("utf-8"))


def test_a_body_over_the_upload_limit_is_refused_before_it_is_read(admin_user):
    from api import knowledge
    app, _, cookie = _signed_in(admin_user)
    status, body = _send_unread_asgi(app, knowledge.MAX_UPLOAD_BODY_BYTES + 1, cookie=cookie)
    assert status == 413
    assert body['error']


def test_a_signed_out_upload_over_one_megabyte_is_refused_unread():
    status, _ = _send_unread_asgi(server.create_app(), 2 * 1024 * 1024)
    assert status == 413


def test_a_partner_upload_over_one_megabyte_is_refused_unread(partner_user):
    app, _, cookie = _signed_in(partner_user)
    status, _ = _send_unread_asgi(app, 2 * 1024 * 1024, cookie=cookie)
    assert status == 413


def test_a_cross_origin_upload_gets_no_larger_limit(admin_user):
    app, _, cookie = _signed_in(admin_user)
    status, _ = _send_unread_asgi(app, 2 * 1024 * 1024, cookie=cookie, origin='https://evil.example')
    assert status == 413


def test_only_a_few_large_uploads_are_buffered_at_once(admin_user, monkeypatch):
    monkeypatch.setattr(server, 'MAX_PARALLEL_LARGE_BODIES', 0)
    _, client, _ = _signed_in(admin_user)
    pdf = b'%PDF-1.4\n' + b'0' * (2 * 1024 * 1024)
    upload = {'title': 'Large price list', 'filename': 'price-list.pdf', 'data': base64.b64encode(pdf).decode()}
    response = client.post('/api/knowledge', json=upload, headers={'Origin': 'http://localhost:8000'})
    assert response.status_code == 503
    assert response.json()['code'] == 'knowledge_busy'
    assert response.json()['error'] == 'Other documents are being uploaded right now. Try again in a moment.'
    assert client.get('/api/knowledge').status_code == 200


@pytest.mark.parametrize('policy', [
    'sandbox allow-scripts allow-same-origin',
    "default-src *; report-uri https://example.com/sandbox",
])
def test_only_the_download_policy_replaces_the_page_policy(policy):
    app = server.create_app()

    @app.get("/api/__csp_probe")
    def csp_probe():
        return Response(
            content="{}",
            media_type="application/json",
            headers={"Content-Security-Policy": policy},
        )
    app.router.routes.insert(0, app.router.routes.pop())

    response = TestClient(app).get('/api/__csp_probe')
    assert response.headers['Content-Security-Policy'].startswith("default-src 'self'")
    assert "frame-ancestors 'none'" in response.headers['Content-Security-Policy']


def test_a_wrong_address_typed_into_a_browser_opens_the_panel():
    client = TestClient(server.create_app())
    browser = {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}

    for route in ("/admin", "/partner/no-such-page", "/no-such-page"):
        page = client.get(route, headers=browser)
        assert page.status_code == 404, route
        assert '<div id="root"></div>' in page.text, route
        assert page.headers["Cache-Control"] == "no-cache"
        # A program that asks for something else still gets a plain answer.
        assert client.get(route, headers={"Accept": "application/json"}).content == b""

    for route in ("/.env", "/api/no-such", "/server.py", "/js/no-such.js", "/assets/no-such", "/admin/%2e%2e/server.py",
                  "/__pycache__/x", "/api/tests"):
        page = client.get(route, headers=browser)
        assert page.status_code == 404, route
        assert '<div id="root"></div>' not in page.text, route


def test_react_foundation_bundle_serves_under_strict_csp_and_blocks_traversal():
    client = TestClient(server.create_app())

    for route in ("/", "/index.html", "/partner/dashboard", "/pages/admin/settings.html", "/app"):
        resp = client.get(route)
        assert resp.status_code == 200, route
        assert 'text/html' in resp.headers['content-type']
        assert "script-src 'self'" in resp.headers['Content-Security-Policy']
        assert "script-src 'self' 'unsafe-inline'" not in resp.headers['Content-Security-Policy']
        assert resp.headers['X-Content-Type-Options'] == 'nosniff'
        assert '<div id="root"></div>' in resp.text

    # Path traversal and source maps / non-allowlisted files stay blocked.
    assert client.get('/app/%2e%2e/server.py').status_code == 404
    assert client.get('/assets/nonexistent.map').status_code == 404
    assert client.get('/pages/admin/nonexistent.html').status_code == 404

    # External merchant storefront snippet stays available at /js/pt-ref.js.
    snippet = client.get('/js/pt-ref.js')
    assert snippet.status_code == 200
    assert 'PartnerTypeRef' in snippet.text
