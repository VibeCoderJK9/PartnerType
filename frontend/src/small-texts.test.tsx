import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import english from "../../locales/en.json";
import polish from "../../locales/pl.json";
import { DataTable } from "./components/DataTable";
import { Modal } from "./components/Modal";
import { Pagination } from "./components/FormControls";
import { AdminCommissionsPage } from "./pages/admin/AdminCommissionsPage";
import { AdminPartnersPage } from "./pages/admin/AdminPartnersPage";
import { LoginPage } from "./pages/auth/LoginPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { ConnectCard } from "./pages/profile/ConnectCard";
import { whole } from "./company";
import { useFileSize } from "./pages/knowledge/DocumentList";
import { el, Refusal, show } from "./test/harness";
import { answer } from "./test/answer";

it("names shared controls in the reader's language", async () => {
  show(
    <>
      <Modal id="m" open title="Okno" onClose={() => undefined}>treść</Modal>
      <DataTable rows={[]} columns={[]} rowKey={() => 1} />
      <Pagination page={1} totalPages={2} onPageChange={() => undefined} />
    </>,
    { lang: "pl" },
  );
  expect(await screen.findByRole("button", { name: "Zamknij" })).toBeInTheDocument();
  expect(screen.getByText(polish.messages.no_data)).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Strony" })).toBeInTheDocument();
});

it("does not tell which AI model answers, because the producer chooses it", () => {
  for (const { messages } of [english, polish]) {
    const said = Object.entries(messages).flatMap(([key, text]) => /^(agent_|audit_detail_agent)/.test(key) ? [JSON.stringify(text)] : []);
    expect(said.filter((text) => /qwen|local|lokaln/i.test(text))).toEqual([]);
  }
});

it("opens the part of the commission screen that the address names", async () => {
  const { unmount } = show(<AdminCommissionsPage />, { url: "/admin/commissions?tab=evidence" });
  await waitFor(() => expect(el("tab-evidence")).not.toHaveAttribute("hidden"));
  unmount();
  // Rates moved to the partner's details.
  show(<AdminCommissionsPage />, { url: "/admin/commissions?tab=rates" });
  await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent("/admin/partners"));
});

it("writes a won deal's commission like every other amount and says when a list is empty", async () => {
  const { user } = show(<AdminCommissionsPage />, {
    lang: "pl",
    routes: { "GET /api/payouts/pending-wins": { wins: [{ id: "LD-9", company: "MegaCorp", value: 62000, commission: 4340 }] } },
  });
  expect((await screen.findByText("MegaCorp")).closest("tr")).toHaveTextContent(/4\s?340,00\s?zł/);
  await user.click(screen.getByRole("tab", { name: "Do wypłaty (0)" }));
  expect(el("settlement-tbody")).toHaveTextContent(polish.messages.no_data);
});

it("says that commissions could not be read instead of showing none", async () => {
  const { answers, user } = show(<AdminCommissionsPage />, {
    routes: { "GET /api/payouts/pending-wins": new Refusal(500), "GET /api/payouts/outstanding": { partners: [] } },
  });
  const alert = await screen.findByRole("alert");
  answers["GET /api/payouts/pending-wins"] = { wins: [{ id: "LD-9", company: "MegaCorp", value: 10, commission: 1 }] };
  await user.click(within(alert).getByRole("button"));
  await screen.findByText("MegaCorp");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers a whole quarter only when it joins several months", async () => {
  const month = (period_key: string, amount: number) => ({ period_type: "month", period_key, amount, lead_count: 1, bonus_amount: 0, bonus_count: 0 });
  const { user, written } = show(<AdminCommissionsPage />, {
    url: "/admin/commissions#settle",
    routes: {
      "GET /api/payouts/outstanding": {
        partners: [{
          partner_id: 2, name: "Ada", company: "Lis IT", amount: 900,
          months: [month("2026-12", 400), month("2026-11", 300), month("2026-07", 200)],
          quarters: [
            { ...month("2026-Q4", 700), period_type: "quarter" }, { ...month("2026-Q3", 200), period_type: "quarter" },
          ],
        }],
      },
      "GET /api/payouts/evidence": { entries: [], payouts: [] },
    },
  });
  await waitFor(() => expect(el("settlement-tbody").querySelectorAll("tr")).toHaveLength(4));
  const rows = Array.from(el("settlement-tbody").querySelectorAll("tr")).map((one) => one.children[1]?.textContent);
  expect(rows).toEqual(["July 2026", "November 2026", "December 2026", "Whole Q4 2026"]);
  expect(el("tab-settle")).toHaveTextContent(/Total.*900/);
  await user.click(within(screen.getByText("Whole Q4 2026").closest("tr") as HTMLElement).getByRole("button"));
  await answer(user);
  await waitFor(() => expect(written()[0]).toEqual({
    method: "POST", url: "/api/payouts", body: { partner_id: 2, period_type: "quarter", period_key: "2026-Q4" },
  }));
});

it("keeps deals paid before receipts existed, and marks a payout that was taken back", async () => {
  const receipt = { id: 5, partner_id: 2, partner_name: "Ada", partner_company: "Lis IT", period_type: "month", period_key: "2026-11", amount: 300, lead_count: 1, paid_at: "2026-12-01T10:00:00", reversed_at: "2026-12-02T10:00:00" };
  const { user } = show(<AdminCommissionsPage />, {
    url: "/admin/commissions#evidence",
    routes: {
      "GET /api/payouts/evidence": {
        payouts: [receipt],
        entries: [{ kind: "commission", lead_id: "LD-1", company: "OldCorp", partner_id: 3, partner_name: "Old", period_key: "2026-05", amount: 50, paid_at: "2026-05-01T10:00:00" }],
      },
    },
  });
  await waitFor(() => expect(el("evidence-tbody").querySelectorAll("tr")).toHaveLength(2));
  const [taken, old] = Array.from(el("evidence-tbody").querySelectorAll("tr"));
  expect(taken).toHaveTextContent("reversed 2 Dec 2026");
  expect(within(taken as HTMLElement).queryByRole("button")).toBeNull();
  await user.click(within(old as HTMLElement).getByRole("button", { name: /What for/ }));
  expect(screen.getByText("OldCorp")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("lists every recorded commission with a sum on request", async () => {
  const deal = (id: string, company: string, commission: number | null) => ({ id, company, partner_name: "Ada", value: 1000, commission, status: "won" });
  const leads = { leads: [deal("LD-1", "Wonder", 800), deal("LD-2", "Opening", null), deal("LD-4", "Elsewhere", 9000)] };
  const { asked, unmount } = show(<AdminCommissionsPage />, { url: "/admin/commissions#evidence", routes: { "GET /api/leads": leads } });
  await waitFor(() => expect(el("accrued")).not.toBeNull());
  expect(asked("/api/leads")).toEqual([]);
  unmount();
  show(<AdminCommissionsPage />, { url: "/admin/commissions?accrued=1#evidence", routes: { "GET /api/leads": leads } });
  await screen.findByText("Wonder");
  expect(screen.queryByText("Opening")).toBeNull();
  expect(el("ledger-total").textContent).toMatch(/9,800/);
});

it("measures an empty knowledge base as empty", () => {
  const Sizes = () => { const size = useFileSize(); return <p>{[0, 10, 4096].map(size).join(" | ")}</p>; };
  show(<Sizes />);
  expect(screen.getByText("0 KB | 1 KB | 4 KB")).toBeInTheDocument();
});

it("shows only waiting applications when a notification leads there", async () => {
  const person = (id: number, name: string, state: string) => ({
    id, name, email: `${id}@test.pl`, company: name, state, bonuses: [], total_percent: 5, base_rate: 5,
  });
  const { user } = show(<AdminPartnersPage />, {
    url: "/admin/partners?status=pending",
    routes: {
      "GET /api/partner-bonuses?scope=roster": { partners: [person(2, "Working", "active"), person(3, "Waiting", "self_registered")] },
      "GET /api/tiers": { tiers: [] }, "GET /api/leads": { leads: [] }, "GET /api/lead-stages": { stages: [] },
    },
  });
  expect((await screen.findAllByText("Waiting")).length).toBeGreaterThan(0);
  expect(screen.queryByText("Working")).toBeNull();
  await user.click(screen.getByRole("button", { name: "All partners" }));
  expect((await screen.findAllByText("Working")).length).toBeGreaterThan(0);
});

it("names the screen on the browser's tab", async () => {
  show(<AdminCommissionsPage />, { lang: "pl", routes: { "GET /api/branding": { company_name: "Acme" } } });
  await waitFor(() => expect(document.title).toBe("Prowizje · Acme"));
});

it("names the sign-in and account pages on the browser's tab too", async () => {
  const signedOut = { "GET /api/auth/me": new Refusal(401), "GET /api/branding": { company_name: "Acme" } };
  const login = show(<LoginPage />, { lang: "pl", routes: signedOut });
  await waitFor(() => expect(document.title).toBe("Logowanie · Acme"));
  login.unmount();
  show(<RegisterPage />, { lang: "pl", routes: { ...signedOut, "GET /api/registration-fields/public": { fields: [] } } });
  await waitFor(() => expect(document.title).toBe("Utwórz konto partnera · Acme"));
});

it("sends an administrator to the switch when connecting an assistant is off", async () => {
  const off = { "GET /api/integrations/me": { can_connect: false, refusal_code: "integrations_disabled", mcp_url: "https://x.test/mcp", keys: [], connections: [] } };
  const { unmount } = show(<ConnectCard />, { routes: off });
  expect(await screen.findByRole("link", { name: "Open Connections" })).toHaveAttribute("href", "/admin/settings#integrations");
  unmount();
  show(<ConnectCard />, { role: "observer", routes: off });
  await screen.findByText(english.messages.connect_off_admin);
  expect(screen.queryByRole("link", { name: "Open Connections" })).toBeNull();
});

it("keeps a company's legal form on one line", () => {
  expect(whole("ProBiznes Konsulting sp. z o.o.")).toBe("ProBiznes Konsulting sp.\u00a0z\u00a0o.o.");
  expect(whole("Bluetec S.A.")).toBe("Bluetec\u00a0S.A.");
  expect(whole("Acme")).toBe("Acme");
});

it("uses one word for one thing in every text", () => {
  const said = (messages: object) => Object.values(messages).map((text) => JSON.stringify(text).replace(/\{\w+\}/g, ""));
  const found = (texts: string[], pattern: RegExp) => texts.filter((text) => pattern.test(text));
  const en = said(english.messages), pl = said(polish.messages);
  expect(found(en, /\b[Pp]roducer/)).toEqual([]);
  expect(found(en, /\b[Ee]mail\b/)).toEqual([]);
  expect(found(pl, /\b[Ee]mail\b/)).toEqual([]);
  expect(found(pl, /leadu|[Bb]ulk|\b[Bb]lok(u|iem)?\b|bonus_def_id/)).toEqual([]);
  expect(found([...en, ...pl], /\w\.\.\./)).toEqual([]);
});
