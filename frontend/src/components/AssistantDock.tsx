import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, Check, Maximize2, Minimize2, RotateCcw, Send, X } from "lucide-react";
import type { AgentActionProposal, AgentMessage, AgentStatus } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n";
import { Button } from "./FormControls";

const CHAT_TIMEOUT_MS = 200_000;

export function AssistantDock() {
  const { user, api } = useAuth();
  const { lang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [proposal, setProposal] = useState<AgentActionProposal | null>(null);
  const [proposalState, setProposalState] = useState<"pending" | "running" | "done" | "cancelled">("pending");
  const [proposalNote, setProposalNote] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canUse = user?.role === "admin" || user?.role === "partner";

  const loadStatusAndHistory = useCallback(async () => {
    if (!canUse) return;
    try {
      const [st, hist] = await Promise.all([
        api.get<AgentStatus>("/api/agent/status"),
        api.get<{ messages?: AgentMessage[] }>("/api/agent/history"),
      ]);
      setStatus(st);
      setMessages(Array.isArray(hist.messages) ? hist.messages : []);
    } catch {
      setStatus({ available: false, message: t("agent_model_check_failed") });
    }
  }, [api, canUse, t]);

  useEffect(() => {
    if (open && canUse) {
      void loadStatusAndHistory();
    }
  }, [open, canUse, loadStatusAndHistory]);

  if (!canUse) return null;

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    setError(null);
    setBusy(true);
    setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
    setPrompt("");
    try {
      const reply = await api.post<{
        response?: string;
        action?: AgentActionProposal | null;
      }>("/api/agent/chat", { prompt: trimmed, lang }, { timeoutMs: CHAT_TIMEOUT_MS });
      if (reply.response) {
        setMessages((prev) => [...prev, { role: "assistant", content: reply.response ?? "" }]);
      }
      if (reply.action) {
        setProposal(reply.action);
        setProposalState("pending");
        setProposalNote("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("agent_server_error"));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmAction() {
    if (!proposal || proposalState !== "pending") return;
    setProposalState("running");
    setError(null);
    try {
      const res = await api.post<{ message?: string }>(
        `/api/agent/actions/${encodeURIComponent(proposal.id)}/confirm`,
        {},
      );
      setProposalState("done");
      setProposalNote(res.message || t("agent_executed"));
    } catch (err) {
      setProposalState("pending");
      setError(
        t("agent_failed_prefix", {
          message: err instanceof Error ? err.message : t("agent_server_error"),
        }),
      );
    }
  }

  async function handleCancelAction() {
    if (!proposal || proposalState !== "pending") return;
    setProposalState("running");
    try {
      await api.post(`/api/agent/actions/${encodeURIComponent(proposal.id)}/cancel`, {});
      setProposalState("cancelled");
      setProposalNote(t("agent_cancelled"));
    } catch (err) {
      setProposalState("pending");
      setError(err instanceof Error ? err.message : t("agent_server_error"));
    }
  }

  async function handleReset() {
    try {
      await api.post("/api/agent/reset", {});
      setMessages([]);
      setProposal(null);
      setProposalNote("");
      setError(null);
    } catch {
      setError(t("agent_clear_failed"));
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="agent-fab"
        aria-label={t("agent_title")}
        onClick={() => setOpen(true)}
      >
        <Bot size={20} aria-hidden="true" />
        <span>{t("agent_title")}</span>
      </button>
    );
  }

  return (
    <aside
      className={`agent-panel ${expanded ? "agent-panel-expanded" : ""}`.trim()}
      aria-label={t("agent_title")}
    >
      <div className="agent-header">
        <div className="agent-header-title">
          <Bot size={18} aria-hidden="true" />
          <strong>{t("agent_title")}</strong>
        </div>
        <div className="agent-header-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={t("agent_new_chat")}
            onClick={() => void handleReset()}
          >
            <RotateCcw size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={expanded ? t("agent_close") : t("agent_expand_window")}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={t("agent_close_window")}
            onClick={() => setOpen(false)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="agent-notice text-xs text-tertiary">{t("agent_ai_notice")}</p>

      {status && !status.available ? (
        <div className="agent-status-banner" role="status">
          {status.message || t("agent_model_unavailable")}
        </div>
      ) : null}

      <div className="agent-messages">
        {messages.length === 0 ? (
          <div className="agent-msg agent-msg-assistant">
            {t("agent_greeting", {
              abilities:
                user?.role === "admin"
                  ? t("agent_abilities_admin")
                  : t("agent_abilities_partner"),
            })}
          </div>
        ) : (
          messages.map((msg, idx) => (
            <div key={idx} className={`agent-msg agent-msg-${msg.role}`}>
              {msg.content}
            </div>
          ))
        )}

        {proposal ? (
          <div className="agent-action-card" data-testid="agent-action-card">
            <div className="agent-action-title">{t("agent_data_confirmation")}</div>
            <p className="agent-action-summary">{proposal.summary}</p>
            <p className="text-xs text-tertiary">{t("agent_nothing_saved")}</p>
            {proposal.details ? (
              <dl className="agent-action-details">
                {Object.entries(proposal.details).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v === null ? "—" : String(v)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {proposalNote ? (
              <div className="agent-action-result" role="status">
                {proposalNote}
              </div>
            ) : (
              <div className="agent-action-buttons">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={proposalState !== "pending"}
                  onClick={() => void handleConfirmAction()}
                >
                  <Check size={14} aria-hidden="true" /> {t("agent_confirm")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={proposalState !== "pending"}
                  onClick={() => void handleCancelAction()}
                >
                  {t("agent_cancel")}
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="agent-error text-xs text-danger" role="alert">
          {error}
        </div>
      ) : null}

      <form className="agent-form" onSubmit={(e) => void handleSend(e)}>
        <input
          type="text"
          className="form-input"
          aria-label={t("agent_message_label")}
          placeholder={
            user?.role === "admin"
              ? t("agent_placeholder_admin")
              : t("agent_placeholder_partner")
          }
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={busy}
        />
        <Button type="submit" variant="primary" size="sm" disabled={busy || !prompt.trim()}>
          <Send size={14} aria-hidden="true" /> {t("agent_send")}
        </Button>
      </form>
    </aside>
  );
}
