import { useI18n } from "../../i18n";
import { LineChart } from "./LineChart";

export interface Month {
  year: number;
  month: number;
  leads: number;
}

/** Submitted leads by month, or a sentence when there is nothing to draw. */
export function LeadsByMonth({ months, emptyText, height }: { months: Month[]; emptyText: string; height?: number }) {
  const { t, formatDate } = useI18n();
  if (!months.some((month) => month.leads > 0)) return <p className="form-hint">{emptyText}</p>;
  const points = months.map(({ year, month, leads }) => {
    const name = formatDate(new Date(year, month - 1, 1), { month: "short" }).replace(/\.$/, "");
    return { label: `${name.charAt(0).toUpperCase()}${name.slice(1)} ${String(year).slice(-2)}`, value: leads };
  });
  return <LineChart points={points} height={height} label={t("liczba_leadow_w_ostatnich_szesciu_miesiacach")} />;
}
