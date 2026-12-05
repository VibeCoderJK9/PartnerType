/* ============================================================
   Affiliate › Settings
   ============================================================

   What makes this section safe: it is drawn only for whoever the admin-only
   API answers, the signing secret is shown once and is gone after Close,
   replacing it asks first, and every value (the shop address, the snippet) is
   a form value or text, never markup.
   ============================================================ */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

globalThis.App = appStub("pl");
globalThis.showToast = vi.fn();
globalThis.ApiClient = { get: vi.fn(), patch: vi.fn(), post: vi.fn(), put: vi.fn() };

loadScript("js/admin-affiliate-settings.js");
loadScript("js/admin-affiliate.js");
const realAffiliateSales = globalThis.AffiliateSales;
delete globalThis.AffiliateSales;

const pl = dictionary("pl");

const SETTINGS = {
  enabled: false,
  shop_url: "",
  cookie_days: 30,
  recurring_months: 0,
  max_links: 10,
  auto_approve: false,
  auto_approve_days: 14,
  flag_self_referral: true,
  flag_click_orders: true,
  click_orders_limit: 3,
  flag_refund_share: true,
  refund_share_percent: 30,
  refund_share_window: 20,
  refund_share_min_orders: 5,
  flag_fast_purchase: true,
  fast_purchase_seconds: 10,
  currency: "PLN",
  webhook_url: "https://partners.example.com/api/affiliate/webhook",
  link_base: "https://partners.example.com/r/",
  secret: null,
  stripe_webhook_url: "https://partners.example.com/api/affiliate/stripe",
  stripe_secret: null,
  snippet: "<script>window.PartnerTypeRefDays = 30;</script>\n<script>\n/* snippet */\n</script>\n",
};

async function mount(settings = SETTINGS) {
  document.body.innerHTML = '<div id="int-affiliate"></div>';
  ApiClient.get.mockReset().mockResolvedValue(structuredClone(settings));
  ApiClient.patch.mockReset();
  ApiClient.post.mockReset();
  ApiClient.put.mockReset();
  showToast.mockReset();
  await AffiliateSettings.load();
  return document.getElementById("int-affiliate");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("affiliate settings", () => {
  beforeEach(() => {
    delete window.navigator.clipboard;
    delete globalThis.AffiliateSales;
    sessionStorage.clear();
  });

  afterEach(() => {
    delete globalThis.AffiliateSales;
    sessionStorage.clear();
  });

  it("draws nothing when the API refuses (not the administrator)", async () => {
    document.body.innerHTML = '<div id="int-affiliate"></div>';
    ApiClient.get.mockReset().mockRejectedValue(new Error("403"));
    await AffiliateSettings.load();
    expect(document.getElementById("int-affiliate").childElementCount).toBe(0);
  });

  it("shows the current settings, the webhook address and the snippet", async () => {
    const host = await mount();
    expect(host.textContent).toContain(pl.aff_settings_title);
    expect(document.getElementById("aff-enabled").checked).toBe(false);
    expect(document.getElementById("aff-cookie-days").value).toBe("30");
    expect(document.getElementById("aff-auto-days").value).toBe("14");
    expect(document.getElementById("aff-webhook-url").value).toBe(SETTINGS.webhook_url);
    expect(document.getElementById("aff-snippet").value).toBe(SETTINGS.snippet);
    expect(host.textContent).toContain(pl.aff_secret_none);
  });

  it("switches the programme on with one request", async () => {
    await mount();
    ApiClient.patch.mockResolvedValue({ ...SETTINGS, enabled: true });
    const toggle = document.getElementById("aff-enabled");
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.patch).toHaveBeenCalledWith("/api/affiliate/settings", { enabled: true });
    expect(document.getElementById("aff-enabled").checked).toBe(true);
  });

  it("saves the shop address and the day counts as numbers", async () => {
    await mount();
    ApiClient.patch.mockResolvedValue(SETTINGS);
    document.getElementById("aff-shop-url").value = "https://shop.example.com/";
    document.getElementById("aff-cookie-days").value = "45";
    document.getElementById("aff-recurring-months").value = "12";
    document.getElementById("aff-max-links").value = "25";
    document.getElementById("aff-auto").checked = true;
    document.getElementById("aff-auto-days").value = "21";
    document.getElementById("aff-save").click();
    await flush();
    expect(ApiClient.patch).toHaveBeenCalledWith("/api/affiliate/settings", {
      shop_url: "https://shop.example.com/", cookie_days: 45, recurring_months: 12,
      max_links: 25, auto_approve: true, auto_approve_days: 21,
      flag_self_referral: true, flag_click_orders: true, click_orders_limit: 3,
      flag_refund_share: true, refund_share_percent: 30, refund_share_window: 20,
      refund_share_min_orders: 5, flag_fast_purchase: true, fast_purchase_seconds: 10,
    });
  });

  describe("orders to review", () => {
    const SWITCHES = {
      "aff-flag-self-referral": "aff_flag_self_referral",
      "aff-flag-click-orders": "aff_flag_click_orders",
      "aff-flag-refund-share": "aff_flag_refund_share",
      "aff-flag-fast-purchase": "aff_flag_fast_purchase",
    };
    const NUMBERS = {
      "aff-click-orders-limit": ["aff_click_orders_limit", "2", "50", "3"],
      "aff-refund-share-percent": ["aff_refund_share_percent", "1", "100", "30"],
      "aff-refund-share-window": ["aff_refund_share_window", "5", "100", "20"],
      "aff-refund-share-min-orders": ["aff_refund_share_min_orders", "1", "20", "5"],
      "aff-fast-purchase-seconds": ["aff_fast_purchase_seconds", "1", "120", "10"],
    };

    it("shows the section with four switches and five number fields", async () => {
      const host = await mount();
      expect(host.textContent).toContain(pl.aff_fraud_title);
      expect(host.textContent).toContain(pl.aff_fraud_intro);
      for (const id of Object.keys(SWITCHES)) {
        const box = document.getElementById(id);
        expect(box.type).toBe("checkbox");
        expect(box.checked).toBe(true);
      }
      for (const [id, [, min, max, value]] of Object.entries(NUMBERS)) {
        const input = document.getElementById(id);
        expect(input.type).toBe("number");
        expect(input.min).toBe(min);
        expect(input.max).toBe(max);
        expect(input.value).toBe(value);
      }
    });

    it("lets the minimum of orders reach the number of recent orders counted", async () => {
      await mount({ ...SETTINGS, refund_share_window: 30 });
      const minOrders = document.getElementById("aff-refund-share-min-orders");
      expect(minOrders.max).toBe("30");
      const counted = document.getElementById("aff-refund-share-window");
      counted.value = "12";
      counted.dispatchEvent(new Event("input"));
      expect(minOrders.max).toBe("12");
    });

    it("shows the switches as the settings have them", async () => {
      await mount({ ...SETTINGS, flag_self_referral: false, flag_fast_purchase: false });
      expect(document.getElementById("aff-flag-self-referral").checked).toBe(false);
      expect(document.getElementById("aff-flag-click-orders").checked).toBe(true);
      expect(document.getElementById("aff-flag-fast-purchase").checked).toBe(false);
    });

    it("links every label and gives every control a hint", async () => {
      const host = await mount();
      for (const [id, key] of Object.entries(SWITCHES)) {
        const label = host.querySelector(`label[for="${id}"]`);
        expect(label.textContent).toBe(pl[key]);
        expect(host.textContent).toContain(pl[`${key}_hint`]);
      }
      for (const [id, [key]] of Object.entries(NUMBERS)) {
        const label = host.querySelector(`label[for="${id}"]`);
        expect(label.textContent).toBe(pl[key]);
        expect(host.textContent).toContain(pl[`${key}_hint`]);
      }
    });

    it("saves every changed control with the other settings", async () => {
      await mount();
      ApiClient.patch.mockResolvedValue(SETTINGS);
      for (const id of Object.keys(SWITCHES)) document.getElementById(id).checked = false;
      document.getElementById("aff-click-orders-limit").value = "4";
      document.getElementById("aff-refund-share-percent").value = "40";
      document.getElementById("aff-refund-share-window").value = "25";
      document.getElementById("aff-refund-share-min-orders").value = "6";
      document.getElementById("aff-fast-purchase-seconds").value = "15";
      document.getElementById("aff-save").click();
      await flush();
      expect(ApiClient.patch).toHaveBeenCalledWith("/api/affiliate/settings", {
        shop_url: "", cookie_days: 30, recurring_months: 0, max_links: 10,
        auto_approve: false, auto_approve_days: 14,
        flag_self_referral: false, flag_click_orders: false, click_orders_limit: 4,
        flag_refund_share: false, refund_share_percent: 40, refund_share_window: 25,
        refund_share_min_orders: 6, flag_fast_purchase: false, fast_purchase_seconds: 15,
      });
    });
  });

  it("renders recurring months bounds and lists invoice.paid in the Stripe hint", async () => {
    const host = await mount({ ...SETTINGS, recurring_months: 12 });
    const input = document.getElementById("aff-recurring-months");
    expect(input.type).toBe("number");
    expect(input.min).toBe("0");
    expect(input.max).toBe("60");
    expect(input.value).toBe("12");
    expect(host.textContent).toContain(pl.aff_recurring_months);
    expect(host.textContent).toContain(pl.aff_recurring_months_hint);
    expect(host.textContent).toContain("invoice.paid");
  });

  it("defaults recurring months input to 0 when omitted from settings", async () => {
    const withoutMonths = { ...SETTINGS };
    delete withoutMonths.recurring_months;
    await mount(withoutMonths);
    expect(document.getElementById("aff-recurring-months").value).toBe("0");
  });

  it("renders links per partner bounds with label and hint", async () => {
    const host = await mount({ ...SETTINGS, max_links: 15 });
    const input = document.getElementById("aff-max-links");
    expect(input.type).toBe("number");
    expect(input.min).toBe("1");
    expect(input.max).toBe("100");
    expect(input.value).toBe("15");
    expect(host.textContent).toContain(pl.aff_max_links);
    expect(host.textContent).toContain(pl.aff_max_links_hint);
  });

  it("defaults links per partner input to 10 when omitted from settings", async () => {
    const withoutMaxLinks = { ...SETTINGS };
    delete withoutMaxLinks.max_links;
    await mount(withoutMaxLinks);
    expect(document.getElementById("aff-max-links").value).toBe("10");
  });

  it("reports a refused save", async () => {
    await mount();
    ApiClient.patch.mockRejectedValue(new Error("Enter the full shop address"));
    document.getElementById("aff-save").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("error", pl.int_save_failed, "Enter the full shop address");
  });

  it("shows a new secret once and forgets it on Close", async () => {
    await mount();
    ApiClient.post.mockResolvedValue({ secret: "ptw_fresh-secret-value", fingerprint: "ptw_fresh-se" });
    ApiClient.get.mockResolvedValue({ ...SETTINGS,
      secret: { fingerprint: "ptw_fresh-se", created_at: "2026-11-02T10:00:00Z" } });
    document.getElementById("aff-secret-create").click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/secret", {});
    const box = document.getElementById("aff-secret");
    expect(box.textContent).toContain("ptw_fresh-secret-value");
    expect(box.textContent).toContain(pl.aff_secret_once);
    document.getElementById("aff-secret-close").click();
    expect(document.body.textContent).not.toContain("ptw_fresh-secret-value");
    expect(document.getElementById("aff-secret").textContent).toContain("ptw_fresh-se");
  });

  it("asks before replacing an existing secret", async () => {
    await mount({ ...SETTINGS, secret: { fingerprint: "ptw_old12345", created_at: null } });
    document.getElementById("aff-secret-create").click();
    expect(ApiClient.post).not.toHaveBeenCalled();
    expect(document.getElementById("aff-secret").textContent).toContain(pl.aff_rotate_warning);
    document.getElementById("aff-rotate-cancel").click();
    expect(document.getElementById("aff-rotate-confirm")).toBeNull();
    document.getElementById("aff-secret-create").click();
    ApiClient.post.mockResolvedValue({ secret: "ptw_new", fingerprint: "ptw_new" });
    document.getElementById("aff-rotate-confirm").click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/secret", {});
  });

  it("reports the test event either way", async () => {
    await mount();
    ApiClient.post.mockResolvedValueOnce({ ok: true, status: 200 });
    document.getElementById("aff-test").click();
    await flush();
    expect(showToast).toHaveBeenLastCalledWith("success", pl.aff_test_ok, "");
    ApiClient.post.mockResolvedValueOnce({ ok: false, status: 404, error: "Switched off" });
    document.getElementById("aff-test").click();
    await flush();
    expect(showToast).toHaveBeenLastCalledWith("error", pl.aff_test_failed, "Switched off");
  });

  it("copies with the clipboard when there is one", async () => {
    await mount();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    document.getElementById("aff-snippet-copy").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(SETTINGS.snippet);
    expect(showToast).toHaveBeenCalledWith("success", pl.int_copied, "");
  });

  it("never turns a stored value into markup", async () => {
    const hostile = '"><img src=x onerror="window.pwned=1">';
    const host = await mount({ ...SETTINGS, shop_url: hostile, snippet: hostile,
      secret: { fingerprint: "<b>x</b>", created_at: null } });
    expect(host.querySelector("img, b")).toBeNull();
    expect(document.getElementById("aff-shop-url").value).toBe(hostile);
    expect(window.pwned).toBeUndefined();
  });

  it("stores the Stripe signing secret without ever showing it", async () => {
    await mount();
    expect(document.getElementById("aff-stripe-url").value).toBe(SETTINGS.stripe_webhook_url);
    expect(document.body.textContent).toContain(pl.aff_stripe_none);
    const input = document.getElementById("aff-stripe-secret");
    expect(input.type).toBe("password");
    document.getElementById("aff-stripe-save").click();
    expect(ApiClient.put).not.toHaveBeenCalled();
    ApiClient.put.mockResolvedValue({ ...SETTINGS,
      stripe_secret: { fingerprint: "whsec_abc123", created_at: null } });
    input.value = " whsec_abc123def456 ";
    document.getElementById("aff-stripe-save").click();
    await flush();
    expect(ApiClient.put).toHaveBeenCalledWith("/api/affiliate/stripe-secret",
      { secret: "whsec_abc123def456" });
    expect(document.getElementById("aff-stripe-secret").value).toBe("");
    expect(document.body.textContent).toContain("whsec_abc123");
    expect(document.body.textContent).not.toContain("whsec_abc123def456");
  });

  it("reports a refused Stripe secret", async () => {
    await mount();
    ApiClient.put.mockRejectedValue(new Error("Paste the Stripe secret"));
    document.getElementById("aff-stripe-secret").value = "nope";
    document.getElementById("aff-stripe-save").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("error", pl.int_save_failed, "Paste the Stripe secret");
  });

  it("reloads AffiliateSales once after a successful settings save", async () => {
    const reload = vi.fn().mockResolvedValue(undefined);
    globalThis.AffiliateSales = { reload };
    await mount({ ...SETTINGS, recurring_months: 12 });
    ApiClient.patch.mockResolvedValue({ ...SETTINGS, recurring_months: 0 });
    document.getElementById("aff-recurring-months").value = "0";
    document.getElementById("aff-save").click();
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("success", pl.int_saved, pl.aff_title);
  });

  it("does not reload AffiliateSales when saving settings fails", async () => {
    const reload = vi.fn().mockResolvedValue(undefined);
    globalThis.AffiliateSales = { reload };
    await mount();
    ApiClient.patch.mockRejectedValue(new Error("Invalid value"));
    document.getElementById("aff-save").click();
    await flush();
    expect(reload).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("error", pl.int_save_failed, "Invalid value");
  });

  it("saves cleanly when AffiliateSales is undefined", async () => {
    delete globalThis.AffiliateSales;
    await mount();
    ApiClient.patch.mockResolvedValue({ ...SETTINGS, recurring_months: 6 });
    document.getElementById("aff-recurring-months").value = "6";
    document.getElementById("aff-save").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("success", pl.int_saved, pl.aff_title);
    expect(showToast).not.toHaveBeenCalledWith("error", expect.anything(), expect.anything());
  });

  it("keeps the saved confirmation when AffiliateSales.reload rejects", async () => {
    const reload = vi.fn().mockRejectedValue(new Error("Network down"));
    globalThis.AffiliateSales = { reload };
    await mount();
    ApiClient.patch.mockResolvedValue({ ...SETTINGS, recurring_months: 0 });
    document.getElementById("aff-save").click();
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("success", pl.int_saved, pl.aff_title);
    expect(showToast).not.toHaveBeenCalledWith("error", expect.anything(), expect.anything());
  });

  it("updates the mounted sales table immediately when recurring_months changes 12 to 0 and 0 to 12", async () => {
    globalThis.AffiliateSales = realAffiliateSales;
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="int-affiliate"></div><div id="affiliate-sales"></div>';

    let currentMonths = 12;
    const renewalItem = {
      id: 2, order_id: "SUB-2002", source: "stripe", status: "pending", amount: "100.00",
      refunded_amount: null, currency: "PLN", occurred_at: "2026-11-01T10:00:00+00:00",
      partner_id: 5, partner_name: "Anna Partner", lead_id: null, commission: "10.00",
      commission_paid: false, is_renewal: true,
    };

    ApiClient.get.mockReset().mockImplementation((url) => {
      if (url === "/api/affiliate/settings") {
        return Promise.resolve({ ...SETTINGS, recurring_months: currentMonths });
      }
      if (url === "/api/partners") {
        return Promise.resolve({ partners: [{ id: 5, name: "Anna Partner" }] });
      }
      return Promise.resolve({
        items: [renewalItem], page: 1, per_page: 50, total: 1, recurring_months: currentMonths,
      });
    });
    ApiClient.patch.mockReset().mockImplementation((_url, body) => {
      currentMonths = body.recurring_months;
      return Promise.resolve({ ...SETTINGS, recurring_months: currentMonths });
    });
    showToast.mockReset();

    await AffiliateSettings.load();
    await AffiliateSales.load();

    const salesHost = document.getElementById("affiliate-sales");
    const initialBox = salesHost.querySelector('tr[data-id="2"] input[type="checkbox"]');
    expect(initialBox).not.toBeNull();
    initialBox.checked = true;
    initialBox.dispatchEvent(new Event("change"));
    expect(document.getElementById("aff-approve-selected")).not.toBeNull();

    document.getElementById("aff-recurring-months").value = "0";
    document.getElementById("aff-save").click();
    await flush();

    const rowAfterDisable = salesHost.querySelector('tr[data-id="2"]');
    expect([...rowAfterDisable.querySelectorAll("button")].map((b) => b.textContent)).toEqual([pl.aff_reject]);
    expect(rowAfterDisable.querySelector('input[type="checkbox"]')).toBeNull();
    expect(rowAfterDisable.textContent).toContain(pl.aff_recurring_disabled_info);
    expect(document.getElementById("aff-approve-selected")).toBeNull();

    document.getElementById("aff-recurring-months").value = "12";
    document.getElementById("aff-save").click();
    await flush();

    const rowAfterEnable = salesHost.querySelector('tr[data-id="2"]');
    expect([...rowAfterEnable.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      pl.aff_approve, pl.aff_reject,
    ]);
    expect(rowAfterEnable.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(rowAfterEnable.textContent).not.toContain(pl.aff_recurring_disabled_info);
  });
});
