import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { LeadDetail, LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { DetailGrid, DetailSection, useAnswerRows } from "../../../leads/detail";
import { RegistrationBadge, useLeadLabels } from "../../../leads/labels";
import { LeadComments } from "../../../leads/LeadComments";
import { envelope, isAmount, isAwaiting, reachableStages, SECTORS } from "../../../leads/model";
import { RejectForm, RequestInfoForm, WinForm } from "./DecisionForms";
import { ReopenSection } from "./ReopenSection";
import { leadPath, useLeadWrite } from "./useLeadWrite";

interface DetailProps {
  /** Kept on the page with nothing in it while no lead is open. */
  lead: LeadDetail | null;
  stages: LeadStage[];
  onLead: (lead: LeadDetail) => void;
  onClose: () => void;
}

export function AdminLeadDetail({ lead, stages, onLead, onClose }: DetailProps) {
  const { user, api } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { busy, write, decide, refresh } = useLeadWrite(onLead);
  const [form, setForm] = useState<"reject" | "info" | "win" | null>(null);
  const staff = user?.role === "admin" || user?.role === "manager";
  const open = Boolean(lead);

  useEffect(() => setForm(null), [lead?.id, lead?.registration_status, lead?.status]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const stage = stages.find((item) => item.key === lead?.status);
  const awaiting = lead !== null && staff && isAwaiting(lead);
  const win = stages.find((item) => item.is_terminal && item.kind === "win");
  // A recorded commission already settles what the deal is worth.
  const asksValue = (target: LeadStage) => target === win && lead?.commission == null;
  const advance = (target: LeadStage, value?: number) => lead && void write(
    lead,
    () => api.patch(leadPath(lead), { status: target.key, ...(value === undefined ? {} : { value }), ...envelope(lead, `stage-${target.key}`) }),
    (saved) => [t("al_lead_moved"), `${saved.client_name} — ${labels.stage(target)}`],
  );

  return (
    <div id="lead-modal" className={`modal-overlay ${open ? "show" : ""}`.trim()} hidden={!open} role="dialog"
      aria-modal={open} aria-labelledby="lead-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}>
      <div className="modal modal-lg partner-detail">
        <div className="modal-header">
          <div>
            <h2 className="modal-title" id="lead-modal-title">{lead?.company || lead?.client_name}</h2>
            <div className="text-sm text-tertiary">{lead?.id}</div>
          </div>
          <button type="button" className="modal-close" data-close-modal="lead-modal" aria-label={t("zamknij_szczegoly_leada")} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {lead ? (
          <div className="modal-body" key={lead.id}>
            <div className="lead-form-grid">
              <ClientColumn lead={lead} />
              <DealColumn lead={lead} staff={staff} closed={Boolean(stage?.is_terminal)} onWrite={write} busy={busy} />
            </div>
            {awaiting && form === "reject" ? <RejectForm busy={busy} onSend={(message) => void decide(lead, "reject", message)} /> : null}
            {awaiting && form === "info" ? <RequestInfoForm busy={busy} onSend={(message) => void decide(lead, "request_info", message)} /> : null}
            {win && form === "win" ? <WinForm busy={busy} value={lead.value ?? 0} onSend={(value) => advance(win, value)} /> : null}
            {user?.role === "admin" && lead.registration_status === "accepted" && stage?.is_terminal ? (
              <ReopenSection lead={lead} stages={stages} onLead={onLead} onRefresh={() => refresh(lead)} />
            ) : null}
            <DetailSection title={t("leads_comments")}>
              <LeadComments leadId={lead.id} version={lead.revision} />
            </DetailSection>
          </div>
        ) : null}
        {lead ? (
          <div className="modal-footer">
            <Button variant="ghost" onClick={onClose}>{t("action_close")}</Button>
            <div id="lead-advance-controls" className="action-row">
              {(staff ? reachableStages(lead, stages) : []).map((target) => (
                <Button key={target.key} size="sm" variant={target.is_terminal ? "success" : "secondary"} data-advance-key={target.key}
                  disabled={busy} onClick={() => (asksValue(target) ? setForm(form === "win" ? null : "win") : advance(target))}>
                  {t("al_move_to", { stage: labels.stage(target) })}
                </Button>
              ))}
            </div>
            {awaiting ? (
              <>
                {lead.registration_status === "pending" ? (
                  <Button id="lead-more-info-btn" variant="secondary" disabled={busy} onClick={() => setForm(form === "info" ? null : "info")}>
                    {t("popros_o_uzupelnienie")}
                  </Button>
                ) : null}
                <Button id="lead-reject-btn" variant="danger" disabled={busy} onClick={() => setForm(form === "reject" ? null : "reject")}>
                  {t("leads_reject_with_reason")}
                </Button>
                <Button id="lead-accept-btn" variant="success" disabled={busy} onClick={async () => {
                  if (await decide(lead, "accept")) onClose();
                }}>
                  {t("leads_accept_lead")}
                </Button>
              </>
            ) : null}
            {staff && lead.registration_status === "rejected" ? (
              <Button variant="secondary" disabled={busy} onClick={() => void decide(lead, "undo_reject")}>{t("al_undo_reject")}</Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ClientColumn({ lead }: { lead: LeadDetail }) {
  const { t, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const answers = useAnswerRows(lead);
  const sector = SECTORS.find(([value]) => value === lead.sector);
  return (
    <div>
      <DetailGrid rows={[
        { label: t("firma"), value: lead.company, id: "modal-lead-company" },
        { label: t("leads_contact_person"), value: lead.client_name },
        { label: "E-mail", value: lead.client_email },
        { label: t("lead_phone"), value: lead.client_phone },
        { label: t("branza"), value: sector ? t(sector[1]) : lead.sector },
        { label: "NIP", value: lead.nip },
        { label: t("leads_website"), value: lead.website },
        { label: t("leads_product"), value: labels.own(lead.product, lead.product_en) },
        { label: t("ilosc"), value: lead.quantity },
        { label: t("leads_notes"), value: lead.notes },
        ...answers,
      ]} />
      {Number(lead.queue_position ?? 1) > 1 ? (
        <span className="badge badge-warning">
          {t("al_queue_position", { position: lead.queue_position, share: formatNumber(lead.queue_share ?? 0) })}
        </span>
      ) : null}
    </div>
  );
}

type Write = ReturnType<typeof useLeadWrite>["write"];

function DealColumn({ lead, staff, closed, busy, onWrite }: {
  lead: LeadDetail; staff: boolean; closed: boolean; busy: boolean; onWrite: Write;
}) {
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const recorded = lead.commission != null;
  const parts = lead.commission_breakdown;
  return (
    <div>
      <DetailGrid rows={[
        { label: t("status"), value: <RegistrationBadge lead={lead} /> },
        { label: t("wartosc_umowy"), value: formatCurrency(lead.value) },
        { label: t("partner"), value: lead.partner_company || lead.partner_name },
        { label: t("data"), value: labels.date(lead.created_at) },
      ]} />
      {lead.registration_status === "rejected" && !recorded ? null : <div className="commission-breakdown" aria-label={t("rozbicie_prowizji")} role="group">
        <div><span>{t("leads_tier_rate")}</span><strong id="modal-commission-tier">{formatCurrency(parts?.tier ?? 0)}</strong></div>
        <div><span>{t("leads_recurring_bonus")}</span><strong>{formatCurrency(parts?.recurring ?? 0)}</strong></div>
        <div><span>{t("leads_cash_bonus")}</span><strong>{formatCurrency(parts?.cash ?? 0)}</strong></div>
        <div className="commission-total">
          <span>{t(recorded ? "leads_commission_recorded" : "leads_commission_projected")}</span>
          <strong id="modal-commission-total">
            {formatCurrency((recorded ? lead.commission : lead.commission_projected) ?? 0)}
          </strong>
        </div>
      </div>}
      {staff && !closed && !recorded && lead.registration_status !== "rejected"
        ? <ValueCorrection lead={lead} busy={busy} onWrite={onWrite} /> : null}
      {staff ? <CommissionCorrection lead={lead} busy={busy} onWrite={onWrite} /> : null}
    </div>
  );
}

/** What the partner estimated, corrected to what was agreed. The commission follows it. */
function ValueCorrection({ lead, busy, onWrite }: { lead: LeadDetail; busy: boolean; onWrite: Write }) {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();
  const [value, setValue] = useState(String(lead.value ?? 0));
  useEffect(() => setValue(String(lead.value ?? 0)), [lead.value]);
  const next = Number(value);
  return (
    <FormField label={t("al_correct_value")} htmlFor="modal-value">
      <div className="lead-correction">
        <TextInput id="modal-value" type="number" min={0} step="any" value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} />
        <Button id="save-value-btn" variant="secondary" disabled={busy || !isAmount(value) || next === (lead.value ?? 0)}
          onClick={() => void onWrite(lead, () => api.patch(leadPath(lead), { value: next, ...envelope(lead, `value-${next}`) }),
            (saved) => [t("al_value_saved"), `${saved.client_name} — ${formatCurrency(saved.value)}`])}>
          {t("zapisz")}
        </Button>
      </div>
    </FormField>
  );
}

/** The agreed rate for this one deal, or a flat amount. The server counts the money. */
function CommissionCorrection({ lead, busy, onWrite }: { lead: LeadDetail; busy: boolean; onWrite: Write }) {
  const { user, api } = useAuth();
  const { t, formatNumber } = useI18n();
  const { showToast } = useToast();
  const labels = useLeadLabels();
  const [rate, setRate] = useState(String(lead.commission_override_pct ?? ""));
  const [amount, setAmount] = useState(String(lead.commission ?? ""));
  useEffect(() => setRate(String(lead.commission_override_pct ?? "")), [lead.commission_override_pct]);
  useEffect(() => setAmount(String(lead.commission ?? "")), [lead.commission]);

  let lock = "";
  if (lead.commission_paid_at || lead.settlement_status === "paid") lock = t("al_commission_locked_paid");
  else if (lead.win_confirmed_at && user?.role !== "admin") lock = t("al_commission_locked_confirmed");
  const disabled = busy || Boolean(lock);

  const save = (body: object, action: string, done: (saved: LeadDetail) => [string, string]) =>
    void onWrite(lead, () => api.patch(leadPath(lead), { ...body, ...envelope(lead, action) }), done);

  function saveRate() {
    const pct = rate.trim() === "" ? null : Number(rate);
    if (pct !== null && !(pct >= 0 && pct <= 100)) {
      showToast("error", t("al_invalid_rate"), t("al_rate_range"));
      return;
    }
    save({ commission_override_pct: pct }, `rate-${pct ?? "clear"}`, (saved) => (pct === null
      ? [t("al_adjustment_removed"), t("al_tier_rate_applies", { name: saved.client_name })]
      : [t("al_rate_saved"), t("al_rate_for_client", { pct: formatNumber(pct), name: saved.client_name })]));
  }

  return (
    <>
      <FormField label={t("leads_rate_override")} htmlFor="modal-commission-pct" hint={lead.commission_override_pct == null
        ? t("puste_pole_stawka_z_poziomu_partnera")
        : t("leads_rate_override_hint", {
          rate: formatNumber(lead.commission_override_pct), tier: labels.own(lead.tier_name, lead.tier_name_en) || "—",
        })}>
        <div className="lead-correction">
          <TextInput id="modal-commission-pct" type="number" min={0} max={100} step={0.5} placeholder={t("np_8")} value={rate}
            disabled={disabled} onChange={(e) => setRate(e.target.value)} />
          <Button id="save-commission-pct-btn" variant="secondary" disabled={disabled} onClick={saveRate}>{t("zapisz")}</Button>
        </div>
      </FormField>
      <FormField label={t("korekta_prowizji_pln")} htmlFor="modal-commission">
        <div className="lead-correction">
          <TextInput id="modal-commission" type="number" min={0} step="any" value={amount} disabled={disabled}
            onChange={(e) => setAmount(e.target.value)} />
          <Button id="save-commission-btn" variant="secondary" disabled={disabled || !isAmount(amount)} onClick={() =>
            save({ commission: Number(amount) }, `commission-${Number(amount)}`, (saved) => [t("al_commission_saved"), saved.client_name])}>
            {t("zapisz")}
          </Button>
        </div>
      </FormField>
      {lock ? <p className="text-sm text-tertiary">{lock}</p> : null}
    </>
  );
}
