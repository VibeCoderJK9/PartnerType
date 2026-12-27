import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contract from "../../../api/tests/contracts/operations_screens.json";
import { el, found, Refusal, show } from "../test/harness";
import { AdminAffiliatePage } from "./admin/AdminAffiliatePage";
import { PartnerAffiliatePage } from "./partner/PartnerAffiliatePage";

const { writes } = contract;
const [unattributed, clean, flagged] = contract.conversions.items as [object, object, object];
const PARTNER = { id: 2, name: "Test Gold Partner", email: "gold@test.pl" };
const sales = (items: object[], more = {}) => ({ ...contract.conversions, items, total: items.length, ...more });
const adminRoutes = {
  "GET /api/affiliate/conversions*": sales([clean, flagged]),
  "GET /api/affiliate/coupons*": contract.coupons,
  "GET /api/affiliate/links*": contract.links,
  "GET /api/affiliate/settings": contract.affiliate_settings,
  "GET /api/partners": { partners: [PARTNER] },
};
const APPROVE = "/api/affiliate/conversions/approve";
const REJECT = "/api/affiliate/conversions/reject";

const open = (routes: Record<string, unknown> = {}, more: { role?: string; url?: string } = {}) =>
  show(<AdminAffiliatePage />, { routes: { ...adminRoutes, ...routes }, ...more });
const SETTINGS_TAB = { url: "/admin/affiliate#settings" };
const LINKS_TAB = { url: "/admin/affiliate#links" };
const row = async (table: string, text: string) =>
  waitFor(() => {
    const found = [...el(table).querySelectorAll("tbody tr")].find((r) => r.textContent?.includes(text));
    if (!found) throw new Error(`no row with ${text}`);
    return found as HTMLElement;
  });
const button = (box: HTMLElement, name: string) => within(box).getByRole("button", { name });

let confirmed: ReturnType<typeof vi.fn>;
beforeEach(() => {
  confirmed = vi.fn(() => true);
  vi.stubGlobal("confirm", confirmed);
});
afterEach(() => vi.unstubAllGlobals());

describe("Affiliate tabs", () => {
  it("shows orders first and asks for the rest only when it is opened", async () => {
    const { user, asked } = open();
    await row("aff-table", "A-2");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Orders", "Links and codes", "Settings"]);
    expect(asked("/affiliate/links")).toHaveLength(0);
    await user.click(screen.getByRole("tab", { name: "Links and codes" }));
    await row("aff-links-table", "/pricing");
    expect(screen.getByTestId("address")).toHaveTextContent("#links");
    // Forms wait behind Add.
    expect(el("aff-code-partner")).toBeNull();
    expect(el("aff-link-partner")).toBeNull();
  });

  it("starts the settings with the switch and four fields", async () => {
    open({}, SETTINGS_TAB);
    await found("aff-enabled");
    expect(document.querySelectorAll("#tab-settings :is(input, select, textarea)")).toHaveLength(5);
    expect(el("affiliate-settings")).toHaveTextContent("Every order waits for you");
    expect(el("affiliate-settings")).toHaveTextContent("4 of 4 rules on");
  });
});

describe("Affiliate sales", () => {
  it("opens on the orders that wait, with their source, amounts and commission", async () => {
    const { asked } = open();
    const order = await row("aff-table", "A-2");
    expect(order).toHaveTextContent("Link: Newsletter");
    expect(order).toHaveTextContent("PLN 1,000.00");
    expect(order).toHaveTextContent("PLN 70.00");
    expect(order).toHaveTextContent("Waiting for approval");
    expect(asked("/conversions")[0]).toBe("/api/affiliate/conversions?page=1&status=pending");
  });

  it("follows a link from a notification to the orders to review", async () => {
    const { asked } = open({}, { url: "/pages/admin/affiliate.html?status=review" });
    await row("aff-table", "A-1");
    expect(asked("/conversions")[0]).toBe("/api/affiliate/conversions?page=1&review=1");
    expect(el("aff-status-filter")).toHaveValue("review");
  });

  it("offers every status and re-reads the list from the first page", async () => {
    const { user, asked } = open({ "GET /api/affiliate/conversions*": sales([clean], { total: 120 }) });
    await row("aff-table", "A-2");
    await user.click(button(el("affiliate-sales"), "Next"));
    await waitFor(() => expect(asked("/conversions").at(-1)).toContain("page=2"));
    expect(el("affiliate-sales")).toHaveTextContent("Page 2 of 3");
    await user.selectOptions(el("aff-status-filter"), "refund_after_approval");
    await waitFor(() =>
      expect(asked("/conversions").at(-1)).toBe("/api/affiliate/conversions?page=1&status=refund_after_approval"));
    await user.selectOptions(el("aff-status-filter"), "");
    await waitFor(() => expect(asked("/conversions").at(-1)).toBe("/api/affiliate/conversions?page=1"));
  });

  it("approves an order and says what the server did", async () => {
    const { user, written } = open({
      [`POST ${APPROVE}`]: { results: [{ id: 2, result: "approved" }] },
    });
    await user.click(button(await row("aff-table", "A-2"), "Approve"));
    await waitFor(() => expect(written()).toEqual([{ method: "POST", url: APPROVE, body: { ids: [2] } }]));
    expect(await screen.findByText("Approved", { selector: ".toast *" })).toBeInTheDocument();
  });

  it("never reports success for an order the server left as it was", async () => {
    const { user } = open({ [`POST ${APPROVE}`]: { results: [{ id: 2, result: "partner_inactive" }] } });
    await user.click(button(await row("aff-table", "A-2"), "Approve"));
    expect(await screen.findByText(/Not approved: 1 order/)).toBeInTheDocument();
    expect(screen.queryByText("Approved", { selector: ".toast *" })).toBeNull();
  });

  it("names the reasons before a marked order is approved", async () => {
    const { user, written } = open({ [`POST ${APPROVE}`]: { results: [{ id: 1, result: "approved" }] } });
    const order = await row("aff-table", "A-1");
    expect(order).toHaveTextContent("Buyer's e-mail matches the partner's e-mail");
    confirmed.mockReturnValueOnce(false);
    await user.click(button(order, "Approve"));
    expect(confirmed).toHaveBeenCalledWith(expect.stringContaining("Buyer's e-mail matches"));
    expect(written()).toEqual([]);
    await user.click(button(order, "Approve"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ids: [1], confirm_flagged: true }));
  });

  it("approves many clean orders at once and leaves marked ones out", async () => {
    const { user, written } = open({
      "GET /api/affiliate/conversions*": sales([clean, { ...clean, id: 7, order_id: "A-7" }, flagged]),
      [`POST ${APPROVE}`]: { results: [{ id: 2, result: "approved" }, { id: 7, result: "skipped" }] },
    });
    await user.click(within(await row("aff-table", "A-2")).getByRole("checkbox", { name: "Select order A-2" }));
    await user.click(within(await row("aff-table", "A-7")).getByRole("checkbox"));
    expect(within(await row("aff-table", "A-1")).queryByRole("checkbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Approve selected (2)" }));
    await waitFor(() => expect(written()[0]?.body).toEqual({ ids: [2, 7] }));
    expect(await screen.findByText(/Not changed: 1 order/)).toBeInTheDocument();
  });

  it("counts and approves only selected orders that are on screen", async () => {
    let listed = sales([clean]);
    let release = () => undefined as void;
    let held: Promise<void> | null = null;
    const { user, answers } = open({ "GET /api/affiliate/conversions*": () => listed });
    const real = answers["GET /api/affiliate/conversions*"] as () => unknown;
    answers["GET /api/affiliate/conversions*"] = () => (held ? held.then(real) : real());
    await row("aff-table", "A-2");
    held = new Promise((resolve) => {
      release = resolve;
    });
    listed = sales([{ ...clean, id: 7, order_id: "A-7" }]);
    await user.selectOptions(el("aff-status-filter"), "");
    await user.click(within(await row("aff-table", "A-2")).getByRole("checkbox"));
    expect(el("aff-approve-selected")).not.toBeNull();
    release();
    await row("aff-table", "A-7");
    expect(el("aff-approve-selected")).toBeNull();
  });

  it.each([
    ["a removed partner", { partner_id: null, partner_active: false }, "The partner's account no longer exists"],
    ["erased data", { partner_active: false, partner_state: "erased" }, "The partner's data was erased"],
    ["an inactive partner", { partner_active: false, partner_state: "inactive" }, "The partner is inactive"],
    ["a cancelled first payment", { is_renewal: true, initial_order_cancelled: true }, "The first subscription payment"],
  ])("leaves only Reject for %s", async (_name, change, text) => {
    const { user, written } = open({
      "GET /api/affiliate/conversions*": sales([{ ...clean, ...change }]),
      [`POST ${REJECT}`]: { results: [{ id: 2, result: "rejected" }] },
    });
    const order = await row("aff-table", "A-2");
    expect(order).toHaveTextContent(text);
    expect(within(order).queryByRole("button", { name: "Approve" })).toBeNull();
    await user.click(button(order, "Reject"));
    await waitFor(() => expect(written()[0]).toEqual({ method: "POST", url: REJECT, body: { ids: [2] } }));
  });

  it("blocks renewals when renewal commissions are off", async () => {
    open({ "GET /api/affiliate/conversions*": sales([{ ...clean, is_renewal: true }], { recurring_months: 0 }) });
    expect(await row("aff-table", "A-2")).toHaveTextContent("Renewal commissions are turned off");
  });

  it("gives an order without a partner to one, and says when it then waits for review", async () => {
    const { user, written } = open({
      "GET /api/affiliate/conversions*": sales([unattributed]),
      "POST /api/affiliate/conversions/3/assign": { ...contract.assigned, flags: ["click_orders"] },
    });
    const order = await row("aff-table", "A-3");
    await user.selectOptions(within(order).getByRole("combobox"), "2");
    await user.click(button(order, "Assign"));
    await waitFor(() => expect(written()[0]?.body).toEqual({ partner_id: 2 }));
    expect(await screen.findByText(/waits for review: Several orders from one click/)).toBeInTheDocument();
  });

  it("takes a commission back after one question, unless it was paid or partly refunded", async () => {
    const refunded = { ...clean, status: "refund_after_approval", refunded_amount: "1000.00" };
    const { user, written } = open({
      "GET /api/affiliate/conversions*": sales([
        refunded,
        { ...refunded, id: 8, order_id: "A-8", commission_paid: true },
        { ...refunded, id: 9, order_id: "A-9", refunded_amount: "10.00" },
      ]),
    });
    expect(await row("aff-table", "A-8")).toHaveTextContent("Commission already paid");
    expect(await row("aff-table", "A-9")).toHaveTextContent("Partly refunded");
    expect(await row("aff-table", "A-9")).toHaveTextContent("refunded PLN 10.00");
    await user.click(button(await row("aff-table", "A-2"), "Reverse commission"));
    expect(confirmed).toHaveBeenCalled();
    await waitFor(() => expect(written()[0]?.url).toBe("/api/affiliate/conversions/2/reverse"));
  });

  it("lets other staff read without deciding anything", async () => {
    const { user } = open({ "GET /api/affiliate/settings": new Refusal(403) }, { role: "manager" });
    const order = await row("aff-table", "A-2");
    expect(within(order).queryByRole("button")).toBeNull();
    expect(within(order).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Links and codes" }));
    await row("aff-links-table", "/pricing");
    expect(el("aff-code-open")).toBeNull();
    expect(el("aff-link-open")).toBeNull();
  });

  it("says when there are no orders or they cannot be read", async () => {
    const view = open({ "GET /api/affiliate/conversions*": sales([]) });
    expect(await screen.findByText("No orders here.")).toBeInTheDocument();
    view.unmount();
    open({ "GET /api/affiliate/conversions*": new Refusal(500) });
    expect(await screen.findByText("The orders could not be loaded.")).toBeInTheDocument();
  });
});

describe("Affiliate codes and links", () => {
  it("assigns a discount code with its Stripe id and revokes one", async () => {
    const { user, written } = open({}, LINKS_TAB);
    const code = await row("aff-codes-table", "SUMMER10");
    expect(code).toHaveTextContent("promo_1ContractTest");
    await user.click(el("aff-code-open"));
    await user.selectOptions(el("aff-code-partner"), "2");
    await user.type(el("aff-code-text"), writes.coupon.code);
    await user.type(el("aff-code-promo"), writes.coupon.stripe_promotion_code_id);
    await user.click(el("aff-code-add"));
    await waitFor(() =>
      expect(written()[0]).toEqual({ method: "POST", url: "/api/affiliate/coupons", body: { partner_id: 2, ...writes.coupon } }));
    await waitFor(() => expect(el("aff-code-text")).toBeNull());
    await user.click(button(await row("aff-codes-table", "SUMMER10"), "Revoke"));
    await waitFor(() => expect(written()[1]?.url).toBe("/api/affiliate/coupons/1/revoke"));
    expect(confirmed).toHaveBeenCalledWith(expect.stringContaining("SUMMER10"));
  });

  it("keeps what was typed when the code is refused", async () => {
    const { user } = open({ "POST /api/affiliate/coupons": new Refusal(409, "This code is taken") }, LINKS_TAB);
    await row("aff-codes-table", "SUMMER10");
    await user.click(el("aff-code-open"));
    await user.selectOptions(el("aff-code-partner"), "2");
    await user.type(el("aff-code-text"), "TAKEN");
    await user.click(el("aff-code-add"));
    expect(await screen.findByText("This code is taken")).toBeInTheDocument();
    expect(el("aff-code-text")).toHaveValue("TAKEN");
  });

  it("shows each partner link with its results, QR codes and a switch-off", async () => {
    const { user, written, asked } = open({}, LINKS_TAB);
    const link = await row("aff-links-table", "/pricing");
    expect(link).toHaveTextContent("PLN 140.00");
    expect(within(link).getByRole("link", { name: "QR code, SVG" })).toHaveAttribute(
      "href", `/api/affiliate/links/${contract.links.items[0]!.id}/qr?format=svg`);
    const main = await row("aff-links-table", "Main link");
    expect(within(main).queryByRole("button", { name: "Switch off" })).toBeNull();
    await user.click(el("aff-link-open"));
    await user.selectOptions(el("aff-link-partner"), "2");
    await user.type(el("aff-link-name"), writes.admin_link.name);
    await user.type(el("aff-link-page"), writes.admin_link.landing_path);
    await user.click(el("aff-link-create"));
    await waitFor(() =>
      expect(written()[0]).toEqual({ method: "POST", url: "/api/affiliate/links", body: { partner_id: 2, ...writes.admin_link } }));
    await user.click(button(await row("aff-links-table", "/pricing"), "Switch off"));
    await waitFor(() => expect(written()[1]?.url).toBe(`/api/affiliate/links/${contract.links.items[0]!.id}/revoke`));
    await user.selectOptions(el("aff-links-filter-partner"), "2");
    await user.selectOptions(el("aff-links-filter-status"), "revoked");
    await waitFor(() => expect(asked("/affiliate/links?").at(-1)).toBe("/api/affiliate/links?page=1&partner_id=2&status=revoked"));
  });
});

describe("Affiliate settings", () => {
  it("saves each group of settings on its own and re-reads the sales", async () => {
    const { user, written, asked } = open({ "PATCH /api/affiliate/settings": contract.affiliate_settings });
    await row("aff-table", "A-2");
    const before = asked("/conversions").length;
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await waitFor(() => expect(el("aff-shop-url")).toHaveValue(writes.affiliate_settings.shop_url));
    await user.click(el("aff-save"));
    await user.click(el("aff-approval-open"));
    await user.click(el("aff-approval-save"));
    await user.click(el("aff-rules-open"));
    await user.click(el("aff-rules-save"));
    await waitFor(() => expect(written()).toHaveLength(3));
    const { enabled: _switch, ...fields } = writes.affiliate_settings;
    expect(Object.assign({}, ...written().map((one) => one.body as object))).toEqual(fields);
    expect(written()[0]?.body).toEqual({
      shop_url: fields.shop_url, cookie_days: fields.cookie_days,
      recurring_months: fields.recurring_months, max_links: fields.max_links,
    });
    await waitFor(() => expect(asked("/conversions").length).toBeGreaterThan(before));
  });

  it("asks for the numbers of a rule only while the rule is on", async () => {
    const { user } = open({}, SETTINGS_TAB);
    await user.click(await found("aff-rules-open"));
    expect(el("aff-fast-purchase-seconds")).not.toBeNull();
    await user.click(el("aff-flag-fast-purchase"));
    expect(el("aff-fast-purchase-seconds")).toBeNull();
  });

  it("switches the programme at once, and shows the stored state after a refusal", async () => {
    const { user, written } = open({ "PATCH /api/affiliate/settings": new Refusal(400, "Enter the shop address first") }, SETTINGS_TAB);
    await waitFor(() => expect(el("aff-enabled")).toBeChecked());
    await user.click(el("aff-enabled"));
    expect(written()[0]?.body).toEqual({ enabled: false });
    expect(await screen.findByText("Enter the shop address first")).toBeInTheDocument();
    expect(el("aff-enabled")).toBeChecked();
  });

  it("shows a new signing secret once and asks before replacing the current one", async () => {
    const { user, answers } = open({ "POST /api/affiliate/secret": contract.affiliate_secret }, SETTINGS_TAB);
    await user.click(await found("aff-shop-open"));
    answers["GET /api/affiliate/settings"] = {
      ...contract.affiliate_settings, secret: { fingerprint: "ptw_example", created_at: "2026-12-23T10:00:00Z" },
    };
    await user.click(el("aff-secret-create"));
    await waitFor(() => expect(el("aff-secret")).toHaveTextContent("ptw_example_secret"));
    await user.click(el("aff-secret-close"));
    expect(el("aff-secret")).not.toHaveTextContent("ptw_example_secret");
    expect(el("aff-secret")).toHaveTextContent("Signing secret ptw_example… is active.");
    await user.click(el("aff-secret-create"));
    expect(el("aff-secret")).toHaveTextContent("The current secret stops working at once");
    await user.click(el("aff-rotate-confirm"));
    await waitFor(() => expect(el("aff-secret")).toHaveTextContent("ptw_example_secret"));
  });

  it("gives the shop its address and code, tests the connection and stores the Stripe secret", async () => {
    const { user, written, answers } = open({
      "POST /api/affiliate/test-event": contract.affiliate_test_event,
      "PUT /api/affiliate/stripe-secret": contract.affiliate_settings,
    }, SETTINGS_TAB);
    await user.click(await found("aff-shop-open"));
    await waitFor(() => expect(el("aff-webhook-url")).toHaveValue(contract.affiliate_settings.webhook_url));
    expect(el("aff-snippet")).toHaveValue(contract.affiliate_settings.snippet);
    await user.click(el("aff-test"));
    expect(await screen.findByText("The test event arrived and its signature is valid.")).toBeInTheDocument();
    answers["POST /api/affiliate/test-event"] = { ok: false, status: 409, error: "The programme is off" };
    await user.click(el("aff-test"));
    expect(await screen.findByText("The programme is off")).toBeInTheDocument();
    await user.click(el("aff-stripe-open"));
    expect(el("aff-stripe-url")).toHaveValue(contract.affiliate_settings.stripe_webhook_url);
    await user.type(el("aff-stripe-secret"), writes.stripe_secret.secret);
    await user.click(el("aff-stripe-save"));
    await waitFor(() => expect(written().at(-1)).toEqual({
      method: "PUT", url: "/api/affiliate/stripe-secret", body: writes.stripe_secret,
    }));
    await waitFor(() => expect(el("aff-stripe-secret")).toHaveValue(""));
  });
});

describe("Partner's affiliate page", () => {
  const me = contract.affiliate_me;
  const partner = (summary: unknown, routes = {}) =>
    show(<PartnerAffiliatePage />, { role: "partner", routes: { "GET /api/affiliate/me": summary, ...routes } });

  it("shows the main link, all results, the codes and the recent orders", async () => {
    partner(me);
    await waitFor(() => expect(el("affiliate-link")).toHaveValue(me.link.url));
    expect(el("affiliate-clicks")).toHaveTextContent("1");
    expect(el("affiliate-purchases")).toHaveTextContent("2");
    expect(el("affiliate-renewals")).toHaveTextContent("0");
    expect(el("affiliate-pending")).toHaveTextContent("PLN 140.00");
    expect(el("affiliate-code-1")).toHaveValue("SUMMER10");
    const order = await row("affiliate-orders", "A-2");
    expect(order).toHaveTextContent("Link");
    expect(order).toHaveTextContent("PLN 70.00");
    expect(order).toHaveTextContent("Waiting for approval");
  });

  it("lists every link with its own results and says how many are left", async () => {
    const { user, written } = partner(me, { "POST /api/affiliate/me/links": me.links[2] });
    const link = await row("affiliate-links-table", "Newsletter");
    expect(link).toHaveTextContent("PLN 140.00");
    expect(el("affiliate-links-card")).toHaveTextContent("Links you can still create: 2");
    await user.type(el("affiliate-link-name"), writes.partner_link.name);
    await user.type(el("affiliate-link-page"), writes.partner_link.landing_path);
    await user.click(el("affiliate-link-create"));
    await waitFor(() =>
      expect(written()[0]).toEqual({ method: "POST", url: "/api/affiliate/me/links", body: writes.partner_link }));
    await user.click(button(await row("affiliate-links-table", "Newsletter"), "Switch off"));
    await waitFor(() => expect(written()[1]?.url).toBe(`/api/affiliate/me/links/${me.links[1]!.id}/revoke`));
  });

  it("closes the form at the limit", async () => {
    partner({ ...me, link_slots_left: 0 });
    await waitFor(() => expect(el("affiliate-links-card")).toHaveTextContent("All 5 links are in use."));
    expect(el("affiliate-link-name")).toBeDisabled();
    expect(el("affiliate-link-create")).toBeDisabled();
  });

  it("starts with one button and no empty results", async () => {
    const fresh = { ...me, link: null, links: [], coupons: [], orders: [], clicks: 0, purchases: 0 };
    const { user, answers } = partner(fresh, { "POST /api/affiliate/me/link": me });
    await waitFor(() => expect(el("affiliate-create-link")).not.toBeNull());
    expect(el("affiliate-purchases")).toBeNull();
    expect(el("affiliate-codes-card")).toBeNull();
    answers["GET /api/affiliate/me"] = me;
    await user.click(el("affiliate-create-link"));
    await waitFor(() => expect(el("affiliate-link")).toHaveValue(me.link.url));
  });

  it("explains a missing main link beside named ones, and selects the text when copying fails", async () => {
    const view = partner({ ...me, link: null });
    expect(await screen.findByText(/Create your main referral link/)).toBeInTheDocument();
    expect(el("affiliate-purchases")).toHaveTextContent("2");
    view.unmount();
    const { container } = partner(me);
    await waitFor(() => expect(el("affiliate-link")).not.toBeNull());
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no"));
    (container.querySelector("#affiliate-link ~ button") as HTMLElement).click();
    expect(await screen.findByText("Could not copy. Select the text and copy it by hand.")).toBeInTheDocument();
    expect(document.activeElement).toBe(el("affiliate-link"));
  });

  it("says when the programme is off or cannot be read", async () => {
    const view = partner({ ...me, enabled: false });
    expect(await screen.findByText(/has not switched the affiliate programme on yet/)).toBeInTheDocument();
    view.unmount();
    partner(new Refusal(500));
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
  });
});
