"""Concurrent async and multi-threaded RLS isolation tests for the FastAPI ASGI app."""
import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

import server
from api import agent
from api.db import get_conn
from api.postgres import current_db_context, no_context, system_context, user_context
from api.tests.integration import gateway_helpers as gh

ORIGIN = {"Origin": "http://localhost:8000"}
BASE = "http://localhost:8000"


def _login_cookie(client: TestClient, user: dict) -> str:
    resp = client.post(
        "/api/auth/login",
        json={
            "email": user["email"],
            "password": user["plain_password"],
            "role": user["role"],
        },
        headers=ORIGIN,
    )
    assert resp.status_code == 200, resp.text
    return resp.headers["set-cookie"].split(";", 1)[0]


def _seed_isolation_world(admin_user, partner_a, partner_b):
    """Seed distinct private rows for Partner A, Partner B, and Admin."""
    with system_context("seed fastapi concurrency test"), get_conn() as conn:
        # Distinct leads
        conn.execute(
            """INSERT INTO leads
               (id, client_name, client_email, company, value, partner_id, status, nip)
               VALUES (?, ?, ?, ?, ?, ?, 'new', ?)""",
            ("LD-CONC-A", "Alice Alpha", "alice@alpha.test", "CompanyAlphaSecret", 12000, partner_a["id"], "5260001111"),
        )
        conn.execute(
            """INSERT INTO leads
               (id, client_name, client_email, company, value, partner_id, status, nip)
               VALUES (?, ?, ?, ?, ?, ?, 'new', ?)""",
            ("LD-CONC-B", "Bob Beta", "bob@beta.test", "CompanyBetaSecret", 25000, partner_b["id"], "5260002222"),
        )

        # Distinct notifications
        conn.execute(
            "INSERT INTO notifications (user_id, title, body) VALUES (?, ?, ?)",
            (partner_a["id"], "SecretNoteAlpha", "Only for Alpha"),
        )
        conn.execute(
            "INSERT INTO notifications (user_id, title, body) VALUES (?, ?, ?)",
            (partner_b["id"], "SecretNoteBeta", "Only for Beta"),
        )

        # Distinct affiliate links
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('affiliate_enabled', '1') "
            "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
        )
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('affiliate_shop_url', 'https://shop.example.test') "
            "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
        )
        conn.execute(
            "INSERT INTO affiliate_links (partner_id, code) VALUES (?, ?)",
            (partner_a["id"], "alphacode1"),
        )
        conn.execute(
            "INSERT INTO affiliate_links (partner_id, code) VALUES (?, ?)",
            (partner_b["id"], "betacode22"),
        )

        # Distinct assistant conversations
        conn.execute(
            """INSERT INTO agent_conversations (user_id, role, lang, messages_json)
               VALUES (?, 'partner', 'pl', ?)""",
            (
                partner_a["id"],
                '[{"role":"user","content":"SecretPromptAlpha"},{"role":"assistant","content":"SecretReplyAlpha"}]',
            ),
        )
        conn.execute(
            """INSERT INTO agent_conversations (user_id, role, lang, messages_json)
               VALUES (?, 'partner', 'pl', ?)""",
            (
                partner_b["id"],
                '[{"role":"user","content":"SecretPromptBeta"},{"role":"assistant","content":"SecretReplyBeta"}]',
            ),
        )
        conn.execute(
            """INSERT INTO agent_conversations (user_id, role, lang, messages_json)
               VALUES (?, 'admin', 'pl', ?)""",
            (
                admin_user["id"],
                '[{"role":"user","content":"SecretPromptAdmin"},{"role":"assistant","content":"SecretReplyAdmin"}]',
            ),
        )


def test_concurrent_async_requests_isolate_partner_rows_and_conversations(
    admin_user, manager_user, partner_user, partner_user_bronze
):
    observer = gh.create_user("observer", "observer.conc@test.pl")
    observer["plain_password"] = "GatewayPass123!"
    _seed_isolation_world(admin_user, partner_user, partner_user_bronze)

    gh.set_integration_settings(enabled=True, partners=True, field_groups=["basic"])
    key_a = gh.make_key(partner_user, name="alpha-key")
    key_b = gh.make_key(partner_user_bronze, name="beta-key")

    app = server.create_app()
    sync_client = TestClient(app, base_url=BASE)
    cookie_a = _login_cookie(sync_client, partner_user)
    cookie_b = _login_cookie(sync_client, partner_user_bronze)
    cookie_admin = _login_cookie(sync_client, admin_user)
    cookie_manager = _login_cookie(sync_client, manager_user)
    cookie_observer = _login_cookie(sync_client, observer)

    async def _run_burst():
        transport = httpx.ASGITransport(app=app)
        sem = asyncio.Semaphore(20)
        async with httpx.AsyncClient(transport=transport, base_url=BASE) as client:
            tasks = []

            def _add(tag, method, path, headers):
                async def _call():
                    async with sem:
                        resp = await client.request(method, path, headers=headers)
                    return tag, resp.status_code, resp.text
                tasks.append(_call())

            for _ in range(4):
                # Partner A requests
                _add("a_leads", "GET", "/api/leads", {"Cookie": cookie_a})
                _add("a_earnings", "GET", "/api/my-earnings", {"Cookie": cookie_a})
                _add("a_aff", "GET", "/api/affiliate/me", {"Cookie": cookie_a})
                _add("a_agent", "GET", "/api/agent/history", {"Cookie": cookie_a})
                _add("a_notif", "GET", "/api/notifications", {"Cookie": cookie_a})
                _add("a_v1", "GET", "/api/v1/leads", {"Authorization": f"Bearer {key_a}"})

                # Partner B requests
                _add("b_leads", "GET", "/api/leads", {"Cookie": cookie_b})
                _add("b_earnings", "GET", "/api/my-earnings", {"Cookie": cookie_b})
                _add("b_aff", "GET", "/api/affiliate/me", {"Cookie": cookie_b})
                _add("b_agent", "GET", "/api/agent/history", {"Cookie": cookie_b})
                _add("b_notif", "GET", "/api/notifications", {"Cookie": cookie_b})
                _add("b_v1", "GET", "/api/v1/leads", {"Authorization": f"Bearer {key_b}"})

                # Staff and observer requests
                _add("admin_leads", "GET", "/api/leads", {"Cookie": cookie_admin})
                _add("admin_agent", "GET", "/api/agent/history", {"Cookie": cookie_admin})
                _add("manager_leads", "GET", "/api/leads", {"Cookie": cookie_manager})
                _add("observer_leads", "GET", "/api/leads", {"Cookie": cookie_observer})
                _add("observer_agent", "GET", "/api/agent/history", {"Cookie": cookie_observer})

                # Anonymous requests
                _add("anon_leads", "GET", "/api/leads", {})
                _add("anon_agent", "GET", "/api/agent/history", {})
                _add("anon_v1", "GET", "/api/v1/leads", {})

            return await asyncio.gather(*tasks)

    results = asyncio.run(_run_burst())
    assert len(results) == 80

    for tag, status, text in results:
        if tag.startswith("a_"):
            assert status == 200, (tag, status, text)
            assert "CompanyBetaSecret" not in text
            assert "SecretNoteBeta" not in text
            assert "betacode22" not in text
            assert "SecretPromptBeta" not in text
            assert "SecretPromptAdmin" not in text
            if tag in ("a_leads", "a_v1"):
                assert "CompanyAlphaSecret" in text
            elif tag == "a_aff":
                assert "alphacode1" in text
            elif tag == "a_agent":
                assert "SecretPromptAlpha" in text
            elif tag == "a_notif":
                assert "SecretNoteAlpha" in text
        elif tag.startswith("b_"):
            assert status == 200, (tag, status, text)
            assert "CompanyAlphaSecret" not in text
            assert "SecretNoteAlpha" not in text
            assert "alphacode1" not in text
            assert "SecretPromptAlpha" not in text
            assert "SecretPromptAdmin" not in text
            if tag in ("b_leads", "b_v1"):
                assert "CompanyBetaSecret" in text
            elif tag == "b_aff":
                assert "betacode22" in text
            elif tag == "b_agent":
                assert "SecretPromptBeta" in text
            elif tag == "b_notif":
                assert "SecretNoteBeta" in text
        elif tag == "admin_leads":
            assert status == 200
            assert "CompanyAlphaSecret" in text and "CompanyBetaSecret" in text
        elif tag == "admin_agent":
            assert status == 200
            assert "SecretPromptAdmin" in text
            assert "SecretPromptAlpha" not in text
            assert "SecretPromptBeta" not in text
        elif tag in ("manager_leads", "observer_leads"):
            assert status == 200
            assert "CompanyAlphaSecret" in text and "CompanyBetaSecret" in text
        elif tag == "observer_agent":
            assert status == 403
            assert "SecretPrompt" not in text
        elif tag.startswith("anon_"):
            assert status == 401
            assert "CompanyAlphaSecret" not in text
            assert "CompanyBetaSecret" not in text
            assert "SecretPrompt" not in text


def test_threadpool_concurrent_requests_never_leak_rls_context_across_pooled_connections(
    admin_user, partner_user, partner_user_bronze
):
    _seed_isolation_world(admin_user, partner_user, partner_user_bronze)
    app = server.create_app()
    bootstrap = TestClient(app, base_url=BASE)
    cookie_a = _login_cookie(bootstrap, partner_user)
    cookie_b = _login_cookie(bootstrap, partner_user_bronze)
    cookie_admin = _login_cookie(bootstrap, admin_user)

    def _hit(index: int):
        # Worker threads start without database_context; verify clean reset after each request.
        assert current_db_context() == ("", "")
        with TestClient(app, base_url=BASE) as client:
            slot = index % 4
            if slot == 0:
                resp = client.get("/api/leads", headers={"Cookie": cookie_a})
                assert resp.status_code == 200
                assert "CompanyAlphaSecret" in resp.text
                assert "CompanyBetaSecret" not in resp.text
            elif slot == 1:
                resp = client.get("/api/leads", headers={"Cookie": cookie_b})
                assert resp.status_code == 200
                assert "CompanyBetaSecret" in resp.text
                assert "CompanyAlphaSecret" not in resp.text
            elif slot == 2:
                resp = client.get("/api/agent/history", headers={"Cookie": cookie_admin})
                assert resp.status_code == 200
                assert "SecretPromptAdmin" in resp.text
                assert "SecretPromptAlpha" not in resp.text
                assert "SecretPromptBeta" not in resp.text
            else:
                resp = client.get("/api/leads")
                assert resp.status_code == 401
                assert "CompanyAlphaSecret" not in resp.text
                assert "CompanyBetaSecret" not in resp.text

        # Thread-local context and checked-out pooled DB connection must have empty RLS context.
        assert current_db_context() == ("", "")
        with no_context(), get_conn() as conn:
            row = conn.execute(
                "SELECT current_setting('app.role', true) AS r, "
                "current_setting('app.user_id', true) AS u, "
                "(SELECT COUNT(*) FROM leads) AS visible_leads"
            ).fetchone()
            assert (row["r"] or "") == ""
            assert (row["u"] or "") == ""
            assert row["visible_leads"] == 0
        return index

    with ThreadPoolExecutor(max_workers=12) as pool:
        completed = list(pool.map(_hit, range(48)))
    assert len(completed) == 48


def test_interleaved_knowledge_streaming_preserves_rls_and_resets_context(
    admin_user, partner_user, partner_user_bronze
):
    _seed_isolation_world(admin_user, partner_user, partner_user_bronze)
    app = server.create_app()
    client = TestClient(app, base_url=BASE)
    cookie_admin = _login_cookie(client, admin_user)
    cookie_a = _login_cookie(client, partner_user)
    cookie_b = _login_cookie(client, partner_user_bronze)

    pdf_bytes = b"%PDF-1.4\n" + b"X" * (512 * 1024)
    upload = client.post(
        "/api/knowledge",
        json={
            "title": "Concurrency Guide",
            "filename": "guide.pdf",
            "data": base64.b64encode(pdf_bytes).decode("ascii"),
        },
        headers={**ORIGIN, "Cookie": cookie_admin},
    )
    assert upload.status_code == 201, upload.text
    doc_id = upload.json()["id"]

    async def _interleaved():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=BASE) as async_client:
            async def _stream_doc(cookie: str):
                collected = bytearray()
                async with async_client.stream(
                    "GET", f"/api/knowledge/{doc_id}/file", headers={"Cookie": cookie}
                ) as resp:
                    assert resp.status_code == 200
                    assert "sandbox" in resp.headers["content-security-policy"]
                    async for chunk in resp.aiter_bytes():
                        collected.extend(chunk)
                return bytes(collected)

            async def _fetch_leads(cookie: str):
                resp = await async_client.get("/api/leads", headers={"Cookie": cookie})
                assert resp.status_code == 200
                return resp.text

            results = await asyncio.gather(
                _stream_doc(cookie_a),
                _fetch_leads(cookie_b),
                _stream_doc(cookie_b),
                _fetch_leads(cookie_a),
                _fetch_leads(cookie_b),
            )
            return results

    stream_a, leads_b1, stream_b, leads_a, leads_b2 = asyncio.run(_interleaved())
    assert stream_a == pdf_bytes
    assert stream_b == pdf_bytes
    assert "CompanyAlphaSecret" in leads_a and "CompanyBetaSecret" not in leads_a
    assert "CompanyBetaSecret" in leads_b1 and "CompanyAlphaSecret" not in leads_b1
    assert "CompanyBetaSecret" in leads_b2 and "CompanyAlphaSecret" not in leads_b2

    with no_context(), get_conn() as conn:
        assert conn.execute("SELECT COUNT(*) FROM leads").fetchone()[0] == 0


def test_assistant_conversation_persists_across_independent_fastapi_app_instances(
    partner_user, partner_user_bronze, monkeypatch
):
    monkeypatch.setattr(
        agent,
        "ollama_status",
        lambda: {"available": True, "engine": "ollama", "model": "partnerhub-agent", "message": "ok"},
    )
    turns = iter(["Worker one answer", "Worker two answer"])
    monkeypatch.setattr(
        agent,
        "_request_json",
        lambda path, payload=None, timeout=None: {
            "message": {"role": "assistant", "content": next(turns)}
        },
    )

    worker_one = TestClient(server.create_app(), base_url=BASE)
    worker_two = TestClient(server.create_app(), base_url=BASE)
    cookie_a = _login_cookie(worker_one, partner_user)
    cookie_b = _login_cookie(worker_two, partner_user_bronze)

    r1 = worker_one.post(
        "/api/agent/chat",
        json={"prompt": "Hello from worker one", "lang": "en"},
        headers={**ORIGIN, "Cookie": cookie_a},
    )
    assert r1.status_code == 200
    assert r1.json()["response"] == "Worker one answer"

    # Worker two has no shared process memory and reads the conversation from PostgreSQL.
    hist = worker_two.get("/api/agent/history", headers={"Cookie": cookie_a})
    assert hist.status_code == 200
    assert hist.json()["messages"] == [
        {"role": "user", "content": "Hello from worker one"},
        {"role": "assistant", "content": "Worker one answer"},
    ]

    # Another partner on worker one cannot see Partner A's persisted transcript.
    hist_b = worker_one.get("/api/agent/history", headers={"Cookie": cookie_b})
    assert hist_b.status_code == 200
    assert hist_b.json()["messages"] == []

    # Second turn on worker two appends to the persisted transcript; reset on worker one clears it.
    r2 = worker_two.post(
        "/api/agent/chat",
        json={"prompt": "Follow-up on worker two", "lang": "en"},
        headers={**ORIGIN, "Cookie": cookie_a},
    )
    assert r2.status_code == 200
    assert r2.json()["response"] == "Worker two answer"

    reset = worker_one.post("/api/agent/reset", json={}, headers={**ORIGIN, "Cookie": cookie_a})
    assert reset.status_code == 200
    assert worker_two.get("/api/agent/history", headers={"Cookie": cookie_a}).json()["messages"] == []
