import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumeGoogleOAuthState, createGoogleOAuthStart, type GoogleOAuthStateContext } from "../src/connectors/google-oauth-state.js";
import { configuredGoogleOAuthClients, exchangeGoogleOAuthCode, GOOGLE_OAUTH_TOKEN_ENDPOINT, GoogleOAuthClientError,
  googleOAuthClientStatus, parseGoogleOAuthClients, refreshGoogleOAuthToken } from "../src/connectors/google-oauth-client.js";
import { GOOGLE_OIDC_JWKS_URL, GoogleOidcVerificationError } from "../src/connectors/google-oidc.js";

const client = { key: "fixture-native-google", projectId: "fixture-cloud-project", clientId: "fixture-client.apps.googleusercontent.com",
  clientSecret: "fixture-client-secret-not-real", redirectUri: "https://app.example.test/api/connections/google/callback", features: ["gmail-inbox"] as ["gmail-inbox"] };
const context: GoogleOAuthStateContext = { tenantId: "hot-flash-docs", sessionId: "fixture-auth-session-1234567890", actorId: "fixture-owner", client: { projectId: client.projectId,
  clientId: client.clientId, redirectUri: client.redirectUri }, feature: "gmail-inbox", connectionRevision: 3,
  authorizationFence: { projectId: client.projectId, projectAuthEpoch: 1, registryRevision: 1 } };
const now = 1_795_980_000_000, requiredScope = "https://www.googleapis.com/auth/gmail.readonly";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 }), jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig", alg: "RS256" };
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => (error instanceof GoogleOAuthClientError || error instanceof GoogleOidcVerificationError)
    && error.code === code && !/fixture-(?:access|refresh|client-secret|code)/u.test(error.message)); checks++;
}
function jwt(nonce: string, changes: Record<string, unknown> = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", sub: "fixture-google-subject", aud: client.clientId,
    nonce, iat: now / 1000, exp: now / 1000 + 3600, email: "brand@example.test", email_verified: true, ...changes })).toString("base64url");
  const input = header + "." + claims;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url");
}
const root = await mkdtemp(join(tmpdir(), "phantomforce-google-client-"));
try {
  const stateOptions = { root, secret: "fixture-vault-secret-must-be-long-enough-123", now: () => now };
  const start = await createGoogleOAuthStart(context, stateOptions), opaqueState = new URL(start.authorizationUrl).searchParams.get("state")!;
  const pending = await consumeGoogleOAuthState(opaqueState, context, stateOptions);
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const successfulPayload = { access_token: "fixture-access", refresh_token: "fixture-refresh", token_type: "Bearer", expires_in: 3600,
    scope: "openid https://www.googleapis.com/auth/userinfo.email " + requiredScope, id_token: jwt(pending.nonce) };
  function fetcherFor(payload: unknown = successfulPayload, status = 200): typeof fetch {
    return (async (url, init) => {
      calls.push({ url: String(url), init });
      if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) return new Response(JSON.stringify(payload), { status });
      if (url === GOOGLE_OIDC_JWKS_URL) return new Response(JSON.stringify({ keys: [jwk] }));
      throw new Error("Unexpected fixture URL");
    }) as typeof fetch;
  }
  const options = { fetcher: fetcherFor(), now: () => now };
  const connected = await exchangeGoogleOAuthCode("fixture-code", pending, client, options);
  check(connected.identity.subject === "fixture-google-subject" && connected.identity.emailVerified, "Exchange requires verified Google identity");
  check(connected.tokens.scopes.includes(requiredScope) && connected.tokens.refreshToken === "fixture-refresh", "Returned scopes and tokens are retained for explicit encrypted storage");
  check(connected.tokens.expiresAt === new Date(now + 3600000).toISOString(), "Access expiration is server-derived");
  check(calls.length === 2 && calls[0].url === GOOGLE_OAUTH_TOKEN_ENDPOINT && calls[1].url === GOOGLE_OIDC_JWKS_URL, "Only fixed Google token and verification endpoints");
  const body = calls[0].init!.body as URLSearchParams;
  check(body.get("code_verifier") === pending.codeVerifier && body.get("redirect_uri") === client.redirectUri && body.get("client_secret") === client.clientSecret, "Code uses exact pending PKCE and configured client");
  check(calls.every(value => value.init!.redirect === "error" && value.init!.credentials === "omit" && value.init!.signal), "Token and verification transport refuse redirects and carry deadlines");
  check(!JSON.stringify(connected.identity).includes("fixture-access") && !JSON.stringify(connected.identity).includes("fixture-refresh"), "Identity result has no credential data");
  const mutablePending = structuredClone(pending), mutableOptions = { ...options, expectedSubject: "fixture-google-subject" };
  mutableOptions.fetcher = (async (url, init) => {
    if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) {
      mutablePending.nonce = "changed-nonce-1234567890-abcdefghijklmno123456";
      mutablePending.feature = "youtube-inbox";
      mutablePending.authorizationFence.projectAuthEpoch = 999;
      mutableOptions.expectedSubject = "wrong-subject";
    }
    return fetcherFor()(url, init);
  }) as typeof fetch;
  const stable = await exchangeGoogleOAuthCode("fixture-code", mutablePending, client, mutableOptions);
  check(stable.identity.subject === "fixture-google-subject" && stable.tokens.scopes.includes(requiredScope), "In-flight exchange retains its original nonce, feature and expected principal");
  check(stable.authorizationFence.projectAuthEpoch === 1 && Object.isFrozen(stable.authorizationFence), "A late authorization result retains its original immutable project fence for coordinator CAS");
  check(parseGoogleOAuthClients([client])[0].projectId === client.projectId, "Explicit project mapping retained");
  check(configuredGoogleOAuthClients({ GOOGLE_OAUTH_CLIENT_ID: client.clientId, GOOGLE_OAUTH_CLIENT_SECRET: client.clientSecret }).length === 0, "Legacy globals never silently enable a native client");
  check(configuredGoogleOAuthClients({ PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]) }).length === 1, "Only explicit registry enables native clients");
  const status = JSON.stringify(googleOAuthClientStatus([client]));
  check(!status.includes(client.clientSecret) && !status.includes(client.clientId) && status.includes('"sendsEmail":false'), "Status exposes no client credential and promises no outbound permission");
  for (const config of [[client, { ...client, key: "other", projectId: "other-project" }], [{ ...client, projectId: undefined }], [{ ...client, redirectUri: "http://remote.example.test/callback" }]]) {
    assert.throws(() => parseGoogleOAuthClients(config), GoogleOAuthClientError); checks++;
  }
  const before = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", { ...pending, client: { ...pending.client, projectId: "other-project" } }, client, options), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", { ...pending, client: { ...pending.client, clientId: "other.apps.googleusercontent.com" } }, client, options), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", { ...pending, client: { ...pending.client, redirectUri: "https://app.example.test/other" } }, client, options), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", { ...pending, feature: "youtube-inbox" }, client, options), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, now: () => pending.expiresAt }), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, expectedSubject: "" }), "GOOGLE_CODE_INPUT");
  check(calls.length === before, "Wrong project/client/redirect/feature or expiry causes no token request");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, expectedSubject: "other-subject" }), "invalid_subject");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, id_token: jwt("wrong-fixture-nonce-123456") }) }), "invalid_nonce");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, id_token: jwt(pending.nonce, { aud: "other.apps.googleusercontent.com" }) }) }), "invalid_audience");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, scope: "openid email" }) }), "GOOGLE_SCOPE_REQUIRED");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, scope: undefined }) }), "GOOGLE_TOKEN_INVALID");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, expires_in: 0 }) }), "GOOGLE_TOKEN_INVALID");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, token_type: "unknown" }) }), "GOOGLE_TOKEN_INVALID");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ error: "invalid_grant", error_description: "fixture-client-secret fixture-code" }, 400) }), "GOOGLE_REAUTHORIZATION_REQUIRED");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: fetcherFor({ error: "server_error", error_description: "fixture-access" }, 500) }), "GOOGLE_TOKEN_UNAVAILABLE");
  const refreshed = await refreshGoogleOAuthToken("fixture-refresh", client, [requiredScope], { ...options, fetcher: fetcherFor({ access_token: "fixture-refreshed-access", token_type: "Bearer", expires_in: 1800 }) });
  check(refreshed.accessToken === "fixture-refreshed-access" && !Object.hasOwn(refreshed, "refreshToken") && refreshed.scopes.includes(requiredScope), "Refresh omission preserves stored rotation and same-grant scopes at the caller");
  const refreshBody = calls.at(-1)!.init!.body as URLSearchParams;
  check(refreshBody.get("grant_type") === "refresh_token" && refreshBody.get("client_id") === client.clientId && refreshBody.get("refresh_token") === "fixture-refresh", "Refresh is client-specific and contains no authorization code");
  const rotated = await refreshGoogleOAuthToken("fixture-refresh", client, [requiredScope], { ...options, fetcher: fetcherFor({ access_token: "fixture-rotated-access", refresh_token: "fixture-new-refresh", token_type: "Bearer", expires_in: 3600, scope: "openid email" }) });
  check(rotated.refreshToken === "fixture-new-refresh" && !rotated.scopes.includes(requiredScope), "Returned refresh scopes are authoritative even when permission is removed");
  await rejectCode(refreshGoogleOAuthToken("", client, [requiredScope], options), "GOOGLE_REAUTHORIZATION_REQUIRED");
  const never = (() => new Promise<Response>(() => undefined)) as typeof fetch;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, timeoutMs: 10, fetcher: never }), "GOOGLE_TOKEN_UNAVAILABLE");
  let bodyCanceled = false;
  const hungBody = (async () => new Response(new ReadableStream({ start() { /* deliberately never completes */ }, cancel() { bodyCanceled = true; } }))) as typeof fetch;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, timeoutMs: 10, fetcher: hungBody }), "GOOGLE_TOKEN_UNAVAILABLE");
  check(bodyCanceled, "A timed out response reader is canceled even when an abnormal fetch ignores the signal");
  const oversized = (async () => new Response("x".repeat(65537))) as typeof fetch;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: oversized }), "GOOGLE_TOKEN_INVALID");
  const redirected = (async () => {
    const response = new Response(JSON.stringify(successfulPayload)); Object.defineProperty(response, "redirected", { value: true }); return response;
  }) as typeof fetch;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", pending, client, { ...options, fetcher: redirected }), "GOOGLE_TOKEN_UNAVAILABLE");
  console.log(`Google OAuth client: ${checks} checks passed (synthetic fixtures only).`);
} finally {
  // Exact unique fixture directory created under the system temp root above.
  await rm(root, { recursive: true, force: true });
}
