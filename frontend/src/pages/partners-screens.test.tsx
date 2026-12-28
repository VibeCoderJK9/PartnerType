import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import leadContract from "../../../api/tests/contracts/leads_screen.json";
import contract from "../../../api/tests/contracts/partners_screen.json";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { AskProvider } from "../components/Ask";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AdminPartnersPage } from "./admin/AdminPartnersPage";
import { AdminProfilePage } from "./admin/AdminProfilePage";
import { PartnerProfilePage } from "./partner/PartnerProfilePage";
import { answer } from "../test/answer";

// Responses and expected request bodies come from the file the backend suite
// checks against the real API.
const { writes } = contract;
const TIERS = [
  { id: 3, name: "Złoty", name_en: "Gold", base_rate: 7, color: "#da9348", sort_order: 1, active: 1 },
  { id: 4, name: "Platyna", name_en: "Platinum", base_rate: 9, color: "#667788", sort_order: 2, active: 1 },
];
const BONUSES = [
  { id: 21, name: "Certyfikat", name_en: "Certificate", type: "percent", default_value: 1, active: 1, sort_order: 0 },
  { id: 22, name: "Webinar", name_en: "Webinar", type: "percent", default_value: 2, active: 1, sort_order: 1 },
  { id: 23, name: "Stary", name_en: "Retired", type: "percent", default_value: 3, active: 0, sort_order: 2 },
  { id: 31, name: "Premia", name_en: "Reward", type: "cash", default_value: 750, active: 1, sort_order: 0 },
];
const STAGES = [
  { id: 1, key: "new", name: "Nowy", name_en: "New", color: "#112233", sort_order: 0, active: 1, is_terminal: 0, kind: "progress" },
  { id: 8, key: "won", name: "Wygrany", name_en: "Won", sort_order: 90, active: 1, is_terminal: 1, kind: "win" },
];
const lead = (over: object) => ({ ...leadContract.row, partner_id: 2, ...over });
const LEADS = [
  lead({ id: "LD-1", company: "Wonder", registration_status: "accepted", status: "won", value: 10000, commission: 800, won_at: "2026-12-01T10:00:00", win_confirmed_at: "2026-12-02T10:00:00", commission_paid_at: null }),
  lead({ id: "LD-2", company: "Opening", registration_status: "accepted", status: "new", value: 5000, commission: null, won_at: null, commission_paid_at: null }),
  lead({ id: "LD-3", company: "Waiting", registration_status: "pending", status: null, value: 0, commission: null, won_at: null, commission_paid_at: null }),
  lead({ id: "LD-4", company: "Elsewhere", partner_id: 77, registration_status: "accepted", status: "won", value: 90000, commission: 9000, won_at: "2026-12-01T10:00:00", commission_paid_at: null }),
];
const row = (over: object) => ({ ...contract.roster_row, ...over });

type Sent = { method: string; url: string; body?: unknown };
class Refusal {
  constructor(readonly status: number, readonly error = "Refused by the server") {}
}

function show(page: ReactElement, { role = "admin", url = "/", routes = {} }: {
  role?: string; url?: string; routes?: Record<string, unknown>;
} = {}) {
  const sent: Sent[] = [];
  const me = role === "partner" ? 2 : 1;
  const account = { ...contract.account, id: me, role };
  const answers: Record<string, unknown> = {
    "GET /api/auth/me": { user: { id: me, email: account.email, name: account.name, role } },
    [`GET /api/users/${me}`]: { user: account },
    "GET /api/partner-bonuses?scope=roster": { partners: [contract.roster_row] },
    "GET /api/partner-bonuses": { partners: [contract.summary_row, { ...contract.summary_row, id: 3, name: "Second Partner" }] },
    "GET /api/partner-bonuses/2": { partner: contract.card },
    "GET /api/tiers": { tiers: TIERS },
    "GET /api/bonus-defs": { bonuses: BONUSES },
    "GET /api/leads": { leads: LEADS },
    "GET /api/lead-stages": { stages: STAGES },
    "GET /api/stats": { total_partners: 4, total_leads: 7, accepted_leads: 5 },
    "GET /api/auth/mfa": contract.mfa,
    "POST /api/partner-bonuses/2/assign": { partner: contract.card },
    "POST /api/partner-bonuses/2/tier": { partner: contract.card },
    "DELETE /api/partner-bonuses/2/bonus/21": { partner: { ...contract.card, bonus_percent: [], total_percent: 7 } },
    ...routes,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const entry: Sent = {
      method: init?.method || "GET",
      url: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(entry);
    const known = answers[`${entry.method} ${entry.url}`];
    const answer = typeof known === "function" ? (known as () => unknown)() : known;
    if (answer instanceof Refusal) {
      return new Response(JSON.stringify({ error: answer.error }), { status: answer.status });
    }
    return new Response(JSON.stringify(answer ?? {}), { status: 200 });
  });
  const api = createApiClient({ getLang: () => "en", fetchImpl: fetchImpl as unknown as typeof fetch });
  render(
    <MemoryRouter initialEntries={[url]}>
      <I18nProvider initialLang="en">
        <ThemeProvider initialTheme="light">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>{page}</AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  const written = () => sent.filter((s) => s.method !== "GET");
  const reads = (path: string) => sent.filter((s) => s.method === "GET" && s.url === path).length;
  return { user: userEvent.setup(), sent, written, reads };
}

const el = (id: string) => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} is missing`);
  return found;
};
const digits = (node: Element | null | undefined) => (node?.textContent ?? "").replace(/[^\d.%]/g, "").replace(/\.00$/, "");
const partnerRow = async (name = "Gold Partner") =>
  (await within(await waitFor(() => el("partners-tbody"))).findByText(name)).closest("tr") as HTMLElement;
const button = (scope: HTMLElement, name: string) => within(scope).getByRole("button", { name });
afterEach(() => vi.unstubAllGlobals());

describe("Partners list", () => {
  it("shows every account's state, tier, activity, sales and total rate", async () => {
    show(<AdminPartnersPage />, {
      routes: {
        "GET /api/partner-bonuses?scope=roster": {
          partners: [
            contract.roster_row,
            row({ id: 5, name: "Fresh", state: "self_registered", account_status: "pending", tier_id: null, tier_name: null }),
            row({ id: 6, name: "Invitee", state: "invited_pending", account_status: "pending" }),
          ],
        },
      },
    });
    const gold = await partnerRow();
    expect(within(gold).getByText("Active")).toBeInTheDocument();
    expect(within(gold).getByLabelText("Change partner tier: Gold Partner")).toHaveValue("3");
    expect(within(gold).getByText("3 leads")).toBeInTheDocument();
    expect(within(gold).getByText("8%")).toBeInTheDocument();
    expect(gold.textContent).toMatch(/10,000/);
    const fresh = await partnerRow("Fresh");
    expect(within(fresh).getByText("Awaiting approval")).toBeInTheDocument();
    expect(within(fresh).getByRole("option", { name: "No tier", selected: true })).toBeInTheDocument();
    const invitee = await partnerRow("Invitee");
    expect(within(invitee).getAllByRole("button").map((b) => b.textContent)).toEqual(["Details"]);
    await waitFor(() => expect(el("kpi-partners-active").textContent).toBe("4"));
    expect(el("kpi-partners-leads").textContent).toBe("7");
    expect(el("kpi-partners-accepted").textContent).toBe("5");
  });

  it("keeps the list when the figures cannot be read and offers a retry when the list cannot", async () => {
    let broken = true;
    const { user } = show(<AdminPartnersPage />, {
      routes: {
        "GET /api/stats": new Refusal(500),
        "GET /api/partner-bonuses?scope=roster": () => (broken ? new Refusal(500) : { partners: [contract.roster_row] }),
      },
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    broken = false;
    await user.click(retry);
    await partnerRow();
    expect(el("kpi-partners-active").textContent).toBe("—");
  });

  it.each([
    ["self_registered", "Accept", writes.activate],
    ["self_registered", "Reject", writes.reject],
    ["rejected", "Restore", writes.activate],
    ["suspended", "Restore", writes.activate],
  ])("%s: %s sends the new account status", async (state, name, body) => {
    const { user, written, reads } = show(<AdminPartnersPage />, {
      routes: { "GET /api/partner-bonuses?scope=roster": { partners: [row({ state })] } },
    });
    await user.click(button(await partnerRow(), name));
    await waitFor(() => expect(written()).toEqual([{ method: "PATCH", url: "/api/users/2", body }]));
    await waitFor(() => expect(reads("/api/partner-bonuses?scope=roster")).toBe(2));
  });

  it("says how long a rejected account can still be restored", async () => {
    const rejected_at = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 19);
    show(<AdminPartnersPage />, {
      routes: { "GET /api/partner-bonuses?scope=roster": { partners: [row({ state: "rejected", rejected_at })] } },
    });
    expect(await partnerRow()).toHaveTextContent("disappears in 5 days");
  });

  it("deactivates only after a confirmation", async () => {
    const { user, written } = show(<AdminPartnersPage />);
    await user.click(button(await partnerRow(), "More"));
    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(el("deactivate-partner-modal")).toHaveTextContent("Gold Partner");
    expect(written()).toEqual([]);
    await user.click(el("deactivate-partner-confirm"));
    await waitFor(() => expect(written()).toEqual([{ method: "PATCH", url: "/api/users/2", body: writes.suspend }]));
  });

  it("changes the tier from the row and shows the stored one after a refusal", async () => {
    const { user, written } = show(<AdminPartnersPage />, {
      routes: { "POST /api/partner-bonuses/2/tier": new Refusal(400, "The tier does not exist.") },
    });
    const select = within(await partnerRow()).getByRole("combobox");
    await user.selectOptions(select, "4");
    await screen.findByText("The tier does not exist.");
    expect(written()).toEqual([{ method: "POST", url: "/api/partner-bonuses/2/tier", body: writes.tier }]);
    expect(within(await partnerRow()).getByRole("combobox")).toHaveValue("3");
  });

  it("adds up only won deals as the partner's revenue", async () => {
    show(<AdminPartnersPage />);
    expect(digits((await partnerRow()).querySelector("td:nth-child(6)"))).toBe("10000");
  });

  it("marks the partner a link points at", async () => {
    show(<AdminPartnersPage />, { url: "/admin/partners?partner=2" });
    expect(await partnerRow()).toHaveClass("row-highlight");
  });
});

describe("Partner details", () => {
  async function open(over = {}) {
    const shown = show(<AdminPartnersPage />, over);
    await shown.user.click(button(await partnerRow(), "Details"));
    return { ...shown, modal: await waitFor(() => el("partner-details-modal")) };
  }

  it("says whose details they are", async () => {
    const { modal } = await open();
    expect(within(modal).getByRole("heading", { level: 3 })).toHaveTextContent(/Gold/);
  });

  it("counts only this partner's leads, stage by stage", async () => {
    await open();
    const figures = Array.from(el("pd-figures").children).map((cell) => digits(cell.firstElementChild));
    expect(figures).toEqual(["3", "2", "1", "50%", "10000", "800", "800"]);
    const stages = Array.from(el("pd-funnel").children).map((line) => line.textContent);
    expect(stages).toEqual(["Awaiting your decision1", "New1", "Won1"]);
  });

  it("counts a commission as payable once the win is confirmed", async () => {
    await open({ routes: { "GET /api/leads": { leads: LEADS.map((row) => ({ ...row, win_confirmed_at: null })) } } });
    expect(digits(el("pd-figures").lastElementChild!.firstElementChild)).toBe("0");
  });

  it("lists the tier rate, bonuses, unpaid cash and the total", async () => {
    await open();
    const box = el("pd-rate");
    await within(box).findByLabelText("Certificate");
    const lines = Array.from(el("commission-summary-box").children).map((line) => line.textContent);
    expect(lines).toEqual(["Base rate (Gold)7%", "+ Certificate+1%", "Total8%"]);
    expect(el("panel-awards")).toHaveTextContent(/Reward.*500/);
  });

  it("shows what the partner answered when registering", async () => {
    const { modal } = await open({ routes: { "GET /api/partners/2/answers": { answers: [
      { id: 1, label: "Region działania", label_en: "Region", value: "Mazowsze" },
      { id: 2, label: "Liczba handlowców", label_en: "", value: "12" },
    ] } } });
    const box = await waitFor(() => el("pd-answers"));
    expect(within(modal).getByText("Registration answers")).toBeInTheDocument();
    expect(box).toHaveTextContent("RegionMazowsze");
    expect(box).toHaveTextContent("Liczba handlowców12");
  });

  it("says nothing about registration where there were no questions", async () => {
    await open({ routes: { "GET /api/partners/2/answers": { answers: [] } } });
    await within(el("pd-rate")).findByLabelText("Certificate");
    expect(document.getElementById("pd-answers")).toBeNull();
  });

  it("saves the edited details and reads the list again", async () => {
    const { user, written, reads } = await open();
    await user.clear(el("pd-company"));
    await user.type(el("pd-company"), writes.details.company);
    await user.type(el("pd-bio"), writes.details.bio);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(written()).toEqual([{ method: "PATCH", url: "/api/users/2", body: writes.details }]));
    await waitFor(() => expect(reads("/api/partner-bonuses?scope=roster")).toBe(2));
    expect(document.getElementById("partner-details-modal")).toBeNull();
  });

  it("keeps the window open with the server's answer when a save is refused", async () => {
    const { user } = await open({ routes: { "PATCH /api/users/2": new Refusal(400, "Phone is too long.") } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await within(el("partner-details-modal")).findByText("Phone is too long.");
  });

  it("asks for a name and a company before sending", async () => {
    const { user, written } = await open();
    await user.clear(el("pd-company"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("Full name and company are required.")).toBeInTheDocument();
    expect(written()).toEqual([]);
  });

  it("links to e-mail and phone", async () => {
    await open();
    expect(screen.getByRole("link", { name: "Write an e-mail" })).toHaveAttribute("href", "mailto:gold%40test.pl");
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+48600100200");
  });
});

describe("Partner invitation", () => {
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await partnerRow();
    await user.click(screen.getByRole("button", { name: "Invite partner" }));
    await user.type(el("inv-name"), writes.invite.name);
    await user.type(el("inv-email"), writes.invite.email);
  }

  it("shows the link and says that no mail went out", async () => {
    const { user, written, reads } = show(<AdminPartnersPage />, { routes: { "POST /api/users/invite": contract.invitation } });
    await fill(user);
    await user.type(el("inv-company"), writes.invite.company);
    await user.selectOptions(el("inv-tier"), "3");
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(el("invite-link")).toHaveValue(contract.invitation.invite_url));
    expect(written()).toEqual([{ method: "POST", url: "/api/users/invite", body: writes.invite }]);
    expect(el("invite-result")).toHaveTextContent("Mail on this server still needs to be set up");
    await waitFor(() => expect(reads("/api/partner-bonuses?scope=roster")).toBe(2));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("The invitation link is in the clipboard.");
    expect(await navigator.clipboard.readText()).toBe(contract.invitation.invite_url);
  });

  it("needs a company, as the server does", async () => {
    const { user, written } = show(<AdminPartnersPage />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Fill in the required fields");
    expect(written()).toEqual([]);
  });
});

describe("Partner rates", () => {
  const openRates = async (over = {}) => {
    const shown = show(<AdminPartnersPage />, { ...over });
    await partnerRow();
    return shown;
  };
  async function openPanel(over = {}) {
    const shown = await openRates(over);
    await shown.user.click(button(await partnerRow(), "Details"));
    await within(await waitFor(() => el("partner-details-modal"))).findByLabelText("Certificate");
    return shown;
  }
  const bonusBox = (name: string) => within(el("partner-details-modal")).getByLabelText(name);

  it("shows the rate as a plain number", async () => {
    await openRates();
    expect(within(await partnerRow()).getByText("8%")).toBeInTheDocument();
  });

  it("offers bulk changes for accounts that work, and says how many are chosen", async () => {
    const { user } = await openRates({
      routes: {
        "GET /api/partner-bonuses?scope=roster": {
          partners: [contract.roster_row, row({ id: 5, name: "Fresh", state: "self_registered", account_status: "pending" })],
        },
      },
    });
    expect(within(await partnerRow("Fresh")).queryByRole("checkbox")).toBeNull();
    await user.click(el("partner-select-all"));
    expect(el("partner-bulk-bar")).toHaveTextContent("1partner selected");
  });

  it("offers active percentage bonuses only and assigns one at its catalogue value", async () => {
    const { user, written } = await openPanel();
    expect(bonusBox("Certificate")).toBeChecked();
    expect(within(el("partner-details-modal")).queryByLabelText("Retired")).toBeNull();
    expect(within(el("partner-details-modal")).queryByLabelText("Reward")).toBeNull();
    await user.click(bonusBox("Webinar"));
    await waitFor(() => expect(written()).toEqual([
      { method: "POST", url: "/api/partner-bonuses/2/assign", body: { bonus_def_id: 22, custom_value: null } },
    ]));
  });

  it("removes a bonus and shows the rate the server returned", async () => {
    const { user, written } = await openPanel();
    await user.click(bonusBox("Certificate"));
    await waitFor(() => expect(written()).toEqual([
      { method: "DELETE", url: "/api/partner-bonuses/2/bonus/21", body: undefined },
    ]));
    await waitFor(() => expect(el("commission-summary-box")).toHaveTextContent("Total7%"));
    expect(bonusBox("Certificate")).not.toBeChecked();
  });

  it("saves this partner's own value when the field is left", async () => {
    const { user, written } = await openPanel();
    const value = el("bonus-value-21");
    await user.clear(value);
    await user.type(value, "2.5");
    await user.tab();
    await waitFor(() => expect(written()).toEqual([
      { method: "POST", url: "/api/partner-bonuses/2/assign", body: { ...writes.assign, bonus_def_id: 21 } },
    ]));
  });

  it("asks before a tier change and leaves the tier alone on a no", async () => {
    const { user, written } = await openPanel();
    await user.selectOptions(el("pd-tier-select"), "4");
    expect(await answer(user, false)).toMatch(/Platinum.*7%.*9%/);
    expect(written()).toEqual([]);
    expect(el("pd-tier-select")).toHaveValue("3");
    await user.selectOptions(el("pd-tier-select"), "4");
    await answer(user);
    await waitFor(() => expect(written()).toEqual([{ method: "POST", url: "/api/partner-bonuses/2/tier", body: writes.tier }]));
  });

  it("takes back an unpaid cash award", async () => {
    const { user, written } = await openPanel();
    await user.click(button(el("panel-awards"), "Undo"));
    await waitFor(() => expect(written()).toEqual([{ method: "DELETE", url: "/api/bonus-awards/41", body: undefined }]));
  });

  async function bulk(user: ReturnType<typeof userEvent.setup>, action: string, select: string, value: string) {
    await user.click(screen.getByRole("checkbox", { name: "Gold Partner" }));
    await user.selectOptions(el("pbulk-action-select"), action);
    await user.selectOptions(el(select), value);
    await user.click(screen.getByRole("button", { name: "Apply" }));
  }

  it.each([
    ["assign_bonus", "pbulk-bonus-select", "22", writes.bulk_assign],
    ["remove_bonus", "pbulk-bonus-select", "22", writes.bulk_remove],
    ["set_tier", "pbulk-tier-select", "4", writes.bulk_tier],
  ])("bulk %s", async (action, select, value, body) => {
    const { user, written } = await openRates({
      routes: { "POST /api/partner-bonuses/bulk": action === "set_tier" ? contract.bulk_tier : { ...contract.bulk, errors: [] } },
    });
    await bulk(user, action, select, value);
    await waitFor(() => expect(written()).toEqual([{ method: "POST", url: "/api/partner-bonuses/bulk", body }]));
    await waitFor(() => expect(document.getElementById("partner-bulk-bar")).toBeNull());
  });

  it("names the partners a bulk change was refused for", async () => {
    const { user } = await openRates({
      routes: {
        "GET /api/partner-bonuses?scope=roster": { partners: [contract.roster_row, row({ id: 3, name: "Second Partner" })] },
        "POST /api/partner-bonuses/bulk": contract.bulk,
      },
    });
    await user.click(el("partner-select-all"));
    await user.selectOptions(el("pbulk-action-select"), "assign_bonus");
    await user.selectOptions(el("pbulk-bonus-select"), "22");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText(/Second Partner: The bonus does not exist/)).toBeInTheDocument();
  });

  it("grants a cash award once even on a double click and reads the list again", async () => {
    const { user, written, reads } = await openRates({ routes: { "POST /api/bonus-awards": contract.awards } });
    await user.click(screen.getByRole("checkbox", { name: "Gold Partner" }));
    await user.selectOptions(el("pbulk-action-select"), "grant_bonus");
    await user.selectOptions(el("pbulk-award-select"), "31");
    await user.dblClick(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(reads("/api/partner-bonuses?scope=roster")).toBe(2));
    expect(written()).toEqual([{ method: "POST", url: "/api/bonus-awards", body: writes.award }]);
  });

  it("asks for an action and a bonus before sending", async () => {
    const { user, written } = await openRates();
    await user.click(screen.getByRole("checkbox", { name: "Gold Partner" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Choose an action.");
    await user.selectOptions(el("pbulk-action-select"), "assign_bonus");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Choose a bonus.");
    expect(written()).toEqual([]);
  });

  it("a moderator may assign bonuses, while cash belongs to the administrator", async () => {
    const { user } = await openPanel({ role: "manager" });
    expect(within(el("panel-awards")).queryByRole("button", { name: "Undo" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("checkbox", { name: "Gold Partner" }));
    const actions = within(el("pbulk-action-select")).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(actions).toEqual(["", "assign_bonus", "remove_bonus", "set_tier"]);
  });
});

describe("Profile", () => {
  it("shows how many backup codes are left and issues new ones for a code", async () => {
    const { user, written } = show(<PartnerProfilePage />, {
      role: "partner", routes: { "POST /api/auth/mfa/backup-codes": contract.mfa_codes },
    });
    await screen.findByText("On. Backup codes left: 3.");
    await user.click(screen.getByRole("button", { name: "New backup codes" }));
    await user.type(el("mfa-new-codes-code"), "123456");
    await user.click(screen.getByRole("button", { name: "Issue new codes" }));
    for (const code of contract.mfa_codes.backup_codes) await screen.findByText(code);
    expect(screen.getByText(/only time you will see them/)).toBeInTheDocument();
    expect(written()).toEqual([{ method: "POST", url: "/api/auth/mfa/backup-codes", body: { code: "123456" } }]);
  });

  it("keeps the form and explains when the code is wrong", async () => {
    const { user } = show(<PartnerProfilePage />, {
      role: "partner", routes: { "POST /api/auth/mfa/backup-codes": new Refusal(400, "Wrong code.") },
    });
    await user.click(await screen.findByRole("button", { name: "New backup codes" }));
    await user.type(el("mfa-new-codes-code"), "000000");
    await user.click(screen.getByRole("button", { name: "Issue new codes" }));
    await screen.findByText("Wrong code.");
    expect(el("mfa-new-codes-code")).toBeInTheDocument();
  });

  it("draws the QR code and turns two-factor on", async () => {
    let on = false;
    const { user, written } = show(<PartnerProfilePage />, {
      role: "partner",
      routes: {
        "GET /api/auth/mfa": () => ({ ...contract.mfa, enabled: on }),
        "POST /api/auth/mfa/begin": contract.mfa_begin,
        "POST /api/auth/mfa/confirm": () => {
          on = true;
          return contract.mfa_codes;
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Set up" }));
    const qr = await waitFor(() => el("mfa-qr"));
    expect(qr.getAttribute("viewBox")).toBe("0 0 148 148");
    const drawn = qr.querySelector("path");
    expect(drawn?.getAttribute("d")).toBe("M4 4.5h7m1 0h1m2 0h2");
    expect(drawn?.getAttribute("transform")).toBe("scale(4)");
    expect(screen.getByText(contract.mfa_begin.secret)).toBeInTheDocument();
    await user.type(el("mfa-code"), "123456");
    await user.click(screen.getByRole("button", { name: "Turn on two-factor" }));
    await screen.findByText("ABCD-1234");
    expect(written().at(-1)).toEqual({ method: "POST", url: "/api/auth/mfa/confirm", body: { code: "123456" } });
  });

  it("turns off with a code, and only where the role may", async () => {
    const { user, written } = show(<PartnerProfilePage />, { role: "partner" });
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    await user.type(el("mfa-disable-code"), "123456");
    await user.click(screen.getByRole("button", { name: "Turn two-factor off" }));
    await waitFor(() => expect(written()).toEqual([{ method: "POST", url: "/api/auth/mfa/disable", body: { code: "123456" } }]));
  });

  it("does not offer turning off to a role that must keep it", async () => {
    show(<AdminProfilePage />, { routes: { "GET /api/auth/mfa": { ...contract.mfa, required: true } } });
    await screen.findByText(/Backup codes left: 3/);
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
  });

  it("marks the partner's own tier on the ladder with its rate", async () => {
    show(<PartnerProfilePage />, { role: "partner" });
    const ladder = await waitFor(() => el("tier-list"));
    await within(ladder).findByText("Gold");
    expect(Array.from(ladder.children).map((r) => r.textContent)).toEqual(["Gold7% commission", "Platinum9% commission"]);
    expect(ladder.querySelector("[data-current-tier]")).toHaveTextContent("Gold");
  });

  it("changes the password only when both entries match, then signs out", async () => {
    const { user, written } = show(<PartnerProfilePage />, { role: "partner" });
    await screen.findByDisplayValue("Gold Partner");
    await user.type(el("prof-cur-pw"), writes.password.current_password);
    await user.type(el("prof-new-pw"), writes.password.new_password);
    await user.type(el("prof-new-pw2"), "Different1!");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText("The new passwords do not match.")).toBeInTheDocument();
    expect(written()).toEqual([]);
    await user.clear(el("prof-new-pw2"));
    await user.type(el("prof-new-pw2"), writes.password.new_password);
    await user.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(written().map((s) => s.url)).toEqual(["/api/users/2/password", "/api/auth/logout"]));
    expect(written()[0]?.body).toEqual(writes.password);
  });

  it("fills the form from the account, so saving keeps the stored phone and note", async () => {
    const session = { id: 1, email: "a@test.pl", name: "Ada", role: "manager", company: "Acme", level: null };
    const { user, written } = show(<AdminProfilePage />, {
      routes: {
        "GET /api/auth/me": { user: session },
        "GET /api/users/1": { user: { ...session, phone: "+48 600 100 200", bio: "On call" } },
      },
    });
    await waitFor(() => expect(el("prof-name")).toHaveValue("Ada"));
    await user.type(el("prof-name"), " Nowak");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(written()[0]?.body).toEqual({ name: "Ada Nowak", company: "Acme", phone: "+48 600 100 200", bio: "On call" }));
  });

  it("offers another try when the account cannot be read", async () => {
    let up = false;
    const account = { id: 1, email: "a@test.pl", name: "Ada", role: "admin", company: "Acme", phone: "123", bio: "" };
    const { user } = show(<AdminProfilePage />, {
      routes: { "GET /api/users/1": () => (up ? { user: account } : new Refusal(500)) },
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(document.getElementById("prof-name")).toBeNull();
    up = true;
    await user.click(retry);
    await waitFor(() => expect(el("prof-phone")).toHaveValue("123"));
  });

  it("staff can keep a note, a partner's form has none", async () => {
    const { user, written } = show(<AdminProfilePage />);
    await screen.findByDisplayValue("Gold Partner");
    await user.type(el("prof-bio"), "Hello");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(written()[0]?.body).toMatchObject({ name: "Gold Partner", bio: "Hello" }));
  });
});
