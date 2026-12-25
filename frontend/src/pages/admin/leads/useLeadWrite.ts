import { useCallback, useState } from "react";
import type { Lead, LeadDetail } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { envelope, messageOf, statusOf } from "../../../leads/model";

export type Decision = "accept" | "reject" | "undo_reject" | "request_info";

export const leadPath = (lead: Pick<Lead, "id">) => `/api/leads/${encodeURIComponent(lead.id)}`;

/**
 * Runs one write on one lead. On a conflict the lead is read again and the
 * write is left for a person to repeat, because they decided on older data.
 */
export function useLeadWrite(onLead: (lead: LeadDetail) => void) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (lead: Lead) => {
    try {
      const data = await api.get<{ lead: LeadDetail }>(leadPath(lead));
      onLead(data.lead);
    } catch {
      showToast("error", t("err_generic_title"), t("al_state_check_failed"));
    }
  }, [api, onLead, showToast, t]);

  const write = useCallback(async (lead: Lead, send: () => Promise<{ lead: LeadDetail }>, done: (saved: LeadDetail) => [string, string]) => {
    setBusy(true);
    try {
      const data = await send();
      onLead(data.lead);
      const [title, detail] = done(data.lead);
      showToast("success", title, detail);
      return true;
    } catch (err) {
      if (statusOf(err) === 409) {
        showToast("error", t("al_submission_changed"), messageOf(err) || t("al_someone_changed"));
        await refresh(lead);
      } else {
        showToast("error", t("al_save_failed"), messageOf(err));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }, [onLead, refresh, showToast, t]);

  const decide = useCallback((lead: Lead, action: Decision, message?: string) =>
    write(
      lead,
      () => api.post(`${leadPath(lead)}/registration`, { action, ...(message ? { message } : {}), ...envelope(lead, action) }),
      (saved) => {
        const name = `${saved.client_name} — ${saved.company}`;
        if (action === "accept") return [t("al_lead_accepted"), name];
        if (action === "reject") return [t("al_lead_rejected"), name];
        if (action === "undo_reject") return [t("al_rejection_undone"), t("al_back_for_decision", { name: saved.client_name })];
        return [t("al_request_sent"), name];
      },
    ), [api, t, write]);

  return { busy, write, decide, refresh };
}
