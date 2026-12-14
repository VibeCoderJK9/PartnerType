import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import type { Lead, LeadComment, LeadStage, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { DataTable, type Column } from "../../components/DataTable";
import { Button, Card, FormField, SelectInput, StatusBadge, TextInput } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";

function decisionEnvelope(lead: Lead, action: string) {
  const revision = Number(lead.revision ?? 0);
  return {
    expected_revision: revision,
    operation_id: `${action}-${lead.id}-${revision}`,
  };
}

export function AdminLeadsPage() {
  const { user, api } = useAuth();
  const { lang, t, formatCurrency, formatDate } = useI18n();
  const { showToast } = useToast();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [partners, setPartners] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [selected, setSelected] = useState<Lead | null>(null);
  const [comments, setComments] = useState<LeadComment[]>([]);
  const [commentBody, setCommentBody] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignPartnerId, setAssignPartnerId] = useState("");
  const [assignCompany, setAssignCompany] = useState("");
  const [assignClient, setAssignClient] = useState("");
  const [assignEmail, setAssignEmail] = useState("");
  const [assignValue, setAssignValue] = useState("");
  const [busy, setBusy] = useState(false);

  const isObserver = user?.role === "observer";

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [leadsRes, stagesRes, partnersRes] = await Promise.all([
        api.get<{ leads?: Lead[] }>("/api/leads"),
        api.get<{ stages?: LeadStage[] }>("/api/lead-stages"),
        api.get<{ partners?: User[] }>("/api/partners").catch(() => ({ partners: [] })),
      ]);
      setLeads(Array.isArray(leadsRes.leads) ? leadsRes.leads : []);
      setStages(Array.isArray(stagesRes.stages) ? stagesRes.stages.filter((s) => s.active) : []);
      setPartners(Array.isArray(partnersRes.partners) ? partnersRes.partners : []);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
        lead.id.toLowerCase().includes(q) ||
        (lead.partner_name || "").toLowerCase().includes(q)
      );
    });
  }, [leads, search, stageFilter]);

  async function openLead(lead: Lead) {
    setSelected(lead);
    setComments([]);
    setRejectReason("");
    setReopenReason("");
    try {
      const [detailRes, commRes] = await Promise.all([
        api.get<{ lead?: Lead }>(`/api/leads/${encodeURIComponent(lead.id)}`),
        api.get<{ comments?: LeadComment[] }>(`/api/leads/${encodeURIComponent(lead.id)}/comments`),
      ]);
      if (detailRes.lead) setSelected(detailRes.lead);
      setComments(Array.isArray(commRes.comments) ? commRes.comments : []);
    } catch {
      // Keep summary lead visible
    }
  }

  function syncLeadInList(updated: Lead) {
    setLeads((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
  }

  async function handleAccept() {
    if (!selected || busy) return;
    setBusy(true);
    try {
      const res = await api.post<{ lead: Lead }>(
        `/api/leads/${encodeURIComponent(selected.id)}/registration`,
        { action: "accept", ...decisionEnvelope(selected, "accept") },
      );
      syncLeadInList(res.lead);
      showToast("success", t("al_lead_accepted"), `${res.lead.client_name} — ${res.lead.company}`);
      // Close modal after accepting, matching the registration review workflow.
      setSelected(null);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    if (!selected || !rejectReason.trim() || busy) return;
    setBusy(true);
    try {
      const res = await api.post<{ lead: Lead }>(
        `/api/leads/${encodeURIComponent(selected.id)}/registration`,
        { action: "reject", message: rejectReason.trim(), ...decisionEnvelope(selected, "reject") },
      );
      syncLeadInList(res.lead);
      setSelected(res.lead);
      showToast("error", t("al_lead_rejected"), res.lead.company);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleAdvance(stageKey: string) {
    if (!selected || busy) return;
    setBusy(true);
    try {
      const res = await api.patch<{ lead: Lead }>(
        `/api/leads/${encodeURIComponent(selected.id)}`,
        { status: stageKey, ...decisionEnvelope(selected, `stage-${stageKey}`) },
      );
      syncLeadInList(res.lead);
      setSelected(res.lead);
      showToast("success", t("al_lead_moved"), `${res.lead.client_name} — ${res.lead.company}`);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleReopen() {
    if (!selected || !reopenReason.trim() || busy) return;
    setBusy(true);
    try {
      const res = await api.post<{ lead: Lead }>(
        `/api/leads/${encodeURIComponent(selected.id)}/reopen`,
        { reason: reopenReason.trim(), ...decisionEnvelope(selected, "reopen") },
      );
      syncLeadInList(res.lead);
      setSelected(res.lead);
      setReopenReason("");
      showToast("success", t("al_lead_moved"), res.lead.company);
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!selected || !commentBody.trim()) return;
    await api.post(`/api/leads/${encodeURIComponent(selected.id)}/comments`, { body: commentBody.trim() });
    setCommentBody("");
    const res = await api.get<{ comments?: LeadComment[] }>(
      `/api/leads/${encodeURIComponent(selected.id)}/comments`,
    );
    setComments(Array.isArray(res.comments) ? res.comments : []);
  }

  async function handleAssignLead(e: FormEvent) {
    e.preventDefault();
    if (!assignPartnerId || !assignCompany.trim() || !assignClient.trim()) return;
    try {
      await api.post("/api/leads/assign", {
        partner_id: Number(assignPartnerId),
        company: assignCompany.trim(),
        client_name: assignClient.trim(),
        client_email: assignEmail.trim(),
        value: Number(assignValue) || 0,
      });
      setAssignOpen(false);
      setAssignCompany("");
      setAssignClient("");
      setAssignEmail("");
      setAssignValue("");
      showToast("success", t("int_saved"), "");
      await loadAll();
    } catch (err) {
      showToast("error", t("err_generic_title"), err instanceof Error ? err.message : "");
    }
  }

  const cols: Column<Lead>[] = [
    { key: "id", header: "ID", render: (r) => <code>{r.id}</code>, sortValue: (r) => r.id },
    { key: "company", header: t("form_lead_company"), render: (r) => r.company, sortValue: (r) => r.company },
    { key: "client", header: t("form_lead_client_name"), render: (r) => r.client_name },
    { key: "partner", header: t("tab_partner"), render: (r) => r.partner_name || "—" },
    { key: "value", header: t("form_lead_value"), render: (r) => formatCurrency(r.value), sortValue: (r) => r.value },
    { key: "status", header: t("status"), render: (r) => <StatusBadge tone="brand">{stageLabel(r.status)}</StatusBadge> },
    { key: "date", header: t("col_date"), render: (r) => formatDate(r.created_at), sortValue: (r) => r.created_at },
  ];

  const commissionTotal = selected ? selected.commission_total ?? selected.commission ?? 0 : 0;
  const currentStage = selected ? stages.find((s) => s.key === selected.status) : undefined;
  const needsAccept =
    selected &&
    !isObserver &&
    (selected.registration_status === "pending" ||
      selected.registration_status === "submitted" ||
      selected.registration_status === "info_provided" ||
      !selected.registration_status);

  return (
    <AppShell
      area="admin"
      heading={t("leady")}
      headerActions={
        <div style={{ display: "flex", gap: 8 }}>
          <a className="btn btn-secondary btn-sm" href="/api/export/leads" download>
            CSV
          </a>
          {!isObserver ? (
            <Button size="sm" onClick={() => setAssignOpen(true)}>
              + {t("nav_leads")}
            </Button>
          ) : null}
        </div>
      }
    >
      <Card>
        <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
          <TextInput
            id="leads-search"
            placeholder={t("search_placeholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 300 }}
          />
          <SelectInput value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} style={{ maxWidth: 220 }}>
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

      {/* Kept mounted with .show toggled cleanly so modal state assertions work deterministically */}
      <div
        id="lead-modal"
        className={`modal-overlay ${selected ? "show" : ""}`.trim()}
        hidden={!selected}
        role="dialog"
        aria-modal={Boolean(selected)}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelected(null);
        }}
      >
        <div className="modal modal-lg">
          <div className="modal-header">
            <h3 className="modal-title">{selected?.id || "—"}</h3>
            <button
              type="button"
              className="modal-close"
              data-close-modal="lead-modal"
              aria-label="Close"
              onClick={() => setSelected(null)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <div className="text-xs text-tertiary">{t("form_lead_company")}</div>
                <div id="modal-lead-company" className="text-sm text-primary font-medium">
                  {selected?.company || "—"}
                </div>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("form_lead_client_name")}</div>
                <div className="text-sm">{selected?.client_name || "—"}</div>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("form_lead_value")}</div>
                <div className="text-sm">{selected ? formatCurrency(selected.value) : "—"}</div>
              </div>
              <div>
                <div className="text-xs text-tertiary">{t("nav_commissions")}</div>
                <div id="modal-commission-total" className="text-sm font-medium">
                  {commissionTotal} PLN
                </div>
              </div>
            </div>

            {selected && needsAccept ? (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <Button id="lead-accept-btn" variant="success" size="sm" disabled={busy} onClick={() => void handleAccept()}>
                  {t("action_accept")}
                </Button>
                <TextInput
                  placeholder={t("al_reject_with_reason")}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  style={{ maxWidth: 240 }}
                />
                <Button variant="danger" size="sm" disabled={busy || !rejectReason.trim()} onClick={() => void handleReject()}>
                  {t("action_reject")}
                </Button>
              </div>
            ) : null}

            {selected && !isObserver ? (
              <div>
                <div className="text-xs text-tertiary" style={{ marginBottom: 6 }}>
                  {t("status")}: {stageLabel(selected.status)}
                </div>
                <div id="lead-advance-controls" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {stages
                    .filter((st) => st.key !== selected.status)
                    .map((st) => (
                      <Button
                        key={st.key}
                        size="sm"
                        variant={st.kind === "win" ? "success" : st.kind === "loss" ? "danger" : "secondary"}
                        data-advance-key={st.key}
                        disabled={busy}
                        onClick={() => void handleAdvance(st.key)}
                      >
                        {lang === "en" && st.name_en ? st.name_en : st.name}
                      </Button>
                    ))}
                </div>
              </div>
            ) : null}

            {selected && user?.role === "admin" && currentStage?.is_terminal ? (
              <div style={{ display: "flex", gap: 8 }}>
                <TextInput
                  placeholder="Reopen reason"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                />
                <Button variant="secondary" size="sm" disabled={busy || !reopenReason.trim()} onClick={() => void handleReopen()}>
                  {t("lead_reopen_open_btn")}
                </Button>
              </div>
            ) : null}

            {selected ? (
              <div>
                <h4 className="text-sm">{t("leads_comments")}</h4>
                {comments.map((c) => (
                  <div key={c.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                    <div className="text-xs text-tertiary">{c.author_name || ""} · {formatDate(c.created_at)}</div>
                    <div className="text-sm">{c.body}</div>
                  </div>
                ))}
                {!isObserver ? (
                  <form onSubmit={(e) => void handleAddComment(e)} style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <TextInput value={commentBody} onChange={(e) => setCommentBody(e.target.value)} placeholder={t("comments_placeholder_partner")} />
                    <Button type="submit" size="sm">
                      {t("agent_send")}
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <Modal id="assign-lead-modal" open={assignOpen} title={t("nav_leads")} onClose={() => setAssignOpen(false)}>
        <form onSubmit={(e) => void handleAssignLead(e)}>
          <FormField label={t("tab_partner")} htmlFor="assign-partner" required>
            <SelectInput id="assign-partner" value={assignPartnerId} onChange={(e) => setAssignPartnerId(e.target.value)}>
              <option value="">—</option>
              {partners.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name} ({p.company || p.email})
                </option>
              ))}
            </SelectInput>
          </FormField>
          <FormField label={t("form_lead_company")} htmlFor="assign-company" required>
            <TextInput id="assign-company" value={assignCompany} onChange={(e) => setAssignCompany(e.target.value)} />
          </FormField>
          <FormField label={t("form_lead_client_name")} htmlFor="assign-client" required>
            <TextInput id="assign-client" value={assignClient} onChange={(e) => setAssignClient(e.target.value)} />
          </FormField>
          <FormField label={t("form_lead_client_email")} htmlFor="assign-email">
            <TextInput id="assign-email" value={assignEmail} onChange={(e) => setAssignEmail(e.target.value)} />
          </FormField>
          <FormField label={t("form_lead_value")} htmlFor="assign-value">
            <TextInput id="assign-value" type="number" value={assignValue} onChange={(e) => setAssignValue(e.target.value)} />
          </FormField>
          <Button type="submit">{t("action_save")}</Button>
        </form>
      </Modal>
    </AppShell>
  );
}
