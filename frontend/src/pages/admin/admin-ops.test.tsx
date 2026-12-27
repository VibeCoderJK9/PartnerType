import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import leadInbox from "../../../../api/tests/contracts/lead_inbox.json";
import operations from "../../../../api/tests/contracts/operations_screens.json";
import settingsContract from "../../../../api/tests/contracts/settings_screen.json";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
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

describe("Admin operations screens (settings, users, profile)", () => {
  it("manages all settings tabs, products CRUD and plugins", async () => {
    const user = userEvent.setup();
    let products: { id: number; name: string; name_en: string; code: string; base_price: number; offered: number; active: number }[] = [];
    let settingsPatched: unknown[] = [];
    let stageAdded = false;
    let blockRan = false;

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
      "GET /api/integrations/settings": () => operations.integrations,
      "GET /api/lead-inbox": () => leadInbox.status,
      "GET /api/webhooks": () => operations.webhooks,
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
    await user.click(screen.getByRole("button", { name: "Hide ERP rollout from partners" }));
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
  });

  it("handles team users CRUD and profile", async () => {
    const user = userEvent.setup();
    const origConfirm = window.confirm;
    window.confirm = vi.fn().mockReturnValue(true);

    let roleChanged = false;
    let mfaReset = false;
    let memberDeleted = false;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: ADMIN }),
      [`GET /api/users/${ADMIN.id}`]: () => ({ user: ADMIN }),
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
      "GET /api/auth/mfa": () => ({ enabled: true, required: false }),
      "GET /api/integrations/me": () => operations.integrations_me,
    });

    try {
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

      const pr = render(wrap(api, <AdminProfilePage />));
      await screen.findByDisplayValue("Admin");
      pr.unmount();
    } finally {
      window.confirm = origConfirm;
    }
  });
});
