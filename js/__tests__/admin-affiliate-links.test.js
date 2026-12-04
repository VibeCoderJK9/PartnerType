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

    const annaRow = host.querySelector("#aff-links-table tr[data-id='10']");
    const annaCells = [...annaRow.querySelectorAll("td")].map((td) => td.textContent);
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
    expect(host.querySelector("#aff-links-table")).toBeNull();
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
});
