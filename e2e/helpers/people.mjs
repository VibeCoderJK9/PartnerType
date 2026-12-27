import { expect } from '@playwright/test';

import { login } from './auth.mjs';

/** One person signed in, in a browser window of their own. */
export async function signedIn(browser, who, lang, failures) {
  const page = await newWindow(browser, failures);
  await login(page, { ...who, lang });
  return page;
}

/**
 * A window with its own session. Page errors and failed calls to our own API
 * land in `failures`, which a test checks when it ends.
 */
export async function newWindow(browser, failures) {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 500) failures.push(`${response.status()} ${response.url()}`);
  });
  return page;
}

/** Open a screen by its address and wait until it is drawn. */
export async function visit(page, path) {
  await page.goto('about:blank');
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.top-header h1')).toBeVisible();
}

/** Open a lead from the administrator's list. */
export async function openLead(page, company) {
  await visit(page, '/admin/leads');
  await page.locator('#leads-search').fill(company);
  await page.locator('#leads-tbody tr', { hasText: company }).first().click();
  await expect(page.locator('#modal-lead-company')).toHaveText(company);
}

/**
 * The element inside `scope` that shows this amount, whatever space or comma
 * the language writes it with.
 */
export function money(scope, value) {
  const [whole, cents] = value.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, '[\\s,.]?');
  const rest = cents === '00' ? '(?:[.,]00)?' : `[.,]${cents.replace(/0$/, '0?')}`;
  return scope.getByText(new RegExp(`(?<![\\d.,])${grouped}${rest}(?![\\d])`)).first();
}
