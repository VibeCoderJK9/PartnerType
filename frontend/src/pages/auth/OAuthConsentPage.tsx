import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import type { OAuthConsentRequest } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";

const OAUTH_REQ_RE = /^[A-Za-z0-9_-]{32,64}$/;

export function OAuthConsentPage() {
  const { api, user } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const reqId = params.get("req") || "";

  const [details, setDetails] = useState<OAuthConsentRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mfaNeeded, setMfaNeeded] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!OAUTH_REQ_RE.test(reqId)) {
      setError(t("oauth_invalid_request"));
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
        setError(err instanceof Error ? err.message : t("oauth_expired"));
      });
    return () => {
      active = false;
    };
  }, [api, navigate, reqId, t]);

  async function decide(approve: boolean) {
    setWorking(true);
    setError(null);
    try {
      const res = await api.post<{ redirect_to?: string }>(
        `/api/oauth/requests/${encodeURIComponent(reqId)}/decision`,
        { approve },
      );
      if (res.redirect_to) {
        window.location.assign(res.redirect_to);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("oauth_error_generic"));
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
        ) : error ? (
          <div className="auth-error show" role="alert">
            <span>{error}</span>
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
              <code>{details.redirect_uri}</code>
            </div>
            <div>
              <div className="text-xs text-tertiary">{t("oauth_scope_label")}</div>
              <p className="text-sm">{t("oauth_scope_read")}</p>
            </div>
            {details.loopback ? (
              <div className="auth-error show" role="note">
                <span>{t("oauth_loopback_warning")}</span>
              </div>
            ) : null}
            {details.punycode ? (
              <div className="auth-error show" role="note">
                <span>{t("oauth_punycode_warning")}</span>
              </div>
            ) : null}
            <p className="text-xs text-tertiary">{t("oauth_eu_warning")}</p>
            <div style={{ display: "flex", gap: 12, marginTop: 8 }}>
              <Button variant="primary" disabled={working} onClick={() => void decide(true)}>
                {working ? t("oauth_working") : t("oauth_allow")}
              </Button>
              <Button variant="secondary" disabled={working} onClick={() => void decide(false)}>
                {t("oauth_deny")}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </main>
  );
}
