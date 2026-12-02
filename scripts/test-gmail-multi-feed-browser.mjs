// Fresh hidden Chrome, synthetic in-page APIs and loopback source files only.
// No existing profile/window, user input, provider or private production data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url)), runDir = path.join(root, 'tmp', 'gmail-multi-feed', new Date().toISOString().replace(/[:.]/gu, '-'));
mkdirSync(runDir, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An installed Chrome is required for the fresh hidden fixture.');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let checks = 0, browser, cdp, origin;
const external = [], check = (actual, message) => { assert.ok(actual, message); checks++; };
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/operations-inbox.css"><link rel="stylesheet" href="/app/gmail-mailboxes.css"><style>body{margin:0}main{padding:16px;min-width:0;max-width:100%}</style></head><body><main id="mount"></main><script type="module">
import {renderOperationsInbox} from '/app/js/operations-inbox.js';
const row=name=>({id:'mailbox-'+name,recordId:name.repeat(43),version:2,address:name+'@fixture.invalid',displayName:'Mailbox '+name,status:'connected',syncReady:true,access:{read:true,sync:true,triage:true,manage:true}});
const rows=['a','b','c'].map(row), notes={a:'Saved A notes',b:'Current saved B notes',c:'Saved C notes'}, revisions={a:4,b:5,c:6}, itemVersions={a:3,b:4,c:5};
const qa=window.qa={rows:[...rows],notes,revisions,itemVersions,calls:[],readFailureB:false,hideB:false,revokeA:false,conflictB:false,syncFailureB:false,pagination:false,paginationFailureB:false,global401:false};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}}), base={ok:true,tenant_id:'fixture-brand'};
const snapshot=()=>({...base,canManage:true,items:[{id:'website-fixture',tenantId:'fixture-brand',title:'Website inquiry fixture',body:'Public question',source:'website',kind:'inquiry',status:'new',priority:'normal',categoryId:'general',occurredAt:'2026-12-02T18:00:00Z',version:1}],categories:[{id:'general',name:'General',version:1}],sources:[]});
const fetcher=async(url,init)=>{
 const u=new URL(url,location.origin),body=init.body?JSON.parse(init.body):{},method=init.method||'GET';qa.calls.push({path:u.pathname,method,body});
 if(u.pathname.startsWith('/api/business-workspaces/inbox'))return json(snapshot());
 if(qa.global401)return json({ok:false,code:'SYNTHETIC_AUTH_EXPIRED'},401);
 if(u.pathname==='/api/business-workspaces/mailboxes')return json({...base,mailboxes:qa.rows.filter(r=>!qa.hideB||!qa.deniedB||r.id!=='mailbox-b'),readiness:{state:'ready'}});
 const id=u.pathname.split('/')[4],name=id?.slice(-1),r=rows.find(x=>x.id===id),ref={...base,connectionId:id,recordId:r?.recordId,connectionVersion:r?.version};
 if(u.pathname.endsWith('/messages')){
  if(name==='b'&&(qa.readFailureB||qa.paginationFailureB&&u.searchParams.has('cursor'))){qa.deniedB=true;if(qa.revokeA)qa.rows=qa.rows.filter(x=>x.id!=='mailbox-a');return json({ok:false,error:'PRIVATE_SYNTHETIC_DIAGNOSTIC'},403)}
  return json({...ref,cacheRevision:revisions[name],categories:[{id:'email',name:'Email'}],page:{nextCursor:qa.pagination&&!u.searchParams.has('cursor')?'cursor-'+name:null},sync:{committedAt:'2026-12-02T18:00:00Z'},items:[{id:'same-provider-message',version:itemVersions[name],subject:'Subject '+name,body:'Private body '+name,bodyState:'plain',headers:{from:r.address},labels:[],occurredAt:'2026-12-02T18:00:00Z',triage:{status:'new',priority:'normal',categoryId:'email',notes:notes[name],assignee:''}}]});
 }
 if(u.pathname.endsWith('/sync'))return name==='b'&&qa.syncFailureB?json({ok:false},500):json(ref);
 if(u.pathname.endsWith('/triage')){if(name==='b'&&qa.conflictB)return json({ok:false},409);if(body.expectedCacheRevision!==revisions[name]||body.expectedItemVersion!==itemVersions[name])return json({ok:false},409);notes[name]=body.patch.notes??notes[name];revisions[name]++;itemVersions[name]++;return json(ref)}
 return json({ok:false},404);
};
qa.controller=renderOperationsInbox(document.getElementById('mount'),{getTenant:()=> 'fixture-brand',getToken:()=> 'fixture-only-login',getSessionId:()=> 'fixture-session',fetcher,eventTarget:window,workspaceName:'Synthetic multi-mailbox fixture'});
</script></body></html>`;
const server = createServer((request, response) => {
  const url = new URL(request.url, origin);
  if (url.pathname === '/qa') { response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); response.end(html); return; }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  if (url.pathname.startsWith('/app/')) {
    const target = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (target.startsWith(path.join(root, 'app') + path.sep)) try {
      assert.ok(statSync(target).isFile()); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); return;
    } catch {}
  }
  response.writeHead(404); response.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), handlers = new Map(), errors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method) handlers.get(message.method)?.(message.params); const call = calls.get(message.id); if (!call) return; calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(new Error(message.error.message)) : call.resolve(message.result); });
  return { errors, on: (name, handler) => handlers.set(name, handler), close: () => socket.close(), async send(method, params = {}) { await opened; const id = ++sequence; return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Synthetic browser timeout: ' + method)), 20000); calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); } };
}
async function evaluate(expression) { const result = await cdp.send('Runtime.evaluate', { expression: `{\n${expression}\n}`, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression, message) { for (let tries = 0; tries < 100; tries++) { if (await evaluate(expression).catch(() => false)) return; await pause(50); } throw new Error(message); }
const mail = name => `[data-oi-item="mail:mailbox-${name}:same-provider-message"]`;
try {
  const profile = path.join(runDir, 'browser-profile'); mkdirSync(profile, { recursive: true });
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let tries = 0; tries < 100 && !existsSync(portFile); tries++) await pause(100); check(existsSync(portFile), 'Fresh hidden browser started');
  const debug = `http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}`, target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  cdp.on('Fetch.requestPaused', event => { const allowed = event.request.url.startsWith(origin + '/') || event.request.url === 'about:blank' || event.request.url.startsWith('data:'); if (!allowed) external.push(event.request.url); void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }); });
  for (const width of [320, 390, 1440]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 1000, deviceScaleFactor: 1, mobile: width < 500 }); await cdp.send('Page.navigate', { url: origin + '/qa' });
    await waitFor(`document.querySelectorAll('[data-oi-item^="mail:"]').length===3`, 'Three mailbox snapshots did not load');
    check(await evaluate(`new Set([...document.querySelectorAll('[data-oi-item^="mail:"]')].map(e=>e.dataset.oiItem)).size===3`), 'Identical provider message IDs remain separately selectable');
    await evaluate(`document.querySelector(${JSON.stringify(mail('b'))}).click();qa.readFailureB=true;qa.hideB=true;document.querySelector('[data-oi-refresh]').click()`);
    await waitFor(`document.body.textContent.includes('Some mailbox requests did not complete') && !document.querySelector(${JSON.stringify(mail('b'))})`, 'Denied B did not clear');
    check(await evaluate(`!!document.querySelector(${JSON.stringify(mail('a'))}) && !!document.querySelector(${JSON.stringify(mail('c'))}) && !document.querySelector('.gm-detail') && !document.body.textContent.includes('b@fixture.invalid')`), 'Denied B detail/address disappear while A/C remain visible');
    await evaluate(`qa.readFailureB=false;qa.hideB=false;document.querySelector('[data-oi-refresh]').click()`); await waitFor(`document.querySelector(${JSON.stringify(mail('b'))})`, 'B restore did not load');
    check(await evaluate(`!document.querySelector('.gm-detail')`), 'Restoring B does not reopen a revoked selection');
    await evaluate(`document.querySelector(${JSON.stringify(mail('b'))}).click();qa.conflictB=true;document.querySelector('[data-gm-triage] textarea').value='My draft B ${width}';document.querySelector('[data-gm-triage]').requestSubmit()`);
    await waitFor(`document.querySelector('[data-gm-review-conflict]')`, 'Conflict review gate did not appear');
    check(await evaluate(`document.querySelector('[data-gm-triage] textarea').value==='My draft B ${width}' && document.querySelector('[data-gm-triage] button').disabled && document.querySelector('.gm-confirm').textContent.includes('Current saved B notes')`), 'CAS conflict preserves draft and shows saved values behind a review gate');
    await evaluate(`qa.conflictB=false;document.querySelector('[data-gm-review-conflict]').click();document.querySelector('[data-gm-triage]').requestSubmit()`);
    await waitFor(`!document.querySelector('[data-gm-review-conflict]') && qa.notes.b==='My draft B ${width}'`, 'Reviewed retry did not save');
    check(await evaluate(`qa.calls.filter(c=>c.method==='PATCH').at(-1).body.expectedCacheRevision===5 && qa.calls.filter(c=>c.method==='PATCH').at(-1).body.expectedItemVersion===4`), 'Retry uses the freshly read exact account/cache/item versions');
    await evaluate(`qa.syncFailureB=true;document.querySelector('[data-oi-sync]').click()`); await waitFor(`document.body.textContent.includes('Sync did not complete.') && !document.querySelector('.gm-coverage').closest('[aria-busy="true"]')`, 'Sync partial result did not settle');
    check(await evaluate(`qa.calls.some(c=>c.path==='/api/business-workspaces/mailboxes/mailbox-c/sync') && !!document.querySelector(${JSON.stringify(mail('b'))}) && document.body.textContent.includes('Showing saved mail')`), 'Sync all reaches C and labels B saved mail truthfully');
    await evaluate(`qa.pagination=true;qa.syncFailureB=false;document.querySelector('[data-oi-refresh]').click()`); await waitFor(`document.querySelector('[data-gm-more="mailbox-b"]')`, 'Pagination fixture did not load');
    await evaluate(`document.querySelector(${JSON.stringify(mail('b'))}).click();qa.paginationFailureB=true;document.querySelector('[data-gm-more="mailbox-b"]').click()`);
    await waitFor(`!document.querySelector(${JSON.stringify(mail('b'))}) && document.body.textContent.includes('More saved mail could not be verified')`, 'Failed pagination did not purge B');
    check(await evaluate(`!!document.querySelector(${JSON.stringify(mail('a'))}) && !!document.querySelector(${JSON.stringify(mail('c'))}) && !document.querySelector('.gm-detail')`), 'Pagination failure preserves A/C and removes B detail');
    await evaluate(`qa.paginationFailureB=false;qa.readFailureB=true;qa.revokeA=true;document.querySelector('[data-oi-refresh]').click()`);
    await waitFor(`!document.querySelector(${JSON.stringify(mail('a'))}) && !!document.querySelector(${JSON.stringify(mail('c'))})`, 'Late membership revocation was not fenced');
    check(await evaluate(`!document.body.textContent.includes('a@fixture.invalid') && !document.body.textContent.includes('Private body a')`), 'Final metadata fence removes A after an earlier successful response');
    check(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`), 'Multi-mailbox coverage/conflict layout has no horizontal overflow');
    await evaluate(`qa.global401=true;document.querySelector('[data-oi-refresh]').click()`); await waitFor(`document.getElementById('mount').textContent===''`, 'Global401 left private Inbox data in the DOM'); checks++;
  }
  check(external.length === 0, 'All non-loopback traffic was absent'); assert.deepEqual(cdp.errors, []);
  const summary = { ok: true, suite: 'gmail-multi-feed-browser', checks, viewports: [320, 390, 1440], noProviderCalls: true, freshHiddenProfile: true, noScreenshots: true };
  writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
} finally { cdp?.close(); browser?.kill(); await new Promise(resolve => server.close(resolve)); }
