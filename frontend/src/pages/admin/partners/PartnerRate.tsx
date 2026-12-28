import { useEffect, useState, type InputHTMLAttributes } from "react";
import type { BonusDef, CommissionTier, PartnerCard } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, FormField, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { messageOf } from "../../../leads/model";
import { ErrorBox } from "../settings/shared";
import { TierSelect } from "./TierSelect";

/**
 * One partner's rate: the tier plus percentage bonuses. Each change is saved
 * at once and the figures shown are the ones the server returned.
 */
export function PartnerRate({ partnerId, tiers, bonuses, onChanged }: {
  partnerId: number;
  tiers: CommissionTier[];
  bonuses: BonusDef[];
  onChanged: () => void;
}) {
  const { api, user } = useAuth();
  const { t, formatCurrency, formatDate, formatNumber } = useI18n();
  const ask = useAsk();
  const labels = useLeadLabels();
  const [card, setCard] = useState<PartnerCard | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/partner-bonuses/${partnerId}`;

  useEffect(() => {
    api.get<{ partner: PartnerCard }>(base).then((data) => setCard(data.partner), (err) => setError(messageOf(err)));
  }, [api, base]);

  async function change(write: () => Promise<{ partner?: PartnerCard }>) {
    setBusy(true);
    setError("");
    try {
      const data = await write();
      if (data.partner) setCard(data.partner);
      onChanged();
      return true;
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const assign = (bonus: BonusDef, value: number | null) =>
    change(() => api.post(`${base}/assign`, { bonus_def_id: bonus.id, custom_value: value }));

  async function changeTier(tier: CommissionTier) {
    const question = t("cm_rate_change_confirm", {
      tier: labels.own(tier.name, tier.name_en),
      old: Number(card?.base_rate ?? 0),
      new: Number(tier.base_rate ?? 0),
      date: formatDate(new Date()),
    });
    if (await ask({ text: question, action: t("cm_change_tier") })) void change(() => api.post(`${base}/tier`, { tier_id: tier.id }));
  }

  // The answer to taking an award back carries only its id, so the card is read again.
  const takeBack = (awardId: number) => change(async () => {
    await api.delete(`/api/bonus-awards/${awardId}`);
    return api.get(base);
  });

  const percentage = (value: number | null | undefined) => `${formatNumber(Number(value ?? 0))}%`;
  const percent = bonuses.filter((bonus) => bonus.active && bonus.type === "percent");
  const row = (key: string, name: string, value: string, className = "") => (
    <div key={key} className={`commission-summary-row ${className}`.trim()}><span>{name}</span><span className="val">{value}</span></div>
  );

  return (
    <div id="pd-rate">
      <ErrorBox>{error}</ErrorBox>
      {card ? (
        <>
          <div id="commission-summary-box" className="commission-summary">
            {row("base", t("cm_base_rate", { tier: labels.own(card.tier_name, card.tier_name_en ?? "") || "—" }), percentage(card.base_rate))}
            {card.bonus_percent.map((bonus) =>
              row(String(bonus.id), `+ ${labels.own(bonus.name, bonus.name_en)}`, `+${percentage(bonus.effective_value)}`))}
            {row("total", t("cm_total"), percentage(card.total_percent), "total")}
          </div>

          <FormField label={t("poziom_partnera")} htmlFor="pd-tier-select">
            <TierSelect id="pd-tier-select" tiers={tiers} value={card.tier_id} disabled={busy} onChange={(tier) => tier && void changeTier(tier)} />
          </FormField>

          {percent.length ? <div className="bonus-section-title">{t("cm_percentage_bonuses")}</div> : null}
          {percent.map((bonus) => {
            const assigned = card.bonus_percent.find((row) => row.bonus_def_id === bonus.id);
            const name = labels.own(bonus.name, bonus.name_en);
            return (
              <div key={bonus.id} className="bonus-toggle-item">
                <input
                  id={`bonus-toggle-${bonus.id}`}
                  type="checkbox"
                  className="bonus-toggle-check"
                  checked={Boolean(assigned)}
                  disabled={busy}
                  onChange={() => void (assigned ? change(() => api.delete(`${base}/bonus/${bonus.id}`)) : assign(bonus, null))}
                />
                <label className="bonus-toggle-info" htmlFor={`bonus-toggle-${bonus.id}`}>
                  <span className="bonus-toggle-name">{name}</span>
                  {bonus.description ? (
                    <span className="bonus-toggle-desc" aria-hidden="true">{labels.own(bonus.description, bonus.description_en)}</span>
                  ) : null}
                </label>
                <div className="bonus-toggle-value">
                  <AutosaveInput
                    id={`bonus-value-${bonus.id}`}
                    title={name}
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    className="bonus-custom-input"
                    disabled={busy || !assigned}
                    value={String(assigned?.effective_value ?? bonus.default_value)}
                    onSave={(next) => assign(bonus, next === "" ? null : Number(next))}
                  />
                  <span className="bonus-unit-label">%</span>
                </div>
              </div>
            );
          })}

          {card.bonus_cash.length ? (
            <div id="panel-awards">
              <div className="bonus-section-title">{t("cm_cash_bonuses")} ({t("cm_payable")})</div>
              {card.bonus_cash.map((award) => (
                <div key={award.id} className="bonus-toggle-item award-row">
                  <span className="bonus-toggle-info bonus-toggle-name">{labels.own(award.name, award.name_en)}</span>
                  <strong>{formatCurrency(award.effective_value)}</strong>
                  {user?.role === "admin" ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void takeBack(award.id)}>{t("cm_undo")}</Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : error ? null : <span className="spinner" aria-label={t("loading")} />}
    </div>
  );
}

/** Saves when the field is left. A refused value gives way to the stored one. */
function AutosaveInput({ value, onSave, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur"> & {
  value: string;
  onSave: (next: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <TextInput
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={async () => {
        const next = draft.trim();
        if (next === value) setDraft(value);
        else if (!(await onSave(next))) setDraft(value);
      }}
    />
  );
}
