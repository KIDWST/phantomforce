/** Controlled, lossless installed-grant import. Never returns credentials or
 * deletes source files; the startup helper owns exact-handle source retirement. */
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { z } from "zod";
import { parseStrictSocialJson } from "./legacy-social-json.js";
import { assertLegacySocialPrivateDirectory, legacySocialPrivateRoots, LEGACY_SOCIAL_STORE_ID } from "./legacy-social-paths.js";
import { withLegacySocialGate } from "./legacy-social-gate.js";
import { createLegacySocialStorage, readPinnedSocialBytes, socialDigest, socialFail } from "./legacy-social-storage.js";
import { assertLegacySocialStartupLease, type LegacySocialStartupLease } from "./legacy-social-startup-lease.js";
import { LegacyConnectionInputSchema, LegacySocialDocumentSchema, SocialAssetPageSchema, SocialPlatformSchema, SocialTenantSchema, validateLegacySocialDocument, type LegacySocialDocument, type StoredConnection } from "./legacy-social-schema.js";
import type { LegacySocialEncryption } from "./legacy-social-encryption.js";

const v1connection = LegacyConnectionInputSchema.extend({ platform: SocialPlatformSchema, connectedAt: z.string().datetime(), updatedAt: z.string().datetime() }).strict();
const platforms = z.record(z.string(), v1connection).refine(rows => Object.entries(rows).every(([key, value]) => SocialPlatformSchema.safeParse(key).success && key === value.platform));
const bucket = z.object({ connections: platforms }).strict();
const versions = z.record(z.string(), z.record(z.string(), z.number().int().nonnegative().safe())).refine(value => Object.entries(value).every(([key, rows]) => SocialTenantSchema.safeParse(key).success && Object.keys(rows).every(key => SocialPlatformSchema.safeParse(key).success)));
const pending = z.object({ platform: SocialPlatformSchema, createdAt: z.string().datetime(), codeVerifier: z.string().max(1024).optional(), workspaceKey: SocialTenantSchema.optional(), redirectUri: z.string().url().max(4096).optional(), authorizationVersion: z.number().int().positive().safe().optional() }).strict();
const selection = z.object({ platform: z.enum(["facebook", "instagram"]), workspaceKey: SocialTenantSchema, authorizationVersion: z.number().int().positive().safe(), expiresAt: z.string().datetime(), pages: z.array(SocialAssetPageSchema).max(100), scopes: z.array(z.string().max(2048)).max(100), tokenExpiresAt: z.string().datetime().optional() }).strict();
const active = z.record(z.string(), z.record(z.string(), z.object({ version: z.number().int().positive().safe(), expiresAt: z.string().datetime() }).strict())).refine(value => Object.entries(value).every(([key, rows]) => SocialTenantSchema.safeParse(key).success && Object.keys(rows).every(key => SocialPlatformSchema.safeParse(key).success)));
const legacy = z.object({ version: z.literal(1), connections: platforms, pendingStates: z.record(z.string(), pending), workspaces: z.record(z.string(), bucket).optional(), assetSelections: z.record(z.string(), selection).optional(), authorizationVersions: versions.optional(), activeAuthorizations: active.optional() }).strict();
export function parseLegacySocialImport(bytes: Uint8Array, sourcePath: string, at: number): LegacySocialDocument {
  let old: z.infer<typeof legacy>; try { old = legacy.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes))); } catch { return socialFail("SOCIAL_LEGACY_CORRUPT"); }
  const connections: LegacySocialDocument["connections"] = [];
  const append = (tenantId: string, rows: z.infer<typeof platforms>) => { SocialTenantSchema.parse(tenantId); for (const connection of Object.values(rows)) {
    if (connections.length >= 2000 || connections.some(row => row.tenantId === tenantId && row.connection.platform === connection.platform)) return socialFail("SOCIAL_LEGACY_AMBIGUOUS");
    const value: StoredConnection = { ...structuredClone(connection), incarnation: randomBytes(32).toString("base64url"), revision: 1, issuerState: "legacy_unverified", appDigest: null, protocol: null, authorizationAttemptId: null }; connections.push({ tenantId, connection: value });
  } };
  append("phantomforce-owner", old.connections); for (const [tenantId, value] of Object.entries(old.workspaces || {})) append(tenantId, value.connections);
  const document = LegacySocialDocumentSchema.parse({ version: 2, storeId: LEGACY_SOCIAL_STORE_ID, revision: 0, connections, attempts: [], migration: { phase: "prepared", migrationId: randomBytes(32).toString("base64url"), preparedAt: at, completedAt: null, source: { path: sourcePath, sha256: socialDigest(bytes), byteLength: bytes.length }, retiredAttempts: Object.keys(old.pendingStates).length + Object.keys(old.assetSelections || {}).length + Object.values(old.activeAuthorizations || {}).reduce((sum, row) => sum + Object.keys(row).length, 0) } });
  validateLegacySocialDocument(document); return document;
}
export function legacySocialSourceSnapshot(path: string) {
  let names: string[]; try { names = readdirSync(dirname(path)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (names.length > 100000 || names.some(name => name.startsWith("social-connections.json.") && name !== "social-connections.json")) return socialFail("SOCIAL_LEGACY_UNKNOWN_COPY");
  const bytes = readPinnedSocialBytes(path); if (!bytes) return null; return { bytes, path, sha256: socialDigest(bytes), byteLength: bytes.length };
}
export async function applyLegacySocialMigration(input: { env: Record<string, string | undefined>; encryption: LegacySocialEncryption; repoRoot: string; operation: "prepare" | "finalize"; lease: LegacySocialStartupLease; now?: () => number }) {
  const operation = input.operation; if (operation !== "prepare" && operation !== "finalize") return socialFail("SOCIAL_MIGRATION_CONFLICT");
  const env = Object.freeze({ ...input.env }), encryption = Object.freeze({ ...input.encryption }), repoRoot = resolve(input.repoRoot), lease = input.lease, now = input.now || Date.now;
  if (!encryption.ready) return socialFail("SOCIAL_KEY_REQUIRED"); const roots = legacySocialPrivateRoots(env);
  const storage = createLegacySocialStorage({ path: roots.store, secret: encryption.secret, keyId: encryption.keyId });
  const admit = async () => assertLegacySocialStartupLease(lease, { operation: operation, repoRoot: repoRoot });
  await admit(); await assertLegacySocialPrivateDirectory(roots.base); await mkdir(roots.base, { recursive: true, mode: 0o700 }); await assertLegacySocialPrivateDirectory(roots.base); await admit(); const marker = Buffer.from(JSON.stringify({ version: 1, purpose: "legacy-social-migration", pid: process.pid, nonce: randomUUID() }));
  let lock; try { lock = await open(roots.migrationLock, "wx+", 0o600); } catch { return socialFail("SOCIAL_MIGRATION_BUSY"); }
  const identity = await lock.stat();
  try { await lock.writeFile(marker); await lock.sync(); await admit();
    return await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
      const current = storage.read(); if (storage.pending(current)) return socialFail("SOCIAL_RECOVERY_REQUIRED"); const source = legacySocialSourceSnapshot(roots.legacy);
      if (operation === "prepare") {
        if (current || !source) return socialFail("SOCIAL_MIGRATION_CONFLICT"); const next = parseLegacySocialImport(source.bytes, roots.legacy, now());
        const saved = await storage.saveLegacyMigration(gate, null, next, async () => { await admit(); const fresh = legacySocialSourceSnapshot(roots.legacy); if (!fresh || fresh.sha256 !== source.sha256 || fresh.byteLength !== source.byteLength) return socialFail("SOCIAL_MIGRATION_CONFLICT"); });
        const checked = storage.read(); if (!checked || storage.metadata(checked)?.sha256 !== storage.metadata(saved)?.sha256) return socialFail(); return { prepared: true, migrationId: saved.migration!.migrationId, connections: saved.connections.length };
      }
      if (!current || current.migration?.phase !== "prepared" || source !== null) return socialFail("SOCIAL_MIGRATION_CONFLICT");
      const next = structuredClone(current); next.migration!.phase = "complete"; next.migration!.completedAt = now();
      await storage.saveLegacyMigration(gate, current, next, async () => { await admit(); if (legacySocialSourceSnapshot(roots.legacy) !== null) return socialFail("SOCIAL_MIGRATION_CONFLICT"); }); return { completed: true, migrationId: next.migration!.migrationId, connections: next.connections.length };
    });
  } finally { try { const stat = lstatSync(roots.migrationLock); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.dev !== identity.dev || stat.ino !== identity.ino || !readFileSync(roots.migrationLock).equals(marker)) return socialFail(); unlinkSync(roots.migrationLock); } finally { await lock.close(); } }
}
