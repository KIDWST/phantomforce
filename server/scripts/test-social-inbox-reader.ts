import { legacySocialFixture } from "./legacy-social-fixture.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureRoot = mkdtempSync(join(tmpdir(), "pf-youtube-inbox-"));
process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = fixtureRoot;
const store = await import("../src/connectors/social-connection-store.js");
const fixture = await legacySocialFixture({ root: fixtureRoot });
const { readYouTubeInbox, getYouTubeInboxSource, getYouTubeInboxBinding, isYouTubeInboxBindingCurrent } = await import("../src/connectors/social-inbox-reader.js");
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("Unmocked network forbidden in YouTube inbox tests."); }) as typeof fetch;

const tenant = "client-chicagoshots", otherTenant = "hot-flash-docs";
const channelA = "UC" + "A".repeat(22), channelB = "UC" + "B".repeat(22), video = "abcdefghijk";
const token = "fixture-reader-access-token-NEVER-RETURN", refreshToken = "fixture-reader-refresh-token-NEVER-RETURN";
const scope = "https://www.googleapis.com/auth/youtube.readonly";
const stamp = new Date().toISOString();
let checks = 0;
const check = (condition: unknown, message: string) => { assert.ok(condition, message); checks += 1; };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
type Fixture = (url: URL, init?: RequestInit) => Response | Promise<Response>;
function provider(fixture: Fixture): typeof fetch {
  return (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.ok(["/youtube/v3/channels", "/youtube/v3/commentThreads", "/youtube/v3/comments"].includes(url.pathname));
    assert.equal(init?.method, "GET"); assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`);
    assert.equal(url.searchParams.has("key"), false); assert.equal(url.searchParams.has("access_token"), false);
    assert.equal(init?.body, undefined); assert.ok(init?.signal);
    if (url.pathname.endsWith("/channels")) { assert.equal(url.searchParams.get("mine"), "true"); return fixture(url, init); }
    if (url.pathname.endsWith("/commentThreads")) assert.equal(url.searchParams.get("allThreadsRelatedToChannelId"), channelA);
    return fixture(url, init);
  }) as typeof fetch;
}
const channelResponse = () => json({ items: [{ id: channelA }] });
async function connect(overrides: Record<string, any> = {}, workspace = tenant) {
  await fixture.importLegacy("youtube", { provider: "YouTube Data API", accessToken: token, refreshToken,
    accountId: channelA, scopes: [scope], expiresAt: new Date(Date.now() + 3600000).toISOString(), ...overrides }, workspace);
}
function comment(id: string, text = "How did you film this?", extra: Record<string, any> = {}) {
  return { id, snippet: { channelId: channelA, videoId: video, textOriginal: text, authorDisplayName: "Viewer", publishedAt: stamp, ...extra } };
}
function thread(id: string, replyCount = 0, extra: Record<string, any> = {}) {
  return { id: `thread-${id}`, snippet: { channelId: channelA, videoId: video, totalReplyCount: replyCount, topLevelComment: comment(id), ...extra } };
}
function noSecrets(value: unknown) {
  const output = JSON.stringify(value);
  check(!output.includes(token) && !output.includes(refreshToken) && !output.includes("provider-private-payload"), "No credentials or raw provider error text may escape.");
}
const emptyProvider = provider(url => url.pathname.endsWith("/channels") ? channelResponse() : json({ items: [] }));

try {
  let called = 0;
  const forbidden = (async () => { called += 1; throw new Error("Must not fetch."); }) as typeof fetch;
  const missing = await readYouTubeInbox(tenant, { fetcher: forbidden });
  check(missing.failed && !missing.binding && !missing.items.length && missing.source.connectionState === "not_connected", "Missing grants must have explicit source coverage.");
  check(called === 0 && !existsSync(fixture.roots.store), "A missing-account read must neither call the network nor write a store.");
  await connect({}, "phantomforce-owner");
  const invalid = await readYouTubeInbox("", { fetcher: forbidden });
  const alias = await readYouTubeInbox("Client-ChicagoShots", { fetcher: forbidden });
  check(invalid.failed && alias.failed && called === 0, "Invalid/mixed-case tenants must not fall back or alias into credential buckets.");
  const foreign = await readYouTubeInbox(otherTenant, { fetcher: forbidden });
  check(foreign.failed && called === 0, "Another tenant's valid authorization must not provide a fallback.");
  await connect({ scopes: ["https://www.googleapis.com/auth/yt-analytics.readonly"] });
  const missingScope = await readYouTubeInbox(tenant, { fetcher: forbidden });
  check(missingScope.failed && missingScope.source.connectionState === "scope_required" && called === 0, "Analytics-only grants do not authorize comment reading.");
  await connect({ expiresAt: new Date(Date.now() - 1000).toISOString() });
  const expired = await readYouTubeInbox(tenant, { fetcher: forbidden });
  check(expired.failed && expired.source.connectionState === "reconnect_required" && called === 0, "Expired tokens explicitly require reconnect; refresh credentials are not sent anywhere.");

  await connect();
  const beforeMetadata = readFileSync(fixture.roots.store, "utf8");
  const metadata = getYouTubeInboxSource(tenant);
  check(metadata.available && metadata.inboxState === "ready" && metadata.analyticsState === "not_applicable" && called === 0, "GET metadata is local; comment authorization never asserts analytics readiness.");
  const safeBinding = getYouTubeInboxBinding(tenant);
  check(safeBinding?.tenantId === tenant && safeBinding.accountId === channelA && Boolean(safeBinding.revision), "Local binding metadata contains only the tenant, selected channel and revision.");
  noSecrets(safeBinding);
  assert.equal(readFileSync(fixture.roots.store, "utf8"), beforeMetadata);

  // Thread pages and every reply page are read independently; included IDs and
  // provider URLs never redirect requests or manufacture extra identities.
  const seen: string[] = [];
  const complete = await readYouTubeInbox(tenant, { fetcher: provider(url => {
    seen.push(url.pathname + ":" + (url.searchParams.get("pageToken") || ""));
    if (url.pathname.endsWith("/channels")) return channelResponse();
    if (url.pathname.endsWith("/commentThreads")) return json(url.searchParams.has("pageToken")
      ? { items: [thread("top-one", 2), thread("top-two")] }
      : { items: [thread("top-one", 2)], nextPageToken: "next-threads", next: "https://evil.example/token" });
    const rootId = url.searchParams.get("parentId");
    assert.equal(rootId, "top-one");
    return json(url.searchParams.has("pageToken") ? { items: [comment("reply-one", "one", { parentId: rootId }), comment("reply-two", "two", { parentId: rootId })] }
      : { items: [comment("reply-one", "one", { parentId: rootId })], nextPageToken: "next-replies" });
  }) });
  check(!complete.failed && complete.source.inboxState === "ready", "A completed bounded window is ready.");
  check(complete.items.length === 4 && complete.coverage.threads === 2 && complete.coverage.replies === 2 && seen.length === 5, "All reply pages are imported once and repeated thread IDs are deduplicated.");
  check(complete.items.every(item => item.sourceId.startsWith(`youtube:${channelA}:`)), "Stable identity includes the selected channel.");
  check(complete.items.every(item => item.url?.startsWith(`https://www.youtube.com/watch?v=${video}&lc=`)), "Comment URLs are constructed from validated IDs and a canonical fixed origin.");
  check(complete.binding && isYouTubeInboxBindingCurrent(complete.binding), "The completed read returns a current persistence guard.");
  check(readFileSync(fixture.roots.store, "utf8") === beforeMetadata, "The reader never writes credentials or refreshes authorization state.");
  noSecrets(complete);

  const wrongTokenChannel = await readYouTubeInbox(tenant, { fetcher: provider(() => json({ items: [{ id: channelB }] })) });
  check(wrongTokenChannel.failed && !wrongTokenChannel.binding && !wrongTokenChannel.items.length, "A token for a different channel must fail closed.");
  const wrongThread = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("safe"), thread("foreign", 0, { channelId: channelB })] })) });
  check(wrongThread.failed && wrongThread.items.length === 0, "A different channel in any thread discards the entire batch.");
  const wrongReply = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : url.pathname.endsWith("/commentThreads") ? json({ items: [thread("parent", 1)] }) : json({ items: [comment("reply", "foreign", { parentId: "another-thread" })] })) });
  check(wrongReply.failed && !wrongReply.items.length, "A reply must bind to the requested parent thread.");

  const capped = await readYouTubeInbox(tenant, { limits: { maxThreadPages: 1, maxReplyPages: 1 }, fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : url.pathname.endsWith("/commentThreads") ? json({ items: [thread("cap", 2)], nextPageToken: "more-threads" })
      : json({ items: [comment("cap-reply", "hello", { parentId: "cap" })], nextPageToken: "more-replies" })) });
  check(!capped.failed && capped.source.inboxState === "partial" && capped.coverage.truncated && capped.items.length === 2, "Caps retain validated partial results without claiming complete replies/history.");
  const requestCap = await readYouTubeInbox(tenant, { limits: { maxRequests: 2 }, fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("cap-requests", 1)] })) });
  check(requestCap.coverage.requests === 2 && requestCap.source.inboxState === "partial" && requestCap.items.length === 1, "Total request cap includes channel validation and replies.");
  const itemCap = await readYouTubeInbox(tenant, { limits: { maxItems: 1 }, fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("one"), thread("two")] })) });
  check(itemCap.items.length === 1 && itemCap.coverage.truncated, "The item cap is enforced during a provider page.");
  const duplicateCursor = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("same-cursor")], nextPageToken: "repeat" })) });
  check(duplicateCursor.coverage.truncated && duplicateCursor.coverage.requests === 3, "Repeated cursors terminate safely instead of looping.");
  const old = new Date(Date.now() - 60 * 86400000).toISOString();
  const recentWindow = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("recent"), thread("older", 0, { topLevelComment: comment("older", "old", { publishedAt: old }) })], nextPageToken: "unbounded-history" })) });
  check(recentWindow.items.length === 1 && recentWindow.coverage.requests === 2, "Older threads stop the bounded recent window; history is not swept.");

  const disabled = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ error: { message: token, errors: [{ reason: "commentsDisabled" }] } }, 403)) });
  check(!disabled.failed && disabled.source.inboxState === "partial" && disabled.coverage.disabledComments && disabled.items.length === 0, "Disabled comments have explicit unavailable coverage rather than a false empty success.");
  for (const [status, reason] of [[401, "authError"], [403, "insufficientPermissions"], [403, "quotaExceeded"], [500, "backendError"]] as const) {
    const result = await readYouTubeInbox(tenant, { fetcher: provider(() => json({ error: { message: `${token} ${refreshToken} provider-private-payload`, errors: [{ reason }] } }, status)) });
    check(result.failed && result.items.length === 0, `Provider ${status}/${reason} is a failed sanitized source refresh.`);
    noSecrets(result);
  }
  const exception = await readYouTubeInbox(tenant, { fetcher: (async () => { throw new Error(`${token} provider-private-payload`); }) as typeof fetch });
  check(exception.failed, "Fetch exceptions become source errors."); noSecrets(exception);
  const badJson = await readYouTubeInbox(tenant, { fetcher: provider(() => new Response(`not-json-${token}`)) });
  check(badJson.failed, "Malformed provider JSON fails safely."); noSecrets(badJson);
  const oversized = await readYouTubeInbox(tenant, { fetcher: provider(() => new Response("{}", { headers: { "content-length": "3000000" } })) });
  check(oversized.failed, "Oversized provider bodies are rejected.");
  const oversizedStream = await readYouTubeInbox(tenant, { fetcher: provider(() => new Response("x".repeat(2_000_001))) });
  check(oversizedStream.failed, "Untrusted body length is bounded even without a Content-Length header.");
  const injected = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : json({ items: [thread("injected", 0, { topLevelComment: { ...comment("injected", `Echo ${token} and ${refreshToken}`, { authorDisplayName: token }), url: "javascript:alert(1)" } }),
      thread("malicious-id", 0, { topLevelComment: comment(`unsafe?token=${token}`) })] })) });
  check(injected.items.length === 1 && injected.source.inboxState === "partial" && injected.items[0].body.includes("[redacted]"), "Provider echoes are redacted and malformed identity cannot create a URL.");
  noSecrets(injected);

  const timeoutStart = Date.now();
  const timeout = await readYouTubeInbox(tenant, { limits: { requestTimeoutMs: 15, totalTimeoutMs: 40 }, fetcher: (() => new Promise(() => {})) as typeof fetch });
  check(Date.now() - timeoutStart < 500 && timeout.failed && timeout.source.inboxState === "error", "Ignoring AbortSignal cannot hang refresh; no-data timeouts never claim a successful sync.");
  const partialTimeout = await readYouTubeInbox(tenant, { limits: { requestTimeoutMs: 15, totalTimeoutMs: 100 }, fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : url.pathname.endsWith("/commentThreads") ? json({ items: [thread("timed-replies", 1)] }) : new Promise(() => {})) });
  check(!partialTimeout.failed && partialTimeout.source.inboxState === "partial" && partialTimeout.items.length === 1, "A later reply timeout preserves only validated partial content.");
  const underspecifiedReplies = await readYouTubeInbox(tenant, { fetcher: provider(url => url.pathname.endsWith("/channels") ? channelResponse()
    : url.pathname.endsWith("/commentThreads") ? json({ items: [thread("reply-gap", 3)] }) : json({ items: [comment("only-reply", "x", { parentId: "reply-gap" })] })) });
  check(underspecifiedReplies.source.inboxState === "partial", "Missing replies relative to the provider count remain explicit partial coverage.");

  // Another workspace changing is harmless; changes to this selected account,
  // same-account revisions, pending reconnects and disconnects invalidate work.
  for (const action of ["replace", "same-account", "pending", "disconnect", "other-tenant"] as const) {
    await connect();
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const reading = readYouTubeInbox(tenant, { fetcher: provider(async url => {
      if (url.pathname.endsWith("/channels")) return channelResponse();
      entered(); await held; return json({ items: [thread("race-content")] });
    }) });
    await waiting;
    if (action === "replace") await connect({ accountId: channelB });
    else if (action === "same-account") await connect();
    else if (action === "pending") await fixture.start("youtube", tenant);
    else if (action === "disconnect") await fixture.disconnect("youtube", tenant);
    else await connect({ accountId: channelB }, otherTenant);
    release(); const result = await reading;
    if (action === "other-tenant") check(!result.failed && result.items.length === 1, "Another workspace's reconnect does not interfere with this channel.");
    else check(result.failed && result.binding === null && result.items.length === 0, `${action} wins over an in-flight provider response; no stale data leaks.`);
    noSecrets(result);
  }
  await connect();
  const guarded = await readYouTubeInbox(tenant, { fetcher: emptyProvider });
  check(isYouTubeInboxBindingCurrent(guarded.binding), "Current guard is accepted before persistence.");
  await connect();
  check(!isYouTubeInboxBindingCurrent(guarded.binding), "A same-account reauthorization after reading fails the final persistence guard.");
  const expiredGuard = await readYouTubeInbox(tenant, { fetcher: emptyProvider });
  await connect({ expiresAt: new Date(Date.now() - 1000).toISOString() });
  check(!isYouTubeInboxBindingCurrent(expiredGuard.binding), "Expired current grants cannot be used at persistence time.");
  check(!isYouTubeInboxBindingCurrent(null), "Missing binding cannot authorize persistence.");
  noSecrets(getYouTubeInboxSource(tenant));
  console.log(`YouTube inbox reader: ${checks} meaningful assertions passed; fake providers and isolated storage only.`);
} finally { globalThis.fetch = originalFetch; }
