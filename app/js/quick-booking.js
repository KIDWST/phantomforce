/* Native ChicagoShots consultation settings. No browser storage, background
 * consent, polling, calendar writes or optimistic booking confirmations. */
const PREFIX = '/api/business-workspaces/quick-booking';
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const text = (value, max = 500) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value);
const timestamp = value => text(value, 80) && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value) && Number.isFinite(Date.parse(value));
const expiry = value => timestamp(value) ? new Date(value).toISOString() : Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000 ? new Date(value).toISOString() : null;
const timezone = value => { try { return text(value, 100) && Boolean(new Intl.DateTimeFormat('en', { timeZone: value })); } catch { return false; } };
const invalid = () => Object.assign(new Error('Booking status could not be verified. Refresh before making changes.'), { code: 'quick_booking_contract' });
const changed = () => Object.assign(new Error('The workspace or sign-in changed. Reopen this calendar.'), { name: 'AbortError', code: 'quick_booking_scope' });
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function googleEventLink(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && (url.hostname === 'calendar.google.com' || url.hostname === 'www.google.com') && /^\/calendar(?:\/u\/\d+)?\/event/u.test(url.pathname) ? url.href : null; } catch { return null; }
}
export function quickBookingEnvelope(raw, tenantId) {
  if (!raw || raw.ok !== true || raw.tenant_id !== tenantId || typeof raw.canManage !== 'boolean' || !integer(raw.version) || !['configuration_required', 'disconnected', 'authorizing', 'connected', 'enabled', 'attention'].includes(raw.state) || typeof raw.setup?.configured !== 'boolean') throw invalid();
  const settings = raw.settings;
  if (!settings || typeof settings.enabled !== 'boolean' || !text(settings.calendarId, 1024) || !timezone(settings.timezone) || ![15, 30, 45, 60].includes(settings.durationMinutes) || !integer(settings.bufferMinutes, 0, 60) || !integer(settings.minNoticeHours, 1, 168) || !integer(settings.horizonDays, 1, 60) || !Array.isArray(settings.weekly) || settings.weekly.length > 14 || settings.weekly.some(row => !integer(row?.weekday, 0, 6) || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(row.start) || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(row.end) || row.start >= row.end)) throw invalid();
  if (!Array.isArray(raw.calendars) || raw.calendars.length > 250 || !Array.isArray(raw.bookings) || raw.bookings.length > 500) throw invalid();
  const calendars = raw.calendars.map(row => {
    if (!text(row?.id, 1024) || !row.id || !text(row.name, 300) || !timezone(row.timezone) || row.accessRole !== 'owner') throw invalid();
    return { id: row.id, name: row.name, timezone: row.timezone, accessRole: 'owner' };
  });
  if (new Set(calendars.map(row => row.id)).size !== calendars.length) throw invalid();
  const bookings = raw.bookings.map(row => {
    if (!text(row?.id, 160) || !row.id || !timestamp(row.start) || !timestamp(row.end) || Date.parse(row.end) <= Date.parse(row.start) || !timezone(row.timezone) || !text(row.name, 250) || !text(row.email, 320) || !text(row.phone || '', 100) || !text(row.projectType || '', 250) || !text(row.message || '', 10000) || !['requested', 'pending', 'confirmed', 'attention'].includes(row.status) || !timestamp(row.createdAt)) throw invalid();
    const receipt = row.status === 'confirmed' && text(row.providerEventId, 1024) && row.providerEventId ? row.providerEventId : null;
    return { id: row.id, start: row.start, end: row.end, timezone: row.timezone, name: row.name, email: row.email, phone: row.phone || '', projectType: row.projectType || '', message: row.message || '',
      status: row.status === 'confirmed' && !receipt ? 'attention' : row.status, createdAt: row.createdAt, providerEventId: receipt, htmlLink: receipt ? googleEventLink(row.htmlLink) : null };
  });
  if (new Set(bookings.map(row => row.id)).size !== bookings.length) throw invalid();
  let connection = null;
  if (raw.connection !== null) {
    if (!text(raw.connection?.email, 320)) throw invalid();
    connection = { email: raw.connection.email };
  }
  let pending = null;
  if (raw.pending !== null) {
    if (!text(raw.pending?.attemptId, 160) || !expiry(raw.pending.expiresAt)) throw invalid();
    pending = { attemptId: raw.pending.attemptId, expiresAt: expiry(raw.pending.expiresAt) };
  }
  if (!integer(raw.counts?.totalBookings, 0, 2000) || raw.counts.returnedBookings !== bookings.length || !integer(raw.counts.offset, 0, 2000) || !(raw.counts.nextOffset === null || integer(raw.counts.nextOffset, raw.counts.offset + 1, raw.counts.totalBookings))) throw invalid();
  return freeze({ canManage: raw.canManage, version: raw.version, state: raw.state, configured: raw.setup.configured, requestEnabled: raw.requestEnabled === true, connection, pending,
    counts: { totalBookings: raw.counts.totalBookings, returnedBookings: bookings.length, offset: raw.counts.offset, nextOffset: raw.counts.nextOffset },
    calendars, bookings, settings: { enabled: settings.enabled, calendarId: settings.calendarId, timezone: settings.timezone, durationMinutes: settings.durationMinutes,
      bufferMinutes: settings.bufferMinutes, minNoticeHours: settings.minNoticeHours, horizonDays: settings.horizonDays, weekly: settings.weekly.map(row => ({ weekday: row.weekday, start: row.start, end: row.end })) } });
}
export function createQuickBookingClient(options) {
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity = () => '', isActive = () => true, eventTarget = globalThis.window, fetcher = (...args) => fetch(...args), onInvalidate = () => {} } = options;
  const captured = JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity()]), tenantId = getTenant();
  if (tenantId !== 'client-chicagoshots') throw invalid();
  let disposed = false; const requests = new Set();
  const active = () => { try { return !disposed && isActive() && captured === JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity()]); } catch { return false; } };
  function destroy() { if (disposed) return; disposed = true; requests.forEach(controller => controller.abort()); requests.clear(); EVENTS.forEach(event => eventTarget?.removeEventListener(event, destroy)); eventTarget?.removeEventListener('storage', check); onInvalidate(); }
  function check() { if (!active()) destroy(); }
  EVENTS.forEach(event => eventTarget?.addEventListener(event, destroy)); eventTarget?.addEventListener('storage', check);
  async function request(path = '', body) {
    if (!active()) { destroy(); throw changed(); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000); requests.add(controller);
    try {
      const response = await fetcher(PREFIX + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
        headers: { 'x-phantomforce-business': tenantId, ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(getSessionId() ? { 'x-phantomforce-session': getSessionId() } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!active()) { destroy(); throw changed(); }
      if (response.status === 401 || response.status === 403) {
        // Denial is known before an error body can stall or fail to parse.
        try { const canceled = response.body?.cancel?.(); void canceled?.catch?.(() => {}); } catch {}
        const error = Object.assign(new Error(response.status === 401 ? 'Sign in again to check booking access.' : 'Current workspace access is required.'), { status: response.status });
        destroy(); throw error;
      }
      const reader = response.body?.getReader?.(), chunks = []; let size = 0;
      if (reader) { try { for (;;) { const part = await reader.read(); if (!active()) { destroy(); throw changed(); } if (part.done) break; size += part.value.byteLength; if (size > 2 * 1024 * 1024) { await reader.cancel(); throw invalid(); } chunks.push(part.value); } } finally { reader.releaseLock(); } }
      else { const bytes = new TextEncoder().encode(await response.text()); if (bytes.length > 2 * 1024 * 1024) throw invalid(); chunks.push(bytes); size = bytes.length; }
      if (!active()) { destroy(); throw changed(); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      let raw; try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalid(); }
      if (!response.ok || raw?.ok !== true) throw Object.assign(new Error(response.status === 401 ? 'Sign in again to check booking access.' : response.status === 403 ? 'Your current role cannot change this booking setup.' : response.status === 409 ? 'Booking settings changed. Refresh and review the saved settings before trying again.' : response.status === 400 ? 'Check the calendar, time zone and availability rules.' : 'Booking status is unavailable. Refresh to check the original result before retrying.'), { status: response.status });
      if (raw.tenant_id !== tenantId) throw invalid();
      if (path === '/start') {
        const url = new URL(raw.authorizationUrl);
        const redirects = url.searchParams.getAll('redirect_uri'), states = url.searchParams.getAll('state');
        if (redirects.length !== 1) throw invalid();
        const callback = new URL(redirects[0]), localOrigin = eventTarget?.location?.origin;
        const approved = new Set(['https://app.phantomforce.online', 'https://admin.phantomforce.online']);
        if (/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/u.test(localOrigin || '')) approved.add(localOrigin);
        if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' || !text(raw.attemptId, 160) || !raw.attemptId || !text(raw.state, 8192) || !raw.state || states.length !== 1 || states[0] !== raw.state || !expiry(raw.expiresAt) || !integer(raw.version) || !approved.has(callback.origin) || callback.pathname !== '/app/google-mailbox-callback.html' || callback.search || callback.hash || callback.username || callback.password) throw invalid();
        return { version: raw.version, attemptId: raw.attemptId, state: raw.state, authorizationUrl: url.href, expiresAt: expiry(raw.expiresAt), callbackOrigin: callback.origin };
      }
      return quickBookingEnvelope(raw, tenantId);
    } catch (error) { if (!active()) { destroy(); if ([401,403].includes(error.status)) throw error; throw changed(); } if (error.status || error.code) throw error; throw new Error('Booking status could not be confirmed. Refresh before retrying.'); }
    finally { clearTimeout(timer); requests.delete(controller); }
  }
  return { active, destroy, load: () => request(), more: offset => { if (!integer(offset, 1, 2000)) throw invalid(); return request('/bookings?offset=' + offset); }, start: expectedVersion => request('/start', { expectedVersion }),
    complete: value => request('/complete', value), calendars: expectedVersion => request('/calendars', { expectedVersion }),
    save: (settings, expectedVersion) => request('/settings', { ...settings, expectedVersion }), reconcile: (expectedVersion, bookingId) => request('/reconcile', { expectedVersion, bookingId }), disconnect: expectedVersion => request('/disconnect', { expectedVersion }) };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const LABELS = { configuration_required: 'Calendar app setup required', disconnected: 'Calendar not connected', authorizing: 'Google sign-in unfinished', connected: 'Calendar connected · booking paused', enabled: 'Quick booking enabled', attention: 'Calendar needs attention' };
function when(row) { return new Intl.DateTimeFormat(undefined, { timeZone: row.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(row.start)) + ' – ' + new Intl.DateTimeFormat(undefined, { timeZone: row.timezone, timeStyle: 'short' }).format(new Date(row.end)); }
export function renderQuickBooking(root, options) {
  mounted.get(root)?.destroy();
  const win = options.eventTarget || globalThis.window;
  let disposed = false, client, value = null, busy = false, failure = '', notice = '', sequence = 0, draft = null, draftVersion = null, dirty = false, conflict = false, needsRead = false, popup = null, authorization = null, completion = null, formFocus = null;
  const active = () => !disposed && mounted.get(root) === controller && (options.isActive?.() ?? true);
  const controller = { active: () => active() && client.active(), refresh, destroy() { if (disposed) return; disposed = true; sequence++; client?.destroy(); win?.removeEventListener('message', receive); try { popup?.close(); } catch {} popup = null; authorization = null; completion = null; value = null; draft = null; if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); } } };
  mounted.set(root, controller);
  root.innerHTML = '<section class="business-panel quick-booking" data-quick-booking aria-labelledby="quick-booking-title"><div class="business-panel-heading"><div><p class="business-eyebrow">Website consultations</p><h2 id="quick-booking-title">Quick bookings</h2></div><button type="button" class="business-button" data-qb-refresh>Refresh</button></div><p class="business-muted" data-qb-state role="status">Checking calendar access…</p><p data-qb-notice role="status"></p><p class="business-alert" data-qb-error role="alert" hidden></p><div data-qb-list></div><details data-qb-settings><summary>Calendar & availability settings</summary><div data-qb-config></div></details></section>';
  const panel = root.querySelector('[data-quick-booking]'), status = root.querySelector('[data-qb-state]'), error = root.querySelector('[data-qb-error]'), notification = root.querySelector('[data-qb-notice]'), list = root.querySelector('[data-qb-list]'), config = root.querySelector('[data-qb-config]'), details = root.querySelector('[data-qb-settings]'), refreshButton = root.querySelector('[data-qb-refresh]');
  function paint() {
    if (!active() || !client.active()) { controller.destroy(); return; }
    panel.setAttribute('aria-busy', String(busy)); refreshButton.disabled = busy; error.hidden = !failure; error.textContent = failure; notification.textContent = notice;
    status.textContent = value ? value.requestEnabled && ['configuration_required', 'disconnected'].includes(value.state) ? 'Consultation requests available · calendar confirmation required' : LABELS[value.state] : busy ? 'Checking calendar access…' : 'Booking status is unavailable.';
    if (!value) { list.innerHTML = '<p class="business-muted">Consultations appear only after a saved booking receipt is returned.</p>'; config.replaceChildren(); return; }
    const rows = [...value.bookings].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    list.innerHTML = rows.length ? `<p class="business-muted">${rows.length} loaded of ${value.counts.totalBookings} saved consultations.</p><div class="qb-agenda">${rows.map(row => `<article class="qb-appointment"><div><strong>${esc(row.name || 'Consultation')}</strong><span class="qb-badge is-${row.status}">${row.status === 'confirmed' ? 'Booked' : row.status === 'requested' ? 'Request · needs confirmation' : row.status === 'pending' ? 'Pending confirmation' : 'Needs attention'}</span><p><time datetime="${esc(row.start)}">${esc(when(row))}</time> · ${esc(row.timezone)}</p><a href="mailto:${esc(encodeURIComponent(row.email))}">${esc(row.email)}</a><p class="business-muted">${row.providerEventId ? 'Google Calendar receipt recorded.' : row.status === 'requested' ? 'Requested time only. This has not reserved a calendar event; follow up to confirm availability.' : row.status === 'pending' ? 'Calendar confirmation has not returned yet. Do not treat this time as booked.' : 'Calendar confirmation is unverified. Review the original request before retrying.'}</p>${row.projectType || row.phone || row.message ? `<details><summary>Request details</summary>${row.projectType ? `<p><strong>Project:</strong> ${esc(row.projectType)}</p>` : ''}${row.phone ? `<p><strong>Phone:</strong> ${esc(row.phone)}</p>` : ''}${row.message ? `<p class="qb-message">${esc(row.message)}</p>` : ''}</details>` : ''}</div>${value.canManage && ['pending','attention'].includes(row.status) ? `<button type="button" class="business-button" data-qb-reconcile="${esc(row.id)}" ${busy || needsRead ? 'disabled' : ''}>Recheck calendar receipt</button>` : ''}${row.htmlLink ? `<a class="business-button" href="${esc(row.htmlLink)}" target="_blank" rel="noopener noreferrer">Open calendar event</a>` : ''}</article>`).join('')}</div>${value.counts.nextOffset !== null ? `<button type="button" class="business-button" data-qb-more ${busy ? 'disabled' : ''}>Load older requests</button>` : ''}` : '<p class="business-muted">No saved consultations yet. Shoot plans and project deadlines remain below.</p>';
    list.querySelector('[data-qb-more]')?.addEventListener('click', more);
    list.querySelectorAll('[data-qb-reconcile]').forEach(button => button.addEventListener('click', () => { if (!active() || busy || needsRead || !value.canManage) return; void mutate(() => client.reconcile(value.version, button.dataset.qbReconcile), 'Calendar receipt rechecked.'); }));
    const activeElement = root.ownerDocument?.activeElement;
    if (config.contains(activeElement)) formFocus = { key: activeElement.name || activeElement.dataset.qbFocus, position: [activeElement.selectionStart, activeElement.selectionEnd] };
    else if (activeElement && activeElement !== root.ownerDocument.body) formFocus = null;
    if (!value.canManage) { config.innerHTML = '<p class="business-muted">Your current role can view bookings. A workspace owner or administrator manages calendar access and availability.</p>'; return; }
    if (!draft) { draft = structuredClone(value.settings); draftVersion = value.version; }
    const connection = value.connection ? `<p>Connected account: <strong>${esc(value.connection.email)}</strong></p>` : '';
    const prerequisites = !value.configured ? '<p class="business-muted">A platform owner must finish the Google calendar app setup before sign-in is available. Booking remains off.</p>' : '';
    const access = `<div class="qb-actions">${value.configured ? `<button type="button" class="business-button" data-qb-connect data-qb-focus="connect" ${busy || needsRead ? 'disabled' : ''}>${value.connection ? 'Reconnect Google Calendar' : 'Connect Google Calendar'}</button>` : ''}${value.connection ? `<button type="button" class="business-button" data-qb-calendars data-qb-focus="calendars" ${busy || needsRead ? 'disabled' : ''}>Load calendars</button><button type="button" class="business-text-button" data-qb-disconnect data-qb-focus="disconnect" ${busy || needsRead ? 'disabled' : ''}>Disconnect</button>` : ''}</div>`;
    const extra = value.pending ? '<p class="business-muted">A sign-in attempt is unfinished. Complete the open Google window, or reconnect to start a fresh reviewed attempt.</p>' : '';
    const fields = value.connection ? `<form data-qb-form><fieldset ${busy || conflict ? 'disabled' : ''}><legend>Public consultation availability</legend><div class="qb-fields"><label>Booking calendar<select name="calendarId" required><option value="">Load and choose an owned calendar</option>${value.calendars.map(row => `<option value="${esc(row.id)}" ${draft.calendarId === row.id ? 'selected' : ''}>${esc(row.name || row.id)}</option>`).join('')}</select></label><label>Time zone<input name="timezone" value="${esc(draft.timezone)}" required placeholder="America/Chicago"></label><label>Consultation length (minutes)<select name="durationMinutes">${[15,30,45,60].map(minutes => `<option ${draft.durationMinutes === minutes ? 'selected' : ''}>${minutes}</option>`).join('')}</select></label><label>Buffer (minutes)<input name="bufferMinutes" type="number" min="0" max="60" value="${draft.bufferMinutes}" required></label><label>Minimum notice (hours)<input name="minNoticeHours" type="number" min="1" max="168" value="${draft.minNoticeHours}" required></label><label>Booking horizon (days)<input name="horizonDays" type="number" min="1" max="60" value="${draft.horizonDays}" required></label></div><div class="qb-week">${draft.weekly.map((row, index) => `<div data-qb-window><select aria-label="Availability day ${index + 1}" name="weekday-${index}">${DAYS.map((day, weekday) => `<option value="${weekday}" ${row.weekday === weekday ? 'selected' : ''}>${day}</option>`).join('')}</select><input aria-label="Availability start ${index + 1}" name="start-${index}" type="time" value="${esc(row.start)}" required><span aria-hidden="true">–</span><input aria-label="Availability end ${index + 1}" name="end-${index}" type="time" value="${esc(row.end)}" required><button type="button" class="business-text-button" data-qb-remove="${index}" aria-label="Remove availability window ${index + 1}">Remove</button></div>`).join('')}</div><button type="button" class="business-button" data-qb-add ${draft.weekly.length >= 14 ? 'disabled' : ''}>Add weekly window</button><label class="qb-enable"><input type="checkbox" name="enabled" ${draft.enabled ? 'checked' : ''}>Enable available consultation times on ChicagoShots.com</label><p class="business-muted">Google calendar conflicts, your notice window and these weekly hours limit the offered times. This does not open your full shoot schedule for automatic booking.</p><button class="business-button business-button-primary" type="submit" data-qb-focus="save">Save availability</button></fieldset></form>` : '';
    config.innerHTML = `${connection}${prerequisites}${access}${extra}${fields}${dirty || conflict ? `<p class="business-muted">Your availability draft is kept. ${needsRead ? 'Refresh to check the original result before retrying.' : 'Review saved settings before replacing these edits.'}</p><button type="button" class="business-button" data-qb-latest data-qb-focus="latest" ${busy || needsRead ? 'disabled' : ''}>Use latest saved settings</button>` : ''}`;
    config.querySelector('[data-qb-connect]')?.addEventListener('click', connect);
    config.querySelector('[data-qb-calendars]')?.addEventListener('click', () => mutate(() => client.calendars(value.version), 'Owned calendars refreshed.'));
    config.querySelector('[data-qb-disconnect]')?.addEventListener('click', () => { if (!active() || !value.canManage || busy) return; if (win?.confirm?.('Disconnect this calendar and pause public quick booking? Existing calendar events are retained.')) void mutate(() => client.disconnect(value.version), 'Calendar disconnected. Public quick booking is paused.', true); });
    config.querySelector('[data-qb-latest]')?.addEventListener('click', () => { if (busy) return; draft = structuredClone(value.settings); draftVersion = value.version; dirty = false; conflict = false; failure = ''; paint(); });
    const form = config.querySelector('[data-qb-form]');
    form?.addEventListener('input', () => { draft = readForm(form); dirty = true; });
    config.querySelector('[data-qb-add]')?.addEventListener('click', () => { if (busy || conflict) return; draft = readForm(form); if (draft.weekly.length < 14) draft.weekly.push({ weekday: 1, start: '09:00', end: '17:00' }); dirty = true; paint(); });
    config.querySelectorAll('[data-qb-remove]').forEach(button => button.addEventListener('click', () => { if (busy || conflict) return; draft = readForm(form); draft.weekly.splice(Number(button.dataset.qbRemove), 1); dirty = true; paint(); }));
    form?.addEventListener('submit', event => { event.preventDefault(); if (!active() || !value.canManage || busy || conflict) return; draft = readForm(form); dirty = true; if (!draft.calendarId || !timezone(draft.timezone) || draft.enabled && !draft.weekly.length) { failure = 'Choose an owned calendar, a valid time zone and at least one enabled day.'; paint(); return; } void mutate(() => client.save(draft, draftVersion), 'Availability saved.', true); });
    if (!busy && formFocus?.key) { const { key, position } = formFocus; formFocus = null; const field = [...config.querySelectorAll('input,select,button')].find(node => node.name === key || node.dataset.qbFocus === key); field?.focus({ preventScroll: true }); try { if (position[0] !== null) field?.setSelectionRange(...position); } catch {} }
  }
  function readForm(form) {
    const data = new FormData(form);
    return { calendarId: String(data.get('calendarId') || ''), timezone: String(data.get('timezone') || ''), durationMinutes: Number(data.get('durationMinutes')), bufferMinutes: Number(data.get('bufferMinutes')), minNoticeHours: Number(data.get('minNoticeHours')), horizonDays: Number(data.get('horizonDays')), enabled: data.has('enabled'), weekly: [...form.querySelectorAll('[data-qb-window]')].map((_, index) => ({ weekday: Number(data.get('weekday-' + index)), start: String(data.get('start-' + index) || ''), end: String(data.get('end-' + index) || '') })) };
  }
  async function refresh() {
    if (!active() || busy) return;
    const current = ++sequence; busy = true; failure = ''; paint();
    try { const result = await client.load(); if (!active() || current !== sequence) return; value = result; needsRead = false; if (!dirty) { draft = null; draftVersion = result.version; } if (!result.canManage) { draft = null; dirty = false; authorization = null; completion = null; try { popup?.close(); } catch {} } }
    catch (error) { if (active() && current === sequence) { value = null; failure = error.message; } }
    finally { if (active() && current === sequence) { busy = false; paint(); drainCompletion(); } }
  }
  async function mutate(work, success, reset = false) {
    if (!active() || busy || !value?.canManage) return;
    const current = ++sequence; busy = true; failure = ''; notice = ''; paint();
    try { const result = await work(); if (!active() || current !== sequence) return; value = result; notice = success; if (reset) { draft = null; dirty = false; conflict = false; } else if (!dirty) draft = null; }
    catch (error) { if (active() && current === sequence) { failure = error.message; if (error.status !== 400) { conflict = true; needsRead = true; } if ([401,403].includes(error.status)) { value = null; draft = null; dirty = false; } } }
    finally { if (active() && current === sequence) { busy = false; paint(); drainCompletion(); } }
  }
  async function connect() {
    if (!active() || !value?.canManage || !value.configured || busy || needsRead) return;
    try { popup?.close(); popup = win.open('about:blank', 'phantomforce-quick-booking', 'popup,width=560,height=760'); } catch { popup = null; }
    if (!popup) { failure = 'Allow the Google sign-in window, then choose Connect again.'; paint(); return; }
    busy = true; failure = ''; paint();
    try { authorization = await client.start(value.version); if (!active() || !client.active()) return; value = { ...value, version: authorization.version, pending: { attemptId: authorization.attemptId, expiresAt: authorization.expiresAt } }; popup.location.href = authorization.authorizationUrl; notice = 'Complete Google sign-in in the opened window, then refresh calendar access.'; }
    catch (error) { if (active()) { failure = error.message; authorization = null; needsRead = true; try { popup?.close(); } catch {} } }
    finally { if (active()) { busy = false; paint(); drainCompletion(); } }
  }
  async function receive(event) {
    const data = event.data;
    if (!active() || !client.active() || !authorization || event.source !== popup || event.origin !== authorization.callbackOrigin || data?.protocol !== 'phantomforce.gmail-oauth.v1' || data?.type !== 'authorization_response' || data.state !== authorization.state) return;
    const attempt = authorization; authorization = null; try { popup?.close(); } catch {} popup = null;
    if (data.error || !text(data.code, 8192) || !data.code) { failure = 'Google sign-in was not completed. Refresh to check the saved connection.'; paint(); return; }
    completion = () => client.complete({ attemptId: attempt.attemptId, state: attempt.state, code: data.code }); drainCompletion();
  }
  function drainCompletion() { if (!completion || busy || !active() || !value?.canManage) return; const work = completion; completion = null; void mutate(work, 'Google calendar access saved. Load owned calendars and review availability.', true); }
  async function more() {
    if (!active() || busy || value?.counts.nextOffset === null) return;
    const current = ++sequence; busy = true; failure = ''; paint();
    try { const result = await client.more(value.counts.nextOffset); if (!active() || current !== sequence) return; if (result.version !== value.version) throw new Error('The booking list changed. Refresh to load its current order before continuing.'); const ids = new Set(value.bookings.map(row => row.id)); value = { ...result, bookings: [...value.bookings, ...result.bookings.filter(row => !ids.has(row.id))] }; }
    catch (error) { if (active() && current === sequence) { failure = error.message; if ([401,403].includes(error.status)) value = null; } }
    finally { if (active() && current === sequence) { busy = false; paint(); drainCompletion(); } }
  }
  client = createQuickBookingClient({ ...options, isActive: active, onInvalidate: () => { controller.destroy(); options.onInvalidate?.(); } });
  win?.addEventListener('message', receive); refreshButton.addEventListener('click', () => { void refresh(); });
  void refresh(); return controller;
}
