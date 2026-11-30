/** Internal Legacy social app serialization. This is not actor or provider authority. */
import { createHash } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { fstatSync, lstatSync, realpathSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";

declare const gateBrand: unique symbol;
export type LegacySocialGate = Readonly<{ [gateBrand]: true }>;
const gates = new WeakMap<object, { live: boolean; storeId: string; root: string; path: string; fd: number; dev: number; ino: number }>();
const queues = new Map<string, Promise<unknown>>();
function denied(): never { throw Object.assign(new Error("A current private Legacy social app gate is required."), { code: "SOCIAL_GATE_REQUIRED", statusCode: 409 }); }
export function legacySocialStoreDigest(storeId: string) { if (!/^[A-Za-z0-9_-]{43}$/u.test(storeId)) denied(); return createHash("sha256").update(JSON.stringify(["phantomforce.legacy-social-store.v1", storeId])).digest("hex"); }
export function legacySocialGatePath(root: string, storeId: string) { return join(resolve(root), "social_" + legacySocialStoreDigest(storeId) + ".lock"); }
export function assertLegacySocialGate(value: unknown, expected: { root: string; storeId: string }) {
  const saved = value && typeof value === "object" ? gates.get(value) : undefined;
  if (!saved?.live || saved.storeId !== expected.storeId || saved.root !== resolve(expected.root)) denied();
  try { const root = realpathSync(saved.root); if (process.platform === "win32" ? root.toLowerCase() !== saved.root.toLowerCase() : root !== saved.root) denied();
    for (const current of [fstatSync(saved.fd), lstatSync(saved.path)]) if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size !== 0 || current.dev !== saved.dev || current.ino !== saved.ino) denied();
    const path = realpathSync(saved.path); if (process.platform === "win32" ? path.toLowerCase() !== saved.path.toLowerCase() : path !== saved.path) denied();
  } catch { denied(); }
}
/** Non-reentrant. All provider requests happen after this callback has ended. */
export async function withLegacySocialGate<T>(input: { root: string; storeId: string }, work: (gate: LegacySocialGate) => Promise<T>): Promise<T> {
  const root = resolve(input.root), storeId = input.storeId, path = legacySocialGatePath(root, storeId), key = process.platform === "win32" ? path.toLowerCase() : path;
  const prior = queues.get(key) || Promise.resolve();
  const current = prior.catch(() => undefined).then(async () => {
    await assertNativeGooglePrivateDirectory(root); await mkdir(root, { recursive: true, mode: 0o700 }); await assertNativeGooglePrivateDirectory(root);
    const deadline = performance.now() + 5000; let handle;
    while (!handle) {
      try { handle = await open(path, "wx", 0o600); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) throw Object.assign(new Error("Legacy social app lifecycle is busy."), { code: "SOCIAL_BUSY", statusCode: 503 }); await delay(15); }
    }
    const opened = await handle.stat(), state = { live: true, storeId, root, path, fd: handle.fd, dev: opened.dev, ino: opened.ino }, gate = Object.freeze(Object.create(null)) as LegacySocialGate;
    gates.set(gate, state);
    try { assertLegacySocialGate(gate, { root, storeId }); return await work(gate); }
    finally {
      try { assertLegacySocialGate(gate, { root, storeId }); state.live = false; unlinkSync(path); }
      finally { state.live = false; await handle.close(); }
    }
  });
  queues.set(key, current);
  try { return await current; } finally { if (queues.get(key) === current) queues.delete(key); }
}
