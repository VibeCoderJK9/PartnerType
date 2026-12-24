import { useCallback, useEffect, useState } from "react";
import type { Lead, Payout } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface EarningsTotals {
  paid: number;
  due: number;
  awaiting: number;
}

interface EarningsPayload {
  totals?: EarningsTotals;
  payouts?: Payout[];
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
        api.get<{ partner?: { total_percent?: number } }>(`/api/partner-bonuses/${user.id}`).catch(() => ({})),
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<EarningsPayload>("/api/my-earnings").catch(() => null),
      ]);
      const partnerInfo = (bonusRes as { partner?: { total_percent?: number } }).partner;
      setTierRate(partnerInfo?.total_percent ?? null);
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

  const totals = earnings?.totals;
  const payouts = earnings?.payouts ?? [];

  const payoutCols: Column<Payout>[] = [
    { key: "period", header: t("earn_col_period"), render: (r) => r.period_key },
    { key: "amount", header: t("aff_col_amount"), render: (r) => formatCurrency(r.amount) },
    { key: "leads", header: t("nav_leads"), render: (r) => String(r.lead_count) },
    { key: "paid", header: t("col_date"), render: (r) => formatDate(r.paid_at) },
  ];

  const leadCols: Column<Lead>[] = [
    {
      key: "company",
      header: t("klient_firma"),
      render: (r) => (
        <>
          <div className="cell-primary">{r.client_name}</div>
          <div className="text-xs text-tertiary">{r.company}</div>
        </>
      ),
    },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value) },
    {
      key: "commission",
      header: t("nav_commissions"),
      render: (r) => (r.commission == null ? "—" : formatCurrency(r.commission)),
    },
    { key: "status", header: t("status"), render: (r) => <PayoutState lead={r} /> },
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
          <span className="spinner" aria-label={t("loading")} />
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
                <div className="kpi-value">{totals ? formatCurrency(totals.paid) : "—"}</div>
              </Card>
              <Card title={t("earn_kpi_due")}>
                <div className="kpi-value">{totals ? formatCurrency(totals.due) : "—"}</div>
              </Card>
              <Card title={t("earn_kpi_awaiting")}>
                <div className="kpi-value">{totals ? formatCurrency(totals.awaiting) : "—"}</div>
              </Card>
              {tierRate !== null ? (
                <Card title={t("earn_total_rate")}>
                  <div className="kpi-value">{tierRate}%</div>
                </Card>
              ) : null}
            </div>

            <Card title={t("nav_commissions")}>
              <DataTable rows={leads} columns={leadCols} rowKey={(r) => r.id} emptyText={t("pt_no_leads")} />
            </Card>

            <Card title={t("earn_payouts_title")}>
              <DataTable rows={payouts} columns={payoutCols} rowKey={(r) => `${r.period_key}-${r.paid_at}`} emptyText={t("earn_payouts_empty")} />
            </Card>
          </div>
        )}
      </div>
    </AppShell>
  );
}

const PAYOUT_TONES = { paid: "success", due: "info", awaiting: "warning", pipeline: "neutral", rejected: "danger" } as const;

/** Where the money for this lead is: paid out, due, waiting for the win to be confirmed, or still ahead. */
function PayoutState({ lead }: { lead: Lead }) {
  const { t } = useI18n();
  let state: keyof typeof PAYOUT_TONES = "pipeline";
  if (lead.commission_paid_at) state = "paid";
  else if (lead.registration_status === "rejected") state = "rejected";
  else if (lead.won_at && !lead.win_confirmed_at) state = "awaiting";
  else if (lead.commission != null) state = "due";
  return <StatusBadge tone={PAYOUT_TONES[state]}>{t(`earn_state_${state}`)}</StatusBadge>;
}
