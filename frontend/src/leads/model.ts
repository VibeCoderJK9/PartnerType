import type { Lead, LeadStage } from "../api/types";

export { serverDate } from "../i18n/serverDate";

export const REGISTRATION_STATUSES = ["pending", "needs_info", "accepted", "rejected"] as const;

/** Values stored on the lead; the visible names come from the locale files. */
export const SECTORS = [
  ["IT", "sector_it"],
  ["Produkcja", "sector_production"],
  ["Handel", "sector_commerce"],
  ["Finanse", "sector_finance"],
  ["Medycyna", "sector_medical"],
  ["Edukacja", "sector_education"],
  ["Logistyka", "sector_logistics"],
  ["Budownictwo", "sector_construction"],
  ["Inne", "sector_other"],
] as const;

export const MAX_MESSAGE = 4000;

/** Counted like the server counts, by character rather than UTF-16 unit. */
export const lengthOf = (text: string) => Array.from(text).length;

export const isAwaiting = (lead: Lead) =>
  lead.registration_status === "pending" || lead.registration_status === "needs_info";

/** The vendor asked for something and the partner has not answered yet. */
export const needsAnswer = (lead: Lead) =>
  lead.registration_status === "needs_info" && !lead.information_answered;

export const isAmount = (typed: string) => typed.trim() !== "" && Number(typed) >= 0;

/** A tax number the way the server keeps it: no "PL", spaces or dashes. Empty until it is whole. */
export function wholeNip(typed: string): string {
  const nip = typed.replace(/[\s-]/g, "").replace(/^PL/i, "");
  return /^\d{10}$/.test(nip) ? nip : "";
}

/** Active stages in the producer's order, with won and lost at the end. */
export function orderStages(stages: LeadStage[] | undefined): LeadStage[] {
  return (stages ?? [])
    .filter((stage) => stage.active)
    .sort((a, b) =>
      Number(Boolean(a.is_terminal)) - Number(Boolean(b.is_terminal)) || a.sort_order - b.sort_order || a.id - b.id);
}

/** Later sales stages, then the win. A closed lead has nowhere left to go. */
export function reachableStages(lead: Lead, stages: LeadStage[]): LeadStage[] {
  if (lead.registration_status !== "accepted") return [];
  const current = stages.find((stage) => stage.key === lead.status);
  if (current?.is_terminal) return [];
  return stages.filter((stage) =>
    stage.is_terminal ? stage.kind === "win" : !current || stage.sort_order > current.sort_order);
}

/**
 * The version a change was made against, plus a replay key. The key follows
 * from the lead, the action and that version, so a double click or a retry
 * after a lost answer is one operation to the server.
 */
export function envelope(lead: Lead, action: string) {
  const revision = Number(lead.revision ?? 0);
  return { expected_revision: revision, operation_id: `${action}-${lead.id}-${revision}` };
}

export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Whether a closed lead may be reopened, by the server's own rule. */
export function reopenState(lead: Lead): "eligible" | "paid" | "unknown" {
  if (lead.commission_paid_at || lead.settlement_status === "paid") return "paid";
  if (lead.settlement_status === "unpaid") return "eligible";
  const history = lead.commission != null || lead.won_at || lead.settlement_status != null
    || lead.settlement_reviewed_by != null || lead.settlement_reviewed_at;
  return history ? "unknown" : "eligible";
}

export const statusOf = (err: unknown) => Number((err as { status?: number } | null)?.status ?? 0);
export const codeOf = (err: unknown) => (err as { code?: string } | null)?.code;
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : "");
