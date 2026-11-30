/**
 * Private Google credential primitive. This module does not authenticate actors,
 * verify OIDC assertions, call Google, or establish mailbox ownership. Routes must
 * enforce current manager/delegate authority and verify the provider's principal
 * and resource before calling it. A stored credential never auto-connects a tenant.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import type { Dir, Stats } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertGoogleGrantCapability, type GoogleGrantGateCapability, type GoogleGrantGateOperation } from "./google-grant-lifecycle-gate.js";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";

const opaque = (maximum: number) => z.string().min(1).max(maximum).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u);
const stamp = z.string().datetime({ offset: true });
const authorizationId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const GoogleGrantAuthorizationContextSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("youtube_channel"), channelId: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), authorizationId: authorizationId.optional() }).strict(),
  z.object({ kind: z.literal("gmail_mailbox"), authorizationId }).strict(),
]);
export const GoogleGrantIdentitySchema = z.object({
  projectId: opaque(160), clientId: z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u),
  principal: z.object({ issuer: z.literal("https://accounts.google.com"), subject: z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u) }).strict(),
  // A selected YouTube channel can have its own provider token context even
  // under the same Google login/client. This locator is verified by the native
  // channel transport; merely supplying it never proves provider authorization.
  authorizationContext: GoogleGrantAuthorizationContextSchema.optional(),
}).strict();
export type GoogleGrantIdentity = z.infer<typeof GoogleGrantIdentitySchema>;
const capability = z.enum(["gmail.readonly", "youtube.readonly", "youtube.analytics.readonly"]);
export type GoogleGrantCapability = z.infer<typeof capability>;
const capabilities = z.array(capability).min(1).max(3).refine(values => new Set(values).size === values.length);
export const GoogleGrantBindingSchema = z.object({
  tenantId: tenant, identity: GoogleGrantIdentitySchema, resourceType: z.enum(["gmail_mailbox", "youtube_channel"]), resourceId: opaque(255),
}).strict().refine(value => value.resourceType !== "gmail_mailbox" || (value.resourceId === value.identity.principal.subject
    && (!value.identity.authorizationContext || value.identity.authorizationContext.kind === "gmail_mailbox")))
  .refine(value => value.resourceType !== "youtube_channel" || (/^UC[A-Za-z0-9_-]{22}$/u.test(value.resourceId)
    && (!value.identity.authorizationContext || value.identity.authorizationContext.kind === "youtube_channel" && value.identity.authorizationContext.channelId === value.resourceId)));
export type GoogleGrantBinding = z.infer<typeof GoogleGrantBindingSchema>;
const secretToken = z.string().min(1).max(32768).refine(value => !/[\s\u0000-\u001f\u007f]/u.test(value));
const scopes = z.array(z.string().min(1).max(300).refine(value => /^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]+)$/u.test(value))).max(100)
  .refine(values => new Set(values).size === values.length);
const tokenSchema = z.object({ accessToken: secretToken, refreshToken: secretToken.nullable().default(null), expiresAt: stamp, scopes }).strict();
export type GoogleGrantTokens = z.infer<typeof tokenSchema>;
export const GoogleGrantConnectionTokensSchema = tokenSchema.omit({ refreshToken: true }).extend({ refreshToken: secretToken.nullable().optional() }).strict();
export const GoogleGrantRefreshTokensSchema = tokenSchema.omit({ refreshToken: true, scopes: true }).extend({ refreshToken: secretToken.optional(), scopes: scopes.optional() }).strict();
const connectTokenSchema = GoogleGrantConnectionTokensSchema, refreshSchema = GoogleGrantRefreshTokensSchema;
const bindingRecordSchema = z.object({ id: z.string().regex(/^ggb_[a-f0-9]{40}$/u), revision: z.number().int().positive(),
  state: z.enum(["active", "disconnected"]), locator: GoogleGrantBindingSchema.nullable(), capabilities: z.array(capability).max(3), updatedAt: stamp }).strict();
const payloadSchema = z.object({ schemaVersion: z.literal(1), identity: GoogleGrantIdentitySchema.nullable(), credentialRevision: z.number().int().nonnegative(),
  tokens: tokenSchema.nullable(), bindings: z.array(bindingRecordSchema).max(512), createdAt: stamp, updatedAt: stamp,
  updatedBy: z.string().min(1).max(180).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)) }).strict();
type Payload = z.infer<typeof payloadSchema>;
const base64 = z.string().min(1).max(2 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelopeSchema = z.object({ schemaVersion: z.literal(1), credentialId: z.string().regex(/^ggc_[a-f0-9]{64}$/u), documentRevision: z.number().int().positive(),
  algorithm: z.literal("aes-256-gcm"), keyId: opaque(64), iv: base64, tag: base64, ciphertext: base64 }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
export type GoogleGrantVaultOptions = { root?: string; lifecycleRoot?: string; env?: Record<string, string | undefined>; now?: () => number; capability?: GoogleGrantGateCapability };
type MutationOptions = GoogleGrantVaultOptions & { actor: string };
type Stored = { documentRevision: number; payload: Payload; fingerprint?: string; byteLength?: number };
const byteLimit = 2 * 1024 * 1024;
const defaultRoot = process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA, "PhantomForce/credentials/google-grants")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/google-grants");
const defaultLifecycleRoot = process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA, "PhantomForce/credentials/google-grant-lifecycle")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/google-grant-lifecycle");
const lifecycleRoot = (options: GoogleGrantVaultOptions) => resolve(options.lifecycleRoot || options.env?.PHANTOMFORCE_GOOGLE_GRANT_LIFECYCLE_DIR || process.env.PHANTOMFORCE_GOOGLE_GRANT_LIFECYCLE_DIR || defaultLifecycleRoot);
const locks = new Map<string, Promise<unknown>>();
const scopeFor: Record<GoogleGrantCapability, string> = {
  "gmail.readonly": "https://www.googleapis.com/auth/gmail.readonly",
  "youtube.readonly": "https://www.googleapis.com/auth/youtube.readonly",
  "youtube.analytics.readonly": "https://www.googleapis.com/auth/yt-analytics.readonly",
};
function fail(code: string, message: string, statusCode = 400): never { throw Object.assign(new Error(message), { code, statusCode }); }
function checked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input); if (!result.success) fail("GOOGLE_GRANT_INPUT_INVALID", "Check the Google credential identity and fields."); return result.data;
}
function identityParts(identity: GoogleGrantIdentity) { return [identity.projectId, identity.clientId, identity.principal.issuer, identity.principal.subject]; }
export function googleGrantCredentialId(identity: GoogleGrantIdentity) {
  const value = checked(GoogleGrantIdentitySchema, identity);
  // Preserve every existing uncontexted credential ID. New channel contexts
  // receive separate bundles rather than replacing Gmail or another channel.
  const parts: string[] = ["google-credential-v1", ...identityParts(value)];
  if (value.authorizationContext) {
    parts.push("authorization-context-v1", value.authorizationContext.kind);
    if (value.authorizationContext.kind === "youtube_channel") parts.push(value.authorizationContext.channelId);
  }
  if (value.authorizationContext?.authorizationId) parts.push("authorization-id-v1", value.authorizationContext.authorizationId);
  return "ggc_" + createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
/** This grouping deliberately excludes OAuth client, channel context and workspace identity. */
export function googleGrantRevokeGroupId(identity: GoogleGrantIdentity) {
  const value = checked(GoogleGrantIdentitySchema, identity);
  return "ggr_" + createHash("sha256").update(JSON.stringify(["google-project-principal-v1", value.projectId, value.principal.issuer, value.principal.subject])).digest("hex");
}
export function googleGrantBindingId(binding: GoogleGrantBinding) {
  const value = checked(GoogleGrantBindingSchema, binding);
  return "ggb_" + createHash("sha256").update(JSON.stringify([value.tenantId, googleGrantCredentialId(value.identity), value.resourceType, value.resourceId])).digest("hex").slice(0, 40);
}
function rootPath(options: GoogleGrantVaultOptions) { return resolve(options.root || options.env?.PHANTOMFORCE_GOOGLE_GRANT_VAULT_DIR || process.env.PHANTOMFORCE_GOOGLE_GRANT_VAULT_DIR || defaultRoot); }
export function googleGrantDocumentPath(identity: GoogleGrantIdentity, options: GoogleGrantVaultOptions = {}) { return resolve(rootPath(options), googleGrantCredentialId(identity) + ".json"); }
export function googleGrantCredentialDocumentPath(credentialId: string, options: GoogleGrantVaultOptions = {}) {
  if (!/^ggc_[a-f0-9]{64}$/u.test(credentialId)) fail("GOOGLE_GRANT_INPUT_INVALID", "Choose a valid Google credential.");
  return resolve(rootPath(options), credentialId + ".json");
}
function encryption(options: GoogleGrantVaultOptions) {
  const env = options.env || process.env, secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET;
  if (!secret || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret)) {
    fail("GOOGLE_GRANT_ENCRYPTION_REQUIRED", "Configure the server's dedicated OAuth encryption key before storing Google credentials.", 503);
  }
  const keyId = checked(opaque(64), env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1");
  return { keyId, key: createHash("sha256").update("phantomforce:google-grant-vault:v1\0").update(secret).digest() };
}
/** Capture the caller's storage boundary before queuing or touching the filesystem. */
function mutationContext(options: MutationOptions): MutationOptions {
  const source = options.env || process.env;
  const context: MutationOptions = Object.freeze({ root: rootPath(options), lifecycleRoot: lifecycleRoot(options), now: options.now || Date.now, capability: options.capability,
    actor: checked(z.string().min(1).max(180).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)), options.actor),
    env: Object.freeze({ PHANTOMFORCE_OAUTH_VAULT_SECRET: source.PHANTOMFORCE_OAUTH_VAULT_SECRET,
      PHANTOMFORCE_OAUTH_VAULT_KEY_ID: source.PHANTOMFORCE_OAUTH_VAULT_KEY_ID }) });
  encryption(context);
  return context;
}
function assertVaultGate(binding: GoogleGrantBinding, operation: GoogleGrantGateOperation, options: GoogleGrantVaultOptions) {
  assertGoogleGrantCapability(options.capability, { projectId: binding.identity.projectId, gateRoot: lifecycleRoot(options), groupId: googleGrantRevokeGroupId(binding.identity),
    resourceId: googleGrantBindingId(binding), operation, storageRoot: rootPath(options) });
}
function aad(envelope: Pick<Envelope, "credentialId" | "documentRevision" | "keyId">) {
  // The credential digest commits to the exact configured project/client and
  // verified issuer/sub tuple, without placing those Google identities on disk in plaintext.
  return Buffer.from(JSON.stringify(["phantomforce.google-grant.v1", envelope.credentialId, envelope.documentRevision, envelope.keyId]), "utf8");
}
function validatePayload(payload: Payload, credentialId: string) {
  const seen = new Set<string>(), active = payload.bindings.filter(binding => binding.state === "active");
  if (payload.identity && googleGrantCredentialId(payload.identity) !== credentialId) fail("GOOGLE_GRANT_STORAGE_INVALID", "The Google credential identity could not be verified.", 503);
  if ((payload.tokens === null) !== (payload.identity === null) || (active.length > 0 && (!payload.tokens || !payload.identity))) fail("GOOGLE_GRANT_STORAGE_INVALID", "The Google credential binding could not be verified.", 503);
  for (const record of payload.bindings) {
    if (seen.has(record.id)) fail("GOOGLE_GRANT_STORAGE_INVALID", "The Google credential binding could not be verified.", 503); seen.add(record.id);
    if (record.state === "active") {
      if (!record.locator || googleGrantBindingId(record.locator) !== record.id || googleGrantCredentialId(record.locator.identity) !== credentialId || !record.capabilities.length
        || new Set(record.capabilities).size !== record.capabilities.length || record.capabilities.some(cap => record.locator!.resourceType === "gmail_mailbox" ? cap !== "gmail.readonly" : cap === "gmail.readonly")) {
        fail("GOOGLE_GRANT_STORAGE_INVALID", "The Google credential binding could not be verified.", 503);
      }
    } else if (record.locator || record.capabilities.length) fail("GOOGLE_GRANT_STORAGE_INVALID", "Disconnected binding data could not be verified.", 503);
  }
}
const sameFile = (before: Stats, after: Stats) => after.isFile() && !after.isSymbolicLink() && after.nlink === 1 && before.dev === after.dev && before.ino === after.ino
  && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
async function safeVaultRoot(options: GoogleGrantVaultOptions, create = false) {
  const root = rootPath(options);
  try {
    await assertNativeGooglePrivateDirectory(root);
    if (create) await mkdir(root, { recursive: true, mode: 0o700 });
    try { const info = await lstat(root), actual = resolve(await realpath(root));
      if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== root.toLowerCase() : actual !== root)) throw new Error();
    } catch (error) { if (create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  } catch { fail("GOOGLE_GRANT_STORAGE_INVALID", "Google credential storage needs administrator review.", 503); }
}
async function readById(credentialId: string, options: GoogleGrantVaultOptions, pending = false): Promise<Stored | null> {
  if (!/^ggc_[a-f0-9]{64}$/u.test(credentialId)) fail("GOOGLE_GRANT_INPUT_INVALID", "Choose a valid Google credential.");
  const path = resolve(rootPath(options), credentialId + ".json" + (pending ? ".pending" : "")), key = encryption(options);
  let handle, existed = false;
  try {
    await safeVaultRoot(options); const before = await lstat(path); existed = true;
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > byteLimit) throw new Error();
    handle = await open(path, "r"); if (!sameFile(before, await handle.stat())) throw new Error();
    const chunks: Buffer[] = []; let length = 0;
    while (true) { const buffer = Buffer.alloc(65536), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break;
      length += part.bytesRead; if (length > byteLimit) throw new Error(); chunks.push(buffer.subarray(0, part.bytesRead)); }
    if (!sameFile(before, await handle.stat()) || !sameFile(before, await lstat(path))) throw new Error(); await safeVaultRoot(options);
    const bytes = Buffer.concat(chunks), raw = new TextDecoder("utf8", { fatal: true }).decode(bytes);
    const parsed = envelopeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.credentialId !== credentialId || parsed.data.keyId !== key.keyId) fail("GOOGLE_GRANT_STORAGE_INVALID", "Google credential storage could not be unlocked.", 503);
    const envelope = parsed.data;
    if (Buffer.from(envelope.iv, "base64").length !== 12 || Buffer.from(envelope.tag, "base64").length !== 16) fail("GOOGLE_GRANT_STORAGE_INVALID", "Google credential storage could not be unlocked.", 503);
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(aad(envelope)); decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const payload = payloadSchema.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8")));
    validatePayload(payload, credentialId); return { documentRevision: envelope.documentRevision, payload, fingerprint: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length };
  } catch (error) {
    if (!existed && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as { code?: string }).code === "GOOGLE_GRANT_STORAGE_INVALID") throw error;
    return fail("GOOGLE_GRANT_STORAGE_INVALID", "Google credential storage could not be unlocked. Saved data was preserved.", 503);
  } finally { await handle?.close(); }
}
async function crossProcessLock(path: string) {
  const lock = path + ".lock", deadline = Date.now() + 5000;
  while (true) {
    try {
      const handle = await open(lock, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(lock).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(lock); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) fail("GOOGLE_GRANT_BUSY", "Google credential storage is busy. Retry shortly.", 503);
      await delay(20);
    }
  }
}
function pendingMatches(pending: Stored, current: Stored | null, projectId: string, groupId: string) {
  const revision = current?.documentRevision || 0;
  if (pending.documentRevision !== revision + 1 && !(current && pending.documentRevision === revision && pending.fingerprint === current.fingerprint)) {
    fail("GOOGLE_GRANT_STORAGE_INVALID", "An interrupted Google credential write needs administrator review.", 503);
  }
  for (const identity of [current?.payload.identity, pending.payload.identity]) {
    if (identity && (identity.projectId !== projectId || googleGrantRevokeGroupId(identity) !== groupId)) {
      fail("GOOGLE_GRANT_STORAGE_INVALID", "An interrupted Google credential write could not be verified.", 503);
    }
  }
}
async function clearPending(credentialId: string, projectId: string, groupId: string, stored: Stored | null, options: GoogleGrantVaultOptions, assertAlive: () => void) {
  const pending = await readById(credentialId, options, true); if (!pending) return;
  pendingMatches(pending, stored, projectId, groupId); assertAlive();
  const verified = await readById(credentialId, options, true);
  if (!verified || verified.fingerprint !== pending.fingerprint || verified.byteLength !== pending.byteLength) fail("GOOGLE_GRANT_STORAGE_INVALID", "The interrupted Google credential write changed.", 503);
  assertAlive(); await unlink(googleGrantCredentialDocumentPath(credentialId, options) + ".pending");
}
/** Only the controlled, independently quiescent startup inventory calls this.
 * It returns ciphertext metadata for an exact journal-indexed credential; no
 * token, principal, binding or decrypted payload leaves this helper. */
export async function inspectGoogleGrantPending(input: { credentialId: string; projectId: string; groupId: string }, options: GoogleGrantVaultOptions & { quiescent: true }) {
  const ref = checked(z.object({ credentialId: envelopeSchema.shape.credentialId, projectId: opaque(160), groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u) }).strict(), input);
  if (options.quiescent !== true) fail("GOOGLE_GRANT_INPUT_INVALID", "Proven startup quiescence is required.");
  const context = mutationContext({ ...options, actor: "system-google-startup" }), current = await readById(ref.credentialId, context), pending = await readById(ref.credentialId, context, true);
  if (!pending) return null; pendingMatches(pending, current, ref.projectId, ref.groupId);
  return { path: googleGrantCredentialDocumentPath(ref.credentialId, context) + ".pending", sha256: pending.fingerprint!, byteLength: pending.byteLength! };
}
async function publishById(credentialId: string, document: Stored, options: MutationOptions, assertAlive: () => void) {
  const path = googleGrantCredentialDocumentPath(credentialId, options), temporary = path + ".pending", key = encryption(options);
  validatePayload(payloadSchema.parse(document.payload), credentialId);
  const envelope: Envelope = { schemaVersion: 1, credentialId, documentRevision: document.documentRevision, algorithm: "aes-256-gcm", keyId: key.keyId,
    iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64")); cipher.setAAD(aad(envelope));
  envelope.ciphertext = Buffer.concat([cipher.update(JSON.stringify(document.payload), "utf8"), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  const serialized = JSON.stringify(envelopeSchema.parse(envelope), null, 2) + "\n";
  if (Buffer.byteLength(serialized) > byteLimit) fail("GOOGLE_GRANT_CAPACITY", "Google credential storage reached its size limit.", 409);
  let owned = false;
  try {
    const handle = await open(temporary, "wx", 0o600); owned = true;
    try { await handle.writeFile(serialized, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await safeVaultRoot(options); assertAlive(); await rename(temporary, path); owned = false;
  } finally { if (owned) await unlink(temporary).catch(() => undefined); }
}
async function mutate<T>(identity: GoogleGrantIdentity, options: MutationOptions, assertAlive: () => void, operation: (document: Stored) => T) {
  const credentialId = googleGrantCredentialId(identity), path = googleGrantDocumentPath(identity, options);
  const actor = checked(z.string().min(1).max(180).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)), options.actor);
  const prior = locks.get(path) || Promise.resolve();
  const current = prior.catch(() => undefined).then(async () => {
    await safeVaultRoot(options, true); const release = await crossProcessLock(path);
    try {
      assertAlive(); const at = new Date((options.now || Date.now)()).toISOString();
      const existing = await readById(credentialId, options);
      await clearPending(credentialId, identity.projectId, googleGrantRevokeGroupId(identity), existing, options, assertAlive);
      const document = existing || { documentRevision: 0, payload: { schemaVersion: 1, identity: null, credentialRevision: 0,
        tokens: null, bindings: [], createdAt: at, updatedAt: at, updatedBy: actor } };
      assertAlive(); const result = operation(document); document.documentRevision += 1; document.payload.updatedAt = at; document.payload.updatedBy = actor;
      await publishById(credentialId, document, options, assertAlive); return result;
    } finally { await release(); }
  });
  locks.set(path, current); try { return await current; } finally { if (locks.get(path) === current) locks.delete(path); }
}
function requiredScope(record: Payload["bindings"][number], token: GoogleGrantTokens | null, required: GoogleGrantCapability) {
  return record.state === "active" && record.capabilities.includes(required) && Boolean(token?.scopes.includes(scopeFor[required]));
}
function statusFor(binding: GoogleGrantBinding, stored: Stored | null, options: GoogleGrantVaultOptions) {
  const record = stored?.payload.bindings.find(value => value.id === googleGrantBindingId(binding)), tokens = record?.state === "active" ? stored?.payload.tokens : null;
  return { credentialId: googleGrantCredentialId(binding.identity), revokeGroupId: googleGrantRevokeGroupId(binding.identity), bindingId: googleGrantBindingId(binding), tenantId: binding.tenantId,
    resourceType: binding.resourceType, resourceId: binding.resourceId, state: !record || record.state !== "active" || !tokens ? "not_connected" : "stored",
    credentialRevision: stored?.payload.credentialRevision || 0, bindingRevision: record?.revision || 0, documentRevision: stored?.documentRevision || 0,
    capabilities: record?.state === "active" ? [...record.capabilities] : [],
    availableCapabilities: record?.state === "active" ? record.capabilities.filter(cap => requiredScope(record, tokens || null, cap)) : [],
    expiresAt: tokens?.expiresAt || null, accessExpired: Boolean(tokens && Date.parse(tokens.expiresAt) <= (options.now || Date.now)()),
    hasRefreshToken: Boolean(tokens?.refreshToken), encryptionReady: true, secretReturned: false, providerCalled: false,
    providerAuthorizationVerifiedByVault: false, updatedAt: record?.updatedAt || null };
}
export async function getGoogleGrantStatus(input: GoogleGrantBinding, options: GoogleGrantVaultOptions = {}) {
  const binding = checked(GoogleGrantBindingSchema, input);
  assertVaultGate(binding, "status", options); const stored = await readById(googleGrantCredentialId(binding.identity), options);
  assertVaultGate(binding, "status", options); return statusFor(binding, stored, options);
}
/** Fully verified OIDC/resource evidence and actor authorization are caller responsibilities.
 * An omitted refresh token preserves the exact credential's current token under CAS.
 * Explicit null clears it; neither form borrows from any other credential identity.
 */
export async function connectGoogleGrant(input: GoogleGrantBinding & { capabilities: GoogleGrantCapability[] }, rawTokens: unknown,
  options: MutationOptions & { expectedCredentialRevision: number; expectedBindingRevision: number }) {
  const { capabilities: requested, ...locator } = input;
  const binding = checked(GoogleGrantBindingSchema, locator), caps = checked(capabilities, requested), tokens = checked(connectTokenSchema, rawTokens);
  const expectedCredentialRevision = checked(z.number().int().nonnegative(), options.expectedCredentialRevision),
    expectedBindingRevision = checked(z.number().int().nonnegative(), options.expectedBindingRevision), context = mutationContext(options);
  if (caps.some(cap => (binding.resourceType === "gmail_mailbox" ? cap !== "gmail.readonly" : cap === "gmail.readonly") || !tokens.scopes.includes(scopeFor[cap]))) {
    fail("GOOGLE_GRANT_CAPABILITY_REQUIRED", "The selected resource does not have its requested read permission.", 409);
  }
  const assertAlive = () => assertVaultGate(binding, "connect", context); assertAlive();
  await mutate(binding.identity, context, assertAlive, document => {
    const existing = document.payload.bindings.find(value => value.id === googleGrantBindingId(binding));
    if (document.payload.credentialRevision !== expectedCredentialRevision || (existing?.revision || 0) !== expectedBindingRevision) fail("GOOGLE_GRANT_CONFLICT", "This Google connection changed. Refresh before reconnecting.", 409);
    if (!existing && document.payload.bindings.length >= 512) fail("GOOGLE_GRANT_CAPACITY", "This Google credential reached its connection limit.", 409);
    const record = { id: googleGrantBindingId(binding), revision: (existing?.revision || 0) + 1, state: "active" as const,
      locator: binding, capabilities: caps, updatedAt: new Date((context.now || Date.now)()).toISOString() };
    if (existing) document.payload.bindings[document.payload.bindings.indexOf(existing)] = record; else document.payload.bindings.push(record);
    const refreshToken = tokens.refreshToken === undefined ? document.payload.tokens?.refreshToken ?? null : tokens.refreshToken;
    document.payload.identity = binding.identity; document.payload.tokens = { ...tokens, refreshToken }; document.payload.credentialRevision += 1;
  });
  const stored = await readById(googleGrantCredentialId(binding.identity), context); assertAlive(); return statusFor(binding, stored, context);
}
/** Secret-bearing result for trusted server transports only. Never return it from HTTP/status handlers. */
export async function loadGoogleGrantTokens(input: GoogleGrantBinding, requiredCapability: GoogleGrantCapability, options: GoogleGrantVaultOptions = {}) {
  const binding = checked(GoogleGrantBindingSchema, input), required = checked(capability, requiredCapability);
  assertVaultGate(binding, "load", options); const stored = await readById(googleGrantCredentialId(binding.identity), options); assertVaultGate(binding, "load", options);
  const record = stored?.payload.bindings.find(value => value.id === googleGrantBindingId(binding));
  if (!stored || !record || !requiredScope(record, stored.payload.tokens, required)) fail("GOOGLE_GRANT_NOT_AUTHORIZED", "Connect this workspace's resource with the required read permission.", 409);
  return { ...structuredClone(stored.payload.tokens!), credentialRevision: stored.payload.credentialRevision, bindingRevision: record.revision,
    requiresRefresh: Date.parse(stored.payload.tokens!.expiresAt) <= (options.now || Date.now)() };
}
/** Internal revocation transport only; an absent read scope must not prevent token deletion. */
export async function loadGoogleGrantRevocationToken(input: GoogleGrantBinding, options: GoogleGrantVaultOptions = {}) {
  const binding = checked(GoogleGrantBindingSchema, input); assertVaultGate(binding, "purge", options);
  const stored = await readById(googleGrantCredentialId(binding.identity), options); assertVaultGate(binding, "purge", options);
  const record = stored?.payload.bindings.find(value => value.id === googleGrantBindingId(binding));
  if (!stored?.payload.tokens || record?.state !== "active") return null;
  return { token: stored.payload.tokens.refreshToken || stored.payload.tokens.accessToken, credentialRevision: stored.payload.credentialRevision, bindingRevision: record.revision };
}
export async function refreshGoogleGrantTokens(input: GoogleGrantBinding, patch: unknown,
  options: MutationOptions & { expectedCredentialRevision: number; expectedBindingRevision: number }) {
  const binding = checked(GoogleGrantBindingSchema, input), update = checked(refreshSchema, patch);
  const expectedCredentialRevision = checked(z.number().int().positive(), options.expectedCredentialRevision),
    expectedBindingRevision = checked(z.number().int().positive(), options.expectedBindingRevision), context = mutationContext(options);
  const assertAlive = () => assertVaultGate(binding, "refresh", context); assertAlive();
  await mutate(binding.identity, context, assertAlive, document => {
    const record = document.payload.bindings.find(value => value.id === googleGrantBindingId(binding));
    if (!record || record.state !== "active" || !document.payload.tokens || record.revision !== expectedBindingRevision
      || document.payload.credentialRevision !== expectedCredentialRevision) fail("GOOGLE_GRANT_CONFLICT", "This Google connection changed. Refresh before retrying.", 409);
    document.payload.tokens = { accessToken: update.accessToken, expiresAt: update.expiresAt,
      refreshToken: update.refreshToken ?? document.payload.tokens.refreshToken, scopes: update.scopes ?? document.payload.tokens.scopes };
    document.payload.credentialRevision += 1;
  });
  const stored = await readById(googleGrantCredentialId(binding.identity), context); assertAlive(); return statusFor(binding, stored, context);
}
/** Local detach only. Callers must separately handle any explicitly requested project-wide provider revocation. */
export async function disconnectGoogleGrantBinding(input: GoogleGrantBinding, options: MutationOptions & { expectedBindingRevision: number }) {
  const binding = checked(GoogleGrantBindingSchema, input), expectedBindingRevision = checked(z.number().int().positive(), options.expectedBindingRevision), context = mutationContext(options);
  const assertAlive = () => assertVaultGate(binding, "detach", context); assertAlive();
  await mutate(binding.identity, context, assertAlive, document => {
    const record = document.payload.bindings.find(value => value.id === googleGrantBindingId(binding));
    if (!record || record.revision !== expectedBindingRevision) fail("GOOGLE_GRANT_CONFLICT", "This Google connection changed. Refresh before disconnecting.", 409);
    Object.assign(record, { state: "disconnected", locator: null, capabilities: [], revision: record.revision + 1, updatedAt: new Date((context.now || Date.now)()).toISOString() });
    if (!document.payload.bindings.some(value => value.state === "active")) {
      // Retain opaque revision tombstones to reject stale refresh/reconnect writes,
      // while erasing tokens and raw Google/tenant/resource identifiers.
      document.payload.tokens = null; document.payload.identity = null; document.payload.credentialRevision += 1;
    }
  });
  const stored = await readById(googleGrantCredentialId(binding.identity), context); assertAlive(); return { ...statusFor(binding, stored, context), providerRevoked: false };
}

const retirementRefSchema = z.object({ credentialId: envelopeSchema.shape.credentialId, bindingId: bindingRecordSchema.shape.id,
  expectedBindingRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
export type GoogleGrantRetirementRef = z.infer<typeof retirementRefSchema>;
export type GoogleGrantRetirementOptions = GoogleGrantVaultOptions & { projectId: string; groupId: string; groupEpoch: number };
function retirementContext(input: GoogleGrantRetirementRef, options: GoogleGrantRetirementOptions) {
  const ref = checked(retirementRefSchema, input), projectId = checked(opaque(160), options.projectId),
    groupId = checked(z.string().regex(/^ggr_[a-f0-9]{64}$/u), options.groupId), groupEpoch = checked(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), options.groupEpoch);
  const context = mutationContext({ ...options, actor: "system-google-retirement" });
  const assertAlive = () => assertGoogleGrantCapability(context.capability, { projectId, groupId, epoch: groupEpoch, gateRoot: lifecycleRoot(context),
    operation: "purge", resourceId: ref.bindingId, storageRoot: rootPath(context) });
  assertAlive(); return { ref, projectId, groupId, context, assertAlive };
}
function retirementMetadata(ctx: ReturnType<typeof retirementContext>, stored: Stored | null) {
  if (!stored) return { state: "missing" as const, documentRevision: 0, credentialRevision: 0, bindingRevision: null, activeBindings: 0, canDeleteCredential: false, ciphertextDigest: null };
  const identity = stored.payload.identity, row = stored.payload.bindings.find(value => value.id === ctx.ref.bindingId), activeBindings = stored.payload.bindings.filter(value => value.state === "active").length;
  if (identity && (identity.projectId !== ctx.projectId || googleGrantRevokeGroupId(identity) !== ctx.groupId)) fail("GOOGLE_GRANT_STORAGE_INVALID", "Credential retirement scope could not be verified.", 503);
  if (row?.state === "disconnected" && row.revision !== ctx.ref.expectedBindingRevision) fail("GOOGLE_GRANT_CONFLICT", "The retired credential changed. Review its current state.", 409);
  return { state: !row ? "pruned" as const : row.state === "active" ? "active" as const : "detached" as const,
    documentRevision: stored.documentRevision, credentialRevision: stored.payload.credentialRevision, bindingRevision: row?.revision ?? null, activeBindings,
    canDeleteCredential: Boolean(row && row.state === "disconnected" && activeBindings === 0 && !stored.payload.identity && !stored.payload.tokens), ciphertextDigest: stored.fingerprint! };
}
/** Opaque indexed retirement metadata only. A capability is separate from
 * current actor authority, which the coordinator must establish before issuance. */
export async function inspectGoogleGrantRetirement(input: GoogleGrantRetirementRef, options: GoogleGrantRetirementOptions) {
  const ctx = retirementContext(input, options), stored = await readById(ctx.ref.credentialId, ctx.context), result = retirementMetadata(ctx, stored);
  ctx.assertAlive(); return result;
}
/** Parent must durably record the exact opaque ref/deleting phase before this
 * call. Missing data is completion only under that explicit allowMissing flag;
 * filenames alone never establish ownership. Active peers retain their complete
 * token/identity/scope bundle. New YT authorizations use fresh context nonces. */
export async function retireGoogleGrantBinding(input: GoogleGrantRetirementRef,
  raw: { expectedDocumentRevision: number; allowMissing: boolean }, options: GoogleGrantRetirementOptions) {
  const fields = checked(z.object({ expectedDocumentRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1), allowMissing: z.boolean() }).strict(), raw),
    ctx = retirementContext(input, options), path = googleGrantCredentialDocumentPath(ctx.ref.credentialId, ctx.context), previous = locks.get(path) || Promise.resolve();
  const pending = previous.catch(() => undefined).then(async () => {
    await safeVaultRoot(ctx.context, true); const release = await crossProcessLock(path);
    try {
      ctx.assertAlive(); const stored = await readById(ctx.ref.credentialId, ctx.context);
      await clearPending(ctx.ref.credentialId, ctx.projectId, ctx.groupId, stored, ctx.context, ctx.assertAlive);
      if (!stored) {
        if (!fields.allowMissing) fail("GOOGLE_GRANT_CONFLICT", "The retired credential is missing without a deletion receipt.", 409);
        ctx.assertAlive(); return { retired: true as const, credentialDeleted: true, documentRevision: fields.expectedDocumentRevision + 1, credentialRevision: null };
      }
      const head = retirementMetadata(ctx, stored);
      // A peer can legitimately advance this shared document after our prune
      // committed but before the parent persisted its acknowledgement. Only a
      // durable deleting intent (allowMissing) may acknowledge that later head.
      if (head.state === "pruned" && (stored.documentRevision === fields.expectedDocumentRevision + 1 && head.activeBindings > 0
        || fields.allowMissing && stored.documentRevision > fields.expectedDocumentRevision)) {
        ctx.assertAlive(); return { retired: true as const, credentialDeleted: false, documentRevision: stored.documentRevision, credentialRevision: stored.payload.credentialRevision };
      }
      if (head.state !== "detached" || stored.documentRevision !== fields.expectedDocumentRevision) fail("GOOGLE_GRANT_CONFLICT", "The credential retirement changed. Review its current state.", 409);
      const final = await readById(ctx.ref.credentialId, ctx.context);
      if (!final || final.fingerprint !== stored.fingerprint) fail("GOOGLE_GRANT_CONFLICT", "The credential changed before retirement.", 409);
      ctx.assertAlive();
      if (head.activeBindings === 0) {
        if (!head.canDeleteCredential) fail("GOOGLE_GRANT_STORAGE_INVALID", "Credential retirement could not verify an empty credential.", 503);
        await safeVaultRoot(ctx.context); ctx.assertAlive(); await unlink(path);
        return { retired: true as const, credentialDeleted: true, documentRevision: stored.documentRevision + 1, credentialRevision: stored.payload.credentialRevision };
      }
      stored.payload.bindings = stored.payload.bindings.filter(row => row.id !== ctx.ref.bindingId);
      stored.documentRevision++; stored.payload.updatedAt = new Date((ctx.context.now || Date.now)()).toISOString(); stored.payload.updatedBy = ctx.context.actor;
      await publishById(ctx.ref.credentialId, stored, ctx.context, ctx.assertAlive); ctx.assertAlive();
      return { retired: true as const, credentialDeleted: false, documentRevision: stored.documentRevision, credentialRevision: stored.payload.credentialRevision };
    } finally { await release(); }
  });
  locks.set(path, pending); try { return await pending; } finally { if (locks.get(path) === pending) locks.delete(path); }
}

export const GOOGLE_GRANT_INVENTORY_IDLE_TTL_MS = 60_000;
type InventoryCursor = { root: string; scopeKey: string; handle: Dir; busy: boolean; token: string; lastUsedAt: number };
const inventoryCursors = new Map<string, InventoryCursor>();
/** Bounded (maximum 32 handles) process maintenance. No provider/data deletion. */
export async function sweepGoogleGrantInventoryCursors(now = Date.now()) {
  checked(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), now);
  let closed = 0;
  for (const [token, cursor] of inventoryCursors) {
    if (!cursor.busy && now - cursor.lastUsedAt >= GOOGLE_GRANT_INVENTORY_IDLE_TTL_MS) {
      inventoryCursors.delete(token); await cursor.handle.close().catch(() => undefined); closed += 1;
    }
  }
  return { closed, remaining: inventoryCursors.size };
}
type InventoryScope = { authorizedTenantIds: string[]; internalMaintenance?: never } | { internalMaintenance: true; authorizedTenantIds?: never };
/** Server-only inventory. Route callers must derive the tenant scope from current authorization, never client input. */
export async function listGoogleGrantInventory(options: GoogleGrantVaultOptions & InventoryScope & { projectId?: string; limit?: number; cursor?: string }) {
  if (!options || typeof options !== "object" || Array.isArray(options)) fail("GOOGLE_GRANT_INPUT_INVALID", "Choose an explicit authorized Google inventory scope.");
  const hasMaintenance = Object.prototype.hasOwnProperty.call(options, "internalMaintenance"), hasTenants = Object.prototype.hasOwnProperty.call(options, "authorizedTenantIds");
  if (hasMaintenance === hasTenants || (hasMaintenance && options.internalMaintenance !== true)) {
    fail("GOOGLE_GRANT_INPUT_INVALID", "Choose exactly one explicit authorized Google inventory scope.");
  }
  const allowed = hasMaintenance ? null : checked(z.array(tenant).max(1000).refine(values => new Set(values).size === values.length), options.authorizedTenantIds);
  const output: { items: Array<{ credentialId: string; revokeGroupId: string; identity: GoogleGrantIdentity; credentialRevision: number; documentRevision: number;
    bindings: Array<{ bindingId: string; tenantId: string; resourceType: string; resourceId: string; revision: number; capabilities: GoogleGrantCapability[] }> }>;
    visited: number; unavailable: number; truncated: boolean; nextCursor: string | null; atomicProjectRevision: false } = {
      items: [], visited: 0, unavailable: 0, truncated: false, nextCursor: null, atomicProjectRevision: false,
    };
  // No authority means no storage/key inspection, global counts, or cursor access.
  if (allowed?.length === 0) return output;
  const projectId = checked(GoogleGrantIdentitySchema.shape.projectId, options.projectId), gate = options.capability, root = rootPath(options);
  const gateRoot = lifecycleRoot(options), assertAlive = () => assertGoogleGrantCapability(gate, { projectId, gateRoot, groupId: "project", operation: "inventory", resourceId: "inventory", storageRoot: root }); assertAlive();
  encryption(options);
  await sweepGoogleGrantInventoryCursors();
  const scopeKey = JSON.stringify(allowed === null ? { projectId, mode: "maintenance" } : { projectId, mode: "tenant", ids: [...allowed].sort() });
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit || 25)));
  let cursor = options.cursor ? inventoryCursors.get(options.cursor) : undefined;
  if (options.cursor && (!/^ggscan_[a-f0-9]{32}$/u.test(options.cursor) || !cursor || cursor.root !== root || cursor.scopeKey !== scopeKey)) fail("GOOGLE_GRANT_CURSOR_INVALID", "Choose a current Google inventory cursor for this authorized scope.");
  if (!cursor) {
    if (inventoryCursors.size >= 32) fail("GOOGLE_GRANT_INVENTORY_BUSY", "Google credential inventory is busy. Retry shortly.", 503);
    let handle; try { handle = await opendir(root, { bufferSize: 16 }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return output; throw error; }
    cursor = { root, scopeKey, handle, busy: false, token: "ggscan_" + randomUUID().replaceAll("-", ""), lastUsedAt: Date.now() }; inventoryCursors.set(cursor.token, cursor);
  }
  if (cursor.busy) fail("GOOGLE_GRANT_INVENTORY_BUSY", "Google credential inventory is busy. Retry shortly.", 503);
  cursor.busy = true;
  const close = async () => { inventoryCursors.delete(cursor!.token); await cursor!.handle.close().catch(() => undefined); };
  try {
    for (let index = 0; index < limit; index += 1) {
      assertAlive(); const entry = await cursor.handle.read(); if (!entry) { await close(); assertAlive(); return output; } output.visited += 1;
      const match = entry.isFile() ? /^(ggc_[a-f0-9]{64})\.json$/u.exec(entry.name) : null; if (!match) continue;
      try {
        const stored = await readById(match[1], options); if (!stored?.payload.identity || stored.payload.identity.projectId !== projectId) continue;
        const bindings = stored.payload.bindings.filter(value => value.state === "active" && value.locator && (!allowed || allowed.includes(value.locator.tenantId)));
        if (!bindings.length) continue;
        output.items.push({ credentialId: match[1], revokeGroupId: googleGrantRevokeGroupId(stored.payload.identity), identity: stored.payload.identity,
          credentialRevision: stored.payload.credentialRevision, documentRevision: stored.documentRevision,
          bindings: bindings.map(value => ({ bindingId: value.id, tenantId: value.locator!.tenantId, resourceType: value.locator!.resourceType,
            resourceId: value.locator!.resourceId, revision: value.revision, capabilities: [...value.capabilities] })) });
      } catch { output.unavailable += 1; }
    }
    assertAlive(); output.truncated = true; output.nextCursor = cursor.token; return output;
  } catch (error) { await close(); throw error; }
  finally { cursor.busy = false; cursor.lastUsedAt = Date.now(); }
}
export async function closeGoogleGrantInventory(cursor: string) {
  const value = inventoryCursors.get(cursor); if (value) { if (value.busy) fail("GOOGLE_GRANT_INVENTORY_BUSY", "Google credential inventory is busy.", 503); inventoryCursors.delete(cursor); await value.handle.close().catch(() => undefined); }
}
