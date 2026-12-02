import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { nativeGmailFixture } from "./native-gmail-fixture.js";
import { googleGrantDocumentPath } from "../src/connectors/google-grant-vault.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
async function rejects(value: Promise<unknown>, code: string) { await assert.rejects(value, error => (error as { code?: string }).code === code); checks++; }
const fixture = await nativeGmailFixture({ journalVersion: 2 });
try {
  const { ctx } = fixture;
  const startBody = { clientKey: fixture.client.key, intent: "connect" as const, expectedConnectionVersion: 0, routing: { mode: "dedicated" as const }, autoSync: { enabled: false } };
  async function connect(subject: string, email: string, autoSync = false) {
    const start = await fixture.runtime.start(ctx, { ...startBody, autoSync: { enabled: autoSync } });
    const receipt = await fixture.runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: start.connectionVersion, ...fixture.authorize(start, { subject, email }) });
    assert.ok("received" in receipt); return receipt;
  }
  async function syncAll(id: string, version: number) {
    let response = await fixture.runtime.sync(ctx, id, { expectedConnectionVersion: version });
    for (let count = 0; response.sync.stage.pending && count < 10; count++) response = await fixture.runtime.sync(ctx, id, { expectedConnectionVersion: version });
    assert.equal(response.sync.stage.pending, false); return fixture.runtime.messages(ctx, id);
  }
  const a = await connect("multi_subject_a", "a@example.test", true);
  const aBefore = (await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId)!;
  const mailA = await syncAll(a.connectionId, a.connectionVersion);
  const first = mailA.items.find(item => item.id === "m_1")!;
  await fixture.runtime.triage(ctx, a.connectionId, first.id, { expectedConnectionVersion: a.connectionVersion, expectedCacheRevision: mailA.cacheRevision, expectedItemVersion: first.version, patch: { notes: "Only mailbox A", categoryId: "concerns" } });
  const aCommitted = (await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId)!;
  const b = await connect("multi_subject_b", "b@example.test", true);
  equal((await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId), aCommitted, "Installing B preserves all A coordination bytes, approval and version");
  check(a.recordId !== b.recordId && a.connectionId !== b.connectionId, "Server record and binding identities stay independent");
  const list = await fixture.runtime.list(ctx);
  equal([list.schemaVersion, list.mailboxes.length, list.capacity], [2, 2, { limit: 16, used: 2, remaining: 14 }], "Actual v2 metadata reports both records and bounded capacity");
  check(!("connectionVersion" in list) || list.connectionVersion === undefined, "Multi-record metadata offers no singular version fallback");
  const mailB = await syncAll(b.connectionId, b.connectionVersion);
  equal([mailB.items.find(item => item.id === "m_1")?.triage.notes, (await fixture.runtime.messages(ctx, a.connectionId)).items.find(item => item.id === "m_1")?.triage.notes], ["", "Only mailbox A"], "Identical provider message IDs keep private triage separate");
  const bActive = (await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === b.recordId)!.active!;
  const bVault = googleGrantDocumentPath(bActive.binding.identity, { root: fixture.runtime.roots.projects[0].vault }), bBytes = await readFile(bVault);
  try {
    await writeFile(bVault, "{synthetic-corrupt-envelope");
    const unavailable = await fixture.runtime.list(ctx);
    equal(unavailable.mailboxes.map(row => [row.id, row.readReady]).sort(), [[a.connectionId, true], [b.connectionId, false]].sort(), "Unavailable B grant exposes only B attention while A remains readable");
    equal((await fixture.runtime.messages(ctx, a.connectionId)).items.find(item => item.id === "m_1")?.triage.notes, "Only mailbox A", "B grant failure does not invalidate A private cache response");
  } finally { await writeFile(bVault, bBytes); }
  const pageA = await fixture.runtime.messages(ctx, a.connectionId, { limit: 1 });
  await rejects(fixture.runtime.messages(ctx, b.connectionId, { cursor: pageA.page.nextCursor! }), "NATIVE_GMAIL_CONFLICT");
  await fixture.addDelegate(["read"], a.connectionId);
  equal((await fixture.runtime.list(fixture.delegateCtx)).mailboxes.map(row => row.id), [a.connectionId], "A delegate sees only A identity, without B counts or capacity");
  check(!("capacity" in await fixture.runtime.list(fixture.delegateCtx)), "Private capacity is manager-only");
  const duplicate = await fixture.runtime.start(ctx, startBody), beforeDuplicate = fixture.calls.length;
  await assert.rejects(fixture.runtime.complete(ctx, { recordId: duplicate.recordId, attemptId: duplicate.attemptId, attemptVersion: duplicate.attemptVersion, expectedConnectionVersion: duplicate.connectionVersion,
    ...fixture.authorize(duplicate, { subject: "multi_subject_a", email: "renamed-a@example.test" }) }), error => (error as { code?: string }).code === "NATIVE_GMAIL_DUPLICATE"); checks++;
  equal((await fixture.runtime.list(ctx)).mailboxes.map(row => row.id).sort(), [a.connectionId, b.connectionId].sort(), "Duplicate verified subject preserves installed peers despite a different displayed email");
  check(!fixture.calls.slice(beforeDuplicate).some(call => /revoke|send|modify|trash|delete/u.test(call.url)), "Duplicate rejection never revokes or sends");
  const c = await connect("multi_subject_c", "a@example.test");
  check(c.connectionId !== a.connectionId, "Displayed email equality cannot collapse distinct verified principals");
  let changedB = false;
  fixture.beforeFetch(async url => {
    if (!changedB && url.includes("gmail.googleapis.com")) { changedB = true; fixture.beforeFetch(null); await fixture.runtime.settings(ctx, b.connectionId, { expectedConnectionVersion: b.connectionVersion, autoSync: { enabled: true } }); }
  });
  await fixture.runtime.sync(ctx, a.connectionId, { expectedConnectionVersion: a.connectionVersion });
  check(changedB, "B settings changes during A awaited provider read");
  equal((await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId)?.version, a.connectionVersion, "Sibling settings cannot invalidate A current sync version");
  const bVersion = (await fixture.runtime.list(ctx)).mailboxes.find(row => row.id === b.connectionId)!.version;
  let current = await fixture.recordStore.readDocument(ctx.tenantId);
  await fixture.recordStore.updateDocument(ctx.tenantId, { expectedRevision: current.revision }, draft => { draft.records.find(record => record.recordId === a.recordId)!.active!.autoSync.approval!.pausedReason = "FIXTURE_PAUSED"; });
  fixture.advance(61_000);
  await fixture.runtime.runMaintenanceBatch({ limit: 1, budgetMs: 5000 });
  current = await fixture.recordStore.readDocument(ctx.tenantId);
  const bAfterMaintenance = current.records.find(record => record.recordId === b.recordId)!;
  check(bAfterMaintenance.active!.autoSync.approval!.nextRunAt > new Date(fixture.options.now()).toISOString(), "Fair maintenance reaches B while sibling A is paused");
  equal(bAfterMaintenance.version, bVersion, "B worker claim/job completion leaves its independent connection version");
  const pendingA = await fixture.runtime.start(ctx, { ...startBody, startRequestId: randomBytes(32).toString("base64url") }), pendingB = await fixture.runtime.start(ctx, { ...startBody, startRequestId: randomBytes(32).toString("base64url") });
  equal((await fixture.runtime.list(ctx)).pendingAuthorizations?.map(row => row.recordId).sort(), [pendingA.recordId, pendingB.recordId].sort(), "Pending authorizations are independently record-scoped");
  const codeA = fixture.authorize(pendingA, { subject: "pending_a", email: "pending-a@example.test" }), callsBeforeWrongRecord = fixture.calls.length;
  await rejects(fixture.runtime.complete(ctx, { recordId: pendingB.recordId, attemptId: pendingA.attemptId, attemptVersion: pendingA.attemptVersion, expectedConnectionVersion: pendingA.connectionVersion, ...codeA }), "NATIVE_GMAIL_ATTEMPT");
  equal(fixture.calls.length, callsBeforeWrongRecord, "Wrong-record callback is rejected before exchange");
  await fixture.runtime.cancelAttempt(ctx, pendingA.attemptId, pendingA.attemptVersion);
  equal((await fixture.runtime.attemptStatus(ctx, pendingB.attemptId, pendingB.attemptVersion)).phase, "pending", "Cancelling A attempt preserves B attempt");
  await fixture.runtime.cancelAttempt(ctx, pendingB.attemptId, pendingB.attemptVersion);
  await fixture.runtime.close(); fixture.replaceRuntime(fixture.env);
  equal((await fixture.runtime.list(ctx)).mailboxes.length, 3, "Restart preserves independently installed A, B and C");
  const beforeDisconnectA = (await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId)!;
  await fixture.runtime.disconnect(ctx, b.connectionId, { expectedConnectionVersion: bVersion });
  equal((await fixture.recordStore.readDocument(ctx.tenantId)).records.find(record => record.recordId === a.recordId), beforeDisconnectA, "Disconnect B does not retire or fence A approval/version");
  equal((await fixture.runtime.messages(ctx, a.connectionId)).items.find(item => item.id === "m_1")?.triage.notes, "Only mailbox A", "B purge preserves A encrypted cache");
  const cVersion = (await fixture.runtime.list(ctx)).mailboxes.find(row => row.id === c.connectionId)!.version;
  fixture.onCategories(async () => { fixture.onCategories(null); await fixture.runtime.disconnect(ctx, c.connectionId, { expectedConnectionVersion: cVersion }); });
  await rejects(fixture.runtime.messages(ctx, c.connectionId), "NATIVE_GMAIL_CONFLICT");
  equal((await fixture.runtime.messages(ctx, a.connectionId)).items.find(item => item.id === "m_1")?.triage.notes, "Only mailbox A", "Target disconnect fences C private result without blanking A");
  check(fixture.calls.every(call => !/send|modify|trash|delete|revoke/u.test(call.url)), "Native Gmail remains provider read-only");
  equal(aBefore.version, a.connectionVersion, "A starts with its independent connection version");
  console.log(`Native Gmail multi-runtime: ${checks} checks passed (actual v2 stores, isolated synthetic providers).`);
} finally { await fixture.close(); }
