import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card, FormField, SelectInput, TextInput } from "../../components/FormControls";
import { Tabs } from "../../components/Tabs";
import { useI18n } from "../../i18n";
import { DATE_TIME } from "../../i18n/dateTime";
import { actionLook, entityLabel, TONE_COLOR } from "./audit/actions";
import { DataRequests } from "./audit/DataRequests";
import { useAuditNote } from "./audit/notes";
import { ROLE_LABELS } from "./audit/roles";

interface AuditLog {
  id: number;
  user_name: string | null;
  user_role: string | null;
  action: string;
  entity: string;
  entity_id: string;
  detail: string;
  detail_key: string;
  detail_params: Record<string, string | number>;
  ip: string;
  created_at: string;
}
interface AuditPage {
  total: number;
  logs: AuditLog[];
  labels: Record<string, string>;
}

const PAGE_SIZE = 50;
const NO_FILTERS = { action: "", user: "", from: "", to: "" };
// "@" picks a scope of the log rather than one action.
const CHOICES = [
  ["", "audit_activity"],
  ["@all", "audit_all_with_sessions"],
  ["lead.create", "audit_create"],
  ["lead.accept", "audit_accepted"],
  ["lead.reject", "audit_rejected"],
  ["lead.commission", "audit_commission"],
  ["lead.bulk", "audit_bulk"],
  ["@sessions", "audit_sessions"],
  ["settings", "audit_settings"],
  ["export", "audit_export"],
] as const;

function address(filters: typeof NO_FILTERS, page: number) {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
  if (filters.action.startsWith("@")) query.set("scope", filters.action.slice(1));
  else if (filters.action) query.set("action", filters.action);
  if (filters.user.trim()) query.set("user", filters.user.trim());
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  return `/api/audit?${query}`;
}

export function AdminAuditPage() {
  const { api, user } = useAuth();
  const { lang, t, pluralize, formatDate } = useI18n();
  const note = useAuditNote();
  const [draft, setDraft] = useState(NO_FILTERS);
  const [asked, setAsked] = useState({ filters: NO_FILTERS, page: 1 });
  const [data, setData] = useState<AuditPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);
  const reload = useCallback(() => setReads((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    setFailed(false);
    api
      .get<AuditPage>(address(asked.filters, asked.page))
      .then((answer) => {
        if (current) setData(answer);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [api, asked, reads]);

  /** A detail kept as a sentence is put together in the reader's language. */
  function detailOf(log: AuditLog) {
    if (!log.detail_key || t(log.detail_key) === log.detail_key) return note(log.detail ?? "");
    const params = Object.fromEntries(
      Object.entries(log.detail_params ?? {}).map(([name, value]) =>
        name.endsWith("_key") && typeof value === "string" && value ? [name.slice(0, -4), t(value)] : [name, value],
      ),
    );
    if (lang === "en") for (const name of Object.keys(params)) if (params[`${name}_en`]) params[name] = params[`${name}_en`]!;
    return t(log.detail_key, params);
  }

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const set = (part: Partial<typeof NO_FILTERS>) => setDraft((prev) => ({ ...prev, ...part }));
  const turn = (step: number) => setAsked((prev) => ({ ...prev, page: prev.page + step }));

  const history = (
    <div className="stack-md">
      <p className="page-subheading">
        {t("audit_subtitle")}
        {data ? <> · <span id="audit-total">{pluralize(total, "unit_entry")}</span></> : null}
      </p>
      <Card>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            setAsked({ filters: draft, page: 1 });
          }}
        >
          <FormField label={t("audit_change")} htmlFor="audit-action-filter">
            <SelectInput id="audit-action-filter" value={draft.action} onChange={(e) => set({ action: e.target.value })}>
              {CHOICES.map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <FormField label={t("uzytkownik")} htmlFor="audit-user-filter">
            <TextInput
              id="audit-user-filter"
              placeholder={t("szukaj_po_nazwie")}
              value={draft.user}
              onChange={(e) => set({ user: e.target.value })}
            />
          </FormField>
          <FormField label={t("data_od")} htmlFor="audit-date-from">
            <TextInput id="audit-date-from" type="date" value={draft.from} onChange={(e) => set({ from: e.target.value })} />
          </FormField>
          <FormField label={t("data_do")} htmlFor="audit-date-to">
            <TextInput id="audit-date-to" type="date" value={draft.to} onChange={(e) => set({ to: e.target.value })} />
          </FormField>
          <Button type="submit" id="audit-apply-btn">
            {t("audit_search")}
          </Button>
          <Button
            id="audit-clear-btn"
            variant="secondary"
            onClick={() => {
              setDraft(NO_FILTERS);
              setAsked({ filters: NO_FILTERS, page: 1 });
            }}
          >
            {t("wyczysc")}
          </Button>
        </form>
      </Card>

      <Card>
        {failed ? (
          <div className="empty-state" role="alert">
            <p>{t("audit_retry_copy")}</p>
            <Button variant="secondary" size="sm" onClick={reload}>
              {t("retry")}
            </Button>
          </div>
        ) : (
          <>
            <div className="table-scroll table-cards">
              <table className="data-table card-table">
                <thead>
                  <tr>
                    <th>{t("audit_when")}</th>
                    <th>{t("audit_who")}</th>
                    <th>{t("audit_change")}</th>
                    <th>{t("audit_object")}</th>
                    <th>{t("audit_details")}</th>
                  </tr>
                </thead>
                <tbody id="audit-tbody">
                  {!data || data.logs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-tertiary">
                        {t(data ? "audit_empty" : "loading")}
                      </td>
                    </tr>
                  ) : (
                    data.logs.map((log) => {
                      const look = actionLook(log.action);
                      const color = TONE_COLOR[look.tone];
                      const detail = detailOf(log);
                      const role = log.user_role ?? "";
                      const entity = entityLabel(log.entity ?? "");
                      return (
                        <tr key={log.id}>
                          <td data-label={t("audit_when")}>
                            <div className="text-xs nowrap">{formatDate(log.created_at, DATE_TIME)}</div>
                            {log.ip ? <div className="text-xs text-tertiary">{log.ip}</div> : null}
                          </td>
                          <td data-label={t("audit_who")}>
                            <div className="cell-primary nowrap">{log.user_name || "—"}</div>
                            <div className="text-xs text-tertiary">{ROLE_LABELS[role] ? t(ROLE_LABELS[role]) : role}</div>
                          </td>
                          <td data-label={t("audit_change")}>
                            <span
                              className="audit-action-badge"
                              style={{ color, background: `color-mix(in srgb, ${color} 15%, transparent)` }}
                            >
                              <look.icon size={14} aria-hidden="true" />
                              {look.label ? t(look.label) : data.labels[log.action] || log.action}
                            </span>
                          </td>
                          <td className="text-xs text-secondary" data-label={t("audit_object")}>
                            {[entity ? t(entity) : log.entity, log.entity_id].filter(Boolean).join(" ") || "—"}
                          </td>
                          <td data-label={t("audit_details")}>
                            <div className="audit-detail">{detail || "—"}</div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <div className="action-row pager">
              <Button id="audit-prev-btn" variant="secondary" size="sm" disabled={asked.page <= 1} onClick={() => turn(-1)}>
                {t("audit_previous")}
              </Button>
              <span id="audit-pager-info" className="text-sm text-secondary">
                {t("audit_page", { page: asked.page, pages })}
              </span>
              <Button id="audit-next-btn" variant="secondary" size="sm" disabled={asked.page >= pages} onClick={() => turn(1)}>
                {t("audit_next")}
              </Button>
            </div>
          </>
        )}
      </Card>
    </div>
  );

  return (
    <AppShell area="admin" heading={t("audit_title")}>
      {user?.role === "admin" ? (
        <Tabs
          tabs={[
            { id: "history", label: t("audit_tab_history"), content: history },
            { id: "requests", label: t("data_requests_title"), content: <DataRequests onDone={reload} /> },
          ]}
        />
      ) : history}
    </AppShell>
  );
}
