import { Banknote, ChartColumn, CircleCheck, Download, Handshake } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { ExportLink } from "../../components/ExportLink";
import { BarList } from "../../components/charts/BarList";
import { DonutChart } from "../../components/charts/DonutChart";
import { LeadsByMonth, type Month } from "../../components/charts/LeadsByMonth";
import { Button, Card, Help } from "../../components/FormControls";
import { KpiCard } from "../../components/KpiCard";
import { TierBadge } from "../../components/TierBadge";
import { useI18n } from "../../i18n";
import { useLeadLabels } from "../../leads/labels";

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

/** A sales stage, or a submission state before the funnel: those carry a colour role instead of a colour. */
interface Bucket {
  key: string;
  name: string;
  name_en?: string;
  color?: string;
  color_role?: string;
  kind?: string;
  is_terminal?: number;
  count: number;
}

interface RankedPartner {
  id: number;
  name: string;
  company: string | null;
  tier_name: string | null;
  tier_name_en: string | null;
  tier_color: string | null;
  tier_rate: number | null;
  total: number;
  accepted: number;
  revenue: number;
  commission: number;
}

interface StatsResponse {
  total_leads: number;
  accepted_leads: number;
  total_commissions: number;
  total_partners: number;
  monthly: Month[];
  /** Kept from roles that may not see the channel's money. */
  channel?: ChannelMetrics;
  pipeline_dist: Bucket[];
  partner_ranking: RankedPartner[];
}

const ROLE_COLORS: Record<string, string> = {
  warning: "var(--warning-500)",
  info: "var(--info-500)",
  error: "var(--error-500)",
};

const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export function AdminAnalyticsPage() {
  const { api } = useAuth();
  const { t, pluralize, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();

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
  const metrics: { label: string; value: string | null; note: string; empty: string; help?: string }[] = channel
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
          note: t("an_avg_deal_note"),
          empty: t("an_avg_deal_empty"),
        },
        {
          label: t("an_rev_per_partner"),
          value: money(channel.revenue_per_active_partner),
          note: t("an_rev_per_partner_note"),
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
          note: t("an_time_to_first_note"),
          help: t("an_time_to_first_help"),
          empty: t(channel.partners_activated ? "an_time_to_first_older" : "an_time_to_first_empty"),
        },
        {
          label: t("an_open_pipeline"),
          value: money(channel.open_pipeline_value),
          note: t("an_pipeline_note", { deals: pluralize(channel.open_pipeline_deals, "unit_deal") }),
          empty: t("an_pipeline_empty"),
        },
      ]
    : [];

  const slices = (stats?.pipeline_dist ?? []).map((bucket) => ({
    key: bucket.key,
    label: bucket.color_role
      ? labels.registration(bucket.key)
      : labels.stage({ ...bucket, kind: bucket.kind ?? "", is_terminal: Boolean(bucket.is_terminal) }),
    value: bucket.count,
    color: bucket.color ?? ROLE_COLORS[bucket.color_role ?? ""] ?? "var(--text-tertiary)",
  }));
  const ranking = stats?.partner_ranking ?? [];
  const mostLeads = [...ranking]
    .sort((a, b) => b.total - a.total)
    .slice(0, 5)
    .map((partner) => ({ label: partner.company || partner.name, value: partner.total }));

  return (
    <AppShell
      area="admin"
      heading={t("nav_analytics")}
      headerActions={
        <ExportLink of="leads">
          <Download size={14} aria-hidden="true" />
          {t("export_csv")}
        </ExportLink>
      }
    >
      {loading ? (
        <p className="text-muted">{t("loading")}</p>
      ) : !stats ? (
        <Card>
          <div className="stack-sm" role="alert">
            <p>{error}</p>
            <div>
              <Button size="sm" onClick={() => void load()}>
                {t("retry")}
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <div className="stack-md">
          <div className="kpi-grid" id="analytics-kpis">
            <KpiCard label={t("an_leads_total")} value={stats.total_leads} icon={ChartColumn} tone="purple" note={t("an_all_time")} />
            <KpiCard label={t("an_conversion")} value={`${share(stats.accepted_leads, stats.total_leads)}%`} icon={CircleCheck}
              tone="green" note={t("an_accepted_count", { count: stats.accepted_leads })} />
            <KpiCard label={t("an_commissions_total")} value={formatCurrency(stats.total_commissions)} icon={Banknote}
              tone="orange" money note={t("an_accrued_commissions")} />
            <KpiCard label={t("an_active_partners")} value={stats.total_partners} icon={Handshake} tone="blue" note={t("an_in_system")} />
          </div>

          <Card title={t("zdrowie_kanalu_partnerskiego")}>
            {metrics.length === 0 ? <p className="channel-metric-note">{t("an_metrics_forbidden")}</p> : null}
            <div className="channel-metrics" id="channel-metrics">
              {metrics.map((metric) => (
                <div key={metric.label}>
                  <div className={`channel-metric-value${metric.value == null ? " is-empty" : ""}`}>{metric.value ?? "—"}</div>
                  <div className="form-label-row">
                    <span className="channel-metric-name">{metric.label}</span>
                    {metric.help ? <Help about={metric.label}>{metric.help}</Help> : null}
                  </div>
                  <div className="channel-metric-note">{metric.value == null ? metric.empty : metric.note}</div>
                </div>
              ))}
            </div>
          </Card>

          <div className="analytics-grid">
            <Card title={t("leady_w_czasie")} actions={<span className="text-xs text-tertiary">{t("ostatnie_6_miesiecy")}</span>}>
              <LeadsByMonth months={stats.monthly} emptyText={t("brak_danych_o_leadach_w_wybranym_okresie")} height={220} />
            </Card>
            <Card title={t("rozklad_leadow")}>
              {slices.some((slice) => slice.value > 0) ? (
                <DonutChart slices={slices} unit={t("chart_donut_unit")} legendId="an-donut-legend"
                  label={t("rozklad_leadow_zgloszenia_etapy_lejka_wygrane_i_")} />
              ) : (
                <p className="form-hint">{t("brak_danych_o_statusach_leadow")}</p>
              )}
            </Card>
          </div>

          <Card title={t("top_5_partnerow")} actions={<span className="text-xs text-tertiary">{t("liczba_zgloszonych_leadow")}</span>}>
            {mostLeads.length === 0 ? (
              <p className="form-hint">{t("brak_danych_do_rankingu_partnerow")}</p>
            ) : (
              <BarList bars={mostLeads} label={t("porownanie_liczby_leadow_pieciu_najaktywniejszyc")} />
            )}
          </Card>

          <Card title={t("ranking_partnerow")} actions={<span className="text-xs text-tertiary">{t("wedlug_sprzedazy_z_wygranych_transakcji")}</span>}>
            <Ranking partners={ranking} />
          </Card>
        </div>
      )}
    </AppShell>
  );
}

/** Ordered by what the partner's won deals sold for; the commission stands beside it. */
function Ranking({ partners }: { partners: RankedPartner[] }) {
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const navigate = useNavigate();
  if (partners.length === 0) return <p className="form-hint">{t("brak_danych_do_rankingu_partnerow")}</p>;
  return (
    <div className="table-scroll table-cards">
      <table className="data-table card-table">
        <thead>
          <tr>
            <th>#</th>
            <th className="cell-client">{t("tab_partner")}</th>
            <th>{t("poziom_partnera")}</th>
            <th>{t("leady_ogolem")}</th>
            <th>{t("an_accepted")}</th>
            <th>{t("an_conversion")}</th>
            <th>{t("sprzedaz")}</th>
            <th>{t("earn_commission")}</th>
          </tr>
        </thead>
        <tbody id="an-partners-tbody">
          {partners.map((partner, index) => {
            const company = partner.company || partner.name;
            const tier = labels.own(partner.tier_name, partner.tier_name_en ?? undefined);
            const rate = share(partner.accepted, partner.total);
            return (
              <tr
                key={partner.id}
                className="table-row-clickable"
                title={t("open_partner", { company })}
                onClick={() => navigate(`/admin/partners?partner=${partner.id}`)}
              >
                <td className="cell-rank text-tertiary">{index + 1}</td>
                <td className="cell-client cell-primary">{company}</td>
                <td data-label={t("poziom_partnera")}>
                  <TierBadge
                    color={tier ? partner.tier_color : null}
                    title={partner.tier_rate == null ? undefined : t("an_tier_rate", { rate: partner.tier_rate })}
                  >
                    {tier || t("an_no_tier")}
                  </TierBadge>
                </td>
                <td data-label={t("leady_ogolem")}>{partner.total}</td>
                <td data-label={t("an_accepted")}>{partner.accepted}</td>
                <td data-label={t("an_conversion")}>
                  <div className="rate-cell">
                    <span className="bar-list-track">
                      <span className="bar-list-bar" style={{ width: `${rate}%` }} />
                    </span>
                    {rate}%
                  </div>
                </td>
                <td data-label={t("sprzedaz")} className="cell-primary nowrap">{formatCurrency(partner.revenue)}</td>
                <td data-label={t("earn_commission")} className="nowrap">{formatCurrency(partner.commission)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
