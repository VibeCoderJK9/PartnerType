import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../../api/tests/contracts/leads_screen.json";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { AskProvider } from "../components/Ask";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AdminLeadsPage } from "./admin/AdminLeadsPage";
import { PartnerLeadsPage } from "./partner/PartnerLeadsPage";
import { PartnerNewLeadPage } from "./partner/PartnerNewLeadPage";

// Responses and expected request bodies come from the file the backend suite
// checks against the real API.
const { writes } = contract;
const ID = contract.row.id;
const URL_OF = `/api/leads/${ID}`;
const STAGES = [
  { id: 1, key: "new", name: "Nowy", name_en: "New", color: "#112233", sort_order: 0, active: 1, is_terminal: 0, kind: "progress" },
  { id: 2, key: "offer", name: "Oferta", name_en: "Offer", color: "#445566", sort_order: 1, active: 1, is_terminal: 0, kind: "progress" },
  { id: 8, key: "won", name: "Wygrany", name_en: "Won", sort_order: 90, active: 1, is_terminal: 1, kind: "win" },
  { id: 9, key: "lost", name: "Przegrany", name_en: "Lost", sort_order: 91, active: 1, is_terminal: 1, kind: "lose" },
];
const PRODUCT = { id: 1, name: "ERP", name_en: "", active: 1, offered: 1 };
const PARTNER_ROW = { id: 2, name: "Gold Partner", company: "Gold", email: "g@test.pl" };
const ACCEPTED = { registration_status: "accepted", status: "new", stage_name: "Nowy", revision: 3 };

type Over = Record<string, unknown>;
type Sent = { method: string; url: string; path: string; body?: Record<string, unknown> };
type Answer = unknown | ((sent: Sent) => unknown);
class Refusal {
  constructor(readonly status: number, readonly code = "refused", readonly error = "Refused by the server") {}
}

function show(page: "admin" | "partner" | "new", {
  lead = {}, role = page === "admin" ? "admin" : "partner", url = "/", routes = {},
}: { lead?: Over; role?: string; url?: string; routes?: Record<string, Answer> } = {}) {
  const sent: Sent[] = [];
  const row = { ...contract.row, ...lead };
  const detail = { ...contract.detail, ...lead };
  const answers: Record<string, Answer> = {
    "GET /api/auth/me": { user: { id: role === "partner" ? 2 : 1, email: "a@test.pl", name: "Someone", role } },
    "GET /api/leads": { ...contract.list, leads: [row] },
    [`GET ${URL_OF}`]: { lead: detail },
    [`GET ${URL_OF}/comments`]: { comments: [contract.comment] },
    "GET /api/lead-stages": { stages: STAGES },
    "GET /api/partners": { partners: [PARTNER_ROW] },
    "GET /api/products": { products: [PRODUCT] },
    "GET /api/lead-fields": contract.lead_fields,
    "GET /api/partner-bonuses/2": { partner: { total_percent: 7 } },
    "POST /api/leads/precheck": { ...contract.precheck, duplicate: false },
    "POST /api/leads/bulk": contract.bulk,
    ...routes,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("?")[0] ?? url;
    const method = init?.method || "GET";
    const entry: Sent = { method, url, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    sent.push(entry);
    const known = answers[`${method} ${path}`];
    const answer = typeof known === "function" ? (known as (s: Sent) => unknown)(entry) : known;
    if (answer instanceof Refusal) {
      return new Response(JSON.stringify({ error: answer.error, code: answer.code }), { status: answer.status });
    }
    return new Response(JSON.stringify(answer ?? { lead: detail }), { status: 200 });
  });
  const api = createApiClient({ getLang: () => "en", fetchImpl: fetchImpl as unknown as typeof fetch });
  const Page = { admin: AdminLeadsPage, partner: PartnerLeadsPage, new: PartnerNewLeadPage }[page];
  render(
    <MemoryRouter initialEntries={[url]}>
      <I18nProvider initialLang="en">
        <ThemeProvider initialTheme="light">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>
              <Page />
            </AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  const written = () => sent.filter((s) => s.method !== "GET" && !s.path.endsWith("/precheck"));
  const lists = () => sent.filter((s) => s.method === "GET" && s.path === "/api/leads")
    .map((s) => Object.fromEntries(new URLSearchParams(s.url.split("?")[1])));
  return { user: userEvent.setup(), sent, written, lists };
}

const el = (id: string) => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} is missing`);
  return found;
};
const rowOf = async (text: string) => {
  const table = await waitFor(() => el("leads-tbody"));
  return (await within(table).findByText(text)).closest("tr") as HTMLElement;
};
const envelope = (action: string, revision = 0) => ({
  expected_revision: revision,
  operation_id: `${action}-${ID}-${revision}`,
});

beforeEach(() => window.localStorage.clear());

const headings = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent).filter(Boolean);
/** The decisions behind "More" on one row. */
async function more(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(await rowOf("Acme Cloud")).getByRole("button", { name: "More" }));
  await user.click(screen.getByRole("button", { name }));
}

async function openAdminLead(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(await rowOf("Acme Cloud")).getByText("Acme Cloud"));
  await waitFor(() => expect(el("lead-modal")).toHaveClass("show"));
  await screen.findByText(contract.comment.body);
}

describe("Admin leads list", () => {
  it("asks the server for one page, most urgent first", async () => {
    const { lists } = show("admin");
    await rowOf("Acme Cloud");
    expect(lists()).toEqual([contract.list_query]);
  });

  it("sends every filter under the name the server reads and clears them together", async () => {
    const { user, lists } = show("admin");
    await rowOf("Acme Cloud");
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const { filters } = contract;
    await user.selectOptions(el("filter-status"), filters.registration_status);
    await user.selectOptions(el("filter-partner"), filters.partner_id);
    fireEvent.change(el("filter-date-from"), { target: { value: filters.date_from } });
    fireEvent.change(el("filter-date-to"), { target: { value: filters.date_to } });
    fireEvent.change(el("filter-value"), { target: { value: filters.min_value } });
    await user.click(el("filter-overdue"));
    await user.type(el("leads-search"), filters.q);
    await waitFor(() => expect(lists().at(-1)).toEqual({ ...contract.list_query, ...filters }));
    await user.click(el("filter-clear-btn"));
    await waitFor(() => expect(lists().at(-1)).toEqual(contract.list_query));
  });

  it("turns pages and sorts on the server", async () => {
    const { user, lists } = show("admin", {
      routes: { "GET /api/leads": { ...contract.list, total: 60, leads: [contract.row] } },
    });
    await rowOf("Acme Cloud");
    expect(screen.getByText("1–25 of 60")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(lists().at(-1)).toMatchObject({ page: "2" }));
    await user.click(screen.getByRole("button", { name: "Value" }));
    await waitFor(() => expect(lists().at(-1)).toMatchObject({ sort: "value", dir: "asc", page: "1" }));
    await user.click(screen.getByRole("button", { name: /Value/ }));
    await waitFor(() => expect(lists().at(-1)).toMatchObject({ sort: "value", dir: "desc" }));
  });

  it("honours links from the dashboard and from notifications", async () => {
    const { lists } = show("admin", { url: `/admin/leads?registration_status=needs_info&overdue=1&lead=${ID}` });
    await waitFor(() => expect(lists()[0]).toMatchObject({ registration_status: "needs_info", overdue: "1" }));
    await waitFor(() => expect(el("modal-lead-company")).toHaveTextContent("Acme Cloud"));
  });

  it("tells an empty programme from filters that match nothing, and offers a retry after an error", async () => {
    let fail = true;
    const { user } = show("admin", {
      routes: { "GET /api/leads": () => (fail ? new Refusal(500) : { ...contract.list, total: 0, leads: [] }) },
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    fail = false;
    await user.click(retry);
    await screen.findByText("No new leads");
    await user.type(el("leads-search"), "zzz");
    await screen.findByText("Nothing matches these filters");
  });

  it("shows the commission under the value and one status with the stage", async () => {
    show("admin", { lead: { ...ACCEPTED, status: "offer", commission_override_pct: 5 } });
    const row = within(await rowOf("Acme Cloud"));
    expect(headings()).toEqual(["Client", "Partner", "Product", "Value", "Status", "Waiting", "Actions"]);
    expect(row.getByText(/commission forecast.*700.*adjustment 5%/)).toBeInTheDocument();
    expect(row.queryByText("Accepted")).toBeNull();
    expect(row.getByText("Offer")).toBeInTheDocument();
    expect(row.getByText("Stage 2 of 2")).toBeInTheDocument();
  });

  it("lets each person choose the columns and remembers the choice", async () => {
    const { user } = show("admin", { lead: { ...ACCEPTED, status: "offer" } });
    await rowOf("Acme Cloud");
    await user.click(screen.getByRole("button", { name: "Columns" }));
    for (const name of ["Partner", "Commission value", "Funnel position", "Industry"]) {
      await user.click(screen.getByRole("checkbox", { name }));
    }
    const chosen = ["Client", "Product", "Value", "Commission value", "Status", "Funnel position", "Waiting", "Industry", "Actions"];
    expect(headings()).toEqual(chosen);
    const row = within(await rowOf("Acme Cloud"));
    // A column of its own takes the detail out of the shared one.
    expect(row.getAllByText(/700/)).toHaveLength(1);
    expect(row.getByText("Accepted")).toBeInTheDocument();
    cleanup();
    show("admin");
    await rowOf("Acme Cloud");
    expect(headings()).toEqual(chosen);
    await user.click(screen.getByRole("button", { name: "Columns" }));
    await user.click(screen.getByRole("button", { name: "Restore defaults" }));
    expect(headings()).toHaveLength(7);
  });

  it("closes the column picker with Escape and returns to its button", async () => {
    const { user } = show("admin");
    await rowOf("Acme Cloud");
    const open = screen.getByRole("button", { name: "Columns" });
    await user.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("checkbox", { name: "Partner" })).toBeNull();
    expect(open).toHaveFocus();
    await user.click(open);
    await user.click(document.body);
    expect(screen.queryByRole("checkbox", { name: "Partner" })).toBeNull();
  });

  it("opens a lead from the client's name", async () => {
    const { user } = show("admin");
    await user.click(within(await rowOf("Acme Cloud")).getByRole("button", { name: "Acme Cloud" }));
    await waitFor(() => expect(el("lead-modal")).toHaveClass("show"));
    await waitFor(() => expect(el("lead-modal-title")).toHaveTextContent("Acme Cloud"));
  });

  it("accepts from the row", async () => {
    const { user, written } = show("admin");
    await user.click(within(await rowOf("Acme Cloud")).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(written()).toHaveLength(1));
    expect(written()[0]).toMatchObject({ path: `${URL_OF}/registration`, body: { ...writes.accept, ...envelope("accept") } });
  });

  it("rejects from the row only with a reason", async () => {
    const { user, written } = show("admin");
    await more(user, "Reject — with a reason");
    const confirm = await screen.findByRole("button", { name: "Confirm rejection" });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText("Reason for rejection"), writes.reject.message);
    await user.click(confirm);
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.reject, ...envelope("reject") }));
  });

  it("offers undo on a rejected lead and no decision on an accepted one", async () => {
    const { user, written } = show("admin", { lead: { registration_status: "rejected", revision: 4 } });
    const row = within(await rowOf("Acme Cloud"));
    expect(row.queryByRole("button", { name: "Accept" })).toBeNull();
    await more(user, "Undo rejection");
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.undo_reject, ...envelope("undo_reject", 4) }));
  });

  it("rejects several leads at once and reports each failure", async () => {
    const second = { ...contract.row, id: "LD-002", company: "Second", revision: 7 };
    const { user, written } = show("admin", {
      routes: { "GET /api/leads": { ...contract.list, total: 2, leads: [contract.row, second] } },
    });
    await rowOf("Second");
    await user.click(el("select-all-cb"));
    expect(screen.getByText("leads selected")).toBeInTheDocument();
    await user.click(el("bulk-reject-btn"));
    await user.click(el("bulk-reject-confirm-btn"));
    expect(written()).toHaveLength(0);
    await user.type(el("bulk-reject-reason"), writes.reject.message);
    await user.click(el("bulk-reject-confirm-btn"));
    await waitFor(() => expect(written()).toHaveLength(1));
    const body = written()[0]?.body as { action: string; items: Over[] };
    expect(body.action).toBe("reject");
    expect(body.items).toEqual([
      { id: ID, expected_revision: 0, operation_id: expect.any(String), message: writes.reject.message },
      { id: "LD-002", expected_revision: 7, operation_id: expect.any(String), message: writes.reject.message },
    ]);
    expect(new Set(body.items.map((item) => item.operation_id)).size).toBe(2);
    const reason = contract.bulk.error[0]?.reason as string;
    await waitFor(() => expect(el("bulk-result")).toHaveTextContent(reason));
    expect(el("bulk-result")).toHaveTextContent("Saved: 1. Not saved: 1. Skipped: 0.");
  });

  it("asks before a bulk acceptance brings rejected leads back", async () => {
    const turned = { ...contract.row, id: "LD-002", company: "Second", registration_status: "rejected" };
    const { user, written } = show("admin", {
      routes: { "GET /api/leads": { ...contract.list, total: 2, leads: [contract.row, turned] } },
    });
    await rowOf("Second");
    await user.click(el("select-all-cb"));
    await user.click(el("bulk-accept-btn"));
    expect(await screen.findByText(/Rejected leads among the selected: 1/)).toBeInTheDocument();
    await user.click(el("ask-no"));
    expect(written()).toHaveLength(0);
    await user.click(el("bulk-accept-btn"));
    await user.click(await waitFor(() => el("ask-yes")));
    await waitFor(() => expect(written()).toHaveLength(1));
    expect(written()[0]?.body).toMatchObject({ action: "accept" });
  });

  it("exports the leads the filters show", async () => {
    const { user } = show("admin");
    await rowOf("Acme Cloud");
    const link = () => screen.getByRole("link", { name: "Export CSV" }).getAttribute("href") ?? "";
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.selectOptions(el("filter-status"), "accepted");
    await waitFor(() => expect(link()).toContain("registration_status=accepted"));
    expect(link()).toMatch(/^\/api\/export\/leads\?/);
    expect(link()).not.toMatch(/page|sort/);
  });

  it("keeps the same operation ids when a bulk request is repeated after a lost answer", async () => {
    let fail = true;
    const { user, written } = show("admin", {
      routes: { "POST /api/leads/bulk": () => (fail ? new Refusal(503) : contract.bulk) },
    });
    await rowOf("Acme Cloud");
    await user.click(el("select-all-cb"));
    await user.click(el("bulk-accept-btn"));
    await waitFor(() => expect(el("bulk-accept-btn")).toBeEnabled());
    fail = false;
    await user.click(el("bulk-accept-btn"));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]?.body).toEqual(written()[0]?.body);
  });

  it("gives an observer the list without any way to change it", async () => {
    const { user } = show("admin", { role: "observer" });
    const row = within(await rowOf("Acme Cloud"));
    expect(row.getAllByRole("button")).toHaveLength(1);
    expect(document.getElementById("select-all-cb")).toBeNull();
    await openAdminLead(user);
    for (const id of ["lead-accept-btn", "save-commission-btn", "comment-input", "assign-lead-btn"]) {
      expect(document.getElementById(id)).toBeNull();
    }
  });
});

describe("Admin lead detail", () => {
  it("shows contact, deal and commission breakdown", async () => {
    const { user } = show("admin", { lead: { queue_position: 2, queue_share: 50 } });
    await openAdminLead(user);
    const modal = within(el("lead-modal"));
    for (const text of ["jan@client.test", "+48 600 111 222", "5260250274", "acme-cloud.test", "First call done", "ERP"]) {
      expect(modal.getByText(text)).toBeInTheDocument();
    }
    expect(modal.getByText("submission 2 — 50% share")).toBeInTheDocument();
    expect(el("modal-commission-tier")).toHaveTextContent("700");
    expect(el("modal-commission-total")).toHaveTextContent("700");
    expect(modal.getByText("Projected commission")).toBeInTheDocument();
    expect(modal.getByText("Budżet")).toBeInTheDocument();
  });

  it("asks for the missing details by name", async () => {
    const { user, written } = show("admin");
    await openAdminLead(user);
    await user.click(el("lead-more-info-btn"));
    await user.click(screen.getByRole("checkbox", { name: "NIP" }));
    await user.type(el("lead-more-info-note"), "Please check");
    await user.click(el("lead-more-info-confirm-btn"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.request_info, ...envelope("request_info") }));
  });

  it("moves only an accepted lead, forward or to a win", async () => {
    const { user, written } = show("admin", { lead: ACCEPTED });
    await openAdminLead(user);
    const keys = [...document.querySelectorAll<HTMLElement>("[data-advance-key]")].map((b) => b.dataset.advanceKey);
    expect(keys).toEqual(["offer", "won"]);
    await user.click(screen.getByRole("button", { name: "Move to: Offer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({
      method: "PATCH", path: URL_OF, body: { status: "offer", ...envelope("stage-offer", 3) },
    }));
  });

  it("asks for the final value before a win and sends both together", async () => {
    const { user, written } = show("admin", { lead: ACCEPTED });
    await openAdminLead(user);
    await user.click(screen.getByRole("button", { name: "Move to: Won" }));
    expect(written()).toHaveLength(0);
    expect(el("lead-win-value")).toHaveValue(contract.detail.value);
    await user.clear(el("lead-win-value"));
    expect(el("lead-win-confirm-btn")).toBeDisabled();
    await user.type(el("lead-win-value"), "12500");
    await user.click(el("lead-win-confirm-btn"));
    await waitFor(() => expect(written()[0]).toMatchObject({
      method: "PATCH", path: URL_OF, body: { status: "won", ...writes.deal_value, ...envelope("stage-won", 3) },
    }));
  });

  it("closes a deal with a recorded commission without asking for its value", async () => {
    const { user, written } = show("admin", { lead: { ...ACCEPTED, commission: 700 } });
    await openAdminLead(user);
    expect(document.getElementById("modal-value")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Move to: Won" }));
    await waitFor(() => expect(written()[0]?.body).toEqual({ status: "won", ...envelope("stage-won", 3) }));
  });

  it("corrects the value of an open deal", async () => {
    const { user, written } = show("admin", { lead: ACCEPTED });
    await openAdminLead(user);
    expect(el("save-value-btn")).toBeDisabled();
    await user.clear(el("modal-value"));
    await user.type(el("modal-value"), "12500");
    await user.click(el("save-value-btn"));
    await waitFor(() => expect(written()[0]).toMatchObject({
      method: "PATCH", path: URL_OF, body: { ...writes.deal_value, ...envelope("value-12500", 3) },
    }));
  });

  it("keeps the value of a closed or rejected deal as it is", async () => {
    const { user } = show("admin", { lead: { ...ACCEPTED, status: "won" } });
    await openAdminLead(user);
    expect(document.getElementById("modal-value")).toBeNull();
  });

  it("offers no stage move before the decision", async () => {
    const { user } = show("admin");
    await openAdminLead(user);
    expect(document.querySelector("[data-advance-key]")).toBeNull();
  });

  it("corrects the rate, clears it and corrects the amount", async () => {
    const { user, written } = show("admin");
    await openAdminLead(user);
    await user.type(el("modal-commission-pct"), "8.5");
    await user.click(el("save-commission-pct-btn"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.rate, ...envelope("rate-8.5") }));
    await user.clear(el("modal-commission-pct"));
    await user.click(el("save-commission-pct-btn"));
    await waitFor(() => expect(written()[1]?.body).toEqual({ ...writes.rate_clear, ...envelope("rate-clear") }));
    await user.type(el("modal-commission"), "750");
    await user.click(el("save-commission-btn"));
    await waitFor(() => expect(written()[2]?.body).toEqual({ ...writes.commission, ...envelope("commission-750") }));
  });

  it("locks corrections once the commission is paid", async () => {
    const { user } = show("admin", { lead: { ...ACCEPTED, commission: 700, commission_paid_at: "2026-12-01T10:00:00" } });
    await openAdminLead(user);
    expect(el("save-commission-btn")).toBeDisabled();
    expect(el("save-commission-pct-btn")).toBeDisabled();
    expect(screen.getByText(/The commission was paid out/)).toBeInTheDocument();
  });

  it("re-reads the lead after a conflict and never repeats the write", async () => {
    const { user, sent, written } = show("admin", {
      routes: { [`POST ${URL_OF}/registration`]: new Refusal(409, "stale_revision") },
    });
    await openAdminLead(user);
    await user.click(el("lead-accept-btn"));
    await screen.findByText("The submission changed");
    await waitFor(() => expect(sent.filter((s) => s.method === "GET" && s.path === URL_OF)).toHaveLength(2));
    expect(written()).toHaveLength(1);
  });

  it("reviews the settlement before reopening a closed lead", async () => {
    let lead: Over = { ...contract.detail, ...ACCEPTED, status: "won", won_at: "2026-12-01T10:00:00", settlement_status: "unknown" };
    const { user, written } = show("admin", {
      lead,
      routes: {
        [`GET ${URL_OF}`]: () => ({ lead }),
        [`POST ${URL_OF}/reopen-eligibility`]: () => ({ lead: (lead = { ...lead, settlement_status: "unpaid", revision: 4 }) }),
        [`POST ${URL_OF}/reopen`]: () => ({ lead: (lead = { ...lead, status: "new", won_at: null, revision: 5 }) }),
      },
    });
    await openAdminLead(user);
    expect(document.getElementById("lead-reopen-open-btn")).toBeNull();
    await user.click(el("lead-reopen-check-btn"));
    await user.click(screen.getByRole("radio", { name: "Confirmed unpaid" }));
    await user.type(el("lead-reopen-review-reason"), writes.settlement_review.reason);
    expect(el("lead-reopen-review-save-btn")).toBeDisabled();
    await user.click(el("lead-reopen-review-confirm"));
    await user.click(el("lead-reopen-review-save-btn"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.settlement_review, ...envelope("review", 3) }));
    await user.click(await waitFor(() => el("lead-reopen-open-btn")));
    await user.selectOptions(screen.getByLabelText("Destination stage"), "new");
    await user.type(screen.getByLabelText("Reason for reopening"), writes.reopen.reason);
    await user.click(screen.getByRole("button", { name: "Reopen lead" }));
    await waitFor(() => expect(written()[1]?.body).toEqual({ ...writes.reopen, ...envelope("reopen", 4) }));
  });

  it("keeps a lead with a paid commission closed", async () => {
    const lead = { ...ACCEPTED, status: "won", won_at: "2026-12-01T10:00:00", settlement_status: "paid" };
    const { user } = show("admin", { lead });
    await openAdminLead(user);
    expect(el("lead-reopen-section")).toHaveTextContent("already been settled or paid");
    expect(document.getElementById("lead-reopen-open-btn")).toBeNull();
  });

  it("adds an internal note and deletes a comment", async () => {
    const { user, written } = show("admin");
    await openAdminLead(user);
    expect(within(el("comments-thread")).getByText("Internal")).toBeInTheDocument();
    await user.type(el("comment-input"), writes.comment.body);
    await user.click(el("comment-internal"));
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ path: `${URL_OF}/comments`, body: writes.comment }));
    await user.click(within(el("comments-thread")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(written()[1]).toMatchObject({
      method: "DELETE", path: `/api/comments/${contract.comment.id}`,
    }));
  });
});

describe("Assigning a lead", () => {
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await rowOf("Acme Cloud");
    await user.click(el("assign-lead-btn"));
    await waitFor(() => expect(el("assign-submit-btn")).toBeEnabled());
    await user.selectOptions(el("assign-partner"), "2");
    await user.type(el("assign-client-name"), writes.assign.client_name);
    await user.type(el("assign-company"), writes.assign.company);
    await user.type(el("assign-email"), writes.assign.client_email);
    await user.type(el("assign-nip"), writes.assign.nip);
    await user.type(el("assign-website"), writes.assign.website);
    await user.selectOptions(el("assign-product"), "1");
    await user.type(el("assign-quantity"), "1");
    await user.type(el("assign-value"), "5000");
    await user.type(screen.getByLabelText("Budżet"), "tak");
  }
  const expected = {
    ...writes.assign, schema_revision: contract.lead_fields.version, operation_id: expect.any(String),
  };

  it("sends the whole form", async () => {
    const { user, written } = show("admin", { routes: { "POST /api/leads/assign": { lead: contract.detail } } });
    await fill(user);
    await user.click(el("assign-submit-btn"));
    await waitFor(() => expect(written()[0]).toMatchObject({ path: "/api/leads/assign" }));
    expect(written()[0]?.body).toEqual(expected);
    await waitFor(() => expect(document.getElementById("assign-company")).toBeNull());
  });

  it("keeps the draft and the operation id when the questions changed", async () => {
    const { user, written } = show("admin", { routes: { "POST /api/leads/assign": new Refusal(409, "stale_lead_fields") } });
    await fill(user);
    await user.click(el("assign-submit-btn"));
    await screen.findByText("The form changed");
    expect(el("assign-company")).toHaveValue(writes.assign.company);
    await waitFor(() => expect(el("assign-submit-btn")).toBeEnabled());
    await user.click(el("assign-submit-btn"));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]?.body?.operation_id).toBe(written()[0]?.body?.operation_id);
  });

  it("blocks another save when the result is unknown", async () => {
    const { user } = show("admin", { routes: { "POST /api/leads/assign": new Refusal(502) } });
    await fill(user);
    await user.click(el("assign-submit-btn"));
    await screen.findByText(/We do not know whether the lead was created/);
    expect(el("assign-submit-btn")).toBeDisabled();
    await user.click(el("assign-retry-btn"));
    await waitFor(() => expect(el("assign-submit-btn")).toBeEnabled());
    expect(el("assign-company")).toHaveValue(writes.assign.company);
  });

  it("asks for the starred fields and is offered to administrators only", async () => {
    const { user, written } = show("admin");
    await rowOf("Acme Cloud");
    await user.click(el("assign-lead-btn"));
    await waitFor(() => expect(el("assign-submit-btn")).toBeEnabled());
    await user.click(el("assign-submit-btn"));
    await screen.findByText("Fill in the required fields");
    expect(el("assign-partner")).toHaveAttribute("aria-invalid", "true");
    expect(written()).toHaveLength(0);
  });

  it("is hidden from a manager", async () => {
    show("admin", { role: "manager" });
    await rowOf("Acme Cloud");
    expect(document.getElementById("assign-lead-btn")).toBeNull();
  });
});

describe("Partner sales board", () => {
  const card = async () => (await screen.findByRole("button", { name: "Acme Cloud" })).closest(".kanban-card") as HTMLElement;
  const column = (key: string) => document.querySelector(`.kanban-column-body[data-stage-key="${key}"]`) as HTMLElement;

  it("puts an accepted lead in its stage column", async () => {
    show("partner", { lead: ACCEPTED });
    const moved = await card();
    expect(column("new")).toContainElement(moved);
    expect(within(column("offer")).getByText("No leads in this stage")).toBeInTheDocument();
  });

  it("moves a card with the select, with the version it was read at", async () => {
    const { user, written } = show("partner", { lead: ACCEPTED });
    const box = within(await card());
    expect(box.queryByRole("button", { name: "Change stage" })).toBeNull();
    await user.selectOptions(box.getByRole("combobox"), "offer");
    await user.click(box.getByRole("button", { name: "Change stage" }));
    await waitFor(() => expect(written()[0]).toMatchObject({
      method: "PATCH", path: `${URL_OF}/stage`,
      body: { target_stage: "offer", confirmed_terminal: false, ...envelope("stage-offer", 3) },
    }));
  });

  it("moves a card by its handle", async () => {
    const { written } = show("partner", { lead: ACCEPTED });
    const moved = await card();
    const dataTransfer = { setData: vi.fn(), getData: () => ID, effectAllowed: "", dropEffect: "" };
    fireEvent.mouseDown(within(moved).getByRole("button", { name: "Move (drag)" }));
    fireEvent.dragStart(moved, { dataTransfer });
    fireEvent.dragOver(column("offer"), { dataTransfer });
    fireEvent.drop(column("offer"), { dataTransfer });
    await waitFor(() => expect(written()[0]?.body).toMatchObject({ target_stage: "offer" }));
  });

  it("asks before closing a lead and sends the confirmation", async () => {
    const { user, written } = show("partner", { lead: ACCEPTED });
    const box = within(await card());
    await user.selectOptions(box.getByRole("combobox"), "won");
    await user.click(box.getByRole("button", { name: "Change stage" }));
    await user.click(await screen.findByRole("button", { name: "Keep current stage" }));
    expect(written()).toHaveLength(0);
    expect(box.getByRole("combobox")).toHaveValue("new");
    await user.selectOptions(box.getByRole("combobox"), "won");
    await user.click(box.getByRole("button", { name: "Change stage" }));
    await user.click(await screen.findByRole("button", { name: "Mark as won" }));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.stage, ...envelope("stage-won", 3) }));
  });

  it("re-reads the board after a conflict", async () => {
    const { user, lists, written } = show("partner", {
      lead: ACCEPTED, routes: { [`PATCH ${URL_OF}/stage`]: new Refusal(409, "stale_revision") },
    });
    const box = within(await card());
    await user.selectOptions(box.getByRole("combobox"), "offer");
    await user.click(box.getByRole("button", { name: "Change stage" }));
    await screen.findByText("The lead changed in the meantime.");
    await waitFor(() => expect(lists()).toHaveLength(2));
    expect(written()).toHaveLength(1);
  });

  it("sends settled leads to earnings and shows leads on a removed stage", async () => {
    show("partner", {
      routes: {
        "GET /api/leads": { leads: [
          { ...contract.row, ...ACCEPTED, id: "LD-5", company: "Paid Co", status: "won", commission: 5, commission_paid_at: "2026-12-01T10:00:00" },
          { ...contract.row, ...ACCEPTED, id: "LD-6", company: "Lost Stage", status: "gone" },
        ] },
      },
    });
    expect(await screen.findByText("Settled leads (1) moved to the Earnings section.")).toBeInTheDocument();
    expect(screen.queryByText("Paid Co")).toBeNull();
    expect(screen.getByText("Lost Stage").closest(".kanban-unknown")).not.toBeNull();
  });
});

describe("Partner registration table", () => {
  it("answers a request for information", async () => {
    const { user, written } = show("partner", { lead: { registration_status: "needs_info", revision: 2 } });
    await user.click(await screen.findByRole("button", { name: "Registration" }));
    const row = within(await rowOf("Acme Cloud"));
    expect(row.getByText("Supply the missing details")).toBeInTheDocument();
    await user.click(row.getByRole("button", { name: "Answer" }));
    await user.type(screen.getByLabelText(/^Your answer/), writes.information.message);
    await user.click(screen.getByRole("button", { name: "Send the answer" }));
    await waitFor(() => expect(written()[0]).toMatchObject({
      path: `${URL_OF}/information`, body: { ...writes.information, ...envelope("answer", 2) },
    }));
  });

  it("keeps the answer when sending fails", async () => {
    const { user } = show("partner", {
      lead: { registration_status: "needs_info" }, routes: { [`POST ${URL_OF}/information`]: new Refusal(500) },
    });
    await user.click(await screen.findByRole("button", { name: "Registration" }));
    await user.click(within(await rowOf("Acme Cloud")).getByRole("button", { name: "Answer" }));
    await user.type(screen.getByLabelText(/^Your answer/), "My answer");
    await user.click(screen.getByRole("button", { name: "Send the answer" }));
    await screen.findByText("Could not send the answer. Please try again.");
    expect(screen.getByLabelText(/^Your answer/)).toHaveValue("My answer");
  });

  it("filters by status and says when everything is already decided", async () => {
    const { user } = show("partner", { lead: ACCEPTED });
    await user.click(await screen.findByRole("button", { name: "Registration" }));
    expect(await screen.findByText("No submissions to review")).toBeVisible();
  });
});

describe("Partner lead detail", () => {
  async function open(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Registration" }));
    await user.click(within(await rowOf("Acme Cloud")).getByRole("button", { name: "Lead details" }));
    await screen.findByText(contract.comment.body);
  }

  it("saves contact details and an emptied extra field", async () => {
    const { user, written } = show("partner");
    await open(user);
    const notes = screen.getByLabelText("Notes");
    await user.clear(notes);
    await user.type(notes, writes.details.notes);
    await user.clear(screen.getByLabelText("Budżet"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(written()[0]).toMatchObject({ method: "PATCH", path: `${URL_OF}/details` }));
    expect(written()[0]?.body).toEqual({
      ...writes.details, schema_revision: contract.detail.schema_revision,
      expected_revision: 0, operation_id: expect.any(String),
    });
  });

  it("shows the server's data after a conflict, keeps the draft readable and asks before dropping it", async () => {
    const { user } = show("partner", { routes: { [`PATCH ${URL_OF}/details`]: new Refusal(409, "stale_revision") } });
    await open(user);
    const phone = screen.getByLabelText("Phone");
    await user.clear(phone);
    await user.type(phone, "123");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText(/Data or permissions changed/);
    expect(screen.getByLabelText("Phone")).toHaveValue(contract.detail.client_phone);
    expect(screen.getByText("Phone: 123")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close lead details" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByLabelText("Phone")).toBeNull();
  });

  it("does not ask for a field the producer hid, unless it was filled in before", async () => {
    const { user, written } = show("partner", {
      lead: { client_phone: "", field_places: { client_phone: "hidden", notes: "hidden" } } as Over,
    });
    await open(user);
    expect(screen.queryByLabelText("Phone")).toBeNull();
    expect(screen.getByLabelText("Notes")).toHaveValue(contract.detail.notes);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(written()[0]?.body).not.toHaveProperty("client_phone"));
  });

  it("is read-only when the server says so, and promises a rejected lead nothing", async () => {
    const { user } = show("partner", { lead: { registration_status: "rejected", permissions: { edit_details: false } } });
    await open(user);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(within(document.querySelector(".partner-detail") as HTMLElement).getByText("No commission")).toBeInTheDocument();
  });
});

describe("New lead", () => {
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    const values = writes.create;
    await user.type(el("lead-client-name"), values.client_name);
    await user.type(el("lead-company"), values.company);
    await user.type(el("lead-email"), values.client_email);
    await user.type(el("lead-phone"), values.client_phone);
    await user.selectOptions(el("lead-sector"), values.sector);
    await user.type(el("lead-nip"), values.nip);
    await user.type(el("lead-website"), values.website);
    await user.selectOptions(el("lead-product"), "1");
    await user.clear(el("lead-quantity"));
    await user.type(el("lead-quantity"), "2");
    await user.type(el("lead-value"), "10000");
    await user.type(el("lead-notes"), values.notes);
    await user.type(await screen.findByLabelText("Budżet"), "tak");
  }

  const standard = { client_phone: "details", website: "details", quantity: "details", sector: "details", notes: "details" };
  const asked = (form: string, inside = "") =>
    Array.from(document.querySelectorAll(`#${form} ${inside} :is(input, select, textarea)`)).map((one) => one.id.replace(/^(lead|assign)-/, ""));

  it("starts with six fields and keeps the rest under the details", async () => {
    const { user, written } = show("new");
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    await screen.findByLabelText("Budżet");
    const details = asked("new-lead-form", "#lead-details");
    expect(asked("new-lead-form").filter((id) => !details.includes(id))).toEqual(["company", "nip", "client-name", "email", "product", "value"]);
    expect(details).toEqual(["phone", "website", "quantity", "sector", "field-1", "notes"]);
    expect(el("lead-details")).not.toHaveAttribute("open");
    await user.type(el("lead-company"), "Acme");
    await user.type(el("lead-nip"), "5260250274");
    await user.type(el("lead-client-name"), "Jan");
    await user.type(el("lead-email"), "jan@acme.test");
    await user.selectOptions(el("lead-product"), "1");
    await user.type(el("lead-value"), "1000");
    expect(el("commission-preview")).toHaveTextContent("70");
    await user.click(el("submit-lead-btn"));
    await waitFor(() => expect(written()[0]?.body).toEqual({
      company: "Acme", nip: "5260250274", client_name: "Jan", client_email: "jan@acme.test", product_id: 1, value: 1000,
      client_phone: "", website: "", sector: "", notes: "", lead_field_values: {},
      lead_fields_version: contract.lead_fields.version,
    }));
  });

  it("asks for what the producer requires and leaves out what is hidden", async () => {
    const [base] = contract.lead_fields.fields;
    const { user, written } = show("new", {
      routes: { "GET /api/lead-fields": {
        version: "2-0-x",
        standard: { ...standard, website: "required", sector: "start", client_phone: "hidden", quantity: "hidden", notes: "hidden" },
        fields: [{ ...base, required: true }],
      } },
    });
    await screen.findByLabelText(/Budżet/);
    expect(asked("new-lead-form")).toEqual(["company", "nip", "client-name", "email", "product", "value", "website", "sector", "field-1"]);
    // Nothing is left for the details.
    expect(document.getElementById("lead-details")).toBeNull();
    await user.click(el("submit-lead-btn"));
    await screen.findByText("Fill in the required fields");
    expect(el("lead-website")).toHaveAttribute("aria-invalid", "true");
    expect(el("lead-sector")).not.toHaveAttribute("aria-invalid");
    expect(written()).toHaveLength(0);
  });

  it("recognises a client by the tax number alone", async () => {
    const { user, sent } = show("new", { routes: { "POST /api/leads/precheck": contract.precheck } });
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    await user.type(el("lead-nip"), writes.precheck.nip);
    await user.tab();
    await screen.findByText("submission 2 — 50% commission");
    expect(sent.find((s) => s.path === "/api/leads/precheck")?.body).toEqual({ nip: writes.precheck.nip, website: "" });
  });

  it.each(["526-025-02-74", "PL 526 025 02 74"])("recognises a client by the tax number written as %s", async (typed) => {
    const { user, sent } = show("new", { routes: { "POST /api/leads/precheck": contract.precheck } });
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    await user.type(el("lead-nip"), typed);
    await user.tab();
    await screen.findByText("submission 2 — 50% commission");
    expect(sent.find((s) => s.path === "/api/leads/precheck")?.body).toEqual({ nip: "5260250274", website: "" });
  });

  it("recognises a client by the website and forgets the answer with it", async () => {
    const { user, sent } = show("new", { routes: { "POST /api/leads/precheck": contract.precheck } });
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    await user.type(el("lead-website"), writes.precheck.website);
    await user.tab();
    await screen.findByText("submission 2 — 50% commission");
    expect(sent.find((s) => s.path === "/api/leads/precheck")?.body).toEqual({ nip: "", website: writes.precheck.website });
    await user.clear(el("lead-website"));
    await user.tab();
    await waitFor(() => expect(screen.queryByText("submission 2 — 50% commission")).toBeNull());
  });

  it("promises no place and no commission where the client is closed to others", async () => {
    const { user } = show("new", { routes: { "POST /api/leads/precheck": { ...contract.precheck, policy: "reject" } } });
    await fill(user);
    await screen.findByText("The vendor is currently not accepting duplicate client submissions.");
    expect(screen.queryByText(/submission 2/)).toBeNull();
    expect(document.getElementById("commission-preview")).toBeNull();
    expect(el("submit-lead-btn")).toBeDisabled();
  });

  it("sends the body the server accepts and checks for duplicates first", async () => {
    const { user, sent, written } = show("new");
    await fill(user);
    const check = () => sent.filter((s) => s.path === "/api/leads/precheck").at(-1);
    await waitFor(() => expect(check()?.body).toEqual(writes.precheck));
    await user.click(el("submit-lead-btn"));
    await waitFor(() => expect(written()[0]?.body).toEqual({
      ...writes.create, lead_fields_version: contract.lead_fields.version,
    }));
  });

  it("previews the commission with the partner's rate and queue share", async () => {
    const { user } = show("new", { routes: { "POST /api/leads/precheck": contract.precheck } });
    await fill(user);
    await waitFor(() => expect(el("commission-preview")).toHaveTextContent("350"));
    expect(screen.getByText("submission 2 — 50% commission")).toBeInTheDocument();
  });

  it("stops a second submission of the partner's own client", async () => {
    const { user } = show("new", { routes: { "POST /api/leads/precheck": contract.precheck_own } });
    await fill(user);
    await screen.findByText(/You have already submitted this client \(LD-001\)/);
    expect(el("submit-lead-btn")).toBeDisabled();
  });

  it("asks for the starred fields before sending", async () => {
    const { user, written } = show("new");
    await waitFor(() => expect(el("lead-product")).toBeEnabled());
    await user.click(el("submit-lead-btn"));
    await screen.findByText("Fill in the required fields");
    expect(el("lead-nip")).toHaveAttribute("aria-invalid", "true");
    expect(written()).toHaveLength(0);
  });

  it("reads a yes/no and a number field as such", async () => {
    const [base] = contract.lead_fields.fields;
    const { user, written } = show("new", {
      routes: { "GET /api/lead-fields": { version: "2-0", fields: [
        base,
        { ...base, id: 2, label: "Zgoda", field_type: "checkbox" },
        { ...base, id: 3, label: "Osoby", field_type: "number" },
      ] } },
    });
    await fill(user);
    await user.type(screen.getByLabelText("Osoby"), "0");
    await user.click(el("submit-lead-btn"));
    await waitFor(() => expect(written()[0]?.body?.lead_field_values).toEqual({ "1": "tak", "2": false, "3": 0 }));
    await act(async () => {});
  });
});
