import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome is required for the Studio viewport fixture.');
const artifacts = path.join(root, 'tmp', 'chicagoshots-studio-home', new Date().toISOString().replace(/[:.]/gu, '-'));
const profile = path.join(artifacts, 'browser-profile');
mkdirSync(profile, { recursive: true });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const home = `<!doctype html><html lang="en" data-command-os="2040"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/enterprise-workspace.css"><link rel="stylesheet" href="/app/chicagoshots-studio.css">
<body><div class="phantom command-os-enabled" data-phantom><aside class="sidebar"><b>ChicagoShots</b></aside><main class="app-main"><div class="console console-workspace console-workspace-wide"><section class="workspace-page workspace-page-wide workspace-page-first" data-workspace-page="chicagoshots"><div class="workspace-page-body">
<div class="cs-studio cs-studio-home"><header class="cs-dashboard-heading"><div><p class="cs-eyebrow">CHICAGOSHOTs</p><h1>Studio</h1></div><div class="cs-dashboard-actions"><button class="cs-button">Analytics</button><button class="cs-button">Refresh dashboard</button></div></header>
<section class="cs-home-grid"><div class="cs-home-left"><section class="cs-home-calendar"><div data-cs-schedule-slot><section class="cs-schedule"><div class="cs-schedule-heading"><div><h2>Next 5 days</h2><p>Chicago time</p></div><div class="cs-schedule-actions"><button class="cs-button">Refresh</button></div></div><div class="cs-schedule-days">${Array.from({ length: 5 }, (_, i) => `<article class="cs-schedule-day"><h3>Day ${i + 1}</h3><ul><li><strong>Football photo session</strong><span class="cs-schedule-location">Round Lake</span></li><li><strong>Client gallery review</strong></li></ul></article>`).join('')}</div></section></div></section>
<section class="cs-home-metrics"><section class="cs-metrics">${['New website requests', 'Active projects', 'Completed work', 'Pending approvals'].map((label, i) => `<button><span>${label}</span><strong>${[4, 3, 12, 1][i]}</strong><small>Current source</small></button>`).join('')}</section></section></div>
<section class="cs-home-analytics"><div class="cs-dashboard-performance"><section class="cs-growth"><header class="cs-growth-head"><div><h2>Social performance</h2><p>ChicagoShots · Saved reports · 7-day comparisons</p></div></header><div class="cs-growth-selector"><button>Views</button><button>Reach</button></div><div class="cs-growth-grid">${['Instagram', 'Facebook', 'YouTube'].map(name => `<article class="cs-growth-card"><header><h3>${name}</h3></header><strong>Recent performance</strong><div class="cs-growth-chart" style="height:50px"></div></article>`).join('')}</div></section>
<section class="cs-site-panel"><header><div><h2>Website performance</h2><p>ChicagoShots.com · Last 30 days</p></div></header><dl class="cs-site-metrics">${['Visit sessions', 'Page views', 'Inquiry clicks', 'Forms started'].map(name => `<div><dt>${name}</dt><dd>12</dd></div>`).join('')}</dl><div class="cs-website-activity-chart" style="height:42px"></div></section></div></section>
<nav class="cs-operations cs-home-shortcuts"><h2>Operations</h2><div class="cs-operations-grid">${['Clients', 'Projects', 'Invoices', 'Receipts'].map(name => `<button class="cs-operation"><span><strong>${name}</strong></span></button>`).join('')}</div></nav>
<details class="cs-studio-more" data-cs-studio-more><summary>More Studio activity and tools</summary><div class="cs-studio-more-body">${Array.from({ length: 8 }, (_, i) => `<section class="cs-panel" style="min-height:160px">Details ${i + 1}</section>`).join('')}</div></details></div>
</div></section></div></main></div><div class="mobile-admin-taskbar" style="position:fixed;bottom:0;left:0;right:0;height:var(--deck-h,52px);background:#171719"></div></body></html>`;

const cssFiles = new Set(['/app/phantom.css', '/app/enterprise-workspace.css', '/app/chicagoshots-studio.css']);
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/') { response.setHeader('content-type', 'text/html'); response.end(home); return; }
  if (cssFiles.has(url.pathname)) {
    response.setHeader('content-type', 'text/css'); response.end(readFileSync(path.join(root, '.' + url.pathname))); return;
  }
  response.writeHead(url.pathname === '/favicon.ico' ? 204 : 404).end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-extensions', '--disable-background-networking', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
const handlers = new Map();
let sequence = 0;
const errors = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { handlers.delete(id); reject(new Error(`Chrome command timed out: ${method}`)); }, 10000);
    handlers.set(id, message => { clearTimeout(timeout); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
}

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let attempt = 0; attempt < 120 && !existsSync(portFile); attempt++) await pause(50);
  assert.ok(existsSync(portFile), 'Owned headless Chrome started.');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0];
  const target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) { handlers.get(message.id)?.(message); handlers.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
  });
  await send('Page.enable'); await send('Runtime.enable');

  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 600], [390, 550]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: origin + '/?view=' + width + '-' + height });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate('document.querySelector(".cs-studio-home") && document.styleSheets.length >= 3')) break;
      await pause(30);
    }
    await pause(70);
    const state = await evaluate(`(() => {
      const studio = document.querySelector('.cs-studio-home');
      const app = document.querySelector('.app-main');
      const analytics = document.querySelector('.cs-home-analytics');
      return { pageHeight: document.documentElement.scrollHeight, viewport: innerHeight,
        appHeight: app.clientHeight, appScrollHeight: app.scrollHeight,
        studioHeight: studio.clientHeight, studioScrollHeight: studio.scrollHeight,
        analyticsBottom: Math.round(analytics.getBoundingClientRect().bottom),
        studioBottom: Math.round(studio.getBoundingClientRect().bottom),
        overflowY: getComputedStyle(app).overflowY };
    })()`);
    assert.ok(state.pageHeight <= state.viewport + 1, `${width}x${height}: the page gained vertical scroll (${JSON.stringify(state)}).`);
    assert.ok(state.appScrollHeight <= state.appHeight + 1, `${width}x${height}: the app shell gained vertical scroll (${JSON.stringify(state)}).`);
    assert.ok(state.studioScrollHeight <= state.studioHeight + 1, `${width}x${height}: Studio overflows its viewport (${JSON.stringify(state)}).`);
    assert.ok(state.analyticsBottom <= state.studioBottom + 1, `${width}x${height}: analytics fall below Studio (${JSON.stringify(state)}).`);
    assert.equal(state.overflowY, 'hidden', `${width}x${height}: the workspace must not add an app scrollbar.`);
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 600, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: origin + '/?overlay=1' });
  for (let attempt = 0; attempt < 120; attempt++) { if (await evaluate('document.querySelector(".cs-studio-more")')) break; await pause(30); }
  await pause(100);
  const overlay = await evaluate(`(() => { const details = document.querySelector('.cs-studio-more'); details.open = true;
    return { pageHeight: document.documentElement.scrollHeight, viewport: innerHeight,
      scrollHeight: details.scrollHeight, clientHeight: details.clientHeight,
      overflowY: getComputedStyle(details).overflowY }; })()`);
  assert.ok(overlay.pageHeight <= overlay.viewport + 1, `Opening More Studio must not restore page scrolling: ${JSON.stringify(overlay)}.`);
  assert.ok(overlay.scrollHeight > overlay.clientHeight, 'Long Studio details should scroll inside their overlay.');
  assert.equal(overlay.overflowY, 'auto', 'The detail overlay owns its scroll area.');
  assert.deepEqual(errors, [], 'The viewport fixture has no browser errors.');
  console.log('ChicagoShots Studio fills desktop and phone viewports; details scroll inside the overlay.');
} finally {
  try { socket?.close(); } catch {}
  browser.kill();
  server.close();
}
