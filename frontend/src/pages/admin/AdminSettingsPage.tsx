import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import type { IntegrationSettings } from "../../api/types";
import { isAdminRole, useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { useI18n } from "../../i18n";
import { AdminLeadInboxPanel } from "./AdminLeadInboxPanel";
import { AdminWebhooksPanel } from "./AdminWebhooksPanel";
import { IntegrationsTab } from "./integrations/IntegrationsTab";
import { BlocksSettings } from "./settings/BlocksSettings";
import { BonusSettings } from "./settings/BonusSettings";
import { LeadFormSettings, RegistrationFields } from "./settings/FieldsSettings";
import { CompanySettings, DecisionSettings, LinksSettings, SecuritySettings } from "./settings/GeneralSettings";
import { ProductsSettings } from "./settings/ProductsSettings";
import { QueueSettings } from "./settings/QueueSettings";
import { SettingsList } from "./settings/SettingsList";
import { ErrorBox, errorText, type StoredSettings } from "./settings/shared";
import { StagesSettings } from "./settings/StagesSettings";
import { TiersSettings } from "./settings/TiersSettings";

/** The address of every topic; the menu opens Plugins this way. */
const TOPICS: Record<string, string> = {
  "#company": "tab-company",
  "#links": "tab-links",
  "#security": "tab-security",
  "#plugins": "tab-blocks",
  "#tiers": "tab-tiers",
  "#bonuses": "tab-bonuses",
  "#products": "tab-products",
  "#registration": "tab-registration",
  "#stages": "tab-stages",
  "#fields": "tab-fields",
  "#decision": "tab-decision",
  "#duplicates": "tab-duplicates",
  "#integrations": "tab-integrations",
};

export function AdminSettingsPage() {
  const { user, api } = useAuth();
  const admin = isAdminRole(user?.role);
  const { t } = useI18n();
  const { hash } = useLocation();
  const topic = hash === "#integrations" && !admin ? undefined : TOPICS[hash];
  const [settings, setSettings] = useState<StoredSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [englishShown, setEnglishShown] = useState(false);
  const [integrations, setIntegrations] = useState<IntegrationSettings | null>(null);

  // A topic stays in the page once opened, so what is typed there survives a look at another one.
  const [opened, setOpened] = useState<string[]>([]);
  if (topic && !opened.includes(topic)) setOpened([...opened, topic]);

  useEffect(() => {
    api
      .get<{ settings: StoredSettings }>("/api/settings")
      .then((data) => setSettings(data.settings))
      .catch((err: unknown) => setLoadError(errorText(err, t("st_save_failed"))));
    if (!admin) return;
    api
      .get<IntegrationSettings>("/api/integrations/settings")
      .then((answer) => setIntegrations(answer.mcp_url ? answer : null))
      .catch(() => undefined);
    // Read once: switching the language must not discard what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, admin]);

  // The keyboard follows: into the topic when it opens, back to its row afterwards.
  const shown = useRef(topic);
  useEffect(() => {
    if (shown.current === topic) return;
    const target = topic ? document.getElementById(topic) : document.querySelector<HTMLElement>(`[data-tab="${shown.current}"]`);
    shown.current = topic;
    if (topic) window.scrollTo(0, 0);
    target?.focus({ preventScroll: Boolean(topic) });
  }, [topic]);

  const stored = { settings, onSaved: setSettings };
  const english = { shown: englishShown, setShown: setEnglishShown };
  const content: Record<string, () => ReactNode> = {
    "tab-company": () => <CompanySettings {...stored} />,
    "tab-links": () => <LinksSettings {...stored} />,
    "tab-security": () => <SecuritySettings {...stored} />,
    "tab-blocks": () => <BlocksSettings />,
    "tab-tiers": () => <TiersSettings english={english} />,
    "tab-bonuses": () => <BonusSettings english={english} />,
    "tab-products": () => <ProductsSettings />,
    "tab-registration": () => <RegistrationFields english={english} />,
    "tab-stages": () => <StagesSettings english={english} />,
    "tab-fields": () => <LeadFormSettings {...stored} english={english} />,
    "tab-decision": () => <DecisionSettings {...stored} />,
    "tab-duplicates": () => <QueueSettings {...stored} />,
    "tab-integrations": () => (
      <div className="card row-panels">
        {integrations ? (
          <IntegrationsTab settings={integrations} onSettings={setIntegrations}>
            <AdminLeadInboxPanel />
          </IntegrationsTab>
        ) : (
          <AdminLeadInboxPanel />
        )}
        <AdminWebhooksPanel />
      </div>
    ),
  };

  return (
    <AppShell area="admin" heading={t("st_system_settings")}>
      <ErrorBox>{loadError}</ErrorBox>
      {topic ? (
        <Link id="settings-back" className="back-link" to={{ hash: "" }}>
          <ChevronLeft size={16} aria-hidden="true" />
          {t("st_settings")}
        </Link>
      ) : (
        <SettingsList settings={settings} assistants={Boolean(integrations?.enabled)} />
      )}
      {opened.map((id) => (
        <section key={id} id={id} tabIndex={-1} className={`settings-topic${id === topic ? " active" : ""}`} hidden={id !== topic}>
          {content[id]?.()}
        </section>
      ))}
    </AppShell>
  );
}
