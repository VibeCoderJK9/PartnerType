import { useEffect, useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, FormField, UnitInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { Check, ErrorBox, errorText, useList } from "./shared";

interface BlockRow {
  id: string;
  name_key: string;
  description_key: string;
  enabled: boolean;
  config: Record<string, number>;
  config_fields: { name: string; label_key: string; default: number; min: number; max: number }[];
  scheduled: boolean;
}

export function BlocksSettings() {
  const { t } = useI18n();
  const { items, error, reload } = useList<BlockRow>("/api/blocks", "blocks");
  return (
    <div className="stack-md">
      <p className="text-sm text-muted">{t("st_blocks_intro")}</p>
      <ErrorBox>{error}</ErrorBox>
      {items.map((block) => (
        <BlockCard key={block.id} block={block} onSaved={reload} />
      ))}
    </div>
  );
}

function BlockCard({ block, onSaved }: { block: BlockRow; onSaved: () => Promise<boolean> }) {
  const { api } = useAuth();
  const { t, plural } = useI18n();
  const { showToast } = useToast();
  const [enabled, setEnabled] = useState(block.enabled);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState("");
  const path = `/api/blocks/${encodeURIComponent(block.id)}`;

  useEffect(() => {
    setEnabled(block.enabled);
    setConfig(Object.fromEntries(block.config_fields.map((f) => [f.name, String(block.config[f.name] ?? f.default)])));
  }, [block]);

  async function save() {
    try {
      const numbers = Object.fromEntries(Object.entries(config).map(([name, value]) => [name, Number(value)]));
      await api.patch(path, { enabled, config: numbers });
      await onSaved();
      showToast("success", t("st_block_saved"), t(block.name_key));
    } catch (err) {
      showToast("error", t("st_block_save_failed"), errorText(err, ""));
    }
  }

  async function run() {
    try {
      const { result } = await api.post<{ result: { checked?: number; reminded?: number } }>(`${path}/run`, {});
      setOutcome(t("st_block_run_result", { checked: result.checked ?? 0, reminded: result.reminded ?? 0 }));
    } catch (err) {
      showToast("error", t("st_block_run_failed"), errorText(err, ""));
    }
  }

  return (
    <Card title={t(block.name_key)}>
      <div className="stack-sm">
        <p className="text-sm text-secondary">{t(block.description_key)}</p>
        <Check label={t("st_block_enabled")} checked={enabled} onChange={setEnabled} />
        {block.config_fields.map((field) => (
          <FormField key={field.name} label={t(field.label_key)} htmlFor={`block-${block.id}-${field.name}`}>
            <UnitInput
              id={`block-${block.id}-${field.name}`}
              unit={plural(Number(config[field.name]), "unit_day")}
              min={field.min}
              max={field.max}
              value={config[field.name] ?? ""}
              onChange={(e) => setConfig({ ...config, [field.name]: e.target.value })}
            />
          </FormField>
        ))}
        <div className="action-row">
          <Button onClick={() => void save()}>{t("st_block_save")}</Button>
          {block.scheduled ? (
            <Button
              variant="secondary"
              disabled={!block.enabled}
              title={block.enabled ? undefined : t("st_block_off_hint")}
              onClick={() => void run()}
            >
              {t("st_block_run_now")}
            </Button>
          ) : null}
        </div>
        <div className="form-hint" aria-live="polite">
          {outcome}
        </div>
      </div>
    </Card>
  );
}
