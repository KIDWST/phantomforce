import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { access, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeYouTubeSlotStore, inspectNativeYouTubeSlotCurrent, inspectNativeYouTubeSlotPending } from "../src/connectors/native-youtube-store.js";
import { nativeYouTubeSlotDigest } from "../src/connectors/native-google-registry.js";

// Actual source writer crashes and filesystem faults in owned temp fixtures.
// No live provider, registry grant, credential or production storage is read.
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-youtube-pending-master-not-real-and-longer-than32", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-pending" },
  tenantId = "hot-flash-docs", hash = nativeYouTubeSlotDigest(tenantId), filename = "yslot_" + hash + ".json";
let checks = 0;
const equal = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
const ok = (actual: unknown, message: string) => { assert.ok(actual, message); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code
  && !(error as Error).message.includes(env.PHANTOMFORCE_OAUTH_VAULT_SECRET) && !(error as Error).message.includes("PRIVATE_FAULT")); checks++; }

if (process.argv[2] === "--writer") {
  const root = resolve(process.argv[3]!), mode = process.argv[4]!, revision = Number(process.argv[5]), path = join(root, filename), originalOpen = fs.open;
  if (!["crash-synced", "crash-partial", "cas"].includes(mode) || !Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid synthetic child mode");
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    if (String(args[0]) === path + ".pending" && args[1] === "wx") {
      if (mode === "crash-synced") { const sync = handle.sync.bind(handle); handle.sync = async () => { await sync(); process.exit(77); }; }
      if (mode === "crash-partial") handle.writeFile = async () => { await handle.write(Buffer.from("partial-encrypted-fixture")); process.exit(78); };
    }
    return handle;
  }) as typeof fs.open;
  syncBuiltinESMExports();
  const store = createNativeYouTubeSlotStore({ root, env });
  try { await store.createRecord(tenantId, { expectedRevision: revision }); process.stdout.write("created"); }
  catch (error) { if ((error as { code?: string }).code === "YOUTUBE_SLOT_CONFLICT") process.stdout.write("conflict"); else throw error; }
  finally { await store.close(); fs.open = originalOpen; syncBuiltinESMExports(); }
} else {
  const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-pending-"));
  const child = (root: string, mode: string, revision: number) => new Promise<{ code: number | null; output: string }>((resolveChild, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--writer", root, mode, String(revision)], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = ""; const deadline = setTimeout(() => { processChild.kill(); reject(new Error("Synthetic writer deadline exceeded")); }, 15_000);
    processChild.stdout.on("data", part => { output += String(part); if (output.length > 1000) processChild.kill(); });
    processChild.stderr.on("data", part => { errors += String(part); if (errors.length > 4000) processChild.kill(); });
    processChild.on("error", error => { clearTimeout(deadline); reject(error); });
    processChild.on("exit", code => { clearTimeout(deadline); if (![0, 77, 78].includes(code!)) reject(new Error("Synthetic writer failed without exposing its private IPC")); else resolveChild({ code, output }); });
  });
  const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("No live provider calls"); }) as typeof fetch;
  try {
    const root = join(temporary, "synced"), path = join(root, filename), options = { root, env, quiescent: true as const };
    equal(await child(root, "crash-synced", 0), { code: 77, output: "" });
    const pending = await readFile(path + ".pending"), metadata = await inspectNativeYouTubeSlotPending(hash, options);
    equal(metadata, { path: path + ".pending", sha256: createHash("sha256").update(pending).digest("hex"), byteLength: pending.length });
    equal(await inspectNativeYouTubeSlotCurrent(hash, options), null);
    ok(!pending.includes(Buffer.from(tenantId)), "Actual interrupted writer keeps tenant and record metadata encrypted");
    const store = createNativeYouTubeSlotStore({ root, env });
    try { await rejects(store.createRecord(tenantId, { expectedRevision: 0 }), "YOUTUBE_SLOT_BUSY"); }
    finally { await store.close(); }
    equal(await readFile(path + ".pending"), pending); equal((await readdir(root)).sort(), [filename + ".lock", filename + ".pending"]);
    // The owned child exited. Test-only cleanup of these exact temp files models
    // the separate verified quiescent startup step; source code never steals it.
    await unlink(path + ".lock"); await unlink(path + ".pending");
    const fresh = createNativeYouTubeSlotStore({ root, env }); const first = await fresh.createRecord(tenantId, { expectedRevision: 0 }); await fresh.close();
    const original = await readFile(path);
    equal(await child(root, "crash-synced", first.slot.revision), { code: 77, output: "" });
    equal(await readFile(path), original); ok(Boolean(await inspectNativeYouTubeSlotPending(hash, options)), "Next actual encrypted revision is recoverable without changing MAIN");
    await unlink(path + ".lock"); await unlink(path + ".pending");

    const partialRoot = join(temporary, "partial"), partialPath = join(partialRoot, filename);
    equal(await child(partialRoot, "crash-partial", 0), { code: 78, output: "" });
    await rejects(inspectNativeYouTubeSlotPending(hash, { root: partialRoot, env, quiescent: true }), "YOUTUBE_SLOT_STORAGE");
    equal(await readFile(partialPath + ".pending", "utf8"), "partial-encrypted-fixture");

    // Actual exception after pending creation deletes only the writer's owned
    // pending inode and releases its lock, preserving committed MAIN exactly.
    const faultStore = createNativeYouTubeSlotStore({ root, env }), originalOpen = fs.open;
    fs.open = (async (...args: Parameters<typeof fs.open>) => { const handle = await originalOpen(...args);
      if (String(args[0]) === path + ".pending" && args[1] === "wx") handle.sync = async () => { throw new Error("PRIVATE_FAULT"); };
      return handle;
    }) as typeof fs.open;
    syncBuiltinESMExports();
    try { await rejects(faultStore.createRecord(tenantId, { expectedRevision: first.slot.revision }), "YOUTUBE_SLOT_STORAGE"); }
    finally { fs.open = originalOpen; syncBuiltinESMExports(); await faultStore.close(); }
    equal(await readFile(path), original); await assert.rejects(access(path + ".pending")); checks++; await assert.rejects(access(path + ".lock")); checks++;

    // A file appearing after the read-before-wx check is not owned by this
    // writer. EEXIST must preserve it instead of deleting a foreign pending file.
    const racingStore = createNativeYouTubeSlotStore({ root, env }); let injected = false;
    fs.open = (async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]) === path + ".pending" && args[1] === "wx" && !injected) { injected = true; await writeFile(path + ".pending", "foreign-private-pending"); }
      return originalOpen(...args);
    }) as typeof fs.open;
    syncBuiltinESMExports();
    try { await rejects(racingStore.createRecord(tenantId, { expectedRevision: first.slot.revision }), "YOUTUBE_SLOT_STORAGE"); }
    finally { fs.open = originalOpen; syncBuiltinESMExports(); await racingStore.close(); }
    ok(injected, "Foreign pending race exercised the actual wx open"); equal(await readFile(path + ".pending", "utf8"), "foreign-private-pending"); equal(await readFile(path), original);
    await unlink(path + ".pending");

    const casRoot = join(temporary, "cross-process-cas"), outcomes = await Promise.all([child(casRoot, "cas", 0), child(casRoot, "cas", 0)]);
    equal(outcomes.map(result => result.output).sort(), ["conflict", "created"]);
    const casStore = createNativeYouTubeSlotStore({ root: casRoot, env }); const winner = await casStore.read(tenantId); await casStore.close();
    equal([winner.revision, winner.records.length], [1, 1]);
    console.log(`Native YouTube pending: ${checks} checks passed; actual writer crashes, owned wx cleanup and cross-process CAS, no provider calls.`);
  } finally { globalThis.fetch = originalFetch; await rm(temporary, { recursive: true, force: true }); }
}
