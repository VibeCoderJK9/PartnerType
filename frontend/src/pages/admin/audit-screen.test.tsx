import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../../../api/tests/contracts/operations_screens.json";
import { el, Refusal, show } from "../../test/harness";
import { AdminAuditPage } from "./AdminAuditPage";
import { actionLook } from "./audit/actions";

const first = "/api/audit?limit=50&offset=0";
const entry = { ...contract.audit.logs[0]!, created_at: "2026-12-23T10:05:00", ip: "10.0.0.1" };
const page = (logs: object[], total = logs.length) => ({ ...contract.audit, total, logs });
const open = (routes: Record<string, unknown>, more = {}) => show(<AdminAuditPage />, { routes, ...more });
const cells = () => [...el("audit-tbody").querySelectorAll("tr")].map((row) => [...row.children].map((c) => c.textContent));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Change history", () => {
  it("lists who did what, when, on which record and from where", async () => {
    open({ [`GET ${first}`]: page([entry]) });
    await screen.findByText("Lead accepted");
    const [when, who, change, object, id, detail, ip] = cells()[0]!;
    expect(when).toMatch(/23.*2026/);
    expect(who).toContain("Test Admin");
    expect(who).toContain("Administrator");
    expect([change, object, id, detail, ip]).toEqual([
      "Lead accepted", "Lead", "LD-001", entry.detail, "10.0.0.1",
    ]);
    expect(el("audit-total")).toHaveTextContent("1 entry");
  });

  it("builds a stored sentence in the reader's language", async () => {
    open({
      [`GET ${first}`]: page([{
        ...entry, action: "lead.needs_info", detail: "Jan → Prośba",
        detail_key: "audit_detail_registration",
        detail_params: { client: "Jan", status_key: "reg_status_needs_info" },
      }]),
    });
    expect(await screen.findByText("Jan → More information requested")).toBeInTheDocument();
  });

  it("names the kind of record in the reader's language and shows an unknown one as it is", async () => {
    open({ [`GET ${first}`]: page(["lead_stage", "bonus_def", "new_kind"].map((entity, id) => ({ ...entry, id, entity }))) }, { lang: "pl" });
    await waitFor(() => expect(cells().map((row) => row[3])).toEqual(["Etap leada", "Bonus", "new_kind"]));
  });

  it("names the moves of a lead through the funnel and the plugins", () => {
    expect(["lead.stage_move", "lead.won", "lead.lost", "block.update", "block.run"].map((action) => actionLook(action).label))
      .toEqual(["wh_event_lead_stage_changed", "wh_event_lead_won", "wh_event_lead_lost", "audit_action_block_update", "audit_action_block_run"]);
  });

  it("names an action it does not know the way the server does", async () => {
    open({ [`GET ${first}`]: page([{ ...entry, action: "custom.action" }, { ...entry, id: 9, action: "new.thing" }]) });
    expect(await screen.findByText("Named by the server")).toBeInTheDocument();
    expect(screen.getByText("new.thing")).toBeInTheDocument();
  });

  it("filters by action, person and dates, and clears the filters", async () => {
    const { user, asked } = open({ "GET /api/audit*": page([entry]) });
    await screen.findByText("Lead accepted", { selector: "span" });
    await user.selectOptions(el("audit-action-filter"), "lead.commission");
    await user.type(el("audit-user-filter"), "Ada");
    await user.type(el("audit-date-from"), "2026-12-01");
    await user.type(el("audit-date-to"), "2026-12-31");
    await user.click(el("audit-apply-btn"));
    await waitFor(() => expect(asked("/api/audit").at(-1)).toBe(
      `${first}&action=lead.commission&user=Ada&from=2026-12-01&to=2026-12-31`));
    await user.selectOptions(el("audit-action-filter"), "@sessions");
    await user.click(el("audit-apply-btn"));
    await waitFor(() => expect(asked("/api/audit").at(-1)).toContain("scope=sessions"));
    await user.click(el("audit-clear-btn"));
    await waitFor(() => expect(asked("/api/audit").at(-1)).toBe(first));
    expect(el("audit-user-filter")).toHaveValue("");
  });

  it("turns pages of fifty", async () => {
    const { user, asked } = open({ [`GET ${first}`]: page([entry], 51), "GET /api/audit?limit=50&offset=50": page([entry], 51) });
    await waitFor(() => expect(el("audit-pager-info")).toHaveTextContent("Page 1 of 2"));
    expect(el("audit-prev-btn")).toBeDisabled();
    await user.click(el("audit-next-btn"));
    await waitFor(() => expect(el("audit-pager-info")).toHaveTextContent("Page 2 of 2"));
    expect(asked("/api/audit").at(-1)).toContain("offset=50");
    expect(el("audit-next-btn")).toBeDisabled();
  });

  it("says so when the history is empty or cannot be read", async () => {
    const view = open({ [`GET ${first}`]: page([]) });
    expect(await screen.findByText("No entries in the history")).toBeInTheDocument();
    view.unmount();
    const { user, answers } = open({ [`GET ${first}`]: new Refusal(500) });
    expect(await screen.findByText("Could not load the data. Try again.")).toBeInTheDocument();
    answers[`GET ${first}`] = page([entry]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Lead accepted")).toBeInTheDocument();
  });
});

describe("Personal data requests", () => {
  const { person, erase } = contract.writes;
  const routes = {
    [`GET ${first}`]: page([entry]),
    "POST /api/data-requests/export": contract.person_export,
    "POST /api/data-requests/erasure-preview": contract.erasure_preview,
    "POST /api/data-requests/erase": contract.erased,
  };

  it("downloads everything held about one address", async () => {
    const saved: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((file) => { saved.push(file as Blob); return "blob:x"; });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const { user, written } = open(routes);
    await user.type(await screen.findByLabelText("E-mail address"), person.email);
    await user.click(screen.getByRole("button", { name: "Download data" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(JSON.parse(await saved[0]!.text())).toEqual(contract.person_export);
    expect(written()).toEqual([{ method: "POST", url: "/api/data-requests/export", body: person }]);
  });

  it("erases only after showing what goes, what stays, and a confirmation", async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    const { user, written } = open(routes);
    await user.type(await screen.findByLabelText("E-mail address"), person.email);
    expect(screen.queryByRole("button", { name: "Erase data" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Check what will be erased" }));
    const box = await waitFor(() => el("data-request-preview"));
    expect(within(box).getByText("Leads to delete: 1")).toBeInTheDocument();
    expect(within(box).getByText(contract.erasure_preview.keeps)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Erase data" }));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining(person.email));
    expect(written().map((w) => w.url)).not.toContain("/api/data-requests/erase");
    ask.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Erase data" }));
    await waitFor(() => expect(written().at(-1)).toEqual({ method: "POST", url: "/api/data-requests/erase", body: erase }));
    await waitFor(() => expect(document.getElementById("data-request-preview")).toBeNull());
  });

  it("forgets the preview when the address changes", async () => {
    const { user } = open(routes);
    await user.type(await screen.findByLabelText("E-mail address"), person.email);
    await user.click(screen.getByRole("button", { name: "Check what will be erased" }));
    await waitFor(() => expect(el("data-request-preview")).not.toBeNull());
    await user.type(screen.getByLabelText("E-mail address"), "x");
    expect(document.getElementById("data-request-preview")).toBeNull();
  });

  it("offers to erase someone who is only in a draft from an e-mail", async () => {
    const { user } = open({
      ...routes,
      "POST /api/data-requests/erasure-preview": { ...contract.erasure_preview, leads_to_delete: [], drafts_to_delete: 2 },
    });
    await user.type(await screen.findByLabelText("E-mail address"), person.email);
    await user.click(screen.getByRole("button", { name: "Check what will be erased" }));
    expect(await screen.findByText("Drafts from e-mails to delete: 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Erase data" })).toBeEnabled();
  });

  it("shows the server's refusal and says when nothing is held", async () => {
    const { user, answers } = open({ ...routes, "POST /api/data-requests/erasure-preview": new Refusal(400, "Wrong address") });
    await user.type(await screen.findByLabelText("E-mail address"), "x");
    await user.click(screen.getByRole("button", { name: "Check what will be erased" }));
    expect(await screen.findByText("Wrong address")).toBeInTheDocument();
    answers["POST /api/data-requests/erasure-preview"] = { ...contract.erasure_preview, leads_to_delete: [] };
    await user.click(screen.getByRole("button", { name: "Check what will be erased" }));
    expect(await screen.findByText("Nothing is held about this address.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Erase data" })).toBeNull();
  });
});
