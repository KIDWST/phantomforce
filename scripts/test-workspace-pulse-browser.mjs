import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNEL_METADATA_DEFAULTS, createChannelMetadataFixtures, createChannelMetadataGetFetcher } from './fixtures/channel-readiness-metadata.mjs';
import { currentAppBuild } from './test-app-build.mjs';

// Actual Overview, daily metadata panel and record editor. Synthetic API only.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp/workspace-pulse-browser', new Date().toISOString().replace(/[:.]/g, '-'));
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
let scenario = 'manager_empty', failurePath = '', browser, cdp, origin, checks = 0;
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
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/workspace-pulse.css"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style></head><body><main id="mount"></main><script type="module">window.qa={tenant:${JSON.stringify(tenant)},token:'',session:${JSON.stringify(sessionId)},routes:[],metadataSignals:[]};const core=await import('/app/js/store.js?v=${currentAppBuild}');const identity=core.databaseSessionFromLogin({session:{id:qa.session,label:'Synthetic workspace owner',orgId:qa.tenant,orgRole:'owner'},token:''});core.ctx.session=identity;core.session.set(identity);qa.core=core;qa.switchTenant=id=>{qa.tenant=id;core.ctx.session.orgId=id;core.session.set(core.ctx.session)};const originalFetch=window.fetch.bind(window);window.fetch=(url,options)=>{if(${JSON.stringify([...metadataPaths.keys()])}.some(path=>String(url).split('?')[0]===path))qa.metadataSignals.push({path:String(url).split('?')[0],signal:options.signal});return originalFetch(url,options)};const{renderBusinessHub}=await import('/app/js/business-hub.js');qa.mount=()=>{qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:qa.section||'overview',initialChannelFocus:qa.focus||'',isConnectionFocusCurrent:()=>qa.currentFocus!==false,navigate:route=>qa.routes.push(route),onOpenConnection:provider=>qa.routes.push('provider:'+provider)})};qa.mount();</script></body></html>`);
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
  if (url.pathname === '/api/business-workspaces/records') return json(200, {ok:true,tenant_id:tenant,canManage:true,records:[]});
  if (url.pathname === '/api/business-workspaces/custom-records/summary') return json(200, {ok:true,tenant_id:tenant,types:[],recent:[],updatedAt:new Date(now).toISOString()});
  if (url.pathname === '/api/business-workspaces/websites' && failurePath === url.pathname) return json(503, {ok:false});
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
async function until(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression).catch(() => false)) return; await pause(40); } throw Error('Fixture did not settle: ' + expression); }
async function settled() { await until(`document.querySelector('[data-workspace-pulse]')?.getAttribute('aria-busy')==='false'&&document.querySelector('[data-business-hub]')?.getAttribute('aria-busy')==='false'`); }
async function visit(width, tenant = 'hot-flash-docs') { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1100, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa?tenant=' + tenant }); await settled(); }
async function capture(name) { check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), name + ' has no horizontal overflow'); check(await evaluate(`[...document.querySelectorAll('button,input,select,textarea')].every(el=>{const r=el.getBoundingClientRect();return !r.width||r.left>=0&&r.right<=innerWidth+1})`), name + ' controls fit'); const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(shot.data, 'base64')); }

try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(100); check(existsSync(portFile), 'Owned fresh browser launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });

  for (const [width, tenant, first] of [[320,'hot-flash-docs','youtube'],[390,'gridiron-queens','instagram'],[1440,'client-chicagoshots','instagram']]) {
    scenario='manager_empty'; failurePath=''; const before=sourceCount(), beforeWeb=webCount(); await visit(width,tenant);
    check(sourceCount()===before+5 && webCount()===beforeWeb+1,'Actual Overview loads each metadata family and website only once');
    check(await evaluate(`document.querySelector('[data-pulse-action]').textContent.includes('Open connection setup')`),'Empty intended source has actionable setup');
    await evaluate(`document.querySelector('[data-pulse-action]').click()`);
    check(await evaluate(`qa.routes.at(-1)==='provider:${first}'`),'First action uses brand intent and explicit provider navigation');
    check(await evaluate(`document.querySelector('.business-metrics').compareDocumentPosition(document.querySelector('[data-workspace-pulse]'))&Node.DOCUMENT_POSITION_FOLLOWING`),'Actual work counts precede the secondary decision/status rail');
    check(await evaluate(`!document.body.textContent.includes('synthetic-mailbox@example.invalid')&&!document.body.textContent.includes('Synthetic Page A')&&!document.body.textContent.includes('PRIVATE-BODY-NOT-FOR-UI')`),'Overview excludes account identities and private diagnostics');
    await capture(tenant+'-'+width);
    const requestCount=requests.length;
    await evaluate(`qa.pulse=document.querySelector('[data-workspace-pulse]');document.querySelector('.business-focus [data-business-focus=overdue]').click()`);
    await pause(80);
    check(await evaluate(`qa.pulse===document.querySelector('[data-workspace-pulse]')`),'Work focus preserves the exact daily panel');
    check(requests.length===requestCount,'Work filtering does not refetch setup or account metadata');
    await evaluate(`document.querySelector('[data-new-business-work]').click();qa.form=document.querySelector('[data-business-editor]');qa.title=qa.form.elements.title;qa.title.value='UNSAVED EPISODE OR COVERAGE';qa.title.focus();qa.title.setSelectionRange(2,7);document.querySelector('[data-pulse-refresh]').click()`);
    await settled();
    check(await evaluate(`document.querySelector('[data-business-editor]')===qa.form&&qa.title.value==='UNSAVED EPISODE OR COVERAGE'&&document.activeElement===qa.title&&qa.title.selectionStart===2&&qa.title.selectionEnd===7`),'Status refresh retains actual record editor node, unsaved draft, caret and focus');
    for (const [selector,route] of [['[data-pulse-inbox]','comms'],['[data-pulse-analytics]','analytics'],['[data-pulse-channels]','business-channels'],['[data-pulse-source=website]','business-channels']]) {
      await evaluate(`document.querySelector('${selector}').click()`);
      check(await evaluate(`qa.routes.at(-1)===${JSON.stringify(route)}`),'Daily action navigates to '+route+' without side effects');
    }
  }
  scenario='healthy_attention'; await visit(1440,'unknown-pulse-workspace');
  check(await evaluate(`document.querySelector('[data-pulse-next]').textContent.includes('YouTube needs attention')`),'Existing attention wins over new setup');
  failurePath='/api/business-workspaces/youtube'; await evaluate(`document.querySelector('[data-pulse-refresh]').click()`); await settled();
  check(await evaluate(`document.querySelector('[data-pulse-next]').textContent.includes('Facebook Pages needs attention')`),'One failed source does not erase healthy attention evidence');
  scenario='manager_empty'; failurePath='/api/business-workspaces/websites'; await visit(390,'hot-flash-docs');
  check(await evaluate(`document.querySelector('[data-pulse-source=website]').textContent.includes('Website setup unavailable')`),'Website error never becomes a measured empty installation');
  failurePath=''; scenario='member_empty'; await visit(390,'hot-flash-docs');
  check(await evaluate(`!document.querySelector('[data-pulse-action]').textContent.includes('Open connection setup')`),'Member view does not promise a connection action');
  scenario='manager_empty'; await visit(390,'hot-flash-docs');
  holdPaths.add('/api/business-workspaces/instagram'); await evaluate(`document.querySelector('[data-pulse-refresh]').click()`);
  for(let i=0;i<100&&!holds.length;i++)await pause(20); check(holds.length===1,'Metadata can be held after response headers');
  await evaluate(`qa.heldSignal=qa.metadataSignals.filter(v=>v.path==='/api/business-workspaces/instagram').at(-1).signal;qa.stale=document.querySelector('[data-pulse-inbox]');window.dispatchEvent(new Event('pf:business-switch-start'));qa.switchTenant('gridiron-queens');qa.mount()`);
  holds.shift()(); await settled();
  check(await evaluate(`qa.heldSignal.aborted&&document.querySelector('[data-business-hub]').dataset.businessHub==='gridiron-queens'`),'Workspace switch aborts old request and fences late responses');
  const beforeStale=requests.length; await evaluate(`qa.stale.click()`); await pause(50);
  check(requests.length===beforeStale,'Detached navigation makes no requests');
  check(await evaluate(`qa.routes.at(-1)!=='comms'`),'Detached old workspace action cannot navigate the new workspace');
  await evaluate(`qa.hub=document.querySelector('[data-business-hub]');window.dispatchEvent(new Event('pf:business-switch-start'));window.dispatchEvent(new Event('pf:business-switch-failed'))`); await settled();
  check(await evaluate(`qa.hub===document.querySelector('[data-business-hub]')&&!!document.querySelector('[data-workspace-pulse]')`),'Failed switch restores cleared daily controller without replacing Hub');
  await evaluate(`document.querySelector('[data-pulse-refresh]').focus()`); await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await settled();
  check(await evaluate(`document.activeElement.matches('[data-pulse-refresh]')`),'Keyboard refresh retains focus');
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  check(await evaluate(`getComputedStyle(document.querySelector('.workspace-pulse-source')).transitionDuration==='0s'`),'Reduced motion removes source transitions');
  await evaluate(`qa.section='channels';qa.focus='website';qa.mount()`);
  await until(`document.querySelector('[data-website-source-settings]')?.getAttribute('aria-busy')==='false'`);
  check(await evaluate(`document.activeElement===document.querySelector('[data-website-source-mount]')&&document.activeElement.getAttribute('aria-label')==='Website setup'`),'Explicit website handoff focuses the stable Website setup region after settings load');
  await evaluate(`qa.currentFocus=false;qa.mount()`);
  await until(`document.querySelector('[data-website-source-settings]')?.getAttribute('aria-busy')==='false'`);
  check(await evaluate(`document.activeElement!==document.querySelector('[data-website-source-mount]')`),'Expired website handoff cannot move focus');
  await evaluate(`qa.section='overview';qa.focus='';qa.currentFocus=true;qa.mount()`); await settled();
  holdPaths.add('/api/business-workspaces/mailboxes'); await evaluate(`document.querySelector('[data-pulse-refresh]').click()`); for(let i=0;i<100&&!holds.length;i++)await pause(20);
  await evaluate(`qa.disposeSignal=qa.metadataSignals.filter(v=>v.path==='/api/business-workspaces/mailboxes').at(-1).signal;qa.controller.dispose()`); holds.shift()(); await pause(70);
  check(await evaluate(`qa.disposeSignal.aborted&&!document.querySelector('[data-workspace-pulse]')`),'Hub disposal aborts and clears daily metadata');
  check(requests.every(v=>v.method==='GET'),'All Overview requests are metadata GETs, without sync or mutation');
  check(blocked.length===0,'No external provider or website requests'); check(cdp.errors.length===0,'No browser execution errors');
  console.log(JSON.stringify({ok:true,suite:'workspace-pulse-browser',checks,artifacts,actualHub:true,providerCalls:0}));
} catch(error) {
  if(cdp)try{writeFileSync(path.join(artifacts,'failure.json'),JSON.stringify(await evaluate(`({text:document.body.textContent,tenant:qa?.tenant})`),null,2));const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});writeFileSync(path.join(artifacts,'failure.png'),Buffer.from(shot.data,'base64'));}catch{}
  throw error;
} finally { cdp?.close();browser?.kill();server.close(); }
