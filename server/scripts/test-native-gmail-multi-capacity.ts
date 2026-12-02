import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { nativeGmailFixture } from "./native-gmail-fixture.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const pending = await nativeGmailFixture({ journalVersion: 2 });
try {
  const body = { clientKey: pending.client.key, intent: "connect" as const, expectedConnectionVersion: 0, routing: { mode: "dedicated" as const }, autoSync: { enabled: false } };
  const request = { ...body, startRequestId: randomBytes(32).toString("base64url") };
  const parallel = await Promise.allSettled([pending.runtime.start(pending.ctx, request), pending.runtime.start(pending.ctx, request)]);
  const first = parallel.find(result => result.status === "fulfilled"); assert.ok(first?.status === "fulfilled");
  equal((await pending.recordStore.readDocument(pending.ctx.tenantId)).records.length, 1, "Concurrent lost-response retries cannot allocate a sibling record");
  for (const result of parallel) if (result.status === "fulfilled") equal(result.value.recordId, first.value.recordId, "Concurrent completed retries return the same record");
  await pending.runtime.cancelAttempt(pending.ctx, first.value.attemptId, first.value.attemptVersion);
  const starts = [];
  for (let count = 0; count < 16; count++) starts.push(await pending.runtime.start(pending.ctx, { ...body, startRequestId: randomBytes(32).toString("base64url") }));
  equal(new Set(starts.map(row => row.recordId)).size, 16, "Sixteen pending authorizations reserve independent opaque records");
  const before = pending.calls.length;
  await assert.rejects(pending.runtime.start(pending.ctx, body), error => (error as { code?: string }).code === "NATIVE_GMAIL_CAPACITY"); checks++;
  equal(pending.calls.length, before, "Seventeenth authorization is rejected before provider work");
  equal((await pending.runtime.list(pending.ctx)).capacity, { limit: 16, used: 16, remaining: 0 }, "Capacity includes every pending record");
  const [a, b] = starts;
  const unchangedB = (await pending.recordStore.readDocument(pending.ctx.tenantId)).records.find(row => row.recordId === b.recordId);
  await pending.runtime.cancelAttempt(pending.ctx, a.attemptId, a.attemptVersion);
  const replacement = await pending.runtime.start(pending.ctx, body);
  check(replacement.recordId !== a.recordId, "Reclaimed terminal empty record receives a new identity");
  equal((await pending.recordStore.readDocument(pending.ctx.tenantId)).records.find(row => row.recordId === b.recordId), unchangedB, "Capacity reuse preserves sibling attempt bytes");
  let document = await pending.recordStore.readDocument(pending.ctx.tenantId);
  await pending.recordStore.updateDocument(pending.ctx.tenantId, { expectedRevision: document.revision }, draft => {
    const attempt = draft.records.find(row => row.recordId === b.recordId)!.attempt!; attempt.phase = "exchanging"; attempt.authorizationUrl = null;
  });
  await pending.runtime.close(); pending.replaceRuntime(pending.env);
  const beforeRecovery = pending.calls.length;
  const recovered = await pending.runtime.recoverAttempt(pending.ctx, b.attemptId, b.attemptVersion);
  equal([recovered.phase, "errorCode" in recovered && recovered.errorCode], ["failed", "FRESH_AUTHORIZATION_REQUIRED"], "Interrupted exact exchange recovers without consumed-code replay");
  equal(pending.calls.length, beforeRecovery, "Exchange recovery never refreshes or replays OAuth");
  equal((await pending.runtime.attemptStatus(pending.ctx, replacement.attemptId, replacement.attemptVersion)).phase, "pending", "Recovery leaves independent sibling pending authorization");
} finally { await pending.close(); }

const installed = await nativeGmailFixture({ journalVersion: 2 });
try {
  // Produce a real synthetic v1 installation through the legacy store API,
  // then exercise only the explicit quiescent migration API in this temp root.
  await installed.recordStore.update(installed.ctx.tenantId, { expectedRevision: 0 }, () => {});
  const body = { clientKey: installed.client.key, intent: "connect" as const, expectedConnectionVersion: 0, routing: { mode: "dedicated" as const }, autoSync: { enabled: false } };
  async function connect(index: number) {
    const start = await installed.runtime.start(installed.ctx, body);
    const result = await installed.runtime.complete(installed.ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion,
      expectedConnectionVersion: start.connectionVersion, ...installed.authorize(start, { subject: "capacity_subject_" + index, email: "capacity-" + index + "@example.test" }) });
    assert.ok("received" in result); return result;
  }
  const legacyA = await connect(0), beforeMigration = await installed.recordStore.readDocument(installed.ctx.tenantId), providerBeforeMigration = installed.calls.length;
  await installed.runtime.close();
  await installed.recordStore.migrateLegacy(installed.ctx.tenantId, { expectedRevision: beforeMigration.revision, quiescent: true });
  equal(installed.calls.length, providerBeforeMigration, "Controlled v1 journal migration performs zero provider calls");
  installed.replaceRuntime(installed.env);
  const b = await connect(1);
  await installed.runtime.disconnect(installed.ctx, legacyA.connectionId, { expectedConnectionVersion: legacyA.connectionVersion });
  const legacyRequest = { ...body, startRequestId: randomBytes(32).toString("base64url") };
  const lostStart = await installed.runtime.start(installed.ctx, legacyRequest), beforeRetry = installed.calls.length;
  const repeatedStart = await installed.runtime.start(installed.ctx, legacyRequest);
  equal([repeatedStart.recordId, repeatedStart.attemptId, repeatedStart.attemptVersion, repeatedStart.authorizationUrl, repeatedStart.connectionVersion],
    [lostStart.recordId, lostStart.attemptId, lostStart.attemptVersion, lostStart.authorizationUrl, 2], "Lost start response reuses the exact request-selected legacy nonzero generation with B installed");
  for (const invalid of [{ ...legacyRequest, autoSync: { enabled: true } }, { ...legacyRequest, expectedConnectionVersion: 1 }, { ...legacyRequest, recordId: lostStart.recordId }]) {
    await assert.rejects(installed.runtime.start(installed.ctx, invalid), error => (error as { code?: string }).code === "NATIVE_GMAIL_CONFLICT"); checks++;
  }
  equal(installed.calls.length, beforeRetry, "Legacy retry and rejected approval/generation changes make no provider requests");
  const replacementA = await installed.runtime.complete(installed.ctx, { recordId: lostStart.recordId, attemptId: lostStart.attemptId, attemptVersion: lostStart.attemptVersion,
    expectedConnectionVersion: lostStart.connectionVersion, ...installed.authorize(lostStart, { subject: "capacity_subject_2", email: "capacity-2@example.test" }) });
  assert.ok("received" in replacementA);
  equal([replacementA.recordId, replacementA.connectionVersion], [legacyA.recordId, 3], "Inactive migrated legacy record is reused with preserved locator/version lineage alongside B");
  for (let index = 3; index <= 16; index++) await connect(index);
  const full = await installed.runtime.list(installed.ctx);
  equal([full.mailboxes.length, full.capacity], [16, { limit: 16, used: 16, remaining: 0 }], "Sixteen installed records fit after legacy disconnect and reuse");
  check(full.mailboxes.some(row => row.id === b.connectionId && row.version === b.connectionVersion), "Reused legacy record does not change B authority");
  const beforeSeventeen = installed.calls.length;
  await assert.rejects(installed.runtime.start(installed.ctx, body), error => (error as { code?: string }).code === "NATIVE_GMAIL_CAPACITY"); checks++;
  equal(installed.calls.length, beforeSeventeen, "Seventeenth installed record is rejected before provider work");
  await installed.runtime.disconnect(installed.ctx, b.connectionId, { expectedConnectionVersion: b.connectionVersion });
  const replacementB = await connect(17);
  check(replacementB.recordId !== b.recordId, "A disconnected v2 record is safely reclaimed with a new server identity at full capacity");
  equal((await installed.runtime.list(installed.ctx)).capacity, { limit: 16, used: 16, remaining: 0 }, "V2 disconnect and replacement preserve the full sixteen-record bound");
  await installed.runtime.close(); installed.replaceRuntime(installed.env);
  equal((await installed.runtime.list(installed.ctx)).mailboxes.length, 16, "Restart preserves all sixteen independently installed mailboxes");
} finally { await installed.close(); }
console.log(`Native Gmail multi-capacity: ${checks} checks passed (sixteen real synthetic installations/pending records; isolated quiescent v1 migration).`);
