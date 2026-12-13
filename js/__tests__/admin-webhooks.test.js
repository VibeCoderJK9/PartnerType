/* ============================================================
   Settings › Integrations › Webhooks
   ============================================================

   Administrator panel for outgoing webhook endpoints: listing,
   creation with a secret shown once, inline validation, testing,
   switching on and off, delivery history, resend, editing, secret
   rotation, deletion, inert rendering and role refusal.
   ============================================================ */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  "affiliate.conversion_rejected",
  "affiliate.conversion_refunded",
  "affiliate.conversion_flagged",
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

  it("lists the three affiliate order lifecycle events with their Polish labels in the add form", async () => {
    const host = await mount([]);
    openAddForm(host);

    for (const suffix of ["rejected", "refunded", "flagged"]) {
      const box = host.querySelector(`#wh-event-affiliate-conversion_${suffix}`);
      expect(box).not.toBeNull();
      expect(box.value).toBe(`affiliate.conversion_${suffix}`);
      const label = box.closest("label");
      expect(label.textContent).toBe(pl[`wh_event_affiliate_conversion_${suffix}`]);
      expect(label.textContent).not.toContain("affiliate.");
    }
  });

  it("names the review event with the same words as the order filter in the panel", () => {
    expect(pl.wh_event_affiliate_conversion_flagged).toBe("Zamówienie afiliacyjne do sprawdzenia");
    expect(pl.wh_event_affiliate_conversion_flagged.toLowerCase()).toContain(pl.aff_status_review.toLowerCase());
  });

  it("falls back to all twelve events when the server sends no event list", async () => {
    document.body.innerHTML = '<div id="int-webhooks"></div>';
    ApiClient.get.mockReset().mockResolvedValue(listPayload([], { events: [] }));
    await AdminWebhooks.load();
    const host = document.getElementById("int-webhooks");
    openAddForm(host);

    const values = [...host.querySelectorAll('input[name="wh-events"]')].map((box) => box.value);
    expect(values).toEqual(ALL_EVENTS);
    expect(values).toHaveLength(12);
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

function delivery(overrides = {}) {
  return {
    id: 91,
    event_id: "evt_0123456789abcdef0123456789abcdef",
    type: "lead.created",
    status: "failed",
    attempts: 8,
    last_status: 502,
    last_error: "http_status",
    last_attempt_at: "2026-12-02T11:30:00Z",
    next_attempt_at: "2026-12-02T11:30:00Z",
    delivered_at: null,
    is_test: false,
    created_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

describe("admin webhooks panel — test, switch on/off, history and resend", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("sends a test delivery, disables the button while in flight, and reports success, failure reason or 429 wait", async () => {
    const host = await mount([endpoint({ id: 7 })]);

    let resolveTest;
    ApiClient.post.mockImplementationOnce(() => new Promise((resolve) => {
      resolveTest = resolve;
    }));

    const testBtn = host.querySelector('[data-endpoint-id="7"] [data-action="test"]');
    testBtn.click();
    expect(testBtn.disabled).toBe(true);
    expect(ApiClient.post).toHaveBeenCalledWith("/api/webhooks/7/test", {});

    resolveTest({ delivered: true, status: 200, error: null, delivery_id: 1, event_id: "evt_1" });
    await flush();

    expect(host.querySelector('[data-endpoint-id="7"] .wh-row-result').textContent)
      .toBe(pl.wh_test_delivered.replace("{status}", "200"));
    expect(host.querySelector('[data-endpoint-id="7"] [data-action="test"]').disabled).toBe(false);

    // Blocked address failure reports wh_error_blocked_address.
    ApiClient.post.mockResolvedValueOnce({
      delivered: false, status: null, error: "blocked_address", delivery_id: 2, event_id: "evt_2",
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="test"]').click();
    await flush();
    expect(host.querySelector('[data-endpoint-id="7"] .wh-row-result').textContent)
      .toBe(pl.wh_error_blocked_address);

    // HTTP status failure includes both the error text and the status code.
    ApiClient.post.mockResolvedValueOnce({
      delivered: false, status: 500, error: "http_status", delivery_id: 3, event_id: "evt_3",
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="test"]').click();
    await flush();
    const httpResult = host.querySelector('[data-endpoint-id="7"] .wh-row-result').textContent;
    expect(httpResult).toContain(pl.wh_error_http_status);
    expect(httpResult).toContain("500");

    // 429 rate limit shows wh_test_wait.
    const rateErr = new Error("Too many");
    rateErr.status = 429;
    rateErr.code = "rate_limited";
    ApiClient.post.mockRejectedValueOnce(rateErr);
    host.querySelector('[data-endpoint-id="7"] [data-action="test"]').click();
    await flush();
    expect(host.querySelector('[data-endpoint-id="7"] .wh-row-result').textContent)
      .toBe(pl.wh_test_wait);
  });

  it("switches an endpoint off and on via PATCH and updates the row state", async () => {
    const host = await mount([endpoint({ id: 7, enabled: true })]);

    ApiClient.patch.mockResolvedValueOnce({ endpoint: endpoint({ id: 7, enabled: false }) });
    const offBtn = host.querySelector('[data-endpoint-id="7"] [data-action="toggle"]');
    expect(offBtn.textContent).toBe(pl.wh_switch_off);
    offBtn.click();
    await flush();

    expect(ApiClient.patch).toHaveBeenCalledWith("/api/webhooks/7", { enabled: false });
    expect(host.querySelector('[data-endpoint-id="7"]').textContent).toContain(pl.wh_off);

    const onBtn = host.querySelector('[data-endpoint-id="7"] [data-action="toggle"]');
    expect(onBtn.textContent).toBe(pl.wh_switch_on);
    ApiClient.patch.mockResolvedValueOnce({ endpoint: endpoint({ id: 7, enabled: true }) });
    onBtn.click();
    await flush();

    expect(ApiClient.patch).toHaveBeenCalledWith("/api/webhooks/7", { enabled: true });
    expect(host.querySelector('[data-endpoint-id="7"]').textContent).toContain(pl.wh_on);
  });

  it("shows the automatic switch-off reason and date when disabled_reason is failing", async () => {
    const host = await mount([endpoint({
      id: 7,
      enabled: false,
      disabled_reason: "failing",
      disabled_at: "2026-12-02T14:20:00Z",
    })]);

    const row = host.querySelector('[data-endpoint-id="7"]');
    expect(row.textContent).toContain(pl.wh_disabled_failing.replace("{date}", "02.12.2026"));
  });

  it("loads delivery history with event, status, attempts, HTTP status, reason, time and test marker", async () => {
    const host = await mount([endpoint({ id: 7, enabled: true })]);
    const rows = [
      delivery({
        id: 91,
        type: "lead.created",
        status: "failed",
        attempts: 8,
        last_status: 502,
        last_error: "http_status",
        is_test: false,
      }),
      delivery({
        id: 92,
        type: "webhook.test",
        status: "delivered",
        attempts: 1,
        last_status: 200,
        last_error: null,
        delivered_at: "2026-12-02T11:40:00Z",
        is_test: true,
      }),
      delivery({
        id: 93,
        type: "payout.paid",
        status: "delivered",
        attempts: 1,
        last_status: 204,
        last_error: null,
        delivered_at: "2026-12-02T11:45:00Z",
        is_test: false,
      }),
      delivery({
        id: 94,
        type: "lead.won",
        status: "pending",
        attempts: 2,
        last_status: null,
        last_error: "timeout",
        is_test: false,
      }),
    ];
    ApiClient.get.mockResolvedValueOnce({ deliveries: rows });

    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await flush();

    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks/7/deliveries?limit=50");

    const row91 = host.querySelector('tr[data-delivery-id="91"]');
    expect(row91.textContent).toContain(pl.wh_event_lead_created);
    expect(row91.textContent).toContain(pl.wh_status_failed);
    expect(row91.textContent).toContain("8");
    expect(row91.textContent).toContain("502");
    expect(row91.textContent).toContain(pl.wh_error_http_status);
    expect(row91.textContent).toContain("02.12.2026");
    expect(row91.querySelector('[data-action="resend"]')).not.toBeNull();

    const row92 = host.querySelector('tr[data-delivery-id="92"]');
    expect(row92.textContent).toContain(pl.wh_event_webhook_test);
    expect(row92.textContent).toContain(pl.wh_test_marker);
    expect(row92.textContent).toContain(pl.wh_status_delivered);
    expect(row92.textContent).toContain("200");
    expect(row92.querySelector('[data-action="resend"]')).toBeNull();

    const row93 = host.querySelector('tr[data-delivery-id="93"]');
    expect(row93.textContent).toContain(pl.wh_event_payout_paid);
    expect(row93.querySelector('[data-action="resend"]')).not.toBeNull();

    const row94 = host.querySelector('tr[data-delivery-id="94"]');
    expect(row94.textContent).toContain(pl.wh_status_pending);
    expect(row94.textContent).toContain(pl.wh_error_timeout);
    expect(row94.querySelector('[data-action="resend"]')).toBeNull();

    // Resend on failed row 91 calls POST /api/webhooks/deliveries/91/resend and moves it to pending.
    ApiClient.post.mockResolvedValueOnce({
      delivery: delivery({
        id: 91,
        status: "pending",
        attempts: 0,
        last_status: null,
        last_error: null,
      }),
    });
    row91.querySelector('[data-action="resend"]').click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledWith("/api/webhooks/deliveries/91/resend", {});
    const updated91 = host.querySelector('tr[data-delivery-id="91"]');
    expect(updated91.textContent).toContain(pl.wh_status_pending);
    expect(updated91.querySelector('[data-action="resend"]')).toBeNull();

    // Clicking Delivery history again toggles the table closed.
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    expect(host.querySelector('tr[data-delivery-id="91"]')).toBeNull();
  });

  it("omits Send again on every delivery row of a switched-off endpoint", async () => {
    const host = await mount([endpoint({ id: 7, enabled: false })]);
    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({ id: 91, status: "failed", is_test: false }),
        delivery({ id: 93, status: "delivered", is_test: false }),
      ],
    });

    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await flush();

    expect(host.querySelectorAll('[data-action="resend"]')).toHaveLength(0);
  });

  it("shows empty and failure states for delivery history", async () => {
    const host = await mount([endpoint({ id: 7, enabled: true })]);

    ApiClient.get.mockResolvedValueOnce({ deliveries: [] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await flush();
    expect(host.querySelector(".wh-history").textContent).toContain(pl.wh_history_empty);

    // Close and re-open with a rejected request.
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    ApiClient.get.mockRejectedValueOnce(new Error("down"));
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await flush();
    expect(host.querySelector(".wh-history").textContent).toContain(pl.wh_history_load_failed);
  });

  it("falls back to manual selection warning when clipboard write fails", async () => {
    const rawSecret = "ptwh_fallback_copy_secret_value_123456";
    const host = await mount([endpoint({ id: 7 })]);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });

    host.querySelector('[data-endpoint-id="7"] [data-action="rotate"]').click();
    ApiClient.post.mockResolvedValueOnce({
      secret: rawSecret,
      secret_fingerprint: rawSecret.slice(0, 12),
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="rotate"]').click();
    await flush();

    host.querySelector("#wh-secret-copy").click();
    await flush();
    expect(showToast).toHaveBeenCalledWith("warning", pl.int_copy_failed, "");
  });
});

describe("admin webhooks panel — edit, rotate secret, delete, hostile strings and 403", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("opens the form filled with the endpoint fields on Edit and saves through PATCH", async () => {
    const original = endpoint({
      id: 7,
      url: "https://hooks.example.com/old",
      description: "Old receiver",
      events: ["lead.created", "lead.won"],
    });
    const host = await mount([original]);

    host.querySelector('[data-endpoint-id="7"] [data-action="edit"]').click();

    expect(host.querySelector("#wh-url").value).toBe("https://hooks.example.com/old");
    expect(host.querySelector("#wh-description").value).toBe("Old receiver");
    expect(host.querySelector('input[name="wh-events"][value="lead.created"]').checked).toBe(true);
    expect(host.querySelector('input[name="wh-events"][value="lead.won"]').checked).toBe(true);
    expect(host.querySelector('input[name="wh-events"][value="payout.paid"]').checked).toBe(false);

    fillForm(host, {
      url: "https://hooks.example.com/new",
      description: "Updated receiver",
      events: ["lead.won", "payout.paid"],
    });

    const updated = endpoint({
      id: 7,
      url: "https://hooks.example.com/new",
      description: "Updated receiver",
      events: ["lead.won", "payout.paid"],
    });
    ApiClient.patch.mockResolvedValueOnce({ endpoint: updated });

    host.querySelector("#wh-save").click();
    await flush();

    expect(ApiClient.patch).toHaveBeenCalledWith("/api/webhooks/7", {
      url: "https://hooks.example.com/new",
      events: ["lead.won", "payout.paid"],
      description: "Updated receiver",
    });
    expect(host.querySelector("#wh-form")).toBeNull();
    const row = host.querySelector('[data-endpoint-id="7"]');
    expect(row.textContent).toContain("https://hooks.example.com/new");
    expect(row.textContent).toContain("Updated receiver");
    expect(row.textContent).toContain(pl.wh_event_payout_paid);
  });

  it("requires a second click to replace the signing secret and shows the new secret once until Done", async () => {
    const newSecret = "ptwh_rotated_secret_value_shown_once_only";
    const host = await mount([endpoint({ id: 7, secret_fingerprint: "ptwh_oldold1" })]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const firstClick = host.querySelector('[data-endpoint-id="7"] [data-action="rotate"]');
    expect(firstClick.textContent).toBe(pl.wh_rotate);
    firstClick.click();
    expect(ApiClient.post).not.toHaveBeenCalled();

    const confirmBtn = host.querySelector('[data-endpoint-id="7"] [data-action="rotate"]');
    expect(confirmBtn.textContent).toBe(pl.wh_rotate_confirm);
    expect(confirmBtn.className).toContain("btn-danger");

    ApiClient.post.mockResolvedValueOnce({
      secret: newSecret,
      secret_fingerprint: newSecret.slice(0, 12),
    });
    confirmBtn.click();
    await flush();

    expect(ApiClient.post).toHaveBeenCalledWith("/api/webhooks/7/secret", {});
    const secretBox = host.querySelector("#wh-secret-box");
    expect(secretBox).not.toBeNull();
    expect(secretBox.querySelector("#wh-secret-value").textContent).toBe(newSecret);
    expect(host.querySelector('[data-endpoint-id="7"]').textContent)
      .toContain(newSecret.slice(0, 12));

    secretBox.querySelector("#wh-secret-copy").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(newSecret);

    secretBox.querySelector("#wh-secret-done").click();
    expect(host.querySelector("#wh-secret-box")).toBeNull();
    expect(document.body.textContent).not.toContain(newSecret);
    expect(document.body.innerHTML).not.toContain(newSecret);
  });

  it("requires a second click to delete an address and removes its row", async () => {
    const host = await mount([
      endpoint({ id: 7, url: "https://hooks.example.com/first" }),
      endpoint({ id: 8, url: "https://hooks.example.com/second" }),
    ]);

    const firstClick = host.querySelector('[data-endpoint-id="7"] [data-action="delete"]');
    expect(firstClick.textContent).toBe(pl.wh_delete);
    firstClick.click();
    expect(ApiClient.delete).not.toHaveBeenCalled();

    const confirmBtn = host.querySelector('[data-endpoint-id="7"] [data-action="delete"]');
    expect(confirmBtn.textContent).toBe(pl.wh_delete_confirm);
    expect(confirmBtn.className).toContain("btn-danger");

    ApiClient.delete.mockResolvedValueOnce({ deleted: true });
    confirmBtn.click();
    await flush();

    expect(ApiClient.delete).toHaveBeenCalledWith("/api/webhooks/7");
    expect(host.querySelector('[data-endpoint-id="7"]')).toBeNull();
    expect(host.querySelector('[data-endpoint-id="8"]')).not.toBeNull();
  });

  it("draws hostile HTML strings in address and description as literal text with zero injected elements", async () => {
    const payload = "<img src=x onerror=alert(1)>";
    const host = await mount([
      endpoint({
        id: 7,
        url: `https://hooks.example.com/${payload}`,
        description: payload,
      }),
    ]);

    expect(host.textContent).toContain(payload);
    expect(document.querySelectorAll("#int-webhooks img")).toHaveLength(0);
    expect(document.querySelectorAll("#int-webhooks script")).toHaveLength(0);
  });

  it("leaves #int-webhooks empty and makes no other request when GET /api/webhooks rejects with 403", async () => {
    document.body.innerHTML = '<div id="int-webhooks"></div>';
    const forbidden = new Error("Forbidden");
    forbidden.status = 403;
    ApiClient.get.mockReset().mockRejectedValueOnce(forbidden);
    ApiClient.post.mockReset();
    ApiClient.patch.mockReset();
    ApiClient.delete.mockReset();

    await AdminWebhooks.load();

    const host = document.getElementById("int-webhooks");
    expect(host.childNodes).toHaveLength(0);
    expect(host.textContent).toBe("");
    expect(ApiClient.get).toHaveBeenCalledTimes(1);
    expect(ApiClient.get).toHaveBeenCalledWith("/api/webhooks");
    expect(ApiClient.post).not.toHaveBeenCalled();
    expect(ApiClient.patch).not.toHaveBeenCalled();
    expect(ApiClient.delete).not.toHaveBeenCalled();
  });

  it("re-renders validation error, re-enables buttons and focuses #wh-url when a rerender happens mid-save", async () => {
    const host = await mount([]);
    openAddForm(host);
    fillForm(host, {
      url: "http://127.0.0.1/hook",
      description: "Local",
      events: ["lead.created"],
    });

    let rejectPost;
    ApiClient.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectPost = reject;
    }));

    host.querySelector("#wh-save").click();
    expect(host.querySelector("#wh-save").disabled).toBe(true);
    expect(host.querySelector("#wh-cancel").disabled).toBe(true);

    // A concurrent rerender detaches the initial form nodes while saving is still in flight.
    AdminWebhooks.render();
    expect(host.querySelector("#wh-save").disabled).toBe(true);
    expect(host.querySelector("#wh-cancel").disabled).toBe(true);

    const err = new Error("Bad url");
    err.status = 400;
    err.code = "invalid_url";
    rejectPost(err);
    await flush();

    expect(host.querySelector("#wh-url-error").textContent).toBe(pl.wh_error_invalid_url);
    expect(host.querySelector("#wh-save").disabled).toBe(false);
    expect(host.querySelector("#wh-cancel").disabled).toBe(false);
    expect(document.activeElement).toBe(host.querySelector("#wh-url"));
  });

  it("refreshes an open delivery history table when switching an endpoint off and on", async () => {
    const host = await mount([endpoint({ id: 7, enabled: true })]);
    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({ id: 91, status: "pending", last_status: null, last_error: null }),
      ],
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await flush();
    expect(host.querySelector('tr[data-delivery-id="91"]').textContent).toContain(pl.wh_status_pending);

    ApiClient.patch.mockResolvedValueOnce({ endpoint: endpoint({ id: 7, enabled: false }) });
    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({ id: 91, status: "failed", last_status: null, last_error: "endpoint_disabled" }),
      ],
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="toggle"]').click();
    await flush();

    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks/7/deliveries?limit=50");
    const afterOff = host.querySelector('tr[data-delivery-id="91"]');
    expect(afterOff.textContent).toContain(pl.wh_status_failed);
    expect(afterOff.textContent).toContain(pl.wh_error_endpoint_disabled);
    expect(afterOff.querySelector('[data-action="resend"]')).toBeNull();

    ApiClient.patch.mockResolvedValueOnce({ endpoint: endpoint({ id: 7, enabled: true }) });
    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({ id: 91, status: "failed", last_status: null, last_error: "endpoint_disabled" }),
      ],
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="toggle"]').click();
    await flush();

    const afterOn = host.querySelector('tr[data-delivery-id="91"]');
    expect(afterOn.querySelector('[data-action="resend"]')).not.toBeNull();
  });

  it("ignores a stale openHistory rejection after a newer deliveries load succeeded", async () => {
    const host = await mount([endpoint({ id: 7, enabled: true })]);

    let rejectInitialHistory;
    ApiClient.get.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectInitialHistory = reject;
    }));
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    expect(host.querySelector(".wh-history").textContent).toContain(pl.wh_history_loading);

    // A test delivery finishes while initial history is still pending and loads fresh rows.
    ApiClient.post.mockResolvedValueOnce({
      delivered: true, status: 200, error: null, delivery_id: 99, event_id: "evt_99",
    });
    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({ id: 99, type: "webhook.test", status: "delivered", last_status: 200, last_error: null, is_test: true }),
      ],
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="test"]').click();
    await flush();
    expect(host.querySelector('tr[data-delivery-id="99"]')).not.toBeNull();

    // Now the stale initial history request rejects; the newer table must stay intact.
    rejectInitialHistory(new Error("stale failure"));
    await flush();

    expect(host.querySelector('tr[data-delivery-id="99"]')).not.toBeNull();
    expect(host.querySelector(".wh-history").textContent).not.toContain(pl.wh_history_load_failed);
    expect(host.querySelector(".wh-history").textContent).not.toContain(pl.wh_history_loading);
  });

  it("shows the client timeout message rather than receiver timeout copy when an API call times out without status", async () => {
    const host = await mount([]);
    openAddForm(host);
    fillForm(host, {
      url: "https://hooks.example.com/in",
      description: "Zapier",
      events: ["lead.created"],
    });

    const clientTimeout = new Error(pl.err_timeout);
    clientTimeout.code = "timeout";
    ApiClient.post.mockRejectedValueOnce(clientTimeout);

    host.querySelector("#wh-save").click();
    await flush();

    expect(host.querySelector("#wh-form-error").textContent).toBe(pl.err_timeout);
    expect(host.querySelector("#wh-form-error").textContent).not.toBe(pl.wh_error_timeout);
  });
});

describe("admin webhooks panel — delivery history auto-refresh", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("refreshes open delivery history every 3 seconds after resend and stops once no rows are pending", async () => {
    vi.useFakeTimers();
    const host = await mount([endpoint({ id: 7, enabled: true })]);

    ApiClient.get.mockResolvedValueOnce({
      deliveries: [
        delivery({
          id: 91,
          type: "lead.created",
          status: "failed",
          attempts: 8,
          last_status: 502,
          last_error: "http_status",
          is_test: false,
        }),
      ],
    });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);

    const pendingRow = delivery({
      id: 91,
      type: "lead.created",
      status: "pending",
      attempts: 0,
      last_status: null,
      last_error: null,
      delivered_at: null,
      is_test: false,
    });
    const deliveredRow = delivery({
      id: 91,
      type: "lead.created",
      status: "delivered",
      attempts: 1,
      last_status: 200,
      last_error: null,
      delivered_at: "2026-12-02T12:00:00Z",
      is_test: false,
    });

    ApiClient.post.mockResolvedValueOnce({ delivery: pendingRow });
    ApiClient.get.mockClear();
    ApiClient.get
      .mockResolvedValueOnce({ deliveries: [pendingRow] })
      .mockResolvedValueOnce({ deliveries: [deliveredRow] });

    host.querySelector('tr[data-delivery-id="91"] [data-action="resend"]').click();
    await vi.advanceTimersByTimeAsync(0);

    const immediatelyAfterResend = host.querySelector('tr[data-delivery-id="91"]');
    expect(immediatelyAfterResend.textContent).toContain(pl.wh_status_pending);
    expect(immediatelyAfterResend.querySelectorAll("td")[2].textContent).toBe("0");
    expect(immediatelyAfterResend.querySelector('[data-action="resend"]')).toBeNull();
    expect(ApiClient.get).toHaveBeenCalledTimes(0);

    // Poll 1: delivery is still pending.
    await vi.advanceTimersByTimeAsync(3000);
    expect(ApiClient.get).toHaveBeenCalledTimes(1);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks/7/deliveries?limit=50");
    const afterPoll1 = host.querySelector('tr[data-delivery-id="91"]');
    expect(afterPoll1.textContent).toContain(pl.wh_status_pending);
    expect(afterPoll1.querySelector('[data-action="resend"]')).toBeNull();

    // Poll 2: delivery succeeded; row updates and resend button returns.
    await vi.advanceTimersByTimeAsync(3000);
    expect(ApiClient.get).toHaveBeenCalledTimes(2);
    const afterPoll2 = host.querySelector('tr[data-delivery-id="91"]');
    expect(afterPoll2.textContent).toContain(pl.wh_status_delivered);
    expect(afterPoll2.querySelectorAll("td")[2].textContent).toBe("1");
    expect(afterPoll2.querySelectorAll("td")[3].textContent).toBe("200");
    expect(afterPoll2.querySelector('[data-action="resend"]')).not.toBeNull();

    // No pending rows remain, so polling stops completely.
    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(2);
  });

  it("stops polling when history closes, switches endpoint, deletes the endpoint, reloads or detaches", async () => {
    vi.useFakeTimers();
    const ep7 = endpoint({ id: 7, enabled: true, url: "https://hooks.example.com/one" });
    const ep8 = endpoint({ id: 8, enabled: true, url: "https://hooks.example.com/two" });
    const failed91 = delivery({ id: 91, status: "failed", attempts: 8, last_status: 502, last_error: "http_status" });
    const pending91 = delivery({
      id: 91,
      status: "pending",
      attempts: 0,
      last_status: null,
      last_error: null,
      delivered_at: null,
    });
    const delivered92 = delivery({
      id: 92,
      status: "delivered",
      attempts: 1,
      last_status: 200,
      last_error: null,
      delivered_at: "2026-12-02T12:00:00Z",
    });

    const host = await mount([ep7, ep8]);

    // 1. Closing history stops polling started by resend.
    ApiClient.get.mockResolvedValueOnce({ deliveries: [failed91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);

    ApiClient.post.mockResolvedValueOnce({ delivery: pending91 });
    host.querySelector('tr[data-delivery-id="91"] [data-action="resend"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    ApiClient.get.mockClear();
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    expect(host.querySelector(".wh-history")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(0);

    // 2. Switching directly from a pending history to another endpoint without pending rows stops polling.
    ApiClient.get.mockResolvedValueOnce({ deliveries: [pending91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    ApiClient.get.mockClear();
    ApiClient.get.mockResolvedValueOnce({ deliveries: [delivered92] });
    host.querySelector('[data-endpoint-id="8"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(ApiClient.get).toHaveBeenCalledTimes(1);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks/8/deliveries?limit=50");
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(1);

    // 3. Deleting the open endpoint stops polling.
    ApiClient.get.mockResolvedValueOnce({ deliveries: [pending91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    ApiClient.get.mockClear();
    host.querySelector('[data-endpoint-id="7"] [data-action="delete"]').click();
    ApiClient.delete.mockResolvedValueOnce({ deleted: true });
    host.querySelector('[data-endpoint-id="7"] [data-action="delete"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('[data-endpoint-id="7"]')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(0);

    // 4. Calling AdminWebhooks.load() stops polling.
    const reloadedHost = await mount([ep7]);
    ApiClient.get.mockResolvedValueOnce({ deliveries: [pending91] });
    reloadedHost.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    ApiClient.get.mockClear();
    ApiClient.get.mockResolvedValueOnce(listPayload([ep7]));
    await AdminWebhooks.load();
    expect(ApiClient.get).toHaveBeenCalledTimes(1);
    expect(ApiClient.get).toHaveBeenLastCalledWith("/api/webhooks");
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(1);

    // 5. Detaching #int-webhooks from the DOM stops polling before issuing any request.
    ApiClient.get.mockResolvedValueOnce({ deliveries: [pending91] });
    reloadedHost.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    ApiClient.get.mockClear();
    reloadedHost.remove();
    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("caps background polls at 10 and keeps the table visible across a transient poll failure", async () => {
    vi.useFakeTimers();
    const host = await mount([endpoint({ id: 7, enabled: true })]);
    const failed91 = delivery({ id: 91, status: "failed", attempts: 8, last_status: 502, last_error: "http_status" });
    const pending91 = delivery({
      id: 91,
      status: "pending",
      attempts: 0,
      last_status: null,
      last_error: null,
      delivered_at: null,
    });

    ApiClient.get.mockResolvedValueOnce({ deliveries: [failed91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);

    ApiClient.post.mockResolvedValueOnce({ delivery: pending91 });
    ApiClient.get.mockClear();
    let pollCalls = 0;
    ApiClient.get.mockImplementation(() => {
      pollCalls += 1;
      if (pollCalls === 2) {
        return Promise.reject(new Error("transient"));
      }
      return Promise.resolve({ deliveries: [pending91] });
    });

    host.querySelector('tr[data-delivery-id="91"] [data-action="resend"]').click();
    await vi.advanceTimersByTimeAsync(0);

    // Advance across 20 intervals (60s): polling must stop after exactly 10 requests.
    await vi.advanceTimersByTimeAsync(60000);
    expect(ApiClient.get).toHaveBeenCalledTimes(10);
    expect(host.querySelector('tr[data-delivery-id="91"]')).not.toBeNull();
    expect(host.querySelector(".wh-history").textContent).not.toContain(pl.wh_history_load_failed);

    // Further waiting issues zero additional requests.
    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(10);
  });

  it("re-arms cleanly without overwriting newer rows when a same-endpoint refresh supersedes an in-flight poll", async () => {
    vi.useFakeTimers();
    const host = await mount([endpoint({ id: 7, enabled: true })]);
    const pending91 = delivery({
      id: 91,
      status: "pending",
      attempts: 0,
      last_status: null,
      last_error: null,
      delivered_at: null,
    });
    const delivered91 = delivery({
      id: 91,
      status: "delivered",
      attempts: 1,
      last_status: 200,
      last_error: null,
      delivered_at: "2026-12-02T12:00:00Z",
    });
    const testRow99 = delivery({
      id: 99,
      type: "webhook.test",
      status: "delivered",
      attempts: 1,
      last_status: 200,
      last_error: null,
      delivered_at: "2026-12-02T11:59:00Z",
      is_test: true,
    });

    ApiClient.get.mockResolvedValueOnce({ deliveries: [pending91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="history"]').click();
    await vi.advanceTimersByTimeAsync(0);

    // Poll 1 starts at 3000ms and stays in flight.
    let resolveStalePoll;
    ApiClient.get.mockClear();
    ApiClient.get.mockImplementationOnce(() => new Promise((resolve) => {
      resolveStalePoll = resolve;
    }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(ApiClient.get).toHaveBeenCalledTimes(1);

    // Meanwhile, Send test finishes and refreshes history with test row 99 + pending row 91.
    ApiClient.post.mockResolvedValueOnce({
      delivered: true,
      status: 200,
      error: null,
      delivery_id: 99,
      event_id: "evt_99",
    });
    ApiClient.get.mockResolvedValueOnce({ deliveries: [testRow99, pending91] });
    host.querySelector('[data-endpoint-id="7"] [data-action="test"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('tr[data-delivery-id="99"]')).not.toBeNull();

    // Now the stale poll resolves with older data missing row 99; it must not overwrite row 99 and must re-arm polling.
    resolveStalePoll({ deliveries: [pending91] });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('tr[data-delivery-id="99"]')).not.toBeNull();

    // Next poll runs 3000ms later and updates row 91 to delivered.
    ApiClient.get.mockResolvedValueOnce({ deliveries: [testRow99, delivered91] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.querySelector('tr[data-delivery-id="99"]')).not.toBeNull();
    expect(host.querySelector('tr[data-delivery-id="91"]').textContent).toContain(pl.wh_status_delivered);

    await vi.advanceTimersByTimeAsync(30000);
    expect(ApiClient.get).toHaveBeenCalledTimes(3);
  });
});
