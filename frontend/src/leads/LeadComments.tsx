import { useCallback, useEffect, useRef, useState } from "react";
import type { LeadComment } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Button, TextareaInput } from "../components/FormControls";
import { useToast } from "../components/Toast";
import { useI18n } from "../i18n";
import { useLeadLabels } from "./labels";
import { messageOf } from "./model";

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("") || "?";

/** The thread under one lead. Give it key={lead.id} so a draft stays with its lead. */
export function LeadComments({ leadId, version }: { leadId: string; version?: number }) {
  const { user, api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const labels = useLeadLabels();
  const [comments, setComments] = useState<LeadComment[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const path = `/api/leads/${encodeURIComponent(leadId)}/comments`;
  const staff = user?.role === "admin" || user?.role === "manager";

  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const data = await api.get<{ comments?: LeadComment[] }>(path);
      if (turn !== latest.current) return;
      setComments(data.comments ?? []);
      setFailed(false);
    } catch {
      if (turn === latest.current) setFailed(true);
    }
  }, [api, path]);

  useEffect(() => {
    void load();
  }, [load, version]);

  async function change(write: () => Promise<unknown>) {
    setBusy(true);
    try {
      await write();
      await load();
      return true;
    } catch (err) {
      showToast("error", t("comments_error"), messageOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    const body = text.trim();
    if (!body) return;
    if (await change(() => api.post(path, { body, is_internal: internal }))) {
      setText("");
      setInternal(false);
    }
  }

  return (
    <div className="comments-container">
      <div id="comments-thread" className="comments-list">
        {failed ? <div className="text-sm text-tertiary" role="alert">{t("comments_load_failed")}</div> : null}
        {!failed && comments === null ? <div className="comments-loading"><span className="spinner" /></div> : null}
        {!failed && comments?.length === 0 ? <div className="comments-empty">{t("comments_empty")}</div> : null}
        {(comments ?? []).map((comment) => (
          <div key={comment.id} className={`comment-item ${comment.is_internal ? "comment-internal" : ""}`.trim()}>
            <div className="comment-avatar"
              style={{ background: comment.author_role === "admin" ? "var(--brand-500)" : "var(--success-600)" }}>
              {initials(comment.author_name ?? "")}
            </div>
            <div className="comment-body">
              <div className="comment-header">
                <span className="comment-author">{comment.author_name}</span>
                {comment.author_company ? <span className="comment-company">{comment.author_company}</span> : null}
                {comment.author_role === "admin" ? <span className="badge badge-brand">{t("users_role_admin")}</span> : null}
                {comment.is_internal ? <span className="badge badge-warning">{t("comments_internal")}</span> : null}
                <span className="comment-time">{labels.ago(comment.created_at)}</span>
                {staff || comment.user_id === user?.id ? (
                  <button type="button" className="comment-delete-btn" aria-label={t("comments_delete")}
                    title={t("comments_delete")} disabled={busy}
                    onClick={() => void change(() => api.delete(`/api/comments/${comment.id}`))}>
                    ×
                  </button>
                ) : null}
              </div>
              <div className="comment-text">{comment.body}</div>
            </div>
          </div>
        ))}
      </div>
      {user?.role === "observer" ? null : (
        <div className="comment-form">
          <TextareaInput id="comment-input" rows={2} maxLength={4000} value={text}
            aria-label={t("leads_comments")}
            placeholder={t(staff ? "comments_placeholder_staff" : "comments_placeholder_partner")}
            onChange={(e) => setText(e.target.value)} />
          <div className="action-row">
            {staff ? (
              <label className="checkbox-inline text-xs">
                <input id="comment-internal" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                <span>{t("comments_internal_toggle").trim()}</span>
              </label>
            ) : null}
            <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send()}>{t("comments_send")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
