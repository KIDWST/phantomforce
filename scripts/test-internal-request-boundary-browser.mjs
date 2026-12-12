// Actual Hub and request modules; fresh hidden Chrome and synthetic loopback only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectFixture, projectDetailFixture, tenant, submissionId } from './test-project-booking-client.mjs';
import { bookingFixture } from './test-quick-booking-client.mjs';
import { intelligenceFixture, pricingFixture, quoteFixture, quoteListFixture } from './test-project-review-client.mjs';
import { calendarFixture, reservationFixture } from './test-project-calendar-client.mjs';
import { internalWorkspaceRoute, businessNavigation, businessCanOpenRoute } from '../app/js/business-profiles.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(repo, 'tmp/internal-request-boundary', new Date().toISOString().replace(/[:.]/gu, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert(chrome, 'A fixture-owned Chrome/Chromium executable is required');
const source = { submissionId, revision: 1, formId: 'F'.repeat(43), formVersion: 1, formDigest: 'a'.repeat(64), contentHash: 'b'.repeat(64) };
const plan = {
  id: '22222222-2222-4222-8222-222222222222', tenantId: tenant, businessId: tenant, ws: tenant,
  version: 3, kind: 'project', status: 'briefing', title: 'EXACT linked production plan', customer: 'Synthetic client',
  due: '', notes: 'Owner-edited saved production plan.', metadata: {}, createdAt: '2026-12-07T17:00:00.000Z', updatedAt: '2026-12-08T17:00:00.000Z',
  projectRequestSource: { submissionId, formId: source.formId, formVersion: source.formVersion, formDigest: source.formDigest, contentHash: source.contentHash },
};
const unrelated = { ...plan, id: '11111111-1111-4111-8111-111111111111', title: 'Unrelated first plan', projectRequestSource: undefined };
const shoot = { ...unrelated, id: '33333333-3333-4333-8333-333333333333', kind: 'shoot', title: 'Existing dated shoot plan', status: 'scheduled', due: new Date().toISOString().slice(0,7)+'-18' };
const apiCalls = [], blocked = [], results = [];
const readOnly = call => call.method === 'GET' ||
  (call.method === 'POST' && call.path === '/api/business-workspaces/project-calendar/events');
let origin, browser, cdp, checks = 0, mode = 'good', held = null;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function check(value, name) { assert(value, name); checks++; results.push(name); }
const stub = `export const ctx={session:{database:true,sessionId:'synthetic-session',userId:'synthetic-owner',orgRole:'owner'}};
export const currentWs=()=>qa.tenant;export const session={token:()=>qa.token};
export const store={state:{media:[],businessWorkItems:[]}};export const uid=()=> 'synthetic';export const pushActivity=()=>{};`;

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    const json = (status, value) => { if (!res.destroyed) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.end(JSON.stringify(value)); } };
    if (url.pathname === '/qa') {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Synthetic internal-request boundary fixture</title>
<link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css">
<link rel="stylesheet" href="/app/workspace-pulse.css"><link rel="stylesheet" href="/app/incoming-project-requests.css">
<style>body{display:block!important;background:#101722;height:auto!important;overflow:auto!important}main{max-width:1400px;margin:auto;padding:12px;box-sizing:border-box;min-width:0}</style>
<main id="mount"></main><script type="module">
import {renderBusinessHub} from '/app/js/business-hub.js';import {ctx} from '/app/js/store.js';
window.qa={tenant:${JSON.stringify(tenant)},token:'synthetic',section:${JSON.stringify(url.searchParams.get('section') || 'bookings')},routes:[],notices:[],ctx,
mount(){qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:qa.section,navigate:r=>qa.routes.push(r),notify:(_t,m)=>qa.notices.push(m)})}};qa.mount();</script>`);
      return;
    }
    if (url.pathname === '/app/js/store.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(stub); return; }
    if (url.pathname.startsWith('/app/')) {
      const file = path.resolve(repo, '.' + decodeURIComponent(url.pathname));
      if (!file.startsWith(path.join(repo, 'app') + path.sep) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/css' }); res.end(readFileSync(file)); return;
    }
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    // This is an owned HTTP server, never the static gateway or recoverAdminApi.
    if (url.pathname === '/health') return json(200, { ok: true, service: 'synthetic-internal-request-fixture-only' });
    if (!url.pathname.startsWith('/api/')) return json(404, { ok: false });
    let text = ''; for await (const chunk of req) { text += chunk; assert(text.length <= 1024 * 1024, 'Fixture request bound'); }
    const body = text ? JSON.parse(text) : null;
    apiCalls.push({ path: url.pathname, method: req.method, query: url.search, body, business: req.headers['x-phantomforce-business'], session: req.headers['x-phantomforce-session'] });
    if (req.headers['x-phantomforce-business'] !== tenant || req.headers['x-phantomforce-session'] !== 'synthetic-session' || req.headers.authorization !== 'Bearer synthetic') return json(403, { ok: false });
    if (url.pathname === '/api/business-workspaces/records') return json(200, { ok: true, tenant_id: tenant, canManage: true, records: [unrelated, plan, shoot] });
    if (url.pathname.startsWith('/api/business-workspaces/project-booking')) {
      if (mode === 'deny401' || mode === 'deny403') {
        res.writeHead(mode === 'deny401' ? 401 : 403, { 'content-type': 'text/html', 'cache-control': 'private, no-store' }); res.flushHeaders();
        held = () => { if (!res.destroyed) res.end('<html>SYNTHETIC DENIED BODY</html>'); }; return;
      }
      const value = url.pathname.endsWith('/' + submissionId) ? projectDetailFixture() : projectFixture();
      if (mode === 'held-list' && url.pathname === '/api/business-workspaces/project-booking/submissions') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); res.flushHeaders();
        held = () => { if (!res.destroyed) res.end(JSON.stringify(value)); }; return;
      }
      assert.equal(req.method, 'GET', 'Internal fixture never accepts client-form mutations');
      return json(200, value);
    }
    if (url.pathname.startsWith('/api/business-workspaces/project-handoff')) return json(200, { ok: true, tenant_id: tenant, canManage: true, source, plan, created: false, externalActions: false });
    if (url.pathname.startsWith('/api/business-workspaces/project-intelligence')) return json(200, intelligenceFixture(true));
    if (url.pathname.startsWith('/api/business-workspaces/project-pricing')) return json(200, url.pathname.endsWith('/quotes') ? quoteListFixture([quoteFixture()]) : pricingFixture(true));
    if (url.pathname === '/api/business-workspaces/project-calendar/events') {
      const view = calendarFixture();
      const calendar = view.calendars[0];
      const firstDay = body.from.slice(0, 10);
      const nextDay = new Date(Date.parse(firstDay) + 86400000).toISOString().slice(0, 10);
      return json(200, { ...view, eventFeed: { calendarId: calendar.id, calendarName: calendar.name,
        timezone: calendar.timezone, from: body.from, to: body.to, observedAt: new Date().toISOString(),
        events: [{ id: 'synthetic-google-event', title: 'Synthetic Google event', allDay: true,
          start: firstDay, end: nextDay, etag: '"v1"' }], limit: 500, truncated: false } });
    }
    if (url.pathname.startsWith('/api/business-workspaces/project-calendar')) return json(200, calendarFixture('ready', [reservationFixture()]));
    if (url.pathname.startsWith('/api/business-workspaces/quick-booking')) return json(200, bookingFixture());
    return json(503, { ok: false, error: 'synthetic_fixture_unavailable' });
  } catch (error) {
    writeFileSync(path.join(artifacts, 'fixture-error.txt'), String(error?.stack || error));
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    if (!res.destroyed) res.end(JSON.stringify({ ok: false, error: 'synthetic_fixture_error' }));
  }
});

function connect(url) {
  const socket = new WebSocket(url), pending = new Map(), listeners = new Map(), errors = [];
  let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method) listeners.get(message.method)?.(message.params);
    const call = pending.get(message.id);
    if (call) { pending.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); }
  });
  return { errors, on: (name, fn) => listeners.set(name, fn), close: () => socket.close(), async send(method, params = {}) {
    await opened;
    return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Owned browser timeout: ' + method)); }, 20000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  } };
}
async function evaluate(expression) {
  const value = await cdp.send('Runtime.evaluate', { expression: '{' + expression + '}', returnByValue: true, awaitPromise: true });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
  return value.result?.value;
}
async function until(expression) {
  for (let index = 0; index < 150; index++) { if (await evaluate(expression).catch(() => false)) return; await pause(40); }
  throw Error('Fixture did not settle: ' + expression);
}
async function visit(section, width) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1100, deviceScaleFactor: 1, mobile: width < 500 });
  await cdp.send('Page.navigate', { url: origin + '/qa?section=' + section });
  await until('document.querySelector("[data-business-hub]")?.getAttribute("aria-busy")==="false"');
}
async function capture(name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(shot.data, 'base64'));
}
const forbidden = [
  '[data-pb-customize]', '[data-pb-editor]', '[data-pb-preview]', '[data-pb-form]', '[data-pb-add]', '[data-pb-action]',
  '[data-intake-create]', '[data-intake-settings]', '[data-intake-share]', '[data-intake-copy]',
  '[data-pc-application]', '[data-pc-connect]', '[data-pc-complete]', '[data-pc-calendar-form]', '[data-pc-calendars]', '[data-pc-settings]', '[data-pc-connection]',
  '[data-pc-form]', '[data-price-settings]', '[data-price-form]', '[data-price-editor]', '[data-price-approve]', '[data-price-action]', '[data-price-quote-form]',
].join(',');
const calendarConnectionSelectors = new Set(['[data-pc-application]','[data-pc-connect]','[data-pc-complete]','[data-pc-calendar-form]','[data-pc-calendars]','[data-pc-settings]','[data-pc-connection]']);
const calendarForbidden = forbidden.split(',').filter(selector=>!calendarConnectionSelectors.has(selector)).join(',');

try {
  for (const workspace of ['client-chicagoshots', 'chicagoshots']) check(internalWorkspaceRoute('bookings', workspace) === 'business-bookings', 'Legacy booking shortcut opens ChicagoShots internal requests: ' + workspace);
  for (const workspace of ['phantomforce', 'phantomforce-internal', 'hot-flash-docs', 'gridiron-queens']) check(internalWorkspaceRoute('bookings', workspace) === 'comms', 'Legacy booking shortcut opens the permitted internal Inbox destination: ' + workspace);
  for (const route of ['business-bookings', 'business-calendar', 'business-projects', 'comms', 'analytics']) check(internalWorkspaceRoute(route, tenant) === route, 'Current internal route identity stays stable: ' + route);
  for (const workspace of [tenant, 'phantomforce', 'hot-flash-docs', 'gridiron-queens']) {
    check(!businessCanOpenRoute(workspace, 'bookings'), 'The original client-booking surface cannot be opened directly: ' + workspace);
    for (const operator of [false, true]) check(!businessNavigation(workspace, [{ id: 'bookings', label: 'Old client booking', ws: 'bookings' }, { id: 'comms', label: 'Inbox', ws: 'comms' }], { operator }).some(item => item.id === 'bookings'), 'Shared registry filters the removed client-booking entry: ' + workspace + ' ' + operator);
    check(businessCanOpenRoute(workspace, internalWorkspaceRoute('bookings', workspace)), 'The legacy shortcut resolves through an allowed destination: ' + workspace);
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = 'http://127.0.0.1:' + server.address().port;
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let index = 0; index < 100 && !existsSync(portFile); index++) await pause(100);
  check(existsSync(portFile), 'Fresh owned hidden browser launched');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0];
  const target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => {
    const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:');
    if (!allowed) blocked.push(event.request.url);
    void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
  });

  // The actual request module supplies these stable integration selectors.
  for (const width of [320, 1440]) for (const section of ['bookings', 'calendar']) {
    const before = apiCalls.length;
    await visit(section, width);
    if (section === 'calendar') {
      await until('!!document.querySelector("[data-workspace-calendar]")&&document.querySelectorAll("[data-wcal-day]").length===42');
      check(await evaluate('!document.querySelector("[data-project-request-desk]")'), 'Calendar does not duplicate the Requests desk: ' + width);
      check(await evaluate('!document.querySelector(' + JSON.stringify(calendarForbidden) + ')'), 'Calendar has no client submission, rate-card or reservation form: ' + width);
      await until('document.body.textContent.includes("Synthetic Google event")');
      check(await evaluate('!!document.querySelector("[data-wcal-settings][hidden] [data-pc-settings]")'), 'Calendar keeps its native Google connection behind the status control: ' + width);
      check(await evaluate('!document.body.textContent.includes("Existing dated shoot plan")'), 'Calendar shows Google dates without internal production records: ' + width);
      check(apiCalls.slice(before).some(call => call.path === '/api/business-workspaces/project-calendar/events') &&
        !apiCalls.slice(before).some(call => call.path === '/api/business-workspaces/records'), 'Calendar hydrates the selected Google event feed: ' + width);
      check(apiCalls.slice(before).every(readOnly), 'Calendar hydration makes no mutation: ' + width);
      check(!apiCalls.slice(before).some(call => call.path.startsWith('/api/business-workspaces/project-booking')), 'Calendar never mounts the removed client booking panel: ' + width);
      check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), 'Calendar fits viewport: ' + width);
      await capture(section + '-' + width);
      continue;
    }
    await until('document.querySelector("[data-project-request-desk]")?.getAttribute("aria-busy")==="false"');
    check(await evaluate('!!document.querySelector("[data-project-request-desk]")'), 'Actual Hub mounts the internal request surface: ' + section + ' ' + width);
    check(await evaluate('!document.querySelector(' + JSON.stringify(forbidden) + ')'), 'No client form, rate-card or calendar application controls: ' + section + ' ' + width);
    check(await evaluate('!document.querySelector("[data-project-request-desk] form")'), 'The internal request desk does not render a client submission form: ' + width);
    check(!apiCalls.slice(before).some(call => call.method !== 'GET'), 'Mount is GET-only: ' + section + ' ' + width);
    check(!apiCalls.slice(before).some(call => call.path.includes('/submissions/')), 'Mount does not fetch original private brief or request analysis: ' + section + ' ' + width);
    check(!apiCalls.slice(before).some(call => call.path === '/api/business-workspaces/records') && await evaluate('!document.querySelector("[data-new-business-work]")&&!document.querySelector(".business-record-workspace")'), 'Requests does not mix in the generic shoot-creation workflow: ' + width);
    check(await evaluate('document.body.textContent.includes("Synthetic client")&&!document.body.textContent.includes("Full original brief")'), 'Saved request summary is available before explicit original expansion: ' + section + ' ' + width);
    check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), 'Internal request view fits viewport: ' + section + ' ' + width);
    await capture(section + '-' + width);

    const detailBefore = apiCalls.length;
    await evaluate('document.querySelector("[data-prd-open]").click()');
    await until('document.querySelector("[data-prd-detail]").textContent.includes("Full original brief")&&document.querySelector("[data-prd-plan-open]")&&!document.querySelector("[data-prd-plan-open]").disabled');
    await until('document.querySelector("[data-project-intelligence]")?.getAttribute("aria-busy")==="false"');
    check(apiCalls.slice(detailBefore).some(call => call.path === '/api/business-workspaces/project-booking/submissions/' + submissionId), 'Explicit selection loads the exact immutable original: ' + section + ' ' + width);
    check(await evaluate('document.querySelector("[data-prd-detail]").textContent.includes("Your detailed brief")&&document.querySelector("[data-prd-detail]").textContent.includes("<img")&&!document.querySelector("[data-prd-detail] img")'), 'Original labels and escaped original answer survive the internal surface: ' + section + ' ' + width);
    check(await evaluate('document.querySelector("[data-prd-detail]").textContent.includes("Exact venue access")&&!!document.querySelector("[data-prd-stage-save]")'), 'Actual cached analysis and explicit internal review controls stay available: ' + section + ' ' + width);
    check(await evaluate('!document.querySelector(' + JSON.stringify(forbidden) + ')'), 'Selecting a brief does not mount any client builder or setup controls: ' + section + ' ' + width);
    await evaluate('document.querySelector("[data-prd-evidence]").open=true');
    await until('document.querySelector("[data-project-pricing-evidence]")?.getAttribute("aria-busy")==="false"&&document.querySelector("[data-project-calendar-evidence]")?.getAttribute("aria-busy")==="false"');
    check(await evaluate('document.querySelector("[data-prd-evidence]").textContent.includes("$123.45")&&document.querySelector("[data-prd-evidence]").textContent.includes("2026")'), 'Saved quote and dated calendar evidence remain readable: ' + section + ' ' + width);
    check(await evaluate('!document.querySelector(' + JSON.stringify(forbidden) + ')'), 'Evidence expansion is read-only, including previously available setup controls: ' + section + ' ' + width);
    check(apiCalls.slice(detailBefore).every(call => call.method === 'GET'), 'Original, analysis and evidence selection performs GET only: ' + section + ' ' + width);
    check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), 'Original, analysis and evidence fit viewport: ' + section + ' ' + width);
    await capture(section + '-detail-' + width);
    await evaluate('document.querySelector("[data-prd-plan-open]").click()');
    await until('document.querySelector("[data-business-editor]")');
    check(await evaluate('document.querySelector("[data-business-editor] [name=title]").value===' + JSON.stringify(plan.title)), 'Open linked plan reaches the exact saved plan editor, not the first record: ' + section + ' ' + width);
    check(apiCalls.slice(before).every(call => call.method === 'GET'), 'Opening existing linked work creates no record or provider action: ' + section + ' ' + width);
  }

  for (const status of [401, 403]) {
    await visit('bookings', 1440);
    await until('document.querySelector("[data-project-request-desk]")?.getAttribute("aria-busy")==="false"');
    await evaluate('document.querySelector("[data-prd-open]").click()');
    await until('document.querySelector("[data-prd-detail]").textContent.includes("Full original brief")');
    mode = 'deny' + status;
    await evaluate('document.querySelector("[data-prd-refresh]").click()');
    await until('document.querySelector("#mount").childElementCount===0');
    check(Boolean(held), 'HTML ' + status + ' denial body remains held while the parent is purged');
    check(await evaluate('!document.body.textContent.includes("Synthetic client")&&!document.body.textContent.includes("Full original brief")'), 'Current ' + status + ' clears requests, analysis and private parent before reading body');
    held?.(); held = null; mode = 'good';
  }
  for (const [label, change] of [
    ['tenant', 'qa.tenant="another-business";window.dispatchEvent(new Event("pf:business-switch-start"))'],
    ['session', 'qa.ctx.session.sessionId="new-session";window.dispatchEvent(new Event("pf:session-change"))'],
    ['token', 'qa.token="new-token";window.dispatchEvent(new Event("pf:session-change"))'],
  ]) {
    mode = 'held-list'; await visit('bookings', 320);
    for (let index = 0; index < 100 && !held; index++) await pause(20);
    check(Boolean(held), 'Old request list response is held for ' + label + ' boundary');
    await evaluate(change); held?.(); held = null; mode = 'good'; await pause(80);
    check(await evaluate('!document.querySelector("[data-project-request-desk]")&&!document.body.textContent.includes("Synthetic client")'), 'Late previous ' + label + ' response cannot restore private requests');
  }

  check(apiCalls.every(readOnly), 'All passive page mounts remain read-only');
  check(apiCalls.every(call => call.business === tenant && call.session === 'synthetic-session'), 'Every private source read uses exact captured native tenant and session');
  check(blocked.length === 0, 'No remote provider, user profile or production endpoint requested');
  check(cdp.errors.length === 0, 'Actual Hub and request modules complete without browser exceptions');
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify({ ok: true, checks, results, apiCalls, syntheticOnly: true, providerRequests: 0, nativeServiceStarts: 0 }, null, 2));
  console.log(JSON.stringify({ ok: true, checks, artifacts, syntheticOnly: true, providerRequests: 0, nativeServiceStarts: 0 }));
} catch (error) {
  if (cdp) try { await capture('failure'); writeFileSync(path.join(artifacts, 'failure.json'), JSON.stringify({ error: String(error?.stack || error), dom: await evaluate('document.body.innerText'), apiCalls, browserErrors: cdp.errors }, null, 2)); } catch {}
  throw error;
} finally {
  held?.(); cdp?.close();
  if (browser && browser.exitCode === null) { const exited = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await Promise.race([exited, pause(2000)]); }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
