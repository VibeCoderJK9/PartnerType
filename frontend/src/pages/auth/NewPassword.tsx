import { useState } from "react";
import { Check, Eye, EyeOff, X } from "lucide-react";
import { FormField, TextInput } from "../../components/FormControls";
import { useI18n } from "../../i18n";

/** The server's own minimum (api/validation.py). */
export const MIN_PASSWORD = 8;
const STRENGTH = ["setpw_enter_password", "setpw_weak", "setpw_medium", "setpw_good", "setpw_strong"];
const BARS = ["", "weak", "medium", "strong", "strong"];

const strengthOf = (password: string) =>
  [password.length >= MIN_PASSWORD, /[A-Z]/.test(password), /[0-9]/.test(password), /[^A-Za-z0-9]/.test(password)]
    .filter(Boolean).length;

export function NewPassword({ id, repeatId, password, repeat, onPassword, onRepeat }: {
  id: string;
  repeatId: string;
  password: string;
  repeat: string;
  onPassword: (value: string) => void;
  onRepeat: (value: string) => void;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const strength = strengthOf(password);
  const matches = password === repeat;
  const type = visible ? "text" : "password";
  const toggleLabel = t(visible ? "password_hide" : "password_show");
  return (
    <>
      <FormField label={t("setpw_password")} htmlFor={id} required>
        <div className="password-field">
          <TextInput
            id={id} type={type} autoComplete="new-password" placeholder={t("min_8_znakow")}
            value={password} onChange={(e) => onPassword(e.target.value)}
          />
          <button type="button" className="password-eye" aria-label={toggleLabel} title={toggleLabel} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          </button>
        </div>
        <div className="password-strength" aria-hidden="true">
          {[1, 2, 3, 4].map((step) => (
            <div key={step} className={`strength-bar ${step <= strength ? BARS[strength] : ""}`} />
          ))}
        </div>
        <div className="strength-label text-tertiary">{t(STRENGTH[strength] ?? "setpw_enter_password")}</div>
      </FormField>
      <FormField label={t("setpw_password_repeat")} htmlFor={repeatId} required>
        <TextInput
          id={repeatId} type={type} autoComplete="new-password"
          value={repeat} onChange={(e) => onRepeat(e.target.value)}
        />
        {repeat ? (
          <div className={`password-match ${matches ? "is-match" : "is-mismatch"}`}>
            {matches ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
            {t(matches ? "setpw_match" : "setpw_mismatch")}
          </div>
        ) : null}
      </FormField>
    </>
  );
}
