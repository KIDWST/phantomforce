import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, open, opendir, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

/** Internal adapter only: construct this from authenticated server state, never a request body.
 * sessionId must identify the particular authenticated login (authSessionId), not a reusable user ID.
 * A caller must recheck management permissions and the current connection revision at callback time.
 */
export type GoogleOAuthStateContext = {
  tenantId: string;
  sessionId: string;
  actorId: string;
  client: { projectId: string; clientId: string; redirectUri: string };
  feature: "gmail-inbox" | "youtube-inbox" | "youtube-analytics";
  /** Server-random per-authorization attempt, never a browser value. */
  authorizationId?: string;
  /** YouTube record selected by the authenticated server before OAuth starts. */
  connectionRecordId?: string;
  connectionRevision: number;
  authorizationFence: { projectId: string; projectAuthEpoch: number; registryRevision: number };
};
export type GoogleOAuthStateOptions = { root?: string; secret?: string; keyId?: string; now?: () => number };
export type ConsumedGoogleOAuthState = Omit<GoogleOAuthStateContext, "sessionId"> & {
  nonce: string; codeVerifier: string; requestedScopes: string[]; createdAt: number; expiresAt: number;
};
export const GOOGLE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 1000, MAX_ENTRIES = 1100, MAX_BYTES = 16 * 1024;
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u);
const clientSchema = z.object({ projectId: label, clientId: z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u),
  redirectUri: z.string().max(2048).refine(value => {
    try {
      const url = new URL(value);
      const secure = url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
      return secure && value === url.href && !url.username && !url.password && !url.search && !url.hash && url.pathname !== "/";
    } catch { return false; }
  }),
}).strict();
const contextSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), actorId: label,
  sessionId: z.string().min(16).max(1024).regex(/^[\x21-\x7e]+$/u), client: clientSchema,
  feature: z.enum(["gmail-inbox", "youtube-inbox", "youtube-analytics"]), authorizationId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), connectionRecordId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), connectionRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  authorizationFence: z.object({ projectId: label, projectAuthEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    registryRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict(),
}).strict();
const statePattern = /^[A-Za-z0-9_-]{43}$/u;
const recordSchema = contextSchema.omit({ sessionId: true }).extend({ sessionHash: z.string().regex(/^[a-f0-9]{64}$/u),
  nonce: z.string().regex(statePattern), codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{64}$/u),
  requestedScopes: z.array(z.string()).min(3).max(4), createdAt: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
type StateRecord = z.infer<typeof recordSchema>;
const envelopeSchema = z.object({ version: z.literal(1), keyId: label, digest: z.string().regex(/^[a-f0-9]{64}$/u),
  expiresAt: z.number().int().positive(), iv: z.string().regex(/^[a-f0-9]{24}$/u), tag: z.string().regex(/^[a-f0-9]{32}$/u),
  ciphertext: z.string().min(1).max(MAX_BYTES * 2).regex(/^(?:[a-f0-9]{2})+$/u),
}).strict();
export class GoogleOAuthStateError extends Error {
  constructor(public readonly code: "OAUTH_STATE_INPUT" | "OAUTH_STATE_CONFIG" | "OAUTH_STATE_INVALID" | "OAUTH_STATE_STORAGE" | "OAUTH_STATE_BUSY" | "OAUTH_STATE_CAPACITY") {
    super({ OAUTH_STATE_INPUT: "Google connection context is invalid.", OAUTH_STATE_CONFIG: "Secure Google connection storage is not configured.",
      OAUTH_STATE_INVALID: "Google connection request expired or does not match this session. Start again.",
      OAUTH_STATE_STORAGE: "Google connection storage needs administrator review.", OAUTH_STATE_BUSY: "Google connection storage is busy. Retry shortly.",
      OAUTH_STATE_CAPACITY: "Too many pending Google connections. Retry later." }[code]);
    this.name = "GoogleOAuthStateError";
  }
}
function fail(code: ConstructorParameters<typeof GoogleOAuthStateError>[0]): never { throw new GoogleOAuthStateError(code); }
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function settings(options: GoogleOAuthStateOptions) {
  const secret = options.secret ?? process.env.PHANTOMFORCE_OAUTH_VAULT_SECRET;
  const keyId = options.keyId ?? process.env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID ?? "oauth-v1";
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret.trim() !== secret || /[\u0000-\u001f\u007f]/u.test(secret)
    || !label.max(64).safeParse(keyId).success) fail("OAUTH_STATE_CONFIG");
  const root = resolve(options.root ?? process.env.PHANTOMFORCE_OAUTH_STATE_ROOT
    ?? join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "PhantomForce", "credentials", "google-oauth-state"));
  return { root, keyId, key: createHash("sha256").update("phantomforce/google/oauth-state/v1\0").update(secret).digest() };
}
function scopes(feature: GoogleOAuthStateContext["feature"]) {
  // Reports query requires the Data API read scope as well as explicit analytics
  // read consent: https://developers.google.com/youtube/analytics/reference/reports/query
  return ["openid", "email", feature === "gmail-inbox" ? "https://www.googleapis.com/auth/gmail.readonly" : "https://www.googleapis.com/auth/youtube.readonly",
    ...(feature === "youtube-analytics" ? ["https://www.googleapis.com/auth/yt-analytics.readonly"] : [])];
}
function aad(digest: string, expiresAt: number, keyId: string) {
  return Buffer.from(JSON.stringify(["phantomforce.google-oauth-state", 1, digest, expiresAt, keyId]));
}
function seal(record: StateRecord, digest: string, config: ReturnType<typeof settings>) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(aad(digest, record.expiresAt, config.keyId));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(record), "utf8"), cipher.final()]);
  return JSON.stringify({ version: 1, digest, keyId: config.keyId, expiresAt: record.expiresAt,
    iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") });
}
async function readRecord(file: string, digest: string, config: ReturnType<typeof settings>): Promise<StateRecord> {
  let handle;
  try {
    handle = await open(file, "r");
    if ((await handle.stat()).size > MAX_BYTES) fail("OAUTH_STATE_STORAGE");
    const envelope = envelopeSchema.parse(JSON.parse(await handle.readFile("utf8")));
    if (envelope.digest !== digest || envelope.keyId !== config.keyId) fail("OAUTH_STATE_STORAGE");
    const decipher = createDecipheriv("aes-256-gcm", config.key, Buffer.from(envelope.iv, "hex"));
    decipher.setAAD(aad(digest, envelope.expiresAt, config.keyId));
    decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
    const record = recordSchema.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8")));
    if (record.expiresAt !== envelope.expiresAt || record.expiresAt - record.createdAt !== GOOGLE_OAUTH_STATE_TTL_MS
      || record.authorizationFence.projectId !== record.client.projectId
      || JSON.stringify(record.requestedScopes) !== JSON.stringify(scopes(record.feature))) fail("OAUTH_STATE_STORAGE");
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") fail("OAUTH_STATE_INVALID");
    if (error instanceof GoogleOAuthStateError) throw error;
    return fail("OAUTH_STATE_STORAGE");
  } finally { await handle?.close(); }
}
async function locked<T>(config: ReturnType<typeof settings>, work: () => Promise<T>): Promise<T> {
  try { await mkdir(config.root, { recursive: true, mode: 0o700 }); } catch { fail("OAUTH_STATE_STORAGE"); }
  const lockFile = join(config.root, "pending.lock"), deadline = Date.now() + 5000;
  let lock;
  while (!lock) {
    try { lock = await open(lockFile, "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") fail("OAUTH_STATE_STORAGE");
      if (Date.now() >= deadline) fail("OAUTH_STATE_BUSY");
      await delay(20);
    }
  }
  try { return await work(); }
  catch (error) { if (error instanceof GoogleOAuthStateError) throw error; fail("OAUTH_STATE_STORAGE"); }
  finally { await lock.close(); await unlink(lockFile); }
}
const currentTime = (options: GoogleOAuthStateOptions) => {
  const value = (options.now ?? Date.now)();
  if (!Number.isSafeInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER - GOOGLE_OAUTH_STATE_TTL_MS) fail("OAUTH_STATE_INPUT");
  return value;
};
function context(input: GoogleOAuthStateContext) {
  const parsed = contextSchema.safeParse(input);
  if (!parsed.success || parsed.data.authorizationFence.projectId !== parsed.data.client.projectId || parsed.data.feature === "gmail-inbox" && parsed.data.connectionRecordId !== undefined) fail("OAUTH_STATE_INPUT");
  return parsed.data;
}
export type ConsumedGoogleOAuthStateEvidence = Readonly<Omit<ConsumedGoogleOAuthState, "client" | "authorizationFence" | "requestedScopes"> & {
  client: Readonly<ConsumedGoogleOAuthState["client"]>; authorizationFence: Readonly<ConsumedGoogleOAuthState["authorizationFence"]>;
  requestedScopes: readonly string[]; sessionHash: string; consumedAt: number;
}>;
const consumedEvidence = new WeakMap<object, { fingerprint: string; evidence: ConsumedGoogleOAuthStateEvidence }>();
/** Internal one-use handoff to code exchange. A copied/serialized/reconstructed
 * consumed value is never evidence that this process consumed encrypted state. */
export function takeConsumedGoogleOAuthStateEvidence(input: unknown, now: number): ConsumedGoogleOAuthStateEvidence | null {
  if (!input || typeof input !== "object") return null;
  const saved = consumedEvidence.get(input); if (!saved) return null;
  consumedEvidence.delete(input);
  try {
    if (!Number.isSafeInteger(now) || now < saved.evidence.consumedAt || now >= saved.evidence.expiresAt
      || !timingSafeEqual(Buffer.from(hash(JSON.stringify(structuredClone(input))), "hex"), Buffer.from(saved.fingerprint, "hex"))) return null;
    return saved.evidence;
  } catch { return null; }
}
async function sweep(config: ReturnType<typeof settings>, now: number) {
  const names: string[] = [], directory = await opendir(config.root, { bufferSize: 16 });
  let visited = 0;
  try {
    for await (const entry of directory) {
      if (++visited > MAX_ENTRIES) fail("OAUTH_STATE_CAPACITY");
      if (/^[a-f0-9]{64}\.json$/u.test(entry.name)) {
        if (!entry.isFile() || names.length >= MAX_PENDING) fail("OAUTH_STATE_CAPACITY");
        names.push(entry.name);
      }
    }
  } finally { await directory.close().catch(() => undefined); }
  let remaining = 0, removed = 0;
  for (const name of names) {
    const file = join(config.root, name), record = await readRecord(file, name.slice(0, -5), config);
    if (record.expiresAt <= now) { await unlink(file); removed++; } else remaining++;
  }
  return { remaining, removed };
}
/** Only an explicit feature is requested. Read permission never implies send permission.
 * client.projectId must come from the server's explicit Cloud-project/client registry.
 */
export async function createGoogleOAuthStart(input: GoogleOAuthStateContext, options: GoogleOAuthStateOptions = {}) {
  const value = context(input), config = settings(options);
  currentTime(options);
  return locked(config, async () => {
    if ((await sweep(config, currentTime(options))).remaining >= MAX_PENDING) fail("OAUTH_STATE_CAPACITY");
    const now = currentTime(options);
    const state = randomBytes(32).toString("base64url"), digest = hash(state), nonce = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(48).toString("base64url"), { sessionId, ...bound } = value;
    const record: StateRecord = { ...bound, sessionHash: hash(sessionId), nonce, codeVerifier,
      requestedScopes: scopes(value.feature), createdAt: now, expiresAt: now + GOOGLE_OAUTH_STATE_TTL_MS };
    const target = join(config.root, digest + ".json"), temporary = join(config.root, digest + ".tmp");
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(seal(record, digest, config)); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => undefined); }
    const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authorizationUrl.search = new URLSearchParams({ client_id: value.client.clientId, redirect_uri: value.client.redirectUri,
      response_type: "code", scope: record.requestedScopes.join(" "), access_type: "offline", prompt: "consent",
      include_granted_scopes: "true", state, nonce, code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"), code_challenge_method: "S256" }).toString();
    return { authorizationUrl: authorizationUrl.href, expiresAt: record.expiresAt };
  });
}
/** Atomically consumes before token exchange, including provider-denied callbacks.
 * Wrong context cannot consume another login's pending request. Failed exchanges require a fresh start.
 */
export async function consumeGoogleOAuthState(state: string, input: GoogleOAuthStateContext, options: GoogleOAuthStateOptions = {}): Promise<ConsumedGoogleOAuthState> {
  const value = context(input), config = settings(options);
  currentTime(options);
  if (typeof state !== "string" || !statePattern.test(state)) fail("OAUTH_STATE_INVALID");
  return locked(config, async () => {
    const digest = hash(state), file = join(config.root, digest + ".json"), record = await readRecord(file, digest, config), now = currentTime(options);
    if (record.expiresAt <= now) { await unlink(file); fail("OAUTH_STATE_INVALID"); }
    const { sessionId, ...bound } = value, { sessionHash, nonce, codeVerifier, requestedScopes, createdAt, expiresAt, ...saved } = record;
    if (record.createdAt > now || !timingSafeEqual(Buffer.from(hash(sessionId), "hex"), Buffer.from(sessionHash, "hex"))
      || bound.tenantId !== saved.tenantId || bound.actorId !== saved.actorId || bound.feature !== saved.feature
      || bound.connectionRevision !== saved.connectionRevision || bound.client.projectId !== saved.client.projectId
      || bound.authorizationId !== saved.authorizationId || bound.connectionRecordId !== saved.connectionRecordId
      || bound.client.clientId !== saved.client.clientId || bound.client.redirectUri !== saved.client.redirectUri
      || bound.authorizationFence.projectId !== saved.authorizationFence.projectId
      || bound.authorizationFence.projectAuthEpoch !== saved.authorizationFence.projectAuthEpoch
      || bound.authorizationFence.registryRevision !== saved.authorizationFence.registryRevision) fail("OAUTH_STATE_INVALID");
    await unlink(file);
    const consumedAt = currentTime(options);
    if (consumedAt >= expiresAt || consumedAt < now) fail("OAUTH_STATE_INVALID");
    const result = { ...saved, nonce, codeVerifier, requestedScopes, createdAt, expiresAt };
    const evidence = Object.freeze({ ...result, client: Object.freeze({ ...saved.client }), authorizationFence: Object.freeze({ ...saved.authorizationFence }),
      requestedScopes: Object.freeze([...requestedScopes]), sessionHash, consumedAt });
    consumedEvidence.set(result, { fingerprint: hash(JSON.stringify(result)), evidence });
    return result;
  });
}
/** Bounded pending-state cleanup; never deletes corrupt or unauthenticated records. */
export async function sweepGoogleOAuthStates(options: GoogleOAuthStateOptions = {}) {
  const config = settings(options);
  currentTime(options);
  return locked(config, () => sweep(config, currentTime(options)));
}
