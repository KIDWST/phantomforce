/** Private Meta inventory and startup-only recovery planning. Envelope headers
 * are candidates, never authentication. Only the core decrypts app documents. */
import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { nativeMetaAppDigest, nativeMetaAppGatePath } from "./native-meta-app-gate.js";
import { inspectNativeMetaApplication } from "./native-meta-foundation.js";
import { NATIVE_META_LIMITS } from "./native-meta-contracts.js";
import { loadNativeMetaEncryption } from "./native-meta-encryption.js";
import { assertNativeMetaPrivateDirectory, nativeMetaPrivateRoots } from "./native-meta-paths.js";

export type NativeMetaAppCandidates = { complete: boolean; reason: string; appId: string | null; appPath: string | null; files: string[] };
export type NativeMetaStartupEntry = { root: string; lockPath: string; kind: "meta-app" | "meta-master" | "meta-configuration" }
  | { root: string; lockPath: string; kind: "meta-pending"; sha256: string; byteLength: number };
export type NativeMetaStartupPlan = { version: 1; complete: boolean; encryptionReady: boolean; reason: string; remainingLocks: number; manifest: NativeMetaStartupEntry[] };
const samePath = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const regular = (value: Stats, maximum: number) => value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.size <= maximum;
const sameFile = (a: Stats, b: Stats, maximum: number) => regular(b, maximum) && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
function fail(): never { throw new Error("META_STARTUP_INCOMPLETE"); }
async function directoryFiles(root: string): Promise<string[]> {
  await assertNativeMetaPrivateDirectory(root); let before: Stats;
  try { before = await lstat(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  if (!before.isDirectory() || before.isSymbolicLink() || !samePath(await realpath(root), root)) fail();
  const names: string[] = [], directory = await opendir(root, { bufferSize: 16 });
  try { for await (const entry of directory) { if (names.length >= 128 || entry.isSymbolicLink()) fail(); names.push(entry.name); } }
  finally { await directory.close().catch(() => undefined); }
  const after = await lstat(root); if (!after.isDirectory() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) fail();
  await assertNativeMetaPrivateDirectory(root); return names.sort();
}
async function pinnedHeader(path: string) {
  let handle;
  try { const before = await lstat(path); if (!regular(before, NATIVE_META_LIMITS.encodedAppBytes) || !samePath(await realpath(path), path)) fail();
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = await handle.stat(); if (!sameFile(before, opened, NATIVE_META_LIMITS.encodedAppBytes)) fail();
    const buffers: Buffer[] = []; let size = 0;
    while (true) { const buffer = Buffer.alloc(65536), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break; size += part.bytesRead; if (size > NATIVE_META_LIMITS.encodedAppBytes) fail(); buffers.push(buffer.subarray(0, part.bytesRead)); }
    if (!sameFile(opened, await handle.stat(), NATIVE_META_LIMITS.encodedAppBytes) || !sameFile(opened, await lstat(path), NATIVE_META_LIMITS.encodedAppBytes)) fail();
    await assertNativeMetaPrivateDirectory(dirname(path)); const header: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(buffers)));
    if (!header || typeof header !== "object" || Array.isArray(header) || (header as { version?: unknown }).version !== 1 || typeof (header as { appId?: unknown }).appId !== "string" || !/^[1-9][0-9]{0,79}$/u.test((header as { appId: string }).appId)) fail();
    return (header as { appId: string }).appId;
  } finally { await handle?.close(); }
}
/** Read-only, no key/bootstrap/default creation. Returned appId is UNTRUSTED
 * until inspectNativeMetaApplicationMetadata/core custody authenticates it. */
export async function readNativeMetaAppCandidates(appsRoot: string): Promise<NativeMetaAppCandidates> {
  const root = resolve(appsRoot);
  try { const files = await directoryFiles(root), envelopes = files.filter(file => /^meta_app_[a-f0-9]{64}\.json(?:\.pending)?$/u.test(file)), ids = new Set<string>();
    if (files.length > 3 || files.some(file => !/^meta_app_[a-f0-9]{64}(?:\.lock|\.json(?:\.pending)?)$/u.test(file))
      || new Set(files.map(file => file.slice(0, 73))).size > 1) fail();
    for (const file of envelopes) { const id = await pinnedHeader(join(root, file)), expected = "meta_app_" + nativeMetaAppDigest(id) + ".json";
      if (file !== expected && file !== expected + ".pending") fail(); ids.add(id); }
    if (ids.size > 1 || files.length && ids.size === 0) fail(); const appId = [...ids][0] || null;
    if (appId) { const stem = "meta_app_" + nativeMetaAppDigest(appId); if (files.some(file => ![stem + ".json", stem + ".json.pending", stem + ".lock"].includes(file))) fail();
      for (const file of files.filter(file => file.endsWith(".lock"))) { const info = await lstat(join(root, file)); if (!regular(info, 2048) || !samePath(await realpath(join(root, file)), join(root, file))) fail(); } }
    if (JSON.stringify(await directoryFiles(root)) !== JSON.stringify(files)) fail();
    return { complete: true, reason: "META_INVENTORY_CANDIDATE", appId, appPath: appId ? join(root, "meta_app_" + nativeMetaAppDigest(appId) + ".json") : null, files };
  } catch { return { complete: false, reason: "META_INVENTORY_INCOMPLETE", appId: null, appPath: null, files: [] }; }
}
/** Caller holds the deployment startup mutex and has stopped every writer.
 * bootstrap=true is permitted only in this trusted startup path; the key loader
 * independently refuses replacement keys whenever any existing data remains. */
export async function readNativeMetaStartupPlan(source: Record<string, string | undefined>, input: { quiescent: true; bootstrap?: boolean }): Promise<NativeMetaStartupPlan> {
  const env = { ...source }, quiescent = input?.quiescent === true, bootstrap = input?.bootstrap === true;
  const denied = (reason = "META_STARTUP_INCOMPLETE"): NativeMetaStartupPlan => ({ version: 1, complete: false, encryptionReady: false, reason, remainingLocks: 0, manifest: [] });
  if (!quiescent || Object.keys(input).some(key => !["quiescent", "bootstrap"].includes(key)) || input.bootstrap !== undefined && typeof input.bootstrap !== "boolean") return denied("META_STARTUP_QUIESCENCE");
  try {
    const roots = nativeMetaPrivateRoots(env), baseFiles = await directoryFiles(roots.base), knownBase = ["apps", basename(roots.key), basename(roots.bootstrapLock), basename(roots.configurationLock)];
    if (baseFiles.some(file => !knownBase.includes(file))) fail();
    const manifest: NativeMetaStartupEntry[] = [];
    for (const [path, kind] of [[roots.bootstrapLock, "meta-master"], [roots.configurationLock, "meta-configuration"]] as const) if (baseFiles.includes(basename(path))) {
      const info = await lstat(path); if (!regular(info, 2048) || !samePath(await realpath(path), path)) fail(); manifest.push({ root: roots.base, lockPath: path, kind }); }
    if (baseFiles.includes(basename(roots.key))) { const info = await lstat(roots.key); if (!regular(info, 65536) || !samePath(await realpath(roots.key), roots.key)) fail(); }
    const candidates = await readNativeMetaAppCandidates(roots.apps); if (!candidates.complete) fail();
    let encryption = await loadNativeMetaEncryption(env, { bootstrap: false });
    if (bootstrap && !encryption.ready && manifest.length === 0 && candidates.appId === null) encryption = await loadNativeMetaEncryption(env, { bootstrap: true });
    if (candidates.appId !== null) {
      if (!encryption.ready) return denied("META_STARTUP_ORIGINAL_KEY_REQUIRED");
      const inspection = await inspectNativeMetaApplication({ root: roots.apps, appId: candidates.appId, encryption, quiescent: true });
      if (!inspection || !samePath(inspection.path, candidates.appPath!) || !samePath(inspection.lockPath, nativeMetaAppGatePath(roots.apps, candidates.appId))) fail();
      if (candidates.files.includes(basename(inspection.lockPath))) manifest.push({ root: roots.apps, lockPath: inspection.lockPath, kind: "meta-app" });
      if (inspection.pending) {
        if (!samePath(inspection.pending.path, inspection.path + ".pending") || !/^[a-f0-9]{64}$/u.test(inspection.pending.sha256) || !Number.isSafeInteger(inspection.pending.byteLength) || inspection.pending.byteLength < 1 || inspection.pending.byteLength > NATIVE_META_LIMITS.encodedAppBytes) fail();
        manifest.push({ root: roots.apps, lockPath: inspection.pending.path, kind: "meta-pending", sha256: inspection.pending.sha256, byteLength: inspection.pending.byteLength });
      }
      if (candidates.files.includes(basename(inspection.path) + ".pending") !== Boolean(inspection.pending)) fail();
    }
    if (manifest.length > 512 || Buffer.byteLength(JSON.stringify(manifest)) > 128 * 1024) fail();
    const finalCandidates = await readNativeMetaAppCandidates(roots.apps), expectedBase = [...new Set([...baseFiles, ...(encryption.created ? [basename(roots.key)] : [])])].sort();
    if (!finalCandidates.complete || finalCandidates.appId !== candidates.appId || JSON.stringify(finalCandidates.files) !== JSON.stringify(candidates.files)
      || JSON.stringify(await directoryFiles(roots.base)) !== JSON.stringify(expectedBase)) fail();
    return { version: 1, complete: true, encryptionReady: encryption.ready, reason: encryption.ready ? "META_STARTUP_COMPLETE" : "META_STARTUP_KEY_UNCONFIGURED", remainingLocks: manifest.length, manifest };
  } catch { return denied(); }
}
