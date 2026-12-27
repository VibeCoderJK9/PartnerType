"""One question to the model, one JSON object back, on every provider."""
import json

import pytest

from api import agent
from api.tests.unit.test_agent_providers import _start_fake_ai_server

SCHEMA = {"type": "object", "properties": {"company": {"type": "string"}}}


@pytest.fixture
def model(monkeypatch):
    """Starts a fake model server that answers with `reply`; returns what it was asked."""
    servers = []

    def start(provider, reply, status=200):
        def respond(_request):
            if status != 200:
                return status, {"error": "x"}
            return 200, {
                "ollama": {"message": {"role": "assistant", "content": reply}},
                "vllm": {"choices": [{"message": {"content": reply}}]},
                "claude": {"content": [{"type": "text", "text": reply}]},
            }[provider]
        server, url, seen = _start_fake_ai_server(respond)
        servers.append(server)
        monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", provider)
        monkeypatch.setattr(agent, "OLLAMA_URL", url)
        monkeypatch.setenv("PARTNERTYPE_VLLM_URL", url)
        monkeypatch.setenv("PARTNERTYPE_VLLM_MODEL", "shared")
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_BASE_URL", url)
        monkeypatch.setenv("PARTNERTYPE_CLAUDE_API_KEY", "synthetic")
        return seen

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("provider", ["ollama", "vllm", "claude"])
def test_every_provider_answers_with_one_object_and_gets_no_tools(model, provider):
    seen = model(provider, 'Here you go:\n```json\n{"company": "Alfa"}\n```')
    assert agent.structured_answer("rules", "the mail", SCHEMA) == {"company": "Alfa"}
    body = seen[-1]["body"]
    # An empty tool list is refused by OpenAI-compatible servers, so the key is absent.
    assert "tools" not in body
    assert "the mail" in json.dumps(body["messages"])


def test_the_local_model_is_held_to_the_schema(model):
    seen = model("ollama", '{"company": "Alfa"}')
    agent.structured_answer("rules", "the mail", SCHEMA)
    assert seen[-1]["body"]["format"] == SCHEMA


def test_reasoning_before_the_answer_is_ignored(model):
    model("ollama", '<think>maybe {"company": "Wrong"}</think>{"company": "Alfa"}')
    assert agent.structured_answer("rules", "x", SCHEMA) == {"company": "Alfa"}


@pytest.mark.parametrize("reply", ["", "no json here", "[1, 2]", '{"company": ', "null"])
def test_anything_but_an_object_is_no_answer(model, reply):
    model("ollama", reply)
    assert agent.structured_answer("rules", "x", SCHEMA) is None


@pytest.mark.parametrize("provider", ["ollama", "vllm", "claude"])
@pytest.mark.parametrize("status", [429, 500])
def test_a_model_that_cannot_answer_now_is_no_answer(model, provider, status):
    model(provider, "", status)
    assert agent.structured_answer("rules", "x", SCHEMA) is None


def test_an_instance_without_the_assistant_asks_nobody(model, monkeypatch):
    seen = model("ollama", "{}")
    monkeypatch.setenv("PARTNERTYPE_AI", "off")
    assert agent.structured_answer("rules", "x", SCHEMA) is None
    assert seen == []


def test_a_wrong_provider_name_is_no_answer(monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "made-up")
    assert agent.structured_answer("rules", "x", SCHEMA) is None


def test_the_local_model_serves_one_question_at_a_time(model):
    seen = model("ollama", "{}")
    with agent._generation_turn_lock() as acquired:
        assert acquired
        assert agent.structured_answer("rules", "x", SCHEMA, wait=0) is None
    assert seen == []
    assert agent.structured_answer("rules", "x", SCHEMA, wait=0) == {}
