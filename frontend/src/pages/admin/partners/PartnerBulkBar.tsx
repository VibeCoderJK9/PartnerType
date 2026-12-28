import { useRef, useState } from "react";
import type { BonusAward, BonusDef, CommissionTier, PartnerRow } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { messageOf } from "../../../leads/model";

interface BulkResult {
  processed: number;
  errors?: { partner_id: number; error?: string }[];
}

type Action = "" | "assign_bonus" | "remove_bonus" | "grant_bonus" | "set_tier";

/**
 * One change for every selected partner. A percentage bonus is assigned and
 * changes the rate; a cash bonus is granted once and becomes money owed, which
 * only the administrator decides.
 */
export function PartnerBulkBar({ partners, tiers, bonuses, onClear, onDone }: {
  partners: PartnerRow[];
  tiers: CommissionTier[];
  bonuses: BonusDef[];
  onClear: () => void;
  onDone: () => void;
}) {
  const { api, user } = useAuth();
  const { t, plural, pluralize, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const { showToast } = useToast();
  const [action, setAction] = useState<Action>("");
  const [choice, setChoice] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // Set before the first render after a click, so a double click grants money once.
  const running = useRef(false);

  const offered = bonuses.filter((bonus) => bonus.active && bonus.type === (action === "grant_bonus" ? "cash" : "percent"));
  const nameOf = (row: { name: string; name_en?: string }) => labels.own(row.name, row.name_en);

  async function apply() {
    if (running.current) return;
    if (!action || !choice) {
      showToast("info", t("toast_notice"), t(!action ? "cm_choose_action" : action === "set_tier" ? "cm_choose_tier" : "cm_choose_bonus"));
      return;
    }
    running.current = true;
    setBusy(true);
    setProblems([]);
    const partner_ids = partners.map((partner) => partner.id);
    const id = Number(choice);
    try {
      let refused: string[] = [];
      if (action === "grant_bonus") {
        const { awards } = await api.post<{ awards: BonusAward[] }>("/api/bonus-awards", { partner_ids, bonus_def_id: id });
        showToast("success", t("toast_granted"), t("cm_bonuses_granted", {
          bonuses: pluralize(awards.length, "unit_bonus"),
          amount: formatCurrency(awards.reduce((sum, award) => sum + award.amount, 0)),
        }));
      } else {
        const data = await api.post<BulkResult>("/api/partner-bonuses/bulk", {
          action, partner_ids, ...(action === "set_tier" ? { tier_id: id } : { bonus_def_id: id }),
        });
        refused = (data.errors ?? []).map((item) =>
          `${partners.find((partner) => partner.id === item.partner_id)?.name ?? item.partner_id}: ${item.error || t("cm_error")}`);
        showToast(refused.length ? "error" : "success", t("toast_done"),
          t(action === "set_tier" ? "cm_tier_updated_for" : "cm_partners_updated", { count: data.processed })
          + (refused.length ? t("cm_with_errors", { errors: refused.length }) : ""));
      }
      setProblems(refused);
      setAction("");
      setChoice("");
      onClear();
      onDone();
    } catch (err) {
      showToast("error", t("cm_error"), messageOf(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {problems.length ? (
        <div className="callout-box" role="status">{problems.map((line) => <p key={line} className="text-sm">{line}</p>)}</div>
      ) : null}
      {partners.length ? (
        <div id="partner-bulk-bar" className="partner-bulk-bar visible">
          <div className="pbulk-count"><span>{partners.length}</span>{plural(partners.length, "cm_selected_partners_noun")}</div>
          <select
            id="pbulk-action-select"
            className="pbulk-select"
            aria-label={t("action_select")}
            value={action}
            onChange={(e) => {
              setAction(e.target.value as Action);
              setChoice("");
            }}
          >
            <option value="">{t("action_select")}</option>
            <option value="assign_bonus">{t("action_add_bonus")}</option>
            <option value="remove_bonus">{t("action_remove_bonus")}</option>
            {user?.role === "admin" ? <option value="grant_bonus">{t("action_grant_bonus")}</option> : null}
            <option value="set_tier">{t("action_change_tier")}</option>
          </select>
          {action === "set_tier" ? (
            <select id="pbulk-tier-select" className="pbulk-select" aria-label={t("select_tier")} value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">{t("select_tier")}</option>
              {tiers.filter((tier) => tier.active).map((tier) => (
                <option key={tier.id} value={tier.id}>{nameOf(tier)} ({Number(tier.base_rate ?? 0)}%)</option>
              ))}
            </select>
          ) : action ? (
            <select
              id={action === "grant_bonus" ? "pbulk-award-select" : "pbulk-bonus-select"}
              className="pbulk-select"
              aria-label={t("select_bonus")}
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value="">{t("select_bonus")}</option>
              {offered.map((bonus) => (
                <option key={bonus.id} value={bonus.id}>
                  {nameOf(bonus)} ({bonus.type === "cash" ? formatCurrency(bonus.default_value) : `${bonus.default_value}%`})
                </option>
              ))}
            </select>
          ) : null}
          <button type="button" className="pbulk-btn pbulk-apply" disabled={busy} onClick={() => void apply()}>{t("cm_apply")}</button>
          <button type="button" className="pbulk-btn pbulk-clear" disabled={busy} onClick={onClear}>{t("anuluj")}</button>
        </div>
      ) : null}
    </>
  );
}
