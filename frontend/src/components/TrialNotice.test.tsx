import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { show } from "../test/harness";
import { AppShell } from "./AppShell";

const page = (area: "admin" | "partner" = "admin") => <AppShell area={area} heading="Leads">content</AppShell>;
const trial = { trial: { ends_on: "2027-01-08", billing_url: "https://panel.example.test/plan/firma-a" } };

describe("trial notice", () => {
  it("tells the administrator the last day and leads to the payment page", async () => {
    show(page(), { lang: "pl", routes: { "GET /api/trial": trial } });
    const notice = await screen.findByRole("status", { name: "Okres próbny" });
    expect(notice).toHaveTextContent("Okres próbny trwa do 8 stycznia 2027 włącznie.");
    expect(screen.getByRole("link", { name: "Wykup plan" })).toHaveAttribute("href", trial.trial.billing_url);
  });

  it("speaks English and works without a payment page", async () => {
    show(page(), { routes: { "GET /api/trial": { trial: { ends_on: "2027-01-08", billing_url: null } } } });
    expect(await screen.findByRole("status", { name: "Trial" })).toHaveTextContent("Your trial runs through 8 January 2027.");
    expect(screen.queryByRole("link", { name: "Buy the plan" })).not.toBeInTheDocument();
  });

  it.each([
    ["a moderator", "manager", "admin"],
    ["a partner", "partner", "partner"],
  ] as const)("asks nothing for %s", async (_who, role, area) => {
    const { sent } = show(page(area), { role, routes: { "GET /api/trial": trial } });
    await screen.findByText("Ada");
    expect(sent.some(({ url }) => url === "/api/trial")).toBe(false);
    expect(screen.queryByRole("status", { name: "Trial" })).not.toBeInTheDocument();
  });

  it("stays away when there is no trial", async () => {
    const { sent } = show(page(), { routes: { "GET /api/trial": { trial: null } } });
    await waitFor(() => expect(sent.some(({ url }) => url === "/api/trial")).toBe(true));
    expect(screen.queryByRole("status", { name: "Trial" })).not.toBeInTheDocument();
  });
});
