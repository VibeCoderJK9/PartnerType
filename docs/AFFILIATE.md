# Affiliate programme

Partners share a personal link to your shop (their main link or named links to specific pages), or
a discount code you assigned to them. When a visitor who came through that link, or paid with that
code, completes a purchase, the shop tells PartnerType with a signed webhook, and the partner's
commission appears automatically: it uses the same commission rules as any won lead, and it waits
for your approval.

```text
partner's link (main or named) ──► /r/<code> ──► your shop (/page?…&pt_ref=…&pt_click=…)
                                                   │  snippet stores the referral after consent
                                                   ▼
                                          visitor pays ──► signed webhook ──► PENDING order
                                                                                │ you approve (or auto-approve)
                                                                                ▼
                                                            won lead of the partner ──► Payouts
```

The programme is **off by default**. Nothing is reachable until an administrator switches it on.

## Set it up

1. **Affiliate › Settings** in the left menu (administrator only).
2. Enter the **shop address**: the only address a referral link can lead to. It must start with
   `https://` (plain `http://` only for a shop on `localhost`).
3. Choose how long the shop **remembers a referral** (30 days by default; the last click wins) and
   how many months renewals earn commission (**0** by default = first payment only, **12**
   suggested, maximum **60** calendar months).
4. Under **Connecting your shop**, **create the signing secret.** It is shown once; copy it into your shop's configuration. You
   can create a new one at any time; the old one stops working at once.
5. Copy the **code for the shop's pages** into every page of the shop (see below).
6. Configure the shop to send the **webhook** (generic, or Stripe) to the address shown on the
   screen.
7. Press **Send a test event**. It signs a `ping` with your secret and runs it through the real
   webhook; nothing is stored. It works before the programme is on, so you can check the secret
   first (the shop's own requests are still refused with `404` until then).
8. Switch the programme **on**. Partners now see their referral link under **Affiliate** in their
   left menu.

Currency: one per instance, the `currency` setting of the programme (PLN by default). An order in
another currency is refused with `422` by the generic webhook. The Stripe endpoint receives every
sale in the account, so it answers such a session with `200` and stores nothing: `ignored` when it
carries neither a referral nor a discount code, `unsupported_currency` (and a line in the server
log) when it carries a referral, a promotion code or `metadata.pt_coupon`.

## The code for the shop's pages

The snippet (`js/pt-ref.js`, copied from the settings screen with your cookie lifetime filled in)
never contacts PartnerType. It reads `pt_ref` and `pt_click` from the address the visitor arrived
at and keeps them in one first-party cookie, `pt_ref`.

**Consent comes first.** The snippet stores nothing until your shop calls
`PartnerTypeRef.consent()`. Call it on every page load once the visitor has agreed to marketing
cookies (most consent banners offer a callback for this). Call `PartnerTypeRef.clear()` when the
visitor withdraws consent. Mention the cookie in your cookie policy: name `pt_ref`, purpose
"attributing a purchase to the partner who referred you", lifetime as configured.

At checkout, read the referral and send it with the order:

```js
const ref = window.PartnerTypeRef ? window.PartnerTypeRef.get() : null;
// generic webhook: put it into the "ref" field
// Stripe Checkout: client_reference_id: ref  (or metadata: { pt_ref: ref })
```

## Generic webhook

```http
POST /api/affiliate/webhook
Content-Type: application/json
PartnerType-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + raw body)>
```

```json
{
  "event": "order.paid",
  "order_id": "A-1001",
  "amount": "199.00",
  "currency": "PLN",
  "ref": "abcde12345",
  "occurred_at": "2026-11-02T10:15:00Z"
}
```

| Field | Rules |
|---|---|
| `event` | `order.paid`, `order.refunded` or `ping` |
| `order_id` | required, up to 128 printable ASCII characters, unique per order |
| `amount` | the **net** amount as a decimal string; required for `order.paid`. For `order.refunded`: the total refunded so far (leave it out for a full refund) |
| `currency` | optional; must be the instance currency |
| `ref` | optional; the value of `PartnerTypeRef.get()` (a partner code or a click id) |
| `coupon` | optional; the discount code exactly as the buyer entered it (letters, digits, `-`, `_`, up to 64 characters; letter case and surrounding spaces do not matter). A code you assigned to an active partner gives that partner the order, also when the visitor never clicked a link and also when `ref` belongs to another partner. Text that matches no live code is kept for you to see, and `ref` decides the order as before. Send one code as a JSON string. Text with other characters, and a value that is not a string (a number, list, object, `true`/`false` or `null`), is ignored: the order is recorded as if no `coupon` was sent, `ref` decides it, nothing of the value is stored and the answer is `200`. The same holds for `order.refunded` |
| `subscription_id` | optional, up to 128 printable ASCII characters; links recurring `order.paid` events to the partner from the first payment so renewals need no `ref`. An initial `"0.00"` order with `subscription_id` and a `ref` or `coupon` that gives it a partner remembers a free-trial subscription without creating a zero order. An unknown `subscription_id` with a positive amount that neither `ref` nor `coupon` gives to a partner is recorded as `unattributed` while remembering `subscription_id`, so assigning it to a partner also records the subscription for future renewals |
| `occurred_at` | optional ISO 8601 time of the order; defaults to now |
| `buyer_email_sha256` | optional; a value is accepted on `order.paid` only: the lower-case hex SHA-256 of the buyer's e-mail after trimming surrounding spaces and lower-casing it (UTF-8). Upper-case hex is accepted. PartnerType compares it once with the partner's login e-mail for the self-referral check (see Orders to review) and keeps it nowhere. A value that is not 64 hexadecimal characters on `order.paid`, or any value on `order.refunded` or `ping`, answers `400`. `null` or an empty string counts as not sent on every event, `order.refunded` and `ping` included |

Any other field is refused. The buyer's e-mail reaches PartnerType only as `buyer_email_sha256`;
buyer names and addresses stay in the shop.

| Response | Meaning |
|---|---|
| `200 {"status": "pending", "conversion_id": 12}` | stored; waits for approval |
| `200 {"status": "unattributed", …}` | stored without a partner (unknown, missing or inactive code, link or discount code); the administrator may assign it |
| `200 {"status": "subscription_recorded"}` | an attributed `"0.00"` free-trial start remembered the subscription without creating a zero order |
| `200 {"status": "ignored"}` | acknowledged without creating an order (for example a retry of a `"0.00"` free-trial start, an unattributed `"0.00"` trial, a `"0.00"` renewal, or a renewal when recurring commissions are off, past the configured month window plus its 3-day grace period, after the first subscription payment was fully refunded, rejected or reversed, or for an inactive partner) |
| `200 {"status": "ok"}` | `ping` accepted |
| `200 {"status": "refunded", …}` | an `order.paid` stored, but a full refund for it had already arrived, so it earns nothing; or an `order.refunded` that ended an order not approved yet |
| `200 {"status": "refund_after_approval", …}` | an `order.refunded` for an approved order; the administrator decides |
| `200 {"status": "refund_before_order", "conversion_id": null}` | an `order.refunded` for an order not reported yet; it is kept and applied when the order arrives |
| `400` | invalid body |
| `401` | missing, wrong or old signature (more than 5 minutes off) |
| `404` | the programme is switched off |
| `409` | the same `order_id` was reported with another amount or currency |
| `413` | body larger than 64 KB |
| `422` | another currency |
| `429` | too many requests; retry after `Retry-After` seconds |

Sending the same order again is safe: it answers with the conversion it already created. A repeated
`order.paid`, a partial refund and a refund that changes nothing answer with the order's current
status, which can be any of `pending`, `unattributed`, `approved`, `rejected`, `refunded`,
`refund_after_approval` or `reversed`. Treat every `200` as delivered.

### Signing examples

curl (with `openssl`):

```sh
SECRET='ptw_…'
BODY='{"event":"order.paid","order_id":"A-1001","amount":"199.00","currency":"PLN","ref":"abcde12345"}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -sS https://partners.example.com/api/affiliate/webhook \
  -H 'Content-Type: application/json' \
  -H "PartnerType-Signature: t=$T,v1=$SIG" \
  --data "$BODY"
```

Python:

```python
import hashlib, hmac, json, time, urllib.request

def send(secret, payload, url="https://partners.example.com/api/affiliate/webhook"):
    body = json.dumps(payload).encode()
    t = str(int(time.time()))
    sig = hmac.new(secret.encode(), t.encode() + b"." + body, hashlib.sha256).hexdigest()
    request = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json",
        "PartnerType-Signature": f"t={t},v1={sig}",
    })
    return urllib.request.urlopen(request).read()
```

JavaScript (Node.js 18+):

```js
import { createHmac } from "node:crypto";

export async function send(secret, payload, url = "https://partners.example.com/api/affiliate/webhook") {
  const body = JSON.stringify(payload);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "PartnerType-Signature": `t=${t},v1=${sig}` },
    body,
  });
  return response.json();
}
```

Sign the exact bytes you send; re-serialising the JSON after signing breaks the signature.

WooCommerce, Shopify and other shops: send this webhook from a small piece of your own code (an
order-paid hook) or from an automation service such as Zapier. No plugin is shipped.

## Stripe

1. In the Stripe Dashboard add an endpoint `https://<your instance>/api/affiliate/stripe` with the
   events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`
   and `charge.refunded`.
2. Copy its **signing secret** (`whsec_…`) into **Affiliate › Settings ›
   Stripe**, field **Stripe signing secret**.
3. Create Checkout Sessions with `client_reference_id` set to `PartnerTypeRef.get()` (or
   `metadata[pt_ref]`).
4. For discount codes, create the promotion code in Stripe. Then, in **Affiliate › Links and
   codes**, assign its code to the partner and paste its id (`promo_…`, from the Stripe
   Dashboard). PartnerType reads `discounts[].promotion_code` from the Checkout session, which
   Stripe includes for webhook endpoints on API version `2025-01-27.acacia` or newer. For an older
   endpoint, or a coupon applied without a promotion code, set `metadata[pt_coupon]` on the
   Checkout Session to the code text.

PartnerType verifies the `Stripe-Signature` header with that secret (five-minute tolerance), reads
only the session or invoice id, the subscription id, the amount without tax (`amount_total` minus
`total_details.amount_tax` on Checkout sessions, or `total_excluding_tax` / `total_taxes` /
`total_tax_amounts` / `tax` on invoices), the currency, payment references, the referral, the
promotion code ids of the session (`discounts[].promotion_code`) and `metadata.pt_coupon`, and
ignores every other event. For the self-referral check (see Orders to review) it also reads
`customer_details.email` and `customer_email` of a Checkout session and `customer_email` of an
invoice, hashes them in memory for one comparison and keeps them nowhere. The `created` time of
the event is the payment time of a Checkout order. PartnerType never calls the Stripe API; the mapping from a promotion
code id to a partner is the one you pasted. A session that is not paid yet (delayed payment methods) is recorded
when `async_payment_succeeded` arrives. A refund is matched through the payment intent, charge or
invoice reference when present; a partial refund is converted to the net amount in proportion.
Stripe sends every refund in the account, so one that matches no order is answered
`200 {"status": "ignored"}`; if it is in the instance currency it is kept for a year in case its
session or invoice arrives later (see Refunds).

**Subscriptions and renewals.** Set **Commission on renewals for (months)** in **Affiliate ›
Settings** (`0` = first payment only by default, `12` suggested, maximum `60` calendar months from
the subscription start). When an attributed subscription starts in Stripe Checkout, PartnerType
remembers the subscription and handles subsequent paid renewals from `invoice.paid`:

- **First payment deduplication and billing reasons:** Stripe reports the first charge through both
  `checkout.session.completed` and `invoice.paid` (`billing_reason = subscription_create`).
  PartnerType ignores `invoice.paid` unless `billing_reason = subscription_cycle`, and also checks
  existing invoice references, so the first payment counts once regardless of delivery order.
  Mid-cycle plan changes (`billing_reason = subscription_update`) are ignored and do not earn
  renewal commission; only regular cycle renewals (`billing_reason = subscription_cycle`) count.
- **Renewal window and grace period:** the configured renewal month window includes a 3-day grace
  period past the exact calendar-month anniversary so renewals finalized hours late still qualify.
  For Stripe `invoice.paid`, window eligibility is checked against the invoice's `created`
  timestamp (falling back to the payment time if absent), so automatic payment retries that delay
  `paid_at` do not push an on-time renewal outside the window while the order date still records
  when payment completed.
- **Free trials:** a subscription Checkout session with `payment_status = no_payment_required` (or
  a zero net amount) remembers the subscription without creating a zero-amount order. The first
  paid `subscription_cycle` invoice becomes the initial order, and subsequent paid invoices within
  the configured month window are marked as renewals.
- **Unattributed first payments:** if a subscription Checkout session (or generic webhook first
  order) arrives without a valid referral, PartnerType stores it as `unattributed` and keeps its
  subscription id. Assigning that order to a partner also records the subscription so future
  renewals go to that partner. When several unattributed orders of the same subscription are
  assigned to the same partner in any order, PartnerType treats the earliest order by order time as
  the first payment and adjusts the subscription start time without changing any already-approved
  commission.
- **Cancelled first payment:** if the subscription's first paid order is refunded in full,
  rejected, reversed, or fully refunded after approval, new renewals are ignored and pending
  renewals cannot be approved (manually or automatically). Partial refunds on the first payment do
  not stop renewals, and free trials continue to credit their first paid invoice as the initial
  payment (stopping later renewals if that first paid invoice is later cancelled or fully
  refunded).
- **Stripe API `2025-03-31.basil` and manual approval:** PartnerType parses both pre-`2025-03-31.basil`
  (`invoice.subscription`, `total_tax_amounts` / `tax`, `payment_intent`, `charge`) and
  `2025-03-31.basil+` (`parent.subscription_details.subscription`, `total_excluding_tax` /
  `total_taxes`, optional `payments.data`) invoice payloads, and matches `charge.refunded` events
  when a matching `payment_intent`, `charge` or `invoice` reference is present. However, default
  `2025-03-31.basil` `invoice.paid` webhooks do not expand `invoice.payments`, and Stripe removed
  `charge.invoice` on refunded charges, so subscription and renewal refunds cannot be detected
  reliably on newer API versions. For that reason all Stripe subscription orders and Stripe
  renewals stay out of automatic approval: approve them by hand once you know they were not
  refunded.
- **Subscriptions started with a discount code:** the subscription keeps that partner for its
  renewals. `invoice.paid` needs no code; the renewals follow the subscription.
- **Turning renewals off or deactivating a partner:** changing **Commission on renewals for
  (months)** back to `0` or deactivating the partner stops new renewals from being stored and
  blocks approval of pending renewals (both by hand and automatically).

## Discount codes

A discount code lets a partner earn from sales that never touched their link: a code in a newsletter,
a video or a podcast. You create the discount itself in your shop or in Stripe. PartnerType only
knows which partner a code belongs to.

**Assigning.** In the **Discount codes** panel on **Affiliate**, choose the partner, type the code
(3 to 40 letters, digits, dashes or underscores, starting with a letter or a digit; upper and lower
case are the same code) and, for Stripe, the promotion code id. Only the administrator assigns and
revokes; managers see the list. Codes can be prepared while the programme is still off.

**Rules for each order:**

- A live code of an active partner decides the order and wins over a link. That partner gets the
  order, also when the visitor never clicked their link.
- When the code and the link belong to the same partner, the click stays recorded. When the link
  belongs to another partner, the order goes to the code's partner and the sales list names the
  partner whose link it was, so you can see what happened.
- A revoked code, an unknown code and the code of an inactive partner count as no code. A live link
  then decides the order; when there is no live link the order waits as unattributed. The text the
  buyer presented stays visible on the order.
- The code is checked when the order arrives; an order already stored keeps its partner when the
  code is revoked later.
- A code text stays reserved after it is revoked, and so does its Stripe promotion code id. Issue
  a new code (and, for Stripe, a new promotion code) instead of assigning the old one again.
- Renewals of a subscription started with a code stay with that partner after the code is revoked
  and stop when the partner is deactivated.
- The paid orders of a subscription that starts with a free trial show the partner, the **Code** or
  **Link** badge and the code that matched. When the code at the trial start overrode another partner's link,
  the paid orders show neither that link's partner nor the text the shop sent.
- An order that a discount makes free (`"0.00"` and no `subscription_id` on the generic webhook) is
  stored as a 0.00 order and waits for approval like any other.

**What the partner sees.** The live codes of the partner with a copy button on the **Affiliate** page, and a
**Link** or **Code** badge on each of the partner's recent orders. In **Sales from referrals** you see the
same badge, the code that matched and the partner whose link the code overrode. When no code
matched, you see the text the shop sent instead (on Stripe: `metadata.pt_coupon`, or else the first
promotion code id of the session).

**Administration API** (session cookie, like the rest of the admin screens):

| Request | Who | Notes |
|---|---|---|
| `GET /api/affiliate/coupons` | staff | filters `status` (`live` or `revoked`), `partner_id`, `page` (50 per page); live codes first |
| `POST /api/affiliate/coupons` | administrator | `partner_id`, `code`, optional `stripe_promotion_code_id`; `201` with the code; `409 code_taken` when the text is in use (any letter case, any partner, also revoked); `409 promotion_taken` when the promotion code id belongs to any code, also a revoked one (create a new promotion code in Stripe) |
| `POST /api/affiliate/coupons/<id>/revoke` | administrator | `200`; `409 already_revoked`; a revoked code stays revoked and stays in the list |

## Named links

A named link lets a partner track each campaign or channel separately (for example a newsletter, a
video or a landing page). Each named link has a short **name** (1 to 60 printable characters) and an
optional **page in the shop** (path and optional query string, up to 300 characters). Every
partner's original link is shown as their **Main link**: it keeps its short `/r/<code>` address and
all past clicks and orders alongside any named links. Within one partner's active links, names are
unique regardless of letter case; switching a link off frees its name for a future link.

**Who creates links.** A partner creates and switches off their own named links under **Affiliate ›
My links** while the programme is on. An administrator creates named links for any active partner
and switches named links off in **Affiliate › Links and codes** (also while the programme is off, so
links can be prepared in advance). Managers read the full list of partners' links and results and
download QR codes.

**Limit per partner.** Set **Links per partner** (`max_links`) in **Affiliate › Settings** (default
**10**, range **1** to **100**). The limit counts every active link of the partner: the Main link,
links created by the partner, and links created by the administrator. Lowering the limit keeps all
existing links active and stops new links from being created until the partner's active count is
below the limit; the Main link is always available. Switching a named link off frees its slot right
away. PartnerType keeps up to 500 link rows in total per partner across active and switched-off
links.

**Page in the shop.** Leaving the page blank sends visitors to the configured shop address as-is.
Setting a page replaces the shop address's own path and query string, while the scheme, host and
port always come from the configured shop address and PartnerType appends `pt_ref` (plus `pt_click`
when a click is counted). Every redirect target is verified against the configured shop's scheme,
host and port before redirecting; a stored path that fails this check sends the visitor to the main
configured shop address.

**Pages a link may open**

- `/` — shop home page
- `/pricing` — a specific page in the shop
- `/offer?utm_source=newsletter` — a page with a query parameter
- `/pricing?utm_source=newsletter&utm_medium=email` — a page with multiple query parameters
- `/a/b-c_d~e.html` — a nested path with letters, digits, dashes, underscores, tildes and dots
- `/search?q=a%20b` — a query string containing a percent-encoded space

**Pages a link refuses**

- `//evil.example` — scheme-relative address
- `javascript:alert(1)` — script scheme
- `https://evil.example/x` — full address with a host
- `evil.example` — relative text missing a leading slash
- `/a%2Fb` — percent-encoded slash in the path
- `/a/../b` — parent directory segment
- `/a/%2e%2e/b` — percent-encoded parent segment
- `/a@evil.example` — userinfo marker
- `/a#frag` — URL fragment
- `/a b` — raw space character

Paths containing backslashes, ASCII control characters, non-ASCII characters, incomplete percent
escapes or percent-encoded control bytes are also refused.

**Switching off.** Switching a named link off is one way so past clicks, orders and commission stay
attached to the link in reports. A switched-off link answers `404` on `/r/<code>`. The partner's
**Main link** stays active for as long as the partner takes part in the programme and refuses
switch-off with `409 default_link` on both partner and administrator endpoints. When a visitor
clicks a link and the link is switched off before the purchase arrives, the order arrives as
`unattributed` so the administrator can assign it manually.

**Results per link.** Each link row shows its own **clicks**, **purchases** (initial subscription
payments and one-time orders), **renewals**, **pending commission** (estimated with the partner's
commission rules) and **approved commission**. Orders attributed through a discount code or assigned
manually appear in the partner's overall totals and stay outside individual link rows. The local AI
assistant and the read-only gateway expose the same per-link numbers through `list_affiliate_links`
and `GET /api/v1/affiliate/links` within the caller's role; see [docs/MCP.md](MCP.md).

**Which link brought an order.** In **Sales from referrals** each order shows under its id the link
that brought it: `Link: <name>` for a named link, **Main link** for the partner's main link, and the
name followed by "(switched off)" once that link is switched off. An order an administrator
assigned by hand, and the renewals of its subscription, show **Assigned by hand**. An order decided
by a discount code also shows the partner's link when the visitor came through a link of the same
partner. The line is derived when the list is shown, so an assignment writes nothing extra to the
order.

**QR codes.** Every active link offers downloadable **SVG** and **PNG** QR codes generated on the
server with `segno`, encoding only the short `/r/<code>` address. Partners download QR codes for
their own active links; administrators and managers download QR codes for any active link. Responses
are served as file attachments with `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`,
and a sandboxed `Content-Security-Policy`.

**API** (session cookie, like the rest of the app; `PATCH /api/affiliate/settings` also accepts
`max_links` between `1` and `100`):

| Request | Who | Notes |
|---|---|---|
| `POST /api/affiliate/me/links` | partner | `name`, optional `landing_path`; `201` with the link; `404 affiliate_disabled` while the programme is off; `409 link_limit_reached`, `409 link_name_taken` (case-insensitive among active links), `409 link_rows_exhausted` |
| `POST /api/affiliate/me/links/<id>/revoke` | partner | `200`; `404 affiliate_disabled` while the programme is off; `404 not_found` (for missing or another partner's link); `409 already_revoked`; `409 default_link` for the Main link |
| `GET /api/affiliate/links` | staff | filters `status` (`live` or `revoked`), `partner_id`, `page` (50 per page); live links first, each with per-link clicks, purchases, renewals and commission |
| `POST /api/affiliate/links` | administrator | `partner_id`, `name`, optional `landing_path`; works while the programme is on or off; `201` with the link; `409 link_limit_reached`, `409 link_name_taken`, `409 link_rows_exhausted` |
| `POST /api/affiliate/links/<id>/revoke` | administrator | `200`; `404 not_found`; `409 already_revoked`; `409 default_link` for the Main link; switched-off links stay in the list with their history |
| `GET /api/affiliate/links/<id>/qr` | staff or link's partner | query `format` (`svg` default, or `png`); `200` SVG or PNG attachment for an active link (staff also while the programme is off); `400` for another format; `404 affiliate_disabled` for a partner while the programme is off; `404` for a missing, switched-off or another partner's link |

## Orders to review

An order can carry one or more **review reasons**. The order stays pending and a person decides
it. Reasons are decided once, when the order arrives or when an administrator assigns an order
without a partner (see **Orders assigned by hand**), from the settings below, and each one is a
stable code.

| Code | What staff read | Rule | Settings |
|---|---|---|---|
| `self_referral` | Buyer's e-mail matches the partner's e-mail | The buyer e-mail hash of a link or discount-code order equals the hash of the partner's full login e-mail. The shop sends `buyer_email_sha256`; for Stripe, PartnerType hashes the e-mail fields it reads in memory. | `flag_self_referral` (on) |
| `click_orders` | Several orders from one click | A link order that is the third or later one-time or first-payment order from one click id (orders of any status count). | `flag_click_orders` (on), `click_orders_limit` (3, range 2 to 50) |
| `refund_share` | Many of this partner's recent orders were refunded | Among the partner's last N orders (first payments and one-time orders; N is `refund_share_window`), the share of fully refunded orders reaches the percentage, and at least the minimum number of orders exists. Fully refunded means status Refunded or Commission reversed, or an approved order refunded in full. | `flag_refund_share` (on), `refund_share_percent` (30, range 1 to 100), `refund_share_window` (20, range 5 to 100), `refund_share_min_orders` (5, range 1 to the value of `refund_share_window`) |
| `fast_purchase` | Paid within seconds of the click | A link order with a click id is paid at the moment of the click or fewer than the configured seconds after it. A payment time earlier than the click gives no signal. | `flag_fast_purchase` (on), `fast_purchase_seconds` (10, range 1 to 120) |

All four switches are on by default. Set them in **Affiliate › Settings** under **Checking
suspicious orders**; the administrator changes them, and a change applies to orders that arrive or are
assigned afterwards. Orders that existed before the upgrade start without reasons, and orders
assigned by hand before the upgrade keep the state they had.

**Payment time.** The generic webhook uses `occurred_at` (or the arrival time when it is left
out). A Stripe Checkout order uses the `created` time of the event, and a Stripe invoice uses its
paid time. Keep `occurred_at` accurate to the second, because the `fast_purchase` check compares
it with the time of the click; a time earlier than the click (for example a bare date, which reads
as midnight) gives that check no signal.

**Renewals.** A renewal takes the reasons of the first payment of its subscription. While that
first payment is pending with reasons, the renewal waits behind it and shows that it waits for the
decision on the first payment; it can be rejected, and approval waits for that decision. When the
first payment is approved, the renewal follows the usual rules. When it is rejected, the renewal
earns nothing.

**Orders assigned by hand.** When an administrator assigns an order without a partner, PartnerType
checks the reasons that can be computed at that moment, with the same switches and thresholds as
for an arriving order. In practice this is `refund_share`, judged against the partner the order
goes to, with the assigned order itself left out of that partner's history. An assigned order keeps
an empty attribution and holds no click id, so `click_orders` and `fast_purchase` have no click to
judge. The self-referral check cannot run at assignment because no buyer data is stored: the buyer
e-mail hash is compared once when an order arrives and kept nowhere. An assigned order with a
reason waits in **To review** and is approved one at a time after a confirmation, like a shop
order; an order without a reason waits for approval as before. A renewal is never checked.

**Who sees the reasons.** Administrators and managers read them in **Affiliate › Orders**,
where the **To review** filter lists the pending orders with reasons. Every administrator
gets a bell notice with a link to that filter, and the audit log records the entry `affiliate.flag`
with the order id and the codes. When an administrator assigns an order by hand, that administrator
reads the reasons in a message at once and the bell goes to the other administrators, so with a
single administrator the message, the **To review** filter and the audit entry record the order.
The AI assistant also gives the reasons to an administrator or manager who asks about orders.
Partners see the order as waiting for approval, and every route keeps
the reasons to staff: the panel and the AI assistant show them to administrators and managers only,
and the MCP gateway, `/api/v1` and outgoing webhook events carry the same order fields for every
role, with the reasons kept to staff.

**The data export.** A partner's data export lists each affiliate order with its source: the
attribution (link or discount code), the discount code id and the code text the shop sent, the
named link's id and name, and the external subscription id. Each subscription appears with its
attribution and discount code id. Shop values that hold an `@` are exported empty, because a shop
may put a buyer's e-mail address into an id, and an order or subscription whose link belongs to
another partner shows no link. Notification titles and texts and the details of affiliate audit
entries repeat the order id, so every e-mail address in them other than the partner's own reads
`[e-mail]`. The attribution is empty for an order an administrator assigned by hand and for the
renewals of its subscription. The review reasons stay with staff: `affiliate.flag` entries
stay out of the export, and `affiliate.approve` entries keep the order id and the commission. The
entries `affiliate.assign`, `affiliate.approve` and `affiliate.reverse` come in for the partner's
own orders only, matched on who owns the order, so an order id that holds the partner's address
leaves another partner's order, partner id and commission out of the export. The export carries a notice in Polish and English that names the withheld category, the reason
(Article 15(4) GDPR protects the rights and freedoms of others, here the working of fraud
detection), the option to address the request to the controller first, a complaint to the
supervisory authority in the person's country (in Poland: Prezes UODO) and a judicial remedy. The
company that deploys PartnerType is the controller of the data in its installation and answers
data requests; PartnerType is the software it runs. CJEU C-203/22 (judgment of 27 February 2025,
point 2 of the ruling and paragraphs 73 to 76) holds that a controller who takes the view that
information owed to the data subject contains data of third parties or trade secrets gives that
information to the competent supervisory authority or court, which balances the interests involved.
PartnerType follows that approach for the withheld review signals: when the supervisory authority
or a court asks, the controller shows them the signals, which administrators read in **Sales from
referrals**. A person decides every order that carries a review reason.

**How approval works.** An order to review is approved on its own with its **Approve** button,
after a confirmation that names the reasons. Bulk approval, and the daily automatic approval, leave
it pending (see Approving and paying).

**The buyer hash.** To send `buyer_email_sha256`, trim the buyer's e-mail, lower-case it and take
the SHA-256 of its UTF-8 bytes as lower-case hex.

The SHA-256 of `anna@example.com` is `f7d54c22dda5b1780276601cd005909b70543fc4a6ba72d735b4cb9bbb611f01`.

Python: `hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()`

Node: `crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex")`

PartnerType reads the hash in memory for one comparison with the partner's login e-mail and keeps
it nowhere.

## Approving and paying

**Affiliate › Orders** lists the orders, marking subscription renewals with a
**Renewal** badge. Saving affiliate settings refreshes this list immediately, so pending renewal
approval controls reflect the updated renewal window right away. On the partner's referral card,
**Purchases** counts initial subscription payments and one-time orders, **Renewals** counts
subscription renewals separately, pending and approved commission totals include both, and recent
orders carry **Renewal** badges where applicable. Staff can read the admin list; only the
administrator decides.

- **Approve** (one or the selected): the order becomes a **won lead** of the partner
  (`source = affiliate`, the order id instead of client details), with the commission computed by
  the partner's own tier and bonuses, first in the queue. The approval also confirms the win, so the
  commission is payable in **Payouts** like any other.
- **Approve** on an order to review: approved on its own, one order at a time, after a
  confirmation that names the reasons (API: `POST /api/affiliate/conversions/approve` with one id
  and `"confirm_flagged": true`). Bulk approval answers `flagged` for such an order and leaves it
  pending.
- **Approve** on a renewal whose first payment waits for review: the renewal stays pending and the
  list asks you to decide the first payment first. Single, bulk and automatic approval all answer
  `held_by_first_payment` for it, with or without `"confirm_flagged": true`, until the first payment
  is approved or rejected. **Reject** works on it as on any pending order.
- **Reject**: the order earns nothing.
- An order of a partner who has since been **deactivated, deleted or erased** cannot be approved,
  by hand or automatically. It stays pending and the list says why. A deactivated partner can be
  reactivated; for a deleted partner, or one whose data was erased on request, reject the order (an
  erased account is never reactivated to be paid).
- A pending **renewal** cannot be approved while **Commission on renewals for (months)** is set to
  `0`; reject it or enable renewals again before approving.
- A pending **renewal** whose first subscription payment was refunded in full, rejected or reversed
  cannot be approved by hand or automatically; reject it instead.
- **Assign**: an order without a partner goes to the partner you choose and waits for approval. If
  the order is an unattributed first subscription payment, assigning it also records the
  subscription so subsequent renewals go to that partner (without overwriting a subscription
  already owned by another or erased partner). The order is checked for review reasons at that
  moment (see **Orders assigned by hand**); with a reason it waits in **To review** and you read the
  reason in a message right away.
- **Approve automatically after N days** (off by default; 14 days suggested, your refund window):
  the daily maintenance (`python3 -m tools.instance --env <env> --id <instance> maintenance`)
  approves pending orders older than that, except those with any refund, orders to review, renewals
  waiting behind a first payment to review, renewals while recurring
  commissions are set to `0`, and Stripe subscription orders and renewals (see Stripe above;
  generic webhook renewals auto-approve normally when renewals are enabled). The days count from
  the order time or from when the order reached PartnerType, whichever is later, so an order
  reported late still gets the whole window.

No integration ever changes an approved amount. Approvals, rejections, refunds, orders waiting for
review, reversals and payouts can also reach your own systems as signed events; see
[docs/WEBHOOKS.md](WEBHOOKS.md).

## Refunds

| When | What happens |
|---|---|
| Refund before the order itself arrives | kept for 365 days, as long as the shop may still report its order (the webhook refuses orders older than a year); the order then arrives already **Refunded** (or partly refunded, waiting for a person) and is never approved automatically |
| Full refund before approval | the order becomes **Refunded**; nothing is created |
| Partial refund before approval | recorded; approving pays commission on the rest |
| Refund after approval, commission unpaid | the order is flagged **Refunded after approval** and the administrator is notified; **Reverse commission** moves the lead to the lost stage and clears the commission |
| Refund after approval, commission paid | flagged for information only; settle the difference with the partner yourself |

## What is stored

Only the order id, optional subscription id, net amount, currency, order time, the partner code or
click id, whether a link or a discount code brought the order, the discount code it matched, the
code text the shop sent and the partner of a link that a code overrode, and a keyed digest of the
webhook body (HMAC-SHA256 under a key derived from the instance session secret, so nobody can test
a guessed buyer e-mail against it). An order may also carry review reason codes. The buyer's e-mail (as
`buyer_email_sha256` or from Stripe) is read in memory for one comparison and kept nowhere; buyer
names and IP addresses are never read, and webhook bodies are kept nowhere. A subscription record
stores only the source, subscription id, partner/link/click reference, start time, whether a link
or a discount code brought it and the id of that discount code. A referral
link stores its code, partner, name, page in the shop, who created it and when it was created or
switched off; link names and pages in the shop are included in a partner's data export and erased
when the partner is erased. The export also lists the source of each of the partner's orders and
subscriptions (see Orders to review). A discount code stores its text, partner, optional Stripe promotion
code id, and who created and revoked it and when. A click stores a random click id, the link and
the time: no IP address, browser or referrer. The browser's `User-Agent` header is read in memory
for one decision (bot or visitor) and kept nowhere. Rate limits use a keyed hash of the visitor's
address (for IPv6, of its /64 network, which one host usually holds whole) that is discarded within
two days. Clicks are deleted after 400 days.
Orders and subscriptions keep the click id as plain text without a foreign key to the click: a
renewal takes the click id of its subscription for up to 60 months, so it is recorded, and the shop
gets its success answer, after the click itself was deleted.
A refund that arrives before its order keeps only the order id (or Stripe payment) and the amounts.

## Limits and safety

- Signatures compared in constant time; timestamps more than 5 minutes off are refused.
- Webhook bodies over 64 KB are refused; webhooks and clicks are rate-limited. Only webhook
  requests with a missing or wrong signature are limited per sender, so neither they nor someone
  else's traffic from the same address (Shopify, Zapier and Make deliver many shops' webhooks from
  shared addresses) can use up the limit your signed deliveries rely on.
- Click limits keep every buyer moving to the shop: many real buyers share one address (mobile
  carriers, offices, public Wi-Fi). A visitor who clicks too often, or any visitor while the whole
  instance is too busy to count clicks, still reaches the shop with the partner code; only the
  click goes uncounted.
- `/r/<code>` redirects only to the configured shop origin: the code selects the link, the stored
  page in the shop selects where on the shop the visitor lands, and every redirect target is
  checked against the shop's own scheme, host and port. Bots and link previews (`HEAD` requests, an
  empty `User-Agent`, known crawlers and preview fetchers) reach the shop like every other visitor
  and leave no click (and spend no click rate-limit budget). A link of an inactive partner, a
  switched-off link, or a programme that is off answers `404`.
- The signing secrets are stored encrypted with a key derived from the instance session secret.
  Rotating the session secret makes them unreadable: create a new signing secret afterwards.
- The AI assistant and the MCP gateway can only read orders and links; approving is always a
  person's click.

Out of scope in this version: shop plugins, more than one currency, and review signals from
devices, IP addresses or company domains.
