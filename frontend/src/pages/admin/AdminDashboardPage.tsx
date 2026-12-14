import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Lead } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface AdminStats {
  total_leads?: number;
  won_leads?: number;
  active_partners?: number;
  total_value?: number;
  total_commission?: number;
}

export function AdminDashboardPage() {
  const { api } = useAuth();
  const { t, formatCurrency, formatDate } = useI18n();
  const [stats, setStats] = useState<AdminStats>({});
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<AdminStats>("/api/stats").catch(() => ({})),
      api.get<{ leads?: Lead[] }>("/api/leads").catch(() => ({ leads: [] })),
    ]).then(([st, ld]) => {
      if (!active) return;
      setStats(st);
      setLeads(Array.isArray(ld.leads) ? ld.leads.slice(0, 10) : []);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [api]);

  const cols: Column<Lead>[] = [
    { key: "id", header: "ID", render: (r) => <code>{r.id}</code> },
    { key: "company", header: t("form_lead_company"), render: (r) => r.company },
    { key: "partner", header: t("tab_partner"), render: (r) => r.partner_name || "—" },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value) },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone="brand">{r.status}</StatusBadge> },
    { key: "date", header: t("col_date"), render: (r) => formatDate(r.created_at) },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("nav_dashboard")}
      headerActions={
        <Link to="/admin/leads">
          <Button size="sm">{t("nav_leads")}</Button>
        </Link>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 16, marginBottom: 20 }}>
        <Card title={t("nav_leads")}>
          <div className="kpi-value">{stats.total_leads ?? leads.length}</div>
        </Card>
        <Card title={t("cm_won")}>
          <div className="kpi-value">{stats.won_leads ?? 0}</div>
        </Card>
        <Card title={t("nav_partners")}>
          <div className="kpi-value">{stats.active_partners ?? 0}</div>
        </Card>
        <Card title={t("kpi_channel_revenue")}>
          <div className="kpi-value">{formatCurrency(stats.total_value ?? 0)}</div>
        </Card>
      </div>

      <Card title={t("nav_leads")}>
        <DataTable rows={leads} columns={cols} rowKey={(r) => r.id} loading={loading} emptyText={t("pt_no_leads")} />
      </Card>
    </AppShell>
  );
}
