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
  phase: z.enum(["preparing", "pending", "exchanging", "installing", "completed", "failed", "cancelled"]),
  intent: z.enum(["connect", "reconnect"]), actorId: reference, sessionHash: digest, clientKey: label, projectId: label,
  clientConfigDigest: digest, createdAt: stamp, expiresAt: stamp, expectedConnectionVersion: integer,
  expectedCredentialRevision: integer, expectedBindingRevision: integer, expectedPrincipal: principal.nullable(),
  // Omitted only for existing legacy attempts/bindings; never synthesized on read.
  authorizationId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(),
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
const encoded = z.string().min(1).max(180_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelopeSchema = z.object({ schemaVersion: z.literal(1), algorithm: z.literal("aes-256-gcm"), tenantDigest: digest,
  documentRevision: integer.refine(value => value > 0), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u),
  iv: encoded, tag: encoded, ciphertext: encoded }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
const MAX_PLAIN_BYTES = 128 * 1024, MAX_ENVELOPE_BYTES = 192 * 1024, CURSOR_TTL_MS = 60_000;
const messages = { GMAIL_SLOT_INPUT: "Check the private Gmail connection journal fields.",
  GMAIL_SLOT_ENCRYPTION: "Dedicated Gmail connection journal encryption is unavailable.",
  GMAIL_SLOT_STORAGE: "The encrypted Gmail connection journal needs administrator review. Saved data was preserved.",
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
type Context = { root: string; key: Buffer; keyId: string; now: () => number };
export type NativeGmailSlotStoreOptions = { root: string; env?: Record<string, string | undefined>; now?: () => number };
export type NativeGmailSlotScan = { items: NativeGmailSlot[]; visited: number; unavailable: number; nextCursor: string | null };
function context(options: NativeGmailSlotStoreOptions): Context {
  if (!options || typeof options.root !== "string" || !isAbsolute(options.root) || options.root.length > 4096
    || /[\u0000-\u001f\u007f]/u.test(options.root) || resolve(options.root) === parse(resolve(options.root)).root) fail("GMAIL_SLOT_INPUT", 400);
  const root = resolve(options.root), source = options.env || process.env;
  const secret = source.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = source.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, now = options.now ?? Date.now;
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim()
    || /[\u0000-\u001f\u007f]/u.test(secret) || !envelopeSchema.shape.keyId.safeParse(keyId).success || typeof now !== "function") fail("GMAIL_SLOT_ENCRYPTION", 503);
  return { root, keyId: keyId!, key: createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(secret).digest(), now };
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
async function readDigest(ctx: Context, hash: string): Promise<NativeGmailSlot | null> {
  if (!await safeRoot(ctx, false)) return null;
  const path = join(ctx.root, "gslot_" + hash + ".json"), before = await safeLeaf(path, true);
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
    const envelope = envelopeSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
    if (envelope.tenantDigest !== hash || envelope.keyId !== ctx.keyId) fail("GMAIL_SLOT_STORAGE", 503);
    const iv = decoded(envelope.iv), tag = decoded(envelope.tag), ciphertext = decoded(envelope.ciphertext);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_STORAGE", 503);
    const decipher = createDecipheriv("aes-256-gcm", ctx.key, iv); decipher.setAAD(aad(envelope)); decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plain.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_STORAGE", 503);
    const slot = NativeGmailSlotSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(plain)));
    if (tenantDigest(slot.tenantId) !== hash || slot.revision !== envelope.documentRevision) fail("GMAIL_SLOT_STORAGE", 503);
    return slot;
  } finally { await handle.close(); }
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
async function write(ctx: Context, slot: NativeGmailSlot) {
  const plain = Buffer.from(JSON.stringify(slot)); if (plain.length > MAX_PLAIN_BYTES) fail("GMAIL_SLOT_CAPACITY");
  const hash = tenantDigest(slot.tenantId), path = join(ctx.root, "gslot_" + hash + ".json"), pending = path + ".pending";
  const envelope: Envelope = { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: slot.revision,
    keyId: ctx.keyId, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", ctx.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  const serialized = JSON.stringify(envelopeSchema.parse(envelope)); if (Buffer.byteLength(serialized) > MAX_ENVELOPE_BYTES) fail("GMAIL_SLOT_CAPACITY");
  await safeRoot(ctx, false); await safeLeaf(path, true);
  if (await safeLeaf(pending, true)) await unlink(pending);
  let handle;
  try {
    handle = await open(pending, "wx", 0o600); await handle.writeFile(serialized); await handle.sync(); await handle.close(); handle = undefined;
    await safeRoot(ctx, false); await safeLeaf(pending); await safeLeaf(path, true);
    await rename(pending, path); await syncDirectory(ctx);
  } finally { await handle?.close(); await unlink(pending).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}
function empty(tenantId: string): NativeGmailSlot {
  return { schemaVersion: 1, tenantId, revision: 0, version: 0, pendingVersion: 0, active: null, attempt: null, job: null };
}
async function sanitized<T>(work: () => Promise<T>) {
  try { return await work(); } catch (error) { if (error instanceof NativeGmailSlotStoreError) throw error; return fail("GMAIL_SLOT_STORAGE", 503); }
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
    async read(tenantIdInput: string): Promise<NativeGmailSlot> {
      const tenantId = checked(tenant, tenantIdInput); currentTime(ctx);
      return sanitized(async () => await readDigest(ctx, tenantDigest(tenantId)) || empty(tenantId));
    },
    async update(tenantIdInput: string, fieldsInput: { expectedRevision: number }, mutator: (draft: NativeGmailSlot) => void): Promise<NativeGmailSlot> {
      const tenantId = checked(tenant, tenantIdInput), fields = checked(z.object({ expectedRevision: integer }).strict(), fieldsInput);
      if (typeof mutator !== "function") fail("GMAIL_SLOT_INPUT", 400);
      currentTime(ctx);
      const path = join(ctx.root, "gslot_" + tenantDigest(tenantId) + ".json"), prior = queues.get(path) || Promise.resolve();
      const task = prior.catch(() => undefined).then(() => sanitized(async () => {
        await safeRoot(ctx, true); const release = await lock(ctx, path);
        try {
          const stored = await readDigest(ctx, tenantDigest(tenantId)) || empty(tenantId);
          if (stored.revision !== fields.expectedRevision) fail("GMAIL_SLOT_CONFLICT");
          if (!Number.isSafeInteger(stored.revision + 1)) fail("GMAIL_SLOT_CAPACITY");
          const draft = structuredClone(stored); let returned: unknown;
          try { returned = mutator(draft); } catch { fail("GMAIL_SLOT_INPUT", 400); }
          if (returned !== undefined) {
            if (returned && typeof (returned as { then?: unknown }).then === "function") void Promise.resolve(returned).catch(() => undefined);
            fail("GMAIL_SLOT_INPUT", 400);
          }
          if (draft.tenantId !== tenantId || draft.revision !== stored.revision) fail("GMAIL_SLOT_INPUT", 400);
          draft.revision++; const next = checked(NativeGmailSlotSchema, draft);
          currentTime(ctx); await write(ctx, next); return structuredClone(next);
        } finally { await release(); }
      }));
      queues.set(path, task);
      try { return await task; } finally { if (queues.get(path) === task) queues.delete(path); }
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
            try { const item = await readDigest(ctx, match[1]); if (item) items.push(item); else unavailable++; }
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
