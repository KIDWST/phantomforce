/** Server-private path inventory only. Does not create directories, read secrets,
 * generate keys, or infer a Cloud project from a client ID. */
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { configuredGoogleOAuthClients } from "./google-oauth-client.js";

/** Lexical guard. Startup must additionally validate existing ancestor realpaths
 * and reject junction/reparse aliases before creating a private key or payload. */
export function assertNativeGooglePrivateBase(input: string, additionalCodeRoots: string[] = []) {
  const base = resolve(input), server = resolve(dirname(fileURLToPath(import.meta.url)), "../.."), repo = resolve(server, "..");
  const roots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live"), ...additionalCodeRoots.map(value => resolve(value))];
  if (roots.some(root => { const difference = relative(root, base); return difference === "" || (difference !== ".." && !difference.startsWith(".." + sep) && !isAbsolute(difference)); })) {
    throw Object.assign(new Error("Native Google data must use a server-private directory outside application code and public roots."), { code: "NATIVE_GOOGLE_PRIVATE_ROOT_INVALID", statusCode: 503 });
  }
  return base;
}
export function nativeGoogleProjectRoots(projectIds: string[], env: Record<string, string | undefined> = process.env) {
  if (!Array.isArray(projectIds) || projectIds.length > 20 || projectIds.some(projectId => typeof projectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(projectId))) throw new Error("Invalid native Google project path inventory.");
  const local = env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), base = assertNativeGooglePrivateBase(env.PHANTOMFORCE_GOOGLE_DATA_DIR || join(local, "PhantomForce", "google-native"));
  return [...new Set(projectIds)].sort().map(projectId => {
    const projectDigest = createHash("sha256").update(projectId).digest("hex"), root = join(base, "projects", "p_" + projectDigest);
    return { projectId, projectDigest, root, lifecycle: join(root, "lifecycle"), vault: join(root, "vault"), cache: join(root, "cache"), policies: join(root, "policies"), youtube: join(root, "youtube") };
  });
}

export function nativeGooglePrivateRoots(env: Record<string, string | undefined> = process.env) {
  const local = env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const base = assertNativeGooglePrivateBase(env.PHANTOMFORCE_GOOGLE_DATA_DIR || join(local, "PhantomForce", "google-native"));
  const clients = configuredGoogleOAuthClients(env);
  const projects = nativeGoogleProjectRoots(clients.map(client => client.projectId), env);
  const server = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const legacy = [...new Set([
    env.PHANTOMFORCE_GOOGLE_GRANT_VAULT_DIR,
    env.PHANTOMFORCE_OAUTH_STATE_ROOT,
    env.PHANTOMFORCE_GMAIL_CACHE_DIR,
    env.PHANTOMFORCE_GOOGLE_GRANT_LIFECYCLE_DIR,
    join(local, "PhantomForce", "credentials", "google-grants"),
    join(local, "PhantomForce", "credentials", "google-oauth-state"),
    join(local, "PhantomForce", "credentials", "google-grant-lifecycle"),
    join(local, "PhantomForce", "private-mailbox-cache", "gmail"),
    join(homedir(), ".local", "share", "PhantomForce", "credentials", "google-oauth-state"),
    join(server, ".local", "google-grants"), join(server, ".local", "google-grant-lifecycle"),
  ].filter((path): path is string => Boolean(path)).map(path => resolve(path)))];
  return { base, attempts: join(base, "attempts"), state: join(base, "state"), projects, legacy };
}
