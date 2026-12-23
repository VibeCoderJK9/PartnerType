import { useState } from "react";
import type { IntegrationSettings } from "../../../api/types";
import { Button, Card, StatusBadge } from "../../../components/FormControls";
import { SwitchRow } from "../../../components/SwitchRow";
import { useI18n } from "../../../i18n";
import { Check } from "../settings/shared";
import type { SaveSettings } from "./IntegrationsTab";

/** Whether anyone outside may connect at all, and whether partners may too. */
export function AccessSwitches({ settings, save }: { settings: IntegrationSettings; save: SaveSettings }) {
  const { t } = useI18n();
  const [accepted, setAccepted] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const { enabled } = settings;

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    if (await save(body)) setAccepted(false);
    setLeaving(false);
    setBusy(false);
  }

  return (
    <Card id="int-switches" title={t("int_switches_title")}>
      <StatusBadge tone={enabled ? "success" : "neutral"}>{t(enabled ? "int_status_on" : "int_status_off")}</StatusBadge>
      {enabled ? null : (
        <div className="notice-box is-warning text-sm">
          <p>{t("int_eu_warning")}</p>
          <Check id="int-eu-ack" label={t("int_eu_ack")} checked={accepted} onChange={setAccepted} />
        </div>
      )}
      <SwitchRow
        id="int-enabled"
        label={t("int_switch_label")}
        checked={enabled}
        disabled={busy || (!enabled && !accepted)}
        onChange={(next) =>
          next ? void send({ enabled: true, acknowledge_eu_transfer: true }) : setLeaving(true)
        }
      />
      {enabled && leaving ? (
        <div className="notice-box text-sm">
          <p>{t("int_confirm_disable")}</p>
          <div className="action-row">
            <Button
              id="int-disable-confirm"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => void send({ enabled: false })}
            >
              {t("int_disable_confirm")}
            </Button>
            <Button id="int-disable-cancel" variant="secondary" size="sm" onClick={() => setLeaving(false)}>
              {t("int_cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      <SwitchRow
        id="int-partners"
        label={t("int_partners_switch")}
        hint={t("int_partners_hint")}
        checked={settings.partners_enabled}
        disabled={busy}
        onChange={(next) => void send({ partners_enabled: next })}
      />
    </Card>
  );
}
