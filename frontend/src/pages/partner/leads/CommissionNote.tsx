import type { Lead } from "../../../api/types";
import { useI18n } from "../../../i18n";

/** The recorded amount, or the forecast marked as one, or in words that there will be none. */
export function CommissionNote({ lead, lost }: { lead: Lead; lost: boolean }) {
  const { t, formatCurrency } = useI18n();
  if (lead.commission != null) return <strong className="text-success">{formatCurrency(lead.commission)}</strong>;
  if (lost) return <span className="badge badge-neutral">{t("pt_no_commission")}</span>;
  return (
    <>
      {formatCurrency(lead.commission_projected ?? 0)} <span className="badge badge-neutral">{t("pt_projected")}</span>
    </>
  );
}
