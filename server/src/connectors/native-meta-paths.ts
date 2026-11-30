/** Path-only Meta storage boundary. No provider calls or implicit creation. */
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { assertNativeGooglePrivateBase, assertNativeGooglePrivateDirectory } from "./google-private-storage.js";

export function nativeMetaPrivateRoots(source: Record<string, string | undefined> = process.env) {
  const env = { ...source }, local = env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), raw = env.PHANTOMFORCE_META_DATA_DIR || join(local, "PhantomForce", "meta-native");
  if (!isAbsolute(raw) || raw.includes("\0")) throw Object.assign(new Error("Private Meta storage needs administrator review."), { code: "META_KEY_STORAGE", statusCode: 503 });
  const base = assertNativeGooglePrivateBase(raw), google = resolve(env.PHANTOMFORCE_GOOGLE_DATA_DIR || join(local, "PhantomForce", "google-native"));
  const within = (left: string, right: string) => { const difference = relative(left, right); return difference === "" || !isAbsolute(difference) && difference !== ".." && !difference.startsWith(".." + sep); };
  if (within(base, google) || within(google, base)) throw Object.assign(new Error("Meta and Google storage require separate private roots."), { code: "META_KEY_STORAGE", statusCode: 503 });
  return { base, apps: join(base, "apps"), key: join(base, "meta-master.dpapi.json"), bootstrapLock: join(base, "meta-master.bootstrap.lock"), configurationLock: join(base, "meta-configuration.lock") };
}

export async function assertNativeMetaPrivateDirectory(root: string) {
  try { await assertNativeGooglePrivateDirectory(root); }
  catch { throw Object.assign(new Error("Private Meta storage needs administrator review."), { code: "META_KEY_STORAGE", statusCode: 503 }); }
}
