import type { ReactNode } from "react";
import { Check as Accept, Info, RotateCcw, X } from "lucide-react";
import type { Lead, LeadStage } from "../../../api/types";
import { Button } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { RegistrationBadge, stageColor, useLeadLabels } from "../../../leads/labels";
import { isAwaiting } from "../../../leads/model";
import type { Decision } from "./useLeadWrite";

export interface Sort {
  sort: string;
  dir: "asc" | "desc";
}

const COLUMNS = [
  ["company", "klient"],
  ["partner_company", "partner"],
  ["created_at", "wiek_leada"],
  ["value", "wartosc_zamowienia"],
  ["commission", "wartosc_prowizji"],
  ["registration_status", "status"],
  ["status", "leads_funnel_position"],
] as const;

interface TableProps {
  leads: Lead[];
  stages: LeadStage[];
  sort: Sort;
  selected: string[];
  staff: boolean;
  busy: boolean;
  onSort: (key: string) => void;
  onSelect: (ids: string[]) => void;
  onOpen: (id: string) => void;
  onDecide: (lead: Lead, action: Decision) => void;
}

export function LeadsTable({ leads, stages, sort, selected, staff, busy, onSort, onSelect, onOpen, onDecide }: TableProps) {
  const { t } = useI18n();
  return (
    <div className="table-scroll">
      <table className="data-table data-table--sticky-actions">
        <thead>
          <tr>
            {staff ? (
              <th>
                <input id="select-all-cb" type="checkbox" className="row-check" aria-label={t("zaznacz_wszystkie")}
                  checked={leads.length > 0 && selected.length === leads.length}
                  onChange={(e) => onSelect(e.target.checked ? leads.map((lead) => lead.id) : [])} />
              </th>
            ) : null}
            {COLUMNS.map(([key, label]) => (
              <th key={key} aria-sort={sort.sort !== key ? "none" : sort.dir === "asc" ? "ascending" : "descending"}>
                <button type="button" className="table-sort-btn" onClick={() => onSort(key)}>
                  {t(label)}{sort.sort === key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                </button>
              </th>
            ))}
            <th>{t("akcje")}</th>
          </tr>
        </thead>
        <tbody id="leads-tbody">
          {leads.map((lead) => (
            <LeadRow key={lead.id} lead={lead} stages={stages} staff={staff} busy={busy} checked={selected.includes(lead.id)}
              onCheck={(on) => onSelect(on ? [...selected, lead.id] : selected.filter((id) => id !== lead.id))}
              onOpen={() => onOpen(lead.id)} onDecide={(action) => onDecide(lead, action)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LeadRow({ lead, stages, staff, busy, checked, onCheck, onOpen, onDecide }: {
  lead: Lead;
  stages: LeadStage[];
  staff: boolean;
  busy: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onOpen: () => void;
  onDecide: (action: Decision) => void;
}) {
  const { t, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const recorded = lead.commission != null;
  const note = [
    t(recorded ? "leads_commission_recorded_short" : "leads_commission_projected_short"),
    ...(lead.commission_override_pct == null ? [] : [t("leads_override_short", { rate: formatNumber(lead.commission_override_pct) })]),
  ].join(" · ");

  return (
    <tr className={`table-row-clickable ${checked ? "table-row-selected" : ""}`.trim()} onClick={(event) => {
      // Buttons and the checkbox in the row do their own job.
      if (!(event.target as Element).closest("button, input, a, label")) onOpen();
    }}>
      {staff ? (
        <td>
          <input type="checkbox" className="row-check" aria-label={`${lead.company || lead.client_name} (${lead.id})`} checked={checked}
            onChange={(e) => onCheck(e.target.checked)} />
        </td>
      ) : null}
      <td>
        <div className="cell-primary">{lead.company || lead.client_name}</div>
        <div className="text-xs text-tertiary">{lead.client_name}</div>
      </td>
      <td>{lead.partner_company || lead.partner_name || "—"}</td>
      <td title={labels.date(lead.created_at)}>{labels.age(lead.created_at)}</td>
      <td>{formatCurrency(lead.value)}</td>
      <td>
        <div>{formatCurrency((recorded ? lead.commission : lead.commission_projected) ?? 0)}</div>
        <div className="text-xs text-tertiary">{note}</div>
      </td>
      <td><RegistrationBadge lead={lead} /></td>
      <td><FunnelCell lead={lead} stages={stages} /></td>
      <td>
        <div className="row-actions">
          {staff ? <DecisionButtons lead={lead} busy={busy} onDecide={onDecide} /> : null}
          <Button variant="ghost" size="sm" onClick={onOpen}>{t("al_details")}</Button>
        </div>
      </td>
    </tr>
  );
}

/** The decisions open to the team on one submission, as small icon buttons. */
export function DecisionButtons({ lead, busy, onDecide }: {
  lead: Lead;
  busy: boolean;
  onDecide: (action: Decision) => void;
}) {
  const { t } = useI18n();
  const action = (name: Decision, label: string, tone: string, icon: ReactNode) => (
    <button type="button" className={`btn-row ${tone}`} title={t(label)} aria-label={t(label)} disabled={busy} onClick={() => onDecide(name)}>
      {icon}
    </button>
  );
  if (lead.registration_status === "rejected") {
    return action("undo_reject", "al_undo_reject", "btn-row-info", <RotateCcw size={14} aria-hidden="true" />);
  }
  if (!isAwaiting(lead)) return null;
  return (
    <>
      {action("accept", "al_confirm", "btn-row-accept", <Accept size={14} aria-hidden="true" />)}
      {action("reject", "al_reject_with_reason", "btn-row-reject", <X size={14} aria-hidden="true" />)}
      {lead.registration_status === "pending"
        ? action("request_info", "al_request_info", "btn-row-info", <Info size={14} aria-hidden="true" />) : null}
    </>
  );
}

/** Where the deal stands: before the sale, on step n of m, or closed. */
function FunnelCell({ lead, stages }: { lead: Lead; stages: LeadStage[] }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  if (!lead.status) return <span className="text-xs text-tertiary">{t("chart_before_funnel")}</span>;
  const stage = stages.find((item) => item.key === lead.status);
  if (!stage) return <span className="text-xs text-tertiary">{t("al_stage_unknown")}</span>;
  if (stage.is_terminal) {
    return (
      <div className="funnel-cell">
        <span className={`badge ${stage.kind === "win" ? "badge-success" : "badge-error"}`}>{labels.stage(stage)}</span>
        <span className="text-xs text-tertiary">{t("al_closed")}</span>
      </div>
    );
  }
  const steps = stages.filter((item) => !item.is_terminal);
  const position = steps.indexOf(stage) + 1;
  return (
    <div className="funnel-cell">
      <span className="text-sm">{labels.stage(stage)}</span>
      <span className="text-xs text-tertiary">{t("stage_progress_position", { position, total: steps.length })}</span>
      <div className="funnel-steps" aria-hidden="true">
        {steps.map((step, index) => (
          <span key={step.key} className="funnel-step" style={index < position ? { background: stageColor(stage) } : undefined} />
        ))}
      </div>
    </div>
  );
}
