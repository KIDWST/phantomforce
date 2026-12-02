/** Private launcher child. Stdout contains only the bounded sanitized plan. */
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { readPinnedSocialBytes } from "../src/connectors/legacy-social-storage.js";
import { legacySocialPlanDigest, readLegacySocialStartupPlan, runLegacySocialStartupOperation } from "../src/connectors/legacy-social-startup.js";
import { acquireLegacySocialStartupLease, closeLegacySocialStartupLease, type LegacySocialMaintenanceOperation } from "../src/connectors/legacy-social-startup-lease.js";

async function privateInput(): Promise<unknown> { return new Promise((done, reject) => { let value = ""; const timer = setTimeout(() => reject(new Error("private_input_timeout")), 5000); process.stdin.setEncoding("utf8"); process.stdin.on("data", part => { value += part; if (value.length > 8192) { clearTimeout(timer); reject(new Error("private_input_bound")); } }); process.stdin.on("end", () => { clearTimeout(timer); try { done(JSON.parse(value)); } catch { reject(new Error("private_input")); } }); process.stdin.on("error", reject); }); }
async function main() {
  const args = process.argv.slice(2); if (args.length < 3 || args.length > 4 || args[0] !== "--env-file" || !isAbsolute(args[1] || "") || args[2] !== "--quiescent") throw new Error("arguments");
  const modes: Record<string, LegacySocialMaintenanceOperation> = { "--bootstrap-key": "bootstrap", "--prepare-migration": "prepare", "--finalize-migration": "finalize", "--resume-accounts": "accounts-resume", "--migrate-accounts": "accounts-migrate" }, operation = args[3] ? modes[args[3]] : undefined; if (args[3] && !operation) throw new Error("arguments");
  const bytes = readPinnedSocialBytes(resolve(args[1]!), 1024 * 1024); if (!bytes) throw new Error("environment"); let env: Record<string, string | undefined>; try { env = { ...process.env, ...parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) }; } finally { bytes.fill(0); }
  const plan = await readLegacySocialStartupPlan(env); if (!operation) { console.log(JSON.stringify(plan)); return; }
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url))), lease = await acquireLegacySocialStartupLease(await privateInput(), { repoRoot, operation, planDigest: legacySocialPlanDigest(plan) });
  try { console.log(JSON.stringify(await runLegacySocialStartupOperation({ env, repoRoot, operation, lease, plan }))); } finally { closeLegacySocialStartupLease(lease); }
}
main().catch(() => { console.log(JSON.stringify({ version: 1, complete: false, encryptionReady: false, reason: "SOCIAL_STARTUP_CONFIGURATION", remainingLocks: 0, manifest: [], bootstrapEligible: false, migration: "none", accountsMigration: "none", custodyDigest: "0".repeat(64) })); process.exitCode = 1; });
