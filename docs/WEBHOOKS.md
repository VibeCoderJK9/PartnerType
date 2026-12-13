# Outgoing webhooks

Outgoing webhooks send signed HTTPS event notices from PartnerType to external systems such as Zapier, Make, n8n or your own server whenever key lead, affiliate, payout or partner changes happen. Webhooks stay off until an administrator adds a receiver address and switches it on.

## Switching it on

Administrators configure outgoing webhooks in **Settings › Integrations › Webhooks** (up to 10 addresses per installation).

1. Click **Add address**, enter a public `https://` receiver URL, an optional short description (up to 100 characters), and tick one or more events.
2. Save the address. PartnerType generates a signing secret prefixed with `ptwh_` and displays it once. Copy it into your receiver right away; afterwards the list shows only its 12-character fingerprint. Replacing a secret later takes effect immediately for all following deliveries.
3. New addresses start switched off. Use **Send test** while the address is off to check connectivity and signature verification synchronously (up to 10 seconds per check, up to 5 tests per minute per address). Test deliveries send event type `webhook.test` with `{"endpoint_id": <id>}` and stay separate from automatic switch-off counters.
4. Click **Switch on** to start receiving live events.

Switching an address off marks its queued pending deliveries as `failed` with error code `endpoint_disabled`. After switching the address on again, you can queue any of those deliveries again from **Delivery history**.

Webhook signing secrets are stored encrypted with a key derived from the instance session secret; changing the session secret makes stored signing secrets unreadable (deliveries then fail with `secret_unreadable`), so an administrator replaces each secret afterwards using **Replace secret**.

## Events

Every event carries identifiers, stages, amounts and currency only. Lead and payout events use the installation currency from Settings; affiliate conversion events use the order's currency.

| Event | When it fires | `data` keys |
|---|---|---|
| `lead.created` | A partner submits a lead, a producer assigns a lead, or an approved affiliate order creates a lead | `lead_id`, `partner_id`, `stage`, `registration_status`, `source`, `value`, `currency`, `product_id` |
| `lead.stage_changed` | A lead moves to a different stage (including placement into its first stage) | `lead_id`, `partner_id`, `from_stage`, `to_stage`, `kind`, `source` |
| `lead.won` | A lead enters a stage of kind `win` | `lead_id`, `partner_id`, `stage`, `value`, `commission`, `currency`, `source` |
| `lead.lost` | A lead enters a stage of kind `lose` | `lead_id`, `partner_id`, `stage`, `value`, `currency`, `source` |
| `affiliate.conversion_created` | A new shop order is recorded from the generic affiliate webhook or Stripe Checkout | `conversion_id`, `status`, `partner_id`, `amount`, `currency`, `is_renewal`, `source`, `attribution`, `order_id` |
| `affiliate.conversion_approved` | An affiliate order is approved manually (`automatic: false`) or by auto-approval (`automatic: true`) | `conversion_id`, `partner_id`, `lead_id`, `amount`, `currency`, `commission`, `is_renewal`, `order_id`, `automatic` |
| `affiliate.conversion_reversed` | An administrator reverses an approved affiliate order | `conversion_id`, `partner_id`, `lead_id`, `amount`, `currency`, `commission`, `order_id` |
| `affiliate.conversion_rejected` | An administrator rejects a pending or unattributed affiliate order (one event per order rejected) | `conversion_id`, `status`, `previous_status`, `partner_id`, `amount`, `currency`, `order_id` |
| `affiliate.conversion_refunded` | The refunded total of an affiliate order grows: a partial or full refund, a refund after approval, or a refund kept before its order and applied when the order arrives | `conversion_id`, `status`, `partner_id`, `lead_id`, `amount`, `refunded_amount`, `currency`, `is_renewal`, `order_id` |
| `affiliate.conversion_flagged` | An affiliate order lands in **To review**: it arrives from a shop with a review reason, or an administrator assigns it to a partner and a review reason applies | `conversion_id`, `status`, `partner_id`, `amount`, `currency`, `is_renewal`, `source`, `attribution`, `order_id` |
| `payout.paid` | An administrator records a commission payout | `payout_id`, `partner_id`, `period_type`, `period_key`, `amount`, `currency`, `lead_count` |
| `partner.activated` | An account becomes an active partner | `partner_id` |

Event details:

- **Affiliate-generated leads (`source: "affiliate"`):** Approving a shop order creates a won lead and emits `lead.created`, `lead.stage_changed` (with `from_stage: null`), `lead.won`, and `affiliate.conversion_approved`. Reversing an approved order emits `lead.stage_changed`, `lead.lost`, and `affiliate.conversion_reversed`. All lead events from affiliate orders carry `source: "affiliate"`, so one filter separates them from partner-submitted and producer-assigned leads (both carry `"partner"`).
- **Shop order identifiers (`order_id`):** Conversion payloads carry the shop's `order_id`. When an order identifier contains `@`, PartnerType sends `"order_id": null` so e-mail-like strings stay inside the installation.
- **Initial stages and repeated wins:** Placing a lead directly into a stage (accepting a submitted lead, assigning a lead as a producer, or approving an affiliate order) emits `lead.stage_changed` with `"from_stage": null`. Every entry into a `win` stage emits `lead.won` again, including when a reopened lead is won a second time.
- **Partner activation (`partner.activated`):** Fires when an administrator or manager approves a pending partner or restores a suspended partner in Users, when a pending partner accepts an invitation, or when an administrator creates an active partner account directly.
- **Rejected orders (`affiliate.conversion_rejected`):** `status` is `rejected` and `previous_status` is `pending` or `unattributed`. An administrator rejecting several orders at once sends one event for each order that changed.
- **Refunds (`affiliate.conversion_refunded`):** `refunded_amount` is the total refunded so far, and it already includes the latest refund. `status` is the order status after the refund (`pending`, `unattributed`, `refunded` or `refund_after_approval`). `partner_id` is `null` for an order without a partner. A refund that adds nothing to the total sends no event.
- **Orders to review (`affiliate.conversion_flagged`):** The payload has the same fields as `affiliate.conversion_created`. Administrators and managers read the reasons in **Affiliate › Sales from referrals**. An order that arrives with a refund kept for it also sends `affiliate.conversion_refunded`; subscribe to both events to see the refunded total.

## Order lifecycle

Each event is stored in the same database transaction as the change it reports, so a saved change queues its events once, in the order shown.

| What happens to the order | Status afterwards | Events, in this order |
|---|---|---|
| An order arrives with a partner | `pending` | `affiliate.conversion_created` |
| An order arrives with a partner and a review reason | `pending` | `affiliate.conversion_created`, `affiliate.conversion_flagged` |
| An order arrives without a partner | `unattributed` | `affiliate.conversion_created` |
| An order arrives after a refund kept for it that covers the whole order | `refunded` | `affiliate.conversion_created`, `affiliate.conversion_refunded` |
| An order arrives after a partial refund kept for it | `pending` or `unattributed` | `affiliate.conversion_created`, `affiliate.conversion_refunded`, then `affiliate.conversion_flagged` when the order waits for review |
| An administrator assigns an unattributed order to a partner, and a review reason applies | `pending` | `affiliate.conversion_flagged` |
| An administrator assigns an unattributed order to a partner, and no review reason applies | `pending` | none |
| The order is approved, manually or automatically | `approved` | `lead.created`, `lead.stage_changed`, `lead.won`, `affiliate.conversion_approved` |
| An administrator rejects a pending or unattributed order | `rejected` | `affiliate.conversion_rejected` |
| A partial refund arrives before approval | unchanged | `affiliate.conversion_refunded` |
| A full refund arrives before approval | `refunded` | `affiliate.conversion_refunded` |
| A refund arrives after approval | `refund_after_approval` | `affiliate.conversion_refunded` |
| A further refund raises the total of an order with a refund after approval | `refund_after_approval` | `affiliate.conversion_refunded` |
| An administrator reverses a fully refunded approved order | `reversed` | `lead.stage_changed`, `lead.lost`, `affiliate.conversion_reversed` |
| The same refunded total arrives again, or a refund of `0.00` | unchanged | none |
| A refund arrives for a `rejected`, `refunded` or `reversed` order | unchanged | none |
| A refund arrives before its order | none yet | none until the order arrives (see the arrival rows above) |

### Ordering and duplicates

- PartnerType queues the events of one change in the order shown above and delivers them concurrently, so any two events of one change can arrive in a different order, on the first attempt as well as after a retry.
- For each `conversion_id`, keep the highest `refunded_amount` you have seen and ignore an `affiliate.conversion_refunded` event that carries a lower one. `refunded_amount` is the total refunded so far, so you can read it as it is. Take `status` from the event with the highest `refunded_amount`, and keep the later step of the table when an earlier step arrives after it (for example `affiliate.conversion_created` after `affiliate.conversion_approved`).
- The envelope `created` field has one-second resolution and every event takes its own timestamp, so the events of one change usually, but not always, carry the same value. Rank them by the sequence in the table above.
- De-duplicate by `PartnerType-Event-Id`, as for every event.

## What a delivery looks like

PartnerType sends an HTTP `POST` request with `Content-Type: application/json` and a compact JSON body whose keys are sorted alphabetically. Monetary amounts (`value`, `commission`, `amount`) are formatted as two-place decimal strings (for example `"199.00"`), or `null` when unset.

### Envelope fields

| Field | Meaning |
|---|---|
| `id` | Unique event identifier (`evt_` followed by 32 lowercase hex characters) |
| `type` | Event type from the table above (or `webhook.test` for test deliveries) |
| `api_version` | Schema version integer (currently `1`) |
| `created` | UTC timestamp formatted as `YYYY-MM-DDTHH:MM:SSZ` |
| `data` | Event-specific object containing the keys listed under Events |

### Headers

| Header | Value |
|---|---|
| `PartnerType-Signature` | `t=<unix seconds>,v1=<hex>` signature for this attempt |
| `PartnerType-Event-Id` | Event identifier (`evt_...`), matching `id` in the JSON body |
| `PartnerType-Event-Type` | Event type, matching `type` in the JSON body |
| `PartnerType-Delivery-Attempt` | 1-based attempt number (`1`, `2`, ..., `8`) |
| `User-Agent` | `PartnerType-Webhooks/1` |

### Example request

```http
POST /hooks/partnertype HTTP/1.1
Host: hooks.example.com
Content-Type: application/json
Connection: close
User-Agent: PartnerType-Webhooks/1
PartnerType-Event-Id: evt_0123456789abcdef0123456789abcdef
PartnerType-Event-Type: lead.won
PartnerType-Delivery-Attempt: 1
PartnerType-Signature: t=1700000000,v1=<64-char-hex>

{"api_version":1,"created":"2023-11-14T22:13:20Z","data":{"commission":"500.00","currency":"PLN","lead_id":42,"partner_id":7,"source":"partner","stage":"won","value":"5000.00"},"id":"evt_0123456789abcdef0123456789abcdef","type":"lead.won"}
```

## Verifying the signature

Every webhook request carries a `PartnerType-Signature` header in the same format used by the incoming shop webhook (see [docs/AFFILIATE.md#signing-examples](AFFILIATE.md#signing-examples)):

```http
PartnerType-Signature: t=<unix seconds>,v1=<hex>
```

To verify a delivery:

1. Read the raw request body bytes before any JSON parsing so the bytes stay exact.
2. Parse the comma-separated `key=value` pairs in `PartnerType-Signature`, collecting `t` (Unix timestamp in seconds) and every `v1` signature value.
3. Accept timestamps within 300 seconds of your own clock to guard against replay.
4. Compute `HMAC-SHA256` with the endpoint secret over `<t>.` followed by the raw request body bytes, and compare the lowercase hex digest against each `v1` value in constant time.

### Worked example

- Secret: `ptwh_example_secret`
- Timestamp: `1700000000`
- Raw body:

```json
{"api_version":1,"created":"2023-11-14T22:13:20Z","data":{"partner_id":7},"id":"evt_00000000000000000000000000000001","type":"partner.activated"}
```

- Resulting header:

```http
PartnerType-Signature: t=1700000000,v1=c3260e51227ea4f78d6a56b20c5d8c037177d9c154c813978f5944b0cd8e2e67
```

### Python

```python
import hashlib
import hmac
import time


def verify(header, body, secret, now=None):
    if not header or not secret:
        return False
    timestamp = None
    signatures = []
    for part in header.split(","):
        name, sep, value = part.strip().partition("=")
        if not sep:
            continue
        if name == "t" and value.isascii() and value.isdigit() and len(value) <= 12:
            timestamp = int(value)
        elif name == "v1" and len(value) == 64:
            signatures.append(value)
    if timestamp is None or not signatures:
        return False
    current = int(time.time()) if now is None else int(now)
    if abs(current - timestamp) > 300:
        return False
    raw = body.encode("utf-8") if isinstance(body, str) else bytes(body)
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp}.".encode("ascii") + raw,
        hashlib.sha256,
    ).hexdigest()
    return any(hmac.compare_digest(expected, sig) for sig in signatures)
```

### Node.js

```js
const { createHmac, timingSafeEqual } = require("node:crypto");

function verify(header, body, secret, now = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  let timestamp = null;
  const signatures = [];
  for (const part of String(header).split(",")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name === "t" && /^\d{1,12}$/.test(value)) {
      timestamp = Number(value);
    } else if (name === "v1" && /^[0-9a-f]{64}$/.test(value)) {
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(Math.floor(now) - timestamp) > 300) return false;

  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const expected = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, "ascii"), raw]))
    .digest();

  return signatures.some((sig) => {
    const candidate = Buffer.from(sig, "hex");
    return (
      candidate.length === expected.length &&
      timingSafeEqual(expected, candidate)
    );
  });
}
```

## Delivery and retries

- **Success and failure:** Any `2xx` HTTP status marks a delivery as `delivered`. A `3xx` answer counts as a failed delivery (`redirect`), and any `4xx` or `5xx` answer counts as a failed delivery (`http_status`).
- **At-least-once delivery:** PartnerType guarantees at-least-once delivery and sends events in best-effort order. Record processed `id` (`PartnerType-Event-Id`) values in your receiver to de-duplicate retries or manual resends.
- **Retry schedule:** Each delivery gets up to 8 attempts in total: immediately, then `+1 min`, `+5 min`, `+30 min`, `+2 h`, `+6 h`, `+12 h`, and `+24 h` after the previous attempt (about 44.6 hours overall). After the 8th failure, the delivery is marked `failed`.
- **Fresh signatures:** Every retry computes a new `PartnerType-Signature` with the current Unix timestamp over the original stored body bytes.
- **Per-address queue cap:** Each address holds up to 1,000 pending deliveries. Any further event queued for a full address is stored as `failed` with error code `queue_full`.
- **Resending from history:** While an address is switched on, an administrator can click **Send again** on any non-test `failed` or `delivered` row in Delivery history. Resending keeps the same event `id` and body, resets the attempt count, and queues a fresh delivery immediately.

## Automatic switch-off

PartnerType switches a failing address off automatically when both conditions hold:

1. The address has 10 or more consecutive failed delivery attempts (test deliveries stay separate from this count).
2. That continuous failure streak started at least 24 hours earlier.

When automatic switch-off triggers:

- All remaining pending deliveries for that address are marked `failed` with error code `endpoint_disabled`.
- Every administrator receives an in-app warning notification naming the receiver host.
- The audit log records a `webhook.disabled` entry.

After you fix the receiver, use **Send test** to confirm it responds with `2xx`, click **Switch on** (which clears the failure streak and disabled notice), and use **Send again** on any failed deliveries you want replayed.

## Addresses PartnerType sends to

PartnerType sends to public `https://` addresses only.

- **URL format:** Scheme `https`, a host name with at least two labels (for example `hooks.example.com`), optional port `1`–`65535` (default `443`), maximum length 500 characters. Internationalized domain names use punycode (`xn--...`). Literal IP addresses, credentials (`user:pass@`), fragments (`#...`), and local suffixes (`.localhost`, `.local`, `.internal`, `.localdomain`, `.home`, `.lan`) are refused.
- **Address check on every attempt:** Each delivery resolves the host name once and checks every returned IP address before opening a socket. PartnerType sends only to globally routable public IPv4 and IPv6 addresses; private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, `fe80::/10`), carrier-grade NAT (`100.64.0.0/10`), cloud metadata, multicast, reserved, and mapped ranges are refused at every attempt. If any returned IP is outside the public range, the attempt stops with `blocked_address`.
- **Pinned TLS connection:** PartnerType opens the TCP socket directly to the vetted IP address while verifying TLS 1.2+ certificates and hostname matching against the configured host name.
- **Timeouts and answer cap:** 5 seconds to connect, 10 seconds total deadline per attempt, and at most the first 4 KiB (`4096` bytes) of the receiver's response are read and discarded.
- **Testing in the local demo:** Because private and loopback addresses are always refused, point a demo installation at a public HTTPS request-bin service such as webhook.site.

## Details through /api/v1

Events carry identifiers, stages, amounts and currency so client and partner personal details stay inside your database. When your automation needs full details for a lead or partner, enable the read-only REST API (`/api/v1`) and fetch them with an API key (see [docs/MCP.md](MCP.md)):

- `GET /api/v1/leads/{id}` — fetch one lead and its recent comments (or `GET /api/v1/leads` to list leads).
- `GET /api/v1/partners` — list partners in the programme.
- `GET /api/v1/products`, `GET /api/v1/reminders`, `GET /api/v1/stats` — read products, reminders, and statistics.

Affiliate conversion events (`affiliate.conversion_created`, `affiliate.conversion_approved`, `affiliate.conversion_reversed`, `affiliate.conversion_rejected`, `affiliate.conversion_refunded`, `affiliate.conversion_flagged`) and `payout.paid` carry their amounts directly in the webhook payload because `/api/v1` exposes leads, partners, products, reminders and statistics only.

## History and retention

PartnerType keeps webhook events and their delivery history for 30 days. Older records are deleted automatically every hour by the delivery worker and during the daily `maintenance` command.

Delivery history stores the event identifier and type, delivery status, attempt count, HTTP status code, timestamps, and a short error code (`invalid_url`, `dns`, `blocked_address`, `connect`, `tls`, `timeout`, `redirect`, `http_status`, `bad_response`, `secret_unreadable`, `queue_full`, or `endpoint_disabled`). Receiver response bodies are discarded after reading at most 4 KiB.
