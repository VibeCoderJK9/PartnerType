import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import contract from "../../../../api/tests/contracts/panel_figures.json";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
import { AdminCommissionsPage } from "./AdminCommissionsPage";
import { AdminLeadsPage } from "./AdminLeadsPage";

const ADMIN = { id: 1, email: "admin@test.pl", name: "Vendor Admin", role: "admin" as const };

function makeApi(map: Record<string, (body?: unknown) => unknown>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    const fn = map[key] ?? map[key.split("?")[0] ?? key];
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    return new Response(JSON.stringify(fn ? fn(body) : {}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return createApiClient({ getLang: () => "en", fetchImpl: fetchMock as unknown as typeof fetch });
}

describe("Admin core screens (leads, commissions)", () => {
  it("opens lead modal, accepts registration, and moves lead to win stage on AdminLeadsPage", async () => {
    const user = userEvent.setup();
    const lead = {
      id: "LD-9",
      client_name: "Jan",
      client_email: "jan@c.test",
      company: "MegaCorp",
      value: 10000,
      status: null as string | null,
      registration_status: "pending",
      partner_id: 2,
      revision: 1,
      commission_projected: 600,
      created_at: "2026-12-14",
    };

    let stored = lead;
    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/leads": () => ({ leads: [lead] }),
      "GET /api/leads/LD-9": () => ({ lead: stored }),
      "GET /api/leads/LD-9/comments": () => ({ comments: [] }),
      "GET /api/lead-stages": () => ({
        stages: [
          { id: 1, key: "new", name: "Nowy", name_en: "New", sort_order: 1, active: 1, kind: "progress" },
          { id: 2, key: "won", name: "Wygrany", name_en: "Won", sort_order: 2, active: 1, is_terminal: 1, kind: "win" },
        ],
      }),
      "GET /api/partners": () => ({ partners: [] }),
      "POST /api/leads/LD-9/registration": () => ({
        lead: (stored = { ...lead, status: "new", registration_status: "accepted", revision: 2 }),
      }),
      "PATCH /api/leads/LD-9": () => ({ lead: { ...lead, status: "won", registration_status: "accepted", revision: 3, commission: 600 } }),
    });

    render(
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <AdminLeadsPage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    const row = await screen.findByText("MegaCorp");
    await user.click(row);
    await waitFor(() => expect(document.getElementById("modal-lead-company")).toHaveTextContent("MegaCorp"));

    await user.click(document.getElementById("lead-accept-btn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("lead-modal")).not.toHaveClass("show"));

    await user.click(screen.getByText("MegaCorp"));
    const winBtn = await waitFor(() => {
      const button = document.querySelector('#lead-advance-controls [data-advance-key="won"]');
      expect(button).not.toBeNull();
      return button as HTMLElement;
    });
    await user.click(winBtn);
    await waitFor(() => expect(document.getElementById("modal-commission-total")).toHaveTextContent("600"));
  });

  it("confirms pending wins and records monthly payout on AdminCommissionsPage", async () => {
    const user = userEvent.setup();
    const origConfirm = window.confirm;
    const confirmMock = vi.fn().mockReturnValue(true);
    window.confirm = confirmMock;
    let payoutSent: unknown = null;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/payouts/pending-wins": () => ({
        wins: [{ id: "LD-9", company: "MegaCorp", partner_name: "Katarzyna Lis", value: 10000, commission: 600 }],
      }),
      "POST /api/payouts/confirm-wins": () => ({ confirmed: 1 }),
      "GET /api/payouts/outstanding": () => ({
        partners: [{ ...contract.outstanding_partner, amount: 600 }],
      }),
      "GET /api/payouts/partner/2": () => ({
        months: [{ period_type: "month", period_key: "2026-12", amount: 600 }],
        quarters: [],
      }),
      "GET /api/payouts/partner/2/history": () => ({ payouts: [] }),
      "GET /api/payouts/evidence": () => contract.evidence,
      "POST /api/payouts": (body) => {
        payoutSent = body;
        return { id: 1 };
      },
    });

    try {
      render(
        <MemoryRouter>
          <I18nProvider initialLang="en">
            <ThemeProvider initialTheme="light">
              <ToastProvider>
                <AuthProvider apiClientOverride={api}>
                  <AdminCommissionsPage />
                </AuthProvider>
              </ToastProvider>
            </ThemeProvider>
          </I18nProvider>
        </MemoryRouter>,
      );

      await screen.findByText("MegaCorp");
      await user.click(document.querySelector("#wins-tbody input[type='checkbox']") as HTMLElement);
      await user.click(document.getElementById("confirm-wins-btn") as HTMLElement);

      expect(String(confirmMock.mock.lastCall?.[0]).replace(/\s/g, " ")).toBe(
        "Confirm 1 win worth PLN 600.00 in commission? They go to settlement.",
      );

      await user.click(document.querySelector('[data-tab="tab-settle"]') as HTMLElement);
      await waitFor(() => {
        expect(document.getElementById("settlement-tbody")?.textContent).toContain("Katarzyna Lis");
      });
      await user.click(document.querySelector("#settlement-tbody button") as HTMLElement);
      const payBtn = await waitFor(() => {
        const el = document.querySelector("#payout-months button");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      await user.click(payBtn);
      await waitFor(() => expect(payoutSent).toMatchObject({ partner_id: 2, period_key: "2026-12" }));
    } finally {
      window.confirm = origConfirm;
    }
  });
});
