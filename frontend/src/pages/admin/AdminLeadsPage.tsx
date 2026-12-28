import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import type { Lead, LeadDetail, LeadStage, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { ExportLink } from "../../components/ExportLink";
import { Button, Card, EmptyState } from "../../components/FormControls";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useI18n } from "../../i18n";
import { messageOf, orderStages, REGISTRATION_STATUSES } from "../../leads/model";
import { AdminLeadDetail } from "./leads/AdminLeadDetail";
import { AssignLead } from "./leads/AssignLead";
import { BulkBar } from "./leads/BulkBar";
import { ColumnPicker } from "./leads/ColumnPicker";
import { useLeadColumns } from "./leads/columns";
import { RejectForm, RequestInfoForm } from "./leads/DecisionForms";
import { LeadFilters, NO_FILTERS, type Filters } from "./leads/LeadFilters";
import { LeadsTable, type Sort } from "./leads/LeadsTable";
import { useLeadWrite, type Decision } from "./leads/useLeadWrite";

const PER_PAGE = 25;
const TYPING_PAUSE = 300;

interface LeadPage {
  leads: Lead[];
  total: number;
}

function filtersFrom(params: URLSearchParams): Filters {
  const status = params.get("registration_status") ?? params.get("status") ?? "";
  return {
    ...NO_FILTERS,
    registration_status: REGISTRATION_STATUSES.some((known) => known === status) ? status : "",
    overdue: params.get("overdue") === "1" ? "1" : "",
  };
}

export function AdminLeadsPage() {
  const { user, api } = useAuth();
  const { t, pluralize } = useI18n();
  const { showToast } = useToast();
  const [params] = useSearchParams();
  const { key: visit } = useLocation();

  const [filters, setFilters] = useState(() => filtersFrom(params));
  const columns = useLeadColumns(user?.id);
  const [sort, setSort] = useState<Sort>({ sort: "attention", dir: "asc" });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LeadPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [stages, setStages] = useState<LeadStage[]>([]);
  const [partners, setPartners] = useState<User[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [opened, setOpened] = useState<LeadDetail | null>(null);
  const [asking, setAsking] = useState<{ lead: Lead; action: "reject" | "request_info" } | null>(null);
  const [assigning, setAssigning] = useState(false);
  const latestList = useRef(0);
  const latestLead = useRef(0);
  const pause = useRef(0);

  const staff = user?.role === "admin" || user?.role === "manager";
  const linkedLead = params.get("lead") ?? params.get("lead_id");

  const given = useMemo(() => new URLSearchParams(
    Object.entries(filters).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value),
  ).toString(), [filters]);
  const query = useMemo(() => {
    return new URLSearchParams([...new URLSearchParams(given), ["sort", sort.sort], ["dir", sort.dir], ["page", String(page)], ["per_page", String(PER_PAGE)]]).toString();
  }, [given, sort, page]);

  // Answers can arrive out of order; only the newest question counts.
  const load = useCallback(async () => {
    const turn = ++latestList.current;
    try {
      const next = await api.get<Partial<LeadPage>>(`/api/leads?${query}`);
      if (turn !== latestList.current) return true;
      const leads = next.leads ?? [];
      const total = next.total ?? leads.length;
      const lastPage = Math.max(1, Math.ceil(total / PER_PAGE));
      setFailed(false);
      if (page > lastPage) setPage(lastPage);
      else setData({ leads, total });
      return true;
    } catch {
      if (turn === latestList.current) setFailed(true);
      return false;
    }
  }, [api, query, page]);

  useEffect(() => {
    setSelected([]);
    const timer = window.setTimeout(() => void load(), pause.current);
    pause.current = 0;
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    api.get<{ stages?: LeadStage[] }>("/api/lead-stages").then((res) => setStages(orderStages(res.stages))).catch(() => undefined);
    if (!staff) return;
    api.get<{ partners?: User[] }>("/api/partners").then((res) => setPartners(res.partners ?? [])).catch(() => undefined);
  }, [api, staff]);

  const openLead = useCallback(async (id: string) => {
    const turn = ++latestLead.current;
    try {
      const res = await api.get<{ lead: LeadDetail }>(`/api/leads/${encodeURIComponent(id)}`);
      if (turn === latestLead.current) setOpened(res.lead);
    } catch (err) {
      if (turn === latestLead.current) showToast("error", t("err_generic_title"), messageOf(err));
    }
  }, [api, showToast, t]);

  useEffect(() => {
    if (linkedLead) void openLead(linkedLead);
  }, [linkedLead, openLead, visit]);

  const closeLead = useCallback(() => {
    latestLead.current += 1;
    setOpened(null);
  }, []);

  const replace = useCallback((saved: LeadDetail) => {
    setData((prev) => prev && {
      ...prev, leads: prev.leads.map((lead) => (lead.id === saved.id ? { ...lead, ...saved } : lead)),
    });
    setOpened((prev) => (prev?.id === saved.id ? { ...prev, ...saved } : prev));
  }, []);
  const { busy, decide } = useLeadWrite(replace);

  function changeFilters(patch: Partial<Filters>) {
    pause.current = Object.keys(patch).length === 1 && ("q" in patch || "min_value" in patch) ? TYPING_PAUSE : 0;
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  }

  function changeSort(key: string) {
    setSort((prev) => ({ sort: key, dir: prev.sort === key && prev.dir === "asc" ? "desc" : "asc" }));
    setPage(1);
  }

  function decideFromRow(lead: Lead, action: Decision) {
    if (action === "reject" || action === "request_info") setAsking({ lead, action });
    else void decide(lead, action);
  }

  async function sendFromRow(message: string) {
    if (asking && (await decide(asking.lead, asking.action, message))) setAsking(null);
  }

  const filtered = Object.values(filters).some((value) => value.trim());
  const total = data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE));
  const AskForm = asking?.action === "reject" ? RejectForm : RequestInfoForm;

  let body;
  if (failed) {
    body = (
      <EmptyState title={t("nie_udalo_sie_zaladowac_danych_sprobuj_ponownie")}
        action={<Button variant="secondary" size="sm" onClick={() => void load()}>{t("sprobuj_ponownie")}</Button>} />
    );
  } else if (!data) {
    body = <div className="comments-loading"><span className="spinner" aria-label={t("ladowanie_leadow")} /></div>;
  } else if (!data.leads.length) {
    body = filtered ? (
      <EmptyState title={t("leads_empty_filtered_title")} description={t("leads_empty_filtered_body")} />
    ) : (
      <EmptyState title={t("brak_nowych_leadow")} description={t("wszystkie_zgloszenia_zostaly_obsluzone_nowe_lead")} />
    );
  } else {
    body = (
      <>
        <LeadsTable leads={data.leads} stages={stages} columns={columns.chosen} sort={sort} selected={selected} staff={staff} busy={busy}
          onSort={changeSort} onSelect={setSelected} onOpen={(id) => void openLead(id)} onDecide={decideFromRow} />
        <div className="table-pagination">
          <span className="pagination-info">
            {t("leads_pagination", { start: (page - 1) * PER_PAGE + 1, end: Math.min(page * PER_PAGE, total), total })}
          </span>
          {lastPage > 1 ? (
            <div className="pagination-btns">
              <Button variant="secondary" size="sm" aria-label={t("leads_page_previous")} disabled={page <= 1} onClick={() => setPage(page - 1)}>←</Button>
              <span className="text-sm">{page} / {lastPage}</span>
              <Button variant="secondary" size="sm" aria-label={t("leads_page_next")} disabled={page >= lastPage} onClick={() => setPage(page + 1)}>→</Button>
            </div>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <AppShell area="admin" heading={t("leady")} headerActions={(
      <div className="action-row">
        <ExportLink of="leads" filters={given}>{t("export_csv")}</ExportLink>
        {user?.role === "admin" ? (
          <Button id="assign-lead-btn" size="sm" onClick={() => setAssigning(true)}>{t("assign_lead_btn")}</Button>
        ) : null}
      </div>
    )}>
      <Card>
        <LeadFilters filters={filters} partners={staff ? partners : null} onChange={changeFilters}>
          <ColumnPicker {...columns} />
          {data && !failed ? <span id="leads-count" className="filter-count text-tertiary">{pluralize(total, "unit_lead")}</span> : null}
        </LeadFilters>
        {body}
        {staff ? (
          <BulkBar leads={(data?.leads ?? []).filter((lead) => selected.includes(lead.id))} onClear={() => setSelected([])} onDone={load} />
        ) : null}
      </Card>

      <AdminLeadDetail lead={opened} stages={stages} onLead={replace} onClose={closeLead} />
      <Modal id="lead-decision-modal" size="sm" open={Boolean(asking)} title={asking?.lead.company ?? ""} onClose={() => setAsking(null)}>
        {asking ? <AskForm busy={busy} onSend={(message) => void sendFromRow(message)} /> : null}
      </Modal>
      {user?.role === "admin" ? (
        <AssignLead open={assigning} stages={stages} onClose={() => setAssigning(false)} onAssigned={() => void load()} />
      ) : null}
    </AppShell>
  );
}
