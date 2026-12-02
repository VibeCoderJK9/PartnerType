/* ============================================================
   Affiliate › Discount codes
   ============================================================

   The list of discount codes assigned to partners and the administrator's
   form. Codes and partner names come from outside and stay text.
   ============================================================ */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

globalThis.App = appStub("pl");
globalThis.showToast = vi.fn();
globalThis.ApiClient = { get: vi.fn(), post: vi.fn() };

loadScript("js/admin-affiliate-codes.js");

const pl = dictionary("pl");

const PARTNERS = [{ id: 5, name: "Anna Partner" }, { id: 6, name: "Jan Partner" }];

function code(overrides = {}) {
  return {
    id: 3, code: "SUMMER10", partner_id: 5, partner_name: "Anna Partner", partner_active: true,
    stripe_promotion_code_id: "promo_1MiM6KLkdIwHu7ixrIaX4wgn",
    created_at: "2026-12-02T10:00:00+00:00", revoked_at: null, status: "live", ...overrides,
  };
}

function respond(items, extra = {}) {
  ApiClient.get.mockReset().mockImplementation((url) => {
    if (url === "/api/partners") return Promise.resolve({ partners: PARTNERS });
    return Promise.resolve({
      items, page: 1, per_page: 50, total: items.length, ...extra,
    });
  });
}

async function mount(items, role = "admin", extra = {}) {
  sessionStorage.setItem("ph_session", JSON.stringify({ role }));
  document.body.innerHTML = '<div id="affiliate-codes"></div>';
  respond(items, extra);
  ApiClient.post.mockReset().mockResolvedValue({});
  showToast.mockReset();
  await AffiliateCodes.load();
  return document.getElementById("affiliate-codes");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fill(host, { partner = "", text = "", promo = "" }) {
  host.querySelector("#aff-code-partner").value = partner;
  host.querySelector("#aff-code-text").value = text;
  host.querySelector("#aff-code-promo").value = promo;
}

describe("affiliate discount codes", () => {
  beforeEach(() => sessionStorage.clear());

  it("lists every code with its partner, promotion id, date and status", async () => {
    const host = await mount([code()]);
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/coupons?page=1");
    expect(host.querySelector(".panel-title").textContent).toBe(pl.aff_codes_title);
    const row = host.querySelector("#aff-codes-table tr[data-id='3']");
    const cells = [...row.querySelectorAll("td")].map((td) => td.textContent);
    expect(cells).toEqual([
      "SUMMER10", "Anna Partner", "promo_1MiM6KLkdIwHu7ixrIaX4wgn", "02.12.2026",
      pl.aff_code_status_live, pl.aff_code_revoke,
    ]);
    expect(row.querySelector(".badge-success")).not.toBeNull();
  });

  it("shows a code without a promotion id and a revoked code in neutral colours", async () => {
    const host = await mount([code({
      stripe_promotion_code_id: null, status: "revoked", revoked_at: "2026-12-03T10:00:00+00:00",
    })]);
    const cells = [...host.querySelectorAll("tr[data-id='3'] td")].map((td) => td.textContent);
    expect(cells[2]).toBe("—");
    expect(cells[4]).toBe(pl.aff_code_status_revoked);
    expect(host.querySelector("tr[data-id='3'] .badge-neutral")).not.toBeNull();
  });

  it("says so when no code exists yet", async () => {
    const host = await mount([]);
    expect(host.textContent).toContain(pl.aff_codes_empty);
    expect(host.querySelector("#aff-codes-table")).toBeNull();
  });

  it("says so when the list cannot be loaded", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-codes"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => (url === "/api/partners"
      ? Promise.resolve({ partners: PARTNERS }) : Promise.reject(new Error("down"))));
    await AffiliateCodes.load();
    expect(document.body.textContent).toContain(pl.aff_codes_load_failed);
    expect(document.getElementById("aff-code-add")).not.toBeNull();
  });

  it("offers the active partners in the form", async () => {
    const host = await mount([]);
    const options = [...host.querySelectorAll("#aff-code-partner option")];
    expect(options.map((o) => o.textContent)).toEqual([pl.aff_choose_partner, "Anna Partner",
      "Jan Partner"]);
    expect(options.map((o) => o.value)).toEqual(["", "5", "6"]);
  });

  it("assigns a code with exactly the three fields and reloads the list", async () => {
    const host = await mount([]);
    fill(host, { partner: "6", text: " Winter5 " });
    respond([code({ id: 4, code: "Winter5", partner_id: 6, partner_name: "Jan Partner" })]);
    host.querySelector("#aff-code-add").click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledTimes(1);
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/coupons", {
      partner_id: 6, code: "Winter5", stripe_promotion_code_id: null,
    });
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_code_added, "");
    expect(host.querySelector("#aff-code-text").value).toBe("");
    expect(host.querySelector("#aff-code-partner").value).toBe("");
    expect(host.querySelector("tr[data-id='4']").textContent).toContain("Winter5");
  });

  it("sends the trimmed promotion code id when one is typed", async () => {
    const host = await mount([]);
    fill(host, { partner: "5", text: "SPRING", promo: "  promo_abc123  " });
    host.querySelector("#aff-code-add").click();
    await flush();
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/coupons", {
      partner_id: 5, code: "SPRING", stripe_promotion_code_id: "promo_abc123",
    });
  });

  it("explains a refusal and keeps what was typed", async () => {
    const host = await mount([]);
    const refusal = "Ten kod rabatowy jest zajęty. Wybierz inny.";
    ApiClient.post.mockRejectedValue(new Error(refusal));
    fill(host, { partner: "6", text: "SUMMER10", promo: "promo_x1" });
    host.querySelector("#aff-code-add").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed, refusal);
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(host.querySelector("#aff-code-partner").value).toBe("6");
    expect(host.querySelector("#aff-code-text").value).toBe("SUMMER10");
    expect(host.querySelector("#aff-code-promo").value).toBe("promo_x1");
  });

  it("sends nothing while the partner or the code is missing", async () => {
    const host = await mount([]);
    fill(host, { partner: "", text: "SUMMER10" });
    host.querySelector("#aff-code-add").click();
    fill(host, { partner: "5", text: "   " });
    host.querySelector("#aff-code-add").click();
    await flush();
    expect(ApiClient.post).not.toHaveBeenCalled();
  });

  it("ignores a second click while the first request is running", async () => {
    const host = await mount([]);
    let finish;
    ApiClient.post.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    fill(host, { partner: "5", text: "SPRING" });
    const add = host.querySelector("#aff-code-add");
    add.click();
    add.click();
    finish({});
    await flush();
    expect(ApiClient.post).toHaveBeenCalledTimes(1);
  });

  describe("revoking", () => {
    let confirm;
    beforeEach(() => {
      confirm = vi.fn(() => true);
      window.confirm = confirm;
    });

    it("revokes a live code after a confirmation that names the code and the effect", async () => {
      const host = await mount([code()]);
      confirm.mockReturnValue(true);
      respond([code({ status: "revoked", revoked_at: "2026-12-03T10:00:00+00:00" })]);
      host.querySelector("tr[data-id='3'] button").click();
      await flush();
      expect(confirm).toHaveBeenCalledWith(App.t("aff_code_revoke_q", { code: "SUMMER10" }));
      expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/coupons/3/revoke", {});
      expect(showToast).toHaveBeenCalledWith("success", pl.aff_code_revoked, "");
      const row = host.querySelector("tr[data-id='3']");
      expect(row.textContent).toContain(pl.aff_code_status_revoked);
      expect(row.querySelector("button")).toBeNull();
    });

    it("sends nothing when the confirmation is declined", async () => {
      const host = await mount([code()]);
      confirm.mockReturnValue(false);
      host.querySelector("tr[data-id='3'] button").click();
      await flush();
      expect(ApiClient.post).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    });

    it("reports a refused revoke with the server's text", async () => {
      const host = await mount([code()]);
      confirm.mockReturnValue(true);
      ApiClient.post.mockRejectedValue(new Error("Ten kod już unieważniono."));
      host.querySelector("tr[data-id='3'] button").click();
      await flush();
      expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed,
        "Ten kod już unieważniono.");
    });

    it("gives a revoked row no actions", async () => {
      const host = await mount([code({ status: "revoked", revoked_at: "2026-12-03T10:00:00+00:00" })]);
      expect(host.querySelector("tr[data-id='3'] button")).toBeNull();
    });
  });

  it("lets a manager read the list without any control", async () => {
    const host = await mount([code(), code({ id: 4, code: "OLD5", status: "revoked" })], "manager");
    expect(host.querySelector("#aff-codes-table")).not.toBeNull();
    expect(host.textContent).toContain("SUMMER10");
    expect(host.querySelector("#aff-code-add")).toBeNull();
    expect(host.querySelector("#aff-code-partner")).toBeNull();
    expect(host.querySelector("#aff-code-text")).toBeNull();
    expect(host.querySelector("#aff-code-promo")).toBeNull();
    expect(host.querySelector("tbody button")).toBeNull();
    expect(host.querySelectorAll("thead th")).toHaveLength(5);
  });

  it("flags a live code whose partner is inactive", async () => {
    const host = await mount([
      code({ partner_active: false }),
      code({ id: 4, code: "OLD5", partner_active: false, status: "revoked" }),
      code({ id: 5, code: "FINE5" }),
    ]);
    expect(host.querySelector("tr[data-id='3']").textContent).toContain(pl.aff_code_partner_inactive);
    expect(host.querySelector("tr[data-id='4']").textContent).not.toContain(pl.aff_code_partner_inactive);
    expect(host.querySelector("tr[data-id='5']").textContent).not.toContain(pl.aff_code_partner_inactive);
  });

  it("pages through a long list", async () => {
    const host = await mount([code()], "admin", { total: 120, per_page: 50 });
    expect(host.textContent).toContain(App.t("aff_page", { page: 1, pages: 3 }));
    expect(document.getElementById("aff-codes-prev").disabled).toBe(true);
    document.getElementById("aff-codes-next").click();
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/coupons?page=2");
  });

  it("shows no pager for a single page", async () => {
    const host = await mount([code()]);
    expect(host.querySelector("#aff-codes-next")).toBeNull();
  });

  it("keeps hostile strings as text", async () => {
    const host = await mount([code({
      code: "<img src=x onerror=alert(1)>", partner_name: "<script>alert(1)</script>",
      stripe_promotion_code_id: "<b>promo</b>", partner_active: false,
    })]);
    const row = host.querySelector("tr[data-id='3']");
    expect(row.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(row.textContent).toContain("<script>alert(1)</script>");
    expect(row.textContent).toContain("<b>promo</b>");
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("b")).toBeNull();
  });

  it("shows hostile partner names in the form as text", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-codes"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => Promise.resolve(url === "/api/partners"
      ? { partners: [{ id: 9, name: "<img src=x onerror=alert(1)>" }] }
      : { items: [], page: 1, per_page: 50, total: 0 }));
    await AffiliateCodes.load();
    const host = document.getElementById("affiliate-codes");
    expect(host.querySelector("#aff-code-partner").textContent).toContain("<img src=x onerror=alert(1)>");
    expect(host.querySelector("img")).toBeNull();
  });
});
