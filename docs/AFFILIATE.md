# Affiliate programme

Partners share a personal link to your shop, or a discount code you assigned to them. When a visitor
who came through that link, or paid with that code, completes a purchase, the shop tells
PartnerType with a signed webhook, and the partner's commission appears automatically: it uses the
same commission rules as any won lead, and it waits for your approval.

```text
partner's link ──► /r/<code> ──► your shop (?pt_ref=…&pt_click=…)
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
4. **Create the signing secret.** It is shown once; copy it into your shop's configuration. You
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

Any other field is refused. Do **not** send the buyer's name, e-mail or address: PartnerType has
no use for them and does not accept them.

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
   Stripe signing secret**.
3. Create Checkout Sessions with `client_reference_id` set to `PartnerTypeRef.get()` (or
   `metadata[pt_ref]`).
4. For discount codes, create the promotion code in Stripe. Then, in the **Discount codes** panel on
   **Affiliate**, assign its code to the partner and paste its id (`promo_…`, from the Stripe
   Dashboard). PartnerType reads `discounts[].promotion_code` from the Checkout session, which
   Stripe includes for webhook endpoints on API version `2025-01-27.acacia` or newer. For an older
   endpoint, or a coupon applied without a promotion code, set `metadata[pt_coupon]` on the
   Checkout Session to the code text.

PartnerType verifies the `Stripe-Signature` header with that secret (five-minute tolerance), reads
only the session or invoice id, the subscription id, the amount without tax (`amount_total` minus
`total_details.amount_tax` on Checkout sessions, or `total_excluding_tax` / `total_taxes` /
`total_tax_amounts` / `tax` on invoices), the currency, payment references, the referral, the
promotion code ids of the session (`discounts[].promotion_code`) and `metadata.pt_coupon`, and
ignores every other event. PartnerType never calls the Stripe API; the mapping from a promotion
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

A discount code lets a partner earn from sales that never touched his link: a code in a newsletter,
a video or a podcast. You create the discount itself in your shop or in Stripe. PartnerType only
knows which partner a code belongs to.

**Assigning.** In the **Discount codes** panel on **Affiliate**, choose the partner, type the code
(3 to 40 letters, digits, dashes or underscores, starting with a letter or a digit; upper and lower
case are the same code) and, for Stripe, the promotion code id. Only the administrator assigns and
revokes; managers see the list. Codes can be prepared while the programme is still off.

**Rules for each order:**

- A live code of an active partner decides the order and wins over a link. That partner gets the
  order, also when the visitor never clicked his link.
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

**What the partner sees.** His live codes with a copy button on his **Affiliate** page, and a
**Link** or **Code** badge on each of his recent orders. In **Sales from referrals** you see the
same badge, the code that matched and the partner whose link the code overrode. When no code
matched, you see the text the shop sent instead (on Stripe: `metadata.pt_coupon`, or else the first
promotion code id of the session).

**Administration API** (session cookie, like the rest of the admin screens):

| Request | Who | Notes |
|---|---|---|
| `GET /api/affiliate/coupons` | staff | filters `status` (`live` or `revoked`), `partner_id`, `page` (50 per page); live codes first |
| `POST /api/affiliate/coupons` | administrator | `partner_id`, `code`, optional `stripe_promotion_code_id`; `201` with the code; `409 code_taken` when the text is in use (any letter case, any partner, also revoked); `409 promotion_taken` when the promotion code id belongs to any code, also a revoked one (create a new promotion code in Stripe) |
| `POST /api/affiliate/coupons/<id>/revoke` | administrator | `200`; `409 already_revoked`; a revoked code stays revoked and stays in the list |

## Approving and paying

**Affiliate › Sales from referrals** lists the orders, marking subscription renewals with a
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
  already owned by another or erased partner).
- **Approve automatically after N days** (off by default; 14 days suggested, your refund window):
  the daily maintenance (`python3 -m tools.instance --env <env> --id <instance> maintenance`)
  approves pending orders older than that, except those with any refund, renewals while recurring
  commissions are set to `0`, and Stripe subscription orders and renewals (see Stripe above;
  generic webhook renewals auto-approve normally when renewals are enabled). The days count from
  the order time or from when the order reached PartnerType, whichever is later, so an order
  reported late still gets the whole window.

No integration ever changes an approved amount. Approvals, reversals and payouts can also reach
your own systems as signed events; see [docs/WEBHOOKS.md](WEBHOOKS.md).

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
code text the shop sent and the partner of a link that a code overrode, and a SHA-256 of the
webhook body. No buyer e-mail, name or IP address, and no webhook
body. A subscription record stores only the source, subscription id, partner/link/click reference
and start time. A discount code stores its text, partner, optional Stripe promotion code id, and
who created and revoked it and when. A click stores a random click id, the link and the time: no IP address, browser or
referrer. Rate limits use a keyed hash of the visitor's address (for IPv6, of its /64 network,
which one host usually holds whole) that is discarded within two days. Clicks are deleted after
400 days.
A refund that arrives before its order keeps only the order id (or Stripe payment) and the amounts.

## Limits and safety

- Signatures compared in constant time; timestamps more than 5 minutes off are refused.
- Webhook bodies over 64 KB are refused; webhooks and clicks are rate-limited. Only webhook
  requests with a missing or wrong signature are limited per sender, so neither they nor someone
  else's traffic from the same address (Shopify, Zapier and Make deliver many shops' webhooks from
  shared addresses) can use up the limit your signed deliveries rely on.
- Click limits never turn a buyer away: many real buyers share one address (mobile carriers,
  offices, public Wi-Fi). A visitor who clicks too often, or any visitor while the whole instance
  is too busy to count clicks, still reaches the shop with the partner code; only the click goes
  uncounted.
- `/r/<code>` redirects only to the configured shop address; the code is its only input. A link of
  an inactive partner, a revoked link, or a programme that is off answers 404.
- The signing secrets are stored encrypted with a key derived from the instance session secret.
  Rotating the session secret makes them unreadable: create a new signing secret afterwards.
- The AI assistant and the MCP gateway can only read orders; approving is always a person's click.

Out of scope in this version: shop plugins, more than one currency, and fraud detection beyond the
limits above.
