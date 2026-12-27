import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Lead, LeadStage } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, EmptyState } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useI18n } from "../../i18n";
import { orderStages } from "../../leads/model";
import { AnswerForm } from "./leads/AnswerForm";
import { LeadDrafts } from "./leads/LeadDrafts";
import { PartnerLeadDetail } from "./leads/PartnerLeadDetail";
import { RegistrationTable } from "./leads/RegistrationTable";
import { SalesBoard } from "./leads/SalesBoard";

type View = "sales" | "registration";

export function PartnerLeadsPage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [failed, setFailed] = useState(false);
  const { hash, key, search } = useLocation();
  const [chosen, setChosen] = useState<View | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [answerId, setAnswerId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [leadData, stageData] = await Promise.all([
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<{ stages?: LeadStage[] }>("/api/lead-stages"),
      ]);
      setLeads(leadData.leads ?? []);
      setStages(orderStages(stageData.stages));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // A notification names its lead: "?lead=LD-014" opens it, also when this page is already open.
  const linked = new URLSearchParams(search).get("lead");
  useEffect(() => {
    setChosen(hash === "#registration" ? "registration" : null);
    setOpenId(linked);
  }, [hash, key, linked]);

  const replace = useCallback((saved: Lead) => {
    setLeads((prev) => (prev ?? []).map((lead) => (lead.id === saved.id ? { ...lead, ...saved } : lead)));
  }, []);

  // An accepted lead is in the sale until its commission is paid out. Every
  // other lead is still a submission.
  const groups = useMemo(() => {
    const accepted = (leads ?? []).filter((lead) => lead.registration_status === "accepted");
    return {
      submissions: (leads ?? []).filter((lead) => lead.registration_status !== "accepted"),
      sales: accepted.filter((lead) => !lead.commission_paid_at),
      settled: accepted.filter((lead) => lead.commission_paid_at).length,
    };
  }, [leads]);
  // Until a tab is chosen: the one with the linked lead, else the one with something in it.
  const waiting = linked ? groups.submissions.some((lead) => lead.id === linked) : !groups.sales.length;
  const view = chosen ?? (waiting && groups.submissions.length ? "registration" : "sales");
  const answering = leads?.find((lead) => lead.id === answerId);

  let body;
  if (failed) {
    body = (
      <EmptyState title={t("nie_udalo_sie_zaladowac_danych_sprobuj_ponownie")}
        action={<Button variant="secondary" size="sm" onClick={() => void load()}>{t("sprobuj_ponownie")}</Button>} />
    );
  } else if (leads === null) {
    body = <div className="comments-loading"><span className="spinner" aria-label={t("ladowanie_leadow")} /></div>;
  } else {
    body = (
      <>
        <div id="leads-sales-view" hidden={view !== "sales"}>
          {groups.settled ? (
            <p className="kanban-settled-note" id="kanban-settled-note">
              <span>{t("pt_settled_moved", { count: groups.settled })}</span>
              <Link to="/partner/earnings">{t("pt_settled_go")}</Link>
            </p>
          ) : null}
          <SalesBoard leads={groups.sales} stages={stages} onOpen={setOpenId} onSaved={replace} onReload={load} />
        </div>
        <div id="leads-registration-view" hidden={view !== "registration"}>
          <RegistrationTable leads={groups.submissions} hasOthers={leads.length > groups.submissions.length}
            onOpen={setOpenId} onAnswer={setAnswerId} />
        </div>
      </>
    );
  }

  return (
    <AppShell
      area="partner"
      heading={t("nav_my_leads")}
      headerActions={<Link className="btn btn-primary btn-sm" to="/partner/new-lead">{t("nav_new_lead")}</Link>}
    >
      <LeadDrafts />
      <Card>
        <div className="view-toggle lead-views">
          {(["sales", "registration"] as const).map((name) => (
            <button key={name} type="button" className="view-toggle-btn" aria-pressed={view === name} onClick={() => setChosen(name)}>
              {t(`pt_${name}_view`)}
            </button>
          ))}
        </div>
        {body}
      </Card>

      {openId ? (
        <PartnerLeadDetail key={openId} leadId={openId} stages={stages} onSaved={replace} onClose={() => setOpenId(null)} />
      ) : null}
      <Modal id="answer-modal" open={Boolean(answering)} title={t("pk_answer_title")} onClose={() => setAnswerId(null)}>
        {answering ? (
          <AnswerForm lead={answering} onConflict={load} onSent={(lead) => {
            replace(lead);
            setAnswerId(null);
          }} />
        ) : null}
      </Modal>
    </AppShell>
  );
}
