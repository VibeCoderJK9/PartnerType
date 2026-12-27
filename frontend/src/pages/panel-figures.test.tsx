import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../../api/tests/contracts/panel_figures.json";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { AskProvider } from "../components/Ask";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AdminAnalyticsPage } from "./admin/AdminAnalyticsPage";
import { AdminCommissionsPage } from "./admin/AdminCommissionsPage";
import { AdminDashboardPage } from "./admin/AdminDashboardPage";
import { PartnerDashboardPage } from "./partner/PartnerDashboardPage";
import { PartnerEarningsPage } from "./partner/PartnerEarningsPage";
import { answer } from "../test/answer";

// Responses come from the file the backend suite checks against the real API.
const ADMIN = { id: 1, email: "a@test.pl", name: "Admin", role: "admin" };
const PARTNER = { id: 5, email: "p@test.pl", name: "Partner", role: "partner" };

function show(page: ReactElement, user: object, routes: Record<string, unknown>) {
  const sent: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    sent.push(key);
    const all: Record<string, unknown> = { "GET /api/auth/me": { user }, "GET /api/leads": { leads: [] }, ...routes };
    const body = all[key];
    return new Response(JSON.stringify(body ?? {}), { status: body === "fail" ? 500 : 200 });
  });
  const api = createApiClient({ getLang: () => "en", fetchImpl: fetchImpl as unknown as typeof fetch });
  render(
    <MemoryRouter>
      <I18nProvider initialLang="en">
        <ThemeProvider initialTheme="light">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>{page}</AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  return sent;
}

const digits = (node: Element | null | undefined) => (node?.textContent ?? "").replace(/[^\d.%—]/g, "").replace(/\.00$/, "");
async function kpi(label: string) {
  const titles = await screen.findAllByText(label);
  const card = titles.map((title) => title.closest(".card, .kpi-card")).find(Boolean) as HTMLElement;
  return digits(card.querySelector(".kpi-value"));
}
const metric = (name: string) =>
  digits(screen.queryByText(name, { selector: ".channel-metric-name" })?.closest("#channel-metrics > div")?.querySelector(".channel-metric-value"));

afterEach(() => vi.unstubAllGlobals());

describe("panel figures match the API", () => {
  it("admin dashboard", async () => {
    show(<AdminDashboardPage />, ADMIN, {
      "GET /api/stats": contract.admin_stats,
      "GET /api/leads?page=1&per_page=5": { leads: [] },
      "GET /api/partners": { partners: [] },
      "GET /api/lead-stages": { stages: [] },
    });
    await waitFor(async () => expect(await kpi("Partner-sourced revenue")).toBe("21000"));
    expect(await kpi("Accrued commissions")).toBe("1300");
  });

  it("partner dashboard", async () => {
    show(<PartnerDashboardPage />, PARTNER, { "GET /api/my-earnings": contract.partner_earnings });
    await waitFor(async () => expect(await kpi("Awaiting payout")).toBe("800"));
    expect(await kpi("Wins to be confirmed")).toBe("900");
  });

  it("partner dashboard shows a dash when earnings cannot be read", async () => {
    show(<PartnerDashboardPage />, PARTNER, { "GET /api/my-earnings": "fail" });
    await waitFor(async () => expect(await kpi("Awaiting payout")).toBe("—"));
  });

  it("partner earnings", async () => {
    show(<PartnerEarningsPage />, PARTNER, {
      "GET /api/my-earnings": contract.partner_earnings,
      "GET /api/partner-bonuses/5": { partner: { base_rate: 6, total_percent: 8 } },
    });
    await waitFor(async () => expect(await kpi("Awaiting payout")).toBe("800"));
    expect(await kpi("Paid out in total")).toBe("700");
    expect(await kpi("Wins to be confirmed")).toBe("900");
    expect(await kpi("Total commission rate")).toBe("8%");
  });

  it("admin commissions: owed amount, evidence and undoing a payout", async () => {
    const user = userEvent.setup();
    const sent = show(<AdminCommissionsPage />, ADMIN, {
      "GET /api/payouts/outstanding": { partners: [contract.outstanding_partner] },
      "GET /api/payouts/evidence": contract.evidence,
    });
    await user.click(await screen.findByRole("tab", { name: "Payable (1)" }));
    await waitFor(() => expect(digits(document.querySelector("#settlement-tbody tr td:nth-child(3)"))).toBe("800"));
    await user.click(screen.getByRole("tab", { name: "Paid out" }));
    const evidence = document.getElementById("tab-evidence") as HTMLElement;
    expect(evidence).toHaveTextContent("November 2026");
    expect(within(evidence).queryByText("PaidCorp")).toBeNull();
    await user.click(await within(evidence).findByRole("button", { name: /What for/ }));
    expect(within(evidence).getByText("PaidCorp")).toBeInTheDocument();
    await user.click(within(evidence).getByRole("button", { name: "Undo" }));
    expect(await answer(user)).toContain("November 2026");
    await waitFor(() => expect(sent).toContain("POST /api/payouts/31/reverse"));
  });

  it("admin analytics", async () => {
    show(<AdminAnalyticsPage />, ADMIN, { "GET /api/stats": contract.admin_stats });
    await waitFor(async () => expect(metric("Partner activation")).toBe("50%"));
    expect(metric("Sales win rate")).toBe("66.7%");
    // The figure and what it is made of; the definition opens on request.
    const note = (name: string) => screen.getByText(name).closest("#channel-metrics > div")?.querySelector(".channel-metric-note")?.textContent;
    expect(note("Sales win rate")).toMatch(/^\d+ of \d+ closed deals$/);
    expect(screen.queryByText(/half of the partners/i)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: /^Explain: / }));
    expect(screen.getByText(/half of the partners/i)).toBeInTheDocument();
    expect(document.getElementById("an-donut-legend")).toHaveTextContent("Negotiation");
    expect(document.getElementById("an-partners-tbody")).toHaveTextContent(contract.admin_stats.partner_ranking[0]!.company);
  });
});
