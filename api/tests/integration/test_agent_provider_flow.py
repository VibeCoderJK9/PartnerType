"""Integration tests for end-to-end agent turns across vLLM and Claude fake servers.

Verifies that role-based tool filtering, execution-time role enforcement,
and human-confirmed action cards behave identically across every AI provider.
"""
from __future__ import annotations

import json

from api import agent
from api.db import get_conn
from api.postgres import user_context
from api.tests.unit.test_agent_providers import _start_fake_ai_server


def test_claude_provider_executes_read_tool_and_proposes_human_confirmed_lead_action(
    admin_user, sample_lead, monkeypatch
):
    call_count = {"n": 0}

    def fake_claude(req):
        call_count["n"] += 1
        body = req["body"]
        if call_count["n"] == 1:
            return 200, {
                "content": [{
                    "type": "tool_use",
                    "id": "toolu_1",
                    "name": "list_leads",
                    "input": {},
                }],
                "usage": {"input_tokens": 100, "output_tokens": 20},
            }
        # Round 2 sees tool_result from round 1, then proposes a write action.
        assert body["messages"][-1]["role"] == "user"
        assert body["messages"][-1]["content"][0]["type"] == "tool_result"
        return 200, {
            "content": [{
                "type": "tool_use",
                "id": "toolu_2",
                "name": "prepare_update_lead_status",
                "input": {"lead_id": sample_lead["id"], "new_status": "accepted"},
            }],
            "usage": {"input_tokens": 180, "output_tokens": 25},
        }

    srv, base_url, seen = _start_fake_ai_server(fake_claude)
    try:
        monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "claude")
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_BASE_URL", base_url)
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_MODEL", "claude-sonnet-4-5")
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_API_KEY", "sk-ant-fake-local-only")

        with user_context(admin_user):
            status, payload = agent.handle_chat(None, admin_user, {"prompt": "Move lead to won", "lang": "en"})
            assert status == 200, payload
            assert payload["provider"] == "claude"
            assert payload["model"] == "claude-sonnet-4-5"
            assert payload.get("action") is not None
            action_id = payload["action"]["id"]
            assert action_id
            assert payload["action"]["expires_in"] > 0

            # Crucial invariant: lead registration in PostgreSQL has NOT changed until human click!
            with get_conn() as conn:
                row = conn.execute(
                    "SELECT registration_status FROM leads WHERE id = ?", (sample_lead["id"],)
                ).fetchone()
                assert row["registration_status"] != "accepted"
            # Confirmation token is NEVER fed back into the model.
            assert call_count["n"] == 2
            assert all(action_id not in json.dumps(r["body"]) for r in seen)
    finally:
        srv.shutdown()
        srv.server_close()


def test_vllm_provider_enforces_partner_role_tool_restrictions(partner_user, sample_lead, monkeypatch):
    call_count = {"n": 0}

    def fake_vllm(req):
        if req["method"] == "GET" and req["path"] == "/v1/models":
            return 200, {"data": [{"id": "shared-qwen3"}]}
        call_count["n"] += 1
        if call_count["n"] == 1:
            # Verify partner only receives partner-allowed tool declarations.
            tool_names = {t["function"]["name"] for t in req["body"]["tools"]}
            assert "prepare_update_lead_status" not in tool_names
            # Even if a misbehaving model tries to call an admin tool anyway, execute_tool blocks it.
            return 200, {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [{
                            "id": "call_bad",
                            "type": "function",
                            "function": {
                                "name": "prepare_update_lead_status",
                                "arguments": json.dumps({"lead_id": sample_lead["id"], "status": "won"}),
                            },
                        }],
                    }
                }],
            }
        # Round 2 sees refusal in tool message and returns plain text answer.
        tool_msg = req["body"]["messages"][-1]
        assert tool_msg["role"] == "tool"
        assert '"ok":false' in tool_msg["content"]
        return 200, {
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "You do not have permission to change lead stages.",
                }
            }],
        }

    srv, base_url, _ = _start_fake_ai_server(fake_vllm)
    try:
        monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "vllm")
        monkeypatch.setenv("PARTNERTYPE_VLLM_URL", base_url)
        monkeypatch.setenv("PARTNERTYPE_VLLM_MODEL", "shared-qwen3")

        with user_context(partner_user):
            status, payload = agent.handle_chat(None, partner_user, {"prompt": "Mark lead won", "lang": "en"})
            assert status == 200, payload
            assert payload["provider"] == "vllm"
            assert payload["model"] == "shared-qwen3"
            assert "action" not in payload
            assert "permission" in payload["response"].lower()
    finally:
        srv.shutdown()
        srv.server_close()
