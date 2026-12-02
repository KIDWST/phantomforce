/** Startup-only coordination migration. No provider, token or cache operations. */
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { nativeGooglePrivateRoots } from "./native-gmail-paths.js";
import { loadNativeGoogleEncryption } from "./native-gmail-encryption.js";
import { createNativeGmailSlotStore } from "./native-gmail-store.js";
import { readNativeGoogleStartupPlan } from "./native-google-startup.js";
import { assertLegacySocialStartupLease, type LegacySocialStartupLease } from "./legacy-social-startup-lease.js";

export type GmailMigrationOperation = "gmail-resume" | "gmail-migrate";
export type GmailMigrationPlan = { version: 1; complete: boolean; reason: string; journals: number; legacyJournals: number;
  resumablePending: number; ordinaryPending: number; remainingLocks: number; fingerprint: string };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const gmailMigrationPlanDigest = (plan: GmailMigrationPlan) => hash(plan);
const failed = (): GmailMigrationPlan => ({ version: 1, complete: false, reason: "GMAIL_MIGRATION_REVIEW", journals: 0, legacyJournals: 0,
  resumablePending: 0, ordinaryPending: 0, remainingLocks: 0, fingerprint: "0".repeat(64) });
async function inspect(source: Record<string, string | undefined>) {
  const env = { ...source }, globalPlan = await readNativeGoogleStartupPlan(env, { quiescent: true });
  if (!globalPlan.complete) throw Error("startup_review");
  let locks = 0;
  for (const entry of globalPlan.manifest.filter(entry => !entry.kind.endsWith("-pending"))) {
    try { await lstat(entry.lockPath); locks++; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  const encryption = await loadNativeGoogleEncryption(env, { bootstrap: false });
  const rows: Array<{ tenantId: string; revision: number; legacy: boolean; pending: "none" | "migration" | "ordinary"; fingerprint: string }> = [];
  if (encryption.ready) {
    env.PHANTOMFORCE_OAUTH_VAULT_SECRET = encryption.secret; env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = encryption.keyId;
    const store = createNativeGmailSlotStore({ root: nativeGooglePrivateRoots(env).attempts, env }); let cursor: string | undefined, visited = 0;
    try {
      do {
        const batch = await store.scanDocuments({ limit: 20, ...(cursor ? { cursor } : {}) }); visited += batch.visited;
        if (batch.unavailable || visited > 2048) throw Error("scan_review");
        for (const document of batch.items) {
          if (rows.length >= 512) throw Error("scan_capacity");
          rows.push({ tenantId: document.tenantId, ...await store.inspectLegacyMigration(document.tenantId, { quiescent: true }) });
        }
        cursor = batch.nextCursor || undefined;
      } while (cursor);
    } finally { await store.close(); }
  }
  rows.sort((a, b) => a.tenantId.localeCompare(b.tenantId));
  const resumable = rows.filter(row => row.pending === "migration").length;
  const plan: GmailMigrationPlan = { version: 1, complete: true, reason: "GMAIL_MIGRATION_INSPECTED", journals: rows.length,
    legacyJournals: rows.filter(row => row.legacy).length, resumablePending: resumable,
    ordinaryPending: globalPlan.manifest.filter(entry => entry.kind === "slot-pending").length - resumable,
    remainingLocks: locks, fingerprint: hash([globalPlan, rows.map(row => row.fingerprint)]) };
  return { plan, env, rows, globalPlan };
}
export async function readGmailMigrationPlan(source: Record<string, string | undefined>): Promise<GmailMigrationPlan> {
  try { return (await inspect(source)).plan; } catch { return failed(); }
}
export async function runGmailMigrationOperation(input: { env: Record<string, string | undefined>; repoRoot: string;
  operation: GmailMigrationOperation; lease: LegacySocialStartupLease; plan: GmailMigrationPlan }): Promise<GmailMigrationPlan> {
  try {
    // Capture every caller-owned input before yielding. The authenticated
    // operation and its scope cannot widen while filesystem discovery awaits.
    const operation = input.operation;
    if (operation !== "gmail-resume" && operation !== "gmail-migrate") throw Error("operation");
    const env = Object.freeze({ ...input.env }), plan = structuredClone(input.plan), repoRoot = resolve(input.repoRoot), lease = input.lease;
    const expected = Object.freeze({ operation, repoRoot, planDigest: gmailMigrationPlanDigest(plan) });
    const assert = () => assertLegacySocialStartupLease(lease, expected); assert();
    const current = await inspect(env); assert();
    if (!current.plan.complete || gmailMigrationPlanDigest(current.plan) !== expected.planDigest || current.plan.remainingLocks !== 0
      || operation === "gmail-migrate" && current.globalPlan.remainingLocks !== 0) throw Error("plan_changed");
    const store = createNativeGmailSlotStore({ root: nativeGooglePrivateRoots(current.env).attempts, env: current.env });
    try {
      for (const row of current.rows) {
        if (operation === "gmail-resume" ? row.pending !== "migration" : !row.legacy) continue;
        assert(); const latest = await store.inspectLegacyMigration(row.tenantId, { quiescent: true }); assert();
        if (latest.fingerprint !== row.fingerprint || latest.revision !== row.revision) throw Error("journal_changed");
        await store.migrateLegacy(row.tenantId, { expectedRevision: row.revision, quiescent: true }, assert); assert();
      }
    } finally { await store.close(); }
    const result = await readGmailMigrationPlan(env); assert(); return result;
  } catch { return failed(); }
}
