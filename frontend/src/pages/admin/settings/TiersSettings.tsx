import { useState } from "react";
import type { CommissionTier } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { FormField, UnitInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { AddButton, ColorChoice, EnglishVersion, FIRST_COLOR, NameField, SettingRow, SettingsCard } from "./parts";
import { ErrorBox, useList, useNumberCheck, useOwnName } from "./shared";

const MAX_TIERS = 5;

export function TiersSettings() {
  const { api } = useAuth();
  const { t, pluralize, formatNumber } = useI18n();
  const nameOf = useOwnName();
  const check = useNumberCheck();
  const { items: tiers, loaded, error, change } = useList<CommissionTier>("/api/tiers", "tiers");
  const { items: partners, loaded: counted } = useList<{ id: number; tier_id: number | null }>("/api/partner-bonuses", "partners");
  const [open, setOpen] = useState<CommissionTier | "new" | null>(null);
  const tier = open === "new" ? null : open;

  return (
    <SettingsCard
      id="tiers"
      title={t("st_topic_tiers")}
      about={t("st_tiers_hint")}
      action={loaded ? <AddButton label={t("st_add_tier")} used={tiers.filter((one) => one.active !== 0).length} max={MAX_TIERS} onClick={() => setOpen("new")} /> : null}
    >
      <ErrorBox>{error}</ErrorBox>
      {loaded && !tiers.length ? <p className="set-empty">{t("st_no_tiers")}</p> : null}
      <ul className="set-rows">
        {tiers.map((one) => (
          <SettingRow
            key={one.id}
            color={one.color ?? null}
            name={nameOf(one)}
            about={counted ? pluralize(partners.filter((partner) => partner.tier_id === one.id).length, "unit_partner") : ""}
            value={`${formatNumber(Number(one.base_rate))}%`}
            onOpen={() => setOpen(one)}
          />
        ))}
      </ul>
      {open ? (
        <EditPanel
          title={tier ? nameOf(tier) : t("st_new_partner_tier")}
          name={nameOf}
          start={{
            name: tier?.name ?? "",
            name_en: tier?.name_en ?? "",
            base_rate: String(tier?.base_rate ?? 5),
            color: tier?.color || FIRST_COLOR,
          }}
          problem={(draft) => (draft.name.trim() ? check(draft.base_rate, 0, 100) : t("st_name_required"))}
          onSave={(draft) => {
            const body = { ...draft, name: draft.name.trim(), name_en: draft.name_en.trim(), base_rate: Number(draft.base_rate) };
            return change(() => (tier ? api.patch(`/api/tiers/${tier.id}`, body) : api.post("/api/tiers", body)));
          }}
          onClose={() => setOpen(null)}
          remove={tier ? {
            label: t("st_delete_tier"),
            question: t("st_tier_delete_confirm", { name: nameOf(tier) }),
            done: t("st_removed"),
            run: () => change(() => api.delete(`/api/tiers/${tier.id}`)),
          } : undefined}
        >
          {(draft, set) => (
            <>
              <NameField id="tier-name" label={t("st_name")} example={t("st_tier_example")} value={draft.name} onChange={(name) => set({ name })} />
              <FormField label={t("st_base_rate")} htmlFor="tier-rate">
                <UnitInput id="tier-rate" unit="%" min="0" max="100" step="any" value={draft.base_rate} onChange={(e) => set({ base_rate: e.target.value })} />
              </FormField>
              <ColorChoice value={draft.color} onChange={(color) => set({ color })} />
              <EnglishVersion filled={Boolean(tier?.name_en)}>
                <NameField id="tier-name-en" label={t("st_name_en")} value={draft.name_en} onChange={(name_en) => set({ name_en })} />
              </EnglishVersion>
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
