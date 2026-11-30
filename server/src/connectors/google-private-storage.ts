/** Path-only native Google storage boundary. No OAuth, vault or runtime imports. */
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export function assertNativeGooglePrivateBase(input: string, additionalCodeRoots: string[] = []) {
  const base = resolve(input), server = resolve(dirname(fileURLToPath(import.meta.url)), "../.."), repo = resolve(server, "..");
  const roots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live"), ...additionalCodeRoots.map(value => resolve(value))];
  if (roots.some(root => { const difference = relative(root, base); return difference === "" || (difference !== ".." && !difference.startsWith(".." + sep) && !isAbsolute(difference)); })) {
    throw Object.assign(new Error("Native Google data must use a server-private directory outside application code and public roots."), { code: "NATIVE_GOOGLE_PRIVATE_ROOT_INVALID", statusCode: 503 });
  }
  return base;
}
export async function assertNativeGooglePrivateDirectory(base: string) {
  assertNativeGooglePrivateBase(base);
  if (!isAbsolute(base)) throw Object.assign(new Error("Private Google storage needs review."), { code: "GOOGLE_KEY_STORAGE", statusCode: 503 });
  let target = resolve(base);
  while (true) {
    try {
      const stats = await lstat(target), actual = resolve(await realpath(target));
      const same = process.platform === "win32" ? actual.toLowerCase() === target.toLowerCase() : actual === target;
      if (!stats.isDirectory() || stats.isSymbolicLink() || !same) throw Object.assign(new Error("Private Google storage needs review."), { code: "GOOGLE_KEY_STORAGE", statusCode: 503 });
      assertNativeGooglePrivateBase(actual); return;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(target); if (parent === target) throw Object.assign(new Error("Private Google storage needs review."), { code: "GOOGLE_KEY_STORAGE", statusCode: 503 }); target = parent;
  }
}
