"""Native FastAPI route registration for PartnerType's cookie/public API.

Every entry in `api.router.ROUTES` becomes an explicit FastAPI `APIRouter`
route compiled at startup with its access rule (`public`, `authenticated`, or
an `api.authz.ROUTE_PREDICATES` predicate). Each request runs its database
work inside a single synchronous threadpool frame wrapped in
`api.router._database_scope(action, user)`, ensuring PostgreSQL RLS context
(`app.role`, `app.user_id`) never crosses an async boundary or leaks across
thread reuse.
"""
from __future__ import annotations

import io
import json
import re
from urllib.parse import parse_qs

from fastapi import APIRouter, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse

from api import router as domain_router
from api.http_security import MAX_JSON_BODY_BYTES, unsafe_request_is_trusted
from api.i18n import language_from_header, t, use_language
from api.schemas import validate_action_body
from api.validation import ValidationError


_GROUP_RE = re.compile(r"\(\?P<(\w+)>(.+?)\)(?=/|$)")


def _pattern_to_fastapi_path(pattern: str) -> tuple[str, list[tuple[str, re.Pattern]]]:
    """Convert an anchored regex route pattern to a FastAPI path template and validators."""
    assert pattern.startswith("^") and pattern.endswith("$"), pattern
    validators: list[tuple[str, re.Pattern]] = []

    def _replace(match: re.Match) -> str:
        name, sub = match.group(1), match.group(2)
        validators.append((name, re.compile(f"^(?:{sub})$")))
        return "{" + name + "}"

    path = _GROUP_RE.sub(_replace, pattern[1:-1])
    assert "(?P<" not in path and "(" not in path, f"Unconverted regex group in {pattern!r} -> {path!r}"
    return path, validators


class _FastAPIHandlerAdapter:
    """Minimal request/response adapter matching the domain handlers' interface."""

    def __init__(self, headers, raw_body: bytes, allowed_origins, client_host: str | None):
        self.headers = headers
        self.rfile = io.BytesIO(raw_body)
        self.wfile = io.BytesIO()
        self.body_stream = None
        self.allowed_origins = allowed_origins
        self.status: int | None = None
        self.response_headers: list[tuple[str, str]] = []
        self.client_address = (client_host or "", 0)

    def send_response(self, code: int, message=None):
        self.status = code

    def send_header(self, name: str, value):
        self.response_headers.append((name, str(value)))

    def end_headers(self):
        pass


def _parse_json_body(raw_body: bytes, max_bytes: int) -> dict:
    if len(raw_body) > max_bytes:
        raise domain_router.RequestBodyError(413, t("The request body is too large."))
    if not raw_body:
        return {}
    try:
        body = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise domain_router.RequestBodyError(400, t("Invalid JSON request.")) from exc
    if not isinstance(body, dict):
        raise domain_router.RequestBodyError(400, t("Invalid JSON request."))
    return body


def _dispatch_action(action: str, handler, user, groups: dict, qs: dict, body: dict):
    """Call the canonical domain handler for `action` inside the active RLS scope."""
    r = domain_router
    if action == "auth_login":
        return r.handle_login(handler, body)
    if action == "password_reset_request":
        return r.password_reset_request(handler, body)
    if action == "password_reset_complete":
        return r.password_reset_complete(handler, groups["token"], body)
    if action == "auth_mfa_login":
        return r.handle_mfa_login(handler, body)
    if action == "mfa_status":
        return r.mfa_status(handler, user)
    if action == "mfa_begin":
        return r.mfa_begin(handler, user)
    if action == "mfa_confirm":
        return r.mfa_confirm(handler, user, body)
    if action == "mfa_disable":
        return r.mfa_disable(handler, user, body)
    if action == "mfa_backup_codes":
        return r.mfa_backup_codes(handler, user, body)
    if action == "mfa_reset":
        return r.mfa_reset(handler, user, groups["user_id"])
    if action == "auth_logout":
        return r.handle_logout(handler, r._extract_token(handler), user)
    if action == "auth_logout_all":
        return r.handle_logout_everywhere(handler, user)
    if action == "auth_me":
        return r.handle_me(handler, user)
    if action == "auth_register":
        return r.users_register(handler, body)

    if action == "leads_list":
        return r.leads_list(handler, user, qs)
    if action == "leads_create":
        return r.leads_create(handler, user, body)
    if action == "leads_assign":
        return r.leads_assign(handler, user, body)
    if action == "leads_precheck":
        return r.leads_precheck(handler, user, body)
    if action == "leads_get":
        return r.leads_get(handler, user, groups["id"])
    if action == "leads_update":
        return r.leads_update(handler, user, groups["id"], body)
    if action == "leads_details":
        return r.leads_details(handler, user, groups["id"], body)
    if action == "leads_move_stage":
        return r.leads_move_stage(handler, user, groups["id"], body)
    if action == "leads_registration":
        return r.leads_registration(handler, user, groups["id"], body)
    if action == "leads_information":
        return r.leads_information(handler, user, groups["id"], body)
    if action == "leads_reopen":
        return r.leads_reopen(handler, user, groups["id"], body)
    if action == "leads_reopen_eligibility":
        return r.leads_reopen_eligibility(handler, user, groups["id"], body)
    if action == "leads_bulk":
        return r.leads_bulk(handler, user, body)

    if action == "partners_list":
        return r.partners_list(handler, user)
    if action == "partners_get":
        return r.partners_get(handler, user, int(groups["id"]))
    if action == "partner_answers":
        return r.partner_answers(handler, user, int(groups["id"]))

    if action == "users_list":
        return r.users_list(handler, user, qs)
    if action == "users_create":
        return r.users_create(handler, user, body)
    if action == "users_get":
        return r.users_get(handler, user, int(groups["id"]))
    if action == "users_update":
        return r.users_update(handler, user, int(groups["id"]), body)
    if action == "users_password":
        return r.users_password(handler, user, int(groups["id"]), body)
    if action == "users_delete":
        return r.users_delete(handler, user, int(groups["id"]))
    if action == "users_invite":
        return r.invitations_create(handler, user, body)
    if action == "users_team_invite":
        return r.invitations_create_team(handler, user, body)

    if action == "invitations_preview":
        return r.invitations_preview(handler, groups["token"])
    if action == "invitations_accept":
        return r.invitations_accept(handler, groups["token"], body)

    if action == "notif_list":
        return r.notif_list(handler, user, qs)
    if action == "notif_mark_read":
        return r.notif_mark_read(handler, user, qs, body)
    if action == "notif_delete":
        return r.notif_delete(handler, user, int(groups["id"]))

    if action == "export_leads":
        return r.handle_export_leads(handler, user, qs)
    if action == "export_commissions":
        return r.handle_export_commissions(handler, user, qs)
    if action == "stats":
        return r.handle_stats(handler, user)

    if action == "comments_list":
        return r.comments_list(handler, user, groups["id"])
    if action == "comments_create":
        return r.comments_create(handler, user, groups["id"], body)
    if action == "comments_delete":
        return r.comments_delete(handler, user, int(groups["id"]))

    if action == "settings_get":
        return r.settings_get(handler, user, qs)
    if action == "settings_update":
        return r.settings_update(handler, user, body)

    if action == "audit_list":
        return r.audit_list(handler, user, qs)
    if action == "gdpr_export":
        return r.gdpr_export(handler, user, body)
    if action == "gdpr_erasure_preview":
        return r.gdpr_erasure_preview(handler, user, body)
    if action == "gdpr_erase":
        return r.gdpr_erase(handler, user, body)

    if action == "lead_fields_list":
        return r.lead_fields_list(handler, user, qs)
    if action == "lead_fields_create":
        return r.lead_fields_create(handler, user, body)
    if action == "lead_fields_update":
        return r.lead_fields_update(handler, user, groups["id"], body)

    if action == "tiers_list":
        return r.tiers_list(handler, user, qs)
    if action == "tiers_create":
        return r.tiers_create(handler, user, body)
    if action == "tiers_update":
        return r.tiers_update(handler, user, groups["id"], body)
    if action == "tiers_delete":
        return r.tiers_delete(handler, user, groups["id"])

    if action == "blocks_list":
        return r.blocks_list(handler, user, qs)
    if action == "blocks_update":
        return r.blocks_update(handler, user, groups["block"], body)
    if action == "blocks_run":
        return r.blocks_run(handler, user, groups["block"])

    if action == "products_list":
        return r.products_list(handler, user, qs)
    if action == "products_create":
        return r.products_create(handler, user, body)
    if action == "products_update":
        return r.products_update(handler, user, groups["id"], body)
    if action == "products_delete":
        return r.products_delete(handler, user, groups["id"])

    if action == "stages_list":
        return r.stages_list(handler, user, qs)
    if action == "stages_create":
        return r.stages_create(handler, user, body)
    if action == "stages_update":
        return r.stages_update(handler, user, groups["id"], body)
    if action == "stages_delete":
        return r.stages_delete(handler, user, groups["id"])

    if action == "bdefs_list":
        return r.bdefs_list(handler, user, qs)
    if action == "bdefs_create":
        return r.bdefs_create(handler, user, body)
    if action == "bdefs_update":
        return r.bdefs_update(handler, user, groups["id"], body)
    if action == "bdefs_delete":
        return r.bdefs_delete(handler, user, groups["id"])

    if action == "regfields_public":
        return r.regfields_public(handler, qs)
    if action == "regfields_list":
        return r.regfields_list(handler, user, qs)
    if action == "regfields_create":
        return r.regfields_create(handler, user, body)
    if action == "regfields_update":
        return r.regfields_update(handler, user, groups["id"], body)
    if action == "regfields_delete":
        return r.regfields_delete(handler, user, groups["id"])

    if action == "trial_get":
        return r.trial_get(handler, user)
    if action == "branding_public":
        return r.branding_public(handler)
    if action == "branding_logo_file":
        return r.branding_logo_file(handler)
    if action == "branding_upload":
        return r.branding_upload(handler, user, body)
    if action == "branding_delete":
        return r.branding_delete(handler, user)

    if action == "knowledge_list":
        return r.knowledge_list(handler, user)
    if action == "knowledge_upload":
        return r.knowledge_upload(handler, user, body)
    if action == "knowledge_update":
        return r.knowledge_update(handler, user, groups["id"], body)
    if action == "knowledge_delete":
        return r.knowledge_delete(handler, user, groups["id"])
    if action == "knowledge_download":
        return r.knowledge_download(handler, user, groups["id"])

    if action == "pb_list":
        return r.pb_list(handler, user, qs)
    if action == "pb_bulk":
        return r.pb_bulk(handler, user, body)
    if action == "pb_get":
        return r.pb_get(handler, user, groups["id"])
    if action == "pb_assign":
        return r.pb_assign(handler, user, groups["id"], body)
    if action == "pb_remove":
        return r.pb_remove(handler, user, groups["id"], groups["bid"])
    if action == "pb_tier":
        return r.pb_tier(handler, user, groups["id"], body)

    if action == "bonus_awards_list":
        return r.bonus_awards_list(handler, user, qs)
    if action == "bonus_awards_grant":
        return r.bonus_awards_grant(handler, user, body)
    if action == "bonus_awards_revoke":
        return r.bonus_awards_revoke(handler, user, groups["id"])

    if action == "payout_outstanding":
        return r.payout_outstanding(handler, user)
    if action == "payout_pending_wins":
        return r.payout_pending_wins(handler, user)
    if action == "payout_confirm_wins":
        return r.payout_confirm_wins(handler, user, body)
    if action == "payout_evidence":
        return r.payout_evidence(handler, user, qs)
    if action == "payout_partner":
        return r.payout_partner(handler, user, groups["id"])
    if action == "payout_history":
        return r.payout_history(handler, user, groups["id"])
    if action == "payout_my_earnings":
        return r.payout_my_earnings(handler, user, qs)
    if action == "payout_record":
        return r.payout_record(handler, user, body)
    if action == "payout_reverse":
        return r.payout_reverse(handler, user, groups["id"], body)

    if action == "agent_history":
        return r.agent_history(handler, user)
    if action == "agent_status":
        return r.agent_status(handler, user)
    if action == "agent_chat":
        return r.agent_chat(handler, user, body)
    if action == "agent_reset":
        return r.agent_reset(handler, user, body)
    if action == "agent_action_confirm":
        return r.agent_action_confirm(handler, user, groups["id"])
    if action == "agent_action_cancel":
        return r.agent_action_cancel(handler, user, groups["id"])

    if action == "oauth_request_get":
        return r.oauth_request_get(handler, user, groups["req"])
    if action == "oauth_request_decision":
        return r.oauth_request_decision(handler, user, groups["req"], body)

    if action == "integrations_settings_get":
        return r.integrations_settings_get(handler, user)
    if action == "integrations_settings_update":
        return r.integrations_settings_update(handler, user, body)
    if action == "integrations_me":
        return r.integrations_me(handler, user)
    if action == "integrations_key_create":
        return r.integrations_key_create(handler, user, body)
    if action == "integrations_key_revoke":
        return r.integrations_key_revoke(handler, user, groups["id"])
    if action == "integrations_connection_revoke":
        return r.integrations_connection_revoke(handler, user, groups["id"])
    if action == "integrations_admin_connections":
        return r.integrations_admin_connections(handler, user)
    if action == "integrations_admin_log":
        return r.integrations_admin_log(handler, user, qs)
    if action == "integrations_admin_usage":
        return r.integrations_admin_usage(handler, user, qs)

    if action == "affiliate_link_qr":
        return r.affiliate_link_qr(handler, user, groups["id"], qs)
    if action.startswith("affiliate_"):
        return r.affiliate_route(action, user, groups, qs, body)
    if action.startswith(("lead_drafts_", "lead_inbox_")):
        return r.lead_inbox_route(action, user, groups, body)
    if action.startswith("webhooks_"):
        status, data = r.webhooks_route(action, user, groups, qs, body)
        if status == 429 and isinstance(data, dict) and "retry_after" in data:
            handler.__dict__.setdefault("_response_headers", []).append(
                ("Retry-After", str(data["retry_after"]))
            )
        return status, data

    return 404, {"error": t("Not found")}


def _execute_route_sync(
    *,
    config,
    method: str,
    action: str,
    validators: list[tuple[str, re.Pattern]],
    headers,
    query_string: str,
    path_params: dict[str, str],
    raw_body: bytes,
    client_host: str | None,
) -> tuple[int, list[tuple[str, str]], bytes | None, object | None]:
    """Run one matched API route completely inside one threadpool frame.

    Enforces language negotiation, path parameter regex guards, CSRF Origin
    checks, JSON/Pydantic validation, session auth, MFA setup gate, compiled
    access predicates, and PostgreSQL RLS context before invoking the domain
    handler. Always exits `_database_scope` before returning to the pool.
    """
    with use_language(language_from_header(headers.get("Accept-Language"))):
        for name, regex in validators:
            value = path_params.get(name, "")
            if not regex.fullmatch(value):
                return _json_result(404, {"error": t("Not found")})

        if not unsafe_request_is_trusted(method, headers, config.origins):
            return _json_result(403, {"error": t("Request origin not allowed.")})

        if method in ("POST", "PUT", "PATCH"):
            try:
                body = _parse_json_body(
                    raw_body, domain_router.BODY_LIMITS.get(action, MAX_JSON_BODY_BYTES)
                )
            except domain_router.RequestBodyError as exc:
                return _json_result(exc.status, {"error": exc.message})
        else:
            body = {}

        handler = _FastAPIHandlerAdapter(headers, raw_body, config.origins, client_host)
        check = domain_router.ACCESS_CHECKS[action]
        needs_auth = check is not None
        token = domain_router._extract_token(handler)
        user = domain_router.get_session_user(token) if needs_auth else None

        if needs_auth and user is None:
            return _json_result(401, {"error": t(domain_router._UNAUTHORIZED_MESSAGE)})

        if (
            user
            and domain_router.mfa_is_required_for(user["role"])
            and action not in domain_router._MFA_SETUP_ACTIONS
            and not domain_router.mfa_is_enabled(user["id"])
        ):
            return _json_result(403, {
                "error": t("Turn on the second sign-in factor first."),
                "code": "mfa_setup_required",
            })

        if needs_auth and not check(user):
            return _json_result(403, {"error": t(domain_router._FORBIDDEN_MESSAGE)})

        if method in ("POST", "PUT", "PATCH"):
            try:
                body = validate_action_body(action, body)
            except ValueError as exc:
                return _json_result(400, {"error": str(exc)})

        qs = parse_qs(query_string)
        with domain_router._database_scope(action, user):
            try:
                status, data = _dispatch_action(action, handler, user, path_params, qs, body)
            except ValidationError as exc:
                status, data = 400, {"error": str(exc)}
            except Exception as exc:
                request_id = domain_router._request_id()
                domain_router._log_unexpected(exc, request_id, method, action)
                status, data = 500, {
                    "error": t(domain_router.UNEXPECTED_ERROR_MESSAGE),
                    "request_id": request_id,
                }

        if status is None:
            return (
                handler.status or 200,
                handler.response_headers,
                None if handler.body_stream is not None else handler.wfile.getvalue(),
                handler.body_stream,
            )

        extra = handler.__dict__.pop("_response_headers", [])
        return _json_result(status, data, extra)


def _json_result(status: int, data: dict, extra_headers=None):
    payload = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
    headers = [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Content-Length", str(len(payload))),
    ]
    if extra_headers:
        headers.extend((name, str(value)) for name, value in extra_headers)
    return status, headers, payload, None


def _build_http_response(status: int, headers: list[tuple[str, str]], body_bytes, body_stream):
    if body_stream is not None:
        response = StreamingResponse(body_stream, status_code=status)
    else:
        response = Response(content=body_bytes or b"", status_code=status)
    for name, value in headers:
        if name.lower() == "content-length" and body_stream is None:
            continue
        if name.lower() == "content-type":
            response.headers["Content-Type"] = value
        else:
            response.headers.append(name, value)
    return response


def build_router(config) -> APIRouter:
    """Register every entry of `api.router.ROUTES` on a native FastAPI APIRouter."""
    router = APIRouter()

    for route_method, pattern, _access, action in domain_router.ROUTES:
        fastapi_path, validators = _pattern_to_fastapi_path(pattern)

        def _make_endpoint(
            _method=route_method,
            _action=action,
            _validators=validators,
        ):
            async def _endpoint(request: Request):
                raw_body = await request.body() if _method in ("POST", "PUT", "PATCH") else b""
                client_host = request.client.host if request.client else None
                status, headers, body_bytes, body_stream = await run_in_threadpool(
                    _execute_route_sync,
                    config=config,
                    method=_method,
                    action=_action,
                    validators=_validators,
                    headers=request.headers,
                    query_string=request.url.query,
                    path_params=dict(request.path_params),
                    raw_body=raw_body,
                    client_host=client_host,
                )
                return _build_http_response(status, headers, body_bytes, body_stream)

            _endpoint.__name__ = f"route_{_action}"
            return _endpoint

        router.add_api_route(
            fastapi_path,
            _make_endpoint(),
            methods=[route_method],
            name=action,
        )

    return router
