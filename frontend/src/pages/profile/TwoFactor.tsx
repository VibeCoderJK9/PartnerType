import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, TextInput } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { messageOf } from "../../leads/model";
import { ErrorBox } from "../admin/settings/shared";

interface Status {
  enabled: boolean;
  required: boolean;
  backup_codes_left: number;
}

interface Enrolment {
  secret: string;
  qr_svg: string;
}

/**
 * Redraws the server's QR code from its single path, so no markup from the
 * response becomes part of the page. The secret below it works without a camera.
 */
function QrCode({ svg, label }: { svg: string; label: string }) {
  const source = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = source.querySelector("svg");
  const path = source.querySelector("path");
  if (!root || !path) return null;
  return (
    <svg id="mfa-qr" role="img" aria-label={label} viewBox={`0 0 ${root.getAttribute("width")} ${root.getAttribute("height")}`}>
      <path d={path.getAttribute("d") ?? ""} transform={path.getAttribute("transform") ?? undefined} stroke="#111827" />
    </svg>
  );
}

function CodeForm({ id, label, action, danger, maxLength, busy, onCode }: {
  id: string;
  label: string;
  action: string;
  danger?: boolean;
  maxLength: number;
  busy: boolean;
  onCode: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (code.trim()) onCode(code.trim());
      }}
    >
      <FormField label={label} htmlFor={id}>
        <TextInput
          id={id}
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={maxLength}
          placeholder="000000"
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </FormField>
      <Button type="submit" size="sm" variant={danger ? "danger" : "primary"} disabled={busy}>{action}</Button>
    </form>
  );
}

export function TwoFactor() {
  const { api, refreshUser } = useAuth();
  const { t } = useI18n();
  const [status, setStatus] = useState<Status | null>(null);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [form, setForm] = useState<"codes" | "disable" | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setStatus(await api.get<Status>("/api/auth/mfa")), [api]);
  useEffect(() => {
    load().catch((err) => setError(messageOf(err)));
  }, [load]);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(messageOf(err) || t("st_save_failed"));
    } finally {
      setBusy(false);
    }
  }

  /** Sends a code; the server answers with fresh backup codes, or with none after turning off. */
  const submit = (path: string, code: string) => run(async () => {
    const data = await api.post<{ backup_codes?: string[] }>(`/api/auth/mfa/${path}`, { code });
    setCodes(data.backup_codes ?? null);
    setEnrolment(null);
    setForm(null);
    await load();
    await refreshUser();
  });

  const open = (next: "codes" | "disable") => {
    setForm(next);
    setError("");
  };

  return (
    <Card title={t("mfa_title")} className="two-factor">
      {status ? (
        <p className="text-sm">
          {status.enabled ? t("mfa_on", { n: status.backup_codes_left }) : t(status.required ? "mfa_off_required" : "mfa_off")}
        </p>
      ) : null}
      <ErrorBox>{error}</ErrorBox>

      {codes ? (
        <div className="callout-box">
          <p className="text-sm font-semibold">{t("mfa_codes_intro")}</p>
          <p className="text-xs text-tertiary">{t("mfa_codes_hint")}</p>
          <ul className="backup-codes">{codes.map((code) => <li key={code}>{code}</li>)}</ul>
        </div>
      ) : null}

      {enrolment ? (
        <div className="stack-sm">
          <p className="text-sm">{t("mfa_apps")}</p>
          <p className="text-sm font-semibold">{t("mfa_step_scan")}</p>
          <QrCode svg={enrolment.qr_svg} label={t("mfa_step_scan")} />
          <p className="text-sm">{t("mfa_manual")} <code>{enrolment.secret}</code></p>
          <CodeForm id="mfa-code" label={t("mfa_scan")} action={t("mfa_confirm_btn")} maxLength={6} busy={busy} onCode={(code) => void submit("confirm", code)} />
          <p className="text-xs text-tertiary">{t("mfa_step_codes")}</p>
        </div>
      ) : null}

      {form === "codes" ? (
        <CodeForm key="codes" id="mfa-new-codes-code" label={t("mfa_new_codes_prompt")} action={t("mfa_new_codes_confirm_btn")} maxLength={9} busy={busy} onCode={(code) => void submit("backup-codes", code)} />
      ) : null}
      {form === "disable" ? (
        <CodeForm key="disable" id="mfa-disable-code" label={t("mfa_disable_prompt")} action={t("mfa_disable_confirm_btn")} danger maxLength={9} busy={busy} onCode={(code) => void submit("disable", code)} />
      ) : null}

      {status && !enrolment ? (
        <div className="action-row">
          {status.enabled ? (
            <>
              {form !== "codes" ? <Button size="sm" variant="secondary" onClick={() => open("codes")}>{t("mfa_new_codes_btn")}</Button> : null}
              {/* A role that must hold the factor cannot give it up. */}
              {form !== "disable" && !status.required ? (
                <Button size="sm" variant="secondary" onClick={() => open("disable")}>{t("mfa_disable_btn")}</Button>
              ) : null}
            </>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void run(async () => setEnrolment(await api.post<Enrolment>("/api/auth/mfa/begin", {})))}>
              {t("mfa_start_btn")}
            </Button>
          )}
        </div>
      ) : null}
    </Card>
  );
}
