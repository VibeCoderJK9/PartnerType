import { expect } from '@playwright/test';

import { makeValidNip } from './auth.mjs';

/** A lead needs a product, so add one when none is offered. Needs a signed-in admin. */
export async function ensureProduct(page) {
  const response = await page.request.get('/api/products');
  expect(response.ok()).toBeTruthy();
  const { products = [] } = await response.json();
  if (products.some((product) => product.active && product.offered)) return;

  await page.goto('/pages/admin/settings.html', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-tab="tab-products"]').click();
  await page.locator('#add-product-btn').click();
  await expect(page.locator('#product-modal')).toBeVisible();
  await page.locator('#p-name').fill('Wdrożenie ERP');
  await page.locator('#p-name-en').fill('ERP rollout');
  await page.locator('#p-code').fill('ERP-E2E');
  await page.locator('#p-price').fill('10000');
  await page.locator('#product-save-btn').click();
  await expect(page.locator('#products-tbody')).toContainText(/Wdrożenie ERP|ERP rollout/);
}

/** Fill and send the new-lead form; returns the company name. Needs a signed-in partner. */
export async function submitLead(page, token, { value = 10000, notes = 'E2E', nip = makeValidNip(Date.now()), company = `E2E ${token}` } = {}) {
  await page.goto('/pages/partner/new-lead.html', { waitUntil: 'domcontentloaded' });
  const product = page.locator('#lead-product');
  await expect(product).toBeEnabled();
  await expect.poll(() => product.locator('option').count()).toBeGreaterThan(1);

  await page.locator('#lead-client-name').fill(`Jan ${token}`);
  await page.locator('#lead-company').fill(company);
  await page.locator('#lead-email').fill(`${token}@client.example.test`);
  await page.locator('#lead-nip').fill(nip);
  await product.selectOption({ index: 1 });
  await page.locator('#lead-value').fill(String(value));
  // The rest of the form waits under its details.
  await page.locator('#lead-details > summary').click();
  await page.locator('#lead-phone').fill('+48 600 111 222');
  await page.locator('#lead-sector').selectOption('IT');
  await page.locator('#lead-website').fill(`${token}.example.com`);
  await page.locator('#lead-quantity').fill('1');
  await page.locator('#lead-notes').fill(notes);
  await page.locator('#submit-lead-btn').click();
  await page.waitForURL(/\/pages\/partner\/leads\.html|\/partner\/leads/, { timeout: 15_000 });
  await expect(page.locator('#leads-tbody')).toContainText(company);
  return company;
}
