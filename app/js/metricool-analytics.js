/* Native, read-only Metricool authorization and bounded reports. All private
 * state is scoped to this mount/login and stays in memory. */
import { projectMetricoolChart } from './metricool-chart-data.js?v=phantom-live-20261221-426';
import { mountMetricoolVideoLibrary, parseMetricoolVideos } from './metricool-video-library.js?v=phantom-live-20261221-426';
const TENANT = 'client-chicagoshots', ENDPOINT = '/api/business-workspaces/metricool';
export const METRICOOL_APP_ORIGIN = 'https://app.phantomforce.online';
const NETWORKS = Object.freeze({ instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok' });
const SUMMARY_METRICS = new Set(['views', 'reach', 'audience', 'reels']);
const mounted = new WeakMap(), DAY = 86400000;
const invalid = () => { throw new Error('Metricool returned an unverified response. Check the connection again.'); };
const scopeChanged = () => Object.assign(new Error('The workspace or sign-in changed. Reopen Analytics.'), { name: 'AbortError' });
const recoveryMessages = {
  METRICOOL_AUTH_REQUIRED: 'Metricool sign-in needs to be renewed.',
  METRICOOL_SCOPE_REQUIRED: 'Metricool needs approval to read analytics.',
  METRICOOL_BRAND_REQUIRED: 'The saved brand is no longer available. Review the Metricool account and brand.',
};
export const metricoolRecoveryMessage = code =>
  typeof code === 'string' && Object.hasOwn(recoveryMessages, code) ? recoveryMessages[code] : undefined;
const integer = value => { if (!Number.isSafeInteger(value) || value < 0) invalid(); return value; };
function text(value, maximum = 2048) { if (typeof value !== 'string' || !value.trim() || value.length > maximum) invalid(); return value; }
function opaque(value, maximum = 512) { const result = text(value, maximum); if (!/^[\x21-\x7e]+$/u.test(result)) invalid(); return result; }
function stamp(value) { text(value, 80); if (!/^\d{4}-\d{2}-\d{2}T/u.test(value) || !Number.isFinite(Date.parse(value))) invalid(); day(value.slice(0, 10)); return new Date(value).toISOString(); }
function day(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) invalid(); return value; }
function brand(value) { if (!value || typeof value !== 'object') invalid(); return Object.freeze({ id: opaque(value.id, 180), name: text(value.name, 300) }); }
function networks(value) { if (!Array.isArray(value) || value.length > 4 || value.some(key => !Object.hasOwn(NETWORKS, key)) || new Set(value).size !== value.length) invalid(); return Object.freeze(value.slice()); }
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
  const linkedNetworks = c.networks === undefined ? undefined : networks(c.networks);
  const connection = Object.freeze({ state: c.state, version: integer(c.version), brands: Object.freeze(brands), selectedBrand,
    lastRefreshedAt: c.lastRefreshedAt === null ? null : stamp(c.lastRefreshedAt), pending: c.pending,
    ...(linkedNetworks === undefined ? {} : { networks: linkedNetworks }) });
  function parseReport(r) {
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
    return Object.freeze({ network: r.network, from, to, observedAt, ...(timezone ? { timezone } : {}), columns: Object.freeze(columns), rows: Object.freeze(rows), partial: r.partial });
  }
  const report = value.report === null ? null : parseReport(value.report);
  if (value.reports !== undefined && (!Array.isArray(value.reports) || value.reports.length > 4)) invalid();
  const reports = value.reports === undefined ? (report ? [report] : []) : value.reports.map(parseReport);
  if (new Set(reports.map(row => row.network)).size !== reports.length || report && value.reports !== undefined && !reports.some(row => row.network === report.network)) invalid();
  if (c.state === 'ready' && (!selectedBrand || !reports.length) || c.state === 'disconnected' && (brands.length || selectedBrand || reports.length || c.pending || linkedNetworks?.length)) invalid();
  return Object.freeze({ ok: true, tenant_id: tenant, canManage: value.canManage, connection, report, reports: Object.freeze(reports) });
}
function startReceipt(value) {
  const state = opaque(value?.state), attemptId = opaque(value?.attemptId, 180);
  let url; try { url = new URL(text(value.authorizationUrl, 8192)); } catch { invalid(); }
  if (url.origin !== 'https://app.metricool.com' || url.pathname !== '/oauth/authorize' || url.username || url.password || url.hash
    || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) invalid();
  return Object.freeze({ authorizationUrl: url.href, state, attemptId });
}
function parseStart(value, tenant) { envelope(value, tenant); return startReceipt(value); }
function parseSummary(value, tenant, input) {
  envelope(value, tenant);
  const summary = value.summary;
  if (value.canManage !== true || integer(value.connection?.version) !== input.expectedVersion ||
      summary?.network !== input.network || !['channel-report', 'content-results'].includes(summary.source) ||
      !['ai', 'report'].includes(summary.method) || !summary.observedAt ||
      (input.observedAt === undefined ? summary.source !== 'content-results' :
        summary.source !== 'channel-report' || stamp(summary.observedAt) !== input.observedAt) ||
      (input.metric !== undefined && summary.metric !== input.metric)) invalid();
  stamp(summary.observedAt);
  return {
    method: summary.method, text: text(summary.text, 640).trim(),
    ...(input.metric === undefined ? {} : { metric: summary.metric }),
  };
}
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
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => {
      reject(Object.assign(new Error(path === '/summary' ? 'AI timed out. Try the summary again.' : 'Metricool timed out. Try the report again.'), { code: 'metricool_timeout' }));
      controller.abort(); void reader?.cancel().catch(() => {});
    }, path === '/summary' ? 45000 : 20000); });
    async function readJson(response, maximum) {
      if (!response.body?.getReader) {
        const payload = await response.json();
        if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > maximum) invalid();
        return payload;
      }
      reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (!active()) { invalidate(); throw scopeChanged(); }
        if (part.done) break;
        size += part.value.byteLength;
        if (size > maximum) invalid();
        chunks.push(part.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
    }
    async function recoveryCode(response) {
      if (!response.body?.getReader || !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('Content-Type') || '')) return;
      const grantFailure = response.status === 503 && ['/accounts', '/refresh', '/complete'].includes(path);
      const missingBrand = response.status === 409 && path === '/refresh';
      if (!grantFailure && !missingBrand) return;
      let payload;
      try { payload = await readJson(response, 4096); } catch { return; }
      if (payload?.ok !== false) return;
      const code = payload.code;
      if ((grantFailure && ['METRICOOL_AUTH_REQUIRED', 'METRICOOL_SCOPE_REQUIRED'].includes(code)) ||
          (missingBrand && code === 'METRICOOL_BRAND_REQUIRED')) return code;
    }
    try {
      return await Promise.race([(async () => {
        const response = await fetcher(ENDPOINT + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: controller.signal,
          headers: { 'x-phantomforce-business': tenant, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { 'x-phantomforce-session': session } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        if (!active()) { void response.body?.cancel().catch(() => {}); invalidate(); throw scopeChanged(); }
        if ([401, 403].includes(response.status)) { const error = Object.assign(new Error(response.status === 401 ? 'Sign in again to open Metricool analytics.' : 'Current ChicagoShots owner or administrator access is required.'), { status: response.status }); void response.body?.cancel().catch(() => {}); stop(error); throw error; }
        if (!response.ok) {
          const code = await recoveryCode(response);
          if (!reader) void response.body?.cancel().catch(() => {});
          if (code) throw Object.assign(new Error(metricoolRecoveryMessage(code)), { status: response.status, code });
          throw Object.assign(new Error(response.status === 409 ? 'This connection changed. Check its current status before trying again.' :
            'Metricool is unavailable. Check the connection before trying again.'), { status: response.status });
        }
        const payload = await readJson(response, 1024 * 1024);
        if (!active()) { invalidate(); throw scopeChanged(); }
        const parsed = path === '/summary' ? parseSummary(payload, tenant, body)
          : path === '/start' ? parseStart(payload, tenant) : path === '/videos' ? parseMetricoolVideos(payload, tenant) : parseMetricoolAnalytics(payload, tenant);
        if (!active()) { invalidate(); throw scopeChanged(); } return parsed;
      })(), deadline]);
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) { stop(error); throw error; }
      if (!active()) { invalidate(); throw scopeChanged(); }
      if (error?.status === 409 || error?.code === 'metricool_timeout' || metricoolRecoveryMessage(error?.code)) throw error;
      if (error?.status === 429) throw Object.assign(new Error('Metricool is limiting requests. Try again in a few minutes.'), { status: 429 });
      throw Object.assign(new Error('Metricool data could not be verified. Check the connection before trying again.'), Number.isInteger(error?.status) ? { status: error.status } : {});
    } finally { clearTimeout(timer); controllers.delete(controller); void reader?.cancel().catch(() => {}); }
  }
  const version = value => integer(value);
  return { active, load: () => request(), start: expectedVersion => request('/start', { expectedVersion: version(expectedVersion) }),
    complete: raw => { const input = { attemptId: opaque(raw.attemptId, 180), state: opaque(raw.state), code: opaque(raw.code, 8192) }; return request('/complete', input); },
    accounts: expectedVersion => request('/accounts', { expectedVersion: version(expectedVersion) }),
    select: (expectedVersion, brandId) => request('/select', { expectedVersion: version(expectedVersion), brandId: opaque(brandId, 180) }),
    refresh: (expectedVersion, network) => { if (!Object.hasOwn(NETWORKS, network)) invalid(); return request('/refresh', { expectedVersion: version(expectedVersion), network }); },
    summary(expectedVersion, network, observedAt, metric) {
      if (!Object.hasOwn(NETWORKS, network) || (metric !== undefined && !SUMMARY_METRICS.has(metric)) ||
          metric === 'reels' && network !== 'facebook' || observedAt !== undefined && typeof observedAt !== 'string') invalid();
      return request('/summary', {
        expectedVersion: version(expectedVersion), network,
        ...(observedAt === undefined ? {} : { observedAt: stamp(observedAt) }),
        ...(metric === undefined ? {} : { metric }),
      });
    },
    videos: (expectedVersion, network, days = 30) => { if (!Object.hasOwn(NETWORKS, network) || ![14, 30, 90, 365].includes(days)) invalid(); return request('/videos', { expectedVersion: version(expectedVersion), network, days }); },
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
      if (windowObject.location.origin !== METRICOOL_APP_ORIGIN) throw new Error('Open Analytics in the PhantomForce app to connect Metricool.');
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

/** Refreshes confirmed networks in order, carrying the current custody version through each request. */
export async function refreshMetricoolReports(client, snapshot, {
  network, shouldRefresh, isActive = () => true, onUpdate, onProgress, onNetworkFailure,
} = {}) {
  const result = { completed: 0, failed: 0, notice: '', error: '', blocked: null };
  const brandId = snapshot?.connection.selectedBrand?.id;
  let data = snapshot;
  const sameBrand = () => data?.connection.selectedBrand?.id === brandId && data.canManage && !data.connection.pending;
  if (!isActive() || !brandId || !sameBrand() || (network && !data.connection.networks?.includes(network))) return result;
  const update = value => {
    data = value;
    onUpdate?.(value);
  };
  const changed = () => new Error('The selected brand or access changed. Check the connection before refreshing.');
  function showRecovery(failure) {
    const message = metricoolRecoveryMessage(failure.code);
    if (!message || !data?.canManage || data.connection.pending || data.connection.state === 'disconnected') return false;
    const selected = data.connection.selectedBrand?.id;
    const brandRequired = failure.code === 'METRICOOL_BRAND_REQUIRED';
    if (brandRequired ? selected !== undefined : selected !== brandId) return false;
    result.blocked = failure.code;
    result.error = message + (data.reports.length ? ' Showing saved reports.' : '');
    return true;
  }
  async function recheck() {
    let current;
    try { current = await client.load(); }
    catch (failure) {
      throw Object.assign(new Error('Current access could not be checked.'), {
        recheckFailed: true, name: failure.name, status: failure.status,
      });
    }
    if (isActive()) update(current);
  }

  try {
    if (!network) {
      onProgress?.('accounts');
      // A previous report does not establish current connected account inventory.
      const inventory = await client.accounts(data.connection.version);
      if (!isActive()) return result;
      update(inventory);
      if (!sameBrand()) {
        if (!showRecovery({ code: 'METRICOOL_BRAND_REQUIRED' })) result.error = changed().message;
        return result;
      }
    }
    const targets = network ? [network] : (data.connection.networks || []).slice();
    if (!targets.length) result.notice = data.connection.networks === undefined
      ? 'Metricool did not confirm connected accounts. No reports were refreshed.'
      : 'No supported accounts are connected to this brand. No reports were refreshed.';
    for (const target of targets) {
      if (!isActive() || !sameBrand()) break;
      if (!data.connection.networks?.includes(target) || (shouldRefresh && !shouldRefresh(target, data))) continue;
      onProgress?.(target);
      let value;
      try {
        value = await client.refresh(data.connection.version, target);
      } catch (failure) {
        if (!isActive() || failure.name === 'AbortError') return result;
        if ([401, 403].includes(failure.status)) throw failure;
        if ([409, 429].includes(failure.status)) result.blocked = failure.status;
        // A failed provider operation can still advance the private version.
        await recheck();
        if (!isActive()) return result;
        if (showRecovery(failure)) {
          result.failed++;
          if (sameBrand()) onNetworkFailure?.(target, 'This report was not refreshed.', failure);
          return result;
        }
        if (!sameBrand()) {
          result.error = changed().message;
          return result;
        }
        onNetworkFailure?.(target, failure.status === 409 ? 'The connection changed. Review this saved report before retrying.'
          : failure.status === 429 ? 'Metricool is limiting requests. This saved report was not refreshed.'
            : 'Refresh failed. Showing the last saved report when available.', failure);
        result.failed++;
        if (result.blocked) {
          result.error = 'Refresh stopped. Check the connection before trying the remaining accounts.';
          break;
        }
        continue;
      }
      if (!isActive()) return result;
      update(value);
      if (!sameBrand()) throw changed();
      result.completed++;
    }
    if (isActive() && result.completed + result.failed) {
      const { completed, failed } = result;
      result.notice = String(completed) + (completed === 1 ? ' report' : ' reports') + ' refreshed.' +
        (failed ? ' ' + failed + (failed === 1 ? ' account needs' : ' accounts need') + ' attention.' : '');
    }
  } catch (failure) {
    if (!isActive() || failure.name === 'AbortError') return result;
    if ([409, 429].includes(failure.status)) result.blocked = failure.status;
    // Keep only reports read under current authority after a batch-level failure.
    try {
      if (failure.recheckFailed || [401, 403].includes(failure.status)) throw failure;
      await recheck();
      if (isActive() && !showRecovery(failure)) {
        result.error = 'Accounts could not all be refreshed.' +
          (data?.reports.length ? ' Showing currently authorized saved reports.' : ' Check the connection again.');
      }
    } catch (unverified) {
      if (isActive()) {
        update(null);
        if ([401, 403].includes(unverified.status)) result.blocked = unverified.status;
        result.error = 'Current Metricool access could not be verified. Check the connection again.';
      }
    }
  }
  return result;
}

export function renderMetricoolAnalytics(container, options) {
  mounted.get(container)?.destroy();
  const document = container.ownerDocument, windowObject = options.windowObject || globalThis.window, getTenant = options.getTenant, canMutate = windowObject.location.origin === METRICOOL_APP_ORIGIN;
  const openSettingsOnLoad = canMutate && options.openSettingsOnLoad === true;
  let disposed = false, client, popup, observer, generation = 0, data = null, busy = false, error = '', notice = '', view = 'all',
    busyNetwork = '', settingsOpen = false, focusTargets = new Map(), hydrationChecked = openSettingsOnLoad, surface = options.initialView || 'overview', videoMount = null, videoBusy = false;
  let focusSettingsOnLoad = openSettingsOnLoad, connectionRecovery = false;
  const failures = new Map(), selectedMetrics = new Map(), inspectionDates = new Map();
  const element = (tag, className, content) => { const node = document.createElement(tag); if (className) node.className = className; if (content !== undefined) node.textContent = content; return node; };
  const active = () => !disposed && mounted.get(container) === controller && container.isConnected && (options.isActive?.() ?? true) && (client?.active() ?? getTenant() === TENANT);
  function destroy() { if (disposed) return; disposed = true; generation++; videoMount?.controller.destroy(); videoMount = null; popup?.destroy(); client?.destroy(); observer?.disconnect(); data = null; failures.clear();
    if (mounted.get(container) === controller) { mounted.delete(container); container.replaceChildren(); } }
  const controller = { active, destroy }; mounted.set(container, controller);
  if (getTenant() !== TENANT) { container.replaceChildren(element('p', 'an-source-note', 'Metricool analytics is available in the ChicagoShots workspace.')); return controller; }
  function invalidated(reason) { destroy(); if (container.isConnected && [401, 403].includes(reason?.status) && getTenant() === TENANT) { const warning = element('p', 'an-source-note', reason.message); warning.setAttribute('role', 'alert'); container.replaceChildren(warning); } }
  client = createMetricoolAnalyticsClient({ ...options, eventTarget: options.eventTarget || windowObject, isActive: () => !disposed && container.isConnected && (options.isActive?.() ?? true), onInvalidate: invalidated });
  popup = createMetricoolPopupFlow({ client, windowObject,
    onWaiting() { if (active()) { busy = false; paint(); } },
    onComplete(value) {
      if (!active()) return;
      generation++; busy = false; apply(value); error = '';
      connectionRecovery = false;
      notice = value.connection.selectedBrand ? 'Metricool reconnected. You can refresh reports now.' : 'Metricool authorized. Choose the ChicagoShots brand explicitly.';
      settingsOpen = true; paint(); focus('settings', true);
    },
    onError: verifyConnectionAfterFailure,
  });
  if (typeof MutationObserver !== 'undefined') { observer = new MutationObserver(() => { if (!active()) destroy(); }); observer.observe(document.documentElement, { childList: true, subtree: true }); }
  function button(label, action, key, disabled = busy) { const node = element('button', 'btn', label); node.type = 'button'; node.disabled = disabled; node.dataset.metricoolAction = key; node.addEventListener('click', action); focusTargets.set(key, node); return node; }
  function apply(value) {
    if (data?.connection.selectedBrand?.id !== value.connection.selectedBrand?.id) { failures.clear(); selectedMetrics.clear(); inspectionDates.clear(); view = 'all'; settingsOpen = false; connectionRecovery = false; videoMount?.controller.destroy(); videoMount = null; videoBusy = false; }
    data = value;
  }
  const keys = () => Object.keys(NETWORKS).filter(key => data?.connection.networks?.includes(key) || data?.reports.some(report => report.network === key));
  function focus(key, scroll = false) { (focusTargets.get(key) || focusTargets.get('check'))?.focus({ preventScroll: !scroll }); }
  async function run(operation, success = '', focusKey = '', connectionFailure) {
    if (!active() || busy || videoBusy || popup.pending) return;
    const own = ++generation, previousBrand = data?.connection.selectedBrand?.id;
    busy = true; error = notice = ''; data = null; failures.clear(); paint();
    try {
      const value = await operation();
      if (active() && generation === own) {
        apply(value); notice = success;
        if (connectionFailure) {
          const sameConnection = value.canManage && value.connection.selectedBrand?.id === previousBrand;
          error = sameConnection ? connectionFailure.message : 'The Metricool connection changed. Review the current settings.';
          connectionRecovery = sameConnection && Boolean(metricoolRecoveryMessage(connectionFailure.code));
        }
      }
    }
    catch (failure) { if (active() && generation === own && failure.name !== 'AbortError') error = failure.message; }
    finally {
      if (active() && generation === own) {
        busy = false;
        if (data && focusSettingsOnLoad) { focusSettingsOnLoad = false; focusKey = 'settings'; }
        if (data && focusKey === 'settings') settingsOpen = true;
        paint();
        if (focusKey) focus(focusKey, focusKey === 'settings');
        hydrate();
      }
    }
  }
  function verifyConnectionAfterFailure(failure) {
    if (!active() || failure.name === 'AbortError') return;
    busy = false;
    void run(() => client.load(), '', 'settings', failure);
  }
  function hydrate() {
    if (hydrationChecked || surface !== 'overview' || !active() || busy || videoBusy || !data?.connection.selectedBrand || !data.canManage || !canMutate || data.connection.pending || popup.pending) return;
    hydrationChecked = true;
    if (options.hydrateOnOpen === false) return;
    if (data.connection.networks === undefined || data.connection.networks.some(key => !data.reports.some(report => report.network === key))) void refresh(undefined, { restoreFocus: false });
  }
  function checkConnection(focusKey) {
    popup.close();
    void run(() => client.load(), '', focusKey);
  }
  async function refreshAccounts() {
    if (!active() || busy || videoBusy || popup.pending || !data?.canManage || !canMutate) return;
    const version = data.connection.version;
    busy = true; error = notice = ''; failures.clear(); paint();
    try {
      const value = await client.accounts(version);
      if (!active()) return;
      apply(value); connectionRecovery = false; busy = false;
      notice = value.connection.selectedBrand ? 'Metricool accounts refreshed.' : 'Metricool accounts refreshed. Choose the ChicagoShots brand.';
      settingsOpen = true; paint(); focus('settings', true);
    } catch (failure) {
      verifyConnectionAfterFailure(failure);
    }
  }
  async function refresh(network, { restoreFocus = true } = {}) {
    if (!active() || busy || videoBusy || !data?.canManage || !canMutate || !data.connection.selectedBrand || popup.pending) return;
    if (network && !data.connection.networks?.includes(network)) return;
    const own = ++generation, focusKey = network ? 'refresh-' + network : 'refresh-all';
    const live = () => active() && generation === own;
    busy = true; error = notice = ''; busyNetwork = network || 'accounts'; paint();
    try {
      const result = await refreshMetricoolReports(client, data, {
        network, isActive: live,
        onUpdate(value) {
          if (value) apply(value);
          else { data = null; failures.clear(); }
          paint();
        },
        onProgress(target) { busyNetwork = target; failures.delete(target); paint(); },
        onNetworkFailure(target, message) { failures.set(target, message); paint(); },
      });
      if (live()) {
        ({ notice, error } = result);
        connectionRecovery = Boolean(metricoolRecoveryMessage(result.blocked));
        if (connectionRecovery) settingsOpen = true;
      }
    } finally {
      if (live()) {
        busy = false; busyNetwork = ''; paint();
        if (restoreFocus) focus(connectionRecovery ? 'settings' : focusKey, connectionRecovery);
      }
    }
  }
  function chooseView(next) { view = next; paint(); focus('view-' + next); }
  function reportBody(report, parent) {
    const period = report.from + ' – ' + report.to + ' · ' + (report.timezone || 'Dates as reported by Metricool');
    parent.append(element('p', 'metricool-report-period', period), element('p', 'metricool-report-freshness', 'Observed ' + new Date(report.observedAt).toLocaleString() + '.'));
    if (report.partial) { const note = element('p', 'metricool-report-partial', 'Partial report. Only the returned rows are shown.'); note.setAttribute('role', 'status'); parent.append(note); }
    if (!report.rows.length) { parent.append(element('p', 'an-source-note', 'No rows were returned for this period. No values have been substituted.')); return; }
    const region = element('div', 'metricool-report-table'); region.tabIndex = 0; region.setAttribute('role', 'region'); region.setAttribute('aria-label', NETWORKS[report.network] + ' returned report rows');
    const table = element('table'), caption = element('caption', '', NETWORKS[report.network] + ' · ' + period), head = element('thead'), header = element('tr');
    for (const column of report.columns) { const th = element('th', '', column.label); th.scope = 'col'; header.append(th); } head.append(header);
    const body = element('tbody'); for (const row of report.rows) { const tr = element('tr'); for (const value of row) tr.append(element('td', '', value === null ? 'Unavailable' : String(value))); body.append(tr); }
    table.append(caption, head, body); region.append(table); parent.append(region);
  }
  function chart(report, key, parent) {
    const projected = projectMetricoolChart(report, { metricId: selectedMetrics.get(key) });
    const available = projected || (selectedMetrics.has(key) ? projectMetricoolChart(report) : null);
    if (!available) { parent.append(element('p', 'metricool-chart-empty', 'A daily chart is not available for these returned values.')); return; }
    if (projected) selectedMetrics.set(key, projected.metricId);
    const format = value => value === null ? 'Unavailable' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 }).format(value);
    const compact = value => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
    const metricControl = element('label', 'metricool-metric-control'), metricLabel = element('span', 'metricool-sr-only', NETWORKS[key] + ' chart metric'), select = element('select');
    select.name = 'metric-' + key; select.setAttribute('aria-label', NETWORKS[key] + ' chart metric');
    if (!projected) { const prompt = element('option', '', 'Choose a metric'); prompt.value = ''; prompt.disabled = true; select.append(prompt); }
    for (const metric of available.metrics) { const option = element('option', '', metric.label); option.value = metric.id; option.title = metric.sourceLabel; select.append(option); }
    select.value = projected?.metricId || ''; select.addEventListener('change', () => { if (!available.metrics.some(metric => metric.id === select.value)) return; selectedMetrics.set(key, select.value); paint(); focusTargets.get('metric-' + key)?.focus({ preventScroll: true }); });
    focusTargets.set('metric-' + key, select); metricControl.append(metricLabel, select); parent.append(metricControl);
    if (!projected) { parent.append(element('p', 'metricool-chart-empty', 'This metric was not returned. Choose an available metric to view its chart.')); return; }
    const latestAvailable = projected.latestAvailable;
    const value = element('div', 'metricool-kpi'); value.append(element('strong', '', format(latestAvailable?.value ?? null)),
      element('span', '', latestAvailable ? 'Latest available · ' + latestAvailable.date : projected.latest ? 'Latest returned · ' + projected.latest.date + ' · Value unavailable' : 'No reported value')); parent.append(value);
    if (latestAvailable && projected.latest && latestAvailable.date !== projected.latest.date) parent.append(element('p', 'metricool-report-freshness', 'Most recent returned date ' + projected.latest.date + ' · Value unavailable.'));
    const figure = element('figure', 'metricool-chart'); figure.setAttribute('aria-label', NETWORKS[key] + ' daily ' + projected.metricLabel);
    const finite = projected.points.filter(point => point.value !== null).map(point => point.value);
    let min = Math.min(0, ...finite), max = Math.max(0, ...finite); if (min === max) max = min + 1;
    const x = index => 10 + index / Math.max(1, projected.points.length - 1) * 980, y = value => 12 + (max - value) / (max - min) * 164;
    const plot = element('div', 'metricool-plot-grid'), axis = element('div', 'metricool-y-axis'); axis.setAttribute('aria-hidden', 'true');
    for (const ratio of [1, 2 / 3, 1 / 3, 0]) axis.append(element('span', '', compact(min + (max - min) * ratio)));
    const svg = (tag, attributes = {}, content) => { const node = document.createElementNS ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag); for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value)); if (content !== undefined) node.textContent = content; return node; };
    const graph = svg('svg', { viewBox: '0 0 1000 190', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${NETWORKS[key]} ${projected.metricLabel}: ${projected.finiteCount} days with values. Missing days are gaps.` });
    graph.append(svg('title', {}, projected.metricLabel + ' · ' + report.from + ' to ' + report.to));
    for (const line of [12, 67, 122, 176]) graph.append(svg('path', { d: `M0 ${line}H1000`, class: 'metricool-chart-gridline', 'vector-effect': 'non-scaling-stroke' }));
    for (const segment of projected.segments) {
      if (segment.length > 1) graph.append(svg('path', { d: segment.map((point, index) => `${index ? 'L' : 'M'}${x(projected.points.indexOf(point))} ${y(point.value)}`).join(' '), class: 'metricool-chart-line', 'vector-effect': 'non-scaling-stroke' }));
      for (const point of segment) graph.append(svg('path', { d: `M${x(projected.points.indexOf(point))} ${y(point.value)}l.01 .01`, class: 'metricool-chart-dot', 'vector-effect': 'non-scaling-stroke' }));
    }
    plot.append(axis, graph); figure.append(plot);
    const dates = element('div', 'metricool-x-axis'); dates.setAttribute('aria-hidden', 'true');
    const dateLabel = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T12:00:00Z'));
    for (const index of [0, Math.floor((projected.points.length - 1) / 2), projected.points.length - 1]) dates.append(element('span', '', dateLabel(projected.points[index].date)));
    figure.append(dates);
    const inspector = element('input', 'metricool-chart-range'), output = element('output', 'metricool-chart-inspection'); inspector.type = 'range'; inspector.min = '0'; inspector.max = String(projected.points.length - 1); inspector.step = '1';
    const savedIndex = projected.points.findIndex(point => point.date === inspectionDates.get(key));
    inspector.value = String(savedIndex >= 0 ? savedIndex : Math.max(0, projected.points.findIndex(point => point.date === projected.latest?.date))); inspector.setAttribute('aria-label', 'Inspect ' + NETWORKS[key] + ' ' + projected.metricLabel + ' by day'); focusTargets.set('inspect-' + key, inspector);
    function inspect() { const point = projected.points[Number(inspector.value)]; inspectionDates.set(key, point.date); const content = `${point.date} · ${point.reported ? format(point.value) : 'Not reported'}`; output.textContent = content; inspector.setAttribute('aria-valuetext', content); }
    inspector.addEventListener('input', inspect); inspect(); figure.append(inspector, output);
    const caption = element('figcaption', '', projected.finiteCount + '/14 days with values · ' + report.from + ' – ' + report.to + (report.timezone ? ' · ' + report.timezone : ' · Dates as reported'));
    figure.append(caption); parent.append(figure);
    if (projected.finiteCount === 0) parent.append(element('p', 'metricool-chart-no-values', 'No numeric values reported for this metric.'));
  }
  function paint() {
    if (!active()) { destroy(); return; }
    const retainedFocus = [...focusTargets].find(([, node]) => node === document.activeElement)?.[0];
    focusTargets = new Map();
    const panel = element('section', 'metricool-analytics'); panel.dataset.metricoolAnalytics = ''; panel.setAttribute('aria-label', 'ChicagoShots Analytics'); panel.setAttribute('aria-busy', String(busy));
    const heading = element('header', 'metricool-header'), title = element('div'); title.append(element('p', 'metricool-eyebrow', 'Social performance'), element('h2', '', 'ChicagoShots Analytics'));
    const updated = data?.connection.lastRefreshedAt; title.append(element('p', 'metricool-updated', data?.connection.selectedBrand ? data.connection.selectedBrand.name + (updated ? ' · Updated ' + new Date(updated).toLocaleString() : '') : 'Your connected social accounts'));
    const busyWrites = busy || videoBusy || popup.pending;
    heading.append(title); if (surface === 'overview' && data?.connection.selectedBrand && data.canManage && canMutate) { const reload = button('↻ Refresh', () => void refresh(), 'refresh-all', busyWrites); reload.setAttribute('aria-label', 'Refresh all connected'); heading.append(reload); } panel.append(heading);
    const statusText = busyNetwork ? busyNetwork === 'accounts' ? 'Checking connected accounts…' : 'Refreshing ' + NETWORKS[busyNetwork] + '…' : busy ? 'Loading analytics…' : popup.pending ? 'Finish sign-in in the Metricool window.' : !data ? 'Analytics are unavailable.' : data.connection.state === 'disconnected' ? 'Connect Metricool to view your social analytics.' : !data.connection.selectedBrand ? 'Choose your ChicagoShots brand to continue.' : data.connection.state === 'attention' && !connectionRecovery ? 'The Metricool connection may need a check.' : '';
    if (statusText) { const status = element('p', 'metricool-status', statusText); status.setAttribute('role', 'status'); panel.append(status); }
    if (error) { const message = element('p', 'an-source-note', error); message.setAttribute('role', 'alert'); panel.append(message); }
    if (notice) { const message = element('p', 'an-source-note', notice); message.setAttribute('role', 'status'); panel.append(message); }
    if (data) {
      const c = data.connection, canWrite = canMutate && data.canManage;
      if (!data.canManage) panel.append(element('p', 'metricool-readonly', 'Read-only access.'));
      if (c.selectedBrand) {
        const surfaces = element('nav', 'metricool-network-nav metricool-surface-nav'); surfaces.setAttribute('aria-label', 'Analytics view');
        for (const [key, label] of [['overview', 'Account overview'], ['videos', 'Published videos']]) { const control = button(label, () => { surface = key; paint(); focus('surface-' + key); if (key === 'overview') hydrate(); }, 'surface-' + key, false); control.setAttribute('aria-pressed', String(surface === key)); surfaces.append(control); } panel.append(surfaces);
        const overview = element('section', 'metricool-overview');
        overview.hidden = surface !== 'overview';
        const available = keys(); if (!available.includes(view)) view = 'all';
        const navigation = element('div', 'metricool-network-nav'); navigation.setAttribute('role', 'group'); navigation.setAttribute('aria-label', 'Metricool report view');
        for (const key of ['all', ...available]) { const node = button(key === 'all' ? 'All networks' : NETWORKS[key], () => chooseView(key), 'view-' + key, false); node.setAttribute('aria-pressed', String(view === key)); if (key === 'all') node.setAttribute('aria-label', 'All accounts'); navigation.append(node); }
        overview.append(navigation);
        if (!available.length) overview.append(element('p', 'an-source-note', c.networks === undefined ? canWrite ? 'Refresh all connected to check your accounts and load their reports.' : 'Connected accounts have not been checked. No saved reports are available.' : 'No supported accounts are linked to this brand. Saved reports will appear here when available.'));
        const cards = element('div', view === 'all' ? 'metricool-network-grid' + (available.length === 3 ? ' metricool-network-grid-three' : '') : 'metricool-network-detail');
        for (const key of view === 'all' ? available : [view]) {
          const report = data.reports.find(row => row.network === key), connected = c.networks?.includes(key), card = element('article', 'metricool-network-card'); card.dataset.metricoolNetwork = key; card.setAttribute('aria-label', NETWORKS[key] + ' analytics');
          const cardHead = element('header', 'metricool-network-heading'); cardHead.append(element('h3', '', NETWORKS[key]), element('span', 'metricool-account-state', connected ? 'Connected' : c.networks === undefined ? 'Not checked' : 'Saved report'));
          if (canWrite && connected) { const retry = button('↻', () => void refresh(key), 'refresh-' + key, busyWrites); retry.setAttribute('aria-label', 'Refresh ' + NETWORKS[key]); retry.title = 'Refresh ' + NETWORKS[key]; cardHead.append(retry); }
          card.append(cardHead);
          if (failures.has(key)) { const failure = element('p', 'metricool-network-error', failures.get(key)); failure.setAttribute('role', 'alert'); card.append(failure); }
          if (busyNetwork === key) { const progress = element('p', 'an-source-note', 'Refreshing… Saved values stay visible until the request completes.'); progress.setAttribute('role', 'status'); card.append(progress); }
          if (report) {
            const observed = new Date(report.observedAt);
            const stale = Date.now() - observed.valueOf() >= 48 * 60 * 60 * 1000;
            const freshness = element('p', 'metricool-report-date' + (stale ? ' is-stale' : ''), 'Through ' + report.to + (report.partial ? ' · Partial' : '') + (stale ? ' · Saved ' + observed.toLocaleDateString() : ''));
            card.append(freshness);
            chart(report, key, card);
            const raw = element('details', 'metricool-raw-data'); raw.append(element('summary', '', 'View data table')); reportBody(report, raw); card.append(raw);
          } else card.append(element('p', 'metricool-empty-report', 'No saved report yet.' + (canWrite ? ' Refresh this account to load its returned analytics.' : '')));
          cards.append(card);
        }
        overview.append(cards); panel.append(overview);
        if (surface === 'videos' || videoMount) {
          if (!videoMount) { const root = element('div'); videoMount = { root, controller: null }; panel.append(root); container.replaceChildren(panel);
            videoMount.controller = mountMetricoolVideoLibrary(root, { client, getContext: () => data ? { ...data, canWrite: canMutate && data.canManage && !popup.pending } : null,
              isActive: active, hydrateOnOpen: options.hydrateOnOpen, canRefresh: () => surface === 'videos' && !busy && !popup.pending, onMetadata(value) { if (active()) { apply(value); paint(); } },
              onVersion(version) { if (active() && data) data = Object.freeze({ ...data, connection: Object.freeze({ ...data.connection, version }) }); },
              onBusy(value) { if (videoMount?.root !== root) return; videoBusy = value; if (active()) { paint(); if (!value) hydrate(); } } });
          } else panel.append(videoMount.root);
          videoMount.root.hidden = surface !== 'videos'; videoMount.controller?.update();
        }
      }
      const settings = element('details', 'metricool-settings'); settings.open = settingsOpen || !c.selectedBrand;
      const settingsSummary = element('summary', '', 'Connection and brand settings'); focusTargets.set('settings', settingsSummary);
      settings.addEventListener('toggle', () => { if (settings.isConnected) settingsOpen = settings.open; }); settings.append(settingsSummary);
      const settingsControls = element('div', 'an-source-actions');
      settingsControls.append(button(popup.pending ? 'Close sign-in and check status' : 'Check connection', () => checkConnection('settings'), 'check'));
      if (canWrite) settingsControls.append(button(c.state === 'disconnected' ? 'Connect Metricool' : c.pending ? 'Start sign-in again' : 'Reconnect Metricool', () => {
        if (!active() || busy || videoBusy || popup.pending) return; const version = c.version; busy = true; error = notice = ''; paint();
        // popup.start opens synchronously before its first awaited native POST.
        void popup.start(version).catch(verifyConnectionAfterFailure);
      }, 'connect', busyWrites));
      if (canWrite && c.state !== 'disconnected') settingsControls.append(button('Disconnect Metricool', () => void run(() => client.disconnect(c.version), 'Metricool disconnected from ChicagoShots.', 'connect'), 'disconnect', busyWrites));
      if (canWrite && ['authorized', 'ready', 'attention'].includes(c.state)) settingsControls.append(button('Refresh accounts', () => void refreshAccounts(), 'accounts', busyWrites));
      settings.append(settingsControls);
      if (!canMutate) {
        settings.append(element('p', 'an-source-note', 'To connect or change Metricool, open the PhantomForce app, select ChicagoShots and choose Metricool in Analytics.'));
        const link = element('a', 'btn', 'Open Analytics in PhantomForce app'); link.href = METRICOOL_APP_ORIGIN + '/app/#ws/analytics'; settings.append(link);
      }
      if (canWrite && c.brands.length) {
        const form = element('form', 'an-shared-form'); form.setAttribute('aria-label', 'Choose Metricool brand');
        const label = element('label', '', 'Metricool brand'), select = element('select'); select.name = 'brandId'; select.required = true; select.disabled = busyWrites;
        const empty = element('option', '', 'Choose the ChicagoShots brand…'); empty.value = ''; select.append(empty);
        for (const row of c.brands) { const option = element('option', '', row.name); option.value = row.id; select.append(option); }
        // Never select even the first returned brand on the user's behalf.
        select.value = ''; label.append(select); form.append(label);
        const submit = element('button', 'btn btn-primary', 'Use selected brand'); submit.type = 'submit'; submit.disabled = busyWrites; form.append(submit);
        focusTargets.set('select', submit);
        form.addEventListener('submit', event => { event.preventDefault(); if (videoBusy || !select.value || !c.brands.some(row => row.id === select.value)) return; const brandId = select.value; void run(() => client.select(c.version, brandId), 'Brand selected. Refresh all connected to load its reports.', 'view-all'); }); settings.append(form);
      } else if (!c.brands.length && ['authorized', 'attention'].includes(c.state)) settings.append(element('p', 'an-source-note', 'No Metricool brands were returned. Check the brands available to your Metricool account.'));
      const beforeCharts = (openSettingsOnLoad || connectionRecovery) && panel.querySelector('.metricool-surface-nav');
      if (beforeCharts) panel.insertBefore(settings, beforeCharts);
      else panel.append(settings);
    }
    if (!data) panel.append(button(popup.pending ? 'Close sign-in and check status' : 'Check connection', () => checkConnection('check'), 'check'));
    container.replaceChildren(panel);
    if (retainedFocus) focusTargets.get(retainedFocus)?.focus({ preventScroll: true });
  }
  paint(); void run(() => client.load()); return controller;
}
