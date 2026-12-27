import { useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, UnitInput } from "../../../components/FormControls";
import { Switch } from "../../../components/SwitchRow";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { SettingRow } from "./parts";
import { ErrorBox, errorText, useAtOnce, useList, useNumberCheck } from "./shared";

interface BlockRow {
  id: string;
  name_key: string;
  description_key: string;
  enabled: boolean;
  config: Record<string, number>;
  config_fields: { name: string; label_key: string; default: number; min: number; max: number }[];
  scheduled: boolean;
}

/** Every plugin on a card of its own: what it does, its switch and its numbers. */
export function BlocksSettings() {
  const { t } = useI18n();
  const { items, error, change } = useList<BlockRow>("/api/blocks", "blocks");
  return (
    <div className="set-page stack-md">
      <p className="set-lead">{t("st_blocks_intro")}</p>
      <ErrorBox>{error}</ErrorBox>
      {items.map((block) => (
        <BlockCard key={block.id} block={block} change={change} />
      ))}
    </div>
  );
}

function BlockCard({ block, change }: { block: BlockRow; change: (write: () => Promise<unknown>) => Promise<void> }) {
  const { api } = useAuth();
  const { t, plural, pluralize } = useI18n();
  const { showToast } = useToast();
  const atOnce = useAtOnce();
  const check = useNumberCheck();
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState("");
  const path = `/api/blocks/${encodeURIComponent(block.id)}`;
  const name = t(block.name_key);
  const numbers = Object.fromEntries(block.config_fields.map((field) => [field.name, String(block.config[field.name] ?? field.default)]));
  const save = (enabled: boolean, config: Record<string, string>) =>
    change(() => api.patch(path, { enabled, config: Object.fromEntries(Object.entries(config).map(([key, value]) => [key, Number(value)])) }));

  async function run() {
    try {
      const { result } = await api.post<{ result: { checked?: number; reminded?: number } }>(`${path}/run`, {});
      setOutcome(t("st_block_run_result", { checked: result.checked ?? 0, reminded: result.reminded ?? 0 }));
    } catch (err) {
      showToast("error", t("st_block_run_failed"), errorText(err, ""));
    }
  }

  return (
    <section className="card set-card">
      <div className="set-head">
        <h2 className="set-heading">{name}</h2>
        <Switch label={name} checked={block.enabled} onChange={(on) => void atOnce(name, () => save(on, numbers))} />
      </div>
      <p className="set-lead">{t(block.description_key)}</p>
      <ul className="set-rows">
        {block.config_fields.map((field) => (
          <SettingRow
            key={field.name}
            name={t(field.label_key)}
            value={pluralize(Number(numbers[field.name]), "unit_day")}
            onOpen={() => setOpen(true)}
          />
        ))}
      </ul>
      {block.scheduled ? (
        <div className="set-foot">
          <Button variant="secondary" size="sm" disabled={!block.enabled} onClick={() => void run()}>
            {t("st_block_run_now")}
          </Button>
          <span className="set-about" aria-live="polite">{block.enabled ? outcome : t("st_block_off_hint")}</span>
        </div>
      ) : null}
      {open ? (
        <EditPanel
          title={name}
          start={numbers}
          problem={(draft) => block.config_fields.map((field) => check(draft[field.name] ?? "", field.min, field.max)).find(Boolean)}
          onSave={(draft) => save(block.enabled, draft)}
          onClose={() => setOpen(false)}
        >
          {(draft, set) => block.config_fields.map((field) => (
            <FormField key={field.name} label={t(field.label_key)} htmlFor={`block-${block.id}-${field.name}`}>
              <UnitInput
                id={`block-${block.id}-${field.name}`}
                unit={plural(Number(draft[field.name]), "unit_day")}
                min={field.min}
                max={field.max}
                value={draft[field.name] ?? ""}
                onChange={(e) => set({ [field.name]: e.target.value })}
              />
            </FormField>
          ))}
        </EditPanel>
      ) : null}
    </section>
  );
}
