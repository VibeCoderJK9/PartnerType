import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WebhookDelivery, WebhookEndpoint } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, StatusBadge, type BadgeTone } from "../../../components/FormControls";
import { useI18n } from "../../../i18n";
import { DATE_TIME } from "../../../i18n/dateTime";
import { eventLabel, reasonText } from "./labels";

const POLL_MS = 3000;
const POLL_MAX = 10;
const TONES: Record<string, BadgeTone> = { delivered: "success", failed: "danger", pending: "warning" };

/** The last deliveries of one address. While one waits, the list follows it for half a minute. */
export function DeliveryHistory({
  endpoint,
  version,
  onResend,
}: {
  endpoint: WebhookEndpoint;
  /** Grows when something outside may have added a delivery. */
  version: number;
  /** Resolves to the queued delivery, or null when it was refused. */
  onResend: (delivery: WebhookDelivery) => Promise<WebhookDelivery | null>;
}) {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const [rows, setRows] = useState<WebhookDelivery[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState<number | null>(null);
  const [polls, setPolls] = useState(0);
  const newest = useRef(0);

  const read = useCallback(async () => {
    const question = ++newest.current;
    const answer = await api.get<{ deliveries?: WebhookDelivery[] }>(
      `/api/webhooks/${endpoint.id}/deliveries?limit=50`,
    );
    if (question === newest.current) {
      setRows(answer.deliveries ?? []);
      setFailed(false);
    }
  }, [api, endpoint.id]);

  useEffect(() => {
    setPolls(0);
    // A list already on the screen stays there when a later read fails.
    read().catch(() => setFailed(true));
  }, [read, version]);

  const waiting = rows?.some((row) => row.status === "pending") ?? false;
  useEffect(() => {
    if (!waiting || polls >= POLL_MAX) return;
    const timer = setTimeout(() => {
      read()
        .catch(() => undefined)
        .finally(() => setPolls((n) => n + 1));
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, polls, read]);

  async function resend(row: WebhookDelivery) {
    setSending(row.id);
    const queued = await onResend(row);
    setSending(null);
    if (!queued) return;
    newest.current += 1;
    setRows((now) => now?.map((one) => (one.id === row.id ? queued : one)) ?? null);
    setPolls(0);
  }

  if (!rows || rows.length === 0) {
    return (
      <div className="wh-history form-hint">
        {t(rows ? "wh_history_empty" : failed ? "wh_history_load_failed" : "wh_history_loading")}
      </div>
    );
  }
  return (
    <div className="wh-history table-scroll table-cards">
      <table className="data-table card-table">
        <thead>
          <tr>
            <th className="cell-client">{t("wh_col_event")}</th>
            <th>{t("wh_col_status")}</th>
            <th>{t("wh_col_attempts")}</th>
            <th>{t("wh_col_http_status")}</th>
            <th>{t("wh_col_reason")}</th>
            <th>{t("wh_col_time")}</th>
            <th className="cell-actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="cell-client">
                <div className="chip-list">
                  <span>{eventLabel(t, row.type)}</span>
                  {row.is_test ? <StatusBadge>{t("wh_test_marker")}</StatusBadge> : null}
                </div>
              </td>
              <td data-label={t("wh_col_status")}>
                <StatusBadge tone={TONES[row.status] ?? "neutral"}>
                  {TONES[row.status] ? t(`wh_status_${row.status}`) : row.status}
                </StatusBadge>
              </td>
              <td data-label={t("wh_col_attempts")}>{row.attempts}</td>
              <td data-label={t("wh_col_http_status")}>{row.last_status ?? "—"}</td>
              <td data-label={t("wh_col_reason")}>{row.last_error ? reasonText(t, row.last_error) : "—"}</td>
              <td data-label={t("wh_col_time")} className="nowrap">
                {formatDate(row.delivered_at || row.last_attempt_at || row.created_at, DATE_TIME)}
              </td>
              <td className="cell-actions">
                {endpoint.enabled && !row.is_test && (row.status === "failed" || row.status === "delivered") ? (
                  <Button variant="secondary" size="sm" disabled={sending === row.id} onClick={() => void resend(row)}>
                    <RotateCcw size={14} aria-hidden="true" />
                    {t("wh_resend")}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
