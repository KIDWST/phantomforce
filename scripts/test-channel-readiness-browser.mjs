import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNEL_METADATA_DEFAULTS, createChannelMetadataFixtures, createChannelMetadataGetFetcher } from './fixtures/channel-readiness-metadata.mjs';
import { currentAppBuild } from './test-app-build.mjs';

// Actual Hub and all three child controllers. Synthetic loopback API only.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp/channel-readiness-browser', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An installed owned headless browser is required');
const channelStyles = readFileSync(path.join(root, 'app/js/main.js'), 'utf8').match(/"business-channels"\s*:\s*\[([^\]]*)\]/u)?.[1] || '';
const lazyStyle = [...channelStyles.matchAll(/"([^"]+)"/gu)].map(match => match[1]).find(href => href.startsWith('/app/website-sources.css?v='));
assert.ok(lazyStyle?.startsWith('/app/website-sources.css?v='), 'Actual Channels route owns its lazy stylesheet');
const now = Date.now(), formId = 'F'.repeat(43), sessionId = CHANNEL_METADATA_DEFAULTS.sessionId;
const metadataPaths = new Map([
  ['/api/business-workspaces/mailboxes', 'gmail'], ['/api/business-workspaces/youtube', 'youtube'],
  ['/api/business-workspaces/facebook-pages', 'facebook'], ['/api/business-workspaces/instagram', 'instagram'],
  ['/phantom-ai/ops/social-analytics/status', 'generic'],
]);
const requests = [], blocked = [], holds = [], holdPaths = new Set();
let scenario = 'healthy_attention', failurePath = '', browser, cdp, origin, checks = 0;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (value, label) => { assert.ok(value, label); checks++; };
const sourceCount = () => requests.filter(value => metadataPaths.has(value.path)).length;
const webCount = () => requests.filter(value => value.path === '/api/business-workspaces/websites').length;
const intakeCount = () => requests.filter(value => value.path === '/api/business-workspaces/intake').length;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin), json = (status, value) => { if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa') {
    const tenant = url.searchParams.get('tenant') || 'hot-flash-docs';
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="${lazyStyle}"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style></head><body><main id="mount"></main><script type="module">window.qa={tenant:${JSON.stringify(tenant)},token:'',session:${JSON.stringify(sessionId)},routes:[],metadataSignals:[]};const core=await import('/app/js/store.js?v=${currentAppBuild}');const identity=core.databaseSessionFromLogin({session:{id:qa.session,label:'Synthetic workspace owner',orgId:qa.tenant,orgRole:'owner'},token:''});core.ctx.session=identity;core.session.set(identity);qa.core=core;qa.switchTenant=id=>{qa.tenant=id;core.ctx.session.orgId=id;core.session.set(core.ctx.session)};const originalFetch=window.fetch.bind(window);window.fetch=(url,options)=>{if(${JSON.stringify([...metadataPaths.keys()])}.some(path=>String(url).split('?')[0]===path))qa.metadataSignals.push({path:String(url).split('?')[0],signal:options.signal});return originalFetch(url,options)};const{renderBusinessHub}=await import('/app/js/business-hub.js');qa.mount=()=>{qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:'channels',navigate:route=>qa.routes.push(route)})};qa.mount();</script></body></html>`);
    return;
  }
  if (url.pathname === '/app/js/store.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(path.join(root, 'app/js/store.js'), 'utf8')); return; }
  if (url.pathname.startsWith('/app/')) {
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(file).isFile()) throw Error(); res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' }); res.end(readFileSync(file)); }
    catch { json(404, {}); }
    return;
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const tenant = req.headers['x-phantomforce-business'];
  requests.push({ path: url.pathname, method: req.method, tenant });
  if (req.method !== 'GET' || req.headers.authorization || req.headers['x-phantomforce-session'] !== sessionId || typeof tenant !== 'string') return json(403, { ok: false });
  if (metadataPaths.has(url.pathname)) {
    if (failurePath === url.pathname) return json(503, { ok: false, code: 'PRIVATE_DIAGNOSTIC', error: 'PRIVATE-BODY-NOT-FOR-UI' });
    const fixtures = createChannelMetadataFixtures(scenario, { tenantId: tenant, now }), payload = fixtures[metadataPaths.get(url.pathname)];
    // Validate the same headers and endpoint allowlist used by the direct client fixture.
    const fetcher = createChannelMetadataGetFetcher(fixtures, { sessionId });
    const response = await fetcher(url.pathname, { method: 'GET', headers: req.headers });
    assert.deepEqual(await response.json(), payload);
    if (holdPaths.delete(url.pathname)) { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.flushHeaders(); holds.push(() => { if (!res.destroyed) res.end(JSON.stringify(payload)); }); return; }
    return json(200, payload);
  }
  if (url.pathname === '/api/business-workspaces/websites') return json(200, { ok: true, tenant_id: tenant, canManage: true, revision: 0, installations: [], limits: { installations: 20, lifetimeInstallations: 100, days: 30, dedupReceipts: 20000 }, capacity: { nonremoved: 0, lifetime: 0, remainingCreations: 100 } });
  if (url.pathname === '/api/business-workspaces/intake') return json(200, { ok: true, tenant_id: tenant, canManage: true, form: { formId, version: 1, enabled: true, title: 'Contact ' + tenant, intro: 'Synthetic private contact form.', submissionCount: 0, capacity: 1000, privacy: { text: 'Private to this workspace.' }, shareUrl: `https://app.phantomforce.online/app/intake.html?workspace=${tenant}&form=${formId}` } });
  return json(404, { ok: false });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;

function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), listeners = new Map(), errors = []; let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) listeners.get(message.method)?.(message.params); const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); } });
  return { errors, on: (name, fn) => listeners.set(name, fn), close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => reject(Error('Owned browser timeout')), 20_000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{${expression}}`, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression).catch(() => false)) return; await pause(40); } const page = await evaluate(`({ text:document.body?.innerText?.slice(0,1000), ready:document.readyState })`).catch(error => ({ error:error.message })); throw Error(`Fixture did not settle: ${expression}; runtime=${JSON.stringify(cdp?.errors)}; requests=${JSON.stringify(requests)}; page=${JSON.stringify(page)}`); }
async function settled() { await until(`document.querySelector('[data-channel-readiness]')?.getAttribute('aria-busy')==='false'&&document.querySelectorAll('[data-channel-provider]').length===8`); }
async function visit(width, tenant = 'hot-flash-docs') { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1100, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa?tenant=' + tenant }); await settled(); await until(`document.querySelector('[data-intake-settings]')&&document.querySelector('[data-website-source-settings]')?.getAttribute('aria-busy')==='false'`); }
async function capture(name) { check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), name + ' has no horizontal overflow'); check(await evaluate(`[...document.querySelectorAll('button,input,select,textarea')].every(el=>{const r=el.getBoundingClientRect();return !r.width||r.left>=0&&r.right<=innerWidth+1})`), name + ' controls fit'); const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(shot.data, 'base64')); }
async function beginDrafts() { await evaluate(`document.querySelector('[data-website-add]').click();qa.websiteForm=document.querySelector('[data-website-editor]');qa.websiteInput=qa.websiteForm.elements.label;qa.websiteInput.value='UNSAVED WEBSITE LABEL';qa.websiteInput.dispatchEvent(new Event('input',{bubbles:true}));qa.intakeForm=document.querySelector('[data-intake-settings]');qa.intakeInput=qa.intakeForm.elements.title;qa.intakeInput.value='UNSAVED INTAKE TITLE';qa.intakeInput.dispatchEvent(new Event('input',{bubbles:true}));qa.intakeInput.focus();qa.intakeInput.setSelectionRange(3,8)`); }
async function draftsIntact(focused = 'intake') { return evaluate(`document.querySelector('[data-website-editor]')===qa.websiteForm&&document.querySelector('[data-website-editor] [name=label]')===qa.websiteInput&&qa.websiteInput.value==='UNSAVED WEBSITE LABEL'&&document.querySelector('[data-intake-settings]')===qa.intakeForm&&document.querySelector('[data-intake-settings] [name=title]')===qa.intakeInput&&qa.intakeInput.value==='UNSAVED INTAKE TITLE'&&document.activeElement===qa.${focused}Input&&qa.${focused}Input.selectionStart===3&&qa.${focused}Input.selectionEnd===8`); }

try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(100); check(existsSync(portFile), 'Owned fresh browser launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  for (const [width, tenant, first] of [[320, 'hot-flash-docs', 'youtube'], [390, 'gridiron-queens', 'instagram'], [1440, 'client-chicagoshots', 'instagram'], [390, 'unknown-m18-workspace', 'gmail']]) {
    const before = sourceCount(); await visit(width, tenant);
    check(sourceCount() === before + 5, 'Actual Hub loads each metadata family once');
    check(await evaluate(`document.querySelector('[data-channel-provider]').dataset.channelProvider===${JSON.stringify(first)}`), 'Brand intent orders cards without hiding other providers');
    check(await evaluate(`document.querySelector('[data-channel-provider=facebook] .channel-readiness-badge').textContent.includes('1 readable connection; 1 needs attention')`), 'Mixed readiness has explicit attention text');
    check(await evaluate(`!document.body.textContent.includes('synthetic-mailbox@example.invalid')&&!document.body.textContent.includes('Synthetic Page A')&&!document.body.textContent.includes('Synthetic YouTube channel A')&&!document.body.textContent.includes('Verify in connections')`), 'No provider identity or static fake badge enters Channels');
    await beginDrafts(); const websiteRequests = webCount(), intakeRequests = intakeCount(), metadataRequests = sourceCount();
    holdPaths.add('/api/business-workspaces/facebook-pages');
    await evaluate(`document.querySelector('[data-channel-refresh]').click()`);
    for (let i = 0; i < 100 && !holds.length; i++) await pause(20);
    check(holds.length === 1, 'Metadata body can be held after response headers');
    await until(`document.querySelector('[data-channel-provider=gmail] .channel-readiness-badge').textContent.includes('readable')`);
    check(await draftsIntact(), 'Independent provider updates preserve exact website/intake editor nodes, drafts, focus and selection');
    holds.shift()(); await settled();
    check(await draftsIntact(), 'Completed metadata refresh preserves the sibling editor DOM and caret');
    check(webCount() === websiteRequests && intakeCount() === intakeRequests && sourceCount() === metadataRequests + 5, 'Status refresh loads only the five metadata families');
    await evaluate(`qa.websiteInput.focus();qa.websiteInput.setSelectionRange(3,8);document.querySelector('[data-channel-refresh]').click()`); await settled();
    check(await draftsIntact('website'), 'Website editor focus and selection also survive status refresh');
    await capture('channels-' + tenant + '-' + width);
  }
  check(!requests.some(value => /\/records|commerce/.test(value.path)), 'Channels never fetches unrelated business records or commerce');
  await evaluate(`document.querySelector('[data-channel-inbox]').click();document.querySelector('[data-channel-analytics]').click();document.querySelector('[data-channel-open=gmail]').click();document.querySelector('[data-channel-open=youtube]').click()`);
  check(await evaluate(`JSON.stringify(qa.routes)===JSON.stringify(['comms','analytics','settings','business-social'])`), 'Footer and provider actions open existing authorized surfaces');

  failurePath = '/api/business-workspaces/facebook-pages'; await evaluate(`document.querySelector('[data-channel-refresh]').click()`); await settled();
  check(await evaluate(`document.querySelector('[data-channel-provider=facebook]').textContent.includes('temporarily unavailable')&&!document.querySelector('[data-channel-provider=facebook]').textContent.includes('readable connection')&&document.querySelector('[data-channel-provider=instagram]').textContent.includes('readable connection')&&!document.body.textContent.includes('PRIVATE-BODY')`), 'One failure clears its old readiness while preserving other sources and fixed errors');
  check(await draftsIntact('website'), 'Failure paint preserves both existing drafts and focus'); await capture('source-error-390'); failurePath = '';

  scenario = 'limited'; await evaluate(`document.querySelector('[data-channel-refresh]').click()`); await settled();
  check(await evaluate(`document.querySelector('[data-channel-provider=facebook]').textContent.includes('1 readable connection')&&document.querySelector('[data-channel-provider=facebook]').textContent.includes('Only sources accessible to you')&&document.querySelector('[data-channel-open=facebook]').textContent==='View connections'&&!document.querySelector('[data-channel-provider=youtube]').textContent.includes('No saved connections')`), 'Shared/delegated access does not become manager authority or an empty workspace claim');
  await capture('limited-access-390');

  scenario = 'expired_pending_reconnect'; await evaluate(`document.querySelector('[data-channel-refresh]').click()`); await settled();
  check(await evaluate(`document.querySelector('[data-channel-provider=youtube]').textContent.includes('authorization requires a fresh sign-in')&&!document.querySelector('[data-channel-provider=youtube]').textContent.includes('sign-in is waiting')&&document.querySelector('[data-channel-provider=youtube]').textContent.includes('readable connection')`), 'Expired authorization needs fresh sign-in while the installed source stays separate');
  scenario = 'healthy_attention'; await evaluate(`document.querySelector('[data-channel-refresh]').click()`); await settled();
  const beforeEvent = sourceCount();
  await evaluate(`window.dispatchEvent(new CustomEvent('pf:social-connection-change',{detail:{tenant_id:qa.tenant,platform:'tiktok'}}))`); await pause(80);
  check(await evaluate(`document.querySelector('[data-channel-provider=tiktok] .channel-readiness-badge').textContent==='Not checked'&&document.querySelector('[data-channel-provider=instagram]').textContent.includes('readable connection')`), 'Known local generic change clears only the scoped provider');
  check(sourceCount() === beforeEvent, 'Local change does not automatically poll or sync');
  holdPaths.add('/phantom-ai/ops/social-analytics/status'); await evaluate(`document.querySelector('[data-channel-refresh]').click()`); for (let i = 0; i < 100 && !holds.length; i++) await pause(20);
  await evaluate(`window.dispatchEvent(new CustomEvent('pf:social-connection-change',{detail:{tenant_id:qa.tenant,platform:'tiktok'}}))`); holds.shift()(); await settled();
  check(await evaluate(`document.querySelector('[data-channel-provider=tiktok] .channel-readiness-badge').textContent==='Not checked'&&document.querySelector('[data-channel-provider=pinterest]').textContent.includes('Saved authorization')`), 'Held pre-change response cannot resurrect that old authorization badge');

  holdPaths.add('/api/business-workspaces/instagram'); await evaluate(`document.querySelector('[data-channel-refresh]').click()`); for (let i = 0; i < 100 && !holds.length; i++) await pause(20);
  scenario = 'manager_empty'; await evaluate(`qa.heldSignal=qa.metadataSignals.filter(value=>value.path==='/api/business-workspaces/instagram').at(-1).signal;window.dispatchEvent(new Event('pf:business-switch-start'));qa.switchTenant('hot-flash-docs');qa.mount()`); holds.shift()(); await settled();
  check(await evaluate(`qa.heldSignal.aborted&&document.querySelector('[data-business-hub]').dataset.businessHub==='hot-flash-docs'&&document.querySelector('[data-channel-provider=instagram]').textContent.includes('No saved connections reported')`), 'Switch aborts all captured metadata and late old responses cannot paint the new workspace');
  check(await evaluate(`document.querySelector('[data-channel-provider=instagram]').textContent.includes('Counts reflect visible connections.')&&!document.querySelector('[data-channel-provider=instagram]').textContent.includes('Connection inventory not verified')`), 'A valid empty returned list is reported honestly without implying an inventory failure');
  await evaluate(`qa.hubNode=document.querySelector('[data-business-hub]');window.dispatchEvent(new Event('pf:business-switch-start'));window.dispatchEvent(new Event('pf:business-switch-failed'))`); await settled(); await until(`document.querySelector('[data-intake-settings]')&&document.querySelector('[data-website-source-settings]')`);
  check(await evaluate(`document.querySelector('[data-business-hub]')===qa.hubNode&&document.querySelector('[data-channel-readiness]')&&document.querySelector('[data-intake-settings]')&&document.querySelector('[data-website-source-settings]')`), 'Failed switch restores all cleared child controllers without repainting the Hub');

  holdPaths.add('/api/business-workspaces/mailboxes'); await evaluate(`document.querySelector('[data-channel-refresh]').click()`); for (let i = 0; i < 100 && !holds.length; i++) await pause(20);
  await evaluate(`qa.detachedRefresh=document.querySelector('[data-channel-refresh]');qa.disposeSignal=qa.metadataSignals.filter(value=>value.path==='/api/business-workspaces/mailboxes').at(-1).signal;qa.controller.dispose()`); holds.shift()(); await pause(60); const beforeDetached = requests.length;
  check(await evaluate(`!document.querySelector('[data-channel-readiness]')&&qa.disposeSignal.aborted`), 'Hub disposal clears the readiness panel and aborts its private requests');
  await evaluate(`qa.detachedRefresh.click()`); await pause(60); check(requests.length === beforeDetached, 'Detached controller actions cannot issue new requests');
  check(requests.every(value => value.method === 'GET'), 'All integration requests are metadata GETs; no activity sync or mutations');
  check(blocked.length === 0, 'No external website/provider requests occur'); check(cdp.errors.length === 0, 'No browser execution errors');
  console.log(JSON.stringify({ ok: true, suite: 'channel-readiness-browser', checks, artifacts, actualHub: true, actualWebsite: true, actualIntake: true, providerCalls: 0 }));
} catch (error) {
  if (cdp) try { writeFileSync(path.join(artifacts, 'failure.json'), JSON.stringify(await evaluate(`({text:document.body.textContent,tenant:qa?.tenant})`), null, 2)); const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, 'failure.png'), Buffer.from(shot.data, 'base64')); } catch {}
  throw error;
} finally { cdp?.close(); browser?.kill(); server.close(); }
