import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real component/CSS, synthetic native endpoints and owned fake OAuth popup.
// The only browser is a fresh hidden profile; external requests are blocked.
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp', 'metricool-analytics-browser', new Date().toISOString().replace(/[:.]/gu, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome is required for the isolated fixture.');
const tenant = 'client-chicagoshots', prefix = '/api/business-workspaces/metricool', state = 'S'.repeat(43), attemptId = 'A'.repeat(43),
  brands = [{ id: 'synthetic-other-brand', name: 'Other synthetic brand' }, { id: 'synthetic-chicagoshots-brand', name: 'ChicagoShots fixture <img src=x>' }];
let origin, browser, cdp, checks = 0; const documents = new Map(), requests = [], external = [], serverErrors = [], layouts = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), check = (value, label) => { assert.ok(value, label); checks++; };
function doc(key) { if (!documents.has(key)) documents.set(key, { version: 0, state: 'disconnected', brands: [], selectedBrand: null, report: null, reports: [], pending: false, canManage: true, status: 200, held: [] }); return documents.get(key); }
function period() { const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()), part = kind => parts.find(row => row.type === kind).value,
  day = Date.parse(`${part('year')}-${part('month')}-${part('day')}T00:00:00Z`); return { from: new Date(day - 14 * 86400000).toISOString().slice(0, 10), to: new Date(day - 86400000).toISOString().slice(0, 10) }; }
function report(network = 'instagram') { return { network, ...period(), timezone: 'America/Chicago', observedAt: new Date().toISOString(), partial: true,
  columns: Array.from({ length: 32 }, (_, index) => ({ id: index === 0 ? 'date' : 'metric-' + index, label: index === 0 ? 'Reported date' : index === 1 ? 'Views' : index === 2 ? 'Missing measure' : 'Fixture metric ' + index })),
  rows: Array.from({ length: 50 }, (_, row) => Array.from({ length: 32 }, (_, column) => column === 0 ? row % 2 ? period().from : period().to : column === 1 ? row : column === 2 ? null : column === 3 ? '0' : column === 5 ? '<img src=x onerror="window.injected=true">' : row + column / 10)) };
}
function ready(key, canManage = true) { const reports = ['instagram', 'facebook', 'youtube'].map(network => report(network)); Object.assign(doc(key), { state: 'ready', brands: structuredClone(brands), selectedBrand: { ...brands[1] }, networks: ['instagram', 'facebook', 'youtube'], report: reports[0], reports, canManage, pending: false }); }
function payload(data) { return { ok: true, tenant_id: tenant, canManage: data.canManage,
  connection: { state: data.state, version: data.version, brands: data.brands, selectedBrand: data.selectedBrand, lastRefreshedAt: data.report?.observedAt || null, pending: data.pending, ...(data.selectedBrand && data.networks !== undefined ? { networks: data.networks } : {}) }, report: data.report, reports: data.reports,
  ignoredCredential: 'PRIVATE_UNKNOWN_FIELD_NEVER_RENDER' }; }
function html(key, host) { return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/command-os.css"><link rel="stylesheet" href="/app/analytics-sources.css"><style>body{margin:0;background:#090f15}main{box-sizing:border-box;width:100%;max-width:1180px;margin:auto;padding:14px;min-width:0}</style></head><body><main id="mount"></main><script type="module">
import {renderMetricoolAnalytics} from '/app/js/metricool-analytics.js';
const handlers=new Map();window.qa={tenant:${JSON.stringify(tenant)},token:'synthetic-metricool-login',session:'synthetic-metricool-session',identity:'synthetic-metricool-owner',key:${JSON.stringify(key)},order:[],signals:[],headersReceived:0,bodyReads:0,popup:null,
 facade:{location:{origin:${JSON.stringify(host)}},open(){qa.order.push('popup');qa.popup={closed:false,location:{replace(url){qa.popup.url=url}},close(){qa.popup.closed=true}};return qa.popup},addEventListener(name,fn){if(!handlers.has(name))handlers.set(name,new Set());handlers.get(name).add(fn)},removeEventListener(name,fn){handlers.get(name)?.delete(fn)}},
 emit(name,value){for(const fn of [...(handlers.get(name)||[])])fn(value)},callback(patch={}){qa.emit('message',{origin:qa.facade.location.origin,source:qa.popup,data:{type:'phantomforce:metricool:callback',state:${JSON.stringify(state)},code:'synthetic-owned-code'},...patch})},
 mount(){qa.controller=renderMetricoolAnalytics(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,getIdentity:()=>qa.identity,windowObject:qa.facade,fetcher:(url,options)=>{qa.order.push(url);qa.signals.push(options.signal);return fetch(url,{...options,headers:{...options.headers,'x-fixture-case':qa.key}}).then(response=>{qa.headersReceived++;const stream=response.body;if(stream){const getReader=stream.getReader.bind(stream);Object.defineProperty(stream,'getReader',{value(...args){qa.bodyReads++;return getReader(...args)}})}return response})}})}};qa.mount();
</script></body></html>`; }
const server = createServer((request, response) => { void (async () => {
  const url = new URL(request.url, origin), json = (status, value) => { if (!response.destroyed) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); } };
  if (url.pathname === '/qa') { const key = url.searchParams.get('case'), host = url.searchParams.get('host') || 'https://app.phantomforce.online'; doc(key); response.writeHead(200, { 'content-type': 'text/html' }); response.end(html(key, host)); return; }
  if (url.pathname.startsWith('/app/')) { const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(target).isFile()) throw Error(); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { json(404, {}); } return; }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  const key = request.headers['x-fixture-case'], data = doc(key); let raw = ''; for await (const chunk of request) raw += chunk; const body = raw ? JSON.parse(raw) : undefined;
  requests.push({ key, path: url.pathname, method: request.method, body });
  if (!url.pathname.startsWith(prefix) || request.headers['x-phantomforce-business'] !== tenant || request.headers.authorization !== 'Bearer synthetic-metricool-login' || request.headers['x-phantomforce-session'] !== 'synthetic-metricool-session') return json(403, { ok: false });
  if (data.status !== 200) return json(data.status, { ok: false, error: 'PRIVATE_PROVIDER_DETAIL_NEVER_RENDER' });
  if (request.method === 'GET' && url.pathname === prefix) {
    const result = payload(data); if (data.hold) { data.hold = false; response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.flushHeaders(); data.held.push(() => { if (!response.destroyed) response.end(JSON.stringify(result)); }); return; } return json(200, result);
  }
  if (request.method !== 'POST' || !data.canManage) return json(403, { ok: false });
  if (url.pathname === prefix + '/complete') {
    assert.deepEqual(body, { attemptId, state, code: 'synthetic-owned-code' }); Object.assign(data, { state: 'authorized', brands: data.emptyAccounts ? [] : structuredClone(brands), pending: false }); data.version++; return json(200, payload(data));
  }
  if (body.expectedVersion !== data.version) return json(409, { ok: false });
  if (url.pathname === prefix + '/start') { data.version++; data.state = 'authorizing'; data.pending = true; return json(200, { ok: true, tenant_id: tenant, authorizationUrl: 'https://app.metricool.com/oauth/authorize?state=' + state, state, attemptId }); }
  if (url.pathname === prefix + '/accounts') { data.version++; data.state = data.reports.length ? 'ready' : 'authorized'; data.brands = structuredClone(brands); if (data.selectedBrand) data.networks = ['instagram', 'facebook', 'youtube']; return json(200, payload(data)); }
  if (url.pathname === prefix + '/select') { const selected = data.brands.find(row => row.id === body.brandId); assert.ok(selected); data.version++; data.selectedBrand = { ...selected }; data.networks = ['instagram', 'facebook', 'youtube']; data.report = null; data.reports = []; return json(200, payload(data)); }
  if (url.pathname === prefix + '/refresh') { assert.ok(['instagram', 'facebook', 'youtube', 'tiktok'].includes(body.network)); assert.ok(data.selectedBrand); data.version++;
    if (data.failNetwork === body.network) { data.failNetwork = null; return json(503, { ok: false }); }
    data.state = 'ready'; data.report = report(body.network); data.reports = [...data.reports.filter(row => row.network !== body.network), data.report]; return json(200, payload(data)); }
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
async function visit(width, key, host) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: width < 700 }); await cdp.send('Page.navigate', { url: origin + '/qa?case=' + key + (host ? '&host=' + encodeURIComponent(host) : '') }); await until('window.qa?.controller', 'Component mount missing'); }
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
    check(await evaluate('document.activeElement.textContent==="All accounts"&&!document.querySelector("details").open'), width + ' selection restores focus to the visible overview and collapses secondary settings');
    check(!callsFor(key).some(row => row.path.endsWith('/refresh')), width + ' selected brand waits for an explicit report refresh');
    await evaluate('document.querySelector("[data-metricool-action=refresh-all]").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('document.body.textContent.includes("3 reports refreshed")', 'All connected reports did not settle');
    check(await evaluate('document.activeElement.textContent==="Refresh all connected"&&document.querySelectorAll("[data-metricool-network]").length===3&&!document.querySelector("select[name=network]")'), width + ' all networks remain together and explicit refresh restores focus');
    const batch = callsFor(key).filter(row => row.path.endsWith('/accounts') || row.path.endsWith('/refresh'));
    check(batch[0].path.endsWith('/accounts') && JSON.stringify(batch.slice(1).map(row => row.body.network)) === JSON.stringify(['instagram', 'facebook', 'youtube']) && batch.every((row, index) => index === 0 || row.body.expectedVersion === batch[index - 1].body.expectedVersion + 1), width + ' one explicit gesture discovers inventory and refreshes latest-version reports sequentially');
    check(await evaluate(`JSON.stringify([...document.querySelector('[data-metricool-network=instagram] dl').querySelectorAll('dd')].map(el=>el.textContent))===JSON.stringify([${JSON.stringify(period().to)},'0','Unavailable','0'])&&document.body.textContent.includes('Latest reported day')`), width + ' overview preserves actual zero and missing values for the latest known reported date');
    await capture('overview-' + width);
    await evaluate('document.querySelector("[data-metricool-action=view-instagram]").focus()'); await keypress('Enter', 'Enter', 13, '\r'); await until('document.querySelectorAll("tbody tr").length===50', 'Saved full report rows missing');
    check(await evaluate('document.activeElement.textContent==="Instagram"&&document.activeElement.getAttribute("aria-pressed")==="true"'), width + ' network selection uses a visible keyboard focus and explicit pressed state');
    check(await evaluate(`JSON.stringify([...document.querySelector('tbody tr').children].slice(0,4).map(el=>el.textContent))===JSON.stringify([${JSON.stringify(period().to)},'0','Unavailable','0'])`), width + ' full report retains actual zero, numeric string and unavailable cells');
    check(await evaluate(`!window.injected&&!document.querySelector('[data-metricool-analytics] img')&&!document.body.textContent.includes('PRIVATE_UNKNOWN_FIELD_NEVER_RENDER')&&document.body.textContent.includes('America/Chicago')&&!document.body.textContent.includes('complete UTC days')`), width + ' report data stays safe text with truthful date semantics');
    const afterRefresh = callsFor(key).length; await evaluate('document.querySelector(".metricool-report-table").focus()'); await keypress('ArrowRight', 'ArrowRight', 39); await pause(100);
    check(await evaluate('document.activeElement.classList.contains("metricool-report-table")&&document.activeElement.scrollLeft>0'), width + ' report region supports real keyboard horizontal inspection'); check(callsFor(key).length === afterRefresh, width + ' table interaction does not poll or fetch'); await evaluate('document.querySelector(".metricool-report-table").scrollLeft=0'); await capture('ready-' + width, true);
    doc(key).canManage = false; await click('check'); await until('document.body.textContent.includes("Read-only access.")', 'Read-only state missing');
    check(await evaluate(`[...document.querySelectorAll('button')].every(el=>/^(check|view-|open-)/.test(el.dataset.metricoolAction))&&!document.querySelector('form')&&document.querySelectorAll('[data-metricool-network]').length===3`), width + ' authorized read-only owners retain all saved accounts with no write controls');
    await click('view-instagram'); await capture('readonly-' + width, true);
    doc(key).report = { ...report(), columns: [], rows: [] }; delete doc(key).report.timezone; doc(key).reports = [doc(key).report]; await click('check'); await until('document.body.textContent.includes("No rows were returned")', 'Empty report missing');
    check(await evaluate('!document.querySelector("tbody")&&document.body.textContent.includes("Dates as reported by Metricool")'), width + ' empty legacy report does not invent data or a timezone'); await capture('empty-' + width);
    doc(key).status = 503; await click('check'); await until('document.querySelector("[role=alert]")', 'Unavailable state missing');
    check(await evaluate('!document.querySelector("table")&&!document.body.textContent.includes("synthetic brand")&&!document.body.textContent.includes("PRIVATE_PROVIDER_DETAIL_NEVER_RENDER")'), width + ' errors clear private reports and never expose provider diagnostics'); await capture('error-' + width);
    doc(key).status = 200; ready(key); await click('check'); await until('document.querySelectorAll("[data-metricool-network]").length===3', 'Ready recovery missing'); doc(key).status = 403; await click('check'); await until('!qa.controller.active()', 'Access-denied teardown missing');
    check(await evaluate('!document.querySelector("table")&&!document.querySelector("form")&&!document.body.textContent.includes("ChicagoShots fixture")'), width + ' actual access denial clears private tables, names and forms');
  }
  const partial = 'partial-refresh'; ready(partial); doc(partial).version = 10; delete doc(partial).networks; doc(partial).failNetwork = 'facebook';
  doc(partial).reports.find(row => row.network === 'facebook').rows[0][1] = 777;
  await visit(390, partial); await until('document.querySelector("[data-metricool-action=refresh-all]")', 'Unknown inventory overview missing');
  check(await evaluate('document.body.textContent.includes("Connected accounts have not been checked")&&!document.body.textContent.includes("0 connected networks")'), 'Older saved reports do not invent connected-account counts');
  await click('refresh-all'); await until('document.body.textContent.includes("2 reports refreshed; 1 account needs attention")', 'Partial sibling refresh did not settle');
  const partialCalls = callsFor(partial); check(JSON.stringify(partialCalls.map(row => row.path.replace(prefix, '') || 'GET')) === JSON.stringify(['GET', '/accounts', '/refresh', '/refresh', 'GET', '/refresh']), 'Failed provider account is authority-rechecked before continuing its sibling');
  check(JSON.stringify(partialCalls.filter(row => row.path.endsWith('/refresh')).map(row => [row.body.network, row.body.expectedVersion])) === JSON.stringify([['instagram', 11], ['facebook', 12], ['youtube', 13]]), 'Partial refresh never reuses a stale custody version');
  check(await evaluate(`document.querySelectorAll('[data-metricool-network]').length===3&&document.querySelector('[data-metricool-network=facebook]').textContent.includes('777')&&document.querySelector('[data-metricool-network=facebook] [role=alert]')&&document.querySelector('[data-metricool-network=youtube]').textContent.includes('Observed')&&qa.popup===null`), 'Partial errors preserve the failed saved report and successful sibling cards without OAuth');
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
  const admin = 'admin-read'; ready(admin); await visit(320, admin, 'https://admin.phantomforce.online'); await until('document.querySelector("[data-metricool-action=view-instagram]")', 'Admin saved report missing');
  check(await evaluate(`!document.querySelector('form')&&[...document.querySelectorAll('button')].every(el=>/^(check|view-|open-)/.test(el.dataset.metricoolAction))&&document.querySelector('a.btn').href==='https://app.phantomforce.online/app/#ws/analytics'`), 'Noncanonical host keeps saved account views and the fixed app link, with no writes');
  await click('view-instagram'); await evaluate('document.querySelector("details").open=true'); await capture('admin-read-320', true);
  await cdp.settle(); check(!external.length && !serverErrors.length && !cdp.errors.length, 'All requests stayed loopback; no provider, server or uncaught product errors');
  check(await evaluate('localStorage.length===0&&sessionStorage.length===0'), 'No report, native login or OAuth state entered browser storage');
  check(requests.every(row => row.path === prefix || ['/start', '/complete', '/accounts', '/select', '/refresh', '/disconnect'].some(suffix => row.path === prefix + suffix)), 'The fixture exercised no posting, scheduling or unrelated endpoints');
  const result = { ok: true, suite: 'metricool-analytics-browser', checks, viewports: [320, 390, 768, 1440], hiddenOwnedProfile: true, loopbackOnly: true, fakePopupOnly: true, noProviderCalls: true, ignoredKnownCancelledInterceptions: cdp.ignoredKnownCancelled, layouts, artifacts };
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, layouts: layouts.map(({ label, width, scrollWidth }) => ({ label, width, scrollWidth })) }));
} finally { cdp?.close(); browser?.kill(); for (const data of documents.values()) for (const release of data.held) release(); await new Promise(resolve => server.close(resolve)); }
