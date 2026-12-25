import crypto from 'node:crypto';

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Build the `PartnerType-Signature` header for generic shop webhooks.
 * Format: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + rawBody)>`
 */
export function signShopWebhook(secret, rawBody, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

/**
 * Send a real signed `order.paid` webhook to `/api/affiliate/webhook`.
 */
export async function sendSignedOrderPaid(request, {
  secret,
  orderId,
  amount,
  currency = 'PLN',
  ref,
  buyerEmail,
}) {
  const payload = {
    event: 'order.paid',
    order_id: orderId,
    amount: String(amount),
    currency,
    ref,
  };
  if (buyerEmail) {
    payload.buyer_email_sha256 = sha256Hex(buyerEmail.trim().toLowerCase());
  }
  const rawBody = JSON.stringify(payload);
  const signature = signShopWebhook(secret, rawBody);
  const response = await request.post('/api/affiliate/webhook', {
    headers: {
      'Content-Type': 'application/json',
      'PartnerType-Signature': signature,
    },
    data: rawBody,
  });
  return {
    status: response.status(),
    body: await response.json(),
  };
}
