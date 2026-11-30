/** Dedicated custody for existing generic social connectors. Provider purpose is
 * preserved; this namespace does not authorize native Google, Meta or Accounts. */
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstatSync, realpathSync, readdirSync } from "node:fs";
import { assertNativeGooglePrivateBase, assertNativeGooglePrivateDirectory } from "./google-private-storage.js";

export const LEGACY_SOCIAL_STORE_ID = "c291cmNlLWxpbmVhZ2UtY3VzdG9keS1zdG9yZS12MQE";
export function legacySocialPrivateRoots(source: Record<string, string | undefined> = process.env) {
  const env = { ...source }, local = env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const raw = env.PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR || join(local, "PhantomForce", "social-legacy");
  if (!isAbsolute(raw) || raw.includes("\0")) throw Object.assign(new Error("Private social storage needs review."), { code: "SOCIAL_KEY_STORAGE", statusCode: 503 });
  const base = assertNativeGooglePrivateBase(raw);
  const within = (a: string, b: string) => { const path = relative(a, b); return path === "" || !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep); };
  for (const other of [env.PHANTOMFORCE_GOOGLE_DATA_DIR || join(local, "PhantomForce", "google-native"), env.PHANTOMFORCE_META_DATA_DIR || join(local, "PhantomForce", "meta-native")])
    if (within(base, resolve(other)) || within(resolve(other), base)) throw Object.assign(new Error("Social custody requires its own private root."), { code: "SOCIAL_KEY_STORAGE", statusCode: 503 });
  return { base, store: join(base, "social-connections.v2.json"), key: join(base, "social-master.dpapi.json"), bootstrapLock: join(base, "social-master.bootstrap.lock"), migrationLock: join(base, "social-migration.lock"), legacy: join(resolve(env.PHANTOMFORCE_SOCIAL_DATA_DIR || env.PHANTOMFORCE_DATA_DIR || ".phantom"), "social-connections.json") };
}
export async function assertLegacySocialPrivateDirectory(root: string) {
  try { await assertNativeGooglePrivateDirectory(root); }
  catch { throw Object.assign(new Error("Private social storage needs review."), { code: "SOCIAL_KEY_STORAGE", statusCode: 503 }); }
}
export function assertLegacySocialPrivateDirectorySync(root: string) {
  let path = assertNativeGooglePrivateBase(root);
  while (true) {
    try { const stat = lstatSync(path), actual = realpathSync(path); if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path)) throw new Error("private_path"); assertNativeGooglePrivateBase(actual); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Object.assign(new Error("Private social storage needs review."), { code: "SOCIAL_KEY_STORAGE", statusCode: 503 }); }
    const parent = dirname(path); if (parent === path) throw new Error("SOCIAL_KEY_STORAGE"); path = parent;
  }
}
export function assertLegacySocialRuntimeInventory(roots: ReturnType<typeof legacySocialPrivateRoots>) {
  assertLegacySocialPrivateDirectorySync(roots.base); let names: string[]; try { names = readdirSync(roots.base); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const hash = createHash("sha256").update(JSON.stringify(["phantomforce.legacy-social-store.v1", LEGACY_SOCIAL_STORE_ID])).digest("hex");
  const known = new Set(["social-master.dpapi.json", "social-connections.v2.json", "social-connections.v2.json.pending", "social_" + hash + ".lock"]);
  if (names.length > known.size || names.some(name => !known.has(name))) throw Object.assign(new Error("Unknown private social data requires controlled recovery."), { code: "SOCIAL_RECOVERY_REQUIRED", statusCode: 503 });
}
