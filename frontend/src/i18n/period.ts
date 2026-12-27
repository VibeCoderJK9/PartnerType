import { useCallback } from "react";
import { useI18n } from "./index";

/** A settlement period ("2026-11", "2026-Q4") as people say it. */
export function usePeriod() {
  const { t, formatDate } = useI18n();
  return useCallback((key: string) => {
    const [, year, quarter, month] = /^(\d{4})-(?:Q([1-4])|(\d{2}))$/.exec(key) ?? [];
    if (quarter) return t("period_quarter", { quarter, year });
    if (!month) return key;
    return formatDate(new Date(Number(year), Number(month) - 1, 1), { month: "long", year: "numeric" });
  }, [t, formatDate]);
}
