import { test, expect } from '@playwright/test';
import { DEMO_USERS, login, logout, uniqueToken } from './helpers/auth.mjs';
import { sendSignedOrderPaid } from './helpers/affiliate.mjs';
import { projectLang, t } from './helpers/i18n.mjs';

test.describe('Affiliate order review (approve flagged + reject)', () => {
  test('admin reviews self-referral orders, approves one with confirmation and rejects another', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const token = uniqueToken(`aff-${lang}`);
    const approveOrderId = `E2E-APP-${token}`;
    const rejectOrderId = `E2E-REJ-${token}`;

    // 1. Admin configures affiliate programme, obtains a fresh signing secret, and switches it on.
    await login(page, { ...DEMO_USERS.admin, lang });
    await page.goto('/pages/admin/affiliate.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'aff_title'));

    await page.locator('[data-tab="tab-settings"]').click();
    await expect(page.locator('#aff-shop-url')).toBeVisible();
    await page.locator('#aff-shop-url').fill('https://shop.example.com');
    await page.locator('#aff-save').click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'int_saved'));

    // Generate or rotate the shop signing secret so this test owns a known secret.
    await page.locator('#aff-shop-open').click();
    await page.locator('#aff-secret-create').click();
    const rotateConfirm = page.locator('#aff-rotate-confirm');
    if (await rotateConfirm.isVisible().catch(() => false)) {
      await rotateConfirm.click();
    }
    const secretCode = page.locator('#aff-secret code');
    await expect(secretCode).toBeVisible();
    const secret = (await secretCode.textContent())?.trim() || '';
    expect(secret.length).toBeGreaterThan(16);
    await page.locator('#aff-secret-close').click();

    const enabledCheckbox = page.locator('#aff-enabled');
    if (!(await enabledCheckbox.isChecked())) {
      await page.locator('label.toggle-switch', { has: enabledCheckbox }).click();
      await expect(enabledCheckbox).toBeChecked();
    }

    await logout(page);

    // 2. Partner opens Affiliate screen and verifies their referral link is live.
    await login(page, { ...DEMO_USERS.partnerGold, lang });
    await page.goto('/pages/partner/affiliate.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);

    const createLinkBtn = page.locator('#affiliate-create-link');
    const linkInput = page.locator('#affiliate-link');
    await expect(createLinkBtn.or(linkInput)).toBeVisible();
    if (await createLinkBtn.isVisible()) {
      await createLinkBtn.click();
    }
    await expect(linkInput).toBeVisible();
    const referralUrl = await linkInput.inputValue();
    const match = referralUrl.match(/\/r\/([^/?#]+)/);
    expect(match, `expected referral code in URL "${referralUrl}"`).toBeTruthy();
    const refCode = match[1];

    await logout(page);

    // 3. Deliver two signed order.paid shop webhooks with buyer_email_sha256 matching the partner
    //    so both deterministically receive the `self_referral` review flag.
    const first = await sendSignedOrderPaid(page.request, {
      secret,
      orderId: approveOrderId,
      amount: '200.00',
      ref: refCode,
      buyerEmail: DEMO_USERS.partnerGold.email,
    });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('pending');

    const second = await sendSignedOrderPaid(page.request, {
      secret,
      orderId: rejectOrderId,
      amount: '150.00',
      ref: refCode,
      buyerEmail: DEMO_USERS.partnerGold.email,
    });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('pending');

    // 4. Admin filters to "To review", verifies review reasons, approves one and rejects the other.
    await login(page, { ...DEMO_USERS.admin, lang });
    await page.goto('/pages/admin/affiliate.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);

    const statusFilter = page.locator('#aff-status-filter');
    await expect(statusFilter).toBeVisible();
    await statusFilter.selectOption('review');

    const approveRow = page.locator('#affiliate-sales tbody tr', { hasText: approveOrderId });
    const rejectRow = page.locator('#affiliate-sales tbody tr', { hasText: rejectOrderId });
    await expect(approveRow).toBeVisible();
    await expect(rejectRow).toBeVisible();
    await expect(approveRow).toContainText(t(lang, 'aff_flag_self_referral'));
    await expect(rejectRow).toContainText(t(lang, 'aff_flag_self_referral'));

    // Approve flagged order: browser confirm dialog must name the order and reason.
    let dialogSeen = false;
    page.once('dialog', async (dialog) => {
      dialogSeen = true;
      expect(dialog.message()).toContain(approveOrderId);
      await dialog.accept();
    });
    await approveRow.getByRole('button', { name: t(lang, 'aff_approve') }).click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'aff_approved_toast'));
    expect(dialogSeen).toBe(true);
    await expect(approveRow).toHaveCount(0);

    // Reject second flagged order.
    await rejectRow.getByRole('button', { name: t(lang, 'aff_reject') }).click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'aff_rejected_toast'));
    await expect(rejectRow).toHaveCount(0);

    // Verify each order appears under its final status filter.
    await statusFilter.selectOption('approved');
    await expect(page.locator('#affiliate-sales tbody tr', { hasText: approveOrderId })).toBeVisible();

    await statusFilter.selectOption('rejected');
    await expect(page.locator('#affiliate-sales tbody tr', { hasText: rejectOrderId })).toBeVisible();
  });
});
