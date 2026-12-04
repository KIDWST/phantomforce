import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Full actual app and native client, fresh hidden Chrome, synthetic loopback
// API only. This is not admin-static-server: no recovery/launcher exists here.
const root = fileURLToPath(new URL('../', import.meta.url));
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const artifacts = path.join(root, 'tmp', 'ai-readiness-browser', stamp);
mkdirSync(artifacts, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chromePath, 'A local Chrome executable is required.');
let mode = 'configured', tenant = 'client-chicagoshots', hold = false, held = [], checks = 0, browser, cdp;
const requests = [], failures = [], screenshots = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (value, label) => { assert.ok(value, label); checks++; };
const freePort = () => new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); });
function runtimePayload(scope) {
  const api = ['configured', 'verified'].includes(mode), route = { mode: mode === 'unreachable' ? 'single' : 'smart', primary_provider_id: api ? 'deepseek_api' : 'hermes', allowed_provider_ids: [api ? 'deepseek_api' : 'hermes'], models: { deepseek_api: 'test-model', hermes: 'automatic' }, fallback_enabled: mode !== 'unreachable' };
  return { ok: true, tenant_id: scope, source: mode === 'configured' ? 'default' : 'saved', can_manage: true,
    config: { ...route, tenant_id: scope, version: 1, phantom_bot: { ...route } },
    provider_manager: { providers: api ? [{ display_id: 'deepseek', status: mode === 'verified' ? 'online' : 'offline', truth_state: mode === 'verified' ? 'real' : 'configured', credential_configured: true }] : [] },
    provider_credentials: api ? { deepseek_api: { configured: true } } : {}, audit: [] };
}
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' }); response.end(JSON.stringify(body)); };
  if (url.pathname === '/health') return json(200, { ok: true, service: 'synthetic-ai-readiness-fixture', provider_called: false });
  if (url.pathname === '/session') return json(200, { ok: true, session: { id: 'ai-readiness-fixture' } });
  if (url.pathname === '/app/index.html') {
    const identity = { role: 'admin', name: 'Synthetic operator', ws: tenant, sessionId: 'ai-readiness-fixture', userId: 'synthetic-operator', canManageAccess: true };
    const setup = `<script>localStorage.setItem('pf.session.v3',${JSON.stringify(JSON.stringify(identity))});sessionStorage.setItem('pf.live.sessionToken.v1','synthetic-browser-token');localStorage.setItem('pf.workspaceProfile.v1','business');localStorage.setItem('pf.settings.tab.v1','model');</script>`;
    let html = readFileSync(path.join(root, 'app/index.html'), 'utf8');
    // The actual workspace storage key is intentionally initialized through
    // its real helper once the app is loaded; defaults include Hermes as well.
    html = html.replace(/<head>/u, '<head>' + setup);
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end(html); return;
  }
  if (!url.pathname.startsWith('/app/')) {
    requests.push({ path: url.pathname, query: url.search, method: request.method, tenant: request.headers['x-phantomforce-business'], nativeSession: request.headers['x-phantomforce-session'] });
    if (url.pathname === '/phantom-ai/runtime/config' && request.method === 'GET') {
      const scope = request.headers['x-phantomforce-business'];
      if (mode === 'native-auth') return json(401, { ok: false, error: 'Unauthorized' });
      const deliver = () => json(200, runtimePayload(scope));
      if (hold) held.push(deliver); else deliver(); return;
    }
    if (url.pathname === '/phantom-ai/hermes/backend' && request.method === 'GET') {
      if (mode === 'connection-required') return json(409, { ok: false, code: 'BUSINESS_AI_CONNECTION_REQUIRED', error: 'Conflict' });
      if (mode === 'unreachable') return json(503, { ok: false, error: 'Unavailable' });
      return json(200, { ok: true, backend: { online: true, version: 'synthetic', current_provider: '', current_model: '', providers: mode === 'runtime-configured' ? [{ id: 'synthetic-provider', authenticated: true, models: [{ id: 'test-model' }] }] : [], toolsets: [], skills: { count: 0, names: [] }, tools_available: 0, features: [] } });
    }
    return json(503, { ok: false, error: 'isolated_fixture_api_unavailable' });
  }
  const target = path.resolve(root, '.' + decodeURIComponent(url.pathname));
  if (!target.startsWith(path.join(root, 'app') + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    if (!statSync(target).isFile()) throw new Error('Not a regular file');
    response.writeHead(200, { 'content-type': ({ '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html', '.json': 'application/json', '.woff2': 'font/woff2' })[path.extname(target)] || 'application/octet-stream', 'cache-control': 'no-store' }); response.end(readFileSync(target));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`, debugPort = await freePort();
function connect(url) {
  const socket = new WebSocket(url), pending = new Map(), errors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (!pending.has(message.id)) return; const entry = pending.get(message.id); pending.delete(message.id); clearTimeout(entry.timer); message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result); });
  return { errors, close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression, label) { for (let i = 0; i < 120; i++) { try { if (await evaluate(expression)) return; } catch {} await pause(100); } throw new Error(label); }
async function screenshot(label) { await waitFor(`!document.querySelector('.os-poweron')`, 'The actual opening overlay did not finish.'); await pause(850); const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const output = path.join(artifacts, label + '.png'); writeFileSync(output, Buffer.from(result.data, 'base64')); screenshots.push(output); }
async function boot(expected) {
  await cdp.send('Page.navigate', { url: base + '/app/index.html' });
  await waitFor(`document.querySelector('[data-phantom]')?.hidden===false&&document.querySelector('[data-os-system-health]')?.textContent===${JSON.stringify(expected)}`, `Actual full shell did not settle on ${expected}`);
  check(await evaluate(`document.querySelector('[data-os-system-health]').textContent===${JSON.stringify(expected)}`), 'Full actual shell label: ' + expected);
  check(await evaluate(`!document.querySelector('[data-os-system-health]').textContent.match(/ready|connected|AI brain unavailable/i)`), 'Status does not turn runtime or stored key into chat readiness.');
}
try {
  browser = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${debugPort}`, '--remote-allow-origins=*', `--user-data-dir=${path.join(os.tmpdir(), 'pf-ai-readiness-' + process.pid + '-' + stamp)}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target;
  for (let i = 0; i < 100; i++) { try { target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json()); break; } catch { await pause(100); } }
  assert.ok(target?.webSocketDebuggerUrl, 'Owned Chrome debugging endpoint did not start.'); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Network.setBlockedURLs', { urls: ['https://*', 'ws://*', 'wss://*', 'http://localhost:*', 'http://127.0.0.1:5190/*', 'http://127.0.0.1:5177/*', 'http://127.0.0.1:8642/*', 'http://127.0.0.1:11434/*'] });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const real=fetch.bind(window);window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);return url.origin===location.origin?real(input,init):Promise.resolve(new Response('{"ok":false,"error":"external_fixture_disabled"}',{status:503,headers:{'content-type':'application/json'}}));};})();` });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await boot('AI configured · Not verified');
  const first = requests.filter(r => ['/phantom-ai/runtime/config', '/phantom-ai/hermes/backend'].includes(r.path));
  check(first.every(r => r.method === 'GET'), 'Actual first-load status hydration sends only GETs.');
  check(first.every(r => r.tenant === 'client-chicagoshots' && r.nativeSession === 'ai-readiness-fixture'), 'Actual clients bind both business and native session.');
  check(first.some(r => r.path === '/phantom-ai/hermes/backend' && r.query === '?refresh=false'), 'Actual first load reads Hermes without forced refresh.');
  check(!requests.some(r => /providers\/refresh|\/chat|\/respond|\/credentials/u.test(r.path)), 'First load does not invoke providers, prompts, or credential changes.');
  await screenshot('configured-1440');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  await evaluate(`location.hash='#page/settings'`);
  await waitFor(`document.querySelector('[data-ai-runtime-refresh]')`, 'Gateway settings did not render in actual mobile shell.');
  check(await evaluate(`document.documentElement.scrollWidth<=innerWidth+2`), '390px actual Gateway page has no document overflow.');
  check(await evaluate(`document.querySelector('[data-ai-runtime-refresh]').textContent==='Check AI connection'`), 'Business retry is a scoped connection check.');
  await screenshot('configured-gateway-390');
  const beforeRetry = requests.length;
  await evaluate(`document.querySelector('[data-ai-runtime-refresh]').click()`); await pause(500);
  const retry = requests.slice(beforeRetry).filter(r => ['/phantom-ai/runtime/config', '/phantom-ai/hermes/backend', '/phantom-ai/runtime/providers/refresh'].includes(r.path));
  check(retry.some(r => r.path === '/phantom-ai/runtime/config'), 'Explicit business retry rereads current native config.');
  check(retry.every(r => r.method === 'GET' && r.path !== '/phantom-ai/runtime/providers/refresh'), 'A customer retry never sweeps shared host providers.');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  for (const [nextMode, expected] of [['runtime-configured', 'AI configured · Not verified'], ['runtime-no-model', 'Connect business AI'], ['connection-required', 'Connect business AI'], ['unreachable', 'Hermes Live · Connection unavailable'], ['native-auth', 'Sign in to check AI'], ['verified', 'AI available · Health verified']]) {
    mode = nextMode; await boot(expected);
    if (mode === 'runtime-no-model' || mode === 'native-auth') await screenshot(mode + '-1440');
  }
  // Start a held current request, then invalidate the sign-in in the actual
  // browser. Even if the fake server completes later, no old state can return.
  mode = 'runtime-configured'; await boot('AI configured · Not verified'); hold = true;
  await evaluate(`(()=>{window.__readinessPending=import('/app/js/ai-runtime.js?v='+window.PHANTOM_BUILD).then(m=>m.loadAiRuntimeConfig({force:true})).catch(e=>e.code);return true})()`);
  for (let i = 0; i < 30 && !held.length; i++) await pause(50);
  check(held.length > 0, 'Held native status request reached the owned fixture.');
  await evaluate(`window.dispatchEvent(new Event('pf:session-change'))`); hold = false; for (const deliver of held.splice(0)) deliver();
  await waitFor(`window.__readinessPending&&typeof window.__readinessPending.then==='function'`, 'Held request promise disappeared.');
  check(await evaluate(`window.__readinessPending`)==='AI_SCOPE_CHANGED', 'Actual browser rejects a late status after session invalidation.');
  check(await evaluate(`import('/app/js/ai-runtime.js?v='+window.PHANTOM_BUILD).then(m=>m.getAiRuntimeState().config===null)`), 'Actual private readiness cache is empty after invalidation.');
  check(cdp.errors.length === 0, 'No uncaught browser exceptions: ' + cdp.errors.join('; '));
} catch (error) { failures.push(error.stack); try { if (cdp) { writeFileSync(path.join(artifacts, 'failure.txt'), await evaluate('document.body.innerText')); await screenshot('failure'); } } catch {} }
finally {
  hold = false; for (const deliver of held.splice(0)) { try { deliver(); } catch {} }
  cdp?.close();
  if (browser && browser.exitCode === null) { const exited = new Promise(resolve => browser.once('exit', resolve)); browser.kill(); await Promise.race([exited, pause(2500)]); }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
const report = { ok: !failures.length, checks, failures, screenshots, requests, api: 'owned synthetic loopback only; no admin-static-server/recovery/provider/native services' };
writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ok: report.ok, checks, failures, report: path.join(artifacts, 'report.json') }));
if (failures.length) process.exitCode = 1;
