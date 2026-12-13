"""Pydantic v2 HTTP request validation schemas for PartnerType FastAPI routes.

Schemas enforce request payload shape and basic field constraints at the HTTP
boundary while preserving existing localized error messages and anti-probing
status codes (for example invalid login field types stay 401 in api/auth.py).
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError as PydanticValidationError, field_validator

from api.i18n import t


class _OpenPayload(BaseModel):
    """Base schema for JSON-object request bodies."""

    model_config = ConfigDict(extra="allow", arbitrary_types_allowed=True)


class LoginIn(_OpenPayload):
    # Kept permissive on field types so malformed login fields are handled as
    # ordinary 401 refusals inside api/auth.py without leaking validation hints.
    email: Any = ""
    password: Any = ""
    role: Any = ""


class MfaLoginIn(_OpenPayload):
    challenge: Any = None
    code: Any = None


class PasswordResetRequestIn(_OpenPayload):
    email: Any = ""


class PasswordResetCompleteIn(_OpenPayload):
    password: Any = ""


class LeadCreateIn(_OpenPayload):
    client_name: Any = None
    client_email: Any = None
    client_phone: Any = ""
    company: Any = None
    value: Any = None
    notes: Any = ""
    sector: Any = ""
    nip: Any = ""
    website: Any = ""
    product: Any = None
    product_id: Any = None
    quantity: Any = None


class LeadUpdateIn(_OpenPayload):
    status: Any = None
    registration_status: Any = None
    value: Any = None
    notes: Any = None
    expected_revision: Any = None
    operation_id: Any = None


class LeadAssignIn(_OpenPayload):
    partner_id: Any = None
    client_name: Any = None
    company: Any = None


class LeadBulkIn(_OpenPayload):
    ids: list[Any] | Any = None
    action: Any = None


class UserCreateIn(_OpenPayload):
    email: Any = None
    name: Any = None
    role: Any = None
    password: Any = None


class UserUpdateIn(_OpenPayload):
    name: Any = None
    email: Any = None
    role: Any = None
    active: Any = None


class SettingsPatchIn(_OpenPayload):
    pass


class KnowledgeUploadIn(_OpenPayload):
    title: Any = None
    filename: Any = None
    data: Any = None
    description: Any = ""


class KnowledgeUpdateIn(_OpenPayload):
    title: Any = None
    description: Any = None


class PayoutRecordIn(_OpenPayload):
    partner_id: Any = None
    period_type: Any = None
    period_key: Any = None
    note: Any = ""


class PayoutConfirmWinsIn(_OpenPayload):
    lead_ids: Any = None


class AgentChatIn(BaseModel):
    model_config = ConfigDict(extra="allow")

    prompt: str = Field(...)
    lang: str | None = None

    @field_validator("prompt", mode="before")
    @classmethod
    def _prompt_must_be_non_empty_text(cls, value: Any) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError(t("Type a message to the assistant."))
        stripped = value.strip()
        if len(stripped) > 4000:
            raise ValueError(t("The message is too long (at most 4000 characters)."))
        return stripped


class OAuthDecisionIn(_OpenPayload):
    approve: Any = None


class AffiliateSettingsPatchIn(_OpenPayload):
    enabled: Any = None
    shop_url: Any = None
    cookie_days: Any = None
    auto_approve_days: Any = None
    currency: Any = None
    recurring_months: Any = None
    max_links: Any = None


class AffiliateApproveIn(_OpenPayload):
    ids: Any = None
    confirm_flagged: Any = False


class AffiliateRejectIn(_OpenPayload):
    ids: Any = None


class AffiliateAssignIn(_OpenPayload):
    partner_id: Any = None


class AffiliateCouponCreateIn(_OpenPayload):
    partner_id: Any = None
    code: Any = None
    stripe_promotion_code_id: Any = None


class AffiliateLinkCreateIn(_OpenPayload):
    name: Any = None
    landing_path: Any = None
    partner_id: Any = None


class WebhookCreateIn(_OpenPayload):
    url: Any = None
    events: Any = None
    description: Any = ""


class WebhookUpdateIn(_OpenPayload):
    url: Any = None
    events: Any = None
    description: Any = None
    enabled: Any = None


class GdprRequestIn(_OpenPayload):
    email: Any = None
    confirm: Any = None


SCHEMA_BY_ACTION: dict[str, type[BaseModel]] = {
    "auth_login": LoginIn,
    "auth_mfa_login": MfaLoginIn,
    "password_reset_request": PasswordResetRequestIn,
    "password_reset_complete": PasswordResetCompleteIn,
    "leads_create": LeadCreateIn,
    "leads_update": LeadUpdateIn,
    "leads_assign": LeadAssignIn,
    "leads_bulk": LeadBulkIn,
    "users_create": UserCreateIn,
    "users_update": UserUpdateIn,
    "settings_update": SettingsPatchIn,
    "knowledge_upload": KnowledgeUploadIn,
    "knowledge_update": KnowledgeUpdateIn,
    "payout_record": PayoutRecordIn,
    "payout_confirm_wins": PayoutConfirmWinsIn,
    "agent_chat": AgentChatIn,
    "oauth_request_decision": OAuthDecisionIn,
    "affiliate_settings_update": AffiliateSettingsPatchIn,
    "affiliate_approve": AffiliateApproveIn,
    "affiliate_reject": AffiliateRejectIn,
    "affiliate_assign": AffiliateAssignIn,
    "affiliate_coupon_create": AffiliateCouponCreateIn,
    "affiliate_link_create": AffiliateLinkCreateIn,
    "affiliate_my_link_create": AffiliateLinkCreateIn,
    "webhooks_create": WebhookCreateIn,
    "webhooks_update": WebhookUpdateIn,
    "gdpr_export": GdprRequestIn,
    "gdpr_erasure_preview": GdprRequestIn,
    "gdpr_erase": GdprRequestIn,
}


def format_validation_error(exc: PydanticValidationError) -> str:
    """Return a clean, localized single-line error message from a Pydantic error."""
    errors = exc.errors()
    if errors:
        first = errors[0]
        ctx = first.get("ctx") or {}
        if isinstance(ctx.get("error"), ValueError):
            return str(ctx["error"])
        msg = first.get("msg")
        if isinstance(msg, str) and msg.startswith("Value error, "):
            return msg[len("Value error, "):]
    return t("Invalid request.")


def validate_action_body(action: str, body: dict) -> dict:
    """Validate `body` through the Pydantic schema registered for `action`.

    Returns the validated dictionary (preserving keys the domain handler expects)
    or raises `ValueError` with a localized message on schema failure.
    """
    schema = SCHEMA_BY_ACTION.get(action, _OpenPayload)
    try:
        model = schema.model_validate(body)
    except PydanticValidationError as exc:
        raise ValueError(format_validation_error(exc)) from exc
    return model.model_dump(exclude_unset=True) if schema is not AgentChatIn else {
        **body,
        **model.model_dump(exclude_unset=True),
    }
