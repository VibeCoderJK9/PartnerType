import { useEffect, useState, type FormEvent } from "react";
import type { BrandingInfo } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, FormField, SelectInput, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { Check, errorText } from "./shared";

const FIELDS = {
  company_name: "",
  company_email: "",
  company_url: "",
  partner_terms_url: "",
  currency: "PLN",
  lead_auto_commission: "0",
  lead_action_days: "2",
  mfa_required_for_staff: "0",
};
type Values = typeof FIELDS;
export type StoredSettings = Record<string, string | null | undefined>;

const CURRENCIES = ["PLN", "EUR", "USD", "GBP"];

export function GeneralSettings({
  settings,
  onSaved,
}: {
  settings: StoredSettings | null;
  onSaved: (next: StoredSettings) => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [values, setValues] = useState<Values>(FIELDS);
  const [busy, setBusy] = useState(false);

  // Saving another tab replaces the settings too; only a change to these fields may refill the form.
  const stored = settings
    ? JSON.stringify(Object.fromEntries(Object.entries(FIELDS).map(([key, empty]) => [key, settings[key] || empty])))
    : "";
  useEffect(() => {
    if (stored) setValues(JSON.parse(stored) as Values);
  }, [stored]);

  const set = (key: keyof Values) => (value: string) => setValues((prev) => ({ ...prev, [key]: value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    const days = Number(values.lead_action_days);
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      showToast("error", t("st_error"), t("st_deadline_range"));
      return;
    }
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
      const data = await api.patch<{ settings: StoredSettings }>("/api/settings", body);
      onSaved(data.settings);
      showToast("success", t("st_saved"), t("st_settings_saved"));
    } catch (err) {
      showToast("error", t("st_save_failed"), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      showToast("success", t("toast_copied"), t("st_link_copied"));
    } catch {
      // Without the Clipboard API the read-only field can still be selected by hand.
    }
  }

  const links = [
    { id: "st-register-link", label: t("st_register_link"), url: `${window.location.origin}/register.html` },
    { id: "st-login-link", label: t("st_login_link"), url: `${window.location.origin}/` },
  ];

  return (
    <div className="stack-md">
      <form onSubmit={save} className="stack-md" noValidate>
        <Card title={t("dane_firmy")}>
          <FormField label={t("st_platform_name")} htmlFor="st-company-name">
            <TextInput id="st-company-name" value={values.company_name} onChange={(e) => set("company_name")(e.target.value)} />
          </FormField>
          <FormField label={t("st_contact_email")} htmlFor="st-company-email">
            <TextInput id="st-company-email" type="email" value={values.company_email} onChange={(e) => set("company_email")(e.target.value)} />
          </FormField>
          <FormField label={t("st_website_url")} htmlFor="st-company-url">
            <TextInput id="st-company-url" type="url" value={values.company_url} onChange={(e) => set("company_url")(e.target.value)} />
          </FormField>
          <FormField label={t("st_currency")} htmlFor="st-currency">
            <SelectInput id="st-currency" value={values.currency} onChange={(e) => set("currency")(e.target.value)}>
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {t(`currency_${code.toLowerCase()}`)}
                </option>
              ))}
            </SelectInput>
          </FormField>
        </Card>

        <Card title={t("st_partner_links")}>
          <p className="text-xs text-muted">{t("st_partner_links_hint")}</p>
          {links.map((link) => (
            <FormField key={link.id} label={link.label} htmlFor={link.id}>
              <div className="field-with-action">
                <TextInput id={link.id} readOnly value={link.url} onFocus={(e) => e.target.select()} />
                <Button variant="secondary" onClick={() => void copyLink(link.url)}>
                  {t("action_copy")}
                </Button>
              </div>
            </FormField>
          ))}
          <FormField label={t("st_partner_terms_url")} htmlFor="st-terms-url" hint={t("st_partner_terms_url_hint")}>
            <TextInput
              id="st-terms-url"
              type="url"
              maxLength={500}
              placeholder={t("ph_terms_url")}
              value={values.partner_terms_url}
              onChange={(e) => set("partner_terms_url")(e.target.value)}
            />
          </FormField>
        </Card>

        <Card title={t("konfiguracja_leadow")}>
          <Check
            label={t("auto_prowizja_przy_akceptacji")}
            checked={values.lead_auto_commission === "1"}
            onChange={(on) => set("lead_auto_commission")(on ? "1" : "0")}
          />
          <p className="text-xs text-muted">{t("system_naliczy_prowizje_wedlug_poziomu_partnera")}</p>
          <FormField label={t("termin_rozpatrzenia_leada_dni")} htmlFor="st-action-days" hint={t("st_lead_deadline_hint")}>
            <TextInput
              id="st-action-days"
              type="number"
              min="1"
              max="90"
              value={values.lead_action_days}
              onChange={(e) => set("lead_action_days")(e.target.value)}
            />
          </FormField>
        </Card>

        <Card title={t("st_security_title")}>
          <Check
            label={t("st_mfa_required_title")}
            checked={values.mfa_required_for_staff === "1"}
            onChange={(on) => set("mfa_required_for_staff")(on ? "1" : "0")}
          />
          <p className="text-xs text-muted">{t("st_mfa_required_hint")}</p>
        </Card>

        <div>
          <Button type="submit" disabled={busy || !settings}>
            {t("st_save_settings")}
          </Button>
        </div>
      </form>
      <LogoSettings />
    </div>
  );
}

function LogoSettings() {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<BrandingInfo>("/api/branding")
      .then((info) => setVersion(info.logo_version ?? null))
      .catch(() => undefined);
  }, [api]);

  async function send(write: () => Promise<BrandingInfo>, done: string) {
    try {
      setVersion((await write()).logo_version ?? null);
      showToast("success", t("st_saved"), t(done));
    } catch (err) {
      showToast("error", t("st_save_failed"), errorText(err, ""));
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      showToast("error", t("st_error"), t("st_logo_wrong_type"));
      return;
    }
    if (file.size > 200 * 1024) {
      showToast("error", t("st_error"), t("st_logo_too_big"));
      return;
    }
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("read_failed"));
      reader.readAsDataURL(file);
    });
    await send(() => api.put<BrandingInfo>("/api/branding/logo", { data }), "st_logo_saved");
  }

  return (
    <Card title={t("st_logo_title")}>
      <p className="text-xs text-muted">{t("st_logo_hint")}</p>
      {version ? (
        <img id="st-logo-preview" src={`/api/branding/logo?v=${encodeURIComponent(version)}`} alt="" height={48} />
      ) : (
        <p className="text-muted">{t("st_logo_none")}</p>
      )}
      <div className="action-row">
        <input
          id="st-logo-file"
          type="file"
          className="form-input"
          aria-label={t("st_logo_choose")}
          accept="image/png,image/jpeg"
          onChange={(e) => void upload(e.target.files?.[0])}
        />
        {version ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void send(() => api.delete<BrandingInfo>("/api/branding/logo"), "st_logo_removed")}
          >
            {t("st_logo_remove")}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
