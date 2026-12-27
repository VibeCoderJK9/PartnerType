import { useEffect, useState } from "react";
import type { IntegrationSettings } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, StatusBadge } from "../../../components/FormControls";
import { Fold, RowPanel } from "../../../components/RowList";
import { SwitchRow } from "../../../components/SwitchRow";
import { useI18n } from "../../../i18n";
import { ConnectionTable, live } from "../../integrations/access";
import { ConnectHelp } from "../../integrations/ConnectHelp";
import { Check } from "../settings/shared";
import { CallLog, type Call, type Overview, type UsageRow } from "./CallLog";
import { AccessLimits, DataScope } from "./DataScope";
import type { SaveSettings } from "./IntegrationsTab";

/** Claude and ChatGPT: one line while off, everything about the access once on. */
export function AssistantsRow({ settings, save, overview, onRevoked }: {
  settings: IntegrationSettings;
  save: SaveSettings;
  overview: Overview | null | undefined;
  onRevoked: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { enabled } = settings;
  const [open, setOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    const saved = await save(body);
    setBusy(false);
    setLeaving(false);
    if (saved) setAccepted(false);
    return saved;
  }

  async function switchOff() {
    if (await send({ enabled: false })) setOpen(false);
  }

  const connections = live(overview?.connections ?? []);
  return (
    <RowPanel
      id="int-switches"
      name={t("st_row_assistants")}
      about={t("int_assistants_about")}
      state={<StatusBadge tone={enabled ? "success" : "neutral"}>{t(enabled ? "wh_on" : "wh_off")}</StatusBadge>}
      action={
        <Button
          id={enabled ? "int-details" : "int-enabled"}
          variant={enabled ? "secondary" : "primary"}
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {t(enabled ? "row_change" : "wh_switch_on")}
        </Button>
      }
    >
      {!open ? null : !enabled ? (
        <div className="notice-box is-warning text-sm stack-sm">
          <p>{t("int_eu_warning")}</p>
          <Check id="int-eu-ack" label={t("int_eu_ack")} checked={accepted} onChange={setAccepted} />
          <div>
            <Button
              id="int-enable-confirm"
              size="sm"
              disabled={busy || !accepted}
              onClick={() => void send({ enabled: true, acknowledge_eu_transfer: true })}
            >
              {t("wh_switch_on")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <Fold id="int-connect" name={t("int_connect_title")} open={connections.length === 0}>
            <ConnectHelp prefix="int" url={settings.mcp_url} />
          </Fold>
          <Fold id="int-connections" name={t("int_connections_title")} value={connections.length} open={connections.length > 0}>
            {connections.length > 0 ? (
              <ConnectionTable items={connections} withPerson onChange={onRevoked} />
            ) : (
              <p className="form-hint">{t(overview === null ? "int_load_failed" : "int_connections_empty")}</p>
            )}
          </Fold>
          <Fold id="int-fields" name={t("int_fields_title")} value={`${settings.field_groups.length}/${settings.field_group_catalogue.length - 1}`}>
            <DataScope settings={settings} save={save} />
          </Fold>
          <Fold id="int-limits" name={t("int_limits_title")} value={t("int_limits_value", { n: settings.limits.per_minute })}>
            <AccessLimits settings={settings} save={save} />
          </Fold>
          <Fold name={t("int_log_title")}>
            <Calls overview={overview} />
          </Fold>
          <SwitchRow
            id="int-partners"
            label={t("int_partners_switch")}
            hint={t("int_partners_hint")}
            checked={settings.partners_enabled}
            disabled={busy}
            onChange={(next) => void send({ partners_enabled: next })}
          />
          {leaving ? (
            <div className="notice-box text-sm">
              <p>{t("int_confirm_disable")}</p>
              <div className="action-row">
                <Button id="int-disable-confirm" variant="danger" size="sm" disabled={busy} onClick={() => void switchOff()}>
                  {t("int_disable_confirm")}
                </Button>
                <Button id="int-disable-cancel" variant="secondary" size="sm" onClick={() => setLeaving(false)}>
                  {t("int_cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button id="int-disable" variant="secondary" size="sm" onClick={() => setLeaving(true)}>
                {t("int_switch_off")}
              </Button>
            </div>
          )}
        </>
      )}
    </RowPanel>
  );
}

const ADMIN = "/api/integrations/admin";

function Calls({ overview }: { overview: Overview | null | undefined }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [loaded, setLoaded] = useState(false);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [usage, setUsage] = useState<UsageRow[] | null>(null);
  useEffect(() => {
    void Promise.all([
      api.get<{ calls: Call[] }>(`${ADMIN}/log?limit=50`).then((answer) => setCalls(answer.calls)).catch(() => null),
      api.get<{ usage: UsageRow[] }>(`${ADMIN}/usage?days=30`).then((answer) => setUsage(answer.usage)).catch(() => null),
    ]).then(() => setLoaded(true));
  }, [api]);
  return loaded ? <CallLog overview={overview ?? null} calls={calls} usage={usage} /> : <p className="form-hint">{t("loading")}</p>;
}
