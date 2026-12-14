import { useEffect, useMemo, useState } from "react";
import type { KnowledgeDoc } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Card, StatusBadge, TextInput } from "../../components/FormControls";
import { useI18n } from "../../i18n";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PartnerKnowledgePage() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api
      .get<{ documents?: KnowledgeDoc[] }>("/api/knowledge")
      .then((res) => {
        if (active) setDocs(Array.isArray(res.documents) ? res.documents : []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        (d.description || "").toLowerCase().includes(q) ||
        d.filename.toLowerCase().includes(q),
    );
  }, [docs, search]);

  const cols: Column<KnowledgeDoc>[] = [
    {
      key: "title",
      header: t("kb_field_title"),
      render: (r) => (
        <div>
          <strong>{r.title}</strong>{" "}
          {r.is_new ? <StatusBadge tone="brand">{t("kb_new")}</StatusBadge> : null}
          {r.description ? <div className="text-xs text-tertiary">{r.description}</div> : null}
        </div>
      ),
      sortValue: (r) => r.title,
    },
    { key: "file", header: t("kb_field_file"), render: (r) => r.filename },
    { key: "size", header: t("kb_field_file"), render: (r) => formatBytes(r.size_bytes), sortValue: (r) => r.size_bytes },
    { key: "date", header: t("col_date"), render: (r) => formatDate(r.created_at) },
    {
      key: "dl",
      header: "",
      render: (r) => (
        <a className="btn btn-secondary btn-sm" href={`/api/knowledge/${r.id}/file`} download>
          {t("kb_download")}
        </a>
      ),
    },
  ];

  return (
    <AppShell area="partner" heading={t("nav_knowledge_base")}>
      <Card>
        <div style={{ marginBottom: 16, maxWidth: 320 }}>
          <TextInput placeholder={t("search_placeholder")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <DataTable rows={filtered} columns={cols} rowKey={(r) => r.id} loading={loading} emptyText={t("kb_empty_partner")} />
      </Card>
    </AppShell>
  );
}
