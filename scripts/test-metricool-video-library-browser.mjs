import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real component, client and CSS; synthetic native responses only. This owns a
// fresh hidden Chrome profile. CSP and CDP restrict the fixture to loopback.
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'tmp', 'metricool-video-library-browser', new Date().toISOString().replace(/[:.]/gu, '-'));
const chrome = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync);
assert.ok(chrome, 'An owned hidden Chrome is required.');
assert.ok(existsSync(path.join(root, 'app/js/metricool-video-library.js')), 'The video library component must be ready before this fixture runs.');
mkdirSync(artifacts, { recursive: true });
const tenant = 'client-chicagoshots', prefix = '/api/business-workspaces/metricool';
const supported = ['instagram', 'facebook', 'youtube'];
const brand = { id: 'synthetic-video-brand', name: 'ChicagoShots synthetic library' };
const documents = new Map(), requests = [], external = [], serverErrors = [], layouts = [];
let origin, browser, cdp, checks = 0;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const check = (condition, label) => { assert.ok(condition, label); checks++; };
function doc(key) {
  if (!documents.has(key)) documents.set(key, { version: 7, networks: supported.slice(), canManage: true, canWrite: true, selectedBrand: { ...brand }, failed: new Set(), empty: false, hold: false, held: [] });
  return documents.get(key);
}
function metadata(data) {
  const reports = data.daily ? supported.map(dailyReport) : [];
  return { ok: true, tenant_id: tenant, canManage: data.canManage,
    connection: { state: reports.length ? 'ready' : 'authorized', version: data.version, brands: data.selectedBrand ? [{ ...data.selectedBrand }] : [], selectedBrand: data.selectedBrand, lastRefreshedAt: reports[0]?.observedAt || null, pending: false, networks: data.networks }, report: reports[0] || null, reports };
}
function windowFor(days = 30) {
  const until = new Date(); until.setUTCHours(0, 0, 0, 0);
  return { from: new Date(until.getTime() - days * 86400000).toISOString().slice(0, 10), to: new Date(until.getTime() - 86400000).toISOString().slice(0, 10) };
}
function dailyReport(network) {
  const period = windowFor(14), label = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' }[network];
  return { network, ...period, timezone: 'UTC', observedAt: new Date().toISOString(), partial: false,
    columns: [{ id: 'date', label: 'Reported date' }, { id: { instagram: 'IGEV05', facebook: 'FBEV49', youtube: 'YTEV02' }[network], label: label + ' Evolution > Views' }],
    rows: Array.from({ length: 14 }, (_, index) => [new Date(Date.parse(period.from + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10), index * 3]) };
}

// Filled from the same public, parsed DTO consumed by the component. All values
// are deliberately synthetic; no account inventory or provider data is loaded.
function videoReport(network, days, data) {
  const period = windowFor(days);
  const metric = (id, label, value, unit = 'count', aggregation = 'SUM') => ({ id, label, name: label, value, unit, aggregation });
  const row = (id, title, views, watch, unit, offset = 1) => ({ id: network + '-' + id, network, contentId: id,
    title, caption: 'Synthetic ChicagoShots published-content caption ' + id, thumbnailUrl: null,
    url: network === 'youtube' ? 'https://www.youtube.com/watch?v=' + id : network === 'instagram' ? 'https://www.instagram.com/reel/' + id + '/' : 'https://www.facebook.com/watch/?v=' + id,
    publishedAt: new Date(Date.parse(period.to + 'T12:00:00Z') - Math.min(offset, days - 1) * 86400000).toISOString(),
    publishedDate: new Date(Date.parse(period.to + 'T12:00:00Z') - Math.min(offset, days - 1) * 86400000).toISOString().slice(0, 10),
    sourceConnectors: ['Synthetic published content'], metrics: [metric('views', 'Views', views), metric('watch', 'Average watch time', watch, unit, 'AVG'), metric('likes', 'Likes', 0)] });
  let rows = network === 'instagram' ? Array.from({ length: 30 }, (_, index) => row(String(index).padStart(2, '0'), 'Instagram synthetic clip ' + index, index + 1, null, 'seconds', index + 1))
    : network === 'facebook' ? [row('seconds', 'Facebook raw watch-time clip', 20, '0:30', 'unknown', 2), row('unsafe', 'Facebook invalid-source clip', 0, null, 'minutes', 3)]
      : [row('zero', 'Zero views <img src=x onerror="window.injected=true">', 0, 0, 'minutes', 1), row('missing', 'Unavailable watch-time clip', null, null, 'seconds', 2), row('high', 'YouTube highest views clip', 500, 1.5, 'minutes', 3)];
  if (network === 'instagram') rows[1].url = 'javascript:window.injected=true';
  if (network === 'facebook') rows[1].url = 'https://www.youtube.com/watch?v=foreign-platform';
  if (network === 'youtube') rows[0].metrics.push(metric('retention', 'Audience retention', 0, 'percent', 'AVG'), metric('engagement', 'Engagement', 2, 'per_1000_reached', 'SINGLE'), metric('unknown', 'Unclassified provider value', 7, 'unknown'));
  if (data.empty) rows = [];
  return { brandId: data.selectedBrand.id, network, days, ...period, timezone: 'UTC', observedAt: new Date().toISOString(), truncated: network === 'instagram' && !data.empty, rows,
    coverage: { connector: 'Synthetic owned Metricool content fixture', connectors: ['Synthetic published content'], requestedDays: days, completeness: 'bounded_provider_response', missingValues: 'unavailable_not_zero', returnedRows: rows.length + (network === 'instagram' && !data.empty ? 5 : 0), retainedRows: rows.length, excludedRows: 0, detail: 'Synthetic bounded provider content response for the requested publication window. This is not a complete archive.' } };
}

function html(key) {
  const integration = key.startsWith('integration-'), initial = { ...metadata(doc(key)), canWrite: doc(key).canWrite };
  return `<!doctype html><html lang="en" data-command-os="2040" data-business="client-chicagoshots"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/command-os.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/analytics-sources.css"><style>body{margin:0;background:#090f15;display:block!important}main{box-sizing:border-box;width:100%;max-width:1180px;margin:auto;padding:14px;min-width:0}</style></head><body><main id="mount"${integration ? '' : ' class="metricool-analytics"'}></main><script type="module">
import {mountMetricoolVideoLibrary} from '/app/js/metricool-video-library.js';
import {createMetricoolAnalyticsClient,renderMetricoolAnalytics} from '/app/js/metricool-analytics.js';
window.qa={key:${JSON.stringify(key)},tenant:${JSON.stringify(tenant)},token:'synthetic-video-login',session:'synthetic-video-session',identity:'synthetic-video-owner',context:${JSON.stringify(initial)},alive:true,invalidated:0,metadataUpdates:[],signals:[],streams:[],headersReceived:0,bodyReads:0,bodyBytes:0,busy:[]};
qa.fetcher=(url,options)=>{qa.signals.push(options.signal);return fetch(url,{...options,headers:{...options.headers,'x-fixture-case':qa.key}}).then(response=>{qa.headersReceived++;const trace={url,reads:0,bytes:0};qa.streams.push(trace);const stream=response.body;if(stream){const getReader=stream.getReader.bind(stream);Object.defineProperty(stream,'getReader',{value(...args){const reader=getReader(...args),read=reader.read.bind(reader);Object.defineProperty(reader,'read',{value(...params){qa.bodyReads++;trace.reads++;return read(...params).then(part=>{qa.bodyBytes+=part.value?.byteLength||0;trace.bytes+=part.value?.byteLength||0;return part})}});return reader}})}return response})};
const scope={getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,getIdentity:()=>qa.identity,eventTarget:window,isActive:()=>qa.alive,fetcher:qa.fetcher};
${integration ? `qa.facade={location:{origin:'https://app.phantomforce.online'},addEventListener:(...args)=>window.addEventListener(...args),removeEventListener:(...args)=>window.removeEventListener(...args),open(){throw Error('OAuth is outside this video fixture')}};qa.controller=renderMetricoolAnalytics(document.querySelector('#mount'),{...scope,windowObject:qa.facade,hydrateOnOpen:true});`
    : `qa.client=createMetricoolAnalyticsClient({...scope,onInvalidate:()=>{qa.invalidated++;qa.alive=false;qa.controller?.destroy();document.querySelector('#mount').replaceChildren()}});
qa.controller=mountMetricoolVideoLibrary(document.querySelector('#mount'),{getContext:()=>qa.context,client:qa.client,isActive:()=>qa.alive&&qa.client.active(),onMetadata:value=>{qa.metadataUpdates.push(value.connection?.version);qa.context={...qa.context,...value,connection:{...qa.context.connection,...value.connection},canWrite:qa.context.canWrite}},onVersion:version=>{qa.metadataUpdates.push(version);qa.context.connection.version=version},onBusy:value=>qa.busy.push(value),onInvalid:()=>{qa.alive=false;qa.controller?.destroy()}});`}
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
    try { assert.ok(statSync(target).isFile()); response.writeHead(200, { 'content-type': target.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'no-store' }); response.end(readFileSync(target)); } catch { json(404, {}); }
    return;
  }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  const key = request.headers['x-fixture-case'], data = doc(key); let raw = '';
  for await (const chunk of request) { raw += chunk; assert.ok(raw.length <= 4096, 'Fixture request is bounded.'); }
  const body = raw ? JSON.parse(raw) : undefined;
  requests.push({ key, method: request.method, path: url.pathname, body });
  assert.equal(request.headers['x-phantomforce-business'], tenant);
  assert.equal(request.headers.authorization, 'Bearer synthetic-video-login');
  assert.equal(request.headers['x-phantomforce-session'], 'synthetic-video-session');
  if (data.status) return json(data.status, { ok: false, error: 'PRIVATE_VIDEO_PROVIDER_DETAIL' });
  if (request.method === 'GET' && url.pathname === prefix) return json(200, metadata(data));
  assert.equal(request.method, 'POST');
  assert.equal(body.expectedVersion, data.version, 'Each request uses the latest native version.');
  if (url.pathname === prefix + '/accounts') { data.version++; return json(200, metadata(data)); }
  assert.equal(url.pathname, prefix + '/videos');
  assert.ok(data.networks.includes(body.network)); assert.ok([14, 30, 90, 365].includes(body.days));
  data.version++;
  if (data.failed.delete(body.network)) return json(data.failStatus || 503, { ok: false, error: 'PRIVATE_VIDEO_PROVIDER_DETAIL' });
  const value = { ...metadata(data), videoReport: videoReport(body.network, body.days, data) };
  if (data.hold) {
    data.hold = false; const serialized = JSON.stringify(value), opening = '{"ok":'; assert.ok(serialized.startsWith(opening));
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.write(opening);
    data.held.push(() => { if (!response.destroyed) response.end(serialized.slice(opening.length)); }); return;
  }
  return json(200, value);
})().catch(error => { serverErrors.push(error.message); if (!response.headersSent) response.writeHead(500); response.end(); }); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;

function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), interceptions = new Set(), errors = [], interceptionErrors = []; let sequence = 0;
  const opened = new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  async function send(method, params = {}) {
    await opened; return new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { calls.delete(id); reject(Error('Owned browser command timed out: ' + method)); }, 20000);
      calls.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  }
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const value = message.params, allowed = value.request.url.startsWith(origin + '/') || value.request.url === 'about:blank' || value.request.url.startsWith('data:');
      if (!allowed) external.push(value.request.url);
      const task = send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: value.requestId } : { requestId: value.requestId, errorReason: 'BlockedByClient' })
        .catch(error => { if (error.code !== -32602 || error.message !== 'Invalid InterceptionId.') interceptionErrors.push(error); }).finally(() => interceptions.delete(task));
      interceptions.add(task);
    }
    const call = calls.get(message.id); if (call) { calls.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Object.assign(Error(message.error.message), { code: message.error.code })) : call.resolve(message.result); }
  });
  return { send, errors, healthy() { if (interceptionErrors.length) throw interceptionErrors[0]; }, async settle() { while (interceptions.size) await Promise.all([...interceptions]); this.healthy(); }, close() { socket.close(); } };
}
async function evaluate(expression) {
  cdp.healthy(); const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value;
}
async function until(expression, label) { for (let index = 0; index < 150; index++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(35); } throw Error(label); }
const callsFor = key => requests.filter(row => row.key === key);
const videoCalls = key => callsFor(key).filter(row => row.path === prefix + '/videos');
async function visit(width, key) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: width < 700 });
  await cdp.send('Page.navigate', { url: origin + '/qa?case=' + encodeURIComponent(key) }); await until('window.qa?.controller', 'Video component mount missing.');
}
async function change(selector, value, type = 'change') {
  await evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node)throw Error('Missing fixture control');node.value=${JSON.stringify(value)};node.dispatchEvent(new Event(${JSON.stringify(type)},{bubbles:true}));})()`);
}
async function capture(label, selector = '[data-video-library]') {
  const layout = await evaluate(`(()=>{const panel=document.querySelector(${JSON.stringify(selector)});return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,panelWidth:panel.getBoundingClientRect().width,controls:[...panel.querySelectorAll('button,input,select,a')].filter(node=>node.getClientRects().length).map(node=>{const rect=node.getBoundingClientRect();return {text:node.textContent.slice(0,60),left:rect.left,right:rect.right,width:rect.width,height:rect.height,fragments:node.getClientRects().length}})}})()`);
  check(layout.scrollWidth <= layout.width + 1, label + ' has no page overflow.');
  check(layout.controls.every(item => item.left >= -1 && item.right <= layout.width + 1), label + ' keeps controls inside the viewport.');
  check(layout.controls.every(item => item.fragments === 1), label + ' has intact control boxes.');
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(path.join(artifacts, label + '.png'), Buffer.from(screenshot.data, 'base64')); layouts.push({ label, ...layout });
}

try {
  const profile = path.join(artifacts, 'browser-profile'); mkdirSync(profile);
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--user-data-dir=' + profile, '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--no-default-browser-check', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort'); for (let index = 0; index < 100 && !existsSync(portFile); index++) await pause(60);
  check(existsSync(portFile), 'A fresh owned hidden browser starts.');
  const debug = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8').split('\n')[0];
  const target = await fetch(debug + '/json/new?about:blank', { method: 'PUT' }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  for (const width of [320, 390, 1440]) {
    const key = 'journey-' + width; await visit(width, key);
    await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.querySelectorAll("[data-video-row]").length===25', 'Automatic library loading did not settle.');
    check(videoCalls(key).length === 3 && videoCalls(key).every(row => row.body.days === 30), width + ' opens the three connected content reports once for the default30-day window.');
    check(callsFor(key)[0].path === prefix + '/accounts' && videoCalls(key).map(row => row.body.network).join(',') === supported.join(','), width + ' checks actual inventory before sequential network requests.');
    check(await evaluate('qa.context.connection.version===11&&qa.busy.at(-1)===false'), width + ' advances the parent native version and settles busy state.');
    check(await evaluate('JSON.stringify([...document.querySelector("[data-video-range]").options].map(option=>option.value))===JSON.stringify(["14","30","90","365"])'), width + ' offers the supported explicit publication windows.');
    check(await evaluate('document.body.textContent.includes("35 matching returned videos")&&document.body.textContent.includes("truncated")&&document.body.textContent.includes("Showing videos returned by Metricool for the selected window")'), width + ' describes the report windows and bounded returned rows.');
    await capture('library-' + width);
    const reads = callsFor(key).length;
    await evaluate('document.querySelector("[data-video-search]").focus()'); await change('[data-video-search]', 'Zero views', 'input');
    check(await evaluate('document.querySelectorAll("[data-video-row]").length===1&&document.activeElement.hasAttribute("data-video-search")&&document.activeElement.value==="Zero views"'), width + ' searches locally and preserves real keyboard input focus.');
    check(await evaluate('JSON.stringify([...document.querySelector("[data-video-row]").children].slice(2,4).map(node=>node.textContent))===JSON.stringify(["0","0 min"])'), width + ' keeps actual zero views and zero watch minutes visible.');
    await evaluate('document.querySelector("[data-video-select=youtube-zero]").click()');
    check(await evaluate('document.querySelector("[data-video-detail]")?.textContent.includes("0 min")&&document.querySelector("[data-video-detail]").textContent.includes("0%")&&document.querySelector("[data-video-detail]").textContent.includes("2 / 1,000 reached")&&document.querySelector("[data-video-detail]").textContent.includes("7 · unit not reported")'), width + ' detail retains minutes, percentages, provider rate units and unknown-unit disclosure.');
    check(await evaluate('!window.injected&&!document.querySelector("[data-video-library] img")&&document.querySelector("[data-video-detail] h3").textContent.includes("<img src=x")'), width + ' hostile titles stay inert text.');
    check(await evaluate('(()=>{const title=document.querySelector("[data-video-detail] h3");return title.scrollWidth<=title.clientWidth+1})()'), width + ' wraps long detail titles inside the card without clipping.');
    const disclosure = await evaluate('(()=>{const detail=document.querySelector("[data-video-detail]"),source=detail.querySelector(".metricool-video-source-details");return {exists:!!source,open:source?.open,summary:source?.querySelector("summary").textContent,visibleRaw:[...source.querySelectorAll("p")].map(node=>({rects:node.getClientRects().length,visible:node.checkVisibility()})),mainHasRaw:detail.querySelector(".metricool-video-metrics").textContent.includes("Provider field:")}})()');
    check(disclosure.exists && !disclosure.open && disclosure.summary === 'Source details' && disclosure.visibleRaw.every(item => !item.visible) && !disclosure.mainHasRaw, width + ' keeps raw provider metadata in a closed source disclosure rather than the main metrics. ' + JSON.stringify(disclosure));
    check(await evaluate('(()=>{const detail=document.querySelector("[data-video-detail]");return [...detail.querySelectorAll(".metricool-video-note")].some(node=>node.getClientRects().length>0&&node.textContent.includes("Synthetic bounded provider content response for the requested publication window"))})()'), width + ' visibly retains the returned report coverage and source basis beside the selected video.');
    await evaluate('document.querySelector(".metricool-video-source-details summary").click()');
    check(await evaluate('(()=>{const source=document.querySelector(".metricool-video-source-details");return source.open&&[...source.querySelectorAll("p")].some(node=>node.getClientRects().length>0&&node.textContent.includes("Provider field:"))})()'), width + ' makes the original provider field definitions available through an explicit disclosure.');
    await evaluate('document.querySelector(".metricool-video-source-details summary").click()');
    check(await evaluate('(()=>{const link=document.querySelector("[data-video-detail] a");return link?.href==="https://www.youtube.com/watch?v=zero"&&link.target==="_blank"&&link.rel.includes("noopener")&&link.rel.includes("noreferrer")})()'), width + ' detail offers only the safe external source with opener and referrer protection.');
    await capture('detail-' + width);
    await evaluate('document.querySelector("[data-video-close]").click()');
    check(await evaluate('!document.querySelector("[data-video-detail]")&&document.activeElement.dataset.videoSelect==="youtube-zero"'), width + ' closing detail returns focus to a visible video control.');
    await change('[data-video-search]', '', 'input'); await change('[data-video-platform]', 'youtube'); await change('[data-video-sort]', 'views');
    check(await evaluate('JSON.stringify([...document.querySelectorAll("[data-video-row]")].map(node=>node.dataset.videoRow))===JSON.stringify(["youtube-high","youtube-zero","youtube-missing"])'), width + ' filters by network and sorts reported views with missing values last.');
    await change('[data-video-search]', 'Unavailable', 'input');
    check(await evaluate('JSON.stringify([...document.querySelector("[data-video-row]").children].slice(2,4).map(node=>node.textContent))===JSON.stringify(["Unavailable","Unavailable"])'), width + ' keeps missing views and watch time distinct from zero.');
    await change('[data-video-search]', '', 'input'); await change('[data-video-platform]', 'facebook');
    check(await evaluate('document.querySelector("[data-video-row=facebook-seconds]").children[3].textContent==="0:30 · unit not reported"'), width + ' retains raw provider watch-time text without inferring a conversion or unit.');
    await evaluate('document.querySelector("[data-video-select=facebook-unsafe]").click()');
    check(await evaluate('!document.querySelector("[data-video-detail] a")'), width + ' a mismatched platform URL is not linked.');
    await evaluate('document.querySelector("[data-video-close]").click()');
    await change('[data-video-platform]', 'instagram'); await change('[data-video-search]', 'Instagram synthetic clip 1', 'input');
    await evaluate('document.querySelector("[data-video-select=instagram-01]").click()');
    check(await evaluate('!document.querySelector("[data-video-detail] a")&&![...document.querySelectorAll("[data-video-library] a")].some(node=>node.protocol==="javascript:")&&!window.injected'), width + ' an executable source URL is removed before rendering.');
    await evaluate('document.querySelector("[data-video-close]").click()'); await change('[data-video-search]', '', 'input'); await change('[data-video-platform]', 'all'); await change('[data-video-sort]', 'newest');
    await evaluate('[...document.querySelectorAll("[data-video-focus]")].find(node=>node.dataset.videoFocus==="next").click()');
    check(await evaluate('document.querySelectorAll("[data-video-row]").length===10&&document.body.textContent.includes("Page 2 of 2")'), width + ' pagination exposes the remaining returned rows locally.');
    check(callsFor(key).length === reads, width + ' search, filters, sorting, details, source inspection and pagination perform no network reads.');
    const beforeRange = videoCalls(key).length; doc(key).hold = true; await change('[data-video-range]', '14');
    await until('qa.streams.some(trace=>trace.url.endsWith("/videos")&&trace.bytes===6&&trace.reads>=2)', 'A real held video body did not begin streaming.');
    check(doc(key).held.length === 1 && await evaluate('document.querySelectorAll("[data-video-row]").length===0&&!document.querySelector("[data-video-detail]")'), width + ' a new requested range clears old content while its actual body is pending.');
    for (const release of doc(key).held.splice(0)) release();
    await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.querySelectorAll("[data-video-row]").length===25', 'Changed publication range did not settle.');
    check(videoCalls(key).slice(beforeRange).length === 3 && videoCalls(key).slice(beforeRange).every(row => row.body.days === 14), width + ' changing the window requests that exact range for every connected network.');
    check(await evaluate(`document.body.textContent.includes(${JSON.stringify(windowFor(14).from)})&&document.body.textContent.includes(${JSON.stringify(windowFor(14).to)})`), width + ' returned publication bounds remain visible.');
  }

  for (const width of [320, 1440]) {
    const key = 'integration-' + width; doc(key).daily = true; await visit(width, key);
    await until('document.querySelector("[data-metricool-action=surface-overview]")?.getAttribute("aria-pressed")==="true"&&document.querySelectorAll(".metricool-chart").length===3', 'Default account charts did not load.');
    check(await evaluate('[...document.querySelectorAll(".metricool-chart")].every(node=>node.getBoundingClientRect().width>0)&&!document.querySelector("[data-video-library]")'), width + ' parent opens visible account charts and leaves video reports unloaded.');
    check(callsFor(key)[0].method === 'GET' && videoCalls(key).length === 0, width + ' visible saved charts require no video report requests.');
    await evaluate('document.querySelector("[data-metricool-action=surface-videos]").click()');
    await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.querySelectorAll("[data-video-row]").length===25', 'Published videos did not settle through nested parent repaints.');
    check(videoCalls(key).length === 3 && videoCalls(key).every(row => row.body.days === 30), width + ' opening Published videos loads 30-day reports for the connected networks.');
    await capture('parent-videos-' + width, '[data-metricool-analytics]');
    const beforeSwitch = callsFor(key).length;
    await change('[data-video-search]', 'YouTube highest', 'input'); await evaluate('qa.retainedVideoRoot=document.querySelector("[data-video-library]").parentElement;document.querySelector("[data-metricool-action=surface-overview]").click()');
    await until('!document.querySelector(".metricool-overview").hidden&&document.querySelectorAll(".metricool-chart").length===3', 'Account overview did not restore the existing network charts.');
    check(await evaluate('document.querySelector("[data-metricool-action=surface-overview]").getAttribute("aria-pressed")==="true"&&[...document.querySelectorAll(".metricool-chart")].every(node=>node.getBoundingClientRect().width>0)&&document.querySelector("[data-video-library]").parentElement.hidden'), width + ' Account overview visibly restores all three existing charts.');
    await capture('parent-overview-' + width, '[data-metricool-analytics]');
    await evaluate('document.querySelector("[data-metricool-action=surface-videos]").click()');
    check(await evaluate('document.querySelector("[data-video-library]").parentElement===qa.retainedVideoRoot&&document.querySelector("[data-video-search]").value==="YouTube highest"&&document.querySelectorAll("[data-video-row]").length===1'), width + ' switching views retains the scoped video mount, returned data and local filters.');
    check(callsFor(key).length === beforeSwitch, width + ' switching between videos and existing charts performs no extra provider refresh.');
  }

  const empty = 'empty-window'; Object.assign(doc(empty), { networks: ['youtube'], empty: true }); await visit(390, empty);
  await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.body.textContent.includes("No video rows were returned")', 'Empty returned window did not settle.');
  check(await evaluate('document.querySelectorAll("[data-video-row]").length===0&&document.body.textContent.includes("No video rows were returned for this window")&&document.body.textContent.includes("0 returned")'), 'An empty window is honest about coverage and never invents zero-performance videos.');
  await capture('empty-window-390');

  const failure = 'isolated-failure'; doc(failure).failed.add('instagram'); await visit(390, failure);
  await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.querySelectorAll("[data-video-row]").length===5', 'A provider failure prevented successful siblings from settling.');
  const failedReads = callsFor(failure);
  check(failedReads.map(row => row.method + ':' + row.path.slice(prefix.length)).join(',') === 'POST:/accounts,POST:/videos,GET:,POST:/videos,POST:/videos', 'An account-specific failure rechecks native metadata before continuing the other networks.');
  check(await evaluate('document.querySelector("[data-video-refresh=instagram]")&&!document.body.textContent.includes("PRIVATE_VIDEO_PROVIDER_DETAIL")&&!document.querySelector("[data-video-row^=instagram]")'), 'Failed network rows are absent, successful reports remain and provider diagnostics are hidden.');
  const beforeRetry = videoCalls(failure).length; await evaluate('document.querySelector("[data-video-refresh=instagram]").click()');
  await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.body.textContent.includes("35 matching returned videos")', 'A single-network retry did not recover.');
  check(videoCalls(failure).length === beforeRetry + 1 && videoCalls(failure).at(-1).body.network === 'instagram', 'Retry requests only the failed network and keeps successful sibling reports.');
  await capture('recovered-390');
  for (const status of [409, 429]) {
    const key = 'stop-' + status; Object.assign(doc(key), { failed: new Set(['instagram']), failStatus: status }); await visit(390, key);
    await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"&&document.querySelector("[data-video-refresh=instagram]")', status + ' did not settle into a retryable state.');
    check(videoCalls(key).length === 1 && callsFor(key).at(-1).method === 'GET', status + ' rechecks current authority and stops remaining provider reads.');
  }

  for (const access of ['readonly', 'noncanonical']) {
    const key = 'access-' + access; Object.assign(doc(key), access === 'readonly' ? { canManage: false } : { canWrite: false }); await visit(320, key);
    await until('document.querySelector("[data-video-library]")?.getAttribute("aria-busy")==="false"', 'A restricted access state did not settle.');
    check(callsFor(key).length === 0 && await evaluate('!document.querySelector("[data-video-refresh]")&&document.querySelectorAll("[data-video-row]").length===0'), access + ' performs no automatic video or inventory reads and exposes no stale private content.');
  }

  const held = 'scope-abort'; Object.assign(doc(held), { networks: ['youtube'], hold: true }); await visit(320, held);
  await until('qa.streams.some(trace=>trace.url.endsWith("/videos")&&trace.bytes===6&&trace.reads>=2)', 'The scope test never entered a stalled streaming video body.');
  check(doc(held).held.length === 1, 'The server holds an actual started streaming body before scope teardown.');
  await evaluate('qa.heldSignal=qa.signals.at(-1);qa.tenant="different-synthetic-workspace";window.dispatchEvent(new Event("pf:business-switch-start"))');
  for (const release of doc(held).held.splice(0)) release(); await pause(80);
  check(await evaluate('qa.heldSignal.aborted&&qa.invalidated===1&&!qa.client.active()&&document.querySelector("#mount").childElementCount===0'), 'A workspace switch aborts an actual streamed body and late private rows cannot repaint.');

  const denial = 'authority-denial'; Object.assign(doc(denial), { networks: ['youtube'] }); await visit(390, denial);
  await until('document.querySelectorAll("[data-video-row]").length===3&&document.querySelector("[data-video-library]").getAttribute("aria-busy")==="false"', 'Denial fixture did not first load genuine synthetic rows.');
  doc(denial).status = 403; await evaluate('void qa.controller.refresh("youtube")'); await until('qa.invalidated===1', 'Native access denial did not invalidate the component.');
  check(await evaluate('!qa.client.active()&&document.querySelector("#mount").childElementCount===0'), 'Current native403 clears previously returned video details and rows.');

  await cdp.settle();
  check(!external.length && !serverErrors.length && !cdp.errors.length, 'The owned browser made no provider requests and had no server or uncaught product errors.');
  check(requests.every(row => row.path === prefix || row.path === prefix + '/accounts' || row.path === prefix + '/videos'), 'Only native metadata, inventory and read-only video report endpoints were exercised.');
  const result = { ok: true, suite: 'metricool-video-library-browser', checks, viewports: [320, 390, 1440], hiddenOwnedProfile: true, loopbackOnly: true, noProviderCalls: true, realNativeClient: true, realStreamingAbort: true, layouts, artifacts };
  writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, layouts: layouts.map(({ label, width, scrollWidth }) => ({ label, width, scrollWidth })) }));
} finally {
  cdp?.close(); browser?.kill();
  for (const data of documents.values()) for (const release of data.held) release();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
