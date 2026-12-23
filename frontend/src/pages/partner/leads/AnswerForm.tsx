import { useState } from "react";
import type { Lead } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextareaInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { envelope, lengthOf, MAX_MESSAGE, statusOf } from "../../../leads/model";

/** The partner's reply to a producer who asked for more information. */
export function AnswerForm({ lead, onSent, onConflict }: {
  lead: Lead;
  onSent: (lead: Lead) => void;
  onConflict: () => Promise<unknown>;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send() {
    const message = text.trim();
    if (!message || lengthOf(message) > MAX_MESSAGE) {
      setError(t(message ? "pld_field_character_limit_exceeded" : "pt_answer_required"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await api.post<{ lead: Lead }>(`/api/leads/${encodeURIComponent(lead.id)}/information`, {
        message, ...envelope(lead, "answer"),
      });
      showToast("success", t("pt_answer_sent"), t("pt_vendor_will_see"));
      setBusy(false);
      onSent(data.lead);
    } catch (err) {
      const conflict = statusOf(err) === 409;
      setError(t(conflict ? "pt_submission_changed" : "pt_answer_failed"));
      if (conflict) await onConflict();
      setBusy(false);
    }
  }

  return (
    <div>
      <FormField label={t("pk_answer_label")} htmlFor="answer-text" hint={t("pk_answer_hint")}>
        <TextareaInput id="answer-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
      </FormField>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
      <Button size="sm" disabled={busy} onClick={() => void send()}>{t("pk_answer_submit")}</Button>
    </div>
  );
}
