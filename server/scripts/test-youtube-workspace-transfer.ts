import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { withGoogleProjectGate, issueGoogleGrantCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { activateYouTubeWorkspaceCache, readYouTubeWorkspaceCache, stageYouTubeWorkspaceComments, commitYouTubeWorkspaceComments,
  patchYouTubeWorkspaceTriage, updateYouTubeWorkspaceProfile, writeYouTubeWorkspaceAnalytics, inspectYouTubeWorkspaceTransfer, transferYouTubeWorkspaceCache,
  youtubeWorkspaceFamilyId, youtubeWorkspaceCachePath, type YouTubeWorkspaceBinding, type YouTubeWorkspaceCacheOptions, type YouTubeWorkspaceComment,
  type YouTubeWorkspaceTransferOptions } from "../src/connectors/youtube-workspace-cache.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-transfer-")), root = join(temporary, "cache"), gateRoot = join(temporary, "gate"), projectId = "fixture-transfer", groupId = "ggr_" + "a".repeat(64),
  source: YouTubeWorkspaceBinding = { tenantId: "client-chicagoshots", connectionId: "ggb_" + "b".repeat(40), principalId: "fixture-principal", channelId: "UC" + "c".repeat(22), revision: "1" },
  destination = { ...source, connectionId: "ggb_" + "d".repeat(40) }, sourceEpoch = "fixture_source_epoch_12345", destinationEpoch = "fixture_destination_epoch_12345";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-transfer-private-master-not-production-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-transfer-key" };
let clock = Date.parse("2026-11-29T12:00:00Z"), allowed = true, checks = 0;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const rejected = async (work: Promise<unknown>, code: string) => { await assert.rejects(work, (error: any) => error.code === code); checks++; };
async function gate<T>(work: (options: YouTubeWorkspaceTransferOptions) => Promise<T>, selectedDestination = destination) {
  return withGoogleProjectGate({ root: gateRoot, projectId }, live => {
    const options = (binding: YouTubeWorkspaceBinding): YouTubeWorkspaceCacheOptions => ({ root, gateRoot, projectId, groupId, groupEpoch: 1, actorId: "fixture-owner", env, now: () => clock,
      capability: issueGoogleGrantCapability(live, { groupId, epoch: 1, operation: "cache", resourceId: youtubeWorkspaceFamilyId(binding), storageRoot: root }),
      authorize: request => { if (!allowed) throw new Error("Synthetic revoked role"); return { ...request, authorityRevision: "fixture-fresh-role" }; } });
    return work({ source: options(source), destination: options(selectedDestination) });
  });
}
const stamp = () => new Date(clock).toISOString(), comment: YouTubeWorkspaceComment = { id: "fixture_comment", sourceId: `youtube:${source.channelId}:fixture_comment`, channelId: source.channelId,
  threadId: "fixture_thread", videoId: "abcdefghijk", parentId: null, kind: "comment", body: "PRIVATE_FIXTURE_COMMENT", bodyTruncated: false, author: "Fixture author",
  authorChannelId: null, publishedAt: "2026-11-28T12:00:00Z", updatedAt: "2026-11-28T12:00:00Z", likeCount: 0, sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk&lc=fixture_comment" };
let oldRevision = 1;
try {
  await gate(async options => {
    await activateYouTubeWorkspaceCache(source, { epoch: sourceEpoch, expectedRevision: 0 }, options.source);
    await activateYouTubeWorkspaceCache(destination, { epoch: destinationEpoch, expectedRevision: 0 }, options.destination);
    oldRevision = (await updateYouTubeWorkspaceProfile(source, { epoch: sourceEpoch, expectedRevision: oldRevision, profile: { channelId: source.channelId, title: "Verified channel", description: "Fixture", verifiedAt: stamp() } }, options.source)).revision;
    oldRevision = (await stageYouTubeWorkspaceComments(source, { epoch: sourceEpoch, expectedRevision: oldRevision, syncId: "fixture_transfer_sync_1", batchId: "fixture_transfer_batch_1", windowStart: "2026-11-01T00:00:00Z", observedAt: stamp(), items: [comment], continuation: null, complete: true }, options.source)).revision;
    oldRevision = (await commitYouTubeWorkspaceComments(source, { epoch: sourceEpoch, expectedRevision: oldRevision, syncId: "fixture_transfer_sync_1" }, options.source)).revision;
    oldRevision = (await patchYouTubeWorkspaceTriage(source, { epoch: sourceEpoch, expectedRevision: oldRevision, itemId: comment.id, expectedItemVersion: 1, patch: { status: "open", categoryId: "questions", notes: "PRIVATE_FIXTURE_TRIAGE" } }, options.source)).revision;
    oldRevision = (await writeYouTubeWorkspaceAnalytics(source, { epoch: sourceEpoch, expectedRevision: oldRevision, channelId: source.channelId, observedAt: stamp(), period: { startDate: "2026-11-28", endDate: "2026-11-28", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-28", metrics: { views: 0, estimatedMinutesWatched: 0, likes: 0, comments: 0, shares: 0, subscribersGained: 0, subscribersLost: 0 } }] }, options.source)).revision;
    oldRevision = (await stageYouTubeWorkspaceComments(source, { epoch: sourceEpoch, expectedRevision: oldRevision, syncId: "fixture_transfer_sync_2", batchId: "fixture_transfer_batch_2", windowStart: "2026-11-01T00:00:00Z", observedAt: stamp(), items: [{ ...comment, id: "partial_comment", sourceId: `youtube:${source.channelId}:partial_comment`, sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk&lc=partial_comment", body: "PRIVATE_PARTIAL_BODY" }], continuation: { privateCursor: "DO_NOT_TRANSFER" }, complete: false }, options.source)).revision;
  });
  const from = { binding: source, epoch: sourceEpoch, expectedRevision: oldRevision }, to = { binding: destination, epoch: destinationEpoch, expectedRevision: 1 },
    sourcePath = youtubeWorkspaceCachePath(source, root), destinationPath = youtubeWorkspaceCachePath(destination, root), beforeSource = await readFile(sourcePath), beforeDestination = await readFile(destinationPath);
  let plan: Awaited<ReturnType<typeof inspectYouTubeWorkspaceTransfer>>, deadOptions: YouTubeWorkspaceTransferOptions | undefined;
  await gate(async options => { deadOptions = options; plan = await inspectYouTubeWorkspaceTransfer(from, to, options);
    equal([plan.comments, plan.dailyRows, plan.sourceRevision, plan.destinationRevision], [1, 1, oldRevision, 1], "Read-only plan contains only digest/revisions/counts");
    check(!JSON.stringify(plan).includes("PRIVATE") && !JSON.stringify(plan).includes("DO_NOT_TRANSFER"), "Transfer intent metadata contains no bodies, notes or provider cursor"); });
  equal(await readFile(sourcePath), beforeSource, "Planning preserves original encrypted cache"); equal(await readFile(destinationPath), beforeDestination, "Planning does not write destination");
  await rejected(inspectYouTubeWorkspaceTransfer(from, to, deadOptions!), "YOUTUBE_CACHE_AUTHORITY");
  await gate(async options => {
    await rejected(inspectYouTubeWorkspaceTransfer({ ...from, expectedRevision: oldRevision - 1 }, to, options), "YOUTUBE_CACHE_CONFLICT");
    await rejected(inspectYouTubeWorkspaceTransfer(from, { ...to, binding: { ...destination, tenantId: "gridiron-queens" } }, options), "YOUTUBE_CACHE_INPUT");
    await rejected(inspectYouTubeWorkspaceTransfer(from, { ...to, binding: { ...destination, principalId: "another-principal" } }, options), "YOUTUBE_CACHE_INPUT");
    await rejected(inspectYouTubeWorkspaceTransfer(from, { ...to, binding: { ...destination, channelId: "UC" + "e".repeat(22) } }, options), "YOUTUBE_CACHE_INPUT");
    allowed = false; await rejected(inspectYouTubeWorkspaceTransfer(from, to, options), "YOUTUBE_CACHE_AUTHORITY"); allowed = true;
    await rejected(transferYouTubeWorkspaceCache(from, to, { expectedTransferDigest: "0".repeat(64) }, options), "YOUTUBE_CACHE_CONFLICT");
  });
  equal(await readFile(destinationPath), beforeDestination, "Rejected plans and authority never alter target bytes");
  await gate(async options => {
    let reachedPending = false;
    try {
      await rejected(transferYouTubeWorkspaceCache(from, to, { expectedTransferDigest: plan!.transferDigest }, { ...options, destination: { ...options.destination, authorize: async request => {
        const permission = await options.destination.authorize(request);
        try { await access(destinationPath + ".pending"); reachedPending = true; allowed = false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        return permission;
      } } }), "YOUTUBE_CACHE_AUTHORITY");
    } finally { allowed = true; }
    check(reachedPending, "Source revocation is injected after the actual encrypted pending write");
    equal(await readFile(destinationPath), beforeDestination, "Lost source permission after fsync prevents destination publication");
    await assert.rejects(access(destinationPath + ".pending"), (error: any) => error.code === "ENOENT"); checks++;
  });
  clock += 60_000;
  await gate(async options => {
    const old = await readYouTubeWorkspaceCache(source, sourceEpoch, options.source), result = await transferYouTubeWorkspaceCache(from, to, { expectedTransferDigest: plan!.transferDigest }, options), copied = await readYouTubeWorkspaceCache(destination, destinationEpoch, options.destination);
    equal(result.revision, 2, "Accepted plan advances the new cache once"); equal(copied.comments, old.comments, "Committed comments, triage and exact observation/expiry times survive reconnect");
    equal(copied.analytics, old.analytics, "Daily measured zero and original Pacific-date rows survive reconnect"); equal(copied.profile, old.profile, "Verified profile keeps its original provider verification and expiry");
    equal([copied.stagePending, copied.stagedItems], [false, 0], "Partial stage and provider continuation never migrate");
    const after = await readFile(destinationPath); equal((await transferYouTubeWorkspaceCache(from, to, { expectedTransferDigest: plan!.transferDigest }, options)).revision, 2, "Lost-response retry acknowledges exact committed +1 destination");
    equal(await readFile(destinationPath), after, "Retry neither rewrites data nor extends retention");
    await rejected(inspectYouTubeWorkspaceTransfer(from, { ...to, expectedRevision: 2 }, options), "YOUTUBE_CACHE_CONFLICT");
  });
  equal(await readFile(sourcePath), beforeSource, "Successful migration never modifies the old connection cache");
  const inboxDestination = { ...destination, connectionId: "ggb_" + "e".repeat(40) }, inboxEpoch = "fixture_inbox_only_epoch_12345", inboxTo = { binding: inboxDestination, epoch: inboxEpoch, expectedRevision: 1 };
  await gate(async options => {
    await activateYouTubeWorkspaceCache(inboxDestination, { epoch: inboxEpoch, expectedRevision: 0 }, options.destination);
    const inboxOptions = { ...options, includeAnalytics: false }, inboxPlan = await inspectYouTubeWorkspaceTransfer(from, inboxTo, inboxOptions);
    equal([inboxPlan.comments, inboxPlan.dailyRows], [1, 0], "Inbox-only replacement plan excludes analytics observations");
    await rejected(transferYouTubeWorkspaceCache(from, inboxTo, { expectedTransferDigest: inboxPlan.transferDigest }, options), "YOUTUBE_CACHE_CONFLICT");
    const transferred = await transferYouTubeWorkspaceCache(from, inboxTo, { expectedTransferDigest: inboxPlan.transferDigest }, inboxOptions), copied = await readYouTubeWorkspaceCache(inboxDestination, inboxEpoch, options.destination);
    equal([transferred.dailyRows, copied.analytics.length, copied.analyticsCoverage], [0, 0, null], "Inbox-only accepted transfer retains no hidden analytics rows or coverage");
    equal([copied.comments.length, copied.comments[0].triage.notes, copied.profile?.title], [1, "PRIVATE_FIXTURE_TRIAGE", "Verified channel"], "Feature reduction preserves committed comments, notes and profile");
    equal((await transferYouTubeWorkspaceCache(from, inboxTo, { expectedTransferDigest: inboxPlan.transferDigest }, inboxOptions)).revision, 2, "Inbox-only transfer has the same exact lost-response receipt semantics");
  }, inboxDestination);
  equal(await readFile(sourcePath), beforeSource, "Feature reduction never mutates the original cache before supersession");
  clock += 29 * 86400_000;
  await gate(async options => { const expired = await readYouTubeWorkspaceCache(destination, destinationEpoch, options.destination); equal([expired.comments.length, expired.analytics.length, expired.profile, expired.commentsCoverage, expired.analyticsCoverage], [0, 0, null, null, null], "Reconnect never renews expired provider observations or coverage"); });
  console.log(`YouTube workspace transfer: ${checks} synthetic checks passed; no provider calls.`);
} finally { const target = resolve(temporary); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("pf-youtube-transfer-")); await rm(target, { recursive: true, force: true }); }
