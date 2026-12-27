import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import type { IntegrationSettings } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button } from "../../../components/FormControls";
import { RowPanel } from "../../../components/RowList";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { KeyForm, KeyTable, live } from "../../integrations/access";
import { errorText } from "../settings/shared";
import { AssistantsRow } from "./AssistantsRow";
import type { Overview } from "./CallLog";

/** Resolves to true when the server took the change. */
export type SaveSettings = (body: Record<string, unknown>) => Promise<boolean>;

/** The rows of assistants and API keys; what is passed in stands between them. */
export function IntegrationsTab({
  settings,
  onSettings,
  children,
}: {
  settings: IntegrationSettings;
  onSettings: (next: IntegrationSettings) => void;
  children?: ReactNode;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  // Undefined until the answer arrives, null when it could not be read.
  const [overview, setOverview] = useState<Overview | null>();
  const [adding, setAdding] = useState(false);

  const loadOverview = useCallback(async () => {
    setOverview(await api.get<Overview>("/api/integrations/admin/connections").catch(() => null));
  }, [api]);
  useEffect(() => void loadOverview(), [loadOverview]);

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

  const keys = live(overview?.keys ?? []);
  return (
    <>
      <AssistantsRow settings={settings} save={save} overview={overview} onRevoked={loadOverview} />
      {children}
      <RowPanel
        id="int-keys"
        name={t("int_keys_title")}
        about={t(overview === null ? "int_load_failed" : "int_keys_about")}
        action={
          <Button id="int-key-add" variant="secondary" size="sm" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Plus size={14} aria-hidden="true" />
            {t("int_key_add")}
          </Button>
        }
      >
        {adding || keys.length ? (
          <>
            {settings.enabled ? null : <p className="notice-box is-warning text-sm">{t("int_keys_wait")}</p>}
            {adding ? <KeyForm prefix="int" onChange={loadOverview} /> : null}
            {keys.length ? <KeyTable items={keys} withPerson onChange={loadOverview} /> : null}
          </>
        ) : null}
      </RowPanel>
    </>
  );
}
