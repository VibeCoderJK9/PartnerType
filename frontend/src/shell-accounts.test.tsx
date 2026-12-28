import { readFileSync } from "node:fs";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import leadInbox from "../../api/tests/contracts/lead_inbox.json";
import operations from "../../api/tests/contracts/operations_screens.json";
import contract from "../../api/tests/contracts/shell_accounts.json";
import { createApiClient } from "./api/client";
import { AuthProvider } from "./auth/AuthContext";
import { AppShell } from "./components/AppShell";
import { AskProvider } from "./components/Ask";
import { ToastProvider } from "./components/Toast";
import { I18nProvider } from "./i18n";
import { AdminSettingsPage } from "./pages/admin/AdminSettingsPage";
import { AdminUsersPage } from "./pages/admin/AdminUsersPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { SetPasswordPage } from "./pages/auth/SetPasswordPage";
import { ThemeProvider } from "./theme/ThemeContext";
import { answer } from "./test/answer";

// Responses and expected request bodies come from the file the backend suite
// checks against the real API.
const { writes } = contract;
const note = contract.notifications.notifications[0]!;
type Sent = { method: string; url: string; body?: unknown };
class Refusal {
  constructor(readonly status: number, readonly error = "Refused by the server") {}
}

const el = (id: string) => document.getElementById(id) as HTMLElement;
function Address() {
  const { pathname, hash } = useLocation();
  return <output data-testid="address">{pathname + hash}</output>;
}
const address = () => screen.getByTestId("address").textContent;

function show(page: ReactElement, { role = "admin", url = "/admin/leads", lang = "en", routes = {} }: {
  role?: string; url?: string; lang?: string; routes?: Record<string, unknown>;
} = {}) {
  const sent: Sent[] = [];
  const answers: Record<string, unknown> = {
    "GET /api/auth/me": role === "none" ? new Refusal(401) : { user: { id: 1, email: "a@test.pl", name: "Ada", role, company: "Acme" } },
    "GET /api/branding": { company_name: null, logo_version: null, company_url: null, partner_terms_url: null },
    "GET /api/notifications": contract.notifications,
    "GET /api/agent/status": contract.assistant_status,
    "GET /api/agent/history": { messages: [] },
    "GET /api/lead-inbox": leadInbox.status,
    "GET /api/webhooks": operations.webhooks,
    ...routes,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const entry: Sent = {
      method: init?.method || "GET",
      url: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(entry);
    const answer = answers[`${entry.method} ${entry.url}`];
    if (answer instanceof Refusal) return new Response(JSON.stringify({ error: answer.error }), { status: answer.status });
    return new Response(JSON.stringify(answer ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const api = createApiClient({ getLang: () => lang, fetchImpl: fetchImpl as unknown as typeof fetch });
  const view = render(
    <MemoryRouter initialEntries={[url]}>
      <I18nProvider initialLang={lang}>
        <ThemeProvider>
          <ToastProvider><AskProvider>
            <AuthProvider apiClientOverride={api}>
              <Address />
              <Routes><Route path="*" element={page} /></Routes>
            </AuthProvider>
          </AskProvider></ToastProvider>
        </ThemeProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
  const written = () => sent.filter((entry) => entry.method !== "GET");
  return { ...view, sent, written, user: userEvent.setup() };
}
const shell = (area: "admin" | "partner" = "admin") => <AppShell area={area} heading="Leads"><p>Body</p></AppShell>;
const phone = (matches: boolean) => vi.stubGlobal("matchMedia", () => ({ matches, addEventListener() {}, removeEventListener() {} }));

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("Menu and theme", () => {
  it("lists the vendor's sections in groups, with Plugins of its own", async () => {
    show(shell());
    await screen.findByText("Ada");
    const nav = screen.getByRole("navigation");
    expect([...nav.children].map((item) => item.textContent)).toEqual([
      "Menu", "Dashboard", "Analytics",
      "Management", "Leads", "Partners", "Commissions", "Affiliate",
      "System", "Audit log", "Settings", "Plugins",
      "Account", "My profile", "Users", "Knowledge base",
    ]);
    expect(within(nav).getByRole("link", { name: "Plugins" })).toHaveAttribute("href", "/admin/settings#plugins");
  });

  it("takes a person who owes a sign-in code to the place where it is set up", async () => {
    const me = { user: { id: 1, email: "a@test.pl", name: "Ada", role: "admin", mfa_required: true, mfa_enabled: false } };
    show(shell(), { routes: { "GET /api/auth/me": me } });
    await waitFor(() => expect(address()).toBe("/admin/profile"));
  });

  it("lists the partner's sections in groups", async () => {
    show(shell("partner"), { role: "partner", url: "/partner/leads" });
    await screen.findByText("Ada");
    expect([...screen.getByRole("navigation").children].map((item) => item.textContent)).toEqual([
      "Menu", "Dashboard", "Leads", "Submit lead", "My leads", "Earnings", "Affiliate",
      "Account", "My profile", "Knowledge base",
    ]);
  });

  it("opens the plugins from their address and marks that entry", async () => {
    show(<AdminSettingsPage />, { url: "/admin/settings#plugins" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Plugins");
    const menu = within(document.getElementById("sidebar") as HTMLElement);
    expect(await menu.findByRole("link", { name: "Plugins" })).toHaveClass("active");
    expect(menu.getByRole("link", { name: "Settings" })).not.toHaveClass("active");
  });

  it("collapses on a wide screen, keeps the icons and remembers it", async () => {
    phone(false);
    const { user, unmount } = show(shell());
    await user.click(el("mobile-menu-btn"));
    expect(document.documentElement.dataset.nav).toBe("collapsed");
    // css/dashboard.css fades out every span inside an entry.
    expect(screen.getByRole("link", { name: "Leads" }).querySelector("span svg")).toBeNull();
    expect(screen.getByRole("link", { name: "Leads" }).querySelector("svg.nav-icon")).not.toBeNull();
    unmount();
    show(shell());
    expect(document.documentElement.dataset.nav).toBe("collapsed");
  });

  it("opens over the page on a phone and closes on the backdrop, Escape and a link", async () => {
    phone(true);
    const { user } = show(shell());
    await screen.findByText("Ada");
    const sidebar = document.querySelector(".sidebar");
    const open = async () => {
      await user.click(el("mobile-menu-btn"));
      expect(sidebar).toHaveClass("open");
      expect(el("mobile-menu-btn")).toHaveAttribute("aria-expanded", "true");
    };
    await open();
    await user.click(document.querySelector(".sidebar-backdrop") as HTMLElement);
    expect(sidebar).not.toHaveClass("open");
    expect(document.querySelector(".sidebar-backdrop")).toBeNull();
    await open();
    await user.keyboard("{Escape}");
    expect(sidebar).not.toHaveClass("open");
    await open();
    await user.click(screen.getByRole("link", { name: "Partners" }));
    expect(address()).toBe("/admin/partners");
  });

  it("sets the theme before the styles are read", () => {
    const page = readFileSync("frontend/index.html", "utf8");
    expect(page.indexOf('<script src="/js/theme-boot.js"></script>')).toBeGreaterThan(0);
    expect(page.indexOf("theme-boot.js")).toBeLessThan(page.indexOf("stylesheet"));
    window.localStorage.setItem("ph_theme", "dark");
    document.documentElement.removeAttribute("data-theme");
    new Function(readFileSync("js/theme-boot.js", "utf8"))();
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    window.localStorage.setItem("ph_theme", "nonsense");
    new Function(readFileSync("js/theme-boot.js", "utf8"))();
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });
});

describe("Notifications", () => {
  const bell = () => screen.getByRole("button", { name: "Notifications" });

  it("counts unread ones as the server does and writes them in the reader's language", async () => {
    const { user } = show(shell(), {
      routes: {
        "GET /api/notifications": {
          unread: 120,
          notifications: [note, { ...note, id: 8, is_read: 1, title_key: "", body_key: "", title: "Old sentence", body: "" }],
        },
      },
    });
    await waitFor(() => expect(bell()).toHaveTextContent("99+"));
    await user.click(bell());
    const list = document.querySelector(".notif-dropdown") as HTMLElement;
    // css/notifications.css keeps the list transparent without this class.
    expect(list).toHaveClass("open");
    const [fresh, old] = within(list).getAllByRole("listitem");
    expect(fresh).toHaveTextContent("A new partner is waiting for approval");
    expect(fresh).toHaveTextContent("Jan Kowalski (Acme) registered");
    expect(fresh!.querySelector(".unread")).not.toBeNull();
    expect(old).toHaveTextContent("Old sentence");
    expect(old!.querySelector(".unread")).toBeNull();
  });

  it("formats amounts for the reader", async () => {
    const { user } = show(shell(), {
      lang: "pl",
      routes: {
        "GET /api/notifications": {
          unread: 1,
          notifications: [{ ...note, title_key: "ntf_partner_pending_title", body_key: "cm_bonuses_granted", params: { bonuses: "X", amount: "2,520.50 EUR" } }],
        },
      },
    });
    await user.click(screen.getByRole("button", { name: "Powiadomienia" }));
    await waitFor(() => expect(document.querySelector(".notif-dropdown")?.textContent).toMatch(/2\s?520,50? EUR/));
  });

  it("writes an amount with its currency the way the rest of the panel does", async () => {
    const { user } = show(shell(), {
      lang: "pl",
      routes: {
        "GET /api/notifications": {
          unread: 1,
          notifications: [{ ...note, title_key: "ntf_new_lead_title", body_key: "ntf_new_lead_body", params: { client: "Acme", partner: "Ada", value: "52,000.00", currency: "PLN" } }],
        },
      },
    });
    await user.click(screen.getByRole("button", { name: "Powiadomienia" }));
    await waitFor(() => expect(document.querySelector(".notif-dropdown")?.textContent).toMatch(/Wartość: 52\s000,00\szł/));
    expect(document.querySelector(".notif-dropdown")?.textContent).not.toContain("PLN");
  });

  it("marks one as read and opens its page", async () => {
    const { user, written } = show(shell(), { routes: { "POST /api/notifications/read": contract.marked } });
    await waitFor(() => expect(bell()).toHaveTextContent("1"));
    await user.click(bell());
    await user.click(screen.getByRole("button", { name: /A new partner is waiting/ }));
    await waitFor(() => expect(address()).toBe("/admin/leads"));
    expect(written()).toEqual([{ method: "POST", url: "/api/notifications/read", body: writes.mark_one }]);
    expect(bell()).toHaveTextContent("");
    expect(document.querySelector(".notif-dropdown")).toBeNull();
  });

  it.each([
    ["admin", "earnings.html", "/admin/leads"],
    ["admin", "users.html?status=pending", "/admin/partners"],
    ["admin", "settings.html", "/admin/settings"],
    ["partner", "earnings.html", "/partner/earnings"],
  ])("takes a %s from %s to %s", async (role, link, target) => {
    const { user } = show(shell(role as "admin" | "partner"), {
      role, url: `/${role}/leads`,
      routes: {
        "GET /api/notifications": { unread: 1, notifications: [{ ...note, link }] },
        "POST /api/notifications/read": contract.marked,
      },
    });
    await waitFor(() => expect(bell()).toHaveTextContent("1"));
    await user.click(bell());
    await user.click(screen.getByRole("button", { name: /A new partner is waiting/ }));
    await waitFor(() => expect(address()).toBe(target));
  });

  it("marks all as read and closes on a click elsewhere", async () => {
    const { user, written } = show(shell(), { routes: { "POST /api/notifications/read": contract.marked } });
    await waitFor(() => expect(bell()).toHaveTextContent("1"));
    await user.click(bell());
    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(bell()).toHaveTextContent(""));
    expect(written()[0]!.body).toEqual(writes.mark_all);
    expect(document.querySelector(".notif-dropdown .unread")).toBeNull();
    await user.click(screen.getByText("Body"));
    expect(document.querySelector(".notif-dropdown")).toBeNull();
  });
});

describe("Assistant", () => {
  const toggle = () => screen.findByRole("button", { name: "AI assistant" });
  const ask = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await toggle());
    await user.type(await screen.findByLabelText("Message to the assistant"), "Accept LD-1{Enter}");
  };
  const chat = { response: "Prepared.", action: contract.proposal };
  const action = `/api/agent/actions/${contract.proposal.id}`;

  it("shows the proposal line by line and its outcome once confirmed", async () => {
    const { user, written } = show(shell(), {
      routes: { "POST /api/agent/chat": chat, [`POST ${action}/confirm`]: contract.confirmed },
    });
    await ask(user);
    const card = await screen.findByTestId("agent-action-card");
    expect(card).toHaveClass("is-financial");
    expect(card).toHaveTextContent("Financial operation — confirmation required");
    expect(card).toHaveTextContent("Confirm the registration decision");
    expect(within(card).getByText("Decision").nextSibling).toHaveTextContent("Awaiting decision → Accepted");
    expect(card).toHaveTextContent("The assistant has not saved anything yet.");
    expect(written().map((entry) => entry.url)).toEqual(["/api/agent/chat"]);
    await user.click(within(card).getByRole("button", { name: "Accept the registration" }));
    expect(await screen.findByText("Lead LD-1: Accepted.")).toBeInTheDocument();
    expect(card).toHaveClass("is-complete");
    expect(within(card).queryAllByRole("button")).toEqual([]);
  });

  it("cancels, and keeps the card open for another try when the server refuses", async () => {
    const { user } = show(shell(), {
      routes: {
        "POST /api/agent/chat": chat,
        [`POST ${action}/confirm`]: new Refusal(409, "The lead changed."),
        [`POST ${action}/cancel`]: contract.cancelled,
      },
    });
    await ask(user);
    const card = await screen.findByTestId("agent-action-card");
    await user.click(within(card).getByRole("button", { name: "Accept the registration" }));
    await waitFor(() => expect(card).toHaveTextContent("Could not complete it: The lead changed."));
    await user.click(within(card).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(card).toHaveClass("is-cancelled"));
    expect(screen.getByText("The proposal was cancelled.")).toBeInTheDocument();
  });

  it("says what was saved and what was left out of a partly saved batch", async () => {
    const { user } = show(shell(), {
      routes: {
        "POST /api/agent/chat": chat,
        [`POST ${action}/confirm`]: {
          response: "Partly saved.",
          result: {
            translations: {
              partial: true,
              written: [{ polish: "Złoty", english: "Gold" }],
              failed: { polish: "Srebrny", english: "Silver", message: "Name taken" },
              outcome_unknown: null,
              not_attempted: [{ polish: "Brąz", english: "Bronze" }],
            },
          },
        },
      },
    });
    await ask(user);
    const card = await screen.findByTestId("agent-action-card");
    await user.click(within(card).getByRole("button", { name: "Accept the registration" }));
    await waitFor(() => expect(card).toHaveClass("is-partial"));
    expect(card).toHaveTextContent("Saved: 1: Złoty");
    expect(card).toHaveTextContent("Not saved: Srebrny — Name taken");
    expect(card).toHaveTextContent("Skipped: Brąz");
  });

  it("answers a ready-made question, marks the model's text and shows a refusal in the conversation", async () => {
    const { user, written } = show(shell(), { routes: { "POST /api/agent/chat": new Refusal(503, "The model is resting.") } });
    await user.click(await toggle());
    expect(document.querySelector('[data-generated-by="ai"]')).toHaveTextContent("Hello!");
    await user.click(screen.getByRole("button", { name: "New leads" }));
    expect(written()[0]!.body).toEqual({ prompt: "Show new leads", lang: "en" });
    expect(await screen.findByText("The model is resting.")).toBeInTheDocument();
  });

  it("is absent where it is switched off and for a moderator", async () => {
    const off = show(shell(), { routes: { "GET /api/agent/status": contract.assistant_off } });
    await waitFor(() => expect(off.sent.some((entry) => entry.url === "/api/agent/status")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: "AI assistant" })).toBeNull());
    off.unmount();
    const moderator = show(shell(), { role: "manager" });
    await screen.findByText("Ada");
    expect(moderator.sent.some((entry) => entry.url.startsWith("/api/agent"))).toBe(false);
  });

  it("stays open on the next screen with the conversation the server holds", async () => {
    const first = show(shell());
    await first.user.click(await toggle());
    expect(document.documentElement.dataset.chat).toBe("open");
    first.unmount();
    show(shell(), { routes: { "GET /api/agent/history": { messages: [{ role: "user", content: "Earlier question" }] } } });
    expect(await screen.findByText("Earlier question")).toBeInTheDocument();
    expect(el("agent-panel")).toHaveClass("open");
  });
});

describe("Password from a link", () => {
  const PASSWORD = writes.new_password.password;
  const fill = async (user: ReturnType<typeof userEvent.setup>, password = PASSWORD, repeat = password) => {
    await user.type(await waitFor(() => el("setpw-password")), password);
    await user.type(el("setpw-confirm"), repeat);
    await user.click(el("setpw-submit"));
  };

  it("sends a reset link's secret, never the flag beside it", async () => {
    const { user, written } = show(<SetPasswordPage />, { role: "none", url: "/set-password.html?token=secret-token&reset=1" });
    expect(await screen.findByText("A new password for your account")).toBeInTheDocument();
    await fill(user);
    await waitFor(() => expect(address()).toBe("/"));
    expect(written()).toEqual([{ method: "POST", url: "/api/auth/password-reset/secret-token", body: writes.new_password }]);
  });

  it("names the invited person and activates the account", async () => {
    const { user, written } = show(<SetPasswordPage />, {
      role: "none", url: "/set-password.html?token=inv",
      routes: { "GET /api/invitations/inv": contract.invitation },
    });
    expect(await screen.findByText("New Partner (new@test.pl)")).toBeInTheDocument();
    await fill(user, "Short1!");
    expect(screen.getByRole("alert")).toHaveTextContent("at least 8 characters");
    await user.clear(el("setpw-password"));
    await user.clear(el("setpw-confirm"));
    await fill(user);
    await waitFor(() => expect(written()).toEqual([{ method: "POST", url: "/api/invitations/inv/accept", body: writes.new_password }]));
  });

  it.each([["/set-password.html?token=dead"], ["/set-password.html"]])("says that %s does not work", async (url) => {
    show(<SetPasswordPage />, { role: "none", url, routes: { "GET /api/invitations/dead": new Refusal(404) } });
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
    expect(el("setpw-password")).toBeNull();
  });
});

describe("Registration", () => {
  const { register } = writes;
  const routes = {
    "GET /api/registration-fields/public": contract.registration_fields,
    "GET /api/branding": { partner_terms_url: "https://vendor.test/terms" },
  };
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText("Region"), "EU");
    for (const key of ["name", "company", "email", "phone", "bio", "password"] as const) {
      await user.type(el(`reg-${key}`), register[key]);
    }
    await user.type(el("reg-password-confirm"), register.password);
  }

  it("asks the vendor's own questions, links the terms and says what happens next", async () => {
    const { user, written } = show(<RegisterPage />, { role: "none", url: "/register", routes });
    await fill(user);
    expect(await screen.findByRole("link", { name: "partner programme terms" })).toHaveAttribute("href", "https://vendor.test/terms");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Accept the partner programme terms.");
    await user.click(el("reg-terms"));
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Registration sent!")).toBeInTheDocument();
    expect(written()).toEqual([{ method: "POST", url: "/api/auth/register", body: register }]);
    expect(address()).toBe("/register");
  });

  it("asks for a phone number, which the server requires", async () => {
    const { user, written } = show(<RegisterPage />, { role: "none", url: "/register", routes });
    await fill(user);
    await user.clear(el("reg-phone"));
    await user.click(el("reg-terms"));
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Complete all required fields.");
    expect(written()).toEqual([]);
  });

  it("opens the vendor's website from its name", async () => {
    show(<RegisterPage />, { role: "none", url: "/register", routes: { "GET /api/branding": { company_name: "Acme", company_url: "https://acme.test" } } });
    const [link] = await screen.findAllByRole("link", { name: "Acme" });
    expect(link).toHaveAttribute("href", "https://acme.test/");
  });

  it("shows the vendor's name as plain words when its address is unsafe", async () => {
    show(<RegisterPage />, { role: "none", url: "/register", routes: { "GET /api/branding": { company_name: "Acme", company_url: "javascript:alert(1)" } } });
    await screen.findAllByText("Acme");
    expect(screen.queryByRole("link", { name: "Acme" })).toBeNull();
  });

  it("leaves the terms as plain words without a safe address", async () => {
    show(<RegisterPage />, { role: "none", url: "/register", routes: { "GET /api/branding": { partner_terms_url: "javascript:alert(1)" } } });
    await screen.findByText("partner programme terms");
    expect(screen.queryByRole("link", { name: "partner programme terms" })).toBeNull();
  });
});

describe("Team", () => {
  const routes = {
    "GET /api/users?scope=team": { users: [{ ...contract.team_member, id: 1, name: "Ada", email: "ada@test.pl", role: "admin", account_status: "active" }, contract.team_member] },
    "POST /api/users/team-invite": contract.team_invitation,
    "PATCH /api/users/5": { user: contract.team_member },
  };

  it("shows each person's role, state and join date", async () => {
    show(<AdminUsersPage />, { url: "/admin/users", routes });
    const row = (await screen.findByText("anna@test.pl")).closest("tr") as HTMLElement;
    expect(row).toHaveTextContent("Pending");
    expect(row).toHaveTextContent("1 Dec 2026");
    expect(row).toHaveTextContent("Runs the channel and the settings");
    expect(screen.getByRole("columnheader", { name: "Person" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Account state" })).toBeInTheDocument();
  });

  it("invites into the roles the server accepts and keeps the link with the mail outcome", async () => {
    const { user, written } = show(<AdminUsersPage />, { url: "/admin/users", routes });
    await user.click(el("invite-team-btn"));
    expect(within(el("invite-role")).getAllByRole("option").map((o) => (o as HTMLOptionElement).value)).toEqual(["manager", "observer"]);
    await user.type(el("invite-name"), writes.team_invite.name);
    await user.type(el("invite-email"), writes.team_invite.email);
    await user.selectOptions(el("invite-role"), "observer");
    await user.click(el("invite-submit-btn"));
    expect(await screen.findByDisplayValue(contract.team_invitation.invite_url)).toBeInTheDocument();
    expect(screen.getByText(/Mail on this server still needs to be set up/)).toBeInTheDocument();
    expect(written()).toEqual([{ method: "POST", url: "/api/users/team-invite", body: writes.team_invite }]);
  });

  it("does not blame the mail when the invitation went out", async () => {
    const { user } = show(<AdminUsersPage />, {
      url: "/admin/users",
      routes: { ...routes, "POST /api/users/team-invite": { ...contract.team_invitation, sent: true, user: { email: "ewa@test.pl" } } },
    });
    await user.click(el("invite-team-btn"));
    await user.type(el("invite-name"), "Ewa");
    await user.type(el("invite-email"), "ewa@test.pl");
    await user.click(el("invite-submit-btn"));
    expect(await screen.findByText("The invitation was sent to ewa@test.pl.")).toBeInTheDocument();
  });

  it("changes a role after a confirmation", async () => {
    const { user, written } = show(<AdminUsersPage />, { url: "/admin/users", routes });
    await user.selectOptions(await screen.findByLabelText("Role: Anna Nowak"), "observer");
    expect(await answer(user)).toContain("Anna Nowak");
    await waitFor(() => expect(written()).toEqual([{ method: "PATCH", url: "/api/users/5", body: writes.role }]));
  });
});
