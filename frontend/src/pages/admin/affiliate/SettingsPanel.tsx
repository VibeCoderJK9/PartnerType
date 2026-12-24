import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { AffiliateSettings } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { CopyField, useCopy } from "../../../components/CopyField";
import { Button, Card, FormField, TextareaInput, TextInput } from "../../../components/FormControls";
import { OneTimeSecret } from "../../../components/OneTimeSecret";
import { SwitchRow } from "../../../components/SwitchRow";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { errorText } from "../settings/shared";

const SETTINGS = "/api/affiliate/settings";

/** The number fields with the ranges the server accepts. */
const NUMBERS = {
  cookie_days: [1, 365],
  recurring_months: [0, 60],
  max_links: [1, 100],
  auto_approve_days: [1, 365],
  click_orders_limit: [2, 50],
  refund_share_percent: [1, 100],
  refund_share_window: [5, 100],
  refund_share_min_orders: [1, 100],
  fast_purchase_seconds: [1, 120],
} as const;
const SWITCHES = [
  "auto_approve",
  "flag_self_referral",
  "flag_click_orders",
  "flag_refund_share",
  "flag_fast_purchase",
] as const;
type NumberName = keyof typeof NUMBERS;
type SwitchName = (typeof SWITCHES)[number];
type Draft = { shop_url: string } & Record<NumberName, string> & Record<SwitchName, boolean>;

function draftOf(settings: AffiliateSettings): Draft {
  const draft: Record<string, string | boolean> = { shop_url: settings.shop_url || "" };
  for (const name of Object.keys(NUMBERS) as NumberName[]) draft[name] = String(settings[name] ?? "");
  for (const name of SWITCHES) draft[name] = Boolean(settings[name]);
  return draft as Draft;
}

function bodyOf(draft: Draft) {
  const body: Record<string, unknown> = { ...draft };
  for (const name of Object.keys(NUMBERS) as NumberName[]) body[name] = Number.parseInt(draft[name], 10);
  return body;
}

export function SettingsPanel({ onSaved }: { onSaved: () => void }) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const copy = useCopy();
  const [settings, setSettings] = useState<AffiliateSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [stripeSecret, setStripeSecret] = useState("");
  const [freshSecret, setFreshSecret] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const answer = await api.get<AffiliateSettings>(SETTINGS);
    setSettings(answer);
    return answer;
  }, [api]);

  useEffect(() => {
    // The server refuses this to everyone but the administrator; the panel then stays away.
    load()
      .then((answer) => setDraft(draftOf(answer)))
      .catch(() => setSettings(null));
  }, [load]);

  if (!settings || !draft) return null;
  const set = (part: Partial<Draft>) => setDraft((now) => (now ? { ...now, ...part } : now));

  async function run(work: () => Promise<void>, failedKey = "int_save_failed") {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      showToast("error", t(failedKey), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  const save = (body: Record<string, unknown>) =>
    run(async () => {
      setSettings(await api.patch<AffiliateSettings>(SETTINGS, body));
      showToast("success", t("int_saved"), t("aff_title"));
      onSaved();
    });

  const createSecret = () =>
    run(async () => {
      const answer = await api.post<{ secret: string }>("/api/affiliate/secret", {});
      setFreshSecret(answer.secret);
      setReplacing(false);
      await load();
    });

  const sendTest = () =>
    run(async () => {
      const answer = await api.post<{ ok: boolean; error?: string }>("/api/affiliate/test-event", {});
      if (answer.ok) showToast("success", t("aff_test_ok"), "");
      else showToast("error", t("aff_test_failed"), answer.error ?? "");
    }, "aff_test_failed");

  const saveStripe = () =>
    run(async () => {
      try {
        setSettings(await api.put<AffiliateSettings>("/api/affiliate/stripe-secret", { secret: stripeSecret.trim() }));
        showToast("success", t("int_saved"), t("aff_stripe_title"));
      } finally {
        // A secret never stays on the screen.
        setStripeSecret("");
      }
    });

  const number = (name: NumberName, hint = true) => {
    const id = `aff-${name.replace("auto_approve_days", "auto_days").replaceAll("_", "-")}`;
    const [min, max] = NUMBERS[name];
    // The minimum can reach the number of recent orders counted.
    const top = name === "refund_share_min_orders" ? Number(draft.refund_share_window) || max : max;
    return (
      <FormField
        label={t(name === "auto_approve_days" ? "aff_auto_days" : `aff_${name}`)}
        htmlFor={id}
        hint={hint ? t(`aff_${name}_hint`) : undefined}
      >
        <TextInput
          id={id}
          type="number"
          required
          min={min}
          max={top}
          value={draft[name]}
          onChange={(e) => set({ [name]: e.target.value })}
        />
      </FormField>
    );
  };
  const flag = (name: SwitchName) => (
    <SwitchRow
      id={`aff-${name.replaceAll("_", "-")}`}
      label={t(`aff_${name}`)}
      hint={t(`aff_${name}_hint`)}
      checked={draft[name]}
      onChange={(next) => set({ [name]: next })}
    />
  );

  return (
    <Card title={t("aff_settings_title")} id="affiliate-settings">
      <p className="form-hint">{t("aff_intro")}</p>
      <SwitchRow
        id="aff-enabled"
        label={t("aff_switch")}
        checked={settings.enabled}
        disabled={busy}
        onChange={(next) => void save({ enabled: next })}
      />
      <form
        className="panel-form"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save(bodyOf(draft));
        }}
      >
        <FormField label={t("aff_shop_url")} htmlFor="aff-shop-url" hint={t("aff_shop_url_hint")}>
          <TextInput
            id="aff-shop-url"
            type="url"
            placeholder="https://shop.example.com/"
            value={draft.shop_url}
            onChange={(e) => set({ shop_url: e.target.value })}
          />
        </FormField>
        {number("cookie_days")}
        {number("recurring_months")}
        {number("max_links")}
        <SwitchRow
          id="aff-auto"
          label={t("aff_auto_switch")}
          hint={t("aff_auto_hint")}
          checked={draft.auto_approve}
          onChange={(next) => set({ auto_approve: next })}
        />
        {number("auto_approve_days", false)}

        <h4 className="section-title">{t("aff_fraud_title")}</h4>
        <p className="form-hint">{t("aff_fraud_intro")}</p>
        {flag("flag_self_referral")}
        {flag("flag_click_orders")}
        {number("click_orders_limit")}
        {flag("flag_refund_share")}
        {number("refund_share_percent")}
        {number("refund_share_window")}
        {number("refund_share_min_orders")}
        {flag("flag_fast_purchase")}
        {number("fast_purchase_seconds")}
        <Button id="aff-save" type="submit" size="sm" disabled={busy}>
          {t("aff_save")}
        </Button>
      </form>

      <h4 className="section-title">{t("aff_shop_setup")}</h4>
      <FormField label={t("aff_webhook_url")} htmlFor="aff-webhook-url">
        <CopyField id="aff-webhook-url" value={settings.webhook_url} />
      </FormField>
      {freshSecret ? (
        <OneTimeSecret
          id="aff-secret"
          note={t("aff_secret_once")}
          value={freshSecret}
          closeLabel={t("int_key_close")}
          onClose={() => setFreshSecret("")}
        />
      ) : (
        <div id="aff-secret" className="notice-box text-sm">
          <p>
            {settings.secret
              ? t("aff_secret_state", { fingerprint: settings.secret.fingerprint })
              : t("aff_secret_none")}
          </p>
          {replacing ? <p className="text-xs text-tertiary">{t("aff_rotate_warning")}</p> : null}
          <div className="action-row">
            {replacing ? (
              <>
                <Button id="aff-rotate-confirm" variant="danger" size="sm" disabled={busy} onClick={() => void createSecret()}>
                  {t("aff_rotate_confirm")}
                </Button>
                <Button id="aff-rotate-cancel" variant="secondary" size="sm" onClick={() => setReplacing(false)}>
                  {t("int_cancel")}
                </Button>
              </>
            ) : (
              <Button
                id="aff-secret-create"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => (settings.secret ? setReplacing(true) : void createSecret())}
              >
                {t(settings.secret ? "aff_rotate" : "aff_create_secret")}
              </Button>
            )}
          </div>
        </div>
      )}
      <FormField label={t("aff_snippet")} htmlFor="aff-snippet" hint={t("aff_snippet_hint")}>
        <TextareaInput id="aff-snippet" className="code-input-area" readOnly rows={6} value={settings.snippet} />
      </FormField>
      <div className="action-row">
        <Button
          id="aff-snippet-copy"
          variant="secondary"
          size="sm"
          onClick={() => void copy(settings.snippet, "aff-snippet")}
        >
          {t("int_copy")}
        </Button>
        <Button id="aff-test" variant="secondary" size="sm" disabled={busy} onClick={() => void sendTest()}>
          {t("aff_send_test")}
        </Button>
      </div>

      <h4 className="section-title">{t("aff_stripe_title")}</h4>
      <p className="form-hint">{t("aff_stripe_hint")}</p>
      <FormField label={t("aff_webhook_url")} htmlFor="aff-stripe-url">
        <CopyField id="aff-stripe-url" value={settings.stripe_webhook_url} />
      </FormField>
      <p className="text-sm">
        {settings.stripe_secret
          ? t("aff_secret_state", { fingerprint: settings.stripe_secret.fingerprint })
          : t("aff_stripe_none")}
      </p>
      <FormField label={t("aff_stripe_secret")} htmlFor="aff-stripe-secret">
        <TextInput
          id="aff-stripe-secret"
          type="password"
          autoComplete="off"
          placeholder="whsec_…"
          value={stripeSecret}
          onChange={(e) => setStripeSecret(e.target.value)}
        />
      </FormField>
      <Button
        id="aff-stripe-save"
        variant="secondary"
        size="sm"
        disabled={busy || !stripeSecret.trim()}
        onClick={() => void saveStripe()}
      >
        {t("aff_stripe_save")}
      </Button>
    </Card>
  );
}
