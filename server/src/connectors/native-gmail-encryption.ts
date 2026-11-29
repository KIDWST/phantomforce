/** Private master-key bootstrap. Secret-bearing results are for the runtime
 * constructor only and must never be serialized by an HTTP/status handler.
 * Existing configured keys are preserved. Windows-generated keys persist only
 * as CurrentUser DPAPI ciphertext; no plaintext .env mutation is performed. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { link, lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { nativeGooglePrivateRoots, assertNativeGooglePrivateBase } from "./native-gmail-paths.js";

const secretSchema = z.string().min(32).max(4096).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value));
const keyIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u);
const protectedSchema = z.object({ version: z.literal(1), protection: z.literal("windows-dpapi-current-user"),
  protectedData: z.string().min(1).max(32768).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
const keySchema = z.object({ purpose: z.literal("phantomforce.native-google.master.v1"), secret: secretSchema, keyId: keyIdSchema,
  createdAt: z.string().datetime() }).strict();
export type NativeGoogleEncryption = { ready: true; secret: string; keyId: string; source: "environment" | "windows_dpapi"; created: boolean }
  | { ready: false; source: "unconfigured"; created: false };
export type NativeGoogleEncryptionOptions = { bootstrap?: boolean };
type ErrorCode = "GOOGLE_KEY_INVALID" | "GOOGLE_KEY_CONFLICT" | "GOOGLE_KEY_RECOVERY_REQUIRED" | "GOOGLE_KEY_STORAGE" | "GOOGLE_KEY_BUSY" | "GOOGLE_KEY_PLATFORM";
export class NativeGoogleEncryptionError extends Error {
  readonly statusCode = 503;
  constructor(public readonly code: ErrorCode) {
    super({ GOOGLE_KEY_INVALID: "Private Google encryption is not configured correctly.", GOOGLE_KEY_CONFLICT: "Private Google key configuration conflicts with its saved key.",
      GOOGLE_KEY_RECOVERY_REQUIRED: "Existing Google data needs its original encryption key. No replacement key was generated.",
      GOOGLE_KEY_STORAGE: "Private Google key storage needs administrator review.", GOOGLE_KEY_BUSY: "Private Google key initialization is busy.",
      GOOGLE_KEY_PLATFORM: "Configure a stable private Google encryption key on this server." }[code]);
    this.name = "NativeGoogleEncryptionError";
  }
}
function fail(code: ErrorCode): never { throw new NativeGoogleEncryptionError(code); }
const digest = (value: string) => createHash("sha256").update(value).digest();
const samePath = (left: string, right: string) => process.platform === "win32" ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right);
const contains = (root: string, target: string) => samePath(root, target) || (process.platform === "win32" ? resolve(target).toLowerCase().startsWith((resolve(root) + sep).toLowerCase()) : resolve(target).startsWith(resolve(root) + sep));
const helper = resolve(dirname(fileURLToPath(import.meta.url)), "../../../ops/admin-live/Invoke-GoogleDataProtection.ps1");
/** Fixed executable/script, no shell. Secret bytes only traverse private pipes;
 * subprocess diagnostics and outputs never appear in an error message. */
async function dataProtection(mode: "Protect" | "Unprotect", bytes: Buffer): Promise<Buffer> {
  if (process.platform !== "win32") fail("GOOGLE_KEY_PLATFORM");
  return new Promise((resolveResult, reject) => {
    const executable = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, "-Mode", mode], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", size = 0, settled = false;
    const finish = (value?: Buffer) => { if (settled) return; settled = true; clearTimeout(timer);
      if (value) resolveResult(value); else reject(new NativeGoogleEncryptionError("GOOGLE_KEY_STORAGE")); };
    const timer = setTimeout(() => { child.kill(); finish(); }, 5000);
    child.on("error", () => finish()); child.stdin.on("error", () => finish());
    child.stderr.on("data", () => { /* Never forward private subprocess diagnostics. */ });
    child.stdout.on("data", chunk => { size += chunk.length; if (size > 32768) { child.kill(); finish(); } else stdout += chunk.toString("utf8"); });
    child.on("close", code => {
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(stdout)) { finish(); return; }
      const result = Buffer.from(stdout, "base64");
      if (!result.length || result.length > 16384 || result.toString("base64") !== stdout) finish(); else finish(result);
    });
    child.stdin.end(bytes.toString("base64"));
  });
}
async function privateBase(base: string) {
  assertNativeGooglePrivateBase(base);
  if (!isAbsolute(base)) fail("GOOGLE_KEY_STORAGE");
  // Validate every existing ancestor so a reparse alias cannot move the key
  // into app/code/public storage under a different lexical name.
  let target = resolve(base);
  while (true) {
    try {
      const stats = await lstat(target);
      if (!stats.isDirectory() || stats.isSymbolicLink()) fail("GOOGLE_KEY_STORAGE");
      const actual = await realpath(target);
      if (!samePath(actual, target)) fail("GOOGLE_KEY_STORAGE");
      assertNativeGooglePrivateBase(actual);
      break;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(target); if (parent === target) fail("GOOGLE_KEY_STORAGE"); target = parent;
  }
}
/** Shared pre-create guard for native private configuration directories. */
export const assertNativeGooglePrivateDirectory = privateBase;
async function savedKey(file: string): Promise<z.infer<typeof keySchema> | null> {
  let handle;
  try {
    const stats = await lstat(file); if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 65536) fail("GOOGLE_KEY_STORAGE");
    handle = await open(file, "r");
    const chunks: Buffer[] = []; let total = 0;
    while (true) { const bytes = Buffer.alloc(4096), count = await handle.read(bytes, 0, bytes.length, null); if (!count.bytesRead) break;
      total += count.bytesRead; if (total > 65536) fail("GOOGLE_KEY_STORAGE"); chunks.push(bytes.subarray(0, count.bytesRead)); }
    const envelope = protectedSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
    const raw = await dataProtection("Unprotect", Buffer.from(envelope.protectedData, "base64"));
    try { return keySchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(raw))); } finally { raw.fill(0); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (error instanceof NativeGoogleEncryptionError) throw error;
    return fail("GOOGLE_KEY_STORAGE");
  } finally { await handle?.close(); }
}
async function ensureNoExistingData(roots: string[], ignore: string) {
  let visited = 0;
  const canonical = new Map<string, string>();
  for (const root of roots) { const absolute = resolve(root); canonical.set(process.platform === "win32" ? absolute.toLowerCase() : absolute, absolute); }
  const unique = [...canonical.values()].filter((root, index, rows) => !rows.some((other, otherIndex) => otherIndex !== index && contains(other, root)));
  async function walk(root: string, depth: number) {
    if (depth > 20) fail("GOOGLE_KEY_RECOVERY_REQUIRED");
    try { const stats = await lstat(root); if (!stats.isDirectory() || stats.isSymbolicLink()) fail("GOOGLE_KEY_RECOVERY_REQUIRED"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const directory = await opendir(root, { bufferSize: 16 });
    try {
      for await (const entry of directory) {
        if (++visited > 4096) fail("GOOGLE_KEY_RECOVERY_REQUIRED");
        const path = join(root, entry.name); if (samePath(path, ignore)) continue;
        if (entry.isDirectory() && !entry.isSymbolicLink()) await walk(path, depth + 1); else fail("GOOGLE_KEY_RECOVERY_REQUIRED");
      }
    } finally { await directory.close().catch(() => undefined); }
  }
  for (const root of unique) await walk(root, 0);
}
async function bootstrapLock(file: string) {
  const deadline = performance.now() + 5000;
  while (true) {
    try { const handle = await open(file, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(file).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(file); }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("GOOGLE_KEY_BUSY"); await delay(25); }
  }
}
/** Trusted operator/runtime initialization, never an unprotected HTTP endpoint.
 * bootstrap=true creates a key only on Windows and only before any native or
 * legacy encrypted data exists. A bad/missing key is never silently replaced. */
export async function loadNativeGoogleEncryption(sourceEnv: Record<string, string | undefined> = process.env, options: NativeGoogleEncryptionOptions = {}): Promise<NativeGoogleEncryption> {
  const env = { ...sourceEnv }, bootstrap = options.bootstrap === true;
  try {
    const roots = nativeGooglePrivateRoots(env), file = join(roots.base, "oauth-master.dpapi.json");
    await privateBase(roots.base);
    const rawSecret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET, rawKeyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID;
    if (rawSecret !== undefined && !secretSchema.safeParse(rawSecret).success) fail("GOOGLE_KEY_INVALID");
    if (rawKeyId !== undefined && !keyIdSchema.safeParse(rawKeyId).success) fail("GOOGLE_KEY_INVALID");
    let saved = await savedKey(file);
    function result(created = false): NativeGoogleEncryption {
      if (rawSecret !== undefined) {
        if (saved && (!timingSafeEqual(digest(rawSecret), digest(saved.secret)) || (rawKeyId !== undefined && rawKeyId !== saved.keyId))) fail("GOOGLE_KEY_CONFLICT");
        return { ready: true, secret: rawSecret, keyId: rawKeyId || saved?.keyId || "oauth-v1", source: "environment", created: false };
      }
      if (saved) {
        if (rawKeyId !== undefined && rawKeyId !== saved.keyId) fail("GOOGLE_KEY_CONFLICT");
        return { ready: true, secret: saved.secret, keyId: saved.keyId, source: "windows_dpapi", created };
      }
      return { ready: false, source: "unconfigured", created: false };
    }
    if (saved || rawSecret !== undefined || !bootstrap) return result();
    if (process.platform !== "win32") fail("GOOGLE_KEY_PLATFORM");
    await mkdir(roots.base, { recursive: true, mode: 0o700 }); await privateBase(roots.base);
    const lockFile = join(roots.base, "oauth-master.bootstrap.lock"), release = await bootstrapLock(lockFile), pending = join(roots.base, ".oauth-master." + randomUUID() + ".pending");
    try {
      saved = await savedKey(file); if (saved) return result();
      await ensureNoExistingData([roots.base, ...roots.legacy], lockFile);
      const key = keySchema.parse({ purpose: "phantomforce.native-google.master.v1", secret: randomBytes(64).toString("base64url"),
        keyId: rawKeyId || "oauth-v1", createdAt: new Date().toISOString() });
      const clear = Buffer.from(JSON.stringify(key)), protectedBytes = await dataProtection("Protect", clear); clear.fill(0);
      const envelope = JSON.stringify({ version: 1, protection: "windows-dpapi-current-user", protectedData: protectedBytes.toString("base64") }); protectedBytes.fill(0);
      const handle = await open(pending, "wx", 0o600);
      try { await handle.writeFile(envelope); await handle.sync(); } finally { await handle.close(); }
      await privateBase(roots.base);
      let created = false;
      try { await link(pending, file); created = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      await unlink(pending); saved = await savedKey(file); if (!saved) fail("GOOGLE_KEY_STORAGE");
      return result(created);
    } finally { await unlink(pending).catch(() => undefined); await release(); }
  } catch (error) {
    if (error instanceof NativeGoogleEncryptionError) throw error;
    fail("GOOGLE_KEY_STORAGE");
  }
}
/** Public diagnostics intentionally exclude secrets, fingerprints and paths. */
export function nativeGoogleEncryptionStatus(value: NativeGoogleEncryption) { return { ready: value.ready, needsBootstrap: !value.ready }; }
