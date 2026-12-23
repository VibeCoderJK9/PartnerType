import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Lead } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface EarningsResponse {
  totals: { due: number; awaiting: number };
}

export function PartnerDashboardPage() {
  const { api } = useAuth();
  const { t, formatCurrency, formatDate } = useI18n();
  const [totals, setTotals] = useState<EarningsResponse["totals"] | null>(null);
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<EarningsResponse>("/api/my-earnings").catch(() => null),
      api.get<{ leads?: Lead[] }>("/api/leads").catch(() => null),
    ]).then(([earnings, ld]) => {
      if (!active) return;
      setTotals(earnings?.totals ?? null);
      setLeads(Array.isArray(ld?.leads) ? ld.leads : null);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [api]);

  const needsInfo = leads?.filter((lead) => lead.registration_status === "needs_info").length;
  const decided = leads?.filter((lead) =>
    lead.registration_status === "accepted" || lead.registration_status === "rejected").length;

  const cols: Column<Lead>[] = [
    { key: "company", header: t("form_lead_company"), render: (r) => r.company },
    { key: "client", header: t("form_lead_client_name"), render: (r) => r.client_name },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value) },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone="brand">{r.status}</StatusBadge> },
    { key: "created", header: t("col_date"), render: (r) => formatDate(r.created_at) },
  ];

  return (
    <AppShell
      area="partner"
      heading={t("nav_dashboard")}
      headerActions={
        <Link to="/partner/new-lead">
          <Button size="sm">{t("nav_new_lead")}</Button>
        </Link>
      }
    >
      <div className="kpi-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 16, marginBottom: 20 }}>
        <Card title={t("leady_wymagajace_uzupelnienia")}>
          <div className="kpi-value">{needsInfo ?? "—"}</div>
        </Card>
        <Card title={t("pt_new_decisions")}>
          <div className="kpi-value">{decided ?? "—"}</div>
        </Card>
        <Card title={t("earn_kpi_due")}>
          <div className="kpi-value">{totals ? formatCurrency(totals.due) : "—"}</div>
        </Card>
        <Card title={t("earn_kpi_awaiting")}>
          <div className="kpi-value">{totals ? formatCurrency(totals.awaiting) : "—"}</div>
        </Card>
      </div>

      <Card title={t("nav_my_leads")}>
        <DataTable rows={(leads ?? []).slice(0, 8)} columns={cols} rowKey={(r) => r.id} loading={loading} emptyText={t("pt_no_leads")} />
      </Card>
    </AppShell>
  );
}
