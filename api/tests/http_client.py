"""Test-only FastAPI TestClient adapter for existing HTTP integration suites.

Drives real ASGI requests through `fastapi.testclient.TestClient` with
`follow_redirects=False` and supports per-request `REMOTE_ADDR` overrides
without touching production code.
"""
from __future__ import annotations

import json as _json

from fastapi.testclient import TestClient


class _RemoteAddrASGI:
    """Thin ASGI wrapper that applies a per-request client host override in tests."""

    def __init__(self, app):
        self.app = app
        self.remote_addr: str | None = None

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and self.remote_addr:
            scope = {**scope, "client": (self.remote_addr, 0)}
        await self.app(scope, receive, send)


class CompatResponse:
    """Expose standard httpx attributes alongside Flask-era helper methods used in tests."""

    def __init__(self, response):
        self._response = response

    @property
    def status_code(self) -> int:
        return self._response.status_code

    @property
    def headers(self):
        return self._response.headers

    @property
    def content(self) -> bytes:
        return self._response.content

    @property
    def data(self) -> bytes:
        return self._response.content

    @property
    def text(self) -> str:
        return self._response.text

    @property
    def mimetype(self) -> str:
        return (self._response.headers.get("content-type") or "").split(";", 1)[0].strip().lower()

    def json(self):
        return self._response.json()

    def get_json(self, silent: bool = False):
        if not self._response.content:
            return None
        try:
            return _json.loads(self._response.content.decode("utf-8"))
        except ValueError:
            if silent:
                return None
            return None

    def get_data(self, as_text: bool = False):
        if as_text:
            return self._response.content.decode("utf-8", errors="replace")
        return self._response.content


class CompatTestClient:
    """Wrap FastAPI's TestClient for integration suites written for WSGI test clients."""

    def __init__(self, app, *, base_url: str = "http://localhost:8000", raise_server_exceptions: bool = False):
        self._wrapper = _RemoteAddrASGI(app)
        self._client = TestClient(
            self._wrapper,
            base_url=base_url,
            raise_server_exceptions=raise_server_exceptions,
        )
        self.environ_base: dict[str, str] = {}

    def set_cookie(self, key: str, value: str, domain: str = "", path: str = "/") -> None:
        self._client.cookies.set(key, value, domain=domain, path=path)

    def _request(self, method: str, url: str, *, data=None, json=None, content=None,
                 headers=None, content_type: str | None = None, environ_base=None,
                 base_url: str | None = None, follow_redirects: bool = False,
                 **kwargs) -> CompatResponse:
        merged_headers = {}
        merged_env = {**self.environ_base, **(environ_base or {})}
        for key, value in merged_env.items():
            if key.startswith("HTTP_"):
                header_name = key[5:].replace("_", "-").title()
                merged_headers[header_name] = value
        if content_type is not None:
            merged_headers["Content-Type"] = content_type
        if headers:
            merged_headers.update(headers)
        target_url = f"{base_url.rstrip('/')}/{url.lstrip('/')}" if base_url else url

        req_kwargs = {
            "headers": merged_headers,
            "follow_redirects": follow_redirects,
            **kwargs,
        }
        if json is not None:
            req_kwargs["json"] = json
        elif content is not None:
            req_kwargs["content"] = content
        elif data is not None:
            if isinstance(data, (bytes, bytearray, str)):
                req_kwargs["content"] = data if isinstance(data, (bytes, bytearray)) else data.encode("utf-8")
            else:
                req_kwargs["data"] = data

        prev_addr = self._wrapper.remote_addr
        self._wrapper.remote_addr = merged_env.get("REMOTE_ADDR")
        try:
            response = self._client.request(method, target_url, **req_kwargs)
        finally:
            self._wrapper.remote_addr = prev_addr
        return CompatResponse(response)

    def get(self, url: str, **kwargs) -> CompatResponse:
        return self._request("GET", url, **kwargs)

    def head(self, url: str, **kwargs) -> CompatResponse:
        return self._request("HEAD", url, **kwargs)

    def post(self, url: str, **kwargs) -> CompatResponse:
        return self._request("POST", url, **kwargs)

    def put(self, url: str, **kwargs) -> CompatResponse:
        return self._request("PUT", url, **kwargs)

    def patch(self, url: str, **kwargs) -> CompatResponse:
        return self._request("PATCH", url, **kwargs)

    def delete(self, url: str, **kwargs) -> CompatResponse:
        return self._request("DELETE", url, **kwargs)

    def options(self, url: str, **kwargs) -> CompatResponse:
        return self._request("OPTIONS", url, **kwargs)

    def open(self, url: str, method: str = "GET", **kwargs) -> CompatResponse:
        return self._request(method, url, **kwargs)

    def close(self):
        self._client.close()


def make_client(app, **kwargs) -> CompatTestClient:
    return CompatTestClient(app, **kwargs)
