import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repository browser-fixture convention: owned headless Chrome, fresh profile,
// real product modules and loopback synthetic API. No installed Playwright,
// account, provider, real auth storage, or user's browser/profile is used.
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp', 'intake-workflows', new Date().toISOString().replace(/[:.]/gu, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Owned Chrome fixture requires a local browser executable.');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), base = '/api/workforce/workflows/intake-review', formId = 'F'.repeat(43), activationId = 'A'.repeat(43), digest = 'd'.repeat(64), workflowId = 'hosted_intake_followup', observed = '2026-12-02T10:00:00.000Z';
const documents = new Map(), requests = [], blocked = [], held = [], layouts = [], serverFailures = [];
let checks = 0, origin, browser, cdp;
const check = (value, label) => { assert.ok(value, label); checks++; };
const counts = (doc) => ({ received: doc.runs.length || null, tasksCreated: doc.runs.length, pendingReviews: doc.runs.filter(row => row.state === 'pending_review').length, outcomes: doc.runs.filter(row => row.state === 'approved').length });
function run() { return { activationId, workflowId, taskId: randomUUID(), taskActionId: randomUUID(), reviewActionId: randomUUID(), receiptId: randomUUID(), state: 'pending_review', createdAt: observed }; }
function doc(tenant) { if (!documents.has(tenant)) documents.set(tenant, { tenant, mode: 'ready', state: 'off', revision: 0, definitionVersion: 7, activationId: null, runs: [], tasks: [], holdNext: false }); return documents.get(tenant); }
function metadata(value) {
  if (value.mode === 'member') return { ok: true, tenant_id: value.tenant, schemaVersion: 1, canManage: false, forms: [], workflows: [], runs: [], counters: { received: null, tasksCreated: 0, pendingReviews: 0, outcomes: 0 }, externalSend: false };
  const row = { workflowId, name: 'Review new intake submissions', recipe: 'hosted_intake_followup_v1', definitionVersion: value.definitionVersion, definitionDigest: digest, supported: true, state: value.state, revision: value.revision, activationId: value.activationId, canEnable: ['off', 'paused'].includes(value.state), counters: counts(value), lastRunAt: value.runs.length ? observed : null, reason: value.state === 'attention' ? 'Saved workflow needs review before new work can run.' : '' };
  if (value.state === 'preparing') row.recovery = { type: 'finish_enabling', enable: value.originalEnable };
  return { ok: true, tenant_id: value.tenant, schemaVersion: 1, canManage: true, forms: [{ formId, enabled: true }], workflows: [row], runs: value.runs, counters: counts(value), externalSend: false };
}
function html(tenant) { return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/intake-workflows.css"><style>body{margin:0;background:#090f15}main{box-sizing:border-box;width:100%;max-width:1100px;padding:16px;margin:auto;min-width:0}</style></head><body><main id="mount" class="business-hub"></main><script type="module">import{renderIntakeWorkflows}from'/app/js/intake-workflows.js';window.qa={tenant:${JSON.stringify(tenant)},token:'fixture-workflow-token',session:'fixture-workflow-session',route:null};qa.mount=()=>renderIntakeWorkflows(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,onOpenIntake:()=>qa.route='business-channels'});qa.controller=qa.mount();</script></body></html>`; }
async function handle(req, res) {
  const url = new URL(req.url, origin), json = (status, value) => { if (res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa') { const tenant = url.searchParams.get('tenant'); doc(tenant); res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); return res.end(html(tenant)); }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(target).isFile()) throw Error(); res.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); return res.end(readFileSync(target)); } catch { return json(404, {}); }
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  let raw = ''; for await (const chunk of req) raw += chunk; const body = raw ? JSON.parse(raw) : null, tenant = req.headers['x-phantomforce-business'];
  requests.push({ path: url.pathname, method: req.method, tenant, body, session: req.headers['x-phantomforce-session'], authorization: req.headers.authorization });
  if (!tenant || req.headers.authorization !== 'Bearer fixture-workflow-token') return json(401, { ok: false });
  const value = doc(tenant);
  if (value.mode === '403') return json(403, { ok: false, error: 'PRIVATE_DIAGNOSTIC_NEVER_RENDER' });
  if (value.mode === '401-html') { res.writeHead(401, { 'content-type': 'text/html' }); return res.end('<!doctype html><p>PRIVATE_LOGIN_DIAGNOSTIC_NEVER_RENDER</p>'); }
  if (url.pathname === base && req.method === 'GET') {
    const payload = structuredClone(metadata(value)); if (value.holdNext) { value.holdNext = false; held.push(() => json(200, payload)); return; } return json(200, payload);
  }
  if (url.pathname === base + '/enable') {
    if (value.mode === 'preparing') assert.deepEqual(body, value.originalEnable, 'Finish enabling must send the original version, digest, nonce, form and revision.');
    else { assert.deepEqual(Object.keys(body).sort(), ['expectedDefinitionDigest', 'expectedDefinitionVersion', 'expectedRevision', 'formId', 'requestId', 'workflowId'].sort()); assert.equal(body.expectedDefinitionVersion, value.definitionVersion); assert.equal(body.expectedDefinitionDigest, digest); assert.equal(body.expectedRevision, value.revision); assert.equal(body.formId, formId); assert.equal(body.workflowId, workflowId); assert.match(body.requestId, /^[A-Za-z0-9_-]{43}$/u); }
    value.lastEnable = body; value.state = value.mode === 'enable-attention' ? 'attention' : 'enabled'; value.activationId = activationId; value.revision++; return json(200, metadata(value));
  }
  if (url.pathname === base + '/pause') { assert.equal(body.activationId, activationId); assert.equal(body.expectedRevision, value.revision); assert.match(body.requestId, /^[A-Za-z0-9_-]{43}$/u); value.state = 'paused'; value.revision++; return json(200, metadata(value)); }
  if (url.pathname === base + '/run') { assert.deepEqual(body, { activationId, expectedRevision: value.revision }); return json(200, metadata(value)); }
  const match = url.pathname.match(/^\/api\/workforce\/actions\/([a-f0-9-]{36})\/(source|decision)$/u);
  if (match) {
    const row = value.runs.find(row => row.reviewActionId === match[1]); if (!row) return json(404, { ok: false });
    if (match[2] === 'source') return json(200, { ok: true, tenant_id: tenant, actionId: row.reviewActionId, externalSend: false, source: { formId, submission: { id: '12345678-1234-4123-8123-123456789012', kind: 'question', name: 'PRIVATE_FIXTURE_NAME <img src=x onerror="window.injected=true">', email: 'private-fixture@example.test', message: 'PRIVATE_FIXTURE_MESSAGE\n<img src=x onerror="window.injected=true">', createdAt: observed, verification: 'visitor_submitted', publicationStatus: 'private', quoteConsent: false } } });
    assert.deepEqual(Object.keys(body), ['decision']); assert.ok(['approve', 'reject'].includes(body.decision)); row.state = body.decision === 'approve' ? 'approved' : 'rejected'; if (row.state === 'approved') row.outcomeReceiptId = randomUUID();
    return json(200, { ok: true, tenant_id: tenant, action: { id: row.reviewActionId, type: 'intake.review', status: row.state === 'approved' ? 'verified_complete' : 'rejected', approval: { status: row.state } }, task: { id: row.taskId, status: 'open' }, externalSend: false });
  }
  return json(404, { ok: false });
}
const server = createServer((req, res) => { void handle(req, res).catch(error => { serverFailures.push(error.stack || error.message); if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); if (!res.destroyed) res.end(JSON.stringify({ ok: false })); }); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) { const socket = new WebSocket(url), calls = new Map(), handlers = new Map(), errors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) handlers.get(message.method)?.(message.params); const call = calls.get(message.id); if (!call) return; calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); });
  return { errors, on: (name, handler) => handlers.set(name, handler), close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => reject(Error('Owned browser timeout: ' + method)), 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{${expression}}`, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let index = 0; index < 120; index++) { if (await evaluate(expression).catch(() => false)) return; await pause(40); } throw Error('Fixture did not settle: ' + expression); }
async function visit(tenant, width = 390) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa?tenant=' + tenant }); const settled = tenant === 'occasionally-odd' ? `qa.controller.active()===false&&document.querySelector('#mount').children.length===0` : `document.querySelector('[data-intake-workflows]')?.getAttribute('aria-busy')==='false'`; await until(`new URL(location.href).searchParams.get('tenant')===${JSON.stringify(tenant)}&&window.qa?.tenant===${JSON.stringify(tenant)}&&!!window.qa?.controller&&(${settled})`); }
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function capture(name) { const width = await evaluate('innerWidth'), fit = await evaluate('document.documentElement.scrollWidth<=innerWidth+1'); check(fit, name + ' has no horizontal page overflow'); const controlsFit = await evaluate(`[...document.querySelectorAll('#mount button')].every(el=>{const r=el.getBoundingClientRect();return !r.width||r.left>=0&&r.right<=innerWidth+1})`); check(controlsFit, name + ' controls fit'); layouts.push({ name, width, fit, controlsFit }); const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(result.data, 'base64')); }
const sourceRequests = tenant => requests.filter(row => row.tenant === tenant && row.path.endsWith('/source'));
function setRuns(tenant) { const value = doc(tenant); value.state = 'enabled'; value.activationId = activationId; value.revision = 2; value.runs = [run(), run()]; value.tasks = value.runs.map(row => ({ id: row.taskId, status: 'open' })); return value; }
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let index = 0; index < 100 && !existsSync(portFile); index++) await pause(100); check(existsSync(portFile), 'Owned headless fresh-profile browser launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  for (const width of [320, 390, 1440]) {
    const tenant = 'fixture-workflow-' + width; await visit(tenant, width); check(await evaluate(`document.querySelector('.iw-status').textContent==='Off'&&document.querySelector('.iw-counts strong').textContent==='—'`), 'Current metadata shows off and unknown received count');
    check(!requests.some(row => row.tenant === tenant && row.method !== 'GET'), 'Opening current metadata never enables or processes work');
    check(sourceRequests(tenant).length === 0, 'Metadata loading never requests private source'); await capture('off-' + width);
    await click('[data-workflow-enable]'); await until(`!!document.querySelector('.iw-status.is-enabled')`); check(doc(tenant).lastEnable.expectedDefinitionVersion === 7 && doc(tenant).lastEnable.expectedRevision === 0, 'Explicit enable carries original metadata revision/version'); check(await evaluate(`document.querySelector('[role=status]').textContent==='Workflow enabled for new submissions.'`), 'Enabled notice requires enabled server state'); await capture('enabled-' + width);
    if (width === 390) { const before = requests.filter(row => row.tenant === tenant && row.method === 'POST').length; await click('[data-workflow-pause]'); check(doc(tenant).state === 'enabled' && requests.filter(row => row.tenant === tenant && row.method === 'POST').length === before, 'Pause requires explicit confirmation'); await click('[data-workflow-confirm-pause]'); await until(`!!document.querySelector('.is-paused')`); check(doc(tenant).state === 'paused', 'Confirmed pause reflects the server receipt'); }
  }
  const reviewTenant = 'fixture-workflow-review', reviewDoc = setRuns(reviewTenant); await visit(reviewTenant, 390); check(sourceRequests(reviewTenant).length === 0 && !await evaluate(`document.querySelector('#mount').textContent.includes('PRIVATE_FIXTURE')`), 'Receipts contain no automatically fetched private details');
  await click(`[data-workflow-source="${reviewDoc.runs[0].reviewActionId}"]`); await until(`!!document.querySelector('[data-workflow-decide=approve]')`); check(sourceRequests(reviewTenant).length === 1, 'Only explicit Review original fetches the exact source'); check(await evaluate(`!window.injected&&!document.querySelector('.iw-preview img')&&document.querySelector('.iw-message').textContent.includes('<img')`), 'Private source renders literal untrusted text'); await capture('private-review-390');
  await click('[data-workflow-decide=approve]'); await until(`document.querySelector('[role=status]')?.textContent.includes('Internal review recorded.')`); check(reviewDoc.runs[0].state === 'approved' && reviewDoc.tasks.every(row => row.status === 'open'), 'Approving internal review preserves open follow-up tasks'); check(!await evaluate(`!!document.querySelector('.iw-preview')`), 'Decision clears private preview');
  await click(`[data-workflow-source="${reviewDoc.runs[0].reviewActionId}"]`); await until(`!!document.querySelector('.iw-message')`); check(!await evaluate(`!!document.querySelector('[data-workflow-decide]')`), 'Completed original remains read-only'); await capture('completed-original-390'); await click('[data-workflow-close-source]');
  await click(`[data-workflow-source="${reviewDoc.runs[1].reviewActionId}"]`); await until(`!!document.querySelector('[data-workflow-decide=reject]')`); await click('[data-workflow-decide=reject]'); await until(`document.querySelector('[role=status]')?.textContent.includes('left unapproved')`); check(reviewDoc.runs[1].state === 'rejected' && reviewDoc.tasks.every(row => row.status === 'open'), 'Rejecting also preserves open tasks and records its distinct outcome');
  await visit(reviewTenant, 1440); await capture('review-receipts-1440');
  const preparing = doc('fixture-workflow-preparing'); Object.assign(preparing, { mode: 'preparing', state: 'preparing', activationId, revision: 1, definitionVersion: 8, originalEnable: { workflowId, expectedDefinitionVersion: 7, expectedDefinitionDigest: digest, formId, expectedRevision: 0, requestId: 'N'.repeat(43) } }); await visit(preparing.tenant); await click('[data-workflow-enable]'); await until(`!!document.querySelector('.is-enabled')`); assert.deepEqual(preparing.lastEnable, preparing.originalEnable, 'Preparing continuation uses the original complete enable body'); checks++;
  const attention = doc('fixture-workflow-attention'); attention.mode = 'enable-attention'; await visit(attention.tenant); await click('[data-workflow-enable]'); await until(`!!document.querySelector('.is-attention')`); check(await evaluate(`!document.querySelector('[role=status]').textContent.includes('Workflow enabled')&&document.querySelector('[role=status]').textContent.includes('Check the current workflow status')`), '200 Attention is never presented as Enabled'); await capture('attention-390');
  const member = doc('fixture-workflow-member'); member.mode = 'member'; await visit(member.tenant); check(!await evaluate(`!!document.querySelector('[data-workflow-enable],[data-workflow-pause],[data-workflow-run],[data-workflow-source],[data-workflow-decide]')`), 'Members receive no manager/private-source controls'); await capture('member-390');
  const race = doc('fixture-workflow-race'); await visit(race.tenant); race.holdNext = true; await click('[data-workflow-refresh]'); for (let index = 0; index < 100 && !held.length; index++) await pause(20); check(held.length === 1, 'Held GET captured before mutation'); await click('[data-workflow-enable]'); await until(`!!document.querySelector('.is-enabled')`); held.shift()(); await until(`document.querySelector('[data-intake-workflows]')?.getAttribute('aria-busy')==='false'`); check(await evaluate(`!!document.querySelector('.is-enabled')&&!document.querySelector('.is-off')&&document.querySelector('[role=status]').textContent.includes('Workflow enabled')`), 'Older held GET cannot overwrite newer enable result');
  for (const mode of ['403', '401-html', 'tenant-change', 'session-change']) {
    const tenant = 'fixture-workflow-clear-' + mode, value = setRuns(tenant); await visit(tenant); await click('[data-workflow-source]'); await until(`!!document.querySelector('.iw-message')`);
    if (mode === 'tenant-change') await evaluate(`qa.tenant='fixture-other-workspace';window.dispatchEvent(new Event('pf:business-switch-start'))`);
    else if (mode === 'session-change') await evaluate(`qa.session='fixture-new-session';window.dispatchEvent(new Event('pf:session-change'))`);
    else { value.mode = mode; await click('[data-workflow-refresh]'); await until(`document.querySelector('#mount').textContent.includes('Workflow access changed')`); }
    check(!await evaluate(`document.querySelector('#mount').textContent.includes('PRIVATE_FIXTURE')||!!document.querySelector('[data-workflow-enable],[data-workflow-source],[data-workflow-decide]')`), mode + ' clears private text and controls');
    if (mode.endsWith('change')) check(await evaluate(`document.querySelector('#mount').textContent===''`), mode + ' clears the entire previous workspace DOM'); else check(!await evaluate(`document.body.textContent.includes('DIAGNOSTIC_NEVER_RENDER')`), mode + ' never renders server diagnostics');
  }
  const retiring = setRuns('fixture-workflow-retiring'); await visit(retiring.tenant); await click('[data-workflow-source]'); await until(`document.querySelector('#mount').textContent.includes('PRIVATE_FIXTURE_MESSAGE')`);
  await evaluate(`qa.tenant='occasionally-odd';qa.controller=qa.mount()`);
  check(await evaluate(`qa.controller.active()===false&&document.querySelector('#mount').children.length===0&&!document.querySelector('#mount').textContent.includes('PRIVATE_FIXTURE')`), 'Retired tenant remount clears the previous private DOM and returns an inactive controller');
  await evaluate(`(async()=>{await qa.controller.refresh();qa.controller.destroy();qa.controller.destroy();window.dispatchEvent(new Event('pf:session-change'))})()`); await pause(50);
  check(!requests.some(row => row.tenant === 'occasionally-odd'), 'Unsupported tenant remount, refresh and teardown emit no API requests');
  await visit('occasionally-odd'); await evaluate(`(async()=>{await qa.controller.refresh();qa.controller.destroy();qa.controller.destroy()})()`); await pause(50);
  check(await evaluate(`document.querySelector('#mount').textContent===''&&!document.querySelector('#mount button')`), 'Direct retired-tenant mounting leaves no controls, error panel or private content');
  check(!requests.some(row => row.tenant === 'occasionally-odd'), 'Direct retired-tenant mounting remains network-free');
  check(requests.every(row => row.authorization === 'Bearer fixture-workflow-token' && row.session === 'fixture-workflow-session'), 'All API requests use captured explicit tenant/session headers');
  check(requests.filter(row => row.method === 'POST').every(row => [base + '/enable', base + '/pause', base + '/run'].includes(row.path) || row.path.endsWith('/decision')), 'The actual panel calls only the bounded internal workflow endpoints');
  check(!cdp.errors.length && !blocked.length && !serverFailures.length, 'No external requests, server assertion failures or uncaught browser errors');
  writeFileSync(path.join(artifacts, 'summary.json'), JSON.stringify({ ok: true, checks, layouts, requests: requests.map(({ path, method, tenant, body }) => ({ path, method, tenant, body })), blocked, errors: cdp.errors, serverFailures }, null, 2));
  console.log(JSON.stringify({ ok: true, suite: 'intake-workflows-browser', checks, artifacts, loopbackOnly: true, freshProfile: true }));
} catch (error) { if (cdp) { try { await capture('failure'); } catch {} } throw error; }
finally { while (held.length) held.shift()(); cdp?.close(); browser?.kill(); server.closeAllConnections?.(); server.close(); }
