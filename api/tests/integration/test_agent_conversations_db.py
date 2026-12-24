"""PostgreSQL persistence, cross-worker locking and privacy for assistant conversations."""
import threading

from api import agent, db, gdpr
from api.db import get_conn
from api.postgres import system_context, user_context


def _fake_ollama_ok(monkeypatch, reply="Gotowe."):
    monkeypatch.setattr(
        agent,
        "ollama_status",
        lambda: {"available": True, "engine": "ollama", "model": "partnerhub-agent", "message": "ok"},
    )
    seen = []

    def _req(path, payload=None, timeout=None):
        seen.append(payload)
        return {"message": {"role": "assistant", "content": reply}}

    monkeypatch.setattr(agent, "_request_json", _req)
    return seen


def test_conversation_persists_in_postgres_across_turns_and_language_switch(partner_user, monkeypatch):
    seen = _fake_ollama_ok(monkeypatch, reply="Odpowiedź 1")

    with user_context(partner_user):
        status, body = agent.handle_chat(None, partner_user, {"prompt": "Pierwsze pytanie", "lang": "pl"})
        assert status == 200
        assert body["response"] == "Odpowiedź 1"

        # Simulate a second worker with zero local state reading history from PostgreSQL.
        h_status, history = agent.handle_history(None, partner_user)
        assert h_status == 200
        assert history["messages"] == [
            {"role": "user", "content": "Pierwsze pytanie"},
            {"role": "assistant", "content": "Odpowiedź 1"},
        ]

        # Switching language rewrites the system instruction while keeping prior history.
        status2, _ = agent.handle_chat(None, partner_user, {"prompt": "Second question", "lang": "en"})
        assert status2 == 200
        sent_messages = seen[-1]["messages"]
        assert sent_messages[0]["role"] == "system"
        assert "Always answer in English" in sent_messages[0]["content"]
        assert [m["content"] for m in sent_messages[1:] if m["role"] == "user"] == [
            "Pierwsze pytanie",
            "Second question",
        ]

        # Reset clears the persisted row.
        r_status, _ = agent.handle_reset(None, partner_user, {})
        assert r_status == 200
        _, empty = agent.handle_history(None, partner_user)
        assert empty["messages"] == []


def test_expired_conversation_is_pruned_on_read_and_maintenance(partner_user, monkeypatch):
    _fake_ollama_ok(monkeypatch, reply="Stara odpowiedź")
    with user_context(partner_user):
        status, _ = agent.handle_chat(None, partner_user, {"prompt": "Stare pytanie", "lang": "pl"})
        assert status == 200

    with system_context("age conversation"), get_conn() as conn:
        conn.execute(
            "UPDATE agent_conversations SET last_active = now() - INTERVAL '31 minutes' WHERE user_id = ?",
            (partner_user["id"],),
        )

    with user_context(partner_user):
        _, history = agent.handle_history(None, partner_user)
        assert history["messages"] == []

    # Re-create, age again, and verify daily maintenance sweeps it.
    with user_context(partner_user):
        agent.handle_chat(None, partner_user, {"prompt": "Drugie stare", "lang": "pl"})
    with system_context("age conversation again"), get_conn() as conn:
        conn.execute(
            "UPDATE agent_conversations SET last_active = now() - INTERVAL '35 minutes' WHERE user_id = ?",
            (partner_user["id"],),
        )
    removed = db.run_maintenance()
    assert removed["expired_agent_conversations"] == 1


def test_postgres_advisory_lock_rejects_concurrent_turn_across_workers(partner_user, admin_user, monkeypatch):
    monkeypatch.setattr(
        agent,
        "ollama_status",
        lambda: {"available": True, "engine": "ollama", "model": "partnerhub-agent", "message": "ok"},
    )
    entered = threading.Event()
    release = threading.Event()

    def slow_chat(user, prompt, lang="pl"):
        entered.set()
        release.wait(timeout=5)
        return {"response": "Done", "action": None}

    monkeypatch.setattr(agent, "_ollama_chat", slow_chat)
    results = {}

    def worker_one():
        with user_context(partner_user):
            results["first"] = agent.handle_chat(None, partner_user, {"prompt": "Turn 1", "lang": "pl"})

    t1 = threading.Thread(target=worker_one)
    t1.start()
    assert entered.wait(timeout=5)
    try:
        with user_context(admin_user):
            second_status, second_body = agent.handle_chat(None, admin_user, {"prompt": "Turn 2", "lang": "pl"})
    finally:
        release.set()
        t1.join(timeout=5)

    assert results["first"][0] == 200
    assert second_status == 429
    assert second_body["code"] == "local_model_busy"


def test_gdpr_erasure_deletes_agent_conversations(admin_user, partner_user, monkeypatch):
    _fake_ollama_ok(monkeypatch, reply="Zapamiętano")
    with user_context(partner_user):
        status, _ = agent.handle_chat(None, partner_user, {"prompt": "Moje dane osobowe", "lang": "pl"})
        assert status == 200

    with user_context(admin_user):
        gdpr.erase_person(partner_user["email"], actor=admin_user, confirm=True)

    with system_context("verify erasure"), get_conn() as conn:
        count = conn.execute(
            "SELECT count(*) FROM agent_conversations WHERE user_id = ?",
            (partner_user["id"],),
        ).fetchone()[0]
    assert count == 0
