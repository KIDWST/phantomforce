/* Actual Analytics module, fresh headless Chrome and loopback fixtures only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url)), runDir = path.join(root, 'tmp', 'social-multi-analytics', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(runDir, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chromePath, 'An isolated Chrome executable is required');
const build = /phantom-live-[\w-]+/.exec(readFileSync(path.join(root, 'app/index.html'), 'utf8'))[0], storeVersion = readFileSync(path.join(root, 'app/js/contenthub.js'), 'utf8').match(/from "\.\/store\.js\?v=([^"]+)"/u)?.[1], ids = ['A'.repeat(43), 'B'.repeat(43)], tenant = 'qa-multi-analytics';
assert.ok(storeVersion, 'The Creator Hub session store version must be available');
const requests = [], blocked = [], checks = []; let mode = 'ok', origin, chrome, cdp;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function status() { return { ok: true, tenant_id: tenant, can_manage_accounts: true, social_connections: { schemaVersion: 3, providers: ['tiktok', 'x', 'linkedin', 'pinterest'].map(provider => {
  const accounts = provider === 'x' ? ids.map((connectionId, index) => ({ provider, connectionId, revision: 1, canReconnect: true, connectionStatus: mode === 'reauth-b' && index ? 'REAUTH_REQUIRED' : 'CONNECTED', capabilityStatus: 'ANALYTICS_READY', displayName: `Private ${index ? 'Beta' : 'Alpha'}`, username: `private-${index}`, accountId: String(101 + index), connectionUpdatedAt: '2026-12-02T10:00:00.000Z', customerMessage: 'Ready', grantedCapabilities: ['account_metrics'] })) : [];
  return { provider, name: provider, globallyAvailable: true, accounts, pendingAttempts: [], setup: { state: 'app_available', maxAccounts: 16, reservedCount: accounts.length, remainingSlots: 16 - accounts.length, canConnect: true } };
}) } }; }
function html() {
  const styles = [...readFileSync(path.join(root, 'app/index.html'), 'utf8').matchAll(/<link[^>]+href="(\/app\/[^\"]+\.css[^\"]*)"[^>]*>/g)].map(match => `<link rel="stylesheet" href="${match[1]}">`).join('');
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<style>body{margin:0}#mount{padding:16px;min-width:0}</style><main id="mount"></main><script type="module">
    window.PHANTOM_BUILD=${JSON.stringify(build)}; const core=await import('/app/js/store.js?v=${storeVersion}'); const hub=await import('/app/js/contenthub.js?v='+window.PHANTOM_BUILD);
    const active=core.databaseSessionFromLogin({session:{id:'qa-multi-session',label:'Synthetic isolated fixture',orgId:${JSON.stringify(tenant)},orgRole:'owner',memberships:[{orgId:${JSON.stringify(tenant)},role:'owner'}]},token:'qa-not-a-real-session'});core.ctx.session=active;core.session.set(active);
    hub.saveSocialAccounts([{id:'x',name:'X',color:'#6688aa',handle:'public-reference',connectMode:'manual',publishTargetId:'user-selected-public-target',enabled:false}]);
    const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    window.qa={core,hub};hub.renderAnalytics(document.querySelector('#mount'),{esc:escape});window.qa.ready=true;
  </script>`;
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin), pathname = url.pathname;
  const json = (value, code = 200) => { response.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); };
  if (pathname === '/qa') { response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); return response.end(html()); }
  if (pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(pathname)); if (!target.startsWith(path.resolve(root, 'app') + path.sep)) return json({ ok: false }, 403);
    try { if (!statSync(target).isFile()) throw Error(); response.writeHead(200, { 'content-type': ({ '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' })[path.extname(target)] || 'application/octet-stream' }); return response.end(readFileSync(target)); } catch { return json({ ok: false }, 404); }
  }
  let raw = ''; for await (const part of request) raw += part; const body = raw ? JSON.parse(raw) : {};
  requests.push({ path: pathname, method: request.method, body, business: request.headers['x-phantomforce-business'] });
  if (pathname.endsWith('/social-analytics/status')) return mode === 'unauthorized' ? json({ ok: false, error: 'PRIVATE RAW DIAGNOSTICS' }, 401) : json(status());
  if (pathname.endsWith('/social-analytics/insights')) return json({ ok: true, tenant_id: tenant, insights: { tenantId: tenant, accounts: [] } });
  if (pathname.endsWith('/social-analytics/sync')) {
    if (mode === 'fail-b' && body.connectionId === ids[1]) { mode = 'reauth-b'; return json({ ok: false, error: 'PRIVATE RAW DIAGNOSTICS' }, 503); }
    const index = ids.indexOf(body.connectionId); if (index < 0 || body.expectedRevision !== 1 || body.platform !== 'x') return json({ ok: false }, 409);
    return json({ ok: true, tenant_id: tenant, connectionId: ids[index], revision: 1, analytics: { schemaVersion: 2, platform: 'x', accountId: String(101 + index), connectionIncarnation: ids[index], connectionRevision: 1, connectionUpdatedAt: '2026-12-02T10:00:00.000Z', syncedAt: new Date().toISOString(), followers: index ? 200 : 0, likes: index + 1, source: 'Synthetic account read', metricDefinitions: {}, seriesKind: 'none' } });
  }
  return json({ ok: false }, 503);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), pending = new Map(), errors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const handlers = new Map(); socket.addEventListener('message', event => { const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method) handlers.get(message.method)?.(message.params); const task = pending.get(message.id); if (!task) return; pending.delete(message.id); clearTimeout(task.timer); message.error ? task.reject(Error(message.error.message)) : task.resolve(message.result);
  });
  return { errors, close: () => socket.close(), on: (name, action) => handlers.set(name, action), async send(method, params = {}) { await opened; const id = ++sequence; return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error(`Browser timeout ${method}`)), 20000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression, label) { for (let count = 0; count < 120; count++) { if (await evaluate(expression).catch(() => false)) return; await sleep(100); } throw Error(label); }
async function screenshot(name) { const image = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(runDir, name + '.png'), Buffer.from(image.data, 'base64')); }
try {
  const profile = path.join(runDir, 'chrome-profile'); mkdirSync(profile, { recursive: true });
  chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let port; for (let count = 0; !port && count < 100; count++) { try { port = readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch {} if (!port) await sleep(100); }
  assert.match(port || '', /^[1-9][0-9]{0,4}$/); const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(response => response.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', async event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); await cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {}); });
  for (const width of [390, 1440]) {
    mode = 'ok'; await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa' });
    await waitFor(`window.qa?.ready && document.querySelectorAll('.an-channel-metrics').length===2 && !document.body.textContent.includes('Syncing…')`, 'Two actual Analytics accounts did not report');
    assert.ok(await evaluate(`document.body.textContent.includes('Private Alpha') && document.body.textContent.includes('Private Beta')`)); checks.push(`names-${width}`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-an-sync^="x:"]').length`), 2); checks.push(`exact-buttons-${width}`);
    const saved = await evaluate(`({profiles:qa.hub.loadSocialAccounts(),all:JSON.stringify([...Object.entries(localStorage),...Object.entries(sessionStorage)])})`);
    assert.equal(saved.profiles.find(row => row.id === 'x').publishTargetId, 'user-selected-public-target'); assert.ok(!saved.all.includes(ids[0]) && !saved.all.includes(ids[1]) && !saved.all.includes('Private Alpha')); checks.push(`no-private-persistence-${width}`);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth+1')); checks.push(`layout-${width}`); await screenshot(`two-accounts-${width}`);
    const before = requests.filter(row => row.path.endsWith('/sync')).length; mode = 'fail-b'; await evaluate(`document.querySelector('[data-an-sync="x:${ids[1]}"]').click()`);
    await waitFor(`document.querySelectorAll('.an-channel-metrics').length===1 && document.body.textContent.includes('Review the selected account')`, 'B failure did not preserve authorized A');
    assert.deepEqual(requests.filter(row => row.path.endsWith('/sync')).slice(before).map(row => row.body.connectionId), [ids[1]]); checks.push(`selected-B-only-${width}`);
    assert.ok(await evaluate(`!document.body.textContent.includes('PRIVATE RAW DIAGNOSTICS') && document.body.textContent.includes('Private Alpha')`)); checks.push(`sibling-survival-${width}`); await screenshot(`B-attention-${width}`);
    mode = 'unauthorized'; await evaluate(`document.querySelector('[data-an-sync="x:${ids[0]}"]').click()`);
    await waitFor(`!document.body.textContent.includes('Private Alpha') && !document.body.textContent.includes('Private Beta')`, 'Sign-out did not clear private account identities'); checks.push(`authority-cleared-${width}`);
  }
  assert.ok(requests.every(row => !/publish|revoke|oauth\/token/.test(row.path))); assert.equal(cdp.errors.length, 0, cdp.errors.join('\n'));
  const report = { ok: true, checks: checks.length, blockedExternalRequests: blocked.length, syntheticHttpOnly: true, artifacts: runDir }; writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} finally { cdp?.close(); chrome?.kill(); await new Promise(resolve => server.close(resolve)); }
