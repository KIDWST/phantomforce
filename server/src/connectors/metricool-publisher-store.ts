import { publisherResolvedDraftSchema, publisherReviewSchema, publisherSubmissionSchema, publisherReceiptSchema, publisherPublicationSnapshotSchema, publisherDigest, publisherContentDigest, publisherSavedDraftSchema, publisherLocalDraftSchema, campaignReference, type PublisherResolvedDraft, type PublisherNetwork, type PublisherReceipt, type PublisherPublicationSnapshot } from "./metricool-publisher-data.js";
/** Owner-invoked MetricoolPublisher custody. No provider calls, key bootstrap or HTTP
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
const oauthSchema = z.object({ clientId: text(1024), redirectUri: z.literal("https://app.phantomforce.online/app/metricool-publisher-callback.html") }).strict();
const tokenSchema = z.object({ accessToken: text(16384), refreshToken: text(16384).optional(), expiresAt: z.number().int().positive().safe(), scopes: z.tuple([z.literal("mcp:read"), z.literal("mcp:write")]), tokenType: z.literal("Bearer") }).strict();
const timezone = z.string().min(1).max(100).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return !/^[+-]/u.test(value); } catch { return false; }
});
const networks = ["instagram", "facebook", "youtube", "tiktok"] as const;
export const publisherAccountSchema = z.object({ network: z.enum(networks), accountId: text(180), name: text(300) }).strict();
export const publisherBrandSchema = z.object({ id: text(180), name: text(300), timezone: timezone.optional(), accounts: z.array(publisherAccountSchema).max(4) }).strict();
const stamp = z.string().datetime();
const pendingSchema = z.object({ attemptId: opaque, sessionId: text(180), stateDigest: z.string().regex(/^[a-f0-9]{64}$/u), verifier: z.string().regex(/^[A-Za-z0-9_-]{64}$/u), oauth: oauthSchema, phase: z.enum(["pending", "exchanging"]), expiresAt: z.number().int().positive().safe() }).strict();
const connectionSchema = z.object({ connectionId: opaque, oauth: oauthSchema, tokens: tokenSchema, createdAt: stamp, updatedAt: stamp, brands: z.array(publisherBrandSchema).max(100), selectedBrandId: text(180).nullable(), capabilities: z.unknown().nullable() }).strict();
const documentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal("client-chicagoshots"), userId: text(180), version: z.number().int().nonnegative().safe(), epoch: opaque, pending: pendingSchema.nullable(), connection: connectionSchema.nullable(), reviews: z.array(publisherReviewSchema).max(100), submissions: z.array(publisherSubmissionSchema).max(200), savedDrafts: z.array(publisherSavedDraftSchema).max(50) }).strict();
const envelopeSchema = z.object({ purpose: z.literal("phantomforce.metricool.publisher.custody.v1"), version: z.literal(1), owner: z.string().regex(/^[a-f0-9]{64}$/u), revision: z.number().int().positive().safe(), keyId: text(64), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u), ciphertext: z.string().max(4 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
export type MetricoolPublisherActor = z.infer<typeof actorSchema>;
export type MetricoolPublisherOAuthContext = z.infer<typeof oauthSchema>;
export type MetricoolPublisherTokens = z.infer<typeof tokenSchema>;
export type MetricoolPublisherBrand = z.infer<typeof publisherBrandSchema>;

type Document = z.infer<typeof documentSchema>;
export type MetricoolPublisherOperation = "read" | "start" | "consume" | "install" | "provider" | "providerRead" | "refresh" | "brands" | "select" | "review" | "schedule" | "media" | "draft" | "disconnect";
declare const leaseBrand: unique symbol;
export type MetricoolPublisherLease = Readonly<{ [leaseBrand]: true }>;
export type MetricoolPublisherViewFence = Readonly<{ assertCurrent: () => void }>;
export type MetricoolPublisherStoreOptions = { root?: string; authorize: (actor: Readonly<MetricoolPublisherActor>, operation: MetricoolPublisherOperation) => boolean | Promise<boolean>; encryption?: () => { secret: string; keyId: string } | Promise<{ secret: string; keyId: string }>; now?: () => number };
export class MetricoolPublisherStoreError extends Error { constructor(public readonly code: string, public readonly statusCode = 503) { super(code === "METRICOOL_CONFLICT" ? "The MetricoolPublisher connection changed. Refresh before continuing." : code === "METRICOOL_AUTHORITY" ? "Current ChicagoShots owner authorization is required." : code === "METRICOOL_DUPLICATE_SUBMISSION" ? "This draft already has a scheduled or uncertain Metricool attempt. Check its existing result before starting another." : "Private MetricoolPublisher connection data could not be verified. Saved data was preserved."); this.name = "MetricoolPublisherStoreError"; } }
const fail = (code = "METRICOOL_STORAGE", status = 503): never => { throw new MetricoolPublisherStoreError(code, status); };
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
  } catch (error) { if (!observed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (error instanceof MetricoolPublisherStoreError) throw error; return fail(); }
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
export function createMetricoolPublisherStore(options: MetricoolPublisherStoreOptions) {
  const authorize = options.authorize, clock = options.now || Date.now, selectedRoot = options.root || process.env.PHANTOMFORCE_METRICOOL_PUBLISHER_DATA_DIR || join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "PhantomForce", "metricool-publisher");
  if (!isAbsolute(selectedRoot) || typeof authorize !== "function") fail("METRICOOL_INPUT", 400);
  const root = resolve(selectedRoot);
  privateRoot(root);
  const encryption = options.encryption || (async () => { const result = await loadLegacySocialEncryption(); if (!result.ready) return fail("METRICOOL_KEY_UNAVAILABLE"); return { secret: result.secret, keyId: result.keyId }; });
  const issued = new WeakMap<object, { actor: MetricoolPublisherActor; kind: "connection" | "exchange"; version: number; epoch: string; attemptId?: string; deadline: number; expiresAt: number }>(), seen = new Set<string>();
  const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0) fail(); return value; };
  function validDocument(doc: Document) {
    if (new Set(doc.connection?.brands.map(brand => brand.id)).size !== (doc.connection?.brands.length || 0)) fail();
    if (doc.connection?.selectedBrandId && !doc.connection.brands.some(brand => brand.id === doc.connection!.selectedBrandId)) fail();
    for (const brand of doc.connection?.brands || []) if (new Set(brand.accounts.map(account => account.network)).size !== brand.accounts.length) fail();
    if (new Set(doc.reviews.map(row => row.reviewId)).size !== doc.reviews.length || new Set(doc.submissions.map(row => row.requestId)).size !== doc.submissions.length) fail();
    for (const row of doc.reviews) if (publisherDigest(row.draft) !== row.digest) fail();
    for (const row of doc.submissions) if (publisherDigest(row.draft) !== row.digest || row.targets.length !== row.draft.targets.length || row.targets.some(target => !row.draft.targets.some(original => original.network === target.network && original.accountId === target.accountId)) || new Set(row.targets.map(target => target.network)).size !== row.targets.length) fail();
  }
  function metadata(doc: Document) { const connection = doc.connection; return { version: doc.version, connected: connection !== null, pending: doc.pending ? { attemptId: doc.pending.attemptId, phase: doc.pending.phase, expiresAt: doc.pending.expiresAt } : null,
    connection: connection ? { connectionId: connection.connectionId, epoch: doc.epoch, createdAt: connection.createdAt, updatedAt: connection.updatedAt, tokenExpiresAt: connection.tokens.expiresAt, selectedBrand: connection.brands.find(brand => brand.id === connection.selectedBrandId) || null, brands: connection.brands, capabilities: connection.capabilities } : null,
    savedDrafts: structuredClone(doc.savedDrafts), submissions: doc.submissions.map(({ sessionId: _session, epoch: _epoch, ...row }) => ({ ...row, state: row.targets.every(target => target.state === "scheduled") ? "scheduled" as const : "attention" as const })) }; }
  function issue(actor: MetricoolPublisherActor, doc: Document, kind: "connection" | "exchange") { const lease = Object.freeze(Object.create(null)) as MetricoolPublisherLease; issued.set(lease, { actor: { ...actor }, kind, version: doc.version, epoch: doc.epoch, attemptId: doc.pending?.attemptId, deadline: performance.now() + 120000, expiresAt: now() + 120000 }); return lease; }
  function assertLease(lease: MetricoolPublisherLease, actor: MetricoolPublisherActor, doc: Document, kind: "connection" | "exchange") {
    const saved = lease && typeof lease === "object" ? issued.get(lease) : undefined;
    if (!saved || saved.kind !== kind || saved.version !== doc.version || saved.epoch !== doc.epoch || performance.now() >= saved.deadline || now() >= saved.expiresAt || JSON.stringify(saved.actor) !== JSON.stringify(actor)
      || kind === "exchange" && (!doc.pending || doc.pending.phase !== "exchanging" || doc.pending.attemptId !== saved.attemptId || doc.pending.sessionId !== actor.authSessionId || now() >= doc.pending.expiresAt)
      || kind === "connection" && !doc.connection) fail("METRICOOL_CONFLICT", 409);
  }
  function privateConnection(actor: MetricoolPublisherActor, doc: Document) { if (!doc.connection) return fail("METRICOOL_CONFLICT", 409); return { lease: issue(actor, doc, "connection"), tokens: structuredClone(doc.connection.tokens), oauth: structuredClone(doc.connection.oauth), selectedBrand: doc.connection.brands.find(brand => brand.id === doc.connection!.selectedBrandId) || null, brands: structuredClone(doc.connection.brands), version: doc.version }; }
  async function transaction<T>(rawActor: MetricoolPublisherActor, operation: MetricoolPublisherOperation, work: (tx: { actor: MetricoolPublisherActor; doc: Document; save: (next: Document) => Promise<Document>; viewFence: () => MetricoolPublisherViewFence; finalGuard: (guard: () => void) => void }) => Promise<T> | T): Promise<T> {
    const actor = Object.freeze(checked(actorSchema, rawActor)), owner = hash(JSON.stringify([actor.tenantId, actor.userId])), path = join(root, "metricool_publisher_" + owner + ".json"), lockPath = path + ".lock", pendingPath = path + ".pending";
    const admit = async () => { try { if (await authorize(actor, operation) !== true) fail("METRICOOL_AUTHORITY", 403); } catch (error) { if (error instanceof MetricoolPublisherStoreError) throw error; const status = (error as { statusCode?: number }).statusCode; return fail(status === 401 || status === 403 ? "METRICOOL_AUTHORITY" : "METRICOOL_AUTHORITY_UNAVAILABLE", status === 401 || status === 403 ? 403 : 503); } };
    await admit();
    const previous = queues.get(path) || Promise.resolve();
    const running = previous.catch(() => undefined).then(async () => {
      await admit(); privateRoot(root); await mkdir(root, { recursive: true, mode: 0o700 }); privateRoot(root);
      const rootIdentity = lstatSync(root), deadline = performance.now() + 3000; let gate: FileHandle | undefined;
      while (!gate) { try { gate = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("METRICOOL_BUSY"); await delay(15); } }
      const gateIdentity = await gate.stat();
      const guard = () => { privateRoot(root); const currentRoot = lstatSync(root), named = lstatSync(lockPath), opened = fstatSync(gate!.fd); if (currentRoot.dev !== rootIdentity.dev || currentRoot.ino !== rootIdentity.ino || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size !== 0 || named.dev !== gateIdentity.dev || named.ino !== gateIdentity.ino || opened.dev !== named.dev || opened.ino !== named.ino) fail(); };
      try {
        const credentials = checked(z.object({ secret: z.string().min(32).max(4096), keyId: text(64) }).strict(), await encryption()), key = createHash("sha256").update("phantomforce.metricool.publisher.custody.key.v1\0").update(credentials.secret).digest();
        const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.metricool.publisher.custody.v1", owner, revision, credentials.keyId]));
        await admit(); guard(); if (pinned(pendingPath)) fail("METRICOOL_RECOVERY_REQUIRED");
        const bytes = pinned(path); let expectedHash = bytes ? hash(bytes) : null;
        if (!bytes && seen.has(path)) fail();
        let doc: Document;
        if (bytes) {
          try { const sealed = envelopeSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(bytes))); if (sealed.owner !== owner || sealed.keyId !== credentials.keyId) fail("METRICOOL_ORIGINAL_KEY_REQUIRED"); const cipher = Buffer.from(sealed.ciphertext, "base64"); if (cipher.toString("base64") !== sealed.ciphertext) fail(); const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "hex")); const clear = Buffer.concat([decipher.update(cipher), decipher.final()]); try { doc = documentSchema.parse(parseStrictSocialJson(new TextDecoder("utf8", { fatal: true }).decode(clear))); } finally { clear.fill(0); } if (doc.version !== sealed.revision || doc.tenantId !== actor.tenantId || doc.userId !== actor.userId) fail(); validDocument(doc); seen.add(path); } catch (error) { if (error instanceof MetricoolPublisherStoreError) throw error; return fail(); }
        } else doc = { schemaVersion: 1, tenantId: actor.tenantId, userId: actor.userId, version: 0, epoch: random(), pending: null, connection: null, reviews: [], submissions: [], savedDrafts: [] };
        const head = () => { guard(); const actual = pinned(path); if ((actual ? hash(actual) : null) !== expectedHash) fail("METRICOOL_CONFLICT", 409); };
        const viewFence = (): MetricoolPublisherViewFence => {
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
            } catch (error) { if (error instanceof MetricoolPublisherStoreError) throw error; fail(); }
          } });
        };
        let savedOnce = false; const finalGuards: Array<() => void> = []; const finalGuard = (guard: () => void) => { finalGuards.push(guard); };
        const save = async (raw: Document) => {
          if (savedOnce) fail("METRICOOL_CONFLICT", 409);
          const next = checked(documentSchema, { ...raw, version: doc.version + 1 }); if (next.tenantId !== actor.tenantId || next.userId !== actor.userId) fail(); validDocument(next);
          const clear = Buffer.from(JSON.stringify(next)); if (clear.length > 2 * 1024 * 1024 + 131072) fail("METRICOOL_CAPACITY", 409);
          const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(next.version)); let encrypted: Buffer; try { encrypted = Buffer.concat([cipher.update(clear), cipher.final()]); } finally { clear.fill(0); }
          const output = Buffer.from(JSON.stringify({ purpose: "phantomforce.metricool.publisher.custody.v1", version: 1, owner, revision: next.version, keyId: credentials.keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: encrypted.toString("base64") })); encrypted.fill(0); if (output.length > maximum) fail("METRICOOL_CAPACITY", 409);
          let writer: FileHandle | undefined, owned = false; const outputHash = hash(output);
          try { await admit(); head(); writer = await open(pendingPath, "wx+", 0o600); const identity = await writer.stat(); await writer.writeFile(output); await writer.sync(); owned = true;
            await admit(); head(); const staged = lstatSync(pendingPath), stagedBytes = pinned(pendingPath); if (staged.dev !== identity.dev || staged.ino !== identity.ino || !stagedBytes || hash(stagedBytes) !== outputHash) fail();
            for (const current of finalGuards) current();
            renameSync(pendingPath, path); expectedHash = outputHash; owned = false; savedOnce = true; seen.add(path); return next;
          } finally { if (owned && writer) { try { const named = lstatSync(pendingPath), opened = fstatSync(writer.fd), staged = pinned(pendingPath); if (named.dev === opened.dev && named.ino === opened.ino && staged && hash(staged) === outputHash) unlinkSync(pendingPath); } catch { /* Unknown residue remains for controlled review. */ } } await writer?.close(); }
        };
        const result = await work({ actor, doc, save, viewFence, finalGuard }); await admit(); head(); return result;
      } finally { try { guard(); unlinkSync(lockPath); } finally { await gate.close(); } }
    });
    queues.set(path, running); try { return await running; } catch (error) { if (error instanceof MetricoolPublisherStoreError) throw error; return fail(); } finally { if (queues.get(path) === running) queues.delete(path); }
  }
  const expect = (doc: Document, version: number) => { if (!Number.isSafeInteger(version) || version !== doc.version) fail("METRICOOL_CONFLICT", 409); };
  return {
    assertVersion: (actor: MetricoolPublisherActor, expectedVersion: number) => transaction(actor, "provider", ({ doc }) => { expect(doc, expectedVersion); }),
    status: (actor: MetricoolPublisherActor) => transaction(actor, "read", ({ doc }) => metadata(doc)),
    prepareViewFence: (actor: MetricoolPublisherActor, expectedVersion: number) => transaction(actor, "read", ({ doc, viewFence }) => { expect(doc, expectedVersion); return viewFence(); }),
    async start(actor: MetricoolPublisherActor, input: { expectedVersion: number; oauth: MetricoolPublisherOAuthContext }) { const fields = checked(z.object({ expectedVersion: z.number().int().nonnegative().safe(), oauth: oauthSchema }).strict(), input); return transaction(actor, "start", async ({ actor, doc, save }) => { expect(doc, fields.expectedVersion); const state = random(), verifier = randomBytes(48).toString("base64url"), attemptId = random(), expiresAt = now() + 600000; const next = await save({ ...doc, pending: { attemptId, sessionId: actor.authSessionId, stateDigest: hash(state), verifier, oauth: fields.oauth, phase: "pending", expiresAt } }); return { attemptId, state, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), expiresAt, version: next.version }; }); },
    async consume(actor: MetricoolPublisherActor, input: { attemptId: string; state: string }) { const fields = checked(z.object({ attemptId: opaque, state: opaque }).strict(), input); return transaction(actor, "consume", async ({ actor, doc, save }) => { const pending = doc.pending; if (!pending || pending.attemptId !== fields.attemptId || pending.stateDigest !== hash(fields.state) || pending.sessionId !== actor.authSessionId || pending.phase !== "pending" || now() >= pending.expiresAt) return fail("METRICOOL_CONFLICT", 409); const next = await save({ ...doc, pending: { ...pending, phase: "exchanging" } }); return { lease: issue(actor, next, "exchange"), oauth: structuredClone(pending.oauth), codeVerifier: pending.verifier }; }); },
    assertExchange: (actor: MetricoolPublisherActor, lease: MetricoolPublisherLease) => transaction(actor, "consume", ({ actor, doc }) => { assertLease(lease, actor, doc, "exchange"); }),
    async install(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, input: MetricoolPublisherTokens) { const tokens = checked(tokenSchema, input); return transaction(actor, "install", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "exchange"); if (tokens.expiresAt <= now()) fail("METRICOOL_INPUT", 400); const at = new Date(now()).toISOString(); const next = await save({ ...doc, epoch: random(), pending: null, connection: { connectionId: random(), oauth: doc.pending!.oauth, tokens, createdAt: at, updatedAt: at, brands: [], selectedBrandId: null, capabilities: null } }); return metadata(next); }); },
    connection: (actor: MetricoolPublisherActor, expectedVersion: number, operation: "provider" | "providerRead" = "provider") => transaction(actor, operation, ({ actor, doc }) => { expect(doc, expectedVersion); return privateConnection(actor, doc); }),
    assertConnection: (actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, operation: "provider" | "providerRead" = "provider") => transaction(actor, operation, ({ actor, doc }) => { assertLease(lease, actor, doc, "connection"); }),
    async refresh(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, input: MetricoolPublisherTokens, operation: "refresh" | "providerRead" = "refresh") { const tokens = checked(tokenSchema, input); return transaction(actor, operation, async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); if (tokens.expiresAt <= now()) fail("METRICOOL_INPUT", 400); const retained = { ...tokens, ...(tokens.refreshToken || !doc.connection!.tokens.refreshToken ? {} : { refreshToken: doc.connection!.tokens.refreshToken }) }; const next = await save({ ...doc, connection: { ...doc.connection!, tokens: retained, updatedAt: new Date(now()).toISOString() } }); return privateConnection(actor, next); }); },
    async setBrands(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, input: MetricoolPublisherBrand[], capabilities: unknown) { const brands = checked(z.array(publisherBrandSchema).max(100), input); jsonValue(capabilities); return transaction(actor, "brands", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); const selectedBrandId = brands.some(brand => brand.id === doc.connection!.selectedBrandId) ? doc.connection!.selectedBrandId : null; return privateConnection(actor, await save({ ...doc, connection: { ...doc.connection!, brands, selectedBrandId, capabilities } })); }); },
    async selectBrand(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, rawId: string) { const brandId = checked(text(180), rawId); return transaction(actor, "select", async ({ actor, doc, save }) => { assertLease(lease, actor, doc, "connection"); if (!doc.connection!.brands.some(brand => brand.id === brandId)) fail("METRICOOL_INPUT", 400); if (doc.connection!.selectedBrandId === brandId) return metadata(doc); return metadata(await save({ ...doc, epoch: random(), connection: { ...doc.connection!, selectedBrandId: brandId } })); }); },
    async cancel(actor: MetricoolPublisherActor, expectedVersion: number) { return transaction(actor, "start", async ({ doc, save }) => { expect(doc, expectedVersion); return doc.pending ? metadata(await save({ ...doc, pending: null })) : metadata(doc); }); },
    async review(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, input: PublisherResolvedDraft, campaignId = "", assertCurrent: () => void = () => {}, projectId: string | null = null, clientContactId: string | null = null) { const draft = checked(publisherResolvedDraftSchema, input), linkedCampaign = checked(campaignReference, campaignId), linkedProject = projectId === null ? null : z.string().uuid().parse(projectId), linkedClient = clientContactId === null ? null : z.string().uuid().parse(clientContactId); return transaction(actor, "review", async ({ actor, doc, save, finalGuard }) => { finalGuard(assertCurrent); assertLease(lease, actor, doc, "connection"); const retained = doc.reviews.filter(row => row.expiresAt > now()); if (retained.length >= 100) fail("METRICOOL_CAPACITY", 409); if (doc.pending || draft.brandId !== doc.connection!.selectedBrandId) fail("METRICOOL_CONFLICT", 409); const row = { reviewId: random(), digest: publisherDigest(draft), expiresAt: now() + 600000, sessionId: actor.authSessionId, epoch: doc.epoch, campaignId: linkedCampaign, projectId: linkedProject, clientContactId: linkedClient, draft }; const next = await save({ ...doc, reviews: [...retained, row] }); return { version: next.version, review: structuredClone(row) }; }); },
    async claim(actor: MetricoolPublisherActor, raw: { expectedVersion: number; reviewId: string; digest: string; requestId: string }) { const input = checked(z.object({ expectedVersion: z.number().int().nonnegative().safe(), reviewId: opaque, digest: z.string().regex(/^[a-f0-9]{64}$/u), requestId: opaque }).strict(), raw); return transaction(actor, "schedule", async ({ actor, doc, save }) => { const existing = doc.submissions.find(row => row.requestId === input.requestId); if (existing) { if (existing.reviewId !== input.reviewId || existing.digest !== input.digest || existing.sessionId !== actor.authSessionId || existing.expectedVersion !== input.expectedVersion) fail("METRICOOL_CONFLICT", 409); return { version: doc.version, replayed: true, submission: structuredClone(existing), draft: null }; }
      expect(doc, input.expectedVersion); const review = doc.reviews.find(row => row.reviewId === input.reviewId); if (doc.pending || !review || review.digest !== input.digest || review.epoch !== doc.epoch || review.sessionId !== actor.authSessionId || review.expiresAt <= now() || doc.submissions.some(row => row.reviewId === input.reviewId) || !doc.connection || review.draft.brandId !== doc.connection.selectedBrandId) return fail("METRICOOL_CONFLICT", 409);
      if (doc.submissions.some(previous => { const original = previous; return previous.targets.some(target => ["claimed", "scheduled", "attention"].includes(target.state)) && (original.draft.draftId === review.draft.draftId || publisherContentDigest(original.draft) === publisherContentDigest(review.draft)); })) return fail("METRICOOL_DUPLICATE_SUBMISSION", 409);
      if (doc.submissions.length >= 200) fail("METRICOOL_CAPACITY", 409); const submission = { id: random(), requestId: input.requestId, expectedVersion: input.expectedVersion, reviewId: review.reviewId, digest: review.digest, sessionId: actor.authSessionId, epoch: doc.epoch, createdAt: new Date(now()).toISOString(), campaignId: review.campaignId || "", projectId: review.projectId, clientContactId: review.clientContactId, draft: structuredClone(review.draft), targets: review.draft.targets.map(target => ({ network: target.network, accountId: target.accountId, state: "pending" as const })) };
      const next = await save({ ...doc, submissions: [...doc.submissions, submission], reviews: doc.reviews.filter(row => row.reviewId !== review.reviewId) }); return { version: next.version, replayed: false, submission: structuredClone(submission), draft: structuredClone(review.draft) }; }); },
    async claimTarget(actor: MetricoolPublisherActor, submissionId: string, network: PublisherNetwork) { return transaction(actor, "schedule", async ({ actor, doc, save }) => { const next = structuredClone(doc), row = next.submissions.find(row => row.id === submissionId), target = row?.targets.find(row => row.network === network); if (!row || !target || target.state !== "pending" || row.epoch !== doc.epoch || row.sessionId !== actor.authSessionId || !doc.connection) return fail("METRICOOL_CONFLICT", 409); target.state = "claimed"; const saved = await save(next); return privateConnection(actor, saved); }); },
    assertSubmission: (actor: MetricoolPublisherActor, submissionId: string, network: PublisherNetwork) => transaction(actor, "provider", ({ doc }) => { const row = doc.submissions.find(row => row.id === submissionId), target = row?.targets.find(row => row.network === network); if (!row || !doc.connection || row.epoch !== doc.epoch || !target || !["claimed", "scheduled"].includes(target.state)) fail("METRICOOL_CONFLICT", 409); }),
    async outcome(actor: MetricoolPublisherActor, submissionId: string, network: PublisherNetwork, result: PublisherReceipt | null) { return transaction(actor, "schedule", async ({ doc, save }) => { const next = structuredClone(doc), row = next.submissions.find(row => row.id === submissionId), target = row?.targets.find(row => row.network === network); if (!row || !target || target.state !== "claimed" || row.epoch !== doc.epoch || !doc.connection) return fail("METRICOOL_CONFLICT", 409); Object.assign(target, result ? { ...checked(publisherReceiptSchema, result), state: "scheduled" } : { state: "attention" }); const saved = await save(next); return metadata(saved); }); },
    async applyPublicationReadbacks(actor: MetricoolPublisherActor, lease: MetricoolPublisherLease, updates: Array<{ submissionId: string; network: PublisherNetwork; id: string; uuid: string; publication: PublisherPublicationSnapshot }>) {
      const input = checked(z.array(z.object({ submissionId: opaque, network: z.enum(["instagram", "facebook", "youtube", "tiktok"]), id: text(180), uuid: text(180), publication: publisherPublicationSnapshotSchema }).strict()).max(400), updates);
      return transaction(actor, "read", async ({ actor, doc, save }) => {
        assertLease(lease, actor, doc, "connection");
        const brand = doc.connection?.brands.find(item => item.id === doc.connection?.selectedBrandId);
        if (!brand) return fail("METRICOOL_CONFLICT", 409);
        const next = structuredClone(doc); let changed = false;
        for (const update of input) {
          const submission = next.submissions.find(row => row.id === update.submissionId && row.epoch === doc.epoch && row.sessionId === actor.authSessionId && row.draft.brandId === brand.id);
          const target = submission?.targets.find(row => row.network === update.network);
          if (!submission || !target || target.state !== "scheduled" || target.id !== update.id || target.uuid !== update.uuid) continue;
          const previous = target.publication;
          if (previous?.status === "PUBLISHED" && previous.publicUrl) continue;
          if (previous?.status === update.publication.status && previous.publicUrl === update.publication.publicUrl) continue;
          target.publication = structuredClone(update.publication); changed = true;
        }
        return metadata(changed ? await save(next) : doc);
      });
    },
    assertMediaSubmission: (actor: MetricoolPublisherActor, submissionId: string, network: PublisherNetwork, digest: string) => transaction(actor, "media", ({ doc, viewFence }) => { const row = doc.submissions.find(row => row.id === submissionId), target = row?.targets.find(row => row.network === network); if (!row || !doc.connection || row.epoch !== doc.epoch || row.digest !== digest || !target || !["claimed", "scheduled", "attention"].includes(target.state)) fail("METRICOOL_CONFLICT", 409); return viewFence(); }),
    async saveDraft(actor: MetricoolPublisherActor, raw: { draftId: string; expectedRevision: number; draft: unknown }) { const input = checked(z.object({ draftId: text(180), expectedRevision: z.number().int().nonnegative().safe(), draft: publisherLocalDraftSchema }).strict(), raw); if (input.draftId !== input.draft.id) fail("METRICOOL_INPUT", 400); return transaction(actor, "draft", async ({ doc, save }) => { const old = doc.savedDrafts.find(row => row.draftId === input.draftId); if ((old?.revision || 0) !== input.expectedRevision) fail("METRICOOL_CONFLICT", 409); if (!old && doc.savedDrafts.length >= 50) fail("METRICOOL_CAPACITY", 409); const savedDraft = { draftId: input.draftId, revision: input.expectedRevision + 1, draft: input.draft, updatedAt: new Date(now()).toISOString() }; const next = await save({ ...doc, savedDrafts: [...doc.savedDrafts.filter(row => row.draftId !== input.draftId), savedDraft] }); return { version: next.version, savedDraft }; }); },
    async deleteDraft(actor: MetricoolPublisherActor, raw: { draftId: string; expectedRevision: number }) { const input = checked(z.object({ draftId: text(180), expectedRevision: z.number().int().positive().safe() }).strict(), raw); return transaction(actor, "draft", async ({ doc, save }) => { const existing = doc.savedDrafts.find(row => row.draftId === input.draftId); if (!existing || existing.revision !== input.expectedRevision) return fail("METRICOOL_CONFLICT", 409); const next = await save({ ...doc, savedDrafts: doc.savedDrafts.filter(row => row.draftId !== input.draftId) }); return { version: next.version, draftId: input.draftId, deleted: true }; }); },
    async disconnect(actor: MetricoolPublisherActor, input: { expectedVersion: number }) { const fields = checked(z.object({ expectedVersion: z.number().int().nonnegative().safe() }).strict(), input); return transaction(actor, "disconnect", async ({ doc, save }) => { expect(doc, fields.expectedVersion); return metadata(await save({ ...doc, epoch: random(), connection: null, pending: null })); }); },
  };
}
export type MetricoolPublisherStore = ReturnType<typeof createMetricoolPublisherStore>;
