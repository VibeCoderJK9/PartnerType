import { useCallback, useEffect, useState } from "react";
import type { Lead, LeadField, LeadStage, Product, User } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, SelectInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useOperationId } from "../../../leads/detail";
import { useLeadLabels } from "../../../leads/labels";
import { focusFirstInvalid, LeadFormFields, useLeadForm, type Places } from "../../../leads/LeadForm";
import { codeOf, messageOf, statusOf } from "../../../leads/model";

interface Options {
  partners: User[];
  products: Product[];
  fields: LeadField[];
  places: Places;
  version: string | null;
}

const NO_OPTIONS: Options = { partners: [], products: [], fields: [], places: {}, version: null };

/** The producer enters a lead for a partner and accepts it in one step. */
export function AssignLead({ open, stages, onClose, onAssigned }: {
  open: boolean;
  stages: LeadStage[];
  onClose: () => void;
  onAssigned: () => void;
}) {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();
  const { showToast } = useToast();
  const labels = useLeadLabels();
  const state = useLeadForm();
  const operation = useOperationId();
  const [options, setOptions] = useState(NO_OPTIONS);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [partnerMissing, setPartnerMissing] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setReady(false);
    try {
      const [partners, products, fields] = await Promise.all([
        api.get<{ partners?: User[] }>("/api/partners"),
        api.get<{ products?: Product[] }>("/api/products"),
        api.get<{ fields?: LeadField[]; version?: string; standard?: Places }>("/api/lead-fields"),
      ]);
      setOptions({
        partners: (partners.partners ?? []).filter((partner) => partner.active === undefined || Boolean(partner.active)),
        products: (products.products ?? []).filter((product) => product.active && product.offered),
        fields: (fields.fields ?? []).filter((field) => field.active),
        places: fields.standard ?? {},
        version: fields.version ?? null,
      });
      setProblem("");
      setReady(true);
    } catch {
      setProblem(t("al_form_load_failed"));
    }
  }, [api, t]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const firstStage = stages.find((stage) => !stage.is_terminal);
  let blocker = "";
  if (ready) {
    if (options.version === null) blocker = t("al_no_schema_version");
    else if (!options.partners.length) blocker = t("al_no_active_partner");
    else if (!options.products.length) blocker = t("al_no_offered_product");
    else if (!firstStage) blocker = t("al_no_active_stage");
  }
  const message = problem || blocker;
  const partner = options.partners.find((item) => String(item.id) === partnerId);

  /** What was typed is always kept; each refusal decides what happens next. */
  async function recover(err: unknown) {
    const status = statusOf(err);
    const code = codeOf(err) ?? "";
    if (status === 0) {
      showToast("error", t("al_no_connection"), t("al_not_sent"));
    } else if (status >= 500) {
      setReady(false);
      setProblem(t("al_creation_unknown"));
      showToast("error", t("al_unknown_save_result"), t("al_check_list_first"));
    } else if (status === 409 && (code === "stale_lead_fields" || code === "stale_revision")) {
      showToast("error", t("al_form_changed"), t("al_questions_changed"));
      await load();
    } else if (status === 409) {
      operation.forget();
      showToast("error", t("al_operation_conflict"), t("al_write_mismatch"));
      await load();
    } else if (status === 403 || status === 404) {
      operation.forget();
      showToast("error", t(status === 403 ? "al_forbidden" : "al_not_found"), t(status === 403 ? "al_lost_access" : "al_gone"));
      await load();
    } else {
      showToast("error", t("al_save_failed"), `${messageOf(err)} ${t("al_data_kept")}`.trim());
    }
  }

  async function submit() {
    const form = state.read(options.fields, options.places);
    setPartnerMissing(!partner);
    if (!form || !partner) {
      showToast("error", t("al_fill_required"), t("al_fill_starred"));
      focusFirstInvalid("assign-lead-form");
      return;
    }
    const body = { ...form, partner_id: partner.id, confirm_accept: true };
    setSaving(true);
    try {
      const data = await api.post<{ lead: Lead }>("/api/leads/assign", {
        ...body, schema_revision: options.version, operation_id: operation.idFor(body),
      });
      operation.forget();
      state.reset();
      setPartnerId("");
      showToast("success", t("al_lead_assigned"), `${data.lead.company} (${data.lead.id})`);
      onClose();
      onAssigned();
    } catch (err) {
      await recover(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal id="assign-lead-modal" size="lg" open={open} title={t("assign_modal_title")} onClose={onClose} footer={(
      <>
        <Button variant="ghost" onClick={onClose}>{t("assign_cancel_btn")}</Button>
        <Button id="assign-submit-btn" disabled={saving || !ready || Boolean(message)} aria-busy={saving} onClick={() => void submit()}>
          {t("assign_submit_btn")}
        </Button>
      </>
    )}>
      <p className="text-sm text-tertiary">{t("assign_modal_subtitle")}</p>
      {message ? (
        <div className="callout-box" role="alert">
          <p>{message}</p>
          <Button id="assign-retry-btn" variant="secondary" size="sm" onClick={() => void load()}>{t("assign_retry_btn")}</Button>
        </div>
      ) : null}
      {!ready && !message ? <p className="text-sm text-tertiary" role="status">{t("assign_loading")}</p> : null}
      <form id="assign-lead-form" noValidate onSubmit={(event) => event.preventDefault()}>
        <FormField label={t("partner")} htmlFor="assign-partner" required>
          <SelectInput id="assign-partner" value={partnerId} aria-invalid={partnerMissing || undefined} onChange={(e) => {
            setPartnerId(e.target.value);
            setPartnerMissing(false);
          }}>
            <option value="">{t("al_choose_partner")}</option>
            {options.partners.map((item) => (
              <option key={item.id} value={String(item.id)}>{item.company ? `${item.company} (${item.name})` : item.name}</option>
            ))}
          </SelectInput>
        </FormField>
        <LeadFormFields state={state} prefix="assign" products={options.products} fields={options.fields} places={options.places} />
      </form>
      <DetailSummary rows={[
        [t("assign_summary_company"), state.form.company.trim()],
        [t("assign_summary_partner"), partner ? partner.company || partner.name : ""],
        [t("assign_summary_stage"), firstStage ? labels.stage(firstStage) : ""],
        [t("assign_summary_value"), state.form.value.trim() ? formatCurrency(Number(state.form.value)) : t("assign_value_missing")],
      ]} heading={t("assign_summary_heading")} />
    </Modal>
  );
}

function DetailSummary({ heading, rows }: { heading: string; rows: [string, string][] }) {
  return (
    <div className="callout-box text-sm">
      <div className="form-label">{heading}</div>
      {rows.map(([label, value]) => <div key={label}>{label}: <strong>{value || "—"}</strong></div>)}
    </div>
  );
}
