/** Trusted Google lifecycle coordinator. No HTTP routes or provider requests.
 * Every leaf access holds project -> resource -> leaf gates. Provider adapters run outside gates.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { open, opendir, rename, unlink, lstat, realpath } from "node:fs/promises";
import { join, resolve, dirname, basename } from "node:path";
import { z } from "zod";
import { GoogleGrantBindingSchema, GoogleGrantIdentitySchema, GoogleGrantConnectionTokensSchema, GoogleGrantRefreshTokensSchema, connectGoogleGrant, disconnectGoogleGrantBinding, getGoogleGrantStatus,
  googleGrantBindingId, googleGrantCredentialId, googleGrantDocumentPath, googleGrantRevokeGroupId, listGoogleGrantInventory,
  googleGrantCredentialDocumentPath, inspectGoogleGrantRetirement, retireGoogleGrantBinding, inspectGoogleGrantPending,
  closeGoogleGrantInventory, loadGoogleGrantRevocationToken, loadGoogleGrantTokens, refreshGoogleGrantTokens, type GoogleGrantBinding, type GoogleGrantCapability, type GoogleGrantIdentity,
  type GoogleGrantVaultOptions } from "./google-grant-vault.js";
import { withGoogleProjectGate, googleProjectGatePath, issueGoogleGrantCapability, assertGoogleGrantCapability, type GoogleProjectGate, type GoogleGrantGateOperation } from "./google-grant-lifecycle-gate.js";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";
import { activateGmailMailboxEpoch, rebindGmailMailboxEpoch, gmailMailboxFamilyId, purgeGmailMailboxCache, readGmailMailboxCache, readGmailMailboxSyncStage, stageGmailMailboxBatch,
  commitGmailMailboxStage, patchGmailMailboxTriage, abandonGmailMailboxStage, type GmailMailboxOperation, type GmailMailboxAuthorizationRequest,
  makeRetiredGmailMailboxRef, retiredGmailMailboxPath, inspectRetiredGmailMailbox, deleteRetiredGmailMailbox,
  inspectGmailMailboxRegistryBinding,
  type GmailMailboxPermit, type GmailMailboxCacheOptions } from "./gmail-mailbox-cache.js";
import type { GmailInboxBinding } from "./gmail-inbox-reader.js";
import { readGmailMailboxPolicy, writeGmailMailboxPolicy, rebindGmailMailboxPolicy, purgeGmailMailboxPolicy, gmailMailboxPolicyDocumentPath,
  makeRetiredGmailPolicyRef, retiredGmailPolicyPath, inspectRetiredGmailPolicy, deleteRetiredGmailPolicy,
  type GmailMailboxPolicyScope, type GmailMailboxPolicyStoreOptions } from "./gmail-mailbox-policy-store.js";
import { validateGmailMailboxAccessPolicy, type GmailMailboxAccessPolicy } from "./gmail-mailbox-access.js";
import { assertGmailSyncWorkerCapability, isLiveGmailSyncWorkerCapability, type GmailSyncWorkerCapability } from "./gmail-runtime-authority.js";
import { YouTubeWorkspaceBindingSchema, youtubeWorkspaceFamilyId, youtubeWorkspaceCachePath, activateYouTubeWorkspaceCache, readYouTubeWorkspaceCache,
  readYouTubeWorkspaceStage, readYouTubeWorkspaceMetadata, stageYouTubeWorkspaceComments, commitYouTubeWorkspaceComments, writeYouTubeWorkspaceAnalytics, updateYouTubeWorkspaceProfile,
  patchYouTubeWorkspaceTriage, abandonYouTubeWorkspaceStage, expireYouTubeWorkspaceData, purgeYouTubeWorkspaceCache, inspectYouTubeWorkspaceCache, inspectYouTubeWorkspacePending,
  inspectRetiredYouTubeFamily, inspectRetiredYouTubePending, deleteRetiredYouTubeFamily,
  type YouTubeWorkspaceBinding, type YouTubeWorkspaceCacheOptions, type YouTubeWorkspaceCacheRequest, type YouTubeWorkspaceCachePermit } from "./youtube-workspace-cache.js";
import { assertNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "./native-youtube-channel.js";
import { createYouTubeContext } from "./native-youtube-transport.js";
import { assertGoogleOAuthAuthorizationReceipt } from "./google-oauth-client.js";
import { NativeGoogleRegistryInstanceSchema, NativeGmailRegistryProviderFieldsSchema, nativeGoogleSlotDigest, nativeGoogleBindingFingerprint,
  nativeGoogleRegistryPayloadDigest, assertNativeGmailRegistryProviderBinding, issueNativeGoogleRegistryForwardPermit, inspectNativeGoogleRegistryWriteReceipt,
  issueNativeGoogleRegistryCleanupClaim, inspectNativeGoogleRegistryCleanupReceipt, NATIVE_REGISTRY_FORWARD_TTL_MS, NATIVE_REGISTRY_CLEANUP_TTL_MS, NATIVE_REGISTRY_RETENTION_MS,
  issueNativeGoogleRegistryCoverageClaim, inspectNativeGoogleRegistryCoverageReceipt, inspectNativeGoogleRegistryLegacyObservation, nativeGmailRegistryBindingFingerprint,
  inspectNativeGoogleRegistryCoverageFailureEvidence, consumeNativeGoogleRegistryCoverageFailureEvidence,
  type NativeGmailRegistryProviderFields, type NativeGoogleRegistryCleanupClaim, type NativeGoogleRegistryCoverageClaim } from "./native-google-registry.js";

const label = z.string().min(1).max(180).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u), integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const humanActorSchema = z.object({ kind: z.literal("human"), actorId: label, sessionId: z.string().min(16).max(1024).regex(/^[\x21-\x7e]+$/u) }).strict();
const actorSchema = z.discriminatedUnion("kind", [humanActorSchema,
  z.object({ kind: z.literal("sync_worker"), actorId: label, workerCapability: z.custom<GmailSyncWorkerCapability>(isLiveGmailSyncWorkerCapability) }).strict()]);
export type GoogleLifecycleActor = z.infer<typeof actorSchema>;
export type GoogleLifecycleHumanActor = z.infer<typeof humanActorSchema>;
const registrySchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, revision: integer,
  clientIds: z.array(GoogleGrantIdentitySchema.shape.clientId).min(1).max(20).refine(values => new Set(values).size === values.length),
  legacyCoverage: z.enum(["complete-managed", "unknown"]) }).strict();
export type GoogleLifecycleRegistry = z.infer<typeof registrySchema>;
const capabilitySchema = z.enum(["gmail.readonly", "youtube.readonly", "youtube.analytics.readonly"]);
const managedBindingSchema = z.object({ binding: GoogleGrantBindingSchema, capabilities: z.array(capabilitySchema).min(1).max(3), state: z.enum(["active", "detached"]), detachedAt: integer.nullable().default(null) }).strict();
const mailboxSchema = z.object({ tenantId: tenant, connectionId: z.string().min(1).max(180).regex(/^[^\s\u0000-\u001f\u007f]+$/u),
  principalId: z.string().min(1).max(256).regex(/^[^\s\u0000-\u001f\u007f]+$/u), mailboxEmail: z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u), revision: label }).strict();
const resourceSchema = z.object({ familyId: z.string().regex(/^[a-f0-9]{64}$/u), bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u),
  kind: z.literal("gmail-cache"), binding: mailboxSchema, epoch: opaque, revision: integer, purged: z.boolean(), cacheActivated: z.boolean(), policyRevision: integer, policyPurged: z.boolean() }).strict();
type Resource = z.infer<typeof resourceSchema>;
const youtubeResourceSchema = z.object({ familyId: z.string().regex(/^[a-f0-9]{64}$/u), bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u),
  binding: YouTubeWorkspaceBindingSchema, epoch: opaque, revision: integer, activated: z.boolean(), purged: z.boolean(), nextExpiryAt: integer.default(0) }).strict();
type YouTubeResource = z.infer<typeof youtubeResourceSchema>;
const youtubeDisconnectSchema = z.object({ id: label, bindingId: label, expectedBindingRevision: integer, resources: z.array(youtubeResourceSchema.shape.familyId).max(128) }).strict();
const reconnectSchema = z.object({ id: label, phase: z.enum(["vault", "policy", "cache", "publish"]), expectedCredentialRevision: integer, expectedBindingRevision: integer,
  previous: resourceSchema, target: resourceSchema, policy: z.unknown() }).strict();
const localDisconnectSchema = z.object({ id: label, bindingId: label, expectedBindingRevision: integer, resources: z.array(resourceSchema.shape.familyId).max(128) }).strict();
const groupSchema = z.object({ id: z.string().regex(/^ggr_[a-f0-9]{64}$/u), principal: GoogleGrantIdentitySchema.shape.principal.nullable(),
  epoch: integer, inventoryRevision: integer, state: z.enum(["active", "blocked", "revoked"]),
  pendingMutation: z.object({ id: label, kind: z.enum(["connect", "refresh", "detach", "cache", "policy", "reconnect", "local_disconnect", "native_install", "youtube_cache", "youtube_install", "youtube_disconnect"]), familyId: z.string().optional(),
    bindingId: label.optional(), beforeRevision: integer.optional(), beforeFingerprint: z.string().nullable().optional(), previousResource: resourceSchema.nullable().optional(),
    youtubeOperation: z.enum(["activate", "sync", "triage", "expire"]).optional(), previousYouTubeResource: youtubeResourceSchema.nullable().optional() }).strict().nullable(),
  reconnect: reconnectSchema.nullable().default(null), localDisconnect: localDisconnectSchema.nullable().default(null), youtubeDisconnect: youtubeDisconnectSchema.nullable().default(null),
  bindings: z.array(managedBindingSchema).max(128), resources: z.array(resourceSchema).max(128), youtubeResources: z.array(youtubeResourceSchema).max(128).default([]) }).strict();
type Group = z.infer<typeof groupSchema>;
const fenceSchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, projectAuthEpoch: integer, registryRevision: integer }).strict();
export type GoogleProjectAuthorizationFence = z.infer<typeof fenceSchema>;
const previewSchema = z.object({ id: label, groupId: label, groupEpoch: integer, inventoryRevision: integer, projectAuthEpoch: integer,
  registryRevision: integer, impactDigest: z.string().regex(/^[a-f0-9]{64}$/u), actorId: label, sessionHash: z.string().regex(/^[a-f0-9]{64}$/u), expiresAt: integer }).strict();
const operationSchema = z.object({ id: label, groupId: label, groupEpoch: integer, actorId: label, idempotencyKey: label, impactDigest: z.string(),
  createdAt: integer, deadlineAt: integer, remote: z.enum(["pending", "attempting", "confirmed", "failed", "unknown"]),
  attemptId: label.nullable(), attemptDeadlineAt: integer, attempts: integer, escrowToken: z.string().min(1).max(32768).nullable(),
  bindings: z.array(z.object({ id: label, done: z.boolean() }).strict()).max(128), resources: z.array(z.object({ id: label, done: z.boolean() }).strict()).max(128),
  youtubeResources: z.array(z.object({ id: label, done: z.boolean() }).strict()).max(128).default([]),
  authorityTenantIds: z.array(tenant).max(128).default([]),
  localComplete: z.boolean(), complete: z.boolean() }).strict();
type Operation = z.infer<typeof operationSchema>;
const retiredCacheSchema = z.object({ kind: z.enum(["youtube", "gmail", "gmail-policy"]), familyId: z.string().regex(/^[a-f0-9]{64}$/u), epoch: opaque,
  revision: integer.refine(value => value > 0), retiredBindingDigest: z.string().regex(/^[a-f0-9]{64}$/u), documentId: z.string().regex(/^[a-f0-9]{64}$/u).optional(), deleted: z.boolean() }).strict();
const retirementSchema = z.object({ id: opaque, groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u), groupEpoch: integer, tenantId: tenant,
  credentialId: z.string().regex(/^ggc_[a-f0-9]{64}$/u), bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), bindingRevision: integer,
  expectedDocumentRevision: integer, credentialRevision: integer, vaultDone: z.boolean(), phase: z.enum(["planned", "deleting"]), createdAt: integer, expiresAt: integer,
  caches: z.array(retiredCacheSchema).max(256) }).strict();
type Retirement = z.infer<typeof retirementSchema>;
const retirementReceiptSchema = z.object({ id: opaque, bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), bindingRevision: integer,
  tenantId: tenant, completedAt: integer, expiresAt: integer }).strict();
const registryOpaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const nativeRegistryEntrySchema = z.object({ instance: NativeGoogleRegistryInstanceSchema, groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u), groupEpoch: integer,
  bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), leaseId: registryOpaque, writeLeaseExpiresAt: integer, expectedSlotRevision: integer,
  createdAt: integer, publishedAt: integer.nullable(), state: z.enum(["current", "retiring"]), retiredAt: integer.nullable(),
  claimId: registryOpaque.nullable(), claimExpiresAt: integer, cleanupOnly: z.boolean().default(false) }).strict();
type NativeRegistryEntry = z.infer<typeof nativeRegistryEntrySchema>;
const nativeRegistrySchema = z.object({ epoch: integer, coverageRevision: integer, coverage: z.enum(["unverified", "managed"]), repairRequired: z.boolean(),
  entries: z.array(nativeRegistryEntrySchema).max(1024), receipts: z.array(z.object({ instanceId: registryOpaque, claimId: registryOpaque, completedAt: integer, expiresAt: integer }).strict()).max(256),
  cursor: registryOpaque.nullable() }).strict();
const documentSchema = z.object({ version: z.literal(1), projectId: GoogleGrantIdentitySchema.shape.projectId, revision: integer,
  registry: registrySchema, projectAuthEpoch: integer, groups: z.array(groupSchema).max(64), previews: z.array(previewSchema).max(20), operations: z.array(operationSchema).max(64), youtubeMaintenanceCursor: integer.default(0),
  retirements: z.array(retirementSchema).max(256).default([]), retirementReceipts: z.array(retirementReceiptSchema).max(256).default([]), retirementCursor: integer.default(0),
  projectRepairRequired: z.object({ reason: z.enum(["unknown_google_revocation", "native_registry_cleanup"]), since: integer }).strict().nullable().default(null),
  nativeRegistry: nativeRegistrySchema.default(() => ({ epoch: 1, coverageRevision: 0, coverage: "unverified" as const, repairRequired: false, entries: [], receipts: [], cursor: null })) }).strict();
type Document = z.infer<typeof documentSchema>;
const envelopeSchema = z.object({ version: z.literal(1), projectDigest: z.string().regex(/^[a-f0-9]{64}$/u), revision: integer,
  keyId: label.max(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().max(8 * 1024 * 1024).regex(/^(?:[a-f0-9]{2})+$/u) }).strict();
export type GoogleLifecycleOptions = {
  root: string; vault: GoogleGrantVaultOptions; registry: GoogleLifecycleRegistry; env?: Record<string, string | undefined>; now?: () => number;
  authorize: (input: { actor: GoogleLifecycleActor; action: "read" | "manage"; bindings: GoogleGrantBinding[]; tenantIds: string[] }) => boolean | Promise<boolean>;
  mailbox?: { root: string; policyRoot?: string; authorize: (actor: GoogleLifecycleActor, request: GmailMailboxAuthorizationRequest, context: GoogleLifecycleMailboxPolicyContext) => GmailMailboxPermit | Promise<GmailMailboxPermit> };
  youtube?: { root: string; authorize?: (actor: GoogleLifecycleHumanActor, request: YouTubeWorkspaceCacheRequest) => YouTubeWorkspaceCachePermit | Promise<YouTubeWorkspaceCachePermit> };
  nativeRegistry?: { gmailRoot: string };
  remoteTimeoutMs?: number;
};
export type GoogleLifecycleMailboxPolicyContext = {
  loadPolicy: () => Promise<GmailMailboxAccessPolicy>;
  assertLifecycle: (request: GmailMailboxAuthorizationRequest) => void;
};
function fail(code: string, statusCode = 409): never { throw Object.assign(new Error({ GOOGLE_LIFECYCLE_INPUT: "Check the Google lifecycle fields.", GOOGLE_LIFECYCLE_BLOCKED: "This Google grant is blocked pending lifecycle recovery.",
  GOOGLE_LIFECYCLE_REPAIR_REQUIRED: "This Google project requires verified repair before starting a new authorization.",
  GOOGLE_LIFECYCLE_CONFLICT: "Google grant impact changed. Preview again.", GOOGLE_LIFECYCLE_AUTHORITY: "Current authority over every affected resource is required.",
  GOOGLE_LIFECYCLE_COVERAGE: "Google project coverage is incomplete. Reconcile legacy credentials first.", GOOGLE_LIFECYCLE_STORAGE: "Encrypted Google lifecycle storage needs administrator review.",
  GOOGLE_LIFECYCLE_CONFIG: "Google lifecycle encryption or configuration is unavailable.", GOOGLE_LIFECYCLE_CAPACITY: "Google lifecycle reached its explicit capacity.",
  GOOGLE_LIFECYCLE_ATTEMPT: "This Google revocation attempt is unavailable or already running." }[code] || "Google lifecycle operation is unavailable."), { code, statusCode }); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const result = schema.safeParse(value); if (!result.success) fail("GOOGLE_LIFECYCLE_INPUT", 400); return result.data; }
function humanActor(input: GoogleLifecycleActor): GoogleLifecycleHumanActor { const actor = checked(actorSchema, input); if (actor.kind !== "human") fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); return actor; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const mailboxResource = (binding: GmailInboxBinding) => ({ tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail });
const youtubeResource = (binding: YouTubeWorkspaceBinding) => ({ tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, channelId: binding.channelId });
const id = (prefix: string) => prefix + randomUUID().replaceAll("-", "");
const impact = (group: Group) => hash({ bindings: group.bindings.map(row => ({ id: googleGrantBindingId(row.binding), state: row.state })).sort((a, b) => a.id.localeCompare(b.id)),
  resources: group.resources.map(row => ({ id: row.familyId, bindingId: row.bindingId, epoch: row.epoch })).sort((a, b) => a.id.localeCompare(b.id)),
  youtubeResources: group.youtubeResources.map(row => ({ id: row.familyId, bindingId: row.bindingId, epoch: row.epoch })).sort((a, b) => a.id.localeCompare(b.id)) });

export function createGoogleGrantLifecycle(input: GoogleLifecycleOptions) {
  const registry = checked(registrySchema, input.registry), root = resolve(input.root), authorize = input.authorize, nowFn = input.now || Date.now;
  const envSource = input.env || process.env, secret = envSource.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = envSource.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1";
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret.trim() !== secret || /[\u0000-\u001f\u007f]/u.test(secret) || !label.max(64).safeParse(keyId).success || typeof authorize !== "function") fail("GOOGLE_LIFECYCLE_CONFIG", 503);
  const env = Object.freeze({ PHANTOMFORCE_OAUTH_VAULT_SECRET: secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: keyId });
  const key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(secret).digest(), projectDigest = hash(registry.projectId);
  const path = join(root, "gproject_" + projectDigest + ".json"), vaultRoot = dirname(googleGrantDocumentPath({ projectId: registry.projectId, clientId: registry.clientIds[0], principal: { issuer: "https://accounts.google.com", subject: "root-probe" } }, input.vault));
  const vault: GoogleGrantVaultOptions = Object.freeze({ root: vaultRoot, lifecycleRoot: root, env: Object.freeze({ ...(input.vault.env || env) }), now: input.vault.now || nowFn });
  const mailbox = input.mailbox ? { root: resolve(input.mailbox.root), policyRoot: input.mailbox.policyRoot ? resolve(input.mailbox.policyRoot) : null, authorize: input.mailbox.authorize } : null;
  const youtube = input.youtube ? { root: resolve(input.youtube.root), authorize: input.youtube.authorize } : null;
  const nativeRegistryRoot = input.nativeRegistry ? resolve(input.nativeRegistry.gmailRoot) : null;
  const remoteTimeoutMs = Math.max(1, Math.min(20_000, Math.floor(input.remoteTimeoutMs || 20_000)));
  const now = () => checked(integer, nowFn());
  const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, projectDigest, revision, keyId]));
  const journalMetadata = new WeakMap<Document, { sha256: string; byteLength: number }>();
  async function journalInventory() {
    await assertNativeGooglePrivateDirectory(root); const allowed = new Set([basename(path), basename(path + ".pending"), basename(googleProjectGatePath(registry.projectId, root))]);
    let directory; try { directory = await opendir(root, { bufferSize: 4 }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    try { let count = 0; for await (const entry of directory) if (++count > 3 || !entry.isFile() || !allowed.has(entry.name)) fail("GOOGLE_LIFECYCLE_COVERAGE"); }
    finally { await directory.close().catch(() => undefined); }
  }
  async function read(required = true, allowRegistryMismatch = false, pending = false): Promise<Document | null> {
    let handle;
    try {
      const selected = path + (pending ? ".pending" : ""); await assertNativeGooglePrivateDirectory(root);
      const before = await lstat(selected), actual = resolve(await realpath(selected)), expected = resolve(selected);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || (process.platform === "win32" ? actual.toLowerCase() !== expected.toLowerCase() : actual !== expected)) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      handle = await open(selected, "r"); const opened = await handle.stat(); if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev || opened.size > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const text = await handle.readFile("utf8"); if (Buffer.byteLength(text) > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const envelope = envelopeSchema.parse(JSON.parse(text)); if (envelope.projectDigest !== projectDigest || envelope.keyId !== keyId) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")); decipher.setAAD(aad(envelope.revision)); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
      const document = documentSchema.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8")));
      if (document.projectId !== registry.projectId || document.revision !== envelope.revision || (!allowRegistryMismatch &&
        (document.registry.revision < registry.revision || hash({ ...document.registry, revision: registry.revision }) !== hash(registry)))) fail("GOOGLE_LIFECYCLE_COVERAGE");
      const seen = new Set<string>();
      for (const group of document.groups) {
        if (seen.has(group.id) || (group.principal ? googleGrantRevokeGroupId({ projectId: registry.projectId, clientId: registry.clientIds[0], principal: group.principal }) !== group.id
          : group.bindings.length > 0 || group.resources.length > 0 || group.youtubeResources.length > 0 || group.pendingMutation !== null)) fail("GOOGLE_LIFECYCLE_STORAGE", 503); seen.add(group.id);
        for (const row of group.bindings) if (row.binding.identity.projectId !== registry.projectId || (row.state === "active" && !(allowRegistryMismatch ? document.registry.clientIds : registry.clientIds).includes(row.binding.identity.clientId)) || googleGrantRevokeGroupId(row.binding.identity) !== group.id) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
        for (const resource of group.resources) if (!group.bindings.some(row => googleGrantBindingId(row.binding) === resource.bindingId && row.binding.tenantId === resource.binding.tenantId && row.binding.identity.principal.subject === resource.binding.principalId) || gmailMailboxFamilyId(mailboxResource(resource.binding)) !== resource.familyId) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
        if (group.youtubeResources.length && !youtube) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const youtubeIds = new Set<string>();
        for (const resource of group.youtubeResources) {
          if (youtubeIds.has(resource.familyId) || youtubeWorkspaceFamilyId(youtubeResource(resource.binding)) !== resource.familyId
            || !group.bindings.some(row => row.binding.resourceType === "youtube_channel" && googleGrantBindingId(row.binding) === resource.bindingId
              && row.binding.tenantId === resource.binding.tenantId && row.binding.resourceId === resource.binding.channelId
              && row.binding.identity.principal.subject === resource.binding.principalId && resource.binding.connectionId === resource.bindingId)) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
          youtubeIds.add(resource.familyId);
        }
      }
      for (const row of document.retirements) {
        if (row.expiresAt !== row.createdAt + 86400_000 || (!row.vaultDone && (row.bindingRevision < 1 || row.expectedDocumentRevision < 1))
          || row.caches.some(cache => cache.kind === "youtube" ? !youtube : cache.kind === "gmail-policy" ? !mailbox?.policyRoot || !cache.documentId : !mailbox)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      }
      const nativeIds = new Set<string>();
      for (const row of document.nativeRegistry.entries) {
        if (!nativeRegistryRoot || row.instance.projectId !== registry.projectId || row.instance.slotDigest !== nativeGoogleSlotDigest(row.instance.tenantId)
          || nativeIds.has(row.instance.instanceId) || row.writeLeaseExpiresAt > row.createdAt + NATIVE_REGISTRY_FORWARD_TTL_MS
          || (row.state === "retiring") !== (row.retiredAt !== null)) fail("GOOGLE_LIFECYCLE_COVERAGE");
        nativeIds.add(row.instance.instanceId);
      }
      journalMetadata.set(document, { sha256: createHash("sha256").update(text).digest("hex"), byteLength: Buffer.byteLength(text) }); return document;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !required) return null;
      if (String((error as { code?: string }).code).startsWith("GOOGLE_LIFECYCLE_")) throw error;
      return fail("GOOGLE_LIFECYCLE_STORAGE", 503);
    } finally { await handle?.close(); }
  }
  async function journalPendingReceipt() {
    const current = await read(false, true), pending = await read(false, true, true); if (!pending) return null;
    const metadata = journalMetadata.get(pending)!;
    if (pending.revision !== (current?.revision || 0) + 1 && !(current && pending.revision === current.revision && metadata.sha256 === journalMetadata.get(current)?.sha256)) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
    return { path: path + ".pending", ...metadata };
  }
  async function clearJournalPending() {
    const receipt = await journalPendingReceipt(); if (!receipt) return;
    const repeated = await journalPendingReceipt(); if (!repeated || repeated.sha256 !== receipt.sha256 || repeated.byteLength !== receipt.byteLength) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
    await unlink(receipt.path);
  }
  async function save(document: Document) {
    document.revision++; documentSchema.parse(document);
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(document.revision));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]);
    const text = JSON.stringify({ version: 1, projectDigest, revision: document.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") });
    if (Buffer.byteLength(text) > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_CAPACITY");
    const temporary = path + ".pending"; let owned = false;
    try { const handle = await open(temporary, "wx", 0o600); owned = true; try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); } await rename(temporary, path); }
    finally { if (owned) await unlink(temporary).catch(() => undefined); }
  }
  const locked = <T>(work: (gate: GoogleProjectGate, document: Document) => Promise<T>) => withGoogleProjectGate({ root, projectId: registry.projectId }, async gate => { await journalInventory(); await clearJournalPending(); return work(gate, (await read())!); });
  const scope = (gate: GoogleProjectGate, group: Group, binding: GoogleGrantBinding, operation: GoogleGrantGateOperation) => ({ ...vault,
    capability: issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation, resourceId: googleGrantBindingId(binding), storageRoot: vaultRoot }) });
  const exactBinding = (value: GoogleGrantBinding) => { const binding = checked(GoogleGrantBindingSchema, value); if (binding.identity.projectId !== registry.projectId || !registry.clientIds.includes(binding.identity.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE"); return binding; };
  function nativeYouTubeBinding(binding: GoogleGrantBinding) {
    const context = z.object({ kind: z.literal("youtube_channel"), channelId: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), authorizationId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict()
      .safeParse((binding.identity as GoogleGrantIdentity & { authorizationContext?: unknown }).authorizationContext);
    if (binding.resourceType !== "youtube_channel" || !context.success || context.data.channelId !== binding.resourceId) fail("GOOGLE_LIFECYCLE_INPUT", 400);
  }
  function nativeGmailBinding(binding: GoogleGrantBinding) {
    if (binding.resourceType !== "gmail_mailbox" || !z.object({ kind: z.literal("gmail_mailbox"), authorizationId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict()
      .safeParse(binding.identity.authorizationContext).success) fail("GOOGLE_LIFECYCLE_INPUT", 400);
  }
  const findGroup = (document: Document, binding: GoogleGrantBinding) => document.groups.find(group => group.id === googleGrantRevokeGroupId(binding.identity));
  const newAuthorizationAllowed = (document: Document) => { if (document.projectRepairRequired) fail("GOOGLE_LIFECYCLE_REPAIR_REQUIRED", 503); };
  function credentialWritable(document: Document, binding: GoogleGrantBinding) {
    if (document.retirements.some(row => row.credentialId === googleGrantCredentialId(binding.identity) && !row.vaultDone)) fail("GOOGLE_LIFECYCLE_BLOCKED");
  }
  async function completedDetachReceipt(actor: GoogleLifecycleHumanActor, document: Document, binding: GoogleGrantBinding) {
    const receipt = document.retirementReceipts.find(row => row.bindingId === googleGrantBindingId(binding) && row.tenantId === binding.tenantId && row.expiresAt > now());
    if (!receipt) return null; await authority(actor, "manage", [], [receipt.tenantId]);
    return { disconnected: true as const, providerRevoked: false as const, state: "not_connected" as const, retirementId: receipt.id, bindingRevision: receipt.bindingRevision };
  }
  const active = (group: Group | undefined): Group => { if (!group || group.state !== "active" || group.pendingMutation) fail("GOOGLE_LIFECYCLE_BLOCKED"); return group; };
  const authority = async (actor: GoogleLifecycleActor, action: "read" | "manage", bindings: GoogleGrantBinding[], tenantIds = bindings.map(row => row.tenantId)) => {
    if (actor.kind === "sync_worker") {
      if (action !== "read" || bindings.length !== 1 || bindings[0].resourceType !== "gmail_mailbox") fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      assertGmailSyncWorkerCapability(actor.workerCapability, { approverUserId: actor.actorId, tenantId: bindings[0].tenantId, connectionId: googleGrantBindingId(bindings[0]), groupId: googleGrantRevokeGroupId(bindings[0].identity) });
    }
    const actorCopy: GoogleLifecycleActor = actor.kind === "human" ? structuredClone(actor) : { kind: "sync_worker", actorId: actor.actorId, workerCapability: actor.workerCapability };
    let permitted: unknown; try { permitted = await authorize({ actor: actorCopy, action, bindings: structuredClone(bindings), tenantIds: [...new Set(tenantIds)] }); } catch { fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); }
    if (permitted !== true) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
  };
  async function verifiedMailbox(gate: GoogleProjectGate, group: Group, binding: GoogleGrantBinding, mailboxBinding?: GmailInboxBinding) {
    if (!group.bindings.some(row => row.state === "active" && googleGrantBindingId(row.binding) === googleGrantBindingId(binding))) fail("GOOGLE_LIFECYCLE_BLOCKED");
    const grant = await loadGoogleGrantTokens(binding, "gmail.readonly", scope(gate, group, binding, "load"));
    if (mailboxBinding && (mailboxBinding.connectionId !== googleGrantBindingId(binding) || mailboxBinding.revision !== String(grant.bindingRevision))) fail("GOOGLE_LIFECYCLE_CONFLICT");
    return grant;
  }
  const coverage = () => { if (registry.legacyCoverage !== "complete-managed") fail("GOOGLE_LIFECYCLE_COVERAGE"); };
  const operationTenants = (operation: Operation, group: Group) => operation.authorityTenantIds.length ? operation.authorityTenantIds : [...new Set(group.bindings.map(row => row.binding.tenantId))];
  const nativeTenants = (document: Document, group: Group) => [...new Set([...group.bindings.map(row => row.binding.tenantId), ...document.nativeRegistry.entries.filter(row => row.groupId === group.id).map(row => row.instance.tenantId)])];
  const registryCleanupRequired = (document: Document) => document.nativeRegistry.coverage !== "managed" || document.nativeRegistry.repairRequired || document.nativeRegistry.entries.some(row => row.state === "retiring");
  const privacyComplete = (document: Document) => !registryCleanupRequired(document) && !document.projectRepairRequired && !document.retirements.length
    && !document.groups.some(group => group.bindings.some(row => row.state === "detached")) && !document.operations.some(row => !row.complete);
  function retireNativeRegistry(document: Document, groupId: string, bindingId?: string) {
    for (const row of document.nativeRegistry.entries) if (row.groupId === groupId && (!bindingId || row.bindingId === bindingId) && row.state === "current") {
      row.state = "retiring"; row.retiredAt = now(); row.claimId = null; row.claimExpiresAt = 0; document.nativeRegistry.coverageRevision++;
    }
  }
  function rollbackUnstoredConnection(document: Document, group: Group, binding: GoogleGrantBinding, bindingRevision: number) {
    const record = group.bindings.find(row => googleGrantBindingId(row.binding) === googleGrantBindingId(binding));
    if (record) { if (bindingRevision === 0) group.bindings.splice(group.bindings.indexOf(record), 1); else record.state = "detached"; }
    group.pendingMutation = null; group.state = "active";
    if (!group.bindings.length && !group.resources.length && !group.youtubeResources.length && !group.reconnect && !group.localDisconnect && !group.youtubeDisconnect
      && !document.operations.some(operation => operation.groupId === group.id)) {
      // No authorization/resource exists to retire. Keep only bounded opaque
      // cleanup ownership; an actual peer prevents removal of its principal.
      group.principal = null; document.previews = document.previews.filter(preview => preview.groupId !== group.id);
      if (!document.retirements.some(row => row.groupId === group.id) && !document.nativeRegistry.entries.some(row => row.groupId === group.id)) document.groups = document.groups.filter(row => row !== group);
    }
  }
  async function expireNativeRegistry(document: Document) {
    const expired = document.nativeRegistry.entries.filter(row => row.retiredAt !== null && row.retiredAt + NATIVE_REGISTRY_RETENTION_MS <= now());
    const receipts = document.nativeRegistry.receipts.filter(row => row.expiresAt > now());
    if (expired.length) {
      const ids = new Set(expired.map(row => row.instance.instanceId)); document.nativeRegistry.entries = document.nativeRegistry.entries.filter(row => !ids.has(row.instance.instanceId));
      document.nativeRegistry.repairRequired = true; document.nativeRegistry.coverage = "unverified"; document.nativeRegistry.epoch++; document.nativeRegistry.coverageRevision++; document.projectAuthEpoch++;
      if (!document.projectRepairRequired) document.projectRepairRequired = { reason: "native_registry_cleanup", since: now() };
    }
    if (expired.length || receipts.length !== document.nativeRegistry.receipts.length) { document.nativeRegistry.receipts = receipts; await save(document); }
  }
  function preserveCredentialScopes(group: Group, binding: GoogleGrantBinding, scopes: string[]) {
    const required: Record<GoogleGrantCapability, string> = { "gmail.readonly": "https://www.googleapis.com/auth/gmail.readonly", "youtube.readonly": "https://www.googleapis.com/auth/youtube.readonly", "youtube.analytics.readonly": "https://www.googleapis.com/auth/yt-analytics.readonly" };
    const sameCredential = googleGrantCredentialId(binding.identity);
    if (group.bindings.some(row => row.state === "active" && googleGrantCredentialId(row.binding.identity) === sameCredential
      && row.capabilities.some(cap => !scopes.includes(required[cap])))) fail("GOOGLE_LIFECYCLE_INPUT", 400);
  }
  const fence = (document: Document): GoogleProjectAuthorizationFence => ({ projectId: registry.projectId, projectAuthEpoch: document.projectAuthEpoch, registryRevision: document.registry.revision });
  function checkFence(document: Document, value: GoogleProjectAuthorizationFence) { if (JSON.stringify(checked(fenceSchema, value)) !== JSON.stringify(fence(document))) fail("GOOGLE_LIFECYCLE_CONFLICT"); }
  async function inventory(gate: GoogleProjectGate, document: Document) {
    coverage(); let cursor: string | undefined, visited = 0;
    try { do {
      const batch = await listGoogleGrantInventory({ ...vault, projectId: registry.projectId, internalMaintenance: true, limit: 100, cursor,
        capability: issueGoogleGrantCapability(gate, { groupId: "project", epoch: document.projectAuthEpoch, operation: "inventory", resourceId: "inventory", storageRoot: vaultRoot }) });
      cursor = batch.nextCursor || undefined; visited += batch.visited; if (visited > 512 || batch.unavailable) fail("GOOGLE_LIFECYCLE_COVERAGE");
      for (const credential of batch.items) for (const row of credential.bindings) {
        const group = document.groups.find(value => value.id === credential.revokeGroupId);
        if (!group?.bindings.some(value => googleGrantBindingId(value.binding) === row.bindingId)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      }
    } while (cursor); } finally { if (cursor) await closeGoogleGrantInventory(cursor); }
    // These configured managed roots are exclusive to this project. Never infer
    // ownership of unindexed files by email, filename or a legacy global grant.
    async function indexedLeaves(root: string, allowed: Set<string>) {
      let directory; try { directory = await opendir(root, { bufferSize: 16 }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      try { let visited = 0; while (true) {
        const entry = await directory.read(); if (!entry) break;
        if (++visited > 512 || !entry.isFile()) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const base = entry.name.replace(/\.(?:pending|lock)$/u, "");
        if (!allowed.has(base)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      } } finally { await directory.close(); }
    }
    if (mailbox) {
      const resources = document.groups.flatMap(group => group.resources.map(resource => ({ group, resource })));
      await indexedLeaves(mailbox.root, new Set([...resources.map(({ resource }) => resource.familyId + ".json"), ...document.retirements.flatMap(row => row.caches.filter(cache => cache.kind === "gmail").map(cache => cache.familyId + ".json"))]));
      if (mailbox.policyRoot) await indexedLeaves(mailbox.policyRoot, new Set([...resources.map(({ group, resource }) => gmailMailboxPolicyDocumentPath(policyScope(group, resource), { root: mailbox.policyRoot! }).split(/[\\/]/u).at(-1)!),
        ...document.retirements.flatMap(row => row.caches.filter(cache => cache.kind === "gmail-policy").map(cache => "gpolicy_" + cache.documentId + ".json"))]));
    }
    const youtubeResources = document.groups.flatMap(group => group.youtubeResources);
    if (youtubeResources.length && !youtube) fail("GOOGLE_LIFECYCLE_COVERAGE");
    if (youtube) await indexedLeaves(youtube.root, new Set([...youtubeResources.map(resource => "youtube_" + resource.familyId + ".json"),
      ...document.retirements.flatMap(row => row.caches.filter(cache => cache.kind === "youtube").map(cache => "youtube_" + cache.familyId + ".json"))]));
    await indexedLeaves(vaultRoot, new Set([...document.groups.flatMap(group => group.bindings.map(row => googleGrantCredentialId(row.binding.identity) + ".json")), ...document.retirements.map(row => row.credentialId + ".json")]));
  }
  function operationReceipt(operation: Operation) { return { operationId: operation.id, groupEpoch: operation.groupEpoch, remote: operation.remote, attempts: operation.attempts,
    localComplete: operation.localComplete, complete: operation.complete, blocked: !operation.complete, remainingBindings: operation.bindings.filter(row => !row.done).length,
    remainingResources: operation.resources.filter(row => !row.done).length + operation.youtubeResources.filter(row => !row.done).length, providerCalledByCoordinator: false }; }
  function finishIfComplete(document: Document, operation: Operation, group: Group) {
    operation.localComplete = operation.bindings.every(row => row.done) && operation.resources.every(row => row.done) && operation.youtubeResources.every(row => row.done);
    if (operation.remote === "confirmed" && operation.localComplete && group.epoch === operation.groupEpoch && !operation.complete) { operation.complete = true; group.state = "revoked"; group.pendingMutation = null; document.projectAuthEpoch++; }
  }
  const policyScope = (group: Group, resource: Resource): GmailMailboxPolicyScope => ({ projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, binding: resource.binding, epoch: resource.epoch });
  function policyOptions(gate: GoogleProjectGate, group: Group, resource: Resource, operation: "policy_read" | "policy_write" | "purge"): GmailMailboxPolicyStoreOptions {
    if (!mailbox?.policyRoot) fail("GOOGLE_LIFECYCLE_COVERAGE");
    return { root: mailbox.policyRoot, gateRoot: root, env, now: nowFn, capability: issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.policyRoot }) };
  }
  function cacheOptions(gate: GoogleProjectGate, group: Group, resource: Resource, actor: GoogleLifecycleActor, allowedOperation: GmailMailboxOperation, purgeOperation?: Operation): GmailMailboxCacheOptions {
    if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE");
    const operation = purgeOperation ? "purge" : "cache", capability = issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.root });
    return { root: mailbox.root, env, now: nowFn, actorId: actor.actorId, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, gateRoot: root, capability, authorize: async request => {
      if (actor.kind === "sync_worker") {
        if (!["read", "sync"].includes(allowedOperation)) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
        assertGmailSyncWorkerCapability(actor.workerCapability, { approverUserId: actor.actorId, tenantId: resource.binding.tenantId, connectionId: resource.binding.connectionId, groupId: group.id, groupEpoch: group.epoch, bindingRevision: resource.binding.revision, resourceEpoch: resource.epoch });
      }
      assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.root });
      if (request.operation !== allowedOperation || gmailMailboxFamilyId(request.resource) !== resource.familyId || request.bindingRevision !== resource.binding.revision || request.epoch !== resource.epoch) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      if (purgeOperation) { if (request.operation !== "purge" || group.state !== "blocked" || purgeOperation.groupEpoch !== group.epoch) fail("GOOGLE_LIFECYCLE_BLOCKED"); return { ...request, policyRevision: "lifecycle-purge-" + purgeOperation.id }; }
      const assertLifecycle = (value: GmailMailboxAuthorizationRequest) => {
        assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.root });
        if (value.actorId !== actor.actorId || value.operation !== allowedOperation || gmailMailboxFamilyId(value.resource) !== resource.familyId || value.bindingRevision !== resource.binding.revision || value.epoch !== resource.epoch) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      };
      const loadPolicy = async () => {
        assertLifecycle(request); const current = await readGmailMailboxPolicy(policyScope(group, resource), policyOptions(gate, group, resource, "policy_read"));
        if (current.state !== "active" || !current.policy || current.revision !== resource.policyRevision) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
        if (actor.kind === "sync_worker") assertGmailSyncWorkerCapability(actor.workerCapability, { policyRevision: String(current.policy.revision) });
        return current.policy;
      };
      await loadPolicy(); return mailbox.authorize(actor, request, { loadPolicy, assertLifecycle });
    } };
  }
  async function leafFingerprint(path: string, maximum = 12 * 1024 * 1024) {
    let handle;
    try {
      handle = await open(path, "r");
      const digest = createHash("sha256"), buffer = Buffer.alloc(65536); let total = 0;
      while (true) { const read = await handle.read(buffer, 0, buffer.length, null); if (!read.bytesRead) break; total += read.bytesRead; if (total > maximum) fail("GOOGLE_LIFECYCLE_STORAGE", 503); digest.update(buffer.subarray(0, read.bytesRead)); }
      return digest.digest("hex");
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    finally { await handle?.close(); }
  }
  const cacheFingerprint = (familyId: string) => { if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE"); return leafFingerprint(join(mailbox.root, checked(resourceSchema.shape.familyId, familyId) + ".json")); };
  async function managedMailbox<T extends { revision: number }>(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string, operation: GmailMailboxOperation,
    writer: boolean, leaf: (resource: Resource, options: GmailMailboxCacheOptions) => Promise<T>) {
    const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput);
    return locked(async (gate, document) => {
      const group = active(findGroup(document, binding)), resource = group.resources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding));
      if (!resource || resource.purged || !resource.cacheActivated || resource.policyPurged) fail("GOOGLE_LIFECYCLE_BLOCKED"); await authority(actor, "read", [binding]); await verifiedMailbox(gate, group, binding, resource.binding);
      const options = cacheOptions(gate, group, resource, actor, operation);
      // Current exact mailbox permission is admitted before making a durable intent.
      try { await options.authorize({ actorId: actor.actorId, resource: mailboxResource(resource.binding), bindingRevision: resource.binding.revision, operation, epoch: resource.epoch }); }
      catch { fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); }
      if (!writer) { const result = await leaf(resource, options); if (result.revision !== resource.revision) fail("GOOGLE_LIFECYCLE_CONFLICT"); return result; }
      const before = await readGmailMailboxCache(resource.binding, { epoch: resource.epoch }, cacheOptions(gate, group, resource, actor, "read"));
      if (before.revision !== resource.revision) fail("GOOGLE_LIFECYCLE_CONFLICT");
      const beforeFingerprint = await cacheFingerprint(resource.familyId), beforeRevision = resource.revision;
      group.pendingMutation = { id: id("txn_"), kind: "cache", familyId, beforeRevision, beforeFingerprint }; group.state = "blocked"; await save(document);
      try {
        const result = await leaf(resource, options);
        const current = await readGmailMailboxCache(resource.binding, { epoch: resource.epoch }, cacheOptions(gate, group, resource, actor, "read"));
        if (current.revision !== beforeRevision + 1) fail("GOOGLE_LIFECYCLE_CONFLICT");
        resource.revision = current.revision; group.pendingMutation = null; group.state = "active"; await save(document); return result;
      } catch (error) {
        // Same encrypted bytes prove that ACL, schema, CAS and capacity failures did not commit.
        if (await cacheFingerprint(resource.familyId) === beforeFingerprint) { group.pendingMutation = null; group.state = "active"; await save(document); }
        throw error;
      }
    });
  }
  type YouTubeOperation = YouTubeWorkspaceCacheRequest["operation"];
  function youtubeOptions(gate: GoogleProjectGate, group: Group, resource: YouTubeResource, actor: GoogleLifecycleHumanActor | null,
    allowedOperation: YouTubeOperation, purgeOperation?: Operation): YouTubeWorkspaceCacheOptions {
    if (!youtube || (!actor && !["expire", "recover"].includes(allowedOperation) && !(allowedOperation === "purge" && purgeOperation))) fail("GOOGLE_LIFECYCLE_COVERAGE");
    const operation = allowedOperation === "purge" ? "purge" : "cache", actorId = actor?.actorId || "system-youtube-retention";
    const capability = issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: youtube.root });
    return { root: youtube.root, env, now: nowFn, actorId, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, gateRoot: root, capability,
      authorize: async request => {
        assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: youtube.root });
        if (request.actorId !== actorId || request.operation !== allowedOperation || request.bindingRevision !== resource.binding.revision
          || request.epoch !== resource.epoch || youtubeWorkspaceFamilyId(request.resource) !== resource.familyId) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
        if (purgeOperation) {
          if (allowedOperation !== "purge" || group.state !== "blocked" || purgeOperation.groupEpoch !== group.epoch
            || !purgeOperation.youtubeResources.some(row => row.id === resource.familyId)) fail("GOOGLE_LIFECYCLE_BLOCKED");
          if (actor) await authority(actor, "manage", group.bindings.map(row => row.binding), operationTenants(purgeOperation, group)); return { ...request, authorityRevision: "revocation:" + purgeOperation.id };
        }
        if (!actor) return { ...request, authorityRevision: "retention:" + group.epoch };
        const managed = group.bindings.find(row => googleGrantBindingId(row.binding) === resource.bindingId); if (!managed) fail("GOOGLE_LIFECYCLE_COVERAGE");
        await authority(actor, allowedOperation === "read" ? "read" : "manage", [managed.binding]);
        if (!youtube.authorize) return { ...request, authorityRevision: "workspace:" + group.inventoryRevision };
        const expected = structuredClone(request); let result: YouTubeWorkspaceCachePermit;
        try { result = await youtube.authorize(actor, structuredClone(expected)); } catch { return fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); }
        const { authorityRevision, ...actual } = result || {};
        if (typeof authorityRevision !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(authorityRevision) || hash(actual) !== hash(expected)) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
        return { ...expected, authorityRevision };
      } };
  }
  async function verifiedYouTube(gate: GoogleProjectGate, group: Group, binding: GoogleGrantBinding, box: YouTubeWorkspaceBinding, analytics = false) {
    if (binding.resourceType !== "youtube_channel" || box.channelId !== binding.resourceId || box.principalId !== binding.identity.principal.subject
      || box.tenantId !== binding.tenantId || box.connectionId !== googleGrantBindingId(binding)
      || !group.bindings.some(row => row.state === "active" && googleGrantBindingId(row.binding) === box.connectionId)) fail("GOOGLE_LIFECYCLE_BLOCKED");
    const grant = await loadGoogleGrantTokens(binding, analytics ? "youtube.analytics.readonly" : "youtube.readonly", scope(gate, group, binding, "load"));
    if (box.revision !== String(grant.bindingRevision)) fail("GOOGLE_LIFECYCLE_CONFLICT"); return grant;
  }
  const youtubeFingerprint = (resource: YouTubeResource) => { if (!youtube) fail("GOOGLE_LIFECYCLE_COVERAGE"); return leafFingerprint(youtubeWorkspaceCachePath(youtubeResource(resource.binding), youtube.root)); };
  async function youtubeHead(gate: GoogleProjectGate, group: Group, resource: YouTubeResource, actor: GoogleLifecycleHumanActor | null) {
    return inspectYouTubeWorkspaceCache(resource.binding, resource.epoch, youtubeOptions(gate, group, resource, actor, "recover"));
  }
  function exactYouTubeHead(head: Awaited<ReturnType<typeof inspectYouTubeWorkspaceCache>>, resource: YouTubeResource, revision = resource.revision) {
    if (head.revision !== revision || head.state !== "active" || head.epoch !== resource.epoch || hash(head.binding) !== hash(resource.binding)) fail("GOOGLE_LIFECYCLE_CONFLICT");
  }
  async function managedYouTube<T extends { revision: number }>(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string,
    operation: "read" | "sync" | "triage" | "expire", writer: boolean, expected: number | null,
    leaf: (resource: YouTubeResource, options: YouTubeWorkspaceCacheOptions) => Promise<T>, analytics = false) {
    const actor = humanActor(actorInput), binding = exactBinding(bindingInput), familyId = checked(youtubeResourceSchema.shape.familyId, familyIdInput);
    if (expected !== null) checked(integer, expected);
    return locked(async (gate, document) => {
      const group = active(findGroup(document, binding)), resource = group.youtubeResources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding));
      if (!resource || !resource.activated || resource.purged) fail("GOOGLE_LIFECYCLE_BLOCKED");
      await authority(actor, operation === "read" ? "read" : "manage", [binding]); await verifiedYouTube(gate, group, binding, resource.binding, analytics);
      const options = youtubeOptions(gate, group, resource, actor, operation);
      await options.authorize({ actorId: actor.actorId, resource: youtubeResource(resource.binding), bindingRevision: resource.binding.revision, operation, epoch: resource.epoch });
      if (!writer) { const result = await leaf(resource, options); if (result.revision !== resource.revision) fail("GOOGLE_LIFECYCLE_CONFLICT"); return result; }
      if (expected !== resource.revision) fail("GOOGLE_LIFECYCLE_CONFLICT"); exactYouTubeHead(await youtubeHead(gate, group, resource, actor), resource);
      const beforeFingerprint = await youtubeFingerprint(resource), beforeRevision = resource.revision;
      group.pendingMutation = { id: id("ytxn_"), kind: "youtube_cache", familyId, beforeRevision, beforeFingerprint, youtubeOperation: operation as "sync" | "triage" | "expire" };
      group.state = "blocked"; await save(document);
      try {
        const result = await leaf(resource, options), head = await youtubeHead(gate, group, resource, actor); exactYouTubeHead(head, resource, beforeRevision + 1);
        resource.revision = head.revision; group.pendingMutation = null; group.state = "active"; await save(document); return result;
      } catch (error) {
        if (await youtubeFingerprint(resource) === beforeFingerprint) { group.pendingMutation = null; group.state = "active"; await save(document); }
        throw error;
      }
    });
  }
  async function recoverYouTubeLeaf(gate: GoogleProjectGate, document: Document, group: Group, resource: YouTubeResource, actor: GoogleLifecycleHumanActor | null) {
    const pending = group.pendingMutation;
    if (group.state !== "blocked" || pending?.kind !== "youtube_cache" || pending.familyId !== resource.familyId || pending.beforeRevision === undefined
      || !["sync", "triage", "expire"].includes(pending.youtubeOperation || "") || document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
    if (await youtubeFingerprint(resource) !== pending.beforeFingerprint) {
      const current = await youtubeHead(gate, group, resource, actor); exactYouTubeHead(current, resource, pending.beforeRevision + 1); resource.revision = current.revision;
    }
    group.pendingMutation = null; group.state = "active"; await save(document); return { recovered: true, revision: resource.revision };
  }
  async function finishYouTubeDisconnect(gate: GoogleProjectGate, document: Document, group: Group, binding: GoogleGrantBinding, actor: GoogleLifecycleHumanActor) {
    const intent = group.youtubeDisconnect;
    if (!intent || group.pendingMutation?.kind !== "youtube_disconnect" || intent.bindingId !== googleGrantBindingId(binding) || group.state !== "blocked") fail("GOOGLE_LIFECYCLE_CONFLICT");
    await authority(actor, "manage", [binding]);
    const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
    if (current.bindingRevision !== intent.expectedBindingRevision && !(current.state === "not_connected" && current.bindingRevision === intent.expectedBindingRevision + 1)) fail("GOOGLE_LIFECYCLE_CONFLICT");
    for (const familyId of intent.resources) {
      const resource = group.youtubeResources.find(row => row.familyId === familyId && row.bindingId === intent.bindingId); if (!resource) fail("GOOGLE_LIFECYCLE_COVERAGE");
      if (!resource.purged) {
        const result = await purgeYouTubeWorkspaceCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, youtubeOptions(gate, group, resource, actor, "purge"));
        if (result.revision !== resource.revision + 1) fail("GOOGLE_LIFECYCLE_CONFLICT"); resource.revision = result.revision; resource.purged = true; resource.activated = false; await save(document);
      }
    }
    await authority(actor, "manage", [binding]);
    const result = current.state === "stored" ? await disconnectGoogleGrantBinding(binding, { ...scope(gate, group, binding, "detach"), actor: actor.actorId, expectedBindingRevision: intent.expectedBindingRevision }) : { ...current, providerRevoked: false };
    const managed = group.bindings.find(row => googleGrantBindingId(row.binding) === intent.bindingId); if (managed) { managed.state = "detached"; managed.detachedAt = now(); }
    group.youtubeDisconnect = null; group.pendingMutation = null; group.state = "active"; group.inventoryRevision++; await save(document);
    return { ...result, disconnected: true as const, providerRevoked: false as const };
  }
  async function finishReconnect(gate: GoogleProjectGate, document: Document, group: Group, binding: GoogleGrantBinding, actor: GoogleLifecycleHumanActor) {
    const intent = group.reconnect; if (!intent || group.pendingMutation?.kind !== "reconnect" || group.state !== "blocked") fail("GOOGLE_LIFECYCLE_CONFLICT");
    if (document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
    await authority(actor, "manage", [binding]);
    const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
    if (current.bindingRevision === intent.expectedBindingRevision && current.credentialRevision === intent.expectedCredentialRevision) {
      // The process stopped before persisting the new grant. There is no stored
      // authorization code/token to replay; preserve the fully installed old mailbox.
      group.reconnect = null; group.pendingMutation = null; group.state = "active"; await save(document);
      return { installed: false as const, requiresFreshAuthorization: true as const };
    }
    if (current.bindingRevision !== intent.expectedBindingRevision + 1 || current.credentialRevision !== intent.expectedCredentialRevision + 1 || current.state !== "stored") fail("GOOGLE_LIFECYCLE_CONFLICT");
    const previous = intent.previous, target = intent.target, replacement = validateGmailMailboxAccessPolicy(intent.policy);
    if (target.familyId !== previous.familyId || target.bindingId !== googleGrantBindingId(binding) || target.binding.revision !== String(current.bindingRevision)
      || JSON.stringify(mailboxResource(target.binding)) !== JSON.stringify(mailboxResource(previous.binding))) fail("GOOGLE_LIFECYCLE_CONFLICT");
    intent.phase = "policy"; await save(document); await authority(actor, "manage", [binding]);
    const policy = await rebindGmailMailboxPolicy(policyScope(group, previous), { expectedRevision: previous.policyRevision, newBinding: target.binding, newEpoch: target.epoch, policy: replacement }, policyOptions(gate, group, previous, "policy_write"));
    target.policyRevision = policy.revision; intent.phase = "cache"; await save(document); await authority(actor, "manage", [binding]);
    if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE");
    const capability = issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation: "cache", resourceId: previous.familyId, storageRoot: mailbox.root });
    const rebound = await rebindGmailMailboxEpoch(previous.binding, { epoch: previous.epoch, expectedRevision: previous.revision, newBinding: target.binding, newEpoch: target.epoch }, {
      root: mailbox.root, env, now: nowFn, actorId: actor.actorId, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, gateRoot: root, capability,
      authorize: async request => {
        assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation: "cache", resourceId: previous.familyId, storageRoot: mailbox.root });
        if (request.operation !== "activate_epoch" || request.bindingRevision !== previous.binding.revision || request.epoch !== previous.epoch || gmailMailboxFamilyId(request.resource) !== previous.familyId) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
        await authority(actor, "manage", [binding]); return { ...request, policyRevision: "reconnect:" + intent.id };
      },
    });
    target.revision = rebound.revision; target.cacheActivated = true; target.purged = false; target.policyPurged = false; intent.phase = "publish"; await save(document);
    await authority(actor, "manage", [binding]);
    const index = group.resources.findIndex(row => row.familyId === previous.familyId); if (index < 0) fail("GOOGLE_LIFECYCLE_CONFLICT");
    group.resources[index] = target; group.reconnect = null; group.pendingMutation = null; group.state = "active"; group.inventoryRevision++; await save(document);
    return { installed: true as const, requiresFreshAuthorization: false as const, ...current, groupEpoch: group.epoch, epoch: target.epoch, cacheRevision: target.revision,
      mailbox: structuredClone(target.binding), policyRevision: String(replacement.revision) };
  }
  async function finishLocalDisconnect(gate: GoogleProjectGate, document: Document, group: Group, binding: GoogleGrantBinding, actor: GoogleLifecycleHumanActor) {
    const intent = group.localDisconnect;
    if (!intent || group.pendingMutation?.kind !== "local_disconnect" || intent.bindingId !== googleGrantBindingId(binding) || group.state !== "blocked" || !mailbox) fail("GOOGLE_LIFECYCLE_CONFLICT");
    await authority(actor, "manage", [binding]);
    const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
    if (current.bindingRevision !== intent.expectedBindingRevision && !(current.state === "not_connected" && current.bindingRevision === intent.expectedBindingRevision + 1)) fail("GOOGLE_LIFECYCLE_CONFLICT");
    for (const familyId of intent.resources) {
      const resource = group.resources.find(row => row.familyId === familyId && row.bindingId === intent.bindingId); if (!resource) fail("GOOGLE_LIFECYCLE_CONFLICT");
      if (!resource.purged) {
        await authority(actor, "manage", [binding]);
        const capability = issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation: "purge", resourceId: familyId, storageRoot: mailbox.root });
        const result = await purgeGmailMailboxCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, {
          root: mailbox.root, env, now: nowFn, actorId: actor.actorId, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, gateRoot: root, capability,
          authorize: async request => { assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation: "purge", resourceId: familyId, storageRoot: mailbox.root });
            if (request.operation !== "purge" || request.bindingRevision !== resource.binding.revision || request.epoch !== resource.epoch || gmailMailboxFamilyId(request.resource) !== familyId) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
            await authority(actor, "manage", [binding]); return { ...request, policyRevision: "local-disconnect:" + intent.id }; },
        });
        resource.revision = result.revision; resource.purged = true; resource.cacheActivated = false; await save(document);
      }
      if (!resource.policyPurged) { await authority(actor, "manage", [binding]); const result = await purgeGmailMailboxPolicy(policyScope(group, resource), { expectedRevision: resource.policyRevision }, policyOptions(gate, group, resource, "purge")); resource.policyRevision = result.revision; resource.policyPurged = true; await save(document); }
    }
    await authority(actor, "manage", [binding]);
    const result = current.state === "stored" ? await disconnectGoogleGrantBinding(binding, { ...scope(gate, group, binding, "detach"), actor: actor.actorId, expectedBindingRevision: intent.expectedBindingRevision }) : { ...current, providerRevoked: false };
    const managed = group.bindings.find(row => googleGrantBindingId(row.binding) === intent.bindingId); if (managed) { managed.state = "detached"; managed.detachedAt = now(); }
    group.localDisconnect = null; group.pendingMutation = null; group.state = "active"; group.inventoryRevision++; await save(document);
    return { ...result, disconnected: true as const, providerRevoked: false as const };
  }
  const cacheRef = (row: Retirement["caches"][number]) => ({ familyId: row.familyId, epoch: row.epoch, revision: row.revision, retiredBindingDigest: row.retiredBindingDigest });
  function retirementOptions(gate: GoogleProjectGate, row: Retirement, storageRoot: string, resourceId: string) {
    return { root: storageRoot, lifecycleRoot: root, gateRoot: root, env, now: nowFn, projectId: registry.projectId, groupId: row.groupId, groupEpoch: row.groupEpoch,
      capability: issueGoogleGrantCapability(gate, { groupId: row.groupId, epoch: row.groupEpoch, operation: "purge", resourceId, storageRoot }) };
  }
  async function planRetirement(gate: GoogleProjectGate, document: Document, group: Group, managed: Group["bindings"][number]) {
    const bindingId = googleGrantBindingId(managed.binding);
    if (managed.state !== "detached" || group.pendingMutation || document.operations.some(row => row.groupId === group.id && !row.localComplete)
      || document.retirements.some(row => row.bindingId === bindingId)) fail("GOOGLE_LIFECYCLE_BLOCKED");
    const mail = group.resources.filter(row => row.bindingId === bindingId), channels = group.youtubeResources.filter(row => row.bindingId === bindingId);
    if (mail.some(row => !row.purged || !row.policyPurged) || channels.some(row => !row.purged)) fail("GOOGLE_LIFECYCLE_BLOCKED");
    const status = await getGoogleGrantStatus(managed.binding, scope(gate, group, managed.binding, "status"));
    if (status.state !== "not_connected" || (status.bindingRevision === 0 && status.documentRevision !== 0)) fail("GOOGLE_LIFECYCLE_CONFLICT");
    const caches: Retirement["caches"] = channels.map(row => ({ kind: "youtube", familyId: row.familyId, epoch: row.epoch, revision: row.revision, retiredBindingDigest: hash(row.binding), deleted: false }));
    for (const resource of mail) {
      caches.push({ kind: "gmail", ...makeRetiredGmailMailboxRef(resource.binding, resource.epoch, resource.revision), deleted: false });
      caches.push({ kind: "gmail-policy", ...makeRetiredGmailPolicyRef(policyScope(group, resource), resource.policyRevision), deleted: false });
    }
    if (document.retirements.length >= 256) fail("GOOGLE_LIFECYCLE_CAPACITY");
    const retiredAt = managed.detachedAt ?? (status.updatedAt ? Date.parse(status.updatedAt) : now());
    const row: Retirement = { id: id("retirement_"), groupId: group.id, groupEpoch: group.epoch, tenantId: managed.binding.tenantId,
      credentialId: googleGrantCredentialId(managed.binding.identity), bindingId, bindingRevision: status.bindingRevision, expectedDocumentRevision: status.documentRevision,
      credentialRevision: status.credentialRevision, vaultDone: status.documentRevision === 0, phase: "planned", createdAt: retiredAt, expiresAt: retiredAt + 86400_000, caches };
    // Retain the complete PF authority scope before raw binding rows disappear.
    // The opaque ownership record is durable before any leaf deletion begins.
    for (const operation of document.operations.filter(op => op.groupId === group.id)) if (!operation.authorityTenantIds.length) operation.authorityTenantIds = [...new Set(group.bindings.map(value => value.binding.tenantId))];
    retireNativeRegistry(document, group.id, bindingId);
    document.retirements.push(row); group.bindings = group.bindings.filter(value => value !== managed); group.resources = group.resources.filter(value => value.bindingId !== bindingId);
    group.youtubeResources = group.youtubeResources.filter(value => value.bindingId !== bindingId); group.inventoryRevision++;
    if (!group.bindings.length && !group.resources.length && !group.youtubeResources.length) group.principal = null;
    document.previews = document.previews.filter(preview => preview.groupId !== group.id); document.projectAuthEpoch++; await save(document); return row;
  }
  async function retirementStep(gate: GoogleProjectGate, document: Document, row: Retirement) {
    if (row.phase === "planned") { row.phase = "deleting"; await save(document); }
    const pending = row.caches.find(value => !value.deleted);
    if (pending) {
      const ref = cacheRef(pending);
      if (pending.kind === "youtube") { if (!youtube) fail("GOOGLE_LIFECYCLE_COVERAGE"); await deleteRetiredYouTubeFamily(ref, { allowMissing: true }, retirementOptions(gate, row, youtube.root, pending.familyId)); }
      else if (pending.kind === "gmail") { if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE"); await deleteRetiredGmailMailbox(ref, { allowMissing: true }, retirementOptions(gate, row, mailbox.root, pending.familyId)); }
      else { if (!mailbox?.policyRoot || !pending.documentId) fail("GOOGLE_LIFECYCLE_COVERAGE"); await deleteRetiredGmailPolicy({ ...ref, documentId: pending.documentId }, { allowMissing: true }, retirementOptions(gate, row, mailbox.policyRoot, pending.familyId)); }
      pending.deleted = true; await save(document); return;
    }
    if (!row.vaultDone) {
      const ref = { credentialId: row.credentialId, bindingId: row.bindingId, expectedBindingRevision: row.bindingRevision }, options = retirementOptions(gate, row, vaultRoot, row.bindingId);
      const metadata = await inspectGoogleGrantRetirement(ref, options);
      // Other already-journaled retirements may prune another inactive row of
      // this same shared credential. They never change its token revision.
      if (metadata.state === "detached" && metadata.documentRevision !== row.expectedDocumentRevision) {
        if (metadata.documentRevision < row.expectedDocumentRevision || metadata.credentialRevision !== row.credentialRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        row.expectedDocumentRevision = metadata.documentRevision; await save(document);
      }
      await retireGoogleGrantBinding(ref, { expectedDocumentRevision: row.expectedDocumentRevision, allowMissing: true }, options);
      row.vaultDone = true; await save(document); return;
    }
    document.retirementReceipts = document.retirementReceipts.filter(receipt => receipt.expiresAt > now());
    if (document.retirementReceipts.length >= 256) fail("GOOGLE_LIFECYCLE_CAPACITY");
    if (row.expiresAt > now()) document.retirementReceipts.push({ id: row.id, bindingId: row.bindingId, bindingRevision: row.bindingRevision, tenantId: row.tenantId, completedAt: now(), expiresAt: row.expiresAt });
    document.retirements = document.retirements.filter(value => value !== row); await save(document);
  }
  function maintenanceMailPurge(gate: GoogleProjectGate, group: Group, resource: Resource, operation: Operation): GmailMailboxCacheOptions {
    if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE"); const capability = issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation: "purge", resourceId: resource.familyId, storageRoot: mailbox.root });
    return { root: mailbox.root, env, now: nowFn, actorId: "system-google-privacy", projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, gateRoot: root, capability,
      authorize: async request => {
        assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation: "purge", resourceId: resource.familyId, storageRoot: mailbox.root });
        if (group.state !== "blocked" || operation.groupEpoch !== group.epoch || request.actorId !== "system-google-privacy" || request.operation !== "purge"
          || request.epoch !== resource.epoch || request.bindingRevision !== resource.binding.revision || gmailMailboxFamilyId(request.resource) !== resource.familyId) fail("GOOGLE_LIFECYCLE_BLOCKED");
        return { ...request, policyRevision: "privacy-purge:" + operation.id };
      } };
  }
  async function localPrivacyStep(gate: GoogleProjectGate, document: Document, operation: Operation, group: Group) {
    if (operation.groupEpoch !== group.epoch || group.state !== "blocked" || group.pendingMutation) fail("GOOGLE_LIFECYCLE_BLOCKED");
    if (!operation.authorityTenantIds.length) { operation.authorityTenantIds = [...new Set(group.bindings.map(row => row.binding.tenantId))]; await save(document); }
    const mail = operation.resources.find(row => !row.done);
    if (mail) {
      const resource = group.resources.find(row => row.familyId === mail.id); if (!resource) fail("GOOGLE_LIFECYCLE_COVERAGE");
      const cache = await purgeGmailMailboxCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, maintenanceMailPurge(gate, group, resource, operation));
      resource.revision = cache.revision; resource.purged = true; resource.cacheActivated = false; await save(document);
      const policy = await purgeGmailMailboxPolicy(policyScope(group, resource), { expectedRevision: resource.policyRevision }, policyOptions(gate, group, resource, "purge"));
      resource.policyRevision = policy.revision; resource.policyPurged = true; mail.done = true;
    } else {
      const channel = operation.youtubeResources.find(row => !row.done);
      if (channel) {
        const resource = group.youtubeResources.find(row => row.familyId === channel.id); if (!resource) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const cache = await purgeYouTubeWorkspaceCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, youtubeOptions(gate, group, resource, null, "purge", operation));
        resource.revision = cache.revision; resource.purged = true; resource.activated = false; channel.done = true;
      } else {
        const row = operation.bindings.find(row => !row.done);
        if (row) {
          const managed = group.bindings.find(value => googleGrantBindingId(value.binding) === row.id); if (!managed) fail("GOOGLE_LIFECYCLE_COVERAGE");
          const status = await getGoogleGrantStatus(managed.binding, scope(gate, group, managed.binding, "status"));
          if (status.state === "stored") await disconnectGoogleGrantBinding(managed.binding, { ...scope(gate, group, managed.binding, "detach"), actor: "system-google-privacy", expectedBindingRevision: status.bindingRevision });
          managed.state = "detached"; managed.detachedAt = now(); row.done = true;
        }
      }
    }
    finishIfComplete(document, operation, group); await save(document);
  }
  async function finishPrivacyFences(document: Document) {
    await expireNativeRegistry(document);
    let changed = false;
    document.retirementReceipts = document.retirementReceipts.filter(row => { if (row.expiresAt <= now()) { changed = true; return false; } return true; });
    for (const operation of [...document.operations]) {
      const group = document.groups.find(row => row.id === operation.groupId);
      if (!group || !operation.localComplete || group.bindings.length || group.resources.length || group.youtubeResources.length || document.retirements.some(row => row.groupId === group.id)
        || document.nativeRegistry.entries.some(row => row.groupId === group.id)) continue;
      if (now() < operation.createdAt + 86400_000) continue;
      if (operation.remote !== "confirmed") { if (!document.projectRepairRequired) document.projectRepairRequired = { reason: "unknown_google_revocation", since: now() }; document.projectAuthEpoch++; }
      const bindingIds = new Set(operation.bindings.map(row => row.id)); document.retirementReceipts = document.retirementReceipts.filter(row => !bindingIds.has(row.bindingId));
      document.operations = document.operations.filter(row => row.groupId !== group.id); document.previews = document.previews.filter(row => row.groupId !== group.id);
      document.groups = document.groups.filter(row => row !== group); changed = true;
    }
    document.groups = document.groups.filter(group => { if (!group.principal && !group.bindings.length && !group.resources.length && !group.youtubeResources.length
      && !document.operations.some(op => op.groupId === group.id) && !document.retirements.some(row => row.groupId === group.id)
      && !document.nativeRegistry.entries.some(row => row.groupId === group.id)) { changed = true; return false; } return true; });
    if (changed) await save(document);
  }
  return {
    journalPath: path,
    /** Startup-only authenticated metadata. Caller holds the deployment quiescence
     * mutex and has stopped all writers; this deliberately acquires no project gate. */
    async readStartupLeafLockIndex(input: { quiescent: true }) {
      checked(z.object({ quiescent: z.literal(true) }).strict(), input);
      await journalInventory(); const journalPending = await journalPendingReceipt();
      const document = await read(false); if (!document) return { projectId: registry.projectId, locks: [] as string[], pending: [] as Array<{ path: string; sha256: string; byteLength: number; kind?: "vault-pending" }>, journalPending, journalPresent: false };
      const locks = new Set<string>(), pending: Array<{ path: string; sha256: string; byteLength: number }> = [];
      const vaultRefs = new Map<string, { credentialId: string; projectId: string; groupId: string }>();
      for (const group of document.groups) {
        for (const row of group.bindings) { const credentialId = googleGrantCredentialId(row.binding.identity); locks.add(googleGrantDocumentPath(row.binding.identity, vault) + ".lock"); vaultRefs.set(credentialId, { credentialId, projectId: registry.projectId, groupId: group.id }); }
        for (const resource of group.resources) {
          if (!mailbox?.policyRoot) fail("GOOGLE_LIFECYCLE_COVERAGE");
          locks.add(join(mailbox.root, resource.familyId + ".json.lock"));
          locks.add(gmailMailboxPolicyDocumentPath(policyScope(group, resource), { root: mailbox.policyRoot }) + ".lock");
        }
        for (const resource of group.youtubeResources) {
          if (!youtube) fail("GOOGLE_LIFECYCLE_COVERAGE"); locks.add(youtubeWorkspaceCachePath(youtubeResource(resource.binding), youtube.root) + ".lock");
          const receipt = await inspectYouTubeWorkspacePending(resource.binding, resource.epoch, { root: youtube.root, projectId: registry.projectId, groupId: group.id,
            groupEpoch: group.epoch, gateRoot: root, env, now: nowFn, quiescent: true, expectedRevision: resource.revision });
          if (receipt) pending.push(receipt);
        }
      }
      for (const row of document.retirements) {
        locks.add(googleGrantCredentialDocumentPath(row.credentialId, vault) + ".lock"); vaultRefs.set(row.credentialId, { credentialId: row.credentialId, projectId: registry.projectId, groupId: row.groupId });
        for (const cache of row.caches) {
          if (cache.kind === "youtube") { if (!youtube) fail("GOOGLE_LIFECYCLE_COVERAGE"); locks.add(join(youtube.root, "youtube_" + cache.familyId + ".json.lock"));
            const receipt = await inspectRetiredYouTubePending(cacheRef(cache), { root: youtube.root, gateRoot: root, env, now: nowFn, projectId: registry.projectId, groupId: row.groupId, groupEpoch: row.groupEpoch, quiescent: true }); if (receipt) pending.push(receipt); }
          else if (cache.kind === "gmail") { if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE"); locks.add(retiredGmailMailboxPath(cacheRef(cache), mailbox.root) + ".lock"); }
          else { if (!mailbox?.policyRoot || !cache.documentId) fail("GOOGLE_LIFECYCLE_COVERAGE"); locks.add(retiredGmailPolicyPath({ ...cacheRef(cache), documentId: cache.documentId }, mailbox.policyRoot) + ".lock"); }
        }
      }
      const vaultPending: Array<{ path: string; sha256: string; byteLength: number; kind: "vault-pending" }> = [];
      for (const ref of vaultRefs.values()) { const receipt = await inspectGoogleGrantPending(ref, { ...vault, quiescent: true }); if (receipt) vaultPending.push({ ...receipt, kind: "vault-pending" }); }
      return { projectId: registry.projectId, locks: [...locks].sort(), pending: [...pending, ...vaultPending], journalPending, journalPresent: true };
    },
    async initialize() {
      return withGoogleProjectGate({ root, projectId: registry.projectId }, async gate => {
        await journalInventory(); await clearJournalPending();
        const prior = await read(false); if (prior) return fence(prior);
        const document: Document = { version: 1, projectId: registry.projectId, revision: 0, registry, projectAuthEpoch: 1, groups: [], previews: [], operations: [], youtubeMaintenanceCursor: 0,
          retirements: [], retirementReceipts: [], retirementCursor: 0, projectRepairRequired: null,
          nativeRegistry: { epoch: 1, coverageRevision: 0, coverage: "unverified", repairRequired: false, entries: [], receipts: [], cursor: null } };
        await inventory(gate, document); await save(document); return fence(document);
      });
    },
    /** Trusted operator bootstrap only, after native runtime quiescence and slot
     * inventory proves no installed/active references. Never migrates active grants. */
    async reconcileEmptyRegistry(input: { nativeRefsAbsent: true; forceFence?: boolean }) {
      const fields = checked(z.object({ nativeRefsAbsent: z.literal(true), forceFence: z.boolean().optional() }).strict(), input);
      return withGoogleProjectGate({ root, projectId: registry.projectId }, async gate => {
        await journalInventory(); await clearJournalPending();
        const document = await read(true, true);
        if (document) newAuthorizationAllowed(document);
        if (!document || document.nativeRegistry.repairRequired || document.nativeRegistry.entries.length || document.nativeRegistry.receipts.length || document.retirements.length || document.retirementReceipts.length || document.operations.length || document.groups.some(group => group.pendingMutation || group.reconnect || group.localDisconnect || group.youtubeDisconnect || group.bindings.some(row => row.state === "active") || group.resources.some(row => !row.purged || !row.policyPurged) || group.youtubeResources.some(row => !row.purged))) fail("GOOGLE_LIFECYCLE_COVERAGE");
        await inventory(gate, document);
        if (!fields.forceFence && hash({ ...document.registry, revision: registry.revision }) === hash(registry)) return fence(document);
        const nextRevision = document.registry.revision + 1; if (!Number.isSafeInteger(nextRevision)) fail("GOOGLE_LIFECYCLE_CAPACITY");
        document.registry = { ...registry, revision: nextRevision }; document.projectAuthEpoch++; document.previews = []; await save(document); return fence(document);
      });
    },
    async captureAuthorizationFence(actorInput: GoogleLifecycleActor, startInput: { tenantId: string; clientId: string }) {
      const actor = humanActor(actorInput), start = checked(z.object({ tenantId: tenant, clientId: GoogleGrantIdentitySchema.shape.clientId }).strict(), startInput);
      if (!registry.clientIds.includes(start.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      return locked(async (_gate, document) => { coverage(); newAuthorizationAllowed(document); await authority(actor, "manage", [], [start.tenantId]); return fence(document); });
    },
    /** Index first. The caller performs the exact slot write only after this
     * project gate is released. A new instance is mandatory for each projection. */
    async prepareNativeGmailRegistryWrite(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, input: {
      providerFields: NativeGmailRegistryProviderFields; instanceId: string; expectedSlotRevision: number; authorizationFence: GoogleProjectAuthorizationFence;
      authorizationReceipt?: unknown; tokens?: unknown; authorizationAttemptVersion?: number;
    }) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), { authorizationReceipt, tokens: tokensInput, authorizationAttemptVersion, ...raw } = input;
      const fields = checked(z.object({ providerFields: NativeGmailRegistryProviderFieldsSchema, instanceId: registryOpaque, expectedSlotRevision: integer, authorizationFence: fenceSchema }).strict(), raw);
      const provider = assertNativeGmailRegistryProviderBinding(binding, fields.providerFields), tokens = tokensInput === undefined ? undefined : checked(GoogleGrantConnectionTokensSchema, tokensInput);
      return locked(async (gate, document) => {
        if (!nativeRegistryRoot) fail("GOOGLE_LIFECYCLE_CONFIG", 503); coverage(); newAuthorizationAllowed(document); checkFence(document, fields.authorizationFence);
        await authority(actor, "manage", [binding]); const group = findGroup(document, binding);
        if (group && (group.state !== "active" || group.pendingMutation || document.operations.some(row => row.groupId === group.id && !row.complete))) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (document.nativeRegistry.entries.some(row => row.instance.instanceId === fields.instanceId)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const installed = group?.resources.find(row => row.bindingId === googleGrantBindingId(binding) && row.cacheActivated && !row.purged && !row.policyPurged);
        if (provider.component === "active" || provider.component === "attempt" && provider.candidate === null) {
          if (!group || !installed) fail("GOOGLE_LIFECYCLE_BLOCKED"); await verifiedMailbox(gate, group, binding, installed.binding);
          if (provider.component === "active" && hash(provider.mailbox) !== hash(installed.binding)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        } else if (group && installed && hash(provider.candidate!.mailbox) === hash(installed.binding)) {
          // Adoption of an already installed completed candidate grants no new
          // account authority; both the vault and exact resource are current.
          await verifiedMailbox(gate, group, binding, installed.binding);
        } else if (binding.identity.authorizationContext === undefined && group && installed) {
          // Legacy active reconnect changes only the known binding revision; it
          // cannot introduce another principal, mailbox or authorization.
          const current = await verifiedMailbox(gate, group, binding, installed.binding), candidate = provider.candidate!;
          if (candidate.mailbox.revision !== String(current.bindingRevision + 1) || hash({ ...candidate.mailbox, revision: installed.binding.revision }) !== hash(installed.binding)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        } else {
          if (!tokens || !Number.isSafeInteger(authorizationAttemptVersion) || authorizationAttemptVersion! < 1) fail("GOOGLE_LIFECYCLE_INPUT", 400);
          nativeGmailBinding(binding); assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId,
            identity: binding.identity, tokens, authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: "gmail-inbox" }, now());
        }
        if (document.nativeRegistry.entries.length >= 1024) fail("GOOGLE_LIFECYCLE_CAPACITY");
        const at = now(), instance = checked(NativeGoogleRegistryInstanceSchema, { kind: "gmail", projectId: registry.projectId, tenantId: binding.tenantId, slotDigest: nativeGoogleSlotDigest(binding.tenantId),
          component: provider.component, instanceId: fields.instanceId, payloadDigest: nativeGoogleRegistryPayloadDigest(provider), bindingFingerprint: nativeGoogleBindingFingerprint(binding) });
        const entry: NativeRegistryEntry = { instance, groupId: googleGrantRevokeGroupId(binding.identity), groupEpoch: group?.epoch || 1, bindingId: googleGrantBindingId(binding),
          leaseId: randomBytes(32).toString("base64url"), writeLeaseExpiresAt: at + NATIVE_REGISTRY_FORWARD_TTL_MS, expectedSlotRevision: fields.expectedSlotRevision,
          createdAt: at, publishedAt: null, state: "current", retiredAt: null, claimId: null, claimExpiresAt: 0, cleanupOnly: false };
        document.nativeRegistry.entries.push(entry); document.nativeRegistry.coverageRevision++; if (group) group.inventoryRevision++; await save(document);
        const permit = issueNativeGoogleRegistryForwardPermit(gate, { projectId: registry.projectId, gateRoot: root, storageRoot: nativeRegistryRoot,
          groupId: entry.groupId, groupEpoch: entry.groupEpoch, registryEpoch: document.nativeRegistry.epoch, leaseId: entry.leaseId,
          writeLeaseExpiresAt: entry.writeLeaseExpiresAt, expectedSlotRevision: entry.expectedSlotRevision, instance, purpose: "write" }, nowFn);
        return { instance: structuredClone(instance), permit, writeLeaseExpiresAt: entry.writeLeaseExpiresAt };
      });
    },
    async acknowledgeNativeGmailRegistryWrite(receiptInput: unknown) {
      const receipt = inspectNativeGoogleRegistryWriteReceipt(receiptInput);
      return locked(async (_gate, document) => {
        if (!nativeRegistryRoot || receipt.scope.projectId !== registry.projectId || receipt.scope.gateRoot !== root || receipt.scope.storageRoot !== nativeRegistryRoot) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const row = document.nativeRegistry.entries.find(value => value.instance.instanceId === receipt.scope.instance.instanceId);
        if (!row || hash(row.instance) !== hash(receipt.scope.instance) || row.leaseId !== receipt.scope.leaseId || row.expectedSlotRevision + 1 !== receipt.slotRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if ((row.state !== "current" && !(receipt.scope.purpose === "adopt" && row.cleanupOnly)) || receipt.scope.registryEpoch !== document.nativeRegistry.epoch) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (row.publishedAt !== null) return { acknowledged: true as const };
        row.publishedAt = receipt.publishedAt;
        for (const previous of document.nativeRegistry.entries) if (previous !== row && previous.instance.tenantId === row.instance.tenantId && previous.instance.component === row.instance.component && previous.state === "current"
          && previous.expectedSlotRevision < row.expectedSlotRevision) {
          previous.state = "retiring"; previous.retiredAt = now(); previous.claimId = null; previous.claimExpiresAt = 0;
        }
        document.nativeRegistry.coverageRevision++; await save(document); return { acknowledged: true as const };
      });
    },
    /** No human session is borrowed: these entries were durably admitted before
     * the accepted local deletion/revocation. Never calls a slot adapter here. */
    async claimNativeRegistryCleanup(): Promise<{ claim: NativeGoogleRegistryCleanupClaim | null; waiting: number; unavailable: number }> {
      return locked(async (gate, document) => {
        await expireNativeRegistry(document);
        const rows = document.nativeRegistry.entries.filter(row => row.state === "retiring").sort((a, b) => a.instance.instanceId.localeCompare(b.instance.instanceId));
        const eligible = rows.filter(row => row.writeLeaseExpiresAt <= now() && row.claimExpiresAt <= now());
        const selected = eligible.find(row => !document.nativeRegistry.cursor || row.instance.instanceId > document.nativeRegistry.cursor) || eligible[0];
        if (!selected) return { claim: null, waiting: rows.length, unavailable: document.nativeRegistry.repairRequired ? 1 : 0 };
        if (!nativeRegistryRoot) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const at = now(), expiresAt = Math.min(at + NATIVE_REGISTRY_CLEANUP_TTL_MS, selected.retiredAt! + NATIVE_REGISTRY_RETENTION_MS);
        selected.claimId = randomBytes(32).toString("base64url"); selected.claimExpiresAt = expiresAt; document.nativeRegistry.cursor = selected.instance.instanceId; await save(document);
        const claim = issueNativeGoogleRegistryCleanupClaim(gate, { projectId: registry.projectId, gateRoot: root, storageRoot: nativeRegistryRoot, groupId: selected.groupId,
          groupEpoch: selected.groupEpoch, registryEpoch: document.nativeRegistry.epoch, claimId: selected.claimId, instance: selected.instance, notBefore: selected.writeLeaseExpiresAt, expiresAt }, nowFn);
        return { claim, waiting: rows.length - 1, unavailable: document.nativeRegistry.repairRequired ? 1 : 0 };
      });
    },
    /** Server-only metadata migration. The observation came from authenticated
     * committed MAIN bytes, never a filename or a pending candidate. */
    async prepareNativeGmailRegistryAdoption(observationInput: unknown) {
      const observation = inspectNativeGoogleRegistryLegacyObservation(observationInput), { value } = observation;
      return locked(async (gate, document) => {
        if (hash(inspectNativeGoogleRegistryLegacyObservation(observationInput)) !== hash(observation)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (!nativeRegistryRoot || observation.scope.projectId !== registry.projectId || observation.scope.gateRoot !== root || observation.scope.storageRoot !== nativeRegistryRoot
          || observation.scope.registryEpoch !== document.nativeRegistry.epoch || observation.scope.coverageRevision !== document.nativeRegistry.coverageRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const binding = value.binding, group = binding ? findGroup(document, binding) : undefined;
        const selected = value.providerFields.component === "active" ? value.providerFields : value.providerFields.candidate;
        const resource = binding && selected && group?.state === "active" && !group.pendingMutation ? group.resources.find(row => row.bindingId === googleGrantBindingId(binding)
          && row.cacheActivated && !row.purged && !row.policyPurged && hash(row.binding) === hash(selected.mailbox)) : undefined;
        let cleanupOnly = true;
        if (binding && group && resource && mailbox?.policyRoot) {
          assertNativeGmailRegistryProviderBinding(binding, value.providerFields);
          const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
          const policy = await readGmailMailboxPolicy(policyScope(group, resource), policyOptions(gate, group, resource, "policy_read"));
          const metadata = await inspectGmailMailboxRegistryBinding(resource.binding, resource.epoch, { root: mailbox.root, gateRoot: root, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, env, now: nowFn,
            capability: issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation: "cache", resourceId: resource.familyId, storageRoot: mailbox.root }) });
          if (current.state === "stored" && String(current.bindingRevision) === resource.binding.revision && policy.state === "active" && policy.revision === resource.policyRevision && policy.policy
            && metadata.state === "active" && metadata.revision === resource.revision && metadata.epoch === resource.epoch && metadata.bindingDigest === makeRetiredGmailMailboxRef(resource.binding, resource.epoch, 1).retiredBindingDigest) cleanupOnly = false;
        } else if (binding && value.providerFields.component === "attempt" && value.providerFields.candidate === null && group?.state === "active" && !group.pendingMutation) {
          // A reconnect's expected principal can be covered only by its exact
          // already-installed active resource, not by guessing an account.
          const installed = group.resources.find(row => row.bindingId === googleGrantBindingId(binding) && row.cacheActivated && !row.purged && !row.policyPurged);
          if (installed && mailbox?.policyRoot) {
            assertNativeGmailRegistryProviderBinding(binding, value.providerFields); const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
            const policy = await readGmailMailboxPolicy(policyScope(group, installed), policyOptions(gate, group, installed, "policy_read"));
            const metadata = await inspectGmailMailboxRegistryBinding(installed.binding, installed.epoch, { root: mailbox.root, gateRoot: root, projectId: registry.projectId, groupId: group.id, groupEpoch: group.epoch, env, now: nowFn,
              capability: issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation: "cache", resourceId: installed.familyId, storageRoot: mailbox.root }) });
            if (current.state === "stored" && String(current.bindingRevision) === installed.binding.revision && policy.state === "active" && policy.revision === installed.policyRevision && policy.policy
              && metadata.state === "active" && metadata.revision === installed.revision && metadata.epoch === installed.epoch && metadata.bindingDigest === makeRetiredGmailMailboxRef(installed.binding, installed.epoch, 1).retiredBindingDigest) cleanupOnly = false;
          }
        }
        if (cleanupOnly && binding) {
          const status = await getGoogleGrantStatus(binding, { ...vault, capability: issueGoogleGrantCapability(gate, { groupId: googleGrantRevokeGroupId(binding.identity), epoch: group?.epoch || 1,
            operation: "status", resourceId: googleGrantBindingId(binding), storageRoot: vaultRoot }) });
          if (status.state === "stored" || group?.pendingMutation || group?.resources.some(row => row.bindingId === googleGrantBindingId(binding) && (!row.purged || !row.policyPurged))) {
            // Clearing registry metadata cannot compensate an ambiguous live
            // grant/install. Keep only a nonprincipal owner-recovery barrier;
            // never delete broader tokens or call a provider automatically.
            document.nativeRegistry.repairRequired = true; document.nativeRegistry.epoch++; document.projectAuthEpoch++;
            if (!document.projectRepairRequired) document.projectRepairRequired = { reason: "native_registry_cleanup", since: now() };
          }
        }
        if (document.nativeRegistry.entries.length >= 1024) fail("GOOGLE_LIFECYCLE_CAPACITY");
        const at = now(), instance = checked(NativeGoogleRegistryInstanceSchema, { kind: "gmail", projectId: registry.projectId, tenantId: value.tenantId, slotDigest: nativeGoogleSlotDigest(value.tenantId),
          component: value.providerFields.component, instanceId: randomBytes(32).toString("base64url"), payloadDigest: nativeGoogleRegistryPayloadDigest(value.providerFields),
          bindingFingerprint: nativeGmailRegistryBindingFingerprint(value.providerFields, binding) });
        const entry: NativeRegistryEntry = { instance, groupId: binding ? googleGrantRevokeGroupId(binding.identity) : "ggr_" + hash(["registry-uninstalled", instance.instanceId]), groupEpoch: group?.epoch || 1,
          bindingId: binding ? googleGrantBindingId(binding) : "ggb_" + randomBytes(20).toString("hex"), leaseId: randomBytes(32).toString("base64url"), writeLeaseExpiresAt: at + NATIVE_REGISTRY_FORWARD_TTL_MS,
          expectedSlotRevision: value.slotRevision, createdAt: at, publishedAt: null, state: cleanupOnly ? "retiring" : "current", retiredAt: cleanupOnly ? at : null, claimId: null, claimExpiresAt: 0, cleanupOnly };
        if (hash(inspectNativeGoogleRegistryLegacyObservation(observationInput)) !== hash(observation)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        document.nativeRegistry.entries.push(entry); document.nativeRegistry.coverage = "unverified"; document.nativeRegistry.coverageRevision++; if (group) group.inventoryRevision++; await save(document);
        const permit = issueNativeGoogleRegistryForwardPermit(gate, { projectId: registry.projectId, gateRoot: root, storageRoot: nativeRegistryRoot,
          groupId: entry.groupId, groupEpoch: entry.groupEpoch, registryEpoch: document.nativeRegistry.epoch, leaseId: entry.leaseId, writeLeaseExpiresAt: entry.writeLeaseExpiresAt,
          expectedSlotRevision: entry.expectedSlotRevision, instance, purpose: "adopt" }, nowFn);
        return { instance: structuredClone(instance), permit, writeLeaseExpiresAt: entry.writeLeaseExpiresAt, expectedSlotRevision: value.slotRevision, cleanupOnly };
      });
    },
    async acknowledgeNativeRegistryCleanup(receiptInput: unknown) {
      const receipt = inspectNativeGoogleRegistryCleanupReceipt(receiptInput);
      return locked(async (_gate, document) => {
        if (!nativeRegistryRoot || receipt.scope.projectId !== registry.projectId || receipt.scope.gateRoot !== root || receipt.scope.storageRoot !== nativeRegistryRoot || receipt.scope.registryEpoch !== document.nativeRegistry.epoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const done = document.nativeRegistry.receipts.find(row => row.claimId === receipt.scope.claimId && row.instanceId === receipt.scope.instance.instanceId && row.expiresAt > now());
        if (done) return { acknowledged: true as const, privacyComplete: privacyComplete(document) };
        const row = document.nativeRegistry.entries.find(value => value.instance.instanceId === receipt.scope.instance.instanceId);
        if (!row || row.state !== "retiring" || row.claimId !== receipt.scope.claimId || hash(row.instance) !== hash(receipt.scope.instance)
          || receipt.cleanedAt < row.writeLeaseExpiresAt || receipt.cleanedAt > row.claimExpiresAt || now() >= row.retiredAt! + NATIVE_REGISTRY_RETENTION_MS) fail("GOOGLE_LIFECYCLE_CONFLICT");
        document.nativeRegistry.entries = document.nativeRegistry.entries.filter(value => value !== row);
        document.nativeRegistry.receipts = document.nativeRegistry.receipts.filter(value => value.expiresAt > now());
        // Bounded retry metadata must not prevent an already accepted privacy
        // deletion from completing. Old receipts may expire sooner at capacity.
        document.nativeRegistry.receipts = document.nativeRegistry.receipts.slice(-255);
        document.nativeRegistry.receipts.push({ instanceId: row.instance.instanceId, claimId: row.claimId!, completedAt: receipt.cleanedAt, expiresAt: row.retiredAt! + NATIVE_REGISTRY_RETENTION_MS });
        document.nativeRegistry.coverageRevision++; await save(document); return { acknowledged: true as const, privacyComplete: privacyComplete(document) };
      });
    },
    async nativeRegistryCleanupStatus() {
      return locked(async (_gate, document) => {
        await expireNativeRegistry(document); const pending = document.nativeRegistry.entries.filter(row => row.state === "retiring").length;
        return { scope: "indexed_google_stores_and_native_registries" as const, coverage: document.nativeRegistry.coverage, pending,
          repairRequired: document.nativeRegistry.repairRequired, runtimeRegistryCleanupRequired: registryCleanupRequired(document), privacyComplete: privacyComplete(document) };
      });
    },
    async claimNativeRegistryCoverage(): Promise<{ claim: NativeGoogleRegistryCoverageClaim | null; waiting: boolean }> {
      return locked(async (gate, document) => {
        if (!nativeRegistryRoot) fail("GOOGLE_LIFECYCLE_CONFIG", 503); const at = now(), notBefore = Math.max(0, ...document.nativeRegistry.entries.map(row => row.writeLeaseExpiresAt));
        if (notBefore > at) return { claim: null, waiting: true };
        return { claim: issueNativeGoogleRegistryCoverageClaim(gate, { projectId: registry.projectId, gateRoot: root, storageRoot: nativeRegistryRoot, registryEpoch: document.nativeRegistry.epoch,
          coverageRevision: document.nativeRegistry.coverageRevision, claimId: randomBytes(32).toString("base64url"), notBefore, expiresAt: at + NATIVE_REGISTRY_CLEANUP_TTL_MS }, nowFn), waiting: false };
      });
    },
    async attestNativeRegistryCoverage(receiptInput: unknown) {
      const receipt = inspectNativeGoogleRegistryCoverageReceipt(receiptInput);
      return locked(async (_gate, document) => {
        if (!nativeRegistryRoot || receipt.scope.projectId !== registry.projectId || receipt.scope.gateRoot !== root || receipt.scope.storageRoot !== nativeRegistryRoot
          || receipt.scope.registryEpoch !== document.nativeRegistry.epoch || receipt.scope.coverageRevision !== document.nativeRegistry.coverageRevision
          || receipt.observedAt < receipt.scope.notBefore || receipt.observedAt >= receipt.scope.expiresAt || !receipt.complete || receipt.unavailable !== 0) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const observed = new Set<string>();
        for (const instance of receipt.instances) {
          const row = document.nativeRegistry.entries.find(value => value.instance.instanceId === instance.instanceId);
          if (observed.has(instance.instanceId) || !row || hash(row.instance) !== hash(instance)) fail("GOOGLE_LIFECYCLE_COVERAGE"); observed.add(instance.instanceId);
        }
        // Expired unpublished writes and overwritten instances may be reconciled
        // only from this complete, authenticated typed-store inventory.
        for (const row of document.nativeRegistry.entries) if (row.state === "current" && !observed.has(row.instance.instanceId)) { row.state = "retiring"; row.retiredAt = now(); }
        document.nativeRegistry.coverage = "managed"; document.nativeRegistry.coverageRevision++; await save(document);
        return { coverage: "managed" as const, privacyComplete: privacyComplete(document), repairRequired: document.nativeRegistry.repairRequired };
      });
    },
    async recordNativeRegistryCoverageFailure(evidence: unknown, reasonInput: "legacy_unregistered" | "unknown_entry" | "corrupt_storage" | "incomplete_scan" | "scan_expired" | "scan_failed") {
      const snapshot = inspectNativeGoogleRegistryCoverageFailureEvidence(evidence), reason = checked(z.enum(["legacy_unregistered", "unknown_entry", "corrupt_storage", "incomplete_scan", "scan_expired", "scan_failed"]), reasonInput);
      return locked(async (_gate, document) => {
        if (!nativeRegistryRoot || snapshot.projectId !== registry.projectId || snapshot.gateRoot !== root || snapshot.storageRoot !== nativeRegistryRoot) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (snapshot.registryEpoch !== document.nativeRegistry.epoch || snapshot.coverageRevision !== document.nativeRegistry.coverageRevision) return { recorded: false as const, stale: true as const };
        consumeNativeGoogleRegistryCoverageFailureEvidence(evidence); document.nativeRegistry.coverage = "unverified"; document.nativeRegistry.coverageRevision++;
        if (reason === "unknown_entry" || reason === "corrupt_storage") {
          document.nativeRegistry.repairRequired = true; document.nativeRegistry.epoch++; document.projectAuthEpoch++;
          if (!document.projectRepairRequired) document.projectRepairRequired = { reason: "native_registry_cleanup", since: now() };
        }
        await save(document); return { recorded: true as const, stale: false as const };
      });
    },
    async connect(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding & { capabilities: GoogleGrantCapability[] }, tokensInput: unknown,
      expected: { credentialRevision: number; bindingRevision: number; authorizationFence: GoogleProjectAuthorizationFence; channelProof?: VerifiedNativeYouTubeChannel;
        authorizationReceipt?: unknown; authorizationAttemptVersion?: number }) {
      const { channelProof, authorizationReceipt, authorizationAttemptVersion, ...expectedFields } = expected;
      const actor = humanActor(actorInput), { capabilities, ...rawBinding } = bindingInput, binding = exactBinding(rawBinding), tokens = checked(GoogleGrantConnectionTokensSchema, tokensInput),
        fields = checked(z.object({ credentialRevision: integer, bindingRevision: integer, authorizationFence: fenceSchema }).strict(), expectedFields), caps = checked(z.array(capabilitySchema).min(1).max(3).refine(values => new Set(values).size === values.length), capabilities);
      const googleScopes: Record<GoogleGrantCapability, string> = { "gmail.readonly": "https://www.googleapis.com/auth/gmail.readonly", "youtube.readonly": "https://www.googleapis.com/auth/youtube.readonly", "youtube.analytics.readonly": "https://www.googleapis.com/auth/yt-analytics.readonly" };
      if (caps.some(cap => !tokens.scopes.includes(googleScopes[cap]) || (binding.resourceType === "gmail_mailbox" ? cap !== "gmail.readonly" : cap === "gmail.readonly"))) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      if (binding.resourceType === "youtube_channel") {
        nativeYouTubeBinding(binding);
        if (!channelProof || channelProof.channelId !== binding.resourceId) fail("GOOGLE_LIFECYCLE_INPUT", 400);
        if (!Number.isSafeInteger(authorizationAttemptVersion) || authorizationAttemptVersion! < 1) fail("GOOGLE_LIFECYCLE_INPUT", 400);
        assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, identity: binding.identity,
          tokens, authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: caps.includes("youtube.analytics.readonly") ? "youtube-analytics" : "youtube-inbox" }, now());
        assertNativeYouTubeChannel(createYouTubeContext({ ...tokens, identity: binding.identity, credentialRevision: fields.credentialRevision + 1 }, { now: nowFn }), channelProof);
      } else {
        nativeGmailBinding(binding); if (channelProof !== undefined || !Number.isSafeInteger(authorizationAttemptVersion) || authorizationAttemptVersion! < 1) fail("GOOGLE_LIFECYCLE_INPUT", 400);
        assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, identity: binding.identity,
          tokens, authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: "gmail-inbox" }, now());
      }
      return locked(async (gate, document) => {
        coverage(); newAuthorizationAllowed(document); credentialWritable(document, binding); checkFence(document, fields.authorizationFence); await authority(actor, "manage", [binding]); await inventory(gate, document);
        let group = findGroup(document, binding);
        if (!group) { if (document.groups.length >= 64) fail("GOOGLE_LIFECYCLE_CAPACITY"); group = { id: googleGrantRevokeGroupId(binding.identity), principal: binding.identity.principal, epoch: 1, inventoryRevision: 0, state: "active", pendingMutation: null, reconnect: null, localDisconnect: null, youtubeDisconnect: null, bindings: [], resources: [], youtubeResources: [] }; document.groups.push(group); }
        if (group.state === "blocked" || group.pendingMutation) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.resources.some(resource => resource.bindingId === googleGrantBindingId(binding) && resource.cacheActivated && !resource.purged)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (group.youtubeResources.some(resource => resource.bindingId === googleGrantBindingId(binding) && resource.activated && !resource.purged)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        preserveCredentialScopes(group, binding, tokens.scopes);
        const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (current.credentialRevision !== fields.credentialRevision || current.bindingRevision !== fields.bindingRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (binding.resourceType === "youtube_channel") {
          assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, identity: binding.identity,
            tokens, authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: caps.includes("youtube.analytics.readonly") ? "youtube-analytics" : "youtube-inbox" }, now());
          assertNativeYouTubeChannel(createYouTubeContext({ ...tokens, identity: binding.identity, credentialRevision: fields.credentialRevision + 1 }, { now: nowFn }), channelProof!);
        } else assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, identity: binding.identity,
          tokens, authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: "gmail-inbox" }, now());
        if (group.state === "revoked") { group.epoch++; group.state = "active"; }
        const existing = group.bindings.find(row => googleGrantBindingId(row.binding) === googleGrantBindingId(binding));
        group.principal = binding.identity.principal;
        if (!existing) { if (group.bindings.length >= 128) fail("GOOGLE_LIFECYCLE_CAPACITY"); group.bindings.push({ binding, capabilities: caps, state: "active", detachedAt: null }); } else Object.assign(existing, { binding, capabilities: caps, state: "active", detachedAt: null });
        group.pendingMutation = { id: id("txn_"), kind: "connect", bindingId: googleGrantBindingId(binding) }; group.state = "blocked"; group.inventoryRevision++; await save(document);
        const result = await connectGoogleGrant({ ...binding, capabilities: caps }, tokens, { ...scope(gate, group, binding, "connect"), actor: actor.actorId, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision });
        group.pendingMutation = null; group.state = "active"; await save(document); return { ...result, groupEpoch: group.epoch };
      });
    },
    async load(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, capability: GoogleGrantCapability) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), requested = checked(capabilitySchema, capability);
      if (actor.kind === "sync_worker" && requested !== "gmail.readonly") fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      return locked(async (gate, document) => { const group = active(findGroup(document, binding)); await authority(actor, "read", [binding]); const tokens = await loadGoogleGrantTokens(binding, requested, scope(gate, group, binding, "load"));
        if (actor.kind === "sync_worker") assertGmailSyncWorkerCapability(actor.workerCapability, { groupEpoch: group.epoch, bindingRevision: String(tokens.bindingRevision) });
        return { ...tokens, groupEpoch: group.epoch, authorizationFence: fence(document) }; });
    },
    async inspectBinding(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput);
      return locked(async (gate, document) => { coverage(); await authority(actor, "manage", [binding]); await inventory(gate, document);
        const existing = findGroup(document, binding), group: Group = existing || { id: googleGrantRevokeGroupId(binding.identity), principal: binding.identity.principal, epoch: 1, inventoryRevision: 0, state: "active", pendingMutation: null, reconnect: null, localDisconnect: null, youtubeDisconnect: null, bindings: [], resources: [], youtubeResources: [] };
        if (existing?.state === "blocked") fail("GOOGLE_LIFECYCLE_BLOCKED");
        const status = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        return { ...status, groupEpoch: group.epoch, sharedElsewhere: group.bindings.some(row => row.state === "active" && row.binding.tenantId !== binding.tenantId) };
      });
    },
    async mailboxMetadata(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)), resource = group.resources.find(row => row.bindingId === googleGrantBindingId(binding) && row.cacheActivated && !row.purged && !row.policyPurged);
        if (!resource) fail("GOOGLE_LIFECYCLE_BLOCKED"); await authority(actor, "read", [binding]); await verifiedMailbox(gate, group, binding, resource.binding);
        const options = cacheOptions(gate, group, resource, actor, "read");
        const permit = await options.authorize({ actorId: actor.actorId, resource: mailboxResource(resource.binding), bindingRevision: resource.binding.revision, operation: "read", epoch: resource.epoch });
        const status = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        await options.authorize({ actorId: actor.actorId, resource: mailboxResource(resource.binding), bindingRevision: resource.binding.revision, operation: "read", epoch: resource.epoch });
        return { ...status, groupEpoch: group.epoch, epoch: resource.epoch, familyId: resource.familyId, cacheRevision: resource.revision, mailbox: structuredClone(resource.binding), policyRevision: permit.policyRevision };
      });
    },
    async canMailboxOperation(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string, operationInput: "read" | "sync" | "triage") {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput), operation = checked(z.enum(["read", "sync", "triage"]), operationInput);
      try { return await locked(async (gate, document) => {
        const group = active(findGroup(document, binding)), resource = group.resources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding) && row.cacheActivated && !row.purged && !row.policyPurged);
        if (!resource) fail("GOOGLE_LIFECYCLE_BLOCKED"); await authority(actor, "read", [binding]); await verifiedMailbox(gate, group, binding, resource.binding);
        await cacheOptions(gate, group, resource, actor, operation).authorize({ actorId: actor.actorId, resource: mailboxResource(resource.binding), bindingRevision: resource.binding.revision, operation, epoch: resource.epoch }); return true;
      }); } catch (error) { if ((error as { statusCode?: number }).statusCode === 403) return false; throw error; }
    },
    async refresh(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, patchInput: unknown,
      expected: { credentialRevision: number; bindingRevision: number; groupEpoch: number; authorizationFence: GoogleProjectAuthorizationFence }) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), patch = checked(GoogleGrantRefreshTokensSchema, patchInput), fields = checked(z.object({ credentialRevision: integer, bindingRevision: integer, groupEpoch: integer, authorizationFence: fenceSchema }).strict(), expected);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); credentialWritable(document, binding); checkFence(document, fields.authorizationFence); if (group.epoch !== fields.groupEpoch) fail("GOOGLE_LIFECYCLE_CONFLICT"); await authority(actor, "read", [binding]);
        if (actor.kind === "sync_worker") assertGmailSyncWorkerCapability(actor.workerCapability, { groupEpoch: group.epoch, bindingRevision: String(fields.bindingRevision) });
        const prior = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")); if (prior.credentialRevision !== fields.credentialRevision || prior.bindingRevision !== fields.bindingRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        group.pendingMutation = { id: id("txn_"), kind: "refresh" }; group.state = "blocked"; await save(document);
        const result = await refreshGoogleGrantTokens(binding, patch, { ...scope(gate, group, binding, "refresh"), actor: actor.actorId, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision });
        group.pendingMutation = null; group.state = "active"; await save(document); return { ...result, groupEpoch: group.epoch };
      });
    },
    async localDetach(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, expectedBindingRevision: number) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), expected = checked(integer, expectedBindingRevision);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); credentialWritable(document, binding); await authority(actor, "manage", [binding]);
        if (group.resources.some(row => row.bindingId === googleGrantBindingId(binding) && (!row.purged || !row.policyPurged))) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.youtubeResources.some(row => row.bindingId === googleGrantBindingId(binding) && !row.purged)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        const prior = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")); if (prior.bindingRevision !== expected) fail("GOOGLE_LIFECYCLE_CONFLICT");
        retireNativeRegistry(document, group.id, googleGrantBindingId(binding)); group.pendingMutation = { id: id("txn_"), kind: "detach" }; group.state = "blocked"; group.inventoryRevision++; document.projectAuthEpoch++; await save(document);
        const result = await disconnectGoogleGrantBinding(binding, { ...scope(gate, group, binding, "detach"), actor: actor.actorId, expectedBindingRevision: expected });
        const row = group.bindings.find(row => googleGrantBindingId(row.binding) === googleGrantBindingId(binding)); if (row) { row.state = "detached"; row.detachedAt = now(); }
        group.pendingMutation = null; group.state = "active"; await save(document); return result;
      });
    },
    async disconnectMailbox(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, expectedBindingRevision: number) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), expected = checked(integer, expectedBindingRevision);
      return locked(async (gate, document) => {
        const receipt = await completedDetachReceipt(actor, document, binding); if (receipt) return receipt;
        const group = findGroup(document, binding); if (!group) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (group.localDisconnect) return finishLocalDisconnect(gate, document, group, binding, actor);
        active(group); credentialWritable(document, binding); await authority(actor, "manage", [binding]);
        const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")); if (current.state !== "stored" || current.bindingRevision !== expected) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const intent = { id: id("disconnect_"), bindingId: googleGrantBindingId(binding), expectedBindingRevision: expected, resources: group.resources.filter(row => row.bindingId === googleGrantBindingId(binding) && (!row.purged || !row.policyPurged)).map(row => row.familyId) };
        retireNativeRegistry(document, group.id, intent.bindingId); group.localDisconnect = intent; group.pendingMutation = { id: intent.id, kind: "local_disconnect" }; group.state = "blocked"; document.projectAuthEpoch++; await save(document);
        return finishLocalDisconnect(gate, document, group, binding, actor);
      });
    },
    async installReconnect(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, tokensInput: unknown,
      input: { credentialRevision: number; bindingRevision: number; authorizationFence: GoogleProjectAuthorizationFence; newEpoch: string; verifiedMailboxEmail: string;
        authorizationReceipt?: unknown; authorizationAttemptVersion?: number }) {
      const { authorizationReceipt, authorizationAttemptVersion, ...rawFields } = input;
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), tokens = checked(GoogleGrantConnectionTokensSchema, tokensInput),
        fields = checked(z.object({ credentialRevision: integer, bindingRevision: integer, authorizationFence: fenceSchema, newEpoch: opaque, verifiedMailboxEmail: mailboxSchema.shape.mailboxEmail }).strict(), rawFields);
      if (binding.resourceType !== "gmail_mailbox" || !tokens.scopes.includes("https://www.googleapis.com/auth/gmail.readonly")) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      if (fields.credentialRevision < 1 || fields.bindingRevision < 1) fail("GOOGLE_LIFECYCLE_CONFLICT");
      const assertReconnectReceipt = () => {
        if (!binding.identity.authorizationContext) { if (authorizationReceipt !== undefined || authorizationAttemptVersion !== undefined) fail("GOOGLE_LIFECYCLE_INPUT", 400); return; }
        nativeGmailBinding(binding); if (!Number.isSafeInteger(authorizationAttemptVersion) || authorizationAttemptVersion! < 1) fail("GOOGLE_LIFECYCLE_INPUT", 400);
        assertGoogleOAuthAuthorizationReceipt(authorizationReceipt, { actorId: actor.actorId, sessionId: actor.sessionId, tenantId: binding.tenantId, identity: binding.identity, tokens,
          authorizationFence: fields.authorizationFence, connectionRevision: authorizationAttemptVersion!, feature: "gmail-inbox" }, now());
      };
      assertReconnectReceipt();
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); newAuthorizationAllowed(document); credentialWritable(document, binding); checkFence(document, fields.authorizationFence); await authority(actor, "manage", [binding]);
        preserveCredentialScopes(group, binding, tokens.scopes);
        const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (current.credentialRevision !== fields.credentialRevision || current.bindingRevision !== fields.bindingRevision || current.state !== "stored") fail("GOOGLE_LIFECYCLE_CONFLICT");
        const previous = group.resources.find(row => row.bindingId === googleGrantBindingId(binding) && row.cacheActivated && !row.purged);
        if (!previous || previous.policyPurged || previous.binding.mailboxEmail !== fields.verifiedMailboxEmail || previous.epoch === fields.newEpoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const cached = await readGmailMailboxCache(previous.binding, { epoch: previous.epoch }, cacheOptions(gate, group, previous, actor, "read"));
        if (cached.revision !== previous.revision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const currentPolicy = await readGmailMailboxPolicy(policyScope(group, previous), policyOptions(gate, group, previous, "policy_read"));
        if (!currentPolicy.policy || currentPolicy.state !== "active" || currentPolicy.revision !== previous.policyRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const target: Resource = { ...structuredClone(previous), epoch: fields.newEpoch, binding: { ...previous.binding, revision: String(fields.bindingRevision + 1) } };
        const replacement = validateGmailMailboxAccessPolicy({ ...currentPolicy.policy, bindingRevision: target.binding.revision, epoch: target.epoch, revision: currentPolicy.policy.revision + 1 });
        assertReconnectReceipt();
        const intent = { id: id("reconnect_"), phase: "vault" as const, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision, previous: structuredClone(previous), target, policy: replacement };
        const beforeFingerprint = await leafFingerprint(googleGrantDocumentPath(binding.identity, vault), 2 * 1024 * 1024);
        group.reconnect = intent; group.pendingMutation = { id: intent.id, kind: "reconnect", familyId: previous.familyId }; group.state = "blocked"; await save(document);
        try {
          await authority(actor, "manage", [binding]); await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...scope(gate, group, binding, "connect"), actor: actor.actorId, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision });
          return await finishReconnect(gate, document, group, binding, actor);
        } catch (error) {
          if (group.reconnect?.phase === "vault" && await leafFingerprint(googleGrantDocumentPath(binding.identity, vault), 2 * 1024 * 1024) === beforeFingerprint) {
            group.reconnect = null; group.pendingMutation = null; group.state = "active"; await save(document);
          }
          throw error;
        }
      });
    },
    async resumeReconnect(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput); return locked((gate, document) => { const group = findGroup(document, binding); if (!group) fail("GOOGLE_LIFECYCLE_CONFLICT"); return finishReconnect(gate, document, group, binding, actor); });
    },
    /** Policy must be prepared from fresh manager/member evidence by the server access evaluator. */
    async prepareMailboxPolicy(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, mailboxInput: GmailInboxBinding,
      input: { epoch: string; expectedRevision: number; expectedBinding: GmailInboxBinding | null; expectedEpoch: string | null; policy: GmailMailboxAccessPolicy }) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), mailboxBinding = checked(mailboxSchema, mailboxInput), fields = checked(z.object({ epoch: opaque, expectedRevision: integer, expectedBinding: mailboxSchema.nullable(), expectedEpoch: opaque.nullable(), policy: z.unknown() }).strict(), input), policy = validateGmailMailboxAccessPolicy(fields.policy);
      if (binding.resourceType !== "gmail_mailbox" || mailboxBinding.tenantId !== binding.tenantId || mailboxBinding.principalId !== binding.identity.principal.subject) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); await authority(actor, "manage", [binding]); await verifiedMailbox(gate, group, binding, mailboxBinding); if (!mailbox?.policyRoot) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const familyId = gmailMailboxFamilyId(mailboxResource(mailboxBinding)), prior = group.resources.find(row => row.familyId === familyId), previousResource = prior ? structuredClone(prior) : null;
        if (document.projectRepairRequired && (!prior || prior.purged || !prior.cacheActivated)) newAuthorizationAllowed(document);
        if (prior && !prior.policyPurged && (prior.epoch !== fields.epoch || JSON.stringify(prior.binding) !== JSON.stringify(mailboxBinding))) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const same = prior && prior.epoch === fields.epoch && JSON.stringify(prior.binding) === JSON.stringify(mailboxBinding);
        const resource: Resource = same ? prior : { familyId, bindingId: googleGrantBindingId(binding), kind: "gmail-cache", binding: mailboxBinding, epoch: fields.epoch,
          revision: prior?.revision || 0, purged: false, cacheActivated: false, policyRevision: fields.expectedRevision, policyPurged: false };
        const storeOptions = policyOptions(gate, group, resource, "policy_write"), scope = policyScope(group, resource), leafPath = gmailMailboxPolicyDocumentPath(scope, storeOptions), beforeFingerprint = await leafFingerprint(leafPath, 128 * 1024);
        if (!same) { if (prior) group.resources[group.resources.indexOf(prior)] = resource; else group.resources.push(resource); }
        group.pendingMutation = { id: id("txn_"), kind: "policy", familyId, beforeRevision: fields.expectedRevision, beforeFingerprint, previousResource }; group.state = "blocked"; group.inventoryRevision++; await save(document);
        try {
          const result = await writeGmailMailboxPolicy(scope, { expectedRevision: fields.expectedRevision, expectedBinding: fields.expectedBinding, expectedEpoch: fields.expectedEpoch, policy }, storeOptions);
          resource.policyRevision = result.revision; resource.policyPurged = false; group.pendingMutation = null; group.state = "active"; await save(document); return { ...result, familyId };
        } catch (error) {
          if (await leafFingerprint(leafPath, 128 * 1024) === beforeFingerprint) { const index = group.resources.findIndex(row => row.familyId === familyId); if (previousResource) group.resources[index] = previousResource; else group.resources.splice(index, 1); group.pendingMutation = null; group.state = "active"; await save(document); }
          throw error;
        }
      });
    },
    /** Complete/recover a server-verified initial native install after vault CAS.
     * No OAuth code/token is needed or replayed. Existing newer leaves are never overwritten. */
    async completeNativeInstall(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, mailboxInput: GmailInboxBinding,
      input: { epoch: string; expectedCredentialRevision: number; expectedBindingRevision: number; policy: GmailMailboxAccessPolicy }) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), box = checked(mailboxSchema, mailboxInput),
        fields = checked(z.object({ epoch: opaque, expectedCredentialRevision: integer, expectedBindingRevision: integer, policy: z.unknown() }).strict(), input), policy = validateGmailMailboxAccessPolicy(fields.policy);
      if (box.connectionId !== googleGrantBindingId(binding) || box.tenantId !== binding.tenantId || box.principalId !== binding.identity.principal.subject || box.revision !== String(fields.expectedBindingRevision + 1)) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        newAuthorizationAllowed(document); const group = findGroup(document, binding); if (!group || group.reconnect || group.localDisconnect || group.state === "revoked" || document.operations.some(operation => operation.groupId === group.id && !operation.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        await authority(actor, "manage", [binding]);
        const grant = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (group.pendingMutation?.kind === "connect" && group.pendingMutation.bindingId === googleGrantBindingId(binding) && grant.state === "not_connected"
          && grant.credentialRevision === fields.expectedCredentialRevision && grant.bindingRevision === fields.expectedBindingRevision) {
          rollbackUnstoredConnection(document, group, binding, grant.bindingRevision);
          await save(document);
          return { installed: false as const, requiresFreshAuthorization: true as const };
        }
        if (grant.state !== "stored" || grant.credentialRevision !== fields.expectedCredentialRevision + 1 || grant.bindingRevision !== fields.expectedBindingRevision + 1 || !grant.availableCapabilities.includes("gmail.readonly")) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const familyId = gmailMailboxFamilyId(mailboxResource(box)), old = group.resources.find(row => row.familyId === familyId);
        if (old?.cacheActivated && !old.purged && old.epoch === fields.epoch && JSON.stringify(old.binding) === JSON.stringify(box) && !group.pendingMutation) return { installed: true, cacheRevision: old.revision, policyRevision: old.policyRevision, epoch: old.epoch, groupEpoch: group.epoch, mailbox: structuredClone(old.binding) };
        if (group.pendingMutation && !["connect", "native_install"].includes(group.pendingMutation.kind)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        const resuming = group.pendingMutation?.kind === "native_install";
        const previous = resuming ? group.pendingMutation?.previousResource || null : old ? structuredClone(old) : null;
        if (!resuming && previous && (!previous.purged || !previous.policyPurged)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const target: Resource = resuming && old ? old : { familyId, bindingId: googleGrantBindingId(binding), kind: "gmail-cache", binding: box, epoch: fields.epoch,
          revision: previous?.revision || 0, purged: false, cacheActivated: false, policyRevision: previous?.policyRevision || 0, policyPurged: false };
        if (target.epoch !== fields.epoch || JSON.stringify(target.binding) !== JSON.stringify(box)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (!resuming) { if (old) group.resources[group.resources.indexOf(old)] = target; else group.resources.push(target); group.pendingMutation = { id: id("install_"), kind: "native_install", familyId, previousResource: previous }; group.state = "blocked"; group.inventoryRevision++; await save(document); }
        const baselinePolicy = previous?.policyRevision || 0;
        try {
          await authority(actor, "manage", [binding]); const written = await writeGmailMailboxPolicy(policyScope(group, target), { expectedRevision: baselinePolicy, expectedBinding: previous?.binding || null, expectedEpoch: previous?.epoch || null, policy }, policyOptions(gate, group, target, "policy_write")); target.policyRevision = written.revision;
        } catch (error) {
          if (!["GMAIL_POLICY_CONFLICT", "GMAIL_POLICY_STALE_BINDING"].includes(String((error as { code?: string }).code))) throw error;
          const current = await readGmailMailboxPolicy(policyScope(group, target), policyOptions(gate, group, target, "policy_read"));
          if (current.state !== "active" || current.revision !== baselinePolicy + 1 || JSON.stringify(current.policy) !== JSON.stringify(policy)) fail("GOOGLE_LIFECYCLE_CONFLICT"); target.policyRevision = current.revision;
        }
        await save(document);
        const baselineCache = previous?.revision || 0;
        try { const written = await activateGmailMailboxEpoch(box, { expectedRevision: baselineCache, expectedEpoch: previous?.epoch || null, newEpoch: fields.epoch }, cacheOptions(gate, group, target, actor, "activate_epoch")); target.revision = written.revision; }
        catch (error) {
          if (!["GMAIL_CACHE_CONFLICT", "GMAIL_CACHE_EPOCH_CONFLICT", "GMAIL_CACHE_NEW_BINDING_REQUIRED"].includes(String((error as { code?: string }).code))) throw error;
          const current = await readGmailMailboxCache(box, { epoch: fields.epoch }, cacheOptions(gate, group, target, actor, "read")); if (current.revision !== baselineCache + 1) fail("GOOGLE_LIFECYCLE_CONFLICT"); target.revision = current.revision;
        }
        target.cacheActivated = true; target.purged = false; target.policyPurged = false; group.pendingMutation = null; group.state = "active"; await save(document);
        return { installed: true, cacheRevision: target.revision, policyRevision: target.policyRevision, epoch: target.epoch, groupEpoch: group.epoch, mailbox: structuredClone(box) };
      });
    },
    async activateMailbox(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, mailboxInput: GmailInboxBinding,
      activation: { expectedRevision: number; expectedEpoch: string | null; newEpoch: string }) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), mailboxBinding = checked(mailboxSchema, mailboxInput), fields = checked(z.object({ expectedRevision: integer, expectedEpoch: opaque.nullable(), newEpoch: opaque }).strict(), activation);
      if (binding.resourceType !== "gmail_mailbox" || mailboxBinding.tenantId !== binding.tenantId || mailboxBinding.principalId !== binding.identity.principal.subject) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        newAuthorizationAllowed(document);
        const group = active(findGroup(document, binding)); await authority(actor, "manage", [binding]); await verifiedMailbox(gate, group, binding, mailboxBinding); if (!mailbox) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const familyId = gmailMailboxFamilyId(mailboxResource(mailboxBinding)), resource = group.resources.find(row => row.familyId === familyId);
        if (!resource || resource.cacheActivated || resource.policyPurged || !resource.policyRevision || resource.epoch !== fields.newEpoch || JSON.stringify(resource.binding) !== JSON.stringify(mailboxBinding)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const options = cacheOptions(gate, group, resource, actor, "activate_epoch");
        await options.authorize({ actorId: actor.actorId, resource: mailboxResource(resource.binding), bindingRevision: resource.binding.revision, operation: "activate_epoch", epoch: resource.epoch });
        const beforeFingerprint = await cacheFingerprint(familyId);
        group.pendingMutation = { id: id("txn_"), kind: "cache", familyId, beforeRevision: fields.expectedRevision, beforeFingerprint }; group.state = "blocked"; group.inventoryRevision++; await save(document);
        try { const result = await activateGmailMailboxEpoch(mailboxBinding, fields, options); resource.revision = result.revision; resource.cacheActivated = true;
          group.pendingMutation = null; group.state = "active"; await save(document); return result;
        } catch (error) { if (await cacheFingerprint(familyId) === beforeFingerprint) { group.pendingMutation = null; group.state = "active"; await save(document); } throw error; }
      });
    },
    readMailbox: (actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string) => managedMailbox(actor, binding, familyId, "read", false, (resource, options) => readGmailMailboxCache(resource.binding, { epoch: resource.epoch }, options)),
    readMailboxStage: (actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string) => managedMailbox(actor, binding, familyId, "sync", false, (resource, options) => readGmailMailboxSyncStage(resource.binding, { epoch: resource.epoch }, options)),
    stageMailbox(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof stageGmailMailboxBatch>[1], "epoch">) { const fields = structuredClone(input); return managedMailbox(actor, binding, familyId, "sync", true, (resource, options) => stageGmailMailboxBatch(resource.binding, { ...fields, epoch: resource.epoch }, options)); },
    commitMailbox(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof commitGmailMailboxStage>[1], "epoch">) { const fields = structuredClone(input); return managedMailbox(actor, binding, familyId, "sync", true, (resource, options) => commitGmailMailboxStage(resource.binding, { ...fields, epoch: resource.epoch }, options)); },
    patchMailboxTriage(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof patchGmailMailboxTriage>[1], "epoch">) { const fields = structuredClone(input); return managedMailbox(actor, binding, familyId, "triage", true, (resource, options) => patchGmailMailboxTriage(resource.binding, { ...fields, epoch: resource.epoch }, options)); },
    abandonMailboxStage(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof abandonGmailMailboxStage>[1], "epoch">) { const fields = structuredClone(input); return managedMailbox(actor, binding, familyId, "sync", true, (resource, options) => abandonGmailMailboxStage(resource.binding, { ...fields, epoch: resource.epoch }, options)); },
    async recoverMailboxMutation(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput);
      return locked(async (gate, document) => {
        const group = findGroup(document, binding), pending = group?.pendingMutation, resource = group?.resources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding));
        if (!group || group.state !== "blocked" || !pending || pending.kind !== "cache" || pending.familyId !== familyId || pending.beforeRevision === undefined || pending.beforeFingerprint === undefined || !resource) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        await authority(actor, "manage", [binding]); await verifiedMailbox(gate, group, binding, resource.binding);
        if (await cacheFingerprint(familyId) !== pending.beforeFingerprint) {
          const current = await readGmailMailboxCache(resource.binding, { epoch: resource.epoch }, cacheOptions(gate, group, resource, actor, "read"));
          if (current.revision !== pending.beforeRevision + 1) fail("GOOGLE_LIFECYCLE_CONFLICT"); resource.revision = current.revision; resource.cacheActivated = true;
        }
        group.pendingMutation = null; group.state = "active"; await save(document); return { recovered: true, revision: resource.revision };
      });
    },
    async recoverMailboxPolicyMutation(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput);
      return locked(async (gate, document) => {
        const group = findGroup(document, binding), pending = group?.pendingMutation, resource = group?.resources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding));
        if (!group || group.state !== "blocked" || pending?.kind !== "policy" || pending.familyId !== familyId || pending.beforeRevision === undefined || pending.beforeFingerprint === undefined || !resource || document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", [binding]); await verifiedMailbox(gate, group, binding, resource.binding);
        const options = policyOptions(gate, group, resource, "policy_read"), scope = policyScope(group, resource), path = gmailMailboxPolicyDocumentPath(scope, options);
        if (await leafFingerprint(path, 128 * 1024) === pending.beforeFingerprint) { const index = group.resources.indexOf(resource); if (pending.previousResource) group.resources[index] = pending.previousResource; else group.resources.splice(index, 1); }
        else { const current = await readGmailMailboxPolicy(scope, options); if (current.state !== "active" || current.revision !== pending.beforeRevision + 1) fail("GOOGLE_LIFECYCLE_CONFLICT"); resource.policyRevision = current.revision; resource.policyPurged = false; }
        group.pendingMutation = null; group.state = "active"; await save(document); return { recovered: true };
      });
    },
    /** Trusted recovery transport access only. Routes never serialize this value.
     * A crashed accepted install can re-prove its channel outside the gate without
     * repeating an authorization-code exchange or opening general blocked reads. */
    async loadYouTubeVerificationGrant(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput);
      if (binding.resourceType !== "youtube_channel") fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        const group = findGroup(document, binding); if (!group || group.state === "revoked" || (group.state !== "active" && !group.pendingMutation)
          || document.operations.some(operation => operation.groupId === group?.id && !operation.complete) || (group.pendingMutation
          && !((group.pendingMutation.kind === "connect" && group.pendingMutation.bindingId === googleGrantBindingId(binding))
            || (group.pendingMutation.kind === "youtube_install" && group.youtubeResources.some(row => row.familyId === group.pendingMutation?.familyId && row.bindingId === googleGrantBindingId(binding)))))) fail("GOOGLE_LIFECYCLE_BLOCKED");
        await authority(actor, "manage", [binding]);
        const tokens = await loadGoogleGrantTokens(binding, "youtube.readonly", scope(gate, group, binding, "load"));
        await authority(actor, "manage", [binding]); return { ...tokens, identity: structuredClone(binding.identity), groupEpoch: group.epoch, authorizationFence: fence(document) };
      });
    },
    async completeYouTubeInstall(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, boxInput: YouTubeWorkspaceBinding,
      input: { epoch: string; expectedCredentialRevision: number; expectedBindingRevision: number; channelProof: VerifiedNativeYouTubeChannel }) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), box = checked(YouTubeWorkspaceBindingSchema, boxInput), { channelProof, ...rest } = input;
      const fields = checked(z.object({ epoch: opaque, expectedCredentialRevision: integer, expectedBindingRevision: integer }).strict(), rest);
      nativeYouTubeBinding(binding);
      if (binding.resourceType !== "youtube_channel" || box.tenantId !== binding.tenantId || box.channelId !== binding.resourceId || box.principalId !== binding.identity.principal.subject
        || box.connectionId !== googleGrantBindingId(binding)) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        newAuthorizationAllowed(document); const group = findGroup(document, binding); if (!group || !youtube || group.state === "revoked" || document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        await authority(actor, "manage", [binding]);
        const status = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (group.pendingMutation?.kind === "connect" && group.pendingMutation.bindingId === googleGrantBindingId(binding) && status.state === "not_connected"
          && status.credentialRevision === fields.expectedCredentialRevision && status.bindingRevision === fields.expectedBindingRevision) {
          rollbackUnstoredConnection(document, group, binding, status.bindingRevision); await save(document); return { installed: false as const, requiresFreshAuthorization: true as const };
        }
        if (status.state !== "stored" || status.credentialRevision !== fields.expectedCredentialRevision + 1 || status.bindingRevision !== fields.expectedBindingRevision + 1
          || box.revision !== String(status.bindingRevision)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const tokens = await verifiedYouTube(gate, group, binding, box);
        assertNativeYouTubeChannel(createYouTubeContext({ ...tokens, identity: binding.identity }, { now: nowFn }), channelProof);
        if (channelProof.channelId !== box.channelId) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const familyId = youtubeWorkspaceFamilyId(youtubeResource(box)), existing = group.youtubeResources.find(row => row.familyId === familyId);
        if (existing?.activated && !existing.purged && existing.epoch === fields.epoch && hash(existing.binding) === hash(box) && !group.pendingMutation) {
          exactYouTubeHead(await youtubeHead(gate, group, existing, actor), existing);
          return { installed: true as const, requiresFreshAuthorization: false as const, familyId, cacheRevision: existing.revision, epoch: existing.epoch, groupEpoch: group.epoch, youtube: structuredClone(existing.binding) };
        }
        if (group.pendingMutation && !(group.pendingMutation.kind === "connect" && group.pendingMutation.bindingId === googleGrantBindingId(binding))
          && !(group.pendingMutation.kind === "youtube_install" && group.pendingMutation.familyId === familyId)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        const resuming = group.pendingMutation?.kind === "youtube_install", previous = resuming ? group.pendingMutation?.previousYouTubeResource || null : existing ? structuredClone(existing) : null;
        if (!resuming && existing && !existing.purged) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const target: YouTubeResource = resuming ? existing! : { familyId, bindingId: googleGrantBindingId(binding), binding: box, epoch: fields.epoch, revision: existing?.revision || 0, activated: false, purged: false, nextExpiryAt: 0 };
        if (!target || target.epoch !== fields.epoch || hash(target.binding) !== hash(box)) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const beforeFingerprint = resuming ? group.pendingMutation!.beforeFingerprint! : await youtubeFingerprint(target), beforeRevision = resuming ? group.pendingMutation!.beforeRevision! : target.revision;
        if (!resuming) {
          if (group.youtubeResources.length >= 128 && !existing) fail("GOOGLE_LIFECYCLE_CAPACITY");
          if (existing) group.youtubeResources[group.youtubeResources.indexOf(existing)] = target; else group.youtubeResources.push(target);
          group.pendingMutation = { id: id("yinstall_"), kind: "youtube_install", familyId, beforeRevision, beforeFingerprint, previousYouTubeResource: previous };
          group.state = "blocked"; group.inventoryRevision++; await save(document);
        }
        try {
          const head = await youtubeHead(gate, group, target, actor);
          if (head.state === "active") exactYouTubeHead(head, target, beforeRevision + 1);
          else {
            if (head.revision !== beforeRevision || !["missing", "purged"].includes(head.state)) fail("GOOGLE_LIFECYCLE_CONFLICT");
            await activateYouTubeWorkspaceCache(box, { epoch: target.epoch, expectedRevision: beforeRevision }, youtubeOptions(gate, group, target, actor, "activate"));
          }
          const installed = await youtubeHead(gate, group, target, actor); exactYouTubeHead(installed, target, beforeRevision + 1);
          target.revision = installed.revision; target.activated = true; target.purged = false; group.pendingMutation = null; group.state = "active"; await save(document);
          return { installed: true as const, requiresFreshAuthorization: false as const, familyId, cacheRevision: target.revision, epoch: target.epoch, groupEpoch: group.epoch, youtube: structuredClone(target.binding) };
        } catch (error) {
          if (await youtubeFingerprint(target) === beforeFingerprint) { const index = group.youtubeResources.indexOf(target); if (previous) group.youtubeResources[index] = previous; else group.youtubeResources.splice(index, 1); group.pendingMutation = null; group.state = "active"; await save(document); }
          throw error;
        }
      });
    },
    async youtubeMetadata(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)), resource = group.youtubeResources.find(row => row.bindingId === googleGrantBindingId(binding) && row.activated && !row.purged);
        if (!resource) fail("GOOGLE_LIFECYCLE_BLOCKED"); await authority(actor, "read", [binding]); await verifiedYouTube(gate, group, binding, resource.binding);
        const status = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")), cached = await readYouTubeWorkspaceMetadata(resource.binding, resource.epoch, youtubeOptions(gate, group, resource, actor, "read"));
        if (cached.revision !== resource.revision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        return { ...status, groupEpoch: group.epoch, epoch: resource.epoch, familyId: resource.familyId, cacheRevision: resource.revision, youtube: structuredClone(resource.binding), profile: cached.profile,
          commentsCoverage: cached.commentsCoverage, analyticsCoverage: cached.analyticsCoverage, commentCount: cached.commentCount, stagePending: cached.stagePending, stagedItems: cached.stagedItems };
      });
    },
    readYouTube: (actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string) => managedYouTube(actor, binding, familyId, "read", false, null,
      (resource, options) => readYouTubeWorkspaceCache(resource.binding, resource.epoch, options)),
    readYouTubeStage: (actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string) => managedYouTube(actor, binding, familyId, "sync", false, null,
      (resource, options) => readYouTubeWorkspaceStage(resource.binding, resource.epoch, options)),
    stageYouTubeComments(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof stageYouTubeWorkspaceComments>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "sync", true, fields.expectedRevision, (resource, options) => stageYouTubeWorkspaceComments(resource.binding, { ...fields, epoch: resource.epoch }, options));
    },
    commitYouTubeComments(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof commitYouTubeWorkspaceComments>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "sync", true, fields.expectedRevision, (resource, options) => commitYouTubeWorkspaceComments(resource.binding, { ...fields, epoch: resource.epoch }, options));
    },
    writeYouTubeAnalytics(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof writeYouTubeWorkspaceAnalytics>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "sync", true, fields.expectedRevision, (resource, options) => writeYouTubeWorkspaceAnalytics(resource.binding, { ...fields, epoch: resource.epoch }, options), true);
    },
    updateYouTubeProfile(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof updateYouTubeWorkspaceProfile>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "sync", true, fields.expectedRevision, (resource, options) => updateYouTubeWorkspaceProfile(resource.binding, { ...fields, epoch: resource.epoch }, options));
    },
    patchYouTubeTriage(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof patchYouTubeWorkspaceTriage>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "triage", true, fields.expectedRevision, (resource, options) => patchYouTubeWorkspaceTriage(resource.binding, { ...fields, epoch: resource.epoch }, options));
    },
    abandonYouTubeStage(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: Omit<Parameters<typeof abandonYouTubeWorkspaceStage>[1], "epoch">) {
      const fields = structuredClone(input); return managedYouTube(actor, binding, familyId, "sync", true, fields.expectedRevision, (resource, options) => abandonYouTubeWorkspaceStage(resource.binding, { ...fields, epoch: resource.epoch }, options));
    },
    expireYouTubeData(actor: GoogleLifecycleActor, binding: GoogleGrantBinding, familyId: string, input: { expectedRevision: number }) {
      const fields = checked(z.object({ expectedRevision: integer }).strict(), input); return managedYouTube(actor, binding, familyId, "expire", true, fields.expectedRevision,
        (resource, options) => expireYouTubeWorkspaceData(resource.binding, { epoch: resource.epoch, expectedRevision: fields.expectedRevision }, options));
    },
    async recoverYouTubeMutation(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, familyIdInput: string) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), familyId = checked(youtubeResourceSchema.shape.familyId, familyIdInput);
      return locked(async (gate, document) => { const group = findGroup(document, binding), resource = group?.youtubeResources.find(row => row.familyId === familyId && row.bindingId === googleGrantBindingId(binding));
        if (!group || !resource) fail("GOOGLE_LIFECYCLE_BLOCKED"); await authority(actor, "manage", [binding]); return recoverYouTubeLeaf(gate, document, group, resource, actor); });
    },
    async disconnectYouTube(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, expectedBindingRevision: number) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput), expected = checked(integer, expectedBindingRevision);
      if (binding.resourceType !== "youtube_channel") fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        const receipt = await completedDetachReceipt(actor, document, binding); if (receipt) return receipt;
        const group = findGroup(document, binding); if (!group || !youtube) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.youtubeDisconnect) return finishYouTubeDisconnect(gate, document, group, binding, actor);
        active(group); credentialWritable(document, binding); await authority(actor, "manage", [binding]); const status = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (status.state !== "stored" || status.bindingRevision !== expected) fail("GOOGLE_LIFECYCLE_CONFLICT");
        const intent = { id: id("ydisconnect_"), bindingId: googleGrantBindingId(binding), expectedBindingRevision: expected, resources: group.youtubeResources.filter(row => row.bindingId === googleGrantBindingId(binding) && !row.purged).map(row => row.familyId) };
        retireNativeRegistry(document, group.id, intent.bindingId); group.youtubeDisconnect = intent; group.pendingMutation = { id: intent.id, kind: "youtube_disconnect", bindingId: intent.bindingId }; group.state = "blocked"; document.projectAuthEpoch++; await save(document);
        return finishYouTubeDisconnect(gate, document, group, binding, actor);
      });
    },
    async resumeYouTubeDisconnect(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding) {
      const actor = humanActor(actorInput), binding = exactBinding(bindingInput);
      return locked(async (gate, document) => { const receipt = await completedDetachReceipt(actor, document, binding); if (receipt) return receipt; const group = findGroup(document, binding); if (!group) fail("GOOGLE_LIFECYCLE_BLOCKED"); return finishYouTubeDisconnect(gate, document, group, binding, actor); });
    },
    /** Internal bounded product-data maintenance. No serialized actor, human JWT,
     * provider call, token load, or API content is accepted/returned. Its private
     * leaf permit admits only expiry and authenticated recovery metadata. */
    async expireYouTubeDataBatch(input: { limit?: number; budgetMs?: number } = {}) {
      const fields = checked(z.object({ limit: z.number().int().min(1).max(20).default(1), budgetMs: z.number().int().min(1).max(5000).default(5000) }).strict(), input), started = performance.now();
      return locked(async (gate, document) => {
        const refs = document.groups.flatMap(group => group.youtubeResources.filter(resource => resource.activated && !resource.purged).map(resource => ({ group, resource }))).sort((a, b) => (a.group.id + a.resource.familyId).localeCompare(b.group.id + b.resource.familyId));
        if (!refs.length) return { visited: 0, expired: 0, remaining: 0, unavailable: 0 };
        let visited = 0, expired = 0, unavailable = 0, cursor = document.youtubeMaintenanceCursor % refs.length;
        while (visited < Math.min(fields.limit, refs.length) && performance.now() - started < fields.budgetMs) {
          const { group, resource } = refs[cursor]; cursor = (cursor + 1) % refs.length; visited++;
          // Persist progress before leaf work, so a corrupt/busy early family
          // cannot starve later tenants on every worker invocation/restart.
          document.youtubeMaintenanceCursor = cursor; await save(document);
          try {
          if (group.pendingMutation?.kind === "youtube_cache" && group.pendingMutation.familyId === resource.familyId) await recoverYouTubeLeaf(gate, document, group, resource, null);
          if (group.state !== "active" || group.pendingMutation || resource.nextExpiryAt > now()) continue;
          exactYouTubeHead(await youtubeHead(gate, group, resource, null), resource);
          const beforeFingerprint = await youtubeFingerprint(resource), beforeRevision = resource.revision;
          group.pendingMutation = { id: id("yexpire_"), kind: "youtube_cache", familyId: resource.familyId, beforeRevision, beforeFingerprint, youtubeOperation: "expire" }; group.state = "blocked"; await save(document);
          try { const result = await expireYouTubeWorkspaceData(resource.binding, { epoch: resource.epoch, expectedRevision: beforeRevision }, youtubeOptions(gate, group, resource, null, "expire"));
            const head = await youtubeHead(gate, group, resource, null); exactYouTubeHead(head, resource, beforeRevision + 1); resource.revision = head.revision; resource.nextExpiryAt = now() + 3600_000; group.pendingMutation = null; group.state = "active"; expired += result.removed; await save(document);
          } catch (error) { if (await youtubeFingerprint(resource) === beforeFingerprint) { group.pendingMutation = null; group.state = "active"; await save(document); } throw error; }
          } catch { unavailable++; }
        }
        return { visited, expired, remaining: Math.max(0, refs.length - visited), unavailable };
      });
    },
    async previewRevocation(actorInput: GoogleLifecycleActor, identityInput: GoogleGrantIdentity) {
      const actor = humanActor(actorInput), identity = checked(GoogleGrantIdentitySchema, identityInput); if (identity.projectId !== registry.projectId || !registry.clientIds.includes(identity.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      return locked(async (gate, document) => {
        coverage(); await inventory(gate, document); const group = document.groups.find(row => row.id === googleGrantRevokeGroupId(identity)); if (!group) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding), nativeTenants(document, group)); if (group.pendingMutation && ["cache", "policy", "reconnect", "local_disconnect", "native_install", "youtube_cache", "youtube_install", "youtube_disconnect"].includes(group.pendingMutation.kind)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.resources.some(row => row.kind === "gmail-cache" && !mailbox?.policyRoot)) fail("GOOGLE_LIFECYCLE_COVERAGE");
        document.previews = document.previews.filter(row => row.expiresAt > now()); if (document.previews.length >= 20) fail("GOOGLE_LIFECYCLE_CAPACITY");
        const preview = { id: id("preview_"), groupId: group.id, groupEpoch: group.epoch, inventoryRevision: group.inventoryRevision, projectAuthEpoch: document.projectAuthEpoch,
          registryRevision: document.registry.revision, impactDigest: impact(group), actorId: actor.actorId, sessionHash: hash(actor.sessionId), expiresAt: now() + 300_000 };
        const nativeEntries = document.nativeRegistry.entries.filter(row => row.groupId === group.id);
        document.previews.push(preview); await save(document); return { previewId: preview.id, ...fence(document), groupEpoch: group.epoch, inventoryRevision: group.inventoryRevision,
          impactDigest: preview.impactDigest, affected: group.bindings.map(row => ({ tenantId: row.binding.tenantId, credentialId: googleGrantCredentialId(row.binding.identity), bindingId: googleGrantBindingId(row.binding), state: row.state })),
          resourceFamilies: group.resources.length + group.youtubeResources.length, nativeRegistryInstances: nativeEntries.length,
          nativeRegistryWorkspaces: [...new Set(nativeEntries.map(row => row.instance.tenantId))].map(tenantId => ({ tenantId, components: nativeEntries.filter(row => row.instance.tenantId === tenantId).length })),
          impactComplete: true, expiresAt: preview.expiresAt };
      });
    },
    async beginRevocation(actorInput: GoogleLifecycleActor, input: { previewId: string; impactDigest: string; idempotencyKey: string }) {
      const actor = humanActor(actorInput), fields = checked(z.object({ previewId: label, impactDigest: z.string().regex(/^[a-f0-9]{64}$/u), idempotencyKey: label }).strict(), input);
      return locked(async (gate, document) => {
        coverage(); const prior = document.operations.find(row => row.idempotencyKey === fields.idempotencyKey);
        if (prior) { if (prior.actorId !== actor.actorId || prior.impactDigest !== fields.impactDigest) fail("GOOGLE_LIFECYCLE_CONFLICT"); const group = document.groups.find(row => row.id === prior.groupId)!; await authority(actor, "manage", group.bindings.map(row => row.binding), operationTenants(prior, group)); return operationReceipt(prior); }
        const preview = document.previews.find(row => row.id === fields.previewId), group = preview && document.groups.find(row => row.id === preview.groupId);
        if (!preview || !group || preview.actorId !== actor.actorId || preview.sessionHash !== hash(actor.sessionId) || preview.expiresAt <= now() || preview.impactDigest !== fields.impactDigest
          || preview.impactDigest !== impact(group) || preview.inventoryRevision !== group.inventoryRevision || preview.groupEpoch !== group.epoch || preview.projectAuthEpoch !== document.projectAuthEpoch || preview.registryRevision !== document.registry.revision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await inventory(gate, document); await authority(actor, "manage", group.bindings.map(row => row.binding), nativeTenants(document, group)); if (document.operations.some(row => row.groupId === group.id && !row.complete)
          || document.retirements.some(row => row.groupId === group.id && !row.vaultDone)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.pendingMutation && ["cache", "policy", "reconnect", "local_disconnect", "native_install", "youtube_cache", "youtube_install", "youtube_disconnect"].includes(group.pendingMutation.kind)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        let escrowToken: string | null = null;
        for (const row of group.bindings.filter(row => row.state === "active")) {
          try { const value = await loadGoogleGrantRevocationToken(row.binding, scope(gate, group, row.binding, "purge")); if (value) { escrowToken = value.token; break; } }
          catch (error) { if ((error as { code?: string }).code !== "GOOGLE_GRANT_NOT_AUTHORIZED") throw error; }
        }
        if (!escrowToken) fail("GOOGLE_LIFECYCLE_COVERAGE");
        retireNativeRegistry(document, group.id); group.epoch++; group.state = "blocked"; document.projectAuthEpoch++;
        const operation: Operation = { id: id("revoke_"), groupId: group.id, groupEpoch: group.epoch, actorId: actor.actorId, idempotencyKey: fields.idempotencyKey, impactDigest: fields.impactDigest,
          createdAt: now(), deadlineAt: now() + 900_000, remote: "pending", attemptId: null, attemptDeadlineAt: 0, attempts: 0, escrowToken, authorityTenantIds: nativeTenants(document, group),
          bindings: group.bindings.map(row => ({ id: googleGrantBindingId(row.binding), done: false })), resources: group.resources.map(row => ({ id: row.familyId, done: row.purged && row.policyPurged })), youtubeResources: group.youtubeResources.map(row => ({ id: row.familyId, done: row.purged })), localComplete: false, complete: false };
        if (document.operations.length >= 64) fail("GOOGLE_LIFECYCLE_CAPACITY"); document.operations.push(operation); await save(document); return operationReceipt(operation);
      });
    },
    async purgeRevocationBatch(actorInput: GoogleLifecycleActor, operationIdInput: string, limitInput = 10) {
      const actor = humanActor(actorInput), operationId = checked(label, operationIdInput), limit = checked(z.number().int().min(1).max(50), limitInput);
      return locked(async (gate, document) => {
        const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group || group.epoch !== operation.groupEpoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding), operationTenants(operation, group)); let remaining = limit;
        for (const row of operation.resources.filter(row => !row.done)) {
          if (remaining <= 0) break; remaining--; const resource = group.resources.find(value => value.familyId === row.id)!;
          const result = await purgeGmailMailboxCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, cacheOptions(gate, group, resource, actor, "purge", operation));
          resource.revision = result.revision; resource.purged = true; resource.cacheActivated = false; await save(document);
          const policy = await purgeGmailMailboxPolicy(policyScope(group, resource), { expectedRevision: resource.policyRevision }, policyOptions(gate, group, resource, "purge"));
          resource.policyRevision = policy.revision; resource.policyPurged = true; row.done = true; await save(document);
        }
        for (const row of operation.youtubeResources.filter(row => !row.done)) {
          if (remaining <= 0) break; remaining--; const resource = group.youtubeResources.find(value => value.familyId === row.id); if (!resource) fail("GOOGLE_LIFECYCLE_COVERAGE");
          const result = await purgeYouTubeWorkspaceCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, youtubeOptions(gate, group, resource, actor, "purge", operation));
          if (result.revision !== resource.revision + 1) fail("GOOGLE_LIFECYCLE_CONFLICT"); resource.revision = result.revision; resource.purged = true; resource.activated = false; row.done = true; await save(document);
        }
        for (const row of operation.bindings.filter(row => !row.done)) {
          if (remaining <= 0) break; remaining--; const managed = group.bindings.find(value => googleGrantBindingId(value.binding) === row.id)!;
          const status = await getGoogleGrantStatus(managed.binding, scope(gate, group, managed.binding, "status"));
          if (status.state === "stored") await disconnectGoogleGrantBinding(managed.binding, { ...scope(gate, group, managed.binding, "detach"), actor: actor.actorId, expectedBindingRevision: status.bindingRevision });
          managed.state = "detached"; managed.detachedAt = now(); row.done = true; await save(document);
        }
        finishIfComplete(document, operation, group); await save(document); return operationReceipt(operation);
      });
    },
    async runRemoteRevocationAttempt(actorInput: GoogleLifecycleActor, operationIdInput: string,
      adapter: (request: { token: string; signal: AbortSignal }) => Promise<"confirmed" | "failed" | "unknown">) {
      const actor = humanActor(actorInput), operationId = checked(label, operationIdInput); if (typeof adapter !== "function") fail("GOOGLE_LIFECYCLE_INPUT", 400);
      const claimed = await locked(async (_gate, document) => {
        const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group || operation.groupEpoch !== group.epoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding), operationTenants(operation, group));
        if (operation.remote === "confirmed") return null;
        if (!operation.escrowToken || operation.attempts >= 3 || operation.deadlineAt <= now()) { operation.remote = "unknown"; operation.escrowToken = null; await save(document); fail("GOOGLE_LIFECYCLE_ATTEMPT"); }
        if (operation.remote === "attempting" && operation.attemptDeadlineAt > now()) fail("GOOGLE_LIFECYCLE_ATTEMPT");
        operation.remote = "attempting"; operation.attempts++; operation.attemptId = id("attempt_"); operation.attemptDeadlineAt = now() + remoteTimeoutMs;
        await save(document); return { attemptId: operation.attemptId, token: operation.escrowToken, groupEpoch: group.epoch };
      });
      if (!claimed) return locked(async (_gate, document) => operationReceipt(document.operations.find(row => row.id === operationId)!));
      const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
      let outcome: "confirmed" | "failed" | "unknown" = "unknown";
      try { outcome = await Promise.race([Promise.resolve().then(() => adapter({ token: claimed.token, signal: controller.signal })), new Promise<"unknown">(resolveTimeout => { timer = setTimeout(() => { controller.abort(); resolveTimeout("unknown"); }, remoteTimeoutMs); })]); if (!["confirmed", "failed", "unknown"].includes(outcome)) outcome = "unknown"; }
      catch { outcome = "unknown"; } finally { if (timer) clearTimeout(timer); }
      return locked(async (_gate, document) => {
        const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId);
        if (!operation || !group || operation.groupEpoch !== claimed.groupEpoch || group.epoch !== claimed.groupEpoch || operation.attemptId !== claimed.attemptId) fail("GOOGLE_LIFECYCLE_CONFLICT");
        operation.remote = outcome; if (outcome === "confirmed" || operation.attempts >= 3 || operation.deadlineAt <= now()) operation.escrowToken = null;
        finishIfComplete(document, operation, group); await save(document); return operationReceipt(operation);
      });
    },
    async operationStatus(actorInput: GoogleLifecycleActor, operationIdInput: string) {
      const actor = humanActor(actorInput), operationId = checked(label, operationIdInput);
      return locked(async (_gate, document) => { const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group) fail("GOOGLE_LIFECYCLE_CONFLICT"); await authority(actor, "manage", group.bindings.map(row => row.binding), operationTenants(operation, group)); return operationReceipt(operation); });
    },
    /** Bounded local privacy maintenance, never provider revocation or mailbox
     * access. Native account/attempt registries remain a separate adapter and
     * activation precondition; this reports indexed stores only. */
    async runGoogleRetirementBatch(input: { limit?: number; budgetMs?: number } = {}) {
      const fields = checked(z.object({ limit: z.number().int().min(1).max(20).default(5), budgetMs: z.number().int().min(1).max(5000).default(5000) }).strict(), input), started = performance.now();
      return locked(async (gate, document) => {
        await inventory(gate, document);
        const tasks: Array<{ key: string; kind: "privacy" | "retirement" | "binding"; id: string; groupId: string }> = [];
        for (const operation of document.operations.filter(row => !row.localComplete)) tasks.push({ key: "privacy:" + operation.id, kind: "privacy", id: operation.id, groupId: operation.groupId });
        for (const row of document.retirements) tasks.push({ key: "retirement:" + row.id, kind: "retirement", id: row.id, groupId: row.groupId });
        for (const group of document.groups) if (!group.pendingMutation && !document.operations.some(row => row.groupId === group.id && !row.localComplete)) for (const row of group.bindings.filter(value => value.state === "detached")) {
          if (!document.retirements.some(value => value.bindingId === googleGrantBindingId(row.binding))) tasks.push({ key: "binding:" + googleGrantBindingId(row.binding), kind: "binding", id: googleGrantBindingId(row.binding), groupId: group.id });
        }
        tasks.sort((a, b) => a.key.localeCompare(b.key)); let visited = 0, unavailable = 0;
        const offset = tasks.length ? document.retirementCursor % tasks.length : 0;
        for (let index = 0; index < Math.min(fields.limit, tasks.length) && performance.now() - started < fields.budgetMs; index++) {
          const task = tasks[(offset + index) % tasks.length]; document.retirementCursor = (offset + index + 1) % tasks.length; await save(document); visited++;
          try {
            if (task.kind === "retirement") { const row = document.retirements.find(value => value.id === task.id); if (row) await retirementStep(gate, document, row); }
            else {
              const group = document.groups.find(row => row.id === task.groupId); if (!group) continue;
              if (task.kind === "privacy") { const operation = document.operations.find(row => row.id === task.id); if (operation) await localPrivacyStep(gate, document, operation, group); }
              else { const managed = group.bindings.find(row => googleGrantBindingId(row.binding) === task.id); if (managed) await planRetirement(gate, document, group, managed); }
            }
          } catch { unavailable++; }
        }
        await finishPrivacyFences(document);
        return { scope: "indexed_google_stores" as const, visited, unavailable, pending: document.retirements.length, projectRepairRequired: Boolean(document.projectRepairRequired), runtimeRegistryCleanupRequired: registryCleanupRequired(document) };
      });
    },
    async retirementStatus(actorInput: GoogleLifecycleActor, retirementIdInput: string) {
      const actor = humanActor(actorInput), retirementId = checked(opaque, retirementIdInput);
      return locked(async (_gate, document) => {
        const pending = document.retirements.find(row => row.id === retirementId), receipt = document.retirementReceipts.find(row => row.id === retirementId && row.expiresAt > now()), tenantId = pending?.tenantId || receipt?.tenantId;
        if (!tenantId) fail("GOOGLE_LIFECYCLE_CONFLICT"); await authority(actor, "manage", [], [tenantId]);
        return { retirementId, state: pending ? "deleting" as const : "indexed_store_retired" as const, expiresAt: pending?.expiresAt || receipt!.expiresAt,
          scope: "indexed_google_stores" as const, runtimeRegistryCleanupRequired: registryCleanupRequired(document) };
      });
    },
    /** Trusted bounded maintenance; schedule before activation. Never reopens a blocked grant. */
    async expireRevocationEscrows() {
      return locked(async (_gate, document) => { let expired = 0; for (const operation of document.operations) {
        if (!operation.complete && operation.deadlineAt <= now() && (operation.escrowToken !== null || operation.remote === "attempting" || operation.remote === "pending")) {
          operation.escrowToken = null; if (operation.remote !== "confirmed") operation.remote = "unknown"; expired++;
        }
      } if (expired) await save(document); return { expired, gatesReopened: 0 }; });
    },
  };
}
