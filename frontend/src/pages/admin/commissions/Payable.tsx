import { useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { DataTable, type Column } from "../../../components/DataTable";
import { Button, Card } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { usePeriod } from "../../../i18n/period";
import { messageOf } from "../../../leads/model";
import { twoLines } from "./twoLines";

export interface OwedPeriod {
  period_type: string;
  period_key: string;
  amount: number;
}

export interface OutstandingPartner {
  partner_id: number;
  name: string;
  company?: string | null;
  amount: number;
  months: OwedPeriod[];
  quarters: OwedPeriod[];
}

type Row = OwedPeriod & { partner: OutstandingPartner };

const quarterOf = (month: string) => `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5)) / 3)}`;

/** One row per owed month, oldest first, and a whole quarter after the months it joins. */
function rowsOf(partner: OutstandingPartner): Row[] {
  return [...partner.quarters]
    .sort((a, b) => a.period_key.localeCompare(b.period_key))
    .flatMap((quarter) => {
      const months = partner.months
        .filter((month) => quarterOf(month.period_key) === quarter.period_key)
        .sort((a, b) => a.period_key.localeCompare(b.period_key));
      return [...months, ...(months.length > 1 ? [quarter] : [])].map((period) => ({ ...period, partner }));
    });
}

/** Step 2: what each partner is owed, with one button per payment. */
export function Payable({ partners, onChanged }: { partners: OutstandingPartner[]; onChanged: () => Promise<void> }) {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();
  const period = usePeriod();
  const { showToast } = useToast();
  const ask = useAsk();
  const [busy, setBusy] = useState(false);

  async function pay({ partner, amount, period_type, period_key }: Row) {
    const question = t("cm_mark_paid_q", { amount: formatCurrency(amount), name: partner.name, period: period(period_key) });
    if (!(await ask({ text: question, action: t("cm_mark_paid") }))) return;
    setBusy(true);
    try {
      await api.post("/api/payouts", { partner_id: partner.partner_id, period_type, period_key });
      showToast("success", t("cm_payout_recorded"), `${partner.name} · ${period(period_key)} · ${formatCurrency(amount)}`);
      await onChanged();
    } catch (err) {
      showToast("error", t("cm_payout_not_recorded"), messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const isQuarter = (row: Row) => row.period_type === "quarter";
  const columns: Column<Row>[] = [
    { key: "partner", className: "cell-client", header: t("tab_partner"), render: (row) => twoLines(row.partner.name, row.partner.company) },
    {
      key: "period",
      header: t("earn_col_period"),
      render: (row) => (isQuarter(row) ? t("cm_whole_period", { period: period(row.period_key) }) : period(row.period_key)),
    },
    { key: "amount", header: t("cm_payable"), render: (row) => <strong>{formatCurrency(row.amount)}</strong> },
    {
      key: "settle",
      className: "cell-actions",
      header: "",
      render: (row) => (
        <Button size="sm" variant={isQuarter(row) ? "secondary" : "primary"} disabled={busy} onClick={() => void pay(row)}>
          {t("cm_paid")}
        </Button>
      ),
    },
  ];

  return (
    <Card
      title={t("cm_payable")}
      actions={partners.length ? (
        <span id="settle-total">
          {t("cm_total")}: <strong>{formatCurrency(partners.reduce((sum, partner) => sum + partner.amount, 0))}</strong>
        </span>
      ) : null}
    >
      <DataTable
        cards
        rows={partners.flatMap(rowsOf)}
        columns={columns}
        rowKey={(row) => `${row.partner.partner_id}-${row.period_key}`}
        tbodyId="settlement-tbody"
      />
    </Card>
  );
}
