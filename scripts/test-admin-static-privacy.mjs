import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";

const source = await readFile("ops/admin-live/admin-static-server.mjs", "utf8");
const policy = source.match(/function safePath\(urlPath\) \{[\s\S]*?\n\}/u)?.[0];
assert.ok(policy, "The actual server's static path policy is available for independent path fixtures.");
const blocked = ["/server/.env", "/SERVER/.local/chicagoshots-feedback/feedback.json", "/.git/config", "/node_modules/example/package.json", "/docs/internal.md",
  "/ops/admin-live/admin-static-server.mjs", "/scripts/private.mjs", "/package.json", "/package-lock.json", "/AGENTS.md", "/app/private/data.json",
  "/app/runtime/data.json", "/app/config/data.json", "/app/.local/data.json", "/app/node_modules/example/index.js", "/app/js/../index.html", "/app/./index.html",
  "/app/%2e%2e/server/.env", "/app/%252e%252e/server/.env", "/app%2fserver/.env", "/app%5cserver%5c.env", "/app\\server\\credentials.json",
  "/app/index.html:secret", "/app/index.html%3asecret", "/app/CON", "/app/NUL.txt", "/app/index.html.", "/app/js%20/main.js", "/app/%00file.json",
  "/app/%", "/app/%ZZ", "//server/share", "/app//index.html", "/app/.phantomforce-sync.json.bak", "/app/%2ephantomforce-sync.json",
  "/app/games/shared/mods/phantom-strike/.private.json", "/app/games/shared/mods/phantom.strike/.enabled.json", "/app/games/elsewhere/.enabled.json"];
const allowed = ["/", "/app", "/app/", "/app/index.html", "/app/js/main.js?v=fixture", "/app/assets/logo.svg", "/app/vendor/three.js",
  "/app/downloads/PhantomForce.bin", "/downloads/phantomforce-demo.zip", "/downloads/phantomforce-demo/README.txt", "/downloads/PhantomForce%20Setup.exe",
  "/support/", "/phantomstore/termina/index.html", "/assets/logo.svg", "/index.html", "/void.js", "/void.css", "/favicon.svg", "/robots.txt", "/sitemap.xml",
  "/app/.phantomforce-sync.json", "/app/games/shared/mods/phantom-strike/.enabled.json"];
for (const [implementation, repoRoot] of [[path.posix, "/fixture/site"], [path.win32, "C:\\fixture\\site"]]) {
  const context = { path: implementation, repoRoot }; vm.createContext(context); vm.runInContext(policy, context);
  for (const route of blocked) assert.equal(context.safePath(route), null, `Private or ambiguous path denied: ${route}`);
  for (const route of allowed) assert.equal(typeof context.safePath(route), "string", `Public route remains available: ${route}`);
}

// Run the actual server against disposable synthetic files only. No real private
// file or production endpoint is requested by these HTTP fixtures.
const fixture = await mkdtemp(path.join(tmpdir(), "pf-static-privacy-")), outside = await mkdtemp(path.join(tmpdir(), "pf-static-outside-"));
async function put(relative, text) { const file = path.join(fixture, relative); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); }
for (const [file, text] of [["app/index.html", "PUBLIC_APP"], ["app/js/main.js", "PUBLIC_SCRIPT"], ["index.html", "PUBLIC_WEBSITE"], ["void.js", "PUBLIC_VOID"],
  ["void.css", "PUBLIC_STYLE"], ["favicon.svg", "PUBLIC_ICON"], ["robots.txt", "PUBLIC_ROBOTS"], ["sitemap.xml", "PUBLIC_SITEMAP"], ["assets/logo.svg", "PUBLIC_ASSET"],
  ["support/index.html", "PUBLIC_SUPPORT"], ["phantomstore/termina/index.html", "PUBLIC_STORE"], ["downloads/phantomforce-demo.zip", "PUBLIC_ZIP"],
  ["downloads/phantomforce-demo/README.txt", "PUBLIC_DOWNLOAD_README"], ["app/downloads/PhantomForce.bin", "PUBLIC_BIN"], ["app/.phantomforce-sync.json", '{"fixture":true}'],
  ["app/games/shared/mods/phantom-strike/.enabled.json", '{"fixture":true}'], ["server/.local/chicagoshots-feedback/feedback.json", "PRIVATE_FIXTURE"],
  ["server/private-data.txt", "PRIVATE_FIXTURE"], ["server/index.html", "PRIVATE_FIXTURE"], [".git/config", "PRIVATE_FIXTURE"], ["docs/internal.md", "PRIVATE_FIXTURE"],
  ["app/games/shared/mods/phantom-strike/.private.json", "PRIVATE_FIXTURE"]]) await put(file, text);
await writeFile(path.join(outside, "visible.txt"), "OUTSIDE_PRIVATE_FIXTURE");
await symlink(path.join(fixture, "server"), path.join(fixture, "app", "public-looking-link"), process.platform === "win32" ? "junction" : "dir");
await symlink(outside, path.join(fixture, "app", "outside-link"), process.platform === "win32" ? "junction" : "dir");
const reserve = createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening"); const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const genericRelayHtml = await readFile("app/social-callback.html", "utf8"), callbackCsp = "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
let genericCallbackMode = "relay", websiteMode = 404, publisherMode = 404, healthProbes = 0; const genericProxyPaths = [], websiteProxyRequests = [], publisherProxyRequests = [];
const websiteBase = "/api/public/workspace-websites/Fixture_brand-1/" + "W".repeat(43);
const invoiceOriginalPath = "/api/invoices/771538d4-5df2-4f48-bd5f-bc6ec71ea356/original";
const invoiceImportPath = "/api/invoices/import";
const invoiceOriginalRequests = [];
const originalInvoiceFixture = "%PDF-1.7\n%%EOF\n";
const publisherApiBase = "/api/business-workspaces/metricool-publisher", publisherCap = "C".repeat(43), publisherToken = "T".repeat(43);
const publisherMediaTail = "/" + publisherCap + "/" + publisherToken + "/original.mp4";
const publisherApiPaths = [publisherApiBase + "/media" + publisherMediaTail,
  publisherApiBase + "/%6dedia" + publisherMediaTail, publisherApiBase + "/%256dedia" + publisherMediaTail, publisherApiBase + "/%25256dedia" + publisherMediaTail,
  publisherApiBase.replace("metricool", "%6detricool") + "/media" + publisherMediaTail,
  publisherApiBase.replace("metricool", "%256detricool") + "/media" + publisherMediaTail,
  publisherApiBase.replace("metricool", "%25256detricool") + "/media" + publisherMediaTail,
  publisherApiBase.replace("metricool-publisher", "METRICOOL-PUBLISHER") + "/MEDIA" + publisherMediaTail,
  publisherApiBase + "/media" + publisherMediaTail + "/extra"];
const publisherUpstreamPaths = new Set([...publisherApiPaths, publisherApiBase, publisherApiBase + "/schedule"]);
const api = createServer((req, response) => {
  if (req.url === "/health") { healthProbes++; response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify({ ok: true, syntheticHealthOnly: true })); return; }
  if ([invoiceOriginalPath, invoiceImportPath].includes(req.url.split("?")[0])) {
    let bytes = 0;
    req.on("data", chunk => { bytes += chunk.length; });
    req.on("end", () => {
      invoiceOriginalRequests.push({ method: req.method, path: req.url, bytes });
      if (req.headers.authorization !== "Bearer invoice-fixture") {
        response.writeHead(401, { "content-type": "application/json" }); response.end("{}"); return;
      }
      const download = req.method === "GET";
      response.writeHead(200, download ? { "content-type": "application/pdf", "content-disposition": 'attachment; filename="invoice.pdf"' }
        : { "content-type": "application/json" });
      response.end(download ? originalInvoiceFixture : "{}");
    });
    return;
  }
  if (publisherUpstreamPaths.has(req.url.split("?")[0])) {
    publisherProxyRequests.push({ method: req.method, path: req.url, authorization: req.headers.authorization });
    // The owned API health above stays healthy even for transport-error cases;
    // recoverAdminApi must therefore never launch a real native API.
    if (publisherMode === "transport-error") { req.socket.destroy(); return; }
    response.writeHead(publisherMode, { "content-type": "application/json", "cache-control": "private, no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
    response.end(JSON.stringify({ ok: publisherMode === 200, syntheticPublisherFixture: true, ...(publisherMode === 200 ? {} : { error: "Publisher fixture unavailable." }) })); return;
  }
  if (req.url.split("?")[0] === "/phantom-ai/ops/social-oauth/callback") {
    genericProxyPaths.push(req.url);
    // Health remains available so the fixture cannot trigger a real launcher.
    if (genericCallbackMode === "transport-error") { req.socket.destroy(); return; }
    response.writeHead(genericCallbackMode === "missing" ? 503 : 200, { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "content-security-policy": callbackCsp });
    response.end(genericCallbackMode === "missing" ? "Secure sign-in relay is temporarily unavailable." : genericRelayHtml); return;
  }
  if ([websiteBase + "/install.js", websiteBase + "/events"].includes(req.url)) {
    websiteProxyRequests.push({ method: req.method, path: req.url });
    // Only these synthetic endpoints fail. Health stays 200, so transport-error
    // coverage cannot invoke an actual service launcher or production API.
    if (websiteMode === "transport-error") { req.socket.destroy(); return; }
    response.writeHead(websiteMode, { "content-type": "application/json", "cache-control": "public, max-age=3600", "referrer-policy": "no-referrer" });
    response.end(JSON.stringify({ ok: false, code: "WEBSITE_FIXTURE_UNAVAILABLE" })); return;
  }
  response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ok: true, fixtureProxyPath: req.url }));
});
api.listen(0, "127.0.0.1"); await once(api, "listening");
const child = spawn(process.execPath, ["ops/admin-live/admin-static-server.mjs", "--root", fixture, "--host", "127.0.0.1", "--port", String(port), "--api", `http://127.0.0.1:${api.address().port}`],
  { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(child, "exit"); let output = "";
const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Synthetic static server did not start: " + output)), 10000);
  child.once("error", error => { clearTimeout(timer); reject(error); });
  child.stdout.on("data", chunk => { output += String(chunk); if (output.includes("phantomforce-admin-static serving")) { clearTimeout(timer); resolve(); } });
  child.stderr.on("data", chunk => { output += String(chunk); });
});
function get(route, { method = "GET", headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: route, method, headers }, response => {
      const chunks = []; response.on("data", chunk => chunks.push(chunk)); response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.setTimeout(3000, () => req.destroy(new Error("Fixture request timed out"))); req.on("error", reject); req.end(body);
  });
}
try {
  await ready;
  // A missing OAuth relay must never fall back into the authenticated app with
  // a code in its URL; an installed relay carries strict privacy headers.
  assert.equal((await get("/app/google-mailbox-callback.html?code=fixture-code&state=fixture-state")).status, 404);
  await put("app/google-mailbox-callback.html", "PUBLIC_OAUTH_RELAY");
  const relay = await get("/app/google-mailbox-callback.html?code=fixture-code&state=fixture-state");
  assert.equal(relay.status, 200); assert.equal(relay.headers["referrer-policy"], "no-referrer"); assert.equal(relay.headers["cache-control"], "private, no-store");
  assert.equal(relay.headers["x-frame-options"], "DENY"); assert.ok(relay.headers["content-security-policy"].includes("default-src 'none'"));
  const publisherCode = "publisher-private-fixture-code", publisherState = "P".repeat(43), publisherPath = "/app/metricool-publisher-callback.html?code=" + publisherCode + "&state=" + publisherState;
  const publisherMissing = await get(publisherPath);
  assert.equal(publisherMissing.status, 404, "Missing publisher relay cannot boot the authenticated SPA.");
  const publisherHtml = await readFile("app/metricool-publisher-callback.html", "utf8");
  await put("app/metricool-publisher-callback.html", publisherHtml);
  const publisherRelay = await get(publisherPath);
  assert.equal(publisherRelay.status, 200); assert.equal(publisherRelay.body, publisherHtml);
  for (const response of [publisherMissing, publisherRelay]) {
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(response.headers["pragma"], "no-cache");
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.equal(response.headers["x-frame-options"], "DENY");
    assert.equal(response.headers["cross-origin-opener-policy"], "unsafe-none", "Publisher popup retains its opener.");
    for (const directive of ["default-src 'none'", "script-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"])
      assert.ok(response.headers["content-security-policy"]?.split(";").map(value => value.trim()).includes(directive));
    assert.ok(!response.body.includes(publisherCode) && !response.body.includes(publisherState));
    assert.ok(!response.body.includes("PUBLIC_APP"));
  }
  let publisherPrivacyCases = 0;
  function publisherApiPrivacy(response, label, method = "GET") {
    assert.ok(response.headers["cache-control"]?.split(",").map(value => value.trim()).includes("no-store"), label + " remains uncacheable");
    assert.equal(response.headers["referrer-policy"], "no-referrer", label + " does not weaken the native media policy at the gateway");
    assert.equal(response.headers["x-content-type-options"], "nosniff", label + " retains nosniff");
    assert.equal(response.headers["x-frame-options"], "DENY", label + " remains frame-denied");
    assert.ok(response.headers["content-security-policy"]?.includes("default-src 'none'"), label + " receives the private API CSP");
    assert.equal(response.headers["access-control-allow-origin"], undefined, label + " does not invent cross-origin approval");
    assert.equal(response.headers["access-control-allow-credentials"], undefined, label + " does not grant browser credentials");
    for (const secret of [publisherCap, publisherToken]) assert.ok(!response.body.includes(secret), label + " does not reflect bearer credentials");
    assert.ok(!response.body.includes("PUBLIC_APP"), label + " never falls back to the app shell");
    if (method === "HEAD") assert.equal(response.body, "", label + " retains HEAD semantics");
    publisherPrivacyCases++;
  }
  for (const mode of [200, 401, 404, 503, "transport-error"]) {
    publisherMode = mode;
    for (const route of publisherApiPaths) for (const method of ["GET", "HEAD"]) {
      const response = await get(route, { method }), label = `Publisher ${method} ${mode}`;
      assert.equal(response.status, mode === "transport-error" ? 502 : mode, label + " preserves upstream/transport status");
      publisherApiPrivacy(response, label, method);
      assert.deepEqual(publisherProxyRequests.at(-1), { method, path: route, authorization: undefined }, label + " forwards only the original admitted path and never adds authorization");
    }
  }
  for (const mode of [200, 401, 404, 503, "transport-error"]) {
    publisherMode = mode;
    for (const method of ["GET", "HEAD"]) {
      const response = await get(publisherApiBase, { method });
      assert.equal(response.status, mode === "transport-error" ? 502 : mode, "Publisher status does not bypass the actual API result");
      publisherApiPrivacy(response, `Publisher status ${method} ${mode}`, method);
    }
  }
  const beforeOversized = publisherProxyRequests.length;
  const oversized = await get(publisherApiBase + "/schedule", { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.alloc(6_000_001, 32) });
  assert.equal(oversized.status, 413); publisherApiPrivacy(oversized, "Publisher body-limit413", "POST");
  assert.equal(publisherProxyRequests.length, beforeOversized, "Rejected oversized publishing bodies do not reach the API");
  const invoiceDownload = invoiceOriginalPath + "?tenant_id=client-chicagoshots";
  const invoiceHeaders = { authorization: "Bearer invoice-fixture" };
  const originalSignedOut = await get(invoiceDownload);
  assert.equal(originalSignedOut.status, 401);
  assert.equal(originalSignedOut.headers["cache-control"], "private, no-store");
  const originalDownloaded = await get(invoiceDownload, { headers: invoiceHeaders });
  assert.equal(originalDownloaded.status, 200);
  assert.equal(originalDownloaded.body, originalInvoiceFixture);
  assert.equal(originalDownloaded.headers["content-type"], "application/pdf");
  assert.equal(originalDownloaded.headers["content-disposition"], 'attachment; filename="invoice.pdf"');
  assert.equal(originalDownloaded.headers["cache-control"], "private, no-store");
  assert.equal(originalDownloaded.headers["x-content-type-options"], "nosniff");
  const fiveMib = JSON.stringify({ attachment: { content_base64: Buffer.alloc(5 * 1024 * 1024).toString("base64") } });
  const fullOriginal = await get(invoiceOriginalPath, { method: "PUT", headers: { ...invoiceHeaders, "content-type": "application/json" }, body: fiveMib });
  assert.equal(fullOriginal.status, 200, "The gateway accepts the existing 5 MiB Accounting file limit plus base64 overhead.");
  assert.deepEqual(invoiceOriginalRequests.at(-1), { method: "PUT", path: invoiceOriginalPath, bytes: Buffer.byteLength(fiveMib) });
  const originalBeforeLimit = invoiceOriginalRequests.length;
  const tooLargeOriginal = await get(invoiceOriginalPath, { method: "PUT", headers: { ...invoiceHeaders, "content-type": "application/json" }, body: Buffer.alloc(7 * 1024 * 1024 + 1, 32) });
  assert.equal(tooLargeOriginal.status, 413);
  assert.equal(tooLargeOriginal.headers["cache-control"], "private, no-store");
  assert.equal(invoiceOriginalRequests.length, originalBeforeLimit, "A rejected original does not reach the upstream.");

  const largeImport = JSON.stringify({
    tenant_id: "client-chicagoshots", idempotencyKey: "fixture-import-request",
    invoice: { clientName: "Fixture client", issueDate: "2026-12-08", dueDate: "2026-12-22" },
    originalAttachment: { file_name: "fixture-original.pdf", media_type: "application/pdf",
      content_base64: Buffer.alloc(5 * 1024 * 1024).toString("base64") },
  });
  const acceptedImport = await get(invoiceImportPath, { method: "POST",
    headers: { ...invoiceHeaders, "content-type": "application/json" }, body: largeImport });
  assert.equal(acceptedImport.status, 200, "A native invoice import uses the complete Accounting upload budget.");
  assert.equal(acceptedImport.headers["cache-control"], "private, no-store");
  assert.equal(acceptedImport.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(invoiceOriginalRequests.at(-1), { method: "POST", path: invoiceImportPath, bytes: Buffer.byteLength(largeImport) });
  const deniedImport = await get(invoiceImportPath, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(deniedImport.status, 401);
  assert.equal(deniedImport.headers["cache-control"], "private, no-store");
  const beforeImportLimit = invoiceOriginalRequests.length;
  const rejectedImport = await get(invoiceImportPath, { method: "POST",
    headers: { ...invoiceHeaders, "content-type": "application/json" }, body: Buffer.alloc(7 * 1024 * 1024 + 1, 32) });
  assert.equal(rejectedImport.status, 413);
  assert.equal(rejectedImport.headers["cache-control"], "private, no-store");
  assert.equal(invoiceOriginalRequests.length, beforeImportLimit, "An oversized import does not reach the API.");

  const unrelated = "/api/business-workspaces/metricool-publisher-other";
  const ordinary = await get(unrelated);
  assert.equal(ordinary.status, 200); assert.equal(JSON.parse(ordinary.body).fixtureProxyPath, unrelated);
  assert.equal(ordinary.headers["referrer-policy"], "strict-origin-when-cross-origin", "Neighboring business routes retain the existing gateway default");
  assert.ok(healthProbes > 0, "Transport-error recovery checked only the owned healthy synthetic API");
  const gatewayHealth = JSON.parse((await get("/health")).body);
  assert.equal(gatewayHealth.api_recovery_last_result, "never", "The HTTP fixture never started a native API recovery launcher");
  for (const secret of [publisherCap, publisherToken]) assert.ok(!output.includes(secret), "Gateway stdout/stderr does not leak media bearer paths");
  assert.ok(publisherHtml.includes('js/metricool-publisher-callback.js'), "Publisher callback runs its same-origin external script under the HTTP CSP.");
  for (const secret of [publisherCode, publisherState]) assert.ok(!output.includes(secret), "Actual gateway does not log publisher callback material.");
  assert.ok(!output.includes("fixture-code")); assert.ok(!output.includes("fixture-state"));
  assert.equal((await get("/app/meta-callback.html?code=meta-fixture-code&state=meta-fixture-state")).status, 404);
  await put("app/meta-callback.html", "PUBLIC_META_OAUTH_RELAY");
  const metaRelay = await get("/app/meta-callback.html?code=meta-fixture-code&state=meta-fixture-state");
  assert.equal(metaRelay.status, 200); assert.equal(metaRelay.body, "PUBLIC_META_OAUTH_RELAY");
  assert.equal(metaRelay.headers["referrer-policy"], "no-referrer"); assert.equal(metaRelay.headers["cache-control"], "private, no-store");
  assert.equal(metaRelay.headers["x-frame-options"], "DENY"); assert.ok(metaRelay.headers["content-security-policy"].includes("frame-ancestors 'none'"));
  assert.ok(!output.includes("meta-fixture-code")); assert.ok(!output.includes("meta-fixture-state"));
  const instagramCode = "instagram-fixture-code-DO-NOT-LOG", instagramState = "I".repeat(43), instagramDetail = "PRIVATE_INSTAGRAM_CALLBACK_DETAIL",
    instagramPath = "/app/instagram-callback.html?code=" + instagramCode + "&state=" + instagramState + "&error_description=" + instagramDetail;
  const instagramMissing = await get(instagramPath);
  assert.equal(instagramMissing.status, 404, "A missing Instagram relay cannot boot the authenticated SPA with an authorization code in its URL.");
  assert.ok(!instagramMissing.body.includes("PUBLIC_APP") && !instagramMissing.body.includes(instagramCode), "Missing relay response neither falls back nor reflects the code.");
  const instagramHtml = await readFile("app/instagram-callback.html", "utf8");
  await put("app/instagram-callback.html", instagramHtml);
  const instagramRelay = await get(instagramPath);
  assert.equal(instagramRelay.status, 200); assert.equal(instagramRelay.body, instagramHtml, "Actual Instagram relay is served rather than an app fallback.");
  assert.equal(instagramRelay.headers["cache-control"], "private, no-store");
  for (const response of [instagramMissing, instagramRelay]) {
    assert.ok(response.headers["cache-control"].split(",").map(value => value.trim()).includes("no-store"), "Instagram callbacks remain uncacheable even when missing.");
    assert.equal(response.headers["referrer-policy"], "no-referrer"); assert.equal(response.headers["x-frame-options"], "DENY");
    for (const directive of ["default-src 'none'", "script-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"])
      assert.ok(response.headers["content-security-policy"].split(";").map(value => value.trim()).includes(directive), "Instagram callback CSP preserves " + directive);
    assert.ok(!response.body.includes(instagramCode) && !response.body.includes(instagramState) && !response.body.includes(instagramDetail), "Callback query secrets never enter the HTTP response body.");
  }
  const socialCode = "social-fixture-code-DO-NOT-LOG", socialState = "S".repeat(43), socialDetail = "PRIVATE_SOCIAL_CALLBACK_DETAIL",
    socialQuery = "?code=" + socialCode + "&state=" + socialState + "&error_description=" + socialDetail,
    socialAlias = "/phantom-ai/ops/social-oauth/callback" + socialQuery;
  function socialPrivacy(response, label) {
    assert.ok(response.headers["cache-control"].split(",").map(value => value.trim()).includes("no-store"), label + " is never cacheable");
    assert.equal(response.headers["referrer-policy"], "no-referrer", label + " cannot leak the callback URL as a referrer");
    assert.equal(response.headers["x-frame-options"], "DENY", label + " cannot be embedded");
    for (const directive of ["default-src 'none'", "script-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"])
      assert.ok(response.headers["content-security-policy"]?.split(";").map(value => value.trim()).includes(directive), label + " retains " + directive);
    for (const secret of [socialCode, socialState, socialDetail]) assert.ok(!response.body.includes(secret), label + " never reflects code/state/provider details");
    assert.ok(!response.body.includes("PUBLIC_APP"), label + " never falls back into the authenticated SPA");
  }
  const socialMissing = await get("/app/social-callback.html" + socialQuery); assert.equal(socialMissing.status, 404); socialPrivacy(socialMissing, "Missing generic relay");
  await put("app/social-callback.html", genericRelayHtml);
  const socialRelay = await get("/app/social-callback.html" + socialQuery); assert.equal(socialRelay.status, 200); assert.equal(socialRelay.body, genericRelayHtml); socialPrivacy(socialRelay, "Actual generic relay");
  const socialProxy = await get(socialAlias); assert.equal(socialProxy.status, 200); assert.equal(socialProxy.body, genericRelayHtml); socialPrivacy(socialProxy, "Canonical API callback proxy");
  assert.equal(genericProxyPaths.at(-1), socialAlias, "The registered callback's exact query reaches only its API relay, not an SPA rewrite");
  genericCallbackMode = "missing"; const proxyMissing = await get(socialAlias); assert.equal(proxyMissing.status, 503); socialPrivacy(proxyMissing, "API relay unavailable");
  genericCallbackMode = "transport-error"; const proxyUnavailable = await get(socialAlias); assert.equal(proxyUnavailable.status, 502); socialPrivacy(proxyUnavailable, "API callback transport error"); genericCallbackMode = "relay";
  for (const secret of [socialCode, socialState, socialDetail]) assert.ok(!output.includes(secret), "Actual gateway stdout/stderr never logs generic callback query material");
  assert.equal((await get("/app/intake.html?workspace=fixture&form=" + "F".repeat(43))).status, 404, "Missing public intake cannot boot the authenticated SPA.");
  await put("app/intake.html", "PUBLIC_INTAKE");
  const intake = await get("/app/intake.html?workspace=fixture&form=" + "F".repeat(43));
  assert.equal(intake.status, 200); assert.equal(intake.body, "PUBLIC_INTAKE"); assert.equal(intake.headers["referrer-policy"], "no-referrer");
  assert.equal(intake.headers["x-frame-options"], "DENY"); assert.ok(intake.headers["content-security-policy"].includes("connect-src 'self'"));
  const intakeApi = "/api/public/workspace-intake/Fixture_brand-1/" + "F".repeat(43);
  assert.equal(JSON.parse((await get(intakeApi)).body).fixtureProxyPath, intakeApi);
  assert.equal(JSON.parse((await get(intakeApi + "/submissions")).body).fixtureProxyPath, intakeApi + "/submissions");
  const websiteOrigin = "https://website-fixture.invalid";
  let websitePrivacyCases = 0;
  for (const mode of [403, 404, 503, "transport-error"]) {
    websiteMode = mode;
    for (const suffix of ["/install.js", "/events"]) for (const method of ["GET", "OPTIONS"]) {
      const headers = { origin: websiteOrigin, ...(method === "OPTIONS" ? { "access-control-request-method": suffix === "/install.js" ? "GET" : "POST", "access-control-request-headers": "content-type" } : {}) };
      const result = await get(websiteBase + suffix, { method, headers });
      const label = `Website ${method} ${suffix} ${mode}`;
      assert.equal(result.status, mode === "transport-error" ? 502 : mode, label + " preserves the actual upstream/error status");
      assert.equal(result.headers["referrer-policy"], "no-referrer", label + " keeps the public installation URL out of referrers");
      assert.ok(result.headers["cache-control"]?.split(",").map(value => value.trim()).includes("no-store"), label + " cannot cache an installation/error response");
      assert.equal(result.headers["access-control-allow-origin"], undefined, label + " does not invent CORS approval");
      assert.equal(result.headers["access-control-allow-credentials"], undefined, label + " does not grant browser credentials");
      assert.ok(!result.body.includes(websiteOrigin) && !result.body.includes("W".repeat(43)), label + " does not reflect origin or the synthetic installation ID");
      assert.deepEqual(websiteProxyRequests.at(-1), { method, path: websiteBase + suffix }, label + " reaches only the exact existing proxy route");
      websitePrivacyCases++;
    }
  }
  const beforeDeniedWebsitePaths = websiteProxyRequests.length;
  for (const route of [websiteBase + "/arbitrary", websiteBase + "/events/extra", websiteBase + "/install.js.bak", websiteBase + "/INSTALL.JS",
    "/api/public/workspace-websites/Fixture_brand-1/" + "W".repeat(42) + "/events"]) {
    assert.equal((await get(route)).status, 403, "Website privacy headers must not widen public proxy admission: " + route);
  }
  assert.equal(websiteProxyRequests.length, beforeDeniedWebsitePaths, "Non-admitted website paths never reach the upstream");
  assert.equal(JSON.parse((await get("/api/native-google/configuration")).body).fixtureProxyPath, "/api/native-google/configuration");
  for (const route of ["/api/native-meta/configuration", "/api/native-meta/callbacks/123456/webhook", "/api/native-meta/callbacks/123456/deauthorization", "/api/native-meta/callbacks/123456/data-deletion", "/api/native-meta/deletion-status/" + "A".repeat(43)]) assert.equal(JSON.parse((await get(route)).body).fixtureProxyPath, route);
  for (const route of ["/api/native-meta/arbitrary", "/api/native-meta/callbacks/not-an-app/webhook", "/api/native-meta/deletion-status/not-a-code"]) assert.equal((await get(route)).status, 403);
  for (const [route, marker] of [["/", "PUBLIC_APP"], ["/app/some-client-route", "PUBLIC_APP"], ["/app/js/main.js", "PUBLIC_SCRIPT"], ["/index.html", "PUBLIC_WEBSITE"],
    ["/void.js", "PUBLIC_VOID"], ["/void.css", "PUBLIC_STYLE"], ["/favicon.svg", "PUBLIC_ICON"], ["/assets/logo.svg", "PUBLIC_ASSET"],
    ["/support/", "PUBLIC_SUPPORT"], ["/phantomstore/termina/", "PUBLIC_STORE"], ["/downloads/phantomforce-demo.zip", "PUBLIC_ZIP"],
    ["/downloads/phantomforce-demo/README.txt", "PUBLIC_DOWNLOAD_README"], ["/app/downloads/PhantomForce.bin", "PUBLIC_BIN"],
    ["/app/.phantomforce-sync.json", "fixture"], ["/app/games/shared/mods/phantom-strike/.enabled.json", "fixture"]]) {
    const response = await get(route); assert.equal(response.status, 200, route); assert.ok(response.body.includes(marker), route);
  }
  for (const route of [...blocked, "/app/public-looking-link/private-data.txt", "/app/public-looking-link/", "/app/outside-link/visible.txt"]) {
    const response = await get(route); assert.equal(response.status, 403, route); assert.ok(!response.body.includes("PRIVATE_FIXTURE"), route);
  }
  for (const privateValue of [instagramCode, instagramState, instagramDetail]) assert.ok(!output.includes(privateValue), "Actual server stdout/stderr never logs Instagram callback code, state or provider details.");
  console.log("PASS static privacy: actual HTTP server with synthetic files and actual Instagram/generic-social relays plus canonical API alias; " + websitePrivacyCases + " website GET/OPTIONS upstream403/404/503/transport502 cases and " + publisherPrivacyCases + " publisher canonical/encoded/case GET/HEAD upstream200/401/404/503/transport502 plus body413 cases preserve no-referrer/no-store without route/auth widening; uncacheable/referrer-free/frame-denied callback and missing-file404 protections; public assets/downloads/mod configs preserved; private roots, Windows/encoding aliases, traversal, directory-index and outside/private junctions denied.");
} finally { child.kill(); await exited; await new Promise(resolve => api.close(resolve)); }
