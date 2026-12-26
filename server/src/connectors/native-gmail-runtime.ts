/** Native Gmail runtime. Trusted server contexts only; route DTOs never become
 * actors, resource proofs, provider cursors, credentials, or worker authority. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { lstat, opendir, realpath, stat } from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { AccessSession } from "../access/session.js";
import { createGoogleGrantLifecycle, type GoogleLifecycleActor, type GoogleLifecycleHumanActor, type GoogleLifecycleMailboxPolicyContext } from "./google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, googleGrantDocumentPath, type GoogleGrantBinding } from "./google-grant-vault.js";
import { gmailMailboxPolicyDocumentPath } from "./gmail-mailbox-policy-store.js";
import { createGmailMailboxAuthorizer, createGmailMailboxAccessPolicy, loadCurrentGmailMailboxSession, loadCurrentGmailMailboxApprover } from "./gmail-mailbox-access.js";
import { configuredGoogleOAuthClients, parseGoogleOAuthClients, exchangeGoogleOAuthCode, refreshGoogleOAuthToken, type GoogleOAuthTransportOptions, type GoogleOAuthClientConfiguration } from "./google-oauth-client.js";
import { createGoogleOAuthStart, consumeGoogleOAuthState } from "./google-oauth-state.js";
import { nativeGooglePrivateRoots, nativeGoogleProjectRoots } from "./native-gmail-paths.js";
import { createNativeGmailSlotStore, nativeGmailSlotRegistryWriteReceipts, type NativeGmailActive, type NativeGmailAttempt, type NativeGmailRecord, type NativeGmailDocument, NATIVE_GMAIL_RECORD_CAPACITY } from "./native-gmail-store.js";
import { nativeGmailRegistryActiveFields, nativeGmailRegistryAttemptFields, inspectNativeGoogleRegistryWriteReceipt, nativeGoogleSlotDigest } from "./native-google-registry.js";
import { createNativeYouTubeSlotStore } from "./native-youtube-store.js";
import { runNativeGoogleRegistryMaintenance } from "./native-google-registry-maintenance.js";
import { verifyNativeGmailProfile } from "./native-gmail-profile.js";
import { readGmailInbox, type GmailInboxContinuation, type GmailInboxLimits } from "./gmail-inbox-reader.js";
import { gmailMailboxFamilyId, type GmailMailboxAuthorizationRequest, type GmailMailboxCachedItem } from "./gmail-mailbox-cache.js";
import { assertGmailSyncWorkerCapability, withGmailSyncWorkerAuthority, type GmailSyncWorkerCapability } from "./gmail-runtime-authority.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u), tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u).refine(value => value !== "occasionally-odd");
const queryVersion = z.string().regex(/^(?:0|[1-9][0-9]{0,15})$/u).transform(Number).pipe(integer);
const jobDraftQuery = z.object({
  expectedConnectionVersion: queryVersion,
  expectedCacheRevision: queryVersion,
  expectedItemVersion: queryVersion.refine(value => value > 0),
}).strict();
const contextSchema = z.object({ tenantId: tenant, userId: reference, authSessionId: z.string().min(16).max(180).regex(/^[\x21-\x7e]+$/u) }).strict();
export type NativeGmailRequestContext = z.infer<typeof contextSchema>;
export type NativeGmailPublicClientIdentity = Pick<GoogleOAuthClientConfiguration, "key" | "projectId" | "clientId" | "redirectUri" | "features"> & { secretConfigured?: boolean };
export type NativeGmailRuntimeOptions = {
  env?: Record<string, string | undefined>; enabled?: boolean; now?: () => number; transport?: GoogleOAuthTransportOptions; readerLimits?: Partial<GmailInboxLimits>;
  allowedOrigins?: string[]; callbackPaths?: string[]; maintenanceReady?: () => boolean;
  coverage?: (projectId: string) => "complete-managed" | "unknown";
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  loadCurrentMembershipRole?: (tenantId: string, userId: string) => Promise<"owner" | "admin" | "member" | "client" | null>;
  categories?: (tenantId: string) => Promise<Array<{ id: string; name: string; active?: boolean }>>;
};
const messages: Record<string, string> = {
  NATIVE_GMAIL_INPUT: "Check the mailbox request fields.", NATIVE_GMAIL_ACCESS: "Current mailbox access is required.",
  NATIVE_GMAIL_MANAGER: "A current workspace owner or administrator is required.", NATIVE_GMAIL_SETUP: "Native Gmail needs administrator setup before connecting or syncing.",
  NATIVE_GMAIL_CONFLICT: "The mailbox changed. Refresh before retrying.", NATIVE_GMAIL_PENDING: "This mailbox authorization is already in progress.",
  NATIVE_GMAIL_CAPACITY: "This workspace already has sixteen Gmail mailbox records.", NATIVE_GMAIL_DUPLICATE: "This Google account is already connected here. Reconnect its existing mailbox.",
  NATIVE_GMAIL_ATTEMPT: "This mailbox authorization is unavailable or expired. Start again.", NATIVE_GMAIL_ACCOUNT: "Use the connected Google account, or disconnect locally before switching accounts.",
  FRESH_AUTHORIZATION_REQUIRED: "Start a fresh Google authorization. The previous mailbox was preserved.",
  MAILBOX_DISCONNECT_REQUIRED: "Disconnect this workspace mailbox locally before choosing another account or client.", MAILBOX_SHARED_ROUTING_REQUIRED: "This account requires an explicit shared-mailbox routing review before it can be added here.",
  NATIVE_GMAIL_UNAVAILABLE: "The mailbox operation is unavailable. Saved data was preserved.", NATIVE_GMAIL_SYNC: "Mailbox sync could not finish. Its committed data was preserved.",
};
export class NativeGmailRuntimeError extends Error {
  constructor(readonly code: string, readonly statusCode = 409, readonly reconnectTarget?: { existingRecordId: string; existingConnectionId: string | null }) { super(messages[code] || messages.NATIVE_GMAIL_UNAVAILABLE); this.name = "NativeGmailRuntimeError"; }
}
function fail(code: string, status = 409): never { throw new NativeGmailRuntimeError(code, status); }
function checked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> { const result = schema.safeParse(input); if (!result.success) fail("NATIVE_GMAIL_INPUT", 400); return result.data; }
const hash = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const newId = () => randomBytes(24).toString("base64url");
type RecordView = NativeGmailRecord & { tenantId: string; revision: number };
type ViewTarget = { recordId: string; version: number; active: NativeGmailActive | null; cacheRevision?: number; operation?: "read" | "sync"; attempt?: { id: string; version: number; phase: NativeGmailAttempt["phase"] } };
type ViewFrame = { ctx: NativeGmailRequestContext; manage: boolean; canManage?: boolean; targets: ViewTarget[] };
const resource = (active: NativeGmailActive) => ({ tenantId: active.mailbox.tenantId, connectionId: active.mailbox.connectionId, principalId: active.mailbox.principalId, mailboxEmail: active.mailbox.mailboxEmail });
const family = (active: NativeGmailActive) => gmailMailboxFamilyId(resource(active));
const actorOf = (ctx: NativeGmailRequestContext): GoogleLifecycleHumanActor => ({ kind: "human", actorId: ctx.userId, sessionId: ctx.authSessionId });
const terminal = (attempt: NativeGmailAttempt) => ["completed", "failed", "cancelled"].includes(attempt.phase);
const bindingAuthorizationId = (binding: GoogleGrantBinding) => binding.identity.authorizationContext?.kind === "gmail_mailbox" ? binding.identity.authorizationContext.authorizationId : undefined;

async function currentMembershipRole(tenantId: string, userId: string) {
  return (await loadCurrentGmailMailboxApprover(userId, tenantId))?.role || null;
}

export function createNativeGmailRuntime(input: NativeGmailRuntimeOptions = {}) {
  const env = Object.freeze({ ...(input.env || process.env) }), now = input.now || Date.now, transport = { ...input.transport, now }, clients = configuredGoogleOAuthClients(env), roots = nativeGooglePrivateRoots(env);
  const loadSession = input.loadCurrentSession || loadCurrentGmailMailboxSession, loadRole = input.loadCurrentMembershipRole || currentMembershipRole;
  const enabled = input.enabled === undefined ? env.PHANTOMFORCE_NATIVE_GMAIL_ENABLED === "true" : input.enabled === true, maintenanceReady = input.maintenanceReady || (() => false), coverage = input.coverage || (() => env.PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE === "complete-managed" ? "complete-managed" : "unknown");
  const origins = Object.freeze([...(input.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])]), callbackPaths = Object.freeze([...(input.callbackPaths || ["/app/google-mailbox-callback.html"])]);
  const readerLimits = Object.freeze({ maxMessagePages: 2, maxHistoryPages: 2, maxMessages: 20, maxRequests: 12, pageSize: 20, maxDurationMs: 4500, requestTimeoutMs: 2500, ...input.readerLimits });
  const projects = new Map<string, ReturnType<typeof createGoogleGrantLifecycle>>();
  let store: ReturnType<typeof createNativeGmailSlotStore> | undefined;
  let maintenanceCursor: string | undefined;
  const maintenanceRecordCursors = new Map<string, number>();
  let projectMaintenanceIndex = 0;
  let closed = false;
  let configurationChanging = false;
  let configurationAbort = new AbortController();
  const activeMutations = new Set<symbol>();
  const configurationRollbacks: Array<() => Promise<unknown>> = [];
  const activeExecutions = new Set<string>();
  const issuedViews = new WeakMap<object, ViewFrame>();
  function slotStore() { return store ||= createNativeGmailSlotStore({ root: roots.attempts, env, now,
    registryProjects: roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) }); }
  const view = (document: NativeGmailDocument, record: NativeGmailRecord): RecordView => ({ ...structuredClone(record), tenantId: document.tenantId, revision: document.revision });
  function recordOf(document: NativeGmailDocument, target: { recordId?: string; connectionId?: string; attemptId?: string }) {
    const matches = document.records.filter(record => target.recordId ? record.recordId === target.recordId : target.connectionId ? record.active?.id === target.connectionId : target.attemptId ? record.attempt?.id === target.attemptId : false);
    if (matches.length !== 1) fail(target.attemptId ? "NATIVE_GMAIL_ATTEMPT" : "NATIVE_GMAIL_CONFLICT", target.attemptId ? 403 : 409);
    if (target.connectionId && matches[0].active?.id !== target.connectionId || target.attemptId && matches[0].attempt?.id !== target.attemptId) fail("NATIVE_GMAIL_ATTEMPT", 403);
    return view(document, matches[0]);
  }
  async function readRecord(tenantId: string, target: { recordId?: string; connectionId?: string; attemptId?: string }) {
    return recordOf(await slotStore().readDocument(tenantId), target);
  }
  function uniquePrincipal(document: NativeGmailDocument, recordId: string, binding: GoogleGrantBinding) {
    const same = (other: GoogleGrantBinding) => other.identity.projectId === binding.identity.projectId && other.identity.clientId === binding.identity.clientId
      && other.identity.principal.issuer === binding.identity.principal.issuer && other.identity.principal.subject === binding.identity.principal.subject;
    const duplicate = document.records.find(record => record.recordId !== recordId && (record.active && same(record.active.binding)
      || record.attempt?.candidate && !terminal(record.attempt) && same(record.attempt.candidate.binding)));
    if (duplicate) throw new NativeGmailRuntimeError("NATIVE_GMAIL_DUPLICATE", 409, { existingRecordId: duplicate.recordId, existingConnectionId: duplicate.active?.id || null });
  }
  const recordFields = ({ tenantId: _tenantId, revision: _revision, ...record }: RecordView) => record;
  async function updateRecord(original: RecordView, mutate: (draft: RecordView) => void) {
    // Tenant CAS protects the encrypted document. Only this record is compared
    // and replaced, so a sibling update cannot invalidate its current version.
    for (let count = 0; count < 8; count++) {
      const current = await readRecord(original.tenantId, { recordId: original.recordId });
      if (hash(recordFields(current)) !== hash(recordFields(original))) fail("NATIVE_GMAIL_CONFLICT");
      try {
        const saved = await slotStore().updateDocument(original.tenantId, { expectedRevision: current.revision }, document => {
          const next = view(document, document.records.find(row => row.recordId === original.recordId)!); mutate(next);
          document.records[document.records.findIndex(row => row.recordId === original.recordId)] = recordFields(next);
        });
        return recordOf(saved, { recordId: original.recordId });
      } catch (error) { if ((error as { code?: string }).code !== "GMAIL_SLOT_CONFLICT" || count === 7) throw error; }
    }
    fail("NATIVE_GMAIL_CONFLICT");
  }
  function fileSignature(path: string): string {
    let parent = dirname(path);
    const comparable = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
    while (true) {
      try {
        const info = lstatSync(parent);
        if (!info.isDirectory() || info.isSymbolicLink() || comparable(realpathSync(parent)) !== comparable(parent)) fail("NATIVE_GMAIL_UNAVAILABLE", 503);
        const pin = [comparable(parent), info.dev, info.ino];
        try { const leaf = lstatSync(path); if (!leaf.isFile() || leaf.isSymbolicLink() || leaf.nlink !== 1 || leaf.size > 64 * 1024 * 1024) fail("NATIVE_GMAIL_UNAVAILABLE", 503); return JSON.stringify([pin, leaf.dev, leaf.ino, leaf.size, leaf.mtimeMs, leaf.ctimeMs]); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return JSON.stringify([pin, "missing"]); throw error; }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const next = dirname(parent); if (next === parent) fail("NATIVE_GMAIL_UNAVAILABLE", 503); parent = next; }
    }
  }
  const activeProof = (active: NativeGmailActive | null) => active ? { id: active.id, binding: active.binding, mailbox: active.mailbox, epoch: active.epoch, groupEpoch: active.groupEpoch } : null;
  async function prepareViewFence(ctxInput: NativeGmailRequestContext, value: object): Promise<{ assertCurrent: () => void }> {
    const ctx = checked(contextSchema, ctxInput), frame = value && typeof value === "object" ? issuedViews.get(value) : undefined;
    if (!frame || hash(frame.ctx) !== hash(ctx)) fail("NATIVE_GMAIL_ACCESS", 403);
    const paths = new Set<string>();
    if (env.PHANTOMFORCE_OAUTH_VAULT_SECRET && env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) paths.add(join(roots.attempts, "gslot_" + nativeGoogleSlotDigest(ctx.tenantId) + ".json"));
    for (const target of frame.targets) if (target.active) {
      const active = target.active, scoped = roots.projects.find(row => row.projectId === active.projectId); if (!scoped) fail("NATIVE_GMAIL_CONFLICT");
      paths.add(project(active.projectId).journalPath); paths.add(googleGrantDocumentPath(active.binding.identity, { root: scoped.vault }));
      paths.add(join(scoped.cache, family(active) + ".json"));
      paths.add(gmailMailboxPolicyDocumentPath({ projectId: active.projectId, groupId: googleGrantRevokeGroupId(active.binding.identity), groupEpoch: active.groupEpoch, binding: active.mailbox, epoch: active.epoch }, { root: scoped.policies }));
    }
    const names = [...paths].sort();
    // Shared journals can change for B while proving A. Retry the original A
    // proof, never rebind it to a newer A, and bound sustained writer churn.
    for (let count = 0; count < 4; count++) {
      const signatures = names.map(fileSignature), owner = await human(ctx, frame.manage);
      if (frame.canManage !== undefined && owner.canManage !== frame.canManage) fail("NATIVE_GMAIL_ACCESS", 403);
      const document = frame.targets.length ? await slotStore().readDocument(ctx.tenantId) : null;
      for (const target of frame.targets) {
        const current = recordOf(document!, { recordId: target.recordId });
        if (current.version !== target.version || hash(activeProof(current.active)) !== hash(activeProof(target.active))
          || target.attempt && (current.attempt?.id !== target.attempt.id || current.attempt.version !== target.attempt.version || current.attempt.phase !== target.attempt.phase)) fail("NATIVE_GMAIL_CONFLICT");
        if (!target.active || !target.operation) continue;
        const active = target.active, coordinator = project(active.projectId);
        if (target.operation === "read") {
          const cached = await coordinator.readMailbox(owner.actor, active.binding, family(active));
          if (target.cacheRevision !== undefined && cached.revision !== target.cacheRevision) fail("NATIVE_GMAIL_CONFLICT");
        } else if (!await coordinator.canMailboxOperation(owner.actor, active.binding, family(active), "sync")) fail("NATIVE_GMAIL_ACCESS", 403);
      }
      const final = await human(ctx, frame.manage);
      if (frame.canManage !== undefined && final.canManage !== frame.canManage) fail("NATIVE_GMAIL_ACCESS", 403);
      if (names.some((path, index) => fileSignature(path) !== signatures[index])) continue;
      const deadline = performance.now() + 30_000;
      return { assertCurrent() { if (closed || configurationChanging || performance.now() >= deadline || names.some((path, index) => fileSignature(path) !== signatures[index])) fail("NATIVE_GMAIL_CONFLICT"); } };
    }
    fail("NATIVE_GMAIL_CONFLICT");
  }
  async function finishResponse<T extends object>(method: string, ctx: NativeGmailRequestContext, value: T): Promise<T> {
    const result = value as Record<string, any>, manage = ["start", "complete", "attemptStatus", "cancelAttempt", "recoverAttempt", "settings", "disconnect", "previewRevocation", "jobDraftSource", "sentMessageEvidence"].includes(method);
    const targets: ViewTarget[] = [], document = env.PHANTOMFORCE_OAUTH_VAULT_SECRET && env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID ? await slotStore().readDocument(ctx.tenantId) : null;
    const add = (dto: { recordId?: string; id?: string; connectionId?: string; version?: number; connectionVersion?: number; cacheRevision?: number; cache?: { revision: number }; readReady?: boolean }, operation?: "read" | "sync") => {
      if (!document) fail("NATIVE_GMAIL_CONFLICT");
      const record = recordOf(document, { recordId: dto.recordId, connectionId: dto.connectionId || dto.id });
      const version = dto.version ?? dto.connectionVersion;
      if (record.version !== version) fail("NATIVE_GMAIL_CONFLICT");
      targets.push({ recordId: record.recordId, version, active: structuredClone(record.active), ...(operation ? { operation, cacheRevision: dto.cacheRevision ?? dto.cache?.revision } : {}) });
    };
    if (Array.isArray(result.mailboxes)) for (const mailbox of result.mailboxes) add(mailbox, mailbox.readReady ? "read" : undefined);
    else if (result.mailbox) add(result.mailbox, result.mailbox.readReady ? "read" : undefined);
    else if (result.connectionId) add(result.disconnected ? { ...result, connectionId: undefined } : result, method === "messages" || method === "triage" || method === "jobDraftSource" || method === "sentMessageEvidence" ? "read" : method === "sync" ? "sync" : undefined);
    for (const pending of [...(Array.isArray(result.pendingAuthorizations) ? result.pendingAuthorizations : []), ...(result.attemptId ? [result] : [])]) {
      const record = recordOf(document!, { recordId: pending.recordId, attemptId: pending.attemptId });
      const currentAttempt = record.attempt;
      if (!currentAttempt || currentAttempt.version !== pending.attemptVersion) fail("NATIVE_GMAIL_CONFLICT");
      const phase = pending.phase || (pending.received ? "completed" : pending.authorizationUrl ? "pending" : null);
      if (phase && currentAttempt.phase !== phase) fail("NATIVE_GMAIL_CONFLICT");
      const existing = targets.find(target => target.recordId === record.recordId);
      const attempt = { id: currentAttempt.id, version: currentAttempt.version, phase: currentAttempt.phase };
      if (existing) existing.attempt = attempt;
      else targets.push({ recordId: record.recordId, version: record.version, active: structuredClone(record.active), attempt });
    }
    issuedViews.set(value, { ctx: { ...ctx }, manage, ...(typeof result.canManage === "boolean" ? { canManage: result.canManage } : {}), targets });
    const fence = await prepareViewFence(ctx, value); fence.assertCurrent(); return value;
  }
  const stamp = () => new Date(now()).toISOString();
  function clientFor(key: string) { const client = clients.find(value => value.key === key && value.features.includes("gmail-inbox")); if (!client) fail("NATIVE_GMAIL_SETUP", 503); return client; }
  function callbackAllowed(client: ReturnType<typeof clientFor>) { const url = new URL(client.redirectUri); return origins.includes(url.origin) && callbackPaths.includes(url.pathname); }
  function readiness() {
    const secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET;
    const configured = typeof secret === "string" && secret.length >= 32 && secret.length <= 4096 && secret.trim() === secret && !/[\u0000-\u001f\u007f]/u.test(secret)
      && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u.test(env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "") && clients.some(client => client.features.includes("gmail-inbox") && callbackAllowed(client));
    if (closed || configurationChanging || !configured || !enabled) return { state: "configuration_required" as const, canConnect: false, message: "Native Gmail needs administrator setup." };
    if (maintenanceReady() !== true || clients.some(client => coverage(client.projectId) !== "complete-managed")) return { state: "attention" as const, canConnect: false, message: "Native Gmail maintenance or coverage needs administrator review." };
    return { state: "ready" as const, canConnect: true, message: "Native Gmail read connections are available." };
  }
  function ready() { if (!readiness().canConnect) fail("NATIVE_GMAIL_SETUP", 503); }
  async function human(raw: NativeGmailRequestContext, manage = false) {
    if (closed || configurationChanging) fail("NATIVE_GMAIL_SETUP", 503);
    const ctx = checked(contextSchema, raw), fresh = await loadSession(ctx.authSessionId);
    const memberships = fresh?.memberships?.filter(row => row.orgId === ctx.tenantId) || [];
    if (!fresh || fresh.userId !== ctx.userId || fresh.authSessionId !== ctx.authSessionId || fresh.id !== "db:" + ctx.authSessionId || memberships.length !== 1) fail("NATIVE_GMAIL_ACCESS", 403);
    const canManage = ["owner", "admin"].includes(memberships[0].role);
    if (manage && !canManage) fail("NATIVE_GMAIL_MANAGER", 403);
    return { ctx, actor: actorOf(ctx), canManage, session: { ...fresh, orgId: ctx.tenantId, businessTenantId: ctx.tenantId, memberships: fresh.memberships?.map(row => ({ ...row })) } };
  }
  async function workerCurrent(capability: GmailSyncWorkerCapability) {
    if (closed || configurationChanging) fail("NATIVE_GMAIL_SETUP", 503);
    const claims = assertGmailSyncWorkerCapability(capability), slot = await readRecord(claims.tenantId, { connectionId: claims.connectionId }), active = slot.active, approval = active?.autoSync.approval;
    if (!active?.autoSync.enabled || !approval || approval.pausedReason || approval.id !== claims.approvalId || slot.job?.id !== claims.jobId
      || slot.version !== claims.connectionVersion || active.id !== claims.connectionId || active.groupEpoch !== claims.groupEpoch || active.epoch !== claims.resourceEpoch
      || active.mailbox.revision !== claims.bindingRevision || approval.policyRevision !== claims.policyRevision) fail("NATIVE_GMAIL_ACCESS", 403);
    const role = await loadRole(claims.tenantId, claims.approverUserId); if (role !== "owner" && role !== "admin") fail("NATIVE_GMAIL_MANAGER", 403);
    assertGmailSyncWorkerCapability(capability); return { claims, slot, active, approval };
  }
  function project(projectId: string) {
    const existing = projects.get(projectId); if (existing) return existing;
    const paths = roots.projects.find(value => value.projectId === projectId); if (!paths) fail("NATIVE_GMAIL_SETUP", 503);
    const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, env, now, vault: { root: paths.vault, env, now },
      registry: { projectId, revision: 1, clientIds: clients.filter(client => client.projectId === projectId).map(client => client.clientId).sort(), legacyCoverage: coverage(projectId) }, youtube: { root: paths.youtube },
      nativeRegistry: { gmailRoot: roots.attempts }, authorize: async ({ actor, action, tenantIds }) => {
        if (closed || configurationChanging) return false;
        if (actor.kind === "sync_worker") { if (action !== "read") return false; const current = await workerCurrent(actor.workerCapability); return current.claims.approverUserId === actor.actorId && tenantIds.length === 1 && tenantIds[0] === current.claims.tenantId; }
        const fresh = await loadSession(actor.sessionId); if (!fresh || fresh.userId !== actor.actorId || fresh.authSessionId !== actor.sessionId || fresh.id !== "db:" + actor.sessionId) return false;
        return tenantIds.every(tenantId => { const members = fresh.memberships?.filter(row => row.orgId === tenantId) || []; return members.length === 1 && (action === "read" || ["owner", "admin"].includes(members[0].role)); });
      }, mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (actor, request, policyContext) => {
        if (closed || configurationChanging) fail("NATIVE_GMAIL_SETUP", 503);
        if (actor.kind === "sync_worker") {
          if (!["read", "sync"].includes(request.operation)) fail("NATIVE_GMAIL_ACCESS", 403);
          const current = await workerCurrent(actor.workerCapability); policyContext.assertLifecycle(request); const policy = await policyContext.loadPolicy();
          assertGmailSyncWorkerCapability(actor.workerCapability, { tenantId: request.resource.tenantId, connectionId: request.resource.connectionId, bindingRevision: request.bindingRevision, resourceEpoch: request.epoch, policyRevision: String(policy.revision) });
          if (current.claims.approverUserId !== request.actorId) fail("NATIVE_GMAIL_ACCESS", 403); return { ...request, policyRevision: String(policy.revision) };
        }
        const fresh = await loadSession(actor.sessionId); if (!fresh || fresh.userId !== actor.actorId) fail("NATIVE_GMAIL_ACCESS", 403);
        const scoped = { ...fresh, orgId: request.resource.tenantId, businessTenantId: request.resource.tenantId };
        const authorizer = createGmailMailboxAuthorizer(scoped, { loadCurrentSession: loadSession, loadPolicy: () => policyContext.loadPolicy(), assertLifecycle: policyContext.assertLifecycle }); return authorizer(request);
      } } });
    projects.set(projectId, coordinator); return coordinator;
  }
  const stateOptions = { root: roots.state, secret: env.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, now };
  function activeSlot(slot: RecordView, connectionId: string, version: number) { if (!slot.active || slot.active.id !== connectionId || slot.version !== version) fail("NATIVE_GMAIL_CONFLICT"); return slot.active; }
  async function mailboxCategories(tenantId: string) {
    const result = input.categories ? await input.categories(tenantId) : [];
    return [{ id: "email", name: "Email" }, ...result.filter(row => row.active !== false && row.id !== "email").slice(0, 200).map(row => ({ id: checked(reference, row.id), name: checked(z.string().min(1).max(120), row.name) }))];
  }
  async function descriptor(ctx: NativeGmailRequestContext, slot: RecordView) {
    if (!slot.active) return null; const active = slot.active, owner = await human(ctx), coordinator = project(active.projectId);
    const attention = () => ({ id: active.id, recordId: slot.recordId, version: slot.version, provider: "gmail" as const, clientKey: active.clientKey, address: active.mailbox.mailboxEmail, displayName: "Workspace Gmail", status: "attention" as const,
      access: { read: false, sync: false, triage: false, manage: true }, readReady: false, syncReady: false, sendReady: false,
      routing: { mode: "dedicated" as const }, cache: { revision: active.committedRevision, lastSyncedAt: active.lastSyncedAt, stagePending: false, coverage: "unavailable" },
      autoSync: { enabled: active.autoSync.enabled, state: active.autoSync.enabled ? "paused" : "disabled", reason: active.lastErrorCode || "LIFECYCLE_ATTENTION" } });
    const probe = async (operation: "sync" | "triage") => { try { return await coordinator.canMailboxOperation(owner.actor, active.binding, family(active), operation); } catch { return false; } };
    const sync = await probe("sync"), triage = await probe("triage");
    let metadata: Awaited<ReturnType<typeof coordinator.mailboxMetadata>>;
    try { metadata = await coordinator.mailboxMetadata(owner.actor, active.binding); }
    catch (error) {
      const current = await human(ctx); if (!current.canManage) return null;
      return attention();
    }
    if (metadata.mailbox.revision !== active.mailbox.revision || metadata.epoch !== active.epoch || metadata.groupEpoch !== active.groupEpoch) return owner.canManage ? attention() : null;
    const grantReady = !metadata.accessExpired || metadata.hasRefreshToken;
    return { id: active.id, recordId: slot.recordId, version: slot.version, provider: "gmail" as const, ...(owner.canManage ? { clientKey: active.clientKey } : {}), address: active.mailbox.mailboxEmail, displayName: "Workspace Gmail", status: grantReady ? active.status : "needs_reauthorization" as const,
      access: { read: true, sync, triage, manage: owner.canManage }, readReady: true, syncReady: sync && readiness().canConnect && grantReady && active.status !== "needs_reauthorization", sendReady: false,
      routing: { mode: "dedicated" as const }, cache: { revision: metadata.cacheRevision, lastSyncedAt: active.lastSyncedAt, stagePending: false, coverage: "cached" },
      autoSync: { enabled: active.autoSync.enabled, state: active.autoSync.enabled ? active.autoSync.approval?.pausedReason ? "paused" : "ready" : "disabled", reason: active.autoSync.approval?.pausedReason || null } };
  }
  function attemptFor(slot: RecordView, ctx: NativeGmailRequestContext, id: string, version: number) {
    const attempt = slot.attempt;
    if (!attempt || attempt.id !== id || attempt.version !== version || attempt.actorId !== ctx.userId || attempt.sessionHash !== hash(ctx.authSessionId)) fail("NATIVE_GMAIL_ATTEMPT", 403);
    return attempt;
  }
  async function registeredUpdate(owner: Awaited<ReturnType<typeof human>>, original: RecordView, mutate: (draft: RecordView) => void,
    admissions: Array<{ component: "active" | "attempt"; binding: GoogleGrantBinding; authorizationFence?: NonNullable<NativeGmailAttempt["authorizationFence"]>;
      authorizationReceipt?: unknown; tokens?: unknown; authorizationAttemptVersion?: number }>) {
    if (!admissions.length) return updateRecord(original, mutate);
    for (let count = 0; count < 8; count++) {
      const document = await slotStore().readDocument(original.tenantId), current = recordOf(document, { recordId: original.recordId });
      if (hash(recordFields(current)) !== hash(recordFields(original))) fail("NATIVE_GMAIL_CONFLICT");
      const next = structuredClone(current); mutate(next);
      if (next.attempt?.candidate) uniquePrincipal(document, original.recordId, next.attempt.candidate.binding);
      if (next.active) uniquePrincipal(document, original.recordId, next.active.binding);
      const writes = [];
      for (const admission of admissions) {
        const coordinator = project(admission.binding.identity.projectId), value = next[admission.component]; if (!value) fail("NATIVE_GMAIL_CONFLICT");
        const providerFields = admission.component === "active" ? nativeGmailRegistryActiveFields(next.active!) : nativeGmailRegistryAttemptFields(next.attempt!);
        const authorizationFence = admission.authorizationFence || await coordinator.captureAuthorizationFence(owner.actor, { tenantId: original.tenantId, clientId: admission.binding.identity.clientId });
        const prepared = await coordinator.prepareNativeGmailRegistryWrite(owner.actor, admission.binding, { ...(original.registryLocator === "record" ? { recordId: original.recordId } : {}), providerFields, instanceId: randomBytes(32).toString("base64url"), expectedSlotRevision: current.revision,
          authorizationFence, ...(admission.authorizationReceipt ? { authorizationReceipt: admission.authorizationReceipt, tokens: admission.tokens, authorizationAttemptVersion: admission.authorizationAttemptVersion } : {}) });
        value.registryInstance = prepared.instance; writes.push({ instance: prepared.instance, permit: prepared.permit });
      }
      let saved: NativeGmailDocument;
      try {
        saved = await slotStore().updateDocument(original.tenantId, { expectedRevision: current.revision, registryWrites: writes }, draft => {
          if (next.attempt?.candidate) uniquePrincipal(draft, original.recordId, next.attempt.candidate.binding);
          if (next.active) uniquePrincipal(draft, original.recordId, next.active.binding);
          draft.records[draft.records.findIndex(row => row.recordId === original.recordId)] = recordFields(next);
        });
      } catch (error) { if ((error as { code?: string }).code === "GMAIL_SLOT_CONFLICT" && count < 7) continue; throw error; }
      for (const receipt of nativeGmailSlotRegistryWriteReceipts(saved)) {
        // This is deliberately after the document gate has been released.
        await project(inspectNativeGoogleRegistryWriteReceipt(receipt).scope.projectId).acknowledgeNativeGmailRegistryWrite(receipt);
      }
      return recordOf(saved, { recordId: original.recordId });
    }
    fail("NATIVE_GMAIL_CONFLICT");
  }
  async function failCurrentInstall(ctx: NativeGmailRequestContext, original: NativeGmailAttempt, clearCandidate: boolean) {
    let current: RecordView;
    try { current = await readRecord(ctx.tenantId, { attemptId: original.id }); } catch { fail("NATIVE_GMAIL_CONFLICT"); }
    const matches = (saved: RecordView) => saved.version === original.expectedConnectionVersion
      && saved.attempt?.id === original.id && saved.attempt.version === original.version && saved.attempt.phase === "installing"
      && saved.attempt.expectedConnectionVersion === original.expectedConnectionVersion;
    if (!matches(current)) fail("NATIVE_GMAIL_CONFLICT");
    await updateRecord(current, draft => {
      if (!matches(draft)) fail("NATIVE_GMAIL_CONFLICT");
      draft.attempt!.phase = "failed"; draft.attempt!.errorCode = "FRESH_AUTHORIZATION_REQUIRED";
      if (clearCandidate) { draft.attempt!.candidate = null; if (!draft.attempt!.expectedPrincipal) delete draft.attempt!.registryInstance; }
    });
  }
  async function installedReceipt(ctx: NativeGmailRequestContext, slot: RecordView, attempt: NativeGmailAttempt) {
    if (!slot.active || attempt.phase !== "completed" || slot.version !== attempt.expectedConnectionVersion + 1) fail("NATIVE_GMAIL_CONFLICT");
    const mailbox = await descriptor(ctx, slot); if (!mailbox || !mailbox.readReady) fail("NATIVE_GMAIL_UNAVAILABLE", 503);
    return { ok: true as const, tenant_id: ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, received: true, connectionId: slot.active.id, connectionVersion: slot.version, mailbox };
  }
  async function finalizeInstalled(ctx: NativeGmailRequestContext, attemptId: string, attemptVersion: number, recovery = false) {
    const owner = await human(ctx, true); let slot = await readRecord(ctx.tenantId, { attemptId }), attempt = recovery ? slot.attempt : attemptFor(slot, ctx, attemptId, attemptVersion);
    if (!attempt || attempt.id !== attemptId || attempt.version !== attemptVersion) fail("NATIVE_GMAIL_ATTEMPT"); const candidate = attempt.candidate;
    if (attempt.phase !== "installing" || !candidate || slot.version !== attempt.expectedConnectionVersion) fail("NATIVE_GMAIL_CONFLICT");
    const coordinator = project(attempt.projectId), metadata = await coordinator.mailboxMetadata(owner.actor, candidate.binding);
    if (metadata.mailbox.mailboxEmail !== candidate.mailbox.mailboxEmail || metadata.mailbox.revision !== candidate.mailbox.revision || metadata.epoch !== candidate.epoch) fail("NATIVE_GMAIL_CONFLICT");
    const version = slot.version + 1, at = stamp(), approveAutoSync = attempt.autoSync && attempt.actorId === ctx.userId;
    slot = await registeredUpdate(owner, slot, draft => {
      draft.version = version; draft.job = null;
      draft.active = { id: googleGrantBindingId(candidate!.binding), clientKey: attempt.clientKey, projectId: attempt.projectId, binding: candidate!.binding, mailbox: metadata.mailbox,
        groupEpoch: metadata.groupEpoch, epoch: metadata.epoch, status: "connected", committedRevision: metadata.cacheRevision,
        committedAt: attempt.intent === "reconnect" ? draft.active?.committedAt || null : null, lastSyncedAt: attempt.intent === "reconnect" ? draft.active?.lastSyncedAt || null : null, lastErrorCode: null,
        autoSync: { enabled: approveAutoSync, approval: approveAutoSync ? { id: newId(), approverUserId: ctx.userId, approvedAt: at, connectionVersion: version,
          bindingRevision: metadata.mailbox.revision, groupEpoch: metadata.groupEpoch, epoch: metadata.epoch, policyRevision: metadata.policyRevision, nextRunAt: at, pausedReason: null } : null } };
      draft.attempt!.phase = "completed"; draft.attempt!.authorizationUrl = null; draft.attempt!.errorCode = null; draft.attempt!.candidate!.phase = "publish";
    }, [{ component: "active", binding: candidate.binding }]);
    return installedReceipt(ctx, slot, slot.attempt!);
  }
  const itemDto = (row: GmailMailboxCachedItem) => ({ id: row.message.id, version: row.version, subject: row.message.subject, body: row.message.body,
    bodyState: row.message.bodyState, bodyTruncated: row.message.bodyTruncated, occurredAt: row.message.occurredAt,
    headers: { from: row.message.headers.from, to: row.message.headers.to, cc: row.message.headers.cc, replyTo: row.message.headers.replyTo, date: row.message.headers.date, messageId: row.message.headers.messageId, inReplyTo: row.message.headers.inReplyTo },
    hasBcc: typeof row.message.headers.bcc === "string" ? Boolean(row.message.headers.bcc.trim()) : null,
    labels: [...row.message.labels], triage: { ...row.triage } });
  const pageKey = () => { if (!env.PHANTOMFORCE_OAUTH_VAULT_SECRET) fail("NATIVE_GMAIL_SETUP", 503); return createHash("sha256").update("phantomforce:native-gmail-page:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(); };
  function encodePage(payload: object) { const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url"); return encoded + "." + createHmac("sha256", pageKey()).update(encoded).digest("base64url"); }
  function pageOffset(cursor: string | undefined, scope: { tenantId: string; sessionHash: string; connectionId: string; connectionVersion: number; cacheRevision: number }) {
    if (!cursor) return 0; if (cursor.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)) fail("NATIVE_GMAIL_CONFLICT");
    const [encoded, signature] = cursor.split("."); if (createHmac("sha256", pageKey()).update(encoded).digest("base64url") !== signature) fail("NATIVE_GMAIL_CONFLICT");
    let parsed: unknown; try { parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { fail("NATIVE_GMAIL_CONFLICT"); }
    const payload = checked(z.object({ tenantId: tenant, sessionHash: z.string().regex(/^[a-f0-9]{64}$/u), connectionId: reference, connectionVersion: integer, cacheRevision: integer, offset: integer.max(1000), expiresAt: integer }).strict(), parsed);
    const { offset, expiresAt, ...saved } = payload; if (expiresAt <= now() || hash(saved) !== hash(scope)) fail("NATIVE_GMAIL_CONFLICT"); return offset;
  }
  async function assertConnection(actor: GoogleLifecycleActor, active: NativeGmailActive, version: number) {
    if (actor.kind === "sync_worker") { await workerCurrent(actor.workerCapability); return; }
    await human({ tenantId: active.mailbox.tenantId, userId: actor.actorId, authSessionId: actor.sessionId });
    const current = await readRecord(active.mailbox.tenantId, { connectionId: active.id });
    if (current.version !== version || current.active?.id !== active.id || current.active.epoch !== active.epoch || current.active.mailbox.revision !== active.mailbox.revision) fail("NATIVE_GMAIL_CONFLICT");
  }
  async function updateSyncMetadata(active: NativeGmailActive, fields: { committedRevision?: number; committedAt?: string; errorCode?: string | null; status?: NativeGmailActive["status"] }) {
    for (let count = 0; count < 3; count++) {
      const slot = await readRecord(active.mailbox.tenantId, { connectionId: active.id }); if (slot.active?.id !== active.id || slot.active.epoch !== active.epoch || slot.active.mailbox.revision !== active.mailbox.revision) return;
      try { await updateRecord(slot, draft => {
        const target = draft.active!;
        if (fields.committedRevision !== undefined && fields.committedRevision >= target.committedRevision) { target.committedRevision = fields.committedRevision; target.committedAt = fields.committedAt || stamp(); target.lastSyncedAt = target.committedAt; }
        if (fields.errorCode !== undefined) target.lastErrorCode = fields.errorCode;
        if (fields.status) target.status = fields.status;
      }); return; } catch (error) { if ((error as { code?: string }).code !== "GMAIL_SLOT_CONFLICT" || count === 2) throw error; }
    }
  }
  function syncDto(active: NativeGmailActive, stage: { revision: number; stage: { complete: boolean; continuation?: { state: unknown } | null; items?: unknown[] } | null; stagedItems?: number }, canSync = true) {
    const checkpoint = stage.stage?.continuation?.state as Partial<GmailInboxContinuation> | undefined;
    const paused = Boolean(checkpoint?.paused || (checkpoint?.expiresAt && checkpoint.expiresAt <= now()));
    return { committedRevision: active.committedRevision, committedAt: active.committedAt, stage: { pending: Boolean(stage.stage), canContinue: Boolean(stage.stage && canSync && !paused),
      paused: paused || !canSync, reason: !canSync ? "SYNC_PERMISSION_REQUIRED" : paused ? "SYNC_RESTART_REQUIRED" : active.lastErrorCode, processedItems: stage.stagedItems || stage.stage?.items?.length || 0 } };
  }
  async function syncActive(actor: GoogleLifecycleActor, slot: RecordView) {
    ready(); const active = slot.active; if (!active) fail("NATIVE_GMAIL_CONFLICT");
    const coordinator = project(active.projectId), version = slot.version, client = clientFor(active.clientKey), familyId = family(active);
    await assertConnection(actor, active, version);
    let staged = await coordinator.readMailboxStage(actor, active.binding, familyId);
    if (staged.stage?.complete) {
      await assertConnection(actor, active, version); const committed = await coordinator.commitMailbox(actor, active.binding, familyId, { expectedRevision: staged.revision, syncId: staged.stage.syncId });
      await updateSyncMetadata(active, { committedRevision: committed.revision, committedAt: stamp(), errorCode: null, status: "connected" });
      const fresh = await readRecord(slot.tenantId, { recordId: slot.recordId }); return { cacheRevision: committed.revision, sync: syncDto(fresh.active || active, { revision: committed.revision, stage: null }) };
    }
    const checkpoint = staged.stage?.continuation?.state as GmailInboxContinuation | undefined;
    if (checkpoint && (checkpoint.paused || checkpoint.expiresAt <= now())) {
      await coordinator.abandonMailboxStage(actor, active.binding, familyId, { expectedRevision: staged.revision, syncId: staged.stage!.syncId });
      staged = await coordinator.readMailboxStage(actor, active.binding, familyId);
    }
    let grant = await coordinator.load(actor, active.binding, "gmail.readonly");
    const guardedFetch: typeof fetch = async (url, options) => {
      await assertConnection(actor, active, version);
      if (!await coordinator.canMailboxOperation(actor, active.binding, familyId, "sync")) fail("NATIVE_GMAIL_ACCESS", 403);
      await assertConnection(actor, active, version); return (transport.fetcher || fetch)(url, { ...options, signal: AbortSignal.any([...(options?.signal ? [options.signal] : []), configurationAbort.signal]) });
    };
    if (grant.requiresRefresh) {
      if (!grant.refreshToken) { await updateSyncMetadata(active, { errorCode: "GOOGLE_REAUTHORIZATION_REQUIRED", status: "needs_reauthorization" }); fail("NATIVE_GMAIL_ACCOUNT"); }
      let refreshed: Awaited<ReturnType<typeof refreshGoogleOAuthToken>>;
      try { refreshed = await refreshGoogleOAuthToken(grant.refreshToken, client, grant.scopes, { ...transport, fetcher: guardedFetch }); }
      catch (error) { if ((error as { code?: string }).code === "GOOGLE_REAUTHORIZATION_REQUIRED") await updateSyncMetadata(active, { errorCode: "GOOGLE_REAUTHORIZATION_REQUIRED", status: "needs_reauthorization" }); throw error; }
      await assertConnection(actor, active, version); await coordinator.refresh(actor, active.binding, refreshed, { credentialRevision: grant.credentialRevision, bindingRevision: grant.bindingRevision, groupEpoch: grant.groupEpoch, authorizationFence: grant.authorizationFence });
      grant = await coordinator.load(actor, active.binding, "gmail.readonly");
    }
    const mode = staged.stage?.mode || (active.lastErrorCode === "GMAIL_HISTORY_RESYNC_REQUIRED" ? "snapshot" : staged.committedCursor ? "history" : "snapshot");
    const result = await readGmailInbox({ binding: active.mailbox, proof: { verified: true, principalId: active.mailbox.principalId, mailboxEmail: active.mailbox.mailboxEmail, scopes: grant.scopes }, accessToken: grant.accessToken,
      ...(mode === "history" && staged.committedCursor ? { cursor: staged.committedCursor } : {}), mode, continuation: staged.stage?.continuation?.state as GmailInboxContinuation | undefined }, { fetcher: guardedFetch, now, limits: readerLimits,
      isBindingCurrent: () => !closed && (actor.kind !== "sync_worker" || (() => { try { assertGmailSyncWorkerCapability(actor.workerCapability); return true; } catch { return false; } })()) });
    await assertConnection(actor, active, version);
    if (result.failed) {
      if (result.resyncNeeded && staged.stage) await coordinator.abandonMailboxStage(actor, active.binding, familyId, { expectedRevision: staged.revision, syncId: staged.stage.syncId });
      const errorCode = result.resyncNeeded ? "GMAIL_HISTORY_RESYNC_REQUIRED" : result.errorCode === "authentication_required" ? "GOOGLE_REAUTHORIZATION_REQUIRED" : "GMAIL_SYNC_UNAVAILABLE";
      await updateSyncMetadata(active, { errorCode, status: errorCode === "GOOGLE_REAUTHORIZATION_REQUIRED" ? "needs_reauthorization" : "attention" });
      const current = await coordinator.readMailboxStage(actor, active.binding, familyId), fresh = await readRecord(slot.tenantId, { recordId: slot.recordId });
      return { cacheRevision: current.revision, sync: syncDto(fresh.active || active, current) };
    }
    const anchorHistoryId = staged.stage?.anchorHistoryId || (mode === "history" ? staged.committedCursor?.historyId : result.continuation?.baselineHistoryId || result.cursor?.historyId);
    if (!anchorHistoryId || (!result.continuation && !result.cursor)) fail("NATIVE_GMAIL_SYNC", 503);
    const syncId = staged.stage?.syncId || newId();
    const written = await coordinator.stageMailbox(actor, active.binding, familyId, { expectedRevision: staged.revision, syncId, mode, anchorHistoryId,
      items: result.items, deletions: result.deletedMessageIds, labelChanges: result.labelChanges, complete: result.coverage.complete,
      cursor: result.cursor, continuation: result.continuation ? { binding: active.mailbox, state: result.continuation } : null });
    if (result.coverage.complete) {
      await assertConnection(actor, active, version); const committed = await coordinator.commitMailbox(actor, active.binding, familyId, { expectedRevision: written.revision, syncId });
      await updateSyncMetadata(active, { committedRevision: committed.revision, committedAt: stamp(), errorCode: null, status: "connected" });
      const fresh = await readRecord(slot.tenantId, { recordId: slot.recordId }); return { cacheRevision: committed.revision, sync: syncDto(fresh.active || active, { revision: committed.revision, stage: null }) };
    }
    await updateSyncMetadata(active, { errorCode: null, status: "connected" });
    const current = await coordinator.readMailboxStage(actor, active.binding, familyId), fresh = await readRecord(slot.tenantId, { recordId: slot.recordId });
    return { cacheRevision: current.revision, sync: syncDto(fresh.active || active, current) };
  }
  async function prepareConfigurationChange() {
    if (closed || configurationChanging) fail("NATIVE_GMAIL_CONFLICT"); configurationChanging = true; configurationAbort.abort();
    const deadline = performance.now() + 30_000;
    while (activeMutations.size) { if (performance.now() >= deadline) fail("NATIVE_GMAIL_PENDING", 503); await wait(20); }
    await store?.close(); maintenanceCursor = undefined;
  }
  async function configurationChangeAllowed(previous: { clients: NativeGmailPublicClientIdentity[]; legacyCoverage: "complete-managed" | "unknown" }, next: { clients: NativeGmailPublicClientIdentity[]; legacyCoverage: "complete-managed" | "unknown" }) {
    if (!configurationChanging || closed || activeMutations.size) fail("NATIVE_GMAIL_CONFLICT");
    const publicClient = z.object({ key: reference, projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u), clientId: z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u), redirectUri: z.string().url().max(2048), features: z.array(z.enum(["gmail-inbox", "youtube-inbox", "youtube-analytics"])).min(1).max(3), secretConfigured: z.boolean().optional() }).strict();
    const oldClients = checked(z.array(publicClient).max(20), previous.clients), nextClients = checked(z.array(publicClient).max(20), next.clients);
    const identities = (values: NativeGmailPublicClientIdentity[], projectId: string) => values.filter(client => client.projectId === projectId).map(client => [client.key, client.clientId, client.features.includes("gmail-inbox")]).sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    const changedProjects = [...new Set([...oldClients, ...nextClients].map(client => client.projectId))].filter(projectId => previous.legacyCoverage !== next.legacyCoverage || hash(identities(oldClients, projectId)) !== hash(identities(nextClients, projectId)));
    if (!env.PHANTOMFORCE_OAUTH_VAULT_SECRET || !env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) return changedProjects.length === 0;
    // Retiring a persisted project needs a managed catalog migration. Leaving
    // its directory while dropping configuration would fail startup inventory.
    const affectedRoots = nativeGoogleProjectRoots([...new Set([...oldClients, ...nextClients].map(client => client.projectId))], env);
    for (const projectId of changedProjects) if (!nextClients.some(client => client.projectId === projectId)) {
      const paths = affectedRoots.find(row => row.projectId === projectId)!;
      try { await lstat(paths.root); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    let entries; try { entries = await opendir(roots.attempts, { bufferSize: 16 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (entries) try { let count = 0; while (true) { const entry = await entries.read(); if (!entry) break; if (++count > 2048 || !entry.isFile() || !/^[gy]slot_[a-f0-9]{64}\.json$/u.test(entry.name)) fail("NATIVE_GMAIL_CONFLICT"); } } finally { await entries.close(); }
    // The namespace is shared. A filename alone cannot attest a YouTube slot;
    // authenticate that complete inventory before any registry reconciliation.
    const youtubeStore = createNativeYouTubeSlotStore({ root: roots.attempts, env, now, registryProjects: roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) });
    let youtubeInventory; try { youtubeInventory = await youtubeStore.scanConfiguration(); } finally { await youtubeStore.close(); }
    if (!youtubeInventory.complete || youtubeInventory.items.some(row => changedProjects.includes(row.projectId))) return false;
    let cursor: string | undefined, visited = 0; const slots: RecordView[] = [];
    try { do { const batch = await slotStore().scanDocuments({ limit: 20, cursor }); cursor = batch.nextCursor || undefined; visited += batch.visited; if (visited > 2048 || batch.unavailable) fail("NATIVE_GMAIL_CONFLICT"); for (const document of batch.items) slots.push(...document.records.map(record => view(document, record))); } while (cursor); }
    finally { if (cursor) await slotStore().close(cursor); }
    if (slots.some(slot => slot.active && changedProjects.includes(slot.active.projectId) || slot.attempt?.candidate && changedProjects.includes(slot.attempt.projectId) && slot.attempt.phase === "installing")) return false;
    for (const slot of slots) if (slot.attempt && ["pending", "preparing"].includes(slot.attempt.phase)) await updateRecord(slot, draft => { draft.attempt!.phase = "cancelled"; draft.attempt!.authorizationUrl = null; });
    const desiredRoots = affectedRoots;
    const configured = (projectId: string, values: NativeGmailPublicClientIdentity[], coverage: "complete-managed" | "unknown") => {
      const paths = desiredRoots.find(row => row.projectId === projectId); if (!paths) fail("NATIVE_GMAIL_CONFLICT");
      return createGoogleGrantLifecycle({ root: paths.lifecycle, env, now, vault: { root: paths.vault, env, now }, registry: { projectId, revision: 1, clientIds: values.filter(client => client.projectId === projectId).map(client => client.clientId).sort(), legacyCoverage: coverage }, authorize: () => false, youtube: { root: paths.youtube },
        mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: () => { fail("NATIVE_GMAIL_ACCESS", 403); } } });
    };
    for (const projectId of changedProjects) {
      const removing = !nextClients.some(client => client.projectId === projectId), coordinator = configured(projectId, removing ? oldClients : nextClients, removing ? previous.legacyCoverage : next.legacyCoverage);
      try { await stat(coordinator.journalPath); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const paths = desiredRoots.find(row => row.projectId === projectId)!;
        for (const directory of [paths.root, paths.lifecycle, paths.vault, paths.cache, paths.policies, paths.youtube]) {
          let info; try { info = await lstat(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
          const actual = await realpath(directory), comparable = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
          if (!info.isDirectory() || info.isSymbolicLink() || comparable(actual) !== comparable(directory)) fail("NATIVE_GMAIL_CONFLICT");
          if (directory === paths.root) {
            const listing = await opendir(directory, { bufferSize: 1 }); try { let count = 0; while (true) { const entry = await listing.read(); if (!entry) break; if (++count > 5 || !entry.isDirectory() || !["lifecycle", "vault", "cache", "policies", "youtube"].includes(entry.name)) fail("NATIVE_GMAIL_CONFLICT"); } } finally { await listing.close(); }
            continue;
          }
          const listing = await opendir(directory, { bufferSize: 1 }); try { if (await listing.read()) fail("NATIVE_GMAIL_CONFLICT"); } finally { await listing.close(); }
        }
        continue;
      }
      await coordinator.reconcileEmptyRegistry({ nativeRefsAbsent: true, forceFence: removing });
      if (oldClients.some(client => client.projectId === projectId)) configurationRollbacks.push(() => configured(projectId, oldClients, previous.legacyCoverage).reconcileEmptyRegistry({ nativeRefsAbsent: true }));
    }
    return true;
  }
  async function finishConfigurationChange(committed = false) {
    if (committed || closed) { configurationRollbacks.length = 0; configurationChanging = false; return; }
    try { for (const rollback of configurationRollbacks.reverse()) await rollback(); }
    catch (error) { closed = true; throw error; }
    finally { configurationRollbacks.length = 0; configurationChanging = false; configurationAbort = new AbortController(); }
  }
  // Provider transport is never invoked from a slot mutator or a lifecycle gate.
  const api = {
    roots, readiness, prepareViewFence,
    prepareConfigurationChange, configurationChangeAllowed, finishConfigurationChange,
    configurationStatus() { return { ...readiness(), enabled, encryptionConfigured: Boolean(env.PHANTOMFORCE_OAUTH_VAULT_SECRET && env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID), gmailClientsConfigured: clients.filter(client => client.features.includes("gmail-inbox")).length, providerAuthorized: false, sendReady: false }; },
    async close() { closed = true; configurationAbort.abort(); maintenanceCursor = undefined; maintenanceRecordCursors.clear(); await store?.close(); },
    /** Internal operator hook. The caller must serialize configuration writers,
     * quiesce every serving process, and atomically swap the replacement runtime
     * inside commit. No HTTP-supplied actor or private store handle is accepted. */
    async withConfigurationTransition<T>(nextClientsInput: GoogleOAuthClientConfiguration[], commit: () => Promise<T>): Promise<T> {
      if (typeof commit !== "function") fail("NATIVE_GMAIL_INPUT", 400); await prepareConfigurationChange();
      try {
        const currentCoverage = clients.length ? coverage(clients[0].projectId) : "unknown";
        const publicClients = (values: GoogleOAuthClientConfiguration[]) => values.map(({ clientSecret: _secret, ...client }) => client);
        if (!await configurationChangeAllowed({ clients: publicClients(clients), legacyCoverage: currentCoverage }, { clients: publicClients(parseGoogleOAuthClients(nextClientsInput)), legacyCoverage: currentCoverage })) fail("NATIVE_GMAIL_CONFLICT");
        const result = await commit(); closed = true; await store?.close(); await finishConfigurationChange(true); return result;
      } catch (error) { await finishConfigurationChange(false); throw error; }
    },
    async list(ctxInput: NativeGmailRequestContext) {
      const owner = await human(ctxInput), setup = { ...readiness(), canConnect: owner.canManage && readiness().canConnect };
      const clientDtos = clients.filter(client => client.features.includes("gmail-inbox")).map(client => ({ clientKey: client.key, key: client.key, label: client.key }));
      if (!env.PHANTOMFORCE_OAUTH_VAULT_SECRET || !env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) return { ok: true, schemaVersion: 2 as const, tenant_id: owner.ctx.tenantId, canManage: owner.canManage, readiness: setup, mailboxes: [], ...(owner.canManage ? { clients: clientDtos, pendingAuthorizations: [] } : {}) };
      const document = await slotStore().readDocument(owner.ctx.tenantId), mailboxes = [];
      for (const record of document.records) {
        if (!record.active) continue;
        const mailbox = await descriptor(owner.ctx, view(document, record)); if (mailbox) mailboxes.push(mailbox);
      }
      // A failure in B cannot manufacture an identity for a nondelegate or erase A.
      // Each visible identity is fenced against its own current connection.
      for (const mailbox of mailboxes) { const current = recordOf(document, { recordId: mailbox.recordId }); await assertConnection(owner.actor, current.active!, current.version); }
      await human(owner.ctx);
      const pendingAuthorizations = document.records.filter(record => record.attempt && !terminal(record.attempt)).map(record => ({ recordId: record.recordId, connectionId: record.active?.id || null, connectionVersion: record.version,
        attemptId: record.attempt!.id, attemptVersion: record.attempt!.version, phase: record.attempt!.phase, expiresAt: record.attempt!.expiresAt,
        needsRecovery: ["installing", "exchanging"].includes(record.attempt!.phase) && !activeExecutions.has(record.attempt!.id) }));
      const legacy = document.records.length === 1 && document.records[0].registryLocator === "legacy" ? document.records[0] : null;
      return { ok: true, schemaVersion: 2 as const, tenant_id: owner.ctx.tenantId, canManage: owner.canManage, readiness: setup, mailboxes, ...(owner.canManage ? { clients: clientDtos,
        pendingAuthorizations, capacity: { limit: NATIVE_GMAIL_RECORD_CAPACITY, used: document.records.filter(record => record.active || record.job || record.attempt && (!terminal(record.attempt) || record.attempt.candidate)).length, remaining: NATIVE_GMAIL_RECORD_CAPACITY - document.records.filter(record => record.active || record.job || record.attempt && (!terminal(record.attempt) || record.attempt.candidate)).length },
        ...(legacy ? { connectionVersion: legacy.version, pendingAuthorization: pendingAuthorizations[0] || null } : document.records.length === 0 ? { connectionVersion: 0, pendingAuthorization: null } : {}) } : {}) };
    },
    async start(ctxInput: NativeGmailRequestContext, raw: unknown) {
      const owner = await human(ctxInput, true); ready();
      const fields = checked(z.object({ recordId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), startRequestId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), clientKey: reference, intent: z.enum(["connect", "reconnect"]), connectionId: reference.optional(), expectedConnectionVersion: integer,
        routing: z.object({ mode: z.literal("dedicated") }).strict(), autoSync: z.object({ enabled: z.boolean() }).strict() }).strict(), raw), client = clientFor(fields.clientKey);
      if (!callbackAllowed(client)) fail("NATIVE_GMAIL_SETUP", 503);
      let document = await slotStore().readDocument(owner.ctx.tenantId), slot: RecordView, reservedAttemptId: string | null = null, expectedVersion = fields.expectedConnectionVersion;
      const retriesFor = (saved: NativeGmailDocument) => {
        const owned = saved.records.filter(record => record.attempt?.actorId === owner.ctx.userId && record.attempt.sessionHash === hash(owner.ctx.authSessionId));
        if (fields.startRequestId) {
          const matches = owned.filter(record => record.attempt!.startRequestId === fields.startRequestId);
          if (matches.some(record => record.attempt!.clientConfigDigest !== hash(client) || record.attempt!.intent !== fields.intent || record.attempt!.autoSync !== fields.autoSync.enabled
            || fields.recordId && fields.recordId !== record.recordId || fields.connectionId && fields.connectionId !== record.active?.id)) fail("NATIVE_GMAIL_CONFLICT");
          return matches;
        }
        return owned.filter(record => record.attempt!.clientConfigDigest === hash(client) && record.attempt!.intent === fields.intent && record.version === fields.expectedConnectionVersion
          && record.attempt!.startRequestId === undefined && !terminal(record.attempt!) && Date.parse(record.attempt!.expiresAt) > now());
      };
      const selectRetry = (saved: NativeGmailDocument, record: NativeGmailRecord) => {
        if (record.attempt?.autoSync !== fields.autoSync.enabled) fail("NATIVE_GMAIL_CONFLICT");
        // expected0 without an issued target means allocate/reuse a slot. The
        // saved request key proves its selected legacy generation on retry.
        if (fields.startRequestId && !fields.recordId && !fields.connectionId && fields.intent === "connect" && fields.expectedConnectionVersion === 0
          && record.registryLocator === "legacy" && !record.active && record.attempt?.expectedConnectionVersion === record.version) expectedVersion = record.version;
        return view(saved, record);
      };
      if (fields.recordId || fields.connectionId) {
        slot = recordOf(document, { recordId: fields.recordId, connectionId: fields.connectionId });
      } else if (fields.intent === "reconnect") fail("NATIVE_GMAIL_INPUT", 400);
      else {
        const retries = retriesFor(document);
        if (retries.length > 1) fail("NATIVE_GMAIL_PENDING");
        if (retries.length === 1) slot = selectRetry(document, retries[0]);
        else {
          // v1 clients can still address their one exact legacy slot. New records
          // always receive a server-random identity independent of the grant ID.
          const legacy = document.records.find(record => record.registryLocator === "legacy" && !record.active && !record.job
            && (!record.attempt || terminal(record.attempt) && !record.attempt.candidate));
          if (legacy && (fields.expectedConnectionVersion === 0 || fields.expectedConnectionVersion === legacy.version)) { slot = view(document, legacy); expectedVersion = legacy.version; }
          else {
            if (fields.expectedConnectionVersion !== 0) fail("NATIVE_GMAIL_CONFLICT");
            for (let count = 0; ; count++) {
              // A concurrent retry may have reserved this request while our tenant
              // CAS waited. Reuse that exact reservation, never allocate a sibling.
              const retries = retriesFor(document);
              if (retries.length > 1) fail("NATIVE_GMAIL_PENDING");
              if (retries.length === 1) { slot = selectRetry(document, retries[0]); break; }
              // Completed/cancelled empty journals are reclaimable; an interrupted
              // accepted candidate stays reserved until exact recovery/cleanup.
              const reclaimable = (record: NativeGmailRecord) => record.registryLocator === "record" && !record.active && !record.job && (!record.attempt || terminal(record.attempt) && !record.attempt.candidate);
              if (document.records.filter(record => !reclaimable(record)).length >= NATIVE_GMAIL_RECORD_CAPACITY) fail("NATIVE_GMAIL_CAPACITY", 409);
              const reservation: NativeGmailAttempt = { ...(fields.startRequestId ? { startRequestId: fields.startRequestId } : {}), id: newId(), version: 1, phase: "preparing", intent: "connect", actorId: owner.ctx.userId, sessionHash: hash(owner.ctx.authSessionId),
                clientKey: client.key, projectId: client.projectId, clientConfigDigest: hash(client), createdAt: stamp(), expiresAt: new Date(now() + 600_000).toISOString(), expectedConnectionVersion: 0,
                expectedCredentialRevision: 0, expectedBindingRevision: 0, expectedPrincipal: null, authorizationId: randomBytes(32).toString("base64url"), authorizationFence: null,
                stateDigest: null, authorizationUrl: null, autoSync: fields.autoSync.enabled, errorCode: null, candidate: null };
              const record: NativeGmailRecord = { recordId: randomBytes(32).toString("base64url"), registryLocator: "record", version: 0, pendingVersion: 1, active: null, attempt: reservation, job: null };
              try {
                await human(owner.ctx, true);
                document = await slotStore().updateDocument(owner.ctx.tenantId, { expectedRevision: document.revision }, draft => {
                  draft.records = draft.records.filter(value => !reclaimable(value)); draft.records.push(record);
                });
                slot = recordOf(document, { recordId: record.recordId }); reservedAttemptId = reservation.id; break;
              } catch (error) { if ((error as { code?: string }).code !== "GMAIL_SLOT_CONFLICT" || count >= 7) throw error; document = await slotStore().readDocument(owner.ctx.tenantId); }
            }
          }
        }
      }
      if (slot.version !== expectedVersion) fail("NATIVE_GMAIL_CONFLICT");
      const coordinator = project(client.projectId); await coordinator.initialize();
      const registryReady = await runNativeGoogleRegistryMaintenance(coordinator, { root: roots.attempts, env, now,
        registryProjects: roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })), limit: 1, budgetMs: 5000, forceCoverage: true });
      if (!registryReady.coverageReady || registryReady.unavailable) fail("NATIVE_GMAIL_UNAVAILABLE", 503);
      slot = await readRecord(owner.ctx.tenantId, { recordId: slot.recordId });
      if (slot.version !== expectedVersion || reservedAttemptId && (slot.attempt?.id !== reservedAttemptId || slot.attempt.phase !== "preparing")) fail("NATIVE_GMAIL_CONFLICT");
      if (fields.startRequestId && slot.attempt?.startRequestId === fields.startRequestId && (terminal(slot.attempt) || slot.attempt.autoSync !== fields.autoSync.enabled)) fail("NATIVE_GMAIL_CONFLICT");
      // Older, uninstalled pre-authorization journals cannot establish a new
      // credential identity. Replace only unconsumed attempts, never an install.
      if (!slot.active && slot.attempt?.intent === "connect" && !slot.attempt.authorizationId && ["preparing", "pending"].includes(slot.attempt.phase)) {
        await human(owner.ctx, true);
        slot = await updateRecord(slot, draft => { draft.attempt!.phase = "failed"; draft.attempt!.authorizationUrl = null; draft.attempt!.errorCode = "FRESH_AUTHORIZATION_REQUIRED"; });
      }
      if (slot.attempt && slot.attempt.id !== reservedAttemptId && !terminal(slot.attempt) && (slot.attempt.phase === "installing" || slot.attempt.phase === "exchanging" || Date.parse(slot.attempt.expiresAt) > now())) {
        const pending = slot.attempt;
        if (pending.phase === "pending" && pending.actorId === owner.ctx.userId && pending.sessionHash === hash(owner.ctx.authSessionId) && pending.clientConfigDigest === hash(client) && pending.intent === fields.intent && pending.autoSync === fields.autoSync.enabled && pending.authorizationUrl) {
          return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: pending.id, attemptVersion: pending.version, authorizationUrl: pending.authorizationUrl, expiresAt: Date.parse(pending.expiresAt), connectionVersion: slot.version, callbackOrigin: new URL(client.redirectUri).origin, completionMode: "authenticated_opener" };
        }
        fail("NATIVE_GMAIL_PENDING");
      }
      if (fields.intent === "connect" ? Boolean(slot.active) : !slot.active || fields.connectionId !== slot.active.id || fields.clientKey !== slot.active.clientKey) fail("MAILBOX_DISCONNECT_REQUIRED");
      const snapshot = slot.active ? await coordinator.inspectBinding(owner.actor, slot.active.binding) : { credentialRevision: 0, bindingRevision: 0 };
      const authorizationFence = await coordinator.captureAuthorizationFence(owner.actor, { tenantId: owner.ctx.tenantId, clientId: client.clientId });
      const attempt: NativeGmailAttempt = { ...(fields.startRequestId ? { startRequestId: fields.startRequestId } : {}), id: newId(), version: slot.pendingVersion + 1, phase: "preparing", intent: fields.intent, actorId: owner.ctx.userId, sessionHash: hash(owner.ctx.authSessionId),
        clientKey: client.key, projectId: client.projectId, clientConfigDigest: hash(client), createdAt: stamp(), expiresAt: new Date(now() + 600_000).toISOString(), expectedConnectionVersion: slot.version,
        expectedCredentialRevision: snapshot.credentialRevision, expectedBindingRevision: snapshot.bindingRevision, expectedPrincipal: slot.active?.binding.identity.principal || null,
        ...(slot.active ? bindingAuthorizationId(slot.active.binding) ? { authorizationId: bindingAuthorizationId(slot.active.binding) } : {} : { authorizationId: randomBytes(32).toString("base64url") }),
        authorizationFence, stateDigest: null, authorizationUrl: null, autoSync: fields.autoSync.enabled, errorCode: null, candidate: null };
      slot = await registeredUpdate(owner, slot, draft => { draft.pendingVersion = attempt.version; draft.attempt = attempt; },
        slot.active ? [{ component: "attempt", binding: slot.active.binding, authorizationFence }] : []);
      const start = await createGoogleOAuthStart({ tenantId: owner.ctx.tenantId, actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId, client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri },
        feature: "gmail-inbox", ...(attempt.authorizationId ? { authorizationId: attempt.authorizationId } : {}), connectionRevision: attempt.version, authorizationFence }, stateOptions);
      const state = new URL(start.authorizationUrl).searchParams.get("state")!;
      await human(owner.ctx, true);
      await updateRecord(slot, draft => { draft.attempt!.phase = "pending"; draft.attempt!.stateDigest = hash(state); draft.attempt!.authorizationUrl = start.authorizationUrl; });
      await human(owner.ctx, true);
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, authorizationUrl: start.authorizationUrl, expiresAt: start.expiresAt, connectionVersion: slot.version, callbackOrigin: new URL(client.redirectUri).origin, completionMode: "authenticated_opener" };
    },
    async complete(ctxInput: NativeGmailRequestContext, raw: unknown) {
      const owner = await human(ctxInput, true); ready();
      const fields = checked(z.object({ recordId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), attemptId: opaque, attemptVersion: integer, expectedConnectionVersion: integer, code: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/u), state: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict(), raw);
      let slot = await readRecord(owner.ctx.tenantId, { recordId: fields.recordId, attemptId: fields.attemptId }), attempt = attemptFor(slot, owner.ctx, fields.attemptId, fields.attemptVersion);
      if (attempt.expectedConnectionVersion !== fields.expectedConnectionVersion || attempt.stateDigest !== hash(fields.state)) fail("NATIVE_GMAIL_ATTEMPT", 403);
      if (attempt.phase === "completed") return installedReceipt(owner.ctx, slot, attempt);
      if (["exchanging", "installing"].includes(attempt.phase) || activeExecutions.has(attempt.id)) return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, connectionVersion: slot.version, pending: true, phase: attempt.phase === "pending" ? "exchanging" : attempt.phase };
      if (attempt.phase !== "pending" || Date.parse(attempt.expiresAt) <= now() || slot.version !== attempt.expectedConnectionVersion || !attempt.authorizationFence) fail("NATIVE_GMAIL_ATTEMPT");
      if (attempt.intent === "connect" && !attempt.authorizationId) {
        await human(owner.ctx, true);
        await updateRecord(slot, draft => { draft.attempt!.phase = "failed"; draft.attempt!.authorizationUrl = null; draft.attempt!.errorCode = "FRESH_AUTHORIZATION_REQUIRED"; });
        fail("FRESH_AUTHORIZATION_REQUIRED");
      }
      const client = clientFor(attempt.clientKey); if (hash(client) !== attempt.clientConfigDigest) fail("NATIVE_GMAIL_CONFLICT");
      activeExecutions.add(attempt.id);
      let claimedExchange = false;
      try {
        slot = await updateRecord(slot, draft => { draft.attempt!.phase = "exchanging"; draft.attempt!.authorizationUrl = null; }); claimedExchange = true;
        const pending = await consumeGoogleOAuthState(fields.state, { tenantId: owner.ctx.tenantId, actorId: owner.ctx.userId, sessionId: owner.ctx.authSessionId,
          client: { projectId: client.projectId, clientId: client.clientId, redirectUri: client.redirectUri }, feature: "gmail-inbox", ...(attempt.authorizationId ? { authorizationId: attempt.authorizationId } : {}), connectionRevision: attempt.version, authorizationFence: attempt.authorizationFence }, stateOptions);
        const exchangeFetcher: typeof fetch = async (url, options) => { await human(owner.ctx, true); return (transport.fetcher || fetch)(url, { ...options, signal: AbortSignal.any([...(options?.signal ? [options.signal] : []), configurationAbort.signal]) }); };
        await human(owner.ctx, true);
        const exchanged = await exchangeGoogleOAuthCode(fields.code, pending, client, { ...transport, fetcher: exchangeFetcher, expectedSubject: attempt.expectedPrincipal?.subject });
        await human(owner.ctx, true);
        const verified = await verifyNativeGmailProfile({ accessToken: exchanged.tokens.accessToken, verifiedPrincipal: { issuer: exchanged.identity.issuer, subject: exchanged.identity.subject }, scopes: exchanged.tokens.scopes }, { fetcher: exchangeFetcher, now });
        const authorizationId = attempt.authorizationId;
        const binding: GoogleGrantBinding = { tenantId: owner.ctx.tenantId, identity: { projectId: client.projectId, clientId: client.clientId, principal: { issuer: exchanged.identity.issuer, subject: exchanged.identity.subject },
          ...(authorizationId ? { authorizationContext: { kind: "gmail_mailbox" as const, authorizationId } } : {}) }, resourceType: "gmail_mailbox", resourceId: exchanged.identity.subject };
        const coordinator = project(client.projectId), snapshot = await coordinator.inspectBinding(owner.actor, binding);
        if (snapshot.sharedElsewhere) fail("MAILBOX_SHARED_ROUTING_REQUIRED");
        slot = await readRecord(owner.ctx.tenantId, { recordId: fields.recordId, attemptId: fields.attemptId }); attempt = attemptFor(slot, owner.ctx, fields.attemptId, fields.attemptVersion); await human(owner.ctx, true);
        if (slot.version !== attempt.expectedConnectionVersion || attempt.phase !== "exchanging" || attempt.authorizationId !== authorizationId) fail("NATIVE_GMAIL_CONFLICT");
        if (attempt.intent === "reconnect" && (!slot.active || googleGrantBindingId(binding) !== slot.active.id || verified.mailboxEmail !== slot.active.mailbox.mailboxEmail || snapshot.credentialRevision !== attempt.expectedCredentialRevision || snapshot.bindingRevision !== attempt.expectedBindingRevision)) fail("NATIVE_GMAIL_ACCOUNT");
        const epoch = newId(), credentialRevision = attempt.intent === "reconnect" ? attempt.expectedCredentialRevision : snapshot.credentialRevision, bindingRevision = attempt.intent === "reconnect" ? attempt.expectedBindingRevision : snapshot.bindingRevision;
        const box = { tenantId: owner.ctx.tenantId, connectionId: googleGrantBindingId(binding), principalId: exchanged.identity.subject, mailboxEmail: verified.mailboxEmail, revision: String(bindingRevision + 1) };
        slot = await registeredUpdate(owner, slot, draft => { draft.attempt!.phase = "installing"; draft.attempt!.candidate = { binding, mailbox: box, expectedCredentialRevision: credentialRevision, expectedBindingRevision: bindingRevision, groupEpoch: snapshot.groupEpoch, epoch, phase: "vault", verifiedAt: verified.verifiedAt }; },
          [{ component: "attempt", binding, authorizationFence: exchanged.authorizationFence, authorizationReceipt: exchanged.authorizationReceipt, tokens: exchanged.tokens, authorizationAttemptVersion: attempt.version }]);
        const authorizationProof = authorizationId ? { authorizationReceipt: exchanged.authorizationReceipt, authorizationAttemptVersion: attempt.version } : {};
        if (attempt.intent === "reconnect") await coordinator.installReconnect(owner.actor, binding, exchanged.tokens, { credentialRevision, bindingRevision, authorizationFence: exchanged.authorizationFence, newEpoch: epoch, verifiedMailboxEmail: verified.mailboxEmail, ...authorizationProof });
        else {
          await coordinator.connect(owner.actor, { ...binding, capabilities: ["gmail.readonly"] }, exchanged.tokens, { credentialRevision, bindingRevision, authorizationFence: exchanged.authorizationFence, ...authorizationProof });
          const policy = createGmailMailboxAccessPolicy(owner.session, box, { epoch });
          await coordinator.completeNativeInstall(owner.actor, binding, box, { epoch, expectedCredentialRevision: credentialRevision, expectedBindingRevision: bindingRevision, policy });
        }
        return await finalizeInstalled(owner.ctx, fields.attemptId, fields.attemptVersion);
      } catch (error) {
        const current = await readRecord(owner.ctx.tenantId, { attemptId: attempt.id });
        if (claimedExchange && current.attempt?.id === attempt.id && current.attempt.phase === "exchanging") await updateRecord(current, draft => { draft.attempt!.phase = "failed"; draft.attempt!.errorCode = "NATIVE_GMAIL_UNAVAILABLE"; });
        if (error instanceof NativeGmailRuntimeError) throw error;
        if (["invalid_subject", "GOOGLE_CODE_INPUT"].includes(String((error as { code?: string }).code))) fail("NATIVE_GMAIL_ACCOUNT");
        throw error;
      } finally { activeExecutions.delete(attempt.id); }
    },
    async attemptStatus(ctxInput: NativeGmailRequestContext, attemptId: string, attemptVersion: number) {
      const owner = await human(ctxInput, true), slot = await readRecord(owner.ctx.tenantId, { attemptId: checked(opaque, attemptId) }), attempt = slot.attempt;
      if (!attempt || attempt.id !== checked(opaque, attemptId) || attempt.version !== checked(integer, attemptVersion)) fail("NATIVE_GMAIL_ATTEMPT");
      if (attempt.phase === "completed") return installedReceipt(owner.ctx, slot, attempt);
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, connectionVersion: slot.version, pending: !terminal(attempt), phase: attempt.phase, errorCode: attempt.errorCode, message: attempt.errorCode === "FRESH_AUTHORIZATION_REQUIRED" ? messages.FRESH_AUTHORIZATION_REQUIRED : attempt.errorCode ? messages.NATIVE_GMAIL_UNAVAILABLE : null, needsRecovery: ["installing", "exchanging"].includes(attempt.phase) && !activeExecutions.has(attempt.id) };
    },
    async cancelAttempt(ctxInput: NativeGmailRequestContext, attemptId: string, attemptVersion: number) {
      const owner = await human(ctxInput, true), slot = await readRecord(owner.ctx.tenantId, { attemptId: checked(opaque, attemptId) }), attempt = slot.attempt;
      if (!attempt || attempt.id !== checked(opaque, attemptId) || attempt.version !== checked(integer, attemptVersion)) fail("NATIVE_GMAIL_ATTEMPT");
      if (["exchanging", "installing", "completed"].includes(attempt.phase)) fail("NATIVE_GMAIL_PENDING");
      await updateRecord(slot, draft => { draft.attempt!.phase = "cancelled"; draft.attempt!.authorizationUrl = null; });
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, connectionVersion: slot.version, pending: false, phase: "cancelled" };
    },
    async recoverAttempt(ctxInput: NativeGmailRequestContext, attemptId: string, attemptVersion: number) {
      const owner = await human(ctxInput, true), slot = await readRecord(owner.ctx.tenantId, { attemptId: checked(opaque, attemptId) }), attempt = slot.attempt;
      if (!attempt || attempt.id !== checked(opaque, attemptId) || attempt.version !== checked(integer, attemptVersion)) fail("NATIVE_GMAIL_ATTEMPT");
      if (attempt.phase === "completed") return installedReceipt(owner.ctx, slot, attempt);
      if (attempt.phase === "exchanging" && !activeExecutions.has(attempt.id)) {
        await updateRecord(slot, draft => { draft.attempt!.phase = "failed"; draft.attempt!.authorizationUrl = null; draft.attempt!.errorCode = "FRESH_AUTHORIZATION_REQUIRED"; });
        return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, connectionVersion: slot.version, pending: false, phase: "failed", errorCode: "FRESH_AUTHORIZATION_REQUIRED", message: "Start a fresh Google authorization. The previous mailbox was preserved." };
      }
      if (attempt.phase !== "installing" || !attempt.candidate || activeExecutions.has(attempt.id)) fail("NATIVE_GMAIL_PENDING");
      const candidate = attempt.candidate, coordinator = project(attempt.projectId); activeExecutions.add(attempt.id);
      try {
        if (attempt.intent === "reconnect") {
          const recovered = await coordinator.resumeReconnect(owner.actor, candidate.binding);
          if (!recovered.installed) { await failCurrentInstall(owner.ctx, attempt, false); fail("NATIVE_GMAIL_ATTEMPT"); }
        } else {
          const policy = createGmailMailboxAccessPolicy(owner.session, candidate.mailbox, { epoch: candidate.epoch });
          const recovered = await coordinator.completeNativeInstall(owner.actor, candidate.binding, candidate.mailbox, { epoch: candidate.epoch, expectedCredentialRevision: candidate.expectedCredentialRevision, expectedBindingRevision: candidate.expectedBindingRevision, policy });
          if (!recovered.installed) {
            await failCurrentInstall(owner.ctx, attempt, true);
            return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, attemptId: attempt.id, attemptVersion: attempt.version, connectionVersion: slot.version, pending: false, phase: "failed", errorCode: "FRESH_AUTHORIZATION_REQUIRED", message: "Start a fresh Google authorization. No mailbox grant was installed." };
          }
        }
        return await finalizeInstalled(owner.ctx, attempt.id, attempt.version, true);
      } finally { activeExecutions.delete(attempt.id); }
    },
    async messages(ctxInput: NativeGmailRequestContext, connectionId: string, raw: unknown = {}) {
      const owner = await human(ctxInput), fields = checked(z.object({ limit: z.coerce.number().int().min(1).max(50).default(50), cursor: z.string().max(4096).optional() }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) });
      if (!slot.active || slot.active.id !== checked(reference, connectionId)) fail("NATIVE_GMAIL_ACCESS", 403);
      const active = slot.active, coordinator = project(active.projectId);
      const canSync = await coordinator.canMailboxOperation(owner.actor, active.binding, family(active), "sync");
      const staged = canSync ? await coordinator.readMailboxStage(owner.actor, active.binding, family(active)) : null;
      const categories = await mailboxCategories(owner.ctx.tenantId); await assertConnection(owner.actor, active, slot.version);
      // Last asynchronous read proves current ACL/session immediately before
      // serializing private text. No await follows this secret-bearing result.
      const cache = await coordinator.readMailbox(owner.actor, active.binding, family(active));
      const scope = { tenantId: owner.ctx.tenantId, sessionHash: hash(owner.ctx.authSessionId), connectionId: active.id, connectionVersion: slot.version, cacheRevision: cache.revision }, offset = pageOffset(fields.cursor, scope);
      const sorted = [...cache.committed.items].sort((left, right) => right.message.occurredAt.localeCompare(left.message.occurredAt) || left.message.id.localeCompare(right.message.id)), items = sorted.slice(offset, offset + fields.limit).map(itemDto);
      const nextCursor = offset + items.length < sorted.length ? encodePage({ ...scope, offset: offset + items.length, expiresAt: now() + 300_000 }) : null;
      const sync = staged?.revision === cache.revision ? syncDto(active, staged, canSync) : { committedRevision: active.committedRevision, committedAt: cache.committed.cursor ? cache.committed.updatedAt : null, stage: { pending: Boolean(cache.stage), canContinue: false, paused: Boolean(cache.stage), reason: cache.stage ? canSync ? "REFRESH_SYNC_STATUS" : "SYNC_PERMISSION_REQUIRED" : null, processedItems: cache.stagedItems } };
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: slot.version, cacheRevision: cache.revision, items, categories, page: { nextCursor }, sync };
    },
    async jobDraftSource(ctxInput: NativeGmailRequestContext, connectionId: string, itemId: string, raw: unknown) {
      if (ctxInput.tenantId !== "client-chicagoshots") fail("NATIVE_GMAIL_ACCESS", 403);
      const owner = await human(ctxInput, true);
      const fields = checked(jobDraftQuery, raw);
      const connection = checked(reference, connectionId), itemKey = checked(reference, itemId);
      const slot = await readRecord(owner.ctx.tenantId, { connectionId: connection });
      const active = activeSlot(slot, connection, fields.expectedConnectionVersion);
      await assertConnection(owner.actor, active, slot.version);
      const cache = await project(active.projectId).readMailbox(owner.actor, active.binding, family(active));
      if (cache.revision !== fields.expectedCacheRevision) fail("NATIVE_GMAIL_CONFLICT");
      const item = cache.committed.items.find(row => row.message.id === itemKey);
      if (!item || item.version !== fields.expectedItemVersion) fail("NATIVE_GMAIL_CONFLICT");
      return {
        ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id,
        connectionVersion: slot.version, cacheRevision: cache.revision, itemId: itemKey,
        itemVersion: item.version, subject: item.message.subject, occurredAt: item.message.occurredAt,
      };
    },
    async sentMessageEvidence(ctxInput: NativeGmailRequestContext, connectionId: string, itemId: string, raw: unknown) {
      if (ctxInput.tenantId !== "client-chicagoshots") fail("NATIVE_GMAIL_ACCESS", 403);
      const owner = await human(ctxInput, true);
      const fields = checked(jobDraftQuery, raw);
      const connection = checked(reference, connectionId), itemKey = checked(reference, itemId);
      const slot = await readRecord(owner.ctx.tenantId, { connectionId: connection });
      const active = activeSlot(slot, connection, fields.expectedConnectionVersion);
      await assertConnection(owner.actor, active, slot.version);
      const cache = await project(active.projectId).readMailbox(owner.actor, active.binding, family(active));
      if (cache.revision !== fields.expectedCacheRevision) fail("NATIVE_GMAIL_CONFLICT");
      const item = cache.committed.items.find(row => row.message.id === itemKey);
      if (!item || item.version !== fields.expectedItemVersion) fail("NATIVE_GMAIL_CONFLICT");
      if (!item.message.labels.includes("SENT")) fail("NATIVE_GMAIL_INPUT", 400);
      return {
        ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id,
        connectionVersion: slot.version, cacheRevision: cache.revision, itemId: itemKey,
        itemVersion: item.version, subject: item.message.subject, occurredAt: item.message.occurredAt,
        to: item.message.headers.to, cc: item.message.headers.cc, bcc: item.message.headers.bcc || "",
      };
    },
    async sync(ctxInput: NativeGmailRequestContext, connectionId: string, raw: unknown) {
      const owner = await human(ctxInput), fields = checked(z.object({ expectedConnectionVersion: integer }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) }), active = activeSlot(slot, checked(reference, connectionId), fields.expectedConnectionVersion);
      const result = await syncActive(owner.actor, slot); await assertConnection(owner.actor, active, slot.version);
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: slot.version, ...result };
    },
    async triage(ctxInput: NativeGmailRequestContext, connectionId: string, itemId: string, raw: unknown) {
      const owner = await human(ctxInput), fields = checked(z.object({ expectedConnectionVersion: integer, expectedCacheRevision: integer, expectedItemVersion: integer.refine(value => value > 0),
        patch: z.object({ status: z.enum(["new", "open", "waiting", "resolved"]).optional(), priority: z.enum(["normal", "high"]).optional(), categoryId: reference.optional(), assignee: z.string().max(180).optional(), notes: z.string().max(6000).optional() }).strict().refine(value => Object.keys(value).length > 0) }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) }), active = activeSlot(slot, checked(reference, connectionId), fields.expectedConnectionVersion);
      if (fields.patch.categoryId && !(await mailboxCategories(owner.ctx.tenantId)).some(category => category.id === fields.patch.categoryId)) fail("NATIVE_GMAIL_INPUT", 400);
      const result = await project(active.projectId).patchMailboxTriage(owner.actor, active.binding, family(active), { expectedRevision: fields.expectedCacheRevision, expectedItemVersion: fields.expectedItemVersion, itemId: checked(reference, itemId), patch: fields.patch });
      await assertConnection(owner.actor, active, slot.version);
      const current = await project(active.projectId).readMailbox(owner.actor, active.binding, family(active)), item = current.committed.items.find(row => row.message.id === itemId);
      if (!item || item.version !== result.item.version) fail("NATIVE_GMAIL_CONFLICT");
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: slot.version, cacheRevision: current.revision, item: itemDto(item) };
    },
    async settings(ctxInput: NativeGmailRequestContext, connectionId: string, raw: unknown) {
      const owner = await human(ctxInput, true), fields = checked(z.object({ expectedConnectionVersion: integer, autoSync: z.object({ enabled: z.boolean() }).strict() }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) }), active = activeSlot(slot, checked(reference, connectionId), fields.expectedConnectionVersion);
      if (fields.autoSync.enabled) ready();
      const metadata = await project(active.projectId).mailboxMetadata(owner.actor, active.binding), at = stamp(), nextVersion = slot.version + 1;
      const changed = await updateRecord(slot, draft => {
        draft.version = nextVersion; draft.job = null;
        draft.active!.autoSync = { enabled: fields.autoSync.enabled, approval: fields.autoSync.enabled ? { id: newId(), approverUserId: owner.ctx.userId, approvedAt: at, connectionVersion: nextVersion,
          bindingRevision: metadata.mailbox.revision, groupEpoch: metadata.groupEpoch, epoch: metadata.epoch, policyRevision: metadata.policyRevision, nextRunAt: at, pausedReason: null } : null };
      });
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: changed.version, mailbox: await descriptor(owner.ctx, changed) };
    },
    async disconnect(ctxInput: NativeGmailRequestContext, connectionId: string, raw: unknown) {
      const owner = await human(ctxInput, true), fields = checked(z.object({ expectedConnectionVersion: integer }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) }), active = activeSlot(slot, checked(reference, connectionId), fields.expectedConnectionVersion);
      // Advance only this record before awaiting any purge. Both human reads and
      // workers holding the old incarnation are fenced immediately.
      const fenced = await updateRecord(slot, draft => { draft.version++; draft.active!.autoSync = { enabled: false, approval: null }; draft.job = null; });
      await project(active.projectId).disconnectMailbox(owner.actor, active.binding, Number(active.mailbox.revision)); await human(owner.ctx, true);
      const current = await readRecord(owner.ctx.tenantId, { recordId: slot.recordId });
      if (current.version !== fenced.version || current.active?.id !== active.id || current.active.epoch !== active.epoch) fail("NATIVE_GMAIL_CONFLICT");
      const changed = await updateRecord(current, draft => {
        const attempt = draft.attempt;
        const sameCandidate = attempt?.candidate && googleGrantBindingId(attempt.candidate.binding) === active.id;
        const sameReconnect = attempt?.intent === "reconnect" && attempt.projectId === active.projectId && attempt.clientKey === active.clientKey
          && attempt.expectedConnectionVersion === slot.version && attempt.expectedPrincipal?.issuer === active.binding.identity.principal.issuer
          && attempt.expectedPrincipal?.subject === active.binding.identity.principal.subject && attempt.authorizationId === bindingAuthorizationId(active.binding);
        // Explicit unlink finishes only this connection's authorization journal.
        // Keep unrelated/newer attempts; never retain its terminal raw locator.
        if (sameCandidate || sameReconnect) draft.attempt = null;
        draft.active = null; draft.job = null;
      });
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: changed.version, disconnected: true, providerRevoked: false, mailbox: null };
    },
    async previewRevocation(ctxInput: NativeGmailRequestContext, connectionId: string, raw: unknown) {
      const owner = await human(ctxInput, true), fields = checked(z.object({ expectedConnectionVersion: integer }).strict(), raw), slot = await readRecord(owner.ctx.tenantId, { connectionId: checked(reference, connectionId) }), active = activeSlot(slot, checked(reference, connectionId), fields.expectedConnectionVersion);
      const preview = await project(active.projectId).previewRevocation(owner.actor, active.binding.identity);
      return { ok: true, tenant_id: owner.ctx.tenantId, recordId: slot.recordId, connectionId: active.id, connectionVersion: slot.version, preview, providerRevoked: false };
    },
    async runMaintenanceBatch(raw: { limit?: number; budgetMs?: number } = {}) {
      const fields = checked(z.object({ limit: z.number().int().min(1).max(5).default(1), budgetMs: z.number().int().min(1).max(10_000).default(5000) }).strict(), raw);
      const report = { ready: readiness().canConnect, visited: 0, synced: 0, staged: 0, paused: 0, unavailable: 0, nextCursor: null as string | null };
      if (closed || !env.PHANTOMFORCE_OAUTH_VAULT_SECRET || !env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID) return report;
      const deadline = performance.now() + fields.budgetMs;
      // One project per invocation: a busy 5s gate cannot multiply across projects.
      if (roots.projects.length && performance.now() < deadline) {
        const paths = roots.projects[projectMaintenanceIndex++ % roots.projects.length];
        try {
          const coordinator = project(paths.projectId); let exists = true;
          try { await stat(coordinator.journalPath); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false; else throw error; }
          if (exists) {
            await coordinator.expireRevocationEscrows();
            // Retention follows durable indexed intents, independently of an
            // open human login or mailbox auto-sync approval. No provider reads.
            const remainingBudget = () => Math.min(5000, Math.floor(deadline - performance.now()));
            let remaining = remainingBudget();
            if (remaining > 0) report.unavailable += (await runNativeGoogleRegistryMaintenance(coordinator, { root: roots.attempts, env, now,
              registryProjects: roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })), limit: 1, budgetMs: remaining })).unavailable;
            remaining = remainingBudget();
            if (remaining > 0) report.unavailable += (await coordinator.runGoogleRetirementBatch({ limit: 1, budgetMs: remaining })).unavailable;
            remaining = remainingBudget();
            if (remaining > 0) report.unavailable += (await coordinator.expireYouTubeDataBatch({ limit: 1, budgetMs: remaining })).unavailable;
          }
        } catch { report.unavailable++; }
      }
      for (let count = 0; count < fields.limit && performance.now() < deadline; count++) {
        let batch: Awaited<ReturnType<ReturnType<typeof createNativeGmailSlotStore>["scanDocuments"]>>;
        try { batch = await slotStore().scanDocuments({ limit: 1, cursor: maintenanceCursor }); }
        catch (error) {
          if ((error as { code?: string }).code !== "GMAIL_SLOT_CURSOR") throw error;
          if (maintenanceCursor) await slotStore().close(maintenanceCursor); maintenanceCursor = undefined;
          if (performance.now() >= deadline) break;
          batch = await slotStore().scanDocuments({ limit: 1 });
        }
        maintenanceCursor = batch.nextCursor || undefined; report.visited += batch.visited; report.unavailable += batch.unavailable;
        for (const document of batch.items) {
          const offset = maintenanceRecordCursors.get(document.tenantId) || 0;
          const ordered = [...document.records.slice(offset), ...document.records.slice(0, offset)];
          const selected = ordered.find(record => record.active?.autoSync.enabled && record.active.autoSync.approval && !record.active.autoSync.approval.pausedReason
            && Date.parse(record.active.autoSync.approval.nextRunAt) <= now() && (!record.job || Date.parse(record.job.expiresAt) <= now()));
          if (!selected) continue;
          if (maintenanceRecordCursors.size >= 2048 && !maintenanceRecordCursors.has(document.tenantId)) maintenanceRecordCursors.delete(maintenanceRecordCursors.keys().next().value!);
          maintenanceRecordCursors.set(document.tenantId, (document.records.indexOf(selected) + 1) % document.records.length);
          const slot = view(document, selected), active = slot.active, approval = active?.autoSync.approval;
          if (!report.ready || !active?.autoSync.enabled || !approval || approval.pausedReason || Date.parse(approval.nextRunAt) > now() || slot.job && Date.parse(slot.job.expiresAt) > now()) continue;
          let jobId: string | null = null;
          try {
            const role = await loadRole(slot.tenantId, approval.approverUserId); if (role !== "owner" && role !== "admin") fail("NATIVE_GMAIL_MANAGER", 403);
            jobId = newId(); const claimed = await updateRecord(slot, draft => { draft.job = { id: jobId!, connectionVersion: slot.version, approvalId: approval.id, startedAt: stamp(), expiresAt: new Date(now() + 30_000).toISOString(), phase: "claimed" }; });
            const outcome = await withGmailSyncWorkerAuthority({ approvalId: approval.id, jobId, approverUserId: approval.approverUserId, tenantId: slot.tenantId, connectionId: active.id,
              connectionVersion: slot.version, groupId: googleGrantRevokeGroupId(active.binding.identity), groupEpoch: active.groupEpoch, bindingRevision: active.mailbox.revision, resourceEpoch: active.epoch, policyRevision: approval.policyRevision }, async workerCapability => {
              await workerCurrent(workerCapability); return syncActive({ kind: "sync_worker", actorId: approval.approverUserId, workerCapability }, claimed);
            });
            if (outcome.sync.committedRevision > active.committedRevision) report.synced++;
            else if (outcome.sync.stage.pending && !outcome.sync.stage.reason) report.staged++;
            else report.unavailable++;
            const current = await readRecord(slot.tenantId, { recordId: slot.recordId });
            if (current.job?.id === jobId && current.active?.autoSync.approval?.id === approval.id) await updateRecord(current, draft => { draft.job = null; draft.active!.autoSync.approval!.nextRunAt = new Date(now() + 60_000).toISOString(); });
          } catch (error) {
            report.paused++;
            const current = await readRecord(slot.tenantId, { recordId: slot.recordId });
            if (current.active?.autoSync.approval?.id === approval.id && (!jobId || current.job?.id === jobId)) await updateRecord(current, draft => {
              draft.job = null; draft.active!.autoSync.approval!.pausedReason = (error as { statusCode?: number }).statusCode === 403 ? "APPROVER_OR_POLICY_CHANGED" : "SYNC_ATTENTION"; draft.active!.lastErrorCode = "GMAIL_AUTO_SYNC_PAUSED";
            });
          }
        }
        if (!maintenanceCursor) break;
      }
      report.nextCursor = maintenanceCursor || null; return report;
    },
    maintenanceStatus() { return { ready: readiness().canConnect, closed, activeAuthorizations: activeExecutions.size, cursorPending: Boolean(maintenanceCursor), sendsEmail: false }; },
  };
  const tracked = api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const method of ["start", "complete", "cancelAttempt", "recoverAttempt", "sync", "triage", "settings", "disconnect", "runMaintenanceBatch"]) {
    const original = tracked[method]; tracked[method] = async (...args) => {
      if (closed || configurationChanging) fail("NATIVE_GMAIL_SETUP", 503); const token = Symbol(); activeMutations.add(token);
      try { return await original(...args); } finally { activeMutations.delete(token); }
    };
  }
  for (const method of ["list", "start", "complete", "attemptStatus", "cancelAttempt", "recoverAttempt", "messages", "jobDraftSource", "sentMessageEvidence", "sync", "triage", "settings", "disconnect", "previewRevocation"]) {
    const original = tracked[method]; tracked[method] = async (...args) => {
      const value = await original(...args);
      if (!value || typeof value !== "object") fail("NATIVE_GMAIL_UNAVAILABLE", 503);
      return finishResponse(method, checked(contextSchema, args[0]), value);
    };
  }
  return api;
}
export type NativeGmailRuntime = ReturnType<typeof createNativeGmailRuntime>;
