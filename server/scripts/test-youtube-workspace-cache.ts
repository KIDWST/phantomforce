import assert from "node:assert/strict";
import { createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withGoogleProjectGate, issueGoogleGrantCapability, type GoogleGrantGateCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { activateYouTubeWorkspaceCache, readYouTubeWorkspaceCache, readYouTubeWorkspaceStage, stageYouTubeWorkspaceComments,
  commitYouTubeWorkspaceComments, abandonYouTubeWorkspaceStage, patchYouTubeWorkspaceTriage, writeYouTubeWorkspaceAnalytics,
  updateYouTubeWorkspaceProfile, expireYouTubeWorkspaceData, purgeYouTubeWorkspaceCache, inspectYouTubeWorkspaceCache, readYouTubeWorkspaceMetadata, youtubeWorkspaceFamilyId,
  youtubeWorkspaceCachePath, type YouTubeWorkspaceBinding, type YouTubeWorkspaceCacheOptions, type YouTubeWorkspaceComment, type YouTubeWorkspaceDailyMetrics } from "../src/connectors/youtube-workspace-cache.js";

let checks = 0; const equal = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
const ok = (value: unknown) => { assert.ok(value); checks++; };
async function rejected(promise: Promise<unknown>, code?: string) { await assert.rejects(promise, error => !code || (error as { code?: string }).code === code); checks++; }
const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-cache-fixture-")), root = join(temporary, "youtube"), gateRoot = join(temporary, "lifecycle");
const binding: YouTubeWorkspaceBinding = { tenantId: "client-chicagoshots", connectionId: "ggb_" + "a".repeat(40), principalId: "fixture-google-subject", channelId: "UC" + "a".repeat(22), revision: "1" };
const other = { ...binding, tenantId: "gridiron-queens" }, epoch = "fixture_resource_epoch_12345", projectId = "fixture-google-project", groupId = "ggr_" + "b".repeat(64);
const secret = "fixture-youtube-cache-master-private-not-production-0123456789", keyId = "fixture-key";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: keyId };
let at = Date.parse("2026-11-29T12:00:00Z"), allowed = true, admits = 0, revokeAt = 0;
const family = youtubeWorkspaceFamilyId(binding), path = youtubeWorkspaceCachePath(binding, root), iso = () => new Date(at).toISOString();
async function gate<T>(work: (options: YouTubeWorkspaceCacheOptions) => Promise<T>, mode: "cache" | "purge" = "cache", selected = binding) {
  return withGoogleProjectGate({ root: gateRoot, projectId }, async live => work({ root, projectId, groupId, groupEpoch: 1, gateRoot, actorId: "fixture-owner",
    capability: issueGoogleGrantCapability(live, { groupId, epoch: 1, operation: mode, resourceId: youtubeWorkspaceFamilyId(selected), storageRoot: root }), env, now: () => at,
    authorize: async request => { admits++; if (!allowed || revokeAt && admits >= revokeAt) return false as unknown as { authorityRevision: string } & typeof request; return { ...request, authorityRevision: "fixture-current-role-v1" }; } }));
}
const top: YouTubeWorkspaceComment = { id: "comment_top", sourceId: `youtube:${binding.channelId}:comment_top`, channelId: binding.channelId, threadId: "thread_1", videoId: "abcdefghijk", parentId: null, kind: "comment",
  body: "PRIVATE_FIXTURE_COMMENT <script>never HTML</script>", bodyTruncated: false, author: "PRIVATE_FIXTURE_AUTHOR", authorChannelId: "UC" + "c".repeat(22), publishedAt: "2026-11-25T12:00:00.000Z", updatedAt: "2026-11-25T12:00:00.000Z", likeCount: 0, sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk&lc=comment_top" };
const reply: YouTubeWorkspaceComment = { ...top, id: "comment_reply", sourceId: `youtube:${binding.channelId}:comment_reply`, kind: "reply", parentId: top.id, body: "PRIVATE_FIXTURE_REPLY", sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk&lc=comment_reply" };
const windowStart = "2026-11-01T00:00:00.000Z", continuation = { opaquePage: "PRIVATE_PROVIDER_CURSOR", revision: "1" };
const metric: YouTubeWorkspaceDailyMetrics = { views: 0, estimatedMinutesWatched: 0, likes: 0, comments: 0, shares: 0, subscribersGained: 0, subscribersLost: 0 };
async function plain() {
  const sealed = JSON.parse(await readFile(path, "utf8")), key = createHash("sha256").update("phantomforce:youtube-workspace-cache:v1\0").update(secret).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.youtube-workspace-cache", 1, projectId, groupId, family, sealed.revision, keyId]))); decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8"));
}
try {
  equal(youtubeWorkspaceFamilyId(binding).length, 64); equal(youtubeWorkspaceFamilyId({ ...binding, revision: "2" }), family);
  ok(youtubeWorkspaceFamilyId(other) !== family);
  let dead: GoogleGrantGateCapability | undefined;
  await gate(async options => { dead = options.capability; equal((await activateYouTubeWorkspaceCache(binding, { epoch, expectedRevision: 0 }, options)).revision, 1); });
  await rejected(readYouTubeWorkspaceCache(binding, epoch, { root, projectId, groupId, groupEpoch: 1, gateRoot, actorId: "fixture-owner", capability: dead!, env, now: () => at, authorize: async request => ({ ...request, authorityRevision: "fixture" }) }), "YOUTUBE_CACHE_AUTHORITY");
  await gate(async options => { const empty = await readYouTubeWorkspaceCache(binding, epoch, options); equal([empty.revision, empty.comments.length, empty.analytics.length, empty.commentsCoverage, empty.analyticsCoverage], [1, 0, 0, null, null]); });
  await gate(options => rejected(readYouTubeWorkspaceCache(other, epoch, options), "YOUTUBE_CACHE_AUTHORITY"));
  allowed = false; await gate(options => rejected(stageYouTubeWorkspaceComments(binding, { epoch, expectedRevision: 1, syncId: "fixture_sync_id_123456", batchId: "fixture_batch_id_12345", windowStart, observedAt: iso(), items: [top], continuation, complete: false }, options), "YOUTUBE_CACHE_AUTHORITY")); allowed = true;
  let revision = 1;
  await gate(async options => {
    revision = (await stageYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_id_123456", batchId: "fixture_batch_id_12345", windowStart, observedAt: iso(), items: [top], continuation, complete: false }, options)).revision;
    const read = await readYouTubeWorkspaceCache(binding, epoch, options); equal([read.comments.length, read.stagePending, read.stagedItems], [0, true, 1]); ok(!JSON.stringify(read).includes("PRIVATE_PROVIDER_CURSOR")); ok(!JSON.stringify(read).includes("PRIVATE_FIXTURE_COMMENT"));
    equal((await readYouTubeWorkspaceStage(binding, epoch, options)).stage?.continuation, continuation);
    const stageClock = at; let stageChecks = 0;
    equal((await readYouTubeWorkspaceStage(binding, epoch, { ...options, authorize: async request => { if (++stageChecks === 2) at += 24 * 3600_000; return { ...request, authorityRevision: "fixture" }; } })).stage, null); at = stageClock;
    await rejected(commitYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_id_123456" }, options), "YOUTUBE_CACHE_CONFLICT");
    equal((await readYouTubeWorkspaceCache(binding, epoch, options)).revision, revision);
    revision = (await stageYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_id_123456", batchId: "fixture_batch_id_23456", windowStart, observedAt: iso(), items: [reply], continuation: null, complete: true }, options)).revision;
    revision = (await commitYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_id_123456" }, options)).revision;
    const committed = await readYouTubeWorkspaceCache(binding, epoch, options); equal(committed.comments.length, 2); equal(committed.comments[0].comment.likeCount, 0); equal(committed.comments[1].threadPublishedAt, top.publishedAt); equal(committed.commentsCoverage?.olderThreadsRefreshed, false);
    const metadata = await readYouTubeWorkspaceMetadata(binding, epoch, options); equal(metadata.commentCount, 2); ok(!JSON.stringify(metadata).includes(top.body)); ok(!JSON.stringify(metadata).includes("PRIVATE_PROVIDER_CURSOR")); ok(!Object.hasOwn(metadata, "comments"));
    revision = (await patchYouTubeWorkspaceTriage(binding, { epoch, expectedRevision: revision, itemId: top.id, expectedItemVersion: 1, patch: { notes: "PRIVATE_FIXTURE_TRIAGE", categoryId: "concerns" } }, options)).revision;
    await rejected(patchYouTubeWorkspaceTriage(binding, { epoch, expectedRevision: revision - 1, itemId: top.id, expectedItemVersion: 1, patch: { notes: "stale" } }, options), "YOUTUBE_CACHE_CONFLICT");
    equal((await readYouTubeWorkspaceCache(binding, epoch, options)).comments[0].triage.notes, "PRIVATE_FIXTURE_TRIAGE");
  });
  const encrypted = await readFile(path, "utf8"); for (const text of [top.body, top.author, reply.body, "PRIVATE_PROVIDER_CURSOR", "PRIVATE_FIXTURE_TRIAGE", binding.channelId, binding.principalId]) ok(!encrypted.includes(text));
  await gate(async options => {
    const expected = revision, updates = await Promise.allSettled(["first", "second"].map(notes => patchYouTubeWorkspaceTriage(binding, { epoch, expectedRevision: expected, itemId: top.id, expectedItemVersion: 2, patch: { notes } }, options)));
    equal(updates.filter(row => row.status === "fulfilled").length, 1); equal(updates.filter(row => row.status === "rejected").length, 1); revision = (await readYouTubeWorkspaceCache(binding, epoch, options)).revision;
    // Re-fetch preserves user triage, drops a deleted reply inside the covered
    // window and never promotes a partial snapshot.
    revision = (await stageYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_second_12", batchId: "fixture_batch_second_12", windowStart, observedAt: iso(), items: [{ ...top, likeCount: 4 }], continuation: null, complete: true }, options)).revision;
    revision = (await commitYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_second_12" }, options)).revision;
    const read = await readYouTubeWorkspaceCache(binding, epoch, options); equal(read.comments.length, 1); equal(read.comments[0].comment.likeCount, 4); equal(read.comments[0].triage.categoryId, "concerns"); equal(read.comments[0].triage.notes, "first");
    revision = (await writeYouTubeWorkspaceAnalytics(binding, { epoch, expectedRevision: revision, channelId: binding.channelId, observedAt: iso(), period: { startDate: "2026-11-25", endDate: "2026-11-27", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-25", metrics: metric }, { date: "2026-11-27", metrics: { ...metric, views: 4 } }] }, options)).revision;
    let report = await readYouTubeWorkspaceCache(binding, epoch, options); equal(report.analytics.map(row => [row.date, row.metrics.views]), [["2026-11-25", 0], ["2026-11-27", 4]]); equal(report.analyticsCoverage?.missingDays, "unavailable_not_zero");
    revision = (await writeYouTubeWorkspaceAnalytics(binding, { epoch, expectedRevision: revision, channelId: binding.channelId, observedAt: iso(), period: { startDate: "2026-11-25", endDate: "2026-11-27", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-27", metrics: { ...metric, views: 5 } }] }, options)).revision;
    report = await readYouTubeWorkspaceCache(binding, epoch, options); equal(report.analytics.map(row => row.date), ["2026-11-27"]);
    await rejected(writeYouTubeWorkspaceAnalytics(binding, { epoch, expectedRevision: revision, channelId: binding.channelId, observedAt: iso(), period: { startDate: "2026-11-25", endDate: "2026-11-27", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-27", metrics: { ...metric, views: -1 } }] }, options), "YOUTUBE_CACHE_INPUT");
    revision = (await updateYouTubeWorkspaceProfile(binding, { epoch, expectedRevision: revision, profile: { channelId: binding.channelId, title: "PRIVATE_FIXTURE_CHANNEL", description: "Channel description", verifiedAt: iso() } }, options)).revision;
  });
  // An authorization revoked during the final async boundary returns no body.
  admits = 0; revokeAt = 2; await gate(options => rejected(readYouTubeWorkspaceCache(binding, epoch, options), "YOUTUBE_CACHE_AUTHORITY")); revokeAt = 0;
  await gate(async options => {
    const saved = at; let requests = 0;
    const expired = await readYouTubeWorkspaceCache(binding, epoch, { ...options, authorize: async request => { if (++requests === 2) at += 29 * 86400_000; return { ...request, authorityRevision: "fixture" }; } });
    equal([expired.comments.length, expired.analytics.length, expired.profile], [0, 0, null]); at = saved;
    const before = await readFile(path); let writes = 0;
    await rejected(patchYouTubeWorkspaceTriage(binding, { epoch, expectedRevision: revision, itemId: top.id, expectedItemVersion: 4, patch: { notes: "not-published" } }, {
      ...options, authorize: async request => { if (++writes === 3) throw new Error("Synthetic revocation after fsync"); return { ...request, authorityRevision: "fixture" }; },
    }), "YOUTUBE_CACHE_AUTHORITY"); equal(await readFile(path), before);
  });
  // An operation deliberately not awaited by its parent cannot publish after
  // the parent gate is gone, even when its encrypted temporary file was fsynced.
  let entered!: () => void, release!: () => void, pending!: Promise<unknown>;
  const reached = new Promise<void>(resolve => { entered = resolve; }), resumed = new Promise<void>(resolve => { release = resolve; });
  await gate(async options => {
    let requests = 0;
    pending = patchYouTubeWorkspaceTriage(binding, { epoch, expectedRevision: revision, itemId: top.id, expectedItemVersion: 4, patch: { notes: "expired-parent" } }, {
      ...options, authorize: async request => { if (++requests === 3) { entered(); await resumed; } return { ...request, authorityRevision: "fixture" }; },
    }); void pending.catch(() => undefined); await reached;
  });
  release(); await rejected(pending, "YOUTUBE_CACHE_AUTHORITY"); await gate(async options => { equal((await readYouTubeWorkspaceCache(binding, epoch, options)).revision, revision); });
  await gate(async options => { const before = await readFile(path); await rejected(readYouTubeWorkspaceCache(binding, epoch, { ...options, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: "different-fixture-key-private-012345678901234567890" } }), "YOUTUBE_CACHE_UNAVAILABLE"); equal(await readFile(path), before); });
  await gate(async options => {
    revision = (await stageYouTubeWorkspaceComments(binding, { epoch, expectedRevision: revision, syncId: "fixture_sync_expire_12", batchId: "fixture_batch_expire_12", windowStart, observedAt: iso(), items: [], continuation, complete: false }, options)).revision;
    at += 24 * 3600_000 + 1; equal((await readYouTubeWorkspaceCache(binding, epoch, options)).stagePending, false); equal((await readYouTubeWorkspaceStage(binding, epoch, options)).stage, null);
    revision = (await abandonYouTubeWorkspaceStage(binding, { epoch, expectedRevision: revision }, options)).revision;
    at += 29 * 86400_000; const rawBefore = await readFile(path), expired = await readYouTubeWorkspaceCache(binding, epoch, options); equal([expired.comments.length, expired.analytics.length, expired.profile, expired.commentsCoverage, expired.analyticsCoverage], [0, 0, null, null, null]); equal(await readFile(path), rawBefore);
    const sweep = await expireYouTubeWorkspaceData(binding, { epoch, expectedRevision: revision }, options); revision = sweep.revision; ok(sweep.removed >= 3); const cleared = await plain(); equal([cleared.comments.length, cleared.analytics.length, cleared.profile, cleared.stage], [0, 0, null, null]);
    equal((await inspectYouTubeWorkspaceCache(binding, epoch, options)).revision, revision);
  });
  const good = await readFile(path); await writeFile(path, "synthetic-corrupt-ciphertext"); await gate(options => rejected(readYouTubeWorkspaceCache(binding, epoch, options), "YOUTUBE_CACHE_UNAVAILABLE")); equal(await readFile(path, "utf8"), "synthetic-corrupt-ciphertext"); await writeFile(path, good);
  await gate(options => rejected(purgeYouTubeWorkspaceCache(binding, { epoch, expectedRevision: revision }, options), "YOUTUBE_CACHE_AUTHORITY"));
  await gate(async options => { const expected = revision, purged = await purgeYouTubeWorkspaceCache(binding, { epoch, expectedRevision: expected }, options); revision = purged.revision; equal(purged.purged, true); const cleared = await plain(); equal([cleared.binding, cleared.comments.length, cleared.analytics.length, cleared.profile, cleared.stage], [null, 0, 0, null, null]); equal((await purgeYouTubeWorkspaceCache(binding, { epoch, expectedRevision: expected }, options)).revision, revision); }, "purge");
  await gate(async options => { equal((await inspectYouTubeWorkspaceCache(binding, epoch, options)).state, "purged"); });
  await gate(async options => {
    const rebound = { ...binding, revision: "3" }, nextEpoch = "fixture_resource_new_epoch_12345";
    await rejected(activateYouTubeWorkspaceCache(binding, { epoch, expectedRevision: revision }, options), "YOUTUBE_CACHE_CONFLICT");
    await rejected(activateYouTubeWorkspaceCache(binding, { epoch: nextEpoch, expectedRevision: revision }, options), "YOUTUBE_CACHE_CONFLICT");
    await rejected(activateYouTubeWorkspaceCache(rebound, { epoch, expectedRevision: revision }, options), "YOUTUBE_CACHE_CONFLICT");
    revision = (await activateYouTubeWorkspaceCache(rebound, { epoch: nextEpoch, expectedRevision: revision }, options)).revision;
    const offsetTop = { ...top, publishedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" };
    revision = (await stageYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_initial_1", batchId: "fixture_offsets_batch_1", windowStart: "2026-10-30T00:00:00Z", observedAt: iso(), items: [offsetTop], continuation: null, complete: true }, options)).revision;
    revision = (await commitYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_initial_1" }, options)).revision;
    revision = (await stageYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_empty_1", batchId: "fixture_offsets_batch_2", windowStart: "2026-10-31T23:30:00-01:00", observedAt: iso(), items: [], continuation: null, complete: true }, options)).revision;
    revision = (await commitYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_empty_1" }, options)).revision;
    equal((await readYouTubeWorkspaceCache(rebound, nextEpoch, options)).comments.length, 1);
    revision = (await stageYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_outside_1", batchId: "fixture_offsets_batch_3", windowStart: "2026-10-31T23:30:00-01:00", observedAt: iso(), items: [offsetTop], continuation: null, complete: true }, options)).revision;
    await rejected(commitYouTubeWorkspaceComments(rebound, { epoch: nextEpoch, expectedRevision: revision, syncId: "fixture_offsets_outside_1" }, options), "YOUTUBE_CACHE_INPUT");
    equal((await readYouTubeWorkspaceCache(rebound, nextEpoch, options)).comments.length, 1);
  });
  console.log(JSON.stringify({ ok: true, checks, actualEncryptedStoresAndLiveGates: true, syntheticDataOnly: true, providerCalls: 0 }));
} finally { assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + "\\") || resolve(temporary).startsWith(resolve(tmpdir()) + "/")); await rm(temporary, { recursive: true, force: true }); }
