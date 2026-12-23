import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../../api/tests/contracts/panel_figures.json";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AdminAnalyticsPage } from "./admin/AdminAnalyticsPage";
import { AdminCommissionsPage } from "./admin/AdminCommissionsPage";
import { AdminDashboardPage } from "./admin/AdminDashboardPage";
import { PartnerDashboardPage } from "./partner/PartnerDashboardPage";
import { PartnerEarningsPage } from "./partner/PartnerEarningsPage";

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
          <ToastProvider>
            <AuthProvider apiClientOverride={api}>{page}</AuthProvider>
          </ToastProvider>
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
  digits(screen.queryByText(name, { selector: ".channel-metric-name" })?.parentElement?.querySelector(".channel-metric-value"));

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
    const confirm = vi.fn((_question?: string) => true);
    vi.stubGlobal("confirm", confirm);
    const sent = show(<AdminCommissionsPage />, ADMIN, {
      "GET /api/payouts/outstanding": { partners: [contract.outstanding_partner] },
      "GET /api/payouts/evidence": contract.evidence,
      "GET /api/payouts/partner/2": { months: [], quarters: [] },
      "GET /api/payouts/partner/2/history": contract.partner_history,
    });
    await waitFor(() => expect(digits(document.querySelector("#settlement-tbody tr td:nth-child(2)"))).toBe("800"));
    const evidence = document.getElementById("tab-evidence") as HTMLElement;
    expect(within(evidence).getByText("PaidCorp")).toBeInTheDocument();
    await user.click(document.querySelector("#settlement-tbody button") as HTMLElement);
    const history = await waitFor(() => {
      const el = document.getElementById("payout-history");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await user.click(await within(history).findByRole("button", { name: "Undo", hidden: true }));
    expect(confirm.mock.calls[0]?.[0]).toContain("2026-11");
    await waitFor(() => expect(sent).toContain("POST /api/payouts/31/reverse"));
  });

  it("admin analytics", async () => {
    show(<AdminAnalyticsPage />, ADMIN, { "GET /api/stats": contract.admin_stats });
    await waitFor(async () => expect(metric("Partner activation")).toBe("50%"));
    expect(metric("Sales win rate")).toBe("66.7%");
    expect(document.getElementById("an-donut-legend")).toHaveTextContent("Negotiation");
    expect(document.getElementById("an-partners-tbody")).toHaveTextContent(contract.admin_stats.partner_ranking[0]!.company);
  });
});
