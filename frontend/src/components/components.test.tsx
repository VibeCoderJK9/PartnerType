import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { I18nProvider } from "../i18n";
import { ThemeProvider } from "../theme/ThemeContext";
import { AppShell } from "./AppShell";
import { AssistantDock } from "./AssistantDock";
import { DataTable, type Column } from "./DataTable";
import { Button, Card, EmptyState, FormField, Pagination, StatusBadge, TextInput } from "./FormControls";
import { Modal } from "./Modal";
import { AskProvider } from "./Ask";
import { ToastProvider, useToast } from "./Toast";

function makeMockApi(handlers: Record<string, (method: string, body?: unknown) => unknown>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || "GET";
    const key = `${method} ${url}`;
    const handler = handlers[key] ?? handlers[url];
    if (!handler) {
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const payload = handler(method, parsedBody);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return {
    api: createApiClient({ getLang: () => "en", fetchImpl: fetchMock as unknown as typeof fetch }),
    fetchMock,
  };
}

/** Shared pieces take their texts from the language in force. */
const renderEn = (node: ReactNode) => render(<I18nProvider initialLang="en">{node}</I18nProvider>);

describe("Shared UI components", () => {
  it("renders Toast notifications inside #toast-container and dismisses them", async () => {
    const user = userEvent.setup();
    function Trigger() {
      const { showToast } = useToast();
      return <Button onClick={() => showToast("success", "Saved", "All changes stored", 0)}>Notify</Button>;
    }
    renderEn(
      <ToastProvider><AskProvider>
        <Trigger />
      </AskProvider></ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify" }));
    expect(document.getElementById("toast-container")).toHaveTextContent("Saved");
    expect(document.getElementById("toast-container")).toHaveTextContent("All changes stored");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(document.getElementById("toast-container")).not.toHaveTextContent("Saved");
  });

  it("opens Modal dialog and closes on Escape or close button", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderEn(
      <Modal id="test-modal" open title="Lead detail" onClose={onClose} footer={<Button>Done</Button>}>
        <p>Body text</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Lead detail");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps the keyboard inside a dialog and gives it back afterwards", async () => {
    const user = userEvent.setup();
    const dialog = (open: boolean) => (
      <>
        <button type="button">Open</button>
        <Modal id="keys" open={open} title="Keys" onClose={() => undefined} footer={<Button>Save</Button>}>
          <input aria-label="First" />
        </Modal>
      </>
    );
    const view = renderEn(dialog(false));
    const shown = (open: boolean) => view.rerender(<I18nProvider initialLang="en">{dialog(open)}</I18nProvider>);
    screen.getByRole("button", { name: "Open" }).focus();
    shown(true);
    expect(screen.getByLabelText("First")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    shown(false);
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("labels the cells of a table that turns into cards on a phone", () => {
    renderEn(
      <DataTable
        cards
        rows={[{ id: 1, amount: "500" }]}
        rowKey={(r) => r.id}
        columns={[
          { key: "who", header: "Partner", className: "cell-client", render: () => "Ewa" },
          { key: "amount", header: "Amount", render: (r) => r.amount },
          { key: "pay", header: "", className: "cell-actions", render: () => <button type="button">Paid</button> },
        ]}
      />,
    );
    expect(screen.getByRole("table")).toHaveClass("card-table");
    expect(screen.getByRole("cell", { name: "500" })).toHaveAttribute("data-label", "Amount");
    expect(screen.getByRole("cell", { name: "Ewa" })).not.toHaveAttribute("data-label");
    expect(screen.getByRole("cell", { name: "Paid" })).not.toHaveAttribute("data-label");
  });

  it("sorts DataTable rows and handles empty and click callbacks", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    interface Row { id: number; name: string; amount: number }
    const cols: Column<Row>[] = [
      { key: "name", header: "Name", render: (r) => r.name, sortValue: (r) => r.name },
      { key: "amount", header: "Amount", render: (r) => String(r.amount), sortValue: (r) => r.amount },
    ];
    renderEn(
      <DataTable
        rows={[
          { id: 1, name: "Beta", amount: 50 },
          { id: 2, name: "Alpha", amount: 200 },
        ]}
        columns={cols}
        rowKey={(r) => r.id}
        tbodyId="demo-tbody"
        onRowClick={onRowClick}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Name" }));
    const cells = [...document.querySelectorAll("#demo-tbody tr td:first-child")].map((el) => el.textContent);
    expect(cells).toEqual(["Alpha", "Beta"]);

    await user.click(screen.getByText("Alpha"));
    expect(onRowClick).toHaveBeenCalledWith({ id: 2, name: "Alpha", amount: 200 });

    renderEn(<DataTable rows={[]} columns={cols} rowKey={(r) => r.id} emptyText="Nothing here" />);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("renders form primitives, cards, badges, empty state, and pagination", async () => {
    const user = userEvent.setup();
    const onPage = vi.fn();
    renderEn(
      <Card title="Filters" actions={<StatusBadge tone="success">Active</StatusBadge>}>
        <FormField label="Company" htmlFor="f-company" required error="Required field">
          <TextInput id="f-company" defaultValue="Acme" />
        </FormField>
        <EmptyState title="No leads" description="Add your first lead" />
        <Pagination page={2} totalPages={4} onPageChange={onPage} />
      </Card>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Required field");
    expect(screen.getByText("Active")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "→" }));
    expect(onPage).toHaveBeenCalledWith(3);
  });

  it("renders AppShell with role-scoped disabled links, language switcher, and logout", async () => {
    const user = userEvent.setup();
    const onLoggedOut = vi.fn();
    const { api } = makeMockApi({
      "GET /api/auth/me": () => ({ user: { id: 4, email: "mgr@test.pl", name: "Marek Nowak", role: "manager" } }),
      "GET /api/branding": () => ({ company_name: "Demo Vendor", logo_version: null }),
      "GET /api/notifications": () => ({ unread: 1, notifications: [{ id: 1, title: "New lead", is_read: 0, created_at: "2026-12-14" }] }),
      "POST /api/auth/logout": () => ({ ok: true }),
    });

    render(
      <MemoryRouter initialEntries={["/admin/leads"]}>
        <I18nProvider initialLang="en">
          <ThemeProvider initialTheme="light">
            <AuthProvider apiClientOverride={api}>
              <AppShell area="admin" heading="Leads" onLoggedOut={onLoggedOut}>
                <div>Table area</div>
              </AppShell>
            </AuthProvider>
          </ThemeProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(document.getElementById("sidebar-user-name")).toHaveTextContent("Marek Nowak");
    });

    // Manager sees Audit Log and Users disabled, while Leads remains a live link.
    const auditItem = screen.getByText("Audit Log").closest(".nav-item");
    expect(auditItem).toHaveAttribute("aria-disabled", "true");
    const leadsLink = screen.getByRole("link", { name: "Leads" });
    expect(leadsLink).toHaveAttribute("href", "/admin/leads");

    // Language switch updates <html lang>.
    await user.click(screen.getByRole("button", { name: "PL" }));
    expect(document.documentElement.lang).toBe("pl");

    // Logout calls /api/auth/logout and notifies caller.
    await user.click(document.getElementById("logout-btn") as HTMLElement);
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(1));
  });

  it("renders AssistantDock proposals as plain text and requires explicit confirm click", async () => {
    const user = userEvent.setup();
    const confirmed: string[] = [];
    const { api } = makeMockApi({
      "GET /api/auth/me": () => ({ user: { id: 1, email: "admin@test.pl", name: "Admin", role: "admin" } }),
      "GET /api/agent/status": () => ({ available: true, model: "partnerhub-agent" }),
      "GET /api/agent/history": () => ({ messages: [] }),
      "POST /api/agent/chat": () => ({
        response: "<img src=x onerror=alert(1)> Prepared stage move.",
        action: {
          id: "act_123",
          title: "Confirm the stage change",
          risk: "write",
          summary: [{ label: "Lead", value: "<b>LD-1</b>" }, { label: "Stage", value: "won" }],
        },
      }),
      "POST /api/agent/actions/act_123/confirm": () => {
        confirmed.push("act_123");
        return { response: "Stage updated.", result: {} };
      },
    });

    render(
      <I18nProvider initialLang="en">
        <AuthProvider apiClientOverride={api}>
          <AssistantDock />
        </AuthProvider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "AI assistant" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "AI assistant" }));
    const input = await screen.findByLabelText("Message to the assistant");
    await user.type(input, "Move LD-1 to won");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    // Model text containing raw HTML markup is escaped strictly as plain text.
    const card = await screen.findByTestId("agent-action-card");
    expect(card).toHaveTextContent("<b>LD-1</b>");
    expect(document.querySelector("img[src='x']")).toBeNull();
    expect(confirmed).toEqual([]);

    // Confirming via explicit click triggers the confirmation endpoint.
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(confirmed).toEqual(["act_123"]));
    expect(await screen.findByText("Stage updated.")).toBeInTheDocument();
  });

  it("renders the root App shell cleanly for unauthenticated visitors", async () => {
    const fetchSpy = vi.spyOn(window, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    );
    window.history.pushState({}, "", "/app/");
    try {
      const { App } = await import("../App");
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText("PartnerType")).toBeInTheDocument();
      });
    } finally {
      fetchSpy.mockRestore();
      window.history.pushState({}, "", "/");
    }
  });
});
