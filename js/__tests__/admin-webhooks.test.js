/* ============================================================
   Settings › Integrations › Webhooks
   ============================================================

   Administrator panel for outgoing webhook endpoints: listing,
   creation with a secret shown once, inline validation, testing,
   switching on and off, delivery history, resend, editing, secret
   rotation, deletion, inert rendering and role refusal.
   ============================================================ */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadScript } from "./helpers/load-script.js";
import { appStub, dictionary } from "./helpers/copy.js";

const rerenderHooks = [];
const stub = appStub("pl");
stub.onRerender = (fn) => { rerenderHooks.push(fn); };

globalThis.App = stub;
globalThis.showToast = vi.fn();
globalThis.ApiClient = {
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
};

loadScript("js/icons.js");
loadScript("js/admin-webhooks.js");

const pl = dictionary("pl");

const ALL_EVENTS = [
  "lead.created",
  "lead.stage_changed",
  "lead.won",
  "lead.lost",
  "affiliate.conversion_created",
  "affiliate.conversion_approved",
  "affiliate.conversion_reversed",
  "payout.paid",
  "partner.activated",
];

function endpoint(overrides = {}) {
  return {
    id: 7,
    url: "https://hooks.example.com/in",
    description: "Zapier",
    events: ["lead.created", "lead.won"],
    enabled: true,
    secret_fingerprint: "ptwh_abcdef1",
    disabled_reason: null,
    disabled_at: null,
    consecutive_failures: 0,
    last_success_at: "2026-12-02T10:15:00Z",
    created_at: "2026-12-01T09:00:00Z",
    pending: 0,
    ...overrides,
  };
}

function listPayload(items, extra = {}) {
  return {
    endpoints: items,
    events: ALL_EVENTS,
    max_endpoints: 10,
    ...extra,
  };
}

async function mount(items = []) {
  document.body.innerHTML = '<div id="int-webhooks"></div>';
  ApiClient.get.mockReset().mockResolvedValue(listPayload(items));
  ApiClient.post.mockReset().mockResolvedValue({});
  ApiClient.patch.mockReset().mockResolvedValue({});
  ApiClient.delete.mockReset().mockResolvedValue({});
  showToast.mockReset();
  await AdminWebhooks.load();
  return document.getElementById("int-webhooks");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function openAddForm(host) {
  host.querySelector("#wh-add-btn").click();
}

function fillForm(host, { url = "", description = "", events = [] }) {
  const urlInput = host.querySelector("#wh-url");
  urlInput.value = url;
  urlInput.dispatchEvent(new window.Event("input", { bubbles: true }));
  const descInput = host.querySelector("#wh-description");
  descInput.value = description;
  descInput.dispatchEvent(new window.Event("input", { bubbles: true }));
  const chosen = new Set(events);
  for (const box of host.querySelectorAll('input[name="wh-events"]')) {
    box.checked = chosen.has(box.value);
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
  }
}

describe("admin webhooks panel — list, create and secret once", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("lists two endpoints with address, event labels, on/off state, fingerprint and last delivery", async () => {
    const first = endpoint({
      id: 7,
      url: "https://hooks.example.com/crm",
      description: "CRM sync",
      events: ["lead.created", "lead.won"],
      enabled: true,
      secret_fingerprint: "ptwh_1111111",
      last_success_at: "2026-12-02T10:15:00Z",
    });
    const second = endpoint({
      id: 8,
      url: "https://hooks.example.com/billing",
      description: "",
      events: ["payout.paid"],
      enabled: false,
      secret_fingerprint: "ptwh_2222222",
      last_success_at: null,
    });

    const host = await mount([first, second]);

    expect(ApiClient.get).toHaveBeenCalledWith("/api/webhooks");
    expect(host.querySelector(".panel-title").textContent).toBe(pl.wh_title);

    const rows = host.querySelectorAll("[data-endpoint-id]");
    expect(rows).toHaveLength(2);

    const row1 = host.querySelector('[data-endpoint-id="7"]');
    expect(row1.textContent).toContain("https://hooks.example.com/crm");
    expect(row1.textContent).toContain("CRM sync");
    expect(row1.textContent).toContain(pl.wh_event_lead_created);
    expect(row1.textContent).toContain(pl.wh_event_lead_won);
    expect(row1.textContent).toContain(pl.wh_on);
    expect(row1.textContent).toContain("ptwh_1111111");
    expect(row1.textContent).toContain("02.12.2026");

    const row2 = host.querySelector('[data-endpoint-id="8"]');
    expect(row2.textContent).toContain("https://hooks.example.com/billing");
    expect(row2.textContent).toContain(pl.wh_event_payout_paid);
    expect(row2.textContent).toContain(pl.wh_off);
    expect(row2.textContent).toContain("ptwh_2222222");
    expect(row2.textContent).toContain(pl.wh_waiting);
  });

  it("shows empty copy when no webhook address exists yet", async () => {
    const host = await mount([]);
    expect(host.textContent).toContain(pl.wh_empty);
    expect(host.querySelectorAll("[data-endpoint-id]")).toHaveLength(0);
  });

  it("adds an address, shows its secret once with Copy, reloads the list and clears the secret on Done", async () => {
    const rawSecret = "ptwh_super_secret_token_shown_once_value";
    const created = endpoint({
      id: 12,
      url: "https://hooks.example.com/zapier",
      description: "Zapier bridge",
      events: ["lead.created", "payout.paid"],
      enabled: false,
      secret_fingerprint: rawSecret.slice(0, 12),
      last_success_at: null,
    });
    const host = await mount([]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    openAddForm(host);
    fillForm(host, {
      url: "https://hooks.example.com/zapier",
      description: "Zapier bridge",
      events: ["lead.created", "payout.paid"],
    });

    ApiClient.post.mockResolvedValueOnce({ endpoint: created, secret: rawSecret });
    ApiClient.get.mockResolvedValueOnce(listPayload([created]));

    host.querySelector("#wh-save").click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledWith("/api/webhooks", {
      url: "https://hooks.example.com/zapier",
      events: ["lead.created", "payout.paid"],
      description: "Zapier bridge",
    });
    expect(ApiClient.get).toHaveBeenCalledTimes(2);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks");

    const secretBox = host.querySelector("#wh-secret-box");
    expect(secretBox).not.toBeNull();
    expect(secretBox.textContent).toContain(pl.wh_secret_title);
    expect(secretBox.textContent).toContain(pl.wh_secret_hint);
    expect(secretBox.querySelector("#wh-secret-value").textContent).toBe(rawSecret);

    // Secret must never be placed in attributes or browser storage.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    for (const node of secretBox.querySelectorAll("*")) {
      for (const attr of [...node.attributes]) {
        expect(attr.value).not.toContain(rawSecret);
      }
    }

    // Copy button copies the raw secret to the clipboard.
    secretBox.querySelector("#wh-secret-copy").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(rawSecret);
    expect(showToast).toHaveBeenCalledWith("success", pl.int_copied, "");

    // Reloaded list shows the new address.
    expect(host.querySelector('[data-endpoint-id="12"]').textContent)
      .toContain("https://hooks.example.com/zapier");

    // Pressing Done removes the secret box and leaves zero trace of the raw secret.
    secretBox.querySelector("#wh-secret-done").click();
    expect(host.querySelector("#wh-secret-box")).toBeNull();
    expect(document.body.textContent).not.toContain(rawSecret);
    expect(document.body.innerHTML).not.toContain(rawSecret);
  });

  it("shows wh_error_invalid_url next to the URL field and keeps the form filled on 400 invalid_url", async () => {
    const host = await mount([]);
    openAddForm(host);
    fillForm(host, {
      url: "http://127.0.0.1/hook",
      description: "Local",
      events: ["lead.created"],
    });

    const err = new Error("Bad url");
    err.status = 400;
    err.code = "invalid_url";
    ApiClient.post.mockRejectedValueOnce(err);

    host.querySelector("#wh-save").click();
    await flush();

    const urlError = host.querySelector("#wh-url-error");
    expect(urlError.textContent).toBe(pl.wh_error_invalid_url);
    expect(host.querySelector("#wh-url").value).toBe("http://127.0.0.1/hook");
    expect(host.querySelector("#wh-description").value).toBe("Local");
    expect(host.querySelector('input[name="wh-events"][value="lead.created"]').checked).toBe(true);
    expect(host.querySelector("#wh-save").disabled).toBe(false);
  });

  it("never calls the API and shows wh_pick_events when saving with no event ticked", async () => {
    const host = await mount([]);
    openAddForm(host);
    fillForm(host, {
      url: "https://hooks.example.com/zapier",
      description: "Zapier",
      events: [],
    });

    host.querySelector("#wh-save").click();
    await flush();

    expect(ApiClient.post).not.toHaveBeenCalled();
    expect(host.querySelector("#wh-events-error").textContent).toBe(pl.wh_pick_events);
    expect(host.querySelector("#wh-url").value).toBe("https://hooks.example.com/zapier");
  });

  it("closes the form on Cancel and registers a rerender hook once", async () => {
    const host = await mount([]);
    openAddForm(host);
    expect(host.querySelector("#wh-url")).not.toBeNull();
    host.querySelector("#wh-cancel").click();
    expect(host.querySelector("#wh-url")).toBeNull();
    expect(rerenderHooks.length).toBe(1);
  });
});
