/** Typed server-only YouTube connection journal. No provider tokens, comments,
 * analytics rows or profiles belong here. Provider-bearing fields require an
 * exact live registry publication; this store itself grants no account access. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { GoogleGrantBindingSchema, googleGrantBindingId } from "./google-grant-vault.js";
import { YouTubeWorkspaceBindingSchema } from "./youtube-workspace-cache.js";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";
import { NativeGoogleRegistryInstanceSchema, NativeGoogleRegistryCleanupScopeSchema, NativeGoogleRegistryCoverageScopeSchema,
  nativeYouTubeSlotDigest, nativeYouTubeRegistryActiveFields, nativeYouTubeRegistryAttemptFields, nativeGoogleRegistryPayloadDigest,
  nativeGoogleBindingFingerprint, consumeNativeGoogleRegistryForwardPermit, assertNativeGoogleRegistryPublication,
  completeNativeGoogleRegistryPublication, closeNativeGoogleRegistryPublication, assertNativeGoogleRegistryCleanup,
  completeNativeGoogleRegistryCleanup, closeNativeGoogleRegistryCleanup, assertNativeGoogleRegistryCoverage,
  completeNativeGoogleRegistryCoverage, closeNativeGoogleRegistryCoverage,
  issueNativeYouTubeRegistryLegacyObservation, type NativeYouTubeRegistryLegacyObservation,
  type NativeGoogleRegistryInstance, type NativeGoogleRegistryForwardPermit, type NativeGoogleRegistryPublication,
  type NativeGoogleRegistryWriteReceipt, type NativeGoogleRegistryStoreExpected, type NativeGoogleRegistryCleanupClaim,
  type NativeGoogleRegistryCoverageClaim } from "./native-google-registry.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.refine(value => value > 0);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u);
const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u), opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), digest = z.string().regex(/^[a-f0-9]{64}$/u);
const stamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), code = z.string().regex(/^[A-Za-z][A-Za-z0-9_:-]{0,99}$/u);
const principal = z.object({ issuer: z.literal("https://accounts.google.com"), subject: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u) }).strict();
const fence = z.object({ projectId: label, projectAuthEpoch: integer, registryRevision: integer }).strict();
const feature = z.enum(["youtube-inbox", "youtube-analytics"]);
const registryInstance = NativeGoogleRegistryInstanceSchema.refine((value): value is Extract<NativeGoogleRegistryInstance, { kind: "youtube" }> => value.kind === "youtube");
const authorizationUrl = z.string().min(1).max(8192).refine(value => {
  try { const url = new URL(value), keys = [...url.searchParams.keys()];
    return url.href === value && url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth" && !url.username && !url.password && !url.hash
      && keys.length === new Set(keys).size && keys.every(key => ["client_id", "redirect_uri", "response_type", "scope", "access_type", "prompt", "include_granted_scopes",
        "state", "nonce", "code_challenge", "code_challenge_method"].includes(key));
  } catch { return false; }
});
export const NativeYouTubeActiveSchema = z.object({ registryInstance: registryInstance.optional(), clientKey: label, projectId: label,
  binding: GoogleGrantBindingSchema, youtube: YouTubeWorkspaceBindingSchema, groupEpoch: integer, epoch: reference, feature,
  status: z.enum(["connected", "needs_reauthorization", "attention"]), committedRevision: integer, verifiedCredentialRevision: positive,
  lastSyncedAt: stamp.nullable(), lastErrorCode: code.nullable() }).strict();
export type NativeYouTubeActive = z.infer<typeof NativeYouTubeActiveSchema>;
export const NativeYouTubeInstallIntentSchema = z.object({ binding: GoogleGrantBindingSchema, youtube: YouTubeWorkspaceBindingSchema,
  expectedCredentialRevision: integer, expectedBindingRevision: integer, finalCredentialRevision: positive.optional(), groupEpoch: integer, epoch: reference,
  phase: z.enum(["vault", "refresh", "cache", "transfer", "retire", "publish"]), verifiedAt: stamp }).strict();
export type NativeYouTubeInstallIntent = z.infer<typeof NativeYouTubeInstallIntentSchema>;
export const NativeYouTubeAttemptSchema = z.object({ registryInstance: registryInstance.optional(), id: opaque, version: positive,
  phase: z.enum(["preparing", "pending", "exchanging", "installing", "completed", "failed", "cancelled"]), intent: z.enum(["connect", "reconnect"]),
  actorId: reference, sessionHash: digest, clientKey: label, projectId: label, clientConfigDigest: digest, feature, createdAt: stamp, expiresAt: stamp,
  expectedConnectionVersion: integer, expectedCredentialRevision: integer, expectedBindingRevision: integer,
  expectedPrincipal: principal.nullable(), expectedChannelId: channelId.nullable(), authorizationId: opaque,
  authorizationFence: fence.nullable(), stateDigest: digest.nullable(), authorizationUrl: authorizationUrl.nullable(), errorCode: code.nullable(),
  candidate: NativeYouTubeInstallIntentSchema.nullable() }).strict();
export type NativeYouTubeAttempt = z.infer<typeof NativeYouTubeAttemptSchema>;
export const NativeYouTubeJobSchema = z.object({ id: opaque, connectionVersion: integer, startedAt: stamp, expiresAt: stamp,
  phase: z.enum(["claimed", "fetching", "committing"]) }).strict();
export type NativeYouTubeJob = z.infer<typeof NativeYouTubeJobSchema>;
const recordSchema = z.object({ recordId: opaque, connectionVersion: integer, pendingVersion: integer,
  active: NativeYouTubeActiveSchema.nullable(), attempt: NativeYouTubeAttemptSchema.nullable(), job: NativeYouTubeJobSchema.nullable() }).strict();
export type NativeYouTubeConnectionRecord = z.infer<typeof recordSchema>;
function linked(binding: z.infer<typeof GoogleGrantBindingSchema>, youtube: z.infer<typeof YouTubeWorkspaceBindingSchema>, tenantId: string, projectId: string) {
  return binding.resourceType === "youtube_channel" && binding.tenantId === tenantId && binding.identity.projectId === projectId
    && binding.identity.authorizationContext?.kind === "youtube_channel" && binding.identity.authorizationContext.channelId === binding.resourceId
    && Boolean(binding.identity.authorizationContext.authorizationId) && youtube.tenantId === tenantId && youtube.channelId === binding.resourceId
    && youtube.principalId === binding.identity.principal.subject && youtube.connectionId === googleGrantBindingId(binding);
}
export const NativeYouTubeSlotSchema = z.object({ schemaVersion: z.literal(1), tenantId: tenant, revision: integer, records: z.array(recordSchema).max(20) }).strict().superRefine((slot, ctx) => {
  const invalid = () => ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid native YouTube journal links." });
  const ids = new Set<string>(), activeChannels = new Set<string>(), attemptIds = new Set<string>(), instanceIds = new Set<string>(), authorizationOwners = new Map<string, string>();
  for (const record of slot.records) {
    if (ids.has(record.recordId)) invalid(); ids.add(record.recordId);
    const { active, attempt, job } = record;
    if (active) {
      if (!linked(active.binding, active.youtube, slot.tenantId, active.projectId) || activeChannels.has(active.youtube.channelId)) invalid();
      activeChannels.add(active.youtube.channelId);
    }
    if (attempt) {
      if (attemptIds.has(attempt.id) || attempt.version !== record.pendingVersion || attempt.expectedConnectionVersion > record.connectionVersion
        || Date.parse(attempt.expiresAt) <= Date.parse(attempt.createdAt) || (attempt.authorizationFence && attempt.authorizationFence.projectId !== attempt.projectId)) invalid();
      attemptIds.add(attempt.id);
      if (attempt.authorizationUrl) { try { if (!attempt.stateDigest || createHash("sha256").update(new URL(attempt.authorizationUrl).searchParams.get("state") || "").digest("hex") !== attempt.stateDigest) invalid(); } catch { invalid(); } }
      if (attempt.candidate && (!linked(attempt.candidate.binding, attempt.candidate.youtube, slot.tenantId, attempt.projectId)
        || attempt.candidate.binding.identity.authorizationContext?.authorizationId !== attempt.authorizationId
        || attempt.expectedPrincipal && JSON.stringify(attempt.expectedPrincipal) !== JSON.stringify(attempt.candidate.binding.identity.principal)
        || attempt.expectedChannelId && attempt.expectedChannelId !== attempt.candidate.youtube.channelId)) invalid();
      if (active && attempt.intent === "reconnect" && !["completed", "failed", "cancelled"].includes(attempt.phase)
        && (attempt.projectId !== active.projectId || attempt.clientKey !== active.clientKey || !attempt.expectedPrincipal || !attempt.expectedChannelId
          || JSON.stringify(attempt.expectedPrincipal) !== JSON.stringify(active.binding.identity.principal) || attempt.expectedChannelId !== active.youtube.channelId)) invalid();
    }
    if (job && (!active || job.connectionVersion !== record.connectionVersion || Date.parse(job.expiresAt) <= Date.parse(job.startedAt)
      || Date.parse(job.expiresAt) > Date.parse(job.startedAt) + 300_000)) invalid();
    for (const authorizationId of [active?.binding.identity.authorizationContext?.authorizationId, attempt?.authorizationId]) if (authorizationId) {
      const owner = authorizationOwners.get(authorizationId); if (owner && owner !== record.recordId) invalid(); authorizationOwners.set(authorizationId, record.recordId);
    }
    for (const component of ["active", "attempt"] as const) {
      const value = record[component], instance = value?.registryInstance; if (!instance) continue;
      if (instanceIds.has(instance.instanceId)) invalid(); instanceIds.add(instance.instanceId);
      const fields = component === "active" ? nativeYouTubeRegistryActiveFields(record.active!) : nativeYouTubeRegistryAttemptFields(record.attempt!);
      const binding = component === "active" ? record.active!.binding : record.attempt!.candidate?.binding;
      if (instance.kind !== "youtube" || instance.recordId !== record.recordId || instance.tenantId !== slot.tenantId || instance.slotDigest !== nativeYouTubeSlotDigest(slot.tenantId)
        || instance.component !== component || instance.projectId !== value!.projectId || instance.payloadDigest !== nativeGoogleRegistryPayloadDigest(fields)
        || binding && instance.bindingFingerprint !== nativeGoogleBindingFingerprint(binding)
        || component === "attempt" && !record.attempt!.expectedPrincipal && !record.attempt!.candidate) invalid();
    }
  }
});
export type NativeYouTubeSlot = z.infer<typeof NativeYouTubeSlotSchema>;
export type NativeYouTubeSlotStoreOptions = { root: string; env?: Record<string, string | undefined>; now?: () => number; registryProjects?: Array<{ projectId: string; gateRoot: string }> };
export type NativeYouTubeConfigurationScan = { complete: true; slots: number; records: number;
  items: Array<{ projectId: string; clientKey: string; feature: NativeYouTubeActive["feature"]; component: "active" | "attempt" }> };
export type NativeYouTubeSlotRegistryWrite = { instance: Extract<NativeGoogleRegistryInstance, { kind: "youtube" }>; permit: NativeGoogleRegistryForwardPermit };
const writeReceipts = new WeakMap<NativeYouTubeSlot, NativeGoogleRegistryWriteReceipt[]>();
export function nativeYouTubeSlotRegistryWriteReceipts(slot: NativeYouTubeSlot) { return [...(writeReceipts.get(slot) || [])]; }
const MAX_PLAIN_BYTES = 512 * 1024, MAX_ENVELOPE_BYTES = 768 * 1024;
const envelopeSchema = z.object({ schemaVersion: z.literal(1), algorithm: z.literal("aes-256-gcm"), tenantDigest: digest, documentRevision: positive,
  keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u), iv: z.string().max(40), tag: z.string().max(40), ciphertext: z.string().max(MAX_ENVELOPE_BYTES) }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
type Context = { root: string; key: Buffer; keyId: string; now: () => number; registryProjects: Array<{ projectId: string; gateRoot: string }> };
const metadata = new WeakMap<NativeYouTubeSlot, { sha256: string; byteLength: number }>(), queues = new Map<string, Promise<unknown>>();
const messages = { YOUTUBE_SLOT_INPUT: "Check the private YouTube connection fields.", YOUTUBE_SLOT_ENCRYPTION: "Dedicated YouTube connection encryption is unavailable.",
  YOUTUBE_SLOT_STORAGE: "The encrypted YouTube connection journal needs review. Saved data was preserved.", YOUTUBE_SLOT_CONFLICT: "The YouTube connection changed. Reload before retrying.",
  YOUTUBE_SLOT_REGISTRY: "A current exact YouTube registry permit is required.", YOUTUBE_SLOT_CAPACITY: "The YouTube connection journal reached its bounded capacity.", YOUTUBE_SLOT_BUSY: "YouTube connection storage is busy. Retry shortly." };
export class NativeYouTubeSlotStoreError extends Error { constructor(readonly code: keyof typeof messages, readonly statusCode = 409) { super(messages[code]); this.name = "NativeYouTubeSlotStoreError"; } }
function fail(code: keyof typeof messages, status = 409): never { throw new NativeYouTubeSlotStoreError(code, status); }
function checked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> { const parsed = schema.safeParse(input); if (!parsed.success) fail("YOUTUBE_SLOT_INPUT", 400); return parsed.data; }
async function sanitized<T>(work: () => Promise<T>): Promise<T> { try { return await work(); } catch (error) {
  if (error instanceof NativeYouTubeSlotStoreError || (error as { code?: string }).code === "GOOGLE_NATIVE_REGISTRY_PERMIT") throw error; return fail("YOUTUBE_SLOT_STORAGE", 503);
} }
function context(options: NativeYouTubeSlotStoreOptions): Context {
  if (!options || typeof options.root !== "string" || !isAbsolute(options.root) || options.root.length > 4096 || /[\u0000-\u001f\u007f]/u.test(options.root)
    || resolve(options.root) === parse(resolve(options.root)).root) fail("YOUTUBE_SLOT_INPUT", 400);
  const root = resolve(options.root), env = { ...(options.env || process.env) }, secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, now = options.now ?? Date.now;
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret)
    || !envelopeSchema.shape.keyId.safeParse(keyId).success || typeof now !== "function") fail("YOUTUBE_SLOT_ENCRYPTION", 503);
  const registryProjects = checked(z.array(z.object({ projectId: label, gateRoot: z.string().min(1).max(4096).refine(value => isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value)) }).strict()).max(20)
    .refine(values => values.length === new Set(values.map(value => value.projectId)).size), options.registryProjects || []).map(value => ({ ...value, gateRoot: resolve(value.gateRoot) }));
  return { root, keyId: keyId!, key: createHash("sha256").update("phantomforce:native-youtube-slot:v1\0").update(secret).digest(), now, registryProjects };
}
const comparable = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const slotPath = (ctx: Context, hash: string, pending = false) => join(ctx.root, "yslot_" + checked(digest, hash) + ".json" + (pending ? ".pending" : ""));
const sameFile = (left: Stats, right: Stats) => right.isFile() && !right.isSymbolicLink() && right.nlink === 1 && left.dev === right.dev && left.ino === right.ino
  && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
async function safeRoot(ctx: Context, create: boolean) {
  await assertNativeGooglePrivateDirectory(ctx.root); const parsed = parse(ctx.root); let path = parsed.root;
  for (const segment of ctx.root.slice(parsed.root.length).split(sep).filter(Boolean)) {
    path = join(path, segment); let info;
    try { info = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; if (!create) return false;
      try { await mkdir(path, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; } info = await lstat(path); }
    if (!info.isDirectory() || info.isSymbolicLink() || comparable(await realpath(path)) !== comparable(path)) fail("YOUTUBE_SLOT_STORAGE", 503);
  }
  return true;
}
async function safeLeaf(path: string, absent = false) {
  try { const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || comparable(await realpath(path)) !== comparable(path)) fail("YOUTUBE_SLOT_STORAGE", 503); return info; }
  catch (error) { if (absent && (error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
const aad = (value: Envelope) => Buffer.from(JSON.stringify(["phantomforce.native-youtube-slot.v1", value.tenantDigest, value.documentRevision, value.keyId]));
function decoded(value: string) { const result = Buffer.from(value, "base64"); if (!value || result.toString("base64") !== value) fail("YOUTUBE_SLOT_STORAGE", 503); return result; }
async function readDigest(ctx: Context, hash: string, pending = false): Promise<NativeYouTubeSlot | null> {
  if (!await safeRoot(ctx, false)) return null; const path = slotPath(ctx, hash, pending), before = await safeLeaf(path, true); if (!before) return null;
  if (before.size > MAX_ENVELOPE_BYTES) fail("YOUTUBE_SLOT_STORAGE", 503);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(before, await handle.stat())) fail("YOUTUBE_SLOT_STORAGE", 503);
    const chunks: Buffer[] = []; let bytes = 0;
    for (;;) { const buffer = Buffer.alloc(16384), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break; bytes += part.bytesRead;
      if (bytes > MAX_ENVELOPE_BYTES) fail("YOUTUBE_SLOT_STORAGE", 503); chunks.push(buffer.subarray(0, part.bytesRead)); }
    if (!sameFile(before, await handle.stat()) || !sameFile(before, (await safeLeaf(path))!)) fail("YOUTUBE_SLOT_STORAGE", 503);
    await safeRoot(ctx, false);
    const bytesRead = Buffer.concat(chunks), envelope = envelopeSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytesRead)));
    if (envelope.tenantDigest !== hash || envelope.keyId !== ctx.keyId) fail("YOUTUBE_SLOT_STORAGE", 503);
    const iv = decoded(envelope.iv), tag = decoded(envelope.tag), ciphertext = decoded(envelope.ciphertext);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > MAX_PLAIN_BYTES) fail("YOUTUBE_SLOT_STORAGE", 503);
    const decipher = createDecipheriv("aes-256-gcm", ctx.key, iv); decipher.setAAD(aad(envelope)); decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]); if (plain.length > MAX_PLAIN_BYTES) fail("YOUTUBE_SLOT_STORAGE", 503);
    const slot = NativeYouTubeSlotSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(plain)));
    if (nativeYouTubeSlotDigest(slot.tenantId) !== hash || slot.revision !== envelope.documentRevision) fail("YOUTUBE_SLOT_STORAGE", 503);
    metadata.set(slot, { sha256: createHash("sha256").update(bytesRead).digest("hex"), byteLength: bytesRead.length }); return slot;
  } finally { await handle.close(); }
}
async function pendingReceipt(ctx: Context, hash: string) {
  const main = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true); if (!pending) return null;
  const bytes = metadata.get(pending)!;
  if (pending.revision !== (main?.revision || 0) + 1 && !(main && main.revision === pending.revision && metadata.get(main)?.sha256 === bytes.sha256)) fail("YOUTUBE_SLOT_STORAGE", 503);
  return { path: slotPath(ctx, hash, true), ...bytes };
}
async function removeVerifiedPending(ctx: Context, hash: string) {
  const before = await pendingReceipt(ctx, hash); if (!before) return;
  const after = await pendingReceipt(ctx, hash); if (!after || before.sha256 !== after.sha256 || before.byteLength !== after.byteLength) fail("YOUTUBE_SLOT_STORAGE", 503);
  await safeRoot(ctx, false); await safeLeaf(before.path); await unlink(before.path);
}
async function lock(ctx: Context, path: string) {
  const target = path + ".lock", deadline = performance.now() + 3000;
  for (;;) { await safeRoot(ctx, false); await safeLeaf(target, true);
    try { const handle = await open(target, "wx", 0o600), owned = await handle.stat();
      return async () => { await handle.close(); await safeRoot(ctx, false); const actual = await safeLeaf(target); if (!actual || !sameFile(owned, actual)) fail("YOUTUBE_SLOT_STORAGE", 503); await unlink(target); }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("YOUTUBE_SLOT_BUSY", 503); await delay(20); }
  }
}
async function syncDirectory(ctx: Context) {
  let handle: FileHandle | undefined; try { handle = await open(ctx.root, constants.O_RDONLY); await handle.sync(); }
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) throw error; }
  finally { await handle?.close(); }
}
type Publication = { token: NativeGoogleRegistryPublication; expected: NativeGoogleRegistryStoreExpected };
type CleanupAuthorization = { capability: NativeGoogleRegistryCleanupClaim["capability"]; expected: Parameters<typeof assertNativeGoogleRegistryCleanup>[1] };
async function write(ctx: Context, value: NativeYouTubeSlot, publications: Publication[] = [], cleanup?: CleanupAuthorization) {
  const slot = NativeYouTubeSlotSchema.parse(value), plain = Buffer.from(JSON.stringify(slot)); if (plain.length > MAX_PLAIN_BYTES) fail("YOUTUBE_SLOT_CAPACITY");
  const hash = nativeYouTubeSlotDigest(slot.tenantId), path = slotPath(ctx, hash), pending = slotPath(ctx, hash, true);
  const envelope: Envelope = { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: slot.revision, keyId: ctx.keyId,
    iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", ctx.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  const serialized = JSON.stringify(envelopeSchema.parse(envelope)); if (Buffer.byteLength(serialized) > MAX_ENVELOPE_BYTES) fail("YOUTUBE_SLOT_CAPACITY");
  await safeRoot(ctx, false); await safeLeaf(path, true);
  // Ordinary writes never discard an unrelated interrupted publication. Exact
  // cleanup or proven quiescent startup must resolve that pending copy first.
  if (await pendingReceipt(ctx, hash)) fail("YOUTUBE_SLOT_STORAGE", 503);
  let handle: FileHandle | undefined, owned: Stats | undefined;
  try {
    handle = await open(pending, "wx", 0o600); owned = await handle.stat(); await handle.writeFile(serialized); await handle.sync(); owned = await handle.stat(); await handle.close(); handle = undefined;
    await safeRoot(ctx, false); const actual = await safeLeaf(pending); if (!actual || !sameFile(owned, actual)) fail("YOUTUBE_SLOT_STORAGE", 503); await safeLeaf(path, true);
    for (const publication of publications) assertNativeGoogleRegistryPublication(publication.token, publication.expected);
    if (cleanup) assertNativeGoogleRegistryCleanup(cleanup.capability, cleanup.expected);
    await rename(pending, path); owned = undefined; await syncDirectory(ctx);
  } finally {
    if (handle) { owned = await handle.stat().catch(() => owned); await handle.close(); }
    if (owned) { const actual = await safeLeaf(pending, true); if (actual && sameFile(owned, actual)) await unlink(pending); }
  }
}
const empty = (tenantId: string): NativeYouTubeSlot => ({ schemaVersion: 1, tenantId, revision: 0, records: [] });
function next(value: number) { if (!Number.isSafeInteger(value + 1)) fail("YOUTUBE_SLOT_CAPACITY"); return value + 1; }
function providerFields(record: NativeYouTubeConnectionRecord, component: "active" | "attempt") {
  return component === "active" ? record.active ? nativeYouTubeRegistryActiveFields(record.active) : null
    : record.attempt && (record.attempt.expectedPrincipal || record.attempt.candidate) ? nativeYouTubeRegistryAttemptFields(record.attempt) : null;
}
function registryExpected(ctx: Context, instance: Extract<NativeGoogleRegistryInstance, { kind: "youtube" }>, expectedSlotRevision: number, purpose: "write" | "adopt" = "write"): NativeGoogleRegistryStoreExpected {
  const project = ctx.registryProjects.find(value => value.projectId === instance.projectId); if (!project) fail("YOUTUBE_SLOT_REGISTRY");
  return { projectId: instance.projectId, gateRoot: project.gateRoot, storageRoot: ctx.root, expectedSlotRevision, instance, purpose };
}
function publicationsFor(ctx: Context, previous: NativeYouTubeSlot, slot: NativeYouTubeSlot, recordId: string, supplied: NativeYouTubeSlotRegistryWrite[]) {
  const before = previous.records.find(value => value.recordId === recordId), record = slot.records.find(value => value.recordId === recordId), remaining = [...supplied], result: Publication[] = [];
  try { if (record) for (const component of ["active", "attempt"] as const) {
    const fields = providerFields(record, component); if (!fields) { if (record[component]?.registryInstance) delete record[component]!.registryInstance; continue; }
    const priorFields = before && providerFields(before, component), instance = record[component]!.registryInstance;
    if (priorFields && nativeGoogleRegistryPayloadDigest(priorFields) === nativeGoogleRegistryPayloadDigest(fields)
      && JSON.stringify(before![component]!.registryInstance) === JSON.stringify(instance)) continue;
    const index = remaining.findIndex(value => JSON.stringify(value.instance) === JSON.stringify(instance)); if (index < 0 || !instance) fail("YOUTUBE_SLOT_REGISTRY");
    const value = remaining.splice(index, 1)[0]!, expected = registryExpected(ctx, instance, previous.revision);
    result.push({ token: consumeNativeGoogleRegistryForwardPermit(value.permit, expected), expected });
  }
    if (remaining.length) fail("YOUTUBE_SLOT_REGISTRY"); return result;
  } catch (error) { for (const item of result) closeNativeGoogleRegistryPublication(item.token); throw error; }
}

const attemptPatchSchema = NativeYouTubeAttemptSchema.pick({ phase: true, expectedCredentialRevision: true, expectedBindingRevision: true, expectedPrincipal: true,
  expectedChannelId: true, authorizationFence: true, stateDigest: true, authorizationUrl: true, errorCode: true, candidate: true }).partial().strict().refine(value => Object.keys(value).length > 0);
const activePatchSchema = NativeYouTubeActiveSchema.pick({ status: true, committedRevision: true, verifiedCredentialRevision: true, lastSyncedAt: true, lastErrorCode: true }).partial().strict().refine(value => Object.keys(value).length > 0);
const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("begin_attempt"), attempt: NativeYouTubeAttemptSchema }).strict(),
  z.object({ type: z.literal("patch_attempt"), attemptId: opaque, attemptVersion: positive, patch: attemptPatchSchema }).strict(),
  z.object({ type: z.literal("publish_install"), attemptId: opaque, attemptVersion: positive, active: NativeYouTubeActiveSchema }).strict(),
  z.object({ type: z.literal("patch_active"), patch: activePatchSchema }).strict(),
  z.object({ type: z.literal("set_job"), expectedJobId: opaque.nullable(), job: NativeYouTubeJobSchema.nullable() }).strict(),
  z.object({ type: z.literal("clear_attempt"), attemptId: opaque, attemptVersion: positive }).strict(),
  z.object({ type: z.literal("clear_active"), bindingId: z.string().regex(/^ggb_[a-f0-9]{40}$/u) }).strict(),
  z.object({ type: z.literal("remove_empty") }).strict(),
]);
export type NativeYouTubeRecordCommand = z.infer<typeof commandSchema>;
export type NativeYouTubeRecordUpdate = { expectedRevision: number; expectedConnectionVersion: number; expectedPendingVersion: number; registryWrites?: NativeYouTubeSlotRegistryWrite[] };
const updateSchema = z.object({ expectedRevision: integer, expectedConnectionVersion: integer, expectedPendingVersion: integer,
  registryWrites: z.array(z.object({ instance: registryInstance, permit: z.unknown() }).strict()).max(2).optional() }).strict();
const terminal = (phase: NativeYouTubeAttempt["phase"]) => ["completed", "failed", "cancelled"].includes(phase);
function currentAttempt(record: NativeYouTubeConnectionRecord, id: string, version: number) {
  if (!record.attempt || record.attempt.id !== id || record.attempt.version !== version) fail("YOUTUBE_SLOT_CONFLICT"); return record.attempt;
}
function mutate(record: NativeYouTubeConnectionRecord, command: NativeYouTubeRecordCommand): boolean {
  if (command.type === "begin_attempt") {
    if (record.attempt && !terminal(record.attempt.phase) || command.attempt.phase !== "preparing" || command.attempt.version !== next(record.pendingVersion)
      || command.attempt.expectedConnectionVersion !== record.connectionVersion || command.attempt.candidate || command.attempt.authorizationUrl || command.attempt.stateDigest
      || command.attempt.intent === "connect" && record.active || command.attempt.intent === "reconnect" && !record.active) fail("YOUTUBE_SLOT_CONFLICT");
    record.pendingVersion = command.attempt.version; record.attempt = command.attempt; return false;
  }
  if (command.type === "patch_attempt") {
    const attempt = currentAttempt(record, command.attemptId, command.attemptVersion);
    if (attempt.expectedConnectionVersion !== record.connectionVersion || terminal(attempt.phase)) fail("YOUTUBE_SLOT_CONFLICT");
    const allowed: Record<NativeYouTubeAttempt["phase"], NativeYouTubeAttempt["phase"][]> = { preparing: ["preparing", "pending", "failed", "cancelled"], pending: ["pending", "exchanging", "failed", "cancelled"],
      exchanging: ["exchanging", "installing", "failed", "cancelled"], installing: ["installing", "failed", "cancelled"], completed: [], failed: [], cancelled: [] };
    if (command.patch.phase && !allowed[attempt.phase].includes(command.patch.phase)) fail("YOUTUBE_SLOT_CONFLICT");
    Object.assign(attempt, command.patch); return false;
  }
  if (command.type === "publish_install") {
    const attempt = currentAttempt(record, command.attemptId, command.attemptVersion), candidate = attempt.candidate, active = command.active;
    if (attempt.phase !== "installing" || attempt.expectedConnectionVersion !== record.connectionVersion || !candidate?.finalCredentialRevision
      || active.verifiedCredentialRevision !== candidate.finalCredentialRevision || active.feature !== attempt.feature || active.projectId !== attempt.projectId
      || active.clientKey !== attempt.clientKey || active.epoch !== candidate.epoch || active.groupEpoch !== candidate.groupEpoch || active.status !== "connected"
      || JSON.stringify(active.binding) !== JSON.stringify(candidate.binding) || JSON.stringify(active.youtube) !== JSON.stringify(candidate.youtube)) fail("YOUTUBE_SLOT_CONFLICT");
    record.active = active; record.connectionVersion = next(record.connectionVersion); record.job = null;
    attempt.phase = "completed"; attempt.authorizationUrl = null; attempt.errorCode = null; attempt.candidate!.phase = "publish"; return false;
  }
  if (command.type === "patch_active") { if (!record.active) fail("YOUTUBE_SLOT_CONFLICT"); Object.assign(record.active, command.patch); return false; }
  if (command.type === "set_job") {
    if ((record.job?.id || null) !== command.expectedJobId || command.job && command.job.connectionVersion !== record.connectionVersion) fail("YOUTUBE_SLOT_CONFLICT");
    record.job = command.job; return false;
  }
  if (command.type === "clear_attempt") { const attempt = currentAttempt(record, command.attemptId, command.attemptVersion); if (!terminal(attempt.phase)) fail("YOUTUBE_SLOT_CONFLICT"); record.attempt = null; record.pendingVersion = next(record.pendingVersion); return false; }
  if (command.type === "clear_active") { if (!record.active || googleGrantBindingId(record.active.binding) !== command.bindingId) fail("YOUTUBE_SLOT_CONFLICT"); record.active = null; record.job = null; record.connectionVersion = next(record.connectionVersion); return false; }
  if (record.active || record.attempt || record.job) fail("YOUTUBE_SLOT_CONFLICT"); return true;
}
async function withSlot<T>(ctx: Context, tenantId: string, work: () => Promise<T>) {
  const path = slotPath(ctx, nativeYouTubeSlotDigest(tenantId)), prior = queues.get(path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(() => sanitized(async () => { await safeRoot(ctx, true); const release = await lock(ctx, path); try { return await work(); } finally { await release(); } }));
  queues.set(path, task); try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
}
function attachWrites(slot: NativeYouTubeSlot, record: NativeYouTubeConnectionRecord, writes: NativeYouTubeSlotRegistryWrite[]) {
  for (const entry of writes) {
    const instance = entry.instance;
    if (instance.kind !== "youtube" || instance.tenantId !== slot.tenantId || instance.recordId !== record.recordId || instance.slotDigest !== nativeYouTubeSlotDigest(slot.tenantId)
      || !record[instance.component]) fail("YOUTUBE_SLOT_REGISTRY");
    record[instance.component]!.registryInstance = instance;
  }
}
export function createNativeYouTubeSlotStore(options: NativeYouTubeSlotStoreOptions) {
  const ctx = context(options); let closed = false;
  const check = () => { if (closed) fail("YOUTUBE_SLOT_CONFLICT"); };
  return {
    async read(tenantInput: string) { check(); const tenantId = checked(tenant, tenantInput); return sanitized(async () => structuredClone(await readDigest(ctx, nativeYouTubeSlotDigest(tenantId)) || empty(tenantId))); },
    async createRecord(tenantInput: string, input: { expectedRevision: number }) {
      check(); const tenantId = checked(tenant, tenantInput), fields = checked(z.object({ expectedRevision: integer }).strict(), input);
      return withSlot(ctx, tenantId, async () => { check(); const stored = await readDigest(ctx, nativeYouTubeSlotDigest(tenantId)) || empty(tenantId);
        if (stored.revision !== fields.expectedRevision) fail("YOUTUBE_SLOT_CONFLICT"); if (stored.records.length >= 20) fail("YOUTUBE_SLOT_CAPACITY");
        const recordId = randomBytes(32).toString("base64url"); stored.records.push({ recordId, connectionVersion: 0, pendingVersion: 0, active: null, attempt: null, job: null });
        stored.revision = next(stored.revision); check(); await write(ctx, stored); return { slot: structuredClone(stored), recordId };
      });
    },
    async updateRecord(tenantInput: string, recordInput: string, input: NativeYouTubeRecordUpdate, commandInput: NativeYouTubeRecordCommand): Promise<NativeYouTubeSlot> {
      check(); const tenantId = checked(tenant, tenantInput), recordId = checked(opaque, recordInput), fields = checked(updateSchema, input), command = checked(commandSchema, commandInput);
      const supplied = fields.registryWrites as NativeYouTubeSlotRegistryWrite[] || [];
      return withSlot(ctx, tenantId, async () => { check(); const stored = await readDigest(ctx, nativeYouTubeSlotDigest(tenantId)) || empty(tenantId), nextSlot = structuredClone(stored), record = nextSlot.records.find(value => value.recordId === recordId);
        if (stored.revision !== fields.expectedRevision || !record || record.connectionVersion !== fields.expectedConnectionVersion || record.pendingVersion !== fields.expectedPendingVersion) fail("YOUTUBE_SLOT_CONFLICT");
        const remove = mutate(record, command); if (remove) nextSlot.records = nextSlot.records.filter(value => value !== record); else attachWrites(nextSlot, record, supplied);
        nextSlot.revision = next(stored.revision); const publications = publicationsFor(ctx, stored, nextSlot, recordId, supplied);
        try { const checkedSlot = checked(NativeYouTubeSlotSchema, nextSlot); check(); await write(ctx, checkedSlot, publications);
          const receipts = publications.map(value => completeNativeGoogleRegistryPublication(value.token, value.expected, checkedSlot.revision));
          const result = structuredClone(checkedSlot); writeReceipts.set(result, receipts); return result;
        } finally { for (const publication of publications) closeNativeGoogleRegistryPublication(publication.token); }
      });
    },
    async cleanupRegistry(claimInput: NativeGoogleRegistryCleanupClaim) {
      check(); const scope = checked(NativeGoogleRegistryCleanupScopeSchema, claimInput?.scope), capability = claimInput?.capability, instance = scope.instance;
      if (instance.kind !== "youtube") fail("YOUTUBE_SLOT_REGISTRY");
      const project = ctx.registryProjects.find(value => value.projectId === scope.projectId); if (!project) fail("YOUTUBE_SLOT_REGISTRY");
      const expected = { projectId: scope.projectId, gateRoot: project.gateRoot, storageRoot: ctx.root, instance, claimId: scope.claimId, registryEpoch: scope.registryEpoch };
      const assert = () => { check(); assertNativeGoogleRegistryCleanup(capability, expected); }; assert();
      try { return await withSlot(ctx, instance.tenantId, async () => {
        assert(); const hash = instance.slotDigest, stored = await readDigest(ctx, hash) || empty(instance.tenantId), pending = await readDigest(ctx, hash, true); await pendingReceipt(ctx, hash); assert();
        const current = stored.records.find(value => value.recordId === instance.recordId), staged = pending?.records.find(value => value.recordId === instance.recordId), component = instance.component;
        const matches = (record: NativeYouTubeConnectionRecord | undefined) => Boolean(record?.[component]?.registryInstance && JSON.stringify(record[component]!.registryInstance) === JSON.stringify(instance));
        const inCurrent = matches(current), inPending = matches(staged);
        // A single pending file contains every record. Never discard a newer
        // channel, unrelated attempt/job or generation under this instance cap.
        if (pending) {
          const other = component === "active" ? "attempt" : "active";
          if (!inPending || JSON.stringify(stored.records.filter(value => value.recordId !== instance.recordId)) !== JSON.stringify(pending.records.filter(value => value.recordId !== instance.recordId))
            || !current || !staged || JSON.stringify(current[other]) !== JSON.stringify(staged[other])
            || component === "active" && current.pendingVersion !== staged.pendingVersion
            || component === "attempt" && (current.connectionVersion !== staged.connectionVersion || JSON.stringify(current.job) !== JSON.stringify(staged.job))) fail("YOUTUBE_SLOT_REGISTRY");
        }
        for (const slot of [stored, pending]) if (slot) for (const record of slot.records) for (const selected of ["active", "attempt"] as const)
          if (providerFields(record, selected) && !record[selected]!.registryInstance) fail("YOUTUBE_SLOT_REGISTRY");
        assert(); if (pending) await removeVerifiedPending(ctx, hash); assert();
        if (!inCurrent && !inPending) return completeNativeGoogleRegistryCleanup(capability, expected, { outcome: "absent", slotRevision: stored.revision });
        const nextSlot = structuredClone(stored), record = nextSlot.records.find(value => value.recordId === instance.recordId);
        if (inCurrent && record) { if (component === "active") { record.active = null; record.job = null; record.connectionVersion = next(record.connectionVersion); }
          else { record.attempt = null; record.pendingVersion = next(record.pendingVersion); } }
        nextSlot.revision = next(stored.revision); assert(); await write(ctx, nextSlot, [], { capability, expected }); assert();
        if (await pendingReceipt(ctx, hash)) fail("YOUTUBE_SLOT_STORAGE", 503); assert();
        return completeNativeGoogleRegistryCleanup(capability, expected, { outcome: "cleared", slotRevision: nextSlot.revision });
      }); } finally { closeNativeGoogleRegistryCleanup(capability); }
    },
    async adoptRegistry(input: NativeYouTubeSlotRegistryWrite & { expectedRevision: number }) {
      check(); const instance = checked(registryInstance, input?.instance), revision = checked(integer, input?.expectedRevision), permit = input?.permit,
        expected = registryExpected(ctx, instance, revision, "adopt");
      return withSlot(ctx, instance.tenantId, async () => { let publication: NativeGoogleRegistryPublication | undefined;
        try { publication = consumeNativeGoogleRegistryForwardPermit(permit, expected); assertNativeGoogleRegistryPublication(publication, expected);
          const stored = await readDigest(ctx, instance.slotDigest), record = stored?.records.find(value => value.recordId === instance.recordId);
          if (!stored || stored.revision !== revision) fail("YOUTUBE_SLOT_CONFLICT"); const value = record?.[instance.component], fields = record && providerFields(record, instance.component);
          if (!value || !fields || value.registryInstance || value.projectId !== instance.projectId || nativeGoogleRegistryPayloadDigest(fields) !== instance.payloadDigest) fail("YOUTUBE_SLOT_REGISTRY");
          value.registryInstance = instance; stored.revision = next(stored.revision); await write(ctx, stored, [{ token: publication, expected }]);
          return completeNativeGoogleRegistryPublication(publication, expected, stored.revision);
        } finally { if (publication) closeNativeGoogleRegistryPublication(publication); }
      });
    },
    async inspectRegistryCoverage(claimInput: NativeGoogleRegistryCoverageClaim) { check(); return inspectCoverage(ctx, claimInput); },
    async observeLegacyRegistry(claimInput: NativeGoogleRegistryCoverageClaim) { check(); return observeLegacy(ctx, claimInput); },
    async scanConfiguration(): Promise<NativeYouTubeConfigurationScan> { check(); return scanConfiguration(ctx, check); },
    async close() { closed = true; },
  };
}
export type NativeYouTubeSlotStore = ReturnType<typeof createNativeYouTubeSlotStore>;

/** Configuration guard metadata only. The service must already pause/drain BOTH
 * runtimes and independently inspect Gmail and coordinator coverage. This does
 * not prove quiescence, authorize mutation, or expose provider/record locators. */
async function scanConfiguration(ctx: Context, assertOpen: () => void): Promise<NativeYouTubeConfigurationScan> {
  return sanitized(async () => {
    const result: NativeYouTubeConfigurationScan = { complete: true, slots: 0, records: 0, items: [] };
    if (!await safeRoot(ctx, false)) { assertOpen(); return result; }
    const directory = await opendir(ctx.root, { bufferSize: 8 });
    try { let visited = 0; for await (const entry of directory) {
      assertOpen(); if (++visited > 2048) fail("YOUTUBE_SLOT_CAPACITY");
      const counterpart = /^gslot_[a-f0-9]{64}\.json(?:\.(?:pending|lock))?$/u.test(entry.name), main = /^yslot_([a-f0-9]{64})\.json$/u.exec(entry.name),
        auxiliary = /^yslot_[a-f0-9]{64}\.json\.(?:pending|lock)$/u.test(entry.name);
      if (!entry.isFile() || !counterpart && !main && !auxiliary) fail("YOUTUBE_SLOT_STORAGE", 503);
      await safeLeaf(join(ctx.root, entry.name)); assertOpen();
      if (counterpart) continue; // The independent authenticated Gmail guard owns it.
      if (auxiliary) fail("YOUTUBE_SLOT_CONFLICT");
      const slot = await readDigest(ctx, main![1]!); assertOpen(); if (!slot) fail("YOUTUBE_SLOT_STORAGE", 503);
      result.slots++; result.records += slot.records.length;
      for (const record of slot.records) {
        if (record.job || record.attempt && !terminal(record.attempt.phase)) fail("YOUTUBE_SLOT_CONFLICT");
        for (const component of ["active", "attempt"] as const) {
          const value = record[component]; if (!value) continue;
          if (!ctx.registryProjects.some(row => row.projectId === value.projectId)) fail("YOUTUBE_SLOT_STORAGE", 503);
          result.items.push({ projectId: value.projectId, clientKey: value.clientKey, feature: value.feature, component });
          if (result.items.length > 1024) fail("YOUTUBE_SLOT_CAPACITY");
        }
      }
    } } finally { await directory.close().catch(() => undefined); }
    assertOpen(); return result;
  });
}

function coverageContext(ctx: Context, input: NativeGoogleRegistryCoverageClaim) {
  const scope = checked(NativeGoogleRegistryCoverageScopeSchema, input?.scope), capability = input?.capability,
    project = ctx.registryProjects.find(value => value.projectId === scope.projectId);
  if (scope.namespace !== "youtube" || !project || comparable(scope.storageRoot) !== comparable(ctx.root) || comparable(scope.gateRoot) !== comparable(project.gateRoot)) fail("YOUTUBE_SLOT_REGISTRY");
  const assert = () => assertNativeGoogleRegistryCoverage(capability, scope); assert(); return { scope, capability, assert };
}
async function inventory(ctx: Context, assert: () => unknown) {
  const hashes = new Set<string>(); let complete = true, unavailable = 0;
  if (await safeRoot(ctx, false)) {
    const directory = await opendir(ctx.root, { bufferSize: 8 });
    try { let visited = 0; for await (const entry of directory) {
      assert(); if (++visited > 2048) { complete = false; unavailable++; break; }
      const counterpart = /^gslot_[a-f0-9]{64}\.json(?:\.(?:pending|lock))?$/u.test(entry.name), own = /^yslot_([a-f0-9]{64})\.json(?:\.(?:pending|lock))?$/u.exec(entry.name);
      if (!entry.isFile() || (!counterpart && !own)) { unavailable++; continue; }
      try { await safeLeaf(join(ctx.root, entry.name)); if (own) hashes.add(own[1]!); } catch { unavailable++; }
    } } finally { await directory.close().catch(() => undefined); }
  }
  assert(); return { hashes, complete, unavailable };
}
async function inspectCoverage(ctx: Context, input: NativeGoogleRegistryCoverageClaim) {
  const { scope, capability, assert } = coverageContext(ctx, input);
  try { return await sanitized(async () => {
    const listing = await inventory(ctx, assert), instances = new Map<string, NativeGoogleRegistryInstance>(), mains = new Map<string, NativeGoogleRegistryInstance>();
    let { complete, unavailable } = listing;
    for (const hash of listing.hashes) {
      assert(); try {
        const current = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true); await pendingReceipt(ctx, hash); assert();
        if (!current && !pending) { unavailable++; continue; }
        for (const slot of [current, pending]) if (slot) for (const record of slot.records) for (const component of ["active", "attempt"] as const) {
          const value = record[component]; if (!value || !providerFields(record, component)) continue;
          if (!ctx.registryProjects.some(row => row.projectId === value.projectId)) { unavailable++; continue; }
          if (value.projectId !== scope.projectId) continue;
          const instance = value.registryInstance; if (!instance) { unavailable++; continue; }
          const previous = instances.get(instance.instanceId); if (previous && JSON.stringify(previous) !== JSON.stringify(instance)) { unavailable++; continue; }
          instances.set(instance.instanceId, structuredClone(instance)); if (slot === current) mains.set(instance.instanceId, structuredClone(instance));
          if (instances.size > 1024) { complete = false; unavailable++; break; }
        }
      } catch { unavailable++; }
      if (!complete) break;
    }
    assert(); return completeNativeGoogleRegistryCoverage(capability, scope, { instances: [...instances.values()].slice(0, 1024),
      committedMainInstances: [...mains.values()].slice(0, 1024), complete, unavailable });
  }); } finally { closeNativeGoogleRegistryCoverage(capability); }
}
async function observeLegacy(ctx: Context, input: NativeGoogleRegistryCoverageClaim) {
  const { scope, capability, assert } = coverageContext(ctx, input);
  try { return await sanitized(async () => {
    const listing = await inventory(ctx, assert), observations: NativeYouTubeRegistryLegacyObservation[] = []; let { complete, unavailable } = listing;
    for (const hash of listing.hashes) {
      assert(); try {
        const current = await readDigest(ctx, hash), pending = await readDigest(ctx, hash, true); await pendingReceipt(ctx, hash); assert();
        if (!current && !pending) { unavailable++; continue; }
        // Pending is authenticated but can never mint an adoption observation.
        if (pending) for (const record of pending.records) for (const component of ["active", "attempt"] as const) {
          const value = record[component]; if (value?.projectId === scope.projectId && providerFields(record, component) && !value.registryInstance) unavailable++;
        }
        if (current) for (const record of current.records) for (const component of ["active", "attempt"] as const) {
          const value = record[component], fields = providerFields(record, component); if (!value || value.projectId !== scope.projectId || !fields || value.registryInstance) continue;
          const attempt = record.attempt, active = record.active;
          const binding = component === "active" ? record.active!.binding : attempt!.candidate?.binding
            || (attempt!.intent === "reconnect" && active && active.projectId === attempt!.projectId && active.clientKey === attempt!.clientKey
              && JSON.stringify(active.binding.identity.principal) === JSON.stringify(attempt!.expectedPrincipal) && active.youtube.channelId === attempt!.expectedChannelId
              && active.binding.identity.authorizationContext?.authorizationId === attempt!.authorizationId ? active.binding : null);
          observations.push(issueNativeYouTubeRegistryLegacyObservation(capability, scope, { tenantId: current.tenantId, recordId: record.recordId, slotRevision: current.revision, providerFields: fields, binding }));
          if (observations.length >= 1024) { complete = false; unavailable++; break; }
        }
      } catch { unavailable++; }
      if (!complete) break;
    }
    assert(); return { observations, complete, unavailable };
  }); } finally { closeNativeGoogleRegistryCoverage(capability); }
}
/** Startup-only private metadata. The caller proves all native writers stopped;
 * no record/tenant/principal, provider result or authorization is returned. */
export async function inspectNativeYouTubeSlotCurrent(hashInput: string, options: NativeYouTubeSlotStoreOptions & { quiescent: true }) {
  const hash = checked(digest, hashInput); if (options.quiescent !== true) fail("YOUTUBE_SLOT_INPUT", 400);
  const ctx = context(options); return sanitized(async () => { const value = await readDigest(ctx, hash); return value ? { path: slotPath(ctx, hash), ...metadata.get(value)! } : null; });
}
export async function inspectNativeYouTubeSlotPending(hashInput: string, options: NativeYouTubeSlotStoreOptions & { quiescent: true }) {
  const hash = checked(digest, hashInput); if (options.quiescent !== true) fail("YOUTUBE_SLOT_INPUT", 400);
  const ctx = context(options); return sanitized(() => pendingReceipt(ctx, hash));
}
export async function cleanupNativeYouTubeRegistry(claim: NativeGoogleRegistryCleanupClaim, options: NativeYouTubeSlotStoreOptions) {
  const store = createNativeYouTubeSlotStore(options); try { return await store.cleanupRegistry(claim); } finally { await store.close(); }
}
export async function inspectNativeYouTubeRegistryCoverage(claim: NativeGoogleRegistryCoverageClaim, options: NativeYouTubeSlotStoreOptions) {
  const store = createNativeYouTubeSlotStore(options); try { return await store.inspectRegistryCoverage(claim); } finally { await store.close(); }
}
export async function observeLegacyNativeYouTubeRegistry(claim: NativeGoogleRegistryCoverageClaim, options: NativeYouTubeSlotStoreOptions) {
  const store = createNativeYouTubeSlotStore(options); try { return await store.observeLegacyRegistry(claim); } finally { await store.close(); }
}
export async function adoptNativeYouTubeRegistry(input: NativeYouTubeSlotRegistryWrite & { expectedRevision: number }, options: NativeYouTubeSlotStoreOptions) {
  const store = createNativeYouTubeSlotStore(options); try { return await store.adoptRegistry(input); } finally { await store.close(); }
}
