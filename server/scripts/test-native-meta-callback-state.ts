import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { NativeMetaDocument } from "../src/connectors/native-meta-foundation.js";
import { applyNativeMetaWebhook, applyNativeMetaSignedCallback } from "../src/connectors/native-meta-callback-state.js";
import { emptyNativeMetaCoverage, emptyNativeMetaPagesState, NativeMetaPagesStateSchema, type NativeMetaPageRecord, type NativeMetaPageAttempt } from "../src/connectors/native-meta-pages-state.js";
import { NATIVE_META_GRAPH_VERSION, NATIVE_META_LIMITS, type NativeMetaVerifiedWebhook } from "../src/connectors/native-meta-contracts.js";

// Pure encrypted-document transforms, synthetic Page/ASID namespaces only. No
// provider, filesystem, production configuration, human session or secret IO.
const at = Date.parse("2026-11-29T22:00:00Z"), day = 86400000, opaque = (letter: string) => letter.repeat(43), code = opaque("C"), origin = "https://app.phantomforce.online";
let checks = 0;
const equal = (actual: unknown, expected: unknown, message?: string) => { assert.deepEqual(actual, expected, message); checks++; }, ok = (value: unknown, message?: string) => { assert.ok(value, message); checks++; };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function denied(work: () => unknown, document?: NativeMetaDocument, code = "META_INPUT") { const before = document && JSON.stringify(document); assert.throws(work, error => (error as { code?: string }).code === code && !(error as Error).message.includes("private-fixture")); checks++; if (document) equal(JSON.stringify(document), before, "Failure preserves original document byte representation"); }
const features = { comments: true, analytics: true, liveUpdates: true };
function record(recordId = opaque("R"), grantId = opaque("G"), bindingId = opaque("B"), tenantId = "hot-flash-docs"): NativeMetaPageRecord {
  const coverage = emptyNativeMetaCoverage(features); coverage.liveUpdates = { state: "ready", confirmedAt: new Date(at - 1000).toISOString(), detail: "Actual confirmed synthetic subscription" }; coverage.reviews = { state: "events_ready", historicalBackfill: false, eventsSince: new Date(at - 1000).toISOString(), detail: "Forward events only" };
  return { recordId, grantId, bindingId, tenantId, version: 1, epoch: opaque("E"), features: { ...features }, requestedFeatures: { ...features }, tasks: ["MODERATE", "ANALYZE"], shareWithWorkspace: true, approverUserId: "fixture-manager", approvalVersion: 1, autoSync: { enabled: true, paused: false, reason: null }, verifiedAt: at - 1000, verificationDeadlineAt: at + day, nextVerificationAt: at + 10000, verificationLostAt: null, verificationPaused: false, cache: { revision: 1, committedAt: null, items: [], metrics: [], coverage, stage: null }, worker: null };
}
function grant(recordId = opaque("R"), grantId = opaque("G"), bindingId = opaque("B"), tenantId = "hot-flash-docs", subject = "111", pageId = "200"): NativeMetaDocument["grants"][number] { return { id: grantId, authorizationId: opaque("N"), attemptId: opaque("T"), tenantId, authModel: "facebook_page_linked", principal: { kind: "facebook_user", appScopedUserId: subject }, scopes: ["pages_read_engagement", "pages_read_user_content"], verifiedAt: at - 1000, verifiedDataExpiresAt: at + day, bindings: [{ id: bindingId, recordId, revision: 1, asset: { kind: "facebook_page", id: pageId, parentPageId: null, name: "Private fixture Page" }, capabilities: ["facebook.comments.read", "facebook.reviews.read", "facebook.insights.read"], accessToken: "private-fixture-page-token", expiresAt: null, dataAccessExpiresAt: null }] }; }
function document(): NativeMetaDocument { const state = emptyNativeMetaPagesState(); state.features = { ...features }; state.records = [record()]; return { version: 1, appId: "123456", revision: 5, configRevision: 1, appEpoch: 3, app: { appId: "123456", authModel: "facebook_page_linked", configId: null, appSecret: "private-fixture-app-secret", graphVersion: NATIVE_META_GRAPH_VERSION, redirectUri: "https://app.phantomforce.online/app/facebook-pages-callback.html", enabled: true, permittedFeatures: ["facebook.comments.read", "facebook.reviews.read", "facebook.insights.read"] }, attempts: [], grants: [grant()], retirementReceipts: [], facebookPages: state }; }
function comment(patch: Record<string, unknown> = {}) { return { item: "comment", verb: "add", post_id: "200_300", comment_id: "400", parent_id: "200_300", message: "Private fixture question", from: { id: "999", name: "Fixture commenter" }, created_time: at / 1000 - 1, ...patch }; }
function webhook(value: unknown = comment(), field = "feed", pageId = "200"): NativeMetaVerifiedWebhook { const payload = { object: "page", entry: [{ id: pageId, changes: [{ field, value }] }] }; return { payload, payloadDigest: hash(payload), receivedAt: at }; }
function signed(digest = hash("fixture signed payload"), subject = "111") { return { subject: { kind: "facebook_login_asid" as const, id: subject }, payloadDigest: digest, issuedAt: at - 30 * day, receivedAt: at }; }
function deletion(doc: NativeMetaDocument, digest?: string, subject?: string, when = at, confirmationCode = code) { return applyNativeMetaSignedCallback(doc, "data_deletion", signed(digest, subject), { at: when, confirmationCode, publicOrigin: origin }); }
function peer(doc: NativeMetaDocument, comments = true) { const rec = record(opaque("S"), opaque("H"), opaque("D"), "gridiron-queens"), ownGrant = grant(rec.recordId, rec.grantId, rec.bindingId, rec.tenantId, "222", "201"); rec.features.comments = rec.requestedFeatures.comments = comments; rec.features.liveUpdates = rec.requestedFeatures.liveUpdates = comments; ownGrant.bindings[0]!.capabilities = comments ? ["facebook.comments.read", "facebook.reviews.read", "facebook.insights.read"] : ["facebook.insights.read"]; doc.grants.push(ownGrant); doc.facebookPages.records.push(rec); return rec; }
function attempt(attemptId = opaque("A"), principal: string | null = "111", recordId: string | null = null): NativeMetaPageAttempt { return { attemptId, attemptVersion: 1, tenantId: "hot-flash-docs", actorId: "fixture-manager", sessionHash: hash("fixture-session"), recordId, expectedConnectionVersion: 0, intent: recordId ? "reconnect" : "connect", features: { ...features }, autoSync: true, shareWithWorkspace: true, createdAt: at - 1000, expiresAt: at + 300000, appEpoch: 3, configRevision: 1, phase: "selecting", executionId: null, message: "", candidate: principal === null ? null : { principalId: principal, sourceAccessToken: "private-fixture-user-token", sourceExpiresAt: null, sourceDataAccessExpiresAt: null, scopes: [], verifiedAt: at - 1000, expiresAt: at + 300000, assets: [{ selectionKey: opaque("K"), id: "200", name: "Fixture", accessToken: "private-fixture-page-token", capabilities: ["facebook.comments.read"], tasks: ["MODERATE"], expiresAt: null, dataAccessExpiresAt: null }] } }; }
function seedStage(rec: NativeMetaPageRecord) { rec.cache.stage = { syncId: opaque("J"), startedAt: at - 1000, expiresAt: at + 30000, baseCacheRevision: rec.cache.revision, bindingRevision: 1, windowStart: new Date(at - day).toISOString(), windowEnd: new Date(at).toISOString(), processedPosts: 1, items: structuredClone(rec.cache.items), checkpoint: "private-fixture-checkpoint", pausedReason: null }; rec.worker = { jobId: opaque("W"), kind: "sync", expiresAt: at + 30000, recordVersion: 1, bindingRevision: 1, approvalVersion: 1 }; }

{
  const doc = document(), receipt = applyNativeMetaWebhook(doc, webhook(), at), rec = doc.facebookPages.records[0]!, item = rec.cache.items[0]!;
  equal(receipt, { accepted: true, duplicate: false, acceptedUpdates: 1, ignoredUpdates: 0, coverageGap: false }); equal(item.kind, "comment"); equal(item.authorNamespace, "unknown", "Webhook commenter ID is not login ASID authority"); equal(item.verification, "signed_webhook"); equal(item.expiresAt, new Date(at + NATIVE_META_LIMITS.cachedDataMs).toISOString()); equal(item.sourceUrl, "https://www.facebook.com/permalink.php?story_fbid=300&id=200&comment_id=400"); equal(rec.cache.revision, 2); equal(doc.revision, 5); equal(doc.appEpoch, 3);
  item.notes = "Keep local triage"; item.status = "resolved"; const bytes = JSON.stringify(item), firstExpiry = doc.facebookPages.eventReceipts[0]!.expiresAt;
  const duplicate = applyNativeMetaWebhook(doc, webhook(), at + 1000); equal(duplicate.duplicate, true); equal(JSON.stringify(doc.facebookPages.records[0]!.cache.items[0]), bytes); equal(doc.facebookPages.eventReceipts[0]!.expiresAt, firstExpiry);
  const changedDelivery = webhook({ ...comment(), ignored_extra: true }); applyNativeMetaWebhook(doc, changedDelivery, at + 2000); equal(JSON.stringify(doc.facebookPages.records[0]!.cache.items[0]), bytes, "New delivery with same content preserves triage and original TTL"); equal(doc.facebookPages.records[0]!.cache.revision, 2);
  ok(!JSON.stringify(receipt).includes("999"));
}
{
  const doc = document(); applyNativeMetaWebhook(doc, webhook(comment({ from: { id: "200", name: "Page" }, permalink_url: "https://evil.invalid/credential" })), at); equal(doc.facebookPages.records[0]!.cache.items[0]!.authorNamespace, "page"); ok(!doc.facebookPages.records[0]!.cache.items[0]!.sourceUrl!.includes("evil"));
}
{
  const doc = document(); applyNativeMetaWebhook(doc, webhook(), at); applyNativeMetaWebhook(doc, webhook(comment({ comment_id: "401", parent_id: "400", message: "reply" })), at); applyNativeMetaWebhook(doc, webhook(comment({ comment_id: "402", parent_id: "401", message: "nested" })), at); const rec = doc.facebookPages.records[0]!; equal(rec.cache.items[1]!.kind, "reply"); seedStage(rec);
  const receipt = applyNativeMetaWebhook(doc, webhook(comment({ verb: "remove", message: undefined })), at + 1); equal(receipt.coverageGap, true); equal(doc.facebookPages.records[0]!.cache.items, []); equal(doc.facebookPages.records[0]!.cache.stage, null); equal(doc.facebookPages.records[0]!.worker, null); equal(doc.facebookPages.records[0]!.cache.coverage.comments.state, "partial");
}
{
  const doc = document(); applyNativeMetaWebhook(doc, webhook(), at); const receipt = applyNativeMetaWebhook(doc, webhook(comment({ verb: "edit", message: "Unordered replacement" })), at + 1); equal(receipt.acceptedUpdates, 1); equal(doc.facebookPages.records[0]!.cache.items, []);
}
{
  const doc = document(), rating = { item: "rating", verb: "add", post_id: "200_301", review_text: "Fixture concern", recommendation_type: "negative", reviewer_id: "888", reviewer_name: "Fixture reviewer", created_time: new Date(at - 1000).toISOString() }; applyNativeMetaWebhook(doc, webhook(rating, "ratings"), at); const item = doc.facebookPages.records[0]!.cache.items[0]!; equal(item.kind, "review"); equal(item.recommendation, "negative"); equal(item.authorNamespace, "unknown"); equal(item.sourceUrl, "https://www.facebook.com/200/reviews/"); equal(item.occurredAt, new Date(at - 1000).toISOString()); equal(doc.facebookPages.records[0]!.cache.coverage.reviews.historicalBackfill, false);
  const ratingsOnly = document(); ratingsOnly.facebookPages.records[0]!.features.comments = ratingsOnly.facebookPages.records[0]!.requestedFeatures.comments = false; ratingsOnly.grants[0]!.bindings[0]!.capabilities = ["facebook.reviews.read"]; equal(applyNativeMetaWebhook(ratingsOnly, webhook(rating, "ratings"), at).acceptedUpdates, 1); equal(ratingsOnly.facebookPages.records[0]!.cache.items.length, 1); equal(applyNativeMetaWebhook(ratingsOnly, webhook(), at).ignoredUpdates, 1);
  const empty = document(); applyNativeMetaWebhook(empty, webhook({ ...rating, review_text: null }, "ratings"), at); equal(empty.facebookPages.records[0]!.cache.items[0]!.body, "");
  const reacted = structuredClone(doc); reacted.facebookPages.records[0]!.cache.items[0]!.notes = "Preserve the saved concern"; reacted.facebookPages.records[0]!.cache.items[0]!.status = "waiting"; const beforeReaction = JSON.stringify(reacted.facebookPages.records[0]!.cache.items), revision = reacted.facebookPages.records[0]!.cache.revision;
  for (const verb of ["add", "remove"]) { const reaction = applyNativeMetaWebhook(reacted, webhook({ item: "reaction", verb, post_id: "200_301", reaction_type: "LIKE" }, "ratings"), at + 1); equal(JSON.stringify(reacted.facebookPages.records[0]!.cache.items), beforeReaction, "A reaction to an existing recommendation cannot remove its body or local notes"); equal(reacted.facebookPages.records[0]!.cache.revision, revision); equal(reaction, { accepted: true, duplicate: false, acceptedUpdates: 0, ignoredUpdates: 1, coverageGap: false }); }
  for (const patch of [{ item: "comment" }, { item: "unrecognized_kind" }, { item: undefined }, { recommendation_type: undefined, rating: 5 }, { created_time: undefined }, { review_text: undefined }, { reviewer_id: undefined }, { reviewer_name: undefined }, { post_id: "201_301" }, { created_time: at / 1000 + 1 }]) { const invalid = document(), result = applyNativeMetaWebhook(invalid, webhook({ ...rating, ...patch }, "ratings"), at); equal(invalid.facebookPages.records[0]!.cache.items.length, 0); equal(result.coverageGap, true); }
}
for (const value of [comment({ created_time: undefined }), comment({ created_time: "2026-02-30T00:00:00Z" }), comment({ message: undefined }), comment({ from: { id: "999" } }), comment({ message: "private-fixture-page-token" }), null]) {
  const doc = document(), receipt = applyNativeMetaWebhook(doc, webhook(value), at); equal(receipt.coverageGap, true); equal(doc.facebookPages.records[0]!.cache.items.length, 0);
}
{
  const doc = document(), receipt = applyNativeMetaWebhook(doc, webhook(comment({ message: "x".repeat(13000) })), at); equal(receipt.acceptedUpdates, 1); equal(doc.facebookPages.records[0]!.cache.items[0]!.body.length, 12000); equal(doc.facebookPages.records[0]!.cache.items[0]!.bodyTruncated, true);
}
for (const mutate of [(doc: NativeMetaDocument) => { doc.app!.enabled = false; }, (doc: NativeMetaDocument) => { doc.facebookPages.records[0]!.verificationDeadlineAt = at; }, (doc: NativeMetaDocument) => { doc.grants[0]!.bindings[0]!.expiresAt = at; }, (doc: NativeMetaDocument) => { doc.facebookPages.contentPrivacyRepairRequired = true; }, (doc: NativeMetaDocument) => { doc.facebookPages.callbackPrivacyRepairRequired = true; }]) { const doc = document(); mutate(doc); const receipt = applyNativeMetaWebhook(doc, webhook(), at); equal(receipt.acceptedUpdates, 0); equal(doc.facebookPages.records[0]!.cache.items.length, 0); }
{
  const doc = document(), receipt = applyNativeMetaWebhook(doc, webhook(comment(), "feed", "201"), at); equal(receipt.ignoredUpdates, 1); equal(doc.facebookPages.records[0]!.cache.revision, 1);
  const notRequested = document(); notRequested.facebookPages.records[0]!.requestedFeatures.liveUpdates = false; equal(applyNativeMetaWebhook(notRequested, webhook(), at).ignoredUpdates, 1);
  const pending = document(); pending.facebookPages.records[0]!.cache.coverage.liveUpdates.state = "not_subscribed"; denied(() => applyNativeMetaWebhook(pending, webhook(), at), pending);
  const pendingRating = document(); pendingRating.facebookPages.records[0]!.cache.coverage.reviews.state = "events_not_subscribed"; denied(() => applyNativeMetaWebhook(pendingRating, webhook({}, "ratings"), at), pendingRating);
  const expiredSubscription = document(); expiredSubscription.facebookPages.records[0]!.cache.coverage.liveUpdates.confirmedAt = new Date(at - NATIVE_META_LIMITS.cachedDataMs).toISOString(); const expired = applyNativeMetaWebhook(expiredSubscription, webhook(), at); equal(expired.acceptedUpdates, 0); equal(expired.coverageGap, true); equal(expiredSubscription.facebookPages.records[0]!.cache.items.length, 0, "Daily token verification does not renew an expired subscription observation");
}
{
  const doc = document(), updates = Array.from({ length: 1001 }, () => ({ field: "feed", value: comment() })), payload = { object: "page", entry: [{ id: "200", changes: updates }] }; denied(() => applyNativeMetaWebhook(doc, { payload, payloadDigest: hash(payload), receivedAt: at }, at), doc, "META_CAPACITY");
  const malformed = { object: "page", entry: [{ id: "200", changes: null }] }; denied(() => applyNativeMetaWebhook(doc, { payload: malformed, payloadDigest: hash(malformed), receivedAt: at }, at), doc);
}
{
  const doc = document(); applyNativeMetaWebhook(doc, webhook(), at); const rec = doc.facebookPages.records[0]!, base = rec.cache.items[0]!; rec.cache.items = Array.from({ length: 1000 }, (_, index) => ({ ...base, id: String(index + 1000), providerId: String(index + 1000) })); const receipt = applyNativeMetaWebhook(doc, webhook(comment({ comment_id: "99999" })), at); equal(receipt.coverageGap, true); equal(doc.facebookPages.records[0]!.cache.items.length, 1000);
}
{
  const doc = document(), receipt = deletion(doc); equal(receipt.privacyComplete, true); equal(doc.grants, []); equal(doc.facebookPages.records, []); equal(receipt.deletion!.statusUrl, origin + "/api/native-meta/deletion-status/" + code); equal(receipt.deletion!.state, "complete"); equal(doc.appEpoch, 3, "Local callback does not invalidate unrelated app-wide consent fences"); ok(!JSON.stringify(doc.facebookPages.deletionReceipts).includes("111"));
  const expiry = doc.facebookPages.deletionReceipts[0]!.expiresAt, dedupExpiry = doc.facebookPages.deletionReceipts[0]!.digestExpiresAt;
  const again = deletion(doc, undefined, undefined, at + 1000, opaque("D")); equal(again.deletion!.confirmationCode, code); equal(doc.facebookPages.deletionReceipts[0]!.expiresAt, expiry); equal(doc.facebookPages.deletionReceipts[0]!.digestExpiresAt, dedupExpiry);
}
{
  const doc = document(); applyNativeMetaWebhook(doc, webhook(), at); const graphDigest = doc.facebookPages.eventReceipts[0]!.digest; deletion(doc); equal(doc.facebookPages.eventReceipts.length, 1); equal(doc.facebookPages.eventReceipts.some(row => row.digest === graphDigest), false, "Hashes derived from deleted provider payloads are removed too"); const expiresAt = doc.facebookPages.eventReceipts[0]!.expiresAt; deletion(doc, undefined, undefined, at + 1000); equal(doc.facebookPages.eventReceipts[0]!.expiresAt, expiresAt, "Current operational dedup fingerprint has no retry-driven indefinite retention");
}
{
  const doc = document(), analyticsPeer = peer(doc, false), peerGrant = JSON.stringify(doc.grants[1]); analyticsPeer.cache.metrics = [{ id: "page_follows", label: "Page followers", unit: "count", semantics: "snapshot", period: "day", reportingTime: "provider_period_end", state: "ready", reason: null, points: [{ reportingDate: "2026-11-29", periodEndAt: new Date(at).toISOString(), value: 3, observedAt: new Date(at).toISOString(), expiresAt: new Date(at + day).toISOString() }] }]; const metrics = JSON.stringify(analyticsPeer.cache.metrics), response = deletion(doc); equal(response.privacyComplete, true); equal(doc.grants.length, 1); equal(JSON.stringify(doc.grants[0]), peerGrant); equal(JSON.stringify(doc.facebookPages.records[0]!.cache.metrics), metrics);
}
{
  const doc = document(), rec = peer(doc), originalPeer = JSON.stringify(doc.grants[1]); applyNativeMetaWebhook(doc, webhook(comment({ post_id: "201_300" }), "feed", "201"), at); seedStage(doc.facebookPages.records[1]!); const response = deletion(doc); equal(response.privacyComplete, false); equal(response.deletion!.state, "repair_required"); equal(doc.facebookPages.contentPrivacyRepairRequired, true); equal(doc.facebookPages.callbackPrivacyRepairRequired, false); equal(JSON.stringify(doc.grants[0]), originalPeer); equal(doc.facebookPages.records[0]!.recordId, rec.recordId); equal(doc.facebookPages.records[0]!.cache.items, []); equal(doc.facebookPages.records[0]!.cache.stage, null); equal(doc.facebookPages.records[0]!.worker, null);
  const ratingsPeer = document(), ratings = peer(ratingsPeer, false); ratings.features.liveUpdates = ratings.requestedFeatures.liveUpdates = true; ratings.worker = { jobId: opaque("W"), kind: "sync", expiresAt: at + day, recordVersion: 1, bindingRevision: 1, approvalVersion: 1 }; ratingsPeer.grants[1]!.bindings[0]!.capabilities.push("facebook.reviews.read"); equal(deletion(ratingsPeer).privacyComplete, false); equal(ratingsPeer.facebookPages.contentPrivacyRepairRequired, true, "Future-only peer reviews also require namespace privacy repair"); equal(ratingsPeer.facebookPages.records[0]!.worker, null); equal(ratingsPeer.facebookPages.records[0]!.cache.revision, 2);
}
{
  const doc = document(), rec = peer(doc, false), candidate = attempt(opaque("A"), "111", rec.recordId); doc.facebookPages.attempts.push(candidate); const foreign = attempt(opaque("F"), "222", rec.recordId); doc.facebookPages.attempts.push(foreign); const b = JSON.stringify(doc.grants[1]); deletion(doc); equal(doc.facebookPages.attempts.map(row => row.attemptId), [foreign.attemptId]); equal(doc.facebookPages.records[0]!.recordId, rec.recordId, "A's reconnect candidate cannot delete B's active record"); equal(JSON.stringify(doc.grants[0]), b);
}
{
  const doc = document(); peer(doc); doc.grants[1]!.bindings[0]!.asset.id = "200";
  const receipt = applyNativeMetaWebhook(doc, webhook(), at); equal(receipt.acceptedUpdates, 1, "Delivery counts do not multiply across independently authorized workspaces"); equal(doc.facebookPages.records.map(row => row.cache.items.length), [1, 1], "Same Page routes to every independently current record");
  doc.facebookPages.records[0]!.cache.items[0]!.notes = "A private triage"; doc.facebookPages.records[1]!.cache.items[0]!.notes = "B private triage";
  applyNativeMetaWebhook(doc, webhook({ ...comment(), extra_delivery: true }), at + 1); equal(doc.facebookPages.records.map(row => row.cache.items[0]!.notes), ["A private triage", "B private triage"]);
  const bGrant = JSON.stringify(doc.grants[1]); deletion(doc); equal(doc.grants.length, 1); equal(JSON.stringify(doc.grants[0]), bGrant); equal(doc.facebookPages.records[0]!.tenantId, "gridiron-queens"); equal(doc.facebookPages.contentPrivacyRepairRequired, true);
}
{
  const doc = document(); const other = record(opaque("S"), opaque("H"), opaque("D"), "gridiron-queens"); doc.facebookPages.records.push(other); doc.grants.push(grant(other.recordId, other.grantId, other.bindingId, other.tenantId, "111", "201")); deletion(doc); equal(doc.grants.length, 0); equal(doc.facebookPages.records.length, 0, "Same exact ASID-owned data removed across workspaces");
}
{
  const doc = document(), archived = attempt(opaque("A"), null, doc.facebookPages.records[0]!.recordId); archived.phase = "completed"; doc.facebookPages.attempts.push(archived); deletion(doc); equal(doc.facebookPages.attempts, [], "Terminal metadata for an exactly owned retired record is removed without guessing actor identity");
}
{
  const doc = document(); deletion(doc); doc.grants.push(grant()); doc.facebookPages.records.push(record()); const response = deletion(doc); equal(response.privacyComplete, false); equal(doc.facebookPages.callbackPrivacyRepairRequired, true); equal(doc.grants.length, 0); equal(response.deletion!.confirmationCode, code); equal(response.deletion!.state, "repair_required");
}
{
  const doc = document(); doc.facebookPages.attempts.push(attempt(opaque("A"), null)); const response = deletion(doc); equal(response.privacyComplete, false); equal(doc.facebookPages.callbackPrivacyRepairRequired, true); equal(doc.facebookPages.attempts.length, 1, "Unknown principal preserved with persistent barrier");
  const business = document(); business.grants[0]!.principal = { kind: "business_integration_system_user", systemUserId: "111", clientBusinessId: "777" }; deletion(business); equal(business.grants.length, 1); equal(business.facebookPages.callbackPrivacyRepairRequired, true, "System-user ID is never human callback ownership");
}
{
  const doc = document(); doc.grants[0]!.verifiedAt = at - 1; const response = deletion(doc); equal(response.privacyComplete, true, "Daily verification timestamp is not consent ordering authority"); equal(doc.grants.length, 0);
  const fresh = document(); applyNativeMetaSignedCallback(fresh, "deauthorization", signed(), { at, confirmationCode: code, publicOrigin: origin }); equal(fresh.grants.length, 0); equal(fresh.facebookPages.deletionReceipts.length, 0);
}
{
  const doc = document(); deletion(doc); const response = deletion(doc, hash("other payload"), "111", at + 3 * day, opaque("D")); equal(doc.facebookPages.deletionReceipts[0]!.requestDigest, null, "Raw-ASID-derived request digest is compacted after48h"); equal(doc.facebookPages.deletionReceipts[0]!.confirmationCode, code); equal(response.deletion!.confirmationCode, opaque("D"));
}
{
  const doc = document(); doc.facebookPages.deletionReceipts = Array.from({ length: 200 }, (_, index) => ({ confirmationCode: String(index).padStart(43, "0"), state: "complete" as const, updatedAt: new Date(at).toISOString(), requestDigest: hash(index), digestExpiresAt: at + day, expiresAt: at + day })); denied(() => deletion(doc), doc, "META_CAPACITY");
  const full = document(); full.facebookPages.eventReceipts = Array.from({ length: 4096 }, (_, index) => ({ digest: hash(index), expiresAt: at + day })); const result = deletion(full); equal(result.privacyComplete, false); equal(full.grants.length, 0); equal(full.facebookPages.eventReceipts.length, 1);
}
{
  const doc = document(); denied(() => applyNativeMetaSignedCallback(doc, "data_deletion", signed(), { at, confirmationCode: code, publicOrigin: "https://evil.invalid" }), doc); denied(() => deletion(doc, undefined, undefined, at, "short"), doc); ok(NativeMetaPagesStateSchema.safeParse(document().facebookPages).success);
}
console.log(`Native Meta callback state: ${checks} passed; synthetic pure transforms, no provider calls.`);
