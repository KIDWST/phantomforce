/** Test-only startup seeding/verifying under a named temporary subtree. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import { legacySocialPrivateRoots, LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";
import { legacySocialGatePath } from "../src/connectors/legacy-social-gate.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { computeSocialAppSnapshotDigest, migrateLegacySocialAccountsDocument, type LegacySocialDocument } from "../src/connectors/legacy-social-schema.js";
import { readLegacySocialStartupPlan, runLegacySocialStartupOperation } from "../src/connectors/legacy-social-startup.js";
const master = "fixture-only-social-accounts-startup-master-not-production-" + "k".repeat(32), id = (text: string) => createHash("sha256").update(text).digest("base64url");
const environment = (base: string) => ({ PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(base, "private"), PHANTOMFORCE_SOCIAL_DATA_DIR: join(base, "old"), PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: master });
function safe(base: string) { assert.ok(resolve(base).startsWith(resolve(tmpdir()) + sep + "pf-social-accounts-startup-")); }
function original(): LegacySocialDocument {
  const at = "2026-12-02T18:00:00.000Z", createdAt = Date.parse(at), tenantId = "fixture-private-brand", platform = "tiktok" as const, fields = { platform, protocol: "fixture-tiktok", clientId: "fixture-original-app", clientSecret: "fixture-original-secret", redirectUri: "https://app.example.test/callback", scopes: ["original.scope"] }, appDigest = computeSocialAppSnapshotDigest(fields);
  return { version: 2, storeId: LEGACY_SOCIAL_STORE_ID, revision: 9, connections: [{ tenantId, connection: { platform, provider: "Original TikTok", incarnation: id("original-incarnation"), revision: 41, connectedAt: at, updatedAt: at, issuerState: "legacy_unverified", appDigest: null, protocol: null, authorizationAttemptId: null, accessToken: "fixture-original-token", refreshToken: "fixture-original-refresh" } }],
    attempts: [{ attemptId: id("original-attempt"), version: 1, platform, tenantId, actorId: "original-actor", sessionHash: "a".repeat(64), stateDigest: "b".repeat(64), createdAt, expiresAt: createdAt + 20 * 60000, phase: "consumed", app: { ...fields, configurationDigest: appDigest }, appDigest, codeVerifier: "original-pkce", expected: null, completed: null, selection: null }], migration: null };
}
function seal(value: LegacySocialDocument) {
  const keyId = "social-v1", iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", createHash("sha256").update("phantomforce.legacy-social.custody.key.v2\0").update(master).digest(), iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.legacy-social.custody.v2", 2, LEGACY_SOCIAL_STORE_ID, value.revision, keyId]))); const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return JSON.stringify({ version: 2, purpose: "phantomforce.legacy-social.custody.v2", storeId: LEGACY_SOCIAL_STORE_ID, revision: value.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: bytes.toString("base64") });
}
async function seed(base: string, mode: string) {
  safe(base); const roots = legacySocialPrivateRoots(environment(base)); await mkdir(roots.base, { recursive: true }); const before = original();
  await writeFile(roots.store, seal(mode === "v3" ? migrateLegacySocialAccountsDocument(before) : before));
  if (mode === "exact-pending") { const next = migrateLegacySocialAccountsDocument(before); next.revision++; await writeFile(roots.store + ".pending", seal(next)); await writeFile(legacySocialGatePath(roots.base, LEGACY_SOCIAL_STORE_ID), ""); }
  else if (mode === "ordinary-pending") { const next = structuredClone(before); next.revision++; next.attempts[0].phase = "cancelled"; next.attempts[0].app = null; next.attempts[0].codeVerifier = null; await writeFile(roots.store + ".pending", seal(next)); }
  else if (mode === "corrupt-pending") await writeFile(roots.store + ".pending", "invalid-private-ciphertext");
  else if (mode !== "legacy" && mode !== "v3") throw Error("fixture_mode");
}
async function verify(base: string) {
  safe(base); const roots = legacySocialPrivateRoots(environment(base)), storage = createLegacySocialStorage({ path: roots.store, secret: master, keyId: "social-v1" }), actual = storage.read()!, before = original();
  assert.equal(actual.version, 3); const expected = migrateLegacySocialAccountsDocument(before); expected.revision = actual.revision; assert.deepEqual(actual, expected);
  assert.deepEqual((await readdir(roots.base)).sort(), [roots.store.split(/[\\/]/).at(-1)]); return true;
}
if (process.argv[2] === "--seed") { await seed(process.argv[3], process.argv[4]); console.log("fixture seeded"); }
else if (process.argv[2] === "--verify") { await verify(process.argv[3]); console.log("fixture verified"); }
else {
  const base = await mkdtemp(join(tmpdir(), "pf-social-accounts-startup-")); let checks = 0;
  try {
    // Execute the real startup-operation body while holding discovery. Caller
    // mutation must not widen a resume lease or redirect its roots/key/plan.
    const source = await readFile(new URL("../src/connectors/legacy-social-startup.ts", import.meta.url), "utf8"), start = source.indexOf("export async function runLegacySocialStartupOperation("); assert.ok(start > 0);
    const code = transpileModule(source.slice(start).replace(/^export /, "") + "\nglobalThis.testOperation = runLegacySocialStartupOperation;", { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.None } }).outputText;
    const digest = (value: string) => createHash("sha256").update(value).digest("hex"), planDigest = (value: unknown) => digest(JSON.stringify(value)), token = Object.freeze({ synthetic: true }), root = resolve("."), originalEnv = { PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(base, "held-original") };
    const head = { version: 2 }, pending = { version: 3 }, headMeta = { sha256: "a".repeat(64), byteLength: 100 }, pendingMeta = { sha256: "b".repeat(64), byteLength: 120 };
    const expectedPlan = { version: 1, complete: false, encryptionReady: true, reason: "SOCIAL_STARTUP_RECOVERY_REQUIRED", remainingLocks: 1, roots: { base: originalEnv.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR, sourceRoot: join(base, "old") }, manifest: [{ kind: "legacy-social-pending" }], bootstrapEligible: false, migration: "none", accountsMigration: "resume_required", custodyDigest: digest(JSON.stringify([headMeta, pendingMeta])) };
    let release!: () => void, entered = false, reads = 0, migrated = 0, guards = 0, capturedPlan: unknown; const held = new Promise<void>(done => { release = done; });
    const context: Record<string, unknown> = {
      resolve, structuredClone, LEGACY_SOCIAL_STORE_ID, socialDigest: digest,
      legacySocialPlanDigest: (value: unknown) => { if (!capturedPlan) capturedPlan = value; return planDigest(value); },
      assertLegacySocialStartupLease: (lease: unknown, expected: { operation: string; repoRoot: string; planDigest: string }) => { assert.equal(lease, token); assert.equal(expected.operation, "accounts-resume"); assert.equal(expected.repoRoot, root); assert.equal(expected.planDigest, planDigest(expectedPlan)); guards++; },
      readLegacySocialStartupPlan: async (env: unknown) => { assert.deepEqual(JSON.parse(JSON.stringify(env)), originalEnv); reads++; if (reads === 1) { entered = true; await held; return structuredClone(expectedPlan); } return { ...expectedPlan, complete: true, accountsMigration: "complete" }; },
      loadLegacySocialEncryption: async (env: unknown) => { assert.deepEqual(JSON.parse(JSON.stringify(env)), originalEnv); return { ready: true, secret: "held-original-key", keyId: "held-original-id" }; },
      legacySocialPrivateRoots: (env: unknown) => { assert.deepEqual(JSON.parse(JSON.stringify(env)), originalEnv); return { base: originalEnv.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR, store: join(originalEnv.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR, "store.json") }; },
      withLegacySocialGate: async (scope: { root: string }, callback: (gate: unknown) => Promise<void>) => { assert.equal(scope.root, originalEnv.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR); await callback({ opaque: true }); },
      createLegacySocialStorage: (options: { secret: string; keyId: string }) => { assert.equal(options.secret, "held-original-key"); assert.equal(options.keyId, "held-original-id"); return {
        read: () => head, pending: () => pending, metadata: (value: unknown) => value === head ? headMeta : pendingMeta,
        migrateAccounts: async (_gate: unknown, value: unknown, admit: () => Promise<void>, options: { resumeOnly: boolean }) => { assert.equal(value, head); assert.equal(options.resumeOnly, true); await admit(); migrated++; },
      }; },
      applyLegacySocialMigration: () => { throw Error("A resume lease cannot execute another migration domain"); },
    };
    runInNewContext(code, context); const callerPlan = structuredClone(expectedPlan), callerEnv = { ...originalEnv }, input = { env: callerEnv, repoRoot: root, operation: "accounts-resume", lease: token as unknown, plan: callerPlan };
    const work = (context.testOperation as (input: unknown) => Promise<{ complete: boolean }>)(input); assert.ok(entered); checks++;
    input.operation = "accounts-migrate"; input.repoRoot = join(base, "foreign-repo"); callerEnv.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR = join(base, "foreign-root"); input.env = { ...callerEnv }; callerPlan.custodyDigest = "0".repeat(64); input.plan = { ...callerPlan }; input.lease = { forged: true };
    release(); assert.equal((await work).complete, true); checks++; assert.equal(migrated, 1); checks++; assert.ok(guards >= 6); checks++; assert.deepEqual(capturedPlan, expectedPlan); checks++;
    for (const mode of ["legacy", "v3", "exact-pending", "ordinary-pending", "corrupt-pending"]) {
      const location = join(base, mode); await seed(location, mode); const roots = legacySocialPrivateRoots(environment(location)), bytes = await readFile(roots.store), plan = await readLegacySocialStartupPlan(environment(location));
      if (mode === "corrupt-pending") assert.equal(plan.complete, false);
      else { assert.equal(plan.accountsMigration, mode === "v3" ? "complete" : mode === "exact-pending" ? "resume_required" : "required"); assert.equal(plan.complete, mode === "v3"); }
      checks++; await assert.rejects(runLegacySocialStartupOperation({ env: environment(location), repoRoot: resolve("."), operation: "accounts-migrate", lease: {} as never, plan })); checks++;
      assert.ok((await readFile(roots.store)).equals(bytes)); checks++;
    }
    console.log(`Social accounts startup: ${checks} synthetic plan/forged-authority checks passed.`);
  } finally { assert.ok(resolve(base).startsWith(resolve(tmpdir()) + sep)); await rm(base, { recursive: true, force: true }); }
}
