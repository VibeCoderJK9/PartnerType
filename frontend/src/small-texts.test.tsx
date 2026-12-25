import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import english from "../../locales/en.json";
import polish from "../../locales/pl.json";
import { DataTable } from "./components/DataTable";
import { Modal } from "./components/Modal";
import { Pagination } from "./components/FormControls";
import { AdminCommissionsPage } from "./pages/admin/AdminCommissionsPage";
import { AdminPartnersPage } from "./pages/admin/AdminPartnersPage";
import { useFileSize } from "./pages/knowledge/DocumentList";
import { el, Refusal, show } from "./test/harness";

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
  show(<AdminCommissionsPage />, { url: "/admin/commissions?tab=rates" });
  await waitFor(() => expect(el("tab-rates")).not.toBeNull());
});

it("writes a won deal's commission like every other amount and says when a list is empty", async () => {
  show(<AdminCommissionsPage />, {
    lang: "pl",
    routes: { "GET /api/payouts/pending-wins": { wins: [{ id: "LD-9", company: "MegaCorp", value: 62000, commission: 4340 }] } },
  });
  expect((await screen.findByText("MegaCorp")).closest("tr")).toHaveTextContent(/4\s?340,00\s?zł/);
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
