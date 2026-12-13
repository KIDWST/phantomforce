import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real component/CSS, synthetic native endpoints and owned fake OAuth popup.
// The only browser is a fresh hidden profile; external requests are blocked.
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp', 'metricool-analytics-browser', new Date().toISOString().replace(/[:.]/gu, '-'));
const globalStyles = [...readFileSync(path.join(root, 'app/index.html'), 'utf8').matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gu)].map(row => row[1]).filter(href => href.startsWith('/app/'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome is required for the isolated fixture.');
const tenant = 'client-chicagoshots', prefix = '/api/business-workspaces/metricool', state = 'S'.repeat(43), attemptId = 'A'.repeat(43),
  brands = [{ id: 'synthetic-other-brand', name: 'Other synthetic brand' }, { id: 'synthetic-chicagoshots-brand', name: 'ChicagoShots fixture <img src=x>' }];
const legacyDomainKey = `pf.analytics.lastDomain.v2::workspace::${tenant}`;
const chicagoShotsDomainKey = `pf.analytics.lastDomain.v3::workspace::${tenant}`;
const otherDomainKey = 'pf.analytics.lastDomain.v2::workspace::phantomforce';
let origin, browser, cdp, checks = 0; const documents = new Map(), requests = [], external = [], serverErrors = [], layouts = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), check = (value, label) => { assert.ok(value, label); checks++; };
function doc(key) { if (!documents.has(key)) documents.set(key, { version: 0, state: 'disconnected', brands: [], selectedBrand: null, report: null, reports: [], pending: false, canManage: true, status: 200, held: [] }); return documents.get(key); }
function period() { const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()), part = kind => parts.find(row => row.type === kind).value,
  day = Date.parse(`${part('year')}-${part('month')}-${part('day')}T00:00:00Z`); return { from: new Date(day - 14 * 86400000).toISOString().slice(0, 10), to: new Date(day - 86400000).toISOString().slice(0, 10) }; }
function report(network = 'instagram') { return { network, ...period(), timezone: 'America/Chicago', observedAt: new Date().toISOString(), partial: true,
  columns: Array.from({ length: 32 }, (_, index) => ({ id: index === 0 ? 'date' : index === 1 ? ({instagram:'IGEV05',facebook:'FBEV49',youtube:'YTEV02'})[network] || 'views' : index === 2 ? network === 'instagram' ? 'IGEV06' : 'missing' : 'metric-' + index, label: index === 0 ? 'Reported date' : index === 1 ? ({instagram:'Instagram',facebook:'Facebook',youtube:'YouTube'})[network] + ' Evolution > Views' : index === 2 ? 'Reach' : 'Fixture metric ' + index })),
  rows: Array.from({ length: network === 'youtube' ? 1 : 14 }, (_, row) => Array.from({ length: 32 }, (_, column) => column === 0 ? network === 'youtube' ? period().to : new Date(Date.parse(period().from + 'T00:00:00Z') + row * 86400000).toISOString().slice(0,10) : column === 1 ? network === 'facebook' && [3,4].includes(row) ? null : row === 13 ? 0 : row * 5 : column === 2 ? null : column === 3 ? '0' : column === 5 ? '<img src=x onerror="window.injected=true">' : row + column / 10)) };
}
function ready(key, canManage = true) { const reports = ['instagram', 'facebook', 'youtube'].map(network => report(network)); Object.assign(doc(key), { state: 'ready', brands: structuredClone(brands), selectedBrand: { ...brands[1] }, networks: ['instagram', 'facebook', 'youtube'], report: reports[0], reports, canManage, pending: false }); }
function payload(data) { return { ok: true, tenant_id: tenant, canManage: data.canManage,
  connection: { state: data.state, version: data.version, brands: data.brands, selectedBrand: data.selectedBrand, lastRefreshedAt: data.report?.observedAt || null, pending: data.pending, ...(data.selectedBrand && data.networks !== undefined ? { networks: data.networks } : {}) }, report: data.report, reports: data.reports,
  ignoredCredential: 'PRIVATE_UNKNOWN_FIELD_NEVER_RENDER' }; }
function html(key, host) { const full = key.startsWith('full-'); return `<!doctype html><html lang="en" data-command-os="2040" data-business="client-chicagoshots"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/command-os.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/chicagoshots-studio.css"><link rel="stylesheet" href="/app/analytics-sources.css"><style>body{margin:0;background:#090f15;display:block!important}main{box-sizing:border-box;width:100%;max-width:${full ? '100%' : '1180px'};margin:auto;padding:14px;min-width:0}</style></head><body class="${full ? 'phantom command-os-enabled' : ''}"><main id="mount" class="${full ? 'business-hub business-client-chicagoshots' : ''}"></main><script type="module">
import {renderMetricoolAnalytics} from '/app/js/metricool-analytics.js';
${full ? "import {renderUnifiedAnalytics} from '/app/js/analytics-hub.js';" : ''}
const handlers=new Map();window.qa={tenant:${JSON.stringify(tenant)},token:'synthetic-metricool-login',session:'synthetic-metricool-session',identity:'synthetic-metricool-owner',key:${JSON.stringify(key)},order:[],signals:[],headersReceived:0,bodyReads:0,popup:null,
 facade:{location:{origin:${JSON.stringify(host)}},open(){qa.order.push('popup');qa.popup={closed:false,location:{replace(url){qa.popup.url=url}},close(){qa.popup.closed=true}};return qa.popup},addEventListener(name,fn){if(!handlers.has(name))handlers.set(name,new Set());handlers.get(name).add(fn)},removeEventListener(name,fn){handlers.get(name)?.delete(fn)}},
 emit(name,value){for(const fn of [...(handlers.get(name)||[])])fn(value)},callback(patch={}){qa.emit('message',{origin:qa.facade.location.origin,source:qa.popup,data:{type:'phantomforce:metricool:callback',state:${JSON.stringify(state)},code:'synthetic-owned-code'},...patch})},
 mount(){qa.controller=${full ? 'renderUnifiedAnalytics' : 'renderMetricoolAnalytics'}(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,getIdentity:()=>qa.identity,initialDomain:${full ? 'undefined' : "'metricool'"},workspaceName:'ChicagoShots',initialView:'overview',hydrateOnOpen:${key.startsWith('auto-') || key === 'full-connection-recovery'},windowObject:qa.facade,fetcher:(url,options)=>{qa.order.push(url);qa.signals.push(options.signal);return fetch(url,{...options,headers:{...options.headers,'x-fixture-case':qa.key}}).then(response=>{qa.headersReceived++;const stream=response.body;if(stream){const getReader=stream.getReader.bind(stream);Object.defineProperty(stream,'getReader',{value(...args){qa.bodyReads++;return getReader(...args)}})}return response})}})}};
${key === 'full-legacy-preference' ? `localStorage.setItem(${JSON.stringify(legacyDomainKey)},'social');` : ''}qa.mount();
</script></body></html>`; }
const server = createServer((request, response) => { void (async () => {
  const url = new URL(request.url, origin), json = (status, value) => { if (!response.destroyed) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); } };
  if (url.pathname === '/qa') { const key = url.searchParams.get('case'), host = url.searchParams.get('host') || 'https://app.phantomforce.online'; doc(key); response.writeHead(200, { 'content-type': 'text/html' }); response.end(html(key, host)); return; }
  const stubs = {
    '/app/js/store.js': `export const store={};export const session={token:()=>qa.token,get:()=>({sessionId:qa.session})};export const currentTenantId=()=>qa.tenant;export const moneyView=()=>({transactions:[],cashIn:0,cashOut:0,pipeline:0,wonValue:0,netCash:0});export const fmtMoney=String;
const key=base=>base+'::workspace::'+encodeURIComponent(currentTenantId());
export const workspaceStorageGetItem=base=>localStorage.getItem(key(base));export const workspaceStorageSetItem=(base,value)=>localStorage.setItem(key(base),value);`,
    '/app/js/contenthub.js': 'export const renderAnalytics=root=>{root.dataset.directSocialAnalytics=""};export const productAnalyticsRows=()=>[];export const K=String;export const kpi=()=>"";',
    '/app/js/managedgrowth.js': 'export const mountManagedGrowthReport=()=>{};',
    '/app/js/competitor-intelligence.js': 'export const renderCompetitorIntelligence=()=>{};',
  };
  if (stubs[url.pathname]) { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(stubs[url.pathname]); return; }
  if (url.pathname.startsWith('/app/')) { const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(target).isFile()) throw Error(); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { json(404, {}); } return; }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  const key = request.headers['x-fixture-case'], data = doc(key); let raw = ''; for await (const chunk of request) raw += chunk; const body = raw ? JSON.parse(raw) : undefined;
  requests.push({ key, path: url.pathname, method: request.method, body });
  if (url.pathname === '/api/business-workspaces/analytics/sources') { assert.equal(request.method, 'GET'); assert.equal(request.headers.authorization, 'Bearer synthetic-metricool-login'); return json(200, {ok:true,tenant_id:request.headers['x-phantomforce-business'],canManage:true,revision:1,sources:[],candidates:[]}); }
  if (!url.pathname.startsWith(prefix) || request.headers['x-phantomforce-business'] !== tenant || request.headers.authorization !== 'Bearer synthetic-metricool-login' || request.headers['x-phantomforce-session'] !== 'synthetic-metricool-session') return json(403, { ok: false });
  if (data.status !== 200) return json(data.status, { ok: false, error: 'PRIVATE_PROVIDER_DETAIL_NEVER_RENDER' });
  if (request.method === 'GET' && url.pathname === prefix) {
    const result = payload(data); if (data.hold) { data.hold = false; response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.flushHeaders(); data.held.push(() => { if (!response.destroyed) response.end(JSON.stringify(result)); }); return; } return json(200, result);
  }
  if (request.method !== 'POST' || !data.canManage) return json(403, { ok: false });
  if (url.pathname === prefix + '/complete') {
    assert.deepEqual(body, { attemptId, state, code: 'synthetic-owned-code' });
    const failure = data.completeFailure; data.completeFailure = null;
    const completedState = data.selectedBrand && data.report ? 'ready' : 'authorized';
    Object.assign(data, { state: completedState, brands: data.emptyAccounts ? [] : structuredClone(brands), pending: false }); data.version++;
    if (failure) {
      if (failure === 'denied') data.status = 403;
      return json(503, { ok: false, code: 'METRICOOL_SCOPE_REQUIRED', error: 'PRIVATE_PROVIDER_DETAIL_NEVER_RENDER' });
    }
    return json(200, payload(data));
  }
  if (body.expectedVersion !== data.version) return json(409, { ok: false });
  if (url.pathname === prefix + '/start') { data.version++; data.state = 'authorizing'; data.pending = true; return json(200, { ok: true, tenant_id: tenant, authorizationUrl: 'https://app.metricool.com/oauth/authorize?state=' + state, state, attemptId }); }
  if (url.pathname === prefix + '/accounts') {
    data.version++;
    if (data.accountRefreshFailure) return json(503, { ok: false, code: 'METRICOOL_AUTH_REQUIRED', error: 'PRIVATE_PROVIDER_DETAIL_NEVER_RENDER' });
    data.state = data.reports.length ? 'ready' : 'authorized'; data.brands = structuredClone(brands);
    if (data.selectedBrand) data.networks = ['instagram', 'facebook', 'youtube'];
    return json(200, payload(data));
  }
  if (url.pathname === prefix + '/select') { const selected = data.brands.find(row => row.id === body.brandId); assert.ok(selected); data.version++; data.selectedBrand = { ...selected }; data.networks = ['instagram', 'facebook', 'youtube']; data.report = null; data.reports = []; return json(200, payload(data)); }
  if (url.pathname === prefix + '/refresh') { assert.ok(['instagram', 'facebook', 'youtube', 'tiktok'].includes(body.network)); assert.ok(data.selectedBrand); data.version++;
    if (data.failNetwork === body.network) { data.failNetwork = null; return json(503, { ok: false }); }
    data.state = 'ready'; data.report = report(body.network);
    if(data.dropReach&&body.network==='instagram'){data.report.columns.splice(2,1);for(const row of data.report.rows)row.splice(2,1);}
    data.reports = [...data.reports.filter(row => row.network !== body.network), data.report];
    if (data.holdRefresh) { data.holdRefresh = false; const result = payload(data); response.writeHead(200, {'content-type':'application/json','cache-control':'no-store'}); response.flushHeaders(); data.held.push(() => {if(!response.destroyed)response.end(JSON.stringify(result));}); return; }
    return json(200, payload(data)); }
  if (url.pathname === prefix + '/disconnect') { Object.assign(data, { version: data.version + 1, state: 'disconnected', brands: [], selectedBrand: null, report: null, reports: [], pending: false }); return json(200, payload(data)); }
  json(404, {});
})().catch(error => { serverErrors.push(error.message); if (!response.headersSent) response.writeHead(500); response.end(); }); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), pendingInterceptions = new Set(), errors = [], interceptionErrors = []; let sequence = 0, ignoredKnownCancelled = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  async function send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Error('Owned browser command timed out: ' + method)); }, 20000); calls.set(id, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id, method, params })); }); }
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const value = message.params, allowed = value.request.url.startsWith(origin + '/') || value.request.url === 'about:blank' || value.request.url.startsWith('data:'); if (!allowed) external.push(value.request.url);
      const method = allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', task = send(method, allowed ? { requestId: value.requestId } : { requestId: value.requestId, errorReason: 'BlockedByClient' }).catch(error => {
        if (error.code === -32602 && error.message === 'Invalid InterceptionId.' && error.method === method) ignoredKnownCancelled++; else interceptionErrors.push(error);
      }).finally(() => pendingInterceptions.delete(task)); pendingInterceptions.add(task);
    }
    const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Object.assign(Error(message.error.message), { code: message.error.code, method: call.method })) : call.resolve(message.result); }
  });
  return { send, errors, healthy() { if (interceptionErrors.length) throw interceptionErrors[0]; }, async settle() { while (pendingInterceptions.size) await Promise.all([...pendingInterceptions]); this.healthy(); }, get ignoredKnownCancelled() { return ignoredKnownCancelled; }, close: () => socket.close() };
}
async function evaluate(expression) { cdp.healthy(); const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression, label) { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(35); } throw Error(label); }
async function visit(width, key, host) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: width < 700 }); await cdp.send('Page.navigate', { url: origin + '/qa?case=' + key + (host ? '&host=' + encodeURIComponent(host) : '') }); await until('window.qa?.controller', 'Component mount missing'); if (key.startsWith('full-')) { await until('document.querySelector("[data-metricool-action=surface-overview]")', 'Analytics view controls missing'); await click('surface-overview'); } }
const callsFor = key => requests.filter(row => row.key === key), click = key => evaluate(`document.querySelector('[data-metricool-action="${key}"]').click()`);
async function keypress(key, code, number, text) { await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: number, ...(text ? { text, unmodifiedText: text } : {}) }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: number }); }
async function capture(label, hasTable = false) {
  const layout = await evaluate(`(()=>{const panel=document.querySelector('[data-metricool-analytics]'),region=document.querySelector('.metricool-report-table'),rect=panel.getBoundingClientRect();return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,panelWidth:rect.width,controls:[...panel.querySelectorAll('button,a.btn,select')].filter(el=>el.getClientRects().length).map(el=>{const r=el.getBoundingClientRect();return {text:el.textContent.slice(0,50),width:r.width,height:r.height,left:r.left,right:r.right,fragments:el.getClientRects().length}}),table:region?{width:region.clientWidth,scrollWidth:region.scrollWidth,focusable:region.tabIndex===0,cellFont:parseFloat(getComputedStyle(region.querySelector('td')).fontSize),headFont:parseFloat(getComputedStyle(region.querySelector('th')).fontSize)}:null}})()`);
  check(layout.scrollWidth <= layout.width + 1, label + ' has no page overflow'); check(layout.controls.every(row => row.left >= -1 && row.right <= layout.width + 1), label + ' controls stay visible within the viewport');
  check(layout.controls.every(row => row.fragments === 1), label + ' controls remain intact boxes rather than fragmented inline links');
  if (hasTable) { check(layout.table?.focusable && layout.table.cellFont >= 14 && layout.table.headFont >= 14, label + ' has a keyboard-readable report region and legible table'); check(layout.table.scrollWidth > layout.table.width, label + ' keeps the 32-column report in its horizontal region'); }
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, label + '.png'), Buffer.from(screenshot.data, 'base64')); layouts.push({ label, ...layout });
}
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile); browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(60); check(existsSync(portFile), 'Fresh owned hidden Chrome starts');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0], target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(result => result.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  for (const width of [320, 390, 768, 1440]) {
    const key = 'journey-' + width; await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 390 ? 'reduce' : 'no-preference' }] }); await visit(width, key); await until('document.querySelector("[data-metricool-action=connect]")', 'Disconnected state missing');
    check(callsFor(key).length === 1 && callsFor(key)[0].method === 'GET', width + ' initial mounting reads native status only'); await capture('disconnected-' + width);
    await evaluate('document.querySelector("[data-metricool-action=connect]").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('qa.popup?.url', 'The owned fake popup was not navigated');
    check(await evaluate(`qa.order.indexOf('popup')<qa.order.indexOf(${JSON.stringify(prefix + '/start')})&&qa.popup.url.startsWith('https://app.metricool.com/oauth/authorize?')`), width + ' keyboard Connect opens the owned popup before native POST');
    await evaluate(`qa.callback({origin:'https://evil.invalid'});qa.callback({source:{}});qa.callback({data:{type:'phantomforce:metricool:callback',state:'wrong',code:'synthetic-owned-code'}})`); await pause(40);
    check(!callsFor(key).some(row => row.path.endsWith('/complete')), width + ' foreign origin/source/state cannot complete authorization');
    await evaluate('qa.callback();qa.callback()'); await until('document.querySelector("select[name=brandId]")', 'Authorized brand selection missing');
    check(callsFor(key).filter(row => row.path.endsWith('/complete')).length === 1 && await evaluate('qa.popup.closed'), width + ' a valid callback is accepted once and closes the fake popup');
    check(await evaluate('document.querySelector("select[name=brandId]").value===""&&!document.querySelector("table")'), width + ' authorization does not choose a returned brand or read a report');
    const beforeChoice = callsFor(key).length; await evaluate('document.querySelector("select[name=brandId]").form.requestSubmit()'); await pause(30); check(callsFor(key).length === beforeChoice, width + ' native required selection prevents an implicit brand choice');
    await evaluate('document.querySelector("select[name=brandId]").focus()'); await keypress('ArrowDown', 'ArrowDown', 40); await keypress('ArrowDown', 'ArrowDown', 40);
    check(await evaluate('document.querySelector("select[name=brandId]").value==="synthetic-chicagoshots-brand"'), width + ' keyboard selection targets the second returned brand explicitly');
    await evaluate('document.querySelector("select[name=brandId]").form.querySelector("button").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('document.querySelector("[data-metricool-action=refresh-all]")', 'Selected-brand state missing');
    check(await evaluate('document.activeElement.textContent==="All networks"&&!document.querySelector(".metricool-settings").open'), width + ' selection restores focus to the visible overview and collapses secondary settings');
    check(!callsFor(key).some(row => row.path.endsWith('/refresh')), width + ' selected brand waits for an explicit report refresh');
    await evaluate('document.querySelector("[data-metricool-action=refresh-all]").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('document.body.textContent.includes("3 reports refreshed")', 'All connected reports did not settle');
    check(await evaluate('document.activeElement.getAttribute("aria-label")==="Refresh all connected"&&document.querySelectorAll("[data-metricool-network]").length===3&&!document.querySelector("select[name=network]")'), width + ' all networks remain together and explicit refresh restores focus');
    const batch = callsFor(key).filter(row => row.path.endsWith('/accounts') || row.path.endsWith('/refresh'));
    check(batch[0].path.endsWith('/accounts') && JSON.stringify(batch.slice(1).map(row => row.body.network)) === JSON.stringify(['instagram', 'facebook', 'youtube']) && batch.every((row, index) => index === 0 || row.body.expectedVersion === batch[index - 1].body.expectedVersion + 1), width + ' one explicit gesture discovers inventory and refreshes latest-version reports sequentially');
    check(await evaluate(`document.querySelector('[data-metricool-network=instagram] .metricool-kpi strong').textContent==='0'&&document.querySelectorAll('.metricool-chart svg').length===3&&document.querySelector('[data-metricool-network=youtube] .metricool-chart-dot')&&!document.querySelector('[data-metricool-network=youtube] .metricool-chart-line')`), width + ' charts preserve actual zero and a single observation appears as one dot rather than a fake trend');
    check(await evaluate(`document.querySelector('[data-metricool-network=facebook] .metricool-chart-line')&&document.querySelectorAll('[data-metricool-network=facebook] .metricool-chart-line').length===2&&document.querySelector('[data-metricool-network=facebook] figcaption').textContent.includes('12/14 days with values')`), width + ' missing metric values split daily lines and coverage counts actual values');
    await capture('overview-' + width);
    await evaluate('document.querySelector("[data-metricool-action=view-instagram]").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('document.querySelectorAll("tbody tr").length===14', 'Saved full report rows missing');
    check(await evaluate('document.activeElement.textContent==="Instagram"&&document.activeElement.getAttribute("aria-pressed")==="true"'), width + ' network selection uses a visible keyboard focus and explicit pressed state');
    await evaluate('document.querySelector("select[name=metric-instagram]").focus()'); await keypress('ArrowDown', 'ArrowDown', 40);
    check(await evaluate(`document.activeElement.name==='metric-instagram'&&document.activeElement.value==='IGEV06'&&document.querySelector('.metricool-kpi strong').textContent==='Unavailable'&&!document.querySelector('.metricool-chart-dot')&&document.querySelector('.metricool-chart-no-values').getBoundingClientRect().height<35&&document.querySelector('figcaption').textContent.includes('0/14 days with values')`), width + ' real metric selection preserves focus, null values and compact empty-chart coverage');
    await keypress('ArrowUp', 'ArrowUp', 38); check(await evaluate('document.activeElement.value==="IGEV05"&&document.querySelector(".metricool-chart-line")'), width + ' keyboard metric choice restores the actual daily series without requests');
    check(await evaluate(`JSON.stringify([...document.querySelector('tbody tr').children].slice(0,4).map(el=>el.textContent))===JSON.stringify([${JSON.stringify(period().from)},'0','Unavailable','0'])`), width + ' full report retains actual zero, numeric string and unavailable cells');
    check(await evaluate(`!window.injected&&!document.querySelector('[data-metricool-analytics] img')&&!document.body.textContent.includes('PRIVATE_UNKNOWN_FIELD_NEVER_RENDER')&&document.body.textContent.includes('America/Chicago')&&!document.body.textContent.includes('complete UTC days')`), width + ' report data stays safe text with truthful date semantics');
    const afterRefresh = callsFor(key).length;
    await evaluate(`{const range=document.querySelector('.metricool-chart-range');range.focus();range.value='0';range.dispatchEvent(new Event('input',{bubbles:true}))}`); await keypress('ArrowRight', 'ArrowRight', 39);
    check(await evaluate(`document.activeElement.classList.contains('metricool-chart-range')&&document.activeElement.value==='1'&&document.activeElement.getAttribute('aria-valuetext').includes(' · 5')`), width + ' a real keyboard range inspects exact daily chart values');
    await evaluate('document.querySelector(".metricool-raw-data").open=true;document.querySelector(".metricool-report-table").focus()'); await keypress('ArrowRight', 'ArrowRight', 39); await pause(100);
    check(await evaluate('document.activeElement.classList.contains("metricool-report-table")&&document.activeElement.scrollLeft>0'), width + ' report region supports real keyboard horizontal inspection'); check(callsFor(key).length === afterRefresh, width + ' table interaction does not poll or fetch'); await evaluate('document.querySelector(".metricool-report-table").scrollLeft=0'); await capture('ready-' + width, true);
    doc(key).canManage = false; await click('check'); await until('document.body.textContent.includes("Read-only access.")', 'Read-only state missing');
    check(await evaluate(`[...document.querySelectorAll('button')].every(el=>/^(check|view-|open-|surface-)/.test(el.dataset.metricoolAction))&&!document.querySelector('form')&&document.querySelectorAll('[data-metricool-network]').length===3`), width + ' authorized read-only owners retain all saved accounts with no write controls');
    await click('view-instagram'); await evaluate('document.querySelector(".metricool-raw-data").open=true'); await capture('readonly-' + width, true);
    doc(key).report = { ...report(), columns: [], rows: [] }; delete doc(key).report.timezone; doc(key).reports = [doc(key).report]; await click('check'); await until('document.body.textContent.includes("No rows were returned")', 'Empty report missing');
    check(await evaluate('!document.querySelector("tbody")&&document.body.textContent.includes("Dates as reported by Metricool")'), width + ' empty legacy report does not invent data or a timezone'); await capture('empty-' + width);
    doc(key).status = 503; await click('check'); await until('document.querySelector("[role=alert]")', 'Unavailable state missing');
    check(await evaluate('!document.querySelector("table")&&!document.body.textContent.includes("synthetic brand")&&!document.body.textContent.includes("PRIVATE_PROVIDER_DETAIL_NEVER_RENDER")'), width + ' errors clear private reports and never expose provider diagnostics'); await capture('error-' + width);
    doc(key).status = 200; ready(key); await click('check'); await until('document.querySelectorAll("[data-metricool-network]").length===3', 'Ready recovery missing'); doc(key).status = 403; await click('check'); await until('!qa.controller.active()', 'Access-denied teardown missing');
    check(await evaluate('!document.querySelector("table")&&!document.querySelector("form")&&!document.body.textContent.includes("ChicagoShots fixture")'), width + ' actual access denial clears private tables, names and forms');
  }
  for (const width of [390, 1440]) {
    const key = 'latest-available-' + width; ready(key);
    const datedReport = { network: 'instagram', from: '2026-11-20', to: '2026-12-03', observedAt: '2026-12-04T12:00:00Z', timezone: 'America/Chicago', partial: true,
      columns: [{ id: 'date', label: 'Reported date' }, { id: 'IGEV05', label: 'Instagram Evolution > Views' }, { id: 'IGEV01', label: 'Instagram Evolution > Followers' }, { id: 'IGEV06', label: 'Instagram Evolution > Reach' }],
      rows: [['2026-12-03', null, null, 0], ['2026-12-01', 148, null, null], ['2026-12-02', 40, 414, null]] };
    Object.assign(doc(key), { report: datedReport, reports: [datedReport], networks: ['instagram'] });
    await visit(width, key); await until('document.querySelector(".metricool-kpi strong")?.textContent==="40"', 'Latest available actual observation missing');
    const before = callsFor(key).length;
    check(await evaluate('document.querySelector(".metricool-kpi span").textContent==="Latest available · 2026-12-02"&&document.body.textContent.includes("Most recent returned date 2026-12-03 · Value unavailable.")'), width + ' latest available headline labels Dec2 while disclosing the newer missing Dec3 value');
    check(await evaluate('document.querySelector(".metricool-chart-inspection").textContent==="2026-12-03 · Unavailable"&&document.querySelectorAll(".metricool-chart-dot").length===2&&document.querySelector("figcaption").textContent.includes("2/14 days with values")'), width + ' later null remains missing in the actual daily chart and default day inspector');
    await capture('latest-available-' + width);
    await evaluate('{const select=document.querySelector("select[name=metric-instagram]");select.value="IGEV01";select.dispatchEvent(new Event("change",{bubbles:true}))}');
    check(await evaluate('document.querySelector(".metricool-kpi strong").textContent==="414"&&document.querySelector(".metricool-kpi span").textContent==="Latest available · 2026-12-02"&&document.querySelector(".metricool-chart-inspection").textContent==="2026-12-03 · Unavailable"'), width + ' metric changes recompute their own actual observation without relabeling the latest missing day');
    await evaluate('{const select=document.querySelector("select[name=metric-instagram]");select.value="IGEV06";select.dispatchEvent(new Event("change",{bubbles:true}))}');
    check(await evaluate('document.querySelector(".metricool-kpi strong").textContent==="0"&&document.querySelector(".metricool-kpi span").textContent==="Latest available · 2026-12-03"&&!document.body.textContent.includes("Most recent returned date")&&document.querySelector(".metricool-chart-inspection").textContent==="2026-12-03 · 0"'), width + ' real zero is the latest available value and removes the obsolete missing-value notice');
    check(callsFor(key).length === before && callsFor(key).every(row => row.method === 'GET'), width + ' switching between dated observations makes no refresh or provider request');
  }
  const partial = 'partial-refresh'; ready(partial); doc(partial).version = 10; delete doc(partial).networks; doc(partial).failNetwork = 'facebook';
  doc(partial).reports.find(row => row.network === 'facebook').rows.at(-1)[1] = 777;
  await visit(390, partial); await until('document.querySelector("[data-metricool-action=refresh-all]")', 'Unknown inventory overview missing');
  check(await evaluate('!document.body.textContent.includes("0 connected networks")&&document.querySelectorAll(".metricool-chart svg").length===3'), 'Older saved reports keep their charts without inventing connected-account counts');
  await click('refresh-all'); await until('document.body.textContent.includes("2 reports refreshed. 1 account needs attention")', 'Partial sibling refresh did not settle');
  const partialCalls = callsFor(partial); check(JSON.stringify(partialCalls.map(row => row.path.replace(prefix, '') || 'GET')) === JSON.stringify(['GET', '/accounts', '/refresh', '/refresh', 'GET', '/refresh']), 'Failed provider account is authority-rechecked before continuing its sibling');
  check(JSON.stringify(partialCalls.filter(row => row.path.endsWith('/refresh')).map(row => [row.body.network, row.body.expectedVersion])) === JSON.stringify([['instagram', 11], ['facebook', 12], ['youtube', 13]]), 'Partial refresh never reuses a stale custody version');
  check(await evaluate(`document.querySelectorAll('[data-metricool-network]').length===3&&document.querySelector('[data-metricool-network=facebook] .metricool-kpi strong').textContent==='777'&&document.querySelector('[data-metricool-network=facebook] [role=alert]')&&document.querySelector('[data-metricool-network=youtube] svg')&&qa.popup===null`), 'Partial errors preserve the failed saved chart and successful sibling charts without OAuth');
  await capture('partial-overview-390');
  for (const state of ['authorized', 'attention']) {
    const accounts = 'empty-accounts-' + state; Object.assign(doc(accounts), { state, version: 17, emptyAccounts: true }); await visit(390, accounts); await until('document.querySelector("[data-metricool-action=accounts]")', 'Account retry missing for ' + state);
    const beforeAccounts = callsFor(accounts).length; check(beforeAccounts === 1 && await evaluate('qa.popup===null'), state + ' empty inventory waits for explicit retry');
    await click('accounts'); await until('document.querySelector("select[name=brandId]")', 'Explicit account retry did not settle');
    check(callsFor(accounts).length === beforeAccounts + 1 && callsFor(accounts).at(-1).path.endsWith('/accounts') && callsFor(accounts).at(-1).body.expectedVersion === 17 && await evaluate('qa.popup===null'), state + ' inventory retry performs one exact-version native command without another OAuth window');
  }
  for (const [name, host, canManage] of [['readonly', 'https://app.phantomforce.online', false], ['admin', 'https://admin.phantomforce.online', true]]) {
    const key = 'attention-' + name; Object.assign(doc(key), { state: 'attention', version: 17, canManage }); await visit(320, key, host); await until('document.body.textContent.includes("No Metricool brands were returned.")', 'Attention inventory state missing');
    check(await evaluate('document.querySelectorAll("button").length===1&&!document.querySelector("form")&&!document.querySelector("[data-metricool-action=accounts]")&&qa.popup===null') && callsFor(key).length === 1 && callsFor(key)[0].method === 'GET', name + ' attention inventory preserves all mutation guards');
  }
  const loading = 'loading-privacy'; ready(loading); doc(loading).hold = true; await visit(320, loading); await until('document.querySelector("[data-metricool-analytics]")?.getAttribute("aria-busy")==="true"', 'Loading state missing');
  for (let i = 0; i < 100 && doc(loading).held.length !== 1; i++) await pause(15); check(doc(loading).held.length === 1, 'The synthetic server has sent response headers while withholding the actual body');
  await until('qa.signals.length===1&&qa.headersReceived===1&&qa.bodyReads===1', 'Actual streaming response reader did not start'); check(await evaluate('!qa.signals[0].aborted'), 'The actual body reader is active before scope teardown'); await capture('loading-320');
  check(await evaluate('!document.querySelector("table")&&!document.body.textContent.includes("ChicagoShots fixture")'), 'Loading does not display stale or fabricated report data');
  await evaluate(`qa.heldSignal=qa.signals.at(-1);qa.tenant='hot-flash-docs';qa.emit('pf:business-switch-start',new Event('pf:business-switch-start'))`); for (const release of doc(loading).held.splice(0)) release(); await pause(80);
  check(await evaluate('qa.heldSignal.aborted&&document.querySelector("#mount").childElementCount===0'), 'A workspace switch aborts a real streaming body and clears its old mount');
  const cached = 'cached-refresh'; ready(cached); doc(cached).reports[0].rows.at(-1)[1]=777; doc(cached).holdRefresh=true; await visit(390,cached); await until('document.querySelectorAll(".metricool-chart svg").length===3','Cached charts missing'); await click('refresh-instagram');
  for(let i=0;i<100&&doc(cached).held.length!==1;i++)await pause(15);
  check(await evaluate('document.querySelectorAll(".metricool-chart svg").length===3&&document.querySelector("[data-metricool-network=instagram] .metricool-kpi strong").textContent==="777"&&document.querySelector("[data-metricool-analytics]").getAttribute("aria-busy")==="true"'), 'An in-flight refresh preserves cached authorized charts rather than replacing them with loading cards');
  for(const release of doc(cached).held.splice(0))release(); await until('document.querySelector("[data-metricool-analytics]").getAttribute("aria-busy")==="false"','Cached refresh did not complete'); check(await evaluate('document.querySelector("[data-metricool-network=instagram] .metricool-kpi strong").textContent==="0"'),'Only a completed verified refresh replaces cached chart values');
  const admin = 'admin-read'; ready(admin); await visit(320, admin, 'https://admin.phantomforce.online'); await until('document.querySelector("[data-metricool-action=view-instagram]")', 'Admin saved report missing');
  check(await evaluate(`!document.querySelector('form')&&[...document.querySelectorAll('button')].every(el=>/^(check|view-|open-|surface-)/.test(el.dataset.metricoolAction))&&document.querySelector('a.btn').href==='https://app.phantomforce.online/app/#ws/analytics'`), 'Noncanonical host keeps saved account views and the fixed app link, with no writes');
  await click('view-instagram'); await evaluate('document.querySelector(".metricool-settings").open=true;document.querySelector(".metricool-raw-data").open=true'); await capture('admin-read-320', true);
  const auto = 'auto-once'; ready(auto); delete doc(auto).networks; doc(auto).reports = [doc(auto).report];doc(auto).holdRefresh=true; await visit(390, auto);
  for(let i=0;i<100&&doc(auto).held.length!==1;i++)await pause(15);check(doc(auto).held.length===1,'The automatic first refresh is genuinely held while the user navigates');
  await evaluate('document.querySelector("[data-metricool-action=view-facebook]").focus()');await keypress('Enter','Enter',13,'\r');for(const release of doc(auto).held.splice(0))release();
  await until('document.body.textContent.includes("3 reports refreshed")', 'Default opening hydration did not load missing account charts');
  check(await evaluate('document.activeElement.dataset.metricoolAction==="view-facebook"&&document.activeElement.getAttribute("aria-pressed")==="true"'),'Automatic hydration retains the real user-selected keyboard focus instead of moving to Refresh');
  const automaticCalls = callsFor(auto); check(automaticCalls.filter(row => row.path.endsWith('/accounts')).length === 1 && automaticCalls.filter(row => row.path.endsWith('/refresh')).length === 3, 'Opening incomplete authorized analytics hydrates actual connected accounts once');
  const automaticCount = automaticCalls.length; await click('view-facebook'); await click('view-all'); await pause(50); check(callsFor(auto).length === automaticCount, 'Chart navigation never starts repeat automatic hydration or polling');
  const missing='removed-metric';ready(missing);await visit(390,missing);await until('document.querySelector("select[name=metric-instagram]")','Initial metric selector missing');await evaluate('document.querySelector("select[name=metric-instagram]").focus()');await keypress('ArrowDown','ArrowDown',40);
  check(await evaluate('document.activeElement.value==="IGEV06"'),'The user explicitly chooses the metric later omitted by a refresh');doc(missing).dropReach=true;await click('refresh-instagram');await until('document.body.textContent.includes("This metric was not returned")','Removed metric did not expose an explicit recovery choice');
  check(await evaluate('document.querySelector("select[name=metric-instagram]").value===""&&document.querySelector("select[name=metric-instagram]").textContent.includes("Choose a metric")&&!document.querySelector("[data-metricool-network=instagram] svg")&&document.querySelector("[data-metricool-network=facebook] svg")'),'An omitted selection keeps available choices, avoids silent series replacement and preserves sibling charts');
  await evaluate('document.querySelector("select[name=metric-instagram]").focus()');await keypress('ArrowDown','ArrowDown',40);check(await evaluate('document.activeElement.value==="IGEV05"&&document.querySelector("[data-metricool-network=instagram] svg")&&document.querySelector("[data-metricool-network=instagram] .metricool-kpi strong").textContent==="0"'),'A real keyboard choice restores the available metric without remounting or reauthorizing');
  const raw = 'raw-large'; ready(raw); const largeReport = doc(raw).report; largeReport.rows = Array.from({length:50}, (_,index) => [...largeReport.rows[index%14]]); doc(raw).reports = [largeReport]; doc(raw).networks = ['instagram']; await visit(390, raw);
  await until('document.querySelector(".metricool-chart-empty")', 'Noncanonical chart dates should safely retain a raw-table fallback'); await evaluate('document.querySelector(".metricool-raw-data").open=true');
  check(await evaluate('document.querySelectorAll("tbody tr").length===50&&!document.querySelector(".metricool-chart-line")'), 'All50 raw rows remain inspectable without plotting duplicate-date data'); await capture('raw-large-390', true);
  for (const width of [320,390,1440,3840]) {
    const full = 'full-parent-' + width; ready(full); await visit(width, full); await until('document.querySelectorAll(".metricool-chart svg").length===3', 'Actual parent Analytics chart mount failed');
    await evaluate(`(async () => {
      document.body.style.setProperty('display','block','important');
      document.body.style.setProperty('height','auto','important');
      document.body.style.setProperty('overflow','visible','important');
      for (const href of ${JSON.stringify(globalStyles)}) {
        await new Promise((resolve,reject) => { const link=document.createElement('link');link.rel='stylesheet';link.href=href;link.onload=resolve;link.onerror=reject;document.head.append(link); });
      }
      const admin=[...document.querySelectorAll('link[rel=stylesheet]')].findLast(link=>link.getAttribute('href').includes('/app/admin-next.css'));
      document.head.insertBefore(document.querySelector('link[href="/app/analytics-sources.css"]'),admin);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    })()`);
    check(await evaluate(`document.querySelector('link[rel=stylesheet]:last-of-type').getAttribute('href').includes('admin-next.css')`), width + ' chart fixture includes the complete actual global style stack with final shared brand authority');
    check(await evaluate(`document.querySelector('.an-metricool-view')&&[...document.querySelectorAll('.metricool-chart svg')].every(el=>el.getBoundingClientRect().height>=180)&&[...document.querySelectorAll('.metricool-x-axis,.metricool-y-axis')].every(el=>parseFloat(getComputedStyle(el).fontSize)>=11)`), width + ' actual parent/global ChicagoShots styles keep substantial charts and legible unscaled axes');
    check(await evaluate(`document.querySelector('.metricool-header').getBoundingClientRect().height<150&&document.querySelector('.metricool-header h2').getBoundingClientRect().height<80&&document.querySelector('.metricool-analytics').getBoundingClientRect().width<=1681&&[...document.querySelectorAll('.metricool-raw-data,.metricool-settings')].every(el=>!el.open)`), width + ' full-parent header stays compact with settings and raw tables secondary');
    check(await evaluate(`document.querySelector('[data-an-range]').getClientRects().length===0&&document.querySelector('[data-an-view]').getClientRects().length===0&&document.querySelector('[data-an-shared-refresh]').getClientRects().length===0&&!document.body.textContent.includes('ChatGPT')`), width + ' generic source-management clutter is absent from the actual chart viewport');
    check(await evaluate('document.querySelector(".metricool-header [data-metricool-action=refresh-all]")&&!document.querySelector(".metricool-settings").open'),width+' actual parent preserves the owner Refresh control without opening settings');
    await click('refresh-all'); await until('document.body.textContent.includes("3 reports refreshed")','Full-parent owner refresh did not complete'); check(callsFor(full).filter(row=>row.path.endsWith('/accounts')).length===1&&callsFor(full).filter(row=>row.path.endsWith('/refresh')).length===3,width+' actual full-parent owner refresh reaches the inventory-first scoped native commands');
    const before = callsFor(full).filter(row=>row.path===prefix).length; await evaluate('qa.controller.refresh()'); await until('document.querySelectorAll(".metricool-chart svg").length===3&&document.querySelector(".an-metricool-view")', 'Parent repaint lost charts');
    check(callsFor(full).filter(row=>row.path===prefix).length===before, width + ' shared-source parent repaint preserves mounted private charts without refetch');
    await capture('full-parent-' + width);
  }
  const preference = 'full-legacy-preference';
  ready(preference);
  await visit(390, preference);
  await until('document.querySelectorAll(".metricool-chart svg").length===3', 'Legacy preference still masks the Metricool charts');
  check(await evaluate(`document.querySelector('[data-an-domain]').value==='metricool' && !document.querySelector('[data-direct-social-analytics]')`), 'An old ChicagoShots native selection opens Metricool without mounting direct social analytics');
  const chooseDomain = domain => evaluate(`{const source=document.querySelector('[data-an-domain]');source.value=${JSON.stringify(domain)};source.dispatchEvent(new Event('change'));}`);
  check(await evaluate(`document.querySelector('[data-an-domain] option[value="social"]').textContent==='Direct social analytics'`), 'The source selector distinguishes direct social analytics from Metricool');
  await chooseDomain('social');
  await evaluate('qa.mount()');
  check(await evaluate(`document.querySelector('[data-an-domain]').value==='social' && document.querySelector('[data-direct-social-analytics]')`), 'An explicit ChicagoShots direct selection stays selected when Analytics is reopened');
  check(await evaluate(`localStorage.getItem(${JSON.stringify(chicagoShotsDomainKey)})==='social' && localStorage.getItem(${JSON.stringify(legacyDomainKey)})==='social'`), 'The new selection is scoped and keeps the original preference intact');

  await evaluate(`history.replaceState(null,'','?case=full-legacy-preference&analytics=metricool#page/analytics');qa.mount()`);
  await until('document.querySelectorAll(".metricool-chart svg").length===3', 'An explicit Metricool link must open Metricool over a saved direct selection');
  await chooseDomain('social');
  await evaluate('qa.mount()');
  check(await evaluate(`location.search==='?case=full-legacy-preference' && location.hash==='#page/analytics' && document.querySelector('[data-an-domain]').value==='social'`), 'A source change takes over from the Metricool link while preserving the page and its other parameters');

  await evaluate(`localStorage.removeItem(${JSON.stringify(chicagoShotsDomainKey)});localStorage.setItem(${JSON.stringify(legacyDomainKey)},'money');qa.mount()`);
  check(await evaluate(`document.querySelector('[data-an-domain]').value==='money'`), 'ChicagoShots retains a distinct earlier report choice');

  const metricoolReads = callsFor(preference).filter(row => row.path === prefix).length;
  await evaluate(`qa.tenant='phantomforce';localStorage.setItem(${JSON.stringify(otherDomainKey)},'intelligence');qa.mount()`);
  await until(`document.querySelector('[data-an-domain]').value==='intelligence' && document.body.textContent.includes('0 shared custom sources')`, 'Another workspace lost its existing selection');
  check(await evaluate(`!document.querySelector('[data-an-domain] option[value="metricool"]')`) && callsFor(preference).filter(row => row.path === prefix).length === metricoolReads, 'The ChicagoShots source and its requests stay out of other workspaces');
  await evaluate(`[${[legacyDomainKey, chicagoShotsDomainKey, otherDomainKey].map(key => JSON.stringify(key)).join(',')}].forEach(key=>localStorage.removeItem(key))`);
  const recovery = 'full-connection-recovery';
  ready(recovery);
  doc(recovery).reports.pop();
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 950, deviceScaleFactor: 1, mobile: true });
  await cdp.send('Page.navigate', { url: origin + '/qa?case=' + recovery + '&analytics=metricool&metricoolSettings=1#page/analytics' });
  await until('document.querySelector(".metricool-settings")?.open && document.activeElement === document.querySelector(".metricool-settings > summary")',
    'The Studio recovery link opens and focuses Connection and brand settings.');
  check(await evaluate(`document.querySelector('.metricool-settings [data-metricool-action=connect]').textContent === 'Reconnect Metricool' &&
    document.querySelectorAll('.metricool-chart svg').length === 2 &&
    document.querySelector('[data-metricool-network=youtube]').textContent.includes('No saved report yet') && qa.popup === null`),
  'Recovery preserves verified saved charts and leaves reconnection to an explicit gesture.');
  await cdp.settle();
  check(callsFor(recovery).filter(row => row.path === prefix).length === 1 &&
    callsFor(recovery).every(row => row.method === 'GET'), 'The settings handoff cannot auto-refresh missing reports or open a consent attempt.');
  await click('connect');
  await until('qa.popup?.url && document.querySelector("[data-metricool-action=check]")?.textContent === "Close sign-in and check status"',
    'Explicit reconnect did not open the owned consent popup.');
  check(await evaluate(`document.querySelectorAll('.metricool-chart svg').length === 2 &&
    [...document.querySelectorAll('[data-metricool-action=connect],[data-metricool-action=disconnect],[data-metricool-action=accounts],[data-metricool-action^=refresh-],select[name=brandId]')].every(control => control.disabled)`),
  'Consent leaves verified charts visible and disables competing connection and report changes.');
  await click('check');
  await until('qa.popup.closed && document.querySelector("[data-metricool-action=connect]")?.textContent === "Start sign-in again" && document.querySelector(".metricool-settings")?.open',
    'Closing consent did not restore the report and visible reconnect controls.');
  check(await evaluate('document.querySelectorAll(".metricool-chart svg").length === 2 && document.activeElement === document.querySelector(".metricool-settings > summary")') &&
    callsFor(recovery).filter(row => row.path === prefix).length === 2 && !callsFor(recovery).some(row => row.path.endsWith('/complete')),
  'Closing consent rechecks saved authority, preserves charts, and restores focus without completing sign-in.');

  await click('connect');
  await until('qa.popup?.url && !qa.popup.closed', 'Another consent popup did not appear after reopening.');
  Object.assign(doc(recovery), { completeFailure: 'retain', hold: true });
  await evaluate('qa.callback()');
  for (let index = 0; index < 100 && !doc(recovery).held.length; index++) await pause(15);
  check(doc(recovery).held.length === 1 &&
    await evaluate('qa.popup.closed && !document.querySelector(".metricool-chart") && document.querySelector("[data-metricool-analytics]").getAttribute("aria-busy") === "true"'),
  'An uncertain consent response hides saved values until a fresh native status read verifies access.');
  for (const release of doc(recovery).held.splice(0)) release();
  await until('document.querySelectorAll(".metricool-chart svg").length === 2 && document.querySelector("[role=alert]")?.textContent.includes("Metricool needs approval to read analytics")',
    'A failed reconnect did not restore verified reports and fixed permission feedback.');
  check(await evaluate('!document.body.textContent.includes("PRIVATE_PROVIDER_DETAIL_NEVER_RENDER") && document.activeElement === document.querySelector(".metricool-settings > summary")'),
    'Reverified access restores the saved charts and settings focus without exposing upstream response text.');

  await click('connect');
  await until('qa.popup?.url && !qa.popup.closed', 'Retry did not open its consent popup.');
  await evaluate('qa.callback()');
  await until('document.body.textContent.includes("Metricool reconnected") && document.querySelectorAll(".metricool-chart svg").length === 2',
    'A completed same-brand reconnect did not retain its saved reports.');
  check(callsFor(recovery).filter(row => row.path.endsWith('/complete')).length === 2 &&
    !callsFor(recovery).some(row => row.path.endsWith('/select') || row.path.endsWith('/refresh') || row.path.endsWith('/accounts')),
  'A successful same-brand reconnect keeps the saved selection without implicit selection or report refresh.');

  await click('connect');
  await until('qa.popup?.url && !qa.popup.closed', 'The access-loss consent popup did not open.');
  doc(recovery).completeFailure = 'denied';
  await evaluate('qa.callback()');
  await until('document.querySelector("#mount [role=alert]")?.textContent.includes("ChicagoShots owner or administrator access")',
    'Native authority loss during the reconnect recheck did not replace the Analytics mount.');
  check(await evaluate('qa.popup.closed && !document.querySelector(".metricool-chart") && !document.querySelector("[data-metricool-action=connect]")'),
    'Native role denial after failed consent removes both saved charts and connection actions.');

  const inventoryRecovery = 'full-settings-refresh-recovery';
  ready(inventoryRecovery);
  const inventory = doc(inventoryRecovery);
  inventory.reports.find(report => report.network === 'facebook').rows.at(-1)[1] = 877;
  await cdp.send('Page.navigate', { url: origin + '/qa?case=' + inventoryRecovery + '&analytics=metricool&metricoolSettings=1#page/analytics' });
  await until('document.querySelector(".metricool-settings")?.open && document.querySelectorAll(".metricool-chart svg").length === 3',
    'The inventory recovery fixture did not render the selected account and its saved charts.');
  inventory.accountRefreshFailure = true;
  inventory.hold = true;
  await click('accounts');
  for (let index = 0; index < 100 && !inventory.held.length; index++) await pause(15);
  check(inventory.held.length === 1 &&
    !await evaluate('[...document.querySelectorAll("[role=alert]")].some(el=>el.textContent.includes("sign-in needs to be renewed"))'),
  'Settings waits for a fresh native access read before offering provider sign-in advice.');
  for (const release of inventory.held.splice(0)) release();
  await until('document.querySelector("[role=alert]")?.textContent.includes("Metricool sign-in needs to be renewed")',
    'Settings-only inventory refresh did not show the verified provider sign-in issue.');
  check(await evaluate(`document.querySelector('.metricool-settings').open &&
    document.activeElement === document.querySelector('.metricool-settings > summary') &&
    document.querySelector('[data-metricool-network=facebook] .metricool-kpi strong')?.textContent === '877' &&
    document.querySelectorAll('.metricool-chart svg').length === 3 &&
    !document.body.textContent.includes('PRIVATE_PROVIDER_DETAIL_NEVER_RENDER') && qa.popup === null`),
  'Settings focuses connection recovery and retains the exact authorized chart values without an automatic sign-in.');
  const inventoryCalls = callsFor(inventoryRecovery).filter(row => row.path.startsWith(prefix));
  check(inventoryCalls.length === 3 &&
    inventoryCalls[0].method === 'GET' && inventoryCalls[0].path === prefix &&
    inventoryCalls[1].method === 'POST' && inventoryCalls[1].path === prefix + '/accounts' &&
    inventoryCalls[2].method === 'GET' && inventoryCalls[2].path === prefix,
  'One account inventory request and one native status recheck complete recovery without refreshing or reconnecting other reports.');
  await cdp.settle(); check(!external.length && !serverErrors.length && !cdp.errors.length, 'All requests stayed loopback; no provider, server or uncaught product errors');
  check(await evaluate('localStorage.length===0&&sessionStorage.length===0'), 'No report, native login or OAuth state entered browser storage');
  check(requests.every(row => row.path === '/api/business-workspaces/analytics/sources' || row.path === prefix || ['/start', '/complete', '/accounts', '/select', '/refresh', '/disconnect'].some(suffix => row.path === prefix + suffix)), 'The fixture exercised no posting, scheduling or unrelated endpoints');
  const result = { ok: true, suite: 'metricool-analytics-browser', checks, viewports: [320, 390, 768, 1440], hiddenOwnedProfile: true, loopbackOnly: true, fakePopupOnly: true, noProviderCalls: true, ignoredKnownCancelledInterceptions: cdp.ignoredKnownCancelled, layouts, artifacts };
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, layouts: layouts.map(({ label, width, scrollWidth }) => ({ label, width, scrollWidth })) }));
} finally { cdp?.close(); browser?.kill(); for (const data of documents.values()) for (const release of data.held) release(); await new Promise(resolve => server.close(resolve)); }
