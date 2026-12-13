/** Owner-invoked Metricool custody. No provider calls, key bootstrap or HTTP
 * credential import. Secret-bearing returns are INTERNAL to the fixed MCP client. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertNativeGooglePrivateBase } from "./google-private-storage.js";
import { loadLegacySocialEncryption } from "./legacy-social-encryption.js";
import { parseStrictSocialJson } from "./legacy-social-json.js";

const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), text = (max: number) => z.string().min(1).max(max).refine(s => !/[\u0000-\u001f\u007f]/u.test(s));
const actorSchema = z.object({ tenantId: z.literal("client-chicagoshots"), userId: text(180), authSessionId: text(180) }).strict();
const oauthSchema = z.object({ clientId: text(1024), redirectUri: z.literal("https://app.phantomforce.online/app/metricool-callback.html") }).strict();
const tokenSchema = z.object({ accessToken: text(16384), refreshToken: text(16384).optional(), expiresAt: z.number().int().positive().safe(), scopes: z.tuple([z.literal("mcp:read")]), tokenType: z.literal("Bearer") }).strict();
const timezone = z.string().min(1).max(100).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return !/^[+-]/u.test(value); } catch { return false; }
});
const networks = ["instagram", "facebook", "youtube", "tiktok"] as const;
const brandSchema = z.object({ id: text(180), name: text(300), timezone: timezone.optional(), networks: z.array(z.enum(networks)).max(4).refine(values => new Set(values).size === values.length).optional() }).strict();
const stamp = z.string().datetime(), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => { const date = new Date(value + "T00:00:00Z"); return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value; });
const artifactSchema = z.object({ brandId: text(180), network: text(80), from: day, to: day, metricIds: z.array(text(180)).min(1).max(50), result: z.unknown(), observedAt: stamp }).strict();
const pendingSchema = z.object({ attemptId: opaque, sessionId: text(180), stateDigest: z.string().regex(/^[a-f0-9]{64}$/u), verifier: z.string().regex(/^[A-Za-z0-9_-]{64}$/u), oauth: oauthSchema, phase: z.enum(["pending", "exchanging"]), expiresAt: z.number().int().positive().safe() }).strict();
// The legacy artifact remains the latest report. Optional archives hold only
// OTHER networks, once each, so old single-report ciphertext needs no rewrite.
const connectionSchema = z.object({ connectionId: opaque, oauth: oauthSchema, tokens: tokenSchema, createdAt: stamp, updatedAt: stamp, brands: z.array(brandSchema).max(100), selectedBrandId: text(180).nullable(), artifact: artifactSchema.nullable(), artifacts: z.array(artifactSchema).max(3).optional() }).strict();
const documentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal("client-chicagoshots"), userId: text(180), version: z.number().int().nonnegative().safe(), epoch: opaque, pending: pendingSchema.nullable(), connection: connectionSchema.nullable() }).strict();
const envelopeSchema = z.object({ purpose: z.literal("phantomforce.metricool.custody.v1"), version: z.literal(1), owner: z.string().regex(/^[a-f0-9]{64}$/u), revision: z.number().int().positive().safe(), keyId: text(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().max(4 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
export type MetricoolActor = z.infer<typeof actorSchema>;
export type MetricoolOAuthContext = z.infer<typeof oauthSchema>;
export type MetricoolTokens = z.infer<typeof tokenSchema>;
export type MetricoolBrand = z.infer<typeof brandSchema>;
export type MetricoolArtifact = z.infer<typeof artifactSchema>;
type Document = z.infer<typeof documentSchema>;
export type MetricoolOperation = "read" | "start" | "consume" | "install" | "provider" | "refresh" | "brands" | "select" | "artifact" | "disconnect";
declare const leaseBrand: unique symbol;
export type MetricoolLease = Readonly<{ [leaseBrand]: true }>;
export type MetricoolViewFence = Readonly<{ assertCurrent: () => void }>;
export type MetricoolStoreOptions = { root?: string; authorize: (actor: Readonly<MetricoolActor>, operation: MetricoolOperation) => boolean | Promise<boolean>; encryption?: () => { secret: string; keyId: string } | Promise<{ secret: string; keyId: string }>; now?: () => number };
const storeErrorMessages: Readonly<Record<string, string>> = Object.freeze({
  METRICOOL_CONFLICT: "The Metricool connection changed. Refresh before continuing.",
  METRICOOL_AUTHORITY: "Current ChicagoShots owner authorization is required.",
  METRICOOL_BRAND_REQUIRED: "Choose your Metricool brand before refreshing reports.",
});
export class MetricoolStoreError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 503) {
    super(Object.hasOwn(storeErrorMessages, code) ? storeErrorMessages[code] : "Private Metricool connection data could not be verified. Saved data was preserved.");
    this.name = "MetricoolStoreError";
  }
}
const fail = (code = "METRICOOL_STORAGE", status = 503): never => { throw new MetricoolStoreError(code, status); };
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex"), random = () => randomBytes(32).toString("base64url"), maximum = 4 * 1024 * 1024;
const samePath = (a: string, b: string) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")];
const servedRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(name => join(root, name)));
const inside = (base: string, file: string) => { const part = relative(base, file); return part === "" || !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep); };
function privateRoot(root: string) {
  try {
    assertNativeGooglePrivateBase(root);
    let cursor = root;
    while (true) { try { const stat = lstatSync(cursor); if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(realpathSync(cursor), cursor)) fail(); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const parent = dirname(cursor); if (parent === cursor) fail(); cursor = parent; } }
    for (const served of servedRoots) { try { if (inside(realpathSync(served), root)) fail(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
  } catch { fail("METRICOOL_PRIVATE_ROOT"); }
}
function pinned(path: string): Buffer | null {
  let fd: number | undefined, observed = false;
  try {
    const before = lstatSync(path); observed = true;
    const regular = (s: typeof before) => s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size > 0 && s.size <= maximum;
    const matches = (s: typeof before) => regular(s) && s.dev === before.dev && s.ino === before.ino && s.size === before.size && s.mtimeMs === before.mtimeMs && s.ctimeMs === before.ctimeMs;
    if (!regular(before) || !samePath(realpathSync(path), path)) fail();
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); if (!matches(fstatSync(fd))) fail();
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(fd, bytes, offset, Math.min(65536, bytes.length - offset), offset); if (!count) fail(); offset += count; }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset) !== 0 || !matches(fstatSync(fd)) || !matches(lstatSync(path))) fail();
    return bytes;
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof MetricoolStoreError) throw error; return fail(); }
  finally { if (fd !== undefined) closeSync(fd); }
}
function checked<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> { const result = schema.safeParse(structuredClone(input)); if (!result.success) return fail("METRICOOL_INPUT", 400); return result.data; }
function jsonValue(value: unknown) {
  let nodes = 0;
  function visit(item: unknown, depth: number): void {
    if (++nodes > 100000 || depth > 20) fail("METRICOOL_CAPACITY", 400);
    if (item === null || typeof item === "boolean" || typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item === "string" && item.length <= 32768) return;
    if (Array.isArray(item)) { if (item.length > 10000) fail("METRICOOL_CAPACITY", 400); for (const child of item) visit(child, depth + 1); return; }
    if (typeof item === "object" && item && Object.getPrototypeOf(item) === Object.prototype) { const entries = Object.entries(item); if (entries.length > 1000) fail("METRICOOL_CAPACITY", 400); for (const [key, child] of entries) { if (key.length > 300 || ["__proto__", "constructor", "prototype"].includes(key)) fail("METRICOOL_INPUT", 400); visit(child, depth + 1); } return; }
    fail("METRICOOL_INPUT", 400);
  }
  visit(value, 0); if (Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024) fail("METRICOOL_CAPACITY", 400);
}
const queues = new Map<string, Promise<unknown>>();
export function createMetricoolStore(options: MetricoolStoreOptions) {
  const authorize = options.authorize, clock = options.now || Date.now, selectedRoot = options.root || process.env.PHANTOMFORCE_METRICOOL_DATA_DIR || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "PhantomForce", "metricool");
  if (!isAbsolute(selectedRoot) || typeof authorize !== "function") fail("METRICOOL_INPUT", 400);
  const root = resolve(selectedRoot);
  privateRoot(root);
  const encryption = options.encryption || (async () => { const result = await loadLegacySocialEncryption(); if (!result.ready) return fail("METRICOOL_KEY_UNAVAILABLE"); return { secret: result.secret, keyId: result.keyId }; });
  const issued = new WeakMap<object, { actor: MetricoolActor; kind: "connection" | "exchange"; version: number; epoch: string; attemptId?: string; deadline: number; expiresAt: number }>(), seen = new Set<string>();
  const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0) fail(); return value; };
  const allArtifacts = (connection: Document["connection"]): MetricoolArtifact[] => connection ? [...(connection.artifact ? [connection.artifact] : []), ...(connection.artifacts || [])] : [];
  function validDocument(doc: Document) {
    if (new Set(doc.connection?.brands.map(brand => brand.id)).size !== (doc.connection?.brands.length || 0)) fail();
    const connection = doc.connection;
    if (connection?.selectedBrandId && !connection.brands.some(brand => brand.id === connection.selectedBrandId)) fail();
    const reports = allArtifacts(connection);
    if (reports.length > 4 || new Set(reports.map(report => report.network)).size !== reports.length || connection?.artifacts?.length && !connection.artifact) fail();
    for (const report of reports) { if (report.brandId !== connection?.selectedBrandId || !networks.includes(report.network as typeof networks[number])) fail(); validateArtifact(report); }
  }
  function validateArtifact(value: MetricoolArtifact) { jsonValue(value.result); if (value.from > value.to || value.to > new Date(now()).toISOString().slice(0, 10) || Date.parse(value.observedAt) > now() || new Set(value.metricIds).size !== value.metricIds.length) fail("METRICOOL_INPUT", 400); }
  function metadata(doc: Document) { const connection = doc.connection; return { version: doc.version, connected: connection !== null, pending: doc.pending ? { attemptId: doc.pending.attemptId, phase: doc.pending.phase, expiresAt: doc.pending.expiresAt } : null,
    connection: connection ? { connectionId: connection.connectionId, epoch: doc.epoch, createdAt: connection.createdAt, updatedAt: connection.updatedAt, tokenExpiresAt: connection.tokens.expiresAt, selectedBrand: connection.brands.find(brand => brand.id === connection.selectedBrandId) || null, brandCount: connection.brands.length, cacheObservedAt: connection.artifact?.observedAt || null } : null }; }
  function issue(actor: MetricoolActor, doc: Document, kind: "connection" | "exchange") { const lease = Object.freeze(Object.create(null)) as MetricoolLease; issued.set(lease, { actor: { ...actor }, kind, version: doc.version, epoch: doc.epoch, attemptId: doc.pending?.attemptId, deadline: performance.now() + 120000, expiresAt: now() + 120000 }); return lease; }
  function assertLease(lease: MetricoolLease, actor: MetricoolActor, doc: Document, kind: "connection" | "exchange") {
    const saved = lease && typeof lease === "object" ? issued.get(lease) : undefined;
    if (!saved || saved.kind !== kind || saved.version !== doc.version || saved.epoch !== doc.epoch || performance.now() >= saved.deadline || now() >= saved.expiresAt || JSON.stringify(saved.actor) !== JSON.stringify(actor)
      || kind === "exchange" && (!doc.pending || doc.pending.phase !== "exchanging" || doc.pending.attemptId !== saved.attemptId || doc.pending.sessionId !== actor.authSessionId || now() >= doc.pending.expiresAt)
      || kind === "connection" && !doc.connection) fail("METRICOOL_CONFLICT", 409);
  }
  function privateConnection(actor: MetricoolActor, doc: Document) { if (!doc.connection) return fail("METRICOOL_CONFLICT", 409); return { lease: issue(actor, doc, "connection"), tokens: structuredClone(doc.connection.tokens), oauth: structuredClone(doc.connection.oauth), selectedBrand: doc.connection.brands.find(brand => brand.id === doc.connection!.selectedBrandId) || null, brands: structuredClone(doc.connection.brands), version: doc.version }; }
  async function transaction<T>(rawActor: MetricoolActor, operation: MetricoolOperation, work: (tx: { actor: MetricoolActor; doc: Document; save: (next: Document) => Promise<Document>; viewFence: () => MetricoolViewFence }) => Promise<T> | T): Promise<T> {
    const actor = Object.freeze(checked(actorSchema, rawActor)), owner = hash(JSON.stringify([actor.tenantId, actor.userId])), path = join(root, "metricool_" + owner + ".json"), lockPath = path + ".lock", pendingPath = path + ".pending";
    const admit = async () => { try { if (await authorize(actor, operation) !== true) fail("METRICOOL_AUTHORITY", 403); } catch (error) { if (error instanceof MetricoolStoreError) throw error; const status = (error as { statusCode?: number }).statusCode; return fail(status === 401 || status === 403 ? "METRICOOL_AUTHORITY" : "METRICOOL_AUTHORITY_UNAVAILABLE", status === 401 || status === 403 ? 403 : 503); } };
    await admit();
    const previous = queues.get(path) || Promise.resolve();
    const running = previous.catch(() => undefined).then(async () => {
      await admit(); privateRoot(root); await mkdir(root, { recursive: true, mode: 0o700 }); privateRoot(root);
      const rootIdentity = lstatSync(root), deadline = performance.now() + 3000; let gate: FileHandle | undefined;
      while (!gate) { try { gate = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("METRICOOL_BUSY"); await delay(15); } }
      const gateIdentity = await gate.stat();
      const guard = () => { privateRoot(root); const currentRoot = lstatSync(root), named = lstatSync(lockPath), opened = fstatSync(gate!.fd); if (currentRoot.dev !== rootIdentity.dev || currentRoot.ino !== rootIdentity.ino || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size !== 0 || named.dev !== gateIdentity.dev || named.ino !== gateIdentity.ino || opened.dev !== named.dev || opened.ino !== named.ino) fail(); };
      try {
        const credentials = checked(z.object({ secret: z.string().min(32).max(4096), keyId: text(64) }).strict(), await encryption()), key = createHash("sha256").update("phantomforce.metricool.custody.key.v1\0").update(credentials.secret).digest();
        const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.metricool.custody.v1", owner, revision, credentials.keyId]));
        await admit(); guard(); if (pinned(pendingPath)) fail("METRICOOL_RECOVERY_REQUIRED");
        const bytes = pinned(path); let expectedHash = bytes ? hash(bytes) : null;
        if (!bytes && seen.has(path)) fail();
        let doc: Document;
        if (bytes) {
          try { const sealed = envelopeSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes))); if (sealed.owner !== owner || sealed.keyId !== credentials.keyId) fail("METRICOOL_ORIGINAL_KEY_REQUIRED"); const cipher = Buffer.from(sealed.ciphertext, "base64"); if (cipher.toString("base64") !== sealed.ciphertext) fail(); const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex")); const clear = Buffer.concat([decipher.update(cipher), decipher.final()]); try { doc = documentSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(clear))); } finally { clear.fill(0); } if (doc.version !== sealed.revision || doc.tenantId !== actor.tenantId || doc.userId !== actor.userId) fail(); validDocument(doc); seen.add(path); } catch (error) { if (error instanceof MetricoolStoreError) throw error; return fail(); }
        } else doc = { schemaVersion: 1, tenantId: actor.tenantId, userId: actor.userId, version: 0, epoch: random(), pending: null, connection: null };
        const head = () => { guard(); const actual = pinned(path); if ((actual ? hash(actual) : null) !== expectedHash) fail("METRICOOL_CONFLICT", 409); };
        const viewFence = (): MetricoolViewFence => {
          const originalHash = expectedHash, originalRoot = { dev: rootIdentity.dev, ino: rootIdentity.ino };
          return Object.freeze({ assertCurrent() {
            // Intentionally independent of the now-closed transaction gate.
            // The HTTP boundary must perform fresh DB authority first, then
            // this synchronous check last, without another await before send.
            try {
              privateRoot(root); const currentRoot = lstatSync(root);
              if (currentRoot.dev !== originalRoot.dev || currentRoot.ino !== originalRoot.ino) fail("METRICOOL_CONFLICT", 409);
              try { lstatSync(pendingPath); fail("METRICOOL_CONFLICT", 409); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
              const actual = pinned(path);
              if ((actual ? hash(actual) : null) !== originalHash) fail("METRICOOL_CONFLICT", 409);
              privateRoot(root); const finalRoot = lstatSync(root);
              if (finalRoot.dev !== originalRoot.dev || finalRoot.ino !== originalRoot.ino) fail("METRICOOL_CONFLICT", 409);
            } catch (error) { if (error instanceof MetricoolStoreError) throw error; fail(); }
          } });
        };
        let savedOnce = false;
        const save = async (raw: Document) => {
          if (savedOnce) fail("METRICOOL_CONFLICT", 409);
          const next = checked(documentSchema, { ...raw, version: doc.version + 1 }); if (next.tenantId !== actor.tenantId || next.userId !== actor.userId) fail(); validDocument(next);
          const clear = Buffer.from(JSON.stringify(next)); if (clear.length > 2 * 1024 * 1024 + 131072) fail("METRICOOL_CAPACITY", 409);
          const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.version)); let encrypted: Buffer; try { encrypted = Buffer.concat([cipher.update(clear), cipher.final()]); } finally { clear.fill(0); }
          const output = Buffer.from(JSON.stringify({ purpose: "phantomforce.metricool.custody.v1", version: 1, owner, revision: next.version, keyId: credentials.keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: encrypted.toString("base64") })); encrypted.fill(0); if (output.length > maximum) fail("METRICOOL_CAPACITY", 409);
          let writer: FileHandle | undefined, owned = false; const outputHash = hash(output);
          try { await admit(); head(); writer = await open(pendingPath, "wx+", 0o600); const identity = await writer.stat(); await writer.writeFile(output); await writer.sync(); owned = true;
            await admit(); head(); const staged = lstatSync(pendingPath), stagedBytes = pinned(pendingPath); if (staged.dev !== identity.dev || staged.ino !== identity.ino || !stagedBytes || hash(stagedBytes) !== outputHash) fail();
            renameSync(pendingPath, path); expectedHash = outputHash; owned = false; savedOnce = true; seen.add(path); return next;
          } finally { if (owned && writer) { try { const named = lstatSync(pendingPath), opened = fstatSync(writer.fd), staged = pinned(pendingPath); if (named.dev === opened.dev && named.ino === opened.ino && staged && hash(staged) === outputHash) unlinkSync(pendingPath); } catch { /* Unknown residue remains for controlled review. */ } } await writer?.close(); }
        };
        const result = await work({ actor, doc, save, viewFence }); await admit(); head(); return result;
      } finally { try { guard(); unlinkSync(lockPath); } finally { await gate.close(); } }
    });
    queues.set(path, running); try { return await running; } catch (error) { if (error instanceof MetricoolStoreError) throw error; return fail(); } finally { if (queues.get(path) === running) queues.delete(path); }
  }
  const expect = (doc: Document, version: number) => { if (!Number.isSafeInteger(version) || version !== doc.version) fail("METRICOOL_CONFLICT", 409); };
  function checkedBrands(input: MetricoolBrand[]) {
    const brands = checked(z.array(brandSchema).max(100), input);
    if (new Set(brands.map(brand => brand.id)).size !== brands.length) fail("METRICOOL_INPUT", 400);
    return brands;
  }
  return {
    status: (actor: MetricoolActor) => transaction(actor, "read", ({ doc }) => metadata(doc)),
    prepareViewFence: (actor: MetricoolActor, expectedVersion: number) => transaction(actor, "read", ({ doc, viewFence }) => { expect(doc, expectedVersion); return viewFence(); }),
    brands: (actor: MetricoolActor) => transaction(actor, "read", ({ doc }) => ({ version: doc.version, brands: structuredClone(doc.connection?.brands || []), selectedBrand: structuredClone(doc.connection?.brands.find(brand => brand.id === doc.connection?.selectedBrandId) || null) })),
    async start(actor: MetricoolActor, input: { expectedVersion: number; oauth: MetricoolOAuthContext }) { const fields = checked(z.object({ expectedVersion: z.number().int().nonnegative().safe(), oauth: oauthSchema }).strict(), input); return transaction(actor, "start", async ({ actor, doc, save }) => { expect(doc, fields.expectedVersion); const state = random(), verifier = randomBytes(48).toString("base64url"), attemptId = random(), expiresAt = now() + 600000; const next = await save({ ...doc, pending: { attemptId, sessionId: actor.authSessionId, stateDigest: hash(state), verifier, oauth: fields.oauth, phase: "pending", expiresAt } }); return { attemptId, state, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), expiresAt, version: next.version }; }); },
    async consume(actor: MetricoolActor, input: { attemptId: string; state: string }) {
      const fields = checked(z.object({ attemptId: opaque, state: opaque }).strict(), input);
      return transaction(actor, "consume", async ({ actor, doc, save }) => {
        const pending = doc.pending;
        if (!pending || pending.attemptId !== fields.attemptId || pending.stateDigest !== hash(fields.state)
          || pending.sessionId !== actor.authSessionId || pending.phase !== "pending" || now() >= pending.expiresAt) return fail("METRICOOL_CONFLICT", 409);
        const next = await save({ ...doc, pending: { ...pending, phase: "exchanging" } });
        return {
          lease: issue(actor, next, "exchange"), oauth: structuredClone(pending.oauth), codeVerifier: pending.verifier,
          reconnect: Boolean(next.connection?.selectedBrandId),
        };
      });
    },
    assertExchange: (actor: MetricoolActor, lease: MetricoolLease) => transaction(actor, "consume", ({ actor, doc }) => { assertLease(lease, actor, doc, "exchange"); }),
    expireExchange: (actor: MetricoolActor, lease: MetricoolLease) => transaction(actor, "consume", async ({ actor, doc, save }) => {
      assertLease(lease, actor, doc, "exchange");
      await save({ ...doc, pending: { ...doc.pending!, expiresAt: now() } });
    }),
    async install(actor: MetricoolActor, lease: MetricoolLease, input: MetricoolTokens, verifiedBrands?: MetricoolBrand[]) {
      const tokens = checked(tokenSchema, input), brands = verifiedBrands === undefined ? [] : checkedBrands(verifiedBrands);
      return transaction(actor, "install", async ({ actor, doc, save }) => {
        assertLease(lease, actor, doc, "exchange");
        const installedAt = now();
        if (tokens.expiresAt <= installedAt || (doc.connection?.selectedBrandId && verifiedBrands === undefined)) fail("METRICOOL_INPUT", 400);
        const at = new Date(installedAt).toISOString();
        const selectedBrand = brands.find(brand => brand.id === doc.connection?.selectedBrandId);
        const networkInventory = selectedBrand?.networks;
        // The new grant must independently confirm the exact selected brand.
        // Unknown network inventory does not assert that an archived network is connected.
        const [artifact, ...artifacts] = selectedBrand
          ? allArtifacts(doc.connection).filter(report => !networkInventory || networkInventory.some(network => network === report.network))
          : [];
        const next = await save({ ...doc, epoch: random(), pending: null, connection: {
          connectionId: random(), oauth: doc.pending!.oauth, tokens, createdAt: at, updatedAt: at,
          brands, selectedBrandId: selectedBrand?.id ?? null, artifact: artifact ?? null,
          ...(artifacts.length ? { artifacts } : {}),
        } });
        return metadata(next);
      });
    },
    connection: (actor: MetricoolActor, expectedVersion: number) => transaction(actor, "provider", ({ actor, doc }) => { expect(doc, expectedVersion); return privateConnection(actor, doc); }),
    assertConnection: (actor: MetricoolActor, lease: MetricoolLease) => transaction(actor, "provider", ({ actor, doc }) => { assertLease(lease, actor, doc, "connection"); }),
    async refresh(actor: MetricoolActor, lease: MetricoolLease, input: MetricoolTokens) { const tokens = checked(tokenSchema, input); return transaction(actor, "refresh", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); if (tokens.expiresAt <= now()) fail("METRICOOL_INPUT", 400); const retained = { ...tokens, ...(tokens.refreshToken || !doc.connection!.tokens.refreshToken ? {} : { refreshToken: doc.connection!.tokens.refreshToken }) }; const next = await save({ ...doc, connection: { ...doc.connection!, tokens: retained, updatedAt: new Date(now()).toISOString() } }); return privateConnection(actor, next); }); },
    async setBrands(actor: MetricoolActor, lease: MetricoolLease, input: MetricoolBrand[]) { const brands = checkedBrands(input); return transaction(actor, "brands", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); const selectedBrandId = brands.some(brand => brand.id === doc.connection!.selectedBrandId) ? doc.connection!.selectedBrandId : null; const next = await save({ ...doc, connection: { ...doc.connection!, brands, selectedBrandId, artifact: selectedBrandId ? doc.connection!.artifact : null, ...(selectedBrandId ? {} : { artifacts: [] }), updatedAt: new Date(now()).toISOString() } }); return privateConnection(actor, next); }); },
    async selectBrand(actor: MetricoolActor, lease: MetricoolLease, rawId: string) { const brandId = checked(text(180), rawId); return transaction(actor, "select", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); if (!doc.connection!.brands.some(brand => brand.id === brandId)) fail("METRICOOL_INPUT", 400); if (doc.connection!.selectedBrandId === brandId) return metadata(doc); return metadata(await save({ ...doc, connection: { ...doc.connection!, selectedBrandId: brandId, artifact: null, artifacts: [], updatedAt: new Date(now()).toISOString() } })); }); },
    async storeArtifact(actor: MetricoolActor, lease: MetricoolLease, input: MetricoolArtifact) { const artifact = checked(artifactSchema, input); validateArtifact(artifact); if (!networks.includes(artifact.network as typeof networks[number])) return fail("METRICOOL_INPUT", 400); return transaction(actor, "artifact", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); if (doc.connection!.selectedBrandId !== artifact.brandId) fail("METRICOOL_CONFLICT", 409); const archived = allArtifacts(doc.connection).filter(report => report.network !== artifact.network); return metadata(await save({ ...doc, connection: { ...doc.connection!, artifact, artifacts: archived, updatedAt: new Date(now()).toISOString() } })); }); },
    artifact: (actor: MetricoolActor) => transaction(actor, "read", ({ doc }) => structuredClone(doc.connection?.artifact || null)),
    artifacts: (actor: MetricoolActor) => transaction(actor, "read", ({ doc }) => ({ version: doc.version, artifacts: structuredClone(allArtifacts(doc.connection).sort((left, right) => networks.indexOf(left.network as typeof networks[number]) - networks.indexOf(right.network as typeof networks[number]))) })),
    async disconnect(actor: MetricoolActor, input: { expectedVersion: number }) { const fields = checked(z.object({ expectedVersion: z.number().int().nonnegative().safe() }).strict(), input); return transaction(actor, "disconnect", async ({ doc, save }) => { expect(doc, fields.expectedVersion); return metadata(await save({ ...doc, epoch: random(), connection: null, pending: null })); }); },
  };
}
export type MetricoolStore = ReturnType<typeof createMetricoolStore>;
