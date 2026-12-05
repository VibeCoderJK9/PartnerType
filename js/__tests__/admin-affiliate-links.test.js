/* ============================================================
   Affiliate › Partner links
   ============================================================

   Every partner's referral links and their results, plus the
   administrator's form to create a named link for a partner.
   Partner names, link names and shop pages stay plain text.
   ============================================================ */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

globalThis.App = appStub("pl");
globalThis.showToast = vi.fn();
globalThis.ApiClient = { get: vi.fn(), post: vi.fn() };

loadScript("js/admin-affiliate-links.js");

const pl = dictionary("pl");

const PARTNERS = [{ id: 5, name: "Anna Partner" }, { id: 6, name: "Jan Partner" }];

function link(overrides = {}) {
  return {
    id: 10,
    code: "anna-main",
    url: "https://partners.example.com/r/anna-main",
    name: null,
    is_default: true,
    landing_path: null,
    partner_id: 5,
    partner_name: "Anna Partner",
    partner_active: true,
    created_at: "2026-12-02T10:00:00+00:00",
    revoked_at: null,
    status: "live",
    clicks: 12,
    purchases: 0,
    renewals: 0,
    pending_count: 0,
    pending_commission: "0.00",
    approved_commission: "0.00",
    ...overrides,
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
  document.body.innerHTML = '<div id="affiliate-links"></div>';
  respond(items, extra);
  ApiClient.post.mockReset().mockResolvedValue({});
  showToast.mockReset();
  await AffiliateLinks.load();
  return document.getElementById("affiliate-links");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function formatPln(amount) {
  return new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" }).format(Number(amount));
}

function fill(host, { partner = "", name = "", page = "" }) {
  host.querySelector("#aff-link-partner").value = partner;
  host.querySelector("#aff-link-name").value = name;
  host.querySelector("#aff-link-page").value = page;
}

describe("affiliate partner links", () => {
  beforeEach(() => sessionStorage.clear());

  it("lists every partner's links with default name, landing path, counts and formatted money", async () => {
    const items = [
      link({ id: 10, clicks: 12 }),
      link({
        id: 11,
        code: "jan-fair",
        url: "https://partners.example.com/r/jan-fair",
        name: "Fair 2027",
        is_default: false,
        landing_path: "/fair",
        partner_id: 6,
        partner_name: "Jan Partner",
        clicks: 3,
        purchases: 1,
        renewals: 2,
        pending_commission: "15.00",
        approved_commission: "40.00",
      }),
    ];
    const host = await mount(items);
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?page=1");
    expect(host.querySelector(".panel-title").textContent).toBe(pl.aff_links_admin_title);

    const tbl = host.querySelector("#aff-links-table");
    expect(tbl.classList.contains("data-table")).toBe(true);
    expect(tbl.classList.contains("aff-links-table")).toBe(true);
    const headers = [...tbl.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(headers[2]).toBe(pl.aff_link_col_url);
    expect(headers[2]).not.toBe(pl.aff_my_link);

    const annaRow = host.querySelector("#aff-links-table tr[data-id='10']");
    const annaTds = [...annaRow.querySelectorAll("td")];
    const annaCells = annaTds.map((td) => td.textContent);
    expect(annaTds[0].classList.contains("aff-link-cell-wrap")).toBe(false);
    expect(annaTds[1].classList.contains("aff-link-cell-wrap")).toBe(false);
    expect(annaTds[2].classList.contains("aff-link-cell-wrap")).toBe(true);
    expect(annaTds[3].classList.contains("aff-link-cell-wrap")).toBe(true);
    expect(annaTds[10].querySelector(".aff-link-actions")).not.toBeNull();
    expect(annaCells.slice(0, 10)).toEqual([
      "Anna Partner",
      pl.aff_default_link_name,
      "https://partners.example.com/r/anna-main",
      "—",
      "12",
      "0",
      "0",
      formatPln("0.00"),
      formatPln("0.00"),
      pl.aff_link_live,
    ]);
    expect(annaRow.querySelector(".badge-success")).not.toBeNull();

    const janRow = host.querySelector("#aff-links-table tr[data-id='11']");
    const janCells = [...janRow.querySelectorAll("td")].map((td) => td.textContent);
    expect(janCells.slice(0, 10)).toEqual([
      "Jan Partner",
      "Fair 2027",
      "https://partners.example.com/r/jan-fair",
      "/fair",
      "3",
      "1",
      "2",
      formatPln("15.00"),
      formatPln("40.00"),
      pl.aff_link_live,
    ]);
  });

  it("creates a link for a partner and lists it with its results", async () => {
    const host = await mount([link()]);
    const options = [...host.querySelectorAll("#aff-link-partner option")];
    expect(options.map((o) => o.textContent)).toEqual([
      pl.aff_choose_partner, "Anna Partner", "Jan Partner",
    ]);
    expect(options.map((o) => o.value)).toEqual(["", "5", "6"]);

    fill(host, { partner: "6", name: " Webinar ", page: " /webinar " });
    respond([
      link(),
      link({
        id: 12,
        code: "jan-webinar",
        url: "https://partners.example.com/r/jan-webinar",
        name: "Webinar",
        is_default: false,
        landing_path: "/webinar",
        partner_id: 6,
        partner_name: "Jan Partner",
        clicks: 4,
        purchases: 1,
        approved_commission: "40.00",
      }),
    ]);
    host.querySelector("#aff-link-create").click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledTimes(1);
    expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/links", {
      partner_id: 6,
      name: "Webinar",
      landing_path: "/webinar",
    });
    expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_created, "");
    expect(host.querySelector("#aff-link-partner").value).toBe("");
    expect(host.querySelector("#aff-link-name").value).toBe("");
    expect(host.querySelector("#aff-link-page").value).toBe("");
    const newRow = host.querySelector("#aff-links-table tr[data-id='12']");
    expect(newRow.textContent).toContain("Jan Partner");
    expect(newRow.textContent).toContain("Webinar");
    expect(newRow.textContent).toContain("/webinar");
    expect(newRow.textContent).toContain(formatPln("40.00"));
  });

  it("reports a refused link creation and keeps the typed inputs", async () => {
    const host = await mount([]);
    const refusal = "Ta nazwa jest już używana przez aktywny link.";
    ApiClient.post.mockRejectedValue(new Error(refusal));
    fill(host, { partner: "6", name: "Webinar", page: "/webinar" });
    host.querySelector("#aff-link-create").click();
    await flush();

    expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed, refusal);
    expect(showToast).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
    expect(host.querySelector("#aff-link-partner").value).toBe("6");
    expect(host.querySelector("#aff-link-name").value).toBe("Webinar");
    expect(host.querySelector("#aff-link-page").value).toBe("/webinar");
  });

  it("sends nothing while the partner or the link name is missing", async () => {
    const host = await mount([]);
    fill(host, { partner: "", name: "Webinar", page: "/webinar" });
    host.querySelector("#aff-link-create").click();
    fill(host, { partner: "6", name: "   ", page: "/webinar" });
    host.querySelector("#aff-link-create").click();
    await flush();
    expect(ApiClient.post).not.toHaveBeenCalled();
  });

  it("ignores a second click while creation is still running", async () => {
    const host = await mount([]);
    let finish;
    ApiClient.post.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    fill(host, { partner: "6", name: "Webinar", page: "" });
    const createBtn = host.querySelector("#aff-link-create");
    createBtn.click();
    createBtn.click();
    finish({});
    await flush();
    expect(ApiClient.post).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state when no links exist", async () => {
    const host = await mount([]);
    expect(host.textContent).toContain(pl.aff_links_empty);
    expect(host.textContent).not.toContain(pl.aff_links_empty_filtered);
    expect(host.querySelector("#aff-links-table")).toBeNull();
  });

  it("shows the filtered empty message when partner or status filters match no links", async () => {
    const host = await mount([link()]);
    respond([]);

    // Active partner filter only.
    const partnerSelect = host.querySelector("#aff-links-filter-partner");
    partnerSelect.value = "6";
    partnerSelect.dispatchEvent(new Event("change"));
    await flush();
    expect(host.textContent).toContain(pl.aff_links_empty_filtered);
    expect(host.textContent).not.toContain(pl.aff_links_empty);
    expect(host.querySelector("#aff-links-table")).toBeNull();

    // Active partner and status filters together.
    const statusSelectBoth = host.querySelector("#aff-links-filter-status");
    statusSelectBoth.value = "revoked";
    statusSelectBoth.dispatchEvent(new Event("change"));
    await flush();
    expect(host.textContent).toContain(pl.aff_links_empty_filtered);
    expect(host.textContent).not.toContain(pl.aff_links_empty);

    // Clear partner filter; status filter remains active.
    const partnerSelectClear = host.querySelector("#aff-links-filter-partner");
    partnerSelectClear.value = "";
    partnerSelectClear.dispatchEvent(new Event("change"));
    await flush();
    expect(host.textContent).toContain(pl.aff_links_empty_filtered);
    expect(host.textContent).not.toContain(pl.aff_links_empty);

    // Clear status filter; no filter remains active.
    const statusSelectClear = host.querySelector("#aff-links-filter-status");
    statusSelectClear.value = "";
    statusSelectClear.dispatchEvent(new Event("change"));
    await flush();
    expect(host.textContent).toContain(pl.aff_links_empty);
    expect(host.textContent).not.toContain(pl.aff_links_empty_filtered);
  });

  it("shows the filtered empty message for a manager when a filter matches no links", async () => {
    const host = await mount([link()], "manager");
    respond([]);

    const statusSelect = host.querySelector("#aff-links-filter-status");
    statusSelect.value = "revoked";
    statusSelect.dispatchEvent(new Event("change"));
    await flush();
    expect(host.textContent).toContain(pl.aff_links_empty_filtered);
    expect(host.textContent).not.toContain(pl.aff_links_empty);
    expect(host.querySelector("#aff-links-table")).toBeNull();
    expect(host.querySelector("#aff-link-create")).toBeNull();
  });

  it("shows a load error when the list request fails", async () => {
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-links"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => (url === "/api/partners"
      ? Promise.resolve({ partners: PARTNERS }) : Promise.reject(new Error("down"))));
    await AffiliateLinks.load();
    expect(document.body.textContent).toContain(pl.aff_links_load_failed);
    expect(document.getElementById("aff-link-create")).not.toBeNull();
  });

  describe("switching links off", () => {
    let confirm;
    beforeEach(() => {
      confirm = vi.fn(() => true);
      window.confirm = confirm;
    });

    it("switches off a live named link after confirmation and refreshes", async () => {
      const named = link({
        id: 11,
        code: "jan-fair",
        name: "Fair 2027",
        is_default: false,
        landing_path: "/fair",
        partner_id: 6,
        partner_name: "Jan Partner",
      });
      const host = await mount([link(), named]);
      expect(host.querySelector("#aff-link-revoke-10")).toBeNull();
      const btn = host.querySelector("#aff-link-revoke-11");
      expect(btn).not.toBeNull();

      respond([link(), { ...named, status: "revoked", revoked_at: "2026-12-03T10:00:00+00:00" }]);
      btn.click();
      await flush();

      expect(confirm).toHaveBeenCalledWith(App.t("aff_link_revoke_q", { name: "Fair 2027" }));
      expect(ApiClient.post).toHaveBeenCalledWith("/api/affiliate/links/11/revoke", {});
      expect(showToast).toHaveBeenCalledWith("success", pl.aff_link_revoked, "");
      const row = host.querySelector("tr[data-id='11']");
      expect(row.textContent).toContain(pl.aff_link_off);
      expect(row.querySelector(".badge-neutral")).not.toBeNull();
      expect(row.querySelector("#aff-link-revoke-11")).toBeNull();
      expect(row.querySelector("#aff-link-qr-svg-11")).toBeNull();
      expect(row.querySelector("#aff-link-qr-png-11")).toBeNull();
    });

    it("sends nothing when switch-off confirmation is declined", async () => {
      const named = link({ id: 11, name: "Fair 2027", is_default: false });
      const host = await mount([named]);
      confirm.mockReturnValue(false);
      host.querySelector("#aff-link-revoke-11").click();
      await flush();
      expect(ApiClient.post).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    });

    it("reports a refused switch-off with the server message and keeps unsaved create-form inputs", async () => {
      const named = link({ id: 11, name: "Fair 2027", is_default: false });
      const host = await mount([named]);
      fill(host, { partner: "6", name: "Draft campaign", page: "/draft" });
      ApiClient.post.mockRejectedValue(new Error("Ten link jest już wyłączony."));
      host.querySelector("#aff-link-revoke-11").click();
      await flush();
      expect(showToast).toHaveBeenCalledWith("error", pl.aff_action_failed,
        "Ten link jest już wyłączony.");
      expect(host.querySelector("#aff-link-partner").value).toBe("6");
      expect(host.querySelector("#aff-link-name").value).toBe("Draft campaign");
      expect(host.querySelector("#aff-link-page").value).toBe("/draft");
    });

    it("clamps back to page 1 after switching off the sole live link on page 2", async () => {
      const page1Item = link({ id: 10, name: "First", is_default: false, status: "live" });
      const page2Item = link({ id: 51, name: "Last Live", is_default: false, status: "live" });
      const host = await mount([page1Item], "admin", { page: 1, per_page: 50, total: 51 });

      // Filter by live status and advance to page 2.
      ApiClient.get.mockReset()
        .mockResolvedValueOnce({ items: [page1Item], page: 1, per_page: 50, total: 51 })
        .mockResolvedValueOnce({ items: [page2Item], page: 2, per_page: 50, total: 51 });
      const statusFilter = host.querySelector("#aff-links-filter-status");
      statusFilter.value = "live";
      statusFilter.dispatchEvent(new Event("change"));
      await flush();
      host.querySelector("#aff-links-next").click();
      await flush();
      expect(host.querySelector("tr[data-id='51']")).not.toBeNull();

      // Revoking item 51 makes page 2 empty while 50 live items remain on page 1.
      ApiClient.get.mockReset()
        .mockResolvedValueOnce({ items: [], page: 2, per_page: 50, total: 50 })
        .mockResolvedValueOnce({ items: [page1Item], page: 1, per_page: 50, total: 50 });
      host.querySelector("#aff-link-revoke-51").click();
      await flush();

      expect(ApiClient.get).toHaveBeenNthCalledWith(1, "/api/affiliate/links?status=live&page=2");
      expect(ApiClient.get).toHaveBeenNthCalledWith(2, "/api/affiliate/links?status=live&page=1");
      expect(host.querySelector("tr[data-id='10']")).not.toBeNull();
      expect(host.textContent).not.toContain(pl.aff_links_empty);
    });

    it("omits switch-off on the default link and on switched-off rows", async () => {
      const host = await mount([
        link({ id: 10, is_default: true, status: "live" }),
        link({
          id: 12, name: "Old", is_default: false, status: "revoked",
          revoked_at: "2026-12-03T10:00:00+00:00",
        }),
      ]);
      expect(host.querySelector("#aff-link-revoke-10")).toBeNull();
      expect(host.querySelector("#aff-link-revoke-12")).toBeNull();
    });
  });

  it("offers SVG and PNG QR download anchors on live rows and omits them on switched-off rows", async () => {
    const host = await mount([
      link({ id: 10, code: "anna-main", is_default: true, status: "live" }),
      link({
        id: 11, code: "jan-fair", name: "Fair 2027", is_default: false, status: "live",
      }),
      link({
        id: 12, code: "old-link", name: "Old", is_default: false, status: "revoked",
        revoked_at: "2026-12-03T10:00:00+00:00",
      }),
    ]);
    for (const [id, code] of [[10, "anna-main"], [11, "jan-fair"]]) {
      const svg = host.querySelector(`#aff-link-qr-svg-${id}`);
      const png = host.querySelector(`#aff-link-qr-png-${id}`);
      expect(svg).not.toBeNull();
      expect(png).not.toBeNull();
      expect(svg.tagName).toBe("A");
      expect(png.tagName).toBe("A");
      expect(svg.getAttribute("href")).toBe(`/api/affiliate/links/${id}/qr?format=svg`);
      expect(png.getAttribute("href")).toBe(`/api/affiliate/links/${id}/qr?format=png`);
      expect(svg.getAttribute("download")).toBe(`partnertype-link-${code}.svg`);
      expect(png.getAttribute("download")).toBe(`partnertype-link-${code}.png`);
      expect(svg.textContent).toBe(pl.aff_link_qr_svg);
      expect(png.textContent).toBe(pl.aff_link_qr_png);
    }
    expect(host.querySelector("#aff-link-qr-svg-12")).toBeNull();
    expect(host.querySelector("#aff-link-qr-png-12")).toBeNull();
  });

  it("filters by partner and status and pages through results", async () => {
    const host = await mount([link()], "admin", { total: 120, per_page: 50 });
    expect(host.textContent).toContain(App.t("aff_page", { page: 1, pages: 3 }));
    expect(host.querySelector("#aff-links-prev").disabled).toBe(true);
    expect(host.querySelector("#aff-links-next").disabled).toBe(false);

    const statusOptions = [...host.querySelectorAll("#aff-links-filter-status option")];
    expect(statusOptions.map((o) => [o.value, o.textContent])).toEqual([
      ["", pl.aff_links_filter_all],
      ["live", pl.aff_link_live],
      ["revoked", pl.aff_link_off],
    ]);

    host.querySelector("#aff-links-next").click();
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?page=2");

    const partnerFilter = host.querySelector("#aff-links-filter-partner");
    partnerFilter.value = "6";
    partnerFilter.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?partner_id=6&page=1");

    const statusFilter = host.querySelector("#aff-links-filter-status");
    statusFilter.value = "live";
    statusFilter.dispatchEvent(new Event("change"));
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?partner_id=6&status=live&page=1");

    host.querySelector("#aff-links-next").click();
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?partner_id=6&status=live&page=2");

    host.querySelector("#aff-links-prev").click();
    await flush();
    expect(ApiClient.get).toHaveBeenCalledWith("/api/affiliate/links?partner_id=6&status=live&page=1");
  });

  it("shows no pager for a single page", async () => {
    const host = await mount([link()]);
    expect(host.querySelector("#aff-links-next")).toBeNull();
  });

  it("ignores stale responses when a newer filter request finishes first", async () => {
    const host = await mount([link()]);
    let resolveSlow;
    const slow = new Promise((resolve) => { resolveSlow = resolve; });
    const fastItems = [link({ id: 20, name: "Fast", is_default: false })];
    ApiClient.get.mockReset()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce({ items: fastItems, page: 1, per_page: 50, total: 1 });

    const statusFilter = host.querySelector("#aff-links-filter-status");
    statusFilter.value = "revoked";
    statusFilter.dispatchEvent(new Event("change"));
    statusFilter.value = "live";
    statusFilter.dispatchEvent(new Event("change"));
    await flush();

    expect(host.querySelector("tr[data-id='20']")).not.toBeNull();

    resolveSlow({ items: [link({ id: 99, name: "Stale", is_default: false })], page: 1, per_page: 50, total: 1 });
    await flush();
    expect(host.querySelector("tr[data-id='20']")).not.toBeNull();
    expect(host.querySelector("tr[data-id='99']")).toBeNull();
  });

  it("gives a manager the read-only list with numbers and QR anchors and no create or revoke controls", async () => {
    const host = await mount([
      link({ id: 10, clicks: 12 }),
      link({
        id: 11, code: "jan-fair", name: "Fair 2027", is_default: false,
        landing_path: "/fair", partner_id: 6, partner_name: "Jan Partner",
        clicks: 3, purchases: 1, approved_commission: "40.00",
      }),
    ], "manager");

    expect(host.querySelector("#aff-links-table")).not.toBeNull();
    expect(host.textContent).toContain("Anna Partner");
    expect(host.textContent).toContain("Fair 2027");
    expect(host.textContent).toContain(formatPln("40.00"));
    expect(host.querySelector("#aff-link-create")).toBeNull();
    expect(host.querySelector("#aff-link-partner")).toBeNull();
    expect(host.querySelector("#aff-link-name")).toBeNull();
    expect(host.querySelector("#aff-link-page")).toBeNull();
    expect(host.querySelector("#aff-link-revoke-10")).toBeNull();
    expect(host.querySelector("#aff-link-revoke-11")).toBeNull();
    expect(host.querySelector("tbody button")).toBeNull();
    expect(host.querySelector("#aff-link-qr-svg-10")).not.toBeNull();
    expect(host.querySelector("#aff-link-qr-png-11")).not.toBeNull();
    expect(host.querySelector("#aff-links-filter-partner")).not.toBeNull();
    expect(host.querySelector("#aff-links-filter-status")).not.toBeNull();
  });

  it("renders hostile partner names, link names and landing paths strictly as text", async () => {
    const xss = "<img src=x onerror=alert(1)>";
    const scriptXss = "<script>alert(1)</script>";
    sessionStorage.setItem("ph_session", JSON.stringify({ role: "admin" }));
    document.body.innerHTML = '<div id="affiliate-links"></div>';
    ApiClient.get.mockReset().mockImplementation((url) => Promise.resolve(url === "/api/partners"
      ? { partners: [{ id: 9, name: xss }] }
      : {
        items: [link({
          id: 15,
          name: xss,
          is_default: false,
          partner_id: 9,
          partner_name: scriptXss,
          landing_path: "/shop?<b>1</b>",
        })],
        page: 1,
        per_page: 50,
        total: 1,
      }));
    await AffiliateLinks.load();
    const host = document.getElementById("affiliate-links");
    const row = host.querySelector("tr[data-id='15']");
    expect(row.textContent).toContain(xss);
    expect(row.textContent).toContain(scriptXss);
    expect(row.textContent).toContain("/shop?<b>1</b>");
    expect(host.querySelector("#aff-link-partner").textContent).toContain(xss);
    expect(host.querySelector("#aff-links-filter-partner").textContent).toContain(xss);
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("b")).toBeNull();
  });

  it("formats link commissions using the instance currency from the response", async () => {
    const formatEur = (amount) => new Intl.NumberFormat("pl-PL", {
      style: "currency", currency: "EUR",
    }).format(Number(amount));
    const host = await mount([
      link({
        id: 21, name: "Euro Fair", is_default: false,
        pending_commission: "12.50", approved_commission: "45.00",
      }),
    ], "admin", { currency: "EUR" });
    const cells = [...host.querySelector("tr[data-id='21']").querySelectorAll("td")]
      .map((td) => td.textContent);
    expect(cells[7]).toBe(formatEur("12.50"));
    expect(cells[8]).toBe(formatEur("45.00"));
  });

  it("marks live links of inactive partners with a paused note and omits it on revoked or active rows", async () => {
    const host = await mount([
      link({ id: 31, partner_name: "Paused Partner", partner_active: false, status: "live" }),
      link({ id: 32, partner_name: "Revoked Partner", partner_active: false, status: "revoked" }),
      link({ id: 33, partner_name: "Active Partner", partner_active: true, status: "live" }),
    ]);
    const pausedCell = host.querySelector("tr[data-id='31'] td").textContent;
    const revokedCell = host.querySelector("tr[data-id='32'] td").textContent;
    const activeCell = host.querySelector("tr[data-id='33'] td").textContent;
    expect(pausedCell).toContain("Paused Partner");
    expect(pausedCell).toContain(pl.aff_link_partner_inactive);
    expect(revokedCell).toBe("Revoked Partner");
    expect(activeCell).toBe("Active Partner");
  });
});
