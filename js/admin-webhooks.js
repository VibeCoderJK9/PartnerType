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
  const HISTORY_POLL_MS = 3000;
  const HISTORY_POLL_MAX = 10;
  const DEFAULT_EVENTS = [
    'lead.created',
    'lead.stage_changed',
    'lead.won',
    'lead.lost',
    'affiliate.conversion_created',
    'affiliate.conversion_approved',
    'affiliate.conversion_reversed',
    'affiliate.conversion_rejected',
    'affiliate.conversion_refunded',
    'affiliate.conversion_flagged',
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
  let confirming = null;
  let rowNotices = {};
  const busyActions = new Set();
  let historyEndpointId = null;
  let historyItems = null;
  let historyLoading = false;
  let historyError = false;
  let historySeq = 0;
  let historyPollTimer = null;
  let historyPollRemaining = 0;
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

  function formatDate(iso) {
    if (!iso) return '';
    const date = parseDate(String(iso));
    if (Number.isNaN(date.getTime())) return String(iso);
    return new Intl.DateTimeFormat(locale(), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  function statusBadge(status) {
    if (status === 'delivered') return el('span', 'badge badge-success', App.t('wh_status_delivered'));
    if (status === 'failed') return el('span', 'badge badge-error', App.t('wh_status_failed'));
    if (status === 'pending') return el('span', 'badge badge-warning', App.t('wh_status_pending'));
    return el('span', 'badge badge-neutral', String(status || ''));
  }

  function updateEndpoint(updated) {
    if (!updated || typeof updated !== 'object') return;
    endpoints = endpoints.map((item) => (item.id === updated.id ? updated : item));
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
    if (error && error.status != null && typeof error.code === 'string' && ERROR_CODES.has(error.code)) {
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

  function hasPendingDeliveries() {
    return Array.isArray(historyItems) && historyItems.some((item) => item.status === 'pending');
  }

  function stopHistoryPoll() {
    if (historyPollTimer !== null) {
      clearTimeout(historyPollTimer);
      historyPollTimer = null;
    }
    historyPollRemaining = 0;
  }

  function clearHistory() {
    stopHistoryPoll();
    historyEndpointId = null;
    historyItems = null;
    historyError = false;
    historyLoading = false;
    historySeq += 1;
  }

  function canPollHistory(endpointId) {
    return loaded
      && historyEndpointId === endpointId
      && !historyLoading
      && historyPollRemaining > 0
      && hasPendingDeliveries()
      && Boolean(document.getElementById('int-webhooks'));
  }

  function scheduleHistoryPoll(endpointId) {
    if (historyPollTimer !== null) {
      clearTimeout(historyPollTimer);
      historyPollTimer = null;
    }
    if (!canPollHistory(endpointId)) {
      historyPollRemaining = 0;
      return;
    }
    historyPollTimer = setTimeout(() => {
      historyPollTimer = null;
      pollDeliveries(endpointId);
    }, HISTORY_POLL_MS);
  }

  function startHistoryPoll(endpointId) {
    if (historyEndpointId !== endpointId || !hasPendingDeliveries()) {
      stopHistoryPoll();
      return;
    }
    historyPollRemaining = HISTORY_POLL_MAX;
    scheduleHistoryPoll(endpointId);
  }

  async function pollDeliveries(endpointId) {
    if (!canPollHistory(endpointId)) {
      stopHistoryPoll();
      return;
    }
    historyPollRemaining -= 1;
    const seq = ++historySeq;
    let ok = false;
    try {
      await loadDeliveries(endpointId, seq);
      ok = true;
    } catch {
      // Keep the last rendered table intact across transient background poll failures.
    }
    if (seq !== historySeq || historyEndpointId !== endpointId) {
      if (historyEndpointId === endpointId && historyPollTimer === null && historyPollRemaining > 0) {
        scheduleHistoryPoll(endpointId);
      }
      return;
    }
    if (ok) render();
    scheduleHistoryPoll(endpointId);
  }

  async function loadDeliveries(endpointId, seq = ++historySeq) {
    const data = await ApiClient.get(`${LIST_URL}/${encodeURIComponent(endpointId)}/deliveries?limit=50`);
    if (seq !== historySeq || historyEndpointId !== endpointId) return;
    historyItems = Array.isArray(data?.deliveries) ? data.deliveries : [];
    historyError = false;
    historyLoading = false;
    if (!hasPendingDeliveries()) stopHistoryPoll();
  }

  async function sendTest(ep, trigger) {
    const key = `test-${ep.id}`;
    if (busyActions.has(key)) return;
    busyActions.add(key);
    if (trigger) trigger.disabled = true;
    try {
      const result = await ApiClient.post(`${LIST_URL}/${encodeURIComponent(ep.id)}/test`, {});
      if (result && result.delivered) {
        rowNotices[ep.id] = {
          tone: 'success',
          text: App.t('wh_test_delivered', { status: result.status ?? 200 }),
        };
      } else {
        let reason = result?.error ? errorText(result.error) : App.t('wh_test_failed');
        if (result?.error === 'http_status' && result.status != null) {
          reason = `${reason} (${result.status})`;
        }
        rowNotices[ep.id] = { tone: 'error', text: reason };
      }
      if (historyEndpointId === ep.id) {
        try {
          await loadDeliveries(ep.id);
        } catch {
          // Keep the test result visible even if the history table could not refresh.
        }
      }
    } catch (error) {
      if (error?.status === 429 || error?.code === 'rate_limited') {
        rowNotices[ep.id] = { tone: 'warning', text: App.t('wh_test_wait') };
      } else {
        rowNotices[ep.id] = { tone: 'error', text: apiErrorText(error) };
      }
    } finally {
      busyActions.delete(key);
      render();
    }
  }

  async function toggle(ep, trigger) {
    const key = `toggle-${ep.id}`;
    if (busyActions.has(key)) return;
    busyActions.add(key);
    if (trigger) trigger.disabled = true;
    const nextEnabled = !ep.enabled;
    try {
      const res = await ApiClient.patch(`${LIST_URL}/${encodeURIComponent(ep.id)}`, {
        enabled: nextEnabled,
      });
      if (res?.endpoint && typeof res.endpoint === 'object') {
        updateEndpoint(res.endpoint);
      } else {
        updateEndpoint({
          ...ep,
          enabled: nextEnabled,
          disabled_reason: nextEnabled ? null : ep.disabled_reason,
          disabled_at: nextEnabled ? null : ep.disabled_at,
        });
      }
      delete rowNotices[ep.id];
      if (historyEndpointId === ep.id) {
        try {
          await loadDeliveries(ep.id);
        } catch {
          // Keep the toggled endpoint state even if the history refresh fails.
        }
      }
    } catch (error) {
      rowNotices[ep.id] = { tone: 'error', text: apiErrorText(error) };
    } finally {
      busyActions.delete(key);
      render();
    }
  }

  async function openHistory(ep, trigger) {
    if (historyEndpointId === ep.id && !historyLoading) {
      clearHistory();
      render();
      return;
    }
    const key = `history-${ep.id}`;
    if (busyActions.has(key)) return;
    busyActions.add(key);
    if (trigger) trigger.disabled = true;
    stopHistoryPoll();
    historyEndpointId = ep.id;
    historyLoading = true;
    historyError = false;
    historyItems = null;
    const seq = ++historySeq;
    render();
    try {
      await loadDeliveries(ep.id, seq);
    } catch {
      if (seq === historySeq && historyEndpointId === ep.id) {
        historyError = true;
        historyItems = null;
      }
    } finally {
      busyActions.delete(key);
      const isCurrent = seq === historySeq && historyEndpointId === ep.id;
      if (isCurrent) historyLoading = false;
      render();
      if (isCurrent && hasPendingDeliveries()) {
        startHistoryPoll(ep.id);
      }
    }
  }

  async function resend(delivery, ep, trigger) {
    const key = `resend-${delivery.id}`;
    if (busyActions.has(key)) return;
    busyActions.add(key);
    if (trigger) trigger.disabled = true;
    try {
      const res = await ApiClient.post(
        `${LIST_URL}/deliveries/${encodeURIComponent(delivery.id)}/resend`,
        {},
      );
      const updated = res?.delivery && typeof res.delivery === 'object'
        ? res.delivery
        : {
          ...delivery,
          status: 'pending',
          attempts: 0,
          last_status: null,
          last_error: null,
          delivered_at: null,
        };
      if (historyEndpointId === ep.id && Array.isArray(historyItems)) {
        historyItems = historyItems.map((row) => (row.id === delivery.id ? updated : row));
        historySeq += 1;
        startHistoryPoll(ep.id);
      }
      rowNotices[ep.id] = { tone: 'success', text: App.t('wh_resend_queued') };
    } catch (error) {
      rowNotices[ep.id] = { tone: 'error', text: apiErrorText(error) };
    } finally {
      busyActions.delete(key);
      render();
    }
  }

  function openCreateForm() {
    confirming = null;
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

  function edit(ep) {
    confirming = null;
    formState = {
      mode: 'edit',
      id: ep.id,
      url: String(ep.url ?? ''),
      description: String(ep.description ?? ''),
      events: new Set(Array.isArray(ep.events) ? ep.events : []),
      urlError: '',
      descriptionError: '',
      eventsError: '',
      formError: '',
      saving: false,
    };
    render();
  }

  async function rotate(ep, trigger) {
    const token = `rotate-${ep.id}`;
    if (confirming !== token) {
      confirming = token;
      render();
      return;
    }
    if (busyActions.has(token)) return;
    confirming = null;
    busyActions.add(token);
    if (trigger) trigger.disabled = true;
    try {
      const res = await ApiClient.post(`${LIST_URL}/${encodeURIComponent(ep.id)}/secret`, {});
      freshSecret = typeof res?.secret === 'string' ? res.secret : null;
      if (typeof res?.secret_fingerprint === 'string' && res.secret_fingerprint) {
        updateEndpoint({ ...ep, secret_fingerprint: res.secret_fingerprint });
      }
      delete rowNotices[ep.id];
    } catch (error) {
      rowNotices[ep.id] = { tone: 'error', text: apiErrorText(error) };
    } finally {
      busyActions.delete(token);
      render();
    }
  }

  async function remove(ep, trigger) {
    const token = `delete-${ep.id}`;
    if (confirming !== token) {
      confirming = token;
      render();
      return;
    }
    if (busyActions.has(token)) return;
    confirming = null;
    busyActions.add(token);
    if (trigger) trigger.disabled = true;
    try {
      await ApiClient.delete(`${LIST_URL}/${encodeURIComponent(ep.id)}`);
      endpoints = endpoints.filter((item) => item.id !== ep.id);
      if (historyEndpointId === ep.id) {
        clearHistory();
      }
      if (formState && formState.id === ep.id) {
        formState = null;
      }
      delete rowNotices[ep.id];
    } catch (error) {
      rowNotices[ep.id] = { tone: 'error', text: apiErrorText(error) };
    } finally {
      busyActions.delete(token);
      render();
    }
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
    wrap.appendChild(el(
      'div',
      'font-medium text-primary',
      App.t(state.mode === 'edit' ? 'wh_edit_title' : 'wh_add'),
    ));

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
        if (state.mode === 'edit') {
          const updated = await ApiClient.patch(`${LIST_URL}/${encodeURIComponent(state.id)}`, {
            url: state.url,
            events: selectedEvents,
            description: state.description,
          });
          if (updated?.endpoint && typeof updated.endpoint === 'object') {
            updateEndpoint(updated.endpoint);
          } else {
            await refreshList();
          }
          if (formState !== state) return;
          formState = null;
          render();
          return;
        }
        const created = await ApiClient.post(LIST_URL, {
          url: state.url,
          events: selectedEvents,
          description: state.description,
        });
        freshSecret = typeof created?.secret === 'string' ? created.secret : null;
        if (formState === state) formState = null;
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
        if (formState !== state) return;
        let focusId = null;
        if (error?.code === 'invalid_url') {
          state.urlError = App.t('wh_error_invalid_url');
          focusId = 'wh-url';
        } else if (error?.code === 'invalid_events') {
          state.eventsError = App.t('wh_pick_events');
        } else if (error?.code === 'invalid_description') {
          state.descriptionError = apiErrorText(error);
          focusId = 'wh-description';
        } else {
          state.formError = apiErrorText(error);
        }
        render();
        if (focusId) document.getElementById(focusId)?.focus();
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

      if (!ep.enabled && ep.disabled_reason === 'failing') {
        const disabledNotice = el(
          'div',
          'text-xs',
          App.t('wh_disabled_failing', { date: formatDate(ep.disabled_at) }),
        );
        disabledNotice.style.cssText = 'margin-top:8px;color:var(--badge-warning-fg,var(--warning-600))';
        card.appendChild(disabledNotice);
      }

      const actions = el('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:12px';

      const testBtn = button('btn btn-secondary btn-sm', App.t('wh_test'), null, 'send');
      testBtn.dataset.action = 'test';
      testBtn.disabled = busyActions.has(`test-${ep.id}`);
      testBtn.addEventListener('click', () => sendTest(ep, testBtn));

      const toggleBtn = button(
        'btn btn-secondary btn-sm',
        App.t(ep.enabled ? 'wh_switch_off' : 'wh_switch_on'),
        null,
        ep.enabled ? 'ban' : 'check',
      );
      toggleBtn.dataset.action = 'toggle';
      toggleBtn.disabled = busyActions.has(`toggle-${ep.id}`);
      toggleBtn.addEventListener('click', () => toggle(ep, toggleBtn));

      const historyBtn = button('btn btn-secondary btn-sm', App.t('wh_history'), null, 'history');
      historyBtn.dataset.action = 'history';
      historyBtn.disabled = busyActions.has(`history-${ep.id}`);
      historyBtn.addEventListener('click', () => openHistory(ep, historyBtn));

      const editBtn = button('btn btn-secondary btn-sm', App.t('wh_edit'), null, 'pencil');
      editBtn.dataset.action = 'edit';
      editBtn.addEventListener('click', () => edit(ep));

      const rotateToken = `rotate-${ep.id}`;
      const askingRotate = confirming === rotateToken;
      const rotateBtn = button(
        askingRotate ? 'btn btn-danger btn-sm' : 'btn btn-secondary btn-sm',
        App.t(askingRotate ? 'wh_rotate_confirm' : 'wh_rotate'),
        null,
        'key',
      );
      rotateBtn.dataset.action = 'rotate';
      rotateBtn.disabled = busyActions.has(rotateToken);
      rotateBtn.addEventListener('click', () => rotate(ep, rotateBtn));

      const deleteToken = `delete-${ep.id}`;
      const askingDelete = confirming === deleteToken;
      const deleteBtn = button(
        askingDelete ? 'btn btn-danger btn-sm' : 'btn btn-secondary btn-sm',
        App.t(askingDelete ? 'wh_delete_confirm' : 'wh_delete'),
        null,
        'trash-2',
      );
      deleteBtn.dataset.action = 'delete';
      deleteBtn.disabled = busyActions.has(deleteToken);
      deleteBtn.addEventListener('click', () => remove(ep, deleteBtn));

      actions.append(testBtn, toggleBtn, historyBtn, editBtn, rotateBtn, deleteBtn);
      card.appendChild(actions);

      const notice = rowNotices[ep.id];
      if (notice && notice.text) {
        const resultLine = el('div', 'wh-row-result text-xs', notice.text);
        resultLine.setAttribute('aria-live', 'polite');
        const colour = notice.tone === 'success'
          ? 'var(--badge-success-fg,var(--success-600))'
          : (notice.tone === 'warning'
            ? 'var(--badge-warning-fg,var(--warning-600))'
            : 'var(--badge-error-fg,var(--error-600))');
        resultLine.style.cssText = `margin-top:8px;color:${colour}`;
        card.appendChild(resultLine);
      }

      if (historyEndpointId === ep.id) {
        renderHistory(card, ep);
      }

      list.appendChild(card);
    }

    body.appendChild(list);
  }

  function renderHistory(container, ep) {
    const wrap = el('div', 'wh-history');
    wrap.style.cssText = 'margin-top:12px;padding-top:12px;border-top:1px solid var(--border-subtle)';

    if (historyLoading) {
      wrap.appendChild(el('div', 'form-hint', App.t('wh_history_loading')));
      container.appendChild(wrap);
      return;
    }
    if (historyError) {
      wrap.appendChild(el('div', 'form-hint', App.t('wh_history_load_failed')));
      container.appendChild(wrap);
      return;
    }
    if (!Array.isArray(historyItems) || !historyItems.length) {
      wrap.appendChild(el('div', 'form-hint', App.t('wh_history_empty')));
      container.appendChild(wrap);
      return;
    }

    const scroll = el('div', 'table-scroll');
    const tbl = el('table', 'data-table');
    const thead = el('thead');
    const headRow = el('tr');
    for (const label of [
      App.t('wh_col_event'),
      App.t('wh_col_status'),
      App.t('wh_col_attempts'),
      App.t('wh_col_http_status'),
      App.t('wh_col_reason'),
      App.t('wh_col_time'),
      '',
    ]) {
      headRow.appendChild(el('th', '', label));
    }
    thead.appendChild(headRow);

    const tbody = el('tbody');
    for (const item of historyItems) {
      const tr = el('tr');
      tr.dataset.deliveryId = String(item.id);

      const eventCell = el('div');
      eventCell.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap';
      eventCell.appendChild(el('span', '', eventLabel(item.type)));
      if (item.is_test) {
        eventCell.appendChild(el('span', 'badge badge-neutral', App.t('wh_test_marker')));
      }

      const actionCell = el('div');
      const canResend = Boolean(ep.enabled)
        && !item.is_test
        && (item.status === 'failed' || item.status === 'delivered');
      if (canResend) {
        const resendBtn = button('btn btn-secondary btn-sm', App.t('wh_resend'), null, 'rotate-ccw');
        resendBtn.dataset.action = 'resend';
        resendBtn.dataset.deliveryId = String(item.id);
        resendBtn.disabled = busyActions.has(`resend-${item.id}`);
        resendBtn.addEventListener('click', () => resend(item, ep, resendBtn));
        actionCell.appendChild(resendBtn);
      }

      const cells = [
        eventCell,
        statusBadge(item.status),
        String(item.attempts ?? 0),
        item.last_status != null ? String(item.last_status) : '—',
        item.last_error ? errorText(item.last_error) : '—',
        formatDateTime(item.delivered_at || item.last_attempt_at || item.created_at),
        actionCell,
      ];
      for (const cell of cells) {
        const td = el('td');
        if (cell instanceof Node) td.appendChild(cell);
        else td.textContent = String(cell ?? '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }

    tbl.append(thead, tbody);
    scroll.appendChild(tbl);
    wrap.appendChild(scroll);
    container.appendChild(wrap);
  }

  function render() {
    if (!loaded) return;
    const host = document.getElementById('int-webhooks');
    if (!host) {
      stopHistoryPoll();
      return;
    }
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
    if (!host) {
      stopHistoryPoll();
      return;
    }
    loaded = false;
    endpoints = [];
    freshSecret = null;
    formState = null;
    confirming = null;
    rowNotices = {};
    busyActions.clear();
    clearHistory();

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
