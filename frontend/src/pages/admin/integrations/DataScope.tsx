import { useState, type FormEvent } from "react";
import type { IntegrationSettings } from "../../../api/types";
import { Button, Card, FormField, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { Check } from "../settings/shared";
import type { SaveSettings } from "./IntegrationsTab";

/** Which groups of fields an assistant may read, and how often one connection may ask. */
export function DataScope({ settings, save }: { settings: IntegrationSettings; save: SaveSettings }) {
  const { t } = useI18n();
  // The base fields are always visible, so there is nothing to choose.
  const groups = settings.field_group_catalogue.map(({ key }) => key).filter((key) => key !== "base");
  const caps = settings.operator_caps;
  const [chosen, setChosen] = useState(settings.field_groups);
  const [minute, setMinute] = useState(String(settings.limits.per_minute));
  const [day, setDay] = useState(String(settings.limits.per_day));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    await save(body);
    setBusy(false);
  }

  function saveLimits(e: FormEvent) {
    e.preventDefault();
    for (const [id, value, cap] of [
      ["int-limit-minute", minute, caps.rate_per_minute],
      ["int-limit-day", day, caps.rate_per_day],
    ] as const) {
      const whole = /^\d+$/.test(value.trim()) && Number(value) >= 1;
      if (whole && Number(value) <= cap) continue;
      setError(whole ? t("int_limit_above_cap", { cap }) : t("int_limit_invalid"));
      document.getElementById(id)?.focus();
      return;
    }
    setError("");
    void send({ rate_per_minute: Number(minute), rate_per_day: Number(day) });
  }

  return (
    <Card id="int-fields" title={t("int_fields_title")}>
      <p className="form-hint">{t("int_fields_hint")}</p>
      <div className="stack-xs">
        {groups.map((key) => (
          <Check
            key={key}
            id={`int-group-${key}`}
            label={t(`int_group_${key}`)}
            checked={chosen.includes(key)}
            onChange={(next) => setChosen((now) => (next ? [...now, key] : now.filter((one) => one !== key)))}
          />
        ))}
      </div>
      <Button
        id="int-fields-save"
        size="sm"
        disabled={busy}
        onClick={() => void send({ field_groups: groups.filter((key) => chosen.includes(key)) })}
      >
        {t("int_save")}
      </Button>

      <h4 className="section-title">{t("int_limits_title")}</h4>
      <form noValidate onSubmit={saveLimits}>
        <div className="inline-form">
          <FormField
            label={t("int_limit_per_minute")}
            htmlFor="int-limit-minute"
            hint={t("int_limit_operator_cap", { cap: caps.rate_per_minute })}
          >
            <TextInput
              id="int-limit-minute"
              type="number"
              min={1}
              max={caps.rate_per_minute}
              value={minute}
              onChange={(e) => setMinute(e.target.value)}
            />
          </FormField>
          <FormField
            label={t("int_limit_per_day")}
            htmlFor="int-limit-day"
            hint={t("int_limit_operator_cap", { cap: caps.rate_per_day })}
          >
            <TextInput
              id="int-limit-day"
              type="number"
              min={1}
              max={caps.rate_per_day}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </FormField>
        </div>
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <Button id="int-limits-save" type="submit" size="sm" disabled={busy}>
          {t("int_save")}
        </Button>
      </form>
    </Card>
  );
}
