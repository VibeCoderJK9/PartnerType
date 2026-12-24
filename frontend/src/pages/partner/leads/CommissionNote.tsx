import type { Lead } from "../../../api/types";
import { useI18n } from "../../../i18n";

/** The recorded amount, or in words that nothing is recorded yet or ever will be. */
export function CommissionNote({ lead, lost }: { lead: Lead; lost: boolean }) {
  const { t, formatCurrency } = useI18n();
  if (lead.commission != null) return <strong className="text-success">{formatCurrency(lead.commission)}</strong>;
  return <span className="badge badge-neutral">{t(lost ? "pt_no_commission" : "pt_projected")}</span>;
}
