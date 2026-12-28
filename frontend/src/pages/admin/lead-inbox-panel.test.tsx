import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import contract from "../../../../api/tests/contracts/lead_inbox.json";
import { el, Refusal, show } from "../../test/harness";
import { AdminLeadInboxPanel } from "./AdminLeadInboxPanel";

const URL = "/api/lead-inbox";
const open = (change = {}, routes = {}) =>
  show(<AdminLeadInboxPanel />, { routes: { [`GET ${URL}`]: { ...contract.status, ...change }, ...routes } });
const panel = () => waitFor(() => {
  if (!el("int-lead-inbox")) throw new Error("no panel yet");
  return el("int-lead-inbox");
});

describe("Lead inbox settings", () => {
  it("shows the address, the last look and what came in", async () => {
    open();
    const box = await panel();
    expect(box).toHaveTextContent(contract.status.address);
    expect(box).toHaveTextContent("Drafts: 1");
    expect(box).toHaveTextContent("Unknown sender: 1");
    expect(box).toHaveTextContent(/Last checked: .*2026/);
  });

  it("explains who connects the mailbox", async () => {
    open({ configured: false, enabled: false, address: "" });
    expect(await panel()).toHaveTextContent("The person who runs the server connects the mailbox");
    expect(el("li-toggle")).toBeNull();
  });

  it("switches the inbox on and off", async () => {
    const { user, written } = open({ enabled: false }, { [`PATCH ${URL}`]: contract.status });
    await panel();
    await user.click(el("li-toggle"));
    expect(written()).toEqual([{ method: "PATCH", url: URL, body: { enabled: true } }]);
    await waitFor(() => expect(el("li-toggle")).toHaveTextContent("Switch off"));
  });

  it("tests the connection and names the reason", async () => {
    const { user, answers } = open({}, { [`POST ${URL}/test`]: { ok: true, error: "" } });
    await panel();
    await user.click(el("li-test"));
    expect(await screen.findByText("The mailbox answers and the folder is open.")).toBeInTheDocument();
    answers[`POST ${URL}/test`] = { ok: false, error: "sign_in" };
    await user.click(el("li-test"));
    expect(await screen.findByText(/refused the user name or the password/)).toBeInTheDocument();
  });

  it.each(["unreachable", "certificate", "sign_in", "folder", "protocol", "configuration"])(
    "explains the failure %s in words", async (error) => {
      open({ error });
      const box = await panel();
      expect(box.querySelector(".is-error")!.textContent!.length).toBeGreaterThan(20);
      expect(box).not.toHaveTextContent("li_error");
    });

  it("says where the text of the mails goes", async () => {
    open({ reader: "claude" });
    expect(await panel()).toHaveTextContent("Anthropic");
  });

  it("warns while senders are taken at their word", async () => {
    open({ verifies_senders: false });
    expect(await panel()).toHaveTextContent("AUTHSERV_ID");
  });

  it("stays away from anyone the server refuses", async () => {
    const { asked } = open({}, { [`GET ${URL}`]: new Refusal(403) });
    await waitFor(() => expect(asked(URL)).toHaveLength(1));
    expect(el("int-lead-inbox")).toBeNull();
  });
});
