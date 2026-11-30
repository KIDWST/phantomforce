import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readNativeGoogleStartupPlan } from "../src/connectors/native-google-startup.js";
import { nativeGooglePrivateRoots } from "../src/connectors/native-gmail-paths.js";
import { loadNativeGoogleEncryption } from "../src/connectors/native-gmail-encryption.js";
import { createNativeGoogleConfigurationStore } from "../src/connectors/native-gmail-configuration.js";
import { createNativeGmailSlotStore } from "../src/connectors/native-gmail-store.js";
import { createNativeYouTubeSlotStore } from "../src/connectors/native-youtube-store.js";
import { nativeYouTubeSlotDigest } from "../src/connectors/native-google-registry.js";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantDocumentPath } from "../src/connectors/google-grant-vault.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-google-startup-fixture-"));
const secret = "fixture-oauth-master-private-DO-NOT-USE-IN-PRODUCTION-0123456789", clientSecret = "fixture-private-client-secret-never-print";
const env = { LOCALAPPDATA: temporary, PHANTOMFORCE_GOOGLE_DATA_DIR: join(temporary, "native"), PHANTOMFORCE_OAUTH_VAULT_SECRET: secret,
  PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-startup-key", PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: "complete-managed" };
const client = { key: "fixture-client", projectId: "fixture-cloud-project", clientId: "fixture-client.apps.googleusercontent.com", clientSecret,
  redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox" as const] };
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
function safe(value: unknown) { const text = JSON.stringify(value); check(!text.includes(secret) && !text.includes(clientSecret) && !text.includes("fixture-access-token"), "Plan/status never contains credentials or private client configuration."); }
async function tree(path: string): Promise<string[]> {
  let names: string[]; try { names = await readdir(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const entries: string[] = [];
  for (const name of names.sort()) {
    const full = join(path, name); const { lstat } = await import("node:fs/promises"); const info = await lstat(full);
    if (info.isDirectory() && !info.isSymbolicLink()) entries.push(...(await tree(full)).map(value => name + "/" + value));
    else entries.push(name + ":" + createHash("sha256").update(info.isSymbolicLink() ? "link" : await readFile(full)).digest("hex"));
  }
  return entries;
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("Provider requests are forbidden in startup fixtures."); }) as typeof fetch;
try {
  const empty = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(empty.complete && empty.manifest.length === 3 && empty.remainingLocks === 0 && (await tree(env.PHANTOMFORCE_GOOGLE_DATA_DIR)).length === 0, "Planning clean fixed startup roots is read-only and does not initialize keys/directories."); safe(empty);
  const noLease = await readNativeGoogleStartupPlan(env, { quiescent: false } as unknown as { quiescent: true });
  check(!noLease.complete && noLease.manifest.length === 0, "Missing quiescence cannot establish an authoritative manifest.");
  const roots = nativeGooglePrivateRoots(env); await mkdir(roots.base, { recursive: true });
  const bootstrapLock = join(roots.base, "oauth-master.bootstrap.lock"); await writeFile(bootstrapLock, "");
  const before = await tree(roots.base), fixed = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(fixed.complete && fixed.remainingLocks === 1 && fixed.manifest.some(row => row.lockPath === bootstrapLock), "Known empty bootstrap lock is planned without deleting it.");
  assert.deepEqual(await tree(roots.base), before); checks++;
  const unknown = join(roots.base, "unknown.lock"); await writeFile(unknown, "fixture-preserve");
  const unproven = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(!unproven.complete && unproven.reason === "GOOGLE_STARTUP_UNPROVEN_LOCK" && unproven.manifest.length === 0 && await readFile(unknown, "utf8") === "fixture-preserve", "Unknown lock pauses instead of expanding a deletion glob."); await unlink(unknown);
  const encryption = await loadNativeGoogleEncryption(env, { bootstrap: false });
  const configuration = createNativeGoogleConfigurationStore({ env, encryption });
  await configuration.update({ expectedRevision: 0, enabled: true, legacyCoverage: "complete-managed", clients: [client] }, async () => true);
  const configured = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(configured.complete && configured.manifest.some(row => row.kind === "project"), "Encrypted operator clients discover configured project gates without publishing private configuration.");
  check(!("PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS" in env), "Private client discovery never mutates the caller environment."); safe(configured);
  check(!(await readNativeGoogleStartupPlan({ ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: undefined }, { quiescent: true })).complete, "Existing encrypted data with a missing master key never becomes a clean-start readiness claim.");
  const privateEnv = { ...env, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]) };
  const project = nativeGooglePrivateRoots(privateEnv).projects[0];
  const lifecycle = createGoogleGrantLifecycle({ root: project.lifecycle, env, vault: { root: project.vault, env },
    registry: { projectId: client.projectId, revision: 1, clientIds: [client.clientId], legacyCoverage: "complete-managed" },
    authorize: async () => true, mailbox: { root: project.cache, policyRoot: project.policies, authorize: async () => { throw new Error("No mailbox access in this fixture."); } } });
  const fence = await lifecycle.initialize();
  const identity = { projectId: client.projectId, clientId: client.clientId, principal: { issuer: "https://accounts.google.com" as const, subject: "fixture-principal" }, authorizationContext: { kind: "gmail_mailbox" as const, authorizationId: randomBytes(32).toString("base64url") } };
  const binding = { tenantId: "hot-flash-docs", identity, resourceType: "gmail_mailbox" as const, resourceId: identity.principal.subject };
  const actor = { kind: "human" as const, actorId: "fixture-owner", sessionId: "fixture-auth-session-1234567890" }, authorization = await nativeGoogleAuthorizationFixture({ binding, actor, feature: "gmail-inbox", authorizationFence: fence,
    root: join(temporary, "fixture-state"), now: Date.now(), tokens: { accessToken: "fixture-access-token", expiresAt: new Date(Date.now() + 3600000).toISOString(), scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } });
  await lifecycle.connect(actor, { ...binding, capabilities: ["gmail.readonly"] }, authorization.tokens,
    { credentialRevision: 0, bindingRevision: 0, authorizationFence: fence, authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  const vaultLock = googleGrantDocumentPath(identity, { root: project.vault }) + ".lock"; await writeFile(vaultLock, '{"pid":12345}');
  const indexed = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(indexed.complete && indexed.manifest.some(row => row.kind === "vault" && row.lockPath === vaultLock), "Authenticated coordinator index proves the exact credential lock, even while its abandoned marker exists."); safe(indexed);
  const slot = createNativeGmailSlotStore({ root: roots.attempts, env }); await slot.update("hot-flash-docs", { expectedRevision: 0 }, () => undefined);
  const withSlot = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(withSlot.complete && withSlot.manifest.some(row => row.kind === "attempt"), "Only validated encrypted slot records authorize per-tenant slot lock names."); await slot.close();
  const slotDigest = createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", "hot-flash-docs"])).digest("hex"), slotPath = join(roots.attempts, "gslot_" + slotDigest + ".json"),
    firstSlot = await readFile(slotPath), again = createNativeGmailSlotStore({ root: roots.attempts, env });
  await again.update("hot-flash-docs", { expectedRevision: 1 }, draft => { draft.pendingVersion++; }); await again.close();
  const nextSlot = await readFile(slotPath); await writeFile(slotPath, firstSlot); await writeFile(slotPath + ".pending", nextSlot);
  const slotPendingPlan = await readNativeGoogleStartupPlan(env, { quiescent: true }), slotReceipt = slotPendingPlan.manifest.find(row => row.kind === "slot-pending");
  check(slotPendingPlan.complete && slotReceipt?.kind === "slot-pending" && slotReceipt.sha256 === createHash("sha256").update(nextSlot).digest("hex") && slotReceipt.byteLength === nextSlot.length
    && slotReceipt.lockPath === slotPath + ".pending" && Object.keys(slotReceipt).length === 5, "Slot pending manifests bind exact authenticated ciphertext bytes, path and five-field schema.");
  check((await readFile(slotPath)).equals(firstSlot) && (await readFile(slotPath + ".pending")).equals(nextSlot), "Startup slot discovery cannot promote or remove pending data.");
  await writeFile(slotPath + ".pending", "partial-slot-ciphertext");
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && await readFile(slotPath + ".pending", "utf8") === "partial-slot-ciphertext", "Partial slot payloads stay preserved and cannot yield recovery receipts.");
  await unlink(slotPath); await writeFile(slotPath + ".pending", firstSlot);
  const initialSlotPlan = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(initialSlotPlan.complete && initialSlotPlan.manifest.some(row => row.kind === "slot-pending") && initialSlotPlan.manifest.some(row => row.kind === "attempt" && row.lockPath === slotPath + ".lock"), "Authenticated first-revision pending slots prove only their pending and lock recovery names, without adopting a connection.");
  await writeFile(slotPath + ".pending", nextSlot);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "Missing slot heads cannot accept a later pending revision gap.");
  await writeFile(slotPath, firstSlot); await unlink(slotPath + ".pending");
  const wrongSlotPending = join(roots.attempts, "gslot_" + "f".repeat(64) + ".json.pending"); await writeFile(wrongSlotPending, nextSlot);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && (await readFile(wrongSlotPending)).equals(nextSlot), "A correctly shaped slot filename is insufficient when its encrypted tenant digest differs."); await unlink(wrongSlotPending);
  const youtubeStore = createNativeYouTubeSlotStore({ root: roots.attempts, env }), youtubeTenant = "gridiron-queens";
  await youtubeStore.createRecord(youtubeTenant, { expectedRevision: 0 });
  const youtubePath = join(roots.attempts, "yslot_" + nativeYouTubeSlotDigest(youtubeTenant) + ".json"), youtubeFirst = await readFile(youtubePath);
  await youtubeStore.createRecord(youtubeTenant, { expectedRevision: 1 }); const youtubeNext = await readFile(youtubePath); await youtubeStore.close();
  await writeFile(youtubePath, youtubeFirst); await writeFile(youtubePath + ".pending", youtubeNext);
  const youtubePlan = await readNativeGoogleStartupPlan(env, { quiescent: true }), youtubeReceipt = youtubePlan.manifest.find(row => row.kind === "youtube-slot-pending");
  check(youtubePlan.complete && youtubeReceipt?.kind === "youtube-slot-pending" && youtubeReceipt.sha256 === createHash("sha256").update(youtubeNext).digest("hex")
    && youtubeReceipt.byteLength === youtubeNext.length && Object.keys(youtubeReceipt).length === 5 && youtubePlan.manifest.some(row => row.kind === "youtube-attempt" && row.lockPath === youtubePath + ".lock"), "YouTube startup authenticates exact main and pending bytes with separate typed recovery kinds.");
  check((await readFile(youtubePath)).equals(youtubeFirst) && (await readFile(youtubePath + ".pending")).equals(youtubeNext), "Startup never promotes pending multi-channel records or modifies main data.");
  await writeFile(youtubePath + ".pending", "partial-youtube-slot");
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && await readFile(youtubePath + ".pending", "utf8") === "partial-youtube-slot", "Corrupt YouTube pending data stays preserved without a recovery receipt.");
  await unlink(youtubePath); await writeFile(youtubePath + ".pending", youtubeFirst);
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "First-revision pending YouTube slots can prove technical recovery ownership without establishing a channel.");
  await writeFile(youtubePath + ".pending", youtubeNext);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "Missing YouTube heads cannot accept a later pending revision gap.");
  await writeFile(youtubePath, youtubeFirst); await unlink(youtubePath + ".pending");
  const wrongYouTubePending = join(roots.attempts, "yslot_" + "f".repeat(64) + ".json.pending"); await writeFile(wrongYouTubePending, youtubeNext);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && (await readFile(wrongYouTubePending)).equals(youtubeNext), "YouTube pending recovery rejects a valid ciphertext under another tenant digest."); await unlink(wrongYouTubePending);
  const unprovenYouTube = join(roots.attempts, "yslot_" + "f".repeat(64) + ".json.lock"); await writeFile(unprovenYouTube, "");
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).reason === "GOOGLE_STARTUP_UNPROVEN_LOCK", "A YouTube slot-shaped lock still needs authenticated ownership."); await unlink(unprovenYouTube);
  const unindexed = join(roots.attempts, "gslot_" + "f".repeat(64) + ".json.lock"); await writeFile(unindexed, "");
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).reason === "GOOGLE_STARTUP_UNPROVEN_LOCK", "A correctly shaped but unproven slot lock still pauses."); await unlink(unindexed);
  const orphan = join(project.cache, "a".repeat(64) + ".json.lock"); await mkdir(project.cache, { recursive: true }); await writeFile(orphan, "");
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).reason === "GOOGLE_STARTUP_UNPROVEN_LOCK", "An unindexed cache family is never inferred from its filename."); await unlink(orphan);
  const journal = await readFile(lifecycle.journalPath); await writeFile(lifecycle.journalPath, "fixture-corrupt-private-journal");
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && await readFile(lifecycle.journalPath, "utf8") === "fixture-corrupt-private-journal", "Corrupt journal fails closed without reset or repair."); await writeFile(lifecycle.journalPath, journal);
  const pending = join(roots.base, "unexpected.pending"); await writeFile(pending, "fixture-preserve");
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).reason === "GOOGLE_STARTUP_UNKNOWN_ENTRY", "Unmanaged pending files require review rather than silent cleanup."); await unlink(pending);
  const linkedRoot = join(temporary, "linked-root"); await symlink(roots.base, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  check(!(await readNativeGoogleStartupPlan({ ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: linkedRoot }, { quiescent: true })).complete, "Reparse/private-root aliases fail before recovery ownership is claimed."); await unlink(linkedRoot);
  const fingerprint = await tree(roots.base); safe(await readNativeGoogleStartupPlan(env, { quiescent: true }));
  assert.deepEqual(await tree(roots.base), fingerprint); checks++;
  const envFile = join(temporary, "fixture.env");
  await writeFile(envFile, Object.entries(env).map(([key, value]) => `${key}='${value}'`).join("\n") + "\n");
  const nodeResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveChild, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./native-google-startup.ts", import.meta.url)), "--env-file", envFile, "--quiescent"], { cwd: resolve(fileURLToPath(new URL("..", import.meta.url))), windowsHide: true,
      env: { ...process.env, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: "" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = ""; const timer = setTimeout(() => { child.kill(); reject(new Error("Fixture CLI deadline exceeded.")); }, 10000);
    child.stdout.on("data", value => { stdout += value; }); child.stderr.on("data", value => { stderr += value; }); child.once("error", reject);
    child.once("close", code => { clearTimeout(timer); resolveChild({ code, stdout, stderr }); });
  });
  check(nodeResult.code === 0 && JSON.parse(nodeResult.stdout).complete && !nodeResult.stderr, "Bounded exact-env-file CLI returns private IPC without provider calls or log diagnostics."); safe(nodeResult);
  console.log(`Native Google startup discovery: ${checks} checks passed; authenticated synthetic stores, read-only manifests, no live calls.`);
} finally {
  globalThis.fetch = originalFetch;
  const boundary = resolve(temporary); if (!boundary.startsWith(resolve(tmpdir()) + sep) || !basename(boundary).startsWith("pf-google-startup-fixture-")) throw new Error("Unsafe fixture cleanup.");
  await rm(boundary, { recursive: true, force: true });
}
