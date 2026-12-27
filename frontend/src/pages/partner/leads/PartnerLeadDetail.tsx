import { useCallback, useEffect, useState } from "react";
import type { Lead, LeadDetail, LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextInput, TextareaInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { DetailGrid, DetailSection, useAnswerRows, useOperationId } from "../../../leads/detail";
import { RegistrationBadge, useLeadLabels } from "../../../leads/labels";
import { LeadComments } from "../../../leads/LeadComments";
import { LeadFieldInputs, readDraft, toDraft, type FieldDraft } from "../../../leads/LeadFieldInputs";
import { lengthOf, messageOf, statusOf } from "../../../leads/model";
import { AnswerForm } from "./AnswerForm";

const CONTACT = [
  { name: "client_name", label: "pld_contact_name", limit: 200, required: true },
  { name: "client_email", label: "pld_contact_email", limit: 254, required: true },
  { name: "client_phone", label: "pld_contact_phone", limit: 50, required: false },
  { name: "notes", label: "pld_contact_notes", limit: 5000, required: false },
] as const;

interface DetailProps {
  leadId: string;
  stages: LeadStage[];
  onSaved: (lead: Lead) => void;
  onClose: () => void;
}

/** One of the partner's own leads: its state, its money and the parts the partner may correct. */
export function PartnerLeadDetail({ leadId, stages, onSaved, onClose }: DetailProps) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [contact, setContact] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<FieldDraft>({});
  const [kept, setKept] = useState<string[]>([]);
  const [discarding, setDiscarding] = useState(false);
  const dirty = Object.keys(contact).length + Object.keys(answers).length + kept.length > 0;
  const path = `/api/leads/${encodeURIComponent(leadId)}`;

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ lead: LeadDetail }>(path);
      setLead(data.lead);
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }, [api, path]);

  useEffect(() => {
    void load();
  }, [load]);

  const close = useCallback(() => {
    if (dirty) setDiscarding(true);
    else onClose();
  }, [dirty, onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <div className="modal-overlay partner-detail-overlay show" role="dialog" aria-modal="true" aria-labelledby="partner-detail-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}>
      <div className="modal modal-lg partner-detail">
        <div className="modal-header detail-header">
          <div className="detail-header-identity">
            <h2 className="modal-title" id="partner-detail-title">{lead?.company ?? t("pld_lead_details")}</h2>
            <div className="detail-header-id">{leadId}</div>
          </div>
          {lead ? <div className="detail-header-badges"><RegistrationBadge lead={lead} /></div> : null}
        </div>
        {lead ? (
          <DetailBody lead={lead} stages={stages} path={path} contact={contact} answers={answers} kept={kept}
            setContact={setContact} setAnswers={setAnswers} setKept={setKept} reload={load}
            onLead={(saved) => {
              setLead((prev) => (prev ? { ...prev, ...saved } : prev));
              onSaved(saved);
            }} />
        ) : (
          <div className="modal-body" role="status">{t(failed ? "pld_lead_unavailable_refresh_the_list" : "pld_loading")}</div>
        )}
        {discarding ? (
          <div className="detail-confirm" role="alertdialog" aria-label={t("pld_discard_unsaved_changes")}>
            <p>{t("pld_discard_unsaved_changes")}</p>
            <div className="action-row">
              <Button variant="secondary" autoFocus onClick={() => setDiscarding(false)}>{t("pld_continue_editing")}</Button>
              <Button variant="danger" onClick={onClose}>{t("pld_discard_changes")}</Button>
            </div>
          </div>
        ) : null}
        <div className="modal-footer">
          <Button variant="secondary" onClick={close}>{t("pld_close_lead_details")}</Button>
          <Button variant="secondary" onClick={() => void load()}>{t("pld_refresh_data")}</Button>
          {lead?.permissions?.edit_details ? (
            <Button type="submit" form="partner-detail-form">{t("pld_save_changes")}</Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DetailBody({ lead, stages, path, contact, answers, kept, setContact, setAnswers, setKept, reload, onLead }: {
  lead: LeadDetail;
  stages: LeadStage[];
  path: string;
  contact: Record<string, string>;
  answers: FieldDraft;
  kept: string[];
  setContact: (next: Record<string, string>) => void;
  setAnswers: (next: FieldDraft) => void;
  setKept: (next: string[]) => void;
  reload: () => Promise<boolean>;
  onLead: (lead: LeadDetail) => void;
}) {
  const { api } = useAuth();
  const { t, formatNumber } = useI18n();
  const { showToast } = useToast();
  const labels = useLeadLabels();
  const operation = useOperationId();
  const [feedback, setFeedback] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const editable = lead.permissions?.edit_details === true && Boolean(lead.schema_revision);
  const writable = editable ? (lead.field_schema ?? []).filter((field) => field.active && field.partner_editable) : [];
  const readOnlyRows = useAnswerRows(lead, writable.map((field) => field.id));
  const values = { ...toDraft(lead.field_values), ...answers };
  const contactValue = (name: (typeof CONTACT)[number]["name"]) => contact[name] ?? lead[name] ?? "";
  // A field the producer hid is asked for no more; what is already there stays.
  const asked = CONTACT.filter((field) => lead.field_places?.[field.name] !== "hidden" || lead[field.name]);
  const stage = stages.find((item) => item.key === lead.status);
  const share = lead.queue_share;
  const position = Number(lead.queue_position ?? 1);

  function clearDraft() {
    setContact({});
    setAnswers({});
    setMissing([]);
  }

  async function save() {
    const custom = readDraft(writable, values);
    const empty = asked.filter((field) => field.required && !contactValue(field.name).trim()).map((field) => field.name);
    const long = asked.filter((field) => lengthOf(contactValue(field.name).trim()) > field.limit).map((field) => field.name);
    const wrong = [...empty, ...long, ...custom.missing];
    setMissing(wrong);
    if (wrong.length) {
      setFeedback(t(long.length ? "pld_field_character_limit_exceeded" : "pld_complete_the_required_fields"));
      return;
    }
    const body = {
      ...Object.fromEntries(asked.map((field) => [field.name, contactValue(field.name).trim()])),
      // An emptied field is sent as null, which clears the stored answer.
      lead_field_values: { ...Object.fromEntries(writable.map((field) => [String(field.id), null])), ...custom.values },
      schema_revision: lead.schema_revision,
      expected_revision: Number(lead.revision ?? 0),
    };
    setBusy(true);
    setFeedback(t("pld_saving"));
    try {
      const data = await api.patch<{ lead: LeadDetail }>(`${path}/details`, { ...body, operation_id: operation.idFor(body) });
      clearDraft();
      setKept([]);
      setFeedback("");
      onLead(data.lead);
      showToast("success", t("pld_changes_saved"));
    } catch (err) {
      const status = statusOf(err);
      if (status >= 400 && status < 500 && status !== 409) {
        setFeedback(messageOf(err) || t("pld_check_the_form_changes_were"));
        return;
      }
      // Somebody else changed the lead, or the answer was lost. The form shows
      // the server's data again and what was typed stays readable below it.
      setKept([
        ...asked.filter((field) => field.name in contact).map((field) => `${t(field.label)}: ${contact[field.name]}`),
        ...writable.filter((field) => String(field.id) in answers).map((field) => {
          const typed = answers[String(field.id)];
          return `${labels.own(field.label, field.label_en)}: ${
            typeof typed === "boolean" ? t(typed ? "pld_yes" : "pld_no") : typed}`;
        }),
      ]);
      clearDraft();
      const fresh = await reload();
      setFeedback(t(!fresh ? "pld_current_data_unavailable_editing_disabled"
        : status === 409 ? "pld_data_or_permissions_changed_review" : "pld_result_unconfirmed_review_current_data"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-body">
      <DetailSection title={t("pd_section_status")}>
        <DetailGrid rows={[
          { label: t("pd_sales_stage"), value: stage ? labels.stage(stage) : t(lead.status ? "pd_stage_unavailable" : "pd_outside_pipeline") },
          { label: t("pd_created"), value: labels.date(lead.created_at) },
          { label: t("pd_updated"), value: labels.date(lead.updated_at) },
          ...(lead.won_at ? [{ label: t("pd_won_at"), value: labels.date(lead.won_at) }] : []),
        ]} />
        {share === undefined ? null : (
          <div className={`detail-callout ${position > 1 ? "is-warning" : ""}`.trim()}>
            <div className="detail-callout-title">{t("pd_queue_title")}</div>
            <p>{t(position > 1 ? "pd_queue_nth" : "pd_queue_first", { position, share: formatNumber(share) })}</p>
            {position > 1 ? <p className="text-xs text-tertiary">{t("pd_queue_explainer")}</p> : null}
          </div>
        )}
        {editable ? null : (
          <p className="detail-note">
            {t(lead.schema_revision ? "pld_this_lead_is_closed_or" : "pld_field_settings_unavailable_refresh_before")}
          </p>
        )}
      </DetailSection>

      {lead.registration_status === "needs_info" ? (
        <DetailSection title={t("pk_answer_title")}>
          <AnswerForm lead={lead} onSent={onLead} onConflict={reload} />
        </DetailSection>
      ) : null}

      <DealSection lead={lead} />
      <MoneySection lead={lead} lost={lead.registration_status === "rejected" || stage?.kind === "lose"} />

      <form id="partner-detail-form" noValidate onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void save();
      }}>
        <DetailSection title={t("pd_section_contact")}>
          {editable ? asked.map((field) => {
            const Input = field.name === "notes" ? TextareaInput : TextInput;
            return (
              <FormField key={field.name} label={t(field.label)} htmlFor={`detail-${field.name}`} required={field.required}>
                <Input id={`detail-${field.name}`} value={contactValue(field.name)} disabled={busy}
                  aria-invalid={missing.includes(field.name) || undefined}
                  onChange={(e: { target: { value: string } }) => setContact({ ...contact, [field.name]: e.target.value })} />
              </FormField>
            );
          }) : <DetailGrid rows={asked.map((field) => ({ label: t(field.label), value: lead[field.name] }))} />}
        </DetailSection>
        {writable.length || readOnlyRows.length ? (
          <DetailSection title={t("pd_section_custom")}>
            <LeadFieldInputs fields={writable} draft={values} missing={missing} idPrefix="detail-field" disabled={busy}
              onChange={(id, value) => setAnswers({ ...answers, [id]: value })} />
            {readOnlyRows.length ? <DetailGrid rows={readOnlyRows} /> : null}
          </DetailSection>
        ) : null}
        {feedback ? <p className="field-error" role="alert">{feedback}</p> : null}
        {kept.length ? (
          <div className="detail-callout is-warning">
            <div className="detail-callout-title">{t("pld_unsaved_draft_only_on_this")}</div>
            {kept.map((line) => <p key={line}>{line}</p>)}
          </div>
        ) : null}
      </form>

      <DetailSection title={t("leads_comments")}>
        <LeadComments leadId={lead.id} version={lead.revision} />
      </DetailSection>
    </div>
  );
}

function DealSection({ lead }: { lead: LeadDetail }) {
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  return (
    <DetailSection title={t("pd_section_deal")}>
      <DetailGrid rows={[
        { label: t("pld_product"), value: labels.own(lead.product, lead.product_en) },
        { label: t("pld_quantity"), value: lead.quantity },
        { label: t("pld_value"), value: formatCurrency(lead.value) },
        { label: "NIP", value: lead.nip },
        { label: t("pld_website"), value: lead.website },
      ]} />
    </DetailSection>
  );
}

/** One amount and what it is: recorded, forecast, or nothing for a refused lead. */
function MoneySection({ lead, lost }: { lead: LeadDetail; lost: boolean }) {
  const { t, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const recorded = lead.commission != null;
  const payout = lead.commission_paid_at
    ? { tone: "badge-success", text: t("pd_payout_paid", { date: labels.date(lead.commission_paid_at) }) }
    : lead.won_at && !lead.win_confirmed_at
      ? { tone: "badge-warning", text: t("pd_payout_awaiting") }
      : recorded ? { tone: "badge-info", text: t("pd_payout_due") } : null;
  return (
    <DetailSection title={t("pd_section_money")}>
      {lost && !recorded ? <span className="badge badge-neutral">{t("pt_no_commission")}</span> : (
        <>
          <div className="detail-money">
            <span className="detail-money-value">{formatCurrency((recorded ? lead.commission : lead.commission_projected) ?? 0)}</span>
            <span className={`badge ${recorded ? "badge-success" : "badge-neutral"}`}>
              {t(recorded ? "pd_commission_recorded" : "pd_commission_projected")}
            </span>
          </div>
          {lead.commission_rate === undefined ? null : (
            <p className="text-sm text-tertiary">{t("pd_commission_rate", { rate: formatNumber(lead.commission_rate) })}</p>
          )}
          {payout ? <span className={`badge ${payout.tone}`}>{payout.text}</span> : null}
        </>
      )}
    </DetailSection>
  );
}
