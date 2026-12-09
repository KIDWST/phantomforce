import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Owns a fresh headless browser profile and loopback-only fixture. No production
// API, provider, login, existing browser, mailbox, or organization is accessed.
const root = fileURLToPath(new URL('../', import.meta.url));
const runDir = path.resolve(process.env.PHANTOMFORCE_INBOX_BROWSER_ARTIFACTS || path.join(root, 'tmp', 'operations-inbox', new Date().toISOString().replace(/[:.]/g, '-')));
mkdirSync(runDir, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chromePath, 'Chrome is required for isolated inbox browser QA');
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const documents = new Map(), modes = new Map(), requests = [], pending = new Map(), results = [], external = [];
const now = '2026-11-29T18:00:00.000Z';
let origin, sequence = 0;
const category = (id, name) => ({ id, name, version: 1, createdAt: now, updatedAt: now });
const fixtureItem = (tenantId, id, extra = {}) => ({ id, tenantId, source: 'website', sourceId: id, sourceLabel: 'Booking website', kind: 'inquiry', title: 'A website inquiry', body: 'Source text stays unchanged.', author: 'Fixture client', occurredAt: now, url: 'https://chicagoshots.com/', status: 'new', priority: 'normal', categoryId: 'general', assignee: '', notes: '', version: 1, createdAt: now, updatedAt: now, origin: 'source', readOnlySource: true, ...extra });
function documentFor(tenant) {
  if (!documents.has(tenant)) documents.set(tenant, { items: modes.get(tenant) === 'empty' || tenant === 'fixture-brand-b' ? [] : [fixtureItem(tenant, 'website-one'), fixtureItem(tenant, 'unsafe-social', { source: 'facebook', sourceLabel: 'Facebook', kind: 'comment', title: '<img src=x onerror="window.qaInjected=true">', body: 'Unsafe source URL is not linked.', url: 'https://facebook.com.evil.example/private', categoryId: 'questions' }), fixtureItem(tenant, 'youtube-one', { source: 'youtube-comments', sourceLabel: 'YouTube comments', kind: 'comment', title: 'A published video comment', url: 'https://www.youtube.com/watch?v=fixture0001&lc=comment-one' })], categories: [category('general', 'General'), category('questions', 'Questions')] });
  return documents.get(tenant);
}
function snapshot(tenant) {
  const data = documentFor(tenant);
  return { ok: true, tenant_id: tenant, canManage: modes.get(tenant) !== 'member', ...data, updatedAt: now, summary: { total: data.items.length }, sources: [
    { id: 'manual', label: 'Manual records', available: true, connectionState: 'not_applicable', inboxState: 'ready', detail: 'Items recorded by your team.' },
    { id: 'website', label: 'Website', available: true, connectionState: 'connected', inboxState: 'ready', detail: 'Website inquiries are available.' },
    { id: 'email', label: 'Email', available: true, connectionState: 'connected', inboxState: 'partial', detail: 'Verified reply receipts only; this is not a full mailbox.' },
    { id: 'facebook', label: 'Facebook', available: false, connectionState: 'connected', analyticsState: 'connected', inboxState: 'adapter_required', detail: 'Analytics is authorized. Comment sync is not available.' },
    { id: 'instagram', label: 'Instagram', available: false, connectionState: 'authorization_required', inboxState: 'not_configured', detail: 'Connect an authorized account first.' },
    { id: 'youtube-comments', label: 'YouTube comments', available: true, connectionState: 'connected', inboxState: 'ready', detail: 'A bounded recent window of published video comments. Cached comments are retained for up to 30 days; refreshing renews observed items.' },
  ] };
}
function projectRequests(tenant) {
  return { ok: true, tenant_id: tenant, version: 1, canManage: true, published: { formId: 'F'.repeat(43), version: 1, digest: 'a'.repeat(64), enabled: true, title: 'Synthetic website form', intro: '', submitLabel: 'Send request', successMessage: 'Received', fields: [] }, draft: null,
    submissions: [{ id: 'S'.repeat(43), status: 'requested', stage: 'new', revision: 1, createdAt: now, formVersion: 1, formDigest: 'a'.repeat(64), answerCount: 3, summary: { name: 'SYNTHETIC_REQUEST_CONTACT', projectType: 'Sports coverage', brief: 'PRIVATE_SAVED_BRIEF <img src=x onerror="window.qaInjected=true">', dateStart: '2026-12-11' } }], counts: { totalSubmissions: 1, returnedSubmissions: 1, offset: 0, nextOffset: null } };
}
function html(tenant, mode) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/operations-inbox.css"><style>body{margin:0;background:#090f15}#qa-mount{padding:16px;min-width:0;width:100%;max-width:100%}</style></head><body><main id="qa-mount"></main><script type="module">
    import {renderOperationsInbox} from '/app/js/operations-inbox.js';
    window.qa={tenant:${JSON.stringify(tenant)},mode:${JSON.stringify(mode)},mount(){const prior=document.querySelector('#qa-mount');const mount=document.createElement('main');mount.id='qa-mount';prior.replaceWith(mount);this.controller=renderOperationsInbox(mount,{getTenant:()=>this.tenant,getToken:()=> 'fixture-token-not-real',workspaceName:this.tenant,navigate:route=>this.lastRoute=route,onOpenRequest:ref=>this.lastRequest=ref,onOpenConnection:provider=>this.lastConnection=provider,renderDrafts:(target)=>target.innerHTML='<p data-qa-drafts>Existing communication drafts preserved</p>'});},switchTenant(tenant){window.dispatchEvent(new Event('pf:business-switch-start'));this.tenant=tenant;this.mount();}};qa.mount();
  </script></body></html>`;
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); };
  if (url.pathname === '/qa') {
    const tenant = url.searchParams.get('tenant'), mode = url.searchParams.get('mode') || 'manager'; modes.set(tenant, mode);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(html(tenant, mode)); return;
  }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!target.startsWith(path.resolve(root, 'app') + path.sep)) return json(403, { error: 'fixture_path_denied' });
    try { if (!statSync(target).isFile()) throw new Error('not_file'); response.writeHead(200, { 'content-type': target.endsWith('.css') ? 'text/css' : target.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); response.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  let raw = ''; for await (const chunk of request) raw += chunk;
  const body = raw ? JSON.parse(raw) : {}, tenant = request.headers['x-phantomforce-business'];
  requests.push({ path: url.pathname, method: request.method, tenant, body });
  if (!tenant || request.headers.authorization !== 'Bearer fixture-token-not-real') return json(401, { ok: false });
  if (request.method === 'GET' && url.pathname === '/api/business-workspaces/mailboxes') return json(200, { ok: true, tenant_id: tenant, mailboxes: [], readiness: { state: 'configuration_required', canConnect: false } });
  if (request.method === 'GET' && url.pathname === '/api/business-workspaces/project-booking/submissions') return json(200, projectRequests(tenant));
  const mode = modes.get(tenant), data = documentFor(tenant), prefix = '/api/business-workspaces/inbox';
  if (request.method === 'GET' && url.pathname === prefix) {
    if (mode === 'error') return json(503, { ok: false, error: 'fixture_error' });
    if (mode === 'delayed') { pending.set(tenant, () => { pending.delete(tenant); if (!response.writableEnded) json(200, snapshot(tenant)); }); return; }
    return json(200, snapshot(tenant));
  }
  if (mode === 'member') return json(403, { ok: false });
  if (request.method === 'POST' && url.pathname === prefix + '/sync') return json(200, snapshot(tenant));
  if (request.method === 'POST' && url.pathname === prefix + '/items') {
    const existing = data.items.find(item => item.idempotencyKey === body.idempotencyKey);
    if (existing) return json(200, { ok: true, tenant_id: tenant, item: existing });
    const item = fixtureItem(tenant, `manual-${++sequence}`, { ...body, source: 'manual', sourceLabel: 'Manual record', origin: 'manual', readOnlySource: false, url: null }); data.items.push(item);
    return json(201, { ok: true, tenant_id: tenant, item });
  }
  if (request.method === 'PATCH' && url.pathname.startsWith(prefix + '/items/')) {
    const item = data.items.find(item => item.id === decodeURIComponent(url.pathname.split('/').at(-1)));
    if (!item) return json(404, { ok: false });
    if (mode === 'conflict' || item.version !== body.expectedVersion) return json(409, { ok: false });
    const { expectedVersion: _version, ...changes } = body; Object.assign(item, changes, { version: item.version + 1 }); return json(200, { ok: true, tenant_id: tenant, item });
  }
  if (request.method === 'POST' && url.pathname === prefix + '/categories') {
    const created = category(`custom-${++sequence}`, body.name); data.categories.push(created); return json(201, { ok: true, tenant_id: tenant, category: created });
  }
  if (request.method === 'PATCH' && url.pathname.startsWith(prefix + '/categories/')) {
    const current = data.categories.find(row => row.id === decodeURIComponent(url.pathname.split('/').at(-1)));
    if (!current || current.version !== body.expectedVersion) return json(409, { ok: false });
    Object.assign(current, { name: body.name, version: current.version + 1 }); return json(200, { ok: true, tenant_id: tenant, category: current });
  }
  return json(404, { ok: false });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), handlers = new Map(), errors = []; let number = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) handlers.get(message.method)?.(message.params); const call = calls.get(message.id); if (!call) return; calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(new Error(message.error.message)) : call.resolve(message.result); });
  return { errors, on: (name, handler) => handlers.set(name, handler), close() { for (const call of calls.values()) { clearTimeout(call.timer); call.reject(new Error('Owned browser fixture closed')); } calls.clear(); socket.close(); }, async send(method, params = {}) { await opened; const id = ++number; return new Promise((resolve, reject) => { const timer = setTimeout(() => { calls.delete(id); reject(new Error(`Browser timeout: ${method}`)); }, 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
let browser, cdp, closing = false;
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{\n${expression}\n}`, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression, label) { for (let attempt = 0; attempt < 100; attempt++) { if (await evaluate(expression).catch(() => false)) return; await sleep(60); } throw new Error(label); }
async function navigate(width, mode, tenant = `fixture-${mode}-${width}`) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1000, deviceScaleFactor: 1, mobile: width < 500 });
  await cdp.send('Page.navigate', { url: `${origin}/qa?tenant=${tenant}&mode=${mode}` });
  await waitFor(`window.qa?.controller && ${mode === 'error' ? `document.querySelector('[role="alert"]')` : mode === 'delayed' ? 'true' : `document.querySelector('.oi-workbench')`}`, 'Inbox fixture did not settle'); return tenant;
}
async function layout(label) {
  const result = await evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})'); assert.ok(result.scrollWidth <= result.width + 1, `${label} overflow: ${JSON.stringify(result)}`);
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); writeFileSync(path.join(runDir, `${label}.png`), Buffer.from(screenshot.data, 'base64')); results.push({ label, ...result });
  const full = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(runDir, `${label}-full.png`), Buffer.from(full.data, 'base64'));
}
try {
  const profile = path.join(runDir, 'browser-profile'); mkdirSync(profile, { recursive: true });
  browser = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let attempt = 0; attempt < 100 && !existsSync(portFile); attempt++) await sleep(100); assert.ok(existsSync(portFile), 'Owned browser did not start');
  const debugOrigin = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`;
  const target = await fetch(`${debugOrigin}/json/new?about:blank`, { method: 'PUT' }).then(result => result.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(`${origin}/`) || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) external.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(error => { if (!closing) cdp.errors.push(error.message); }); });
  for (const width of [320, 390, 1440]) {
    await navigate(width, 'empty'); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-item]').length`), 0); assert.ok(await evaluate(`document.body.textContent.includes('No saved activity loaded')`)); await layout(`empty-${width}`);
    const tenant = await navigate(width, 'manager');
    await evaluate(`document.querySelector('.oi-sources summary').click()`); assert.ok(await evaluate(`document.body.textContent.includes('Partial inbox coverage') && document.body.textContent.includes('Inbox sync not available') && document.body.textContent.includes('Connection needed')`)); await layout(`sources-${width}`);
    await evaluate(`document.querySelector('.oi-categories summary').click();const f=document.querySelector('[data-oi-new-category]');f.elements.name.value='Sponsorship';f.requestSubmit()`);
    await waitFor(`document.querySelector('[data-oi-category] input[value="Sponsorship"]')`, 'Custom category did not save');
    const custom = documentFor(tenant).categories.find(row => row.name === 'Sponsorship'); assert.ok(custom);
    await evaluate(`const f=document.querySelector('[data-oi-category="${custom.id}"]');f.elements.name.value='Partner questions';f.requestSubmit()`);
    await waitFor(`document.querySelector('[data-oi-category] input[value="Partner questions"]')`, 'Category rename did not save');
    await evaluate(`document.querySelector('[data-oi-add]').click();const f=document.querySelector('[data-oi-compose]');f.elements.title.value='Sponsor question ${width}';f.elements.body.value=${JSON.stringify('Fixture question\nSecond line')};f.elements.kind.value='question';f.elements.categoryId.value='${custom.id}';f.elements.author.value='Fixture partner';f.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit()`);
    await waitFor(`document.querySelector('#oi-detail-title')?.textContent==='Sponsor question ${width}' && !document.querySelector('[data-oi-compose]')`, 'Manual item did not persist');
    const created = documentFor(tenant).items.find(row => row.title === `Sponsor question ${width}`); assert.ok(created?.idempotencyKey); assert.equal(created.categoryId, custom.id);
    assert.equal(await evaluate('document.activeElement?.id'), 'oi-detail-title', 'A saved item must reveal its detail for keyboard and narrow-screen users');
    await evaluate(`const f=document.querySelector('[data-oi-triage]');f.elements.status.value='waiting';f.elements.priority.value='high';f.elements.notes.value='Await the named partner';f.elements.assignee.value='Production';f.requestSubmit()`);
    await waitFor(`document.querySelector('.oi-detail .oi-status')?.textContent==='Waiting' && !document.querySelector('[data-oi-triage] button').disabled`, 'Triage did not save');
    assert.equal(created.version, 2); assert.equal(created.priority, 'high'); assert.equal(created.notes, 'Await the named partner');
    await layout(`manager-detail-${width}`);
    await evaluate(`document.querySelector('[data-oi-item="unsafe-social"]').click()`); assert.equal(await evaluate(`document.querySelector('.oi-detail a')?.href || ''`), ''); assert.equal(await evaluate('window.qaInjected===true'), false); assert.equal(await evaluate(`document.activeElement?.id`), 'oi-detail-title');
    await evaluate(`document.querySelector('[data-oi-item="website-one"]').click()`); assert.equal(await evaluate(`document.querySelector('.oi-detail a')?.href`), 'https://chicagoshots.com/');
    await evaluate(`document.querySelector('[data-oi-item="youtube-one"]').click()`); assert.equal(await evaluate(`document.querySelector('.oi-detail a')?.href`), 'https://www.youtube.com/watch?v=fixture0001&lc=comment-one');
    await evaluate(`document.querySelector('.oi-email-drafts summary').click()`); await waitFor(`document.querySelector('[data-qa-drafts]')`, 'Existing email queue was lost');
    await evaluate(`const f=document.querySelector('[data-oi-filters]');f.elements.source.value='manual';f.elements.query.value='Sponsor';f.requestSubmit()`); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-item]').length`), 1);
    await navigate(width, 'member'); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-add],[data-oi-new-category],[data-oi-sync]').length`), 0); await evaluate(`document.querySelector('[data-oi-item="website-one"]').click()`); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-triage]').length`), 0); await layout(`member-${width}`);
    await navigate(width, 'error'); assert.ok(await evaluate(`document.querySelector('[role="alert"]').textContent.includes('could not be updated')`)); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-item]').length`), 0); await layout(`error-${width}`);
  }
  const conflict = await navigate(390, 'conflict'); await evaluate(`document.querySelector('[data-oi-item="website-one"]').click();const f=document.querySelector('[data-oi-triage]');f.elements.status.value='resolved';f.requestSubmit()`);
  await waitFor(`document.querySelector('[role="alert"]')?.textContent.includes('changed elsewhere')`, 'Version conflict did not surface'); assert.equal(await evaluate(`document.querySelector('.oi-detail .oi-status').textContent`), 'New'); assert.equal(documentFor(conflict).items[0].status, 'new');
  const delayedTenant = await navigate(390, 'delayed'); await waitFor(`document.body.textContent.includes('Loading this workspace')`, 'Delay fixture did not start');
  await evaluate(`qa.switchTenant('fixture-brand-b')`); await waitFor(`document.body.textContent.includes('No saved activity loaded')`, 'Second workspace did not load'); pending.get(delayedTenant)?.(); await sleep(150); assert.equal(await evaluate(`document.querySelectorAll('[data-oi-item]').length`), 0); assert.ok(await evaluate(`!document.body.textContent.includes('A website inquiry')`));
  for (const width of [320, 390, 1440]) {
    await navigate(width, 'requests', 'client-chicagoshots'); await waitFor(`document.body.textContent.includes('1 saved request')`, 'Canonical request count did not load');
    assert.ok(await evaluate(`document.querySelector('.oi-source-cards').textContent.includes('Gmail setup required')`), 'Zero-mailbox platform blocker is visible before opening settings');
    await evaluate(`document.querySelector('[data-oi-requests]').click()`); await waitFor(`document.querySelectorAll('[data-oi-item]').length===1`, 'Request-only view did not isolate source');
    await evaluate(`document.querySelector('[data-oi-item]').click()`); assert.ok(await evaluate(`document.querySelector('.oi-detail').textContent.includes('PRIVATE_SAVED_BRIEF')&&!document.querySelector('.oi-detail img')&&!window.qaInjected`), 'Actual canonical brief summary is escaped');
    assert.equal(await evaluate(`!!document.querySelector('[data-oi-triage]')`), false, 'Canonical project requests cannot use generic triage');
    await evaluate(`document.querySelector('[data-oi-open-request]').click()`); assert.equal(await evaluate(`qa.lastRequest?.submissionId`), 'S'.repeat(43), 'Exact saved request is handed off for protected original review');
    await evaluate(`document.querySelector('[data-oi-connections]').click()`); assert.equal(await evaluate(`qa.lastConnection`), 'gmail', 'Email action targets the existing Gmail setup');
    await layout('incoming-requests-' + width);
  }
  assert.ok(!requests.some(request => request.tenant === 'client-chicagoshots' && request.method !== 'GET'), 'Incoming request/source inspection performs no saves, syncs, submissions or sending');
  await evaluate(`qa.switchTenant('fixture-after-requests')`); await waitFor(`!document.body.textContent.includes('PRIVATE_SAVED_BRIEF')&&!document.querySelector('[data-oi-open-request]')`, 'Request identities survived workspace transition');
  assert.ok(requests.filter(request => request.path.startsWith('/api/')).every(request => request.tenant && (request.tenant.startsWith('fixture-') || request.tenant === 'client-chicagoshots')), 'Every API request needs its explicit synthetic fixture business boundary');
  assert.equal(external.length, 0, `Unexpected external browser requests: ${external.join(', ')}`); assert.deepEqual(cdp.errors, []);
  const summary = { ok: true, suite: 'operations-inbox-browser', viewports: [320, 390, 1440], layouts: results.length, createAndRenameCategory: true, manualItems: true, triage: true, optimisticConflictRollback: true, memberReadOnly: true, sourceCoverage: true, staleSwitch: true, requests: requests.length, artifactDirectory: runDir };
  writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
} finally { closing = true; for (const release of pending.values()) release(); cdp?.close(); browser?.kill(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
