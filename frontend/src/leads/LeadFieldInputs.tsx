import type { LeadField, LeadFieldValue } from "../api/types";
import { FormField, TextInput, TextareaInput } from "../components/FormControls";
import { useLeadLabels } from "./labels";

/** What a person typed, by field id: text for text and numbers, a flag for yes/no. */
export type FieldDraft = Record<string, string | boolean>;

export function toDraft(answers: { field_id: number; value: LeadFieldValue }[] | undefined): FieldDraft {
  return Object.fromEntries(
    (answers ?? []).map(({ field_id, value }) => [field_id, typeof value === "boolean" ? value : String(value ?? "")]),
  );
}

/** Answers ready for the API. 0 and "no" are answers; only empty text is missing. */
export function readDraft(fields: LeadField[], draft: FieldDraft) {
  const values: Record<string, LeadFieldValue> = {};
  const missing: string[] = [];
  for (const field of fields) {
    const id = String(field.id);
    if (field.field_type === "checkbox") {
      values[id] = draft[id] === true;
      continue;
    }
    const text = String(draft[id] ?? "").trim();
    const parsed = field.field_type === "number" ? Number(text) : text;
    if (text === "" ? field.required : Number.isNaN(parsed)) missing.push(id);
    else if (text !== "") values[id] = parsed;
  }
  return { values, missing };
}

export function LeadFieldInputs({ fields, draft, onChange, missing = [], idPrefix = "lead-field", disabled }: {
  fields: LeadField[];
  draft: FieldDraft;
  onChange: (id: string, value: string | boolean) => void;
  missing?: string[];
  idPrefix?: string;
  disabled?: boolean;
}) {
  const labels = useLeadLabels();
  return (
    <>
      {fields.map((field) => {
        const key = String(field.id);
        const id = `${idPrefix}-${key}`;
        const common = { id, disabled, "aria-invalid": missing.includes(key) || undefined };
        const text = String(draft[key] ?? "");
        return (
          <FormField key={key} htmlFor={id} label={labels.own(field.label, field.label_en)} required={Boolean(field.required)}>
            {field.field_type === "checkbox" ? (
              <input {...common} type="checkbox" className="form-checkbox" checked={draft[key] === true}
                onChange={(e) => onChange(key, e.target.checked)} />
            ) : field.field_type === "number" ? (
              <TextInput {...common} type="number" step="any" value={text} onChange={(e) => onChange(key, e.target.value)} />
            ) : (
              <TextareaInput {...common} rows={3} maxLength={4000} value={text} onChange={(e) => onChange(key, e.target.value)} />
            )}
          </FormField>
        );
      })}
    </>
  );
}
