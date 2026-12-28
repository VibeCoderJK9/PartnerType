import fs from 'node:fs';

import { test, expect } from '@playwright/test';
import { DEMO_USERS, login, logout, uniqueToken } from './helpers/auth.mjs';
import { projectLang, t } from './helpers/i18n.mjs';
import { ensureProduct, submitLead } from './helpers/leads.mjs';

// A 1x1 PNG: the smallest file the knowledge base accepts.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PHONE = { width: 375, height: 812 };

/** Open a screen and prove it is drawn: a heading, full opacity, and no failed call to our own API. */
async function open(page, path, heading) {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.top-header h1')).toContainText(heading);
  await expect(page.locator('body')).toHaveCSS('opacity', '1');
}

test.describe('Screens a producer and a partner use every day', () => {
  let failures;

  test.beforeEach(async ({ page }) => {
    failures = [];
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 500) failures.push(`${response.status()} ${response.url()}`);
    });
  });

  test.afterEach(() => {
    expect(failures).toEqual([]);
  });

  test('a lead reaches the dashboard, is accepted there and shows in analytics', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    await login(page, { ...DEMO_USERS.admin, lang });
    await ensureProduct(page);
    await logout(page);

    await login(page, { ...DEMO_USERS.partnerSilver, lang });
    const company = await submitLead(page, uniqueToken(`scr-${lang}`));
    await page.goto('/pages/partner/dashboard.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.lead-card', { hasText: company })).toBeVisible();
    await expect(page.locator('#acceptance-rate')).toHaveText(/^\d+%$/);
    await open(page, '/pages/partner/earnings.html', t(lang, 'nav_earnings'));
    await expect(page.locator('#earnings-retry-btn')).toHaveCount(0);
    await logout(page);

    await login(page, { ...DEMO_USERS.admin, lang });
    // Every headline figure opens the list behind it.
    const cards = page.locator('.kpi-grid a.kpi-card');
    await expect(cards).toHaveCount(5);
    const targets = await cards.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    for (const target of targets) {
      await page.goto('/pages/admin/dashboard.html', { waitUntil: 'domcontentloaded' });
      await page.locator(`.kpi-grid a.kpi-card[href="${target}"]`).click();
      await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === target);
      await expect(page.locator('.page-content [role="alert"]')).toHaveCount(0);
    }

    await page.goto('/pages/admin/dashboard.html', { waitUntil: 'domcontentloaded' });
    const row = page.locator('#recent-leads-tbody tr', { hasText: company });
    await row.getByRole('button', { name: t(lang, 'al_confirm') }).click();
    await expect(row.getByRole('button', { name: t(lang, 'al_confirm') })).toHaveCount(0);

    await page.goto('/pages/admin/analytics.html', { waitUntil: 'domcontentloaded' });
    const point = page.locator('.chart-point').last();
    await point.hover();
    await expect(point.locator('.chart-value')).toHaveCSS('opacity', '1');
    const ranked = page.locator('#an-partners-tbody tr').first();
    const partner = await ranked.locator('.cell-primary').first().innerText();
    await ranked.click();
    await expect(page).toHaveURL(/\/admin\/partners\?partner=\d+/);
    await expect(page.locator('.data-table tbody tr', { hasText: partner })).toBeVisible();
  });

  test('admin assigns a discount code, creates a link and an API key', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const token = uniqueToken(lang);
    const code = token.replaceAll('-', '').toUpperCase();
    await login(page, { ...DEMO_USERS.admin, lang });

    await open(page, '/pages/admin/affiliate.html', t(lang, 'nav_affiliate'));
    // A link can be created only once the shop address is known.
    await page.locator('[data-tab="tab-settings"]').click();
    await page.locator('#aff-shop-url').fill('https://shop.example.com');
    await page.locator('#aff-save').click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'int_saved'));

    await page.locator('[data-tab="tab-links"]').click();
    await page.locator('#aff-code-open').click();
    await page.locator('#aff-code-partner').selectOption({ index: 1 });
    await page.locator('#aff-code-text').fill(code);
    await page.locator('#aff-code-add').click();
    const codeRow = page.locator('#aff-codes-table tbody tr', { hasText: code });
    await expect(codeRow).toContainText(t(lang, 'aff_code_status_live'));
    await codeRow.getByRole('button', { name: t(lang, 'aff_code_revoke') }).click();
    await page.locator('#ask-yes').click();
    await expect(codeRow).toContainText(t(lang, 'aff_code_status_revoked'));

    await page.locator('#aff-link-open').click();
    await page.locator('#aff-link-partner').selectOption({ index: 1 });
    await page.locator('#aff-link-name').fill(token);
    await page.locator('#aff-link-create').click();
    await expect(page.locator('#aff-links-table tbody tr', { hasText: token })).toContainText('/r/');

    await open(page, '/admin/settings#integrations', t(lang, 'nav_settings'));
    // Keys work only while integrations are on; switching them on needs the owner's consent.
    const keyAdd = page.locator('#int-key-add');
    const enable = page.locator('#int-enabled');
    await expect(keyAdd.or(enable).first()).toBeVisible();
    if (await enable.isVisible()) {
      await enable.click();
      await page.locator('#int-eu-ack').check();
      await page.locator('#int-enable-confirm').click();
      await expect(enable).toHaveCount(0);
    }
    await keyAdd.click();
    await page.locator('#int-key-name').fill(token);
    await page.locator('#int-key-create').click();
    await expect(page.locator('#int-key-once')).toBeVisible();
    await page.locator('#int-key-close').click();
    const keyRow = page.locator('#int-keys tbody tr', { hasText: token });
    await expect(keyRow).toBeVisible();
    await keyRow.getByRole('button', { name: t(lang, 'int_revoke') }).click();
    await keyRow.getByRole('button', { name: t(lang, 'int_revoke_confirm') }).click();
    await expect(keyRow).toHaveCount(0);
  });

  test('admin adds, reprices and withdraws a product', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const name = `Produkt ${uniqueToken(lang)}`;
    await login(page, { ...DEMO_USERS.admin, lang });
    // An address from before the panel had its own paths still leads here.
    await open(page, '/pages/admin/settings.html', t(lang, 'nav_settings'));
    await page.getByRole('navigation', { name: t(lang, 'st_topics') }).getByText(t(lang, 'st_nav_products'), { exact: true }).click();
    await page.getByRole('button', { name: t(lang, 'products_new') }).click();
    await page.locator('#p-name').fill(name);
    await page.locator('#p-price').fill('1200');
    await page.locator('#panel-save').click();

    const row = page.locator('#products .set-row', { hasText: name });
    await expect(row).toContainText(/1[\s,.\u00a0\u202f]?200/);
    await row.getByRole('button').click();
    await page.locator('#p-price').fill('1350');
    await page.locator('#panel-save').click();
    await expect(row).toContainText(/1[\s,.\u00a0\u202f]?350/);
    await row.getByRole('button').click();
    // The first press asks, the second one withdraws.
    await page.getByRole('button', { name: t(lang, 'products_withdraw') }).click();
    await expect(page.locator('#edit-panel')).toContainText(name);
    await page.getByRole('button', { name: t(lang, 'products_withdraw') }).click();
    await expect(page.locator('#edit-panel')).toHaveCount(0);
    await page.locator('#products summary').click();
    await expect(row.getByRole('button')).toHaveText(t(lang, 'products_restore'));
  });

  test('a document added by the producer downloads for both sides', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const title = `Cennik ${uniqueToken(lang)}`;
    const downloadIt = async () => {
      const item = page.locator('#kb-list > *', { hasText: title });
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        item.getByRole('link', { name: t(lang, 'kb_download') }).click(),
      ]);
      expect(fs.readFileSync(await file.path()).equals(PNG)).toBe(true);
    };

    await login(page, { ...DEMO_USERS.admin, lang });
    await open(page, '/pages/admin/knowledge.html', t(lang, 'kb_title'));
    await page.locator('#kb-add-btn').click();
    await page.locator('#kb-title').fill(title);
    await page.locator('#kb-file').setInputFiles({ name: 'cennik.png', mimeType: 'image/png', buffer: PNG });
    await page.locator('#kb-save-btn').click();
    await expect(page.locator('#kb-list')).toContainText(title);
    await downloadIt();
    await logout(page);

    await login(page, { ...DEMO_USERS.partnerGold, lang });
    await page.goto('/pages/partner/knowledge.html', { waitUntil: 'domcontentloaded' });
    await downloadIt();
    await logout(page);

    await login(page, { ...DEMO_USERS.admin, lang });
    await open(page, '/pages/admin/knowledge.html', t(lang, 'kb_title'));
    await page.locator('#kb-list > *', { hasText: title }).getByRole('button', { name: t(lang, 'kb_delete') }).click();
    await page.locator('#kb-delete-confirm').click();
    await expect(page.locator('#kb-delete-modal')).toHaveCount(0);
    await expect(page.locator('.page-content')).not.toContainText(title);
  });

  test('the journal filters, and a data request shows what it would erase', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    await login(page, { ...DEMO_USERS.admin, lang });
    await open(page, '/pages/admin/audit.html', t(lang, 'audit_title'));
    await expect(page.locator('#audit-total')).toHaveText(/\d/);
    await page.locator('#audit-user-filter').fill('nobody-has-this-name');
    await page.locator('#audit-apply-btn').click();
    await expect(page.locator('#audit-tbody')).toContainText(t(lang, 'audit_empty'));
    await page.locator('#audit-clear-btn').click();
    await expect(page.locator('#audit-tbody')).not.toContainText(t(lang, 'audit_empty'));

    await page.locator('[data-tab="tab-requests"]').click();
    await page.locator('#data-request-email').fill(DEMO_USERS.partnerSilver.email);
    await page.locator('#data-requests').getByRole('button', { name: t(lang, 'data_requests_preview') }).click();
    await expect(page.locator('#data-request-preview')).toContainText(
      t(lang, 'data_requests_account', { role: t(lang, 'role_partner') }),
    );
  });

  test('a phone gets the menu and pages that fit its width', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const fits = async (area, paths) => {
      for (const path of paths) {
        await page.goto(`/pages/${area}/${path}.html`, { waitUntil: 'networkidle' });
        const seen = await page.evaluate(() => {
          const heading = document.querySelector('.top-header h1');
          // A table wider than its card must slide inside it; anything else is cut off.
          const cut = [...document.querySelectorAll('.data-table')].filter((table) => {
            let box = table.parentElement;
            while (box && !/auto|scroll/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
            return table.offsetWidth > 0 && !box?.closest('.card');
          });
          return {
            width: document.documentElement.scrollWidth,
            headingCut: heading.scrollWidth > heading.clientWidth,
            tablesCut: cut.length,
          };
        });
        expect(seen, path).toEqual({ width: PHONE.width, headingCut: false, tablesCut: 0 });
      }
    };
    await login(page, { ...DEMO_USERS.admin, lang });
    await page.setViewportSize(PHONE);
    await fits('admin', ['dashboard', 'analytics', 'partners', 'commissions', 'settings', 'audit', 'users', 'leads']);

    // The buttons at the end of a row leave the client's name in view.
    const covered = await page.locator('.data-table tbody .cell-primary').first().evaluate((cell) => {
      const { right, top, height } = cell.getBoundingClientRect();
      return !cell.closest('td').contains(document.elementFromPoint(right - 4, top + height / 2));
    });
    expect(covered).toBe(false);

    await page.locator('#mobile-menu-btn').click();
    await expect(page.locator('#sidebar')).toHaveClass(/open/);
    await page.locator('#sidebar .nav-item', { hasText: t(lang, 'nav_dashboard') }).click();
    await expect(page).toHaveURL(/\/admin\/dashboard/);
    await page.locator('#mobile-menu-btn').click();
    await logout(page);

    await page.setViewportSize({ width: 1366, height: 900 });
    await login(page, { ...DEMO_USERS.partnerGold, lang });
    await page.setViewportSize(PHONE);
    await fits('partner', ['dashboard', 'leads', 'new-lead', 'earnings', 'profile']);
  });
});
