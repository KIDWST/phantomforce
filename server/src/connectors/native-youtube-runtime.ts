/** Workspace-scoped native YouTube. HTTP fields are never grant identities,
 * provider proofs, private continuations, or current membership authority. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { stat } from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { createGoogleGrantLifecycle, type GoogleLifecycleHumanActor } from "./google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantDocumentPath, type GoogleGrantBinding } from "./google-grant-vault.js";
import { loadCurrentGmailMailboxSession, loadCurrentGmailMailboxApprover } from "./gmail-mailbox-access.js";
import { configuredGoogleOAuthClients, exchangeGoogleOAuthCode, type GoogleOAuthTransportOptions } from "./google-oauth-client.js";
import { createGoogleOAuthStart, consumeGoogleOAuthState } from "./google-oauth-state.js";
import { nativeGooglePrivateRoots } from "./native-gmail-paths.js";
import { createNativeYouTubeSlotStore, nativeYouTubeSlotRegistryWriteReceipts, type NativeYouTubeActive, type NativeYouTubeAttempt, type NativeYouTubeConnectionRecord, type NativeYouTubeRecordCommand, type NativeYouTubeSlot } from "./native-youtube-store.js";
import { nativeYouTubeRegistryActiveFields, nativeYouTubeRegistryAttemptFields, nativeYouTubeSlotDigest } from "./native-google-registry.js";
import { runNativeGoogleRegistryMaintenance } from "./native-google-registry-maintenance.js";
import { youtubeWorkspaceFamilyId, youtubeWorkspaceCachePath, type YouTubeWorkspaceTriage } from "./youtube-workspace-cache.js";
import type { readYouTubeWorkspaceCache } from "./youtube-workspace-cache.js";
import { discoverNativeYouTubeChannels, verifyNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { readNativeYouTubeComments, type NativeYouTubeCommentsContinuation } from "./native-youtube-comments.js";
import { readNativeYouTubeAnalytics } from "./native-youtube-analytics.js";
import { verifyNativeYouTubeRefresh } from "./native-youtube-refresh.js";
import { runNativeYouTubeVerificationBatch } from "./native-youtube-verification-worker.js";

const integer = z.number().int().nonnegative().safe(), id = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const reference = z.string().regex(/^[\x21-\x7e]{1,180}$/u), tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u).refine(value => value !== "occasionally-odd");
const context = z.object({ tenantId: tenant, userId: reference, authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u) }).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value);
export type NativeYouTubeRequestContext = z.infer<typeof context>;
export type NativeYouTubeViewAccess = { canManage: boolean };
type CachedYouTube = Awaited<ReturnType<typeof readYouTubeWorkspaceCache>>;
export type NativeYouTubeCommentDto = CachedYouTube["comments"][number]["comment"] & { version: number; triage: YouTubeWorkspaceTriage; observedAt: string; expiresAt: string };
export type NativeYouTubeActivityBatchRecord = { recordId: string; connectionVersion: number; cacheRevision: number; title: string | null; channelId: string; items: NativeYouTubeCommentDto[]; coverage: CachedYouTube["commentsCoverage"]; stagePending: boolean; truncated: boolean };
export type NativeYouTubeAnalyticsBatchRecord = { recordId: string; connectionVersion: number; cacheRevision: number; title: string | null; channelId: string; observations: CachedYouTube["analytics"]; coverage: CachedYouTube["analyticsCoverage"] };
export type NativeYouTubeRuntimeOptions = { env?: Record<string, string | undefined>; enabled?: boolean; now?: () => number; transport?: GoogleOAuthTransportOptions;
  maintenanceReady?: () => boolean; coverage?: (projectId: string) => "complete-managed" | "unknown";
  allowedOrigins?: string[]; callbackPaths?: string[]; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  loadCurrentApprover?: typeof loadCurrentGmailMailboxApprover;
  categories?: (tenantId: string) => Promise<Array<{ id: string; name: string; active?: boolean }>> };
const messages: Record<string, string> = {
  NATIVE_YOUTUBE_INPUT: "Check the YouTube request fields.", NATIVE_YOUTUBE_ACCESS: "Current workspace access is required.",
  NATIVE_YOUTUBE_MANAGER: "A current workspace owner or administrator is required.", NATIVE_YOUTUBE_SETUP: "Native YouTube needs administrator setup before connecting or syncing.",
  NATIVE_YOUTUBE_CONFLICT: "The YouTube connection changed. Refresh before retrying.", NATIVE_YOUTUBE_PENDING: "This YouTube authorization is already in progress.",
  NATIVE_YOUTUBE_ATTEMPT: "This YouTube authorization is unavailable or expired. Start again.", NATIVE_YOUTUBE_ACCOUNT: "Use the connected Google account and selected channel to reconnect.",
  NATIVE_YOUTUBE_DUPLICATE: "This channel is already connected to this workspace. Reconnect its existing record.", NATIVE_YOUTUBE_SELECTION: "Select a single channel during Google authorization, then try again.",
  NATIVE_YOUTUBE_REFRESH_REQUIRED: "A new offline Google authorization is required before this channel can be connected.",
  FRESH_AUTHORIZATION_REQUIRED: "Start a fresh Google authorization. The previous channel connection was preserved.",
  NATIVE_YOUTUBE_UNAVAILABLE: "YouTube is unavailable. Its committed data was preserved.", NATIVE_YOUTUBE_SYNC: "YouTube sync could not finish. Its committed data was preserved.",
};
export class NativeYouTubeRuntimeError extends Error { constructor(readonly code: string, readonly statusCode = 409) { super(messages[code] || messages.NATIVE_YOUTUBE_UNAVAILABLE); this.name = "NativeYouTubeRuntimeError"; } }
function fail(code: string, status = 409): never { throw new NativeYouTubeRuntimeError(code, status); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const result = schema.safeParse(value); if (!result.success) fail("NATIVE_YOUTUBE_INPUT", 400); return result.data; }
const hash = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const newId = () => randomBytes(32).toString("base64url");
const terminal = (attempt: NativeYouTubeAttempt) => ["completed", "failed", "cancelled"].includes(attempt.phase);
const family = (active: NativeYouTubeActive) => youtubeWorkspaceFamilyId(active.youtube);
const actorOf = (ctx: NativeYouTubeRequestContext): GoogleLifecycleHumanActor => ({ kind: "human", actorId: ctx.userId, sessionId: ctx.authSessionId });
const pacificDay = (time: number) => { const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time); return ["year", "month", "day"].map(type => parts.find(part => part.type === type)!.value).join("-"); };

export function createNativeYouTubeRuntime(options: NativeYouTubeRuntimeOptions = {}) {
  const env = Object.freeze({ ...(options.env || process.env) }), now = options.now || Date.now, transport = Object.freeze({ ...options.transport, now });
  const clients = configuredGoogleOAuthClients(env), roots = nativeGooglePrivateRoots(env), loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, categoryLoader = options.categories, loadApprover = options.loadCurrentApprover || loadCurrentGmailMailboxApprover;
  const enabled = options.enabled === undefined ? env.PHANTOMFORCE_NATIVE_YOUTUBE_ENABLED === "true" : options.enabled === true;
  const origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], callbacks = [...(options.callbackPaths || ["/app/google-mailbox-callback.html"])];
  const maintenanceReady = options.maintenanceReady || (() => false), coverage = options.coverage || (() => env.PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE === "complete-managed" ? "complete-managed" : "unknown");
  const projects = new Map<string, ReturnType<typeof createGoogleGrantLifecycle>>(), mutations = new Set<symbol>(), executions = new Set<string>();
  let store: ReturnType<typeof createNativeYouTubeSlotStore> | undefined, closed = false, changing = false, abort = new AbortController(), verificationProject = 0;
  type ViewRecord = { record: NativeYouTubeConnectionRecord; cacheRevision: number };
  type IssuedView = { ctx: NativeYouTubeRequestContext; records: ViewRecord[] };
  const issuedViews = new WeakMap<object, IssuedView>();
  const stamp = () => new Date(now()).toISOString();
  const stateOptions = { root: roots.state, secret: env.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, now };
  const slotStore = () => store ||= createNativeYouTubeSlotStore({ root: roots.attempts, env, now, registryProjects: roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) });
  function callbackAllowed(client: (typeof clients)[number]) { const url = new URL(client.redirectUri); return origins.includes(url.origin) && callbacks.includes(url.pathname); }
  const supportsYouTube = (row: (typeof clients)[number]) => row.features.includes("youtube-analytics") || row.features.includes("youtube-inbox");
  function clientFor(key: string) { const client = clients.find(row => row.key === key && supportsYouTube(row) && callbackAllowed(row)); if (!client) fail("NATIVE_YOUTUBE_SETUP", 503); return client; }
  function readiness() {
    const secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET, key = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID;
    const configured = typeof secret === "string" && secret.length >= 32 && secret.length <= 4096 && secret.trim() === secret && !/[\u0000-\u001f\u007f]/u.test(secret)
      && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u.test(key || "") && clients.some(row => supportsYouTube(row) && callbackAllowed(row));
    if (closed || changing || !configured || !enabled) return { state: "configuration_required" as const, canConnect: false, message: "Native YouTube needs administrator setup." };
    if (!maintenanceReady() || clients.some(row => coverage(row.projectId) !== "complete-managed")) return { state: "attention" as const, canConnect: false, message: "Native YouTube maintenance or connection coverage needs administrator review." };
    return { state: "ready" as const, canConnect: true, message: "Connect a selected channel for comments and daily analytics." };
  }
  const ready = () => { if (!readiness().canConnect) fail("NATIVE_YOUTUBE_SETUP", 503); };
  async function human(raw: NativeYouTubeRequestContext, manage = true) {
    if (closed || changing) fail("NATIVE_YOUTUBE_SETUP", 503);
    const ctx = checked(context, raw), fresh = await loadSession(ctx.authSessionId), rows = fresh?.memberships?.filter(row => row.orgId === ctx.tenantId) || [];
    if (!fresh || fresh.userId !== ctx.userId || fresh.authSessionId !== ctx.authSessionId || fresh.id !== "db:" + ctx.authSessionId || rows.length !== 1) fail("NATIVE_YOUTUBE_ACCESS", 403);
    const canManage = ["owner", "admin"].includes(rows[0].role); if (manage && !canManage) fail("NATIVE_YOUTUBE_MANAGER", 403);
    return { ctx, actor: actorOf(ctx), canManage };
  }
  function project(projectId: string) {
    const existing = projects.get(projectId); if (existing) return existing;
    const path = roots.projects.find(row => row.projectId === projectId); if (!path) fail("NATIVE_YOUTUBE_SETUP", 503);
    const coordinator = createGoogleGrantLifecycle({ root: path.lifecycle, env, now, vault: { root: path.vault, env, now }, youtube: { root: path.youtube, verifyApprover: async (userId, tenantId) => {
      if (closed || changing) return false; const current = await loadApprover(userId, tenantId);
      return !closed && !changing && Boolean(current && current.userId === userId && current.tenantId === tenantId && ["owner", "admin"].includes(current.role));
    } }, nativeRegistry: { gmailRoot: roots.attempts },
      registry: { projectId, revision: 1, clientIds: clients.filter(row => row.projectId === projectId).map(row => row.clientId).sort(), legacyCoverage: coverage(projectId) },
      authorize: async ({ actor, tenantIds }) => {
        if (closed || changing || actor.kind !== "human") return false;
        const current = await loadSession(actor.sessionId); if (!current || current.userId !== actor.actorId || current.authSessionId !== actor.sessionId || current.id !== "db:" + actor.sessionId) return false;
        return tenantIds.every(tenantId => { const rows = current.memberships?.filter(row => row.orgId === tenantId) || []; return rows.length === 1 && ["owner", "admin"].includes(rows[0].role); });
      } }); projects.set(projectId, coordinator); return coordinator;
  }
  function recordOf(slot: NativeYouTubeSlot, recordId: string, expectedVersion?: number) {
    const record = slot.records.find(row => row.recordId === checked(id, recordId)); if (!record || expectedVersion !== undefined && record.connectionVersion !== expectedVersion) fail("NATIVE_YOUTUBE_CONFLICT"); return record;
  }
  async function currentRecord(ctx: NativeYouTubeRequestContext, recordId: string, expectedVersion?: number) { const owner = await human(ctx), slot = await slotStore().read(owner.ctx.tenantId); return { owner, slot, record: recordOf(slot, recordId, expectedVersion) }; }
  async function assertCurrent(ctx: NativeYouTubeRequestContext, previous: NativeYouTubeConnectionRecord) {
    const current = recordOf(await slotStore().read(ctx.tenantId), previous.recordId, previous.connectionVersion);
    if (hash(current.active) !== hash(previous.active)) fail("NATIVE_YOUTUBE_CONFLICT"); await human(ctx);
  }
  async function update(ctx: NativeYouTubeRequestContext, slot: NativeYouTubeSlot, record: NativeYouTubeConnectionRecord, command: NativeYouTubeRecordCommand) {
    await human(ctx); return slotStore().updateRecord(ctx.tenantId, record.recordId, { expectedRevision: slot.revision, expectedConnectionVersion: record.connectionVersion, expectedPendingVersion: record.pendingVersion }, command);
  }
  async function registryReady(coordinator: ReturnType<typeof project>) {
    await coordinator.initialize(); const result = await runNativeGoogleRegistryMaintenance(coordinator, { root: roots.attempts, env, now, registryProjects: roots.projects.map(row => ({ projectId: row.projectId, gateRoot: row.lifecycle })), limit: 1, budgetMs: 5000, forceCoverage: true });
    if (!result.coverageReady || result.unavailable) fail("NATIVE_YOUTUBE_UNAVAILABLE", 503);
  }
  async function registeredUpdate(owner: Awaited<ReturnType<typeof human>>, slot: NativeYouTubeSlot, record: NativeYouTubeConnectionRecord, command: NativeYouTubeRecordCommand,
    admission: { binding: GoogleGrantBinding; authorizationFence: NonNullable<NativeYouTubeAttempt["authorizationFence"]>; authorizationReceipt?: unknown; tokens?: unknown; authorizationAttemptVersion?: number }) {
    const component = command.type === "publish_install" ? "active" : "attempt";
    const attempt = command.type === "begin_attempt" ? command.attempt : command.type === "patch_attempt" ? { ...record.attempt!, ...command.patch } : null;
    const providerFields = command.type === "publish_install" ? nativeYouTubeRegistryActiveFields(command.active) : attempt ? nativeYouTubeRegistryAttemptFields(attempt) : fail("NATIVE_YOUTUBE_CONFLICT");
    const { binding, ...proof } = admission;
    const coordinator = project(binding.identity.projectId), prepared = await coordinator.prepareNativeYouTubeRegistryWrite(owner.actor, binding, { recordId: record.recordId, feature: attempt?.feature || record.attempt!.feature,
      providerFields, instanceId: newId(), expectedSlotRevision: slot.revision, ...proof });
    if (prepared.instance.kind !== "youtube" || prepared.instance.component !== component) fail("NATIVE_YOUTUBE_CONFLICT");
    await human(owner.ctx);
    const saved = await slotStore().updateRecord(owner.ctx.tenantId, record.recordId, { expectedRevision: slot.revision, expectedConnectionVersion: record.connectionVersion, expectedPendingVersion: record.pendingVersion, registryWrites: [{ instance: prepared.instance, permit: prepared.permit }] }, command);
    for (const receipt of nativeYouTubeSlotRegistryWriteReceipts(saved)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
    return saved;
  }
  function attemptFor(record: NativeYouTubeConnectionRecord, attemptId: string, attemptVersion: number, ctx?: NativeYouTubeRequestContext) {
    const attempt = record.attempt;
    if (!attempt || attempt.id !== checked(id, attemptId) || attempt.version !== checked(integer.positive(), attemptVersion) || ctx && (attempt.actorId !== ctx.userId || attempt.sessionHash !== hash(ctx.authSessionId))) fail("NATIVE_YOUTUBE_ATTEMPT", 403);
    return attempt;
  }
  async function failAttempt(ctx: NativeYouTubeRequestContext, recordId: string, original: NativeYouTubeAttempt, clear = false) {
    const fresh = await currentRecord(ctx, recordId, original.expectedConnectionVersion), attempt = attemptFor(fresh.record, original.id, original.version);
    if (!["exchanging", "installing"].includes(attempt.phase)) fail("NATIVE_YOUTUBE_CONFLICT");
    let slot = await update(ctx, fresh.slot, fresh.record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { phase: "failed", authorizationUrl: null, errorCode: "FRESH_AUTHORIZATION_REQUIRED" } });
    if (clear) { const record = recordOf(slot, recordId); slot = await update(ctx, slot, record, { type: "clear_attempt", attemptId: attempt.id, attemptVersion: attempt.version }); }
    return slot;
  }
  async function installedReceipt(ctx: NativeYouTubeRequestContext, slot: NativeYouTubeSlot, recordId: string, attemptId: string, attemptVersion: number) {
    const record = recordOf(slot, recordId), attempt = attemptFor(record, attemptId, attemptVersion);
    if (attempt.phase !== "completed" || record.connectionVersion !== attempt.expectedConnectionVersion + 1 || !record.active || !attempt.candidate || googleGrantBindingId(record.active.binding) !== googleGrantBindingId(attempt.candidate.binding)) fail("NATIVE_YOUTUBE_CONFLICT");
    const connection = await descriptor(ctx, record); await assertCurrent(ctx, record); if (!connection?.readReady) fail("NATIVE_YOUTUBE_UNAVAILABLE", 503);
    return { ok: true as const, tenant_id: ctx.tenantId, recordId, attemptId, attemptVersion, connectionVersion: record.connectionVersion, received: true as const, connection };
  }
  async function finalizeInstall(ctx: NativeYouTubeRequestContext, recordId: string, original: NativeYouTubeAttempt, channelProof: VerifiedNativeYouTubeChannel) {
    let value = await currentRecord(ctx, recordId, original.expectedConnectionVersion), attempt = attemptFor(value.record, original.id, original.version), candidate = attempt.candidate;
    if (attempt.phase !== "installing" || !candidate?.finalCredentialRevision) fail("NATIVE_YOUTUBE_CONFLICT");
    const coordinator = project(attempt.projectId), installed = await coordinator.completeYouTubeInstall(value.owner.actor, candidate.binding, candidate.youtube, { recordId, authorizationAttemptVersion: attempt.version, epoch: candidate.epoch,
      expectedCredentialRevision: candidate.finalCredentialRevision, expectedBindingRevision: Number(candidate.youtube.revision), channelProof });
    if (!installed.installed) fail("FRESH_AUTHORIZATION_REQUIRED");
    let metadata = await coordinator.youtubeMetadata(value.owner.actor, candidate.binding);
    await coordinator.updateYouTubeProfile(value.owner.actor, candidate.binding, family({ youtube: installed.youtube } as NativeYouTubeActive), { expectedRevision: metadata.cacheRevision, profile: { channelId: channelProof.channelId, title: channelProof.title, description: channelProof.description, verifiedAt: channelProof.verifiedAt } });
    metadata = await coordinator.youtubeMetadata(value.owner.actor, candidate.binding);
    value = await currentRecord(ctx, recordId, original.expectedConnectionVersion); attempt = attemptFor(value.record, original.id, original.version); candidate = attempt.candidate;
    if (attempt.phase !== "installing" || !candidate?.finalCredentialRevision) fail("NATIVE_YOUTUBE_CONFLICT");
    const active: NativeYouTubeActive = { clientKey: attempt.clientKey, projectId: attempt.projectId, binding: candidate.binding, youtube: installed.youtube, groupEpoch: installed.groupEpoch, epoch: installed.epoch,
      feature: attempt.feature, status: "connected", committedRevision: metadata.cacheRevision, verifiedCredentialRevision: candidate.finalCredentialRevision, lastSyncedAt: value.record.active?.lastSyncedAt || null, lastErrorCode: null };
    const fence = await coordinator.captureAuthorizationFence(value.owner.actor, { tenantId: ctx.tenantId, clientId: candidate.binding.identity.clientId });
    const saved = await registeredUpdate(value.owner, value.slot, value.record, { type: "publish_install", attemptId: attempt.id, attemptVersion: attempt.version, active }, { binding: candidate.binding, authorizationFence: fence });
    await coordinator.completeYouTubePublication(value.owner.actor, candidate.binding, { recordId, authorizationAttemptVersion: attempt.version });
    return installedReceipt(ctx, saved, recordId, attempt.id, attempt.version);
  }
  async function descriptor(ctx: NativeYouTubeRequestContext, record: NativeYouTubeConnectionRecord) {
    const active = record.active; let verificationLost = false, pending = record.attempt && !terminal(record.attempt) ? { attemptId: record.attempt.id, attemptVersion: record.attempt.version, phase: record.attempt.phase as string,
      expiresAt: record.attempt.expiresAt, needsRecovery: ["exchanging", "installing"].includes(record.attempt.phase) && !executions.has(record.attempt.id) } : undefined;
    let currentAuthorization: Awaited<ReturnType<ReturnType<typeof project>["youtubeAuthorizationStatus"]>> | null = null;
    if (active) try { currentAuthorization = await project(active.projectId).youtubeAuthorizationStatus(actorOf(ctx), active.binding, { recordId: record.recordId });
      verificationLost = currentAuthorization.verificationLost || currentAuthorization.verificationDeadlineAt !== null && currentAuthorization.verificationDeadlineAt <= now();
    } catch { /* Metadata gate below remains authoritative for readable data. */ }
    if (active && record.attempt?.phase === "completed" && record.attempt.candidate && googleGrantBindingId(record.attempt.candidate.binding) === googleGrantBindingId(active.binding)) {
      if (!currentAuthorization || currentAuthorization.phase !== "published" || !currentAuthorization.previousRetired) pending = { attemptId: record.attempt.id, attemptVersion: record.attempt.version, phase: currentAuthorization ? "retiring" : "installing", expiresAt: record.attempt.expiresAt, needsRecovery: !executions.has(record.attempt.id) };
    }
    if (!active) return pending ? { recordId: record.recordId, version: record.connectionVersion, provider: "youtube" as const, clientKey: record.attempt!.clientKey, status: "attention", channelId: null, title: null,
      readReady: false, commentsReady: false, analyticsReady: false, hasConnection: false, syncReady: false, sendReady: false, cache: { revision: 0, lastSyncedAt: null, commentsCoverage: null, analyticsCoverage: null, stagePending: false }, pendingAuthorization: pending } : null;
    const owner = await human(ctx); let metadata: Awaited<ReturnType<ReturnType<typeof project>["youtubeMetadata"]>>;
    try { metadata = await project(active.projectId).youtubeMetadata(owner.actor, active.binding); }
    catch { await human(ctx); return { recordId: record.recordId, version: record.connectionVersion, provider: "youtube" as const, clientKey: active.clientKey, status: verificationLost ? "needs_reauthorization" : "attention", channelId: null, title: null, hasConnection: true,
      readReady: false, commentsReady: false, analyticsReady: false, syncReady: false, sendReady: false, cache: { revision: 0, lastSyncedAt: null, commentsCoverage: null, analyticsCoverage: null, stagePending: false }, ...(pending ? { pendingAuthorization: pending } : {}) }; }
    if (metadata.groupEpoch !== active.groupEpoch || metadata.epoch !== active.epoch || metadata.youtube.revision !== active.youtube.revision) fail("NATIVE_YOUTUBE_CONFLICT");
    return { recordId: record.recordId, version: record.connectionVersion, provider: "youtube" as const, clientKey: active.clientKey, status: currentAuthorization?.verificationAutomationPaused ? "attention" : active.status, verificationPaused: currentAuthorization?.verificationAutomationPaused === true, channelId: active.youtube.channelId, title: metadata.profile?.title || null, hasConnection: true,
      readReady: true, commentsReady: true, analyticsReady: active.feature === "youtube-analytics", syncReady: readiness().canConnect && active.status !== "needs_reauthorization", sendReady: false,
      cache: { revision: metadata.cacheRevision, lastSyncedAt: active.lastSyncedAt, commentsCoverage: metadata.commentsCoverage, analyticsCoverage: metadata.analyticsCoverage, stagePending: metadata.stagePending }, ...(pending ? { pendingAuthorization: pending } : {}) };
  }
  async function categories(tenantId: string) { const values = categoryLoader ? await categoryLoader(tenantId) : []; return [{ id: "general", name: "General" }, ...values.filter(row => row.id !== "general" && row.active !== false).slice(0, 200).map(row => ({ id: checked(reference, row.id), name: checked(z.string().min(1).max(120), row.name) }))]; }
  function pageKey() { const secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET; if (!secret) fail("NATIVE_YOUTUBE_SETUP", 503); return createHash("sha256").update("phantomforce:native-youtube-page:v1\0").update(secret).digest(); }
  function encodePage(payload: object) { const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url"); return encoded + "." + createHmac("sha256", pageKey()).update(encoded).digest("base64url"); }
  function pageOffset(cursor: string | undefined, scope: object) {
    if (!cursor) return 0; if (cursor.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)) fail("NATIVE_YOUTUBE_CONFLICT");
    const [value, signature] = cursor.split("."), actual = createHmac("sha256", pageKey()).update(value).digest("base64url");
    if (!timingSafeEqual(Buffer.from(signature!), Buffer.from(actual))) fail("NATIVE_YOUTUBE_CONFLICT");
    let parsed: unknown; try { parsed = JSON.parse(Buffer.from(value!, "base64url").toString()); } catch { fail("NATIVE_YOUTUBE_CONFLICT"); }
    const fields = checked(z.object({ scope: z.string().regex(/^[a-f0-9]{64}$/u), offset: integer.max(1000), expiresAt: integer }).strict(), parsed);
    if (fields.scope !== hash(scope) || fields.expiresAt <= now()) fail("NATIVE_YOUTUBE_CONFLICT"); return fields.offset;
  }
  async function activeRead(ctx: NativeYouTubeRequestContext, recordId: string, expectedVersion?: number) {
    const value = await currentRecord(ctx, recordId, expectedVersion), active = value.record.active; if (!active) fail("NATIVE_YOUTUBE_CONFLICT");
    const coordinator = project(active.projectId), cached = await coordinator.readYouTube(value.owner.actor, active.binding, family(active)); return { ...value, active, coordinator, cached };
  }
  const itemDto = (row: Awaited<ReturnType<ReturnType<typeof project>["readYouTube"]>>["comments"][number]) => ({ ...row.comment, version: row.version, triage: { ...row.triage }, observedAt: row.observedAt, expiresAt: row.expiresAt });
  function fileSignature(path: string) {
    // These paths originate only in an authenticated actual runtime view, never
    // an HTTP locator. Pin regular leaves and canonical private parent roots.
    let parent = dirname(path);
    while (true) try { const info = lstatSync(parent); if (!info.isDirectory() || info.isSymbolicLink() || resolve(realpathSync(parent)).toLowerCase() !== resolve(parent).toLowerCase()) fail("NATIVE_YOUTUBE_UNAVAILABLE", 503);
      const pin = [resolve(parent), info.dev, info.ino]; try { const leaf = lstatSync(path); if (!leaf.isFile() || leaf.isSymbolicLink() || leaf.nlink !== 1 || leaf.size > 64 * 1024 * 1024) fail("NATIVE_YOUTUBE_UNAVAILABLE", 503); return JSON.stringify([pin, leaf.dev, leaf.ino, leaf.size, leaf.mtimeMs, leaf.ctimeMs]); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return JSON.stringify([pin, "missing"]); throw error; }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const next = dirname(parent); if (next === parent) fail("NATIVE_YOUTUBE_UNAVAILABLE", 503); parent = next; }
  }
  function issueView<T extends object>(value: T, ctx: NativeYouTubeRequestContext, records: ViewRecord[]): T {
    issuedViews.set(value, { ctx: { ...ctx }, records: structuredClone(records) }); return value;
  }
  async function prepareViewFence(ctxInput: NativeYouTubeRequestContext, view: object): Promise<{ assertCurrent: (access?: NativeYouTubeViewAccess) => void }> {
    const ctx = checked(context, ctxInput), saved = view && typeof view === "object" ? issuedViews.get(view) : undefined;
    if (!saved || hash(saved.ctx) !== hash(ctx)) fail("NATIVE_YOUTUBE_ACCESS", 403);
    const owner = await human(ctx), slot = await slotStore().read(ctx.tenantId), paths = new Set([join(roots.attempts, "yslot_" + nativeYouTubeSlotDigest(ctx.tenantId) + ".json")]);
    for (const expected of saved.records) { const record = recordOf(slot, expected.record.recordId, expected.record.connectionVersion);
      if (!record.active || hash(record.active) !== hash(expected.record.active)) fail("NATIVE_YOUTUBE_CONFLICT"); const scoped = roots.projects.find(row => row.projectId === record.active!.projectId); if (!scoped) fail("NATIVE_YOUTUBE_CONFLICT");
      paths.add(project(record.active.projectId).journalPath); paths.add(youtubeWorkspaceCachePath(record.active.youtube, scoped.youtube)); paths.add(googleGrantDocumentPath(record.active.binding.identity, { root: scoped.vault })); }
    const names = [...paths].sort(), signatures = names.map(fileSignature), started = now(); let expiresAt = started + 60_000;
    for (const expected of saved.records) { const active = expected.record.active!; const coordinator = project(active.projectId), cached = await coordinator.readYouTube(owner.actor, active.binding, family(active));
      if (cached.revision !== expected.cacheRevision || hash(cached.binding) !== hash(active.youtube)) fail("NATIVE_YOUTUBE_CONFLICT");
      const status = await coordinator.youtubeAuthorizationStatus(owner.actor, active.binding, { recordId: expected.record.recordId });
      const attempt = expected.record.attempt, pendingMainAcknowledgment = status.phase === "cache_ready" && !status.requiresTransfer
        && attempt?.phase === "completed" && attempt.candidate !== null && expected.record.connectionVersion === attempt.expectedConnectionVersion + 1
        && hash(attempt.candidate.binding) === hash(active.binding) && hash(attempt.candidate.youtube) === hash(active.youtube)
        && attempt.candidate.finalCredentialRevision === active.verifiedCredentialRevision && status.credentialRevision === active.verifiedCredentialRevision
        && status.bindingRevision === Number(active.youtube.revision) && active.registryInstance?.kind === "youtube" && active.registryInstance.component === "active";
      // MAIN publication and coordinator acknowledgment are separate durable
      // commits. The exact accepted MAIN may be read while its lost ACK/old
      // retirement is recovered; the authenticated coordinator read above still
      // requires current credentials, resource binding and completed transfer.
      if (status.verificationLost || status.verificationDeadlineAt === null || status.phase !== "published" && !pendingMainAcknowledgment) fail("NATIVE_YOUTUBE_CONFLICT");
      expiresAt = Math.min(expiresAt, status.verificationDeadlineAt, ...cached.comments.map(row => Date.parse(row.expiresAt)), ...cached.analytics.map(row => Date.parse(row.expiresAt)), ...(cached.profile ? [Date.parse(cached.profile.expiresAt)] : [])); }
    await human(ctx); const monotonicDeadline = performance.now() + Math.max(0, expiresAt - now()); let highWater = started;
    const fence = { assertCurrent(access?: NativeYouTubeViewAccess) { const at = now(); if (closed || changing || !maintenanceReady() || access && access.canManage !== true || !Number.isFinite(expiresAt) || at < highWater || at >= expiresAt || performance.now() >= monotonicDeadline || names.some((path, index) => fileSignature(path) !== signatures[index])) fail("NATIVE_YOUTUBE_CONFLICT"); highWater = at; } };
    fence.assertCurrent({ canManage: owner.canManage }); return fence;
  }
  async function finishView<T extends object>(value: T, ctx: NativeYouTubeRequestContext, records: ViewRecord[]) {
    issueView(value, ctx, records); const fence = await prepareViewFence(ctx, value), owner = await human(ctx); fence.assertCurrent({ canManage: owner.canManage }); return value;
  }
  async function mutation<T>(work: () => Promise<T>) { if (closed || changing) fail("NATIVE_YOUTUBE_SETUP", 503); const key = Symbol(); mutations.add(key); try { return await work(); } finally { mutations.delete(key); } }
  async function patchActive(ctx: NativeYouTubeRequestContext, original: NativeYouTubeConnectionRecord, patch: Extract<NativeYouTubeRecordCommand, { type: "patch_active" }>["patch"]) {
    const current = await currentRecord(ctx, original.recordId, original.connectionVersion);
    if (!current.record.active || !original.active || googleGrantBindingId(current.record.active.binding) !== googleGrantBindingId(original.active.binding)) fail("NATIVE_YOUTUBE_CONFLICT");
    return update(ctx, current.slot, current.record, { type: "patch_active", patch });
  }
  const providerOptions = () => ({ fetcher: transport.fetcher, now, signal: abort.signal, totalTimeoutMs: 12_000, requestTimeoutMs: 4000 });

  const api = {
    roots, readiness, prepareViewFence,
    async list(ctx: NativeYouTubeRequestContext) {
      const owner = await human(ctx, false); if (!owner.canManage) return { ok: true, tenant_id: owner.ctx.tenantId, canManage: false, readiness: { state: "attention", canConnect: false, message: "A current workspace owner or administrator manages YouTube connections." }, records: [] };
      const slot = await slotStore().read(owner.ctx.tenantId), records = [];
      for (const record of slot.records) { const row = await descriptor(owner.ctx, record); if (row) records.push(row); }
      const final = await slotStore().read(owner.ctx.tenantId); if (final.revision !== slot.revision) fail("NATIVE_YOUTUBE_CONFLICT"); await human(owner.ctx);
      return { ok: true, tenant_id: owner.ctx.tenantId, canManage: true, readiness: readiness(), clients: clients.filter(row => supportsYouTube(row) && callbackAllowed(row)).map(row => ({ clientKey: row.key, label: row.key, feature: row.features.includes("youtube-analytics") ? "youtube-analytics" : "youtube-inbox" })), records };
    },
    async start(ctx: NativeYouTubeRequestContext, raw: unknown) {
      return mutation(async () => {
        const fields = checked(z.object({ recordId: id.optional(), clientKey: reference, intent: z.enum(["connect", "reconnect"]), expectedConnectionVersion: integer,
          expectedChannelId: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u).optional() }).strict(), raw);
        const owner = await human(ctx); ready(); const client = clientFor(fields.clientKey), coordinator = project(client.projectId);
        await registryReady(coordinator); let slot = await slotStore().read(owner.ctx.tenantId);
        // Lost start responses reuse an existing same-login pending URL. A new
        // click must not consume another slot or silently replace an attempt.
        const previous = fields.recordId ? slot.records.find(row => row.recordId === fields.recordId) : slot.records.find(row => row.attempt?.phase === "pending" && row.attempt.intent === "connect" && row.attempt.actorId === owner.ctx.userId && row.attempt.sessionHash === hash(owner.ctx.authSessionId) && row.attempt.clientKey === client.key);
        if (previous?.attempt && !terminal(previous.attempt)) {
          const pending = previous.attempt;
          if (pending.phase === "pending" && pending.expectedConnectionVersion === fields.expectedConnectionVersion && pending.actorId === owner.ctx.userId && pending.sessionHash === hash(owner.ctx.authSessionId) && pending.clientConfigDigest === hash(client) && pending.intent === fields.intent && pending.authorizationUrl && Date.parse(pending.expiresAt) > now()) {
            await human(owner.ctx); return { ok: true, tenant_id: owner.ctx.tenantId, recordId: previous.recordId, connectionVersion: previous.connectionVersion, attemptId: pending.id, attemptVersion: pending.version, authorizationUrl: pending.authorizationUrl, expiresAt: Date.parse(pending.expiresAt), callbackOrigin: new URL(client.redirectUri).origin, completionMode: "authenticated_opener" };
          }
          fail("NATIVE_YOUTUBE_PENDING");
        }
        let recordId = fields.recordId;
        if (!recordId) {
          if (fields.intent !== "connect" || fields.expectedConnectionVersion !== 0) fail("NATIVE_YOUTUBE_INPUT", 400);
          // A published record is a durable analytics reference. It must never
          // be retargeted to another channel after its locators are retired.
          recordId = slot.records.find(row => row.connectionVersion === 0 && !row.active && !row.job && (!row.attempt || terminal(row.attempt)))?.recordId;
          for (const retired of slot.records.filter(row => row.connectionVersion > 0 && !row.active && !row.attempt && !row.job)) slot = await update(owner.ctx, slot, retired, { type: "remove_empty" });
          if (!recordId) { await human(owner.ctx); const created = await slotStore().createRecord(owner.ctx.tenantId, { expectedRevision: slot.revision }); slot = created.slot; recordId = created.recordId; }
        }
        const record = recordOf(slot, recordId, fields.expectedConnectionVersion);
        if (fields.intent === "connect" && record.connectionVersion > 0) fail("NATIVE_YOUTUBE_CONFLICT");
        if (record.job || fields.intent === "connect" && record.active || fields.intent === "reconnect" && (!record.active || record.active.clientKey !== client.key || record.active.projectId !== client.projectId)) fail("NATIVE_YOUTUBE_CONFLICT");
        if (record.attempt && !terminal(record.attempt)) fail("NATIVE_YOUTUBE_PENDING");
        const fence = await coordinator.captureAuthorizationFence(owner.actor, { tenantId: owner.ctx.tenantId, clientId: client.clientId });
        const attempt: NativeYouTubeAttempt = { id: newId(), version: record.pendingVersion + 1, phase: "preparing", intent: fields.intent, actorId: owner.ctx.userId, sessionHash: hash(owner.ctx.authSessionId),
          clientKey: client.key, projectId: client.projectId, clientConfigDigest: hash(client), feature: client.features.includes("youtube-analytics") ? "youtube-analytics" : "youtube-inbox", createdAt: stamp(), expiresAt: new Date(now() + 600_000).toISOString(),
          expectedConnectionVersion: record.connectionVersion, expectedCredentialRevision: 0, expectedBindingRevision: 0, expectedPrincipal: record.active?.binding.identity.principal || null,
          expectedChannelId: record.active?.youtube.channelId || fields.expectedChannelId || null, authorizationId: newId(), authorizationFence: fence, stateDigest: null, authorizationUrl: null, errorCode: null, candidate: null };
        slot = record.active ? await registeredUpdate(owner, slot, record, { type: "begin_attempt", attempt }, { binding: record.active.binding, authorizationFence: fence }) : await update(owner.ctx, slot, record, { type: "begin_attempt", attempt });
        const start = await createGoogleOAuthStart({ tenantId: owner.ctx.tenantId, actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId, client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri },
          feature: attempt.feature, authorizationId: attempt.authorizationId, connectionRecordId: recordId, connectionRevision: attempt.version, authorizationFence: fence }, stateOptions);
        const state = new URL(start.authorizationUrl).searchParams.get("state")!;
        slot = await update(owner.ctx, slot, recordOf(slot, recordId), { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { phase: "pending", stateDigest: hash(state), authorizationUrl: start.authorizationUrl } });
        await human(owner.ctx); return { ok: true, tenant_id: owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, authorizationUrl: start.authorizationUrl, expiresAt: start.expiresAt, callbackOrigin: new URL(client.redirectUri).origin, completionMode: "authenticated_opener" };
      });
    },
    async complete(ctx: NativeYouTubeRequestContext, raw: unknown) {
      return mutation(async () => {
        const fields = checked(z.object({ recordId: id, attemptId: id, attemptVersion: integer.positive(), expectedConnectionVersion: integer, code: z.string().regex(/^[\x21-\x7e]{1,4096}$/u), state: id }).strict(), raw);
        const owner = await human(ctx); ready();
        let slot = await slotStore().read(owner.ctx.tenantId), record = recordOf(slot, fields.recordId), attempt = attemptFor(record, fields.attemptId, fields.attemptVersion, owner.ctx);
        if (attempt.expectedConnectionVersion !== fields.expectedConnectionVersion || attempt.stateDigest !== hash(fields.state)) fail("NATIVE_YOUTUBE_ATTEMPT", 403);
        if (attempt.phase === "completed") return installedReceipt(owner.ctx, slot, record.recordId, attempt.id, attempt.version);
        if (["exchanging", "installing"].includes(attempt.phase) || executions.has(attempt.id)) return { ok: true, tenant_id: owner.ctx.tenantId, recordId: record.recordId, connectionVersion: record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, pending: true, phase: attempt.phase };
        if (attempt.phase !== "pending" || Date.parse(attempt.expiresAt) <= now() || record.connectionVersion !== attempt.expectedConnectionVersion || !attempt.authorizationFence) fail("NATIVE_YOUTUBE_ATTEMPT");
        const client = clientFor(attempt.clientKey); if (hash(client) !== attempt.clientConfigDigest) fail("NATIVE_YOUTUBE_CONFLICT");
        executions.add(attempt.id); let acceptedBinding: GoogleGrantBinding | null = null;
        const fetcher: typeof fetch = async (url, init) => { await human(owner.ctx); return (transport.fetcher || fetch)(url, { ...init, signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), abort.signal]) }); };
        try {
          slot = await update(owner.ctx, slot, record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { phase: "exchanging", authorizationUrl: null } });
          const consumed = await consumeGoogleOAuthState(fields.state, { tenantId: owner.ctx.tenantId, actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId, client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri },
            feature: attempt.feature, authorizationId: attempt.authorizationId, connectionRecordId: fields.recordId, connectionRevision: attempt.version, authorizationFence: attempt.authorizationFence }, stateOptions);
          const exchanged = await exchangeGoogleOAuthCode(fields.code, consumed, client, { ...transport, fetcher, expectedSubject: attempt.expectedPrincipal?.subject });
          if (typeof exchanged.tokens.refreshToken !== "string" || !exchanged.tokens.refreshToken) fail("NATIVE_YOUTUBE_REFRESH_REQUIRED");
          await human(owner.ctx);
          const identity = { projectId: client.projectId, clientId: client.clientId, principal: { issuer: exchanged.identity.issuer, subject: exchanged.identity.subject } }, grant = { identity, credentialRevision: 1, ...exchanged.tokens };
          const discovered = await discoverNativeYouTubeChannels(grant, { ...providerOptions(), fetcher });
          if (discovered.coverage.truncated || discovered.channels.length !== 1) fail("NATIVE_YOUTUBE_SELECTION");
          const selected = discovered.channels[0]!;
          if (attempt.expectedChannelId && selected.channelId !== attempt.expectedChannelId) fail("NATIVE_YOUTUBE_ACCOUNT");
          const binding: GoogleGrantBinding = { tenantId: owner.ctx.tenantId, identity: { ...identity, authorizationContext: { kind: "youtube_channel", channelId: selected.channelId, authorizationId: attempt.authorizationId } }, resourceType: "youtube_channel", resourceId: selected.channelId };
          const coordinator = project(client.projectId), snapshot = await coordinator.inspectBinding(owner.actor, binding), channelProof = await verifyNativeYouTubeChannel({ ...grant, identity: binding.identity, credentialRevision: snapshot.credentialRevision + 1 }, selected.channelId, { ...providerOptions(), fetcher });
          slot = await slotStore().read(owner.ctx.tenantId); record = recordOf(slot, fields.recordId, fields.expectedConnectionVersion); attempt = attemptFor(record, fields.attemptId, fields.attemptVersion, owner.ctx);
          if (attempt.phase !== "exchanging") fail("NATIVE_YOUTUBE_CONFLICT");
          if (slot.records.some(row => row.recordId !== record.recordId && row.active?.youtube.channelId === selected.channelId)) fail("NATIVE_YOUTUBE_DUPLICATE");
          if (attempt.intent === "reconnect" && (!record.active || hash(record.active.binding.identity.principal) !== hash(binding.identity.principal) || record.active.youtube.channelId !== selected.channelId || record.active.projectId !== client.projectId)) fail("NATIVE_YOUTUBE_ACCOUNT");
          const youtube = { tenantId: owner.ctx.tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.identity.principal.subject, channelId: selected.channelId, revision: String(snapshot.bindingRevision + 1) };
          const candidate = { binding, youtube, expectedCredentialRevision: snapshot.credentialRevision, expectedBindingRevision: snapshot.bindingRevision, groupEpoch: snapshot.groupEpoch, epoch: newId(), phase: "vault" as const, verifiedAt: channelProof.verifiedAt };
          slot = await registeredUpdate(owner, slot, record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { phase: "installing", expectedCredentialRevision: snapshot.credentialRevision, expectedBindingRevision: snapshot.bindingRevision, candidate } },
            { binding, authorizationFence: exchanged.authorizationFence, authorizationReceipt: exchanged.authorizationReceipt, tokens: exchanged.tokens, authorizationAttemptVersion: attempt.version });
          acceptedBinding = binding;
          await coordinator.connect(owner.actor, { ...binding, capabilities: attempt.feature === "youtube-analytics" ? ["youtube.readonly", "youtube.analytics.readonly"] : ["youtube.readonly"] }, exchanged.tokens, { credentialRevision: snapshot.credentialRevision, bindingRevision: snapshot.bindingRevision,
            authorizationFence: exchanged.authorizationFence, authorizationReceipt: exchanged.authorizationReceipt, authorizationAttemptVersion: attempt.version, recordId: record.recordId, channelProof });
          const source = await coordinator.loadYouTubeVerificationGrant(owner.actor, binding, { recordId: record.recordId, authorizationAttemptVersion: attempt.version });
          if (typeof source.refreshToken !== "string" || !source.refreshToken) fail("NATIVE_YOUTUBE_REFRESH_REQUIRED");
          const verified = await verifyNativeYouTubeRefresh({ actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId, tenantId: owner.ctx.tenantId, connectionRecordId: record.recordId, authorizationAttemptVersion: attempt.version,
            feature: attempt.feature, client, source: { ...source, refreshToken: source.refreshToken } }, { ...providerOptions(), fetcher });
          await human(owner.ctx);
          const accepted = await coordinator.acceptYouTubeRefresh(owner.actor, binding, { recordId: record.recordId, authorizationAttemptVersion: attempt.version, authorizationFence: source.authorizationFence,
            credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch, ...verified });
          const fresh = await currentRecord(owner.ctx, record.recordId, fields.expectedConnectionVersion), current = attemptFor(fresh.record, attempt.id, attempt.version, owner.ctx);
          if (current.phase !== "installing" || !current.candidate || googleGrantBindingId(current.candidate.binding) !== googleGrantBindingId(binding)) fail("NATIVE_YOUTUBE_CONFLICT");
          await update(owner.ctx, fresh.slot, fresh.record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { candidate: { ...current.candidate, finalCredentialRevision: accepted.credentialRevision, groupEpoch: accepted.groupEpoch, phase: "cache" } } });
          return await finalizeInstall(owner.ctx, record.recordId, attempt, verified.channelProof);
        } catch (error) {
          const currentSlot = await slotStore().read(owner.ctx.tenantId), current = currentSlot.records.find(row => row.recordId === fields.recordId);
          // Never compensate a shadow that already reached committed MAIN,
          // including rename-before-ACK failures. Recovery owns that boundary.
          if (acceptedBinding && current?.active && googleGrantBindingId(current.active.binding) === googleGrantBindingId(acceptedBinding)) throw error;
          if (acceptedBinding && current?.attempt?.id === attempt.id && current.attempt.version === attempt.version) {
            try { await project(attempt.projectId).compensateYouTubeAuthorization(owner.actor, acceptedBinding, { recordId: fields.recordId, authorizationAttemptVersion: attempt.version, expectedBindingRevision: Number(current.attempt.candidate!.youtube.revision) }); await failAttempt(owner.ctx, fields.recordId, attempt, true); }
            catch { /* Retain the exact installing candidate for typed recovery. */ }
          } else if (current?.attempt?.id === attempt.id && current.attempt.version === attempt.version && current.attempt.phase === "exchanging") await failAttempt(owner.ctx, fields.recordId, attempt);
          throw error;
        } finally { executions.delete(attempt.id); }
      });
    },
    async attemptStatus(ctx: NativeYouTubeRequestContext, recordId: string, attemptId: string, attemptVersion: number) {
      const value = await currentRecord(ctx, recordId), attempt = attemptFor(value.record, attemptId, attemptVersion);
      if (attempt.phase === "completed" && value.record.active && attempt.candidate && googleGrantBindingId(value.record.active.binding) === googleGrantBindingId(attempt.candidate.binding)) {
        const status = await project(attempt.projectId).youtubeAuthorizationStatus(value.owner.actor, attempt.candidate.binding, { recordId, authorizationAttemptVersion: attempt.version });
        if (status.phase === "published" && status.previousRetired) return installedReceipt(value.owner.ctx, value.slot, recordId, attempt.id, attempt.version);
      }
      const current = await currentRecord(value.owner.ctx, recordId, value.record.connectionVersion), unchanged = attemptFor(current.record, attemptId, attemptVersion);
      if (unchanged.phase !== attempt.phase) fail("NATIVE_YOUTUBE_CONFLICT"); await human(value.owner.ctx);
      return { ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: value.record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version,
        pending: !terminal(attempt) || attempt.phase === "completed", phase: attempt.phase === "completed" ? "retiring" : attempt.phase,
        errorCode: attempt.errorCode, message: attempt.errorCode ? messages[attempt.errorCode] || messages.NATIVE_YOUTUBE_UNAVAILABLE : null,
        needsRecovery: ["exchanging", "installing", "completed"].includes(attempt.phase) && !executions.has(attempt.id) };
    },
    async cancelAttempt(ctx: NativeYouTubeRequestContext, recordId: string, attemptId: string, attemptVersion: number) {
      return mutation(async () => { const value = await currentRecord(ctx, recordId), attempt = attemptFor(value.record, attemptId, attemptVersion);
        if (!["preparing", "pending"].includes(attempt.phase) || executions.has(attempt.id)) fail("NATIVE_YOUTUBE_PENDING");
        await update(value.owner.ctx, value.slot, value.record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { phase: "cancelled", authorizationUrl: null, errorCode: null } });
        await human(value.owner.ctx); return { ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: value.record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, pending: false, phase: "cancelled" };
      });
    },
    async recoverAttempt(ctx: NativeYouTubeRequestContext, recordId: string, attemptId: string, attemptVersion: number) {
      return mutation(async () => {
        const owner = await human(ctx); ready(); let slot = await slotStore().read(owner.ctx.tenantId), record = recordOf(slot, recordId), attempt = attemptFor(record, attemptId, attemptVersion);
        if (executions.has(attempt.id)) fail("NATIVE_YOUTUBE_PENDING");
        if (attempt.phase === "exchanging") { await failAttempt(owner.ctx, recordId, attempt); return { ok: true, tenant_id: owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, pending: false, phase: "failed", errorCode: "FRESH_AUTHORIZATION_REQUIRED", message: messages.FRESH_AUTHORIZATION_REQUIRED }; }
        if (!["installing", "completed"].includes(attempt.phase) || !attempt.candidate) fail("NATIVE_YOUTUBE_ATTEMPT");
        executions.add(attempt.id);
        try {
          const coordinator = project(attempt.projectId), binding = attempt.candidate.binding;
          if (attempt.phase === "completed") {
            if (!record.active || googleGrantBindingId(record.active.binding) !== googleGrantBindingId(binding) || record.connectionVersion !== attempt.expectedConnectionVersion + 1) fail("NATIVE_YOUTUBE_CONFLICT");
            await registryReady(coordinator); await coordinator.completeYouTubePublication(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version });
            slot = await slotStore().read(owner.ctx.tenantId); return await installedReceipt(owner.ctx, slot, recordId, attempt.id, attempt.version);
          }
          if (record.connectionVersion !== attempt.expectedConnectionVersion) fail("NATIVE_YOUTUBE_CONFLICT");
          let source: Awaited<ReturnType<typeof coordinator.loadYouTubeVerificationGrant>>;
          try { source = await coordinator.loadYouTubeVerificationGrant(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version }); }
          catch (error) {
            const recovered = await coordinator.recoverYouTubeAuthorization(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version });
            if (!recovered.requiresFreshAuthorization) throw error;
            await failAttempt(owner.ctx, recordId, attempt, true); return { ok: true, tenant_id: owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, pending: false, phase: "failed", errorCode: "FRESH_AUTHORIZATION_REQUIRED", message: messages.FRESH_AUTHORIZATION_REQUIRED };
          }
          if (Date.parse(source.expiresAt) <= now()) {
            await coordinator.compensateYouTubeAuthorization(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version, expectedBindingRevision: source.bindingRevision });
            await failAttempt(owner.ctx, recordId, attempt, true); return { ok: true, tenant_id: owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, attemptId: attempt.id, attemptVersion: attempt.version, pending: false, phase: "failed", errorCode: "FRESH_AUTHORIZATION_REQUIRED", message: messages.FRESH_AUTHORIZATION_REQUIRED };
          }
          let channelProof = await verifyNativeYouTubeChannel({ ...source, identity: binding.identity }, binding.resourceId, providerOptions());
          const recovered = await coordinator.recoverYouTubeAuthorization(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version, channelProof });
          if (recovered.requiresFreshAuthorization) { await failAttempt(owner.ctx, recordId, attempt, true); fail("FRESH_AUTHORIZATION_REQUIRED"); }
          source = await coordinator.loadYouTubeVerificationGrant(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version });
          let finalCredentialRevision = recovered.credentialRevision;
          if (recovered.requiresRefresh) {
            if (typeof source.refreshToken !== "string" || !source.refreshToken) fail("NATIVE_YOUTUBE_REFRESH_REQUIRED");
            const verified = await verifyNativeYouTubeRefresh({ actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId, tenantId: owner.ctx.tenantId, authorizationAttemptVersion: attempt.version,
              connectionRecordId: recordId, feature: attempt.feature, client: clientFor(attempt.clientKey), source: { ...source, refreshToken: source.refreshToken } }, providerOptions());
            const refreshed = await coordinator.acceptYouTubeRefresh(owner.actor, binding, { recordId, authorizationAttemptVersion: attempt.version, authorizationFence: source.authorizationFence,
              credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch, ...verified }); finalCredentialRevision = refreshed.credentialRevision; channelProof = verified.channelProof;
          }
          const fresh = await currentRecord(owner.ctx, recordId, attempt.expectedConnectionVersion), current = attemptFor(fresh.record, attempt.id, attempt.version);
          if (current.phase !== "installing" || !current.candidate || googleGrantBindingId(current.candidate.binding) !== googleGrantBindingId(binding)) fail("NATIVE_YOUTUBE_CONFLICT");
          await update(owner.ctx, fresh.slot, fresh.record, { type: "patch_attempt", attemptId: attempt.id, attemptVersion: attempt.version, patch: { candidate: { ...current.candidate, finalCredentialRevision, groupEpoch: source.groupEpoch, phase: "cache" } } });
          return await finalizeInstall(owner.ctx, recordId, attempt, channelProof);
        } finally { executions.delete(attempt.id); }
      });
    },
    async comments(ctx: NativeYouTubeRequestContext, recordId: string, raw: unknown = {}) {
      const query = checked(z.object({ limit: z.coerce.number().int().min(1).max(50).default(50), cursor: z.string().max(4096).optional() }).strict(), raw), value = await activeRead(ctx, recordId), categoryRows = await categories(value.owner.ctx.tenantId);
      const scope = { tenantId: value.owner.ctx.tenantId, sessionHash: hash(value.owner.ctx.authSessionId), recordId, connectionVersion: value.record.connectionVersion, cacheRevision: value.cached.revision }, offset = pageOffset(query.cursor, scope);
      const sorted = [...value.cached.comments].sort((a, b) => b.comment.publishedAt.localeCompare(a.comment.publishedAt) || a.comment.id.localeCompare(b.comment.id)), items = sorted.slice(offset, offset + query.limit).map(itemDto);
      await assertCurrent(value.owner.ctx, value.record);
      return finishView({ ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: value.record.connectionVersion, cacheRevision: value.cached.revision, items, categories: categoryRows,
        page: { nextCursor: offset + query.limit < sorted.length ? encodePage({ scope: hash(scope), offset: offset + query.limit, expiresAt: now() + 300_000 }) : null }, coverage: value.cached.commentsCoverage, stagePending: value.cached.stagePending }, value.owner.ctx, [{ record: value.record, cacheRevision: value.cached.revision }]);
    },
    async analytics(ctx: NativeYouTubeRequestContext, recordId: string, raw: unknown = {}) {
      const fields = checked(z.object({ startDate: day.optional(), endDate: day.optional() }).strict().refine(value => Boolean(value.startDate) === Boolean(value.endDate) && (!value.startDate || value.startDate <= value.endDate!)), raw), value = await activeRead(ctx, recordId);
      if (value.active.feature !== "youtube-analytics") fail("NATIVE_YOUTUBE_ACCESS", 403);
      const observations = value.cached.analytics.filter(row => !fields.startDate || row.date >= fields.startDate && row.date <= fields.endDate!);
      await assertCurrent(value.owner.ctx, value.record);
      return finishView({ ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: value.record.connectionVersion, cacheRevision: value.cached.revision, observations,
        metricSemantics: "daily_activity", timeZone: "America/Los_Angeles", missingDays: "unavailable_not_zero", coverage: value.cached.analyticsCoverage }, value.owner.ctx, [{ record: value.record, cacheRevision: value.cached.revision }]);
    },
    /** Request-local integration ports. No generic inbox/projector storage is
     * written, and no provider transport is invoked by these cached reads. */
    async cachedActivity(ctx: NativeYouTubeRequestContext) {
      const owner = await human(ctx, false), records: NativeYouTubeActivityBatchRecord[] = [], views: ViewRecord[] = []; let truncated = false, unavailable = 0;
      if (!owner.canManage) return issueView({ ok: true as const, tenant_id: owner.ctx.tenantId, records, truncated, unavailable }, owner.ctx, views);
      const slot = await slotStore().read(owner.ctx.tenantId);
      for (const record of slot.records) if (record.active) {
        try { const cached = await project(record.active.projectId).readYouTube(owner.actor, record.active.binding, family(record.active)), items = [...cached.comments].sort((a, b) => b.comment.publishedAt.localeCompare(a.comment.publishedAt) || a.comment.id.localeCompare(b.comment.id));
          records.push({ recordId: record.recordId, connectionVersion: record.connectionVersion, cacheRevision: cached.revision, title: cached.profile?.title || null, channelId: record.active.youtube.channelId,
            items: items.slice(0, 50).map(itemDto), coverage: cached.commentsCoverage, stagePending: cached.stagePending, truncated: items.length > 50 }); views.push({ record, cacheRevision: cached.revision }); truncated ||= items.length > 50;
        } catch { unavailable++; }
      }
      if ((await slotStore().read(owner.ctx.tenantId)).revision !== slot.revision) fail("NATIVE_YOUTUBE_CONFLICT"); await human(owner.ctx);
      return issueView({ ok: true as const, tenant_id: owner.ctx.tenantId, records, truncated, unavailable }, owner.ctx, views);
    },
    async cachedAnalytics(ctx: NativeYouTubeRequestContext, raw: unknown = {}) {
      const range = checked(z.object({ startDate: day.optional(), endDate: day.optional() }).strict().refine(value => Boolean(value.startDate) === Boolean(value.endDate)), raw), startDate = range.startDate || pacificDay(now() - 89 * 86400_000), endDate = range.endDate || pacificDay(now());
      if (startDate > endDate || Date.parse(endDate) - Date.parse(startDate) > 89 * 86400_000) fail("NATIVE_YOUTUBE_INPUT", 400);
      const owner = await human(ctx, false), records: NativeYouTubeAnalyticsBatchRecord[] = [], views: ViewRecord[] = []; let unavailable = 0;
      if (!owner.canManage) return issueView({ ok: true as const, tenant_id: owner.ctx.tenantId, records, unavailable, metricSemantics: "daily_activity" as const, timeZone: "America/Los_Angeles" as const, missingDays: "unavailable_not_zero" as const }, owner.ctx, views);
      const slot = await slotStore().read(owner.ctx.tenantId);
      for (const record of slot.records) if (record.active?.feature === "youtube-analytics") {
        try { const cached = await project(record.active.projectId).readYouTube(owner.actor, record.active.binding, family(record.active)); records.push({ recordId: record.recordId, connectionVersion: record.connectionVersion, cacheRevision: cached.revision, title: cached.profile?.title || null, channelId: record.active.youtube.channelId,
          observations: cached.analytics.filter(row => row.date >= startDate && row.date <= endDate), coverage: cached.analyticsCoverage }); views.push({ record, cacheRevision: cached.revision }); } catch { unavailable++; }
      }
      if ((await slotStore().read(owner.ctx.tenantId)).revision !== slot.revision) fail("NATIVE_YOUTUBE_CONFLICT"); await human(owner.ctx);
      return issueView({ ok: true as const, tenant_id: owner.ctx.tenantId, records, unavailable, metricSemantics: "daily_activity" as const, timeZone: "America/Los_Angeles" as const, missingDays: "unavailable_not_zero" as const }, owner.ctx, views);
    },
    async triage(ctx: NativeYouTubeRequestContext, recordId: string, itemId: string, raw: unknown) {
      return mutation(async () => {
        const fields = checked(z.object({ expectedConnectionVersion: integer, expectedCacheRevision: integer, expectedItemVersion: integer.positive(), patch: z.object({ status: z.enum(["new", "open", "waiting", "resolved"]).optional(), priority: z.enum(["normal", "high"]).optional(), categoryId: reference.optional(), assignee: z.string().max(180).optional(), notes: z.string().max(6000).optional() }).strict().refine(value => Object.keys(value).length > 0) }).strict(), raw);
        const value = await currentRecord(ctx, recordId, fields.expectedConnectionVersion), active = value.record.active; if (!active) fail("NATIVE_YOUTUBE_CONFLICT");
        if (fields.patch.categoryId && !(await categories(value.owner.ctx.tenantId)).some(row => row.id === fields.patch.categoryId)) fail("NATIVE_YOUTUBE_INPUT", 400);
        const coordinator = project(active.projectId); await coordinator.patchYouTubeTriage(value.owner.actor, active.binding, family(active), { expectedRevision: fields.expectedCacheRevision, itemId: checked(z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/u), itemId), expectedItemVersion: fields.expectedItemVersion, patch: fields.patch as Partial<YouTubeWorkspaceTriage> });
        const cached = await coordinator.readYouTube(value.owner.actor, active.binding, family(active)), item = cached.comments.find(row => row.comment.id === itemId); if (!item) fail("NATIVE_YOUTUBE_CONFLICT");
        await assertCurrent(value.owner.ctx, value.record); return finishView({ ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: value.record.connectionVersion, cacheRevision: cached.revision, item: itemDto(item) }, value.owner.ctx, [{ record: value.record, cacheRevision: cached.revision }]);
      });
    },
    async sync(ctx: NativeYouTubeRequestContext, recordId: string, raw: unknown) {
      return mutation(async () => {
        const fields = checked(z.object({ expectedConnectionVersion: integer }).strict(), raw), value = await currentRecord(ctx, recordId, fields.expectedConnectionVersion); ready();
        const active = value.record.active; if (!active || value.record.attempt && !terminal(value.record.attempt)) fail("NATIVE_YOUTUBE_PENDING");
        if (active.status === "needs_reauthorization") fail("NATIVE_YOUTUBE_REFRESH_REQUIRED");
        if (value.record.job && Date.parse(value.record.job.expiresAt) > now()) fail("NATIVE_YOUTUBE_PENDING");
        const jobId = newId(), coordinator = project(active.projectId); let responseRecord: NativeYouTubeConnectionRecord | null = null;
        let failurePhase: "verification" | "comments" | "analytics" = "verification", failedSource: { recordId: string; authorizationAttemptVersion: number; credentialRevision: number; bindingRevision: number; groupEpoch: number; authorizationFence: NonNullable<NativeYouTubeAttempt["authorizationFence"]> } | null = null;
        const captureFailureSource = (source: Awaited<ReturnType<typeof coordinator.loadYouTubeVerificationGrant>>) => {
          if (source.recordId !== recordId || !source.authorizationAttemptVersion) fail("NATIVE_YOUTUBE_CONFLICT");
          return { recordId, authorizationAttemptVersion: source.authorizationAttemptVersion, credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch, authorizationFence: { ...source.authorizationFence } };
        };
        await update(value.owner.ctx, value.slot, value.record, { type: "set_job", expectedJobId: value.record.job?.id || null, job: { id: jobId, connectionVersion: value.record.connectionVersion, startedAt: stamp(), expiresAt: new Date(now() + 120_000).toISOString(), phase: "fetching" } });
        const current = async () => { const fresh = await currentRecord(value.owner.ctx, recordId, value.record.connectionVersion); if (!fresh.record.active || googleGrantBindingId(fresh.record.active.binding) !== googleGrantBindingId(active.binding) || fresh.record.job?.id !== jobId) fail("NATIVE_YOUTUBE_CONFLICT"); return fresh; };
        try {
          let source = await coordinator.loadYouTubeVerificationGrant(value.owner.actor, active.binding), staged = await coordinator.readYouTubeStage(value.owner.actor, active.binding, family(active));
          failedSource = captureFailureSource(source);
          const authorization = await coordinator.youtubeAuthorizationStatus(value.owner.actor, active.binding, { recordId });
          let committedAt: string | null = active.lastSyncedAt;
          if (staged.stage?.complete) {
            // A crash/error between staging the final batch and promotion must
            // resume promotion before any fresh enumeration overwrites it.
            const completed = staged.stage, promoted = await coordinator.commitYouTubeComments(value.owner.actor, active.binding, family(active), { expectedRevision: staged.revision, syncId: completed.syncId });
            committedAt = completed.observedAt; await patchActive(value.owner.ctx, value.record, { committedRevision: promoted.revision, lastSyncedAt: committedAt });
            staged = await coordinator.readYouTubeStage(value.owner.actor, active.binding, family(active));
          }
          let channelProof;
          if (Date.parse(source.expiresAt) <= now() + 30_000 || authorization.verificationAutomationPaused) {
            // A continuation is tied to exact credential bytes/revision. Keep
            // that staged batch intact rather than silently resetting it.
            if (staged.stage || typeof source.refreshToken !== "string" || !source.refreshToken || !source.authorizationAttemptVersion || source.recordId !== recordId) fail("NATIVE_YOUTUBE_REFRESH_REQUIRED");
            const verified = await verifyNativeYouTubeRefresh({ actorId: value.owner.ctx.userId, sessionId: value.owner.ctx.authSessionId, tenantId: value.owner.ctx.tenantId,
              connectionRecordId: recordId, authorizationAttemptVersion: source.authorizationAttemptVersion, feature: active.feature, client: clientFor(active.clientKey), source: { ...source, refreshToken: source.refreshToken } }, providerOptions());
            await current();
            await coordinator.acceptYouTubeRefresh(value.owner.actor, active.binding, { recordId, authorizationAttemptVersion: source.authorizationAttemptVersion, authorizationFence: source.authorizationFence,
              credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch, ...verified });
            source = await coordinator.loadYouTubeVerificationGrant(value.owner.actor, active.binding); failedSource = captureFailureSource(source); channelProof = verified.channelProof;
          } else channelProof = await verifyNativeYouTubeChannel({ ...source, identity: active.binding.identity }, active.youtube.channelId, providerOptions());
          await current();
          let revision = staged.revision;
          const profile = await coordinator.updateYouTubeProfile(value.owner.actor, active.binding, family(active), { expectedRevision: revision, profile: { channelId: channelProof.channelId, title: channelProof.title, description: channelProof.description, verifiedAt: channelProof.verifiedAt } }); revision = profile.revision;
          failurePhase = "comments";
          const comments = await readNativeYouTubeComments({ grant: { ...source, identity: active.binding.identity }, channelProof, binding: active.youtube,
            ...(staged.stage ? { continuation: staged.stage.continuation as NativeYouTubeCommentsContinuation } : {}) }, { ...providerOptions(), maxThreadPages: 2, maxReplyPages: 2, maxItems: 200 });
          await current();
          let reason: string | null = null;
          if (comments.coverage.disabledComments) reason = "YOUTUBE_COMMENTS_DISABLED";
          else {
            const syncId = staged.stage?.syncId || newId(), stage = await coordinator.stageYouTubeComments(value.owner.actor, active.binding, family(active), { expectedRevision: revision, syncId, batchId: newId(), windowStart: comments.coverage.windowStart,
              observedAt: comments.observedAt, items: [...comments.items], continuation: comments.continuation, complete: comments.complete }); revision = stage.revision;
            if (comments.complete) { const committed = await coordinator.commitYouTubeComments(value.owner.actor, active.binding, family(active), { expectedRevision: revision, syncId }); revision = committed.revision; committedAt = comments.observedAt; }
          }
          if (active.feature === "youtube-analytics") {
            failurePhase = "analytics";
            const endDate = pacificDay(now()), startDate = pacificDay(now() - 28 * 86400_000);
            const analytics = await readNativeYouTubeAnalytics({ grant: { ...source, identity: active.binding.identity }, channelProof, startDate, endDate }, providerOptions());
            await current();
            const written = await coordinator.writeYouTubeAnalytics(value.owner.actor, active.binding, family(active), { expectedRevision: revision, channelId: analytics.channelId, observedAt: analytics.observedAt, period: analytics.period, observations: [...analytics.observations] }); revision = written.revision;
          }
          const saved = await patchActive(value.owner.ctx, value.record, { status: "connected", committedRevision: revision, verifiedCredentialRevision: source.credentialRevision, lastSyncedAt: committedAt, lastErrorCode: reason });
          const record = recordOf(saved, recordId, value.record.connectionVersion); responseRecord = record;
          return { ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, cacheRevision: revision,
            sync: { committedRevision: revision, committedAt, stage: { pending: !comments.complete && !comments.coverage.disabledComments, canContinue: comments.coverage.canContinue, paused: Boolean(comments.coverage.paused), reason: reason || comments.coverage.paused, processedItems: comments.coverage.totalItems } } };
        } catch (error) {
          const permanent = new Set(["GOOGLE_REAUTHORIZATION_REQUIRED", "GOOGLE_SCOPE_REQUIRED", "YOUTUBE_AUTHENTICATION_REQUIRED", "YOUTUBE_ACCESS_DENIED", "YOUTUBE_PRINCIPAL_MISMATCH", "YOUTUBE_CHANNEL_MISMATCH", "YOUTUBE_SCOPE_REQUIRED"]), code = String((error as { code?: unknown })?.code || ""), channelMissing = code === "YOUTUBE_NOT_FOUND" && failurePhase === "verification";
          let needsReauthorization = permanent.has(code) || channelMissing || code === "NATIVE_YOUTUBE_REFRESH_REQUIRED" || code === "GOOGLE_GRANT_CAPABILITY_REQUIRED";
          if ((permanent.has(code) || channelMissing) && failedSource) {
            try { await coordinator.recordYouTubeVerificationLoss(value.owner.actor, active.binding, { ...failedSource, reason: "permanent" }); }
            catch { needsReauthorization = false; /* A stale failure cannot disable a freshly verified source. */ }
          }
          try { await patchActive(value.owner.ctx, value.record, { status: needsReauthorization ? "needs_reauthorization" : "attention", lastErrorCode: needsReauthorization || error instanceof NativeYouTubeRuntimeError ? code : "NATIVE_YOUTUBE_SYNC" }); } catch { /* Preserve current authority/CAS failure. */ }
          if (code === "YOUTUBE_NOT_FOUND" && failurePhase !== "verification") fail("NATIVE_YOUTUBE_SYNC", 503);
          throw error;
        } finally {
          try { const fresh = await current(); await update(value.owner.ctx, fresh.slot, fresh.record, { type: "set_job", expectedJobId: jobId, job: null }); } catch { /* An expired/stale job never clears a newer job. */ }
          if (responseRecord) await assertCurrent(value.owner.ctx, responseRecord);
        }
      });
    },
    async disconnect(ctx: NativeYouTubeRequestContext, recordId: string, raw: unknown) {
      return mutation(async () => {
        const fields = checked(z.object({ expectedConnectionVersion: integer }).strict(), raw), value = await currentRecord(ctx, recordId, fields.expectedConnectionVersion), active = value.record.active;
        if (!active || value.record.attempt && !terminal(value.record.attempt)) fail("NATIVE_YOUTUBE_PENDING");
        await project(active.projectId).disconnectYouTube(value.owner.actor, active.binding, Number(active.youtube.revision));
        let fresh = await currentRecord(value.owner.ctx, recordId, fields.expectedConnectionVersion);
        let saved = await update(value.owner.ctx, fresh.slot, fresh.record, { type: "clear_active", bindingId: googleGrantBindingId(active.binding) });
        let record = recordOf(saved, recordId);
        const sameTerminal = record.attempt && terminal(record.attempt) && (record.attempt.candidate
          ? googleGrantBindingId(record.attempt.candidate.binding) === googleGrantBindingId(active.binding)
          : record.attempt.expectedConnectionVersion === fields.expectedConnectionVersion && hash(record.attempt.expectedPrincipal) === hash(active.binding.identity.principal) && record.attempt.expectedChannelId === active.youtube.channelId);
        if (sameTerminal && record.attempt) {
          saved = await update(value.owner.ctx, saved, record, { type: "clear_attempt", attemptId: record.attempt.id, attemptVersion: record.attempt.version }); record = recordOf(saved, recordId);
        }
        if (!record.active && !record.attempt && !record.job) await update(value.owner.ctx, saved, record, { type: "remove_empty" });
        await human(value.owner.ctx); return { ok: true, tenant_id: value.owner.ctx.tenantId, recordId, connectionVersion: record.connectionVersion, disconnected: true, providerRevoked: false, connection: null };
      });
    },
    /** Called only by the one serialized service worker. Counts only: no raw
     * grant fields, actor sessions, channel data or job capabilities escape. */
    async runVerificationBatch(raw: { limit?: 1; budgetMs?: number } = {}) {
      const fields = checked(z.object({ limit: z.literal(1).default(1), budgetMs: z.number().int().min(1).max(5000).default(5000) }).strict(), raw), report = { visited: 0, verified: 0, paused: 0, unavailable: 0, waiting: 0 };
      if (closed || changing || !env.PHANTOMFORCE_OAUTH_VAULT_SECRET || !env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) return report;
      return mutation(async () => {
        const deadline = performance.now() + fields.budgetMs;
        for (let attempts = 0; attempts < roots.projects.length && performance.now() < deadline; attempts++) {
          const path = roots.projects[verificationProject++ % roots.projects.length], coordinator = project(path.projectId);
          try { await stat(coordinator.journalPath); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; report.unavailable++; return report; }
          const left = Math.floor(deadline - performance.now()); if (left <= 0) return report;
          const result = await runNativeYouTubeVerificationBatch({ coordinator, now, limit: 1, budgetMs: left, allowVerification: readiness().canConnect, loadApprover,
            clientFor: (projectId, clientId, feature) => { const client = clients.find(row => row.projectId === projectId && row.clientId === clientId && row.features.includes(feature) && callbackAllowed(row)); if (!client) fail("NATIVE_YOUTUBE_SETUP", 503); return client; },
            providerOptions: { ...providerOptions(), fetcher: async (url, init) => {
              if (closed || changing || !readiness().canConnect) fail("NATIVE_YOUTUBE_SETUP", 503);
              return (transport.fetcher || fetch)(url, { ...init, signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), abort.signal]) });
            } } });
          return result;
        }
        return report;
      });
    },
    async prepareConfigurationChange() { if (closed || changing) fail("NATIVE_YOUTUBE_CONFLICT"); changing = true; abort.abort(); const deadline = performance.now() + 30_000; while (mutations.size) { if (performance.now() > deadline) fail("NATIVE_YOUTUBE_PENDING", 503); await wait(20); } },
    async configurationChangeAllowed(previous: { clients: Array<{ key: string; projectId: string; clientId: string; redirectUri: string; features: string[] }>; legacyCoverage: "complete-managed" | "unknown" }, next: { clients: Array<{ key: string; projectId: string; clientId: string; redirectUri: string; features: string[] }>; legacyCoverage: "complete-managed" | "unknown" }) {
      if (!changing || closed || mutations.size) fail("NATIVE_YOUTUBE_CONFLICT");
      if (!env.PHANTOMFORCE_OAUTH_VAULT_SECRET || !env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) return true;
      const inventory = await slotStore().scanConfiguration(); if (!inventory.complete) return false;
      for (const item of inventory.items) {
        const before = previous.clients.find(row => row.key === item.clientKey && row.projectId === item.projectId), after = next.clients.find(row => row.key === item.clientKey && row.projectId === item.projectId);
        if (!before || !after || before.clientId !== after.clientId || before.redirectUri !== after.redirectUri || !after.features.includes(item.feature) || previous.legacyCoverage !== next.legacyCoverage) return false;
      }
      return true;
    },
    async finishConfigurationChange(committed = false) { if (!committed && !closed) { changing = false; abort = new AbortController(); } },
    async close() { closed = true; abort.abort(); await store?.close(); },
  };
  return api;
}
export type NativeYouTubeRuntime = ReturnType<typeof createNativeYouTubeRuntime>;
