import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Actual organization/store/org client, fresh hidden Chrome, owned synthetic
// loopback only. There is no proxy, native recovery, invitation sender or DB.
const root = fileURLToPath(new URL('../', import.meta.url)), build = /PHANTOM_BUILD\s*=\s*["']([^"']+)/u.exec(readFileSync(path.join(root, 'app/index.html'), 'utf8'))?.[1] || 'phantom-live-20261204-282';
const stamp = new Date().toISOString().replace(/[:.]/gu, '-'), artifacts = path.join(root, 'tmp', 'organization-scope-browser', stamp); mkdirSync(artifacts, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync); assert.ok(chromePath, 'Chrome is required.');
const A = 'phantomforce-internal', B = 'client-chicagoshots';
let mode = 'normal', role = 'owner', held = [], checks = 0, browser, cdp;
const invitationToken = 'I'.repeat(43), createdInvitations = new Map(); let invitationAccepted = false, generatedLink = '';
const pilotAdminToken = 'synthetic-pilot-admin-token', pilotEmail = 'pilot-contact@example.test';
const pilotUsage = { ok: true, window_days: 30, observation_days: 14, from: '2026-11-12T00:00:00.000Z', as_of: '2026-12-12T00:00:00.000Z',
  in_window_signup_count: 4, eligible_workspace_count: 3, covered_eligible_workspace_count: 2, temporal_incomplete_workspace_count: 1,
  activated_workspace_count: 2, repeat_workspace_count: 1 };
const requests = [], screenshots = [], failures = [], navigationTokenChecks = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (value, message) => { assert.ok(value, message); checks++; };
const styles = [...readFileSync(path.join(root, 'app/index.html'), 'utf8').matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gu)].map(row => row[1]).filter(href => href.startsWith('/app/'));
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1'), json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); response.end(JSON.stringify(value)); };
  navigationTokenChecks.push(!request.url.includes(invitationToken));
  if (url.pathname === '/health') return json(200, { ok: true, service: 'synthetic-organization-scope-fixture' });
  if (url.pathname === '/fixture') {
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${styles.map(href => `<link rel="stylesheet" href="${href}">`).join('')}<style>body{display:block!important;margin:0!important;background:#0b1119!important;color:#e8edf5!important}main{max-width:1120px;margin:20px auto;padding:12px}.settings-operator{min-width:0}</style></head><body><main class="settings-operator"><div id="panel" class="set-tab-panel"></div></main><script type="module">
      import{ctx,session}from'/app/js/store.js?v=${build}';import{renderOrganizationPanel}from'/app/js/organization.js?v=${build}';
      const panel=document.querySelector('#panel');window.confirm=()=>true;
      window.fixture={switch(tenant,role='owner',database=true,token='synthetic-token-a',isSuperAdmin=false){window.dispatchEvent(new Event('pf:business-switch-start'));ctx.session={database,role:role==='owner'?'admin':'employee',orgRole:role,orgId:tenant,ws:tenant,sessionId:'synthetic-org-session',userId:'synthetic-org-user',canManageAccess:!database,isSuperAdmin};session.set({...ctx.session,token});renderOrganizationPanel(panel)},refresh(){window.dispatchEvent(new Event('pf:session-change'));renderOrganizationPanel(panel)}};
      window.fixture.switch('${B}');
    </script></body></html>`); return;
  }
  if (url.pathname === '/app/') {
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${styles.map(href => `<link rel="stylesheet" href="${href}">`).join('')}</head><body><main class="settings-operator"><div id="gate"><section id="card"></section></div><div id="panel" class="set-tab-panel"></div></main><script type="module">
      import{ctx,session}from'/app/js/store.js?v=${build}';import{mountAccountAccessGate}from'/app/js/account-access-gate.js?v=${build}';import{renderOrganizationPanel}from'/app/js/organization.js?v=${build}';
      session.clear();ctx.session=null;window.fixture={authUrlChecks:[],entered:0};const realFetch=window.fetch.bind(window);window.fetch=(input,options)=>{fixture.authUrlChecks.push(!location.href.includes('invite_token')&&!location.href.includes(${JSON.stringify(invitationToken)}));return realFetch(input,options)};
      mountAccountAccessGate({card:document.querySelector('#card'),gate:document.querySelector('#gate'),customerApp:true,required:true,workspaceProfileChoices:()=>'',normalizeWorkspaceProfile:value=>value,saveWorkspaceProfile:()=>{},onEnter(){fixture.entered++;document.querySelector('#gate').hidden=true;renderOrganizationPanel(document.querySelector('#panel'))}});
    </script></body></html>`); return;
  }
  if (!url.pathname.startsWith('/app/')) {
    let text = ''; request.on('data', chunk => { text += chunk; }); request.on('end', () => {
      const body = text ? JSON.parse(text) : null, tenant = request.headers['x-phantomforce-business']; requests.push({ path: url.pathname, method: request.method, tenant, nativeSession: request.headers['x-phantomforce-session'], body: url.pathname.startsWith('/auth/') ? { keys: Object.keys(body || {}).sort(), ...(url.pathname.endsWith('/accept') ? { exactToken: body.token === invitationToken } : {}) } : body });
      if (url.pathname === '/sessions') return json(200, { auth: { databaseAuthEnabled: true, databaseReachable: true, customerAuthEnabled: true } });
      if (url.pathname === '/auth/invitations/accept') { if (invitationAccepted || body?.token !== invitationToken) return json(400, { ok: false, error: 'invitation_already_accepted' }); invitationAccepted = true; return json(200, { ok: true, userId: 'synthetic-employee', orgId: B }); }
      if (url.pathname === '/auth/login') { role = 'member'; return json(200, { ok: true, token: 'synthetic-employee-token', session: { id: 'synthetic-employee-session', label: 'Synthetic teammate', email: 'synthetic@example.test', orgId: B, orgRole: 'member', memberships: [{ orgId: B, role: 'member' }] } }); }
      if (url.pathname.startsWith('/admin/studio-pilot/')) {
        if (request.method !== 'GET' || request.headers.authorization !== 'Bearer ' + pilotAdminToken) return json(403, { ok: false, error: 'Forbidden' });
        if (url.pathname.endsWith('/cohort')) return json(200, { ok: true, window_days: 30, signup_count: 4, contact_request_count: 1 });
        if (url.pathname.endsWith('/contact-requests')) return json(200, { ok: true, requests: [{ organization_name: 'Synthetic pilot studio', email: pilotEmail, requested_at: '2026-12-12T10:00:00.000Z' }] });
        if (url.pathname.endsWith('/usage')) {
          if (mode === 'hold-pilot-usage') { held.push(() => json(200, pilotUsage)); return; }
          if (mode === 'deny-pilot-usage') return json(403, { ok: false, error: 'Forbidden' });
          if (mode === 'unavailable-pilot-usage') return json(503, { ok: false, error: 'Pilot coverage temporarily unavailable' });
          if (mode === 'invalid-pilot-usage') return json(200, { ...pilotUsage, activated_workspace_count: 3 });
          if (mode === 'no-mature-pilot-usage') return json(200, { ...pilotUsage, eligible_workspace_count: 0, covered_eligible_workspace_count: 0,
            temporal_incomplete_workspace_count: 0, activated_workspace_count: 0, repeat_workspace_count: 0 });
          return json(200, pilotUsage);
        }
      }
      if (url.pathname === '/orgs') return json(mode === 'denied' ? 403 : 200, mode === 'denied' ? { ok: false, error: 'Forbidden' } : { ok: true, organizations: [{ id: A, name: 'Private A organization', role: 'owner' }, { id: B, name: 'Private B organization', role }] });
      if (url.pathname.endsWith('/members')) return json(200, { ok: true, members: [{ userId: 'synthetic-member', name: tenant === A ? 'Private A teammate' : 'Private B teammate', email: tenant === A ? 'a@example.test' : 'b@example.test', role: 'member', joinedAt: '2026-01-01' }] });
      if (url.pathname.endsWith('/invitations')) {
        if (mode === 'deny-mutation' && request.method === 'POST') return json(403, { ok: false, error: 'Forbidden' });
        if (request.method === 'POST') { const invitation = { id: 'synthetic-created-invite', email: body.email, role: body.role, expiresAt: new Date(Date.now() + 86400000).toISOString() }; createdInvitations.set(tenant, invitation); return json(200, { ok: true, invitation, token: invitationToken, accept_endpoint: '/auth/invitations/accept' }); }
        return json(200, { ok: true, invitations: [{ id: 'synthetic-invite', email: 'pending@example.test', role: 'member', status: 'pending', expiresAt: '2026-12-20' }, ...(createdInvitations.has(tenant) ? [{ ...createdInvitations.get(tenant), status: 'pending' }] : [])] });
      }
      if (url.pathname === '/phantom-ai/customization/config') return json(200, { ok: true, tenant_id: tenant, can_manage_configuration: role === 'owner', configuration: { tenantId: tenant, version: 5, orgType: 'business', modules: [{ id: 'dashboard', label: 'Dashboard', enabled: true, roles: ['owner', 'admin'] }, { id: 'crm', label: 'Relationships', enabled: true, roles: ['owner', 'admin'] }] } });
      if (url.pathname === '/phantom-ai/customization/preview') { if (mode === 'hold-preview') { held.push(() => json(200, { ok: true, preview: { valid: true } })); return; } return json(200, { ok: true, preview: { valid: true } }); }
      if (url.pathname === '/phantom-ai/customization/publish') return json(200, { ok: true });
      json(503, { ok: false, error: 'synthetic_api_unavailable' });
    }); return;
  }
  const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) { response.writeHead(403); response.end(); return; }
  try { if (!statSync(target).isFile()) throw new Error('Not a file'); response.writeHead(200, { 'content-type': ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' })[path.extname(target)] || 'application/octet-stream', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const base = 'http://127.0.0.1:' + server.address().port;
const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
function connect(url) { const socket = new WebSocket(url), pending = new Map(), errors = []; let next = 0; const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); socket.addEventListener('message', event => { const m = JSON.parse(String(event.data)); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (!pending.has(m.id)) return; const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }); return { errors, close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')); }, 15000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } }; }
async function evaluate(expression) { const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; }
async function wait(expression, label) { for (let i = 0; i < 100; i++) { try { if (await evaluate(expression)) return; } catch {} await pause(75); } throw new Error(label); }
async function screenshot(name) { await pause(500); const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const output = path.join(artifacts, name + '.png'); writeFileSync(output, Buffer.from(r.data, 'base64')); screenshots.push(output); }
try {
  browser = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${path.join(os.tmpdir(), 'pf-org-scope-' + process.pid + '-' + stamp)}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target; for (let i = 0; i < 100; i++) { try { target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json()); break; } catch { await pause(100); } } assert.ok(target?.webSocketDebuggerUrl); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Network.setBlockedURLs', { urls: ['https://*', 'ws://*', 'wss://*', 'http://localhost:*', 'http://127.0.0.1:5190/*', 'http://127.0.0.1:5177/*'] });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{window.fixtureClipboard=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.fixtureClipboard.push(value)}}});const real=fetch.bind(window);window.fetch=(input,options)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);return url.origin===location.origin?real(input,options):Promise.resolve(new Response('{"ok":false}',{status:503,headers:{'content-type':'application/json'}}))}})()` });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base + '/fixture' }); await wait(`document.querySelector('[data-org-invite-form]')&&document.body.innerText.includes('Private B teammate')`, 'Selected B owner panel did not load.');
  check(await evaluate(`!document.body.innerText.includes('Private A organization')&&!document.body.innerText.includes('a@example.test')`), 'First owned A never appears in selected B people UI.');
  check(!requests.some(r => r.path.startsWith('/orgs/' + A + '/')), 'Actual client never loads A people for B.');
  check(requests.filter(r => r.path === '/orgs' || r.path.startsWith('/orgs/') || r.path.startsWith('/phantom-ai/customization/')).every(r => r.tenant === B && r.nativeSession === 'synthetic-org-session'), 'Actual native requests pin business and session.');
  await screenshot('organization-B-1440'); await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  check(await evaluate(`document.documentElement.scrollWidth<=innerWidth+2`), '390px organization panel has no document overflow.'); await screenshot('organization-B-390');
  check(await evaluate(`[...document.querySelectorAll('.set-note,.org-summary,.org-member,.org-invite')].every(e=>e.getBoundingClientRect().right<=innerWidth+1)`), '390px visible people content fits; a hidden document overflow cannot conceal a wide panel.');

  const pilotRequests = () => requests.filter(request => request.path.startsWith('/admin/studio-pilot/'));
  const pilotButton = "document.querySelector('[data-studio-pilot-load]')";
  const pilotContacts = "document.querySelector('[data-studio-pilot-contacts]')";
  const pilotUsageStatus = "document.querySelector('[data-studio-pilot-usage-status]')";
  const pilotUsageResults = "document.querySelector('[data-studio-pilot-usage-results]')";
  check(await evaluate(`!${pilotButton}`) && pilotRequests().length === 0, 'Ordinary organization owners have no pilot control or pilot data fetch.');
  await evaluate(`window.fixture.switch('${A}', 'owner', true, '${pilotAdminToken}', true)`);
  await wait(pilotButton, 'Verified platform admin did not get the pilot report control.');
  check(await evaluate(`${pilotContacts}.hidden && ${pilotContacts}.children.length === 0`) && pilotRequests().length === 0, 'Opening Organization settings does not fetch or prefill the pilot report.');
  mode = 'hold-pilot-usage';
  await evaluate(`${pilotButton}.click()`);
  await wait(`!${pilotContacts}.hidden && ${pilotContacts}.children.length === 1`, 'The signup and setup reads did not display while usage was pending.');
  check(await evaluate(`/Last 30 days · 4 trial signups · 1 requests? for setup help/.test(document.querySelector('[data-studio-pilot-status]').textContent)`), 'The report shows the mocked cohort period, signup count, and setup request count.');
  check(await evaluate(`${pilotContacts}.firstElementChild.textContent.startsWith('Synthetic pilot studio · ${pilotEmail} · ')`), 'The report shows only the single mocked setup contact.');
  check(pilotRequests().map(request => request.path).sort().join(',') === '/admin/studio-pilot/cohort,/admin/studio-pilot/contact-requests,/admin/studio-pilot/usage'
    && pilotRequests().every(request => request.method === 'GET' && request.tenant === A && request.nativeSession === 'synthetic-org-session'), 'One explicit click performs exactly three read-only, scope-bound pilot requests.');
  check(held.length === 1 && await evaluate(`${pilotUsageResults}.hidden`), 'Pending usage does not block the verified signups or reveal old usage.');
  held.shift()();
  await wait(`!${pilotUsageResults}.hidden && !${pilotButton}.disabled`, 'The report did not show coverage and the two completion measures.');
  check(await evaluate(`/Coverage is incomplete.*2 of 3 mature trials/.test(${pilotUsageStatus}.textContent)
    && ${pilotUsageResults}.textContent.includes('First submission completed 2 of 2 covered mature trials')
    && ${pilotUsageResults}.textContent.includes('Second submission completed on a later day 1 of 2 covered mature trials')`), 'The report uses only covered mature trials as the denominator for both completion counts.');
  await evaluate(`${pilotUsageStatus}.closest('.set-section').scrollIntoView({ block: 'center' })`);
  await screenshot('studio-pilot-usage-390');

  for (const unavailableMode of ['unavailable-pilot-usage', 'invalid-pilot-usage']) {
    mode = unavailableMode;
    await evaluate(`${pilotButton}.click()`);
    await wait(`!${pilotButton}.disabled && ${pilotUsageStatus}.textContent.includes('unavailable')`, 'Failed usage did not show a distinct unavailable status.');
    check(await evaluate(`${pilotUsageResults}.hidden && !${pilotContacts}.hidden
      && ${pilotContacts}.textContent.includes('${pilotEmail}') && document.querySelector('[data-studio-pilot-status]').textContent.includes('4 trial signups')`), 'Usage failure preserves verified signups and setup contact without displaying stale usage.');
  }
  mode = 'no-mature-pilot-usage';
  await evaluate(`${pilotButton}.click()`);
  await wait(`!${pilotButton}.disabled && ${pilotUsageStatus}.textContent.includes('No trials have reached 14 days')`, 'A group with no mature trials did not receive a distinct status.');
  check(await evaluate(`${pilotUsageResults}.hidden`), 'An empty mature cohort never shows completion as zero out of zero.');

  const beforePilotSwitch = pilotRequests().length;
  await evaluate(`window.stalePilotButton = ${pilotButton}; window.fixture.switch('${B}'); stalePilotButton.click()`);
  await wait(`document.body.innerText.includes('Private B teammate')`, 'Pilot scope change did not restore the ordinary organization view.');
  check(await evaluate(`!${pilotButton} && !${pilotUsageStatus} && !document.body.textContent.includes('${pilotEmail}')`) && pilotRequests().length === beforePilotSwitch, 'Changing scope clears pilot data and makes the old control inert.');

  mode = 'deny-pilot-usage';
  await evaluate(`window.fixture.switch('${A}', 'owner', true, '${pilotAdminToken}', true)`);
  await wait(pilotButton, 'The platform admin did not get the pilot report after changing scope.');
  await evaluate(`${pilotButton}.click()`);
  await wait(`document.body.innerText.includes('cannot open')`, 'A rejected platform request did not clear the protected report.');
  check(await evaluate(`!${pilotButton} && !${pilotUsageStatus} && !document.body.textContent.includes('${pilotEmail}')`), 'An authorization denial clears all scoped pilot data.');
  mode = 'normal';
  await evaluate(`window.fixture.switch('${B}')`);
  await wait(`document.body.innerText.includes('Private B teammate')`, 'B did not reopen after the platform authorization test.');

  await evaluate(`window.staleInvite=document.querySelector('[data-org-invite-form]');window.staleInvite.querySelector('[data-org-invite-email]').value='synthetic@example.test';window.fixture.switch('${A}')`);
  await wait(`document.body.innerText.includes('Private A teammate')`, 'Selected A did not replace B.'); const before = requests.length;
  await evaluate(`window.staleInvite.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`); await pause(100);
  check(requests.length === before, 'A disconnected B invite form cannot send under A.');
  await evaluate(`window.fixture.switch('${B}')`); await wait(`document.querySelector('[data-org-invite-form]')&&document.body.innerText.includes('Private B teammate')`, 'B reload failed.');
  await evaluate(`document.querySelector('[data-org-invite-email]').value='synthetic@example.test';document.querySelector('[data-org-invite-form]').requestSubmit()`);
  await wait(`document.body.innerText.includes('Invitation created for synthetic@example.test')`, 'Synthetic invite did not finish.');
  check(requests.filter(r => r.path === '/orgs/' + B + '/invitations' && r.method === 'POST').length === 1, 'One explicit synthetic invite targets B.');
  check(await evaluate(`!document.body.innerText.includes('Invitation sent')`), 'Created invite is not misreported as delivered email.');
  await wait(`!!document.querySelector('[data-org-invite-link]')`, 'The freshly confirmed invitation link did not appear.');
  generatedLink = await evaluate(`document.querySelector('[data-org-invite-link]').value`);
  const inviteUrl = new URL(generatedLink);
  check(inviteUrl.origin === 'https://app.phantomforce.online' && inviteUrl.pathname === '/app/' && inviteUrl.search === '' && inviteUrl.hash === '#invite_token=' + invitationToken, 'The owner receives only the canonical fragment-based acceptance link.');
  check(await evaluate(`fixtureClipboard.length===0&&document.body.innerText.includes('No email has been sent')`), 'Link creation never sends email or copies without the owner gesture.');
  check(await evaluate(`[localStorage,sessionStorage].every(storage=>Object.keys(storage).every(key=>!String(storage.getItem(key)).includes(${JSON.stringify(invitationToken)})))`), 'The one-time invitation secret is absent from browser storage.');
  await screenshot('invitation-link-B-390');
  await evaluate(`window.oldInviteField=document.querySelector('[data-org-invite-link]');document.querySelector('[data-org-invite-copy]').click()`);
  await wait(`document.body.innerText.includes('Invitation link copied')`, 'Explicit clipboard copy did not settle.');
  check(await evaluate(`fixtureClipboard.length===1&&fixtureClipboard[0]===${JSON.stringify(generatedLink)}&&oldInviteField.value===''`), 'The clipboard stub receives the exact link once and stale input nodes are scrubbed.');
  await evaluate(`window.staleInviteCopy=document.querySelector('[data-org-invite-copy]');window.staleInviteField=document.querySelector('[data-org-invite-link]');window.fixture.switch('${A}');staleInviteCopy.click()`);
  await wait(`document.body.innerText.includes('Private A teammate')`, 'The issued link did not leave with its selected organization.');
  check(await evaluate(`staleInviteField.value===''&&fixtureClipboard.length===1&&!document.querySelector('[data-org-invite-link]')`), 'A workspace switch clears the displayed secret and makes captured Copy controls inert.');
  await evaluate(`window.fixture.switch('${B}')`); await wait(`!!document.querySelector('[data-org-invite-form]')`, 'B did not reload after clearing the invitation link.');
  check(await evaluate(`!document.querySelector('[data-org-invite-link]')`), 'Reloading pending invitation metadata cannot reconstruct the one-time link.');
  await evaluate(`document.querySelector('[data-org-invite-email]').value='synthetic@example.test';document.querySelector('[data-org-invite-form]').requestSubmit()`); await wait(`!!document.querySelector('[data-org-invite-link]')`, 'The detach scenario did not receive its new explicit link.');
  await evaluate(`window.detachedInviteField=document.querySelector('[data-org-invite-link]');window.detachedPanel=document.querySelector('#panel');detachedPanel.remove()`);
  await wait(`detachedInviteField.value===''`, 'Unmounting the panel retained the one-time invitation secret.');
  await evaluate(`document.querySelector('main').append(detachedPanel);window.fixture.switch('${B}')`); await wait(`!!document.querySelector('[data-org-invite-form]')`, 'B panel did not reopen after detach.');
  check(await evaluate(`!document.querySelector('[data-org-invite-link]')`), 'A detached panel cannot restore a previously issued secret when reopened.');
  mode = 'hold-preview';
  await evaluate(`document.querySelector('[data-org-matrix="crm:member"]').click();document.querySelector('[data-org-matrix-save]').click()`); for (let i = 0; i < 60 && !held.length; i++) await pause(50); check(held.length === 1, 'Actual preview request is held.');
  check(await evaluate(`[...document.querySelectorAll('[data-org-matrix],[data-org-role]')].every(e=>e.disabled)&&!document.querySelector('[data-org-invite-form]')&&!document.querySelector('[data-org-type]')`), 'All mutation controls are disabled or removed while snapshot is pending.');
  const publishes = requests.filter(r => r.path.endsWith('/publish')).length;
  await evaluate(`window.fixture.switch('${B}','owner',true,'synthetic-token-b')`); mode = 'normal'; for (const deliver of held.splice(0)) deliver(); await pause(250);
  check(requests.filter(r => r.path.endsWith('/publish')).length === publishes, 'Held preview cannot publish after same-org new sign-in.');
  mode = 'denied'; await evaluate('window.fixture.refresh()'); await wait(`document.body.innerText.includes('cannot open')`, 'Current403 did not clear private view.');
  check(await evaluate(`!document.body.innerText.includes('Private B teammate')&&!document.body.innerText.includes('pending@example.test')&&!document.querySelector('[data-org-invite-form]')`), '403 removes prior names, invitations and forms.');
  mode = 'normal'; role = 'member'; await evaluate(`window.fixture.switch('${B}','member')`); await wait(`document.body.innerText.includes('Private B teammate')`, 'Member view did not load.');
  check(await evaluate(`!document.querySelector('[data-org-invite-form]')&&!document.querySelector('[data-org-type]')&&[...document.querySelectorAll('[data-org-role],[data-org-matrix]')].every(e=>e.disabled)`), 'Current members retain read-only permitted organization view.');
  role = 'owner'; const legacyStart = requests.length; await evaluate(`window.fixture.switch('${B}','owner',false)`); await wait(`document.querySelector('[data-org-type]')&&document.body.innerText.includes('needs the database connection')`, 'Authorized legacy configuration controls were lost.');
  check(!requests.slice(legacyStart).some(r => r.path.startsWith('/orgs')), 'Legacy profile reads never guess a database organization.');
  await evaluate(`document.querySelector('[data-org-type="full_force"]').click()`); await wait(`document.body.innerText.includes('Organization set up as Full Force')`, 'Legacy profile publish did not finish.');
  const last = requests.filter(r => r.path.endsWith('/publish')).at(-1); check(last.body.tenant_id === B && last.body.expected_version === 5, 'Legacy configuration uses verified selected tenant and original CAS version.');
  check(!requests.slice(legacyStart).some(r => r.path.includes('/invitations')), 'Legacy configuration cannot send invitations.');
  await cdp.send('Page.navigate', { url: base + inviteUrl.pathname + inviteUrl.search + inviteUrl.hash });
  await wait(`!!document.querySelector('[data-auth-form=invite]')`, 'The actual account gate did not recognize the generated fragment link.');
  check(await evaluate(`location.hash===''&&!location.search.includes('invite_token')&&fixture.authUrlChecks.length>0&&fixture.authUrlChecks.every(Boolean)`), 'The gate scrubs the token before its first actual authentication request.');
  check(navigationTokenChecks.every(Boolean), 'A generated fragment invitation never enters any fixture HTTP target.');
  await screenshot('employee-accept-390');
  await evaluate(`(()=>{const form=document.querySelector('[data-auth-form=invite]');form.querySelector('[name=name]').value='Synthetic teammate';form.querySelector('[name=password]').value='synthetic-password';form.requestSubmit();form.requestSubmit()})()`);
  await wait(`document.body.innerText.includes('Invitation accepted. Sign in')`, 'The account gate did not complete explicit synthetic acceptance.');
  const accepts = requests.filter(request => request.path === '/auth/invitations/accept');
  check(accepts.length === 1 && accepts[0].body.exactToken === true && accepts[0].body.keys.join(',') === 'name,password,token', 'One explicit submission sends the exact returned token once without logging token or password bodies.');
  check(await evaluate(`[localStorage,sessionStorage].every(storage=>Object.keys(storage).every(key=>!String(storage.getItem(key)).includes(${JSON.stringify(invitationToken)})))`), 'Acceptance does not persist its one-time token.');
  await evaluate(`(()=>{const form=document.querySelector('[data-auth-form=signin]');form.querySelector('[name=identifier]').value='synthetic@example.test';form.querySelector('[name=password]').value='synthetic-password';form.requestSubmit()})()`);
  await wait(`fixture.entered===1&&document.body.innerText.includes('Private B teammate')`, 'The invited employee did not enter the selected workspace after sign-in.');
  check(await evaluate(`!document.querySelector('[data-org-invite-form]')&&!document.querySelector('[data-org-type]')&&[...document.querySelectorAll('[data-org-role],[data-org-matrix]')].every(node=>node.disabled)`), 'The joined member reaches its organization with the real read-only role fence intact.');
  await screenshot('employee-workspace-390');
  check(cdp.errors.length === 0, 'No uncaught stale-load/browser errors: ' + cdp.errors.join('; '));
} catch (error) { failures.push(error.stack); try { if (cdp) { writeFileSync(path.join(artifacts, 'failure.txt'), await evaluate('document.body.innerText')); await screenshot('failure'); } } catch {} }
finally { for (const deliver of held.splice(0)) { try { deliver(); } catch {} } cdp?.close(); if (browser && browser.exitCode === null) { const exited = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await Promise.race([exited, pause(2500)]); } server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
const report = { ok: !failures.length, checks, failures, screenshots, requests, isolation: 'synthetic owned loopback; no proxy/native recovery/database/invitation sender' }; writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ok: report.ok, checks, failures, report: path.join(artifacts, 'report.json') })); if (failures.length) process.exitCode = 1;
