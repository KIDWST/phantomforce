/** YouTube API Data must be refreshed/deleted within 30 days. The persistence
 * owner must enforce expiry and consent/deletion handling before live use.
 * First-release routes keep live reading disabled until project-wide Google
 * grant identity and revocation effects across brands have been verified.
 * https://developers.google.com/youtube/terms/developer-policies#handling-youtube-data-and-content
 */
import type { OperationsInboxProjection, OperationsInboxSource, OperationsInboxSourceResult } from "../business-workspaces/operations-inbox.js";
import { getStoredSocialConnection, safeSocialWorkspaceKey, socialAuthorizationPending } from "./social-connection-store.js";

export type YouTubeInboxBinding = { tenantId: string; accountId: string; revision: string };
export type YouTubeInboxLimits = {
  maxThreadPages: number; maxReplyPages: number; maxRequests: number; maxItems: number; maxThreads: number;
  pageSize: number; lookbackDays: number; requestTimeoutMs: number; totalTimeoutMs: number;
};
export type YouTubeInboxCoverage = {
  windowStart: string; maxThreads: number; maxReplies: number; maxRequests: number;
  threads: number; replies: number; requests: number; truncated: boolean; disabledComments: boolean;
};
export type YouTubeInboxReadResult = OperationsInboxSourceResult & {
  binding: YouTubeInboxBinding | null; coverage: YouTubeInboxCoverage;
};
export type YouTubeInboxReaderOptions = { fetcher?: typeof fetch; now?: () => number; limits?: Partial<YouTubeInboxLimits> };

const sourceBase = { id: "youtube-comments", label: "YouTube comments" };
const readScopes = new Set(["youtube.readonly", "youtube", "youtube.force-ssl"].map(scope => `https://www.googleapis.com/auth/${scope}`));
const channelPattern = /^UC[A-Za-z0-9_-]{22}$/u;
const videoPattern = /^[A-Za-z0-9_-]{11}$/u;
const commentPattern = /^[A-Za-z0-9_.-]{1,200}$/u;
const defaults: YouTubeInboxLimits = {
  maxThreadPages: 4, maxReplyPages: 4, maxRequests: 30, maxItems: 500, maxThreads: 200,
  pageSize: 50, lookbackDays: 30, requestTimeoutMs: 4000, totalTimeoutMs: 20000,
};
type Connection = NonNullable<ReturnType<typeof getStoredSocialConnection>>;
type Source = Omit<OperationsInboxSource, "lastSyncedAt">;
type FailureCode = "connection_changed" | "account_mismatch" | "authentication_required" | "scope_required" | "timeout" | "limit" | "disabled_comments" | "quota" | "provider_error" | "invalid_response";
class ReaderFailure extends Error {
  constructor(readonly code: FailureCode) { super(code); }
}
const failures: Record<FailureCode, string> = {
  connection_changed: "The YouTube connection changed during sync. Refresh the current account again.",
  account_mismatch: "YouTube returned content for a different channel. Reconnect the intended channel before syncing.",
  authentication_required: "Reconnect YouTube to refresh its account authorization.",
  scope_required: "Connect YouTube with permission to read the selected channel before refreshing comments.",
  timeout: "YouTube did not finish within this refresh time limit. Previously saved items are retained.",
  limit: "This refresh reached its bounded request or item limit. Older or additional comments may be missing.",
  disabled_comments: "YouTube reports that comments are disabled for the requested content. Comment coverage is unavailable.",
  quota: "YouTube temporarily limited this refresh. Retry later; previously saved items are retained.",
  provider_error: "YouTube could not refresh comments. Previously saved items are retained.",
  invalid_response: "YouTube returned incomplete or unexpected comment data. Previously saved items are retained.",
};

// Do not normalize a different tenant into an existing credential bucket or use
// the store's legacy default. Routes must separately enforce membership.
function validTenant(tenantId: string) {
  return typeof tenantId === "string" && /^[a-z0-9][a-z0-9_.-]{0,79}$/u.test(tenantId)
    && safeSocialWorkspaceKey(tenantId) === tenantId;
}
function hasReadScope(connection: Connection) { return connection.scopes?.some(scope => readScopes.has(scope)) === true; }
function isUnexpired(connection: Connection, now: number) {
  return !connection.expiresAt || (Number.isFinite(Date.parse(connection.expiresAt)) && Date.parse(connection.expiresAt) > now);
}
function snapshot(tenantId: string, now: number): { source: Source; connection: Connection | null; binding: YouTubeInboxBinding | null } {
  const unavailable = (connectionState: string, detail: string, analyticsState: Source["analyticsState"] = "not_connected") => ({
    source: { ...sourceBase, available: false, connectionState, analyticsState, inboxState: "not_configured" as const, detail }, connection: null, binding: null,
  });
  if (!validTenant(tenantId)) return unavailable("invalid_workspace", "Choose an authorized business workspace before refreshing YouTube comments.");
  if (socialAuthorizationPending("youtube", tenantId)) return unavailable("reconnect_pending", "Finish selecting the intended YouTube channel before refreshing comments.");
  const connection = getStoredSocialConnection("youtube", tenantId);
  if (!connection?.accessToken || !connection.accountId || !channelPattern.test(connection.accountId)) {
    return unavailable("not_connected", "Connect this business's YouTube channel to refresh published video comments.");
  }
  if (!isUnexpired(connection, now)) return unavailable("reconnect_required", failures.authentication_required);
  if (!hasReadScope(connection)) return unavailable("scope_required", failures.scope_required, "not_applicable");
  const binding = { tenantId, accountId: connection.accountId, revision: connection.updatedAt };
  return { source: { ...sourceBase, available: true, connectionState: "connected", analyticsState: "not_applicable", inboxState: "ready",
    detail: "Published video comments can be refreshed for this channel. Each refresh reads a bounded recent window; held comments, messages and complete channel history are not included." }, connection, binding };
}

/** Local metadata only: safe for GET /inbox, with no provider calls or writes. */
export function getYouTubeInboxSource(tenantId: string): Source { return snapshot(tenantId, Date.now()).source; }

/** Credential-free selected account/revision for filtering saved source data. */
export function getYouTubeInboxBinding(tenantId: string): YouTubeInboxBinding | null { return snapshot(tenantId, Date.now()).binding; }

/** Recheck synchronously inside the inbox persistence lock immediately before merge/write. */
export function isYouTubeInboxBindingCurrent(binding: YouTubeInboxBinding | null | undefined): boolean {
  if (!binding || !validTenant(binding.tenantId)) return false;
  const current = snapshot(binding.tenantId, Date.now());
  return Boolean(current.binding && current.binding.accountId === binding.accountId && current.binding.revision === binding.revision);
}

function boundedLimits(input: Partial<YouTubeInboxLimits> = {}): YouTubeInboxLimits {
  const result = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof YouTubeInboxLimits)[]) {
    const value = input[key];
    // Callers may lower ceilings for a narrower operation/test, never raise them.
    if (typeof value === "number" && Number.isFinite(value)) result[key] = Math.max(1, Math.min(defaults[key], Math.floor(value)));
  }
  return result;
}
function record(value: unknown): Record<string, any> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null; }
function string(value: unknown): string { return typeof value === "string" ? value : ""; }
function cleanText(value: unknown, max: number, secrets: string[]): string {
  let text = string(value);
  for (const secret of secrets) if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").slice(0, max);
}
function nextPage(value: unknown): string {
  const token = string(value);
  if (token.length > 2048 || /[\u0000-\u001f\u007f]/u.test(token)) throw new ReaderFailure("invalid_response");
  return token;
}
function iso(value: unknown): string | null {
  const stamp = Date.parse(string(value));
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}
function safeCommentUrl(videoId: string, commentId: string) {
  const url = new URL("https://www.youtube.com/watch");
  url.searchParams.set("v", videoId); url.searchParams.set("lc", commentId);
  return url.href;
}

/** Explicit refresh only. Does not save inbox data, modify provider content or refresh grants. */
export async function readYouTubeInbox(tenantId: string, options: YouTubeInboxReaderOptions = {}): Promise<YouTubeInboxReadResult> {
  const now = options.now ?? Date.now, startedAt = now(), limits = boundedLimits(options.limits);
  const initial = snapshot(tenantId, startedAt), binding = initial.binding;
  const coverage: YouTubeInboxCoverage = { windowStart: new Date(startedAt - limits.lookbackDays * 86400000).toISOString(),
    maxThreads: limits.maxThreads, maxReplies: limits.maxItems, maxRequests: limits.maxRequests,
    threads: 0, replies: 0, requests: 0, truncated: false, disabledComments: false };
  if (!binding || !initial.connection) return { source: initial.source, items: [], failed: true, binding: null, coverage };
  const connection = initial.connection, fetcher = options.fetcher ?? fetch;
  const secrets = [connection.accessToken!, connection.refreshToken || ""];
  const items = new Map<string, OperationsInboxProjection>();
  // Wall-clock elapsed time bounds slow/mock providers even when a caller's
  // observation clock is fixed. No provider-supplied URL is ever fetched.
  const deadline = Date.now() + limits.totalTimeoutMs;
  let incomplete = false;
  function assertCurrent() {
    const current = snapshot(tenantId, now());
    if (!current.binding || current.binding.accountId !== binding!.accountId || current.binding.revision !== binding!.revision
      || current.connection?.accessToken !== connection.accessToken) throw new ReaderFailure("connection_changed");
  }
  async function request(path: "channels" | "commentThreads" | "comments", parameters: Record<string, string>): Promise<Record<string, any>> {
    assertCurrent();
    if (coverage.requests >= limits.maxRequests) throw new ReaderFailure("limit");
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ReaderFailure("timeout");
    coverage.requests += 1;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
    for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
    const work = (async () => {
      const response = await fetcher(url.href, { method: "GET", redirect: "error", signal: controller.signal,
        headers: { Authorization: `Bearer ${connection.accessToken}`, Accept: "application/json" } });
      assertCurrent();
      if (response.status === 401) throw new ReaderFailure("authentication_required");
      if (response.status === 429) throw new ReaderFailure("quota");
      if (response.headers.get("content-length") && Number(response.headers.get("content-length")) > 2_000_000) throw new ReaderFailure("invalid_response");
      const reader = response.body?.getReader();
      if (!reader) throw new ReaderFailure("invalid_response");
      const decoder = new TextDecoder(); let body = "", bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 2_000_000) throw new ReaderFailure("invalid_response");
          body += decoder.decode(chunk.value, { stream: true });
        }
        body += decoder.decode();
      } finally { void reader.cancel().catch(() => {}); }
      assertCurrent();
      let payload: Record<string, any> | null;
      try { payload = record(JSON.parse(body)); } catch { throw new ReaderFailure("invalid_response"); }
      if (!payload) throw new ReaderFailure("invalid_response");
      if (!response.ok) {
        // Match only fixed machine codes. Never expose provider messages,
        // response bodies, request headers or fetch exception text.
        const reasons = Array.isArray(payload.error?.errors) ? payload.error.errors.map((entry: any) => string(entry?.reason)) : [];
        if (reasons.includes("commentsDisabled")) throw new ReaderFailure("disabled_comments");
        if (reasons.some((reason: string) => ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].includes(reason))) throw new ReaderFailure("quota");
        if (response.status === 403) throw new ReaderFailure("scope_required");
        throw new ReaderFailure("provider_error");
      }
      if (!Array.isArray(payload.items) || payload.items.length > 100) throw new ReaderFailure("invalid_response");
      return payload;
    })();
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new ReaderFailure("timeout")); }, Math.min(limits.requestTimeoutMs, remaining));
      })]);
    } catch (error) {
      if (error instanceof ReaderFailure) throw error;
      throw new ReaderFailure("provider_error");
    } finally { if (timer) clearTimeout(timer); controller.abort(); }
  }
  function addComment(raw: unknown, videoId: string, parentId?: string): string | null {
    const comment = record(raw), snippet = record(comment?.snippet), id = string(comment?.id);
    if (snippet?.channelId && snippet.channelId !== binding!.accountId) throw new ReaderFailure("account_mismatch");
    if (snippet?.videoId && snippet.videoId !== videoId) throw new ReaderFailure("account_mismatch");
    if (parentId && snippet?.parentId !== parentId) throw new ReaderFailure("account_mismatch");
    const occurredAt = iso(snippet?.publishedAt);
    if (!commentPattern.test(id) || secrets.some(secret => secret && (id.includes(secret) || videoId.includes(secret))) || !snippet || !occurredAt || !videoPattern.test(videoId)
      || (!parentId && snippet.parentId) || ![snippet.textOriginal, snippet.textDisplay].some(value => typeof value === "string")) {
      incomplete = true; return null;
    }
    const sourceId = `youtube:${binding!.accountId}:${id}`;
    if (!items.has(sourceId)) {
      if (items.size >= limits.maxItems) throw new ReaderFailure("limit");
      items.set(sourceId, { sourceId, kind: parentId ? "reply" : "comment", title: `YouTube ${parentId ? "reply" : "comment"} on video ${videoId}`,
        body: cleanText(typeof snippet.textOriginal === "string" ? snippet.textOriginal : snippet.textDisplay, 12000, secrets), author: cleanText(snippet.authorDisplayName, 300, secrets),
        occurredAt, url: safeCommentUrl(videoId, id) });
      if (parentId) coverage.replies += 1; else coverage.threads += 1;
    }
    return id;
  }
  async function replies(parentId: string, videoId: string, expectedCount: number) {
    let page = ""; const seenPages = new Set<string>(), found = new Set<string>();
    for (let index = 0; index < limits.maxReplyPages; index += 1) {
      const response = await request("comments", { part: "snippet", parentId, maxResults: String(limits.pageSize), textFormat: "plainText", ...(page ? { pageToken: page } : {}) });
      for (const raw of response.items) { const id = addComment(raw, videoId, parentId); if (id) found.add(id); }
      const next = nextPage(response.nextPageToken);
      if (!next) { if (found.size < expectedCount) incomplete = true; return; }
      if (seenPages.has(next)) { incomplete = true; coverage.truncated = true; return; }
      seenPages.add(next); page = next;
    }
    incomplete = true; coverage.truncated = true;
  }
  try {
    // Confirm the token's selected channel; handles and client-supplied IDs never
    // establish the authorized resource boundary.
    const channels = await request("channels", { part: "id", mine: "true", maxResults: "50" });
    if (!channels.items.some((row: any) => row?.id === binding.accountId)) throw new ReaderFailure("account_mismatch");
    let page = ""; const seenPages = new Set<string>(), seenThreads = new Set<string>();
    let completed = false;
    for (let index = 0; index < limits.maxThreadPages; index += 1) {
      const response = await request("commentThreads", { part: "snippet", allThreadsRelatedToChannelId: binding.accountId,
        moderationStatus: "published", order: "time", textFormat: "plainText", maxResults: String(limits.pageSize), ...(page ? { pageToken: page } : {}) });
      let reachedWindow = false;
      for (const raw of response.items) {
        const thread = record(raw), snippet = record(thread?.snippet);
        if (!snippet || snippet.channelId !== binding.accountId) throw new ReaderFailure("account_mismatch");
        const videoId = string(snippet.videoId), root = record(snippet.topLevelComment), top = record(root?.snippet);
        if (!videoPattern.test(videoId)) { incomplete = true; continue; }
        const time = iso(top?.publishedAt);
        if (time && time < coverage.windowStart) { reachedWindow = true; continue; }
        const id = string(root?.id);
        if (seenThreads.has(id)) continue;
        if (coverage.threads >= limits.maxThreads) throw new ReaderFailure("limit");
        const addedId = addComment(root, videoId);
        if (!addedId) continue;
        seenThreads.add(addedId);
        const count = Number(snippet.totalReplyCount);
        if (!Number.isInteger(count) || count < 0) { incomplete = true; continue; }
        if (count > 0) await replies(addedId, videoId, count);
      }
      const next = nextPage(response.nextPageToken);
      if (!next || reachedWindow) { completed = true; break; }
      if (seenPages.has(next)) { coverage.truncated = true; incomplete = true; completed = true; break; }
      seenPages.add(next); page = next;
    }
    if (!completed) { coverage.truncated = true; incomplete = true; }
    assertCurrent();
    return { source: { ...initial.source, inboxState: incomplete ? "partial" : "ready", detail: incomplete
      ? "Published comments were refreshed within the recent window, but additional or incomplete replies may be missing. Complete channel history is not included."
      : `Published video comments refreshed within the last ${limits.lookbackDays} days and configured page limits. Older threads, held comments and messages are not included.` },
    items: [...items.values()], failed: false, binding, coverage };
  } catch (error) {
    const code = error instanceof ReaderFailure ? error.code : "provider_error";
    // Reconnect/disconnect wins even over timeout/provider errors. No old-account
    // content may be persisted after its grant changes.
    try { assertCurrent(); } catch {
      return { source: { ...initial.source, available: false, connectionState: "reconnect_required", inboxState: "error", detail: failures.connection_changed },
        items: [], failed: true, binding: null, coverage };
    }
    if (["limit", "timeout", "disabled_comments"].includes(code)) {
      coverage.truncated = true; coverage.disabledComments = code === "disabled_comments";
      if (code === "timeout" && !items.size) return { source: { ...initial.source, inboxState: "error", detail: failures.timeout }, items: [], failed: true, binding: null, coverage };
      return { source: { ...initial.source, inboxState: "partial", detail: failures[code] }, items: [...items.values()], failed: false, binding, coverage };
    }
    return { source: { ...initial.source, available: false, inboxState: "error", connectionState: ["authentication_required", "scope_required"].includes(code) ? "reconnect_required" : "connected",
      detail: failures[code] }, items: [], failed: true, binding: null, coverage };
  }
}
