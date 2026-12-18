import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Disposable Chrome profile and static-only server. API requests get a fixed
// unavailable response; no proxy, recovery launcher, or real service is used.
const root = fileURLToPath(new URL("../", import.meta.url));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = path.join(root, "tmp", "enterprise-shell", stamp);
const businesses = [
  { id: "phantomforce", name: "PhantomForce" },
  { id: "client-chicagoshots", name: "ChicagoShots" },
  { id: "occasionally-odd", name: "Occasionally Odd" },
];
const activeBusinesses = businesses.filter((business) => business.id !== "occasionally-odd");
const chromePath = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
assert.ok(chromePath, "Chrome is required for business workspace browser QA");
mkdirSync(runDir, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(() => resolve(port)); });
});
async function ready(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { const response = await fetch(url); if (response.ok) return response; } catch {}
    await sleep(150);
  }
  throw new Error(`Local test service did not become ready: ${url}`);
}
function connect(url) {
  const socket = new WebSocket(url);
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  const open = new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (!pending.has(message.id)) return;
    const task = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result);
  });
  return {
    errors,
    close: () => socket.close(),
    async send(method, params = {}) {
      await open;
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser call timed out: ${method}`)); }, 20000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}
async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function waitFor(cdp, expression, label) {
  let lastError;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { if (await evaluate(cdp, expression)) return; } catch (error) { lastError = error; }
    await sleep(150);
  }
  throw new Error(`${label}${lastError ? `: ${lastError.message}` : ""}`);
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(1500)]);
}
const entrySource = readFileSync(path.join(root, 'app', 'js', 'main.js'), 'utf8');
const storeVersion = entrySource.match(/from ["']\.\/store\.js\?v=([^"']+)["']/)?.[1];
const customizationVersion = entrySource.match(/from ["']\.\/customization\.js\?v=([^"']+)["']/)?.[1];
assert.ok(storeVersion && customizationVersion, 'The app entry module must identify its shared store and customization modules');
const coreExpression = `import('/app/js/store.js?v=${storeVersion}')`;
const customizationExpression = `import('/app/js/customization.js?v=${customizationVersion}')`;
const configurations = new Map();
const baselineCommit = "41152a41";
const baselineRoot = path.join(runDir, "baseline-source");
mkdirSync(baselineRoot);
const archive = path.join(runDir, "baseline.tar");
execFileSync("git", ["archive", "--format=tar", `--output=${archive}`, baselineCommit, "app"], { cwd: root, windowsHide: true });
execFileSync("tar", ["-xf", archive, "-C", baselineRoot], { windowsHide: true });
let sourceRoot = baselineRoot;
const staticPort = await freePort();
const debugPort = await freePort();
const base = `http://127.0.0.1:${staticPort}`;
let apiRequests = 0;
const server = createServer((request, response) => {
  const url = new URL(request.url, base);
  if (url.pathname === "/health") { response.writeHead(200, { "content-type": "application/json" }); response.end('{"ok":true}'); return; }
  if (!url.pathname.startsWith("/app/")) {
    apiRequests++;
    const configuration = configurations.get(url.searchParams.get("tenant_id"));
    if (configuration && url.pathname === "/phantom-ai/customization/config") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ tenant_id: configuration.tenantId, configuration, entitlements: { internalPhantomForce: true }, can_manage_configuration: true, can_manage_definitions: true })); return;
    }
    response.writeHead(503, { "content-type": "application/json" }); response.end('{"ok":false,"error":"isolated_test_api_disabled"}'); return;
  }
  const target = path.resolve(sourceRoot, `.${decodeURIComponent(url.pathname)}`);
  if (!target.startsWith(path.resolve(sourceRoot, "app") + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    if (!statSync(target).isFile()) throw new Error("Not a file");
    const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".json": "application/json", ".woff2": "font/woff2" }[path.extname(target)] || "application/octet-stream";
    response.writeHead(200, { "content-type": mime, "cache-control": "no-store" }); response.end(readFileSync(target));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise((resolve) => server.listen(staticPort, "127.0.0.1", resolve));
const results = [], failures = [], screenshots = [];
let checks = 0, chrome, cdp;
const check = (value, label, detail) => { checks++; if (!value) failures.push({ label, detail }); };
const equal = (actual, expected, label) => check(JSON.stringify(actual) === JSON.stringify(expected), label, { actual, expected });
const domHelpers = `const visible=e=>{if(!e)return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return !e.closest('[hidden],[inert],[aria-hidden="true"]')&&r.width>1&&r.height>1&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)>.01};const box=e=>e?e.getBoundingClientRect().toJSON():null;`;
async function key(name, shift = false) {
  const code = { Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, Enter: 13 }[name];
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 });
}
async function viewport(width) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: width === 3840 ? 2160 : 1000, deviceScaleFactor: 1, mobile: width <= 900 });
  await sleep(150);
}
async function capture(label) {
  await sleep(650);
  const output = path.join(runDir, `${label}.png`);
  const result = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(output, Buffer.from(result.data, "base64")); screenshots.push(output);
}
async function boot() {
  await cdp.send("Page.navigate", { url: `${base}/app/index.html?session=admin` });
  await waitFor(cdp, `document.querySelector('[data-business-select]')?.options.length >= 2 && document.querySelector('[data-nav]')?.children.length`, "Full application shell did not render");
  await sleep(800);
}
async function switchBusiness(id) {
  await evaluate(cdp, `(()=>{const select=document.querySelector('[data-business-select]');if(select.value!==${JSON.stringify(id)}){select.value=${JSON.stringify(id)};select.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
  await waitFor(cdp, `(async()=>{const c=await ${coreExpression};return c.currentTenantId()===${JSON.stringify(id)}&&!document.querySelector('.business-switch-curtain')&&!document.querySelector('[data-business-select]').disabled})()`, `Workspace ${id} did not switch`);
  await sleep(350);
}
async function navigate(id) {
  await evaluate(cdp, `location.hash='#page/'+${JSON.stringify(id)}`);
  await waitFor(cdp, `document.querySelector('[data-workspace-page="${id}"]') || ${JSON.stringify(id)}==='dashboard' && document.documentElement.dataset.activeNav==='dashboard'`, `Route ${id} did not render`);
  await sleep(400);
}
async function shellAudit() {
  return evaluate(cdp, `(()=>{${domHelpers}
    const shell=document.querySelector('[data-phantom]'),sidebar=document.querySelector('.sidebar'),main=document.querySelector('.app-main'),head=document.querySelector('[data-os-command-rail]'),dock=document.querySelector('[data-mobile-bottom-nav]');
    const buttons=[...sidebar.querySelectorAll('[data-nav-id]')];
    return {width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,heading:document.querySelector('.enterprise-context-current')?.textContent,header:box(head),main:box(main),sidebar:box(sidebar),dock:box(dock),sidebarVisible:visible(sidebar),dockVisible:visible(dock),businessSelectVisible:visible(document.querySelector('[data-business-select]')),primaryButtons:document.querySelectorAll('.os-primary-nav [data-nav-id]').length,
      nav:buttons.map(e=>({id:e.dataset.navId,label:e.querySelector('span')?.textContent.trim(),labelBox:box(e.querySelector('span')),buttonBox:box(e),zone:e.closest('[data-nav-bottom]')?'bottom':'main',current:e.getAttribute('aria-current'),active:e.classList.contains('is-active'),height:e.getBoundingClientRect().height})),
      shellRows:getComputedStyle(shell).gridTemplateRows,shellColumns:getComputedStyle(shell).gridTemplateColumns,active:document.documentElement.dataset.activeNav,
      visibleDockItems:[...dock.querySelectorAll('button')].filter(visible).map(e=>({id:e.dataset.mobileNav||'more',rect:box(e)})),visibleHeaderButtons:[...head.querySelectorAll('button,select')].filter(visible).map(e=>({label:e.textContent.trim().slice(0,50)||e.getAttribute('aria-label'),rect:box(e)})),
      console:box(document.querySelector('.console')),workspace:box(document.querySelector('.workspace-page'))};
  })()`);
}
async function reachableUtilities(label) {
  const entries=await evaluate(cdp, `(()=>{const result=[];for(const entry of document.querySelectorAll('[data-nav-bottom] [data-nav-id]')){entry.scrollIntoView({block:'nearest'});const r=entry.getBoundingClientRect(),at=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);result.push({id:entry.dataset.navId,hit:!!at&&entry.contains(at)});}return result})()`);
  for(const entry of entries)check(entry.hit,`${label}: utility ${entry.id} can be scrolled to and pointed at`);
}
try {
  chrome = spawn(chromePath, ["--headless=new", `--remote-debugging-port=${debugPort}`, "--remote-allow-origins=*", `--user-data-dir=${path.join(os.tmpdir(), `phantomforce-enterprise-qa-${process.pid}-${stamp}`)}`, "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--no-first-run", "--no-default-browser-check", "about:blank"], { windowsHide: true, stdio: "ignore" });
  await ready(`http://127.0.0.1:${debugPort}/json/version`);
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" }).then(r => r.json());
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs", { urls: ["https://*", "http://localhost:*", "http://127.0.0.1:7100/*", "http://127.0.0.1:8000/*"] });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{const realFetch=window.fetch.bind(window);window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);if(url.origin!==location.origin)return Promise.resolve(new Response('{"ok":false,"error":"isolated_test_external_disabled"}',{status:503,headers:{'content-type':'application/json'}}));return realFetch(input,init)}})();` });
  await boot();
  for (const width of [1440, 3840, 390, 320]) { await viewport(width); await capture(`before-${width}`); }
  sourceRoot = root;
  await cdp.send("Network.clearBrowserCache");
  await boot();
  await evaluate(cdp, `(async()=>{const c=await ${coreExpression};for(const ws of ['phantomforce','client-chicagoshots'])c.store.state.leads.push({id:'enterprise-fixture',ws,name:'PRIVATE-ENTERPRISE-'+ws,status:'new'});c.store.save();return true})()`);
  const essentialOwner = ['settings','developer','vacation','memory','adminos','runtime','phantomplay','phantomstore','automation','audit','planner','intelligence'];
  for (const width of [1440,3840,1024,768,390,320]) {
    await viewport(width);
    await switchBusiness('phantomforce');
    const audit = await shellAudit(); results.push(audit);
    equal(audit.overflow <= 2, true, `${width}: no document horizontal overflow`);
    check(audit.businessSelectVisible, `${width}: organization picker remains visible`);
    equal(audit.primaryButtons, 0, `${width}: header breadcrumb is not a duplicate navigation row`);
    equal(new Set(audit.nav.map(n=>n.id)).size, audit.nav.length, `${width}: each sidebar route appears once`);
    for(const id of essentialOwner)check(audit.nav.some(n=>n.id===id),`${width}: owner retains ${id}`);
    for(const id of ['memory','settings','developer','vacation'])equal(audit.nav.find(n=>n.id===id)?.zone,'bottom',`${width}: ${id} stays in utility zone`);
    check(audit.nav.every(n=>n.height>=35),`${width}: sidebar controls retain useful hit height`);
    for(const item of audit.nav)check(item.labelBox.width>=45&&item.buttonBox.width>=150,`${width}: ${item.id} retains readable label space`,{button:item.buttonBox,label:item.labelBox});
    for(let left=0;left<audit.visibleHeaderButtons.length;left++)for(let right=left+1;right<audit.visibleHeaderButtons.length;right++){
      const a=audit.visibleHeaderButtons[left],b=audit.visibleHeaderButtons[right];
      const overlapWidth=Math.min(a.rect.right,b.rect.right)-Math.max(a.rect.left,b.rect.left),overlapHeight=Math.min(a.rect.bottom,b.rect.bottom)-Math.max(a.rect.top,b.rect.top);
      check(overlapWidth<=1||overlapHeight<=1,`${width}: header ${a.label}/${b.label} do not overlap`,{a,b});
    }
    if(width>900){
      check(audit.sidebarVisible,`${width}: persistent desktop sidebar visible`);
      check(!audit.dockVisible,`${width}: no duplicate desktop bottom dock`);
      check(audit.sidebar.x+audit.sidebar.width<=audit.main.x+1,`${width}: content and sidebar do not overlap`,audit);
      check(audit.header.y+audit.header.height<=audit.main.y+1,`${width}: content below header`);
      if(width===1440)await reachableUtilities('Desktop');
      await evaluate(cdp, `document.querySelector('[data-os-menu-btn]').focus();document.querySelector('[data-os-menu-btn]').click()`);
      await waitFor(cdp, `!document.querySelector('[data-os-menu]').hidden`, 'All sections did not open');
      await waitFor(cdp, `document.querySelector('[data-os-menu]').contains(document.activeElement)`, 'All sections did not receive deferred keyboard focus');
      const menu=await evaluate(cdp, `(()=>{${domHelpers}const menu=document.querySelector('[data-os-menu]');return {ids:[...menu.querySelectorAll('[data-os-menu-nav]')].map(e=>e.dataset.osMenuNav),labels:[...menu.querySelectorAll('[data-os-menu-nav]')].map(e=>({id:e.dataset.osMenuNav,label:e.querySelector('span')?.textContent})),focus:menu.contains(document.activeElement),rect:box(menu),visible:visible(menu)}})()`);
      check(menu.visible,`${width}: All sections visible`);
      equal(menu.ids.filter(id=>id!=='workers'),audit.nav.map(n=>n.id),`${width}: All sections matches customized sidebar ordering exactly`);
      check(menu.ids.includes('workers'),`${width}: dashboard Workforce widget remains discoverable`);
      check(menu.focus,`${width}: All sections receives keyboard focus`);
      await key('End');
      check(await evaluate(cdp, `document.querySelector('[data-os-menu]').contains(document.activeElement)`),`${width}: menu End keeps focus inside`);
      await key('Escape');
      check(await evaluate(cdp, `document.querySelector('[data-os-menu]').hidden && document.activeElement===document.querySelector('[data-os-menu-btn]')`),`${width}: All sections Escape restores trigger`);
    } else {
      check(!audit.sidebarVisible,`${width}: closed mobile sidebar is not visible`);
      check(await evaluate(cdp, `(()=>{const button=document.querySelector('.sidebar [data-nav-id]');button.focus();return document.activeElement!==button})()`),`${width}: closed mobile drawer cannot receive focus`);
      check(audit.dockVisible,`${width}: mobile dock visible`);
      equal(Math.round(audit.header.height),58,`${width}: mobile uses one compact header row`);
      check(audit.dock.height>=60&&audit.dock.height<=62,`${width}: mobile dock owns one bottom row`,audit.dock);
      check(audit.main.y+audit.main.height<=audit.dock.y+1,`${width}: mobile content does not sit under dock`,audit);
      for(const item of audit.visibleDockItems)check(item.rect.width>=40&&item.rect.height>=44,`${width}: ${item.id} dock hit target`);
      await evaluate(cdp, `document.querySelector('.enterprise-nav-toggle').focus();document.querySelector('.enterprise-nav-toggle').click()`);
      await waitFor(cdp, `document.querySelector('.sidebar').classList.contains('is-expanded')`, 'Mobile drawer did not open');
      await sleep(100);
      const drawer=await evaluate(cdp, `(()=>{const s=document.querySelector('.sidebar');return {role:s.getAttribute('role'),modal:s.getAttribute('aria-modal'),focus:s.contains(document.activeElement),inert:document.querySelector('.app-main').inert,dockInert:document.querySelector('[data-mobile-bottom-nav]').inert}})()`);
      equal(drawer,{role:'dialog',modal:'true',focus:true,inert:true,dockInert:true},`${width}: drawer is a focused modal with background inert`);
      if(width===390)await reachableUtilities('Mobile drawer');
      await evaluate(cdp, `(()=>{const s=document.querySelector('.sidebar');const list=[...s.querySelectorAll('button:not([disabled]),a[href],select')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&getComputedStyle(e).visibility==='visible'});list.at(-1)?.focus()})()`);
      await key('Tab');
      check(await evaluate(cdp, `document.querySelector('.sidebar').contains(document.activeElement)`),`${width}: mobile Tab stays in drawer`);
      await key('Escape'); await sleep(60);
      check(await evaluate(cdp, `!document.querySelector('.sidebar').classList.contains('is-expanded')&&!document.querySelector('.app-main').inert&&document.activeElement===document.querySelector('[data-mobile-more]')`),`${width}: mobile Escape closes and restores More`);
    }
    for(const id of ['settings','followup','analytics']){
      await navigate(id);
      const current=await shellAudit();
      equal(current.active,id==='followup'?'leads':id,`${width}: ${id} selects correct parent`);
      const entry=current.nav.find(n=>n.id===current.active);
      equal(entry?.current,'page',`${width}: ${id} exposes current-page state`);
      if(width>900)equal(current.heading,entry?.label,`${width}: ${id} breadcrumb agrees with registry`);
      check(current.workspace.width>100,`${width}: ${id} workspace remains rendered`);
    }
    await navigate('dashboard');
    if([1440,3840,390,320].includes(width))await capture(`after-${width}`);
    console.log(`PASS enterprise shell exercised at ${width}px`);
  }
  // Actual published configuration, loaded through the real customization API
  // client, must be reflected consistently by sidebar, breadcrumb and launcher.
  await viewport(1440); await switchBusiness('client-chicagoshots');
  const config=await evaluate(cdp, `(async()=>{const m=await ${customizationExpression};return structuredClone(m.currentCustomization())})()`);
  check(Boolean(config), 'Published customization fixture has actual configuration');
  delete config.localFallback;
  for(const item of config.modules){if(item.id==='crm'){item.label='Our relationships';item.order=0;}if(item.id==='analytics'){item.label='Team insights';item.order=1;}}
  configurations.set('client-chicagoshots',config);
  await evaluate(cdp, `(async()=>{const m=await ${customizationExpression};const c=await ${coreExpression};await m.loadOrganizationCustomization({onApplied:()=>c.store.save()});return true})()`);
  await navigate('leads');
  let custom=await shellAudit();
  equal(custom.nav.find(n=>n.id==='leads')?.label,'Our relationships','Published CRM label reaches sidebar');
  equal(custom.heading,'Our relationships','Published CRM label reaches current breadcrumb');
  check(custom.nav.findIndex(n=>n.id==='leads')<custom.nav.findIndex(n=>n.id==='analytics'),'Published ordering reaches sidebar');
  await evaluate(cdp, `document.querySelector('[data-os-menu-btn]').click()`);
  const customMenu=await evaluate(cdp, `[...document.querySelectorAll('[data-os-menu-nav]')].map(e=>({id:e.dataset.osMenuNav,label:e.querySelector('span')?.textContent}))`);
  equal(customMenu.find(n=>n.id==='leads')?.label,'Our relationships','Published CRM label reaches launcher');
  equal(customMenu.filter(n=>n.id!=='workers').map(n=>n.id),custom.nav.map(n=>n.id),'Published ordering agrees in launcher');
  await key('Escape');
  const isolated=await evaluate(cdp, `(async()=>{const c=await ${coreExpression};return c.visible(c.store.state.leads).filter(n=>n.id==='enterprise-fixture').map(n=>n.name)})()`);
  equal(isolated,['PRIVATE-ENTERPRISE-client-chicagoshots'],'Workspace switch preserves exact active-scope records');
  await capture('after-chicagoshots-customized-1440');
  // Current local customer session has one tenant and never inherits operator
  // tools; the fixture is browser-local only, not a real authentication claim.
  await evaluate(cdp, `(async()=>{const c=await ${coreExpression};c.session.set(c.databaseSessionFromLogin({authMode:'local-customer',session:{id:'local:enterprise-fixture',label:'Customer fixture',orgId:'client-chicagoshots',orgRole:'owner',memberships:[{orgId:'client-chicagoshots',orgName:'ChicagoShots',role:'owner'}]}}));return true})()`);
  await cdp.send('Page.reload',{ignoreCache:true});
  await waitFor(cdp, `(async()=>{const c=await ${coreExpression};return document.querySelector('[data-business-select]')?.value==='client-chicagoshots'&&!c.isOwnerOperator()})()`,'Customer fixture did not load');
  for(const width of [1440,390]){
    await viewport(width);const customer=await shellAudit();results.push({...customer,customer:true});
    for(const id of ['developer','adminos','runtime','audit'])check(!customer.nav.some(n=>n.id===id),`${width}: customer never gains ${id}`);
    check(customer.nav.some(n=>n.id==='phantomhunter'),`${width}: customer keeps the permitted Integrations section`);
    check(customer.nav.some(n=>n.id==='settings'),`${width}: customer retains account Settings`);
    equal(await evaluate(cdp, `[...document.querySelector('[data-business-select]').options].filter(o=>!o.value.startsWith('__')).map(o=>o.value)`),['client-chicagoshots'],`${width}: customer sees only their organization`);
    await capture(`customer-${width}`);
  }
  equal(cdp.errors,[],'No uncaught browser exceptions');
} catch(error) {
  failures.push({label:'Fixture execution',error:error.stack});
  try {writeFileSync(path.join(runDir,'failure-dom.txt'),await evaluate(cdp,`document.body.innerText`));await capture('failure');}catch{}
} finally {
  cdp?.close();await stop(chrome);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
const report={ok:failures.length===0,checks,api:'loopback synthetic/unavailable only; no real service',apiRequests,baselineCommit,results,failures,screenshots};
writeFileSync(path.join(runDir,'report.json'),JSON.stringify(report,null,2));
for(const failure of failures)console.error('FAIL '+failure.label+' '+JSON.stringify(failure.detail||failure.error||''));
console.log(JSON.stringify({ok:report.ok,checks,failures:failures.length,report:path.join(runDir,'report.json')}));
if(failures.length)process.exitCode=1;
