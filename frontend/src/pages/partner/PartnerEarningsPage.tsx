import { useCallback, useEffect, useState } from "react";
import { whole } from "../../company";
import type { Lead, LeadStage, Payout } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, StatusBadge } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { usePeriod } from "../../i18n/period";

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
  const { t, formatCurrency, formatDate, formatNumber } = useI18n();
  const period = usePeriod();
  const [earnings, setEarnings] = useState<EarningsPayload | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [tierRate, setTierRate] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const [bonusRes, leadsRes, earnRes, stagesRes] = await Promise.all([
        api.get<{ partner?: { total_percent?: number } }>(`/api/partner-bonuses/${user.id}`).catch(() => ({})),
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<EarningsPayload>("/api/my-earnings").catch(() => null),
        api.get<{ stages?: LeadStage[] }>("/api/lead-stages").catch(() => null),
      ]);
      const partnerInfo = (bonusRes as { partner?: { total_percent?: number } }).partner;
      setTierRate(partnerInfo?.total_percent ?? null);
      setLeads(Array.isArray(leadsRes.leads) ? leadsRes.leads : []);
      setEarnings(earnRes);
      setStages(stagesRes?.stages ?? []);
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
  const stateOf = (lead: Lead) => payoutState(lead, stages.find((stage) => stage.key === lead.status)?.kind === "lose");
  const payouts = earnings?.payouts ?? [];

  const payoutCols: Column<Payout>[] = [
    { key: "period", className: "cell-client", header: t("earn_col_period"), render: (r) => period(r.period_key) },
    { key: "amount", header: t("aff_col_amount"), render: (r) => (
      <>
        <div>{formatCurrency(r.amount)}</div>
        {r.bonus_amount ? (
          <div className="text-xs text-tertiary">{t("earn_including_bonuses", { amount: formatCurrency(r.bonus_amount) })}</div>
        ) : null}
      </>
    ) },
    { key: "leads", header: t("nav_leads"), render: (r) => String(r.lead_count) },
    { key: "paid", header: t("col_date"), render: (r) => formatDate(r.paid_at) },
  ];

  const leadCols: Column<Lead>[] = [
    {
      key: "company",
      className: "cell-client",
      header: t("klient_firma"),
      render: (r) => (
        <>
          <div className="cell-primary">{whole(r.company || r.client_name)}</div>
          <div className="text-xs text-tertiary">{r.client_name}</div>
        </>
      ),
    },
    { key: "value", header: t("wartosc"), render: (r) => formatCurrency(r.value) },
    {
      key: "commission",
      header: t("earn_commission"),
      render: (r) =>
        r.commission == null && ["lost", "rejected"].includes(stateOf(r))
          ? "—"
          : formatCurrency(r.commission ?? r.commission_projected ?? 0),
    },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone={PAYOUT_TONES[stateOf(r)]}>{t(`earn_state_${stateOf(r)}`)}</StatusBadge> },
  ];

  return (
    <AppShell
      area="partner"
      heading={t("nav_earnings")}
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
                  <div className="kpi-value">{formatNumber(tierRate, { maximumFractionDigits: 2 })}%</div>
                </Card>
              ) : null}
            </div>

            <Card title={t("nav_commissions")}>
              <DataTable cards rows={leads} columns={leadCols} rowKey={(r) => r.id} emptyText={t("pt_no_leads")} />
            </Card>

            <Card title={t("earn_payouts_title")}>
              <DataTable cards rows={payouts} columns={payoutCols} rowKey={(r) => `${r.period_key}-${r.paid_at}`} emptyText={t("earn_payouts_empty")} />
            </Card>
          </div>
        )}
      </div>
    </AppShell>
  );
}

const PAYOUT_TONES = {
  paid: "success", due: "info", awaiting: "warning", pipeline: "neutral", lost: "neutral", rejected: "danger",
} as const;

/** Where the money for this lead is: paid out, due, waiting for the win to be confirmed, still ahead, or gone. */
function payoutState(lead: Lead, lost: boolean): keyof typeof PAYOUT_TONES {
  if (lead.commission_paid_at) return "paid";
  if (lead.registration_status === "rejected") return "rejected";
  if (lead.won_at && !lead.win_confirmed_at) return "awaiting";
  if (lost) return "lost";
  return lead.commission == null ? "pipeline" : "due";
}
