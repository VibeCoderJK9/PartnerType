import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import leadInbox from "../../../api/tests/contracts/lead_inbox.json";
import operations from "../../../api/tests/contracts/operations_screens.json";
import contract from "../../../api/tests/contracts/settings_screen.json";
import { el, found, Refusal, show as showPage } from "../test/harness";
import { AdminSettingsPage } from "./admin/AdminSettingsPage";

// Responses and expected request bodies come from the file the backend suite
// checks against the real API.
const { writes } = contract;
const STAGES = [
  contract.stage,
  { ...contract.stage, id: 2, key: "oferta", name: "Druga", name_en: "", sort_order: 1 },
  { ...contract.stage, id: 9, key: "won", name: "Wygrany", name_en: "Won", kind: "win", is_terminal: 1, sort_order: 99 },
];
const PRODUCTS = [
  { id: 1, name: "ERP", name_en: "", code: "E-1", category: "Licencja", base_price: 1200, active: 1, offered: 1 },
  { id: 2, name: "TMS", name_en: "", code: "", category: "Własna", base_price: null, active: 1, offered: 0 },
  { id: 3, name: "K2", name_en: "", code: "", category: "Usługa", base_price: null, active: 0, offered: 1 },
];

function show(hash = "", { routes = {}, role = "admin", lang = "en" }: { routes?: Record<string, unknown>; role?: string; lang?: string } = {}) {
  let settings: Record<string, string> = contract.settings;
  const view = showPage(<AdminSettingsPage />, { url: `/admin/settings${hash}`, role, lang, routes: {
    "GET /api/settings": () => ({ settings }),
    "PATCH /api/settings": (body: object) => {
      settings = { ...settings, ...body };
      return { settings };
    },
    "GET /api/branding": contract.branding,
    "GET /api/products": { products: PRODUCTS },
    "GET /api/lead-stages": { stages: STAGES },
    "GET /api/tiers": { tiers: [contract.tier] },
    "GET /api/partner-bonuses": { partners: [{ id: 5, tier_id: 1 }, { id: 6, tier_id: 1 }] },
    "GET /api/bonus-defs": { bonuses: [contract.bonus, { ...contract.bonus, id: 2, name: "Kwartał", name_en: "Quarter", type: "cash", default_value: 500 }] },
    "GET /api/lead-fields": { fields: [contract.lead_field] },
    "GET /api/registration-fields": { fields: [contract.registration_field] },
    "GET /api/blocks": { blocks: [contract.block] },
    "GET /api/lead-inbox": leadInbox.status,
    "GET /api/webhooks": operations.webhooks,
    "POST /api/blocks/inactive_partner/run": contract.block_run,
    ...routes,
  } });
  const writtenTo = (address: string) =>
    view.written().filter((one) => `${one.method} ${one.url}` === address).map((one) => one.body);
  const open = async (name: string) => {
    await view.user.click(await screen.findByRole("button", { name }));
    return within(screen.getByRole("dialog"));
  };
  const retype = async (field: HTMLElement, value: string) => {
    await view.user.clear(field);
    if (value) await view.user.type(field, value);
  };
  return { ...view, writtenTo, open, retype };
}

const row = async (text: string) => (await screen.findByText(text)).closest("li") as HTMLElement;
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("the settings are six topics beside what they hold", () => {
  it("opens on the company, with every topic one press away", async () => {
    const { user } = show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Settings");
    const topics = within(screen.getByRole("navigation", { name: "Settings topics" }));
    await topics.findByRole("link", { name: /^Connections/ });
    expect(topics.getAllByRole("link").map((one) => one.querySelector("strong")?.textContent)).toEqual(
      ["Company", "Tiers and bonuses", "Products", "Forms", "Working with leads", "Connections"]);
    expect(topics.getByRole("link", { name: /^Company/ })).toHaveAttribute("aria-current", "page");
    await user.click(topics.getByRole("link", { name: /^Tiers/ }));
    expect(topics.getByRole("link", { name: /^Tiers/ })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("Silver")).toBeInTheDocument();
    expect(screen.queryByText("Demo Co", { selector: ".set-value" })).toBeNull();
  });

  it.each([
    ["#links", "Company", "links"], ["#security", "Company", "security"], ["#bonuses", "Tiers", "bonuses"],
    ["#registration", "Forms", "registration"], ["#decision", "Working", "decision"], ["#duplicates", "Working", "duplicates"],
  ])("an address kept from before, %s, leads to its part", async (hash, topic, part) => {
    show(hash);
    expect(screen.getByRole("link", { name: new RegExp(`^${topic}`) , current: "page" })).toBeInTheDocument();
    expect(await found(part)).toBeVisible();
  });

  it("shows values, and fields only where something is being changed", async () => {
    for (const hash of ["", "#tiers", "#products"]) {
      const { unmount, container } = show(hash);
      await waitFor(() => expect(container.querySelectorAll(".set-row").length).toBeGreaterThan(1));
      expect(container.querySelectorAll("main :is(input:not([type=checkbox]), select, textarea)")).toHaveLength(0);
      unmount();
    }
  });

  it("names things in the language of the panel", async () => {
    show("#stages", { lang: "pl" });
    expect(await screen.findByText("Rozmowa")).toBeInTheDocument();
    expect(screen.getByText("Wygrany")).toBeInTheDocument();
  });
});

describe("changing one thing in the side panel", () => {
  it("saves only the thing that was opened, and says so", async () => {
    const { open, retype, user, writtenTo } = show();
    const panel = await open("Change: Name and contact");
    const name = panel.getByLabelText("Platform name");
    expect(name).toHaveFocus();
    await retype(name, "New Co");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/settings")).toEqual([writes.company]);
    expect(screen.getByText("New Co", { selector: ".set-value" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change: Name and contact" })).toHaveFocus();
  });

  it("keeps the panel and what was typed when the server refuses", async () => {
    const { open, retype, user } = show("", { routes: { "PATCH /api/settings": new Refusal(400, "The address is not right.") } });
    const panel = await open("Change: Name and contact");
    await retype(panel.getByLabelText("Contact e-mail"), "wrong");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(await panel.findByRole("alert")).toHaveTextContent("The address is not right.");
    expect(panel.getByLabelText("Contact e-mail")).toHaveValue("wrong");
  });

  it("asks before it throws away what was typed", async () => {
    const { open, retype, user, written } = show("#tiers");
    let panel = await open("Change: Silver");
    await user.keyboard("{Escape}");
    await closed();
    panel = await open("Change: Silver");
    await retype(panel.getByLabelText("Name"), "Srebro 2");
    await user.keyboard("{Escape}");
    expect(panel.getByText("Your changes are waiting to be saved.")).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Discard changes" }));
    await closed();
    expect(written()).toEqual([]);
  });

  it("asks before it deletes, in the panel itself", async () => {
    const { open, user, writtenTo } = show("#tiers");
    const panel = await open("Change: Silver");
    await user.click(panel.getByRole("button", { name: "Delete tier" }));
    expect(panel.getByText(/Delete the tier “Silver”/)).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Keep" }));
    await user.click(panel.getByRole("button", { name: "Delete tier" }));
    await user.click(panel.getByRole("button", { name: "Delete tier" }));
    await closed();
    expect(writtenTo("DELETE /api/tiers/1")).toHaveLength(1);
  });

  it("shows why something cannot be deleted", async () => {
    const { open, user } = show("#stages", { routes: { "DELETE /api/lead-stages/1": new Refusal(400, "3 leads are in this stage.") } });
    const panel = await open("Change: Talk");
    await user.click(panel.getByRole("button", { name: "Delete stage" }));
    await user.click(panel.getByRole("button", { name: "Delete stage" }));
    expect(await panel.findByRole("alert")).toHaveTextContent("3 leads are in this stage.");
  });
});

describe("company", () => {
  it("changes the currency and tells the panel at once", async () => {
    const { open, user, writtenTo, asked } = show();
    const before = asked("/api/branding").length;
    const panel = await open("Change: Currency");
    await user.selectOptions(panel.getByLabelText("Currency"), "EUR");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/settings")).toEqual([writes.currency]);
    await waitFor(() => expect(asked("/api/branding").length).toBeGreaterThan(before));
  });

  it("shows the logo, checks a new file and removes the old one", async () => {
    const { open, user, writtenTo } = show("", { routes: { "PUT /api/branding/logo": contract.branding, "DELETE /api/branding/logo": { ...contract.branding, logo_version: null } } });
    await waitFor(() => expect(document.querySelector("#st-logo-preview")).toHaveAttribute("src", "/api/branding/logo?v=abc123"));
    let panel = await open("Change: Logo");
    await user.upload(panel.getByLabelText("Choose file"), new File([new Uint8Array(201 * 1024)], "big.png", { type: "image/png" }));
    expect(await panel.findByRole("alert")).toHaveTextContent("at most 200 KB");
    await user.upload(panel.getByLabelText("Choose file"), new File(["x"], "mark.png", { type: "image/png" }));
    expect(await panel.findByText("mark.png")).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PUT /api/branding/logo")).toEqual([{ data: "data:image/png;base64,eA==" }]);
    panel = await open("Change: Logo");
    await user.click(panel.getByRole("button", { name: "Remove logo" }));
    await user.click(panel.getByRole("button", { name: "Remove logo" }));
    await closed();
    expect(writtenTo("DELETE /api/branding/logo")).toHaveLength(1);
  });

  it("takes the terms address and copies the links partners need", async () => {
    const { open, user, writtenTo } = show("#links");
    const panel = await open("Add: Programme terms");
    await user.type(panel.getByLabelText("Programme terms"), "https://example.test/terms");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/settings")).toEqual([writes.links]);
    await user.click(screen.getByRole("button", { name: "Copy: Partner registration" }));
    expect(await navigator.clipboard.readText()).toMatch(/\/register\.html$/);
  });

  it("switches the sign-in code at once, for the administrator only", async () => {
    const admin = show("#security");
    await admin.user.click(await screen.findByLabelText("Code at sign-in for the team"));
    await waitFor(() => expect(admin.writtenTo("PATCH /api/settings")).toEqual([writes.security]));
    admin.unmount();
    show("#security", { role: "manager" });
    expect(await screen.findByLabelText("Code at sign-in for the team")).toBeDisabled();
    expect(screen.getByText("Set by an administrator.")).toBeInTheDocument();
  });
});

describe("tiers and bonuses", () => {
  it("shows the partners and the rate of a tier, changes it and adds another", async () => {
    const { open, retype, user, writtenTo } = show("#tiers");
    await waitFor(async () => expect(await row("Silver")).toHaveTextContent("2 partners"));
    expect(await row("Silver")).toHaveTextContent("6%");
    let panel = await open("Change: Silver");
    await retype(panel.getByLabelText("Rate on a won deal"), "7.5");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/tiers/1")).toEqual([{ name: "Srebro", name_en: "Silver", base_rate: 7.5, color: "#999999" }]);

    panel = await open("Add tier");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(panel.getByRole("alert")).toHaveTextContent("A name is required.");
    await user.type(panel.getByLabelText("Name"), "Złoto");
    await retype(panel.getByLabelText("Rate on a won deal"), "8.5");
    await user.click(panel.getByLabelText("Gold"));
    await user.click(panel.getByText("English version"));
    await user.type(panel.getByLabelText("Name in English"), "Gold");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/tiers")).toEqual([writes.tier]);
  });

  it("names a wrong number before anything is sent", async () => {
    const { open, retype, user, written } = show("#tiers");
    const panel = await open("Change: Silver");
    for (const wrong of ["", "120"]) {
      await retype(panel.getByLabelText("Rate on a won deal"), wrong);
      await user.click(panel.getByRole("button", { name: "Save" }));
      expect(panel.getByRole("alert")).toHaveTextContent("Give a number from 0 to 100.");
    }
    expect(written()).toEqual([]);
  });

  it("says when there is no room for another tier", async () => {
    show("#tiers", { routes: { "GET /api/tiers": { tiers: [1, 2, 3, 4, 5].map((id) => ({ ...contract.tier, id })) } } });
    expect(await screen.findByText("5 of 5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add tier" })).toBeNull();
  });

  it("keeps both kinds of bonuses on one list and adds either", async () => {
    const { open, retype, user, writtenTo } = show("#bonuses");
    expect(await row("Fast start")).toHaveTextContent("+2%");
    expect(await row("Quarter")).toHaveTextContent(/PLN\s500/);
    let panel = await open("Change: Fast start");
    await retype(panel.getByLabelText("Added to the rate"), "3");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/bonus-defs/1")).toEqual([
      { name: "Szybki start", name_en: "Fast start", default_value: 3, description: "", description_en: "" }]);

    panel = await open("Add bonus");
    await user.click(panel.getByLabelText(/^Cash amount/));
    await user.type(panel.getByLabelText("Name"), "Webinar");
    await retype(panel.getByLabelText("Amount"), "500");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/bonus-defs")).toEqual([writes.bonus]);
  });
});

describe("products", () => {
  it("offers with a switch, withdraws after a question and brings back", async () => {
    const { open, user, writtenTo } = show("#products");
    expect(await row("ERP")).toHaveTextContent(/PLN\s1,200/);
    await user.click(screen.getByLabelText("Offered to partners: TMS"));
    await waitFor(() => expect(writtenTo("PATCH /api/products/2")).toEqual([{ offered: 1 }]));
    const panel = await open("Change: ERP");
    await user.click(panel.getByRole("button", { name: "Withdraw" }));
    expect(panel.getByText(/Withdraw “ERP”/)).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Withdraw" }));
    await closed();
    expect(writtenTo("DELETE /api/products/1")).toHaveLength(1);
    await user.click(screen.getByText("Withdrawn"));
    await user.click(screen.getByRole("button", { name: "Bring back: K2" }));
    await waitFor(() => expect(writtenTo("PATCH /api/products/3")).toEqual([{ active: 1 }]));
  });

  it("adds a product, and keeps a category it does not know", async () => {
    const { open, user, writtenTo } = show("#products");
    let panel = await open("New product");
    await user.type(panel.getByLabelText("Name"), "WMS");
    await user.type(panel.getByLabelText("Base price"), "900");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/products")).toEqual([
      { name: "WMS", name_en: "", code: "", category: "Wdrożenie", base_price: 900, offered: 1 }]);
    panel = await open("Change: TMS");
    expect(panel.getByLabelText("Category")).toHaveValue("Własna");
  });
});

describe("forms", () => {
  it("places each standard field with one choice", async () => {
    const { user, writtenTo } = show("#fields");
    await waitFor(() => expect(screen.getByLabelText("Website")).toHaveValue("details"));
    await user.selectOptions(screen.getByLabelText("Website"), "Required");
    await user.selectOptions(screen.getByLabelText("Notes"), "Hidden");
    await user.selectOptions(screen.getByLabelText("Phone"), "At the start");
    await waitFor(() => expect(writtenTo("PATCH /api/settings")).toHaveLength(3));
    for (const body of writtenTo("PATCH /api/settings")) expect(writes.lead_form).toMatchObject(body as object);
  });

  it("creates a question only once it is written and saved", async () => {
    const { open, user, writtenTo, written } = show("#fields");
    const panel = await open("Add question to the lead form");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(panel.getByRole("alert")).toHaveTextContent("Write the question.");
    expect(written()).toEqual([]);
    await user.type(panel.getByLabelText("Question"), "Termin");
    await user.selectOptions(panel.getByLabelText("Answer"), "Number");
    await user.click(panel.getByLabelText("Required"));
    await user.click(panel.getByText("English version"));
    await user.type(panel.getByLabelText("Question in English"), "Deadline");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/lead-fields")).toEqual([writes.lead_field]);
    await user.click(screen.getByLabelText("Ask this: Budget"));
    await waitFor(() => expect(writtenTo("PATCH /api/lead-fields/1")).toEqual([{ active: false }]));
  });

  it("changes, adds and deletes the questions of the registration", async () => {
    const { open, user, writtenTo } = show("#registration");
    await user.click(await screen.findByLabelText("Ask this: Area"));
    await waitFor(() => expect(writtenTo("PATCH /api/registration-fields/1")).toEqual([{ active: true }]));
    let panel = await open("Add question to the registration");
    await user.type(panel.getByLabelText("Question"), "Branża");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/registration-fields")).toEqual([writes.registration_field]);
    panel = await open("Change: Area");
    await user.click(panel.getByRole("button", { name: "Delete" }));
    expect(panel.getByText(/answers partners gave to it will be deleted too/)).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Delete" }));
    await closed();
    expect(writtenTo("DELETE /api/registration-fields/1")).toHaveLength(1);
  });

  it("lets a moderator read the producer's questions, as only an administrator may change them", async () => {
    show("#fields", { role: "manager" });
    expect(await screen.findByText("Budget")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change: Budget" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add question to the lead form" })).toBeNull();
    expect(screen.getByLabelText("Ask this: Budget")).toBeDisabled();
  });
});

describe("working with leads", () => {
  it("adds, renames and reorders the stages; the final ones stay", async () => {
    const { open, retype, user, writtenTo } = show("#stages");
    expect(await row("Won")).toHaveTextContent("The commission goes to settlement.");
    expect(screen.queryByRole("button", { name: "Change: Won" })).toBeNull();
    let panel = await open("Change: Talk");
    await retype(panel.getByLabelText("Name"), "Kontakt");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/lead-stages/1")).toEqual([{ name: "Kontakt", name_en: "Talk", color: "#123456" }]);
    await user.click(screen.getByRole("button", { name: "Move down: Talk" }));
    await waitFor(() => expect(writtenTo("PATCH /api/lead-stages/2")).toEqual([{ sort_order: 0 }]));
    expect(writtenTo("PATCH /api/lead-stages/1")).toContainEqual({ sort_order: 1 });
    panel = await open("Add stage");
    await user.type(panel.getByLabelText("Name"), "Oferta");
    await user.click(panel.getByLabelText("Green"));
    await user.click(panel.getByText("English version"));
    await user.type(panel.getByLabelText("Name in English"), "Offer");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("POST /api/lead-stages")).toEqual([writes.stage]);
  });

  it("sets the deadline and the commission apart", async () => {
    const { open, retype, user, writtenTo } = show("#decision");
    await waitFor(async () => expect(await row("Lead decision deadline")).toHaveTextContent("2 days"));
    const panel = await open("Change: Lead decision deadline");
    await retype(panel.getByLabelText("Lead decision deadline"), "120");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(panel.getByRole("alert")).toHaveTextContent("Give a number from 1 to 90.");
    await retype(panel.getByLabelText("Lead decision deadline"), "5");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    await user.click(screen.getByLabelText("Automatic commission"));
    await waitFor(() => expect(writtenTo("PATCH /api/settings")).toEqual([writes.deadline, writes.commission]));
  });

  it("asks for the shares only when repeated submissions queue", async () => {
    const { open, retype, user, writtenTo } = show("#duplicates");
    await waitFor(async () => expect(await row("Same client submitted again")).toHaveTextContent("100%, 50%, 0%"));
    let panel = await open("Change: Same client submitted again");
    expect(panel.getByLabelText("submission 3")).toHaveAttribute("readonly");
    await retype(panel.getByLabelText("submission 1"), "20");
    await user.click(panel.getByRole("button", { name: "Save" }));
    expect(panel.getByRole("alert")).toHaveTextContent("Each later submission may get at most as much as the one before.");
    await retype(panel.getByLabelText("submission 1"), "100");
    await retype(panel.getByLabelText("submission 2"), "40");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    panel = await open("Change: Same client submitted again");
    await user.click(panel.getByLabelText(/^First partner only/));
    expect(panel.queryByLabelText("submission 1")).toBeNull();
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/settings")).toEqual([writes.queue, writes.reject]);
  });
});

describe("plugins have a page of their own", () => {
  it("switches at once, changes the number and runs", async () => {
    const { open, retype, user, writtenTo } = show("#plugins");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Plugins");
    expect(screen.queryByRole("navigation", { name: "Settings topics" })).toBeNull();
    const panel = await open("Change: Remind after how many quiet days");
    await retype(panel.getByLabelText("Remind after how many quiet days"), "45");
    await user.click(panel.getByRole("button", { name: "Save" }));
    await closed();
    expect(writtenTo("PATCH /api/blocks/inactive_partner")).toEqual([writes.block]);
    await user.click(screen.getByRole("button", { name: "Check now" }));
    await screen.findByText("Partners checked: 3. Reminders sent: 1.");
    await user.click(screen.getByLabelText("Inactive partner reminder"));
    await waitFor(() => expect(writtenTo("PATCH /api/blocks/inactive_partner")).toContainEqual({ enabled: false, config: { days: 30 } }));
  });
});

it("a moderator sees the topics a moderator can open", async () => {
  const { asked } = show("#integrations", { role: "manager" });
  expect(await screen.findByText("Name and contact")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /^Connections/ })).toBeNull();
  for (const refused of ["/api/users", "/api/lead-inbox", "/api/webhooks", "/api/integrations/settings", "/api/affiliate/settings"]) {
    expect(asked(refused)).toEqual([]);
  }
  expect(el("tab-integrations")).toBeNull();
});
