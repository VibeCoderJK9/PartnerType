import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import operations from "../../../../api/tests/contracts/operations_screens.json";
import { createApiClient } from "../../api/client";
import { AuthProvider } from "../../auth/AuthContext";
import { AskProvider } from "../../components/Ask";
import { ToastProvider } from "../../components/Toast";
import { I18nProvider } from "../../i18n";
import { LoginPage } from "./LoginPage";
import { OAuthConsentPage } from "./OAuthConsentPage";
import { RegisterPage } from "./RegisterPage";
import { SetPasswordPage } from "./SetPasswordPage";

function buildApi(routes: Record<string, (body?: unknown) => { status?: number; data: unknown }>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || "GET"} ${String(input)}`;
    const handler = routes[key];
    if (!handler) {
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const res = handler(body);
    return new Response(JSON.stringify(res.data), {
      status: res.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return {
    api: createApiClient({ getLang: () => "en", fetchImpl: fetchMock as unknown as typeof fetch }),
    fetchMock,
  };
}

describe("Auth, registration, password reset, and OAuth consent pages", () => {
  it("signs in through partner door and navigates to /partner/dashboard", async () => {
    const user = userEvent.setup();
    const { api } = buildApi({
      "GET /api/auth/me": () => ({ status: 401, data: { error: "Unauthorized" } }),
      "GET /api/branding": () => ({ data: { company_name: "PartnerType", logo_version: null } }),
      "POST /api/auth/login": (body) => {
        expect(body).toEqual({ email: "p@test.pl", password: "Password123!", role: "partner" });
        return { data: { user: { id: 2, email: "p@test.pl", name: "Pat", role: "partner" } } };
      },
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>
              <Routes>
                <Route path="/" element={<LoginPage />} />
                <Route path="/partner/dashboard" element={<div>Partner Home</div>} />
              </Routes>
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await user.click(document.getElementById("tab-partner") as HTMLElement);
    await user.type(document.getElementById("auth-email") as HTMLElement, "p@test.pl");
    await user.type(document.getElementById("auth-password") as HTMLElement, "Password123!");
    await user.click(document.getElementById("login-btn") as HTMLElement);

    await waitFor(() => expect(screen.getByText("Partner Home")).toBeInTheDocument());
  });

  it("handles MFA challenge during sign-in", async () => {
    const user = userEvent.setup();
    const { api } = buildApi({
      "GET /api/auth/me": () => ({ status: 401, data: { error: "Unauthorized" } }),
      "GET /api/branding": () => ({ data: {} }),
      "POST /api/auth/login": () => ({ data: { mfa_required: true, challenge: "ch_99" } }),
      "POST /api/auth/mfa/login": (body) => {
        expect(body).toEqual({ challenge: "ch_99", code: "123456" });
        return { data: { user: { id: 1, email: "a@test.pl", name: "Admin", role: "admin" } } };
      },
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>
              <Routes>
                <Route path="/" element={<LoginPage />} />
                <Route path="/admin/dashboard" element={<div>Admin Home</div>} />
              </Routes>
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await user.type(document.getElementById("auth-email") as HTMLElement, "a@test.pl");
    await user.type(document.getElementById("auth-password") as HTMLElement, "AdminPass123!");
    await user.click(document.getElementById("login-btn") as HTMLElement);

    const codeInput = await screen.findByLabelText("Code from the app");
    expect(codeInput).toHaveFocus();
    expect(screen.getByText("No phone at hand? Enter one of your backup codes.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Register/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirm code" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Fill in every field.");
    await user.type(codeInput, "123456");
    await user.click(document.getElementById("login-btn") as HTMLElement);

    await waitFor(() => expect(screen.getByText("Admin Home")).toBeInTheDocument());
  });

  it("submits partner registration with public custom fields", async () => {
    const user = userEvent.setup();
    let posted: unknown = null;
    const { api } = buildApi({
      "GET /api/registration-fields/public": () => ({
        data: { fields: [{ id: 10, label: "Region", label_en: "", max_length: 80 }] },
      }),
      "POST /api/auth/register": (body) => {
        posted = body;
        return { status: 201, data: { ok: true } };
      },
    });

    render(
      <MemoryRouter initialEntries={["/register"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <Routes>
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/" element={<div>Back to login</div>} />
              </Routes>
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await screen.findByLabelText(/Region/);
    await user.type(document.getElementById("reg-name") as HTMLElement, "Jan Kowalski");
    await user.type(document.getElementById("reg-email") as HTMLElement, "jan@partner.test");
    await user.type(document.getElementById("reg-company") as HTMLElement, "Partner Sp.");
    await user.type(document.getElementById("reg-phone") as HTMLElement, "+48 600 100 200");
    await user.type(document.getElementById("reg-field-10") as HTMLElement, "EU");
    await user.type(document.getElementById("reg-password") as HTMLElement, "LongSecure123!");
    await user.type(document.getElementById("reg-password-confirm") as HTMLElement, "LongSecure123!");
    await user.click(document.getElementById("reg-terms") as HTMLElement);
    await user.click(screen.getByRole("button", { name: /Create account/i }));

    await user.click(await screen.findByRole("link", { name: "Go to sign in" }));
    expect(screen.getByText("Back to login")).toBeInTheDocument();
    expect(posted).toMatchObject({ email: "jan@partner.test", custom_fields: { "10": "EU" } });
  });

  it("accepts invitation token on SetPasswordPage and renders OAuthConsentPage warnings", async () => {
    const user = userEvent.setup();
    const { api } = buildApi({
      "GET /api/invitations/tok1234567890123456": () => ({
        data: { invitation: { email: "new@test.pl", name: "New Partner" } },
      }),
      "POST /api/invitations/tok1234567890123456/accept": () => ({ data: { ok: true } }),
      [`GET /api/oauth/requests/${"x".repeat(40)}`]: () => ({
        data: { ...operations.consent_request, client_name: "Claude Desktop", redirect_is_loopback: true, all_redirects_loopback: true },
      }),
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/set-password?token=tok1234567890123456"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <Routes>
                <Route path="/set-password" element={<SetPasswordPage />} />
                <Route path="/" element={<div>Done</div>} />
              </Routes>
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await screen.findByText(/new@test\.pl/);
    await user.type(document.getElementById("setpw-password") as HTMLElement, "StrongPass123!");
    await user.type(document.getElementById("setpw-confirm") as HTMLElement, "StrongPass123!");
    await user.click(document.getElementById("setpw-submit") as HTMLElement);
    await waitFor(() => expect(screen.getByText("Done")).toBeInTheDocument());
    unmount();

    render(
      <MemoryRouter initialEntries={[`/oauth/consent?req=${"x".repeat(40)}`]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <OAuthConsentPage />
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Claude Desktop");
    expect(screen.getByText(/runs on this computer/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Deny" }));
  });

  it("handles LoginPage forgot password and OAuthConsentPage invalid/mfa states", async () => {
    const user = userEvent.setup();
    let forgotEmail: unknown = null;
    const { api } = buildApi({
      "POST /api/auth/password-reset": (b) => {
        forgotEmail = b;
        return { data: { ok: true } };
      },
      [`GET /api/oauth/requests/${"y".repeat(40)}`]: () => ({
        status: 403,
        data: { error: "MFA required", code: "mfa_setup_required" },
      }),
    });

    const a = render(
      <MemoryRouter initialEntries={["/"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <LoginPage />
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: /Forgot password/i }));
    await screen.findByText(/Enter your e-mail/i);
    await user.type(document.getElementById("auth-email") as HTMLElement, "user@test.pl");
    await user.click(screen.getByRole("button", { name: /Forgot password/i }));
    await waitFor(() => expect(forgotEmail).toMatchObject({ email: "user@test.pl" }));
    a.unmount();

    const b = render(
      <MemoryRouter initialEntries={["/oauth/consent?req=bad"]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <OAuthConsentPage />
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("alert");
    b.unmount();

    render(
      <MemoryRouter initialEntries={[`/oauth/consent?req=${"y".repeat(40)}`]}>
        <I18nProvider initialLang="en">
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api} skipInitialLoad>
              <OAuthConsentPage />
            </AuthProvider>
          </AskProvider></ToastProvider>
        </I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("alert");
  });
});
