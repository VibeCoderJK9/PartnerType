/* ============================================================
   PARTNERTYPE — AFFILIATE DISCOUNT CODES
   Affiliate › Discount codes: the codes assigned to partners, with
   the form that assigns a new one. A sale made with a partner's
   discount code counts for that partner.
   Staff read the list; only the administrator assigns and revokes codes,
   and the server refuses anyone else anyway. A revoked code keeps its
   text reserved, so a row offers no edit, delete or undo.
   Codes, partner names and Stripe ids are drawn with textContent or
   as form values only.
   ============================================================ */

(function initAffiliateCodes(global) {
  'use strict';

  const CODES_URL = '/api/affiliate/coupons';
  const PARTNERS_URL = '/api/partners';

  let data = null;
  let partners = [];
  let page = 1;
  let busy = false;
  let rerenderBound = false;
  let refreshSeq = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, id) {
    const node = el('button', className, text);
    node.type = 'button';
    if (id) node.id = id;
    return node;
  }

  function option(text, value) {
    const node = el('option', '', text);
    node.value = value;
    return node;
  }

  function isAdmin() {
    try {
      return JSON.parse(sessionStorage.getItem('ph_session') || '{}').role === 'admin';
    } catch {
      return false;
    }
  }

  function locale() {
    return App.lang === 'en' ? 'en-GB' : 'pl-PL';
  }

  function day(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return new Intl.DateTimeFormat(locale(), {
      day: '2-digit', month: '2-digit', year: 'numeric',
    }).format(date);
  }

  function field(id, labelText, input, hintText) {
    const group = el('div', 'form-group');
    group.style.marginTop = '16px';
    const label = el('label', 'form-label', labelText);
    label.htmlFor = id;
    input.id = id;
    group.append(label, input);
    if (hintText) group.appendChild(el('div', 'form-hint', hintText));
    return group;
  }

  function textInput(maxLength) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input';
    input.autocomplete = 'off';
    if (maxLength) input.maxLength = maxLength;
    return input;
  }

  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const body = await ApiClient.get(`${CODES_URL}?page=${page}`);
      if (seq !== refreshSeq) return false;
      data = body && Array.isArray(body.items) ? body : null;
    } catch {
      if (seq !== refreshSeq) return false;
      data = null;
    }
    return true;
  }

  async function create(inputs) {
    if (busy) return;
    const partnerId = Number.parseInt(inputs.partner.value, 10);
    const code = inputs.code.value.trim();
    const promotion = inputs.promo.value.trim();
    if (!(partnerId > 0) || !code) return;
    busy = true;
    let shouldRender = false;
    try {
      await ApiClient.post(CODES_URL, {
        partner_id: partnerId,
        code,
        stripe_promotion_code_id: promotion || null,
      });
      showToast('success', App.t('aff_code_added'), '');
      page = 1;
      shouldRender = await refresh();
    } catch (error) {
      // The typed values stay in the form so the administrator can correct them.
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    } finally {
      busy = false;
      if (shouldRender) render();
    }
  }

  async function revoke(item) {
    // Withdrawing a partner's code is worth one question that names the effect.
    if (!window.confirm(App.t('aff_code_revoke_q', { code: item.code }))) return;
    if (busy) return;
    busy = true;
    let shouldRender = true;
    try {
      await ApiClient.post(`${CODES_URL}/${item.id}/revoke`, {});
      showToast('success', App.t('aff_code_revoked'), '');
      shouldRender = await refresh();
    } catch (error) {
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    } finally {
      busy = false;
      if (shouldRender) render();
    }
  }

  function form() {
    const wrap = el('div');
    wrap.style.marginBottom = '16px';
    const partner = document.createElement('select');
    partner.className = 'form-input';
    partner.appendChild(option(App.t('aff_choose_partner'), ''));
    for (const item of partners) {
      partner.appendChild(option(item.name || item.email || String(item.id), String(item.id)));
    }
    const code = textInput(40);
    const promo = textInput(80);
    const add = button('btn btn-primary btn-sm', App.t('aff_code_add'), 'aff-code-add');
    add.style.marginTop = '8px';
    const inputs = { partner, code, promo };
    add.addEventListener('click', () => create(inputs));
    const choose = field('aff-code-partner', App.t('aff_col_partner'), partner);
    choose.style.marginTop = '0';
    wrap.append(
      choose,
      field('aff-code-text', App.t('aff_code_label'), code, App.t('aff_code_hint')),
      field('aff-code-promo', App.t('aff_code_promo_label'), promo, App.t('aff_code_promo_hint')),
      add,
    );
    return wrap;
  }

  function partnerCell(item) {
    const name = item.partner_name || App.t('aff_no_partner');
    if (item.status !== 'live' || item.partner_active !== false) return name;
    // An inactive partner's code is ignored: a live referral link decides the
    // order, and an order with only the code waits to be assigned by hand.
    const wrap = el('div');
    wrap.append(
      el('div', '', name),
      el('div', 'text-xs text-tertiary', App.t('aff_code_partner_inactive')),
    );
    return wrap;
  }

  function actions(item) {
    const cell = el('div');
    if (item.status !== 'live') return cell;
    const undo = button('btn btn-danger btn-sm', App.t('aff_code_revoke'));
    undo.addEventListener('click', () => revoke(item));
    cell.appendChild(undo);
    return cell;
  }

  function table(items) {
    const admin = isAdmin();
    const wrap = el('div', 'table-scroll');
    const tbl = el('table', 'data-table');
    tbl.id = 'aff-codes-table';
    const head = el('tr');
    const keys = ['aff_col_code', 'aff_col_partner', 'aff_col_stripe_id', 'aff_col_created',
      'aff_col_status'];
    for (const key of keys) head.appendChild(el('th', '', App.t(key)));
    if (admin) head.appendChild(el('th', ''));
    const thead = el('thead');
    thead.appendChild(head);
    const tbody = el('tbody');
    for (const item of items) {
      const row = el('tr');
      row.dataset.id = String(item.id);
      const live = item.status === 'live';
      const badge = el('span', live ? 'badge badge-success' : 'badge badge-neutral',
        App.t(live ? 'aff_code_status_live' : 'aff_code_status_revoked'));
      const cells = [
        item.code,
        partnerCell(item),
        item.stripe_promotion_code_id || '—',
        day(item.created_at),
        badge,
      ];
      if (admin) cells.push(actions(item));
      for (const cell of cells) {
        const td = el('td');
        if (cell instanceof Node) td.appendChild(cell);
        else td.textContent = String(cell ?? '');
        row.appendChild(td);
      }
      tbody.appendChild(row);
    }
    tbl.append(thead, tbody);
    wrap.appendChild(tbl);
    return wrap;
  }

  function pager() {
    const pages = Math.max(1, Math.ceil((data.total || 0) / (data.per_page || 50)));
    if (pages <= 1) return null;
    const bar = el('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:12px';
    const move = (step) => async () => {
      page += step;
      if (await refresh()) render();
    };
    const prev = button('btn btn-secondary btn-sm', App.t('aff_prev'), 'aff-codes-prev');
    prev.disabled = page <= 1;
    prev.addEventListener('click', move(-1));
    const next = button('btn btn-secondary btn-sm', App.t('aff_next'), 'aff-codes-next');
    next.disabled = page >= pages;
    next.addEventListener('click', move(1));
    bar.append(prev, el('span', 'text-sm text-secondary',
      App.t('aff_page', { page, pages })), next);
    return bar;
  }

  function render() {
    const host = document.getElementById('affiliate-codes');
    if (!host) return;
    host.textContent = '';
    const root = el('div', 'panel');
    const header = el('div', 'panel-header');
    header.appendChild(el('div', 'panel-title', App.t('aff_codes_title')));
    const body = el('div', 'panel-body');
    root.append(header, body);
    body.appendChild(el('div', 'form-hint', App.t('aff_codes_intro')));
    body.lastChild.style.margin = '0 0 16px';
    if (isAdmin()) body.appendChild(form());
    if (!data) {
      body.appendChild(el('p', 'text-sm text-tertiary', App.t('aff_codes_load_failed')));
    } else if (!data.items.length) {
      body.appendChild(el('p', 'text-sm text-tertiary', App.t('aff_codes_empty')));
    } else {
      body.appendChild(table(data.items));
      const bar = pager();
      if (bar) body.appendChild(bar);
    }
    host.appendChild(root);
  }

  async function load() {
    const host = document.getElementById('affiliate-codes');
    if (!host) return;
    page = 1;
    const [, people] = await Promise.allSettled([refresh(), ApiClient.get(PARTNERS_URL)]);
    partners = people.status === 'fulfilled' && Array.isArray(people.value?.partners)
      ? people.value.partners : [];
    render();
    const registerRerender = App.onRerender;
    if (!rerenderBound && typeof registerRerender === 'function') {
      rerenderBound = true;
      App.onRerender(render);
    }
  }

  global.AffiliateCodes = { load, render };
  document.addEventListener('DOMContentLoaded', load);
})(window);
