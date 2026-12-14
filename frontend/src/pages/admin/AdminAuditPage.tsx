import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, TextInput } from "../../components/FormControls";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

interface AuditEntry {
  id: number;
  created_at: string;
  actor_name?: string;
  actor_email?: string;
  action: string;
  entity_type?: string;
  entity_id?: string | number;
  details?: string;
}

export function AdminAuditPage() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState("");
  const [includeSessions, setIncludeSessions] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [gdprUserId, setGdprUserId] = useState("");
  const [gdprPreview, setGdprPreview] = useState<Record<string, unknown> | null>(null);
  const [gdprBusy, setGdprBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      page: String(page),
      limit: "50",
    });
    if (search.trim()) params.set("q", search.trim());
    if (includeSessions) params.set("include_sessions", "1");
    try {
      const res = await api.get<{
        entries?: AuditEntry[];
        items?: AuditEntry[];
        pages?: number;
        total_pages?: number;
      }>(`/api/audit?${params.toString()}`);
      setEntries(Array.isArray(res.entries) ? res.entries : Array.isArray(res.items) ? res.items : []);
      setTotalPages(Math.max(1, Number(res.pages ?? res.total_pages ?? 1)));
    } catch (err) {
      setError(t("audit_load_error", { message: err instanceof Error ? err.message : "" }));
    } finally {
      setLoading(false);
    }
  }, [api, includeSessions, page, search, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGdprExport() {
    if (!gdprUserId.trim()) return;
    setGdprBusy(true);
    try {
      const data = await api.get<Record<string, unknown>>(
        `/api/data-requests/export?user_id=${encodeURIComponent(gdprUserId.trim())}`,
      );
      setGdprPreview(data);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setGdprBusy(false);
    }
  }

  async function handleGdprPreviewErase() {
    if (!gdprUserId.trim()) return;
    setGdprBusy(true);
    try {
      const data = await api.post<Record<string, unknown>>("/api/data-requests/erase/preview", {
        user_id: Number(gdprUserId.trim()),
      });
      setGdprPreview(data);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setGdprBusy(false);
    }
  }

  const columns: Column<AuditEntry>[] = [
    { key: "time", header: t("col_date"), render: (e) => formatDate(e.created_at) },
    { key: "actor", header: t("col_partner"), render: (e) => e.actor_name || e.actor_email || "—" },
    {
      key: "action",
      header: t("col_status"),
      render: (e) => {
        const key = `audit_action_${e.action}`;
        const label = t(key);
        return label === key ? e.action : label;
      },
    },
    { key: "details", header: t("al_details"), render: (e) => e.details || "—" },
  ];

  return (
    <AppShell area="admin" heading={t("audit_title")}>
      <div className="filter-bar">
        <TextInput
          id="audit-search"
          type="search"
          placeholder={t("audit_search")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={includeSessions}
            onChange={(e) => {
              setIncludeSessions(e.target.checked);
              setPage(1);
            }}
          />
          <span>{t("audit_all_with_sessions")}</span>
        </label>
        <a className="btn btn-secondary btn-sm" href="/api/audit?format=csv">
          {t("audit_export")}
        </a>
      </div>

      {error ? (
        <div className="error-box" role="alert">
          {error}
        </div>
      ) : null}

      <Card>
        {loading ? (
          <p className="text-muted">{t("loading")}</p>
        ) : (
          <DataTable columns={columns} rows={entries} rowKey={(e) => e.id} emptyText={t("audit_empty")} />
        )}
        <div className="pagination-bar">
          <Button type="button" variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
            {t("audit_previous")}
          </Button>
          <span className="text-sm text-muted">{t("audit_page", { page, pages: totalPages })}</span>
          <Button type="button" variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
            {t("audit_next")}
          </Button>
        </div>
      </Card>

      <Card title={t("audit_export")}>
        <div className="filter-bar">
          <TextInput
            id="gdpr-user-id"
            placeholder="ID"
            value={gdprUserId}
            onChange={(e) => setGdprUserId(e.target.value)}
          />
          <Button type="button" variant="secondary" onClick={() => void handleGdprExport()} disabled={gdprBusy}>
            {t("audit_export")}
          </Button>
          <Button type="button" variant="danger" onClick={() => void handleGdprPreviewErase()} disabled={gdprBusy}>
            {t("action_delete")}
          </Button>
        </div>
        {gdprPreview ? (
          <pre className="code-preview" id="gdpr-preview">
            {JSON.stringify(gdprPreview, null, 2)}
          </pre>
        ) : null}
      </Card>
    </AppShell>
  );
}
