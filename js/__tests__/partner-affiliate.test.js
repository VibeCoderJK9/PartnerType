/* ============================================================
   Affiliate › My referral link (partner)
   ============================================================ */
import { describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

globalThis.App = appStub("pl");
globalThis.showToast = vi.fn();
globalThis.ApiClient = { get: vi.fn(), post: vi.fn() };

loadScript("js/partner-affiliate.js");

const pl = dictionary("pl");

const SUMMARY = {
  enabled: true,
  link: { id: 1, code: "abcde12345", url: "https://partners.example.com/r/abcde12345" },
  clicks: 12,
  purchases: 3,
  pending_count: 1,
  pending_commission: "35.00",
  approved_commission: "140.00",
  currency: "PLN",
};

async function mount(summary) {
  document.body.innerHTML = '<p id="affiliate-off" hidden></p>'
    + '<div id="affiliate-card" hidden><div id="affiliate-card-body"></div></div>'
    + '<div id="affiliate-links-card" hidden><div id="affiliate-links-body"></div></div>'
    + '<div id="affiliate-codes-card" hidden><div id="affiliate-codes-body"></div></div>';
  ApiClient.get.mockReset();
  if (summary instanceof Error) ApiClient.get.mockRejectedValue(summary);
  else ApiClient.get.mockResolvedValue(structuredClone(summary));
  ApiClient.post.mockReset();
  showToast.mockReset();
  await PartnerAffiliate.load();
  return document.getElementById("affiliate-card");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const money = (value) => new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" })
  .format(value);

describe("my referral link", () => {
  it("stays hidden while the programme is off", async () => {
    expect((await mount({ ...SUMMARY, enabled: false })).hidden).toBe(true);
  });

  it("says the programme is off instead of leaving the page empty", async () => {
    await mount({ ...SUMMARY, enabled: false });
    const off = document.getElementById("affiliate-off");
    expect(off.hidden).toBe(false);
    expect(off.textContent).toBe(pl.aff_partner_off);
  });

  it("says the link could not be loaded when the summary fails", async () => {
    await mount(new Error("offline"));
    const off = document.getElementById("affiliate-off");
    expect(off.hidden).toBe(false);
    expect(off.textContent).toBe(pl.aff_partner_failed);
  });

  it("clears the notice once the card is shown", async () => {
    await mount(SUMMARY);
    expect(document.getElementById("affiliate-off").hidden).toBe(true);
  });

  it("stays hidden when the summary cannot be read", async () => {
    expect((await mount(new Error("403"))).hidden).toBe(true);
  });

  it("shows the link and what it brought", async () => {
    const card = await mount(SUMMARY);
    expect(card.hidden).toBe(false);
    expect(document.getElementById("affiliate-link").value).toBe(SUMMARY.link.url);
    expect(document.getElementById("affiliate-clicks").textContent).toBe("12");
    expect(document.getElementById("affiliate-purchases").textContent).toBe("3");
    expect(document.getElementById("affiliate-pending").textContent).toBe(money(35));
    expect(document.getElementById("affiliate-approved").textContent).toBe(money(140));
  });

  it("creates the link on request", async () => {
    await mount({ ...SUMMARY, link: null, clicks: 0, purchases: 0 });
    expect(document.body.textContent).toContain(pl.aff_no_link_yet);
    ApiClient.post.mockResolvedValue(SUMMARY);
    document.getElementById("affiliate-create-link").click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/me/link", {});
    expect(document.getElementById("affiliate-link").value).toBe(SUMMARY.link.url);
  });

  it("reports a failure to create the link", async () => {
    await mount({ ...SUMMARY, link: null });
    ApiClient.post.mockRejectedValue(new Error("The affiliate programme is switched off."));
    document.getElementById("affiliate-create-link").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed,
      "The affiliate programme is switched off.");
  });

  it("copies the link", async () => {
    await mount(SUMMARY);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    document.getElementById("affiliate-copy").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(SUMMARY.link.url);
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_copied, "");
  });

  it("selects the link for a manual copy without a clipboard", async () => {
    await mount(SUMMARY);
    Object.defineProperty(window.navigator, "clipboard", { value: undefined, configurable: true });
    document.getElementById("affiliate-copy").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("warning", pl.int_copy_failed, "");
  });

  it("hides renewals tile and orders table when renewals and recurring_months are zero and orders are empty", async () => {
    const card = await mount({ ...SUMMARY, renewals: 0, recurring_months: 0, orders: [] });
    expect(document.getElementById("affiliate-renewals")).toBeNull();
    expect(card.querySelector("table")).toBeNull();
    expect(card.textContent).not.toContain(pl.aff_recent_orders);
  });

  it("shows renewals tile when recurring_months is enabled or renewals exist", async () => {
    await mount({ ...SUMMARY, renewals: 0, recurring_months: 12, orders: [] });
    expect(document.getElementById("affiliate-renewals").textContent).toBe("0");

    await mount({ ...SUMMARY, renewals: 2, recurring_months: 0, orders: [] });
    expect(document.getElementById("affiliate-renewals").textContent).toBe("2");
  });

  it("renders recent orders with renewal badges only on renewal rows", async () => {
    const card = await mount({
      ...SUMMARY,
      renewals: 1,
      recurring_months: 12,
      orders: [
        {
          id: 10, order_id: "ORD-1", status: "approved", amount: "100.00",
          currency: "PLN", occurred_at: "2026-11-01T10:00:00+00:00",
          commission: "10.00", is_renewal: false,
        },
        {
          id: 11, order_id: "ORD-2", status: "pending", amount: "100.00",
          currency: "PLN", occurred_at: "2026-12-01T10:00:00+00:00",
          commission: null, is_renewal: true,
        },
      ],
    });
    expect(card.textContent).toContain(pl.aff_recent_orders);
    const rows = card.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("ORD-1");
    expect(rows[0].textContent).not.toContain(pl.aff_renewal_badge);
    expect(rows[0].textContent).toContain(pl.aff_status_approved);
    expect(rows[1].textContent).toContain("ORD-2");
    expect(rows[1].textContent).toContain(pl.aff_renewal_badge);
    expect(rows[1].textContent).toContain(pl.aff_status_pending);
    expect(rows[1].textContent).toContain("—");
  });

  it("shows a flagged order as plain pending, whatever extra fields arrive", async () => {
    const card = await mount({
      ...SUMMARY,
      renewals: 0,
      recurring_months: 12,
      orders: [{
        id: 12, order_id: "ORD-3", status: "pending", amount: "100.00",
        currency: "PLN", occurred_at: "2026-12-01T10:00:00+00:00",
        commission: null, is_renewal: false, flags: ["self_referral"],
        flags_inherited: ["click_orders"],
      }],
    });
    const row = card.querySelector("tbody tr");
    expect(row.textContent).toContain(pl.aff_status_pending);
    for (const key of Object.keys(pl).filter((name) => name.startsWith("aff_flag_"))) {
      expect(card.textContent).not.toContain(pl[key]);
    }
    expect(card.textContent).not.toContain(pl.aff_status_review);
  });

  it("renders hostile order_id in recent orders strictly as text", async () => {
    const hostile = '<script>window.pwned=1</script><img src=x onerror="alert(1)">';
    const card = await mount({
      ...SUMMARY,
      renewals: 1,
      recurring_months: 12,
      orders: [{
        id: 12, order_id: hostile, status: "pending", amount: "50.00",
        currency: "PLN", occurred_at: "2026-12-01T10:00:00+00:00",
        commission: "5.00", is_renewal: true,
      }],
    });
    expect(card.querySelector("script, img")).toBeNull();
    expect(card.textContent).toContain(hostile);
    expect(card.textContent).toContain(pl.aff_renewal_badge);
    expect(window.pwned).toBeUndefined();
  });

  it("renders null, undefined and empty money values as em-dash instead of zero", async () => {
    const card = await mount({
      ...SUMMARY,
      pending_commission: null,
      approved_commission: "",
      orders: [{
        id: 13, order_id: "ORD-MISSING", status: "pending", amount: undefined,
        currency: "PLN", occurred_at: "2026-12-01T10:00:00+00:00",
        commission: "", is_renewal: false,
      }],
    });
    expect(document.getElementById("affiliate-pending").textContent).toBe("—");
    expect(document.getElementById("affiliate-approved").textContent).toBe("—");
    const cells = card.querySelectorAll("tbody tr td");
    expect(cells[2].textContent).toBe("—");
    expect(cells[3].textContent).toBe("—");
  });

  it("displays separate Purchases and Renewals counts alongside combined commission totals", async () => {
    const card = await mount({
      ...SUMMARY,
      purchases: 1,
      renewals: 1,
      recurring_months: 12,
      pending_commission: "20.00",
      approved_commission: "10.00",
      orders: [
        {
          id: 20, order_id: "SUB-INIT-1", status: "approved", amount: "100.00",
          currency: "PLN", occurred_at: "2026-11-01T10:00:00+00:00",
          commission: "10.00", is_renewal: false,
        },
        {
          id: 21, order_id: "SUB-REN-1", status: "pending", amount: "200.00",
          currency: "PLN", occurred_at: "2026-12-01T10:00:00+00:00",
          commission: "20.00", is_renewal: true,
        },
      ],
    });
    expect(document.getElementById("affiliate-purchases").textContent).toBe("1");
    expect(document.getElementById("affiliate-renewals").textContent).toBe("1");
    expect(document.getElementById("affiliate-pending").textContent).toBe(money(20));
    expect(document.getElementById("affiliate-approved").textContent).toBe(money(10));
    expect(card.querySelectorAll("tbody tr")).toHaveLength(2);
  });
});

describe("my discount codes", () => {
  const CODE = { id: 4, code: "SUMMER10", created_at: "2026-12-02T10:00:00+00:00" };
  const codesCard = () => document.getElementById("affiliate-codes-card");

  it("lists each live code in a read-only field with a copy button", async () => {
    await mount({ ...SUMMARY, coupons: [CODE, { ...CODE, id: 9, code: "WINTER-20" }] });
    expect(codesCard().hidden).toBe(false);
    expect(codesCard().textContent).toContain(pl.aff_codes_hint);
    const input = document.getElementById("affiliate-code-4");
    expect(input.value).toBe("SUMMER10");
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute("aria-label")).toBe(pl.aff_my_codes);
    expect(document.getElementById("affiliate-code-copy-4").textContent).toBe(pl.int_copy);
    expect(document.getElementById("affiliate-code-9").value).toBe("WINTER-20");
  });

  it("copies the code and confirms with its own message", async () => {
    await mount({ ...SUMMARY, coupons: [CODE] });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    document.getElementById("affiliate-code-copy-4").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith("SUMMER10");
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_code_copied, "");
  });

  it("keeps the link copy message for the link button", async () => {
    await mount({ ...SUMMARY, coupons: [CODE] });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    document.getElementById("affiliate-copy").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(SUMMARY.link.url);
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_copied, "");
  });

  it("selects the code for a manual copy without a clipboard", async () => {
    await mount({ ...SUMMARY, coupons: [CODE] });
    Object.defineProperty(window.navigator, "clipboard", { value: undefined, configurable: true });
    document.getElementById("affiliate-code-copy-4").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("warning", pl.int_copy_failed, "");
  });

  it("draws the link prompt and the codes together when there is no link", async () => {
    await mount({ ...SUMMARY, link: null, clicks: 0, purchases: 0, coupons: [CODE] });
    expect(document.getElementById("affiliate-card").textContent).toContain(pl.aff_no_link_yet);
    expect(document.getElementById("affiliate-create-link")).not.toBeNull();
    expect(codesCard().hidden).toBe(false);
    expect(document.getElementById("affiliate-code-4").value).toBe("SUMMER10");
  });

  it("stays hidden without live codes", async () => {
    await mount({ ...SUMMARY, coupons: [] });
    expect(codesCard().hidden).toBe(true);
    await mount(SUMMARY);
    expect(codesCard().hidden).toBe(true);
    expect(document.getElementById("affiliate-codes-body").children).toHaveLength(0);
  });

  it("stays hidden while the programme is off", async () => {
    await mount({ ...SUMMARY, enabled: false, coupons: [CODE] });
    expect(codesCard().hidden).toBe(true);
    expect(document.getElementById("affiliate-code-4")).toBeNull();
  });

  it("stays hidden when the summary cannot be read", async () => {
    await mount(new Error("offline"));
    expect(codesCard().hidden).toBe(true);
  });

  it("renders a hostile code strictly as the field value", async () => {
    const hostile = "<img src=x onerror=alert(1)>";
    await mount({ ...SUMMARY, coupons: [{ ...CODE, code: hostile }] });
    expect(document.getElementById("affiliate-code-4").value).toBe(hostile);
    expect(codesCard().querySelector("img, script")).toBeNull();
    expect(codesCard().textContent).not.toContain(hostile);
  });
});

describe("sales without a link and the Link or Code badge", () => {
  const order = (extra) => ({
    id: 30, order_id: "ORD-30", status: "pending", amount: "100.00", currency: "PLN",
    occurred_at: "2026-12-01T10:00:00+00:00", commission: "10.00", is_renewal: false, ...extra,
  });
  const noLink = { ...SUMMARY, link: null };

  it("shows purchases, commission and recent orders under the link prompt", async () => {
    const card = await mount({ ...noLink, clicks: 0, purchases: 2, orders: [order({})] });
    expect(document.getElementById("affiliate-create-link")).not.toBeNull();
    expect(document.getElementById("affiliate-purchases").textContent).toBe("2");
    expect(document.getElementById("affiliate-pending").textContent).toBe(money(35));
    expect(document.getElementById("affiliate-approved").textContent).toBe(money(140));
    expect(document.getElementById("affiliate-clicks")).toBeNull();
    expect(card.textContent).toContain(pl.aff_recent_orders);
    expect(card.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("shows the orders even when the purchase count is zero", async () => {
    await mount({ ...noLink, clicks: 0, purchases: 0, orders: [order({})] });
    expect(document.getElementById("affiliate-purchases")).not.toBeNull();
    expect(document.querySelector("tbody tr")).not.toBeNull();
  });

  it("shows only the prompt when the partner has no link and no sales", async () => {
    const card = await mount({ ...noLink, clicks: 0, purchases: 0, orders: [] });
    expect(document.getElementById("affiliate-create-link")).not.toBeNull();
    expect(document.getElementById("affiliate-purchases")).toBeNull();
    expect(document.getElementById("affiliate-pending")).toBeNull();
    expect(card.querySelector("table")).toBeNull();
  });

  it("keeps the clicks tile with a link", async () => {
    await mount(SUMMARY);
    expect(document.getElementById("affiliate-clicks").textContent).toBe("12");
  });

  it("marks each order Link or Code and leaves unmarked orders plain", async () => {
    const card = await mount({
      ...SUMMARY,
      orders: [
        order({ id: 31, order_id: "ORD-CODE", attribution: "code" }),
        order({ id: 32, order_id: "ORD-LINK", attribution: "link" }),
        order({ id: 33, order_id: "ORD-NONE", attribution: null }),
        order({ id: 34, order_id: "ORD-REN", attribution: "code", is_renewal: true }),
      ],
    });
    const rows = card.querySelectorAll("tbody tr");
    const badges = (row) => [...row.querySelectorAll("td:first-child .badge")].map((b) => b.textContent);
    expect(badges(rows[0])).toEqual([pl.aff_attr_code]);
    expect(badges(rows[1])).toEqual([pl.aff_attr_link]);
    expect(badges(rows[2])).toEqual([]);
    expect(rows[2].querySelector("td").textContent).toBe("ORD-NONE");
    expect(badges(rows[3])).toEqual([pl.aff_renewal_badge, pl.aff_attr_code]);
    expect(rows[0].querySelector("td .badge").className).toContain("badge-neutral");
  });

  it("never shows another partner's data or the presented code", async () => {
    const card = await mount({
      ...SUMMARY,
      orders: [order({
        attribution: "code", coupon_ref: "PRESENTED-X", coupon_code: "OTHER-CODE",
        link_partner_name: "Rival Partner Ltd", link_partner_id: 77,
      })],
    });
    for (const secret of ["PRESENTED-X", "OTHER-CODE", "Rival Partner Ltd", "77"]) {
      expect(card.textContent).not.toContain(secret);
    }
  });

  it("renders a hostile attribution value as nothing", async () => {
    const card = await mount({
      ...SUMMARY,
      orders: [order({ attribution: "<img src=x onerror=alert(1)>" })],
    });
    expect(card.querySelector("img")).toBeNull();
    expect(card.textContent).not.toContain("onerror");
  });
});

describe("my links", () => {
  const linksCard = () => document.getElementById("affiliate-links-card");
  const LINK_DEFAULT = {
    id: 1,
    code: "abcde12345",
    url: "https://partners.example.com/r/abcde12345",
    name: null,
    is_default: true,
    landing_path: null,
    status: "live",
    clicks: 12,
    purchases: 2,
    renewals: 0,
    pending_count: 0,
    pending_commission: "0.00",
    approved_commission: "140.00",
  };
  const LINK_NEWSLETTER = {
    id: 2,
    code: "news123456",
    url: "https://partners.example.com/r/news123456",
    name: "Newsletter",
    is_default: false,
    landing_path: "/pricing",
    status: "live",
    clicks: 3,
    purchases: 1,
    renewals: 0,
    pending_count: 1,
    pending_commission: "35.00",
    approved_commission: "0.00",
  };
  const WITH_LINKS = {
    ...SUMMARY,
    links: [LINK_DEFAULT, LINK_NEWSLETTER],
    max_links: 10,
    link_slots_left: 8,
  };

  it("creates a link and shows it with its results", async () => {
    await mount(WITH_LINKS);
    expect(linksCard().hidden).toBe(false);
    expect(linksCard().textContent).toContain(pl.aff_links_hint);

    const table = linksCard().querySelector("table");
    expect(table.classList.contains("data-table")).toBe(true);
    expect(table.classList.contains("aff-links-table")).toBe(true);

    const headers = [...linksCard().querySelectorAll("thead th")].map((th) => th.textContent);
    expect(pl.aff_link_col_url).toBe("Link");
    expect(headers[1]).toBe(pl.aff_link_col_url);
    expect(headers[1]).not.toBe(pl.aff_my_link);
    expect(document.getElementById("affiliate-link").getAttribute("aria-label")).toBe(pl.aff_my_link);
    expect(headers).not.toContain(pl.aff_renewals);

    const rows = linksCard().querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector("td").textContent).toBe(pl.aff_default_link_name);
    const defaultUrlTd = rows[0].querySelectorAll("td")[1];
    expect(defaultUrlTd.classList.contains("aff-link-cell-wrap")).toBe(false);
    const defaultInput = defaultUrlTd.querySelector(".aff-link-url > input.form-input.aff-link-url-input");
    expect(defaultInput).not.toBeNull();
    expect(defaultInput.readOnly).toBe(true);
    expect(defaultInput.value).toBe(LINK_DEFAULT.url);
    expect(defaultInput.title).toBe(LINK_DEFAULT.url);
    expect(defaultInput.getAttribute("aria-label")).toBe(pl.aff_my_link);
    expect(defaultUrlTd.querySelector(".aff-link-url > button").textContent).toBe(pl.int_copy);
    expect(rows[0].querySelector(".aff-link-actions")).not.toBeNull();
    expect(rows[0].textContent).toContain("12");
    expect(rows[0].textContent).toContain("2");
    expect(rows[0].textContent).toContain(money(140));
    expect(rows[0].textContent).toContain(pl.aff_link_live);

    const newsCells = [...rows[1].querySelectorAll("td")];
    expect(newsCells[0].textContent).toBe("Newsletter");
    expect(newsCells[1].classList.contains("aff-link-cell-wrap")).toBe(false);
    const newsInput = newsCells[1].querySelector(".aff-link-url > input.form-input.aff-link-url-input");
    expect(newsInput.value).toBe(LINK_NEWSLETTER.url);
    expect(newsInput.title).toBe(LINK_NEWSLETTER.url);
    expect(newsCells[2].classList.contains("aff-link-cell-wrap")).toBe(true);
    expect(newsCells[2].textContent).toBe("/pricing");
    expect(newsCells[3].textContent).toBe("3");
    expect(newsCells[4].textContent).toBe("1");
    expect(newsCells[5].textContent).toBe(money(35));
    expect(newsCells[6].textContent).toBe(money(0));
    expect(newsCells[7].textContent).toBe(pl.aff_link_live);

    const created = {
      id: 3,
      code: "ig12345678",
      url: "https://partners.example.com/r/ig12345678",
      name: "Instagram",
      is_default: false,
      landing_path: "/offer",
      status: "live",
      clicks: 0,
      purchases: 0,
      renewals: 0,
      pending_count: 0,
      pending_commission: "0.00",
      approved_commission: "0.00",
    };
    ApiClient.post.mockResolvedValue(created);
    ApiClient.get.mockResolvedValue({
      ...WITH_LINKS,
      links: [LINK_DEFAULT, created, LINK_NEWSLETTER],
      link_slots_left: 7,
    });

    document.getElementById("affiliate-link-name").value = "Instagram";
    document.getElementById("affiliate-link-page").value = "/offer";
    document.getElementById("affiliate-link-create").click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/me/links", {
      name: "Instagram",
      landing_path: "/offer",
    });
    expect(ApiClient.get).toHaveBeenCalledTimes(2);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/me");
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_created, "");
    const updatedRows = linksCard().querySelectorAll("tbody tr");
    expect(updatedRows).toHaveLength(3);
    expect(updatedRows[1].textContent).toContain("Instagram");
    expect(updatedRows[1].textContent).toContain("/offer");
    expect(updatedRows[1].querySelectorAll("td")[3].textContent).toBe("0");
    expect(updatedRows[1].querySelectorAll("td")[4].textContent).toBe("0");
  });

  it("sends an empty landing_path when the page field is left blank", async () => {
    await mount(WITH_LINKS);
    ApiClient.post.mockResolvedValue({ id: 4, code: "yt12345678" });
    ApiClient.get.mockResolvedValue(WITH_LINKS);

    document.getElementById("affiliate-link-name").value = "YouTube";
    document.getElementById("affiliate-link-page").value = "";
    document.getElementById("affiliate-link-create").click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/me/links", {
      name: "YouTube",
      landing_path: "",
    });
  });

  it("reports a rejected link creation and keeps the typed values", async () => {
    await mount(WITH_LINKS);
    const refusal = "Ta nazwa jest już używana przez aktywny link.";
    ApiClient.post.mockRejectedValue(new Error(refusal));

    document.getElementById("affiliate-link-name").value = "Newsletter";
    document.getElementById("affiliate-link-page").value = "/pricing";
    document.getElementById("affiliate-link-create").click();
    await flush();

    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed, refusal);
    expect(document.getElementById("affiliate-link-name").value).toBe("Newsletter");
    expect(document.getElementById("affiliate-link-page").value).toBe("/pricing");
    expect(document.getElementById("affiliate-link-create").disabled).toBe(false);
  });

  it("stays hidden when the programme is off or the summary fails", async () => {
    await mount({ ...WITH_LINKS, enabled: false });
    expect(linksCard().hidden).toBe(true);
    expect(document.getElementById("affiliate-links-body").children).toHaveLength(0);

    await mount(new Error("offline"));
    expect(linksCard().hidden).toBe(true);
    expect(document.getElementById("affiliate-links-body").children).toHaveLength(0);
  });

  it("shows the renewals column when recurring commission is on or a link has renewals", async () => {
    await mount({ ...WITH_LINKS, recurring_months: 12 });
    const headers = [...linksCard().querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers).toContain(pl.aff_renewals);

    await mount({
      ...WITH_LINKS,
      recurring_months: 0,
      links: [LINK_DEFAULT, { ...LINK_NEWSLETTER, renewals: 2 }],
    });
    const rows = linksCard().querySelectorAll("tbody tr");
    expect([...linksCard().querySelectorAll("thead th")].map((th) => th.textContent))
      .toContain(pl.aff_renewals);
    expect(rows[1].querySelectorAll("td")[5].textContent).toBe("2");
  });

  it("copies a link short URL from its row and marks switched-off links neutrally", async () => {
    await mount({
      ...WITH_LINKS,
      links: [LINK_DEFAULT, { ...LINK_NEWSLETTER, status: "revoked" }],
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    const rows = linksCard().querySelectorAll("tbody tr");
    rows[0].querySelector("td:nth-child(2) button").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(LINK_DEFAULT.url);
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_copied, "");
    expect(rows[1].textContent).toContain(pl.aff_link_off);
    expect(rows[1].querySelector(".badge-neutral")).not.toBeNull();
  });

  it("renders switched-off link URLs as plain muted text without input or copy button", async () => {
    await mount({
      ...WITH_LINKS,
      links: [
        LINK_DEFAULT,
        { ...LINK_NEWSLETTER, status: "revoked" },
        { ...LINK_NEWSLETTER, id: 7, code: "gone123456", name: "Gone", url: null, status: "revoked" },
        { ...LINK_NEWSLETTER, id: 8, code: "empty12345", name: "Empty", url: "", status: "revoked" },
      ],
    });
    const rows = linksCard().querySelectorAll("tbody tr");
    const revokedWithUrl = rows[1].querySelectorAll("td");
    expect(revokedWithUrl[1].classList.contains("aff-link-cell-wrap")).toBe(true);
    expect(revokedWithUrl[1].querySelector("input")).toBeNull();
    expect(revokedWithUrl[1].querySelector("button")).toBeNull();
    const muted = revokedWithUrl[1].querySelector("span.text-tertiary");
    expect(muted).not.toBeNull();
    expect(muted.textContent).toBe(LINK_NEWSLETTER.url);
    expect(revokedWithUrl[2].classList.contains("aff-link-cell-wrap")).toBe(true);

    const revokedNullUrl = rows[2].querySelectorAll("td")[1];
    expect(revokedNullUrl.classList.contains("aff-link-cell-wrap")).toBe(true);
    expect(revokedNullUrl.querySelector("input, button")).toBeNull();
    expect(revokedNullUrl.querySelector("span.text-tertiary").textContent).toBe("—");

    const revokedEmptyUrl = rows[3].querySelectorAll("td")[1];
    expect(revokedEmptyUrl.querySelector("span.text-tertiary").textContent).toBe("—");
  });

  it("renders hostile URL text on a switched-off link strictly as plain text", async () => {
    const hostileUrl = '<script>window.pwnedLinkUrl=1</script><img src=x onerror="alert(1)">';
    await mount({
      ...WITH_LINKS,
      links: [
        LINK_DEFAULT,
        { ...LINK_NEWSLETTER, id: 9, name: "Hostile", url: hostileUrl, status: "revoked" },
      ],
    });
    const revokedRow = linksCard().querySelectorAll("tbody tr")[1];
    const urlCell = revokedRow.querySelectorAll("td")[1];
    expect(linksCard().querySelector("script, img")).toBeNull();
    expect(urlCell.querySelector("input, button")).toBeNull();
    expect(urlCell.querySelector("span.text-tertiary").textContent).toBe(hostileUrl);
    expect(window.pwnedLinkUrl).toBeUndefined();
  });

  it("switches off a live named link after confirmation and reloads", async () => {
    const confirm = vi.fn(() => true);
    window.confirm = confirm;
    await mount(WITH_LINKS);
    ApiClient.post.mockResolvedValue({ id: 2, status: "revoked" });
    ApiClient.get.mockResolvedValue({
      ...WITH_LINKS,
      links: [LINK_DEFAULT, { ...LINK_NEWSLETTER, status: "revoked" }],
      link_slots_left: 9,
    });

    document.getElementById("affiliate-link-revoke-2").click();
    await flush();

    expect(confirm).toHaveBeenCalledWith(App.t("aff_link_revoke_q", { name: "Newsletter" }));
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/me/links/2/revoke", {});
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_revoked, "");
    expect(ApiClient.get).toHaveBeenCalledTimes(2);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/affiliate/me");
    expect(document.getElementById("affiliate-link-revoke-2")).toBeNull();
    expect(document.getElementById("affiliate-link-qr-svg-2")).toBeNull();
    expect(document.getElementById("affiliate-link-qr-png-2")).toBeNull();
  });

  it("sends nothing when switch-off confirmation is declined", async () => {
    window.confirm = vi.fn(() => false);
    await mount(WITH_LINKS);

    document.getElementById("affiliate-link-revoke-2").click();
    await flush();

    expect(ApiClient.post).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it("reports a refused switch-off with the server message", async () => {
    window.confirm = vi.fn(() => true);
    await mount(WITH_LINKS);
    const refusal = "Ten link jest już wyłączony.";
    ApiClient.post.mockRejectedValue(new Error(refusal));

    document.getElementById("affiliate-link-revoke-2").click();
    await flush();

    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed, refusal);
    expect(document.getElementById("affiliate-link-revoke-2").disabled).toBe(false);
  });

  it("omits switch-off on the default link and on switched-off links", async () => {
    await mount({
      ...WITH_LINKS,
      links: [
        LINK_DEFAULT,
        LINK_NEWSLETTER,
        { ...LINK_NEWSLETTER, id: 5, code: "old1234567", name: "Old", status: "revoked" },
      ],
    });

    expect(document.getElementById("affiliate-link-revoke-1")).toBeNull();
    expect(document.getElementById("affiliate-link-revoke-5")).toBeNull();
    const revokeBtn = document.getElementById("affiliate-link-revoke-2");
    expect(revokeBtn).not.toBeNull();
    expect(revokeBtn.textContent).toBe(pl.aff_link_revoke);
  });

  it("offers SVG and PNG QR download anchors for live links and omits them for switched-off links", async () => {
    await mount({
      ...WITH_LINKS,
      links: [
        LINK_DEFAULT,
        LINK_NEWSLETTER,
        { ...LINK_NEWSLETTER, id: 5, code: "old1234567", name: "Old", status: "revoked" },
      ],
    });

    const svgDefault = document.getElementById("affiliate-link-qr-svg-1");
    const pngDefault = document.getElementById("affiliate-link-qr-png-1");
    expect(svgDefault.tagName).toBe("A");
    expect(svgDefault.getAttribute("href")).toBe("/api/affiliate/links/1/qr?format=svg");
    expect(svgDefault.getAttribute("download")).toBe("partnertype-link-abcde12345.svg");
    expect(svgDefault.textContent).toBe(pl.aff_link_qr_svg);
    expect(pngDefault.tagName).toBe("A");
    expect(pngDefault.getAttribute("href")).toBe("/api/affiliate/links/1/qr?format=png");
    expect(pngDefault.getAttribute("download")).toBe("partnertype-link-abcde12345.png");
    expect(pngDefault.textContent).toBe(pl.aff_link_qr_png);

    const svgNews = document.getElementById("affiliate-link-qr-svg-2");
    const pngNews = document.getElementById("affiliate-link-qr-png-2");
    expect(svgNews.getAttribute("href")).toBe("/api/affiliate/links/2/qr?format=svg");
    expect(svgNews.getAttribute("download")).toBe("partnertype-link-news123456.svg");
    expect(pngNews.getAttribute("href")).toBe("/api/affiliate/links/2/qr?format=png");
    expect(pngNews.getAttribute("download")).toBe("partnertype-link-news123456.png");

    expect(document.getElementById("affiliate-link-qr-svg-5")).toBeNull();
    expect(document.getElementById("affiliate-link-qr-png-5")).toBeNull();
  });

  it("shows remaining link slots and disables the form when no slot is left", async () => {
    await mount({ ...WITH_LINKS, max_links: 10, link_slots_left: 3 });
    expect(linksCard().textContent).toContain(App.t("aff_link_slots", { count: 3 }));
    expect(document.getElementById("affiliate-link-name").disabled).toBe(false);
    expect(document.getElementById("affiliate-link-page").disabled).toBe(false);
    expect(document.getElementById("affiliate-link-create").disabled).toBe(false);

    await mount({ ...WITH_LINKS, max_links: 10, link_slots_left: 0 });
    expect(linksCard().textContent).toContain(App.t("aff_link_limit_full", { max: 10 }));
    expect(document.getElementById("affiliate-link-name").disabled).toBe(true);
    expect(document.getElementById("affiliate-link-page").disabled).toBe(true);
    expect(document.getElementById("affiliate-link-create").disabled).toBe(true);
  });

  it("renders a hostile link name and landing path strictly as text", async () => {
    const hostileName = "<img src=x onerror=alert(1)>";
    const hostilePath = "/a?<b>";
    await mount({
      ...WITH_LINKS,
      links: [
        LINK_DEFAULT,
        { ...LINK_NEWSLETTER, id: 6, name: hostileName, landing_path: hostilePath },
      ],
    });
    expect(linksCard().querySelector("img, b, script")).toBeNull();
    expect(linksCard().textContent).toContain(hostileName);
    expect(linksCard().textContent).toContain(hostilePath);
  });

  it("shows main-link copy and total clicks in the top card when named links exist before the default link", async () => {
    const card = await mount({
      ...SUMMARY,
      link: null,
      links: [{ ...LINK_NEWSLETTER, clicks: 7, purchases: 0 }],
      clicks: 7,
      purchases: 0,
      pending_commission: "0.00",
      approved_commission: "0.00",
      orders: [],
      max_links: 10,
      link_slots_left: 9,
    });
    expect(card.textContent).toContain(pl.aff_main_link_hint);
    expect(card.textContent).not.toContain(pl.aff_no_link_yet);
    expect(document.getElementById("affiliate-create-link")).not.toBeNull();
    expect(document.getElementById("affiliate-clicks").textContent).toBe("7");
    expect(document.getElementById("affiliate-purchases").textContent).toBe("0");
  });
});

