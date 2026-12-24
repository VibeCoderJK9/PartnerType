import { useEffect, useState, type FormEvent } from "react";
import type { CommissionTier } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, EmptyState, FormField, TextInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { EnglishToggle, ErrorBox, errorText, useList, type EnglishNames } from "./shared";

const MAX_TIERS = 5;

interface TierBody {
  name: string;
  name_en: string;
  base_rate: number;
  color: string;
}
interface TierDraft extends Omit<TierBody, "base_rate"> {
  base_rate: string;
}

const toBody = (draft: TierDraft): TierBody => ({
  name: draft.name.trim(),
  name_en: draft.name_en.trim(),
  base_rate: Number(draft.base_rate),
  color: draft.color,
});

const toDraft = (tier?: CommissionTier): TierDraft => ({
  name: tier?.name ?? "",
  name_en: tier?.name_en ?? "",
  base_rate: String(tier?.base_rate ?? 5),
  color: tier?.color || "#da9348",
});

export function TiersSettings({ english }: { english: EnglishNames }) {
  const { api } = useAuth();
  const { t, pluralize } = useI18n();
  const { showToast } = useToast();
  const { items: tiers, error, change } = useList<CommissionTier>("/api/tiers", "tiers");
  const { items: partners } = useList<{ id: number; tier_id: number | null }>("/api/partner-bonuses", "partners");
  const [adding, setAdding] = useState(false);
  const full = tiers.filter((tier) => tier.active !== 0).length >= MAX_TIERS;

  async function save(tier: CommissionTier, body: TierBody) {
    if (await change(() => api.patch(`/api/tiers/${tier.id}`, body))) {
      showToast("success", t("st_saved"), t("st_tier_updated", { name: body.name }));
    }
  }

  async function remove(tier: CommissionTier) {
    if (!window.confirm(t("st_tier_delete_confirm", { name: tier.name }))) return;
    if (await change(() => api.delete(`/api/tiers/${tier.id}`))) {
      showToast("success", t("st_removed"), t("st_tier_removed", { name: tier.name }));
    }
  }

  return (
    <Card
      title={t("poziomy_partnerow")}
      actions={
        <Button size="sm" disabled={full} title={full ? t("st_tier_limit") : undefined} onClick={() => setAdding(true)}>
          {t("st_add_tier")}
        </Button>
      }
    >
      <div className="stack-sm">
        <p className="text-xs text-muted">{t("st_tiers_hint")}</p>
        <EnglishToggle english={english} />
        <ErrorBox>{error}</ErrorBox>
        {tiers.length === 0 ? <EmptyState title={t("st_no_tiers")} /> : null}
        <ul className="settings-rows">
          {tiers.map((tier) => (
            <TierRow
              key={tier.id}
              tier={tier}
              showEnglish={english.shown}
              partners={pluralize(partners.filter((p) => p.tier_id === tier.id).length, "unit_partner")}
              onSave={(body) => save(tier, body)}
              onDelete={() => remove(tier)}
            />
          ))}
        </ul>
      </div>
      {adding ? (
        <NewTier
          onClose={() => setAdding(false)}
          onCreate={async (body) => {
            await api.post("/api/tiers", body);
            setAdding(false);
            await change(async () => undefined);
            showToast("success", t("st_added"), t("st_tier_added", { name: body.name }));
          }}
        />
      ) : null}
    </Card>
  );
}

function TierRow({
  tier,
  showEnglish,
  partners,
  onSave,
  onDelete,
}: {
  tier: CommissionTier;
  showEnglish: boolean;
  partners: string;
  onSave: (body: TierBody) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [draft, setDraft] = useState(() => toDraft(tier));
  const { name, name_en, base_rate, color } = tier;
  useEffect(
    () => setDraft(toDraft({ name, name_en, base_rate, color } as CommissionTier)),
    [name, name_en, base_rate, color],
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      showToast("error", t("st_error"), t("st_tier_name_required"));
      return;
    }
    void onSave(toBody(draft));
  }

  return (
    <li>
      <form className="settings-row" onSubmit={submit}>
        <TextInput
          type="color"
          className="color-input"
          aria-label={t("st_tier_color")}
          value={draft.color}
          onChange={(e) => setDraft({ ...draft, color: e.target.value })}
        />
        <TextInput
          aria-label={t("st_tier_name")}
          maxLength={100}
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        {showEnglish ? (
          <TextInput
            aria-label={t("st_tier_name_en")}
            placeholder={t("st_tier_name_en")}
            maxLength={100}
            value={draft.name_en}
            onChange={(e) => setDraft({ ...draft, name_en: e.target.value })}
          />
        ) : null}
        <label className="settings-number text-sm">
          <span>{t("st_base_rate_percent")}</span>
          <TextInput
            type="number"
            min="0"
            max="100"
            step="any"
            required
            value={draft.base_rate}
            onChange={(e) => setDraft({ ...draft, base_rate: e.target.value })}
          />
        </label>
        <span className="text-sm text-muted">{partners}</span>
        <Button type="submit" variant="secondary" size="sm">
          {t("st_save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void onDelete()}>
          {t("st_delete_tier")}
        </Button>
      </form>
    </li>
  );
}

function NewTier({ onClose, onCreate }: { onClose: () => void; onCreate: (body: TierBody) => Promise<void> }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => toDraft());
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      setError(t("st_tier_name_required"));
      return;
    }
    try {
      await onCreate(toBody(draft));
    } catch (err) {
      setError(errorText(err, t("st_save_failed")));
    }
  }

  return (
    <Modal open onClose={onClose} title={t("st_new_partner_tier")} id="tier-modal">
      <form onSubmit={submit} className="stack-sm">
        <FormField label={t("st_tier_name")} htmlFor="new-tier-name" required>
          <TextInput
            id="new-tier-name"
            maxLength={100}
            placeholder={t("st_tier_example")}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </FormField>
        <FormField label={t("st_tier_name_en")} htmlFor="new-tier-name-en">
          <TextInput
            id="new-tier-name-en"
            maxLength={100}
            value={draft.name_en}
            onChange={(e) => setDraft({ ...draft, name_en: e.target.value })}
          />
        </FormField>
        <FormField label={t("st_base_rate_percent")} htmlFor="new-tier-rate">
          <TextInput
            id="new-tier-rate"
            type="number"
            min="0"
            max="100"
            step="any"
            required
            value={draft.base_rate}
            onChange={(e) => setDraft({ ...draft, base_rate: e.target.value })}
          />
        </FormField>
        <FormField label={t("st_tier_color")} htmlFor="new-tier-color">
          <TextInput
            id="new-tier-color"
            type="color"
            className="color-input"
            value={draft.color}
            onChange={(e) => setDraft({ ...draft, color: e.target.value })}
          />
        </FormField>
        <ErrorBox>{error}</ErrorBox>
        <div className="action-row">
          <Button type="submit">{t("st_create_tier")}</Button>
          <Button variant="secondary" onClick={onClose}>
            {t("action_cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
