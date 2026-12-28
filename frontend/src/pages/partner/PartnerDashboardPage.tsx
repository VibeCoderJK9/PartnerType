import { ArrowRight, Banknote, Check, ClipboardList, Clock, Plus, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { whole } from "../../company";
import type { Lead, LeadStage } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Card } from "../../components/FormControls";
import { KpiCard } from "../../components/KpiCard";
import { TierBadge } from "../../components/TierBadge";
import { useI18n } from "../../i18n";
import { RegistrationBadge, stageColor, useLeadLabels } from "../../leads/labels";
import { needsAnswer } from "../../leads/model";

interface Rate {
  base_rate: number;
  total_percent: number;
  tier_name?: string | null;
  tier_name_en?: string | null;
  color?: string | null;
}

/** Each part arrives on its own; one that fails shows a dash and leaves the rest standing. */
export function PartnerDashboardPage() {
  const { api, user } = useAuth();
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const [totals, setTotals] = useState<{ due: number; awaiting: number } | null>(null);
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [rate, setRate] = useState<Rate | null>(null);
  const [loading, setLoading] = useState(true);
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const read = async <T,>(path: string, use: (answer: T) => void) => {
      const answer = await api.get<T>(path).catch(() => null);
      if (active && answer) use(answer);
    };
    void read<{ partner?: Rate }>(`/api/partner-bonuses/${userId}`, (answer) => setRate(answer.partner ?? null));
    void read<{ stages?: LeadStage[] }>("/api/lead-stages", (answer) => setStages(answer.stages ?? []));
    void read<{ totals?: { due: number; awaiting: number } }>("/api/my-earnings", (answer) => setTotals(answer.totals ?? null));
    void read<{ leads?: Lead[] }>("/api/leads", (answer) => setLeads(answer.leads ?? null)).then(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [api, userId]);

  const count = (...states: string[]) =>
    leads?.filter((lead) => states.includes(lead.registration_status ?? "")).length ?? "—";
  const tier = labels.own(rate?.tier_name, rate?.tier_name_en ?? undefined);
  // Of the leads already decided, the way the vendor's analytics counts them.
  const taken = leads?.filter((lead) => lead.registration_status === "accepted").length ?? 0;
  const decided = taken + (leads?.filter((lead) => lead.registration_status === "rejected").length ?? 0);
  const accepted = decided ? Math.round((taken / decided) * 100) : 0;

  return (
    <AppShell
      area="partner"
      heading={`${t("welcome_partner")}, ${user?.name.split(" ")[0] ?? ""}`}
      headerActions={
        <Link className="btn btn-primary btn-sm" to="/partner/new-lead">
          {t("nav_new_lead")}
        </Link>
      }
    >
      <div className="page-intro">
        <p className="page-subheading">{t("twoj_panel_partnera_sledz_swoje_wyniki_i_prowizj")}</p>
        {rate ? (
          <TierBadge className="level-badge" color={tier ? rate.color : null}>
            <Star size={14} aria-hidden="true" />
            {tier || t("ap_no_tier")}
          </TierBadge>
        ) : null}
      </div>
      <div className="kpi-grid">
        <KpiCard label={t("leady_wymagajace_uzupelnienia")} value={leads?.filter(needsAnswer).length ?? "—"} icon={ClipboardList} tone="purple" to="/partner/leads#registration" />
        <KpiCard label={t("pt_new_decisions")} value={count("accepted", "rejected")} icon={Clock} tone="orange" />
        <KpiCard label={t("earn_kpi_due")} value={totals ? formatCurrency(totals.due) : "—"} icon={Check} tone="green" money />
        <KpiCard label={t("earn_kpi_awaiting")} value={totals ? formatCurrency(totals.awaiting) : "—"} icon={Banknote} tone="green" money />
      </div>

      <div className="content-grid">
        <div className="stack-md">
          <Card
            title={t("ostatnie_leady")}
            actions={
              <Link className="btn btn-ghost btn-sm" to="/partner/leads">
                {t("pt_see_all")}
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            }
          >
            {loading ? <span className="spinner" aria-label={t("loading")} /> : null}
            {!loading && !leads?.length ? (
              <div className="empty-state">
                <p className="text-sm text-secondary">{t("pt_no_leads")}</p>
                <Link className="btn btn-primary btn-sm" to="/partner/new-lead">
                  {t("pt_submit_lead")}
                </Link>
              </div>
            ) : null}
            <div className="stack-sm">
              {leads?.slice(0, 4).map((lead) => (
                <LeadCard key={lead.id} lead={lead} stage={stages.find((one) => one.key === lead.status)} />
              ))}
            </div>
          </Card>
          <Card>
            <div className="lead-invite">
              <h3 className="card-title">{t("masz_nowego_klienta")}</h3>
              <p className="text-sm text-secondary">{t("zglos_lead_i_zarabiaj_prowizje_od_kazdej_zaakcep")}</p>
              <Link className="btn btn-primary" to="/partner/new-lead">
                <Plus size={15} aria-hidden="true" />
                {t("zglos_nowy_lead")}
              </Link>
            </div>
          </Card>
        </div>
        <div className="stack-md">
          <Card title={t("wskaznik_akceptacji")}>
            <div className="stat-row">
              <span className="stat-row-label">{t("twoj_wynik")}</span>
              <span className="stat-row-value" id="acceptance-rate">
                {decided ? `${accepted}%` : "—"}
              </span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${accepted}%` }} />
            </div>
          </Card>
          <Card title={t("prowizje_jak_dzialaja")}>
            <div id="dashboard-commission-rows">
              <RateRows rate={rate} tier={tier || t("ap_no_tier")} />
            </div>
            <p className="form-hint">{t("prowizja_naliczana_jest_po_akceptacji_leadu_prze")}</p>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function LeadCard({ lead, stage }: { lead: Lead; stage?: LeadStage }) {
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  return (
    <Link className="lead-card" to={`/partner/leads?lead=${encodeURIComponent(lead.id)}`}>
      <div className="lead-card-header">
        <div>
          <div className="lead-card-id">{lead.id}</div>
          <div className="lead-card-name">{whole(lead.company || lead.client_name)}</div>
          <div className="lead-card-company">{lead.client_name}</div>
        </div>
        {stage ? <TierBadge color={stageColor(stage)}>{labels.stage(stage)}</TierBadge> : <RegistrationBadge lead={lead} />}
      </div>
      <div className="lead-card-meta">
        <span className="lead-card-value">{formatCurrency(lead.value)}</span>
        <span className="text-xs text-tertiary">{labels.date(lead.created_at)}</span>
      </div>
      {lead.commission != null ? (
        <div className="stat-row lead-card-commission">
          <span className="stat-row-label">{t("earn_commission")}</span>
          <span className="stat-row-value">{formatCurrency(lead.commission)}</span>
        </div>
      ) : null}
    </Link>
  );
}

/** The rate this partner is really paid: the tier, the bonuses and their sum. */
function RateRows({ rate, tier }: { rate: Rate | null; tier: string }) {
  const { t, formatNumber } = useI18n();
  const percent = (value: number) => `${formatNumber(value, { maximumFractionDigits: 2 })}%`;
  const bonus = rate ? rate.total_percent - rate.base_rate : 0;
  const rows: [string, string][] = rate
    ? [
        [t("cm_base_rate", { tier }), percent(rate.base_rate)],
        ...(bonus > 0 ? [[t("pt_percent_bonuses"), `+${percent(bonus)}`] as [string, string]] : []),
        [t("pt_your_total_rate"), percent(rate.total_percent)],
      ]
    : [[t("pt_your_rate"), "—"]];
  return rows.map(([label, value]) => (
    <div key={label} className="stat-row">
      <span className="stat-row-label">{label}</span>
      <span className="stat-row-value">{value}</span>
    </div>
  ));
}
