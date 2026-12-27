import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { AddButton, ColorChoice, EnglishVersion, FIRST_COLOR, NameField, SettingRow, SettingsCard } from "./parts";
import { ErrorBox, useAtOnce, useList, useOwnName } from "./shared";

const MAX_STAGES = 6;

export function StagesSettings() {
  const { api } = useAuth();
  const { t } = useI18n();
  const nameOf = useOwnName();
  const atOnce = useAtOnce();
  const { items, loaded, error, change } = useList<LeadStage>("/api/lead-stages", "stages");
  const [open, setOpen] = useState<LeadStage | "new" | null>(null);
  const stage = open === "new" ? null : open;
  const own = items.filter((one) => !one.is_terminal);
  const final = items.filter((one) => one.is_terminal);

  function move(index: number, step: number) {
    const order = own.slice();
    const [moved] = order.splice(index, 1);
    if (!moved) return;
    order.splice(index + step, 0, moved);
    void atOnce(nameOf(moved), () => change(() =>
      Promise.all(order.flatMap((one, i) => (one.sort_order === i ? [] : [api.patch(`/api/lead-stages/${one.id}`, { sort_order: i })])))));
  }

  return (
    <SettingsCard
      id="stages"
      title={t("st_topic_stages")}
      about={t("st_stage_funnel_hint")}
      action={loaded ? <AddButton label={t("st_add_stage")} used={own.length} max={MAX_STAGES} onClick={() => setOpen("new")} /> : null}
    >
      <ErrorBox>{error}</ErrorBox>
      <ol className="set-rows">
        {own.map((one, i) => {
          const name = nameOf(one);
          return (
            <SettingRow key={one.id} color={one.color ?? null} name={name} onOpen={() => setOpen(one)}>
              <button type="button" className="set-arrow" aria-label={`${t("st_move_up")}: ${name}`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={16} aria-hidden="true" />
              </button>
              <button type="button" className="set-arrow" aria-label={`${t("st_move_down")}: ${name}`} disabled={i === own.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={16} aria-hidden="true" />
              </button>
            </SettingRow>
          );
        })}
        {final.map((one) => (
          <SettingRow key={one.id} color={one.color ?? null} name={nameOf(one)} about={t(one.kind === "win" ? "st_final_win" : "st_final_lose")} value={t("st_fixed")} />
        ))}
      </ol>
      {open ? (
        <EditPanel
          title={stage ? nameOf(stage) : t("st_new_stage")}
          name={nameOf}
          start={{ name: stage?.name ?? "", name_en: stage?.name_en ?? "", color: stage?.color || FIRST_COLOR }}
          problem={(draft) => (draft.name.trim() ? "" : t("st_name_required"))}
          onSave={(draft) => {
            const body = { ...draft, name: draft.name.trim(), name_en: draft.name_en.trim() };
            return change(() => (stage ? api.patch(`/api/lead-stages/${stage.id}`, body) : api.post("/api/lead-stages", body)));
          }}
          onClose={() => setOpen(null)}
          remove={stage ? {
            label: t("usun_etap"),
            question: t("st_stage_remove_confirm", { name: nameOf(stage) }),
            done: t("st_removed"),
            run: () => change(() => api.delete(`/api/lead-stages/${stage.id}`)),
          } : undefined}
        >
          {(draft, set) => (
            <>
              <NameField id="stage-name" label={t("st_name")} example={t("st_stage_example")} value={draft.name} onChange={(name) => set({ name })} />
              <ColorChoice value={draft.color} onChange={(color) => set({ color })} />
              <EnglishVersion filled={Boolean(stage?.name_en)}>
                <NameField id="stage-name-en" label={t("st_name_en")} value={draft.name_en} onChange={(name_en) => set({ name_en })} />
              </EnglishVersion>
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
