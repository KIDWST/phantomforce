import { z } from "zod";
import { verifyGoogleIdToken, type VerifiedGoogleIdentity, type GoogleOidcOptions } from "./google-oidc.js";
import type { ConsumedGoogleOAuthState } from "./google-oauth-state.js";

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
  features: z.array(z.enum(["gmail-inbox", "youtube-inbox"])).min(1).max(2).refine(value => new Set(value).size === value.length),
}).strict();
export type GoogleOAuthClientConfiguration = z.infer<typeof configSchema>;
export const GOOGLE_OAUTH_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
type GoogleOAuthClientCode = "GOOGLE_CLIENT_CONFIG" | "GOOGLE_CODE_INPUT" | "GOOGLE_TOKEN_UNAVAILABLE" | "GOOGLE_REAUTHORIZATION_REQUIRED" | "GOOGLE_TOKEN_INVALID" | "GOOGLE_SCOPE_REQUIRED";
export class GoogleOAuthClientError extends Error {
  constructor(public readonly code: GoogleOAuthClientCode) {
    super({ GOOGLE_CLIENT_CONFIG: "Google connections need a valid server client and Cloud project configuration.",
      GOOGLE_CODE_INPUT: "Google authorization does not match the pending connection. Start again.",
      GOOGLE_TOKEN_UNAVAILABLE: "Google authorization could not be completed. Retry the connection.",
      GOOGLE_REAUTHORIZATION_REQUIRED: "Google requires a fresh authorization. Connect the account again.",
      GOOGLE_TOKEN_INVALID: "Google returned an invalid authorization response. Connect the account again.",
      GOOGLE_SCOPE_REQUIRED: "Google did not grant the selected read permission. Connect the account again." }[code]);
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
function object(input: unknown): Record<string, unknown> | null { return input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null; }
function scopes(input: unknown) {
  if (typeof input !== "string" || input.length > 16384) fail("GOOGLE_TOKEN_INVALID");
  const values = input.split(" ").filter(Boolean);
  if (!values.length || values.length > 100 || values.some(value => !/^(?:openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/[A-Za-z0-9._/-]+)$/u.test(value))) fail("GOOGLE_TOKEN_INVALID");
  return [...new Set(values)];
}
function featureScope(feature: ConsumedGoogleOAuthState["feature"]) {
  return feature === "gmail-inbox" ? "https://www.googleapis.com/auth/gmail.readonly" : "https://www.googleapis.com/auth/youtube.readonly";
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
    readonly authorizationFence: Readonly<ConsumedGoogleOAuthState["authorizationFence"]> }> {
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
  const { nonce, feature, codeVerifier, createdAt, expiresAt } = pending;
  const authorizationFence = Object.freeze({ ...pending.authorizationFence });
  const now = (runtime.now ?? Date.now)();
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt)
    || createdAt > now || expiresAt <= now || expiresAt <= createdAt) fail("GOOGLE_CODE_INPUT");
  const payload = await tokenRequest(new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.clientId,
    client_secret: client.clientSecret, redirect_uri: client.redirectUri, code_verifier: codeVerifier }), runtime);
  const bundle = tokenBundle(payload, runtime);
  if (!bundle.scopes.includes(featureScope(feature))) fail("GOOGLE_SCOPE_REQUIRED");
  const identity = await verifyGoogleIdToken(payload.id_token, { clientId: client.clientId, nonce,
    ...(expectedSubject !== undefined ? { expectedSubject } : {}) }, { ...runtime.oidc, fetcher: runtime.fetcher, now: runtime.now });
  return { identity, tokens: bundle, authorizationFence };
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
