/** Request-local Facebook views. Provider content and observations remain in
 * the authenticated encrypted app document; these are never durable projectors. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import type { NativeFacebookPagesService, NativeFacebookPagesIndex, NativeMetaActor, NativeMetaActivityBatch, NativeMetaAnalyticsBatch, NativeMetaTriageReceipt, NativeMetaPostReactionsBatch } from "../connectors/native-meta-contracts.js";
import { analyticsCandidateId, type AnalyticsSourceAdapter, type AnalyticsLinkedCandidate } from "./analytics-source-projections.js";
import { OperationsInboxTriageInput, type OperationsInboxEphemeralAdapter, type OperationsInboxEphemeralSnapshot, type OperationsInboxItem, type OperationsInboxRequestActor, type OperationsInboxSource } from "./operations-inbox.js";
import { businessError } from "./business-scope.js";

type Service = Pick<NativeFacebookPagesService, "list" | "cachedActivity" | "cachedAnalytics" | "cachedPostReactions" | "sync" | "triage" | "prepareViewFence">;
export type NativeFacebookWorkspaceProjectionOptions = { service: () => Service | null; unconfiguredList?: (actor: NativeMetaActor) => Promise<NativeFacebookPagesIndex>;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession; now?: () => number; maxSyncRecords?: number; syncStartBudgetMs?: number };
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.refine(value => value > 0), stamp = z.string().datetime({ offset: true });
const recordId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), actorSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), userId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u) }).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => { const date = new Date(value + "T00:00:00Z"); return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value; });
const triageSchema = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u), assignee: z.string().max(180), notes: z.string().max(6000) });
const itemSchema = triageSchema.extend({ id: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/u), kind: z.enum(["comment", "reply", "review"]), version: positive,
  parentId: z.string().max(200).nullable(), title: z.string().max(500), body: z.string().max(12000), bodyTruncated: z.boolean(), author: z.string().max(500), occurredAt: stamp,
  observedAt: stamp, expiresAt: stamp, sourceUrl: z.string().max(2048).nullable(), verification: z.enum(["provider_read", "signed_webhook"]), recommendation: z.enum(["positive", "negative"]).nullable() });
const syncSchema = z.object({ committedRevision: integer, committedAt: stamp.nullable(), stage: z.object({ pending: z.boolean(), canContinue: z.boolean(), paused: z.boolean(), reason: z.string().max(2000).nullable(), processedItems: integer }) });
const coverageSchema = z.object({ comments: z.object({ state: z.enum(["not_synced", "ready", "partial", "unavailable"]), committedAt: stamp.nullable(), detail: z.string().max(4000) }).passthrough(),
  reviews: z.object({ state: z.enum(["historical_unavailable", "events_not_subscribed", "events_ready", "attention"]), historicalBackfill: z.literal(false), eventsSince: stamp.nullable(), detail: z.string().max(4000) }),
  analytics: z.object({ state: z.enum(["not_requested", "not_synced", "ready", "partial", "unavailable"]), committedAt: stamp.nullable(), detail: z.string().max(4000) }),
  liveUpdates: z.object({ state: z.enum(["not_requested", "not_subscribed", "ready", "attention"]), confirmedAt: stamp.nullable(), detail: z.string().max(4000) }) });
const activityRecord = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer,
  items: z.array(itemSchema).max(50), categories: z.array(z.object({ id: z.string().max(60), name: z.string().max(120) })).max(100), page: z.object({ nextCursor: z.string().max(8000).nullable(), truncated: z.boolean() }), coverage: coverageSchema, sync: syncSchema });
const activitySchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(activityRecord).max(20), unavailable: z.array(z.string().max(200)).max(20) });
const metricIds = ["page_follows", "page_media_view", "page_post_engagements"] as const;
const metricSchema = z.object({ id: z.enum(metricIds), label: z.string().max(200), unit: z.literal("count"), semantics: z.enum(["snapshot", "flow"]), period: z.literal("day"), reportingTime: z.literal("provider_period_end"), state: z.enum(["ready", "unavailable", "not_synced"]), reason: z.string().max(2000).nullable(),
  points: z.array(z.object({ reportingDate: day, periodEndAt: stamp, value: z.number().finite().nonnegative().max(1e15), observedAt: stamp, expiresAt: stamp })).max(1000) });
const analyticsRecord = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer, metrics: z.array(metricSchema).max(3), coverage: coverageSchema });
const analyticsSchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(analyticsRecord).max(20), unavailable: z.array(z.string().max(200)).max(20) });
const reactionCount = z.object({ state: z.enum(["ready", "unavailable", "not_synced"]), value: integer.max(4294967295).nullable(), observedAt: stamp.nullable(), expiresAt: stamp.nullable(), reason: z.string().max(2000).nullable() })
  .refine(value => value.value === null ? value.observedAt === null && value.expiresAt === null && value.state !== "ready" : value.state !== "not_synced" && value.observedAt !== null && value.expiresAt !== null && Date.parse(value.expiresAt) > Date.parse(value.observedAt));
const reactionPost = z.object({ postRef: recordId, version: positive, publishedAt: stamp, sourceUrl: z.string().max(2048), observedAt: stamp, expiresAt: stamp, totalReactions: reactionCount, likesIncludingCare: reactionCount })
  .refine(value => Date.parse(value.expiresAt) > Date.parse(value.observedAt) && Date.parse(value.publishedAt) <= Date.parse(value.observedAt));
const reactionCoverage = z.object({ state: z.enum(["not_requested", "not_synced", "partial", "unavailable"]), observedAt: stamp.nullable(), windowStart: stamp.nullable(), windowEnd: stamp.nullable(), postsObserved: integer, postsUnavailable: integer, scanComplete: z.boolean(), bounded: z.literal(true), completePageHistory: z.literal(false), detail: z.string().max(4000) });
const reactionsSchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer,
  posts: z.array(reactionPost).max(100), page: z.object({ nextCursor: z.string().max(4096).nullable(), truncated: z.boolean() }), coverage: reactionCoverage,
  sync: z.object({ pending: z.boolean(), canContinue: z.boolean(), paused: z.boolean(), reason: z.string().max(2000).nullable(), processedPosts: integer }) })).max(20), unavailable: z.array(z.string().max(200)).max(20) });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex"), sourceId = "native-facebook", adapterId = "native-facebook-cache", bindingVersion = "native-facebook-record-v1";
const labels = { page_follows: "Page follows", page_media_view: "Page media views", page_post_engagements: "Page post engagements" } as const;
const reactionAdapterId = "native-facebook-post-cache", reactionBindingVersion = "native-facebook-post-v1", reactionMetrics = ["total_reactions", "likes_including_care"] as const;
type ReactionMetric = typeof reactionMetrics[number];
const reactionLabels: Record<ReactionMetric, string> = { total_reactions: "Total reactions", likes_including_care: "Likes including Care" };
const reactionField = (metric: ReactionMetric) => metric === "total_reactions" ? "totalReactions" as const : "likesIncludingCare" as const;
const semantics = (id: typeof metricIds[number]) => id === "page_follows" ? "snapshot" as const : "daily_total" as const;
function fail(code = "INBOX_NATIVE_UNAVAILABLE", status = 503): never { throw businessError(code, code === "INBOX_CONFLICT" ? "This private item changed. Refresh before saving." : "Current Facebook Page data or access could not be verified.", status); }
function source(available: boolean, state: OperationsInboxSource["inboxState"], detail: string, lastSyncedAt: string | null = null): OperationsInboxSource {
  return { id: sourceId, label: "Facebook Page activity", available, inboxState: state, detail, lastSyncedAt, connectionState: available ? "connected" : state === "error" ? "unavailable" : "not_connected", analyticsState: "not_applicable" };
}
const unavailable = (): OperationsInboxEphemeralSnapshot => ({ items: [], sources: [source(false, "error", "Facebook Page activity could not be verified. Other sources remain available.")] });
function safeUrl(value: string | null) { if (!value) return null; try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && ["facebook.com", "fb.com"].some(host => url.hostname === host || url.hostname.endsWith("." + host)) ? url.href : null; } catch { return null; } }
function identity(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, item: z.infer<typeof itemSchema>) { const key = [actor.tenantId, record.recordId, record.connectionVersion, item.id]; return { id: "inb_" + hash([sourceId, "item", key]).slice(0, 40), sourceId: "nfbc_" + hash([sourceId, "ref", key]) }; }
function project(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, item: z.infer<typeof itemSchema>): OperationsInboxItem {
  return { ...identity(actor, record, item), tenantId: actor.tenantId, source: sourceId, sourceLabel: "Facebook Page activity", kind: item.kind, title: item.title || `Facebook ${item.kind}`, body: item.body, author: item.author, occurredAt: item.occurredAt, url: safeUrl(item.sourceUrl),
    status: item.status, priority: item.priority, categoryId: item.categoryId, assignee: item.assignee, notes: item.notes,
    version: Number.parseInt(hash([sourceId, "version", record.connectionVersion, record.cacheRevision, item.version]).slice(0, 13), 16) + 1,
    createdAt: item.occurredAt, updatedAt: item.observedAt, origin: "source", readOnlySource: true, lastObservedAt: item.observedAt, expiresAt: item.expiresAt };
}
export function createNativeFacebookWorkspaceProjections(options: NativeFacebookWorkspaceProjectionOptions) {
  const getService = options.service, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, now = options.now || Date.now,
    maxSync = z.number().int().min(1).max(3).parse(options.maxSyncRecords ?? 1), startBudget = z.number().int().min(1).max(20_000).parse(options.syncStartBudgetMs ?? 5000), cursors = new Map<string, string>();
  const capture = (raw: OperationsInboxRequestActor) => Object.freeze(actorSchema.parse(raw));
  const native = (actor: OperationsInboxRequestActor): NativeMetaActor => Object.freeze({ tenantId: actor.tenantId, actorId: actor.userId, sessionId: actor.authSessionId });
  async function current(actor: OperationsInboxRequestActor, manage = false) { const fresh = await loadSession(actor.authSessionId), membership = fresh?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
    if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || membership.length !== 1
      || !(manage ? ["owner", "admin"] : ["owner", "admin", "manager", "member", "client"]).includes(membership[0].role)) fail("INBOX_NATIVE_AUTHORITY", 403); }
  function valid(data: { tenant_id: string; records: Array<{ recordId: string; tenant_id: string }> }, actor: OperationsInboxRequestActor) { if (data.tenant_id !== actor.tenantId || data.records.some(row => row.tenant_id !== actor.tenantId) || new Set(data.records.map(row => row.recordId)).size !== data.records.length) fail(); }
  function inboxFactory(raw: OperationsInboxRequestActor): OperationsInboxEphemeralAdapter {
    const actor = capture(raw), service = getService(), views = new WeakMap<OperationsInboxEphemeralSnapshot, NativeMetaActivityBatch>(), itemViews = new WeakMap<OperationsInboxItem, NativeMetaTriageReceipt>();
    async function read() { try {
      await current(actor);
      if (!service) { const configured = options.unconfiguredList ? await options.unconfiguredList(native(actor)) : null; if (configured && (configured.ok !== true || configured.tenant_id !== actor.tenantId || configured.records.length)) fail();
        return { items: [], sources: [source(false, configured?.readiness.state === "attention" ? "error" : "not_configured", configured?.readiness.message || "Configure the Facebook app, then connect a Page in Settings.")] }; }
      const original = await service.cachedActivity(native(actor)), data = activitySchema.parse(original); valid(data, actor);
      if (data.records.some(row => new Set(row.items.map(item => item.id)).size !== row.items.length)) fail();
      const items = data.records.flatMap(row => row.items.filter(item => Date.parse(item.expiresAt) > now()).map(item => project(actor, row, item))),
        partial = data.unavailable.length > 0 || data.records.some(row => row.page.truncated || row.page.nextCursor || row.sync.stage.pending || row.coverage.comments.state !== "ready"),
        usable = data.records.some(row => ["ready", "partial"].includes(row.coverage.comments.state) || row.coverage.reviews.state === "events_ready"),
        attention = [...new Set(data.records.flatMap(row => row.coverage.comments.state === "unavailable" ? [row.coverage.comments.detail] : []))].slice(0, 2).map(detail => detail.slice(0, 400)).join(" "),
        last = data.records.flatMap(row => row.sync.committedAt ? [row.sync.committedAt] : []).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) || null,
        result: OperationsInboxEphemeralSnapshot = { items, sources: [{ ...source(usable, data.records.length ? partial ? "partial" : "ready" : data.unavailable.length ? "error" : "not_configured",
          "Cached Page comments and replies only; at most 50 recent items per Page. Reviews have no historical backfill; verified forward events require a confirmed subscription."
          + (data.records.some(row => row.sync.stage.pending) ? " A bounded sync remains staged; sync again to continue." : "") + (data.unavailable.length ? " Some Page caches are unavailable." : "") + (attention ? " " + attention : ""), last), ...(data.records.length ? { connectionState: "connected" } : {}) }] };
      views.set(result, original); await current(actor); return result;
    } catch { return unavailable(); } }
    return { read, async prepareView(snapshot) { const original = views.get(snapshot); if (!service || !original) { if (snapshot.sources.some(row => row.available) || snapshot.items.length) fail(); return { assertCurrent() {} }; }
      return service.prepareViewFence(native(actor), original); }, async prepareItemView(item) { const original = itemViews.get(item); if (!service || !original) fail(); return service.prepareViewFence(native(actor), original); }, async sync() { try {
      await current(actor, true); if (!service) return read(); const index = await service.list(native(actor)); if (index.tenant_id !== actor.tenantId) fail();
      const rows = index.records.filter(row => row.access.sync).sort((a, b) => a.recordId.localeCompare(b.recordId)), key = hash([actor.tenantId, actor.userId, actor.authSessionId]), after = cursors.get(key), position = after ? rows.findIndex(row => row.recordId > after) : 0,
        offset = position < 0 ? 0 : position, ordered = [...rows.slice(offset), ...rows.slice(0, offset)], started = performance.now(); let attempted = 0, failed = 0;
      for (const row of ordered) { if (attempted >= maxSync || performance.now() - started >= startBudget) break; await current(actor, true); attempted++;
        if (cursors.size >= 256 && !cursors.has(key)) cursors.delete(cursors.keys().next().value!); cursors.set(key, row.recordId);
        try { const receipt = await service.sync(native(actor), row.recordId, { expectedConnectionVersion: row.version }); if (!receipt.ok || receipt.tenant_id !== actor.tenantId || receipt.recordId !== row.recordId || receipt.connectionVersion !== row.version) fail(); } catch { failed++; } }
      const result = await read(); if (failed || attempted < ordered.length) result.sources[0] = { ...result.sources[0], inboxState: result.sources[0].available ? "partial" : "error", detail: result.sources[0].detail + ` This action attempted ${attempted} of ${ordered.length} ready Page(s). Sync again to continue.` }; return result;
    } catch { return unavailable(); } }, async triage(id, input) {
      await current(actor, true); const parsed = OperationsInboxTriageInput.safeParse(input); if (!parsed.success || !/^inb_[a-f0-9]{40}$/u.test(id)) fail("INBOX_INPUT_INVALID", 400); if (!service) fail();
      const data = activitySchema.parse(await service.cachedActivity(native(actor))); valid(data, actor);
      for (const record of data.records) for (const item of record.items) { if (Date.parse(item.expiresAt) <= now() || identity(actor, record, item).id !== id) continue;
        if (project(actor, record, item).version !== parsed.data.expectedVersion) fail("INBOX_CONFLICT", 409); const { expectedVersion: _version, ...patch } = parsed.data;
        const receipt = await service.triage(native(actor), record.recordId, item.id, { expectedConnectionVersion: record.connectionVersion, expectedCacheRevision: record.cacheRevision, expectedItemVersion: item.version, patch });
        if (!receipt.ok || receipt.tenant_id !== actor.tenantId || receipt.recordId !== record.recordId || receipt.connectionVersion !== record.connectionVersion || receipt.cacheRevision !== record.cacheRevision + 1) fail("INBOX_CONFLICT", 409);
        const updated = itemSchema.parse(receipt.item); if (updated.id !== item.id || updated.version !== item.version + 1 || Date.parse(updated.expiresAt) <= now()) fail("INBOX_CONFLICT", 409);
        await current(actor, true); const projected = project(actor, { ...record, cacheRevision: receipt.cacheRevision }, updated); itemViews.set(projected, receipt); return projected;
      } return null;
    } };
  }
  function analyticsAdaptersFactory(raw: OperationsInboxRequestActor): AnalyticsSourceAdapter[] {
    const actor = capture(raw), service = getService(); let actual: NativeMetaAnalyticsBatch | null = null, pending: Promise<z.infer<typeof analyticsSchema>> | null = null;
    const batch = () => pending ||= (async () => { await current(actor); if (!service) fail(); actual = await service.cachedAnalytics(native(actor)); const data = analyticsSchema.parse(actual); valid(data, actor);
      if (data.records.some(row => new Set(row.metrics.map(metric => metric.id)).size !== row.metrics.length)) fail(); await current(actor); return data; })();
    const definition = (reference: string, metric: typeof metricIds[number]) => ({ kind: "linked" as const, adapterId, reference, metric, bindingVersion, semantics: semantics(metric) });
    const pageAdapter: AnalyticsSourceAdapter = { id: adapterId, async candidates(tenant) { if (tenant !== actor.tenantId) fail(); let data; try { data = await batch(); } catch { return []; }
      return data.records.flatMap(row => row.metrics.filter(metric => metric.state === "ready").map(metric => { const selected = definition(row.recordId, metric.id);
        if ((metric.semantics === "snapshot") !== (selected.semantics === "snapshot")) fail();
        return { id: analyticsCandidateId(tenant, selected), label: `Facebook ${labels[metric.id]} · ${row.recordId.slice(0, 8)}`, unit: "count", description: "Cached Page metric, labeled by the provider's period-ending calendar date. Missing observations remain unavailable.", definition: selected } satisfies AnalyticsLinkedCandidate; }));
    }, async read(tenant, selected) { if (tenant !== actor.tenantId || selected.adapterId !== adapterId || selected.bindingVersion !== bindingVersion || !recordId.safeParse(selected.reference).success || !metricIds.includes(selected.metric as typeof metricIds[number]) || selected.semantics !== semantics(selected.metric as typeof metricIds[number])) fail();
      const data = await batch(), row = data.records.find(row => row.recordId === selected.reference), metric = row?.metrics.find(value => value.id === selected.metric); if (!metric || metric.state !== "ready" || (metric.semantics === "snapshot") !== (selected.semantics === "snapshot")) fail();
      const observed = metric.points.filter(point => Date.parse(point.expiresAt) > now()).sort((a, b) => a.reportingDate.localeCompare(b.reportingDate)); if (!observed.length || new Set(observed.map(point => point.reportingDate)).size !== observed.length) fail();
      return { points: observed.map(point => ({ date: point.reportingDate, value: point.value, provenance: "linked" as const, recordedAt: point.observedAt })), observedAt: observed.map(point => point.observedAt).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)!, partial: data.unavailable.length > 0 || row!.coverage.analytics.state !== "ready",
        detail: "Read from the current encrypted Facebook cache. Period ending uses the provider's reported calendar date; absent dates stay unavailable. Snapshot values are never summed across dates." };
    }, async prepareView() { if (!service || !actual) fail(); return service.prepareViewFence(native(actor), actual); } };
    let reactionActual: NativeMetaPostReactionsBatch | null = null, reactionPending: Promise<z.infer<typeof reactionsSchema>> | null = null;
    const reactionBatch = () => reactionPending ||= (async () => { await current(actor); if (!service) fail(); reactionActual = await service.cachedPostReactions(native(actor)); const data = reactionsSchema.parse(reactionActual); valid(data, actor);
      const posts = data.records.flatMap(row => row.posts); if (posts.length > 1000 || new Set(posts.map(post => post.postRef)).size !== posts.length) fail(); await current(actor); return data; })();
    const postDefinition = (postRef: string, metric: ReactionMetric) => ({ kind: "linked" as const, adapterId: reactionAdapterId, reference: postRef, metric, bindingVersion: reactionBindingVersion, semantics: "snapshot" as const });
    const savedCount = (post: z.infer<typeof reactionPost>, metric: ReactionMetric) => { const count = post[reactionField(metric)]; return Date.parse(post.expiresAt) > now() && count.value !== null && count.observedAt !== null && count.expiresAt !== null && Date.parse(count.expiresAt) > now() ? count : null; };
    const candidate = (post: z.infer<typeof reactionPost>, metric: ReactionMetric): AnalyticsLinkedCandidate | null => { if (!savedCount(post, metric)) return null; const selected = postDefinition(post.postRef, metric);
      return { id: analyticsCandidateId(actor.tenantId, selected), label: `Facebook post ${post.postRef.slice(0, 8)} - ${reactionLabels[metric]}`, description: "Latest saved lifetime count for one accessible owned post. Independent observation times; no Page or daily total. Likes including Care already includes Care.", unit: "count", definition: selected }; };
    const postAdapter: AnalyticsSourceAdapter = { id: reactionAdapterId, async candidates(tenant) { if (tenant !== actor.tenantId) fail(); let data; try { data = await reactionBatch(); } catch { return []; }
      // The picker samples at most 100 recent posts. Exact resolution below
      // keeps any other authorized post selectable without raising global caps.
      return data.records.flatMap(row => row.posts).filter(post => Date.parse(post.expiresAt) > now()).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.postRef.localeCompare(b.postRef)).slice(0, 100).flatMap(post => reactionMetrics.flatMap(metric => { const value = candidate(post, metric); return value ? [value] : []; }));
    }, async resolveCandidate(tenant, candidateId) { if (tenant !== actor.tenantId || !/^acand_[a-f0-9]{40}$/u.test(candidateId)) return null; let data; try { data = await reactionBatch(); } catch { return null; }
      for (const row of data.records) for (const post of row.posts) for (const metric of reactionMetrics) { const value = candidate(post, metric); if (value?.id === candidateId) return value; } return null;
    }, async read(tenant, selected) { if (tenant !== actor.tenantId || selected.adapterId !== reactionAdapterId || selected.bindingVersion !== reactionBindingVersion || selected.semantics !== "snapshot" || !recordId.safeParse(selected.reference).success || !reactionMetrics.includes(selected.metric as ReactionMetric)) fail();
      const data = await reactionBatch(), post = data.records.flatMap(row => row.posts).find(post => post.postRef === selected.reference), count = post ? savedCount(post, selected.metric as ReactionMetric) : null; if (!count) fail();
      return { points: [{ date: new Date(count.observedAt!).toISOString().slice(0, 10), value: count.value!, provenance: "linked", recordedAt: count.observedAt! }], observedAt: count.observedAt!, partial: true,
        detail: `${count.state === "unavailable" ? "The latest check was unavailable; this is the older saved observation with its original time. " : ""}Latest saved lifetime snapshot of one post, labeled by observation date (UTC). Counts may decrease; independent reaction and Like observations are not atomic. Likes including Care already includes Care. The accessible feed is bounded and does not represent complete Page history.` };
    }, async prepareView() { if (!service || !reactionActual) fail(); return service.prepareViewFence(native(actor), reactionActual); } };
    return [pageAdapter, postAdapter];
  }
  return { inboxFactory, analyticsAdaptersFactory };
}
