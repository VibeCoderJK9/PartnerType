import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../api/tests/contracts/panel_figures.json";
import { App } from "./App";

describe("App SPA router and role guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, "", "/");
  });

  it("renders login screen at / when unauthenticated and redirects protected routes to /", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    window.history.pushState({}, "", "/admin/leads");
    render(<App />);
    await waitFor(() => expect(document.getElementById("auth-form")).not.toBeNull());
  });

  it("redirects partner visiting an admin URL to /partner/dashboard", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) {
        return new Response(
          JSON.stringify({ user: { id: 8, email: "p@test.pl", name: "Partner", role: "partner" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ leads: [], stages: [], notifications: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    window.history.pushState({}, "", "/admin/settings");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/partner/dashboard"));
    await waitFor(() => expect(document.getElementById("sidebar-user-name")).toHaveTextContent("Partner"));
  });

  it("redirects admin visiting a partner URL to /admin/dashboard", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) {
        return new Response(
          JSON.stringify({ user: { id: 1, email: "a@test.pl", name: "Vendor", role: "admin" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ leads: [], stages: [], notifications: [], ...contract.admin_stats }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    window.history.pushState({}, "", "/partner/leads");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/admin/dashboard"));
    expect(await screen.findByText("Vendor")).toBeInTheDocument();
  });
});
