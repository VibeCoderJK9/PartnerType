import { ArrowRight, Check, Clock, Coins, MessageSquare, MoreHorizontal, Plus, TrendingUp, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Lead, LeadStage } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { LeadsByMonth, type Month } from "../../components/charts/LeadsByMonth";
import { Button, Card, EmptyState } from "../../components/FormControls";
import { KpiCard, type Trend } from "../../components/KpiCard";
import { useI18n } from "../../i18n";
import { RegistrationBadge, stageColor, useLeadLabels } from "../../leads/labels";
import { orderStages } from "../../leads/model";
import { RejectForm, RequestInfoForm } from "./leads/DecisionForms";
import { DecisionButtons } from "./leads/LeadsTable";
import { useLeadWrite, type Decision } from "./leads/useLeadWrite";

interface Stats {
  total_commissions: number;
  overdue_leads: number;
  registration_dist: Record<string, number>;
  trends: { leads: Trend; accepted: Trend; commissions: Trend };
  monthly: Month[];
  channel: { won_value: number };
}

interface TopPartner {
  id: number;
  name: string;
  company: string | null;
  accepted_leads: number;
  total_earnings: number;
}

interface Data {
  stats: Stats;
  partners: TopPartner[];
  stages: LeadStage[];
}

export function AdminDashboardPage() {
  const { api, user } = useAuth();
  const { t, formatCurrency } = useI18n();
  const [data, setData] = useState<Data | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [stats, recent, partners, stages] = await Promise.all([
        api.get<Stats>("/api/stats"),
        api.get<{ leads: Lead[] }>("/api/leads?page=1&per_page=5"),
        api.get<{ partners: TopPartner[] }>("/api/partners"),
        api.get<{ stages: LeadStage[] }>("/api/lead-stages"),
      ]);
      setLeads(recent.leads);
      setData({ stats, partners: partners.partners.slice(0, 3), stages: orderStages(stages.stages) });
    } catch {
      setFailed(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const replace = useCallback(
    (saved: Lead) => setLeads((now) => now.map((lead) => (lead.id === saved.id ? saved : lead))),
    [],
  );
  const stats = data?.stats;
  const count = (value: number | undefined) => (stats ? (value ?? 0) : "—");

  return (
    <AppShell
      area="admin"
      heading={`${t("welcome_admin")}, ${user?.name.split(" ")[0] ?? ""}`}
      headerActions={
        <Link className="btn btn-primary btn-sm" to="/admin/leads">
          {t("dash_manage_leads")}
        </Link>
      }
    >
      <p className="page-subheading">{t("dash_subheading")}</p>
      <div className="kpi-grid" aria-label={t("najwazniejsze_wskazniki")}>
        <KpiCard label={t("kpi_new_leads")} value={count(stats?.registration_dist.pending)} icon={Plus} tone="purple"
          to="/admin/leads?registration_status=pending" trend={stats?.trends.leads} />
        <KpiCard label={t("kpi_overdue")} value={count(stats?.overdue_leads)} icon={Clock} tone="orange"
          to="/admin/leads?overdue=1" />
        <KpiCard label={t("kpi_needs_info")} value={count(stats?.registration_dist.needs_info)} icon={MessageSquare} tone="green"
          to="/admin/leads?registration_status=needs_info" trend={stats?.trends.accepted} />
        <KpiCard label={t("kpi_commissions")} value={stats ? formatCurrency(stats.total_commissions) : "—"} icon={Coins}
          tone="green" money to="/admin/commissions?tab=evidence" trend={stats?.trends.commissions} />
        <KpiCard label={t("kpi_channel_revenue")} value={stats ? formatCurrency(stats.channel.won_value) : "—"}
          icon={TrendingUp} tone="blue" money to="/admin/analytics" />
      </div>

      {failed ? (
        <Card>
          <div role="alert" className="stack-sm">
            <p>{t("dash_load_error")}</p>
            <div>
              <Button id="dashboard-retry" size="sm" onClick={() => void load()}>
                {t("retry")}
              </Button>
            </div>
          </div>
        </Card>
      ) : data ? (
        <div className="content-grid">
          <div className="stack-md">
            <Card title={t("dash_lead_activity")} actions={<span className="text-xs text-tertiary">{t("ostatnie_6_miesiecy")}</span>}>
              <LeadsByMonth months={data.stats.monthly} emptyText={t("dash_chart_empty")} height={170} />
            </Card>
            <RecentLeads leads={leads} onLead={replace} />
          </div>
          <div className="stack-md">
            <Activity leads={leads} stages={data.stages} />
            <TopPartners partners={data.partners} />
          </div>
        </div>
      ) : (
        <span className="spinner" aria-label={t("loading")} />
      )}
    </AppShell>
  );
}

function RecentLeads({ leads, onLead }: { leads: Lead[]; onLead: (lead: Lead) => void }) {
  const { user } = useAuth();
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const navigate = useNavigate();
  const { busy, decide } = useLeadWrite(onLead);
  const [asking, setAsking] = useState<{ id: string; action: Decision } | null>(null);
  const staff = user?.role === "admin" || user?.role === "manager";

  async function run(lead: Lead, action: Decision, message?: string) {
    // Rejecting and asking need words first, so a form opens under the row.
    if ((action === "reject" || action === "request_info") && !message) {
      setAsking((now) => (now?.id === lead.id && now.action === action ? null : { id: lead.id, action }));
      return;
    }
    if (await decide(lead, action, message)) setAsking(null);
  }

  return (
    <Card
      title={t("dash_recent_leads")}
      actions={
        <Link className="btn btn-ghost btn-sm" to="/admin/leads">
          {t("see_all")}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      }
    >
      {leads.length === 0 ? (
        <EmptyState title={t("dash_empty_title")} description={t("dash_empty_body")} />
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("col_client")}</th>
                <th>{t("col_partner")}</th>
                <th>{t("col_value")}</th>
                <th>{t("col_status")}</th>
                <th>{t("col_date")}</th>
                {staff ? <th /> : null}
              </tr>
            </thead>
            <tbody id="recent-leads-tbody">
              {leads.map((lead) => (
                <Fragment key={lead.id}>
                  <tr
                    className="table-row-clickable"
                    onClick={(event) => {
                      if ((event.target as Element).closest("button, a")) return;
                      navigate(`/admin/leads?lead=${encodeURIComponent(lead.id)}`);
                    }}
                  >
                    <td>
                      <div className="cell-primary">{lead.client_name}</div>
                      <div className="text-xs text-tertiary">{`${lead.company} · ${lead.id}`}</div>
                    </td>
                    <td>{lead.partner_name || "—"}</td>
                    <td className="cell-primary nowrap">{formatCurrency(lead.value)}</td>
                    <td>
                      <RegistrationBadge lead={lead} />
                    </td>
                    <td className="text-tertiary nowrap">{labels.date(lead.created_at)}</td>
                    {staff ? (
                      <td>
                        <div className="row-actions">
                          <DecisionButtons lead={lead} busy={busy} onDecide={(action) => void run(lead, action)} />
                        </div>
                      </td>
                    ) : null}
                  </tr>
                  {asking?.id === lead.id ? (
                    <tr>
                      <td colSpan={6}>
                        {asking.action === "reject" ? (
                          <RejectForm busy={busy} onSend={(message) => void run(lead, "reject", message)} />
                        ) : (
                          <RequestInfoForm busy={busy} onSend={(message) => void run(lead, "request_info", message)} />
                        )}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const STAGE_ICONS: Record<string, typeof Plus> = { intake: Plus, progress: MoreHorizontal, win: Check, lose: X };

function Activity({ leads, stages }: { leads: Lead[]; stages: LeadStage[] }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  return (
    <Card title={t("dash_activity")}>
      <div id="activity-list" className="activity-list">
        {leads.map((lead) => {
          const stage = stages.find((one) => one.key === lead.status);
          const color = stage ? stageColor(stage) : "var(--text-tertiary)";
          const Icon = STAGE_ICONS[stage?.kind ?? ""] ?? ArrowRight;
          return (
            <div key={lead.id} className="activity-item">
              <div className="activity-icon" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                <Icon size={14} aria-hidden="true" />
              </div>
              <div className="activity-body">
                <div className="activity-text">
                  {`Lead ${lead.id} (${lead.client_name}) — ${stage ? labels.stage(stage) : labels.registration(lead.registration_status)}`}
                </div>
                <div className="activity-time">{`${labels.date(lead.created_at)} · ${lead.partner_name ?? ""}`}</div>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function TopPartners({ partners }: { partners: TopPartner[] }) {
  const { t, formatCurrency } = useI18n();
  return (
    <Card
      title={t("dash_top_partners")}
      actions={
        <Link className="btn btn-ghost btn-sm" to="/admin/partners">
          {t("all")}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      }
    >
      <div id="top-partners">
        {partners.map((partner) => {
          const company = partner.company || partner.name;
          return (
            <Link key={partner.id} className="partner-card" to={`/admin/partners?partner=${partner.id}`}
              title={t("open_partner", { company })}>
              <div className="partner-card-info">
                <div className="partner-card-name">{company}</div>
              </div>
              <div className="partner-card-stats">
                <div className="partner-stat">
                  <div className="partner-stat-value">{partner.accepted_leads}</div>
                  <div className="partner-stat-label">{t("kpi_accepted")}</div>
                </div>
                <div className="partner-stat">
                  <div className="partner-stat-value">{formatCurrency(partner.total_earnings)}</div>
                  <div className="partner-stat-label">{t("kpi_commissions")}</div>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </Card>
  );
}
