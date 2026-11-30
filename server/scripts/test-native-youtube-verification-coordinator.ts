import assert from "node:assert/strict";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId } from "../src/connectors/google-grant-vault.js";
import { inspectNativeYouTubeVerificationClaim, closeNativeYouTubeVerificationClaim, runNativeYouTubeVerificationBatch, verifyNativeYouTubeVerificationWork } from "../src/connectors/native-youtube-verification-worker.js";
import { runNativeGoogleRegistryMaintenance } from "../src/connectors/native-google-registry-maintenance.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";

// Actual state/OIDC/refresh/native publication, journal/vault/cache/registry and
// worker claims. All provider transports and stable-role data are synthetic.
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; },
  equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const fixture = await nativeYouTubeRuntimeFixture();
try {
  const { runtime, ctx, client, env, options } = fixture;
  const actor = { kind: "human" as const, actorId: ctx.userId, sessionId: ctx.authSessionId };
  async function install(channelId: string) {
    const start = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
    await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0,
      ...fixture.authorize(start, { channelId }) });
    return (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === start.recordId)!;
  }
  const first = await install("UC" + "a".repeat(22)), sibling = await install("UC" + "b".repeat(22)), active = first.active!, paths = runtime.roots.projects[0];
  let humanChecks = 0;
  const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, vault: { root: paths.vault, env, now: options.now }, env, now: options.now,
    registry: { projectId: client.projectId, revision: 1, clientIds: [client.clientId], legacyCoverage: "complete-managed" }, nativeRegistry: { gmailRoot: runtime.roots.attempts },
    youtube: { root: paths.youtube, verifyApprover: async (id, tenant) => { const fresh = await options.loadCurrentApprover(id, tenant); return Boolean(fresh && fresh.userId === id && fresh.tenantId === tenant && ["owner", "admin"].includes(fresh.role)); } },
    authorize: () => { humanChecks++; return true; } });
  const inventoryOptions = { root: runtime.roots.attempts, env, now: options.now, registryProjects: runtime.roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) };
  const workerOptions = { coordinator, clientFor: () => client, loadApprover: options.loadCurrentApprover, providerOptions: options.transport, now: options.now, limit: 1 as const, budgetMs: 5000 };
  const initial = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: first.recordId });
  check(initial.phase === "published" && initial.lastVerifiedAt !== null && initial.verificationDeadlineAt !== null, "Actual published install starts with verified identifier deadline");
  const beforeNotDue = fixture.calls.length; equal((await runNativeYouTubeVerificationBatch(workerOptions)).visited, 0, "Freshly verified connections do not refresh on every tick");
  equal(fixture.calls.length, beforeNotDue, "Not-due maintenance performs no provider operation");
  fixture.advance(7 * 86400_000 + 1000); fixture.setLogin(false); humanChecks = 0;
  // Both records are due. One fair bounded job is processed per call.
  const beforeWorker = fixture.calls.length, report = await runNativeYouTubeVerificationBatch(workerOptions);
  equal([report.visited, report.verified], [1, 1], "One actual published grant is renewed by one bounded worker job");
  equal(humanChecks, 0, "Periodic worker loads/accepts without any borrowed human-session authority");
  equal(fixture.calls.length - beforeWorker, 3, "Actual renewal calls refresh, userinfo and mine only");
  const reportSecond = await runNativeYouTubeVerificationBatch(workerOptions); equal(reportSecond.verified, 1, "A second call progresses the other due channel");
  const renewed = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: first.recordId });
  check(renewed.lastVerifiedAt! > initial.lastVerifiedAt! && renewed.verificationDeadlineAt! > initial.verificationDeadlineAt!, "Successful current source CAS renews authoritative verification deadline");
  const metadata = await coordinator.youtubeMetadata(actor, active.binding);
  equal(metadata.profile?.verifiedAt, new Date(renewed.lastVerifiedAt!).toISOString(), "Fixed encrypted profile update uses the actual fresh channel proof timestamp");
  check(metadata.profile?.title === "Private fixture channel", "Verified profile remains in the indexed encrypted cache");
  fixture.setLogin(true);
  const beforeCached = fixture.calls.length; check((await runtime.list(ctx)).records.every(row => row.readReady), "Published channels remain privately readable after worker credential advancement");
  await runtime.cachedActivity(ctx); await runtime.cachedAnalytics(ctx); equal(fixture.calls.length, beforeCached, "GET remains cache-only after periodic renewal");

  fixture.advance(7 * 86400_000 + 1000);
  const leased = await coordinator.claimYouTubeVerification({ leaseMs: 1000 }); check(Boolean(leased.claim), "Coordinator issues an exact durable published job");
  const scope = inspectNativeYouTubeVerificationClaim(leased.claim, options.now());
  equal([scope.approverId, scope.binding.tenantId, scope.feature], [ctx.userId, ctx.tenantId, "youtube-analytics"], "Job contains only server-selected stable approver/workspace/feature authority");
  const reconstructed = JSON.parse(JSON.stringify(leased.claim)); await assert.rejects(coordinator.loadYouTubeVerificationWork(reconstructed)); checks++;
  closeNativeYouTubeVerificationClaim(leased.claim);
  fixture.advance(3600_000 + 1001);
  check((await runNativeYouTubeVerificationBatch(workerOptions)).verified === 1, "Expired/crashed live capability can be retried through a new durable job");
  equal((await runNativeYouTubeVerificationBatch(workerOptions)).verified, 1, "The second due channel completes its own retry window");

  fixture.advance(7 * 86400_000 + 1000); fixture.setInvalidRefreshChannel(active.youtube.channelId, true);
  const beforeFailure = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: first.recordId });
  const failures = [await runNativeYouTubeVerificationBatch(workerOptions), await runNativeYouTubeVerificationBatch(workerOptions)];
  check(failures.some(value => value.paused === 1), "Invalid refresh records permanent verification loss");
  const lost = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: first.recordId });
  check(lost.verificationLost && lost.verificationDeadlineAt === beforeFailure.verificationDeadlineAt, "Permanent failure disables access without extending original hard deadline");
  await assert.rejects(coordinator.youtubeMetadata(actor, active.binding)); checks++;
  const afterLossCalls = fixture.calls.length, unavailable = await runtime.list(ctx);
  const lostDescriptor = unavailable.records.find(row => row.recordId === first.recordId);
  check(lostDescriptor && !lostDescriptor.readReady && lostDescriptor.channelId === null && lostDescriptor.title === null, "Failed channel metadata is hidden during bounded reconnect grace");
  equal(fixture.calls.length, afterLossCalls, "Failed-cache GET never retries provider in the background");
  fixture.advance(86400_000 + 1000);
  const siblingBindingId = googleGrantBindingId(sibling.active!.binding), callsBeforeCleanup = fixture.calls.length;
  for (let attempt = 0; attempt < 8; attempt++) {
    await coordinator.runGoogleRetirementBatch({ limit: 5, budgetMs: 5000 });
    await runNativeGoogleRegistryMaintenance(coordinator, { ...inventoryOptions, limit: 5, budgetMs: 5000, forceCoverage: true });
  }
  const retiredSlot = await fixture.store.read(ctx.tenantId), retired = retiredSlot.records.find(row => row.recordId === first.recordId), preserved = retiredSlot.records.find(row => row.recordId === sibling.recordId);
  check(!retired?.active && !retired?.attempt?.candidate, "Exact retirement removes both active and completed candidate identifier copies");
  check(preserved?.active && googleGrantBindingId(preserved.active.binding) === siblingBindingId, "Failed channel retirement preserves unrelated active sibling");
  equal(fixture.calls.length, callsBeforeCleanup, "Deadline/grace cleanup is local and never broadly revokes provider grants");
  const unrelated = await install("UC" + "c".repeat(22)); fixture.advance(7 * 86400_000 + 1000);
  const reconnectWork = await coordinator.claimYouTubeVerification(); check(Boolean(reconnectWork.claim), "Surviving due channel admits a new exact worker job");
  const reconnectScope = inspectNativeYouTubeVerificationClaim(reconnectWork.claim, options.now());
  equal(reconnectScope.recordId, sibling.recordId, "Only the due sibling, not the freshly installed unrelated channel, is selected");
  const reconnectSource = await coordinator.loadYouTubeVerificationWork(reconnectWork.claim!);
  let shadowInstalled = false;
  fixture.beforeFetch(async url => { if (url !== "https://oauth2.googleapis.com/token") return; fixture.beforeFetch(null);
    const start = await runtime.start(ctx, { recordId: sibling.recordId, clientKey: client.key, intent: "reconnect", expectedConnectionVersion: 1 });
    await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 1,
      ...fixture.authorize(start, { channelId: sibling.active!.youtube.channelId }) }); shadowInstalled = true;
  });
  const staleRefresh = await verifyNativeYouTubeVerificationWork(reconnectWork.claim!, reconnectSource, client, { ...options.transport, now: options.now });
  await assert.rejects(coordinator.acceptYouTubeVerification(reconnectWork.claim!, staleRefresh)); checks++;
  const reconnected = (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === sibling.recordId)!;
  check(shadowInstalled && reconnected.connectionVersion === 2 && reconnected.active && googleGrantBindingId(reconnected.active.binding) !== siblingBindingId,
    "Real shadow reconnect wins while the earlier worker result cannot overwrite its new grant");
  fixture.advance(7 * 86400_000 + 1000);
  // The unrelated channel is older/due first. Verify it once to select the
  // reconnected sibling for the next exact unlink race.
  const olderRenewal = await runNativeYouTubeVerificationBatch(workerOptions);
  equal(olderRenewal, { visited: 1, verified: 1, paused: 0, unavailable: 0, waiting: 1 }, "The older unrelated due channel is renewed before the unlink-race claim");
  const unlinkWork = await coordinator.claimYouTubeVerification(); check(Boolean(unlinkWork.claim), "Reconnected published grant later admits a fresh verification job");
  const unlinkScope = inspectNativeYouTubeVerificationClaim(unlinkWork.claim, options.now()); equal(unlinkScope.recordId, sibling.recordId, "Unlink race is bound to the intended record only");
  const unlinkSource = await coordinator.loadYouTubeVerificationWork(unlinkWork.claim!);
  fixture.beforeFetch(async url => { if (url !== "https://oauth2.googleapis.com/token") return; fixture.beforeFetch(null); await runtime.disconnect(ctx, sibling.recordId, { expectedConnectionVersion: 2 }); });
  const unlinkedRefresh = await verifyNativeYouTubeVerificationWork(unlinkWork.claim!, unlinkSource, client, { ...options.transport, now: options.now });
  await assert.rejects(coordinator.acceptYouTubeVerification(unlinkWork.claim!, unlinkedRefresh)); checks++;
  const afterUnlink = await fixture.store.read(ctx.tenantId);
  check(!afterUnlink.records.find(row => row.recordId === sibling.recordId)?.active && afterUnlink.records.find(row => row.recordId === unrelated.recordId)?.active,
    "Actual unlink rejects in-flight verification while preserving the unrelated channel");
  console.log(`Native YouTube verification coordinator: ${checks} composed checks passed; actual encrypted stores and synthetic provider only.`);
} finally { await fixture.close(); }
