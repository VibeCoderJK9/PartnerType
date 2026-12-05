/* ============================================================
   PARTNERTYPE — AFFILIATE PARTNER LINKS
   Affiliate › Partner links: every partner's referral links and
   their results, with the form that creates a named link for a
   partner. Staff read the list; only the administrator creates
   links and switches named links off, and the server refuses
   anyone else anyway.
   Partner names, link names and shop pages are drawn with
   textContent or as form values only.
   ============================================================ */

(function initAffiliateLinks(global) {
  'use strict';

  const LINKS_URL = '/api/affiliate/links';
  const PARTNERS_URL = '/api/partners';

  let data = null;
  let partners = [];
  let partnerFilter = '';
  let statusFilter = '';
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

  function money(amount, currency) {
    if (amount === null || amount === undefined || amount === '') return '—';
    const value = Number(amount);
    if (!Number.isFinite(value)) return '—';
    return new Intl.NumberFormat(locale(), {
      style: 'currency', currency: currency || (data && data.currency) || 'PLN',
    }).format(value);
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

  function linkLabel(item) {
    return item.is_default ? App.t('aff_default_link_name') : (item.name || '');
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const fetchPage = async () => {
      const query = new URLSearchParams();
      if (partnerFilter) query.set('partner_id', partnerFilter);
      if (statusFilter) query.set('status', statusFilter);
      query.set('page', String(page));
      return ApiClient.get(`${LINKS_URL}?${query}`);
    };
    try {
      let body = await fetchPage();
      if (seq !== refreshSeq) return false;
      if (body && Array.isArray(body.items) && body.items.length === 0
        && page > 1 && (body.total || 0) > 0) {
        page = Math.max(1, Math.ceil(body.total / (body.per_page || 50)));
        body = await fetchPage();
        if (seq !== refreshSeq) return false;
      }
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
    const name = inputs.name.value.trim();
    const landingPath = inputs.page.value.trim();
    if (!(partnerId > 0) || !name) return;
    busy = true;
    let shouldRender = false;
    try {
      await ApiClient.post(LINKS_URL, {
        partner_id: partnerId,
        name,
        landing_path: landingPath,
      });
      showToast('success', App.t('aff_link_created'), '');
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
    if (!window.confirm(App.t('aff_link_revoke_q', { name: linkLabel(item) }))) return;
    if (busy) return;
    busy = true;
    let shouldRender = false;
    try {
      await ApiClient.post(`${LINKS_URL}/${Number(item.id)}/revoke`, {});
      showToast('success', App.t('aff_link_revoked'), '');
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
    const name = textInput(60);
    const pageInput = textInput(300);
    const add = button('btn btn-primary btn-sm', App.t('aff_link_create'), 'aff-link-create');
    add.style.marginTop = '8px';
    const inputs = { partner, name, page: pageInput };
    add.addEventListener('click', () => create(inputs));
    const choose = field('aff-link-partner', App.t('aff_link_col_partner'), partner);
    choose.style.marginTop = '0';
    wrap.append(
      choose,
      field('aff-link-name', App.t('aff_link_name_label'), name, App.t('aff_link_name_hint')),
      field('aff-link-page', App.t('aff_link_page_label'), pageInput, App.t('aff_link_page_hint')),
      add,
    );
    return wrap;
  }

  function filters() {
    const bar = el('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px';
    const byPartner = document.createElement('select');
    byPartner.className = 'form-input';
    byPartner.id = 'aff-links-filter-partner';
    byPartner.setAttribute('aria-label', App.t('aff_link_col_partner'));
    byPartner.appendChild(option(App.t('all_partners'), ''));
    for (const item of partners) {
      byPartner.appendChild(option(item.name || item.email || String(item.id), String(item.id)));
    }
    byPartner.value = partnerFilter;
    byPartner.addEventListener('change', async () => {
      partnerFilter = byPartner.value;
      page = 1;
      if (await refresh()) render();
    });

    const byStatus = document.createElement('select');
    byStatus.className = 'form-input';
    byStatus.id = 'aff-links-filter-status';
    byStatus.setAttribute('aria-label', App.t('aff_filter_status'));
    byStatus.append(
      option(App.t('aff_links_filter_all'), ''),
      option(App.t('aff_link_live'), 'live'),
      option(App.t('aff_link_off'), 'revoked'),
    );
    byStatus.value = statusFilter;
    byStatus.addEventListener('change', async () => {
      statusFilter = byStatus.value;
      page = 1;
      if (await refresh()) render();
    });
    bar.append(byPartner, byStatus);
    return bar;
  }

  function qrAnchor(item, fmt, textKey) {
    const id = Number(item.id);
    const anchor = el('a', 'btn btn-secondary btn-sm', App.t(textKey));
    anchor.id = `aff-link-qr-${fmt}-${id}`;
    anchor.href = `${LINKS_URL}/${id}/qr?format=${fmt}`;
    anchor.setAttribute('download', `partnertype-link-${item.code || id}.${fmt}`);
    return anchor;
  }

  function partnerCell(item) {
    const name = item.partner_name || App.t('aff_no_partner');
    if (item.status !== 'live' || item.partner_active !== false) return name;
    const wrap = el('div');
    wrap.append(
      el('div', '', name),
      el('div', 'text-xs text-tertiary', App.t('aff_link_partner_inactive')),
    );
    return wrap;
  }

  function actions(item, admin) {
    const cell = el('div', 'aff-link-actions');
    if (item.status !== 'live') return cell;
    cell.append(
      qrAnchor(item, 'svg', 'aff_link_qr_svg'),
      qrAnchor(item, 'png', 'aff_link_qr_png'),
    );
    if (admin && !item.is_default) {
      const off = button('btn btn-danger btn-sm', App.t('aff_link_revoke'),
        `aff-link-revoke-${Number(item.id)}`);
      off.addEventListener('click', () => revoke(item));
      cell.appendChild(off);
    }
    return cell;
  }

  function table(items) {
    const admin = isAdmin();
    const wrap = el('div', 'table-scroll');
    const tbl = el('table', 'data-table aff-links-table');
    tbl.id = 'aff-links-table';
    const head = el('tr');
    const keys = [
      'aff_link_col_partner', 'aff_link_col_name', 'aff_link_col_url', 'aff_link_col_page',
      'aff_clicks', 'aff_purchases', 'aff_renewals',
      'aff_pending_commission', 'aff_approved_commission', 'aff_link_col_status',
    ];
    for (const key of keys) head.appendChild(el('th', '', App.t(key)));
    head.appendChild(el('th', ''));
    const thead = el('thead');
    thead.appendChild(head);
    const tbody = el('tbody');
    for (const item of items) {
      const row = el('tr');
      row.dataset.id = String(item.id);
      const live = item.status === 'live';
      const badge = el('span', live ? 'badge badge-success' : 'badge badge-neutral',
        App.t(live ? 'aff_link_live' : 'aff_link_off'));
      const cells = [
        partnerCell(item),
        linkLabel(item),
        item.url || '—',
        item.landing_path || '—',
        String(item.clicks ?? 0),
        String(item.purchases ?? 0),
        String(item.renewals ?? 0),
        money(item.pending_commission, item.currency),
        money(item.approved_commission, item.currency),
        badge,
        actions(item, admin),
      ];
      cells.forEach((cell, index) => {
        const td = el('td', index === 2 || index === 3 ? 'aff-link-cell-wrap' : '');
        if (cell instanceof Node) td.appendChild(cell);
        else td.textContent = String(cell ?? '');
        row.appendChild(td);
      });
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
    const prev = button('btn btn-secondary btn-sm', App.t('aff_prev'), 'aff-links-prev');
    prev.disabled = page <= 1;
    prev.addEventListener('click', move(-1));
    const next = button('btn btn-secondary btn-sm', App.t('aff_next'), 'aff-links-next');
    next.disabled = page >= pages;
    next.addEventListener('click', move(1));
    bar.append(prev, el('span', 'text-sm text-secondary',
      App.t('aff_page', { page, pages })), next);
    return bar;
  }

  function render() {
    const host = document.getElementById('affiliate-links');
    if (!host) return;
    host.textContent = '';
    const root = el('div', 'panel');
    const header = el('div', 'panel-header');
    header.appendChild(el('div', 'panel-title', App.t('aff_links_admin_title')));
    const body = el('div', 'panel-body');
    root.append(header, body);
    body.appendChild(el('div', 'form-hint', App.t('aff_links_admin_intro')));
    body.lastChild.style.margin = '0 0 16px';
    if (isAdmin()) body.appendChild(form());
    body.appendChild(filters());
    if (!data) {
      body.appendChild(el('p', 'text-sm text-tertiary', App.t('aff_links_load_failed')));
    } else if (!data.items.length) {
      const hasFilter = Boolean(partnerFilter || statusFilter);
      body.appendChild(el('p', 'text-sm text-tertiary',
        App.t(hasFilter ? 'aff_links_empty_filtered' : 'aff_links_empty')));
    } else {
      body.appendChild(table(data.items));
      const bar = pager();
      if (bar) body.appendChild(bar);
    }
    host.appendChild(root);
  }

  async function load() {
    const host = document.getElementById('affiliate-links');
    if (!host) return;
    partnerFilter = '';
    statusFilter = '';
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

  global.AffiliateLinks = { load, render };
  document.addEventListener('DOMContentLoaded', load);
})(window);
