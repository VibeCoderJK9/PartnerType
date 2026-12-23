import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { KnowledgeDoc, KnowledgeUsage } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { DocumentForm } from "../knowledge/DocumentForm";
import { DocumentList, KnowledgeSearch, useFileSize, useKnowledge } from "../knowledge/DocumentList";
import { errorText } from "./settings/shared";

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export function AdminKnowledgePage() {
  const { api, user } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const { data, failed, load } = useKnowledge();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<KnowledgeDoc | "new" | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = user?.role === "admin" || user?.role === "manager";

  async function remove(doc: KnowledgeDoc) {
    setBusy(true);
    try {
      await api.delete(`/api/knowledge/${doc.id}`);
      showToast("success", t("kb_deleted"), "");
      setDeleting(null);
      await load();
    } catch (err) {
      showToast("error", t("kb_delete_failed"), errorText(err, ""));
    } finally {
      setBusy(false);
    }
  }

  const close = () => setEditing(null);
  return (
    <AppShell
      area="admin"
      heading={t("kb_title")}
      headerActions={
        canEdit ? (
          <Button id="kb-add-btn" onClick={() => setEditing("new")}>
            <Plus size={16} aria-hidden="true" />
            {t("kb_add")}
          </Button>
        ) : null
      }
    >
      <p className="page-subheading">{t("kb_subtitle_admin")}</p>
      <div className="kb-toolbar">
        <KnowledgeSearch value={query} onChange={setQuery} />
        {canEdit && data?.usage ? <Usage usage={data.usage} /> : null}
      </div>
      <p className="kb-note text-sm text-tertiary">{t("kb_visible_note")}</p>
      <DocumentList
        data={data}
        failed={failed}
        query={query}
        emptyKey={canEdit ? "kb_empty_admin" : "kb_empty_partner"}
        onRetry={() => void load()}
        actions={
          canEdit
            ? (doc) => (
                <>
                  <Button variant="ghost" size="sm" onClick={() => setEditing(doc)}>
                    <Pencil size={14} aria-hidden="true" />
                    {t("kb_edit")}
                  </Button>
                  <Button variant="ghost" size="sm" className="kb-delete" onClick={() => setDeleting(doc)}>
                    <Trash2 size={14} aria-hidden="true" />
                    {t("kb_delete")}
                  </Button>
                </>
              )
            : undefined
        }
      />

      <Modal
        id="kb-modal"
        open={editing !== null}
        title={t(editing && editing !== "new" ? "kb_edit_title" : "kb_add")}
        onClose={close}
      >
        {editing ? (
          <DocumentForm
            doc={editing === "new" ? null : editing}
            maxBytes={data?.usage?.max_file_bytes ?? DEFAULT_MAX_BYTES}
            onSaved={() => {
              close();
              void load();
            }}
            onCancel={close}
          />
        ) : null}
      </Modal>

      <Modal id="kb-delete-modal" open={deleting !== null} title={t("kb_delete_title")} onClose={() => setDeleting(null)}>
        {deleting ? (
          <div className="stack-md">
            <p>{t("kb_delete_confirm", { title: deleting.title })}</p>
            <div className="action-row">
              <Button id="kb-delete-confirm" variant="danger" disabled={busy} onClick={() => void remove(deleting)}>
                {t("kb_delete")}
              </Button>
              <Button variant="secondary" onClick={() => setDeleting(null)}>
                {t("action_cancel")}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </AppShell>
  );
}

/** How much of the space is taken. Red from nine tenths up, and when the limit cannot be read. */
function Usage({ usage }: { usage: KnowledgeUsage }) {
  const { t } = useI18n();
  const sizeOf = useFileSize();
  const { used_bytes: used, quota_bytes: quota } = usage;
  const share = quota ? Math.min(100, (used / quota) * 100) : 100;
  return (
    <div id="kb-usage" className={`kb-usage${share >= 90 ? " kb-usage-full" : ""}`}>
      <div className="kb-usage-text">
        {quota === null ? t("kb_usage_invalid") : t("kb_usage", { used: sizeOf(used), quota: sizeOf(quota) })}
      </div>
      <div className="kb-usage-bar">
        <div className="kb-usage-fill" style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}
