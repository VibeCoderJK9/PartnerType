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
import { AdminProfilePage } from "./AdminProfilePage";
import { AdminUsersPage } from "./AdminUsersPage";
import { answer } from "../../test/answer";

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
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>{node}</AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>
  );
}

describe("Admin operations screens (settings, users, profile)", () => {
  it("handles team users CRUD and profile", async () => {
    const user = userEvent.setup();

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

    const u = render(wrap(api, <AdminUsersPage />));
    await screen.findByText("Marek");
    await user.selectOptions(screen.getByLabelText("Role: Marek"), "observer");
    expect(await answer(user)).toContain("Marek");
    await waitFor(() => expect(roleChanged).toBe(true));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Reset sign-in code" }));
    await answer(user);
    await waitFor(() => expect(mfaReset).toBe(true));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await answer(user);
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
  });
});
