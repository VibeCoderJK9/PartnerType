import { useEffect, useRef } from "react";
import { whole } from "../../../company";
import type { CommissionTier, Lead, PartnerRow } from "../../../api/types";
import { Button, StatusBadge, type BadgeTone } from "../../../components/FormControls";
import { PopMenu } from "../../../components/PopMenu";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { serverDate } from "../../../leads/model";
import { TierSelect } from "./TierSelect";

export type AccountStatus = "active" | "rejected";

const STATE_TONES: Record<string, BadgeTone> = {
  invited_pending: "warning",
  self_registered: "warning",
  active: "success",
  suspended: "danger",
  rejected: "danger",
};
const DAY = 86_400_000;
/** How long the server keeps a rejected account before deleting it. */
const RETENTION_DAYS = 7;

export function PartnerState({ partner }: { partner: PartnerRow }) {
  const { t, pluralize } = useI18n();
  const known = partner.state && STATE_TONES[partner.state];
  if (!known) return null;
  const rejected = partner.state === "rejected" ? serverDate(partner.rejected_at) : null;
  const left = rejected ? Math.ceil((rejected.getTime() + RETENTION_DAYS * DAY - Date.now()) / DAY) : 0;
  return (
    <>
      <StatusBadge tone={known}>{t(`ap_state_${partner.state}`)}</StatusBadge>
      {rejected ? (
        <div className="text-xs text-tertiary">
          {left > 0 ? t("ap_disappears_in", { days: pluralize(left, "unit_day") }) : t("ap_disappears_soon")}
        </div>
      ) : null}
    </>
  );
}

export function PartnersTable({ partners, leads, tiers, highlight, busy, selected, onSelect, onDetails, onTier, onStatus, onDeactivate }: {
  partners: PartnerRow[];
  leads: Lead[];
  tiers: CommissionTier[];
  highlight: number | null;
  busy: boolean;
  selected: ReadonlySet<number>;
  onSelect: (ids: ReadonlySet<number>) => void;
  onDetails: (partner: PartnerRow) => void;
  onTier: (partner: PartnerRow, tierId: number) => void;
  onStatus: (partner: PartnerRow, status: AccountStatus) => void;
  onDeactivate: (partner: PartnerRow) => void;
}) {
  const { t, pluralize, formatCurrency, formatNumber } = useI18n();
  const labels = useLeadLabels();
  const marked = useRef<HTMLTableRowElement>(null);
  useEffect(() => marked.current?.scrollIntoView?.({ block: "center" }), [highlight]);

  // A change for many applies to accounts that work.
  const working = partners.filter((partner) => partner.state === "active");
  function toggle(id: number) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    onSelect(next);
  }

  function actions(partner: PartnerRow) {
    const act = (variant: "primary" | "secondary" | "danger", label: string, run: () => void) => (
      <Button size="sm" variant={variant} disabled={busy} onClick={run}>{t(label)}</Button>
    );
    // An invited partner has no password yet, so there is nothing to accept.
    switch (partner.state) {
      case "self_registered":
        return (
          <>
            {act("primary", "ap_accept", () => onStatus(partner, "active"))}
            {act("danger", "ap_reject", () => onStatus(partner, "rejected"))}
          </>
        );
      case "rejected":
      case "suspended":
        return act("primary", "ap_restore", () => onStatus(partner, "active"));
      case "active":
        return (
          <PopMenu label={t("row_more")} disabled={busy}>
            {(close) => (
              <button type="button" className="pop-item" onClick={() => { close(); onDeactivate(partner); }}>{t("ap_deactivate")}</button>
            )}
          </PopMenu>
        );
      default:
        return null;
    }
  }

  return (
    <div className="table-scroll table-cards">
      <table className="data-table card-table">
        <thead>
          <tr>
            <th className="cell-check" data-label={t("zaznacz_wszystkie")}>
              <input
                id="partner-select-all"
                type="checkbox"
                className="row-check"
                aria-label={t("zaznacz_wszystkie")}
                checked={working.length > 0 && working.every((partner) => selected.has(partner.id))}
                onChange={(e) => onSelect(new Set(e.target.checked ? working.map((partner) => partner.id) : []))}
              />
            </th>
            {["partner", "ap_state_heading", "ap_tier_heading", "aktywnosc", "sprzedaz_laczna", "prowizja", "akcje"].map((key) => (
              <th key={key} className={key === "partner" ? "cell-client" : key === "akcje" ? "cell-actions" : undefined}>{t(key)}</th>
            ))}
          </tr>
        </thead>
        <tbody id="partners-tbody">
          {partners.map((partner) => {
            const own = leads.filter((lead) => lead.partner_id === partner.id);
            const revenue = own.reduce((sum, lead) => sum + (lead.won_at ? Number(lead.value || 0) : 0), 0);
            const latest = own.map((lead) => lead.created_at ?? "").sort().at(-1);
            const mark = partner.id === highlight;
            return (
              <tr key={partner.id} ref={mark ? marked : undefined} className={mark ? "row-highlight" : selected.has(partner.id) ? "table-row-selected" : undefined}>
                <td className="cell-check">
                  {partner.state === "active" ? (
                    <input
                      type="checkbox"
                      className="row-check"
                      aria-label={partner.name}
                      checked={selected.has(partner.id)}
                      onChange={() => toggle(partner.id)}
                    />
                  ) : null}
                </td>
                <td className="cell-client">
                  <div className="cell-primary">{partner.name}</div>
                  <div className="text-xs text-tertiary">{whole(partner.company || partner.email)}</div>
                </td>
                <td data-label={t("ap_state_heading")}><PartnerState partner={partner} /></td>
                <td data-label={t("ap_tier_heading")}>
                  <TierSelect
                    label={t("ap_change_tier_for", { name: partner.name })}
                    tiers={tiers}
                    value={partner.tier_id}
                    disabled={busy}
                    onChange={(tier) => tier && onTier(partner, tier.id)}
                  />
                </td>
                <td data-label={t("aktywnosc")}>
                  <div className="cell-primary">{pluralize(own.length, "unit_lead")}</div>
                  <div className="text-xs text-tertiary">
                    {latest ? t("ap_last_submission", { date: labels.date(latest) }) : t("ap_no_submissions")}
                  </div>
                </td>
                <td data-label={t("sprzedaz_laczna")}><span className="font-semibold nowrap">{formatCurrency(revenue)}</span></td>
                <td data-label={t("prowizja")}>{formatNumber(Number(partner.total_percent || 0))}%</td>
                <td className="cell-actions">
                  <div className="row-actions">
                    <Button size="sm" variant="secondary" onClick={() => onDetails(partner)}>{t("ap_details")}</Button>
                    {actions(partner)}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
