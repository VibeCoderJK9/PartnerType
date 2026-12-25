import { useCallback, useRef, type ReactNode } from "react";
import type { LeadDetail, LeadFieldValue } from "../api/types";
import { useI18n } from "../i18n";
import { useLeadLabels } from "./labels";
import { randomId } from "./model";

export function DetailSection({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section className="detail-section" id={id}>
      <h3 className="detail-section-title">{title}</h3>
      {children}
    </section>
  );
}

/** Label and value pairs. Empty values say so instead of leaving a gap. */
export function DetailGrid({ rows }: { rows: { label: string; value: ReactNode; id?: string }[] }) {
  const { t } = useI18n();
  return (
    <dl className="detail-grid">
      {rows.map((row) => (
        <div key={row.label} className="detail-pair">
          <dt className="detail-dt">{row.label}</dt>
          <dd className="detail-dd" id={row.id}>
            {row.value === null || row.value === undefined || row.value === "" ? t("pld_not_provided") : row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Answers to the producer's questions, retired questions included. */
export function useAnswerRows(lead: LeadDetail, hidden: number[] = []) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  const shown = (value: LeadFieldValue | undefined) =>
    typeof value === "boolean" ? t(value ? "pld_yes" : "pld_no") : value ?? null;
  const answers = new Map((lead.field_values ?? []).map((answer) => [answer.field_id, answer.value]));
  return (lead.field_schema ?? [])
    .filter((field) => !hidden.includes(field.id) && (field.active || answers.has(field.id)))
    .map((field) => ({ label: labels.own(field.label, field.label_en), value: shown(answers.get(field.id)) }));
}

/** A replay key that lasts as long as the same data is being sent. */
export function useOperationId() {
  const last = useRef<{ signature: string; id: string } | null>(null);
  const idFor = useCallback((data: unknown) => {
    const signature = JSON.stringify(data);
    if (last.current?.signature !== signature) last.current = { signature, id: randomId() };
    return last.current.id;
  }, []);
  const forget = useCallback(() => {
    last.current = null;
  }, []);
  return { idFor, forget };
}
