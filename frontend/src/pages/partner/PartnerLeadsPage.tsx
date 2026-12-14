import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { Lead, LeadComment, LeadStage } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput, TextareaInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

export function PartnerLeadsPage() {
  const { api } = useAuth();
  const { lang, t, formatCurrency, formatDate } = useI18n();
  const { showToast } = useToast();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [selected, setSelected] = useState<Lead | null>(null);
  const [comments, setComments] = useState<LeadComment[]>([]);
  const [commentBody, setCommentBody] = useState("");
  const [infoReply, setInfoReply] = useState("");
  const [nextStage, setNextStage] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [leadsRes, stagesRes] = await Promise.all([
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<{ stages?: LeadStage[] }>("/api/lead-stages"),
      ]);
      setLeads(Array.isArray(leadsRes.leads) ? leadsRes.leads : []);
      setStages(Array.isArray(stagesRes.stages) ? stagesRes.stages.filter((s) => s.active) : []);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const stageLabel = useCallback(
    (key: string) => {
      const st = stages.find((s) => s.key === key);
      if (!st) return key;
      return lang === "en" && st.name_en ? st.name_en : st.name;
    },
    [lang, stages],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((lead) => {
      if (stageFilter && lead.status !== stageFilter) return false;
      if (!q) return true;
      return (
        lead.company.toLowerCase().includes(q) ||
        lead.client_name.toLowerCase().includes(q) ||
        lead.id.toLowerCase().includes(q)
      );
    });
  }, [leads, search, stageFilter]);

  async function openLead(lead: Lead) {
    setSelected(lead);
    setNextStage(lead.status);
    setComments([]);
    try {
      const [detail, comm] = await Promise.all([
        api.get<{ lead?: Lead }>(`/api/leads/${encodeURIComponent(lead.id)}`),
        api.get<{ comments?: LeadComment[] }>(`/api/leads/${encodeURIComponent(lead.id)}/comments`),
      ]);
      if (detail.lead) setSelected(detail.lead);
      setComments(Array.isArray(comm.comments) ? comm.comments : []);
    } catch {
      // Keep summary lead open
    }
  }

  async function handleMoveStage() {
    if (!selected || !nextStage || nextStage === selected.status) return;
    const target = stages.find((s) => s.key === nextStage);
    const confirmedTerminal = Boolean(target?.is_terminal);
    try {
      await api.patch(`/api/leads/${encodeURIComponent(selected.id)}/stage`, {
        status: nextStage,
        confirmed_terminal: confirmedTerminal,
      });
      showToast("success", t("al_lead_moved"), "");
      await loadData();
      setSelected(null);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function handleSendInfo(e: FormEvent) {
    e.preventDefault();
    if (!selected || !infoReply.trim()) return;
    try {
      await api.post(`/api/leads/${encodeURIComponent(selected.id)}/information`, {
        message: infoReply.trim(),
        expected_revision: selected.revision ?? 1,
      });
      setInfoReply("");
      showToast("success", t("int_saved"), "");
      await loadData();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!selected || !commentBody.trim()) return;
    try {
      await api.post(`/api/leads/${encodeURIComponent(selected.id)}/comments`, { body: commentBody.trim() });
      setCommentBody("");
      const comm = await api.get<{ comments?: LeadComment[] }>(
        `/api/leads/${encodeURIComponent(selected.id)}/comments`,
      );
      setComments(Array.isArray(comm.comments) ? comm.comments : []);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  const cols: Column<Lead>[] = [
    { key: "id", header: "ID", render: (r) => <code>{r.id}</code>, sortValue: (r) => r.id },
    { key: "company", header: t("form_lead_company"), render: (r) => r.company, sortValue: (r) => r.company },
    { key: "client", header: t("form_lead_client_name"), render: (r) => r.client_name },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value), sortValue: (r) => r.value },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone="brand">{stageLabel(r.status)}</StatusBadge> },
    { key: "created", header: t("col_date"), render: (r) => formatDate(r.created_at), sortValue: (r) => r.created_at },
  ];

  return (
    <AppShell
      area="partner"
      heading={t("nav_my_leads")}
      headerActions={
        <Link to="/partner/new-lead">
          <Button size="sm">{t("nav_new_lead")}</Button>
        </Link>
      }
    >
      <Card>
        <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
          <TextInput
            id="partner-leads-search"
            placeholder={t("search_placeholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 280 }}
          />
          <SelectInput
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            style={{ maxWidth: 220 }}
          >
            <option value="">{t("all_statuses")}</option>
            {stages.map((st) => (
              <option key={st.key} value={st.key}>
                {lang === "en" && st.name_en ? st.name_en : st.name}
              </option>
            ))}
          </SelectInput>
        </div>

        <DataTable
          rows={filtered}
          columns={cols}
          rowKey={(r) => r.id}
          tbodyId="leads-tbody"
          loading={loading}
          emptyText={t("pt_no_leads")}
          onRowClick={(lead) => void openLead(lead)}
        />
      </Card>

      <Modal
        id="partner-lead-modal"
        open={Boolean(selected)}
        title={selected ? `${selected.company} (${selected.id})` : ""}
        onClose={() => setSelected(null)}
        size="lg"
      >
        {selected ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <strong>{selected.client_name}</strong> · {selected.client_email} · {formatCurrency(selected.value)}
            </div>
            {selected.notes ? <p className="text-sm">{selected.notes}</p> : null}

            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <SelectInput value={nextStage} onChange={(e) => setNextStage(e.target.value)}>
                {stages.map((st) => (
                  <option key={st.key} value={st.key}>
                    {lang === "en" && st.name_en ? st.name_en : st.name}
                  </option>
                ))}
              </SelectInput>
              <Button size="sm" onClick={() => void handleMoveStage()}>
                {t("action_save")}
              </Button>
            </div>

            {selected.registration_status === "info_requested" ? (
              <form onSubmit={(e) => void handleSendInfo(e)}>
                <FormField label={t("lead_notes")} htmlFor="partner-info-reply">
                  <TextareaInput
                    id="partner-info-reply"
                    value={infoReply}
                    onChange={(e) => setInfoReply(e.target.value)}
                    rows={2}
                  />
                </FormField>
                <Button type="submit" size="sm">
                  {t("agent_send")}
                </Button>
              </form>
            ) : null}

            <div>
              <h4 className="text-sm">{t("leads_comments")}</h4>
              {comments.map((c) => (
                <div key={c.id} className="comment-item" style={{ padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                  <div className="text-xs text-tertiary">{c.author_name || ""} · {formatDate(c.created_at)}</div>
                  <div className="text-sm">{c.body}</div>
                </div>
              ))}
              <form onSubmit={(e) => void handleAddComment(e)} style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <TextInput
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder={t("comments_placeholder_partner")}
                />
                <Button type="submit" size="sm">
                  {t("agent_send")}
                </Button>
              </form>
            </div>
          </div>
        ) : null}
      </Modal>
    </AppShell>
  );
}
