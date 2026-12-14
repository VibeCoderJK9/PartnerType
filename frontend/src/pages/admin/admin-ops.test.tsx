import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
import { AdminAnalyticsPage } from "./AdminAnalyticsPage";
import { AdminAuditPage } from "./AdminAuditPage";
import { AdminKnowledgePage } from "./AdminKnowledgePage";
import { AdminProfilePage } from "./AdminProfilePage";
import { AdminSettingsPage } from "./AdminSettingsPage";
import { AdminUsersPage } from "./AdminUsersPage";

const ADMIN = { id: 1, email: "admin@test.pl", name: "Admin", role: "admin" as const };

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

describe("Admin operations screens (analytics, knowledge, settings, webhooks, users, audit, profile)", () => {
  it("manages products and outgoing webhooks lifecycle in AdminSettingsPage", async () => {
    const user = userEvent.setup();
    let webhooks: {
      id: number;
      url: string;
      description: string;
      events: string[];
      enabled: boolean;
      secret_fingerprint: string;
    }[] = [];
    let products: { id: number; name: string; name_en: string; code: string; base_price: number; offered: number; active: number }[] = [];

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/settings": () => ({ company_name: "Demo Co" }),
      "GET /api/branding": () => ({ logo_url: null }),
      "GET /api/products": () => ({ products }),
      "POST /api/products": (body) => {
        const p = body as { name: string; name_en: string; code: string; base_price: number; offered: number };
        products = [...products, { id: 10, ...p, active: 1 }];
        return { id: 10 };
      },
      "GET /api/lead-stages": () => ({ stages: [] }),
      "GET /api/tiers": () => ({ tiers: [] }),
      "GET /api/bonus-defs": () => ({ bonus_defs: [] }),
      "GET /api/lead-fields": () => ({ fields: [] }),
      "GET /api/registration-fields": () => ({ fields: [] }),
      "GET /api/blocks": () => ({ blocks: [] }),
      "GET /api/integrations/settings": () => ({ enabled: false }),
      "GET /api/webhooks": () => ({ endpoints: webhooks }),
      "POST /api/webhooks": (body) => {
        const w = body as { url: string; description: string; events: string[] };
        const ep = { id: 77, ...w, enabled: false, secret_fingerprint: "ptwh_abc" };
        webhooks = [ep];
        return { endpoint: ep, secret: "ptwh_live_secret_12345" };
      },
      "PATCH /api/webhooks/77": (body) => {
        const patch = body as { enabled?: boolean };
        webhooks = webhooks.map((w) => (w.id === 77 ? { ...w, enabled: patch.enabled ?? w.enabled } : w));
        return { endpoint: webhooks[0] };
      },
      "DELETE /api/webhooks/77": () => {
        webhooks = [];
        return { ok: true };
      },
    });

    render(
      <MemoryRouter>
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

    // Products tab
    await user.click(document.querySelector('[data-tab="tab-products"]') as HTMLElement);
    await user.click(document.getElementById("add-product-btn") as HTMLElement);
    await user.type(document.getElementById("p-name") as HTMLElement, "Wdrożenie ERP");
    await user.type(document.getElementById("p-name-en") as HTMLElement, "ERP rollout");
    await user.type(document.getElementById("p-code") as HTMLElement, "ERP-1");
    await user.type(document.getElementById("p-price") as HTMLElement, "10000");
    await user.click(document.getElementById("product-save-btn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("products-tbody")).toHaveTextContent("ERP rollout"));

    // Integrations & Webhooks tab
    await user.click(document.getElementById("integrations-tile") as HTMLElement);
    expect(document.getElementById("tab-integrations")).toHaveClass("active");
    await user.click(document.getElementById("wh-add-btn") as HTMLElement);
    await user.type(document.getElementById("wh-url") as HTMLElement, "https://hooks.example.com/pt");
    await user.type(document.getElementById("wh-description") as HTMLElement, "CRM hook");
    await user.click(document.querySelector('input[name="wh-events"][value="lead.won"]') as HTMLElement);
    await user.click(document.getElementById("wh-save") as HTMLElement);

    await waitFor(() => expect(document.getElementById("wh-secret-value")).toHaveTextContent("ptwh_live_secret_12345"));
    await user.click(document.getElementById("wh-secret-done") as HTMLElement);
    expect(document.getElementById("wh-secret-done")).toBeNull();

    const item = document.querySelector("#wh-list .wh-item") as HTMLElement;
    expect(item).toHaveTextContent("https://hooks.example.com/pt");
    expect(item).toHaveTextContent("Off");

    await user.click(item.querySelector('[data-action="toggle"]') as HTMLElement);
    await waitFor(() => expect(item).toHaveTextContent("On"));

    // Two-click delete
    await user.click(item.querySelector('[data-action="delete"]') as HTMLElement);
    expect(item.querySelector('[data-action="delete"]')).toHaveTextContent("Confirm delete");
    await user.click(item.querySelector('[data-action="delete"]') as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll("#wh-list .wh-item")).toHaveLength(0));
  });

  it("renders analytics charts, knowledge upload, team invite, audit GDPR, and admin profile", async () => {
    const user = userEvent.setup();
    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/stats": () => ({
        active_partners: 4,
        partners_with_leads: 2,
        decided_leads: 4,
        accepted_leads: 3,
        won_leads: 2,
        closed_leads: 4,
        won_value: 20000,
        by_stage: [{ key: "won", name: "Won", count: 2 }],
        top_partners: [{ id: 2, name: "Katarzyna", value: 20000 }],
      }),
      "GET /api/knowledge": () => ({
        documents: [{ id: 1, title: "Partner Guide", filename: "guide.pdf", size_bytes: 4096, created_at: "2026-12-14" }],
        used_bytes: 4096,
        quota_bytes: 10485760,
      }),
      "GET /api/users?scope=team": () => ({
        users: [ADMIN, { id: 5, email: "mgr@test.pl", name: "Marek", role: "manager" }],
      }),
      "POST /api/users/team-invite": () => ({ invite_url: "https://app.test/set-password?token=abc" }),
      "GET /api/audit?page=1&limit=50": () => ({
        entries: [{ id: 1, created_at: "2026-12-14T10:00:00Z", actor_name: "Admin", action: "lead_accept", details: "LD-1" }],
        pages: 1,
      }),
      "GET /api/data-requests/export?user_id=2": () => ({ partner_id: 2, leads: 3 }),
      "GET /api/auth/mfa": () => ({ enabled: true, required: false }),
      "GET /api/integrations/me": () => ({ enabled: false, keys: [], connections: [] }),
    });

    const wrap = (node: React.ReactNode) => (
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>{node}</AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    const a = render(wrap(<AdminAnalyticsPage />));
    await screen.findByText("Katarzyna");
    a.unmount();

    const k = render(wrap(<AdminKnowledgePage />));
    await screen.findByText("Partner Guide");
    k.unmount();

    const u = render(wrap(<AdminUsersPage />));
    await screen.findByText("Marek");
    await user.click(document.getElementById("invite-team-btn") as HTMLElement);
    await user.type(document.getElementById("invite-name") as HTMLElement, "Ewa");
    await user.type(document.getElementById("invite-email") as HTMLElement, "ewa@test.pl");
    await user.click(document.getElementById("invite-submit-btn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("invite-link-box")).toHaveTextContent("set-password?token=abc"));
    u.unmount();

    const au = render(wrap(<AdminAuditPage />));
    await screen.findByText("LD-1");
    await user.type(document.getElementById("gdpr-user-id") as HTMLElement, "2");
    await user.click(screen.getAllByRole("button", { name: "Export" })[0] as HTMLElement);
    await waitFor(() => expect(document.getElementById("gdpr-preview")).toHaveTextContent('"partner_id": 2'));
    au.unmount();

    const pr = render(wrap(<AdminProfilePage />));
    await screen.findByDisplayValue("Admin");
    pr.unmount();
  });
});
