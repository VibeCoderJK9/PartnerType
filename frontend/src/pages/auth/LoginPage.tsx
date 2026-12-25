import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, LogIn, Mail, Shield, Users } from "lucide-react";
import type { BrandingInfo, LoginDoor } from "../../api/types";
import { safePostLoginTarget, useAuth } from "../../auth/AuthContext";
import { useI18n } from "../../i18n";

export function LoginPage() {
  const { user, loading, api, login, completeMfaLogin } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const oauthParam = searchParams.get("oauth");

  const [door, setDoor] = useState<LoginDoor>("producent");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [branding, setBranding] = useState<BrandingInfo | null>(null);

  useEffect(() => {
    if (!loading && user) {
      navigate(safePostLoginTarget(user.role, oauthParam), { replace: true });
    }
  }, [loading, user, navigate, oauthParam]);

  useEffect(() => {
    let active = true;
    api
      .get<BrandingInfo>("/api/branding")
      .then((info) => {
        if (active) setBranding(info);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    if (mfaChallenge) {
      if (!mfaCode.trim()) {
        setErrorMsg(t("err_fill_all_fields"));
        return;
      }
      setSubmitting(true);
      try {
        const res = await completeMfaLogin(mfaChallenge, mfaCode.trim());
        if (res.user) {
          navigate(safePostLoginTarget(res.user.role, oauthParam), { replace: true });
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : t("login_error"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!email.trim() || !password) {
      setErrorMsg(t("err_fill_all_fields"));
      return;
    }

    setSubmitting(true);
    try {
      const res = await login(door, email.trim(), password);
      if (res.mfa_required && res.challenge) {
        setMfaChallenge(res.challenge);
        setMfaCode("");
        return;
      }
      if (res.user) {
        if (res.mfa_setup_required) {
          navigate(res.user.role === "partner" ? "/partner/profile" : "/admin/profile", { replace: true });
        } else {
          navigate(safePostLoginTarget(res.user.role, oauthParam), { replace: true });
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("login_error"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotPassword() {
    setErrorMsg(null);
    setNoticeMsg(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setErrorMsg(t("forgot_needs_email"));
      return;
    }
    setSendingReset(true);
    try {
      await api.post("/api/auth/password-reset", { email: trimmed });
    } catch {
      // Identical response regardless of whether the address exists.
    } finally {
      setSendingReset(false);
      setNoticeMsg(t("forgot_sent"));
    }
  }

  const brandName = branding?.company_name || t("partner_center");

  return (
    <div className="auth-page">
      <div className="auth-brand">
        <div className="auth-brand-logo">
          <div className="auth-brand-logo-icon">
            {branding?.logo_version ? (
              <img className="brand-logo" src={`/api/branding/logo?v=${encodeURIComponent(branding.logo_version)}`} alt={brandName} />
            ) : (
              <>
                <img className="brand-logo brand-logo-light" src="/img/logo-light-128.png" alt={brandName} />
                <img className="brand-logo brand-logo-dark" src="/img/logo-dark-128.png" alt="" />
              </>
            )}
          </div>
          <span className="auth-brand-name">{brandName}</span>
        </div>

        <div className="auth-brand-content">
          <h1 className="auth-brand-tagline">
            <span>{t("auth_hero_manage")}</span>
            <br />
            <span>{t("auth_hero_with_partners")}</span>
            <br />
            <span>{t("skuteczniej_niz_kiedykolwiek")}</span>
          </h1>
          <p className="auth-brand-desc">{t("kompleksowa_platforma_saas_do_zarzadzania_progra")}</p>
        </div>
        <div className="auth-tree-bg" />
      </div>

      <div className="auth-form-panel">
        <div className="auth-lang-switcher">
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

        <div className="auth-form-container">
          <div className="auth-form-header">
            <h2 className="auth-form-title">{t("login_title")}</h2>
            <p className="auth-form-subtitle">{t("login_subtitle")}</p>
          </div>

          {!mfaChallenge ? (
            <div className="role-tabs">
              <button
                type="button"
                className={`role-tab ${door === "producent" ? "active" : ""}`.trim()}
                data-role="producent"
                id="tab-producent"
                onClick={() => setDoor("producent")}
              >
                <div className="role-tab-icon">
                  <Shield size={18} aria-hidden="true" />
                </div>
                <span className="role-tab-label">{t("tab_producer")}</span>
              </button>
              <button
                type="button"
                className={`role-tab ${door === "partner" ? "active" : ""}`.trim()}
                data-role="partner"
                id="tab-partner"
                onClick={() => setDoor("partner")}
              >
                <div className="role-tab-icon">
                  <Users size={18} aria-hidden="true" />
                </div>
                <span className="role-tab-label">{t("tab_partner")}</span>
              </button>
            </div>
          ) : null}

          <form className="auth-form" id="auth-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            {errorMsg || noticeMsg ? (
              <div className="auth-error show" id="auth-error" role={errorMsg ? "alert" : "status"}>
                <AlertCircle size={16} aria-hidden="true" />
                <span>{errorMsg || noticeMsg}</span>
              </div>
            ) : null}

            {mfaChallenge ? (
              <div className="form-group">
                <label className="form-label" htmlFor="mfa-code">
                  {t("mfa_code_label")}
                </label>
                <input
                  id="mfa-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className="form-input"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  autoFocus
                  required
                />
                <p className="form-hint">{t("mfa_backup_hint")}</p>
              </div>
            ) : (
              <>
                <div className="form-group">
                  <label className="form-label" htmlFor="auth-email">
                    {t("email_label")}
                  </label>
                  <div className="input-wrapper">
                    <Mail className="input-icon" size={16} aria-hidden="true" />
                    <input
                      type="email"
                      id="auth-email"
                      className="form-input"
                      placeholder={t(
                        door === "producent"
                          ? "auth_email_example_vendor"
                          : "auth_email_example_partner",
                      )}
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="form-group">
                  <div className="flex justify-between items-center">
                    <label className="form-label" htmlFor="auth-password">
                      {t("password_label")}
                    </label>
                    <button
                      type="button"
                      className="forgot-link btn btn-ghost btn-sm"
                      disabled={sendingReset}
                      onClick={() => void handleForgotPassword()}
                    >
                      {sendingReset ? t("forgot_sending") : t("forgot_password")}
                    </button>
                  </div>
                  <div className="input-wrapper">
                    <Lock className="input-icon" size={16} aria-hidden="true" />
                    <input
                      type={showPassword ? "text" : "password"}
                      id="auth-password"
                      className="form-input"
                      placeholder="••••••••"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      id="toggle-password"
                      className="btn btn-ghost btn-sm"
                      aria-label={t("password_label")}
                      onClick={() => setShowPassword((prev) => !prev)}
                      style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)" }}
                    >
                      {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            <button type="submit" className="btn btn-primary btn-full btn-lg" id="login-btn" disabled={submitting}>
              <LogIn size={16} aria-hidden="true" />
              <span>{t(mfaChallenge ? "mfa_login_btn" : "login_btn")}</span>
            </button>

            {mfaChallenge ? null : (
              <p className="text-sm text-tertiary" style={{ textAlign: "center", marginTop: 16 }}>
                <span>{t("auth_no_account")}</span>{" "}
                <Link to="/register" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span>{t("auth_register_partner")}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </p>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
