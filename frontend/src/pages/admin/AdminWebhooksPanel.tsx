import { Ban, Check, History, KeyRound, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import type { WebhookDelivery, WebhookEndpoint } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, StatusBadge } from "../../components/FormControls";
import { OneTimeSecret } from "../../components/OneTimeSecret";
import { RowPanel } from "../../components/RowList";
import { useI18n } from "../../i18n";
import { DATE_TIME, DAY } from "../../i18n/dateTime";
import { DeliveryHistory } from "./webhooks/DeliveryHistory";
import { EndpointForm, type EndpointDraft } from "./webhooks/EndpointForm";
import { eventLabel, reasonText, refusalText } from "./webhooks/labels";

export interface WebhookList {
  endpoints: WebhookEndpoint[];
  events: string[];
  max_endpoints: number;
}
type Notice = { tone: "success" | "warning" | "error"; text: string };

const LIST = "/api/webhooks";

export function AdminWebhooksPanel() {
  const { api } = useAuth();
  const { t } = useI18n();
  const [data, setData] = useState<WebhookList | null>(null);
  const [form, setForm] = useState<"new" | number | null>(null);
  const [secret, setSecret] = useState("");
  const [notices, setNotices] = useState<Record<number, Notice>>({});
  const [history, setHistory] = useState<number | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => setData(await api.get<WebhookList>(LIST)), [api]);
  useEffect(() => {
    // Only the administrator may read this; for anyone else the panel stays away.
    load().catch(() => setData(null));
  }, [load]);

  if (!data) return null;
  const { endpoints, events, max_endpoints: limit } = data;

  const patch = (id: number, change: Partial<WebhookEndpoint>) =>
    setData((now) =>
      now ? { ...now, endpoints: now.endpoints.map((one) => (one.id === id ? { ...one, ...change } : one)) } : now,
    );
  const note = (id: number, notice?: Notice) =>
    setNotices(({ [id]: _old, ...rest }) => (notice ? { ...rest, [id]: notice } : rest));
  const refused = (id: number, err: unknown) => note(id, { tone: "error", text: refusalText(t, err) });

  async function save(draft: EndpointDraft) {
    if (typeof form === "number") {
      const { endpoint } = await api.patch<{ endpoint: WebhookEndpoint }>(`${LIST}/${form}`, draft);
      patch(form, endpoint);
    } else {
      const created = await api.post<{ endpoint: WebhookEndpoint; secret: string }>(LIST, draft);
      setSecret(created.secret);
      // The address exists by now, so a failed re-read must not hide it.
      await load().catch(() =>
        setData((now) => (now ? { ...now, endpoints: [created.endpoint, ...now.endpoints] } : now)),
      );
    }
    setForm(null);
  }

  const actions: Record<string, (one: WebhookEndpoint) => Promise<void>> = {
    async test(one) {
      try {
        const answer = await api.post<{ delivered: boolean; status: number | null; error?: string | null }>(
          `${LIST}/${one.id}/test`,
          {},
        );
        if (answer.delivered) {
          note(one.id, { tone: "success", text: t("wh_test_delivered", { status: answer.status ?? 200 }) });
        } else {
          const reason = answer.error ? reasonText(t, answer.error) : t("wh_test_failed");
          const code = answer.error === "http_status" && answer.status ? ` (${answer.status})` : "";
          note(one.id, { tone: "error", text: reason + code });
        }
        setVersion((n) => n + 1);
      } catch (err) {
        if (err instanceof ApiError && err.status === 429) note(one.id, { tone: "warning", text: t("wh_test_wait") });
        else refused(one.id, err);
      }
    },
    async toggle(one) {
      try {
        const { endpoint } = await api.patch<{ endpoint: WebhookEndpoint }>(`${LIST}/${one.id}`, {
          enabled: !one.enabled,
        });
        patch(one.id, endpoint);
        note(one.id);
        setVersion((n) => n + 1);
      } catch (err) {
        refused(one.id, err);
      }
    },
    async rotate(one) {
      try {
        const answer = await api.post<{ secret: string; secret_fingerprint: string }>(`${LIST}/${one.id}/secret`, {});
        setSecret(answer.secret);
        patch(one.id, { secret_fingerprint: answer.secret_fingerprint });
        note(one.id);
      } catch (err) {
        refused(one.id, err);
      }
    },
    async remove(one) {
      try {
        await api.delete(`${LIST}/${one.id}`);
        setData((now) => (now ? { ...now, endpoints: now.endpoints.filter((other) => other.id !== one.id) } : now));
        if (form === one.id) setForm(null);
      } catch (err) {
        refused(one.id, err);
      }
    },
  };

  async function resend(one: WebhookEndpoint, row: WebhookDelivery) {
    try {
      const { delivery } = await api.post<{ delivery: WebhookDelivery }>(`${LIST}/deliveries/${row.id}/resend`, {});
      note(one.id, { tone: "success", text: t("wh_resend_queued") });
      return delivery;
    } catch (err) {
      refused(one.id, err);
      return null;
    }
  }

  return (
    <RowPanel
      id="int-webhooks"
      name={t("wh_title")}
      about={t("wh_intro")}
      action={
        <Button id="wh-add-btn" variant="secondary" size="sm" disabled={endpoints.length >= limit} onClick={() => setForm("new")}>
          <Plus size={14} aria-hidden="true" />
          {t("wh_add")}
        </Button>
      }
    >
      {secret || form !== null || endpoints.length ? (
        <>
          {secret ? (
            <OneTimeSecret
              id="wh-secret-box"
              ids={{ value: "wh-secret-value", copy: "wh-secret-copy", close: "wh-secret-done" }}
              title={t("wh_secret_title")}
              note={t("wh_secret_hint")}
              value={secret}
              closeLabel={t("wh_done")}
              onClose={() => setSecret("")}
            />
          ) : null}
          {form !== null ? (
            <EndpointForm
              key={form}
              endpoint={endpoints.find((one) => one.id === form) ?? null}
              events={events}
              onSave={save}
              onCancel={() => setForm(null)}
            />
          ) : null}
          <div id="wh-list" className="stack-md">
            {endpoints.map((one) => (
              <EndpointCard
                key={one.id}
                endpoint={one}
                notice={notices[one.id]}
                actions={actions}
                onEdit={() => setForm(one.id)}
                onHistory={() => setHistory((now) => (now === one.id ? null : one.id))}
              >
                {history === one.id ? (
                  <DeliveryHistory endpoint={one} version={version} onResend={(row) => resend(one, row)} />
                ) : null}
              </EndpointCard>
            ))}
          </div>
        </>
      ) : null}
    </RowPanel>
  );
}

function EndpointCard({
  endpoint,
  notice,
  actions,
  onEdit,
  onHistory,
  children,
}: {
  endpoint: WebhookEndpoint;
  notice?: Notice;
  actions: Record<string, (one: WebhookEndpoint) => Promise<void>>;
  onEdit: () => void;
  onHistory: () => void;
  children: ReactNode;
}) {
  const { t, formatDate } = useI18n();
  const [busy, setBusy] = useState("");
  const [asking, setAsking] = useState("");

  async function run(name: string) {
    setAsking("");
    setBusy(name);
    await actions[name]!(endpoint);
    setBusy("");
  }
  /** The first press asks, the second one acts. */
  const twice = (name: string) => (asking === name ? void run(name) : setAsking(name));

  return (
    <div className="wh-item" data-endpoint-id={endpoint.id}>
      <div className="wh-item-header">
        <div>
          <div className="wh-item-url">{endpoint.url}</div>
          {endpoint.description ? <div className="text-xs text-secondary">{endpoint.description}</div> : null}
        </div>
        <StatusBadge tone={endpoint.enabled ? "success" : "neutral"}>{t(endpoint.enabled ? "wh_on" : "wh_off")}</StatusBadge>
      </div>
      <div className="wh-item-events">
        {endpoint.events.map((type) => (
          <StatusBadge key={type}>{eventLabel(t, type)}</StatusBadge>
        ))}
      </div>
      <div className="wh-item-meta text-xs text-tertiary">
        <span>
          {t("wh_fingerprint")}: <code>{endpoint.secret_fingerprint}…</code>
        </span>
        <span>
          {t("wh_last_delivery")}:{" "}
          {endpoint.last_success_at ? formatDate(endpoint.last_success_at, DATE_TIME) : t("wh_waiting")}
        </span>
      </div>
      {!endpoint.enabled && endpoint.disabled_reason === "failing" ? (
        <div className="wh-row-result is-warning text-xs">
          {t("wh_disabled_failing", { date: formatDate(endpoint.disabled_at, DAY) })}
        </div>
      ) : null}
      <div className="action-row">
        <Button data-action="test" variant="secondary" size="sm" disabled={busy === "test"} onClick={() => void run("test")}>
          <Send size={14} aria-hidden="true" />
          {t("wh_test")}
        </Button>
        <Button data-action="toggle" variant="secondary" size="sm" disabled={busy === "toggle"} onClick={() => void run("toggle")}>
          {endpoint.enabled ? <Ban size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
          {t(endpoint.enabled ? "wh_switch_off" : "wh_switch_on")}
        </Button>
        <Button data-action="history" variant="secondary" size="sm" onClick={onHistory}>
          <History size={14} aria-hidden="true" />
          {t("wh_history")}
        </Button>
        <Button data-action="edit" variant="secondary" size="sm" onClick={onEdit}>
          <Pencil size={14} aria-hidden="true" />
          {t("wh_edit")}
        </Button>
        <Button
          data-action="rotate"
          variant={asking === "rotate" ? "danger" : "secondary"}
          size="sm"
          disabled={busy === "rotate"}
          onClick={() => twice("rotate")}
        >
          <KeyRound size={14} aria-hidden="true" />
          {t(asking === "rotate" ? "wh_rotate_confirm" : "wh_rotate")}
        </Button>
        <Button
          data-action="delete"
          variant={asking === "remove" ? "danger" : "secondary"}
          size="sm"
          disabled={busy === "remove"}
          onClick={() => twice("remove")}
        >
          <Trash2 size={14} aria-hidden="true" />
          {t(asking === "remove" ? "wh_delete_confirm" : "wh_delete")}
        </Button>
      </div>
      {notice ? (
        <div className={`wh-row-result is-${notice.tone} text-xs`} aria-live="polite">
          {notice.text}
        </div>
      ) : null}
      {children}
    </div>
  );
}
