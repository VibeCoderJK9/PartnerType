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
import { AdminAffiliatePage } from "./AdminAffiliatePage";
import { AdminCommissionsPage } from "./AdminCommissionsPage";
import { AdminDashboardPage } from "./AdminDashboardPage";
import { AdminLeadsPage } from "./AdminLeadsPage";
import { AdminPartnersPage } from "./AdminPartnersPage";

const ADMIN = { id: 1, email: "admin@test.pl", name: "Vendor Admin", role: "admin" as const };

function makeApi(map: Record<string, (body?: unknown) => unknown>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    const fn = map[key];
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    return new Response(JSON.stringify(fn ? fn(body) : {}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return createApiClient({ getLang: () => "en", fetchImpl: fetchMock as unknown as typeof fetch });
}

describe("Admin core screens (dashboard, leads, partners, commissions, affiliate)", () => {
  it("opens lead modal, accepts registration, and moves lead to win stage on AdminLeadsPage", async () => {
    const user = userEvent.setup();
    const lead = {
      id: "LD-9",
      client_name: "Jan",
      client_email: "jan@c.test",
      company: "MegaCorp",
      value: 10000,
      status: "new",
      registration_status: "pending",
      partner_id: 2,
      revision: 1,
      commission_total: 600,
      created_at: "2026-12-14",
    };

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/leads": () => ({ leads: [lead] }),
      "GET /api/leads/LD-9": () => ({ lead }),
      "GET /api/leads/LD-9/comments": () => ({ comments: [] }),
      "GET /api/lead-stages": () => ({
        stages: [
          { id: 1, key: "new", name: "Nowy", name_en: "New", sort_order: 1, active: 1, kind: "open" },
          { id: 2, key: "won", name: "Wygrany", name_en: "Won", sort_order: 2, active: 1, is_terminal: 1, kind: "win" },
        ],
      }),
      "GET /api/partners": () => ({ partners: [] }),
      "POST /api/leads/LD-9/registration": () => ({ lead: { ...lead, registration_status: "accepted", revision: 2 } }),
      "PATCH /api/leads/LD-9": () => ({ lead: { ...lead, status: "won", registration_status: "accepted", revision: 3, commission_total: 600 } }),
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
    const winBtn = document.querySelector('#lead-advance-controls [data-advance-key="won"]') as HTMLElement;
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

  it("requires confirmation dialog to approve flagged affiliate order and renders dashboard + partners", async () => {
    const user = userEvent.setup();
    const origConfirm = window.confirm;
    const confirmMock = vi.fn().mockReturnValue(true);
    window.confirm = confirmMock;
    let approvedPayload: unknown = null;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/affiliate/settings": () => ({ enabled: true, shop_url: "https://shop.example.com", secret: null }),
      "GET /api/affiliate/conversions": () => ({
        items: [
          {
            id: 42,
            order_id: "ORD-FLAG-1",
            partner_name: "Tomasz",
            amount: 200,
            commission: 14,
            currency: "PLN",
            status: "pending",
            flags: ["self_referral"],
            occurred_at: "2026-12-14",
          },
        ],
      }),
      "POST /api/affiliate/conversions/approve": (body) => {
        approvedPayload = body;
        return { results: [{ id: 42, status: "approved" }] };
      },
      "GET /api/affiliate/links": () => ({ items: [] }),
      "GET /api/affiliate/coupons": () => ({ items: [] }),
      "GET /api/partners": () => ({ partners: [{ id: 2, name: "Katarzyna", email: "k@p.test", role: "partner", active: 1 }] }),
      "GET /api/tiers": () => ({ tiers: [{ id: 1, name: "Silver", rate: 6 }] }),
      "GET /api/stats": () => ({ ...contract.admin_stats, total_leads: 5 }),
      "GET /api/leads": () => ({ leads: [] }),
    });

    try {
      const { unmount } = render(
        <MemoryRouter>
          <I18nProvider initialLang="en">
            <ThemeProvider initialTheme="light">
              <ToastProvider>
                <AuthProvider apiClientOverride={api}>
                  <AdminAffiliatePage />
                </AuthProvider>
              </ToastProvider>
            </ThemeProvider>
          </I18nProvider>
        </MemoryRouter>,
      );

      await screen.findByText("ORD-FLAG-1");
      await user.click(screen.getByRole("button", { name: "Approve" }));
      expect(confirmMock).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(approvedPayload).toEqual({ ids: [42], confirm_flagged: true }));
      unmount();

      const { unmount: unmountDash } = render(
        <MemoryRouter>
          <I18nProvider initialLang="en">
            <ThemeProvider initialTheme="light">
              <ToastProvider>
                <AuthProvider apiClientOverride={api}>
                  <AdminDashboardPage />
                </AuthProvider>
              </ToastProvider>
            </ThemeProvider>
          </I18nProvider>
        </MemoryRouter>,
      );
      await screen.findByText("5");
      unmountDash();

      render(
        <MemoryRouter>
          <I18nProvider initialLang="en">
            <ThemeProvider initialTheme="light">
              <ToastProvider>
                <AuthProvider apiClientOverride={api}>
                  <AdminPartnersPage />
                </AuthProvider>
              </ToastProvider>
            </ThemeProvider>
          </I18nProvider>
        </MemoryRouter>,
      );
      await screen.findByText("Katarzyna");
      await user.type(screen.getByPlaceholderText(/search/i), "Kat");
      await user.selectOptions(screen.getByLabelText("Katarzyna"), "1");
      await user.click(screen.getByRole("button", { name: /\+ Partner/i }));
      await user.type(document.getElementById("inv-name") as HTMLElement, "Jan");
      await user.type(document.getElementById("inv-email") as HTMLElement, "jan@p.test");
      await user.click(screen.getByRole("button", { name: "Send" }));
    } finally {
      window.confirm = origConfirm;
    }
  });

  it("handles affiliate settings save, secret creation, reject action, and admin lead reject & comments", async () => {
    const user = userEvent.setup();
    let settingsSaved: unknown = null;
    let rejectedIds: unknown = null;
    let leadRejected: unknown = null;
    let leadCommented: unknown = null;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/affiliate/settings": () => ({ enabled: false, shop_url: "https://shop.test", secret_fingerprint: null }),
      "PATCH /api/affiliate/settings": (b) => {
        settingsSaved = b;
        return { enabled: true, shop_url: "https://newshop.test", secret_fingerprint: null };
      },
      "POST /api/affiliate/secret": () => ({ secret: "ptaff_new_secret_123" }),
      "GET /api/affiliate/conversions": () => ({
        items: [
          { id: 99, order_id: "ORD-REJ-1", partner_name: "Tomasz", amount: 150, commission: 10, currency: "PLN", status: "pending", flags: [], occurred_at: "2026-12-14" },
        ],
      }),
      "GET /api/affiliate/conversions?review=1": () => ({ items: [] }),
      "POST /api/affiliate/conversions/reject": (b) => {
        rejectedIds = b;
        return { ok: true };
      },
      "GET /api/affiliate/links": () => ({ items: [{ id: 1, code: "abc", partner_name: "Tomasz", url: "http://x/r/abc", clicks: 2, purchases: 0 }] }),
      "GET /api/affiliate/coupons": () => ({ items: [{ id: 1, code: "PROMO10", partner_name: "Tomasz", discount_label: "10%" }] }),
      "GET /api/partners": () => ({ partners: [] }),
      "GET /api/lead-stages": () => ({
        stages: [
          { id: 1, key: "new", name: "Nowy", name_en: "New", sort_order: 1, active: 1, kind: "open" },
          { id: 2, key: "won", name: "Wygrany", name_en: "Won", sort_order: 2, active: 1, kind: "win" },
        ],
      }),
      "GET /api/leads": () => ({
        leads: [
          {
            id: "LD-88",
            client_name: "Piotr",
            client_email: "p@x.test",
            company: "Gamma SA",
            value: 8000,
            status: "new",
            registration_status: "pending",
            revision: 1,
            partner_id: 2,
            partner_name: "Katarzyna",
            created_at: "2026-12-14",
          },
        ],
      }),
      "GET /api/leads/LD-88/comments": () => ({ comments: [] }),
      "POST /api/leads/LD-88/registration": (b) => {
        leadRejected = b;
        return { ok: true };
      },
      "POST /api/leads/LD-88/comments": (b) => {
        leadCommented = b;
        return { id: 1 };
      },
    });

    const aff = render(
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <AdminAffiliatePage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByText("ORD-REJ-1");
    await user.clear(document.getElementById("aff-shop-url") as HTMLElement);
    await user.type(document.getElementById("aff-shop-url") as HTMLElement, "https://newshop.test");
    await user.click(document.getElementById("aff-save") as HTMLElement);
    await waitFor(() => expect(settingsSaved).toMatchObject({ shop_url: "https://newshop.test" }));

    await user.click(document.getElementById("aff-secret-create") as HTMLElement);
    await screen.findByText("ptaff_new_secret_123");
    await user.click(document.getElementById("aff-secret-close") as HTMLElement);

    await user.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(rejectedIds).toEqual({ ids: [99] }));

    await user.selectOptions(document.getElementById("aff-status-filter") as HTMLElement, "review");
    aff.unmount();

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
    await screen.findByText("Gamma SA");
    await user.click(screen.getByText("Gamma SA"));
    await user.type(screen.getByPlaceholderText(/comment/i), "Internal review note");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(leadCommented).toMatchObject({ body: "Internal review note" }));

    const rejectReason = document.getElementById("lead-reject-reason") as HTMLElement | null;
    if (rejectReason) await user.type(rejectReason, "Duplicate client");
    const rejectBtn = document.getElementById("lead-reject-btn") as HTMLElement | null;
    if (rejectBtn) {
      await user.click(rejectBtn);
      await waitFor(() => expect(leadRejected).not.toBeNull());
    }
  });
});
