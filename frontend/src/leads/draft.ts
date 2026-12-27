import type { LeadFormState } from "./LeadForm";

/** A draft lead read from a partner's e-mail, as the list shows it. */
export interface LeadDraftRow {
  id: number;
  subject: string;
  received_at: string;
  client_name: string;
  company: string;
  missing: string[];
}

export interface LeadDraft {
  id: number;
  subject: string;
  body: string;
  fields: Record<string, string | number | null>;
  missing: string[];
  source: "ai" | "rules";
  attachments: number;
  received_at: string;
}

/** What the server calls a field: the form's own name for it and its label. */
const FIELDS: Record<string, [keyof LeadFormState["form"], string]> = {
  client_name: ["client-name", "form_lead_client_name"],
  company: ["company", "form_lead_company"],
  client_email: ["email", "form_lead_client_email"],
  client_phone: ["phone", "form_lead_client_phone"],
  nip: ["nip", "form_lead_nip"],
  website: ["website", "form_lead_website"],
  product_id: ["product", "form_lead_product"],
  quantity: ["quantity", "form_lead_quantity"],
  value: ["value", "form_lead_value"],
  notes: ["notes", "lead_notes"],
};

export function formValues(draft: LeadDraft): Partial<LeadFormState["form"]> {
  return Object.fromEntries(
    Object.entries(FIELDS).map(([name, [key]]) => [key, String(draft.fields[name] ?? "")]),
  );
}

export const formKeys = (names: string[]) => names.flatMap((name) => (FIELDS[name] ? [FIELDS[name][0]] : []));
export const labelKeys = (names: string[]) => names.flatMap((name) => (FIELDS[name] ? [FIELDS[name][1]] : []));
