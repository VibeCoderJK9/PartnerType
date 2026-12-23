import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { Button, Card, FormField, StatusBadge, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

export interface WebhookEndpoint {
  id: number | string;
  url: string;
  description?: string;
  events?: string[];
  enabled: boolean;
  secret_fingerprint?: string;
  last_success_at?: string | null;
  disabled_reason?: string | null;
  disabled_at?: string | null;
}

interface WebhookDelivery {
  id: number | string;
  event_type: string;
  status: string;
  attempts?: number;
  last_status?: number | null;
  last_error?: string | null;
  delivered_at?: string | null;
  created_at?: string | null;
}

const DEFAULT_EVENTS = [
  "lead.created",
  "lead.stage_changed",
  "lead.won",
  "lead.lost",
  "affiliate.conversion_created",
  "affiliate.conversion_approved",
  "affiliate.conversion_reversed",
  "affiliate.conversion_rejected",
  "affiliate.conversion_refunded",
  "affiliate.conversion_flagged",
  "payout.paid",
  "partner.activated",
];

const ERROR_CODES = new Set([
  "invalid_url",
  "dns",
  "blocked_address",
  "connect",
  "tls",
  "timeout",
  "redirect",
  "http_status",
  "bad_response",
  "secret_unreadable",
  "queue_full",
  "endpoint_disabled",
]);

export function AdminWebhooksPanel() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();

  const [endpoints, setEndpoints] = useState<WebhookEndpoint[]>([]);
  const [eventOrder, setEventOrder] = useState<string[]>(DEFAULT_EVENTS);
  const [maxEndpoints, setMaxEndpoints] = useState(10);
  const [forbidden, setForbidden] = useState(false);

  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const [formMode, setFormMode] = useState<null | { mode: "create" | "edit"; id?: number | string }>(null);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [confirmAction, setConfirmAction] = useState<string | null>(null);
  const [rowNotice, setRowNotice] = useState<Record<string, { tone: "success" | "error" | "warning"; text: string }>>({});
  const [historyId, setHistoryId] = useState<number | string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const eventLabel = useCallback(
    (evt: string) => {
      const key = `wh_event_${evt.replace(/\./g, "_")}`;
      const label = t(key);
      return label === key ? evt : label;
    },
    [t],
  );

  const loadList = useCallback(async () => {
    try {
      const data = await api.get<{
        endpoints?: WebhookEndpoint[];
        events?: string[];
        max_endpoints?: number;
      }>("/api/webhooks");
      setForbidden(false);
      setEndpoints(Array.isArray(data.endpoints) ? data.endpoints : []);
      if (Array.isArray(data.events) && data.events.length > 0) setEventOrder(data.events);
      if (data.max_endpoints && data.max_endpoints > 0) setMaxEndpoints(data.max_endpoints);
    } catch {
      setForbidden(true);
    }
  }, [api]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  if (forbidden) return null;

  function openCreate() {
    setConfirmAction(null);
    setFormMode({ mode: "create" });
    setUrl("");
    setDescription("");
    setSelectedEvents([]);
    setFormError("");
  }

  function openEdit(ep: WebhookEndpoint) {
    setConfirmAction(null);
    setFormMode({ mode: "edit", id: ep.id });
    setUrl(ep.url || "");
    setDescription(ep.description || "");
    setSelectedEvents(Array.isArray(ep.events) ? ep.events : []);
    setFormError("");
  }

  function toggleEvent(evt: string, checked: boolean) {
    setSelectedEvents((prev) => (checked ? Array.from(new Set([...prev, evt])) : prev.filter((e) => e !== evt)));
  }

  async function handleSave() {
    if (!formMode || saving) return;
    const ordered = eventOrder.filter((e) => selectedEvents.includes(e));
    if (ordered.length === 0) {
      setFormError(t("wh_pick_events"));
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      if (formMode.mode === "edit" && formMode.id != null) {
        const res = await api.patch<{ endpoint?: WebhookEndpoint }>(
          `/api/webhooks/${encodeURIComponent(formMode.id)}`,
          { url: url.trim(), description: description.trim(), events: ordered },
        );
        if (res.endpoint) {
          setEndpoints((prev) => prev.map((ep) => (ep.id === res.endpoint!.id ? res.endpoint! : ep)));
        } else {
          await loadList();
        }
        setFormMode(null);
      } else {
        const created = await api.post<{ endpoint?: WebhookEndpoint; secret?: string }>("/api/webhooks", {
          url: url.trim(),
          description: description.trim(),
          events: ordered,
        });
        setFreshSecret(typeof created.secret === "string" ? created.secret : null);
        setFormMode(null);
        await loadList();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("wh_save_failed"));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(ep: WebhookEndpoint) {
    const nextEnabled = !ep.enabled;
    try {
      const res = await api.patch<{ endpoint?: WebhookEndpoint }>(`/api/webhooks/${encodeURIComponent(ep.id)}`, {
        enabled: nextEnabled,
      });
      const updated = res.endpoint ?? { ...ep, enabled: nextEnabled };
      setEndpoints((prev) => prev.map((item) => (item.id === ep.id ? updated : item)));
    } catch (err) {
      setRowNotice((prev) => ({
        ...prev,
        [String(ep.id)]: { tone: "error", text: err instanceof Error ? err.message : t("wh_save_failed") },
      }));
    }
  }

  async function handleTest(ep: WebhookEndpoint) {
    try {
      const res = await api.post<{ delivered?: boolean; status?: number; error?: string }>(
        `/api/webhooks/${encodeURIComponent(ep.id)}/test`,
        {},
      );
      if (res.delivered) {
        setRowNotice((prev) => ({
          ...prev,
          [String(ep.id)]: { tone: "success", text: t("wh_test_delivered", { status: res.status ?? 200 }) },
        }));
      } else {
        const errCode = res.error && ERROR_CODES.has(res.error) ? t(`wh_error_${res.error}`) : t("wh_test_failed");
        setRowNotice((prev) => ({ ...prev, [String(ep.id)]: { tone: "error", text: errCode } }));
      }
    } catch (err) {
      setRowNotice((prev) => ({
        ...prev,
        [String(ep.id)]: { tone: "error", text: err instanceof Error ? err.message : t("wh_test_failed") },
      }));
    }
  }

  async function handleRotate(ep: WebhookEndpoint) {
    const token = `rotate-${ep.id}`;
    if (confirmAction !== token) {
      setConfirmAction(token);
      return;
    }
    setConfirmAction(null);
    try {
      const res = await api.post<{ secret?: string; secret_fingerprint?: string }>(
        `/api/webhooks/${encodeURIComponent(ep.id)}/secret`,
        {},
      );
      setFreshSecret(typeof res.secret === "string" ? res.secret : null);
      if (res.secret_fingerprint) {
        setEndpoints((prev) =>
          prev.map((item) => (item.id === ep.id ? { ...item, secret_fingerprint: res.secret_fingerprint } : item)),
        );
      }
    } catch (err) {
      setRowNotice((prev) => ({
        ...prev,
        [String(ep.id)]: { tone: "error", text: err instanceof Error ? err.message : t("wh_save_failed") },
      }));
    }
  }

  async function handleDelete(ep: WebhookEndpoint) {
    const token = `delete-${ep.id}`;
    if (confirmAction !== token) {
      setConfirmAction(token);
      return;
    }
    setConfirmAction(null);
    try {
      await api.delete(`/api/webhooks/${encodeURIComponent(ep.id)}`);
      setEndpoints((prev) => prev.filter((item) => item.id !== ep.id));
      if (historyId === ep.id) {
        setHistoryId(null);
        setDeliveries([]);
      }
    } catch (err) {
      setRowNotice((prev) => ({
        ...prev,
        [String(ep.id)]: { tone: "error", text: err instanceof Error ? err.message : t("wh_save_failed") },
      }));
    }
  }

  async function handleHistory(ep: WebhookEndpoint) {
    if (historyId === ep.id) {
      setHistoryId(null);
      setDeliveries([]);
      return;
    }
    setHistoryId(ep.id);
    setHistoryLoading(true);
    try {
      const res = await api.get<{ deliveries?: WebhookDelivery[] }>(
        `/api/webhooks/${encodeURIComponent(ep.id)}/deliveries?limit=50`,
      );
      setDeliveries(Array.isArray(res.deliveries) ? res.deliveries : []);
    } catch {
      showToast("error", t("wh_history_load_failed"), "");
      setDeliveries([]);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleResend(delivery: WebhookDelivery, ep: WebhookEndpoint) {
    try {
      await api.post(`/api/webhooks/deliveries/${encodeURIComponent(delivery.id)}/resend`, {});
      setRowNotice((prev) => ({ ...prev, [String(ep.id)]: { tone: "success", text: t("wh_resend_queued") } }));
    } catch (err) {
      setRowNotice((prev) => ({
        ...prev,
        [String(ep.id)]: { tone: "error", text: err instanceof Error ? err.message : t("wh_save_failed") },
      }));
    }
  }

  return (
    <div id="int-webhooks">
      <Card
        title={t("wh_title")}
        actions={
          endpoints.length < maxEndpoints ? (
            <Button type="button" id="wh-add-btn" size="sm" onClick={openCreate}>
              {t("wh_add")}
            </Button>
          ) : null
        }
      >
        <p className="text-muted text-sm">{t("wh_intro")}</p>

        {freshSecret ? (
          <div className="callout-box" id="wh-secret-box">
            <p>
              <strong>{t("wh_secret_title")}</strong>
            </p>
            <p className="text-xs text-muted">{t("wh_secret_hint")}</p>
            <code id="wh-secret-value">{freshSecret}</code>
            <div className="action-row">
              <Button
                type="button"
                id="wh-secret-copy"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(freshSecret);
                    showToast("success", t("int_copied"), "");
                  } catch {
                    showToast("warning", t("int_copy_failed"), "");
                  }
                }}
              >
                {t("wh_copy")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                id="wh-secret-done"
                size="sm"
                onClick={() => setFreshSecret(null)}
              >
                {t("wh_done")}
              </Button>
            </div>
          </div>
        ) : null}

        {formMode ? (
          <div id="wh-form" className="callout-box stack-sm">
            <h4>{formMode.mode === "edit" ? t("wh_edit_title") : t("wh_add")}</h4>
            <FormField label={t("wh_address")} htmlFor="wh-url" hint={t("wh_address_hint")}>
              <TextInput
                id="wh-url"
                type="url"
                maxLength={500}
                placeholder="https://hooks.example.com/partnertype"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </FormField>
            <FormField label={t("wh_description")} htmlFor="wh-description" hint={t("wh_description_hint")}>
              <TextInput
                id="wh-description"
                maxLength={100}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </FormField>
            <div>
              <div className="form-label">{t("wh_events")}</div>
              <div className="wh-events-grid">
                {eventOrder.map((evt) => (
                  <label key={evt} className="checkbox-inline">
                    <input
                      type="checkbox"
                      name="wh-events"
                      value={evt}
                      id={`wh-event-${evt.replace(/\./g, "-")}`}
                      checked={selectedEvents.includes(evt)}
                      onChange={(e) => toggleEvent(evt, e.target.checked)}
                    />
                    <span>{eventLabel(evt)}</span>
                  </label>
                ))}
              </div>
            </div>
            {formError ? (
              <div className="error-box" id="wh-form-error" role="alert">
                {formError}
              </div>
            ) : null}
            <div className="action-row">
              <Button type="button" id="wh-save" size="sm" onClick={() => void handleSave()} disabled={saving}>
                {t("wh_save")}
              </Button>
              <Button type="button" id="wh-cancel" variant="secondary" size="sm" onClick={() => setFormMode(null)}>
                {t("wh_cancel")}
              </Button>
            </div>
          </div>
        ) : null}

        {endpoints.length === 0 ? (
          <p className="text-muted text-sm">{t("wh_empty")}</p>
        ) : (
          <div id="wh-list" className="stack-sm">
            {endpoints.map((ep) => {
              const notice = rowNotice[String(ep.id)];
              const deleteConfirm = confirmAction === `delete-${ep.id}`;
              const rotateConfirm = confirmAction === `rotate-${ep.id}`;
              return (
                <div key={ep.id} className="wh-item" data-endpoint-id={String(ep.id)}>
                  <div className="wh-item-header">
                    <div>
                      <div className="wh-item-url">{ep.url}</div>
                      {ep.description ? <div className="text-xs text-muted">{ep.description}</div> : null}
                    </div>
                    <StatusBadge tone={ep.enabled ? "success" : "neutral"}>
                      {ep.enabled ? t("wh_on") : t("wh_off")}
                    </StatusBadge>
                  </div>

                  <div className="wh-item-events">
                    {(ep.events || []).map((evt) => (
                      <StatusBadge key={evt} tone="neutral">
                        {eventLabel(evt)}
                      </StatusBadge>
                    ))}
                  </div>

                  <div className="text-xs text-muted wh-item-meta">
                    <span>
                      {t("wh_fingerprint")}: <code>{ep.secret_fingerprint ?? ""}…</code>
                    </span>{" "}
                    <span>
                      {t("wh_last_delivery")}:{" "}
                      {ep.last_success_at ? formatDate(ep.last_success_at) : t("wh_waiting")}
                    </span>
                  </div>

                  {notice ? <div className={`text-sm notice-${notice.tone}`}>{notice.text}</div> : null}

                  <div className="action-row">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-action="toggle"
                      onClick={() => void handleToggle(ep)}
                    >
                      {ep.enabled ? t("wh_off") : t("wh_on")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-action="test"
                      onClick={() => void handleTest(ep)}
                    >
                      {t("wh_test")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-action="history"
                      onClick={() => void handleHistory(ep)}
                    >
                      {t("wh_history")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-action="edit"
                      onClick={() => openEdit(ep)}
                    >
                      {t("wh_edit")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-action="rotate"
                      onClick={() => void handleRotate(ep)}
                    >
                      {rotateConfirm ? t("wh_rotate_confirm") : t("wh_rotate")}
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      data-action="delete"
                      onClick={() => void handleDelete(ep)}
                    >
                      {deleteConfirm ? t("wh_delete_confirm") : t("wh_delete")}
                    </Button>
                  </div>

                  {historyId === ep.id ? (
                    <div className="wh-history">
                      {historyLoading ? (
                        <p className="text-xs text-muted">{t("wh_history_loading")}</p>
                      ) : deliveries.length === 0 ? (
                        <p className="text-xs text-muted">{t("wh_history_empty")}</p>
                      ) : (
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>{t("wh_col_event")}</th>
                              <th>{t("wh_col_status")}</th>
                              <th>{t("wh_col_http_status")}</th>
                              <th>{t("wh_col_time")}</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {deliveries.map((d) => (
                              <tr key={d.id}>
                                <td>{eventLabel(d.event_type)}</td>
                                <td>{d.status}</td>
                                <td>{d.last_status ?? "—"}</td>
                                <td>{formatDate(d.delivered_at || d.created_at)}</td>
                                <td>
                                  {d.status === "failed" ? (
                                    <Button
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => void handleResend(d, ep)}
                                    >
                                      {t("wh_resend")}
                                    </Button>
                                  ) : null}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
