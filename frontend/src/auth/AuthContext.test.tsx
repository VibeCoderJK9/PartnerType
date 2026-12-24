import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../api/client";
import { I18nProvider } from "../i18n";
import {
  AuthProvider,
  canAccessAdminSection,
  safePostLoginTarget,
  useAuth,
} from "./AuthContext";

function AuthProbe() {
  const { user, loading, login, logout } = useAuth();
  if (loading) return <div>loading</div>;
  return (
    <div>
      <span data-testid="user">{user ? `${user.name}:${user.role}` : "anon"}</span>
      <button onClick={() => void login("partner", "p@example.test", "secret")}>Sign in</button>
      <button onClick={() => void logout()}>Sign out</button>
    </div>
  );
}

describe("AuthProvider and role guards", () => {
  it("enforces admin/manager/observer/partner navigation scopes", () => {
    expect(canAccessAdminSection("audit", "admin")).toBe(true);
    expect(canAccessAdminSection("users", "admin")).toBe(true);

    expect(canAccessAdminSection("leads", "manager")).toBe(true);
    expect(canAccessAdminSection("settings", "manager")).toBe(true);
    expect(canAccessAdminSection("audit", "manager")).toBe(false);
    expect(canAccessAdminSection("users", "manager")).toBe(false);

    expect(canAccessAdminSection("leads", "observer")).toBe(true);
    expect(canAccessAdminSection("knowledge", "observer")).toBe(true);
    expect(canAccessAdminSection("profile", "observer")).toBe(true);
    expect(canAccessAdminSection("settings", "observer")).toBe(false);
    expect(canAccessAdminSection("commissions", "observer")).toBe(false);

    expect(canAccessAdminSection("leads", "partner")).toBe(false);
  });

  it("blocks open redirects in post-login oauth parameters", () => {
    const validReq = "a".repeat(40);
    expect(safePostLoginTarget("partner", validReq)).toBe(`/oauth/consent?req=${validReq}`);
    expect(safePostLoginTarget("partner", "https://evil.example")).toBe("/partner/dashboard");
    expect(safePostLoginTarget("admin", "../evil")).toBe("/admin/dashboard");
    expect(safePostLoginTarget("observer", null)).toBe("/admin/leads");
  });

  it("rehydrates session from /api/auth/me and clears state on logout", async () => {
    const userActor = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/me") {
        return new Response(
          JSON.stringify({ user: { id: 7, email: "admin@test.pl", name: "Ada", role: "admin" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/api/auth/logout") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    });

    const api = createApiClient({
      getLang: () => "en",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    render(
      <I18nProvider initialLang="en">
        <AuthProvider apiClientOverride={api}>
          <AuthProbe />
        </AuthProvider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("user")).toHaveTextContent("Ada:admin");
    });

    await userActor.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(screen.getByTestId("user")).toHaveTextContent("anon");
    });
  });
});
