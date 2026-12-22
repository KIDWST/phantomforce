/* Actual Hub, daily model, workflow panel and clients; fresh hidden Chrome,
 * loopback synthetic metadata only. Navigation must never fetch an original. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentAppBuild } from './test-app-build.mjs';
import { createChannelMetadataFixtures, CHANNEL_METADATA_DEFAULTS } from './fixtures/channel-readiness-metadata.mjs';
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp/workspace-daily-loop', new Date().toISOString().replace(/[:.]/gu, '-'));
mkdirSync(artifacts, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync); assert.ok(chromePath);
const now = Date.now(), older = new Date(now - 7200_000).toISOString(), newer = new Date(now - 3600_000).toISOString(), formId = 'F'.repeat(43), activationId = 'A'.repeat(43),
  ids = { review: '00000000-0000-4000-8000-000000000001', task: '00000000-0000-4000-8000-000000000002', otherReview: '00000000-0000-4000-8000-000000000003', otherTask: '00000000-0000-4000-8000-000000000004' }, sessionId = CHANNEL_METADATA_DEFAULTS.sessionId;
const requests = [], blocked = [], holds = []; let mode = 'review', holdWorkflow = false, checks = 0, origin, browser, cdp;
const check = (condition, label) => { assert.ok(condition, label); checks++; }, pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function metadata(tenant) {
  const member = mode === 'member', pending = mode === 'review', done = mode === 'done', counters = { received: 2, tasksCreated: 2, pendingReviews: pending ? 2 : 0, outcomes: pending ? 0 : 2, openTasks: done ? 0 : pending ? 2 : 1, handledTasks: done ? 2 : pending ? 0 : 1 };
  const run = (second = false) => { const handled = done || !pending && second, decisionReceipt = second ? '00000000-0000-4000-8000-00000000000e' : '00000000-0000-4000-8000-00000000000d'; return { activationId, workflowId: 'hosted_intake_followup', taskId: second ? ids.otherTask : ids.task, taskActionId: second ? '00000000-0000-4000-8000-000000000006' : '00000000-0000-4000-8000-000000000005', reviewActionId: second ? ids.otherReview : ids.review, receiptId: second ? '00000000-0000-4000-8000-000000000008' : '00000000-0000-4000-8000-000000000007',
    state: pending ? 'pending_review' : 'approved', createdAt: second ? newer : older, taskStatus: handled ? 'done' : 'open', taskRevision: handled ? 2 : 1,
    reviewedAt: pending ? null : newer, outcomeAt: pending ? null : newer, taskHandledAt: handled ? newer : null, taskHandledReceiptId: handled ? decisionReceipt : null, taskReopenedAt: null, taskReopenedReceiptId: null,
    lastTaskDecisionAt: handled ? newer : null, lastTaskDecisionReceiptId: handled ? decisionReceipt : null,
    taskDecisions: handled ? [{ actionId: second ? '00000000-0000-4000-8000-00000000000c' : '00000000-0000-4000-8000-00000000000b', requestId: (second ? 'Y' : 'X').repeat(43), decision: 'handle', taskRevision: 2, status: 'done', recordedAt: newer, receiptId: decisionReceipt, externalSend: false }] : [],
    outcomeReceiptId: pending ? null : second ? '00000000-0000-4000-8000-00000000000a' : '00000000-0000-4000-8000-000000000009' }; };
  return { ok: true, tenant_id: tenant, schemaVersion: 2, taskLifecycleVersion: 1, canManage: !member, externalSend: false, counters,
    forms: member ? [] : [{ formId, enabled: true }], workflows: member ? [] : [{ workflowId: 'hosted_intake_followup', name: 'Review new intake submissions', recipe: 'hosted_intake_followup_v1', definitionVersion: 1, definitionDigest: 'a'.repeat(64), supported: true, state: 'enabled', revision: 2, activationId, canEnable: false, counters, lastRunAt: newer }], runs: member ? [] : [run(), run(true)] };
}
const families = new Map([['/api/business-workspaces/mailboxes', 'gmail'], ['/api/business-workspaces/youtube', 'youtube'], ['/api/business-workspaces/facebook-pages', 'facebook'], ['/api/business-workspaces/instagram', 'instagram'], ['/phantom-ai/ops/social-analytics/status', 'generic']]);
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin), json = (status, value) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/workspace-pulse.css"><link rel="stylesheet" href="/app/intake-workflows.css"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style></head><body><main id="mount"></main><script type="module">import{renderBusinessHub}from'/app/js/business-hub.js';window.qa={tenant:${JSON.stringify(url.searchParams.get('tenant') || 'hot-flash-docs')},session:${JSON.stringify(sessionId)},token:'',routes:[],signals:[],mount(){qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:'overview',navigate:route=>qa.routes.push(route),onOpenConnection:id=>qa.routes.push('provider:'+id)})}};const core=await import('/app/js/store.js?v=${currentAppBuild}');const identity=core.databaseSessionFromLogin({session:{id:qa.session,label:'Synthetic workspace owner',orgId:qa.tenant,orgRole:'owner'},token:''});core.ctx.session=identity;core.session.set(identity);qa.core=core;qa.switchTenant=id=>{qa.tenant=id;core.ctx.session.orgId=id;core.session.set(core.ctx.session)};const original=fetch;window.fetch=(url,options)=>{qa.signals.push({path:String(url),signal:options.signal});return original(url,options)};qa.mount();</script></body></html>`); return; }
  if (url.pathname === '/app/js/store.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(path.join(root, 'app/js/store.js'), 'utf8')); return; }
  if (url.pathname.startsWith('/app/')) { const file = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!file.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(file).isFile()) throw Error(); res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' }); res.end(readFileSync(file)); } catch { json(404, {}); } return; }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const tenant = req.headers['x-phantomforce-business']; requests.push({ path: url.pathname, method: req.method, tenant });
  if (req.method !== 'GET' || typeof tenant !== 'string' || req.headers['x-phantomforce-session'] !== sessionId) return json(403, { ok: false });
  if (url.pathname === '/api/workforce/workflows/intake-review') { if (mode === 'unavailable') return json(503, { ok: false }); const payload = metadata(tenant);
    if (holdWorkflow) { holdWorkflow = false; res.writeHead(200, { 'content-type': 'application/json' }); res.flushHeaders(); holds.push(() => { if (!res.destroyed) res.end(JSON.stringify(payload)); }); return; } return json(200, payload); }
  if (families.has(url.pathname)) return json(200, createChannelMetadataFixtures('manager_empty', { tenantId: tenant, now })[families.get(url.pathname)]);
  if (url.pathname === '/api/business-workspaces/records') return json(200, { ok: true, tenant_id: tenant, canManage: mode !== 'member', records: [] });
  if (url.pathname === '/api/business-workspaces/custom-records/summary') return json(200, { ok: true, tenant_id: tenant, types: [], recent: [], updatedAt: newer });
  if (url.pathname === '/api/business-workspaces/websites') return json(200, { ok: true, tenant_id: tenant, canManage: true, revision: 0, installations: [], limits: { installations: 20, lifetimeInstallations: 100, days: 30, dedupReceipts: 20000 }, capacity: { nonremoved: 0, lifetime: 0, remainingCreations: 100 } });
  return json(404, { ok: false });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function interceptionHandler(send, permittedOrigin, blocklist) {
  const pending = new Set(), errors = []; let ignoredKnownCancelled = 0;
  function dispatch(value) {
    const allowed = value.request.url.startsWith(permittedOrigin + '/') || value.request.url === 'about:blank' || value.request.url.startsWith('data:');
    if (!allowed) blocklist.push(value.request.url);
    const method = allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', params = allowed ? { requestId: value.requestId } : { requestId: value.requestId, errorReason: 'BlockedByClient' };
    // Navigation/abort can retire an intercepted ID before Chrome receives
    // this reply. Only that exact protocol error is harmless; never retry it.
    const task = Promise.resolve().then(() => send(method, params)).catch(error => {
      if (error?.method === method && error?.code === -32602 && error?.message === 'Invalid InterceptionId.') ignoredKnownCancelled++;
      else errors.push(error);
    }).finally(() => pending.delete(task));
    pending.add(task); return task;
  }
  function assertHealthy() { if (errors.length) throw errors[0]; }
  return { dispatch, assertHealthy, get ignoredKnownCancelled() { return ignoredKnownCancelled; }, async settle() { while (pending.size) await Promise.all([...pending]); assertHealthy(); } };
}
function connect(url) { const socket = new WebSocket(url), calls = new Map(), errors = []; let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  const interceptions = interceptionHandler(send, origin, blocked);
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method === 'Fetch.requestPaused') void interceptions.dispatch(message.params); const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Object.assign(Error(message.error.message), { code: message.error.code, method: call.method })) : call.resolve(message.result); } });
  async function send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Object.assign(Error('Owned browser timeout'), { method })); }, 20_000); calls.set(id, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id, method, params })); }); }
  return { send, errors, interceptions, close: () => socket.close() };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let i = 0; i < 120; i++) { cdp.interceptions.assertHealthy(); if (await evaluate(`Boolean(${expression})`).catch(() => false)) return; await pause(40); } cdp.interceptions.assertHealthy(); throw Error('Fixture did not settle: ' + expression); }
async function visit(width, tenant = 'hot-flash-docs') { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 }); await cdp.send('Page.navigate', { url: origin + '/qa?tenant=' + tenant }); await until(`document.querySelector('[data-workspace-pulse]')?.getAttribute('aria-busy')==='false'&&(${tenant === 'occasionally-odd'}?!document.querySelector('[data-intake-workflows]'):document.querySelector('[data-intake-workflows]')?.getAttribute('aria-busy')==='false')&&document.querySelector('[data-business-hub]')?.getAttribute('aria-busy')==='false'`); }
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile); browser = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(80); check(existsSync(portFile), 'Fresh owned hidden browser launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  // Actual Chrome controls use invalid IDs only: no request is retried or
  // transmitted. Keep their known-error count separate from real navigation.
  const controlBlocked = [], controlCalls = [], control = interceptionHandler((method, params) => { controlCalls.push(method); return cdp.send(method, params); }, origin, controlBlocked);
  await control.dispatch({ requestId: 'fixture-expired-continue', request: { url: origin + '/never-requested-control' } });
  await control.dispatch({ requestId: 'fixture-expired-fail', request: { url: 'https://external.invalid/never-requested-control' } }); await control.settle();
  check(control.ignoredKnownCancelled === 2 && JSON.stringify(controlCalls) === JSON.stringify(['Fetch.continueRequest', 'Fetch.failRequest']), 'Actual Chrome expired-ID replies are narrowly ignored once per command with no retry');
  check(controlBlocked.length === 1 && controlBlocked[0] === 'https://external.invalid/never-requested-control', 'The same handler still blocks external origins even when the intercepted ID is already gone');
  for (const problem of [
    { code: -32000, message: 'Invalid InterceptionId.', method: 'Fetch.continueRequest' },
    { code: -32602, message: 'Different protocol error', method: 'Fetch.continueRequest' },
    { code: -32602, message: 'Invalid InterceptionId.', method: 'Runtime.evaluate' },
    { message: 'Owned browser timeout', method: 'Fetch.continueRequest' },
  ]) { const expected = Object.assign(Error(problem.message), problem), failing = interceptionHandler(async () => { throw expected; }, origin, []);
    await failing.dispatch({ requestId: 'fixture-failing-control', request: { url: origin + '/never-requested-control' } }); await assert.rejects(failing.settle(), error => error === expected); check(failing.ignoredKnownCancelled === 0, 'Unexpected protocol/method/timeout errors surface unchanged and cannot enter the cancellation count'); }
  for (const [width, tenant] of [[320, 'hot-flash-docs'], [390, 'gridiron-queens'], [1440, 'client-chicagoshots']]) {
    mode = 'review'; await visit(width, tenant); check(await evaluate(`document.querySelector('[data-pulse-action]').textContent.includes('Review submission')`), 'Actual pending review precedes provider setup for ' + tenant);
    await evaluate(`document.querySelector('[data-new-business-work]').click();qa.draft=document.querySelector('[data-business-editor]');qa.title=qa.draft.elements.title;qa.title.value='UNSAVED INTERNAL WORK';document.querySelector('[data-pulse-action]').click()`);
    check(await evaluate(`document.activeElement?.tagName!=='SECTION'&&document.activeElement?.outerHTML.includes(${JSON.stringify(ids.review)})&&!document.activeElement?.outerHTML.includes(${JSON.stringify(ids.otherReview)})`), 'One click focuses the exact oldest review row/control');
    check(await evaluate(`document.querySelector('[data-business-editor]')===qa.draft&&qa.title.value==='UNSAVED INTERNAL WORK'&&qa.routes.length===0`), 'Same-page review focus preserves the exact work draft without navigation');
    check(!requests.some(row => row.path.endsWith('/source') || row.method !== 'GET'), 'Review focus never fetches a private original or mutates a record');
    check(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`), 'Daily work layout stays within ' + width + 'px');
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(path.join(artifacts, tenant + '-' + width + '.png'), Buffer.from(screenshot.data, 'base64'));
  }
  mode = 'followup'; await visit(390); check(await evaluate(`document.querySelector('[data-pulse-action]').textContent.includes('Open follow-up task')`), 'Reviewed but open canonical work becomes next');
  await evaluate(`document.querySelector('[data-pulse-action]').click()`); check(await evaluate(`document.activeElement?.dataset.workflowSource===${JSON.stringify(ids.review)}`), 'Task navigation focuses its exact currently mapped run without completing it');
  holdWorkflow = true; await evaluate(`document.querySelector('[data-pulse-refresh]').click()`); for (let i = 0; i < 100 && !holds.length; i++) await pause(20); check(holds.length === 1, 'An older follow-up metadata body can be held while a newer task state arrives');
  const providerReads = () => requests.filter(row => families.has(row.path) || row.path === '/api/business-workspaces/websites').length, beforeCallback = providerReads();
  mode = 'done'; await evaluate(`document.querySelector('[data-workflow-refresh]').click()`); await until(`!document.querySelector('[data-pulse-action]').textContent.includes('follow-up')&&document.querySelector('[data-workspace-pulse]').getAttribute('aria-busy')==='false'`);
  check(providerReads() === beforeCallback, 'A meaningful panel status change refreshes only workflow metadata, not provider or website sources');
  holds.shift()(); await pause(100); check(await evaluate(`!document.querySelector('[data-pulse-action]').textContent.includes('follow-up')`), 'The older held open-task response cannot overwrite the current handled state');
  mode = 'followup'; await evaluate(`document.querySelector('[data-workflow-refresh]').click()`); await until(`document.querySelector('[data-pulse-action]').textContent.includes('Open follow-up task')`);
  check(providerReads() === beforeCallback, 'A reopened status returns immediately to the next move without unrelated source reads');
  mode = 'member'; await visit(390); check(await evaluate(`document.querySelector('[data-pulse-action]').textContent.includes('View internal work')`), 'A member sees explicit safe activity without private locators'); await evaluate(`document.querySelector('[data-pulse-action]').click()`);
  check(await evaluate(`!document.querySelector('[data-workflow-source]')&&!document.querySelector('[data-workflow-handle]')`), 'Generic member navigation exposes no source/handling controls');
  mode = 'unavailable'; await visit(390); check(await evaluate(`document.querySelector('[data-pulse-source=workflow]').textContent.includes('Internal work unavailable')&&!document.querySelector('[data-pulse-action]').textContent.includes('follow-up')`), 'Unavailable workflow state remains unknown and does not fabricate open work');
  mode = 'review'; await visit(390, 'occasionally-odd');
  const retiredRequests = () => requests.filter(row => row.tenant === 'occasionally-odd');
  check(!retiredRequests().some(row => row.path.startsWith('/api/workforce/')), 'Actual reusable Hub/Pulse makes zero workflow HTTP requests for the retired tenant even when the fixture would return pending work');
  check(await evaluate(`!document.querySelector('[data-pulse-source=workflow]')&&!document.querySelector('[data-intake-workflows]')&&!/review submission|follow-up task|internal work/i.test(document.querySelector('[data-pulse-action]').textContent)`), 'Retired tenant has no workflow source card, panel, controls or next action');
  check(retiredRequests().some(row => families.has(row.path)) && retiredRequests().some(row => row.path === '/api/business-workspaces/websites'), 'Retired workflow exclusion preserves other provider and website metadata reads');
  const retiredWebsiteReads = retiredRequests().filter(row => row.path === '/api/business-workspaces/websites').length;
  await evaluate(`document.querySelector('[data-pulse-refresh]').click()`); await until(`document.querySelector('[data-workspace-pulse]')?.getAttribute('aria-busy')==='false'`);
  check(!retiredRequests().some(row => row.path.startsWith('/api/workforce/')) && retiredRequests().filter(row => row.path === '/api/business-workspaces/websites').length > retiredWebsiteReads, 'Full refresh still excludes workflow HTTP while refreshing the independent website source');
  await evaluate(`document.querySelector('[data-pulse-source=channels]').click();document.querySelector('[data-pulse-source=website]').click()`);
  check(await evaluate(`document.querySelectorAll('[data-pulse-source]').length===2&&JSON.stringify(qa.routes)===JSON.stringify(['business-channels','business-channels'])`), 'The two existing source controls keep their normal navigation behavior');
  mode = 'review'; await visit(390); holdWorkflow = true; await evaluate(`document.querySelector('[data-pulse-refresh]').click()`); for (let i = 0; i < 100 && !holds.length; i++) await pause(20); check(holds.length === 1, 'A real private metadata body reaches the controlled delayed boundary');
  await evaluate(`qa.held=qa.signals.filter(row=>row.path.includes('/workflows/intake-review')).at(-1).signal;window.dispatchEvent(new Event('pf:business-switch-start'));qa.switchTenant('gridiron-queens');qa.mount()`); holds.shift()(); await until(`document.querySelector('[data-workspace-pulse]')?.getAttribute('aria-busy')==='false'`);
  check(await evaluate(`qa.held.aborted&&document.querySelector('[data-business-hub]').dataset.businessHub==='gridiron-queens'`), 'A scope switch aborts old workflow reads and fences their delayed bodies');
  await cdp.interceptions.settle();
  check(!requests.some(row => row.path.endsWith('/source') || row.method !== 'GET') && !blocked.length && !cdp.errors.length, 'All journeys use metadata GETs only, with no external requests or browser exceptions');
  const result = { ok: true, checks, actualHub: true, actualPulse: true, actualWorkflowPanel: true, navigationOnly: true, ignoredKnownCancelledInterceptions: cdp.interceptions.ignoredKnownCancelled, forcedKnownCancelledControls: control.ignoredKnownCancelled, artifacts }; writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} finally { cdp?.close(); browser?.kill(); for (const release of holds) release(); await new Promise(resolve => server.close(resolve)); }
