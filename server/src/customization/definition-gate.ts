/** One canonical parent gate for published definitions and their manual records.
 * Never acquire it from a record leaf or a permission callback. */
import { createHash } from "node:crypto";
import { constants, fstatSync, lstatSync, readSync, realpathSync, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), queues = new Map<string, Promise<unknown>>();
const canonical = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
const codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")];
const publicRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(value => canonical(join(root, value))));
export class WorkspaceDefinitionError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 503) {
    super(code === "CUSTOM_RECORDS_CONFLICT" ? "The record or published definition changed. Refresh before saving."
      : code === "CUSTOM_RECORDS_INPUT" ? "Check the record fields."
      : code === "CUSTOM_RECORDS_NOT_FOUND" ? "This record type or record is unavailable."
      : code === "CUSTOM_RECORDS_AUTHORITY" ? "Current workspace permission is required."
      : code === "CUSTOM_RECORDS_CAPACITY" ? "The workspace record storage limit has been reached."
      : "Workspace definitions or saved records could not be verified. Saved data was preserved.");
  }
}
export function definitionFailure(code = "CUSTOM_RECORDS_STORAGE", status = 503): never { throw new WorkspaceDefinitionError(code, status); }
export function exactDefinitionTenant(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(value); }
export function definitionRoot(override?: string) {
  const root = resolve(override || process.env.PHANTOMFORCE_CUSTOMIZATION_DIR || join(repo, "server/.local/customization")), key = canonical(root);
  if (codeRoots.some(value => key === canonical(value)) || publicRoots.some(value => key === value || key.startsWith(value + sep))) definitionFailure();
  return root;
}
export function configurationDocumentPath(tenantId: string, root?: string) { if (!exactDefinitionTenant(tenantId)) definitionFailure("CUSTOM_RECORDS_INPUT", 400); return join(definitionRoot(root), tenantId + ".json"); }
export function customRecordsDocumentPath(tenantId: string, root?: string) {
  configurationDocumentPath(tenantId, root);
  return join(definitionRoot(root), "custom-records", "records_" + createHash("sha256").update(JSON.stringify(["custom-records-v1", tenantId])).digest("hex") + ".json");
}
export function hostedIntakeWorkflowsDocumentPath(tenantId: string, root?: string) {
  configurationDocumentPath(tenantId, root);
  return join(definitionRoot(root), "hosted-intake-workflows", "workflows_" + createHash("sha256").update(JSON.stringify(["hosted-intake-workflows-v1", tenantId])).digest("hex") + ".json");
}
export async function assertDefinitionDirectory(path: string) {
  const target = resolve(path); definitionRoot(target); let current = target;
  while (true) { try { const info = await lstat(current); if (!info.isDirectory() || info.isSymbolicLink() || canonical(await realpath(current)) !== canonical(current)) definitionFailure(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent; }
  for (const served of [...codeRoots, ...publicRoots]) { let actual: string; try { actual = canonical(await realpath(served)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    const key = canonical(target); if (key === actual || publicRoots.includes(served) && key.startsWith(actual + sep)) definitionFailure(); }
}
export function assertDefinitionDirectorySync(path: string) {
  const target = resolve(path); definitionRoot(target); let current = target;
  while (true) { const info = lstatSync(current); if (!info.isDirectory() || info.isSymbolicLink() || canonical(realpathSync(current)) !== canonical(current)) definitionFailure(); const parent = dirname(current); if (parent === current) break; current = parent; }
  for (const served of [...codeRoots, ...publicRoots]) { let actual: string; try { actual = canonical(realpathSync(served)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    const key = canonical(target); if (key === actual || publicRoots.includes(served) && key.startsWith(actual + sep)) definitionFailure(); }
}
const regular = (info: Stats, limit: number) => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size <= limit;
const same = (a: Stats, b: Stats, limit: number) => regular(b, limit) && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const signature = (info: Stats) => JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
const readMetadata = new WeakMap<object, string>();
export async function readDefinitionJson(path: string, limit: number): Promise<unknown | null> {
  let handle, existed = false;
  try { await assertDefinitionDirectory(dirname(path)); const before = await lstat(path); existed = true; if (!regular(before, limit)) definitionFailure();
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = await handle.stat(); if (!same(before, opened, limit)) definitionFailure();
    const chunks: Buffer[] = []; let bytes = 0;
    while (true) { const chunk = Buffer.alloc(32768), part = await handle.read(chunk, 0, chunk.length, null); if (!part.bytesRead) break; bytes += part.bytesRead; if (bytes > limit) definitionFailure(); chunks.push(chunk.subarray(0, part.bytesRead)); }
    if (!same(opened, await handle.stat(), limit) || !same(opened, await lstat(path), limit) || canonical(await realpath(path)) !== canonical(path)) definitionFailure();
    await assertDefinitionDirectory(dirname(path)); const parsed: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (parsed && typeof parsed === "object") readMetadata.set(parsed, signature(opened)); return parsed;
  } catch (error) { if (!existed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof WorkspaceDefinitionError) throw error; return definitionFailure(); }
  finally { await handle?.close(); }
}
/** Final synchronous publication fence after the last fresh authority await. */
export function definitionFileSignature(path: string) {
  try { const info = lstatSync(path); if (!regular(info, 32 * 1024 * 1024)) definitionFailure(); return signature(info); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export type WorkspaceDefinitionGate = object;
type Scope = { tenantId: string; root: string; live: boolean };
const gates = new WeakMap<object, Scope>();
export function assertWorkspaceDefinitionGate(gate: WorkspaceDefinitionGate, tenantId: string, root?: string) {
  const scope = gates.get(gate); if (!scope?.live || scope.tenantId !== tenantId || canonical(scope.root) !== canonical(definitionRoot(root))) definitionFailure();
}
export async function withWorkspaceDefinitionGate<T>(options: { tenantId: string; root?: string }, work: (gate: WorkspaceDefinitionGate) => Promise<T>): Promise<T> {
  const tenantId = options.tenantId, root = definitionRoot(options.root), path = configurationDocumentPath(tenantId, root), key = canonical(path), previous = queues.get(key) || Promise.resolve();
  const running = previous.catch(() => undefined).then(async () => {
    await assertDefinitionDirectory(root); await mkdir(root, { recursive: true, mode: 0o700 }); await assertDefinitionDirectory(root);
    const lockPath = path + ".lock", deadline = performance.now() + 3000; let lock;
    while (!lock) { try { lock = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || performance.now() >= deadline) definitionFailure(); await delay(15); } }
    const info = await lock.stat(), gate = Object.freeze({}), scope: Scope = { tenantId, root, live: true }; gates.set(gate, scope);
    try { return await work(gate); }
    finally { scope.live = false; try { const current = await lstat(lockPath); if (!current.isFile() || current.isSymbolicLink() || current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1) definitionFailure(); await lock.close(); await unlink(lockPath); } finally { await lock.close().catch(() => undefined); } }
  });
  queues.set(key, running); try { return await running; } finally { if (queues.get(key) === running) queues.delete(key); }
}
/** A deterministic pending file is never promoted after an interrupted write.
 * Callers authenticate scope/schema and a current-or-next revision before discard. */
export async function writeDefinitionJson(gate: WorkspaceDefinitionGate, options: { tenantId: string; root?: string; path: string; value: unknown; limit: number;
  validatePending: (value: unknown) => void; beforeCommit?: () => Promise<unknown> }) {
  const { tenantId, path, value, limit, validatePending, beforeCommit } = options, root = definitionRoot(options.root);
  const assert = () => { assertWorkspaceDefinitionGate(gate, tenantId, root); if (![configurationDocumentPath(tenantId, root), customRecordsDocumentPath(tenantId, root), hostedIntakeWorkflowsDocumentPath(tenantId, root)].some(file => canonical(file) === canonical(path))) definitionFailure(); };
  assert(); await assertDefinitionDirectory(dirname(path)); await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await assertDefinitionDirectory(dirname(path));
  const pendingPath = path + ".pending", pending = await readDefinitionJson(pendingPath, limit);
  if (pending !== null) { validatePending(pending); assert(); if (typeof pending !== "object" || definitionFileSignature(pendingPath) !== readMetadata.get(pending)) definitionFailure(); await unlink(pendingPath); }
  const bytes = Buffer.from(JSON.stringify(value) + "\n"); if (bytes.length > limit) definitionFailure("CUSTOM_RECORDS_CAPACITY", 409);
  let owned = false, handle: Awaited<ReturnType<typeof open>> | undefined, identity: Stats | undefined;
  const sameIdentity = () => { if (!handle || !identity) return false; try { const current = lstatSync(pendingPath), opened = fstatSync(handle.fd); return regular(current, limit) && regular(opened, limit) && current.dev === identity.dev && current.ino === identity.ino && opened.dev === identity.dev && opened.ino === identity.ino; } catch { return false; } };
  try { handle = await open(pendingPath, "wx+", 0o600); owned = true; identity = await handle.stat(); await handle.writeFile(bytes); await handle.sync();
    await assertDefinitionDirectory(dirname(path)); const current = await readDefinitionJson(pendingPath, limit); if (JSON.stringify(current) !== JSON.stringify(value)) { owned = false; definitionFailure(); }
    const published = await handle.stat();
    if (beforeCommit) await beforeCommit();
    // No await between final authority and the same-file, bounded-byte check.
    assert(); assertDefinitionDirectorySync(dirname(path));
    if (!sameIdentity() || !same(published, fstatSync(handle.fd), limit) || !same(published, lstatSync(pendingPath), limit)) { owned = false; definitionFailure(); }
    let position = 0;
    while (position < bytes.length) { const buffer = Buffer.alloc(Math.min(32768, bytes.length - position)), count = readSync(handle.fd, buffer, 0, buffer.length, position);
      if (!count || !bytes.subarray(position, position + count).equals(buffer.subarray(0, count))) { owned = false; definitionFailure(); } position += count; }
    if (published.size !== bytes.length || !same(published, fstatSync(handle.fd), limit) || !same(published, lstatSync(pendingPath), limit)) { owned = false; definitionFailure(); }
    await rename(pendingPath, path); owned = false;
  } finally { if (owned && sameIdentity()) { try { await unlink(pendingPath); } catch { /* A busy owned artifact remains for controlled repair. */ } } await handle?.close(); }
}
