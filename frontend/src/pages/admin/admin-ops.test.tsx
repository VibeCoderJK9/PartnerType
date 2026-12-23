import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import contract from "../../../../api/tests/contracts/panel_figures.json";
import settingsContract from "../../../../api/tests/contracts/settings_screen.json";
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

function wrap(api: ReturnType<typeof createApiClient>, node: React.ReactNode) {
  return (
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
}

describe("Admin operations screens (analytics, knowledge, settings, webhooks, users, audit, profile)", () => {
  it("manages all settings tabs, products CRUD, plugins, and full outgoing webhooks lifecycle", async () => {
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
    let settingsPatched: unknown[] = [];
    let stageAdded = false;
    let blockRan = false;
    let resendCalled = false;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/settings": () => ({ settings: settingsContract.settings }),
      "PATCH /api/settings": (b) => {
        settingsPatched.push(b);
        return { settings: { ...settingsContract.settings, ...(b as object) } };
      },
      "GET /api/branding": () => settingsContract.branding,
      "DELETE /api/branding/logo": () => ({ ...settingsContract.branding, logo_version: null }),
      "GET /api/products": () => ({ products }),
      "POST /api/products": (body) => {
        const p = body as { name: string; name_en: string; code: string; base_price: number; offered: number };
        products = [...products, { id: 10, ...p, active: 1 }];
        return { id: 10 };
      },
      "PATCH /api/products/10": (body) => {
        products = products.map((p) => (p.id === 10 ? { ...p, ...(body as object) } : p));
        return { ok: true };
      },
      "DELETE /api/products/10": () => {
        products = [];
        return { ok: true };
      },
      "GET /api/lead-stages": () => ({ stages: [settingsContract.stage] }),
      "POST /api/lead-stages": () => {
        stageAdded = true;
        return { id: 2 };
      },
      "GET /api/tiers": () => ({ tiers: [settingsContract.tier] }),
      "GET /api/bonus-defs": () => ({ bonuses: [settingsContract.bonus] }),
      "GET /api/lead-fields": () => ({ fields: [settingsContract.lead_field] }),
      "GET /api/registration-fields": () => ({ fields: [settingsContract.registration_field] }),
      "GET /api/blocks": () => ({ blocks: [settingsContract.block] }),
      "PATCH /api/blocks/inactive_partner": () => ({ ok: true }),
      "POST /api/blocks/inactive_partner/run": () => {
        blockRan = true;
        return settingsContract.block_run;
      },
      "GET /api/integrations/settings": () => ({ enabled: false }),
      "PATCH /api/integrations/settings": () => ({ enabled: true }),
      "GET /api/webhooks": () => ({ endpoints: webhooks }),
      "POST /api/webhooks": (body) => {
        const w = body as { url: string; description: string; events: string[] };
        const ep = { id: 77, ...w, enabled: false, secret_fingerprint: "ptwh_abc" };
        webhooks = [ep];
        return { endpoint: ep, secret: "ptwh_live_secret_12345" };
      },
      "PATCH /api/webhooks/77": (body) => {
        const patch = body as Partial<(typeof webhooks)[number]>;
        webhooks = webhooks.map((w) => (w.id === 77 ? { ...w, ...patch } : w));
        return { endpoint: webhooks[0] };
      },
      "POST /api/webhooks/77/test": () => ({ delivered: true, status: 200 }),
      "POST /api/webhooks/77/secret": () => ({ secret: "ptwh_rotated_999", secret_fingerprint: "ptwh_rot" }),
      "GET /api/webhooks/77/deliveries?limit=50": () => ({
        deliveries: [{ id: 501, event_type: "lead.won", status: "failed", last_status: 500, created_at: "2026-12-14" }],
      }),
      "POST /api/webhooks/deliveries/501/resend": () => {
        resendCalled = true;
        return { ok: true };
      },
      "DELETE /api/webhooks/77": () => {
        webhooks = [];
        return { ok: true };
      },
    });

    render(wrap(api, <AdminSettingsPage />));

    // General & branding & queueing
    await screen.findByDisplayValue("Demo Co");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await user.click(await screen.findByRole("button", { name: "Remove logo" }));
    await user.click(document.querySelector('[data-tab="tab-duplicates"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Save queueing" }));
    await waitFor(() => expect(settingsPatched.length).toBeGreaterThanOrEqual(2));

    // Products CRUD
    await user.click(document.querySelector('[data-tab="tab-products"]') as HTMLElement);
    await user.click(document.getElementById("add-product-btn") as HTMLElement);
    await user.type(document.getElementById("p-name") as HTMLElement, "Wdrożenie ERP");
    await user.type(document.getElementById("p-name-en") as HTMLElement, "ERP rollout");
    await user.type(document.getElementById("p-code") as HTMLElement, "ERP-1");
    await user.type(document.getElementById("p-price") as HTMLElement, "10000");
    await user.click(document.getElementById("product-save-btn") as HTMLElement);
    await waitFor(() => expect(document.getElementById("products-tbody")).toHaveTextContent("ERP rollout"));
    await user.click(screen.getByRole("button", { name: "Yes" }));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(document.getElementById("product-save-btn") as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(products).toHaveLength(0));

    // Stages, Tiers, Fields, Blocks tabs
    await user.click(document.querySelector('[data-tab="tab-stages"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Add stage" }));
    await user.type(document.getElementById("new-stage-name") as HTMLElement, "Demo{Enter}");
    await waitFor(() => expect(stageAdded).toBe(true));

    await user.click(document.querySelector('[data-tab="tab-tiers"]') as HTMLElement);
    await screen.findByDisplayValue("Srebro");
    await user.click(document.querySelector('[data-tab="tab-fields"]') as HTMLElement);
    await screen.findByDisplayValue("Budżet");
    await user.click(document.querySelector('[data-tab="tab-blocks"]') as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(blockRan).toBe(true));

    // Integrations & Webhooks lifecycle (create, secret, toggle, test, history+resend, edit, rotate, delete)
    await user.click(document.getElementById("integrations-tile") as HTMLElement);
    expect(document.getElementById("tab-integrations")).toHaveClass("active");
    await user.click(document.getElementById("wh-add-btn") as HTMLElement);
    await user.type(document.getElementById("wh-url") as HTMLElement, "https://hooks.example.com/pt");
    await user.type(document.getElementById("wh-description") as HTMLElement, "CRM hook");
    await user.click(document.getElementById("wh-save") as HTMLElement);
    await screen.findByText("Select at least one event.");
    await user.click(document.querySelector('input[name="wh-events"][value="lead.won"]') as HTMLElement);
    await user.click(document.getElementById("wh-save") as HTMLElement);

    await waitFor(() => expect(document.getElementById("wh-secret-value")).toHaveTextContent("ptwh_live_secret_12345"));
    await user.click(document.getElementById("wh-secret-done") as HTMLElement);
    expect(document.getElementById("wh-secret-done")).toBeNull();

    const item = document.querySelector("#wh-list .wh-item") as HTMLElement;
    await user.click(item.querySelector('[data-action="toggle"]') as HTMLElement);
    await waitFor(() => expect(item).toHaveTextContent("On"));

    await user.click(item.querySelector('[data-action="test"]') as HTMLElement);
    await screen.findByText(/Test delivered/i);

    await user.click(item.querySelector('[data-action="history"]') as HTMLElement);
    await screen.findByText("500");
    await user.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(resendCalled).toBe(true));

    await user.click(item.querySelector('[data-action="edit"]') as HTMLElement);
    await user.click(document.getElementById("wh-save") as HTMLElement);

    await user.click(item.querySelector('[data-action="rotate"]') as HTMLElement);
    await user.click(item.querySelector('[data-action="rotate"]') as HTMLElement);
    await waitFor(() => expect(document.getElementById("wh-secret-value")).toHaveTextContent("ptwh_rotated_999"));
    await user.click(document.getElementById("wh-secret-done") as HTMLElement);

    await user.click(item.querySelector('[data-action="delete"]') as HTMLElement);
    expect(item.querySelector('[data-action="delete"]')).toHaveTextContent("Confirm delete");
    await user.click(item.querySelector('[data-action="delete"]') as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll("#wh-list .wh-item")).toHaveLength(0));
  });

  it("handles analytics, knowledge CRUD, team users CRUD, audit pagination & GDPR, and profile", async () => {
    const user = userEvent.setup();
    const origConfirm = window.confirm;
    window.confirm = vi.fn().mockReturnValue(true);

    let docs = [{ id: 1, title: "Partner Guide", description: "Intro", filename: "guide.pdf", size_bytes: 4096, created_at: "2026-12-14" }];
    let roleChanged = false;
    let mfaReset = false;
    let memberDeleted = false;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      "GET /api/stats": () => contract.admin_stats,
      "GET /api/knowledge": () => ({ documents: docs, used_bytes: 4096, quota_bytes: 10485760 }),
      "PATCH /api/knowledge/1": (b) => {
        docs = docs.map((d) => (d.id === 1 ? { ...d, ...(b as object) } : d));
        return { ok: true };
      },
      "DELETE /api/knowledge/1": () => {
        docs = [];
        return { ok: true };
      },
      "GET /api/users?scope=team": () => ({
        users: [ADMIN, { id: 5, email: "mgr@test.pl", name: "Marek", role: "manager" }],
      }),
      "POST /api/users/team-invite": () => ({ invite_url: "https://app.test/set-password?token=abc" }),
      "PATCH /api/users/5": () => {
        roleChanged = true;
        return { ok: true };
      },
      "POST /api/users/5/mfa/reset": () => {
        mfaReset = true;
        return { ok: true };
      },
      "DELETE /api/users/5": () => {
        memberDeleted = true;
        return { ok: true };
      },
      "GET /api/audit?page=1&limit=50": () => ({
        entries: [{ id: 1, created_at: "2026-12-14T10:00:00Z", actor_name: "Admin", action: "lead_accept", details: "LD-1" }],
        pages: 2,
      }),
      "GET /api/audit?page=2&limit=50": () => ({ entries: [], pages: 2 }),
      "GET /api/data-requests/export?user_id=2": () => ({ partner_id: 2, leads: 3 }),
      "POST /api/data-requests/erase/preview": () => ({ user_id: 2, deletable: true }),
      "GET /api/auth/mfa": () => ({ enabled: true, required: false }),
      "GET /api/integrations/me": () => ({ enabled: false, keys: [], connections: [] }),
    });

    try {
      const a = render(wrap(api, <AdminAnalyticsPage />));
      await screen.findByText("Katarzyna Lis");
      a.unmount();

      const k = render(wrap(api, <AdminKnowledgePage />));
      await screen.findByText("Partner Guide");
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.clear(document.getElementById("kb-title") as HTMLElement);
      await user.type(document.getElementById("kb-title") as HTMLElement, "Guide v2");
      await user.click(document.getElementById("kb-save-btn") as HTMLElement);
      await screen.findByText("Guide v2");
      await user.click(screen.getByRole("button", { name: "Delete" }));
      await user.click(document.getElementById("kb-delete-confirm-btn") as HTMLElement);
      await waitFor(() => expect(docs).toHaveLength(0));
      k.unmount();

      const u = render(wrap(api, <AdminUsersPage />));
      await screen.findByText("Marek");
      await user.selectOptions(screen.getByLabelText("Role: Marek"), "observer");
      await waitFor(() => expect(roleChanged).toBe(true));
      await user.click(screen.getByRole("button", { name: "Reset login code" }));
      await waitFor(() => expect(mfaReset).toBe(true));
      await user.click(screen.getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(memberDeleted).toBe(true));
      await user.click(document.getElementById("invite-team-btn") as HTMLElement);
      await user.type(document.getElementById("invite-name") as HTMLElement, "Ewa");
      await user.type(document.getElementById("invite-email") as HTMLElement, "ewa@test.pl");
      await user.click(document.getElementById("invite-submit-btn") as HTMLElement);
      await waitFor(() => expect(document.getElementById("invite-link")).toHaveValue("https://app.test/set-password?token=abc"));
      u.unmount();

      const au = render(wrap(api, <AdminAuditPage />));
      await screen.findByText("LD-1");
      await user.click(screen.getByRole("button", { name: "Next" }));
      await user.type(document.getElementById("gdpr-user-id") as HTMLElement, "2");
      await user.click(screen.getAllByRole("button", { name: "Export" })[0] as HTMLElement);
      await waitFor(() => expect(document.getElementById("gdpr-preview")).toHaveTextContent('"partner_id": 2'));
      await user.click(screen.getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(document.getElementById("gdpr-preview")).toHaveTextContent('"deletable": true'));
      au.unmount();

      const pr = render(wrap(api, <AdminProfilePage />));
      await screen.findByDisplayValue("Admin");
      pr.unmount();
    } finally {
      window.confirm = origConfirm;
    }
  });
});
