/* ============================================================
   PARTNERTYPE — MY REFERRAL LINK (partner's Affiliate page)
   The partner's personal link to the producer's shop, with what it
   brought: clicks, purchases, pending and approved commission.
   While the producer has the programme switched off, or the summary
   cannot be read, the card stays hidden and a notice says why. A links
   panel lists every referral link with per-link results, QR downloads,
   one-way switch-off and a form to create new ones. Another panel lists
   the partner's live discount codes, each with a copy button.
   ============================================================ */

(function initPartnerAffiliate(global) {
  'use strict';

  const SUMMARY_URL = '/api/affiliate/me';
  const LINK_URL = '/api/affiliate/me/link';
  const LINKS_URL = '/api/affiliate/me/links';
  const BADGES = {
    pending: 'badge-warning',
    unattributed: 'badge-neutral',
    approved: 'badge-success',
    rejected: 'badge-neutral',
    refunded: 'badge-neutral',
    refund_after_approval: 'badge-error',
    reversed: 'badge-neutral',
  };

  let summary = null;
  let rerenderBound = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function locale() {
    return App.lang === 'en' ? 'en-GB' : 'pl-PL';
  }

  function money(amount, currency) {
    if (amount === null || amount === undefined || amount === '') return '—';
    const value = Number(amount);
    if (!Number.isFinite(value)) return '—';
    return new Intl.NumberFormat(locale(), {
      style: 'currency', currency: currency || summary.currency || 'PLN',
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

  // Badges beside the order id: a renewal, and whether a link or a code
  // brought the order. Nothing else of the item is read.
  function orderCell(item) {
    const badges = [];
    if (item.is_renewal) badges.push(App.t('aff_renewal_badge'));
    if (item.attribution === 'code') badges.push(App.t('aff_attr_code'));
    else if (item.attribution === 'link') badges.push(App.t('aff_attr_link'));
    if (badges.length === 0) return item.order_id;
    const wrap = el('div');
    wrap.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';
    wrap.appendChild(el('span', '', item.order_id));
    for (const label of badges) wrap.appendChild(el('span', 'badge badge-neutral', label));
    return wrap;
  }

  function ordersTable(orders) {
    const wrap = el('div', 'table-scroll');
    wrap.style.marginTop = '8px';
    const tbl = el('table', 'data-table');
    const head = el('tr');
    for (const key of ['aff_col_order', 'aff_col_date', 'aff_col_amount',
      'aff_col_commission', 'aff_col_status']) {
      head.appendChild(el('th', '', App.t(key)));
    }
    const thead = el('thead');
    thead.appendChild(head);
    const tbody = el('tbody');
    for (const item of orders) {
      const row = el('tr');
      const badge = el('span', `badge ${BADGES[item.status] || 'badge-neutral'}`,
        App.t(`aff_status_${item.status}`));
      const cells = [
        orderCell(item),
        day(item.occurred_at),
        money(item.amount, item.currency),
        item.commission == null ? '—' : money(item.commission, item.currency),
        badge,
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

  async function copy(text, input, toastKey = 'aff_link_copied') {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        showToast('success', App.t(toastKey), '');
        return;
      } catch {
        // Falls through to selecting the text for a manual copy.
      }
    }
    input.focus();
    input.select();
    showToast('warning', App.t('int_copy_failed'), '');
  }

  function stat(labelKey, value, id) {
    const box = el('div');
    box.appendChild(el('div', 'text-xs text-tertiary', App.t(labelKey)));
    const number = el('div', 'font-bold text-primary', value);
    number.id = id;
    box.appendChild(number);
    return box;
  }

  // The line shown in place of the card; no key clears it.
  function notice(key) {
    const node = document.getElementById('affiliate-off');
    if (!node) return;
    node.hidden = !key;
    node.textContent = key ? App.t(key) : '';
  }

  function field(id, labelText, input, hintText) {
    const group = el('div', 'form-group');
    group.style.marginTop = '12px';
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

  function qrAnchor(item, fmt, textKey) {
    const id = Number(item.id);
    const anchor = el('a', 'btn btn-secondary btn-sm', App.t(textKey));
    anchor.id = `affiliate-link-qr-${fmt}-${id}`;
    anchor.href = `/api/affiliate/links/${id}/qr?format=${fmt}`;
    anchor.setAttribute('download', `partnertype-link-${item.code}.${fmt}`);
    return anchor;
  }

  async function revokeLink(item, trigger) {
    const label = item.is_default ? App.t('aff_default_link_name') : (item.name || '');
    if (!window.confirm(App.t('aff_link_revoke_q', { name: label }))) return;
    if (trigger.disabled) return;
    trigger.disabled = true;
    try {
      await ApiClient.post(`${LINKS_URL}/${Number(item.id)}/revoke`, {});
      showToast('success', App.t('aff_link_revoked'), '');
      try {
        summary = await ApiClient.get(SUMMARY_URL);
      } catch {
        summary = null;
      }
      render();
    } catch (error) {
      trigger.disabled = false;
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    }
  }

  function linkRow(item, showRenewals) {
    const row = el('tr');
    row.dataset.id = String(item.id);
    const live = item.status === 'live';

    let urlCell;
    if (live) {
      const urlWrap = el('div', 'aff-link-url');
      const urlInput = document.createElement('input');
      urlInput.className = 'form-input aff-link-url-input';
      urlInput.readOnly = true;
      urlInput.value = item.url || '';
      urlInput.title = item.url || '';
      urlInput.setAttribute('aria-label', App.t('aff_my_link'));
      const copyBtn = el('button', 'btn btn-secondary btn-sm', App.t('int_copy'));
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => copy(urlInput.value, urlInput));
      urlWrap.append(urlInput, copyBtn);
      urlCell = urlWrap;
    } else {
      urlCell = el('span', 'text-tertiary', item.url || '—');
    }

    const statusBadge = el('span', live ? 'badge badge-success' : 'badge badge-neutral',
      App.t(live ? 'aff_link_live' : 'aff_link_off'));

    const actions = el('div', 'aff-link-actions');
    if (live) {
      actions.append(
        qrAnchor(item, 'svg', 'aff_link_qr_svg'),
        qrAnchor(item, 'png', 'aff_link_qr_png'),
      );
      if (!item.is_default) {
        const revokeBtn = el('button', 'btn btn-danger btn-sm', App.t('aff_link_revoke'));
        revokeBtn.type = 'button';
        revokeBtn.id = `affiliate-link-revoke-${Number(item.id)}`;
        revokeBtn.addEventListener('click', () => revokeLink(item, revokeBtn));
        actions.appendChild(revokeBtn);
      }
    }

    const cells = [
      item.is_default ? App.t('aff_default_link_name') : (item.name || ''),
      urlCell,
      item.landing_path || '—',
      String(item.clicks ?? 0),
      String(item.purchases ?? 0),
    ];
    if (showRenewals) cells.push(String(item.renewals ?? 0));
    cells.push(
      money(item.pending_commission),
      money(item.approved_commission),
      statusBadge,
      actions,
    );
    cells.forEach((cell, index) => {
      const td = el('td', index === 2 || (index === 1 && !live) ? 'aff-link-cell-wrap' : '');
      if (cell instanceof Node) td.appendChild(cell);
      else td.textContent = String(cell ?? '');
      row.appendChild(td);
    });
    return row;
  }

  async function createNamedLink(nameInput, pageInput, trigger) {
    if (trigger.disabled) return;
    trigger.disabled = true;
    try {
      await ApiClient.post(LINKS_URL, {
        name: nameInput.value.trim(),
        landing_path: pageInput.value.trim(),
      });
      showToast('success', App.t('aff_link_created'), '');
      try {
        summary = await ApiClient.get(SUMMARY_URL);
      } catch {
        summary = null;
      }
      render();
    } catch (error) {
      trigger.disabled = false;
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    }
  }

  function renderLinks() {
    const card = document.getElementById('affiliate-links-card');
    const host = document.getElementById('affiliate-links-body');
    if (!card || !host) return;
    host.textContent = '';
    if (!summary || !summary.enabled || !Array.isArray(summary.links)) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    host.appendChild(el('p', 'text-sm text-secondary', App.t('aff_links_hint')));

    if (summary.links.length > 0) {
      const showRenewals = (summary.recurring_months || 0) > 0
        || summary.links.some((item) => (item.renewals || 0) > 0);
      const wrap = el('div', 'table-scroll');
      wrap.style.marginTop = '12px';
      const tbl = el('table', 'data-table aff-links-table');
      const head = el('tr');
      const headers = ['aff_link_col_name', 'aff_link_col_url', 'aff_link_col_page',
        'aff_clicks', 'aff_purchases'];
      if (showRenewals) headers.push('aff_renewals');
      headers.push('aff_pending_commission', 'aff_approved_commission', 'aff_link_col_status');
      for (const key of headers) head.appendChild(el('th', '', App.t(key)));
      head.appendChild(el('th', ''));
      const thead = el('thead');
      thead.appendChild(head);
      const tbody = el('tbody');
      for (const item of summary.links) tbody.appendChild(linkRow(item, showRenewals));
      tbl.append(thead, tbody);
      wrap.appendChild(tbl);
      host.appendChild(wrap);
    }

    const formWrap = el('div');
    formWrap.style.marginTop = '16px';
    const slotsLeft = typeof summary.link_slots_left === 'number'
      ? summary.link_slots_left : null;
    const limitFull = slotsLeft !== null && slotsLeft <= 0;
    if (slotsLeft !== null) {
      formWrap.appendChild(el('p', 'text-sm text-secondary', limitFull
        ? App.t('aff_link_limit_full', { max: summary.max_links ?? 0 })
        : App.t('aff_link_slots', { count: slotsLeft })));
    }
    const nameInput = textInput(60);
    const pageInput = textInput(300);
    const createBtn = el('button', 'btn btn-primary btn-sm', App.t('aff_link_create'));
    createBtn.type = 'button';
    createBtn.id = 'affiliate-link-create';
    createBtn.style.marginTop = '12px';
    nameInput.disabled = limitFull;
    pageInput.disabled = limitFull;
    createBtn.disabled = limitFull;
    createBtn.addEventListener('click', () => createNamedLink(nameInput, pageInput, createBtn));
    formWrap.append(
      field('affiliate-link-name', App.t('aff_link_name_label'), nameInput,
        App.t('aff_link_name_hint')),
      field('affiliate-link-page', App.t('aff_link_page_label'), pageInput,
        App.t('aff_link_page_hint')),
      createBtn,
    );
    host.appendChild(formWrap);
  }

  // The partner's live discount codes, each with a copy button. The panel
  // stays hidden unless the programme is on and at least one code is live.
  function renderCodes() {
    const card = document.getElementById('affiliate-codes-card');
    const host = document.getElementById('affiliate-codes-body');
    if (!card || !host) return;
    host.textContent = '';
    const codes = summary && summary.enabled ? summary.coupons : null;
    if (!Array.isArray(codes) || codes.length === 0) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    host.appendChild(el('p', 'text-sm text-secondary', App.t('aff_codes_hint')));
    for (const item of codes) {
      const row = el('div');
      row.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:8px';
      const input = document.createElement('input');
      input.className = 'form-input';
      input.id = `affiliate-code-${item.id}`;
      input.readOnly = true;
      input.value = item.code;
      input.setAttribute('aria-label', App.t('aff_my_codes'));
      const button = el('button', 'btn btn-secondary btn-sm', App.t('int_copy'));
      button.type = 'button';
      button.id = `affiliate-code-copy-${item.id}`;
      button.addEventListener('click', () => copy(input.value, input, 'aff_code_copied'));
      row.append(input, button);
      host.appendChild(row);
    }
  }

  async function createLink(trigger) {
    trigger.disabled = true;
    try {
      summary = await ApiClient.post(LINK_URL, {});
    } catch (error) {
      showToast('error', App.t('aff_action_failed'), error?.message || '');
    }
    render();
  }

  // The tiles and the recent orders. The clicks tile belongs to a link, so
  // a partner without one sees the other tiles only.
  function results(host, withClicks) {
    const stats = el('div');
    stats.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));'
      + 'gap:12px;margin-top:16px';
    if (withClicks) stats.appendChild(stat('aff_clicks', String(summary.clicks ?? 0), 'affiliate-clicks'));
    stats.append(
      stat('aff_purchases', String(summary.purchases ?? 0), 'affiliate-purchases'),
      stat('aff_pending_commission', money(summary.pending_commission), 'affiliate-pending'),
      stat('aff_approved_commission', money(summary.approved_commission), 'affiliate-approved'),
    );
    if ((summary.renewals || 0) > 0 || (summary.recurring_months || 0) > 0) {
      stats.appendChild(stat('aff_renewals', String(summary.renewals ?? 0), 'affiliate-renewals'));
    }
    host.appendChild(stats);
    if (Array.isArray(summary.orders) && summary.orders.length > 0) {
      const heading = el('div', 'text-xs text-tertiary', App.t('aff_recent_orders'));
      heading.style.marginTop = '16px';
      host.append(heading, ordersTable(summary.orders));
    }
  }

  function render() {
    const card = document.getElementById('affiliate-card');
    const host = document.getElementById('affiliate-card-body');
    if (!card || !host) return;
    renderLinks();
    renderCodes();
    if (!summary || !summary.enabled) {
      card.hidden = true;
      notice(summary ? 'aff_partner_off' : 'aff_partner_failed');
      return;
    }
    notice(null);
    card.hidden = false;
    host.textContent = '';
    const hasAnyLink = Array.isArray(summary.links) && summary.links.length > 0;
    if (!summary.link) {
      host.appendChild(el('p', 'text-sm text-secondary',
        App.t(hasAnyLink ? 'aff_main_link_hint' : 'aff_no_link_yet')));
      const create = el('button', 'btn btn-primary btn-sm', App.t('aff_create_link'));
      create.type = 'button';
      create.id = 'affiliate-create-link';
      create.addEventListener('click', () => createLink(create));
      host.appendChild(create);
      // Overall results show whenever the partner has named links, clicks or orders.
      if (hasAnyLink || (summary.clicks || 0) > 0 || (summary.purchases || 0) > 0
        || (Array.isArray(summary.orders) && summary.orders.length > 0)) {
        results(host, hasAnyLink || (summary.clicks || 0) > 0);
      }
      return;
    }
    host.appendChild(el('p', 'text-sm text-secondary', App.t('aff_link_hint')));
    const row = el('div');
    row.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:8px';
    const input = document.createElement('input');
    input.className = 'form-input';
    input.id = 'affiliate-link';
    input.readOnly = true;
    input.value = summary.link.url;
    input.setAttribute('aria-label', App.t('aff_my_link'));
    const button = el('button', 'btn btn-secondary btn-sm', App.t('int_copy'));
    button.type = 'button';
    button.id = 'affiliate-copy';
    button.addEventListener('click', () => copy(input.value, input));
    row.append(input, button);
    host.appendChild(row);
    results(host, true);
  }

  async function load() {
    if (!document.getElementById('affiliate-card')) return;
    try {
      summary = await ApiClient.get(SUMMARY_URL);
    } catch {
      summary = null;
    }
    render();
    const registerRerender = App.onRerender;
    if (!rerenderBound && typeof registerRerender === 'function') {
      rerenderBound = true;
      App.onRerender(render);
    }
  }

  global.PartnerAffiliate = { load, render };
  document.addEventListener('DOMContentLoaded', load);
})(window);
