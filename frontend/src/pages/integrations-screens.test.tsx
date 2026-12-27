import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import leadInbox from "../../../api/tests/contracts/lead_inbox.json";
import contract from "../../../api/tests/contracts/operations_screens.json";
import { el, found, Refusal, show } from "../test/harness";
import { AdminSettingsPage } from "./admin/AdminSettingsPage";
import { OAuthConsentPage } from "./auth/OAuthConsentPage";
import { PartnerProfilePage } from "./partner/PartnerProfilePage";

const { writes, integrations } = contract;
const SETTINGS = "/api/integrations/settings";
const KEYS = "/api/integrations/keys";
const key = contract.integration_connections.keys[0]!;
const connection = contract.integration_connections.connections[0]!;
const row = (box: string, text: string) =>
  waitFor(() => {
    const found = [...el(box).querySelectorAll<HTMLElement>("tbody tr")].find((r) => r.textContent?.includes(text));
    if (!found) throw new Error(`no row with ${text}`);
    return found;
  });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Settings › Integrations", () => {
  const open = async (routes: Record<string, unknown> = {}) => {
    const view = show(<AdminSettingsPage />, {
      url: "/admin/settings#integrations",
      routes: {
        "GET /api/settings": { settings: {} },
        "GET /api/products": { products: [] },
        "GET /api/lead-inbox": leadInbox.status,
        "GET /api/webhooks": contract.webhooks,
        [`GET ${SETTINGS}`]: integrations,
        "GET /api/integrations/admin/connections": contract.integration_connections,
        "GET /api/integrations/admin/log?limit=50": contract.integration_log,
        "GET /api/integrations/admin/usage?days=30": contract.integration_usage,
        ...routes,
      },
    });
    await found("tab-integrations");
    return view;
  };

  /** What stands behind "Change" once assistants are on. */
  const change = async (routes: Record<string, unknown> = {}) => {
    const view = await open(routes);
    await view.user.click(await found("int-details"));
    return view;
  };

  it("is four rows while everything is off", async () => {
    await open({
      [`GET ${SETTINGS}`]: { ...integrations, enabled: false },
      "GET /api/integrations/admin/connections": { connections: [], keys: [] },
      "GET /api/lead-inbox": { ...leadInbox.status, configured: false, enabled: false },
      "GET /api/webhooks": { ...contract.webhooks, endpoints: [] },
    });
    await waitFor(() => expect(document.querySelectorAll("#tab-integrations .row-panel")).toHaveLength(4));
    expect([...document.querySelectorAll("#tab-integrations h3")].map((h) => h.textContent)).toEqual(
      ["Claude and ChatGPT", "Leads from e-mails", "API keys", "Webhooks"]);
    expect(document.querySelectorAll("#tab-integrations :is(input, select, table)")).toHaveLength(0);
  });

  it("turns on only after the notice about data leaving the EU is accepted", async () => {
    const { user, written } = await open({
      [`GET ${SETTINGS}`]: { ...integrations, enabled: false },
      [`PATCH ${SETTINGS}`]: integrations,
      "GET /api/integrations/admin/connections": { connections: [], keys: [] },
    });
    await waitFor(() => expect(el("int-switches")).toHaveTextContent("Off"));
    expect(el("int-eu-ack")).toBeNull();
    await user.click(el("int-enabled"));
    expect(el("int-enable-confirm")).toBeDisabled();
    expect(written()).toEqual([]);
    await user.click(el("int-eu-ack"));
    await user.click(el("int-enable-confirm"));
    await waitFor(() => expect(written()[0]).toEqual({ method: "PATCH", url: SETTINGS, body: writes.integrations_on }));
    // Switched on, the row goes straight to how to connect.
    await waitFor(() => expect(el("int-connect")).toBeVisible());
  });

  it("asks before turning off", async () => {
    const { user, written } = await change({ [`PATCH ${SETTINGS}`]: { ...integrations, enabled: false } });
    await user.click(el("int-disable"));
    expect(written()).toEqual([]);
    await user.click(el("int-disable-cancel"));
    await user.click(el("int-disable"));
    await user.click(el("int-disable-confirm"));
    await waitFor(() => expect(written()[0]?.body).toEqual(writes.integrations_off));
    await waitFor(() => expect(el("int-switches")).toHaveTextContent("Off"));
    expect(el("int-connect")).toBeNull();
  });

  it("lets partners connect or not", async () => {
    const { user, written } = await change({ [`PATCH ${SETTINGS}`]: integrations });
    expect(el("int-partners")).toBeChecked();
    await user.click(el("int-partners"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ partners_enabled: false }));
  });

  it("gives the address and the terminal command", async () => {
    await change();
    expect(el("int-mcp-url")).toHaveValue(integrations.mcp_url);
    expect(el("int-connect")).toHaveTextContent(`claude mcp add --transport http partnertype ${integrations.mcp_url}`);
  });

  it("lists live connections and keys, and revokes on the second press", async () => {
    const { user, written } = await change({
      "GET /api/integrations/admin/connections": {
        connections: [connection, { ...connection, id: 9, client_name: "Old app", revoked_at: "2026-12-01T10:00:00Z" }],
        keys: [key],
      },
    });
    const app = await row("int-connections", "Claude");
    expect(app).toHaveTextContent("claude.ai");
    expect(app).toHaveTextContent("Test Gold Partner");
    expect(el("int-connections")).not.toHaveTextContent("Old app");
    await user.click(within(app).getByRole("button", { name: "Revoke", hidden: true }));
    expect(written()).toEqual([]);
    await user.click(within(app).getByRole("button", { name: "Really revoke?", hidden: true }));
    await waitFor(() => expect(written()[0]).toMatchObject({ method: "DELETE", url: "/api/integrations/connections/1" }));
    const kept = await row("int-keys", "BI");
    expect(kept).toHaveTextContent("ptk_exampl…");
    await user.click(within(kept).getByRole("button", { name: "Revoke" }));
    await user.click(within(kept).getByRole("button", { name: "Really revoke?" }));
    await waitFor(() => expect(written()[1]).toMatchObject({ method: "DELETE", url: `${KEYS}/1` }));
  });

  it("creates a key with a name and an expiry and shows it once", async () => {
    const { user, written } = await open({ [`POST ${KEYS}`]: contract.api_key });
    await user.click(await found("int-key-add"));
    expect(el("int-key-expiry")).toHaveValue("90");
    await user.click(el("int-key-create"));
    expect(await screen.findByText("Enter a key name.")).toBeInTheDocument();
    await user.type(el("int-key-name"), writes.api_key.name);
    await user.click(el("int-key-create"));
    await waitFor(() => expect(written()[0]).toEqual({ method: "POST", url: KEYS, body: writes.api_key }));
    await waitFor(() => expect(el("int-key-once")).toHaveTextContent("ptk_example_key"));
    await user.click(el("int-key-close"));
    expect(el("int-key-once")).toBeNull();
  });

  it("chooses the data an assistant may read", async () => {
    const { user, written } = await change({ [`PATCH ${SETTINGS}`]: integrations });
    await waitFor(() => expect(el("int-group-contact")).toBeChecked());
    expect(el("int-group-commissions")).not.toBeChecked();
    expect(el("int-group-base")).toBeNull();
    await user.click(el("int-group-commissions"));
    await user.click(el("int-fields-save"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ field_groups: ["contact", "notes", "commissions"] }));
  });

  it("keeps limits within what the operator allows", async () => {
    const { user, written } = await change({ [`PATCH ${SETTINGS}`]: integrations });
    await waitFor(() => expect(el("int-limit-minute")).toHaveValue(20));
    await user.clear(el("int-limit-minute"));
    await user.type(el("int-limit-minute"), "61");
    await user.click(el("int-limits-save"));
    expect(el("int-limits")).toHaveTextContent("This value is above the operator limit (60).");
    await user.clear(el("int-limit-minute"));
    await user.click(el("int-limits-save"));
    expect(el("int-limits")).toHaveTextContent("Enter a whole number, at least 1.");
    expect(written()).toEqual([]);
    await user.type(el("int-limit-minute"), "20");
    await user.click(el("int-limits-save"));
    await waitFor(() => expect(written()[0]?.body).toEqual(writes.integrations_limits));
  });

  it("shows the calls and the usage, or says which list failed", async () => {
    const view = await change();
    const call = await row("int-log", "/leads");
    expect(call).toHaveTextContent("BI");
    expect(call).toHaveTextContent("OK");
    expect(await row("int-usage", "BI (ptk_D2t27WAm)".slice(0, 2))).toHaveTextContent("1");
    view.unmount();
    await change({ "GET /api/integrations/admin/log?limit=50": new Refusal(500) });
    await waitFor(() => expect(el("int-log")).toHaveTextContent("Could not load this section."));
    await row("int-usage", "BI");
  });

  it("leaves assistants and keys out when the server keeps them from this person", async () => {
    await open({ [`GET ${SETTINGS}`]: new Refusal(403) });
    await waitFor(() => expect(el("int-webhooks")).not.toBeNull());
    expect(el("int-switches")).toBeNull();
    expect(el("int-keys")).toBeNull();
  });
});

describe("Profile › Connect to Claude", () => {
  const me = contract.integrations_me;
  const open = (answer: unknown, routes = {}, role = "partner") =>
    show(<PartnerProfilePage />, { role, routes: { "GET /api/integrations/me": answer, ...routes } });

  it("gives the address, a key form and the person's own keys and applications", async () => {
    const { user, written } = open(me, { [`POST ${KEYS}`]: contract.api_key });
    await waitFor(() => expect(el("connect-mcp-url")).toHaveValue(me.mcp_url));
    await row("connect-keys", "ptk_exampl…");
    await row("connect-connections", "claude.ai");
    await user.type(el("connect-key-name"), writes.api_key.name);
    await user.click(el("connect-key-create"));
    await waitFor(() => expect(written()[0]?.body).toEqual(writes.api_key));
    await waitFor(() => expect(el("connect-key-once")).toHaveTextContent("ptk_example_key"));
  });

  it("stays hidden for a partner who may not connect and has nothing to revoke", async () => {
    const { asked } = open({ ...me, can_connect: false, refusal_code: "partners_disabled", keys: [], connections: [] });
    await waitFor(() => expect(asked("/api/integrations/me")).toHaveLength(1));
    await waitFor(() => expect(el("connect-card")).toBeNull());
  });

  it.each([
    ["integrations_disabled", "The administrator has not turned integrations on yet."],
    ["mfa_setup_required", "Turn on two-step sign-in first"],
    ["role_not_allowed", "Your role cannot connect outside applications."],
  ])("says why connecting is closed: %s", async (code, text) => {
    open({ ...me, can_connect: false, refusal_code: code }, {}, "observer");
    await waitFor(() => expect(el("connect-card")).toHaveTextContent(text));
    expect(el("connect-key-create")).toBeNull();
    // What already exists can still be revoked.
    await row("connect-keys", "BI");
  });

  it("keeps the list and says so when a refresh fails", async () => {
    const { user, answers } = open(me);
    const kept = await row("connect-keys", "BI");
    answers["GET /api/integrations/me"] = new Refusal(500);
    await user.click(within(kept).getByRole("button", { name: "Revoke" }));
    await user.click(within(kept).getByRole("button", { name: "Really revoke?" }));
    await waitFor(() => expect(el("connect-card")).toHaveTextContent("Could not refresh the list."));
    await row("connect-keys", "BI");
  });
});

describe("An application asks to connect", () => {
  const req = "x".repeat(40);
  const REQUEST = `/api/oauth/requests/${req}`;
  const ask = (answer: unknown, routes = {}) =>
    show(<OAuthConsentPage />, {
      role: "partner", url: `/oauth/consent?req=${req}`, routes: { [`GET ${REQUEST}`]: answer, ...routes },
    });

  it("names the application, where it leads and who is connecting", async () => {
    ask(contract.consent_request);
    expect(await screen.findByText("Claude")).toBeInTheDocument();
    expect(screen.getByText("claude.ai")).toBeInTheDocument();
    expect(screen.getByText("Connecting as Test Gold Partner (Partner)")).toBeInTheDocument();
    expect(screen.queryByText(/runs on this computer/)).toBeNull();
    expect(screen.queryByText(/encoded international name/)).toBeNull();
  });

  it("warns about a local application and a disguised address", async () => {
    ask({ ...contract.consent_request, redirect_is_loopback: true, redirect_host_punycode: true });
    expect(await screen.findByText(/runs on this computer/)).toBeInTheDocument();
    expect(screen.getByText(/encoded international name/)).toBeInTheDocument();
  });

  it("goes back to the application after the decision, only to a web address", async () => {
    const go = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
    const { user, written, answers } = ask(contract.consent_request, { [`POST ${REQUEST}/decision`]: { redirect_to: "javascript:alert(1)" } });
    await screen.findByText("Claude");
    await user.click(el("oauth-allow"));
    expect(await screen.findByText("Something went wrong. Please try again in a moment.")).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    answers[`POST ${REQUEST}/decision`] = contract.consent_answer;
    await user.click(el("oauth-allow"));
    await waitFor(() => expect(go).toHaveBeenCalledWith(contract.consent_answer.redirect_to));
    expect(written()[0]).toEqual({ method: "POST", url: `${REQUEST}/decision`, body: writes.consent });
    expect(await screen.findByText("Returning to the application…")).toBeInTheDocument();
  });

  it.each([
    [403, "mfa_setup_required", /turn on two-factor sign-in/],
    [403, "integrations_disabled", /Integrations are turned off/],
    [403, "partners_disabled", /does not allow partners to connect/],
    [403, "role_not_allowed", /Your role cannot connect/],
    [404, undefined, /has expired or was already used/],
    [500, undefined, /Something went wrong/],
  ])("explains a refusal in the reader's language (%s %s)", async (status, code, text) => {
    ask(new Refusal(status, "raw server text", code));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText("raw server text")).toBeNull();
  });
});
