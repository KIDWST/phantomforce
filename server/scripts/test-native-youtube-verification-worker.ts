import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withGoogleProjectGate, type GoogleProjectGate } from "../src/connectors/google-grant-lifecycle-gate.js";
import { googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { GOOGLE_OAUTH_TOKEN_ENDPOINT, type GoogleOAuthClientConfiguration } from "../src/connectors/google-oauth-client.js";
import { assertNativeYouTubeRefreshProof, type NativeYouTubeRefreshSource } from "../src/connectors/native-youtube-refresh.js";
import { YOUTUBE_ENDPOINTS, YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE, NativeYouTubeError } from "../src/connectors/native-youtube-transport.js";
import { issueNativeYouTubeVerificationClaim, inspectNativeYouTubeVerificationClaim, closeNativeYouTubeVerificationClaim,
  assertNativeYouTubeVerificationProof, verifyNativeYouTubeVerificationWork, runNativeYouTubeVerificationBatch, NativeYouTubeVerificationError,
  type NativeYouTubeVerificationScope, type NativeYouTubeVerificationClaim, type NativeYouTubeVerificationExpected,
  type NativeYouTubeVerificationResult, type NativeYouTubeVerificationCoordinator } from "../src/connectors/native-youtube-verification-worker.js";

// Synthetic native grants/transport only. Real OS project gates use one owned
// temporary root; no auth database, provider, account or production path.
const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-verification-")), NOW = Date.parse("2026-11-29T20:00:00Z"), CHANNEL = "UCabcdefghijklmnopqrstuv",
  TOKEN = "fixture-refresh-private", ACCESS = "fixture-new-access-private", OLD = "fixture-old-access-private", SECRET = "fixture-client-private";
let clock = NOW, checks = 0, sequence = 0;
const now = () => clock, scopes = ["openid", "email", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE];
const client: GoogleOAuthClientConfiguration = { key: "fixture-client", projectId: "fixture-project", clientId: "fixture.apps.googleusercontent.com", clientSecret: SECRET,
  redirectUri: "https://example.test/oauth/google", features: ["youtube-inbox", "youtube-analytics"] };
const binding: GoogleGrantBinding = { tenantId: "client-chicagoshots", resourceType: "youtube_channel", resourceId: CHANNEL,
  identity: { projectId: client.projectId, clientId: client.clientId, principal: { issuer: "https://accounts.google.com", subject: "fixture-principal" },
    authorizationContext: { kind: "youtube_channel", channelId: CHANNEL, authorizationId: "A".repeat(43) } } };
function scope(changes: Partial<NativeYouTubeVerificationScope> = {}): NativeYouTubeVerificationScope {
  return { projectId: client.projectId, gateRoot: temporary, jobId: String(++sequence).padStart(43, "J"), groupId: googleGrantRevokeGroupId(binding.identity), groupEpoch: 3,
    binding: structuredClone(binding), recordId: "R".repeat(43), authorizationAttemptVersion: 7, approverId: "fixture-owner", feature: "youtube-analytics",
    credentialRevision: 4, bindingRevision: 2, authorizationFence: { projectId: client.projectId, projectAuthEpoch: 6, registryRevision: 1 },
    resourceEpoch: "E".repeat(43), verificationDeadlineAt: NOW + 29 * 86400_000, issuedAt: clock, expiresAt: clock + 30_000, ...changes };
}
const source = (): NativeYouTubeRefreshSource => ({ identity: structuredClone(binding.identity), credentialRevision: 4, bindingRevision: 2, accessToken: OLD, refreshToken: TOKEN,
  expiresAt: new Date(NOW - 1_000).toISOString(), scopes: [...scopes], groupEpoch: 3, authorizationFence: { projectId: client.projectId, projectAuthEpoch: 6, registryRevision: 1 } });
async function claim(value = scope()) { return withGoogleProjectGate({ projectId: client.projectId, root: temporary }, async gate => issueNativeYouTubeVerificationClaim(gate, value, now)); }
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const safe = (error: unknown) => error instanceof Error && [TOKEN, ACCESS, OLD, SECRET, "fixture-provider-private"].every(value => !JSON.stringify({ message: error.message, stack: error.stack }).includes(value));
function denies(work: () => unknown) { assert.throws(work, error => error instanceof NativeYouTubeVerificationError && safe(error)); checks++; }
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => safe(error) && (!code || (error as { code?: string }).code === code)); checks++; }
type Handler = (url: URL, init?: RequestInit) => unknown | Response | Promise<unknown | Response>;
function base(url: URL) {
  if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) return { access_token: ACCESS, token_type: "Bearer", expires_in: 3600, scope: scopes.join(" ") };
  if (url.href === YOUTUBE_ENDPOINTS.userinfo) return { sub: "fixture-principal" };
  if (url.origin + url.pathname === YOUTUBE_ENDPOINTS.channels) return { items: [{ id: CHANNEL, snippet: { title: "Fixture channel", description: "Fixture description" } }] };
  throw new Error("Unexpected synthetic endpoint");
}
function transport(handler: Handler = base) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = (async (raw, init) => { const url = new URL(String(raw)); calls.push({ url: url.href, init }); const body = await handler(url, init);
    const response = body instanceof Response ? body : new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    Object.defineProperty(response, "url", { value: url.href }); return response; }) as typeof fetch;
  return { calls, options: { fetcher, now } };
}
function expected(job: NativeYouTubeVerificationClaim, result: NativeYouTubeVerificationResult): NativeYouTubeVerificationExpected {
  return { scope: structuredClone(inspectNativeYouTubeVerificationClaim(job, clock)), source: source(), tokens: result.tokens, credentialRevision: 5, channelProof: result.channelProof };
}
function accepts(result: NativeYouTubeVerificationResult, value: NativeYouTubeVerificationExpected) { assertNativeYouTubeVerificationProof(result.verificationProof, value, clock); checks++; }
try {
  const initialScope = scope(), first = await claim(initialScope), network = transport(), result = await verifyNativeYouTubeVerificationWork(first, source(), client, network.options), exp = expected(first, result);
  accepts(result, exp); accepts(result, exp);
  check(Reflect.ownKeys(first).length === 0 && JSON.stringify(first) === "{}" && Object.isFrozen(first), "Job capability exposes no identities or secrets");
  check(Reflect.ownKeys(result.verificationProof).length === 0 && JSON.stringify(result.verificationProof) === "{}" && Object.isFrozen(result.verificationProof), "Worker proof exposes no token/source metadata");
  check(network.calls.length === 3 && network.calls[0]!.url === GOOGLE_OAUTH_TOKEN_ENDPOINT && network.calls[1]!.url === YOUTUBE_ENDPOINTS.userinfo
    && new URL(network.calls[2]!.url).searchParams.get("mine") === "true", "Actual refresh + userinfo + mine are required");
  check(new URLSearchParams(String(network.calls[0]!.init!.body)).get("refresh_token") === TOKEN && network.calls.every(row => row.init!.redirect === "error" && row.init!.signal), "Only exact source refresh token and bounded fixed endpoints are used");
  check(result.channelProof.credentialRevision === 5 && result.channelProof.channelId === CHANNEL && !Object.hasOwn(result.tokens, "refreshToken"), "Proof binds predicted final revision and preserve-refresh intent");
  for (const fake of [{}, structuredClone(first), JSON.parse(JSON.stringify(first)), Object.create(first), new Proxy(first, {})]) denies(() => inspectNativeYouTubeVerificationClaim(fake, clock));
  for (const fake of [{}, structuredClone(result.verificationProof), JSON.parse(JSON.stringify(result.verificationProof)), Object.create(result.verificationProof)]) denies(() => assertNativeYouTubeVerificationProof(fake, exp, clock));
  for (const change of [
    (e: NativeYouTubeVerificationExpected) => { e.scope.recordId = "S".repeat(43); },
    (e: NativeYouTubeVerificationExpected) => { e.scope.jobId = "K".repeat(43); },
    (e: NativeYouTubeVerificationExpected) => { e.scope.approverId = "another-owner"; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.binding.tenantId = "hot-flash-docs"; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.resourceEpoch = "F".repeat(43); },
    (e: NativeYouTubeVerificationExpected) => { e.scope.groupEpoch++; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.feature = "youtube-inbox"; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.authorizationAttemptVersion++; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.credentialRevision++; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.bindingRevision++; },
    (e: NativeYouTubeVerificationExpected) => { e.scope.authorizationFence.projectAuthEpoch++; },
    (e: NativeYouTubeVerificationExpected) => { e.source.accessToken = "changed-before-access"; },
    (e: NativeYouTubeVerificationExpected) => { e.source.refreshToken = "changed-before-refresh"; },
    (e: NativeYouTubeVerificationExpected) => { e.source.expiresAt = new Date(NOW - 2000).toISOString(); },
    (e: NativeYouTubeVerificationExpected) => { e.source.scopes.reverse(); },
    (e: NativeYouTubeVerificationExpected) => { e.tokens = { ...e.tokens, refreshToken: null }; },
    (e: NativeYouTubeVerificationExpected) => { e.tokens = { ...e.tokens, refreshToken: TOKEN }; },
    (e: NativeYouTubeVerificationExpected) => { e.tokens = { ...e.tokens, accessToken: "changed-result-access" }; },
    (e: NativeYouTubeVerificationExpected) => { e.credentialRevision++; },
  ]) { const altered = { ...structuredClone({ ...exp, channelProof: undefined }), channelProof: result.channelProof } as NativeYouTubeVerificationExpected;
    change(altered); denies(() => assertNativeYouTubeVerificationProof(result.verificationProof, altered, clock)); }
  denies(() => assertNativeYouTubeVerificationProof(result.verificationProof, { ...exp, channelProof: structuredClone(result.channelProof) }, clock));
  assert.throws(() => assertNativeYouTubeRefreshProof(result.verificationProof, { actorId: "fixture-owner", sessionId: "fixture-login-session-1234", tenantId: binding.tenantId,
    authorizationAttemptVersion: 7, connectionRecordId: "R".repeat(43), feature: "youtube-analytics", source: source(), tokens: result.tokens, credentialRevision: 5, channelProof: result.channelProof }, clock), NativeYouTubeError); checks++;
  let deadGate: GoogleProjectGate | undefined; await withGoogleProjectGate({ projectId: client.projectId, root: temporary }, async gate => { deadGate = gate; });
  denies(() => issueNativeYouTubeVerificationClaim(deadGate!, scope(), now)); denies(() => issueNativeYouTubeVerificationClaim({} as GoogleProjectGate, scope(), now));
  await withGoogleProjectGate({ projectId: client.projectId, root: temporary }, async gate => {
    for (const changed of [{ gateRoot: join(temporary, "other") }, { projectId: "wrong-project" }, { groupId: "ggr_" + "0".repeat(64) }, { expiresAt: clock + 60_001 }, { verificationDeadlineAt: clock }])
      denies(() => issueNativeYouTubeVerificationClaim(gate, scope(changed), now));
  });
  initialScope.approverId = "mutated-issuer"; check(inspectNativeYouTubeVerificationClaim(first, clock).approverId === "fixture-owner", "Issuer caller mutation cannot relabel the job");
  closeNativeYouTubeVerificationClaim(first); denies(() => assertNativeYouTubeVerificationProof(result.verificationProof, exp, clock));
  const rollback = await claim(); clock++; inspectNativeYouTubeVerificationClaim(rollback, clock); clock--; denies(() => inspectNativeYouTubeVerificationClaim(rollback, clock)); closeNativeYouTubeVerificationClaim(rollback);
  const short = await claim(scope({ expiresAt: clock + 8 })); await delay(15); denies(() => inspectNativeYouTubeVerificationClaim(short, clock));
  const expiring = await claim(); const expires = inspectNativeYouTubeVerificationClaim(expiring, clock).expiresAt; denies(() => inspectNativeYouTubeVerificationClaim(expiring, expires));
  denies(() => inspectNativeYouTubeVerificationClaim(expiring, clock));

  const mutableClaim = await claim(), mutableSource = source(), mutableClient = structuredClone(client); let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), mutableTransport = transport(async url => { if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) await held; return base(url); });
  const work = verifyNativeYouTubeVerificationWork(mutableClaim, mutableSource, mutableClient, mutableTransport.options);
  mutableSource.accessToken = "mutated-source"; mutableSource.identity.principal.subject = "mutated-subject"; mutableSource.scopes.length = 0; mutableClient.clientId = "wrong.apps.googleusercontent.com";
  release(); const unchanged = await work; accepts(unchanged, expected(mutableClaim, unchanged)); closeNativeYouTubeVerificationClaim(mutableClaim);
  for (const [handler, code] of [
    [(url: URL) => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? new Response(JSON.stringify({ error: "invalid_grant", error_description: "fixture-provider-private" }), { status: 400 }) : base(url), "YOUTUBE_AUTHENTICATION_REQUIRED"],
    [(url: URL) => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? { ...base(url) as object, scope: "openid email " + YOUTUBE_READONLY_SCOPE } : base(url), "YOUTUBE_SCOPE_REQUIRED"],
    [(url: URL) => url.href === YOUTUBE_ENDPOINTS.userinfo ? { sub: "another-subject" } : base(url), "YOUTUBE_PRINCIPAL_MISMATCH"],
    [(url: URL) => url.origin + url.pathname === YOUTUBE_ENDPOINTS.channels ? { items: [] } : base(url), "YOUTUBE_CHANNEL_MISMATCH"],
    [() => { throw new Error("fixture-provider-private " + TOKEN); }, "YOUTUBE_UNAVAILABLE"],
  ] as const) { const job = await claim(); await rejects(verifyNativeYouTubeVerificationWork(job, source(), client, transport(handler).options), code); closeNativeYouTubeVerificationClaim(job); }
  const noRefresh = await claim(), missing = source(); missing.refreshToken = ""; const noRefreshTransport = transport();
  await rejects(verifyNativeYouTubeVerificationWork(noRefresh, missing, client, noRefreshTransport.options), "YOUTUBE_AUTHENTICATION_REQUIRED"); check(noRefreshTransport.calls.length === 0, "No borrowed substitute token is used"); closeNativeYouTubeVerificationClaim(noRefresh);
  const hung = await claim(); const hanging = transport(async () => new Promise<never>(() => undefined));
  await rejects(verifyNativeYouTubeVerificationWork(hung, source(), client, { ...hanging.options, totalTimeoutMs: 15 }), "YOUTUBE_TIMEOUT"); closeNativeYouTubeVerificationClaim(hung);
  let cancelled = false; const late = await claim(), lateTransport = transport(async () => { await delay(30); return new Response(new ReadableStream({ cancel() { cancelled = true; } })); });
  await rejects(verifyNativeYouTubeVerificationWork(late, source(), client, { ...lateTransport.options, totalTimeoutMs: 10 }), "YOUTUBE_TIMEOUT"); await delay(40);
  check(cancelled, "Late transport response after abort has its body cancelled"); closeNativeYouTubeVerificationClaim(late);

  let approverValid = true, rejectDuringRefresh = false, staleDuringRefresh = false, loaded = 0, accepted = 0, failed: string[] = [], activeJob: NativeYouTubeVerificationClaim | null = null, currentCredential = 4;
  const coordinator: NativeYouTubeVerificationCoordinator = {
    async claimYouTubeVerification() { activeJob = await claim(scope({ credentialRevision: currentCredential })); return { claim: activeJob, waiting: 0, unavailable: 0 }; },
    async loadYouTubeVerificationWork(job) { const captured = inspectNativeYouTubeVerificationClaim(job, clock); loaded++; if (captured.credentialRevision !== currentCredential) throw new Error("stale"); return { ...source(), credentialRevision: currentCredential }; },
    async acceptYouTubeVerification(job, verified) { const captured = inspectNativeYouTubeVerificationClaim(job, clock);
      assertNativeYouTubeVerificationProof(verified.verificationProof, { scope: captured, source: { ...source(), credentialRevision: currentCredential }, tokens: verified.tokens, credentialRevision: currentCredential + 1, channelProof: verified.channelProof }, clock);
      if (!approverValid || captured.credentialRevision !== currentCredential) throw new Error("stale current authority"); accepted++; currentCredential++;
      return { accepted: true, credentialRevision: currentCredential, bindingRevision: captured.bindingRevision, lastVerifiedAt: clock, verificationDeadlineAt: clock + 29 * 86400_000, profileUpdated: true }; },
    async failYouTubeVerification(job, failure) { inspectNativeYouTubeVerificationClaim(job, clock); failed.push(failure.reason); },
  };
  const workerNetwork = transport(url => { if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) { if (rejectDuringRefresh) approverValid = false; if (staleDuringRefresh) currentCredential++; } return base(url); });
  const workerOptions = { coordinator, clientFor: () => client, now, providerOptions: workerNetwork.options,
    loadApprover: async (id: string, tenant: string) => approverValid ? { userId: id, tenantId: tenant, role: "owner" as const } : undefined };
  let report = await runNativeYouTubeVerificationBatch(workerOptions); check(report.verified === 1 && accepted === 1 && loaded === 1, "One published job verifies and accepts exact source");
  denies(() => inspectNativeYouTubeVerificationClaim(activeJob, clock));
  approverValid = false; report = await runNativeYouTubeVerificationBatch(workerOptions); check(report.paused === 1 && loaded === 1 && failed.at(-1) === "approver_changed", "Revoked approver prevents token loading/provider access");
  approverValid = true; rejectDuringRefresh = true; report = await runNativeYouTubeVerificationBatch(workerOptions); check(report.paused === 1 && accepted === 1 && failed.at(-1) === "approver_changed", "Role revoked during network cannot accept returned evidence");
  rejectDuringRefresh = false; approverValid = true; staleDuringRefresh = true; report = await runNativeYouTubeVerificationBatch(workerOptions); check(report.verified === 0 && accepted === 1 && failed.at(-1) === "transient", "Concurrent reconnect/credential revision change rejects old source proof"); staleDuringRefresh = false;
  const beforeDisabled = [loaded, workerNetwork.calls.length]; report = await runNativeYouTubeVerificationBatch({ ...workerOptions, allowVerification: false });
  check(report.paused === 1 && JSON.stringify([loaded, workerNetwork.calls.length]) === JSON.stringify(beforeDisabled), "Disabled configuration still admits local deadline work but no token/provider read or renewal");
  const permanent = transport(url => url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT ? new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }) : base(url));
  report = await runNativeYouTubeVerificationBatch({ ...workerOptions, providerOptions: permanent.options }); check(report.paused === 1 && failed.at(-1) === "permanent", "Permanent invalid refresh is distinguished from transient transport failure");
  const deletedChannel = transport(url => url.origin + url.pathname === YOUTUBE_ENDPOINTS.channels ? new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 }) : base(url));
  report = await runNativeYouTubeVerificationBatch({ ...workerOptions, providerOptions: deletedChannel.options }); check(report.paused === 1 && failed.at(-1) === "permanent", "A missing channel response disables stale access rather than treating it as an ordinary network retry");
  const wrongApprover = await runNativeYouTubeVerificationBatch({ ...workerOptions, loadApprover: async id => ({ userId: id, tenantId: "other-workspace", role: "owner" }) });
  check(wrongApprover.paused === 1 && failed.at(-1) === "approver_changed", "A stable manager from another workspace cannot authorize this job");
  const unlinkNetwork = transport(url => { if (url.href === GOOGLE_OAUTH_TOKEN_ENDPOINT) closeNativeYouTubeVerificationClaim(activeJob); return base(url); });
  report = await runNativeYouTubeVerificationBatch({ ...workerOptions, providerOptions: unlinkNetwork.options }); check(report.verified === 0 && accepted === 1, "Unlink closes stale work before evidence can be accepted");
  report = await runNativeYouTubeVerificationBatch(workerOptions); check(report.verified === 1 && accepted === 2, "A fresh retry job can progress after stale/revoked jobs");
  const uncertain = { ...coordinator, async acceptYouTubeVerification() { return undefined; } };
  report = await runNativeYouTubeVerificationBatch({ ...workerOptions, coordinator: uncertain }); check(report.verified === 0, "An unknown acceptance result cannot report a verified renewal");
  let lateClaim: NativeYouTubeVerificationClaim | null = null;
  const lateCoordinator = { ...coordinator, async claimYouTubeVerification() { await delay(30); lateClaim = await claim(); return { claim: lateClaim, waiting: 0, unavailable: 0 }; } };
  const boundedStarted = performance.now(); report = await runNativeYouTubeVerificationBatch({ ...workerOptions, coordinator: lateCoordinator, budgetMs: 10 });
  check(report.verified === 0 && performance.now() - boundedStarted < 200, "An ignoring/hung coordinator cannot hold the worker beyond its bounded budget"); await delay(40); denies(() => inspectNativeYouTubeVerificationClaim(lateClaim, clock));
  console.log(`Native YouTube verification worker: ${checks} synthetic checks passed; no provider/database/account calls.`);
} finally { await rm(temporary, { recursive: true, force: true }); }
