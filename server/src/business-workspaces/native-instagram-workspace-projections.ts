/** Request-local Instagram views. Provider content and observations remain in
 * the authenticated encrypted app document; these are never durable projectors. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import type { NativeInstagramService, NativeInstagramIndex, NativeMetaActor, NativeInstagramActivityBatch, NativeInstagramAnalyticsBatch, NativeInstagramTriageReceipt, NativeInstagramMediaBatch } from "../connectors/native-instagram-contracts.js";
import { analyticsCandidateId, type AnalyticsSourceAdapter, type AnalyticsLinkedCandidate } from "./analytics-source-projections.js";
import { OperationsInboxTriageInput, type OperationsInboxEphemeralAdapter, type OperationsInboxEphemeralSnapshot, type OperationsInboxItem, type OperationsInboxRequestActor, type OperationsInboxSource } from "./operations-inbox.js";
import { businessError } from "./business-scope.js";

type Service = Pick<NativeInstagramService, "list" | "cachedActivity" | "cachedAnalytics" | "cachedMedia" | "sync" | "triage" | "prepareViewFence">;
export type NativeInstagramWorkspaceProjectionOptions = { service: () => Service | null; unconfiguredList?: (actor: NativeMetaActor) => Promise<NativeInstagramIndex>;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession; now?: () => number; maxSyncRecords?: number; syncStartBudgetMs?: number };
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.refine(value => value > 0), stamp = z.string().datetime({ offset: true });
const recordId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), actorSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), userId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u) }).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => { const date = new Date(value + "T00:00:00Z"); return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value; });
const triageSchema = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u), assignee: z.string().max(180), notes: z.string().max(6000) });
const itemSchema = triageSchema.extend({ id: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/u), kind: z.enum(["comment", "reply"]), version: positive,
  parentId: z.string().max(200).nullable(), title: z.string().max(500), body: z.string().max(12000), bodyTruncated: z.boolean(), author: z.string().max(500), occurredAt: stamp,
  observedAt: stamp, expiresAt: stamp, sourceUrl: z.string().max(2048).nullable(), verification: z.enum(["provider_read", "signed_webhook"]) });
const stage = z.object({ pending: z.boolean(), canContinue: z.boolean(), paused: z.boolean(), reason: z.string().max(2000).nullable(), processedMedia: integer });
const syncSchema = z.object({ committedRevision: integer, committedAt: stamp.nullable(), comments: stage, media: stage });
const coverageState = z.enum(["not_requested", "not_synced", "partial", "unavailable"]), detail = z.string().max(4000), nullableStamp = stamp.nullable();
const coverageSchema = z.object({ comments: z.object({ state: coverageState, committedAt: nullableStamp, windowStart: nullableStamp, windowEnd: nullableStamp, media: integer, comments: integer, replies: integer, scanComplete: z.boolean(), bounded: z.literal(true), detail }),
  media: z.object({ state: coverageState, observedAt: nullableStamp, windowStart: nullableStamp, windowEnd: nullableStamp, media: integer, scanComplete: z.boolean(), bounded: z.literal(true), detail }),
  analytics: z.object({ state: coverageState, observedAt: nullableStamp, rangeStart: nullableStamp, rangeEnd: nullableStamp, detail }),
  liveUpdates: z.object({ state: z.enum(["not_requested", "not_subscribed", "ready", "attention"]), confirmedAt: nullableStamp, detail }) });
const activityRecord = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer,
  items: z.array(itemSchema).max(50), categories: z.array(z.object({ id: z.string().max(60), name: z.string().max(120) })).max(100), page: z.object({ nextCursor: z.string().max(8000).nullable(), truncated: z.boolean() }), coverage: coverageSchema, sync: syncSchema });
const activitySchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(activityRecord).max(20), unavailable: z.array(z.string().max(200)).max(20) });
const countSchema = z.object({ state: z.enum(["ready", "unavailable", "not_synced"]), value: integer.max(1e15).nullable(), observedAt: nullableStamp, expiresAt: nullableStamp, reason: z.string().max(2000).nullable() })
  .refine(value => value.value === null ? value.observedAt === null && value.expiresAt === null && value.state !== "ready" : value.state !== "not_synced" && value.observedAt !== null && value.expiresAt !== null && Date.parse(value.expiresAt) > Date.parse(value.observedAt));
const mediaSchema = z.object({ mediaRef: recordId, version: positive, mediaType: z.enum(["IMAGE", "VIDEO", "CAROUSEL_ALBUM"]), publishedAt: stamp, sourceUrl: z.string().max(2048), observedAt: stamp, expiresAt: stamp, likeCount: countSchema })
  .refine(value => Date.parse(value.publishedAt) <= Date.parse(value.observedAt) && Date.parse(value.expiresAt) > Date.parse(value.observedAt));
const mediaRecord = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer, media: z.array(mediaSchema).max(100), page: z.object({ nextCursor: z.string().max(4096).nullable(), truncated: z.boolean() }), coverage: coverageSchema, sync: syncSchema });
const mediaBatchSchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(mediaRecord).max(20), unavailable: z.array(recordId).max(20) });
const metricIds = ["account_reach", "account_views", "account_likes"] as const;
const metricSchema = z.object({ metricRef: recordId, id: z.enum(metricIds), label: z.string().max(200), unit: z.literal("count"), period: z.literal("day"), reportingMode: z.enum(["time_series", "total_value"]), state: z.enum(["ready", "unavailable", "not_synced"]), reason: z.string().max(2000).nullable(), rangeStart: stamp, rangeEnd: stamp,
  observations: z.array(z.object({ value: z.number().finite().nonnegative().max(1e15), periodEndAt: nullableStamp, observedAt: stamp, expiresAt: stamp }).refine(point => Date.parse(point.expiresAt) > Date.parse(point.observedAt))).max(31) }).refine(value => {
    if (Date.parse(value.rangeStart) >= Date.parse(value.rangeEnd) || (value.id === "account_reach") !== (value.reportingMode === "time_series") || value.state === "not_synced" && value.observations.length || value.state === "ready" && !value.observations.length) return false;
    return value.reportingMode === "total_value" ? value.observations.length <= 1 && value.observations.every(point => point.periodEndAt === null) : new Set(value.observations.map(point => point.periodEndAt)).size === value.observations.length && value.observations.every(point => point.periodEndAt !== null && Date.parse(point.periodEndAt) > Date.parse(value.rangeStart) && Date.parse(point.periodEndAt) <= Date.parse(value.rangeEnd));
  });
const analyticsSchema = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, recordId, connectionVersion: positive, cacheRevision: integer, metrics: z.array(metricSchema).max(100), coverage: coverageSchema })).max(20), unavailable: z.array(recordId).max(20) });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex"), sourceId = "native-instagram";
const labels = { account_reach: "Account reach", account_views: "Account views", account_likes: "Account likes" };
function fail(code = "INBOX_NATIVE_UNAVAILABLE", status = 503): never { throw businessError(code, code === "INBOX_CONFLICT" ? "This private item changed. Refresh before saving." : "Current Instagram account data or access could not be verified.", status); }
function source(available: boolean, state: OperationsInboxSource["inboxState"], detail: string, lastSyncedAt: string | null = null): OperationsInboxSource {
  return { id: sourceId, label: "Instagram account activity", available, inboxState: state, detail, lastSyncedAt, connectionState: available ? "connected" : state === "error" ? "unavailable" : "not_connected", analyticsState: "not_applicable" };
}
const unavailable = (): OperationsInboxEphemeralSnapshot => ({ items: [], sources: [source(false, "error", "Instagram account activity could not be verified. Other sources remain available.")] });
function safeUrl(value: string | null) { if (!value) return null; try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password && ["instagram.com"].some(host => url.hostname === host || url.hostname.endsWith("." + host)) ? url.href : null; } catch { return null; } }
function identity(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, item: z.infer<typeof itemSchema>) { const key = [actor.tenantId, record.recordId, record.connectionVersion, item.id]; return { id: "inb_" + hash([sourceId, "item", key]).slice(0, 40), sourceId: "nigc_" + hash([sourceId, "ref", key]) }; }
function project(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, item: z.infer<typeof itemSchema>): OperationsInboxItem {
  return { ...identity(actor, record, item), tenantId: actor.tenantId, source: sourceId, sourceLabel: "Instagram account activity", kind: item.kind, title: item.title || `Instagram ${item.kind}`, body: item.body, author: item.author, occurredAt: item.occurredAt, url: safeUrl(item.sourceUrl),
    status: item.status, priority: item.priority, categoryId: item.categoryId, assignee: item.assignee, notes: item.notes,
    version: Number.parseInt(hash([sourceId, "version", record.connectionVersion, record.cacheRevision, item.version]).slice(0, 13), 16) + 1,
    createdAt: item.occurredAt, updatedAt: item.observedAt, origin: "source", readOnlySource: true, lastObservedAt: item.observedAt, expiresAt: item.expiresAt };
}
export function createNativeInstagramWorkspaceProjections(options: NativeInstagramWorkspaceProjectionOptions) {
  const getService = options.service, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, now = options.now || Date.now,
    maxSync = z.number().int().min(1).max(3).parse(options.maxSyncRecords ?? 1), startBudget = z.number().int().min(1).max(20_000).parse(options.syncStartBudgetMs ?? 5000), cursors = new Map<string, string>();
  const capture = (raw: OperationsInboxRequestActor) => Object.freeze(actorSchema.parse(raw));
  const native = (actor: OperationsInboxRequestActor): NativeMetaActor => Object.freeze({ tenantId: actor.tenantId, actorId: actor.userId, sessionId: actor.authSessionId });
  async function current(actor: OperationsInboxRequestActor, manage = false) { const fresh = await loadSession(actor.authSessionId), membership = fresh?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
    if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || membership.length !== 1
      || !(manage ? ["owner", "admin"] : ["owner", "admin", "manager", "member", "client"]).includes(membership[0].role)) fail("INBOX_NATIVE_AUTHORITY", 403); }
  function valid(data: { tenant_id: string; records: Array<{ recordId: string; tenant_id: string }> }, actor: OperationsInboxRequestActor) { if (data.tenant_id !== actor.tenantId || data.records.some(row => row.tenant_id !== actor.tenantId) || new Set(data.records.map(row => row.recordId)).size !== data.records.length) fail(); }
  function inboxFactory(raw: OperationsInboxRequestActor): OperationsInboxEphemeralAdapter {
    const actor = capture(raw), service = getService(), views = new WeakMap<OperationsInboxEphemeralSnapshot, NativeInstagramActivityBatch>(), itemViews = new WeakMap<OperationsInboxItem, NativeInstagramTriageReceipt>();
    async function read() { try {
      await current(actor);
      if (!service) { const configured = options.unconfiguredList ? await options.unconfiguredList(native(actor)) : null; if (configured && (configured.ok !== true || configured.tenant_id !== actor.tenantId || configured.records.length)) fail();
        return { items: [], sources: [source(false, configured?.readiness.state === "attention" ? "error" : "not_configured", configured?.readiness.message || "Configure the Instagram app, then connect a Page in Settings.")] }; }
      const original = await service.cachedActivity(native(actor)), data = activitySchema.parse(original); valid(data, actor);
      if (data.records.some(row => new Set(row.items.map(item => item.id)).size !== row.items.length)) fail();
      const items = data.records.flatMap(row => row.items.filter(item => Date.parse(item.expiresAt) > now()).map(item => project(actor, row, item)));
      if (items.length > 1000) fail();
      const partial = data.unavailable.length > 0 || data.records.some(row => row.page.truncated || row.page.nextCursor || row.sync.comments.pending || !row.coverage.comments.scanComplete),
        usable = data.records.some(row => row.coverage.comments.state === "partial"),
        last = data.records.flatMap(row => row.sync.committedAt ? [row.sync.committedAt] : []).sort((a,b) => Date.parse(a)-Date.parse(b)).at(-1) || null,
        result: OperationsInboxEphemeralSnapshot = { items, sources: [{ ...source(usable, data.records.length ? partial || usable ? "partial" : "error" : data.unavailable.length ? "error" : "not_configured",
          "Cached Instagram comments and replies only; at most 50 recent items per account. Accessible media and each reply thread are bounded; this is not complete account history."
          + (data.records.some(row => row.sync.comments.pending) ? " A bounded comment sync remains incomplete; sync again to continue." : "") + (data.unavailable.length ? " Some private account caches are unavailable." : ""), last), ...(data.records.length ? { connectionState: "connected" } : {}) }] };
      views.set(result, original); await current(actor); return result;
    } catch { return unavailable(); } }
    return { read, async prepareView(snapshot) { const original = views.get(snapshot); if (!service || !original) { if (snapshot.sources.some(row => row.available) || snapshot.items.length) fail(); return { assertCurrent() {} }; }
      return service.prepareViewFence(native(actor), original); }, async prepareItemView(item) { const original = itemViews.get(item); if (!service || !original) fail(); return service.prepareViewFence(native(actor), original); }, async sync() { try {
      await current(actor, true); if (!service) return read(); const index = await service.list(native(actor)); if (index.tenant_id !== actor.tenantId) fail();
      const rows = index.records.filter(row => row.access.sync).sort((a, b) => a.recordId.localeCompare(b.recordId)), key = hash([actor.tenantId, actor.userId, actor.authSessionId]), after = cursors.get(key), position = after ? rows.findIndex(row => row.recordId > after) : 0,
        offset = position < 0 ? 0 : position, ordered = [...rows.slice(offset), ...rows.slice(0, offset)], started = performance.now(); let attempted = 0, failed = 0;
      for (const row of ordered) { if (attempted >= maxSync || performance.now() - started >= startBudget) break; await current(actor, true); attempted++;
        if (cursors.size >= 256 && !cursors.has(key)) cursors.delete(cursors.keys().next().value!); cursors.set(key, row.recordId);
        try { const receipt = await service.sync(native(actor), row.recordId, { expectedConnectionVersion: row.version, operation: "comments" }); if (!receipt.ok || receipt.tenant_id !== actor.tenantId || receipt.recordId !== row.recordId || receipt.connectionVersion !== row.version) fail(); } catch { failed++; } }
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
    const actor = capture(raw), service = getService();
    let mediaActual: NativeInstagramMediaBatch | null = null, mediaPending: Promise<z.infer<typeof mediaBatchSchema>> | null = null,
      analyticsActual: NativeInstagramAnalyticsBatch | null = null, analyticsPending: Promise<z.infer<typeof analyticsSchema>> | null = null;
    const mediaBatch = () => mediaPending ||= (async () => { await current(actor); if (!service) fail(); mediaActual = await service.cachedMedia(native(actor)); const data = mediaBatchSchema.parse(mediaActual); valid(data,actor);
      const all=data.records.flatMap(row=>row.media); if(all.length>1000||new Set(all.map(value=>value.mediaRef)).size!==all.length)fail(); await current(actor);return data; })();
    const insightsBatch = () => analyticsPending ||= (async () => { await current(actor); if (!service) fail(); analyticsActual=await service.cachedAnalytics(native(actor));const data=analyticsSchema.parse(analyticsActual);valid(data,actor);
      const all=data.records.flatMap(row=>row.metrics);if(all.length>1000||new Set(all.map(value=>value.metricRef)).size!==all.length)fail();await current(actor);return data; })();
    const definition=(kind:"media"|"insights",reference:string,metric:string)=>({kind:"linked" as const,adapterId:kind==="media"?"native-instagram-media-cache":"native-instagram-insights-cache",reference,metric,bindingVersion:kind==="media"?"native-instagram-media-v1":"native-instagram-insights-v1",semantics:"snapshot" as const});
    const mediaCount=(value:z.infer<typeof mediaSchema>)=>Date.parse(value.expiresAt)>now()&&value.likeCount.value!==null&&value.likeCount.observedAt!==null&&value.likeCount.expiresAt!==null&&Date.parse(value.likeCount.expiresAt)>now()?value.likeCount:null;
    const mediaCandidate=(value:z.infer<typeof mediaSchema>):AnalyticsLinkedCandidate|null=>{if(!mediaCount(value))return null;const selected=definition("media",value.mediaRef,"like_count");return{id:analyticsCandidateId(actor.tenantId,selected),label:`Instagram media likes - ${value.mediaRef.slice(0,8)}`,unit:"count",description:"Latest saved like_count for one accessible owned media item. A lifetime snapshot with its own observation time, never an account or daily total.",definition:selected};};
    const mediaAdapter:AnalyticsSourceAdapter={id:"native-instagram-media-cache",async candidates(tenant){if(tenant!==actor.tenantId)fail();let data;try{data=await mediaBatch();}catch{return[];}return data.records.flatMap(row=>row.media).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)||a.mediaRef.localeCompare(b.mediaRef)).flatMap(value=>{const candidate=mediaCandidate(value);return candidate?[candidate]:[];}).slice(0,20);},
      async resolveCandidate(tenant,id){if(tenant!==actor.tenantId||!/^acand_[a-f0-9]{40}$/u.test(id))return null;let data;try{data=await mediaBatch();}catch{return null;}for(const value of data.records.flatMap(row=>row.media)){const selected=mediaCandidate(value);if(selected?.id===id)return selected;}return null;},
      async read(tenant,selected){if(tenant!==actor.tenantId||selected.adapterId!=="native-instagram-media-cache"||selected.bindingVersion!=="native-instagram-media-v1"||selected.metric!=="like_count"||selected.semantics!=="snapshot")fail();const data=await mediaBatch(),value=data.records.flatMap(row=>row.media).find(value=>value.mediaRef===selected.reference),count=value?mediaCount(value):null;if(!count)fail();
        return{points:[{date:new Date(count.observedAt!).toISOString().slice(0,10),value:count.value!,recordedAt:count.observedAt!,provenance:"linked"}],observedAt:count.observedAt!,partial:true,detail:`${count.state==="unavailable"?"The latest check was unavailable; this is an older saved count with its original observation time. ":""}Latest media like_count snapshot, labeled by observation date UTC. Hidden or missing likes are unavailable; the bounded media sample is not complete account history. No account/day total or trend is inferred.`};},
      async prepareView(){if(!service||!mediaActual)fail();return service.prepareViewFence(native(actor),mediaActual);}};
    const observations=(metric:z.infer<typeof metricSchema>)=>metric.observations.filter(value=>Date.parse(value.expiresAt)>now());
    const insightCandidate=(metric:z.infer<typeof metricSchema>):AnalyticsLinkedCandidate|null=>{if(!observations(metric).length)return null;const selected=definition("insights",metric.metricRef,metric.id);return{id:analyticsCandidateId(actor.tenantId,selected),label:`Instagram ${labels[metric.id]} - ${metric.metricRef.slice(0,8)}`,unit:"count",description:metric.reportingMode==="total_value"?"One observed total for its exact immutable requested range, labeled by observation date. Never interpreted as daily activity.":"Actual provider time-series values at UTC period endings. Reach values are not summed across dates.",definition:selected};};
    const insightsAdapter:AnalyticsSourceAdapter={id:"native-instagram-insights-cache",async candidates(tenant){if(tenant!==actor.tenantId)fail();let data;try{data=await insightsBatch();}catch{return[];}return data.records.flatMap(row=>row.metrics).sort((a,b)=>Date.parse(b.rangeEnd)-Date.parse(a.rangeEnd)||a.metricRef.localeCompare(b.metricRef)).flatMap(value=>{const candidate=insightCandidate(value);return candidate?[candidate]:[];}).slice(0,60);},
      async resolveCandidate(tenant,id){if(tenant!==actor.tenantId||!/^acand_[a-f0-9]{40}$/u.test(id))return null;let data;try{data=await insightsBatch();}catch{return null;}for(const value of data.records.flatMap(row=>row.metrics)){const selected=insightCandidate(value);if(selected?.id===id)return selected;}return null;},
      async read(tenant,selected){if(tenant!==actor.tenantId||selected.adapterId!=="native-instagram-insights-cache"||selected.bindingVersion!=="native-instagram-insights-v1"||selected.semantics!=="snapshot"||!metricIds.includes(selected.metric as typeof metricIds[number]))fail();const data=await insightsBatch(),metric=data.records.flatMap(row=>row.metrics).find(value=>value.metricRef===selected.reference&&value.id===selected.metric);if(!metric)fail();const values=observations(metric);if(!values.length)fail();
        const points=values.map(value=>({date:new Date(metric.reportingMode==="total_value"?value.observedAt:value.periodEndAt!).toISOString().slice(0,10),value:value.value,recordedAt:value.observedAt,provenance:"linked" as const}));if(new Set(points.map(value=>value.date)).size!==points.length)fail();
        return{points,observedAt:values.map(value=>value.observedAt).sort((a,b)=>Date.parse(a)-Date.parse(b)).at(-1)!,partial:true,detail:`${metric.state==="unavailable"?"The latest check was unavailable; saved observations retain their original times. ":""}${metric.reportingMode==="total_value"?"One observed range total; chart date is observation date UTC, not a daily total.":"Actual time-series observations, labeled by the provider UTC period-ending date. Reach is not added across periods."} Exact requested range [${metric.rangeStart}, ${metric.rangeEnd}); period ${metric.period}. Missing values remain unavailable; Insights may lag.`};},
      async prepareView(){if(!service||!analyticsActual)fail();return service.prepareViewFence(native(actor),analyticsActual);}};
    return[mediaAdapter,insightsAdapter];
  }
  return{inboxFactory,analyticsAdaptersFactory};
}
