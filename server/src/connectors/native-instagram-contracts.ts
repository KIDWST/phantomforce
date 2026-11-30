/** Instagram professional accounts via Facebook Login. Public DTOs carry no
 * provider credentials, principals, cursors, or serialized authority. */
import type { NativeMetaActor, NativeFacebookPagesServiceOptions, NativeMetaReadiness, NativeMetaCategory, NativeMetaTriage, NativeMetaTriageInput, NativeMetaViewFence, NativeMetaMaintenanceReport, NativeMetaVerificationReport } from "./native-meta-contracts.js";
export type { NativeMetaActor };
export const NATIVE_INSTAGRAM_HTTP_PREFIX = "/api/business-workspaces/instagram";
export const NATIVE_INSTAGRAM_CALLBACK_PATH = "/app/instagram-callback.html";
export const NATIVE_INSTAGRAM_POPUP_PROTOCOL = "phantomforce.instagram-oauth.v1";
export const NATIVE_INSTAGRAM_LIMITS = Object.freeze({ recordsPerWorkspace: 20, recordsPerApp: 100, attemptsPerApp: 100, itemsPerRecord: 1000, itemsPerApp: 5000, stageItemsPerApp: 2000,
  mediaPerRecord: 100, mediaPerApp: 1000, metricsPerRecord: 100, metricsPerApp: 1000, metricObservations: 31, cachedActivityPerRecord: 50, cachedActivityPerApp: 1000,
  cachedDataMs: 29 * 86400_000, stateMs: 600_000, candidateMs: 300_000, verificationIntervalMs: 12 * 3600_000, verificationFreshMs: 24 * 3600_000, workerLeaseMs: 60_000, stageMs: 15 * 60_000 });
export type NativeInstagramFeatures = { comments: boolean; media: boolean; analytics: boolean; liveUpdates: boolean };
export type NativeInstagramCoverage = {
  comments: { state: "not_requested" | "not_synced" | "partial" | "unavailable"; committedAt: string | null; windowStart: string | null; windowEnd: string | null; media: number; comments: number; replies: number; scanComplete: boolean; bounded: true; detail: string };
  media: { state: "not_requested" | "not_synced" | "partial" | "unavailable"; observedAt: string | null; windowStart: string | null; windowEnd: string | null; media: number; scanComplete: boolean; bounded: true; detail: string };
  analytics: { state: "not_requested" | "not_synced" | "partial" | "unavailable"; observedAt: string | null; rangeStart: string | null; rangeEnd: string | null; detail: string };
  liveUpdates: { state: "not_requested" | "not_subscribed" | "ready" | "attention"; confirmedAt: string | null; detail: string };
};
export type NativeInstagramRow = { recordId: string; version: number; state: "connected" | "attention"; features: NativeInstagramFeatures; displayName: string | null; sourceUrl: string | null; appKey: string | null;
  cacheRevision: number | null; verifiedAt: string | null; verificationDeadlineAt: string | null; dataExpiresAt: string | null; access: { read: boolean; manage: boolean; sync: boolean; triage: boolean };
  autoSync: { enabled: boolean; paused: boolean; reason: string | null }; shareWithWorkspace: boolean; coverage: NativeInstagramCoverage; sendReady: false; publishReady: false };
export type NativeInstagramSelectionOption = { selectionKey: string; displayName: string; commentsAvailable: boolean; mediaAvailable: boolean; analyticsAvailable: boolean; liveUpdatesAvailable: boolean };
export type NativeInstagramAttemptView = { attemptId: string; attemptVersion: number; intent: "connect" | "reconnect"; recordId: string | null; phase: "pending" | "exchanging" | "selecting" | "installing" | "completed" | "failed" | "cancelled";
  expiresAt: number; needsRecovery: boolean; requiresFreshAuthorization: boolean; message: string; options: NativeInstagramSelectionOption[] };
export type NativeInstagramIndex = { ok: true; tenant_id: string; canManage: boolean; readiness: NativeMetaReadiness; apps: Array<{ appKey: string; label: string; features: NativeInstagramFeatures }>; records: NativeInstagramRow[]; pendingAuthorizations: NativeInstagramAttemptView[] };
export type NativeInstagramStartInput = { appKey: string; intent: "connect" | "reconnect"; recordId?: string; expectedConnectionVersion: number; features: NativeInstagramFeatures; autoSync: { enabled: boolean }; shareWithWorkspace: boolean };
export type NativeInstagramStartReceipt = { ok: true; tenant_id: string; recordId: string | null; connectionVersion: number; attemptId: string; attemptVersion: number; state: string; authorizationUrl: string; callbackOrigin: string; expiresAt: number };
export type NativeInstagramCompleteInput = { attemptId: string; attemptVersion: number; state: string; code: string };
export type NativeInstagramAttemptReceipt = { ok: true; tenant_id: string; attempt: NativeInstagramAttemptView; recordId: string | null; connectionVersion: number; record: NativeInstagramRow | null; pending: boolean };
export type NativeInstagramSelectInput = { attemptVersion: number; selectionKey: string; expectedConnectionVersion: number };
export type NativeInstagramItem = NativeMetaTriage & { id: string; kind: "comment" | "reply"; version: number; parentId: string | null; title: string; body: string; bodyTruncated: boolean; author: string;
  occurredAt: string; observedAt: string; expiresAt: string; sourceUrl: string | null; verification: "provider_read" | "signed_webhook" };
export type NativeInstagramCount = { state: "ready" | "unavailable" | "not_synced"; value: number | null; observedAt: string | null; expiresAt: string | null; reason: string | null };
export type NativeInstagramMedia = { mediaRef: string; version: number; mediaType: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM"; publishedAt: string; sourceUrl: string; observedAt: string; expiresAt: string; likeCount: NativeInstagramCount };
/** A range total is one snapshot of the exact requested [start,end) range.
 * Only actual time_series observations have provider periodEndAt values. */
export type NativeInstagramMetric = { metricRef: string; id: "account_reach" | "account_views" | "account_likes"; label: string; unit: "count"; period: "day"; reportingMode: "time_series" | "total_value";
  state: "ready" | "unavailable" | "not_synced"; reason: string | null; rangeStart: string; rangeEnd: string; observations: Array<{ value: number; periodEndAt: string | null; observedAt: string; expiresAt: string }> };
export type NativeInstagramSyncState = { committedRevision: number; committedAt: string | null; comments: { pending: boolean; canContinue: boolean; paused: boolean; reason: string | null; processedMedia: number }; media: { pending: boolean; canContinue: boolean; paused: boolean; reason: string | null; processedMedia: number } };
export type NativeInstagramItemsReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; items: NativeInstagramItem[]; categories: NativeMetaCategory[]; page: { nextCursor: string | null; truncated: boolean }; coverage: NativeInstagramCoverage; sync: NativeInstagramSyncState };
export type NativeInstagramMediaReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; media: NativeInstagramMedia[]; page: { nextCursor: string | null; truncated: boolean }; coverage: NativeInstagramCoverage; sync: NativeInstagramSyncState };
export type NativeInstagramAnalyticsReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; metrics: NativeInstagramMetric[]; coverage: NativeInstagramCoverage };
export type NativeInstagramSyncInput = { expectedConnectionVersion: number; operation?: "all" | "comments" | "media" | "analytics" };
export type NativeInstagramSyncReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; coverage: NativeInstagramCoverage; sync: NativeInstagramSyncState };
export type NativeInstagramRecordReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; record: NativeInstagramRow | null };
export type NativeInstagramTriageReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; item: NativeInstagramItem };
export type NativeInstagramActivityBatch = { ok: true; tenant_id: string; records: NativeInstagramItemsReceipt[]; unavailable: string[] };
export type NativeInstagramMediaBatch = { ok: true; tenant_id: string; records: NativeInstagramMediaReceipt[]; unavailable: string[] };
export type NativeInstagramAnalyticsBatch = { ok: true; tenant_id: string; records: NativeInstagramAnalyticsReceipt[]; unavailable: string[] };
export type NativeInstagramView = NativeInstagramItemsReceipt | NativeInstagramMediaReceipt | NativeInstagramAnalyticsReceipt | NativeInstagramSyncReceipt | NativeInstagramTriageReceipt | NativeInstagramActivityBatch | NativeInstagramMediaBatch | NativeInstagramAnalyticsBatch;
export type NativeInstagramServiceOptions = NativeFacebookPagesServiceOptions;
export type NativeInstagramQuery = { expectedConnectionVersion: number; limit?: number; cursor?: string };
export interface NativeInstagramService {
  applicationId(): string; list(actor: NativeMetaActor): Promise<NativeInstagramIndex>;
  start(actor: NativeMetaActor, input: NativeInstagramStartInput): Promise<NativeInstagramStartReceipt>;
  complete(actor: NativeMetaActor, input: NativeInstagramCompleteInput): Promise<NativeInstagramAttemptReceipt>;
  attempt(actor: NativeMetaActor, attemptId: string, attemptVersion: number): Promise<NativeInstagramAttemptReceipt>;
  select(actor: NativeMetaActor, attemptId: string, input: NativeInstagramSelectInput): Promise<NativeInstagramAttemptReceipt>;
  cancel(actor: NativeMetaActor, attemptId: string, input: { attemptVersion: number }): Promise<NativeInstagramAttemptReceipt>;
  recover(actor: NativeMetaActor, attemptId: string, input: { attemptVersion: number }): Promise<NativeInstagramAttemptReceipt>;
  items(actor: NativeMetaActor, recordId: string, query: NativeInstagramQuery): Promise<NativeInstagramItemsReceipt>;
  media(actor: NativeMetaActor, recordId: string, query: NativeInstagramQuery): Promise<NativeInstagramMediaReceipt>;
  analytics(actor: NativeMetaActor, recordId: string, query: { expectedConnectionVersion: number }): Promise<NativeInstagramAnalyticsReceipt>;
  sync(actor: NativeMetaActor, recordId: string, input: NativeInstagramSyncInput): Promise<NativeInstagramSyncReceipt>;
  triage(actor: NativeMetaActor, recordId: string, itemId: string, input: NativeMetaTriageInput): Promise<NativeInstagramTriageReceipt>;
  settings(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number; autoSync?: { enabled: boolean }; shareWithWorkspace?: boolean }): Promise<NativeInstagramRecordReceipt>;
  disconnect(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number }): Promise<NativeInstagramRecordReceipt>;
  cachedActivity(actor: NativeMetaActor): Promise<NativeInstagramActivityBatch>; cachedMedia(actor: NativeMetaActor): Promise<NativeInstagramMediaBatch>; cachedAnalytics(actor: NativeMetaActor): Promise<NativeInstagramAnalyticsBatch>;
  prepareViewFence(actor: NativeMetaActor, view: NativeInstagramView): Promise<NativeMetaViewFence>;
  runMaintenanceBatch(input?: { limit?: number; budgetMs?: number }): Promise<NativeMetaMaintenanceReport>;
  runVerificationBatch(input?: { limit?: number; signal?: AbortSignal }): Promise<NativeMetaVerificationReport>;
  /** Internal server hook after an authenticated shared privacy callback. */
  invalidatePrivateEvidence(): void;
  prepareConfigurationChange(): Promise<void>; finishConfigurationChange(): void; close(): Promise<void>;
}
/** PRIVATE reader contract, never serialized by routes. USER and Page tokens
 * have disjoint purposes; operation proofs must bind every field. */
export type NativeInstagramReaderSource = { root: string; appId: string; appEpoch: number; configRevision: number; tenantId: string; recordId: string; connectionVersion: number; epoch: string;
  bindingId: string; bindingRevision: number; cacheRevision: number; authorizationId: string; tokenPurpose: "facebook_user_instagram"; principalId: string; parentPageId: string; instagramId: string; appSecret: string;
  userAccessToken: string; userExpiresAt: number | null; userDataAccessExpiresAt: number | null; pageAccessToken: string; pageExpiresAt: number | null; pageDataAccessExpiresAt: number | null; features: NativeInstagramFeatures; tasks: string[] };
export type NativeInstagramVerification = { verifiedAt: number; displayName: string; sourceUrl: string; userExpiresAt: number | null; userDataAccessExpiresAt: number | null; pageExpiresAt: number | null; pageDataAccessExpiresAt: number | null; capabilities: NativeInstagramFeatures; tasks: string[]; scopes: string[] };
export type NativeInstagramReaderComment = { providerId: string; mediaId: string; parentProviderId: string | null; kind: "comment" | "reply"; body: string; bodyTruncated: boolean; author: string; authorId: string | null; occurredAt: string; observedAt: string; expiresAt: string; sourceUrl: string | null };
export type NativeInstagramReaderMedia = Omit<NativeInstagramMedia, "mediaRef" | "version"> & { providerMediaId: string };
export type NativeInstagramReaderMetric = Omit<NativeInstagramMetric, "metricRef">;
