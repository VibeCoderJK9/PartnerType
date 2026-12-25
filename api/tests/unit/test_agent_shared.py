"""What a busy Ollama engine means to the person asking."""
import io
import urllib.error

import pytest

from api import agent


class Captured:
    def __init__(self, error=None):
        self.error, self.request = error, None

    def open(self, request, timeout):
        self.request = request
        if self.error:
            raise self.error
        return io.BytesIO(b'{"models": []}')


def test_a_busy_engine_is_busy_not_broken(monkeypatch):
    busy = urllib.error.HTTPError("http://127.0.0.1:11434/api/chat", 429, "busy", {}, io.BytesIO(b"{}"))
    monkeypatch.setattr(agent, "_local_opener", Captured(busy))
    with pytest.raises(agent.OllamaBusyError):
        agent._request_json("/api/chat", {"model": "partnerhub-agent"})


def test_the_person_is_told_to_try_again_and_the_question_is_not_kept(monkeypatch, partner_user):
    monkeypatch.setattr(agent, "ollama_status", lambda: {"available": True, "model": "partnerhub-agent", "message": ""})

    def busy(user, prompt, lang="pl"):
        agent._messages_for(user, prompt, lang)
        raise agent.OllamaBusyError("busy")

    monkeypatch.setattr(agent, "_ollama_chat", busy)
    status, body = agent.handle_chat(None, partner_user, {"prompt": "Pokaż moje leady"})

    assert status == 429 and body["code"] == "local_model_busy"
    session = agent._load_conversation(partner_user)
    assert session is not None
    assert all(message.get("content") != "Pokaż moje leady" for message in session["messages"])


def test_a_used_up_allowance_is_not_called_busy(monkeypatch, partner_user):
    monkeypatch.setattr(agent, "ollama_status", lambda: {"available": True, "model": "m", "message": ""})
    monkeypatch.setenv("PARTNERTYPE_AI_PROVIDER", "vllm")

    def spent(messages, declarations, timeout):
        raise agent.agent_providers.ProviderQuotaError("spent")

    monkeypatch.setattr(agent.agent_providers, "vllm_chat_round", spent)
    status, body = agent.handle_chat(None, partner_user, {"prompt": "Show my leads", "lang": "en"})

    assert status == 429 and body["code"] == "assistant_quota"
    assert "limit asystenta" in body["error"]
    session = agent._load_conversation(partner_user)
    assert session is not None
    assert all(message.get("content") != "Show my leads" for message in session["messages"])


@pytest.mark.parametrize("answer,expected", [
    (b'{"code": "quota", "error": "spent"}', "ProviderQuotaError"),
    (b'{"code": "busy"}', "ProviderBusyError"),
    (b'{"error": {"type": "rate_limit_error"}}', "ProviderBusyError"),
    (b'["quota"]', "ProviderBusyError"),
    (b"not json", "ProviderBusyError"),
])
def test_only_an_explicit_quota_answer_counts_as_a_used_up_allowance(monkeypatch, answer, expected):
    refused = urllib.error.HTTPError("http://ai-gateway:11434/v1", 429, "no", {}, io.BytesIO(answer))
    monkeypatch.setattr(agent.agent_providers, "_opener_for", lambda url: Captured(refused))
    with pytest.raises(agent.agent_providers.ProviderUnavailableError) as caught:
        agent.agent_providers._http_json("http://ai-gateway:11434/v1/chat/completions", payload={})
    assert type(caught.value).__name__ == expected
