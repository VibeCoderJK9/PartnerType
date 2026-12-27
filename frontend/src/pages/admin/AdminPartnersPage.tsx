import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { BonusDef, CommissionTier, Lead, LeadStage, PartnerRow } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, EmptyState, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { messageOf, orderStages } from "../../leads/model";
import { InvitePartner } from "./partners/InvitePartner";
import { PartnerBulkBar } from "./partners/PartnerBulkBar";
import { PartnerDetails } from "./partners/PartnerDetails";
import { PartnersTable, type AccountStatus } from "./partners/PartnersTable";
import { useList } from "./settings/shared";

interface Stats {
  total_partners?: number;
  total_leads?: number;
  accepted_leads?: number;
}

export function AdminPartnersPage() {
  const { api } = useAuth();
  const { t, pluralize } = useI18n();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();
  // A notification about a new application leads to the waiting ones only.
  const waitingOnly = params.get("status") === "pending";
  const highlight = Number(params.get("partner")) || null;

  const [partners, setPartners] = useState<PartnerRow[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [tiers, setTiers] = useState<CommissionTier[]>([]);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState(false);
  const { items: bonuses } = useList<BonusDef>("/api/bonus-defs", "bonuses");
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<PartnerRow | null>(null);

  const load = useCallback(async () => {
    // Figures and stage names add to this screen; the list stands without them.
    void api.get<Stats>("/api/stats").then(setStats, () => setStats(null));
    void api.get<{ stages?: LeadStage[] }>("/api/lead-stages").then((data) => setStages(orderStages(data.stages)), () => setStages([]));
    try {
      const [roster, tierList, leadList] = await Promise.all([
        api.get<{ partners?: PartnerRow[] }>("/api/partner-bonuses?scope=roster"),
        api.get<{ tiers?: CommissionTier[] }>("/api/tiers"),
        api.get<{ leads?: Lead[] }>("/api/leads"),
      ]);
      setPartners(roster.partners ?? []);
      setTiers(tierList.tiers ?? []);
      setLeads(leadList.leads ?? []);
      setPhase("ready");
    } catch {
      setPhase("failed");
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** One change at a time; the list then shows what the server kept. */
  async function change(write: () => Promise<unknown>, title: string, text = "") {
    setBusy(true);
    try {
      await write();
      showToast("success", title, text);
      await load();
      return true;
    } catch (err) {
      showToast("error", t("err_generic_title"), messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const changeTier = (partner: PartnerRow, tierId: number) =>
    void change(() => api.post(`/api/partner-bonuses/${partner.id}/tier`, { tier_id: tierId }), t("st_saved"), t("cm_tier_updated"));

  const changeStatus = (partner: PartnerRow, status: AccountStatus) =>
    void change(
      () => api.patch(`/api/users/${partner.id}`, { account_status: status }),
      t(status === "rejected" ? "ap_application_rejected" : "st_saved"),
      status === "rejected" ? t("ap_rejected_grace", { name: partner.name }) : t("ap_partner_updated"),
    );

  async function deactivate(partner: PartnerRow) {
    const done = await change(
      () => api.patch(`/api/users/${partner.id}`, { account_status: "suspended" }), t("st_saved"), t("ap_partner_updated"),
    );
    if (done) setLeaving(null);
  }

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return partners.filter((p) =>
      (!waitingOnly || p.state === "self_registered") && `${p.name} ${p.email} ${p.company ?? ""}`.toLowerCase().includes(q));
  }, [partners, search, waitingOnly]);
  const details = partners.find((partner) => partner.id === detailsId);

  return (
    <AppShell
      area="admin"
      heading={t("nav_partners")}
      headerActions={<Button size="sm" onClick={() => setInviting(true)}>{t("ap_add_partner")}</Button>}
    >
      <div className="kpi-grid">
        {([
          ["kpi-partners-active", "aktywni_partnerzy", stats?.total_partners],
          ["kpi-partners-leads", "laczne_leady", stats?.total_leads],
          ["kpi-partners-accepted", "an_accepted", stats?.accepted_leads],
        ] as const).map(([id, label, value]) => (
          <div key={id} className="kpi-card">
            <div className="kpi-label">{t(label)}</div>
            <div className="kpi-value" id={id}>{value ?? "—"}</div>
          </div>
        ))}
      </div>

      <Card
        title={t("lista_partnerow")}
        actions={phase === "ready" ? (
          <span className="text-xs text-tertiary">{t("ap_total_partners", { partners: pluralize(partners.length, "unit_partner") })}</span>
        ) : null}
      >
        {phase === "loading" ? <span className="spinner" aria-label={t("loading")} /> : null}
        {phase === "failed" ? (
          <div className="empty-state" role="alert">
            <p>{t("nie_udalo_sie_wczytac_danych_sprobuj_ponownie")}</p>
            <Button variant="secondary" onClick={() => void load()}>{t("sprobuj_ponownie")}</Button>
          </div>
        ) : null}
        {phase === "ready" && !partners.length ? <EmptyState title={t("brak_partnerow")} /> : null}
        {phase === "ready" && partners.length ? (
          <>
            <TextInput
              id="partners-search"
              className="partners-search"
              placeholder={t("search_placeholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {waitingOnly ? (
              <Button variant="secondary" size="sm" onClick={() => setParams({})}>{t("all_partners")}</Button>
            ) : null}
            <PartnersTable
              partners={shown}
              leads={leads}
              tiers={tiers}
              highlight={highlight}
              busy={busy}
              selected={selected}
              onSelect={setSelected}
              onDetails={(partner) => setDetailsId(partner.id)}
              onTier={changeTier}
              onStatus={changeStatus}
              onDeactivate={setLeaving}
            />
            <PartnerBulkBar
              partners={shown.filter((partner) => selected.has(partner.id))}
              tiers={tiers}
              bonuses={bonuses}
              onClear={() => setSelected(new Set())}
              onDone={() => void load()}
            />
          </>
        ) : null}
      </Card>

      {inviting ? <InvitePartner tiers={tiers} onClose={() => setInviting(false)} onInvited={() => void load()} /> : null}
      {details ? (
        <PartnerDetails
          key={details.id}
          partner={details}
          leads={leads.filter((lead) => lead.partner_id === details.id)}
          stages={stages}
          tiers={tiers}
          bonuses={bonuses}
          onRate={() => void load()}
          onClose={() => setDetailsId(null)}
          onSaved={() => {
            setDetailsId(null);
            void load();
          }}
        />
      ) : null}
      {leaving ? (
        <Modal
          id="deactivate-partner-modal"
          size="sm"
          open
          title={t("ap_deactivate")}
          onClose={() => setLeaving(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setLeaving(null)}>{t("anuluj")}</Button>
              <Button id="deactivate-partner-confirm" variant="danger" disabled={busy} onClick={() => void deactivate(leaving)}>
                {t("ap_deactivate")}
              </Button>
            </>
          }
        >
          <p className="text-sm text-secondary">{t("confirm_deactivate_partner", { name: leaving.name })}</p>
        </Modal>
      ) : null}
    </AppShell>
  );
}
