/** Private, encrypted-only Page runtime state. Never return this schema as DTO. */
import { z } from "zod";
import { NATIVE_META_LIMITS } from "./native-meta-contracts.js";
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.positive(), opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  digest = z.string().regex(/^[a-f0-9]{64}$/u), id = z.string().regex(/^[1-9][0-9]{0,79}$/u), tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u),
  token = z.string().min(1).max(262144).regex(/^[\x21-\x7e]+$/u), stamp = z.string().datetime(), label = z.string().max(300),
  objectId = z.string().min(1).max(240).regex(/^[A-Za-z0-9_-]+$/u), feature = z.enum(["facebook.comments.read", "facebook.reviews.read", "facebook.insights.read", "facebook.post_reactions.read"]);
export const NativeMetaFeaturesSchema = z.object({ comments: z.boolean(), analytics: z.boolean(), liveUpdates: z.boolean() }).strict();
const triage = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u), assignee: z.string().max(180), notes: z.string().max(6000) }).strict();
export const NativeMetaPageItemSchema = triage.extend({ id: objectId, providerId: objectId, postId: objectId, parentProviderId: objectId.nullable(),
  origin: z.enum(["feed", "ratings"]),
  kind: z.enum(["comment", "reply", "review"]), version: positive, parentId: objectId.nullable(), title: z.string().max(180), body: z.string().max(12000), bodyTruncated: z.boolean(), author: label,
  authorId: objectId.nullable(), authorNamespace: z.enum(["page_scoped", "page", "unknown"]), occurredAt: stamp, observedAt: stamp, expiresAt: stamp, sourceUrl: z.string().max(2048).nullable(),
  verification: z.enum(["provider_read", "signed_webhook"]), recommendation: z.enum(["positive", "negative"]).nullable(), contentDigest: digest }).strict();
export type NativeMetaStoredPageItem = z.infer<typeof NativeMetaPageItemSchema>;
const metricPoint = z.object({ reportingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), periodEndAt: stamp, value: z.number().finite().nonnegative(), observedAt: stamp, expiresAt: stamp }).strict();
export const NativeMetaMetricSchema = z.object({ id: z.enum(["page_follows", "page_media_view", "page_post_engagements"]), label, unit: z.literal("count"), semantics: z.enum(["snapshot", "flow"]), period: z.literal("day"), reportingTime: z.literal("provider_period_end"),
  state: z.enum(["ready", "unavailable", "not_synced"]), reason: z.string().max(300).nullable(), points: z.array(metricPoint).max(NATIVE_META_LIMITS.metricPointsPerBinding) }).strict();
export const NativeMetaReactionCountSchema = z.object({ state: z.enum(["ready", "unavailable", "not_synced"]), value: z.number().int().min(0).max(4294967295).nullable(), observedAt: stamp.nullable(), expiresAt: stamp.nullable(), reason: z.string().max(300).nullable() }).strict().superRefine((value, context) => {
  const has = value.value !== null; if (has !== (value.observedAt !== null) || has !== (value.expiresAt !== null) || value.state === "ready" && !has || value.state === "not_synced" && has
    || has && Date.parse(value.expiresAt!) !== Date.parse(value.observedAt!) + NATIVE_META_LIMITS.cachedDataMs) context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid bounded reaction observation." });
});
export const NativeMetaStoredPostReactionSchema = z.object({ postRef: opaque, version: positive, providerPostId: z.string().regex(/^[1-9][0-9]{0,79}_[1-9][0-9]{0,79}$/u), publishedAt: stamp, sourceUrl: z.string().max(2048), observedAt: stamp, expiresAt: stamp,
  totalReactions: NativeMetaReactionCountSchema, likesIncludingCare: NativeMetaReactionCountSchema }).strict().superRefine((value, context) => {
    const [pageId, postId] = value.providerPostId.split("_"); let safe = false; try { const url = new URL(value.sourceUrl); safe = url.origin === "https://www.facebook.com" && url.pathname === "/permalink.php" && !url.username && !url.password && !url.hash && [...url.searchParams.keys()].sort().join(",") === "id,story_fbid" && url.searchParams.get("id") === pageId && url.searchParams.get("story_fbid") === postId; } catch { /* Invalid source remains closed. */ }
    if (!safe || Date.parse(value.publishedAt) > Date.parse(value.observedAt) || Date.parse(value.expiresAt) !== Date.parse(value.observedAt) + NATIVE_META_LIMITS.cachedDataMs) context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid owned post identity observation." });
});
export type NativeMetaStoredPostReaction = z.infer<typeof NativeMetaStoredPostReactionSchema>;
export const NativeMetaReactionCoverageSchema = z.object({ state: z.enum(["not_requested", "not_synced", "partial", "unavailable"]), observedAt: stamp.nullable(), windowStart: stamp.nullable(), windowEnd: stamp.nullable(), postsObserved: integer.max(NATIVE_META_LIMITS.reactionPostsPerBinding), postsUnavailable: integer.max(NATIVE_META_LIMITS.reactionPostsPerBinding), scanComplete: z.boolean(), bounded: z.literal(true), completePageHistory: z.literal(false), detail: z.string().max(1000) }).strict();
const reactionContinuation = z.object({ syncId: opaque, startedAt: integer, expiresAt: integer, baseCacheRevision: positive, bindingRevision: positive, appEpoch: positive, configRevision: integer, epoch: opaque,
  checkpoint: z.string().min(1).max(1024 * 1024), processedPosts: integer.max(NATIVE_META_LIMITS.reactionPostsPerBinding), pausedReason: z.string().max(300).nullable() }).strict();
export const NativeMetaReactionCacheSchema = z.object({ posts: z.array(NativeMetaStoredPostReactionSchema).max(NATIVE_META_LIMITS.reactionPostsPerBinding), coverage: NativeMetaReactionCoverageSchema,
  permissionVerifiedAt: integer.nullable(), readReady: z.boolean(), endpointScopeBlocked: z.boolean().optional(), continuation: reactionContinuation.nullable() }).strict().superRefine((value, context) => { if (value.readReady && (value.permissionVerifiedAt === null || value.endpointScopeBlocked) || new Set(value.posts.map(post => post.postRef)).size !== value.posts.length || new Set(value.posts.map(post => post.providerPostId)).size !== value.posts.length || value.continuation && value.continuation.expiresAt !== value.continuation.startedAt + 15 * 60000) context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid reaction cache identity or continuation." }); });
export type NativeMetaReactionCache = z.infer<typeof NativeMetaReactionCacheSchema>;
export function emptyNativeMetaReactionCache(analytics: boolean): NativeMetaReactionCache { return { posts: [], permissionVerifiedAt: null, readReady: false, endpointScopeBlocked: false, continuation: null, coverage: { state: analytics ? "not_synced" : "not_requested", observedAt: null, windowStart: null, windowEnd: null, postsObserved: 0, postsUnavailable: 0, scanComplete: false, bounded: true, completePageHistory: false, detail: "Only current snapshots of individually observed accessible Page-owned published posts are shown. No Page or daily total is inferred." } }; }
export const NativeMetaCoverageSchema = z.object({
  comments: z.object({ state: z.enum(["not_synced", "ready", "partial", "unavailable"]), committedAt: stamp.nullable(), windowStart: stamp.nullable(), windowEnd: stamp.nullable(), posts: integer, comments: integer, replies: integer, bounded: z.boolean(), detail: z.string().max(1000) }).strict(),
  reviews: z.object({ state: z.enum(["historical_unavailable", "events_not_subscribed", "events_ready", "attention"]), historicalBackfill: z.literal(false), eventsSince: stamp.nullable(), detail: z.string().max(1000) }).strict(),
  analytics: z.object({ state: z.enum(["not_requested", "not_synced", "ready", "partial", "unavailable"]), committedAt: stamp.nullable(), detail: z.string().max(1000) }).strict(),
  liveUpdates: z.object({ state: z.enum(["not_requested", "not_subscribed", "ready", "attention"]), confirmedAt: stamp.nullable(), detail: z.string().max(1000) }).strict(),
}).strict();
export function emptyNativeMetaCoverage(features: z.infer<typeof NativeMetaFeaturesSchema>): z.infer<typeof NativeMetaCoverageSchema> {
  return { comments: { state: "not_synced", committedAt: null, windowStart: null, windowEnd: null, posts: 0, comments: 0, replies: 0, bounded: true, detail: "Only accessible Page posts and comments within the saved sync coverage are shown." },
    reviews: { state: features.liveUpdates ? "events_not_subscribed" : "historical_unavailable", historicalBackfill: false, eventsSince: null, detail: "Historical recommendations are unavailable through current Graph API versions. Future signed events require a confirmed subscription." },
    analytics: { state: features.analytics ? "not_synced" : "not_requested", committedAt: null, detail: "Provider daily periods are shown when available; missing values stay missing." },
    liveUpdates: { state: features.liveUpdates ? "not_subscribed" : "not_requested", confirmedAt: null, detail: "Push readiness requires confirmed app and Page subscriptions." } };
}
const stage = z.object({ syncId: opaque, startedAt: integer, expiresAt: integer, baseCacheRevision: positive, bindingRevision: positive, windowStart: stamp, windowEnd: stamp, processedPosts: integer,
  items: z.array(NativeMetaPageItemSchema).max(NATIVE_META_LIMITS.stageItemsPerApp), checkpoint: z.string().max(1024 * 1024).nullable(), pausedReason: z.string().max(300).nullable() }).strict();
export const NativeMetaPageRecordSchema = z.object({ recordId: opaque, tenantId: tenant, version: positive, epoch: opaque, grantId: opaque, bindingId: opaque,
  features: NativeMetaFeaturesSchema, requestedFeatures: NativeMetaFeaturesSchema, tasks: z.array(z.string().max(100)).max(100), shareWithWorkspace: z.boolean(), approverUserId: z.string().min(1).max(180), approvalVersion: positive,
  autoSync: z.object({ enabled: z.boolean(), paused: z.boolean(), reason: z.string().max(300).nullable() }).strict(),
  verifiedAt: integer, verificationDeadlineAt: integer, nextVerificationAt: integer, verificationLostAt: integer.nullable(), verificationPaused: z.boolean(),
  cache: z.object({ revision: positive, committedAt: stamp.nullable(), items: z.array(NativeMetaPageItemSchema).max(NATIVE_META_LIMITS.itemsPerBinding), metrics: z.array(NativeMetaMetricSchema).max(3), coverage: NativeMetaCoverageSchema, stage: stage.nullable(), reactions: NativeMetaReactionCacheSchema.optional() }).strict(),
  worker: z.object({ jobId: opaque, kind: z.enum(["verify", "sync", "reactions"]), expiresAt: integer, recordVersion: positive, bindingRevision: positive, approvalVersion: positive }).strict().nullable(),
}).strict();
export type NativeMetaPageRecord = z.infer<typeof NativeMetaPageRecordSchema>;
const candidateAsset = z.object({ selectionKey: opaque, id, name: label, accessToken: token, capabilities: z.array(feature).max(4), tasks: z.array(z.string().max(100)).max(100), expiresAt: integer.nullable(), dataAccessExpiresAt: integer.nullable() }).strict();
export const NativeMetaPageAttemptSchema = z.object({ attemptId: opaque, attemptVersion: positive, tenantId: tenant, actorId: z.string().min(1).max(180), sessionHash: digest,
  recordId: opaque.nullable(), expectedConnectionVersion: integer, intent: z.enum(["connect", "reconnect"]), features: NativeMetaFeaturesSchema,
  autoSync: z.boolean(), shareWithWorkspace: z.boolean(), createdAt: integer, expiresAt: integer, appEpoch: positive, configRevision: integer,
  phase: z.enum(["pending", "exchanging", "selecting", "installing", "completed", "failed", "cancelled"]), executionId: opaque.nullable(), message: z.string().max(600),
  candidate: z.object({ principalId: id, sourceAccessToken: token, sourceExpiresAt: integer.nullable(), sourceDataAccessExpiresAt: integer.nullable(), scopes: z.array(z.string().max(100)).max(100),
    verifiedAt: integer, expiresAt: integer, assets: z.array(candidateAsset).max(100) }).strict().nullable(),
}).strict();
export type NativeMetaPageAttempt = z.infer<typeof NativeMetaPageAttemptSchema>;
export const NativeMetaPagesStateSchema = z.object({ version: z.literal(1), features: NativeMetaFeaturesSchema, webhookVerifyToken: token.nullable(),
  records: z.array(NativeMetaPageRecordSchema).max(NATIVE_META_LIMITS.activeBindingsPerApp), attempts: z.array(NativeMetaPageAttemptSchema).max(NATIVE_META_LIMITS.attemptsPerApp),
  contentPrivacyRepairRequired: z.boolean(), callbackPrivacyRepairRequired: z.boolean(),
  eventReceipts: z.array(z.object({ digest, expiresAt: integer }).strict()).max(4096),
  deletionReceipts: z.array(z.object({ confirmationCode: z.string().regex(/^[A-Za-z0-9]{43}$/u), state: z.enum(["processing", "complete", "repair_required"]), updatedAt: stamp,
    // The request fingerprint has a bounded operational lifetime; no raw ASID.
    requestDigest: digest.nullable(), digestExpiresAt: integer, expiresAt: integer }).strict()).max(200),
  disconnectReceipts: z.array(z.object({ recordId: opaque, tenantId: tenant, oldVersion: positive, version: positive, expiresAt: integer }).strict()).max(200),
}).strict().superRefine((value, context) => {
  const posts = value.records.flatMap(record => record.cache.reactions?.posts || []); if (posts.length > NATIVE_META_LIMITS.reactionPostsPerApp || new Set(posts.map(post => post.postRef)).size !== posts.length) context.addIssue({ code: z.ZodIssueCode.custom, message: "Reaction post inventory exceeds its scope or capacity." });
  for (const record of value.records) if (record.cache.reactions?.continuation && (record.cache.reactions.continuation.baseCacheRevision > record.cache.revision || record.cache.reactions.continuation.epoch !== record.epoch)) context.addIssue({ code: z.ZodIssueCode.custom, message: "Reaction continuation does not match its current record." });
});
export type NativeMetaPagesState = z.infer<typeof NativeMetaPagesStateSchema>;
export function emptyNativeMetaPagesState(): NativeMetaPagesState { return { version: 1, features: { comments: false, analytics: false, liveUpdates: false }, webhookVerifyToken: null,
  records: [], attempts: [], contentPrivacyRepairRequired: false, callbackPrivacyRepairRequired: false, eventReceipts: [], deletionReceipts: [], disconnectReceipts: [] }; }
