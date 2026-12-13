/* ============================================================
   PARTNERTYPE — AFFILIATE SALES
   Affiliate › Sales from referrals: orders reported by the shop, with
   filters, and the administrator's decisions (approve one or the
   selected, reject, assign an order without a partner, reverse the
   unpaid commission of an order refunded after approval).
   Staff read the list; only the administrator sees the decision
   buttons, and the server refuses them from anyone else anyway.
   Orders that wait for review show their reasons, and the list can show
   only those.
   Order ids and partner names are drawn with textContent only.
   ============================================================ */

(function initAffiliateSales(global) {
  'use strict';

  const LIST_URL = '/api/affiliate/conversions';
  const STATUSES = ['pending', 'unattributed', 'approved', 'rejected', 'refunded',
    'refund_after_approval', 'reversed'];
  // A client-side filter value next to the statuses: it asks for review=1.
  const REVIEW = 'review';
  // The reason an order waits for review stays on screen long enough to be read.
  const REVIEW_TOAST_MS = 8000;
  // Each reason is a full clause, so several of them are told apart by a semicolon.
  const REASON_SEPARATOR = '; ';
  // The reason codes the server sends, with the text each one is drawn with.
  const FLAG_LABELS = {
    self_referral: 'aff_flag_self_referral',
    click_orders: 'aff_flag_click_orders',
    refund_share: 'aff_flag_refund_share',
    fast_purchase: 'aff_flag_fast_purchase',
  };
  const BADGES = {
    pending: 'badge-warning',
    unattributed: 'badge-neutral',
    approved: 'badge-success',
    rejected: 'badge-neutral',
    refunded: 'badge-neutral',
    refund_after_approval: 'badge-error',
    reversed: 'badge-neutral',
  };

  let data = null;
  let partners = null;
  let status = 'pending';
  let page = 1;
  let selected = new Set();
  let busy = false;
  let rerenderBound = false;
  let refreshSeq = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text) {
    const node = el('button', className, text);
    node.type = 'button';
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

  function ownFlags(item) {
    return Array.isArray(item.flags) ? item.flags : [];
  }

  function inheritedFlags(item) {
    return Array.isArray(item.flags_inherited) ? item.flags_inherited : [];
  }

  /** A pending order that waits for review, on its own or behind its first payment. */
  function hasReasons(item) {
    return item.status === 'pending'
      && (ownFlags(item).length > 0 || inheritedFlags(item).length > 0);
  }

  /** A pending renewal that waits for the decision on its first payment. */
  function heldByFirstPayment(item) {
    return item.status === 'pending' && Boolean(item.is_renewal)
      && inheritedFlags(item).length > 0;
  }

  /**
   * Translated labels of the codes, in the order given. A code this page does
   * not know yet reads as "Other reason", so a flagged order always shows that
   * it waits for review; each label appears once.
   */
  function reasonLabels(codes) {
    const labels = codes.map((code) => App.t(
      Object.hasOwn(FLAG_LABELS, code) ? FLAG_LABELS[code] : 'aff_flag_other'));
    return [...new Set(labels)];
  }

  function locale() {
    return App.lang === 'en' ? 'en-GB' : 'pl-PL';
  }

  function money(amount, currency) {
    if (amount === null || amount === undefined) return '—';
    const value = Number(amount);
    if (!Number.isFinite(value)) return String(amount);
    return new Intl.NumberFormat(locale(), {
      style: 'currency', currency: currency || 'PLN',
    }).format(value);
  }

  function day(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return new Intl.DateTimeFormat(locale(), {
      day: '2-digit', month: '2-digit', year: 'numeric',
    }).format(date);
  }

  // Results the server gives for an order it left as it was. It answers 200
  // for the whole request, so only these say what happened to each order.
  const NOT_DONE = {
    partner_inactive: 'aff_result_partner_inactive',
    initial_order_cancelled: 'aff_result_initial_cancelled',
    recurring_disabled: 'aff_result_recurring_disabled',
    skipped: 'aff_result_skipped',
    flagged: 'aff_result_flagged',
    held_by_first_payment: 'aff_result_held_by_first_payment',
  };

  /** Money decisions: say what the server actually did, order by order. */
  function report(body, success, done) {
    const results = Array.isArray(body?.results) ? body.results : [];
    const counts = new Map();
    for (const item of results) {
      let key = item?.result;
      // Anything unrecognised is reported as not done rather than as success.
      if (key !== done && !Object.hasOwn(NOT_DONE, key)) key = 'skipped';
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const changed = counts.get(done) || 0;
    if (changed) {
      showToast('success', App.t(success),
        results.length > 1 ? App.pluralize(changed, 'unit_order') : '');
    }
    for (const [result, key] of Object.entries(NOT_DONE)) {
      const count = counts.get(result);
      if (!count) continue;
      showToast('warning', App.t(key, { orders: App.pluralize(count, 'unit_order') }), '');
    }
  }

  async function act(request, success, done) {
    if (busy) return;
    busy = true;
    let shouldRender = true;
    try {
      const body = await request();
      if (typeof done === 'function') {
        // The change is saved at this point; a failing report must not read as a failed action.
        try {
          done(body);
        } catch {
          showToast('success', App.t(success), '');
        }
      } else if (done) report(body, success, done);
      else showToast('success', App.t(success), '');
      selected = new Set();
      shouldRender = await refresh();
    } catch (error) {
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    } finally {
      busy = false;
      if (shouldRender) render();
    }
  }

  function approve(ids) {
    return act(() => ApiClient.post(`${LIST_URL}/approve`, { ids }), 'aff_approved_toast',
      'approved');
  }

  /**
   * An order that waits for review is approved on its own, after the
   * administrator has read its own reasons in the question.
   */
  function approveFlagged(item) {
    const reasons = reasonLabels(ownFlags(item)).join(REASON_SEPARATOR);
    if (!window.confirm(App.t('aff_flag_confirm', { order: item.order_id, reasons }))) {
      return undefined;
    }
    return act(() => ApiClient.post(`${LIST_URL}/approve`,
      { ids: [item.id], confirm_flagged: true }), 'aff_approved_toast', 'approved');
  }

  function reject(ids) {
    return act(() => ApiClient.post(`${LIST_URL}/reject`, { ids }), 'aff_rejected_toast',
      'rejected');
  }

  /**
   * The administrator who assigns an order learns at once that it waits for
   * review and why. The text is built from the dictionary labels only; the
   * codes of the answer pick the labels and are never shown themselves.
   */
  function reportAssignment(body) {
    const codes = Array.isArray(body?.flags) ? body.flags : [];
    const labels = reasonLabels(codes);
    if (!labels.length) {
      showToast('success', App.t('aff_assigned_toast'), '');
      return;
    }
    const reasons = labels.join(REASON_SEPARATOR);
    showToast('warning', App.t('aff_assigned_review', { reasons }), '', REVIEW_TOAST_MS);
  }

  function assign(id, partnerId) {
    return act(() => ApiClient.post(`${LIST_URL}/${id}/assign`, { partner_id: partnerId }),
      'aff_assigned_toast', reportAssignment);
  }

  function reverse(item) {
    // Taking back a partner's commission is worth one question.
    if (!window.confirm(App.t('aff_reverse_q', { order: item.order_id }))) return undefined;
    return act(() => ApiClient.post(`${LIST_URL}/${item.id}/reverse`, {}), 'aff_reversed_toast');
  }

  function assignControl(item) {
    const wrap = el('div');
    wrap.style.cssText = 'display:flex;gap:6px;align-items:center';
    const choose = document.createElement('select');
    choose.className = 'form-input';
    choose.setAttribute('aria-label', App.t('aff_choose_partner'));
    choose.appendChild(option(App.t('aff_choose_partner'), ''));
    for (const partner of partners || []) {
      choose.appendChild(option(partner.name || partner.email || String(partner.id),
        String(partner.id)));
    }
    const go = button('btn btn-secondary btn-sm', App.t('aff_assign'));
    go.addEventListener('click', () => {
      const partnerId = Number.parseInt(choose.value, 10);
      if (partnerId > 0) assign(item.id, partnerId);
    });
    wrap.append(choose, go);
    return wrap;
  }

  /**
   * Why a pending order cannot be approved. Only a deactivated partner may be
   * reactivated: a deleted one is gone, and an erased account must never be
   * brought back to be paid.
   */
  function inactiveReason(item) {
    if (item.partner_id == null) return 'aff_partner_removed_info';
    if (item.partner_state === 'erased') return 'aff_partner_erased_info';
    return 'aff_partner_inactive_info';
  }

  function initialOrderCancelled(item) {
    return Boolean(item.is_renewal && item.initial_order_cancelled);
  }

  function recurringDisabled(item) {
    return Boolean(item.is_renewal && data && data.recurring_months === 0);
  }

  /**
   * Where the order came from, read from the server's link fields: the named
   * link, the main link, either one switched off since, or a hand assignment.
   * Attribution is read before the link because renewals of a hand-assigned
   * subscription carry the subscription's link.
   */
  function sourceLine(item) {
    if (item.partner_id == null) return null;
    if (item.attribution == null) return App.t('aff_order_by_hand');
    if (item.link_id == null) return null;
    if (item.link_name == null) {
      return App.t(item.link_revoked ? 'aff_order_main_link_off' : 'aff_default_link_name');
    }
    return App.t(item.link_revoked ? 'aff_order_link_off' : 'aff_order_link', { name: item.link_name });
  }

  /**
   * The order id with how the order came to the partner: a Link or Code badge,
   * the code that decided it, a presented code that did not count and, when a
   * code won, the partner whose link lost.
   */
  function orderCell(item) {
    const badges = [];
    if (item.is_renewal) badges.push(el('span', 'badge badge-neutral', App.t('aff_renewal_badge')));
    if (item.attribution === 'link') {
      badges.push(el('span', 'badge badge-neutral', App.t('aff_attr_link')));
    } else if (item.attribution === 'code') {
      badges.push(el('span', 'badge badge-neutral', App.t('aff_attr_code')));
    }
    const lines = [];
    const source = sourceLine(item);
    if (source) lines.push(source);
    const codeDecided = item.attribution === 'code' && Boolean(item.coupon_code);
    if (codeDecided) lines.push(App.t('aff_code_used', { code: item.coupon_code }));
    else if (item.coupon_ref) lines.push(App.t('aff_code_given', { code: item.coupon_ref }));
    if (item.link_partner_name) {
      lines.push(App.t('aff_link_overridden', { partner: item.link_partner_name }));
    }
    if (!badges.length && !lines.length) return item.order_id;
    const wrap = el('div');
    wrap.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';
    wrap.append(el('span', '', item.order_id), ...badges);
    for (const line of lines) {
      const note = el('div', 'text-xs text-tertiary', line);
      note.style.flexBasis = '100%';
      wrap.appendChild(note);
    }
    return wrap;
  }

  function actions(item) {
    const cell = el('div');
    cell.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
    if (item.status === 'refund_after_approval' && item.commission_paid) {
      cell.appendChild(el('span', 'text-xs text-tertiary', App.t('aff_paid_info')));
      return cell;
    }
    const partial = item.status === 'refund_after_approval'
      && Number(item.refunded_amount) < Number(item.amount);
    if (partial) {
      cell.appendChild(el('span', 'text-xs text-tertiary', App.t('aff_partial_info')));
      return cell;
    }
    if (!isAdmin()) return cell;
    if (item.status === 'pending' && item.partner_active === false) {
      // The server refuses to approve it; say why and leave only Reject.
      cell.appendChild(el('span', 'text-xs text-tertiary', App.t(inactiveReason(item))));
      const no = button('btn btn-secondary btn-sm', App.t('aff_reject'));
      no.addEventListener('click', () => reject([item.id]));
      cell.appendChild(no);
    } else if (item.status === 'pending' && initialOrderCancelled(item)) {
      cell.appendChild(el('span', 'text-xs text-tertiary', App.t('aff_initial_cancelled_info')));
      const no = button('btn btn-secondary btn-sm', App.t('aff_reject'));
      no.addEventListener('click', () => reject([item.id]));
      cell.appendChild(no);
    } else if (item.status === 'pending' && recurringDisabled(item)) {
      cell.appendChild(el('span', 'text-xs text-tertiary', App.t('aff_recurring_disabled_info')));
      const no = button('btn btn-secondary btn-sm', App.t('aff_reject'));
      no.addEventListener('click', () => reject([item.id]));
      cell.appendChild(no);
    } else if (item.status === 'pending') {
      const yes = button('btn btn-primary btn-sm', App.t('aff_approve'));
      // A renewal behind its first payment goes to the server as it is; the
      // answer tells the administrator to decide the first payment first.
      yes.addEventListener('click', () => (
        !heldByFirstPayment(item) && ownFlags(item).length > 0
          ? approveFlagged(item) : approve([item.id])));
      const no = button('btn btn-secondary btn-sm', App.t('aff_reject'));
      no.addEventListener('click', () => reject([item.id]));
      cell.append(yes, no);
    } else if (item.status === 'unattributed') {
      const no = button('btn btn-secondary btn-sm', App.t('aff_reject'));
      no.addEventListener('click', () => reject([item.id]));
      cell.append(assignControl(item), no);
    } else if (item.status === 'refund_after_approval') {
      const undo = button('btn btn-danger btn-sm', App.t('aff_reverse'));
      undo.addEventListener('click', () => reverse(item));
      cell.appendChild(undo);
    }
    return cell;
  }

  function checkbox(item) {
    if (!isAdmin() || item.status !== 'pending' || item.partner_active === false
      || initialOrderCancelled(item) || recurringDisabled(item) || hasReasons(item)) {
      return el('span');
    }
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selected.has(item.id);
    box.setAttribute('aria-label', App.t('aff_select_order', { order: item.order_id }));
    box.addEventListener('change', () => {
      if (box.checked) selected.add(item.id);
      else selected.delete(item.id);
      render();
    });
    return box;
  }

  function filters() {
    const bar = el('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap';
    const choose = document.createElement('select');
    choose.className = 'form-input';
    choose.id = 'aff-status-filter';
    choose.setAttribute('aria-label', App.t('aff_filter_status'));
    choose.appendChild(option(App.t('aff_status_all'), ''));
    choose.appendChild(option(App.t('aff_status_review'), REVIEW));
    for (const value of STATUSES) {
      choose.appendChild(option(App.t(`aff_status_${value}`), value));
    }
    choose.value = status;
    choose.addEventListener('change', async () => {
      status = choose.value;
      page = 1;
      selected = new Set();
      if (await refresh()) render();
    });
    bar.appendChild(choose);
    if (isAdmin() && selected.size) {
      const bulk = button('btn btn-primary btn-sm',
        App.t('aff_approve_selected', { count: selected.size }));
      bulk.id = 'aff-approve-selected';
      bulk.addEventListener('click', () => approve([...selected]));
      bar.appendChild(bulk);
    }
    return bar;
  }

  /** The status badge with one warning chip per reason under it. */
  function statusCell(item) {
    const badge = el('span', `badge ${BADGES[item.status] || 'badge-neutral'}`,
      App.t(`aff_status_${item.status}`));
    const own = reasonLabels(ownFlags(item));
    const held = item.status === 'pending' && item.is_renewal
      ? reasonLabels(inheritedFlags(item)) : [];
    if (!own.length && !held.length) return badge;
    const wrap = el('div');
    wrap.appendChild(badge);
    for (const label of [...own, ...held]) {
      const chip = el('span', 'badge badge-warning', label);
      chip.style.cssText = 'margin:4px 4px 0 0';
      wrap.appendChild(chip);
    }
    if (held.length) {
      wrap.appendChild(el('div', 'text-xs text-tertiary', App.t('aff_flag_inherited')));
    }
    return wrap;
  }

  function table(items) {
    const wrap = el('div', 'table-scroll');
    wrap.style.marginTop = '12px';
    const tbl = el('table', 'data-table');
    tbl.id = 'aff-table';
    const head = el('tr');
    for (const key of ['', 'aff_col_order', 'aff_col_date', 'aff_col_partner', 'aff_col_amount',
      'aff_col_commission', 'aff_col_status', '']) {
      head.appendChild(el('th', '', key ? App.t(key) : ''));
    }
    const thead = el('thead');
    thead.appendChild(head);
    const tbody = el('tbody');
    for (const item of items) {
      const row = el('tr');
      row.dataset.id = String(item.id);
      const amount = el('div', '', money(item.amount, item.currency));
      if (item.refunded_amount) {
        amount.appendChild(el('div', 'text-xs text-tertiary',
          App.t('aff_refunded_amount', { amount: money(item.refunded_amount, item.currency) })));
      }
      const badge = statusCell(item);
      const cells = [
        checkbox(item),
        orderCell(item),
        day(item.occurred_at),
        item.partner_name || App.t('aff_no_partner'),
        amount,
        money(item.commission, item.currency),
        badge,
        actions(item),
      ];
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
    const bar = el('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:12px';
    const pages = Math.max(1, Math.ceil((data.total || 0) / (data.per_page || 50)));
    const prev = button('btn btn-secondary btn-sm', App.t('aff_prev'));
    prev.disabled = page <= 1;
    // A selection only ever covers the orders on screen.
    prev.addEventListener('click', async () => {
      page -= 1;
      selected = new Set();
      if (await refresh()) render();
    });
    const next = button('btn btn-secondary btn-sm', App.t('aff_next'));
    next.disabled = page >= pages;
    next.addEventListener('click', async () => {
      page += 1;
      selected = new Set();
      if (await refresh()) render();
    });
    bar.append(prev, el('span', 'text-sm text-secondary',
      App.t('aff_page', { page, pages })), next);
    return bar;
  }

  function render() {
    const host = document.getElementById('affiliate-sales');
    if (!host) return;
    host.textContent = '';
    host.appendChild(filters());
    if (!data) {
      host.appendChild(el('p', 'text-sm text-tertiary', App.t('aff_load_failed')));
      return;
    }
    if (!data.items.length) {
      host.appendChild(el('p', 'text-sm text-tertiary', App.t('aff_empty')));
      return;
    }
    host.appendChild(table(data.items));
    host.appendChild(pager());
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const query = new URLSearchParams({ page: String(page) });
    if (status === REVIEW) query.set('review', '1');
    else if (status) query.set('status', status);
    try {
      const body = await ApiClient.get(`${LIST_URL}?${query}`);
      if (seq !== refreshSeq) return false;
      data = body && Array.isArray(body.items) ? body : null;
    } catch {
      if (seq !== refreshSeq) return false;
      data = null;
    }
    return true;
  }

  async function reload() {
    if (!document.getElementById('affiliate-sales')) return;
    if (!await refresh()) return;
    selected = new Set();
    render();
  }

  async function load() {
    const host = document.getElementById('affiliate-sales');
    if (!host) return;
    // A notification may link straight to one status (?status=...) or to the
    // orders to review (?status=review); only those are taken, anything else
    // opens the default view.
    const requested = new URLSearchParams(window.location.search).get('status');
    status = STATUSES.includes(requested) || requested === REVIEW ? requested : 'pending';
    page = 1;
    selected = new Set();
    const [, people] = await Promise.allSettled([refresh(), ApiClient.get('/api/partners')]);
    partners = people.status === 'fulfilled' && Array.isArray(people.value?.partners)
      ? people.value.partners : [];
    render();
    const registerRerender = App.onRerender;
    if (!rerenderBound && typeof registerRerender === 'function') {
      rerenderBound = true;
      App.onRerender(render);
    }
  }

  global.AffiliateSales = { load, reload, render };
  document.addEventListener('DOMContentLoaded', load);
})(window);
