import { useCallback, useEffect, useState } from "react";
import type { IntegrationSettings } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Card } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { ConnectionTable, KeyForm, KeyTable, live } from "../../integrations/access";
import { ConnectHelp } from "../../integrations/ConnectHelp";
import { errorText } from "../settings/shared";
import { AccessSwitches } from "./AccessSwitches";
import { CallLog, type Call, type Overview, type UsageRow } from "./CallLog";
import { DataScope } from "./DataScope";

/** Resolves to true when the server took the change. */
export type SaveSettings = (body: Record<string, unknown>) => Promise<boolean>;

const ADMIN = "/api/integrations/admin";

export function IntegrationsTab({
  settings,
  onSettings,
}: {
  settings: IntegrationSettings;
  onSettings: (next: IntegrationSettings) => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [loaded, setLoaded] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [usage, setUsage] = useState<UsageRow[] | null>(null);

  const loadOverview = useCallback(async () => {
    setOverview(await api.get<Overview>(`${ADMIN}/connections`).catch(() => null));
  }, [api]);

  useEffect(() => {
    void Promise.all([
      loadOverview(),
      api.get<{ calls: Call[] }>(`${ADMIN}/log?limit=50`).then((answer) => setCalls(answer.calls)).catch(() => null),
      api.get<{ usage: UsageRow[] }>(`${ADMIN}/usage?days=30`).then((answer) => setUsage(answer.usage)).catch(() => null),
    ]).then(() => setLoaded(true));
  }, [api, loadOverview]);

  const save: SaveSettings = async (body) => {
    try {
      onSettings(await api.patch<IntegrationSettings>("/api/integrations/settings", body));
      showToast("success", t("int_saved"), t("st_integrations"));
      return true;
    } catch (err) {
      showToast("error", t("int_save_failed"), errorText(err, ""));
      return false;
    }
  };

  const connections = live(overview?.connections ?? []);
  const keys = live(overview?.keys ?? []);
  return (
    <>
      <AccessSwitches settings={settings} save={save} />
      <Card id="int-connect" title={t("int_connect_title")}>
        <ConnectHelp prefix="int" url={settings.mcp_url} />
      </Card>
      {loaded ? (
        <>
          <Card id="int-connections" title={t("int_connections_title")}>
            {connections.length > 0 ? (
              <ConnectionTable items={connections} withPerson onChange={loadOverview} />
            ) : (
              <p className="form-hint">{t(overview ? "int_connections_empty" : "int_load_failed")}</p>
            )}
          </Card>
          <Card id="int-keys" title={t("int_keys_title")}>
            {keys.length > 0 ? (
              <KeyTable items={keys} withPerson onChange={loadOverview} />
            ) : (
              <p className="form-hint">{t(overview ? "int_keys_empty" : "int_load_failed")}</p>
            )}
            <KeyForm prefix="int" onChange={loadOverview} />
          </Card>
          <DataScope settings={settings} save={save} />
          <CallLog overview={overview} calls={calls} usage={usage} />
        </>
      ) : (
        <Card>
          <p className="form-hint">{t("loading")}</p>
        </Card>
      )}
    </>
  );
}
