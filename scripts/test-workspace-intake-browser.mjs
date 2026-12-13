import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Owned fresh browser, synthetic messages, loopback server. No account or live intake.
const root = fileURLToPath(new URL('../', import.meta.url)), artifacts = path.join(root, 'tmp', 'workspace-intake', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'Chrome required for owned fixture');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), formId = 'F'.repeat(43), receiptId = '12345678-1234-4123-8123-123456789012', requests = [], blocked = [];
let checks = 0, browser, cdp, origin, mode = 'ready', saved = null, publicReceipt = null, failedOnce = false;
const check = (value, label) => { assert.ok(value, label); checks++; };
const config = tenant => ({ ok: true, tenant_id: tenant, canManage: true, form: saved ? { ...saved, formId, shareUrl: `https://app.phantomforce.online/app/intake.html?workspace=${tenant}&form=${formId}`, submissionCount: 0, capacity: 1000, privacy: { text: 'Private to this workspace. Not published.' } } : null });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin), json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/qa-settings') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#090f15}main{padding:14px;max-width:760px;margin:auto;box-sizing:border-box}input,textarea,select{max-width:100%;box-sizing:border-box}.business-form-footer{flex-wrap:wrap}</style></head><body><main id="mount" class="business-hub"></main><script type="module">import{renderWorkspaceIntakeSettings}from'/app/js/workspace-intake-settings.js';window.qa={tenant:'hot-flash-docs',token:'fixture-login'};qa.controller=renderWorkspaceIntakeSettings(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=> 'fixture-session'});</script></body></html>`); return; }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname)); if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { if (!statSync(target).isFile()) throw Error(); res.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : target.endsWith('.html') ? 'text/html' : 'text/css', 'cache-control': 'no-store' }); res.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  const chunks = []; for await (const chunk of req) chunks.push(chunk); const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
  requests.push({ path: url.pathname, method: req.method, authorization: Boolean(req.headers.authorization), body });
  if (url.pathname === '/api/business-workspaces/intake') {
    const tenant = req.headers['x-phantomforce-business'];
    if (mode === 'settings-error') return json(503, { ok: false, error: 'PRIVATE_DIAGNOSTIC' });
    if (req.method === 'POST') saved = { version: 1, enabled: false, title: 'Contact Hot Flash Docs', intro: 'Share a question, review or concern.' };
    if (req.method === 'PATCH') { if (mode === 'settings-conflict') return json(409, { ok: false }); saved = { ...saved, version: saved.version + 1, title: body.title, intro: body.intro, enabled: body.enabled }; }
    return json(200, config(tenant));
  }
  if (url.pathname.startsWith('/api/public/workspace-intake/')) {
    if (mode === 'paused') return json(404, { ok: false });
    if (req.method === 'GET') {
      const studio = mode === 'studio' || mode === 'studio-invalid';
      const form = studio
        ? { preset: 'studio-brief', title: 'Production inquiry', intro: 'Tell the studio about your project.', allowedKinds: mode === 'studio-invalid' ? ['review'] : ['question'], privacy: { text: 'Only the authorized studio team can see your brief.' } }
        : { title: 'Hot Flash Docs <img src=x onerror="window.injected=true">', intro: 'Questions, reviews and concerns go straight to the team.', allowedKinds: ['question', 'review', 'concern'], privacy: { text: 'Private to this workspace. Not published as a testimonial.' } };
      return json(200, { ok: true, form: { ...form, messageMaxLength: 2000 } });
    }
    if (mode === 'honeypot') return json(202, { ok: true, received: false });
    if (mode === 'retry' && !failedOnce) { publicReceipt = body; failedOnce = true; return json(503, { ok: false }); }
    if (publicReceipt) check(JSON.stringify(body) === JSON.stringify(publicReceipt), 'Retry preserves key, exact content and original start time.');
    return json(200, { ok: true, received: true, receiptId, duplicate: Boolean(publicReceipt), quotePublished: false });
  }
  return json(404, {});
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), listeners = new Map(), errors = []; let sequence = 0;
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) listeners.get(message.method)?.(message.params); const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(message.error.message)) : call.resolve(message.result); } });
  return { errors, on: (name, fn) => listeners.set(name, fn), close: () => socket.close(), async send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => reject(Error('Owned browser timeout')), 20_000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{${expression}}`, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function until(expression) { for (let i = 0; i < 100; i++) { if (await evaluate(expression).catch(() => false)) return; await pause(50); } throw Error('Fixture did not settle: ' + expression); }
async function visit(width, settings = false) { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: settings ? origin + '/qa-settings' : `${origin}/app/intake.html?workspace=hot-flash-docs&form=${formId}` }); await until(settings ? `!!document.querySelector('[data-intake-create],[data-intake-settings],[role=alert]')` : `document.querySelector('[data-intake-form]')&&!document.querySelector('[data-intake-title]').textContent.includes('Contact this workspace')||document.querySelector('[role=alert]')`); }
async function capture(name) { check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), name + ' fits viewport'); check(await evaluate(`[...document.querySelectorAll('input,textarea,select,button')].filter(el=>!el.closest('.intake-honeypot')).every(el=>{const r=el.getBoundingClientRect();return !r.width||r.left>=0&&r.right<=innerWidth+1})`), name + ' controls fit'); const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, name + '.png'), Buffer.from(result.data, 'base64')); }
try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(100); check(existsSync(portFile), 'Owned browser launched.');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(res => res.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) blocked.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  for (const width of [320, 390, 1440]) {
    mode = 'ready'; await visit(width); check(await evaluate(`!window.injected&&!document.querySelector('h1 img')&&document.querySelector('h1').textContent.includes('<img')`), 'Public title is literal text.'); await capture('public-' + width);
    await evaluate(`document.querySelector('[name=message]').value='Synthetic private review';document.querySelector('[name=kind]').value='review';document.querySelector('[data-intake-form]').requestSubmit()`);
    await until(`!document.querySelector('[data-intake-complete]').hidden`); check(await evaluate(`document.body.textContent.includes('${receiptId}')&&document.querySelector('[data-intake-form]').hidden&&!document.querySelector('[name=message]').value`), 'Only a durable receipt confirms private delivery and clears the message.'); await capture('received-' + width);
    saved = null; await visit(width, true); await evaluate(`document.querySelector('[data-intake-create]').click()`); await until(`!!document.querySelector('[data-intake-settings]')`); check(saved.enabled === false, 'Creation starts paused.'); await capture('settings-paused-' + width);
    await evaluate(`document.querySelector('[name=enabled]').value='true';document.querySelector('[data-intake-settings]').requestSubmit()`); await until(`document.querySelector('#mount').textContent.includes('settings saved')`); check(saved.enabled, 'Explicit workspace settings enable the form.');
  }
  mode = 'retry'; publicReceipt = null; failedOnce = false; await visit(390); await evaluate(`document.querySelector('[name=message]').value='Synthetic retry';document.querySelector('[data-intake-form]').requestSubmit()`); await until(`!!document.querySelector('[role=alert]')`); check(await evaluate(`!document.querySelector('[data-intake-form]').hidden&&document.querySelector('[name=message]').value==='Synthetic retry'`), 'Ambiguous failure preserves the draft without claiming delivery.'); await evaluate(`document.querySelector('[data-intake-form]').requestSubmit()`); await until(`!document.querySelector('[data-intake-complete]').hidden`);
  mode = 'studio'; publicReceipt = null; await visit(320);
  check(await evaluate(`document.querySelector('[data-intake-kind]').hidden && document.querySelector('[data-intake-message-label]').textContent === 'Project brief' && document.querySelector('[name=message]').getAttribute('aria-describedby') === 'intake-brief-hint' && !document.querySelector('#intake-brief-hint').hidden && document.querySelector('[name=message]').maxLength === 2000`), 'Studio preset presents one required brief with a visible, accessible prompt.');
  check(await evaluate(`document.querySelector('[data-intake-submit-label]').textContent === 'Send project brief' && document.querySelector('[data-intake-privacy]').textContent.includes('authorized studio team')`), 'Studio action and privacy use project brief language.');
  await capture('studio-brief-320');
  await evaluate(`document.querySelector('[name=message]').value='A product film and three cutdowns for March.';document.querySelector('[name=kind]').value='review';document.querySelector('[data-intake-form]').requestSubmit()`);
  await until(`!document.querySelector('[data-intake-complete]').hidden`);
  const brief = requests.at(-1).body;
  check(brief.kind === 'question' && brief.message === 'A product film and three cutdowns for March.' && brief.email === '', 'The original brief uses the supported private submission kind and optional contact.');
  check(await evaluate(`document.querySelector('[data-intake-complete-title]').textContent === 'Project brief received' && document.querySelector('[data-intake-saved-receipt]').textContent.includes('${receiptId}')`), 'Studio confirmation shows a verified receipt.');
  mode = 'studio-invalid'; await visit(320);
  check(await evaluate(`document.querySelector('[data-intake-form]').hidden && !!document.querySelector('[role=alert]')`), 'Studio preset rejects an unexpected submission kind.');
  mode = 'honeypot'; publicReceipt = null; await visit(390); await evaluate(`document.querySelector('[name=message]').value='Synthetic unconfirmed';document.querySelector('[data-intake-form]').requestSubmit()`); await until(`!!document.querySelector('[role=alert]')`); check(await evaluate(`document.querySelector('[data-intake-complete]').hidden`), 'Unconfirmed acceptance never fabricates a receipt.');
  mode = 'paused'; await visit(320); check(await evaluate(`document.querySelector('[data-intake-form]').hidden&&document.body.textContent.includes('not accepting')`), 'Paused public form stays unavailable.'); await capture('paused-320');
  mode = 'settings-error'; await visit(320, true); check(await evaluate(`!!document.querySelector('[data-intake-refresh]')&&!document.body.textContent.includes('PRIVATE_DIAGNOSTIC')`), 'Settings failure has a sanitized retry action.'); await capture('settings-error-320');
  mode = 'ready'; await evaluate(`document.querySelector('[data-intake-refresh]').click()`); await until(`!!document.querySelector('[data-intake-settings]')`); mode = 'settings-conflict'; await evaluate(`document.querySelector('[name=title]').value='Unsaved team title';document.querySelector('[data-intake-settings]').requestSubmit()`); await until(`!!document.querySelector('[role=alert]')`); check(await evaluate(`document.querySelector('[name=title]').value==='Unsaved team title'`), 'Conflict preserves unsaved settings.');
  await evaluate(`qa.tenant='gridiron-queens';window.dispatchEvent(new Event('pf:business-switch-start'))`); check(await evaluate(`document.querySelector('#mount').textContent===''`), 'Workspace switch discards old management UI.');
  check(requests.filter(row => row.path.startsWith('/api/public/')).every(row => !row.authorization), 'Public submission never receives an authenticated session header.'); check(!cdp.errors.length && !blocked.length, 'No external requests or uncaught browser errors.');
  writeFileSync(path.join(artifacts, 'summary.json'), JSON.stringify({ checks, requests: requests.map(({ path, method }) => ({ path, method })), blocked, errors: cdp.errors }, null, 2));
  console.log(JSON.stringify({ ok: true, suite: 'workspace-intake-browser', checks, artifacts, loopbackOnly: true }));
} finally { cdp?.close(); browser?.kill(); server.close(); }
