import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, SelectInput } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { AutosaveInput, Check, EnglishToggle, ErrorBox, useList, type EnglishNames } from "./shared";

const MAX_LEAD_FIELDS = 50;
const MAX_REGISTRATION_FIELDS = 5;

interface LeadFieldRow {
  id: number;
  label: string;
  label_en: string;
  field_type: string;
  required: boolean;
  partner_editable: boolean;
  active: boolean;
}

interface RegistrationFieldRow {
  id: number;
  label: string;
  label_en: string;
  active: number | boolean;
}

export function FieldsSettings({ english }: { english: EnglishNames }) {
  return (
    <div className="stack-md">
      <LeadFields english={english} />
      <RegistrationFields english={english} />
    </div>
  );
}

function LeadFields({ english }: { english: EnglishNames }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { items, error, change } = useList<LeadFieldRow>("/api/lead-fields", "fields");
  const patch = (field: LeadFieldRow, body: object) => change(() => api.patch(`/api/lead-fields/${field.id}`, body));

  return (
    <Card
      id="lead-fields-card"
      title={t("dodatkowe_pola_zgloszenia_leada")}
      actions={
        <Button
          variant="secondary"
          size="sm"
          disabled={items.filter((f) => f.active).length >= MAX_LEAD_FIELDS}
          onClick={() => void change(() => api.post("/api/lead-fields", { label: t("st_new_question"), field_type: "text" }))}
        >
          {t("dodaj_pole")}
        </Button>
      }
    >
      <div className="stack-sm">
        <p className="text-xs text-muted">{t("o_co_partner_ma_zostac_zapytany_przy_zglaszaniu_")}</p>
        <EnglishToggle english={english} />
        <ErrorBox>{error}</ErrorBox>
        {items.length === 0 ? <p className="text-xs text-muted">{t("nie_dodano_jeszcze_zadnych_pol_zgloszenie_pyta_t")}</p> : null}
        <ol className="settings-rows">
          {items.map((field) => (
            <li key={field.id} className="settings-row">
              <FieldLabels field={field} maxLength={120} showEnglish={english.shown} onSave={(body) => patch(field, body)} />
              <SelectInput
                aria-label={t("st_field_type_aria", { name: field.label })}
                value={field.field_type}
                onChange={(e) => void patch(field, { field_type: e.target.value })}
              >
                <option value="text">{t("st_type_text")}</option>
                <option value="number">{t("st_type_number")}</option>
                <option value="checkbox">{t("st_type_yes_no")}</option>
              </SelectInput>
              <Check label={t("st_required")} checked={field.required} onChange={(required) => void patch(field, { required })} />
              <Check
                label={t("st_partner_can_edit")}
                checked={field.partner_editable}
                onChange={(partner_editable) => void patch(field, { partner_editable })}
              />
              <Check label={t("st_enabled")} checked={field.active} onChange={(active) => void patch(field, { active })} />
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

function RegistrationFields({ english }: { english: EnglishNames }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { items, error, change } = useList<RegistrationFieldRow>("/api/registration-fields", "fields");
  const patch = (field: RegistrationFieldRow, body: object) =>
    change(() => api.patch(`/api/registration-fields/${field.id}`, body));

  function remove(field: RegistrationFieldRow) {
    // Deleting a question deletes the answers partners gave to it.
    if (!window.confirm(t("st_field_delete_confirm", { name: field.label }))) return;
    void change(() => api.delete(`/api/registration-fields/${field.id}`));
  }

  return (
    <Card
      id="registration-fields-card"
      title={t("st_registration_fields_title")}
      actions={
        <Button
          variant="secondary"
          size="sm"
          disabled={items.length >= MAX_REGISTRATION_FIELDS}
          onClick={() => void change(() => api.post("/api/registration-fields", { label: t("st_new_question") }))}
        >
          {t("dodaj_pole")}
        </Button>
      }
    >
      <div className="stack-sm">
        <p className="text-xs text-muted">{t("imie_firma_e_mail_i_telefon_sa_zawsze_wymagane_p")}</p>
        <EnglishToggle english={english} />
        <ErrorBox>{error}</ErrorBox>
        {items.length === 0 ? <p className="text-xs text-muted">{t("nie_dodano_jeszcze_zadnych_pol_partner_wypelni_t")}</p> : null}
        <ol className="settings-rows">
          {items.map((field) => (
            <li key={field.id} className="settings-row">
              <FieldLabels field={field} maxLength={100} showEnglish={english.shown} onSave={(body) => patch(field, body)} />
              <Check label={t("st_ask_this")} checked={Boolean(field.active)} onChange={(active) => void patch(field, { active })} />
              <Button variant="ghost" size="sm" onClick={() => remove(field)}>
                {t("st_delete")}
              </Button>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

function FieldLabels({
  field,
  maxLength,
  showEnglish,
  onSave,
}: {
  field: { label: string; label_en: string };
  maxLength: number;
  showEnglish: boolean;
  onSave: (body: object) => Promise<boolean>;
}) {
  const { t } = useI18n();
  return (
    <>
      <AutosaveInput
        aria-label={t("st_field_name_aria", { name: field.label })}
        maxLength={maxLength}
        value={field.label}
        onSave={(label) => onSave({ label })}
      />
      {showEnglish ? (
        <AutosaveInput
          aria-label={t("st_field_name_en")}
          placeholder={t("st_field_name_en")}
          maxLength={maxLength}
          value={field.label_en}
          onSave={(label_en) => onSave({ label_en })}
        />
      ) : null}
    </>
  );
}
