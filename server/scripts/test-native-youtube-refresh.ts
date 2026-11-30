import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { GOOGLE_OAUTH_TOKEN_ENDPOINT } from "../src/connectors/google-oauth-client.js";
import { assertNativeYouTubeRefreshProof, verifyNativeYouTubeRefresh, type NativeYouTubeRefreshExpected,
  type NativeYouTubeRefreshInput, type NativeYouTubeRefreshOptions } from "../src/connectors/native-youtube-refresh.js";
import { NativeYouTubeError, YOUTUBE_ENDPOINTS, YOUTUBE_ANALYTICS_READONLY_SCOPE, YOUTUBE_READONLY_SCOPE,
  type NativeYouTubeCode } from "../src/connectors/native-youtube-transport.js";

// Synthetic fixed-endpoint fetchers only: no environment, vault, account,
// provider, real credential or production path is read or changed.
const NOW = Date.parse("2026-11-29T18:00:00Z"), CHANNEL = "UCabcdefghijklmnopqrstuv", OTHER_CHANNEL = "UCABCDEFGHIJKLMNOPQRSTUV";
const OLD_ACCESS = "fixture-old-access-never-real", REFRESH = "fixture-source-refresh-never-real", ACCESS = "fixture-new-access-never-real",
  ROTATED = "fixture-rotated-refresh-never-real", SECRET = "fixture-client-secret-never-real";
const scopeList = ["openid", "email", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE];
function input(): NativeYouTubeRefreshInput {
  return { actorId: "fixture-manager", sessionId: "fixture-login-session-123456789", tenantId: "chicagoshots", authorizationAttemptVersion: 8,
    connectionRecordId: "R".repeat(43),
    feature: "youtube-analytics", client: { key: "fixture-client", projectId: "fixture-project", clientId: "fixture-client.apps.googleusercontent.com",
      clientSecret: SECRET, redirectUri: "https://example.test/oauth/google/callback", features: ["youtube-inbox", "youtube-analytics"] },
    source: { identity: { projectId: "fixture-project", clientId: "fixture-client.apps.googleusercontent.com",
      principal: { issuer: "https://accounts.google.com", subject: "fixture-subject" },
      authorizationContext: { kind: "youtube_channel", channelId: CHANNEL, authorizationId: "A".repeat(43) } },
    credentialRevision: 3, bindingRevision: 2, accessToken: OLD_ACCESS, refreshToken: REFRESH,
    expiresAt: new Date(NOW - 1_000).toISOString(), scopes: [...scopeList], groupEpoch: 4,
    authorizationFence: { projectId: "fixture-project", projectAuthEpoch: 5, registryRevision: 6 } } };
}
const json = (url: string, value: unknown, status = 200, headers?: HeadersInit) => {
  const response = new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
  Object.defineProperty(response, "url", { value: url }); return response;
};
type Call = { url: string; init?: RequestInit };
type Handler = (url: URL, init?: RequestInit) => unknown | Response | Promise<unknown | Response>;
function base(url: URL) {
  if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) return { access_token: ACCESS, token_type: "Bearer", expires_in: 3_600, scope: scopeList.join(" ") };
  if (url.href === YOUTUBE_ENDPOINTS.userinfo) return { sub: "fixture-subject", email: "display-only@example.test" };
  if (url.origin + url.pathname === YOUTUBE_ENDPOINTS.channels) return { items: [{ id: CHANNEL, snippet: { title: "Fixture channel", description: "Fixture description" } }] };
  throw new Error("Unexpected synthetic endpoint");
}
function options(handler: Handler = base, extra: NativeYouTubeRefreshOptions = {}) {
  const calls: Call[] = [];
  const fetcher = (async (raw, init) => { const url = new URL(String(raw)); calls.push({ url: url.href, init });
    const value = await handler(url, init); return value instanceof Response ? value : json(url.href, value); }) as typeof fetch;
  return { calls, options: { fetcher, now: () => NOW, ...extra } };
}
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
const safe = (error: unknown) => error instanceof NativeYouTubeError && [OLD_ACCESS, REFRESH, ACCESS, ROTATED, SECRET, "fixture-provider-private"]
  .every(value => !JSON.stringify({ message: error.message, code: error.code, stack: error.stack }).includes(value));
async function rejects(work: Promise<unknown>, code: NativeYouTubeCode) {
  await assert.rejects(work, error => safe(error) && (error as NativeYouTubeError).code === code); checks++;
}
function denies(work: () => unknown) { assert.throws(work, error => safe(error) && (error as NativeYouTubeError).code === "YOUTUBE_PROOF_REQUIRED"); checks++; }
type Result = Awaited<ReturnType<typeof verifyNativeYouTubeRefresh>>;
function expected(value: NativeYouTubeRefreshInput, result: Result): NativeYouTubeRefreshExpected {
  return { actorId: value.actorId, sessionId: value.sessionId, tenantId: value.tenantId, authorizationAttemptVersion: value.authorizationAttemptVersion,
    connectionRecordId: value.connectionRecordId,
    feature: value.feature, source: structuredClone(value.source), tokens: structuredClone(result.tokens), credentialRevision: value.source.credentialRevision + 1,
    channelProof: result.channelProof };
}
function accepts(result: Result, value: NativeYouTubeRefreshExpected, now = NOW) {
  assertNativeYouTubeRefreshProof(result.refreshProof, value, now); checks++;
}

const firstInput = input(), firstTransport = options(), result = await verifyNativeYouTubeRefresh(firstInput, firstTransport.options), exp = expected(firstInput, result);
accepts(result, exp); accepts(result, exp);
check(firstTransport.calls.length === 3, "Actual refresh, actual userinfo and actual mine discovery each run once");
check(result.channelProof.credentialRevision === 4 && result.channelProof.channelId === CHANNEL && result.tokens.accessToken === ACCESS,
  "Refreshed channel proof binds predicted credential revision, token and selected channel");
check(result.tokens.refreshToken === undefined && !Object.hasOwn(result.tokens, "refreshToken"), "Provider refresh omission preserves the existing stored refresh token");
check(Object.keys(result.refreshProof).length === 0 && Object.getPrototypeOf(result.refreshProof) === null && JSON.stringify(result.refreshProof) === "{}"
  && Object.isFrozen(result.refreshProof), "Opaque evidence exposes no serializable state or secrets");
check(Object.isFrozen(result.tokens) && Object.isFrozen(result.tokens.scopes) && Object.isFrozen(result.channelProof.identity.principal), "Returned authority is deeply immutable");
const refreshCall = firstTransport.calls[0]!, refreshBody = new URLSearchParams(String(refreshCall.init?.body));
check(refreshCall.url === GOOGLE_OAUTH_TOKEN_ENDPOINT && refreshCall.init?.method === "POST" && refreshCall.init.redirect === "error"
  && refreshCall.init.cache === "no-store" && refreshCall.init.credentials === "omit" && refreshBody.get("refresh_token") === REFRESH
  && refreshBody.get("grant_type") === "refresh_token" && refreshBody.get("client_id") === firstInput.client.clientId
  && refreshBody.get("client_secret") === SECRET && [...refreshBody.keys()].length === 4, "Refresh uses only the supplied stored grant and configured fixed client endpoint");
for (const call of firstTransport.calls.slice(1)) check(call.init?.method === "GET" && call.init.redirect === "error"
  && new Headers(call.init.headers).get("authorization") === `Bearer ${ACCESS}` && !call.url.includes(ACCESS) && !call.url.includes(REFRESH)
  && !call.init.body, "Subsequent fixed reads use only the refreshed bearer");
check(new URL(firstTransport.calls[2]!.url).searchParams.get("mine") === "true" && !new URL(firstTransport.calls[2]!.url).searchParams.has("id"),
  "The selected channel is reverified by mine, never by public ID");
accepts(result, { ...exp, tokens: { ...exp.tokens, refreshToken: undefined } });
denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, { ...exp, tokens: { ...exp.tokens, refreshToken: null } }, NOW));
denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, { ...exp, tokens: { ...exp.tokens, refreshToken: REFRESH } }, NOW));
for (const forged of [{}, structuredClone(result.refreshProof), JSON.parse(JSON.stringify(result.refreshProof)), Object.create(result.refreshProof), new Proxy(result.refreshProof, {})])
  denies(() => assertNativeYouTubeRefreshProof(forged, exp, NOW));
denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, { ...exp, channelProof: structuredClone(result.channelProof) }, NOW));
denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, { ...exp, channelProof: { ...result.channelProof, channelId: OTHER_CHANNEL } }, NOW));
for (const mutation of [
  (e: NativeYouTubeRefreshExpected) => { e.actorId = "other-manager"; },
  (e: NativeYouTubeRefreshExpected) => { e.sessionId = "other-login-session-123456789"; },
  (e: NativeYouTubeRefreshExpected) => { e.tenantId = "hotflashdocs"; },
  (e: NativeYouTubeRefreshExpected) => { e.authorizationAttemptVersion++; },
  (e: NativeYouTubeRefreshExpected) => { e.connectionRecordId = "S".repeat(43); },
  (e: NativeYouTubeRefreshExpected) => { delete (e as Partial<NativeYouTubeRefreshExpected>).connectionRecordId; },
  (e: NativeYouTubeRefreshExpected) => { e.feature = "youtube-inbox"; },
  (e: NativeYouTubeRefreshExpected) => { e.source.identity.projectId = "other-project"; e.source.authorizationFence.projectId = "other-project"; },
  (e: NativeYouTubeRefreshExpected) => { e.source.identity.clientId = "other-client.apps.googleusercontent.com"; },
  (e: NativeYouTubeRefreshExpected) => { e.source.identity.principal.subject = "other-subject"; },
  (e: NativeYouTubeRefreshExpected) => { if (e.source.identity.authorizationContext?.kind === "youtube_channel") e.source.identity.authorizationContext.channelId = OTHER_CHANNEL; },
  (e: NativeYouTubeRefreshExpected) => { e.source.identity.authorizationContext!.authorizationId = "B".repeat(43); },
  (e: NativeYouTubeRefreshExpected) => { delete e.source.identity.authorizationContext!.authorizationId; },
  (e: NativeYouTubeRefreshExpected) => { e.source.credentialRevision++; },
  (e: NativeYouTubeRefreshExpected) => { e.source.bindingRevision++; },
  (e: NativeYouTubeRefreshExpected) => { e.source.groupEpoch++; },
  (e: NativeYouTubeRefreshExpected) => { e.source.authorizationFence.projectAuthEpoch++; },
  (e: NativeYouTubeRefreshExpected) => { e.source.authorizationFence.registryRevision++; },
  (e: NativeYouTubeRefreshExpected) => { e.source.accessToken = "different-before-access"; },
  (e: NativeYouTubeRefreshExpected) => { e.source.refreshToken = "different-source-refresh"; },
  (e: NativeYouTubeRefreshExpected) => { e.source.expiresAt = new Date(NOW - 2_000).toISOString(); },
  (e: NativeYouTubeRefreshExpected) => { e.source.scopes = e.source.scopes.filter(scope => scope !== "email"); },
  (e: NativeYouTubeRefreshExpected) => { e.tokens.accessToken = "different-after-access"; },
  (e: NativeYouTubeRefreshExpected) => { e.tokens.expiresAt = new Date(NOW + 3_599_000).toISOString(); },
  (e: NativeYouTubeRefreshExpected) => { e.tokens.scopes = e.tokens.scopes.filter(scope => scope !== "email"); },
  (e: NativeYouTubeRefreshExpected) => { e.credentialRevision++; },
]) { const changed = expected(firstInput, result); mutation(changed); denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, changed, NOW)); }
for (const time of [NOW - 1, NOW + 300_000, NaN, Infinity, -1]) denies(() => assertNativeYouTubeRefreshProof(result.refreshProof, exp, time));
accepts(result, exp, NOW + 299_999);

for (const mutation of [
  (i: NativeYouTubeRefreshInput) => { i.sessionId = i.actorId; },
  (i: NativeYouTubeRefreshInput) => { i.client.clientId = "wrong-client.apps.googleusercontent.com"; },
  (i: NativeYouTubeRefreshInput) => { i.client.projectId = "wrong-project"; },
  (i: NativeYouTubeRefreshInput) => { i.client.features = ["gmail-inbox"]; },
  (i: NativeYouTubeRefreshInput) => { i.source.identity.authorizationContext = { kind: "gmail_mailbox", authorizationId: "A".repeat(43) }; },
  (i: NativeYouTubeRefreshInput) => { delete i.source.identity.authorizationContext; },
  (i: NativeYouTubeRefreshInput) => { i.source.identity.authorizationContext!.authorizationId = "short"; },
  (i: NativeYouTubeRefreshInput) => { i.source.authorizationFence.projectId = "wrong-project"; },
  (i: NativeYouTubeRefreshInput) => { i.source.credentialRevision = Number.MAX_SAFE_INTEGER; },
  (i: NativeYouTubeRefreshInput) => { i.source.bindingRevision = 0; },
  (i: NativeYouTubeRefreshInput) => { i.source.groupEpoch = -1; },
  (i: NativeYouTubeRefreshInput) => { i.authorizationAttemptVersion = 0; },
  (i: NativeYouTubeRefreshInput) => { delete (i as Partial<NativeYouTubeRefreshInput>).connectionRecordId; },
  (i: NativeYouTubeRefreshInput) => { i.source.accessToken = "with space"; },
  (i: NativeYouTubeRefreshInput) => { i.source.expiresAt = "tomorrow"; },
]) { const bad = input(), network = options(); mutation(bad); await rejects(verifyNativeYouTubeRefresh(bad, network.options), "YOUTUBE_INPUT");
  check(network.calls.length === 0, "Invalid source/context fails before transport"); }
for (const refresh of [undefined, null, ""]) { const bad = input(), network = options(); bad.source.refreshToken = refresh as unknown as string;
  await rejects(verifyNativeYouTubeRefresh(bad, network.options), "YOUTUBE_AUTHENTICATION_REQUIRED"); check(network.calls.length === 0, "No substitute refresh grant is used"); }
for (const missing of ["openid", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE]) {
  const bad = input(), network = options(); bad.source.scopes = bad.source.scopes.filter(scope => scope !== missing);
  await rejects(verifyNativeYouTubeRefresh(bad, network.options), "YOUTUBE_SCOPE_REQUIRED"); check(network.calls.length === 0, "Missing source capability fails before refresh");
  const lost = options(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? { ...base(url) as object, scope: scopeList.filter(scope => scope !== missing).join(" ") } : base(url));
  await rejects(verifyNativeYouTubeRefresh(input(), lost.options), "YOUTUBE_SCOPE_REQUIRED"); check(lost.calls.length === 1, "Lost returned capability never reaches channel discovery");
}
const inboxInput = input(); inboxInput.feature = "youtube-inbox"; inboxInput.source.scopes = inboxInput.source.scopes.filter(scope => scope !== YOUTUBE_ANALYTICS_READONLY_SCOPE);
const inbox = await verifyNativeYouTubeRefresh(inboxInput, options().options); accepts(inbox, expected(inboxInput, inbox));
denies(() => assertNativeYouTubeRefreshProof(inbox.refreshProof, { ...expected(inboxInput, inbox), feature: "youtube-analytics" }, NOW));
const legacy = input(); delete legacy.source.identity.authorizationContext!.authorizationId;
const legacyResult = await verifyNativeYouTubeRefresh(legacy, options().options); accepts(legacyResult, expected(legacy, legacyResult));
check(legacyResult.channelProof.identity.authorizationContext?.authorizationId === undefined, "Existing selected legacy context can refresh without inventing a fresh nonce");
const rotated = await verifyNativeYouTubeRefresh(input(), options(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? { ...base(url) as object, refresh_token: ROTATED } : base(url)).options);
accepts(rotated, expected(input(), rotated));
denies(() => assertNativeYouTubeRefreshProof(rotated.refreshProof, { ...expected(input(), rotated), tokens: { ...rotated.tokens, refreshToken: undefined } }, NOW));
const omitScope = await verifyNativeYouTubeRefresh(input(), options(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT
  ? { access_token: ACCESS, token_type: "Bearer", expires_in: 60 } : base(url)).options);
check(omitScope.tokens.scopes.join(" ") === scopeList.join(" "), "Google scope omission retains the original grant's exact requested scopes");
accepts(omitScope, expected(input(), omitScope), NOW + 59_999);
denies(() => assertNativeYouTubeRefreshProof(omitScope.refreshProof, expected(input(), omitScope), NOW + 60_000));

for (const mismatch of ["subject", "channel"]) {
  const network = options(url => mismatch === "subject" && url.href === YOUTUBE_ENDPOINTS.userinfo ? { sub: "wrong-subject" }
    : mismatch === "channel" && url.pathname.endsWith("/channels") ? { items: [{ id: OTHER_CHANNEL, snippet: { title: "Other", description: "" } }] } : base(url));
  await rejects(verifyNativeYouTubeRefresh(input(), network.options), mismatch === "subject" ? "YOUTUBE_PRINCIPAL_MISMATCH" : "YOUTUBE_CHANNEL_MISMATCH");
  check(network.calls.length === (mismatch === "subject" ? 2 : 3), "Identity drift stops the flow without issuing usable refresh evidence");
}
await rejects(verifyNativeYouTubeRefresh(input(), options(url => json(url.href, { error: "invalid_grant", error_description: `${REFRESH} ${SECRET} fixture-provider-private` }, 400)).options), "YOUTUBE_AUTHENTICATION_REQUIRED");
await rejects(verifyNativeYouTubeRefresh(input(), options(() => { throw new Error(`${REFRESH} ${SECRET} fixture-provider-private`); }).options), "YOUTUBE_UNAVAILABLE");
await rejects(verifyNativeYouTubeRefresh(input(), options(url => json(url.href, { access_token: ACCESS }, 200, { "content-length": "65537" })).options), "YOUTUBE_UNAVAILABLE");
await rejects(verifyNativeYouTubeRefresh(input(), options(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? base(url)
  : json(url.href, { error: { message: `${ACCESS} ${REFRESH} fixture-provider-private` } }, 401)).options), "YOUTUBE_AUTHENTICATION_REQUIRED");
await rejects(verifyNativeYouTubeRefresh(input(), options(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? base(url)
  : url.href === YOUTUBE_ENDPOINTS.userinfo ? base(url) : { items: [{ id: CHANNEL, snippet: { title: 99 } }] }).options), "YOUTUBE_INVALID_RESPONSE");
for (const bad of [{ totalTimeoutMs: 20_001 }, { refreshTimeoutMs: 10_001 }, { requestTimeoutMs: 5_001 }, { maxPages: 4 }, { maxChannels: 51 }, { maxRequests: 31 }]) {
  const network = options(base, bad); await rejects(verifyNativeYouTubeRefresh(input(), network.options), "YOUTUBE_INPUT"); check(network.calls.length === 0, "All transport bounds are checked before network");
}

// All caller-controlled identity/client/options are copied before refresh waits.
let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), mutable = input(), original = input();
const mutationTransport = options(async url => { if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) await held; return base(url); });
const mutationPending = verifyNativeYouTubeRefresh(mutable, mutationTransport.options);
mutable.actorId = "mutated-actor"; mutable.sessionId = "mutated-login-session-12345"; mutable.tenantId = "gridironqueens";
mutable.connectionRecordId = "S".repeat(43);
mutable.feature = "youtube-inbox"; mutable.authorizationAttemptVersion++; mutable.client.clientSecret = "mutated-secret"; mutable.client.clientId = "mutated.apps.googleusercontent.com";
mutable.source.identity.principal.subject = "mutated-sub"; mutable.source.identity.authorizationContext!.authorizationId = "B".repeat(43);
mutable.source.accessToken = "mutated-before-access"; mutable.source.refreshToken = "mutated-source-refresh"; mutable.source.scopes.length = 0;
mutable.source.credentialRevision++; mutable.source.bindingRevision++; mutable.source.groupEpoch++; mutable.source.authorizationFence.registryRevision++;
mutationTransport.options.now = () => NOW + 999_999; mutationTransport.options.fetcher = (() => { throw new Error("mutated fetcher"); }) as typeof fetch;
release(); const mutationResult = await mutationPending; accepts(mutationResult, expected(original, mutationResult));
denies(() => assertNativeYouTubeRefreshProof(mutationResult.refreshProof, { ...expected(original, mutationResult), connectionRecordId: mutable.connectionRecordId }, NOW));
denies(() => assertNativeYouTubeRefreshProof(mutationResult.refreshProof, expected(mutable, mutationResult), NOW));
check(mutationResult.channelProof.identity.principal.subject === original.source.identity.principal.subject && mutationResult.channelProof.credentialRevision === 4,
  "Input mutation cannot relabel refreshed channel identity or predicted revision");

const preAborted = new AbortController(); preAborted.abort(); const preAbortTransport = options(base, { signal: preAborted.signal });
await rejects(verifyNativeYouTubeRefresh(input(), preAbortTransport.options), "YOUTUBE_CANCELLED"); check(preAbortTransport.calls.length === 0, "Cancelled flow never refreshes");
const abort = new AbortController(), abortTransport = options(() => new Promise<Response>(() => undefined), { signal: abort.signal, totalTimeoutMs: 200 });
const abortStart = performance.now(), abortPending = verifyNativeYouTubeRefresh(input(), abortTransport.options); abort.abort();
await rejects(abortPending, "YOUTUBE_CANCELLED"); check(performance.now() - abortStart < 1_000, "Cancellation bounds even an abort-ignoring fetcher");
let lateCancelled = false;
const lateTransport = options(async url => { await delay(45); const response = new Response(new ReadableStream({ cancel() { lateCancelled = true; } }));
  Object.defineProperty(response, "url", { value: url.href }); return response; }, { totalTimeoutMs: 15 });
const timeoutStart = performance.now(); await rejects(verifyNativeYouTubeRefresh(input(), lateTransport.options), "YOUTUBE_TIMEOUT");
check(performance.now() - timeoutStart < 1_000, "Overall deadline bounds an abort-ignoring refresh fetcher");
await delay(60); check(lateCancelled && lateTransport.calls.length === 1, "Late refresh response is cancelled and never advances to userinfo");
let abortAfterRefresh!: () => void; const cancelledInUserinfo = new AbortController(), userinfoHeld = new Promise<Response>(resolve => { abortAfterRefresh = () => {
  cancelledInUserinfo.abort(); resolve(json(YOUTUBE_ENDPOINTS.userinfo, { sub: "fixture-subject" })); }; });
const between = options(url => url.href === YOUTUBE_ENDPOINTS.userinfo ? userinfoHeld : base(url), { signal: cancelledInUserinfo.signal });
const betweenPending = verifyNativeYouTubeRefresh(input(), between.options); await delay(0); abortAfterRefresh();
await rejects(betweenPending, "YOUTUBE_CANCELLED"); check(between.calls.length === 2, "Cancellation during principal verification never reaches channels");
const clock = { value: NOW }, rollbackTransport = options(url => { if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) clock.value--; return base(url); }, { now: () => clock.value });
await rejects(verifyNativeYouTubeRefresh(input(), rollbackTransport.options), "YOUTUBE_INPUT");

console.log(`Native YouTube refresh evidence: ${checks} synthetic checks passed; no live provider calls.`);
