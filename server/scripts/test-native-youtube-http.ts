import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerNativeYouTubeRoutes } from "../src/business-workspaces/native-youtube-routes.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";
let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; }, check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const fixture = await nativeYouTubeRuntimeFixture(), app = Fastify({ logger: false }), prefix = "/api/business-workspaces/youtube";
registerNativeYouTubeRoutes(app, { runtime: () => fixture.runtime, allowedOrigins: ["https://app.example.test"], authorize: (request, reply) => {
  const id = request.headers["x-fixture-session"]; if (id !== fixture.ctx.authSessionId && id !== fixture.memberCtx.authSessionId) { reply.code(401).send({ ok: false }); return undefined; }
  return { id: "db:" + id, authSessionId: id, userId: id === fixture.ctx.authSessionId ? fixture.ctx.userId : fixture.memberCtx.userId,
    businessTenantId: fixture.ctx.tenantId, orgId: fixture.ctx.tenantId, role: "client", label: "Synthetic HTTP fixture", canManageAccess: false,
    memberships: [{ orgId: fixture.ctx.tenantId, orgName: fixture.ctx.tenantId, role: id === fixture.ctx.authSessionId ? "owner" : "member" }, { orgId: "gridiron-queens", orgName: "Gridiron Queens", role: "owner" }] };
} });
const headers = { origin: "https://app.example.test", "content-type": "application/json", "x-fixture-session": fixture.ctx.authSessionId, "x-phantomforce-business": fixture.ctx.tenantId };
try {
  equal((await app.inject({ method: "GET", url: prefix })).statusCode, 401, "Authentication required");
  const startBody = { clientKey: fixture.client.key, intent: "connect", expectedConnectionVersion: 0 };
  equal((await app.inject({ method: "POST", url: prefix + "/start", headers: { ...headers, origin: "https://evil.example.test" }, payload: startBody })).statusCode, 403, "Foreign origin rejected");
  equal((await app.inject({ method: "POST", url: prefix + "/start", headers: { ...headers, "sec-fetch-site": "cross-site" }, payload: startBody })).statusCode, 403, "Cross-site mutation rejected");
  equal((await app.inject({ method: "GET", url: prefix + "/complete?code=synthetic&state=synthetic", headers })).statusCode, 404, "No GET code exchange path");
  equal(fixture.calls.length, 0, "Rejected requests trigger no provider work");
  check([400, 403].includes((await app.inject({ method: "GET", url: prefix + "?tenant_id=gridiron-queens", headers })).statusCode), "Query cannot substitute workspace");
  check([400, 403].includes((await app.inject({ method: "POST", url: prefix + "/start", headers, payload: { ...startBody, tenant_id: "gridiron-queens" } })).statusCode), "Body cannot substitute workspace");
  const response = await app.inject({ method: "POST", url: prefix + "/start", headers, payload: startBody }); equal(response.statusCode, 200, "Fresh manager starts configured native record");
  const start = response.json(), callback = { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start) };
  const wrong = await app.inject({ method: "POST", url: prefix + "/complete", headers: { ...headers, "x-phantomforce-business": "gridiron-queens" }, payload: callback }); check([400, 403, 409].includes(wrong.statusCode), "Callback workspace remains exact"); equal(fixture.calls.length, 0, "Wrong workspace cannot exchange code");
  const done = await app.inject({ method: "POST", url: prefix + "/complete", headers, payload: callback }); equal(done.statusCode, 200, "Authenticated opener receives installed receipt");
  const installed = done.json(); check(installed.received && installed.connection.recordId === start.recordId && installed.connection.version === 1 && installed.connection.sendReady === false, "Installed connection has exact native scope and read-only capability");
  check(String(done.headers["cache-control"]).includes("no-store") && !done.body.includes("synthetic_youtube_access") && !done.body.includes("synthetic_youtube_refresh"), "Receipt private/no-store/token-free");
  const member = await app.inject({ method: "GET", url: prefix, headers: { ...headers, "x-fixture-session": fixture.memberCtx.authSessionId } }); equal(member.statusCode, 200, "Member filtered envelope succeeds"); equal(member.json().records, [], "Member sees no channel identity or count"); check(!("clients" in member.json()), "Member gets no provider client inventory");
  equal((await app.inject({ method: "GET", url: `${prefix}/${start.recordId}/comments`, headers: { ...headers, "x-fixture-session": fixture.memberCtx.authSessionId } })).statusCode, 403, "Member cannot read private comments");
  const beforeGets = fixture.calls.length;
  equal((await app.inject({ method: "GET", url: `${prefix}/${start.recordId}/comments`, headers })).statusCode, 200, "Cached comments route works");
  equal((await app.inject({ method: "GET", url: `${prefix}/${start.recordId}/analytics`, headers })).statusCode, 200, "Cached analytics route works"); equal(fixture.calls.length, beforeGets, "GET routes never read providers");
  equal((await app.inject({ method: "POST", url: `${prefix}/${start.recordId}/sync`, headers, payload: { expectedConnectionVersion: 0 } })).statusCode, 409, "Stale connection CAS denied before transport");
  equal((await app.inject({ method: "POST", url: `${prefix}/${start.recordId}/sync`, headers, payload: { expectedConnectionVersion: 1 } })).statusCode, 200, "Explicit native sync runs");
  const comments = (await app.inject({ method: "GET", url: `${prefix}/${start.recordId}/comments`, headers })).json(); equal(comments.items.length, 1, "Committed comments route returns real fixture data");
  const row = comments.items[0], triage = await app.inject({ method: "PATCH", url: `${prefix}/${start.recordId}/comments/${row.id}/triage`, headers, payload: { expectedConnectionVersion: 1, expectedCacheRevision: comments.cacheRevision, expectedItemVersion: row.version, patch: { notes: "Private HTTP fixture notes", categoryId: "concerns" } } });
  equal(triage.statusCode, 200, "Dedicated HTTP triage applies"); equal(triage.json().item.triage.notes, "Private HTTP fixture notes", "Triage response preserves encrypted source operation");
  equal((await app.inject({ method: "GET", url: `${prefix}/invalid/comments`, headers })).statusCode, 400, "Record locator shape is strict");
  const removed = await app.inject({ method: "POST", url: `${prefix}/${start.recordId}/disconnect`, headers, payload: { expectedConnectionVersion: 1 } }); equal(removed.statusCode, 200, "Local disconnect succeeds"); check(removed.json().disconnected && removed.json().connectionVersion === 2 && removed.json().providerRevoked === false && removed.json().connection === null, "Disconnect receipt does not claim remote revocation");
  equal((await app.inject({ method: "GET", url: `${prefix}/${start.recordId}/comments`, headers })).statusCode, 409, "Detached cached data cannot be reread");
  console.log(JSON.stringify({ ok: true, checks, actualFastifyRuntimeStores: true, syntheticTransportOnly: true }));
} finally { await app.close(); await fixture.close(); }
