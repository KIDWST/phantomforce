import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId } from "../src/connectors/google-grant-vault.js";
import { youtubeWorkspaceFamilyId } from "../src/connectors/youtube-workspace-cache.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; }, equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const fixture = await nativeYouTubeRuntimeFixture();
try {
  const { runtime, ctx, client } = fixture, start = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
  await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start) });
  await runtime.sync(ctx, start.recordId, { expectedConnectionVersion: 1 });
  const feed = await runtime.comments(ctx, start.recordId);
  await runtime.triage(ctx, start.recordId, feed.items[0].id, { expectedConnectionVersion: 1, expectedCacheRevision: feed.cacheRevision, expectedItemVersion: feed.items[0].version, patch: { notes: "Private note survives publication recovery" } });
  const old = (await fixture.store.read(ctx.tenantId)).records[0].active!, reconnect = await runtime.start(ctx, { recordId: start.recordId, clientKey: client.key, intent: "reconnect", expectedConnectionVersion: 1 }), code = fixture.authorize(reconnect);
  const originalRename = fs.rename; let mainPublished = false, faultInjected = false;
  fs.rename = (async (...args: Parameters<typeof fs.rename>) => {
    const source = String(args[0]), target = String(args[1]);
    if (mainPublished && /gproject_[a-f0-9]{64}\.json$/u.test(target) && !faultInjected) { faultInjected = true; throw Object.assign(new Error("Synthetic ACK save interruption"), { code: "EACCES" }); }
    const result = await originalRename(...args);
    if (/yslot_[a-f0-9]{64}\.json$/u.test(target) && source.endsWith(".pending")) {
      const record = (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === start.recordId);
      if (record?.connectionVersion === 2 && record.attempt?.id === reconnect.attemptId && record.attempt.phase === "completed" && record.active && googleGrantBindingId(record.active.binding) !== googleGrantBindingId(old.binding)) mainPublished = true;
    }
    return result;
  }) as typeof fs.rename; syncBuiltinESMExports();
  try { await assert.rejects(runtime.complete(ctx, { recordId: start.recordId, attemptId: reconnect.attemptId, attemptVersion: reconnect.attemptVersion, expectedConnectionVersion: 1, ...code })); checks++; }
  finally { fs.rename = originalRename; syncBuiltinESMExports(); }
  check(mainPublished && faultInjected, "Fault occurs after actual committed active MAIN and before coordinator ACK rename");
  const current = (await fixture.store.read(ctx.tenantId)).records[0], active = current.active!;
  equal([current.connectionVersion, current.attempt?.phase], [2, "completed"], "Lost ACK does not rewind committed native publication");
  const paths = runtime.roots.projects[0], coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, env: fixture.env, now: fixture.options.now, vault: { root: paths.vault, env: fixture.env, now: fixture.options.now }, youtube: { root: paths.youtube }, nativeRegistry: { gmailRoot: runtime.roots.attempts },
    registry: { projectId: client.projectId, revision: 1, clientIds: [client.clientId], legacyCoverage: "complete-managed" }, authorize: async ({ actor, tenantIds }) => actor.kind === "human" && Boolean(await fixture.loadCurrentSession(actor.sessionId)) && tenantIds.every(value => value === ctx.tenantId) });
  const actor = { kind: "human" as const, actorId: ctx.userId, sessionId: ctx.authSessionId }, before = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: start.recordId, authorizationAttemptVersion: reconnect.attemptVersion });
  equal([before.phase, before.previousRetired], ["cache_ready", false], "Accepted lifecycle records exact unpublished shadow and pending old retirement");
  const pendingStatus = await runtime.attemptStatus(ctx, start.recordId, reconnect.attemptId, reconnect.attemptVersion);
  check("needsRecovery" in pendingStatus && pendingStatus.needsRecovery, "Lost ACK has an explicit recovery action");
  const acceptedMainView = await runtime.cachedActivity(ctx), acceptedMainFence = await runtime.prepareViewFence(ctx, acceptedMainView);
  acceptedMainFence.assertCurrent({ canManage: true });
  check(acceptedMainView.records[0].items[0].triage.notes === "Private note survives publication recovery", "Exact actual MAIN batch remains fenceable before lost-ACK recovery");
  await assert.rejects(runtime.prepareViewFence(ctx, structuredClone(acceptedMainView))); checks++;
  assert.throws(() => acceptedMainFence.assertCurrent({ canManage: false })); checks++;
  equal((await runtime.comments(ctx, start.recordId)).items[0].triage.notes, "Private note survives publication recovery", "Transferred encrypted data survives lost ACK");
  const providerBefore = fixture.calls.length; fixture.advance(6000);
  const recovered = await runtime.recoverAttempt(ctx, start.recordId, reconnect.attemptId, reconnect.attemptVersion);
  check("received" in recovered && recovered.received && recovered.connectionVersion === 2, "Joint authenticated MAIN coverage recovers exact installed record");
  equal(fixture.calls.length, providerBefore, "Published recovery never replays authorization or refresh provider requests");
  const after = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: start.recordId, authorizationAttemptVersion: reconnect.attemptVersion }); equal([after.phase, after.previousRetired], ["published", true], "Recovery durably finishes exact old-binding retirement");
  equal((await coordinator.inspectBinding(actor, old.binding)).state, "not_connected", "Old shadow predecessor is locally detached after proven publication");
  equal((await runtime.comments(ctx, start.recordId)).items[0].triage.notes, "Private note survives publication recovery", "Old retirement does not purge the new active family");
  const originalOpen = fs.open; let cacheLocks = 0, commitFault = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (/youtube_[a-f0-9]{64}\.json\.lock$/u.test(String(args[0])) && args[1] === "wx" && ++cacheLocks === 3) { commitFault = true; throw Object.assign(new Error("Synthetic final-stage promotion interruption"), { code: "EACCES" }); }
    return originalOpen(...args);
  }) as typeof fs.open; syncBuiltinESMExports();
  try { await assert.rejects(runtime.sync(ctx, start.recordId, { expectedConnectionVersion: 2 })); checks++; }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  const completeStage = await coordinator.readYouTubeStage(actor, active.binding, youtubeWorkspaceFamilyId(active.youtube));
  check(commitFault && completeStage.stage?.complete && completeStage.stage.continuation === null, "Actual final batch persisted before promotion fault; provider enumeration is complete");
  await runtime.sync(ctx, start.recordId, { expectedConnectionVersion: 2 });
  equal((await coordinator.readYouTubeStage(actor, active.binding, youtubeWorkspaceFamilyId(active.youtube))).stage, null, "Next explicit sync promotes completed staging before a new enumeration");
  equal((await runtime.comments(ctx, start.recordId)).items[0].triage.notes, "Private note survives publication recovery", "Interrupted promotion never resets private triage");
  const renameBeforeRevocation = fs.rename; let revokedDuringCleanup = false;
  fs.rename = (async (...args: Parameters<typeof fs.rename>) => {
    const result = await renameBeforeRevocation(...args);
    if (/yslot_[a-f0-9]{64}\.json$/u.test(String(args[1]))) {
      const saved = (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === start.recordId);
      if (saved?.active?.status === "connected" && !saved.job && !revokedDuringCleanup) { revokedDuringCleanup = true; fixture.setRole("member"); }
    }
    return result;
  }) as typeof fs.rename; syncBuiltinESMExports();
  try { await assert.rejects(runtime.sync(ctx, start.recordId, { expectedConnectionVersion: 2 }), error => (error as { code?: string }).code === "NATIVE_YOUTUBE_MANAGER"); checks++; }
  finally { fs.rename = renameBeforeRevocation; syncBuiltinESMExports(); fixture.setRole("owner"); }
  check(revokedDuringCleanup && !(await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === start.recordId)?.job, "Actual final job-clear rename precedes fresh role check; no success DTO escapes demotion");
  equal((await runtime.comments(ctx, start.recordId)).items[0].triage.notes, "Private note survives publication recovery", "Post-commit role denial preserves encrypted cache for later rightful access");
  fixture.onCategories(() => { fixture.setRole("member"); });
  await assert.rejects(runtime.comments(ctx, start.recordId), error => (error as { code?: string }).code === "NATIVE_YOUTUBE_MANAGER"); checks++;
  fixture.onCategories(null); fixture.setRole("owner");
  equal((await runtime.comments(ctx, start.recordId)).items[0].triage.notes, "Private note survives publication recovery", "Fresh final membership denial preserves data and permits later rightful access");
  const pending = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
  const slot = await fixture.store.read(ctx.tenantId), record = slot.records.find(row => row.recordId === pending.recordId)!;
  await fixture.store.updateRecord(ctx.tenantId, pending.recordId, { expectedRevision: slot.revision, expectedConnectionVersion: record.connectionVersion, expectedPendingVersion: record.pendingVersion }, { type: "patch_attempt", attemptId: pending.attemptId, attemptVersion: pending.attemptVersion, patch: { phase: "exchanging", authorizationUrl: null } });
  const beforeOrphan = fixture.calls.length, orphan = await runtime.recoverAttempt(ctx, pending.recordId, pending.attemptId, pending.attemptVersion);
  check("errorCode" in orphan && orphan.errorCode === "FRESH_AUTHORIZATION_REQUIRED", "Orphan exchange requires a new one-use authorization"); equal(fixture.calls.length, beforeOrphan, "Orphan recovery cannot exchange a consumed code");
  console.log(JSON.stringify({ ok: true, checks, actualRenameFault: true, actualStores: true, syntheticTransportOnly: true }));
} finally { await fixture.close(); }
