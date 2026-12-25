import { useEffect, useState } from "react";
import type { CommissionTier, Lead, LeadStage, PartnerCard, PartnerRow } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextareaInput, TextInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { useLeadLabels } from "../../../leads/labels";
import { isAwaiting, messageOf } from "../../../leads/model";
import { ErrorBox } from "../settings/shared";
import { PartnerState } from "./PartnersTable";
import { TierSelect } from "./TierSelect";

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

function Bonuses({ partner }: { partner: PartnerRow }) {
  const { api } = useAuth();
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const [card, setCard] = useState<PartnerCard | "failed" | null>(null);

  // The total changes with the tier, so a change made in this window reads the card again.
  useEffect(() => {
    let current = true;
    api.get<{ partner: PartnerCard }>(`/api/partner-bonuses/${partner.id}`)
      .then((data) => current && setCard(data.partner))
      .catch(() => current && setCard("failed"));
    return () => {
      current = false;
    };
  }, [api, partner.id, partner.tier_id]);

  if (!card) return <p className="text-xs text-tertiary">{t("ap_loading_bonuses")}</p>;
  if (card === "failed") return <p className="text-xs text-tertiary">{t("ap_bonuses_failed")}</p>;
  const tier = labels.own(card.tier_name, card.tier_name_en ?? "");
  const line = (key: string, name: string, value: string) => (
    <div key={key} className="hub-bonus-row"><span>{name}</span><span>{value}</span></div>
  );
  return (
    <div id="pd-bonuses" className="hub-bonus-list">
      {line("base", `${t("leads_tier_rate")}${tier ? ` (${tier})` : ""}`, `${Number(card.base_rate ?? 0)}%`)}
      {card.bonus_percent.map((bonus) => line(`p${bonus.id}`, labels.own(bonus.name, bonus.name_en), `+${bonus.effective_value}%`))}
      {card.bonus_cash.map((bonus) => line(`c${bonus.id}`, labels.own(bonus.name, bonus.name_en), formatCurrency(bonus.effective_value)))}
      {line("total", t("ap_total_rate"), `${Number(card.total_percent)}%`)}
      {card.bonus_percent.length || card.bonus_cash.length ? null : (
        <p className="text-xs text-tertiary">{t("ap_no_extra_bonuses")}</p>
      )}
    </div>
  );
}

export function PartnerDetails({ partner, leads, stages, tiers, busy, onTier, onClose, onSaved }: {
  partner: PartnerRow;
  leads: Lead[];
  stages: LeadStage[];
  tiers: CommissionTier[];
  busy: boolean;
  onTier: (partner: PartnerRow, tierId: number) => void;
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
      title={t("szczegoly_partnera")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("st_close")}</Button>
          <Button disabled={saving} onClick={() => void save()}>{t("zapisz_zmiany")}</Button>
        </>
      }
    >
      <p className="partner-state"><PartnerState partner={partner} /> <span className="text-xs text-tertiary">{t("dolaczyl_a")}: {labels.date(partner.created_at)}</span></p>
      <div className="lead-form-grid">
        <FormField label={t("imie_i_nazwisko_2")} htmlFor="pd-name" required><TextInput {...bind("name")} /></FormField>
        <FormField label={t("firma")} htmlFor="pd-company" required><TextInput {...bind("company")} /></FormField>
        <FormField label={t("email_label")} htmlFor="pd-email"><TextInput id="pd-email" value={partner.email} disabled /></FormField>
        <FormField label={t("label_phone")} htmlFor="pd-phone"><TextInput type="tel" {...bind("phone")} /></FormField>
      </div>
      <FormField label={t("pd_note")} htmlFor="pd-bio"><TextareaInput rows={2} {...bind("bio")} /></FormField>
      <ErrorBox>{error}</ErrorBox>

      <div className="hub-section-title">{t("pd_section_progress")}</div>
      <Figures leads={leads} stages={stages} />
      <div className="hub-section-title">{t("gdzie_stoja_jego_leady")}</div>
      <Funnel leads={leads} stages={stages} />

      <div className="hub-section-title">{t("pd_section_tier_bonuses")}</div>
      <FormField label={t("poziom_partnera")} htmlFor="pd-tier-select">
        <TierSelect id="pd-tier-select" tiers={tiers} value={partner.tier_id} disabled={busy} onChange={(tier) => tier && onTier(partner, tier.id)} />
      </FormField>
      <Bonuses partner={partner} />

      <div className="hub-section-title">{t("pd_section_contact")}</div>
      <div className="action-row">
        <a className="btn btn-secondary btn-sm" href={`mailto:${encodeURIComponent(partner.email)}`}>{t("pd_write_email")}</a>
        {partner.phone ? (
          <a className="btn btn-secondary btn-sm" href={`tel:${partner.phone.replace(/[^+0-9]/g, "")}`}>{t("zadzwon")}</a>
        ) : null}
        <a className="btn btn-ghost btn-sm" href="/admin/commissions">{t("prowizje_i_wyplaty")}</a>
      </div>
    </Modal>
  );
}
