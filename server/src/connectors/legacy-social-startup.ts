/** Read-only inventory is not a lease. Unknown files and uncertain imports are
 * preserved; only a live inherited startup capability can prepare/finalize. */
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, basename, resolve } from "node:path";
import { z } from "zod";
import { legacySocialPrivateRoots, assertLegacySocialPrivateDirectorySync, LEGACY_SOCIAL_STORE_ID } from "./legacy-social-paths.js";
import { legacySocialGatePath, withLegacySocialGate } from "./legacy-social-gate.js";
import { loadLegacySocialEncryption, type LegacySocialEncryption } from "./legacy-social-encryption.js";
import { createLegacySocialStorage, readPinnedSocialBytes, socialDigest } from "./legacy-social-storage.js";
import { legacySocialSourceSnapshot, parseLegacySocialImport, applyLegacySocialMigration } from "./legacy-social-migration.js";
import { assertLegacySocialStartupLease, type LegacySocialStartupLease, type LegacySocialMaintenanceOperation } from "./legacy-social-startup-lease.js";

export type LegacySocialStartupEntry = { root: string; lockPath: string; kind: "legacy-social-gate" | "legacy-social-master" | "legacy-social-migration" } | { root: string; lockPath: string; kind: "legacy-social-pending" | "legacy-social-source"; sha256: string; byteLength: number };
export type LegacySocialStartupPlan = { version: 1; complete: boolean; encryptionReady: boolean; reason: string; remainingLocks: number; roots: { base: string; sourceRoot: string }; manifest: LegacySocialStartupEntry[]; bootstrapEligible: boolean; migration: "none" | "required" | "prepared" | "finalize_required" | "complete";
  accountsMigration: "none" | "required" | "resume_required" | "complete"; custodyDigest: string };
function baseFiles(base: string) { assertLegacySocialPrivateDirectorySync(base); try { const names = readdirSync(base); if (names.length > 16) throw new Error(); return names.sort(); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } }
function marker(path: string, purpose: string) {
  const stat = lstatSync(path); if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === 0 && (process.platform === "win32" ? realpathSync(path).toLowerCase() === path.toLowerCase() : realpathSync(path) === path)) return;
  const bytes = readPinnedSocialBytes(path, 2048); if (!bytes) throw new Error(); z.object({ version: z.literal(1), purpose: z.literal(purpose), pid: z.number().int().positive(), nonce: z.string().uuid() }).strict().parse(JSON.parse(bytes.toString("utf8")));
}
export async function readLegacySocialStartupPlan(source: Record<string, string | undefined>, options: { encryption?: LegacySocialEncryption } = {}): Promise<LegacySocialStartupPlan> {
  const env = { ...source }, roots = legacySocialPrivateRoots(env), rootScope = { base: roots.base, sourceRoot: dirname(roots.legacy) };
  const denied = (reason = "SOCIAL_STARTUP_INCOMPLETE"): LegacySocialStartupPlan => ({ version: 1, complete: false, encryptionReady: false, reason, remainingLocks: 0, roots: rootScope, manifest: [], bootstrapEligible: false, migration: "none", accountsMigration: "none", custodyDigest: "0".repeat(64) });
  try {
    const names = baseFiles(roots.base), gate = legacySocialGatePath(roots.base, LEGACY_SOCIAL_STORE_ID), allowed = [basename(roots.key), basename(roots.store), basename(roots.store) + ".pending", basename(roots.bootstrapLock), basename(roots.migrationLock), basename(gate)];
    if (names.some(name => !allowed.includes(name))) return denied("SOCIAL_STARTUP_UNKNOWN_FILE");
    const sourceSnapshot = legacySocialSourceSnapshot(roots.legacy); if (sourceSnapshot) parseLegacySocialImport(sourceSnapshot.bytes, sourceSnapshot.path, 0);
    const manifest: LegacySocialStartupEntry[] = [];
    for (const [path, kind, purpose] of [[roots.bootstrapLock, "legacy-social-master", "legacy-social-key-bootstrap"], [roots.migrationLock, "legacy-social-migration", "legacy-social-migration"]] as const) if (names.includes(basename(path))) { marker(path, purpose); manifest.push({ root: roots.base, lockPath: path, kind }); }
    if (names.includes(basename(gate))) { const stat = lstatSync(gate); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== 0) return denied(); manifest.push({ root: roots.base, lockPath: gate, kind: "legacy-social-gate" }); }
    const encryption = options.encryption || await loadLegacySocialEncryption(env, { bootstrap: false });
    if (!encryption.ready) { if (names.includes(basename(roots.store)) || names.includes(basename(roots.store) + ".pending")) return denied("SOCIAL_ORIGINAL_KEY_REQUIRED"); return { version: 1, complete: false, encryptionReady: false, reason: manifest.length ? "SOCIAL_STARTUP_RECOVERY_REQUIRED" : "SOCIAL_KEY_REQUIRED", remainingLocks: manifest.length, roots: rootScope, manifest, bootstrapEligible: names.length === 0, migration: sourceSnapshot ? "required" : "none", accountsMigration: "none", custodyDigest: socialDigest("null") }; }
    const storage = createLegacySocialStorage({ path: roots.store, secret: encryption.secret, keyId: encryption.keyId }), document = storage.read(), pending = storage.pending(document);
    if (pending) { const metadata = storage.metadata(pending)!; manifest.push({ root: roots.base, lockPath: roots.store + ".pending", kind: "legacy-social-pending", ...metadata }); }
    const accountsMigration = storage.accountsMigration(document), custodyDigest = socialDigest(JSON.stringify([document ? storage.metadata(document) : null, pending ? storage.metadata(pending) : null]));
    let migration: LegacySocialStartupPlan["migration"] = sourceSnapshot ? "required" : "none";
    if (document?.migration?.phase === "prepared") {
      const receipt = document.migration.source; if (!receipt || receipt.path !== roots.legacy) return denied("SOCIAL_MIGRATION_CONFLICT");
      if (sourceSnapshot) { if (sourceSnapshot.sha256 !== receipt.sha256 || sourceSnapshot.byteLength !== receipt.byteLength) return denied("SOCIAL_MIGRATION_CONFLICT"); manifest.push({ root: dirname(roots.legacy), lockPath: roots.legacy, kind: "legacy-social-source", sha256: receipt.sha256, byteLength: receipt.byteLength }); migration = "prepared"; }
      else migration = "finalize_required";
    } else if (document) { if (sourceSnapshot) return denied("SOCIAL_MIGRATION_CONFLICT"); migration = document.migration ? "complete" : "none"; }
    if (JSON.stringify(baseFiles(roots.base)) !== JSON.stringify(names)) return denied(); const finalSource = legacySocialSourceSnapshot(roots.legacy);
    if (finalSource?.sha256 !== sourceSnapshot?.sha256 || finalSource?.byteLength !== sourceSnapshot?.byteLength) return denied();
    const complete = manifest.length === 0 && !sourceSnapshot && migration !== "finalize_required" && accountsMigration !== "required";
    return { version: 1, complete, encryptionReady: true, reason: complete ? "SOCIAL_STARTUP_READY" : manifest.length ? "SOCIAL_STARTUP_RECOVERY_REQUIRED" : migration === "finalize_required" ? "SOCIAL_MIGRATION_FINALIZE_REQUIRED" : sourceSnapshot ? "SOCIAL_MIGRATION_REQUIRED" : "SOCIAL_ACCOUNTS_MIGRATION_REQUIRED", remainingLocks: manifest.length, roots: rootScope, manifest, bootstrapEligible: false, migration, accountsMigration, custodyDigest };
  } catch { return denied(); }
}
export function legacySocialPlanDigest(plan: LegacySocialStartupPlan) { return socialDigest(JSON.stringify(plan)); }
export async function runLegacySocialStartupOperation(input: { env: Record<string, string | undefined>; repoRoot: string; operation: LegacySocialMaintenanceOperation; lease: LegacySocialStartupLease; plan: LegacySocialStartupPlan }) {
  const operation = input.operation;
  if (!["bootstrap", "prepare", "finalize", "accounts-resume", "accounts-migrate"].includes(operation)) throw new Error("SOCIAL_STARTUP_OPERATION");
  const env = Object.freeze({ ...input.env }), repoRoot = resolve(input.repoRoot), plan = structuredClone(input.plan), lease = input.lease;
  const check = () => assertLegacySocialStartupLease(lease, { operation, repoRoot, planDigest: legacySocialPlanDigest(plan) });
  check(); const fresh = await readLegacySocialStartupPlan(env); if (legacySocialPlanDigest(fresh) !== legacySocialPlanDigest(plan)) throw new Error("SOCIAL_STARTUP_CHANGED"); check();
  if (operation === "bootstrap") { if (!fresh.bootstrapEligible || fresh.remainingLocks !== 0) throw new Error("SOCIAL_STARTUP_NOT_EMPTY"); await loadLegacySocialEncryption(env, { bootstrap: true, startup: { lease, repoRoot } }); check(); }
  else if (operation === "accounts-resume" || operation === "accounts-migrate") {
    if (!fresh.encryptionReady || !["none", "complete"].includes(fresh.migration)
      || (operation === "accounts-resume" ? fresh.accountsMigration !== "resume_required" || fresh.manifest.some(entry => entry.kind !== "legacy-social-pending") : fresh.accountsMigration !== "required" || fresh.remainingLocks !== 0)) throw new Error("SOCIAL_STARTUP_CHANGED");
    const encryption = await loadLegacySocialEncryption(env, { bootstrap: false }); check(); if (!encryption.ready) throw new Error("SOCIAL_ORIGINAL_KEY_REQUIRED");
    const roots = legacySocialPrivateRoots(env), storage = createLegacySocialStorage({ path: roots.store, secret: encryption.secret, keyId: encryption.keyId });
    await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
      check(); const current = storage.read(), staged = storage.pending(current);
      if (socialDigest(JSON.stringify([current ? storage.metadata(current) : null, staged ? storage.metadata(staged) : null])) !== plan.custodyDigest) throw new Error("SOCIAL_STARTUP_CHANGED");
      await storage.migrateAccounts(gate, current, async () => { check(); }, { resumeOnly: operation === "accounts-resume" }); check();
    });
  } else { const encryption = await loadLegacySocialEncryption(env, { bootstrap: false }); check(); await applyLegacySocialMigration({ env, encryption, repoRoot, operation, lease }); check(); }
  const result = await readLegacySocialStartupPlan(env); check(); return result;
}
