/** Native Facebook Pages activation contracts. These are DTOs, not authority.
 * Tokens, Graph cursors, provider principals and callback secrets stay server-only.
 * One authenticated encrypted app document owns every provider-derived copy. */
import type { NativeMetaActor } from "./native-meta-foundation.js";
import type { NativeInstagramFeatures } from "./native-instagram-contracts.js";
export type { NativeMetaActor };

export const NATIVE_META_GRAPH_VERSION = "v27.0" as const;
export const NATIVE_META_CALLBACK_PATH = "/app/meta-callback.html";
export const NATIVE_META_POPUP_PROTOCOL = "phantomforce.facebook-oauth.v1";
export const NATIVE_META_HTTP_PREFIX = "/api/business-workspaces/facebook-pages";
export const NATIVE_META_LIMITS = Object.freeze({ recordsPerWorkspace: 20, activeBindingsPerApp: 100, attemptsPerApp: 100,
  itemsPerBinding: 1000, itemsPerApp: 5000, stageItemsPerApp: 2000, metricPointsPerBinding: 1000,
  reactionPostsPerBinding: 100, reactionPostsPerApp: 1000,
  encodedAppBytes: 32 * 1024 * 1024, rawWebhookBytes: 8 * 1024 * 1024, webhookUpdates: 1000,
  stateMs: 600_000, candidateMs: 300_000, verificationIntervalMs: 12 * 3600_000, verificationFreshMs: 24 * 3600_000,
  cachedDataMs: 29 * 86400_000, graphEventDedupMs: 48 * 3600_000, workerLeaseMs: 60_000 });

export type NativeMetaErrorCode = "META_INPUT" | "META_AUTHORITY" | "META_NOT_FOUND" | "META_CONFLICT" | "META_CONFIGURATION"
  | "META_STORAGE" | "META_BUSY" | "META_CAPACITY" | "META_UNAVAILABLE" | "META_TIMEOUT" | "META_CANCELLED"
  | "META_RESPONSE" | "META_AUTH_REQUIRED" | "META_SCOPE_REQUIRED" | "META_PROOF_REQUIRED" | "META_PRIVACY_REPAIR"
  | "META_FRESH_AUTHORIZATION_REQUIRED" | "META_CLOSED";
export type NativeMetaReadiness = { state: "configuration_required" | "ready" | "attention"; canConnect: boolean; message: string };
export type NativeMetaFeatures = { comments: boolean; analytics: boolean; liveUpdates: boolean };
export type NativeMetaStartupState = { ready: boolean; generation: string; message: string };
export type NativeMetaCategory = { id: string; name: string };

/** Optional secrets are preserve-on-omit. First setup requires both. Neither is
 * echoed by configuration reads or successful update receipts. */
export type NativeMetaConfigurationInput = { expectedConfigRevision: number; application: { appId: string; appSecret?: string;
  webhookVerifyToken?: string; graphVersion: typeof NATIVE_META_GRAPH_VERSION; enabled: boolean; features: NativeMetaFeatures; instagramFeatures?: NativeInstagramFeatures } };
export type NativeMetaConfigurationView = { configured: boolean; configRevision: number; appId: string | null;
  authModel: "facebook_page_linked"; graphVersion: typeof NATIVE_META_GRAPH_VERSION; enabled: boolean;
  features: NativeMetaFeatures; secretConfigured: boolean; webhookVerifyTokenConfigured: boolean;
  oauthRedirectUri: string; instagramFeatures?: NativeInstagramFeatures; instagramOauthRedirectUri?: string; webhookUrl: string; deauthorizationUrl: string; deletionUrl: string;
  maintenanceReady: boolean; readiness: NativeMetaReadiness; privacyRepairRequired: boolean };

export type NativeFacebookPageAccess = { read: boolean; manage: boolean; sync: boolean; triage: boolean };
export type NativeFacebookPageCoverage = {
  comments: { state: "not_synced" | "ready" | "partial" | "unavailable"; committedAt: string | null; windowStart: string | null;
    windowEnd: string | null; posts: number; comments: number; replies: number; bounded: boolean; detail: string };
  reviews: { state: "historical_unavailable" | "events_not_subscribed" | "events_ready" | "attention";
    historicalBackfill: false; eventsSince: string | null; detail: string };
  analytics: { state: "not_requested" | "not_synced" | "ready" | "partial" | "unavailable"; committedAt: string | null; detail: string };
  liveUpdates: { state: "not_requested" | "not_subscribed" | "ready" | "attention"; confirmedAt: string | null; detail: string };
};
export type NativeFacebookPageRow = { recordId: string; version: number; state: "connected" | "attention";
  /** Accepted request intent; actual readiness remains in access and coverage. */
  features: NativeMetaFeatures;
  displayName: string | null; sourceUrl: string | null; appKey: string | null; cacheRevision: number | null;
  verifiedAt: string | null; verificationDeadlineAt: string | null; dataExpiresAt: string | null;
  access: NativeFacebookPageAccess; autoSync: { enabled: boolean; paused: boolean; reason: string | null };
  shareWithWorkspace: boolean; coverage: NativeFacebookPageCoverage; sendReady: false; publishReady: false };
export type NativeMetaAttemptPhase = "pending" | "exchanging" | "selecting" | "installing" | "completed" | "failed" | "cancelled";
export type NativeMetaSelectionOption = { selectionKey: string; displayName: string; commentsAvailable: boolean;
  analyticsAvailable: boolean; liveUpdatesAvailable: boolean; reviews: "forward_events_only" | "unavailable" };
export type NativeMetaAttemptView = { attemptId: string; attemptVersion: number; intent: "connect" | "reconnect";
  recordId: string | null; phase: NativeMetaAttemptPhase; expiresAt: number; needsRecovery: boolean;
  requiresFreshAuthorization: boolean; message: string; options: NativeMetaSelectionOption[] };
export type NativeFacebookPagesIndex = { ok: true; tenant_id: string; canManage: boolean; readiness: NativeMetaReadiness;
  apps: Array<{ appKey: string; label: string; features: NativeMetaFeatures }>;
  records: NativeFacebookPageRow[]; pendingAuthorizations: NativeMetaAttemptView[] };
export type NativeMetaStartInput = { appKey: string; intent: "connect" | "reconnect"; recordId?: string;
  expectedConnectionVersion: number; features: NativeMetaFeatures; autoSync: { enabled: boolean }; shareWithWorkspace: boolean };
export type NativeMetaStartReceipt = { ok: true; tenant_id: string; recordId: string | null; connectionVersion: number;
  attemptId: string; attemptVersion: number; state: string; authorizationUrl: string; callbackOrigin: string; expiresAt: number };
export type NativeMetaCompleteInput = { attemptId: string; attemptVersion: number; state: string; code: string };
export type NativeMetaAttemptReceipt = { ok: true; tenant_id: string; attempt: NativeMetaAttemptView;
  recordId: string | null; connectionVersion: number; record: NativeFacebookPageRow | null; pending: boolean };
export type NativeMetaSelectInput = { attemptVersion: number; selectionKey: string; expectedConnectionVersion: number };

export type NativeMetaTriage = { status: "new" | "open" | "waiting" | "resolved"; priority: "normal" | "high";
  categoryId: string; assignee: string; notes: string };
export type NativeFacebookPageItem = NativeMetaTriage & { id: string; kind: "comment" | "reply" | "review";
  version: number; parentId: string | null; title: string; body: string; bodyTruncated: boolean; author: string;
  occurredAt: string; observedAt: string; expiresAt: string; sourceUrl: string | null;
  verification: "provider_read" | "signed_webhook"; recommendation: "positive" | "negative" | null };
export type NativeMetaSyncState = { committedRevision: number; committedAt: string | null;
  stage: { pending: boolean; canContinue: boolean; paused: boolean; reason: string | null; processedItems: number } };
export type NativeFacebookItemsReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number;
  cacheRevision: number; items: NativeFacebookPageItem[]; categories: NativeMetaCategory[];
  page: { nextCursor: string | null; truncated: boolean }; coverage: NativeFacebookPageCoverage; sync: NativeMetaSyncState };
export type NativeFacebookSyncReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number;
  cacheRevision: number; coverage: NativeFacebookPageCoverage; sync: NativeMetaSyncState };
export type NativeMetaMetricId = "page_follows" | "page_media_view" | "page_post_engagements";
export type NativeMetaMetricPoint = { reportingDate: string; periodEndAt: string; value: number; observedAt: string; expiresAt: string };
export type NativeMetaMetric = { id: NativeMetaMetricId; label: string; unit: "count"; semantics: "snapshot" | "flow";
  period: "day"; reportingTime: "provider_period_end"; state: "ready" | "unavailable" | "not_synced";
  reason: string | null; points: NativeMetaMetricPoint[] };
export type NativeFacebookAnalyticsReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number;
  cacheRevision: number; metrics: NativeMetaMetric[]; coverage: NativeFacebookPageCoverage };
/** Independent lifetime snapshots. LIKE includes Care; neither count is a daily
 * flow, unique-person list, or an atomic part of the other count. */
export type NativeFacebookReactionCount = { state: "ready" | "unavailable" | "not_synced"; value: number | null;
  observedAt: string | null; expiresAt: string | null; reason: string | null };
export type NativeFacebookPostReaction = { postRef: string; version: number; publishedAt: string; sourceUrl: string;
  /** Observation of the post identity. Each count has its own timestamps. */
  observedAt: string; expiresAt: string; totalReactions: NativeFacebookReactionCount; likesIncludingCare: NativeFacebookReactionCount };
export type NativeFacebookReactionCoverage = { state: "not_requested" | "not_synced" | "partial" | "unavailable";
  observedAt: string | null; windowStart: string | null; windowEnd: string | null; postsObserved: number; postsUnavailable: number;
  scanComplete: boolean; bounded: true; completePageHistory: false; detail: string };
export type NativeFacebookReactionSyncState = { pending: boolean; canContinue: boolean; paused: boolean; reason: string | null; processedPosts: number };
export type NativeFacebookPostReactionsReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number;
  cacheRevision: number; posts: NativeFacebookPostReaction[]; page: { nextCursor: string | null; truncated: boolean };
  coverage: NativeFacebookReactionCoverage; sync: NativeFacebookReactionSyncState };
export type NativeFacebookPostReactionsSyncReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number;
  cacheRevision: number; coverage: NativeFacebookReactionCoverage; sync: NativeFacebookReactionSyncState };
export type NativeMetaPostReactionsBatch = { ok: true; tenant_id: string; records: NativeFacebookPostReactionsReceipt[]; unavailable: string[] };
export type NativeMetaTriageInput = { expectedConnectionVersion: number; expectedCacheRevision: number; expectedItemVersion: number;
  patch: Partial<NativeMetaTriage> };
export type NativeMetaTriageReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; cacheRevision: number; item: NativeFacebookPageItem };
export type NativeMetaRecordReceipt = { ok: true; tenant_id: string; recordId: string; connectionVersion: number; record: NativeFacebookPageRow | null };
export type NativeMetaSettingsInput = { expectedConnectionVersion: number; autoSync?: { enabled: boolean }; shareWithWorkspace?: boolean };

/** Request-local adapters may project these committed DTOs. No generic Inbox or
 * analytics persistence of names, messages, identities, native points or notes. */
export type NativeMetaActivityBatch = { ok: true; tenant_id: string; records: NativeFacebookItemsReceipt[]; unavailable: string[] };
export type NativeMetaAnalyticsBatch = { ok: true; tenant_id: string; records: NativeFacebookAnalyticsReceipt[]; unavailable: string[] };
/** Trusted request-local final fence. The view must be the actual service-issued
 * object, never a clone/body. Prepare after other adapters; run assertCurrent
 * synchronously after the final outer permission await, with no later awaits. */
export type NativeMetaViewFence = { assertCurrent: (access?: { canManage: boolean }) => void };

/** These interfaces are internal server boundaries, never serialized authority. */
export type NativeMetaCallbackContext = { root: string; appId: string; appEpoch: number; configRevision: number; appSecret: string };
declare const webhookProofBrand: unique symbol, signedProofBrand: unique symbol;
export type NativeMetaWebhookProof = Readonly<{ [webhookProofBrand]: true }>;
export type NativeMetaSignedRequestProof = Readonly<{ [signedProofBrand]: true }>;
export type NativeMetaWebhookInput = { rawBody: Uint8Array; signature: string };
export type NativeMetaSignedRequestInput = { signedRequest: string };
export type NativeMetaSignedCallbackKind = "deauthorization" | "data_deletion";
export type NativeMetaVerifiedWebhook = { payload: Record<string, unknown>; payloadDigest: string; receivedAt: number };
export type NativeMetaVerifiedSignedRequest = { subject: { kind: "facebook_login_asid"; id: string }; payloadDigest: string; issuedAt: number | null; receivedAt: number };
export type NativeMetaCallbackProofServices = {
  verifyWebhook(input: NativeMetaWebhookInput, context: NativeMetaCallbackContext, now?: () => number): NativeMetaWebhookProof;
  assertWebhook(proof: NativeMetaWebhookProof, context: NativeMetaCallbackContext, now?: () => number): NativeMetaVerifiedWebhook;
  verifySignedRequest(input: NativeMetaSignedRequestInput & { kind: NativeMetaSignedCallbackKind }, context: NativeMetaCallbackContext, now?: () => number): NativeMetaSignedRequestProof;
  assertSignedRequest(kind: NativeMetaSignedCallbackKind, proof: NativeMetaSignedRequestProof, context: NativeMetaCallbackContext, now?: () => number): NativeMetaVerifiedSignedRequest;
};
export type NativeMetaWebhookReceipt = { accepted: true; duplicate: boolean; acceptedUpdates: number; ignoredUpdates: number; coverageGap: boolean };
export type NativeMetaDeletionReceipt = { accepted: true; confirmationCode: string; statusUrl: string;
  state: "processing" | "complete" | "repair_required"; privacyComplete: boolean };
export type NativeMetaDeletionStatus = { state: "processing" | "complete" | "repair_required"; message: string; updatedAt: string };
export type NativeMetaMaintenanceReport = { visited: number; removed: number; remaining: number; unavailable: number; providerCalled: false };
export type NativeMetaVerificationReport = { visited: number; verified: number; paused: number; unavailable: number; providerCalled: boolean };
export type NativeMetaPendingReceipt = { path: string; sha256: string; byteLength: number };
export type NativeMetaAppInspection = { appId: string; revision: number; configRevision: number; appEpoch: number;
  path: string; lockPath: string; pending: NativeMetaPendingReceipt | null; privacyRepairRequired: boolean };

export type NativeFacebookPagesServiceOptions = { root: string; encryption: { secret: string; keyId: string }; appId: string;
  publicOrigin: "https://app.phantomforce.online" | "https://admin.phantomforce.online";
  now?: () => number; fetcher?: typeof fetch; callbackProofs: NativeMetaCallbackProofServices;
  startup: () => NativeMetaStartupState;
  authorizePlatformOwner: (actor: NativeMetaActor) => boolean | Promise<boolean>;
  authorizeWorkspace: (actor: NativeMetaActor, action: "read" | "manage") => boolean | Promise<boolean>;
  authorizeApprover: (userId: string, tenantId: string) => boolean | Promise<boolean>;
  categories: (tenantId: string) => Promise<NativeMetaCategory[]>;
  /** Internal same-controller privacy hook; never serialized or user supplied. */
  onVerifiedPrivateMutation?: () => void };

export interface NativeFacebookPagesService {
  applicationId(): string;
  configuration(actor: NativeMetaActor): Promise<NativeMetaConfigurationView>;
  configure(actor: NativeMetaActor, input: NativeMetaConfigurationInput): Promise<NativeMetaConfigurationView>;
  list(actor: NativeMetaActor): Promise<NativeFacebookPagesIndex>;
  start(actor: NativeMetaActor, input: NativeMetaStartInput): Promise<NativeMetaStartReceipt>;
  complete(actor: NativeMetaActor, input: NativeMetaCompleteInput): Promise<NativeMetaAttemptReceipt>;
  attempt(actor: NativeMetaActor, attemptId: string, attemptVersion: number): Promise<NativeMetaAttemptReceipt>;
  select(actor: NativeMetaActor, attemptId: string, input: NativeMetaSelectInput): Promise<NativeMetaAttemptReceipt>;
  cancel(actor: NativeMetaActor, attemptId: string, input: { attemptVersion: number }): Promise<NativeMetaAttemptReceipt>;
  recover(actor: NativeMetaActor, attemptId: string, input: { attemptVersion: number }): Promise<NativeMetaAttemptReceipt>;
  items(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number; limit?: number; cursor?: string }): Promise<NativeFacebookItemsReceipt>;
  analytics(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number }): Promise<NativeFacebookAnalyticsReceipt>;
  postReactions(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number; limit?: number; cursor?: string }): Promise<NativeFacebookPostReactionsReceipt>;
  syncPostReactions(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number }): Promise<NativeFacebookPostReactionsSyncReceipt>;
  cachedPostReactions(actor: NativeMetaActor): Promise<NativeMetaPostReactionsBatch>;
  sync(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number }): Promise<NativeFacebookSyncReceipt>;
  triage(actor: NativeMetaActor, recordId: string, itemId: string, input: NativeMetaTriageInput): Promise<NativeMetaTriageReceipt>;
  settings(actor: NativeMetaActor, recordId: string, input: NativeMetaSettingsInput): Promise<NativeMetaRecordReceipt>;
  disconnect(actor: NativeMetaActor, recordId: string, input: { expectedConnectionVersion: number }): Promise<NativeMetaRecordReceipt>;
  cachedActivity(actor: NativeMetaActor): Promise<NativeMetaActivityBatch>;
  cachedAnalytics(actor: NativeMetaActor): Promise<NativeMetaAnalyticsBatch>;
  prepareViewFence(actor: NativeMetaActor, view: NativeMetaActivityBatch | NativeMetaAnalyticsBatch | NativeMetaTriageReceipt | NativeFacebookItemsReceipt | NativeFacebookPostReactionsReceipt | NativeFacebookPostReactionsSyncReceipt | NativeMetaPostReactionsBatch): Promise<NativeMetaViewFence>;
  verifyWebhookChallenge(input: { mode: string; challenge: string; verifyToken: string }): Promise<string>;
  acceptWebhook(input: NativeMetaWebhookInput): Promise<NativeMetaWebhookReceipt>;
  acceptDeauthorization(input: NativeMetaSignedRequestInput): Promise<{ accepted: true; privacyComplete: boolean }>;
  acceptDataDeletion(input: NativeMetaSignedRequestInput): Promise<NativeMetaDeletionReceipt>;
  deletionStatus(confirmationCode: string): Promise<NativeMetaDeletionStatus>;
  inspectStartup(input: { quiescent: true }): Promise<NativeMetaAppInspection | null>;
  runMaintenanceBatch(input?: { limit?: number; budgetMs?: number }): Promise<NativeMetaMaintenanceReport>;
  runVerificationBatch(input?: { limit?: number; signal?: AbortSignal }): Promise<NativeMetaVerificationReport>;
  prepareConfigurationChange(): Promise<void>;
  finishConfigurationChange(): void;
  close(): Promise<void>;
}
