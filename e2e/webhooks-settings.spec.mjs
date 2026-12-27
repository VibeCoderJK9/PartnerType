import { test, expect } from '@playwright/test';
import { DEMO_USERS, login, uniqueToken } from './helpers/auth.mjs';
import { projectLang, t } from './helpers/i18n.mjs';

test.describe('Outgoing webhook settings', () => {
  test('admin creates endpoint, views one-time secret, toggles state, verifies persistence and cleans up', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const token = uniqueToken(`wh-${lang}`);
    const endpointUrl = `https://hooks.example.com/partnertype/${token}`;
    const description = `E2E hook ${lang} ${token}`;

    await login(page, { ...DEMO_USERS.admin, lang });
    await page.goto('/pages/admin/settings.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'st_system_settings'));
    // Playwright calls a fully transparent page visible, so its opacity is checked by itself.
    await expect(page.locator('body')).toHaveCSS('opacity', '1');

    const integrationsTile = page.locator('#integrations-tile');
    await expect(integrationsTile).toBeVisible();
    await integrationsTile.click();
    await expect(page.locator('#tab-integrations')).toHaveClass(/active/);

    const addBtn = page.locator('#wh-add-btn');
    await expect(addBtn).toBeVisible();
    await addBtn.click();

    await expect(page.locator('#wh-form')).toBeVisible();
    await page.locator('#wh-url').fill(endpointUrl);
    await page.locator('#wh-description').fill(description);
    await page.locator('#wh-form input[name="wh-events"][value="lead.won"]').check();
    await page.locator('#wh-form input[name="wh-events"][value="affiliate.conversion_flagged"]').check();
    await page.locator('#wh-save').click();

    // Signing secret is revealed once upon creation, then cleared on Done.
    const secretDoneBtn = page.locator('#wh-secret-done');
    await expect(secretDoneBtn).toBeVisible();
    await expect(page.locator('#int-webhooks code', { hasText: 'ptwh_' }).first()).toBeVisible();
    await secretDoneBtn.click();
    await expect(secretDoneBtn).toHaveCount(0);

    // Find created endpoint card and verify subscribed events + default-off badge.
    const card = page.locator('#wh-list .wh-item', { hasText: endpointUrl });
    await expect(card).toBeVisible();
    await expect(card).toContainText(description);
    await expect(card).toContainText(t(lang, 'wh_off'));
    await expect(card).toContainText(t(lang, 'wh_event_lead_won'));
    await expect(card).toContainText(t(lang, 'wh_event_affiliate_conversion_flagged'));

    // Toggle on, verify persistence across reload, then toggle off again.
    await card.locator('[data-action="toggle"]').click();
    await expect(card).toContainText(t(lang, 'wh_on'));

    // Reload page and confirm endpoint persisted as enabled without re-exposing the secret.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    // The address keeps the screen: a reload comes back to Integrations.
    await expect(page.locator('#tab-integrations')).toHaveClass(/active/);

    const reloadedCard = page.locator('#wh-list .wh-item', { hasText: endpointUrl });
    await expect(reloadedCard).toBeVisible();
    await expect(reloadedCard).toContainText(description);
    await expect(reloadedCard).toContainText(t(lang, 'wh_on'));
    await expect(page.locator('#wh-secret-done')).toHaveCount(0);

    await reloadedCard.locator('[data-action="toggle"]').click();
    await expect(reloadedCard).toContainText(t(lang, 'wh_off'));

    // Delete the test endpoint (first click asks confirmation, second click deletes).
    await reloadedCard.locator('[data-action="delete"]').click();
    await expect(reloadedCard.locator('[data-action="delete"]')).toContainText(t(lang, 'wh_delete_confirm'));
    await reloadedCard.locator('[data-action="delete"]').click();
    await expect(reloadedCard).toHaveCount(0);
  });
});
