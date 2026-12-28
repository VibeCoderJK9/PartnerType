import { whole } from "../../../company";
import type { Lead, LeadStage } from "../../../api/types";
import { Button } from "../../../components/FormControls";
import { PopMenu } from "../../../components/PopMenu";
import { useI18n } from "../../../i18n";
import { RegistrationBadge, stageColor, useLeadLabels } from "../../../leads/labels";
import { isAwaiting, SECTORS } from "../../../leads/model";
import { LEAD_COLUMNS, type LeadColumn } from "./columns";
import type { Decision } from "./useLeadWrite";

export interface Sort {
  sort: string;
  dir: "asc" | "desc";
}

interface TableProps {
  leads: Lead[];
  stages: LeadStage[];
  columns: LeadColumn[];
  sort: Sort;
  selected: string[];
  staff: boolean;
  busy: boolean;
  onSort: (key: string) => void;
  onSelect: (ids: string[]) => void;
  onOpen: (id: string) => void;
  onDecide: (lead: Lead, action: Decision) => void;
}

export function LeadsTable({
  leads, stages, columns, sort, selected, staff, busy, onSort, onSelect, onOpen, onDecide,
}: TableProps) {
  const { t } = useI18n();
  const shown = LEAD_COLUMNS.filter((column) => columns.includes(column.id));
  const heading = (label: string, key?: string, className?: string) => (
    <th
      className={className}
      key={label}
      aria-sort={!key ? undefined : sort.sort !== key ? "none" : sort.dir === "asc" ? "ascending" : "descending"}
    >
      {key ? (
        <button type="button" className="table-sort-btn" onClick={() => onSort(key)}>
          {t(label)}
          {sort.sort === key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
        </button>
      ) : (
        t(label)
      )}
    </th>
  );

  return (
    <div className="table-scroll table-cards">
      <table className="data-table card-table">
        <thead>
          <tr>
            {staff ? (
              <th className="cell-check" data-label={t("zaznacz_wszystkie")}>
                <input
                  id="select-all-cb"
                  type="checkbox"
                  className="row-check"
                  aria-label={t("zaznacz_wszystkie")}
                  checked={leads.length > 0 && selected.length === leads.length}
                  onChange={(e) => onSelect(e.target.checked ? leads.map((lead) => lead.id) : [])}
                />
              </th>
            ) : null}
            {heading("klient", "company", "cell-client")}
            {shown.map((column) => heading(column.label, "sort" in column ? column.sort : undefined))}
            {staff ? <th className="cell-actions">{t("akcje")}</th> : null}
          </tr>
        </thead>
        <tbody id="leads-tbody">
          {leads.map((lead) => {
            const checked = selected.includes(lead.id);
            return (
              <tr
                key={lead.id}
                className={`table-row-clickable ${checked ? "table-row-selected" : ""}`.trim()}
                onClick={(event) => {
                  // Buttons and the checkbox in the row do their own job.
                  if (!(event.target as Element).closest("button, input, a, label")) onOpen(lead.id);
                }}
              >
                {staff ? (
                  <td className="cell-check">
                    <input
                      type="checkbox"
                      className="row-check"
                      aria-label={`${lead.company || lead.client_name} (${lead.id})`}
                      checked={checked}
                      onChange={(e) =>
                        onSelect(e.target.checked ? [...selected, lead.id] : selected.filter((id) => id !== lead.id))}
                    />
                  </td>
                ) : null}
                <td className="cell-client">
                  <button type="button" className="cell-open" onClick={() => onOpen(lead.id)}>
                    {whole(lead.company || lead.client_name)}
                  </button>
                  <div className="text-xs text-tertiary">{lead.client_name}</div>
                </td>
                {shown.map((column) => (
                  <td key={column.id} data-label={t(column.label)}>
                    <LeadCell column={column.id} lead={lead} stages={stages} columns={columns} />
                  </td>
                ))}
                {staff ? (
                  <td className="cell-actions">
                    <div className="row-actions">
                      <DecisionButtons lead={lead} busy={busy} onDecide={(action) => onDecide(lead, action)} />
                    </div>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LeadCell({ column, lead, stages, columns }: {
  column: LeadColumn;
  lead: Lead;
  stages: LeadStage[];
  columns: LeadColumn[];
}) {
  const { lang, t, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const recorded = lead.commission != null;
  const amount = formatCurrency((recorded ? lead.commission : lead.commission_projected) ?? 0);
  const closed = lead.registration_status === "rejected" || stages.find((stage) => stage.key === lead.status)?.kind === "lose";
  const nothing = !recorded && closed;
  const agreed = lead.commission_override_pct == null
    ? []
    : [t("leads_override_short", { rate: formatNumber(lead.commission_override_pct) })];

  switch (column) {
    case "partner":
      return whole(lead.partner_company || lead.partner_name || "—");
    case "product":
      return (lang === "en" && lead.product_en) || lead.product || "—";
    case "value":
      return (
        <>
          <div className="cell-primary nowrap">{formatCurrency(lead.value)}</div>
          {nothing || columns.includes("commission") ? null : (
            <div className="text-xs text-tertiary nowrap">
              {[t(recorded ? "leads_commission_under" : "leads_forecast_under", { amount }), ...agreed].join(" · ")}
            </div>
          )}
        </>
      );
    case "commission":
      return nothing ? "—" : (
        <>
          <div className="nowrap">{amount}</div>
          <div className="text-xs text-tertiary">
            {[t(recorded ? "leads_commission_recorded_short" : "leads_commission_projected_short"), ...agreed].join(" · ")}
          </div>
        </>
      );
    case "status":
      return columns.includes("stage") || lead.registration_status !== "accepted"
        ? <RegistrationBadge lead={lead} />
        : <Stage lead={lead} stages={stages} />;
    case "stage":
      return <Stage lead={lead} stages={stages} steps />;
    case "waiting":
      return isAwaiting(lead) ? <span className="nowrap">{labels.age(lead.created_at)}</span> : "—";
    case "created":
      return <span className="nowrap">{labels.date(lead.created_at)}</span>;
    case "updated":
      return <span className="nowrap">{labels.date(lead.updated_at)}</span>;
    case "contact":
      return (
        <>
          <div>{lead.client_email || "—"}</div>
          {lead.client_phone ? <div className="text-xs text-tertiary nowrap">{lead.client_phone}</div> : null}
        </>
      );
    case "sector": {
      const known = SECTORS.find(([value]) => value === lead.sector);
      return known ? t(known[1]) : lead.sector || "—";
    }
    case "nip":
      return lead.nip || "—";
  }
}

/** The decisions open to the team on one submission: accepting it, and the rest behind "More". */
export function DecisionButtons({ lead, busy, onDecide }: {
  lead: Lead;
  busy: boolean;
  onDecide: (action: Decision) => void;
}) {
  const { t } = useI18n();
  const awaiting = isAwaiting(lead);
  const rest: [Decision, string][] = [
    ...(awaiting ? [["reject", "al_reject_with_reason"] as [Decision, string]] : []),
    ...(lead.registration_status === "pending" ? [["request_info", "al_request_info"] as [Decision, string]] : []),
    ...(lead.registration_status === "rejected" ? [["undo_reject", "al_undo_reject"] as [Decision, string]] : []),
  ];
  if (!rest.length) return null;
  return (
    <>
      {awaiting ? (
        <Button size="sm" disabled={busy} onClick={() => onDecide("accept")}>
          {t("al_confirm")}
        </Button>
      ) : null}
      <PopMenu label={t("row_more")} disabled={busy}>
        {(close) =>
          rest.map(([action, label]) => (
            <button
              key={action}
              type="button"
              className="pop-item"
              onClick={() => {
                close();
                onDecide(action);
              }}
            >
              {t(label)}
            </button>
          ))}
      </PopMenu>
    </>
  );
}

/** Where the deal stands: before the sale, on step n of m, or closed. */
function Stage({ lead, stages, steps: drawn }: { lead: Lead; stages: LeadStage[]; steps?: boolean }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  if (!lead.status) return <span className="text-xs text-tertiary">{t("chart_before_funnel")}</span>;
  const stage = stages.find((item) => item.key === lead.status);
  if (!stage) return <span className="text-xs text-tertiary">{t("al_stage_unknown")}</span>;
  if (stage.is_terminal) {
    return <span className={`badge ${stage.kind === "win" ? "badge-success" : "badge-error"}`}>{labels.stage(stage)}</span>;
  }
  const steps = stages.filter((item) => !item.is_terminal);
  const position = steps.indexOf(stage) + 1;
  return (
    <div className="funnel-cell">
      <span className="text-sm">{labels.stage(stage)}</span>
      <span className="text-xs text-tertiary">{t("stage_progress_position", { position, total: steps.length })}</span>
      {drawn ? (
        <div className="funnel-steps" aria-hidden="true">
          {steps.map((step, index) => (
            <span key={step.key} className="funnel-step" style={index < position ? { background: stageColor(stage) } : undefined} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
