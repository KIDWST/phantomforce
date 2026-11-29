import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { googleGrantBindingId } from "../src/connectors/google-grant-vault.js";
import { discoverNativeYouTubeChannels, verifyNativeYouTubeChannel, type VerifiedNativeYouTubeChannel } from "../src/connectors/native-youtube-channel.js";
import { readNativeYouTubeComments, type NativeYouTubeCommentsContinuation, type NativeYouTubeInboxBinding } from "../src/connectors/native-youtube-comments.js";
import { readNativeYouTubeAnalytics, NATIVE_YOUTUBE_DAILY_METRICS } from "../src/connectors/native-youtube-analytics.js";
import { NativeYouTubeError, YOUTUBE_ENDPOINTS, YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE,
  type NativeYouTubeCode, type NativeYouTubeGrant, type NativeYouTubeTransportOptions } from "../src/connectors/native-youtube-transport.js";

// All requests use synthetic transports. No env/grants/accounts, network,
// persistence, production data or provider credentials are read or changed.
const NOW = Date.parse("2026-11-29T18:00:00Z"), CHANNEL = "UCabcdefghijklmnopqrstuv", OTHER = "UCABCDEFGHIJKLMNOPQRSTUV", VIDEO = "a1234567890";
const TOKEN = "fixture-youtube-access-never-real";
function grant(): NativeYouTubeGrant { return { identity: { projectId: "fixture-project", clientId: "fixture-client.apps.googleusercontent.com",
  principal: { issuer: "https://accounts.google.com", subject: "fixture-google-sub" } }, credentialRevision: 3, accessToken: TOKEN,
  expiresAt: new Date(NOW + 3_600_000).toISOString(), scopes: ["openid", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE] }; }
const channel = (id = CHANNEL, title = "Fixture Brand") => ({ id, snippet: { title, description: "fixture-channel-description" } });
const json = (url: string, value: unknown, status = 200, headers?: HeadersInit) => {
  const response = new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
  Object.defineProperty(response, "url", { value: url }); return response;
};
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(work: Promise<unknown>, code: NativeYouTubeCode) {
  await assert.rejects(work, (error: unknown) => error instanceof NativeYouTubeError && error.code === code
    && !JSON.stringify({ message: error.message, code: error.code, stack: error.stack }).includes(TOKEN)
    && !error.message.includes("fixture-provider-private")); checks++;
}
type Call = { url: URL; init?: RequestInit };
const calls: Call[] = [];
function transport(handler: (url: URL, init?: RequestInit) => unknown | Response | Promise<unknown | Response>): typeof fetch {
  return (async (value, init) => { const url = new URL(String(value)); calls.push({ url, init });
    const result = await handler(url, init); return result instanceof Response ? result : json(url.href, result); }) as typeof fetch;
}
function base(url: URL): unknown {
  if (url.origin + url.pathname === YOUTUBE_ENDPOINTS.userinfo) return { sub: grant().identity.principal.subject, email: "display-only@example.test" };
  if (url.origin + url.pathname === YOUTUBE_ENDPOINTS.channels) return { items: [channel()] };
  throw new Error("Unexpected synthetic endpoint");
}
const opts = (handler: Parameters<typeof transport>[0] = base, extra: NativeYouTubeTransportOptions = {}) => ({ fetcher: transport(handler), now: () => NOW, ...extra });
const g = grant();
const verified = await verifyNativeYouTubeChannel(g, CHANNEL, opts());
check(verified.channelId === CHANNEL && verified.identity.principal.subject !== CHANNEL, "Google principal and selected channel have separate identities");
check(verified.evidence === "channels.list:mine" && verified.credentialRevision === 3 && verified.expiresAt === new Date(NOW + 300_000).toISOString(), "Proof binds exact grant revision and a five-minute freshness bound");
check(Object.isFrozen(verified) && Object.isFrozen(verified.identity.principal), "Channel evidence is deeply immutable");
check(!JSON.stringify(verified).includes(TOKEN) && !JSON.stringify(verified).includes("display-only@example.test"), "Channel proof retains no token or display email");
check(calls[0].url.href === YOUTUBE_ENDPOINTS.userinfo && calls[1].url.searchParams.get("mine") === "true"
  && !calls[1].url.searchParams.has("id") && !calls[1].url.searchParams.has("managedByMe"), "Owned discovery checks token subject then mine, never a public lookup or CMS enumeration");
for (const call of calls) check(call.init?.method === "GET" && !call.init.body && call.init.redirect === "error" && call.init.credentials === "omit"
  && call.init.cache === "no-store" && new Headers(call.init.headers).get("authorization") === `Bearer ${TOKEN}`
  && !call.url.href.includes(TOKEN), "Transport sends bearer only in a fixed GET header");
const noChannels = await discoverNativeYouTubeChannels(g, opts(url => url.pathname.endsWith("/userinfo") ? base(url) : { items: [] }));
check(noChannels.channels.length === 0 && !noChannels.coverage.allBrandAccountsEnumerated, "An empty selected context is not all Brand accounts");
await rejects(verifyNativeYouTubeChannel(g, OTHER, opts()), "YOUTUBE_CHANNEL_MISMATCH");
const beforePrincipal = calls.length;
await rejects(discoverNativeYouTubeChannels(g, opts(() => ({ sub: "different-principal", email: "same@example.test" }))), "YOUTUBE_PRINCIPAL_MISMATCH");
check(calls.length === beforePrincipal + 1, "A mismatched Google subject never reaches channel discovery");
await rejects(discoverNativeYouTubeChannels(g, opts(() => ({ email: "same@example.test" }))), "YOUTUBE_PRINCIPAL_MISMATCH");
await rejects(discoverNativeYouTubeChannels(g, opts(url => url.pathname.endsWith("/userinfo") ? base(url) : { items: [channel(), channel()] })), "YOUTUBE_INVALID_RESPONSE");
const pagedChannels = await discoverNativeYouTubeChannels(g, opts(url => url.pathname.endsWith("/userinfo") ? base(url)
  : url.searchParams.has("pageToken") ? { items: [channel(OTHER)] } : { items: [channel()], nextPageToken: "channel-page-2" }));
check(pagedChannels.channels.length === 2 && pagedChannels.coverage.requests === 3 && !pagedChannels.coverage.truncated, "Selected context channel pagination is bounded and explicit");
const cappedChannels = await discoverNativeYouTubeChannels(g, { ...opts(url => url.pathname.endsWith("/userinfo") ? base(url) : { items: [channel()], nextPageToken: "next" }), maxPages: 1 });
check(cappedChannels.coverage.truncated, "Discovery cap does not claim complete coverage");
const redacted = await verifyNativeYouTubeChannel(g, CHANNEL, opts(url => url.pathname.endsWith("/userinfo") ? base(url) : { items: [channel(CHANNEL, TOKEN)] }));
check(redacted.title === "[redacted]", "An echoed bearer in provider display text is redacted");

for (const invalid of [ { ...grant(), identity: { ...grant().identity, projectId: "../project" } }, { ...grant(), credentialRevision: 0 },
  { ...grant(), accessToken: "with space" }, { ...grant(), expiresAt: "tomorrow" } ]) {
  const before = calls.length; await rejects(discoverNativeYouTubeChannels(invalid as NativeYouTubeGrant, opts()), "YOUTUBE_INPUT"); check(calls.length === before, "Invalid grant fails before I/O");
}
for (const scopes of [[], [YOUTUBE_READONLY_SCOPE], ["openid", YOUTUBE_ANALYTICS_READONLY_SCOPE]]) {
  const before = calls.length; await rejects(discoverNativeYouTubeChannels({ ...grant(), scopes }, opts()), "YOUTUBE_SCOPE_REQUIRED"); check(calls.length === before, "Required principal/channel scopes are checked before I/O");
}
await rejects(discoverNativeYouTubeChannels({ ...grant(), expiresAt: new Date(NOW).toISOString() }, opts()), "YOUTUBE_AUTHENTICATION_REQUIRED");
await rejects(discoverNativeYouTubeChannels(g, { ...opts(), maxPages: 99 }), "YOUTUBE_INPUT");

// Mutation while userinfo is pending must not retarget subsequent requests/proof.
let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); const mutable = grant();
const pending = verifyNativeYouTubeChannel(mutable, CHANNEL, opts(async url => { if (url.pathname.endsWith("/userinfo")) { await held; return base(url); } return base(url); }));
mutable.accessToken = "changed-token"; mutable.identity.principal.subject = "changed-sub"; mutable.identity.projectId = "changed-project"; mutable.scopes.length = 0;
release(); const snapshotted = await pending;
check(snapshotted.identity.projectId === g.identity.projectId && snapshotted.identity.principal.subject === g.identity.principal.subject,
  "Caller mutation during transport cannot change proof identity");

function binding(tenantId = "chicagoshots", channelId = CHANNEL): NativeYouTubeInboxBinding {
  return { tenantId, connectionId: googleGrantBindingId({ tenantId, identity: g.identity, resourceType: "youtube_channel", resourceId: channelId }),
    principalId: g.identity.principal.subject, channelId, revision: "7" };
}
function comment(id: string, parentId?: string, body = "Fixture published comment", publishedAt = "2026-11-28T12:00:00Z") {
  return { id, snippet: { channelId: CHANNEL, videoId: VIDEO, ...(parentId ? { parentId } : {}), textDisplay: body,
    authorDisplayName: "Fixture viewer", authorChannelId: { value: OTHER }, publishedAt, updatedAt: publishedAt, likeCount: 2 } };
}
function thread(id: string, replyCount = 0, publishedAt?: string) { return { id: "thread-" + id,
  snippet: { channelId: CHANNEL, videoId: VIDEO, totalReplyCount: replyCount, topLevelComment: comment(id, undefined, undefined, publishedAt) } }; }
function commentPages(url: URL) {
  const endpoint = url.origin + url.pathname, page = url.searchParams.get("pageToken");
  if (endpoint === YOUTUBE_ENDPOINTS.threads) return page === "T2" ? { items: [thread("top2")], nextPageToken: "T3" }
    : page === "T3" ? { items: [thread("old", 0, "2026-09-01T00:00:00Z")] } : { items: [thread("top1", 2)], nextPageToken: "T2" };
  if (endpoint === YOUTUBE_ENDPOINTS.replies) return page === "R2" ? { items: [comment("reply2", "top1")] }
    : { items: [comment("reply1", "top1")], nextPageToken: "R2" };
  return base(url);
}
const readInput = () => ({ grant: grant(), channelProof: verified, binding: binding(), windowStart: "2026-11-10T00:00:00.000Z" });
const batchOptions = { ...opts(commentPages), pageSize: 1, maxItems: 2, maxThreadPages: 1, maxReplyPages: 1 };
const first = await readNativeYouTubeComments(readInput(), batchOptions);
check(first.items.map(item => item.id).join() === "top1,reply1" && !first.complete && first.coverage.canContinue, "First capped batch stages root and first reply only");
check(first.continuation?.pendingReplies[0].nextPageToken === "R2" && first.continuation.nextThreadPageToken === "T2", "Checkpoint retains exact pending reply and thread pages");
check(first.items[0].body === "Fixture published comment" && first.items[1].kind === "reply"
  && first.items[1].parentId === "top1" && first.items[0].sourceId === `youtube:${CHANNEL}:top1`, "Native comment DTO preserves reply identity and plain text");
check(new URL(first.items[0].sourceUrl).searchParams.get("v") === VIDEO && new URL(first.items[0].sourceUrl).searchParams.get("lc") === "top1", "Comment links preserve fixed validated video/comment IDs");
check(!first.coverage.communityPostsIncluded && !first.coverage.repliesToOlderThreadsIncluded && !first.coverage.completeHistory,
  "Coverage explicitly excludes unsupported posts, old-thread replies and full history");
const durable = JSON.parse(JSON.stringify(first.continuation)) as NativeYouTubeCommentsContinuation;
const freshProof = await verifyNativeYouTubeChannel(g, CHANNEL, opts());
const second = await readNativeYouTubeComments({ ...readInput(), channelProof: freshProof, continuation: durable }, batchOptions);
check(second.items.map(item => item.id).join() === "reply2,top2" && !second.complete && second.continuation?.totalItems === 4,
  "Serialized encrypted-only continuation resumes with a fresh same-grant proof, without repeating root/replies");
const third = await readNativeYouTubeComments({ ...readInput(), continuation: second.continuation }, batchOptions);
check(third.complete && third.continuation === null && third.items.length === 0 && third.coverage.totalItems === 4,
  "Promotion is allowed only after the top-level window and its reply queues are exhausted");
check(Object.isFrozen(first.continuation) && Object.isFrozen(first.items[0]), "Batch and checkpoint are immutable");
check(!JSON.stringify(first).includes(TOKEN), "Results/checkpoints contain no raw grant");
const all = await readNativeYouTubeComments(readInput(), { ...opts(commentPages), pageSize: 1 });
check(all.complete && all.items.length === 4 && all.coverage.requests === 5, "Uncapped traversal agrees with resumed snapshot");
for (const mutation of [ (c: NativeYouTubeCommentsContinuation) => { c.binding.tenantId = "gridiron-queens"; },
  (c: NativeYouTubeCommentsContinuation) => { c.binding.revision = "8"; }, (c: NativeYouTubeCommentsContinuation) => { c.credentialRevision++; },
  (c: NativeYouTubeCommentsContinuation) => { c.grantFingerprint = "0".repeat(64); }, (c: NativeYouTubeCommentsContinuation) => { c.expiresAt = NOW; },
  (c: NativeYouTubeCommentsContinuation) => { c.seenIds.push(c.seenIds[0]); }, (c: NativeYouTubeCommentsContinuation) => { (c as any).accessToken = TOKEN; } ]) {
  const cursor = structuredClone(durable); mutation(cursor); const before = calls.length;
  await rejects(readNativeYouTubeComments({ ...readInput(), continuation: cursor }, opts(commentPages)), "YOUTUBE_CONTINUATION_INVALID");
  check(calls.length === before, "Mismatched/corrupt continuation is rejected before provider I/O");
}
await rejects(readNativeYouTubeComments({ ...readInput(), binding: { ...binding(), channelId: OTHER } }, opts(commentPages)), "YOUTUBE_CHANNEL_MISMATCH");
await rejects(readNativeYouTubeComments({ ...readInput(), channelProof: structuredClone(verified) }, opts(commentPages)), "YOUTUBE_PROOF_REQUIRED");
await rejects(readNativeYouTubeComments({ ...readInput(), grant: { ...g, credentialRevision: 4 } }, opts(commentPages)), "YOUTUBE_PROOF_REQUIRED");
await rejects(readNativeYouTubeComments(readInput(), { ...opts(commentPages), now: () => NOW + 300_001 }), "YOUTUBE_PROOF_REQUIRED");
for (const change of [ (value: any) => { value.snippet.channelId = OTHER; }, (value: any) => { value.snippet.topLevelComment.snippet.videoId = "z1234567890"; },
  (value: any) => { value.snippet.totalReplyCount = -1; }, (value: any) => { value.snippet.topLevelComment.snippet.likeCount = "2"; } ]) {
  const value = thread("bad"); change(value);
  await rejects(readNativeYouTubeComments(readInput(), opts(() => ({ items: [value] }))),
    value.snippet.channelId === OTHER || value.snippet.topLevelComment.snippet.videoId !== VIDEO ? "YOUTUBE_CHANNEL_MISMATCH" : "YOUTUBE_INVALID_RESPONSE");
}
await rejects(readNativeYouTubeComments(readInput(), opts(url => url.pathname.endsWith("/comments") ? { items: [comment("badreply", "wrong-parent")] } : { items: [thread("top1", 1)] })), "YOUTUBE_CHANNEL_MISMATCH");
const replyGap = await readNativeYouTubeComments(readInput(), opts(url => url.pathname.endsWith("/comments") ? { items: [] } : { items: [thread("top1", 2)] }));
check(!replyGap.complete && replyGap.coverage.paused === "reply_count_changed" && !replyGap.coverage.canContinue, "A reply count gap pauses staging and cannot falsely promote");
const disabled = await readNativeYouTubeComments(readInput(), opts(url => json(url.href, { error: { errors: [{ reason: "commentsDisabled" }] } }, 403)));
check(!disabled.complete && disabled.coverage.disabledComments && disabled.continuation === null, "Disabled comments do not produce a complete empty snapshot");
const cappedRequests = await readNativeYouTubeComments(readInput(), { ...opts(commentPages), pageSize: 1, maxRequests: 1 });
check(!cappedRequests.complete && cappedRequests.continuation?.pendingReplies.length === 1 && cappedRequests.coverage.requests === 1,
  "Request ceiling retains resumable queue rather than losing already fetched roots");
const secretComment = await readNativeYouTubeComments(readInput(), opts(() => ({ items: [{ ...thread("secret"), snippet: { ...thread("secret").snippet,
  topLevelComment: comment("secret", undefined, TOKEN + "x".repeat(13000)) } }] })));
check(secretComment.items[0].bodyTruncated && secretComment.items[0].body.length === 12000 && !secretComment.items[0].body.includes(TOKEN), "Plain body previews are bounded and redact echoed credentials");
await rejects(readNativeYouTubeComments(readInput(), opts(() => ({ items: [thread(TOKEN)] }))), "YOUTUBE_INVALID_RESPONSE");
await rejects(readNativeYouTubeComments(readInput(), opts(() => ({ items: [thread("loop")], nextPageToken: "repeat-page" }))), "YOUTUBE_INVALID_RESPONSE");
await rejects(readNativeYouTubeComments(readInput(), opts(() => ({ items: [thread("bad-date", 0, "2026-02-30T00:00:00Z")] }))), "YOUTUBE_INVALID_RESPONSE");
const maxBatches = structuredClone(durable); maxBatches.batches = 128;
const beforePaused = calls.length;
const pausedBatch = await readNativeYouTubeComments({ ...readInput(), continuation: maxBatches }, opts(commentPages));
check(!pausedBatch.complete && pausedBatch.coverage.paused === "batch_limit" && !pausedBatch.coverage.canContinue && calls.length === beforePaused,
  "Hard batch limit pauses without fetching or falsely promoting a partial window");
const maximumCursor = structuredClone(durable);
maximumCursor.seenIds = Array.from({ length: 2000 }, (_, index) => index.toString().padStart(4, "0") + "x".repeat(196));
maximumCursor.totalItems = maximumCursor.seenIds.length;
maximumCursor.pendingReplies[0].topId = maximumCursor.seenIds[0];
const capacityBefore = calls.length;
const capacityBatch = await readNativeYouTubeComments({ ...readInput(), continuation: maximumCursor }, opts(commentPages));
check(!capacityBatch.complete && capacityBatch.coverage.paused === "capacity" && calls.length === capacityBefore
  && Buffer.byteLength(JSON.stringify(capacityBatch.continuation)) < 1024 * 1024,
  "Worst-case long IDs still fit encrypted checkpoint budget and pause at hard capacity before I/O");
const oversizedWindow = structuredClone(durable); oversizedWindow.windowStart = "2000-01-01T00:00:00.000Z";
await rejects(readNativeYouTubeComments({ ...readInput(), windowStart: undefined, continuation: oversizedWindow }, opts(commentPages)), "YOUTUBE_CONTINUATION_INVALID");
const otherClient = { ...grant(), identity: { ...grant().identity, clientId: "different-client.apps.googleusercontent.com" } };
await rejects(readNativeYouTubeComments({ ...readInput(), grant: otherClient }, opts(commentPages)), "YOUTUBE_PROOF_REQUIRED");
// A pending provider read cannot retarget the output to caller-mutated DTOs.
let releaseComments!: () => void; const heldComments = new Promise<void>(resolve => { releaseComments = resolve; });
const mutableRead = readInput();
const pendingRead = readNativeYouTubeComments(mutableRead, opts(async () => { await heldComments; return { items: [thread("snapshot")] }; }));
mutableRead.binding.tenantId = "hot-flash-docs"; mutableRead.binding.revision = "999"; mutableRead.grant.identity.projectId = "changed-project";
releaseComments(); const snapshottedRead = await pendingRead;
check(snapshottedRead.binding.tenantId === "chicagoshots" && snapshottedRead.binding.revision === "7", "Caller mutation while comments fetch is pending cannot cross workspace/revision");

function analytics(rows: unknown = [["2026-11-26", 0, 1.5, 2, 3, 4, 5, 6], ["2026-11-28", 10, 20, 0, 0, 0, 0, 0]]) {
  return { columnHeaders: ["day", ...NATIVE_YOUTUBE_DAILY_METRICS].map((name, index) => ({ name, columnType: index ? "METRIC" : "DIMENSION", dataType: index ? index === 2 ? "FLOAT" : "INTEGER" : "STRING" })), rows };
}
const analyticsInput = () => ({ grant: grant(), channelProof: verified, startDate: "2026-11-26", endDate: "2026-11-29" });
const report = await readNativeYouTubeAnalytics(analyticsInput(), opts(() => analytics()));
check(report.observations.length === 2 && report.observations[0].metrics.views === 0 && report.observations[0].metrics.estimatedMinutesWatched === 1.5,
  "Measured zero remains zero, daily decimal watch time remains numeric");
check(report.coverage.requestedDays === 4 && report.coverage.returnedDays === 2 && report.coverage.lastReturnedDay === "2026-11-28"
  && report.coverage.missingDays === "unavailable_not_zero" && !report.coverage.completeThroughRequestedEnd, "Missing/lagged days are never zero-filled or called complete");
check(report.period.timeZone === "America/Los_Angeles" && report.metricSemantics === "daily_activity", "Analytics dates use YouTube Pacific calendar days, never lifetime snapshot sums");
const last = calls.at(-1)!;
check(last.url.origin + last.url.pathname === YOUTUBE_ENDPOINTS.analytics && last.url.searchParams.get("ids") === `channel==${CHANNEL}`
  && last.url.searchParams.get("dimensions") === "day" && !last.url.searchParams.has("onBehalfOfContentOwner")
  && !last.url.searchParams.get("metrics")?.includes("Revenue"), "Report uses verified channel identity, fixed daily metrics and no monetary/CMS query");
const empty = await readNativeYouTubeAnalytics(analyticsInput(), opts(() => ({ ...analytics(), rows: undefined })));
check(empty.observations.length === 0 && empty.coverage.lastReturnedDay === null, "An unavailable empty analytics report does not invent measurements");
const noAnalytics = { ...grant(), scopes: ["openid", YOUTUBE_READONLY_SCOPE] }, noAnalyticsProof = await verifyNativeYouTubeChannel(noAnalytics, CHANNEL, opts());
const beforeNoScope = calls.length;
await rejects(readNativeYouTubeAnalytics({ ...analyticsInput(), grant: noAnalytics, channelProof: noAnalyticsProof }, opts()), "YOUTUBE_SCOPE_REQUIRED");
check(calls.length === beforeNoScope, "No analytics provider request without both actual read scopes");
for (const datePair of [["2026-02-30", "2026-03-01"], ["2026-11-29", "2026-11-28"], ["2026-01-01", "2026-11-28"], ["2026-11-29", "2026-11-30"]]) {
  const before = calls.length; await rejects(readNativeYouTubeAnalytics({ ...analyticsInput(), startDate: datePair[0], endDate: datePair[1] }, opts()), "YOUTUBE_INPUT");
  check(calls.length === before, "Invalid/oversized/future report periods fail before I/O");
}
for (const rows of [ [["2026-11-26", -1, 0, 0, 0, 0, 0, 0]], [["2026-11-26", "1", 0, 0, 0, 0, 0, 0]],
  [["2026-11-26", 1.5, 0, 0, 0, 0, 0, 0]], [["2026-11-25", 1, 0, 0, 0, 0, 0, 0]],
  [["2026-11-26", 1, 0, 0, 0, 0, 0, 0], ["2026-11-26", 2, 0, 0, 0, 0, 0, 0]], [["2026-02-30", 1, 0, 0, 0, 0, 0, 0]] ])
  await rejects(readNativeYouTubeAnalytics(analyticsInput(), opts(() => analytics(rows))), "YOUTUBE_INVALID_RESPONSE");
const wrongHeaders = analytics(); wrongHeaders.columnHeaders[1].name = "estimatedRevenue";
await rejects(readNativeYouTubeAnalytics(analyticsInput(), opts(() => wrongHeaders)), "YOUTUBE_INVALID_RESPONSE");
const utcMidnight = Date.parse("2026-11-30T01:00:00Z"), midnightGrant = { ...grant(), expiresAt: new Date(utcMidnight + 3_600_000).toISOString() };
const midnightProof = await verifyNativeYouTubeChannel(midnightGrant, CHANNEL, { ...opts(), now: () => utcMidnight });
const beforeFuturePacific = calls.length;
await rejects(readNativeYouTubeAnalytics({ grant: midnightGrant, channelProof: midnightProof, startDate: "2026-11-30", endDate: "2026-11-30" },
  { ...opts(), now: () => utcMidnight }), "YOUTUBE_INPUT");
check(calls.length === beforeFuturePacific, "UTC midnight does not allow a report for tomorrow in YouTube Pacific time");
let releaseReport!: () => void; const heldReport = new Promise<void>(resolve => { releaseReport = resolve; }); const mutableReport = analyticsInput();
const pendingReport = readNativeYouTubeAnalytics(mutableReport, opts(async () => { await heldReport; return analytics(); }));
mutableReport.startDate = "2020-01-01"; mutableReport.endDate = "2099-01-01"; mutableReport.grant.identity.clientId = "different.apps.googleusercontent.com";
releaseReport(); const snapshottedReport = await pendingReport;
check(snapshottedReport.period.startDate === "2026-11-26" && snapshottedReport.period.endDate === "2026-11-29", "In-flight report retains original validated period and grant");

for (const [status, reason, code] of [[401, "invalidCredentials", "YOUTUBE_AUTHENTICATION_REQUIRED"], [403, "forbidden", "YOUTUBE_ACCESS_DENIED"],
  [403, "quotaExceeded", "YOUTUBE_RATE_LIMITED"], [429, "rateLimitExceeded", "YOUTUBE_RATE_LIMITED"], [404, "notFound", "YOUTUBE_NOT_FOUND"],
  [500, "backendError", "YOUTUBE_UNAVAILABLE"]] as const)
  await rejects(discoverNativeYouTubeChannels(g, opts(url => json(url.href, { error: { message: "fixture-provider-private" + TOKEN, errors: [{ reason }] } }, status))), code);
await rejects(discoverNativeYouTubeChannels(g, opts(() => { throw new Error(TOKEN); })), "YOUTUBE_UNAVAILABLE");
await rejects(discoverNativeYouTubeChannels(g, opts(url => json("https://evil.example.test/", { sub: g.identity.principal.subject }))), "YOUTUBE_UNAVAILABLE");
await rejects(discoverNativeYouTubeChannels(g, opts(url => { const response = json(url.href, {}); Object.defineProperty(response, "redirected", { value: true }); return response; })), "YOUTUBE_UNAVAILABLE");
await rejects(discoverNativeYouTubeChannels(g, opts(url => json(url.href, {}, 200, { "content-length": "1048577" }))), "YOUTUBE_INVALID_RESPONSE");
await rejects(discoverNativeYouTubeChannels(g, opts(url => { const response = new Response("x".repeat(1_048_577)); Object.defineProperty(response, "url", { value: url.href }); return response; })), "YOUTUBE_INVALID_RESPONSE");
await rejects(discoverNativeYouTubeChannels(g, { ...opts(() => new Promise(() => {})), requestTimeoutMs: 5 }), "YOUTUBE_TIMEOUT");
let bodyCancelled = false;
await rejects(discoverNativeYouTubeChannels(g, { ...opts(url => {
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
    cancel() { bodyCancelled = true; } })); Object.defineProperty(response, "url", { value: url.href }); return response;
}), requestTimeoutMs: 5 }), "YOUTUBE_TIMEOUT");
check(bodyCancelled, "Timeout cancels a stalled streaming response without waiting for provider cancellation");
let lateCancelled = false, releaseLate!: (value: unknown) => void;
const lateResponse = new Promise(resolve => { releaseLate = resolve; });
await rejects(discoverNativeYouTubeChannels(g, { ...opts(async url => {
  await lateResponse; const response = new Response(new ReadableStream<Uint8Array>({ cancel() { lateCancelled = true; } }));
  Object.defineProperty(response, "url", { value: url.href }); return response;
}), requestTimeoutMs: 5 }), "YOUTUBE_TIMEOUT");
releaseLate(undefined); await tick();
check(lateCancelled, "A late response arriving after timeout has its body cancelled and cannot mint evidence");
const abort = new AbortController(); const aborted = discoverNativeYouTubeChannels(g, { ...opts(() => new Promise(() => {})), signal: abort.signal });
await tick(); abort.abort(); await rejects(aborted, "YOUTUBE_CANCELLED");
const alreadyAborted = new AbortController(); alreadyAborted.abort(); const beforeAbort = calls.length;
await rejects(discoverNativeYouTubeChannels(g, { ...opts(), signal: alreadyAborted.signal }), "YOUTUBE_CANCELLED");
check(calls.length === beforeAbort, "Cancelled operations issue no provider request");
console.log(`Native YouTube synthetic transport checks passed: ${checks}`);
