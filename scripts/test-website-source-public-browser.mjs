import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp/website-source-public-browser', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(artifacts, { recursive: true });
const temporary = await mkdtemp(path.join(tmpdir(), 'pf-website-public-browser-'));
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Owned headless Chromium is available');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), marker = 'SYNTHETIC_PRIVATE_URL_QUERY';
let checks = 0, child, browser, browserCdp, ready, sequence = 0, stderr = '';
const pending = new Map(), servers = [], blocked = [], sessions = new Map(), runtimeErrors = [];
const check = (value, why) => { assert.ok(value, why); checks++; }, equal = (a, b, why = '') => { assert.deepEqual(a, b, why); checks++; };
const escaped = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
async function externalServer() {
  let origin;
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    if (url.pathname === '/seed.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end("localStorage.setItem('SYNTHETIC_STORAGE_CANARY','PRIVATE_STORAGE_VALUE');document.cookie='synthetic_private_cookie=PRIVATE_COOKIE_VALUE; path=/';"); return; }
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    const brand = ready?.brands.find(row => url.pathname === '/page/' + row.tenantId);
    if (!brand) { response.writeHead(404); response.end(); return; }
    let snippet = brand.install.snippet;
    if (url.searchParams.get('mode') === 'wrong-origin') snippet = ready.brands[1].install.snippet;
    if (url.searchParams.get('mode') === 'old') snippet = brand.oldSnippet;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self' " + ready.publicOrigin + "; connect-src " + ready.publicOrigin + "; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic website</title><style>body{font:18px system-ui;margin:24px}a{display:block;padding:18px;background:#dcecff;max-width:100%;overflow-wrap:anywhere}</style><script src="/seed.js"></script>' + snippet + snippet + '</head><body><h1>' + escaped(brand.tenantId) + '</h1><p>Synthetic owned installation test.</p>' + brand.install.contactSnippet + '</body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = 'http://127.0.0.1:' + server.address().port; servers.push(server); return origin;
}
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), handlers = new Map(); let number = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const value = JSON.parse(String(event.data));
    if (value.method) for (const handler of handlers.get(value.method) || []) void Promise.resolve(handler(value.params, value.sessionId)).catch(error => runtimeErrors.push(String(error.message)));
    const call = calls.get(value.id); if (call) { calls.delete(value.id); clearTimeout(call.timer); value.error ? call.reject(Error(value.error.message)) : call.resolve(value.result); }
  });
  return { on(name, action) { const list = handlers.get(name) || []; list.push(action); handlers.set(name, list); }, close() { socket.close(); },
    async send(method, params = {}, sessionId) { await opened; return new Promise((resolve, reject) => {
      const id = ++number, timer = setTimeout(() => { calls.delete(id); reject(Error('Owned browser command timeout: ' + method)); }, 15000);
      calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    }); } };
}
async function evaluate(sessionId, expression) {
  const result = await browserCdp.send('Runtime.evaluate', { expression: '{' + expression + '}', awaitPromise: true, returnByValue: true }, sessionId);
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function until(work, why) { for (let i = 0; i < 120; i++) { if (await work()) return; await pause(50); } throw Error('Fixture did not settle: ' + why); }
async function rpc(command, fields = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error('Owned fixture timeout: ' + command)); }, 15000);
    pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, command, ...fields }) + '\n');
  });
}
const totals = snapshot => Object.fromEntries(snapshot.aggregates.map(group => [group.tenantId, group.installations.reduce((sum, row) => ({
  page_view: sum.page_view + row.days.reduce((n, day) => n + day.page_view, 0), contact_open: sum.contact_open + row.days.reduce((n, day) => n + day.contact_open, 0),
}), { page_view: 0, contact_open: 0 })]));
async function screenshot(sessionId, name) {
  check(await evaluate(sessionId, 'document.documentElement.scrollWidth<=innerWidth+1'), name + ' fits mobile viewport');
  const result = await browserCdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(result.data, 'base64'));
}
try {
  const origins = [await externalServer(), await externalServer()];
  child = spawn(process.execPath, ['--import', pathToFileURL(path.join(root, 'node_modules/tsx/dist/loader.mjs')).href, path.join(root, 'server/scripts/website-source-public-browser-fixture.ts'), temporary, JSON.stringify(origins)], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  let readyResolve, readyReject;
  const startup = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const startupTimer = setTimeout(() => readyReject(Error('Owned fixture startup timeout')), 20000);
  child.stderr.on('data', chunk => { if (stderr.length < 8192) stderr += chunk.toString(); });
  child.on('exit', code => { if (!ready) readyReject(Error('Owned fixture exited before ready: ' + code + ' ' + stderr)); for (const item of pending.values()) { clearTimeout(item.timer); item.reject(Error('Owned fixture exited')); } });
  lines.on('line', line => {
    if (line.length > 2 * 1024 * 1024) return readyReject(Error('Owned fixture output bound'));
    let value; try { value = JSON.parse(line); } catch { return readyReject(Error('Owned fixture returned unexpected output')); }
    if (value.ready) { ready = value; clearTimeout(startupTimer); readyResolve(value); return; }
    const item = pending.get(value.id); if (item) { pending.delete(value.id); clearTimeout(item.timer); value.ok ? item.resolve(value.value) : item.reject(Error(value.error)); }
  });
  await startup; equal(ready.brands.length, 3);
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  let debugPort;
  await until(() => { try { const text = readFileSync(portFile, 'utf8'); if (/^[0-9]+\r?\n\/devtools\/browser\//u.test(text)) debugPort = text.split('\n')[0].trim(); } catch {} return Boolean(debugPort); }, 'owned browser starts');
  const debug = 'http://127.0.0.1:' + debugPort, version = await fetch(debug + '/json/version').then(response => response.json());
  browserCdp = connect(version.webSocketDebuggerUrl);
  const allowed = [...origins, ready.publicOrigin];
  browserCdp.on('Fetch.requestPaused', async (event, sessionId) => {
    const permitted = allowed.some(origin => event.request.url.startsWith(origin + '/')) || event.request.url === 'about:blank' || event.request.url.startsWith('data:');
    if (!permitted) blocked.push({ scheme: event.request.url.split(':')[0] });
    await browserCdp.send(permitted ? 'Fetch.continueRequest' : 'Fetch.failRequest', permitted ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }, sessionId);
  });
  browserCdp.on('Runtime.exceptionThrown', event => runtimeErrors.push(event.exceptionDetails.exception?.description || event.exceptionDetails.text));
  browserCdp.on('Target.attachedToTarget', async event => {
    if (event.targetInfo.type !== 'page') {
      await browserCdp.send('Network.enable', {}, event.sessionId).catch(() => {});
      await browserCdp.send('Network.setBlockedURLs', { urls: ['*'] }, event.sessionId).catch(() => {});
      await browserCdp.send('Runtime.runIfWaitingForDebugger', {}, event.sessionId); return;
    }
    const item = { targetId: event.targetInfo.targetId, sessionId: event.sessionId, ready: false, stage: 'fetch' }; sessions.set(event.targetInfo.targetId, item);
    // Install interception before releasing a popup's initial navigation.
    // Page.enable can await its renderer while that target is debugger-paused.
    await browserCdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, item.sessionId);
    item.stage = 'resume'; await browserCdp.send('Runtime.runIfWaitingForDebugger', {}, item.sessionId);
    item.stage = 'page'; await browserCdp.send('Page.enable', {}, item.sessionId); await browserCdp.send('Runtime.enable', {}, item.sessionId);
    await browserCdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 }, item.sessionId);
    item.ready = true; item.stage = 'ready';
  });
  await browserCdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  const target = await browserCdp.send('Target.createTarget', { url: 'about:blank' });
  await until(() => sessions.get(target.targetId)?.ready, 'controlled page attached'); const main = sessions.get(target.targetId).sessionId;
  const visit = async (brand, mode) => {
    await browserCdp.send('Page.navigate', { url: brand.origin + '/page/' + brand.tenantId + '?' + marker + '=1' + (mode ? '&mode=' + mode : '') }, main);
    await until(async () => await evaluate(main, "document.readyState==='complete'"), 'external website document');
  };
  for (const brand of ready.brands) {
    await visit(brand);
    await until(async () => totals(await rpc('snapshot'))[brand.tenantId].page_view === 1, 'real anonymous page signal for ' + brand.tenantId);
    check(await evaluate(main, "[...document.querySelectorAll('script[src*=\"install.js\"]')].every(node=>node.crossOrigin==='anonymous'&&node.referrerPolicy==='no-referrer')"), 'Returned script uses anonymous CORS and no referrer');
  }
  let snapshot = await rpc('snapshot');
  equal(totals(snapshot), { 'client-chicagoshots': { page_view: 1, contact_open: 0 }, 'hot-flash-docs': { page_view: 1, contact_open: 0 }, 'gridiron-queens': { page_view: 1, contact_open: 0 } }, 'Three brands keep independent durable signals despite duplicate script tags');
  const first = ready.brands[0], hot = ready.brands[1], signal = snapshot.requests.find(row => row.path.endsWith('/events') && row.method === 'POST' && row.path.includes(first.tenantId));
  const raw = async (brand, suffix, options = {}) => fetch(ready.publicOrigin + '/api/public/workspace-websites/' + brand.tenantId + '/' + brand.publicId + suffix, { redirect: 'manual', signal: AbortSignal.timeout(6000), ...options });
  equal((await raw(first, '/events', { method: 'POST', headers: { origin: first.origin, 'content-type': 'application/json' }, body: JSON.stringify(signal.body) })).status, 200, 'Committed duplicate is an idempotent receipt');
  equal((await raw(first, '/install.js')).status, 403, 'Missing origin is denied');
  equal((await raw(first, '/events', { method: 'POST', headers: { origin: hot.origin, 'content-type': 'application/json' }, body: JSON.stringify({ eventId: randomBytes(32).toString('base64url'), event: 'page_view' }) })).status, 403, 'Wrong origin cannot collect');
  const foreign = { ...first, publicId: hot.publicId };
  equal((await raw(foreign, '/events', { method: 'POST', headers: { origin: first.origin, 'content-type': 'application/json' }, body: JSON.stringify({ eventId: randomBytes(32).toString('base64url'), event: 'page_view' }) })).status, 404, 'A capability cannot be borrowed across the workspace path');
  equal((await raw(first, '/events', { method: 'POST', headers: { origin: first.origin, 'content-type': 'application/json' }, body: JSON.stringify({ eventId: randomBytes(32).toString('base64url'), event: 'page_view', tenant_id: hot.tenantId }) })).status, 400, 'Payload cannot retarget an installation');
  await visit(first, 'wrong-origin'); await pause(250); equal(totals(await rpc('snapshot')), totals(snapshot), 'Browser cannot execute another origin installation');
  await rpc('pause', { tenantId: hot.tenantId }); await visit(hot); await pause(200); equal(totals(await rpc('snapshot'))[hot.tenantId].page_view, 1, 'Paused installation cannot collect from an old HTML snippet');
  await rpc('enable', { tenantId: hot.tenantId }); hot.oldSnippet = hot.install.snippet;
  const rotated = await rpc('rotate', { tenantId: hot.tenantId }); const old = { ...hot }; Object.assign(hot, rotated); hot.oldSnippet = old.install.snippet;
  equal(hot.installationId, old.installationId); check(hot.publicId !== old.publicId, 'Rotation changes only the public collection capability');
  await visit(hot, 'old'); await pause(200); equal(totals(await rpc('snapshot'))[hot.tenantId].page_view, 1, 'Rotated old script cannot collect');
  await visit(hot);
  await until(async () => totals(await rpc('snapshot'))[hot.tenantId].page_view === 2, 'new current installation code');
  await screenshot(main, 'external-site-390');
  const beforeTargets = new Set(sessions.keys());
  const contactPoint = await evaluate(main, "(()=>{const box=document.querySelector('a[data-phantomforce-contact]').getBoundingClientRect();return{x:box.left+box.width/2,y:box.top+box.height/2}})()");
  await browserCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: contactPoint.x, y: contactPoint.y }, main);
  await browserCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: contactPoint.x, y: contactPoint.y }, main);
  let popup;
  await until(() => { popup = [...sessions.values()].find(item => !beforeTargets.has(item.targetId) && item.ready); return Boolean(popup); }, 'actual contact popup');
  await until(async () => await evaluate(popup.sessionId, "document.querySelector('[data-intake-form]')?.hidden===false"), 'actual hosted intake module');
  equal(await evaluate(popup.sessionId, "location.origin"), ready.publicOrigin);
  await pause(1650);
  const message = 'SYNTHETIC_BROWSER_REVIEW_PRIVATE_TO_HFD';
  await evaluate(popup.sessionId, "document.querySelector('[name=kind]').value='review';document.querySelector('[name=message]').value=" + JSON.stringify(message) + ";document.querySelector('[data-intake-form]').requestSubmit()");
  await until(async () => await evaluate(popup.sessionId, "document.querySelector('[data-intake-complete]')?.hidden===false"), 'actual durable anonymous hosted submission through global paywall');
  await screenshot(popup.sessionId, 'hosted-receipt-390');
  const inbox = await rpc('inbox', { tenantId: hot.tenantId }), item = inbox.items.find(row => row.body.includes(message));
  check(item && item.kind === 'review' && item.categoryId === 'reviews', 'Actual visitor submission reaches only its workspace Inbox category');
  const triaged = await rpc('triage', { tenantId: hot.tenantId, message });
  equal(triaged.item.categoryId, triaged.categoryId); equal(triaged.item.notes, 'Synthetic retained website note');
  for (const brand of [ready.brands[0], ready.brands[2]]) equal((await rpc('inbox', { tenantId: brand.tenantId })).items.length, 0, 'Peer inbox remains empty');
  snapshot = await rpc('snapshot');
  equal(totals(snapshot), { 'client-chicagoshots': { page_view: 1, contact_open: 0 }, 'hot-flash-docs': { page_view: 2, contact_open: 1 }, 'gridiron-queens': { page_view: 1, contact_open: 0 } });
  for (const brand of ready.brands) {
    const analytics = await rpc('analytics', { tenantId: brand.tenantId });
    const sources = analytics.sources.filter(row => row.definition.adapterId === 'workspace-website-signals');
    equal(sources.length, 2); check(sources.every(row => row.definition.reference === brand.installationId), 'Analytics reference matches only the immutable installation');
    equal(sources.find(row => row.definition.metric === 'page_view').points.at(-1).value, totals(snapshot)[brand.tenantId].page_view);
    equal(sources.find(row => row.definition.metric === 'contact_open').points.at(-1).value, totals(snapshot)[brand.tenantId].contact_open);
    check(!JSON.stringify(sources).includes(message) && !JSON.stringify(sources).includes(brand.publicId), 'Analytics contains counts, not private submission bodies or public collection keys');
  }
  const publicRequests = snapshot.requests.filter(row => row.path.includes('/workspace-websites/'));
  check(publicRequests.some(row => row.method === 'OPTIONS' && row.status === 204), 'Real browser CORS preflight reaches the route-specific override');
  check(publicRequests.filter(row => row.status < 300).every(row => row.allowOrigin === row.origin && !row.allowCredentials), 'Global credentialed CORS never broadens the public installation policy');
  check(publicRequests.every(row => !row.cookie && !row.authorization && !row.session && !row.referrer), 'Real public requests omit cookies, dashboard sessions and referrers');
  const acceptedSignals = publicRequests.filter(row => row.method === 'POST' && row.status < 300);
  check(acceptedSignals.every(row => JSON.stringify(Object.keys(row.body).sort()) === JSON.stringify(['event', 'eventId']) && !JSON.stringify(row.body).includes(marker) && !JSON.stringify(row.body).includes('PRIVATE_')), 'Signal bodies omit URLs, queries, storage identifiers, cookies, user agents and visitor content');
  equal(blocked.length, 0, 'No external browser network is used'); equal(runtimeErrors, [], 'No uncaught browser execution errors');
  writeFileSync(path.join(artifacts, 'summary.json'), JSON.stringify({ ok: true, checks, totals: totals(snapshot), publicRequests, blocked, actualGlobalPaywall: true, actualGlobalCredentialedCors: true, actualIntakeInboxAnalytics: true }, null, 2));
  console.log(JSON.stringify({ ok: true, suite: 'website-source-public-browser', checks, artifacts, actualFastify: true, actualStores: true, actualBrowser: true, loopbackOnly: true }));
} catch (error) {
  const targets = browserCdp ? await browserCdp.send('Target.getTargets').catch(() => null) : null;
  writeFileSync(path.join(artifacts, 'failure.json'), JSON.stringify({ message: String(error.message), stderr, runtimeErrors, targets, sessions: [...sessions.values()] }, null, 2)); throw error;
} finally {
  browserCdp?.close(); browser?.kill();
  if (child && child.exitCode === null) { try { await rpc('close'); } catch {} child.stdin.end(); await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(3000)]); if (child.exitCode === null) child.kill(); }
  for (const server of servers) await new Promise(resolve => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
