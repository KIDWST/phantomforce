import { z } from "zod";
import { createHash, timingSafeEqual } from "node:crypto";
import { verifyGoogleIdToken, type VerifiedGoogleIdentity, type GoogleOidcOptions } from "./google-oidc.js";
import { takeConsumedGoogleOAuthStateEvidence, type ConsumedGoogleOAuthState, type ConsumedGoogleOAuthStateEvidence } from "./google-oauth-state.js";
import { GoogleGrantIdentitySchema, type GoogleGrantIdentity } from "./google-grant-vault.js";

/** Server configuration only. The project mapping is explicit and is never
 * inferred from a client ID, account email or a provider-supplied claim. */
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u);
const token = z.string().min(1).max(32768).regex(/^[\x21-\x7e]+$/u);
const redirectUri = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return value === url.href && !url.username && !url.password && !url.search && !url.hash && url.pathname !== "/"
      && (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
  } catch { return false; }
});
const configSchema = z.object({ key: label, projectId: label,
  clientId: z.string().max(300).regex(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u),
  clientSecret: z.string().min(8).max(4096).regex(/^[\x21-\x7e]+$/u), redirectUri,
  features: z.array(z.enum(["gmail-inbox", "youtube-inbox", "youtube-analytics"])).min(1).max(3).refine(value => new Set(value).size === value.length),
}).strict();
export type GoogleOAuthClientConfiguration = z.infer<typeof configSchema>;
export const GOOGLE_OAUTH_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
type GoogleOAuthClientCode = "GOOGLE_CLIENT_CONFIG" | "GOOGLE_CODE_INPUT" | "GOOGLE_TOKEN_UNAVAILABLE" | "GOOGLE_REAUTHORIZATION_REQUIRED" | "GOOGLE_TOKEN_INVALID" | "GOOGLE_SCOPE_REQUIRED" | "GOOGLE_AUTHORIZATION_RECEIPT_INVALID";
export class GoogleOAuthClientError extends Error {
  constructor(public readonly code: GoogleOAuthClientCode) {
    super({ GOOGLE_CLIENT_CONFIG: "Google connections need a valid server client and Cloud project configuration.",
      GOOGLE_CODE_INPUT: "Google authorization does not match the pending connection. Start again.",
      GOOGLE_TOKEN_UNAVAILABLE: "Google authorization could not be completed. Retry the connection.",
      GOOGLE_REAUTHORIZATION_REQUIRED: "Google requires a fresh authorization. Connect the account again.",
      GOOGLE_TOKEN_INVALID: "Google returned an invalid authorization response. Connect the account again.",
      GOOGLE_SCOPE_REQUIRED: "Google did not grant the selected read permission. Connect the account again.",
      GOOGLE_AUTHORIZATION_RECEIPT_INVALID: "Google authorization evidence expired or does not match this connection. Start again." }[code]);
    this.name = "GoogleOAuthClientError";
  }
}
function fail(code: GoogleOAuthClientCode): never { throw new GoogleOAuthClientError(code); }
/** Secrets stay inside this server-side result; expose only a separately built sanitized status. */
export function parseGoogleOAuthClients(input: unknown): GoogleOAuthClientConfiguration[] {
  const parsed = z.array(configSchema).max(20).safeParse(input);
  if (!parsed.success || new Set(parsed.data.map(value => value.key)).size !== parsed.data.length
    || new Set(parsed.data.map(value => value.clientId)).size !== parsed.data.length) fail("GOOGLE_CLIENT_CONFIG");
  return parsed.data;
}
/** The explicit JSON registry supports several OAuth clients in one or several
 * projects. An absent registry is unconfigured; existing global social tokens
 * or session secrets are never substituted. Do not include the input in logs. */
export function configuredGoogleOAuthClients(env: Record<string, string | undefined> = process.env) {
  const text = env.PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS;
  if (!text) return [];
  if (Buffer.byteLength(text) > 128 * 1024) fail("GOOGLE_CLIENT_CONFIG");
  try { return parseGoogleOAuthClients(JSON.parse(text)); }
  catch { return fail("GOOGLE_CLIENT_CONFIG"); }
}
export function googleOAuthClientStatus(clients: GoogleOAuthClientConfiguration[]) {
  return parseGoogleOAuthClients(clients).map(({ key, projectId, features, redirectUri }) => ({ key, projectId, features,
    redirectUri, configured: true, providerAuthorized: false, sendsEmail: false }));
}
export type GoogleOAuthTransportOptions = { fetcher?: typeof fetch; now?: () => number; timeoutMs?: number; oidc?: Omit<GoogleOidcOptions, "fetcher" | "now"> };
export type GoogleOAuthTokenBundle = { accessToken: string; refreshToken?: string; expiresAt: string; scopes: string[] };
declare const authorizationReceiptBrand: unique symbol;
/** Internal live evidence only. JSON/structuredClone carry no authorization. */
export type GoogleOAuthAuthorizationReceipt = Readonly<{ [authorizationReceiptBrand]: true }>;
export const GOOGLE_OAUTH_AUTHORIZATION_RECEIPT_TTL_MS = 5 * 60 * 1000;
export type GoogleOAuthAuthorizationReceiptExpected = {
  actorId: string; sessionId: string; tenantId: string; identity: GoogleGrantIdentity;
  feature?: "gmail-inbox" | "youtube-inbox" | "youtube-analytics";
  tokens: { accessToken: string; refreshToken?: string | null; expiresAt: string; scopes: readonly string[] };
  authorizationFence: ConsumedGoogleOAuthState["authorizationFence"];
  /** Exact OAuth attempt.version, not a credential or resource binding revision. */
  connectionRevision: number;
  connectionRecordId?: string;
};
type AuthorizationReceiptRecord = {
  actorId: string; sessionHash: string; tenantId: string; authorizationId: string;
  projectId: string; clientId: string; issuer: string; subject: string; feature: ConsumedGoogleOAuthState["feature"];
  authorizationFence: Readonly<ConsumedGoogleOAuthState["authorizationFence"]>; connectionRevision: number;
  connectionRecordId?: string;
  tokenFingerprint: string; issuedAt: number; expiresAt: number;
};
const authorizationReceipts = new WeakMap<object, AuthorizationReceiptRecord>();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function sameDigest(left: string, right: string) { return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex")); }
const receiptTokenSchema = z.object({ accessToken: token, refreshToken: token.nullable().optional(), expiresAt: z.string().datetime({ offset: true }),
  scopes: z.array(z.string().min(1).max(300)).min(1).max(100).refine(values => new Set(values).size === values.length) }).strict();
function tokenFingerprint(input: unknown) {
  const value = receiptTokenSchema.safeParse(input); if (!value.success) fail("GOOGLE_AUTHORIZATION_RECEIPT_INVALID");
  scopes(value.data.scopes.join(" "));
  const refreshIntent = value.data.refreshToken === undefined ? ["preserve"]
    : value.data.refreshToken === null ? ["clear"] : ["replace", value.data.refreshToken];
  return digest(JSON.stringify(["phantomforce.google-oauth-authorization-tokens", 1, value.data.accessToken,
    refreshIntent, value.data.expiresAt, value.data.scopes]));
}
function issueAuthorizationReceipt(evidence: ConsumedGoogleOAuthStateEvidence, identity: VerifiedGoogleIdentity, tokens: GoogleOAuthTokenBundle, now: number) {
  if (!evidence.authorizationId || !Number.isSafeInteger(now) || now < evidence.consumedAt || now >= evidence.expiresAt
    || evidence.client.clientId !== identity.clientId) fail("GOOGLE_CODE_INPUT");
  const expiresAt = Math.min(now + GOOGLE_OAUTH_AUTHORIZATION_RECEIPT_TTL_MS, evidence.expiresAt, Date.parse(tokens.expiresAt), identity.expiresAt * 1000);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) fail("GOOGLE_CODE_INPUT");
  const receipt = Object.freeze(Object.create(null)) as GoogleOAuthAuthorizationReceipt;
  authorizationReceipts.set(receipt, Object.freeze({ actorId: evidence.actorId, sessionHash: evidence.sessionHash, tenantId: evidence.tenantId,
    authorizationId: evidence.authorizationId, projectId: evidence.client.projectId, clientId: identity.clientId, issuer: identity.issuer, subject: identity.subject,
    feature: evidence.feature, authorizationFence: Object.freeze({ ...evidence.authorizationFence }), connectionRevision: evidence.connectionRevision,
    ...(evidence.connectionRecordId === undefined ? {} : { connectionRecordId: evidence.connectionRecordId }),
    tokenFingerprint: tokenFingerprint(tokens), issuedAt: now, expiresAt }));
  return receipt;
}
/** Verifies the exact live exchange, login, workspace, attempt and token bundle.
 * This does not replace fresh actor authorization, channel ownership or lifecycle
 * CAS. Repeated assertion permits only the same short-lived idempotent install. */
export function assertGoogleOAuthAuthorizationReceipt(receipt: unknown, expected: GoogleOAuthAuthorizationReceiptExpected, now: number = Date.now()): void {
  try {
    const saved = receipt && typeof receipt === "object" ? authorizationReceipts.get(receipt) : undefined;
    if (!saved || !Number.isSafeInteger(now) || now < saved.issuedAt || now >= saved.expiresAt || !expected
      || typeof expected.sessionId !== "string" || !/^[\x21-\x7e]{16,1024}$/u.test(expected.sessionId)
      || expected.actorId !== saved.actorId || expected.tenantId !== saved.tenantId || expected.connectionRevision !== saved.connectionRevision || expected.connectionRecordId !== saved.connectionRecordId
      || (expected.feature !== undefined && expected.feature !== saved.feature)
      || !sameDigest(digest(expected.sessionId), saved.sessionHash)) fail("GOOGLE_AUTHORIZATION_RECEIPT_INVALID");
    const identity = GoogleGrantIdentitySchema.safeParse(expected.identity), fence = expected.authorizationFence;
    const authorizationContext = identity.success ? identity.data.authorizationContext : undefined;
    const kind = saved.feature === "gmail-inbox" ? "gmail_mailbox" : "youtube_channel";
    if (!identity.success || identity.data.projectId !== saved.projectId || identity.data.clientId !== saved.clientId
      || identity.data.principal.issuer !== saved.issuer || identity.data.principal.subject !== saved.subject
      || !authorizationContext || authorizationContext.kind !== kind || authorizationContext.authorizationId !== saved.authorizationId
      || !fence || fence.projectId !== saved.authorizationFence.projectId || fence.projectAuthEpoch !== saved.authorizationFence.projectAuthEpoch
      || fence.registryRevision !== saved.authorizationFence.registryRevision || !sameDigest(tokenFingerprint(expected.tokens), saved.tokenFingerprint)) fail("GOOGLE_AUTHORIZATION_RECEIPT_INVALID");
  } catch { fail("GOOGLE_AUTHORIZATION_RECEIPT_INVALID"); }
}
function object(input: unknown): Record<string, unknown> | null { return input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null; }
function scopes(input: unknown) {
  if (typeof input !== "string" || input.length > 16384) fail("GOOGLE_TOKEN_INVALID");
  const values = input.split(" ").filter(Boolean);
  if (!values.length || values.length > 100 || values.some(value => !/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]+)$/u.test(value))) fail("GOOGLE_TOKEN_INVALID");
  return [...new Set(values)];
}
function featureScopes(feature: ConsumedGoogleOAuthState["feature"]) {
  return [feature === "gmail-inbox" ? "https://www.googleapis.com/auth/gmail.readonly" : "https://www.googleapis.com/auth/youtube.readonly",
    ...(feature === "youtube-analytics" ? ["https://www.googleapis.com/auth/yt-analytics.readonly"] : [])];
}
async function tokenRequest(parameters: URLSearchParams, options: GoogleOAuthTransportOptions) {
  const timeout = options.timeoutMs ?? 5000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10000) fail("GOOGLE_CLIENT_CONFIG");
  const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const response = await (options.fetcher ?? fetch)(GOOGLE_OAUTH_TOKEN_ENDPOINT, { method: "POST", redirect: "error", credentials: "omit",
      cache: "no-store", signal: controller.signal, headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: parameters });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => undefined); fail("GOOGLE_TOKEN_UNAVAILABLE"); }
    if (response.redirected || (response.url && response.url !== GOOGLE_OAUTH_TOKEN_ENDPOINT)) fail("GOOGLE_TOKEN_UNAVAILABLE");
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > 65536)) fail("GOOGLE_TOKEN_INVALID");
    const reader = response.body?.getReader(); if (!reader) fail("GOOGLE_TOKEN_INVALID");
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    controller.signal.addEventListener("abort", cancel, { once: true });
    let length = 0; const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        if (controller.signal.aborted) fail("GOOGLE_TOKEN_UNAVAILABLE");
        length += chunk.value.byteLength; if (length > 65536) fail("GOOGLE_TOKEN_INVALID"); chunks.push(chunk.value);
      }
    } finally { controller.signal.removeEventListener("abort", cancel); cancel(); }
    if (controller.signal.aborted) fail("GOOGLE_TOKEN_UNAVAILABLE");
    let payload: Record<string, unknown> | null;
    try { payload = object(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)))); }
    catch { return fail("GOOGLE_TOKEN_INVALID"); }
    if (!payload) fail("GOOGLE_TOKEN_INVALID");
    if (!response.ok) fail(payload.error === "invalid_grant" ? "GOOGLE_REAUTHORIZATION_REQUIRED" : "GOOGLE_TOKEN_UNAVAILABLE");
    if (payload.error !== undefined) fail("GOOGLE_TOKEN_INVALID");
    return payload;
  })();
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(new GoogleOAuthClientError("GOOGLE_TOKEN_UNAVAILABLE"));
    }, timeout); })]);
  } catch (error) { if (error instanceof GoogleOAuthClientError) throw error; return fail("GOOGLE_TOKEN_UNAVAILABLE"); }
  finally { if (timer) clearTimeout(timer); controller.abort(); }
}
function tokenBundle(payload: Record<string, unknown>, options: GoogleOAuthTransportOptions, previousScopes?: string[]): GoogleOAuthTokenBundle {
  const now = (options.now ?? Date.now)();
  if (!Number.isSafeInteger(now) || now <= 0 || now > 8_640_000_000_000_000 - 86_400_000 || !token.safeParse(payload.access_token).success || payload.token_type !== "Bearer"
    || typeof payload.expires_in !== "number" || !Number.isInteger(payload.expires_in) || payload.expires_in < 1 || payload.expires_in > 86400
    || (payload.refresh_token !== undefined && !token.safeParse(payload.refresh_token).success)) fail("GOOGLE_TOKEN_INVALID");
  const granted = payload.scope === undefined && previousScopes ? scopes(previousScopes.join(" ")) : scopes(payload.scope);
  return { accessToken: payload.access_token as string, ...(typeof payload.refresh_token === "string" ? { refreshToken: payload.refresh_token } : {}),
    expiresAt: new Date(now + payload.expires_in * 1000).toISOString(), scopes: granted };
}
/** The caller consumes OAuth state BEFORE invoking this function. This module
 * verifies Google's principal but does not attach a workspace, store tokens,
 * grant mailbox visibility, or activate a reader. Resource ownership remains a
 * separate check against Gmail profile / YouTube channels.mine. */
export async function exchangeGoogleOAuthCode(code: unknown, pending: ConsumedGoogleOAuthState, rawClient: GoogleOAuthClientConfiguration,
  options: GoogleOAuthTransportOptions & { expectedSubject?: string } = {}): Promise<{ identity: VerifiedGoogleIdentity; tokens: GoogleOAuthTokenBundle;
    readonly authorizationFence: Readonly<ConsumedGoogleOAuthState["authorizationFence"]>; readonly authorizationReceipt?: GoogleOAuthAuthorizationReceipt }> {
  const client = parseGoogleOAuthClients([rawClient])[0];
  const runtime = { ...options, ...(options.oidc ? { oidc: { ...options.oidc } } : {}) }, expectedSubject = options.expectedSubject;
  if (expectedSubject !== undefined && (typeof expectedSubject !== "string" || !/^[\x21-\x7e]{1,255}$/u.test(expectedSubject))) fail("GOOGLE_CODE_INPUT");
  if (typeof code !== "string" || code.length > 4096 || !/^[\x21-\x7e]+$/u.test(code) || !pending || !pending.client
    || pending.client.projectId !== client.projectId || pending.client.clientId !== client.clientId || pending.client.redirectUri !== client.redirectUri
    || !client.features.includes(pending.feature) || !/^[A-Za-z0-9_-]{64}$/u.test(pending.codeVerifier)
    || !/^[A-Za-z0-9_-]{43}$/u.test(pending.nonce) || !pending.authorizationFence
    || pending.authorizationFence.projectId !== client.projectId || !Number.isSafeInteger(pending.authorizationFence.projectAuthEpoch)
    || pending.authorizationFence.projectAuthEpoch < 0 || !Number.isSafeInteger(pending.authorizationFence.registryRevision)
    || pending.authorizationFence.registryRevision < 0) fail("GOOGLE_CODE_INPUT");
  // Copy callback evidence before any await. In-place reconnect updates cannot
  // change the principal nonce or feature attached to an in-flight exchange.
  const now = (runtime.now ?? Date.now)();
  const evidence = pending.authorizationId === undefined ? null : takeConsumedGoogleOAuthStateEvidence(pending, now);
  if (pending.authorizationId !== undefined && (!evidence || evidence.client.projectId !== client.projectId
    || evidence.client.clientId !== client.clientId || evidence.client.redirectUri !== client.redirectUri
    || sameDigest(evidence.sessionHash, digest(evidence.actorId)))) fail("GOOGLE_CODE_INPUT");
  const { nonce, feature, codeVerifier, createdAt, expiresAt } = evidence ?? pending;
  const authorizationFence = Object.freeze({ ...(evidence ?? pending).authorizationFence });
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt)
    || createdAt > now || expiresAt <= now || expiresAt <= createdAt) fail("GOOGLE_CODE_INPUT");
  const payload = await tokenRequest(new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.clientId,
    client_secret: client.clientSecret, redirect_uri: client.redirectUri, code_verifier: codeVerifier }), runtime);
  const bundle = tokenBundle(payload, runtime);
  if (!featureScopes(feature).every(scope => bundle.scopes.includes(scope))) fail("GOOGLE_SCOPE_REQUIRED");
  const identity = await verifyGoogleIdToken(payload.id_token, { clientId: client.clientId, nonce,
    ...(expectedSubject !== undefined ? { expectedSubject } : {}) }, { ...runtime.oidc, fetcher: runtime.fetcher, now: runtime.now });
  const authorizationReceipt = evidence ? issueAuthorizationReceipt(evidence, identity, bundle, (runtime.now ?? Date.now)()) : undefined;
  return { identity, tokens: bundle, authorizationFence, ...(authorizationReceipt ? { authorizationReceipt } : {}) };
}
/** Trusted transport only: rawRefreshToken and prior scopes must come from the
 * encrypted credential for this EXACT configured client and verified principal.
 * Save a rotation with the vault's credential+binding CAS; never overwrite a
 * reconnect or a detach with a late refresh response. This performs no writes. */
export async function refreshGoogleOAuthToken(rawRefreshToken: unknown, rawClient: GoogleOAuthClientConfiguration, previousScopes: string[], options: GoogleOAuthTransportOptions = {}) {
  const client = parseGoogleOAuthClients([rawClient])[0], runtime = { ...options };
  if (!token.safeParse(rawRefreshToken).success) fail("GOOGLE_REAUTHORIZATION_REQUIRED");
  const prior = scopes(previousScopes.join(" "));
  const payload = await tokenRequest(new URLSearchParams({ grant_type: "refresh_token", refresh_token: rawRefreshToken as string,
    client_id: client.clientId, client_secret: client.clientSecret }), runtime);
  return tokenBundle(payload, runtime, prior);
}
