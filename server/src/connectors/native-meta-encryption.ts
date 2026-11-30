/** Independent Meta master key. Runtime reads never bootstrap; controlled startup
 * may create an empty Windows DPAPI store. Provider data never selects a new key. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { link, lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { assertNativeMetaPrivateDirectory, nativeMetaPrivateRoots } from "./native-meta-paths.js";

const purpose = "phantomforce.native-meta.master.v1";
const secretSchema = z.string().min(32).max(4096).refine(value => value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value));
const keyIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u);
const keySchema = z.object({ purpose: z.literal(purpose), secret: secretSchema, keyId: keyIdSchema, createdAt: z.string().datetime() }).strict();
const protectedSchema = z.object({ version: z.literal(1), protection: z.literal("windows-dpapi-current-user"), protectedData: z.string().min(1).max(32768).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
export type NativeMetaEncryption = { ready: true; secret: string; keyId: string; source: "environment" | "windows_dpapi"; created: boolean } | { ready: false; source: "unconfigured"; created: false };
type Code = "META_KEY_INVALID" | "META_KEY_STORAGE" | "META_KEY_CONFLICT" | "META_KEY_RECOVERY_REQUIRED" | "META_KEY_BUSY" | "META_KEY_PLATFORM";
export class NativeMetaEncryptionError extends Error {
  readonly statusCode = 503;
  constructor(public readonly code: Code) { super({ META_KEY_INVALID: "Private Meta encryption is not configured correctly.", META_KEY_STORAGE: "Private Meta key storage needs administrator review.", META_KEY_CONFLICT: "Private Meta key configuration conflicts with its saved key.", META_KEY_RECOVERY_REQUIRED: "Existing Meta data needs its original key. No replacement key was generated.", META_KEY_BUSY: "Private Meta key initialization needs administrator review.", META_KEY_PLATFORM: "Configure a stable private Meta encryption key on this server." }[code]); this.name = "NativeMetaEncryptionError"; }
}
function fail(code: Code): never { throw new NativeMetaEncryptionError(code); }
const samePath = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const digest = (value: string) => createHash("sha256").update(value).digest();
const helper = resolve(dirname(fileURLToPath(import.meta.url)), "../../../ops/admin-live/Invoke-MetaDataProtection.ps1");
async function protection(mode: "Protect" | "Unprotect", bytes: Buffer): Promise<Buffer> {
  if (process.platform !== "win32") return fail("META_KEY_PLATFORM");
  return new Promise((done, reject) => {
    const executable = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, "-Mode", mode], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", size = 0, settled = false;
    const finish = (value?: Buffer) => { if (settled) { value?.fill(0); return; } settled = true; clearTimeout(timer); if (value) done(value); else reject(new NativeMetaEncryptionError("META_KEY_STORAGE")); };
    const timer = setTimeout(() => { child.kill(); finish(); }, 5000);
    child.on("error", () => finish()); child.stdin.on("error", () => finish()); child.stderr.on("data", () => {});
    child.stdout.on("data", chunk => { size += chunk.length; if (size > 32768) { child.kill(); finish(); } else output += chunk.toString("utf8"); });
    child.on("close", code => { if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(output)) return finish(); const value = Buffer.from(output, "base64"); if (!value.length || value.length > 16384 || value.toString("base64") !== output) { value.fill(0); finish(); } else finish(value); });
    child.stdin.end(bytes.toString("base64"));
  });
}
async function savedKey(file: string): Promise<z.infer<typeof keySchema> | null> {
  let handle, observed = false;
  try {
    await assertNativeMetaPrivateDirectory(dirname(file)); const before = await lstat(file); observed = true;
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 65536 || !samePath(await realpath(file), file)) fail("META_KEY_STORAGE");
    handle = await open(file, "r"); const opened = await handle.stat();
    const matches = (actual: typeof before) => actual.isFile() && !actual.isSymbolicLink() && actual.nlink === 1 && actual.dev === before.dev && actual.ino === before.ino && actual.size === before.size && actual.mtimeMs === before.mtimeMs && actual.ctimeMs === before.ctimeMs;
    if (!matches(opened)) fail("META_KEY_STORAGE");
    const chunks: Buffer[] = []; let size = 0;
    while (true) { const bytes = Buffer.alloc(4096), part = await handle.read(bytes, 0, bytes.length, null); if (!part.bytesRead) break; size += part.bytesRead; if (size > 65536) fail("META_KEY_STORAGE"); chunks.push(bytes.subarray(0, part.bytesRead)); }
    const sealed = protectedSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
    const ciphertext = Buffer.from(sealed.protectedData, "base64"); if (ciphertext.toString("base64") !== sealed.protectedData) fail("META_KEY_STORAGE");
    const clear = await protection("Unprotect", ciphertext); ciphertext.fill(0);
    try {
      const result = keySchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(clear)));
      if (size !== opened.size || !matches(await handle.stat()) || !matches(await lstat(file)) || !samePath(await realpath(file), file)) fail("META_KEY_STORAGE");
      await assertNativeMetaPrivateDirectory(dirname(file)); return result;
    } finally { clear.fill(0); }
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof NativeMetaEncryptionError) throw error; return fail("META_KEY_STORAGE"); }
  finally { await handle?.close(); }
}
async function emptyTree(root: string, ownedLock: string, ownedPending?: string) {
  let visited = 0;
  async function walk(path: string, depth: number) {
    if (depth > 8) fail("META_KEY_RECOVERY_REQUIRED");
    await assertNativeMetaPrivateDirectory(path); const directory = await opendir(path, { bufferSize: 16 });
    try { for await (const entry of directory) { if (++visited > 4096) fail("META_KEY_RECOVERY_REQUIRED"); const file = join(path, entry.name); if (file === ownedLock || file === ownedPending) continue; if (entry.isDirectory() && !entry.isSymbolicLink()) await walk(file, depth + 1); else fail("META_KEY_RECOVERY_REQUIRED"); } }
    finally { await directory.close().catch(() => undefined); }
  }
  await walk(root, 0);
}
export async function loadNativeMetaEncryption(source: Record<string, string | undefined> = process.env, options: { bootstrap?: boolean } = {}): Promise<NativeMetaEncryption> {
  const env = Object.freeze({ ...source });
  try {
    const roots = nativeMetaPrivateRoots(env), rawSecret = env.PHANTOMFORCE_META_VAULT_SECRET, rawId = env.PHANTOMFORCE_META_VAULT_KEY_ID;
    if (rawSecret !== undefined && !secretSchema.safeParse(rawSecret).success || rawId !== undefined && !keyIdSchema.safeParse(rawId).success) fail("META_KEY_INVALID");
    await assertNativeMetaPrivateDirectory(roots.base); let saved = await savedKey(roots.key);
    const result = (created = false): NativeMetaEncryption => {
      if (rawSecret !== undefined) { if (saved && (!timingSafeEqual(digest(rawSecret), digest(saved.secret)) || rawId !== undefined && rawId !== saved.keyId)) fail("META_KEY_CONFLICT"); return { ready: true, secret: rawSecret, keyId: rawId || saved?.keyId || "meta-v1", source: "environment", created: false }; }
      if (saved) { if (rawId !== undefined && rawId !== saved.keyId) fail("META_KEY_CONFLICT"); return { ready: true, secret: saved.secret, keyId: saved.keyId, source: "windows_dpapi", created }; }
      return { ready: false, source: "unconfigured", created: false };
    };
    if (saved || rawSecret !== undefined || options.bootstrap !== true) return result();
    if (process.platform !== "win32") fail("META_KEY_PLATFORM");
    await mkdir(roots.base, { recursive: true, mode: 0o700 }); await assertNativeMetaPrivateDirectory(roots.base);
    let lock;
    try { lock = await open(roots.bootstrapLock, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("META_KEY_BUSY"); throw error; }
    const identity = await lock.stat(), nonce = randomUUID(), pending = join(roots.base, ".meta-master." + nonce + ".pending"); let writer: Awaited<ReturnType<typeof open>> | undefined, pendingIdentity: Awaited<ReturnType<typeof lstat>> | undefined, pendingBytes = "";
    const assertOwnedPending = () => {
      if (!pendingIdentity) fail("META_KEY_STORAGE"); const current = lstatSync(pending);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink < 1 || current.nlink > 2 || current.dev !== pendingIdentity.dev || current.ino !== pendingIdentity.ino || current.size > 65536 || !samePath(realpathSync(pending), pending) || readFileSync(pending, "utf8") !== pendingBytes) fail("META_KEY_STORAGE");
      if (current.nlink === 2) { const installed = lstatSync(roots.key); if (!installed.isFile() || installed.isSymbolicLink() || installed.dev !== current.dev || installed.ino !== current.ino) fail("META_KEY_STORAGE"); }
    };
    try {
      await lock.writeFile(JSON.stringify({ version: 1, purpose: "native-meta-key-bootstrap", pid: process.pid, nonce })); await lock.sync();
      saved = await savedKey(roots.key); if (saved) return result(); await emptyTree(roots.base, roots.bootstrapLock);
      const key = keySchema.parse({ purpose, secret: randomBytes(64).toString("base64url"), keyId: rawId || "meta-v1", createdAt: new Date().toISOString() });
      const clear = Buffer.from(JSON.stringify(key)); let ciphertext: Buffer;
      try { ciphertext = await protection("Protect", clear); } finally { clear.fill(0); }
      const bytes = JSON.stringify({ version: 1, protection: "windows-dpapi-current-user", protectedData: ciphertext.toString("base64") }); ciphertext.fill(0);
      writer = await open(pending, "wx", 0o600); pendingIdentity = await writer.stat(); pendingBytes = bytes;
      await writer.writeFile(bytes); await writer.sync();
      await assertNativeMetaPrivateDirectory(roots.base); await emptyTree(roots.base, roots.bootstrapLock, pending);
      const current = lstatSync(roots.bootstrapLock); if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.ino !== identity.ino || current.dev !== identity.dev) fail("META_KEY_STORAGE");
      assertOwnedPending();
      try { await link(pending, roots.key); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("META_KEY_CONFLICT"); throw error; }
      assertOwnedPending(); await unlink(pending); pendingIdentity = undefined; await writer.close(); writer = undefined;
      saved = await savedKey(roots.key); if (!saved) fail("META_KEY_STORAGE");
      if (!timingSafeEqual(digest(saved.secret), digest(key.secret)) || saved.keyId !== key.keyId) fail("META_KEY_CONFLICT");
      return result(true);
    } finally {
      try { try { if (pendingIdentity) { assertOwnedPending(); await unlink(pending); } } finally { await writer?.close(); } }
      finally {
        const current = await lstat(roots.bootstrapLock).catch(() => null); await lock.close();
        if (!current?.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.ino !== identity.ino || current.dev !== identity.dev) fail("META_KEY_STORAGE");
        await unlink(roots.bootstrapLock);
      }
    }
  } catch (error) { if (error instanceof NativeMetaEncryptionError) throw error; return fail("META_KEY_STORAGE"); }
}
