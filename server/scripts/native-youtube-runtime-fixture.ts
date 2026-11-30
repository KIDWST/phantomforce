/** Actual private stores/state/PKCE/OIDC/refresh/channel proofs over a bounded
 * synthetic transport. Never imports credentials or contacts a live account. */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { AccessSession } from "../src/access/session.js";
import { createNativeYouTubeRuntime, type NativeYouTubeRequestContext } from "../src/connectors/native-youtube-runtime.js";
import { createNativeYouTubeSlotStore } from "../src/connectors/native-youtube-store.js";
import { GOOGLE_OIDC_JWKS_URL } from "../src/connectors/google-oidc.js";
import { GOOGLE_OAUTH_TOKEN_ENDPOINT } from "../src/connectors/google-oauth-client.js";
import { NATIVE_YOUTUBE_DAILY_METRICS } from "../src/connectors/native-youtube-analytics.js";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 }), jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: "native-youtube-runtime-fixture", alg: "RS256", use: "sig" };
export const fixtureYouTubeClient = { key: "fixture-native-youtube", projectId: "fixture-native-youtube-project", clientId: "fixture-native-youtube.apps.googleusercontent.com", clientSecret: "synthetic-youtube-client-secret-only",
  redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["youtube-analytics"] as ["youtube-analytics"] };
type Account = { subject: string; channelId: string; nonce: string; clientId: string; scopes: string; accessToken: string; refreshToken: string; omitRefresh: boolean; refreshed: boolean };
export async function nativeYouTubeRuntimeFixture(input: { inboxOnly?: boolean; features?: Array<"gmail-inbox" | "youtube-inbox" | "youtube-analytics"> } = {}) {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-native-youtube-runtime-"));
  let clock = Date.parse("2026-11-29T20:00:00Z"), login = true, role: "owner" | "admin" | "member" = "owner", stableRole: "owner" | "admin" | "member" | null = "owner", index = 0, refreshDrift = false, partial = false;
  let beforeFetch: ((url: string) => void | Promise<void>) | null = null, categoryHook: (() => void | Promise<void>) | null = null;
  const ctx: NativeYouTubeRequestContext = { tenantId: "client-chicagoshots", userId: "fixture-youtube-owner", authSessionId: "fixture-youtube-owner-session-123456" };
  const memberCtx: NativeYouTubeRequestContext = { ...ctx, userId: "fixture-youtube-member", authSessionId: "fixture-youtube-member-session-123456" };
  const client = { ...fixtureYouTubeClient, features: input.features ? [...input.features] : input.inboxOnly ? ["youtube-inbox" as const] : [...fixtureYouTubeClient.features] };
  const loadCurrentSession = async (sessionId: string): Promise<AccessSession | undefined> => {
    if (sessionId !== ctx.authSessionId && sessionId !== memberCtx.authSessionId || sessionId === ctx.authSessionId && !login) return undefined;
    const userId = sessionId === ctx.authSessionId ? ctx.userId : memberCtx.userId;
    return { id: "db:" + sessionId, authSessionId: sessionId, userId, label: "Synthetic YouTube fixture", role: "client", canManageAccess: false,
      businessTenantId: ctx.tenantId, orgId: ctx.tenantId, memberships: [ctx.tenantId, "hot-flash-docs", "gridiron-queens"].map(orgId => ({ orgId, orgName: orgId, role: userId === ctx.userId ? role : "member" })) } as AccessSession;
  };
  const loadCurrentApprover = async (userId: string, tenantId: string) => userId === ctx.userId && [ctx.tenantId, "hot-flash-docs", "gridiron-queens"].includes(tenantId) && (stableRole === "owner" || stableRole === "admin") ? Object.freeze({ userId, tenantId, role: stableRole }) : undefined;
  const calls: Array<{ url: string; method: string; grantType?: string }> = [], codes = new Map<string, Account>(), access = new Map<string, Account>(), refresh = new Map<string, Account>(), invalidRefreshChannels = new Set<string>(), missingCommentChannels = new Set<string>(), missingChannels = new Set<string>();
  const json = (url: string, value: unknown, status = 200) => { const response = new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); Object.defineProperty(response, "url", { value: url }); return response; };
  function jwt(account: Account) { const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url"), body = Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: account.clientId, sub: account.subject, nonce: account.nonce, iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 3600 })).toString("base64url"), value = head + "." + body; return value + "." + sign("RSA-SHA256", Buffer.from(value), pair.privateKey).toString("base64url"); }
  const fetcher: typeof fetch = async (raw, init) => {
    const url = String(raw); if (beforeFetch) await beforeFetch(url); if (init?.signal?.aborted) throw new Error("Synthetic cancelled request");
    const body = new URLSearchParams(String(init?.body || "")); calls.push({ url, method: init?.method || "GET", ...(url === GOOGLE_OAUTH_TOKEN_ENDPOINT ? { grantType: body.get("grant_type") || "" } : {}) });
    if (url === GOOGLE_OIDC_JWKS_URL) return json(url, { keys: [jwk] });
    if (url === GOOGLE_OAUTH_TOKEN_ENDPOINT) {
      if (body.get("grant_type") === "refresh_token") { const previous = refresh.get(body.get("refresh_token") || ""); if (!previous || invalidRefreshChannels.has(previous.channelId)) return json(url, { error: "invalid_grant" }, 400);
        const current = { ...previous, refreshed: true, ...(refreshDrift ? { channelId: "UC" + "z".repeat(22) } : {}), accessToken: previous.accessToken + "_refreshed" }; access.set(current.accessToken, current);
        return json(url, { access_token: current.accessToken, token_type: "Bearer", expires_in: 3600, scope: current.scopes }); }
      const account = codes.get(body.get("code") || ""); if (!account) return json(url, { error: "invalid_grant" }, 400);
      return json(url, { access_token: account.accessToken, ...(account.omitRefresh ? {} : { refresh_token: account.refreshToken }), token_type: "Bearer", expires_in: 3600, scope: account.scopes, id_token: jwt(account) });
    }
    const parsed = new URL(url), account = access.get((new Headers(init?.headers).get("authorization") || "").replace(/^Bearer /u, "")); if (!account) return json(url, {}, 401);
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") return json(url, { sub: account.subject });
    if (parsed.origin === "https://www.googleapis.com" && parsed.pathname === "/youtube/v3/channels") { assert.equal(parsed.searchParams.get("mine"), "true"); if (missingChannels.has(account.channelId)) return json(url, { error: { errors: [{ reason: "channelNotFound" }] } }, 404); return json(url, { items: [{ id: account.channelId, snippet: { title: "Private fixture channel", description: "Private fixture channel description" } }] }); }
    if (parsed.origin === "https://www.googleapis.com" && parsed.pathname === "/youtube/v3/commentThreads") {
      if (missingCommentChannels.has(account.channelId)) return json(url, { error: { errors: [{ reason: "videoNotFound" }] } }, 404);
      const page = Number(parsed.searchParams.get("pageToken") || 0), count = partial ? 3 : 1;
      return json(url, { items: [{ id: "thread_" + page, snippet: { channelId: account.channelId, videoId: "a".repeat(11), totalReplyCount: 0,
        topLevelComment: { id: "comment_" + page, snippet: { channelId: account.channelId, videoId: "a".repeat(11), textDisplay: "Private synthetic question " + page, authorDisplayName: "Fixture visitor", likeCount: 0, publishedAt: new Date(clock - 1000 - page * 1000).toISOString(), updatedAt: new Date(clock - 1000 - page * 1000).toISOString() } } } }], ...(page + 1 < count ? { nextPageToken: String(page + 1) } : {}) });
    }
    if (parsed.origin === "https://youtubeanalytics.googleapis.com" && parsed.pathname === "/v2/reports") return json(url, { columnHeaders: ["day", ...NATIVE_YOUTUBE_DAILY_METRICS].map((name, i) => ({ name, columnType: i ? "METRIC" : "DIMENSION", dataType: i ? "INTEGER" : "STRING" })), rows: [[parsed.searchParams.get("startDate"), ...NATIVE_YOUTUBE_DAILY_METRICS.map(() => 0)]] });
    throw new Error("Unexpected synthetic endpoint");
  };
  const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: root, PHANTOMFORCE_OAUTH_VAULT_SECRET: "synthetic-native-youtube-master-secret-at-least-32-characters", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-youtube-v1",
    PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]), PHANTOMFORCE_NATIVE_YOUTUBE_ENABLED: "true", PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: "complete-managed" };
  const options = { env, now: () => clock, transport: { fetcher }, maintenanceReady: () => true, allowedOrigins: ["https://app.example.test"], loadCurrentSession, loadCurrentApprover,
    categories: async () => { if (categoryHook) await categoryHook(); return [{ id: "concerns", name: "Concerns" }]; } };
  let runtime = createNativeYouTubeRuntime(options);
  const store = createNativeYouTubeSlotStore({ root: runtime.roots.attempts, env, now: () => clock, registryProjects: runtime.roots.projects.map(row => ({ projectId: row.projectId, gateRoot: row.lifecycle })) });
  function authorize(start: { authorizationUrl: string }, input: { subject?: string; channelId?: string; omitRefresh?: boolean } = {}) { const url = new URL(start.authorizationUrl), code = "synthetic_youtube_code_" + ++index,
    account: Account = { subject: input.subject || "109876543210123456789", channelId: input.channelId || "UC" + "a".repeat(22), nonce: url.searchParams.get("nonce")!, clientId: url.searchParams.get("client_id")!, scopes: url.searchParams.get("scope")!, accessToken: "synthetic_youtube_access_" + index, refreshToken: "synthetic_youtube_refresh_" + index, omitRefresh: Boolean(input.omitRefresh), refreshed: false };
    codes.set(code, account); access.set(account.accessToken, account); refresh.set(account.refreshToken, account); return { code, state: url.searchParams.get("state")! }; }
  return { root, env, options, client, ctx, memberCtx, calls, store, authorize, get runtime() { return runtime; }, loadCurrentSession,
    replaceRuntime(nextEnv: Record<string, string | undefined> = env) { runtime = createNativeYouTubeRuntime({ ...options, env: nextEnv }); return runtime; },
    advance: (ms: number) => { clock += ms; }, setLogin: (value: boolean) => { login = value; }, setRole: (value: typeof role) => { role = value; }, setStableRole: (value: typeof stableRole) => { stableRole = value; }, setRefreshDrift: (value: boolean) => { refreshDrift = value; }, setPartial: (value: boolean) => { partial = value; }, setInvalidRefreshChannel: (channelId: string, invalid: boolean) => { if (invalid) invalidRefreshChannels.add(channelId); else invalidRefreshChannels.delete(channelId); }, beforeFetch: (value: typeof beforeFetch) => { beforeFetch = value; }, onCategories: (value: typeof categoryHook) => { categoryHook = value; },
    setCommentsMissing: (channelId: string, missing: boolean) => { if (missing) missingCommentChannels.add(channelId); else missingCommentChannels.delete(channelId); }, setChannelMissing: (channelId: string, missing: boolean) => { if (missing) missingChannels.add(channelId); else missingChannels.delete(channelId); },
    async close() { await runtime.close(); await store.close(); const target = resolve(root); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("phantomforce-native-youtube-runtime-")); await rm(target, { force: true, recursive: true }); } };
}
