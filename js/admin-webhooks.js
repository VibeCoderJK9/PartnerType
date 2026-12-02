/* ============================================================
   PARTNERTYPE — ADMIN WEBHOOKS CONTROLLER
   Settings › Integrations › Webhooks.
   Administrator only: the panel draws nothing when GET /api/webhooks
   fails (for example 403 for any other role).
   Addresses, descriptions and server strings may come from outside
   sources, so every node is built with createElement and textContent.
   A newly created or replaced signing secret lives only in a closure
   variable until the administrator presses Done; it is never placed
   in an attribute, browser storage or a later screen.
   ============================================================ */

(function initAdminWebhooks(global) {
  'use strict';

  const LIST_URL = '/api/webhooks';
  const DEFAULT_EVENTS = [
    'lead.created',
    'lead.stage_changed',
    'lead.won',
    'lead.lost',
    'affiliate.conversion_created',
    'affiliate.conversion_approved',
    'affiliate.conversion_reversed',
    'payout.paid',
    'partner.activated',
  ];
  const ERROR_CODES = new Set([
    'invalid_url',
    'dns',
    'blocked_address',
    'connect',
    'tls',
    'timeout',
    'redirect',
    'http_status',
    'bad_response',
    'secret_unreadable',
    'queue_full',
    'endpoint_disabled',
  ]);

  let loaded = false;
  let endpoints = [];
  let eventOrder = DEFAULT_EVENTS.slice();
  let maxEndpoints = 10;
  let freshSecret = null;
  let formState = null;
  let rerenderBound = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, id, iconName) {
    const node = el('button', className);
    node.type = 'button';
    if (id) node.id = id;
    if (iconName && global.Icons && typeof global.Icons.el === 'function') {
      const svg = global.Icons.el(iconName, { size: 14 });
      if (svg) {
        node.style.display = 'inline-flex';
        node.style.alignItems = 'center';
        node.style.gap = '6px';
        node.appendChild(svg);
      }
    }
    node.appendChild(document.createTextNode(text));
    return node;
  }

  function panel(title, actionNode) {
    const root = el('div', 'panel');
    const header = el('div', 'panel-header');
    const titleWrap = el('div', 'panel-title');
    if (global.Icons && typeof global.Icons.el === 'function') {
      const svg = global.Icons.el('link', { size: 16 });
      if (svg) {
        titleWrap.style.display = 'inline-flex';
        titleWrap.style.alignItems = 'center';
        titleWrap.style.gap = '8px';
        titleWrap.appendChild(svg);
      }
    }
    titleWrap.appendChild(document.createTextNode(title));
    header.appendChild(titleWrap);
    if (actionNode) header.appendChild(actionNode);
    const body = el('div', 'panel-body');
    root.append(header, body);
    return { root, body };
  }

  function callout(warning) {
    const node = el('div', 'text-sm');
    node.style.cssText = 'margin-top:16px;padding:12px 14px;border-radius:var(--radius-md);'
      + `background:var(${warning ? '--warning-bg' : '--bg-elevated'});`
      + 'border:1px solid var(--border-subtle);color:var(--text-primary)';
    return node;
  }

  function locale() {
    return App.lang === 'en' ? 'en-GB' : 'pl-PL';
  }

  function parseDate(iso) {
    if (typeof Ui !== 'undefined' && Ui && typeof Ui.parseServerDate === 'function') {
      return Ui.parseServerDate(iso);
    }
    return new Date(iso);
  }

  function formatDateTime(iso) {
    if (!iso) return App.t('wh_waiting');
    const date = parseDate(String(iso));
    if (Number.isNaN(date.getTime())) return String(iso);
    return new Intl.DateTimeFormat(locale(), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  function eventLabel(type) {
    const key = `wh_event_${String(type || '').replace(/\./g, '_')}`;
    const translated = App.t(key);
    return translated === key ? String(type || '') : translated;
  }

  function errorText(code) {
    if (typeof code === 'string' && ERROR_CODES.has(code)) {
      return App.t(`wh_error_${code}`);
    }
    return String(code || App.t('wh_save_failed'));
  }

  function apiErrorText(error) {
    if (error && typeof error.code === 'string' && ERROR_CODES.has(error.code)) {
      return App.t(`wh_error_${error.code}`);
    }
    if (error && typeof error.message === 'string' && error.message) {
      return error.message;
    }
    return App.t('wh_save_failed');
  }

  async function copyText(text, fallbackNode) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        showToast('success', App.t('int_copied'), '');
        return;
      } catch {
        // Falls through to the manual selection fallback below.
      }
    }
    if (fallbackNode && typeof fallbackNode.select === 'function') {
      fallbackNode.focus();
      fallbackNode.select();
    } else if (fallbackNode && typeof document.createRange === 'function' && global.getSelection) {
      const range = document.createRange();
      range.selectNodeContents(fallbackNode);
      const selection = global.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    showToast('warning', App.t('int_copy_failed'), '');
  }

  function applyListData(data) {
    endpoints = Array.isArray(data?.endpoints) ? data.endpoints : [];
    eventOrder = Array.isArray(data?.events) && data.events.length
      ? data.events.slice()
      : DEFAULT_EVENTS.slice();
    const limit = Number(data?.max_endpoints);
    maxEndpoints = Number.isFinite(limit) && limit > 0 ? limit : 10;
  }

  async function refreshList() {
    const data = await ApiClient.get(LIST_URL);
    applyListData(data);
  }

  function openCreateForm() {
    formState = {
      mode: 'create',
      id: null,
      url: '',
      description: '',
      events: new Set(),
      urlError: '',
      descriptionError: '',
      eventsError: '',
      formError: '',
      saving: false,
    };
    render();
  }

  function renderSecret(body) {
    if (!freshSecret) return;
    const secretBox = callout(true);
    secretBox.id = 'wh-secret-box';
    secretBox.appendChild(el('p', 'font-medium', App.t('wh_secret_title')));
    const hint = el('p', 'text-xs text-secondary', App.t('wh_secret_hint'));
    hint.style.marginTop = '4px';
    secretBox.appendChild(hint);

    const code = el('code', '', freshSecret);
    code.id = 'wh-secret-value';
    code.style.cssText = 'display:block;margin-top:8px;padding:8px 10px;'
      + 'border-radius:var(--radius-sm);background:var(--bg-surface);'
      + 'border:1px solid var(--border-subtle);user-select:all;'
      + 'overflow-wrap:anywhere;font-family:var(--font-mono,monospace)';
    secretBox.appendChild(code);

    const actions = el('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px';
    const copy = button('btn btn-primary btn-sm', App.t('wh_copy'), 'wh-secret-copy');
    const done = button('btn btn-secondary btn-sm', App.t('wh_done'), 'wh-secret-done', 'check');
    copy.addEventListener('click', () => {
      if (freshSecret) copyText(freshSecret, code);
    });
    done.addEventListener('click', () => {
      freshSecret = null;
      render();
    });
    actions.append(copy, done);
    secretBox.appendChild(actions);
    body.appendChild(secretBox);
  }

  function errorSlot(id, message) {
    const slot = el('div', 'text-sm text-error', message || '');
    slot.id = id;
    slot.setAttribute('role', 'alert');
    slot.style.marginTop = '4px';
    return slot;
  }

  function renderForm(body) {
    if (!formState) return;
    const state = formState;
    const wrap = callout(false);
    wrap.id = 'wh-form';
    wrap.appendChild(el('div', 'font-medium text-primary', App.t('wh_add')));

    const urlGroup = el('div', 'form-group');
    urlGroup.style.marginTop = '12px';
    const urlLabel = el('label', 'form-label', App.t('wh_address'));
    urlLabel.htmlFor = 'wh-url';
    const urlInput = document.createElement('input');
    urlInput.type = 'url';
    urlInput.className = 'form-input';
    urlInput.id = 'wh-url';
    urlInput.maxLength = 500;
    urlInput.autocomplete = 'off';
    urlInput.placeholder = 'https://hooks.example.com/partnertype';
    urlInput.value = state.url;
    urlInput.addEventListener('input', () => {
      state.url = urlInput.value;
    });
    const urlErrorEl = errorSlot('wh-url-error', state.urlError);
    urlGroup.append(urlLabel, urlInput, el('div', 'form-hint', App.t('wh_address_hint')), urlErrorEl);
    wrap.appendChild(urlGroup);

    const descGroup = el('div', 'form-group');
    descGroup.style.marginTop = '12px';
    const descLabel = el('label', 'form-label', App.t('wh_description'));
    descLabel.htmlFor = 'wh-description';
    const descInput = document.createElement('input');
    descInput.type = 'text';
    descInput.className = 'form-input';
    descInput.id = 'wh-description';
    descInput.maxLength = 100;
    descInput.autocomplete = 'off';
    descInput.value = state.description;
    descInput.addEventListener('input', () => {
      state.description = descInput.value;
    });
    const descErrorEl = errorSlot('wh-description-error', state.descriptionError);
    descGroup.append(
      descLabel,
      descInput,
      el('div', 'form-hint', App.t('wh_description_hint')),
      descErrorEl,
    );
    wrap.appendChild(descGroup);

    const eventsGroup = el('div', 'form-group');
    eventsGroup.style.marginTop = '12px';
    eventsGroup.appendChild(el('div', 'form-label', App.t('wh_events')));
    const eventsGrid = el('div');
    eventsGrid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px 12px;margin-top:6px';
    for (const evt of eventOrder) {
      const lbl = el('label', 'text-sm text-primary');
      lbl.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.name = 'wh-events';
      box.value = evt;
      box.id = `wh-event-${evt.replace(/\./g, '-')}`;
      box.checked = state.events.has(evt);
      box.style.accentColor = 'var(--brand-500)';
      box.addEventListener('change', () => {
        if (box.checked) state.events.add(evt);
        else state.events.delete(evt);
      });
      lbl.append(box, el('span', '', eventLabel(evt)));
      eventsGrid.appendChild(lbl);
    }
    const eventsErrorEl = errorSlot('wh-events-error', state.eventsError);
    eventsGroup.append(eventsGrid, eventsErrorEl);
    wrap.appendChild(eventsGroup);

    const formErrorEl = errorSlot('wh-form-error', state.formError);
    wrap.appendChild(formErrorEl);

    const actions = el('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px';
    const saveBtn = button('btn btn-primary btn-sm', App.t('wh_save'), 'wh-save');
    saveBtn.disabled = !!state.saving;
    const cancelBtn = button('btn btn-secondary btn-sm', App.t('wh_cancel'), 'wh-cancel');
    cancelBtn.disabled = !!state.saving;

    saveBtn.addEventListener('click', async () => {
      if (state.saving) return;
      state.url = urlInput.value.trim();
      state.description = descInput.value.trim();
      state.urlError = '';
      state.descriptionError = '';
      state.eventsError = '';
      state.formError = '';
      urlErrorEl.textContent = '';
      descErrorEl.textContent = '';
      eventsErrorEl.textContent = '';
      formErrorEl.textContent = '';

      const selectedEvents = eventOrder.filter((evt) => state.events.has(evt));
      if (!selectedEvents.length) {
        state.eventsError = App.t('wh_pick_events');
        eventsErrorEl.textContent = state.eventsError;
        return;
      }

      state.saving = true;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      try {
        const created = await ApiClient.post(LIST_URL, {
          url: state.url,
          events: selectedEvents,
          description: state.description,
        });
        freshSecret = typeof created?.secret === 'string' ? created.secret : null;
        formState = null;
        try {
          await refreshList();
        } catch {
          if (created?.endpoint && typeof created.endpoint === 'object') {
            endpoints = [created.endpoint, ...endpoints];
          }
        }
        render();
      } catch (error) {
        state.saving = false;
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        if (error?.code === 'invalid_url') {
          state.urlError = App.t('wh_error_invalid_url');
          urlErrorEl.textContent = state.urlError;
          urlInput.focus();
        } else if (error?.code === 'invalid_events') {
          state.eventsError = App.t('wh_pick_events');
          eventsErrorEl.textContent = state.eventsError;
        } else if (error?.code === 'invalid_description') {
          state.descriptionError = apiErrorText(error);
          descErrorEl.textContent = state.descriptionError;
          descInput.focus();
        } else {
          state.formError = apiErrorText(error);
          formErrorEl.textContent = state.formError;
        }
      }
    });

    cancelBtn.addEventListener('click', () => {
      formState = null;
      render();
    });

    actions.append(saveBtn, cancelBtn);
    wrap.appendChild(actions);
    body.appendChild(wrap);
  }

  function renderList(body) {
    if (!endpoints.length) {
      const empty = el('div', 'form-hint', App.t('wh_empty'));
      empty.style.marginTop = '14px';
      body.appendChild(empty);
      return;
    }

    const list = el('div');
    list.id = 'wh-list';
    list.style.cssText = 'display:flex;flex-direction:column;gap:12px;margin-top:16px';

    for (const ep of endpoints) {
      const card = el('div', 'wh-item');
      card.dataset.endpointId = String(ep.id);
      card.style.cssText = 'padding:14px 16px;border-radius:var(--radius-md);'
        + 'border:1px solid var(--border-subtle);background:var(--bg-elevated)';

      const top = el('div');
      top.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap';
      const titleCol = el('div');
      titleCol.style.minWidth = '0';
      const urlNode = el('div', 'font-medium text-primary', String(ep.url ?? ''));
      urlNode.style.overflowWrap = 'anywhere';
      titleCol.appendChild(urlNode);
      if (ep.description) {
        const descNode = el('div', 'text-xs text-secondary', String(ep.description));
        descNode.style.marginTop = '2px';
        titleCol.appendChild(descNode);
      }

      const stateBadge = el(
        'span',
        ep.enabled ? 'badge badge-success' : 'badge badge-neutral',
        App.t(ep.enabled ? 'wh_on' : 'wh_off'),
      );
      top.append(titleCol, stateBadge);
      card.appendChild(top);

      const eventsRow = el('div');
      eventsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:10px';
      const subscribed = Array.isArray(ep.events) ? ep.events : [];
      for (const evt of subscribed) {
        eventsRow.appendChild(el('span', 'badge badge-neutral', eventLabel(evt)));
      }
      card.appendChild(eventsRow);

      const meta = el('div', 'text-xs text-tertiary');
      meta.style.cssText = 'display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin-top:10px';

      const fpWrap = el('span');
      fpWrap.appendChild(document.createTextNode(`${App.t('wh_fingerprint')}: `));
      fpWrap.appendChild(el('code', '', `${ep.secret_fingerprint ?? ''}…`));
      meta.appendChild(fpWrap);

      const lastWrap = el('span');
      const lastText = ep.last_success_at ? formatDateTime(ep.last_success_at) : App.t('wh_waiting');
      lastWrap.textContent = `${App.t('wh_last_delivery')}: ${lastText}`;
      meta.appendChild(lastWrap);

      card.appendChild(meta);
      list.appendChild(card);
    }

    body.appendChild(list);
  }

  function render() {
    if (!loaded) return;
    const host = document.getElementById('int-webhooks');
    if (!host) return;
    host.textContent = '';

    const addBtn = button('btn btn-primary btn-sm', App.t('wh_add'), 'wh-add-btn', 'plus');
    addBtn.disabled = endpoints.length >= maxEndpoints;
    addBtn.addEventListener('click', openCreateForm);

    const { root, body } = panel(App.t('wh_title'), addBtn);
    body.appendChild(el('div', 'form-hint', App.t('wh_intro')));

    renderSecret(body);
    renderForm(body);
    renderList(body);

    host.appendChild(root);
  }

  async function load() {
    const host = document.getElementById('int-webhooks');
    if (!host) return;
    loaded = false;
    endpoints = [];
    freshSecret = null;
    formState = null;

    let data;
    try {
      data = await ApiClient.get(LIST_URL);
    } catch {
      host.textContent = '';
      return;
    }

    applyListData(data);
    loaded = true;
    render();

    const registerRerender = App.onRerender;
    if (!rerenderBound && typeof registerRerender === 'function') {
      rerenderBound = true;
      App.onRerender(render);
    }
  }

  global.AdminWebhooks = { load, render };
  document.addEventListener('DOMContentLoaded', load);
})(window);
