/** Server operator configuration. Google client secrets stay inside authenticated
 * ciphertext and private constructor results, never operator GET/status DTOs. */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { configuredGoogleOAuthClients, parseGoogleOAuthClients, type GoogleOAuthClientConfiguration } from "./google-oauth-client.js";
import { nativeGooglePrivateRoots } from "./native-gmail-paths.js";
import { assertNativeGooglePrivateDirectory, type NativeGoogleEncryption } from "./native-gmail-encryption.js";

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const schema = z.object({ version: z.literal(1), revision, enabled: z.boolean(), youtubeEnabled: z.boolean().default(false), legacyCoverage: z.enum(["unknown", "complete-managed"]), clients: z.array(z.unknown()).max(20) }).strict();
export type NativeGoogleOperatorConfiguration = { version: 1; revision: number; enabled: boolean; youtubeEnabled: boolean; legacyCoverage: "unknown" | "complete-managed"; clients: GoogleOAuthClientConfiguration[] };
export type NativeGoogleClientInput = Omit<GoogleOAuthClientConfiguration, "clientSecret"> & { clientSecret?: string };
const envelopeSchema = z.object({ version: z.literal(1), revision: revision.refine(value => value > 0), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u),
  iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().min(2).max(512 * 1024).regex(/^(?:[a-f0-9]{2})+$/u) }).strict();
type Envelope = z.infer<typeof envelopeSchema>;
const maximumBytes = 600 * 1024;
type ErrorCode = "GOOGLE_CONFIGURATION_UNAVAILABLE" | "GOOGLE_CONFIGURATION_INPUT" | "GOOGLE_CONFIGURATION_CONFLICT" | "GOOGLE_CONFIGURATION_MANAGED" | "GOOGLE_CONFIGURATION_BUSY" | "GOOGLE_CONFIGURATION_AUTHORITY";
export class NativeGoogleConfigurationError extends Error {
  constructor(public readonly code: ErrorCode, public readonly statusCode = 503) {
    super({ GOOGLE_CONFIGURATION_UNAVAILABLE: "Private Google configuration needs administrator review.", GOOGLE_CONFIGURATION_INPUT: "Check the Google application configuration fields.",
      GOOGLE_CONFIGURATION_CONFLICT: "Google configuration changed. Refresh before saving.", GOOGLE_CONFIGURATION_MANAGED: "Google application configuration is managed by the server.",
      GOOGLE_CONFIGURATION_BUSY: "Google application configuration is busy. Retry shortly.", GOOGLE_CONFIGURATION_AUTHORITY: "Current platform-owner authority and safe connection coverage are required." }[code]);
    this.name = "NativeGoogleConfigurationError";
  }
}
function fail(code: ErrorCode, status = 503): never { throw new NativeGoogleConfigurationError(code, status); }
function checked(input: unknown): NativeGoogleOperatorConfiguration {
  try { const parsed = schema.parse(input); return { ...parsed, clients: parseGoogleOAuthClients(parsed.clients) }; }
  catch { return fail("GOOGLE_CONFIGURATION_UNAVAILABLE"); }
}
export function nativeGoogleOperatorView(value: NativeGoogleOperatorConfiguration, managedByEnvironment = false) {
  return { revision: value.revision, enabled: value.enabled, youtubeEnabled: value.youtubeEnabled, legacyCoverage: value.legacyCoverage, managedByEnvironment,
    clients: value.clients.map(({ clientSecret: _secret, ...client }) => ({ ...client, features: [...client.features], secretConfigured: true })) };
}
export function createNativeGoogleConfigurationStore(input: { env?: Record<string, string | undefined>; encryption: NativeGoogleEncryption }) {
  const env = Object.freeze({ ...(input.env || process.env) }), encryption = input.encryption.ready ? { ...input.encryption } : null;
  if (!encryption || !z.string().min(32).max(4096).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)).safeParse(encryption.secret).success
    || !envelopeSchema.shape.keyId.safeParse(encryption.keyId).success) fail("GOOGLE_CONFIGURATION_UNAVAILABLE");
  const root = nativeGooglePrivateRoots(env).base, file = join(root, "oauth-clients.encrypted.json"), lockFile = file + ".lock";
  const keyId = encryption.keyId, key = createHash("sha256").update("phantomforce:native-google-operator-config:v1\0").update(encryption.secret).digest();
  const external = Boolean(env.PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS), externalClients = configuredGoogleOAuthClients(env);
  const initial = (): NativeGoogleOperatorConfiguration => ({ version: 1, revision: 0, enabled: env.PHANTOMFORCE_NATIVE_GMAIL_ENABLED === "true",
    youtubeEnabled: env.PHANTOMFORCE_NATIVE_YOUTUBE_ENABLED === "true",
    legacyCoverage: env.PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE === "complete-managed" ? "complete-managed" : "unknown", clients: externalClients });
  const aad = (version: number) => Buffer.from(JSON.stringify(["phantomforce.native-google.operator-config", 1, version, keyId]));
  async function assertRoot(create = false) {
    try { await assertNativeGooglePrivateDirectory(root); if (create) await mkdir(root, { recursive: true, mode: 0o700 });
      const info = await lstat(root), actual = resolve(await realpath(root)), expected = resolve(root);
      if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== expected.toLowerCase() : actual !== expected)) fail("GOOGLE_CONFIGURATION_UNAVAILABLE"); }
    catch (error) { if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return; fail("GOOGLE_CONFIGURATION_UNAVAILABLE"); }
  }
  async function read(): Promise<NativeGoogleOperatorConfiguration> {
    let handle;
    try {
      await assertRoot();
      const info = await lstat(file); if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maximumBytes) fail("GOOGLE_CONFIGURATION_UNAVAILABLE");
      handle = await open(file, "r"); const chunks: Buffer[] = []; let length = 0;
      while (true) { const bytes = Buffer.alloc(16384), result = await handle.read(bytes, 0, bytes.length, null); if (!result.bytesRead) break;
        length += result.bytesRead; if (length > maximumBytes) fail("GOOGLE_CONFIGURATION_UNAVAILABLE"); chunks.push(bytes.subarray(0, result.bytesRead)); }
      const sealed = envelopeSchema.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))));
      if (sealed.keyId !== keyId) fail("GOOGLE_CONFIGURATION_UNAVAILABLE");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
      const payload = checked(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]))));
      if (payload.revision !== sealed.revision || external) fail(external ? "GOOGLE_CONFIGURATION_MANAGED" : "GOOGLE_CONFIGURATION_UNAVAILABLE");
      return payload;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return initial();
      if (error instanceof NativeGoogleConfigurationError) throw error;
      return fail("GOOGLE_CONFIGURATION_UNAVAILABLE");
    } finally { await handle?.close(); }
  }
  async function lock() {
    const deadline = performance.now() + 5000;
    while (true) {
      try { const handle = await open(lockFile, "wx", 0o600);
        try { await handle.writeFile(JSON.stringify({ pid: process.pid })); } catch (error) { await handle.close(); await unlink(lockFile).catch(() => undefined); throw error; }
        return async () => { await handle.close(); await unlink(lockFile); };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("GOOGLE_CONFIGURATION_BUSY"); await delay(20); }
    }
  }
  return {
    async readPrivate() { return read(); },
    async operatorStatus() { return nativeGoogleOperatorView(await read(), external); },
    async update(raw: { expectedRevision: number; enabled: boolean; youtubeEnabled?: boolean; legacyCoverage: "unknown" | "complete-managed"; clients: NativeGoogleClientInput[] },
      authorizeChange: (previous: ReturnType<typeof nativeGoogleOperatorView>, next: ReturnType<typeof nativeGoogleOperatorView>) => Promise<boolean>) {
      let fields: typeof raw;
      try {
        fields = z.object({ expectedRevision: revision, enabled: z.boolean(), youtubeEnabled: z.boolean().optional(), legacyCoverage: z.enum(["unknown", "complete-managed"]),
          clients: z.array(z.unknown()).max(20) }).strict().parse(raw) as typeof raw;
        fields = structuredClone(fields);
      } catch { return fail("GOOGLE_CONFIGURATION_INPUT", 400); }
      if (external) fail("GOOGLE_CONFIGURATION_MANAGED", 409);
      if (typeof authorizeChange !== "function") fail("GOOGLE_CONFIGURATION_AUTHORITY", 403);
      await assertRoot(true); const release = await lock(), pending = file + "." + randomUUID() + ".pending";
      try {
        const previous = await read(); if (previous.revision !== fields.expectedRevision) fail("GOOGLE_CONFIGURATION_CONFLICT", 409);
        if (previous.revision >= Number.MAX_SAFE_INTEGER) fail("GOOGLE_CONFIGURATION_UNAVAILABLE");
        let clients: GoogleOAuthClientConfiguration[];
        try {
          const complete = fields.clients.map(rawClient => {
            if (!rawClient || typeof rawClient !== "object") fail("GOOGLE_CONFIGURATION_INPUT", 400);
            const old = previous.clients.find(row => row.key === rawClient.key && row.projectId === rawClient.projectId && row.clientId === rawClient.clientId);
            return { ...rawClient, clientSecret: rawClient.clientSecret === undefined || rawClient.clientSecret === "" ? old?.clientSecret : rawClient.clientSecret };
          });
          clients = parseGoogleOAuthClients(complete);
        } catch { return fail("GOOGLE_CONFIGURATION_INPUT", 400); }
        const next = checked({ version: 1, revision: previous.revision + 1, enabled: fields.enabled, youtubeEnabled: fields.youtubeEnabled ?? previous.youtubeEnabled, legacyCoverage: fields.legacyCoverage, clients });
        let permitted: unknown;
        try { permitted = await authorizeChange(nativeGoogleOperatorView(previous), nativeGoogleOperatorView(next)); } catch { permitted = false; }
        if (permitted !== true) fail("GOOGLE_CONFIGURATION_AUTHORITY", 403);
        await assertRoot();
        const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.revision));
        const ciphertext = Buffer.concat([cipher.update(JSON.stringify(next), "utf8"), cipher.final()]);
        const sealed: Envelope = { version: 1, revision: next.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") };
        const text = JSON.stringify(envelopeSchema.parse(sealed)); if (Buffer.byteLength(text) > maximumBytes) fail("GOOGLE_CONFIGURATION_INPUT", 400);
        const handle = await open(pending, "wx", 0o600);
        try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
        await assertRoot();
        // Recheck the current owner after asynchronous fsync/root work. The
        // service memoizes its quiescent coverage proof, never its user role.
        let finalPermission: unknown;
        try { finalPermission = await authorizeChange(nativeGoogleOperatorView(previous), nativeGoogleOperatorView(next)); } catch { finalPermission = false; }
        if (finalPermission !== true) fail("GOOGLE_CONFIGURATION_AUTHORITY", 403);
        await rename(pending, file);
        return nativeGoogleOperatorView(next);
      } catch (error) { if (error instanceof NativeGoogleConfigurationError) throw error; fail("GOOGLE_CONFIGURATION_UNAVAILABLE"); }
      finally { await unlink(pending).catch(() => undefined); await release(); }
    },
  };
}
