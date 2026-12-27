import { useCallback } from "react";
import { useI18n } from "../../../i18n";
import { usePeriod } from "../../../i18n/period";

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
    const added = read(/^(.+ \/ .+ \/ )([\d,]+) [A-Z]{3}$/);
    if (added) return added[0]! + formatCurrency(Number(added[1]!.replaceAll(",", "")));
    return note;
  }, [t, pluralize, formatCurrency, period]);
}
