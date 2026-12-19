// Real project campaign component with synthetic loopback-only business and Metricool responses.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = path.join(repo, "tmp/chicagoshots-project-campaign", new Date().toISOString().replace(/[:.]/gu, "-"));
mkdirSync(artifacts, { recursive: true });
const chrome = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "/usr/bin/chromium"]
  .filter(Boolean).find(existsSync);
assert.ok(chrome, "Chrome is required for the isolated project campaign browser check.");

const tenant = "client-chicagoshots", projectId = "00000000-0000-4000-8000-000000000001", at = new Date().toISOString();
const brand = { id: "brand-chicagoshots", name: "ChicagoShots" };
const day = value => new Date(value).toISOString().slice(0, 10);
const now = Date.now();
const calendarReport = { network: "instagram", from: day(now - 14 * 86400000), to: day(now - 86400000), observedAt: at,
  columns: [{ id: "views", label: "Views" }], rows: [[0]], partial: true };
const status = { ok: true, tenant_id: tenant, canManage: true,
  connection: { state: "ready", version: 7, brands: [brand], selectedBrand: brand, lastRefreshedAt: at, pending: false, networks: ["instagram"] },
  report: calendarReport, reports: [calendarReport] };
const reportTo = day(now), reportFrom = day(now - 364 * 86400000);
const videoReport = { ok: true, tenant_id: tenant, canManage: true, connection: { version: 8 },
  videoReport: { brandId: brand.id, network: "instagram", from: reportFrom, to: reportTo, days: 365, observedAt: at, truncated: false,
    rows: [
      { id: "row-1", network: "instagram", contentId: "post-123", publishedAt: at, publishedDate: day(now),
        title: "Verified project post", caption: "Synthetic fixture", thumbnailUrl: null,
        url: "https://www.instagram.com/reel/post-123/", metrics: [
          { id: "views", label: "Views", name: "Views", aggregation: "SUM", unit: "count", value: 513 },
          { id: "likes", label: "Likes", name: "Likes", aggregation: "SUM", unit: "count", value: 42 },
        ] },
      { id: "row-other", network: "instagram", contentId: "other-project-post", publishedAt: at, publishedDate: day(now),
        title: "Other project", caption: null, thumbnailUrl: null, url: "https://www.instagram.com/p/other-project-post/",
        metrics: [{ id: "views", label: "Views", name: "Views", aggregation: "SUM", unit: "count", value: 9999 }] },
    ],
    coverage: { connector: "Published posts", requestedDays: 365, returnedRows: 2, retainedRows: 2,
      completeness: "bounded_provider_response", missingValues: "unavailable_not_zero", detail: "Bounded synthetic report." },
  } };
const campaigns = { ok: true, tenant_id: tenant, project_id: projectId,
  client_contact_id: "00000000-0000-4000-8000-000000000003",
  inquiryEvidence: { scanned: 1, limit: 200, mayBePartial: false },
  linkConflicts: [{ id: "ambiguous-campaign", name: "Shared media campaign", candidateProjectCount: 2 }],
  campaigns: [{ id: "camp-1", projectId, name: "Round Lake football media", dateLabel: "Dec 2026", channels: ["instagram"],
    deliverables: { total: 2, inProgress: 0, readyForReview: 0, finished: 2 },
    evidence: { mediaAssets: 2, recentAttributedInquiries: 1, publicationRecords: 2, verifiedPublications: 2,
      scheduledPublications: 0, attentionPublications: 0, inProgressPublications: 0 }, updatedAt: at }],
};
const publisher = { ok: true, tenant_id: tenant, connection: { state: "ready" }, submissions: [
  { campaignId: "camp-1", projectId, clientContactId: "00000000-0000-4000-8000-000000000004", targets: [
    { network: "instagram", state: "claimed", publication: { status: "PUBLISHED", observedAt: at, publicUrl: "https://instagram.com/p/post-123/" } },
    { network: "instagram", state: "claimed", publication: { status: "PUBLISHED", observedAt: at, publicUrl: "https://instagram.com/p/not-measured/" } },
  ] },
  { campaignId: "other-campaign", projectId: "00000000-0000-4000-8000-000000000009", clientContactId: null, targets: [
    { network: "instagram", state: "claimed", publication: { status: "PUBLISHED", observedAt: at, publicUrl: "https://instagram.com/p/other-project-post/" } },
  ] },
] };

let origin, browser, cdp;
const requests = [], external = [], errors = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const json = (res, code, value) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(value)); };
const server = createServer((req, res) => { void (async () => {
  const url = new URL(req.url, origin);
  if (url.pathname === "/qa") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#080b10;color:#f5f5f5;font:16px sans-serif}main{max-width:1100px;margin:auto;padding:18px}.project-campaign-social-links{display:grid;gap:8px}.project-campaign-social-links small{display:block}</style></head><body><main><section id="mount"></section></main><script type="module">import{renderProjectCampaigns}from'/app/js/project-campaigns.js';window.qa={tenant:${JSON.stringify(tenant)},projectId:${JSON.stringify(projectId)},session:'synthetic-session',token:'synthetic-token',mount(){qa.controller=renderProjectCampaigns(document.querySelector('#mount'),{tenant:qa.tenant,projectId:qa.projectId,headers:()=>({'x-phantomforce-business':qa.tenant,'x-phantomforce-session':qa.session}),getTenant:()=>qa.tenant,getToken:()=>qa.token,getSessionId:()=>qa.session,getIdentity:()=>JSON.stringify([qa.tenant,qa.session]),isActive:()=>true,onOpenStudio:()=>{}})}};qa.mount();</script></body></html>`);
    return;
  }
  if (url.pathname.startsWith("/app/")) {
    const file = path.resolve(repo, "." + decodeURIComponent(url.pathname));
    if (!file.startsWith(path.resolve(repo, "app") + path.sep)) return json(res, 403, {});
    try { const bytes = readFileSync(file); res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/css" }); res.end(bytes); }
    catch { json(res, 404, {}); }
    return;
  }
  if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  const body = req.method === "POST" ? JSON.parse(await new Promise(resolve => { let raw = ""; req.on("data", chunk => raw += chunk); req.on("end", () => resolve(raw)); })) : null;
  const request = { path: url.pathname, method: req.method, body, tenant: req.headers["x-phantomforce-business"], session: req.headers["x-phantomforce-session"] };
  requests.push(request); res.on("finish", () => { request.status = res.statusCode; });
  if (req.headers["x-phantomforce-business"] !== tenant || req.headers["x-phantomforce-session"] !== "synthetic-session") return json(res, 403, { ok: false });
  if (url.pathname === `/api/business-workspaces/chicagoshots/projects/${projectId}/campaigns`) return json(res, 200, campaigns);
  if (url.pathname === "/api/business-workspaces/metricool-publisher") return json(res, 200, publisher);
  if (url.pathname === "/api/business-workspaces/metricool" && req.method === "GET") return json(res, 200, status);
  if (url.pathname === "/api/business-workspaces/metricool/videos" && req.method === "POST") return json(res, 200, videoReport);
  json(res, 404, { ok: false });
})(); });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
origin = `http://127.0.0.1:${server.address().port}`;
function connect(url) {
  const socket = new WebSocket(url), calls = new Map(), pending = new Set(); let seq = 0;
  const opened = new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
  async function send(method, params = {}) { await opened; return new Promise((resolve, reject) => {
    const id = ++seq, timer = setTimeout(() => reject(new Error("Browser command timed out")), 20000);
    calls.set(id, { resolve, reject, timer, method }); socket.send(JSON.stringify({ id, method, params }));
  }); }
  socket.addEventListener("message", event => { const msg = JSON.parse(String(event.data));
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === "Fetch.requestPaused") {
      const item = msg.params, allowed = item.request.url.startsWith(origin + "/") || item.request.url === "about:blank" || item.request.url.startsWith("data:");
      if (!allowed) external.push(item.request.url);
      const method = allowed ? "Fetch.continueRequest" : "Fetch.failRequest";
      const task = send(method, allowed ? { requestId: item.requestId } : { requestId: item.requestId, errorReason: "BlockedByClient" })
        .catch(error => { if (!error.message.includes("Invalid InterceptionId")) errors.push(error.message); })
        .finally(() => pending.delete(task));
      pending.add(task);
    }
    const call = calls.get(msg.id); if (call) { calls.delete(msg.id); clearTimeout(call.timer); msg.error ? call.reject(new Error(msg.error.message)) : call.resolve(msg.result); }
  });
  return { send, settle: async () => { while (pending.size) await Promise.all([...pending]); }, close: () => socket.close() };
}
async function evaluate(expression) {
  const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function until(expression) { for (let i = 0; i < 150; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(40); } throw new Error("Browser fixture did not settle: " + expression); }

try {
  const profile = path.join(artifacts, "owned-profile"); mkdirSync(profile);
  browser = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", "--remote-allow-origins=*", `--user-data-dir=${profile}`,
    "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--no-first-run", "about:blank"], { windowsHide: true, stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(60);
  check(existsSync(portFile), "Fresh hidden browser profile starts.");
  const debug = `http://127.0.0.1:${readFileSync(portFile, "utf8").split("\n")[0]}`;
  const target = await fetch(debug + "/json/new?about:blank", { method: "PUT" }).then(response => response.json());
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  for (const width of [320, 390, 1440]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 700 });
    await cdp.send("Page.navigate", { url: origin + "/qa" });
    await until('document.querySelector("[data-project-campaigns-status]")?.textContent.includes("saved campaign") && document.querySelector("[data-project-campaigns-status]")?.getAttribute("role")==="status" && document.querySelector("[aria-busy]")?.getAttribute("aria-busy")==="false"');
    await cdp.settle();
    check(await evaluate('document.querySelector("[data-project-campaigns]").textContent.includes("fresh post metrics 1/2")'), "Project record shows the count of fresh, exact post measurements at " + width + " px.");
    check(await evaluate('document.querySelectorAll(".project-campaign-social-links a").length===2'), "Both verified published post links remain attached at " + width + " px.");
    check(await evaluate('document.querySelector(".project-campaign-link-warning")?.textContent.includes("spans multiple projects")&&document.querySelector(".project-campaign-link-warning")?.textContent.includes("Shared media campaign")'), "Ambiguous campaign attribution is explained for review at " + width + " px.");
    check(await evaluate('document.querySelector("[data-project-campaign-client-link-conflict]")?.textContent.includes("different or missing CRM client link")'), "Social history with a changed client link is flagged at " + width + " px.");
    check(await evaluate('document.querySelector(".project-campaign-social-links").textContent.includes("Metricool Views: 513")&&document.querySelector(".project-campaign-social-links").textContent.includes("Metricool Likes: 42")'), "Exact permalink views and likes appear beside the correct project post at " + width + " px.");
    check(await evaluate('document.querySelectorAll(".project-campaign-social-links small").length===1'), "The different permalink receives no borrowed metrics at " + width + " px.");
    check(await evaluate('!document.body.textContent.includes("9999")&&!document.body.textContent.includes("other-project-post")'), "A separate project post does not leak into this project record at " + width + " px.");
    check(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"), "The project evidence fits at " + width + " px.");
    if (width === 390) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(path.join(artifacts, "project-campaign.png"), Buffer.from(shot.data, "base64"));
    }
  }
  check(requests.every(row => row.tenant === tenant && row.session === "synthetic-session"), "Every business and Metricool read carries the active ChicagoShots owner scope.");
  check(requests.some(row => row.path.endsWith("/videos") && row.method === "POST" && row.body.days === 365), "Only the bounded read-only Metricool video report endpoint supplies post measurements.");
  check(!external.length && !errors.length, "The fixture made no external requests and raised no browser errors.");
  const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(path.join(artifacts, "project-campaign.png"), Buffer.from(shot.data, "base64"));
  console.log(JSON.stringify({ ok: true, suite: "chicagoshots-project-campaign-browser", checks, widths: [320, 390, 1440],
    exactPostMetrics: true, unrelatedProjectExcluded: true, loopbackOnly: true, artifacts }));
} catch (error) {
  if (cdp) try { writeFileSync(path.join(artifacts, "failure.json"), JSON.stringify({ text: await evaluate("document.body.textContent"), requests, errors }, null, 2)); } catch {}
  throw error;
} finally {
  cdp?.close(); browser?.kill(); await new Promise(resolve => server.close(resolve));
}
