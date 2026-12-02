import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { legacySocialFixture } from "./legacy-social-fixture.js";
import * as store from "../src/connectors/social-connection-store.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { readLegacySocialStartupPlan } from "../src/connectors/legacy-social-startup.js";
import { legacySocialGatePath } from "../src/connectors/legacy-social-gate.js";
import { LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";

const mode = process.argv[2], childMode = mode === "--consumed" || mode === "--install-pending" || mode === "--installed" || mode === "--parallel", root = childMode ? resolve(process.argv[3]!) : await mkdtemp(join(tmpdir(), "pf-social-crash-")), f = await legacySocialFixture({ root });
const storage = createLegacySocialStorage({ path: f.roots.store, secret: f.env.PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET, keyId: "social-v1" });
// Every crash branch deliberately targets its existing incarnation/revision;
// new independent workspaces reserve an add target with a fresh request nonce.
async function startTarget(tenantId: string) {
  const state = randomBytes(32).toString("base64url"), current = store.getStoredSocialConnection("tiktok", tenantId), who = f.actor(tenantId);
  const account = current ? { intent: "reconnect" as const, connectionId: current.incarnation, expectedRevision: current.revision, requestId: randomBytes(32).toString("base64url") }
    : { intent: "add" as const, requestId: randomBytes(32).toString("base64url") };
  return { state, ...await store.savePendingSocialOAuthState(state, "tiktok", { workspaceKey: tenantId, actorId: who.actorId, sessionId: who.sessionId, app: f.app("tiktok"), account, admit: async () => true }) };
}
if (mode === "--parallel") {
  process.stdout.write("READY\n"); await new Promise<void>(done => { process.stdin.once("data", () => done()); process.stdin.resume(); });
  try { await startTarget(process.argv[4]!); } catch (error) { if (!["SOCIAL_RECOVERY_REQUIRED", "SOCIAL_STORAGE", "SOCIAL_CONFLICT"].includes((error as { code: string }).code)) throw error; }
  process.stdin.pause();
} else if (childMode) {
  const started = await startTarget("crash-brand"), context = f.context("tiktok", "crash-brand"); let checks = 0;
  const consumed = await store.consumePendingSocialOAuthState(started.state, { ...context, expectedAttemptId: started.attemptId, admit: async () => { if (mode === "--consumed" && ++checks === 3) process.exit(73); return true; } });
  checks = 0;
  await store.saveStoredSocialConnection("tiktok", { provider: "TikTok Display API", accountId: "same-account", accessToken: "replacement-private-token", refreshToken: "replacement-private-refresh", expiresAt: new Date(Date.now() + 3600000).toISOString(), scopes: ["user.info.basic"] }, "crash-brand", { ...context, authorization: consumed, admit: async () => {
    if (mode === "--install-pending" && existsSync(f.roots.store + ".pending")) { const pending = storage.read(f.roots.store + ".pending")!; assert.equal(pending.connections.find(row => row.tenantId === "crash-brand")!.connection.accessToken, "replacement-private-token"); process.exit(74); }
    if (mode === "--installed" && ++checks === 3) process.exit(75); return true;
  } }); throw Error("Crash point was not reached");
} else {
  let passed = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); passed++; }, equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); passed++; };
  await f.connect("tiktok", { provider: "TikTok Display API", accountId: "same-account", accessToken: "old-active-token", expiresAt: new Date(Date.now() + 3600000).toISOString() }, "crash-brand");
  await f.connect("tiktok", { provider: "TikTok Display API", accountId: "peer-account", accessToken: "peer-private-token" }, "peer-brand");
  const peer = store.getStoredSocialConnection("tiktok", "peer-brand");
  async function crash(kind: string, expected: number) {
    store.closeSocialConnectionStore(); const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), kind, root], { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let diagnostics = "";
    child.stdout.on("data", chunk => { diagnostics += String(chunk).slice(0, 4096); }); child.stderr.on("data", chunk => { diagnostics += String(chunk).slice(0, 4096); });
    const code = await new Promise<number | null>((done, reject) => { const timer = setTimeout(() => { child.kill(); reject(Error("child timeout")); }, 15000); child.once("error", reject); child.once("exit", code => { clearTimeout(timer); done(code); }); }); equal(code, expected, "Actual subprocess reached its precise durable boundary: " + diagnostics);
  }
  await crash("--consumed", 73); await store.initializeSocialConnectionStore({ env: f.env });
  const consumed = storage.read()!.attempts.find(row => row.tenantId === "crash-brand" && row.phase === "consumed")!;
  check(consumed, "Consumed status was committed before the dead process could exchange");
  const consumedStatus = store.socialAuthorizationAttemptStatus(consumed.attemptId, f.context("tiktok", "crash-brand")); check(consumedStatus.freshAuthRequired, "Reconstruction reports fresh authorization without code replay");
  equal(store.getStoredSocialConnection("tiktok", "crash-brand")!.accessToken, "old-active-token", "Crash before provider work preserves installed grant");
  equal((await store.cancelSocialAuthorizationAttempt(consumed.attemptId, f.context("tiktok", "crash-brand"))).phase, "cancelled", "Owner explicitly retires the orphaned target reservation before starting a fresh reconnect");
  await crash("--install-pending", 74);
  const pendingBytes = await readFile(f.roots.store + ".pending"), plan = await readLegacySocialStartupPlan(f.env), pending = plan.manifest.find(row => row.kind === "legacy-social-pending");
  check(pending && "sha256" in pending, "Authenticated startup recognizes the exact owned replacement copy");
  if (!pending || !("sha256" in pending)) throw Error("pending receipt");
  equal(pending.sha256, createHash("sha256").update(pendingBytes).digest("hex"), "Pending receipt hashes the actual encrypted bytes"); equal(pending.byteLength, pendingBytes.length, "Pending receipt length is exact");
  equal(storage.read()!.connections.find(row => row.tenantId === "crash-brand")!.connection.accessToken, "old-active-token", "Uncommitted copy is never promoted automatically");
  check(!plan.complete && plan.manifest.some(row => row.kind === "legacy-social-gate"), "Crashed OS gate and pending both block readiness");
  // This fixture owns the child and observed its death. Production requires the
  // inherited startup lease and exact-handle PS recovery, separately exercised.
  await unlink(legacySocialGatePath(f.roots.base, LEGACY_SOCIAL_STORE_ID)); await unlink(f.roots.store + ".pending"); await store.initializeSocialConnectionStore({ env: f.env });
  const orphan = storage.read()!.attempts.find(row => row.tenantId === "crash-brand" && row.phase === "consumed")!;
  check(store.socialAuthorizationAttemptStatus(orphan.attemptId, f.context("tiktok", "crash-brand")).freshAuthRequired, "Rolled-back replacement does not replay its consumed authorization");
  equal(store.getStoredSocialConnection("tiktok", "peer-brand"), peer, "Interrupted replacement preserves independent peer bytes and revision");
  equal((await store.cancelSocialAuthorizationAttempt(orphan.attemptId, f.context("tiktok", "crash-brand"))).phase, "cancelled", "Controlled rollback leaves an explicit orphan cancellation before the next authorization");
  await crash("--installed", 75); await store.initializeSocialConnectionStore({ env: f.env });
  const installed = storage.read()!.attempts.find(row => row.attemptId === store.getStoredSocialConnection("tiktok", "crash-brand")!.authorizationAttemptId)!;
  equal(store.socialAuthorizationAttemptStatus(installed.attemptId, f.context("tiktok", "crash-brand")).phase, "completed", "Lost response after durable install recovers status without a second exchange");
  equal(store.getStoredSocialConnection("tiktok", "crash-brand")!.accessToken, "replacement-private-token", "Only the completed actual publication becomes current");
  equal(store.getStoredSocialConnection("tiktok", "peer-brand"), peer, "Committed replacement still preserves independent peer");
  check((await readLegacySocialStartupPlan(f.env)).complete, "Clean installed ACK-loss restarts without recovery files");
  const escaped = store.prepareSocialConnectionReadFence(store.getStoredSocialConnection("tiktok", "crash-brand")!); await f.disconnect("tiktok", "crash-brand"); assert.throws(() => escaped.assertCurrent(), { code: "SOCIAL_CONFLICT" }); passed++;
  store.closeSocialConnectionStore();
  const writers = Array.from({ length: 3 }, (_, index) => {
    const tenant = "parallel-" + index, child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--parallel", root, tenant], { cwd: process.cwd(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", diagnostics = ""; child.stderr.on("data", bytes => { diagnostics += String(bytes).slice(0, 4096); });
    const ready = new Promise<void>((done, reject) => { const timer = setTimeout(() => reject(Error("parallel ready timeout: " + diagnostics)), 10000); child.stdout.on("data", bytes => { output += bytes; if (output.includes("READY\n")) { clearTimeout(timer); done(); } }); child.once("error", reject); });
    const exit = new Promise<number | null>((done, reject) => { const timer = setTimeout(() => { child.kill(); reject(Error("parallel writer timeout")); }, 15000); child.once("error", reject); child.once("exit", code => { clearTimeout(timer); if (code !== 0) reject(Error("parallel writer failure: " + diagnostics)); else done(code); }); }); return { tenant, child, ready, exit };
  });
  await Promise.all(writers.map(row => row.ready)); writers.forEach(row => row.child.stdin.end("publish\n")); await Promise.all(writers.map(row => row.exit));
  await store.initializeSocialConnectionStore({ env: f.env }); const concurrent = storage.read()!;
  for (const writer of writers) equal(concurrent.attempts.filter(row => row.tenantId === writer.tenant).length, 1, "Separate actual API processes preserve every independent indexed authorization");
  equal(store.getStoredSocialConnection("tiktok", "peer-brand"), peer, "Cross-process mutations preserve an unrelated installed credential");
  const reference = store.socialConnectionRef(store.getStoredSocialConnection("tiktok", "peer-brand")!, "peer-brand");
  let release!: () => void, entered!: () => void, escapedGate: { assertCurrent(): void } | undefined, disconnected = false;
  const inside = new Promise<void>(done => { entered = done; }), barrier = new Promise<void>(done => { release = done; });
  const history = store.withSocialConnectionReadGate(reference, async guard => { escapedGate = guard; entered(); await barrier; guard.assertCurrent(); return "bounded-history-write"; });
  await inside; const disconnect = f.disconnect("tiktok", "peer-brand").then(value => { disconnected = true; return value; }); await new Promise(done => setImmediate(done));
  check(!disconnected && store.getStoredSocialConnection("tiktok", "peer-brand") !== null, "A held typed history transaction serializes disconnect without stale PID-lock stealing");
  release(); equal(await history, "bounded-history-write", "History final CAS executes under the same current credential gate"); await disconnect;
  assert.throws(() => escapedGate!.assertCurrent(), { code: "SOCIAL_GATE_REQUIRED" }); passed++;
  equal(store.getStoredSocialConnection("tiktok", "peer-brand"), null, "Queued disconnect applies only after the history transaction ends");
  store.closeSocialConnectionStore(); console.log(`PASS legacy social crash: ${passed} actual subprocess/consumed/fsync/rename/ACK recovery checks; no provider calls.`);
}
