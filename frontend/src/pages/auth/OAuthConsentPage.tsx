import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import type { OAuthConsentRequest } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { ROLE_LABELS } from "../admin/audit/roles";

/** Refusals the person can act on. A missing request reads as an expired one. */
const REFUSALS: Record<string, string> = {
  integrations_disabled: "oauth_integrations_off",
  partners_disabled: "oauth_partners_off",
  role_not_allowed: "oauth_role_not_allowed",
  request_expired: "oauth_expired",
};
function refusalKey(err: unknown) {
  if (!(err instanceof ApiError)) return "oauth_error_generic";
  return REFUSALS[err.code ?? ""] ?? (err.status === 404 ? "oauth_expired" : "oauth_error_generic");
}

/** The decision may only lead back to a web address. */
function webAddress(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

const OAUTH_REQ_RE = /^[A-Za-z0-9_-]{32,64}$/;

export function OAuthConsentPage() {
  const { api, user } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const reqId = params.get("req") || "";

  const [details, setDetails] = useState<OAuthConsentRequest | null>(null);
  /** A dictionary key, so the text follows the language switch. */
  const [error, setError] = useState<string | null>(null);
  const [mfaNeeded, setMfaNeeded] = useState(false);
  const [working, setWorking] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!OAUTH_REQ_RE.test(reqId)) {
      setError("oauth_invalid_request");
      return;
    }
    let active = true;
    api
      .get<OAuthConsentRequest>(`/api/oauth/requests/${encodeURIComponent(reqId)}`)
      .then((res) => {
        if (active) setDetails(res);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          navigate(`/?oauth=${encodeURIComponent(reqId)}`, { replace: true });
          return;
        }
        if (err instanceof ApiError && err.code === "mfa_setup_required") {
          setMfaNeeded(true);
          return;
        }
        setError(refusalKey(err));
      });
    return () => {
      active = false;
    };
  }, [api, navigate, reqId]);

  async function decide(approve: boolean) {
    setWorking(true);
    setError(null);
    try {
      const res = await api.post<{ redirect_to?: string }>(
        `/api/oauth/requests/${encodeURIComponent(reqId)}/decision`,
        { approve },
      );
      const target = webAddress(res.redirect_to);
      if (!target) throw new Error("unusable address");
      setLeaving(true);
      window.location.assign(target);
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_setup_required") setMfaNeeded(true);
      else setError(refusalKey(err));
      setWorking(false);
    }
  }

  return (
    <main className="main-content" style={{ maxWidth: 600, margin: "40px auto" }}>
      <Card
        title={t("oauth_title")}
        actions={
          <div className="lang-switcher">
            {languages.map((code) => (
              <button
                key={code}
                type="button"
                className={`lang-btn lang-switcher-btn ${lang === code ? "active" : ""}`.trim()}
                data-lang={code}
                onClick={() => setLang(code)}
              >
                {code.toUpperCase()}
              </button>
            ))}
          </div>
        }
      >
        <p className="text-sm text-secondary" style={{ marginBottom: 16 }}>
          {t("oauth_intro")}
        </p>

        {mfaNeeded ? (
          <div role="alert">
            <p className="text-sm">{t("oauth_mfa_required")}</p>
            <Link to={user?.role === "partner" ? "/partner/profile" : "/admin/profile"}>
              {t("oauth_open_profile")}
            </Link>
          </div>
        ) : leaving ? (
          <p className="text-sm" role="status">
            {t("oauth_redirecting")}
          </p>
        ) : error && !details ? (
          <div className="auth-error show" role="alert">
            <span>{t(error)}</span>
          </div>
        ) : !details ? (
          <span className="spinner" aria-label={t("oauth_working")} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <div className="text-xs text-tertiary">{t("oauth_client_label")}</div>
              <strong>{details.client_name}</strong>{" "}
              <StatusBadge tone="warning">{t("oauth_client_self_declared")}</StatusBadge>
            </div>
            <div>
              <div className="text-xs text-tertiary">{t("oauth_redirect_label")}</div>
              <code>{details.redirect_host}</code>
            </div>
            <div>
              <div className="text-xs text-tertiary">{t("oauth_scope_label")}</div>
              <p className="text-sm">{t("oauth_scope_read")}</p>
            </div>
            {details.redirect_is_loopback ? (
              <div className="auth-error show" role="note">
                <span>{t("oauth_loopback_warning")}</span>
              </div>
            ) : null}
            {details.redirect_host_punycode ? (
              <div className="auth-error show" role="note">
                <span>{t("oauth_punycode_warning")}</span>
              </div>
            ) : null}
            <p className="text-xs text-tertiary">{t("oauth_eu_warning")}</p>
            <p className="text-sm text-secondary">
              {t("oauth_signed_in_as", {
                name: details.user.name,
                role: t(ROLE_LABELS[details.user.role] ?? "role_partner"),
              })}
            </p>
            {error ? (
              <div className="auth-error show" role="alert">
                <span>{t(error)}</span>
              </div>
            ) : null}
            <div style={{ display: "flex", gap: 12, marginTop: 8 }}>
              <Button id="oauth-allow" variant="primary" disabled={working} onClick={() => void decide(true)}>
                {working ? t("oauth_working") : t("oauth_allow")}
              </Button>
              <Button id="oauth-deny" variant="secondary" disabled={working} onClick={() => void decide(false)}>
                {t("oauth_deny")}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </main>
  );
}
