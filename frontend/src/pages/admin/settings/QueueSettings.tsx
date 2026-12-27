import { useState } from "react";
import { FormField, SelectInput, UnitInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { SettingRow, SettingsCard, Ways } from "./parts";
import { useNumberCheck, useSettingsWriter, type SettingsProps } from "./shared";

const POLICIES = ["queue", "reject", "allow"] as const;
type Policy = (typeof POLICIES)[number];
const DEPTHS = [2, 3, 4, 5];

/** The last place in the queue always gets nothing, as api/settings_api.py requires. */
const resize = (shares: string[], depth: number) =>
  Array.from({ length: depth }, (_, i) => (i === depth - 1 ? "0" : (shares[i] ?? "0")));

export function QueueSettings({ settings, onSaved }: SettingsProps) {
  const { t, formatNumber } = useI18n();
  const write = useSettingsWriter(onSaved);
  const check = useNumberCheck();
  const [open, setOpen] = useState(false);
  const name = t("st_same_client");
  const stored = String(settings?.lead_queue_shares ?? "").split(",").map((one) => one.trim()).filter(Boolean);
  const current = (settings?.lead_duplicate_policy || "queue") as Policy;

  function problem({ policy, shares }: { policy: Policy; shares: string[] }) {
    if (policy !== "queue") return "";
    const wrong = shares.map((share) => check(share, 0, 100)).find(Boolean);
    if (wrong) return wrong;
    return shares.some((share, i) => i > 0 && Number(share) > Number(shares[i - 1])) ? t("st_queue_shares_monotonic") : "";
  }

  return (
    <SettingsCard id="duplicates" title={t("st_topic_duplicates")} about={t("co_zrobic_z_kolejnym_zgloszeniem_tego_samego_kli")}>
      <ul className="set-rows">
        <SettingRow
          name={name}
          about={settings && current === "queue"
            ? t("st_queue_shares", { shares: stored.map((share) => `${formatNumber(Number(share))}%`).join(", ") })
            : settings ? t(`st_policy_${current}_about`) : ""}
          value={settings ? t(`st_policy_${current}`) : ""}
          onOpen={settings ? () => setOpen(true) : undefined}
        />
      </ul>
      {open ? (
        <EditPanel
          title={name}
          start={{ policy: current, shares: stored.length < 2 ? resize(["100"], 2) : stored }}
          problem={problem}
          onSave={({ policy, shares }) => write(policy === "queue"
            ? { lead_duplicate_policy: policy, lead_queue_shares: shares.map((one) => String(Number(one))).join(","), lead_queue_max: String(shares.length) }
            : { lead_duplicate_policy: policy })}
          onClose={() => setOpen(false)}
        >
          {({ policy, shares }, set) => (
            <>
              <Ways
                name="policy"
                legend={t("st_what_happens")}
                value={policy}
                options={POLICIES.map((one) => ({ value: one, label: t(`st_policy_${one}`), about: t(`st_policy_${one}_about`) }))}
                onChange={(next) => set({ policy: next })}
              />
              {policy === "queue" ? (
                <>
                  <FormField label={t("maksymalna_liczba_zgloszen_w_kolejce")} htmlFor="st-queue-max">
                    <SelectInput id="st-queue-max" value={String(shares.length)} onChange={(e) => set({ shares: resize(shares, Number(e.target.value)) })}>
                      {DEPTHS.map((depth) => <option key={depth} value={depth}>{depth}</option>)}
                    </SelectInput>
                  </FormField>
                  <fieldset className="set-choice">
                    <legend className="form-label">{t("st_share_of_rate")}</legend>
                    <div className="set-shares">
                      {shares.map((share, i) => (
                        <FormField key={i} label={t("st_nth_submission", { n: i + 1 })} htmlFor={`st-queue-share-${i + 1}`}>
                          <UnitInput
                            id={`st-queue-share-${i + 1}`}
                            unit="%"
                            min="0"
                            max="100"
                            step="any"
                            readOnly={i === shares.length - 1}
                            value={share}
                            onChange={(e) => set({ shares: shares.map((one, j) => (j === i ? e.target.value : one)) })}
                          />
                        </FormField>
                      ))}
                    </div>
                    <div className="form-hint">{t("st_queue_rate_hint")}</div>
                  </fieldset>
                </>
              ) : null}
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}
