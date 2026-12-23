import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { KnowledgeDoc } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, TextareaInput, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

const MAX_MB = 10;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

export function AdminKnowledgePage() {
  const { api } = useAuth();
  const { t, formatDate } = useI18n();
  const { showToast } = useToast();

  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [usedBytes, setUsedBytes] = useState(0);
  const [quotaBytes, setQuotaBytes] = useState(0);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<KnowledgeDoc | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const [deleting, setDeleting] = useState<KnowledgeDoc | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{
        documents?: KnowledgeDoc[];
        used_bytes?: number;
        quota_bytes?: number;
      }>("/api/knowledge");
      setDocs(Array.isArray(res.documents) ? res.documents : []);
      setUsedBytes(Number(res.used_bytes || 0));
      setQuotaBytes(Number(res.quota_bytes || 0));
    } catch {
      showToast("error", t("kb_load_failed"), "");
    } finally {
      setLoading(false);
    }
  }, [api, showToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) => `${d.title} ${d.description || ""} ${d.filename}`.toLowerCase().includes(q));
  }, [docs, search]);

  function openAdd() {
    setEditing(null);
    setTitle("");
    setDescription("");
    setFile(null);
    setFormError("");
    setModalOpen(true);
  }

  function openEdit(doc: KnowledgeDoc) {
    setEditing(doc);
    setTitle(doc.title);
    setDescription(doc.description || "");
    setFile(null);
    setFormError("");
    setModalOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setFormError(t("kb_title_required"));
      return;
    }
    if (!editing && !file) {
      setFormError(t("kb_file_required"));
      return;
    }
    if (!editing && file && file.size > MAX_MB * 1024 * 1024) {
      setFormError(t("kb_file_too_large", { mb: MAX_MB }));
      return;
    }

    setBusy(true);
    setFormError("");
    try {
      if (editing) {
        await api.patch(`/api/knowledge/${encodeURIComponent(editing.id)}`, {
          title: title.trim(),
          description: description.trim(),
        });
        showToast("success", t("kb_saved"), "");
      } else if (file) {
        const data = await readFileBase64(file);
        await api.post("/api/knowledge", {
          title: title.trim(),
          description: description.trim(),
          filename: file.name,
          data,
        });
        showToast("success", t("kb_uploaded"), "");
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("kb_save_failed"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await api.delete(`/api/knowledge/${encodeURIComponent(deleting.id)}`);
      showToast("success", t("kb_deleted"), "");
      setDeleting(null);
      await load();
    } catch (err) {
      showToast("error", t("kb_delete_failed"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<KnowledgeDoc>[] = [
    {
      key: "title",
      header: t("kb_field_title"),
      render: (d) => (
        <div>
          <strong>{d.title}</strong>
          {d.description ? <div className="text-muted text-sm">{d.description}</div> : null}
        </div>
      ),
    },
    { key: "file", header: t("kb_field_file"), render: (d) => `${d.filename} (${formatBytes(d.size_bytes)})` },
    { key: "date", header: t("col_date"), render: (d) => formatDate(d.created_at) },
    {
      key: "actions",
      header: "",
      render: (d) => (
        <div className="action-row">
          <a className="btn btn-secondary btn-sm" href={`/api/knowledge/${d.id}/download`}>
            {t("kb_download")}
          </a>
          <Button type="button" variant="secondary" size="sm" onClick={() => openEdit(d)}>
            {t("kb_edit")}
          </Button>
          <Button type="button" variant="danger" size="sm" onClick={() => setDeleting(d)}>
            {t("kb_delete")}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <AppShell
      area="admin"
      heading={t("kb_title")}
      headerActions={
        <Button type="button" id="kb-add-btn" onClick={openAdd}>
          {t("kb_add")}
        </Button>
      }
    >
      <p className="text-muted">{t("kb_subtitle_admin")}</p>
      {quotaBytes > 0 ? (
        <p className="text-sm text-muted">
          {t("kb_usage", { used: formatBytes(usedBytes), quota: formatBytes(quotaBytes) })}
        </p>
      ) : null}

      <div className="filter-bar">
        <TextInput
          id="kb-search"
          type="search"
          placeholder={t("kb_search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <Card>
        {loading ? (
          <p className="text-muted">{t("loading")}</p>
        ) : (
          <DataTable
            columns={columns}
            rows={visible}
            rowKey={(d) => d.id}
            emptyText={search.trim() ? t("kb_no_results") : t("kb_empty_admin")}
          />
        )}
      </Card>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? t("kb_edit_title") : t("kb_add")}
        id="kb-modal"
      >
        <form onSubmit={handleSave} className="stack-md">
          <FormField label={t("kb_field_title")} htmlFor="kb-title" required>
            <TextInput id="kb-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </FormField>
          <FormField label={t("kb_field_description")} htmlFor="kb-desc">
            <TextareaInput id="kb-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </FormField>
          {!editing ? (
            <FormField label={t("kb_field_file")} htmlFor="kb-file" hint={t("kb_file_hint", { mb: MAX_MB })} required>
              <input
                id="kb-file"
                type="file"
                className="form-input"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </FormField>
          ) : null}
          {formError ? (
            <div className="error-box" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="action-row">
            <Button type="submit" id="kb-save-btn" disabled={busy}>
              {editing ? t("kb_save_changes") : t("kb_save")}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              {t("action_cancel")}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("kb_delete_title")}
        id="kb-delete-modal"
      >
        {deleting ? (
          <div className="stack-md">
            <p>{t("kb_delete_confirm", { title: deleting.title })}</p>
            <div className="action-row">
              <Button type="button" variant="danger" id="kb-delete-confirm-btn" onClick={() => void handleDelete()} disabled={busy}>
                {t("kb_delete")}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setDeleting(null)}>
                {t("action_cancel")}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </AppShell>
  );
}
