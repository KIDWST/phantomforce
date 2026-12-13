import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMetricoolAnalyticsClient, createMetricoolPopupFlow, parseMetricoolAnalytics, refreshMetricoolReports, renderMetricoolAnalytics as mountMetricoolAnalytics } from '../app/js/metricool-analytics.js';
// Manual-command regressions explicitly control hydration. Separate default-on
// cases below exercise the production first-load behavior and its scope fence.
const renderMetricoolAnalytics = (root, options) => mountMetricoolAnalytics(root, { initialView: 'overview', hydrateOnOpen: false, ...options });
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; }, equal = (a, b, label = '') => { assert.deepEqual(a, b, label); checks++; };
const rejects = async (promise, test) => { await assert.rejects(promise, test); checks++; }, tenant = 'client-chicagoshots', origin = 'https://app.phantomforce.online';
const envelope = extra => ({ ok: true, tenant_id: tenant, ...extra }), response = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
const brands = [{ id: 'brand-1', name: 'ChicagoShots <img src=x onerror=alert(1)>' }, { id: 'brand-2', name: 'Another brand' }];
function view(state = 'disconnected', overrides = {}) { return envelope({ canManage: true, connection: { state, version: 4, brands: state === 'disconnected' ? [] : brands.map(row => ({ ...row })), selectedBrand: null, lastRefreshedAt: null, pending: state === 'authorizing', ...overrides }, report: null }); }
const report = network => ({ network, from: '2026-11-19', to: '2026-12-02', observedAt: '2026-12-03T12:00:00.000Z', timezone: 'America/Chicago', columns: [{ id: 'name', label: '<img src=x>' }, { id: 'views', label: 'Views' }, { id: 'unknown', label: 'Unavailable measure' }], rows: [['<script>PRIVATE_BODY</script>', 0, null]], partial: true });
const ready = (network = 'instagram') => ({ ...view('ready', { selectedBrand: brands[0], networks: ['instagram', 'facebook', 'youtube', 'tiktok'], lastRefreshedAt: '2026-12-03T12:00:00.000Z' }), report: report(network), ignoredSecret: 'PRIVATE_UNKNOWN_FIELD' });
const start = () => envelope({ authorizationUrl: 'https://app.metricool.com/oauth/authorize?client_id=synthetic&state=' + 'S'.repeat(43), state: 'S'.repeat(43), attemptId: 'A'.repeat(43) });
function fixture(handler) {
  const scope = { tenant, token: 'synthetic-native-login', session: 'synthetic-native-session', identity: { user: 'synthetic-owner' } }, calls = [], events = new EventTarget(); let invalidated = 0;
  const client = createMetricoolAnalyticsClient({ getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, getIdentity: () => scope.identity, eventTarget: events, onInvalidate: () => invalidated++,
    fetcher: (url, options) => { calls.push({ url, options }); return handler ? handler(url, options) : new Promise(resolve => { calls.at(-1).resolve = resolve; }); } });
  return { client, scope, calls, events, get invalidated() { return invalidated; } };
}
{
  const f = fixture(), loading = f.client.load(); equal(f.calls[0].url, '/api/business-workspaces/metricool'); equal(f.calls[0].options.method, 'GET'); equal(f.calls[0].options.cache, 'no-store');
  equal(f.calls[0].options.headers, { 'x-phantomforce-business': tenant, Authorization: 'Bearer synthetic-native-login', 'x-phantomforce-session': 'synthetic-native-session' });
  f.calls[0].resolve(response(view())); const value = await loading; equal(value.connection.state, 'disconnected');
  for (const [operation, suffix, body, reply] of [
    [() => f.client.start(4), '/start', { expectedVersion: 4 }, start()],
    [() => f.client.complete({ attemptId: 'A'.repeat(43), state: 'S'.repeat(43), code: 'synthetic-one-use-code' }), '/complete', { attemptId: 'A'.repeat(43), state: 'S'.repeat(43), code: 'synthetic-one-use-code' }, view('authorized')],
    [() => f.client.accounts(4), '/accounts', { expectedVersion: 4 }, view('authorized')],
    [() => f.client.select(4, 'brand-1'), '/select', { expectedVersion: 4, brandId: 'brand-1' }, view('authorized', { selectedBrand: brands[0] })],
    [() => f.client.refresh(4, 'tiktok'), '/refresh', { expectedVersion: 4, network: 'tiktok' }, ready('tiktok')],
    [() => f.client.disconnect(4), '/disconnect', { expectedVersion: 4 }, view()],
  ]) { const pending = operation(), call = f.calls.at(-1); check(call.url.endsWith(suffix) && call.options.method === 'POST', 'Each explicit command uses its exact native endpoint'); equal(JSON.parse(call.options.body), body); equal(call.options.headers['Content-Type'], 'application/json'); call.resolve(response(reply)); await pending; }
  equal(f.calls.length, 7, 'No report refresh, brand choice or extra polling is inferred'); f.client.destroy();
}
{
  const f = fixture(), observedAt = '2026-12-03T12:00:00.000Z';
  const reply = edits => envelope({ canManage: true, connection: { version: 4 },
    summary: { network: 'instagram', observedAt, source: 'channel-report', method: 'ai', text: 'Measured chart.', ...edits } });
  const metricResult = f.client.summary(4, 'instagram', observedAt, 'reach');
  const call = f.calls.at(-1);
  equal(call.url, '/api/business-workspaces/metricool/summary');
  equal(call.options.method, 'POST');
  equal(JSON.parse(call.options.body), { expectedVersion: 4, network: 'instagram', observedAt, metric: 'reach' });
  call.resolve(response(reply({ metric: 'reach' })));
  equal(await metricResult, { method: 'ai', text: 'Measured chart.', metric: 'reach' }, 'Metric-specific summaries verify the same selected chart in both directions');

  for (const edited of [{ metric: 'views' }, {}, { metric: 'reach', observedAt: '2026-12-03T11:00:00.000Z' }]) {
    const wrong = f.client.summary(4, 'instagram', observedAt, 'reach');
    f.calls.at(-1).resolve(response(reply(edited)));
    await rejects(wrong, /could not be verified/u);
  }
  const before = f.calls.length;
  assert.throws(() => f.client.summary(4, 'instagram', observedAt, 'engagement'));
  equal(f.calls.length, before, 'An unknown metric cannot reach the authorized summary endpoint');
  const legacyResult = f.client.summary(4, 'instagram', observedAt);
  equal(JSON.parse(f.calls.at(-1).options.body), { expectedVersion: 4, network: 'instagram', observedAt });
  f.calls.at(-1).resolve(response(reply({ method: 'report' })));
  equal(await legacyResult, { method: 'report', text: 'Measured chart.' }, 'Existing callers can still request an aggregate report summary');
  f.client.destroy();
}
{
  const parsed = parseMetricoolAnalytics(ready()); equal(parsed.report.rows[0], ['<script>PRIVATE_BODY</script>', 0, null]); check(!Object.hasOwn(parsed, 'ignoredSecret'), 'Unknown response fields are not retained');
  check(Object.isFrozen(parsed) && Object.isFrozen(parsed.report.rows[0]), 'An issued parsed snapshot cannot be retargeted by later response mutation');
  const offset = ready(); offset.report.observedAt = '2026-12-03T14:00:00+02:00'; equal(parseMetricoolAnalytics(offset).report.observedAt, '2026-12-03T12:00:00.000Z', 'Observation timestamps are normalized before brand-calendar checks');
  const readonly = ready(); readonly.canManage = false; equal(parseMetricoolAnalytics(readonly).canManage, false, 'Authorized read-only metadata is distinct from an actual HTTP access denial');
  equal(parseMetricoolAnalytics(readonly).report.rows[0][1], 0, 'Read-only owners retain their authorized actual metrics');
  const legacy = ready(); delete legacy.report.timezone; check(!Object.hasOwn(parseMetricoolAnalytics(legacy).report, 'timezone'), 'An absent legacy timezone is not invented');
  const east = ready(); east.report.timezone = 'Pacific/Kiritimati'; east.report.observedAt = '2026-12-02T12:30:00.000Z'; equal(parseMetricoolAnalytics(east).report.to, '2026-12-02', 'A complete brand-calendar day can share the current UTC date without being a partial brand day');
  const longName = ready(); longName.connection.brands[0].name = 'B'.repeat(300); equal(parseMetricoolAnalytics(longName).connection.brands[0].name.length, 300, 'A legitimate bounded provider brand name is not rejected or truncated');
  const empty = ready(); empty.report.columns = []; empty.report.rows = []; equal(parseMetricoolAnalytics(empty).report.rows, [], 'An empty direct table needs no invented schema or rows');
}
{
  const payload = ready('youtube'); payload.reports = [report('instagram'), report('facebook'), report('youtube')];
  const parsed = parseMetricoolAnalytics(payload); equal(parsed.reports.map(row => row.network), ['instagram', 'facebook', 'youtube'], 'Per-network reports coexist without overwriting siblings');
  equal(parsed.connection.networks, ['instagram', 'facebook', 'youtube', 'tiktok']); check(Object.isFrozen(parsed.reports) && Object.isFrozen(parsed.connection.networks), 'Network inventory and reports are immutable scoped snapshots');
  const legacy = ready(); delete legacy.connection.networks; equal(parseMetricoolAnalytics(legacy).reports.length, 1); check(!Object.hasOwn(parseMetricoolAnalytics(legacy).connection, 'networks'), 'An old unknown inventory is not turned into four connected accounts');
  const none = ready(); none.connection.networks = []; equal(parseMetricoolAnalytics(none).connection.networks, [], 'Known empty inventory stays distinct from unknown');
  for (const mutate of [v => v.connection.networks = ['instagram', 'instagram'], v => v.connection.networks = ['unsupported'], v => v.connection.networks = null,
    v => v.reports = [report('instagram'), report('instagram')], v => v.reports = [], v => v.reports = Array.from({length: 5}, () => report('instagram'))]) {
    const bad = structuredClone(payload); mutate(bad); assert.throws(() => parseMetricoolAnalytics(bad)); checks++;
  }
}
for (const mutation of [
  v => v.tenant_id = 'hot-flash-docs', v => v.canManage = 'false', v => v.connection.version = -1, v => v.connection.brands.push({ ...brands[0] }),
  v => v.connection.selectedBrand = { id: 'not-returned', name: 'Other' }, v => v.report.rows[0][1] = {}, v => v.report.rows[0].push(1),
  v => v.report.to = '2026-12-03', v => v.report.from = '2026-11-18', v => v.report.observedAt = 'invalid', v => v.report.network = 'publishing',
  v => v.report.observedAt = '2026-12-03T00:10:00+02:00', v => v.report.observedAt = '2026-02-30T12:00:00.000Z',
  v => v.connection.brands[0].name = 'B'.repeat(301), v => v.report.columns = [],
  v => v.report.timezone = 'Invalid/Not_A_Zone', v => v.report.timezone = 'x'.repeat(101), v => v.report.timezone = null,
  v => v.report.observedAt = '2026-12-03T01:00:00.000Z',
  v => v.report.rows = Array.from({ length: 1001 }, () => ['a', 0, null]), v => v.report.columns = Array.from({ length: 33 }, (_, i) => ({ id: String(i), label: 'Column' })),
  v => v.report.rows[0][0] = 'x'.repeat(2049), v => v.connection.brands = Array.from({ length: 201 }, (_, i) => ({ id: String(i), name: 'Brand' })),
]) { const payload = ready(); mutation(payload); assert.throws(() => parseMetricoolAnalytics(payload)); checks++; }
for (const change of ['tenant', 'token', 'session', 'identity']) {
  const f = fixture(), pending = f.client.load(); if (change === 'identity') f.scope.identity.user = 'different-owner'; else f.scope[change] = 'changed';
  f.calls[0].resolve(response(ready())); await rejects(pending, { name: 'AbortError' }); equal(f.invalidated, 1, 'Late bodies cannot survive any captured scope change'); check(f.calls[0].options.signal.aborted, 'The obsolete request is aborted');
}
for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(), pending = f.client.load(); f.events.dispatchEvent(new Event(name)); check(f.calls[0].options.signal.aborted, 'Scope teardown aborts transport'); f.calls[0].resolve(response(ready())); await rejects(pending, { name: 'AbortError' });
}
for (const status of [401, 403, 409, 500, 503]) {
  const f = fixture(async () => response({ error: 'PRIVATE_PROVIDER_SECRET' }, status)); await rejects(f.client.load(), error => !error.message.includes('PRIVATE_') && ([401, 403, 409].includes(status) ? error.status === status : true));
  equal(f.invalidated, [401, 403].includes(status) ? 1 : 0); f.client.destroy();
}
const recoveryCodes = ['METRICOOL_AUTH_REQUIRED', 'METRICOOL_SCOPE_REQUIRED'];
const providerFailure = (code, status = 503) => Response.json({ ok: false, code, error: 'PRIVATE_PROVIDER_DETAIL' }, { status });
for (const code of recoveryCodes) {
  const f = fixture(async () => providerFailure(code));
  for (const operation of [
    () => f.client.accounts(4),
    () => f.client.refresh(4, 'instagram'),
    () => f.client.complete({ attemptId: 'A'.repeat(43), state: 'S'.repeat(43), code: 'synthetic-one-use-code' }),
  ]) {
    await rejects(operation(), error => error.status === 503 && error.code === code && !error.message.includes('PRIVATE_PROVIDER_DETAIL'));
  }
  check(f.client.active() && f.invalidated === 0, 'Provider recovery status does not revoke the native login');
  f.client.destroy();
}
{
  const code = 'METRICOOL_BRAND_REQUIRED';
  const f = fixture(async () => providerFailure(code, 409));
  await rejects(f.client.refresh(4, 'instagram'), error => error.status === 409 && error.code === code && !error.message.includes('PRIVATE_PROVIDER_DETAIL'));
  f.client.destroy();
}
for (const failure of [
  () => providerFailure('METRICOOL_UNAVAILABLE'),
  () => providerFailure('METRICOOL_AUTH_REQUIRED', 500),
  () => providerFailure('METRICOOL_AUTH_REQUIRED', 409),
  () => providerFailure('METRICOOL_BRAND_REQUIRED', 503),
  () => Response.json({ ok: true, code: 'METRICOOL_AUTH_REQUIRED' }, { status: 503 }),
  () => new Response('{"ok":false,"code":"METRICOOL_AUTH_REQUIRED"}', { status: 503, headers: { 'content-type': 'text/plain' } }),
  () => new Response('{"ok":false,"code":"METRICOOL_AUTH_REQUIRED"', { status: 503, headers: { 'content-type': 'application/json' } }),
  () => Response.json({ ok: false, code: 'METRICOOL_AUTH_REQUIRED', error: 'x'.repeat(1024 * 1024 + 1) }, { status: 503 }),
]) {
  const f = fixture(async () => failure());
  await rejects(f.client.accounts(4), error => ![...recoveryCodes, 'METRICOOL_BRAND_REQUIRED'].includes(error.code));
  check(f.client.active(), 'Unrecognized provider failures retain no recovery code and do not revoke the session');
  f.client.destroy();
}
for (const status of [401, 403]) {
  const f = fixture(async () => providerFailure('METRICOOL_AUTH_REQUIRED', status));
  await rejects(f.client.accounts(4), error => error.status === status && !recoveryCodes.includes(error.code));
  check(!f.client.active() && f.invalidated === 1, 'Native authority denial remains terminal even if the response body mimics a provider failure');
  f.client.destroy();
}
{
  const f = fixture(async () => response(view('authorized'))); await f.client.complete({ attemptId: 'A'.repeat(43), state: 'S'.repeat(43), code: 'C'.repeat(8192) }); equal(JSON.parse(f.calls[0].options.body).code.length, 8192, 'Native completion accepts the same bounded code size as the callback and server'); f.client.destroy();
}
{
  let canceled = false; const f = fixture(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { canceled = true; } })));
  await rejects(f.client.load()); check(canceled, 'Oversized streaming responses are canceled, not unboundedly buffered'); f.client.destroy();
}
{
  let release, canceled = false; const f = fixture(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"ok":')); release = () => controller.close(); }, cancel() { canceled = true; } })));
  const pending = f.client.load(); await new Promise(setImmediate); f.events.dispatchEvent(new Event('pf:session-change')); release(); await rejects(pending, { name: 'AbortError' }); check(canceled || f.calls[0].options.signal.aborted, 'A scoped streaming body is canceled or aborted before it can be returned');
}
for (const url of ['https://app.metricool.com.evil.test/oauth/authorize?state=', 'http://app.metricool.com/oauth/authorize?state=', 'https://app.metricool.com/oauth/other?state=', 'https://user:pass@app.metricool.com/oauth/authorize?state=']) {
  const payload = start(); payload.authorizationUrl = url + payload.state; const f = fixture(async () => response(payload)); await rejects(f.client.start(4)); f.client.destroy();
}
{
  const payload = start(); payload.authorizationUrl += '&state=' + payload.state; const f = fixture(async () => response(payload)); await rejects(f.client.start(4)); f.client.destroy();
}
class FakeWindow {
  constructor(blocked = false) { this.location = { origin }; this.listeners = new Map(); this.opens = 0; this.order = []; this.blocked = blocked;
    this.popup = { closed: false, location: { replace: url => { this.popup.url = url; } }, close: () => { this.popup.closed = true; } }; }
  addEventListener(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(fn); }
  removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn); }
  open() { this.order.push('open'); this.opens++; return this.blocked ? null : this.popup; }
  emit(name, value) { for (const listener of [...(this.listeners.get(name) || [])]) listener(value); }
}
function popupFixture(extra = {}) {
  const w = new FakeWindow(extra.blocked), completeCalls = [], values = [], errors = []; let active = true;
  const client = { active: () => active, start: async () => { w.order.push('start'); return start(); }, complete: async value => { completeCalls.push(value); return view('authorized'); }, ...extra.client };
  const flow = createMetricoolPopupFlow({ client, windowObject: w, onComplete: value => values.push(value), onError: error => errors.push(error.message) });
  const emit = patch => w.emit('message', { origin, source: w.popup, data: { type: 'phantomforce:metricool:callback', state: start().state, code: 'synthetic-one-use-code' }, ...patch });
  return { flow, w, completeCalls, values, errors, emit, deactivate() { active = false; } };
}
{
  const f = popupFixture(); await f.flow.start(4); equal(f.w.order, ['open', 'start'], 'The popup is created in the user gesture before awaiting native start');
  for (const patch of [{ origin: 'https://evil.test' }, { source: {} }, { data: { type: 'other', state: start().state, code: 'code' } }, { data: { type: 'phantomforce:metricool:callback', state: 'wrong', code: 'code' } }, { data: { type: 'phantomforce:metricool:callback', attemptId: 'wrong', state: start().state, code: 'code' } }]) f.emit(patch);
  equal(f.completeCalls.length, 0, 'Origin, source, type, state and any supplied attempt identity are exact'); f.emit(); f.emit(); await new Promise(setImmediate);
  equal(f.completeCalls.length, 1, 'A callback code is submitted once, never replayed'); equal(f.completeCalls[0], { attemptId: start().attemptId, state: start().state, code: 'synthetic-one-use-code' });
  check(f.w.popup.closed && !f.flow.pending && f.w.listeners.get('message').size === 0, 'Completion releases the popup, listener and native attempt state'); f.flow.destroy();
}
{
  const f = popupFixture({ blocked: true }); await rejects(f.flow.start(4), error => error.message.includes('blocked')); equal(f.w.order, ['open'], 'A blocked popup does not create an unusable native attempt'); f.flow.destroy();
}
{
  const f = popupFixture(); f.w.location.origin = 'https://admin.phantomforce.online'; await rejects(f.flow.start(4), error => error.message.includes('PhantomForce app')); equal(f.w.opens, 0, 'A noncanonical parent cannot start an OAuth flow whose callback has a different origin'); f.flow.destroy();
}
{
  const f = popupFixture(); await f.flow.start(4); f.emit({ data: { type: 'phantomforce:metricool:callback', state: start().state, error: 'PRIVATE_PROVIDER_DETAIL' } }); equal(f.completeCalls.length, 0); check(f.errors.length === 1 && !f.errors[0].includes('PRIVATE_'), 'Provider denial never reflects provider error material'); check(f.w.popup.closed); f.flow.destroy();
}
{
  let release; const f = popupFixture({ client: { start: () => new Promise(resolve => release = resolve) } }), pending = f.flow.start(4); f.flow.destroy(); release(start()); await rejects(pending, { name: 'AbortError' }); check(f.w.popup.closed && !f.w.popup.url, 'Detached pending starts cannot navigate a popup');
}
{
  let release; const f = popupFixture({ client: { start: () => new Promise(resolve => release = resolve) } }), pending = f.flow.start(4); f.w.popup.close(); release(start()); await rejects(pending, error => error.message.includes('window closed')); check(!f.w.popup.url && !f.flow.pending, 'Closing a window during native start cannot navigate it or leave a stranded local attempt'); f.flow.destroy();
}
{
  const f = popupFixture(); await f.flow.start(4); f.deactivate(); f.emit(); equal(f.completeCalls.length, 0, 'A changed login cannot consume a formerly valid callback'); f.flow.destroy(); check(f.w.popup.closed);
}
{
  const f = popupFixture({ client: { complete: async () => { throw Error('Synthetic uncertain completion'); } } }); await f.flow.start(4); f.emit(); f.emit(); await new Promise(setImmediate); equal(f.errors.length, 1); check(!f.flow.pending, 'An uncertain completion is not replayed or polled automatically'); f.flow.destroy();
}
// Small DOM fixture executes the actual renderer without a user browser/profile.
class Node extends EventTarget {
  constructor(tag, document) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = document; this.children = []; this.dataset = {}; this.attributes = {}; this.isConnected = true; this.value = ''; this._text = ''; }
  set textContent(value) { this._text = String(value ?? ''); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); }
  set innerHTML(_) { throw Error('Private DOM content must not use innerHTML'); }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  focus() { this.ownerDocument.activeElement = this; }
}
function dom() { const document = { activeElement: null, createElement(tag) { return new Node(tag, this); } }; document.documentElement = new Node('html', document); return new Node('main', document); }
const all = root => [root, ...root.children.flatMap(all)], find = (root, predicate) => all(root).find(predicate), act = (root, key) => find(root, node => node.dataset.metricoolAction === key), submit = form => form.dispatchEvent(new Event('submit', { cancelable: true }));
async function until(predicate, detail = () => '') { for (let i = 0; i < 30; i++) { if (predicate()) return; await new Promise(setImmediate); } assert.fail('Renderer did not settle: ' + detail()); }
{
  const root = dom(), w = new FakeWindow(), calls = []; let current = view('authorized'), forbidden = false;
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, getToken: () => 'synthetic-native-login', getSessionId: () => 'synthetic-native-session', windowObject: w,
    fetcher: async (url, options) => { calls.push({ url, options }); if (forbidden) return response({ ok: false, error: 'PRIVATE_AUTHORITY_DETAIL' }, 403); if (url.endsWith('/select')) current = view('authorized', { selectedBrand: brands[0], version: 5, networks: ['instagram', 'facebook', 'youtube', 'tiktok'] }); if (url.endsWith('/refresh')) current = ready(JSON.parse(options.body).network); return response(current); } });
  await until(() => root.textContent.includes('Choose your ChicagoShots brand'), () => root.textContent);
  check(root.textContent.includes('ChicagoShots Analytics') && !root.textContent.includes('ChatGPT') && !root.textContent.includes('$0 setup'), 'The analytics view leads with performance rather than a connection explanation');
  const brandSelect = find(root, node => node.name === 'brandId'); equal(brandSelect.value, '', 'The first or previously selected brand is never chosen implicitly'); equal(calls.length, 1, 'Initial mounting reads native status only');
  submit(brandSelect.parentElement.parentElement); await new Promise(setImmediate); equal(calls.length, 1, 'Unselected brand submission cannot infer a brand ID');
  brandSelect.value = 'brand-1'; submit(brandSelect.parentElement.parentElement); await until(() => act(root, 'refresh-all'));
  equal(JSON.parse(calls.at(-1).options.body), { expectedVersion: 4, brandId: 'brand-1' }); equal(calls.length, 2, 'Brand selection does not fetch provider analytics automatically');
  check(!find(root, node => node.name === 'network') && root.textContent.includes('All networks'), 'All connected accounts are visible without a single-network dropdown');
  act(root, 'refresh-tiktok').dispatchEvent(new Event('click')); await until(() => root.textContent.includes('1 report refreshed'));
  equal(JSON.parse(calls.at(-1).options.body), { expectedVersion: 5, network: 'tiktok' }); check(root.textContent.includes('2026-11-19 – 2026-12-02 · America/Chicago') && root.textContent.includes('Partial report.') && !root.textContent.includes('complete UTC days'), 'Actual requested dates, provider timezone and partial coverage are explicit');
  check(root.ownerDocument.activeElement.getAttribute('aria-label') === 'Refresh TikTok', 'An explicit refresh returns keyboard focus to its account control');
  act(root, 'view-tiktok').dispatchEvent(new Event('click'));
  equal(all(root).filter(node => node.tagName === 'TD').map(node => node.textContent), ['<script>PRIVATE_BODY</script>', '0', 'Unavailable'], 'Text stays text; actual zero and unavailable cells remain distinct');
  check(!all(root).some(node => ['SCRIPT', 'IMG'].includes(node.tagName)) && !root.textContent.includes('PRIVATE_UNKNOWN_FIELD'), 'No report values or unknown private fields become executable markup or JSON dumps');
  check(root.ownerDocument.activeElement.textContent === 'TikTok', 'Network view changes keep keyboard focus on the selected view button');
  current = { ...ready(), report: { ...report('instagram'), columns: [], rows: [] } }; act(root, 'check').dispatchEvent(new Event('click')); await until(() => root.textContent.includes('No rows were returned'));
  check(!all(root).some(node => node.tagName === 'TD'), 'An empty returned report never becomes fabricated zero rows');
  forbidden = true; act(root, 'check').dispatchEvent(new Event('click')); await until(() => !controller.active());
  check(!root.textContent.includes(brands[0].name) && !root.textContent.includes('PRIVATE_BODY') && root.textContent.includes('access is required'), 'Denied native authority clears every saved private label/report'); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), calls = []; let payload = { ...ready(), canManage: false };
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => { calls.push({ url, options }); return response(payload); } }); await until(() => act(root, 'view-instagram'));
  check(root.textContent.includes('Read-only access.') && root.textContent.includes('America/Chicago'), 'Authorized read-only owners can see scoped metadata and report coverage');
  check(all(root).filter(node => node.tagName === 'BUTTON').every(node => /^(?:check|view-|open-|surface-)/u.test(node.dataset.metricoolAction)), 'Read-only app-host views expose only status and saved-report view controls');
  check(!all(root).some(node => node.tagName === 'FORM') && calls.every(call => call.options.method === 'GET'), 'Read-only reports cannot submit hidden write forms');
  act(root, 'view-instagram').dispatchEvent(new Event('click'));
  equal(all(root).filter(node => node.tagName === 'TD').map(node => node.textContent), ['<script>PRIVATE_BODY</script>', '0', 'Unavailable']);
  payload = { ...ready(), canManage: false }; delete payload.report.timezone; act(root, 'check').dispatchEvent(new Event('click')); await until(() => root.textContent.includes('Dates as reported by Metricool'));
  check(!root.textContent.includes('America/Chicago') && !root.textContent.includes('complete UTC days'), 'Legacy reports explicitly retain unknown date-zone semantics');
  payload = { ...view('authorized'), canManage: false }; act(root, 'check').dispatchEvent(new Event('click')); await until(() => root.textContent.includes('Choose your ChicagoShots brand'));
  check(!root.textContent.includes('No Metricool brands were returned'), 'Hiding read-only brand controls does not claim the returned inventory is empty'); controller.destroy();
}
for (const state of ['authorized', 'attention']) {
  const root = dom(), w = new FakeWindow(), calls = []; let payload = view(state, { brands: [], version: 17 });
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => { calls.push({ url, options }); if (url.endsWith('/accounts')) payload = view('authorized'); return response(payload); } });
  await until(() => root.textContent.includes('No Metricool brands were returned.')); equal(calls.length, 1, 'An empty ' + state + ' account inventory never triggers another OAuth or hidden retry');
  act(root, 'accounts').dispatchEvent(new Event('click')); await until(() => find(root, node => node.name === 'brandId'));
  equal(calls.length, 2); equal(JSON.parse(calls.at(-1).options.body), { expectedVersion: 17 }); check(calls.at(-1).url.endsWith('/accounts') && w.opens === 0, 'Explicit ' + state + ' account retry recovers inventory without reauthorizing or reading analytics'); controller.destroy();
}
for (const [host, canManage] of [[origin, false], ['https://admin.phantomforce.online', true]]) {
  const root = dom(), w = new FakeWindow(), calls = []; w.location.origin = host;
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => {
    calls.push({ url, options }); return response({ ...view('attention', { brands: [], version: 17 }), canManage });
  } });
  await until(() => root.textContent.includes('No Metricool brands were returned.'));
  equal(all(root).filter(node => node.tagName === 'BUTTON').map(node => node.textContent), ['Check connection'], 'Expired empty inventory cannot expose writes to a read-only or noncanonical-host view');
  check(!all(root).some(node => node.tagName === 'FORM') && calls.length === 1 && calls[0].options.method === 'GET' && w.opens === 0, 'The attention-state recovery affordance preserves role and canonical-origin guards'); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), calls = []; w.location.origin = 'https://admin.phantomforce.online';
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => { calls.push({ url, options }); return response(ready()); } }); await until(() => act(root, 'view-instagram'));
  check(all(root).filter(node => node.tagName === 'BUTTON').every(node => /^(?:check|view-|open-|surface-)/u.test(node.dataset.metricoolAction)), 'Admin-host reports keep only native read status and report view controls');
  check(!all(root).some(node => node.tagName === 'FORM') && find(root, node => node.tagName === 'A').href === origin + '/app/#ws/analytics', 'Account changes point to the fixed app Analytics URL without weakening callback origin');
  equal(calls.length, 1); check(calls.every(call => call.options.method === 'GET') && w.opens === 0); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(); let calls = 0; const controller = renderMetricoolAnalytics(root, { getTenant: () => 'hot-flash-docs', windowObject: w, fetcher: async () => { calls++; return response(ready()); } });
  equal(calls, 0, 'Another workspace cannot call the Metricool bridge'); check(!controller.active() && !root.textContent.includes(brands[0].name)); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(); let release, signal; const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: (_url, options) => { signal = options.signal; return new Promise(resolve => release = resolve); } });
  controller.destroy(); check(signal.aborted, 'Destroy aborts the actual in-flight native request'); release(response(ready())); await new Promise(setImmediate); equal(root.textContent, '', 'Late private results cannot repaint a destroyed component');
}
function multi() {
  const value = ready('facebook'); value.connection.version = 10; delete value.connection.networks;
  value.reports = ['instagram', 'facebook'].map(network => ({ ...report(network), rows: [[network + ' saved private row', 0, null]] }));
  value.report = value.reports.at(-1); return value;
}
for (const [endpoint, code] of [['accounts', recoveryCodes[0]], ['refresh', recoveryCodes[1]]]) {
  const previous = multi();
  const current = structuredClone(previous);
  current.connection.networks = ['instagram', 'facebook', 'youtube'];
  current.connection.version++;
  const f = fixture(async (url, options) => {
    if (options.method === 'GET' || endpoint !== 'accounts' && url.endsWith('/accounts')) return Response.json(current);
    return providerFailure(code);
  });
  const sightings = [];
  const result = await refreshMetricoolReports(f.client, parseMetricoolAnalytics(previous), { onUpdate(value) { sightings.push(value); } });
  const calls = f.calls.map(call => call.url.split('/').at(-1));
  equal(calls, endpoint === 'accounts' ? ['accounts', 'metricool'] : ['accounts', 'refresh', 'metricool'],
    'Provider authorization failure stops the batch after one current native read');
  check(result.blocked === code && f.client.active(), 'The provider failure classification remains distinct from native authorization');
  equal(sightings.at(-1)?.reports.map(row => row.rows[0][0]), ['instagram saved private row', 'facebook saved private row'],
    'The native recheck keeps only the currently authorized saved charts');
  f.client.destroy();
}
for (const recheck of ['read-only', 'different-brand']) {
  const previous = multi();
  const latest = recheck === 'read-only'
    ? { ...previous, canManage: false }
    : view('authorized', { selectedBrand: brands[1], version: 11, networks: [] });
  const updates = [];
  const f = fixture(async (_url, options) => options.method === 'GET' ? Response.json(latest) : providerFailure(recoveryCodes[0]));
  const result = await refreshMetricoolReports(f.client, parseMetricoolAnalytics(previous), { onUpdate(value) { updates.push(value); } });
  check(!recoveryCodes.includes(result.blocked) && f.calls.length === 2,
    'A previously failed provider grant does not authorize recovery under a changed brand or write entitlement');
  equal(updates.at(-1)?.connection.selectedBrand?.id, latest.connection.selectedBrand.id);
  equal(updates.at(-1)?.reports.length, recheck === 'read-only' ? 2 : 0,
    'A changed native scope displays only the latest authorized snapshot');
  f.client.destroy();
}
for (const dated of [true, false]) {
  const root = dom(), w = new FakeWindow(), payload = ready();
  payload.report.columns[0] = { id: dated ? 'date' : 'provider-label', label: 'Reported day' };
  payload.report.rows = [['2026-11-19', 7, 9], ['2026-12-02', 0, null], ['2026-12-01', 999, 3]];
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async () => response(payload) }); await until(() => act(root, 'view-instagram'));
  check(dated ? all(root).some(node => node.tagName === 'SVG') && root.textContent.includes('Latest available · 2026-12-02') : !all(root).some(node => node.tagName === 'SVG') && root.textContent.includes('daily chart is not available'), 'Only an exact valid date field becomes a graph; undated raw values remain inspectable');
  if (dated) check(find(root, node => node.className === 'metricool-kpi').textContent.startsWith('0'), 'The latest reported zero remains zero rather than an older nonzero value');
  equal(all(root).filter(node => node.tagName === 'TD').map(node => node.textContent), payload.report.rows.flat().map(value => value === null ? 'Unavailable' : String(value)), 'The full report keeps every actual raw row behind its data-table disclosure'); controller.destroy();
}
for (const failureMode of ['partial', 'conflict', 'rate', 'denied', 'recheck-unavailable', 'inventory-revoked', 'next-target-removed']) {
  const root = dom(), w = new FakeWindow(), calls = []; let payload = multi(), failed = false;
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ url, body, method: options.method });
    if (options.method === 'GET' && failed) {
      if (failureMode === 'denied') return response({ ok: false }, 403);
      if (failureMode === 'recheck-unavailable') return response({ ok: false }, 503);
      if (failureMode === 'inventory-revoked') { payload.connection.networks = ['instagram']; payload.reports = payload.reports.filter(row => row.network === 'instagram'); payload.report = payload.reports[0]; }
      if (failureMode === 'next-target-removed') { payload.connection.networks = ['instagram', 'youtube']; payload.reports = payload.reports.filter(row => row.network !== 'facebook'); payload.report = payload.reports.at(-1); }
    }
    if (url.endsWith('/accounts')) { equal(body.expectedVersion, payload.connection.version); payload.connection.version++; payload.connection.networks = ['instagram', 'facebook', 'youtube']; }
    if (url.endsWith('/refresh')) {
      equal(body.expectedVersion, payload.connection.version, 'Each account refresh uses the newest custody version, including after a failed provider request');
      payload.connection.version++;
      if (body.network === (failureMode === 'next-target-removed' ? 'instagram' : 'facebook')) { failed = true; return response({ ok: false }, failureMode === 'conflict' ? 409 : failureMode === 'rate' ? 429 : 503); }
      const next = { ...report(body.network), rows: [[body.network + ' refreshed private row', 0, null]] };
      payload.reports = [...payload.reports.filter(row => row.network !== body.network), next]; payload.report = next;
    }
    return response(payload);
  } });
  await until(() => act(root, 'refresh-all')); equal(calls.length, 1, 'Even unknown old inventory mounts with one native read and no provider work');
  check(!root.textContent.includes('0 connected networks'), 'Unknown connected accounts are never called zero');
  act(root, 'refresh-all').dispatchEvent(new Event('click')); await until(() => !controller.active() || root.children[0]?.getAttribute('aria-busy') === 'false');
  equal(calls[1].url, '/api/business-workspaces/metricool/accounts', 'One Refresh all gesture discovers actual inventory before any report request');
  check(w.opens === 0 && !calls.some(call => /\/(?:start|complete)$/u.test(call.url)), 'Refreshing connected accounts never starts OAuth');
  const refreshed = calls.filter(call => call.url.endsWith('/refresh')).map(call => call.body.network);
  if (failureMode === 'partial') {
    equal(refreshed, ['instagram', 'facebook', 'youtube'], 'A provider failure does not prevent the following sibling refresh');
    check(root.textContent.includes('instagram refreshed private row') && root.textContent.includes('facebook saved private row') && root.textContent.includes('youtube refreshed private row'), 'Successful siblings and a clearly labeled saved failed-account report coexist');
    check(root.textContent.includes('2 reports refreshed. 1 account needs attention') && root.textContent.includes('Refresh failed.'), 'Partial refresh results are explicit without fake freshness');
    act(root, 'view-facebook').dispatchEvent(new Event('click')); equal(all(root).filter(node => node.tagName === 'TD').map(node => node.textContent), ['facebook saved private row', '0', 'Unavailable']);
  } else if (['conflict', 'rate'].includes(failureMode)) {
    equal(refreshed, ['instagram', 'facebook'], 'A custody conflict or rate limit stops additional account mutations'); check(root.textContent.includes('Refresh stopped.') && root.textContent.includes('instagram refreshed private row'));
  } else if (failureMode === 'denied') {
    check(!controller.active() && !root.textContent.includes('private row'), 'A current-authority denial purges all reports and aborts remaining refreshes'); equal(refreshed, ['instagram', 'facebook']);
  } else if (failureMode === 'recheck-unavailable') {
    check(!root.textContent.includes('private row') && root.textContent.includes('could not be verified'), 'An ambiguous failed authority recheck clears earlier private snapshots'); equal(refreshed, ['instagram', 'facebook']);
  } else if (failureMode === 'next-target-removed') {
    equal(refreshed, ['instagram', 'youtube'], 'A removed pending target is skipped while a later still-connected sibling is refreshed');
    check(!root.textContent.includes('facebook saved private row') && root.textContent.includes('youtube refreshed private row'), 'The current authorized inventory controls removal without preventing retained siblings');
  } else {
    check(root.textContent.includes('instagram refreshed private row') && !root.textContent.includes('facebook saved private row') && !act(root, 'view-facebook'), 'Fresh account inventory and reports revoke removed sibling bodies and navigation'); equal(refreshed, ['instagram', 'facebook']);
  }
  controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), value = ready();
  value.report.columns = [{ id: 'date', label: 'Date' }, { id: 'IGEV05', label: 'Instagram Evolution > Views' }, { id: 'IGEV06', label: 'Instagram Evolution > Reach' }];
  value.report.rows = [['2026-11-19', 0, 4], ['2026-11-20', null, 5], ['2026-11-21', 3, 6], ['2026-12-02', null, null]];
  const controller = renderMetricoolAnalytics(root, { getTenant: () => tenant, windowObject: w, fetcher: async () => response(value) }); await until(() => find(root, node => node.tagName === 'SVG'));
  equal(find(root, node => node.className === 'metricool-kpi').children.map(node => node.textContent), ['3', 'Latest available · 2026-11-21'], 'Headline identifies the older actual numeric observation and its own date');
  check(root.textContent.includes('Most recent returned date 2026-12-02 · Value unavailable.'), 'The newer returned null remains explicit beside the dated available headline');
  equal(all(root).filter(node => node.getAttribute('class') === 'metricool-chart-line').length, 0, 'Nonconsecutive observations remain separate dots, without false trend lines');
  equal(all(root).filter(node => node.getAttribute('class') === 'metricool-chart-dot').length, 2);
  const metric = find(root, node => node.name === 'metric-instagram'); equal(metric.value, 'IGEV05'); check(!metric.textContent.includes('Evolution'), 'Friendly metric names omit known provider prefixes');
  metric.value = 'IGEV06'; metric.dispatchEvent(new Event('change'));
  equal(find(root, node => node.className === 'metricool-kpi').children.map(node => node.textContent), ['6', 'Latest available · 2026-11-21'], 'Metric changes recompute the correct selected-metric headline');
  check(root.ownerDocument.activeElement.name === 'metric-instagram' && root.ownerDocument.activeElement.value === 'IGEV06', 'Metric changes preserve the selected metric and real keyboard focus');
  const inspector = find(root, node => node.className === 'metricool-chart-range'); inspector.value = '0'; inspector.dispatchEvent(new Event('input'));
  check(inspector.getAttribute('aria-valuetext').includes('2026-11-19 · 4'), 'Day inspection exposes the exact numeric value to assistive technology');
  inspector.value = '4'; inspector.dispatchEvent(new Event('input')); check(inspector.getAttribute('aria-valuetext').includes('Not reported'), 'Missing days are not presented as reported zeros');
  check(all(root).filter(node => node.tagName === 'DETAILS' && node.className === 'metricool-raw-data').every(node => !node.open), 'Raw tables stay secondary to visible charts'); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), calls = []; let value = multi();
  const controller = mountMetricoolAnalytics(root, { initialView: 'overview', getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => {
    const body = options.body && JSON.parse(options.body); calls.push({ url, body });
    if (url.endsWith('/accounts')) { value.connection.networks = ['instagram', 'facebook', 'youtube']; value.connection.version++; }
    if (url.endsWith('/refresh')) { equal(body.expectedVersion, value.connection.version); value.connection.version++; const next = report(body.network); value.reports = [...value.reports.filter(row => row.network !== body.network), next]; value.report = next; }
    return response(value);
  } });
  await until(() => calls.filter(call => call.url.endsWith('/refresh')).length === 3 && root.children[0]?.getAttribute('aria-busy') === 'false');
  equal(calls.map(call => call.url.replace('/api/business-workspaces/metricool', '') || 'GET'), ['GET', '/accounts', '/refresh', '/refresh', '/refresh'], 'Opening incomplete authorized analytics hydrates actual connected networks once without another sign-in');
  act(root, 'view-instagram').dispatchEvent(new Event('click')); act(root, 'check').dispatchEvent(new Event('click')); await until(() => root.children[0]?.getAttribute('aria-busy') === 'false');
  equal(calls.length, 6, 'View changes and later saved-status checks do not repeat automatic provider hydration'); check(w.opens === 0); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), calls = []; let release, signal; const value = multi();
  const controller = mountMetricoolAnalytics(root, { initialView: 'overview', getTenant: () => tenant, windowObject: w, fetcher: (url, options) => {
    calls.push(url); if (url.endsWith('/accounts')) { value.connection.networks = ['instagram', 'youtube']; value.connection.version++; }
    if (url.endsWith('/refresh')) { signal = options.signal; return new Promise(resolve => release = resolve); } return Promise.resolve(response(value));
  } });
  await until(() => release); w.emit('pf:business-switch-start', new Event('pf:business-switch-start')); release(response(value)); await new Promise(setImmediate);
  check(signal.aborted && !controller.active() && root.textContent === '', 'Scope teardown aborts first-load hydration and removes cached private charts');
  equal(calls.filter(url => url.endsWith('/refresh')).length, 1, 'A stale hydration continuation cannot refresh another account'); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(), calls = [], value = { ...multi(), canManage: false };
  const controller = mountMetricoolAnalytics(root, { initialView: 'overview', getTenant: () => tenant, windowObject: w, fetcher: async (url, options) => { calls.push(options.method); return response(value); } }); await until(() => root.textContent.includes('Read-only access'));
  equal(calls, ['GET'], 'Read-only access never starts automatic account discovery or provider hydration'); controller.destroy();
}
{
  const root = dom(), w = new FakeWindow(); let value = ready();
  value.report.columns = [{id:'date',label:'Date'},{id:'IGEV05',label:'Views'},{id:'IGEV06',label:'Reach'}]; value.report.rows = [['2026-12-02', 9, 7]];
  const controller = renderMetricoolAnalytics(root, {getTenant:()=>tenant,windowObject:w,fetcher:async(url)=>{
    if(url.endsWith('/refresh')){value.connection.version++;value.report.columns.pop();value.report.rows[0].pop();}return response(value);
  }}); await until(()=>find(root,node=>node.name==='metric-instagram'));
  const oldMetric=find(root,node=>node.name==='metric-instagram');oldMetric.value='IGEV06';oldMetric.dispatchEvent(new Event('change'));
  act(root,'refresh-instagram').dispatchEvent(new Event('click'));await until(()=>root.textContent.includes('This metric was not returned'));
  const available=find(root,node=>node.name==='metric-instagram');check(available&&available.value===''&&available.textContent.includes('Choose a metric')&&available.textContent.includes('Views'),'A removed selected metric retains an explicit available-metric selector');
  check(!all(root).some(node=>node.tagName==='SVG')&&!find(root,node=>node.className==='metricool-kpi'),'A missing selected metric never silently changes into another numeric series');
  available.value='IGEV05';available.dispatchEvent(new Event('change'));check(find(root,node=>node.className==='metricool-kpi').textContent.startsWith('9')&&root.ownerDocument.activeElement.name==='metric-instagram','An explicit replacement metric restores the chart and selector focus without remounting');controller.destroy();
}
for(const focusTarget of ['view','inspection']){
  const root=dom(),w=new FakeWindow();let value=multi(),release,held=false;
  value.reports[0]={...report('instagram'),columns:[{id:'date',label:'Date'},{id:'IGEV05',label:'Views'}],rows:[['2026-12-02',9]]};
  const controller=mountMetricoolAnalytics(root,{initialView:'overview',getTenant:()=>tenant,windowObject:w,fetcher:(url)=>{
    if(url.endsWith('/accounts')){value.connection.networks=['instagram','facebook','youtube'];value.connection.version++;}
    if(url.endsWith('/refresh')){value.connection.version++;if(!held){held=true;return new Promise(resolve=>release=()=>resolve(response(value)));}}
    return Promise.resolve(response(value));
  }});await until(()=>release);
  if(focusTarget==='view')act(root,'view-youtube').dispatchEvent(new Event('click'));
  else {const input=find(root,node=>node.className==='metricool-chart-range');input.focus();input.value='0';input.dispatchEvent(new Event('input'));}
  release();await until(()=>root.textContent.includes('3 reports refreshed'));
  check(focusTarget==='view'?root.ownerDocument.activeElement===act(root,'view-youtube'):root.ownerDocument.activeElement===find(root,node=>node.className==='metricool-chart-range')&&root.ownerDocument.activeElement.value==='0','Automatic hydration preserves current keyboard navigation or day-inspection focus and selection rather than moving to Refresh');controller.destroy();
}
const source = readFileSync(new URL('../app/js/metricool-analytics.js', import.meta.url), 'utf8');
check(!/localStorage\.|sessionStorage\.|indexedDB\.|document\.cookie|\bconsole\./u.test(source), 'No token/data persistence, cookie reads or private logging');
check(!/setInterval\s*\(/u.test(source), 'No automatic provider polling');
console.log(JSON.stringify({ ok: true, suite: 'metricool-analytics-client', checks, syntheticOnly: true, nativeScoped: true, noProviderCalls: true }));
