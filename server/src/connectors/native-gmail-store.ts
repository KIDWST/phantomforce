/** Private coordination journal only. Actor authorization, provider verification,
 * lifecycle gates and encrypted credential/cache/ACL writes remain caller duties.
 * No OAuth code, token, session secret or message content belongs in this schema.
 * Authenticated encryption does not detect complete offline rollback of an old
 * valid document; live coordinator fences and private filesystem trust still apply. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, type Dir } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { GoogleGrantBindingSchema, googleGrantBindingId } from "./google-grant-vault.js";
import { NativeGoogleRegistryInstanceSchema, NativeGoogleRegistryCleanupScopeSchema, nativeGmailRegistryActiveFields, nativeGmailRegistryAttemptFields,
  nativeGoogleRegistryPayloadDigest, nativeGoogleBindingFingerprint, nativeGoogleSlotDigest, consumeNativeGoogleRegistryForwardPermit,
  assertNativeGoogleRegistryPublication, completeNativeGoogleRegistryPublication, closeNativeGoogleRegistryPublication,
  assertNativeGoogleRegistryCleanup, completeNativeGoogleRegistryCleanup, closeNativeGoogleRegistryCleanup,
  NativeGoogleRegistryCoverageScopeSchema, assertNativeGoogleRegistryCoverage, completeNativeGoogleRegistryCoverage, closeNativeGoogleRegistryCoverage,
  issueNativeGoogleRegistryLegacyObservation, type NativeGoogleRegistryLegacyObservation,
  type NativeGoogleRegistryInstance, type NativeGoogleRegistryForwardPermit, type NativeGoogleRegistryPublication,
  type NativeGoogleRegistryWriteReceipt, type NativeGoogleRegistryStoreExpected, type NativeGoogleRegistryCleanupClaim, type NativeGoogleRegistryCoverageClaim } from "./native-google-registry.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u);
const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u);
const opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const code = z.string().regex(/^[A-Za-z][A-Za-z0-9_:-]{0,99}$/u);
const stamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const principal = z.object({ issuer: z.literal("https://accounts.google.com"),
  subject: z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u) }).strict();
const mailbox = z.object({ tenantId: tenant, connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), principalId: principal.shape.subject,
  mailboxEmail: z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u),
  revision: reference }).strict();
const fence = z.object({ projectId: label, projectAuthEpoch: integer, registryRevision: integer }).strict();
const authorizationUrl = z.string().min(1).max(8192).refine(value => {
  try {
    const url = new URL(value), keys = [...url.searchParams.keys()];
    return url.href === value && url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth"
      && !url.username && !url.password && !url.hash && new Set(keys).size === keys.length
      && keys.every(key => ["client_id", "redirect_uri", "response_type", "scope", "access_type", "prompt", "include_granted_scopes",
        "state", "nonce", "code_challenge", "code_challenge_method"].includes(key));
  } catch { return false; }
});
export const NativeGmailSyncApprovalSchema = z.object({ id: opaque, approverUserId: reference, approvedAt: stamp,
  connectionVersion: integer, bindingRevision: reference, groupEpoch: integer, epoch: opaque, policyRevision: reference,
  nextRunAt: stamp, pausedReason: code.nullable() }).strict();
export type NativeGmailSyncApproval = z.infer<typeof NativeGmailSyncApprovalSchema>;
export const NativeGmailActiveSchema = z.object({ id: z.string().regex(/^ggb_[a-f0-9]{40}$/u), clientKey: label, projectId: label,
  registryInstance: NativeGoogleRegistryInstanceSchema.optional(),
  binding: GoogleGrantBindingSchema, mailbox, groupEpoch: integer, epoch: opaque,
  status: z.enum(["connected", "needs_reauthorization", "attention"]), committedRevision: integer, committedAt: stamp.nullable(),
  lastSyncedAt: stamp.nullable(), lastErrorCode: code.nullable(),
  autoSync: z.object({ enabled: z.boolean(), approval: NativeGmailSyncApprovalSchema.nullable() }).strict() }).strict();
export type NativeGmailActive = z.infer<typeof NativeGmailActiveSchema>;
export const NativeGmailInstallIntentSchema = z.object({ binding: GoogleGrantBindingSchema, mailbox,
  expectedCredentialRevision: integer, expectedBindingRevision: integer, groupEpoch: integer, epoch: opaque,
  phase: z.enum(["vault", "policy", "cache", "publish"]), verifiedAt: stamp }).strict();
export type NativeGmailInstallIntent = z.infer<typeof NativeGmailInstallIntentSchema>;
export const NativeGmailAttemptSchema = z.object({ id: opaque, version: integer,
  registryInstance: NativeGoogleRegistryInstanceSchema.optional(),
  phase: z.enum(["preparing", "pending", "exchanging", "installing", "completed", "failed", "cancelled"]),
  intent: z.enum(["connect", "reconnect"]), actorId: reference, sessionHash: digest, clientKey: label, projectId: label,
  clientConfigDigest: digest, createdAt: stamp, expiresAt: stamp, expectedConnectionVersion: integer,
  expectedCredentialRevision: integer, expectedBindingRevision: integer, expectedPrincipal: principal.nullable(),
  // Omitted only for existing legacy attempts/bindings; never synthesized on read.
  authorizationId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(),
  // Client request deduplication only. It is not OAuth state or authority and is
  // omitted from the immutable provider registry projection.
  startRequestId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(),
  authorizationFence: fence.nullable(), stateDigest: digest.nullable(), authorizationUrl: authorizationUrl.nullable(),
  autoSync: z.boolean(), errorCode: code.nullable(), candidate: NativeGmailInstallIntentSchema.nullable() }).strict();
export type NativeGmailAttempt = z.infer<typeof NativeGmailAttemptSchema>;
export const NativeGmailJobSchema = z.object({ id: opaque, connectionVersion: integer, approvalId: opaque,
  startedAt: stamp, expiresAt: stamp, phase: z.enum(["claimed", "fetching", "committing"]) }).strict();
export type NativeGmailJob = z.infer<typeof NativeGmailJobSchema>;

function linked(binding: z.infer<typeof GoogleGrantBindingSchema>, box: z.infer<typeof mailbox>, tenantId: string, projectId: string) {
  return GoogleGrantBindingSchema.safeParse(binding).success && binding.resourceType === "gmail_mailbox" && binding.tenantId === tenantId && box.tenantId === tenantId
    && binding.identity.projectId === projectId && binding.resourceId === binding.identity.principal.subject
    && box.principalId === binding.identity.principal.subject && box.connectionId === googleGrantBindingId(binding);
}
function bindingAuthorizationId(binding: z.infer<typeof GoogleGrantBindingSchema>) {
  return binding.identity.authorizationContext?.kind === "gmail_mailbox" ? binding.identity.authorizationContext.authorizationId : undefined;
}
export const NativeGmailSlotSchema = z.object({ schemaVersion: z.literal(1), tenantId: tenant, revision: integer,
  version: integer, pendingVersion: integer, active: NativeGmailActiveSchema.nullable(),
  attempt: NativeGmailAttemptSchema.nullable(), job: NativeGmailJobSchema.nullable() }).strict().superRefine((slot, ctx) => {
  const invalid = () => ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid native Gmail journal links." });
  const active = slot.active, attempt = slot.attempt, approval = active?.autoSync.approval;
  for (const component of ["active", "attempt"] as const) {
    const value = slot[component], instance = value?.registryInstance; if (!instance) continue;
    const fields = component === "active" ? nativeGmailRegistryActiveFields(slot.active!) : nativeGmailRegistryAttemptFields(slot.attempt!);
    const binding = component === "active" ? slot.active!.binding : slot.attempt!.candidate?.binding;
    if (instance.kind !== "gmail" || instance.tenantId !== slot.tenantId || instance.slotDigest !== nativeGoogleSlotDigest(slot.tenantId) || instance.component !== component
      || instance.projectId !== value!.projectId || instance.payloadDigest !== nativeGoogleRegistryPayloadDigest(fields)
      || binding && instance.bindingFingerprint !== nativeGoogleBindingFingerprint(binding)
      || component === "attempt" && !slot.attempt!.expectedPrincipal && !slot.attempt!.candidate) invalid();
  }
  if (active && (!linked(active.binding, active.mailbox, slot.tenantId, active.projectId) || active.id !== active.mailbox.connectionId
    || (active.autoSync.enabled && !approval))) invalid();
  if (active && approval && (approval.connectionVersion !== slot.version || approval.bindingRevision !== active.mailbox.revision
    || approval.groupEpoch !== active.groupEpoch || approval.epoch !== active.epoch)) invalid();
  if (attempt) {
    if (attempt.version !== slot.pendingVersion || attempt.expectedConnectionVersion > slot.version
      || Date.parse(attempt.expiresAt) <= Date.parse(attempt.createdAt)
      || (attempt.authorizationFence && attempt.authorizationFence.projectId !== attempt.projectId)) invalid();
    if (attempt.authorizationUrl) {
      try { if (!attempt.stateDigest || createHash("sha256").update(new URL(attempt.authorizationUrl).searchParams.get("state") || "").digest("hex") !== attempt.stateDigest) invalid(); }
      catch { invalid(); }
    }
    if (attempt.candidate && (!linked(attempt.candidate.binding, attempt.candidate.mailbox, slot.tenantId, attempt.projectId)
      || bindingAuthorizationId(attempt.candidate.binding) !== attempt.authorizationId
      || (attempt.expectedPrincipal && (attempt.candidate.binding.identity.principal.issuer !== attempt.expectedPrincipal.issuer
        || attempt.candidate.binding.identity.principal.subject !== attempt.expectedPrincipal.subject)))) invalid();
    if (active && attempt.intent === "reconnect" && !["completed", "failed", "cancelled"].includes(attempt.phase)
      && (attempt.projectId !== active.projectId || attempt.clientKey !== active.clientKey || !attempt.expectedPrincipal
        || attempt.expectedPrincipal.subject !== active.binding.identity.principal.subject
        || attempt.authorizationId !== bindingAuthorizationId(active.binding))) invalid();
  }
  if (slot.job && (!active || !approval || slot.job.connectionVersion !== slot.version || slot.job.approvalId !== approval.id
    || Date.parse(slot.job.expiresAt) <= Date.parse(slot.job.startedAt))) invalid();
});
export type NativeGmailSlot = z.infer<typeof NativeGmailSlotSchema>;
export const NATIVE_GMAIL_RECORD_CAPACITY = 16;
const recordId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const nativeGmailLegacyRecordId = (tenantId: string) => createHash("sha256").update(JSON.stringify(["native-gmail-legacy-record-v1", tenant.parse(tenantId)])).digest("base64url");
export const NativeGmailRecordSchema = z.object({ recordId, registryLocator: z.enum(["legacy", "record"]),
  version: integer, pendingVersion: integer, active: NativeGmailActiveSchema.nullable(),
  attempt: NativeGmailAttemptSchema.nullable(), job: NativeGmailJobSchema.nullable() }).strict();
export type NativeGmailRecord = z.infer<typeof NativeGmailRecordSchema>;
export const NativeGmailDocumentSchema = z.object({ schemaVersion: z.literal(2), tenantId: tenant, revision: integer,
  records: z.array(NativeGmailRecordSchema).max(NATIVE_GMAIL_RECORD_CAPACITY) }).strict().superRefine((document, ctx) => {
  const invalid = () => ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid native Gmail record links." });
  if (new Set(document.records.map(record => record.recordId)).size !== document.records.length
    || document.records.filter(record => record.registryLocator === "legacy").length > 1) invalid();
  const connections = new Set<string>(), principals = new Set<string>(), attempts = new Set<string>();
  for (const record of document.records) {
    const { recordId: id, registryLocator, ...fields } = record;
    if (registryLocator === "legacy" && id !== nativeGmailLegacyRecordId(document.tenantId)) invalid();
    if (!NativeGmailSlotSchema.safeParse({ schemaVersion: 1, tenantId: document.tenantId, revision: document.revision, ...fields }).success) invalid();
    for (const component of ["active", "attempt"] as const) {
      const instance = record[component]?.registryInstance;
      if (instance && (instance.kind !== "gmail" || (registryLocator === "legacy" ? instance.recordId !== undefined : instance.recordId !== id))) invalid();
    }
    if (record.active) {
      const identity = record.active.binding.identity, key = JSON.stringify([identity.projectId, identity.clientId, identity.principal.issuer, identity.principal.subject]);
      if (connections.has(record.active.id) || principals.has(key)) invalid(); connections.add(record.active.id); principals.add(key);
    }
    if (record.attempt) { if (attempts.has(record.attempt.id)) invalid(); attempts.add(record.attempt.id); }
  }
});
export type NativeGmailDocument = z.infer<typeof NativeGmailDocumentSchema>;
type StoredDocument = NativeGmailSlot | NativeGmailDocument;
const StoredDocumentSchema = z.union([NativeGmailSlotSchema, NativeGmailDocumentSchema]).superRefine((document, ctx) => {
  if (document.schemaVersion === 1 && [document.active?.registryInstance, document.attempt?.registryInstance].some(instance => instance && instance.kind === "gmail" && instance.recordId !== undefined))
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Legacy Gmail locator cannot address a record." });
});
type RecordFields = Pick<NativeGmailRecord, "active" | "attempt" | "job" | "version" | "pendingVersion">;
function records(document: StoredDocument): Array<{ recordId: string; registryLocator: "legacy" | "record"; value: RecordFields }> {
  return document.schemaVersion === 1 ? [{ recordId: nativeGmailLegacyRecordId(document.tenantId), registryLocator: "legacy", value: document }]
    : document.records.map(value => ({ recordId: value.recordId, registryLocator: value.registryLocator, value }));
}
function normalize(document: StoredDocument): NativeGmailDocument {
  if (document.schemaVersion === 2) return structuredClone(document);
  const { schemaVersion: _schemaVersion, tenantId, revision, ...value } = structuredClone(document);
  return { schemaVersion: 2, tenantId, revision, records: [{ recordId: nativeGmailLegacyRecordId(tenantId), registryLocator: "legacy", ...value }] };
}
function recordForInstance(document: StoredDocument, instance: NativeGoogleRegistryInstance) {
  if (instance.kind !== "gmail") fail("GMAIL_SLOT_REGISTRY");
  return records(document).find(record => instance.recordId === undefined ? record.registryLocator === "legacy" : record.registryLocator === "record" && record.recordId === instance.recordId);
}
// Sixteen bounded records can each retain an 8 KiB authorization URL plus
// provider metadata/registry references. Keep both plaintext and envelope bounded.
export const NATIVE_GMAIL_MAX_PLAIN_BYTES = 512 * 1024;
export const NATIVE_GMAIL_MAX_ENVELOPE_BYTES = 704 * 1024;
const encoded = z.string().min(1).max(700_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelopeSchema = z.object({ schemaVersion: z.literal(1), algorithm: z.literal("aes-256-gcm"), tenantDigest: digest,
  documentRevision: integer.refine(value => value > 0), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u),
  iv: encoded, tag: encoded, ciphertext: encoded }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
const MAX_PLAIN_BYTES = NATIVE_GMAIL_MAX_PLAIN_BYTES, MAX_ENVELOPE_BYTES = NATIVE_GMAIL_MAX_ENVELOPE_BYTES, CURSOR_TTL_MS = 60_000;
const messages = { GMAIL_SLOT_INPUT: "Check the private Gmail connection journal fields.",
  GMAIL_SLOT_REGISTRY: "A current exact native Gmail registry permit is required.",
  GMAIL_SLOT_ENCRYPTION: "Dedicated Gmail connection journal encryption is unavailable.",
  GMAIL_SLOT_STORAGE: "The encrypted Gmail connection journal needs administrator review. Saved data was preserved.",
  GMAIL_SLOT_MIGRATION: "The legacy Gmail journal requires quiescent migration before adding mailbox records.",
  GMAIL_SLOT_AMBIGUOUS: "Select an explicit Gmail record. Legacy access cannot select a mailbox collection.",
  GMAIL_SLOT_CONFLICT: "The Gmail connection changed. Reload before retrying.", GMAIL_SLOT_BUSY: "Gmail connection storage is busy. Retry shortly.",
  GMAIL_SLOT_CAPACITY: "The Gmail connection journal reached its bounded capacity.", GMAIL_SLOT_CURSOR: "The private Gmail maintenance cursor expired or is invalid." };
export class NativeGmailSlotStoreError extends Error {
  constructor(readonly code: keyof typeof messages, readonly statusCode = 409) { super(messages[code]); this.name = "NativeGmailSlotStoreError"; }
}
function fail(code: keyof typeof messages, status = 409): never { throw new NativeGmailSlotStoreError(code, status); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value); if (!parsed.success) fail("GMAIL_SLOT_INPUT", 400); return parsed.data;
}
const tenantDigest = (tenantId: string) => createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenantId])).digest("hex");
const comparable = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const queues = new Map<string, Promise<unknown>>();
type Context = { root: string; key: Buffer; keyId: string; now: () => number; registryProjects: Array<{ projectId: string; gateRoot: string }> };
const storedMetadata = new WeakMap<StoredDocument, { sha256: string; byteLength: number }>();
export type NativeGmailSlotStoreOptions = { root: string; env?: Record<string, string | undefined>; now?: () => number; registryProjects?: Array<{ projectId: string; gateRoot: string }> };
export type NativeGmailSlotRegistryWrite = { permit: NativeGoogleRegistryForwardPermit; instance: NativeGoogleRegistryInstance };
const writeReceipts = new WeakMap<StoredDocument, NativeGoogleRegistryWriteReceipt[]>();
export function nativeGmailSlotRegistryWriteReceipts(slot: StoredDocument) { return [...(writeReceipts.get(slot) || [])]; }
export type NativeGmailSlotScan = { items: NativeGmailSlot[]; visited: number; unavailable: number; nextCursor: string | null };
export type NativeGmailDocumentScan = { items: NativeGmailDocument[]; visited: number; unavailable: number; nextCursor: string | null };
function context(options: NativeGmailSlotStoreOptions): Context {
  if (!options || typeof options.root !== "string" || !isAbsolute(options.root) || options.root.length > 4096
    || /[\u0000-\u001f\u007f]/u.test(options.root) || resolve(options.root) === parse(resolve(options.root)).root) fail("GMAIL_SLOT_INPUT", 400);
  const root = resolve(options.root), source = options.env || process.env;
  const secret = source.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = source.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, now = options.now ?? Date.now;
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim()
    || /[\u0000-\u001f\u007f]/u.test(secret) || !envelopeSchema.shape.keyId.safeParse(keyId).success || typeof now !== "function") fail("GMAIL_SLOT_ENCRYPTION", 503);
  const registryProjects = checked(z.array(z.object({ projectId: label, gateRoot: z.string().refine(value => isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value)) }).strict()).max(20)
    .refine(values => new Set(values.map(value => value.projectId)).size === values.length), options.registryProjects || []).map(value => ({ ...value, gateRoot: resolve(value.gateRoot) }));
  return { root, keyId: keyId!, key: createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(secret).digest(), now, registryProjects };
}
function currentTime(ctx: Context) {
  const value = ctx.now(); if (!Number.isSafeInteger(value) || value < 1 || value > 8_640_000_000_000_000) fail("GMAIL_SLOT_INPUT", 400); return value;
}
async function safeRoot(ctx: Context, create: boolean) {
  const parsed = parse(ctx.root); let current = parsed.root;
  for (const segment of ctx.root.slice(parsed.root.length).split(sep).filter(Boolean)) {
    current = join(current, segment); let info;
    try { info = await lstat(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!create) return false;
      try { await mkdir(current, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory() || comparable(await realpath(current)) !== comparable(current)) fail("GMAIL_SLOT_STORAGE", 503);
  }
  return true;
}
async function safeLeaf(path: string, absent = false) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1 || comparable(await realpath(path)) !== comparable(path)) fail("GMAIL_SLOT_STORAGE", 503);
    return info;
  } catch (error) { if (absent && (error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
const aad = (value: Envelope) => Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", value.tenantDigest, value.documentRevision, value.keyId]));
function decoded(value: string) {
  const bytes = Buffer.from(value, "base64"); if (bytes.toString("base64") !== value) fail("GMAIL_SLOT_STORAGE", 503); return bytes;
}
async function readDigest(ctx: Context, hash: string, pending = false): Promise<StoredDocument | null> {
  if (!await safeRoot(ctx, false)) return null;
  const path = join(ctx.root, "gslot_" + hash + ".json" + (pending ? ".pending" : "")), before = await safeLeaf(path, true);
  if (!before) return null;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > 1 || info.size > MAX_ENVELOPE_BYTES || info.dev !== before.dev || info.ino !== before.ino) fail("GMAIL_SLOT_STORAGE", 503);
    const chunks: Buffer[] = []; let count = 0;
    while (true) {
      const chunk = Buffer.alloc(8192), read = await handle.read(chunk, 0, chunk.length, null);
      if (!read.bytesRead) break;
      count += read.bytesRead; if (count > MAX_ENVELOPE_BYTES) fail("GMAIL_SLOT_STORAGE", 503); chunks.push(chunk.subarray(0, read.bytesRead));
    }
    const after = await safeLeaf(path);
    if (!after || after.dev !== info.dev || after.ino !== info.ino) fail("GMAIL_SLOT_STORAGE", 503);
    const bytes = Buffer.concat(chunks), envelope = envelopeSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    if (envelope.tenantDigest !== hash || envelope.keyId !== ctx.keyId) fail("GMAIL_SLOT_STORAGE", 503);
    const iv = decoded(envelope.iv), tag = decoded(envelope.tag), ciphertext = decoded(envelope.ciphertext);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_STORAGE", 503);
    const decipher = createDecipheriv("aes-256-gcm", ctx.key, iv); decipher.setAAD(aad(envelope)); decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plain.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_STORAGE", 503);
    const slot = StoredDocumentSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(plain)));
    if (tenantDigest(slot.tenantId) !== hash || slot.revision !== envelope.documentRevision) fail("GMAIL_SLOT_STORAGE", 503);
    storedMetadata.set(slot, { sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length }); return slot;
  } finally { await handle.close(); }
}
async function pendingReceipt(ctx: Context, hash: string) {
  const current = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true); if (!pending) return null;
  const metadata = storedMetadata.get(pending)!;
  if (pending.revision !== (current?.revision || 0) + 1
    && !(current && pending.revision === current.revision && metadata.sha256 === storedMetadata.get(current)?.sha256)) fail("GMAIL_SLOT_STORAGE", 503);
  return { path: join(ctx.root, "gslot_" + hash + ".json.pending"), ...metadata };
}
async function clearPending(ctx: Context, hash: string, cleanup?: CleanupAuthorization) {
  const receipt = await pendingReceipt(ctx, hash); if (!receipt) return;
  const repeated = await pendingReceipt(ctx, hash);
  if (!repeated || repeated.sha256 !== receipt.sha256 || repeated.byteLength !== receipt.byteLength) fail("GMAIL_SLOT_STORAGE", 503);
  await safeRoot(ctx, false); await safeLeaf(receipt.path);
  if (cleanup) assertNativeGoogleRegistryCleanup(cleanup.capability, cleanup.expected);
  await unlink(receipt.path);
}
async function lock(ctx: Context, path: string) {
  const target = path + ".lock", deadline = performance.now() + 3000;
  while (true) {
    await safeRoot(ctx, false); await safeLeaf(target, true);
    try {
      const handle = await open(target, "wx", 0o600);
      return async () => { await handle.close(); await safeRoot(ctx, false); await safeLeaf(target); await unlink(target); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (performance.now() >= deadline) fail("GMAIL_SLOT_BUSY", 503);
      await delay(20);
    }
  }
}
async function syncDirectory(ctx: Context) {
  let handle;
  try { handle = await open(ctx.root, constants.O_RDONLY); await handle.sync(); }
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) throw error; }
  finally { await handle?.close(); }
}
type Publication = { token: NativeGoogleRegistryPublication; expected: NativeGoogleRegistryStoreExpected };
type CleanupAuthorization = { capability: NativeGoogleRegistryCleanupClaim["capability"]; expected: Parameters<typeof assertNativeGoogleRegistryCleanup>[1] };
async function write(ctx: Context, slot: StoredDocument, publications: Publication[] = [], cleanup?: CleanupAuthorization, pendingPolicy: "discard-authenticated" | "require-absent" = "discard-authenticated", assertAuthority?: () => void) {
  const plain = Buffer.from(JSON.stringify(slot)); if (plain.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_CAPACITY");
  const hash = tenantDigest(slot.tenantId), path = join(ctx.root, "gslot_" + hash + ".json"), pending = path + ".pending";
  const envelope: Envelope = { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: slot.revision,
    keyId: ctx.keyId, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", ctx.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  const serialized = JSON.stringify(envelopeSchema.parse(envelope)); if (Buffer.byteLength(serialized) > MAX_ENVELOPE_BYTES) fail("GMAIL_SLOT_CAPACITY");
  await safeRoot(ctx, false); await safeLeaf(path, true);
  if (pendingPolicy === "require-absent") { if (await pendingReceipt(ctx, hash)) fail("GMAIL_SLOT_STORAGE", 503); }
  else await clearPending(ctx, hash, cleanup);
  let handle, owned = false;
  try {
    handle = await open(pending, "wx", 0o600); owned = true; await handle.writeFile(serialized); await handle.sync(); await handle.close(); handle = undefined;
    await safeRoot(ctx, false); await safeLeaf(pending); await safeLeaf(path, true);
    for (const publication of publications) assertNativeGoogleRegistryPublication(publication.token, publication.expected);
    if (cleanup) assertNativeGoogleRegistryCleanup(cleanup.capability, cleanup.expected);
    assertAuthority?.();
    await rename(pending, path); await syncDirectory(ctx);
  } finally { await handle?.close(); if (owned) await unlink(pending).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}
function empty(tenantId: string): NativeGmailSlot {
  return { schemaVersion: 1, tenantId, revision: 0, version: 0, pendingVersion: 0, active: null, attempt: null, job: null };
}
function emptyDocument(tenantId: string): NativeGmailDocument { return { schemaVersion: 2, tenantId, revision: 0, records: [] }; }
async function sanitized<T>(work: () => Promise<T>) {
  try { return await work(); } catch (error) { if (error instanceof NativeGmailSlotStoreError) throw error;
    if ((error as { code?: string }).code === "GOOGLE_NATIVE_REGISTRY_PERMIT") fail("GMAIL_SLOT_REGISTRY"); return fail("GMAIL_SLOT_STORAGE", 503); }
}
function registryExpected(ctx: Context, instance: NativeGoogleRegistryInstance, expectedSlotRevision: number, purpose: "write" | "adopt" = "write"): NativeGoogleRegistryStoreExpected {
  const project = ctx.registryProjects.find(value => value.projectId === instance.projectId); if (!project) fail("GMAIL_SLOT_REGISTRY");
  return { projectId: instance.projectId, gateRoot: project.gateRoot, storageRoot: ctx.root, expectedSlotRevision, instance, purpose };
}
function providerFields(slot: RecordFields, component: "active" | "attempt") {
  if (component === "active") return slot.active ? nativeGmailRegistryActiveFields(slot.active) : null;
  return slot.attempt && (slot.attempt.expectedPrincipal || slot.attempt.candidate) ? nativeGmailRegistryAttemptFields(slot.attempt) : null;
}
function publicationsFor(ctx: Context, previous: StoredDocument, next: StoredDocument, supplied: NativeGmailSlotRegistryWrite[]) {
  const result: Publication[] = [], remaining = [...supplied];
  try {
    for (const record of records(next)) for (const component of ["active", "attempt"] as const) {
      const fields = providerFields(record.value, component); if (!fields) continue;
      const prior = records(previous).find(value => value.recordId === record.recordId && value.registryLocator === record.registryLocator)?.value;
      const before = prior ? providerFields(prior, component) : null, instance = record.value[component]!.registryInstance;
      if (before && nativeGoogleRegistryPayloadDigest(before) === nativeGoogleRegistryPayloadDigest(fields)
        && JSON.stringify(prior![component]!.registryInstance) === JSON.stringify(instance)) continue;
      if (!instance) fail("GMAIL_SLOT_REGISTRY");
      const index = remaining.findIndex(value => JSON.stringify(value.instance) === JSON.stringify(instance)); if (index < 0) fail("GMAIL_SLOT_REGISTRY");
      const supplied = remaining.splice(index, 1)[0], expected = registryExpected(ctx, instance, previous.revision);
      result.push({ token: consumeNativeGoogleRegistryForwardPermit(supplied.permit, expected), expected });
    }
    if (remaining.length) fail("GMAIL_SLOT_REGISTRY"); return result;
  } catch (error) { for (const item of result) closeNativeGoogleRegistryPublication(item.token); throw error; }
}

export function createNativeGmailSlotStore(options: NativeGmailSlotStoreOptions) {
  const ctx = context(options); currentTime(ctx);
  type ScanState = { directory: Dir; expiresAt: number; busy: boolean };
  const scans = new Map<string, ScanState>();
  async function close(cursor?: string) {
    if (cursor !== undefined && (typeof cursor !== "string" || !/^[a-f0-9]{64}$/u.test(cursor))) fail("GMAIL_SLOT_CURSOR", 400);
    const targets = cursor === undefined ? [...scans.keys()] : [cursor];
    for (const token of targets) {
      const state = scans.get(token); if (!state) continue;
      if (state.busy) fail("GMAIL_SLOT_BUSY", 503);
      scans.delete(token); await state.directory.close().catch(() => undefined);
    }
  }
  return {
    /** Read-only migration classification. Ordinary pending publication is never
     * adopted here; the existing startup recovery owns it. Fingerprints contain
     * ciphertext hashes, not decrypted journal data. */
    async inspectLegacyMigration(tenantIdInput: string, fieldsInput: { quiescent: true }) {
      const tenantId = checked(tenant, tenantIdInput); checked(z.object({ quiescent: z.literal(true) }).strict(), fieldsInput); currentTime(ctx);
      return sanitized(async () => {
        const hash = tenantDigest(tenantId), stored = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true);
        if (pending) await pendingReceipt(ctx, hash);
        let state: "none" | "migration" | "ordinary" = pending ? "ordinary" : "none";
        if (stored?.schemaVersion === 1 && pending?.schemaVersion === 2) {
          const next = { ...normalize(stored), revision: stored.revision + 1 };
          if (JSON.stringify(next) !== JSON.stringify(pending)) fail("GMAIL_SLOT_STORAGE", 503); state = "migration";
        } else if (stored?.schemaVersion === 2 && pending?.schemaVersion === 1) fail("GMAIL_SLOT_STORAGE", 503);
        const fingerprint = createHash("sha256").update(JSON.stringify([hash, stored ? storedMetadata.get(stored) : null, pending ? storedMetadata.get(pending) : null])).digest("hex");
        return { legacy: stored?.schemaVersion === 1, revision: stored?.revision || 0, pending: state, fingerprint };
      });
    },
    async readDocument(tenantIdInput: string): Promise<NativeGmailDocument> {
      const tenantId = checked(tenant, tenantIdInput); currentTime(ctx);
      return sanitized(async () => { const stored = await readDigest(ctx, tenantDigest(tenantId)); return stored ? normalize(stored) : emptyDocument(tenantId); });
    },
    async updateDocument(tenantIdInput: string, fieldsInput: { expectedRevision: number; registryWrites?: NativeGmailSlotRegistryWrite[] }, mutator: (draft: NativeGmailDocument) => void): Promise<NativeGmailDocument> {
      const tenantId = checked(tenant, tenantIdInput), fields = checked(z.object({ expectedRevision: integer,
        registryWrites: z.array(z.object({ permit: z.unknown(), instance: NativeGoogleRegistryInstanceSchema }).strict()).max(32).optional() }).strict(), fieldsInput);
      if (typeof mutator !== "function") fail("GMAIL_SLOT_INPUT", 400);
      currentTime(ctx);
      const path = join(ctx.root, "gslot_" + tenantDigest(tenantId) + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        await safeRoot(ctx, true); const release = await lock(ctx, path);
        try {
          const stored = await readDigest(ctx, tenantDigest(tenantId)) || emptyDocument(tenantId);
          if (stored.revision !== fields.expectedRevision) fail("GMAIL_SLOT_CONFLICT");
          if (!Number.isSafeInteger(stored.revision + 1)) fail("GMAIL_SLOT_CAPACITY");
          const draft = normalize(stored); let returned: unknown;
          try { returned = mutator(draft); } catch { fail("GMAIL_SLOT_INPUT", 400); }
          if (returned !== undefined) {
            if (returned && typeof (returned as { then?: unknown }).then === "function") void Promise.resolve(returned).catch(() => undefined);
            fail("GMAIL_SLOT_INPUT", 400);
          }
          if (draft.tenantId !== tenantId || draft.revision !== stored.revision) fail("GMAIL_SLOT_INPUT", 400);
          draft.revision++; const checkedDocument = checked(NativeGmailDocumentSchema, draft);
          let next: StoredDocument = checkedDocument;
          if (stored.schemaVersion === 1) {
            if (checkedDocument.records.length !== 1 || checkedDocument.records[0].registryLocator !== "legacy"
              || checkedDocument.records[0].recordId !== nativeGmailLegacyRecordId(tenantId)) fail("GMAIL_SLOT_MIGRATION");
            const { recordId: _recordId, registryLocator: _locator, ...value } = checkedDocument.records[0];
            next = checked(NativeGmailSlotSchema, { schemaVersion: 1, tenantId, revision: checkedDocument.revision, ...value });
          }
          const publications = publicationsFor(ctx, stored, next, fields.registryWrites as NativeGmailSlotRegistryWrite[] || []);
          try {
            currentTime(ctx); await write(ctx, next, publications);
            const receipts = publications.map(value => completeNativeGoogleRegistryPublication(value.token, value.expected, next.revision));
            const result = normalize(next); writeReceipts.set(result, receipts); return result;
          } finally { for (const publication of publications) closeNativeGoogleRegistryPublication(publication.token); }
        } finally { await release(); }
      }));
      queues.set(path, task); try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
    },
    /** Explicit startup/admin operation only, after independently quiescing all
     * writers. It changes no grants, caches, policies, approvals or registry refs. */
    async migrateLegacy(tenantIdInput: string, fieldsInput: { expectedRevision: number; quiescent: true }, assertAuthority?: () => void): Promise<NativeGmailDocument> {
      const tenantId = checked(tenant, tenantIdInput), fields = checked(z.object({ expectedRevision: integer, quiescent: z.literal(true) }).strict(), fieldsInput);
      if (assertAuthority !== undefined && typeof assertAuthority !== "function") fail("GMAIL_SLOT_INPUT", 400);
      assertAuthority?.();
      currentTime(ctx); const hash = tenantDigest(tenantId), path = join(ctx.root, "gslot_" + hash + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        await safeRoot(ctx, true); const release = await lock(ctx, path);
        try {
          assertAuthority?.();
          const stored = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true);
          if (!stored) { if (pending) fail("GMAIL_SLOT_STORAGE", 503); if (fields.expectedRevision !== 0) fail("GMAIL_SLOT_CONFLICT"); return emptyDocument(tenantId); }
          if (stored.schemaVersion === 2) {
            if (pending) fail("GMAIL_SLOT_STORAGE", 503);
            // A retry after atomic rename is idempotent even if the caller kept
            // the prior revision. No mutation or new encryption is performed.
            if (stored.revision !== fields.expectedRevision && stored.revision !== fields.expectedRevision + 1) fail("GMAIL_SLOT_CONFLICT");
            return normalize(stored);
          }
          if (stored.revision !== fields.expectedRevision) fail("GMAIL_SLOT_CONFLICT");
          if (!Number.isSafeInteger(stored.revision + 1)) fail("GMAIL_SLOT_CAPACITY");
          const next = checked(NativeGmailDocumentSchema, { ...normalize(stored), revision: stored.revision + 1 });
          if (pending) {
            // Only the exact authenticated v1 -> v2 transformation can be
            // resumed. Ordinary pending publication must use its own recovery.
            if (pending.schemaVersion !== 2 || JSON.stringify(pending) !== JSON.stringify(next)) fail("GMAIL_SLOT_STORAGE", 503);
            const receipt = await pendingReceipt(ctx, hash), repeated = await pendingReceipt(ctx, hash);
            if (!receipt || !repeated || receipt.sha256 !== repeated.sha256 || receipt.byteLength !== repeated.byteLength) fail("GMAIL_SLOT_STORAGE", 503);
            await safeLeaf(path); await safeLeaf(receipt.path); assertAuthority?.(); await rename(receipt.path, path); await syncDirectory(ctx);
          } else await write(ctx, next, [], undefined, "require-absent", assertAuthority);
          assertAuthority?.();
          return normalize(next);
        } finally { await release(); }
      }));
      queues.set(path, task); try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
    },
    async read(tenantIdInput: string): Promise<NativeGmailSlot> {
      const tenantId = checked(tenant, tenantIdInput); currentTime(ctx);
      return sanitized(async () => { const stored = await readDigest(ctx, tenantDigest(tenantId)) || empty(tenantId); if (stored.schemaVersion !== 1) fail("GMAIL_SLOT_AMBIGUOUS"); return stored; });
    },
    async update(tenantIdInput: string, fieldsInput: { expectedRevision: number; registryWrites?: NativeGmailSlotRegistryWrite[] }, mutator: (draft: NativeGmailSlot) => void): Promise<NativeGmailSlot> {
      const tenantId = checked(tenant, tenantIdInput), fields = checked(z.object({ expectedRevision: integer,
        registryWrites: z.array(z.object({ permit: z.unknown(), instance: NativeGoogleRegistryInstanceSchema }).strict()).max(2).optional() }).strict(), fieldsInput);
      if (typeof mutator !== "function") fail("GMAIL_SLOT_INPUT", 400);
      currentTime(ctx);
      const path = join(ctx.root, "gslot_" + tenantDigest(tenantId) + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        await safeRoot(ctx, true); const release = await lock(ctx, path);
        try {
          const stored = await readDigest(ctx, tenantDigest(tenantId)) || empty(tenantId);
          if (stored.schemaVersion !== 1) fail("GMAIL_SLOT_AMBIGUOUS");
          if (stored.revision !== fields.expectedRevision) fail("GMAIL_SLOT_CONFLICT");
          if (!Number.isSafeInteger(stored.revision + 1)) fail("GMAIL_SLOT_CAPACITY");
          const draft = structuredClone(stored); let returned: unknown;
          try { returned = mutator(draft); } catch { fail("GMAIL_SLOT_INPUT", 400); }
          if (returned !== undefined) {
            if (returned && typeof (returned as { then?: unknown }).then === "function") void Promise.resolve(returned).catch(() => undefined);
            fail("GMAIL_SLOT_INPUT", 400);
          }
          if (draft.tenantId !== tenantId || draft.revision !== stored.revision) fail("GMAIL_SLOT_INPUT", 400);
          draft.revision++; const next = checked(NativeGmailSlotSchema, draft); checked(StoredDocumentSchema, next);
          const publications = publicationsFor(ctx, stored, next, fields.registryWrites as NativeGmailSlotRegistryWrite[] || []);
          try {
            currentTime(ctx); await write(ctx, next, publications);
            const receipts = publications.map(value => completeNativeGoogleRegistryPublication(value.token, value.expected, next.revision));
            const result = structuredClone(next); writeReceipts.set(result, receipts); return result;
          } finally { for (const publication of publications) closeNativeGoogleRegistryPublication(publication.token); }
        } finally { await release(); }
      }));
      queues.set(path, task);
      try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
    },
    async cleanupRegistry(claimInput: NativeGoogleRegistryCleanupClaim) {
      const scope = checked(NativeGoogleRegistryCleanupScopeSchema, claimInput?.scope), capability = claimInput?.capability;
      if (scope.instance.kind !== "gmail") fail("GMAIL_SLOT_REGISTRY");
      const project = ctx.registryProjects.find(value => value.projectId === scope.projectId); if (!project) fail("GMAIL_SLOT_REGISTRY");
      const expected = { projectId: scope.projectId, gateRoot: project.gateRoot, storageRoot: ctx.root, instance: scope.instance, claimId: scope.claimId, registryEpoch: scope.registryEpoch };
      const assert = () => assertNativeGoogleRegistryCleanup(capability, expected); assert();
      const hash = scope.instance.slotDigest, path = join(ctx.root, "gslot_" + hash + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        assert(); await safeRoot(ctx, true); const release = await lock(ctx, path);
        try {
          assert(); const stored = await readDigest(ctx, hash) || empty(scope.instance.tenantId), pending = await readDigest(ctx, hash, true);
          await pendingReceipt(ctx, hash); assert();
          for (const slot of [stored, pending]) if (slot) for (const record of records(slot)) for (const component of ["active", "attempt"] as const) {
            if (providerFields(record.value, component) && !record.value[component]!.registryInstance) fail("GMAIL_SLOT_REGISTRY");
          }
          const component = scope.instance.component;
          const matches = (slot: StoredDocument | null) => { const value = slot ? recordForInstance(slot, scope.instance)?.value : null; return Boolean(value?.[component]?.registryInstance
            && JSON.stringify(value[component]!.registryInstance) === JSON.stringify(scope.instance)); };
          const inCurrent = matches(stored), inPending = matches(pending);
          if (pending) {
            const other = component === "active" ? "attempt" : "active", pendingTarget = recordForInstance(pending, scope.instance);
            // A new record may exist only in the unpublished pending file. Its
            // implicit prior state is empty, never an arbitrary sibling record.
            const currentTarget = recordForInstance(stored, scope.instance) || (stored.schemaVersion === 2 && pendingTarget?.registryLocator === "record"
              ? { ...pendingTarget, value: { version: 0, pendingVersion: 0, active: null, attempt: null, job: null } } : null);
            const siblings = (document: StoredDocument) => records(document).filter(record => record.recordId !== pendingTarget?.recordId);
            if (!inPending || !currentTarget || !pendingTarget || stored.schemaVersion !== pending.schemaVersion
              || JSON.stringify(siblings(pending)) !== JSON.stringify(siblings(stored))
              || JSON.stringify(pendingTarget.value[other]) !== JSON.stringify(currentTarget.value[other])
              || component === "attempt" && (pendingTarget.value.version !== currentTarget.value.version || JSON.stringify(pendingTarget.value.job) !== JSON.stringify(currentTarget.value.job))
              || component === "active" && pendingTarget.value.pendingVersion !== currentTarget.value.pendingVersion) fail("GMAIL_SLOT_REGISTRY");
          }
          assert(); await clearPending(ctx, hash, { capability, expected }); assert();
          if (!inCurrent && !inPending) return completeNativeGoogleRegistryCleanup(capability, expected, { outcome: "absent", slotRevision: stored.revision });
          const draft = structuredClone(stored);
          if (inCurrent) {
            const target = recordForInstance(draft, scope.instance)!.value;
            if (component === "active") { target.active = null; target.job = null; target.version++; }
            else { target.attempt = null; target.pendingVersion++; }
          }
          // A pending-only match still advances document CAS so an old permit
          // cannot publish after its uncommitted copy has been discarded.
          draft.revision++; const next = checked(StoredDocumentSchema, draft);
          await write(ctx, next, [], { capability, expected }); assert();
          if (await pendingReceipt(ctx, hash)) fail("GMAIL_SLOT_STORAGE", 503);
          return completeNativeGoogleRegistryCleanup(capability, expected, { outcome: "cleared", slotRevision: next.revision });
        } finally { await release(); }
      }));
      queues.set(path, task);
      try { return await task; } finally { closeNativeGoogleRegistryCleanup(capability); if (queues.get(path) === task) queues.delete(path); }
    },
    async adoptRegistry(input: NativeGmailSlotRegistryWrite & { expectedRevision: number }) {
      const instance = checked(NativeGoogleRegistryInstanceSchema, input?.instance), expectedRevision = checked(integer, input?.expectedRevision), permit = input?.permit;
      if (instance.kind !== "gmail") fail("GMAIL_SLOT_REGISTRY");
      const expected = registryExpected(ctx, instance, expectedRevision, "adopt"), path = join(ctx.root, "gslot_" + instance.slotDigest + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        await safeRoot(ctx, false); const release = await lock(ctx, path);
        let publication: NativeGoogleRegistryPublication | undefined;
        try {
          // Consume once under the leaf lock, before any provider decryption.
          publication = consumeNativeGoogleRegistryForwardPermit(permit, expected);
          assertNativeGoogleRegistryPublication(publication, expected);
          const stored = await readDigest(ctx, instance.slotDigest); if (!stored || stored.revision !== expectedRevision) fail("GMAIL_SLOT_CONFLICT");
          const target = recordForInstance(stored, instance), fields = target ? providerFields(target.value, instance.component) : null, value = target?.value[instance.component];
          if (!fields || !value || value.registryInstance || value.projectId !== instance.projectId || nativeGoogleRegistryPayloadDigest(fields) !== instance.payloadDigest) fail("GMAIL_SLOT_REGISTRY");
          const draft = structuredClone(stored); recordForInstance(draft, instance)!.value[instance.component]!.registryInstance = instance; draft.revision++;
          const next = checked(StoredDocumentSchema, draft); await write(ctx, next, [{ token: publication, expected }]);
          return completeNativeGoogleRegistryPublication(publication, expected, next.revision);
        } finally { if (publication) closeNativeGoogleRegistryPublication(publication); await release(); }
      }));
      queues.set(path, task); try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
    },
    async observeLegacyRegistry(claimInput: NativeGoogleRegistryCoverageClaim) {
      const scope = checked(NativeGoogleRegistryCoverageScopeSchema, claimInput?.scope), capability = claimInput?.capability;
      if (scope.namespace !== "gmail") fail("GMAIL_SLOT_REGISTRY");
      const project = ctx.registryProjects.find(value => value.projectId === scope.projectId);
      if (!project || comparable(scope.gateRoot) !== comparable(project.gateRoot) || comparable(scope.storageRoot) !== comparable(ctx.root)) fail("GMAIL_SLOT_REGISTRY");
      const assert = () => assertNativeGoogleRegistryCoverage(capability, scope); assert();
      try { return await sanitized(async () => {
        const observations: NativeGoogleRegistryLegacyObservation[] = []; let complete = true, unavailable = 0;
        if (await safeRoot(ctx, false)) {
          const directory = await opendir(ctx.root, { bufferSize: 8 });
          try { let visited = 0; for await (const entry of directory) {
            assert(); if (++visited > 2048) { complete = false; unavailable++; break; }
            // Only a typed Gmail child scan can defer this known counterpart
            // namespace to the mandatory YouTube child of the joint inventory.
            if (/^yslot_[a-f0-9]{64}\.json(?:\.(?:pending|lock))?$/u.test(entry.name)) continue;
            const match = /^gslot_([a-f0-9]{64})\.json$/u.exec(entry.name); if (!match) {
              const auxiliary = /^gslot_([a-f0-9]{64})\.json\.(pending|lock)$/u.exec(entry.name);
              if (!entry.isFile() || !auxiliary) { unavailable++; continue; }
              try {
                await safeLeaf(join(ctx.root, entry.name));
                if (auxiliary[2] === "pending") {
                  await pendingReceipt(ctx, auxiliary[1]); const pending = await readDigest(ctx, auxiliary[1], true);
                  if (pending && records(pending).some(record => ["active", "attempt"].some(component => {
                    const key = component as "active" | "attempt", value = record.value[key];
                    return value?.projectId === scope.projectId && providerFields(record.value, key) && !value.registryInstance;
                  }))) unavailable++;
                } else if (!await readDigest(ctx, auxiliary[1]) && !await readDigest(ctx, auxiliary[1], true)) unavailable++;
              } catch { unavailable++; }
              continue;
            }
            try {
              const slot = await readDigest(ctx, match[1]); assert(); if (!slot) { unavailable++; continue; }
              // Pending is authenticated separately but can never supply an
              // observation, identity adoption, or authorization evidence.
              await pendingReceipt(ctx, match[1]); assert();
              observationLoop: for (const record of records(slot)) for (const component of ["active", "attempt"] as const) {
                const value = record.value[component], fields = providerFields(record.value, component);
                if (!value || value.projectId !== scope.projectId || !fields || value.registryInstance) continue;
                const target = record.value;
                const binding = component === "active" ? target.active!.binding : target.attempt!.candidate?.binding
                  || (target.attempt!.intent === "reconnect" && target.active?.projectId === target.attempt!.projectId
                    && target.active.clientKey === target.attempt!.clientKey && target.active.binding.identity.principal.subject === target.attempt!.expectedPrincipal?.subject
                    && bindingAuthorizationId(target.active.binding) === target.attempt!.authorizationId ? target.active.binding : null);
                observations.push(issueNativeGoogleRegistryLegacyObservation(capability, scope, { tenantId: slot.tenantId, slotRevision: slot.revision,
                  ...(record.registryLocator === "record" ? { recordId: record.recordId } : {}), providerFields: fields, binding }));
                if (observations.length >= 1024) { complete = false; unavailable++; break observationLoop; }
              }
            } catch { unavailable++; }
            if (!complete) break;
          } } finally { await directory.close().catch(() => undefined); }
        }
        assert(); return { observations, complete, unavailable };
      }); } finally { closeNativeGoogleRegistryCoverage(capability); }
    },
    async inspectRegistryCoverage(claimInput: NativeGoogleRegistryCoverageClaim) {
      const scope = checked(NativeGoogleRegistryCoverageScopeSchema, claimInput?.scope), capability = claimInput?.capability;
      if (scope.namespace !== "gmail") fail("GMAIL_SLOT_REGISTRY");
      const project = ctx.registryProjects.find(value => value.projectId === scope.projectId);
      if (!project || comparable(scope.gateRoot) !== comparable(project.gateRoot) || comparable(scope.storageRoot) !== comparable(ctx.root)) fail("GMAIL_SLOT_REGISTRY");
      const assert = () => assertNativeGoogleRegistryCoverage(capability, scope); assert();
      try { return await sanitized(async () => {
        const instances = new Map<string, NativeGoogleRegistryInstance>(); let unavailable = 0, complete = true;
        const digests = new Set<string>();
        if (await safeRoot(ctx, false)) {
          const directory = await opendir(ctx.root, { bufferSize: 8 });
          try { let visited = 0; for await (const entry of directory) {
            assert(); if (++visited > 2048) { complete = false; unavailable++; break; }
            if (/^yslot_[a-f0-9]{64}\.json(?:\.(?:pending|lock))?$/u.test(entry.name)) continue;
            const match = /^gslot_([a-f0-9]{64})\.json(?:\.(?:pending|lock))?$/u.exec(entry.name);
            if (!entry.isFile() || !match) { unavailable++; continue; }
            try { await safeLeaf(join(ctx.root, entry.name)); digests.add(match[1]); } catch { unavailable++; }
          } } finally { await directory.close().catch(() => undefined); }
          for (const hash of digests) {
            assert(); try {
              const current = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true); await pendingReceipt(ctx, hash); assert();
              if (!current && !pending) { unavailable++; continue; }
              coverageLoop: for (const slot of [current, pending]) if (slot) for (const record of records(slot)) for (const component of ["active", "attempt"] as const) {
                const value = record.value[component]; if (!value || value.projectId !== scope.projectId || !providerFields(record.value, component)) continue;
                const instance = value.registryInstance;
                if (!instance) { unavailable++; continue; }
                const previous = instances.get(instance.instanceId);
                if (previous && JSON.stringify(previous) !== JSON.stringify(instance)) { unavailable++; continue; }
                instances.set(instance.instanceId, structuredClone(instance));
                if (instances.size > 1024) { complete = false; unavailable++; break coverageLoop; }
              }
            } catch { unavailable++; }
            if (!complete) break;
          }
        }
        assert(); return completeNativeGoogleRegistryCoverage(capability, scope, { instances: [...instances.values()].slice(0, 1024), complete, unavailable });
      }); } finally { closeNativeGoogleRegistryCoverage(capability); }
    },
    async scan(fieldsInput: { limit?: number; cursor?: string } = {}): Promise<NativeGmailSlotScan> {
      const fields = checked(z.object({ limit: z.number().int().min(1).max(20).default(20), cursor: digest.optional() }).strict(), fieldsInput);
      return sanitized(async () => {
        const at = currentTime(ctx);
        for (const [token, state] of scans) if (!state.busy && state.expiresAt <= at) await close(token);
        let cursor = fields.cursor, state = cursor ? scans.get(cursor) : undefined;
        if (cursor && !state) fail("GMAIL_SLOT_CURSOR", 400);
        if (!cursor) {
          if (scans.size >= 4) fail("GMAIL_SLOT_CAPACITY");
          if (!await safeRoot(ctx, false)) return { items: [], visited: 0, unavailable: 0, nextCursor: null };
          cursor = randomBytes(32).toString("hex"); state = { directory: await opendir(ctx.root, { bufferSize: 1 }), expiresAt: at + CURSOR_TTL_MS, busy: false };
          scans.set(cursor, state);
        }
        if (!state || state.busy) fail("GMAIL_SLOT_BUSY", 503);
        state.busy = true; const items: NativeGmailSlot[] = []; let visited = 0, unavailable = 0, done = false;
        try {
          await safeRoot(ctx, false);
          while (visited < fields.limit) {
            const entry = await state.directory.read(); if (!entry) { done = true; break; } visited++;
            const match = /^gslot_([a-f0-9]{64})\.json$/u.exec(entry.name); if (!match) continue;
            try { const item = await readDigest(ctx, match[1]); if (item?.schemaVersion === 1) items.push(item); else unavailable++; }
            catch { unavailable++; }
          }
          state.expiresAt = currentTime(ctx) + CURSOR_TTL_MS;
          return { items, visited, unavailable, nextCursor: done ? null : cursor };
        } catch (error) { done = true; throw error; }
        finally { state.busy = false; if (done) await close(cursor); }
      });
    },
    async scanDocuments(fieldsInput: { limit?: number; cursor?: string } = {}): Promise<NativeGmailDocumentScan> {
      const fields = checked(z.object({ limit: z.number().int().min(1).max(20).default(20), cursor: digest.optional() }).strict(), fieldsInput);
      return sanitized(async () => {
        const at = currentTime(ctx);
        for (const [token, state] of scans) if (!state.busy && state.expiresAt <= at) await close(token);
        let cursor = fields.cursor, state = cursor ? scans.get(cursor) : undefined;
        if (cursor && !state) fail("GMAIL_SLOT_CURSOR", 400);
        if (!cursor) {
          if (scans.size >= 4) fail("GMAIL_SLOT_CAPACITY");
          if (!await safeRoot(ctx, false)) return { items: [], visited: 0, unavailable: 0, nextCursor: null };
          cursor = randomBytes(32).toString("hex"); state = { directory: await opendir(ctx.root, { bufferSize: 1 }), expiresAt: at + CURSOR_TTL_MS, busy: false };
          scans.set(cursor, state);
        }
        if (!state || state.busy) fail("GMAIL_SLOT_BUSY", 503);
        state.busy = true; const items: NativeGmailDocument[] = []; let visited = 0, unavailable = 0, done = false;
        try {
          await safeRoot(ctx, false);
          while (visited < fields.limit) {
            const entry = await state.directory.read(); if (!entry) { done = true; break; } visited++;
            const match = /^gslot_([a-f0-9]{64})\.json$/u.exec(entry.name); if (!match) continue;
            try { const item = await readDigest(ctx, match[1]); if (item) items.push(normalize(item)); else unavailable++; }
            catch { unavailable++; }
          }
          state.expiresAt = currentTime(ctx) + CURSOR_TTL_MS;
          return { items, visited, unavailable, nextCursor: done ? null : cursor };
        } catch (error) { done = true; throw error; }
        finally { state.busy = false; if (done) await close(cursor); }
      });
    },
    close,
  };
}
export type NativeGmailSlotStore = ReturnType<typeof createNativeGmailSlotStore>;
export async function cleanupNativeGmailRegistry(claim: NativeGoogleRegistryCleanupClaim, options: NativeGmailSlotStoreOptions) {
  const store = createNativeGmailSlotStore(options); try { return await store.cleanupRegistry(claim); } finally { await store.close(); }
}
export async function inspectNativeGmailRegistryCoverage(claim: NativeGoogleRegistryCoverageClaim, options: NativeGmailSlotStoreOptions) {
  const store = createNativeGmailSlotStore(options); try { return await store.inspectRegistryCoverage(claim); } finally { await store.close(); }
}
export async function observeLegacyNativeGmailRegistry(claim: NativeGoogleRegistryCoverageClaim, options: NativeGmailSlotStoreOptions) {
  const store = createNativeGmailSlotStore(options); try { return await store.observeLegacyRegistry(claim); } finally { await store.close(); }
}
export async function adoptNativeGmailRegistry(input: NativeGmailSlotRegistryWrite & { expectedRevision: number }, options: NativeGmailSlotStoreOptions) {
  const store = createNativeGmailSlotStore(options); try { return await store.adoptRegistry(input); } finally { await store.close(); }
}

/** Private startup discovery only, after all writers have been independently
 * quiesced. Authentication supplies a bounded ciphertext cleanup receipt, never
 * mailbox access, tenant ownership, or permission to adopt a pending component. */
export async function inspectNativeGmailSlotPending(slotDigestInput: string, options: NativeGmailSlotStoreOptions & { quiescent: true }) {
  if (!options || options.quiescent !== true || Object.keys(options).some(key => !["root", "env", "now", "registryProjects", "quiescent"].includes(key))) fail("GMAIL_SLOT_INPUT", 400);
  const hash = checked(digest, slotDigestInput), { quiescent: _quiescent, ...storage } = options;
  const ctx = context(storage); currentTime(ctx); return sanitized(() => pendingReceipt(ctx, hash));
}
