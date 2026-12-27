import { useCallback, useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card } from "../../components/FormControls";
import { Tabs } from "../../components/Tabs";
import { useI18n } from "../../i18n";
import { PaidOut, type Evidence } from "./commissions/PaidOut";
import { Payable, type OutstandingPartner } from "./commissions/Payable";
import { PendingWins, type PendingWin } from "./commissions/PendingWins";

/** Addresses from before the three steps. A partner's rate is in the partner's details. */
const MOVED: Record<string, string> = { evidence: "/admin/commissions#evidence", rates: "/admin/partners" };

export function AdminCommissionsPage() {
  const { api } = useAuth();
  const { t } = useI18n();
  const [params] = useSearchParams();
  const [wins, setWins] = useState<PendingWin[]>([]);
  const [owed, setOwed] = useState<OutstandingPartner[]>([]);
  const [evidence, setEvidence] = useState<Evidence>({});
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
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
      read<{ partners?: OutstandingPartner[] }>("/api/payouts/outstanding", (body) => setOwed(body.partners ?? [])),
      read<Evidence>("/api/payouts/evidence", setEvidence),
    ]);
    setFailed(done.includes(false));
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const moved = MOVED[params.get("tab") ?? ""];
  if (moved) return <Navigate to={moved} replace />;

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
      {failed ? (
        <Card>
          <div role="alert" className="stack-sm">
            <p>{t("nie_udalo_sie_wczytac_danych_sprobuj_ponownie")}</p>
            <div>
              <Button size="sm" onClick={() => void load()}>{t("retry")}</Button>
            </div>
          </div>
        </Card>
      ) : null}
      <Tabs
        tabs={[
          { id: "wins", label: `${t("cm_pending_approval")} (${wins.length})`, content: <PendingWins wins={wins} onChanged={load} /> },
          { id: "settle", label: `${t("cm_payable")} (${owed.length})`, content: <Payable partners={owed} onChanged={load} /> },
          {
            id: "evidence",
            label: t("earn_col_paid"),
            content: <PaidOut evidence={evidence} showAccrued={params.has("accrued")} onChanged={load} />,
          },
        ]}
      />
    </AppShell>
  );
}
