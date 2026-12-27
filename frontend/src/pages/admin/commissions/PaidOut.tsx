import { Fragment, useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { Button, Card } from "../../../components/FormControls";
import { Fold } from "../../../components/RowList";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { usePeriod } from "../../../i18n/period";
import { messageOf } from "../../../leads/model";
import { CommissionLedger } from "./CommissionLedger";
import { twoLines } from "./twoLines";

interface Entry {
  kind: "commission" | "bonus";
  lead_id: string | null;
  bonus_id?: number;
  company: string;
  company_en?: string;
  partner_id: number;
  partner_name?: string;
  partner_company?: string | null;
  period_key: string;
  amount: number;
  paid_at: string;
}

interface Receipt {
  /** Missing on deals paid before the programme kept receipts. */
  id?: number;
  partner_id: number;
  partner_name?: string;
  partner_company?: string | null;
  period_key: string;
  amount: number;
  paid_at: string;
  reversed_at?: string | null;
}

export interface Evidence {
  payouts?: Receipt[];
  entries?: Entry[];
}

/** An entry belongs to the receipt written for the same partner at the same moment. */
const receiptKey = (row: { partner_id: number; paid_at: string }) => `${row.partner_id}|${row.paid_at}`;

function receiptsWithEntries({ payouts = [], entries = [] }: Evidence) {
  const byReceipt = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = receiptKey(entry);
    byReceipt.set(key, [...(byReceipt.get(key) ?? []), entry]);
  }
  const listed = payouts.map((receipt) => ({
    receipt,
    paidFor: receipt.reversed_at ? [] : byReceipt.get(receiptKey(receipt)) ?? [],
  }));
  const kept = new Set(payouts.filter((receipt) => !receipt.reversed_at).map(receiptKey));
  for (const [key, paidFor] of byReceipt) {
    const [first] = paidFor;
    if (!first || kept.has(key)) continue;
    const amount = paidFor.reduce((sum, entry) => sum + entry.amount, 0);
    listed.push({ receipt: { ...first, id: undefined, amount }, paidFor });
  }
  return listed.sort((a, b) => b.receipt.paid_at.localeCompare(a.receipt.paid_at));
}

/** Step 3: the payments already made, each with the deals it paid for. */
export function PaidOut({ evidence, showAccrued, onChanged }: {
  evidence: Evidence;
  /** Opens the list of every recorded commission. */
  showAccrued: boolean;
  onChanged: () => Promise<void>;
}) {
  const { api } = useAuth();
  const { lang, t, formatCurrency, formatDate } = useI18n();
  const period = usePeriod();
  const { showToast } = useToast();
  const ask = useAsk();
  const [openKey, setOpenKey] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = receiptsWithEntries(evidence);

  async function undo(receipt: Receipt) {
    const question = t("cm_reverse_q", { amount: formatCurrency(receipt.amount), period: period(receipt.period_key) });
    if (!(await ask({ text: question + t("cm_reverse_hint"), action: t("cm_undo_payout"), danger: true }))) return;
    setBusy(true);
    try {
      await api.post(`/api/payouts/${receipt.id}/reverse`, {});
      showToast("success", t("cm_payout_reversed"), period(receipt.period_key));
      await onChanged();
    } catch (err) {
      showToast("error", t("cm_payout_not_reversed"), messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-md">
      <Card title={t("earn_col_paid")}>
        {rows.length ? (
          <div className="table-scroll table-cards">
            <table className="data-table card-table">
              <thead>
                <tr>
                  {["tab_partner", "earn_col_period", "aff_col_amount", "col_date"].map((key) => <th key={key}>{t(key)}</th>)}
                  <th />
                </tr>
              </thead>
              <tbody id="evidence-tbody">
                {rows.map(({ receipt, paidFor }) => {
                  const key = `${receipt.id ?? "deal"}|${receiptKey(receipt)}`;
                  const open = openKey === key;
                  return (
                    <Fragment key={key}>
                      <tr className={receipt.reversed_at ? "row-off" : undefined}>
                        <td className="cell-client">{twoLines(receipt.partner_name || `#${receipt.partner_id}`, receipt.partner_company)}</td>
                        <td data-label={t("earn_col_period")}>{period(receipt.period_key)}</td>
                        <td data-label={t("aff_col_amount")}>{formatCurrency(receipt.amount)}</td>
                        <td data-label={t("col_date")}>
                          {receipt.reversed_at
                            ? t("cm_reversed_on", { date: formatDate(receipt.reversed_at) })
                            : formatDate(receipt.paid_at)}
                        </td>
                        <td className="cell-actions">
                          {paidFor.length ? (
                            <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpenKey(open ? "" : key)}>
                              {t("cm_for_what")} ({paidFor.length})
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                      {open ? (
                        <tr className="row-detail">
                          <td colSpan={5}>
                            <ul className="paid-for">
                              {paidFor.map((entry) => (
                                <li key={entry.kind === "bonus" ? `bonus-${entry.bonus_id}` : `lead-${entry.lead_id}`}>
                                  <span>{lang === "en" && entry.company_en ? entry.company_en : entry.company}</span>
                                  <strong>{formatCurrency(entry.amount)}</strong>
                                </li>
                              ))}
                            </ul>
                            {receipt.id ? (
                              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void undo(receipt)}>
                                {t("cm_undo")}
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-tertiary">{t("cm_after_first_payout")}</p>
        )}
      </Card>
      <div className="card row-panels">
        <Fold id="accrued" name={t("naliczone_prowizje")} open={showAccrued} lazy>
          <CommissionLedger />
        </Fold>
      </div>
    </div>
  );
}
