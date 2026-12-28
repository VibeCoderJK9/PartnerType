import { useState } from "react";
import { Button, FormField, TextareaInput, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { isAmount, lengthOf, MAX_MESSAGE } from "../../../leads/model";
import { Check } from "../settings/shared";

interface FormProps {
  busy: boolean;
  onSend: (message: string) => void;
}

export function RejectForm({ busy, onSend }: FormProps) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const text = reason.trim();
  return (
    <div id="lead-reject-form" className="lead-decision">
      <FormField label={t("powod_odrzucenia")} htmlFor="lead-reject-reason">
        <TextareaInput id="lead-reject-reason" rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <Button id="lead-reject-confirm-btn" variant="danger" size="sm" disabled={busy || !text || lengthOf(text) > MAX_MESSAGE}
        onClick={() => onSend(text)}>
        {t("potwierdz_odrzucenie")}
      </Button>
    </div>
  );
}

/** The commission is counted from this value, so it is settled together with the win. */
export function WinForm({ busy, value, onSend }: { busy: boolean; value: number; onSend: (value: number) => void }) {
  const { t } = useI18n();
  const [final, setFinal] = useState(String(value));
  return (
    <div id="lead-win-form" className="lead-decision">
      <FormField label={t("al_final_value")} htmlFor="lead-win-value" hint={t("al_final_value_hint")}>
        <TextInput id="lead-win-value" type="number" min={0} step="any" autoFocus value={final} onChange={(e) => setFinal(e.target.value)} />
      </FormField>
      <Button id="lead-win-confirm-btn" variant="success" size="sm" disabled={busy || !isAmount(final)} onClick={() => onSend(Number(final))}>
        {t("pk_mark_as_won")}
      </Button>
    </div>
  );
}

const MISSING = ["firma", "pd_section_contact", "NIP", "leads_field_website", "leads_field_product_qty"] as const;

/** Builds one sentence for the partner from the ticked fields and an optional note. */
export function RequestInfoForm({ busy, onSend }: FormProps) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const name = (key: string) => (key === "NIP" ? key : t(key));
  const fields = MISSING.filter((key) => picked.includes(key)).map(name).join(", ");
  const extra = note.trim() ? `. ${note.trim()}` : "";
  const message = `${t("lead_info_request_prefix").trim()} ${fields || t("lead_info_request_default")}${extra}`;
  return (
    <div id="lead-more-info-form" className="lead-decision">
      <fieldset className="lead-fieldset">
        <legend className="form-label">{t("ktorych_danych_brakuje")}</legend>
        <div className="action-row">
          {MISSING.map((key) => (
            <Check key={key} label={name(key)} checked={picked.includes(key)}
              onChange={(on) => setPicked((prev) => (on ? [...prev, key] : prev.filter((item) => item !== key)))} />
          ))}
        </div>
      </fieldset>
      <FormField label={t("leads_optional_note")} htmlFor="lead-more-info-note">
        <TextareaInput id="lead-more-info-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
      <Button id="lead-more-info-confirm-btn" variant="secondary" size="sm" disabled={busy || lengthOf(message) > MAX_MESSAGE}
        onClick={() => onSend(message)}>
        {t("wyslij_prosbe")}
      </Button>
    </div>
  );
}
