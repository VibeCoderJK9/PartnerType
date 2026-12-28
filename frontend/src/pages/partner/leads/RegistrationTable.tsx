import { useState } from "react";
import { whole } from "../../../company";
import type { Lead } from "../../../api/types";
import { DataTable, type Column } from "../../../components/DataTable";
import { Button, EmptyState, SelectInput, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { RegistrationBadge, useLeadLabels } from "../../../leads/labels";
import { needsAnswer, REGISTRATION_STATUSES } from "../../../leads/model";
import { CommissionNote } from "./CommissionNote";

/** What the partner has to do now; an answered request is the vendor's turn again. */
function nextStep(lead: Lead) {
  if (lead.registration_status === "rejected") return "pt_no_action";
  return needsAnswer(lead) ? "pt_supply_missing" : "pt_awaiting_vendor";
}

/** Submissions the producer has not accepted: waiting, sent back or refused. */
export function RegistrationTable({ leads, hasOthers, onOpen, onAnswer }: {
  leads: Lead[];
  hasOthers: boolean;
  onOpen: (id: string) => void;
  onAnswer: (id: string) => void;
}) {
  const { t, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");

  const wanted = search.trim().toLowerCase();
  const shown = leads.filter((lead) =>
    (!status || lead.registration_status === status)
    && [lead.client_name, lead.company, lead.id].some((text) => (text ?? "").toLowerCase().includes(wanted)));

  const columns: Column<Lead>[] = [
    {
      key: "client", className: "cell-client", header: t("klient_firma"), render: (lead) => (
        <>
          <div className="cell-primary">{whole(lead.company)}</div>
          <div className="text-xs text-tertiary">{lead.client_name} · {lead.id}</div>
          <Button size="sm" variant="secondary" onClick={() => onOpen(lead.id)}>{t("pt_lead_details")}</Button>
          {Number(lead.queue_position ?? 1) > 1 ? (
            <div>
              <span className="badge badge-warning">
                {t("pt_queue_position", { position: lead.queue_position, share: formatNumber(lead.queue_share ?? 0) })}
              </span>
            </div>
          ) : null}
        </>
      ),
    },
    { key: "date", header: t("data"), render: (lead) => labels.date(lead.created_at) },
    { key: "status", header: t("status"), render: (lead) => <RegistrationBadge lead={lead} /> },
    { key: "value", header: t("wartosc"), render: (lead) => formatCurrency(lead.value) },
    {
      key: "commission", header: t("prowizja"),
      render: (lead) => <CommissionNote lead={lead} lost={lead.registration_status === "rejected"} />,
    },
    { key: "updated", header: t("pt_last_change"), render: (lead) => labels.date(lead.updated_at || lead.created_at) },
    {
      key: "action", header: t("wymagane_dzialanie"), render: (lead) => (
        <>
          <div className="text-sm">{t(nextStep(lead))}</div>
          {needsAnswer(lead) ? (
            <Button size="sm" variant="secondary" onClick={() => onAnswer(lead.id)}>{t("pt_answer")}</Button>
          ) : null}
        </>
      ),
    },
  ];

  if (!leads.length) {
    return hasOthers ? (
      <EmptyState title={t("registration_none_pending_heading")} description={t("registration_none_pending_body")} />
    ) : (
      <EmptyState title={t("nie_masz_jeszcze_zadnych_leadow")} description={t("pt_leads_empty_hint")} />
    );
  }
  return (
    <>
      <div className="filter-bar">
        <TextInput id="leads-search" placeholder={t("search_leads")} aria-label={t("search_leads")} value={search}
          onChange={(e) => setSearch(e.target.value)} />
        <SelectInput id="filter-status" aria-label={t("status")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("all_statuses")}</option>
          {REGISTRATION_STATUSES.filter((name) => name !== "accepted").map((name) => (
            <option key={name} value={name}>{labels.registration(name)}</option>
          ))}
        </SelectInput>
      </div>
      <DataTable cards rows={shown} columns={columns} rowKey={(lead) => lead.id} tbodyId="leads-tbody"
        emptyText={t("leads_empty_filtered_title")} />
    </>
  );
}
