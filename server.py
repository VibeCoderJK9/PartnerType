"""FastAPI ASGI HTTP transport. Domain routing preserves the existing API contract."""
from __future__ import annotations

import json
import logging
import os
import sys
import threading
import uuid
from pathlib import Path
from urllib.parse import unquote

from fastapi import FastAPI, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException

from api import affiliate, db, fastapi_routes, gateway, storage, webhooks
from api.lead_inbox import service as lead_inbox
from api.config import Config
from api.http_security import MAX_JSON_BODY_BYTES, build_cors_headers
from api.i18n import language_from_header, locales_script, t, use_language
from api.knowledge import BUSY_MESSAGE, DOWNLOAD_POLICY
from api.router import UNEXPECTED_ERROR_MESSAGE, body_limit_for
from api.schemas import format_validation_error

logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent
DIST_APP_DIR = STATIC_DIR / "dist" / "app"
REACT_ASSET_EXTENSIONS = frozenset({
    ".html", ".js", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico",
    ".woff", ".woff2", ".ttf", ".otf",
})
# Large uploads buffered at the same time per worker process.
MAX_PARALLEL_LARGE_BODIES = 2
PUBLIC_ROOT_FILES = frozenset({
    "manifest.json", "sw.js",
})
PUBLIC_ASSET_TYPES = {
    "js": frozenset({".js"}),
    "css": frozenset({".css", ".woff", ".woff2", ".ttf", ".otf"}),
    "img": frozenset({".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico"}),
}
SPA_EXACT_ROUTES = frozenset({
    "",
    "index.html",
    "register",
    "register.html",
    "set-password",
    "set-password.html",
    "oauth/consent",
    "pages/oauth/consent.html",
})
SPA_PARTNER_SLUGS = frozenset({
    "dashboard", "leads", "new-lead", "earnings", "affiliate", "knowledge", "profile",
})
SPA_ADMIN_SLUGS = frozenset({
    "dashboard", "leads", "partners", "commissions", "affiliate",
    "analytics", "knowledge", "settings", "users", "audit", "profile",
})

# Scripts must come from this origin and from a file. No 'unsafe-inline':
# a policy that permits inline scripts permits equally any script an
# attacker manages to write into a page.
PAGE_POLICY = "; ".join((
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "style-src-elem 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
))

_UNSAFE_RAW_TOKENS = (b"%00", b"\\", b"%5c", b"%5C", b"//", b"%2f", b"%2F", b"%2e%2e", b"%2E%2E")
_EXTERNAL_API_PREFIXES = ("/api/v1/", "/api/affiliate/webhook", "/api/affiliate/stripe")


def _is_public_path(parts):
    if not parts or any(not part or part.startswith((".", "__")) for part in parts):
        return False
    if len(parts) == 1:
        return parts[0] in PUBLIC_ROOT_FILES
    return Path(parts[-1]).suffix in PUBLIC_ASSET_TYPES.get(parts[0], ())


def _is_page_address(parts):
    """Whether an unknown address looks like a page, and not like a file or a hidden folder."""
    return all(part and "." not in part and not part.startswith("__") for part in parts)


def _is_spa_route(parts):
    if not parts or any(not part or part in (".", "..") or part.startswith((".", "__")) for part in parts):
        return False
    joined = "/".join(parts)
    if joined in SPA_EXACT_ROUTES:
        return True
    if len(parts) == 2:
        if parts[0] == "partner" and parts[1] in SPA_PARTNER_SLUGS:
            return True
        if parts[0] == "admin" and parts[1] in SPA_ADMIN_SLUGS:
            return True
    if len(parts) == 3 and parts[0] == "pages" and parts[2].endswith(".html"):
        slug = parts[2][:-5]
        if parts[1] == "partner" and slug in SPA_PARTNER_SLUGS:
            return True
        if parts[1] == "admin" and slug in SPA_ADMIN_SLUGS:
            return True
    return False


def _resolve_dist_asset(parts):
    if not parts or any(not part or part in (".", "..") or part.startswith(".") for part in parts):
        return None
    if Path(parts[-1]).suffix.lower() not in REACT_ASSET_EXTENSIONS:
        return None
    try:
        resolved_root = DIST_APP_DIR.resolve(strict=True)
        target = resolved_root.joinpath(*parts).resolve(strict=True)
        target.relative_to(resolved_root)
        return target if target.is_file() else None
    except (ValueError, OSError, RuntimeError):
        return None


def _configure_logging():
    """One line per event on stdout, parseable without a log shipper.

    Deliberately keeps HTTP access logging off: a URL here can carry an
    invitation or action token.
    """
    root = logging.getLogger()
    if any(getattr(existing, "_partnertype", False) for existing in root.handlers):
        return
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(logging.Formatter(
        '{"time":"%(asctime)s","level":"%(levelname)s",'
        '"logger":"%(name)s","event":"%(message)s"}',
        datefmt="%Y-%m-%dT%H:%M:%S%z",
    ))
    handler._partnertype = True
    root.addHandler(handler)
    level = os.environ.get("PARTNERTYPE_LOG_LEVEL", "INFO").upper()
    root.setLevel(getattr(logging, level, logging.INFO))


class _PayloadTooLarge(Exception):
    pass


async def _send_json_asgi(send, status: int, payload: dict, extra_headers=None):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = [
        (b"content-type", b"application/json; charset=utf-8"),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    for name, value in (extra_headers or ()):
        headers.append((name.lower().encode("latin-1"), str(value).encode("latin-1")))
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class ProxyHeadersMiddleware:
    """Resolve client IP and scheme from trusted reverse proxy hops.

    Matches the single-hop (instance Caddy) or two-hop (edge + instance Caddy)
    deployment boundary controlled by PARTNERTYPE_PROXY_HOPS.
    """

    def __init__(self, app, hops: int = 1):
        self.app = app
        self.hops = hops

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = Headers(raw=scope["headers"])
            xff = headers.get("x-forwarded-for")
            if xff:
                parts = [p.strip() for p in xff.split(",") if p.strip()]
                if len(parts) >= self.hops:
                    client = scope.get("client")
                    port = client[1] if client else 0
                    scope = {**scope, "client": (parts[-self.hops], port)}
            proto = (headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
            if proto in ("http", "https"):
                scope = {**scope, "scheme": proto}
        await self.app(scope, receive, send)


class SecurityHeadersMiddleware:
    """Attach browser defences, exact-match CSP carve-out, CORS, no-store and HSTS."""

    def __init__(self, app, config: Config):
        self.app = app
        self.config = config

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        req_headers = Headers(raw=scope["headers"])

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                resp_headers = MutableHeaders(scope=message)
                resp_headers["X-Content-Type-Options"] = "nosniff"
                resp_headers["X-Frame-Options"] = "DENY"
                resp_headers["Referrer-Policy"] = "no-referrer"
                resp_headers["Permissions-Policy"] = (
                    "camera=(), microphone=(), geolocation=(), payment=()"
                )
                # Keep only the exact sandboxed download policy from api/knowledge.py;
                # any other CSP value is replaced by the strict page policy.
                if resp_headers.get("Content-Security-Policy") != DOWNLOAD_POLICY:
                    resp_headers["Content-Security-Policy"] = PAGE_POLICY
                if path.startswith("/api/") or path in ("/health", "/healthz", "/readyz"):
                    resp_headers["Cache-Control"] = "no-store"
                    if "access-control-allow-origin" in resp_headers:
                        del resp_headers["access-control-allow-origin"]
                    for key, value in build_cors_headers(
                        req_headers.get("Origin"), self.config.origins
                    ).items():
                        resp_headers[key] = value
                if path == "/mcp" or path.startswith(("/oauth/", "/.well-known/")):
                    resp_headers["Cache-Control"] = "no-store"
                if self.config.environment in ("staging", "production"):
                    resp_headers["Strict-Transport-Security"] = "max-age=31536000"
            await send(message)

        await self.app(scope, receive, send_with_headers)


class TransportErrorMiddleware:
    """Catch unexpected transport errors without logging URLs, cookies or exception text."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def track_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, track_send)
        except Exception as exc:
            if started:
                raise
            request_id = uuid.uuid4().hex
            logger.error(
                "transport_error request_id=%s exception=%s method=%s",
                request_id,
                type(exc).__name__,
                scope.get("method", ""),
            )
            req_headers = Headers(raw=scope["headers"])
            with use_language(language_from_header(req_headers.get("Accept-Language"))):
                message = t(UNEXPECTED_ERROR_MESSAGE)
            await _send_json_asgi(send, 500, {"error": message, "request_id": request_id})


class BodySizeLimitMiddleware:
    """Enforce per-route body caps unread before FastAPI buffers request bodies.

    Also handles CORS preflight OPTIONS for the cookie API and bounds the number
    of concurrent large document uploads buffered in memory.
    """

    def __init__(self, app, config: Config, large_bodies: threading.BoundedSemaphore):
        self.app = app
        self.config = config
        self.large_bodies = large_bodies

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        method = scope.get("method", "GET").upper()
        is_cookie_api = path.startswith("/api/") and not path.startswith(_EXTERNAL_API_PREFIXES)

        if is_cookie_api and method == "OPTIONS":
            await send({
                "type": "http.response.start",
                "status": 204,
                "headers": [
                    (b"access-control-allow-methods", b"GET, POST, PATCH, PUT, DELETE, OPTIONS"),
                    (b"access-control-allow-headers", b"Content-Type"),
                ],
            })
            await send({"type": "http.response.body", "body": b""})
            return

        if not is_cookie_api or method not in ("POST", "PUT", "PATCH"):
            await self.app(scope, receive, send)
            return

        req_headers = Headers(raw=scope["headers"])
        limit = await run_in_threadpool(
            body_limit_for, method, path, req_headers, self.config.origins
        )
        declared_text = req_headers.get("content-length")
        if declared_text is not None:
            try:
                declared = int(declared_text)
            except ValueError:
                declared = -1
            if declared > limit:
                with use_language(language_from_header(req_headers.get("Accept-Language"))):
                    await _send_json_asgi(send, 413, {"error": t("The request body is too large.")})
                return

        acquired = False
        if limit > MAX_JSON_BODY_BYTES:
            if not self.large_bodies.acquire(blocking=False):
                with use_language(language_from_header(req_headers.get("Accept-Language"))):
                    await _send_json_asgi(
                        send, 503, {"error": t(BUSY_MESSAGE), "code": "knowledge_busy"}
                    )
                return
            acquired = True

        total = 0

        async def bounded_receive():
            nonlocal total
            message = await receive()
            if message["type"] == "http.request":
                total += len(message.get("body", b""))
                if total > limit:
                    raise _PayloadTooLarge()
            return message

        started = False

        async def track_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, bounded_receive, track_send)
        except _PayloadTooLarge:
            if not started:
                with use_language(language_from_header(req_headers.get("Accept-Language"))):
                    await _send_json_asgi(send, 413, {"error": t("The request body is too large.")})
        finally:
            if acquired:
                self.large_bodies.release()


def create_app() -> FastAPI:
    config = Config.load()
    _configure_logging()

    app = FastAPI(
        title="PartnerType",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    large_bodies = threading.BoundedSemaphore(MAX_PARALLEL_LARGE_BODIES)
    hops = 2 if os.environ.get("PARTNERTYPE_PROXY_HOPS") == "2" else 1

    # Middleware execution order (outermost -> innermost):
    # ProxyHeaders -> SecurityHeaders -> TransportError -> BodySizeLimit -> Routes
    app.add_middleware(BodySizeLimitMiddleware, config=config, large_bodies=large_bodies)
    app.add_middleware(TransportErrorMiddleware)
    app.add_middleware(SecurityHeadersMiddleware, config=config)
    app.add_middleware(ProxyHeadersMiddleware, hops=hops)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        with use_language(language_from_header(request.headers.get("Accept-Language"))):
            message = format_validation_error(exc)
        return JSONResponse({"error": message}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        if request.url.path.startswith("/api/") and exc.status_code in (404, 405):
            return JSONResponse({"error": "Not found"}, status_code=404)
        return Response(status_code=exc.status_code)

    @app.get("/healthz")
    def healthz():
        """Fast process liveness probe (no external dependency checks)."""
        return {"status": "ok"}

    @app.get("/readyz")
    def readyz():
        """Deep readiness probe: PostgreSQL schema + optional S3 bucket reachability."""
        checks = {"database": "ok", "storage": "disabled"}
        ready = True
        try:
            db.check_schema()
        except Exception:
            checks["database"] = "unavailable"
            ready = False

        try:
            store = storage.storage_from_env()
        except Exception:
            checks["storage"] = "unavailable"
            ready = False
            store = None

        if store is not None:
            try:
                if store.head_bucket(timeout=3):
                    checks["storage"] = "ok"
                else:
                    checks["storage"] = "unavailable"
                    ready = False
            except Exception:
                checks["storage"] = "unavailable"
                ready = False

        if not ready:
            return JSONResponse({"status": "unavailable", "checks": checks}, status_code=503)
        return {"status": "ok", "checks": checks}

    @app.get("/health")
    def health():
        try:
            db.check_schema()
        except Exception:
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ok"}

    # Bearer-only gateway and signed shop webhook doors register first so the
    # cookie router never shadows them.
    gateway.register(app, config)
    affiliate.register(app, config)
    app.include_router(fastapi_routes.build_router(config))

    # Delivers queued webhook events in the background; skipped in tests.
    webhooks.start_worker(config)
    # Reads partners' e-mails when the operator configured a mailbox.
    lead_inbox.start_worker(config)

    @app.get("/locales.js")
    def locales():
        # Every locales/<code>.json in one script, loaded before js/app.js.
        return Response(
            content=locales_script(),
            media_type="text/javascript",
            headers={"Cache-Control": "no-cache"},
        )

    @app.get("/app")
    @app.get("/app/{subpath:path}")
    def react_app(request: Request, subpath: str = ""):
        raw_path = request.scope.get("raw_path") or b""
        if any(token in raw_path for token in _UNSAFE_RAW_TOKENS) or "\\" in subpath or "\x00" in subpath:
            return Response(status_code=404)
        index_file = DIST_APP_DIR / "index.html"
        if not index_file.is_file():
            return Response(status_code=404)
        cleaned = unquote(subpath).strip("/")
        if not cleaned:
            return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
        parts = cleaned.split("/")
        if any(not part or part in (".", "..") or part.startswith(".") for part in parts):
            return Response(status_code=404)
        last = parts[-1]
        if parts[0] == "assets" or "." in last:
            target = _resolve_dist_asset(parts)
            if target is None:
                return Response(status_code=404)
            cache = (
                "public, max-age=31536000, immutable"
                if parts[0] == "assets"
                else "no-cache"
            )
            return FileResponse(target, headers={"Cache-Control": cache})
        return FileResponse(index_file, headers={"Cache-Control": "no-cache"})

    @app.get("/")
    @app.get("/{path:path}")
    def static(request: Request, path: str = "index.html"):
        path = path or "index.html"
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"error": "Not found"}, status_code=404)
        raw_path = request.scope.get("raw_path") or b""
        if any(token in raw_path for token in _UNSAFE_RAW_TOKENS) or "\\" in path or "\x00" in path:
            return Response(status_code=404)
        cleaned = unquote(path).strip("/")
        parts = cleaned.split("/") if cleaned else ["index.html"]
        if parts[0] == "assets":
            target = _resolve_dist_asset(parts)
            if target is None:
                return Response(status_code=404)
            return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})
        if _is_spa_route(parts):
            index_file = DIST_APP_DIR / "index.html"
            if index_file.is_file():
                return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
            return Response(status_code=404)
        if not _is_public_path(parts):
            index_file = DIST_APP_DIR / "index.html"
            if _is_page_address(parts) and "text/html" in request.headers.get("accept", "") and index_file.is_file():
                # A person mistyped the address: the panel opens and leads them on.
                return FileResponse(index_file, status_code=404, headers={"Cache-Control": "no-cache"})
            return Response(status_code=404)
        try:
            file = STATIC_DIR.joinpath(*parts).resolve(strict=True)
            if not file.is_file() or not _is_public_path(file.relative_to(STATIC_DIR).parts):
                return Response(status_code=404)
        except (ValueError, OSError, RuntimeError):
            return Response(status_code=404)
        return FileResponse(file, headers={"Cache-Control": "no-cache"})

    return app


def main():
    config = Config.load()
    if config.environment not in ("development", "test"):
        raise RuntimeError("Use uvicorn_server for staging/production")
    import uvicorn

    uvicorn.run(
        "server:create_app",
        factory=True,
        host="127.0.0.1",
        port=int(os.environ.get("PORT", "8000")),
        access_log=False,
    )


if __name__ == "__main__":
    main()
