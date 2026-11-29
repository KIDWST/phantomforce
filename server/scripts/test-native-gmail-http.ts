import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerNativeGmailRoutes } from "../src/business-workspaces/native-gmail-routes.js";
import { nativeGmailFixture, fixtureClient } from "./native-gmail-fixture.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const fixture = await nativeGmailFixture(), app = Fastify({ logger: false }), prefix = "/api/business-workspaces/mailboxes";
registerNativeGmailRoutes(app, { runtime: () => fixture.runtime, allowedOrigins: ["https://app.example.test"], authorize: (request, reply) => {
  const id = request.headers["x-fixture-session"]; if (id !== fixture.ctx.authSessionId && id !== fixture.delegateCtx.authSessionId) { reply.code(401).send({ ok: false }); return undefined; }
  return { id: "db:" + id, authSessionId: id, userId: id === fixture.ctx.authSessionId ? fixture.ctx.userId : fixture.delegateCtx.userId,
    businessTenantId: fixture.ctx.tenantId, orgId: fixture.ctx.tenantId, role: "client", label: "Synthetic authenticated test", canManageAccess: false,
    memberships: [{ orgId: fixture.ctx.tenantId, role: id === fixture.ctx.authSessionId ? "owner" : "member" }, { orgId: "gridiron-queens", role: "owner" }] };
} });
const headers = { origin: "https://app.example.test", "content-type": "application/json", "x-fixture-session": fixture.ctx.authSessionId, "x-phantomforce-business": fixture.ctx.tenantId };
const startBody = { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: false } };
try {
  equal((await app.inject({ method: "GET", url: prefix })).statusCode, 401, "Mailbox API requires authenticated login");
  const before = fixture.calls.length;
  equal((await app.inject({ method: "POST", url: prefix + "/complete", headers: { origin: headers.origin, "content-type": "application/json" }, payload: {} })).statusCode, 401, "Anonymous callback completion is rejected before exchange");
  equal((await app.inject({ method: "POST", url: prefix + "/start", headers: { ...headers, origin: "https://evil.example.test" }, payload: startBody })).statusCode, 403, "Cross-origin mutation rejected");
  equal((await app.inject({ method: "POST", url: prefix + "/start", headers: { ...headers, "sec-fetch-site": "cross-site" }, payload: startBody })).statusCode, 403, "Cross-site fetch metadata rejected");
  equal((await app.inject({ method: "GET", url: prefix + "/complete?code=fixture-code&state=fixture-state", headers })).statusCode, 404, "No unauthenticated GET exchange endpoint exists");
  equal(fixture.calls.length, before, "Rejected callback/origin requests perform no provider work");
  check([400, 403].includes((await app.inject({ method: "GET", url: prefix + "?tenant_id=gridiron-queens", headers })).statusCode), "Query cannot substitute a workspace");
  check([400, 403].includes((await app.inject({ method: "POST", url: prefix + "/start", headers, payload: { ...startBody, tenant_id: "gridiron-queens" } })).statusCode), "Body cannot substitute a workspace");
  const started = await app.inject({ method: "POST", url: prefix + "/start", headers, payload: startBody }); equal(started.statusCode, 200, "Owner starts one exact configured client");
  const start = started.json(), code = fixture.authorize(start), completeBody = { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code };
  const wrongTenant = await app.inject({ method: "POST", url: prefix + "/complete", headers: { ...headers, "x-phantomforce-business": "gridiron-queens" }, payload: completeBody });
  check([400, 403].includes(wrongTenant.statusCode), "Callback remains bound to original workspace"); equal(fixture.calls.length, before, "Wrong-tenant complete performs no code exchange");
  const completed = await app.inject({ method: "POST", url: prefix + "/complete", headers, payload: completeBody }); equal(completed.statusCode, 200, "Authenticated opener completes actual native installation");
  const receipt = completed.json(), id = receipt.connectionId; check(receipt.received && receipt.mailbox.id === id && receipt.mailbox.version === 1 && receipt.mailbox.sendReady === false, "Only complete exact installed receipt can drive connected UI");
  check(String(completed.headers["cache-control"]).includes("no-store") && !JSON.stringify(receipt).includes("fixture_native_access") && !JSON.stringify(receipt).includes("fixture_native_refresh"), "Private response is no-store and token-free");
  const member = await app.inject({ method: "GET", url: prefix, headers: { ...headers, "x-fixture-session": fixture.delegateCtx.authSessionId } }); equal(member.statusCode, 200, "Ordinary member gets filtered metadata envelope"); equal(member.json().mailboxes, [], "Member sees no identities, counts or hidden rows");
  equal((await app.inject({ method: "GET", url: prefix + "/" + id + "/messages", headers: { ...headers, "x-fixture-session": fixture.delegateCtx.authSessionId } })).statusCode, 403, "Nondelegate cannot read message text");
  let result = await app.inject({ method: "POST", url: prefix + "/" + id + "/sync", headers, payload: { expectedConnectionVersion: 1 } }); equal(result.statusCode, 200, "Bounded sync API succeeds");
  for (let count = 0; result.json().sync.stage.pending && count < 10; count++) result = await app.inject({ method: "POST", url: prefix + "/" + id + "/sync", headers, payload: { expectedConnectionVersion: 1 } });
  const messages = await app.inject({ method: "GET", url: prefix + "/" + id + "/messages?limit=50", headers }); equal(messages.statusCode, 200, "Typed cache API returns authorized committed mail"); equal(messages.json().items.length, 17, "All bounded snapshot batches are atomically promoted");
  const message = messages.json().items[0], triage = await app.inject({ method: "PATCH", url: prefix + "/" + id + "/items/" + message.id + "/triage", headers,
    payload: { expectedConnectionVersion: 1, expectedCacheRevision: messages.json().cacheRevision, expectedItemVersion: message.version, patch: { notes: "Private HTTP concern", categoryId: "concerns" } } });
  equal(triage.statusCode, 200, "HTTP triage uses private typed mailbox path"); equal(triage.json().item.triage.notes, "Private HTTP concern", "Private concern survives typed receipt");
  equal((await app.inject({ method: "POST", url: prefix + "/" + id + "/settings", headers, payload: { expectedConnectionVersion: 1, autoSync: { enabled: true } } })).statusCode, 200, "POST settings matches frontend contract");
  const disconnected = await app.inject({ method: "POST", url: prefix + "/" + id + "/disconnect", headers, payload: { expectedConnectionVersion: 2 } }); equal(disconnected.statusCode, 200, "Owner can locally purge/disconnect");
  check(disconnected.json().disconnected && disconnected.json().providerRevoked === false && disconnected.json().mailbox === null, "Local cleanup never claims remote revocation");
  const orphanStart = await app.inject({ method: "POST", url: prefix + "/start", headers, payload: { ...startBody, expectedConnectionVersion: 3 } }); equal(orphanStart.statusCode, 200, "Disconnected slot reconnects with monotonic manager list version");
  const orphan = orphanStart.json(), slot = await fixture.store.read(fixture.ctx.tenantId);
  await fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision }, draft => { draft.attempt!.phase = "exchanging"; draft.attempt!.authorizationUrl = null; });
  const status = await app.inject({ method: "GET", url: `${prefix}/attempts/${orphan.attemptId}?attemptVersion=${orphan.attemptVersion}`, headers }); check(status.json().needsRecovery, "Orphan exchanging state is visibly recoverable");
  const providerBeforeRecovery = fixture.calls.length, recovered = await app.inject({ method: "POST", url: `${prefix}/attempts/${orphan.attemptId}/recover`, headers, payload: { attemptVersion: orphan.attemptVersion } });
  equal([recovered.statusCode, recovered.json().phase, recovered.json().errorCode], [200, "failed", "FRESH_AUTHORIZATION_REQUIRED"], "Orphan exchange recovery requires fresh authorization rather than replaying code"); equal(fixture.calls.length, providerBeforeRecovery, "Orphan exchange recovery makes no provider requests");
  console.log(`Native Gmail HTTP: ${checks} checks passed (real Fastify/runtime/stores; synthetic Google responses).`);
} finally { await app.close(); await fixture.close(); }
