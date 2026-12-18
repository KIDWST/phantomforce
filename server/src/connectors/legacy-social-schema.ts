import { z } from "zod";
import { createHash } from "node:crypto";

export const LEGACY_SOCIAL_MAX_BYTES = 8 * 1024 * 1024;
export const SocialPlatformSchema = z.enum(["youtube", "facebook", "instagram", "tiktok", "x", "linkedin", "pinterest"]);
export const GenericSocialPlatformSchema = z.enum(["tiktok", "x", "linkedin", "pinterest"]);
export const GENERIC_SOCIAL_ACCOUNT_CAPACITY = 16;
export const SocialTenantSchema = z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
export const SocialOpaqueIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u), text = z.string().max(16384), timestamp = z.string().datetime();
export const LegacyConnectionInputSchema = z.object({
  provider: z.string().min(1).max(256), accountId: text.optional(), accountName: text.optional(), accountHandle: text.optional(),
  accessToken: text.optional(), refreshToken: text.optional(), expiresAt: timestamp.optional(), refreshExpiresAt: timestamp.optional(), pageId: text.optional(), pageName: text.optional(), businessAccountId: text.optional(),
  scopes: z.array(z.string().max(2048)).max(100).optional(), metadata: z.record(z.string(), z.union([z.string().max(16384), z.number().finite(), z.boolean(), z.null()])).refine(value => Object.keys(value).length <= 100).optional(),
}).strict();
export const StoredSocialConnectionSchema = LegacyConnectionInputSchema.extend({
  platform: SocialPlatformSchema, connectedAt: timestamp, updatedAt: timestamp, incarnation: SocialOpaqueIdSchema, revision: z.number().int().positive().safe(),
  issuerState: z.enum(["legacy_unverified", "authorization_exchange"]), appDigest: digest.nullable(), protocol: z.string().min(1).max(128).nullable(),
  authorizationAttemptId: SocialOpaqueIdSchema.nullable(),
  accountIdentity: z.object({ clientId: z.string().min(1).max(4096), resourceId: z.string().min(1).max(256), resourceKind: z.enum(["account", "linkedin_organization"]) }).strict().optional(),
}).strict();
export type StoredConnection = z.infer<typeof StoredSocialConnectionSchema>;
export const SocialAppSnapshotSchema = z.object({
  platform: SocialPlatformSchema, protocol: z.string().min(1).max(128), clientId: z.string().min(1).max(4096), clientSecret: text.optional(),
  redirectUri: z.string().url().max(4096), scopes: z.array(z.string().min(1).max(2048)).max(100), configurationDigest: digest,
  extra: z.record(z.string(), z.string().max(16384)).refine(value => Object.keys(value).length <= 30).optional(),
}).strict();
export type SocialAppSnapshot = z.infer<typeof SocialAppSnapshotSchema>;
export const canonicalSocialJson = (value: unknown): string => Array.isArray(value) ? "[" + value.map(item => item === undefined ? "null" : canonicalSocialJson(item)).join(",") + "]" : value && typeof value === "object" ? "{" + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ":" + canonicalSocialJson(item)).join(",") + "}" : JSON.stringify(value);
export function computeSocialAppSnapshotDigest(input: Omit<SocialAppSnapshot, "configurationDigest"> | SocialAppSnapshot) { const { configurationDigest: _, ...fields } = input as SocialAppSnapshot; return createHash("sha256").update("phantomforce.legacy-social.app-snapshot.v1\0" + canonicalSocialJson(fields)).digest("hex"); }
export const SocialActorSchema = z.object({ tenantId: SocialTenantSchema, actorId: z.string().min(1).max(256), sessionId: z.string().min(1).max(4096) }).strict();
export type SocialActor = z.infer<typeof SocialActorSchema>;
export const SocialConnectionRefSchema = z.object({ tenantId: SocialTenantSchema, platform: SocialPlatformSchema, incarnation: SocialOpaqueIdSchema, revision: z.number().int().positive().safe(), updatedAt: timestamp }).strict();
export type SocialConnectionRef = z.infer<typeof SocialConnectionRefSchema>;
export const SocialAssetPageSchema = z.object({ id: z.string().min(1).max(256), name: z.string().max(16384), accessToken: z.string().min(1).max(16384), instagramId: z.string().max(256).optional(), instagramUsername: z.string().max(1024).optional() }).strict();
export type SocialAssetPage = z.infer<typeof SocialAssetPageSchema>;
export const SocialOrganizationSelectionSchema = z.object({ selectionId: SocialOpaqueIdSchema, accessToken: z.string().min(1).max(16384), refreshToken: z.string().max(16384).optional(),
  scopes: z.array(z.string().max(2048)).max(100), tokenExpiresAt: timestamp, expiresAt: z.number().int().positive().safe(), verifiedAt: timestamp,
  organizations: z.array(z.object({ id: z.string().regex(/^[0-9]{1,30}$/u), name: z.string().min(1).max(16384) }).strict()).min(1).max(100)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
}).strict();
export type SocialOrganizationSelection = z.infer<typeof SocialOrganizationSelectionSchema>;
export const SocialAttemptSchema = z.object({
  attemptId: SocialOpaqueIdSchema, version: z.literal(1), platform: SocialPlatformSchema, tenantId: SocialTenantSchema, actorId: z.string().min(1).max(256), sessionHash: digest,
  stateDigest: digest, createdAt: z.number().int().nonnegative().safe(), expiresAt: z.number().int().positive().safe(),
  phase: z.enum(["pending", "consumed", "selecting", "completed", "failed", "cancelled"]), app: SocialAppSnapshotSchema.nullable(), appDigest: digest,
  codeVerifier: z.string().max(1024).nullable(), expected: SocialConnectionRefSchema.nullable(), completed: SocialConnectionRefSchema.nullable(),
  account: z.object({ connectionId: SocialOpaqueIdSchema, intent: z.enum(["add", "reconnect"]), requestId: SocialOpaqueIdSchema.optional() }).strict().optional(),
  authorizationState: SocialOpaqueIdSchema.optional(),
  organizationSelection: SocialOrganizationSelectionSchema.nullable().optional(),
  selection: z.object({ selectionId: SocialOpaqueIdSchema, pages: z.array(SocialAssetPageSchema).max(100), scopes: z.array(z.string().max(2048)).max(100), tokenExpiresAt: timestamp.optional(), expiresAt: z.number().int().positive().safe() }).strict().nullable(),
}).strict();
export type SocialAttempt = z.infer<typeof SocialAttemptSchema>;
export const LegacySocialDocumentSchema = z.object({
  version: z.union([z.literal(2), z.literal(3)]), storeId: SocialOpaqueIdSchema, revision: z.number().int().nonnegative().safe(),
  connections: z.array(z.object({ tenantId: SocialTenantSchema, connection: StoredSocialConnectionSchema }).strict()).max(2000), attempts: z.array(SocialAttemptSchema).max(1000),
  migration: z.object({ phase: z.enum(["prepared", "complete"]), migrationId: SocialOpaqueIdSchema, preparedAt: z.number().int().nonnegative().safe(), completedAt: z.number().int().nonnegative().safe().nullable(),
    source: z.object({ path: z.string().min(1).max(32768), sha256: digest, byteLength: z.number().int().min(1).max(LEGACY_SOCIAL_MAX_BYTES) }).strict().nullable(), retiredAttempts: z.number().int().nonnegative().safe(),
  }).strict().nullable(),
}).strict();
export type LegacySocialDocument = z.infer<typeof LegacySocialDocumentSchema>;
export function legacySocialReservedAccountId(attempt: Pick<SocialAttempt, "tenantId" | "platform" | "attemptId">) {
  return createHash("sha256").update(JSON.stringify(["legacy-social-reserved-account-v3", attempt.tenantId, attempt.platform, attempt.attemptId])).digest("base64url");
}
/** Pure, deterministic custody transformation. It never exchanges/replays OAuth
 * or manufactures account identity, tokens, state, PKCE or request nonces. */
export function migrateLegacySocialAccountsDocument(input: LegacySocialDocument): LegacySocialDocument {
  const document = LegacySocialDocumentSchema.parse(structuredClone(input)); validateLegacySocialDocument(document);
  if (document.version === 3) return document;
  document.version = 3;
  for (const attempt of document.attempts) if (GenericSocialPlatformSchema.safeParse(attempt.platform).success) attempt.account = {
    connectionId: attempt.expected?.incarnation || attempt.completed?.incarnation || legacySocialReservedAccountId(attempt), intent: attempt.expected ? "reconnect" : "add",
  };
  validateLegacySocialDocument(document); return document;
}
export function validateLegacySocialDocument(value: LegacySocialDocument) {
  const slots = new Set<string>(), incarnations = new Set<string>(), attempts = new Set<string>(), states = new Set<string>();
  const counts = new Map<string, Set<string>>(), identities = new Set<string>();
  const count = (tenantId: string, platform: string, id: string) => { const key = JSON.stringify([tenantId, platform]), ids = counts.get(key) || new Set<string>(); ids.add(id); counts.set(key, ids);
    if (ids.size > (GenericSocialPlatformSchema.safeParse(platform).success && value.version === 3 ? GENERIC_SOCIAL_ACCOUNT_CAPACITY : 1)) throw new Error("invalid_social_capacity"); };
  for (const row of value.connections) {
    const key = JSON.stringify([row.tenantId, row.connection.platform]);
    if ((value.version === 2 || !GenericSocialPlatformSchema.safeParse(row.connection.platform).success) && slots.has(key) || incarnations.has(row.connection.incarnation) || Date.parse(row.connection.updatedAt) < Date.parse(row.connection.connectedAt)
      || row.connection.issuerState === "legacy_unverified" && (row.connection.appDigest !== null || row.connection.protocol !== null || row.connection.authorizationAttemptId !== null)
      || row.connection.issuerState === "authorization_exchange" && (row.connection.appDigest === null || row.connection.protocol === null || row.connection.authorizationAttemptId === null)) throw new Error("invalid_social_document");
    slots.add(key); incarnations.add(row.connection.incarnation);
    if (value.version === 2 && row.connection.accountIdentity !== undefined) throw new Error("invalid_social_document");
    count(row.tenantId, row.connection.platform, row.connection.incarnation);
    if (row.connection.accountIdentity) {
      const identity = row.connection.accountIdentity, proof = JSON.stringify([row.tenantId, row.connection.platform, identity.clientId, identity.resourceKind, identity.resourceId]);
      if (!GenericSocialPlatformSchema.safeParse(row.connection.platform).success || row.connection.issuerState !== "authorization_exchange" || identity.resourceId !== row.connection.accountId
        || identities.has(proof) || identity.resourceKind === "linkedin_organization" && (row.connection.platform !== "linkedin" || !/^[0-9]{1,30}$/u.test(identity.resourceId))) throw new Error("invalid_social_identity"); identities.add(proof);
    }
  }
  for (const row of value.attempts) {
    if (attempts.has(row.attemptId) || states.has(row.stateDigest) || row.expiresAt !== row.createdAt + 20 * 60000 || row.expected && (row.expected.tenantId !== row.tenantId || row.expected.platform !== row.platform) || row.completed && (row.completed.tenantId !== row.tenantId || row.completed.platform !== row.platform)
      || row.app && (row.app.platform !== row.platform || row.app.configurationDigest !== row.appDigest || computeSocialAppSnapshotDigest(row.app) !== row.appDigest) || ["pending", "consumed", "selecting"].includes(row.phase) !== (row.app !== null)
      || (row.phase === "selecting") !== (row.selection !== null || row.organizationSelection != null) || row.selection && row.selection.expiresAt > row.expiresAt
      || row.selection !== null && row.organizationSelection != null || row.organizationSelection && (row.platform !== "linkedin" || row.organizationSelection.expiresAt > row.expiresAt || Date.parse(row.organizationSelection.verifiedAt) > row.organizationSelection.expiresAt)) throw new Error("invalid_social_document");
    if (value.version === 2 && (row.account !== undefined || row.authorizationState !== undefined || row.organizationSelection !== undefined)) throw new Error("invalid_social_document");
    if (value.version === 3 && row.selection !== null && row.platform !== "facebook" && row.platform !== "instagram") throw new Error("invalid_social_selection");
    if (row.authorizationState && createHash("sha256").update(row.authorizationState).digest("hex") !== row.stateDigest) throw new Error("invalid_social_state");
    if (value.version === 3 && GenericSocialPlatformSchema.safeParse(row.platform).success) {
      if (!row.account || row.account.intent === "reconnect" && (!row.expected || row.account.connectionId !== row.expected.incarnation)
        || row.account.intent === "add" && row.expected !== null || row.completed && row.account.connectionId !== row.completed.incarnation) throw new Error("invalid_social_account");
      const occupied = value.connections.find(connection => connection.connection.incarnation === row.account!.connectionId);
      if (occupied && (occupied.tenantId !== row.tenantId || occupied.connection.platform !== row.platform)) throw new Error("invalid_social_account");
      if (["pending", "consumed", "selecting"].includes(row.phase) && row.account.intent === "add") count(row.tenantId, row.platform, row.account.connectionId);
    }
    attempts.add(row.attemptId); states.add(row.stateDigest);
  }
  if (value.migration?.phase === "prepared" && (!value.migration.source || value.migration.completedAt !== null) || value.migration?.phase === "complete" && value.migration.completedAt === null) throw new Error("invalid_social_document");
}
