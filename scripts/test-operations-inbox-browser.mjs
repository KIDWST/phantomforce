import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

// Owns a fresh headless browser profile and loopback-only fixture. No production
// API, provider, login, existing browser, mailbox, or organization is accessed.
const root = fileURLToPath(new URL('../', import.meta.url));
const appBuild = readFileSync(path.join(root, 'app/index.html'), 'utf8').match(/window\.PHANTOM_BUILD\s*=\s*"([^"]+)"/u)?.[1];
assert.ok(appBuild, 'The full-shell fixture needs the current app build');
const runDir = path.resolve(process.env.PHANTOMFORCE_INBOX_BROWSER_ARTIFACTS || path.join(root, 'tmp', 'operations-inbox', new Date().toISOString().replace(/[:.]/g, '-')));
mkdirSync(runDir, { recursive: true });
const unregister = register();
const { createBusinessRecordOnce, listBusinessRecords } = await import('../server/src/business-workspaces/business-records.ts');
const recordsRoot = path.join(runDir, 'job-records');
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chromePath, 'Chrome is required for isolated inbox browser QA');
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const documents = new Map(), modes = new Map(), requests = [], pending = new Map(), results = [], external = [];
const now = '2026-11-29T18:00:00.000Z';
let origin, sequence = 0;
const jobTenant = 'client-chicagoshots', otherJobTenant = 'phantomforce-internal';
const jobToken = 'fixture-job-inbox-token', jobSessionId = 'db:fixture-job-inbox';
const mailboxId = 'C'.repeat(43), mailboxRecordId = 'R'.repeat(43);
const firstMailId = 'A'.repeat(43), secondMailId = 'B'.repeat(43);
const titleFromMail = 'One-game coverage <img src=x onerror="window.qaInjected=true">';
const chosenBrief = 'Please quote a one-game recap.';
const excludedMailText = 'PRIVATE FIXTURE SIGNATURE – exclude from the job.';
const sourceMail = (id, subject, body, version) => ({
  id, subject, body, version, occurredAt: now, bodyState: 'plain', bodyTruncated: false,
  headers: { from: 'Private Fixture Sender <sender@example.invalid>' }, labels: ['INBOX'],
  triage: { status: 'new', priority: 'normal', categoryId: 'email', notes: '', assignee: '' },
});
const savedMessages = [
  sourceMail(firstMailId, titleFromMail, `${chosenBrief}\n\n${excludedMailText}`, 7),
  sourceMail(secondMailId, 'A different request', 'Second private body', 9),
];
const jobOrgs = [
  { id: jobTenant, businessId: jobTenant, name: 'ChicagoShots' },
  { id: otherJobTenant, businessId: 'phantomforce', name: 'PhantomForce' },
];
const handoffRequests = [];
const savedJobs = (tenant = jobTenant) => listBusinessRecords(tenant, recordsRoot);
let jobActiveOrg = jobTenant, jobRole = 'owner', jobMode = 'ready', heldJobSource;
const jobCanManage = () => jobRole === 'owner' || jobRole === 'admin';
const signedJobSession = () => ({
  id: jobSessionId, label: 'Synthetic ChicagoShots operator', orgId: jobActiveOrg, orgRole: jobRole,
  memberships: jobOrgs.map(org => ({ orgId: org.id, orgName: org.name, role: jobRole })),
});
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
async function serveJobFixture(request, response, url, body, json) {
  const tenant = request.headers['x-phantomforce-business'];
  const { method } = request;
  const prefix = '/api/business-workspaces/mailboxes';
  const recordPath = '/api/business-workspaces/records';
  handoffRequests.push({ path: url.pathname, method, tenant, body, query: Object.fromEntries(url.searchParams) });
  if (method === 'GET' && url.pathname === '/session') return json(200, { ok: true, session: signedJobSession() });
  if (method === 'GET' && url.pathname === '/api/business-workspaces') {
    return json(200, { workspaces: jobOrgs.map(org => ({ ...org, tenantId: org.id, role: jobRole })) });
  }
  if (method === 'POST' && url.pathname === '/auth/switch-org') {
    if (!jobOrgs.some(org => org.id === body.orgId)) return json(403, { ok: false });
    jobActiveOrg = body.orgId;
    return json(200, { ok: true, session: signedJobSession() });
  }
  if (!tenant || tenant !== jobActiveOrg || request.headers['x-phantomforce-session'] !== jobSessionId) return json(403, { ok: false });
  const base = { ok: true, tenant_id: tenant };
  const ref = { ...base, recordId: mailboxRecordId, connectionId: mailboxId, connectionVersion: 2 };
  if (method === 'GET' && url.pathname === prefix) {
    return json(200, { ...base, mailboxes: [{
      id: mailboxId, recordId: mailboxRecordId, version: 2, address: 'inbox@example.invalid', displayName: 'Synthetic Gmail',
      access: { read: true, sync: false, triage: jobCanManage() },
    }], readiness: { state: 'ready', canConnect: false } });
  }
  if (method === 'GET' && url.pathname === `${prefix}/${mailboxId}/messages`) {
    const items = tenant === jobTenant ? savedMessages : [sourceMail(firstMailId, 'Other workspace mail', 'Other private fixture', 7)];
    return json(200, { ...ref, cacheRevision: 6, items, categories: [], page: { nextCursor: null } });
  }
  const sourceMatch = new RegExp(`^${prefix}/${mailboxId}/items/([A-Z]{43})/job-draft$`, 'u').exec(url.pathname);
  if (sourceMatch && method === 'GET') {
    const item = savedMessages.find(message => message.id === sourceMatch[1]);
    const queryMatches = url.searchParams.get('expectedConnectionVersion') === '2' &&
      url.searchParams.get('expectedCacheRevision') === '6' && url.searchParams.get('expectedItemVersion') === String(item?.version);
    if (tenant !== jobTenant || !jobCanManage() || !item) return json(403, { ok: false });
    if (!queryMatches || jobMode === 'stale') return json(409, { ok: false, code: 'NATIVE_GMAIL_CONFLICT' });
    const verified = { ...ref, cacheRevision: 6, itemId: item.id, itemVersion: item.version, subject: item.subject, occurredAt: item.occurredAt };
    if (jobMode === 'held') {
      heldJobSource = () => { heldJobSource = null; if (!response.destroyed) json(200, verified); };
      return;
    }
    return json(200, verified);
  }
  if (url.pathname === '/api/business-workspaces/inbox' && method === 'GET') {
    return json(200, { ...snapshot(tenant), canManage: jobCanManage() });
  }
  if (url.pathname === '/api/business-workspaces/project-booking/submissions' && method === 'GET') {
    return json(200, projectRequests(tenant));
  }
  if (url.pathname === `/orgs/${tenant}/crm` && method === 'GET') return json(200, { ...base, contacts: [] });
  if (url.pathname === recordPath) {
    if (method === 'GET') return json(200, { ...base, canManage: jobCanManage(), records: await savedJobs(tenant) });
    if (method === 'POST' && tenant === jobTenant && jobCanManage()) {
      const { record, created } = await createBusinessRecordOnce(tenant, body, 'synthetic-inbox-job-owner', undefined, recordsRoot, async () => false);
      if (created && jobMode === 'lost-save') return json(503, { ok: false, code: 'lost_job_ack_fixture' });
      return json(created ? 201 : 200, { ...base, record });
    }
  }
  return json(503, { ok: false, error: 'isolated_job_fixture_unavailable' });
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
  if (url.pathname === '/qa/job-session') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(`<!doctype html><meta charset="utf-8"><script type="module">
      import {session,databaseSessionFromLogin} from '/app/js/store.js?v=${appBuild}';
      session.set(databaseSessionFromLogin({session:${JSON.stringify(signedJobSession())},token:${JSON.stringify(jobToken)}}));
      location.replace('/app/index.html#page/comms');
    </script>`);
    return;
  }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!target.startsWith(path.resolve(root, 'app') + path.sep)) return json(403, { error: 'fixture_path_denied' });
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' }[path.extname(target)] || 'application/octet-stream';
    try { if (!statSync(target).isFile()) throw new Error('not_file'); response.writeHead(200, { 'content-type': mime }); response.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  let raw = ''; for await (const chunk of request) raw += chunk;
  let body = {};
  try { if (raw) body = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'fixture_json_required' }); }
  const tenant = request.headers['x-phantomforce-business'];
  if (request.headers.authorization === `Bearer ${jobToken}`) {
    try { return await serveJobFixture(request, response, url, body, json); }
    catch (error) { return json(error.statusCode || 500, { ok: false, error: error.message }); }
  }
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
async function visitJobInbox(width, role = 'owner', tenant = jobTenant) {
  jobRole = role;
  jobActiveOrg = tenant;
  jobMode = 'ready';
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1000, deviceScaleFactor: 1, mobile: width < 500 });
  const previousNavigation = await evaluate('performance.timeOrigin');
  await cdp.send('Page.navigate', { url: `${origin}/qa/job-session` });
  await waitFor(`performance.timeOrigin !== ${previousNavigation} && location.pathname==='/app/index.html' && location.hash==='#page/comms' && document.querySelector('[data-oi-item^="mail:"]')`, `Signed ${role} inbox did not settle for ${tenant}: ${JSON.stringify(handoffRequests.slice(-4))}`);
}
const mailItem = id => `[data-oi-item="mail:${mailboxId}:${id}"]`;
const draftAction = '[data-oi-draft-mail-project]';
const jobEditor = '[data-business-editor]';
async function readMail(id = firstMailId) {
  await evaluate(`document.querySelector(${JSON.stringify(mailItem(id))}).click()`);
  await waitFor(`document.querySelector('[data-gm-original-body]')`, 'Saved Gmail detail did not open');
}
async function prepareJob(withExcerpt = false) {
  if (withExcerpt) {
    await evaluate(`document.querySelector(${JSON.stringify(draftAction)}).scrollIntoView({block:'center',behavior:'instant'})`);
    await waitFor(`(() => { const button=document.querySelector(${JSON.stringify(draftAction)}), bounds=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2)); })()`, 'The source action must be reachable after the shell entrance');
    const target = await evaluate(`const button=document.querySelector(${JSON.stringify(draftAction)});
      const body=document.querySelector('[data-gm-original-body]');
      const range=document.createRange(); range.setStart(body.firstChild,0); range.setEnd(body.firstChild,${chosenBrief.length});
      const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range);
      const bounds=button.getBoundingClientRect(); ({x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2});`);
    assert.equal(await evaluate('getSelection().toString()'), chosenBrief, 'Choose only the intended text in the original email');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, ...target, button: 'left', clickCount: 1 });
    }
    return;
  }
  await evaluate(`document.querySelector(${JSON.stringify(draftAction)}).click()`);
}
async function waitForJobDraft() {
  await waitFor(`location.hash==='#page/business-projects' && !!document.querySelector('[data-mail-project-draft]') && !!document.querySelector(${JSON.stringify(jobEditor)})`, 'Verified mail did not navigate through the actual application into Jobs');
}
const jobValues = () => evaluate(`(() => {
  const form=document.querySelector(${JSON.stringify(jobEditor)});
  const value=name=>form.elements.namedItem(name)?.value ?? '';
  return {title:value('title'),notes:value('notes'),customer:value('customer'),clientContactId:value('clientContactId'),due:value('due'),completedOn:value('completedOn'),heading:document.querySelector('#business-editor-heading')?.textContent};
})()`);
async function verifyInboxJobFlow() {
  for (const [width, role] of [[390, 'owner'], [1440, 'admin']]) {
    await visitJobInbox(width, role);
    await readMail();
    assert.ok(await evaluate(`document.querySelector(${JSON.stringify(draftAction)}) && !document.querySelector('.gm-detail img') && !window.qaInjected`), 'Authorized native Gmail action exists and original source is escaped');
    const readStart = handoffRequests.length, beforeSave = (await savedJobs()).length;
    await prepareJob(width === 390);
    await waitForJobDraft();
    const values = await jobValues();
    assert.equal(values.title, titleFromMail, 'Hold the exact chosen source identity in the draft title');
    assert.match(values.notes, /^Gmail source: .*One-game coverage/u, 'The job can be traced back to the original message title');
    assert.equal(values.notes.includes(chosenBrief), width === 390, 'Only explicitly selected message text transfers');
    assert.ok(!values.notes.includes(excludedMailText) && !values.notes.includes('sender@example.invalid'));
    assert.equal(await evaluate('window.qaInjected===true'), false, 'An escaped original subject cannot create HTML in the new editor');
    assert.equal(values.due, '', 'Received date is not a project target');
    assert.equal(values.completedOn, '', 'Received date is not a completion date');
    assert.equal(values.customer, '', 'Do not guess the buyer from the email sender');
    assert.equal(values.clientContactId, '', 'Do not link a CRM customer until reviewed');
    assert.equal(values.heading, 'Draft job from Gmail');
    assert.equal((await savedJobs()).length, beforeSave, 'Opening the editor never saves work');
    assert.deepEqual(handoffRequests.slice(readStart).filter(entry => entry.path.endsWith('/job-draft')), [{
      path: `/api/business-workspaces/mailboxes/${mailboxId}/items/${firstMailId}/job-draft`, method: 'GET', tenant: jobTenant, body: {},
      query: { expectedConnectionVersion: '2', expectedCacheRevision: '6', expectedItemVersion: '7' },
    }], 'Revalidate the exact message, cache revision and connection');
    assert.ok(!handoffRequests.slice(readStart).some(entry => entry.method !== 'GET'), 'Preparing the draft makes no project, mail or provider changes');
    if (width === 390) {
      jobMode = 'lost-save';
      await evaluate(`document.querySelector(${JSON.stringify(jobEditor)}).requestSubmit()`);
      await waitFor(`document.querySelector(${JSON.stringify(jobEditor)}+' [type="submit"]')?.textContent==='Retry original save'`, 'The lost acknowledgment needs an exact retry action');
      const durable = await savedJobs();
      assert.equal(durable.length, beforeSave + 1, 'The native store committed the job before the acknowledgment was lost');
      assert.ok(await evaluate(`document.querySelector(${JSON.stringify(jobEditor)}+' [name="title"]')?.disabled`), 'An uncertain save freezes the original fields');
      jobMode = 'ready';
      await evaluate(`document.querySelector(${JSON.stringify(jobEditor)}+' [type="submit"]').click()`);
      await waitFor(`!document.querySelector(${JSON.stringify(jobEditor)})`, 'The real Jobs save did not finish');
      assert.deepEqual(await savedJobs(), durable, 'The native receipt resolves the same saved job without a second record');
      const posts = handoffRequests.slice(readStart).filter(entry => entry.path === '/api/business-workspaces/records' && entry.method === 'POST');
      assert.equal(posts.length, 2, 'The deliberate save plus its retry issue two POSTs');
      const [saved, retry] = posts;
      assert.match(saved.body.requestId, /^[a-f0-9-]{36}$/u);
      assert.deepEqual(retry.body, saved.body, 'Retry the exact command and request ID after a lost acknowledgment');
      assert.equal(saved?.tenant, jobTenant);
      assert.equal(saved.body.kind, 'project');
      assert.equal(saved.body.status, 'draft');
      assert.equal(saved.body.notes, values.notes);
      assert.equal(saved.body.title, values.title);
      assert.ok(!saved.body.due && !saved.body.completedOn && !saved.body.clientContactId && !saved.body.customer, 'Saving leaves unverified work details blank');
    }
  }
  for (const [role, tenant] of [['member', jobTenant], ['owner', otherJobTenant]]) {
    await visitJobInbox(390, role, tenant);
    await readMail();
    assert.ok(await evaluate(`!document.querySelector(${JSON.stringify(draftAction)})`), `${role} in ${tenant} cannot start this ChicagoShots handoff`);
  }
  await visitJobInbox(390);
  await readMail();
  jobMode = 'stale';
  await prepareJob();
  await waitFor(`/refresh|changed/i.test(document.querySelector('.gm-detail [role="alert"],.oi-shell [role="alert"]')?.textContent||'')`, 'The changed original needs an actionable refresh message');
  assert.equal(await evaluate('location.hash'), '#page/comms');
  assert.equal((await savedJobs()).length, 1);

  await visitJobInbox(390);
  await readMail();
  jobMode = 'held';
  await prepareJob();
  for (let attempt = 0; attempt < 80 && !heldJobSource; attempt++) await sleep(25);
  assert.ok(heldJobSource, 'The first source response was held');
  await readMail(secondMailId);
  await readMail();
  heldJobSource();
  await sleep(150);
  assert.equal(await evaluate('location.hash'), '#page/comms', 'Changing the selected message invalidates the original action even after returning');
  assert.equal(await evaluate("document.querySelector('#oi-detail-title')?.textContent"), titleFromMail);

  await visitJobInbox(390);
  await readMail();
  jobMode = 'held';
  await prepareJob();
  for (let attempt = 0; attempt < 80 && !heldJobSource; attempt++) await sleep(25);
  assert.ok(heldJobSource, 'The source response was held during the company change');
  await evaluate(`const select=document.querySelector('[data-business-select]');select.value=${JSON.stringify(otherJobTenant)};select.dispatchEvent(new Event('change',{bubbles:true}));`);
  await waitFor(`!document.querySelector('.business-switch-curtain') && document.querySelector('[data-business-select]')?.value===${JSON.stringify(otherJobTenant)}`, 'The real workspace switch did not complete');
  heldJobSource();
  await sleep(150);
  assert.ok(await evaluate(`!document.querySelector(${JSON.stringify(jobEditor)}) && !document.body.textContent.includes(${JSON.stringify(titleFromMail)})`), 'An old company response cannot deliver a private draft into the new workspace');
  assert.equal((await savedJobs()).length, 1);
  assert.ok(!handoffRequests.some(entry => entry.path.startsWith('/api/business-workspaces/mailboxes') && entry.method !== 'GET'), 'All mailbox operations are read-only throughout the handoff');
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
  await verifyInboxJobFlow();
  assert.deepEqual(cdp.errors, []);
  assert.ok(!external.some(url => /^https:\/\/(?:gmail\.googleapis\.com|www\.googleapis\.com\/gmail)/u.test(url)), 'The inbox handoff never attempts a provider read or write');
  const summary = { ok: true, suite: 'operations-inbox-browser', viewports: [320, 390, 1440], layouts: results.length, createAndRenameCategory: true, manualItems: true, triage: true, optimisticConflictRollback: true, memberReadOnly: true, sourceCoverage: true, staleSwitch: true, inboxJobDraft: true, requests: requests.length + handoffRequests.length, artifactDirectory: runDir };
  writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
} finally { closing = true; for (const release of pending.values()) release(); heldJobSource?.(); cdp?.close(); browser?.kill(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); unregister(); }
