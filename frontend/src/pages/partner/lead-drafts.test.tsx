import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import contract from "../../../../api/tests/contracts/lead_inbox.json";
import { el, Refusal, show } from "../../test/harness";
import { PartnerLeadsPage } from "./PartnerLeadsPage";
import { PartnerNewLeadPage } from "./PartnerNewLeadPage";

const { draft, list } = contract;
const LIST = "GET /api/lead-drafts";
const ONE = `GET /api/lead-drafts/${draft.draft.id}`;
const SUBMIT = `POST /api/lead-drafts/${draft.draft.id}/submit`;
const base = {
  "GET /api/products": { products: [{ id: 3, name: "ERP", active: 1, offered: 1 }] },
  "GET /api/lead-fields": { fields: [], version: "7" },
  "GET /api/leads": { leads: [] },
  "GET /api/lead-stages": { stages: [] },
  "POST /api/leads/precheck": { duplicate: false },
  [LIST]: list,
};
const leads = (routes = {}, lang = "en") => show(<PartnerLeadsPage />, { role: "partner", lang, routes: { ...base, ...routes } });
const form = (routes = {}, url = `/partner/new-lead?draft=${draft.draft.id}`) =>
  show(<PartnerNewLeadPage />, { role: "partner", url, routes: { ...base, [ONE]: draft, ...routes } });
const value = (id: string) => (el(id) as HTMLInputElement).value;

describe("Drafts read from e-mails", () => {
  it("lists every draft with what is still missing and tells where to write", async () => {
    leads();
    const box = await waitFor(() => {
      expect(el("lead-drafts")).not.toBeNull();
      return el("lead-drafts");
    });
    expect(box).toHaveTextContent(list.inbox.address);
    expect(box).toHaveTextContent("Budex Sp. z o.o.");
    expect(box).toHaveTextContent("To fill in: Contact e-mail");
    expect(within(box).getByRole("link")).toHaveAttribute("href", `/partner/new-lead?draft=${list.drafts[0]!.id}`);
  });

  it("stays out of the way where the producer has no lead inbox", async () => {
    const { asked } = leads({ [LIST]: { inbox: null, drafts: [] } });
    await waitFor(() => expect(asked("/api/lead-drafts")).toHaveLength(1));
    await screen.findByRole("button", { name: /in sales|sales/i });
    expect(el("lead-drafts")).toBeNull();
  });

  it("keeps the leads on the screen when the drafts cannot be read", async () => {
    leads({ [LIST]: new Refusal(500) });
    await screen.findByRole("button", { name: /in sales|sales/i });
    expect(el("lead-drafts")).toBeNull();
  });

  it("fills the form next to the e-mail and marks what is missing", async () => {
    const { container } = form();
    await waitFor(() => expect(value("lead-company")).toBe("Budex Sp. z o.o."));
    expect(value("lead-nip")).toBe("5260250995");
    expect(value("lead-quantity")).toBe("20");
    // What the e-mail filled in is on the screen, not folded away.
    expect(el("lead-details")).toHaveAttribute("open");
    expect(el("lead-email")).toHaveAttribute("aria-invalid", "true");
    expect(el("lead-company")).not.toHaveAttribute("aria-invalid");
    const mail = el("lead-draft-mail");
    expect(mail).toHaveTextContent("Nowy klient");
    // Whatever the mail contains is text on the screen.
    expect(mail).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(container.querySelector("#lead-draft-mail img")).toBeNull();
    expect(mail).toHaveTextContent("AI model");
  });

  it("submits the checked lead through the draft", async () => {
    const { user, written } = form({ [SUBMIT]: { lead: { id: "LD-1" } } });
    await waitFor(() => expect(value("lead-company")).toBe("Budex Sp. z o.o."));
    await user.type(el("lead-email"), "jan@budex.example");
    await user.click(el("submit-lead-btn"));
    await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent("/partner/leads"));
    const sent = written().find((entry) => entry.url.endsWith("/submit"))!;
    expect(sent.body).toMatchObject({
      company: "Budex Sp. z o.o.", client_email: "jan@budex.example", quantity: 20, product_id: 3, lead_fields_version: "7",
    });
    expect(written().some((entry) => entry.url === "/api/leads")).toBe(false);
  });

  it("keeps what was typed when the server refuses", async () => {
    const { user } = form({ [SUBMIT]: new Refusal(409, "This draft is being submitted right now.") });
    await waitFor(() => expect(value("lead-company")).toBe("Budex Sp. z o.o."));
    await user.type(el("lead-email"), "jan@budex.example");
    await user.click(el("submit-lead-btn"));
    expect(await screen.findByText(/being submitted right now/)).toBeInTheDocument();
    expect(value("lead-email")).toBe("jan@budex.example");
  });

  it("deletes a draft on the second press", async () => {
    const { user, written } = form({ [`DELETE /api/lead-drafts/${draft.draft.id}`]: { ok: true } });
    await waitFor(() => expect(el("lead-draft-discard")).not.toBeNull());
    await user.click(el("lead-draft-discard"));
    expect(written().filter((entry) => entry.method === "DELETE")).toEqual([]);
    await user.click(el("lead-draft-discard"));
    await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent("/partner/leads"));
  });

  it.each([
    ["a finished draft", `/partner/new-lead?draft=${draft.draft.id}`],
    ["a made-up number", "/partner/new-lead?draft=../users"],
  ])("offers an empty form for %s", async (_name, url) => {
    const { asked } = form({ [ONE]: new Refusal(404) }, url);
    expect(await screen.findByText(/already been submitted or deleted/)).toBeInTheDocument();
    expect(value("lead-company")).toBe("");
    expect(asked("users")).toEqual([]);
  });

  it("says that the draft could not be read and tries again", async () => {
    const { user, answers } = form({ [ONE]: new Refusal(500) });
    const again = await screen.findByRole("button", { name: "Try again" });
    answers[ONE] = draft;
    await user.click(again);
    await waitFor(() => expect(value("lead-company")).toBe("Budex Sp. z o.o."));
  });
});
