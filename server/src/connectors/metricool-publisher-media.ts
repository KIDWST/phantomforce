/** Backend-only, explicitly approved media delivery. Saved originals are verified
 * at issuance, then frozen in a separate purpose-encrypted, expiring copy. A
 * capability is not a public asset catalog or proof of provider ingestion. */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from "node:fs";
import { mkdir, open, readdir, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertNativeGooglePrivateBase } from "./google-private-storage.js";
import { loadLegacySocialEncryption } from "./legacy-social-encryption.js";
import { parseStrictSocialJson } from "./legacy-social-json.js";
import { getContentAssetStorageProvider, LocalDiskContentAssetProvider } from "../phantom-ai/content-asset-storage.js";
import type { MetricoolActor } from "./metricool-store.js";

const purpose = "phantomforce.metricool.publisher-media.v1", origin = "https://app.phantomforce.online";
export const METRICOOL_PUBLISHER_MEDIA_PREFIX = "/api/business-workspaces/metricool-publisher/media";
export const METRICOOL_PUBLISHER_MEDIA_LIMITS = Object.freeze({ assetBytes: 12 * 1024 * 1024, lifetimeMs: 8 * 86400000, files: 128, encryptedBytes: 256 * 1024 * 1024 });
const fileLimit = Math.ceil((METRICOOL_PUBLISHER_MEDIA_LIMITS.assetBytes + 32768) * 4 / 3) + 4096;
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), sha = z.string().regex(/^[a-f0-9]{64}$/u);
const text = (max: number) => z.string().min(1).max(max).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const actorSchema = z.object({ tenantId: z.literal("client-chicagoshots"), userId: text(180), authSessionId: text(180) }).strict();
const refSchema = z.object({ assetId: z.string().uuid(), assetVersion: z.number().int().positive().safe() }).strict();
const selectionSchema = refSchema.extend({ sha256: sha }).strict();
const bindingSchema = z.object({ actor: actorSchema, authorizationId: opaque, authorizationDigest: sha, network: z.enum(["instagram", "facebook", "youtube", "tiktok"]), selection: selectionSchema, expiresAt: z.number().int().positive().safe() }).strict();
export type MetricoolPublisherMediaSelection = z.infer<typeof selectionSchema>;
export type MetricoolPublisherMediaBinding = z.infer<typeof bindingSchema>;
type Fence = Readonly<{ assertCurrent: () => void }>;
type Admit = () => boolean | void | Promise<boolean | void>;
export type MetricoolPublisherMediaOptions = {
  root?: string; provider?: LocalDiskContentAssetProvider; now?: () => number;
  encryption?: () => { secret: string; keyId: string } | Promise<{ secret: string; keyId: string }>;
  authorize: (binding: Readonly<MetricoolPublisherMediaBinding>, phase: "issue" | "fetch") => boolean | void | Fence | Promise<boolean | void | Fence>;
};
export class MetricoolPublisherMediaError extends Error {
  constructor(public readonly code: "METRICOOL_MEDIA_INPUT" | "METRICOOL_MEDIA_UNAVAILABLE" | "METRICOOL_MEDIA_CHANGED" | "METRICOOL_MEDIA_AUTHORITY" | "METRICOOL_MEDIA_CAPACITY" = "METRICOOL_MEDIA_UNAVAILABLE", public readonly statusCode = 503) {
    super(code === "METRICOOL_MEDIA_CAPACITY" ? "Private media delivery capacity is unavailable. Saved originals were preserved." : code === "METRICOOL_MEDIA_INPUT" ? "Choose a current saved original before confirming scheduling." : "Approved media could not be verified. Saved originals were preserved.");
  }
}
function fail(code?: ConstructorParameters<typeof MetricoolPublisherMediaError>[0], status?: number): never { throw new MetricoolPublisherMediaError(code, status); }
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const same = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const inside = (base: string, file: string) => { const part = relative(base, file); return part === "" || !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep); };
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")];
function ordinaryDirectories(path: string) {
  let cursor = resolve(path);
  for (;;) { const value = lstatSync(cursor); if (!value.isDirectory() || value.isSymbolicLink() || !same(realpathSync(cursor), cursor)) fail(); const parent = dirname(cursor); if (parent === cursor) return; cursor = parent; }
}
function privateRoot(root: string) {
  try {
    assertNativeGooglePrivateBase(root);
    let existing = root;
    while (true) { try { lstatSync(existing); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const parent = dirname(existing); if (parent === existing) fail(); existing = parent; } }
    ordinaryDirectories(existing);
    for (const codeRoot of codeRoots) for (const name of ["app", "assets", "downloads", "support", "phantomstore"]) {
      try { if (inside(realpathSync(join(codeRoot, name)), root)) fail(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  } catch { fail(); }
}
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  try { return schema.parse(structuredClone(value)); } catch { return fail("METRICOOL_MEDIA_INPUT", 400); }
}
function head(file: string, maximum: number) {
  ordinaryDirectories(dirname(file));
  const original = lstatSync(file);
  const matches = (value: typeof original) => value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.size > 0 && value.size <= maximum && value.dev === original.dev && value.ino === original.ino && value.size === original.size && value.mtimeMs === original.mtimeMs && value.ctimeMs === original.ctimeMs;
  if (!matches(original) || !same(realpathSync(file), file)) fail();
  const assertCurrent = () => { try { ordinaryDirectories(dirname(file)); if (!matches(lstatSync(file)) || !same(realpathSync(file), file)) fail("METRICOOL_MEDIA_CHANGED", 409); } catch { fail("METRICOOL_MEDIA_CHANGED", 409); } };
  return { original, matches, assertCurrent };
}
function pinned(file: string, maximum: number) {
  const proof = head(file, maximum); let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); if (!proof.matches(fstatSync(fd))) fail();
    const bytes = Buffer.alloc(proof.original.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, Math.min(65536, bytes.length - offset), offset); if (!count) fail(); offset += count; }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0 || !proof.matches(fstatSync(fd))) fail();
    proof.assertCurrent(); return { bytes, assertCurrent: proof.assertCurrent };
  } finally { if (fd !== undefined) closeSync(fd); }
}
function mediaType(bytes: Buffer): { mimeType: string; extension: string } | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mimeType: "image/png", extension: "png" };
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { mimeType: "image/jpeg", extension: "jpg" };
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return { mimeType: "image/webp", extension: "webp" };
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) return { mimeType: "image/gif", extension: "gif" };
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = bytes.subarray(8, 12).toString("ascii");
    if (["avif", "avis"].includes(brand)) return { mimeType: "image/avif", extension: "avif" };
    if (brand === "qt  ") return { mimeType: "video/quicktime", extension: "mov" };
    if (["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "M4V ", "M4VH", "M4VP", "MSNV", "dash"].includes(brand)) return { mimeType: "video/mp4", extension: "mp4" };
    return null;
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))) return { mimeType: "video/webm", extension: "webm" };
  return null;
}
const metadataSchema = z.object({ binding: bindingSchema, mimeType: text(100), extension: z.string().regex(/^[a-z0-9]{2,5}$/u), sizeBytes: z.number().int().positive().max(METRICOOL_PUBLISHER_MEDIA_LIMITS.assetBytes), originalName: text(160), createdAt: z.number().int().positive().safe() }).strict();
const envelopeSchema = z.object({ purpose: z.literal(purpose), version: z.literal(1), id: opaque, tokenHash: sha, expiresAt: z.number().int().positive().safe(), keyId: text(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().min(1).max(fileLimit).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
type Metadata = z.infer<typeof metadataSchema>;
export type MetricoolPublisherMediaDescription = Readonly<{ assetId: string; assetVersion: number; sha256: string; mimeType: string; sizeBytes: number; originalName: string; assertCurrent: () => void }>;
export type MetricoolPublisherMediaDelivery = Readonly<{ body: Buffer; mimeType: string; sizeBytes: number; sha256: string; filename: string; expiresAt: number }>;

export function createMetricoolPublisherMedia(options: MetricoolPublisherMediaOptions) {
  if (typeof options.authorize !== "function") fail("METRICOOL_MEDIA_INPUT", 400);
  const authorize = options.authorize, selectedProvider = options.provider || getContentAssetStorageProvider();
  if (!(selectedProvider instanceof LocalDiskContentAssetProvider)) fail("METRICOOL_MEDIA_INPUT", 400);
  const provider: LocalDiskContentAssetProvider = selectedProvider;
  const selected = options.root || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "PhantomForce", "metricool-publisher-media");
  if (!isAbsolute(selected)) fail(); const root = resolve(selected); privateRoot(root);
  const clock = options.now || Date.now, issued = new WeakMap<object, { metadata: Metadata; assertCurrent: () => void }>();
  const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0) fail(); return value; };
  const encryption = options.encryption || (async () => { const result = await loadLegacySocialEncryption(); if (!result.ready) return fail(); return { secret: result.secret, keyId: result.keyId }; });
  const key = async () => { const value = checked(z.object({ secret: z.string().min(32).max(4096), keyId: text(64) }).strict(), await encryption()); return { keyId: value.keyId, bytes: createHash("sha256").update(purpose + "\0key\0").update(value.secret).digest() }; };
  const admit = async (binding: MetricoolPublisherMediaBinding, phase: "issue" | "fetch"): Promise<Fence | undefined> => {
    try {
      const result = await authorize(Object.freeze(structuredClone(binding)), phase);
      if (result === undefined || result === true) return;
      if (!result || typeof result !== "object" || typeof result.assertCurrent !== "function") fail();
      result.assertCurrent(); return result;
    } catch { return fail("METRICOOL_MEDIA_AUTHORITY", 403); }
  };
  const aad = (value: Pick<z.infer<typeof envelopeSchema>, "id" | "tokenHash" | "expiresAt" | "keyId">) => Buffer.from(JSON.stringify([purpose, value.id, value.tokenHash, value.expiresAt, value.keyId]));
  const pathFor = (id: string) => join(root, "cap_" + id + ".json");
  function decode(file: string, credentials: Awaited<ReturnType<typeof key>>) {
    privateRoot(root); const saved = pinned(file, fileLimit); let clear: Buffer | undefined;
    try {
      const envelope = envelopeSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(saved.bytes)));
      if (file !== pathFor(envelope.id) || envelope.keyId !== credentials.keyId) fail();
      const ciphertext = Buffer.from(envelope.ciphertext, "base64"); if (ciphertext.toString("base64") !== envelope.ciphertext) fail();
      const decipher = createDecipheriv("aes-256-gcm", credentials.bytes, Buffer.from(envelope.iv, "hex")); decipher.setAAD(aad(envelope)); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
      clear = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      if (clear.length < 5) fail(); const length = clear.readUInt32BE(0); if (length < 1 || length > 16384 || length + 4 >= clear.length) fail();
      const metadata = metadataSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(clear.subarray(4, length + 4))));
      const bytes = Buffer.from(clear.subarray(length + 4)), detected = mediaType(bytes);
      if (metadata.binding.expiresAt !== envelope.expiresAt || metadata.createdAt >= envelope.expiresAt || envelope.expiresAt - metadata.createdAt > METRICOOL_PUBLISHER_MEDIA_LIMITS.lifetimeMs || bytes.length !== metadata.sizeBytes || digest(bytes) !== metadata.binding.selection.sha256 || !detected || detected.mimeType !== metadata.mimeType || detected.extension !== metadata.extension) { bytes.fill(0); fail(); }
      saved.assertCurrent(); return { envelope, metadata, bytes, assertCurrent: saved.assertCurrent };
    } catch { return fail(); } finally { clear?.fill(0); saved.bytes.fill(0); }
  }
  async function original(actorInput: MetricoolActor, refInput: z.infer<typeof refSchema>, authorizeSource: Admit) {
    const actor = checked(actorSchema, actorInput), ref = checked(refSchema, refInput);
    if (await authorizeSource() === false) fail("METRICOOL_MEDIA_AUTHORITY", 403);
    const index = head(provider.indexFile, 8 * 1024 * 1024), source = await provider.getAssetSource(ref.assetId, actor.tenantId);
    if (!source.ok) fail("METRICOOL_MEDIA_CHANGED", 409);
    const asset = source.asset;
    if (asset.id !== ref.assetId || asset.owner_scope !== actor.tenantId || asset.version !== ref.assetVersion || asset.status !== "active" || asset.archived_at !== null || !/^[a-f0-9]{64}$/u.test(asset.checksum_sha256) || !Number.isSafeInteger(asset.size_bytes) || asset.size_bytes < 1 || asset.size_bytes > METRICOOL_PUBLISHER_MEDIA_LIMITS.assetBytes || !Number.isFinite(Date.parse(asset.expires_at)) || Date.parse(asset.expires_at) <= now()) fail("METRICOOL_MEDIA_CHANGED", 409);
    if (!same(source.path, join(provider.filesDir, asset.checksum_sha256)) && !same(source.path, join(provider.legacyFilesDir, asset.id))) fail();
    const saved = pinned(source.path, METRICOOL_PUBLISHER_MEDIA_LIMITS.assetBytes), detected = mediaType(saved.bytes);
    try {
      if (saved.bytes.length !== asset.size_bytes || digest(saved.bytes) !== asset.checksum_sha256 || !detected || detected.mimeType !== asset.mime_type) fail("METRICOOL_MEDIA_CHANGED", 409);
      const originalName = checked(text(160), asset.original_name), expiresAt = Date.parse(asset.expires_at), deadline = now() + 30000;
      const assertCurrent = () => { if (now() >= expiresAt || now() >= deadline) fail("METRICOOL_MEDIA_CHANGED", 409); index.assertCurrent(); saved.assertCurrent(); };
      if (await authorizeSource() === false) fail("METRICOOL_MEDIA_AUTHORITY", 403);
      assertCurrent(); return { ...detected, bytes: saved.bytes, originalName, sha256: asset.checksum_sha256, assertCurrent };
    } catch (error) { saved.bytes.fill(0); throw error; }
  }
  async function gate<T>(run: (assertCurrent: () => void) => Promise<T>) {
    privateRoot(root); await mkdir(root, { recursive: true, mode: 0o700 }); privateRoot(root);
    const lockPath = join(root, ".issue.lock"), deadline = Date.now() + 3000; let lock: FileHandle | undefined;
    while (!lock) { try { lock = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() >= deadline) fail("METRICOOL_MEDIA_CAPACITY", 409); await delay(20); } }
    const identity = await lock.stat(), directory = lstatSync(root);
    const assertCurrent = () => { privateRoot(root); const current = lstatSync(root), named = lstatSync(lockPath), opened = fstatSync(lock!.fd); if (current.dev !== directory.dev || current.ino !== directory.ino || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.dev !== identity.dev || named.ino !== identity.ino || opened.dev !== identity.dev || opened.ino !== identity.ino) fail(); };
    try { assertCurrent(); return await run(assertCurrent); }
    finally { await lock.close(); try { const current = lstatSync(lockPath); if (current.dev === identity.dev && current.ino === identity.ino && current.isFile() && !current.isSymbolicLink() && current.nlink === 1) unlinkSync(lockPath); } catch {} }
  }
  return {
    async describe(actor: MetricoolActor, ref: z.infer<typeof refSchema>, authorizeSource: Admit): Promise<MetricoolPublisherMediaDescription> {
      const selected = checked(refSchema, ref), snapshot = await original(actor, selected, authorizeSource);
      try { return Object.freeze({ assetId: selected.assetId, assetVersion: selected.assetVersion, sha256: snapshot.sha256, mimeType: snapshot.mimeType, sizeBytes: snapshot.bytes.length, originalName: snapshot.originalName, assertCurrent: snapshot.assertCurrent }); }
      finally { snapshot.bytes.fill(0); }
    },
    async issue(input: MetricoolPublisherMediaBinding): Promise<Readonly<{ url: string; expiresAt: number }>> {
      const binding = checked(bindingSchema, input), createdAt = now();
      if (binding.expiresAt <= createdAt + 60000 || binding.expiresAt > createdAt + METRICOOL_PUBLISHER_MEDIA_LIMITS.lifetimeMs) fail("METRICOOL_MEDIA_INPUT", 400);
      await admit(binding, "issue"); const source = await original(binding.actor, { assetId: binding.selection.assetId, assetVersion: binding.selection.assetVersion }, async () => { await admit(binding, "issue"); });
      let credentials: Awaited<ReturnType<typeof key>> | undefined, createdFile: { path: string; dev: number; ino: number } | undefined;
      try {
        credentials = await key(); const encryptionKey = credentials;
        if (source.sha256 !== binding.selection.sha256) fail("METRICOOL_MEDIA_CHANGED", 409);
        return await gate(async guard => {
          let count = 0, total = 0;
          const entries = await readdir(root); if (entries.length > METRICOOL_PUBLISHER_MEDIA_LIMITS.files + 1) fail("METRICOOL_MEDIA_CAPACITY", 409);
          for (const entry of entries) {
            if (entry === ".issue.lock") continue;
            if (!/^cap_[A-Za-z0-9_-]{43}\.json$/u.test(entry)) fail();
            const file = join(root, entry), saved = decode(file, encryptionKey);
            saved.bytes.fill(0);
            if (saved.metadata.binding.expiresAt <= now()) { saved.assertCurrent(); guard(); unlinkSync(file); }
            else { count++; total += lstatSync(file).size; }
          }
          const id = randomBytes(32).toString("base64url"), token = randomBytes(32).toString("base64url"), tokenHash = digest(token), iv = randomBytes(12);
          const metadata: Metadata = { binding, createdAt, originalName: source.originalName, mimeType: source.mimeType, extension: source.extension, sizeBytes: source.bytes.length };
          const header = Buffer.from(JSON.stringify(metadata)), length = Buffer.alloc(4); length.writeUInt32BE(header.length);
          const clear = Buffer.concat([length, header, source.bytes]);
          const envelope = { purpose, version: 1, id, tokenHash, expiresAt: binding.expiresAt, keyId: encryptionKey.keyId, iv: iv.toString("hex"), tag: "", ciphertext: "" };
          try { const cipher = createCipheriv("aes-256-gcm", encryptionKey.bytes, iv); cipher.setAAD(aad(envelope)); envelope.ciphertext = Buffer.concat([cipher.update(clear), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("hex"); } finally { clear.fill(0); }
          const output = Buffer.from(JSON.stringify(envelope));
          if (count >= METRICOOL_PUBLISHER_MEDIA_LIMITS.files || total + output.length > METRICOOL_PUBLISHER_MEDIA_LIMITS.encryptedBytes || output.length > fileLimit) fail("METRICOOL_MEDIA_CAPACITY", 409);
          await admit(binding, "issue"); source.assertCurrent(); guard();
          const file = pathFor(id), handle = await open(file, "wx", 0o600), identity = await handle.stat(); createdFile = { path: file, dev: identity.dev, ino: identity.ino };
          try { guard(); await handle.writeFile(output); await handle.sync(); } finally { await handle.close(); output.fill(0); }
          const final = head(file, fileLimit), authority = await admit(binding, "issue"); source.assertCurrent(); guard(); final.assertCurrent(); authority?.assertCurrent();
          createdFile = undefined;
          return Object.freeze({ url: `${origin}${METRICOOL_PUBLISHER_MEDIA_PREFIX}/${id}/${token}/original.${source.extension}`, expiresAt: binding.expiresAt });
        });
      } catch (error) { if (createdFile) { try { privateRoot(root); const value = lstatSync(createdFile.path); if (value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.dev === createdFile.dev && value.ino === createdFile.ino) unlinkSync(createdFile.path); } catch {} } throw error; }
      finally { source.bytes.fill(0); credentials?.bytes.fill(0); }
    },
    async delivery(id: string, token: string, filename: string): Promise<MetricoolPublisherMediaDelivery> {
      if (!opaque.safeParse(id).success || !opaque.safeParse(token).success || !/^original\.[a-z0-9]{2,5}$/u.test(filename)) fail("METRICOOL_MEDIA_INPUT", 404);
      // Unknown and wrong-token anonymous requests must not trigger a DPAPI/key
      // operation. The later authenticated decryption still verifies all AAD.
      privateRoot(root); const preflight = pinned(pathFor(id), fileLimit);
      try {
        const envelope = envelopeSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(preflight.bytes)));
        if (envelope.id !== id || envelope.expiresAt <= now() || !timingSafeEqual(Buffer.from(envelope.tokenHash, "hex"), Buffer.from(digest(token), "hex"))) fail("METRICOOL_MEDIA_AUTHORITY", 404);
      } finally { preflight.bytes.fill(0); }
      const credentials = await key();
      try {
        preflight.assertCurrent();
        const saved = decode(pathFor(id), credentials);
        try {
          if (!timingSafeEqual(Buffer.from(saved.envelope.tokenHash, "hex"), Buffer.from(digest(token), "hex")) || saved.metadata.binding.expiresAt <= now() || filename !== "original." + saved.metadata.extension) fail("METRICOOL_MEDIA_AUTHORITY", 404);
          const authority = await admit(saved.metadata.binding, "fetch"); saved.assertCurrent();
          if (saved.metadata.binding.expiresAt <= now()) fail("METRICOOL_MEDIA_AUTHORITY", 404);
          authority?.assertCurrent();
          const view = Object.freeze({ body: saved.bytes, mimeType: saved.metadata.mimeType, sizeBytes: saved.metadata.sizeBytes, sha256: saved.metadata.binding.selection.sha256, filename, expiresAt: saved.metadata.binding.expiresAt });
          issued.set(view, { metadata: saved.metadata, assertCurrent: saved.assertCurrent }); return view;
        } catch (error) { saved.bytes.fill(0); throw error; }
      } finally { credentials.bytes.fill(0); }
    },
    async prepareViewFence(view: MetricoolPublisherMediaDelivery): Promise<Fence> {
      const proof = issued.get(view); if (!proof) fail("METRICOOL_MEDIA_AUTHORITY", 403);
      const authority = await admit(proof.metadata.binding, "fetch");
      const assertCurrent = () => { if (now() >= proof.metadata.binding.expiresAt || view.body.length !== proof.metadata.sizeBytes || digest(view.body) !== proof.metadata.binding.selection.sha256) fail("METRICOOL_MEDIA_CHANGED", 409); proof.assertCurrent(); authority?.assertCurrent(); };
      assertCurrent(); return Object.freeze({ assertCurrent });
    },
  };
}
export type MetricoolPublisherMedia = ReturnType<typeof createMetricoolPublisherMedia>;
