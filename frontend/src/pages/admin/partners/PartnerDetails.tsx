import { useEffect, useState } from "react";
import type { BonusDef, CommissionTier, Lead, LeadStage, PartnerRow } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextareaInput, TextInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { DetailGrid } from "../../../leads/detail";
import { isAwaiting, messageOf } from "../../../leads/model";
import { ErrorBox } from "../settings/shared";
import { PartnerRate } from "./PartnerRate";
import { PartnerState } from "./PartnersTable";

function Figures({ leads, stages }: { leads: Lead[]; stages: LeadStage[] }) {
  const { t, formatCurrency } = useI18n();
  const win = stages.find((stage) => stage.is_terminal && stage.kind === "win")?.key;
  // Leads the producer turned down never had a chance to be sold, so they stay out of the conversion.
  const accepted = leads.filter((lead) => lead.registration_status === "accepted");
  const won = accepted.filter((lead) => win && lead.status === win);
  const sum = (rows: Lead[], of: (lead: Lead) => unknown) => rows.reduce((total, lead) => total + Number(of(lead) || 0), 0);
  const cells: [string, string][] = [
    ["ap_fig_submitted", String(leads.length)],
    ["ap_fig_accepted", String(accepted.length)],
    ["ap_fig_won", String(won.length)],
    ["ap_fig_conversion", accepted.length ? `${Math.round((won.length / accepted.length) * 100)}%` : "—"],
    ["ap_fig_won_revenue", formatCurrency(sum(won, (lead) => lead.value))],
    ["ap_fig_commission_earned", formatCurrency(sum(leads, (lead) => lead.commission))],
    ["ap_fig_payable", formatCurrency(sum(leads.filter((lead) => lead.win_confirmed_at && !lead.commission_paid_at), (lead) => lead.commission))],
  ];
  return (
    <div id="pd-figures" className="hub-figures">
      {cells.map(([key, value]) => (
        <div key={key} className="hub-figure">
          <div className="hub-figure-value">{value}</div>
          <div className="hub-figure-label">{t(key)}</div>
        </div>
      ))}
    </div>
  );
}

function Funnel({ leads, stages }: { leads: Lead[]; stages: LeadStage[] }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  if (!stages.length) return <p className="text-xs text-tertiary">{t("ap_no_stages")}</p>;
  const rows = stages.map((stage) => ({
    key: stage.key,
    name: labels.stage(stage),
    count: leads.filter((lead) => lead.status === stage.key).length,
    color: stage.color || "var(--brand-500)",
  }));
  const waiting = leads.filter(isAwaiting).length;
  if (waiting) rows.unshift({ key: "", name: t("ap_awaiting_your_decision"), count: waiting, color: "var(--border-strong)" });
  const peak = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div id="pd-funnel" className="hub-funnel">
      {rows.map((row) => (
        <div key={row.key} className="hub-funnel-row">
          <span className="hub-funnel-name">{row.name}</span>
          <div className="hub-funnel-bar">
            <div className="hub-funnel-fill" style={{ width: `${Math.round((row.count / peak) * 100)}%`, background: row.color }} />
          </div>
          <span className="hub-funnel-count">{row.count}</span>
        </div>
      ))}
    </div>
  );
}

interface Answer {
  id: number;
  label: string;
  label_en: string;
  value: string;
}

/** What the partner wrote on the registration form. The decision on the account rests on it. */
function RegistrationAnswers({ partnerId }: { partnerId: number }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const [answers, setAnswers] = useState<Answer[]>([]);
  useEffect(() => {
    let active = true;
    api.get<{ answers?: Answer[] }>(`/api/partners/${partnerId}/answers`)
      .then((data) => { if (active) setAnswers(data.answers ?? []); }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, partnerId]);
  if (!answers.length) return null;
  return (
    <>
      <div className="hub-section-title">{t("pd_section_answers")}</div>
      <div id="pd-answers">
        <DetailGrid rows={answers.map((answer) => ({ label: labels.own(answer.label, answer.label_en), value: answer.value }))} />
      </div>
    </>
  );
}

export function PartnerDetails({ partner, leads, stages, tiers, bonuses, onRate, onClose, onSaved }: {
  partner: PartnerRow;
  leads: Lead[];
  stages: LeadStage[];
  tiers: CommissionTier[];
  bonuses: BonusDef[];
  /** Runs after the tier or a bonus changed. */
  onRate: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { showToast } = useToast();
  const [form, setForm] = useState({
    name: partner.name, company: partner.company ?? "", phone: partner.phone ?? "", bio: partner.bio ?? "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const bind = (key: keyof typeof form) => ({
    id: `pd-${key}`,
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });

  async function save() {
    const body = { name: form.name.trim(), company: form.company.trim(), phone: form.phone.trim(), bio: form.bio.trim() };
    if (!body.name || !body.company) {
      setError(t("ap_name_company_required"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api.patch(`/api/users/${partner.id}`, body);
      showToast("success", t("st_saved"), t("ap_partner_updated"));
      onSaved();
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
      setSaving(false);
    }
  }

  return (
    <Modal
      id="partner-details-modal"
      size="lg"
      open
      title={[partner.name, partner.company].filter(Boolean).join(" · ")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("st_close")}</Button>
          <Button disabled={saving} onClick={() => void save()}>{t("zapisz_zmiany")}</Button>
        </>
      }
    >
      <div className="partner-state action-row">
        <PartnerState partner={partner} />
        <span className="text-xs text-tertiary">{t("dolaczyl_a")}: {labels.date(partner.created_at)}</span>
        <a className="btn btn-secondary btn-sm" href={`mailto:${encodeURIComponent(partner.email)}`}>{t("pd_write_email")}</a>
        {partner.phone ? (
          <a className="btn btn-secondary btn-sm" href={`tel:${partner.phone.replace(/[^+0-9]/g, "")}`}>{t("zadzwon")}</a>
        ) : null}
      </div>

      <RegistrationAnswers partnerId={partner.id} />

      <div className="hub-section-title">{t("pd_section_progress")}</div>
      <Figures leads={leads} stages={stages} />

      <div className="hub-section-title">{t("pd_section_tier_bonuses")}</div>
      <PartnerRate partnerId={partner.id} tiers={tiers} bonuses={bonuses} onChanged={onRate} />

      <div className="hub-section-title">{t("gdzie_stoja_jego_leady")}</div>
      <Funnel leads={leads} stages={stages} />

      <div className="hub-section-title">{t("pd_section_contact")}</div>
      <div className="lead-form-grid">
        <FormField label={t("imie_i_nazwisko_2")} htmlFor="pd-name" required><TextInput {...bind("name")} /></FormField>
        <FormField label={t("firma")} htmlFor="pd-company" required><TextInput {...bind("company")} /></FormField>
        <FormField label={t("email_label")} htmlFor="pd-email"><TextInput id="pd-email" value={partner.email} disabled /></FormField>
        <FormField label={t("label_phone")} htmlFor="pd-phone"><TextInput type="tel" {...bind("phone")} /></FormField>
      </div>
      <FormField label={t("pd_note")} htmlFor="pd-bio"><TextareaInput rows={2} {...bind("bio")} /></FormField>
      <ErrorBox>{error}</ErrorBox>
    </Modal>
  );
}
