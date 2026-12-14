import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

interface InvitePreview {
  email?: string;
  name?: string;
  role?: string;
  company?: string;
}

export function SetPasswordPage() {
  const { api } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const resetToken = params.get("reset");
  const inviteToken = params.get("token") || params.get("invite");

  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!inviteToken || resetToken) return;
    let active = true;
    api
      .get<InvitePreview>(`/api/invitations/${encodeURIComponent(inviteToken)}`)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : t("err_generic_title"));
      });
    return () => {
      active = false;
    };
  }, [api, inviteToken, resetToken, t]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!password) {
      setError(t("setpw_enter_password"));
      return;
    }
    if (password.length < 10) {
      setError(t("setpw_too_short"));
      return;
    }
    if (password !== confirm) {
      setError(t("setpw_mismatch_sentence"));
      return;
    }

    setSubmitting(true);
    try {
      if (resetToken) {
        await api.post(`/api/auth/password-reset/${encodeURIComponent(resetToken)}`, { password });
      } else if (inviteToken) {
        await api.post(`/api/invitations/${encodeURIComponent(inviteToken)}/accept`, { password });
      } else {
        setError(t("err_generic_title"));
        return;
      }
      showToast("success", t("setpw_reset_account"), "");
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("err_generic_title"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="main-content" style={{ maxWidth: 520, margin: "48px auto" }}>
      <Card
        title={t("setpw_reset_account")}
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
        {preview?.email ? (
          <p className="text-sm text-secondary" style={{ marginBottom: 12 }}>
            {preview.name ? `${preview.name} · ` : ""}
            {preview.email}
          </p>
        ) : null}

        {error ? (
          <div className="auth-error show" role="alert" style={{ marginBottom: 16 }}>
            <span>{error}</span>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          <FormField label={t("password_label")} htmlFor="setpw-password" required>
            <TextInput
              id="setpw-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </FormField>
          <FormField label={t("password_label")} htmlFor="setpw-confirm" required>
            <TextInput
              id="setpw-confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
          </FormField>
          <Button id="setpw-submit" type="submit" fullWidth disabled={submitting}>
            {t("setpw_reset_account")}
          </Button>
          <p className="text-sm text-tertiary" style={{ marginTop: 12, textAlign: "center" }}>
            <Link to="/">{t("login_btn")}</Link>
          </p>
        </form>
      </Card>
    </main>
  );
}
