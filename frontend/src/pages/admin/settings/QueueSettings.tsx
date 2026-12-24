import { useEffect, useState } from "react";
import { useAuth } from "../../../auth/AuthContext";
import { Button, Card, FormField, SelectInput, TextInput } from "../../../components/FormControls";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import type { StoredSettings } from "./GeneralSettings";
import { ErrorBox, errorText } from "./shared";

const MAX_DEPTH = 5;

/** Mirrors api/settings_api.py, so a mistake is named before anything is sent. */
function problem(shares: string[]): string | null {
  if (shares.some((share) => share.trim() === "")) return "st_queue_shares_count";
  const numbers = shares.map(Number);
  if (numbers.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) return "st_queue_share_range";
  if (numbers.some((n, i) => i > 0 && n > (numbers[i - 1] ?? 0))) return "st_queue_shares_monotonic";
  if (numbers[numbers.length - 1] !== 0) return "st_queue_last_zero";
  return null;
}

export function QueueSettings({
  settings,
  onSaved,
}: {
  settings: StoredSettings | null;
  onSaved: (next: StoredSettings) => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [policy, setPolicy] = useState("queue");
  const [shares, setShares] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Saving another tab replaces the settings too; only a change to these fields may refill the form.
  const storedPolicy = settings?.lead_duplicate_policy || "queue";
  const storedShares = String(settings?.lead_queue_shares ?? "");
  useEffect(() => setPolicy(storedPolicy), [storedPolicy]);
  useEffect(
    () => setShares(storedShares.split(",").map((v) => v.trim()).filter(Boolean)),
    [storedShares],
  );

  function resize(depth: number) {
    setShares((prev) =>
      Array.from({ length: depth }, (_, i) => (i === depth - 1 ? "0" : (prev[i] ?? "0"))),
    );
  }

  async function save() {
    const found = problem(shares);
    setError(found ? t(found) : "");
    if (found) return;
    setBusy(true);
    try {
      const data = await api.patch<{ settings: StoredSettings }>("/api/settings", {
        lead_duplicate_policy: policy,
        lead_queue_shares: shares.map((v) => String(Number(v))).join(","),
        lead_queue_max: String(shares.length),
      });
      onSaved(data.settings);
      showToast("success", t("st_saved"), t("st_queue_saved"));
    } catch (err) {
      setError(errorText(err, t("st_save_failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("kolejkowanie_duplikatow")}>
      <div className="stack-sm">
        <FormField label={t("polityka_duplikatow")} htmlFor="st-dup-policy" hint={t("co_zrobic_z_kolejnym_zgloszeniem_tego_samego_kli")}>
          <SelectInput id="st-dup-policy" value={policy} onChange={(e) => setPolicy(e.target.value)}>
            <option value="queue">{t("st_queue_option_queue")}</option>
            <option value="reject">{t("st_queue_option_reject")}</option>
            <option value="allow">{t("st_queue_option_allow")}</option>
          </SelectInput>
        </FormField>
        <FormField label={t("maksymalna_liczba_zgloszen_w_kolejce")} htmlFor="st-queue-max">
          <SelectInput id="st-queue-max" value={String(shares.length)} onChange={(e) => resize(Number(e.target.value))}>
            {Array.from({ length: MAX_DEPTH }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </SelectInput>
        </FormField>
        <div>
          <strong className="text-sm">{t("modyfikator_stawki_wg_kolejnosci_zgloszenia")}</strong>
          <p className="text-xs text-muted">{t("st_queue_rate_hint")}</p>
        </div>
        <div className="action-row">
          {shares.map((share, i) => (
            <FormField key={i} label={t("st_nth_submission", { n: i + 1 })} htmlFor={`st-queue-share-${i + 1}`}>
              <TextInput
                id={`st-queue-share-${i + 1}`}
                type="number"
                min="0"
                max="100"
                step="0.1"
                value={share}
                onChange={(e) => setShares((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
              />
            </FormField>
          ))}
        </div>
        <div className="text-sm text-secondary">
          {shares.map((share, i) => (
            <div key={i}>{t("st_nth_submission_share", { n: i + 1, pct: Number(share) || 0 })}</div>
          ))}
        </div>
        <ErrorBox>{error}</ErrorBox>
        <div>
          <Button onClick={() => void save()} disabled={busy || !settings}>
            {t("zapisz_kolejkowanie")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
