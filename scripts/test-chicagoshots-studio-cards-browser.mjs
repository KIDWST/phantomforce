import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real Studio JS and CSS in a fresh headless browser. All API responses are synthetic.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp', 'chicagoshots-studio-cards', new Date().toISOString().replace(/[:.]/gu, '-'));
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome is required for the isolated Studio fixture.');
mkdirSync(artifacts, { recursive: true });
const profile = path.join(artifacts, 'browser-profile');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const fixture = `<!doctype html><html lang="en" data-command-os="2040" data-business="client-chicagoshots">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/app/phantom.css">
<link rel="stylesheet" href="/app/enterprise-workspace.css">
<link rel="stylesheet" href="/app/chicagoshots-studio.css">
<style>body{margin:0;background:#0d0d0e}main{box-sizing:border-box;width:100%;max-width:1180px;margin:auto;padding:12px}</style>
<main id="mount"></main>
<script type="module">
import { mountChicagoShotsDashboard } from '/app/js/chicagoshots-dashboard.js';
const tenant = 'client-chicagoshots';
const prefix = '/api/business-workspaces/metricool';
const brand = { id: 'fixture-brand', name: 'ChicagoShots test brand' };
const oldStamp = '2026-12-12T17:00:00.000Z';
const flags = new URL(location.href).searchParams;
const sparse = flags.has('sparse');
const chartMetrics = flags.has('chart-metrics');
const reelsOnly = flags.get('reels-only');
const facebookReels = Boolean(reelsOnly) || flags.has('facebook-reels');
const instagramMatchingDays = flags.has('instagram-matching-days');
const latestFixture = facebookReels || instagramMatchingDays;
const reelStamp = '2026-12-13T14:00:00.000Z';
const canManage = !flags.has('readonly');
const networks = reelsOnly ? ['facebook'] : sparse || flags.has('content-without-report') ? ['instagram', 'facebook', 'youtube'] : ['instagram', 'facebook'];
function buildReport(network, observedAt = oldStamp) {
  if (flags.has('content-only')) {
    const id = { instagram: 'IGEV05', facebook: 'FBEV49' }[network];
    return {
      network, from: '2026-11-28', to: '2026-12-11', observedAt, partial: true,
      columns: [{ id: 'date', label: 'Date' }, { id, label: 'Views' }],
      rows: Array.from({ length: 14 }, (_, index) => [
        new Date(Date.UTC(2026, 10, 28 + index)).toISOString().slice(0, 10), null,
      ]),
    };
  }
  if (instagramMatchingDays && network === 'instagram') {
    const views = [25, 35, 148, 40, 19, 10, 4, 8, 11, 9, 12, 12, 7, null];
    return {
      network, from: '2026-11-29', to: '2026-12-12', observedAt, timezone: 'America/Chicago', partial: true,
      columns: [{ id: 'date', label: 'Date' }, { id: 'IGEV05', label: 'Views' }],
      rows: views.map((value, index) => [new Date(Date.UTC(2026, 10, 29 + index)).toISOString().slice(0, 10), value]),
    };
  }
  if (facebookReels && network === 'facebook') {
    const contentColumn = { id: 'FBEV49', label: 'Content views' };
    const reelColumn = { id: 'FBEV22', label: 'Reel video views' };
    return {
      network, from: '2026-11-29', to: '2026-12-12', observedAt, timezone: 'America/Chicago', partial: true,
      columns: [{ id: 'date', label: 'Date' }, ...(reelsOnly === 'absent' ? [] : [contentColumn]), reelColumn],
      rows: reelsOnly === 'absent' ? [['2026-12-12', 0]]
        : reelsOnly === 'null' ? [['2026-12-12', null, 0]]
        : [
          ['2026-12-12', null, 0],
          ['2026-12-02', 0, null],
          ['2026-12-03', 1, null],
          ['2026-11-29', 5, null],
          ['2026-12-04', 0, null],
        ],
    };
  }
  const id = { instagram: 'IGEV05', facebook: 'FBEV49' }[network];
  const hasChartMetrics = chartMetrics && network === 'instagram';
  return {
    network, from: '2026-11-28', to: '2026-12-11', observedAt, partial: false,
    columns: [{ id: 'date', label: 'Date' }, { id, label: 'Views' }, ...(hasChartMetrics
      ? [{ id: 'IGEV06', label: 'Reach' }, { id: 'IGEV01', label: 'Followers' }] : [])],
    rows: Array.from({ length: 14 }, (_, index) => [
      new Date(Date.UTC(2026, 10, 28 + index)).toISOString().slice(0, 10), index < 7 ? 24 : 30,
      ...(hasChartMetrics ? [index < 7 ? 200 : 100, 0] : []),
    ]),
  };
}
let reports = reelsOnly ? [buildReport('facebook', reelStamp)] : [
  buildReport('instagram', latestFixture ? reelStamp : oldStamp),
  buildReport('facebook', latestFixture ? reelStamp : sparse ? '2026-12-09T17:00:00.000Z' : oldStamp),
];
const qa = window.qa = { calls: [], version: 12, tenant, holdInstagramRefresh: false, releaseRefresh: null, pending: [],
  now: Date.parse(latestFixture ? '2026-12-13T14:05:00.000Z' : '2026-12-12T17:05:00.000Z'), autoRefresh: null };
qa.republishReport = network => {
  qa.version++;
  reports = reports.map(report => report.network === network ? buildReport(network, new Date(qa.now - 60_000).toISOString()) : report);
};
function snapshot() {
  return { ok: true, tenant_id: tenant, canManage, connection: {
    state: qa.brandRemoved ? 'authorized' : 'ready', version: qa.version, brands: [brand],
    selectedBrand: qa.brandRemoved ? null : brand,
    lastRefreshedAt: qa.brandRemoved ? null : reports[0].observedAt, pending: false,
    ...(qa.brandRemoved ? {} : { networks }),
  }, report: qa.brandRemoved ? null : reports[0], reports: qa.brandRemoved ? [] : reports };
}
qa.controller = mountChicagoShotsDashboard(document.querySelector('#mount'), {
  getTenant: () => qa.tenant, getToken: () => 'fixture-token',
  getSessionId: () => 'fixture-session', getIdentity: () => 'fixture-owner',
  isActive: () => true, now: () => qa.now,
  eventTarget: window,
  windowObject: { location: { origin: sparse ? location.origin : 'https://app.phantomforce.online' } },
  timerHost: { setTimeout(callback, delay) { if (delay === 15 * 60 * 1000) qa.autoRefresh = callback; return 1; },
    clearTimeout() { qa.autoRefresh = null; } },
  fetcher: async (url, options) => {
    const { method, headers, signal } = options;
    const body = options.body ? JSON.parse(options.body) : null;
    qa.calls.push({ url, method, body, headers });
    if (headers['x-phantomforce-business'] !== tenant || headers.Authorization !== 'Bearer fixture-token' ||
      headers['x-phantomforce-session'] !== 'fixture-session') return Response.json({ ok: false }, { status: 403 });
    if (url === prefix && method === 'GET') {
      if (qa.denyRead) return Response.json({ ok: false }, { status: 403 });
      return Response.json(snapshot());
    }
    if (body?.expectedVersion !== qa.version) return Response.json({ ok: false }, { status: 409 });
    if (qa.refreshFailure?.path === url.slice(prefix.length)) {
      const { code, status, denyRead, brandRemoved } = qa.refreshFailure;
      qa.refreshFailure = null;
      qa.denyRead = denyRead;
      qa.brandRemoved = brandRemoved;
      qa.version++;
      return Response.json({ ok: false, code, error: 'PRIVATE_PROVIDER_DETAIL' }, { status });
    }
    if (url === prefix + '/accounts') {
      qa.version++;
      return Response.json(snapshot());
    }
    if (url === prefix + '/refresh') {
      if (qa.holdInstagramRefresh && body.network === 'instagram') {
        qa.holdInstagramRefresh = false;
        await new Promise(resolve => { qa.releaseRefresh = resolve; });
      }
      qa.version++;
      reports = reports.map(report => report.network === body.network ? buildReport(body.network, new Date(qa.now - 60_000).toISOString()) : report);
      return Response.json(snapshot());
    }
    if (url === prefix + '/summary') {
      const { network, observedAt, metric } = body;
      const version = qa.version;
      return new Promise(resolve => qa.pending.push({
        signal, finish(text, overrides = {}) {
          resolve(Response.json({ ok: true, tenant_id: tenant, canManage: true, connection: { version },
            summary: { network, observedAt: observedAt || '2026-12-13T19:00:00.000Z', text,
              source: observedAt ? 'channel-report' : 'content-results', method: 'ai', ...(metric ? { metric } : {}), ...overrides } }));
        },
        refuse(status) { resolve(Response.json({ ok: false }, { status })); },
      }));
    }
    return Response.json({ ok: false }, { status: 404 });
  },
});
</script></html>`;
const styles = new Set(['/app/phantom.css', '/app/enterprise-workspace.css', '/app/chicagoshots-studio.css']);
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/') {
    response.setHeader('content-type', 'text/html');
    response.end(fixture);
    return;
  }
  if (styles.has(url.pathname) || /^\/app\/js\/[\w.-]+\.js$/u.test(url.pathname)) {
    const file = path.join(root, '.' + url.pathname);
    if (existsSync(file)) {
      response.setHeader('content-type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
      response.end(readFileSync(file));
      return;
    }
  }
  response.writeHead(url.pathname === '/favicon.ico' ? 204 : 404).end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*',
  '--user-data-dir=' + profile, '--disable-extensions', '--disable-background-networking',
  '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
let socket, requestsSent = 0, checks = 0;
const callHandlers = new Map();
const errors = [];
const external = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++requestsSent;
    const timeout = setTimeout(() => {
      callHandlers.delete(id);
      reject(new Error('Browser command timed out: ' + method));
    }, 10000);
    callHandlers.set(id, message => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(method + ' failed: ' + message.error.message));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
}

async function until(expression, label) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await evaluate(expression)) { checks++; return; }
    await pause(30);
  }
  assert.fail(label + (errors.length ? '\nBrowser errors: ' + errors.join(' | ') : ''));
}

async function check(expression, label) {
  assert.ok(await evaluate(expression), label);
  checks++;
}

async function press(key, code, keyCode) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, ...(key === 'Enter' ? { text: '\r' } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
}

async function visit(width, reduced, suffix = '') {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 830, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  const params = new URLSearchParams(suffix);
  params.set('view', String(width));
  const query = '?' + params.toString();
  await send('Page.navigate', { url: origin + '/' + query });
  await until(`location.search === ${JSON.stringify(query)} && document.querySelector('.cs-growth-card[data-network="facebook"]') !== null`, 'Studio cards rendered.');
  await evaluate(`window.card = (network = 'instagram') => document.querySelector('.cs-growth-card[data-network=' + network + ']');
    window.flip = (network) => card(network).querySelector('[data-cs-growth-flip]');
    window.generate = (network) => card(network).querySelector('[data-cs-growth-generate]');
    window.summary = (network) => card(network).querySelector('[data-cs-growth-summary]');
    window.summaryCalls = () => qa.calls.filter(row => row.url.endsWith('/summary'));`);
}

async function capture(label) {
  const result = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(artifacts, label + '.png'), Buffer.from(result.data, 'base64'));
}

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 120 && !existsSync(portFile); attempt++) await pause(50);
  assert.ok(existsSync(portFile), 'Owned Chrome profile started.');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0];
  const target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) { callHandlers.get(message.id)?.(message); callHandlers.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request: { url } } = message.params;
      const allowed = url.startsWith(origin + '/') || url === 'about:blank' || url.startsWith('data:');
      if (!allowed) external.push(url);
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
        { requestId, ...(allowed ? {} : { errorReason: 'BlockedByClient' }) }).catch(error => errors.push(error.message));
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  for (const [width, reduced] of [[320, false], [390, true], [1440, false]]) {
    await visit(width, reduced);
    await check('qa.calls.length === 1 && qa.calls[0].method === "GET" && summaryCalls().length === 0', 'Opening fresh Studio cards only reads saved reports.');
    await check(`card().querySelector('.cs-growth-live[data-state=fresh]').textContent.includes('LIVE') &&
      document.querySelectorAll('.cs-growth-live-dot').length === 2 &&
      document.documentElement.scrollWidth <= innerWidth`, 'Fresh graphs have truthful markers and fit the viewport.');
    await check("(getComputedStyle(card().querySelector('.cs-growth-live-dot'), '::after').animationName === 'none') === " + reduced, 'Freshness animation follows the motion preference.');
    await check(`flip().getAttribute('aria-expanded') === 'false' &&
      document.getElementById(flip().getAttribute('aria-controls')) === card().querySelector('.cs-growth-back') &&
      card().querySelector('.cs-growth-back').inert && card().querySelector('.cs-growth-back').getAttribute('aria-hidden') === 'true'`, 'An accessible button controls the initially inert card back.');
    await evaluate('flip().focus()');
    await press('Enter', 'Enter', 13);
    await until(`card().dataset.flipped === 'true' && flip().getAttribute('aria-expanded') === 'true'`, 'Keyboard opened the summary face.');
    await check(`document.activeElement === flip() && card().querySelector('.cs-growth-front').inert &&
      card().querySelector('.cs-growth-front').getAttribute('aria-hidden') === 'true' &&
      !card().querySelector('.cs-growth-back').inert && card('facebook').dataset.flipped !== 'true'`,
    'A keyboard flip preserves focus and scope.');
    await until('qa.pending.length === 1', 'Opening the summary with the keyboard starts generation.');
    await check('!generate() || generate().hidden', 'A pending summary needs no extra button.');
    if (reduced) await check('card().getAnimations({ subtree: true }).length === 0', 'Reduced motion suppresses card transition and pulse.');
    await evaluate('flip().click(); flip().click()');
    await check('summaryCalls().length === 1 && qa.pending.length === 1', 'Reopening a pending summary reuses its request.');
    await check(`JSON.stringify(summaryCalls()[0].body) === JSON.stringify({
        expectedVersion: 12, network: 'instagram', observedAt: '2026-12-12T17:00:00.000Z', metric: 'views'
      }) && summaryCalls()[0].method === 'POST'`, 'The request sends only the saved report reference.');
    await evaluate(`qa.pending[0].finish('Instagram views rose in the fixture <img src=x onerror=window.injected=true>.')`);
    await until('summary()?.textContent.includes("Instagram views rose")', 'The summary appeared on the Instagram back.');
    await check(`!card().querySelector('img') && !window.injected && !summary('facebook')?.textContent.includes('Instagram views rose') &&
      document.documentElement.scrollWidth <= innerWidth`, 'Summary output stays plain text, scoped, and readable at the fixture width.');
    await check('!generate() || (generate().hidden && getComputedStyle(generate()).display === "none")', 'Completed summaries have no blank control.');
    await evaluate('flip().click(); flip().click()');
    await check('summary().textContent.includes("Instagram views rose") && summaryCalls().length === 1', 'The same report reuses its mounted summary.');
    await pause(350);
    await capture('summary-' + width);
  }

  await evaluate(`qa.holdInstagramRefresh = true; document.querySelector('[data-cs-growth-refresh]').click()`);
  await until('typeof qa.releaseRefresh === "function"', 'Instagram refresh reached the held fixture.');
  await check(`card().querySelector('.cs-growth-live[data-state=refreshing]').textContent.includes('Syncing') &&
    card('facebook').querySelector('.cs-growth-live[data-state=fresh]')`, 'The syncing marker only describes the account being refreshed.');
  await evaluate('qa.releaseRefresh()');
  await until('qa.version === 15 && !document.querySelector("[data-cs-growth-refresh]").disabled', 'Both refreshes finished.');
  await check('!card().textContent.includes("Instagram views rose") && summaryCalls().length === 1', 'Updating an already open card retires its cached summary without requesting a new one.');
  await evaluate('flip().click(); flip().click()');
  await until('qa.pending.length === 2 && summaryCalls()[1].body.observedAt === "2026-12-12T17:04:00.000Z"', 'A fresh report uses its new timestamp.');
  await evaluate('qa.pending[1].finish("Wrong channel result", { network: "facebook" })');
  await until('generate() && !generate().hidden && generate().getAttribute("aria-disabled") === "false"', 'Mismatched summary rejected and can be retried.');
  await check('!document.getElementById("mount").textContent.includes("Wrong channel result")', 'A mismatched response cannot populate any card.');
  await evaluate('flip().click(); flip().click()');
  await check('summaryCalls().length === 2 && generate().textContent === "Try again"', 'Reopening a failed summary keeps the explicit retry action.');
  await evaluate('generate().click()');
  await until('qa.pending.length === 3', 'The user can retry a rejected result.');
  await evaluate(`qa.tenant = 'phantomforce-internal';
    window.dispatchEvent(new Event('pf:business-switch-start'));
    qa.pending[2].finish('Response from prior scope')`);
  await until('qa.pending[2].signal.aborted && !document.querySelector(".cs-growth-card")', 'Switching businesses aborts and removes the private summary request.');
  await check('!document.body.textContent.includes("Response from prior scope")', 'Late content from an old workspace is discarded.');

  await visit(1440, false, '?fallback');
  await evaluate('flip().click()');
  await until('qa.pending.length === 1', 'Opening the summary starts generation before the fallback response.');
  await evaluate("qa.pending[0].finish('Report comparison from saved values.', { method: 'report' })");
  await until('summary()?.textContent.includes("Report comparison from saved values")', 'Report analysis appeared when AI was unavailable.');
  await check('card().querySelector("h4").textContent === "Report analysis" && generate().textContent === "Try AI again" && summaryCalls().length === 1', 'Report analysis is labeled and offers an explicit AI retry.');
  await evaluate('flip().click(); flip().click()');
  await check('summary().textContent.includes("Report comparison from saved values") && summaryCalls().length === 1', 'Reopening preserves the report analysis without an automatic AI request.');
  await evaluate('generate().click()');
  await until('qa.pending.length === 2', 'Explicit retry requested an AI summary.');
  await evaluate('qa.pending[1].finish("AI summary from saved values.")');
  await until('summary()?.textContent.includes("AI summary from saved values")', 'AI retry replaced the report analysis.');
  await check('card().querySelector("h4").textContent === "AI summary" && generate().hidden && summaryCalls().length === 2', 'Successful AI retry restores the AI label and hides the retry action.');

  await visit(1440, false, '?version-retry');
  await evaluate('qa.version++; flip().click()');
  await until('qa.pending.length === 1 && summaryCalls().length === 2', 'A stale summary request rechecks its current report and retries automatically.');
  await check('qa.calls.length === 4 && qa.calls[2].method === "GET" && summaryCalls()[1].body.expectedVersion === 13', 'Retry uses the latest custody version without a provider refresh.');
  await evaluate("qa.pending[0].finish('AI summary recovered after a report check.')");
  await until('summary()?.textContent.includes("AI summary recovered after a report check")', 'The recovered summary appears on the same card.');

  await visit(390, true, '?changed-report-retry');
  await evaluate('qa.republishReport("instagram"); flip().click()');
  await until('qa.pending.length === 1 && summaryCalls().length === 2', 'The original click recovers when a 409 proves a different saved report.');
  await check(`summaryCalls()[1].body.expectedVersion === 13 &&
    summaryCalls()[1].body.observedAt === '2026-12-12T17:04:00.000Z' &&
    summaryCalls()[1].body.network === 'instagram' && summaryCalls()[1].body.metric === 'views' &&
    qa.calls.filter(row=>row.method==='GET').length === 2 &&
    !qa.calls.some(row=>row.url.endsWith('/refresh')) && card().dataset.flipped === 'true'`,
    'Conflict recovery uses the current saved report for the same card and metric without refreshing a provider.');
  await evaluate('qa.pending[0].finish("Views from the newly saved report.")');
  await until('summary()?.textContent.includes("Views from the newly saved report")', 'One click produces the recovered current-report summary.');

  await visit(1440, false, '?bounded-report-retry');
  await evaluate('qa.republishReport("instagram"); flip().click()');
  await until('qa.pending.length === 1 && summaryCalls().length === 2', 'A version conflict starts one fresh report request.');
  await evaluate('qa.pending[0].refuse(409)');
  await until('generate() && !generate().hidden && generate().textContent === "Try again"', 'A second conflict shows an explicit retry.');
  await check('summaryCalls().length === 2 && qa.calls.filter(row=>row.method==="GET").length === 2',
    'An automatic summary retry is bounded to one saved-report recheck.');

  await visit(390, true, '?chart-metrics');
  const chartMetric = key => `document.querySelector('[data-cs-growth-metric="${key}"]')`;
  await evaluate('flip().click()');
  await until('qa.pending.length === 1 && summaryCalls()[0].body.metric === "views"', 'Opening the Views face starts its exact metric summary.');
  await evaluate(`${chartMetric('reach')}.click(); ${chartMetric('audience')}.click()`);
  await check(`${chartMetric('audience')}.getAttribute('aria-pressed') === 'true' && summaryCalls().length === 1`,
    'Changing an open chart twice waits for the running request and keeps only the current metric.');
  await evaluate('qa.pending[0].finish("Earlier Views result must never paint on Audience.")');
  await until('qa.pending.length === 2 && summaryCalls()[1].body.metric === "audience"', 'Zero-valued follower observations qualify for the queued Audience summary.');
  await check('!summary().textContent.includes("Earlier Views result") && summaryCalls().length === 2',
    'An earlier metric response does not appear on the open Audience card, and the superseded Reach request is dropped.');
  await evaluate('qa.pending[1].finish("Measured followers stayed at zero.")');
  await until('summary()?.textContent.includes("Measured followers stayed at zero")', 'The selected zero-valued metric keeps its own summary.');
  await evaluate('flip().click(); flip().click()');
  await check('summary().textContent.includes("Measured followers stayed at zero") && summaryCalls().length === 2',
    'Reopening the same report and metric reuses its own result.');
  await evaluate(`${chartMetric('reach')}.click()`);
  await until('qa.pending.length === 3 && summaryCalls()[2].body.metric === "reach"', 'Selecting Reach on an open back generates its separate analysis.');
  await evaluate('qa.pending[2].finish("Average daily reach fell from 200 to 100.")');
  await until('summary()?.textContent.includes("Average daily reach fell")', 'Reach shows its result independently of Views and Audience.');
  await evaluate('flip("facebook").click()');
  await check('summaryCalls().length === 3 && /No saved reach measurements for this channel/i.test(summary("facebook").textContent) && generate("facebook").hidden',
    'The selected metric has no measured Reach for Facebook and never borrows its available Views evidence.');

  await visit(390, true, '?content-only');
  await evaluate('flip().click()');
  await until('qa.calls.some(row => row.url.endsWith("/refresh"))', 'An empty graph refreshes its channel before the content check.');
  await until('qa.pending.length === 1 && summaryCalls()[0].body.metric === "views" && summaryCalls()[0].body.observedAt === "2026-12-12T17:04:00.000Z"',
    'The same click requests an individual-content summary when the refreshed chart has no measured days.');
  await check('summary().textContent.includes("Checking individual post results") && generate().hidden',
    'The empty graph stays in a clear loading state while verified content results are checked.');
  await evaluate('qa.pending[0].finish("The top post has verified views.")');
  await until('summary().textContent.includes("The top post has verified views")',
    'A content-only result appears on the card even though its channel graph is empty.');
  await check('summaryCalls().length === 1 && generate().hidden', 'A content-only summary completes with one click.');

  for (const [width, reduced] of [[390, true], [560, true], [1440, false]]) {
    await visit(width, reduced, '?instagram-matching-days');
    await check(`(() => {
      const measure = card().querySelector('.cs-growth-measure');
      return measure?.querySelector('strong')?.textContent === '59' &&
        /^[-−]78[.]7%$/.test(measure.querySelector('[data-trend="down"]')?.textContent) &&
        measure.textContent.includes('Previous 277') &&
        measure.textContent.includes('6 matching days per week (Sun–Fri)') &&
        measure.scrollWidth <= measure.clientWidth && card().scrollWidth <= card().clientWidth &&
        !measure.textContent.includes('Latest 7 days') &&
        card().querySelector('.cs-growth-coverage')?.textContent.includes('13 of 14 days') &&
        card('facebook').querySelector('.cs-growth-measure')?.textContent.includes('Latest 7 days') &&
        qa.calls.length === 1 && qa.calls[0].method === 'GET';
    })()`, 'Instagram shows 59 versus 277 across six matching days while complete Facebook views keep the weekly total.');
    await check(`card().querySelector('time[datetime="2026-12-05"]')?.nextElementSibling.textContent === '4' &&
      card().querySelector('time[datetime="2026-12-12"]')?.nextElementSibling.textContent === 'Unavailable' &&
      card().querySelectorAll('.cs-growth-daily li').length === 14 && document.documentElement.scrollWidth <= innerWidth`,
    'The chart preserves the measured prior Saturday and the missing current Saturday.');
    await capture('instagram-matching-days-' + width);
    await evaluate('flip().focus()');
    await press('Enter', 'Enter', 13);
    await until('qa.pending.length === 1', 'A single flip requests a summary on the matched days chart.');
    await check(`summaryCalls().length === 1 && summaryCalls()[0].method === 'POST' &&
      JSON.stringify(summaryCalls()[0].body) === JSON.stringify({
        expectedVersion: 12, network: 'instagram', observedAt: '2026-12-13T14:00:00.000Z', metric: 'views'
      })`, 'Matched coverage keeps the exact saved report and metric reference.');
    const reportText = 'Views went from 277 to 59 across the same 6 days of the week. Metricool reported this measure on 13 of 14 days.';
    await evaluate('qa.pending[0].finish(' + JSON.stringify(reportText) + ', { method: "report" })');
    await until('summary()?.textContent === ' + JSON.stringify(reportText), 'Matched comparison appears on the summary face.');
    await check('card().querySelector("h4").textContent === "Report analysis" && summaryCalls().length === 1 && summary().scrollWidth <= summary().clientWidth',
      'The saved comparison fallback fits, stays labeled, and does not launch a second request.');
  }

  for (const [width, reduced] of [[390, true], [1440, false]]) {
    await visit(width, reduced, '?facebook-reels');
    await check(`
      ${chartMetric('views')}.getAttribute('aria-pressed') === 'true' &&
      ${chartMetric('reels')}.textContent === 'Reel views' &&
      card('facebook').querySelector('.cs-growth-measure strong')?.textContent === '0' &&
      /Content views.*Dec 4/s.test(card('facebook').querySelector('.cs-growth-measure')?.textContent) &&
      card('facebook').querySelector('.cs-growth-coverage')?.textContent.includes('4 of 14 days') &&
      summaryCalls().length === 0
    `, 'Partial content views lead with the latest measured zero and its date, without a summary request.');
    await check(`card('facebook').querySelector('time[datetime="2026-12-03"]')?.nextElementSibling.textContent === '1' &&
      card('facebook').querySelector('time[datetime="2026-12-12"]')?.nextElementSibling.textContent === 'Unavailable'`,
    'The saved Content views chart keeps its known daily value and the Reel-only date as a gap.');
    await capture('facebook-content-' + width);
    await evaluate(`${chartMetric('reels')}.focus(); ${chartMetric('reels')}.click()`);
    await check(`
      ${chartMetric('reels')}.getAttribute('aria-pressed') === 'true' &&
      document.activeElement === ${chartMetric('reels')} &&
      document.querySelectorAll('.cs-growth-card').length === 1 &&
      card('facebook').querySelector('.cs-growth-measure strong')?.textContent === '0' &&
      /Reel video views.*Dec 12/s.test(card('facebook').querySelector('.cs-growth-measure')?.textContent) &&
      card('facebook').querySelector('.cs-growth-coverage')?.textContent.includes('1 of 14 days') &&
      document.documentElement.scrollWidth <= innerWidth && summaryCalls().length === 0
    `, 'Choosing Reel views shows its separate reported day and measured zero without overflow or premature analysis.');
    await capture('facebook-reels-' + width);
    await evaluate('flip("facebook").focus()');
    await press('Enter', 'Enter', 13);
    await until(`qa.pending.length === 1 && summaryCalls()[0].body.metric === 'reels' &&
      summaryCalls()[0].body.network === 'facebook' &&
      summaryCalls()[0].body.observedAt === '2026-12-13T14:00:00.000Z'`,
    'Opening the Reel views card requests its exact saved report and metric in one click.');
    await evaluate(`qa.pending[0].finish("The latest reported Reel video views value was zero.")`);
    await until(`summary('facebook').textContent.includes('Reel video views value was zero')`,
      'The response appears on the Reel views card.');
    await evaluate(`${chartMetric('views')}.click()`);
    await until('qa.pending.length === 2 && summaryCalls()[1].body.metric === "views"',
      'Switching an open card back to Content views requests its own independent analysis.');
    await check(`!summary('facebook').textContent.includes('Reel video views value was zero')`,
      'A Reel result never carries over to Content views.');
    await evaluate(`qa.pending[1].finish("Content views from the selected saved report.")`);
    await until(`summary('facebook').textContent.includes('Content views from the selected saved report')`,
      'The Content views result appears only after its own request.');
    await evaluate(`${chartMetric('reels')}.click()`);
    await check(`summary('facebook').textContent.includes('Reel video views value was zero') && summaryCalls().length === 2`,
      'Returning to the Reel metric preserves its own completed analysis.');
  }

  for (const column of ['null', 'absent']) {
    await visit(390, true, '?reels-only=' + column);
    await check(`
      card('facebook').querySelector('.cs-growth-measure strong')?.textContent === '0' &&
      /Reel video views.*Dec 12/s.test(card('facebook').querySelector('.cs-growth-measure')?.textContent)
    `, 'Studio automatically selects the only measured metric when Content views is ' + column + '.');
    await evaluate('flip("facebook").click()');
    await until('qa.pending.length === 1 && summaryCalls()[0].body.metric === "reels"',
      'The automatically selected Reel metric starts an exact one-click summary.');
    await evaluate(`qa.pending[0].finish("The Reel-only fixture reported a measured zero.")`);
    await until(`summary('facebook').textContent.includes('measured zero')`, 'The Reel-only summary renders.');
  }

  await visit(1440, false, '?serial-cards');
  await evaluate('flip("instagram").click(); flip("facebook").click()');
  await until('qa.pending.length === 1', 'Opening two cards starts one local inference.');
  await check('card("facebook").dataset.flipped === "true" && summaryCalls().length === 1',
    'The second open card waits in the serial summary queue and makes no overlapping request.');
  await evaluate('qa.pending[0].finish("Instagram summary completed.")');
  await until('qa.pending.length === 2 && summaryCalls()[1].body.network === "facebook"', 'The waiting card automatically starts once the provider lane is free.');
  await evaluate('qa.pending[1].finish("Facebook summary completed.")');
  await until('summary("facebook").textContent.includes("Facebook summary completed") && summary("instagram").textContent.includes("Instagram summary completed")',
    'Both one-click requests appear only on their respective cards.');
  await check('summaryCalls().length === 2', 'The serial queue generates one request per open chart.');

  await visit(1440, false, '?open-during-refresh');
  await evaluate(`qa.holdInstagramRefresh = true; document.querySelector('[data-cs-growth-refresh]').click()`);
  await until('typeof qa.releaseRefresh === "function"', 'Instagram refresh started from a closed card.');
  await evaluate('flip().click()');
  await check('card().dataset.flipped === "true" && summaryCalls().length === 0', 'Opening during refresh queues a summary instead of using the old report.');
  await evaluate('qa.releaseRefresh()');
  await until('qa.pending.length === 1 && summaryCalls()[0].body.observedAt === "2026-12-12T17:04:00.000Z" && summaryCalls()[0].body.expectedVersion === 15', 'The queued summary starts once the current report has finished refreshing.');
  await evaluate('qa.pending[0].finish("AI summary generated from the current report.")');
  await until('summary()?.textContent.includes("AI summary generated from the current report")', 'The queued result appears on the open card.');
  await check('summaryCalls().length === 1', 'The queued action generates only once.');

  await visit(390, true, '?sparse');
  await check(`card('instagram').querySelector('.cs-growth-live[data-state=fresh]') &&
    !card('facebook').querySelector('.cs-growth-live') && !card('youtube').querySelector('.cs-growth-live')`, 'Stale and missing reports have no activity badge.');
  await evaluate('flip("youtube").click()');
  await check('(!generate("youtube") || generate("youtube").hidden) && summary("youtube").textContent.includes("No saved channel report yet") && !summaryCalls().length', 'A missing report explains the data requirement.');
  await visit(390, true, '?content-without-report');
  await evaluate('flip("youtube").click()');
  await until('qa.pending.length === 1 && summaryCalls()[0].body.metric === "views" && !Object.hasOwn(summaryCalls()[0].body, "observedAt")',
    'A connected channel with no aggregate report requests a content-only analysis from the one-click action.');
  await check('summary("youtube").textContent.includes("Checking individual post results") && generate("youtube").hidden',
    'The card clearly says it is checking individual upload results.');
  await evaluate('qa.pending[0].finish("A returned video has verified views.")');
  await until('summary("youtube").textContent.includes("A returned video has verified views")',
    'Verified post data fills the card even without a saved channel report.');
  await check('summaryCalls().length === 1', 'A content-only summary finishes from one click.');
  await visit(390, true, '?readonly');
  await evaluate('flip().click()');
  await check('(!generate() || generate().hidden) && summary().textContent.includes("owners and administrators") && !summaryCalls().length', 'Read-only workspace members cannot initiate generation.');
  for (const [path, code, width, explanation] of [
    ['/accounts', 'METRICOOL_AUTH_REQUIRED', 390, 'sign-in needs to be renewed'],
    ['/refresh', 'METRICOOL_SCOPE_REQUIRED', 1440, 'needs approval to read analytics'],
  ]) {
    await visit(width, width === 390, '?recovery=' + width);
    const oldValues = await evaluate(`Array.from(document.querySelectorAll('.cs-growth-measure strong'), element => element.textContent)`);
    await evaluate(`qa.refreshFailure = ${JSON.stringify({ path, code, status: 503 })}; document.querySelector('[data-cs-growth-refresh]').click()`);
    await until('document.querySelector("[data-cs-growth-recovery]")', 'Provider recovery handoff appears after rechecking authorization.');
    const handoff = await evaluate(`(() => {
      const link = document.querySelector('[data-cs-growth-recovery]');
      const destination = new URL(link.href);
      return { label: link.textContent, analytics: destination.searchParams.get('analytics'),
        settings: destination.searchParams.get('metricoolSettings'), hash: destination.hash,
        providerTextVisible: document.querySelector('#mount').textContent.includes('PRIVATE_PROVIDER_DETAIL'),
        consentStarted: qa.calls.some(row => /\\/(?:start|complete)$/.test(row.url)) };
    })()`);
    assert.deepEqual(handoff, { label: 'Review Metricool connection', analytics: 'metricool', settings: '1', hash: '#page/analytics',
      providerTextVisible: false, consentStarted: false }, 'Recovery opens the exact connection settings without starting OAuth or displaying provider text.');
    checks++;
    await check(`document.querySelector('.cs-growth-head + .cs-growth-feedback, .cs-growth-feedback[role="status"]').textContent.includes(${JSON.stringify(explanation)})`,
      'The dashboard explains the exact cause of the provider authorization failure.');
    await check(`JSON.stringify(Array.from(document.querySelectorAll('.cs-growth-measure strong'), element => element.textContent)) ===
      JSON.stringify(${JSON.stringify(oldValues)}) && qa.calls.at(-1).method === 'GET' &&
      qa.calls.filter(row => row.url.endsWith('/refresh')).length === ${path === '/refresh' ? 1 : 0}`,
    'The authorized saved charts remain and the provider error stops further refreshes.');
    await capture('metricool-recovery-' + width);
    await evaluate('document.querySelector("[data-cs-growth-refresh]").click()');
    await until('!document.querySelector("[data-cs-growth-recovery]") && !document.querySelector("[data-cs-growth-refresh]").disabled',
      'A verified successful refresh clears the recovery handoff.');
  }
  await visit(390, true, '?recovery-denied');
  await evaluate(`qa.refreshFailure = { path: '/accounts', code: 'METRICOOL_AUTH_REQUIRED', status: 503, denyRead: true };
    document.querySelector('[data-cs-growth-refresh]').click()`);
  await until('!document.querySelector(".cs-growth-card") && qa.calls.at(-1).method === "GET"', 'Native denial during the recheck purges the private charts.');
  await check('!document.querySelector("[data-cs-growth-recovery]") && !document.querySelector("#mount").textContent.includes("ChicagoShots test brand")',
    'An expired provider grant cannot surface a recovery action when native access is lost.');
  await visit(390, true, '?recovery-brand');
  await evaluate(`qa.refreshFailure = { path: '/refresh', code: 'METRICOOL_BRAND_REQUIRED', status: 409, brandRemoved: true };
    document.querySelector('[data-cs-growth-refresh]').click()`);
  await until('document.querySelector("[data-cs-growth-recovery]") && !document.querySelector(".cs-growth-card")',
    'The verified removed brand gives a settings handoff without its former charts.');
  await check('qa.calls.at(-1).method === "GET" && qa.calls.filter(row => row.url.endsWith("/refresh")).length === 1',
    'The removed brand cannot authorize a remaining provider report request.');
  await visit(390, false, '?auto-live');
  await check(`qa.calls.length === 1 && typeof qa.autoRefresh === "function" &&
    card().querySelector(".cs-growth-live[title]").title.includes("every 15 minutes while visible")`,
  'Fresh data identifies the live check cadence and schedules a visible-page refresh.');
  await evaluate('qa.now += 16 * 60 * 1000; qa.autoRefresh()');
  await until(`qa.calls.filter(row => row.url.endsWith("/refresh")).length === 2 &&
    document.querySelectorAll(".cs-growth-live[data-state=fresh]").length === 2`,
  'The visible dashboard refreshes stale social reports automatically.');
  await check(`card().querySelector(".cs-growth-live[data-state=fresh]").textContent.trim() === "LIVE" &&
    qa.calls.filter(row => row.url.endsWith("/refresh")).every(row => row.method === "POST")`,
  'The live badge returns only after current Metricool refresh results.');
  assert.deepEqual(errors, [], 'No browser errors.');
  assert.deepEqual(external, [], 'Fixture browser only made loopback requests.');
  console.log(JSON.stringify({ ok: true, checks, viewports: [320, 390, 560, 1440], syntheticOnly: true, artifacts }));
} finally {
  socket?.close();
  browser.kill();
  server.closeAllConnections();
  server.close();
}
