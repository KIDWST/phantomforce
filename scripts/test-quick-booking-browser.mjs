import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookingFixture, tenant } from './test-quick-booking-client.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp/quick-booking-browser', new Date().toISOString().replace(/[:.]/g, '-')); mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].filter(Boolean).find(existsSync); assert.ok(chrome);
let dto = bookingFixture(), held = false, finish = null, browser, cdp, origin, checks = 0;
const calls = [], blocked = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition, name) => { assert.ok(condition, name); checks++; };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, value) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa-hub') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style><main id="mount"></main><script type="module">window.qa={tenant:'${tenant}',identity:'owner',session:'synthetic',role:'owner'};const{renderBusinessHub}=await import('/app/js/business-hub.js');qa.mount=()=>qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:${JSON.stringify(url.searchParams.get('section') || 'bookings')}});qa.mount();</script>`); return;
  }
  if (url.pathname === '/app/js/store.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(`export const currentWs=()=>qa.tenant;export const ctx={get session(){return{database:true,sessionId:qa.session,userId:qa.identity,orgRole:qa.role}}};export const session={token:()=>''};export const store={state:{businessWorkItems:[]}};export const uid=()=> 'synthetic-id';export const pushActivity=()=>{};`); return; }
  if (url.pathname === '/qa') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style><main class="business-hub" id="mount"></main><script type="module">import{renderQuickBooking}from'/app/js/quick-booking.js';window.qa={tenant:'${tenant}',identity:'owner',session:'synthetic',closed:0,opened:0};qa.events=new EventTarget;qa.events.location=location;qa.events.confirm=()=>true;qa.events.open=()=>{qa.opened++;return qa.popup={location:{href:''},close(){qa.closed++}}};qa.mount=()=>qa.controller=renderQuickBooking(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>'',getSessionId:()=>qa.session,getIdentity:()=>qa.identity,eventTarget:qa.events});qa.mount();qa.message=(origin,state,source=qa.popup)=>{const e=new Event('message');Object.defineProperties(e,{origin:{value:origin},source:{value:source},data:{value:{protocol:'phantomforce.gmail-oauth.v1',type:'authorization_response',state,code:'synthetic-code'}}});qa.events.dispatchEvent(e)};</script>`); return;
  }
  if (url.pathname.startsWith('/app/') && /\.(?:js|css|woff2?|png|webp|svg)$/u.test(url.pathname)) {
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(path.resolve(root, 'app') + path.sep) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' }); res.end(readFileSync(file)); return;
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (url.pathname === '/api/business-workspaces/records') return json(200, { ok: true, tenant_id: tenant, canManage: true, records: [{ id: 'existing-shoot', businessId: tenant, version: 1, title: 'Existing dated shoot plan', kind: 'shoot', status: 'scheduled', due: '2026-12-11', customer: 'Synthetic team', metadata: {} }] });
  if (!url.pathname.startsWith('/api/business-workspaces/quick-booking')) return json(404, { ok: false });
  const body = req.method === 'POST' ? JSON.parse(await new Promise(resolve => { let text = ''; req.on('data', chunk => text += chunk); req.on('end', () => resolve(text)); })) : null;
  calls.push({ path: url.pathname, method: req.method, body, tenant: req.headers['x-phantomforce-business'] });
  if (req.headers['x-phantomforce-business'] !== tenant || req.headers['x-phantomforce-session'] !== 'synthetic') return json(403, { ok: false });
  if (req.method === 'GET') { if (held) { held = false; const copy = structuredClone(dto); res.writeHead(200, { 'content-type': 'application/json' }); res.flushHeaders(); finish = () => { if (!res.destroyed) res.end(JSON.stringify(copy)); }; return; } return json(200, dto); }
  if (url.pathname.endsWith('/start')) { dto.version++; return json(200, { ok: true, tenant_id: tenant, version: dto.version, attemptId: 'synthetic-attempt', state: 'synthetic-state', expiresAt: Date.now() + 600000, authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic-state&redirect_uri=' + encodeURIComponent('https://app.phantomforce.online/app/google-mailbox-callback.html') }); }
  if (url.pathname.endsWith('/complete')) { dto.version++; dto.state = 'connected'; dto.connection = { email: 'synthetic-owner@example.invalid' }; return json(200, dto); }
  if (url.pathname.endsWith('/settings')) { if (body.expectedVersion !== dto.version) return json(409, { ok: false }); const { expectedVersion, ...settings } = body; dto.settings = settings; dto.version++; dto.state = settings.enabled ? 'enabled' : 'connected'; return json(200, dto); }
  return json(200, dto);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), listeners = new Map(), errors = []; let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) listeners.get(message.method)?.(message.params); const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); } });
  return { errors, on: (name, fn) => listeners.set(name, fn), close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => reject(Error('Owned browser timeout')), 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{${expression}}`, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let i = 0; i < 150; i++) { if (await evaluate(expression).catch(() => false)) return; await pause(40); } throw Error('Fixture did not settle: ' + expression); }
async function settled() { await until(`document.querySelector('[data-quick-booking]')?.getAttribute('aria-busy')==='false'`); }
async function visit(width) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1100, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa' }); await settled(); }
async function capture(name) { check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), name + ' fits width'); const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(shot.data, 'base64')); }
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(100); check(existsSync(portFile), 'Owned hidden fixture launched');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  for (const width of [320,390,1440]) {
    dto = bookingFixture(); const before = calls.length; await visit(width);
    check(calls.length === before + 1 && calls.at(-1).method === 'GET', 'Opening requested list performs one GET');
    check(await evaluate(`document.body.textContent.includes('Request · needs confirmation')&&document.body.textContent.includes('America/Chicago')&&!document.body.textContent.includes('Google Calendar receipt recorded')`), 'Requested time never pretends confirmed');
    check(await evaluate(`!document.querySelector('[data-qb-settings]').open&&!document.querySelector('[data-qb-connect]')`), 'Unconfigured setup stays progressive without fake connect');
    await evaluate(`document.querySelector('.qb-appointment details').open=true`);
    check(await evaluate(`document.querySelector('.qb-message').textContent.includes('<img')&&!document.querySelector('.qb-message img')&&document.body.textContent.includes('Sports or athlete')`), 'Private context safely escaped and useful');
    await capture('requested-'+width);
  }
  dto = bookingFixture('confirmed'); dto.setup.configured = true; dto.state = 'connected'; dto.connection = { email: 'synthetic-owner@example.invalid' }; dto.calendars = [{ id: 'owned-calendar', name: 'ChicagoShots consultations', timezone: 'America/Chicago', accessRole: 'owner' }]; dto.settings.calendarId = 'owned-calendar';
  await visit(390); await evaluate(`document.querySelector('[data-qb-settings]').open=true`); await capture('availability-390');
  check(await evaluate(`document.querySelectorAll('[data-qb-window]').length===2&&!!document.querySelector('.qb-appointment a[target=_blank]')`), 'Both same-day windows and verified event receipt retained');
  await evaluate(`document.querySelector('[name=durationMinutes]').value='30';document.querySelector('[name=durationMinutes]').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-qb-form]').requestSubmit()`); await settled();
  check(calls.at(-1).path.endsWith('/settings') && calls.at(-1).body.weekly.length === 2 && calls.at(-1).body.expectedVersion === 3 && dto.settings.durationMinutes === 30, 'Actual form saves exact version and both windows');
  await evaluate(`qa.field=document.querySelector('[name=timezone]');qa.field.value='America/New_York';qa.field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-qb-refresh]').click()`); await settled();
  check(await evaluate(`document.querySelector('[name=timezone]').value==='America/New_York'`), 'Refresh preserves edited availability draft');
  dto = bookingFixture(); dto.setup.configured = true; dto.state = 'disconnected'; await visit(390); await evaluate(`document.querySelector('[data-qb-settings]').open=true;document.querySelector('[data-qb-connect]').click()`); await settled();
  check(await evaluate(`qa.opened===1&&qa.popup.location.href.startsWith('https://accounts.google.com/o/oauth2/v2/auth')`), 'Only explicit owner action starts synthetic Google popup');
  const beforeComplete = calls.filter(call => call.path.endsWith('/complete')).length;
  await evaluate(`qa.message('https://foreign.invalid','synthetic-state');qa.message(location.origin,'synthetic-state');qa.message('https://app.phantomforce.online','wrong-state');qa.message('https://app.phantomforce.online','synthetic-state',{})`); await pause(70);
  check(calls.filter(call => call.path.endsWith('/complete')).length === beforeComplete, 'Foreign origin, source and state cannot finish consent');
  await evaluate(`qa.message('https://app.phantomforce.online','synthetic-state')`); await settled();
  check(calls.at(-1).path.endsWith('/complete') && calls.at(-1).body.attemptId === 'synthetic-attempt' && calls.at(-1).body.state === 'synthetic-state', 'Exact popup handoff completes original native attempt');
  await evaluate(`qa.message('https://app.phantomforce.online','synthetic-state')`); await pause(60); check(calls.filter(call => call.path.endsWith('/complete')).length === beforeComplete + 1, 'Callback consumed once');
  dto = bookingFixture(); dto.canManage = false; dto.setup.configured = true; await visit(390); await evaluate(`document.querySelector('[data-qb-settings]').open=true`);
  check(await evaluate(`!document.querySelector('[data-qb-connect]')&&!document.querySelector('[data-qb-form]')&&document.body.textContent.includes('Your current role can view bookings')`), 'Viewer sees actual requests without setup mutations');
  dto = bookingFixture(); await visit(390); held = true; await evaluate(`document.querySelector('[data-qb-refresh]').click()`); for (let i=0;i<100&&!finish;i++) await pause(20);
  await evaluate(`qa.identity='another-login';qa.events.dispatchEvent(new Event('pf:session-change'))`); finish(); finish = null; await pause(80);
  check(await evaluate(`!document.querySelector('[data-quick-booking]')`), 'Sign-in change clears private rows and discards late response');
  dto = bookingFixture();
  for (const section of ['calendar','bookings']) {
    await cdp.send('Page.navigate', { url: origin + '/qa-hub?section=' + section }); await settled(); await until(`document.querySelector('[data-business-hub]')?.getAttribute('aria-busy')==='false'`);
    check(await evaluate(`document.body.textContent.includes('Existing dated shoot plan')&&document.body.textContent.includes('Request · needs confirmation')`), 'Actual ' + section + ' preserves shoot plans beside consultation requests');
    const before = calls.length;
    await evaluate(`qa.panel=document.querySelector('[data-quick-booking]');const input=document.querySelector('[data-business-search]');if(input){input.value='Existing';input.dispatchEvent(new Event('input',{bubbles:true}))}`); await pause(40);
    check(await evaluate(`qa.panel===document.querySelector('[data-quick-booking]')`) && calls.length === before, 'Actual Hub repaint retains consultation controller without another fetch');
    await evaluate(`window.dispatchEvent(new Event('pf:business-switch-start'));window.dispatchEvent(new Event('pf:business-switch-failed'))`); await settled();
    check(await evaluate(`!!document.querySelector('[data-quick-booking]')&&document.body.textContent.includes('Existing dated shoot plan')`), 'Failed switch remounts cleared consultation panel and retains shoot plans');
    await capture('hub-'+section+'-390');
  }
  check(blocked.length === 0 && cdp.errors.length === 0, 'No external requests or execution errors');
  console.log(JSON.stringify({ ok: true, checks, artifacts, syntheticOnly: true, realEvents: 0, providerRequests: 0 }));
} catch (error) { if (cdp) try { const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, 'failure.png'), Buffer.from(shot.data, 'base64')); } catch {} throw error; }
finally { cdp?.close(); browser?.kill(); server.close(); }
