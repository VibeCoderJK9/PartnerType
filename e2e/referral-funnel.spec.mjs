import { test, expect } from '@playwright/test';
import {
  DEMO_USERS,
  login,
  logout,
  makeValidNip,
  uniqueToken,
} from './helpers/auth.mjs';
import { projectLang, t } from './helpers/i18n.mjs';
import { ensureProduct } from './helpers/leads.mjs';

test.describe('Core referral funnel (lead -> won -> commission -> payout)', () => {
  test('partner submits lead, admin moves to won, verifies commission and settles payout', async ({ page }, testInfo) => {
    const lang = projectLang(testInfo);
    const token = uniqueToken(`funnel-${lang}`);
    const companyName = `E2E Funnel ${token}`;
    const contactName = `Jan ${token}`;
    const contactEmail = `${token}@client.example.test`;
    const nip = makeValidNip(Date.now() + (lang === 'en' ? 17 : 3));
    const dealValue = 10000;
    const expectedCommission = Math.round(dealValue * DEMO_USERS.partnerSilver.tierRate);

    // 1. Ensure at least one offered product exists (fresh demo DB starts with empty catalogue).
    await login(page, { ...DEMO_USERS.admin, lang });
    await ensureProduct(page);

    // Fetch active pipeline win stage key dynamically so stage renames never break the test.
    const stagesResp = await page.request.get('/api/lead-stages');
    expect(stagesResp.ok()).toBeTruthy();
    const stagesData = await stagesResp.json();
    const winStage = (stagesData.stages || []).find((s) => s.active && s.is_terminal && s.kind === 'win');
    expect(winStage, 'active terminal win stage must exist').toBeTruthy();

    await logout(page);

    // 2. Partner logs in and submits a new lead.
    await login(page, { ...DEMO_USERS.partnerSilver, lang });
    await page.goto('/pages/partner/new-lead.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'nav_new_lead'));

    const productSelect = page.locator('#lead-product');
    await expect(productSelect).toBeEnabled();
    await expect.poll(async () => productSelect.locator('option').count()).toBeGreaterThan(1);

    // The six fields every lead starts with are enough.
    await page.locator('#lead-client-name').fill(contactName);
    await page.locator('#lead-company').fill(companyName);
    await page.locator('#lead-email').fill(contactEmail);
    await page.locator('#lead-nip').fill(nip);
    await productSelect.selectOption({ index: 1 });
    await page.locator('#lead-value').fill(String(dealValue));

    const submitBtn = page.locator('#submit-lead-btn');
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    await expect(page.locator('#toast-container')).toContainText(t(lang, 'pt_lead_submitted'));
    await page.waitForURL(/\/pages\/partner\/leads\.html|\/partner\/leads/, { timeout: 15_000 });
    await expect(page.locator('#leads-tbody')).toContainText(companyName);

    await logout(page);

    // 3. Admin accepts the lead, advances it to won, and checks calculated commission.
    await login(page, { ...DEMO_USERS.admin, lang });
    await page.goto('/pages/admin/leads.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'leady'));

    await page.locator('#leads-search').fill(companyName);
    const leadRow = page.locator('#leads-tbody tr', { hasText: companyName }).first();
    await expect(leadRow).toBeVisible();
    await leadRow.click();

    await expect(page.locator('#modal-lead-company')).toBeVisible();
    await expect(page.locator('#modal-lead-company')).toHaveText(companyName);

    await page.locator('#lead-accept-btn').click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'al_lead_accepted'));

    // Accepting closes the detail modal; re-open the lead to advance it to the win stage.
    await expect(page.locator('#lead-modal')).not.toHaveClass(/show/);
    await leadRow.click();
    await expect(page.locator('#modal-lead-company')).toHaveText(companyName);

    const winBtn = page.locator(`#lead-advance-controls [data-advance-key="${winStage.key}"]`);
    await expect(winBtn).toBeVisible();
    await winBtn.click();
    await page.locator('#lead-win-confirm-btn').click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'al_lead_moved'));

    // Verify calculated commission (600 PLN for 6% Silver on 10,000 PLN).
    await expect(page.locator('#modal-commission-total')).toContainText(String(expectedCommission));

    // Close modal before navigating to Commissions.
    await page.locator('#lead-modal [data-close-modal="lead-modal"]').first().click();

    // 4. Admin confirms the won deal in Pending approval, then settles the payable payout.
    await page.goto('/pages/admin/commissions.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'nav_commissions'));

    const winRow = page.locator('#wins-tbody tr', { hasText: companyName }).first();
    await expect(winRow).toBeVisible();
    await expect(winRow).toContainText(String(expectedCommission));
    await winRow.locator('input[type="checkbox"]').check();

    const confirmWinsBtn = page.locator('#confirm-wins-btn');
    await expect(confirmWinsBtn).toBeVisible();
    await confirmWinsBtn.click();
    await page.locator('#ask-yes').click();
    await expect(page.locator('#toast-container')).toContainText(t(lang, 'toast_confirmed'));

    await page.locator('[data-tab="tab-settle"]').click();
    await expect(page.locator('#tab-settle')).toHaveClass(/active/);

    const partnerRow = page.locator('#settlement-tbody tr', { hasText: DEMO_USERS.partnerSilver.name }).first();
    await expect(partnerRow).toBeVisible();
    await partnerRow.getByRole('button', { name: t(lang, 'cm_paid') }).click();
    await page.locator('#ask-yes').click();

    await expect(page.locator('#toast-container')).toContainText(t(lang, 'cm_payout_recorded'));

    // Check payout record tab renders cleanly.
    await page.locator('[data-tab="tab-evidence"]').click();
    await expect(page.locator('#tab-evidence')).toHaveClass(/active/);

    await logout(page);

    // 5. Partner checks My Earnings in the active language.
    await login(page, { ...DEMO_USERS.partnerSilver, lang });
    await page.goto('/pages/partner/earnings.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.page-heading')).toHaveText(t(lang, 'nav_earnings'));
    await expect(page.locator('#earnings-content .spinner')).toHaveCount(0);
    await expect(page.locator('#earnings-content')).not.toBeEmpty();
  });
});
