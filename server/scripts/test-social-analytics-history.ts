import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendSocialAnalyticsObservation, getSocialAudienceInsights, listSocialAnalyticsObservations,
} from "../src/content/social-analytics-history.js";
import { getStoredSocialConnection } from "../src/connectors/social-connection-store.js";
import { legacySocialFixture } from "./legacy-social-fixture.js";
import { createLegacySocialAuthority } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialOperation } from "../src/connectors/legacy-social-operation.js";
import { getLegacySocialApplicationSnapshot, syncSocialAnalytics as rawSyncSocialAnalytics, type SocialAnalyticsPlatform, type SocialAnalyticsSnapshot } from "../src/connectors/social-analytics-connector.js";

const isolatedAppEnv = { YOUTUBE_OAUTH_CLIENT_ID: "fixture-history-youtube", YOUTUBE_OAUTH_CLIENT_SECRET: "fixture-history-secret", TIKTOK_CLIENT_KEY: "fixture-history-tiktok", TIKTOK_CLIENT_SECRET: "fixture-history-tiktok-secret", SOCIAL_OAUTH_REDIRECT_URI: "https://app.phantomforce.online/app/social-callback.html" };
const oldAppEnv = Object.fromEntries(Object.keys(isolatedAppEnv).map(key => [key, process.env[key]])); Object.assign(process.env, isolatedAppEnv);
const root = await mkdtemp(join(tmpdir(), "phantomforce-social-history-"));
const originalDataDir = process.env.PHANTOMFORCE_SOCIAL_DATA_DIR;
process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = join(root, "connections");
const historyRoot = join(root, "history");
const tenant = "history-tenant-a";
const fixture = await legacySocialFixture({ root, application: getLegacySocialApplicationSnapshot });
const options = { root: historyRoot, admit: async () => {} };
const syncSocialAnalytics = (platform: SocialAnalyticsPlatform, fetcher: typeof fetch, workspace: string) => { const actor = fixture.actor(workspace); const authority = createLegacySocialAuthority({ loadLogin: async () => ({ id: actor.sessionId, userId: actor.actorId, expiresAt: new Date(Date.now() + 60000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: workspace, role: "owner" }] }) }); const current = getStoredSocialConnection(platform, workspace); const target = ["tiktok", "x", "linkedin", "pinterest"].includes(platform) && current ? { connectionId: current.incarnation, expectedRevision: current.revision } : undefined; return rawSyncSocialAnalytics(platform, fetcher, workspace, createLegacySocialOperation(actor, authority), target); };
const observedBase = Date.now() - 2 * 60 * 60_000;
let checks = 0;
function check(condition: unknown, message: string) { assert.ok(condition, message); checks++; }
async function connect(accountId: string, platform: "youtube" | "tiktok" = "youtube", workspace = tenant) {
  await fixture.connect(platform, { provider: "test-provider", accountId, accessToken: "test-only-token-never-persist-history", scopes: getLegacySocialApplicationSnapshot(platform).scopes }, workspace);
  return getStoredSocialConnection(platform, workspace)!;
}
function snapshot(index = 0, overrides: Partial<SocialAnalyticsSnapshot> = {}): SocialAnalyticsSnapshot {
  return {
    schemaVersion: 2, platform: "youtube", accountId: "channel-a",
    connectionUpdatedAt: getStoredSocialConnection("youtube", tenant)!.updatedAt,
    connectionIncarnation: getStoredSocialConnection("youtube", tenant)!.incarnation, connectionRevision: getStoredSocialConnection("youtube", tenant)!.revision,
    syncedAt: new Date(observedBase + index * 60_000).toISOString(),
    source: "Official YouTube channel and recent video statistics", provider: "YouTube Data API",
    period: "Latest 2 videos · lifetime counts", seriesKind: "content",
    reach: null, impressions: null, followers: 0, posts: 2, views: 10, engagement: 1,
    metricDefinitions: {
      views: { label: "Video views", sourceMetric: "viewCount", comparisonKey: "views:video:latest_20_lifetime", period: "Latest 2 videos · lifetime counts" },
      followers: { label: "Followers", sourceMetric: "subscriberCount", comparisonKey: "followers:current", period: "Current total" },
    },
    series: [
      { label: "2026-11-23", contentId: "video-zero", title: "Measured zero", publishedAt: "2026-11-23T14:23:45.123Z", url: "https://www.youtube.com/watch?v=video-zero&tracking=discard", reach: null, impressions: null, followers: null, views: 0, engagement: 0 },
      { label: "2026-11-22", contentId: "video-ten", title: "Ten views", publishedAt: "2026-11-22T01:02:03Z", url: "https://www.youtube.com/watch?v=video-ten", reach: null, impressions: null, followers: null, views: 10, engagement: 1 },
    ], ...overrides,
  };
}
try {
  check((await getSocialAudienceInsights(tenant, options)).accounts.length === 0, "No snapshot means no invented audience/rankings.");
  await connect("channel-a");
  const input = snapshot();
  const first = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: input, ...options });
  check(first.created && first.observation.content[0].metrics.views === 0 && first.observation.metrics.reach === null, "Measured zero and unavailable metrics survive persistence.");
  const duplicate = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: input, ...options });
  check(!duplicate.created && duplicate.observation.id === first.observation.id, "An identical observed snapshot is idempotent.");
  const insight = await getSocialAudienceInsights(tenant, options);
  const account = insight.accounts[0];
  check(account.fresh && account.rankingMetric === "views" && account.topContent[0].contentId === "video-ten", "Rankings compare one current account's measured views.");
  check(account.topContent[0].observationId === first.observation.id && account.topContent[0].observedAt === input.syncedAt, "Each ranked item links to the exact observation evidence.");
  check(account.topContent[1].publishedAt === "2026-11-23T14:23:45.123Z" && account.topContent[1].url === "https://www.youtube.com/watch?v=video-zero", "Full publication timestamp and public URL are retained; tracking parameters are omitted.");
  check((await listSocialAnalyticsObservations("history-tenant-b", options)).length === 0, "A separate tenant cannot read another tenant's file.");
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: { ...input, connectionUpdatedAt: undefined }, ...options }), /unbound_social_analytics/); checks++;
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: { ...input, accountId: "different-channel" }, ...options }), /stale_social_analytics/); checks++;
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: { ...input, syncedAt: new Date(Date.now() + 60 * 60_000).toISOString() }, ...options }), /future_social_analytics/); checks++;

  // A token refresh changes authorization revision, not the channel's historical identity.
  await connect("channel-a");
  const afterRefresh = await getSocialAudienceInsights(tenant, options);
  check(!afterRefresh.accounts[0].fresh && afterRefresh.accounts[0].history.length === 1 && !afterRefresh.accounts[0].topContent.length, "Same-account history survives revision changes, while current rankings require a fresh sync.");
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: input, ...options }), /stale_social_analytics/); checks++;
  await Promise.all(Array.from({ length: 8 }, (_, index) => appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(index + 1), ...options })));
  check((await listSocialAnalyticsObservations(tenant, options)).length === 9, "Concurrent snapshots preserve every observation.");
  const refreshed = await getSocialAudienceInsights(tenant, options);
  check(refreshed.accounts[0].fresh && refreshed.accounts[0].history.length === 9, "A current-revision snapshot restores fresh evidence without losing earlier history.");
  check(refreshed.accounts[0].history.every((row) => row.metricDefinitions.views?.comparisonKey === "views:video:latest_20_lifetime"), "History retains metric definitions/window instead of inventing daily deltas.");

  const unsafe = snapshot(10, { series: [{ ...input.series[0], url: "https://www.youtube.com.evil.test/watch?v=video-zero&access_token=do-not-store" }] });
  (unsafe as any).accessToken = "do-not-store";
  (unsafe.series[0] as any).privateComments = ["do-not-store"];
  const stripped = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: unsafe, ...options });
  check(stripped.observation.content[0].url === null, "Untrusted/token-bearing non-provider URLs are not persisted.");
  const documentPath = join(historyRoot, (await readdir(historyRoot)).find((name) => name.endsWith(".json"))!);
  check(!(await readFile(documentPath, "utf8")).includes("do-not-store") && !(await readFile(documentPath, "utf8")).includes("test-only-token"), "History allowlists aggregate/content fields and never serializes token/private-comment properties.");

  await fixture.disconnect("youtube", tenant);
  check(!(await getSocialAudienceInsights(tenant, options)).accounts.length, "Disconnect removes audience insight visibility.");
  await connect("channel-b");
  check(!(await getSocialAudienceInsights(tenant, options)).accounts.length, "A replacement account cannot inherit another account's insights.");
  check((await listSocialAnalyticsObservations(tenant, options)).length === 0, "A replacement account cannot read another incarnation's retained observations.");
  check(JSON.parse(await readFile(documentPath,"utf8")).observations.length === 10, "Disconnect does not erase durable history bytes.");
  await connect("channel-a");
  const daily = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(11, { seriesKind: "daily" }), ...options });
  check(daily.observation.content.length === 0 && !(await getSocialAudienceInsights(tenant, options)).accounts[0].topContent.length, "Daily aggregate points cannot be misrepresented as ranked content.");

  // Native connector enrichment uses returned IDs and full timestamps, never positional guesses.
  const nativeFetch = (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes("/channels?")) return Response.json({ items: [{ id: "channel-a", statistics: { subscriberCount: "0", videoCount: "1" }, contentDetails: { relatedPlaylists: { uploads: "uploads" } } }] });
    if (path.includes("/playlistItems?")) return Response.json({ items: [{ contentDetails: { videoId: "native-video" } }] });
    return Response.json({ items: [{ id: "native-video", snippet: { title: "Native title", publishedAt: "2026-11-24T01:02:03+00:00" }, statistics: { viewCount: "0", likeCount: "0", commentCount: "0" } }] });
  }) as typeof fetch;
  const native = await syncSocialAnalytics("youtube", nativeFetch, tenant);
  check(native.accountId === "channel-a" && native.connectionUpdatedAt === getStoredSocialConnection("youtube", tenant)!.updatedAt && native.series[0].title === "Native title" && native.series[0].publishedAt === "2026-11-24T01:02:03.000Z", "YouTube snapshot is account/revision bound and includes official content metadata.");
  await assert.rejects(syncSocialAnalytics("youtube", (async (url) => {
    if (String(url).includes("/channels?")) await connect("channel-a");
    return nativeFetch(url);
  }) as typeof fetch, tenant), /changed during sync|saved social connection changed/i); checks++;
  await assert.rejects(syncSocialAnalytics("youtube", (async (url) => {
    if (String(url).includes("/channels?")) await fixture.disconnect("youtube", tenant);
    return nativeFetch(url);
  }) as typeof fetch, tenant), /changed during sync|saved social connection changed/i); checks++;
  await connect("channel-a");
  await assert.rejects(syncSocialAnalytics("youtube", (async (url) => {
    const response = await nativeFetch(url);
    if (!String(url).includes("/channels?")) return response;
    const payload = await response.json();
    payload.items[0].id = "another-provider-channel";
    return Response.json(payload);
  }) as typeof fetch, tenant), /different social account/); checks++;
  check(!(await getSocialAudienceInsights(tenant, options)).accounts.length, "Disconnect/recreate of the same public channel does not inherit old-incarnation observations.");
  await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: await syncSocialAnalytics("youtube", nativeFetch, tenant), ...options });
  await connect("open-user", "tiktok");
  const tikTok = await syncSocialAnalytics("tiktok", (async (url) => {
    if (String(url).includes("/user/info/")) return Response.json({ error: { code: "ok" }, data: { user: { open_id: "open-user", follower_count: 0, video_count: 1 } } });
    check(String(url).includes("title,share_url"), "TikTok requests the official title/share URL fields.");
    return Response.json({ error: { code: "ok" }, data: { videos: [{ id: "12345", title: "Official TikTok", share_url: "https://www.tiktok.com/@creator/video/12345?share=discard", create_time: 1795478400, view_count: 0, like_count: 0, comment_count: 0, share_count: 0 }] } });
  }) as typeof fetch, tenant);
  const tikObservation = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: tikTok, ...options });
  check(tikObservation.observation.content[0].url === "https://www.tiktok.com/@creator/video/12345" && tikObservation.observation.content[0].publishedAt === new Date(1795478400 * 1000).toISOString(), "TikTok uses provider epoch seconds and sanitized official public URL.");
  const multi = await getSocialAudienceInsights(tenant, options);
  check(multi.accounts.length === 2 && multi.accounts.every((row) => row.topContent.every((item) => item.observationId === row.latestObservationId)), "Platforms remain separate and every ranking comes from that account's latest snapshot.");

  await writeFile(`${documentPath}.lock`, JSON.stringify({ pid: 999999999 }));
  const locked = await readFile(documentPath);
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(12), ...options }), /social_analytics_history_busy/); checks++;
  check((await readFile(documentPath)).equals(locked) && (await readFile(`${documentPath}.lock`, "utf8")).includes("999999999"), "An unverified old writer lock is preserved; PID reuse is never treated as deletion authority.");
  await rm(`${documentPath}.lock`); // Fixture-owned cleanup only; production never reaps it.

  const json = JSON.parse(await readFile(documentPath, "utf8"));
  json.observations.push({ ...json.observations.at(-1), id: "f".repeat(64), observedAt: new Date(Date.now() + 60 * 60_000).toISOString() });
  await writeFile(documentPath, JSON.stringify(json));
  check((await getSocialAudienceInsights(tenant, options)).accounts.every((row) => row.history.every((point) => Date.parse(point.observedAt) <= Date.now() + 5 * 60_000)),
    "Future-dated retained data cannot displace current evidence or produce rankings.");
  json.tenantId = "another-tenant";
  await writeFile(documentPath, JSON.stringify(json));
  await assert.rejects(listSocialAnalyticsObservations(tenant, options), /invalid_social_analytics_history_document/); checks++;
  await assert.rejects(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(12), ...options }), /invalid_social_analytics_history_document/); checks++;
  check(JSON.parse(await readFile(documentPath, "utf8")).tenantId === "another-tenant", "Mismatched/corrupt tenant documents fail closed instead of being overwritten.");
  console.log(`Social analytics history: ${checks} checks passed (mock providers; isolated temporary state).`);
} finally {
  fixture.close();
  for (const [key,value] of Object.entries(oldAppEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  if (originalDataDir === undefined) delete process.env.PHANTOMFORCE_SOCIAL_DATA_DIR;
  else process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = originalDataDir;
  await rm(root, { recursive: true, force: true });
}
