import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { RegistrationField } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, SelectInput, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

export function RegisterPage() {
  const { api } = useAuth();
  const { lang, languages, setLang, t } = useI18n();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [fields, setFields] = useState<RegistrationField[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [terms, setTerms] = useState(false);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<{ fields?: RegistrationField[] }>("/api/registration-fields/public")
      .then((res) => {
        if (active && Array.isArray(res.fields)) {
          setFields(res.fields.filter((f) => f.active));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!name.trim() || !email.trim() || !company.trim()) {
      setError(t("reg_fill_required"));
      return;
    }
    if (password.length < 10) {
      setError(t("reg_password_min"));
      return;
    }
    if (password !== confirmPassword) {
      setError(t("setpw_mismatch_sentence"));
      return;
    }
    if (!terms) {
      setError(t("reg_accept_terms"));
      return;
    }

    setSubmitting(true);
    try {
      await api.post("/api/auth/register", {
        name: name.trim(),
        email: email.trim(),
        company: company.trim(),
        phone: phone.trim(),
        password,
        custom_fields: customValues,
      });
      showToast("success", t("reg_create_account"), "");
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("err_generic_title"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="main-content" style={{ maxWidth: 640, margin: "32px auto" }}>
      <Card
        title={t("auth_register_partner")}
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
        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          {error ? (
            <div className="auth-error show" role="alert" style={{ marginBottom: 16 }}>
              <span>{error}</span>
            </div>
          ) : null}

          <FormField label={t("form_lead_client_name")} htmlFor="reg-name" required>
            <TextInput id="reg-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </FormField>
          <FormField label={t("email_label")} htmlFor="reg-email" required>
            <TextInput id="reg-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </FormField>
          <FormField label={t("form_lead_company")} htmlFor="reg-company" required>
            <TextInput id="reg-company" value={company} onChange={(e) => setCompany(e.target.value)} required />
          </FormField>
          <FormField label={t("form_lead_client_phone")} htmlFor="reg-phone">
            <TextInput id="reg-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </FormField>

          {fields.map((field) => {
            const label = lang === "en" && field.label_en ? field.label_en : field.label;
            const fid = String(field.id);
            const opts = Array.isArray(field.options) ? field.options : [];
            return (
              <FormField key={field.id} label={label} htmlFor={`reg-field-${field.id}`} required={Boolean(field.required)}>
                {field.field_type === "select" && opts.length > 0 ? (
                  <SelectInput
                    id={`reg-field-${field.id}`}
                    value={customValues[fid] ?? ""}
                    onChange={(e) => setCustomValues((prev) => ({ ...prev, [fid]: e.target.value }))}
                  >
                    <option value="">—</option>
                    {opts.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </SelectInput>
                ) : (
                  <TextInput
                    id={`reg-field-${field.id}`}
                    value={customValues[fid] ?? ""}
                    onChange={(e) => setCustomValues((prev) => ({ ...prev, [fid]: e.target.value }))}
                  />
                )}
              </FormField>
            );
          })}

          <FormField label={t("password_label")} htmlFor="reg-password" required>
            <TextInput
              id="reg-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </FormField>
          <FormField label={t("password_label")} htmlFor="reg-password-confirm" required>
            <TextInput
              id="reg-password-confirm"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </FormField>

          <div className="form-group">
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                id="reg-terms"
                checked={terms}
                onChange={(e) => setTerms(e.target.checked)}
              />
              <span className="text-sm">{t("reg_accept_terms")}</span>
            </label>
          </div>

          <Button type="submit" fullWidth size="lg" disabled={submitting}>
            {submitting ? t("reg_registering") : t("reg_create_account")}
          </Button>
          <p className="text-sm text-tertiary" style={{ marginTop: 12, textAlign: "center" }}>
            <Link to="/">{t("login_btn")}</Link>
          </p>
        </form>
      </Card>
    </main>
  );
}
