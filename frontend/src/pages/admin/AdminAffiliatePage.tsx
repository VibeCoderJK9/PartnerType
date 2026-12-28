import { useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Tabs } from "../../components/Tabs";
import { useI18n } from "../../i18n";
import { CodesPanel } from "./affiliate/CodesPanel";
import { LinksPanel } from "./affiliate/LinksPanel";
import type { PartnerOption } from "./affiliate/PartnerSelect";
import { SalesPanel } from "./affiliate/SalesPanel";
import { SettingsPanel } from "./affiliate/SettingsPanel";

export function AdminAffiliatePage() {
  const { user, api } = useAuth();
  const { t } = useI18n();
  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [saves, setSaves] = useState(0);
  const isAdmin = user?.role === "admin";

  useEffect(() => {
    api
      .get<{ partners?: PartnerOption[] }>("/api/partners")
      .then((answer) => setPartners(answer.partners ?? []))
      .catch(() => setPartners([]));
  }, [api]);

  return (
    <AppShell area="admin" heading={t("nav_affiliate")}>
      <Tabs
        tabs={[
          { id: "orders", label: t("aff_tab_orders"), content: <SalesPanel partners={partners} isAdmin={isAdmin} reads={saves} /> },
          {
            id: "links",
            label: t("aff_tab_links"),
            content: (
              <div className="stack-md">
                <LinksPanel partners={partners} isAdmin={isAdmin} />
                <CodesPanel partners={partners} isAdmin={isAdmin} />
              </div>
            ),
          },
          ...(isAdmin
            ? [{ id: "settings", label: t("aff_settings_title"), content: <SettingsPanel onSaved={() => setSaves((n) => n + 1)} /> }]
            : []),
        ]}
      />
    </AppShell>
  );
}
