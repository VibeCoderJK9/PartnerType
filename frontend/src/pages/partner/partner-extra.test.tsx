import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
import { PartnerAffiliatePage } from "./PartnerAffiliatePage";
import { PartnerKnowledgePage } from "./PartnerKnowledgePage";
import { PartnerProfilePage } from "./PartnerProfilePage";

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

const PARTNER = { id: 8, email: "gold@test.pl", name: "Tomasz", company: "Wave", phone: "123", role: "partner" as const };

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

describe("Partner affiliate, knowledge, and profile screens", () => {
  it("creates referral link, creates & revokes named link, renders orders and disabled state on PartnerAffiliatePage", async () => {
    const user = userEvent.setup();
    const origConfirm = window.confirm;
    window.confirm = vi.fn().mockReturnValue(true);
    let namedCreated: unknown = null;
    let revoked = false;
    let currentLinks = [
      { id: 2, name: "Newsletter", code: "news123", url: "http://localhost:8000/r/news123", active: 1, clicks: 4, purchases: 1 },
    ];

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: PARTNER }),
      "GET /api/affiliate/me": () => ({
        enabled: true,
        link: null,
        clicks: 4,
        purchases: 1,
        pending_commission: 50,
        approved_commission: 120,
        links: currentLinks,
        codes: [{ id: 1, code: "TOMASZ10", discount_label: "10%" }],
        orders: [{ id: 1, order_id: "ORD-100", occurred_at: "2026-12-14", amount: 500, commission: 35, status: "approved" }],
      }),
      "POST /api/affiliate/me/link": () => ({
        enabled: true,
        link: { url: "http://localhost:8000/r/abc1234567", code: "abc1234567" },
        clicks: 4,
        purchases: 1,
        links: currentLinks,
        codes: [{ id: 1, code: "TOMASZ10", discount_label: "10%" }],
        orders: [{ id: 1, order_id: "ORD-100", occurred_at: "2026-12-14", amount: 500, commission: 35, status: "approved" }],
      }),
      "POST /api/affiliate/me/links": (body) => {
        namedCreated = body;
        return { id: 3 };
      },
      "POST /api/affiliate/me/links/2/revoke": () => {
        revoked = true;
        currentLinks = [];
        return { ok: true };
      },
    });

    try {
      const { unmount } = render(wrap(api, <PartnerAffiliatePage />));
      const createBtn = await waitFor(() => {
        const btn = document.getElementById("affiliate-create-link");
        expect(btn).not.toBeNull();
        return btn as HTMLElement;
      });
      await user.click(createBtn);
      await waitFor(() => {
        const input = document.getElementById("affiliate-link") as HTMLInputElement | null;
        expect(input?.value).toContain("/r/abc1234567");
      });
      expect(screen.getByText("ORD-100")).toBeInTheDocument();

      await user.type(document.getElementById("partner-link-name") as HTMLElement, "Blog");
      await user.type(document.getElementById("partner-link-page") as HTMLElement, "/pricing");
      await user.click(document.querySelector('#affiliate-links-card button[type="submit"]') as HTMLElement);
      await waitFor(() => expect(namedCreated).toEqual({ name: "Blog", landing_path: "/pricing" }));

      await user.click(screen.getByRole("button", { name: "Switch off" }));
      await waitFor(() => expect(revoked).toBe(true));
      unmount();

      const offApi = makeApi({
        "GET /api/auth/me": () => ({ user: PARTNER }),
        "GET /api/affiliate/me": () => ({ enabled: false }),
      });
      render(wrap(offApi, <PartnerAffiliatePage />));
      await waitFor(() => expect(document.getElementById("affiliate-card")).toBeNull());
      expect(document.querySelector(".card p")?.textContent?.length).toBeGreaterThan(5);
    } finally {
      window.confirm = origConfirm;
    }
  });

  it("filters PartnerKnowledgePage and executes full profile, password, MFA, and API keys lifecycle", async () => {
    const user = userEvent.setup();
    let profileSaved: unknown = null;
    let passwordChanged = false;
    let mfaEnabled = false;
    let keyDeleted = false;
    let connDeleted = false;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: PARTNER }),
      "GET /api/knowledge": () => ({
        documents: [
          { id: 3, title: "Price List 2026", filename: "prices.pdf", content_type: "application/pdf", size_bytes: 2048, created_at: "2026-12-14", is_new: true },
          { id: 4, title: "Brand Guide", filename: "brand.pdf", content_type: "application/pdf", size_bytes: 2048000, created_at: "2026-12-14", is_new: false },
        ],
      }),
      "PATCH /api/users/8": (b) => {
        profileSaved = b;
        return { ok: true };
      },
      "POST /api/users/8/password": () => {
        passwordChanged = true;
        return { ok: true };
      },
      "GET /api/auth/mfa": () => ({ enabled: mfaEnabled, required: false }),
      "POST /api/auth/mfa/begin": () => ({ secret: "JBSWY3DPEHPK3PXP" }),
      "POST /api/auth/mfa/confirm": () => {
        mfaEnabled = true;
        return { backup_codes: ["ABCD-1234"] };
      },
      "POST /api/auth/mfa/disable": () => {
        mfaEnabled = false;
        return { ok: true };
      },
      "GET /api/integrations/me": () => ({
        enabled: true,
        keys: [{ id: 11, name: "Zapier", prefix: "ptk_123", created_at: "2026-12-01" }],
        connections: [{ id: 22, client_name: "Claude Desktop", created_at: "2026-12-01" }],
      }),
      "POST /api/integrations/keys": () => ({ key: "ptk_secret_token" }),
      "DELETE /api/integrations/keys/11": () => {
        keyDeleted = true;
        return { ok: true };
      },
      "DELETE /api/integrations/connections/22": () => {
        connDeleted = true;
        return { ok: true };
      },
    });

    const { unmount } = render(wrap(api, <PartnerKnowledgePage />));
    await screen.findByText("Price List 2026");
    await user.type(screen.getByPlaceholderText(/search/i), "Brand");
    expect(screen.queryByText("Price List 2026")).toBeNull();
    expect(screen.getByText("Brand Guide")).toBeInTheDocument();
    unmount();

    render(wrap(api, <PartnerProfilePage />));
    await screen.findByDisplayValue("Tomasz");

    await user.clear(document.getElementById("prof-company") as HTMLElement);
    await user.type(document.getElementById("prof-company") as HTMLElement, "Wave Updated");
    await user.click(screen.getAllByRole("button", { name: "Save" })[0] as HTMLElement);
    await waitFor(() => expect(profileSaved).toMatchObject({ company: "Wave Updated" }));

    await user.type(document.getElementById("prof-cur-pw") as HTMLElement, "OldPass123!");
    await user.type(document.getElementById("prof-new-pw") as HTMLElement, "NewPass123!");
    await user.click(screen.getAllByRole("button", { name: "Save" })[1] as HTMLElement);
    await waitFor(() => expect(passwordChanged).toBe(true));

    await user.click(screen.getByRole("button", { name: /set up|turn on|enable|start/i }));
    await screen.findByText("JBSWY3DPEHPK3PXP");
    await user.type(screen.getByPlaceholderText(/Code from the app/i), "123456");
    await user.click(screen.getByRole("button", { name: /confirm|turn on/i }));
    await screen.findByText("ABCD-1234");

    await user.type(screen.getByPlaceholderText(/Code from the app/i), "654321");
    await user.click(screen.getByRole("button", { name: /turn off|disable/i }));
    await waitFor(() => expect(mfaEnabled).toBe(false));

    await user.type(screen.getByPlaceholderText("Key name"), "BI Sync");
    await user.click(screen.getByRole("button", { name: "+ API key" }));
    await screen.findByText("ptk_secret_token");

    const revokeButtons = screen.getAllByRole("button", { name: /switch off|revoke/i });
    await user.click(revokeButtons[0] as HTMLElement);
    await waitFor(() => expect(keyDeleted).toBe(true));
    await user.click(revokeButtons[1] as HTMLElement);
    await waitFor(() => expect(connDeleted).toBe(true));
  });
});
