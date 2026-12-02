import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Fastify from "fastify";
import { registerNativeGmailRoutes } from "../src/business-workspaces/native-gmail-routes.js";
import { nativeGmailFixture } from "./native-gmail-fixture.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const fixture = await nativeGmailFixture({ journalVersion: 2 }), app = Fastify({ logger: false }), prefix = "/api/business-workspaces/mailboxes";
let beforeSend: (() => Promise<void>) | null = null;
app.addHook("onSend", async (_request, _reply, payload) => { if (beforeSend) { const action = beforeSend; beforeSend = null; await action(); } return payload; });
registerNativeGmailRoutes(app, { runtime: () => fixture.runtime, allowedOrigins: ["https://app.example.test"], authorize: (request, reply) => {
  const sessionId = request.headers["x-fixture-session"], delegate = sessionId === fixture.delegateCtx.authSessionId;
  if (sessionId !== fixture.ctx.authSessionId && !delegate) { reply.code(401).send({ ok: false }); return undefined; }
  return { id: "db:" + sessionId, authSessionId: String(sessionId), userId: delegate ? fixture.delegateCtx.userId : fixture.ctx.userId, businessTenantId: fixture.ctx.tenantId, orgId: fixture.ctx.tenantId,
    role: "client", label: "Synthetic multi mailbox HTTP fixture", canManageAccess: false, memberships: [{ orgId: fixture.ctx.tenantId, role: delegate ? "member" : "owner" }, { orgId: "gridiron-queens", role: "owner" }] };
} });
const headers = { origin: "https://app.example.test", "content-type": "application/json", "x-fixture-session": fixture.ctx.authSessionId, "x-phantomforce-business": fixture.ctx.tenantId };
const requestId = () => randomBytes(32).toString("base64url");
const startBody = () => ({ startRequestId: requestId(), clientKey: fixture.client.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: false } });
try {
  async function connect(subject: string) {
    const body = startBody(), started = await app.inject({ method: "POST", url: prefix + "/start", headers, payload: body });
    equal(started.statusCode, 200, "HTTP start reserves one exact record"); const start = started.json();
    const retried = await app.inject({ method: "POST", url: prefix + "/start", headers, payload: body });
    equal([retried.statusCode, retried.json().recordId, retried.json().attemptId, retried.json().authorizationUrl], [200, start.recordId, start.attemptId, start.authorizationUrl], "Lost start response is recoverable by stable request key without receiving its record ID");
    const completed = await app.inject({ method: "POST", url: prefix + "/complete", headers, payload: { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion,
      expectedConnectionVersion: start.connectionVersion, ...fixture.authorize(start, { subject, email: subject + "@example.test" }) } });
    equal(completed.statusCode, 200, "Authenticated exact-record callback installs mailbox"); return completed.json();
  }
  const a = await connect("http_a"), b = await connect("http_b");
  const listed = await app.inject({ method: "GET", url: prefix, headers });
  equal([listed.statusCode, listed.json().schemaVersion, listed.json().mailboxes.length, listed.json().capacity], [200, 2, 2, { limit: 16, used: 2, remaining: 14 }], "Actual HTTP exposes two installed mailboxes and bounded v2 metadata");
  const [{ gmailMailboxSetupState }, { summarizeGmail }] = await Promise.all([
    import(new URL("../../app/js/gmail-mailbox-setup-state.js", import.meta.url).href),
    import(new URL("../../app/js/channel-readiness-state.js", import.meta.url).href),
  ]);
  const setup = gmailMailboxSetupState(listed.json()), summary = summarizeGmail(listed.json(), { tenantId: fixture.ctx.tenantId, now: fixture.options.now() });
  equal([setup.rows.length, setup.pending.length, setup.canAdd, setup.expectedNewVersion, setup.capacity], [2, 0, true, 0, { limit: 16, used: 2, remaining: 14 }], "Actual runtime DTO satisfies the multi-mailbox settings helper without a copied fixture contract");
  equal([summary.metadata, summary.counts.visibleRecords, summary.counts.readableVisible], ["available", 2, 2], "Actual runtime DTO produces truthful two-account readiness");
  check(!JSON.stringify(summary).includes("@example.test") && !JSON.stringify(summary).includes(a.recordId) && !JSON.stringify(summary).includes(a.connectionId), "Readiness summary contains no account identities from the real HTTP DTO");
  check(String(listed.headers["cache-control"]).includes("no-store") && !JSON.stringify(listed.json()).includes("fixture_native_access"), "Metadata is private/no-store and token-free");
  const bSettings = await app.inject({ method: "POST", url: `${prefix}/${b.connectionId}/settings`, headers, payload: { expectedConnectionVersion: b.connectionVersion, autoSync: { enabled: true } } });
  equal(bSettings.statusCode, 200, "Settings mutation targets B by exact connection");
  let bCurrentVersion = bSettings.json().connectionVersion;
  const aSync = await app.inject({ method: "POST", url: `${prefix}/${a.connectionId}/sync`, headers, payload: { expectedConnectionVersion: a.connectionVersion } });
  equal(aSync.statusCode, 200, "B version increment leaves A HTTP sync version valid");
  beforeSend = async () => { const changed = await fixture.runtime.settings(fixture.ctx, b.connectionId, { expectedConnectionVersion: bCurrentVersion, autoSync: { enabled: true } }); bCurrentVersion = changed.connectionVersion; };
  equal((await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers })).statusCode, 200, "B mutation between A serialization and onSend revalidates original A proof without fencing A");
  beforeSend = async () => { fixture.setOwnerRole("member"); };
  const downgraded = await app.inject({ method: "GET", url: prefix, headers });
  equal([downgraded.statusCode, downgraded.body.includes("@example.test")], [403, false], "Final metadata fence blocks captured owner identities after a late role downgrade");
  fixture.setOwnerRole("owner");
  await fixture.addDelegate(["read"], a.connectionId); await fixture.addDelegate(["read"], b.connectionId);
  const delegateHeaders = { ...headers, "x-fixture-session": fixture.delegateCtx.authSessionId };
  beforeSend = async () => { await fixture.addDelegate([], a.connectionId); };
  const aclRevoked = await app.inject({ method: "GET", url: prefix, headers: delegateHeaders });
  equal([aclRevoked.statusCode, aclRevoked.body.includes("@example.test")], [403, false], "Late A ACL revocation cannot escape through a multi-mailbox metadata response");
  const remainingDelegate = await app.inject({ method: "GET", url: prefix, headers: delegateHeaders });
  equal([remainingDelegate.statusCode, remainingDelegate.json().mailboxes.map((row: { id: string }) => row.id)], [200, [b.connectionId]], "Fresh metadata preserves authorized B after A access is removed");
  beforeSend = async () => { fixture.setLogin(false); };
  const signedOut = await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers });
  equal([signedOut.statusCode, signedOut.body.includes("Private subject")], [403, false], "Final private-read fence blocks session invalidation after serialization");
  fixture.setLogin(true);
  const p1Body = startBody(), p2Body = startBody();
  const p1 = (await app.inject({ method: "POST", url: prefix + "/start", headers, payload: p1Body })).json();
  const p2 = (await app.inject({ method: "POST", url: prefix + "/start", headers, payload: p2Body })).json();
  check(p1.recordId !== p2.recordId && p1.attemptId !== p2.attemptId, "Distinct request keys reserve independent same-client pending records");
  const pCode = fixture.authorize(p1, { subject: "http_pending", email: "pending@example.test" }), beforeWrong = fixture.calls.length;
  const wrongRecord = await app.inject({ method: "POST", url: prefix + "/complete", headers, payload: { recordId: p2.recordId, attemptId: p1.attemptId, attemptVersion: p1.attemptVersion, expectedConnectionVersion: p1.connectionVersion, ...pCode } });
  equal([wrongRecord.statusCode, wrongRecord.json().code, fixture.calls.length], [403, "NATIVE_GMAIL_ATTEMPT", beforeWrong], "Cross-record callback rejects before token exchange");
  const cancelled = await app.inject({ method: "POST", url: `${prefix}/attempts/${p1.attemptId}/cancel`, headers, payload: { attemptVersion: p1.attemptVersion } });
  equal([cancelled.statusCode, cancelled.json().recordId, cancelled.json().phase], [200, p1.recordId, "cancelled"], "Cancel receipt binds the exact pending record");
  const p2Status = await app.inject({ method: "GET", url: `${prefix}/attempts/${p2.attemptId}?attemptVersion=${p2.attemptVersion}`, headers });
  equal([p2Status.statusCode, p2Status.json().recordId, p2Status.json().phase], [200, p2.recordId, "pending"], "Sibling pending status remains intact");
  const actualPending = (await app.inject({ method: "GET", url: prefix, headers })).json();
  equal([gmailMailboxSetupState(actualPending).pending.length, summarizeGmail(actualPending, { tenantId: fixture.ctx.tenantId, now: fixture.options.now() }).counts.pendingVisible], [1, 1], "Actual pending authorization arrays normalize consistently in settings and readiness");
  const duplicateCode = fixture.authorize(p2, { subject: "http_a", email: "different-address@example.test" });
  beforeSend = async () => { fixture.setOwnerRole("member"); };
  const duplicate = await app.inject({ method: "POST", url: prefix + "/complete", headers, payload: { recordId: p2.recordId, attemptId: p2.attemptId, attemptVersion: p2.attemptVersion, expectedConnectionVersion: p2.connectionVersion, ...duplicateCode } });
  equal([duplicate.statusCode, duplicate.json().code, /Reconnect its existing mailbox/u.test(duplicate.json().error), duplicate.json().existingRecordId], [409, "NATIVE_GMAIL_DUPLICATE", true, undefined], "Verified duplicate directs reconnect without private identifiers in an unissued error response");
  check(!duplicate.body.includes(a.recordId) && !duplicate.body.includes(a.connectionId) && !duplicate.body.includes("@example.test"), "Late role revocation on duplicate error discloses no private reconnect identifiers or address");
  fixture.setOwnerRole("owner");
  let disconnected: { statusCode: number; json: () => { providerRevoked: boolean } } | undefined;
  beforeSend = async () => { disconnected = await app.inject({ method: "POST", url: `${prefix}/${b.connectionId}/disconnect`, headers, payload: { expectedConnectionVersion: bCurrentVersion } }); };
  const aStill = await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers });
  equal([disconnected?.statusCode, disconnected?.json().providerRevoked], [200, false], "B disconnect is local exact-record cleanup");
  equal(aStill.statusCode, 200, "B disconnect between A serialization and final send does not fence A");
  const foreign = await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers: { ...headers, "x-phantomforce-business": "gridiron-queens" } });
  check([403, 409].includes(foreign.statusCode) && !foreign.body.includes("Private subject"), "Mailbox identities never cross workspace authority");
  console.log(`Native Gmail multi-HTTP: ${checks} checks passed (actual Fastify/runtime/stores; synthetic provider).`);
} finally { await app.close(); await fixture.close(); }
