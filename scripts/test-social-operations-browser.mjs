import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Component integration QA: actual Creator Hub/Analytics modules and production
// styles, disposable Chrome profile, loopback fixtures only. No real login,
// server import, provider request, or existing browser is used.
const root = fileURLToPath(new URL('../', import.meta.url));
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runDir = path.resolve(process.env.PHANTOMFORCE_SOCIAL_BROWSER_ARTIFACTS || path.join(root, 'tmp', 'social-operations', stamp));
mkdirSync(runDir, { recursive: true });
const chromePath = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chromePath, 'Chrome is required for isolated social operations browser QA');
const build = /phantom-live-[\w-]+/.exec(readFileSync(path.join(root, 'app', 'index.html'), 'utf8'))?.[0];
assert.ok(build, 'The production app must declare its build identity');
const storeVersion = readFileSync(path.join(root, 'app', 'js', 'contenthub.js'), 'utf8').match(/from "\.\/store\.js\?v=([^"]+)"/u)?.[1];
assert.ok(storeVersion, 'The Creator Hub session store version must be available');
const requests = [], blockedExternal = [], failedResponses = [], checks = [], publications = new Map(), fixtureModes = new Map(), pendingHistory = new Map();
const platforms = ['youtube', 'instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'pinterest'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let origin;
function evidence(tenantId) {
  const period = 'Latest 8 videos · lifetime counts', observationId = 'qa-retained-observation';
  return { tenantId, accounts: [{ platform: 'youtube', accountId: 'qa-channel', fresh: true, latestObservationId: observationId,
    observedAt: new Date(Date.now() - 60_000).toISOString(), period, metricDefinitions: { views: { label: 'Content views' } },
    topContent: [
      ...Array.from({ length: 8 }, (_, index) => ({ contentId: `qa-post-${index + 1}`, observationId, period,
        title: `Fixture coast post ${index + 1}`, publishedAt: '2026-11-20T10:00:00.000Z',
        url: index === 0 ? 'https://not-youtube.invalid/unsafe' : `https://www.youtube.com/watch?v=qa-post-${index + 1}`,
        metrics: { views: 800 - index * 50 } })),
      { contentId: 'old', observationId: 'old-observation', period, title: 'HIDDEN OLD OBSERVATION', metrics: { views: 99999 } },
      { contentId: 'wrong-period', observationId, period: 'Other period', title: 'HIDDEN OTHER PERIOD', metrics: { views: 99998 } },
    ] }] };
}
function fixtureHtml(tenant, mode) {
  const styles = [...readFileSync(path.join(root, 'app', 'index.html'), 'utf8').matchAll(/<link[^>]+href="(\/app\/[^\"]+\.css[^\"]*)"[^>]*>/g)].map(match => `<link rel="stylesheet" href="${match[1]}">`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}
    <style>body{margin:0}#qa-mount{padding:16px;min-width:0}#qa-notice{margin:16px;padding:12px;border:1px solid #68778b;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}#qa-notice:empty{display:none}</style></head>
    <body><main id="qa-mount"></main><p id="qa-notice" role="status" aria-live="polite"></p><script type="module">
    window.PHANTOM_BUILD=${JSON.stringify(build)};
    const core=await import('/app/js/store.js?v=${storeVersion}');
    const hub=await import('/app/js/contenthub.js?v='+window.PHANTOM_BUILD);
    const fixtureRole=${JSON.stringify(mode === 'uncertain' ? 'owner' : 'member')};
    const createSession=tenant=>core.databaseSessionFromLogin({session:{id:'qa-social-fixture',label:'Isolated social fixture',orgId:tenant,orgRole:fixtureRole,memberships:[{orgId:tenant,role:fixtureRole}]},token:'qa-fixture-token-not-a-real-session'});
    const fixtureSession=createSession(${JSON.stringify(tenant)});
    core.ctx.session=fixtureSession;core.session.set(fixtureSession);
    const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const notices=[];const opts={esc:escapeHtml,notify:(title,message)=>{const text=message||title;notices.push(text);document.querySelector('#qa-notice').textContent=text;}};
    window.qa={ready:true,mode:${JSON.stringify(mode)},tenant:${JSON.stringify(tenant)},core,hub,notices,switchTenant(tenant){const next=createSession(tenant);core.ctx.session=next;core.session.set(next);this.tenant=tenant;this.mount('creator');},mount(kind){document.querySelector('#qa-notice').textContent='';const el=document.createElement('main');el.id='qa-mount';document.querySelector('#qa-mount').replaceWith(el);if(kind==='analytics')hub.renderAnalytics(el,opts);else hub.renderContentHub(el,opts);},posts(){return hub.loadContent().posts;},drafts(){return JSON.parse(core.workspaceStorageGetItem('pf.contenthub.publish.drafts.v1')||'[]');}};
    window.qa.mount('creator');
    </script></body></html>`;
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin), pathname = url.pathname;
  const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); };
  if (pathname === '/qa') {
    fixtureModes.set(url.searchParams.get('tenant'), url.searchParams.get('mode'));
    return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(fixtureHtml(url.searchParams.get('tenant'), url.searchParams.get('mode')));
  }
  if (pathname === '/health') return json(200, { ok: true });
  if (pathname.startsWith('/app/')) {
    const target = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!target.startsWith(path.resolve(root, 'app') + path.sep)) return json(403, { error: 'fixture_path_denied' });
    try {
      if (!statSync(target).isFile()) throw new Error('Not a file');
      const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' }[path.extname(target)] || 'application/octet-stream';
      response.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' }); response.end(readFileSync(target));
    } catch { json(404, { error: 'fixture_static_not_found' }); }
    return;
  }
  let raw = ''; for await (const chunk of request) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const tenant = url.searchParams.get('tenant_id') || body.tenant_id;
  const mode = fixtureModes.get(tenant);
  requests.push({ path: pathname, method: request.method, tenant, business: request.headers['x-phantomforce-business'] || null, body });
  if (pathname === '/api/connections/status') return json(200, { ok: true, tenant_id: tenant, social_publishing: { state: 'ready', publishReady: true, trackingReady: true, supportedChannels: ['facebook'] } });
  if (pathname === '/phantom-ai/content/assets') return json(200, { ok: true, tenant_id: tenant, assets: [] });
  if (pathname === '/api/content-publications' && request.method === 'GET') {
    if (mode === 'delayed-history') return void pendingHistory.set(tenant, () => json(200, { ok: true, tenant_id: tenant, publications: [{ id: 'qa-business-a-published', tenantId: tenant, status: 'published', caption: 'PRIVATE BUSINESS A HISTORY', channels: ['facebook'], postType: 'text', externalSent: true, channelResults: [{ channel: 'facebook', status: 'published', providerPostId: 'qa-private-post', publicUrl: 'https://www.facebook.com/qa-private-post' }] }] }));
    return json(200, { ok: true, tenant_id: tenant, publications: publications.get(tenant) || [] });
  }
  if (pathname === '/api/content-publications' && request.method === 'POST') {
    const existing = (publications.get(tenant) || []).find(item => item.idempotencyKey === body.idempotency_key);
    if (existing) return json(200, { ok: true, tenant_id: tenant, publication: existing });
    const publication = { id: `qa-publication-${requests.length}`, tenantId: tenant, status: body.status,
      channels: body.channels, caption: body.caption, scheduledFor: body.scheduled_for, approvalId: null,
      idempotencyKey: body.idempotency_key, externalSent: false, channelResults: (body.channels || []).map(channel => ({ channel, status: 'pending' })) };
    publications.set(tenant, [...(publications.get(tenant) || []), publication]);
    return json(201, { ok: true, tenant_id: tenant, publication });
  }
  if (/^\/api\/content-publications\/[^/]+\/approve$/.test(pathname)) {
    if (mode === 'uncertain') {
      const publication = (publications.get(tenant) || []).find(item => pathname.endsWith(`/${item.id}/approve`));
      assert.ok(publication, 'Unknown-result fixture requires an existing publication');
      Object.assign(publication, { status: 'publishing', approvalId: body.approval_id, dispatchClaimId: 'qa-one-durable-claim', blockedReason: 'external_outcome_unknown',
        remediation: 'The provider outcome is unknown. Reconcile the existing submission before attempting another post; automatic retry is disabled.' });
      // CDP drops this response after the server has durably claimed the post.
      // Failing at the browser response boundary avoids Chromium's own retry of
      // an HTTP connection closed before it has received any headers.
      await sleep(250); return json(200, { ok: true, tenant_id: tenant, publication });
    }
    return json(403, { ok: false, error: 'manager_approval_required', provider_called: false, outbound_action_executed: false });
  }
  if (pathname === '/phantom-ai/ops/social-analytics/status') return json(200, { ok: true, tenant_id: tenant, can_manage_accounts: false,
    social_analytics: { connectors: platforms.map(id => ({ id, name: id, configured: false, oauthConfigured: false, required: [], scopes: [], reason: 'No connected account in this isolated fixture.' })) } });
  if (pathname === '/phantom-ai/ops/social-analytics/insights') return json(200, { ok: true, insights: mode === 'evidence' ? evidence(tenant) : mode === 'wrong-tenant' ? evidence('qa-other-private-business') : { tenantId: tenant, accounts: [] } });
  return json(503, { ok: false, error: 'isolated_test_api_disabled' });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), pending = new Map(), errors = [];
  let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const handlers = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method) handlers.get(message.method)?.(message.params);
    const task = pending.get(message.id); if (!task) return;
    pending.delete(message.id); clearTimeout(task.timer);
    message.error ? task.reject(new Error(message.error.message)) : task.resolve(message.result);
  });
  return { errors, on: (name, handler) => handlers.set(name, handler), close: () => socket.close(), async send(method, params = {}) {
    await opened; const id = ++sequence;
    return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser call timed out: ${method}`)); }, 20000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression, label) { for (let index = 0; index < 120; index++) { if (await evaluate(expression).catch(() => false)) return; await sleep(100); } throw new Error(label); }
async function screenshot(name) { const image = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); const target = path.join(runDir, `${name}.png`); writeFileSync(target, Buffer.from(image.data, 'base64')); return target; }
async function layout(label) {
  const result = await evaluate(`({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll('#qa-mount *')].filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&getComputedStyle(el).display!=='none'&&r.right>innerWidth+2}).slice(0,6).map(el=>({tag:el.tagName,class:el.className,width:el.getBoundingClientRect().width}))})`);
  await screenshot(label);
  const viewport = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(path.join(runDir, `${label}-viewport.png`), Buffer.from(viewport.data, 'base64'));
  assert.ok(result.scrollWidth <= result.width + 1, `${label} horizontal overflow: ${JSON.stringify(result)}`);
  checks.push({ label, ...result });
}
async function navigate(width, mode, tenant = `qa-social-${mode}-${width}`) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1000, deviceScaleFactor: 1, mobile: width < 500 });
  await cdp.send('Page.navigate', { url: `${origin}/qa?tenant=${tenant}&mode=${mode}` });
  await waitFor(`window.qa?.ready && document.querySelector('[data-ch-pub-schedule-post]')`, 'Creator Hub fixture did not mount');
  await waitFor(`!document.body.textContent.includes('Checking publishing connection')`, 'Publishing readiness never resolved');
  return tenant;
}
let chrome, cdp;
try {
  // --remote-debugging-port=0 writes its actual loopback port into this owned profile.
  const profile = path.join(runDir, 'chrome-profile'); mkdirSync(profile, { recursive: true });
  chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  let debugPort = '';
  for (let index = 0; index < 100 && !debugPort; index++) {
    try { const value = readFileSync(portFile, 'utf8').split('\n')[0].trim(); if (/^[1-9][0-9]{0,4}$/u.test(value) && Number(value) <= 65535) debugPort = value; }
    catch (error) { if (!['ENOENT', 'EBUSY'].includes(error.code)) throw error; }
    if (!debugPort) await sleep(100);
  }
  assert.ok(debugPort, 'Disposable Chrome did not expose a readable debugging port');
  const debugOrigin = `http://127.0.0.1:${debugPort}`;
  const target = await fetch(`${debugOrigin}/json/new?about:blank`, { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }, { urlPattern: '*/api/content-publications/*/approve', requestStage: 'Response' }] });
  cdp.on('Fetch.requestPaused', async event => {
    const allowed = event.request.url.startsWith(`${origin}/`) || event.request.url === 'about:blank' || event.request.url.startsWith('data:');
    if (!allowed) blockedExternal.push(event.request.url);
    let tenant;
    if (allowed && event.responseStatusCode) {
      try { tenant = JSON.parse(event.request.postData || '{}').tenant_id; } catch { /* Non-JSON traffic is never an uncertainty fixture. */ }
    }
    const lostResponse = allowed && event.responseStatusCode && fixtureModes.get(tenant) === 'uncertain';
    if (lostResponse) failedResponses.push(event.request.url);
    await cdp.send(allowed && !lostResponse ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed && !lostResponse ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: lostResponse ? 'Failed' : 'BlockedByClient' }).catch(() => undefined);
  });
  for (const width of [320, 390, 1440]) {
    await navigate(width, 'empty');
    assert.equal(await evaluate('qa.posts().length'), 0, 'Fresh workspaces cannot manufacture thirty-four social posts');
    assert.equal(await evaluate('qa.drafts().length'), 0);
    assert.ok(await evaluate(`!document.body.textContent.includes('officialchicagoshots')`), 'An unrelated workspace cannot inherit a ChicagoShots account handle');
    assert.equal(await evaluate(`document.querySelector('[data-ch-tab="calendar"] .ch-tab-count').textContent`), '0');
    await layout(`creator-empty-${width}`);
    await evaluate(`qa.mount('analytics')`);
    await waitFor(`/No (individual content evidence|current post comparisons) yet/.test(document.body.textContent)`, 'Empty analytics evidence did not resolve');
    assert.ok(await evaluate(`document.body.textContent.includes('No current post comparisons yet')`));
    await layout(`analytics-empty-${width}`);

    const tenant = await navigate(width, 'evidence');
    await evaluate(`qa.mount('analytics')`);
    await waitFor(`document.body.textContent.includes('Fixture coast post 1')`, 'Retained content evidence did not render');
    const evidenceDom = await evaluate(`(()=>{const section=[...document.querySelectorAll('section')].find(el=>el.querySelector('h3')?.textContent==='Recent content comparisons');return {text:section.textContent,items:section.querySelectorAll('li').length,links:[...section.querySelectorAll('li a')].map(a=>({href:a.href,target:a.target,rel:a.rel}))}})()`);
    assert.equal(evidenceDom.items, 6, 'Content comparison must display no more than six retained items');
    assert.match(evidenceDom.text, /Latest 8 videos · lifetime counts/);
    assert.match(evidenceDom.text, /8\/8 (retained|recent) items/);
    assert.match(evidenceDom.text, /do not describe your whole audience|sample only/);
    assert.match(evidenceDom.text, /Up to six shown/);
    assert.doesNotMatch(evidenceDom.text, /HIDDEN OLD|HIDDEN OTHER|Fixture coast post 7|Fixture coast post 8/);
    assert.ok(evidenceDom.links.some(link => link.href === 'https://www.youtube.com/watch?v=qa-post-2'));
    assert.ok(evidenceDom.links.every(link => link.target === '_blank' && link.rel.includes('noopener') && link.rel.includes('noreferrer') && link.href.startsWith('https://www.youtube.com/')));
    assert.match(evidenceDom.text, /public source URL unavailable/, 'Untrusted provider URLs must remain unlinked');
    const insightRequest = requests.findLast(item => item.path.endsWith('/social-analytics/insights'));
    assert.equal(insightRequest.tenant, tenant); assert.equal(insightRequest.business, tenant);
    await layout(`analytics-evidence-${width}`);

    await evaluate(`qa.mount('creator')`);
    const caption = `Retain this exact ${width}px draft\n\nSecond paragraph.`;
    await evaluate(`(()=>{document.querySelector('[data-ch-pub-format="text"]').click();const caption=document.querySelector('[data-ch-pub-caption]');caption.value=${JSON.stringify(caption)};caption.dispatchEvent(new Event('input',{bubbles:true}));const date=new Date(Date.now()+86400000);const local=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);const schedule=document.querySelector('[data-ch-pub-schedule]');schedule.value=local;schedule.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-ch-pub-schedule-post]').click()})()`);
    await waitFor(`qa.notices.length>0`, 'Rejected schedule did not show an action error');
    const denied = await evaluate(`({caption:document.querySelector('[data-ch-pub-caption]').value,notice:qa.notices.at(-1),drafts:qa.drafts(),posts:qa.posts(),button:document.querySelector('[data-ch-pub-schedule-post]').textContent})`);
    assert.equal(denied.caption, caption, 'Denied approval must retain the current composer caption');
    assert.ok(denied.drafts.some(draft => draft.caption === caption), 'Denied approval must retain a recoverable draft');
    assert.ok(denied.drafts.every(draft => !['scheduled','published','publishing'].includes(draft.status)), 'A 403 cannot create a locally approved schedule');
    assert.equal(denied.posts.filter(post => post.status === 'scheduled').length, 0, 'Failed approval cannot enter Planner as approved');
    assert.doesNotMatch(denied.notice, /Schedule approved|submission.*accepted|[a-z]+_[a-z]+/i, 'Action errors must be readable and must not claim success');
    assert.match(denied.notice, /owner|admin|manager|permission|approval/i);
    const approval = requests.findLast(item => /\/approve$/.test(item.path));
    assert.equal(approval.tenant, tenant);
    const createRequest = requests.findLast(item => item.path === '/api/content-publications' && item.method === 'POST');
    assert.equal(createRequest.body.status, 'scheduled');
    assert.ok(Date.parse(createRequest.body.scheduled_for) > Date.now());
    await layout(`schedule-denied-${width}`);
    console.log(`PASS ${width}px: empty workspace, scoped content evidence, denied schedule and draft retention`);
  }
  await navigate(390, 'wrong-tenant'); await evaluate(`qa.mount('analytics')`);
  await waitFor(`document.body.textContent.includes('content evidence belongs to another business')`, 'Mismatched tenant evidence must show an explicit error');
  assert.ok(await evaluate(`!document.body.textContent.includes('Fixture coast post')`), 'Another business\'s evidence must not render');
  await screenshot('analytics-cross-tenant-rejected-390');

  const delayedTenant = await navigate(390, 'delayed-history');
  assert.ok(pendingHistory.has(delayedTenant), 'History race must pause an actual in-flight API response');
  const nextTenant = 'qa-social-next-business';
  await evaluate(`qa.switchTenant(${JSON.stringify(nextTenant)})`);
  await waitFor(`qa.core.currentTenantId()===${JSON.stringify(nextTenant)} && !document.body.textContent.includes('Checking publishing connection')`, 'Business switch did not resolve');
  pendingHistory.get(delayedTenant)(); pendingHistory.delete(delayedTenant);
  await sleep(350);
  assert.equal(await evaluate('qa.posts().length'), 0, 'Late history must not create another business\'s post records');
  assert.ok(await evaluate(`!document.body.textContent.includes('PRIVATE BUSINESS A HISTORY')`), 'Late history must not render another business\'s caption');
  checks.push({ label: 'late-history-after-business-switch', activeTenant: nextTenant, posts: 0 });

  const uncertainTenant = await navigate(390, 'uncertain');
  const uncertainCaption = 'One original submission\n\nKeep this attempt after a lost response.';
  await evaluate(`(()=>{document.querySelector('[data-ch-pub-format="text"]').click();for(const id of ['instagram','linkedin'])document.querySelector('[data-ch-pub-platform="'+id+'"]').click();const caption=document.querySelector('[data-ch-pub-caption]');caption.value=${JSON.stringify(uncertainCaption)};caption.dispatchEvent(new Event('input',{bubbles:true}));const button=document.querySelector('[data-ch-pub-live]');if(button.disabled)throw Error('Fixture must enable the Facebook-only publisher');button.click();button.click()})()`);
  await waitFor(`qa.notices.length>0 && !document.querySelector('[data-ch-pub-live]').disabled`, 'Lost response did not release the composer with an action error');
  const uncertaintyNotice = await evaluate('qa.notices.at(-1)');
  assert.doesNotMatch(uncertaintyNotice, /submission.*accepted|[a-z]+_[a-z]+/i, 'Unknown delivery must display readable uncertainty, never acceptance');
  assert.equal(await evaluate(`document.querySelector('[data-ch-pub-caption]').value`), uncertainCaption);
  const uncertainRequests = () => requests.filter(item => item.tenant === uncertainTenant && item.method === 'POST');
  const approvalCount = () => uncertainRequests().filter(item => /\/approve$/.test(item.path)).length;
  assert.equal(approvalCount(), 1, 'Rapid double-click must dispatch only one approval request');
  assert.equal(failedResponses.length, 1, 'The browser must actually lose the claimed approval response');
  await evaluate(`document.querySelector('[data-ch-pub-live]').click()`);
  await waitFor(`!document.querySelector('[data-ch-pub-live]').disabled`, 'Unknown-result retry left the composer stuck');
  await sleep(350);
  assert.equal(approvalCount(), 1, 'A lost response must not trigger another provider dispatch on retry');
  await navigate(390, 'uncertain', uncertainTenant);
  const editedCaption = 'A new edit must not silently replace the unresolved original submission.';
  await evaluate(`(()=>{const caption=document.querySelector('[data-ch-pub-caption]');caption.value=${JSON.stringify(editedCaption)};caption.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-ch-pub-live]').click()})()`);
  await waitFor(`qa.notices.length>0 && !document.querySelector('[data-ch-pub-live]').disabled`, 'Reloaded unresolved attempt did not show a bounded action result');
  assert.equal(await evaluate(`document.querySelector('[data-ch-pub-caption]').value`), editedCaption, 'Blocked retry must retain the user edit');
  assert.equal(approvalCount(), 1, 'Reload and editing must not bypass an unresolved dispatch claim');
  const creationKeys = uncertainRequests().filter(item => item.path === '/api/content-publications').map(item => item.body.idempotency_key);
  assert.ok(creationKeys.length > 0 && creationKeys.every(Boolean));
  assert.equal(new Set(creationKeys).size, 1, 'Every retry must retain the original workspace-persisted publication id');
  assert.ok(uncertainRequests().filter(item => item.path === '/api/content-publications').every(item => item.body.caption === uncertainCaption), 'Retries must preserve the frozen caption until the earlier outcome is known');
  assert.equal((publications.get(uncertainTenant) || []).length, 1, 'Unknown-result retries cannot create a second publication');
  const retryDraftIds = await evaluate('qa.drafts().map(draft=>draft.id)');
  assert.equal(new Set(retryDraftIds).size, retryDraftIds.length, 'Updating a durable attempt must upsert its existing local draft');
  assert.equal(await evaluate(`document.querySelectorAll('.ch-pub-queue-item').length`), 1, 'One publishing attempt must have one current status card');
  await layout('publish-unknown-result-390');
  checks.push({ label: 'unknown-result-double-click-reload', approvals: approvalCount(), uniquePublicationKeys: new Set(creationKeys).size });
  console.log('PASS unknown delivery: double-click, retry, reload and edited draft preserve one publication identity');
  assert.deepEqual(cdp.errors, [], 'No uncaught browser exceptions');
  assert.ok(requests.filter(item => item.method === 'POST').every(item => item.path === '/api/content-publications' || /\/approve$/.test(item.path)), 'The browser must not attempt a provider call or other mutation');
  writeFileSync(path.join(runDir, 'report.json'), JSON.stringify({ ok: true, build, checks, requests, blockedExternal, failedResponses, limitations: ['Component integration harness uses production modules/styles; full owner-console navigation is covered by the existing browser suite.', 'All API responses and identities are isolated fixtures; this does not claim a real platform delivery.'] }, null, 2));
  console.log(JSON.stringify({ ok: true, report: path.join(runDir, 'report.json') }));
} catch (error) {
  if (cdp) await screenshot('failure').catch(() => undefined);
  const bodyText = cdp ? await evaluate('document.body.innerText').catch(() => '') : '';
  writeFileSync(path.join(runDir, 'report.json'), JSON.stringify({ ok: false, error: error.message, bodyText, browserErrors: cdp?.errors || [], checks, requests, blockedExternal, failedResponses }, null, 2));
  console.error(error.stack); process.exitCode = 1;
} finally {
  cdp?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(1500)]); }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
