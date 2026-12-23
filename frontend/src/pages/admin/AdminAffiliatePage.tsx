import { useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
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
    <AppShell area="admin" heading={t("aff_title")}>
      <p className="page-subheading">{t("aff_page_sub")}</p>
      <div className="stack-md">
        <SalesPanel partners={partners} isAdmin={isAdmin} reads={saves} />
        <CodesPanel partners={partners} isAdmin={isAdmin} />
        <LinksPanel partners={partners} isAdmin={isAdmin} />
        {isAdmin ? <SettingsPanel onSaved={() => setSaves((n) => n + 1)} /> : null}
      </div>
    </AppShell>
  );
}
