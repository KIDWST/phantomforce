import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertNativeFacebookPageProof, ensureNativeFacebookPageSubscriptions, readNativeFacebookAnalytics, readNativeFacebookComments, verifyNativeFacebookPage, type NativeFacebookPageSource, type NativeFacebookPageProof } from "../src/connectors/native-facebook-pages-reader.js";

let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const initial = Date.parse("2026-11-29T18:00:00Z"); let at = initial, mode = "normal";
const scope: NativeFacebookPageSource = { root: await mkdtemp(join(tmpdir(), "pf-meta-reader-")), appId: "123456", appEpoch: 1, configRevision: 1, tenantId: "brand-a", recordId: "R".repeat(43), connectionVersion: 1, epoch: "E".repeat(43), bindingId: "B".repeat(43), bindingRevision: 1, cacheRevision: 1, principalId: "777", pageId: "555", appSecret: "synthetic-private-app-secret", accessToken: "synthetic-private-page-access-token", expiresAt: initial + 86400000, dataAccessExpiresAt: initial + 86400000, features: { comments: true, analytics: true, liveUpdates: true }, tasks: ["MODERATE", "ANALYZE", "MANAGE"] };
const callbackUrl = "https://app.phantomforce.online/api/native-meta/callbacks/123456/webhook", requests: Array<{ path: string; after: string | null; fields: string | null; method: string }> = [];
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const post = (index: number) => ({ id: "555_" + index, from: { id: "555" }, is_published: true, created_time: "2026-11-28T10:00:00+0000" });
const comment = (index: number) => ({ id: String(2000 + index), from: { id: "888", name: "A literal <script>author</script>" }, message: "Comment " + index, created_time: "2026-11-29T10:00:00+0000" });
const fetcher: typeof fetch = async (input, options) => {
  const url = new URL(String(input)); assert.equal(url.origin, "https://graph.facebook.com"); assert.ok(url.pathname.startsWith("/v27.0/"));
  requests.push({ path: url.pathname, after: url.searchParams.get("after"), fields: url.searchParams.get("subscribed_fields"), method: options?.method || "GET" });
  if (url.pathname.endsWith("/debug_token")) return response({ data: { app_id: mode === "wrong-app" ? "654321" : scope.appId, is_valid: mode !== "invalid-token", user_id: mode === "wrong-principal" ? "999" : scope.principalId, profile_id: mode === "wrong-profile" ? "999" : scope.pageId, expires_at: Math.floor((initial + (mode === "short-expiry" ? 1000 : 86400000)) / 1000), data_access_expires_at: Math.floor((initial + 86400000) / 1000), scopes: ["pages_read_engagement", "pages_read_user_content", "read_insights", "pages_show_list", "pages_manage_metadata"].filter(value => mode !== "no-user-content" || value !== "pages_read_user_content"), ...(mode === "wrong-granular" ? { granular_scopes: [{ scope: "pages_read_user_content", target_ids: ["999"] }] } : {}) } });
  if (url.pathname === "/v27.0/me") return response({ id: mode === "wrong-page" ? "999" : scope.pageId, name: "Synthetic Page" });
  if (url.pathname.endsWith("/feed")) {
    if (mode === "many") return response({ data: Array.from({ length: 25 }, (_, index) => post(index + 1)) });
    if (mode === "cursor-cycle") return response({ data: [post(1)], paging: { next: "https://attacker.invalid/NEVER-FOLLOW", cursors: { after: "opaque-feed-cursor" } } });
    return response({ data: [post(1), { ...post(2), from: { id: "999" } }, { ...post(3), is_published: false }, { ...post(4), created_time: "2025-01-01T00:00:00Z" }] });
  }
  if (url.pathname.endsWith("/comments")) {
    if (mode === "many") { const index = Number(url.pathname.split("/").at(-2)!.split("_")[1]); return response({ data: [comment(index)] }); }
    if (mode === "invalid-date") return response({ data: [{ ...comment(1), created_time: "2026-02-30T00:00:00Z" }] });
    return response({ data: [comment(1), { ...comment(2), parent: { id: "2001" }, message: "Reply <script>literal</script>" }, { ...comment(3), message: "X".repeat(12001) }, { ...comment(4), message: "Do not expose " + scope.accessToken }, { ...comment(5), created_time: "2025-01-01T00:00:00Z" }] });
  }
  if (url.pathname.endsWith("/insights")) { const metric = url.searchParams.get("metric"); if (metric === "page_media_view") return response({ error: { code: 100, message: scope.appSecret } }, 400); return response({ data: [{ name: metric, period: "day", values: [{ value: mode === "bad-metric" && metric === "page_follows" ? { hidden: 40 } : metric === "page_follows" ? 40 : 6, end_time: "2026-11-29T00:00:00-0800" }] }] }); }
  if (url.pathname === "/v27.0/123456/subscriptions") return response({ data: [{ object: "page", active: true, callback_url: mode === "wrong-callback" ? "https://attacker.invalid/callback" : callbackUrl, fields: [{ name: "feed", version: "v27.0" }, { name: "ratings", version: "v27.0" }] }] });
  if (url.pathname.endsWith("/subscribed_apps") && options?.method === "POST") return mode === "ratings-rejected" && url.searchParams.get("subscribed_fields") === "feed,ratings" ? response({ error: { code: 100 } }, 400) : response({ success: true });
  if (url.pathname.endsWith("/subscribed_apps")) return response({ data: [{ id: scope.appId, subscribed_fields: ["feed", ...(["feed-only", "ratings-rejected"].includes(mode) ? [] : ["ratings"])] }] });
  throw Error("Unexpected fixture endpoint");
};
const options = { fetcher, now: () => at };
let verified = await verifyNativeFacebookPage(scope, options);
check(verified.capabilities.comments && verified.capabilities.analytics && verified.capabilities.liveUpdates, "Actual debug and Page identity allow operation-specific task/scopes");
check(assertNativeFacebookPageProof(verified.proof, scope, "verify", options.now).displayName === "Synthetic Page", "Opaque proof returns its actual authenticated payload");
for (const key of ["appEpoch", "configRevision", "connectionVersion", "bindingRevision", "cacheRevision"] as const) { assert.throws(() => assertNativeFacebookPageProof(verified.proof, { ...scope, [key]: scope[key] + 1 }, "verify", options.now)); checks++; }
assert.throws(() => assertNativeFacebookPageProof({} as NativeFacebookPageProof, scope, "verify", options.now)); checks++;
assert.throws(() => assertNativeFacebookPageProof(verified.proof, scope, "comments", options.now)); checks++;
for (mode of ["wrong-app", "wrong-principal", "wrong-profile", "wrong-page", "invalid-token"]) { await assert.rejects(verifyNativeFacebookPage(scope, options), { code: "META_AUTH_REQUIRED" }); checks++; }
mode = "wrong-granular"; verified = await verifyNativeFacebookPage(scope, options); check(!verified.capabilities.comments && verified.capabilities.analytics, "Wrong Page granular scope cannot borrow another Page's comment access");
mode = "no-user-content"; verified = await verifyNativeFacebookPage(scope, options); check(!verified.capabilities.comments && !verified.capabilities.liveUpdates && verified.capabilities.analytics, "Losing user-content access hides both cached comments and recommendation events while preserving Analytics");
await assert.rejects(ensureNativeFacebookPageSubscriptions(scope, { ...options, callbackUrl, includeRatings: true }), { code: "META_SCOPE_REQUIRED" }); checks++;
mode = "normal"; const analyzeOnly = await verifyNativeFacebookPage({ ...scope, tasks: ["ANALYZE"] }, options); check(!analyzeOnly.capabilities.comments && analyzeOnly.capabilities.analytics, "ANALYZE task cannot masquerade as MODERATE");
await assert.rejects(readNativeFacebookComments({ ...scope, tasks: ["ANALYZE"] }, options), { code: "META_SCOPE_REQUIRED" }); checks++;
let comments = await readNativeFacebookComments(scope, options);
check(comments.complete && comments.checkpoint === null && comments.items.length === 4, "Only accessible owned published posts and in-window comments are read");
check(comments.items[1].kind === "reply" && comments.items[1].parentId === "2001", "Stream replies retain their actual parent");
check(comments.items[2].body.length === 12000 && comments.items[2].bodyTruncated, "Long comment bodies are bounded with explicit truncation");
check(comments.items[3].body === "" && comments.items.every(row => !JSON.stringify(row).includes(scope.accessToken)), "Provider secrets cannot enter retained display fields");
check(comments.items[0].authorNamespace === "page_scoped" && comments.items[0].authorId !== scope.principalId, "Page-scoped author identity is never equated with the human login ASID");
check(comments.coverage.state === "partial" && comments.coverage.bounded && comments.coverage.detail.includes("Older posts"), "An exhausted accessible scan does not claim complete Page history");
check(comments.items.every(row => row.status === "new" && row.categoryId === "general" && row.version === 1), "Actual observed rows begin with literal private triage defaults");
check(comments.items[0].sourceUrl?.startsWith("https://www.facebook.com/permalink.php?"), "Source URLs are reconstructed from verified IDs");
comments.items = []; check(assertNativeFacebookPageProof(comments.proof, scope, "comments", options.now).items.length === 4, "Replacing a returned DTO cannot replace its sealed payload");
assert.throws(() => { assertNativeFacebookPageProof(comments.proof, scope, "comments", options.now).items[0].body = "tamper"; }); checks++;
mode = "many"; const collected: string[] = []; let checkpoint: string | undefined;
for (let batch = 0; batch < 6; batch++) { const before = requests.length, result = await readNativeFacebookComments(scope, { ...options, checkpoint }); check(requests.length - before <= 12, "Resumable batches preserve the shared request budget"); collected.push(...result.items.map(row => row.providerId)); if (result.complete) { checkpoint = undefined; break; } checkpoint = result.checkpoint!; check(Boolean(checkpoint) && result.pausedReason === null, "Normal bounded scans can continue from a private checkpoint without a hard pause"); }
check(collected.length === 25 && new Set(collected).size === 25 && checkpoint === undefined, "Multiple actual batches cover each owned post once without replaying saved pages");
const partial = await readNativeFacebookComments(scope, options); const beforeTamper = requests.length;
await assert.rejects(readNativeFacebookComments({ ...scope, cacheRevision: 2 }, { ...options, checkpoint: partial.checkpoint! }), { code: "META_INPUT" }); checks++;
check(requests.length === beforeTamper, "Wrong source checkpoint is rejected before provider work");
mode = "cursor-cycle"; await assert.rejects(readNativeFacebookComments(scope, options), { code: "META_RESPONSE" }); checks++;
check(requests.every(row => row.path.startsWith("/v27.0/")), "Hostile paging.next is never followed");
mode = "invalid-date"; await assert.rejects(readNativeFacebookComments(scope, options), { code: "META_RESPONSE" }); checks++;
mode = "normal"; const analytics = await readNativeFacebookAnalytics(scope, options);
check(analytics.metrics.length === 3 && analytics.metrics[0].semantics === "snapshot" && analytics.metrics[2].semantics === "flow", "Followers remain snapshots and engagement remains a flow");
check(analytics.metrics[0].points[0].reportingDate === "2026-11-29" && analytics.metrics[0].points[0].periodEndAt === "2026-11-29T08:00:00.000Z", "Provider literal reporting date and actual period-end instant both survive");
check(analytics.metrics[1].state === "unavailable" && analytics.metrics[1].points.length === 0 && analytics.metrics[2].state === "ready", "A retired or failing metric has no substituted zero and preserves independent metrics");
mode = "bad-metric"; const bad = await readNativeFacebookAnalytics(scope, options); check(bad.metrics[0].state === "unavailable" && bad.metrics[2].state === "ready", "Malformed metric values fail only their metric");
mode = "normal"; let subscriptions = await ensureNativeFacebookPageSubscriptions(scope, { ...options, callbackUrl, includeRatings: true });
check(subscriptions.coverage.liveUpdates.state === "ready" && subscriptions.coverage.reviews.state === "events_ready" && subscriptions.coverage.reviews.historicalBackfill === false, "Only actual app and Page readback confirms forward-only review events");
mode = "feed-only"; subscriptions = await ensureNativeFacebookPageSubscriptions(scope, { ...options, callbackUrl, includeRatings: true }); check(subscriptions.coverage.liveUpdates.state === "ready" && subscriptions.coverage.reviews.state === "events_not_subscribed", "Feed readiness cannot imply recommendation readiness");
mode = "ratings-rejected"; subscriptions = await ensureNativeFacebookPageSubscriptions(scope, { ...options, callbackUrl, includeRatings: true }); check(subscriptions.coverage.liveUpdates.state === "ready" && subscriptions.coverage.reviews.state === "events_not_subscribed", "Unavailable ratings can fall back to a confirmed feed without claiming reviews");
mode = "wrong-callback"; const beforeSubscriptions = requests.filter(row => row.method === "POST").length; subscriptions = await ensureNativeFacebookPageSubscriptions(scope, { ...options, callbackUrl, includeRatings: true }); check(subscriptions.coverage.liveUpdates.state === "attention" && requests.filter(row => row.method === "POST").length === beforeSubscriptions, "A different app callback cannot trigger or satisfy Page subscription setup");
mode = "short-expiry"; verified = await verifyNativeFacebookPage(scope, options); at += 1001; assert.throws(() => assertNativeFacebookPageProof(verified.proof, scope, "verify", options.now)); checks++;
at = initial; mode = "normal"; verified = await verifyNativeFacebookPage(scope, options); at += 1000; assertNativeFacebookPageProof(verified.proof, scope, "verify", options.now); at -= 1; assert.throws(() => assertNativeFacebookPageProof(verified.proof, scope, "verify", options.now)); checks++;
check(requests.every(row => !row.path.includes("ratings")), "No deprecated recommendation REST backfill is attempted");
mode = "normal"; let tick = initial;
const advancingComments = await readNativeFacebookComments(scope, { fetcher, now: () => ++tick });
check(advancingComments.items.every(row => Date.parse(row.expiresAt) - Date.parse(row.observedAt) === 29 * 86400000), "A real advancing clock cannot extend any comment beyond its own observation retention bound");
const advancingAnalytics = await readNativeFacebookAnalytics(scope, { fetcher, now: () => ++tick });
check(advancingAnalytics.metrics.flatMap(row => row.points).every(row => Date.parse(row.expiresAt) - Date.parse(row.observedAt) === 29 * 86400000), "Each metric expiry derives from its exact single captured observation time");
console.log(`PASS native Facebook reader: ${checks} checks; actual fixed transport with synthetic provider only.`);
