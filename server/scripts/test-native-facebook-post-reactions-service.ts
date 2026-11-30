/** Actual encrypted custody and fixed synthetic provider. No live accounts. */
import assert from "node:assert/strict";
import { createHash, createDecipheriv } from "node:crypto";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";
import { createNativeFacebookPagesService } from "../src/connectors/native-facebook-pages-service.js";
let checks = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const equal = (a: unknown, b: unknown, label: string) => { assert.deepEqual(a, b, label); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code); checks++; }
const root = await mkdtemp(join(tmpdir(), "pf-post-reactions-service-")), f = nativeFacebookPagesFixture(join(root, "apps"));
async function snapshot() { const path = join(f.options.root, (await readdir(f.options.root)).find(name => /^meta_app_[a-f0-9]{64}\.json$/u.test(name))!), bytes = await readFile(path), sealed = JSON.parse(bytes.toString("utf8")), key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(f.encryption.secret).digest(), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, sealed.revision, f.encryption.keyId]))); decipher.setAuthTag(Buffer.from(sealed.tag, "hex")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]).toString("utf8")); }
try {
  await f.configure(); const installed = await f.connect(), id = installed.record.recordId, version = 1;
  await f.service.sync(f.actor, id, { expectedConnectionVersion: version });
  const originalComments = await f.service.items(f.actor, id, { expectedConnectionVersion: version }), originalMetrics = await f.service.analytics(f.actor, id, { expectedConnectionVersion: version });
  const before = f.calls; equal((await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts, [], "Empty reaction GET has no invented snapshots"); equal(f.calls, before, "Saved reaction GET makes no provider request");
  f.hook = path => { if (/^\/v27\.0\/555_[0-9]+$/u.test(path)) f.now++; };
  f.reactionTotal = 0; f.reactionLikes = 8; const receipt = await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version });
  check(!("posts" in receipt) && !receipt.coverage.completePageHistory, "Mutation receipt has no count bodies or complete-history claim");
  let saved = await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version }), post = saved.posts[0]!;
  equal(post.totalReactions.value, 0, "A measured zero remains a measured zero"); equal(post.likesIncludingCare.value, 8, "Independent LIKE measurements are not constrained by an older total");
  check(Date.parse(post.likesIncludingCare.observedAt!) > Date.parse(post.totalReactions.observedAt!), "Each actual field has its own observation time");
  equal(Date.parse(post.totalReactions.expiresAt!) - Date.parse(post.totalReactions.observedAt!), 29 * 86400_000, "Count retention starts at the actual count observation");
  equal((await f.service.items(f.actor, id, { expectedConnectionVersion: version })).items, originalComments.items, "Reaction reads do not replace committed comments or private triage");
  equal((await f.service.analytics(f.actor, id, { expectedConnectionVersion: version })).metrics, originalMetrics.metrics, "Reaction reads do not replace independent Insights rows");
  const throttleStart = f.requests.length; f.mode = "comments-throttle"; await rejects(f.service.sync(f.actor, id, { expectedConnectionVersion: version }), "META_CAPACITY");
  const throttledRequests = f.requests.slice(throttleStart), throttleAt = throttledRequests.findIndex(request => request.path.endsWith("/comments")); check(throttleAt >= 0 && throttleAt === throttledRequests.length - 1, "Actual Graph429/code4 stops the whole feature job before any later Insights or subscription transport");
  equal((await f.service.items(f.actor, id, { expectedConnectionVersion: version })).items, originalComments.items, "A throttled feature job preserves prior comments"); equal((await f.service.analytics(f.actor, id, { expectedConnectionVersion: version })).metrics, originalMetrics.metrics, "A throttled feature job preserves prior metrics");
  f.mode = "normal";
  const retained = structuredClone(post), frameBatch = await f.service.cachedPostReactions(f.actor);
  const frame = await f.service.prepareViewFence(f.actor, frameBatch); frame.assertCurrent({ canManage: true }); checks++;
  await rejects(f.service.prepareViewFence(f.actor, structuredClone(frameBatch)), "META_PROOF_REQUIRED");
  f.mode = "reactions-total-failure"; f.reactionLikes = 3; f.now += 1000; await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version });
  post = (await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts[0]!;
  equal(post.postRef, retained.postRef, "Reobserving the same owned post preserves its opaque reference"); equal(post.totalReactions, { ...retained.totalReactions, state: "unavailable", reason: "This post count could not be verified. No zero was substituted." }, "Failed total retains the original measured zero and both original timestamps");
  equal(post.likesIncludingCare.value, 3, "A new lower LIKE count replaces only its latest snapshot"); check(Date.parse(post.likesIncludingCare.observedAt!) > Date.parse(retained.likesIncludingCare.observedAt!), "Only the successful field receives a new timestamp");
  f.hook = null; f.mode = "reactions-scope-error"; await rejects(f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }), "META_SCOPE_REQUIRED");
  saved = await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version }); equal(saved.posts, [], "Actual endpoint scope loss immediately suppresses saved counts"); equal(saved.coverage.state, "unavailable", "Scope loss is explicit rather than zero or stale-ready"); equal(saved.coverage.observedAt, null, "Denied reaction coverage reveals no old provider observation dates");
  equal((await f.service.items(f.actor, id, { expectedConnectionVersion: version })).items, originalComments.items, "Reaction-only scope loss leaves independently authorized comments readable");
  equal((await f.service.analytics(f.actor, id, { expectedConnectionVersion: version })).metrics, originalMetrics.metrics, "Reaction-only scope loss leaves independently authorized metrics readable");
  f.mode = "normal"; f.now += 12 * 3600_000 + 1; const verified = await f.service.runVerificationBatch({ limit: 1 }); check(verified.verified === 1, "Current generic Page verification succeeds after endpoint denial");
  equal((await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts, [], "Generic debug/Page-identity verification cannot undo an actual endpoint scope denial");
  f.mode = "reactions-all-failure"; await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); equal((await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts, [], "An all-unavailable reaction read cannot manufacture a new ready proof");
  f.mode = "normal"; f.reactionTotal = 2; f.reactionLikes = 0; await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); post = (await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts[0]!;
  equal(post.totalReactions.value, 2, "A new actual successful count proof clears the scoped denial"); equal(post.likesIncludingCare.value, 0, "A new zero LIKE measurement remains explicit"); equal(post.postRef, retained.postRef, "Temporary permission loss never retargets the saved post");
  const approval = (await snapshot()).facebookPages.records[0];
  f.now += 1000; await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); const afterApproval = (await snapshot()).facebookPages.records[0];
  equal([afterApproval.approverUserId, afterApproval.approvalVersion, afterApproval.autoSync], [approval.approverUserId, approval.approvalVersion, approval.autoSync], "Manual count sync cannot silently create or replace offline body-sync approval");
  f.mode = "many"; const commentsStage = await f.service.sync(f.actor, id, { expectedConnectionVersion: version }); check(commentsStage.sync.stage.pending, "An actual comments scan has its own partial stage");
  const stagedBefore = (await snapshot()).facebookPages.records[0].cache.stage; let reactionStage = await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); check(reactionStage.sync.pending, "The independent reaction scan has an actual checkpoint");
  equal((await snapshot()).facebookPages.records[0].cache.stage, stagedBefore, "A partial reaction commit preserves the exact independent comment stage");
  const reconstructed = createNativeFacebookPagesService(f.options), savedBefore = await reconstructed.postReactions(f.actor, id, { expectedConnectionVersion: version }); equal(savedBefore.sync.processedPosts, reactionStage.sync.processedPosts, "Private continuation survives authenticated service reconstruction");
  let batches = 0; while (reactionStage.sync.canContinue && batches++ < 15) { const calls = f.calls; reactionStage = await reconstructed.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); check(f.calls - calls <= 12, "Every resumed actual provider batch obeys its request bound"); }
  equal((await reconstructed.cachedPostReactions(f.actor)).records[0]!.posts.length, 25, "Resumed deltas retain every distinct post, with no source-token cursor exposed");
  check(!reactionStage.sync.pending && reactionStage.coverage.scanComplete, "Only the exhausted bounded sample is marked scan-complete");
  await reconstructed.close();
  const privateBytes = await readFile(join(f.options.root, (await readdir(f.options.root)).find(name => name.endsWith(".json"))!), "utf8"); check(!privateBytes.includes(post.postRef) && !privateBytes.includes('"totalReactions"') && !privateBytes.includes("fixture-page-555"), "Provider IDs, tokens and reaction data are ciphertext at rest");
  // A current role loss during real provider work cannot publish new snapshots.
  const beforeLoss = (await snapshot()).facebookPages.records[0].cache.reactions;
  f.mode = "normal"; f.hook = path => { if (/^\/v27\.0\/555_[0-9]+$/u.test(path)) f.manages = false; };
  await rejects(f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }), "META_AUTHORITY"); f.manages = true; f.hook = null;
  equal((await snapshot()).facebookPages.records[0].cache.reactions, beforeLoss, "Loss of current manager authority before publication preserves all committed count bytes");
  check((await snapshot()).facebookPages.records[0].worker === null, "The interrupted count job is cleared without granting new authority");
  console.log(`PASS native Facebook post reaction service: ${checks} actual custody/proof/permission/checkpoint checks; synthetic provider only.`);
} finally { await f.service.close(); }
