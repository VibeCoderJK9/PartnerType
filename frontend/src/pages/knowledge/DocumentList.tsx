import { BookOpen, Download } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { KnowledgeDoc, KnowledgeList } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { Button, StatusBadge, TextInput } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { DAY } from "../../i18n/dateTime";

const MB = 1024 * 1024;
const KIND_LABELS: Record<string, string> = { jpeg: "JPG" };

export function useKnowledge() {
  const { api } = useAuth();
  const [data, setData] = useState<KnowledgeList | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api.get<KnowledgeList>("/api/knowledge"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, failed, load };
}

/** Sizes as people read them, in the chosen language. */
export function useFileSize() {
  const { formatNumber } = useI18n();
  return (bytes: number) => {
    if (bytes < MB) return `${formatNumber(bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : 0)} KB`;
    const size = bytes / MB;
    return `${formatNumber(size < 10 ? Math.round(size * 10) / 10 : Math.round(size))} MB`;
  };
}

export function KnowledgeSearch({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const { t } = useI18n();
  return (
    <TextInput
      id="kb-search"
      type="search"
      className="kb-search"
      placeholder={t("kb_search")}
      aria-label={t("kb_search")}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function DocumentList({
  data,
  failed,
  query,
  emptyKey,
  onRetry,
  actions,
}: {
  data: KnowledgeList | null;
  failed: boolean;
  query: string;
  emptyKey: string;
  onRetry: () => void;
  actions?: (doc: KnowledgeDoc) => ReactNode;
}) {
  const { t, formatDate } = useI18n();
  const sizeOf = useFileSize();

  if (failed || !data) {
    return (
      <Empty text={t(failed ? "kb_load_failed" : "loading")}>
        {failed ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {t("kb_retry")}
          </Button>
        ) : null}
      </Empty>
    );
  }
  const wanted = query.trim().toLocaleLowerCase();
  const shown = data.documents.filter((doc) =>
    `${doc.title} ${doc.description} ${doc.filename}`.toLocaleLowerCase().includes(wanted),
  );
  if (shown.length === 0) return <Empty text={t(data.documents.length > 0 ? "kb_no_results" : emptyKey)} />;

  return (
    <div id="kb-list" className="kb-list">
      {shown.map((doc) => (
        <article key={doc.id} className="kb-card">
          <div className={`kb-kind kb-kind-${doc.kind}`}>{KIND_LABELS[doc.kind] ?? doc.kind.toUpperCase()}</div>
          <div className="kb-card-body">
            <div className="kb-card-title-row">
              <h3 className="kb-card-title">{doc.title}</h3>
              {doc.is_new ? <StatusBadge tone="brand">{t("kb_new")}</StatusBadge> : null}
            </div>
            {doc.description ? <p className="kb-card-description">{doc.description}</p> : null}
            <div className="kb-card-meta text-sm text-tertiary">
              {[
                doc.filename,
                sizeOf(doc.size_bytes),
                t("kb_added_on", { date: formatDate(doc.created_at, DAY) }),
                ...(doc.uploaded_by_name ? [t("kb_added_by", { name: doc.uploaded_by_name })] : []),
              ].join(" · ")}
            </div>
          </div>
          <div className="kb-card-actions">
            <a className="btn btn-secondary btn-sm" href={`/api/knowledge/${doc.id}/file`} download={doc.filename}>
              <Download size={14} aria-hidden="true" />
              {t("kb_download")}
            </a>
            {actions?.(doc)}
          </div>
        </article>
      ))}
    </div>
  );
}

function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div id="kb-list" className="kb-empty">
      <BookOpen size={32} aria-hidden="true" />
      <p>{text}</p>
      {children}
    </div>
  );
}
