/** Encrypted Gmail cache primitive. Every API is trusted server-only; no route,
 * credential, billing, or ordinary tenant membership is an authorization grant.
 * Call only inside the exact live parent project gate, with its scoped capability.
 * The authorization callback must resolve current server policy and may not
 * acquire a parent project/resource lock from inside the cache's family gate.
 * Locks are never stolen by age. Controlled crash-lock recovery is an activation
 * precondition; blocked journal state remains authoritative during recovery. */
import type { GmailInboxBinding, GmailInboxCursor, GmailInboxItem, GmailInboxLabelChange } from "./gmail-inbox-reader.js";
import { assertGoogleGrantCapability, type GoogleGrantGateCapability } from "./google-grant-lifecycle-gate.js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertNativeGooglePrivateDirectory } from "./native-gmail-encryption.js";

export type GmailMailboxResource = Omit<GmailInboxBinding, "revision">;
export type GmailMailboxOperation = "activate_epoch" | "read" | "sync" | "triage" | "purge";
export type GmailMailboxAuthorizationRequest = {
  actorId: string; resource: GmailMailboxResource; bindingRevision: string; operation: GmailMailboxOperation; epoch: string;
};
export type GmailMailboxPermit = GmailMailboxAuthorizationRequest & { policyRevision: string };
export type GmailMailboxCacheOptions = {
  root?: string; env?: Record<string, string | undefined>; now?: () => number; actorId: string;
  projectId: string; groupId: string; groupEpoch: number; gateRoot: string; capability: GoogleGrantGateCapability;
  authorize: (request: GmailMailboxAuthorizationRequest) => GmailMailboxPermit | Promise<GmailMailboxPermit>;
};

const safeReference = (max: number) => z.string().min(1).max(max).refine(value => !/[\s\u0000-\u001f\u007f]/u.test(value));
const opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const stamp = z.string().datetime({ offset: true });
const historyId = z.string().regex(/^[1-9][0-9]{0,39}$/u);
const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const mailbox = z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u);
const resourceSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), connectionId: safeReference(180), principalId: safeReference(256), mailboxEmail: mailbox }).strict();
const bindingSchema = resourceSchema.extend({ revision: safeReference(180) }).strict();
const cursorSchema = bindingSchema.extend({ historyId }).strict();
const operationSchema = z.enum(["activate_epoch", "read", "sync", "triage", "purge"]);
const requestSchema = z.object({ actorId: safeReference(180), resource: resourceSchema, bindingRevision: safeReference(180), operation: operationSchema, epoch: opaque }).strict();
const permitSchema = requestSchema.extend({ policyRevision: z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u) }).strict();
const text = (max: number) => z.string().max(max);
const labels = z.array(messageId).max(200).refine(values => new Set(values).size === values.length);
const itemSchema = z.object({ id: messageId, sourceId: text(500), threadId: messageId, historyId, mailboxEmail: mailbox,
  subject: text(1000), body: text(12000), bodyState: z.enum(["plain", "snippet", "unavailable"]), bodyTruncated: z.boolean(),
  headers: z.object({ from: text(1000), to: text(1000), cc: text(1000), bcc: text(1000).optional(), replyTo: text(1000), date: text(1000), messageId: text(1000), inReplyTo: text(1000) }).strict(),
  labels, occurredAt: stamp }).strict();
const labelChangeSchema = z.object({ messageId, threadId: messageId, historyId, added: labels, removed: labels }).strict();
const triageSchema = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: safeReference(120), assignee: text(180), notes: text(6000) }).strict();
export type GmailMailboxTriage = z.infer<typeof triageSchema>;
const cachedItemSchema = z.object({ message: itemSchema, version: revision.refine(value => value > 0), triage: triageSchema, updatedAt: stamp }).strict();
export type GmailMailboxCachedItem = z.infer<typeof cachedItemSchema>;
export type GmailMailboxContinuation = { binding: GmailInboxBinding; state: unknown };
export type GmailMailboxBatch = {
  epoch: string; expectedRevision: number; syncId: string; mode: "snapshot" | "history"; anchorHistoryId: string;
  items: GmailInboxItem[]; deletions: string[]; labelChanges: GmailInboxLabelChange[];
  continuation: GmailMailboxContinuation | null; complete: boolean; cursor: GmailInboxCursor | null;
};
const stageSchema = z.object({ syncId: opaque, mode: z.enum(["snapshot", "history"]), anchorHistoryId: historyId,
  items: z.array(itemSchema).max(1000), deletions: z.array(messageId).max(2000), labelChanges: z.array(labelChangeSchema).max(2000),
  continuation: z.object({ binding: bindingSchema, serializedState: text(1024 * 1024) }).strict().nullable(), complete: z.boolean(), cursor: cursorSchema.nullable(), batches: revision, updatedAt: stamp }).strict();
const committedSchema = z.object({ items: z.array(cachedItemSchema).max(1000), cursor: cursorSchema.nullable(), updatedAt: stamp }).strict();
const payloadSchema = z.object({ schemaVersion: z.literal(1), familyId: digest, state: z.enum(["active", "purged"]), epoch: opaque,
  binding: bindingSchema.nullable(), retiredBindingDigest: digest.nullable(), policyRevision: text(180).nullable(), updatedBy: text(180).nullable(),
  committed: committedSchema.nullable(), stage: stageSchema.nullable(), updatedAt: stamp }).strict();
type Payload = z.infer<typeof payloadSchema>;
const base64 = z.string().max(16 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelopeSchema = z.object({ schemaVersion: z.literal(1), familyId: digest, bindingDigest: digest, documentRevision: revision.refine(value => value > 0),
  algorithm: z.literal("aes-256-gcm"), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u), iv: base64, tag: base64, ciphertext: base64 }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
type Stored = { revision: number; payload: Payload };
const maxPayloadBytes = 8 * 1024 * 1024, maxEnvelopeBytes = 12 * 1024 * 1024;
const localGates = new Map<string, Promise<unknown>>();
const rootDefault = resolve(process.env.LOCALAPPDATA || process.cwd(), "PhantomForce/private-mailbox-cache/gmail");
function fail(code: string, message: string, statusCode = 409): never { throw Object.assign(new Error(message), { code, statusCode }); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value); if (!result.success) fail("GMAIL_CACHE_INPUT_INVALID", "Check the mailbox cache operation fields.", 400); return result.data;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const resourceOf = (binding: GmailInboxBinding): GmailMailboxResource => ({ tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail });
const sameBinding = (left: GmailInboxBinding, right: GmailInboxBinding) => JSON.stringify({ ...resourceOf(left), revision: left.revision }) === JSON.stringify({ ...resourceOf(right), revision: right.revision });
export function gmailMailboxFamilyId(input: GmailMailboxResource) { return hash(["gmail-mailbox-family-v1", checked(resourceSchema, input)]); }
function bindingDigest(binding: GmailInboxBinding) { return hash(["gmail-mailbox-binding-v1", checked(bindingSchema, binding)]); }
function encryption(env: Record<string, string | undefined>) {
  const secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1";
  if (!secret || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret)) fail("GMAIL_CACHE_ENCRYPTION_REQUIRED", "Configure the dedicated OAuth encryption key before caching mail.", 503);
  checked(envelopeSchema.shape.keyId, keyId);
  return { keyId, key: createHash("sha256").update("phantomforce:gmail-mailbox-cache:v1\0").update(secret).digest() };
}
function encryptedBindingDigest(payload: Payload) { return payload.binding ? bindingDigest(payload.binding) : payload.retiredBindingDigest!; }
function serializeContinuation(value: unknown): string {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }], seen = new Set<object>(); let nodes = 0, characters = 0;
  while (stack.length) {
    const row = stack.pop()!; if (++nodes > 50000 || row.depth > 24) fail("GMAIL_CACHE_CONTINUATION_INVALID", "The mailbox continuation exceeded its bounded format.", 400);
    if (row.value === null || typeof row.value === "boolean") continue;
    if (typeof row.value === "number" && Number.isFinite(row.value)) continue;
    if (typeof row.value === "string") { characters += row.value.length; if (characters > 1024 * 1024) fail("GMAIL_CACHE_CONTINUATION_INVALID", "The mailbox continuation exceeded its bounded format.", 400); continue; }
    if (!row.value || typeof row.value !== "object" || (!Array.isArray(row.value) && ![Object.prototype, null].includes(Object.getPrototypeOf(row.value))) || seen.has(row.value)) fail("GMAIL_CACHE_CONTINUATION_INVALID", "The mailbox continuation is not a private JSON state.", 400);
    seen.add(row.value);
    const descriptors = Object.getOwnPropertyDescriptors(row.value);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (Array.isArray(row.value) && key === "length") continue;
      if (descriptor.get || descriptor.set || !descriptor.enumerable) fail("GMAIL_CACHE_CONTINUATION_INVALID", "The mailbox continuation is not a private JSON state.", 400);
      characters += key.length; stack.push({ value: descriptor.value, depth: row.depth + 1 });
    }
  }
  const serialized = JSON.stringify(value); if (typeof serialized !== "string" || Buffer.byteLength(serialized) > 1024 * 1024) fail("GMAIL_CACHE_CONTINUATION_INVALID", "The mailbox continuation exceeded its bounded format.", 400);
  return serialized;
}
function context(input: GmailInboxBinding, epoch: string, operation: GmailMailboxOperation, options: GmailMailboxCacheOptions) {
  const binding = checked(bindingSchema, input), resource = resourceOf(binding), familyId = gmailMailboxFamilyId(resource);
  const actorId = checked(safeReference(180), options.actorId), expected = checked(requestSchema, { actorId, resource, bindingRevision: binding.revision, operation, epoch });
  const authorize = options.authorize, now = options.now || Date.now;
  if (typeof authorize !== "function") fail("GMAIL_CACHE_ACCESS_DENIED", "Mailbox authorization is required.", 403);
  const env = options.env || process.env;
  const root = resolve(options.root || env.PHANTOMFORCE_GMAIL_CACHE_DIR || rootDefault), path = resolve(root, familyId + ".json");
  const projectId = options.projectId, groupId = options.groupId, groupEpoch = options.groupEpoch, gateRoot = options.gateRoot, capability = options.capability;
  function assertLifecycle() {
    if (typeof gateRoot !== "string" || !gateRoot || typeof projectId !== "string" || !projectId || typeof groupId !== "string" || !groupId || !Number.isSafeInteger(groupEpoch) || groupEpoch < 0)
      fail("GOOGLE_LIFECYCLE_GATE_REQUIRED", "A current Google project gate is required.");
    assertGoogleGrantCapability(capability, { projectId, groupId, epoch: groupEpoch, gateRoot, operation: operation === "purge" ? "purge" : "cache", resourceId: familyId, storageRoot: root });
  }
  assertLifecycle();
  // The OAuth master is mandatory, but this separate domain never reuses its AES key.
  const { keyId, key } = encryption(env);
  let policyRevision: string | null = null;
  async function authorizeCurrent() {
    assertLifecycle();
    let raw: unknown;
    try { raw = await authorize(structuredClone(expected)); } catch { fail("GMAIL_CACHE_ACCESS_DENIED", "Mailbox access is unavailable or changed.", 403); }
    assertLifecycle();
    const result = permitSchema.safeParse(raw);
    if (!result.success) fail("GMAIL_CACHE_ACCESS_DENIED", "An exact current mailbox permission is required.", 403);
    const { policyRevision: nextPolicy, ...request } = result.data;
    if (JSON.stringify(request) !== JSON.stringify(expected)) fail("GMAIL_CACHE_ACCESS_DENIED", "This permission belongs to another mailbox operation.", 403);
    if (policyRevision !== null && policyRevision !== nextPolicy) fail("GMAIL_CACHE_AUTHORIZATION_CHANGED", "Mailbox permissions changed. Refresh before retrying.", 403);
    policyRevision = nextPolicy; return result.data;
  }
  return { binding, resource, familyId, path, root, expected, actorId, keyId, key, now, authorizeCurrent, assertLifecycle, get policyRevision() { return policyRevision; } };
}
type Context = ReturnType<typeof context>;
type StorageContext = Pick<Context, "familyId" | "path" | "root" | "keyId" | "key" | "assertLifecycle">;
function aad(envelope: Pick<Envelope, "familyId" | "bindingDigest" | "documentRevision" | "keyId">) { return Buffer.from(JSON.stringify(["phantomforce.gmail-mailbox-cache.v1", envelope.familyId, envelope.bindingDigest, envelope.documentRevision, envelope.keyId])); }
function validate(payload: Payload, ctx: Pick<Context, "familyId">) {
  if (payload.familyId !== ctx.familyId) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache scope could not be verified.", 503);
  if (payload.state === "purged") {
    if (payload.binding || payload.committed || payload.stage || payload.policyRevision || payload.updatedBy || !payload.retiredBindingDigest) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache purge state could not be verified.", 503);
    return;
  }
  if (!payload.binding || !payload.committed || payload.retiredBindingDigest || gmailMailboxFamilyId(resourceOf(payload.binding)) !== ctx.familyId || !payload.policyRevision || !payload.updatedBy) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache binding could not be verified.", 503);
  const binding = payload.binding;
  const validMessage = (message: GmailInboxItem) => message.mailboxEmail === binding.mailboxEmail && message.sourceId === `gmail:${binding.connectionId}:${message.id}`;
  const committedIds = new Set<string>();
  for (const row of payload.committed.items) {
    if (!validMessage(row.message) || committedIds.has(row.message.id)) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox message scope could not be verified.", 503);
    committedIds.add(row.message.id);
  }
  if (payload.committed.cursor && !sameBinding(binding, payload.committed.cursor)) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cursor scope could not be verified.", 503);
  if (payload.stage) {
    const stage = payload.stage, stageIds = new Set<string>();
    for (const message of stage.items) { if (!validMessage(message) || stageIds.has(message.id)) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox stage scope could not be verified.", 503); stageIds.add(message.id); }
    if ((stage.complete && (!stage.cursor || stage.continuation)) || (!stage.complete && (stage.cursor || !stage.continuation))
      || (stage.cursor && !sameBinding(binding, stage.cursor)) || (stage.continuation && !sameBinding(binding, stage.continuation.binding))) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox stage continuation could not be verified.", 503);
    if (stage.continuation) { let state: unknown; try { state = JSON.parse(stage.continuation.serializedState); } catch { fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox stage continuation could not be read.", 503); } serializeContinuation(state); }
    if (stage.cursor && (stage.mode === "snapshot" ? stage.cursor.historyId !== stage.anchorHistoryId : BigInt(stage.cursor.historyId) < BigInt(stage.anchorHistoryId))) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox stage checkpoint could not be verified.", 503);
    if (stage.mode === "history" && payload.committed.cursor?.historyId !== stage.anchorHistoryId) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox stage no longer starts at its committed checkpoint.", 503);
  }
}
async function readStored(ctx: StorageContext, pinnedHandle?: FileHandle): Promise<Stored | null> {
  ctx.assertLifecycle();
  let handle;
  try {
    handle = pinnedHandle || await open(ctx.path, "r"); const info = await handle.stat(); if (!info.isFile() || info.size > maxEnvelopeBytes) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache storage exceeded its bounded format.", 503);
    const chunks: Buffer[] = []; let count = 0;
    while (true) { const chunk = Buffer.alloc(65536), read = await handle.read(chunk, 0, chunk.length, null); if (!read.bytesRead) break; count += read.bytesRead; if (count > maxEnvelopeBytes) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache storage exceeded its bounded format.", 503); chunks.push(chunk.subarray(0, read.bytesRead)); }
    const envelope = envelopeSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    if (envelope.familyId !== ctx.familyId || envelope.keyId !== ctx.keyId) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache storage could not be unlocked.", 503);
    const iv = Buffer.from(envelope.iv, "base64"), tag = Buffer.from(envelope.tag, "base64"), ciphertext = Buffer.from(envelope.ciphertext, "base64");
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > maxPayloadBytes) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache storage exceeded its bounded format.", 503);
    ctx.assertLifecycle();
    const decipher = createDecipheriv("aes-256-gcm", ctx.key, iv); decipher.setAAD(aad(envelope)); decipher.setAuthTag(tag);
    const payload = payloadSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat([decipher.update(ciphertext), decipher.final()]))));
    validate(payload, ctx); if (encryptedBindingDigest(payload) !== envelope.bindingDigest) fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache revision could not be verified.", 503);
    return { revision: envelope.documentRevision, payload };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (["GMAIL_CACHE_STORAGE_INVALID", "GOOGLE_LIFECYCLE_GATE_REQUIRED"].includes((error as { code?: string }).code || "")) throw error;
    return fail("GMAIL_CACHE_STORAGE_INVALID", "Mailbox cache could not be unlocked. Saved data was preserved.", 503);
  } finally { if (!pinnedHandle) await handle?.close(); }
}
async function lock(path: string) {
  const deadline = performance.now() + 5000;
  while (true) {
    try { const handle = await open(path + ".lock", "wx", 0o600); try { await handle.writeFile(JSON.stringify({ pid: process.pid })); } catch (error) { await handle.close(); await unlink(path + ".lock").catch(() => undefined); throw error; } return async () => { await handle.close(); await unlink(path + ".lock"); }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("GMAIL_CACHE_BUSY", "The mailbox cache is busy. Retry shortly.", 503); await delay(20); }
  }
}
async function gate<T>(ctx: Context, action: () => Promise<T>): Promise<T> {
  await ctx.authorizeCurrent();
  const prior = localGates.get(ctx.path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(async () => {
    await mkdir(ctx.root, { recursive: true, mode: 0o700 }); const release = await lock(ctx.path);
    try { await ctx.authorizeCurrent(); return await action(); } finally { await release(); }
  });
  localGates.set(ctx.path, task);
  try { const result = await task; await ctx.authorizeCurrent(); ctx.assertLifecycle(); return result; }
  finally { if (localGates.get(ctx.path) === task) localGates.delete(ctx.path); }
}
async function writeStored(ctx: Context, value: Stored) {
  ctx.assertLifecycle();
  validate(payloadSchema.parse(value.payload), ctx);
  const plain = JSON.stringify(value.payload); if (Buffer.byteLength(plain) > maxPayloadBytes) fail("GMAIL_CACHE_CAPACITY", "The mailbox cache reached its encrypted capacity. Its previous checkpoint is unchanged.");
  const envelope: Envelope = { schemaVersion: 1, familyId: ctx.familyId, bindingDigest: encryptedBindingDigest(value.payload), documentRevision: value.revision,
    algorithm: "aes-256-gcm", keyId: ctx.keyId, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", ctx.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  const serialized = JSON.stringify(envelopeSchema.parse(envelope)); if (Buffer.byteLength(serialized) > maxEnvelopeBytes) fail("GMAIL_CACHE_CAPACITY", "The mailbox cache reached its encrypted capacity.");
  // One deterministic encrypted pending file avoids abandoned per-revision copies.
  const pending = ctx.path + ".pending"; await unlink(pending).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
  let handle;
  try { await ctx.authorizeCurrent(); handle = await open(pending, "wx", 0o600); await handle.writeFile(serialized, "utf8"); await handle.sync(); await handle.close(); handle = undefined;
    await ctx.authorizeCurrent(); ctx.assertLifecycle(); await rename(pending, ctx.path);
  } finally { await handle?.close(); await unlink(pending).catch(() => undefined); }
}
function expectedStored(stored: Stored | null, expectedRevision: number) { if ((stored?.revision || 0) !== expectedRevision) fail("GMAIL_CACHE_CONFLICT", "The mailbox cache changed. Reload before saving."); }
function activeStored(stored: Stored | null, ctx: Context, epoch: string): Stored {
  if (!stored || stored.payload.state !== "active" || stored.payload.epoch !== epoch || !stored.payload.binding || !sameBinding(stored.payload.binding, ctx.binding)) fail("GMAIL_CACHE_STALE_BINDING", "This mailbox epoch is inactive or changed. Reopen the verified mailbox.");
  return stored;
}
function nextRevision(stored: Stored | null) { const next = (stored?.revision || 0) + 1; if (!Number.isSafeInteger(next)) fail("GMAIL_CACHE_CAPACITY", "Mailbox cache revision capacity was reached."); return next; }
function summary(stored: Stored) { return { revision: stored.revision, epoch: stored.payload.epoch, state: stored.payload.state, items: stored.payload.committed?.items.length || 0, stagedItems: stored.payload.stage?.items.length || 0, stageComplete: stored.payload.stage?.complete || false }; }
const versioned = z.object({ epoch: opaque, expectedRevision: revision }).strict();

/** Coordinator-only same-mailbox reconnect. The live project gate and manager
 * permit cover both revisions; no provider I/O occurs here. */
export async function rebindGmailMailboxEpoch(bindingInput: GmailInboxBinding,
  input: { epoch: string; expectedRevision: number; newBinding: GmailInboxBinding; newEpoch: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned.extend({ newBinding: bindingSchema, newEpoch: opaque }).strict(), input), ctx = context(bindingInput, fields.epoch, "activate_epoch", options);
  if (JSON.stringify(resourceOf(fields.newBinding)) !== JSON.stringify(ctx.resource) || fields.newBinding.revision === ctx.binding.revision || fields.newEpoch === fields.epoch) fail("GMAIL_CACHE_NEW_BINDING_REQUIRED", "A verified same-mailbox binding and fresh epoch are required.");
  return gate(ctx, async () => {
    const prior = await readStored(ctx);
    if (prior?.payload.state === "active" && prior.payload.epoch === fields.newEpoch && prior.payload.binding && sameBinding(prior.payload.binding, fields.newBinding)
      && prior.revision === fields.expectedRevision + 1) return summary(prior);
    const stored = activeStored(prior, ctx, fields.epoch); expectedStored(stored, fields.expectedRevision);
    const previousCursor = stored.payload.committed!.cursor;
    stored.payload.binding = structuredClone(fields.newBinding); stored.payload.epoch = fields.newEpoch;
    if (previousCursor) stored.payload.committed!.cursor = { ...fields.newBinding, historyId: previousCursor.historyId };
    stored.payload.stage = null; stored.payload.policyRevision = ctx.policyRevision!; stored.payload.updatedBy = ctx.actorId;
    stored.payload.updatedAt = new Date(ctx.now()).toISOString(); stored.revision = nextRevision(stored);
    await writeStored(ctx, stored); return summary(stored);
  });
}

export async function activateGmailMailboxEpoch(bindingInput: GmailInboxBinding, input: { expectedRevision: number; expectedEpoch: string | null; newEpoch: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(z.object({ expectedRevision: revision, expectedEpoch: opaque.nullable(), newEpoch: opaque }).strict(), input);
  const ctx = context(bindingInput, fields.newEpoch, "activate_epoch", options);
  return gate(ctx, async () => {
    const prior = await readStored(ctx); expectedStored(prior, fields.expectedRevision);
    if ((prior?.payload.epoch || null) !== fields.expectedEpoch || fields.newEpoch === fields.expectedEpoch) fail("GMAIL_CACHE_EPOCH_CONFLICT", "A fresh verified mailbox epoch is required.");
    if (prior && (prior.payload.binding ? bindingDigest(prior.payload.binding) : prior.payload.retiredBindingDigest) === bindingDigest(ctx.binding)) fail("GMAIL_CACHE_NEW_BINDING_REQUIRED", "Reconnect and verify a new binding revision before activating a new mailbox epoch.");
    const at = new Date(ctx.now()).toISOString();
    const stored: Stored = { revision: nextRevision(prior), payload: { schemaVersion: 1, familyId: ctx.familyId, state: "active", epoch: fields.newEpoch, binding: ctx.binding,
      retiredBindingDigest: null, policyRevision: ctx.policyRevision!, updatedBy: ctx.actorId, committed: { items: [], cursor: null, updatedAt: at }, stage: null, updatedAt: at } };
    await writeStored(ctx, stored); return summary(stored);
  });
}
export async function readGmailMailboxCache(bindingInput: GmailInboxBinding, input: { epoch: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(z.object({ epoch: opaque }).strict(), input), ctx = context(bindingInput, fields.epoch, "read", options);
  return gate(ctx, async () => { const stored = activeStored(await readStored(ctx), ctx, fields.epoch); await ctx.authorizeCurrent();
    return { ...summary(stored), binding: structuredClone(ctx.binding), committed: structuredClone(stored.payload.committed!), stage: stored.payload.stage ? { syncId: stored.payload.stage.syncId, mode: stored.payload.stage.mode, complete: stored.payload.stage.complete, batches: stored.payload.stage.batches } : null }; });
}
export async function readGmailMailboxSyncStage(bindingInput: GmailInboxBinding, input: { epoch: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(z.object({ epoch: opaque }).strict(), input), ctx = context(bindingInput, fields.epoch, "sync", options);
  return gate(ctx, async () => { const stored = activeStored(await readStored(ctx), ctx, fields.epoch); await ctx.authorizeCurrent(); const stage = structuredClone(stored.payload.stage);
    return { ...summary(stored), committedCursor: structuredClone(stored.payload.committed!.cursor), stage: stage ? { ...stage, continuation: stage.continuation ? { binding: stage.continuation.binding, state: JSON.parse(stage.continuation.serializedState) } : null } : null }; });
}
export async function stageGmailMailboxBatch(bindingInput: GmailInboxBinding, input: GmailMailboxBatch, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned.extend({ syncId: opaque, mode: z.enum(["snapshot", "history"]), anchorHistoryId: historyId, items: z.array(itemSchema).max(200), deletions: z.array(messageId).max(500),
    labelChanges: z.array(labelChangeSchema).max(500), continuation: z.object({ binding: bindingSchema, state: z.unknown() }).strict().nullable(), complete: z.boolean(), cursor: cursorSchema.nullable() }).strict(), input);
  const ctx = context(bindingInput, fields.epoch, "sync", options);
  const continuation = fields.continuation ? { binding: fields.continuation.binding, serializedState: serializeContinuation(fields.continuation.state) } : null;
  if ((fields.complete && (!fields.cursor || continuation)) || (!fields.complete && (fields.cursor || !continuation))
    || (fields.cursor && !sameBinding(fields.cursor, ctx.binding)) || (continuation && !sameBinding(continuation.binding, ctx.binding))) fail("GMAIL_CACHE_STAGE_INVALID", "The mailbox batch has no exact safe continuation/checkpoint.", 400);
  for (const item of fields.items) if (item.mailboxEmail !== ctx.binding.mailboxEmail || item.sourceId !== `gmail:${ctx.binding.connectionId}:${item.id}`) fail("GMAIL_CACHE_STAGE_SCOPE_INVALID", "A message belongs to another mailbox.", 400);
  return gate(ctx, async () => {
    const stored = activeStored(await readStored(ctx), ctx, fields.epoch); expectedStored(stored, fields.expectedRevision);
    const previous = stored.payload.stage;
    if (previous && (previous.syncId !== fields.syncId || previous.mode !== fields.mode || previous.anchorHistoryId !== fields.anchorHistoryId || previous.complete)) fail("GMAIL_CACHE_STAGE_CONFLICT", "Finish or abandon the existing mailbox sync before starting another.");
    if (!previous && fields.mode === "history" && stored.payload.committed!.cursor?.historyId !== fields.anchorHistoryId) fail("GMAIL_CACHE_STAGE_CONFLICT", "History must begin at the current committed mailbox checkpoint.");
    if (fields.cursor && (fields.mode === "snapshot" ? fields.cursor.historyId !== fields.anchorHistoryId : BigInt(fields.cursor.historyId) < BigInt(fields.anchorHistoryId))) fail("GMAIL_CACHE_STAGE_INVALID", "The mailbox checkpoint would skip or regress history.", 400);
    const items = new Map((previous?.items || []).map(item => [item.id, item])), deleted = new Set(previous?.deletions || []);
    for (const item of fields.items) { items.set(item.id, item); deleted.delete(item.id); }
    for (const id of fields.deletions) { items.delete(id); deleted.add(id); }
    const at = new Date(ctx.now()).toISOString();
    stored.payload.stage = { syncId: fields.syncId, mode: fields.mode, anchorHistoryId: fields.anchorHistoryId, items: [...items.values()], deletions: [...deleted], labelChanges: [...previous?.labelChanges || [], ...fields.labelChanges],
      continuation, complete: fields.complete, cursor: fields.cursor, batches: (previous?.batches || 0) + 1, updatedAt: at };
    if (stored.payload.stage.items.length > 1000 || stored.payload.stage.deletions.length > 2000 || stored.payload.stage.labelChanges.length > 2000) fail("GMAIL_CACHE_CAPACITY", "The mailbox stage reached its explicit capacity. Its committed cursor is unchanged.");
    stored.revision = nextRevision(stored); stored.payload.updatedAt = at; stored.payload.policyRevision = ctx.policyRevision!; stored.payload.updatedBy = ctx.actorId;
    await writeStored(ctx, stored); return summary(stored);
  });
}
export async function commitGmailMailboxStage(bindingInput: GmailInboxBinding, input: { epoch: string; expectedRevision: number; syncId: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned.extend({ syncId: opaque }).strict(), input), ctx = context(bindingInput, fields.epoch, "sync", options);
  return gate(ctx, async () => {
    const stored = activeStored(await readStored(ctx), ctx, fields.epoch); expectedStored(stored, fields.expectedRevision); const stage = stored.payload.stage;
    if (!stage || stage.syncId !== fields.syncId || !stage.complete || !stage.cursor || stage.continuation) fail("GMAIL_CACHE_STAGE_INCOMPLETE", "Only a fully completed mailbox stage may advance its cursor.");
    const prior = new Map(stored.payload.committed!.items.map(row => [row.message.id, row])), next = stage.mode === "history" ? new Map(prior) : new Map<string, GmailMailboxCachedItem>();
    const at = new Date(ctx.now()).toISOString();
    for (const message of stage.items) {
      const existing = prior.get(message.id), changed = existing && JSON.stringify(existing.message) !== JSON.stringify(message);
      next.set(message.id, { message, version: existing ? existing.version + Number(changed) : 1, triage: existing?.triage || { status: "new", priority: "normal", categoryId: "email", assignee: "", notes: "" }, updatedAt: !existing || changed ? at : existing.updatedAt });
    }
    // A Gmail history record may both add and remove labels for one message.
    // Compare every delta with its initial snapshot, then apply records in order;
    // advancing the row's history after the first delta must not discard its peers.
    const beforeLabels = new Map([...next].map(([id, row]) => [id, row.message.historyId]));
    for (const change of [...stage.labelChanges].sort((left, right) => BigInt(left.historyId) < BigInt(right.historyId) ? -1 : BigInt(left.historyId) > BigInt(right.historyId) ? 1 : 0)) {
      const row = next.get(change.messageId); if (!row) continue;
      if (row.message.threadId !== change.threadId) fail("GMAIL_CACHE_STAGE_SCOPE_INVALID", "A label change belongs to another message thread.");
      if (BigInt(beforeLabels.get(change.messageId)!) >= BigInt(change.historyId)) continue;
      const labels = new Set(row.message.labels); for (const label of change.added) labels.add(label); for (const label of change.removed) labels.delete(label);
      row.message = { ...row.message, labels: [...labels], historyId: change.historyId }; row.version++; row.updatedAt = at;
    }
    for (const id of stage.deletions) next.delete(id); // Erases its full body, headers and private triage together.
    if (next.size > 1000) fail("GMAIL_CACHE_CAPACITY", "The mailbox cache reached its explicit item capacity. No checkpoint was advanced.");
    stored.payload.committed = { items: [...next.values()], cursor: stage.cursor, updatedAt: at }; stored.payload.stage = null;
    stored.revision = nextRevision(stored); stored.payload.updatedAt = at; stored.payload.policyRevision = ctx.policyRevision!; stored.payload.updatedBy = ctx.actorId;
    await writeStored(ctx, stored); return summary(stored);
  });
}
export async function patchGmailMailboxTriage(bindingInput: GmailInboxBinding, input: { epoch: string; expectedRevision: number; itemId: string; expectedItemVersion: number; patch: Partial<GmailMailboxTriage> }, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned.extend({ itemId: messageId, expectedItemVersion: revision.refine(value => value > 0), patch: triageSchema.partial().strict().refine(value => Object.keys(value).length > 0) }).strict(), input), ctx = context(bindingInput, fields.epoch, "triage", options);
  return gate(ctx, async () => {
    const stored = activeStored(await readStored(ctx), ctx, fields.epoch); expectedStored(stored, fields.expectedRevision);
    const row = stored.payload.committed!.items.find(row => row.message.id === fields.itemId); if (!row) fail("GMAIL_CACHE_ITEM_NOT_FOUND", "This message is not in the verified mailbox cache.", 404);
    if (row.version !== fields.expectedItemVersion) fail("GMAIL_CACHE_CONFLICT", "The private message triage changed. Reload before saving.");
    Object.assign(row.triage, fields.patch); row.version++; row.updatedAt = new Date(ctx.now()).toISOString();
    stored.revision = nextRevision(stored); stored.payload.updatedAt = row.updatedAt; stored.payload.policyRevision = ctx.policyRevision!; stored.payload.updatedBy = ctx.actorId;
    await writeStored(ctx, stored); return { ...summary(stored), item: structuredClone(row) };
  });
}
export async function abandonGmailMailboxStage(bindingInput: GmailInboxBinding, input: { epoch: string; expectedRevision: number; syncId: string }, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned.extend({ syncId: opaque }).strict(), input), ctx = context(bindingInput, fields.epoch, "sync", options);
  return gate(ctx, async () => { const stored = activeStored(await readStored(ctx), ctx, fields.epoch); expectedStored(stored, fields.expectedRevision);
    if (!stored.payload.stage || stored.payload.stage.syncId !== fields.syncId) fail("GMAIL_CACHE_STAGE_CONFLICT", "This private mailbox stage changed.");
    stored.payload.stage = null; stored.revision = nextRevision(stored); stored.payload.updatedAt = new Date(ctx.now()).toISOString(); stored.payload.policyRevision = ctx.policyRevision!; stored.payload.updatedBy = ctx.actorId;
    await writeStored(ctx, stored); return summary(stored); });
}
export async function purgeGmailMailboxCache(bindingInput: GmailInboxBinding, input: { epoch: string; expectedRevision: number }, options: GmailMailboxCacheOptions) {
  const fields = checked(versioned, input), ctx = context(bindingInput, fields.epoch, "purge", options);
  return gate(ctx, async () => { const prior = await readStored(ctx);
    // A coordinator may retry after this atomic rename succeeded but before its
    // own journal advanced. Matching empty tombstones are safely idempotent.
    if (prior?.payload.state === "purged" && prior.payload.epoch === fields.epoch && prior.payload.retiredBindingDigest === bindingDigest(ctx.binding)) return summary(prior);
    expectedStored(prior, fields.expectedRevision);
    if (prior && (prior.payload.epoch !== fields.epoch || (prior.payload.binding ? !sameBinding(prior.payload.binding, ctx.binding) : prior.payload.retiredBindingDigest !== bindingDigest(ctx.binding)))) fail("GMAIL_CACHE_STALE_BINDING", "The mailbox purge belongs to another epoch or binding.");
    const stored: Stored = { revision: nextRevision(prior), payload: { schemaVersion: 1, familyId: ctx.familyId, state: "purged", epoch: fields.epoch,
      binding: null, retiredBindingDigest: bindingDigest(ctx.binding), policyRevision: null, updatedBy: null, committed: null, stage: null, updatedAt: new Date(ctx.now()).toISOString() } };
    await writeStored(ctx, stored); return summary(stored); });
}

/** Opaque deletion authority comes from the coordinator's encrypted retirement
 * index while it owns the project gate. These helpers never authorize actors,
 * return active mailbox content, or accept a serialized quiescence assertion. */
const retiredRefSchema = z.object({ familyId: digest, epoch: opaque, revision: revision.refine(value => value > 0), retiredBindingDigest: digest }).strict();
export type RetiredGmailCacheRef = z.infer<typeof retiredRefSchema>;
export type RetiredGmailCacheOptions = Pick<GmailMailboxCacheOptions, "projectId" | "groupId" | "groupEpoch" | "gateRoot" | "capability" | "env" | "now"> & { root: string };
export type GmailMailboxRegistryOptions = RetiredGmailCacheOptions;
export type GmailMailboxRegistryMetadata = { revision: number; state: "active" | "purged" | "missing"; bindingDigest: string | null; epoch: string | null };
export function makeRetiredGmailMailboxRef(bindingInput: GmailInboxBinding, epochInput: string, revisionInput: number): RetiredGmailCacheRef {
  const binding = checked(bindingSchema, bindingInput); return checked(retiredRefSchema, { familyId: gmailMailboxFamilyId(resourceOf(binding)), epoch: epochInput, revision: revisionInput, retiredBindingDigest: bindingDigest(binding) });
}
export function retiredGmailMailboxPath(input: RetiredGmailCacheRef, root: string) { const ref = checked(retiredRefSchema, input); return resolve(root, ref.familyId + ".json"); }
function privateStorageContext(familyInput: string, operation: "cache" | "purge", options: RetiredGmailCacheOptions) {
  const familyId = checked(digest, familyInput), root = checked(z.string().min(1).max(4096), options.root), resolvedRoot = resolve(root), path = resolve(resolvedRoot, familyId + ".json");
  const projectId = checked(safeReference(160), options.projectId), groupId = checked(safeReference(180), options.groupId), groupEpoch = checked(revision, options.groupEpoch), gateRoot = resolve(checked(z.string().min(1).max(4096), options.gateRoot)), capability = options.capability;
  const assertLifecycle = () => assertGoogleGrantCapability(capability, { projectId, groupId, epoch: groupEpoch, gateRoot, operation, resourceId: familyId, storageRoot: resolvedRoot });
  assertLifecycle(); const { keyId, key } = encryption({ ...(options.env || process.env) });
  return { root: resolvedRoot, path, familyId, keyId, key, assertLifecycle };
}
function retiredContext(input: RetiredGmailCacheRef, options: RetiredGmailCacheOptions) {
  const ref = checked(retiredRefSchema, input); return { ...privateStorageContext(ref.familyId, "purge", options), ref };
}
type RetiredContext = ReturnType<typeof retiredContext>;
const sameRetiredFile = (left: Stats, right: Stats) => right.isFile() && !right.isSymbolicLink() && right.nlink === 1 && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
async function privateRoot(ctx: StorageContext, create: boolean): Promise<boolean> {
  ctx.assertLifecycle(); await assertNativeGooglePrivateDirectory(ctx.root); ctx.assertLifecycle();
  if (create) { await mkdir(ctx.root, { recursive: true, mode: 0o700 }); ctx.assertLifecycle(); }
  let info: Stats;
  try { info = await lstat(ctx.root); } catch (error) { ctx.assertLifecycle(); if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
  const actual = resolve(await realpath(ctx.root)); ctx.assertLifecycle();
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== ctx.root.toLowerCase() : actual !== ctx.root)) fail("GMAIL_CACHE_STORAGE_INVALID", "Private mailbox storage needs administrator review.", 503);
  return true;
}
async function retiredRoot(ctx: RetiredContext) { await privateRoot(ctx, true); }
type RetiredPin = { path: string; handle: FileHandle; info: Stats; stored: Stored };
async function pinPrivateStored(ctx: StorageContext, path: string): Promise<RetiredPin | null> {
  let handle: FileHandle | undefined;
  try {
    ctx.assertLifecycle(); let info: Stats; try { info = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    ctx.assertLifecycle(); if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxEnvelopeBytes) fail("GMAIL_CACHE_STORAGE_INVALID", "Retired mailbox storage needs administrator review.", 503);
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); ctx.assertLifecycle(); if (!sameRetiredFile(info, await handle.stat())) fail("GMAIL_CACHE_STORAGE_INVALID", "Retired mailbox storage changed.", 503);
    const stored = await readStored({ ...ctx, path }, handle); ctx.assertLifecycle();
    if (!stored || !sameRetiredFile(info, await handle.stat()) || !sameRetiredFile(info, await lstat(path))) fail("GMAIL_CACHE_STORAGE_INVALID", "Retired mailbox storage changed.", 503);
    if (!await privateRoot(ctx, false)) fail("GMAIL_CACHE_STORAGE_INVALID", "Private mailbox storage changed.", 503);
    ctx.assertLifecycle();
    const result = { path, handle, info, stored }; handle = undefined; return result;
  } catch (error) {
    if (String((error as { code?: string }).code).startsWith("GMAIL_CACHE_") || (error as { code?: string }).code === "GOOGLE_LIFECYCLE_GATE_REQUIRED") throw error;
    return fail("GMAIL_CACHE_STORAGE_INVALID", "Retired mailbox storage needs administrator review.", 503);
  } finally { await handle?.close(); }
}
async function pinRetired(ctx: RetiredContext, path: string, pending = false): Promise<RetiredPin | null> {
  const pin = await pinPrivateStored(ctx, path); if (!pin) return null;
  try {
    const value = pin.stored.payload;
    if (value.state !== "purged" || value.binding || value.committed || value.stage || value.policyRevision || value.updatedBy || value.epoch !== ctx.ref.epoch || value.retiredBindingDigest !== ctx.ref.retiredBindingDigest
      || (pending ? pin.stored.revision !== ctx.ref.revision && pin.stored.revision !== ctx.ref.revision + 1 : pin.stored.revision !== ctx.ref.revision)) fail("GMAIL_CACHE_CONFLICT", "The retired mailbox reference no longer matches its empty tombstone.");
    return pin;
  } catch (error) { await pin.handle.close(); throw error; }
}
/** Coordinator-only registry adoption metadata. No actor/read authorization,
 * message, cursor, policy, stage or provider data is returned. An exact LIVE
 * cache capability and dedicated key are required even for a missing family.
 * Does not create a directory, lock, pending file or tombstone. */
export async function inspectGmailMailboxRegistryBinding(bindingInput: GmailInboxBinding, epochInput: string,
  options: GmailMailboxRegistryOptions): Promise<GmailMailboxRegistryMetadata> {
  const binding = checked(bindingSchema, bindingInput), epoch = checked(opaque, epochInput), expectedDigest = bindingDigest(binding),
    ctx = privateStorageContext(gmailMailboxFamilyId(resourceOf(binding)), "cache", options);
  const missing: GmailMailboxRegistryMetadata = { revision: 0, state: "missing", bindingDigest: null, epoch: null };
  if (!await privateRoot(ctx, false)) { ctx.assertLifecycle(); return missing; }
  let pin: RetiredPin | null = null, result: GmailMailboxRegistryMetadata;
  try {
    pin = await pinPrivateStored(ctx, ctx.path); ctx.assertLifecycle();
    if (!pin) result = missing;
    else {
      const value = pin.stored.payload, actualDigest = encryptedBindingDigest(value);
      if (value.state === "active" && (actualDigest !== expectedDigest || value.epoch !== epoch)) fail("GMAIL_CACHE_STALE_BINDING", "The mailbox registry belongs to another verified binding or epoch.");
      result = { revision: pin.stored.revision, state: value.state, bindingDigest: actualDigest, epoch: value.epoch };
    }
  } finally { await pin?.handle.close(); }
  ctx.assertLifecycle(); return result;
}
async function withRetiredGmail<T>(ctx: RetiredContext, work: () => Promise<T>) {
  ctx.assertLifecycle(); const prior = localGates.get(ctx.path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(async () => { await retiredRoot(ctx); ctx.assertLifecycle(); const release = await lock(ctx.path); try { ctx.assertLifecycle(); return await work(); } finally { await release(); } });
  localGates.set(ctx.path, task); try { const result = await task; ctx.assertLifecycle(); return result; } finally { if (localGates.get(ctx.path) === task) localGates.delete(ctx.path); }
}
async function removeRetiredPin(ctx: RetiredContext, pin: RetiredPin) {
  ctx.assertLifecycle(); await retiredRoot(ctx);
  if (!sameRetiredFile(pin.info, await pin.handle.stat()) || !sameRetiredFile(pin.info, await lstat(pin.path))) fail("GMAIL_CACHE_STORAGE_INVALID", "Retired mailbox storage changed.", 503);
  ctx.assertLifecycle(); await unlink(pin.path); ctx.assertLifecycle();
  let directory: FileHandle | undefined;
  try { directory = await open(ctx.root, constants.O_RDONLY); ctx.assertLifecycle(); await directory.sync(); ctx.assertLifecycle(); }
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) throw error; }
  finally { await directory?.close(); }
}
export async function inspectRetiredGmailMailbox(input: RetiredGmailCacheRef, options: RetiredGmailCacheOptions) {
  const ctx = retiredContext(input, options);
  return withRetiredGmail(ctx, async () => { let main: RetiredPin | null = null, pending: RetiredPin | null = null;
    try { main = await pinRetired(ctx, ctx.path); pending = await pinRetired(ctx, ctx.path + ".pending", true); ctx.assertLifecycle(); return { state: main ? "purged" as const : "missing" as const, revision: main?.stored.revision || 0, pending: Boolean(pending) }; }
    finally { await pending?.handle.close(); await main?.handle.close(); }
  });
}
export async function deleteRetiredGmailMailbox(input: RetiredGmailCacheRef, fields: { allowMissing: boolean }, options: RetiredGmailCacheOptions) {
  const selected = checked(z.object({ allowMissing: z.boolean() }).strict(), fields), ctx = retiredContext(input, options);
  return withRetiredGmail(ctx, async () => { let main: RetiredPin | null = null, pending: RetiredPin | null = null;
    try { main = await pinRetired(ctx, ctx.path); pending = await pinRetired(ctx, ctx.path + ".pending", true);
      if (!main && !selected.allowMissing) fail("GMAIL_CACHE_CONFLICT", "The retired mailbox tombstone is missing before deletion was authorized.");
      if (pending) await removeRetiredPin(ctx, pending); if (main) await removeRetiredPin(ctx, main); ctx.assertLifecycle(); return { deleted: true as const };
    } finally { await pending?.handle.close(); await main?.handle.close(); }
  });
}
