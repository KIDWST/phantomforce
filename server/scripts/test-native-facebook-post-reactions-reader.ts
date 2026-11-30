import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readNativeFacebookPostReactions, assertNativeFacebookPostReactionsProof, type NativeFacebookPostReactionsProof } from "../src/connectors/native-facebook-post-reactions-reader.js";
import { assertNativeFacebookPageProof, verifyNativeFacebookPage, type NativeFacebookPageSource } from "../src/connectors/native-facebook-pages-reader.js";
import { createNativeMetaTransport } from "../src/connectors/native-meta-transport.js";

let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const initial = Date.parse("2026-11-30T04:00:00Z"); let at = initial, mode = "normal", malformed: unknown;
const source: NativeFacebookPageSource = { root: resolve("tmp/reaction-reader-fixture"), appId: "123456", appEpoch: 1, configRevision: 1,
  tenantId: "brand-a", recordId: "R".repeat(43), connectionVersion: 1, epoch: "E".repeat(43), bindingId: "B".repeat(43),
  bindingRevision: 1, cacheRevision: 1, principalId: "777", pageId: "555", appSecret: "synthetic-reaction-app-secret",
  accessToken: "synthetic-reaction-page-token", expiresAt: initial + 86400000, dataAccessExpiresAt: initial + 86400000,
  features: { comments: false, analytics: true, liveUpdates: false }, tasks: ["MODERATE", "ANALYZE"] };
const requests: Array<{ path: string; fields: string; after: string | null }> = [];
const response = (value: unknown, status = 200, version = "v27.0") => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "facebook-api-version": version } });
const post = (index: number) => ({ id: "555_" + index, from: { id: "555" }, is_published: true, created_time: "2026-11-29T10:00:00+0000" });
const fetcher: typeof fetch = async (input, options) => {
  const url = new URL(String(input)), fields = url.searchParams.get("fields") || "";
  assert.equal(url.origin, "https://graph.facebook.com"); assert.ok(url.pathname.startsWith("/v27.0/"));
  assert.equal(new Headers(options?.headers).get("authorization")?.startsWith("Bearer "), true);
  assert.ok(url.searchParams.has("appsecret_proof")); assert.equal(url.searchParams.has("access_token"), false);
  requests.push({ path: url.pathname, fields, after: url.searchParams.get("after") });
  if (url.pathname.endsWith("/debug_token")) return response({ data: { app_id: mode === "wrong-app" ? "654321" : source.appId,
    is_valid: true, user_id: source.principalId, profile_id: source.pageId, expires_at: (initial + 86400000) / 1000,
    data_access_expires_at: (initial + 86400000) / 1000, scopes: ["pages_read_engagement", "pages_read_user_content", "read_insights"].filter(value => (mode !== "missing-user-content" || value !== "pages_read_user_content") && (mode !== "no-insights" || value !== "read_insights")),
    ...(mode === "wrong-granular" ? { granular_scopes: [{ scope: "pages_read_engagement", target_ids: ["999"] }] } : {}) } });
  if (url.pathname.endsWith("/me")) return response({ id: mode === "wrong-page" ? "999" : source.pageId, name: "Synthetic Page" });
  if (url.pathname.endsWith("/feed")) {
    if (mode === "cycle") return response({ data: [], paging: { next: "https://attacker.invalid/never", cursors: { after: "same-cursor" } } });
    if (["many", "capacity"].includes(mode)) {
      const offset = Number(url.searchParams.get("after") || "0"), total = mode === "many" ? 25 : 125;
      return response({ data: Array.from({ length: 25 }, (_, index) => post(offset + index + 1)), ...(offset + 25 < total ? { paging: { next: "https://attacker.invalid/never", cursors: { after: String(offset + 25) } } } : {}) });
    }
    return response({ data: [post(1), { ...post(2), from: { id: "999" } }, { ...post(3), is_published: false },
      { ...post(4), id: "999_4" }, { ...post(5), created_time: "2025-01-01T00:00:00Z" }] });
  }
  const match = /\/555_([0-9]+)$/u.exec(url.pathname);
  if (match) {
    check(fields.endsWith("reactions.limit(0).summary(total_count)") || fields.endsWith("reactions.type(LIKE).limit(0).summary(total_count)"), "Only fixed limit-zero total/LIKE expansions are used");
    const like = fields.includes("type(LIKE)"), row = post(Number(match[1]));
    if (mode === "auth-error") return response({ error: { code: 190, message: source.accessToken } }, 400);
    if (mode === "scope-error") return response({ error: { code: 200, message: source.appSecret } }, 403);
    if (mode.startsWith("raw-")) return new Response("<html>Unavailable</html>", { status: mode === "raw-rate" ? 429 : mode === "raw-auth" ? 401 : 403, headers: { "content-type": "text/html" } });
    if (mode.startsWith("rate-")) return response({ error: { code: Number(mode.slice(5)), message: source.accessToken } }, mode === "rate-429" ? 429 : 400);
    if (mode === "post-error") return response({ error: { code: 100, message: source.appSecret } }, 400);
    if (mode === "wrong-post") row.id = "555_999";
    if (mode === "wrong-author") row.from.id = "999";
    if (mode === "unpublished") row.is_published = false;
    const reactions = mode === "missing-summary" && !like ? { data: [] } : mode === "reactor-rows" && !like ? { data: [{ id: "DO-NOT-RETAIN" }], summary: { total_count: 8 } } : { data: [], summary: { total_count: mode === "malformed" && !like ? malformed : like ? 0 : 8 } };
    return response({ ...row, reactions }, 200, mode === "wrong-version" ? "v26.0" : "v27.0");
  }
  throw Error("Unexpected fixed reaction fixture endpoint");
};
const options = { fetcher, now: () => at };
let read = await readNativeFacebookPostReactions(source, options);
check(read.complete && read.posts.length === 1, "Only Page-owned published in-window posts enter the sample");
check(read.posts[0].totalReactions.value === 8 && read.posts[0].likesIncludingCare.value === 0 && read.posts[0].likesIncludingCare.state === "ready", "Explicit zero is measured; empty reactor data does not erase the numeric summary");
check(!source.features.comments && read.posts.length === 1, "Analytics intent may read permitted owned posts without enabling comments");
check(read.posts[0].sourceUrl === "https://www.facebook.com/permalink.php?story_fbid=1&id=555", "Safe source links derive only from verified owned IDs");
check(!JSON.stringify(read.posts).includes(source.accessToken) && !JSON.stringify(read.posts).includes(source.appSecret), "No secret or reactor identity enters the source payload");
check(assertNativeFacebookPostReactionsProof(read.proof, source, options.now).posts.length === 1, "Actual proof returns the sealed reaction payload");
read.posts = []; check(assertNativeFacebookPostReactionsProof(read.proof, source, options.now).posts.length === 1, "Replacing a DTO cannot replace authenticated observations");
assert.throws(() => assertNativeFacebookPostReactionsProof({} as NativeFacebookPostReactionsProof, source, options.now)); checks++;
assert.throws(() => assertNativeFacebookPageProof(read.proof, source, "analytics", options.now)); checks++;
for (const key of ["appEpoch", "configRevision", "connectionVersion", "bindingRevision", "cacheRevision"] as const) { assert.throws(() => assertNativeFacebookPostReactionsProof(read.proof, { ...source, [key]: source[key] + 1 }, options.now)); checks++; }
for (mode of ["missing-user-content", "wrong-granular"]) { const before = requests.length; await assert.rejects(readNativeFacebookPostReactions(source, options), { code: "META_SCOPE_REQUIRED" }); checks++; check(requests.slice(before).every(row => !row.path.endsWith("/feed")), "Missing endpoint authority prevents feed discovery"); }
mode = "normal";
await assert.rejects(readNativeFacebookPostReactions({ ...source, tasks: ["ANALYZE"] }, options), { code: "META_SCOPE_REQUIRED" }); checks++;
await assert.rejects(readNativeFacebookPostReactions({ ...source, features: { ...source.features, analytics: false } }, options), { code: "META_SCOPE_REQUIRED" }); checks++;
mode = "no-insights";
const feedOnly = { ...source, tasks: ["MODERATE"] }, independent = await verifyNativeFacebookPage(feedOnly, options);
check(!independent.capabilities.analytics && independent.postReactionsAvailable, "Feed reaction permission stays separate from Insights permission and ANALYZE tasks");
read = await readNativeFacebookPostReactions(feedOnly, options); check(read.posts[0].totalReactions.value === 8, "An actually permitted owned-post snapshot does not borrow or require Insights access");
for (mode of ["wrong-app", "wrong-page", "auth-error"]) { await assert.rejects(readNativeFacebookPostReactions(source, options), { code: "META_AUTH_REQUIRED" }); checks++; }
mode = "scope-error"; const beforeScopeFailure = requests.length;
await assert.rejects(readNativeFacebookPostReactions(source, options), { code: "META_SCOPE_REQUIRED" }); checks++;
check(requests.length - beforeScopeFailure === 4, "Explicit endpoint scope denial stops before LIKE and cannot issue a ready proof");
for (const [badMode, code] of [["raw-rate", "META_CAPACITY"], ["raw-auth", "META_AUTH_REQUIRED"], ["raw-scope", "META_SCOPE_REQUIRED"]] as const) { mode = badMode; const before = requests.length;
  await assert.rejects(readNativeFacebookPostReactions(source, options), { code }); checks++;
  check(requests.length - before === 4, "A terminal HTTP status stops the batch even when its body is not JSON");
}
for (mode of ["rate-4", "rate-17", "rate-32", "rate-613", "rate-429"]) { const before = requests.length; await assert.rejects(readNativeFacebookPostReactions(source, options), { code: "META_CAPACITY" }); checks++; check(requests.length - before === 4, "Provider throttling stops after the first count without retry or another field"); }
mode = "rate-4";
const limited = createNativeMetaTransport({ appId: source.appId, appSecret: source.appSecret, graphVersion: "v27.0" }, options);
await assert.rejects(limited.postReactionSnapshot(source.accessToken, "555_1", "total"), { code: "META_CAPACITY" }); checks++;
const afterLimit = requests.length;
await assert.rejects(limited.pageFeed(source.accessToken, source.pageId), { code: "META_CAPACITY" }); checks++;
check(requests.length === afterLimit, "Catching a provider throttle cannot reuse the same transport to send another request");
for (mode of ["wrong-post", "wrong-author", "unpublished", "wrong-version", "post-error"]) {
  read = await readNativeFacebookPostReactions(source, options); check(read.posts[0].totalReactions.state === "unavailable" && read.posts[0].likesIncludingCare.state === "unavailable", "Unverifiable observations are unavailable rather than fabricated zero");
}
for (mode of ["missing-summary", "reactor-rows"]) { read = await readNativeFacebookPostReactions(source, options); check(read.posts[0].totalReactions.value === null && read.posts[0].likesIncludingCare.value === 0, "One invalid field preserves the independent valid count"); check(!JSON.stringify(read).includes("DO-NOT-RETAIN"), "Unexpected reactor rows are never retained"); }
mode = "malformed";
for (malformed of [undefined, null, "0", -1, 1.5, 4294967296, {}, true]) { read = await readNativeFacebookPostReactions(source, options); check(read.posts[0].totalReactions.state === "unavailable" && read.posts[0].totalReactions.value === null, "Malformed summary cannot become a measured value"); }
malformed = 4294967295; read = await readNativeFacebookPostReactions(source, options); check(read.posts[0].totalReactions.value === 4294967295, "Documented uint32 maximum remains valid");
mode = "many"; let checkpoint: string | undefined; const seen: string[] = [];
for (let batch = 0; batch < 8; batch++) { const before = requests.length; read = await readNativeFacebookPostReactions(source, { ...options, checkpoint }); check(requests.length - before <= 12, "A batch includes verification and both counts within twelve requests"); seen.push(...read.posts.map(row => row.providerPostId)); if (read.complete) { checkpoint = undefined; break; } checkpoint = read.checkpoint!; check(Boolean(checkpoint) && read.pausedReason === null, "Ordinary bounded work is resumable without a hard pause"); }
check(seen.length === 25 && new Set(seen).size === 25 && checkpoint === undefined, "Continuations cover each selected post exactly once");
const partial = await readNativeFacebookPostReactions(source, options), beforeTamper = requests.length;
await assert.rejects(readNativeFacebookPostReactions({ ...source, cacheRevision: 2 }, { ...options, checkpoint: partial.checkpoint! }), { code: "META_INPUT" }); checks++;
check(requests.length === beforeTamper, "Wrong cache baseline fails before provider work");
at += 15 * 60000; await assert.rejects(readNativeFacebookPostReactions(source, { ...options, checkpoint: partial.checkpoint! }), { code: "META_INPUT" }); checks++; at = initial;
mode = "cycle"; await assert.rejects(readNativeFacebookPostReactions(source, options), { code: "META_RESPONSE" }); checks++;
mode = "capacity"; checkpoint = undefined; let processed = 0;
for (let batch = 0; batch < 30; batch++) { read = await readNativeFacebookPostReactions(source, { ...options, checkpoint }); processed += read.posts.length; if (read.pausedReason || read.complete) break; checkpoint = read.checkpoint!; }
check(processed === 100 && !read.complete && Boolean(read.pausedReason), "The post sample cap is an explicit partial pause, never a complete Page total");
mode = "normal"; let tick = initial; read = await readNativeFacebookPostReactions(source, { fetcher, now: () => ++tick });
check(read.posts.every(row => Date.parse(row.expiresAt) - Date.parse(row.observedAt) === 29 * 86400000), "Post metadata expiry derives from its actual observation");
check(read.posts.flatMap(row => [row.totalReactions, row.likesIncludingCare]).every(count => Date.parse(count.expiresAt!) - Date.parse(count.observedAt!) === 29 * 86400000), "Each independently observed count expires from its own captured instant");
at = initial; read = await readNativeFacebookPostReactions(source, options); at += 300000; assert.throws(() => assertNativeFacebookPostReactionsProof(read.proof, source, options.now)); checks++;
check(requests.every(row => !row.path.endsWith("/likes") && !row.path.endsWith("/insights") && !row.path.includes("attacker")), "No deprecated likes, fans fallback, unrelated metrics or paging URL is requested");
console.log(`PASS native Facebook post reactions reader: ${checks} fixed-transport checks; synthetic provider only.`);
