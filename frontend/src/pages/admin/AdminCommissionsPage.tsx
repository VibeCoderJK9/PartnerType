import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Payout } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { PartnerRates } from "./commissions/PartnerRates";

interface PendingWin {
  id: string;
  company: string;
  client_name?: string;
  partner_name?: string;
  partner_company?: string;
  value: number;
  commission: number | null;
  won_at?: string;
}

interface OutstandingPartner {
  partner_id: number;
  name: string;
  company?: string;
  amount: number;
  lead_count?: number;
}

interface OwedPeriod {
  period_type: string;
  period_key: string;
  amount: number;
  lead_count?: number;
}

interface EvidenceEntry {
  kind: "commission" | "bonus";
  lead_id: string | null;
  bonus_id?: number;
  company: string;
  company_en?: string;
  partner_name?: string;
  partner_id: number;
  period_key: string;
  amount: number;
  paid_at: string;
}

type TabId = "tab-wins" | "tab-settle" | "tab-evidence" | "tab-rates";

/** Parts of the screen that other screens link to with ?tab=. */
const LINKED_TABS: Record<string, TabId> = { evidence: "tab-evidence", rates: "tab-rates" };

export function AdminCommissionsPage() {
  const { api } = useAuth();
  const { lang, t, formatCurrency, formatDate, pluralize } = useI18n();
  const { showToast } = useToast();
  const [params] = useSearchParams();

  const [activeTab, setActiveTab] = useState<TabId>(
    () => LINKED_TABS[params.get("tab") ?? ""] ?? "tab-wins",
  );
  const [wins, setWins] = useState<PendingWin[]>([]);
  const [selectedWins, setSelectedWins] = useState<Set<string>>(new Set());
  const [settlement, setSettlement] = useState<OutstandingPartner[]>([]);
  const [evidence, setEvidence] = useState<EvidenceEntry[]>([]);
  const [payoutPartner, setPayoutPartner] = useState<OutstandingPartner | null>(null);
  const [owedMonths, setOwedMonths] = useState<OwedPeriod[]>([]);
  const [owedQuarters, setOwedQuarters] = useState<OwedPeriod[]>([]);
  const [partnerHistory, setPartnerHistory] = useState<Payout[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const loadAll = useCallback(async () => {
    const read = async <T,>(url: string, take: (body: T) => void) => {
      try {
        take(await api.get<T>(url));
        return true;
      } catch {
        return false;
      }
    };
    const done = await Promise.all([
      read<{ wins?: PendingWin[] }>("/api/payouts/pending-wins", (body) => setWins(body.wins ?? [])),
      read<{ partners?: OutstandingPartner[] }>("/api/payouts/outstanding", (body) => setSettlement(body.partners ?? [])),
      read<{ entries?: EvidenceEntry[] }>("/api/payouts/evidence", (body) => setEvidence(body.entries ?? [])),
    ]);
    setFailed(done.includes(false));
  }, [api]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function toggleWin(id: string, checked: boolean) {
    setSelectedWins((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function confirmSelectedWins() {
    const ids = [...selectedWins];
    if (ids.length === 0 || busy) return;
    const worth = wins.reduce((sum, win) => sum + (selectedWins.has(win.id) ? Number(win.commission ?? 0) : 0), 0);
    const question = t("cm_confirm_wins_q", { wins: pluralize(ids.length, "unit_win_accusative") });
    if (!window.confirm(question + t("cm_confirm_wins_amount", { amount: formatCurrency(worth) }))) return;
    setBusy(true);
    try {
      const res = await api.post<{ confirmed?: number }>("/api/payouts/confirm-wins", { lead_ids: ids });
      setSelectedWins(new Set());
      showToast("success", t("toast_confirmed"), t("cm_wins_settled", { count: res.confirmed ?? ids.length }));
      await loadAll();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function openPayoutPanel(partner: OutstandingPartner) {
    setPayoutPartner(partner);
    const [owedRes, histRes] = await Promise.all([
      api.get<{ months?: OwedPeriod[]; quarters?: OwedPeriod[] }>(`/api/payouts/partner/${partner.partner_id}`),
      api.get<{ payouts?: Payout[] }>(`/api/payouts/partner/${partner.partner_id}/history`),
    ]);
    setOwedMonths(Array.isArray(owedRes.months) ? owedRes.months : []);
    setOwedQuarters(Array.isArray(owedRes.quarters) ? owedRes.quarters : []);
    setPartnerHistory(Array.isArray(histRes.payouts) ? histRes.payouts : []);
  }

  async function markPaid(partner: OutstandingPartner, entry: OwedPeriod) {
    if (
      !window.confirm(
        t("cm_mark_paid_q", {
          amount: formatCurrency(entry.amount),
          name: partner.name,
          period: entry.period_key,
        }),
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api.post("/api/payouts", {
        partner_id: partner.partner_id,
        period_type: entry.period_type,
        period_key: entry.period_key,
      });
      showToast("success", t("cm_payout_recorded"), `${formatCurrency(entry.amount)} — ${entry.period_key}`);
      await loadAll();
      await openPayoutPanel(partner);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function reversePayout(partner: OutstandingPartner, payout: Payout) {
    const question = t("cm_reverse_q", { amount: formatCurrency(payout.amount), period: payout.period_key });
    if (busy || !window.confirm(question + t("cm_reverse_hint"))) return;
    setBusy(true);
    try {
      await api.post(`/api/payouts/${payout.id}/reverse`, {});
      showToast("success", t("cm_payout_reversed"), payout.period_key);
      await loadAll();
      await openPayoutPanel(partner);
    } catch (err) {
      showToast("error", t("cm_payout_not_reversed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  const twoLines = (first: string, second?: string) => (
    <>
      <div>{first}</div>
      <div className="text-xs text-tertiary">{second}</div>
    </>
  );
  const winCols: Column<PendingWin>[] = [
    {
      key: "pick",
      header: "",
      render: (w) => (
        <input
          type="checkbox"
          aria-label={w.company}
          checked={selectedWins.has(w.id)}
          onChange={(e) => toggleWin(w.id, e.target.checked)}
        />
      ),
    },
    { key: "company", header: t("form_lead_company"), render: (w) => twoLines(w.company, w.client_name) },
    { key: "partner", header: t("tab_partner"), render: (w) => w.partner_company || w.partner_name || "—" },
    { key: "value", header: t("form_lead_value"), render: (w) => formatCurrency(w.value) },
    {
      key: "commission",
      header: t("nav_commissions"),
      render: (w) => (w.commission == null ? t("cm_not_calculated") : formatCurrency(w.commission)),
    },
    { key: "date", header: t("col_date"), render: (w) => (w.won_at ? formatDate(w.won_at) : "—") },
  ];
  const settlementCols: Column<OutstandingPartner>[] = [
    { key: "partner", header: t("tab_partner"), render: (row) => twoLines(row.name, row.company) },
    { key: "amount", header: t("cm_payable"), render: (row) => formatCurrency(row.amount) },
    {
      key: "settle",
      header: "",
      render: (row) => (
        <Button size="sm" onClick={() => void openPayoutPanel(row)}>
          {t("cm_settle")}
        </Button>
      ),
    },
  ];
  const evidenceCols: Column<EvidenceEntry>[] = [
    { key: "partner", header: t("tab_partner"), render: (p) => p.partner_name || `#${p.partner_id}` },
    { key: "company", header: t("form_lead_company"), render: (p) => (lang === "en" && p.company_en ? p.company_en : p.company) },
    { key: "period", header: t("earn_col_period"), render: (p) => p.period_key },
    { key: "amount", header: t("aff_col_amount"), render: (p) => formatCurrency(p.amount) },
    { key: "date", header: t("col_date"), render: (p) => formatDate(p.paid_at) },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("system_prowizji")}
      headerActions={
        <a className="btn btn-secondary btn-sm" href="/api/export/commissions" download>
          CSV
        </a>
      }
    >
      <div className="tabs-bar" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        <Button
          variant={activeTab === "tab-wins" ? "primary" : "secondary"}
          size="sm"
          data-tab="tab-wins"
          onClick={() => setActiveTab("tab-wins")}
        >
          {t("cm_pending_wins_title")} ({wins.length})
        </Button>
        <Button
          variant={activeTab === "tab-settle" ? "primary" : "secondary"}
          size="sm"
          data-tab="tab-settle"
          onClick={() => setActiveTab("tab-settle")}
        >
          {t("cm_settle")} ({settlement.length})
        </Button>
        <Button
          variant={activeTab === "tab-evidence" ? "primary" : "secondary"}
          size="sm"
          data-tab="tab-evidence"
          onClick={() => setActiveTab("tab-evidence")}
        >
          {t("cm_pay_summary")} ({evidence.length})
        </Button>
        <Button
          variant={activeTab === "tab-rates" ? "primary" : "secondary"}
          size="sm"
          data-tab="tab-rates"
          onClick={() => setActiveTab("tab-rates")}
        >
          {t("stawki_partnerow")}
        </Button>
      </div>

      {failed ? (
        <Card>
          <div role="alert" className="stack-sm">
            <p>{t("nie_udalo_sie_wczytac_danych_sprobuj_ponownie")}</p>
            <div>
              <Button size="sm" onClick={() => void loadAll()}>{t("retry")}</Button>
            </div>
          </div>
        </Card>
      ) : null}

      <section id="tab-wins" className={`tab-pane ${activeTab === "tab-wins" ? "active" : ""}`.trim()} hidden={activeTab !== "tab-wins"}>
        <Card
          title={t("cm_pending_wins_title")}
          actions={
            selectedWins.size > 0 ? (
              <Button id="confirm-wins-btn" size="sm" disabled={busy} onClick={() => void confirmSelectedWins()}>
                {t("cm_confirm_selected", { count: selectedWins.size })}
              </Button>
            ) : null
          }
        >
          <DataTable rows={wins} columns={winCols} rowKey={(w) => w.id} tableId="wins-table" tbodyId="wins-tbody" />
        </Card>
      </section>

      <section id="tab-settle" className={`tab-pane ${activeTab === "tab-settle" ? "active" : ""}`.trim()} hidden={activeTab !== "tab-settle"}>
        <Card title={t("cm_settle")}>
          <DataTable rows={settlement} columns={settlementCols} rowKey={(row) => row.partner_id} tbodyId="settlement-tbody" />
        </Card>

        {payoutPartner ? (
          <Card
            id="payout-panel"
            title={`${t("cm_settle")} — ${payoutPartner.name}`}
            actions={
              <Button variant="secondary" size="sm" onClick={() => setPayoutPartner(null)}>
                {t("action_close")}
              </Button>
            }
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div>
                <h4 className="text-sm">{t("earn_period_month")}</h4>
                <div id="payout-months" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {owedMonths.length === 0 ? (
                    <p className="text-xs text-tertiary">{t("cm_nothing_unsettled")}</p>
                  ) : (
                    owedMonths.map((m) => (
                      <div key={m.period_key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span>
                          {m.period_key} · <strong>{formatCurrency(m.amount)}</strong>
                        </span>
                        <Button size="sm" disabled={busy} onClick={() => void markPaid(payoutPartner, m)}>
                          {t("cm_paid")}
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {owedQuarters.length > 0 ? (
                <div id="payout-quarters">
                  {owedQuarters.map((q) => (
                    <div key={q.period_key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span>
                        {q.period_key} · <strong>{formatCurrency(q.amount)}</strong>
                      </span>
                      <Button size="sm" disabled={busy} onClick={() => void markPaid(payoutPartner, q)}>
                        {t("cm_paid")}
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div id="payout-history">
                <h4 className="text-sm">{t("earn_payouts_title")}</h4>
                {partnerHistory.map((p) => (
                  <div key={p.id} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0" }}>
                    <span>
                      {p.period_key} · {formatCurrency(p.amount)}
                    </span>
                    {p.reversed_at ? (
                      <span className="text-xs text-tertiary">{t("cm_reversed_on", { date: formatDate(p.reversed_at) })}</span>
                    ) : (
                      <span className="action-row">
                        <span className="text-xs text-tertiary">{formatDate(p.paid_at)}</span>
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void reversePayout(payoutPartner, p)}>
                          {t("cm_undo")}
                        </Button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Card>
        ) : null}
      </section>

      <section id="tab-evidence" className={`tab-pane ${activeTab === "tab-evidence" ? "active" : ""}`.trim()} hidden={activeTab !== "tab-evidence"}>
        <Card title={t("cm_pay_summary")}>
          <DataTable
            rows={evidence}
            columns={evidenceCols}
            rowKey={(p) => (p.kind === "bonus" ? `bonus-${p.bonus_id}` : `lead-${p.lead_id}`)}
            tbodyId="evidence-tbody"
          />
        </Card>
      </section>

      {activeTab === "tab-rates" ? (
        <section id="tab-rates" className="tab-pane active">
          <PartnerRates onOwedChange={() => void loadAll()} />
        </section>
      ) : null}
    </AppShell>
  );
}
