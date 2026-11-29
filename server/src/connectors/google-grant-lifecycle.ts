/** Trusted Google lifecycle coordinator. No HTTP routes or provider requests.
 * Every leaf access holds project -> resource -> leaf gates. Provider adapters run outside gates.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { open, opendir, rename, unlink } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { z } from "zod";
import { GoogleGrantBindingSchema, GoogleGrantIdentitySchema, GoogleGrantConnectionTokensSchema, GoogleGrantRefreshTokensSchema, connectGoogleGrant, disconnectGoogleGrantBinding, getGoogleGrantStatus,
  googleGrantBindingId, googleGrantCredentialId, googleGrantDocumentPath, googleGrantRevokeGroupId, listGoogleGrantInventory,
  closeGoogleGrantInventory, loadGoogleGrantRevocationToken, loadGoogleGrantTokens, refreshGoogleGrantTokens, type GoogleGrantBinding, type GoogleGrantCapability, type GoogleGrantIdentity,
  type GoogleGrantVaultOptions } from "./google-grant-vault.js";
import { withGoogleProjectGate, issueGoogleGrantCapability, assertGoogleGrantCapability, type GoogleProjectGate, type GoogleGrantGateOperation } from "./google-grant-lifecycle-gate.js";
import { activateGmailMailboxEpoch, gmailMailboxFamilyId, purgeGmailMailboxCache, readGmailMailboxCache, readGmailMailboxSyncStage, stageGmailMailboxBatch,
  commitGmailMailboxStage, patchGmailMailboxTriage, abandonGmailMailboxStage, type GmailMailboxOperation, type GmailMailboxAuthorizationRequest,
  type GmailMailboxPermit, type GmailMailboxCacheOptions } from "./gmail-mailbox-cache.js";
import type { GmailInboxBinding } from "./gmail-inbox-reader.js";
import { readGmailMailboxPolicy, writeGmailMailboxPolicy, purgeGmailMailboxPolicy, gmailMailboxPolicyDocumentPath, type GmailMailboxPolicyScope, type GmailMailboxPolicyStoreOptions } from "./gmail-mailbox-policy-store.js";
import { validateGmailMailboxAccessPolicy, type GmailMailboxAccessPolicy } from "./gmail-mailbox-access.js";

const label = z.string().min(1).max(180).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u), integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const actorSchema = z.object({ actorId: label, sessionId: z.string().min(16).max(1024).regex(/^[\x21-\x7e]+$/u) }).strict();
export type GoogleLifecycleActor = z.infer<typeof actorSchema>;
const registrySchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, revision: integer,
  clientIds: z.array(GoogleGrantIdentitySchema.shape.clientId).min(1).max(16).refine(values => new Set(values).size === values.length),
  legacyCoverage: z.enum(["complete-managed", "unknown"]) }).strict();
export type GoogleLifecycleRegistry = z.infer<typeof registrySchema>;
const capabilitySchema = z.enum(["gmail.readonly", "youtube.readonly", "youtube.analytics.readonly"]);
const managedBindingSchema = z.object({ binding: GoogleGrantBindingSchema, capabilities: z.array(capabilitySchema).min(1).max(3), state: z.enum(["active", "detached"]) }).strict();
const mailboxSchema = z.object({ tenantId: tenant, connectionId: z.string().min(1).max(180).regex(/^[^\s\u0000-\u001f\u007f]+$/u),
  principalId: z.string().min(1).max(256).regex(/^[^\s\u0000-\u001f\u007f]+$/u), mailboxEmail: z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u), revision: label }).strict();
const resourceSchema = z.object({ familyId: z.string().regex(/^[a-f0-9]{64}$/u), bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u),
  kind: z.literal("gmail-cache"), binding: mailboxSchema, epoch: opaque, revision: integer, purged: z.boolean(), cacheActivated: z.boolean(), policyRevision: integer, policyPurged: z.boolean() }).strict();
type Resource = z.infer<typeof resourceSchema>;
const groupSchema = z.object({ id: z.string().regex(/^ggr_[a-f0-9]{64}$/u), principal: GoogleGrantIdentitySchema.shape.principal,
  epoch: integer, inventoryRevision: integer, state: z.enum(["active", "blocked", "revoked"]),
  pendingMutation: z.object({ id: label, kind: z.enum(["connect", "refresh", "detach", "cache", "policy"]), familyId: z.string().optional(),
    beforeRevision: integer.optional(), beforeFingerprint: z.string().nullable().optional(), previousResource: resourceSchema.nullable().optional() }).strict().nullable(),
  bindings: z.array(managedBindingSchema).max(128), resources: z.array(resourceSchema).max(128) }).strict();
type Group = z.infer<typeof groupSchema>;
const fenceSchema = z.object({ projectId: GoogleGrantIdentitySchema.shape.projectId, projectAuthEpoch: integer, registryRevision: integer }).strict();
export type GoogleProjectAuthorizationFence = z.infer<typeof fenceSchema>;
const previewSchema = z.object({ id: label, groupId: label, groupEpoch: integer, inventoryRevision: integer, projectAuthEpoch: integer,
  registryRevision: integer, impactDigest: z.string().regex(/^[a-f0-9]{64}$/u), actorId: label, sessionHash: z.string().regex(/^[a-f0-9]{64}$/u), expiresAt: integer }).strict();
const operationSchema = z.object({ id: label, groupId: label, groupEpoch: integer, actorId: label, idempotencyKey: label, impactDigest: z.string(),
  createdAt: integer, deadlineAt: integer, remote: z.enum(["pending", "attempting", "confirmed", "failed", "unknown"]),
  attemptId: label.nullable(), attemptDeadlineAt: integer, attempts: integer, escrowToken: z.string().min(1).max(32768).nullable(),
  bindings: z.array(z.object({ id: label, done: z.boolean() }).strict()).max(128), resources: z.array(z.object({ id: label, done: z.boolean() }).strict()).max(128),
  localComplete: z.boolean(), complete: z.boolean() }).strict();
type Operation = z.infer<typeof operationSchema>;
const documentSchema = z.object({ version: z.literal(1), projectId: GoogleGrantIdentitySchema.shape.projectId, revision: integer,
  registry: registrySchema, projectAuthEpoch: integer, groups: z.array(groupSchema).max(64), previews: z.array(previewSchema).max(20), operations: z.array(operationSchema).max(64) }).strict();
type Document = z.infer<typeof documentSchema>;
const envelopeSchema = z.object({ version: z.literal(1), projectDigest: z.string().regex(/^[a-f0-9]{64}$/u), revision: integer,
  keyId: label.max(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().max(8 * 1024 * 1024).regex(/^(?:[a-f0-9]{2})+$/u) }).strict();
export type GoogleLifecycleOptions = {
  root: string; vault: GoogleGrantVaultOptions; registry: GoogleLifecycleRegistry; env?: Record<string, string | undefined>; now?: () => number;
  authorize: (input: { actor: GoogleLifecycleActor; action: "read" | "manage"; bindings: GoogleGrantBinding[]; tenantIds: string[] }) => boolean | Promise<boolean>;
  mailbox?: { root: string; policyRoot?: string; authorize: (actor: GoogleLifecycleActor, request: GmailMailboxAuthorizationRequest, context: GoogleLifecycleMailboxPolicyContext) => GmailMailboxPermit | Promise<GmailMailboxPermit> };
  remoteTimeoutMs?: number;
};
export type GoogleLifecycleMailboxPolicyContext = {
  loadPolicy: () => Promise<GmailMailboxAccessPolicy>;
  assertLifecycle: (request: GmailMailboxAuthorizationRequest) => void;
};
function fail(code: string, statusCode = 409): never { throw Object.assign(new Error({ GOOGLE_LIFECYCLE_INPUT: "Check the Google lifecycle fields.", GOOGLE_LIFECYCLE_BLOCKED: "This Google grant is blocked pending lifecycle recovery.",
  GOOGLE_LIFECYCLE_CONFLICT: "Google grant impact changed. Preview again.", GOOGLE_LIFECYCLE_AUTHORITY: "Current authority over every affected resource is required.",
  GOOGLE_LIFECYCLE_COVERAGE: "Google project coverage is incomplete. Reconcile legacy credentials first.", GOOGLE_LIFECYCLE_STORAGE: "Encrypted Google lifecycle storage needs administrator review.",
  GOOGLE_LIFECYCLE_CONFIG: "Google lifecycle encryption or configuration is unavailable.", GOOGLE_LIFECYCLE_CAPACITY: "Google lifecycle reached its explicit capacity.",
  GOOGLE_LIFECYCLE_ATTEMPT: "This Google revocation attempt is unavailable or already running." }[code] || "Google lifecycle operation is unavailable."), { code, statusCode }); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const result = schema.safeParse(value); if (!result.success) fail("GOOGLE_LIFECYCLE_INPUT", 400); return result.data; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const mailboxResource = (binding: GmailInboxBinding) => ({ tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail });
const id = (prefix: string) => prefix + randomUUID().replaceAll("-", "");
const impact = (group: Group) => hash({ bindings: group.bindings.map(row => ({ id: googleGrantBindingId(row.binding), state: row.state })).sort((a, b) => a.id.localeCompare(b.id)),
  resources: group.resources.map(row => ({ id: row.familyId, bindingId: row.bindingId, epoch: row.epoch })).sort((a, b) => a.id.localeCompare(b.id)) });

export function createGoogleGrantLifecycle(input: GoogleLifecycleOptions) {
  const registry = checked(registrySchema, input.registry), root = resolve(input.root), authorize = input.authorize, nowFn = input.now || Date.now;
  const envSource = input.env || process.env, secret = envSource.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = envSource.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1";
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret.trim() !== secret || /[\u0000-\u001f\u007f]/u.test(secret) || !label.max(64).safeParse(keyId).success || typeof authorize !== "function") fail("GOOGLE_LIFECYCLE_CONFIG", 503);
  const env = Object.freeze({ PHANTOMFORCE_OAUTH_VAULT_SECRET: secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: keyId });
  const key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(secret).digest(), projectDigest = hash(registry.projectId);
  const path = join(root, "gproject_" + projectDigest + ".json"), vaultRoot = dirname(googleGrantDocumentPath({ projectId: registry.projectId, clientId: registry.clientIds[0], principal: { issuer: "https://accounts.google.com", subject: "root-probe" } }, input.vault));
  const vault: GoogleGrantVaultOptions = Object.freeze({ root: vaultRoot, lifecycleRoot: root, env: Object.freeze({ ...(input.vault.env || env) }), now: input.vault.now || nowFn });
  const mailbox = input.mailbox ? { root: resolve(input.mailbox.root), policyRoot: input.mailbox.policyRoot ? resolve(input.mailbox.policyRoot) : null, authorize: input.mailbox.authorize } : null;
  const remoteTimeoutMs = Math.max(1, Math.min(20_000, Math.floor(input.remoteTimeoutMs || 20_000)));
  const now = () => checked(integer, nowFn());
  const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, projectDigest, revision, keyId]));
  async function read(required = true): Promise<Document | null> {
    let handle;
    try {
      handle = await open(path, "r"); if ((await handle.stat()).size > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const text = await handle.readFile("utf8"); if (Buffer.byteLength(text) > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const envelope = envelopeSchema.parse(JSON.parse(text)); if (envelope.projectDigest !== projectDigest || envelope.keyId !== keyId) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")); decipher.setAAD(aad(envelope.revision)); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
      const document = documentSchema.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8")));
      if (document.projectId !== registry.projectId || document.revision !== envelope.revision || hash(document.registry) !== hash(registry)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      const seen = new Set<string>();
      for (const group of document.groups) {
        if (seen.has(group.id) || googleGrantRevokeGroupId({ projectId: registry.projectId, clientId: registry.clientIds[0], principal: group.principal }) !== group.id) fail("GOOGLE_LIFECYCLE_STORAGE", 503); seen.add(group.id);
        for (const row of group.bindings) if (row.binding.identity.projectId !== registry.projectId || !registry.clientIds.includes(row.binding.identity.clientId) || googleGrantRevokeGroupId(row.binding.identity) !== group.id) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
        for (const resource of group.resources) if (!group.bindings.some(row => googleGrantBindingId(row.binding) === resource.bindingId && row.binding.tenantId === resource.binding.tenantId && row.binding.identity.principal.subject === resource.binding.principalId) || gmailMailboxFamilyId(mailboxResource(resource.binding)) !== resource.familyId) fail("GOOGLE_LIFECYCLE_STORAGE", 503);
      }
      return document;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !required) return null;
      if (String((error as { code?: string }).code).startsWith("GOOGLE_LIFECYCLE_")) throw error;
      return fail("GOOGLE_LIFECYCLE_STORAGE", 503);
    } finally { await handle?.close(); }
  }
  async function save(document: Document) {
    document.revision++; documentSchema.parse(document);
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(document.revision));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]);
    const text = JSON.stringify({ version: 1, projectDigest, revision: document.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") });
    if (Buffer.byteLength(text) > 4 * 1024 * 1024) fail("GOOGLE_LIFECYCLE_CAPACITY");
    const temporary = path + "." + randomUUID() + ".tmp";
    try { const handle = await open(temporary, "wx", 0o600); try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); } await rename(temporary, path); }
    finally { await unlink(temporary).catch(() => undefined); }
  }
  const locked = <T>(work: (gate: GoogleProjectGate, document: Document) => Promise<T>) => withGoogleProjectGate({ root, projectId: registry.projectId }, async gate => work(gate, (await read())!));
  const scope = (gate: GoogleProjectGate, group: Group, binding: GoogleGrantBinding, operation: GoogleGrantGateOperation) => ({ ...vault,
    capability: issueGoogleGrantCapability(gate, { groupId: group.id, epoch: group.epoch, operation, resourceId: googleGrantBindingId(binding), storageRoot: vaultRoot }) });
  const exactBinding = (value: GoogleGrantBinding) => { const binding = checked(GoogleGrantBindingSchema, value); if (binding.identity.projectId !== registry.projectId || !registry.clientIds.includes(binding.identity.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE"); return binding; };
  const findGroup = (document: Document, binding: GoogleGrantBinding) => document.groups.find(group => group.id === googleGrantRevokeGroupId(binding.identity));
  const active = (group: Group | undefined): Group => { if (!group || group.state !== "active" || group.pendingMutation) fail("GOOGLE_LIFECYCLE_BLOCKED"); return group; };
  const authority = async (actor: GoogleLifecycleActor, action: "read" | "manage", bindings: GoogleGrantBinding[], tenantIds = bindings.map(row => row.tenantId)) => {
    let permitted: unknown; try { permitted = await authorize({ actor: structuredClone(actor), action, bindings: structuredClone(bindings), tenantIds: [...new Set(tenantIds)] }); } catch { fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); }
    if (permitted !== true) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
  };
  async function verifiedMailbox(gate: GoogleProjectGate, group: Group, binding: GoogleGrantBinding, mailboxBinding?: GmailInboxBinding) {
    if (!group.bindings.some(row => row.state === "active" && googleGrantBindingId(row.binding) === googleGrantBindingId(binding))) fail("GOOGLE_LIFECYCLE_BLOCKED");
    const grant = await loadGoogleGrantTokens(binding, "gmail.readonly", scope(gate, group, binding, "load"));
    if (mailboxBinding && (mailboxBinding.connectionId !== googleGrantBindingId(binding) || mailboxBinding.revision !== String(grant.bindingRevision))) fail("GOOGLE_LIFECYCLE_CONFLICT");
    return grant;
  }
  const coverage = () => { if (registry.legacyCoverage !== "complete-managed") fail("GOOGLE_LIFECYCLE_COVERAGE"); };
  const fence = (document: Document): GoogleProjectAuthorizationFence => ({ projectId: registry.projectId, projectAuthEpoch: document.projectAuthEpoch, registryRevision: registry.revision });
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
      await indexedLeaves(mailbox.root, new Set(resources.map(({ resource }) => resource.familyId + ".json")));
      if (mailbox.policyRoot) await indexedLeaves(mailbox.policyRoot, new Set(resources.map(({ group, resource }) => gmailMailboxPolicyDocumentPath(policyScope(group, resource), { root: mailbox.policyRoot! }).split(/[\\/]/u).at(-1)!)));
    }
  }
  function operationReceipt(operation: Operation) { return { operationId: operation.id, groupEpoch: operation.groupEpoch, remote: operation.remote, attempts: operation.attempts,
    localComplete: operation.localComplete, complete: operation.complete, blocked: !operation.complete, remainingBindings: operation.bindings.filter(row => !row.done).length,
    remainingResources: operation.resources.filter(row => !row.done).length, providerCalledByCoordinator: false }; }
  function finishIfComplete(document: Document, operation: Operation, group: Group) {
    operation.localComplete = operation.bindings.every(row => row.done) && operation.resources.every(row => row.done);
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
      assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.root });
      if (request.operation !== allowedOperation || gmailMailboxFamilyId(request.resource) !== resource.familyId || request.bindingRevision !== resource.binding.revision || request.epoch !== resource.epoch) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      if (purgeOperation) { if (request.operation !== "purge" || group.state !== "blocked" || purgeOperation.groupEpoch !== group.epoch) fail("GOOGLE_LIFECYCLE_BLOCKED"); return { ...request, policyRevision: "lifecycle-purge-" + purgeOperation.id }; }
      const assertLifecycle = (value: GmailMailboxAuthorizationRequest) => {
        assertGoogleGrantCapability(capability, { projectId: registry.projectId, gateRoot: root, groupId: group.id, epoch: group.epoch, operation, resourceId: resource.familyId, storageRoot: mailbox.root });
        if (value.actorId !== actor.actorId || value.operation !== allowedOperation || gmailMailboxFamilyId(value.resource) !== resource.familyId || value.bindingRevision !== resource.binding.revision || value.epoch !== resource.epoch) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403);
      };
      const loadPolicy = async () => {
        assertLifecycle(request); const current = await readGmailMailboxPolicy(policyScope(group, resource), policyOptions(gate, group, resource, "policy_read"));
        if (current.state !== "active" || !current.policy || current.revision !== resource.policyRevision) fail("GOOGLE_LIFECYCLE_AUTHORITY", 403); return current.policy;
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
  return {
    journalPath: path,
    async initialize() {
      return withGoogleProjectGate({ root, projectId: registry.projectId }, async gate => {
        const prior = await read(false); if (prior) return fence(prior);
        const document: Document = { version: 1, projectId: registry.projectId, revision: 0, registry, projectAuthEpoch: 1, groups: [], previews: [], operations: [] };
        await inventory(gate, document); await save(document); return fence(document);
      });
    },
    async captureAuthorizationFence(actorInput: GoogleLifecycleActor, startInput: { tenantId: string; clientId: string }) {
      const actor = checked(actorSchema, actorInput), start = checked(z.object({ tenantId: tenant, clientId: GoogleGrantIdentitySchema.shape.clientId }).strict(), startInput);
      if (!registry.clientIds.includes(start.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      return locked(async (_gate, document) => { coverage(); await authority(actor, "manage", [], [start.tenantId]); return fence(document); });
    },
    async connect(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding & { capabilities: GoogleGrantCapability[] }, tokensInput: unknown,
      expected: { credentialRevision: number; bindingRevision: number; authorizationFence: GoogleProjectAuthorizationFence }) {
      const actor = checked(actorSchema, actorInput), { capabilities, ...rawBinding } = bindingInput, binding = exactBinding(rawBinding), tokens = checked(GoogleGrantConnectionTokensSchema, tokensInput),
        fields = checked(z.object({ credentialRevision: integer, bindingRevision: integer, authorizationFence: fenceSchema }).strict(), expected), caps = checked(z.array(capabilitySchema).min(1).max(3).refine(values => new Set(values).size === values.length), capabilities);
      const googleScopes: Record<GoogleGrantCapability, string> = { "gmail.readonly": "https://www.googleapis.com/auth/gmail.readonly", "youtube.readonly": "https://www.googleapis.com/auth/youtube.readonly", "youtube.analytics.readonly": "https://www.googleapis.com/auth/yt-analytics.readonly" };
      if (caps.some(cap => !tokens.scopes.includes(googleScopes[cap]) || (binding.resourceType === "gmail_mailbox" ? cap !== "gmail.readonly" : cap === "gmail.readonly"))) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        coverage(); checkFence(document, fields.authorizationFence); await authority(actor, "manage", [binding]); await inventory(gate, document);
        let group = findGroup(document, binding);
        if (!group) { if (document.groups.length >= 64) fail("GOOGLE_LIFECYCLE_CAPACITY"); group = { id: googleGrantRevokeGroupId(binding.identity), principal: binding.identity.principal, epoch: 1, inventoryRevision: 0, state: "active", pendingMutation: null, bindings: [], resources: [] }; document.groups.push(group); }
        if (group.state === "blocked" || group.pendingMutation) fail("GOOGLE_LIFECYCLE_BLOCKED");
        const current = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status"));
        if (current.credentialRevision !== fields.credentialRevision || current.bindingRevision !== fields.bindingRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        if (group.state === "revoked") { group.epoch++; group.state = "active"; }
        const existing = group.bindings.find(row => googleGrantBindingId(row.binding) === googleGrantBindingId(binding));
        if (!existing) { if (group.bindings.length >= 128) fail("GOOGLE_LIFECYCLE_CAPACITY"); group.bindings.push({ binding, capabilities: caps, state: "active" }); } else Object.assign(existing, { binding, capabilities: caps, state: "active" });
        group.pendingMutation = { id: id("txn_"), kind: "connect" }; group.state = "blocked"; group.inventoryRevision++; await save(document);
        const result = await connectGoogleGrant({ ...binding, capabilities: caps }, tokens, { ...scope(gate, group, binding, "connect"), actor: actor.actorId, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision });
        group.pendingMutation = null; group.state = "active"; await save(document); return { ...result, groupEpoch: group.epoch };
      });
    },
    async load(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, capability: GoogleGrantCapability) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), requested = checked(capabilitySchema, capability);
      return locked(async (gate, document) => { const group = active(findGroup(document, binding)); await authority(actor, "read", [binding]); const tokens = await loadGoogleGrantTokens(binding, requested, scope(gate, group, binding, "load")); return { ...tokens, groupEpoch: group.epoch, authorizationFence: fence(document) }; });
    },
    async refresh(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, patchInput: unknown,
      expected: { credentialRevision: number; bindingRevision: number; groupEpoch: number; authorizationFence: GoogleProjectAuthorizationFence }) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), patch = checked(GoogleGrantRefreshTokensSchema, patchInput), fields = checked(z.object({ credentialRevision: integer, bindingRevision: integer, groupEpoch: integer, authorizationFence: fenceSchema }).strict(), expected);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); checkFence(document, fields.authorizationFence); if (group.epoch !== fields.groupEpoch) fail("GOOGLE_LIFECYCLE_CONFLICT"); await authority(actor, "read", [binding]);
        const prior = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")); if (prior.credentialRevision !== fields.credentialRevision || prior.bindingRevision !== fields.bindingRevision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        group.pendingMutation = { id: id("txn_"), kind: "refresh" }; group.state = "blocked"; await save(document);
        const result = await refreshGoogleGrantTokens(binding, patch, { ...scope(gate, group, binding, "refresh"), actor: actor.actorId, expectedCredentialRevision: fields.credentialRevision, expectedBindingRevision: fields.bindingRevision });
        group.pendingMutation = null; group.state = "active"; await save(document); return { ...result, groupEpoch: group.epoch };
      });
    },
    async localDetach(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, expectedBindingRevision: number) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), expected = checked(integer, expectedBindingRevision);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); await authority(actor, "manage", [binding]);
        if (group.resources.some(row => row.bindingId === googleGrantBindingId(binding) && (!row.purged || !row.policyPurged))) fail("GOOGLE_LIFECYCLE_BLOCKED");
        const prior = await getGoogleGrantStatus(binding, scope(gate, group, binding, "status")); if (prior.bindingRevision !== expected) fail("GOOGLE_LIFECYCLE_CONFLICT");
        group.pendingMutation = { id: id("txn_"), kind: "detach" }; group.state = "blocked"; group.inventoryRevision++; document.projectAuthEpoch++; await save(document);
        const result = await disconnectGoogleGrantBinding(binding, { ...scope(gate, group, binding, "detach"), actor: actor.actorId, expectedBindingRevision: expected });
        const row = group.bindings.find(row => googleGrantBindingId(row.binding) === googleGrantBindingId(binding)); if (row) row.state = "detached";
        group.pendingMutation = null; group.state = "active"; await save(document); return result;
      });
    },
    /** Policy must be prepared from fresh manager/member evidence by the server access evaluator. */
    async prepareMailboxPolicy(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, mailboxInput: GmailInboxBinding,
      input: { epoch: string; expectedRevision: number; expectedBinding: GmailInboxBinding | null; expectedEpoch: string | null; policy: GmailMailboxAccessPolicy }) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), mailboxBinding = checked(mailboxSchema, mailboxInput), fields = checked(z.object({ epoch: opaque, expectedRevision: integer, expectedBinding: mailboxSchema.nullable(), expectedEpoch: opaque.nullable(), policy: z.unknown() }).strict(), input), policy = validateGmailMailboxAccessPolicy(fields.policy);
      if (binding.resourceType !== "gmail_mailbox" || mailboxBinding.tenantId !== binding.tenantId || mailboxBinding.principalId !== binding.identity.principal.subject) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
        const group = active(findGroup(document, binding)); await authority(actor, "manage", [binding]); await verifiedMailbox(gate, group, binding, mailboxBinding); if (!mailbox?.policyRoot) fail("GOOGLE_LIFECYCLE_COVERAGE");
        const familyId = gmailMailboxFamilyId(mailboxResource(mailboxBinding)), prior = group.resources.find(row => row.familyId === familyId), previousResource = prior ? structuredClone(prior) : null;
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
    async activateMailbox(actorInput: GoogleLifecycleActor, bindingInput: GoogleGrantBinding, mailboxInput: GmailInboxBinding,
      activation: { expectedRevision: number; expectedEpoch: string | null; newEpoch: string }) {
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), mailboxBinding = checked(mailboxSchema, mailboxInput), fields = checked(z.object({ expectedRevision: integer, expectedEpoch: opaque.nullable(), newEpoch: opaque }).strict(), activation);
      if (binding.resourceType !== "gmail_mailbox" || mailboxBinding.tenantId !== binding.tenantId || mailboxBinding.principalId !== binding.identity.principal.subject) fail("GOOGLE_LIFECYCLE_INPUT", 400);
      return locked(async (gate, document) => {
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
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput);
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
      const actor = checked(actorSchema, actorInput), binding = exactBinding(bindingInput), familyId = checked(resourceSchema.shape.familyId, familyIdInput);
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
    async previewRevocation(actorInput: GoogleLifecycleActor, identityInput: GoogleGrantIdentity) {
      const actor = checked(actorSchema, actorInput), identity = checked(GoogleGrantIdentitySchema, identityInput); if (identity.projectId !== registry.projectId || !registry.clientIds.includes(identity.clientId)) fail("GOOGLE_LIFECYCLE_COVERAGE");
      return locked(async (gate, document) => {
        coverage(); await inventory(gate, document); const group = document.groups.find(row => row.id === googleGrantRevokeGroupId(identity)); if (!group) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding)); if (group.resources.some(row => row.kind === "gmail-cache" && !mailbox?.policyRoot)) fail("GOOGLE_LIFECYCLE_COVERAGE");
        document.previews = document.previews.filter(row => row.expiresAt > now()); if (document.previews.length >= 20) fail("GOOGLE_LIFECYCLE_CAPACITY");
        const preview = { id: id("preview_"), groupId: group.id, groupEpoch: group.epoch, inventoryRevision: group.inventoryRevision, projectAuthEpoch: document.projectAuthEpoch,
          registryRevision: registry.revision, impactDigest: impact(group), actorId: actor.actorId, sessionHash: hash(actor.sessionId), expiresAt: now() + 300_000 };
        document.previews.push(preview); await save(document); return { previewId: preview.id, ...fence(document), groupEpoch: group.epoch, inventoryRevision: group.inventoryRevision,
          impactDigest: preview.impactDigest, affected: group.bindings.map(row => ({ tenantId: row.binding.tenantId, credentialId: googleGrantCredentialId(row.binding.identity), bindingId: googleGrantBindingId(row.binding), state: row.state })), resourceFamilies: group.resources.length, impactComplete: true, expiresAt: preview.expiresAt };
      });
    },
    async beginRevocation(actorInput: GoogleLifecycleActor, input: { previewId: string; impactDigest: string; idempotencyKey: string }) {
      const actor = checked(actorSchema, actorInput), fields = checked(z.object({ previewId: label, impactDigest: z.string().regex(/^[a-f0-9]{64}$/u), idempotencyKey: label }).strict(), input);
      return locked(async (gate, document) => {
        coverage(); const prior = document.operations.find(row => row.idempotencyKey === fields.idempotencyKey);
        if (prior) { if (prior.actorId !== actor.actorId || prior.impactDigest !== fields.impactDigest) fail("GOOGLE_LIFECYCLE_CONFLICT"); const group = document.groups.find(row => row.id === prior.groupId)!; await authority(actor, "manage", group.bindings.map(row => row.binding)); return operationReceipt(prior); }
        const preview = document.previews.find(row => row.id === fields.previewId), group = preview && document.groups.find(row => row.id === preview.groupId);
        if (!preview || !group || preview.actorId !== actor.actorId || preview.sessionHash !== hash(actor.sessionId) || preview.expiresAt <= now() || preview.impactDigest !== fields.impactDigest
          || preview.impactDigest !== impact(group) || preview.inventoryRevision !== group.inventoryRevision || preview.groupEpoch !== group.epoch || preview.projectAuthEpoch !== document.projectAuthEpoch || preview.registryRevision !== registry.revision) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await inventory(gate, document); await authority(actor, "manage", group.bindings.map(row => row.binding)); if (document.operations.some(row => row.groupId === group.id && !row.complete)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        if (group.pendingMutation && ["cache", "policy"].includes(group.pendingMutation.kind)) fail("GOOGLE_LIFECYCLE_BLOCKED");
        let escrowToken: string | null = null;
        for (const row of group.bindings.filter(row => row.state === "active")) {
          try { const value = await loadGoogleGrantRevocationToken(row.binding, scope(gate, group, row.binding, "purge")); if (value) { escrowToken = value.token; break; } }
          catch (error) { if ((error as { code?: string }).code !== "GOOGLE_GRANT_NOT_AUTHORIZED") throw error; }
        }
        if (!escrowToken) fail("GOOGLE_LIFECYCLE_COVERAGE");
        group.epoch++; group.state = "blocked"; document.projectAuthEpoch++;
        const operation: Operation = { id: id("revoke_"), groupId: group.id, groupEpoch: group.epoch, actorId: actor.actorId, idempotencyKey: fields.idempotencyKey, impactDigest: fields.impactDigest,
          createdAt: now(), deadlineAt: now() + 900_000, remote: "pending", attemptId: null, attemptDeadlineAt: 0, attempts: 0, escrowToken,
          bindings: group.bindings.map(row => ({ id: googleGrantBindingId(row.binding), done: false })), resources: group.resources.map(row => ({ id: row.familyId, done: row.purged && row.policyPurged })), localComplete: false, complete: false };
        if (document.operations.length >= 64) fail("GOOGLE_LIFECYCLE_CAPACITY"); document.operations.push(operation); await save(document); return operationReceipt(operation);
      });
    },
    async purgeRevocationBatch(actorInput: GoogleLifecycleActor, operationIdInput: string, limitInput = 10) {
      const actor = checked(actorSchema, actorInput), operationId = checked(label, operationIdInput), limit = checked(z.number().int().min(1).max(50), limitInput);
      return locked(async (gate, document) => {
        const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group || group.epoch !== operation.groupEpoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding)); let remaining = limit;
        for (const row of operation.resources.filter(row => !row.done)) {
          if (!remaining--) break; const resource = group.resources.find(value => value.familyId === row.id)!;
          const result = await purgeGmailMailboxCache(resource.binding, { epoch: resource.epoch, expectedRevision: resource.revision }, cacheOptions(gate, group, resource, actor, "purge", operation));
          resource.revision = result.revision; resource.purged = true; resource.cacheActivated = false; await save(document);
          const policy = await purgeGmailMailboxPolicy(policyScope(group, resource), { expectedRevision: resource.policyRevision }, policyOptions(gate, group, resource, "purge"));
          resource.policyRevision = policy.revision; resource.policyPurged = true; row.done = true; await save(document);
        }
        for (const row of operation.bindings.filter(row => !row.done)) {
          if (!remaining--) break; const managed = group.bindings.find(value => googleGrantBindingId(value.binding) === row.id)!;
          const status = await getGoogleGrantStatus(managed.binding, scope(gate, group, managed.binding, "status"));
          if (status.state === "stored") await disconnectGoogleGrantBinding(managed.binding, { ...scope(gate, group, managed.binding, "detach"), actor: actor.actorId, expectedBindingRevision: status.bindingRevision });
          managed.state = "detached"; row.done = true; await save(document);
        }
        finishIfComplete(document, operation, group); await save(document); return operationReceipt(operation);
      });
    },
    async runRemoteRevocationAttempt(actorInput: GoogleLifecycleActor, operationIdInput: string,
      adapter: (request: { token: string; signal: AbortSignal }) => Promise<"confirmed" | "failed" | "unknown">) {
      const actor = checked(actorSchema, actorInput), operationId = checked(label, operationIdInput); if (typeof adapter !== "function") fail("GOOGLE_LIFECYCLE_INPUT", 400);
      const claimed = await locked(async (_gate, document) => {
        const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group || operation.groupEpoch !== group.epoch) fail("GOOGLE_LIFECYCLE_CONFLICT");
        await authority(actor, "manage", group.bindings.map(row => row.binding));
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
      const actor = checked(actorSchema, actorInput), operationId = checked(label, operationIdInput);
      return locked(async (_gate, document) => { const operation = document.operations.find(row => row.id === operationId), group = operation && document.groups.find(row => row.id === operation.groupId); if (!operation || !group) fail("GOOGLE_LIFECYCLE_CONFLICT"); await authority(actor, "manage", group.bindings.map(row => row.binding)); return operationReceipt(operation); });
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
