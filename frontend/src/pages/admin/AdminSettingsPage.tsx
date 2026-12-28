import { useEffect, useState, type ReactNode } from "react";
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
import { LeadFormSettings, LeadQuestions, RegistrationQuestions } from "./settings/FieldsSettings";
import { CompanySettings, DecisionSettings, LinksSettings, SecuritySettings } from "./settings/GeneralSettings";
import { ProductsSettings } from "./settings/ProductsSettings";
import { QueueSettings } from "./settings/QueueSettings";
import { ErrorBox, errorText, type SettingsProps, type StoredSettings } from "./settings/shared";
import { StagesSettings } from "./settings/StagesSettings";
import { TiersSettings } from "./settings/TiersSettings";

interface Topic {
  /** The part of the address after "#". */
  id: string;
  /** Addresses of the other cards on the same screen. */
  parts?: string[];
  adminOnly?: boolean;
  content: (stored: SettingsProps) => ReactNode;
}

/** Named by st_nav_<id>, with st_nav_<id>_about under it. */
const TOPICS: Topic[] = [
  {
    id: "company",
    parts: ["links", "security"],
    content: (stored) => (
      <>
        <CompanySettings {...stored} />
        <LinksSettings {...stored} />
        <SecuritySettings {...stored} />
      </>
    ),
  },
  {
    id: "tiers",
    parts: ["bonuses"],
    content: () => (
      <>
        <TiersSettings />
        <BonusSettings />
      </>
    ),
  },
  { id: "products", content: () => <ProductsSettings /> },
  {
    id: "fields",
    parts: ["questions", "registration"],
    content: (stored) => (
      <>
        <LeadFormSettings {...stored} />
        <LeadQuestions />
        <RegistrationQuestions />
      </>
    ),
  },
  {
    id: "stages",
    parts: ["decision", "duplicates"],
    content: (stored) => (
      <>
        <StagesSettings />
        <DecisionSettings {...stored} />
        <QueueSettings {...stored} />
      </>
    ),
  },
  { id: "integrations", adminOnly: true, content: () => <Connections /> },
];

export function AdminSettingsPage() {
  const { t } = useI18n();
  const { hash } = useLocation();
  // The menu opens the plugins at this address; they are a page of their own.
  if (hash === "#plugins") {
    return (
      <AppShell area="admin" heading={t("st_blocks")}>
        <BlocksSettings />
      </AppShell>
    );
  }
  return <SettingsTopics part={hash.slice(1)} />;
}

function SettingsTopics({ part }: { part: string }) {
  const { user, api } = useAuth();
  const { t } = useI18n();
  const [settings, setSettings] = useState<StoredSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const topics = TOPICS.filter((one) => !one.adminOnly || isAdminRole(user?.role));
  const topic = topics.find((one) => one.id === part || one.parts?.includes(part)) ?? topics[0]!;

  useEffect(() => {
    api
      .get<{ settings: StoredSettings }>("/api/settings")
      .then((data) => setSettings(data.settings))
      .catch((err: unknown) => setLoadError(errorText(err, t("st_load_failed"))));
    // Read once: a change of language needs no new answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (topic.id !== part) document.getElementById(part)?.scrollIntoView?.({ block: "start" });
    else window.scrollTo(0, 0);
  }, [topic.id, part]);

  return (
    <AppShell area="admin" heading={t("nav_settings")}>
      <div className="set-layout">
        <nav className="card set-nav" aria-label={t("st_topics")}>
          {topics.map((one) => (
            <Link key={one.id} to={{ hash: `#${one.id}` }} aria-current={one === topic ? "page" : undefined}>
              <strong>{t(`st_nav_${one.id}`)}</strong>
              <span>{t(`st_nav_${one.id}_about`)}</span>
            </Link>
          ))}
        </nav>
        <div className="set-topic">
          <ErrorBox>{loadError}</ErrorBox>
          {topic.content({ settings, onSaved: setSettings })}
        </div>
      </div>
    </AppShell>
  );
}

function Connections() {
  const { api } = useAuth();
  const [settings, setSettings] = useState<IntegrationSettings | null>(null);
  useEffect(() => {
    api
      .get<IntegrationSettings>("/api/integrations/settings")
      .then((answer) => setSettings(answer.mcp_url ? answer : null))
      .catch(() => undefined);
  }, [api]);
  return (
    <div id="tab-integrations" className="card row-panels">
      {settings ? (
        <IntegrationsTab settings={settings} onSettings={setSettings}>
          <AdminLeadInboxPanel />
        </IntegrationsTab>
      ) : (
        <AdminLeadInboxPanel />
      )}
      <AdminWebhooksPanel />
    </div>
  );
}
