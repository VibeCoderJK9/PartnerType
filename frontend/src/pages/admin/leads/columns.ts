import { useState } from "react";
import { readStoredPreference, writeStoredPreference } from "../../../i18n";

/**
 * What the table of leads can show besides the client, in this order. `sort`
 * is the name the server sorts by; `initial` columns show until a person
 * chooses their own.
 */
export const LEAD_COLUMNS = [
  { id: "partner", label: "col_partner", sort: "partner_company", initial: true },
  { id: "product", label: "leads_product", initial: true },
  { id: "value", label: "col_value", sort: "value", initial: true },
  { id: "commission", label: "wartosc_prowizji", sort: "commission" },
  { id: "status", label: "status", sort: "registration_status", initial: true },
  { id: "stage", label: "leads_funnel_position", sort: "status" },
  { id: "waiting", label: "leads_waiting", sort: "created_at", initial: true },
  { id: "created", label: "leads_registered_on", sort: "created_at" },
  { id: "updated", label: "pt_last_change" },
  { id: "contact", label: "pd_section_contact" },
  { id: "sector", label: "branza" },
  { id: "nip", label: "form_lead_nip" },
] as const satisfies readonly { id: string; label: string; sort?: string; initial?: true }[];

export type LeadColumn = (typeof LEAD_COLUMNS)[number]["id"];

const INITIAL: LeadColumn[] = LEAD_COLUMNS.filter((column) => "initial" in column).map((column) => column.id);

function readColumns(key: string): LeadColumn[] {
  const kept = readStoredPreference(key, "").split(",");
  const known = LEAD_COLUMNS.map((column) => column.id).filter((id) => kept.includes(id));
  return known.length ? known : INITIAL;
}

/** The columns one person sees, kept in their browser. */
export function useLeadColumns(userId: number | string | undefined) {
  const key = `ph_leads_columns_${userId ?? ""}`;
  const [state, setState] = useState(() => ({ key, chosen: readColumns(key) }));
  // The person is known a moment after the page opens.
  if (state.key !== key) setState({ key, chosen: readColumns(key) });
  const { chosen } = state;
  function choose(next: LeadColumn[]) {
    setState({ key, chosen: next });
    writeStoredPreference(key, next.join(","));
  }
  return {
    chosen,
    toggle: (id: LeadColumn) => choose(chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id]),
    restore: () => choose(INITIAL),
  };
}
