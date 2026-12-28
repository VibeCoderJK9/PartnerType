import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import figures from "../../../api/tests/contracts/panel_figures.json";
import { el, Refusal, show } from "../test/harness";
import { AdminAnalyticsPage } from "./admin/AdminAnalyticsPage";
import { AdminDashboardPage } from "./admin/AdminDashboardPage";
import { PartnerDashboardPage } from "./partner/PartnerDashboardPage";
import { PartnerEarningsPage } from "./partner/PartnerEarningsPage";

const MONTHS = [
  { label: "Lis 26", year: 2026, month: 11, leads: 2, commission: 700, accepted: 1 },
  { label: "Gru 26", year: 2026, month: 12, leads: 5, commission: 600, accepted: 4 },
];
const STATS = {
  ...figures.admin_stats,
  overdue_leads: 3,
  registration_dist: { pending: 2, needs_info: 1, accepted: 5 },
  trends: { leads: { pct: 25, dir: "up" }, accepted: { pct: 10, dir: "down" }, commissions: { pct: 0, dir: "neutral" } },
  monthly: MONTHS,
};
const STAGES = [
  { key: "negotiation", name: "Negocjacje", name_en: "Negotiation", color: "#123456", kind: "progress", is_terminal: 0, sort_order: 1, active: 1 },
  { key: "won", name: "Wygrany", name_en: "Won", color: "#0a7f3f", kind: "win", is_terminal: 1, sort_order: 9, active: 1 },
];
const base = {
  client_name: "Jan Nowak", company: "Nowak SA", partner_id: 2, partner_name: "Katarzyna Lis", value: 12000,
  created_at: "2026-12-20T10:00:00", revision: 4, commission: null,
};
const PENDING = { ...base, id: "LD-1", status: null, registration_status: "pending" };
const WORKED = { ...base, id: "LD-2", client_name: "Ewa Bąk", company: "Bąk", status: "negotiation", registration_status: "accepted" };
const digits = (text: string | null | undefined) => (text ?? "").replace(/[^\d.%—]/g, "").replace(/\.00$/, "");

const admin = (routes = {}, role = "admin") =>
  show(<AdminDashboardPage />, {
    role,
    routes: {
      "GET /api/stats": STATS,
      "GET /api/leads?page=1&per_page=5": { leads: [PENDING, WORKED] },
      "GET /api/partners": { partners: [{ id: 2, name: "Katarzyna Lis", company: "Lis IT", accepted_leads: 4, total_earnings: 1300 }] },
      "GET /api/lead-stages": { stages: STAGES },
      ...routes,
    },
  });
const leadRow = (name: string) =>
  waitFor(() => within(el("recent-leads-tbody")).getByText(name).closest("tr") as HTMLElement);

describe("Producer dashboard", () => {
  it("greets by first name and links each figure to its list", async () => {
    admin();
    expect(await screen.findByText("Hello, Ada")).toBeInTheDocument();
    const card = (label: string) => screen.getByText(label, { selector: ".kpi-label" }).closest("a") as HTMLElement;
    await waitFor(() => expect(card("New leads").querySelector(".kpi-value")).toHaveTextContent("2"));
    expect(card("New leads")).toHaveAttribute("href", "/admin/leads?registration_status=pending");
    expect(card("New leads")).not.toHaveTextContent("25%");
    expect(card("Overdue").querySelector(".kpi-value")).toHaveTextContent("3");
    expect(card("Overdue")).toHaveAttribute("href", "/admin/leads?overdue=1");
    expect(card("Waiting on partner").querySelector(".kpi-value")).toHaveTextContent("1");
    expect(card("Waiting on partner")).toHaveAttribute("href", "/admin/leads?registration_status=needs_info");
    expect(card("Waiting on partner")).not.toHaveTextContent("10%");
    expect(digits(card("Accrued commissions").querySelector(".kpi-value")?.textContent)).toBe("1300");
    expect(card("Accrued commissions")).toHaveAttribute("href", "/admin/commissions?accrued=1#evidence");
    expect(card("Accrued commissions")).not.toHaveTextContent("0%");
    expect(card("Partner-sourced revenue")).toHaveAttribute("href", "/admin/analytics");
  });

  it("draws leads by month and lists stages by name", async () => {
    admin();
    const chart = await screen.findByRole("img", { name: "Number of leads over the last six months" });
    expect(chart).toHaveTextContent("Dec 26");
    expect(chart).toHaveTextContent("Dec 26: 5");
    expect(await leadRow("Ewa Bąk")).toHaveTextContent("Accepted");
    expect(el("activity-list")).toHaveTextContent("Bąk — Negotiation");
    expect(el("activity-list")).toHaveTextContent("Nowak SA — Awaiting decision");
    expect(screen.getByText("Lis IT").closest("a")).toHaveAttribute("href", "/admin/partners?partner=2");
  });

  it("accepts a lead from the list and keeps the others", async () => {
    const { user, written } = admin({
      "POST /api/leads/LD-1/registration": { lead: { ...PENDING, status: "negotiation", registration_status: "accepted" } },
    });
    await user.click(within(await leadRow("Jan Nowak")).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(written()[0]).toMatchObject({
      url: "/api/leads/LD-1/registration", body: { action: "accept", expected_revision: 4 },
    }));
    await waitFor(async () => expect(await leadRow("Jan Nowak")).toHaveTextContent("Accepted"));
    expect(within(await leadRow("Jan Nowak")).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(within(await leadRow("Ewa Bąk")).queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("leads each row with the company and keeps the partner beside it", async () => {
    admin();
    const cells = [...(await leadRow("Ewa Bąk")).children].map((cell) => cell.textContent);
    expect(cells[0]).toMatch(/^Bąk/);
    expect(document.querySelectorAll("#recent-leads-tbody td[data-label]").length).toBeGreaterThan(0);
  });

  it("asks for a reason before rejecting", async () => {
    const { user, written } = admin({
      "POST /api/leads/LD-1/registration": { lead: { ...PENDING, registration_status: "rejected" } },
    });
    await user.click(within(await leadRow("Jan Nowak")).getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Reject — with a reason" }));
    expect(written()).toEqual([]);
    await user.type(el("lead-reject-reason"), "Out of scope");
    await user.click(el("lead-reject-confirm-btn"));
    await waitFor(() => expect(written()[0]?.body).toMatchObject({ action: "reject", message: "Out of scope" }));
  });

  it("opens the lead from its row", async () => {
    const { user } = admin();
    await user.click(await waitFor(() => within(el("recent-leads-tbody")).getByText("Jan Nowak")));
    expect(screen.getByTestId("address")).toHaveTextContent("/admin/leads?lead=LD-1");
  });

  it("gives an observer no decisions", async () => {
    admin({}, "observer");
    expect(within(await leadRow("Jan Nowak")).queryByRole("button")).toBeNull();
  });

  it("says when there is nothing yet, and offers another try after a failure", async () => {
    const view = admin({ "GET /api/leads?page=1&per_page=5": { leads: [] }, "GET /api/stats": { ...STATS, monthly: [] } });
    expect(await screen.findByText("No new leads")).toBeInTheDocument();
    expect(screen.getByText("No data to chart yet.")).toBeInTheDocument();
    view.unmount();
    const again = admin({ "GET /api/stats": new Refusal(500) });
    expect(await screen.findByText("Could not load the data. Try again.")).toBeInTheDocument();
    again.answers["GET /api/stats"] = STATS;
    await again.user.click(screen.getByRole("button", { name: "Try again" }));
    await leadRow("Jan Nowak");
  });
});

describe("Analytics", () => {
  const PIPELINE = [
    { key: "pending", name: "Oczekujące", color_role: "warning", count: 2 },
    { key: "needs_info", name: "Do uzupełnienia", color_role: "info", count: 0 },
    ...figures.admin_stats.pipeline_dist,
    { key: "won", name: "Wygrany", name_en: "Won", color: "#0a7f3f", kind: "win", is_terminal: 1, count: 1 },
  ];
  const first = figures.admin_stats.partner_ranking[0]!;
  const open = (stats: object = {}) =>
    show(<AdminAnalyticsPage />, { routes: { "GET /api/stats": { ...STATS, pipeline_dist: PIPELINE, ...stats } } });

  it("shows totals, channel health and an export", async () => {
    open();
    const tile = (label: string) => screen.getByText(label, { selector: ".kpi-label" }).closest(".kpi-card") as HTMLElement;
    await waitFor(() => expect(tile("Leads total")).toHaveTextContent("7"));
    expect(tile("Conversion")).toHaveTextContent("71%");
    expect(tile("Conversion")).toHaveTextContent("accepted: 5");
    expect(tile("Active partners")).toHaveTextContent("4");
    expect(screen.getByText("Partner channel health")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Export CSV" })).toHaveAttribute("href", "/api/export/leads?lang=en");
  });

  it("says why the time to a first lead is missing when leads are older than the accounts", async () => {
    const note = () => screen.getByText("Time to first lead").closest("#channel-metrics > div");
    const channel = { ...figures.admin_stats.channel, median_days_to_first_lead: null };
    const view = open({ channel: { ...channel, partners_activated: 0 } });
    await waitFor(() => expect(note()).toHaveTextContent("No partner has submitted a lead yet."));
    view.unmount();
    open({ channel: { ...channel, partners_activated: 2 } });
    await waitFor(() => expect(note()).toHaveTextContent("The first submissions are older than the partner accounts"));
  });

  it("splits the whole funnel, names included, empty parts too", async () => {
    open();
    const legend = await waitFor(() => {
      expect(el("an-donut-legend")).not.toBeNull();
      return el("an-donut-legend");
    });
    expect([...legend.children].map((row) => row.textContent)).toEqual([
      "Awaiting decision2", "More information requested0", "Negotiation3", "Won1",
    ]);
    expect(screen.getByRole("img", { name: /^Lead distribution/ })).toHaveTextContent("6");
  });

  it("ranks partners and opens one", async () => {
    const { user } = open({
      partner_ranking: [first, { ...first, id: 3, company: "Busy", tier_name: null, tier_name_en: null, total: 9, accepted: 0, revenue: 0, commission: 0 }],
    });
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>("#an-partners-tbody tr")];
      expect(found).toHaveLength(2);
      return found;
    });
    expect(rows[0]).toHaveTextContent(/^1Lis ITSilver5480%/);
    expect(rows[1]).toHaveTextContent("No tier");
    // The chart counts submitted leads, so its order differs from the ranking by revenue.
    expect(screen.getByRole("img", { name: "Lead counts of the five most active partners" })).toHaveTextContent(/Busy9.*Lis IT5/);
    await user.click(rows[0]!);
    expect(screen.getByTestId("address")).toHaveTextContent("/admin/partners?partner=2");
  });

  it("explains empty charts", async () => {
    open({ monthly: [], pipeline_dist: [], partner_ranking: [] });
    expect(await screen.findByText("No lead data for the selected period.")).toBeInTheDocument();
    expect(screen.getByText("No lead status data.")).toBeInTheDocument();
    expect(screen.getAllByText("No data for the partner ranking.").length).toBeGreaterThan(0);
  });
});

describe("Partner dashboard and earnings", () => {
  const mine = (routes = {}) =>
    show(<PartnerDashboardPage />, {
      role: "partner",
      routes: {
        "GET /api/leads": { leads: [PENDING, WORKED, { ...WORKED, id: "LD-3", status: "won", commission: 700 }] },
        "GET /api/lead-stages": { stages: STAGES },
        "GET /api/my-earnings": figures.partner_earnings,
        "GET /api/partner-bonuses/1": { partner: { base_rate: 6, total_percent: 8, tier_name: "Srebro", tier_name_en: "Silver", color: "#999999" } },
        ...routes,
      },
    });

  it("shows recent leads with their real state, the tier and the rate", async () => {
    mine();
    expect(await screen.findByText("Hello, Ada")).toBeInTheDocument();
    const card = (id: string) => screen.getByText(id).closest(".lead-card") as HTMLElement;
    await waitFor(() => expect(card("LD-1")).toHaveTextContent("Awaiting decision"));
    expect(card("LD-2")).toHaveTextContent("Negotiation");
    expect(digits(within(card("LD-3")).getByText(/700/).textContent)).toBe("700");
    expect(document.querySelector(".level-badge")).toHaveTextContent("Silver");
    // Two accepted, one still waiting: only decided leads count.
    expect(el("acceptance-rate")).toHaveTextContent("100%");
    expect(el("dashboard-commission-rows")).toHaveTextContent("Base rate (Silver)6%Percentage bonuses+2%Your total rate8%");
  });

  it("invites to submit the first lead", async () => {
    mine({ "GET /api/leads": { leads: [] } });
    expect(await screen.findByText("No leads. Submit your first one!")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Submit a lead" })).toHaveAttribute("href", "/partner/new-lead");
  });

  it("says where the money for each lead is", async () => {
    const lead = (id: string, extra: object) => ({ ...WORKED, id, client_name: id, commission: 700, ...extra });
    show(<PartnerEarningsPage />, {
      role: "partner",
      routes: {
        "GET /api/my-earnings": figures.partner_earnings,
        "GET /api/partner-bonuses/1": { partner: { base_rate: 6, total_percent: 8 } },
        "GET /api/leads": { leads: [
          lead("Paid lead", { won_at: "2026-12-01", win_confirmed_at: "2026-12-02", commission_paid_at: "2026-12-03" }),
          lead("Due lead", { won_at: "2026-12-01", win_confirmed_at: "2026-12-02" }),
          lead("New win", { won_at: "2026-12-01", win_confirmed_at: null }),
          lead("Open lead", { commission: null, won_at: null }),
        ] },
      },
    });
    const row = (name: string) => waitFor(() => screen.getByText(name).closest("tr") as HTMLElement);
    expect(await row("Paid lead")).toHaveTextContent("Paid out");
    expect(await row("Due lead")).toHaveTextContent("Awaiting payout");
    expect(await row("New win")).toHaveTextContent("To be confirmed");
    expect(await row("Open lead")).toHaveTextContent("Projected");
  });
});
