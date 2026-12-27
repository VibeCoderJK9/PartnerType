import { useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { Button, StatusBadge } from "../../components/FormControls";
import { RowPanel } from "../../components/RowList";
import { useI18n } from "../../i18n";
import { DATE_TIME } from "../../i18n/dateTime";
import { messageOf } from "../../leads/model";

export interface LeadInbox {
  configured: boolean;
  enabled: boolean;
  address: string;
  error: string;
  checked_at: string | null;
  ok_at: string | null;
  verifies_senders: boolean;
  reader: "rules" | "ollama" | "vllm" | "claude";
  outcomes: Record<string, number>;
}

const URL = "/api/lead-inbox";
const ERRORS = new Set(["unreachable", "certificate", "sign_in", "folder", "protocol", "configuration"]);
const OUTCOMES = ["draft", "unknown_sender", "unverified", "automatic", "empty", "limit", "unreadable"];
const errorKey = (code: string) => `li_error_${ERRORS.has(code) ? code : "protocol"}`;

/** Settings, Integrations: leads that partners send by e-mail. */
export function AdminLeadInboxPanel() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const [inbox, setInbox] = useState<LeadInbox | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    // Only the administrator may read this; for anyone else the panel stays away.
    api.get<LeadInbox>(URL).then((data) => { if (active) setInbox(data); }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  if (!inbox) return null;

  async function run(action: () => Promise<{ ok: boolean; text: string } | null>) {
    setBusy(true);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (err) {
      setNotice({ ok: false, text: messageOf(err) || t("pt_save_failed") });
    } finally {
      setBusy(false);
    }
  }
  const toggle = () => run(async () => {
    setInbox(await api.patch<LeadInbox>(URL, { enabled: !inbox.enabled }));
    return null;
  });
  const test = () => run(async () => {
    const answer = await api.post<{ ok: boolean; error: string }>(`${URL}/test`, {});
    return { ok: answer.ok, text: t(answer.ok ? "li_test_ok" : errorKey(answer.error)) };
  });
  const counted = OUTCOMES.filter((name) => inbox.outcomes[name]);

  return (
    <RowPanel
      id="int-lead-inbox"
      name={t("li_title")}
      about={t(inbox.configured ? "li_intro" : "li_not_configured")}
      state={<StatusBadge tone={inbox.enabled ? "success" : "neutral"}>{t(inbox.enabled ? "wh_on" : "wh_off")}</StatusBadge>}
      action={inbox.configured ? (
        <Button id="li-toggle" variant={inbox.enabled ? "secondary" : "primary"} size="sm" disabled={busy}
          onClick={() => void toggle()}>
          {t(inbox.enabled ? "wh_switch_off" : "wh_switch_on")}
        </Button>
      ) : undefined}
    >
      {inbox.configured ? (
        <div className="stack-xs">
          <div className="row-line">
            <span className="row-name">{inbox.address}</span>
            <Button id="li-test" variant="secondary" size="sm" disabled={busy} onClick={() => void test()}>
              {t("li_test")}
            </Button>
          </div>
          {notice ? (
            <div className={`wh-row-result is-${notice.ok ? "success" : "error"} text-xs`} aria-live="polite">{notice.text}</div>
          ) : null}
          {inbox.error ? <div className="wh-row-result is-error text-xs" role="alert">{t(errorKey(inbox.error))}</div> : null}
          {inbox.verifies_senders ? null : <div className="wh-row-result is-warning text-xs">{t("li_unverified")}</div>}
          <div className="text-xs text-secondary">
            {t(`li_reader_${inbox.reader}`)} {t("li_checked")}: {inbox.checked_at ? formatDate(inbox.checked_at, DATE_TIME) : t("li_never")}
          </div>
          {counted.length ? (
            <div className="wh-item-events" aria-label={t("li_last_30_days")}>
              <span className="text-xs text-secondary">{t("li_last_30_days")}</span>
              {counted.map((name) => (
                <StatusBadge key={name} tone={name === "draft" ? "success" : "neutral"}>
                  {t(`li_out_${name}`)}: {inbox.outcomes[name]}
                </StatusBadge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </RowPanel>
  );
}
