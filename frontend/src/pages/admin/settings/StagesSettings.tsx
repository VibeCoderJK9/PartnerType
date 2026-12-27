import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import type { LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, FormField, StatusBadge, TextInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { AutosaveInput, EnglishToggle, ErrorBox, errorText, useList, type EnglishNames } from "./shared";

const MAX_STAGES = 6;
const DEFAULT_COLOR = "#6246ea";

export function StagesSettings({ english }: { english: EnglishNames }) {
  const { api } = useAuth();
  const { lang, t } = useI18n();
  const { showToast } = useToast();
  const { items, error, change } = useList<LeadStage>("/api/lead-stages", "stages");
  const [adding, setAdding] = useState(false);

  const own = items.filter((s) => !s.is_terminal);
  const final = items.filter((s) => s.is_terminal);
  const full = own.length >= MAX_STAGES;
  const [savedId, setSavedId] = useState<number | null>(null);

  useEffect(() => {
    if (savedId === null) return;
    const timer = window.setTimeout(() => setSavedId(null), 2500);
    return () => window.clearTimeout(timer);
  }, [savedId]);

  async function patch(stage: LeadStage, body: object) {
    const saved = await change(() => api.patch(`/api/lead-stages/${stage.id}`, body));
    setSavedId(saved ? stage.id : null);
    return saved;
  }

  function move(index: number, step: number) {
    const order = own.slice();
    const [stage] = order.splice(index, 1);
    if (!stage) return;
    order.splice(index + step, 0, stage);
    void change(() =>
      Promise.all(
        order.flatMap((s, i) => (s.sort_order === i ? [] : [api.patch(`/api/lead-stages/${s.id}`, { sort_order: i })])),
      ),
    );
  }

  async function remove(stage: LeadStage) {
    if (!window.confirm(t("st_stage_remove_confirm", { name: stage.name }))) return;
    if (await change(() => api.delete(`/api/lead-stages/${stage.id}`))) {
      showToast("success", t("st_removed"), t("st_stage_removed_detail", { name: stage.name }));
    }
  }

  return (
    <Card
      title={t("st_topic_stages")}
      actions={
        <Button size="sm" disabled={full} onClick={() => setAdding(true)}>
          {t("st_add_stage")}
        </Button>
      }
    >
      <div className="stack-sm">
        <p className="text-xs text-muted">{t("st_stage_funnel_hint")}</p>
        <EnglishToggle english={english} />
        <ErrorBox>{error}</ErrorBox>
        <ol className="settings-rows" id="stage-list">
          {own.map((stage, i) => (
            <li key={stage.id} className="settings-row">
              <AutosaveInput
                type="color"
                className="color-input"
                aria-label={t("st_stage_color")}
                value={stage.color || DEFAULT_COLOR}
                onSave={(color) => patch(stage, { color })}
              />
              <AutosaveInput
                aria-label={t("st_stage_name")}
                maxLength={100}
                value={stage.name}
                onSave={(name) => patch(stage, { name })}
              />
              {english.shown ? (
                <AutosaveInput
                  aria-label={t("st_stage_name_en")}
                  placeholder={t("st_stage_name_en")}
                  maxLength={100}
                  value={stage.name_en || ""}
                  onSave={(name_en) => patch(stage, { name_en })}
                />
              ) : null}
              {savedId === stage.id ? (
                <span role="status" className="text-xs text-muted">
                  {t("st_saved")}
                </span>
              ) : null}
              <Button variant="ghost" size="sm" aria-label={t("przesun_etap_w_gore")} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={16} aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="sm" aria-label={t("przesun_etap_w_dol")} disabled={i === own.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={16} aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="sm" aria-label={t("usun_etap")} onClick={() => void remove(stage)}>
                <Trash2 size={16} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted">
          {t(full ? "st_stages_limit_reached" : "st_stages_used", { used: own.length, max: MAX_STAGES })}
        </p>
        <div>
          <strong className="text-sm">{t("etapy_koncowe_stale")}</strong>
          <p className="text-xs text-muted">{t("st_terminal_hint")}</p>
          <div className="action-row">
            {final.map((stage) => (
              <StatusBadge key={stage.id}>{lang !== "pl" && stage.name_en ? stage.name_en : stage.name}</StatusBadge>
            ))}
          </div>
        </div>
      </div>
      {adding ? (
        <NewStage
          onClose={() => setAdding(false)}
          onCreate={async (body) => {
            // Awaited apart from change(): a refusal belongs in the dialog, which stays open.
            await api.post("/api/lead-stages", body);
            setAdding(false);
            await change(async () => undefined);
            showToast("success", t("st_added"), t("st_stage_added", { name: body.name }));
          }}
        />
      ) : null}
    </Card>
  );
}

interface StageDraft {
  name: string;
  name_en: string;
  color: string;
}

function NewStage({ onClose, onCreate }: { onClose: () => void; onCreate: (body: StageDraft) => Promise<void> }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<StageDraft>({ name: "", name_en: "", color: DEFAULT_COLOR });
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { ...draft, name: draft.name.trim(), name_en: draft.name_en.trim() };
    if (!body.name) {
      setError(t("st_name_required"));
      return;
    }
    try {
      await onCreate(body);
    } catch (err) {
      setError(errorText(err, t("st_save_failed")));
    }
  }

  return (
    <Modal open onClose={onClose} title={t("st_new_stage")} id="stage-modal">
      <form onSubmit={submit} className="stack-sm">
        <FormField label={t("st_stage_name")} htmlFor="new-stage-name" required>
          <TextInput
            id="new-stage-name"
            maxLength={100}
            placeholder={t("st_stage_example")}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </FormField>
        <FormField label={t("st_stage_name_en")} htmlFor="new-stage-name-en">
          <TextInput
            id="new-stage-name-en"
            maxLength={100}
            value={draft.name_en}
            onChange={(e) => setDraft({ ...draft, name_en: e.target.value })}
          />
        </FormField>
        <FormField label={t("st_stage_color")} htmlFor="new-stage-color">
          <TextInput
            id="new-stage-color"
            type="color"
            className="color-input"
            value={draft.color}
            onChange={(e) => setDraft({ ...draft, color: e.target.value })}
          />
        </FormField>
        <ErrorBox>{error}</ErrorBox>
        <div className="action-row">
          <Button type="submit">{t("st_add_stage")}</Button>
          <Button variant="secondary" onClick={onClose}>
            {t("action_cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
