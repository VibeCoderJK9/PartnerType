import { test, expect } from '@playwright/test';

import { sendSignedOrderPaid, sendSignedRefund } from './helpers/affiliate.mjs';
import { DEMO_USERS, login, makeValidNip, uniqueToken } from './helpers/auth.mjs';
import { projectLang, t } from './helpers/i18n.mjs';
import { ensureProduct, submitLead } from './helpers/leads.mjs';
import { money, newWindow, openLead, signedIn, visit } from './helpers/people.mjs';

const PASSWORD = DEMO_USERS.admin.password;
const SILVER = DEMO_USERS.partnerSilver;
const GOLD = DEMO_USERS.partnerGold;

/** Add a bonus of this kind once; later runs use the same one. */
async function ensureBonus(page, lang, kind, name, value) {
  const { bonuses } = await (await page.request.get('/api/bonus-defs')).json();
  if (bonuses.some((bonus) => bonus.name === name && bonus.active)) return;
  await visit(page, '/admin/settings#bonuses');
  await page.getByRole('button', { name: t(lang, 'st_add_bonus') }).click();
  await page.getByRole('radio', { name: t(lang, `st_kind_${kind}`) }).check();
  await page.locator('#bonus-name').fill(name);
  await page.locator('#bonus-value').fill(String(value));
  await page.locator('#panel-save').click();
  await expect(page.locator('#edit-panel')).toHaveCount(0);
}

// Stories played by hand before release 0.3.1. Every amount is worked out beforehand.
test.describe('Stories of a producer and its partners', () => {
  let failures;
  let lang;
  let admin;

  test.beforeEach(async ({ browser }, testInfo) => {
    failures = [];
    lang = projectLang(testInfo);
    admin = await signedIn(browser, DEMO_USERS.admin, lang, failures);
    await ensureProduct(admin);
  });

  test.afterEach(() => {
    expect(failures).toEqual([]);
  });

  test('a new partner registers, sells, and is paid the tier, the percent bonus and the cash bonus', async ({ browser }) => {
    const token = uniqueToken(`new-${lang}`);
    const name = `Marta ${token}`;
    const who = { door: 'partner', email: `${token}@office.example.test`, password: PASSWORD };
    await ensureBonus(admin, lang, 'percent', 'E2E training', 1.5);
    await ensureBonus(admin, lang, 'cash', 'E2E first sale', 300);

    const marta = await newWindow(browser, failures);
    await marta.goto('/register.html', { waitUntil: 'domcontentloaded' });
    await marta.locator('#reg-name').fill(name);
    await marta.locator('#reg-company').fill(`Office ${token}`);
    await marta.locator('#reg-email').fill(who.email);
    await marta.locator('#reg-phone').fill('600 700 800');
    await marta.locator('#reg-password').fill(PASSWORD);
    await marta.locator('#reg-password-confirm').fill(PASSWORD);
    await marta.locator('#reg-terms').check();
    await marta.locator('#register-btn').click();
    await expect(marta.locator('.success-screen')).toBeVisible();

    await visit(admin, '/admin/partners');
    const row = admin.locator('#partners-tbody tr', { hasText: name });
    await row.getByRole('button', { name: t(lang, 'ap_accept') }).click();
    await expect(row.getByRole('button', { name: t(lang, 'ap_accept') })).toHaveCount(0);

    const grant = async (action, select, label) => {
      await row.locator('input[type="checkbox"]').check();
      await admin.locator('#pbulk-action-select').selectOption(action);
      const option = admin.locator(`${select} option`, { hasText: label }).first();
      await admin.locator(select).selectOption(await option.getAttribute('value'));
      // The message about the previous change must leave the button free.
      await admin.locator('.pbulk-apply').click({ timeout: 2000 });
      await expect(admin.locator('#partner-bulk-bar')).toHaveCount(0);
    };
    const { tiers } = await (await admin.request.get('/api/tiers')).json();
    const silver = tiers.find((tier) => Number(tier.base_rate) === SILVER.tierRate * 100);
    await grant('set_tier', '#pbulk-tier-select', silver.name);
    await grant('assign_bonus', '#pbulk-bonus-select', 'E2E training');
    await grant('grant_bonus', '#pbulk-award-select', 'E2E first sale');

    await login(marta, { ...who, lang });
    const company = await submitLead(marta, token, { value: 48500 });

    // 48 500 at 6% + 1.5% = 3637.50.
    await openLead(admin, company);
    await expect(money(admin.locator('.commission-total'), 3637.5)).toBeVisible();
    await admin.locator('#lead-accept-btn').click();
    await expect(admin.locator('#lead-modal')).not.toHaveClass(/show/);

    await visit(marta, '/partner/leads');
    const { stages } = await (await marta.request.get('/api/lead-stages')).json();
    const won = stages.find((stage) => stage.active && stage.is_terminal && stage.kind === 'win');
    const card = marta.locator('.kanban-card', { hasText: company });
    await card.locator('select').selectOption(won.key);
    await card.getByRole('button', { name: t(lang, 'pt_change_stage') }).click();
    await marta.getByRole('button', { name: t(lang, 'pk_mark_as_won') }).click();
    await expect(marta.locator(`[data-stage-key="${won.key}"]`)).toContainText(company);

    await visit(admin, '/admin/commissions');
    const win = admin.locator('#wins-tbody tr', { hasText: company });
    await expect(money(win, 3637.5)).toBeVisible();
    await win.locator('input[type="checkbox"]').check();
    await admin.locator('#confirm-wins-btn').click();
    await admin.locator('#ask-yes').click();
    await expect(win).toHaveCount(0);

    // With the 300 in cash the payment is 3937.50.
    await admin.locator('[data-tab="tab-settle"]').click();
    const owed = admin.locator('#settlement-tbody tr', { hasText: name });
    await expect(money(owed, 3937.5)).toBeVisible();
    await owed.getByRole('button', { name: t(lang, 'cm_paid') }).click();
    await admin.locator('#ask-yes').click();
    await expect(owed).toHaveCount(0);

    await visit(marta, '/partner/earnings');
    await expect(money(marta.locator('#earnings-content'), 3937.5)).toBeVisible();
    await expect(money(marta.locator('#earnings-content'), 300)).toBeVisible();
  });

  test('a second partner with the same client takes second place at half the rate', async ({ browser }) => {
    const token = uniqueToken(`twice-${lang}`);
    const nip = makeValidNip(Date.now() + 5_000_000);
    const gold = await signedIn(browser, GOLD, lang, failures);
    await submitLead(gold, `${token}-a`, { value: 48500, nip });

    const silver = await signedIn(browser, SILVER, lang, failures);
    const company = await submitLead(silver, `${token}-b`, { value: 48500, nip });

    // 48 500 at half of 6% = 1455.
    const place = { position: 2, share: 50 };
    const row = silver.locator('#leads-tbody tr', { hasText: company });
    await expect(row).toContainText(t(lang, 'pt_queue_position', place));
    await expect(money(row, 1455)).toBeVisible();
    await openLead(admin, company);
    await expect(admin.locator('#lead-modal')).toContainText(t(lang, 'al_queue_position', place));
    await expect(money(admin.locator('.commission-total'), 1455)).toBeVisible();
  });

  test('a question is answered, and a rejected partner reads the reason', async ({ browser }) => {
    const token = uniqueToken(`ask-${lang}`);
    const partner = await signedIn(browser, SILVER, lang, failures);
    const asked = await submitLead(partner, `${token}-a`);
    const refused = await submitLead(partner, `${token}-b`, { nip: makeValidNip(Date.now() + 9_000_000) });

    await openLead(admin, asked);
    await admin.locator('#lead-more-info-btn').click();
    await admin.locator('#lead-more-info-note').fill(`How many rooms? ${token}`);
    await admin.locator('#lead-more-info-confirm-btn').click();
    await expect(admin.locator('#toast-container .toast').first()).toBeVisible();

    await openLead(admin, refused);
    await admin.locator('#lead-reject-btn').click();
    await admin.locator('#lead-reject-reason').fill(`Orders start at 5000. ${token}`);
    await admin.locator('#lead-reject-confirm-btn').click();
    await expect(admin.locator('#toast-container .toast').first()).toBeVisible();

    await visit(partner, '/partner/leads#registration');
    await partner.locator('#leads-tbody tr', { hasText: refused }).getByRole('button', { name: t(lang, 'pt_lead_details') }).click();
    await expect(partner.locator('.partner-detail')).toContainText(`Orders start at 5000. ${token}`);

    await visit(partner, '/partner/leads#registration');
    const row = partner.locator('#leads-tbody tr', { hasText: asked });
    await row.getByRole('button', { name: t(lang, 'pt_answer') }).click();
    await expect(partner.locator('#answer-modal')).toContainText(`How many rooms? ${token}`);
    await partner.locator('#answer-text').fill(`Forty two. ${token}`);
    await partner.getByRole('button', { name: t(lang, 'pk_answer_submit') }).click();
    await expect(row.getByRole('button', { name: t(lang, 'pt_answer') })).toHaveCount(0);

    await visit(admin, '/admin/leads');
    await admin.locator('#leads-search').fill(asked);
    await expect(admin.locator('#leads-tbody tr', { hasText: asked })).toContainText(t(lang, 'reg_status_answered'));
    await openLead(admin, asked);
    await expect(admin.locator('#lead-modal')).toContainText(`Forty two. ${token}`);
    await admin.locator('#lead-accept-btn').click();
    await visit(partner, '/partner/leads');
    await expect(partner.locator('.kanban-card', { hasText: asked })).toBeVisible();
  });

  test('a lead given to a partner is in the sale with its forecast', async ({ browser }) => {
    const token = uniqueToken(`given-${lang}`);
    const company = `E2E ${token}`;
    await visit(admin, '/admin/leads');
    await admin.getByRole('button', { name: t(lang, 'assign_lead_btn') }).click();
    const option = admin.locator('#assign-partner option', { hasText: SILVER.name });
    await admin.locator('#assign-partner').selectOption(await option.getAttribute('value'));
    await admin.locator('#assign-company').fill(company);
    await admin.locator('#assign-nip').fill(makeValidNip(Date.now() + 13_000_000));
    await admin.locator('#assign-client-name').fill('Ewa Test');
    await admin.locator('#assign-email').fill(`${token}@client.example.test`);
    await admin.locator('#assign-value').fill('20000');
    await admin.locator('#assign-product').selectOption({ index: 1 });
    await admin.locator('#assign-submit-btn').click();
    await expect(admin.locator('#assign-lead-modal')).toHaveCount(0);

    // 20 000 at 6% = 1200.
    const partner = await signedIn(browser, SILVER, lang, failures);
    await visit(partner, '/partner/leads');
    await expect(money(partner.locator('.kanban-card', { hasText: company }), 1200)).toBeVisible();
  });

  test('a refund after approval is marked, and the administrator corrects the commission', async ({ browser }) => {
    const token = uniqueToken(`refund-${lang}`);
    await visit(admin, '/admin/affiliate#settings');
    await admin.locator('#aff-shop-url').fill('https://shop.example.com');
    await admin.locator('#aff-save').click();
    await expect(admin.locator('#toast-container')).toContainText(t(lang, 'int_saved'));
    if (!(await admin.locator('#aff-enabled').isChecked())) {
      await admin.locator('label.toggle-switch', { has: admin.locator('#aff-enabled') }).click();
      await expect(admin.locator('#aff-enabled')).toBeChecked();
    }
    await admin.locator('#aff-shop-open').click();
    await admin.locator('#aff-secret-create').click();
    const code = admin.locator('#aff-secret code');
    await expect(code.or(admin.locator('#aff-rotate-confirm'))).toBeVisible();
    if (await admin.locator('#aff-rotate-confirm').isVisible()) await admin.locator('#aff-rotate-confirm').click();
    await expect(code).toBeVisible();
    const secret = (await code.textContent()).trim();

    const partner = await signedIn(browser, GOLD, lang, failures);
    await visit(partner, '/partner/affiliate');
    const link = partner.locator('#affiliate-link');
    const create = partner.locator('#affiliate-create-link');
    await expect(create.or(link)).toBeVisible();
    if (await create.isVisible()) await create.click();
    const ref = (await link.inputValue()).match(/\/r\/([^/?#]+)/)[1];

    const order = { secret, orderId: `E2E-${token}`, amount: '1000.00' };
    const paid = await sendSignedOrderPaid(admin.request, { ...order, ref, buyerEmail: `${token}@buyer.example.test` });
    expect(paid.status).toBe(200);

    const orders = async () => {
      await visit(admin, '/admin/affiliate');
      await admin.locator('#aff-status-filter').selectOption('');
      return admin.locator('#affiliate-sales tbody tr', { hasText: order.orderId });
    };
    // 1000 at 7% = 70, and after the refund 35.
    let row = await orders();
    await row.getByRole('button', { name: t(lang, 'aff_approve') }).click();
    await expect(row.getByRole('button', { name: t(lang, 'aff_approve') })).toHaveCount(0);
    await expect(money(row, 70)).toBeVisible();
    const refund = await sendSignedRefund(admin.request, { ...order, amount: '500.00' });
    expect(refund.status).toBe(200);

    // An approved commission is the administrator's to correct: the order says so.
    row = await orders();
    await expect(row).toContainText(t(lang, 'aff_partial_info'));
    await visit(admin, '/admin/leads');
    await admin.locator('#leads-search').fill(order.orderId);
    await admin.locator('#leads-tbody tr', { hasText: order.orderId }).first().click();
    await admin.locator('#modal-commission').fill('35');
    await admin.locator('#save-commission-btn').click();
    await expect(admin.locator('#toast-container')).toContainText(t(lang, 'al_commission_saved'));
    await expect(money(admin.locator('.commission-total'), 35)).toBeVisible();
  });

  test('a manager and a viewer see what their role allows', async ({ browser }) => {
    const token = uniqueToken(`team-${lang}`);
    const menu = {
      manager: { seen: ['leads', 'partners'], hidden: ['users', 'audit'] },
      observer: { seen: ['leads', 'knowledge'], hidden: ['dashboard', 'commissions', 'settings', 'users', 'audit'] },
    };
    for (const [role, { seen, hidden }] of Object.entries(menu)) {
      const email = `${role}-${token}@team.example.test`;
      await visit(admin, '/admin/users');
      await admin.locator('#invite-team-btn').click();
      await admin.locator('#invite-name').fill(`${role} ${token}`);
      await admin.locator('#invite-email').fill(email);
      await admin.locator('#invite-role').selectOption(role);
      await admin.locator('#invite-submit-btn').click();
      const invitation = new URL(await admin.locator('#invite-link').inputValue());

      const member = await newWindow(browser, failures);
      await member.goto(invitation.pathname + invitation.search, { waitUntil: 'domcontentloaded' });
      await member.locator('#setpw-password').fill(PASSWORD);
      await member.locator('#setpw-confirm').fill(PASSWORD);
      await member.locator('#setpw-submit').click();
      await expect(member.locator('#auth-form')).toBeVisible();
      await login(member, { door: 'producent', email, password: PASSWORD, lang });
      for (const slug of seen) await expect(member.locator(`nav a[href="/admin/${slug}"]`)).toBeVisible();
      for (const slug of hidden) {
        await expect(member.locator(`nav a[href="/admin/${slug}"]`)).toHaveCount(0);
        await member.goto(`/admin/${slug}`, { waitUntil: 'domcontentloaded' });
        await expect(member).not.toHaveURL(new RegExp(`/admin/${slug}`));
      }
    }
  });

  test('wrong data gets a message and the form keeps what was typed', async ({ browser }) => {
    const partner = await signedIn(browser, SILVER, lang, failures);
    await visit(partner, '/partner/new-lead');
    await expect(partner.locator('#lead-product')).toBeEnabled();
    await partner.locator('#lead-company').fill('Wrong data');
    await partner.locator('#lead-client-name').fill('Jan Test');
    await partner.locator('#lead-email').fill('jan@client.example.test');
    await partner.locator('#lead-product').selectOption({ index: 1 });
    const nip = makeValidNip(Date.now() + 17_000_000);
    const attempts = [
      { nip: '1234567890', value: '100' },
      { nip, value: '-5' },
      { nip, value: '1000000000000000' },
    ];
    for (const attempt of attempts) {
      await partner.locator('#lead-nip').fill(attempt.nip);
      await partner.locator('#lead-value').fill(attempt.value);
      await partner.locator('#submit-lead-btn').click();
      await expect(partner.locator('#new-lead-form').getByRole('alert').first()).toBeVisible();
      await expect(partner).toHaveURL(/\/partner\/new-lead/);
      await expect(partner.locator('#lead-company')).toHaveValue('Wrong data');
    }

    // Code typed as a name is shown as text.
    const company = `<img src=x onerror=alert(1)> ${uniqueToken('html')}`;
    let alerted = false;
    admin.on('dialog', (dialog) => { alerted = true; void dialog.dismiss(); });
    await submitLead(partner, uniqueToken('html'), { company, nip });
    await openLead(admin, company);
    expect(alerted).toBe(false);
  });
});
