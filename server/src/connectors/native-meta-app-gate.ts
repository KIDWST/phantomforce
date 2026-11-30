/** Internal Meta app serialization. This is not actor or provider authority. */
import { createHash } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { fstatSync, lstatSync, realpathSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertNativeGooglePrivateDirectory } from "./google-private-storage.js";

declare const gateBrand: unique symbol;
export type NativeMetaAppGate = Readonly<{ [gateBrand]: true }>;
const gates = new WeakMap<object, { live: boolean; appId: string; root: string; path: string; fd: number; dev: number; ino: number }>();
const queues = new Map<string, Promise<unknown>>();
function denied(): never { throw Object.assign(new Error("A current private Meta app gate is required."), { code: "META_GATE_REQUIRED", statusCode: 409 }); }
export function nativeMetaAppDigest(appId: string) { if (!/^[1-9][0-9]{0,79}$/u.test(appId)) denied(); return createHash("sha256").update(JSON.stringify(["phantomforce.meta-app.v1", appId])).digest("hex"); }
export function nativeMetaAppGatePath(root: string, appId: string) { return join(resolve(root), "meta_app_" + nativeMetaAppDigest(appId) + ".lock"); }
export function assertNativeMetaAppGate(value: unknown, expected: { root: string; appId: string }) {
  const saved = value && typeof value === "object" ? gates.get(value) : undefined;
  if (!saved?.live || saved.appId !== expected.appId || saved.root !== resolve(expected.root)) denied();
  try { const root = realpathSync(saved.root); if (process.platform === "win32" ? root.toLowerCase() !== saved.root.toLowerCase() : root !== saved.root) denied();
    for (const current of [fstatSync(saved.fd), lstatSync(saved.path)]) if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size !== 0 || current.dev !== saved.dev || current.ino !== saved.ino) denied();
    const path = realpathSync(saved.path); if (process.platform === "win32" ? path.toLowerCase() !== saved.path.toLowerCase() : path !== saved.path) denied();
  } catch { denied(); }
}
/** Non-reentrant. All provider requests happen after this callback has ended. */
export async function withNativeMetaAppGate<T>(input: { root: string; appId: string }, work: (gate: NativeMetaAppGate) => Promise<T>): Promise<T> {
  const root = resolve(input.root), appId = input.appId, path = nativeMetaAppGatePath(root, appId), key = process.platform === "win32" ? path.toLowerCase() : path;
  const prior = queues.get(key) || Promise.resolve();
  const current = prior.catch(() => undefined).then(async () => {
    await assertNativeGooglePrivateDirectory(root); await mkdir(root, { recursive: true, mode: 0o700 }); await assertNativeGooglePrivateDirectory(root);
    const deadline = performance.now() + 5000; let handle;
    while (!handle) {
      try { handle = await open(path, "wx", 0o600); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) throw Object.assign(new Error("Meta app lifecycle is busy."), { code: "META_BUSY", statusCode: 503 }); await delay(15); }
    }
    const opened = await handle.stat(), state = { live: true, appId, root, path, fd: handle.fd, dev: opened.dev, ino: opened.ino }, gate = Object.freeze(Object.create(null)) as NativeMetaAppGate;
    gates.set(gate, state);
    try { assertNativeMetaAppGate(gate, { root, appId }); return await work(gate); }
    finally {
      try { assertNativeMetaAppGate(gate, { root, appId }); state.live = false; unlinkSync(path); }
      finally { state.live = false; await handle.close(); }
    }
  });
  queues.set(key, current);
  try { return await current; } finally { if (queues.get(key) === current) queues.delete(key); }
}
