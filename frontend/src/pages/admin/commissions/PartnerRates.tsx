import { useState } from "react";
import type { BonusDef, CommissionTier, PartnerRow } from "../../../api/types";
import { Button, Card } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { ErrorBox, useList } from "../settings/shared";
import { CommissionLedger } from "./CommissionLedger";
import { PartnerBonusPanel } from "./PartnerBonusPanel";
import { PartnerBulkBar } from "./PartnerBulkBar";

/** Tiers, bonuses and total rates, for one partner or many. `onOwedChange` runs when money owed may have changed. */
export function PartnerRates({ onOwedChange }: { onOwedChange: () => void }) {
  const { t, plural, formatCurrency } = useI18n();
  const { items: partners, error, reload } = useList<PartnerRow>("/api/partner-bonuses", "partners");
  const { items: tiers } = useList<CommissionTier>("/api/tiers", "tiers");
  const { items: bonuses } = useList<BonusDef>("/api/bonus-defs", "bonuses");
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [openId, setOpenId] = useState<number | null>(null);

  const chosen = partners.filter((partner) => selected.has(partner.id));
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };
  const refresh = () => {
    void reload();
    onOwedChange();
  };

  return (
    <>
      <Card title={t("stawki_partnerow")}>
        <ErrorBox>{error}</ErrorBox>
        <div className="table-scroll">
          <table className="data-table partner-comm-table">
            <thead>
              <tr>
                <th>
                  <input
                    id="partner-select-all"
                    type="checkbox"
                    aria-label={t("zaznacz_wszystkie")}
                    checked={partners.length > 0 && chosen.length === partners.length}
                    onChange={(e) => setSelected(new Set(e.target.checked ? partners.map((partner) => partner.id) : []))}
                  />
                </th>
                <th>{t("partner")}</th>
                <th>{t("cm_active_bonuses")}</th>
                <th>{t("laczna_stawka")}</th>
                <th />
              </tr>
            </thead>
            <tbody id="partner-comm-tbody">
              {partners.map((partner) => (
                <tr key={partner.id} className={selected.has(partner.id) ? "table-row-selected" : undefined}>
                  <td>
                    <input type="checkbox" aria-label={partner.name} checked={selected.has(partner.id)} onChange={() => toggle(partner.id)} />
                  </td>
                  <td>
                    <div className="cell-primary">{partner.name}</div>
                    <div className="text-xs text-tertiary">{partner.company}</div>
                  </td>
                  <td>
                    <div className="bonus-chips">
                      {partner.bonus_percent > 0 ? <span className="bonus-chip">+{partner.bonus_percent}%</span> : null}
                      {partner.bonus_cash > 0 ? <span className="bonus-chip cash">+{formatCurrency(partner.bonus_cash)}</span> : null}
                      {partner.active_bonus_count > 0 ? (
                        <span className="text-xs text-tertiary">
                          {t("cm_bonus_count", { count: partner.active_bonus_count, unit: plural(partner.active_bonus_count, "unit_bonus") })}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="font-semibold">{Number(partner.total_percent).toFixed(2)}%</td>
                  <td>
                    <Button size="sm" variant="secondary" aria-label={`${t("cm_edit_commissions")}: ${partner.name}`} onClick={() => setOpenId(partner.id)}>
                      {t("action_edit")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <PartnerBulkBar
          partners={chosen}
          tiers={tiers}
          bonuses={bonuses}
          onClear={() => setSelected(new Set())}
          onDone={refresh}
        />
      </Card>
      <CommissionLedger />
      {openId ? (
        <PartnerBonusPanel partnerId={openId} tiers={tiers} bonuses={bonuses} onChanged={refresh} onClose={() => setOpenId(null)} />
      ) : null}
    </>
  );
}
