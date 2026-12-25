import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../../../api/tests/contracts/operations_screens.json";
import { el, Refusal, show } from "../../test/harness";
import { AdminWebhooksPanel } from "./AdminWebhooksPanel";

const { writes } = contract;
const endpoint = contract.webhooks.endpoints[0]!;
const delivery = contract.deliveries.deliveries[0]!;
const LIST = "/api/webhooks";
const HISTORY = `GET ${LIST}/1/deliveries?limit=50`;
const listed = (change = {}) => ({ ...contract.webhooks, endpoints: [{ ...endpoint, ...change }] });
const open = (routes: Record<string, unknown> = {}) =>
  show(<AdminWebhooksPanel />, { routes: { [`GET ${LIST}`]: listed(), [HISTORY]: contract.deliveries, ...routes } });
const card = () => waitFor(() => {
  const found = document.querySelector<HTMLElement>(".wh-item");
  if (!found) throw new Error("no address yet");
  return found;
});
const press = async (user: ReturnType<typeof show>["user"], name: string) =>
  user.click(within(await card()).getByRole("button", { name }));

afterEach(() => vi.useRealTimers());

describe("Outgoing webhooks", () => {
  it("shows the address, its events, its secret and the last delivery", async () => {
    open({ [`GET ${LIST}`]: listed({ last_success_at: "2026-12-23T10:05:00Z" }) });
    const box = await card();
    expect(box).toHaveTextContent(endpoint.url);
    expect(box).toHaveTextContent("Lead submitted");
    expect(box).toHaveTextContent(`Secret: ${endpoint.secret_fingerprint}…`);
    expect(box).toHaveTextContent(/Last delivery: 23.*2026/);
  });

  it("adds an address and shows its secret this once", async () => {
    const { user, written, answers } = open({
      [`GET ${LIST}`]: { ...contract.webhooks, endpoints: [] },
      [`POST ${LIST}`]: contract.webhook_created,
    });
    expect(await screen.findByText("Configured webhook addresses appear here.")).toBeInTheDocument();
    await user.click(el("wh-add-btn"));
    await user.type(el("wh-url"), writes.webhook.url);
    await user.type(el("wh-description"), writes.webhook.description);
    await user.click(el("wh-save"));
    expect(el("wh-form")).toHaveTextContent("Select at least one event.");
    expect(written()).toEqual([]);
    await user.click(screen.getByLabelText("Lead won"));
    await user.click(screen.getByLabelText("Lead submitted"));
    answers[`GET ${LIST}`] = listed();
    await user.click(el("wh-save"));
    await waitFor(() => expect(written()[0]).toEqual({ method: "POST", url: LIST, body: writes.webhook }));
    await waitFor(() => expect(el("wh-secret-box")).toHaveTextContent("ptwh_example_secret"));
    await user.click(el("wh-secret-done"));
    expect(el("wh-secret-box")).toBeNull();
    await card();
  });

  it("puts a refused address next to its field", async () => {
    const { user } = open({ [`POST ${LIST}`]: new Refusal(400, "raw", "invalid_url") });
    await card();
    await user.click(el("wh-add-btn"));
    await user.type(el("wh-url"), "https://localhost/x");
    await user.click(screen.getByLabelText("Lead won"));
    await user.click(el("wh-save"));
    expect(await screen.findByText(/Enter an https address with a public host name/)).toBeInTheDocument();
    expect(el("wh-url")).toHaveFocus();
  });

  it("closes Add at the limit of addresses", async () => {
    open({ [`GET ${LIST}`]: { ...listed(), max_endpoints: 1 } });
    await card();
    expect(el("wh-add-btn")).toBeDisabled();
  });

  it("edits an address in place", async () => {
    const { user, written } = open({ [`PATCH ${LIST}/1`]: { endpoint: { ...endpoint, description: "Billing" } } });
    await press(user, "Edit");
    expect(el("wh-url")).toHaveValue(endpoint.url);
    await user.clear(el("wh-description"));
    await user.type(el("wh-description"), "Billing");
    await user.click(el("wh-save"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ...writes.webhook, description: "Billing" }));
    await waitFor(async () => expect(await card()).toHaveTextContent("Billing"));
    expect(el("wh-form")).toBeNull();
  });

  it("switches an address off and says why the server did it itself", async () => {
    const { user, written } = open({ [`PATCH ${LIST}/1`]: contract.webhook_changed });
    await press(user, "Switch off");
    await waitFor(() => expect(written()[0]?.body).toEqual(writes.webhook_off));
    await waitFor(async () => expect(within(await card()).getByRole("button", { name: "Switch on" })).toBeInTheDocument());
  });

  it("names an automatic switch-off with its date", async () => {
    open({ [`GET ${LIST}`]: listed({ enabled: false, disabled_reason: "failing", disabled_at: "2026-12-20T08:00:00Z" }) });
    expect(await card()).toHaveTextContent(/Switched off automatically after repeated failures on 20.*2026/);
  });

  it("tells what a test delivery met", async () => {
    const { user, answers } = open({ [`POST ${LIST}/1/test`]: contract.webhook_test });
    await press(user, "Send test");
    await waitFor(async () => expect(await card()).toHaveTextContent("The receiver answered with an error HTTP status. (500)"));
    answers[`POST ${LIST}/1/test`] = { delivered: true, status: 204 };
    await press(user, "Send test");
    await waitFor(async () => expect(await card()).toHaveTextContent("Test delivered (HTTP 204)."));
    answers[`POST ${LIST}/1/test`] = new Refusal(429, "slow down");
    await press(user, "Send test");
    await waitFor(async () => expect(await card()).toHaveTextContent("Too many test deliveries in a minute."));
  });

  it("asks twice before the secret is replaced or the address deleted", async () => {
    const { user, written } = open({ [`POST ${LIST}/1/secret`]: contract.webhook_secret });
    await press(user, "Replace secret");
    expect(written()).toEqual([]);
    await press(user, "Confirm replace secret");
    await waitFor(() => expect(el("wh-secret-box")).toHaveTextContent("ptwh_second_secret"));
    expect(await card()).toHaveTextContent(contract.webhook_secret.secret_fingerprint);
    await press(user, "Delete");
    await press(user, "Confirm delete");
    await waitFor(() => expect(written().at(-1)).toMatchObject({ method: "DELETE", url: `${LIST}/1` }));
    await waitFor(() => expect(document.querySelector(".wh-item")).toBeNull());
  });
});

describe("Delivery history", () => {
  const rows = [
    { ...delivery, id: 4, status: "failed", attempts: 8 },
    { ...delivery, id: 5, type: "webhook.test", is_test: true, status: "delivered", last_error: null, last_status: 200 },
  ];

  it("lists each delivery with its event, attempts, answer and reason", async () => {
    const { user } = open({ [HISTORY]: { deliveries: rows } });
    await press(user, "Delivery history");
    await waitFor(() => expect(document.querySelectorAll(".wh-history tbody tr")).toHaveLength(2));
    const [failed, test] = [...document.querySelectorAll<HTMLElement>(".wh-history tbody tr")];
    expect([...failed!.children].slice(0, 5).map((c) => c.textContent)).toEqual([
      "Lead submitted", "Failed", "8", "500", "The receiver answered with an error HTTP status.",
    ]);
    expect(test).toHaveTextContent("Test deliveryTest");
    expect(within(test!).queryByRole("button")).toBeNull();
    await press(user, "Delivery history");
    expect(document.querySelector(".wh-history")).toBeNull();
  });

  it("sends a delivery again and follows it until it lands", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, written, answers } = open({
      [HISTORY]: { deliveries: rows },
      [`POST ${LIST}/deliveries/4/resend`]: { delivery: { ...contract.resent.delivery, id: 4 } },
    });
    await press(user, "Delivery history");
    await press(user, "Send again");
    expect(written()[0]?.url).toBe(`${LIST}/deliveries/4/resend`);
    await waitFor(async () => expect(await card()).toHaveTextContent("Delivery queued to be sent again."));
    await waitFor(() => expect(document.querySelector(".wh-history")).toHaveTextContent("Pending"));
    answers[HISTORY] = { deliveries: [{ ...delivery, id: 4, status: "delivered", last_status: 200, last_error: null }] };
    await act(() => vi.advanceTimersByTimeAsync(3100));
    await waitFor(() => expect(document.querySelector(".wh-history")).toHaveTextContent("Delivered"));
    const reads = () => document.querySelector(".wh-history")!.textContent;
    const settled = reads();
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(reads()).toBe(settled);
  });

  it("offers no second sending while the address is off, and says when the list cannot be read", async () => {
    const view = open({ [`GET ${LIST}`]: listed({ enabled: false }), [HISTORY]: { deliveries: rows } });
    await press(view.user, "Delivery history");
    await waitFor(() => expect(document.querySelectorAll(".wh-history tbody tr")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    view.unmount();
    const { user } = open({ [HISTORY]: new Refusal(500) });
    await press(user, "Delivery history");
    expect(await screen.findByText("Could not load delivery history.")).toBeInTheDocument();
  });
});
