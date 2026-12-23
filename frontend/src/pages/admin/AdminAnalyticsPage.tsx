import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Card } from "../../components/FormControls";
import { useI18n } from "../../i18n";

interface ChannelMetrics {
  partners_signed: number;
  partners_activated: number;
  activation_rate: number | null;
  registrations_decided: number;
  approval_rate: number | null;
  deals_closed: number;
  deals_won: number;
  win_rate: number | null;
  won_value: number;
  avg_deal_value: number | null;
  revenue_per_active_partner: number | null;
  commission_recorded: number;
  channel_cost_rate: number | null;
  median_days_to_first_lead: number | null;
  open_pipeline_deals: number;
  open_pipeline_value: number;
}

interface StatsResponse {
  channel: ChannelMetrics;
  pipeline_dist: { key: string; name: string; name_en?: string; count: number }[];
  partner_ranking: { id: number; name: string; revenue: number }[];
}

export function AdminAnalyticsPage() {
  const { api } = useAuth();
  const { lang, t, pluralize, formatCurrency, formatNumber } = useI18n();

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

  const percent = (value: number | null) =>
    value == null ? null : `${formatNumber(value, { maximumFractionDigits: 1 })}%`;
  const money = (value: number | null) => (value == null ? null : formatCurrency(value));

  // A null from the API means "cannot be computed yet": a dash and the reason, never a zero.
  const channel = stats?.channel;
  const metrics = channel
    ? [
        {
          label: t("an_activation"),
          value: percent(channel.activation_rate),
          note: t("an_activation_count", { active: channel.partners_activated, signed: channel.partners_signed }),
          empty: t("an_activation_empty"),
        },
        {
          label: t("an_approval"),
          value: percent(channel.approval_rate),
          note: t("an_approval_note", { decided: channel.registrations_decided }),
          empty: t("an_approval_empty"),
        },
        {
          label: t("an_win_rate"),
          value: percent(channel.win_rate),
          note: t("an_win_rate_note", { won: channel.deals_won, closed: channel.deals_closed }),
          empty: t("an_win_rate_empty"),
        },
        {
          label: t("an_avg_deal"),
          value: money(channel.avg_deal_value),
          note: t("an_avg_deal_note") + t("an_avg_deal_note2"),
          empty: t("an_avg_deal_empty"),
        },
        {
          label: t("an_rev_per_partner"),
          value: money(channel.revenue_per_active_partner),
          note: t("an_rev_per_partner_note") + t("an_rev_per_partner_note2"),
          empty: t("an_rev_per_partner_empty"),
        },
        {
          label: t("an_channel_cost"),
          value: percent(channel.channel_cost_rate),
          note: t("an_channel_cost_note", {
            commission: formatCurrency(channel.commission_recorded),
            revenue: formatCurrency(channel.won_value),
          }),
          empty: t("an_channel_cost_empty"),
        },
        {
          label: t("an_time_to_first"),
          value:
            channel.median_days_to_first_lead == null
              ? null
              : pluralize(channel.median_days_to_first_lead, "unit_day"),
          note: t("an_time_to_first_note") + t("an_time_to_first_note2"),
          empty: t("an_time_to_first_empty"),
        },
        {
          label: t("an_open_pipeline"),
          value: money(channel.open_pipeline_value),
          note: t("an_pipeline_note", { deals: pluralize(channel.open_pipeline_deals, "unit_deal") }),
          empty: t("an_pipeline_empty"),
        },
      ]
    : [];

  const stageBars = (stats?.pipeline_dist ?? []).map((stage) => ({
    key: stage.key,
    label: lang === "en" && stage.name_en ? stage.name_en : stage.name,
    count: stage.count,
  }));
  const maxStage = Math.max(1, ...stageBars.map((b) => b.count));

  const topPartners = (stats?.partner_ranking ?? []).slice(0, 5);
  const maxPartnerVal = Math.max(1, ...topPartners.map((p) => p.revenue));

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
            {metrics.map((metric) => (
              <div className="kpi-card" key={metric.label}>
                <div className="kpi-label">{metric.label}</div>
                <div className="kpi-value">{metric.value ?? "—"}</div>
                <div className="kpi-sub text-xs text-muted">{metric.value == null ? metric.empty : metric.note}</div>
              </div>
            ))}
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
                      <g key={bar.key} transform={`translate(0, ${y})`}>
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
                                        const barW = Math.max(4, Math.round((partner.revenue / maxPartnerVal) * 200));
                    return (
                      <g key={partner.id} transform={`translate(0, ${y})`}>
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
                          {formatCurrency(partner.revenue)}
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
