/** Isolated startup plans/seeds; never reads an operational private root. */
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { runInNewContext } from "node:vm";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";
import { createNativeGmailSlotStore, type NativeGmailDocument, type NativeGmailSlot } from "../src/connectors/native-gmail-store.js";
import { readGmailMigrationPlan, runGmailMigrationOperation } from "../src/connectors/native-gmail-migration.js";

const secret = "fixture-only-gmail-startup-master-not-production-01234567890123456789", keyId = "fixture-gmail-startup-key", tenantId = "fixture-private-startup-brand";
const hash = createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenantId])).digest("hex");
const environment = (base: string) => ({ LOCALAPPDATA: base, PHANTOMFORCE_GOOGLE_DATA_DIR: join(base, "native"), PHANTOMFORCE_OAUTH_VAULT_SECRET: secret,
  PHANTOMFORCE_OAUTH_VAULT_KEY_ID: keyId, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: "[]" });
const journalPath = (base: string) => join(base, "native", "attempts", `gslot_${hash}.json`);
function safeFixture(base: string) { assert.ok(resolve(base).startsWith(resolve(tmpdir()) + sep + "pf-gmail-startup-")); }
function seal(document: NativeGmailSlot | NativeGmailDocument) {
  const envelope = { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: document.revision, keyId,
    iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(secret).digest(), Buffer.from(envelope.iv, "base64"));
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", hash, document.revision, keyId])));
  envelope.ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64"); return JSON.stringify(envelope);
}
async function seed(base: string, mode: string) {
  safeFixture(base); const env = environment(base), root = join(env.PHANTOMFORCE_GOOGLE_DATA_DIR, "attempts"); await mkdir(root, { recursive: true });
  const legacy: NativeGmailSlot = { schemaVersion: 1, tenantId, revision: 9, version: 41, pendingVersion: 17, active: null, attempt: null, job: null };
  await writeFile(journalPath(base), seal(legacy)); const store = createNativeGmailSlotStore({ root, env });
  try {
    if (mode === "migration-pending") { const next = await store.readDocument(tenantId); next.revision++; await writeFile(journalPath(base) + ".pending", seal(next)); await writeFile(journalPath(base) + ".lock", ""); }
    else if (mode === "ordinary-pending") await writeFile(journalPath(base) + ".pending", seal({ ...legacy, revision: 10, version: 99 }));
    else if (mode === "corrupt-pending") await writeFile(journalPath(base) + ".pending", "invalid-private-ciphertext");
    else if (mode === "v2") await store.migrateLegacy(tenantId, { expectedRevision: 9, quiescent: true });
    else if (mode !== "legacy") throw Error("fixture_mode");
  } finally { await store.close(); }
}
async function verify(base: string) {
  safeFixture(base); const env = environment(base), store = createNativeGmailSlotStore({ root: join(env.PHANTOMFORCE_GOOGLE_DATA_DIR, "attempts"), env });
  try {
    const document = await store.readDocument(tenantId); assert.equal(document.records.length, 1); assert.equal(document.records[0].version, 41); assert.equal(document.records[0].pendingVersion, 17);
    await assert.rejects(store.read(tenantId)); assert.deepEqual((await readdir(join(env.PHANTOMFORCE_GOOGLE_DATA_DIR, "attempts"))).sort(), [`gslot_${hash}.json`]);
  } finally { await store.close(); }
}
if (process.argv[2] === "--seed") { await seed(process.argv[3], process.argv[4]); console.log("fixture seeded"); }
else if (process.argv[2] === "--verify") { await verify(process.argv[3]); console.log("fixture migration verified"); }
else {
  const base = await mkdtemp(join(tmpdir(), "pf-gmail-startup-")), originalFetch = globalThis.fetch; let checks = 0;
  const check = (condition: unknown, label: string) => { assert.ok(condition, label); checks++; };
  globalThis.fetch = (async () => { throw Error("No provider requests in startup fixtures"); }) as typeof fetch;
  try {
    // Execute the actual operation body with only authority/filesystem edges
    // replaced. Holding discovery reproduces mutation of caller-owned inputs
    // without requiring a real Windows lease or touching any private files.
    const migrationSource = await readFile(new URL("../src/connectors/native-gmail-migration.ts", import.meta.url), "utf8"), operationStart = migrationSource.indexOf("export async function runGmailMigrationOperation(");
    assert.ok(operationStart > 0);
    const operationCode = transpileModule(migrationSource.slice(operationStart).replace(/^export /, "") + "\nglobalThis.heldOperation = runGmailMigrationOperation;", { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.None } }).outputText;
    for (const replaceLease of [false, true]) {
      const originalEnv = { PHANTOMFORCE_GOOGLE_DATA_DIR: join(base, "held-original"), PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "held-original-key" }, originalRoot = resolve("."), token = Object.freeze({ synthetic: true });
      const originalPlan = { version: 1, complete: true, reason: "GMAIL_MIGRATION_INSPECTED", journals: 2, legacyJournals: 2, resumablePending: 1, ordinaryPending: 0, remainingLocks: 0, fingerprint: "a".repeat(64) };
      const planDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex"), expectedDigest = planDigest(originalPlan);
      let release!: () => void, entered = false, guardCount = 0, closed = false, capturedPlan: unknown;
      const held = new Promise<void>(done => { release = done; }), migrated: string[] = [], inspectedEnvironments: unknown[] = [], finalEnvironments: unknown[] = [];
      const rows = [{ tenantId: "held-resumable", revision: 9, legacy: true, pending: "migration", fingerprint: "r" }, { tenantId: "held-unrelated-legacy", revision: 11, legacy: true, pending: "none", fingerprint: "u" }];
      const context: Record<string, unknown> = {
        resolve, structuredClone,
        gmailMigrationPlanDigest: (value: unknown) => { if (!capturedPlan) capturedPlan = value; return planDigest(value); },
        assertLegacySocialStartupLease: (candidate: unknown, expected: { operation: string; repoRoot: string; planDigest: string }) => {
          assert.equal(candidate, token); assert.equal(expected.operation, "gmail-resume"); assert.equal(expected.repoRoot, originalRoot); assert.equal(expected.planDigest, expectedDigest); guardCount++;
        },
        inspect: async (env: unknown) => { inspectedEnvironments.push(env); entered = true; await held; return { plan: structuredClone(originalPlan), env, rows, globalPlan: { remainingLocks: 0 } }; },
        nativeGooglePrivateRoots: (env: unknown) => { assert.deepEqual(JSON.parse(JSON.stringify(env)), originalEnv); return { attempts: join(base, "held-original", "attempts") }; },
        createNativeGmailSlotStore: (options: { root: string; env: unknown }) => { assert.equal(options.root, join(base, "held-original", "attempts")); assert.deepEqual(JSON.parse(JSON.stringify(options.env)), originalEnv); return {
          inspectLegacyMigration: async (tenant: string) => rows.find(row => row.tenantId === tenant),
          migrateLegacy: async (tenant: string, fields: unknown, guard: () => void) => { guard(); migrated.push(tenant); }, close: async () => { closed = true; },
        }; },
        readGmailMigrationPlan: async (env: unknown) => { finalEnvironments.push(env); return { ...originalPlan, legacyJournals: 1, resumablePending: 0 }; },
        failed: () => ({ complete: false }),
      };
      runInNewContext(operationCode, context);
      const callerPlan = structuredClone(originalPlan), callerEnv = { ...originalEnv }, input = { env: callerEnv, repoRoot: originalRoot, operation: "gmail-resume", lease: token as unknown, plan: callerPlan };
      const work = (context.heldOperation as (input: unknown) => Promise<{ complete: boolean }>)(input);
      check(entered, "The actual operation is suspended in asynchronous discovery");
      input.operation = "gmail-migrate"; input.repoRoot = join(base, "held-foreign-repository");
      callerEnv.PHANTOMFORCE_GOOGLE_DATA_DIR = join(base, "held-foreign"); callerEnv.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = "held-foreign-key";
      input.env = { ...callerEnv }; callerPlan.fingerprint = "f".repeat(64); callerPlan.legacyJournals = 0; input.plan = { ...callerPlan };
      if (replaceLease) input.lease = { forged: true };
      release(); const result = await work;
      check(result.complete, "Caller mutation cannot replace captured authority or change the operation context");
      assert.deepEqual(migrated, ["held-resumable"]); checks++;
      check(!migrated.includes("held-unrelated-legacy"), "A resume lease never widens into migration of unrelated v1 mains");
      assert.deepEqual(JSON.parse(JSON.stringify(inspectedEnvironments)), [originalEnv]); assert.deepEqual(JSON.parse(JSON.stringify(finalEnvironments)), [originalEnv]); checks += 2;
      assert.deepEqual(capturedPlan, originalPlan); checks++;
      check(guardCount >= 6 && closed, "Captured operation/root/plan/lease remain bound through final publication and cleanup guards");
    }
    const fresh = await readGmailMigrationPlan(environment(base)); check(fresh.complete && fresh.journals === 0 && fresh.legacyJournals === 0, "Fresh roots need no migration or master key creation");
    assert.deepEqual(await readdir(base), []); checks++;
    for (const mode of ["legacy", "migration-pending", "ordinary-pending", "v2"] as const) {
      const location = join(base, mode); await seed(location, mode); const before = await readFile(journalPath(location)), plan = await readGmailMigrationPlan(environment(location));
      check(plan.complete && plan.journals === 1, "Actual authenticated journal is discoverable");
      check(plan.legacyJournals === (mode === "v2" ? 0 : 1), "Legacy count reflects on-disk schema");
      check(plan.resumablePending === (mode === "migration-pending" ? 1 : 0) && plan.ordinaryPending === (mode === "ordinary-pending" ? 1 : 0), "Exact migration pending is distinct from ordinary publication");
      check(!JSON.stringify(plan).includes(tenantId) && !JSON.stringify(plan).includes(secret) && !JSON.stringify(plan).includes(location), "Plans contain sanitized counts and fingerprint only");
      const denied = await runGmailMigrationOperation({ env: environment(location), repoRoot: resolve("."), operation: "gmail-migrate", lease: {} as never, plan });
      check(!denied.complete && (await readFile(journalPath(location))).equals(before), "A serialized/fake lease never authorizes migration");
    }
    const corrupt = join(base, "corrupt"); await seed(corrupt, "corrupt-pending"); const corruptBytes = await readFile(journalPath(corrupt) + ".pending");
    check(!(await readGmailMigrationPlan(environment(corrupt))).complete && (await readFile(journalPath(corrupt) + ".pending")).equals(corruptBytes), "Corrupt pending fails closed and remains untouched");
    const guarded = join(base, "guarded"); await seed(guarded, "legacy"); const env = environment(guarded), store = createNativeGmailSlotStore({ root: join(env.PHANTOMFORCE_GOOGLE_DATA_DIR, "attempts"), env });
    const priorBytes = await readFile(journalPath(guarded)), originalOpen = fs.open; let revoked = false;
    fs.open = (async (...args: Parameters<typeof fs.open>) => { const result = await originalOpen(...args); if (String(args[0]) === journalPath(guarded) + ".pending" && args[1] === "wx") revoked = true; return result; }) as typeof fs.open; syncBuiltinESMExports();
    try { await assert.rejects(store.migrateLegacy(tenantId, { expectedRevision: 9, quiescent: true }, () => { if (revoked) throw Error("fixture_expired_lease"); })); checks++; }
    finally { fs.open = originalOpen; syncBuiltinESMExports(); await store.close(); }
    check(revoked && (await readFile(journalPath(guarded))).equals(priorBytes), "Lease revocation after pending creation fences the atomic rename");
    console.log(`Native Gmail migration startup: ${checks} isolated plan/authority checks passed; no providers or real auth data.`);
  } finally { globalThis.fetch = originalFetch; assert.ok(resolve(base).startsWith(resolve(tmpdir()) + sep)); await rm(base, { recursive: true, force: true }); }
}
