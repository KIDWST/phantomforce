import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const index = read("../app/index.html");
const main = read("../app/js/main.js");
const css = read("../app/workforce-queue.css");
const queue = read("../app/js/workforce-queue.js");
const client = read("../app/js/workforce-client.js");
const server = read("../server/src/index.ts");
const workforceRoutes = read("../server/src/workforce/workforce-routes.ts");
const graph = read("../server/src/workforce/work-graph.ts");
const proxy = read("../ops/admin-live/admin-static-server.mjs");

assert.match(index, /data-workforce-heartbeat/u, "The owner Command Center must mount the workforce heartbeat.");
assert.match(main, /mountWorkforceQueue\(host,/u, "The actual dashboard and AI surface must mount the scoped queue.");
assert.match(client, /request\('\/api\/workforce\/heartbeat'\)/u, "The queue must read authoritative server work.");
assert.match(client, /'x-phantomforce-business': tenantId/u, "Every queue request must carry the explicit business boundary.");
for (const label of ["YOUR PHANTOM WORKFORCE", "What needs you", "Needs your review", "Running now", "Recent verified receipts", "openTaskCount"]) {
  assert.ok(queue.includes(label), `The queue must expose the ${label} lifecycle state.`);
}
assert.match(queue, /data-wfq-open/u, "An actual row opens exact action detail before an internal decision.");
assert.match(queue, /onOpenWorkflow\?\.\(\{ kind: 'review', reviewActionId: action.id \}\)/u, "Protected intake review must focus the exact existing workflow panel.");
assert.match(queue, /Confirm approve all safe/u, "The owner must explicitly confirm safe internal batch approval.");
assert.match(queue, /Approve &amp; run/u, "Individual approval remains available from reviewed internal detail.");
assert.match(queue, /receipt\?\.blockedReason/u, "Blocked work must explain its recorded reason.");
assert.match(queue, /nothing was marked complete|Nothing was sent or marked complete/u, "Client failures must never become optimistic completion.");
assert.match(queue, /A clear queue does not confirm app connections/u, "No pending work must never imply provider readiness.");
assert.doesNotMatch(queue, /esc\((?:failure|error)\.(?:message|stack)\)/u, "The owner dashboard must not expose raw authorization or transport errors.");
assert.match(queue, /esc\(selected\.receipt\.id\)/u, "Verified detail must surface the durable receipt identifier.");
assert.match(client, /raw\.status === 'verified_complete' && receipt\?\.outcome !== 'verified_complete'/u, "Completion requires the matching verified server receipt.");

assert.match(server,/registerWorkforceRoutes\(app,/u,"The actual server must register the shared current-authority workforce boundary.");
for (const route of [
  'app.get("/api/workforce/heartbeat"',
  'app.get("/api/workforce/actions/:actionId"',
  'app.post("/api/workforce/actions"',
  'app.post("/api/workforce/actions/:actionId/decision"',
  'app.post("/api/workforce/actions/decide-all-safe"',
  'app.post("/phantom-ai/decisions/decide-all"',
]) {
  assert.ok(`${server}\n${workforceRoutes}`.includes(route), `${route} must remain server backed.`);
}
assert.match(proxy, /urlPath\.startsWith\("\/api\/workforce"\)/u, "The live admin proxy must forward workforce requests.");

assert.match(graph, /idempotencyKey === idempotencyKey/u, "Work proposals must replay idempotently.");
assert.match(graph, /if \(!verified\) throw new Error/u, "Internal execution must read its result back before completion.");
assert.match(graph, /const prevHash = document\.audit\.at\(-1\)\?\.hash \?\? null[\s\S]*hash: createHash\("sha256"\)/u, "Work audit evidence must remain hash chained.");
assert.match(graph, /safeTenantId\(tenantId\)/u, "Work storage must be pinned to a sanitized tenant identifier.");
assert.match(graph, /No verified email delivery connector is active for this organization/u, "Email send must fail truthfully when its connector is unavailable.");
assert.match(graph, /Connect and verify Gmail or Outlook/u, "Blocked email sends must include actionable remediation.");
assert.match(graph, /status === "awaiting_approval" && action\.policy\.surface === "internal"/u, "Bulk approval must exclude external actions.");
assert.match(graph, /function buildHeartbeatFocus/u, "The server must compute one authoritative next move.");
assert.match(graph, /kind: "approval"[\s\S]*kind: "blocked"[\s\S]*kind: "task"[\s\S]*kind: "clear"/u, "The next move must cover every honest owner state.");

assert.match(css, /\.workforce-queue\{[\s\S]*#5dffb3/u, "The queue must use the Phantom green and black visual system.");
assert.match(css, /\.wfq-detail\{/u, "The selected action must have a dedicated review surface.");
assert.match(css, /\.wfq-unavailable\{/u, "Unavailable automation must use a compact recovery surface.");
assert.match(css, /@media\(max-width:800px\)[\s\S]*\.wfq-lanes\{grid-template-columns:1fr\}/u, "The queue must intentionally collapse on smaller screens.");
assert.doesNotMatch(css, /#[a-f0-9]{0,2}(?:7c3aed|8b5cf6|6366f1)|purple|violet/iu, "The queue cannot introduce purple or blue brand drift.");

console.log(JSON.stringify({
  ok: true,
  suite: "phantomforce-workforce-heartbeat-ui",
  lifecycleStates: 4,
  serverRoutes: 6,
  truthfulExternalBlocking: true,
  tenantIsolationContract: true,
  authoritativeNextMove: true,
  responsive: true,
}, null, 2));
