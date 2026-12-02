import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  DEFAULT_SOCIAL_WORKSPACE,
  consumePendingSocialOAuthState,
  getStoredSocialConnection,
  listStoredSocialAccounts,
  socialAccountCapacity,
  saveLinkedInOrganizationSelection,
  consumeLinkedInOrganizationSelection,
  redactedConnection,
  safeSocialWorkspaceKey,
  savePendingSocialOAuthState,
  saveStoredSocialConnection,
  socialConnectionStoreStatus,
  assertCurrentSocialAuthorization,
  savePendingSocialAssetSelection,
  listPendingSocialAssetSelections,
  consumePendingSocialAssetSelection,
  disconnectStoredSocialConnection,
  socialAuthorizationPending,
  finishSocialAuthorization,
  type SocialAssetPage,
  type SocialAppSnapshot,
  type SocialAccountStart,
  type StoredConnection,
  type SocialConsumedAuthorization,
  computeSocialAppSnapshotDigest,
  socialAuthorizationAttemptPlatform,
  socialAuthorizationAttemptStatus,
  prepareSocialConnectionReadFence,
  socialConnectionRef,
  endSocialAuthorizationExecution,
  LegacySocialStorageError,
} from "./social-connection-store.js";
import { CLIENT_PUBLIC_URL } from "../access/public-hosts.js";
import { buildCustomerSocialStatus, type InternalConnectorRow } from "./social-customer-view.js";
import { requestLegacySocialJson } from "./legacy-social-transport.js";
import { assertLegacySocialOperation, legacySocialAuthorizedFetcher, type LegacySocialOperation } from "./legacy-social-operation.js";
import { verifyPinterestAccountIdentity, readLinkedInAuthorizedOrganizations, verifyLinkedInOrganizationAuthorization } from "./legacy-social-provider-identities.js";

export type SocialAnalyticsPlatform = "youtube" | "instagram" | "facebook" | "tiktok" | "x" | "linkedin" | "pinterest";

export type SocialMetric = "reach" | "impressions" | "views" | "likes" | "comments" | "shares" | "saves" | "engagement" | "followers" | "posts";
export type SocialMetrics = Record<"reach" | "impressions" | "engagement" | "followers", number | null>
  & Partial<Record<"views" | "likes" | "comments" | "shares" | "saves" | "posts", number | null>>;
export type SocialMetricDefinition = {
  label: string;
  sourceMetric: string;
  comparisonKey: string;
  period: string;
  aggregatePeriod?: string;
  reportedItems?: number;
  totalItems?: number;
  itemLabel?: string;
};
export type SocialAnalyticsPoint = SocialMetrics & {
  label: string;
  contentId?: string;
  title?: string;
  publishedAt?: string | null;
  url?: string | null;
};

export type SocialAnalyticsSnapshot = SocialMetrics & {
  platform: SocialAnalyticsPlatform;
  // Absent on legacy caches; only a fresh sync can bind an observation to an account.
  accountId?: string;
  connectionUpdatedAt?: string;
  connectionIncarnation?: string;
  connectionRevision?: number;
  posts: number | null;
  schemaVersion: 2;
  seriesKind: "daily" | "content" | "none";
  metricDefinitions: Partial<Record<SocialMetric, SocialMetricDefinition>>;
  source: string;
  provider: string;
  syncedAt: string;
  period: string;
  series: SocialAnalyticsPoint[];
};

type ConnectorDefinition = {
  id: SocialAnalyticsPlatform;
  name: string;
  provider: string;
  configured: (workspaceKey?: string) => boolean;
  required: string[];
  oauthConfigured: () => boolean;
  oauthRequired: string[];
  defaultHandle: string;
  handle: (workspaceKey?: string) => string;
  scopes: string[];
};

type SocialAnalyticsConnectorStatusRow = {
  id: SocialAnalyticsPlatform;
  name: string;
  provider: string;
  loginKind: "oauth_identity" | "oauth_identity_plus_business_assets";
  publishTargetKind: "channel" | "facebook_page" | "instagram_business_account" | "linkedin_organization";
  personalProfilePostingBlocked: boolean;
  targetLabel: string;
  targetId: string;
  targetSafetyCopy: string;
  configured: boolean;
  live: boolean;
  oauthConfigured: boolean;
  oauthRequired: string[];
  defaultHandle: string;
  handle: string;
  scopes: string[];
  analyticsScopes: string[];
  postingScopes: string[];
  crossPostCapable: boolean;
  analyticsReadOnly: boolean;
  postingRequiresApproval: boolean;
  required: string[];
  savedConnection: ReturnType<typeof redactedConnection>;
  authorizationPending: boolean;
  connectionUpdatedAt: string;
  reason: string;
};

const text = (value: unknown) => String(value ?? "").trim();
const number = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};
const cleanHandle = (value: unknown) => text(value).replace(/^@/, "").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 100);
const env = (name: string) => text(process.env[name]);
const firstEnv = (...names: string[]) => names.map(env).find(Boolean) || "";
const defaultHandle = "officialchicagoshots";
// An environment token has no verified workspace/account provenance. Keep the
// values untouched, but do not treat them as installed workspace credentials.
const workspaceEnv = (workspaceKey: string, ...names: string[]) => ["phantomforce", "phantomforce-internal", DEFAULT_SOCIAL_WORKSPACE].includes(workspaceKey)
  ? firstEnv(...names.filter(name => !/(?:ACCESS_TOKEN|BEARER_TOKEN|REFRESH_TOKEN)$/u.test(name))) : "";
const workspaceHandle = (workspaceKey: string) => [DEFAULT_SOCIAL_WORKSPACE, "client-chicagoshots"].includes(workspaceKey) ? defaultHandle : "";
const metaOauthConfigured = () => Boolean(env("META_APP_ID") && env("META_APP_SECRET"));
const socialPlatforms = ["youtube", "instagram", "facebook", "tiktok", "x", "linkedin", "pinterest"] as const;
const base64Url = (input: Buffer) => input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const basicAuth = (clientId: string, clientSecret: string) => `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

function publishTargetKind(platform: SocialAnalyticsPlatform) {
  if (platform === "facebook") return "facebook_page" as const;
  if (platform === "instagram") return "instagram_business_account" as const;
  if (platform === "linkedin") return "linkedin_organization" as const;
  return "channel" as const;
}

function connectionTargetLabel(platform: SocialAnalyticsPlatform, workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const connection = getStoredSocialConnection(platform, workspaceKey);
  if (!connection) return "";
  if (platform === "facebook") return text(connection.pageName || connection.accountName || connection.accountHandle);
  if (platform === "instagram") return text(connection.accountHandle || connection.accountName || connection.pageName);
  return text(connection.accountName || connection.accountHandle);
}

function connectionTargetId(platform: SocialAnalyticsPlatform, workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const connection = getStoredSocialConnection(platform, workspaceKey);
  if (!connection) return "";
  if (platform === "facebook") return text(connection.pageId || connection.accountId);
  if (platform === "instagram") return text(connection.businessAccountId || connection.accountId);
  return text(connection.accountId);
}

function targetSafetyCopy(platform: SocialAnalyticsPlatform) {
  if (platform === "facebook") return "Meta login proves identity, but PhantomForce only stores and posts to Facebook Pages returned by Meta Page access tokens. Personal profile posting is not a selectable target.";
  if (platform === "instagram") return "Instagram is connected through the Meta Page's Instagram business account. Personal Facebook profile posting stays blocked.";
  if (platform === "linkedin") return "LinkedIn posting targets the authorized organization when available, not the person's private profile.";
  return "This channel requires an authorized account token and still stays approval-gated before any external post.";
}

type SocialOAuthSetupProvider = {
  id: SocialAnalyticsPlatform;
  idEnv: string;
  secretEnv: string;
  idLabel: string;
  secretLabel: string;
  consoleUrl: string;
};

const OAUTH_SETUP_PROVIDERS: SocialOAuthSetupProvider[] = [
  { id: "youtube", idEnv: "GOOGLE_OAUTH_CLIENT_ID", secretEnv: "GOOGLE_OAUTH_CLIENT_SECRET", idLabel: "Google client ID", secretLabel: "Google client secret", consoleUrl: "https://console.cloud.google.com/apis/credentials" },
  { id: "instagram", idEnv: "META_APP_ID", secretEnv: "META_APP_SECRET", idLabel: "Meta app ID", secretLabel: "Meta app secret", consoleUrl: "https://developers.facebook.com/apps/" },
  { id: "facebook", idEnv: "META_APP_ID", secretEnv: "META_APP_SECRET", idLabel: "Meta app ID", secretLabel: "Meta app secret", consoleUrl: "https://developers.facebook.com/apps/" },
  { id: "tiktok", idEnv: "TIKTOK_CLIENT_KEY", secretEnv: "TIKTOK_CLIENT_SECRET", idLabel: "TikTok client key", secretLabel: "TikTok client secret", consoleUrl: "https://developers.tiktok.com/apps/" },
  { id: "x", idEnv: "X_CLIENT_ID", secretEnv: "X_CLIENT_SECRET", idLabel: "X client ID", secretLabel: "X client secret", consoleUrl: "https://developer.x.com/en/portal/dashboard" },
  { id: "linkedin", idEnv: "LINKEDIN_CLIENT_ID", secretEnv: "LINKEDIN_CLIENT_SECRET", idLabel: "LinkedIn client ID", secretLabel: "LinkedIn client secret", consoleUrl: "https://www.linkedin.com/developers/apps" },
  { id: "pinterest", idEnv: "PINTEREST_CLIENT_ID", secretEnv: "PINTEREST_CLIENT_SECRET", idLabel: "Pinterest client ID", secretLabel: "Pinterest client secret", consoleUrl: "https://developers.pinterest.com/apps/" },
];

const serverEnvPath = () => resolve(process.env.PHANTOMFORCE_ENV_FILE || process.cwd(), ".env");

function quoteEnvValue(value: string) {
  return JSON.stringify(value);
}

function upsertEnvValues(values: Record<string, string>) {
  const path = serverEnvPath();
  mkdirSync(dirname(path), { recursive: true });
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  const used = new Set<string>();
  const next = lines.map((line) => {
    const match = line.match(/^(\s*)([A-Z0-9_]+)(\s*=).*/);
    if (!match) return line;
    const name = match[2];
    if (!(name in values)) return line;
    used.add(name);
    return `${match[1]}${name}${match[3]}${quoteEnvValue(values[name])}`;
  });
  const missing = Object.entries(values).filter(([name]) => !used.has(name));
  if (missing.length) {
    if (next.length && next[next.length - 1] !== "") next.push("");
    next.push("# PhantomForce social OAuth app credentials");
    for (const [name, value] of missing) next.push(`${name}=${quoteEnvValue(value)}`);
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${next.join("\n").replace(/\n+$/u, "")}\n`, "utf8");
  renameSync(tmp, path);
  Object.assign(process.env, values);
}

const stored = (platform: SocialAnalyticsPlatform, key: string, workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => {
  const connection = getStoredSocialConnection(platform, workspaceKey);
  const value = connection?.[key as keyof typeof connection];
  return typeof value === "string" ? text(value) : "";
};
const firstStored = (platform: SocialAnalyticsPlatform, workspaceKey: string, ...keys: string[]) => keys.map((key) => stored(platform, key, workspaceKey)).find(Boolean) || "";
const hasStoredToken = (platform: SocialAnalyticsPlatform, workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => {
  const connection = getStoredSocialConnection(platform, workspaceKey);
  if (connection?.issuerState === "authorization_exchange") {
    try { if (connection.appDigest !== getLegacySocialApplicationSnapshot(platform).configurationDigest) return false; } catch { return false; }
  }
  return Boolean(connection?.accessToken && (!connection.expiresAt || Date.parse(connection.expiresAt) > Date.now()));
};

const CONNECTORS: ConnectorDefinition[] = [
  {
    id: "youtube",
    name: "YouTube",
    provider: "YouTube Data API",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => hasStoredToken("youtube", workspaceKey),
    required: ["YOUTUBE_API_KEY", "YOUTUBE_CHANNEL_ID or YOUTUBE_CHANNEL_HANDLE"],
    oauthConfigured: () => Boolean(firstEnv("YOUTUBE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_ID") && firstEnv("YOUTUBE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_CLIENT_SECRET")),
    oauthRequired: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "YouTube analytics scopes"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "YOUTUBE_CHANNEL_HANDLE", "SOCIAL_YOUTUBE_HANDLE") || firstStored("youtube", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["youtube.readonly", "yt-analytics.readonly", "youtube.upload"],
  },
  {
    id: "instagram",
    name: "Instagram",
    provider: "Instagram Graph API",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean((workspaceEnv(workspaceKey, "INSTAGRAM_ACCESS_TOKEN") && workspaceEnv(workspaceKey, "INSTAGRAM_BUSINESS_ACCOUNT_ID")) || (hasStoredToken("instagram", workspaceKey) && firstStored("instagram", workspaceKey, "businessAccountId", "accountId"))),
    required: ["INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_BUSINESS_ACCOUNT_ID"],
    oauthConfigured: metaOauthConfigured,
    oauthRequired: ["META_APP_ID", "META_APP_SECRET", "Instagram Business analytics permissions"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "INSTAGRAM_HANDLE", "SOCIAL_INSTAGRAM_HANDLE") || firstStored("instagram", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["instagram_basic", "instagram_manage_insights", "instagram_content_publish", "pages_show_list", "pages_read_engagement", "read_insights"],
  },
  {
    id: "facebook",
    name: "Facebook",
    provider: "Facebook Graph API",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean((workspaceEnv(workspaceKey, "FACEBOOK_PAGE_ACCESS_TOKEN") && workspaceEnv(workspaceKey, "FACEBOOK_PAGE_ID")) || (hasStoredToken("facebook", workspaceKey) && firstStored("facebook", workspaceKey, "pageId", "accountId"))),
    required: ["FACEBOOK_PAGE_ACCESS_TOKEN", "FACEBOOK_PAGE_ID"],
    oauthConfigured: metaOauthConfigured,
    oauthRequired: ["META_APP_ID", "META_APP_SECRET", "Facebook Page analytics permissions"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "FACEBOOK_PAGE_HANDLE", "SOCIAL_FACEBOOK_HANDLE") || firstStored("facebook", workspaceKey, "accountHandle", "pageName", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["pages_show_list", "pages_read_engagement", "read_insights", "pages_manage_posts"],
  },
  {
    id: "tiktok",
    name: "TikTok",
    provider: "TikTok Display API",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean(workspaceEnv(workspaceKey, "TIKTOK_ACCESS_TOKEN") || hasStoredToken("tiktok", workspaceKey)),
    required: ["TIKTOK_ACCESS_TOKEN"],
    oauthConfigured: () => Boolean(env("TIKTOK_CLIENT_KEY") && env("TIKTOK_CLIENT_SECRET")),
    oauthRequired: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TikTok read-only analytics scopes"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "TIKTOK_HANDLE", "SOCIAL_TIKTOK_HANDLE") || firstStored("tiktok", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["user.info.basic", "user.info.profile", "user.info.stats", "video.list", "video.upload", "video.publish"],
  },
  {
    id: "x",
    name: "X",
    provider: "X API v2",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean((workspaceEnv(workspaceKey, "X_BEARER_TOKEN", "TWITTER_BEARER_TOKEN") && workspaceEnv(workspaceKey, "X_USERNAME", "X_HANDLE", "TWITTER_USERNAME")) || (hasStoredToken("x", workspaceKey) && firstStored("x", workspaceKey, "accountHandle", "accountName"))),
    required: ["X_BEARER_TOKEN or TWITTER_BEARER_TOKEN", "X_USERNAME or X_HANDLE"],
    oauthConfigured: () => Boolean(env("X_CLIENT_ID") && env("X_CLIENT_SECRET")),
    oauthRequired: ["X_CLIENT_ID", "X_CLIENT_SECRET", "X OAuth scopes"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "X_USERNAME", "X_HANDLE", "TWITTER_USERNAME", "SOCIAL_X_HANDLE") || firstStored("x", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["tweet.read", "users.read", "offline.access", "tweet.write"],
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    provider: "LinkedIn Marketing API",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean((workspaceEnv(workspaceKey, "LINKEDIN_ACCESS_TOKEN") && workspaceEnv(workspaceKey, "LINKEDIN_ORGANIZATION_ID")) || (hasStoredToken("linkedin", workspaceKey) && firstStored("linkedin", workspaceKey, "accountId"))),
    required: ["LINKEDIN_ACCESS_TOKEN", "LINKEDIN_ORGANIZATION_ID"],
    oauthConfigured: () => Boolean(env("LINKEDIN_CLIENT_ID") && env("LINKEDIN_CLIENT_SECRET")),
    oauthRequired: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "LinkedIn organization permissions"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "LINKEDIN_HANDLE", "SOCIAL_LINKEDIN_HANDLE") || firstStored("linkedin", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["openid", "profile", "r_organization_social", "rw_organization_admin", "w_organization_social"],
  },
  {
    id: "pinterest",
    name: "Pinterest",
    provider: "Pinterest API v5",
    configured: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => Boolean(workspaceEnv(workspaceKey, "PINTEREST_ACCESS_TOKEN") || hasStoredToken("pinterest", workspaceKey)),
    required: ["PINTEREST_ACCESS_TOKEN"],
    oauthConfigured: () => Boolean(env("PINTEREST_CLIENT_ID") && env("PINTEREST_CLIENT_SECRET")),
    oauthRequired: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET", "Pinterest OAuth scopes"],
    defaultHandle,
    handle: (workspaceKey = DEFAULT_SOCIAL_WORKSPACE) => cleanHandle(workspaceEnv(workspaceKey, "PINTEREST_HANDLE", "SOCIAL_PINTEREST_HANDLE") || firstStored("pinterest", workspaceKey, "accountHandle", "accountName")) || workspaceHandle(workspaceKey),
    scopes: ["user_accounts:read", "boards:read", "pins:read", "pins:write"],
  },
];

export function getSocialAnalyticsConnectorStatus(workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const scope = safeSocialWorkspaceKey(workspaceKey);
  const connectors: SocialAnalyticsConnectorStatusRow[] = CONNECTORS.map((connector) => ({
    id: connector.id,
    name: connector.name,
    provider: connector.provider,
    loginKind: connector.id === "facebook" || connector.id === "instagram" || connector.id === "linkedin"
      ? "oauth_identity_plus_business_assets"
      : "oauth_identity",
    publishTargetKind: publishTargetKind(connector.id),
    personalProfilePostingBlocked: connector.id === "facebook" || connector.id === "instagram" || connector.id === "linkedin",
    targetLabel: connectionTargetLabel(connector.id, scope),
    targetId: connectionTargetId(connector.id, scope),
    targetSafetyCopy: targetSafetyCopy(connector.id),
    configured: connector.configured(scope),
    live: connector.configured(scope),
    oauthConfigured: connector.oauthConfigured(),
    oauthRequired: connector.oauthRequired,
    defaultHandle: connector.defaultHandle,
    handle: connector.handle(scope),
    scopes: connector.scopes,
    analyticsScopes: connector.scopes.filter((scope) => /read|readonly|analytics|insights|basic|profile|openid|list|user\.info/i.test(scope)),
    postingScopes: connector.scopes.filter((scope) => /write|upload|publish|posts|manage_posts/i.test(scope)),
    crossPostCapable: false,
    analyticsReadOnly: true,
    postingRequiresApproval: true,
    required: connector.required,
    savedConnection: redactedConnection(getStoredSocialConnection(connector.id, scope)),
    authorizationPending: socialAuthorizationPending(connector.id, scope),
    connectionUpdatedAt: getStoredSocialConnection(connector.id, scope)?.updatedAt || "",
    reason: connector.configured(scope)
      ? "Ready for official read-only analytics sync."
      : connector.oauthConfigured()
        ? "OAuth app credentials exist, but this channel still needs an authorized account token for live analytics."
        : "Connect this channel with OAuth credentials before live analytics or cross-posting can run.",
  }));
  return {
    mode: "official_oauth_required" as const,
    live: connectors.length > 0 && connectors.every((connector) => connector.live),
    anyLive: connectors.some((connector) => connector.live),
    allRequiredLive: connectors.every((connector) => connector.live),
    connectors,
    oauthPreflight: buildSocialOAuthPreflight(scope, connectors),
    secretsExposed: false,
    importFallbackAvailable: true,
    defaultHandle,
    crossPostingRequiresApproval: true,
    postingMode: "approval_gated" as const,
    tokenStore: socialConnectionStoreStatus(scope),
  };
}

/* ------------------------------------------------------------------------
   P0: customer-safe status + feature flag + super-admin diagnostics.

   SOCIAL_CONNECT_V2 gates the sanitized customer projection. It defaults ON
   but can be flipped OFF (env SOCIAL_CONNECT_V2="0") as a reversible rollback
   that returns the legacy status WITHOUT ever restoring a customer credential
   form. Rollback removes the new customer projection, not the safety.
   ------------------------------------------------------------------------ */
export function socialConnectV2Enabled(): boolean {
  const raw = env("SOCIAL_CONNECT_V2").toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

/** Whether a specific provider is rolled out (per-provider flag, defaults to
    the global flag). SOCIAL_CONNECT_V2_DISABLED="tiktok,x" disables those. */
export function socialProviderRolledOut(platform: SocialAnalyticsPlatform): boolean {
  if (!socialConnectV2Enabled()) return false;
  const disabled = env("SOCIAL_CONNECT_V2_DISABLED").toLowerCase().split(/[,\s]+/).filter(Boolean);
  return !disabled.includes(platform);
}

/**
 * The ONLY status shape an ordinary workspace user is allowed to receive.
 * Contains no credentials, tokens, redirect/callback URLs, console URLs, or
 * environment-variable names — enforced by assertNoForbiddenKeys inside
 * buildCustomerSocialStatus. A saved public handle never counts as connected.
 */
export function getCustomerSocialConnectionStatus(workspaceKey = DEFAULT_SOCIAL_WORKSPACE) {
  const scope = safeSocialWorkspaceKey(workspaceKey);
  const assetSelections = listPendingSocialAssetSelections(scope);
  const rows: InternalConnectorRow[] = CONNECTORS.map((connector) => {
    const connection = getStoredSocialConnection(connector.id, scope);
    const hasToken = Boolean(connection && (connection as { accessToken?: string }).accessToken);
    const scopes = (connection?.scopes || []) as string[];
    const permissions = socialCapabilities(connector.id, scopes);
    const analyticsReady = hasToken && permissions.analyticsReady;
    const publishReady = hasToken && permissions.publishReady;
    const requiresAssetSelection = connector.id === "facebook" || connector.id === "instagram" || connector.id === "linkedin" || connector.id === "pinterest";
    const assetSelected = Boolean(connectionTargetId(connector.id, scope));
    // A typed handle that is not backed by a stored token is a public reference only.
    const typedHandle = !hasToken ? cleanHandle(connector.handle(scope)) : "";
    return {
      id: connector.id,
      name: connector.name,
      oauthConfigured: socialProviderRolledOut(connector.id) && connector.oauthConfigured(),
      live: connector.configured(scope),
      handle: connector.handle(scope),
      typedHandleReference: typedHandle && typedHandle !== defaultHandle ? typedHandle : "",
      assetSelectionPending: assetSelections.some((selection) => selection.platform === connector.id),
      authorizationPending: socialAuthorizationPending(connector.id, scope),
      connectionUpdatedAt: connection?.updatedAt || "",
      savedConnection: hasToken
        ? {
            connected: true,
            accountName: text(connection?.accountName),
            accountHandle: text(connection?.accountHandle),
            avatarUrl: text((connection as { avatarUrl?: string } | null)?.avatarUrl),
            selectedAssetName: connectionTargetLabel(connector.id, scope),
            tokenExpired: connection?.expiresAt ? new Date(connection.expiresAt).getTime() < Date.now() : false,
            reauthRequired: Boolean((connection as { reauthRequired?: boolean } | null)?.reauthRequired),
            degraded: Boolean((connection as { degraded?: boolean } | null)?.degraded),
            grantedScopes: scopes,
            verifiedIdentity: Boolean(connection?.accountId || connection?.accountHandle || connection?.accountName),
            requiresAssetSelection,
            assetSelected,
            analyticsReady,
            publishReady,
            providerReviewPending: false,
          }
        : null,
    };
  });
  return { ...buildCustomerSocialStatus(rows), asset_selections: assetSelections };
}

export function getGenericSocialProviderAccounts(workspaceKey: string, platform: SocialAnalyticsPlatform) {
  if (!["tiktok", "x", "linkedin", "pinterest"].includes(platform)) throw new LegacySocialStorageError("SOCIAL_NATIVE_CONNECTION_REQUIRED",409);
  const connector = CONNECTORS.find(row => row.id === platform)!;
  const globallyAvailable = socialProviderRolledOut(platform) && connector.oauthConfigured();
  // These are saved workspace labels, not evidence of current authorization.
  // Keep them as bounded plain text; the customer renderer escapes its HTML
  // context, so pre-encoding here would corrupt names and double-escape them.
  const savedLabel = (value:unknown) => Array.from(text(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu," ").replace(/\s+/gu," ").trim()).slice(0,256).join("");
  const accounts = listStoredSocialAccounts(workspaceKey, platform).map(connection => {
    const displayName=savedLabel(connection.accountName),username=savedLabel(connection.accountHandle),selectedAssetName=displayName||username||savedLabel(connection.accountId);
    const granted = connection.scopes || [], permissions = socialCapabilities(platform, granted), hasToken = Boolean(connection.accessToken);
    let appCurrent = false, canReconnect = false; try { const app=getLegacySocialApplicationSnapshot(platform); appCurrent = connection.appDigest === app.configurationDigest;
      canReconnect = connection.accountIdentity ? connection.accountIdentity.clientId === app.clientId : connection.issuerState === "authorization_exchange" && appCurrent && Boolean(connection.accountId); } catch {}
    const projected = buildCustomerSocialStatus([{ id: platform, name: connector.name, oauthConfigured: globallyAvailable, live: hasToken,
      handle: cleanHandle(connection.accountHandle || connection.accountName), connectionUpdatedAt: connection.updatedAt,
      savedConnection: { connected: hasToken, accountName: text(connection.accountName), accountHandle: text(connection.accountHandle), selectedAssetName: text(connection.accountName),
        tokenExpired: Boolean(connection.expiresAt && Date.parse(connection.expiresAt) <= Date.now()), reauthRequired: connection.issuerState !== "authorization_exchange" || !appCurrent,
        grantedScopes: granted, verifiedIdentity: Boolean(connection.accountId), requiresAssetSelection: platform === "linkedin" || platform === "pinterest", assetSelected: Boolean(connection.accountId),
        analyticsReady: permissions.analyticsReady, publishReady: false } }]).providers[0];
    return { ...projected, displayName, username, selectedAssetName, connectionId: connection.incarnation, revision: connection.revision, accountId: text(connection.accountId), provider: platform, canReconnect,
      ...(!canReconnect?{reconnectReason:"The original account context needs review. This saved connection was preserved."}:{}),
      inboxState: "not_supported" as const, publishingState: "external_executor_required" as const };
  });
  return { provider: platform, name: connector.name, globallyAvailable, accounts, capacity: socialAccountCapacity(platform, workspaceKey) };
}

function socialCapabilities(platform: SocialAnalyticsPlatform, scopes: string[]) {
  const granted = new Set(scopes.map((scope) => scope.replace(/^https:\/\/www.googleapis.com\/auth\//, "")));
  const all = (...required: string[]) => required.every((scope) => granted.has(scope));
  const requirements = {
    youtube: { analyticsReady: all("youtube.readonly"), publishReady: all("youtube.upload") },
    instagram: { analyticsReady: all("instagram_basic", "instagram_manage_insights"), publishReady: all("instagram_basic", "instagram_content_publish") },
    facebook: { analyticsReady: all("pages_read_engagement", "read_insights"), publishReady: all("pages_manage_posts") },
    tiktok: { analyticsReady: all("user.info.basic", "user.info.stats", "video.list"), publishReady: all("video.publish") },
    x: { analyticsReady: all("tweet.read", "users.read"), publishReady: all("tweet.write") },
    linkedin: { analyticsReady: all("r_organization_social"), publishReady: all("w_organization_social") },
    pinterest: { analyticsReady: all("user_accounts:read", "pins:read"), publishReady: all("pins:write") },
  };
  return requirements[platform];
}

/**
 * Super-admin diagnostics — keeps operational fields (redirect URI, whether
 * credentials are present) but NEVER the secret values themselves. Restricted
 * to authenticated super-admins at the route layer.
 */
export function getSuperAdminSocialDiagnostics() {
  return {
    featureFlagEnabled: socialConnectV2Enabled(),
    canonicalCallbackBase: `${CLIENT_PUBLIC_URL}/app/social-callback.html`,
    providers: CONNECTORS.map((connector) => {
      const setup = OAUTH_SETUP_PROVIDERS.find((s) => s.id === connector.id);
      return {
        provider: connector.id,
        name: connector.name,
        globallyEnabled: socialProviderRolledOut(connector.id),
        credentialsPresent: connector.oauthConfigured(), // boolean only, never the value
        redirectUri: requiredOAuthRedirectUri(connector.id),
        requiredEnvNames: setup ? [setup.idEnv, setup.secretEnv] : [], // names, not values
        sandboxOrProduction: env("NODE_ENV") === "production" ? "production" : "sandbox",
        lastConnectionTestAt: "",
        sanitizedErrorReason: "",
      };
    }),
  };
}

function setupProfileForPlatform(platform: SocialAnalyticsPlatform) {
  return OAUTH_SETUP_PROVIDERS.find((setup) => setup.id === platform)
    || (platform === "facebook" ? OAUTH_SETUP_PROVIDERS.find((setup) => setup.id === "instagram") : undefined);
}

function nextOAuthAction(connector: SocialAnalyticsConnectorStatusRow) {
  if (connector.configured) return {
    step: "sync_live_feed",
    label: "Sync live feed",
    detail: "The account is authorized. Pull official read-only metrics now.",
  };
  if (connector.oauthConfigured) return {
    step: "connect_signed_in_account",
    label: "Connect account",
    detail: "Open the provider OAuth screen in the signed-in browser and approve this workspace.",
  };
  return {
    step: "setup_provider_app",
    label: "Set up provider app",
    detail: "Add this platform app's client ID and secret once. Then every workspace can authorize accounts with OAuth.",
  };
}

function buildSocialOAuthPreflight(
  workspaceKey: string,
  connectors: SocialAnalyticsConnectorStatusRow[],
) {
  const platforms = connectors.map((connector) => {
    const setup = setupProfileForPlatform(connector.id);
    const next = nextOAuthAction(connector);
    return {
      id: connector.id,
      name: connector.name,
      provider: connector.provider,
      oauthAppReady: connector.oauthConfigured,
      accountAuthorized: connector.configured,
      liveSyncReady: connector.configured,
      canStartOAuth: connector.oauthConfigured && !connector.configured,
      canSync: connector.configured,
      nextAction: next.step,
      nextLabel: next.label,
      nextDetail: next.detail,
      callbackUrl: requiredOAuthRedirectUri(connector.id),
      consoleUrl: setup?.consoleUrl || "",
      loginKind: connector.loginKind,
      publishTargetKind: connector.publishTargetKind,
      personalProfilePostingBlocked: connector.personalProfilePostingBlocked,
      targetLabel: connector.targetLabel,
      targetId: connector.targetId,
      targetSafetyCopy: connector.targetSafetyCopy,
      missingAppEnv: setup ? [
        ...(env(setup.idEnv) ? [] : [setup.idEnv]),
        ...(env(setup.secretEnv) ? [] : [setup.secretEnv]),
      ] : [],
      analyticsScopes: connector.analyticsScopes,
      postingScopes: connector.postingScopes,
      postingRequiresApproval: true,
    };
  });
  const oauthAppReadyCount = platforms.filter((platform) => platform.oauthAppReady).length;
  const accountAuthorizedCount = platforms.filter((platform) => platform.accountAuthorized).length;
  const liveSyncReadyCount = platforms.filter((platform) => platform.liveSyncReady).length;
  return {
    workspaceKey,
    signedInBrowserOAuth: true,
    browserSessionRead: false,
    secretsExposed: false,
    redirectUri: requiredOAuthRedirectUri("youtube"),
    recommendedRedirectUri: `${CLIENT_PUBLIC_URL}/app/social-callback.html`,
    oauthAppReadyCount,
    accountAuthorizedCount,
    liveSyncReadyCount,
    totalCount: platforms.length,
    postingMode: "approval_gated" as const,
    nextGlobalAction: liveSyncReadyCount
      ? "sync_live_feed"
      : oauthAppReadyCount
        ? "connect_signed_in_account"
        : "setup_provider_apps",
    nextGlobalLabel: liveSyncReadyCount
      ? "Sync live feed"
      : oauthAppReadyCount
        ? "Connect accounts"
        : "Set up provider apps",
    platforms,
  };
}

export function getSocialOAuthSetupStatus() {
  const redirectUri = requiredOAuthRedirectUri("youtube");
  const providers = OAUTH_SETUP_PROVIDERS.map((setup) => {
    const connector = CONNECTORS.find((item) => item.id === setup.id);
    const idSet = Boolean(env(setup.idEnv));
    const secretSet = Boolean(env(setup.secretEnv));
    return {
      id: setup.id,
      name: connector?.name || setup.id,
      provider: connector?.provider || setup.id,
      oauthConfigured: Boolean(connector?.oauthConfigured()),
      idEnv: setup.idEnv,
      secretEnv: setup.secretEnv,
      idLabel: setup.idLabel,
      secretLabel: setup.secretLabel,
      consoleUrl: setup.consoleUrl,
      idSet,
      secretSet,
      missing: [
        ...(idSet ? [] : [setup.idEnv]),
        ...(secretSet ? [] : [setup.secretEnv]),
      ],
      scopes: connector?.scopes || [],
      callbackUrl: requiredOAuthRedirectUri(setup.id),
    };
  });
  const uniqueProviders = providers.filter((provider, index, all) => (
    provider.id !== "facebook" || !all.some((item, itemIndex) => itemIndex < index && item.id === "instagram")
  ));
  return {
    ok: true as const,
    envFile: serverEnvPath(),
    redirectUri,
    recommendedRedirectUri: `${CLIENT_PUBLIC_URL}/app/social-callback.html`,
    providers: uniqueProviders,
    readyCount: uniqueProviders.filter((provider) => provider.oauthConfigured).length,
    totalCount: uniqueProviders.length,
    secretsExposed: false,
  };
}

export function saveSocialOAuthSetup(input: {
  platform?: unknown;
  clientId?: unknown;
  clientSecret?: unknown;
  redirectUri?: unknown;
}) {
  const platform = text(input.platform).toLowerCase() as SocialAnalyticsPlatform;
  if (!isSocialAnalyticsPlatform(platform)) throw new Error("Choose a supported social platform.");
  const setup = OAUTH_SETUP_PROVIDERS.find((item) => item.id === platform);
  if (!setup) throw new Error("That social platform does not have an OAuth setup profile.");
  const values: Record<string, string> = {};
  const clientId = text(input.clientId);
  const clientSecret = text(input.clientSecret);
  const redirectUri = text(input.redirectUri);
  if (clientId) values[setup.idEnv] = clientId;
  if (clientSecret) values[setup.secretEnv] = clientSecret;
  if (redirectUri) values[`${setup.id.toUpperCase()}_OAUTH_REDIRECT_URI`] = redirectUri;
  if (!Object.keys(values).length) throw new Error("Paste at least one OAuth app value before saving.");
  upsertEnvValues(values);
  return getSocialOAuthSetupStatus();
}

export function isSocialAnalyticsPlatform(value: unknown): value is SocialAnalyticsPlatform {
  return typeof value === "string" && socialPlatforms.includes(value as SocialAnalyticsPlatform);
}

// Use the canonical authenticated app for new authorizations. Explicit registered
// provider overrides still win; in-flight callbacks keep their saved redirect URI.
function requiredOAuthRedirectUri(platform: SocialAnalyticsPlatform) {
  const specific = env(`${platform.toUpperCase()}_OAUTH_REDIRECT_URI`);
  const social = env("SOCIAL_OAUTH_REDIRECT_URI");
  return specific || social || `${CLIENT_PUBLIC_URL}/app/social-callback.html`;
}

function oauthState(platform: SocialAnalyticsPlatform) {
  return base64Url(randomBytes(32));
}

function pkcePair() {
  const verifier = base64Url(randomBytes(48));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function scopeValue(platform: SocialAnalyticsPlatform, scopes: string[]) {
  if (platform === "youtube") {
    return [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ].join(" ");
  }
  if (platform === "tiktok") return scopes.join(",");
  return scopes.join(" ");
}

export function getLegacySocialApplicationSnapshot(platform: SocialAnalyticsPlatform): SocialAppSnapshot {
  const connector = CONNECTORS.find(item => item.id === platform), setup = setupProfileForPlatform(platform);
  if (!connector || !setup || !connector.oauthConfigured()) throw Object.assign(new Error("Configure the social provider application before sign-in."), { code: "SOCIAL_CONFIGURATION", statusCode: 409 });
  const protocols: Record<SocialAnalyticsPlatform,string> = { youtube: "legacy_youtube_oauth2", facebook: "legacy_facebook_oauth2", instagram: "legacy_instagram_facebook_login", tiktok: "tiktok_oauth_login_kit", x: "x_oauth2_pkce", linkedin: "linkedin_organization_oauth2", pinterest: "pinterest_oauth2" };
  const omitted: Partial<Record<SocialAnalyticsPlatform,string[]>> = { tiktok: ["video.upload","video.publish"], x: ["tweet.write"], linkedin: ["w_organization_social"], pinterest: ["pins:write"] };
  const extra: Record<string,string> = {};
  if (platform === "facebook" || platform === "instagram") extra.graphVersion = env("META_GRAPH_VERSION") || "v21.0";
  if (platform === "linkedin") extra.linkedinVersion = env("LINKEDIN_API_VERSION") || "202609";
  const value = { platform, protocol: protocols[platform], clientId: platform === "youtube" ? firstEnv("YOUTUBE_OAUTH_CLIENT_ID","GOOGLE_OAUTH_CLIENT_ID") : env(setup.idEnv),
    clientSecret: platform === "youtube" ? firstEnv("YOUTUBE_OAUTH_CLIENT_SECRET","GOOGLE_OAUTH_CLIENT_SECRET") : env(setup.secretEnv), redirectUri: requiredOAuthRedirectUri(platform),
    scopes: connector.scopes.filter(scope => !omitted[platform]?.includes(scope)), extra };
  return { ...value, configurationDigest: computeSocialAppSnapshotDigest(value) };
}
function operationAdmission(operation: LegacySocialOperation, scope: string, app?: SocialAppSnapshot) {
  return async () => { await operation.admit(); assertLegacySocialOperation(operation,scope);
    if (app && getLegacySocialApplicationSnapshot(app.platform).configurationDigest !== app.configurationDigest) throw new LegacySocialStorageError("SOCIAL_APP_CHANGED",409); };
}
export async function createSocialOAuthStart(platform: SocialAnalyticsPlatform, workspaceKey: string, operation: LegacySocialOperation, account?: SocialAccountStart) {
  const scope = safeSocialWorkspaceKey(workspaceKey);
  const app = getLegacySocialApplicationSnapshot(platform), admit = operationAdmission(operation,scope,app); await admit();
  const connector = CONNECTORS.find((item) => item.id === platform);
  if (!connector) throw new Error("Unsupported social platform.");
  if (!connector.oauthConfigured()) {
    throw new Error(`${connector.name} OAuth app is not configured. Missing: ${connector.oauthRequired.join(", ")}.`);
  }
  const redirectUri = app.redirectUri;
  if (!redirectUri) {
    throw new Error(`${connector.name} OAuth needs ${platform.toUpperCase()}_OAUTH_REDIRECT_URI or SOCIAL_OAUTH_REDIRECT_URI.`);
  }
  let state = oauthState(platform);
  let pkce = platform === "x" ? pkcePair() : null;
  const attempt = await savePendingSocialOAuthState(state, platform, { ...(pkce ? { codeVerifier: pkce.verifier } : {}), workspaceKey: scope, redirectUri,
    actorId: operation.actor.actorId, sessionId: operation.actor.sessionId, app, admit, ...(account ? { account } : {}) });
  if (attempt.state) state = attempt.state;
  if (platform === "x" && attempt.phase === "pending" && attempt.codeVerifier) pkce = { verifier: attempt.codeVerifier, challenge: createHash("sha256").update(attempt.codeVerifier).digest("base64url") };
  const scopes = scopeValue(platform, app.scopes);
  let authorizationUrl = "";
  if (platform === "youtube") {
    authorizationUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      scope: scopes,
      state,
    })}`;
  } else if (platform === "instagram" || platform === "facebook") {
    authorizationUrl = `https://www.facebook.com/${app.extra?.graphVersion || "v21.0"}/dialog/oauth?${new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes,
      state,
    })}`;
  } else if (platform === "tiktok") {
    authorizationUrl = `https://www.tiktok.com/v2/auth/authorize/?${new URLSearchParams({
      client_key: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes,
      state,
    })}`;
  } else if (platform === "x") {
    authorizationUrl = `https://x.com/i/oauth2/authorize?${new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes,
      state,
      code_challenge: pkce?.challenge || "",
      code_challenge_method: "S256",
    })}`;
  } else if (platform === "linkedin") {
    authorizationUrl = `https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes,
      state,
    })}`;
  } else {
    authorizationUrl = `https://www.pinterest.com/oauth/?${new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes,
      state,
    })}`;
  }

  return {
    platform,
    provider: connector.provider,
    authorizationUrl,
    redirectUri,
    scopes: app.scopes,
    state,
    attemptId: attempt.attemptId,
    attemptVersion: attempt.attemptVersion,
    phase: attempt.phase,
    ...(attempt.connectionId ? { connectionId: attempt.connectionId, intent: attempt.intent } : {}),
    expiresAt: Date.parse(attempt.expiresAt),
    callbackOrigin: new URL(redirectUri).origin,
    handle: account ? (account.connectionId ? getStoredSocialConnection(platform, scope, account.connectionId)?.accountHandle || "" : "") : connector.handle(scope),
    readOnlyAnalytics: true,
    crossPostingRequiresApproval: true,
    storesSecretsInBrowser: false,
  };
}

const tokenExchangeStarts = new WeakMap<object,number>();
function tokenExpiry(expiresIn: unknown,payload:object) {
  const startedAt=tokenExchangeStarts.get(payload),deadline=typeof startedAt==="number"&&typeof expiresIn==="number"?startedAt+expiresIn*1000:NaN;
  if (typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn <= 0 || !Number.isSafeInteger(deadline) || deadline > 8640000000000000 || deadline<=Date.now()) throw Object.assign(new Error("The provider token expiry could not be verified."),{code:"SOCIAL_PROVIDER_REJECTED",statusCode:502});
  return new Date(deadline).toISOString();
}

async function exchangeToken(fetcher: typeof fetch, url: string, body: URLSearchParams, headers: Record<string, string> = {}) {
  const startedAt=Date.now(),payload=await requestLegacySocialJson(fetcher, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
  tokenExchangeStarts.set(payload,startedAt);return payload;
}

function grantedScopes(value: unknown): string[] {
  const scopes = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : [];
  return [...new Set(scopes.filter((scope): scope is string => typeof scope === "string" && Boolean(scope.trim())).map((scope) => scope.trim()))];
}

async function saveMetaPage(platform: "facebook" | "instagram", page: SocialAssetPage, scope: string, scopes: string[], expiresAt: string | undefined, context: Parameters<typeof saveStoredSocialConnection>[3]) {
  if (platform === "instagram" && !page.instagramId) throw new Error("Choose a Page linked to an Instagram professional account.");
  return saveStoredSocialConnection(platform, {
    provider: platform === "instagram" ? "Instagram Graph API" : "Facebook Graph API",
    accessToken: page.accessToken, expiresAt, pageId: page.id, pageName: page.name,
    accountId: platform === "instagram" ? page.instagramId : page.id,
    businessAccountId: platform === "instagram" ? page.instagramId : undefined,
    accountName: platform === "instagram" ? page.instagramUsername || page.name : page.name,
    accountHandle: cleanHandle(platform === "instagram" ? page.instagramUsername : page.name), scopes,
    metadata: { source: "meta_explicit_page_connection" },
  }, scope,context);
}

export async function selectSocialOAuthAsset(platform: SocialAnalyticsPlatform, selectionId: string, pageId: string, workspaceKey: string, operation: LegacySocialOperation) {
  if (platform !== "facebook" && platform !== "instagram") throw new Error("This provider does not use Page selection.");
  const app = getLegacySocialApplicationSnapshot(platform), admit = operationAdmission(operation,workspaceKey,app); await admit();
  const context = {actor:operation.actor,appDigest:app.configurationDigest,admit};
  const selected = await consumePendingSocialAssetSelection(platform, selectionId, pageId, workspaceKey,context);
  const connected = await saveMetaPage(platform, selected.page, selected.workspaceKey, selected.scopes, selected.tokenExpiresAt,{...context,authorization:selected.authorization});
  return { platform, tenant_id: selected.workspaceKey, type: "connected" as const, connected };
}

export async function disconnectSocialOAuth(platform: SocialAnalyticsPlatform, workspaceKey: string, operation: LegacySocialOperation, target?: { connectionId: string; expectedRevision: number }) {
  const admit = operationAdmission(operation,workspaceKey); await admit(); const current = getStoredSocialConnection(platform,workspaceKey,target?.connectionId);
  if (target && (!current || current.revision !== target.expectedRevision)) throw new LegacySocialStorageError("SOCIAL_CONFLICT",409);
  return disconnectStoredSocialConnection(platform, workspaceKey,{actor:operation.actor,admit,expected:current ? socialConnectionRef(current,workspaceKey) : null,...(target ? {connectionId:target.connectionId} : {})});
}

export async function completeSocialOAuthCallback(query: Record<string, unknown>, operation: LegacySocialOperation, fetcher: typeof fetch = fetch) {
  const state = text(query.state);
  const code = text(query.code);
  if (!/^[A-Za-z0-9_-]{43}$/u.test(state) || typeof query.attemptId !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(query.attemptId) || !/^[\x21-\x7e]{1,8192}$/u.test(code)) throw Object.assign(new Error("Check the social authorization response."),{code:"SOCIAL_INPUT",statusCode:400});
  await operation.admit(); assertLegacySocialOperation(operation,operation.actor.tenantId);
  const platform = socialAuthorizationAttemptPlatform(query.attemptId,operation.actor), scope = operation.actor.tenantId;
  const app = getLegacySocialApplicationSnapshot(platform), admit = operationAdmission(operation,scope,app); await admit();
  const pending = await consumePendingSocialOAuthState(state,{actor:operation.actor,appDigest:app.configurationDigest,admit,expectedAttemptId:query.attemptId});
  let credentialDeadline=Infinity;
  const credentialAdmit=async()=>{await admit();if(Date.now()>=credentialDeadline)throw new LegacySocialStorageError("SOCIAL_TOKEN_EXPIRED",409);};
  const exchangedExpiry=(payload:any,field="expires_in")=>{const value=tokenExpiry(payload?.[field],payload);credentialDeadline=Math.min(credentialDeadline,Date.parse(value));return value;};
  const context = {actor:operation.actor,authorization:pending,appDigest:app.configurationDigest,admit:credentialAdmit};
  const assertCurrent = () => { assertLegacySocialOperation(operation,scope); assertCurrentSocialAuthorization(pending,{actor:operation.actor,appDigest:app.configurationDigest}); };
  const network = legacySocialAuthorizedFetcher(operation,fetcher);
  fetcher = async(input,init) => { await admit(); assertCurrent(); const response = await network(input,init);
    try { await admit(); assertCurrent(); return response; }
    catch(error) { try { void response.body?.cancel().catch(()=>undefined); } catch {} throw error; } };
  try {
  if (query.error || query.error_description) throw new Error("Provider authorization was not completed. Start the connection again.");
  if (!code) throw new Error("OAuth callback is missing its authorization code.");
  const redirectUri = pending.redirectUri;
  if (!redirectUri) throw new Error("OAuth redirect URI is not configured.");

  if (platform === "youtube") {
    const payload = await exchangeToken(fetcher, "https://oauth2.googleapis.com/token", new URLSearchParams({
      client_id: pending.app.clientId,
      client_secret: pending.app.clientSecret || "",
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }));
    const accessToken = text(payload?.access_token);
    if (!accessToken) throw new Error("Google did not return an access token.");
    const channel = await requestJson(
      fetcher,
      "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true",
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const item = channel?.items?.[0];
    if (!text(item?.id)) throw new Error("No authorized YouTube channel was returned.");
    assertCurrent();
    const saved = await saveStoredSocialConnection("youtube", {
      provider: "YouTube Data API",
      accessToken,
      refreshToken: text(payload?.refresh_token) || undefined,
      expiresAt: exchangedExpiry(payload),
      accountId: text(item?.id),
      accountName: text(item?.snippet?.title),
      accountHandle: cleanHandle(item?.snippet?.customUrl || item?.snippet?.handle),
      scopes: grantedScopes(payload?.scope),
    }, scope,context);
    return { platform, tenant_id: scope, type: "connected" as const, connected: saved };
  }

  if (platform === "instagram" || platform === "facebook") {
    const version = pending.app.extra?.graphVersion || "v21.0";
    const tokenUrl = `https://graph.facebook.com/${version}/oauth/access_token?${new URLSearchParams({
      client_id: pending.app.clientId,
      client_secret: pending.app.clientSecret || "",
      redirect_uri: redirectUri,
      code,
    })}`;
    const exchangeStartedAt=Date.now(),tokenPayload = await requestJson(fetcher, tokenUrl);tokenExchangeStarts.set(tokenPayload,exchangeStartedAt);
    const userAccessToken = text(tokenPayload?.access_token);
    if (!userAccessToken) throw new Error("Meta did not return an access token.");
    const headers = { Authorization: `Bearer ${userAccessToken}` };
    const permissions = await requestJson(fetcher, `https://graph.facebook.com/${version}/me/permissions`, { headers });
    const scopes = grantedScopes((Array.isArray(permissions?.data) ? permissions.data : []).filter((entry: any) => entry?.status === "granted").map((entry: any) => entry.permission));
    const pages: SocialAssetPage[] = [];
    let after = "";
    for (let batch = 0; batch < 5; batch += 1) {
      const query = new URLSearchParams({ fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", ...(after ? { after } : {}) });
      const accounts = await requestJson(fetcher, `https://graph.facebook.com/${version}/me/accounts?${query}`, { headers });
      for (const page of Array.isArray(accounts?.data) ? accounts.data : []) {
        if (!text(page?.id) || !text(page?.access_token) || (platform === "instagram" && !text(page?.instagram_business_account?.id))) continue;
        if (!pages.some((item) => item.id === text(page.id))) pages.push({ id: text(page.id), name: text(page.name), accessToken: text(page.access_token),
          instagramId: text(page.instagram_business_account?.id) || undefined, instagramUsername: text(page.instagram_business_account?.username) || undefined });
      }
      if (!accounts?.paging?.next) break;
      after = text(accounts.paging?.cursors?.after);
      if (!after || batch === 4) throw new Error("Too many business Pages were returned. Limit the Pages shared during authorization and try again.");
    }
    if (!pages.length) throw new Error(platform === "instagram" ? "No authorized Page with a linked Instagram professional account was returned." : "No authorized Facebook Page was returned.");
    assertCurrent();
    const expiresAt = exchangedExpiry(tokenPayload);
    if (pages.length > 1) {
      const selection = await savePendingSocialAssetSelection({ platform, workspaceKey: scope, authorizationVersion: pending.authorizationVersion!, pages, scopes, tokenExpiresAt: expiresAt },context);
      return { platform, tenant_id: scope, type: "asset_selection_required" as const, connected: null, selection };
    }
    const connected = await saveMetaPage(platform, pages[0], scope, scopes, expiresAt,context);
    return { platform, tenant_id: scope, type: "connected" as const, connected };
  }

  if (platform === "tiktok") {
    const payload = await exchangeToken(fetcher, "https://open.tiktokapis.com/v2/oauth/token/", new URLSearchParams({
      client_key: pending.app.clientId,
      client_secret: pending.app.clientSecret || "",
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }));
    const accessToken = text(payload?.access_token);
    if (!accessToken || payload?.token_type !== "Bearer" && payload?.token_type !== "bearer" || !text(payload?.open_id)) throw new Error("TikTok did not verify the token purpose and account identity.");
    const scopes = grantedScopes(payload?.scope);
    if (!scopes.includes("user.info.basic")) throw new Error("TikTok account identity permission was not granted.");
    const fields = ["open_id", "union_id", "avatar_url", "display_name", ...(scopes.includes("user.info.profile") ? ["username"] : [])];
    const profile = await requestJson(fetcher, `https://open.tiktokapis.com/v2/user/info/?fields=${fields.join(",")}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const user = profile?.data?.user || {};
    if (profile?.error?.code !== "ok" || !text(user?.open_id) || user.open_id !== payload.open_id) throw new Error("TikTok did not verify the exact exchanged account identity.");
    assertCurrent();
    const saved = await saveStoredSocialConnection("tiktok", {
      provider: "TikTok Display API",
      accessToken,
      refreshToken: text(payload?.refresh_token) || undefined,
      expiresAt: exchangedExpiry(payload),
      ...(text(payload?.refresh_token) ? {refreshExpiresAt:exchangedExpiry(payload,"refresh_expires_in")} : {}),
      accountId: text(user?.open_id || payload?.open_id),
      accountName: text(user?.display_name || user?.username),
      accountHandle: cleanHandle(user?.username || user?.display_name),
      scopes,
      metadata: { source: "tiktok_oauth_login_kit" },
    }, scope,context);
    return { platform, tenant_id: scope, type: "connected" as const, connected: saved };
  }

  if (platform === "x") {
    if (!pending.codeVerifier) throw new Error("X OAuth callback is missing the server PKCE verifier. Start the connection again.");
    const clientId = pending.app.clientId;
    const clientSecret = pending.app.clientSecret || "";
    if (!clientId || !clientSecret) throw new Error("X OAuth needs X_CLIENT_ID and X_CLIENT_SECRET in server/.env.");
    const payload = await exchangeToken(
      fetcher,
      "https://api.x.com/2/oauth2/token",
      new URLSearchParams({
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code_verifier: pending.codeVerifier,
      }),
      { Authorization: basicAuth(clientId, clientSecret) },
    );
    const accessToken = text(payload?.access_token);
    if (!accessToken) throw new Error("X did not return an access token.");
    const me = await requestJson(fetcher, "https://api.x.com/2/users/me?user.fields=username,name,public_metrics", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const user = me?.data || {};
    if (!text(user?.id)) throw new Error("X did not verify an account identity.");
    assertCurrent();
    const saved = await saveStoredSocialConnection("x", {
      provider: "X API v2",
      accessToken,
      refreshToken: text(payload?.refresh_token) || undefined,
      expiresAt: exchangedExpiry(payload),
      accountId: text(user?.id),
      accountName: text(user?.name || user?.username),
      accountHandle: cleanHandle(user?.username),
      scopes: grantedScopes(payload?.scope),
      metadata: { source: "x_oauth2_pkce" },
    }, scope,context);
    return { platform, tenant_id: scope, type: "connected" as const, connected: saved };
  }

  if (platform === "linkedin") {
    const payload = await exchangeToken(fetcher, "https://www.linkedin.com/oauth/v2/accessToken", new URLSearchParams({ client_id: pending.app.clientId, client_secret: pending.app.clientSecret || "", code,
      grant_type: "authorization_code", redirect_uri: redirectUri }));
    const accessToken = text(payload?.access_token); if (!accessToken) throw new Error("LinkedIn did not return an access token.");
    const tokenExpiresAt = exchangedExpiry(payload), discovery = await readLinkedInAuthorizedOrganizations({ fetcher, accessToken, apiVersion: pending.app.extra?.linkedinVersion || "202609", admit: credentialAdmit });
    const attempt = await saveLinkedInOrganizationSelection({ accessToken, ...(text(payload?.refresh_token) ? { refreshToken: text(payload.refresh_token) } : {}), scopes: grantedScopes(payload?.scope), tokenExpiresAt,
      organizations: discovery.organizations.map(organization => ({ ...organization })), verifiedAt: discovery.verifiedAt }, context);
    return { platform, tenant_id: scope, type: "organization_selection_required" as const, attempt };
  }

  if (platform === "pinterest") {
    /* Pinterest v5 token exchange authenticates the app with HTTP Basic
       (client_id:client_secret), not form fields. */
    const clientId = pending.app.clientId;
    const clientSecret = pending.app.clientSecret || "";
    if (!clientId || !clientSecret) throw new Error("Pinterest OAuth needs PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET in server/.env.");
    const payload = await exchangeToken(
      fetcher,
      "https://api.pinterest.com/v5/oauth/token",
      new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
      { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` },
    );
    const accessToken = text(payload?.access_token);
    if (!accessToken) throw new Error("Pinterest did not return an access token.");
    const profile = await requestJson(fetcher, "https://api.pinterest.com/v5/user_account", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const identity = verifyPinterestAccountIdentity(profile);
    assertCurrent();
    const saved = await saveStoredSocialConnection("pinterest", {
      provider: "Pinterest API",
      accessToken,
      refreshToken: text(payload?.refresh_token) || undefined,
      expiresAt: exchangedExpiry(payload),
      accountId: identity.accountId,
      accountName: identity.accountName,
      accountHandle: cleanHandle(identity.accountHandle),
      scopes: grantedScopes(payload?.scope),
    }, scope,context);
    return { platform, tenant_id: scope, type: "connected" as const, connected: saved };
  }

  throw new Error(`${platform} OAuth callback storage is not implemented yet. Use Settings with an official token for this channel.`);
  } catch (error) {
    await finishSocialAuthorization(pending,{...context,admit,outcome:"failed"}).catch(()=>undefined);
    if (error && typeof error === "object" && typeof (error as {code?:unknown}).code === "string" && /^SOCIAL_[A-Z_]+$/u.test((error as {code:string}).code)) throw error;
    throw Object.assign(new Error("Account authorization could not be completed. Reconnect and choose the intended business account."), { tenant_id: scope, platform });
  } finally { endSocialAuthorizationExecution(pending); }
}

export async function completeSocialLinkedInOrganizationSelection(input: { attemptId: string; selectionId: string; organizationId: string }, operation: LegacySocialOperation, transport: typeof fetch = fetch) {
  const scope = operation.actor.tenantId, app = getLegacySocialApplicationSnapshot("linkedin"), admit = operationAdmission(operation, scope, app); await admit();
  const selected = await consumeLinkedInOrganizationSelection(input, { actor: operation.actor, appDigest: app.configurationDigest, admit }), stage = structuredClone(selected.stage), deadline = Date.parse(stage.tokenExpiresAt);
  // Storage admission runs while its own authenticated pending journal exists.
  // The store checks this exact authorization against its captured current
  // document inside the transaction; a generic read here would reject that
  // legitimate in-flight journal as unrelated recovery residue.
  const sourceAdmit = async () => { await admit(); if (Date.now() >= deadline) throw new LegacySocialStorageError("SOCIAL_TOKEN_EXPIRED",409); };
  const credentialAdmit = async () => { await sourceAdmit(); assertCurrentSocialAuthorization(selected.authorization, { actor: operation.actor, appDigest: app.configurationDigest }); };
  const context = { actor: operation.actor, authorization: selected.authorization, appDigest: app.configurationDigest, admit: sourceAdmit }, network = legacySocialAuthorizedFetcher(operation, transport);
  const fetcher: typeof fetch = async (value, init) => { await credentialAdmit(); const response = await network(value, init); try { await credentialAdmit(); return response; } catch (error) { void response.body?.cancel().catch(() => undefined); throw error; } };
  try {
    const organization = await verifyLinkedInOrganizationAuthorization({ fetcher, accessToken: stage.accessToken, apiVersion: app.extra?.linkedinVersion || "202609", organizationId: selected.organizationId, admit: credentialAdmit });
    return await saveStoredSocialConnection("linkedin", { provider: "LinkedIn Marketing API", accessToken: stage.accessToken, ...(stage.refreshToken ? { refreshToken: stage.refreshToken } : {}), expiresAt: stage.tokenExpiresAt,
      accountId: organization.id, accountName: organization.name, scopes: stage.scopes, metadata: { source: "linkedin_oauth", organizationUrn: `urn:li:organization:${organization.id}`, analyticsLevel: "organization" } }, scope, context);
  } catch (error) { await finishSocialAuthorization(selected.authorization, { ...context, admit, outcome: "failed" }).catch(() => undefined); throw error; }
  finally { endSocialAuthorizationExecution(selected.authorization); }
}

async function requestJson(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
) {
  return requestLegacySocialJson(fetcher,url,init,timeoutMs);
}

// Missing provider fields are unavailable, never a measured zero.
function observedNumber(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function firstObserved(...values: unknown[]) {
  for (const value of values) {
    const parsed = observedNumber(value);
    if (parsed !== null) return parsed;
  }
  return null;
}
function sumObserved(values: Array<number | null>) {
  const reported = values.filter((value): value is number => value !== null);
  return reported.length ? reported.reduce((sum, value) => sum + value, 0) : null;
}
function emptyMetrics(): SocialMetrics {
  return { reach: null, impressions: null, engagement: null, followers: null };
}
function metricDefinition(label: string, sourceMetric: string, comparisonKey: string, period: string): SocialMetricDefinition {
  return { label, sourceMetric, comparisonKey, period };
}
function contentSnapshot(
  platform: SocialAnalyticsPlatform, items: any[], stats: any, provider: string,
  source: string, viewField: string, interactions: Array<["likes" | "comments" | "shares", string]>,
  labelFor: (item: any) => string, statsFor: (item: any) => any,
  metadataFor: (item: any) => Pick<SocialAnalyticsPoint, "contentId" | "title" | "publishedAt" | "url">,
): SocialAnalyticsSnapshot {
  const period = `Latest ${items.length} videos · lifetime counts`;
  const series: SocialAnalyticsPoint[] = items.map((item) => {
    const values = statsFor(item) || {};
    const counts = Object.fromEntries(interactions.map(([key, field]) => [key, observedNumber(values[field])]));
    // Interactions are comparable only when every component was reported.
    const engagement = Object.values(counts).every((value) => value !== null)
      ? sumObserved(Object.values(counts)) : null;
    return { ...emptyMetrics(), ...counts, label: labelFor(item), views: observedNumber(values[viewField]), engagement, ...metadataFor(item) };
  });
  const metricDefinitions: SocialAnalyticsSnapshot["metricDefinitions"] = {};
  const result: SocialAnalyticsSnapshot = {
    ...emptyMetrics(), platform, posts: observedNumber(stats.posts), followers: observedNumber(stats.followers),
    schemaVersion: 2, seriesKind: "content", metricDefinitions, source, provider,
    syncedAt: new Date().toISOString(), period, series,
  };
  const fields: Array<[SocialMetric, string, string]> = [
    ["views", "Video views", viewField],
    ...interactions.map(([key, field]): [SocialMetric, string, string] => [key, key[0].toUpperCase() + key.slice(1), field]),
    ["engagement", "Interactions", interactions.map(([, field]) => field).join(" + ")],
  ];
  for (const [key, label, sourceMetric] of fields) {
    const values = series.map((point) => point[key as keyof SocialMetrics] ?? null);
    const value = sumObserved(values);
    if (value === null) continue;
    result[key] = value;
    metricDefinitions[key] = {
      ...metricDefinition(label, sourceMetric, `${key}:${key === "engagement" ? interactions.map(([field]) => field).join("+") : "video"}:latest_20_lifetime`, period),
      aggregatePeriod: "Latest up to 20 videos per channel · lifetime counts",
      reportedItems: values.filter((entry) => entry !== null).length, totalItems: items.length,
      itemLabel: "videos",
    };
  }
  if (result.followers !== null) metricDefinitions.followers = metricDefinition("Followers", "follower/subscriber count", "followers:current", "Current total");
  if (result.posts !== null) metricDefinitions.posts = metricDefinition("Posts", "video count", "posts:current", "Current total");
  return result;
}
// Official resource fields: https://developers.google.com/youtube/v3/docs/videos
// Data API statistics are lifetime observations, not Analytics API range reports.
async function syncYouTube(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE): Promise<SocialAnalyticsSnapshot> {
  const apiKey = "";
  const accessToken = firstStored("youtube", workspaceKey, "accessToken");
  const channelId = firstStored("youtube", workspaceKey, "accountId");
  const handle = cleanHandle(firstStored("youtube", workspaceKey, "accountHandle"));
  if ((!apiKey && !accessToken) || (!channelId && !handle && !accessToken)) throw new Error("YouTube is not connected.");
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
  const lookup = new URLSearchParams({ part: "snippet,statistics,contentDetails" });
  if (apiKey) lookup.set("key", apiKey);
  if (channelId) lookup.set("id", channelId);
  else if (handle) lookup.set("forHandle", handle);
  else lookup.set("mine", "true");
  const channelPayload = await requestJson(fetcher, `https://www.googleapis.com/youtube/v3/channels?${lookup}`, headers ? { headers } : {});
  const channel = channelPayload?.items?.[0];
  if (!channel) throw new Error("The configured YouTube channel could not be found.");
  const uploads = text(channel?.contentDetails?.relatedPlaylists?.uploads);
  const videos: any[] = [];
  if (uploads) {
    const playlistQuery = new URLSearchParams({ part: "snippet,contentDetails", playlistId: uploads, maxResults: "20" });
    if (apiKey) playlistQuery.set("key", apiKey);
    const playlist = await requestJson(fetcher, `https://www.googleapis.com/youtube/v3/playlistItems?${playlistQuery}`, headers ? { headers } : {});
    const ids = (playlist?.items || []).map((item: any) => text(item?.contentDetails?.videoId)).filter(Boolean);
    if (ids.length) {
      const videoQuery = new URLSearchParams({ part: "snippet,statistics", id: ids.join(",") });
      if (apiKey) videoQuery.set("key", apiKey);
      const videoPayload = await requestJson(fetcher, `https://www.googleapis.com/youtube/v3/videos?${videoQuery}`, headers ? { headers } : {});
      videos.push(...(videoPayload?.items || []));
    }
  }
  const snapshot = contentSnapshot("youtube", videos.reverse(), { followers: channel?.statistics?.subscriberCount, posts: channel?.statistics?.videoCount },
    "YouTube Data API", "Official YouTube channel and recent video statistics", "viewCount", [["likes", "likeCount"], ["comments", "commentCount"]],
    (video) => text(video?.snippet?.publishedAt).slice(0, 10), (video) => video?.statistics,
    (video) => ({ contentId: text(video?.id), title: text(video?.snippet?.title),
      publishedAt: fullProviderTimestamp(video?.snippet?.publishedAt),
      url: text(video?.id) ? `https://www.youtube.com/watch?v=${encodeURIComponent(text(video.id))}` : null }));
  return { ...snapshot, accountId: text(channel?.id) || channelId };
}
function fullProviderTimestamp(value: unknown) {
  // A date-only label cannot establish the actual publication time.
  const candidate = text(value);
  return /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(candidate) && Number.isFinite(Date.parse(candidate))
    ? new Date(candidate).toISOString() : null;
}
function graphAnalytics(payload: any, metricMap: Record<string, SocialMetric>, totalValueOnly = false) {
  const byDate = new Map<string, SocialAnalyticsPoint>();
  const totals: Partial<Record<SocialMetric, number | null>> = {};
  for (const metric of payload?.data || []) {
    const key = metricMap[text(metric?.name)];
    if (!key) continue;
    const values = Array.isArray(metric?.values) ? metric.values : [];
    totals[key] = totalValueOnly ? observedNumber(metric?.total_value?.value)
      : firstObserved(metric?.total_value?.value, sumObserved(values.map((item: any) => observedNumber(item?.value))));
    for (const item of values) {
      const value = observedNumber(item?.value);
      const boundary = text(item?.end_time).slice(0, 10);
      if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(boundary) || !Number.isFinite(Date.parse(item?.end_time))) continue;
      // Page daily end_time is the following day's bucket boundary.
      const label = new Date(Date.parse(`${boundary}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
      const point = byDate.get(label) || { label, ...emptyMetrics() };
      point[key] = value;
      byDate.set(label, point);
    }
  }
  return { totals, series: [...byDate.values()].sort((a, b) => a.label.localeCompare(b.label)).slice(-30) };
}
async function syncInstagram(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE): Promise<SocialAnalyticsSnapshot> {
  const token = workspaceEnv(workspaceKey, "INSTAGRAM_ACCESS_TOKEN") || firstStored("instagram", workspaceKey, "accessToken");
  const accountId = firstStored("instagram", workspaceKey, "businessAccountId", "accountId");
  const version = env("META_GRAPH_VERSION") || "v21.0";
  if (!token || !accountId) throw new Error("Instagram is not connected.");
  const profileQuery = new URLSearchParams({ fields: "username,followers_count,media_count", access_token: token });
  const profile = await requestJson(fetcher, `https://graph.facebook.com/${version}/${encodeURIComponent(accountId)}?${profileQuery}`);
  const until = Math.floor(Date.now() / 1000);
  const since = until - 30 * 86400;
  const insightQuery = new URLSearchParams({ metric: "reach,views,total_interactions,likes,comments,shares,saves", metric_type: "total_value", period: "day", since: String(since), until: String(until), access_token: token });
  const insights = await requestJson(fetcher, `https://graph.facebook.com/${version}/${encodeURIComponent(accountId)}/insights?${insightQuery}`);
  const { totals } = graphAnalytics(insights, { reach: "reach", views: "views", total_interactions: "engagement", likes: "likes", comments: "comments", shares: "shares", saves: "saves" }, true);
  return {
    ...emptyMetrics(), ...totals, platform: "instagram", accountId, followers: observedNumber(profile?.followers_count), posts: observedNumber(profile?.media_count),
    schemaVersion: 2, seriesKind: "none",
    metricDefinitions: {
      reach: metricDefinition("Accounts reached", "reach", "reach:instagram_accounts:last_30_days", "Last 30 days"),
      views: metricDefinition("Content views", "views", "content_views:instagram:last_30_days", "Last 30 days"),
      engagement: metricDefinition("Interactions", "total_interactions", "interactions:instagram_total:last_30_days", "Last 30 days"),
      likes: metricDefinition("Likes", "likes", "likes:instagram:last_30_days", "Last 30 days"),
      comments: metricDefinition("Comments", "comments", "comments:instagram:last_30_days", "Last 30 days"),
      shares: metricDefinition("Shares", "shares", "shares:instagram:last_30_days", "Last 30 days"),
      saves: metricDefinition("Saves", "saves", "saves:instagram:last_30_days", "Last 30 days"),
      followers: metricDefinition("Followers", "followers_count", "followers:current", "Current total"),
    },
    source: "Official Instagram business account insights", provider: "Instagram Graph API", syncedAt: new Date().toISOString(), period: "Last 30 days", series: [],
  };
}
async function syncFacebook(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE): Promise<SocialAnalyticsSnapshot> {
  const token = workspaceEnv(workspaceKey, "FACEBOOK_PAGE_ACCESS_TOKEN") || firstStored("facebook", workspaceKey, "accessToken");
  const pageId = firstStored("facebook", workspaceKey, "pageId", "accountId");
  const version = env("META_GRAPH_VERSION") || "v21.0";
  if (!token || !pageId) throw new Error("Facebook is not connected.");
  const profileQuery = new URLSearchParams({ fields: "name,followers_count,fan_count", access_token: token });
  const profile = await requestJson(fetcher, `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}?${profileQuery}`);
  const since = Math.floor(Date.now() / 1000) - 29 * 86400;
  const insightQuery = new URLSearchParams({ metric: "page_media_view,page_post_engagements", period: "day", since: String(since), access_token: token });
  const insights = await requestJson(fetcher, `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}/insights?${insightQuery}`);
  const { totals, series } = graphAnalytics(insights, { page_post_engagements: "engagement", page_media_view: "views" });
  const followers = observedNumber(profile?.followers_count);
  const result: SocialAnalyticsSnapshot = {
    ...emptyMetrics(), ...totals, platform: "facebook", accountId: pageId, followers, posts: null,
    schemaVersion: 2, seriesKind: series.length ? "daily" : "none",
    metricDefinitions: {
      views: metricDefinition("Content views", "page_media_view", "content_views:facebook:last_30_days", "Last 30 days"),
      engagement: metricDefinition("Post engagements", "page_post_engagements", "interactions:facebook_post:last_30_days", "Last 30 days"),
      followers: metricDefinition("Followers", "followers_count", "followers:current", "Current total"),
    },
    source: "Official Facebook Page insights", provider: "Facebook Graph API", syncedAt: new Date().toISOString(), period: "Last 30 days", series,
  };
  // Page likes (fan_count) are a separate audience metric, never followers or post likes.
  return result;
}
// Official fields: https://developers.tiktok.com/doc/tiktok-api-v2-video-object
// The list endpoint reads the authorized user's public uploads, not demographics.
async function syncTikTok(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE, selected?: StoredConnection): Promise<SocialAnalyticsSnapshot> {
  const token = selected ? text(selected.accessToken) : workspaceEnv(workspaceKey, "TIKTOK_ACCESS_TOKEN") || firstStored("tiktok", workspaceKey, "accessToken");
  if (!token) throw new Error("TikTok is not connected.");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const user = await requestJson(fetcher, "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,follower_count,likes_count,video_count", { headers });
  const stats = user?.data?.user, accountId = selected ? text(selected.accountId) : firstStored("tiktok", workspaceKey, "accountId");
  if (user?.error?.code !== "ok" || !text(stats?.open_id) || stats.open_id !== accountId) {
    throw new Error("TikTok did not verify the current connected account identity.");
  }
  const videos = await requestJson(fetcher, "https://open.tiktokapis.com/v2/video/list/?fields=id,title,share_url,create_time,view_count,like_count,comment_count,share_count", {
    method: "POST", headers, body: JSON.stringify({ max_count: 20 }),
  });
  if (videos?.error?.code !== "ok" || !Array.isArray(videos?.data?.videos)) throw new Error("TikTok video statistics could not be verified.");
  const items = videos.data.videos;
  const snapshot = contentSnapshot("tiktok", items, { followers: stats.follower_count, posts: stats.video_count },
    "TikTok Display API", "Official TikTok profile and recent video statistics", "view_count", [["likes", "like_count"], ["comments", "comment_count"], ["shares", "share_count"]],
    (video) => { const timestamp = observedNumber(video?.create_time); return timestamp === null ? "" : new Date(timestamp * 1000).toISOString().slice(0, 10); }, (video) => video,
    (video) => { const timestamp = observedNumber(video?.create_time); return {
      contentId: text(video?.id), title: text(video?.title), url: text(video?.share_url) || null,
      publishedAt: timestamp !== null && Number.isFinite(new Date(timestamp * 1000).getTime()) ? new Date(timestamp * 1000).toISOString() : null,
    }; });
  return { ...snapshot, accountId: stats.open_id };
}
async function syncX(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE, selected?: StoredConnection): Promise<SocialAnalyticsSnapshot> {
  const token = selected ? text(selected.accessToken) : workspaceEnv(workspaceKey, "X_BEARER_TOKEN", "TWITTER_BEARER_TOKEN") || firstStored("x", workspaceKey, "accessToken");
  const accountId = selected ? text(selected.accountId) : firstStored("x", workspaceKey, "accountId");
  if (!token || !accountId) throw new Error("X is not connected.");
  const headers = { Authorization: `Bearer ${token}` };
  const user = await requestJson(fetcher, "https://api.x.com/2/users/me?user.fields=username,name,public_metrics", { headers });
  const metrics = user?.data?.public_metrics || {};
  return {
    ...emptyMetrics(), platform: "x", accountId: text(user?.data?.id), followers: observedNumber(metrics.followers_count), posts: observedNumber(metrics.tweet_count),
    schemaVersion: 2, seriesKind: "none", series: [],
    metricDefinitions: { followers: metricDefinition("Followers", "followers_count", "followers:current", "Current total") },
    source: "Official X profile metrics", provider: "X API v2", syncedAt: new Date().toISOString(), period: "Current profile totals",
  };
}
async function syncLinkedIn(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE, selected?: StoredConnection): Promise<SocialAnalyticsSnapshot> {
  const token = selected ? text(selected.accessToken) : workspaceEnv(workspaceKey, "LINKEDIN_ACCESS_TOKEN") || firstStored("linkedin", workspaceKey, "accessToken");
  const organizationId = selected ? text(selected.accountId) : firstStored("linkedin", workspaceKey, "accountId");
  if (!token || !organizationId) throw new Error("LinkedIn is not connected.");
  const organizationUrn = organizationId.startsWith("urn:li:organization:") ? organizationId : `urn:li:organization:${organizationId}`;
  const headers = { Authorization: `Bearer ${token}`, "LinkedIn-Version": env("LINKEDIN_API_VERSION") || "202609", "X-Restli-Protocol-Version": "2.0.0" };
  const query = new URLSearchParams({ q: "organizationalEntity", organizationalEntity: organizationUrn });
  const stats = await requestJson(fetcher, `https://api.linkedin.com/rest/organizationalEntityFollowerStatistics?${query}`, { headers });
  const elements = Array.isArray(stats?.elements) ? stats.elements : [];
  const latest = elements.at(-1) || {};
  // paging.total counts result records, not followers.
  const followers = firstObserved(latest?.followerCounts?.totalFollowerCounts, latest?.totalFollowerCounts);
  return {
    ...emptyMetrics(), platform: "linkedin", accountId: organizationId, followers, posts: null,
    schemaVersion: 2, seriesKind: "none", series: [],
    metricDefinitions: { followers: metricDefinition("Followers", "totalFollowerCounts", "followers:current", "Current total") },
    source: "Official LinkedIn organization follower statistics", provider: "LinkedIn Marketing API", syncedAt: new Date().toISOString(), period: "Current organization totals",
  };
}
async function syncPinterest(fetcher: typeof fetch, workspaceKey = DEFAULT_SOCIAL_WORKSPACE, selected?: StoredConnection): Promise<SocialAnalyticsSnapshot> {
  const token = selected ? text(selected.accessToken) : workspaceEnv(workspaceKey, "PINTEREST_ACCESS_TOKEN") || firstStored("pinterest", workspaceKey, "accessToken");
  if (!token) throw new Error("Pinterest is not connected.");
  const profile = await requestJson(fetcher, "https://api.pinterest.com/v5/user_account", { headers: { Authorization: `Bearer ${token}` } });
  const monthlyViews = observedNumber(profile?.monthly_views);
  const views = firstObserved(monthlyViews, profile?.profile_views);
  const period = monthlyViews !== null ? "Provider monthly total" : "Provider profile total";
  return {
    ...emptyMetrics(), platform: "pinterest", accountId: text(profile?.id), followers: firstObserved(profile?.follower_count, profile?.followers_count), posts: firstObserved(profile?.pin_count, profile?.pins_count),
    ...(views !== null ? { views } : {}), schemaVersion: 2, seriesKind: "none", series: [],
    metricDefinitions: {
      ...(views !== null ? { views: metricDefinition(monthlyViews !== null ? "Monthly views" : "Profile views", monthlyViews !== null ? "monthly_views" : "profile_views", monthlyViews !== null ? "profile_views:provider_month" : "profile_views:provider_total", period) } : {}),
      followers: metricDefinition("Followers", "follower_count", "followers:current", "Current total"),
    },
    source: "Official Pinterest user account metrics", provider: "Pinterest API v5", syncedAt: new Date().toISOString(), period,
  };
}

export async function syncSocialAnalytics(platform: SocialAnalyticsPlatform, fetcher: typeof fetch, workspaceKey: string, operation: LegacySocialOperation, target?: { connectionId: string; expectedRevision: number }) {
  const scope = safeSocialWorkspaceKey(workspaceKey);
  const admit = operationAdmission(operation,scope); await admit();
  const connector = CONNECTORS.find((item) => item.id === platform);
  if (!connector) throw new Error("Unsupported social analytics platform.");
  const generic = ["tiktok", "x", "linkedin", "pinterest"].includes(platform);
  if (generic && !target) throw new LegacySocialStorageError("SOCIAL_ACCOUNT_SELECTION_REQUIRED",409);
  if (!generic && !connector.configured(scope)) throw new Error(`${connector.name} is not connected. Add its official API connection in Settings first.`);
  const startedConnection = getStoredSocialConnection(platform, scope, target?.connectionId);
  if (!startedConnection) throw Object.assign(new Error("Reconnect the intended workspace account."),{code:"SOCIAL_FRESH_AUTHORIZATION_REQUIRED",statusCode:409});
  if (target && startedConnection.revision !== target.expectedRevision) throw new LegacySocialStorageError("SOCIAL_CONFLICT",409);
  if (generic && (startedConnection.issuerState !== "authorization_exchange" || startedConnection.appDigest !== getLegacySocialApplicationSnapshot(platform).configurationDigest || !startedConnection.accessToken)) throw new LegacySocialStorageError("SOCIAL_FRESH_AUTHORIZATION_REQUIRED",409);
  if (generic && !socialCapabilities(platform, startedConnection.scopes || []).analyticsReady) throw new LegacySocialStorageError("SOCIAL_ANALYTICS_PERMISSION_REQUIRED",409);
  const fence = prepareSocialConnectionReadFence(startedConnection,{requireUnexpired:true}), network = legacySocialAuthorizedFetcher(operation,fetcher);
  fetcher = async(input,init) => { await admit(); fence.assertCurrent(); const response=await network(input,init);
    try { await admit(); fence.assertCurrent(); return response; }
    catch(error) { try { void response.body?.cancel().catch(()=>undefined); } catch {} throw error; } };
  const snapshot = await (platform === "youtube" ? syncYouTube(fetcher, scope)
    : platform === "instagram" ? syncInstagram(fetcher, scope)
    : platform === "facebook" ? syncFacebook(fetcher, scope)
    : platform === "tiktok" ? syncTikTok(fetcher, scope, startedConnection)
    : platform === "x" ? syncX(fetcher, scope, startedConnection)
    : platform === "linkedin" ? syncLinkedIn(fetcher, scope, startedConnection) : syncPinterest(fetcher, scope, startedConnection));
  // Read the revision after provider work. There is no automatic refresh here:
  // a concurrent authorization change must never rebind an in-flight response.
  const current = getStoredSocialConnection(platform, scope, startedConnection.incarnation);
  const resourceId = (connection: typeof current) => text(platform === "instagram" ? connection?.businessAccountId || connection?.accountId
    : platform === "facebook" ? connection?.pageId || connection?.accountId : connection?.accountId);
  if (startedConnection?.updatedAt !== current?.updatedAt || resourceId(startedConnection) !== resourceId(current)) {
    throw new Error("The social account changed during sync. Sync the current account again.");
  }
  if (resourceId(current) && snapshot.accountId && resourceId(current) !== snapshot.accountId) {
    throw new Error("The provider returned a different social account. Reconnect the intended account before syncing.");
  }
  await admit(); fence.assertCurrent();
  return { ...snapshot, accountId: snapshot.accountId || resourceId(current), connectionUpdatedAt: current?.updatedAt || "", connectionIncarnation: current?.incarnation, connectionRevision: current?.revision };
}
