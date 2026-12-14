import { useCallback, useEffect, useState } from "react";
import type { Lead, Payout } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface EarningsTotals {
  paid?: number;
  outstanding?: number;
  pending_confirmation?: number;
  total_earned?: number;
}

interface EarningsPayload {
  totals?: EarningsTotals;
  payouts?: Payout[];
  currency?: string;
}

export function PartnerEarningsPage() {
  const { user, api } = useAuth();
  const { t, formatCurrency, formatDate } = useI18n();
  const [earnings, setEarnings] = useState<EarningsPayload | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [tierRate, setTierRate] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const [bonusRes, leadsRes, earnRes] = await Promise.all([
        api.get<{ partner?: { effective_rate?: number; tier_rate?: number } }>(`/api/partner-bonuses/${user.id}`).catch(() => ({})),
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<EarningsPayload>("/api/my-earnings").catch(() => null),
      ]);
      const partnerInfo = (bonusRes as { partner?: { effective_rate?: number; tier_rate?: number } }).partner;
      setTierRate(partnerInfo?.effective_rate ?? partnerInfo?.tier_rate ?? null);
      setLeads(Array.isArray(leadsRes.leads) ? leadsRes.leads : []);
      setEarnings(earnRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("earn_load_failed"));
    } finally {
      setLoading(false);
    }
  }, [api, t, user]);

  useEffect(() => {
    void load();
  }, [load]);

  const currency = earnings?.currency || "PLN";
  const payouts = earnings?.payouts ?? [];
  const wonLeads = leads.filter((l) => (l.commission ?? l.commission_total ?? 0) > 0);

  const payoutCols: Column<Payout>[] = [
    { key: "period", header: t("earn_col_period"), render: (r) => r.period_key },
    { key: "amount", header: t("aff_col_amount"), render: (r) => formatCurrency(r.amount, currency) },
    { key: "leads", header: t("nav_leads"), render: (r) => String(r.lead_count) },
    { key: "paid", header: t("col_date"), render: (r) => formatDate(r.paid_at) },
  ];

  const leadCols: Column<Lead>[] = [
    { key: "company", header: t("form_lead_company"), render: (r) => r.company },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value, currency) },
    {
      key: "commission",
      header: t("nav_commissions"),
      render: (r) => formatCurrency(r.commission ?? r.commission_total ?? 0, currency),
    },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone="success">{r.status}</StatusBadge> },
  ];

  return (
    <AppShell
      area="partner"
      heading={t("earn_heading")}
      headingClassName="page-title"
      headerActions={
        <a className="btn btn-secondary btn-sm" href="/api/export/commissions" download>
          CSV
        </a>
      }
    >
      <div id="earnings-content">
        {loading ? (
          <span className="spinner" aria-label="Loading" />
        ) : error ? (
          <div className="empty-state">
            <p className="text-tertiary">{error}</p>
            <Button id="earnings-retry-btn" variant="secondary" size="sm" onClick={() => void load()}>
              {t("earn_try_again")}
            </Button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 16 }}>
              <Card title={t("earn_kpi_paid")}>
                <div className="kpi-value">{formatCurrency(earnings?.totals?.paid ?? 0, currency)}</div>
              </Card>
              <Card title={t("cm_payable")}>
                <div className="kpi-value">{formatCurrency(earnings?.totals?.outstanding ?? 0, currency)}</div>
              </Card>
              <Card title={t("earn_kpi_awaiting")}>
                <div className="kpi-value">{formatCurrency(earnings?.totals?.pending_confirmation ?? 0, currency)}</div>
              </Card>
              {tierRate !== null ? (
                <Card title={t("earn_total_rate")}>
                  <div className="kpi-value">{tierRate}%</div>
                </Card>
              ) : null}
            </div>

            <Card title={t("nav_commissions")}>
              <DataTable rows={wonLeads} columns={leadCols} rowKey={(r) => r.id} emptyText={t("pt_no_leads")} />
            </Card>

            <Card title={t("earn_payouts_title")}>
              <DataTable rows={payouts} columns={payoutCols} rowKey={(r) => r.id} emptyText={t("earn_payouts_empty")} />
            </Card>
          </div>
        )}
      </div>
    </AppShell>
  );
}
