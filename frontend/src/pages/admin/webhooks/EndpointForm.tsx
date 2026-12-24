import { useState, type FormEvent } from "react";
import { ApiError } from "../../../api/client";
import type { WebhookEndpoint } from "../../../api/types";
import { Button, FormField, TextInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { ErrorBox } from "../settings/shared";
import { eventLabel, refusalText } from "./labels";

export interface EndpointDraft {
  url: string;
  events: string[];
  description: string;
}

/** Adds an address, or edits the given one. */
export function EndpointForm({
  endpoint,
  events,
  onSave,
  onCancel,
}: {
  endpoint: WebhookEndpoint | null;
  events: string[];
  onSave: (draft: EndpointDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [description, setDescription] = useState(endpoint?.description ?? "");
  const [chosen, setChosen] = useState<string[]>(endpoint?.events ?? []);
  const [errors, setErrors] = useState<{ url?: string; events?: string; description?: string; form?: string }>({});
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const picked = events.filter((type) => chosen.includes(type));
    if (picked.length === 0) {
      setErrors({ events: t("wh_pick_events") });
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await onSave({ url: url.trim(), events: picked, description: description.trim() });
    } catch (err) {
      setSaving(false);
      const code = err instanceof ApiError ? err.code : undefined;
      const text = refusalText(t, err);
      if (code === "invalid_url") {
        setErrors({ url: text });
        document.getElementById("wh-url")?.focus();
      } else if (code === "invalid_description") {
        setErrors({ description: text });
        document.getElementById("wh-description")?.focus();
      } else if (code === "invalid_events") setErrors({ events: t("wh_pick_events") });
      else setErrors({ form: text });
    }
  }

  return (
    <form id="wh-form" className="notice-box" noValidate onSubmit={(e) => void save(e)}>
      <div className="font-medium text-primary">{t(endpoint ? "wh_edit_title" : "wh_add")}</div>
      <FormField label={t("wh_address")} htmlFor="wh-url" hint={t("wh_address_hint")} error={errors.url}>
        <TextInput
          id="wh-url"
          type="url"
          maxLength={500}
          autoComplete="off"
          placeholder="https://hooks.example.com/partnertype"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </FormField>
      <FormField
        label={t("wh_description")}
        htmlFor="wh-description"
        hint={t("wh_description_hint")}
        error={errors.description}
      >
        <TextInput
          id="wh-description"
          maxLength={100}
          autoComplete="off"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
      <div className="form-group">
        <div className="form-label">{t("wh_events")}</div>
        <div className="wh-events-grid">
          {events.map((type) => (
            <label key={type} className="checkbox-inline text-sm">
              <input
                type="checkbox"
                name="wh-events"
                value={type}
                checked={chosen.includes(type)}
                onChange={(e) =>
                  setChosen((now) => (e.target.checked ? [...now, type] : now.filter((one) => one !== type)))
                }
              />
              <span>{eventLabel(t, type)}</span>
            </label>
          ))}
        </div>
        {errors.events ? (
          <div className="form-error text-xs text-danger" role="alert">
            {errors.events}
          </div>
        ) : null}
      </div>
      <ErrorBox>{errors.form}</ErrorBox>
      <div className="action-row">
        <Button id="wh-save" type="submit" size="sm" disabled={saving}>
          {t("wh_save")}
        </Button>
        <Button id="wh-cancel" variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          {t("wh_cancel")}
        </Button>
      </div>
    </form>
  );
}
