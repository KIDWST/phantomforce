import { legacySocialFixture } from "./legacy-social-fixture.js";
import type { SocialAnalyticsPlatform } from "../src/connectors/social-analytics-connector.js";
import {
  completeSocialOAuthCallback as rawComplete,
  createSocialOAuthStart as rawStart,
  getSocialAnalyticsConnectorStatus,
  getSocialOAuthSetupStatus,
  getSuperAdminSocialDiagnostics,
  saveSocialOAuthSetup,
  syncSocialAnalytics as rawSync,
  getLegacySocialApplicationSnapshot,
  getGenericSocialProviderAccounts,
  completeSocialLinkedInOrganizationSelection,
} from "../src/connectors/social-analytics-connector.js";
import { getStoredSocialConnection } from "../src/connectors/social-connection-store.js";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};

const keys = [
  "YOUTUBE_API_KEY", "YOUTUBE_CHANNEL_ID", "YOUTUBE_CHANNEL_HANDLE",
  "INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_BUSINESS_ACCOUNT_ID",
  "FACEBOOK_PAGE_ACCESS_TOKEN", "FACEBOOK_PAGE_ID", "TIKTOK_ACCESS_TOKEN",
  "X_BEARER_TOKEN", "X_USERNAME", "X_HANDLE", "TWITTER_BEARER_TOKEN", "TWITTER_USERNAME",
  "LINKEDIN_ACCESS_TOKEN", "LINKEDIN_ORGANIZATION_ID",
  "PINTEREST_ACCESS_TOKEN",
  "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET",
  "META_APP_ID", "META_APP_SECRET",
  "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET",
  "X_CLIENT_ID", "X_CLIENT_SECRET",
  "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
  "PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET",
  "SOCIAL_OAUTH_REDIRECT_URI",
  ...["YOUTUBE", "INSTAGRAM", "FACEBOOK", "TIKTOK", "X", "LINKEDIN", "PINTEREST"].map((platform) => `${platform}_OAUTH_REDIRECT_URI`),
];
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const originalDataDir = process.env.PHANTOMFORCE_SOCIAL_DATA_DIR;
const originalEnvFile = process.env.PHANTOMFORCE_ENV_FILE;
const tempSocialDir = mkdtempSync(join(tmpdir(), "phantom-social-test-"));
const tempEnvDir = mkdtempSync(join(tmpdir(), "phantom-social-env-test-"));
const fixture = await legacySocialFixture({ root: tempSocialDir, application: getLegacySocialApplicationSnapshot });
const attempts = new Map<string,{ attemptId:string; tenant:string }>();
async function createSocialOAuthStart(platform: SocialAnalyticsPlatform, tenant = "phantomforce-owner") { const account = ["tiktok", "x", "linkedin", "pinterest"].includes(platform) ? { intent: "add" as const, requestId: randomBytes(32).toString("base64url") } : undefined; const value = await rawStart(platform,tenant,fixture.operation(tenant),account); attempts.set(value.state,{attemptId:value.attemptId,tenant}); return value; }
async function completeSocialOAuthCallback(query:Record<string,unknown>,fetcher:typeof fetch) { const row=attempts.get(String(query.state)); if(!row)throw Error("Fixture state missing"); return rawComplete({...query,attemptId:row.attemptId},fixture.operation(row.tenant),fetcher); }
const syncSocialAnalytics = (platform:SocialAnalyticsPlatform,fetcher:typeof fetch,tenant="phantomforce-owner") => { const current = getStoredSocialConnection(platform, tenant); const target = ["tiktok", "x", "linkedin", "pinterest"].includes(platform) && current ? { connectionId: current.incarnation, expectedRevision: current.revision } : undefined; return rawSync(platform,fetcher,tenant,fixture.operation(tenant),target); };
async function install(platform:SocialAnalyticsPlatform,accountId:string,extra={}) { return fixture.connect(platform,{provider:"Fixture official API",accountId,accessToken:"fixture-access-"+platform,scopes:getLegacySocialApplicationSnapshot(platform).scopes,...extra}); }


try {
  process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = tempSocialDir;
  process.env.PHANTOMFORCE_ENV_FILE = tempEnvDir;
  keys.forEach((key) => delete process.env[key]);
  const empty = getSocialAnalyticsConnectorStatus();
  assert(empty.live === false, "Unconfigured connector status must not claim live data.");
  assert(empty.connectors.every((item) => !item.configured), "Every unconfigured connector must fail closed.");
  assert(empty.connectors.length === 7, "Every supported social channel must appear in connector status.");
  assert(empty.connectors.every((item) => item.handle === "officialchicagoshots"), "Default handles should be officialchicagoshots.");
  assert(empty.crossPostingRequiresApproval === true, "Cross-posting must remain approval-gated.");
  assert(empty.postingMode === "approval_gated", "Social posting must be explicitly approval-gated.");
  assert(empty.connectors.every((item) => item.analyticsReadOnly === true), "Social analytics sync must stay read-only.");
  assert(empty.connectors.every((item) => item.postingRequiresApproval === true), "Posting-capable connections must still require approval.");
  assert(empty.connectors.find((item) => item.id === "youtube")?.postingScopes.includes("youtube.upload"), "YouTube OAuth must request upload scope for future approval-gated posting.");
  assert(empty.connectors.find((item) => item.id === "instagram")?.postingScopes.includes("instagram_content_publish"), "Instagram OAuth must request publish scope for future approval-gated posting.");
  assert(empty.connectors.find((item) => item.id === "facebook")?.postingScopes.includes("pages_manage_posts"), "Facebook OAuth must request page posting scope for future approval-gated posting.");
  assert(empty.connectors.find((item) => item.id === "tiktok")?.postingScopes.includes("video.publish"), "TikTok OAuth must request publish scope for future approval-gated posting.");
  assert(empty.oauthPreflight.signedInBrowserOAuth === true, "Preflight must advertise the signed-in browser OAuth path.");
  assert(empty.oauthPreflight.browserSessionRead === false, "Preflight must not imply PhantomForce reads browser cookies or sessions.");
  assert(empty.oauthPreflight.secretsExposed === false, "Preflight must never expose provider app secrets.");
  assert(empty.oauthPreflight.nextGlobalAction === "setup_provider_apps", "Missing provider apps must point to provider app setup first.");
  assert(empty.oauthPreflight.platforms.every((item) => item.postingRequiresApproval === true), "Posting-capable OAuth preflight must remain approval-gated.");
  assert(empty.oauthPreflight.platforms.find((item) => item.id === "youtube")?.missingAppEnv.includes("GOOGLE_OAUTH_CLIENT_ID"), "YouTube preflight should identify missing Google client id.");

  const setupEmpty = getSocialOAuthSetupStatus();
  assert(setupEmpty.readyCount === 0, "Provider app setup must start unconfigured when no env credentials exist.");
  assert(setupEmpty.providers.length === 6, "Setup status should collapse Meta into one Instagram/Facebook provider app row.");
  assert(setupEmpty.providers.every((provider) => provider.oauthConfigured === false), "Provider setup status must not pretend apps are ready.");
  assert(setupEmpty.providers.every((provider) => /^https:\/\//.test(provider.consoleUrl)), "Every provider setup row should include a safe console URL.");
  assert(setupEmpty.providers.find((provider) => provider.id === "instagram")?.scopes.includes("instagram_content_publish"), "Meta setup row must show posting-capable Instagram scope.");

  const canonicalCallback = "https://app.phantomforce.online/app/social-callback.html";
  assert(setupEmpty.redirectUri === canonicalCallback, "Default OAuth callbacks must use the reachable canonical app host.");
  assert(setupEmpty.recommendedRedirectUri === canonicalCallback, "Setup must recommend the same app-host callback.");
  assert(empty.oauthPreflight.platforms.every((provider) => provider.callbackUrl === canonicalCallback), "Every provider default must use the canonical app callback.");
  assert(getSuperAdminSocialDiagnostics().canonicalCallbackBase === canonicalCallback, "Diagnostics must report the canonical app callback.");
  process.env.GOOGLE_OAUTH_CLIENT_ID = "fixture-default-client";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "fixture-default-secret";
  const defaultStart = await createSocialOAuthStart("youtube", "client-chicagoshots");
  assert(new URL(defaultStart.authorizationUrl).searchParams.get("redirect_uri") === canonicalCallback, "Real authorization URLs must use the app callback by default.");
  process.env.SOCIAL_OAUTH_REDIRECT_URI = "https://shared-fixture.example/callback";
  assert((await createSocialOAuthStart("youtube", "client-chicagoshots")).redirectUri === process.env.SOCIAL_OAUTH_REDIRECT_URI, "Explicit shared registered callbacks must be preserved.");
  process.env.YOUTUBE_OAUTH_REDIRECT_URI = "https://provider-fixture.example/callback";
  assert((await createSocialOAuthStart("youtube", "client-chicagoshots")).redirectUri === process.env.YOUTUBE_OAUTH_REDIRECT_URI, "Provider-specific registered callbacks must win over shared settings.");
  delete process.env.YOUTUBE_OAUTH_REDIRECT_URI;
  delete process.env.SOCIAL_OAUTH_REDIRECT_URI;
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;

  const savedSetup = saveSocialOAuthSetup({
    platform: "youtube",
    clientId: "google-client-from-ui",
    clientSecret: "google-secret-from-ui",
    redirectUri: "http://127.0.0.1:5190/phantom-ai/ops/social-oauth/callback",
  });
  assert(savedSetup.readyCount === 1, "Saving a provider app should make it ready for account OAuth.");
  assert(!JSON.stringify(savedSetup).includes("google-secret-from-ui"), "Provider app setup response must not expose saved client secrets.");

  process.env.YOUTUBE_API_KEY = "test-only-key";
  process.env.YOUTUBE_CHANNEL_ID = "channel-1";
  assert(getSocialAnalyticsConnectorStatus().connectors.find(item=>item.id==="youtube")?.configured === false,"Environment API tokens are not workspace authorization.");
  await install("youtube","channel-1");
  const configured = getSocialAnalyticsConnectorStatus();
  assert(configured.connectors.find((item) => item.id === "youtube")?.live === true, "YouTube should be ready when both server references exist.");
  assert(!JSON.stringify(configured).includes("test-only-key"), "Status must never expose credentials.");
  assert(configured.oauthPreflight.platforms.find((item) => item.id === "youtube")?.nextAction === "sync_live_feed", "Authorized YouTube preflight should move to live sync.");

  const mockFetch = async (input: string | URL | Request) => {
    const url = String(input);
    let payload: unknown;
    if (url.includes("/channels?")) {
      payload = { items: [{ id: "channel-1", statistics: { subscriberCount: "1200", videoCount: "44" }, contentDetails: { relatedPlaylists: { uploads: "uploads-1" } } }] };
    } else if (url.includes("/playlistItems?")) {
      payload = { items: [{ contentDetails: { videoId: "v1" } }, { contentDetails: { videoId: "v2" } }] };
    } else if (url.includes("/videos?")) {
      payload = { items: [
        { snippet: { publishedAt: "2026-07-10T12:00:00Z" }, statistics: { viewCount: "300", likeCount: "30", commentCount: "4" } },
        { snippet: { publishedAt: "2026-07-11T12:00:00Z" }, statistics: { viewCount: "500", likeCount: "50", commentCount: "6" } },
      ] };
    } else {
      throw new Error(`Unexpected URL ${url}`);
    }
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const snapshot = await syncSocialAnalytics("youtube", mockFetch as typeof fetch);
  assert(snapshot.views === 800, "YouTube sync must aggregate real recent video views.");
  assert(snapshot.reach === null && snapshot.impressions === null, "Video views are neither unique reach nor impressions.");
  assert(snapshot.likes === 80 && snapshot.comments === 10, "Likes and comments must remain distinct from total interactions.");
  assert(snapshot.shares == null && snapshot.saves == null, "Unsupported video metrics must remain unavailable.");
  assert(snapshot.engagement === 90, "YouTube sync must aggregate likes and comments.");
  assert(snapshot.followers === 1200, "YouTube sync must report current subscribers.");
  assert(snapshot.posts === 44, "The current channel total must not be replaced with the sampled video count.");
  assert(snapshot.series.length === 2 && snapshot.seriesKind === "content", "Lifetime video counts must be identified as content statistics, never daily history.");
  const partialYouTube = await syncSocialAnalytics("youtube", (async (input: string | URL | Request) => {
    const response = await mockFetch(input);
    const payload = await response.json();
    if (String(input).includes("/videos?")) payload.items = [
      { snippet: { publishedAt: "2026-11-01" }, statistics: { viewCount: "0", likeCount: "0", commentCount: "0" } },
      { snippet: { publishedAt: "2026-11-02" }, statistics: { commentCount: "0" } },
    ];
    return Response.json(payload);
  }) as typeof fetch);
  assert(partialYouTube.likes === 0 && partialYouTube.metricDefinitions.likes?.reportedItems === 1 && partialYouTube.metricDefinitions.likes?.totalItems === 2, "Partial component coverage must remain explicit and preserve a reported zero.");
  assert(partialYouTube.engagement === 0 && partialYouTube.metricDefinitions.engagement?.reportedItems === 1, "Missing likes must not be assumed zero when deriving per-video interactions.");

  let rejected = false;
  try { await syncSocialAnalytics("instagram", mockFetch as typeof fetch); } catch { rejected = true; }
  assert(rejected, "Missing platform credentials must reject rather than fabricate analytics.");

  process.env.META_APP_ID = "fixture-meta-app"; process.env.META_APP_SECRET = "fixture-meta-secret";
  process.env.FACEBOOK_PAGE_ACCESS_TOKEN = "fixture-page-token";
  process.env.FACEBOOK_PAGE_ID = "fixture-page";
  await install("facebook","fixture-page",{pageId:"fixture-page"});
  const facebookFetch = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/insights")) {
      assert(url.searchParams.get("metric") === "page_media_view,page_post_engagements", "Facebook must use current documented metrics and never deprecated impressions.");
      return Response.json({ data: [
        { name: "page_media_view", values: [{ value: 15, end_time: "2026-11-06T08:00:00+0000" }, { value: 0, end_time: "2026-11-07T08:00:00+0000" }] },
        { name: "page_post_engagements", values: [{ value: 3, end_time: "2026-11-06T08:00:00+0000" }] },
        { name: "page_views_total", values: [{ value: 999, end_time: "2026-11-06T08:00:00+0000" }] },
      ] });
    }
    return Response.json({ id:"fixture-page",followers_count: 0, fan_count: 9 });
  };
  const facebookSnapshot = await syncSocialAnalytics("facebook", facebookFetch as typeof fetch);
  assert(facebookSnapshot.views === 15 && facebookSnapshot.reach === null && facebookSnapshot.impressions === null, "Facebook content views must not become reach, Page visits or impressions.");
  assert(facebookSnapshot.engagement === 3 && facebookSnapshot.likes == null && facebookSnapshot.posts === null, "Post engagements are not post likes, and unavailable counts are not zero.");
  assert(facebookSnapshot.followers === 0, "A reported follower zero must not fall back to Page fan count.");
  assert(facebookSnapshot.series[0].label === "2026-11-05" && facebookSnapshot.series[1].views === 0, "Daily labels must identify the activity day before end_time and preserve zero.");
  delete process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  delete process.env.FACEBOOK_PAGE_ID;

  process.env.INSTAGRAM_ACCESS_TOKEN = "fixture-instagram-token";
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "fixture-instagram";
  await install("instagram","fixture-instagram",{businessAccountId:"fixture-instagram"});
  const instagramFetch = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith("/insights")) return Response.json({ followers_count: 0, media_count: 0 });
    assert(url.searchParams.get("metric_type") === "total_value" && url.searchParams.get("period") === "day", "Instagram account metrics require total_value, not an invented time series.");
    assert(!url.searchParams.get("metric")?.includes("impressions") && url.searchParams.get("metric")?.includes("likes"), "Instagram must request supported views and actual likes.");
    assert(Number(url.searchParams.get("until")) - Number(url.searchParams.get("since")) === 30 * 86400, "Instagram totals need an explicit reporting window.");
    return Response.json({ data: [
      { name: "reach", total_value: { value: 100 } }, { name: "views", total_value: { value: 500 } },
      { name: "total_interactions", total_value: { value: 7 } }, { name: "likes", total_value: { value: 0 } },
      { name: "comments", total_value: { value: 7 } }, { name: "shares", total_value: { value: {} } },
    ] });
  };
  const instagramSnapshot = await syncSocialAnalytics("instagram", instagramFetch as typeof fetch);
  assert(instagramSnapshot.reach === 100 && instagramSnapshot.views === 500 && instagramSnapshot.impressions === null, "Instagram must retain distinct reach and views.");
  assert(instagramSnapshot.likes === 0 && instagramSnapshot.comments === 7 && instagramSnapshot.engagement === 7, "Actual likes must never be replaced by total interactions.");
  assert(instagramSnapshot.saves == null && instagramSnapshot.shares === null, "Absent or structured metrics must remain unavailable.");
  assert(instagramSnapshot.seriesKind === "none" && instagramSnapshot.series.length === 0, "Range totals must not acquire a synthetic date or trend.");
  const emptyInstagram = await syncSocialAnalytics("instagram", (async (input: string | URL | Request) => Response.json(String(input).includes("/insights?") ? { data: [] } : { followers_count: 0 })) as typeof fetch);
  assert(emptyInstagram.reach === null && emptyInstagram.views == null && emptyInstagram.engagement === null && emptyInstagram.followers === 0, "An empty Meta dataset is unavailable, while an explicit profile zero stays measured.");
  delete process.env.INSTAGRAM_ACCESS_TOKEN;
  delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;

  process.env.X_BEARER_TOKEN = "test-x-token";
  process.env.X_USERNAME = "officialchicagoshots";
  process.env.X_CLIENT_ID="fixture-x-app"; process.env.X_CLIENT_SECRET="fixture-x-secret";
  await install("x","fixture-x-user",{accountHandle:"officialchicagoshots"});
  const xFetch = async (input: string | URL | Request) => {
    const url = String(input);
    assert(url.includes("/2/users/me?"), "X sync verifies the token's current identity instead of an environment handle lookup.");
    return new Response(JSON.stringify({
      data: {
        id: "fixture-x-user", username: "officialchicagoshots",
        public_metrics: { followers_count: 3210, tweet_count: 88 },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const xSnapshot = await syncSocialAnalytics("x", xFetch as typeof fetch);
  assert(xSnapshot.followers === 3210, "X sync must read official profile metrics.");
  assert(xSnapshot.posts === 88, "X sync must read official post count.");
  assert(xSnapshot.reach === null && xSnapshot.impressions === null && xSnapshot.engagement === null && xSnapshot.series.length === 0, "Profile-only statistics must not fabricate zero performance or history.");

  process.env.TIKTOK_ACCESS_TOKEN = "fixture-tiktok-token";
  process.env.TIKTOK_CLIENT_KEY="fixture-tt-app"; process.env.TIKTOK_CLIENT_SECRET="fixture-tt-secret";
  await install("tiktok","fixture-tiktok-user");
  const tiktokSnapshot = await syncSocialAnalytics("tiktok", (async (input: string | URL | Request) => Response.json(String(input).includes("/user/info/")
    ? { error: { code: "ok" }, data: { user: { open_id:"fixture-tiktok-user", follower_count: 0, video_count: 40 } } }
    : { error: { code: "ok" }, data: { videos: [{ create_time: 1793577600, view_count: 12, like_count: 5, comment_count: 2, share_count: 1 }] } })) as typeof fetch);
  assert(tiktokSnapshot.views === 12 && tiktokSnapshot.likes === 5 && tiktokSnapshot.engagement === 8, "TikTok views, likes and interaction sums must retain distinct meanings.");
  assert(tiktokSnapshot.reach === null && tiktokSnapshot.impressions === null && tiktokSnapshot.followers === 0 && tiktokSnapshot.posts === 40, "TikTok profile totals cannot be replaced by sample size or zero-filled metrics.");
  assert(tiktokSnapshot.seriesKind === "content" && tiktokSnapshot.saves == null, "TikTok lifetime video data is not daily history and does not report saves here.");
  delete process.env.TIKTOK_ACCESS_TOKEN;
  process.env.LINKEDIN_ACCESS_TOKEN = "fixture-linkedin-token";
  process.env.LINKEDIN_ORGANIZATION_ID = "12344";
  process.env.LINKEDIN_CLIENT_ID="fixture-li-app"; process.env.LINKEDIN_CLIENT_SECRET="fixture-li-secret";
  await install("linkedin","12344");
  const linkedInSnapshot = await syncSocialAnalytics("linkedin", (async () => Response.json({ elements: [], paging: { total: 17 } })) as typeof fetch);
  assert(linkedInSnapshot.followers === null && linkedInSnapshot.reach === null && linkedInSnapshot.series.length === 0, "LinkedIn result-record counts are not follower counts or performance history.");
  delete process.env.LINKEDIN_ACCESS_TOKEN;
  delete process.env.LINKEDIN_ORGANIZATION_ID;
  process.env.PINTEREST_ACCESS_TOKEN = "fixture-pinterest-token";
  process.env.PINTEREST_CLIENT_ID="fixture-pin-app"; process.env.PINTEREST_CLIENT_SECRET="fixture-pin-secret";
  await install("pinterest","100000000000000001");
  const pinterestSnapshot = await syncSocialAnalytics("pinterest", (async () => Response.json({ id: "100000000000000001", monthly_views: 0, profile_views: 99, follower_count: 0, followers_count: 99 })) as typeof fetch);
  assert(pinterestSnapshot.views === 0 && pinterestSnapshot.followers === 0 && pinterestSnapshot.impressions === null && pinterestSnapshot.reach === null, "Pinterest monthly views and follower zero must not fall back to another definition.");
  assert(pinterestSnapshot.seriesKind === "none" && pinterestSnapshot.engagement === null, "Profile totals provide no measured interaction history.");
  delete process.env.PINTEREST_ACCESS_TOKEN;

  process.env.GOOGLE_OAUTH_CLIENT_ID = "google-client";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "google-secret";
  process.env.SOCIAL_OAUTH_REDIRECT_URI = "http://127.0.0.1:5190/phantom-ai/ops/social-oauth/callback";
  const oauth = await createSocialOAuthStart("youtube");
  assert(oauth.authorizationUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"), "YouTube OAuth must use Google's official authorization endpoint.");
  assert(oauth.authorizationUrl.includes("client_id=google-client"), "OAuth URL must include the client id.");
  assert(!oauth.authorizationUrl.includes("google-secret"), "OAuth URL must never expose a client secret.");
  assert(oauth.crossPostingRequiresApproval === true, "OAuth-enabled cross-posting must remain approval-gated.");

  const oauthFetch = async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "stored-youtube-token", refresh_token: "refresh", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/channels?") && url.includes("mine=true")) {
      return new Response(JSON.stringify({ items: [{ id: "youtube-channel", snippet: { title: "officialchicagoshots", customUrl: "@officialchicagoshots" } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected OAuth URL ${url}`);
  };
  const connected = await completeSocialOAuthCallback({ state: oauth.state, code: "code-123" }, oauthFetch as typeof fetch);
  assert(connected.connected?.hasAccessToken === true, "OAuth callback must store an account token without exposing it.");
  assert(!JSON.stringify(connected).includes("stored-youtube-token"), "OAuth callback response must not expose saved tokens.");
  const postOauthStatus = getSocialAnalyticsConnectorStatus();
  assert(postOauthStatus.oauthPreflight.accountAuthorizedCount >= 1, "After OAuth callback, preflight must count the authorized account.");

  process.env.META_APP_ID = "meta-app";
  process.env.META_APP_SECRET = "meta-secret";
  process.env.SOCIAL_OAUTH_REDIRECT_URI = "http://127.0.0.1:5190/phantom-ai/ops/social-oauth/callback";
  const metaOauth = await createSocialOAuthStart("facebook");
  const previousInstagram = JSON.stringify(getSocialAnalyticsConnectorStatus().connectors.find(item => item.id === "instagram")?.savedConnection);
  const metaFetch = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/oauth/access_token?")) {
      return new Response(JSON.stringify({ access_token: "meta-user-token", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/me/permissions")) {
      return new Response(JSON.stringify({ data: ["pages_show_list", "pages_read_engagement", "read_insights", "instagram_basic", "instagram_manage_insights"].map(permission => ({ permission, status: "granted" })) }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/me/accounts?")) {
      return new Response(JSON.stringify({ data: [{
        id: "page-1",
        name: "ChicagoShots",
        access_token: "page-token",
        instagram_business_account: { id: "ig-1", username: "officialchicagoshots" },
      }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected Meta URL ${url}`);
  };
  const metaConnected = await completeSocialOAuthCallback({ state: metaOauth.state, code: "meta-code" }, metaFetch as typeof fetch);
  assert(metaConnected.connected?.pageId === "page-1", "Meta callback must save the requested Facebook Page, not a user profile.");
  assert(JSON.stringify(getSocialAnalyticsConnectorStatus().connectors.find(item => item.id === "instagram")?.savedConnection) === previousInstagram, "Facebook authorization cannot silently overwrite an existing Instagram connection.");
  const igOauth = await createSocialOAuthStart("instagram");
  const igConnected = await completeSocialOAuthCallback({ state: igOauth.state, code: "ig-code" }, metaFetch as typeof fetch);
  assert(igConnected.connected?.businessAccountId === "ig-1", "Instagram authorization saves its linked professional account.");
  assert(!JSON.stringify(metaConnected).includes("page-token"), "Meta callback response must not expose page tokens.");

  process.env.TIKTOK_CLIENT_KEY = "tiktok-client";
  process.env.TIKTOK_CLIENT_SECRET = "tiktok-secret";
  const tiktokOauth = await createSocialOAuthStart("tiktok");
  assert(tiktokOauth.authorizationUrl.startsWith("https://www.tiktok.com/v2/auth/authorize/?"), "TikTok OAuth must use the official authorization endpoint.");
  const tiktokFetch = async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://open.tiktokapis.com/v2/oauth/token/") {
      return new Response(JSON.stringify({ access_token: "stored-tiktok-token", refresh_token: "tt-refresh", expires_in: 3600,refresh_expires_in:7200,token_type:"Bearer",scope:"user.info.basic,user.info.profile,user.info.stats,video.list", open_id: "tt-open-id" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("open.tiktokapis.com/v2/user/info/")) {
      return new Response(JSON.stringify({ error: { code: "ok" }, data: { user: { open_id: "tt-open-id", display_name: "ChicagoShots", username: "officialchicagoshots" } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected TikTok URL ${url}`);
  };
  const tiktokConnected = await completeSocialOAuthCallback({ state: tiktokOauth.state, code: "tt-code" }, tiktokFetch as typeof fetch);
  assert(tiktokConnected.connected?.hasAccessToken === true, "TikTok callback must store the account token.");
  assert(tiktokConnected.connected?.accountHandle === "officialchicagoshots", "TikTok callback must save the account handle.");
  assert(!JSON.stringify(tiktokConnected).includes("stored-tiktok-token"), "TikTok callback response must not expose saved tokens.");

  process.env.X_CLIENT_ID = "x-client";
  process.env.X_CLIENT_SECRET = "x-secret";
  const xOauth2 = await createSocialOAuthStart("x");
  assert(xOauth2.authorizationUrl.startsWith("https://x.com/i/oauth2/authorize?"), "X OAuth must use the official OAuth 2 authorization endpoint.");
  assert(!xOauth2.authorizationUrl.includes("configure-server-generated-pkce"), "X OAuth must use a real server-generated PKCE challenge.");
  const xCallbackFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.x.com/2/oauth2/token") {
      const body = String(init?.body || "");
      assert(body.includes("code_verifier="), "X token exchange must include the saved PKCE verifier.");
      return new Response(JSON.stringify({ access_token: "stored-x-token", refresh_token: "x-refresh", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.x.com/2/users/me?user.fields=username,name,public_metrics") {
      return new Response(JSON.stringify({ data: { id: "x-user", name: "ChicagoShots", username: "officialchicagoshots" } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected X callback URL ${url}`);
  };
  const xConnected = await completeSocialOAuthCallback({ state: xOauth2.state, code: "x-code" }, xCallbackFetch as typeof fetch);
  assert(xConnected.connected?.accountHandle === "officialchicagoshots", "X callback must save the account handle.");
  assert(!JSON.stringify(xConnected).includes("stored-x-token"), "X callback response must not expose saved tokens.");

  process.env.LINKEDIN_CLIENT_ID = "li-client";
  process.env.LINKEDIN_CLIENT_SECRET = "li-secret";
  const linkedinOauth = await createSocialOAuthStart("linkedin");
  assert(linkedinOauth.authorizationUrl.startsWith("https://www.linkedin.com/oauth/v2/authorization?"), "LinkedIn OAuth must use the official authorization endpoint.");
  assert(linkedinOauth.authorizationUrl.includes("openid+profile"), "LinkedIn OAuth must request profile identity so Phantom can label the connection.");
  const linkedinFetch = async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://www.linkedin.com/oauth/v2/accessToken") {
      return new Response(JSON.stringify({ access_token: "stored-linkedin-token", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.linkedin.com/v2/userinfo") {
      return new Response(JSON.stringify({ sub: "li-user", name: "ChicagoShots" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/organizationAcls?")) {
      return Response.json({ elements: [{ organization: "urn:li:organization:12345", role: "ADMINISTRATOR", state: "APPROVED" }], paging: { start: 0, count: 25, links: [] } });
    }
    if (url.includes("/rest/organizations?")) return Response.json({ results: { "12345": { id: 12345, localizedName: "Fixture ChicagoShots organization" } } });
    throw new Error(`Unexpected LinkedIn URL ${url}`);
  };
  const linkedinStage = await completeSocialOAuthCallback({ state: linkedinOauth.state, code: "li-code" }, linkedinFetch as typeof fetch);
  assert(linkedinStage.type === "organization_selection_required", "LinkedIn callback requires an explicit organization selection, including a single authorized organization.");
  if (linkedinStage.type !== "organization_selection_required" || !linkedinStage.attempt.organizationSelection) throw Error("Missing LinkedIn organization selection");
  const linkedinConnected = await completeSocialLinkedInOrganizationSelection({ attemptId: linkedinOauth.attemptId, selectionId: linkedinStage.attempt.organizationSelection.selectionId, organizationId: "12345" }, fixture.operation("phantomforce-owner"), linkedinFetch as typeof fetch);
  assert(linkedinConnected.accountId === "12345", "LinkedIn selection must save the explicitly chosen, currently authorized organization.");
  assert(!JSON.stringify(linkedinConnected).includes("stored-linkedin-token"), "LinkedIn callback response must not expose saved tokens.");

  process.env.PINTEREST_CLIENT_ID = "pin-client";
  process.env.PINTEREST_CLIENT_SECRET = "pin-secret";
  const pinOauth = await createSocialOAuthStart("pinterest");
  assert(pinOauth.authorizationUrl.startsWith("https://www.pinterest.com/oauth/?"), "Pinterest OAuth must use the official authorization endpoint.");
  const pinFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.pinterest.com/v5/oauth/token") {
      const auth = String((init?.headers as Record<string, string>)?.Authorization || "");
      assert(auth === `Basic ${Buffer.from("pin-client:pin-secret").toString("base64")}`, "Pinterest token exchange must authenticate with HTTP Basic app credentials.");
      const body = String(init?.body || "");
      assert(body.includes("grant_type=authorization_code") && body.includes("code=pin-code"), "Pinterest token exchange must send the authorization code.");
      return new Response(JSON.stringify({ access_token: "stored-pinterest-token", refresh_token: "pin-refresh", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.pinterest.com/v5/user_account") {
      return new Response(JSON.stringify({ id: "100000000000000002", username: "officialchicagoshots", business_name: "ChicagoShots" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected Pinterest URL ${url}`);
  };
  const pinConnected = await completeSocialOAuthCallback({ state: pinOauth.state, code: "pin-code" }, pinFetch as typeof fetch);
  assert(pinConnected.connected?.hasAccessToken === true, "Pinterest callback must store the account token.");
  assert(pinConnected.connected?.accountHandle === "officialchicagoshots", "Pinterest callback must save the account handle.");
  assert(!JSON.stringify(pinConnected).includes("stored-pinterest-token"), "Pinterest callback response must not expose saved tokens.");
  const pinStatus = getGenericSocialProviderAccounts("phantomforce-owner", "pinterest");
  assert(pinStatus.accounts.some(account => account.accountId === "100000000000000002" && account.connectionStatus === "LIMITED_PERMISSIONS" && account.capabilityStatus === "IDENTITY_ONLY"), "Pinterest must report the exact saved identity without inheriting requested permissions omitted from the token response.");
  assert(pinStatus.accounts.some(account => account.accountId === "100000000000000001"), "An explicit new account preserves its independently installed sibling.");
  const isolatedPinStatus = getSocialAnalyticsConnectorStatus("client-other").connectors.find((connector) => connector.id === "pinterest");
  assert(isolatedPinStatus?.configured === false, "Stored social OAuth tokens must be scoped to one workspace, not global.");
  assert(getSocialAnalyticsConnectorStatus("client-other").tokenStore.workspaceKey === "client-other", "Token store status must reveal the active workspace key without exposing tokens.");

  console.log(JSON.stringify({ ok: true, provider: snapshot.provider, views: snapshot.views, followers: snapshot.followers, xFollowers: xSnapshot.followers, metricIntegrity: true, oauthCallback: true, metaPageLinked: true, pinterestCallback: true, workspaceScoped: true, credentialsExposed: false }));
} finally {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  if (originalDataDir === undefined) delete process.env.PHANTOMFORCE_SOCIAL_DATA_DIR;
  else process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = originalDataDir;
  if (originalEnvFile === undefined) delete process.env.PHANTOMFORCE_ENV_FILE;
  else process.env.PHANTOMFORCE_ENV_FILE = originalEnvFile;
  fixture.close();
  rmSync(tempSocialDir, { recursive: true, force: true });
  rmSync(tempEnvDir, { recursive: true, force: true });
}
