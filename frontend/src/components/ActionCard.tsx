import { useState } from "react";
import type { AgentActionProposal, TranslationItem, TranslationOutcome } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n";

const nameOf = (item: TranslationItem) => item.polish ?? item.english ?? String(item.id ?? "");
const withReason = (item: TranslationItem) => `${nameOf(item)} — ${item.message ?? ""}`;

/** A change the assistant prepared. Only a click here carries it out. */
export function ActionCard({ action, superseded, onAnswer, onRetry }: {
  action: AgentActionProposal;
  /** A newer proposal has replaced this one. */
  superseded: boolean;
  onAnswer: (text: string) => void;
  onRetry: (prompt: string) => void;
}) {
  const { api } = useAuth();
  const { t } = useI18n();
  const [state, setState] = useState<"pending" | "running" | "complete" | "cancelled" | "partial">("pending");
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState<TranslationOutcome | null>(null);
  const undecided = state === "pending" || state === "running";
  const expired = superseded && undecided;
  const financial = action.risk === "financial";

  async function decide(kind: "confirm" | "cancel") {
    setState("running");
    setNote(t(kind === "confirm" ? "agent_executing" : "agent_cancelling"));
    try {
      const answer = await api.post<{ response?: string; result?: { translations?: TranslationOutcome } }>(
        `/api/agent/actions/${encodeURIComponent(action.id)}/${kind}`,
        {},
      );
      const translations = answer.result?.translations;
      if (kind === "confirm" && translations?.partial) {
        setState("partial");
        setNote(t("agent_partially_saved"));
        setOutcome(translations);
      } else {
        setState(kind === "confirm" ? "complete" : "cancelled");
        setNote(t(kind === "confirm" ? "agent_executed" : "agent_cancelled"));
      }
      onAnswer(answer.response || t("agent_done"));
    } catch (err) {
      setState("pending");
      setNote(t("agent_failed_prefix", { message: (err instanceof Error && err.message) || t("agent_server_error") }));
    }
  }

  const classes = [
    "agent-action-card",
    financial ? "is-financial" : "",
    expired ? "is-expired" : "",
    undecided ? "" : `is-${state}`,
  ];
  return (
    <article className={classes.filter(Boolean).join(" ")} data-testid="agent-action-card">
      <div className="agent-action-eyebrow">{t(financial ? "agent_financial_confirmation" : "agent_data_confirmation")}</div>
      <div className="agent-action-title">{action.title || t("agent_confirm_operation")}</div>
      <dl className="agent-action-summary">
        {action.summary.map((line, index) => [
          <dt key={`label-${index}`}>{line.label || t("agent_data")}</dt>,
          <dd key={`value-${index}`}>{String(line.value ?? "—")}</dd>,
        ])}
      </dl>
      <div className="agent-action-state" role="status">
        {expired ? t("agent_superseded") : note || t("agent_nothing_saved")}
      </div>
      {outcome ? (
        <div className="agent-action-outcome">
          {outcome.written.length > 0 ? (
            <OutcomeRow label={t("agent_translations_written_label")} text={`${outcome.written.length}: ${outcome.written.map(nameOf).join(", ")}`} />
          ) : null}
          {outcome.failed ? <OutcomeRow label={t("agent_translations_failed_label")} text={withReason(outcome.failed)} /> : null}
          {outcome.outcome_unknown ? (
            <OutcomeRow label={t("agent_translations_unknown_label")} text={withReason(outcome.outcome_unknown)} />
          ) : null}
          {outcome.not_attempted.length > 0 ? (
            <OutcomeRow label={t("agent_translations_skipped_label")} text={outcome.not_attempted.map(nameOf).join(", ")} />
          ) : null}
          {outcome.failed || outcome.outcome_unknown || outcome.not_attempted.length > 0 ? (
            <button type="button" className="agent-action-retry" onClick={() => onRetry(t("agent_translations_retry_prompt"))}>
              {t("agent_translations_retry")}
            </button>
          ) : null}
        </div>
      ) : null}
      {undecided && !expired ? (
        <div className="agent-action-buttons">
          <button type="button" className="agent-action-cancel" disabled={state === "running"} onClick={() => void decide("cancel")}>
            {t("agent_cancel")}
          </button>
          <button type="button" className="agent-action-confirm" disabled={state === "running"} onClick={() => void decide("confirm")}>
            {action.confirm_label || t("agent_confirm")}
          </button>
        </div>
      ) : null}
    </article>
  );
}

function OutcomeRow({ label, text }: { label: string; text: string }) {
  return <div className="agent-action-outcome-row"><strong>{label}</strong> {text}</div>;
}
