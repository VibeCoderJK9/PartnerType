import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { vi } from "vitest";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { AskProvider } from "../components/Ask";
import { ToastProvider } from "../components/Toast";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";

export type Sent = { method: string; url: string; body?: unknown };

/** An answer the server gives with an error status. */
export class Refusal {
  constructor(readonly status: number, readonly error = "Refused by the server", readonly code?: string) {}
}

export const el = (id: string) => document.getElementById(id) as HTMLElement;

function Address() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="address">{pathname + search + hash}</output>;
}

/**
 * Shows one screen against a list of answers ("GET /api/…" → body). A function
 * is called with the sent body and may answer later. An address ending in "*"
 * answers for every address that starts that way.
 */
export function show(page: ReactElement, { role = "admin", url = "/", lang = "en", routes = {} }: {
  role?: string; url?: string; lang?: string; routes?: Record<string, unknown>;
} = {}) {
  const sent: Sent[] = [];
  const answers: Record<string, unknown> = {
    "GET /api/auth/me": { user: { id: 1, email: "a@test.pl", name: "Ada", role, company: "Acme" } },
    "GET /api/branding": { company_name: null, logo_version: null, company_url: null, partner_terms_url: null },
    "GET /api/notifications": { notifications: [], unread: 0 },
    "GET /api/agent/status": { available: false, disabled: true },
    ...routes,
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const entry: Sent = {
      method: init?.method || "GET",
      url: String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(entry);
    const address = `${entry.method} ${entry.url}`;
    const start = Object.keys(answers).find((key) => key.endsWith("*") && address.startsWith(key.slice(0, -1)));
    const kept = answers[address] ?? (start ? answers[start] : undefined);
    const answer = typeof kept === "function" ? await kept(entry.body) : kept;
    if (answer instanceof Refusal) {
      return new Response(JSON.stringify({ error: answer.error, code: answer.code }), { status: answer.status });
    }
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
  const asked = (part: string) => sent.filter((entry) => entry.url.includes(part)).map((entry) => entry.url);
  return { ...view, sent, written, asked, answers, user: userEvent.setup() };
}

/** The same element once it is there. */
export const found = (id: string) =>
  waitFor(() => {
    if (!el(id)) throw new Error(`no #${id} yet`);
    return el(id);
  });
