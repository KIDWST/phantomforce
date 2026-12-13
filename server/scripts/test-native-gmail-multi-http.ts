import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Fastify from "fastify";
import { registerNativeGmailRoutes } from "../src/business-workspaces/native-gmail-routes.js";
import { nativeGmailFixture } from "./native-gmail-fixture.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const fixture = await nativeGmailFixture({ journalVersion: 2, tenantId: "client-chicagoshots" }), app = Fastify({ logger: false }), prefix = "/api/business-workspaces/mailboxes";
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
  const syncA = () => app.inject({ method: "POST", url: `${prefix}/${a.connectionId}/sync`, headers, payload: { expectedConnectionVersion: a.connectionVersion } });
  let aSync = await syncA();
  equal(aSync.statusCode, 200, "B version increment leaves A HTTP sync version valid");
  for (let batch = 0; batch < 10 && aSync.json().sync.stage.pending; batch++) aSync = await syncA();
  equal([aSync.statusCode, aSync.json().sync.stage.pending], [200, false], "The fixture has committed mail for the exact source read");
  const savedA = (await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers })).json();
  const message = savedA.items[0];
  check(Boolean(message?.body && message.headers.from), "The original cache contains message content and headers");
  const fields = {
    expectedConnectionVersion: a.connectionVersion,
    expectedCacheRevision: savedA.cacheRevision,
    expectedItemVersion: message.version,
  };
  const draftPath = (overrides = {}, itemId = message.id, connectionId = a.connectionId) => {
    const query = new URLSearchParams(Object.entries({ ...fields, ...overrides }).map(([key, value]) => [key, String(value)]));
    return `${prefix}/${connectionId}/items/${itemId}/job-draft?${query}`;
  };
  const expectedDraftSource = {
    ok: true, tenant_id: fixture.ctx.tenantId, recordId: a.recordId, connectionId: a.connectionId,
    connectionVersion: a.connectionVersion, cacheRevision: fields.expectedCacheRevision,
    itemId: message.id, itemVersion: message.version, subject: message.subject, occurredAt: message.occurredAt,
  };
  const providerCallsBeforeDraft = fixture.calls.length;
  const documentBeforeDraft = await fixture.recordStore.readDocument(fixture.ctx.tenantId);
  const readDraft = await app.inject({ method: "GET", url: draftPath(), headers });
  equal([readDraft.statusCode, readDraft.json()], [200, expectedDraftSource], "Owner receives only the checked Gmail subject, date, and source identifiers");
  equal(readDraft.headers["cache-control"], "private, no-store", "Draft source rereads cannot be cached by a browser or proxy");
  equal(fixture.calls.length, providerCallsBeforeDraft, "Draft source reread does not contact Gmail or request any credentials");
  equal(await fixture.recordStore.readDocument(fixture.ctx.tenantId), documentBeforeDraft, "Draft source rereads keep mailbox registry unchanged");
  const savedAfterDraft = (await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers })).json();
  equal([savedAfterDraft.cacheRevision, savedAfterDraft.items], [savedA.cacheRevision, savedA.items], "Draft source reads keep cached mail and triage unchanged");
  fixture.setOwnerRole("admin");
  equal((await app.inject({ method: "GET", url: draftPath(), headers })).statusCode, 200, "ChicagoShots administrators can use the same owner-authorized source");
  fixture.setOwnerRole("owner");
  for (const url of [draftPath({ expectedConnectionVersion: a.connectionVersion + 1 }), draftPath({ expectedCacheRevision: savedA.cacheRevision + 1 }),
    draftPath({ expectedItemVersion: message.version + 1 }), draftPath({}, "missing-item"), draftPath(fields, message.id, b.connectionId)]) {
    const conflict = await app.inject({ method: "GET", url, headers });
    equal([conflict.statusCode, conflict.json().code, conflict.body.includes(message.subject)], [409, "NATIVE_GMAIL_CONFLICT", false], "A changed item, cache or connection cannot release a draft source");
  }
  for (const url of [draftPath() + "&expectedItemVersion=1", draftPath({ expectedItemVersion: "" }), draftPath({ expectedItemVersion: 0 }), draftPath({ unexpected: 1 })]) {
    equal((await app.inject({ method: "GET", url, headers })).statusCode, 400, "Malformed or extra draft source fields are rejected");
  }
  const jobForeign = await app.inject({ method: "GET", url: draftPath(), headers: { ...headers, "x-phantomforce-business": "gridiron-queens" } });
  equal([jobForeign.statusCode, jobForeign.body.includes(message.subject)], [403, false], "Even an owner of another business cannot invoke the ChicagoShots-only action there");
  const jobSignedOut = await app.inject({ method: "GET", url: draftPath(), headers: { ...headers, "x-fixture-session": "missing" } });
  equal([jobSignedOut.statusCode, jobSignedOut.headers["cache-control"]], [401, "private, no-store"], "Signed-out readers cannot access a cached job draft source");
  await fixture.addDelegate(["read"], a.connectionId);
  const jobDelegateHeaders = { ...headers, "x-fixture-session": fixture.delegateCtx.authSessionId };
  equal((await app.inject({ method: "GET", url: `${prefix}/${a.connectionId}/messages`, headers: jobDelegateHeaders })).statusCode, 200, "Delegated members retain their existing read-only Gmail access");
  const jobDelegate = await app.inject({ method: "GET", url: draftPath(), headers: jobDelegateHeaders });
  equal([jobDelegate.statusCode, jobDelegate.body.includes(message.subject)], [403, false], "Delegated mailbox read permission is insufficient to create a job draft source");
  beforeSend = async () => { fixture.setOwnerRole("member"); };
  const jobDowngraded = await app.inject({ method: "GET", url: draftPath(), headers });
  equal([jobDowngraded.statusCode, jobDowngraded.body.includes(message.subject)], [403, false], "Final HTTP fence clears the subject after an owner loses the role");
  fixture.setOwnerRole("owner");
  beforeSend = async () => { await fixture.runtime.triage(fixture.ctx, a.connectionId, message.id, { ...fields, patch: { notes: "Independent draft-source race fixture" } }); };
  const jobRaced = await app.inject({ method: "GET", url: draftPath(), headers });
  equal([jobRaced.statusCode, jobRaced.body.includes(message.subject)], [409, false], "A cache update between verification and response serialization clears the source");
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
