import { randomInt } from 'node:crypto';

import { expect } from '@playwright/test';

const DEMO_DOMAIN = 'demo.partnertype.test';

export const DEMO_USERS = {
  admin: {
    door: 'producent',
    email: process.env.E2E_ADMIN_EMAIL || `vendor@${DEMO_DOMAIN}`,
    password: process.env.E2E_PASSWORD || 'Demo2026!',
  },
  partnerSilver: {
    door: 'partner',
    email: process.env.E2E_PARTNER_EMAIL || `partner.silver@${DEMO_DOMAIN}`,
    password: process.env.E2E_PASSWORD || 'Demo2026!',
    name: 'Katarzyna Lis',
    tierRate: 0.06,
  },
  partnerGold: {
    door: 'partner',
    email: process.env.E2E_PARTNER_GOLD_EMAIL || `partner.gold@${DEMO_DOMAIN}`,
    password: process.env.E2E_PASSWORD || 'Demo2026!',
    name: 'Tomasz Grabowski',
    tierRate: 0.07,
  },
};

/**
 * Generate a checksum-valid 10-digit Polish NIP that stays disjoint from
 * the seeded demo NIPs (00000010xx).
 */
export function makeValidNip(seedNum) {
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  let n = Math.abs(Math.floor(seedNum)) % 899_999_999;
  for (let offset = 0; offset < 50; offset += 1) {
    const nine = String(500_000_000 + ((n + offset) % 499_999_999)).padStart(9, '0');
    let sum = 0;
    for (let i = 0; i < 9; i += 1) {
      sum += Number(nine[i]) * weights[i];
    }
    const check = sum % 11;
    if (check !== 10) {
      return `${nine}${check}`;
    }
  }
  throw new Error('Could not generate valid NIP');
}

export function uniqueToken(prefix = 'e2e') {
  const ts = Date.now().toString(36);
  const rand = randomInt(36 ** 4).toString(36).padStart(4, '0');
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Switch the active UI language using the visible language switcher button
 * and assert `<html lang>` matches.
 */
export async function switchLanguage(page, lang) {
  const btn = page.locator(`[data-lang="${lang}"]:visible`).first();
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

/**
 * Sign in via the real login form (`index.html`), selecting the requested
 * door ('producent' or 'partner') and language ('pl' or 'en').
 */
export async function login(page, { door, email, password, lang }) {
  await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#auth-form')).toBeVisible();
  await switchLanguage(page, lang);

  const tabId = door === 'partner' ? '#tab-partner' : '#tab-producent';
  await page.locator(tabId).click();
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-password').fill(password);

  await Promise.all([
    page.waitForURL(door === 'partner' ? /\/pages\/partner\/dashboard\.html|\/partner/ : /\/pages\/admin\/dashboard\.html|\/admin/),
    page.locator('#login-btn').click(),
  ]);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

/**
 * Sign out via the sidebar logout button and verify return to the login screen.
 */
export async function logout(page) {
  await page.locator('#logout-btn').click();
  await expect(page.locator('#auth-form')).toBeVisible();
}
