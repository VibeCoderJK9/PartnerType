import { useRef, useState } from "react";
import type { Lead } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, FormField, TextareaInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { lengthOf, MAX_MESSAGE, messageOf, randomId } from "../../../leads/model";

interface BulkResult {
  ok?: { id: string }[];
  error?: { id: string; reason?: string }[];
}

/** One decision for every selected lead. The server answers for each lead on its own. */
export function BulkBar({ leads, onClear, onDone }: {
  leads: Lead[];
  onClear: () => void;
  onDone: () => Promise<boolean>;
}) {
  const { api } = useAuth();
  const { t, plural } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ summary: string; problems: string[] } | null>(null);
  // The same decision on the same version keeps its key, so repeating it after
  // a lost answer cannot apply it twice.
  const operations = useRef(new Map<string, string>());

  function operationFor(signature: string) {
    const id = operations.current.get(signature) ?? randomId();
    operations.current.set(signature, id);
    return id;
  }

  async function run(action: "accept" | "reject", message?: string) {
    setBusy(true);
    setResult(null);
    try {
      const items = leads.map((lead) => {
        const revision = Number(lead.revision ?? 0);
        return {
          id: lead.id,
          expected_revision: revision,
          operation_id: operationFor([action, lead.id, revision, message ?? ""].join("|")),
          ...(message ? { message } : {}),
        };
      });
      const data = await api.post<BulkResult>("/api/leads/bulk", { action, items });
      if (!Array.isArray(data.ok) || !Array.isArray(data.error)) throw new Error(t("bulk_bad_response"));
      const summary = t("bulk_summary", { saved: data.ok.length, failed: data.error.length, skipped: 0 });
      setResult({ summary, problems: data.error.map((item) => `${item.id}: ${item.reason || t("bulk_error")}`) });
      showToast(data.error.length ? "error" : "success", t(data.error.length ? "bulk_partial_save" : "toast_done"), summary);
      setRejecting(false);
      setReason("");
      onClear();
      if (!(await onDone())) showToast("error", t("bulk_error"), t("bulk_refresh_failed"));
    } catch (err) {
      showToast("error", t("bulk_error"), messageOf(err) || t("bulk_save_error"));
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    const rejected = leads.filter((lead) => lead.registration_status === "rejected").length;
    if (!rejected || (await ask({ text: t("bulk_accept_rejected", { count: rejected }), action: t("al_confirm") }))) await run("accept");
  }

  function reject() {
    const message = reason.trim();
    if (!message) setError(t("bulk_reason_required"));
    else if (lengthOf(message) > MAX_MESSAGE) setError(t("bulk_reason_length"));
    else void run("reject", message);
  }

  return (
    <>
      {result ? (
        <div id="bulk-result" className="callout-box" role="status">
          <p>{result.summary}</p>
          {result.problems.map((line) => <p key={line} className="text-sm">{line}</p>)}
        </div>
      ) : null}
      {leads.length ? (
        <div className="bulk-bar visible">
          <div className="bulk-bar-count"><span>{leads.length}</span><b>{plural(leads.length, "bulk_selected_noun")}</b></div>
          <button id="bulk-accept-btn" type="button" className="bulk-btn bulk-btn-accept" disabled={busy} onClick={() => void accept()}>
            {t("al_confirm")}
          </button>
          <button id="bulk-reject-btn" type="button" className="bulk-btn bulk-btn-reject" disabled={busy} onClick={() => setRejecting(true)}>
            {t("bulk_reject_selected")}
          </button>
          <button type="button" className="bulk-btn bulk-btn-clear" disabled={busy} onClick={onClear}>{t("wyczysc")}</button>
        </div>
      ) : null}
      <Modal id="bulk-reject-modal" size="sm" open={rejecting} title={t("bulk_reject_selected")} onClose={() => setRejecting(false)}>
        <FormField label={t("bulk_reject_reason")} htmlFor="bulk-reject-reason" error={error}>
          <TextareaInput id="bulk-reject-reason" rows={4} autoFocus value={reason} onChange={(e) => {
            setReason(e.target.value);
            setError("");
          }} />
        </FormField>
        <Button id="bulk-reject-confirm-btn" variant="danger" size="sm" disabled={busy} onClick={reject}>{t("potwierdz_odrzucenie")}</Button>
      </Modal>
    </>
  );
}
