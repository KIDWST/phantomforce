/** Startup-only, read-only lock ownership discovery. The trusted caller holds
 * the deployment startup mutex and has stopped every API/bootstrap writer.
 * Output is private launcher IPC, never a public status/configuration DTO. */
import { createHash } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { configuredGoogleOAuthClients } from "./google-oauth-client.js";
import { createGoogleGrantLifecycle } from "./google-grant-lifecycle.js";
import { googleProjectGatePath } from "./google-grant-lifecycle-gate.js";
import { createNativeGoogleConfigurationStore } from "./native-gmail-configuration.js";
import { assertNativeGooglePrivateDirectory, loadNativeGoogleEncryption } from "./native-gmail-encryption.js";
import { nativeGooglePrivateRoots } from "./native-gmail-paths.js";
import { createNativeGmailSlotStore, inspectNativeGmailSlotPending, NATIVE_GMAIL_MAX_ENVELOPE_BYTES } from "./native-gmail-store.js";
import { inspectNativeYouTubeSlotCurrent, inspectNativeYouTubeSlotPending } from "./native-youtube-store.js";

export type NativeGoogleStartupLock = { root: string; lockPath: string; kind: "project" | "vault" | "cache" | "acl" | "youtube-cache" | "oauth-state" | "oauth-master" | "operator-config" | "attempt" | "youtube-attempt" }
  | { root: string; lockPath: string; kind: "youtube-pending" | "vault-pending" | "lifecycle-pending" | "slot-pending" | "youtube-slot-pending"; sha256: string; byteLength: number };
export type NativeGoogleStartupPlan = { version: 1; complete: boolean; reason: string; remainingLocks: number; manifest: NativeGoogleStartupLock[] };
const maxEntries = 2048, maxLocks = 512, maxManifestBytes = 128 * 1024;
const same = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
class StartupFailure extends Error { constructor(readonly code: string) { super(code); } }
function fail(code: string): never { throw new StartupFailure(code); }

export async function readNativeGoogleStartupPlan(source: Record<string, string | undefined>, context: { quiescent: true }): Promise<NativeGoogleStartupPlan> {
  const env = { ...source };
  // Never infer this evidence from a PID, marker contents, timeout or file age.
  if (!context || context.quiescent !== true || Object.keys(context).length !== 1) return { version: 1, complete: false, reason: "GOOGLE_STARTUP_QUIESCENCE", remainingLocks: 0, manifest: [] };
  try {
    let roots = nativeGooglePrivateRoots(env);
    const encryption = await loadNativeGoogleEncryption(env, { bootstrap: false });
    const configuration = encryption.ready ? await createNativeGoogleConfigurationStore({ env, encryption }).readPrivate() : {
      clients: configuredGoogleOAuthClients(env), legacyCoverage: env.PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE === "complete-managed" ? "complete-managed" as const : "unknown" as const,
    };
    if (encryption.ready) { env.PHANTOMFORCE_OAUTH_VAULT_SECRET = encryption.secret; env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = encryption.keyId; }
    env.PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS = JSON.stringify(configuration.clients);
    roots = nativeGooglePrivateRoots(env);
    const manifest: NativeGoogleStartupLock[] = [], paths = new Set<string>();
    const expected = new Map<string, { files: Set<string>; directories: Set<string> }>();
    const directory = (root: string) => { const value = resolve(root); let row = expected.get(value); if (!row) { row = { files: new Set(), directories: new Set() }; expected.set(value, row); } return row; };
    const data = (root: string, name: string) => { directory(root).files.add(name); };
    const child = (root: string, name: string) => { directory(root).directories.add(name); directory(join(root, name)); };
    const add = (root: string, lockPath: string, kind: Exclude<NativeGoogleStartupLock["kind"], "youtube-pending" | "vault-pending" | "lifecycle-pending" | "slot-pending" | "youtube-slot-pending">) => {
      root = resolve(root); lockPath = resolve(lockPath);
      if (!same(dirname(lockPath), root)) fail("GOOGLE_STARTUP_INDEX_INVALID");
      const key = process.platform === "win32" ? lockPath.toLowerCase() : lockPath;
      if (!paths.has(key)) { paths.add(key); manifest.push({ root, lockPath, kind }); if (manifest.length > maxLocks) fail("GOOGLE_STARTUP_CAPACITY"); }
      data(root, basename(lockPath));
    };
    data(roots.base, "oauth-master.dpapi.json"); data(roots.base, "oauth-clients.encrypted.json");
    add(roots.base, join(roots.base, "oauth-master.bootstrap.lock"), "oauth-master");
    add(roots.base, join(roots.base, "oauth-clients.encrypted.json.lock"), "operator-config");
    child(roots.base, "state"); child(roots.base, "attempts"); child(roots.base, "projects");
    add(roots.state, join(roots.state, "pending.lock"), "oauth-state");

    async function existingDirectory(root: string): Promise<boolean> {
      await assertNativeGooglePrivateDirectory(root);
      try {
        const info = await lstat(root), actual = await realpath(root);
        if (!info.isDirectory() || info.isSymbolicLink() || !same(actual, root)) fail("GOOGLE_STARTUP_STORAGE");
        return true;
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    }
    let visited = 0; const existingLocks = new Set<string>();
    async function list(root: string, inspect: (name: string, isDirectory: boolean) => void) {
      if (!await existingDirectory(root)) return;
      const handle = await opendir(root, { bufferSize: 16 });
      try {
        for await (const entry of handle) {
          if (++visited > maxEntries) fail("GOOGLE_STARTUP_CAPACITY");
          const info = await lstat(join(root, entry.name));
          if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024 * 1024))) fail("GOOGLE_STARTUP_STORAGE");
          if (!encryption.ready && info.isFile() && entry.name.endsWith(".json")) fail("GOOGLE_STARTUP_KEY_REQUIRED");
          inspect(entry.name, info.isDirectory());
          if (info.isFile() && entry.name.endsWith(".lock")) existingLocks.add(resolve(root, entry.name));
        }
      } finally { await handle.close().catch(() => undefined); }
    }
    // Fixed global state lock ownership is configured, not inferred from state
    // payloads. Pending records never authorize a tenant or resource here.
    await list(roots.state, (name, isDirectory) => {
      if (!isDirectory && /^[a-f0-9]{64}\.json$/u.test(name)) data(roots.state, name);
    });
    if (encryption.ready) {
      const store = createNativeGmailSlotStore({ root: roots.attempts, env }); let cursor: string | undefined, scanned = 0;
      try {
        do {
          const batch = await store.scanDocuments({ limit: 20, ...(cursor ? { cursor } : {}) });
          scanned += batch.visited; if (batch.unavailable || scanned > maxEntries) fail("GOOGLE_STARTUP_SLOT_STORAGE");
          for (const slot of batch.items) {
            const name = "gslot_" + digest(["native-gmail-slot-tenant-v1", slot.tenantId]) + ".json";
            data(roots.attempts, name); add(roots.attempts, join(roots.attempts, name + ".lock"), "attempt");
          }
          cursor = batch.nextCursor || undefined;
        } while (cursor);
      } finally { await store.close(); }
      const slotPending: string[] = [], youtubeMain: string[] = [], youtubePending: string[] = [];
      await list(roots.attempts, (name, isDirectory) => {
        const match = /^gslot_([a-f0-9]{64})\.json\.pending$/u.exec(name);
        if (!isDirectory && match) slotPending.push(match[1]);
        const youtube = /^yslot_([a-f0-9]{64})\.json(\.pending)?$/u.exec(name);
        if (!isDirectory && youtube) (youtube[2] ? youtubePending : youtubeMain).push(youtube[1]);
      });
      for (const slotDigest of slotPending) {
        const receipt = await inspectNativeGmailSlotPending(slotDigest, { root: roots.attempts, env, quiescent: true });
        if (!receipt) fail("GOOGLE_STARTUP_SLOT_STORAGE");
        const path = resolve(receipt.path), name = basename(path), key = process.platform === "win32" ? path.toLowerCase() : path;
        if (!same(dirname(path), roots.attempts) || name !== "gslot_" + slotDigest + ".json.pending" || paths.has(key)
          || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > NATIVE_GMAIL_MAX_ENVELOPE_BYTES) fail("GOOGLE_STARTUP_INDEX_INVALID");
        const main = path.slice(0, -8);
        data(roots.attempts, basename(main)); add(roots.attempts, main + ".lock", "attempt");
        paths.add(key); manifest.push({ root: roots.attempts, lockPath: path, kind: "slot-pending", sha256: receipt.sha256, byteLength: receipt.byteLength });
        if (manifest.length > maxLocks) fail("GOOGLE_STARTUP_CAPACITY"); data(roots.attempts, name); existingLocks.add(path);
      }
      for (const slotDigest of youtubeMain) {
        const receipt = await inspectNativeYouTubeSlotCurrent(slotDigest, { root: roots.attempts, env, quiescent: true });
        if (!receipt || !same(dirname(receipt.path), roots.attempts) || basename(receipt.path) !== "yslot_" + slotDigest + ".json"
          || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > 786432) fail("GOOGLE_STARTUP_SLOT_STORAGE");
        data(roots.attempts, basename(receipt.path)); add(roots.attempts, receipt.path + ".lock", "youtube-attempt");
      }
      for (const slotDigest of youtubePending) {
        const receipt = await inspectNativeYouTubeSlotPending(slotDigest, { root: roots.attempts, env, quiescent: true });
        if (!receipt) fail("GOOGLE_STARTUP_SLOT_STORAGE");
        const path = resolve(receipt.path), name = basename(path), key = process.platform === "win32" ? path.toLowerCase() : path;
        if (!same(dirname(path), roots.attempts) || name !== "yslot_" + slotDigest + ".json.pending" || paths.has(key)
          || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > 786432) fail("GOOGLE_STARTUP_INDEX_INVALID");
        const main = path.slice(0, -8); data(roots.attempts, basename(main)); add(roots.attempts, main + ".lock", "youtube-attempt");
        paths.add(key); manifest.push({ root: roots.attempts, lockPath: path, kind: "youtube-slot-pending", sha256: receipt.sha256, byteLength: receipt.byteLength });
        if (manifest.length > maxLocks) fail("GOOGLE_STARTUP_CAPACITY"); data(roots.attempts, name); existingLocks.add(path);
      }
    }
    for (const project of roots.projects) {
      child(join(roots.base, "projects"), basename(project.root));
      for (const [name, path] of [["lifecycle", project.lifecycle], ["vault", project.vault], ["cache", project.cache], ["policies", project.policies], ["youtube", project.youtube]]) {
        child(project.root, name); await existingDirectory(path);
      }
      add(project.lifecycle, googleProjectGatePath(project.projectId, project.lifecycle), "project");
      if (!encryption.ready) continue;
      const lifecycle = createGoogleGrantLifecycle({ root: project.lifecycle, env, vault: { root: project.vault, env },
        nativeRegistry: { gmailRoot: roots.attempts },
        registry: { projectId: project.projectId, revision: 1, clientIds: configuration.clients.filter(row => row.projectId === project.projectId).map(row => row.clientId).sort(), legacyCoverage: configuration.legacyCoverage },
        authorize: async () => false, youtube: { root: project.youtube }, mailbox: { root: project.cache, policyRoot: project.policies, authorize: async () => { throw new Error("No mailbox authorization during startup discovery."); } } });
      data(project.lifecycle, basename(lifecycle.journalPath));
      const index = await lifecycle.readStartupLeafLockIndex({ quiescent: true });
      if (index.projectId !== project.projectId) fail("GOOGLE_STARTUP_INDEX_INVALID");
      for (const path of index.locks) {
        const parent = dirname(path), name = basename(path);
        const kind = same(parent, project.vault) && /^ggc_[a-f0-9]{64}\.json\.lock$/u.test(name) ? "vault"
          : same(parent, project.cache) && /^[a-f0-9]{64}\.json\.lock$/u.test(name) ? "cache"
          : same(parent, project.policies) && /^gpolicy_[a-f0-9]{64}\.json\.lock$/u.test(name) ? "acl"
          : same(parent, project.youtube) && /^youtube_[a-f0-9]{64}\.json\.lock$/u.test(name) ? "youtube-cache" : null;
        if (!kind) fail("GOOGLE_STARTUP_INDEX_INVALID"); add(parent, path, kind); data(parent, name.slice(0, -5));
      }
      for (const receipt of index.pending) {
        const path = resolve(receipt.path), name = basename(path), key = process.platform === "win32" ? path.toLowerCase() : path, kind: "vault-pending" | "youtube-pending" = "kind" in receipt && receipt.kind === "vault-pending" ? "vault-pending" : "youtube-pending",
          storageRoot = kind === "vault-pending" ? project.vault : project.youtube, maximum = kind === "vault-pending" ? 2 * 1024 * 1024 : 12 * 1024 * 1024;
        if (!same(dirname(path), storageRoot) || !(kind === "vault-pending" ? /^ggc_[a-f0-9]{64}\.json\.pending$/u : /^youtube_[a-f0-9]{64}\.json\.pending$/u).test(name)
          || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > maximum
          || !index.locks.some(lock => same(lock, path.slice(0, -8) + ".lock")) || paths.has(key)) fail("GOOGLE_STARTUP_INDEX_INVALID");
        paths.add(key); manifest.push({ root: storageRoot, lockPath: path, kind, sha256: receipt.sha256, byteLength: receipt.byteLength });
        if (manifest.length > maxLocks) fail("GOOGLE_STARTUP_CAPACITY"); data(storageRoot, name); existingLocks.add(path);
      }
      if (index.journalPending) {
        const receipt = index.journalPending, path = resolve(receipt.path), name = basename(path), key = process.platform === "win32" ? path.toLowerCase() : path;
        if (!same(path, lifecycle.journalPath + ".pending") || !same(dirname(path), project.lifecycle) || !/^gproject_[a-f0-9]{64}\.json\.pending$/u.test(name)
          || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.byteLength) || receipt.byteLength < 1 || receipt.byteLength > 4 * 1024 * 1024 || paths.has(key)) fail("GOOGLE_STARTUP_INDEX_INVALID");
        paths.add(key); manifest.push({ root: project.lifecycle, lockPath: path, kind: "lifecycle-pending", sha256: receipt.sha256, byteLength: receipt.byteLength });
        if (manifest.length > maxLocks) fail("GOOGLE_STARTUP_CAPACITY"); data(project.lifecycle, name); existingLocks.add(path);
      }
    }
    for (const [root, row] of expected) await list(root, (name, isDirectory) => {
      if (isDirectory ? !row.directories.has(name) : !row.files.has(name)) fail(name.endsWith(".lock") ? "GOOGLE_STARTUP_UNPROVEN_LOCK" : "GOOGLE_STARTUP_UNKNOWN_ENTRY");
    });
    manifest.sort((a, b) => a.lockPath.localeCompare(b.lockPath));
    if (Buffer.byteLength(JSON.stringify(manifest)) > maxManifestBytes) fail("GOOGLE_STARTUP_CAPACITY");
    return { version: 1, complete: true, reason: "GOOGLE_STARTUP_PLANNED", remainingLocks: existingLocks.size, manifest };
  } catch (error) {
    return { version: 1, complete: false, reason: error instanceof StartupFailure ? error.code : "GOOGLE_STARTUP_PRIVATE_STORAGE", remainingLocks: 0, manifest: [] };
  }
}
