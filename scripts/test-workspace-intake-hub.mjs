import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentAppBuild } from './test-app-build.mjs';
// Actual Business Hub + intake controller integration. Synthetic API, loopback,
// fresh owned Chrome profile; no accounts, provider traffic or real submissions.
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp/workspace-intake-hub', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome required for the owned Hub integration fixture');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), formId = 'F'.repeat(43), requests = [], blocked = [], pendingRecords = [], pendingSaves = [];
let checks = 0, browser, cdp, origin;
const check = (value, label) => { assert.ok(value, label); checks++; };
const forms = new Map(['hot-flash-docs', 'gridiron-queens'].map(tenant => [tenant, { version: 1, enabled: false, title: 'Contact ' + tenant, intro: 'Fixture private intake' }]));
const studioTenant = 'fixture-studio-trial';
forms.set(studioTenant, null);
let reviewState = 'off';
const config = tenant => ({ ok: true, tenant_id: tenant, canManage: true, form: forms.get(tenant) ? { ...forms.get(tenant), formId, shareUrl: `https://app.phantomforce.online/app/intake.html?workspace=${tenant}&form=${formId}`, submissionCount: 0, capacity: 1000, privacy: { text: 'Private to this workspace.' } } : null });
const workflowMetadata = tenant => {
  const form = forms.get(tenant);
  const state = tenant === studioTenant ? reviewState : 'off', activated = state !== 'off';
  return { ok: true, tenant_id: tenant, schemaVersion: 1, canManage: true, forms: form ? [{ formId, enabled: form.enabled }] : [],
    workflows: [{ workflowId: 'hosted_intake_followup', name: 'Review new intake submissions', recipe: 'hosted_intake_followup_v1', definitionVersion: activated ? 1 : 0, definitionDigest: 'a'.repeat(64), supported: true, state, revision: state === 'paused' ? 2 : activated ? 1 : 0, activationId: activated ? 'A'.repeat(43) : null, canEnable: Boolean(form?.enabled && state !== 'enabled'), counters: { received: 0, tasksCreated: 0, pendingReviews: 0, outcomes: 0 }, lastRunAt: null }],
    runs: [], counters: { received: 0, tasksCreated: 0, pendingReviews: 0, outcomes: 0 }, externalSend: false };
};
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#090f15}main{padding:14px;max-width:900px;margin:auto;box-sizing:border-box}.business-form-footer{flex-wrap:wrap}</style></head><body><main id="mount"></main><script type="module">
import{renderBusinessHub}from'/app/js/business-hub.js';
const core=await import('/app/js/store.js?v=${currentAppBuild}');
window.qa={tenant:'hot-flash-docs',token:'fixture-only-login',intakeSignals:[],routes:[],focusCurrent:true,core,switchTenant(id){this.tenant=id;this.core.ctx.session.orgId=id;this.core.session.set(this.core.ctx.session)},mount(section,extra={}){this.controller=renderBusinessHub(document.querySelector('#mount'),{section,onOpenIntake:()=>{this.routes.push('intake');this.mount('channels',{initialChannelFocus:'intake',isConnectionFocusCurrent:()=>this.focusCurrent})},...extra})}};
const identity=core.databaseSessionFromLogin({session:{id:'fixture-session',label:'Synthetic workspace owner',orgId:qa.tenant,orgRole:'owner',memberships:['hot-flash-docs','gridiron-queens',${JSON.stringify(studioTenant)}].map(orgId=>({orgId,role:'owner'}))},token:qa.token});core.ctx.session=identity;core.session.set(identity);
const original=window.fetch;window.fetch=(url,options)=>{if(String(url).includes('/intake'))qa.intakeSignals.push(options.signal);return original(url,options)};
qa.mount('overview');
</script></body></html>`;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin), json = (status, value) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return; }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(target).isFile()) throw Error(); res.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); res.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const chunks = []; for await (const chunk of req) chunks.push(chunk); const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, tenant = req.headers['x-phantomforce-business'];
  requests.push({ path: url.pathname, method: req.method, tenant, body });
  if (req.headers.authorization !== 'Bearer fixture-only-login' || !forms.has(tenant)) return json(403, {});
  if (url.pathname === '/api/business-workspaces/records') { pendingRecords.push(() => json(200, { ok: true, tenant_id: tenant, canManage: true, records: [] })); return; }
  if (url.pathname === '/api/workforce/workflows/intake-review' && req.method === 'GET') return json(200, workflowMetadata(tenant));
  if (tenant === studioTenant && req.method === 'POST') {
    if (url.pathname === '/api/workforce/workflows/intake-review/enable' && body?.formId === formId && forms.get(tenant)?.enabled) {
      reviewState = 'enabled'; return json(200, workflowMetadata(tenant));
    }
    if (url.pathname === '/api/workforce/workflows/intake-review/pause' && body?.activationId === 'A'.repeat(43)) {
      reviewState = 'paused'; return json(200, workflowMetadata(tenant));
    }
    if (url.pathname === '/api/business-workspaces/intake' && !forms.get(tenant) && body?.preset === 'studio-brief') {
      forms.set(tenant, { version: 1, enabled: false, title: 'Project brief', intro: 'Tell us about your project.', preset: 'studio-brief' });
      return json(201, config(tenant));
    }
  }
  if (url.pathname !== '/api/business-workspaces/intake') return json(404, {});
  if (req.method === 'PATCH') {
    // Headers arrive now, receipt body later. This also exercises final scope
    // checks after an unrelated request boundary has already returned headers.
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.flushHeaders();
    pendingSaves.push(() => { const prior = forms.get(tenant); if (body.expectedVersion !== prior.version) throw Error('Fixture CAS mismatch'); forms.set(tenant, { ...prior, version: prior.version + 1, title: body.title, intro: body.intro, enabled: body.enabled }); json(200, config(tenant)); }); return;
  }
  return json(200, config(tenant));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) { const socket = new WebSocket(url), calls = new Map(), listeners = new Map(), errors = []; let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) listeners.get(message.method)?.(message.params); const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); } });
  return { errors, on: (name, handler) => listeners.set(name, handler), close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => reject(Error('Owned browser timeout')), 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`).catch(() => false)) return; await pause(50); } throw Error('Fixture did not settle: ' + expression); }
async function untilServer(predicate) { for (let i = 0; i < 100; i++) { if (predicate()) return; await pause(30); } const page = await evaluate(`({ ready:document.readyState, text:document.body?.innerText?.slice(0,1200), imports:performance.getEntriesByType('resource').filter(row=>row.name.includes('/app/js/')).map(row=>row.name) })`).catch(error => ({ error: error.message })); throw Error(`Fixture server did not settle; runtime=${JSON.stringify(cdp?.errors)}; requests=${JSON.stringify(requests)}; page=${JSON.stringify(page)}`); }
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(100); check(existsSync(portFile), 'Owned browser launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(res => res.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  await cdp.send('Page.navigate', { url: origin + '/qa' }); await untilServer(() => pendingRecords.length === 1);
  check(await evaluate(`!document.querySelector('[data-workspace-intake-settings]')`), 'Overview starts its own records request without intake UI');
  await until(`document.querySelector('[data-workflow-open-intake]')`);
  await evaluate(`document.querySelector('[data-workflow-open-intake]').click()`); await until(`document.querySelector('[data-intake-settings]')`);
  check(await evaluate(`qa.routes.length===1 && document.activeElement===document.querySelector('[data-workspace-intake-settings]')`), 'One actual workflow setup click opens Channels and focuses its real intake settings region');
  check(requests.every(row => row.method === 'GET'), 'Setup navigation performs no form creation, enablement, save or workflow activation');
  check(requests.filter(row => row.path.endsWith('/records')).length === 1, 'Channels starts no unrelated records request');
  check(await evaluate(`!document.body.textContent.includes('View-only access') && document.querySelector('[data-business-hub]').getAttribute('aria-busy')==='false'`), 'Channels is ready independently of record permissions/loading');
  await evaluate(`qa.draftNode=document.querySelector('[name=title]');qa.draftNode.value='UNSAVED TEAM TITLE';qa.draftNode.dispatchEvent(new Event('input',{bubbles:true}))`);
  await until(`document.querySelector('[data-workflow-open-intake]')`); await evaluate(`document.querySelector('[data-workflow-open-intake]').click()`);
  check(await evaluate(`qa.routes.length===1 && document.activeElement===document.querySelector('[data-workspace-intake-settings]') && document.querySelector('[name=title]')===qa.draftNode && qa.draftNode.value==='UNSAVED TEAM TITLE'`), 'The Channels setup button focuses the existing region directly and preserves its exact unsaved draft');
  check(requests.every(row => row.method === 'GET'), 'Repeated focus does not create, enable or submit the draft');
  pendingRecords.shift()(); await pause(120);
  check(await evaluate(`document.querySelector('[name=title]')===qa.draftNode && qa.draftNode.value==='UNSAVED TEAM TITLE'`), 'Late unrelated overview response preserves the exact Channels draft node and value');
  await evaluate(`document.querySelector('[data-intake-settings]').requestSubmit()`); await untilServer(() => pendingSaves.length === 1);
  await evaluate(`qa.savingNode=document.querySelector('[data-intake-settings]');qa.controller.refresh()`); await pause(60);
  check(await evaluate(`document.querySelector('[data-intake-settings]')===qa.savingNode && document.querySelector('[name=title]').value==='UNSAVED TEAM TITLE' && document.querySelector('[type=submit]').disabled`), 'Hub refresh cannot replace or abort a busy intake save');
  check(requests.filter(row => row.path.endsWith('/records')).length === 1, 'Explicit Channels refresh delegates only to the intake controller');
  pendingSaves.shift()(); await until(`document.body.textContent.includes('settings saved')`);
  check(forms.get('hot-flash-docs').title === 'UNSAVED TEAM TITLE', 'The original captured settings payload saves to its own workspace');
  await evaluate(`qa.oldDetachedForm=document.querySelector('[data-intake-settings]');qa.oldDetachedForm.elements.title.value='LATE OLD TITLE';qa.oldDetachedForm.requestSubmit()`); await untilServer(() => pendingSaves.length === 1);
  await evaluate(`qa.oldSignal=qa.intakeSignals.at(-1);window.dispatchEvent(new Event('pf:business-switch-start'));qa.switchTenant('gridiron-queens');qa.mount('channels',{initialChannelFocus:'intake',isConnectionFocusCurrent:()=>false})`); await until(`document.querySelector('[name=title]')?.value==='Contact gridiron-queens'`);
  check(await evaluate(`document.activeElement!==document.querySelector('[data-workspace-intake-settings]')`), 'An expired prior-workspace focus ticket cannot focus the new tenant intake region');
  check(await evaluate(`qa.oldSignal.aborted`), 'Switch disposes and aborts the old intake controller');
  pendingSaves.shift()(); await pause(120);
  check(await evaluate(`document.querySelector('[name=title]').value==='Contact gridiron-queens' && !document.body.textContent.includes('LATE OLD TITLE')`), 'Late old settings response cannot paint the new workspace');
  const writes = requests.filter(row => row.method === 'PATCH'); check(writes.length === 2 && writes.every(row => row.tenant === 'hot-flash-docs'), 'Old actions retain original tenant scope');
  const beforeDetached = requests.length; await evaluate(`qa.oldDetachedForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`); await pause(60); check(requests.length === beforeDetached, 'Detached old form handlers cannot submit again');
  const beforeDispose = requests.length; await evaluate(`qa.controller.dispose();document.querySelector('[data-intake-settings]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`); await pause(60); check(requests.length === beforeDispose, 'Hub dispose closes current intake handlers');

  await evaluate(`qa.switchTenant(${JSON.stringify(studioTenant)});qa.mount('channels')`);
  await until(`document.querySelector('[data-intake-create="studio-brief"]')`);
  check(await evaluate(`document.querySelector('[data-intake-create="contact"]') !== null`), 'The ordinary contact form remains an available choice');
  await evaluate(`document.querySelector('[data-intake-create="studio-brief"]').click()`);
  await until(`document.querySelector('[data-brief-next][data-state=paused]')`);
  check(await evaluate(`!document.querySelector('[data-intake-share]') && document.querySelector('[name=title]').value === 'Project brief'`), 'The studio draft starts paused without a share control');
  await evaluate(`document.querySelector('[data-intake-settings]').elements.enabled.value='true';document.querySelector('[data-intake-settings]').requestSubmit()`);
  await untilServer(() => pendingSaves.length === 1); pendingSaves.shift()();
  await until(`document.querySelector('[data-brief-next][data-state=inactive]') && document.querySelector('[data-workflow-enable]')`);
  check(await evaluate(`!document.querySelector('[data-intake-share]')`), 'Form acceptance alone never shows the studio link');
  await evaluate(`document.querySelector('[data-brief-review]').click()`);
  await until(`document.activeElement === document.querySelector('[data-intake-workflows]')`);
  check(!requests.some(row => row.tenant === studioTenant && row.path.endsWith('/enable')), 'Opening review setup focuses the workflow without enabling it');
  await evaluate(`document.querySelector('[data-workflow-enable]').click()`);
  await until(`document.querySelector('[data-brief-next][data-state=ready] [data-intake-share]')`);
  check(await evaluate(`new URL(document.querySelector('[data-intake-share]').value).searchParams.get('workspace') === ${JSON.stringify(studioTenant)}`), 'Verified review readiness reveals the link for the correct studio');
  await evaluate(`document.querySelector('[data-workflow-pause]').click();document.querySelector('[data-workflow-confirm-pause]').click()`);
  await until(`document.querySelector('[data-brief-next][data-state=inactive]')`);
  check(await evaluate(`!document.querySelector('[data-intake-share]')`), 'Pausing review removes the studio share control again');
  check(requests.filter(row => row.tenant === studioTenant && row.method !== 'GET').length === 4, 'The setup makes only the owner-requested writes');
  check(!blocked.length && !cdp.errors.length, 'No provider calls or uncaught errors occurred');
  const summary = { ok: true, suite: 'workspace-intake-hub', checks, loopbackOnly: true, realBusinessHub: true, realIntakeController: true, noUnrelatedChannelsRequests: true };
  writeFileSync(path.join(artifacts, 'summary.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify({ ...summary, artifacts }));
} finally { cdp?.close(); browser?.kill(); for (const release of pendingRecords) release(); for (const release of pendingSaves) release(); await new Promise(resolve => server.close(resolve)); }
