import { useState, type FormEvent } from "react";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { messageOf } from "../../leads/model";
import { ErrorBox } from "../admin/settings/shared";

const LEVELS = [
  ["weak", "profile_pw_weak"],
  ["medium", "profile_pw_medium"],
  ["strong", "profile_pw_good"],
  ["strong", "profile_pw_strong"],
] as const;

const strengthOf = (password: string) =>
  [password.length >= 8, /[A-Z]/.test(password), /[0-9]/.test(password), /[^A-Za-z0-9]/.test(password)].filter(Boolean).length;

export function PasswordCard({ userId }: { userId: number }) {
  const { api, logout } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const score = strengthOf(next);
  const level = LEVELS[score - 1];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next.length < 8) return setError(t("profile_pw_too_short"));
    if (next !== again) return setError(t("profile_pw_mismatch"));
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/users/${userId}/password`, { current_password: current, new_password: next });
      showToast("success", t("profile_pw_changed"), t("profile_signing_out"));
      // The server has just ended every session of this account.
      await logout();
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
      setBusy(false);
    }
  }

  const field = (id: string, label: string, value: string, set: (value: string) => void, autoComplete: string) => (
    <TextInput id={id} aria-label={t(label)} type="password" autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} />
  );

  return (
    <Card title={t("zmiana_hasla")}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="lead-form-grid">
          <FormField label={t("biezace_haslo")} htmlFor="prof-cur-pw">
            {field("prof-cur-pw", "biezace_haslo", current, setCurrent, "current-password")}
          </FormField>
          <FormField label={t("nowe_haslo")} htmlFor="prof-new-pw">
            {field("prof-new-pw", "nowe_haslo", next, setNext, "new-password")}
            {level ? (
              <>
                <div className="password-strength">
                  {LEVELS.map((_, index) => <div key={index} className={`strength-bar ${index < score ? level[0] : ""}`.trim()} />)}
                </div>
                <div className="text-xs text-tertiary">{t(level[1])}</div>
              </>
            ) : null}
          </FormField>
          <FormField label={t("powtorz_nowe_haslo")} htmlFor="prof-new-pw2">
            {field("prof-new-pw2", "powtorz_nowe_haslo", again, setAgain, "new-password")}
          </FormField>
        </div>
        <ErrorBox>{error}</ErrorBox>
        <Button type="submit" variant="secondary" disabled={busy}>{t("zmien_haslo")}</Button>
      </form>
    </Card>
  );
}
