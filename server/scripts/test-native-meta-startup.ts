import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, readdir, unlink, link, symlink, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeMetaFoundation, inspectNativeMetaApplicationMetadata } from "../src/connectors/native-meta-foundation.js";
import { nativeMetaAppDigest, nativeMetaAppGatePath } from "../src/connectors/native-meta-app-gate.js";
import { nativeMetaPrivateRoots } from "../src/connectors/native-meta-paths.js";
import { readNativeMetaAppCandidates, readNativeMetaStartupPlan } from "../src/connectors/native-meta-startup.js";
import { NATIVE_META_LIMITS } from "../src/connectors/native-meta-contracts.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-meta-startup-")), env = { PHANTOMFORCE_META_DATA_DIR: join(temporary, "meta-private"),
  PHANTOMFORCE_GOOGLE_DATA_DIR: join(temporary, "google-private"), PHANTOMFORCE_META_VAULT_SECRET: "fixture-only-meta-encryption-secret-at-least32", PHANTOMFORCE_META_VAULT_KEY_ID: "fixture-meta-key" },
  roots = nativeMetaPrivateRoots(env), appId = "123456789", key = { secret: env.PHANTOMFORCE_META_VAULT_SECRET, keyId: env.PHANTOMFORCE_META_VAULT_KEY_ID },
  file = join(roots.apps, "meta_app_" + nativeMetaAppDigest(appId) + ".json"), pendingPath = file + ".pending", lockPath = nativeMetaAppGatePath(roots.apps, appId),
  actor = { actorId: "fixture-owner", sessionId: "fixture-meta-startup-session", tenantId: "hot-flash-docs" },
  application = { appId, appSecret: "fixture-meta-app-secret-not-real", authModel: "facebook_page_linked" as const, configId: null, graphVersion: "v26.0", redirectUri: "https://app.phantomforce.online/app/meta-callback.html", enabled: true, permittedFeatures: ["facebook.comments.read" as const] };
let checks = 0, calls = 0; const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; }, ok = (value: unknown, label: string) => { assert.ok(value, label); checks++; },
  hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"), originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { calls++; throw new Error("Providers forbidden"); }) as typeof fetch;
const foundation = createNativeMetaFoundation({ root: roots.apps, appId, encryption: key, authorizePlatformOwner: () => true, authorizeWorkspace: () => true });
async function cli(args: string[]) {
  const entry = fileURLToPath(new URL("./native-meta-startup.ts", import.meta.url));
  return new Promise<{ code: number | null; value: unknown }>((done, reject) => { const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let text = "", bytes = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error("Fixture CLI deadline exceeded")); }, 8000);
    child.stdout.on("data", chunk => { bytes += chunk.length; if (bytes > 196608) { child.kill(); reject(new Error("Fixture private IPC bound exceeded")); } else text += chunk.toString(); }); child.stderr.on("data", () => {});
    child.once("error", error => { clearTimeout(timer); reject(error); }); child.once("close", code => { clearTimeout(timer); try { done({ code, value: JSON.parse(text) }); } catch { reject(new Error("Invalid private fixture IPC")); } });
  });
}
async function processJson(executable: string, args: string[], cwd: string, childEnv: NodeJS.ProcessEnv = process.env) {
  return new Promise<{ code: number | null; value: Record<string, unknown> }>((done, reject) => { const child = spawn(executable, args, { cwd, env: childEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let output = "", count = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error("Synthetic startup child exceeded deadline")); }, 20000);
    child.stdout.on("data", chunk => { count += chunk.length; if (count > 16384) { child.kill(); reject(new Error("Synthetic startup output exceeded bound")); } else output += chunk.toString(); }); child.stderr.on("data", () => {});
    child.once("error", error => { clearTimeout(timer); reject(error); }); child.once("close", code => { clearTimeout(timer); try { done({ code, value: JSON.parse(output) }); } catch { reject(new Error("Invalid sanitized startup output")); } });
  });
}
try {
  equal((await readNativeMetaAppCandidates(roots.apps)).appId, null, "Absent root has no implicit configured app");
  await assert.rejects(lstat(roots.base), { code: "ENOENT" }); checks++;
  equal((await readNativeMetaStartupPlan(env, { quiescent: false } as unknown as { quiescent: true })).complete, false, "No startup claim is inferred without explicit trusted quiescence");
  let plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal([plan.complete, plan.encryptionReady, plan.remainingLocks], [true, true, 0], "Environment-key empty inventory is ready without creating directories");
  await assert.rejects(lstat(roots.base), { code: "ENOENT" }); checks++;
  await foundation.configure(actor, { expectedConfigRevision: 0, application }); const first = await readFile(file), firstNames = await readdir(roots.apps);
  const candidate = await readNativeMetaAppCandidates(roots.apps); equal([candidate.complete, candidate.appId, candidate.appPath], [true, appId, file], "Only a matching hashed envelope filename can supply an untrusted candidate");
  equal((await inspectNativeMetaApplicationMetadata({ root: roots.apps, appId: candidate.appId!, encryption: key }))!.configured, true, "Actual core authentication establishes metadata readiness after discovery");
  plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal([plan.complete, plan.encryptionReady, plan.remainingLocks], [true, true, 0], "Actual authenticated encrypted app remains untouched by startup inspection");
  equal(await readFile(file), first, "Read-only inventory preserves exact committed ciphertext"); equal(await readdir(roots.apps), firstNames, "No read-only default or lock is created");
  await writeFile(lockPath, ""); plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal(plan.manifest, [{ root: roots.apps, lockPath, kind: "meta-app" }], "Only the authenticated exact app lock is recoverable"); equal(await readFile(lockPath, "utf8"), "", "Planner never deletes even a proven abandoned lock"); await unlink(lockPath);
  await foundation.configure(actor, { expectedConfigRevision: 1, application: { ...application, enabled: false } }); const next = await readFile(file);
  await foundation.configure(actor, { expectedConfigRevision: 2, application }); const gap = await readFile(file); await writeFile(file, first); await writeFile(pendingPath, next);
  plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal(plan.complete, true, "Core authenticates actual current+1 encrypted pending state");
  equal(plan.manifest, [{ root: roots.apps, lockPath: pendingPath, kind: "meta-pending", sha256: hash(next), byteLength: next.length }], "Pending manifest binds exact ciphertext bytes and length, never its contents");
  ok(!JSON.stringify(plan).includes(key.secret) && !JSON.stringify(plan).includes(application.appSecret), "Private IPC contains no encryption or provider secrets");
  await writeFile(pendingPath, gap); equal((await readNativeMetaStartupPlan(env, { quiescent: true })).complete, false, "An authenticated future revision gap is preserved"); equal(await readFile(pendingPath), gap, "Planner never repairs a revision gap by discarding it");
  await writeFile(pendingPath, next); const wrongKey = { ...env, PHANTOMFORCE_META_VAULT_SECRET: "different-valid-fixture-secret-at-least32" };
  equal((await readNativeMetaStartupPlan(wrongKey, { quiescent: true })).complete, false, "Untrusted clear headers cannot establish readiness under a wrong key"); equal(await readFile(file), first, "Wrong-key failure preserves canonical ciphertext");
  await writeFile(pendingPath, "corrupt-fixture-pending"); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Corrupt envelope candidates fail closed"); equal(await readFile(pendingPath, "utf8"), "corrupt-fixture-pending", "Corrupt pending is not reset");
  await writeFile(pendingPath, first); await unlink(file); plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal([plan.complete, plan.remainingLocks], [true, 1], "Authenticated first-write pending-only state has an exact discard plan");
  const pendingOnly = await inspectNativeMetaApplicationMetadata({ root: roots.apps, appId, encryption: key }); equal([pendingOnly!.revision, pendingOnly!.configured, pendingOnly!.pendingPresent], [0, false, true], "Pending-only metadata cannot falsely claim an installed configuration");
  await writeFile(file, first); await unlink(pendingPath);
  const unknown = join(roots.apps, "unknown.lock"); await writeFile(unknown, "preserve-unknown"); equal((await readNativeMetaStartupPlan(env, { quiescent: true })).complete, false, "Unknown artifacts pause startup rather than glob deletion"); equal(await readFile(unknown, "utf8"), "preserve-unknown", "Unknown artifacts remain byte-for-byte"); await unlink(unknown);
  const baseUnknown = join(roots.base, "unindexed.json"); await writeFile(baseUnknown, "preserve-base"); equal((await readNativeMetaStartupPlan(env, { quiescent: true })).complete, false, "Base directory is a closed known-file inventory"); await unlink(baseUnknown);
  const secondId = "987654321", other = createNativeMetaFoundation({ root: roots.apps, appId: secondId, encryption: key, authorizePlatformOwner: () => true, authorizeWorkspace: () => true });
  await other.configure(actor, { expectedConfigRevision: 0, application: { ...application, appId: secondId } }); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Multiple apps are unsupported and never arbitrarily selected");
  const secondFile = join(roots.apps, "meta_app_" + nativeMetaAppDigest(secondId) + ".json"); await unlink(secondFile);
  await writeFile(secondFile, "invalid-header-never-read"); const originalOpen = fs.open; let headerReads = 0;
  try { fs.open = (async (...args: Parameters<typeof fs.open>) => { if ([file, secondFile].includes(String(args[0]))) headerReads++; return originalOpen(...args); }) as typeof fs.open; syncBuiltinESMExports();
    equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Different filename families fail before app-envelope processing");
    equal(headerReads, 0, "Unsupported multiple app stems cause zero bounded-but-large envelope reads");
  } finally { fs.open = originalOpen; syncBuiltinESMExports(); await unlink(secondFile); }
  const tampered = JSON.parse(first.toString()); tampered.appId = secondId; await writeFile(file, JSON.stringify(tampered)); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Header app identity must match the exact filename digest"); await writeFile(file, first);
  const hardlink = join(temporary, "linked-app.json"); await link(file, hardlink); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Hardlinked app envelopes cannot establish ownership"); await unlink(hardlink);
  const alias = join(temporary, "private-alias"); await symlink(roots.apps, alias, process.platform === "win32" ? "junction" : "dir"); equal((await readNativeMetaAppCandidates(alias)).complete, false, "A reparse root is not accepted as a canonical private namespace");
  await writeFile(file, Buffer.alloc(NATIVE_META_LIMITS.encodedAppBytes + 1, 0x20)); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "Oversized envelopes fail before unbounded parsing"); await writeFile(file, first);
  await writeFile(roots.bootstrapLock, JSON.stringify({ version: 1, purpose: "native-meta-key-bootstrap", pid: 1234, nonce: "12345678-1234-4123-8123-123456789abc" }));
  await writeFile(roots.configurationLock, JSON.stringify({ version: 1, purpose: "native-meta-configuration", pid: 1234, nonce: "12345678-1234-4123-8123-123456789abc" }));
  plan = await readNativeMetaStartupPlan(env, { quiescent: true }); equal(plan.manifest.map(row => row.kind), ["meta-master", "meta-configuration"], "Only exact fixed-purpose base locks enter the private manifest");
  await unlink(roots.bootstrapLock); await unlink(roots.configurationLock);
  const envFile = join(temporary, "fixture.env"); await writeFile(envFile, Object.entries(env).map(([name, value]) => name + "=" + JSON.stringify(value)).join("\n"));
  const ipc = await cli(["--env-file", envFile, "--quiescent"]); equal(ipc.code, 0, "Exact private env-file CLI succeeds"); equal((ipc.value as { complete: boolean }).complete, true, "CLI output is only bounded planner metadata");
  const invalidCli = await cli(["--env-file", envFile]); equal(invalidCli.code, 1, "Missing explicit quiescence rejects startup IPC"); ok(!JSON.stringify(invalidCli.value).includes(temporary) && !JSON.stringify(invalidCli.value).includes(key.secret), "CLI errors never expose private paths/configuration");
  if (process.platform === "win32") {
    const wrapper = join(temporary, "fixture-launcher-functions.ps1"), sourceRoot = fileURLToPath(new URL("../../", import.meta.url));
    await writeFile(wrapper, `param([string]$SourceRoot,[string]$EnvironmentFile)
$ErrorActionPreference='Stop'
if(-not ([IO.Path]::GetFullPath($EnvironmentFile)).StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()),[StringComparison]::OrdinalIgnoreCase)){throw 'Fixture boundary'}
$errors=$null;$tokens=$null;$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $SourceRoot 'ops/admin-live/Start-Hermes.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'Fixture launcher parse'}
foreach($entry in $ast.FindAll({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -match '^(Get|Read|Invoke|ConvertTo|Test)-PF'},$true)){. ([scriptblock]::Create($entry.Extent.Text))}
$mutex=[Threading.Mutex]::new($false,('Local\\PFMetaComposed'+[Guid]::NewGuid().ToString('N')));[void]$mutex.WaitOne(0)
try{$ready=Invoke-PFNativeMetaMaintenance $SourceRoot (Get-Command node).Source $EnvironmentFile $mutex;[Console]::Out.WriteLine((@{ready=$ready}|ConvertTo-Json -Compress));if(-not $ready){exit 1}}finally{$mutex.ReleaseMutex();$mutex.Dispose()}
`);
    await writeFile(pendingPath, next); await writeFile(lockPath, "");
    const composed = await processJson("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", wrapper, "-SourceRoot", sourceRoot, "-EnvironmentFile", envFile], sourceRoot);
    equal([composed.code, composed.value.ready], [0, true], "Actual encrypted main/pending crosses CLI, held startup lease, Win32 recovery and verified rescan");
    await assert.rejects(lstat(pendingPath), { code: "ENOENT" }); checks++; await assert.rejects(lstat(lockPath), { code: "ENOENT" }); checks++;
    equal(await readFile(file), first, "Controlled recovery preserves the exact committed encrypted app while discarding only authenticated pending/lock files");
  }
  const shadowServer = join(temporary, "env-server"), shadowSource = join(shadowServer, "src"), shadowModule = join(shadowSource, "load-env.mjs"); await mkdir(shadowSource, { recursive: true });
  await writeFile(shadowModule, await readFile(fileURLToPath(new URL("../src/load-env.ts", import.meta.url)), "utf8"));
  await symlink(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(temporary, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const forged = "12345678-1234-4123-8123-123456789abc", fresh = "23456789-1234-4123-8123-123456789abc";
  await writeFile(join(shadowServer, ".env"), `PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY=true\nPHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION=${forged}\n`);
  const evaluate = async (ready?: string, generation?: string) => processJson(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("file:///" + shadowModule.replaceAll("\\", "/")).href)});console.log(JSON.stringify({ready:process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY,generation:process.env.PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION}));`], shadowServer,
    { ...process.env, DATABASE_URL: undefined, PHANTOMFORCE_SKIP_SERVER_DOTENV: undefined, PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY: ready, PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION: generation });
  equal((await evaluate()).value, { ready: "false", generation: "native-meta-paused" }, "Actual loader cannot inherit readiness or generation from durable dotenv");
  equal((await evaluate("true", fresh)).value, { ready: "true", generation: fresh }, "Actual loader preserves only the launcher's fresh verified generation");
  equal((await evaluate("true", "borrowed-constant")).value, { ready: "false", generation: "native-meta-paused" }, "A true flag without a valid fresh generation remains paused");
  equal((await evaluate("false", fresh)).value, { ready: "false", generation: "native-meta-paused" }, "A generation alone never establishes maintenance authority");
  await unlink(file); await writeFile(lockPath, ""); equal((await readNativeMetaAppCandidates(roots.apps)).complete, false, "An orphan digest lock without authenticated identity is unproven, not stolen"); equal(await readFile(lockPath, "utf8"), "", "Unproven empty app lock is preserved");
  equal(calls, 0, "Startup and discovery make zero provider/network calls");
  console.log(JSON.stringify({ ok: true, suite: "native-meta-startup", checks, actualEncryptedAppInspection: true, noImplicitCreation: true, noProviderCalls: true }));
} finally { globalThis.fetch = originalFetch; if (!resolve(temporary).startsWith(resolve(tmpdir()))) throw new Error("Unsafe fixture cleanup target"); await rm(temporary, { recursive: true, force: true }); }
