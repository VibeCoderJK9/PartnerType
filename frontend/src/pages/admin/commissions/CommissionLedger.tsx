import { useEffect, useState } from "react";
import type { Lead, LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Card } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";

/** Every lead with a recorded commission, with the sum. */
export function CommissionLedger() {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.get<{ leads?: Lead[] }>("/api/leads").then(
      (data) => setLeads((data.leads ?? []).filter((lead) => lead.commission != null)), () => setFailed(true));
    api.get<{ stages?: LeadStage[] }>("/api/lead-stages").then((data) => setStages(data.stages ?? []), () => undefined);
  }, [api]);

  const stageName = (key: string | null | undefined) => {
    const stage = stages.find((row) => row.key === key);
    return stage ? labels.stage(stage) : "—";
  };

  return (
    <Card title={t("naliczone_prowizje")}>
      {failed ? <p role="alert">{t("nie_udalo_sie_wczytac_danych_sprobuj_ponownie")}</p> : null}
      {leads && !leads.length ? <p className="text-sm text-tertiary">{t("brak_naliczonych_prowizji")}</p> : null}
      {leads?.length ? (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>{["lead", "klient", "partner", "wartosc", "prowizja", "status"].map((key) => <th key={key}>{t(key)}</th>)}</tr>
            </thead>
            <tbody id="ledger-tbody">
              {leads.map((lead) => (
                <tr key={lead.id}>
                  <td><a href={`/admin/leads?lead=${encodeURIComponent(lead.id)}`}>{lead.id}</a></td>
                  <td>{lead.company}</td>
                  <td>{lead.partner_name || "—"}</td>
                  <td>{formatCurrency(Number(lead.value || 0))}</td>
                  <td>{formatCurrency(Number(lead.commission))}</td>
                  <td>{stageName(lead.status)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>{t("cm_total")}</td>
                <td id="ledger-total" className="font-semibold">
                  {formatCurrency(leads.reduce((sum, lead) => sum + Number(lead.commission), 0))}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
