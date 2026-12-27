import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import leadInbox from "../../../api/tests/contracts/lead_inbox.json";
import operations from "../../../api/tests/contracts/operations_screens.json";
import contract from "../../../api/tests/contracts/settings_screen.json";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AdminSettingsPage } from "./admin/AdminSettingsPage";

// Responses and expected request bodies come from the file the backend suite
// checks against the real API.
const { writes } = contract;
const ADMIN = { id: 1, email: "a@test.pl", name: "Admin", role: "admin" };
const STAGES = [
  contract.stage,
  { ...contract.stage, id: 2, key: "oferta", name: "Druga", name_en: "Second", sort_order: 1 },
  { ...contract.stage, id: 9, key: "won", name: "Wygrany", name_en: "Won", kind: "win", is_terminal: 1, sort_order: 99 },
];

type Sent = { key: string; body: unknown };
const confirm = vi.fn((_question?: string) => true);

function show(refused: Record<string, string> = {}, { at = "/admin/settings", answers = {} }: { at?: string; answers?: Record<string, unknown> } = {}) {
  const sent: Sent[] = [];
  const routes: Record<string, unknown> = {
    "GET /api/auth/me": { user: ADMIN },
    "GET /api/settings": { settings: contract.settings },
    "PATCH /api/settings": { settings: contract.settings },
    "GET /api/branding": contract.branding,
    "GET /api/products": { products: [] },
    "GET /api/lead-stages": { stages: STAGES },
    "GET /api/tiers": { tiers: [contract.tier] },
    "GET /api/partner-bonuses": { partners: [{ id: 5, tier_id: 1 }, { id: 6, tier_id: 1 }] },
    "GET /api/bonus-defs": { bonuses: [contract.bonus] },
    "GET /api/lead-fields": { fields: [contract.lead_field] },
    "GET /api/registration-fields": { fields: [contract.registration_field] },
    "GET /api/blocks": { blocks: [contract.block] },
    "GET /api/lead-inbox": leadInbox.status,
    "GET /api/webhooks": operations.webhooks,
    "GET /api/users?scope=team": { users: [ADMIN] },
    "GET /api/affiliate/settings": { enabled: false },
    ...answers,
    "POST /api/blocks/inactive_partner/run": contract.block_run,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    sent.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const error = refused[key];
    return new Response(JSON.stringify(error ? { error } : (routes[key] ?? {})), { status: error ? 400 : 200 });
  });
  const api = createApiClient({ getLang: () => "en", fetchImpl: fetchImpl as unknown as typeof fetch });
  render(
    <MemoryRouter initialEntries={[at]}>
      <I18nProvider initialLang="en">
        <ThemeProvider initialTheme="light">
          <ToastProvider>
            <AuthProvider apiClientOverride={api}>
              <AdminSettingsPage />
            </AuthProvider>
          </ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  return sent;
}

async function open(user: ReturnType<typeof userEvent.setup>, tab: string) {
  const back = document.getElementById("settings-back");
  if (back) await user.click(back);
  await user.click(await waitFor(() => {
    const button = document.querySelector(`[data-tab="${tab}"]`);
    expect(button).not.toBeNull();
    return button as HTMLElement;
  }));
  return within(document.getElementById(tab) as HTMLElement);
}

async function retype(user: ReturnType<typeof userEvent.setup>, input: HTMLElement, value: string) {
  await user.clear(input);
  if (value) await user.type(input, value);
  await user.tab();
}

const bodies = (sent: Sent[], key: string) => sent.filter((s) => s.key === key).map((s) => s.body);

describe("Settings screen matches the API", () => {
  beforeEach(() => {
    confirm.mockClear();
    vi.stubGlobal("confirm", confirm);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists every topic in four groups with what it is set to", async () => {
    show({}, { answers: {
      "GET /api/integrations/settings": { enabled: true, mcp_url: "https://x/mcp", field_groups: [] },
      "GET /api/products": { products: [{ id: 1, name: "ERP", active: 1, offered: 1 }, { id: 2, name: "TMS", active: 1, offered: 0 }] },
      "GET /api/tiers": { tiers: [contract.tier, { ...contract.tier, id: 2, base_rate: 10 }] },
    } });
    await screen.findByRole("heading", { name: "Partner programme" });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(
      ["Company", "Partner programme", "Leads", "Connections"]);
    const row = (tab: string) => document.querySelector(`[data-tab="${tab}"] .row-value`);
    await waitFor(() => expect(row("tab-tiers")).toHaveTextContent("2 tiers, 6–10%"));
    expect(row("tab-company")).toHaveTextContent("PLN, own logo");
    expect(row("tab-security")).toHaveTextContent("code at sign-in: off");
    expect(row("tab-bonuses")).toHaveTextContent("1 active");
    expect(row("tab-products")).toHaveTextContent("1 offered to partners");
    expect(row("tab-stages")).toHaveTextContent("2 stages");
    expect(row("tab-duplicates")).toHaveTextContent("queue of up to 3");
    expect(row("tab-decision")).toHaveTextContent("2 days, automatic commission");
    expect(row("tab-fields")).toHaveTextContent("6 fields at the start");
    expect(row("tab-registration")).toHaveTextContent("no extra questions");
    expect(row("tab-blocks")).toHaveTextContent("1 active");
    expect(row("tab-integrations")).toHaveTextContent("Claude and ChatGPT, e-mails, 1 webhook");
    const list = within(document.querySelector(".settings-list") as HTMLElement);
    expect(list.getByRole("link", { name: /^Users/ })).toHaveAttribute("href", "/admin/users");
    expect(list.getByRole("link", { name: /^Affiliate/ })).toHaveTextContent("off");
    expect(document.querySelectorAll(".settings-list :is(input, select, button)")).toHaveLength(0);
  });

  it("opens one topic at a time and comes back to the list", async () => {
    const user = userEvent.setup();
    show();
    await open(user, "tab-tiers");
    await waitFor(() => expect(document.getElementById("tab-tiers")).toHaveFocus());
    expect(document.querySelector(".settings-list")).toBeNull();
    await user.click(document.getElementById("settings-back") as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-tab="tab-tiers"]')).toHaveFocus());
    expect(document.getElementById("tab-tiers")).not.toBeVisible();
  });

  it.each([["#plugins", "tab-blocks"], ["#tiers", "tab-tiers"]])("the address %s opens its topic", async (hash, tab) => {
    show({}, { at: `/admin/settings${hash}` });
    await waitFor(() => expect(document.getElementById(tab)).toBeVisible());
  });

  it("saves company details without touching anything else", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-company");
    await retype(user, await tab.findByDisplayValue("Demo Co"), "New Co");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies(sent, "PATCH /api/settings")).toEqual([writes.company]));
  });

  it("saves the programme terms, the sign-in rule and the decision deadline, each on its own", async () => {
    const user = userEvent.setup();
    const sent = show();
    const links = await open(user, "tab-links");
    await user.type(links.getByLabelText("Partner programme terms (address)"), "https://example.test/terms");
    await user.click(links.getByRole("button", { name: "Save" }));
    const security = await open(user, "tab-security");
    await user.click(security.getByLabelText("Require a second factor from the team"));
    await user.click(security.getByRole("button", { name: "Save" }));
    const decision = await open(user, "tab-decision");
    await retype(user, decision.getByLabelText("Lead decision deadline"), "5");
    await user.click(decision.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies(sent, "PATCH /api/settings")).toEqual([writes.links, writes.security, writes.decision]));
  });

  it("keeps an impossible deadline from being sent", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-decision");
    await retype(user, tab.getByLabelText("Lead decision deadline"), "120");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await screen.findByText(/between 1 and 90 days/);
    expect(bodies(sent, "PATCH /api/settings")).toEqual([]);
  });

  it("lets the producer decide where each optional field of the lead form stands", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-fields");
    expect(await tab.findByText(/Company, NIP, contact, e-mail, product and value/)).toBeInTheDocument();
    expect(tab.getByLabelText("Website")).toHaveValue("details");
    await user.selectOptions(tab.getByLabelText("Website"), "Required");
    await user.selectOptions(tab.getByLabelText("Notes"), "Hidden");
    await user.selectOptions(tab.getByLabelText("Phone"), "At the start");
    await waitFor(() => expect(bodies(sent, "PATCH /api/settings")).toHaveLength(3));
    for (const body of bodies(sent, "PATCH /api/settings") as Record<string, string>[]) {
      expect(writes.lead_form).toMatchObject(body);
    }
  });

  it("shows the stored logo", async () => {
    show({}, { at: "/admin/settings#company" });
    await waitFor(() => expect(document.querySelector("#st-logo-preview")).toHaveAttribute("src", "/api/branding/logo?v=abc123"));
    expect(document.querySelector("img.brand-logo, .sidebar img")).toHaveAttribute("src", "/api/branding/logo?v=abc123");
  });

  it("keeps what is typed on one topic while another is saved", async () => {
    const user = userEvent.setup();
    const sent = show();
    const company = await open(user, "tab-company");
    await retype(user, await company.findByDisplayValue("Demo Co"), "New Co");
    const queue = await open(user, "tab-duplicates");
    await retype(user, await queue.findByLabelText("submission 2"), "40");
    await user.click(queue.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies(sent, "PATCH /api/settings")).toHaveLength(1));
    await screen.findByText("Saved", { selector: ".toast *" });
    await open(user, "tab-company");
    expect(company.getByLabelText("Platform name")).toHaveValue("New Co");
  });

  it("saves the duplicate queue, one share per position", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-duplicates");
    const second = await tab.findByLabelText("submission 2");
    expect(second).toHaveValue(50);
    await user.selectOptions(tab.getByLabelText("Duplicate policy"), "reject");
    await retype(user, second, "40");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies(sent, "PATCH /api/settings")).toEqual([writes.queue]));
  });

  it("explains a queue whose shares grow", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-duplicates");
    await retype(user, await tab.findByLabelText("submission 1"), "20");
    await user.click(tab.getByRole("button", { name: "Save" }));
    expect(await tab.findByRole("alert")).toHaveTextContent("cannot increase");
    expect(bodies(sent, "PATCH /api/settings")).toEqual([]);
  });

  it("stages: adds, renames, reorders and removes; final stages are fixed", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-stages");
    await retype(user, await tab.findByDisplayValue("Rozmowa"), "Kontakt");
    await waitFor(() => expect(bodies(sent, "PATCH /api/lead-stages/1")).toEqual([{ name: "Kontakt" }]));
    expect(await tab.findByRole("status")).toHaveTextContent("Saved");
    await user.click(tab.getAllByRole("button", { name: "Move stage down" })[0] as HTMLElement);
    await waitFor(() => expect(bodies(sent, "PATCH /api/lead-stages/2")).toEqual([{ sort_order: 0 }]));
    expect(bodies(sent, "PATCH /api/lead-stages/1")).toContainEqual({ sort_order: 1 });
    expect(tab.queryByDisplayValue("Wygrany")).toBeNull();
    expect(tab.getByText("Won")).toBeInTheDocument();
    await user.click(tab.getAllByRole("button", { name: "Delete stage" })[1] as HTMLElement);
    expect(confirm.mock.calls[0]?.[0]).toContain("Druga");
    await waitFor(() => expect(bodies(sent, "DELETE /api/lead-stages/2")).toHaveLength(1));

    await user.click(tab.getByRole("button", { name: "Add stage" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText(/^Stage name \*/), "Oferta");
    await user.type(dialog.getByLabelText("Stage name in English"), "Offer");
    await user.click(dialog.getByRole("button", { name: "Add stage" }));
    await waitFor(() => expect(bodies(sent, "POST /api/lead-stages")).toEqual([writes.stage]));
  });

  it("a refused stage removal shows the server's reason and keeps the row", async () => {
    const user = userEvent.setup();
    show({ "DELETE /api/lead-stages/1": "Cannot delete: 3 leads are in this stage." });
    const tab = await open(user, "tab-stages");
    await tab.findByDisplayValue("Rozmowa");
    await user.click(tab.getAllByRole("button", { name: "Delete stage" })[0] as HTMLElement);
    expect(await tab.findByRole("alert")).toHaveTextContent("3 leads");
    expect(tab.getByDisplayValue("Rozmowa")).toBeInTheDocument();
  });

  it("a refused rename puts the stored name back", async () => {
    const user = userEvent.setup();
    show({ "PATCH /api/lead-stages/1": "No." });
    const tab = await open(user, "tab-stages");
    await retype(user, await tab.findByDisplayValue("Rozmowa"), "Kontakt");
    expect(await tab.findByRole("alert")).toHaveTextContent("No.");
    expect(tab.getByDisplayValue("Rozmowa")).toBeInTheDocument();
  });

  it("tiers: shows partners on each, edits, deletes and adds", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-tiers");
    await tab.findByText("2 partners");
    await retype(user, tab.getByLabelText("Base rate"), "7.5");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(bodies(sent, "PATCH /api/tiers/1")).toEqual([{ name: "Srebro", name_en: "Silver", base_rate: 7.5, color: "#999999" }]),
    );
    await user.click(tab.getByRole("button", { name: "Delete tier" }));
    await waitFor(() => expect(bodies(sent, "DELETE /api/tiers/1")).toHaveLength(1));

    await user.click(tab.getByRole("button", { name: "Add tier" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText(/^Tier name \*/), "Złoto");
    await user.type(dialog.getByLabelText("Tier name in English"), "Gold");
    await retype(user, dialog.getByLabelText("Base rate"), "8.5");
    await user.click(dialog.getByRole("button", { name: "Create tier" }));
    await waitFor(() => expect(bodies(sent, "POST /api/tiers")).toEqual([writes.tier]));
  });

  it("bonuses: shows the value, edits, deletes and adds", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-bonuses");
    const value = await tab.findByLabelText("Value");
    expect(value).toHaveValue(2);
    await retype(user, value, "3");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(bodies(sent, "PATCH /api/bonus-defs/1")).toEqual([
        { name: "Szybki start", name_en: "Fast start", default_value: 3, description: "", description_en: "" },
      ]),
    );
    await user.click(tab.getByRole("button", { name: "Delete bonus" }));
    await waitFor(() => expect(bodies(sent, "DELETE /api/bonus-defs/1")).toHaveLength(1));

    await user.click(tab.getByRole("button", { name: "+ PLN bonus" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText(/^Bonus name \*/), "Webinar");
    await user.click(dialog.getByRole("button", { name: "Create PLN bonus" }));
    await waitFor(() => expect(bodies(sent, "POST /api/bonus-defs")).toEqual([writes.bonus]));
  });

  it("lead fields: adds and edits every property", async () => {
    const user = userEvent.setup();
    const sent = show();
    await open(user, "tab-fields");
    const card = within(document.getElementById("lead-fields-card") as HTMLElement);
    await retype(user, await card.findByDisplayValue("Budżet"), "Kwota");
    await user.selectOptions(card.getByRole("combobox"), "number");
    await user.click(card.getByLabelText("Required"));
    await user.click(card.getByLabelText("Partner can edit"));
    await user.click(card.getByLabelText("Active"));
    await waitFor(() =>
      expect(bodies(sent, "PATCH /api/lead-fields/1")).toEqual([
        { label: "Kwota" }, { field_type: "number" }, { required: true }, { partner_editable: true }, { active: false },
      ]),
    );
    await user.click(card.getByRole("button", { name: "Add field" }));
    await waitFor(() => expect(bodies(sent, "POST /api/lead-fields")).toEqual([writes.lead_field]));
  });

  it("registration fields: adds, edits, switches on and deletes after a question", async () => {
    const user = userEvent.setup();
    const sent = show();
    await open(user, "tab-registration");
    const card = within(document.getElementById("registration-fields-card") as HTMLElement);
    await card.findByDisplayValue("Region");
    await user.click(card.getByLabelText("Show the English names"));
    await retype(user, card.getByDisplayValue("Area"), "Region");
    await user.click(card.getByLabelText("Ask this"));
    await waitFor(() =>
      expect(bodies(sent, "PATCH /api/registration-fields/1")).toEqual([{ label_en: "Region" }, { active: true }]),
    );
    await user.click(card.getByRole("button", { name: "Delete" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(bodies(sent, "DELETE /api/registration-fields/1")).toHaveLength(1));
    await user.click(card.getByRole("button", { name: "Add field" }));
    await waitFor(() => expect(bodies(sent, "POST /api/registration-fields")).toEqual([writes.registration_field]));
  });

  it("plugins: named, with their numbers, saved together and run", async () => {
    const user = userEvent.setup();
    const sent = show();
    const tab = await open(user, "tab-blocks");
    await tab.findByText("Inactive partner reminder");
    await retype(user, tab.getByLabelText("Remind after how many quiet days"), "45");
    await user.click(tab.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies(sent, "PATCH /api/blocks/inactive_partner")).toEqual([writes.block]));
    await user.click(tab.getByRole("button", { name: "Check now" }));
    await screen.findByText("Partners checked: 3. Reminders sent: 1.");
  });
});
