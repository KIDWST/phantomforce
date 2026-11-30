/** Fixed-origin Facebook reads. Checkpoints and source fields are encrypted
 * internal state. A WeakMap proof authenticates each exact source and payload. */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { createNativeMetaTransport, freezeMeta, metaChecked, metaFail as providerFail, metaObject, metaTime, type NativeMetaTransportOptions } from "./native-meta-transport.js";
import { NATIVE_META_GRAPH_VERSION, NATIVE_META_LIMITS, type NativeMetaFeatures, type NativeFacebookPageCoverage, type NativeMetaMetric, type NativeFacebookReactionCount } from "./native-meta-contracts.js";
import { NativeMetaPageItemSchema, type NativeMetaStoredPageItem } from "./native-meta-pages-state.js";

export type NativeFacebookPageSource = { root: string; appId: string; appEpoch: number; configRevision: number; tenantId: string;
  recordId: string; connectionVersion: number; epoch: string; bindingId: string; bindingRevision: number; cacheRevision: number;
  principalId: string; pageId: string; appSecret: string; accessToken: string; expiresAt: number | null; dataAccessExpiresAt: number | null; features: NativeMetaFeatures; tasks: string[] };
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.positive(), id = z.string().regex(/^[1-9][0-9]{0,79}$/u), opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), token = z.string().min(1).max(262144).regex(/^[\x21-\x7e]+$/u), objectId = z.string().regex(/^[1-9][0-9]{0,79}(?:_[1-9][0-9]{0,79})?$/u), cursor = z.string().max(8192).regex(/^[\x21-\x7e]+$/u);
const sourceSchema = z.object({ root: z.string().min(1).max(32768), appId: id, appEpoch: positive, configRevision: positive, tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), recordId: opaque, connectionVersion: positive, epoch: opaque, bindingId: opaque, bindingRevision: positive, cacheRevision: positive, principalId: id, pageId: id, appSecret: z.string().min(16).max(4096).regex(/^[\x21-\x7e]+$/u), accessToken: token, expiresAt: positive.nullable(), dataAccessExpiresAt: positive.nullable(), features: z.object({ comments: z.boolean(), analytics: z.boolean(), liveUpdates: z.boolean() }).strict(), tasks: z.array(z.string().regex(/^[A-Z_]{1,100}$/u)).max(100) }).strict();
type Operation = "verify" | "comments" | "analytics" | "subscriptions" | "post_reactions";
declare const proofBrand: unique symbol;
export type NativeFacebookPageProof = Readonly<{ [proofBrand]: true }>;
export type NativeFacebookPageVerification = { verifiedAt: number; displayName: string; expiresAt: number | null; dataAccessExpiresAt: number | null; capabilities: NativeMetaFeatures; postReactionsAvailable: boolean };
export type NativeFacebookCommentsRead = { verifiedAt: number; items: NativeMetaStoredPageItem[]; checkpoint: string | null; complete: boolean; coverage: NativeFacebookPageCoverage["comments"]; pausedReason: string | null };
export type NativeFacebookAnalyticsRead = { verifiedAt: number; metrics: NativeMetaMetric[] };
export type NativeFacebookSubscriptionRead = { verifiedAt: number; coverage: Pick<NativeFacebookPageCoverage, "reviews" | "liveUpdates"> };
export type NativeFacebookPostReactionsRead = { verification: NativeFacebookPageVerification; posts: Array<{ providerPostId: string;
  publishedAt: string; sourceUrl: string; observedAt: string; expiresAt: string;
  totalReactions: NativeFacebookReactionCount; likesIncludingCare: NativeFacebookReactionCount }>;
  checkpoint: string | null; complete: boolean; pausedReason: string | null; windowStart: string; windowEnd: string; processedPosts: number };
type Payload = NativeFacebookPageVerification | NativeFacebookCommentsRead | NativeFacebookAnalyticsRead | NativeFacebookSubscriptionRead | NativeFacebookPostReactionsRead;
type Evidence = { source: string; operation: Operation; payload: Payload; payloadDigest: string; issuedAt: number; highWater: number; expiresAt: number; deadline: number };
const proofs = new WeakMap<object, Evidence>();
function metaFail(code: Parameters<typeof providerFail>[0]): never { return providerFail(code); }
function canonical(value: unknown): unknown { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])); return value; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
function source(input: NativeFacebookPageSource) { const value = metaChecked(sourceSchema, input); if (resolve(value.root) !== value.root || new Set(value.tasks).size !== value.tasks.length) metaFail("META_INPUT"); return freezeMeta(structuredClone(value)); }
function seal<T extends Payload>(scope: NativeFacebookPageSource, operation: Operation, input: T, now: () => number, verifiedExpiry?: { expiresAt: number | null; dataAccessExpiresAt: number | null }): T & { proof: NativeFacebookPageProof } {
  const at = metaTime(now), payload = freezeMeta(structuredClone(input)) as T, expiresAt = Math.min(at + 300000, ...[scope.expiresAt, scope.dataAccessExpiresAt, verifiedExpiry?.expiresAt, verifiedExpiry?.dataAccessExpiresAt].filter((value): value is number => typeof value === "number"));
  if (expiresAt <= at) metaFail("META_AUTH_REQUIRED"); const proof = Object.freeze(Object.create(null)) as NativeFacebookPageProof;
  proofs.set(proof, { source: hash(scope), operation, payload, payloadDigest: hash(payload), issuedAt: at, highWater: at, expiresAt, deadline: performance.now() + expiresAt - at }); return { ...payload, proof };
}
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: "verify", now?: () => number): NativeFacebookPageVerification;
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: "comments", now?: () => number): NativeFacebookCommentsRead;
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: "analytics", now?: () => number): NativeFacebookAnalyticsRead;
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: "subscriptions", now?: () => number): NativeFacebookSubscriptionRead;
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: "post_reactions", now?: () => number): NativeFacebookPostReactionsRead;
export function assertNativeFacebookPageProof(proof: NativeFacebookPageProof, expected: NativeFacebookPageSource, operation: Operation, now: () => number = Date.now): Payload {
  const saved = proof && typeof proof === "object" ? proofs.get(proof) : undefined, at = metaTime(now);
  if (!saved || saved.source !== hash(source(expected)) || saved.operation !== operation || at < saved.issuedAt || at < saved.highWater || at >= saved.expiresAt || performance.now() >= saved.deadline || saved.payloadDigest !== hash(saved.payload)) metaFail("META_INPUT");
  saved.highWater = at; return saved.payload;
}
const text = (value: unknown, maximum: number, secrets: string[]) => { const output = typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ").trim().slice(0, maximum) : ""; return secrets.some(secret => secret && output.includes(secret)) ? "" : output; };
const hasTask = (tasks: readonly string[], names: string[]) => names.some(task => tasks.includes(task));
const iso = (value: unknown): string => { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/u.test(value) || !Number.isFinite(Date.parse(value))) metaFail("META_RESPONSE"); const day = value.slice(0, 10); if (new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day) metaFail("META_RESPONSE"); return new Date(Date.parse(value)).toISOString(); };
function list(raw: unknown, maximum: number, secrets: string[]) {
  const body = metaObject(raw); if (!Array.isArray(body.data) || body.data.length > maximum) metaFail("META_RESPONSE"); let after: string | null = null;
  if (body.paging !== undefined) { const paging = metaObject(body.paging); if (paging.next !== undefined) { if (typeof paging.next !== "string" || !paging.next) metaFail("META_RESPONSE"); const cursors = metaObject(paging.cursors); after = metaChecked(cursor, cursors.after); if (secrets.some(secret => secret && after!.includes(secret))) metaFail("META_RESPONSE"); } }
  return { rows: body.data as unknown[], after };
}
function context(input: NativeFacebookPageSource, options: NativeMetaTransportOptions) {
  const scope = source(input), now = options.now || Date.now, transport = createNativeMetaTransport({ appId: scope.appId, appSecret: scope.appSecret, graphVersion: NATIVE_META_GRAPH_VERSION }, options), secrets = [scope.appSecret, scope.accessToken];
  return { scope, now, transport, secrets };
}
async function verify(ctx: ReturnType<typeof context>, requirePostReactions = false): Promise<NativeFacebookPageVerification> {
  const { scope, now, transport, secrets } = ctx, at = metaTime(now); if ([scope.expiresAt, scope.dataAccessExpiresAt].some(value => value !== null && value <= at)) metaFail("META_AUTH_REQUIRED");
  const inspected = metaObject(metaObject(await transport.inspectToken(scope.accessToken)).data);
  if (inspected.app_id !== scope.appId || inspected.is_valid !== true || inspected.user_id !== scope.principalId || inspected.profile_id !== undefined && inspected.profile_id !== scope.pageId || !Array.isArray(inspected.scopes) || inspected.scopes.length > 100 || inspected.scopes.some(value => typeof value !== "string" || !/^[a-z][a-z0-9_]{0,99}$/u.test(value)) || new Set(inspected.scopes).size !== inspected.scopes.length) metaFail("META_AUTH_REQUIRED");
  const expiry = (value: unknown) => { if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 8640000000000) metaFail("META_RESPONSE"); if (value === 0) return null; const result = Number(value) * 1000; if (result <= metaTime(now)) metaFail("META_AUTH_REQUIRED"); return result; };
  const minimum = (...values: Array<number | null>) => { const known = values.filter((value): value is number => value !== null); return known.length ? Math.min(...known) : null; };
  const expiresAt = minimum(scope.expiresAt, expiry(inspected.expires_at)), dataAccessExpiresAt = minimum(scope.dataAccessExpiresAt, expiry(inspected.data_access_expires_at));
  const granular = new Map<string, string[] | null>();
  if (inspected.granular_scopes !== undefined) { if (!Array.isArray(inspected.granular_scopes) || inspected.granular_scopes.length > 100) metaFail("META_RESPONSE"); for (const raw of inspected.granular_scopes) { const row = metaObject(raw); if (typeof row.scope !== "string" || granular.has(row.scope)) metaFail("META_RESPONSE"); if (row.target_ids !== undefined && (!Array.isArray(row.target_ids) || row.target_ids.length > 500 || row.target_ids.some(value => !id.safeParse(value).success))) metaFail("META_RESPONSE"); granular.set(row.scope, row.target_ids === undefined ? null : [...row.target_ids as string[]]); } }
  const grantedScopes = inspected.scopes as string[];
  const permitted = (names: string[]) => names.every(name => grantedScopes.includes(name) && (!granular.has(name) || granular.get(name) === null || granular.get(name)!.includes(scope.pageId)));
  const me = metaObject(await transport.pageIdentity(scope.accessToken)); if (me.id !== scope.pageId) metaFail("META_AUTH_REQUIRED"); transport.check();
  // Feed access is independent of the comments checkbox and is stricter than
  // Page insights access. NPE task aliases are an explicit product mapping;
  // successful current fixed Graph reads remain required for every observation.
  const postReactionsAvailable = scope.features.analytics && hasTask(scope.tasks, ["CREATE_CONTENT", "MANAGE", "MODERATE", "PROFILE_PLUS_CREATE_CONTENT", "PROFILE_PLUS_MANAGE", "PROFILE_PLUS_MODERATE", "PROFILE_PLUS_FULL_CONTROL"]) && permitted(["pages_read_engagement", "pages_read_user_content"]);
  if (requirePostReactions && !postReactionsAvailable) metaFail("META_SCOPE_REQUIRED");
  return { verifiedAt: metaTime(now), displayName: text(me.name, 300, secrets), expiresAt, dataAccessExpiresAt, postReactionsAvailable, capabilities: {
    comments: scope.features.comments && hasTask(scope.tasks, ["MODERATE", "PROFILE_PLUS_MODERATE", "PROFILE_PLUS_FULL_CONTROL"]) && permitted(["pages_read_engagement", "pages_read_user_content"]),
    analytics: scope.features.analytics && hasTask(scope.tasks, ["ANALYZE", "PROFILE_PLUS_ANALYZE", "PROFILE_PLUS_FULL_CONTROL"]) && permitted(["pages_read_engagement", "read_insights"]),
    liveUpdates: scope.features.liveUpdates && hasTask(scope.tasks, ["MODERATE", "MANAGE", "PROFILE_PLUS_MODERATE", "PROFILE_PLUS_MANAGE", "PROFILE_PLUS_FULL_CONTROL"]) && permitted(["pages_show_list", "pages_manage_metadata", "pages_read_user_content"]),
  } };
}
export async function verifyNativeFacebookPage(input: NativeFacebookPageSource, options: NativeMetaTransportOptions = {}) { const ctx = context(input, options), verified = await verify(ctx); return seal(ctx.scope, "verify", verified, ctx.now, verified); }

const checkpointSchema = z.object({ version: z.literal(1), sourceDigest: z.string().regex(/^[a-f0-9]{64}$/u), startedAt: positive, expiresAt: positive, windowStart: z.string().datetime(), windowEnd: z.string().datetime(), feedAfter: cursor.nullable(), feedDone: z.boolean(), posts: z.array(z.object({ id: objectId, createdAt: z.string().datetime() }).strict()).max(25), postIndex: integer.max(25), commentAfter: cursor.nullable(), feedCursors: z.array(cursor).max(100), commentCursors: z.array(cursor).max(100), seenPosts: z.array(objectId).max(2500), processedPosts: integer.max(2500), ignoredPosts: integer.max(2500) }).strict();
export async function readNativeFacebookComments(input: NativeFacebookPageSource, options: NativeMetaTransportOptions & { checkpoint?: string } = {}) {
  const { checkpoint, ...transportOptions } = options, ctx = context(input, transportOptions), { scope, now, transport, secrets } = ctx;
  const at = metaTime(now), sourceDigest = hash(scope), state = checkpoint === undefined ? checkpointSchema.parse({ version: 1, sourceDigest, startedAt: at, expiresAt: at + 15 * 60000, windowStart: new Date(at - NATIVE_META_LIMITS.cachedDataMs).toISOString(), windowEnd: new Date(at).toISOString(), feedAfter: null, feedDone: false, posts: [], postIndex: 0, commentAfter: null, feedCursors: [], commentCursors: [], seenPosts: [], processedPosts: 0, ignoredPosts: 0 }) : (() => { if (Buffer.byteLength(checkpoint) > 1024 * 1024) metaFail("META_INPUT"); try { return checkpointSchema.parse(JSON.parse(checkpoint)); } catch { return metaFail("META_INPUT"); } })();
  if (state.sourceDigest !== sourceDigest || state.startedAt > at || state.expiresAt <= at || Date.parse(state.windowEnd) !== state.startedAt || Date.parse(state.windowStart) !== state.startedAt - NATIVE_META_LIMITS.cachedDataMs || state.postIndex > state.posts.length) metaFail("META_INPUT");
  const verified = await verify(ctx); if (!verified.capabilities.comments) metaFail("META_SCOPE_REQUIRED");
  const items: NativeMetaStoredPageItem[] = [], seenItems = new Set<string>(); let complete = false, pausedReason: string | null = null;
  const boundary = () => { transport.check(); return transport.requests >= 12 || items.length >= 500; };
  while (!boundary()) {
    if (state.postIndex >= state.posts.length) {
      if (state.feedDone) { complete = true; break; }
      if (state.feedCursors.length >= 100 || state.seenPosts.length >= 2500) { pausedReason = "The accessible post window reached its saved scan limit. A fresh sync is required."; break; }
      const page = list(await transport.pageFeed(scope.accessToken, scope.pageId, state.feedAfter ?? undefined), 25, secrets); state.posts = []; state.postIndex = 0; state.commentAfter = null; state.commentCursors = [];
      for (const raw of page.rows) { const post = metaObject(raw), postId = metaChecked(objectId, post.id); if (!postId.startsWith(scope.pageId + "_")) { state.ignoredPosts++; continue; } const author = post.from && typeof post.from === "object" ? metaObject(post.from).id : null;
        if (author !== scope.pageId || post.is_published !== true) { state.ignoredPosts++; continue; } const createdAt = iso(post.created_time); if (Date.parse(createdAt) < Date.parse(state.windowStart) || Date.parse(createdAt) > Date.parse(state.windowEnd) || state.seenPosts.includes(postId)) continue; state.seenPosts.push(postId); state.posts.push({ id: postId, createdAt }); }
      if (page.after) { if (state.feedCursors.includes(page.after)) metaFail("META_RESPONSE"); state.feedCursors.push(page.after); state.feedAfter = page.after; } else state.feedDone = true;
      continue;
    }
    if (state.commentCursors.length >= 100) { pausedReason = "An accessible comment thread reached its saved scan limit. A fresh sync is required."; break; }
    const post = state.posts[state.postIndex], page = list(await transport.postComments(scope.accessToken, post.id, state.commentAfter ?? undefined), 50, secrets);
    for (const raw of page.rows) {
      const value = metaObject(raw), providerId = metaChecked(objectId, value.id), occurredAt = iso(value.created_time); if (Date.parse(occurredAt) < Date.parse(state.windowStart) || Date.parse(occurredAt) > Date.parse(state.windowEnd) || seenItems.has(providerId)) continue; seenItems.add(providerId);
      const parentRaw = value.parent === undefined ? null : metaObject(value.parent).id, parentProviderId = parentRaw === null ? null : metaChecked(objectId, parentRaw), isReply = parentProviderId !== null && parentProviderId !== post.id;
      const author = value.from === undefined ? {} : metaObject(value.from), authorId = author.id === undefined ? null : metaChecked(id, author.id), body = text(value.message, 12000, secrets), observedMs = metaTime(now), observedAt = new Date(observedMs).toISOString(), sourceUrl = new URL("https://www.facebook.com/permalink.php");
      sourceUrl.searchParams.set("story_fbid", post.id.split("_")[1]); sourceUrl.searchParams.set("id", scope.pageId); sourceUrl.searchParams.set("comment_id", providerId);
      const payload = { providerId, postId: post.id, parentProviderId, body, authorId, occurredAt, author: text(author.name, 300, secrets) || "Unknown author" };
      items.push(NativeMetaPageItemSchema.parse({ id: providerId, ...payload, origin: "feed", kind: isReply ? "reply" : "comment", version: 1, parentId: isReply ? parentProviderId : null, title: isReply ? "Facebook reply" : "Facebook comment", bodyTruncated: typeof value.message === "string" && value.message.length > 12000, authorNamespace: authorId === scope.pageId ? "page" : authorId ? "page_scoped" : "unknown", observedAt, expiresAt: new Date(observedMs + NATIVE_META_LIMITS.cachedDataMs).toISOString(), sourceUrl: sourceUrl.href, verification: "provider_read", recommendation: null, contentDigest: hash(payload), status: "new", priority: "normal", categoryId: "general", assignee: "", notes: "" }));
    }
    if (page.after) { if (state.commentCursors.includes(page.after)) metaFail("META_RESPONSE"); state.commentCursors.push(page.after); state.commentAfter = page.after; }
    else { state.processedPosts++; state.postIndex++; state.commentAfter = null; state.commentCursors = []; }
  }
  if (state.feedDone && state.postIndex >= state.posts.length) complete = true;
  const encoded = complete ? null : JSON.stringify(checkpointSchema.parse(state)); if (encoded !== null && Buffer.byteLength(encoded) > 1024 * 1024) metaFail("META_CAPACITY"); transport.check();
  const coverage: NativeFacebookPageCoverage["comments"] = { state: "partial", committedAt: new Date(metaTime(now)).toISOString(), windowStart: state.windowStart, windowEnd: state.windowEnd, posts: state.processedPosts, comments: items.filter(row => row.kind === "comment").length, replies: items.filter(row => row.kind === "reply").length, bounded: true, detail: "Accessible comments and replies on published Page-owned feed posts created in this saved window only. Older posts, ads, Reels and unavailable threads are outside this coverage." + (!complete && !pausedReason ? " Continue syncing to inspect the remaining accessible window." : "") };
  return seal(scope, "comments", { verifiedAt: metaTime(now), items, checkpoint: encoded, complete, coverage, pausedReason }, now, verified);
}

const metricLabels = { page_follows: "Page followers", page_media_view: "Page media views", page_post_engagements: "Page post engagements" } as const;
export async function readNativeFacebookAnalytics(input: NativeFacebookPageSource, options: NativeMetaTransportOptions = {}) {
  const ctx = context(input, options), { scope, now, transport } = ctx, verified = await verify(ctx); if (!verified.capabilities.analytics) metaFail("META_SCOPE_REQUIRED");
  const at = metaTime(now), since = Math.floor((at - 29 * 86400000) / 1000), until = Math.floor(at / 1000), metrics: NativeMetaMetric[] = [];
  for (const metric of Object.keys(metricLabels) as Array<keyof typeof metricLabels>) {
    const base = { id: metric, label: metricLabels[metric], unit: "count" as const, semantics: metric === "page_follows" ? "snapshot" as const : "flow" as const, period: "day" as const, reportingTime: "provider_period_end" as const };
    try {
      const page = list(await transport.pageInsights(scope.accessToken, scope.pageId, metric, since, until), 1, [scope.appSecret, scope.accessToken]); if (page.after || page.rows.length !== 1) metaFail("META_RESPONSE");
      const row = metaObject(page.rows[0]); if (row.name !== metric || row.period !== "day" || !Array.isArray(row.values) || row.values.length > 90) metaFail("META_RESPONSE");
      const points = row.values.map(raw => { const point = metaObject(raw), periodEndAt = iso(point.end_time), reportingDate = String(point.end_time).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/u.test(reportingDate) || new Date(reportingDate + "T00:00:00Z").toISOString().slice(0, 10) !== reportingDate || typeof point.value !== "number" || !Number.isFinite(point.value) || point.value < 0 || point.value > 1e15 || Date.parse(periodEndAt) < since * 1000 || Date.parse(periodEndAt) > at) metaFail("META_RESPONSE"); const observedMs = metaTime(now); return { reportingDate, periodEndAt, value: point.value, observedAt: new Date(observedMs).toISOString(), expiresAt: new Date(observedMs + NATIVE_META_LIMITS.cachedDataMs).toISOString() }; }).sort((a, b) => a.periodEndAt.localeCompare(b.periodEndAt));
      if (new Set(points.map(row => row.reportingDate)).size !== points.length) metaFail("META_RESPONSE");
      metrics.push({ ...base, state: points.length ? "ready" : "unavailable", reason: points.length ? null : "Meta returned no values for this metric in the requested window.", points });
    } catch (error) { if (["META_AUTH_REQUIRED", "META_TIMEOUT", "META_CANCELLED"].includes(String((error as { code?: unknown }).code))) throw error; metrics.push({ ...base, state: "unavailable", reason: "This current metric could not be verified. No zero or retired metric was substituted.", points: [] }); }
  }
  transport.check(); return seal(scope, "analytics", { verifiedAt: metaTime(now), metrics }, now, verified);
}

const reactionCheckpointSchema = z.object({ version: z.literal(1), sourceDigest: z.string().regex(/^[a-f0-9]{64}$/u), startedAt: positive,
  lastReadAt: positive, expiresAt: positive, windowStart: z.string().datetime(), windowEnd: z.string().datetime(), feedAfter: cursor.nullable(),
  feedDone: z.boolean(), posts: z.array(z.object({ id: objectId, createdAt: z.string().datetime(), observedAt: z.string().datetime(), expiresAt: z.string().datetime() }).strict()).max(25),
  postIndex: integer.max(25), feedCursors: z.array(cursor).max(100), seenPosts: z.array(objectId).max(1000), processedPosts: integer.max(NATIVE_META_LIMITS.reactionPostsPerBinding) }).strict();

export async function readNativeFacebookPostReactions(input: NativeFacebookPageSource, options: NativeMetaTransportOptions & { checkpoint?: string } = {}) {
  const { checkpoint, ...transportOptions } = options, ctx = context(input, transportOptions), { scope, now, transport, secrets } = ctx;
  const at = metaTime(now), sourceDigest = hash(scope), state = checkpoint === undefined ? reactionCheckpointSchema.parse({ version: 1, sourceDigest,
    startedAt: at, lastReadAt: at, expiresAt: at + 15 * 60000, windowStart: new Date(at - NATIVE_META_LIMITS.cachedDataMs).toISOString(),
    windowEnd: new Date(at).toISOString(), feedAfter: null, feedDone: false, posts: [], postIndex: 0, feedCursors: [], seenPosts: [], processedPosts: 0 }) : (() => {
      if (Buffer.byteLength(checkpoint) > 1024 * 1024) metaFail("META_INPUT"); try { return reactionCheckpointSchema.parse(JSON.parse(checkpoint)); } catch { return metaFail("META_INPUT"); }
    })();
  if (state.sourceDigest !== sourceDigest || state.startedAt > at || state.lastReadAt > at || state.lastReadAt < state.startedAt || state.expiresAt !== state.startedAt + 15 * 60000 || state.expiresAt <= at ||
    Date.parse(state.windowEnd) !== state.startedAt || Date.parse(state.windowStart) !== state.startedAt - NATIVE_META_LIMITS.cachedDataMs || state.postIndex > state.posts.length ||
    new Set(state.seenPosts).size !== state.seenPosts.length || new Set(state.feedCursors).size !== state.feedCursors.length || state.posts.some(post => !post.id.startsWith(scope.pageId + "_") ||
      Date.parse(post.createdAt) < Date.parse(state.windowStart) || Date.parse(post.createdAt) > Date.parse(state.windowEnd) || Date.parse(post.observedAt) > state.lastReadAt ||
      Date.parse(post.expiresAt) - Date.parse(post.observedAt) !== NATIVE_META_LIMITS.cachedDataMs)) metaFail("META_INPUT");
  const verification = await verify(ctx, true), posts: NativeFacebookPostReactionsRead["posts"] = [];
  let complete = false, pausedReason: string | null = null;
  while (transport.requests < 12) {
    if (state.postIndex >= state.posts.length) {
      if (state.feedDone) { complete = true; break; }
      if (state.processedPosts >= NATIVE_META_LIMITS.reactionPostsPerBinding || state.feedCursors.length >= 100 || state.seenPosts.length >= 1000) { pausedReason = "The accessible post sample reached its saved scan limit. Coverage remains partial."; break; }
      const page = list(await transport.pageFeed(scope.accessToken, scope.pageId, state.feedAfter ?? undefined), 25, secrets), observedMs = metaTime(now);
      state.posts = []; state.postIndex = 0;
      for (const raw of page.rows) {
        const value = metaObject(raw), providerPostId = metaChecked(objectId, value.id);
        if (!providerPostId.startsWith(scope.pageId + "_") || value.from === undefined || metaObject(value.from).id !== scope.pageId || value.is_published !== true) continue;
        const createdAt = iso(value.created_time);
        if (Date.parse(createdAt) < Date.parse(state.windowStart) || Date.parse(createdAt) > Date.parse(state.windowEnd) || state.seenPosts.includes(providerPostId)) continue;
        state.seenPosts.push(providerPostId); state.posts.push({ id: providerPostId, createdAt, observedAt: new Date(observedMs).toISOString(), expiresAt: new Date(observedMs + NATIVE_META_LIMITS.cachedDataMs).toISOString() });
      }
      if (page.after) { if (state.feedCursors.includes(page.after)) metaFail("META_RESPONSE"); state.feedCursors.push(page.after); state.feedAfter = page.after; } else state.feedDone = true;
      continue;
    }
    if (state.processedPosts >= NATIVE_META_LIMITS.reactionPostsPerBinding) { pausedReason = `The accessible post sample reached ${NATIVE_META_LIMITS.reactionPostsPerBinding} posts. Coverage remains partial.`; break; }
    if (transport.requests + 2 > 12) break;
    const post = state.posts[state.postIndex]; let observedAt = post.observedAt, expiresAt = post.expiresAt;
    const readCount = async (kind: "total" | "like"): Promise<NativeFacebookReactionCount> => {
      try {
        const row = metaObject(await transport.postReactionSnapshot(scope.accessToken, post.id, kind));
        if (row.id !== post.id || !row.from || metaObject(row.from).id !== scope.pageId || row.is_published !== true || iso(row.created_time) !== post.createdAt) metaFail("META_RESPONSE");
        const identityAt = metaTime(now); observedAt = new Date(identityAt).toISOString(); expiresAt = new Date(identityAt + NATIVE_META_LIMITS.cachedDataMs).toISOString();
        const reactions = metaObject(row.reactions), summary = metaObject(reactions.summary), value = summary.total_count;
        if (!Number.isInteger(value) || typeof value !== "number" || value < 0 || value > 4294967295 || reactions.data !== undefined && (!Array.isArray(reactions.data) || reactions.data.length !== 0) || reactions.paging !== undefined) metaFail("META_RESPONSE");
        const countAt = identityAt;
        return { state: "ready", value, observedAt: new Date(countAt).toISOString(), expiresAt: new Date(countAt + NATIVE_META_LIMITS.cachedDataMs).toISOString(), reason: null };
      } catch (error) {
        if (["META_AUTH_REQUIRED", "META_SCOPE_REQUIRED", "META_TIMEOUT", "META_CANCELLED", "META_CAPACITY"].includes(String((error as { code?: unknown }).code))) throw error;
        return { state: "unavailable", value: null, observedAt: null, expiresAt: null, reason: "This post count could not be verified. No zero was substituted." };
      }
    };
    const totalReactions = await readCount("total"), likesIncludingCare = await readCount("like"), sourceUrl = new URL("https://www.facebook.com/permalink.php");
    sourceUrl.searchParams.set("story_fbid", post.id.split("_")[1]); sourceUrl.searchParams.set("id", scope.pageId);
    posts.push({ providerPostId: post.id, publishedAt: post.createdAt, sourceUrl: sourceUrl.href, observedAt, expiresAt, totalReactions, likesIncludingCare });
    state.postIndex++; state.processedPosts++;
  }
  if (state.feedDone && state.postIndex >= state.posts.length) complete = true;
  state.lastReadAt = metaTime(now); const encoded = complete ? null : JSON.stringify(reactionCheckpointSchema.parse(state));
  if (encoded !== null && Buffer.byteLength(encoded) > 1024 * 1024) metaFail("META_CAPACITY"); transport.check();
  return seal(scope, "post_reactions", { verification, posts, checkpoint: encoded, complete, pausedReason, windowStart: state.windowStart, windowEnd: state.windowEnd, processedPosts: state.processedPosts }, now, verification);
}
export async function ensureNativeFacebookPageSubscriptions(input: NativeFacebookPageSource, options: NativeMetaTransportOptions & { callbackUrl: string; includeRatings: boolean }) {
  const { callbackUrl, includeRatings, ...transportOptions } = options, ctx = context(input, transportOptions), { scope, now, transport, secrets } = ctx, verified = await verify(ctx); if (!verified.capabilities.liveUpdates) metaFail("META_SCOPE_REQUIRED");
  if (typeof includeRatings !== "boolean" || callbackUrl !== `https://app.phantomforce.online/api/native-meta/callbacks/${scope.appId}/webhook`) metaFail("META_INPUT");
  const appRows = list(await transport.appSubscriptions(), 100, secrets).rows, app = appRows.map(metaObject).find(row => row.object === "page" && row.callback_url === callbackUrl && row.active === true);
  const appFields = new Set<string>(); if (app && Array.isArray(app.fields) && app.fields.length <= 100) for (const value of app.fields) { const field = metaObject(value); if (typeof field.name === "string" && (field.version === undefined || field.version === NATIVE_META_GRAPH_VERSION)) appFields.add(field.name); }
  let feedReady = false, ratingsReady = false;
  if (appFields.has("feed")) {
    const ratingsRequested = includeRatings && appFields.has("ratings");
    try { const accepted = metaObject(await transport.subscribePage(scope.accessToken, scope.pageId, ratingsRequested)); if (accepted.success !== true) metaFail("META_RESPONSE"); }
    catch (error) { if (["META_AUTH_REQUIRED", "META_TIMEOUT", "META_CANCELLED"].includes(String((error as { code?: unknown }).code))) throw error; if (ratingsRequested) try { await transport.subscribePage(scope.accessToken, scope.pageId, false); } catch { /* Readback alone establishes actual readiness. */ } }
    const pageRows = list(await transport.pageSubscriptions(scope.accessToken, scope.pageId), 100, secrets).rows, subscribed = pageRows.map(metaObject).find(row => row.id === scope.appId);
    if (subscribed && Array.isArray(subscribed.subscribed_fields) && subscribed.subscribed_fields.length <= 100 && subscribed.subscribed_fields.every(value => typeof value === "string")) { feedReady = subscribed.subscribed_fields.includes("feed"); ratingsReady = includeRatings && appFields.has("ratings") && subscribed.subscribed_fields.includes("ratings"); }
  }
  transport.check(); const observedAt = new Date(metaTime(now)).toISOString();
  const coverage: NativeFacebookSubscriptionRead["coverage"] = { liveUpdates: { state: feedReady ? "ready" : "attention", confirmedAt: feedReady ? observedAt : null, detail: feedReady ? "The configured app callback and this Page both confirm the feed subscription." : "The configured app callback and Page feed subscription could not both be confirmed." }, reviews: { state: ratingsReady ? "events_ready" : "events_not_subscribed", historicalBackfill: false, eventsSince: ratingsReady ? observedAt : null, detail: ratingsReady ? "Forward signed recommendation events only, from this confirmed subscription onward. Historical backfill remains unavailable." : "Historical recommendations are unavailable. Forward events require confirmed app and Page ratings subscriptions." } };
  return seal(scope, "subscriptions", { verifiedAt: metaTime(now), coverage }, now, verified);
}
