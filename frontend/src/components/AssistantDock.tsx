import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  BarChart3, Bot, ClipboardList, Maximize2, Minimize2, Plus, RotateCcw, Send, Sparkles, TriangleAlert, Users, X,
  type LucideIcon,
} from "lucide-react";
import type { AgentActionProposal, AgentMessage, AgentStatus } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { readStoredPreference, useI18n, writeStoredPreference } from "../i18n";
import { ActionCard } from "./ActionCard";

// A model turn can take minutes; the server stops it after 210 seconds.
const CHAT_TIMEOUT_MS = 220_000;

type Entry =
  | { kind: "user" | "ai" | "alert"; text: string }
  | { kind: "action"; action: AgentActionProposal };

const QUICK: Record<"admin" | "partner", { icon: LucideIcon; label: string; prompt: string }[]> = {
  admin: [
    { icon: BarChart3, label: "agent_quick_stats", prompt: "agent_chip_stats" },
    { icon: Sparkles, label: "agent_quick_new_leads", prompt: "agent_chip_new_leads" },
    { icon: Users, label: "agent_quick_partners", prompt: "agent_chip_active_partners" },
  ],
  partner: [
    { icon: BarChart3, label: "agent_quick_my_stats", prompt: "agent_chip_my_stats" },
    { icon: ClipboardList, label: "agent_quick_my_leads", prompt: "agent_chip_my_latest" },
    { icon: Plus, label: "agent_quick_prepare_lead", prompt: "agent_chip_new_lead" },
  ],
};

export function AssistantDock() {
  const { user } = useAuth();
  const role = user?.role;
  return role === "admin" || role === "partner" ? <Assistant role={role} /> : null;
}

function Assistant({ role }: { role: "admin" | "partner" }) {
  const { api } = useAuth();
  const { lang, t } = useI18n();
  const [open, setOpen] = useState(() => readStoredPreference("ph_chat", "closed") === "open");
  const [wide, setWide] = useState(false);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [greeted, setGreeted] = useState(true);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const wantsFocus = useRef(false);
  const disabled = Boolean(status?.disabled);
  const add = (...more: Entry[]) => setEntries((known) => [...known, ...more]);

  const checkStatus = useCallback(async () => {
    try {
      setStatus(await api.get<AgentStatus>("/api/agent/status"));
    } catch {
      setStatus({ available: false });
    }
  }, [api]);

  useEffect(() => {
    void checkStatus();
    // The server keeps the conversation, so it follows the reader from screen
    // to screen. Proposals are left out: their confirmation is single-use.
    api
      .get<{ messages?: AgentMessage[] }>("/api/agent/history")
      .then(({ messages }) => {
        if (!messages?.length) return;
        setGreeted(false);
        setEntries((known) => known.length > 0 ? known : messages.map((message) => ({
          kind: message.role === "user" ? "user" : "ai", text: message.content,
        })));
      })
      .catch(() => undefined);
  }, [api, checkStatus]);

  // css/main.css narrows the page by the width of the open window.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.chat = open && !disabled ? "open" : "closed";
    root.dataset.chatWide = String(wide);
    return () => {
      delete root.dataset.chat;
      delete root.dataset.chatWide;
    };
  }, [open, wide, disabled]);

  useEffect(() => {
    if (open && !busy && wantsFocus.current) {
      wantsFocus.current = false;
      input.current?.focus();
    }
  }, [open, busy]);

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [entries, busy, open]);

  if (disabled) return null;

  function show(next: boolean) {
    wantsFocus.current = next;
    writeStoredPreference("ph_chat", next ? "open" : "closed");
    setOpen(next);
  }

  async function ask(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    add({ kind: "user", text: question });
    setPrompt("");
    setBusy(true);
    wantsFocus.current = true;
    try {
      const reply = await api.post<{ response?: string; error?: string; action?: AgentActionProposal | null }>(
        "/api/agent/chat", { prompt: question, lang }, { timeoutMs: CHAT_TIMEOUT_MS },
      );
      if (reply.response) add({ kind: "ai", text: reply.response });
      else if (reply.error) add({ kind: "alert", text: reply.error });
      if (reply.action) add({ kind: "action", action: reply.action });
    } catch (err) {
      add({ kind: "alert", text: (err instanceof Error && err.message) || t("agent_no_model_connection") });
      void checkStatus();
    } finally {
      setBusy(false);
    }
  }

  async function restart() {
    setEntries([]);
    setGreeted(true);
    try {
      await api.post("/api/agent/reset", {});
    } catch {
      add({ kind: "alert", text: t("agent_clear_failed") });
    }
  }

  const offline = status !== null && !status.available;
  const statusText = status === null
    ? t("agent_model_checking")
    : status.message || t(offline ? "agent_model_unavailable" : "agent_title");
  const lastAction = entries.map((entry) => entry.kind).lastIndexOf("action");
  const asked = !greeted || entries.some((entry) => entry.kind === "user");

  return (
    <>
      <button
        type="button"
        id="agent-toggle"
        className={`agent-header-toggle${open ? " active" : ""}${offline ? " is-offline" : ""}`}
        title={t("agent_title")}
        aria-label={t("agent_title")}
        aria-controls="agent-panel"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        <Bot size={18} aria-hidden="true" />
      </button>
      {createPortal(
        <section id="agent-panel" className={`agent-dock${open ? " open" : ""}`} aria-label={t("agent_title")} inert={!open}>
          <header className="agent-chat-header">
            <div className="agent-header-title">
              <Bot size={18} aria-hidden="true" />
              <span>{t("agent_title")}</span>
              <span
                className={`agent-status-dot ${status === null ? "is-checking" : offline ? "is-offline" : "is-online"}`}
                role="img"
                aria-label={statusText}
                title={statusText}
              />
            </div>
            <div className="agent-header-actions">
              <button type="button" className="agent-header-btn" title={t("agent_new_chat")} aria-label={t("agent_new_chat")} onClick={() => void restart()}>
                <RotateCcw size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="agent-header-btn agent-expand"
                title={t("agent_expand_window")}
                aria-label={t("agent_expand_window")}
                aria-pressed={wide}
                onClick={() => setWide(!wide)}
              >
                {wide ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
              </button>
              <button type="button" className="agent-header-btn" title={t("agent_close_window")} aria-label={t("agent_close_window")} onClick={() => show(false)}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="agent-chat-messages" ref={list} aria-live="polite">
            {greeted ? (
              <Bubble kind="ai" text={t("agent_greeting", { abilities: t(`agent_abilities_${role}`) })} />
            ) : null}
            {entries.map((entry, index) =>
              entry.kind === "action" ? (
                <ActionCard
                  key={entry.action.id}
                  action={entry.action}
                  superseded={index < lastAction}
                  onAnswer={(text) => add({ kind: "ai", text })}
                  onRetry={(text) => void ask(text)}
                />
              ) : (
                <Bubble key={index} kind={entry.kind} text={entry.text} />
              ),
            )}
            {busy ? (
              <div className="agent-msg ai agent-typing-msg">
                <div className="agent-typing"><span /><span /><span /></div>
              </div>
            ) : null}
          </div>

          {asked ? null : (
            <div className="agent-quick-actions">
              {QUICK[role].map(({ icon: Icon, label, prompt: question }) => (
                <button key={label} type="button" className="agent-quick-btn" onClick={() => void ask(t(question))}>
                  <Icon size={14} aria-hidden="true" /> {t(label)}
                </button>
              ))}
            </div>
          )}
          <p className="agent-ai-notice">{t("agent_ai_notice")}</p>
          <form
            className="agent-chat-input"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void ask(prompt);
            }}
          >
            <input
              ref={input}
              type="text"
              maxLength={4000}
              autoComplete="off"
              aria-label={t("agent_message_label")}
              placeholder={t(`agent_placeholder_${role}`)}
              value={prompt}
              disabled={busy}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <button type="submit" title={t("agent_send")} aria-label={t("agent_send_message")} disabled={busy || !prompt.trim()}>
              <Send size={16} aria-hidden="true" />
            </button>
          </form>
        </section>,
        document.body,
      )}
    </>
  );
}

/** Plain text only. The model's own text is marked as such for machines too (AI Act art. 50). */
function Bubble({ kind, text }: { kind: "user" | "ai" | "alert"; text: string }) {
  return (
    <div className={`agent-msg ${kind === "user" ? "user" : "ai"}`} data-generated-by={kind === "ai" ? "ai" : undefined}>
      <div className={`agent-msg-content${kind === "alert" ? " agent-msg-alert" : ""}`}>
        {kind === "alert" ? <TriangleAlert size={16} aria-hidden="true" /> : null}
        {text}
      </div>
    </div>
  );
}
