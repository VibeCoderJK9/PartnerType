# Outgoing webhooks

Outgoing webhooks send signed HTTPS event notices from PartnerType to external systems such as Zapier, Make, n8n or your own server whenever key lead, affiliate, payout or partner changes happen. Webhooks stay off until an administrator adds a receiver address and switches it on.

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
