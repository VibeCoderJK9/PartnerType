import { useState, type ReactNode } from "react";
import { isAdminRole, useAuth } from "../../../auth/AuthContext";
import { FormField, SelectInput } from "../../../components/FormControls";
import { Switch } from "../../../components/SwitchRow";
import { useI18n } from "../../../i18n";
import { EditPanel } from "./EditPanel";
import { AddButton, EnglishVersion, NameField, SettingRow, SettingsCard } from "./parts";
import { Check, ErrorBox, useAtOnce, useList, useOwnName, useSettingsWriter, type SettingsProps } from "./shared";

const PLACES = ["required", "start", "details", "hidden"] as const;
const STANDARD = ["client_phone", "website", "quantity", "sector", "notes"] as const;
const ANSWERS = { text: "st_type_text", number: "st_type_number", checkbox: "st_type_yes_no" };

/** The optional fields of the lead form, each with the place it stands in. */
export function LeadFormSettings({ settings, onSaved }: SettingsProps) {
  const { t } = useI18n();
  const write = useSettingsWriter(onSaved);
  const atOnce = useAtOnce();
  return (
    <SettingsCard id="fields" title={t("st_topic_fields")} about={t("st_form_always")}>
      <ul className="set-rows">
        {STANDARD.map((field) => {
          const key = `lead_form_${field}`;
          const name = t(`form_lead_${field}`);
          return (
            <SettingRow key={field} name={name}>
              <SelectInput
                id={`st-form-${field}`}
                aria-label={name}
                disabled={!settings}
                value={settings?.[key] || "details"}
                onChange={(e) => void atOnce(name, () => write({ [key]: e.target.value }))}
              >
                {PLACES.map((one) => (
                  <option key={one} value={one}>
                    {t(`st_form_${one}`)}
                  </option>
                ))}
              </SelectInput>
            </SettingRow>
          );
        })}
      </ul>
    </SettingsCard>
  );
}

interface Question {
  id: number;
  label: string;
  label_en: string;
  active: boolean | number;
}

/** Questions the producer wrote: asked or not straight from the row, the wording in the panel. */
function Questions<Extra extends object>({ id, path, title, about, addName, max, locked, extraOf, aboutOf, deletable, children }: {
  id: string;
  path: string;
  title: string;
  about: string;
  addName: string;
  /** How many there may be, and which ones count. */
  max: { count: number; activeOnly: boolean };
  locked: boolean;
  /** What a question has beside its words, for a new one too. */
  extraOf: (field: (Question & Extra) | null) => Extra;
  aboutOf?: (field: Question & Extra) => string;
  deletable?: boolean;
  children?: (draft: Extra, set: (part: Partial<Extra>) => void) => ReactNode;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const nameOf = useOwnName();
  const atOnce = useAtOnce();
  const { items, loaded, error, change } = useList<Question & Extra>(path, "fields");
  const [open, setOpen] = useState<(Question & Extra) | "new" | null>(null);
  const field = open === "new" ? null : open;
  const wording = (one: { label: string; label_en: string }) => nameOf({ name: one.label, name_en: one.label_en });

  return (
    <SettingsCard
      id={id}
      title={title}
      about={about}
      action={loaded && !locked ? (
        <AddButton
          label={t("st_add_question")}
          name={addName}
          used={items.filter((one) => !max.activeOnly || one.active).length}
          max={max.count}
          onClick={() => setOpen("new")}
        />
      ) : null}
    >
      <ErrorBox>{error}</ErrorBox>
      {loaded && !items.length ? <p className="set-empty">{t(locked ? "st_admin_only" : "st_no_questions")}</p> : null}
      <ul className="set-rows">
        {items.map((one) => (
          <SettingRow key={one.id} name={wording(one)} about={aboutOf?.(one)} onOpen={locked ? undefined : () => setOpen(one)}>
            <Switch
              label={`${t("st_ask_this")}: ${wording(one)}`}
              checked={Boolean(one.active)}
              disabled={locked}
              onChange={(active) => void atOnce(wording(one), () => change(() => api.patch(`${path}/${one.id}`, { active })))}
            />
          </SettingRow>
        ))}
      </ul>
      {open ? (
        <EditPanel<Extra & { label: string; label_en: string }>
          title={field ? wording(field) : t("st_new_question")}
          name={wording}
          start={{ ...extraOf(field), label: field?.label ?? "", label_en: field?.label_en ?? "" }}
          problem={(draft) => (draft.label.trim() ? "" : t("st_question_required"))}
          onSave={({ label, label_en, ...extra }) => {
            const body = { label: label.trim(), label_en: label_en.trim(), ...extra };
            return change(() => (field ? api.patch(`${path}/${field.id}`, body) : api.post(path, body)));
          }}
          onClose={() => setOpen(null)}
          remove={field && deletable ? {
            label: t("st_delete"),
            question: t("st_field_delete_confirm", { name: wording(field) }),
            done: t("st_removed"),
            run: () => change(() => api.delete(`${path}/${field.id}`)),
          } : undefined}
        >
          {(draft, set) => (
            <>
              <NameField id="question-label" label={t("st_question")} value={draft.label} onChange={(label) => set({ label } as Partial<typeof draft>)} />
              {children?.(draft, set as (part: Partial<Extra>) => void)}
              <EnglishVersion filled={Boolean(field?.label_en)}>
                <NameField id="question-label-en" label={t("st_question_en")} value={draft.label_en} onChange={(label_en) => set({ label_en } as Partial<typeof draft>)} />
              </EnglishVersion>
            </>
          )}
        </EditPanel>
      ) : null}
    </SettingsCard>
  );
}

interface LeadQuestion {
  field_type: string;
  required: boolean;
  partner_editable: boolean;
}

export function LeadQuestions() {
  const { user } = useAuth();
  const { t } = useI18n();
  return (
    <Questions<LeadQuestion>
      id="questions"
      path="/api/lead-fields"
      title={t("dodatkowe_pola_zgloszenia_leada")}
      about={t("o_co_partner_ma_zostac_zapytany_przy_zglaszaniu_")}
      addName={t("st_add_lead_question")}
      max={{ count: 50, activeOnly: true }}
      // The server lets an administrator alone change these.
      locked={!isAdminRole(user?.role)}
      extraOf={(field) => ({
        field_type: field?.field_type ?? "text",
        required: field?.required ?? false,
        partner_editable: field?.partner_editable ?? false,
      })}
      aboutOf={(field) => [
        t(ANSWERS[field.field_type as keyof typeof ANSWERS] ?? ANSWERS.text),
        field.required ? t("st_required").toLowerCase() : "",
        field.partner_editable ? t("st_partner_can_edit").toLowerCase() : "",
      ].filter(Boolean).join(", ")}
    >
      {(draft, set) => (
        <>
          <FormField label={t("st_answer")} htmlFor="question-type">
            <SelectInput id="question-type" value={draft.field_type} onChange={(e) => set({ field_type: e.target.value })}>
              {Object.entries(ANSWERS).map(([type, key]) => <option key={type} value={type}>{t(key)}</option>)}
            </SelectInput>
          </FormField>
          <Check label={t("st_required")} checked={draft.required} onChange={(required) => set({ required })} />
          <Check label={t("st_partner_can_edit")} checked={draft.partner_editable} onChange={(partner_editable) => set({ partner_editable })} />
        </>
      )}
    </Questions>
  );
}

export function RegistrationQuestions() {
  const { t } = useI18n();
  return (
    <Questions
      id="registration"
      path="/api/registration-fields"
      title={t("st_topic_registration")}
      about={t("imie_firma_e_mail_i_telefon_sa_zawsze_wymagane_p")}
      addName={t("st_add_registration_question")}
      max={{ count: 5, activeOnly: false }}
      locked={false}
      // Somebody who writes a question wants it asked.
      extraOf={(field) => (field ? {} : { active: true })}
      deletable
    />
  );
}
