import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumeGoogleOAuthState, createGoogleOAuthStart, type GoogleOAuthStateContext } from "../src/connectors/google-oauth-state.js";
import { configuredGoogleOAuthClients, exchangeGoogleOAuthCode, GOOGLE_OAUTH_TOKEN_ENDPOINT, GoogleOAuthClientError,
  googleOAuthClientStatus, parseGoogleOAuthClients, refreshGoogleOAuthToken, assertGoogleOAuthAuthorizationReceipt, GOOGLE_OAUTH_AUTHORIZATION_RECEIPT_TTL_MS,
  type GoogleOAuthAuthorizationReceiptExpected } from "../src/connectors/google-oauth-client.js";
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
  check(!connected.authorizationReceipt && !stable.authorizationReceipt, "Gmail keeps its compatible exchange behavior without YouTube authorization evidence");
  const youtubeClient = { ...client, features: ["youtube-inbox", "youtube-analytics"] as ["youtube-inbox", "youtube-analytics"] };
  const youtubeScope = "https://www.googleapis.com/auth/youtube.readonly", analyticsScope = "https://www.googleapis.com/auth/yt-analytics.readonly";
  async function youtubePending(changes: Partial<GoogleOAuthStateContext> = {}) {
    const actualContext: GoogleOAuthStateContext = { ...context, feature: "youtube-analytics", authorizationId: randomBytes(32).toString("base64url"), connectionRecordId: "R".repeat(43), connectionRevision: 17, ...changes };
    const start = await createGoogleOAuthStart(actualContext, stateOptions);
    return { context: actualContext, pending: await consumeGoogleOAuthState(new URL(start.authorizationUrl).searchParams.get("state")!, actualContext, stateOptions) };
  }
  const grantedYoutube = (value: typeof pending, changes: Record<string, unknown> = {}) => ({ ...successfulPayload, id_token: jwt(value.nonce), scope: `openid email ${youtubeScope} ${analyticsScope}`, ...changes });
  const actualYoutube = await youtubePending(), clonedPending = structuredClone(actualYoutube.pending);
  const beforeFake = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", clonedPending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(clonedPending)) }), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", JSON.parse(JSON.stringify(actualYoutube.pending)), youtubeClient, options), "GOOGLE_CODE_INPUT");
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", actualYoutube.pending, { ...youtubeClient, features: ["youtube-inbox"] }, options), "GOOGLE_CODE_INPUT");
  check(calls.length === beforeFake, "Serialized or cloned consumed states cannot issue exchange evidence or cause a provider request");
  const youtubeConnected = await exchangeGoogleOAuthCode("fixture-code", actualYoutube.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(actualYoutube.pending)) });
  const receipt = youtubeConnected.authorizationReceipt;
  check(receipt && Object.isFrozen(receipt) && Reflect.ownKeys(receipt).length === 0 && JSON.stringify(receipt) === "{}", "Only a successful actual consumed reference issues a sealed secret-free receipt");
  const expected = { actorId: context.actorId, sessionId: context.sessionId, tenantId: context.tenantId, feature: "youtube-analytics", connectionRecordId: "R".repeat(43),
    identity: { projectId: client.projectId, clientId: client.clientId, principal: { issuer: "https://accounts.google.com", subject: youtubeConnected.identity.subject },
      authorizationContext: { kind: "youtube_channel", channelId: "UCabcdefghijklmnopqrstuv", authorizationId: actualYoutube.context.authorizationId } },
    tokens: youtubeConnected.tokens, authorizationFence: { ...context.authorizationFence }, connectionRevision: 17 } satisfies GoogleOAuthAuthorizationReceiptExpected;
  const accepts = (value: unknown = receipt, change: Partial<GoogleOAuthAuthorizationReceiptExpected> = {}, at = now) => {
    assertGoogleOAuthAuthorizationReceipt(value, { ...expected, ...change }, at); checks++;
  };
  const rejectsReceipt = (value: unknown = receipt, change: Partial<GoogleOAuthAuthorizationReceiptExpected> = {}, at = now) => {
    assert.throws(() => assertGoogleOAuthAuthorizationReceipt(value, { ...expected, ...change }, at), (error: unknown) => error instanceof GoogleOAuthClientError
      && error.code === "GOOGLE_AUTHORIZATION_RECEIPT_INVALID" && !/fixture-(?:access|refresh|client-secret|code)/u.test(error.message)); checks++;
  };
  accepts(); accepts();
  for (const fake of [{}, Object.freeze({}), structuredClone(receipt), JSON.parse(JSON.stringify(receipt)), Object.create(receipt!), new Proxy(receipt!, {})]) rejectsReceipt(fake);
  rejectsReceipt(receipt, { actorId: "another-owner" });
  rejectsReceipt(receipt, { sessionId: "different-live-login-session-9876" });
  rejectsReceipt(receipt, { sessionId: context.actorId });
  rejectsReceipt(receipt, { tenantId: "gridiron-queens" });
  rejectsReceipt(receipt, { connectionRevision: 3 });
  rejectsReceipt(receipt, { feature: "youtube-inbox" });
  rejectsReceipt(receipt, { connectionRecordId: "S".repeat(43) });
  rejectsReceipt(receipt, { connectionRecordId: undefined });
  rejectsReceipt(receipt, { authorizationFence: { ...expected.authorizationFence, projectId: "another-project" } });
  rejectsReceipt(receipt, { authorizationFence: { ...expected.authorizationFence, projectAuthEpoch: 2 } });
  rejectsReceipt(receipt, { authorizationFence: { ...expected.authorizationFence, registryRevision: 2 } });
  for (const identity of [
    { ...expected.identity, projectId: "another-project" }, { ...expected.identity, clientId: "other.apps.googleusercontent.com" },
    { ...expected.identity, principal: { ...expected.identity.principal, subject: "another-subject" } },
    { ...expected.identity, authorizationContext: undefined },
    { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: randomBytes(32).toString("base64url") } },
  ]) rejectsReceipt(receipt, { identity });
  for (const tokens of [
    { ...expected.tokens, accessToken: "fixture-different-access" }, { ...expected.tokens, refreshToken: "fixture-different-refresh" },
    { ...expected.tokens, refreshToken: undefined }, { ...expected.tokens, expiresAt: new Date(now + 1800000).toISOString() },
    { ...expected.tokens, scopes: expected.tokens.scopes.filter(scope => scope !== analyticsScope) },
    { ...expected.tokens, scopes: [...expected.tokens.scopes, "https://www.googleapis.com/auth/youtube.upload"] },
    { ...expected.tokens, scopes: [...expected.tokens.scopes].reverse() },
  ]) rejectsReceipt(receipt, { tokens });
  rejectsReceipt(receipt, {}, now - 1); rejectsReceipt(receipt, {}, Number.NaN);
  accepts(receipt, {}, now + GOOGLE_OAUTH_AUTHORIZATION_RECEIPT_TTL_MS - 1);
  rejectsReceipt(receipt, {}, now + GOOGLE_OAUTH_AUTHORIZATION_RECEIPT_TTL_MS);
  const afterFirst = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", actualYoutube.pending, youtubeClient, options), "GOOGLE_CODE_INPUT");
  check(calls.length === afterFirst, "The live consumed handoff can produce at most one code exchange receipt");
  for (const omitted of [youtubeScope, analyticsScope]) {
    const value = await youtubePending();
    await rejectCode(exchangeGoogleOAuthCode("fixture-code", value.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(value.pending, { scope: `openid email ${omitted}` })) }), "GOOGLE_SCOPE_REQUIRED");
  }
  const noNonce = await youtubePending({ authorizationId: undefined });
  const legacyYoutube = await exchangeGoogleOAuthCode("fixture-code", noNonce.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(noNonce.pending)) });
  check(!legacyYoutube.authorizationReceipt, "Backward-compatible state without the server authorization ID cannot produce YouTube proof");
  const changed = await youtubePending(); changed.pending.tenantId = "gridiron-queens";
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", changed.pending, youtubeClient, options), "GOOGLE_CODE_INPUT");
  const userOnly = await youtubePending({ actorId: "fixture-long-stable-owner-1234", sessionId: "fixture-long-stable-owner-1234" }), beforeUserOnly = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", userOnly.pending, youtubeClient, options), "GOOGLE_CODE_INPUT");
  check(calls.length === beforeUserOnly, "A reusable user identifier cannot substitute for a particular login session in YouTube evidence");
  const badOidc = await youtubePending();
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", badOidc.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(badOidc.pending, { id_token: jwt("wrong-fixture-nonce-123456") })) }), "invalid_nonce");
  const mutableYoutube = await youtubePending(), originalAuthorizationId = mutableYoutube.context.authorizationId, originalYoutubePayload = grantedYoutube(mutableYoutube.pending);
  const mutableFetch = (async (url, init) => {
    if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) {
      mutableYoutube.pending.authorizationId = randomBytes(32).toString("base64url"); mutableYoutube.pending.tenantId = "gridiron-queens";
      mutableYoutube.pending.connectionRecordId = "S".repeat(43);
      mutableYoutube.pending.nonce = randomBytes(32).toString("base64url"); mutableYoutube.pending.actorId = "wrong-owner";
      mutableYoutube.pending.client.clientId = "wrong.apps.googleusercontent.com"; mutableYoutube.pending.authorizationFence.projectAuthEpoch = 99;
    }
    return fetcherFor(originalYoutubePayload)(url, init);
  }) as typeof fetch;
  const mutationConnected = await exchangeGoogleOAuthCode("fixture-code", mutableYoutube.pending, youtubeClient, { ...options, fetcher: mutableFetch });
  accepts(mutationConnected.authorizationReceipt, { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: originalAuthorizationId } }, tokens: mutationConnected.tokens });
  rejectsReceipt(mutationConnected.authorizationReceipt, { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: mutableYoutube.pending.authorizationId } }, tokens: mutationConnected.tokens });
  rejectsReceipt(mutationConnected.authorizationReceipt, { connectionRecordId: mutableYoutube.pending.connectionRecordId,
    identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: originalAuthorizationId } }, tokens: mutationConnected.tokens });
  const almostExpired = await youtubePending(), late = now + 10 * 60000 - 1000;
  const lateConnected = await exchangeGoogleOAuthCode("fixture-code", almostExpired.pending, youtubeClient, { ...options, now: () => late, fetcher: fetcherFor(grantedYoutube(almostExpired.pending)) });
  const lateExpected = { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: almostExpired.context.authorizationId } }, tokens: lateConnected.tokens };
  accepts(lateConnected.authorizationReceipt, lateExpected, late + 999);
  rejectsReceipt(lateConnected.authorizationReceipt, lateExpected, late + 1000);
  const shortAccess = await youtubePending();
  const shortConnected = await exchangeGoogleOAuthCode("fixture-code", shortAccess.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(shortAccess.pending, { expires_in: 1 })) });
  const shortExpected = { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: shortAccess.context.authorizationId } }, tokens: shortConnected.tokens };
  accepts(shortConnected.authorizationReceipt, shortExpected, now + 999); rejectsReceipt(shortConnected.authorizationReceipt, shortExpected, now + 1000);
  const shortIdentity = await youtubePending();
  const shortIdentityConnected = await exchangeGoogleOAuthCode("fixture-code", shortIdentity.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(shortIdentity.pending, { id_token: jwt(shortIdentity.pending.nonce, { exp: now / 1000 + 2 }) })) });
  const identityExpected = { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: shortIdentity.context.authorizationId } }, tokens: shortIdentityConnected.tokens };
  accepts(shortIdentityConnected.authorizationReceipt, identityExpected, now + 1999); rejectsReceipt(shortIdentityConnected.authorizationReceipt, identityExpected, now + 2000);
  const absentRefresh = await youtubePending();
  const absentRefreshConnected = await exchangeGoogleOAuthCode("fixture-code", absentRefresh.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(absentRefresh.pending, { refresh_token: undefined })) });
  const absentRefreshExpected = { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: absentRefresh.context.authorizationId } }, tokens: absentRefreshConnected.tokens };
  accepts(absentRefreshConnected.authorizationReceipt, absentRefreshExpected);
  accepts(absentRefreshConnected.authorizationReceipt, { ...absentRefreshExpected, tokens: { ...absentRefreshConnected.tokens, refreshToken: undefined } });
  rejectsReceipt(absentRefreshConnected.authorizationReceipt, { ...absentRefreshExpected, tokens: { ...absentRefreshConnected.tokens, refreshToken: null } });
  const inboxOnly = await youtubePending({ feature: "youtube-inbox" });
  const broadInboxConnected = await exchangeGoogleOAuthCode("fixture-code", inboxOnly.pending, youtubeClient, { ...options, fetcher: fetcherFor(grantedYoutube(inboxOnly.pending)) });
  const inboxExpected = { identity: { ...expected.identity, authorizationContext: { ...expected.identity.authorizationContext!, authorizationId: inboxOnly.context.authorizationId } }, tokens: broadInboxConnected.tokens };
  check(broadInboxConnected.tokens.scopes.includes(analyticsScope), "Fixture retains a broader actual Google grant for an inbox-only request");
  accepts(broadInboxConnected.authorizationReceipt, { ...inboxExpected, feature: "youtube-inbox" });
  accepts(broadInboxConnected.authorizationReceipt, { ...inboxExpected, feature: undefined });
  rejectsReceipt(broadInboxConnected.authorizationReceipt, { ...inboxExpected, feature: "youtube-analytics" });
  const expireDuringExchange = await youtubePending(); let exchangeClock = now;
  const advancing = (async (url, init) => { if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) exchangeClock += 10 * 60000; return fetcherFor(grantedYoutube(expireDuringExchange.pending))(url, init); }) as typeof fetch;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", expireDuringExchange.pending, youtubeClient, { ...options, now: () => exchangeClock, fetcher: advancing }), "GOOGLE_CODE_INPUT");
  async function noncedGmailPending(changes: Partial<GoogleOAuthStateContext> = {}) {
    const actualContext: GoogleOAuthStateContext = { ...context, authorizationId: randomBytes(32).toString("base64url"), connectionRevision: 37, ...changes };
    const start = await createGoogleOAuthStart(actualContext, stateOptions);
    return { context: actualContext, pending: await consumeGoogleOAuthState(new URL(start.authorizationUrl).searchParams.get("state")!, actualContext, stateOptions) };
  }
  const gmailAttempt = await noncedGmailPending(), gmailClone = structuredClone(gmailAttempt.pending), beforeGmailClone = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", gmailClone, client, options), "GOOGLE_CODE_INPUT");
  check(calls.length === beforeGmailClone, "A cloned nonced Gmail state cannot borrow the actual consumed-reference proof");
  const gmailConnected = await exchangeGoogleOAuthCode("fixture-code", gmailAttempt.pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, id_token: jwt(gmailAttempt.pending.nonce) }) });
  const gmailExpected: GoogleOAuthAuthorizationReceiptExpected = { actorId: context.actorId, sessionId: context.sessionId, tenantId: context.tenantId,
    feature: "gmail-inbox", connectionRecordId: undefined, connectionRevision: gmailAttempt.context.connectionRevision, authorizationFence: { ...context.authorizationFence }, tokens: gmailConnected.tokens,
    identity: { projectId: client.projectId, clientId: client.clientId, principal: { issuer: "https://accounts.google.com", subject: gmailConnected.identity.subject },
      authorizationContext: { kind: "gmail_mailbox", authorizationId: gmailAttempt.context.authorizationId! } } };
  check(gmailConnected.authorizationReceipt && Object.isFrozen(gmailConnected.authorizationReceipt) && JSON.stringify(gmailConnected.authorizationReceipt) === "{}", "An actual nonced Gmail exchange issues the same opaque secret-free receipt");
  accepts(gmailConnected.authorizationReceipt, gmailExpected);
  accepts(gmailConnected.authorizationReceipt, { ...gmailExpected, feature: undefined });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, connectionRecordId: "R".repeat(43) });
  rejectsReceipt(structuredClone(gmailConnected.authorizationReceipt), gmailExpected);
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, feature: "youtube-inbox" });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, identity: { ...gmailExpected.identity, authorizationContext: undefined } });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, identity: { ...gmailExpected.identity,
    authorizationContext: { kind: "gmail_mailbox", authorizationId: randomBytes(32).toString("base64url") } } });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, feature: undefined, identity: { ...gmailExpected.identity,
    authorizationContext: { kind: "youtube_channel", channelId: "UCabcdefghijklmnopqrstuv", authorizationId: gmailAttempt.context.authorizationId } } });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, identity: { ...gmailExpected.identity, principal: { ...gmailExpected.identity.principal, subject: "other-mailbox-principal" } } });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, sessionId: "same-owner-different-auth-session-9876" });
  rejectsReceipt(gmailConnected.authorizationReceipt, { ...gmailExpected, connectionRevision: 38 });
  assert.throws(() => assertGoogleOAuthAuthorizationReceipt(connected.authorizationReceipt, gmailExpected, now), (error: unknown) => error instanceof GoogleOAuthClientError && error.code === "GOOGLE_AUTHORIZATION_RECEIPT_INVALID"); checks++;
  const freshGmailAttempt = await noncedGmailPending({ connectionRevision: 38 });
  const freshGmailConnected = await exchangeGoogleOAuthCode("fixture-code", freshGmailAttempt.pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, id_token: jwt(freshGmailAttempt.pending.nonce) }) });
  const freshGmailExpected = { ...gmailExpected, connectionRevision: 38, tokens: freshGmailConnected.tokens, identity: { ...gmailExpected.identity,
    authorizationContext: { kind: "gmail_mailbox" as const, authorizationId: freshGmailAttempt.context.authorizationId! } } };
  accepts(freshGmailConnected.authorizationReceipt, freshGmailExpected);
  rejectsReceipt(gmailConnected.authorizationReceipt, freshGmailExpected);
  rejectsReceipt(freshGmailConnected.authorizationReceipt, { ...freshGmailExpected, identity: gmailExpected.identity });
  const noncedScopeFailure = await noncedGmailPending();
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", noncedScopeFailure.pending, client, { ...options, fetcher: fetcherFor({ ...successfulPayload, id_token: jwt(noncedScopeFailure.pending.nonce), scope: "openid email" }) }), "GOOGLE_SCOPE_REQUIRED");
  const noncedUserAlias = await noncedGmailPending({ actorId: "fixture-long-mail-owner-123456", sessionId: "fixture-long-mail-owner-123456" });
  const beforeGmailAlias = calls.length;
  await rejectCode(exchangeGoogleOAuthCode("fixture-code", noncedUserAlias.pending, client, options), "GOOGLE_CODE_INPUT");
  check(calls.length === beforeGmailAlias, "Universal nonced Gmail evidence also rejects a reusable actor ID in place of the actual login session");
  console.log(`Google OAuth client: ${checks} checks passed (synthetic fixtures only).`);
} finally {
  // Exact unique fixture directory created under the system temp root above.
  await rm(root, { recursive: true, force: true });
}
