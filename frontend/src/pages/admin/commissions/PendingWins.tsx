import { useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { useAsk } from "../../../components/Ask";
import { DataTable, type Column } from "../../../components/DataTable";
import { Button, Card } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { messageOf } from "../../../leads/model";
import { twoLines } from "./twoLines";

export interface PendingWin {
  id: string;
  company: string;
  client_name?: string;
  partner_name?: string;
  partner_company?: string;
  value: number;
  commission: number | null;
  won_at?: string;
}

/** Step 1: sales that partners report as won. Confirmed ones become money to pay. */
export function PendingWins({ wins, onChanged }: { wins: PendingWin[]; onChanged: () => Promise<void> }) {
  const { api } = useAuth();
  const { t, formatCurrency, formatDate, pluralize } = useI18n();
  const { showToast } = useToast();
  const ask = useAsk();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const chosen = wins.filter((win) => selected.has(win.id));

  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  }

  async function confirm() {
    const worth = chosen.reduce((sum, win) => sum + Number(win.commission ?? 0), 0);
    const question = t("cm_confirm_wins_q", { wins: pluralize(chosen.length, "unit_win_accusative") });
    const amount = t("cm_confirm_wins_amount", { amount: formatCurrency(worth) });
    if (!(await ask({ text: question + amount, action: t("cm_confirm_wins") }))) return;
    setBusy(true);
    try {
      const res = await api.post<{ confirmed?: number }>("/api/payouts/confirm-wins", { lead_ids: chosen.map((win) => win.id) });
      setSelected(new Set());
      showToast("success", t("toast_confirmed"), t("cm_wins_settled", { count: res.confirmed ?? chosen.length }));
      await onChanged();
    } catch (err) {
      showToast("error", t("err_generic_title"), messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<PendingWin>[] = [
    {
      key: "pick",
      className: "cell-check",
      header: "",
      render: (win) => (
        <input type="checkbox" aria-label={win.company} checked={selected.has(win.id)} onChange={() => toggle(win.id)} />
      ),
    },
    { key: "company", className: "cell-client", header: t("form_lead_company"), render: (win) => twoLines(win.company, win.client_name) },
    { key: "partner", header: t("tab_partner"), render: (win) => win.partner_company || win.partner_name || "—" },
    { key: "value", header: t("wartosc"), render: (win) => formatCurrency(win.value) },
    {
      key: "commission",
      header: t("earn_commission"),
      render: (win) => (win.commission == null ? t("cm_not_calculated") : formatCurrency(win.commission)),
    },
    { key: "date", header: t("col_date"), render: (win) => (win.won_at ? formatDate(win.won_at) : "—") },
  ];

  return (
    <Card
      title={t("cm_pending_wins_title")}
      actions={
        <Button id="confirm-wins-btn" size="sm" disabled={busy || !chosen.length} onClick={() => void confirm()}>
          {t("cm_confirm_selected", { count: chosen.length })}
        </Button>
      }
    >
      <DataTable cards rows={wins} columns={columns} rowKey={(win) => win.id} tableId="wins-table" tbodyId="wins-tbody" />
    </Card>
  );
}
