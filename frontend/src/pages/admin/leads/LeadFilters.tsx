import { useState, type ReactNode } from "react";
import type { User } from "../../../api/types";
import { Button, SelectInput, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { REGISTRATION_STATUSES } from "../../../leads/model";
import { Check } from "../settings/shared";

export const NO_FILTERS = {
  q: "", registration_status: "", partner_id: "", date_from: "", date_to: "", min_value: "", overdue: "",
};
export type Filters = typeof NO_FILTERS;

export function LeadFilters({ filters, partners, onChange, children }: {
  filters: Filters;
  /** Null for a viewer who may not read the list of partners. */
  partners: User[] | null;
  onChange: (patch: Partial<Filters>) => void;
  /** Stands after the buttons of the bar. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  const [open, setOpen] = useState(Boolean(filters.overdue));
  const active = Object.values(filters).some(Boolean);

  return (
    <>
      <div className="filter-bar">
        <TextInput id="leads-search" aria-label={t("search_leads")} placeholder={t("search_leads")} value={filters.q}
          onChange={(e) => onChange({ q: e.target.value })} />
        <SelectInput id="filter-status" aria-label={t("status")} value={filters.registration_status}
          onChange={(e) => onChange({ registration_status: e.target.value })}>
          <option value="">{t("all_statuses")}</option>
          {REGISTRATION_STATUSES.map((status) => <option key={status} value={status}>{labels.registration(status)}</option>)}
        </SelectInput>
        {partners ? <SelectInput id="filter-partner" aria-label={t("partner")} value={filters.partner_id}
          onChange={(e) => onChange({ partner_id: e.target.value })}>
          <option value="">{t("all_partners")}</option>
          {partners.map((partner) => (
            <option key={partner.id} value={String(partner.id)}>{partner.company || partner.name}</option>
          ))}
        </SelectInput> : null}
        <Button variant="secondary" size="sm" aria-expanded={open} aria-controls="filter-panel" onClick={() => setOpen(!open)}>
          {t("filters_toggle")}
        </Button>
        {active || open ? (
          <Button id="filter-clear-btn" variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>{t("wyczysc_filtry")}</Button>
        ) : null}
        {children}
      </div>
      <div id="filter-panel" className={`filter-panel ${open ? "open" : ""}`.trim()}>
        <div className="filter-group">
          <label className="filter-label" htmlFor="filter-date-from">{t("data_od")}</label>
          <TextInput id="filter-date-from" type="date" value={filters.date_from} onChange={(e) => onChange({ date_from: e.target.value })} />
        </div>
        <div className="filter-group">
          <label className="filter-label" htmlFor="filter-date-to">{t("data_do")}</label>
          <TextInput id="filter-date-to" type="date" value={filters.date_to} onChange={(e) => onChange({ date_to: e.target.value })} />
        </div>
        <div className="filter-group">
          <label className="filter-label" htmlFor="filter-value">{t("minimalna_wartosc")}</label>
          <TextInput id="filter-value" type="number" min={0} step={1000} value={filters.min_value}
            onChange={(e) => onChange({ min_value: e.target.value })} />
        </div>
        <div className="filter-group">
          <span className="filter-label">{t("leads_deadline")}</span>
          <Check id="filter-overdue" label={t("leads_overdue_only")} checked={filters.overdue === "1"}
            onChange={(on) => onChange({ overdue: on ? "1" : "" })} />
        </div>
      </div>
    </>
  );
}
