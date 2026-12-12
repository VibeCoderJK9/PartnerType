/* ============================================================
   Affiliate › Sales from referrals
   ============================================================

   The list of shop orders and the administrator's decisions on them. The
   buttons are the administrator's only (the server refuses everyone else
   anyway); order ids and partner names come from outside and stay text.
   ============================================================ */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

globalThis.App = appStub("pl");
globalThis.showToast = vi.fn();
globalThis.ApiClient = { get: vi.fn(), post: vi.fn() };

loadScript("js/admin-affiliate.js");

const pl = dictionary("pl");

function order(overrides = {}) {
  return {
    id: 1, order_id: "A-1001", source: "webhook", status: "pending", amount: "1000.00",
    refunded_amount: null, currency: "PLN", occurred_at: "2026-11-01T10:00:00+00:00",
    partner_id: 5, partner_name: "Anna Partner", lead_id: null, commission: "70.00",
    commission_paid: false, is_renewal: false, flags: [], flags_inherited: [],
    attribution: null, coupon_code: null, coupon_ref: null, link_partner_name: null, ...overrides,
  };
}

function respond(items, partners = [{ id: 5, name: "Anna Partner" }, { id: 6, name: "Jan Partner" }],
  recurringMonths = 12) {
  ApiClient.get.mockReset().mockImplementation((url) => {
    if (url === "/api/partners") return Promise.resolve({ partners });
    return Promise.resolve({
      items, page: 1, per_page: 50, total: items.length, recurring_months: recurringMonths,
    });
  });
}

async function mount(items, role = "admin", recurringMonths = 12) {
  sessionStorage.setItem("ph_session", JSON.stringify({ role }));
  document.body.innerHTML = '<div id="affiliate-sales"></div>';
  respond(items, undefined, recurringMonths);
  // By default the server does what it was asked for every order.
  ApiClient.post.mockReset().mockImplementation((url, body) => {
    const done = { approve: "approved", reject: "rejected" }[url.split("/").pop()];
    return Promise.resolve(done ? { results: body.ids.map((id) => ({ id, result: done })) } : {});
  });
  showToast.mockReset();
  await AffiliateSales.load();
  return document.getElementById("affiliate-sales");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function rowButtons(host, id) {
  const row = host.querySelector(`tr[data-id="${id}"]`);
  return [...row.querySelectorAll("button")].map((button) => button.textContent);
}

describe("affiliate sales", () => {
  beforeEach(() => sessionStorage.clear());

  it("starts with the orders waiting for approval", async () => {
    const host = await mount([order()]);
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/conversions?page=1&status=pending");
    expect(host.textContent).toContain("A-1001");
    expect(host.textContent).toContain("Anna Partner");
    expect(host.textContent).toContain(pl.aff_status_pending);
    expect(rowButtons(host, 1)).toEqual([pl.aff_approve, pl.aff_reject]);
  });

  it("approves one order and reloads the list", async () => {
    const host = await mount([order()]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve", { ids: [1] });
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_approved_toast, "");
  });

  it("approves the selected orders together", async () => {
    const host = await mount([order(), order({ id: 2, order_id: "A-1002" })]);
    for (const box of host.querySelectorAll('input[type="checkbox"]')) {
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    }
    const bulk = document.getElementById("aff-approve-selected");
    expect(bulk.textContent).toBe(App.t("aff_approve_selected", { count: 2 }));
    bulk.click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve", { ids: [1, 2] });
  });

  it("says an approval was refused because the partner is inactive", async () => {
    const host = await mount([order()]);
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "partner_inactive", status: "pending" }] });
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_partner_inactive",
      { orders: App.pluralize(1, "unit_order") }), "");
  });

  it("reports a bulk approval order by order", async () => {
    const host = await mount([order(), order({ id: 2, order_id: "A-1002" }),
      order({ id: 3, order_id: "A-1003" })]);
    for (const box of host.querySelectorAll('input[type="checkbox"]')) {
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    }
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "approved" }, { id: 2, result: "skipped", status: "approved" },
      { id: 3, result: "skipped", status: "refunded" }] });
    document.getElementById("aff-approve-selected").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_approved_toast,
      App.pluralize(1, "unit_order"));
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_skipped",
      { orders: App.pluralize(2, "unit_order") }), "");
  });

  it("does not call a rejection done when the order was already decided", async () => {
    const host = await mount([order()]);
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "skipped", status: "approved" }] });
    host.querySelectorAll('tr[data-id="1"] button')[1].click();
    await flush();
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_skipped",
      { orders: App.pluralize(1, "unit_order") }), "");
  });

  it("rejects an order", async () => {
    const host = await mount([order()]);
    host.querySelectorAll('tr[data-id="1"] button')[1].click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/reject", { ids: [1] });
  });

  it("assigns an order without a partner", async () => {
    const host = await mount([order({ status: "unattributed", partner_id: null, partner_name: null,
      commission: null })]);
    expect(host.textContent).toContain(pl.aff_no_partner);
    const select = host.querySelector('tr[data-id="1"] select');
    select.value = "6";
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/1/assign", { partner_id: 6 });
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_assigned_toast, "");
  });

  /** Mount an unassigned order, choose partner 6 and press Assign with the given answer. */
  async function assignWithAnswer(answer) {
    const host = await mount([order({ status: "unattributed", partner_id: null, partner_name: null,
      commission: null })]);
    ApiClient.post.mockImplementation((url) => (url.endsWith("/assign")
      ? Promise.resolve(answer) : Promise.resolve({})));
    host.querySelector('tr[data-id="1"] select').value = "6";
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    return host;
  }

  it("tells the administrator why an assigned order waits for review", async () => {
    ApiClient.get.mockClear();
    await assignWithAnswer({ id: 1, status: "pending", partner_id: 6, flags: ["refund_share"] });
    expect(showToast).toHaveBeenCalledWith("warning",
      App.t("aff_assigned_review", { reasons: pl.aff_flag_refund_share }), "", 8000);
    expect(showToast).not.toHaveBeenCalledWith("success", pl.aff_assigned_toast, "");
    // The list is read again after the assignment, as after every decision.
    expect(ApiClient.get.mock.calls.filter(([url]) => url.startsWith("/api/affiliate/conversions"))
      .length).toBeGreaterThan(1);
  });

  it("names each reason once and reads an unknown code as another reason", async () => {
    await assignWithAnswer({ id: 1, status: "pending", partner_id: 6,
      flags: ["refund_share", "<img src=x onerror=alert(1)>", "refund_share"] });
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_assigned_review",
      { reasons: [pl.aff_flag_refund_share, pl.aff_flag_other].join("; ") }), "", 8000);
  });

  it("does not report a saved assignment as failed when its message cannot be shown", async () => {
    ApiClient.get.mockClear();
    const host = await mount([order({ status: "unattributed", partner_id: null, partner_name: null,
      commission: null })]);
    ApiClient.post.mockImplementation((url) => Promise.resolve(url.endsWith("/assign")
      ? { id: 1, status: "pending", partner_id: 6, flags: ["refund_share"] } : {}));
    showToast.mockImplementationOnce(() => { throw new Error("toast broke"); });
    host.querySelector('tr[data-id="1"] select').value = "6";
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_assigned_toast, "");
    expect(showToast).not.toHaveBeenCalledWith("error", expect.anything(), expect.anything());
    expect(ApiClient.get.mock.calls.filter(([url]) => url.startsWith("/api/affiliate/conversions"))
      .length).toBeGreaterThan(1);
  });

  it("keeps the success message when the assigned order has no reason", async () => {
    await assignWithAnswer({ id: 1, status: "pending", partner_id: 6, flags: [] });
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_assigned_toast, "");
    expect(showToast).not.toHaveBeenCalledWith("warning", expect.anything(), expect.anything());
  });

  it("words the assignment message and the refund-share hint as decided in both languages", () => {
    expect(dictionary("pl").aff_assigned_review).toBe("Zamówienie czeka na sprawdzenie: {reasons}");
    expect(dictionary("en").aff_assigned_review).toBe("The order waits for review: {reasons}");
    expect(dictionary("pl").aff_flag_refund_share_hint).toBe("Sprawdza ostatnie zamówienia "
      + "jednorazowe i pierwsze płatności partnera, gdy przychodzi nowe zamówienie albo "
      + "administrator przypisuje zamówienie ręcznie.");
    expect(dictionary("en").aff_flag_refund_share_hint).toBe("Looks at the partner's recent "
      + "one-time orders and first payments when a new order arrives or an administrator "
      + "assigns an order by hand.");
  });

  it("does not assign until a partner is chosen", async () => {
    const host = await mount([order({ status: "unattributed", partner_id: null })]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(ApiClient.post).not.toHaveBeenCalled();
  });

  it("offers to reverse an unpaid commission refunded after approval", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ status: "refund_after_approval", refunded_amount: "1000.00" })]);
    expect(host.textContent).toContain(App.t("aff_refunded_amount", { amount: "" }).trim());
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).toHaveBeenCalledWith(App.t("aff_reverse_q", { order: "A-1001" }));
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/1/reverse", {});
  });

  it("reverses nothing when the administrator says no", async () => {
    window.confirm = vi.fn(() => false);
    const host = await mount([order({ status: "refund_after_approval", refunded_amount: "1000.00" })]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(ApiClient.post).not.toHaveBeenCalled();
  });

  it("forgets the selection when the page changes", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-sales"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => {
      if (url === "/api/partners") return Promise.resolve({ partners: [] });
      return Promise.resolve({ items: [order()], page: 1, per_page: 50, total: 120 });
    });
    await AffiliateSales.load();
    const host = document.getElementById("affiliate-sales");
    const box = host.querySelector('input[type="checkbox"]');
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(document.getElementById("aff-approve-selected")).not.toBeNull();
    const next = [...host.querySelectorAll("button")].find((b) => b.textContent === pl.aff_next);
    next.click();
    await flush();
    expect(document.getElementById("aff-approve-selected")).toBeNull();
  });

  it("opens on the status named in the link", async () => {
    window.history.replaceState({}, "", "/pages/admin/affiliate.html?status=refund_after_approval");
    try {
      await mount([order({ status: "refund_after_approval" })]);
      expect(ApiClient.get).toHaveBeenCalledWith(
        "/api/affiliate/conversions?page=1&status=refund_after_approval");
      expect(document.getElementById("aff-status-filter").value).toBe("refund_after_approval");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("ignores an unknown status in the link", async () => {
    window.history.replaceState({}, "", "/?status=<script>");
    try {
      await mount([order()]);
      expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/conversions?page=1&status=pending");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("only informs when that commission is already paid", async () => {
    const host = await mount([order({ status: "refund_after_approval", commission_paid: true })]);
    expect(rowButtons(host, 1)).toEqual([]);
    expect(host.textContent).toContain(pl.aff_paid_info);
  });

  it("only informs about a partial refund after approval", async () => {
    const host = await mount([order({ status: "refund_after_approval", refunded_amount: "250.00" })]);
    expect(rowButtons(host, 1)).toEqual([]);
    expect(host.textContent).toContain(pl.aff_partial_info);
  });

  it("explains why the order of an inactive partner cannot be approved", async () => {
    const host = await mount([order({ partner_active: false, partner_state: "inactive" })]);
    expect(rowButtons(host, 1)).toEqual([pl.aff_reject]);
    expect(host.textContent).toContain(pl.aff_partner_inactive_info);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("never suggests reactivating an erased partner", async () => {
    const host = await mount([order({ partner_active: false, partner_state: "erased" })]);
    expect(rowButtons(host, 1)).toEqual([pl.aff_reject]);
    expect(host.textContent).toContain(pl.aff_partner_erased_info);
    expect(host.textContent).not.toContain(pl.aff_partner_inactive_info);
  });

  it("says the partner no longer exists when the account was deleted", async () => {
    const host = await mount([order({ partner_id: null, partner_name: null, partner_active: false,
      partner_state: null, commission: null })]);
    expect(rowButtons(host, 1)).toEqual([pl.aff_reject]);
    expect(host.textContent).toContain(pl.aff_partner_removed_info);
    expect(host.textContent).not.toContain(pl.aff_partner_inactive_info);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("shows no decision buttons to a moderator", async () => {
    const host = await mount([order(), order({ id: 2, status: "unattributed" })], "manager");
    expect(rowButtons(host, 1)).toEqual([]);
    expect(rowButtons(host, 2)).toEqual([]);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("filters by status", async () => {
    const host = await mount([order()]);
    const select = document.getElementById("aff-status-filter");
    select.value = "approved";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/conversions?page=1&status=approved");
    select.value = "";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/conversions?page=1");
    expect(host).toBeTruthy();
  });

  it("says when there is nothing to show or the list failed", async () => {
    let host = await mount([]);
    expect(host.textContent).toContain(pl.aff_empty);
    ApiClient.get.mockRejectedValue(new Error("500"));
    document.getElementById("aff-status-filter").dispatchEvent(new Event("change"));
    await flush();
    host = document.getElementById("affiliate-sales");
    expect(host.textContent).toContain(pl.aff_load_failed);
  });

  it("reports a refused decision", async () => {
    const host = await mount([order()]);
    ApiClient.post.mockRejectedValue(new Error("There is no active won stage."));
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed,
      "There is no active won stage.");
  });

  it("keeps order ids and partner names as text", async () => {
    const host = await mount([order({ order_id: "<img src=x onerror=alert(1)>",
      partner_name: "<b>Partner</b>" })]);
    expect(host.querySelector("img, b")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("marks renewal rows with a badge and leaves first payments plain", async () => {
    const host = await mount([
      order({ id: 1, order_id: "A-1001", is_renewal: false }),
      order({ id: 2, order_id: "A-1002", is_renewal: true }),
    ]);
    const firstRow = host.querySelector('tr[data-id="1"]');
    const renewalRow = host.querySelector('tr[data-id="2"]');
    expect(firstRow.textContent).not.toContain(pl.aff_renewal_badge);
    expect(renewalRow.textContent).toContain("A-1002");
    expect(renewalRow.textContent).toContain(pl.aff_renewal_badge);
    expect(rowButtons(host, 2)).toEqual([pl.aff_approve, pl.aff_reject]);
    expect(renewalRow.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  it("blocks approval and hides checkbox on pending renewals when recurring months is 0", async () => {
    const host = await mount([
      order({ id: 1, order_id: "A-1001", is_renewal: false }),
      order({ id: 2, order_id: "A-1002", is_renewal: true }),
    ], "admin", 0);
    expect(rowButtons(host, 1)).toEqual([pl.aff_approve, pl.aff_reject]);
    expect(host.querySelector('tr[data-id="1"] input[type="checkbox"]')).not.toBeNull();
    const renewalRow = host.querySelector('tr[data-id="2"]');
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
    expect(renewalRow.textContent).toContain(pl.aff_recurring_disabled_info);
    expect(renewalRow.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("says an approval was refused when renewal commissions are turned off", async () => {
    const host = await mount([order({ id: 1, order_id: "A-1002", is_renewal: true })]);
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "recurring_disabled", status: "pending" }] });
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_recurring_disabled",
      { orders: App.pluralize(1, "unit_order") }), "");
  });

  it("renders hostile order_id on a renewal row strictly as text", async () => {
    const hostile = '<script>window.pwned=1</script><img src=x onerror="alert(1)">';
    const host = await mount([order({ id: 2, order_id: hostile, is_renewal: true })]);
    expect(host.querySelector("script, img")).toBeNull();
    expect(host.textContent).toContain(hostile);
    expect(host.textContent).toContain(pl.aff_renewal_badge);
    expect(window.pwned).toBeUndefined();
  });

  it("pages through a long list", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-sales"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => (url === "/api/partners"
      ? Promise.resolve({ partners: [] })
      : Promise.resolve({ items: [order()], page: 1, per_page: 50, total: 120 })));
    await AffiliateSales.load();
    const host = document.getElementById("affiliate-sales");
    expect(host.textContent).toContain(App.t("aff_page", { page: 1, pages: 3 }));
    [...host.querySelectorAll("button")].find((b) => b.textContent === pl.aff_next).click();
    await flush();
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/conversions?page=2&status=pending");
  });

  it("reloads while preserving the active status filter and page", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-sales"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => (url === "/api/partners"
      ? Promise.resolve({ partners: [] })
      : Promise.resolve({ items: [order({ status: "approved" })], page: 1, per_page: 50, total: 120,
        recurring_months: 12 })));
    await AffiliateSales.load();
    const host = document.getElementById("affiliate-sales");
    const select = document.getElementById("aff-status-filter");
    select.value = "approved";
    select.dispatchEvent(new Event("change"));
    await flush();
    [...host.querySelectorAll("button")].find((b) => b.textContent === pl.aff_next).click();
    await flush();
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/conversions?page=2&status=approved");

    ApiClient.get.mockClear();
    await AffiliateSales.reload();
    expect(ApiClient.get).toHaveBeenCalledTimes(1);
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/conversions?page=2&status=approved");
    expect(document.getElementById("aff-status-filter").value).toBe("approved");
  });

  it("reloads pending renewals from recurring 12 to 0 and clears stale bulk selection", async () => {
    const items = [
      order({ id: 1, order_id: "A-1001", is_renewal: false }),
      order({ id: 2, order_id: "A-1002", is_renewal: true }),
    ];
    const host = await mount(items, "admin", 12);
    const renewalBox = host.querySelector('tr[data-id="2"] input[type="checkbox"]');
    expect(renewalBox).not.toBeNull();
    renewalBox.checked = true;
    renewalBox.dispatchEvent(new Event("change"));
    expect(document.getElementById("aff-approve-selected")).not.toBeNull();

    respond(items, undefined, 0);
    await AffiliateSales.reload();

    expect(document.getElementById("aff-approve-selected")).toBeNull();
    expect(rowButtons(host, 1)).toEqual([pl.aff_approve, pl.aff_reject]);
    const renewalRow = host.querySelector('tr[data-id="2"]');
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
    expect(renewalRow.querySelector('input[type="checkbox"]')).toBeNull();
    expect(renewalRow.textContent).toContain(pl.aff_recurring_disabled_info);
  });

  it("reloads pending renewals from recurring 0 to 12 and restores approval controls", async () => {
    const items = [order({ id: 2, order_id: "A-1002", is_renewal: true })];
    const host = await mount(items, "admin", 0);
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
    expect(host.querySelector('tr[data-id="2"] input[type="checkbox"]')).toBeNull();

    respond(items, undefined, 12);
    await AffiliateSales.reload();

    const renewalRow = host.querySelector('tr[data-id="2"]');
    expect(rowButtons(host, 2)).toEqual([pl.aff_approve, pl.aff_reject]);
    expect(renewalRow.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(renewalRow.textContent).not.toContain(pl.aff_recurring_disabled_info);
  });

  it("skips reload requests when #affiliate-sales is not in the DOM", async () => {
    document.body.innerHTML = "";
    ApiClient.get.mockReset();
    await AffiliateSales.reload();
    expect(ApiClient.get).not.toHaveBeenCalled();
  });

  it("keeps the latest response when overlapping reloads resolve out of order", async () => {
    const host = await mount([order({ id: 1, order_id: "A-1001" })], "admin", 12);
    let resolveFirst;
    let resolveSecond;
    ApiClient.get.mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const firstReload = AffiliateSales.reload();
    const secondReload = AffiliateSales.reload();

    resolveSecond({
      items: [order({ id: 2, order_id: "A-NEW", is_renewal: true })],
      page: 1, per_page: 50, total: 1, recurring_months: 0,
    });
    await secondReload;
    expect(host.textContent).toContain("A-NEW");
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);

    resolveFirst({
      items: [order({ id: 3, order_id: "A-STALE", is_renewal: true })],
      page: 1, per_page: 50, total: 1, recurring_months: 12,
    });
    await firstReload;

    expect(host.textContent).toContain("A-NEW");
    expect(host.textContent).not.toContain("A-STALE");
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
  });

  it("clears a renewal selected while a recurring 12 to 0 reload is in flight", async () => {
    const items = [
      order({ id: 1, order_id: "A-1001", is_renewal: false }),
      order({ id: 2, order_id: "A-1002", is_renewal: true }),
    ];
    const host = await mount(items, "admin", 12);
    let resolveReload;
    ApiClient.get.mockReset().mockImplementationOnce(
      () => new Promise((resolve) => { resolveReload = resolve; }),
    );

    const pendingReload = AffiliateSales.reload();

    const renewalBox = host.querySelector('tr[data-id="2"] input[type="checkbox"]');
    expect(renewalBox).not.toBeNull();
    renewalBox.checked = true;
    renewalBox.dispatchEvent(new Event("change"));
    expect(document.getElementById("aff-approve-selected")).not.toBeNull();

    resolveReload({ items, page: 1, per_page: 50, total: items.length, recurring_months: 0 });
    await pendingReload;

    expect(document.getElementById("aff-approve-selected")).toBeNull();
    expect(host.querySelector('tr[data-id="2"] input[type="checkbox"]')).toBeNull();
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
  });

  it("hides approve and bulk checkbox on pending renewals when the first payment was cancelled", async () => {
    const host = await mount([
      order({ id: 1, order_id: "A-1001", is_renewal: false, initial_order_cancelled: false }),
      order({ id: 2, order_id: "A-1002", is_renewal: true, initial_order_cancelled: true }),
      order({ id: 3, order_id: "A-1003", is_renewal: true, initial_order_cancelled: false }),
    ], "admin", 12);

    const cancelledRow = host.querySelector('tr[data-id="2"]');
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
    expect(cancelledRow.querySelector('input[type="checkbox"]')).toBeNull();
    expect(pl.aff_initial_cancelled_info).toBeTruthy();
    expect(cancelledRow.textContent).toContain(pl.aff_initial_cancelled_info);

    const healthyRow = host.querySelector('tr[data-id="3"]');
    expect(rowButtons(host, 3)).toEqual([pl.aff_approve, pl.aff_reject]);
    expect(healthyRow.querySelector('input[type="checkbox"]')).not.toBeNull();
  });

  it("shows the cancelled first-payment message even when recurring months is 0", async () => {
    const host = await mount([
      order({ id: 2, order_id: "A-1002", is_renewal: true, initial_order_cancelled: true }),
    ], "admin", 0);

    const cancelledRow = host.querySelector('tr[data-id="2"]');
    expect(rowButtons(host, 2)).toEqual([pl.aff_reject]);
    expect(cancelledRow.querySelector('input[type="checkbox"]')).toBeNull();
    expect(pl.aff_initial_cancelled_info).toBeTruthy();
    expect(cancelledRow.textContent).toContain(pl.aff_initial_cancelled_info);
    expect(cancelledRow.textContent).not.toContain(pl.aff_recurring_disabled_info);
  });

  it("shows a warning toast when approval returns initial_order_cancelled", async () => {
    const host = await mount([
      order({ id: 2, order_id: "A-1002", is_renewal: true, initial_order_cancelled: false }),
    ], "admin", 12);
    ApiClient.post.mockResolvedValue({ results: [
      { id: 2, result: "initial_order_cancelled", status: "pending" }] });
    host.querySelector('tr[data-id="2"] button').click();
    await flush();
    expect(pl.aff_result_initial_cancelled).toBeTruthy();
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_initial_cancelled",
      { orders: App.pluralize(1, "unit_order") }), "");
  });

  describe("attribution", () => {
    const orderCellOf = (host, id) => host.querySelector(`tr[data-id="${id}"]`)
      .querySelectorAll("td")[1];
    const badgesOf = (cell) => [...cell.querySelectorAll(".badge")].map((b) => b.textContent);
    const linesOf = (cell) => [...cell.querySelectorAll(".text-xs")].map((n) => n.textContent);

    it("marks a link order with a Link badge", async () => {
      const host = await mount([order({ attribution: "link" })]);
      const cell = orderCellOf(host, 1);
      expect(cell.textContent).toContain("A-1001");
      expect(badgesOf(cell)).toEqual([pl.aff_attr_link]);
      expect(linesOf(cell)).toEqual([]);
    });

    it("names the link that brought the order", async () => {
      const host = await mount([order({ attribution: "link", link_id: 7, link_name: "Newsletter",
        link_revoked: false })]);
      const cell = orderCellOf(host, 1);
      expect(badgesOf(cell)).toEqual([pl.aff_attr_link]);
      expect(linesOf(cell)).toEqual([App.t("aff_order_link", { name: "Newsletter" })]);
      expect(linesOf(cell)).toEqual(["Link: Newsletter"]);
    });

    it("words the source lines as decided in both languages", () => {
      const en = dictionary("en");
      expect(en.aff_order_link).toBe("Link: {name}");
      expect(en.aff_order_link_off).toBe("Link: {name} (switched off)");
      expect(en.aff_order_main_link_off).toBe("Main link (switched off)");
      expect(en.aff_order_by_hand).toBe("Assigned by hand");
      expect(en.aff_default_link_name).toBe("Main link");
      expect(pl.aff_order_link).toBe("Link: {name}");
      expect(pl.aff_order_link_off).toBe("Link: {name} (wyłączony)");
      expect(pl.aff_order_main_link_off).toBe("Link główny (wyłączony)");
      expect(pl.aff_order_by_hand).toBe("Przypisane ręcznie");
      expect(pl.aff_default_link_name).toBe("Link główny");
    });

    it("marks a code order with a Code badge and names the code", async () => {
      const host = await mount([order({ attribution: "code", coupon_code: "SUMMER10",
        coupon_ref: "summer10" })]);
      const cell = orderCellOf(host, 1);
      expect(badgesOf(cell)).toEqual([pl.aff_attr_code]);
      expect(linesOf(cell)).toEqual([App.t("aff_code_used", { code: "SUMMER10" })]);
    });

    it("names the partner whose link lost to a code", async () => {
      const host = await mount([order({ attribution: "code", coupon_code: "SUMMER10",
        link_partner_name: "Jan Partner" })]);
      expect(linesOf(orderCellOf(host, 1))).toEqual([
        App.t("aff_code_used", { code: "SUMMER10" }),
        App.t("aff_link_overridden", { partner: "Jan Partner" }),
      ]);
    });

    it("keeps a presented code that did not count visible", async () => {
      const host = await mount([
        order({ id: 1, status: "unattributed", partner_id: null, partner_name: null,
          coupon_ref: "OLD10" }),
        order({ id: 2, order_id: "A-1002", attribution: "link", coupon_ref: "OLD10" }),
      ]);
      for (const id of [1, 2]) {
        expect(linesOf(orderCellOf(host, id))).toEqual([App.t("aff_code_given", { code: "OLD10" })]);
      }
      expect(badgesOf(orderCellOf(host, 1))).toEqual([]);
      expect(badgesOf(orderCellOf(host, 2))).toEqual([pl.aff_attr_link]);
    });

    it("leaves an unattributed order as plain text", async () => {
      const host = await mount([order({ status: "unattributed", partner_id: null,
        partner_name: null })]);
      const cell = orderCellOf(host, 1);
      expect(cell.textContent).toBe("A-1001");
      expect(cell.children).toHaveLength(0);
    });

    it("names the main link of the partner", async () => {
      const host = await mount([order({ attribution: "link", link_id: 3, link_name: null,
        link_revoked: false })]);
      expect(linesOf(orderCellOf(host, 1))).toEqual([pl.aff_default_link_name]);
    });

    it("marks a link switched off since the order", async () => {
      const host = await mount([
        order({ attribution: "link", link_id: 7, link_name: "Newsletter", link_revoked: true }),
        order({ id: 2, order_id: "A-1002", attribution: "link", link_id: 3, link_name: null,
          link_revoked: true }),
      ]);
      expect(linesOf(orderCellOf(host, 1))).toEqual([
        App.t("aff_order_link_off", { name: "Newsletter" })]);
      expect(linesOf(orderCellOf(host, 1))).toEqual(["Link: Newsletter (wyłączony)"]);
      expect(linesOf(orderCellOf(host, 2))).toEqual([pl.aff_order_main_link_off]);
    });

    it("says an order was assigned by hand", async () => {
      const host = await mount([order({ attribution: null, link_id: null, link_name: null,
        link_revoked: false })]);
      const cell = orderCellOf(host, 1);
      expect(badgesOf(cell)).toEqual([]);
      expect(linesOf(cell)).toEqual([pl.aff_order_by_hand]);
    });

    it("says a renewal of a hand-assigned subscription was assigned by hand", async () => {
      const host = await mount([order({ is_renewal: true, attribution: null, link_id: 3,
        link_name: null, link_revoked: false })]);
      const cell = orderCellOf(host, 1);
      expect(badgesOf(cell)).toEqual([pl.aff_renewal_badge]);
      expect(linesOf(cell)).toEqual([pl.aff_order_by_hand]);
    });

    it("shows the partner's link next to the code that decided the order", async () => {
      const host = await mount([order({ attribution: "code", coupon_code: "SUMMER10",
        link_id: 7, link_name: "Newsletter", link_revoked: false })]);
      const cell = orderCellOf(host, 1);
      expect(badgesOf(cell)).toEqual([pl.aff_attr_code]);
      expect(linesOf(cell)).toEqual([
        App.t("aff_order_link", { name: "Newsletter" }),
        App.t("aff_code_used", { code: "SUMMER10" }),
      ]);
    });

    it("shows no link line for a code order or a link order without a link row", async () => {
      const host = await mount([
        order({ attribution: "code", coupon_code: "SUMMER10", link_id: null, link_name: null }),
        order({ id: 2, order_id: "A-1002", attribution: "link", link_id: null, link_name: null }),
      ]);
      expect(linesOf(orderCellOf(host, 1))).toEqual([App.t("aff_code_used", { code: "SUMMER10" })]);
      expect(linesOf(orderCellOf(host, 2))).toEqual([]);
    });

    it("keeps hostile and non-ASCII link names as text", async () => {
      const host = await mount([
        order({ attribution: "link", link_id: 7, link_name: "<img src=x onerror=alert(1)>" }),
        order({ id: 2, order_id: "A-1002", attribution: "link", link_id: 8,
          link_name: "Wiosna – promocja ✓" }),
      ]);
      expect(host.querySelector("img, script, b")).toBeNull();
      expect(linesOf(orderCellOf(host, 1))).toEqual(["Link: <img src=x onerror=alert(1)>"]);
      expect(linesOf(orderCellOf(host, 2))).toEqual(["Link: Wiosna – promocja ✓"]);
    });

    it("gives a renewal both its own badge and the attribution badge", async () => {
      const host = await mount([order({ is_renewal: true, attribution: "code",
        coupon_code: "SUMMER10" })]);
      expect(badgesOf(orderCellOf(host, 1))).toEqual([pl.aff_renewal_badge, pl.aff_attr_code]);
    });

    it("keeps hostile code and partner strings as text", async () => {
      const host = await mount([order({
        attribution: "code", coupon_code: "<img src=x onerror=alert(1)>",
        coupon_ref: "<script>alert(2)</script>", link_partner_name: "<b>Jan</b>",
      }), order({ id: 2, order_id: "A-1002", status: "unattributed",
        coupon_ref: "<img src=y onerror=alert(3)>" })]);
      expect(host.querySelector("img, script, b")).toBeNull();
      expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
      expect(host.textContent).toContain("<b>Jan</b>");
      expect(host.textContent).toContain("<img src=y onerror=alert(3)>");
    });
  });
});

describe("orders to review", () => {
  beforeEach(() => sessionStorage.clear());

  function chips(host, id) {
    return [...host.querySelectorAll(`tr[data-id="${id}"] .badge-warning`)]
      .map((chip) => chip.textContent);
  }

  it("shows one chip per known reason under the status, in the signed-in language", async () => {
    const host = await mount([order({ flags: ["fast_purchase", "self_referral"] })]);
    expect(chips(host, 1)).toEqual([pl.aff_status_pending, pl.aff_flag_fast_purchase,
      pl.aff_flag_self_referral]);
  });

  it("shows no chip for an order without reasons", async () => {
    const host = await mount([order()]);
    expect(chips(host, 1)).toEqual([pl.aff_status_pending]);
  });

  it("shows a generic chip for a reason code the page does not know", async () => {
    const host = await mount([order({ flags: ["new_signal", "click_orders", "later_signal"] })]);
    expect(chips(host, 1)).toEqual([pl.aff_status_pending, pl.aff_flag_other,
      pl.aff_flag_click_orders]);
    expect(host.textContent).not.toContain("new_signal");
    expect(host.querySelector('tr[data-id="1"] input[type="checkbox"]')).toBeNull();
  });

  it("names an unknown reason in the confirmation", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ flags: ["new_signal"] })]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).toHaveBeenCalledWith(App.t("aff_flag_confirm",
      { order: "A-1001", reasons: pl.aff_flag_other }));
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve",
      { ids: [1], confirm_flagged: true });
  });

  it("shows the inherited reasons and the note on a renewal held by its first payment", async () => {
    const host = await mount([order({ is_renewal: true, flags: [],
      flags_inherited: ["click_orders"] })]);
    expect(chips(host, 1)).toEqual([pl.aff_status_pending, pl.aff_flag_click_orders]);
    expect(host.querySelector('tr[data-id="1"]').textContent).toContain(pl.aff_flag_inherited);
  });

  it("keeps the reasons visible on a decided order", async () => {
    const host = await mount([order({ status: "approved", flags: ["refund_share"] })]);
    expect(chips(host, 1)).toContain(pl.aff_flag_refund_share);
  });

  it("offers the review filter and asks the server for it", async () => {
    await mount([order({ flags: ["fast_purchase"] })]);
    const select = document.getElementById("aff-status-filter");
    const review = [...select.options].find((option) => option.value === "review");
    expect(review.textContent).toBe(pl.aff_status_review);
    select.value = "review";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/conversions?page=1&review=1");
  });

  it("opens the review filter from the link in the bell", async () => {
    window.history.replaceState({}, "", "/pages/admin/affiliate.html?status=review");
    try {
      await mount([order({ flags: ["fast_purchase"] })]);
      expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/conversions?page=1&review=1");
      expect(document.getElementById("aff-status-filter").value).toBe("review");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("shows a moderator the reasons and no buttons", async () => {
    const host = await mount([order({ flags: ["self_referral"] })], "manager");
    expect(chips(host, 1)).toContain(pl.aff_flag_self_referral);
    expect(rowButtons(host, 1)).toEqual([]);
  });

  it("draws a hostile order id as text", async () => {
    const host = await mount([order({ order_id: "<img src=x onerror=alert(1)>",
      flags: ["fast_purchase"] })]);
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("asks for a confirmation naming the reasons before approving a flagged order", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ flags: ["fast_purchase"] })]);
    expect(host.querySelector('tr[data-id="1"] input[type="checkbox"]')).toBeNull();
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledWith(App.t("aff_flag_confirm",
      { order: "A-1001", reasons: pl.aff_flag_fast_purchase }));
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve",
      { ids: [1], confirm_flagged: true });
  });

  it("sends nothing when the administrator says no", async () => {
    window.confirm = vi.fn(() => false);
    const host = await mount([order({ flags: ["fast_purchase"] })]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(ApiClient.post).not.toHaveBeenCalled();
  });

  it("joins several reasons in the order the server sent them", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ flags: ["self_referral", "fast_purchase"] })]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).toHaveBeenCalledWith(App.t("aff_flag_confirm", {
      order: "A-1001",
      reasons: `${pl.aff_flag_self_referral}; ${pl.aff_flag_fast_purchase}`,
    }));
  });

  it("tells the administrator to decide the first payment of a held renewal first", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ is_renewal: true, flags_inherited: ["click_orders"] })]);
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "held_by_first_payment", status: "pending" }] });
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    // The first payment's reasons never appear in a question about the renewal.
    expect(window.confirm).not.toHaveBeenCalled();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve",
      { ids: [1] });
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_held_by_first_payment",
      { orders: App.pluralize(1, "unit_order") }), "");
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
  });

  it("still rejects a renewal held by its first payment", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ is_renewal: true, flags_inherited: ["click_orders"] })]);
    expect(rowButtons(host, 1)).toEqual([pl.aff_approve, pl.aff_reject]);
    host.querySelectorAll('tr[data-id="1"] button')[1].click();
    await flush();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/reject", { ids: [1] });
  });

  it("rejects a flagged order without a confirmation", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order({ flags: ["fast_purchase"] })]);
    host.querySelectorAll('tr[data-id="1"] button')[1].click();
    await flush();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/reject", { ids: [1] });
  });

  it("approves a clean pending order as before", async () => {
    window.confirm = vi.fn(() => true);
    const host = await mount([order()]);
    host.querySelector('tr[data-id="1"] button').click();
    await flush();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/conversions/approve", { ids: [1] });
  });

  it("leaves flagged orders out of the bulk selection", async () => {
    const host = await mount([order({ flags: ["fast_purchase"] }),
      order({ id: 2, order_id: "A-1002" })]);
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(host.querySelector('tr[data-id="2"] input[type="checkbox"]')).not.toBeNull();
  });

  it("says how many orders a bulk approval left for review", async () => {
    const host = await mount([order(), order({ id: 2, order_id: "A-1002" })]);
    for (const box of host.querySelectorAll('input[type="checkbox"]')) {
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    }
    ApiClient.post.mockResolvedValue({ results: [
      { id: 1, result: "flagged", status: "pending" },
      { id: 2, result: "flagged", status: "pending" }] });
    document.getElementById("aff-approve-selected").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("warning", App.t("aff_result_flagged",
      { orders: App.pluralize(2, "unit_order") }), "");
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
  });
});
