import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { el, found, show } from "../test/harness";
import { AdminAffiliatePage } from "./admin/AdminAffiliatePage";
import { AdminLeadsPage } from "./admin/AdminLeadsPage";
import { AdminSettingsPage } from "./admin/AdminSettingsPage";
import { PartnerDashboardPage } from "./partner/PartnerDashboardPage";
import { PartnerEarningsPage } from "./partner/PartnerEarningsPage";
import { PartnerLeadsPage } from "./partner/PartnerLeadsPage";
import { PartnerNewLeadPage } from "./partner/PartnerNewLeadPage";

/** Whole stories played by hand on 27 December 2026; each test keeps one step that failed. */

const lead = (id: string, registration_status: string, more = {}) => ({
  id, registration_status, client_name: `Client ${id}`, company: `Company ${id}`, value: 1000,
  status: registration_status === "accepted" ? "contact" : null, commission: null, commission_projected: 95,
  created_at: "2026-12-27", updated_at: "2026-12-27", revision: 1, ...more,
});
const STAGES = { stages: [
  { id: 1, key: "contact", name: "Kontakt", name_en: "Contact", sort_order: 1, active: 1, kind: "open" },
  { id: 2, key: "lost", name: "Przegrany", name_en: "Lost", sort_order: 9, active: 1, kind: "lose", is_terminal: 1 },
] };
const QUESTION = { comments: [
  { id: 1, author_name: "Ada", author_role: "admin", body: "Please add a phone number.", created_at: "2026-12-27" },
  { id: 2, author_name: "Marta", author_role: "partner", body: "One moment.", created_at: "2026-12-27" },
] };
const partnerLeads = (...leads: object[]) => ({
  "GET /api/leads": { leads }, "GET /api/lead-stages": STAGES,
  ...Object.fromEntries(leads.map((one) => [`GET /api/leads/${(one as { id: string }).id}`, { lead: one }])),
  "GET /api/leads/LD-2/comments": QUESTION,
});

describe("a partner finds the lead they were told about", () => {
  it("opens on the submissions while nothing is in the sale yet", async () => {
    show(<PartnerLeadsPage />, { role: "partner", routes: partnerLeads(lead("LD-2", "pending")) });
    expect(await screen.findByText("Company LD-2")).toBeVisible();
    expect(el("leads-registration-view")).toBeVisible();
  });

  it("opens the lead a notification names, on the tab that lists it", async () => {
    show(<PartnerLeadsPage />, {
      role: "partner", url: "/partner/leads?lead=LD-2",
      routes: partnerLeads(lead("LD-1", "accepted"), lead("LD-2", "needs_info")),
    });
    const details = await screen.findByRole("dialog");
    expect(await within(details).findByText("Company LD-2")).toBeInTheDocument();
    await waitFor(() => expect(el("leads-registration-view")).toBeVisible());
  });

  it("shows the vendor's question above the answer", async () => {
    const { user } = show(<PartnerLeadsPage />, {
      role: "partner", url: "/partner/leads#registration",
      routes: partnerLeads(lead("LD-1", "accepted"), lead("LD-2", "needs_info")),
    });
    await user.click(await screen.findByRole("button", { name: "Answer" }));
    expect(await within(el("answer-modal")).findByText("Please add a phone number.")).toBeInTheDocument();
    expect(within(el("answer-modal")).queryByText("One moment.")).not.toBeInTheDocument();
  });

  it("stops asking once the partner has answered", async () => {
    const answered = { registration_status: "needs_info", information_answered: true };
    show(<PartnerLeadsPage />, { role: "partner", routes: partnerLeads(lead("LD-2", "needs_info", answered)) });
    const row = (await screen.findByText("Company LD-2")).closest("tr") as HTMLElement;
    expect(row).toHaveTextContent("Partner answered");
    expect(row).toHaveTextContent("Awaiting the vendor");
    expect(within(row).queryByRole("button", { name: "Answer" })).not.toBeInTheDocument();
  });

  it("leads from the dashboard to the lead and counts only decided leads", async () => {
    show(<PartnerDashboardPage />, { role: "partner", routes: {
      ...partnerLeads(lead("LD-1", "accepted"), lead("LD-2", "needs_info"), lead("LD-3", "rejected")),
    } });
    expect((await screen.findByText("Company LD-2")).closest("a")).toHaveAttribute("href", "/partner/leads?lead=LD-2");
    await waitFor(() => expect(el("acceptance-rate")).toHaveTextContent("50%"));
  });
});

describe("money is shown only where there is money", () => {
  it("promises nothing for a value below zero", async () => {
    const { user } = show(<PartnerNewLeadPage />, { role: "partner", routes: {
      "GET /api/products": { products: [{ id: 1, name: "K2", active: 1, offered: 1 }] },
      "GET /api/partner-bonuses/1": { partner: { base_rate: 8, total_percent: 9.5 } },
    } });
    await waitFor(() => expect(el("commission-preview")).toHaveTextContent("0"));
    await user.type(await found("lead-value"), "-5");
    expect(el("commission-preview")).not.toHaveTextContent("-");
  });

  it("forecasts no commission for a rejected or a lost lead", async () => {
    show(<AdminLeadsPage />, { routes: {
      "GET /api/leads?*": { total: 3, leads: [lead("LD-1", "accepted"), lead("LD-2", "rejected"), lead("LD-3", "accepted", { status: "lost" })] },
      "GET /api/lead-stages": STAGES,
    } });
    const row = async (id: string) => (await screen.findByText(`Company ${id}`)).closest("tr");
    await waitFor(async () => expect(await row("LD-1")).toHaveTextContent("commission forecast"));
    expect(await row("LD-2")).not.toHaveTextContent("forecast");
    expect(await row("LD-3")).not.toHaveTextContent("forecast");
  });

  it("names the bonuses inside a payout and writes the rate like everywhere else", async () => {
    show(<PartnerEarningsPage />, { role: "partner", lang: "pl", routes: {
      "GET /api/partner-bonuses/1": { partner: { total_percent: 9.5 } },
      "GET /api/my-earnings": {
        totals: { paid: 4907.5, due: 0, awaiting: 0 },
        payouts: [{ period_type: "month", period_key: "2026-12", amount: 4907.5, bonus_amount: 300, lead_count: 1, paid_at: "2026-12-27" }],
      },
    } });
    expect(await screen.findByText("9,5%")).toBeInTheDocument();
    expect(screen.getByText(/w tym premie 300,00/)).toBeInTheDocument();
  });
});

describe("the vendor's screens say what is really there", () => {
  it("offers to bring a withdrawn product back", async () => {
    const { user, written } = show(<AdminSettingsPage />, { url: "/admin/settings#products", routes: {
      "GET /api/products": { products: [{ id: 5, name: "K2", active: 0, offered: 1 }] },
    } });
    const row = (await screen.findByText("K2")).closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Hide/ })).not.toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Bring back" }));
    await waitFor(() => expect(written()).toEqual([{ method: "PATCH", url: "/api/products/5", body: { active: 1 } }]));
  });

  it("shows every order when none waits for approval", async () => {
    const order = { id: 2, order_id: "K-1002", status: "unattributed", amount: "50.00", occurred_at: "2026-12-27", partner_id: null, flags: [] };
    show(<AdminAffiliatePage />, { routes: {
      "GET /api/affiliate/conversions?page=1&status=pending": { items: [], total: 0, per_page: 20, recurring_months: 0 },
      "GET /api/affiliate/conversions?page=1": { items: [order], total: 1, per_page: 20, recurring_months: 0 },
    } });
    expect(await screen.findByText("K-1002")).toBeInTheDocument();
    expect(el("aff-status-filter")).toHaveValue("");
  });
});

describe("a page outside somebody's role", () => {
  it("lists for a moderator only the settings a moderator can open", async () => {
    const { asked } = show(<AdminSettingsPage />, { role: "manager", url: "/admin/settings#integrations" });
    expect(await screen.findByText("Sales stages")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Integrations/, hidden: false })).not.toBeInTheDocument();
    expect(document.querySelector('.settings-list a[href="/admin/users"]')).toBeNull();
    for (const refused of ["/api/users", "/api/lead-inbox", "/api/webhooks", "/api/integrations/settings", "/api/affiliate/settings"]) {
      expect(asked(refused)).toEqual([]);
    }
  });

  it("asks for the partner list only when the viewer may read it", async () => {
    const { asked } = show(<AdminLeadsPage />, { role: "observer", routes: {
      "GET /api/leads?*": { total: 1, leads: [lead("LD-1", "accepted")] }, "GET /api/lead-stages": STAGES,
    } });
    expect(await screen.findByText("Company LD-1")).toBeInTheDocument();
    expect(asked("/api/partners")).toEqual([]);
    expect(el("filter-partner")).toBeNull();
  });

  it.each([["observer", "/admin/analytics", "/admin/leads"], ["observer", "/pages/admin/commissions.html", "/admin/leads"],
    ["manager", "/admin/audit", "/admin/dashboard"], ["observer", "/partner/leads", "/admin/leads"]])(
    "takes the %s from %s to %s", async (role, from, to) => {
      window.history.replaceState(null, "", from);
      const answers: Record<string, unknown> = {
        "/api/auth/me": { user: { id: 1, email: "a@test.pl", name: "Ada", role, company: "Acme" } },
      };
      const before = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        new Response(JSON.stringify(answers[String(input)] ?? {}), { status: 200 })) as typeof fetch;
      const view = render(<App />);
      try {
        await waitFor(() => expect(window.location.pathname).toBe(to));
      } finally {
        view.unmount();
        globalThis.fetch = before;
        window.history.replaceState(null, "", "/");
      }
    });
});

