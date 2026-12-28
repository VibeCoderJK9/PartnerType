import { useCallback } from "react";
import { useI18n } from "../../../i18n";
import { usePeriod } from "../../../i18n/period";

const RATES = new Set(["base_rate"]);
const SWITCHES = new Set(["mfa_required_for_staff", "lead_auto_commission", "active", "required"]);

/** What the server noted for itself ("confirmed=2"), said the way people say it. A note it does not know stays as it is. */
export function useAuditNote() {
  const { t, pluralize, formatCurrency } = useI18n();
  const period = usePeriod();
  return useCallback((note: string) => {
    const read = (pattern: RegExp) => pattern.exec(note)?.slice(1);
    const named = (prefix: string, value: string) => {
      const text = t(prefix + value);
      return text === prefix + value ? value : text;
    };
    /** "base_rate: 6.0, color: #112233": the names of the columns, as the forms call them. */
    const fields = (text: string) => {
      const parts = text.split(/, (?=[a-z_]+: )/).map((part) => /^([a-z_]+): (.*)$/s.exec(part));
      if (!parts.every((part) => part && t(`audit_field_${part[1]}`) !== `audit_field_${part[1]}`)) return text;
      return parts.map((part) => {
        const [, key, value] = part!;
        const shown = value!.split(" → ").map((one) =>
          RATES.has(key!) && Number.isFinite(Number(one)) ? `${Number(one)}%`
            : SWITCHES.has(key!) && /^[01]$/.test(one) ? t(one === "1" ? "audit_value_yes" : "audit_value_no") : one);
        return `${t(`audit_field_${key}`)}: ${shown.join(" → ")}`;
      }).join(", ");
    };
    if (/^invitation from user \d+$/.test(note)) return "";
    const role = read(/^invitation: role=(\w+)$/);
    if (role) return `${t("label_role")}: ${named("users_role_", role[0]!)}`;
    const state = read(/^account_status: (\w+) → (\w+)$/);
    if (state) return `${t("label_account_state")}: ${state.map((one) => named("users_status_", one)).join(" → ")}`;
    const wins = read(/^confirmed=(\d+)$/);
    if (wins) return pluralize(Number(wins[0]), "unit_win");
    const paid = read(/^partner=\d+ (?:month|quarter)=(\S+) amount=([\d.]+)/);
    if (paid) return `${period(paid[0]!)}: ${formatCurrency(Number(paid[1]))}`;
    const price = read(/^base_price: ([\d.]+) → base_price: ([\d.]+)$/);
    if (price) return `${t("audit_detail_price")}: ${price.map((one) => formatCurrency(Number(one))).join(" → ")}`;
    const added = read(/^(.+ \/ .+ \/ )([\d,]+(?:\.\d+)?) [A-Z]{3}$/);
    if (added) return added[0]! + formatCurrency(Number(added[1]!.replaceAll(",", "")));
    const award = read(/^(.+) — ([\d.]+) ([A-Z]{3})( × \d+)?$/);
    if (award) return `${award[0]}: ${formatCurrency(Number(award[1]), award[2])}${award[3] ?? ""}`;
    const bonus = read(/^(.+) (percent|cash) ([\d.]+)$/);
    if (bonus) return `${bonus[0]} ${bonus[1] === "cash" ? formatCurrency(Number(bonus[2])) : `${Number(bonus[2])}%`}`;
    const tier = read(/^(.+) ([\d.]+)%$/);
    if (tier) return `${tier[0]} ${Number(tier[1])}%`;
    const plugin = read(/^\w+: (on|off) \{.*\}$/);
    if (plugin) return t(`audit_value_${plugin[0]}`);
    const run = read(/^\{"checked":(\d+),"reminded":(\d+)\}$/);
    if (run) return t("st_block_run_result", { checked: run[0]!, reminded: run[1]! });
    return fields(note);
  }, [t, pluralize, formatCurrency, period]);
}
