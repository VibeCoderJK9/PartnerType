import { useState, type ReactNode } from "react";
import type { LeadField, Product } from "../api/types";
import { FormField, SelectInput, TextInput, TextareaInput } from "../components/FormControls";
import { Fold } from "../components/RowList";
import { useI18n } from "../i18n";
import { useLeadLabels } from "./labels";
import { LeadFieldInputs, readDraft, type FieldDraft } from "./LeadFieldInputs";
import { SECTORS } from "./model";

const EMPTY = {
  "client-name": "", company: "", email: "", phone: "", sector: "", nip: "", website: "",
  product: "", quantity: "", value: "", notes: "",
};
type FormKey = keyof typeof EMPTY;

/** Where the producer put an optional field. A hidden one is not collected. */
export type Place = "required" | "start" | "details" | "hidden";
export type Places = Partial<Record<string, Place>>;

/** The fields whose place the producer decides, under the server's names. */
const MOVABLE = { phone: "client_phone", website: "website", quantity: "quantity", sector: "sector", notes: "notes" } as const;
type MovableKey = keyof typeof MOVABLE;
const MOVABLE_KEYS = Object.keys(MOVABLE) as MovableKey[];

const placeOf = (key: FormKey, places: Places): Place =>
  key in MOVABLE ? places[MOVABLE[key as MovableKey]] ?? "details" : "required";

/** The one lead form: the partner submits it, the producer fills it in for a partner. */
export function useLeadForm() {
  const [form, setForm] = useState(EMPTY);
  const [answers, setAnswers] = useState<FieldDraft>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [prefilled, setPrefilled] = useState(false);
  return {
    form,
    answers,
    missing,
    /** The details stand open when something was put into them for the person. */
    prefilled,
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
      setPrefilled(MOVABLE_KEYS.some((key) => values[key]));
    },
    reset: () => {
      setForm(EMPTY);
      setAnswers({});
      setMissing([]);
      setPrefilled(false);
    },
    /** The request body, or null once the unanswered fields are marked. */
    read: (fields: LeadField[], places: Places) => {
      const custom = readDraft(fields, answers);
      const empty = (Object.keys(EMPTY) as FormKey[]).filter((key) => placeOf(key, places) === "required" && !form[key].trim());
      setMissing([...empty, ...custom.missing]);
      if (empty.length || custom.missing.length) return null;
      const optional = MOVABLE_KEYS
        .filter((key) => placeOf(key, places) !== "hidden" && (key !== "quantity" || form.quantity.trim()))
        .map((key) => [MOVABLE[key], key === "quantity" ? Number(form.quantity) : form[key].trim()]);
      return {
        client_name: form["client-name"].trim(),
        client_email: form.email.trim(),
        company: form.company.trim(),
        value: Number(form.value),
        nip: form.nip.trim(),
        product_id: Number(form.product),
        ...Object.fromEntries(optional),
        lead_field_values: custom.values,
      };
    },
  };
}

export type LeadFormState = ReturnType<typeof useLeadForm>;

/** What every submission needs, and the rest where the producer put it. */
export function LeadFormFields({ state, prefix, products, fields, places, onIdentityBlur }: {
  state: LeadFormState;
  prefix: string;
  products: Product[];
  fields: LeadField[];
  places: Places;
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
    htmlFor: `${prefix}-${key}`, label: t(label), required: placeOf(key, places) === "required", hint,
  });

  const optional: Record<Exclude<MovableKey, "notes">, ReactNode> = {
    phone: (
      <FormField key="phone" {...wrap("phone", "form_lead_client_phone")}>
        <TextInput {...input("phone")} type="tel" maxLength={50} />
      </FormField>
    ),
    website: (
      <FormField key="website" {...wrap("website", "form_lead_website", t("pt_website_hint"))}>
        <TextInput {...input("website")} onBlur={onIdentityBlur} />
      </FormField>
    ),
    quantity: (
      <FormField key="quantity" {...wrap("quantity", "form_lead_quantity")}>
        <TextInput {...input("quantity")} type="number" min={1} step={1} />
      </FormField>
    ),
    sector: (
      <FormField key="sector" {...wrap("sector", "form_lead_sector")}>
        <SelectInput {...input("sector")}>
          <option value="">{t("sector_choose")}</option>
          {SECTORS.map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
        </SelectInput>
      </FormField>
    ),
  };
  const inDetails = (key: MovableKey) => placeOf(key, places) === "details";
  const atStart = (key: MovableKey) => ["required", "start"].includes(placeOf(key, places));
  const those = (stands: (key: MovableKey) => boolean) =>
    (Object.keys(optional) as (keyof typeof optional)[]).filter(stands).map((key) => optional[key]);
  const questions = (list: LeadField[]) => (
    <LeadFieldInputs fields={list} draft={state.answers} missing={missing} idPrefix={`${prefix}-field`} onChange={state.answer} />
  );
  const notes = (
    <FormField {...wrap("notes", "lead_notes")}>
      <TextareaInput {...input("notes")} rows={3} maxLength={5000} />
    </FormField>
  );
  const extra = fields.filter((field) => !field.required);

  return (
    <>
      <div className="lead-form-grid">
        <FormField {...wrap("company", "form_lead_company")}>
          <TextInput {...input("company")} maxLength={200} />
        </FormField>
        <FormField {...wrap("nip", "form_lead_nip", t("nip_10_cyfr_bez_myslnikow"))}>
          <TextInput {...input("nip")} inputMode="numeric" onBlur={onIdentityBlur} />
        </FormField>
        <FormField {...wrap("client-name", "form_lead_client_name")}>
          <TextInput {...input("client-name")} maxLength={200} />
        </FormField>
        <FormField {...wrap("email", "form_lead_client_email")}>
          <TextInput {...input("email")} type="email" />
        </FormField>
        <FormField {...wrap("product", "form_lead_product", products.length ? undefined : t("pt_vendor_no_products"))}>
          <SelectInput {...input("product")} disabled={!products.length}>
            <option value="">{t(products.length ? "pt_choose_product" : "pt_no_products")}</option>
            {products.map((product) => (
              <option key={product.id} value={String(product.id)}>{labels.own(product.name, product.name_en)}</option>
            ))}
          </SelectInput>
        </FormField>
        <FormField {...wrap("value", "form_lead_value")}>
          <TextInput {...input("value")} type="number" min={0} step="any" />
        </FormField>
        {those(atStart)}
      </div>
      {questions(fields.filter((field) => field.required))}
      {atStart("notes") ? notes : null}
      {extra.length || MOVABLE_KEYS.some(inDetails) ? (
        <Fold id={`${prefix}-details`} name={t("lead_add_details")} open={state.prefilled}>
          <div className="lead-form-grid">{those(inDetails)}</div>
          {questions(extra)}
          {inDetails("notes") ? notes : null}
        </Fold>
      ) : null}
    </>
  );
}

/** Puts the cursor on the first field that still needs an answer. */
export function focusFirstInvalid(formId: string) {
  window.setTimeout(() => {
    document.getElementById(formId)?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, 0);
}
