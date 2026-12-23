import type { CommissionTier } from "../../../api/types";
import { SelectInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";

/** The producer's own tiers. A partner without one is shown as such, never as the first on the list. */
export function TierSelect({ id, label, tiers, value, disabled, optional = false, onChange }: {
  id?: string;
  label?: string;
  tiers: CommissionTier[];
  value: number | null;
  disabled?: boolean;
  optional?: boolean;
  onChange: (tier: CommissionTier | null) => void;
}) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  return (
    <SelectInput
      id={id}
      aria-label={label}
      className="tier-select"
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onChange(tiers.find((tier) => tier.id === Number(e.target.value)) ?? null)}
    >
      <option value="" disabled={!optional}>{t("ap_no_tier")}</option>
      {tiers.map((tier) => (
        <option key={tier.id} value={tier.id}>{labels.own(tier.name, tier.name_en)} ({Number(tier.base_rate ?? 0)}%)</option>
      ))}
    </SelectInput>
  );
}
