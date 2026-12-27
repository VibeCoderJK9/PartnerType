"""Configurable AI inference provider adapters (Ollama, vLLM, Claude API).

All providers normalize their responses to a single `ProviderTurnResult` so
`api/agent.py` enforces identical role-based tool filtering, `untrusted_data`
framing, and human-confirmed write actions regardless of the backing model.
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

from api.config import secret
from api.i18n import t

SUPPORTED_PROVIDERS = ("ollama", "vllm", "claude")
DEFAULT_CLAUDE_BASE_URL = "https://api.anthropic.com"
DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-5"
ANTHROPIC_VERSION = "2023-06-01"
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


class ProviderUnavailableError(RuntimeError):
    """Raised when a configured AI provider cannot be reached or returned an error."""


class ProviderBusyError(ProviderUnavailableError):
    """Raised when a configured AI provider signals rate limiting (HTTP 429)."""


class ProviderQuotaError(ProviderUnavailableError):
    """The shared AI server says this instance has used its allowance for the month."""


@dataclass(frozen=True)
class ProviderTurnResult:
    content: str
    tool_calls: list[dict]
    prompt_tokens: int | None = None
    eval_tokens: int | None = None
    duration_seconds: float = 0.0


def active_provider_name() -> str:
    raw = os.environ.get("PARTNERTYPE_AI_PROVIDER", "ollama").strip().lower() or "ollama"
    if raw not in SUPPORTED_PROVIDERS:
        raise ValueError(
            f"PARTNERTYPE_AI_PROVIDER must be one of: {', '.join(SUPPORTED_PROVIDERS)}."
        )
    return raw


def _validate_http_origin(value: str, env_name: str) -> str:
    cleaned = value.strip().rstrip("/")
    parsed = urllib.parse.urlsplit(cleaned)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(f"{env_name} must be a clean http:// or https:// URL.")
    return cleaned


def _opener_for(url: str):
    host = urllib.parse.urlsplit(url).hostname
    if host in _LOOPBACK_HOSTS:
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def _quota_spent(error: urllib.error.HTTPError) -> bool:
    """Whether a 429 carries `{"code": "quota"}`: waiting a moment will not help."""
    try:
        body = json.loads(error.read(4096))
    except (OSError, ValueError):
        return False
    return isinstance(body, dict) and body.get("code") == "quota"


def _http_json(
    url: str,
    *,
    payload: dict | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
) -> dict:
    req_headers = {"Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    data = None
    method = "GET"
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
        method = "POST"

    request = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    opener = _opener_for(url)
    try:
        with opener.open(request, timeout=timeout) as resp:
            decoded = json.loads(resp.read().decode("utf-8"))
            if not isinstance(decoded, dict):
                raise ProviderUnavailableError("Provider returned a non-object JSON payload.")
            return decoded
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            if _quota_spent(exc):
                raise ProviderQuotaError("The AI allowance is used up.") from exc
            raise ProviderBusyError("The AI provider is rate-limited.") from exc
        raise ProviderUnavailableError(f"AI provider returned HTTP {exc.code}.") from exc
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
        raise ProviderUnavailableError("AI provider is unreachable.") from exc
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ProviderUnavailableError("AI provider returned invalid JSON.") from exc


# ─── vLLM (OpenAI-compatible) ────────────────────────────────────────────────

def _vllm_config() -> tuple[str, str, str]:
    raw_url = os.environ.get("PARTNERTYPE_VLLM_URL", "").strip()
    model = os.environ.get("PARTNERTYPE_VLLM_MODEL", "").strip()
    api_key = secret("PARTNERTYPE_VLLM_API_KEY")
    if not raw_url or not model:
        return "", model, api_key
    return _validate_http_origin(raw_url, "PARTNERTYPE_VLLM_URL"), model, api_key


def vllm_status() -> dict:
    try:
        base_url, model, api_key = _vllm_config()
    except ValueError:
        return {
            "available": False,
            "engine": "vllm",
            "model": os.environ.get("PARTNERTYPE_VLLM_MODEL", "").strip(),
            "message": t("The AI provider is not configured correctly."),
        }
    if not base_url or not model:
        return {
            "available": False,
            "engine": "vllm",
            "model": model,
            "message": t("The AI provider is not configured correctly."),
        }
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    try:
        listing = _http_json(f"{base_url}/v1/models", headers=headers, timeout=2.0)
    except ProviderUnavailableError:
        return {
            "available": False,
            "engine": "vllm",
            "model": model,
            "message": t("The AI model server is not responding right now."),
        }
    data = listing.get("data")
    names = {
        item.get("id")
        for item in (data if isinstance(data, list) else [])
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    present = (not names) or (model in names)
    return {
        "available": present,
        "engine": "vllm",
        "model": model,
        "message": (
            t("The AI model is ready.")
            if present
            else t("The AI model {model} is not loaded on the model server.", model=model)
        ),
    }


def _to_openai_messages(messages: list[dict]) -> list[dict]:
    out = []
    for idx, msg in enumerate(messages):
        role = msg.get("role")
        if role == "tool":
            out.append({
                "role": "tool",
                "tool_call_id": str(msg.get("tool_call_id") or f"call_{idx}"),
                "content": str(msg.get("content") or ""),
            })
        elif role == "assistant" and msg.get("tool_calls"):
            formatted_calls = []
            for c_idx, tc in enumerate(msg["tool_calls"]):
                fn = tc.get("function", {}) if isinstance(tc, dict) else {}
                args = fn.get("arguments", {})
                args_str = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False)
                formatted_calls.append({
                    "id": str(tc.get("id") or f"call_{idx}_{c_idx}"),
                    "type": "function",
                    "function": {"name": str(fn.get("name") or ""), "arguments": args_str},
                })
            out.append({
                "role": "assistant",
                "content": msg.get("content") or None,
                "tool_calls": formatted_calls,
            })
        else:
            out.append({"role": role, "content": str(msg.get("content") or "")})
    return out


def vllm_chat_round(messages: list[dict], declarations: list[dict], timeout: float) -> ProviderTurnResult:
    base_url, model, api_key = _vllm_config()
    if not base_url or not model:
        raise ProviderUnavailableError("vLLM provider is not configured.")
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    payload: dict = {
        "model": model,
        "messages": _to_openai_messages(messages),
        "temperature": 0.2,
    }
    if declarations:  # an empty list is refused by OpenAI-compatible servers
        payload["tools"] = declarations
    started = time.monotonic()
    result = _http_json(
        f"{base_url}/v1/chat/completions",
        payload=payload,
        headers=headers,
        timeout=timeout,
    )
    elapsed = time.monotonic() - started
    choices = result.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ProviderUnavailableError("vLLM returned no choices.")
    message = choices[0].get("message")
    if not isinstance(message, dict):
        raise ProviderUnavailableError("vLLM returned no assistant message.")

    normalized_calls = []
    raw_calls = message.get("tool_calls")
    if isinstance(raw_calls, list):
        for idx, tc in enumerate(raw_calls):
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function") or {}
            if not isinstance(fn, dict):
                continue
            normalized_calls.append({
                "id": str(tc.get("id") or f"call_{idx}"),
                "function": {
                    "name": str(fn.get("name") or ""),
                    "arguments": fn.get("arguments", "{}"),
                },
            })

    usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
    return ProviderTurnResult(
        content=str(message.get("content") or ""),
        tool_calls=normalized_calls,
        prompt_tokens=usage.get("prompt_tokens"),
        eval_tokens=usage.get("completion_tokens"),
        duration_seconds=elapsed,
    )


# ─── Claude Messages API (Anthropic) ─────────────────────────────────────────

def _claude_config() -> tuple[str, str, str]:
    api_key = secret("PARTNERTYPE_CLAUDE_API_KEY")
    model = os.environ.get("PARTNERTYPE_CLAUDE_MODEL", DEFAULT_CLAUDE_MODEL).strip() or DEFAULT_CLAUDE_MODEL
    raw_base = os.environ.get("PARTNERTYPE_CLAUDE_BASE_URL", DEFAULT_CLAUDE_BASE_URL).strip()
    base_url = _validate_http_origin(raw_base or DEFAULT_CLAUDE_BASE_URL, "PARTNERTYPE_CLAUDE_BASE_URL")
    return base_url, model, api_key


def claude_status() -> dict:
    try:
        _, model, api_key = _claude_config()
    except ValueError:
        return {
            "available": False,
            "engine": "claude",
            "model": os.environ.get("PARTNERTYPE_CLAUDE_MODEL", DEFAULT_CLAUDE_MODEL).strip(),
            "message": t("The AI provider is not configured correctly."),
        }
    if not api_key:
        return {
            "available": False,
            "engine": "claude",
            "model": model,
            "message": t("The AI provider is not configured correctly."),
        }
    return {
        "available": True,
        "engine": "claude",
        "model": model,
        "message": t("The AI model is ready."),
    }


def _to_claude_tools(declarations: list[dict]) -> list[dict]:
    tools = []
    for item in declarations:
        fn = item.get("function") if isinstance(item, dict) else None
        if not isinstance(fn, dict) or not fn.get("name"):
            continue
        tools.append({
            "name": str(fn["name"]),
            "description": str(fn.get("description") or ""),
            "input_schema": fn.get("parameters") or {"type": "object", "properties": {}},
        })
    return tools


def _to_claude_messages(messages: list[dict]) -> tuple[str, list[dict]]:
    system_parts: list[str] = []
    convo: list[dict] = []
    for idx, msg in enumerate(messages):
        role = msg.get("role")
        if role == "system":
            text = str(msg.get("content") or "").strip()
            if text:
                system_parts.append(text)
            continue
        if role == "user":
            convo.append({"role": "user", "content": str(msg.get("content") or "")})
            continue
        if role == "assistant":
            blocks: list[dict] = []
            text = str(msg.get("content") or "").strip()
            if text:
                blocks.append({"type": "text", "text": text})
            for c_idx, tc in enumerate(msg.get("tool_calls") or []):
                fn = tc.get("function") if isinstance(tc, dict) else None
                if not isinstance(fn, dict):
                    continue
                raw_args = fn.get("arguments", {})
                if isinstance(raw_args, str):
                    try:
                        parsed_args = json.loads(raw_args)
                    except json.JSONDecodeError:
                        parsed_args = {}
                else:
                    parsed_args = raw_args if isinstance(raw_args, dict) else {}
                blocks.append({
                    "type": "tool_use",
                    "id": str(tc.get("id") or f"toolu_{idx}_{c_idx}"),
                    "name": str(fn.get("name") or ""),
                    "input": parsed_args,
                })
            if blocks:
                convo.append({"role": "assistant", "content": blocks})
            continue
        if role == "tool":
            block = {
                "type": "tool_result",
                "tool_use_id": str(msg.get("tool_call_id") or f"toolu_{idx}"),
                "content": str(msg.get("content") or ""),
            }
            if convo and convo[-1]["role"] == "user" and isinstance(convo[-1]["content"], list):
                convo[-1]["content"].append(block)
            else:
                convo.append({"role": "user", "content": [block]})
    return "\n\n".join(system_parts), convo


def claude_chat_round(messages: list[dict], declarations: list[dict], timeout: float) -> ProviderTurnResult:
    base_url, model, api_key = _claude_config()
    if not api_key:
        raise ProviderUnavailableError("Claude API key is not configured.")
    system_prompt, convo_messages = _to_claude_messages(messages)
    payload: dict = {
        "model": model,
        "max_tokens": 1024,
        "temperature": 0.2,
        "messages": convo_messages,
    }
    if system_prompt:
        payload["system"] = system_prompt
    claude_tools = _to_claude_tools(declarations)
    if claude_tools:
        payload["tools"] = claude_tools

    started = time.monotonic()
    result = _http_json(
        f"{base_url}/v1/messages",
        payload=payload,
        headers={
            "x-api-key": api_key,
            "anthropic-version": ANTHROPIC_VERSION,
        },
        timeout=timeout,
    )
    elapsed = time.monotonic() - started

    content_blocks = result.get("content")
    if not isinstance(content_blocks, list):
        raise ProviderUnavailableError("Claude API returned no content blocks.")

    text_parts: list[str] = []
    tool_calls: list[dict] = []
    for idx, block in enumerate(content_blocks):
        if not isinstance(block, dict):
            continue
        btype = block.get("type")
        if btype == "text" and isinstance(block.get("text"), str):
            text_parts.append(block["text"])
        elif btype == "tool_use" and isinstance(block.get("name"), str):
            tool_calls.append({
                "id": str(block.get("id") or f"toolu_{idx}"),
                "function": {
                    "name": block["name"],
                    "arguments": block.get("input") if isinstance(block.get("input"), dict) else {},
                },
            })

    usage = result.get("usage") if isinstance(result.get("usage"), dict) else {}
    return ProviderTurnResult(
        content="\n".join(text_parts).strip(),
        tool_calls=tool_calls,
        prompt_tokens=usage.get("input_tokens"),
        eval_tokens=usage.get("output_tokens"),
        duration_seconds=elapsed,
    )
