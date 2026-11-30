/** Private encrypted ACL registry. These are trusted server primitives, not HTTP
 * handlers or actor authorization. Hold the live parent project gate and obtain
 * current manager authority before preparing a replacement policy. The leaf
 * never reacquires a parent gate, including when called from cache authorization.
 * No credentials, provider requests, mailbox content or plaintext ACL files.
 * AEAD authenticates files; complete offline rollback of a valid old envelope
 * requires a separate authoritative coordinator fence/private filesystem trust. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { validateGmailMailboxAccessPolicy, type GmailMailboxAccessPolicy } from "./gmail-mailbox-access.js";
import { gmailMailboxFamilyId } from "./gmail-mailbox-cache.js";
import type { GmailInboxBinding } from "./gmail-inbox-reader.js";
import { googleGrantRevokeGroupId } from "./google-grant-vault.js";
import { assertGoogleGrantCapability, type GoogleGrantGateCapability, type GoogleGrantGateOperation } from "./google-grant-lifecycle-gate.js";

const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const bindingSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), connectionId: reference,
  principalId: z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
  mailboxEmail: z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u), revision: reference }).strict();
const scopeSchema = z.object({ projectId: z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u), groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u),
  groupEpoch: integer, binding: bindingSchema, epoch: opaque }).strict();
export type GmailMailboxPolicyScope = z.infer<typeof scopeSchema>;
export type GmailMailboxPolicyStoreOptions = { root: string; gateRoot: string; capability: GoogleGrantGateCapability; env?: Record<string, string | undefined>; now?: () => number };
export type GmailMailboxPolicySummary = { revision: number; state: "absent" | "active" | "revoked"; policyRevision: number | null };

const payloadSchema = z.object({ version: z.literal(1), documentId: digest, familyId: digest, documentRevision: integer.refine(value => value > 0),
  projectId: scopeSchema.shape.projectId, groupId: scopeSchema.shape.groupId, groupEpoch: integer, gateRootDigest: digest,
  state: z.enum(["active", "revoked"]), binding: bindingSchema.nullable(), retiredBindingDigest: digest.nullable(), epoch: opaque,
  policy: z.unknown().nullable(), updatedAt: z.string().datetime({ offset: true }) }).strict();
type Payload = z.infer<typeof payloadSchema>;
const encoded = z.string().min(1).max(180_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelopeSchema = z.object({ version: z.literal(1), algorithm: z.literal("aes-256-gcm"), documentId: digest, familyId: digest, bindingDigest: digest,
  documentRevision: integer.refine(value => value > 0), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u), iv: encoded, tag: encoded, ciphertext: encoded }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
type Stored = { revision: number; payload: Payload; policy: GmailMailboxAccessPolicy | null };
const maxPlainBytes = 128 * 1024, maxEnvelopeBytes = 192 * 1024;
const queues = new Map<string, Promise<unknown>>();
const messages = { GMAIL_POLICY_INPUT: "Check the private mailbox policy fields.", GMAIL_POLICY_GATE: "A current exact mailbox policy lifecycle gate is required.",
  GMAIL_POLICY_ENCRYPTION: "Mailbox policy encryption is unavailable.", GMAIL_POLICY_STORAGE: "The encrypted mailbox policy needs administrator review. Saved policy was preserved.",
  GMAIL_POLICY_CONFLICT: "Mailbox policy changed. Reload before retrying.", GMAIL_POLICY_STALE_BINDING: "Mailbox policy binding or epoch changed.",
  GMAIL_POLICY_NEW_BINDING_REQUIRED: "A newly verified binding and fresh epoch are required after policy revocation.",
  GMAIL_POLICY_BUSY: "Mailbox policy storage is busy. Retry shortly.", GMAIL_POLICY_CAPACITY: "Mailbox policy reached its bounded capacity." };
type ErrorCode = keyof typeof messages;
export class GmailMailboxPolicyStoreError extends Error {
  constructor(readonly code: ErrorCode, readonly statusCode = 409) { super(messages[code]); this.name = "GmailMailboxPolicyStoreError"; }
}
function fail(code: ErrorCode, status = 409): never { throw new GmailMailboxPolicyStoreError(code, status); }
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value); if (!result.success) fail("GMAIL_POLICY_INPUT", 400); return result.data;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const resource = (binding: GmailInboxBinding) => ({ tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail });
const bindingDigest = (binding: GmailInboxBinding) => hash(["gmail-mailbox-policy-binding-v1", binding]);
const sameBinding = (left: GmailInboxBinding, right: GmailInboxBinding) => bindingDigest(left) === bindingDigest(right);
function encryption(source: Record<string, string | undefined>) {
  const secret = source.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = source.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1";
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret) || !envelopeSchema.shape.keyId.safeParse(keyId).success) fail("GMAIL_POLICY_ENCRYPTION", 503);
  return { keyId, key: createHash("sha256").update("phantomforce:gmail-mailbox-policy:v1\0").update(secret).digest() };
}
function scope(input: GmailMailboxPolicyScope) {
  const value = checked(scopeSchema, input);
  // The canonical project/principal group deliberately excludes the client.
  const group = googleGrantRevokeGroupId({ projectId: value.projectId, clientId: "gmail-policy-scope.apps.googleusercontent.com",
    principal: { issuer: "https://accounts.google.com", subject: value.binding.principalId } });
  if (group !== value.groupId) fail("GMAIL_POLICY_INPUT", 400); return value;
}
function rootPath(value: unknown) {
  if (typeof value !== "string" || !isAbsolute(value) || value.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value)) fail("GMAIL_POLICY_INPUT", 400);
  const root = resolve(value); if (root === parse(root).root) fail("GMAIL_POLICY_INPUT", 400); return root;
}
/** Metadata-only path derivation; resource ID capabilities still use cache family ID. */
export function gmailMailboxPolicyDocumentPath(input: GmailMailboxPolicyScope, options: Pick<GmailMailboxPolicyStoreOptions, "root">) {
  if (!options || typeof options !== "object") fail("GMAIL_POLICY_INPUT", 400);
  const value = scope(input), familyId = gmailMailboxFamilyId(resource(value.binding));
  return join(rootPath(options.root), "gpolicy_" + hash(["gmail-mailbox-policy-document-v1", value.projectId, familyId]) + ".json");
}
function context(input: GmailMailboxPolicyScope, operation: GoogleGrantGateOperation, options: GmailMailboxPolicyStoreOptions) {
  if (!options || typeof options !== "object") fail("GMAIL_POLICY_INPUT", 400);
  const value = scope(input), root = rootPath(options.root), gateRoot = rootPath(options.gateRoot), capability = options.capability;
  const familyId = gmailMailboxFamilyId(resource(value.binding)), documentId = hash(["gmail-mailbox-policy-document-v1", value.projectId, familyId]);
  const now = options.now ?? Date.now; if (typeof now !== "function") fail("GMAIL_POLICY_ENCRYPTION", 503);
  const { keyId, key } = encryption(options.env || process.env);
  function assertCurrent() {
    try { assertGoogleGrantCapability(capability, { projectId: value.projectId, gateRoot, groupId: value.groupId, epoch: value.groupEpoch, operation, resourceId: familyId, storageRoot: root }); }
    catch { fail("GMAIL_POLICY_GATE"); }
  }
  assertCurrent();
  return { ...value, root, gateRoot, gateRootDigest: hash(gateRoot), familyId, documentId, path: join(root, "gpolicy_" + documentId + ".json"), keyId, key, now, assertCurrent };
}
type Context = ReturnType<typeof context>;
type StorageContext = Omit<Context, "binding">;
const comparablePath = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
async function safeRoot(ctx: StorageContext, create: boolean): Promise<boolean> {
  const parsed = parse(ctx.root); let current = parsed.root;
  for (const segment of ctx.root.slice(parsed.root.length).split(sep).filter(Boolean)) {
    current = join(current, segment); ctx.assertCurrent();
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!create) return false;
      ctx.assertCurrent(); await mkdir(current, { mode: 0o700 }); ctx.assertCurrent(); info = await lstat(current);
    }
    ctx.assertCurrent(); if (info.isSymbolicLink() || !info.isDirectory()) fail("GMAIL_POLICY_STORAGE", 503);
    const actual = await realpath(current); ctx.assertCurrent();
    if (comparablePath(actual) !== comparablePath(current)) fail("GMAIL_POLICY_STORAGE", 503);
  }
  return true;
}
async function safeLeaf(ctx: StorageContext, path: string, absent = false) {
  ctx.assertCurrent();
  try {
    const info = await lstat(path); ctx.assertCurrent();
    if (info.isSymbolicLink() || !info.isFile() || info.nlink > 1) fail("GMAIL_POLICY_STORAGE", 503);
    const actual = await realpath(path); ctx.assertCurrent();
    if (comparablePath(actual) !== comparablePath(path)) fail("GMAIL_POLICY_STORAGE", 503); return info;
  } catch (error) { if (absent && (error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function decoded(value: string) { const bytes = Buffer.from(value, "base64"); if (bytes.toString("base64") !== value) fail("GMAIL_POLICY_STORAGE", 503); return bytes; }
const aad = (envelope: Envelope) => Buffer.from(JSON.stringify(["phantomforce.gmail-mailbox-policy.v1", envelope.documentId, envelope.familyId, envelope.bindingDigest, envelope.documentRevision, envelope.keyId]));
function validatedPayload(payload: Payload, envelope: Envelope, ctx: StorageContext): Stored {
  if (payload.documentId !== ctx.documentId || payload.familyId !== ctx.familyId || payload.documentRevision !== envelope.documentRevision
    || payload.projectId !== ctx.projectId || payload.groupId !== ctx.groupId || payload.gateRootDigest !== ctx.gateRootDigest || payload.groupEpoch > ctx.groupEpoch) fail("GMAIL_POLICY_STORAGE", 503);
  let policy: GmailMailboxAccessPolicy | null = null;
  if (payload.state === "active") {
    if (!payload.binding || payload.retiredBindingDigest || gmailMailboxFamilyId(resource(payload.binding)) !== ctx.familyId) fail("GMAIL_POLICY_STORAGE", 503);
    try { policy = validateGmailMailboxAccessPolicy(payload.policy); } catch { fail("GMAIL_POLICY_STORAGE", 503); }
    if (policy.state !== "active" || JSON.stringify(policy.resource) !== JSON.stringify(resource(payload.binding)) || policy.bindingRevision !== payload.binding.revision || policy.epoch !== payload.epoch
      || envelope.bindingDigest !== bindingDigest(payload.binding)) fail("GMAIL_POLICY_STORAGE", 503);
  } else if (payload.binding !== null || payload.policy !== null || !payload.retiredBindingDigest || payload.retiredBindingDigest !== envelope.bindingDigest) fail("GMAIL_POLICY_STORAGE", 503);
  return { revision: envelope.documentRevision, payload, policy };
}
async function readStored(ctx: StorageContext): Promise<Stored | null> {
  let handle;
  try {
    if (!await safeRoot(ctx, false)) return null;
    const before = await safeLeaf(ctx, ctx.path, true); if (!before) return null;
    ctx.assertCurrent(); handle = await open(ctx.path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); ctx.assertCurrent();
    const info = await handle.stat(); ctx.assertCurrent();
    if (!info.isFile() || info.size > maxEnvelopeBytes || info.dev !== before.dev || info.ino !== before.ino) fail("GMAIL_POLICY_STORAGE", 503);
    const chunks: Buffer[] = []; let count = 0;
    while (true) {
      const chunk = Buffer.alloc(8192), read = await handle.read(chunk, 0, chunk.length, null); ctx.assertCurrent();
      if (!read.bytesRead) break; count += read.bytesRead; if (count > maxEnvelopeBytes) fail("GMAIL_POLICY_STORAGE", 503); chunks.push(chunk.subarray(0, read.bytesRead));
    }
    const after = await safeLeaf(ctx, ctx.path); ctx.assertCurrent();
    if (!after || after.dev !== info.dev || after.ino !== info.ino) fail("GMAIL_POLICY_STORAGE", 503);
    const envelope = envelopeSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    if (envelope.documentId !== ctx.documentId || envelope.familyId !== ctx.familyId || envelope.keyId !== ctx.keyId) fail("GMAIL_POLICY_STORAGE", 503);
    const iv = decoded(envelope.iv), tag = decoded(envelope.tag), ciphertext = decoded(envelope.ciphertext);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > maxPlainBytes) fail("GMAIL_POLICY_STORAGE", 503);
    ctx.assertCurrent(); const decipher = createDecipheriv("aes-256-gcm", ctx.key, iv); decipher.setAAD(aad(envelope)); decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]); if (plain.length > maxPlainBytes) fail("GMAIL_POLICY_STORAGE", 503);
    return validatedPayload(payloadSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain))), envelope, ctx);
  } finally { await handle?.close(); }
}
async function leafLock(ctx: StorageContext) {
  const path = ctx.path + ".lock", deadline = performance.now() + 3000;
  while (true) {
    await safeLeaf(ctx, path, true); ctx.assertCurrent();
    let handle;
    try {
      handle = await open(path, "wx", 0o600); ctx.assertCurrent();
      const acquired = handle;
      return async () => { await acquired.close(); await unlink(path); };
    } catch (error) {
      if (handle) { await handle.close(); await unlink(path); }
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("GMAIL_POLICY_BUSY", 503); await delay(20);
    }
  }
}
async function gated<T>(ctx: StorageContext, work: () => Promise<T>): Promise<T> {
  ctx.assertCurrent(); const prior = queues.get(ctx.path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(async () => {
    ctx.assertCurrent(); await safeRoot(ctx, true); const release = await leafLock(ctx);
    try { ctx.assertCurrent(); const result = await work(); ctx.assertCurrent(); return result; } finally { await release(); }
  });
  queues.set(ctx.path, task);
  try { const result = await task; ctx.assertCurrent(); return result; }
  catch (error) { if (error instanceof GmailMailboxPolicyStoreError) throw error; return fail("GMAIL_POLICY_STORAGE", 503); }
  finally { if (queues.get(ctx.path) === task) queues.delete(ctx.path); }
}
async function syncDirectory(ctx: StorageContext) {
  let handle;
  try { ctx.assertCurrent(); handle = await open(ctx.root, constants.O_RDONLY); ctx.assertCurrent(); await handle.sync(); ctx.assertCurrent(); }
  // Windows may not expose a syncable directory descriptor. The pending file
  // itself is always fsynced before atomic replacement on every platform.
  catch (error) { if (process.platform !== "win32" || !["EPERM", "EACCES", "EISDIR", "EINVAL", "ENOTSUP"].includes(String((error as NodeJS.ErrnoException).code))) throw error; }
  finally { await handle?.close(); }
}
async function clearPending(ctx: StorageContext) {
  await safeRoot(ctx, false);
  const pending = ctx.path + ".pending", prior = await safeLeaf(ctx, pending, true);
  if (prior) { ctx.assertCurrent(); await unlink(pending); ctx.assertCurrent(); await syncDirectory(ctx); }
}
async function writeStored(ctx: Context, payload: Payload) {
  const checkedPayload = payloadSchema.parse(payload), plain = Buffer.from(JSON.stringify(checkedPayload));
  if (plain.length > maxPlainBytes) fail("GMAIL_POLICY_CAPACITY");
  const envelope: Envelope = { version: 1, algorithm: "aes-256-gcm", documentId: ctx.documentId, familyId: ctx.familyId,
    bindingDigest: payload.binding ? bindingDigest(payload.binding) : payload.retiredBindingDigest!, documentRevision: payload.documentRevision,
    keyId: ctx.keyId, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", ctx.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  validatedPayload(checkedPayload, envelope, ctx);
  const serialized = JSON.stringify(envelopeSchema.parse(envelope)); if (Buffer.byteLength(serialized) > maxEnvelopeBytes) fail("GMAIL_POLICY_CAPACITY");
  const pending = ctx.path + ".pending"; let handle;
  await safeRoot(ctx, false); await safeLeaf(ctx, ctx.path, true); await clearPending(ctx);
  try {
    ctx.assertCurrent(); handle = await open(pending, "wx", 0o600); ctx.assertCurrent(); await handle.writeFile(serialized); ctx.assertCurrent();
    await handle.sync(); ctx.assertCurrent(); await handle.close(); handle = undefined;
    await safeRoot(ctx, false); await safeLeaf(ctx, pending); await safeLeaf(ctx, ctx.path, true);
    ctx.assertCurrent(); await rename(pending, ctx.path); ctx.assertCurrent(); await syncDirectory(ctx);
  } finally { await handle?.close(); await unlink(pending).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}
function exactStored(stored: Stored, ctx: Context, active = false) {
  const digest = stored.payload.binding ? bindingDigest(stored.payload.binding) : stored.payload.retiredBindingDigest;
  if (digest !== bindingDigest(ctx.binding) || stored.payload.epoch !== ctx.epoch || (active && stored.payload.groupEpoch !== ctx.groupEpoch)) fail("GMAIL_POLICY_STALE_BINDING");
}
const summary = (stored: Stored | null): GmailMailboxPolicySummary => ({ revision: stored?.revision || 0, state: stored?.payload.state || "absent", policyRevision: stored?.policy?.revision || null });
function nextRevision(stored: Stored | null) { const next = (stored?.revision || 0) + 1; if (!Number.isSafeInteger(next)) fail("GMAIL_POLICY_CAPACITY"); return next; }
function timestamp(ctx: Context) { const at = ctx.now(); if (!Number.isSafeInteger(at) || at < 1 || !Number.isFinite(new Date(at).getTime())) fail("GMAIL_POLICY_INPUT", 400); return new Date(at).toISOString(); }

export async function readGmailMailboxPolicy(input: GmailMailboxPolicyScope, options: GmailMailboxPolicyStoreOptions) {
  const ctx = context(input, "policy_read", options);
  return gated(ctx, async () => { const stored = await readStored(ctx); if (stored) exactStored(stored, ctx, stored.payload.state === "active");
    ctx.assertCurrent(); return { ...summary(stored), policy: stored?.policy ? structuredClone(stored.policy) : null }; });
}
/** Coordinator-only atomic same-resource ACL rebind. Existing delegates are
 * explicit, server-prepared policy; fresh role checks remain the caller's duty. */
export async function rebindGmailMailboxPolicy(input: GmailMailboxPolicyScope,
  fieldsInput: { expectedRevision: number; newBinding: GmailInboxBinding; newEpoch: string; policy: GmailMailboxAccessPolicy }, options: GmailMailboxPolicyStoreOptions) {
  const fields = checked(z.object({ expectedRevision: integer, newBinding: bindingSchema, newEpoch: opaque, policy: z.unknown() }).strict(), fieldsInput);
  let replacement: GmailMailboxAccessPolicy; try { replacement = validateGmailMailboxAccessPolicy(fields.policy); } catch { fail("GMAIL_POLICY_INPUT", 400); }
  const ctx = context(input, "policy_write", options);
  if (JSON.stringify(resource(fields.newBinding)) !== JSON.stringify(resource(ctx.binding)) || fields.newBinding.revision === ctx.binding.revision || fields.newEpoch === ctx.epoch
    || replacement.state !== "active" || replacement.bindingRevision !== fields.newBinding.revision || replacement.epoch !== fields.newEpoch
    || JSON.stringify(replacement.resource) !== JSON.stringify(resource(fields.newBinding))) fail("GMAIL_POLICY_INPUT", 400);
  return gated(ctx, async () => {
    const stored = await readStored(ctx);
    if (stored?.payload.state === "active" && stored.payload.binding && sameBinding(stored.payload.binding, fields.newBinding)
      && stored.payload.epoch === fields.newEpoch && stored.revision === fields.expectedRevision + 1 && stored.policy?.revision === replacement.revision) {
      if (JSON.stringify(stored.policy) !== JSON.stringify(replacement)) fail("GMAIL_POLICY_CONFLICT"); return summary(stored);
    }
    if (!stored || stored.payload.state !== "active" || stored.revision !== fields.expectedRevision) fail("GMAIL_POLICY_CONFLICT");
    exactStored(stored, ctx, true); if (replacement.revision !== stored.policy!.revision + 1) fail("GMAIL_POLICY_CONFLICT");
    const payload: Payload = { ...stored.payload, documentRevision: nextRevision(stored), binding: fields.newBinding, epoch: fields.newEpoch,
      policy: replacement, updatedAt: timestamp(ctx), groupEpoch: ctx.groupEpoch };
    await writeStored(ctx, payload); ctx.assertCurrent(); return { revision: payload.documentRevision, state: "active" as const, policyRevision: replacement.revision };
  });
}
export async function writeGmailMailboxPolicy(input: GmailMailboxPolicyScope, fieldsInput: { expectedRevision: number; expectedBinding: GmailInboxBinding | null; expectedEpoch: string | null; policy: GmailMailboxAccessPolicy }, options: GmailMailboxPolicyStoreOptions) {
  const fields = checked(z.object({ expectedRevision: integer, expectedBinding: bindingSchema.nullable(), expectedEpoch: opaque.nullable(), policy: z.unknown() }).strict(), fieldsInput);
  let replacement: GmailMailboxAccessPolicy;
  try { replacement = validateGmailMailboxAccessPolicy(fields.policy); } catch { fail("GMAIL_POLICY_INPUT", 400); }
  const ctx = context(input, "policy_write", options);
  if (replacement.state !== "active" || replacement.bindingRevision !== ctx.binding.revision || replacement.epoch !== ctx.epoch
    || JSON.stringify(replacement.resource) !== JSON.stringify(resource(ctx.binding)) || (fields.expectedBinding && gmailMailboxFamilyId(resource(fields.expectedBinding)) !== ctx.familyId)) fail("GMAIL_POLICY_INPUT", 400);
  return gated(ctx, async () => {
    const stored = await readStored(ctx);
    if ((stored?.revision || 0) !== fields.expectedRevision) fail("GMAIL_POLICY_CONFLICT");
    if (!stored) { if (fields.expectedBinding !== null || fields.expectedEpoch !== null || replacement.revision !== 1) fail("GMAIL_POLICY_CONFLICT"); }
    else {
      if (!fields.expectedBinding || fields.expectedEpoch !== stored.payload.epoch || bindingDigest(fields.expectedBinding) !== (stored.payload.binding ? bindingDigest(stored.payload.binding) : stored.payload.retiredBindingDigest)) fail("GMAIL_POLICY_STALE_BINDING");
      if (stored.payload.state === "active") {
        exactStored(stored, ctx, true);
        if (replacement.revision !== stored.policy!.revision + 1) fail("GMAIL_POLICY_CONFLICT");
      } else if (sameBinding(fields.expectedBinding, ctx.binding) || fields.expectedEpoch === ctx.epoch || replacement.revision !== 1) fail("GMAIL_POLICY_NEW_BINDING_REQUIRED");
    }
    const payload: Payload = { version: 1, documentId: ctx.documentId, familyId: ctx.familyId, documentRevision: nextRevision(stored), projectId: ctx.projectId,
      groupId: ctx.groupId, groupEpoch: ctx.groupEpoch, gateRootDigest: ctx.gateRootDigest, state: "active", binding: ctx.binding, retiredBindingDigest: null,
      epoch: ctx.epoch, policy: replacement, updatedAt: timestamp(ctx) };
    await writeStored(ctx, payload); ctx.assertCurrent(); return { revision: payload.documentRevision, state: "active" as const, policyRevision: replacement.revision };
  });
}
/** Exact purge capability only. A lost-response retry accepts the tombstone's
 * current revision or its immediately preceding revision, with identical scope. */
export async function purgeGmailMailboxPolicy(input: GmailMailboxPolicyScope, fieldsInput: { expectedRevision: number }, options: GmailMailboxPolicyStoreOptions) {
  const fields = checked(z.object({ expectedRevision: integer }).strict(), fieldsInput), ctx = context(input, "purge", options);
  return gated(ctx, async () => {
    const stored = await readStored(ctx); if (stored) exactStored(stored, ctx);
    if (stored?.payload.state === "revoked") {
      if (fields.expectedRevision !== stored.revision && fields.expectedRevision !== stored.revision - 1) fail("GMAIL_POLICY_CONFLICT");
      await clearPending(ctx);
      ctx.assertCurrent(); return summary(stored);
    }
    if ((stored?.revision || 0) !== fields.expectedRevision) fail("GMAIL_POLICY_CONFLICT");
    const payload: Payload = { version: 1, documentId: ctx.documentId, familyId: ctx.familyId, documentRevision: nextRevision(stored), projectId: ctx.projectId,
      groupId: ctx.groupId, groupEpoch: ctx.groupEpoch, gateRootDigest: ctx.gateRootDigest, state: "revoked", binding: null, retiredBindingDigest: bindingDigest(ctx.binding),
      epoch: ctx.epoch, policy: null, updatedAt: timestamp(ctx) };
    await writeStored(ctx, payload); ctx.assertCurrent(); return { revision: payload.documentRevision, state: "revoked" as const, policyRevision: null };
  });
}

/** Coordinator-only removal of an already-revoked, empty policy document.
 * Opaque refs come from its encrypted deleting-phase retirement record. A live
 * exact purge capability is mandatory; no actor or HTTP assertion is accepted. */
const retiredPolicySchema = z.object({ familyId: digest, documentId: digest, epoch: opaque, revision: integer.refine(value => value > 0), retiredBindingDigest: digest }).strict();
export type RetiredGmailPolicyRef = z.infer<typeof retiredPolicySchema>;
export type RetiredGmailPolicyOptions = GmailMailboxPolicyStoreOptions & { projectId: string; groupId: string; groupEpoch: number };
export function makeRetiredGmailPolicyRef(input: GmailMailboxPolicyScope, revision: number): RetiredGmailPolicyRef {
  const value = scope(input), familyId = gmailMailboxFamilyId(resource(value.binding));
  return checked(retiredPolicySchema, { familyId, documentId: hash(["gmail-mailbox-policy-document-v1", value.projectId, familyId]), epoch: value.epoch, revision, retiredBindingDigest: bindingDigest(value.binding) });
}
export function retiredGmailPolicyPath(input: RetiredGmailPolicyRef, root: string) { const ref = checked(retiredPolicySchema, input); return join(rootPath(root), "gpolicy_" + ref.documentId + ".json"); }
function retiredPolicyContext(input: RetiredGmailPolicyRef, options: RetiredGmailPolicyOptions) {
  const ref = checked(retiredPolicySchema, input), root = rootPath(options.root), gateRoot = rootPath(options.gateRoot), projectId = checked(scopeSchema.shape.projectId, options.projectId), groupId = checked(scopeSchema.shape.groupId, options.groupId), groupEpoch = checked(integer, options.groupEpoch), capability = options.capability, now = options.now || Date.now;
  if (ref.documentId !== hash(["gmail-mailbox-policy-document-v1", projectId, ref.familyId])) fail("GMAIL_POLICY_INPUT", 400);
  const assertCurrent = () => { try { assertGoogleGrantCapability(capability, { projectId, gateRoot, groupId, epoch: groupEpoch, operation: "purge", resourceId: ref.familyId, storageRoot: root }); } catch { fail("GMAIL_POLICY_GATE"); } };
  assertCurrent(); const { keyId, key } = encryption({ ...(options.env || process.env) });
  return { ref, root, gateRoot, projectId, groupId, groupEpoch, now, keyId, key, gateRootDigest: hash(gateRoot), familyId: ref.familyId, documentId: ref.documentId, epoch: ref.epoch, path: retiredGmailPolicyPath(ref, root), assertCurrent };
}
type RetiredPolicyContext = ReturnType<typeof retiredPolicyContext>;
type RetiredPolicyPin = { path: string; handle: FileHandle; info: Stats; stored: Stored };
const sameRetiredPolicyFile = (left: Stats, right: Stats) => right.isFile() && !right.isSymbolicLink() && right.nlink === 1 && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
async function pinRetiredPolicy(ctx: RetiredPolicyContext, path: string, pending = false): Promise<RetiredPolicyPin | null> {
  let handle: FileHandle | undefined;
  try {
    const info = await safeLeaf(ctx, path, true); if (!info) return null;
    ctx.assertCurrent(); if (info.nlink !== 1 || info.size > maxEnvelopeBytes) fail("GMAIL_POLICY_STORAGE", 503);
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); ctx.assertCurrent(); if (!sameRetiredPolicyFile(info, await handle.stat())) fail("GMAIL_POLICY_STORAGE", 503);
    const stored = await readStored({ ...ctx, path }); ctx.assertCurrent(); const after = await safeLeaf(ctx, path);
    if (!stored || !after || !sameRetiredPolicyFile(info, await handle.stat()) || !sameRetiredPolicyFile(info, after)) fail("GMAIL_POLICY_STORAGE", 503);
    const value = stored.payload;
    if (value.state !== "revoked" || value.binding || value.policy || value.epoch !== ctx.ref.epoch || value.retiredBindingDigest !== ctx.ref.retiredBindingDigest
      || (pending ? stored.revision !== ctx.ref.revision && stored.revision !== ctx.ref.revision + 1 : stored.revision !== ctx.ref.revision)) fail("GMAIL_POLICY_CONFLICT");
    const result = { path, handle, info, stored }; handle = undefined; return result;
  } finally { await handle?.close(); }
}
async function removeRetiredPolicyPin(ctx: RetiredPolicyContext, pin: RetiredPolicyPin) {
  ctx.assertCurrent(); await safeRoot(ctx, false); const leaf = await safeLeaf(ctx, pin.path);
  if (!leaf || !sameRetiredPolicyFile(pin.info, await pin.handle.stat()) || !sameRetiredPolicyFile(pin.info, leaf)) fail("GMAIL_POLICY_STORAGE", 503);
  ctx.assertCurrent(); await unlink(pin.path); ctx.assertCurrent(); await syncDirectory(ctx); ctx.assertCurrent();
}
export async function inspectRetiredGmailPolicy(input: RetiredGmailPolicyRef, options: RetiredGmailPolicyOptions) {
  const ctx = retiredPolicyContext(input, options);
  return gated(ctx, async () => { let main: RetiredPolicyPin | null = null, pending: RetiredPolicyPin | null = null;
    try { main = await pinRetiredPolicy(ctx, ctx.path); pending = await pinRetiredPolicy(ctx, ctx.path + ".pending", true); ctx.assertCurrent(); return { state: main ? "revoked" as const : "missing" as const, revision: main?.stored.revision || 0, pending: Boolean(pending) }; }
    finally { await pending?.handle.close(); await main?.handle.close(); }
  });
}
export async function deleteRetiredGmailPolicy(input: RetiredGmailPolicyRef, fields: { allowMissing: boolean }, options: RetiredGmailPolicyOptions) {
  const selected = checked(z.object({ allowMissing: z.boolean() }).strict(), fields), ctx = retiredPolicyContext(input, options);
  return gated(ctx, async () => { let main: RetiredPolicyPin | null = null, pending: RetiredPolicyPin | null = null;
    try { main = await pinRetiredPolicy(ctx, ctx.path); pending = await pinRetiredPolicy(ctx, ctx.path + ".pending", true);
      if (!main && !selected.allowMissing) fail("GMAIL_POLICY_CONFLICT");
      if (pending) await removeRetiredPolicyPin(ctx, pending); if (main) await removeRetiredPolicyPin(ctx, main); ctx.assertCurrent(); return { deleted: true as const };
    } finally { await pending?.handle.close(); await main?.handle.close(); }
  });
}
