import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { Link } from "react-router-dom";
import type { BrandingInfo, PublicRegistrationField } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, FormField, TextareaInput, TextInput } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { useLeadLabels } from "../../leads/labels";
import { messageOf } from "../../leads/model";
import { AccountPage } from "./AccountPage";
import { MIN_PASSWORD, NewPassword } from "./NewPassword";

const EMPTY = { name: "", company: "", email: "", phone: "", bio: "" };
type Field = keyof typeof EMPTY;

/** The vendor's terms address, when it is one a browser may safely open. */
function safeAddress(value: string | null | undefined): string | undefined {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function RegisterPage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const { own } = useLeadLabels();
  const [branding, setBranding] = useState<BrandingInfo | null>(null);
  const [questions, setQuestions] = useState<PublicRegistrationField[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [form, setForm] = useState(EMPTY);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    api.get<BrandingInfo>("/api/branding").then(setBranding).catch(() => undefined);
    // Without the vendor's extra questions the form still registers.
    api
      .get<{ fields?: PublicRegistrationField[] }>("/api/registration-fields/public")
      .then((data) => setQuestions(Array.isArray(data.fields) ? data.fields : []))
      .catch(() => undefined);
  }, [api]);

  const bind = (field: Field) => ({
    id: `reg-${field}`,
    value: form[field],
    onChange: (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value }),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const name = form.name.trim();
    const company = form.company.trim();
    const email = form.email.trim();
    const phone = form.phone.trim();
    const problem = !name || !company || !email || !phone || !password ? "reg_fill_required"
      : password.length < MIN_PASSWORD ? "reg_password_min"
      : password !== repeat ? "setpw_mismatch_sentence"
      : !terms ? "reg_accept_terms"
      : null;
    if (problem) {
      setError(t(problem));
      return;
    }
    setError("");
    setBusy(true);
    try {
      await api.post("/api/auth/register", {
        name, company, email, phone, bio: form.bio.trim(), password,
        custom_fields: Object.fromEntries(
          Object.entries(answers).map(([id, value]) => [id, value.trim()]).filter(([, value]) => value),
        ),
      });
      setSent(true);
    } catch (err) {
      setError(messageOf(err) || t("err_generic_title"));
    } finally {
      setBusy(false);
    }
  }

  const pitch = (
    <>
      <h2 className="account-pitch-title">{t("reg_earn_heading")}</h2>
      <p className="account-pitch">{t("dolacz_do_naszego_programu_partnerskiego_zglasza")}</p>
    </>
  );

  if (sent) {
    return (
      <AccountPage branding={branding} pitch={pitch}>
        <div className="success-screen" role="status">
          <div className="success-icon"><Check size={36} aria-hidden="true" /></div>
          <h1 className="account-title">{t("rejestracja_wyslana")}</h1>
          <p className="text-secondary">{t("twoje_konto_zostalo_zarejestrowane_oczekuj_na_ak")}</p>
          <div className="account-owner">
            <strong>{t("reg_next_steps")}</strong>
            <p>{t("reg_next_steps_body")}</p>
          </div>
          <Link to="/" className="btn btn-primary btn-lg">{t("przejdz_do_logowania")}</Link>
        </div>
      </AccountPage>
    );
  }

  const termsUrl = safeAddress(branding?.partner_terms_url);
  const termsName = t("regulamin_programu_partnerskiego");
  return (
    <AccountPage branding={branding} pitch={pitch}>
      <Link to="/" className="auth-back-link"><ArrowLeft size={14} aria-hidden="true" /> {t("reg_back_login")}</Link>
      <h1 className="account-title">{t("utworz_konto_partnera")}</h1>
      <p className="account-lead">{t("wypelnij_formularz_administrator_zweryfikuje_i_a")}</p>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className="lead-form-grid">
          <FormField label={t("reg_full_name")} htmlFor="reg-name" required>
            <TextInput autoComplete="name" placeholder={t("ph_full_name")} {...bind("name")} />
          </FormField>
          <FormField label={t("reg_company_name")} htmlFor="reg-company" required>
            <TextInput autoComplete="organization" placeholder={t("ph_company")} {...bind("company")} />
          </FormField>
          <FormField label={t("email_label")} htmlFor="reg-email" required>
            <TextInput type="email" autoComplete="email" placeholder={t("jan_firma_pl")} {...bind("email")} />
          </FormField>
          <FormField label={t("reg_phone")} htmlFor="reg-phone" required>
            <TextInput type="tel" autoComplete="tel" placeholder="+48 600 100 200" {...bind("phone")} />
          </FormField>
          {questions.map((question) => (
            <FormField key={question.id} label={own(question.label, question.label_en)} htmlFor={`reg-field-${question.id}`}>
              <TextInput
                id={`reg-field-${question.id}`}
                maxLength={question.max_length || 200}
                value={answers[question.id] ?? ""}
                onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })}
              />
            </FormField>
          ))}
        </div>
        <FormField label={`${t("reg_about")} ${t("reg_optional")}`} htmlFor="reg-bio">
          <TextareaInput rows={3} placeholder={t("np_konsultant_it_z_10_letnim_doswiadczeniem_spec")} {...bind("bio")} />
        </FormField>
        <NewPassword
          id="reg-password" repeatId="reg-password-confirm"
          password={password} repeat={repeat} onPassword={setPassword} onRepeat={setRepeat}
        />
        <label className="account-terms">
          <input type="checkbox" id="reg-terms" checked={terms} onChange={(event) => setTerms(event.target.checked)} />
          <span>
            {t("reg_terms_prefix")}{" "}
            {termsUrl ? <a href={termsUrl} target="_blank" rel="noopener noreferrer">{termsName}</a> : <span>{termsName}</span>}{" "}
            {t("reg_terms_suffix")}
          </span>
        </label>
        {error ? <div className="auth-error show" role="alert">{error}</div> : null}
        <Button type="submit" id="register-btn" size="lg" fullWidth disabled={busy}>
          {t(busy ? "reg_registering" : "reg_create_account")}
        </Button>
        <p className="account-foot">{t("reg_have_account")} <Link to="/">{t("zaloguj_sie")}</Link></p>
      </form>
    </AccountPage>
  );
}
