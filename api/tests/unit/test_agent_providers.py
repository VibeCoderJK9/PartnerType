"""Unit tests for configurable AI provider adapters (Ollama, vLLM, Claude API).

All external HTTP calls are tested strictly against a local fake HTTP server
bound to 127.0.0.1 with synthetic credentials and zero real API keys.
"""
from __future__ import annotations

import http.server
import json
import threading

import pytest

from api import agent_providers
from api.agent_providers import ProviderBusyError, ProviderUnavailableError


def _start_fake_ai_server(handler_fn):
    requests_seen: list[dict] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _handle(self):
            length = int(self.headers.get("Content-Length") or "0")
            raw = self.rfile.read(length) if length else b""
            body = json.loads(raw.decode("utf-8")) if raw else None
            headers = {k.lower(): v for k, v in self.headers.items()}
            record = {"method": self.command, "path": self.path, "headers": headers, "body": body}
            requests_seen.append(record)
            status, resp_body = handler_fn(record)
            payload = json.dumps(resp_body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            self._handle()

        def do_POST(self):
            self._handle()

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    host, port = srv.server_address
    return srv, f"http://{host}:{port}", requests_seen


def test_active_provider_name_defaults_to_ollama_and_rejects_unknown(monkeypatch):
    monkeypatch.delenv("PARTNERTYPE_AI_PROVIDER", raising=False)
    assert agent_providers.active_provider_name() == "ollama"

    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "vllm")
    assert agent_providers.active_provider_name() == "vllm"

    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "claude")
    assert agent_providers.active_provider_name() == "claude"

    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "unknown-engine")
    with pytest.raises(ValueError, match="PARTNERTYPE_AI_PROVIDER"):
        agent_providers.active_provider_name()


def test_vllm_status_and_chat_round_against_fake_openai_server(monkeypatch):
    def fake_vllm(req):
        if req["method"] == "GET" and req["path"] == "/v1/models":
            return 200, {"data": [{"id": "qwen3-8b-shared"}]}
        if req["method"] == "POST" and req["path"] == "/v1/chat/completions":
            return 200, {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [{
                            "id": "call_1",
                            "type": "function",
                            "function": {
                                "name": "list_leads",
                                "arguments": json.dumps({"limit": 5}),
                            },
                        }],
                    }
                }],
                "usage": {"prompt_tokens": 120, "completion_tokens": 18},
            }
        return 404, {"error": "not found"}

    srv, base_url, seen = _start_fake_ai_server(fake_vllm)
    try:
        monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "vllm")
        monkeypatch.setenv("PARTNERTYPE_VLLM_URL", base_url)
        monkeypatch.setenv("PARTNERTYPE_VLLM_MODEL", "qwen3-8b-shared")
        monkeypatch.setenv("PARTNERTYPE_VLLM_API_KEY", "synthetic-vllm-token")

        status = agent_providers.vllm_status()
        assert status["available"] is True
        assert status["engine"] == "vllm"
        assert status["model"] == "qwen3-8b-shared"

        turn = agent_providers.vllm_chat_round(
            [{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
            [{"type": "function", "function": {"name": "list_leads", "parameters": {"type": "object"}}}],
            timeout=10.0,
        )
        assert turn.tool_calls[0]["function"]["name"] == "list_leads"
        assert turn.prompt_tokens == 120
        assert turn.eval_tokens == 18
        assert seen[-1]["headers"]["authorization"] == "Bearer synthetic-vllm-token"
    finally:
        srv.shutdown()
        srv.server_close()


def test_claude_status_and_chat_round_against_local_fake_server(monkeypatch, tmp_path):
    def fake_claude(req):
        if req["method"] == "POST" and req["path"] == "/v1/messages":
            if req["body"]["messages"][-1]["content"] == "trigger-429":
                return 429, {"error": {"type": "rate_limit_error"}}
            return 200, {
                "id": "msg_fake_1",
                "type": "message",
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "Checking your pipeline."},
                    {
                        "type": "tool_use",
                        "id": "toolu_01",
                        "name": "get_stats",
                        "input": {},
                    },
                ],
                "usage": {"input_tokens": 210, "output_tokens": 42},
            }
        return 404, {"error": "unknown"}

    srv, base_url, seen = _start_fake_ai_server(fake_claude)
    try:
        key_file = tmp_path / "claude_key"
        key_file.write_text("sk-ant-synthetic-test-key-only\n")
        monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "claude")
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_BASE_URL", base_url)
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_MODEL", "claude-sonnet-4-5")
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_API_KEY_FILE", str(key_file))

        status = agent_providers.claude_status()
        assert status["available"] is True
        assert status["engine"] == "claude"
        assert status["model"] == "claude-sonnet-4-5"

        turn = agent_providers.claude_chat_round(
            [
                {"role": "system", "content": "Be brief."},
                {"role": "user", "content": "Show stats"},
            ],
            [{"type": "function", "function": {"name": "get_stats", "description": "Stats", "parameters": {"type": "object"}}}],
            timeout=10.0,
        )
        assert turn.content == "Checking your pipeline."
        assert turn.tool_calls == [
            {"id": "toolu_01", "function": {"name": "get_stats", "arguments": {}}}
        ]
        assert turn.prompt_tokens == 210
        assert turn.eval_tokens == 42

        req = seen[-1]
        assert req["headers"]["x-api-key"] == "sk-ant-synthetic-test-key-only"
        assert req["headers"]["anthropic-version"] == agent_providers.ANTHROPIC_VERSION
        assert req["body"]["system"] == "Be brief."
        assert req["body"]["tools"][0]["name"] == "get_stats"
        assert "input_schema" in req["body"]["tools"][0]

        with pytest.raises(ProviderBusyError):
            agent_providers.claude_chat_round(
                [{"role": "user", "content": "trigger-429"}], [], timeout=5.0
            )
    finally:
        srv.shutdown()
        srv.server_close()


def test_claude_missing_key_reports_unavailable(monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "claude")
    monkeypatch.delenv("PARTNERTYPE_CLAUDE_API_KEY", raising=False)
    monkeypatch.delenv("PARTNERTYPE_CLAUDE_API_KEY_FILE", raising=False)
    status = agent_providers.claude_status()
    assert status["available"] is False
    with pytest.raises(ProviderUnavailableError):
        agent_providers.claude_chat_round([{"role": "user", "content": "hi"}], [], timeout=5.0)
