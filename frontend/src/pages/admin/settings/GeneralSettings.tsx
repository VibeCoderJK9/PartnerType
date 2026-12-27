import { useEffect, useState } from "react";
import type { BrandingInfo } from "../../../api/types";
import { isAdminRole, useAuth } from "../../../auth/AuthContext";
import { announceBrand } from "../../../components/AppShell";
import { useCopy } from "../../../components/CopyField";
import { FormField, SelectInput, TextInput, UnitInput } from "../../../components/FormControls";
import { Switch } from "../../../components/SwitchRow";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { NameField, SettingRow, SettingsCard } from "./parts";
import { useAtOnce, useNumberCheck, useSettingsWriter, type SettingsProps } from "./shared";

const CURRENCIES = ["PLN", "EUR", "USD", "GBP"];

export function CompanySettings({ settings, onSaved }: SettingsProps) {
  const { t } = useI18n();
  const write = useSettingsWriter(onSaved);
  const [open, setOpen] = useState<"details" | "currency" | null>(null);
  const stored = (key: string) => settings?.[key] || "";

  return (
    <SettingsCard id="company" title={t("st_group_company")}>
      <ul className="set-rows">
        <SettingRow
          name={t("st_name_and_contact")}
          about={[stored("company_email"), stored("company_url")].filter(Boolean).join(", ")}
          value={stored("company_name")}
          onOpen={settings ? () => setOpen("details") : undefined}
        />
        <LogoRow />
        <SettingRow
          name={t("st_currency")}
          about={t("st_currency_about")}
          value={stored("currency")}
          onOpen={settings ? () => setOpen("currency") : undefined}
        />
      </ul>
      {open === "details" ? (
        <EditPanel
          title={t("st_name_and_contact")}
          start={{ company_name: stored("company_name"), company_email: stored("company_email"), company_url: stored("company_url") }}
          onSave={async (draft) => {
            await write(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()])));
            announceBrand();
          }}
          onClose={() => setOpen(null)}
        >
          {(draft, set) => (
            <>
              <NameField id="st-company-name" label={t("st_platform_name")} maxLength={120} value={draft.company_name} onChange={(company_name) => set({ company_name })} />
              <FormField label={t("st_contact_email")} htmlFor="st-company-email">
                <TextInput id="st-company-email" type="email" value={draft.company_email} onChange={(e) => set({ company_email: e.target.value })} />
              </FormField>
              <FormField label={t("st_website_url")} htmlFor="st-company-url">
                <TextInput id="st-company-url" type="url" value={draft.company_url} onChange={(e) => set({ company_url: e.target.value })} />
              </FormField>
            </>
          )}
        </EditPanel>
      ) : null}
      {open === "currency" ? (
        <EditPanel
          title={t("st_currency")}
          start={{ currency: stored("currency") || "PLN" }}
          onSave={async (draft) => {
            await write(draft);
            announceBrand();
          }}
          onClose={() => setOpen(null)}
        >
          {(draft, set) => (
            <FormField label={t("st_currency")} htmlFor="st-currency" hint={t("st_currency_hint")}>
              <SelectInput id="st-currency" value={draft.currency} onChange={(e) => set({ currency: e.target.value })}>
                {CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {t(`currency_${code.toLowerCase()}`)}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });

function LogoRow() {
  const { api } = useAuth();
  const { t } = useI18n();
  const [version, setVersion] = useState<string | null>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api.get<BrandingInfo>("/api/branding").then((info) => setVersion(info.logo_version ?? null), () => undefined);
  }, [api]);

  async function send(write: Promise<BrandingInfo>) {
    setVersion((await write).logo_version ?? null);
    announceBrand();
  }

  const stored = version ? `/api/branding/logo?v=${encodeURIComponent(version)}` : "";
  return (
    <>
      <SettingRow
        name={t("st_logo")}
        about={t("st_logo_about")}
        value={stored ? <img id="st-logo-preview" className="set-logo" src={stored} alt="" /> : version === null ? t("st_to_add") : ""}
        action={version === null ? t("st_add") : undefined}
        onOpen={version === undefined ? undefined : () => setOpen(true)}
      />
      {open ? (
        <EditPanel
          title={t("st_logo")}
          start={{ file: "", data: "", refusal: "" }}
          problem={(draft) => draft.refusal || (draft.data ? "" : t("st_logo_pick"))}
          onSave={(draft) => send(api.put<BrandingInfo>("/api/branding/logo", { data: draft.data }))}
          onClose={() => setOpen(false)}
          remove={version ? {
            label: t("st_logo_remove"),
            question: t("st_logo_remove_q"),
            done: t("st_removed"),
            run: () => send(api.delete<BrandingInfo>("/api/branding/logo")),
          } : undefined}
        >
          {(draft, set) => (
            <>
              <div className="logo-frame">
                {draft.data || stored ? <img src={draft.data || stored} alt="" /> : <span className="set-about">{t("st_logo_none")}</span>}
              </div>
              <div className="logo-pick">
                <label className="btn btn-secondary file-btn">
                  {t("st_logo_choose")}
                  <input
                    id="st-logo-file"
                    type="file"
                    accept="image/png,image/jpeg"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const refusal = !["image/png", "image/jpeg"].includes(file.type) ? "st_logo_wrong_type"
                        : file.size > 200 * 1024 ? "st_logo_too_big" : "";
                      set({ file: file.name, refusal: refusal && t(refusal), data: refusal ? "" : await readFile(file) });
                    }}
                  />
                </label>
                <span className="set-about">{draft.file || t("st_logo_hint")}</span>
              </div>
              {draft.refusal ? <div className="error-box" role="alert">{draft.refusal}</div> : null}
            </>
          )}
        </EditPanel>
      ) : null}
    </>
  );
}

export function LinksSettings({ settings, onSaved }: SettingsProps) {
  const { t } = useI18n();
  const copy = useCopy();
  const write = useSettingsWriter(onSaved);
  const [open, setOpen] = useState(false);
  const terms = settings?.partner_terms_url || "";
  const links = [
    { name: t("st_register_link"), url: `${window.location.origin}/register.html` },
    { name: t("st_login_link"), url: `${window.location.origin}/` },
  ];

  return (
    <SettingsCard id="links" title={t("st_for_partners")} about={t("st_partner_links_hint")}>
      <ul className="set-rows">
        {links.map((link) => (
          <SettingRow key={link.url} name={link.name} about={<span className="set-address">{link.url}</span>} action={t("action_copy")} onOpen={() => void copy(link.url)} />
        ))}
        <SettingRow
          name={t("st_terms")}
          about={terms ? <span className="set-address">{terms}</span> : t("st_partner_terms_url_hint")}
          value={!settings || terms ? "" : t("st_to_add")}
          action={terms ? undefined : t("st_add")}
          onOpen={settings ? () => setOpen(true) : undefined}
        />
      </ul>
      {open ? (
        <EditPanel
          title={t("st_terms")}
          start={{ partner_terms_url: terms }}
          onSave={(draft) => write({ partner_terms_url: draft.partner_terms_url.trim() })}
          onClose={() => setOpen(false)}
        >
          {(draft, set) => (
            <FormField label={t("st_terms")} htmlFor="st-terms-url" hint={t("st_partner_terms_url_hint")}>
              <TextInput
                id="st-terms-url"
                type="url"
                maxLength={500}
                placeholder={t("ph_terms_url")}
                value={draft.partner_terms_url}
                onChange={(e) => set({ partner_terms_url: e.target.value })}
              />
            </FormField>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}

export function SecuritySettings({ settings, onSaved }: SettingsProps) {
  const { user } = useAuth();
  const { t } = useI18n();
  const write = useSettingsWriter(onSaved);
  const atOnce = useAtOnce();
  const admin = isAdminRole(user?.role);
  const name = t("st_mfa_required_title");
  return (
    <SettingsCard id="security" title={t("st_team_signin")}>
      <ul className="set-rows">
        <SettingRow name={name} about={t(admin ? "st_mfa_required_hint" : "st_admin_only")}>
          <Switch
            id="st-mfa-required"
            label={name}
            checked={settings?.mfa_required_for_staff === "1"}
            disabled={!settings || !admin}
            onChange={(on) => void atOnce(name, () => write({ mfa_required_for_staff: on ? "1" : "0" }))}
          />
        </SettingRow>
      </ul>
    </SettingsCard>
  );
}

export function DecisionSettings({ settings, onSaved }: SettingsProps) {
  const { t, plural, pluralize } = useI18n();
  const write = useSettingsWriter(onSaved);
  const atOnce = useAtOnce();
  const check = useNumberCheck();
  const [open, setOpen] = useState(false);
  const deadline = t("termin_rozpatrzenia_leada_dni");
  const automatic = t("st_auto_commission");
  const days = settings?.lead_action_days || "2";

  return (
    <SettingsCard id="decision" title={t("st_topic_decision")}>
      <ul className="set-rows">
        <SettingRow
          name={deadline}
          about={t("st_lead_deadline_hint")}
          value={settings ? pluralize(Number(days), "unit_day") : ""}
          onOpen={settings ? () => setOpen(true) : undefined}
        />
        <SettingRow name={automatic} about={t("system_naliczy_prowizje_wedlug_poziomu_partnera")}>
          <Switch
            id="st-auto-commission"
            label={automatic}
            checked={settings?.lead_auto_commission === "1"}
            disabled={!settings}
            onChange={(on) => void atOnce(automatic, () => write({ lead_auto_commission: on ? "1" : "0" }))}
          />
        </SettingRow>
      </ul>
      {open ? (
        <EditPanel
          title={deadline}
          start={{ days }}
          problem={(draft) => check(draft.days, 1, 90)}
          onSave={(draft) => write({ lead_action_days: draft.days.trim() })}
          onClose={() => setOpen(false)}
        >
          {(draft, set) => (
            <FormField label={deadline} htmlFor="st-action-days" hint={t("st_lead_deadline_hint")}>
              <UnitInput id="st-action-days" min="1" max="90" unit={plural(Number(draft.days), "unit_day")} value={draft.days} onChange={(e) => set({ days: e.target.value })} />
            </FormField>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
