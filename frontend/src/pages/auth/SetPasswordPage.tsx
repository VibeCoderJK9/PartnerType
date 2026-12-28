import { useEffect, useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import type { BrandingInfo } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, FormField } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { messageOf } from "../../leads/model";
import { AccountPage } from "./AccountPage";
import { MIN_PASSWORD, NewPassword } from "./NewPassword";

type Invitation = { name: string; email: string };

/** Two arrivals share this page: an invited person and somebody recovering a password. */
export function SetPasswordPage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  // Only the flag tells the two apart; the secret is always `token`.
  const reset = params.get("reset") === "1";

  const [branding, setBranding] = useState<BrandingInfo | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [invalid, setInvalid] = useState(!token);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<BrandingInfo>("/api/branding").then(setBranding).catch(() => undefined);
  }, [api]);

  useEffect(() => {
    // A reset link is not looked up: that would tell a thief whose account it is.
    if (!token || reset) return;
    api
      .get<{ invitation?: Invitation }>(`/api/invitations/${encodeURIComponent(token)}`)
      .then((data) => (data.invitation ? setInvitation(data.invitation) : setInvalid(true)))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) setInvalid(true);
        else setError(messageOf(err));
      });
  }, [api, token, reset]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(t("setpw_too_short"));
      return;
    }
    if (password !== repeat) {
      setError(t("setpw_mismatch_sentence"));
      return;
    }
    setError("");
    setBusy(true);
    try {
      const secret = encodeURIComponent(token);
      await api.post(reset ? `/api/auth/password-reset/${secret}` : `/api/invitations/${secret}/accept`, { password });
      navigate("/", { replace: true });
    } catch (err) {
      setError(messageOf(err) || t("err_generic_title"));
      setBusy(false);
    }
  }

  if (invalid) {
    return (
      <AccountPage title={t("link_nie_dziala")} branding={branding}>
        <div className="success-screen">
          <div className="success-icon is-error"><TriangleAlert size={36} aria-hidden="true" /></div>
          <h1 className="account-title">{t("link_nie_dziala")}</h1>
          <p className="text-secondary">{t("ten_link_do_ustawienia_hasla_jest_nieprawidlowy_")}</p>
          <Link to="/" className="btn btn-primary btn-lg">{t("przejdz_do_logowania")}</Link>
        </div>
      </AccountPage>
    );
  }

  return (
    <AccountPage title={t("ustaw_haslo")} branding={branding}>
      <h1 className="account-title">{t("ustaw_haslo")}</h1>
      <p className="account-lead">{t("ostatni_krok_wybierz_haslo_do_swojego_konta")}</p>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <FormField label={t("setpw_account")}>
          <div className="account-owner">
            {reset ? t("setpw_reset_account") : invitation ? `${invitation.name} (${invitation.email})` : "…"}
          </div>
        </FormField>
        <NewPassword
          id="setpw-password" repeatId="setpw-confirm"
          password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat}
        />
        {error ? <div className="auth-error show" role="alert">{error}</div> : null}
        <Button id="setpw-submit" type="submit" size="lg" fullWidth disabled={busy}>
          {t("ustaw_haslo_i_przejdz_do_logowania")}
        </Button>
      </form>
    </AccountPage>
  );
}
