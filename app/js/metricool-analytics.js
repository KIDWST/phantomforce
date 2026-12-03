/* Native, read-only Metricool authorization and bounded reports. All private
 * state is scoped to this mount/login and stays in memory. */
const TENANT = 'client-chicagoshots', ENDPOINT = '/api/business-workspaces/metricool', APP_ORIGIN = 'https://app.phantomforce.online';
const NETWORKS = Object.freeze({ instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok' });
const mounted = new WeakMap(), DAY = 86400000;
const invalid = () => { throw new Error('Metricool returned an unverified response. Check the connection again.'); };
const scopeChanged = () => Object.assign(new Error('The workspace or sign-in changed. Reopen Analytics.'), { name: 'AbortError' });
const integer = value => { if (!Number.isSafeInteger(value) || value < 0) invalid(); return value; };
function text(value, maximum = 2048) { if (typeof value !== 'string' || !value.trim() || value.length > maximum) invalid(); return value; }
function opaque(value, maximum = 512) { const result = text(value, maximum); if (!/^[\x21-\x7e]+$/u.test(result)) invalid(); return result; }
function stamp(value) { text(value, 80); if (!/^\d{4}-\d{2}-\d{2}T/u.test(value) || !Number.isFinite(Date.parse(value))) invalid(); day(value.slice(0, 10)); return new Date(value).toISOString(); }
function day(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) invalid(); return value; }
function brand(value) { if (!value || typeof value !== 'object') invalid(); return Object.freeze({ id: opaque(value.id, 180), name: text(value.name, 300) }); }
function envelope(value, tenant) { if (!value || value.ok !== true || value.tenant_id !== tenant) invalid(); }
export function parseMetricoolAnalytics(value, tenant = TENANT) {
  if (tenant !== TENANT) invalid();
  envelope(value, tenant);
  if (typeof value.canManage !== 'boolean') invalid();
  const c = value.connection;
  if (!c || !['disconnected', 'authorizing', 'authorized', 'ready', 'attention'].includes(c.state) || !Array.isArray(c.brands) || c.brands.length > 200 || typeof c.pending !== 'boolean') invalid();
  const brands = c.brands.map(brand); if (new Set(brands.map(row => row.id)).size !== brands.length) invalid();
  const selectedBrand = c.selectedBrand === null ? null : brand(c.selectedBrand);
  if (selectedBrand && !brands.some(row => row.id === selectedBrand.id)) invalid();
  const connection = Object.freeze({ state: c.state, version: integer(c.version), brands: Object.freeze(brands), selectedBrand,
    lastRefreshedAt: c.lastRefreshedAt === null ? null : stamp(c.lastRefreshedAt), pending: c.pending });
  let report = null;
  if (value.report !== null) {
    const r = value.report;
    if (!selectedBrand || !r || !Object.hasOwn(NETWORKS, r.network) || !Array.isArray(r.columns) || r.columns.length > 32 || !Array.isArray(r.rows) || r.rows.length > 1000 || r.rows.length && !r.columns.length || typeof r.partial !== 'boolean') invalid();
    const from = day(r.from), to = day(r.to), observedAt = stamp(r.observedAt);
    if (Date.parse(to) - Date.parse(from) !== 13 * DAY) invalid();
    let timezone;
    if (r.timezone !== undefined) {
      timezone = text(r.timezone, 100); if (!/^[A-Za-z][A-Za-z0-9_+./-]*$/u.test(timezone)) invalid();
      let parts; try { parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(observedAt)); } catch { invalid(); }
      const part = type => parts.find(value => value.type === type).value, observedDay = `${part('year')}-${part('month')}-${part('day')}`;
      if (to >= observedDay) invalid();
    }
    const columns = r.columns.map(column => Object.freeze({ id: text(column?.id, 180), label: text(column?.label, 180) }));
    if (new Set(columns.map(column => column.id)).size !== columns.length) invalid();
    const rows = r.rows.map(row => {
      if (!Array.isArray(row) || row.length !== columns.length) invalid();
      return Object.freeze(row.map(cell => { if (cell === null || typeof cell === 'number' && Number.isFinite(cell) || typeof cell === 'string' && cell.length <= 2048) return cell; invalid(); }));
    });
    report = Object.freeze({ network: r.network, from, to, observedAt, ...(timezone ? { timezone } : {}), columns: Object.freeze(columns), rows: Object.freeze(rows), partial: r.partial });
  }
  if (c.state === 'ready' && (!selectedBrand || !report) || c.state === 'disconnected' && (brands.length || selectedBrand || report || c.pending)) invalid();
  return Object.freeze({ ok: true, tenant_id: tenant, canManage: value.canManage, connection, report });
}
function startReceipt(value) {
  const state = opaque(value?.state), attemptId = opaque(value?.attemptId, 180);
  let url; try { url = new URL(text(value.authorizationUrl, 8192)); } catch { invalid(); }
  if (url.origin !== 'https://app.metricool.com' || url.pathname !== '/oauth/authorize' || url.username || url.password || url.hash
    || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) invalid();
  return Object.freeze({ authorizationUrl: url.href, state, attemptId });
}
function parseStart(value, tenant) { envelope(value, tenant); return startReceipt(value); }
export function createMetricoolAnalyticsClient(options) {
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity, isActive = () => true,
    fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {} } = options;
  const readScope = () => [getTenant(), getToken() || '', getSessionId() || '', getIdentity?.() ?? null], original = readScope();
  const captured = JSON.stringify(original), scope = () => JSON.stringify(readScope()), [tenant, token, session] = original, controllers = new Set(); let disposed = false;
  if (tenant !== TENANT) throw Object.assign(new Error('Metricool analytics is available in the ChicagoShots workspace.'), { status: 403 });
  function active() { try { return !disposed && isActive() && scope() === captured; } catch { return false; } }
  function stop(reason, notify = true) { if (disposed) return; disposed = true; for (const c of controllers) c.abort(); controllers.clear();
    for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.removeEventListener(name, invalidate);
    eventTarget?.removeEventListener('storage', storage); if (notify) onInvalidate(reason); }
  const invalidate = () => stop(scopeChanged()), storage = () => { if (!active()) invalidate(); };
  for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.addEventListener(name, invalidate);
  eventTarget?.addEventListener('storage', storage);
  async function request(path = '', body) {
    if (!active()) { invalidate(); throw scopeChanged(); }
    const controller = new AbortController(); controllers.add(controller); let timer, reader;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); void reader?.cancel().catch(() => {}); reject(new Error('Metricool timed out. Check the connection before trying again.')); }, 20000); });
    try {
      return await Promise.race([(async () => {
        const response = await fetcher(ENDPOINT + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: controller.signal,
          headers: { 'x-phantomforce-business': tenant, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { 'x-phantomforce-session': session } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        if (!active()) { void response.body?.cancel().catch(() => {}); invalidate(); throw scopeChanged(); }
        if ([401, 403].includes(response.status)) { const error = Object.assign(new Error(response.status === 401 ? 'Sign in again to open Metricool analytics.' : 'Current ChicagoShots owner or administrator access is required.'), { status: response.status }); void response.body?.cancel().catch(() => {}); stop(error); throw error; }
        if (!response.ok) { void response.body?.cancel().catch(() => {}); throw Object.assign(new Error(response.status === 409 ? 'This connection changed. Check its current status before trying again.' : 'Metricool is unavailable. Check the connection before trying again.'), { status: response.status }); }
        let payload;
        if (response.body?.getReader) {
          reader = response.body.getReader(); const chunks = []; let size = 0;
          while (true) { const part = await reader.read(); if (!active()) { invalidate(); throw scopeChanged(); } if (part.done) break; size += part.value.byteLength; if (size > 1024 * 1024) invalid(); chunks.push(part.value); }
          const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
          payload = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
        } else { payload = await response.json(); if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 1024 * 1024) invalid(); }
        if (!active()) { invalidate(); throw scopeChanged(); }
        const parsed = path === '/start' ? parseStart(payload, tenant) : parseMetricoolAnalytics(payload, tenant);
        if (!active()) { invalidate(); throw scopeChanged(); } return parsed;
      })(), deadline]);
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) { stop(error); throw error; }
      if (!active()) { invalidate(); throw scopeChanged(); }
      if (error?.status === 409) throw error;
      throw new Error('Metricool data could not be verified. Check the connection before trying again.');
    } finally { clearTimeout(timer); controllers.delete(controller); void reader?.cancel().catch(() => {}); }
  }
  const version = value => integer(value);
  return { active, load: () => request(), start: expectedVersion => request('/start', { expectedVersion: version(expectedVersion) }),
    complete: raw => { const input = { attemptId: opaque(raw.attemptId, 180), state: opaque(raw.state), code: opaque(raw.code, 8192) }; return request('/complete', input); },
    accounts: expectedVersion => request('/accounts', { expectedVersion: version(expectedVersion) }),
    select: (expectedVersion, brandId) => request('/select', { expectedVersion: version(expectedVersion), brandId: opaque(brandId, 180) }),
    refresh: (expectedVersion, network) => { if (!Object.hasOwn(NETWORKS, network)) invalid(); return request('/refresh', { expectedVersion: version(expectedVersion), network }); },
    disconnect: expectedVersion => request('/disconnect', { expectedVersion: version(expectedVersion) }), destroy: () => stop(null, false) };
}

/** The popup belongs to exactly one user gesture and one native attempt. */
export function createMetricoolPopupFlow({ client, windowObject = globalThis.window, onWaiting = () => {}, onComplete = () => {}, onError = () => {} }) {
  let current = null, disposed = false;
  function close() { const flow = current; current = null; if (!flow) return; clearTimeout(flow.timer); windowObject.removeEventListener('message', flow.listener); try { flow.popup.close(); } catch {} flow.state = flow.attemptId = ''; }
  function live(flow) { return !disposed && current === flow && client.active(); }
  return { get pending() { return current !== null; }, close,
    async start(version) {
      if (disposed || current || !client.active()) throw scopeChanged();
      if (windowObject.location.origin !== APP_ORIGIN) throw new Error('Open Analytics in the PhantomForce app to connect Metricool.');
      let popup; try { popup = windowObject.open('about:blank', 'pf-metricool-' + crypto.randomUUID(), 'popup,width=720,height=760'); } catch {}
      if (!popup) throw new Error('Sign-in was blocked. Allow pop-ups for this application and try again.');
      const flow = { popup, state: '', attemptId: '', listener: null, timer: null, accepted: false }; current = flow;
      try {
        const receipt = startReceipt(await client.start(version)); if (!live(flow)) { close(); throw scopeChanged(); }
        if (popup.closed) { close(); throw new Error('The sign-in window closed. Check the connection before starting again.'); }
        Object.assign(flow, receipt);
        flow.listener = event => {
          if (!live(flow) || flow.accepted || event.origin !== windowObject.location.origin || event.source !== popup || !event.data || event.data.type !== 'phantomforce:metricool:callback' || event.data.state !== flow.state) return;
          if (event.data.attemptId !== undefined && event.data.attemptId !== flow.attemptId) return;
          if (event.data.error) { close(); onError(new Error('Metricool sign-in was not completed. Connect again when ready.')); return; }
          let code; try { code = opaque(event.data.code, 8192); } catch { close(); onError(new Error('The Metricool sign-in response could not be verified. Connect again.')); return; }
          flow.accepted = true; windowObject.removeEventListener('message', flow.listener);
          void client.complete({ attemptId: flow.attemptId, state: flow.state, code }).then(value => { if (live(flow)) { close(); onComplete(value); } }, error => { if (live(flow)) { close(); onError(error); } });
        };
        windowObject.addEventListener('message', flow.listener);
        flow.timer = setTimeout(() => { if (live(flow)) { close(); onError(new Error('Sign-in expired. Check the connection and start again.')); } }, 10 * 60_000);
        popup.location.replace(receipt.authorizationUrl); onWaiting();
      } catch (error) { if (current === flow) close(); throw error; }
    }, destroy() { disposed = true; close(); } };
}

export function renderMetricoolAnalytics(container, options) {
  mounted.get(container)?.destroy();
  const document = container.ownerDocument, windowObject = options.windowObject || globalThis.window, getTenant = options.getTenant, canMutate = windowObject.location.origin === APP_ORIGIN;
  let disposed = false, client, popup, observer, generation = 0, data = null, busy = false, error = '', notice = '', selectedNetwork = 'instagram', focusTargets = new Map();
  const element = (tag, className, content) => { const node = document.createElement(tag); if (className) node.className = className; if (content !== undefined) node.textContent = content; return node; };
  const active = () => !disposed && mounted.get(container) === controller && container.isConnected && (options.isActive?.() ?? true) && (client?.active() ?? getTenant() === TENANT);
  function destroy() { if (disposed) return; disposed = true; generation++; popup?.destroy(); client?.destroy(); observer?.disconnect(); data = null;
    if (mounted.get(container) === controller) { mounted.delete(container); container.replaceChildren(); } }
  const controller = { active, destroy }; mounted.set(container, controller);
  if (getTenant() !== TENANT) { container.replaceChildren(element('p', 'an-source-note', 'Metricool analytics is available in the ChicagoShots workspace.')); return controller; }
  function invalidated(reason) { destroy(); if (container.isConnected && [401, 403].includes(reason?.status) && getTenant() === TENANT) { const warning = element('p', 'an-source-note', reason.message); warning.setAttribute('role', 'alert'); container.replaceChildren(warning); } }
  client = createMetricoolAnalyticsClient({ ...options, eventTarget: options.eventTarget || windowObject, isActive: () => !disposed && container.isConnected && (options.isActive?.() ?? true), onInvalidate: invalidated });
  popup = createMetricoolPopupFlow({ client, windowObject,
    onWaiting() { if (active()) { busy = false; notice = 'Finish sign-in in the Metricool window, then select a brand here.'; paint(); } },
    onComplete(value) { if (active()) { generation++; busy = false; data = value; notice = 'Metricool authorized. Choose the ChicagoShots brand explicitly.'; error = ''; paint(); } },
    onError(failure) { if (active()) { generation++; busy = false; data = null; error = failure.message; notice = ''; paint(); } } });
  if (typeof MutationObserver !== 'undefined') { observer = new MutationObserver(() => { if (!active()) destroy(); }); observer.observe(document.documentElement, { childList: true, subtree: true }); }
  function button(label, action, key, disabled = busy) { const node = element('button', 'btn', label); node.type = 'button'; node.disabled = disabled; node.dataset.metricoolAction = key; node.addEventListener('click', action); focusTargets.set(key, node); return node; }
  async function run(operation, success = '', focusKey = '') {
    if (!active() || busy) return; const own = ++generation; busy = true; error = notice = ''; data = null; paint();
    try { const value = await operation(); if (active() && generation === own) { data = value; notice = success; } }
    catch (failure) { if (active() && generation === own && failure.name !== 'AbortError') error = failure.message; }
    finally { if (active() && generation === own) { busy = false; paint(); if (focusKey) (focusTargets.get(focusKey) || focusTargets.get('check'))?.focus({ preventScroll: true }); } }
  }
  function checkConnection() { popup.close(); void run(() => client.load(), '', 'check'); }
  function paint() {
    if (!active()) { destroy(); return; }
    focusTargets = new Map();
    const panel = element('section', 'ch-card metricool-analytics'); panel.dataset.metricoolAnalytics = ''; panel.setAttribute('aria-label', 'Metricool analytics'); panel.setAttribute('aria-busy', String(busy));
    const heading = element('header', 'ch-card-h'), title = element('div'); title.append(element('p', 'ch-eyebrow', 'ChicagoShots'), element('h2', '', 'Metricool analytics')); heading.append(title); panel.append(heading);
    panel.append(element('p', 'an-source-note', 'Read-only reports from your Metricool account into ChicagoShots. This connection is separate from ChatGPT. $0 setup; no publishing or paid upgrade.'));
    const status = element('p', 'an-source-note', busy ? 'Checking Metricool…' : popup.pending ? 'Waiting for Metricool sign-in.' : !data ? 'Connection status is unverified.' : ({ disconnected: 'Metricool is not connected.', authorizing: 'Metricool sign-in is unfinished.', authorized: 'Metricool authorization is saved.', ready: 'A Metricool report is available.', attention: 'Metricool needs attention. Check the connection or authorize again.' })[data.connection.state]); status.setAttribute('role', 'status'); panel.append(status);
    if (error) { const message = element('p', 'an-source-note', error); message.setAttribute('role', 'alert'); panel.append(message); }
    if (notice) { const message = element('p', 'an-source-note', notice); message.setAttribute('role', 'status'); panel.append(message); }
    const controls = element('div', 'an-source-actions'); controls.append(button(popup.pending ? 'Close sign-in and check status' : 'Check connection', checkConnection, 'check'));
    if (data && !popup.pending) {
      const c = data.connection, canWrite = canMutate && data.canManage;
      if (!data.canManage) panel.append(element('p', 'an-source-note', 'Read-only access. Saved reports are available; connection changes and report refreshes are unavailable for this sign-in.'));
      if (canWrite) controls.append(button(c.state === 'disconnected' ? 'Connect Metricool' : c.pending ? 'Start sign-in again' : 'Reconnect Metricool', () => {
        if (!active() || busy || popup.pending) return; const version = c.version; busy = true; data = null; error = notice = ''; paint();
        // popup.start opens synchronously before its first awaited native POST.
        void popup.start(version).catch(failure => { if (active()) { busy = false; error = failure.message; paint(); } });
      }, 'connect'));
      if (canWrite && c.state !== 'disconnected') controls.append(button('Disconnect Metricool', () => void run(() => client.disconnect(c.version), 'Metricool disconnected from ChicagoShots.', 'connect'), 'disconnect'));
      if (canWrite && ['authorized', 'ready', 'attention'].includes(c.state)) controls.append(button('Refresh accounts', () => void run(() => client.accounts(c.version), 'Metricool accounts refreshed. Choose the ChicagoShots brand explicitly.', 'accounts'), 'accounts'));
      if (!canMutate) {
        panel.append(element('p', 'an-source-note', 'To connect or change Metricool, open the PhantomForce app, select ChicagoShots and choose Metricool in Analytics.'));
        const link = element('a', 'btn', 'Open Analytics in PhantomForce app'); link.href = APP_ORIGIN + '/app/#ws/analytics'; panel.append(link);
      }
      if (canWrite && c.brands.length) {
        const form = element('form', 'an-shared-form'); form.setAttribute('aria-label', 'Choose Metricool brand');
        const label = element('label', '', 'Metricool brand'), select = element('select'); select.name = 'brandId'; select.required = true; select.disabled = busy;
        const empty = element('option', '', 'Choose the ChicagoShots brand…'); empty.value = ''; select.append(empty);
        for (const row of c.brands) { const option = element('option', '', row.name); option.value = row.id; select.append(option); }
        // Never select even the first returned brand on the user's behalf.
        select.value = ''; label.append(select); form.append(label);
        const submit = element('button', 'btn btn-primary', 'Use selected brand'); submit.type = 'submit'; submit.disabled = busy; form.append(submit);
        focusTargets.set('select', submit);
        form.addEventListener('submit', event => { event.preventDefault(); if (!select.value || !c.brands.some(row => row.id === select.value)) return; const brandId = select.value; void run(() => client.select(c.version, brandId), 'Brand selected. Choose a network and refresh its report.', 'select'); }); panel.append(form);
      } else if (!c.brands.length && ['authorized', 'attention'].includes(c.state)) panel.append(element('p', 'an-source-note', 'No Metricool brands were returned. Check the brands available to your Metricool account.'));
      if (c.selectedBrand) {
        panel.append(element('p', 'an-source-note', 'Selected brand: ' + c.selectedBrand.name));
        if (canWrite) {
        const form = element('form', 'an-shared-form'), label = element('label', '', 'Network'), select = element('select'); select.name = 'network'; select.disabled = busy;
        for (const [key, name] of Object.entries(NETWORKS)) { const option = element('option', '', name); option.value = key; select.append(option); } select.value = selectedNetwork;
        select.addEventListener('change', () => { selectedNetwork = select.value; }); label.append(select); form.append(label, element('p', '', 'Refresh is manual and requests 14 complete calendar days using the brand’s reporting dates. The current partial day is excluded.'));
        const submit = element('button', 'btn btn-primary', 'Refresh report'); submit.type = 'submit'; submit.disabled = busy; form.append(submit);
        focusTargets.set('refresh', submit);
        form.addEventListener('submit', event => { event.preventDefault(); const network = select.value; if (Object.hasOwn(NETWORKS, network)) void run(() => client.refresh(c.version, network), 'Report refreshed from Metricool.', 'refresh'); }); panel.append(form);
        }
      }
      if (c.lastRefreshedAt) panel.append(element('p', 'an-source-note', 'Last refresh: ' + new Date(c.lastRefreshedAt).toLocaleString() + '.'));
      if (data.report) {
        const r = data.report, period = r.from + ' – ' + r.to + ' · ' + (r.timezone || 'Dates as reported by Metricool');
        panel.append(element('h3', '', NETWORKS[r.network] + ' report'), element('p', 'an-source-note', period + ' · observed ' + new Date(r.observedAt).toLocaleString() + '.'));
        if (r.partial) { const note = element('p', 'an-source-note', 'Partial report. Only the returned rows are shown.'); note.setAttribute('role', 'status'); panel.append(note); }
        if (!r.rows.length) panel.append(element('p', 'an-source-note', 'No rows were returned for this period. No values have been substituted.'));
        else {
          const region = element('div', 'metricool-report-table'); region.tabIndex = 0; region.setAttribute('role', 'region'); region.setAttribute('aria-label', NETWORKS[r.network] + ' returned report rows');
          const table = element('table'), caption = element('caption', '', NETWORKS[r.network] + ' · ' + period), head = element('thead'), header = element('tr');
          for (const column of r.columns) { const th = element('th', '', column.label); th.scope = 'col'; header.append(th); } head.append(header);
          const body = element('tbody'); for (const row of r.rows) { const tr = element('tr'); for (const value of row) tr.append(element('td', '', value === null ? 'Unavailable' : String(value))); body.append(tr); }
          table.append(caption, head, body); region.append(table); panel.append(region);
        }
      } else if (c.selectedBrand) panel.append(element('p', 'an-source-note', canWrite ? 'No verified report is loaded. Choose a network and refresh it.' : 'No verified report is loaded.'));
    }
    panel.append(controls); container.replaceChildren(panel);
  }
  paint(); void run(() => client.load()); return controller;
}
