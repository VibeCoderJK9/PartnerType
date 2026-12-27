import { useState } from "react";
import type { LeadField, Product } from "../api/types";
import { FormField, SelectInput, TextInput, TextareaInput } from "../components/FormControls";
import { useI18n } from "../i18n";
import { useLeadLabels } from "./labels";
import { LeadFieldInputs, readDraft, type FieldDraft } from "./LeadFieldInputs";
import { SECTORS } from "./model";

const EMPTY = {
  "client-name": "", company: "", email: "", phone: "", sector: "", nip: "", website: "",
  product: "", quantity: "", value: "", notes: "",
};
type FormKey = keyof typeof EMPTY;
const OPTIONAL: FormKey[] = ["phone", "sector", "notes"];

/** The one lead form: the partner submits it, the producer fills it in for a partner. */
export function useLeadForm() {
  const [form, setForm] = useState(EMPTY);
  const [answers, setAnswers] = useState<FieldDraft>({});
  const [missing, setMissing] = useState<string[]>([]);
  return {
    form,
    answers,
    missing,
    set: (key: FormKey, value: string) => {
      setForm((prev) => ({ ...prev, [key]: value }));
      setMissing((prev) => prev.filter((name) => name !== key));
    },
    answer: (id: string, value: string | boolean) => {
      setAnswers((prev) => ({ ...prev, [id]: value }));
      setMissing((prev) => prev.filter((name) => name !== id));
    },
    /** Puts in what was read elsewhere and marks what is still to be answered. */
    fill: (values: Partial<typeof EMPTY>, unanswered: FormKey[]) => {
      setForm({ ...EMPTY, ...values });
      setMissing(unanswered);
    },
    reset: () => {
      setForm(EMPTY);
      setAnswers({});
      setMissing([]);
    },
    /** The request body, or null once the unanswered fields are marked. */
    read: (fields: LeadField[]) => {
      const custom = readDraft(fields, answers);
      const empty = (Object.keys(EMPTY) as FormKey[]).filter((key) => !OPTIONAL.includes(key) && !form[key].trim());
      setMissing([...empty, ...custom.missing]);
      if (empty.length || custom.missing.length) return null;
      return {
        client_name: form["client-name"].trim(),
        client_email: form.email.trim(),
        client_phone: form.phone.trim(),
        company: form.company.trim(),
        value: Number(form.value),
        notes: form.notes.trim(),
        sector: form.sector,
        nip: form.nip.trim(),
        website: form.website.trim(),
        product_id: Number(form.product),
        quantity: Number(form.quantity),
        lead_field_values: custom.values,
      };
    },
  };
}

export type LeadFormState = ReturnType<typeof useLeadForm>;

export function LeadFormFields({ state, prefix, products, fields, onIdentityBlur }: {
  state: LeadFormState;
  prefix: string;
  products: Product[];
  fields: LeadField[];
  onIdentityBlur?: () => void;
}) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { form, missing } = state;
  const input = (key: FormKey) => ({
    id: `${prefix}-${key}`,
    value: form[key],
    "aria-invalid": missing.includes(key) || undefined,
    onChange: (e: { target: { value: string } }) => state.set(key, e.target.value),
  });
  const wrap = (key: FormKey, label: string, hint?: string) => ({
    htmlFor: `${prefix}-${key}`, label: t(label), required: !OPTIONAL.includes(key), hint,
  });
  return (
    <>
      <div className="lead-form-grid">
        <FormField {...wrap("client-name", "form_lead_client_name")}>
          <TextInput {...input("client-name")} maxLength={200} />
        </FormField>
        <FormField {...wrap("company", "form_lead_company")}>
          <TextInput {...input("company")} maxLength={200} />
        </FormField>
        <FormField {...wrap("email", "form_lead_client_email")}>
          <TextInput {...input("email")} type="email" />
        </FormField>
        <FormField {...wrap("phone", "form_lead_client_phone")}>
          <TextInput {...input("phone")} type="tel" maxLength={50} />
        </FormField>
        <FormField {...wrap("nip", "form_lead_nip", t("nip_10_cyfr_bez_myslnikow"))}>
          <TextInput {...input("nip")} inputMode="numeric" onBlur={onIdentityBlur} />
        </FormField>
        <FormField {...wrap("website", "form_lead_website", t("pt_website_hint"))}>
          <TextInput {...input("website")} onBlur={onIdentityBlur} />
        </FormField>
        <FormField {...wrap("product", "form_lead_product", products.length ? undefined : t("pt_vendor_no_products"))}>
          <SelectInput {...input("product")} disabled={!products.length}>
            <option value="">{t(products.length ? "pt_choose_product" : "pt_no_products")}</option>
            {products.map((product) => (
              <option key={product.id} value={String(product.id)}>{labels.own(product.name, product.name_en)}</option>
            ))}
          </SelectInput>
        </FormField>
        <FormField {...wrap("quantity", "form_lead_quantity")}>
          <TextInput {...input("quantity")} type="number" min={1} step={1} />
        </FormField>
        <FormField {...wrap("value", "form_lead_value")}>
          <TextInput {...input("value")} type="number" min={0} step="any" />
        </FormField>
        <FormField {...wrap("sector", "form_lead_sector")}>
          <SelectInput {...input("sector")}>
            <option value="">{t("sector_choose")}</option>
            {SECTORS.map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
          </SelectInput>
        </FormField>
      </div>
      <LeadFieldInputs fields={fields} draft={state.answers} missing={missing} idPrefix={`${prefix}-field`} onChange={state.answer} />
      <FormField {...wrap("notes", "lead_notes")}>
        <TextareaInput {...input("notes")} rows={3} maxLength={5000} />
      </FormField>
    </>
  );
}

/** Puts the cursor on the first field that still needs an answer. */
export function focusFirstInvalid(formId: string) {
  window.setTimeout(() => {
    document.getElementById(formId)?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, 0);
}
