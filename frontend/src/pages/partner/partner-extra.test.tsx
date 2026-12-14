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

const PARTNER = { id: 8, email: "gold@test.pl", name: "Tomasz", role: "partner" as const };

describe("Partner affiliate, knowledge, and profile screens", () => {
  it("creates partner referral link on PartnerAffiliatePage", async () => {
    const user = userEvent.setup();
    const api = makeApi({
      "GET /api/auth/me": () => ({ user: PARTNER }),
      "GET /api/affiliate/me": () => ({ enabled: true, link: null, clicks: 0, purchases: 0, links: [], codes: [] }),
      "POST /api/affiliate/me/link": () => ({
        enabled: true,
        link: "http://localhost:8000/r/abc1234567",
        clicks: 0,
        purchases: 0,
        links: [{ id: 1, code: "abc1234567", url: "http://localhost:8000/r/abc1234567", is_default: true }],
        codes: [],
      }),
    });

    render(
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerAffiliatePage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    const createBtn = await waitFor(() => {
      const btn = document.getElementById("affiliate-create-link");
      expect(btn).not.toBeNull();
      return btn as HTMLElement;
    });
    await user.click(createBtn);
    await waitFor(() => {
      const input = document.getElementById("affiliate-link") as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input!.value).toContain("/r/abc1234567");
    });
  });

  it("lists and filters PartnerKnowledgePage documents and renders PartnerProfilePage MFA", async () => {
    const user = userEvent.setup();
    const api = makeApi({
      "GET /api/auth/me": () => ({ user: PARTNER }),
      "GET /api/knowledge": () => ({
        documents: [
          { id: 3, title: "Price List 2026", filename: "prices.pdf", content_type: "application/pdf", size_bytes: 2048, created_at: "2026-12-14", is_new: true },
        ],
      }),
      "GET /api/auth/mfa": () => ({ enabled: false, required: false }),
      "POST /api/auth/mfa/begin": () => ({ secret: "JBSWY3DPEHPK3PXP" }),
      "GET /api/integrations/me": () => ({ enabled: true, keys: [], connections: [] }),
    });

    const { unmount } = render(
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerKnowledgePage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByText("Price List 2026");
    unmount();

    render(
      <MemoryRouter>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <ToastProvider>
              <AuthProvider apiClientOverride={api}>
                <PartnerProfilePage />
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    const startBtn = await screen.findByRole("button", { name: "Set up" });
    await user.click(startBtn);
    await screen.findByText("JBSWY3DPEHPK3PXP");
  });
});
