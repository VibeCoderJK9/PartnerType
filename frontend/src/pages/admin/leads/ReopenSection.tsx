import { useState } from "react";
import type { LeadDetail, LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, SelectInput, TextareaInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { envelope, lengthOf, MAX_MESSAGE, messageOf, reopenState } from "../../../leads/model";
import { leadPath } from "./useLeadWrite";

const validReason = (text: string) => Boolean(text.trim()) && lengthOf(text.trim()) <= MAX_MESSAGE;

/**
 * Pulls a lead closed by mistake back into the sale. While the settlement of
 * its commission is unknown, somebody first records what they found out.
 */
export function ReopenSection({ lead, stages, onLead, onRefresh }: {
  lead: LeadDetail;
  stages: LeadStage[];
  onLead: (lead: LeadDetail) => void;
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [form, setForm] = useState<"review" | "reopen" | null>(null);
  const [busy, setBusy] = useState(false);
  const state = reopenState(lead);
  const destinations = stages.filter((stage) => !stage.is_terminal);

  async function send(path: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const data = await api.post<{ lead: LeadDetail }>(`${leadPath(lead)}/${path}`, { ...body, confirmed: true });
      setForm(null);
      onLead(data.lead);
      showToast("success", t(done), data.lead.client_name);
    } catch (err) {
      // The reason stays in the form; the lead is read again before another try.
      showToast("error", t("al_verify_the_current_lead_state"), messageOf(err) || t("al_the_write_was_not_retried"));
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  let note = "";
  if (state === "paid") note = t("al_this_lead_cannot_be_reopened");
  else if (state === "unknown") note = t("al_the_commission_settlement_status_is");
  else if (!destinations.length) note = t("al_no_active_destination_stage_configure");

  return (
    <section id="lead-reopen-section" className="detail-section">
      <h3 className="detail-section-title">{t("lead_reopen_heading")}</h3>
      {note ? <p className="text-sm text-tertiary">{note}</p> : null}
      {state === "unknown" && form !== "review" ? (
        <Button id="lead-reopen-check-btn" variant="secondary" size="sm" onClick={() => setForm("review")}>{t("lead_reopen_check_btn")}</Button>
      ) : null}
      {state === "unknown" && form === "review" ? (
        <ReviewForm busy={busy} onSend={(result, reason) =>
          void send("reopen-eligibility", { result, reason, ...envelope(lead, "review") }, "al_review_result_saved")} />
      ) : null}
      {state === "eligible" && destinations.length && form !== "reopen" ? (
        <Button id="lead-reopen-open-btn" size="sm" onClick={() => setForm("reopen")}>{t("lead_reopen_open_btn")}</Button>
      ) : null}
      {state === "eligible" && form === "reopen" ? (
        <ReopenForm lead={lead} stages={destinations} busy={busy} onCancel={() => setForm(null)} onSend={(target, reason) =>
          void send("reopen", { target_stage: target, reason, ...envelope(lead, "reopen") }, "al_lead_reopened")} />
      ) : null}
    </section>
  );
}

function ReviewForm({ busy, onSend }: { busy: boolean; onSend: (result: string, reason: string) => void }) {
  const { t } = useI18n();
  const [result, setResult] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const ready = result !== "" && validReason(reason) && (result === "paid" || confirmed);
  return (
    <div>
      <fieldset className="lead-fieldset">
        <legend className="form-label">{t("lead_reopen_review_result_label")}</legend>
        <div className="action-row">
          {["unpaid", "paid"].map((value) => (
            <label key={value} className="checkbox-inline text-sm">
              <input type="radio" name="reopen-review-result" value={value} checked={result === value} onChange={() => setResult(value)} />
              <span>{t(`lead_reopen_review_${value}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <FormField label={t("lead_reopen_review_reason_label")} htmlFor="lead-reopen-review-reason">
        <TextareaInput id="lead-reopen-review-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      {result === "unpaid" ? (
        <label className="checkbox-inline text-sm">
          <input id="lead-reopen-review-confirm" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>{t("lead_reopen_review_confirm_text")}</span>
        </label>
      ) : null}
      <div className="action-row">
        <Button id="lead-reopen-review-save-btn" variant="secondary" size="sm" disabled={busy || !ready}
          onClick={() => onSend(result, reason.trim())}>
          {t("lead_reopen_review_save_btn")}
        </Button>
      </div>
    </div>
  );
}

function ReopenForm({ lead, stages, busy, onSend, onCancel }: {
  lead: LeadDetail;
  stages: LeadStage[];
  busy: boolean;
  onSend: (target: string, reason: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const stage = stages.find((item) => item.key === target);
  return (
    <div>
      <FormField label={t("al_destination_stage")} htmlFor="lead-reopen-stage">
        <SelectInput id="lead-reopen-stage" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{t("al_choose_a_new_destination_stage")}</option>
          {stages.map((item) => <option key={item.key} value={item.key}>{labels.stage(item)}</option>)}
        </SelectInput>
      </FormField>
      <FormField label={t("al_reason_for_reopening")} htmlFor="lead-reopen-reason">
        <TextareaInput id="lead-reopen-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      {stage ? (
        <p className="text-sm">
          {t("al_reopen_q", { company: lead.company, stage: labels.stage(stage) })}
          {lead.commission == null ? "" : ` ${t("al_unpaid_excluded").trim()}`}
        </p>
      ) : null}
      <div className="action-row">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("al_keep_lead_closed")}</Button>
        <Button size="sm" disabled={busy || !stage || !validReason(reason)} onClick={() => onSend(target, reason.trim())}>
          {t("al_reopen_lead_2")}
        </Button>
      </div>
    </div>
  );
}
