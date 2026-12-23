import { useEffect, useState, type FormEvent } from "react";
import type { CommissionTier, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, TextareaInput, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { useLeadLabels } from "../../leads/labels";
import { messageOf } from "../../leads/model";
import { ErrorBox, useList } from "../admin/settings/shared";

const formOf = (user: User) => ({
  name: user.name || "", company: user.company || "", phone: user.phone || "", bio: user.bio || "",
});

/** Name, company and contact. Staff also keep a note about themselves. */
export function AccountCard({ user, onSaved }: { user: User; onSaved: () => Promise<unknown> }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { showToast } = useToast();
  const [form, setForm] = useState(() => formOf(user));
  const [error, setError] = useState("");
  useEffect(() => setForm(formOf(user)), [user]);
  const bind = (key: keyof typeof form) => ({
    id: `prof-${key}`,
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    const { bio, ...contact } = form;
    const sent = user.role === "partner" ? contact : { ...contact, bio };
    try {
      await api.patch(`/api/users/${user.id}`, Object.fromEntries(Object.entries(sent).map(([key, value]) => [key, value.trim()])));
      await onSaved();
      showToast("success", t("toast_profile_updated"), t("profile_saved"));
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
    }
  }

  return (
    <Card
      title={t("dane_profilu")}
      actions={user.created_at ? (
        <span className="text-xs text-tertiary">
          {t(user.role === "partner" ? "role_partner" : `users_role_${user.role}`)} · {t("profile_since", { date: labels.date(user.created_at) })}
        </span>
      ) : null}
    >
      <form onSubmit={(e) => void save(e)}>
        <div className="lead-form-grid">
          <FormField label={t("imie_i_nazwisko_2")} htmlFor="prof-name"><TextInput {...bind("name")} /></FormField>
          <FormField label={t("firma")} htmlFor="prof-company"><TextInput {...bind("company")} /></FormField>
          <FormField label={`${t("pt_email")} ${t("nie_mozna_zmienic")}`} htmlFor="prof-email"><TextInput id="prof-email" value={user.email} disabled /></FormField>
          <FormField label={t("label_phone")} htmlFor="prof-phone"><TextInput type="tel" {...bind("phone")} /></FormField>
        </div>
        {user.role === "partner" ? null : (
          <FormField label={t("pd_note")} htmlFor="prof-bio"><TextareaInput rows={2} {...bind("bio")} /></FormField>
        )}
        <ErrorBox>{error}</ErrorBox>
        <Button type="submit">{t("zapisz_zmiany")}</Button>
      </form>
    </Card>
  );
}

/** The producer's tiers with their rates, with the partner's own one marked. */
export function TierLadder({ user }: { user: User }) {
  const { t } = useI18n();
  const labels = useLeadLabels();
  const { items, error } = useList<CommissionTier>("/api/tiers", "tiers");
  const tiers = items
    .filter((tier) => tier.active)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  return (
    <Card title={t("dostepne_poziomy_partnerskie")}>
      <ErrorBox>{error}</ErrorBox>
      <div id="tier-list">
        {tiers.map((tier) => {
          const mine = tier.id === user.tier_id;
          return (
            <div
              key={tier.id}
              className={`stat-row ${mine ? "stat-row-mine" : ""}`.trim()}
              data-current-tier={mine || undefined}
              title={mine ? t("profile_your_tier") : undefined}
            >
              <span className="stat-row-label">{labels.own(tier.name, tier.name_en)}</span>
              <span className="stat-row-value">{t("pt_tier_rate", { rate: Number(tier.base_rate ?? 0) })}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
