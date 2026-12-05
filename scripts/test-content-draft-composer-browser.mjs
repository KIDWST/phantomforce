import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The real composer/model/native client and production styles run in a fresh,
// owned headless profile. Every API response and original file is synthetic.
// CSP plus CDP interception prohibit provider or other external requests.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp', 'content-draft-composer-browser', new Date().toISOString().replace(/[:.]/gu, '-'));
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An owned hidden Chrome is required.');
assert.ok(existsSync(path.join(root, 'app/js/content-draft-composer.js')), 'The actual composer must exist.');
mkdirSync(artifacts, { recursive: true });
const prefix = '/api/business-workspaces/metricool-publisher', tenant = 'client-chicagoshots';
const networks = ['instagram', 'facebook', 'youtube', 'tiktok'];
const canonical = 'https://app.phantomforce.online', state = 'S'.repeat(43), attemptId = 'A'.repeat(43), reviewId = 'R'.repeat(43), digest = 'a'.repeat(64);
const documents = new Map(), requests = [], external = [], serverErrors = [], layouts = [];
let origin, browser, cdp, checks = 0;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition, label) => { assert.ok(condition, label); checks++; };
const clone = value => structuredClone(value);
function doc(key) {
  if (!documents.has(key)) documents.set(key, { version: 7, state: 'ready', canManage: true, working: null, localDrafts: null, drafts: [], submissions: [], revisions: new Map(), held: [], holdSave: false, holdSchedule: false, failSchedule: false });
  return documents.get(key);
}
function metadata(data) {
  const brand = { id: 'synthetic-composer-brand', name: 'Synthetic ChicagoShots publishing', timezone: 'America/Chicago' };
  return { ok: true, tenant_id: tenant, canManage: data.canManage, connection: { version: data.version, state: data.state,
    pending: data.state === 'authorizing', brands: data.state === 'disconnected' ? [] : [brand], selectedBrand: data.state === 'disconnected' ? null : brand,
    accounts: networks.map(network => ({ network, accountId: 'synthetic-account-' + network, name: 'Synthetic ' + network })),
    capabilities: { supported: true, networks, formats: { instagram: ['reel', 'post', 'story'], facebook: ['reel', 'post', 'story'], youtube: ['short', 'video'], tiktok: ['video'] } }, quota: { used: null, limit: null } }, submissions: data.submissions, savedDrafts: data.drafts };
}
function html(key) {
  const data = doc(key);
  return `<!doctype html><html lang="en" data-command-os="2040" data-business="client-chicagoshots"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/command-os.css"><link rel="stylesheet" href="/app/content-drafts.css"><style>body{margin:0;display:block!important;background:#080f18;color:#e8edf5;font-family:system-ui,sans-serif}main{width:100%;min-width:0;box-sizing:border-box;padding:14px}</style></head><body><main id="mount"></main><script type="module">
import {mountContentDraftWorkspace} from '/app/js/content-draft-composer.js';
window.qa={key:${JSON.stringify(key)},tenant:${JSON.stringify(tenant)},scope:'synthetic-owner:chicagoshots',token:'synthetic-fixture-login',session:${JSON.stringify(data.session || 'synthetic-fixture-session')},identity:{userId:'synthetic-fixture-owner'},publisherEnabled:${JSON.stringify(data.publisherEnabled !== false)},working:${JSON.stringify(data.working)},drafts:${JSON.stringify(data.localDrafts || data.drafts.map(row => row.draft || row))},legacy:${JSON.stringify(data.legacy || [])},nativeCalls:[],deleteWrites:[],confirmations:[],confirmReturn:true,workingWrites:[],draftWrites:[],prepared:[],imports:[],signals:[],popups:[],messages:[],draftPreparationInputs:[],draftIdMap:${JSON.stringify(data.draftIdMap || {})},holdDraft:${JSON.stringify(Boolean(data.holdDraft))},failDraft:${JSON.stringify(Boolean(data.failDraft))},holdImport:false,holdPrepare:false};
qa.assets=Array.from({length:75},(_,i)=>({id:'asset-'+String(i).padStart(2,'0'),title:'Synthetic original '+String(i).padStart(2,'0'),type:'video/mp4'}));
qa.assets.push(...${JSON.stringify(data.extraAssets || [])});
qa.assets[31].title='Synthetic original 31 <img src=x onerror="window.injected=true">';
qa.facade={location:{origin:${JSON.stringify(key === 'noncanonical' ? 'https://phantomforce.online' : canonical)}},confirm:text=>{qa.confirmations.push(text);return qa.confirmReturn},
addEventListener(name,listener){if(name==='message')qa.messages.push(listener);else window.addEventListener(name,listener)},
removeEventListener(name,listener){if(name==='message')qa.messages=qa.messages.filter(row=>row!==listener);else window.removeEventListener(name,listener)},
open(url,name,features){const popup={location:{href:url},closed:false,close(){this.closed=true}};qa.popups.push(popup);return qa.blockPopup?null:popup}};
qa.emit=(overrides={})=>{const event={origin:${JSON.stringify(canonical)},source:qa.popups.at(-1),data:{type:'phantomforce:metricool-publisher:callback',state:${JSON.stringify(state)},code:'synthetic-authorization-code'},...overrides};for(const listener of qa.messages)listener(event)};
qa.prepareDraft=async(snapshot,assertScope)=>{assertScope();qa.draftPreparationInputs.push(structuredClone(snapshot));if(qa.holdDraft)await new Promise(resolve=>qa.releaseDraft=resolve);assertScope();if(qa.failDraft)throw Error('The original could not be privately backed up. Keep this draft in this browser and retry.');
const result=structuredClone(snapshot),mapId=id=>qa.draftIdMap[id]||id;result.shared.mediaIds=result.shared.mediaIds.map(mapId);result.shared.thumbnailId=mapId(result.shared.thumbnailId);for(const network of Object.values(result.networks)){if(Object.hasOwn(network,'mediaIds'))network.mediaIds=network.mediaIds.map(mapId);if(Object.hasOwn(network,'thumbnailId'))network.thumbnailId=mapId(network.thumbnailId)}assertScope();qa.assets=qa.assets.map(asset=>({...asset,id:mapId(asset.id)}));return result};
qa.mount=()=>{qa.controller=mountContentDraftWorkspace(document.querySelector('#mount'),{
getScope:()=>qa.scope,getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,getIdentity:()=>qa.identity,
publisherEnabled:qa.publisherEnabled,legacyDrafts:()=>structuredClone(qa.legacy),onNative:id=>qa.nativeCalls.push(id),
loadDrafts:()=>structuredClone(qa.drafts),loadWorking:()=>structuredClone(qa.working),
deleteDraft:id=>{qa.deleteWrites.push(id);qa.drafts=qa.drafts.filter(row=>row.id!==id);window.persistFixtureDraft(JSON.stringify({key:qa.key,localDrafts:qa.drafts}))},
saveWorking:value=>{qa.working=structuredClone(value);qa.workingWrites.push(structuredClone(value));window.persistFixtureDraft(JSON.stringify({key:qa.key,working:qa.working}))},
saveDraft:value=>{const saved=structuredClone(value);qa.draftWrites.push(saved);qa.drafts=[saved,...qa.drafts.filter(row=>row.id!==saved.id)];window.persistFixtureDraft(JSON.stringify({key:qa.key,localDrafts:qa.drafts}))},
getAssets:()=>structuredClone(qa.assets),
prepareDraft:qa.key==='optional-prepare-draft'?undefined:qa.prepareDraft,
async importFiles(files,assertScope){assertScope();qa.imports.push(files.map(file=>({name:file.name,type:file.type,size:file.size})));if(qa.holdImport)await new Promise(resolve=>qa.releaseImport=resolve);assertScope();const added=files.map((file,i)=>({id:'imported-'+i,title:file.name,type:file.type}));qa.assets.push(...added);return added},
async prepareMedia(ids,assertScope){assertScope();qa.prepared.push([...ids]);if(qa.holdPrepare)await new Promise(resolve=>qa.releasePrepare=resolve);assertScope();return ids.map(id=>({localId:id,assetId:'native-'+id,assetVersion:1}))},
windowObject:qa.facade,fetcher:(url,options)=>{qa.signals.push(options.signal);return fetch(url,{...options,headers:{...options.headers,'x-fixture-case':qa.key}})}
})};qa.mount();
</script></body></html>`;
}
const server = createServer((request, response) => { void (async () => {
  const url = new URL(request.url, origin);
  const json = (status, value) => { if (!response.destroyed) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); } };
  if (url.pathname === '/qa') {
    response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'", 'referrer-policy': 'no-referrer' });
    response.end(html(url.searchParams.get('case'))); return;
  }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!target.startsWith(path.join(root, 'app') + path.sep)) return json(403, {});
    try { assert.ok(statSync(target).isFile()); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { json(404, {}); } return;
  }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  assert.ok(url.pathname === prefix || url.pathname.startsWith(prefix + '/'), 'Only synthetic publisher API routes exist.');
  const key = request.headers['x-fixture-case'], data = doc(key); let raw = '';
  for await (const chunk of request) { raw += chunk; assert.ok(raw.length <= 256 * 1024, 'Fixture bodies are bounded.'); }
  const body = raw ? JSON.parse(raw) : undefined;
  requests.push({ key, method: request.method, path: url.pathname, body });
  assert.equal(request.headers['x-phantomforce-business'], tenant);
  assert.equal(request.headers.authorization, 'Bearer synthetic-fixture-login');
  assert.equal(request.headers['x-phantomforce-session'], data.session || 'synthetic-fixture-session');
  if (data.denial) return json(data.denial, { ok: false, code: 'FORBIDDEN', error: 'PRIVATE_SYNTHETIC_PROVIDER_DETAIL' });
  if (request.method === 'GET' && url.pathname === prefix) { if (data.holdStatus) { data.holdStatus = false; data.held.push(() => json(200, metadata(data))); return; } return json(200, metadata(data)); }
  assert.equal(request.method, 'POST');
  if (url.pathname === prefix + '/drafts/delete') {
    assert.equal(body.expectedRevision, data.revisions.get(body.draftId), 'Deletion carries the exact saved native revision.');
    if (data.deleteFail) return json(409, { ok: false, code: 'CONFLICT' });
    data.version++; data.drafts = data.drafts.filter(row => row.draftId !== body.draftId);
    const value = { ok: true, tenant_id: tenant, connection: { version: data.version }, draftId: body.draftId, deleted: true };
    if (data.holdDelete) { data.holdDelete = false; data.held.push(() => json(200, value)); return; }
    return json(200, value);
  }
  if (url.pathname === prefix + '/drafts') {
    assert.equal(body.expectedRevision, data.revisions.get(body.draftId) || 0, 'Durable saves carry the current revision.');
    assert.equal(body.draftId, body.draft.id); data.version++;
    const revision = body.expectedRevision + 1; data.revisions.set(body.draftId, revision);
    const savedDraft = { draftId: body.draftId, revision, draft: clone(body.draft), updatedAt: Date.now() };
    data.drafts = [savedDraft, ...data.drafts.filter(row => row.draftId !== body.draftId)]; data.working = { ...clone(body.draft), serverDraftRevision: revision };
    const value = { ok: true, tenant_id: tenant, connection: { version: data.version }, savedDraft };
    if (data.holdSave) { data.holdSave = false; data.held.push(() => json(200, value)); return; }
    return json(200, value);
  }
  if (url.pathname === prefix + '/complete') { assert.equal(body.attemptId, attemptId); assert.equal(body.state, state); assert.equal(body.code, 'synthetic-authorization-code'); data.version++; data.state = 'ready'; return json(200, metadata(data)); }
  assert.equal(body.expectedVersion, data.version, 'Actions use the latest native publisher version.');
  if (url.pathname === prefix + '/schedule' && data.dropSchedule) { data.dropSchedule = false; response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.flushHeaders(); response.write('{"ok":'); setTimeout(() => response.destroy(), 40); return; }
  data.version++;
  if (url.pathname === prefix + '/review') {
    assert.ok(body.draft.targets.length > 0); assert.ok(body.draft.assets.every(asset => !Object.hasOwn(asset, 'url')));
    const assets = body.draft.assets.map(asset => ({ ...asset, sha256: 'c'.repeat(64), mimeType: 'video/mp4', sizeBytes: 4, title: 'Verified ' + asset.assetId }));
    const review = { reviewId, digest, expiresAt: Date.now() + 600000, assets, draft: { ...clone(body.draft), brandId: 'synthetic-composer-brand', toolDigest: 'b'.repeat(64), assets } };
    data.review = review; return json(200, { ok: true, tenant_id: tenant, connection: { version: data.version }, review });
  }
  if (url.pathname === prefix + '/schedule') {
    assert.equal(body.reviewId, data.review.reviewId); assert.equal(body.digest, data.review.digest); assert.match(body.requestId, /^[A-Za-z0-9_-]{43}$/u);
    const submission = { id: 'I'.repeat(43), requestId: body.requestId, expectedVersion: body.expectedVersion, reviewId, digest, createdAt: new Date().toISOString(), targets: data.review.draft.targets.map(target => ({ network: target.network, accountId: target.accountId, state: data.failSchedule && target.network === 'youtube' ? 'attention' : 'scheduled', ...(data.failSchedule && target.network === 'youtube' ? {} : { id: 'synthetic-post-' + target.network, uuid: 'synthetic-uuid-' + target.network, plannerUrl: data.plannerOverrides?.[target.network] || 'https://app.metricool.com/planner/synthetic-' + target.network }) })) };
    data.submissions.unshift(submission);
    const value = { ...metadata(data), submission, replayed: false };
    if (data.holdSchedule) { data.holdSchedule = false; data.held.push(() => json(200, value)); return; }
    return json(200, value);
  }
  if (url.pathname === prefix + '/start') { data.state = 'authorizing'; return json(200, { ok: true, tenant_id: tenant, connection: { version: data.version }, authorizationUrl: 'https://app.metricool.com/oauth/authorize?synthetic=1', state, attemptId }); }
  if (url.pathname === prefix + '/disconnect' || url.pathname === prefix + '/cancel') { data.state = 'disconnected'; return json(200, metadata(data)); }
  if (url.pathname === prefix + '/accounts' || url.pathname === prefix + '/select') return json(200, metadata(data));
  throw Error('Unexpected fixture action.');
})().catch(error => { serverErrors.push(error.message); if (!response.headersSent) response.writeHead(500); response.end(); }); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;

function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), interceptions = new Set(), errors = [], interceptionErrors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  async function send(method, params = {}) { await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Error('Owned browser command timed out: ' + method)); }, 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); }
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    // Test-only scoped memory survives a genuine page reload through the
    // injected local draft callbacks. No browser storage or credentials enter it.
    if (message.method === 'Runtime.bindingCalled' && message.params.name === 'persistFixtureDraft') {
      const value = JSON.parse(message.params.payload), data = doc(value.key);
      if (Object.hasOwn(value, 'working')) data.working = clone(value.working);
      if (Object.hasOwn(value, 'localDrafts')) data.localDrafts = clone(value.localDrafts);
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const value = message.params, allowed = value.request.url.startsWith(origin + '/') || value.request.url === 'about:blank' || value.request.url.startsWith('data:');
      if (!allowed) external.push(value.request.url);
      const task = send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: value.requestId } : { requestId: value.requestId, errorReason: 'BlockedByClient' }).catch(error => { if (error.code !== -32602 || error.message !== 'Invalid InterceptionId.') interceptionErrors.push(error); }).finally(() => interceptions.delete(task)); interceptions.add(task);
    }
    const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Object.assign(Error(message.error.message), { code: message.error.code })) : call.resolve(message.result); }
  });
  return { send, errors, healthy() { if (interceptionErrors.length) throw interceptionErrors[0]; }, async settle() { while (interceptions.size) await Promise.all([...interceptions]); this.healthy(); }, close() { socket.close(); } };
}
async function evaluate(expression) {
  cdp.healthy(); const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value;
}
async function until(expression, label) { for (let index = 0; index < 180; index++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(35); } throw Error(label + ' ' + await evaluate('document.querySelector(".draft-error")?.textContent||""')); }
const callsFor = key => requests.filter(row => row.key === key);
const postCalls = (key, suffix) => callsFor(key).filter(row => row.method === 'POST' && (!suffix || row.path === prefix + suffix));
async function visit(width, key, { loading = false } = {}) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 700 });
  await cdp.send('Page.navigate', { url: origin + '/qa?case=' + encodeURIComponent(key) });
  await until(loading ? 'window.qa?.controller' : 'window.qa?.controller&&document.querySelector(".draft-workspace")', 'Composer/native metadata did not mount.');
}
async function held(key) { for (let i = 0; i < 120; i++) { if (doc(key).held.length) return; await pause(20); } throw Error('Expected held native request: ' + key); }
async function fileInput(size) { await evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(${size})],'owned-synthetic.mp4',{type:'video/mp4'}));const input=document.querySelector('[data-draft-files]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function click(selector) {
  const point = await evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)throw Error('Unavailable control: '+${JSON.stringify(selector)});node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;const hit=document.elementFromPoint(x,y);if(!r.width||!r.height||!(hit===node||node.contains(hit)))throw Error('Control not hit-testable: '+${JSON.stringify(selector)});return{x,y}})()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}
async function change(selector, value, type = 'change') {
  await evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)throw Error('Unavailable field: '+${JSON.stringify(selector)});node.focus();node.value=${JSON.stringify(value)};node.dispatchEvent(new Event(${JSON.stringify(type)},{bubbles:true}));})()`);
}
async function selectMedia(id) { await change('[data-draft-search]', id.slice(-2), 'input'); await click('[data-draft-media="' + id + '"]'); }
async function stable() { await until('document.querySelector(".draft-fields")&&!document.querySelector(".draft-fields").disabled', 'Composer operation did not settle.'); }
async function capture(label) {
  await evaluate('window.scrollTo(0,0)');
  const layout = await evaluate(`(()=>{const panel=document.querySelector('.draft-workspace');return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,panelWidth:panel.getBoundingClientRect().width,controls:[...panel.querySelectorAll('button,input,select,textarea,summary')].filter(node=>node.getClientRects().length&&node.checkVisibility()).map(node=>{const r=node.getBoundingClientRect();return {tag:node.tagName,text:(node.textContent||node.getAttribute('aria-label')||'').slice(0,50),left:r.left,right:r.right,width:r.width,height:r.height}})}})()`);
  check(layout.scrollWidth <= layout.width + 1, label + ' has no page overflow.');
  check(layout.controls.every(item => item.left >= -1 && item.right <= layout.width + 1), label + ' keeps controls inside the viewport.');
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(path.join(artifacts, label + '.png'), Buffer.from(screenshot.data, 'base64')); layouts.push({ label, ...layout });
}
async function enableThree() { for (const network of ['instagram', 'facebook', 'youtube']) await click('[data-draft-network="' + network + '"]'); }
async function commonReady() {
  await change('[data-draft-field="caption"]', 'Shared synthetic caption', 'input'); await enableThree();
  await selectMedia('asset-31'); await selectMedia('asset-69');
  await change('[data-draft-time]', new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + 'T15:30');
}
async function youtubeReady() { await click('[data-draft-tab="youtube"]'); await change('[data-draft-field="title"]', 'Synthetic YouTube title', 'input'); await change('[data-draft-audience]', 'false'); }
function seedPrivateDraft(key, { thumbnails = true } = {}) {
  const data = doc(key), ids = ['local-one', 'local-two', 'local-disabled', ...(thumbnails ? ['local-thumbnail', 'local-disabled-thumbnail'] : [])];
  data.draftIdMap = Object.fromEntries(ids.map(id => [id, id.replace('local-', 'server-')]));
  data.extraAssets = ids.map(id => ({ id, title: 'Synthetic private ' + id, type: id.includes('thumbnail') ? 'image/jpeg' : 'video/mp4' }));
  data.working = { id: 'synthetic-private-' + key, shared: { caption: 'Synthetic privately backed draft', mediaIds: ['local-one', 'local-two'], thumbnailId: thumbnails ? 'local-thumbnail' : '', scheduledFor: new Date(Date.now() + 2 * 86400000).toISOString(), timezone: 'America/Chicago' },
    networks: { instagram: { enabled: true, format: 'reel', mediaIds: ['local-two', 'local-one'], ...(thumbnails ? { thumbnailId: 'local-thumbnail' } : {}) }, facebook: { enabled: false, format: 'post', caption: 'Retained disabled Facebook version', mediaIds: ['local-disabled'], ...(thumbnails ? { thumbnailId: 'local-disabled-thumbnail' } : {}) } } };
  return data;
}

try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let index = 0; index < 100 && !existsSync(portFile); index++) await pause(60);
  check(existsSync(portFile), 'A fresh owned hidden browser starts.');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0];
  const target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json()); cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Runtime.addBinding', { name: 'persistFixtureDraft' }); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  for (const width of [320, 390, 1440]) {
    const key = 'journey-' + width; await visit(width, key);
    check(callsFor(key).length === 1 && !postCalls(key).length, width + ' mounting reads native metadata and makes no write.');
    await change('[data-draft-field="caption"]', 'Shared <img src=x onerror="window.injected=true"> caption', 'input'); await enableThree();
    check(await evaluate('document.querySelector(".draft-review").textContent.includes("3 of 20")&&document.querySelector(".draft-review").textContent.includes("shared across networks")&&document.querySelector(".draft-review").textContent.includes("Current usage is unknown")'), width + ' counts three destinations against one shared allowance with unknown usage.');
    check(await evaluate('document.querySelector(".draft-brand").textContent==="Synthetic ChicagoShots publishing"&&document.querySelector("[data-draft-time]").parentElement.nextElementSibling.querySelector("input").value==="America/Chicago"'), width + ' uses the explicitly selected brand and its publishing timezone.');
    await click('[data-draft-tab="instagram"]');
    check(await evaluate('document.querySelector("[data-draft-field=caption]").readOnly&&document.querySelector("[data-draft-inherit=caption]").checked'), width + ' network captions initially inherit shared text.');
    await click('[data-draft-inherit="caption"]'); await change('[data-draft-field="caption"]', 'Instagram-specific caption', 'input');
    await click('[data-draft-network="instagram"]'); await click('[data-draft-network="instagram"]'); await click('[data-draft-tab="instagram"]');
    check(await evaluate('document.querySelector("[data-draft-field=caption]").value==="Instagram-specific caption"&&!document.querySelector("[data-draft-inherit=caption]").checked'), width + ' deselecting and reselecting a network retains its private version.');
    await click('[data-draft-tab="shared"]');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight' }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight' });
    check(await evaluate('document.activeElement.dataset.draftTab==="instagram"&&document.activeElement.getAttribute("aria-selected")==="true"'), width + ' arrow-key tab navigation moves actual browser focus.');
    await click('[data-draft-tab="shared"]'); await selectMedia('asset-31'); await selectMedia('asset-69');
    check(await evaluate('JSON.stringify(qa.working.shared.mediaIds)===JSON.stringify(["asset-31","asset-69"])'), width + ' finds originals beyond the previous first24 without selecting another asset.');
    check(await evaluate('!window.injected&&!document.querySelector(".draft-workspace img")&&document.querySelector(".draft-media-order").textContent.includes("<img src=x")'), width + ' media titles and captions remain inert escaped text.');
    await click('[data-draft-move="1:-1"]');
    check(await evaluate('JSON.stringify(qa.working.shared.mediaIds)===JSON.stringify(["asset-69","asset-31"])'), width + ' explicit reordering keeps exact media identities and order.');
    const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10); await change('[data-draft-time]', day + 'T15:30');
    const offset = new Intl.DateTimeFormat('en', { timeZone: 'America/Chicago', timeZoneName: 'shortOffset' }).formatToParts(new Date(day + 'T18:00:00Z')).find(part => part.type === 'timeZoneName').value;
    assert.ok(['GMT-5', 'GMT-6'].includes(offset), 'The Chicago fixture uses an expected daylight/standard offset.');
    const expectedInstant = day + (offset === 'GMT-5' ? 'T20:30:00.000Z' : 'T21:30:00.000Z');
    check(await evaluate(`qa.working.shared.scheduledFor===${JSON.stringify(expectedInstant)}`), width + ' converts Chicago local time to the exact UTC instant.');
    await click('[data-draft-save]'); await stable();
    check(postCalls(key).length === 1 && postCalls(key)[0].path === prefix + '/drafts' && !postCalls(key, '/review').length && !postCalls(key, '/schedule').length, width + ' Save draft calls only durable draft storage and never reviews or schedules.');
    check(await evaluate('document.querySelector(".draft-status").textContent.includes("Nothing was scheduled")&&qa.working.serverDraftRevision===1'), width + ' durable save confirms the native revision and honest outcome.');
    await cdp.send('Page.reload', { ignoreCache: true }); await until('window.qa?.controller&&document.querySelector(".draft-publisher-setup")', 'Saved draft reload did not mount.');
    await click('[data-draft-tab="instagram"]');
    check(await evaluate('document.querySelector("[data-draft-field=caption]").value==="Instagram-specific caption"&&JSON.stringify(qa.working.shared.mediaIds)===JSON.stringify(["asset-69","asset-31"])'), width + ' a genuine document reload restores saved network text and exact ordered media.');
    await click('[data-draft-reset]');
    check(await evaluate('document.querySelector("[data-draft-field=caption]").readOnly&&document.querySelector("[data-draft-field=caption]").value.startsWith("Shared <img")&&!Object.hasOwn(qa.working.networks.instagram,"caption")'), width + ' Reset removes overrides and resumes live shared inheritance.');
    await click('[data-draft-tab="youtube"]');
    check(await evaluate('document.querySelector("[data-draft-audience]").value===""&&qa.working.networks.youtube.madeForKids===null'), width + ' YouTube audience starts explicitly unset.');
    await click('[data-draft-review]'); await stable();
    check(!postCalls(key, '/review').length && await evaluate('document.querySelector(".draft-error").textContent.includes("title")&&document.querySelector(".draft-error").textContent.toLowerCase().includes("kids")'), width + ' unset YouTube title and audience block native review.');
    await change('[data-draft-field="title"]', 'Synthetic YouTube title', 'input'); await change('[data-draft-audience]', 'false');
    await change('[data-draft-search]', '', 'input');
    await capture('composer-' + width);
    await click('[data-draft-review]'); await stable();
    check(postCalls(key, '/review').length === 1 && !postCalls(key, '/schedule').length, width + ' explicit review produces a separate confirmation without scheduling.');
    const reviewed = postCalls(key, '/review')[0].body.draft;
    check(reviewed.targets.length === 3 && reviewed.targets.every(target => JSON.stringify(target.mediaIds) === JSON.stringify(['native-asset-69', 'native-asset-31'])) && reviewed.assets.map(asset => asset.assetId).join(',') === 'native-asset-69,native-asset-31', width + ' review contains only the exact ordered originals for every target.');
    check(reviewed.timezone === 'America/Chicago' && reviewed.targets.find(target => target.network === 'youtube').madeForKids === false && reviewed.targets.find(target => target.network === 'youtube').title === 'Synthetic YouTube title', width + ' exact review keeps brand timezone and explicit YouTube options.');
    check(await evaluate('document.querySelector(".draft-confirm").textContent.includes("Nothing has been scheduled yet")&&document.querySelectorAll(".draft-confirm article").length===3&&!document.querySelector(".draft-confirm a")'), width + ' confirmation shows each destination and leaks no private transfer URL.');
    check(await evaluate('JSON.stringify([...document.querySelectorAll(".draft-confirm article")].map(article=>[...article.querySelectorAll("ol li")].map(item=>item.textContent)))===JSON.stringify(Array.from({length:3},()=>["Verified native-asset-69","Verified native-asset-31"]))'), width + ' confirmation visibly names each verified original in its exact selected order.');
    await capture('review-' + width);
    doc(key).holdSchedule = true; await click('[data-draft-confirm]');
    await until('document.querySelector("[data-draft-confirm]")?.disabled', 'Confirm did not synchronously disable.');
    await evaluate('document.querySelector("[data-draft-confirm]").click()');
    check(postCalls(key, '/schedule').length === 1 && doc(key).held.length === 1, width + ' repeated confirmation cannot create a second native schedule call.');
    for (const release of doc(key).held.splice(0)) release(); await stable();
    check(await evaluate('document.querySelector(".draft-status").textContent.includes("Scheduled in Metricool")&&document.querySelector(".draft-status").textContent.includes("not a publication receipt")'), width + ' all-scheduled target receipts produce the correct bounded success claim.');
    check(await evaluate('!document.querySelector(".draft-confirm")&&document.querySelector(".draft-submissions").textContent.includes("Scheduled in Metricool")'), width + ' consumed review closes and the receipt remains available.');
    check(await evaluate('document.querySelector("[data-draft-review]").disabled&&qa.working.publisherAttempt&&document.querySelector(".draft-review").textContent.includes("already has a scheduling attempt")'), width + ' a completed scheduling attempt blocks another review of the same draft.');
    const originalId = await evaluate('qa.working.id');
    await cdp.send('Page.reload', { ignoreCache: true }); await until('window.qa?.controller&&document.querySelector(".draft-publisher-setup")', 'Attempted draft reload did not mount.');
    check(await evaluate(`qa.working.id===${JSON.stringify(originalId)}&&Boolean(qa.working.publisherAttempt)&&document.querySelector('[data-draft-review]').disabled`), width + ' a real document reload cannot remove the scoped scheduling-attempt blockade.');
    await click('[data-draft-copy]');
    check(await evaluate(`qa.working.id!==${JSON.stringify(originalId)}&&!qa.working.publisherAttempt&&qa.working.shared.scheduledFor===''&&Object.values(qa.working.networks).every(network=>!Object.hasOwn(network,'scheduledFor'))`), width + ' Copy creates a new draft identity and clears every inherited or overridden publishing time.');
    check(await evaluate('qa.working.networks.youtube.title==="Synthetic YouTube title"&&qa.working.networks.youtube.madeForKids===false&&JSON.stringify(qa.working.shared.mediaIds)===JSON.stringify(["asset-69","asset-31"])'), width + ' an explicit copy preserves original media order and network options.');
    const reviewsBeforeCopy = postCalls(key, '/review').length; await click('[data-draft-review]'); await stable();
    check(postCalls(key, '/review').length === reviewsBeforeCopy && postCalls(key, '/schedule').length === 1 && await evaluate('document.querySelector(".draft-error").textContent.includes("future publishing time")'), width + ' a copied campaign requires a new time before another native review.');
  }

  const missing = 'missing-original'; await visit(390, missing); await commonReady(); await youtubeReady();
  await evaluate('qa.assets=qa.assets.filter(asset=>asset.id!=="asset-69")'); await click('[data-draft-review]'); await stable();
  check(!postCalls(missing).length && await evaluate('document.querySelector(".draft-error").textContent.includes("will not be substituted")&&qa.prepared.length===0'), 'An unavailable exact original blocks all review/preparation; no first-asset substitution occurs.');

  const attention = 'attention-sibling'; doc(attention).failSchedule = true; await visit(1440, attention); await commonReady(); await youtubeReady(); await click('[data-draft-review]'); await stable(); await click('[data-draft-confirm]'); await stable();
  check(postCalls(attention, '/schedule').length === 1 && doc(attention).submissions[0].targets.filter(target => target.state === 'scheduled').length === 2 && doc(attention).submissions[0].targets.find(target => target.network === 'youtube').state === 'attention', 'One uncertain destination preserves the two successful sibling outcomes in the native submission.');
  check(await evaluate('document.querySelector(".draft-status").textContent.includes("Attention")&&!document.body.textContent.includes("PRIVATE_SYNTHETIC_PROVIDER_DETAIL")&&[...document.querySelectorAll(".draft-submissions a")].every(link=>new URL(link.href).origin==="https://app.metricool.com")'), 'Attention is honest and exposes no raw provider error or private transfer URL.');
  await click('.draft-submissions summary');
  check(await evaluate('(()=>{const receipt=document.querySelector(".draft-submissions");return receipt.open&&receipt.querySelector("p").checkVisibility()&&receipt.textContent.includes("Instagram: scheduled")&&receipt.textContent.includes("Facebook: scheduled")&&receipt.textContent.includes("YouTube: attention")})()'), 'Opening the real receipt disclosure visibly identifies both scheduled siblings and the uncertain YouTube destination.');
  check(await evaluate('document.querySelector("[data-draft-review]").disabled&&qa.working.publisherAttempt'), 'An uncertain attempt also blocks another schedule of the same draft.');

  const privateSave = 'private-durable-save'; seedPrivateDraft(privateSave).holdDraft = true; await visit(390, privateSave); await click('[data-draft-save]');
  await until('qa.releaseDraft', 'Private draft preparation did not start.');
  check(!postCalls(privateSave).length && await evaluate('qa.draftWrites.length===1&&qa.draftWrites[0].shared.mediaIds[0]==="local-one"&&!document.querySelector(".draft-status").textContent.includes("Draft saved to this workspace")'), 'A held private backup keeps the local draft and waits before any durable-save request or workspace acknowledgement.');
  await evaluate('qa.releaseDraft()'); await stable();
  const canonicalSave = postCalls(privateSave, '/drafts')[0]?.body.draft;
  check(postCalls(privateSave, '/drafts').length === 1 && canonicalSave.shared.mediaIds.join(',') === 'server-one,server-two' && canonicalSave.shared.thumbnailId === 'server-thumbnail', 'Durable saving receives exact canonical shared media and thumbnail IDs after private preparation.');
  check(canonicalSave.networks.instagram.mediaIds.join(',') === 'server-two,server-one' && canonicalSave.networks.instagram.thumbnailId === 'server-thumbnail' && !canonicalSave.networks.facebook.enabled && canonicalSave.networks.facebook.mediaIds[0] === 'server-disabled' && canonicalSave.networks.facebook.thumbnailId === 'server-disabled-thumbnail' && canonicalSave.networks.facebook.caption === 'Retained disabled Facebook version', 'Atomic ID mapping preserves enabled and disabled variant order, captions, and exact thumbnails.');
  check(await evaluate('qa.working.shared.mediaIds.join(",")==="server-one,server-two"&&qa.assets.some(asset=>asset.id==="server-one")&&!qa.assets.some(asset=>asset.id==="local-one")&&document.querySelector(".draft-status").textContent.includes("Nothing was scheduled")'), 'The current working draft and selectable catalog agree on the verified canonical identities after save.');
  check(!JSON.stringify(canonicalSave).includes('local-') && !postCalls(privateSave, '/review').length && !postCalls(privateSave, '/schedule').length && await evaluate('qa.prepared.length===0'), 'Private durable backup sends no unresolved local IDs and starts no publishing transfer, review, or schedule.');

  const privateFailure = 'private-durable-failure'; seedPrivateDraft(privateFailure).failDraft = true; await visit(390, privateFailure); await click('[data-draft-save]'); await stable();
  check(!postCalls(privateFailure).length && await evaluate('qa.draftWrites.at(-1).shared.mediaIds[0]==="local-one"&&qa.working.shared.mediaIds[0]==="local-one"&&qa.assets.some(asset=>asset.id==="local-one")&&!qa.assets.some(asset=>asset.id==="server-one")'), 'A failed private backup preserves the local original IDs and sends no durable-save request.');
  check(await evaluate('!document.querySelector(".draft-status").textContent.includes("Draft saved to this workspace")&&(document.querySelector(".draft-status").textContent+document.querySelector(".draft-error").textContent).includes("browser")&&qa.prepared.length===0'), 'A failed private backup makes no cross-device success claim and starts no Metricool transfer.');

  const privateReview = 'private-review'; seedPrivateDraft(privateReview, { thumbnails: false }); await visit(1440, privateReview); await click('[data-draft-review]'); await stable();
  check(postCalls(privateReview, '/drafts').length === 1 && postCalls(privateReview, '/drafts')[0].body.draft.networks.facebook.mediaIds[0] === 'server-disabled' && await evaluate('qa.draftPreparationInputs.length===1'), 'Review privately prepares and durably saves the complete canonical draft, including disabled versions.');
  check(postCalls(privateReview, '/review').length === 1 && postCalls(privateReview, '/review')[0].body.draft.targets[0].mediaIds.join(',') === 'native-server-two,native-server-one' && await evaluate('qa.prepared[0].join(",")==="server-two,server-one"'), 'Review resolves targets again after canonical mapping and prepares the exact current original order.');
  check(!postCalls(privateReview, '/schedule').length && await evaluate('document.querySelector(".draft-confirm")'), 'Private media preparation and schedule review still require explicit final confirmation.');

  const optionalPrepare = 'optional-prepare-draft'; await visit(320, optionalPrepare); await change('[data-draft-field="caption"]', 'Synthetic text-only draft without an adapter', 'input'); await click('[data-draft-save]'); await stable();
  check(postCalls(optionalPrepare, '/drafts').length === 1 && await evaluate('qa.draftPreparationInputs.length===0&&document.querySelector(".draft-status").textContent.includes("Nothing was scheduled")'), 'Omitting the optional draft preparation adapter retains the text-only durable-save path.');

  for (const key of ['local-member', 'local-other-brand']) {
    const data = doc(key); data.publisherEnabled = false; data.legacy = [{ id: 'legacy-linkedin-x', caption: 'Legacy LinkedIn and X native draft', platforms: ['linkedin', 'x'], sourceKey: 'post:synthetic-native' }];
    await visit(320, key); await change('[data-draft-field="caption"]', 'Local browser shared caption', 'input'); await click('[data-draft-network="instagram"]'); await click('[data-draft-tab="instagram"]'); await click('[data-draft-inherit="caption"]'); await change('[data-draft-field="caption"]', 'Local Instagram retained version', 'input'); await click('[data-draft-save]');
    check(await evaluate('qa.drafts[0].networks.instagram.caption==="Local Instagram retained version"&&document.querySelector(".draft-status").textContent.includes("saved in this browser")&&!document.querySelector("[data-draft-review]")&&!document.querySelector("[data-publisher-status]")&&qa.draftPreparationInputs.length===0'), key + ' retains editable variants and browser-only saving without private backup or publishing controls.');
    await click('.draft-native-backups summary'); await click('[data-draft-native="legacy-linkedin-x"]');
    check(await evaluate('qa.nativeCalls.join(",")==="legacy-linkedin-x"&&JSON.stringify(qa.legacy[0].platforms)===JSON.stringify(["linkedin","x"])&&!qa.drafts.some(row=>row.id==="legacy-linkedin-x")'), key + ' routes an untouched LinkedIn/X backup to native Publish by exact ID.');
    await click('[data-draft-tab="shared"]'); await fileInput(12 * 1024 * 1024 + 1); await stable();
    check(await evaluate('qa.imports.length===1&&qa.imports[0][0].size===12582913'), key + ' preserves the existing local media-import size behavior.');
    await click('[data-draft-save]'); const localId = await evaluate('qa.working.id'); await click('[data-draft-delete]'); await stable();
    check(await evaluate(`qa.deleteWrites.includes(${JSON.stringify(localId)})&&!qa.drafts.some(row=>row.id===${JSON.stringify(localId)})&&qa.working.id!==${JSON.stringify(localId)}`), key + ' deletes only the local browser backup after confirmation.');
    check(callsFor(key).length === 0 && await evaluate('qa.draftPreparationInputs.length===0&&qa.prepared.length===0&&qa.popups.length===0'), key + ' makes zero publisher metadata, account, OAuth, durable backup or scheduling requests.');
    await evaluate('document.querySelector(".draft-native-backups").open=true;qa.capturedNative=document.querySelector("[data-draft-native=legacy-linkedin-x]");qa.scope="synthetic:changed";window.dispatchEvent(new Event("pf:business-switch-start"));qa.capturedNative.click()');
    check(await evaluate('qa.nativeCalls.length===1&&!document.querySelector(".draft-workspace")'), key + ' captured native-backup handler is inert after scope teardown.');
  }

  const privateLoading = 'initial-private-loading'; const loadingData = seedPrivateDraft(privateLoading); loadingData.holdStatus = true; loadingData.working.shared.caption = 'Synthetic private hidden-before-access caption'; loadingData.localDrafts = [clone(loadingData.working)];
  await visit(390, privateLoading, { loading: true }); await held(privateLoading);
  check(await evaluate('document.querySelector("#mount").textContent.includes("Checking this account")&&!document.querySelector("#mount").textContent.includes("hidden-before-access")&&!document.querySelector("[data-draft-field]")&&!document.querySelector(".draft-saved-list")'), 'A held first native access response reveals no private browser draft caption, list or editing control.');
  for (const release of loadingData.held.splice(0)) release(); await until('document.querySelector(".draft-workspace")', 'Authorized private draft did not become available.');
  check(await evaluate('document.querySelector("[data-draft-field=caption]").value.includes("hidden-before-access")'), 'Verified native access unlocks the retained draft without erasing its browser backup.');

  const recovery = 'exact-request-recovery'; doc(recovery).dropSchedule = true; await visit(390, recovery); await commonReady(); await youtubeReady(); await click('[data-draft-review]'); await stable(); await click('[data-draft-confirm]'); await stable();
  check(postCalls(recovery, '/schedule').length === 1 && doc(recovery).submissions.length === 0 && await evaluate('document.querySelector("[data-draft-recover]")&&!document.querySelector("[data-draft-review]").matches(":enabled")'), 'An interrupted native schedule creates no synthetic submission and exposes only recovery of the stored request.');
  const firstRequest = clone(postCalls(recovery, '/schedule')[0].body), storedAttempt = await evaluate('structuredClone(qa.working.publisherAttempt)');
  check(firstRequest.requestId === storedAttempt.requestId && firstRequest.expectedVersion === storedAttempt.expectedVersion && storedAttempt.tenantId === tenant && storedAttempt.userId === 'synthetic-fixture-owner' && storedAttempt.sessionId === 'synthetic-fixture-session', 'The persisted recovery request is bound to the exact tenant, user, session, version and original nonce.');
  await evaluate('qa.capturedRecover=document.querySelector("[data-draft-recover]")'); doc(recovery).canManage = false; await click('[data-publisher-status]'); await stable();
  check(await evaluate('document.querySelector("[data-draft-recover]").disabled'), 'Current read-only metadata disables a retained original-request recovery.');
  await evaluate('qa.capturedRecover.click()'); check(postCalls(recovery, '/schedule').length === 1, 'A captured recovery handler cannot schedule after publishing permission becomes read-only.');
  doc(recovery).canManage = true; await click('[data-publisher-status]'); await stable();
  await click('[data-draft-recover]'); await stable();
  check(postCalls(recovery, '/schedule').length === 2 && JSON.stringify(postCalls(recovery, '/schedule')[1].body) === JSON.stringify(firstRequest) && doc(recovery).submissions.length === 1, 'Explicit recovery reuses the identical request body and nonce and creates one submission.');
  check(await evaluate('document.querySelector(".draft-status").textContent.includes("Original request checked: scheduled")'), 'Successful recovery acknowledges the original request without claiming publication.');
  doc(recovery).session = 'synthetic-new-session'; await cdp.send('Page.reload', { ignoreCache: true }); await until('window.qa?.controller&&document.querySelector(".draft-workspace")', 'New-session recovery check did not mount.');
  check(await evaluate('!document.querySelector("[data-draft-recover]")&&document.querySelector("[data-draft-review]").disabled'), 'The same user in a different session cannot recover or replace the old scheduling attempt.');

  const planner = 'planner-url-guard'; Object.assign(doc(planner), { plannerOverrides: { instagram: 'javascript:window.injected=true', facebook: 'https://untrusted.invalid/private-transfer', youtube: 'https://app.metricool.com/planner/synthetic-youtube' } }); await visit(1440, planner); await commonReady(); await youtubeReady(); await click('[data-draft-review]'); await stable(); await click('[data-draft-confirm]'); await stable(); await click('.draft-submissions summary');
  check(await evaluate('(()=>{const links=[...document.querySelectorAll(".draft-submissions a")];return links.length===1&&links[0].href==="https://app.metricool.com/planner/synthetic-youtube"&&links[0].textContent==="Open scheduled post"&&links[0].target==="_blank"&&links[0].rel.includes("noopener")&&links[0].rel.includes("noreferrer")&&!window.injected})()'), 'Receipt links admit the exact HTTPS Metricool planner origin with opener/referrer protection and suppress unsafe destinations.');

  for (const mode of ['cancel', 'success', 'conflict', 'scope']) {
    const key = 'delete-' + mode; await visit(390, key); await change('[data-draft-field="caption"]', 'Synthetic deletion lifecycle draft', 'input'); await click('[data-draft-save]'); await stable(); const id = await evaluate('qa.working.id');
    if (mode === 'cancel') await evaluate('qa.confirmReturn=false');
    if (mode === 'conflict') doc(key).deleteFail = true;
    if (mode === 'success' || mode === 'scope') doc(key).holdDelete = true;
    const priorWrites = await evaluate('qa.workingWrites.length'); await click('[data-draft-delete]');
    if (mode === 'cancel') { check(!postCalls(key, '/drafts/delete').length && await evaluate(`qa.deleteWrites.length===0&&qa.drafts.some(row=>row.id===${JSON.stringify(id)})&&qa.working.id===${JSON.stringify(id)}`), 'Cancelling deletion preserves the exact saved draft and makes no delete request.'); continue; }
    if (mode === 'success' || mode === 'scope') {
      await held(key); check(await evaluate(`qa.deleteWrites.length===0&&qa.drafts.some(row=>row.id===${JSON.stringify(id)})`), mode + ' deletion cannot remove the browser row before the native acknowledgement.');
      if (mode === 'scope') await evaluate('qa.scope="synthetic:new-scope";window.dispatchEvent(new Event("pf:business-switch-start"))');
      for (const release of doc(key).held.splice(0)) release();
    }
    if (mode === 'scope') { await pause(60); check(await evaluate(`qa.deleteWrites.length===0&&qa.drafts.some(row=>row.id===${JSON.stringify(id)})&&qa.workingWrites.length===${priorWrites}&&!document.querySelector('.draft-workspace')`), 'A stale delete acknowledgement cannot remove the previous scope backup or replace its working draft.'); }
    else { await stable(); check(postCalls(key, '/drafts/delete')[0].body.draftId === id && postCalls(key, '/drafts/delete')[0].body.expectedRevision === 1, mode + ' deletion sends the exact draft ID and saved revision.');
      check(await evaluate(mode === 'success' ? `qa.deleteWrites.join(',')===${JSON.stringify(id)}&&!qa.drafts.some(row=>row.id===${JSON.stringify(id)})&&qa.working.id!==${JSON.stringify(id)}&&document.querySelector('.draft-status').textContent.includes('receipts were kept')` : `qa.deleteWrites.length===0&&qa.drafts.some(row=>row.id===${JSON.stringify(id)})&&qa.working.id===${JSON.stringify(id)}&&Boolean(document.querySelector('.draft-error').textContent)`), mode + ' deletion keeps the correct backup and working state after its native result.'); }
    check(!postCalls(key, '/schedule').length && doc(key).submissions.length === 0, mode + ' deletion never modifies a schedule or receipt.');
  }

  const discard = 'unsaved-discard'; await visit(320, discard); await change('[data-draft-field="caption"]', 'Unsaved synthetic working draft', 'input'); const discardedId = await evaluate('qa.working.id'); await click('[data-draft-delete]'); await stable();
  check(!postCalls(discard).length && await evaluate(`qa.working.id!==${JSON.stringify(discardedId)}&&qa.working.shared.caption===''&&document.querySelector('.draft-status').textContent.includes('Working draft discarded')`), 'Discarding an unsaved working draft creates no native delete or save.');

  const oversize = 'oversize-original'; await visit(320, oversize); await fileInput(12 * 1024 * 1024 + 1); await stable();
  check(await evaluate('qa.imports.length===0&&qa.draftPreparationInputs.length===0&&document.querySelector(".draft-error").textContent.includes("12 MiB")'), 'A real File over12MiB is rejected before the import or private preparation callback.');
  check(!postCalls(oversize).length, 'An oversized original triggers no publisher write.');

  for (const format of ['auto', 'video']) {
    const key = 'format-choice-' + format; const data = seedPrivateDraft(key, { thumbnails: false }); data.working.networks.instagram.format = format; await visit(390, key); await click('[data-draft-tab="instagram"]');
    check(await evaluate('document.querySelector("[data-draft-format]").selectedOptions[0].textContent==="Choose a format"'), format + ' does not visually imply an advertised format was chosen.');
    await click('[data-draft-review]'); await stable(); check(!postCalls(key).length && await evaluate('document.querySelector(".draft-error").textContent.includes("supported format")'), format + ' blocks review until a supported format is explicitly chosen.');
    await change('[data-draft-format]', 'post'); await click('[data-draft-review]'); await stable();
    check(postCalls(key, '/review').length === 1 && postCalls(key, '/review')[0].body.draft.targets[0].format === 'post' && !postCalls(key, '/schedule').length, format + ' uses the explicitly advertised choice in review without scheduling.');
  }

  for (const kind of ['save', 'import', 'prepare', 'draft']) {
    const key = 'scope-' + kind; if (kind === 'draft') seedPrivateDraft(key).holdDraft = true; await visit(320, key);
    if (kind === 'save') { doc(key).holdSave = true; await change('[data-draft-field="caption"]', 'Synthetic old workspace private draft', 'input'); await click('[data-draft-save]'); await until('document.querySelector("[data-draft-save]").disabled', 'Held save did not start.'); }
    if (kind === 'import') { await evaluate('qa.holdImport=true;const transfer=new DataTransfer();transfer.items.add(new File(["synthetic"],"owned-synthetic.mp4",{type:"video/mp4"}));const input=document.querySelector("[data-draft-files]");input.files=transfer.files;input.dispatchEvent(new Event("change",{bubbles:true}))'); await until('qa.releaseImport', 'Held import did not start.'); }
    if (kind === 'prepare') { await commonReady(); await youtubeReady(); await evaluate('qa.holdPrepare=true'); await click('[data-draft-review]'); await until('qa.releasePrepare', 'Held prepare did not start.'); }
    if (kind === 'draft') { await click('[data-draft-save]'); await until('qa.releaseDraft', 'Held canonical draft preparation did not start.'); }
    const before = await evaluate('({working:qa.workingWrites.length,drafts:qa.draftWrites.length,assets:qa.assets.length})');
    await evaluate('qa.pendingSignal=qa.signals.at(-1);qa.scope="synthetic-owner:other-workspace";qa.tenant="different-synthetic-workspace";window.dispatchEvent(new Event("pf:business-switch-start"));qa.releaseImport?.();qa.releasePrepare?.();qa.releaseDraft?.()');
    for (const release of doc(key).held.splice(0)) release(); await pause(70);
    check(await evaluate('!document.querySelector(".draft-workspace")&&document.querySelector("#mount").textContent.includes("Workspace access changed")'), kind + ' scope change purges all old draft text and media controls.');
    check(await evaluate(`qa.workingWrites.length===${before.working}&&qa.draftWrites.length===${before.drafts}&&qa.assets.length===${before.assets}`), kind + ' late completion cannot persist or import into the new scope.');
    check(!postCalls(key, '/review').length && !postCalls(key, '/schedule').length, kind + ' scope teardown never advances to review or schedule.');
    if (kind === 'save') check(await evaluate('qa.pendingSignal.aborted'), 'The held durable-save request is actually aborted on workspace switch.');
    if (kind === 'draft') check(!postCalls(key).length && await evaluate('qa.assets.some(asset=>asset.id==="local-one")&&!qa.assets.some(asset=>asset.id==="server-one")'), 'Late private draft preparation cannot apply a canonical mapping or send any draft save after a workspace change.');
  }

  const denial = 'current-denial'; await visit(390, denial); await change('[data-draft-field="caption"]', 'Synthetic old workspace draft', 'input'); doc(denial).denial = 403; await click('[data-publisher-status]');
  await until('!document.querySelector(".draft-workspace")', 'Current native denial did not purge draft DOM.');
  check(await evaluate('document.querySelector("#mount").textContent.includes("Workspace access changed")&&!document.body.textContent.includes("Synthetic old workspace draft")'), 'Native403 removes already rendered draft content and write controls.');
  for (const key of ['noncanonical', 'readonly']) {
    if (key === 'readonly') doc(key).canManage = false; await visit(320, key);
    check(await evaluate('document.querySelector("[data-draft-review]").disabled&&!document.querySelector("[data-publisher-connect]")&&!document.querySelector("[data-publisher-accounts]")&&!document.querySelector("[data-publisher-disconnect]")'), key + ' hides publishing writes and disables review.');
    check(!postCalls(key).length, key + ' mount performs no publisher writes.');
  }

  const readonlyDelete = 'readonly-remote-delete', readonlyData = doc(readonlyDelete);
  readonlyData.canManage = false; readonlyData.working = { id: 'synthetic-readonly-saved-draft', serverDraftRevision: 1, shared: { caption: 'Synthetic readonly remote draft' } }; readonlyData.localDrafts = [clone(readonlyData.working)]; readonlyData.revisions.set(readonlyData.working.id, 1);
  await visit(390, readonlyDelete);
  check(await evaluate('document.querySelector("[data-draft-delete]").disabled'), 'Read-only native metadata disables deletion of an existing remote draft.');
  await evaluate('document.querySelector("[data-draft-delete]").click()');
  check(!postCalls(readonlyDelete, '/drafts/delete').length && await evaluate('qa.deleteWrites.length===0&&qa.drafts.some(row=>row.id==="synthetic-readonly-saved-draft")'), 'A read-only owner cannot send a remote delete or remove its browser backup.');
  await click('[data-draft-new]'); const readonlyUnsavedId = await evaluate('qa.working.id'); await click('[data-draft-delete]'); await stable();
  check(!postCalls(readonlyDelete).length && await evaluate(`qa.working.id!==${JSON.stringify(readonlyUnsavedId)}&&qa.drafts.some(row=>row.id==='synthetic-readonly-saved-draft')&&document.querySelector('.draft-status').textContent.includes('Working draft discarded')`), 'Read-only remote permissions still permit discarding a new unsaved local working draft.');

  const readonlyConfirm = 'readonly-retained-confirm'; await visit(390, readonlyConfirm); await commonReady(); await youtubeReady(); await click('[data-draft-review]'); await stable(); await evaluate('qa.capturedConfirm=document.querySelector("[data-draft-confirm]")'); doc(readonlyConfirm).canManage = false; await click('[data-publisher-status]'); await stable();
  check(await evaluate('document.querySelector("[data-draft-confirm]").disabled'), 'Current read-only metadata disables confirmation of a retained valid review.');
  await evaluate('qa.capturedConfirm.click();document.querySelector("[data-draft-confirm]").click()');
  check(!postCalls(readonlyConfirm, '/schedule').length, 'Neither a captured nor rendered confirmation handler can schedule after publishing permission becomes read-only.');

  const oauth = 'oauth-boundary'; doc(oauth).state = 'disconnected'; await visit(390, oauth); await click('.draft-publisher-setup summary'); await click('[data-publisher-connect]'); await stable();
  check(postCalls(oauth, '/start').length === 1 && await evaluate('qa.popups.length===1&&qa.popups[0].location.href==="https://app.metricool.com/oauth/authorize?synthetic=1"'), 'An explicit connect opens the owned popup before the start response and accepts the exact OAuth endpoint.');
  await evaluate(`qa.emit({origin:'https://untrusted.invalid'});qa.emit({source:{}});qa.emit({data:{type:'phantomforce:metricool-publisher:callback',state:'wrong',code:'synthetic-authorization-code'}})`); await pause(50);
  check(!postCalls(oauth, '/complete').length, 'Wrong callback origin, popup source and state cannot consume consent.');
  await evaluate('qa.emit();qa.emit()'); await stable();
  check(postCalls(oauth, '/complete').length === 1 && await evaluate('qa.popups[0].closed'), 'The correct popup callback is completed once and closed.');
  check(!postCalls(oauth, '/review').length && !postCalls(oauth, '/schedule').length, 'Publishing consent does not review or schedule content.');

  await cdp.settle();
  check(!external.length && !serverErrors.length && !cdp.errors.length, 'No provider request, fixture error or uncaught product error occurred.');
  check(requests.every(row => row.path === prefix || ['/drafts', '/drafts/delete', '/review', '/schedule', '/start', '/complete'].some(suffix => row.path === prefix + suffix)), 'Every exercised API is an explicitly allowed native fixture endpoint.');
  const result = { ok: true, suite: 'content-draft-composer-browser', checks, viewports: [320, 390, 1440], hiddenOwnedProfile: true, loopbackOnly: true, noProviderCalls: true, realComposer: true, realNativeClient: true, layouts, artifacts };
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, layouts: layouts.map(({ label, width, scrollWidth }) => ({ label, width, scrollWidth })) }));
} finally {
  cdp?.close(); browser?.kill();
  for (const data of documents.values()) for (const release of data.held.splice(0)) release();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
