import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import english from "../../locales/en.json";
import polish from "../../locales/pl.json";
import { DataTable } from "./components/DataTable";
import { Modal } from "./components/Modal";
import { Pagination } from "./components/FormControls";
import { AdminCommissionsPage } from "./pages/admin/AdminCommissionsPage";
import { AdminPartnersPage } from "./pages/admin/AdminPartnersPage";
import { el, show } from "./test/harness";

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

it("opens the commission summary from the dashboard figure", async () => {
  show(<AdminCommissionsPage />, { url: "/admin/commissions?tab=evidence" });
  await waitFor(() => expect(el("tab-evidence")).not.toHaveAttribute("hidden"));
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
