import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import operations from "../../../../api/tests/contracts/operations_screens.json";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { AskProvider } from "../../components/Ask";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme/ThemeContext";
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
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>{node}</AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>
  );
}

describe("Partner profile screen", () => {
  it("saves the profile", async () => {
    const user = userEvent.setup();
    let profileSaved: unknown = null;

    const api = makeApi({
      "GET /api/auth/me": () => ({ user: PARTNER }),
      "GET /api/users/8": () => ({ user: PARTNER }),
      "PATCH /api/users/8": (b) => {
        profileSaved = b;
        return { ok: true };
      },
      "GET /api/auth/mfa": () => ({ enabled: false, required: false, backup_codes_left: 0 }),
      "GET /api/integrations/me": () => operations.integrations_me,
    });

    render(wrap(api, <PartnerProfilePage />));
    await screen.findByDisplayValue("Tomasz");

    await user.clear(document.getElementById("prof-company") as HTMLElement);
    await user.type(document.getElementById("prof-company") as HTMLElement, "Wave Updated");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(profileSaved).toMatchObject({ company: "Wave Updated" }));
  });
});
