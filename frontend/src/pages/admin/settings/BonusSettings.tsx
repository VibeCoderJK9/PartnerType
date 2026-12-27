import { useEffect, useState, type FormEvent } from "react";
import type { BonusDef } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, EmptyState, FormField, TextInput, UnitInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { EnglishToggle, ErrorBox, errorText, useList, type EnglishNames } from "./shared";

type Kind = "percent" | "cash";

const KINDS = {
  percent: {
    max: 10,
    title: "st_percent_bonuses",
    summary: "st_percent_bonuses_sub",
    empty: "st_no_percent_bonuses",
    add: "st_add_percent_bonus",
    newTitle: "st_new_percent_bonus",
    hint: "st_percent_bonus_hint",
    example: "st_bonus_webinar_example",
    value: "st_value",
    unit: "%",
    create: "st_create_percent_bonus",
    start: "1",
  },
  cash: {
    max: 5,
    title: "bonusy_gotowkowe",
    summary: "st_cash_bonuses_sub",
    empty: "st_no_cash_bonuses",
    add: "st_add_cash_bonus",
    newTitle: "st_new_cash_bonus",
    hint: "st_cash_bonus_hint",
    example: "st_bonus_quarter_example",
    value: "st_amount",
    unit: "PLN",
    create: "st_create_cash_bonus",
    start: "500",
  },
} as const;

interface BonusDraft {
  name: string;
  name_en: string;
  default_value: string;
  description: string;
  description_en: string;
}

const toBody = (draft: BonusDraft) => ({
  name: draft.name.trim(),
  name_en: draft.name_en.trim(),
  default_value: Number(draft.default_value),
  description: draft.description.trim(),
  description_en: draft.description_en.trim(),
});
type BonusBody = ReturnType<typeof toBody>;

export function BonusSettings({ english }: { english: EnglishNames }) {
  const { t } = useI18n();
  const list = useList<BonusDef>("/api/bonus-defs", "bonuses");
  return (
    <div className="stack-md">
      <EnglishToggle english={english} />
      <ErrorBox>{list.error}</ErrorBox>
      {(["percent", "cash"] as const).map((kind) => (
        <BonusSection key={kind} kind={kind} list={list} showEnglish={english.shown} title={t(KINDS[kind].title)} />
      ))}
    </div>
  );
}

function BonusSection({
  kind,
  list,
  showEnglish,
  title,
}: {
  kind: Kind;
  list: ReturnType<typeof useList<BonusDef>>;
  showEnglish: boolean;
  title: string;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [adding, setAdding] = useState(false);
  const copy = KINDS[kind];
  const bonuses = list.items.filter((b) => b.type === kind);
  const active = bonuses.filter((b) => b.active !== 0).length;
  const full = active >= copy.max;

  async function save(bonus: BonusDef, body: BonusBody) {
    if (await list.change(() => api.patch(`/api/bonus-defs/${bonus.id}`, body))) {
      showToast("success", t("st_saved"), t("st_bonus_updated", { name: body.name }));
    }
  }

  async function remove(bonus: BonusDef) {
    if (!window.confirm(t("st_bonus_delete_confirm", { name: bonus.name }))) return;
    if (await list.change(() => api.delete(`/api/bonus-defs/${bonus.id}`))) {
      showToast("success", t("st_removed"), t("st_bonus_removed", { name: bonus.name }));
    }
  }

  return (
    <Card
      title={title}
      actions={
        <Button
          size="sm"
          disabled={full}
          title={full ? t("st_bonus_limit_hint", { max: copy.max }) : undefined}
          onClick={() => setAdding(true)}
        >
          {t(copy.add)}
        </Button>
      }
    >
      <p className="text-xs text-muted">{t(copy.summary, { count: active })}</p>
      {bonuses.length === 0 ? <EmptyState title={t(copy.empty)} /> : null}
      <ul className="settings-rows">
        {bonuses.map((bonus) => (
          <BonusRow
            key={bonus.id}
            kind={kind}
            bonus={bonus}
            showEnglish={showEnglish}
            onSave={(body) => save(bonus, body)}
            onDelete={() => remove(bonus)}
          />
        ))}
      </ul>
      {adding ? (
        <NewBonus
          kind={kind}
          onClose={() => setAdding(false)}
          onCreate={async (body) => {
            await api.post("/api/bonus-defs", { ...body, type: kind });
            setAdding(false);
            await list.change(async () => undefined);
            showToast("success", t("st_added"), t("st_bonus_added", { name: body.name }));
          }}
        />
      ) : null}
    </Card>
  );
}

function BonusRow({
  kind,
  bonus,
  showEnglish,
  onSave,
  onDelete,
}: {
  kind: Kind;
  bonus: BonusDef;
  showEnglish: boolean;
  onSave: (body: BonusBody) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const { name, name_en = "", default_value, description = "", description_en = "" } = bonus;
  const [draft, setDraft] = useState<BonusDraft>({
    name, name_en, default_value: String(default_value), description, description_en,
  });
  useEffect(
    () => setDraft({ name, name_en, default_value: String(default_value), description, description_en }),
    [name, name_en, default_value, description, description_en],
  );
  const set = (key: keyof BonusDraft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      showToast("error", t("st_error"), t("st_bonus_name_required"));
      return;
    }
    void onSave(toBody(draft));
  }

  return (
    <li>
      <form className="settings-row" onSubmit={submit}>
        <TextInput aria-label={t("st_bonus_name")} maxLength={100} value={draft.name} onChange={set("name")} />
        {showEnglish ? (
          <TextInput
            aria-label={t("st_bonus_name_en")}
            placeholder={t("st_bonus_name_en")}
            maxLength={100}
            value={draft.name_en}
            onChange={set("name_en")}
          />
        ) : null}
        <label className="settings-number text-sm">
          <span>{t(KINDS[kind].value)}</span>
          <UnitInput
            unit={KINDS[kind].unit}
            min="0"
            max={kind === "percent" ? "100" : undefined}
            step="any"
            required
            value={draft.default_value}
            onChange={set("default_value")}
          />
        </label>
        <TextInput
          aria-label={t("st_bonus_description_optional")}
          placeholder={t("st_bonus_description_optional")}
          maxLength={1000}
          value={draft.description}
          onChange={set("description")}
        />
        {showEnglish ? (
          <TextInput
            aria-label={t("st_bonus_description_en")}
            placeholder={t("st_bonus_description_en")}
            maxLength={1000}
            value={draft.description_en}
            onChange={set("description_en")}
          />
        ) : null}
        <Button type="submit" variant="secondary" size="sm">
          {t("st_save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void onDelete()}>
          {t("st_delete_bonus")}
        </Button>
      </form>
    </li>
  );
}

function NewBonus({
  kind,
  onClose,
  onCreate,
}: {
  kind: Kind;
  onClose: () => void;
  onCreate: (body: BonusBody) => Promise<void>;
}) {
  const { t } = useI18n();
  const copy = KINDS[kind];
  const [draft, setDraft] = useState<BonusDraft>({
    name: "", name_en: "", default_value: copy.start, description: "", description_en: "",
  });
  const [error, setError] = useState("");
  const set = (key: keyof BonusDraft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      setError(t("st_bonus_name_required"));
      return;
    }
    try {
      await onCreate(toBody(draft));
    } catch (err) {
      setError(errorText(err, t("st_save_failed")));
    }
  }

  return (
    <Modal open onClose={onClose} title={t(copy.newTitle)} id="bonus-modal">
      <form onSubmit={submit} className="stack-sm">
        <p className="text-sm text-muted">{t(copy.hint)}</p>
        <FormField label={t("st_bonus_name")} htmlFor="new-bonus-name" required>
          <TextInput id="new-bonus-name" maxLength={100} placeholder={t(copy.example)} value={draft.name} onChange={set("name")} />
        </FormField>
        <FormField label={t("st_bonus_name_en")} htmlFor="new-bonus-name-en">
          <TextInput id="new-bonus-name-en" maxLength={100} value={draft.name_en} onChange={set("name_en")} />
        </FormField>
        <FormField label={t(copy.value)} htmlFor="new-bonus-value">
          <UnitInput
            id="new-bonus-value"
            unit={copy.unit}
            min="0"
            max={kind === "percent" ? "100" : undefined}
            step="any"
            required
            value={draft.default_value}
            onChange={set("default_value")}
          />
        </FormField>
        <FormField label={t("st_description_optional")} htmlFor="new-bonus-desc">
          <TextInput
            id="new-bonus-desc"
            maxLength={1000}
            placeholder={t("st_bonus_conditions")}
            value={draft.description}
            onChange={set("description")}
          />
        </FormField>
        <FormField label={t("st_bonus_description_en")} htmlFor="new-bonus-desc-en">
          <TextInput id="new-bonus-desc-en" maxLength={1000} value={draft.description_en} onChange={set("description_en")} />
        </FormField>
        <ErrorBox>{error}</ErrorBox>
        <div className="action-row">
          <Button type="submit">{t(copy.create)}</Button>
          <Button variant="secondary" onClick={onClose}>
            {t("action_cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
