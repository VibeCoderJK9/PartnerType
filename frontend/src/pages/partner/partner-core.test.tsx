import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
import { PartnerDashboardPage } from "./PartnerDashboardPage";
import { PartnerEarningsPage } from "./PartnerEarningsPage";
import { PartnerLeadsPage } from "./PartnerLeadsPage";
import { PartnerNewLeadPage } from "./PartnerNewLeadPage";

function makeApi(map: Record<string, (body?: unknown) => { status?: number; data: unknown }>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    const fn = map[key];
    if (!fn) return new Response(JSON.stringify({}), { status: 200 });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const res = fn(body);
    return new Response(JSON.stringify(res.data), {
      status: res.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return createApiClient({ getLang: () => "en", fetchImpl: fetchMock as unknown as typeof fetch });
}

const PARTNER = { id: 5, email: "p@test.pl", name: "Katarzyna Lis", role: "partner" as const };

describe("Partner core screens (dashboard, leads, new lead, earnings)", () => {
  it("submits a new lead, preserves values on error, and navigates to /partner/leads on success", async () => {
    const user = userEvent.setup();
    let failOnce = true;
    const createdLeads: unknown[] = [];

    const api = makeApi({
      "GET /api/auth/me": () => ({ data: { user: PARTNER } }),
      "GET /api/products": () => ({
        data: { products: [{ id: 1, name: "Wdrożenie ERP", name_en: "ERP rollout", active: 1, offered: 1, price: 10000 }] },
      }),
      "GET /api/lead-fields": () => ({ data: { fields: [] } }),
      "POST /api/leads/precheck": () => ({ data: { duplicate: false } }),
      "POST /api/leads": (body) => {
        if (failOnce) {
          failOnce = false;
          return { status: 500, data: { error: "Temporary failure" } };
        }
        createdLeads.push(body);
        return { status: 201, data: { id: "LD-101" } };
      },
      "GET /api/leads": () => ({
        data: {
          leads: [
            {
              id: "LD-101",
              client_name: "Jan Test",
              client_email: "jan@client.test",
              company: "Acme Cloud",
              value: 10000,
              status: "new",
              partner_id: 5,
              created_at: "2026-12-14",
            },
          ],
        },
      }),
      "GET /api/lead-stages": () => ({
        data: { stages: [{ id: 1, key: "new", name: "Nowy", name_en: "New", sort_order: 1, active: 1 }] },
      }),
    });

    render(
      <MemoryRouter initialEntries={["/partner/new-lead"]}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <Routes>
                  <Route path="/partner/new-lead" element={<PartnerNewLeadPage />} />
                  <Route path="/partner/leads" element={<PartnerLeadsPage />} />
                </Routes>
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    const productSel = document.getElementById("lead-product") as HTMLSelectElement;
    await waitFor(() => expect(productSel.options.length).toBeGreaterThan(1));

    await user.type(document.getElementById("lead-client-name") as HTMLElement, "Jan Test");
    await user.type(document.getElementById("lead-company") as HTMLElement, "Acme Cloud");
    await user.type(document.getElementById("lead-email") as HTMLElement, "jan@client.test");
    await user.selectOptions(productSel, "1");
    await user.clear(document.getElementById("lead-value") as HTMLElement);
    await user.type(document.getElementById("lead-value") as HTMLElement, "10000");

    // First click fails (500) -> data preserved.
    await user.click(document.getElementById("submit-lead-btn") as HTMLElement);
    await screen.findByText("Temporary failure");
    expect((document.getElementById("lead-company") as HTMLInputElement).value).toBe("Acme Cloud");

    // Second click succeeds -> toast + navigates to PartnerLeadsPage showing Acme Cloud.
    await user.click(document.getElementById("submit-lead-btn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("leads-tbody")).toHaveTextContent("Acme Cloud"));
    expect(createdLeads).toHaveLength(1);
  });

  it("renders PartnerDashboardPage and PartnerEarningsPage", async () => {
    const api = makeApi({
      "GET /api/auth/me": () => ({ data: { user: PARTNER } }),
      "GET /api/stats": () => ({ data: { total_leads: 3, won_leads: 1, total_value: 20000, total_commission: 1200 } }),
      "GET /api/leads": () => ({ data: { leads: [] } }),
      "GET /api/partner-bonuses/5": () => ({ data: { partner: { effective_rate: 6 } } }),
      "GET /api/my-earnings": () => ({
        data: { totals: { paid: 600, outstanding: 600, pending_confirmation: 0 }, payouts: [], currency: "PLN" },
      }),
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/partner/dashboard"]}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerDashboardPage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByText("3");
    unmount();

    render(
      <MemoryRouter initialEntries={["/partner/earnings"]}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerEarningsPage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.getElementById("earnings-content")?.querySelector(".spinner")).toBeNull());
    expect(document.querySelector(".page-title")).toBeTruthy();
    expect(screen.getByText("6%")).toBeInTheDocument();
  });

  it("opens lead modal, edits lead details, and posts a comment on PartnerLeadsPage", async () => {
    const user = userEvent.setup();
    let patched: unknown = null;
    let commentSent: unknown = null;
    let comments = [{ id: 1, author_name: "Admin", body: "Initial check", created_at: "2026-12-14" }];
    const api = makeApi({
      "GET /api/auth/me": () => ({ data: { user: PARTNER } }),
      "GET /api/lead-stages": () => ({
        data: { stages: [{ id: 1, key: "new", name: "Nowy", name_en: "New", sort_order: 1, active: 1 }] },
      }),
      "GET /api/leads": () => ({
        data: {
          leads: [
            {
              id: "LD-55",
              client_name: "Anna Nowak",
              client_email: "anna@beta.test",
              company: "Beta Corp",
              value: 5000,
              status: "new",
              notes: "Original note",
              partner_id: 5,
              created_at: "2026-12-14",
            },
          ],
        },
      }),
      "GET /api/leads/LD-55/comments": () => ({ data: { comments } }),
      "PATCH /api/leads/LD-55": (b) => {
        patched = b;
        return { data: { ok: true } };
      },
      "POST /api/leads/LD-55/comments": (b) => {
        commentSent = b;
        comments = [...comments, { id: 2, author_name: "Katarzyna Lis", body: "Follow up", created_at: "2026-12-14" }];
        return { data: { id: 2 } };
      },
    });

    render(
      <MemoryRouter initialEntries={["/partner/leads"]}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerLeadsPage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Beta Corp");
    await user.type(screen.getByPlaceholderText(/search/i), "Beta");
    await user.click(screen.getByText("Beta Corp"));
    await screen.findByText("Initial check");

    const notesInput = document.getElementById("partner-lead-notes") as HTMLTextAreaElement | null;
    if (notesInput) {
      await user.clear(notesInput);
      await user.type(notesInput, "Updated note");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(patched).not.toBeNull());
    }

    const commentBox = screen.getByPlaceholderText(/comment/i);
    await user.type(commentBox, "Follow up");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(commentSent).toMatchObject({ body: "Follow up" }));
  });
});
