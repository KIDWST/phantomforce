/** Real Fastify -> current synthetic DB authority -> real encrypted custody.
 * No real .env file, provider, account, session or credential is read or changed. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createLegacySocialAuthority, type LegacySocialCurrentLogin } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialOperation, type LegacySocialOperation } from "../src/connectors/legacy-social-operation.js";
import { registerLegacySocialRoutes } from "../src/connectors/legacy-social-routes.js";
import { createLegacySocialService } from "../src/connectors/legacy-social-service.js";
import { createSocialOAuthStart, completeSocialOAuthCallback, getLegacySocialApplicationSnapshot } from "../src/connectors/social-analytics-connector.js";
import { getStoredSocialConnection } from "../src/connectors/social-connection-store.js";
import { legacySocialFixture } from "./legacy-social-fixture.js";

const root = await mkdtemp(join(tmpdir(), "pf-social-http-boundaries-"));
const env = {
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ENV_FILE: join(root, "unused-private-config"),
  PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "old-social"), PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR: join(root, "history"),
  SOCIAL_OAUTH_REDIRECT_URI: "https://app.phantomforce.online/app/social-callback.html",
  TIKTOK_CLIENT_KEY: "synthetic-app-current", TIKTOK_CLIENT_SECRET: "synthetic-client-secret-current",
  TIKTOK_OAUTH_REDIRECT_URI: "", SOCIAL_CONNECT_V2: "true", SOCIAL_CONNECT_V2_DISABLED: "",
  GOOGLE_OAUTH_CLIENT_ID: "", GOOGLE_OAUTH_CLIENT_SECRET: "", YOUTUBE_OAUTH_CLIENT_ID: "", YOUTUBE_OAUTH_CLIENT_SECRET: "",
  META_APP_ID: "", META_APP_SECRET: "", X_CLIENT_ID: "", X_CLIENT_SECRET: "",
  LINKEDIN_CLIENT_ID: "", LINKEDIN_CLIENT_SECRET: "", PINTEREST_CLIENT_ID: "", PINTEREST_CLIENT_SECRET: "",
};
const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
Object.assign(process.env, env);
const originalNow = Date.now;
let at = originalNow(), checks = 0, calls = 0, databaseReads = 0;
Date.now = () => at;
const tenantA = "hot-flash-docs", tenantB = "gridiron-queens";
const sessionA = "fixture-exact-current-login-a", sessionB = "fixture-exact-current-login-b";
const sessionC = "fixture-same-user-second-login-c";
const userA = "synthetic-manager-a", userB = "synthetic-manager-b";
const secret = "synthetic-provider-secret-never-return";
const accessToken = "synthetic-display-access-never-return", refreshToken = "synthetic-display-refresh-never-return";
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (actual: unknown, expected: unknown, message = "") => { assert.deepEqual(actual, expected, message); checks++; };
const database = new Map<string, LegacySocialCurrentLogin>([
  [sessionA, { id: sessionA, userId: userA, expiresAt: new Date(at + 3600_000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: tenantA, role: "owner" }] }],
  [sessionB, { id: sessionB, userId: userB, expiresAt: new Date(at + 3600_000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: tenantB, role: "admin" }] }],
  [sessionC, { id: sessionC, userId: userA, expiresAt: new Date(at + 3600_000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: tenantA, role: "owner" }] }],
]);
const staleSession = (session: string): AccessSession => {
  const first = session !== sessionB;
  return { id: "db:" + session, authSessionId: session, userId: first ? userA : userB, label: "Synthetic manager", role: "client", canManageAccess: false,
    memberships: [{ orgId: first ? tenantA : tenantB, orgName: "Synthetic workspace", role: first ? "owner" : "admin" }] };
};
let expireDuringFinalAuthority = false, finalAuthorityExpired = false, denyDuringFinalAuthority = false, finalAuthorityDenied = false;
const authority = createLegacySocialAuthority({ now: () => at, loadLogin: async id => {
  databaseReads++;
  if (expireDuringFinalAuthority && existsSync(join(root, "private-social", "social-connections.v2.json.pending"))) {
    expireDuringFinalAuthority = false; await Promise.resolve(); at += 1500; finalAuthorityExpired = true;
  }
  if (denyDuringFinalAuthority && existsSync(join(root, "private-social", "social-connections.v2.json.pending"))) {
    denyDuringFinalAuthority = false; await Promise.resolve(); database.get(sessionA)!.memberships[0].role = "member"; finalAuthorityDenied = true;
  }
  return structuredClone(database.get(id) || null);
} });
const fixture = await legacySocialFixture({ root, now: () => at, application: getLegacySocialApplicationSnapshot });
let provider: typeof fetch = async () => { throw Error("Unexpected synthetic provider operation"); };
const fetcher: typeof fetch = async (input, init) => { calls++; return provider(input, init); };
const service = createLegacySocialService({ authority, fetcher });
const app = Fastify({ logger: false });
let beforeSend: (() => Promise<void> | void) | null = null;
app.addHook("onSend", async (_request, _reply, payload) => { const action = beforeSend; beforeSend = null; await action?.(); return payload; });
registerLegacySocialRoutes(app, { service, authorize: (request, reply) => {
  const selected = request.headers["x-fixture-login"];
  if (selected === "synthetic-legacy-api-key") return { id: "legacy-owner", label: "Synthetic API key", role: "admin", canManageAccess: true };
  if (selected !== sessionA && selected !== sessionB && selected !== sessionC) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED" }); return undefined; }
  return staleSession(selected);
} });
const base = "/phantom-ai/ops/social-oauth", analytics = "/phantom-ai/ops/social-analytics";
type Attempt = { attemptId: string; attemptVersion: 1; state: string };
const requestId = () => randomBytes(32).toString("base64url");
const startBody = (tenant = tenantA) => { const current = getStoredSocialConnection("tiktok", tenant); return { platform: "tiktok", requestId: requestId(), ...(current ? { intent: "reconnect", connectionId: current.incarnation, expectedRevision: current.revision } : { intent: "add" }) }; };
const syncBody = () => { const current = getStoredSocialConnection("tiktok", tenantA); assert.ok(current); return { platform: "tiktok", connectionId: current.incarnation, expectedRevision: current.revision }; };
const previousAttempts = new Map<string, Attempt>();
async function http(path: string, body?: object, session = sessionA, tenant = tenantA, extra: Record<string, string> = {}) {
  const response = await app.inject({ method: body === undefined ? "GET" : "POST", url: path, headers: {
    "x-fixture-login": session, "x-phantomforce-business": tenant, origin: "https://app.phantomforce.online", ...extra,
  }, ...(body === undefined ? {} : { payload: body }) });
  check(![secret, accessToken, refreshToken, env.TIKTOK_CLIENT_SECRET].some(value => response.body.includes(value)), "HTTP never returns provider credentials or raw provider errors");
  return response;
}
async function start(session = sessionA, tenant = tenantA): Promise<Attempt> {
  const key = session + "|" + tenant, previous = previousAttempts.get(key);
  if (previous) { const cancelled = await http(base + "/attempts/" + previous.attemptId + "/cancel", { attemptVersion: 1 }, session, tenant); equal(cancelled.statusCode, 200, "A new test authorization explicitly retires only its owned prior attempt"); }
  const fields = startBody(tenant), response = await http(base + "/start", fields, session, tenant);
  equal(response.statusCode, 200, "Actual authenticated start succeeds");
  const oauth = response.json().oauth;
  check(oauth.attemptVersion === 1 && /^[A-Za-z0-9_-]{43}$/u.test(oauth.attemptId) && new URL(oauth.authorizationUrl).searchParams.get("state") === oauth.state, "Actual one-use attempt is bound to the OAuth URL");
  check(/^[A-Za-z0-9_-]{43}$/u.test(oauth.connectionId) && oauth.intent === fields.intent, "Actual OAuth receipt retains the explicit account target/intent");
  const attempt = { attemptId: oauth.attemptId, attemptVersion: oauth.attemptVersion, state: oauth.state }; previousAttempts.set(key, attempt); return attempt;
}
const complete = (attempt: Attempt, session = sessionA, tenant = tenantA) => http(base + "/complete", { ...attempt, code: "synthetic-authorization-code" }, session, tenant);
function tiktok(input: { token?: object; user?: object; profileError?: string; afterToken?: () => void; afterProfile?: () => Promise<void> | void } = {}): typeof fetch {
  return async (raw, init) => {
    const url = new URL(String(raw)); equal(url.origin, "https://open.tiktokapis.com"); equal(init?.redirect, "error");
    if (url.pathname === "/v2/oauth/token/") {
      equal(new URLSearchParams(String(init?.body)).get("client_key"), process.env.TIKTOK_CLIENT_KEY);
      input.afterToken?.();
      return Response.json({ access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", open_id: "synthetic-open-id-a", expires_in: 7200, refresh_expires_in: 15_552_000, scope: "user.info.basic,user.info.stats,video.list", ...input.token });
    }
    equal(new Headers(init?.headers).get("authorization"), "Bearer " + accessToken);
    if (url.pathname === "/v2/user/info/") {
      check(!url.searchParams.get("fields")?.includes("username"), "No username field without actual user.info.profile scope");
      await input.afterProfile?.();
      return Response.json({ data: { user: { open_id: "synthetic-open-id-a", display_name: "Synthetic account", ...input.user } }, error: { code: input.profileError || "ok" } });
    }
    throw Error("Unexpected synthetic endpoint");
  };
}
try {
  await app.ready();
  const callback = await app.inject({ method: "GET", url: base + "/callback?code=" + secret + "&state=" + secret });
  equal(callback.statusCode, 200); equal(calls, 0); equal(databaseReads, 0, "Unauthenticated callback does no account lookup or exchange");
  check(!callback.body.includes(secret), "Callback relay does not reflect query values");
  equal(callback.headers["referrer-policy"], "no-referrer"); equal(callback.headers["cache-control"], "private, no-store");
  check(String(callback.headers["content-security-policy"]).includes("frame-ancestors 'none'"), "Callback denies embedding and external assets");
  equal((await app.inject({ method: "GET", url: analytics + "/status", headers: { "x-phantomforce-business": tenantA } })).statusCode, 401);
  equal((await http(analytics + "/status", undefined, "synthetic-legacy-api-key")).statusCode, 403, "Legacy API-key access is not a current database login");
  equal((await http(base + "/start", { ...startBody(), tenant_id: tenantB })).statusCode >= 400, true, "Body tenant cannot override the selected workspace");
  for (const extra of [{ origin: "https://attacker.invalid" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[]) equal((await http(base + "/start", startBody(), sessionA, tenantA, extra)).statusCode, 403);
  for (const platform of ["youtube", "facebook", "instagram"]) { const denied = await http(base + "/start", { ...startBody(), platform }); equal(denied.statusCode, 400); equal(denied.json().code, "SOCIAL_INPUT"); }
  equal(calls, 0, "Denied starts never call providers");
  database.get(sessionA)!.memberships[0].role = "member"; equal((await http(base + "/start", startBody())).statusCode, 403);
  database.get(sessionA)!.memberships = []; equal((await http(analytics + "/status")).statusCode, 403, "Stale login membership cannot expose a workspace");
  database.get(sessionA)!.memberships = [{ orgId: tenantA, role: "owner" }];
  beforeSend = () => { database.get(sessionA)!.memberships[0].role = "member"; };
  equal((await http(analytics + "/status")).statusCode, 403, "Actual route onSend reload catches late management downgrade");
  database.get(sessionA)!.memberships[0].role = "owner";
  const a = await start(), b = await start(sessionB, tenantB), beforeWrong = calls;
  check((await complete(a, sessionC)).statusCode >= 400, "A second current session for the same manager cannot borrow the original OAuth attempt");
  equal((await http(base + "/attempts/" + a.attemptId + "?attemptVersion=1")).json().attempt.phase, "pending");
  database.get(sessionA)!.userId = userB;
  equal((await http(analytics + "/status")).statusCode, 403, "The current DB session must still belong to the exact authenticated actor");
  database.get(sessionA)!.userId = userA;
  database.get(sessionA)!.revokedAt = new Date(at);
  equal((await http(analytics + "/status")).statusCode, 403, "Revoked current sessions cannot read saved account metadata");
  database.get(sessionA)!.revokedAt = null;
  check((await complete({ ...a, state: b.state })).statusCode >= 400, "Another attempt's state cannot be consumed by this attempt ID");
  equal(calls, beforeWrong); equal((await http(base + "/attempts/" + b.attemptId + "?attemptVersion=1", undefined, sessionB, tenantB)).json().attempt.phase, "pending", "Foreign workspace attempt is unchanged");
  equal((await http(base + "/attempts/" + b.attemptId + "?attemptVersion=1")).statusCode >= 400, true, "Foreign attempt cannot be inspected");
  await fixture.connect("tiktok", { provider: "TikTok Display API", accessToken: "synthetic-old-access", accountId: "synthetic-open-id-a", expiresAt: new Date(at + 3600_000).toISOString(), scopes: ["user.info.basic"] }, tenantA);
  const old = getStoredSocialConnection("tiktok", tenantA)!;
  let attempt = await start(); const prior = calls; process.env.TIKTOK_CLIENT_SECRET = "synthetic-rotated-app-secret";
  check((await complete(attempt)).statusCode >= 400, "Configuration change before exchange denies it"); equal(calls, prior); equal(getStoredSocialConnection("tiktok", tenantA)!.revision, old.revision);
  process.env.TIKTOK_CLIENT_SECRET = env.TIKTOK_CLIENT_SECRET;
  attempt = await start(); provider = tiktok({ afterToken: () => { process.env.TIKTOK_CLIENT_SECRET = "synthetic-rotated-in-flight"; } });
  const priorDuring = calls; check((await complete(attempt)).statusCode >= 400, "Configuration change during exchange denies installation"); equal(calls, priorDuring + 1); equal(getStoredSocialConnection("tiktok", tenantA)!.accessToken, old.accessToken, "Old grant survives a failed changed-app reconnect");
  process.env.TIKTOK_CLIENT_SECRET = env.TIKTOK_CLIENT_SECRET;
  // Actual responses are returned but never handed to the JSON transport when
  // authority/configuration changes after headers. Their bodies must be closed.
  for (const loss of ["role", "application"]) {
    attempt = await start(); let cancelled = 0;
    provider = async () => {
      if (loss === "role") database.get(sessionA)!.memberships[0].role = "member";
      else process.env.TIKTOK_CLIENT_SECRET = "synthetic-response-header-config-drift";
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode('{"access_token":"synthetic-held-private-token"}')); },
        cancel() { cancelled++; },
      }), { headers: { "content-type": "application/json" } });
    };
    check((await complete(attempt)).statusCode >= 400 && cancelled === 1, "Actual held token body is cancelled after " + loss + " changes after response headers");
    database.get(sessionA)!.memberships[0].role = "owner"; process.env.TIKTOK_CLIENT_SECRET = env.TIKTOK_CLIENT_SECRET;
    equal(getStoredSocialConnection("tiktok", tenantA)!.revision, old.revision, "Denied held response preserves the old grant");
  }
  for (const mode of [
    { token: { open_id: "different-token-account" } }, { user: { open_id: "different-profile-account" } },
    { token: { token_type: "Page" } }, { token: { scope: "video.list" } },
    { profileError: "scope_not_authorized" },
    { token: { expires_in: 0 } }, { token: { expires_in: "7200" } },
    { token: { refresh_expires_in: null } },
  ]) {
    attempt = await start(); provider = tiktok(mode); check((await complete(attempt)).statusCode >= 400, "Wrong token purpose, identity, scope or unverified expiry cannot replace the old grant");
    equal(getStoredSocialConnection("tiktok", tenantA)!.revision, old.revision);
  }
  attempt = await start(); provider = async () => Response.json({ error: secret, access_token: secret }, { status: 400 });
  check((await complete(attempt)).statusCode >= 400, "Raw provider failure is sanitized");
  attempt = await start(); provider = tiktok({ afterToken: () => { database.get(sessionA)!.memberships[0].role = "member"; } });
  equal((await complete(attempt)).statusCode, 403, "Current role loss during token exchange prevents the profile step and installation");
  equal(getStoredSocialConnection("tiktok", tenantA)!.revision, old.revision);
  database.get(sessionA)!.memberships[0].role = "owner";
  attempt = await start(); provider = tiktok({ afterProfile: () => { denyDuringFinalAuthority = true; } });
  equal((await complete(attempt)).statusCode, 403, "Role loss during actual final post-fsync DB admission prevents publication");
  check(finalAuthorityDenied && getStoredSocialConnection("tiktok", tenantA)!.revision === old.revision && !existsSync(fixture.roots.store + ".pending"), "The old grant and only owned pending cleanup survive final authority loss");
  database.get(sessionA)!.memberships[0].role = "owner";
  attempt = await start(); const beforeExpiry = at; provider = tiktok(); equal((await complete(attempt)).statusCode, 200);
  const installed = getStoredSocialConnection("tiktok", tenantA)!;
  equal(installed.accountId, "synthetic-open-id-a"); equal(installed.scopes, ["user.info.basic", "user.info.stats", "video.list"]);
  equal(Date.parse(installed.expiresAt!), beforeExpiry + 7200_000); equal(Date.parse(installed.refreshExpiresAt!), beforeExpiry + 15_552_000_000);
  const syncProvider = (account: unknown = "synthetic-open-id-a"): typeof fetch => async (raw, init) => {
    equal(new Headers(init?.headers).get("authorization"), "Bearer " + accessToken);
    const url = new URL(String(raw));
    if (url.pathname === "/v2/user/info/") return Response.json({ data: { user: { ...(account === undefined ? {} : { open_id: account }), follower_count: 4, video_count: 1 } }, error: { code: "ok" } });
    if (url.pathname === "/v2/video/list/") return Response.json({ data: { videos: [{ id: "synthetic-video", title: "Synthetic upload", create_time: Math.floor(at / 1000) - 60, view_count: 9, like_count: 0, comment_count: 2, share_count: 0 }] }, error: { code: "ok" } });
    throw Error("Unexpected synthetic sync endpoint");
  };
  provider = syncProvider("different-current-profile");
  check((await http(analytics + "/sync", syncBody())).statusCode >= 400, "Current sync rejects an actual different profile ID");
  provider = syncProvider(null);
  check((await http(analytics + "/sync", syncBody())).statusCode >= 400, "Current sync cannot substitute stored identity when the actual profile ID is missing");
  provider = syncProvider();
  const synced = await http(analytics + "/sync", syncBody()); equal(synced.statusCode, 200); equal(synced.json().analytics.likes, 0, "Explicit observed zero remains an actual zero");
  const historyPath = join(root, "history", createHash("sha256").update(tenantA).digest("hex") + ".json");
  const historyBeforeProviderErrors = await readFile(historyPath, "utf8");
  for (const payload of [
    { data: { videos: [] }, error: { code: "scope_not_authorized", message: secret } },
    { data: {}, error: { code: "ok" } },
    { data: { videos: null }, error: { code: "ok" } },
  ]) {
    const valid = syncProvider();
    provider = async (raw, init) => new URL(String(raw)).pathname === "/v2/video/list/" ? Response.json(payload) : valid(raw, init);
    check((await http(analytics + "/sync", syncBody())).statusCode >= 400, "Provider video error or missing actual videos array cannot become a successful empty snapshot");
    equal(await readFile(historyPath, "utf8"), historyBeforeProviderErrors, "Rejected provider video response leaves saved analytics history byte-for-byte unchanged");
  }
  let sourceResponseCancelled = 0;
  provider = async () => {
    await fixture.disconnect("tiktok", tenantA);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"data":{"user":{"open_id":"synthetic-open-id-a"}}}')); },
      cancel() { sourceResponseCancelled++; },
    }), { headers: { "content-type": "application/json" } });
  };
  check((await http(analytics + "/sync", syncBody())).statusCode >= 400 && sourceResponseCancelled === 1,
    "Actual source drift after provider headers closes the response instead of leaking an unclaimed body");
  await fixture.connect("tiktok", { provider: "TikTok Display API", accessToken, accountId: "synthetic-open-id-a", expiresAt: new Date(at + 3600_000).toISOString(), scopes: ["user.info.basic", "user.info.stats", "video.list"] }, tenantA);
  provider = syncProvider();
  beforeSend = async () => { await fixture.disconnect("tiktok", tenantA); };
  const unlinkedAtSend = await http(analytics + "/sync", syncBody());
  equal(unlinkedAtSend.statusCode, 409); check(!unlinkedAtSend.body.includes("synthetic-video"), "Actual HTTP onSend cannot return a held snapshot after source disconnect");
  await fixture.connect("tiktok", { provider: "TikTok Display API", accessToken, accountId: "synthetic-open-id-a", expiresAt: new Date(at + 3600_000).toISOString(), scopes: ["user.info.basic"] }, tenantA);
  const caller = { tenantId: tenantA, actorId: userA, sessionId: sessionA };
  await assert.rejects(createSocialOAuthStart("tiktok", tenantA, undefined as unknown as LegacySocialOperation, { intent: "add", requestId: requestId() })); checks++;
  const operation = createLegacySocialOperation(caller, authority); await operation.admit();
  await assert.rejects(createSocialOAuthStart("tiktok", tenantA, { ...operation }, { intent: "add", requestId: requestId() })); checks++;
  await assert.rejects(completeSocialOAuthCallback({ ...attempt, code: "synthetic" }, { ...operation }, fetcher)); checks++;
  const issued = await service.status(caller); assert.throws(() => service.prepareViewFence(caller, structuredClone(issued)), { code: "SOCIAL_AUTHORITY" }); checks++;
  const held = service.prepareViewFence(caller, issued); await held.authorize(); await fixture.disconnect("tiktok", tenantA); assert.throws(() => held.assertCurrent()); checks++;
  equal(getStoredSocialConnection("tiktok", tenantB), null, "All A changes leave B's account empty");
  const encrypted = await readFile(fixture.roots.store, "utf8"); check(!encrypted.includes(accessToken) && !encrypted.includes(refreshToken) && !encrypted.includes("synthetic-open-id-a"), "Actual store encrypts provider tokens and identities");
  // This expired-during-profile case must not receive a new lifetime at save.
  attempt = await start();
  let profileEntered = false, releaseProfile!: () => void;
  const profileHeld = new Promise<void>(resolve => { releaseProfile = resolve; });
  provider = tiktok({ token: { expires_in: 1 }, afterProfile: async () => { profileEntered = true; await profileHeld; } });
  const delayedProfile = complete(attempt);
  for (let i = 0; i < 100 && !profileEntered; i++) await new Promise(resolve => setTimeout(resolve, 5));
  check(profileEntered, "Actual complete route holds the post-token profile request");
  at += 1500; releaseProfile();
  check((await delayedProfile).statusCode >= 400 && getStoredSocialConnection("tiktok", tenantA) === null, "A token that expires during identity verification cannot be installed or have its TTL restarted");
  attempt = await start();
  provider = tiktok({ token: { expires_in: 1 }, afterProfile: () => { expireDuringFinalAuthority = true; } });
  check((await complete(attempt)).statusCode >= 400 && finalAuthorityExpired && getStoredSocialConnection("tiktok", tenantA) === null,
    "Expiry during the actual post-fsync final DB authority await cannot publish an expired credential");
  check(!existsSync(fixture.roots.store + ".pending"), "Failed expired publication removes its owned encrypted pending file");
  console.log(JSON.stringify({ ok: true, suite: "legacy-social-http-boundaries", checks, actualFastify: true, actualEncryptedService: true, syntheticDatabaseAndProviderOnly: true }));
} finally {
  await app.close(); fixture.close(); Date.now = originalNow;
  for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await rm(root, { recursive: true, force: true });
}
