import { useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { whole } from "../../../company";
import type { Lead, LeadStage } from "../../../api/types";
import { useAuth } from "../../../auth/AuthContext";
import { Button, EmptyState, SelectInput } from "../../../components/FormControls";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { useI18n } from "../../../i18n";
import { stageColor, useLeadLabels } from "../../../leads/labels";
import { envelope, messageOf, statusOf } from "../../../leads/model";
import { CommissionNote } from "./CommissionNote";

interface BoardProps {
  leads: Lead[];
  stages: LeadStage[];
  onOpen: (id: string) => void;
  onSaved: (lead: Lead) => void;
  onReload: () => Promise<unknown>;
}

/** The partner's accepted leads, one column per stage in the producer's order. */
export function SalesBoard({ leads, stages, onOpen, onSaved, onReload }: BoardProps) {
  const { api } = useAuth();
  const { t } = useI18n();
  const { showToast } = useToast();
  const labels = useLeadLabels();
  const [busy, setBusy] = useState<string[]>([]);
  const [closing, setClosing] = useState<{ lead: Lead; stage: LeadStage } | null>(null);
  const [over, setOver] = useState("");
  const dragged = useRef<string | null>(null);

  // The card moves once the server has confirmed, for a drag and for the select alike.
  async function move(lead: Lead, stage: LeadStage, confirmed: boolean) {
    setClosing(null);
    setBusy((prev) => [...prev, lead.id]);
    try {
      const data = await api.patch<{ lead: Lead }>(`/api/leads/${encodeURIComponent(lead.id)}/stage`, {
        target_stage: stage.key, confirmed_terminal: confirmed, ...envelope(lead, `stage-${stage.key}`),
      });
      showToast("success", t("toast_changes_saved"), t("pt_moved_to_stage", { stage: labels.stage(stage) }));
      onSaved(data.lead);
    } catch (err) {
      if (statusOf(err) === 409) showToast("error", t("pt_lead_changed"), messageOf(err) || t("pt_refresh_before_save"));
      else showToast("error", t("pt_save_failed"), messageOf(err) || t("pt_check_connection"));
      // The write may have landed even though the answer was lost.
      await onReload();
    } finally {
      setBusy((prev) => prev.filter((id) => id !== lead.id));
    }
  }

  function request(lead: Lead, key: string) {
    const stage = stages.find((item) => item.key === key);
    if (!stage || key === lead.status || busy.includes(lead.id)) return;
    if (stage.is_terminal) setClosing({ lead, stage });
    else void move(lead, stage, false);
  }

  function drop(key: string) {
    const lead = leads.find((item) => item.id === dragged.current);
    dragged.current = null;
    setOver("");
    if (lead) request(lead, key);
  }

  if (!stages.length) return <EmptyState title={t("brak_dostepnego_etapu_sprzedazy_producent_musi_s")} />;
  if (!leads.length) {
    return (
      <EmptyState title={t("brak_zaakceptowanych_leadow")} description={t("zaakceptowane_zgloszenia_pojawia_sie_tutaj_spraw")} />
    );
  }

  const card = (lead: Lead, stage?: LeadStage) => (
    <BoardCard key={lead.id} lead={lead} stage={stage} stages={stages} busy={busy.includes(lead.id)}
      onOpen={() => onOpen(lead.id)} onMove={(key) => request(lead, key)}
      onDrag={(active) => { dragged.current = active ? lead.id : null; }} />
  );
  const strays = leads.filter((lead) => !stages.some((stage) => stage.key === lead.status));

  return (
    <>
      <div className="kanban-board" id="kanban-board">
        {stages.map((stage) => {
          const own = leads.filter((lead) => lead.status === stage.key);
          return (
            <div key={stage.key} className="kanban-column">
              <div className="kanban-column-header">
                <span className="kanban-column-dot" style={{ background: stageColor(stage) }} />
                <span className="kanban-column-name">{labels.stage(stage)}</span>
                <span className="kanban-column-count">{own.length}</span>
              </div>
              <div className={`kanban-column-body ${over === stage.key ? "is-drag-over" : ""}`.trim()} data-stage-key={stage.key}
                onDragOver={(event) => {
                  if (!dragged.current) return;
                  event.preventDefault();
                  setOver(stage.key);
                }}
                onDragLeave={() => setOver("")}
                onDrop={(event) => {
                  event.preventDefault();
                  drop(stage.key);
                }}>
                {own.length ? own.map((lead) => card(lead, stage)) : (
                  <div className="kanban-column-empty">{t("pt_no_leads_in_stage")}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {strays.length ? (
        <div className="kanban-unknown">
          <div className="kanban-unknown-heading">{t("etap_niedostepny")}</div>
          {strays.map((lead) => card(lead))}
        </div>
      ) : null}

      <Modal id="close-lead-modal" open={Boolean(closing)} size="sm" onClose={() => setClosing(null)}
        title={t(closing?.stage.kind === "win" ? "pk_mark_as_won" : "pk_mark_as_lost")}
        footer={closing ? (
          <>
            <Button variant="ghost" autoFocus onClick={() => setClosing(null)}>{t("pk_keep_current_stage")}</Button>
            <Button onClick={() => void move(closing.lead, closing.stage, true)}>
              {t(closing.stage.kind === "win" ? "pk_mark_as_won" : "pk_mark_as_lost")}
            </Button>
          </>
        ) : null}>
        {closing ? (
          <p>{t(closing.stage.kind === "win" ? "pt_mark_won_q" : "pt_mark_lost_q", { company: closing.lead.company })}</p>
        ) : null}
      </Modal>
    </>
  );
}

function BoardCard({ lead, stage, stages, busy, onOpen, onMove, onDrag }: {
  lead: Lead;
  stage?: LeadStage;
  stages: LeadStage[];
  busy: boolean;
  onOpen: () => void;
  onMove: (key: string) => void;
  onDrag: (active: boolean) => void;
}) {
  const { t, formatCurrency } = useI18n();
  const labels = useLeadLabels();
  const [target, setTarget] = useState<string | null>(null);
  // A drag event always points at the whole card, so the grip is noted on the press before it.
  const fromHandle = useRef(false);
  const movable = Boolean(stage && !stage.is_terminal);

  return (
    <div className="lead-card kanban-card" draggable={movable} aria-busy={busy}
      onMouseDown={(event) => {
        fromHandle.current = Boolean((event.target as Element).closest(".kanban-card-handle"));
      }}
      onDragStart={(event) => {
        if (!fromHandle.current || busy) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", lead.id);
        onDrag(true);
      }}
      onDragEnd={() => onDrag(false)}>
      <div className="lead-card-header kanban-card-header">
        <div>
          <button type="button" className="kanban-card-name" onClick={onOpen}>{whole(lead.company || lead.client_name)}</button>
          <div className="lead-card-id kanban-card-id">{lead.id}</div>
        </div>
        {movable ? (
          <button type="button" className="kanban-card-handle" aria-label={t("pt_move_drag")} disabled={busy}>
            <GripVertical size={18} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className="lead-card-meta kanban-card-meta">
        <div className="text-sm text-secondary">{lead.client_name}</div>
        <span className="lead-card-value">{formatCurrency(lead.value)}</span>
        <div>
          <span className="text-xs text-tertiary">{t("prowizja")}: </span>
          <CommissionNote lead={lead} lost={stage?.kind === "lose"} />
        </div>
      </div>
      <div className="kanban-card-footer">
        {movable ? (
          <>
            <SelectInput className="kanban-card-stage-select" aria-label={t("pt_change_stage")} disabled={busy}
              value={target ?? lead.status ?? ""} onChange={(e) => setTarget(e.target.value)}>
              {stages.map((item) => (
                <option key={item.key} value={item.key} disabled={item.key === lead.status}>{labels.stage(item)}</option>
              ))}
            </SelectInput>
            {target || busy ? (
              <Button size="sm" disabled={busy} onClick={() => {
                if (target) onMove(target);
                setTarget(null);
              }}>
                {t(busy ? "pt_saving" : "pt_change_stage")}
              </Button>
            ) : null}
          </>
        ) : (
          <p className="kanban-card-readonly-note">{t(stage ? "pt_lead_closed" : "pt_stage_unavailable")}</p>
        )}
      </div>
    </div>
  );
}
