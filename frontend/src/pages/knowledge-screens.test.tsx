import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import contract from "../../../api/tests/contracts/operations_screens.json";
import { el, Refusal, show } from "../test/harness";
import { AdminKnowledgePage } from "./admin/AdminKnowledgePage";
import { PartnerKnowledgePage } from "./partner/PartnerKnowledgePage";

const { writes, knowledge } = contract;
const doc = knowledge.documents[0]!;
const LIST = "GET /api/knowledge";
const staff = (answer: unknown = knowledge, routes = {}, role = "admin") =>
  show(<AdminKnowledgePage />, { role, routes: { [LIST]: answer, ...routes } });
const card = () => waitFor(() => {
  const found = document.querySelector<HTMLElement>(".kb-card");
  if (!found) throw new Error("no document yet");
  return found;
});
const pdf = () => new File(["%PDF-1.4"], "Price list.pdf", { type: "application/pdf" });

describe("Knowledge base for the team", () => {
  it("shows each document with its kind, size, date and author", async () => {
    staff({ ...knowledge, documents: [{ ...doc, size_bytes: 2_411_724 }] });
    const box = await card();
    expect(box.querySelector(".kb-kind-pdf")).toHaveTextContent("PDF");
    expect(box).toHaveTextContent("New");
    expect(box).toHaveTextContent(/price-list\.pdf · 2\.3 MB · added .*2026 · by Test Admin/);
    expect(within(box).getByRole("link", { name: "Download" })).toHaveAttribute("href", "/api/knowledge/1/file");
    expect(screen.getByText("All active partners can see these documents.")).toBeInTheDocument();
  });

  it("shows how much space is used and warns near the limit", async () => {
    const usage = { ...knowledge.usage, used_bytes: 95 * 1024 * 1024, quota_bytes: 100 * 1024 * 1024 };
    const view = staff({ ...knowledge, usage });
    await waitFor(() => expect(el("kb-usage")).toHaveTextContent("95 MB of 100 MB used"));
    expect(el("kb-usage")).toHaveClass("kb-usage-full");
    view.unmount();
    staff({ ...knowledge, usage: { ...usage, quota_bytes: null } });
    await waitFor(() => expect(el("kb-usage")).toHaveTextContent("The storage limit is set incorrectly on the server."));
  });

  it("adds a file, taking its name as the title", async () => {
    const { user, written } = staff(knowledge, { "POST /api/knowledge": contract.knowledge_added });
    await card();
    await user.click(el("kb-add-btn"));
    expect(el("kb-modal")).toHaveTextContent("up to 10 MB");
    await user.click(el("kb-save-btn"));
    expect(el("kb-modal")).toHaveTextContent("Enter a title.");
    expect(el("kb-modal")).toHaveTextContent("Choose file");
    await user.upload(el("kb-file"), pdf());
    expect(el("kb-modal")).toHaveTextContent("Price list.pdf");
    expect(el("kb-title")).toHaveValue(writes.knowledge_new.title);
    await user.type(el("kb-description"), writes.knowledge_new.description);
    await user.click(el("kb-save-btn"));
    await waitFor(() => expect(written()).toHaveLength(1));
    const { data, ...rest } = written()[0]!.body as Record<string, string>;
    expect(rest).toEqual({
      title: writes.knowledge_new.title, description: writes.knowledge_new.description, filename: "Price list.pdf",
    });
    expect(data).toMatch(/^data:application\/pdf;base64,/);
  });

  it("refuses a file above the server's limit before sending it", async () => {
    const { user, written } = staff({ ...knowledge, usage: { ...knowledge.usage, max_file_bytes: 4 } });
    await card();
    await user.click(el("kb-add-btn"));
    await user.upload(el("kb-file"), pdf());
    await user.click(el("kb-save-btn"));
    expect(el("kb-modal")).toHaveTextContent(/The file can be at most/);
    expect(written()).toEqual([]);
  });

  it("edits the text and deletes after a question", async () => {
    const { user, written } = staff();
    await user.click(within(await card()).getByRole("button", { name: "Edit" }));
    await user.clear(el("kb-title"));
    await user.type(el("kb-title"), writes.knowledge_edit.title);
    await user.clear(el("kb-description"));
    await user.type(el("kb-description"), writes.knowledge_edit.description);
    await user.click(el("kb-save-btn"));
    await waitFor(() => expect(written()[0]).toEqual({ method: "PATCH", url: "/api/knowledge/1", body: writes.knowledge_edit }));
    await user.click(within(await card()).getByRole("button", { name: "Delete" }));
    expect(screen.getByText(/Delete “Price list”\?/)).toBeInTheDocument();
    await user.click(el("kb-delete-confirm"));
    await waitFor(() => expect(written()[1]).toMatchObject({ method: "DELETE", url: "/api/knowledge/1" }));
  });

  it("lets an observer read only", async () => {
    staff(knowledge, {}, "observer");
    const box = await card();
    expect(within(box).queryByRole("button")).toBeNull();
    expect(el("kb-add-btn")).toBeNull();
    expect(el("kb-usage")).toBeNull();
  });

  it("offers another try when the list cannot be read", async () => {
    const { user, answers } = staff(new Refusal(500));
    expect(await screen.findByText("Could not load the knowledge base.")).toBeInTheDocument();
    answers[LIST] = knowledge;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await card();
  });
});

describe("Knowledge base for partners", () => {
  it("lists the materials and searches in them", async () => {
    const { user } = show(<PartnerKnowledgePage />, { role: "partner", routes: { [LIST]: contract.knowledge_partner } });
    const box = await card();
    expect(within(box).queryByRole("button")).toBeNull();
    expect(screen.getByText(/Materials from the producer/)).toBeInTheDocument();
    await user.type(el("kb-search"), "nothing like it");
    expect(screen.getByText("No document matches your search.")).toBeInTheDocument();
    await user.clear(el("kb-search"));
    await user.type(el("kb-search"), "NET");
    await card();
  });

  it("says when there is nothing yet", async () => {
    show(<PartnerKnowledgePage />, { role: "partner", routes: { [LIST]: { documents: [] } } });
    expect(await screen.findByText("The producer has not added any documents yet.")).toBeInTheDocument();
  });
});
