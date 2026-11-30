/** Internal native Meta custody, not an activated social connector.
 * One encrypted app document owns configuration, pre-exchange attempts and every
 * provider-derived grant/asset. No provider request runs under its app gate.
 * No legacy plaintext token, Google receipt, email or display name is authority.
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication */
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { lstatSync, realpathSync, fstatSync, readSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { z } from "zod";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";
import { withNativeMetaAppGate, assertNativeMetaAppGate, nativeMetaAppDigest, type NativeMetaAppGate } from "./native-meta-app-gate.js";
import { createNativeMetaTransport, NativeMetaIdSchema, NativeMetaOpaqueSchema, NativeMetaVersionSchema, metaChecked, metaFail, metaObject, metaTime, freezeMeta, type NativeMetaTransportOptions } from "./native-meta-transport.js";
import { NativeMetaPagesStateSchema, emptyNativeMetaPagesState } from "./native-meta-pages-state.js";
import { NATIVE_META_LIMITS } from "./native-meta-contracts.js";
import type { NativeFacebookPagesServiceOptions } from "./native-meta-contracts.js";
import { createNativeMetaPagesCore } from "./native-meta-pages-core.js";
import { NativeInstagramStateSchema, emptyNativeInstagramState } from "./native-instagram-state.js";
import { createNativeInstagramCore } from "./native-instagram-core.js";
import type { NativeInstagramServiceOptions } from "./native-instagram-contracts.js";
import type { NativeMetaPagesStorage } from "./native-meta-pages-internal.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/u), opaque = NativeMetaOpaqueSchema,
  tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), digest = z.string().regex(/^[a-f0-9]{64}$/u),
  token = z.string().min(1).max(262144).regex(/^[\x21-\x7e]+$/u), permission = z.string().regex(/^[a-z][a-z0-9_]{0,99}$/u),
  model = z.enum(["facebook_page_linked", "instagram_unified"]), feature = z.enum(["facebook.comments.read", "facebook.reviews.read", "facebook.insights.read", "facebook.post_reactions.read", "instagram.comments.read", "instagram.insights.read", "instagram.media.read"]),
  features = z.array(feature).min(1).max(7).refine(values => new Set(values).size === values.length),
  redirect = z.string().max(2048).refine(value => { try { const url = new URL(value); return url.href === value && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash; } catch { return false; } });
export type NativeMetaFeature = z.infer<typeof feature>;
export const NativeMetaActorSchema = z.object({ actorId: label, sessionId: z.string().regex(/^[\x21-\x7e]{16,1024}$/u), tenantId: tenant }).strict().refine(value => value.actorId !== value.sessionId);
export type NativeMetaActor = z.infer<typeof NativeMetaActorSchema>;
const storedActor = z.object({ actorId: label, sessionHash: digest, tenantId: tenant }).strict();
const appSchema = z.object({ appId: NativeMetaIdSchema, authModel: model, configId: NativeMetaIdSchema.nullable(), appSecret: z.string().min(16).max(4096).regex(/^[\x21-\x7e]+$/u),
  graphVersion: NativeMetaVersionSchema, redirectUri: redirect, enabled: z.boolean(), permittedFeatures: features }).strict().refine(value => value.authModel !== "instagram_unified" || value.configId !== null);
export type NativeMetaApplication = z.infer<typeof appSchema>;
const attemptSchema = z.object({ id: opaque, authorizationId: opaque, stateDigest: digest, actor: storedActor, appEpoch: integer, configRevision: integer, requestedFeatures: features,
  namespace: z.literal("instagram").optional(), redirectUri: redirect.optional(),
  createdAt: integer, expiresAt: integer, phase: z.enum(["pending", "consumed", "installed"]), grantId: opaque.nullable(), selectionDigest: digest.nullable() }).strict();
type Attempt = z.infer<typeof attemptSchema>;
const principalSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("facebook_user"), appScopedUserId: NativeMetaIdSchema }).strict(),
  z.object({ kind: z.literal("business_integration_system_user"), systemUserId: NativeMetaIdSchema, clientBusinessId: NativeMetaIdSchema }).strict()]);
const assetSchema = z.object({ kind: z.enum(["facebook_page", "instagram_professional"]), id: NativeMetaIdSchema, parentPageId: NativeMetaIdSchema.nullable(), name: z.string().max(300) }).strict();
export type NativeMetaAsset = z.infer<typeof assetSchema>;
const bindingSchema = z.object({ id: opaque, recordId: opaque, revision: integer.positive(), asset: assetSchema, capabilities: features, accessToken: token,
  expiresAt: integer.nullable(), dataAccessExpiresAt: integer.nullable() }).strict();
const grantSchema = z.object({ id: opaque, authorizationId: opaque, attemptId: opaque, tenantId: tenant, authModel: model, principal: principalSchema, scopes: z.array(permission).max(100),
  verifiedAt: integer, verifiedDataExpiresAt: integer, bindings: z.array(bindingSchema).min(1).max(20) }).strict();
type Grant = z.infer<typeof grantSchema>;
const receiptSchema = z.object({ id: opaque, tenantId: tenant, bindingId: opaque, bindingRevision: integer.positive(), completedAt: integer, expiresAt: integer }).strict();
const documentSchema = z.object({ version: z.literal(1), appId: NativeMetaIdSchema, revision: integer, configRevision: integer, appEpoch: integer.positive(), app: appSchema.nullable(),
  attempts: z.array(attemptSchema).max(100), grants: z.array(grantSchema).max(100), retirementReceipts: z.array(receiptSchema).max(200),
  facebookPages: NativeMetaPagesStateSchema.default(emptyNativeMetaPagesState), instagram: NativeInstagramStateSchema.default(emptyNativeInstagramState) }).strict();
type Document = z.infer<typeof documentSchema>;
export type NativeMetaDocument = Document;
const envelopeSchema = z.object({ version: z.literal(1), appId: NativeMetaIdSchema, revision: integer.positive(), keyId: label.max(64), iv: z.string().regex(/^[a-f0-9]{24}$/u),
  tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().min(2).max(NATIVE_META_LIMITS.encodedAppBytes).regex(/^(?:[a-f0-9]{2})+$/u) }).strict();
export const NATIVE_META_PROOF_TTL_MS = 300000, NATIVE_META_STATE_TTL_MS = 600000, NATIVE_META_VERIFIED_DATA_TTL_MS = 29 * 86400000;
const MAX_BYTES = NATIVE_META_LIMITS.encodedAppBytes;
type ErrorCode = "META_STORAGE" | "META_CONFIGURATION" | "META_CONFLICT" | "META_AUTHORITY" | "META_PROOF_REQUIRED";
export class NativeMetaFoundationError extends Error { constructor(public readonly code: ErrorCode, public readonly statusCode = 409) { super({ META_STORAGE: "Private Meta storage needs administrator review.", META_CONFIGURATION: "Private Meta configuration is unavailable.", META_CONFLICT: "Meta authorization or connection changed. Start again.", META_AUTHORITY: "Current workspace management authority is required.", META_PROOF_REQUIRED: "Current verified Meta authorization evidence is required." }[code]); this.name = "NativeMetaFoundationError"; } }
function fail(code: ErrorCode, status = 409): never { throw new NativeMetaFoundationError(code, status); }
function canonical(value: unknown): unknown { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])])); return value; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"), random = () => randomBytes(32).toString("base64url");
const actorSnapshot = (actor: NativeMetaActor) => ({ actorId: actor.actorId, tenantId: actor.tenantId, sessionHash: hash(actor.sessionId) });
type PrivateAsset = NativeMetaAsset & { accessToken: string; capabilities: NativeMetaFeature[]; tasks?: string[]; expiresAt: number | null; dataAccessExpiresAt: number | null };
export type NativeMetaInstagramSourcePurpose = { kind: "facebook_user_instagram"; tokenType: "USER"; longLivedExchange: true; authorizationId: string; tokenDigest: string; exchangedAt: number };
type Verified = { sourceAccessToken: string; sourceExpiresAt: number | null; sourceDataAccessExpiresAt: number | null; sourcePurpose?: NativeMetaInstagramSourcePurpose;
  principal: z.infer<typeof principalSchema>; scopes: string[]; assets: PrivateAsset[]; verifiedAt: number };
declare const consumedBrand: unique symbol; declare const authorizationBrand: unique symbol; declare const selectionBrand: unique symbol;
export type ConsumedNativeMetaAuthorization = Readonly<{ [consumedBrand]: true }>;
export type VerifiedNativeMetaAuthorization = Readonly<{ [authorizationBrand]: true }>;
export type VerifiedNativeMetaSelection = Readonly<{ [selectionBrand]: true }>;
type EvidenceContext = { root: string; appId: string; app: NativeMetaApplication; attempt: Attempt; actor: NativeMetaActor; issuedAt: number; expiresAt: number; monotonicDeadline: number; utcHighWater: number };
const consumed = new WeakMap<object, EvidenceContext & { claimed: boolean }>(), authorizations = new WeakMap<object, EvidenceContext & { verified: Verified }>(), selections = new WeakMap<object, EvidenceContext & { verified: Verified; selectionDigest: string }>();
function live<T extends EvidenceContext>(value: unknown, map: WeakMap<object, T>, at: number): T { const saved = value && typeof value === "object" ? map.get(value) : undefined; if (!saved || at < saved.utcHighWater || at < saved.issuedAt || performance.now() >= saved.monotonicDeadline) fail("META_PROOF_REQUIRED"); saved.utcHighWater = at; if (at >= saved.expiresAt) fail("META_PROOF_REQUIRED"); return saved; }
function authContext(saved: EvidenceContext, actor: NativeMetaActor, root: string, appId: string) { if (saved.root !== root || saved.appId !== appId || hash(actorSnapshot(saved.actor)) !== hash(actorSnapshot(actor))) fail("META_PROOF_REQUIRED"); }
const permissions: Record<NativeMetaFeature, string[]> = { "facebook.comments.read": ["pages_read_engagement", "pages_read_user_content"], "facebook.reviews.read": ["pages_read_user_content"], "facebook.insights.read": ["pages_read_engagement", "read_insights"], "facebook.post_reactions.read": ["pages_read_engagement", "pages_read_user_content"], "instagram.comments.read": ["instagram_basic", "instagram_manage_comments"], "instagram.insights.read": ["instagram_basic", "instagram_manage_insights"], "instagram.media.read": ["instagram_basic", "pages_read_engagement"] };
type Inspection = { userId: string; scopes: string[]; granular: Map<string, string[] | null>; expiresAt: number | null; dataAccessExpiresAt: number | null; profileId: string | null; tokenType: string | null };
function inspection(raw: unknown, appId: string, at: number): Inspection {
  const value = metaObject(metaObject(raw).data);
  if (value.app_id !== appId || value.is_valid !== true || !NativeMetaIdSchema.safeParse(value.user_id).success || !Array.isArray(value.scopes) || value.scopes.length > 100 || value.scopes.some(item => !permission.safeParse(item).success) || new Set(value.scopes).size !== value.scopes.length) metaFail("META_AUTH_REQUIRED");
  const expiry = (value: unknown) => { if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 8640000000000) metaFail("META_RESPONSE"); if (value === 0) return null; const milliseconds = Number(value) * 1000; if (milliseconds <= at) metaFail("META_AUTH_REQUIRED"); return milliseconds; };
  const expiresAt = expiry(value.expires_at), dataAccessExpiresAt = expiry(value.data_access_expires_at), granular = new Map<string, string[] | null>();
  if (value.granular_scopes !== undefined) {
    if (!Array.isArray(value.granular_scopes) || value.granular_scopes.length > 100) metaFail("META_RESPONSE");
    for (const raw of value.granular_scopes as unknown[]) { const row = metaObject(raw); if (!permission.safeParse(row.scope).success || granular.has(String(row.scope))) metaFail("META_RESPONSE");
      if (row.target_ids !== undefined && (!Array.isArray(row.target_ids) || row.target_ids.length > 500 || row.target_ids.some(id => !NativeMetaIdSchema.safeParse(id).success))) metaFail("META_RESPONSE");
      granular.set(String(row.scope), row.target_ids === undefined ? null : [...row.target_ids as string[]]); }
  }
  if (value.profile_id !== undefined && !NativeMetaIdSchema.safeParse(value.profile_id).success) metaFail("META_RESPONSE");
  return { userId: value.user_id as string, scopes: [...value.scopes as string[]], expiresAt, dataAccessExpiresAt, granular, profileId: value.profile_id as string || null, tokenType: typeof value.type === "string" ? value.type : null };
}
function capabilities(app: NativeMetaApplication, requested: NativeMetaFeature[], kind: NativeMetaAsset["kind"], inspected: Inspection, assetId: string, parentPageId: string | null) {
  return requested.filter(value => (kind === "facebook_page" ? value.startsWith("facebook.") : value.startsWith("instagram.")) && [...permissions[value], ...(kind === "instagram_professional" && app.authModel === "facebook_page_linked" ? ["pages_read_engagement"] : [])]
    .every(scope => inspected.scopes.includes(scope) && (!inspected.granular.has(scope) || inspected.granular.get(scope) === null || inspected.granular.get(scope)!.includes(assetId) || parentPageId !== null && inspected.granular.get(scope)!.includes(parentPageId))));
}
function safeName(value: unknown, tokens: string[]) { const name = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 300) : ""; return tokens.some(token => token && name.includes(token)) ? "" : name; }
function listPage(raw: unknown) { const body = metaObject(raw); if (!Array.isArray(body.data) || body.data.length > 100) metaFail("META_RESPONSE"); let after: string | null = null;
  if (body.paging !== undefined) { const paging = metaObject(body.paging); if (paging.next) { const cursors = metaObject(paging.cursors); if (typeof cursors.after !== "string" || !/^[\x21-\x7e]{1,8192}$/u.test(cursors.after)) metaFail("META_RESPONSE"); after = cursors.after as string; } } return { rows: body.data as unknown[], after }; }

export type NativeMetaFoundationOptions = { root: string; appId: string; encryption: { secret: string; keyId: string }; now?: () => number;
  authorizePlatformOwner: (actor: NativeMetaActor) => boolean | Promise<boolean>; authorizeWorkspace: (actor: NativeMetaActor, action: "read" | "manage") => boolean | Promise<boolean>; runtime?: NativeFacebookPagesServiceOptions; instagramRuntime?: NativeInstagramServiceOptions };
export function createNativeMetaFoundation(raw: NativeMetaFoundationOptions) {
  const root = resolve(raw.root), appId = metaChecked(NativeMetaIdSchema, raw.appId), master = metaChecked(z.string().min(32).max(4096).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value)), raw.encryption.secret), keyId = metaChecked(label.max(64), raw.encryption.keyId),
    clock = raw.now || Date.now, workspaceAuthority = raw.authorizeWorkspace, ownerAuthority = raw.authorizePlatformOwner;
  if (typeof clock !== "function" || typeof workspaceAuthority !== "function" || typeof ownerAuthority !== "function") fail("META_CONFIGURATION", 503);
  const now = () => metaTime(clock), path = join(root, "meta_app_" + nativeMetaAppDigest(appId) + ".json"), key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(master).digest(),
    aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, appId, revision, keyId]));
  const readMetadata = new WeakMap<Document, { sha256: string; byteLength: number }>(), recoveryPending = new WeakSet<Document>();
  const privateProofs = new Set<{ reference: WeakRef<object>; expiresAt: number; deadline: number }>();
  function forgetProof(reference: object) { consumed.delete(reference); authorizations.delete(reference); selections.delete(reference); }
  function prunePrivateEvidence() { const at = now(); for (const value of privateProofs) { const reference = value.reference.deref(); if (!reference || at >= value.expiresAt || performance.now() >= value.deadline) { if (reference) forgetProof(reference); privateProofs.delete(value); } } }
  function trackProof(reference: object, expiresAt: number) { prunePrivateEvidence(); if (privateProofs.size >= 4096) metaFail("META_CAPACITY"); privateProofs.add({ reference: new WeakRef(reference), expiresAt, deadline: performance.now() + Math.max(0, expiresAt - now()) }); }
  function invalidatePrivateEvidence() { for (const value of privateProofs) { const reference = value.reference.deref(); if (reference) forgetProof(reference); } privateProofs.clear(); }
  const initial = (): Document => ({ version: 1, appId, revision: 0, configRevision: 0, appEpoch: 1, app: null, attempts: [], grants: [], retirementReceipts: [], facebookPages: emptyNativeMetaPagesState(), instagram: emptyNativeInstagramState() });
  function validateDocument(value: Document) {
    const ids = new Set<string>(), recordIds = new Set<string>(), pageRecords = new Set<string>(), runtimeAttempts = new Set<string>(), perTenant = new Map<string, number>();
    for (const attempt of value.attempts) { if (ids.has(attempt.id) || attempt.expiresAt !== attempt.createdAt + NATIVE_META_STATE_TTL_MS) fail("META_STORAGE", 503); ids.add(attempt.id); }
    for (const grant of value.grants) { if (ids.has(grant.id) || grant.verifiedDataExpiresAt !== grant.verifiedAt + NATIVE_META_VERIFIED_DATA_TTL_MS || grant.authModel === "instagram_unified" !== (grant.principal.kind === "business_integration_system_user")) fail("META_STORAGE", 503); ids.add(grant.id);
      for (const binding of grant.bindings) { if (ids.has(binding.id) || recordIds.has(binding.recordId)) fail("META_STORAGE", 503); ids.add(binding.id); recordIds.add(binding.recordId); } }
    for (const record of value.facebookPages.records) { const grant = value.grants.find(grant => grant.id === record.grantId && grant.tenantId === record.tenantId), binding = grant?.bindings.find(binding => binding.id === record.bindingId && binding.recordId === record.recordId);
      if (pageRecords.has(record.recordId) || !grant || !binding || grant.authModel !== "facebook_page_linked" || grant.principal.kind !== "facebook_user" || binding.asset.kind !== "facebook_page" || Object.entries(record.features).some(([key, enabled]) => enabled && !record.requestedFeatures[key as keyof typeof record.features])) fail("META_STORAGE", 503);
      pageRecords.add(record.recordId); perTenant.set(record.tenantId, (perTenant.get(record.tenantId) || 0) + 1); if (perTenant.get(record.tenantId)! > NATIVE_META_LIMITS.recordsPerWorkspace) fail("META_STORAGE", 503);
      const itemIds = new Set<string>(), providerIds = new Set<string>(); for (const item of record.cache.items) { if (itemIds.has(item.id) || providerIds.has(item.providerId) || Date.parse(item.expiresAt) <= Date.parse(item.observedAt) || Date.parse(item.expiresAt) > Date.parse(item.observedAt) + NATIVE_META_LIMITS.cachedDataMs) fail("META_STORAGE", 503); itemIds.add(item.id); providerIds.add(item.providerId); }
      for (const metric of record.cache.metrics) for (const point of metric.points) if (Date.parse(point.expiresAt) <= Date.parse(point.observedAt) || Date.parse(point.expiresAt) > Date.parse(point.observedAt) + NATIVE_META_LIMITS.cachedDataMs) fail("META_STORAGE", 503);
      if (record.cache.stage && (record.cache.stage.baseCacheRevision > record.cache.revision || record.cache.stage.bindingRevision !== binding.revision || record.cache.stage.expiresAt > record.cache.stage.startedAt + 15 * 60_000)) fail("META_STORAGE", 503);
    }
    if (value.facebookPages.records.reduce((sum, record) => sum + record.cache.items.length, 0) > NATIVE_META_LIMITS.itemsPerApp || value.facebookPages.records.reduce((sum, record) => sum + (record.cache.stage?.items.length || 0), 0) > NATIVE_META_LIMITS.stageItemsPerApp) fail("META_STORAGE", 503);
    for (const attempt of value.facebookPages.attempts) { if (runtimeAttempts.has(attempt.attemptId) || attempt.expiresAt !== attempt.createdAt + NATIVE_META_LIMITS.stateMs || attempt.candidate && (attempt.candidate.expiresAt > attempt.expiresAt || attempt.candidate.expiresAt > attempt.candidate.verifiedAt + NATIVE_META_LIMITS.candidateMs)) fail("META_STORAGE", 503); runtimeAttempts.add(attempt.attemptId); }
    for (const record of value.instagram.records) {
      const grant = value.grants.find(grant => grant.id === record.grantId && grant.tenantId === record.tenantId), binding = grant?.bindings.find(binding => binding.id === record.bindingId && binding.recordId === record.recordId), purpose = record.credential.purpose;
      if (pageRecords.has(record.recordId) || !grant || !binding || grant.authModel !== "facebook_page_linked" || grant.principal.kind !== "facebook_user" || binding.asset.kind !== "instagram_professional" || !binding.asset.parentPageId ||
        purpose.authorizationId !== grant.authorizationId || purpose.tokenDigest !== createHash("sha256").update(record.credential.accessToken).digest("hex") || record.credential.expiresAt === null || purpose.exchangedAt > record.verifiedAt ||
        binding.capabilities.some(capability => !capability.startsWith("instagram.")) || Object.entries(record.features).some(([key, enabled]) => enabled && !record.requestedFeatures[key as keyof typeof record.features])) fail("META_STORAGE", 503);
      pageRecords.add(record.recordId);
      for (const stage of [record.cache.commentsStage, record.cache.mediaStage]) if (stage && (stage.bindingRevision !== binding.revision || stage.appEpoch !== value.appEpoch || stage.configRevision !== value.configRevision)) fail("META_STORAGE", 503);
    }
    for (const attempt of value.instagram.attempts) {
      const base = value.attempts.find(row => row.id === attempt.attemptId);
      if (runtimeAttempts.has(attempt.attemptId) || attempt.expiresAt !== attempt.createdAt + NATIVE_META_LIMITS.stateMs || base && base.namespace !== "instagram" || attempt.candidate &&
        (attempt.candidate.expiresAt > attempt.expiresAt || attempt.candidate.expiresAt > attempt.candidate.verifiedAt + NATIVE_META_LIMITS.candidateMs || base && attempt.candidate.sourcePurpose.authorizationId !== base.authorizationId ||
          attempt.candidate.sourcePurpose.tokenDigest !== createHash("sha256").update(attempt.candidate.sourceAccessToken).digest("hex") || attempt.candidate.sourcePurpose.exchangedAt > attempt.candidate.verifiedAt || attempt.candidate.sourceExpiresAt === null)) fail("META_STORAGE", 503);
      runtimeAttempts.add(attempt.attemptId);
    }
  }
  async function authority(actor: NativeMetaActor, action: "read" | "manage" | "owner") { const result = action === "owner" ? await ownerAuthority(structuredClone(actor)) : await workspaceAuthority(structuredClone(actor), action); if (result !== true) fail("META_AUTHORITY", 403); }
  async function read(file = path): Promise<Document | null> {
    let handle, observed = false; try { await assertNativeGooglePrivateDirectory(root); const before = await lstat(file); observed = true; const actual = resolve(await realpath(file));
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_BYTES || (process.platform === "win32" ? actual.toLowerCase() !== file.toLowerCase() : actual !== file)) fail("META_STORAGE", 503);
      handle = await open(file, "r"); const opened = await handle.stat(); if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size || opened.mtimeMs !== before.mtimeMs || opened.ctimeMs !== before.ctimeMs || opened.size > MAX_BYTES) fail("META_STORAGE", 503);
      const buffers: Buffer[] = []; let size = 0; while (true) { const buffer = Buffer.alloc(65536), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break; size += part.bytesRead; if (size > MAX_BYTES) fail("META_STORAGE", 503); buffers.push(buffer.subarray(0, part.bytesRead)); }
      const finalOpened = await handle.stat(), finalPath = await lstat(file), finalReal = resolve(await realpath(file)); await assertNativeGooglePrivateDirectory(root);
      for (const actual of [finalOpened, finalPath]) if (!actual.isFile() || actual.isSymbolicLink() || actual.nlink !== 1 || actual.ino !== opened.ino || actual.dev !== opened.dev || actual.size !== opened.size || actual.mtimeMs !== opened.mtimeMs || actual.ctimeMs !== opened.ctimeMs || size !== opened.size) fail("META_STORAGE", 503);
      if (process.platform === "win32" ? finalReal.toLowerCase() !== file.toLowerCase() : finalReal !== file) fail("META_STORAGE", 503);
      const sealed = envelopeSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(buffers)))); if (sealed.appId !== appId || sealed.keyId !== keyId) fail("META_STORAGE", 503);
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
      const value = documentSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]))));
      if (value.appId !== appId || value.revision !== sealed.revision || value.app?.appId !== undefined && value.app.appId !== appId) fail("META_STORAGE", 503);
      validateDocument(value);
      readMetadata.set(value, { sha256: createHash("sha256").update(Buffer.concat(buffers)).digest("hex"), byteLength: size }); return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && !observed) return null; if (error instanceof NativeMetaFoundationError) throw error; return fail("META_STORAGE", 503); } finally { await handle?.close(); }
  }
  function validatePending(current: Document | null, pending: Document) {
    if (pending.revision !== (current?.revision || 0) + 1 && !(current && pending.revision === current.revision && hash(pending) === hash(current))) fail("META_STORAGE", 503);
    // An install may introduce provider data only for a consumed, already
    // indexed attempt. A pending copy is never promoted during recovery.
    for (const grant of pending.grants.filter(grant => !current?.grants.some(row => row.id === grant.id))) if (!current?.attempts.some(attempt => attempt.id === grant.attemptId && attempt.phase === "consumed" && attempt.authorizationId === grant.authorizationId && attempt.actor.tenantId === grant.tenantId)) fail("META_STORAGE", 503);
  }
  async function cleanPending(gate: NativeMetaAppGate, current: Document | null) {
    const pending = await read(path + ".pending"); if (!pending) return; validatePending(current, pending);
    const metadata = readMetadata.get(pending); if (!metadata) fail("META_STORAGE"); const check = await read(path + ".pending");
    if (!check || readMetadata.get(check)?.sha256 !== metadata.sha256) fail("META_STORAGE", 503);
    assertNativeMetaAppGate(gate, { root, appId }); await unlink(path + ".pending");
  }
  async function save(gate: NativeMetaAppGate, document: Document, admit: () => Promise<void>) {
    assertNativeMetaAppGate(gate, { root, appId }); let next: Document; try { next = documentSchema.parse({ ...document, revision: document.revision + 1 }); validateDocument(next); } catch { return fail("META_STORAGE", 503); }
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.revision)); const ciphertext = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
    const encoded = JSON.stringify({ version: 1, appId, revision: next.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") });
    if (Buffer.byteLength(encoded) > MAX_BYTES) metaFail("META_CAPACITY"); let handle: FileHandle | undefined, owned = false, inode: { ino: number; dev: number } | null = null;
    const encodedBytes = Buffer.from(encoded), encodedDigest = createHash("sha256").update(encodedBytes).digest("hex"), rootPin = resolve(await realpath(root));
    function exactRoot() { const current = resolve(realpathSync(root)); if (current !== rootPin || current.toLowerCase() !== root.toLowerCase()) fail("META_STORAGE", 503); }
    function currentHead() { try { const current = lstatSync(path); if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size > MAX_BYTES || !readMetadata.has(document)) fail("META_STORAGE", 503); const bytes = readFileSync(path); if (createHash("sha256").update(bytes).digest("hex") !== readMetadata.get(document)!.sha256) fail("META_CONFLICT"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && document.revision === 0) return; throw error; } }
    function exactPending() { if (!handle || !inode) fail("META_STORAGE", 503); const opened = fstatSync(handle.fd), named = lstatSync(path + ".pending"); for (const info of [opened, named]) if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.ino !== inode.ino || info.dev !== inode.dev || info.size !== encodedBytes.length) fail("META_STORAGE", 503);
      const observed = Buffer.alloc(encodedBytes.length); let offset = 0; while (offset < observed.length) { const count = readSync(handle.fd, observed, offset, Math.min(65536, observed.length - offset), offset); if (!count) fail("META_STORAGE", 503); offset += count; } if (createHash("sha256").update(observed).digest("hex") !== encodedDigest) fail("META_STORAGE", 503); }
    try { await admit(); assertNativeMetaAppGate(gate, { root, appId }); exactRoot(); currentHead(); handle = await open(path + ".pending", "wx+", 0o600); owned = true; const info = await handle.stat(); inode = { ino: info.ino, dev: info.dev }; await handle.writeFile(encodedBytes); await handle.sync();
      await admit(); assertNativeMetaAppGate(gate, { root, appId }); exactRoot(); currentHead(); exactPending(); await rename(path + ".pending", path); owned = false; Object.assign(document, next); readMetadata.set(document, { sha256: encodedDigest, byteLength: encodedBytes.length });
    } finally { await handle?.close(); if (owned && inode) { try { const named = lstatSync(path + ".pending"); if (named.ino === inode.ino && named.dev === inode.dev && named.isFile() && !named.isSymbolicLink() && named.nlink === 1 && named.size === encodedBytes.length && createHash("sha256").update(readFileSync(path + ".pending")).digest("hex") === encodedDigest) await unlink(path + ".pending"); } catch { /* Foreign or changed pending bytes remain for controlled repair. */ } } }
  }
  async function locked<T>(mutating: boolean, work: (gate: NativeMetaAppGate, document: Document) => Promise<T>) { return withNativeMetaAppGate({ root, appId }, async gate => {
    const stored = await read(), document = stored || initial(); if (mutating) await cleanPending(gate, stored); else { const pending = await read(path + ".pending"); if (pending) { validatePending(stored, pending); recoveryPending.add(document); } } return work(gate, document);
  }); }
  async function authorizedResult<T>(actor: NativeMetaActor, action: "read" | "manage" | "owner", work: Promise<T>, final?: (value: T) => T) { const value = await work; await authority(actor, action); return final ? final(value) : value; }
  function eligible(grant: Grant, binding: z.infer<typeof bindingSchema>) { const at = now(); return grant.verifiedAt <= at && grant.verifiedDataExpiresAt > at && (binding.expiresAt === null || binding.expiresAt > at) && (binding.dataAccessExpiresAt === null || binding.dataAccessExpiresAt > at); }
  function currentAttempt(document: Document, evidence: EvidenceContext, actor: NativeMetaActor) { authContext(evidence, actor, root, appId);
    const attempt = document.attempts.find(row => row.id === evidence.attempt.id); if (!document.app || document.configRevision !== evidence.attempt.configRevision || document.appEpoch !== evidence.attempt.appEpoch || hash(document.app) !== hash(evidence.app)
      || !attempt || attempt.authorizationId !== evidence.attempt.authorizationId || attempt.stateDigest !== evidence.attempt.stateDigest || hash(attempt.actor) !== hash(actorSnapshot(actor)) ||
      attempt.namespace !== evidence.attempt.namespace || attempt.redirectUri !== evidence.attempt.redirectUri || hash(attempt.requestedFeatures) !== hash(evidence.attempt.requestedFeatures) || now() < attempt.createdAt || now() >= attempt.expiresAt) fail("META_CONFLICT"); return attempt; }
  const publicBinding = (grant: Grant, binding: z.infer<typeof bindingSchema>) => ({ bindingId: binding.id, recordId: binding.recordId, revision: binding.revision, asset: structuredClone(binding.asset), capabilities: [...binding.capabilities], verifiedAt: grant.verifiedAt, verifiedDataExpiresAt: grant.verifiedDataExpiresAt, expiresAt: binding.expiresAt, dataAccessExpiresAt: binding.dataAccessExpiresAt,
    authorizationVerified: true, inboxReady: false, analyticsReady: false, publishingReady: false });
  async function verifyTokenAndDiscover(app: NativeMetaApplication, attempt: Attempt, accessToken: string, transport: ReturnType<typeof createNativeMetaTransport>): Promise<Verified> {
    const inspected = inspection(await transport.inspectToken(accessToken), appId, now()), unified = app.authModel === "instagram_unified", me = metaObject(await transport.identity(accessToken, unified));
    if (attempt.namespace === "instagram" && (unified || inspected.tokenType !== "USER")) metaFail("META_AUTH_REQUIRED");
    if (me.id !== inspected.userId) metaFail("META_AUTH_REQUIRED");
    const principal = unified ? { kind: "business_integration_system_user" as const, systemUserId: inspected.userId, clientBusinessId: metaChecked(NativeMetaIdSchema, me.client_business_id) } : { kind: "facebook_user" as const, appScopedUserId: inspected.userId }, assets: PrivateAsset[] = [], seen = new Set<string>(), cursors = new Set<string>();
    if (!inspected.scopes.includes(unified ? "instagram_basic" : "pages_show_list")) metaFail("META_SCOPE_REQUIRED");
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const facebookOnly = !unified && attempt.requestedFeatures.every(value => value.startsWith("facebook."));
      const result = listPage(await (unified ? transport.instagramAccounts(accessToken, after) : facebookOnly ? transport.facebookPages(accessToken, after) : transport.pages(accessToken, after)));
      for (const raw of result.rows) {
        const row = metaObject(raw), assetId = metaChecked(NativeMetaIdSchema, row.id); if (seen.has(assetId)) metaFail("META_RESPONSE"); seen.add(assetId); if (seen.size > 100) metaFail("META_CAPACITY");
        if (unified) { const caps = capabilities(app, attempt.requestedFeatures, "instagram_professional", inspected, assetId, null); if (caps.length) assets.push({ kind: "instagram_professional", id: assetId, parentPageId: null, name: safeName(row.username, [accessToken, app.appSecret]), accessToken, capabilities: caps, expiresAt: inspected.expiresAt, dataAccessExpiresAt: inspected.dataAccessExpiresAt }); }
        else {
          const pageToken = metaChecked(token, row.access_token); if (!Array.isArray(row.tasks) || row.tasks.length > 100 || row.tasks.some(task => typeof task !== "string")) metaFail("META_RESPONSE");
          const tasks = row.tasks as string[], moderation = tasks.some(task => ["MANAGE", "MODERATE", "CREATE_CONTENT", "PROFILE_PLUS_FULL_CONTROL", "PROFILE_PLUS_MANAGE", "PROFILE_PLUS_MODERATE", "PROFILE_PLUS_CREATE_CONTENT"].includes(task)), analysis = moderation || tasks.some(task => ["ANALYZE", "PROFILE_PLUS_ANALYZE"].includes(task));
          const taskAllowed = (capability: NativeMetaFeature) => capability.endsWith(".insights.read") ? analysis : moderation;
          const caps = capabilities(app, attempt.requestedFeatures, "facebook_page", inspected, assetId, null).filter(taskAllowed); if (caps.length) assets.push({ kind: "facebook_page", id: assetId, parentPageId: null, name: safeName(row.name, [pageToken, accessToken, app.appSecret]), accessToken: pageToken, capabilities: caps, tasks: [...tasks], expiresAt: inspected.expiresAt, dataAccessExpiresAt: inspected.dataAccessExpiresAt });
          if (row.instagram_business_account) { const instagram = metaObject(row.instagram_business_account), igId = metaChecked(NativeMetaIdSchema, instagram.id), igCaps = capabilities(app, attempt.requestedFeatures, "instagram_professional", inspected, igId, assetId).filter(taskAllowed);
            if (igCaps.length) assets.push({ kind: "instagram_professional", id: igId, parentPageId: assetId, name: safeName(instagram.username, [pageToken, accessToken, app.appSecret]), accessToken: pageToken, capabilities: igCaps, tasks: [...tasks], expiresAt: inspected.expiresAt, dataAccessExpiresAt: inspected.dataAccessExpiresAt }); }
        }
      }
      if (!result.after) break; if (cursors.has(result.after) || result.after.includes(accessToken)) metaFail("META_RESPONSE"); if (page === 4) metaFail("META_CAPACITY"); cursors.add(result.after); after = result.after;
    }
    if (!assets.length || assets.length > 100 || new Set(assets.map(asset => asset.kind + ":" + asset.id)).size !== assets.length) metaFail("META_SCOPE_REQUIRED"); transport.check();
    return { sourceAccessToken: accessToken, sourceExpiresAt: inspected.expiresAt, sourceDataAccessExpiresAt: inspected.dataAccessExpiresAt, principal, scopes: inspected.scopes, assets, verifiedAt: now() };
  }
  const foundation = {
    storagePath: path,
    /** Authenticated metadata only. No quiescence assertion, lock or mutation. */
    async inspectApplicationMetadata() { const document = await read(), pending = await read(path + ".pending"); if (!document && !pending) return null; if (pending) validatePending(document, pending);
      return { appId, revision: document?.revision || 0, configRevision: document?.configRevision || 0, appEpoch: document?.appEpoch || 1, configured: document?.app !== null && document?.app !== undefined, enabled: document?.app?.enabled === true,
        privacyRepairRequired: document?.facebookPages.contentPrivacyRepairRequired === true || document?.facebookPages.callbackPrivacyRepairRequired === true || document?.instagram.contentPrivacyRepairRequired === true || document?.instagram.callbackPrivacyRepairRequired === true, pendingPresent: pending !== null }; },
    async inspectStartup(input: { quiescent: true }) { metaChecked(z.object({ quiescent: z.literal(true) }).strict(), input); const document = await read(), pending = await read(path + ".pending"); if (!document && !pending) return null;
      if (pending) validatePending(document, pending); const current = document || pending!;
      return { appId, revision: current.revision, configRevision: current.configRevision, appEpoch: current.appEpoch, path, lockPath: path.replace(/\.json$/u, ".lock"),
        pending: pending ? { path: path + ".pending", ...readMetadata.get(pending)! } : null,
        privacyRepairRequired: current.facebookPages.contentPrivacyRepairRequired || current.facebookPages.callbackPrivacyRepairRequired || current.instagram.contentPrivacyRepairRequired || current.instagram.callbackPrivacyRepairRequired }; },
    async configure(actorInput: NativeMetaActor, input: { expectedConfigRevision: number; application: NativeMetaApplication }) {
      const actor = metaChecked(NativeMetaActorSchema, actorInput), fields = metaChecked(z.object({ expectedConfigRevision: integer, application: appSchema }).strict(), input); if (fields.application.appId !== appId) fail("META_CONFIGURATION"); await authority(actor, "owner");
      return authorizedResult(actor, "owner", locked(true, async (gate, document) => { await authority(actor, "owner"); if (document.configRevision !== fields.expectedConfigRevision) fail("META_CONFLICT");
        if (document.grants.length && document.app && (document.app.authModel !== fields.application.authModel || document.app.configId !== fields.application.configId || document.app.redirectUri !== fields.application.redirectUri || document.app.graphVersion !== fields.application.graphVersion || hash(document.app.permittedFeatures) !== hash(fields.application.permittedFeatures))) fail("META_CONFLICT");
        document.app = fields.application; document.configRevision++; document.appEpoch++; document.attempts = [];
        await save(gate, document, () => authority(actor, "owner")); return { configured: true, configRevision: document.configRevision, appEpoch: document.appEpoch, activationReady: false };
      }));
    },
    async configurationStatus(actorInput: NativeMetaActor) { const actor = metaChecked(NativeMetaActorSchema, actorInput); await authority(actor, "owner"); return authorizedResult(actor, "owner", locked(false, async (_gate, document) => { await authority(actor, "owner"); const app = document.app;
      return { configured: Boolean(app), configRevision: document.configRevision, appEpoch: document.appEpoch, activationReady: false, recoveryRequired: recoveryPending.has(document), ...(app ? { appId, authModel: app.authModel, configId: app.configId, graphVersion: app.graphVersion, redirectUri: app.redirectUri, enabled: app.enabled, permittedFeatures: [...app.permittedFeatures], secretConfigured: true } : {}) }; })); },
    async startAuthorization(actorInput: NativeMetaActor, requestedInput: NativeMetaFeature[], runtimeInput: { receiveUpdates?: boolean; receivePostReactions?: boolean; namespace?: "instagram" } = {}) { const actor = metaChecked(NativeMetaActorSchema, actorInput), requested = metaChecked(features, requestedInput), runtime = metaChecked(z.object({ receiveUpdates: z.boolean().optional(), receivePostReactions: z.boolean().optional(), namespace: z.literal("instagram").optional() }).strict(), runtimeInput); await authority(actor, "manage");
      return authorizedResult(actor, "manage", locked(true, async (gate, document) => { await authority(actor, "manage"); const app = document.app;
        // M13's encrypted analytics group predates the distinct reaction label.
        // Only an explicit new native consent may request the additional label;
        // existing app catalogs, grants and bindings are never relabeled here.
        const explicitPostConsent = runtime.receivePostReactions === true && document.facebookPages.features.analytics && app?.authModel === "facebook_page_linked" &&
          app.permittedFeatures.includes("facebook.insights.read") && requested.includes("facebook.insights.read") && requested.includes("facebook.post_reactions.read");
        if (!app?.enabled || requested.some(value => !app.permittedFeatures.includes(value) && !(value === "facebook.post_reactions.read" && explicitPostConsent)) || app.authModel === "instagram_unified" && requested.some(value => value.startsWith("facebook."))) fail("META_CONFIGURATION");
        const instagram = runtime.namespace === "instagram";
        if (instagram && (app.authModel !== "facebook_page_linked" || !Object.values(document.instagram.features).some(Boolean) || requested.some(value => !value.startsWith("instagram.")))) fail("META_CONFIGURATION");
        if (runtime.receiveUpdates && (app.authModel !== "facebook_page_linked" || !(instagram ? document.instagram.features.liveUpdates && requested.includes("instagram.comments.read") : document.facebookPages.features.liveUpdates))) fail("META_CONFIGURATION");
        if (runtime.receivePostReactions && !explicitPostConsent) fail("META_CONFIGURATION");
        const at = now(); document.attempts = document.attempts.filter(row => row.expiresAt > at); if (document.attempts.length >= 100) metaFail("META_CAPACITY"); const state = random(), attempt: Attempt = { id: random(), authorizationId: random(), stateDigest: hash(state), actor: actorSnapshot(actor), appEpoch: document.appEpoch, configRevision: document.configRevision, requestedFeatures: requested, createdAt: at, expiresAt: at + NATIVE_META_STATE_TTL_MS, phase: "pending", grantId: null, selectionDigest: null };
        if (instagram) { const origin = new URL(app.redirectUri).origin; if (!["https://app.phantomforce.online", "https://admin.phantomforce.online"].includes(origin)) fail("META_CONFIGURATION"); attempt.namespace = "instagram"; attempt.redirectUri = origin + "/app/instagram-callback.html"; }
        document.attempts.push(attempt); await save(gate, document, () => authority(actor, "manage"));
        const url = new URL(`https://www.facebook.com/${app.graphVersion}/dialog/oauth`); for (const [key, value] of Object.entries({ client_id: appId, redirect_uri: attempt.redirectUri || app.redirectUri, response_type: "code", state, display: "popup", ...(app.configId ? { config_id: app.configId } : { scope: [...new Set(["pages_show_list", ...requested.flatMap(value => permissions[value]), ...(runtime.receiveUpdates ? ["pages_manage_metadata"] : []), ...(runtime.receivePostReactions ? ["pages_read_user_content"] : []), ...(requested.some(value => value.startsWith("instagram.")) ? ["pages_read_engagement"] : [])])].join(",") }) })) url.searchParams.set(key, value);
        return { attemptId: attempt.id, attemptVersion: 1, authorizationUrl: url.href, expiresAt: attempt.expiresAt, appEpoch: document.appEpoch, configRevision: document.configRevision };
      }), value => { if (now() >= value.expiresAt) fail("META_CONFLICT"); return value; });
    },
    async consumeAuthorization(actorInput: NativeMetaActor, stateInput: string) { const actor = metaChecked(NativeMetaActorSchema, actorInput), state = metaChecked(opaque, stateInput); await authority(actor, "manage");
      return authorizedResult(actor, "manage", locked(true, async (gate, document) => { await authority(actor, "manage"); const attempt = document.attempts.find(row => row.stateDigest === hash(state)); if (!document.app?.enabled || !attempt || attempt.phase !== "pending" || hash(attempt.actor) !== hash(actorSnapshot(actor)) || attempt.appEpoch !== document.appEpoch || attempt.configRevision !== document.configRevision || now() < attempt.createdAt || now() >= attempt.expiresAt) fail("META_CONFLICT");
        attempt.phase = "consumed"; await save(gate, document, () => authority(actor, "manage")); const at = now(), expiresAt = Math.min(attempt.expiresAt, at + NATIVE_META_PROOF_TTL_MS); if (expiresAt <= at) fail("META_CONFLICT"); const reference = Object.freeze(Object.create(null)) as ConsumedNativeMetaAuthorization;
        trackProof(reference, expiresAt); consumed.set(reference, { root, appId, app: freezeMeta(structuredClone(document.app)), attempt: freezeMeta(structuredClone(attempt)), actor: freezeMeta(structuredClone(actor)), claimed: false, issuedAt: at, expiresAt, monotonicDeadline: performance.now() + expiresAt - at, utcHighWater: at }); return reference;
      }), reference => { live(reference, consumed, now()); return reference; });
    },
    async exchangeAuthorization(actorInput: NativeMetaActor, reference: ConsumedNativeMetaAuthorization, codeInput: string, options: NativeMetaTransportOptions = {}) {
      const actor = metaChecked(NativeMetaActorSchema, actorInput), code = metaChecked(token, codeInput), settings = { ...options }, saved = live(reference, consumed, now()); authContext(saved, actor, root, appId); if (saved.claimed) fail("META_PROOF_REQUIRED"); saved.claimed = true;
      await authority(actor, "manage"); await locked(false, async (_gate, document) => { currentAttempt(document, saved, actor); });
      const instagram = saved.attempt.namespace === "instagram"; if (instagram && settings.longLivedFacebookTokens !== true) fail("META_PROOF_REQUIRED");
      const transport = createNativeMetaTransport({ appId, appSecret: saved.app.appSecret, graphVersion: saved.app.graphVersion }, { ...settings, now: clock }), exchanged = metaObject(await transport.exchangeCode(code, saved.attempt.redirectUri || saved.app.redirectUri));
      let accessToken = metaChecked(token, exchanged.access_token), originalPrincipal: string | null = null, longExchangeAt: number | null = null, longExpiresAt: number | null = null;
      if (settings.longLivedFacebookTokens === true) {
        if (saved.app.authModel !== "facebook_page_linked") fail("META_CONFIGURATION");
        const short = inspection(await transport.inspectToken(accessToken), appId, now()), identity = metaObject(await transport.identity(accessToken, false));
        if (identity.id !== short.userId || instagram && short.tokenType !== "USER") metaFail("META_AUTH_REQUIRED"); originalPrincipal = short.userId;
        const long = metaObject(await transport.exchangeLongLivedUserToken(accessToken)); accessToken = metaChecked(token, long.access_token); longExchangeAt = now();
        if (instagram) { if (!Number.isSafeInteger(long.expires_in) || Number(long.expires_in) <= 0 || Number(long.expires_in) > 365 * 86400 || long.token_type !== undefined && String(long.token_type).toLowerCase() !== "bearer") metaFail("META_RESPONSE"); longExpiresAt = longExchangeAt + Number(long.expires_in) * 1000; }
      }
      live(reference, consumed, now()); const verified = await verifyTokenAndDiscover(saved.app, saved.attempt, accessToken, transport);
      if (originalPrincipal !== null && (verified.principal.kind !== "facebook_user" || verified.principal.appScopedUserId !== originalPrincipal)) metaFail("META_AUTH_REQUIRED");
      if (instagram) { if (longExchangeAt === null || longExpiresAt === null) fail("META_PROOF_REQUIRED"); verified.sourceExpiresAt = Math.min(verified.sourceExpiresAt ?? longExpiresAt, longExpiresAt);
        verified.sourcePurpose = { kind: "facebook_user_instagram", tokenType: "USER", longLivedExchange: true, authorizationId: saved.attempt.authorizationId, tokenDigest: createHash("sha256").update(accessToken).digest("hex"), exchangedAt: longExchangeAt }; }
      await authority(actor, "manage"); live(reference, consumed, now());
      await locked(false, async (_gate, document) => { currentAttempt(document, saved, actor); }); live(reference, consumed, now()); await authority(actor, "manage"); live(reference, consumed, now());
      const at = now(), expiresAt = Math.min(saved.expiresAt, at + NATIVE_META_PROOF_TTL_MS, ...[verified.sourceExpiresAt, verified.sourceDataAccessExpiresAt].filter((value): value is number => value !== null)), authorization = Object.freeze(Object.create(null)) as VerifiedNativeMetaAuthorization;
      if (expiresAt <= at) fail("META_PROOF_REQUIRED"); trackProof(authorization, expiresAt); authorizations.set(authorization, { ...saved, verified: freezeMeta(verified), issuedAt: at, expiresAt, monotonicDeadline: Math.min(saved.monotonicDeadline, performance.now() + expiresAt - at) });
      return { authorization, assets: verified.assets.map(({ kind, id, parentPageId, name, capabilities }) => ({ kind, id, parentPageId, name, capabilities: [...capabilities] })), verifiedAt: at, coverage: { complete: true, assets: verified.assets.length }, missingFeatures: saved.attempt.requestedFeatures.filter(value => !verified.assets.some(asset => asset.capabilities.includes(value))) };
    },
    async verifySelection(actorInput: NativeMetaActor, authorization: VerifiedNativeMetaAuthorization, selectedInput: Array<{ kind: NativeMetaAsset["kind"]; id: string }>, options: NativeMetaTransportOptions = {}) {
      const actor = metaChecked(NativeMetaActorSchema, actorInput), settings = { ...options }, selected = metaChecked(z.array(assetSchema.pick({ kind: true, id: true })).min(1).max(20).refine(values => new Set(values.map(value => value.kind + ":" + value.id)).size === values.length), selectedInput), saved = live(authorization, authorizations, now()); authContext(saved, actor, root, appId); await authority(actor, "manage");
      await locked(false, async (_gate, document) => { currentAttempt(document, saved, actor); }); const transport = createNativeMetaTransport({ appId, appSecret: saved.app.appSecret, graphVersion: saved.app.graphVersion }, { ...settings, now: clock }), assets: PrivateAsset[] = [];
      const minimum = (...values: Array<number | null>) => { const known = values.filter((value): value is number => value !== null); return known.length ? Math.min(...known) : null; };
      let sourceExpiresAt = saved.verified.sourceExpiresAt, sourceDataAccessExpiresAt = saved.verified.sourceDataAccessExpiresAt, sourceScopes = [...saved.verified.scopes];
      for (const selection of selected) { const asset = saved.verified.assets.find(value => value.kind === selection.kind && value.id === selection.id); if (!asset) fail("META_PROOF_REQUIRED");
        const userPurpose = saved.attempt.namespace === "instagram";
        if (userPurpose && (asset.kind !== "instagram_professional" || !saved.verified.sourcePurpose || saved.verified.sourcePurpose.authorizationId !== saved.attempt.authorizationId || saved.verified.sourcePurpose.tokenDigest !== createHash("sha256").update(saved.verified.sourceAccessToken).digest("hex"))) fail("META_PROOF_REQUIRED");
        const inspected = inspection(await transport.inspectToken(userPurpose ? saved.verified.sourceAccessToken : asset.accessToken), appId, now());
        if (userPurpose && inspected.tokenType !== "USER") metaFail("META_AUTH_REQUIRED");
        if (userPurpose) { sourceExpiresAt = minimum(sourceExpiresAt, inspected.expiresAt); sourceDataAccessExpiresAt = minimum(sourceDataAccessExpiresAt, inspected.dataAccessExpiresAt); sourceScopes = sourceScopes.filter(scope => inspected.scopes.includes(scope)); }
        if (inspected.userId !== (saved.verified.principal.kind === "facebook_user" ? saved.verified.principal.appScopedUserId : saved.verified.principal.systemUserId)) metaFail("META_AUTH_REQUIRED");
        const forbidden = [saved.verified.sourceAccessToken, saved.app.appSecret, ...saved.verified.assets.map(value => value.accessToken)]; let selectedName = asset.name;
        if (userPurpose) { if (!asset.parentPageId) fail("META_PROOF_REQUIRED");
          const parent = metaObject(await transport.linkedInstagram(saved.verified.sourceAccessToken, asset.parentPageId)), linked = metaObject(parent.instagram_business_account), current = metaObject(await transport.instagramIdentity(saved.verified.sourceAccessToken, asset.id));
          if (parent.id !== asset.parentPageId || linked.id !== asset.id || current.id !== asset.id) metaFail("META_AUTH_REQUIRED"); selectedName = safeName(current.username, forbidden);
        } else if (saved.app.authModel === "facebook_page_linked") { const me = metaObject(await transport.pageIdentity(asset.accessToken)), expectedPage = asset.parentPageId || asset.id;
          if (me.id !== expectedPage || inspected.profileId !== null && inspected.profileId !== expectedPage) metaFail("META_AUTH_REQUIRED");
          selectedName = safeName(me.name, forbidden);
          if (asset.kind === "instagram_professional") { const parent = metaObject(await transport.linkedInstagram(saved.verified.sourceAccessToken, expectedPage)), instagram = metaObject(parent.instagram_business_account);
            if (parent.id !== expectedPage || instagram.id !== asset.id) metaFail("META_AUTH_REQUIRED"); selectedName = safeName(instagram.username, forbidden); }
        } else { const current = metaObject(await transport.instagramIdentity(asset.accessToken, asset.id)); if (current.id !== asset.id) metaFail("META_AUTH_REQUIRED"); selectedName = safeName(current.username, forbidden); }
        const caps = capabilities(saved.app, saved.attempt.requestedFeatures, asset.kind, inspected, asset.id, asset.parentPageId).filter(value => asset.capabilities.includes(value)); if (!caps.length) metaFail("META_SCOPE_REQUIRED"); assets.push({ ...asset, name: selectedName, capabilities: caps, expiresAt: userPurpose ? asset.expiresAt : inspected.expiresAt, dataAccessExpiresAt: userPurpose ? asset.dataAccessExpiresAt : inspected.dataAccessExpiresAt });
      }
      transport.check(); await authority(actor, "manage"); live(authorization, authorizations, now()); await locked(false, async (_gate, document) => { currentAttempt(document, saved, actor); }); live(authorization, authorizations, now()); await authority(actor, "manage"); live(authorization, authorizations, now());
      const at = now(), expiresAt = Math.min(saved.expiresAt, at + NATIVE_META_PROOF_TTL_MS, ...[sourceExpiresAt, sourceDataAccessExpiresAt].filter((value): value is number => value !== null), ...assets.flatMap(asset => [asset.expiresAt, asset.dataAccessExpiresAt].filter((value): value is number => value !== null))), proof = Object.freeze(Object.create(null)) as VerifiedNativeMetaSelection;
      if (expiresAt <= at) fail("META_PROOF_REQUIRED"); trackProof(proof, expiresAt); selections.set(proof, { ...saved, verified: freezeMeta({ ...saved.verified, sourceExpiresAt, sourceDataAccessExpiresAt, scopes: sourceScopes, assets, verifiedAt: at }), selectionDigest: hash(selected), issuedAt: at, expiresAt, monotonicDeadline: Math.min(saved.monotonicDeadline, performance.now() + expiresAt - at) }); return proof;
    },
    async installSelection(actorInput: NativeMetaActor, proof: VerifiedNativeMetaSelection, input: { expectedAttemptVersion: 1 }) { const actor = metaChecked(NativeMetaActorSchema, actorInput); metaChecked(z.object({ expectedAttemptVersion: z.literal(1) }).strict(), input); const evidence = live(proof, selections, now()); authContext(evidence, actor, root, appId); await authority(actor, "manage");
      if (evidence.attempt.namespace === "instagram") fail("META_PROOF_REQUIRED"); // Native IG must index its purpose credential and record atomically.
      return authorizedResult(actor, "manage", locked(true, async (gate, document) => { const attempt = currentAttempt(document, evidence, actor); await authority(actor, "manage");
        const existing = attempt.grantId && document.grants.find(grant => grant.id === attempt.grantId);
        if (attempt.phase === "installed") { if (!existing || attempt.selectionDigest !== evidence.selectionDigest) fail("META_CONFLICT"); await authority(actor, "manage"); return { installed: true, repeated: true, grantId: existing.id, bindings: existing.bindings.filter(binding => eligible(existing, binding)).map(binding => publicBinding(existing, binding)), providerRevoked: false, activationReady: false }; }
        if (attempt.phase !== "consumed" || document.grants.length >= 100) fail("META_CONFLICT");
        if (evidence.verified.assets.some(asset => document.grants.some(grant => grant.tenantId === actor.tenantId && grant.bindings.some(binding => binding.asset.kind === asset.kind && binding.asset.id === asset.id)))) fail("META_CONFLICT");
        const grant: Grant = { id: random(), authorizationId: attempt.authorizationId, attemptId: attempt.id, tenantId: actor.tenantId, authModel: evidence.app.authModel, principal: evidence.verified.principal, scopes: [...evidence.verified.scopes], verifiedAt: evidence.verified.verifiedAt,
          verifiedDataExpiresAt: evidence.verified.verifiedAt + NATIVE_META_VERIFIED_DATA_TTL_MS, bindings: evidence.verified.assets.map(asset => ({ id: random(), recordId: random(), revision: 1, asset: { kind: asset.kind, id: asset.id, parentPageId: asset.parentPageId, name: asset.name }, capabilities: [...asset.capabilities], accessToken: asset.accessToken, expiresAt: asset.expiresAt, dataAccessExpiresAt: asset.dataAccessExpiresAt })) };
        document.grants.push(grant); attempt.phase = "installed"; attempt.grantId = grant.id; attempt.selectionDigest = evidence.selectionDigest;
        await save(gate, document, async () => { live(proof, selections, now()); await authority(actor, "manage"); live(proof, selections, now()); });
        return { installed: true, repeated: false, grantId: grant.id, bindings: grant.bindings.map(binding => publicBinding(grant, binding)), providerRevoked: false, activationReady: false };
      }), value => { live(proof, selections, now()); return value; });
    },
    async status(actorInput: NativeMetaActor) { const actor = metaChecked(NativeMetaActorSchema, actorInput); await authority(actor, "read"); return authorizedResult(actor, "read", locked(false, async (_gate, document) => { await authority(actor, "read");
      const bindings = document.grants.filter(grant => grant.tenantId === actor.tenantId).flatMap(grant => grant.bindings.filter(binding => eligible(grant, binding)).map(binding => publicBinding(grant, binding))); return { tenantId: actor.tenantId, activationReady: false, bindings, maintenanceRequired: recoveryPending.has(document) || document.grants.some(grant => grant.tenantId === actor.tenantId && grant.bindings.some(binding => !eligible(grant, binding))) }; }), value => { const at = now(), bindings = value.bindings.filter(binding => binding.verifiedAt <= at && binding.verifiedDataExpiresAt > at && (binding.expiresAt === null || binding.expiresAt > at) && (binding.dataAccessExpiresAt === null || binding.dataAccessExpiresAt > at)); return { ...value, bindings, maintenanceRequired: value.maintenanceRequired || bindings.length !== value.bindings.length }; }); },
    /** Internal server transport loader. Never serialize this result in HTTP. */
    async loadVerifiedGrant(actorInput: NativeMetaActor, bindingIdInput: string, required: NativeMetaFeature) { const actor = metaChecked(NativeMetaActorSchema, actorInput), bindingId = metaChecked(opaque, bindingIdInput), capability = metaChecked(feature, required); await authority(actor, "manage");
      return authorizedResult(actor, "manage", locked(false, async (_gate, document) => { await authority(actor, "manage"); const grant = document.grants.find(grant => grant.tenantId === actor.tenantId && grant.bindings.some(binding => binding.id === bindingId)), binding = grant?.bindings.find(binding => binding.id === bindingId);
        if (recoveryPending.has(document)) fail("META_STORAGE", 503);
        if (!grant || !binding || !eligible(grant, binding) || !binding.capabilities.includes(capability) || !document.app?.enabled) fail("META_CONFLICT"); await authority(actor, "manage"); if (!eligible(grant, binding)) fail("META_CONFLICT");
        return { appId, authModel: grant.authModel, principal: structuredClone(grant.principal), bindingId, recordId: binding.recordId, bindingRevision: binding.revision, asset: structuredClone(binding.asset), capability, accessToken: binding.accessToken, expiresAt: binding.expiresAt, dataAccessExpiresAt: binding.dataAccessExpiresAt, verifiedAt: grant.verifiedAt, verifiedDataExpiresAt: grant.verifiedDataExpiresAt }; }), value => { const at = now(); if (value.verifiedAt > at || value.verifiedDataExpiresAt <= at || value.expiresAt !== null && value.expiresAt <= at || value.dataAccessExpiresAt !== null && value.dataAccessExpiresAt <= at) fail("META_CONFLICT"); return value; }); },
    async retireBinding(actorInput: NativeMetaActor, bindingIdInput: string, input: { expectedBindingRevision: number }) { const actor = metaChecked(NativeMetaActorSchema, actorInput), bindingId = metaChecked(opaque, bindingIdInput), expected = metaChecked(z.object({ expectedBindingRevision: integer.positive() }).strict(), input).expectedBindingRevision; await authority(actor, "manage");
      return authorizedResult(actor, "manage", locked(true, async (gate, document) => { await authority(actor, "manage"); const grant = document.grants.find(grant => grant.tenantId === actor.tenantId && grant.bindings.some(binding => binding.id === bindingId)), binding = grant?.bindings.find(binding => binding.id === bindingId);
        if (!grant || !binding) { const receipt = document.retirementReceipts.find(receipt => receipt.bindingId === bindingId && receipt.tenantId === actor.tenantId && receipt.expiresAt > now()); if (!receipt || receipt.bindingRevision !== expected) fail("META_CONFLICT"); return { retired: true, repeated: true, retirementId: receipt.id, providerRevoked: false, runtimeRegistryCleanupRequired: true }; }
        if (binding.revision !== expected) fail("META_CONFLICT"); const receipt = { id: random(), tenantId: actor.tenantId, bindingId, bindingRevision: expected, completedAt: now(), expiresAt: now() + 86400000 }; document.retirementReceipts = document.retirementReceipts.filter(row => row.expiresAt > now()); if (document.retirementReceipts.length >= 200) metaFail("META_CAPACITY");
        grant.bindings = grant.bindings.filter(row => row.id !== bindingId); if (!grant.bindings.length) document.grants = document.grants.filter(row => row !== grant); // Local detach cannot invalidate another workspace's in-flight consent.
        // Same-tenant cancellation is conservative until record-specific reconnect.
        document.attempts = document.attempts.filter(row => row.actor.tenantId !== actor.tenantId); document.retirementReceipts.push(receipt);
        await save(gate, document, () => authority(actor, "manage")); return { retired: true, repeated: false, retirementId: receipt.id, providerRevoked: false, runtimeRegistryCleanupRequired: true };
      })); },
    async runMaintenanceBatch(input: { limit?: number } = {}) { const limit = metaChecked(z.number().int().min(1).max(20), input.limit ?? 1); return locked(true, async (gate, document) => {
      const at = now(), before = hash(document), affectedTenants = new Set<string>(); let removed = 0; document.attempts = document.attempts.filter(attempt => attempt.expiresAt > at); document.retirementReceipts = document.retirementReceipts.filter(receipt => receipt.expiresAt > at);
      for (const grant of [...document.grants]) { for (const binding of [...grant.bindings]) { if (removed >= limit) break; if (eligible(grant, binding)) continue;
        grant.bindings = grant.bindings.filter(row => row !== binding); affectedTenants.add(grant.tenantId); removed++; } if (!grant.bindings.length) document.grants = document.grants.filter(row => row !== grant); if (removed >= limit) break; }
      if (affectedTenants.size) document.attempts = document.attempts.filter(attempt => !affectedTenants.has(attempt.actor.tenantId)); if (hash(document) !== before) await save(gate, document, async () => undefined); return { removed, remaining: document.grants.reduce((sum, grant) => sum + grant.bindings.filter(binding => !eligible(grant, binding)).length, 0), providerCalled: false, runtimeRegistryCleanupRequired: true, activationReady: false };
    }); },
    /** Read-only authenticated pending evidence for future controlled startup. */
    async inspectPending(input: { quiescent: true }) { metaChecked(z.object({ quiescent: z.literal(true) }).strict(), input); await assertNativeGooglePrivateDirectory(root); const current = await read(), pending = await read(path + ".pending"); if (!pending) return null;
      validatePending(current, pending); const metadata = readMetadata.get(pending); if (!metadata) fail("META_STORAGE", 503); return { path: path + ".pending", ...metadata };
    },
  };
  const bridge: NativeMetaPagesStorage = { root, appId, path, now, read, locked, save, authority, invalidatePrivateEvidence,
    actor: value => metaChecked(NativeMetaActorSchema, value),
    mayManage: async actor => (await workspaceAuthority(structuredClone(actor), "manage")) === true,
    authorizationEvidence(reference, actor) { const saved = live(reference, authorizations, now()); authContext(saved, actor, root, appId); return structuredClone({ app: saved.app, attempt: saved.attempt, verified: saved.verified }); },
    selectionEvidence(reference, actor) { const saved = live(reference, selections, now()); authContext(saved, actor, root, appId); return structuredClone({ app: saved.app, attempt: saved.attempt, verified: saved.verified, selectionDigest: saved.selectionDigest }); },
    assertSelection(reference, actor, document) { const saved = live(reference, selections, now()); currentAttempt(document, saved, actor); },
    async revalidateAuthorization(actor, attemptId, options = {}, namespace = "facebook_pages") {
      await authority(actor, "manage"); const saved = await locked(false, async (_gate, document) => {
        const runtime = (namespace === "instagram" ? document.instagram.attempts : document.facebookPages.attempts).find(row => row.attemptId === attemptId), attempt = document.attempts.find(row => row.id === attemptId), at = now();
        if (!runtime?.candidate || !attempt || attempt.phase !== "consumed" || !document.app?.enabled || runtime.actorId !== actor.actorId || runtime.tenantId !== actor.tenantId || runtime.sessionHash !== hash(actor.sessionId) || runtime.candidate.expiresAt <= at || runtime.candidate.verifiedAt > at || runtime.appEpoch !== document.appEpoch || runtime.configRevision !== document.configRevision) fail("META_CONFLICT");
        if ((namespace === "instagram") !== (attempt.namespace === "instagram")) fail("META_CONFLICT");
        if (namespace === "instagram") { const purpose = "sourcePurpose" in runtime.candidate ? runtime.candidate.sourcePurpose : undefined;
          if (!purpose || purpose.kind !== "facebook_user_instagram" || purpose.tokenType !== "USER" || purpose.longLivedExchange !== true || purpose.authorizationId !== attempt.authorizationId || purpose.exchangedAt > at || purpose.tokenDigest !== createHash("sha256").update(runtime.candidate.sourceAccessToken).digest("hex") || runtime.candidate.sourceExpiresAt === null || runtime.candidate.sourceExpiresAt <= at) fail("META_PROOF_REQUIRED"); }
        return { app: structuredClone(document.app), attempt: structuredClone(attempt), candidate: structuredClone(runtime.candidate) };
      });
      const transport = createNativeMetaTransport({ appId, appSecret: saved.app.appSecret, graphVersion: saved.app.graphVersion }, { ...options, now: clock }), verified = await verifyTokenAndDiscover(saved.app, saved.attempt, saved.candidate.sourceAccessToken, transport);
      if (verified.principal.kind !== "facebook_user" || verified.principal.appScopedUserId !== saved.candidate.principalId) fail("META_PROOF_REQUIRED");
      if (namespace === "instagram") { const purpose = "sourcePurpose" in saved.candidate ? saved.candidate.sourcePurpose : undefined; if (!purpose || saved.candidate.sourceExpiresAt === null) fail("META_PROOF_REQUIRED");
        verified.sourcePurpose = structuredClone(purpose); verified.sourceExpiresAt = Math.min(verified.sourceExpiresAt ?? saved.candidate.sourceExpiresAt, saved.candidate.sourceExpiresAt); }
      const at = now(), expiresAt = Math.min(saved.candidate.expiresAt, saved.attempt.expiresAt, at + NATIVE_META_PROOF_TTL_MS, ...[verified.sourceExpiresAt, verified.sourceDataAccessExpiresAt].filter((v): v is number => v !== null));
      const context: EvidenceContext = { root, appId, app: saved.app, attempt: saved.attempt, actor: structuredClone(actor), issuedAt: at, expiresAt, utcHighWater: at, monotonicDeadline: performance.now() + expiresAt - at };
      await locked(false, async (_gate, document) => { currentAttempt(document, context, actor); }); await authority(actor, "manage");
      if (now() >= expiresAt) fail("META_PROOF_REQUIRED"); const proof = Object.freeze(Object.create(null)) as VerifiedNativeMetaAuthorization; trackProof(proof, expiresAt); authorizations.set(proof, { ...context, verified: freezeMeta(verified) }); return proof;
    },
    inspectStartup: input => foundation.inspectStartup(input),
  };
  const instagram = raw.instagramRuntime ? createNativeInstagramCore(bridge, foundation, raw.instagramRuntime) : undefined;
  const pages = raw.runtime ? createNativeMetaPagesCore(bridge, foundation, { ...raw.runtime, onVerifiedPrivateMutation() { invalidatePrivateEvidence(); instagram?.invalidatePrivateEvidence(); raw.runtime?.onVerifiedPrivateMutation?.(); } }) : undefined;
  return { ...foundation, pages, instagram };
}

export type NativeMetaInspectionOptions = Pick<NativeMetaFoundationOptions, "root" | "appId" | "encryption" | "now">;
/** Internal read-only authentication of a discovered app envelope. No actor is
 * invented: all actor operations on this inspector's factory are denied. */
export function inspectNativeMetaApplicationMetadata(options: NativeMetaInspectionOptions) {
  return createNativeMetaFoundation({ ...options, authorizePlatformOwner: () => false, authorizeWorkspace: () => false }).inspectApplicationMetadata();
}
export function inspectNativeMetaApplication(options: NativeMetaInspectionOptions & { quiescent: true }) {
  if (options.quiescent !== true) fail("META_STORAGE", 503);
  return createNativeMetaFoundation({ ...options, authorizePlatformOwner: () => false, authorizeWorkspace: () => false }).inspectStartup({ quiescent: true });
}
