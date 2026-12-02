/** Private startup child. Stdout contains sanitized counts and a digest only. */
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { readPinnedSocialBytes } from "../src/connectors/legacy-social-storage.js";
import { acquireLegacySocialStartupLease, closeLegacySocialStartupLease } from "../src/connectors/legacy-social-startup-lease.js";
import { gmailMigrationPlanDigest, readGmailMigrationPlan, runGmailMigrationOperation, type GmailMigrationOperation } from "../src/connectors/native-gmail-migration.js";
async function privateInput(): Promise<unknown> {
  return new Promise((done, reject) => {
    let value = ""; const timer = setTimeout(() => reject(Error("input_timeout")), 5000); process.stdin.setEncoding("utf8");
    process.stdin.on("data", part => { value += part; if (Buffer.byteLength(value) > 8192) { clearTimeout(timer); reject(Error("input_bound")); } });
    process.stdin.on("end", () => { clearTimeout(timer); try { done(JSON.parse(value)); } catch { reject(Error("input_invalid")); } });
    process.stdin.on("error", reject);
  });
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length < 3 || args.length > 4 || args[0] !== "--env-file" || !isAbsolute(args[1] || "") || args[2] !== "--quiescent") throw Error("arguments");
  const modes: Record<string, GmailMigrationOperation> = { "--resume-migration": "gmail-resume", "--migrate-legacy": "gmail-migrate" }, operation = args[3] ? modes[args[3]] : undefined;
  if (args[3] && !operation) throw Error("arguments");
  const bytes = readPinnedSocialBytes(resolve(args[1]), 1024 * 1024); if (!bytes) throw Error("environment");
  let env: Record<string, string | undefined>; try { env = { ...process.env, ...parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)), PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "false" }; } finally { bytes.fill(0); }
  const plan = await readGmailMigrationPlan(env); if (!operation) { console.log(JSON.stringify(plan)); return; }
  if (!plan.complete) throw Error("plan");
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url))), lease = await acquireLegacySocialStartupLease(await privateInput(), { repoRoot, operation, planDigest: gmailMigrationPlanDigest(plan) });
  try { const result = await runGmailMigrationOperation({ env, repoRoot, operation, lease, plan }); console.log(JSON.stringify(result)); if (!result.complete) process.exitCode = 1; }
  finally { closeLegacySocialStartupLease(lease); }
}
main().catch(() => { console.log(JSON.stringify({ version: 1, complete: false, reason: "GMAIL_MIGRATION_REVIEW", journals: 0, legacyJournals: 0, resumablePending: 0, ordinaryPending: 0, remainingLocks: 0, fingerprint: "0".repeat(64) })); process.exitCode = 1; });
