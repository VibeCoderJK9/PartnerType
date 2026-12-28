import { useState } from "react";
import type { BonusDef } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { FormField, TextInput, UnitInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { AddButton, EnglishVersion, NameField, SettingRow, SettingsCard, Ways } from "./parts";
import { ErrorBox, useList, useNumberCheck, useOwnName } from "./shared";

type Kind = "percent" | "cash";
const MAX: Record<Kind, number> = { percent: 10, cash: 5 };
const START: Record<Kind, string> = { percent: "1", cash: "500" };

export function BonusSettings() {
  const { api } = useAuth();
  const { t, currency, formatNumber, formatCurrency } = useI18n();
  const nameOf = useOwnName();
  const check = useNumberCheck();
  const { items, loaded, error, change } = useList<BonusDef>("/api/bonus-defs", "bonuses");
  const [open, setOpen] = useState<BonusDef | "new" | null>(null);
  const bonus = open === "new" ? null : open;

  const used = (kind: Kind) => items.filter((one) => one.type === kind && one.active !== 0).length;
  const full = (kind: Kind) => used(kind) >= MAX[kind];
  const firstKind: Kind = full("percent") ? "cash" : "percent";
  const kinds = (["percent", "cash"] as const).map((kind) => ({
    value: kind,
    label: t(`st_kind_${kind}`),
    about: full(kind) ? t("st_count", { used: used(kind), max: MAX[kind] }) : t(`st_kind_${kind}_about`),
    disabled: full(kind),
  }));
  // The percentages come first, each kind in its own order.
  const rows = [...items].sort((a, b) => Number(a.type === "cash") - Number(b.type === "cash"));

  return (
    <SettingsCard
      id="bonuses"
      title={t("st_topic_bonuses")}
      about={t("st_bonuses_about")}
      action={loaded ? <AddButton label={t("st_add_bonus")} used={used("percent") + used("cash")} max={full("percent") && full("cash") ? MAX.percent + MAX.cash : undefined} onClick={() => setOpen("new")} /> : null}
    >
      <ErrorBox>{error}</ErrorBox>
      {loaded && !items.length ? <p className="set-empty">{t("st_no_bonuses")}</p> : null}
      <ul className="set-rows">
        {rows.map((one) => (
          <SettingRow
            key={one.id}
            name={nameOf(one)}
            about={nameOf({ name: one.description ?? "", name_en: one.description_en })}
            value={one.type === "cash" ? formatCurrency(Number(one.default_value)) : `+${formatNumber(Number(one.default_value))}%`}
            onOpen={() => setOpen(one)}
          />
        ))}
      </ul>
      {open ? (
        <EditPanel
          title={bonus ? nameOf(bonus) : t("st_new_bonus")}
          name={nameOf}
          start={{
            kind: (bonus?.type ?? firstKind) as Kind,
            name: bonus?.name ?? "",
            name_en: bonus?.name_en ?? "",
            value: bonus ? String(bonus.default_value) : START[firstKind],
            description: bonus?.description ?? "",
            description_en: bonus?.description_en ?? "",
          }}
          problem={(draft) => (draft.name.trim() ? check(draft.value, 0, draft.kind === "percent" ? 100 : undefined) : t("st_name_required"))}
          onSave={(draft) => {
            const body = {
              name: draft.name.trim(),
              name_en: draft.name_en.trim(),
              default_value: Number(draft.value),
              description: draft.description.trim(),
              description_en: draft.description_en.trim(),
            };
            return change(() => (bonus
              ? api.patch(`/api/bonus-defs/${bonus.id}`, body)
              : api.post("/api/bonus-defs", { ...body, type: draft.kind })));
          }}
          onClose={() => setOpen(null)}
          remove={bonus ? {
            label: t("st_delete_bonus"),
            question: t("st_bonus_delete_confirm", { name: nameOf(bonus) }),
            done: t("st_removed"),
            run: () => change(() => api.delete(`/api/bonus-defs/${bonus.id}`)),
          } : undefined}
        >
          {(draft, set) => (
            <>
              {bonus ? null : (
                <Ways name="bonus-kind" legend={t("st_kind")} value={draft.kind} options={kinds} onChange={(kind) => set({ kind, value: START[kind] })} />
              )}
              <NameField
                id="bonus-name"
                label={t("st_name")}
                example={t(draft.kind === "cash" ? "st_bonus_quarter_example" : "st_bonus_webinar_example")}
                value={draft.name}
                onChange={(name) => set({ name })}
              />
              <FormField label={t(draft.kind === "cash" ? "st_amount" : "st_added_to_rate")} htmlFor="bonus-value">
                <UnitInput
                  id="bonus-value"
                  unit={draft.kind === "cash" ? currency : "%"}
                  min="0"
                  step="any"
                  value={draft.value}
                  onChange={(e) => set({ value: e.target.value })}
                />
              </FormField>
              <FormField label={t("st_what_for")} htmlFor="bonus-description">
                <TextInput id="bonus-description" maxLength={1000} placeholder={t("st_bonus_conditions")} value={draft.description} onChange={(e) => set({ description: e.target.value })} />
              </FormField>
              <EnglishVersion filled={Boolean(bonus?.name_en || bonus?.description_en)}>
                <NameField id="bonus-name-en" label={t("st_name_en")} value={draft.name_en} onChange={(name_en) => set({ name_en })} />
                <NameField id="bonus-description-en" label={t("st_what_for_en")} maxLength={1000} value={draft.description_en} onChange={(description_en) => set({ description_en })} />
              </EnglishVersion>
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
