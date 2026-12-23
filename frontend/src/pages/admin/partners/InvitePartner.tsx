import { useState, type FormEvent } from "react";
import type { CommissionTier, User } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, FormField, TextareaInput, TextInput } from "../../../components/FormControls";
import { InvitationResult } from "../../../components/InvitationResult";
import { Modal } from "../../../components/Modal";
import { useI18n } from "../../../i18n";
import { messageOf } from "../../../leads/model";
import { ErrorBox } from "../settings/shared";
import { TierSelect } from "./TierSelect";

interface Invitation {
  user: User;
  invite_url: string;
  sent: boolean;
}

const EMPTY = { name: "", company: "", email: "", phone: "", bio: "" };

export function InvitePartner({ tiers, onClose, onInvited }: {
  tiers: CommissionTier[];
  onClose: () => void;
  onInvited: () => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [form, setForm] = useState(EMPTY);
  const [tierId, setTierId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const bind = (key: keyof typeof EMPTY) => ({
    id: `inv-${key}`,
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = {
      name: form.name.trim(), company: form.company.trim(), email: form.email.trim(),
      phone: form.phone.trim(), bio: form.bio.trim(),
      ...(tierId ? { tier_id: tierId } : {}),
    };
    if (!body.name || !body.company || !body.email) {
      setError(t("ap_invite_required"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      setInvitation(await api.post<Invitation>("/api/users/invite", body));
      onInvited();
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal id="invite-modal" open title={t("zapros_partnera")} onClose={onClose}>
      {invitation ? (
        <InvitationResult
          url={invitation.invite_url}
          mailText={invitation.sent ? t("ap_invite_sent", { email: invitation.user.email }) : t("ap_smtp_missing")}
          manualText={t("ap_copy_manually")}
          onClose={onClose}
        />
      ) : (
        <form id="invite-form" onSubmit={(e) => void send(e)} noValidate>
          <p className="text-sm text-secondary">{t("partner_dostanie_link_ktorym_sam_ustawi_sobie_ha")}</p>
          <div className="lead-form-grid">
            <FormField label={t("imie_i_nazwisko_2")} htmlFor="inv-name" required><TextInput {...bind("name")} /></FormField>
            <FormField label={t("firma")} htmlFor="inv-company" required><TextInput {...bind("company")} /></FormField>
            <FormField label={t("email_label")} htmlFor="inv-email" required><TextInput type="email" {...bind("email")} /></FormField>
            <FormField label={t("label_phone")} htmlFor="inv-phone"><TextInput type="tel" {...bind("phone")} /></FormField>
            <FormField label={t("ap_tier_heading")} htmlFor="inv-tier">
              <TierSelect id="inv-tier" tiers={tiers} value={tierId} optional onChange={(tier) => setTierId(tier?.id ?? null)} />
            </FormField>
          </div>
          <FormField label={t("pd_note")} htmlFor="inv-bio">
            <TextareaInput rows={2} placeholder={t("kilka_slow_o_partnerze")} {...bind("bio")} />
          </FormField>
          <ErrorBox>{error}</ErrorBox>
          <Button type="submit" disabled={busy}>{t("wyslij_zaproszenie")}</Button>
        </form>
      )}
    </Modal>
  );
}
