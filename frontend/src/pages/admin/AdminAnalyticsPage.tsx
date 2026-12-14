import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Card } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface StatsResponse {
  total_leads?: number;
  won_leads?: number;
  lost_leads?: number;
  closed_leads?: number;
  decided_leads?: number;
  accepted_leads?: number;
  total_value?: number;
  won_value?: number;
  active_partners?: number;
  total_partners?: number;
  partners_with_leads?: number;
  by_status?: Record<string, number>;
  by_stage?: { key: string; name?: string; count: number; value?: number }[];
  top_partners?: { id?: number; name: string; leads?: number; won?: number; value?: number }[];
}

export function AdminAnalyticsPage() {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();

  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.get<StatsResponse>("/api/stats");
      setStats(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("dash_load_error"));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const activePartners = stats?.active_partners ?? 0;
  const partnersWithLeads = stats?.partners_with_leads ?? 0;
  const activationPct = activePartners > 0 ? Math.round((partnersWithLeads / activePartners) * 100) : null;

  const decided = stats?.decided_leads ?? 0;
  const accepted = stats?.accepted_leads ?? 0;
  const approvalPct = decided > 0 ? Math.round((accepted / decided) * 100) : null;

  const won = stats?.won_leads ?? 0;
  const closed = stats?.closed_leads ?? won + (stats?.lost_leads ?? 0);
  const winRatePct = closed > 0 ? Math.round((won / closed) * 100) : null;

  const wonValue = stats?.won_value ?? stats?.total_value ?? 0;
  const avgDeal = won > 0 ? wonValue / won : null;
  const revPerPartner = partnersWithLeads > 0 && won > 0 ? wonValue / partnersWithLeads : null;

  const stageBars: { label: string; count: number }[] = Array.isArray(stats?.by_stage) && stats.by_stage.length > 0
    ? stats.by_stage.map((s) => ({ label: s.name || s.key, count: Number(s.count || 0) }))
    : Object.entries(stats?.by_status || {}).map(([key, count]) => ({ label: key, count: Number(count || 0) }));
  const maxStage = Math.max(1, ...stageBars.map((b) => b.count));

  const topPartners = Array.isArray(stats?.top_partners) ? stats.top_partners : [];
  const maxPartnerVal = Math.max(1, ...topPartners.map((p) => Number(p.value ?? p.leads ?? 0)));

  return (
    <AppShell area="admin" heading={t("nav_analytics")}>
      {loading ? (
        <p className="text-muted">{t("loading")}</p>
      ) : error ? (
        <div className="error-box" role="alert">
          {error}
        </div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">{t("an_activation")}</div>
              <div className="kpi-value">{activationPct == null ? "—" : `${activationPct}%`}</div>
              <div className="kpi-sub text-xs text-muted">
                {activationPct == null ? t("an_activation_empty") : t("an_activation_note")}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t("an_approval")}</div>
              <div className="kpi-value">{approvalPct == null ? "—" : `${approvalPct}%`}</div>
              <div className="kpi-sub text-xs text-muted">
                {approvalPct == null ? t("an_approval_empty") : t("an_approval_note", { decided })}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t("an_win_rate")}</div>
              <div className="kpi-value">{winRatePct == null ? "—" : `${winRatePct}%`}</div>
              <div className="kpi-sub text-xs text-muted">
                {winRatePct == null ? t("an_win_rate_empty") : t("an_win_rate_note", { won, closed })}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t("an_avg_deal")}</div>
              <div className="kpi-value">{avgDeal == null ? "—" : formatCurrency(avgDeal)}</div>
              <div className="kpi-sub text-xs text-muted">{t("an_avg_deal_note")}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t("an_rev_per_partner")}</div>
              <div className="kpi-value">{revPerPartner == null ? "—" : formatCurrency(revPerPartner)}</div>
              <div className="kpi-sub text-xs text-muted">
                {revPerPartner == null ? t("an_rev_per_partner_empty") : t("an_rev_per_partner_note")}
              </div>
            </div>
          </div>

          <div className="analytics-grid">
            <Card title={t("dash_lead_activity")}>
              {stageBars.length === 0 ? (
                <p className="text-muted">{t("dash_chart_empty")}</p>
              ) : (
                <svg
                  className="analytics-chart"
                  viewBox={`0 0 420 ${stageBars.length * 36 + 12}`}
                  role="img"
                  aria-label={t("dash_lead_activity")}
                  style={{ width: "100%", height: "auto" }}
                >
                  {stageBars.map((bar, idx) => {
                    const y = idx * 36 + 8;
                    const barW = Math.max(4, Math.round((bar.count / maxStage) * 220));
                    return (
                      <g key={bar.label} transform={`translate(0, ${y})`}>
                        <text x="0" y="16" fill="currentColor" fontSize="12">
                          {bar.label.slice(0, 22)}
                        </text>
                        <rect
                          x="145"
                          y="4"
                          width={barW}
                          height="16"
                          rx="4"
                          fill="var(--brand-500, #2563eb)"
                        />
                        <text x={152 + barW} y="16" fill="currentColor" fontSize="12">
                          {bar.count}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </Card>

            <Card title={t("dash_top_partners")}>
              {topPartners.length === 0 ? (
                <p className="text-muted">{t("dash_chart_empty")}</p>
              ) : (
                <svg
                  className="analytics-chart"
                  viewBox={`0 0 420 ${topPartners.length * 36 + 12}`}
                  role="img"
                  aria-label={t("dash_top_partners")}
                  style={{ width: "100%", height: "auto" }}
                >
                  {topPartners.map((partner, idx) => {
                    const y = idx * 36 + 8;
                    const metric = Number(partner.value ?? partner.leads ?? 0);
                    const barW = Math.max(4, Math.round((metric / maxPartnerVal) * 200));
                    return (
                      <g key={partner.id ?? partner.name} transform={`translate(0, ${y})`}>
                        <text x="0" y="16" fill="currentColor" fontSize="12">
                          {partner.name.slice(0, 22)}
                        </text>
                        <rect
                          x="145"
                          y="4"
                          width={barW}
                          height="16"
                          rx="4"
                          fill="var(--success-500, #16a34a)"
                        />
                        <text x={152 + barW} y="16" fill="currentColor" fontSize="12">
                          {partner.value != null ? formatCurrency(partner.value) : metric}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </Card>
          </div>
        </>
      )}
    </AppShell>
  );
}
