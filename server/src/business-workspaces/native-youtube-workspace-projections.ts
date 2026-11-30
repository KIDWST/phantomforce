/** Request-actor projections only. Google content stays in the lifecycle-indexed
 * encrypted cache. Never pass these items to a generic inbox projector/mutator
 * or save linked analytics observations as manual points. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import type { NativeYouTubeRuntime } from "../connectors/native-youtube-runtime.js";
import { YouTubeWorkspaceCommentSchema } from "../connectors/youtube-workspace-cache.js";
import { analyticsCandidateId, type AnalyticsSourceAdapter, type AnalyticsLinkedCandidate } from "./analytics-source-projections.js";
import { OperationsInboxTriageInput, type OperationsInboxEphemeralAdapter, type OperationsInboxEphemeralSnapshot,
  type OperationsInboxItem, type OperationsInboxRequestActor, type OperationsInboxSource } from "./operations-inbox.js";
import { businessError } from "./business-scope.js";

type Runtime = Pick<NativeYouTubeRuntime, "list" | "cachedActivity" | "cachedAnalytics" | "sync" | "triage" | "prepareViewFence">;
export type NativeYouTubeWorkspaceProjectionOptions = { runtime: () => Runtime; loadCurrentSession?: typeof loadCurrentGmailMailboxSession; now?: () => number;
  /** Each runtime sync has its own bounded provider operations. Default one
   * channel per action prevents multiplying those deadlines; requests rotate. */
  maxSyncRecords?: number; syncStartBudgetMs?: number };
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.refine(value => value > 0), stamp = z.string().datetime({ offset: true });
const recordId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u);
const actorSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), userId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u) }).strict();
const triage = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u),
  assignee: z.string().max(180), notes: z.string().max(6000) }).strict();
const comment = YouTubeWorkspaceCommentSchema.extend({ version: positive, triage, observedAt: stamp, expiresAt: stamp });
const commentCoverage = z.object({ windowStart: stamp, observedAt: stamp, topLevelWindowExhausted: z.boolean(), repliesExhausted: z.boolean() }).passthrough().nullable();
const activityRecord = z.object({ recordId, connectionVersion: integer, cacheRevision: positive, channelId, title: z.string().max(200).nullable(),
  items: z.array(comment).max(50), coverage: commentCoverage, stagePending: z.boolean(), truncated: z.boolean() });
const activityBatch = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(activityRecord).max(20), unavailable: integer.max(20), truncated: z.boolean() });
const metrics = z.object({ views: integer, estimatedMinutesWatched: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER), likes: integer, comments: integer,
  shares: integer, subscribersGained: integer, subscribersLost: integer }).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value);
const analyticsRecord = z.object({ recordId, connectionVersion: integer, cacheRevision: positive, channelId, title: z.string().max(200).nullable(),
  observations: z.array(z.object({ date: day, metrics, observedAt: stamp, expiresAt: stamp })).max(90), coverage: z.object({ observedAt: stamp }).passthrough().nullable() });
const analyticsBatch = z.object({ ok: z.literal(true), tenant_id: actorSchema.shape.tenantId, records: z.array(analyticsRecord).max(20), unavailable: integer.max(20),
  metricSemantics: z.literal("daily_activity"), timeZone: z.literal("America/Los_Angeles"), missingDays: z.literal("unavailable_not_zero") });
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sourceId = "native-youtube", adapterId = "native-youtube-cache", bindingVersion = "native-youtube-record-v1";
const metricLabels = { views: "Views", estimatedMinutesWatched: "Minutes watched", likes: "Likes", comments: "Comments", shares: "Shares", subscribersGained: "Subscribers gained", subscribersLost: "Subscribers lost" } as const;
type Metric = keyof typeof metricLabels;
const fixedMetrics = Object.keys(metricLabels) as Metric[];
function fail(code: "INBOX_NATIVE_AUTHORITY" | "INBOX_NATIVE_UNAVAILABLE" | "INBOX_CONFLICT" | "INBOX_INPUT_INVALID", status = 503): never {
  throw businessError(code, code === "INBOX_NATIVE_AUTHORITY" ? "Current signed-in workspace manager access is required."
    : code === "INBOX_CONFLICT" ? "This private item changed. Refresh before saving."
      : code === "INBOX_INPUT_INVALID" ? "Check the inbox triage fields." : "Private YouTube data could not be verified. Saved data was preserved.", status);
}
function source(available: boolean, state: OperationsInboxSource["inboxState"], detail: string, lastSyncedAt: string | null = null): OperationsInboxSource {
  return { id: sourceId, label: "YouTube comments", available, inboxState: state, detail, lastSyncedAt, connectionState: available ? "connected" : state === "error" ? "unavailable" : "not_connected", analyticsState: "not_applicable" };
}
const unavailable = (): OperationsInboxEphemeralSnapshot => ({ items: [], sources: [source(false, "error", "Private YouTube comments could not be verified. Other inbox sources remain available.")] });
function itemIdentity(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, value: z.infer<typeof comment>) {
  const key = [actor.tenantId, record.recordId, record.connectionVersion, value.id];
  return { id: "inb_" + digest(["phantomforce.native-youtube-inbox-item.v1", key]).slice(0, 40), sourceId: "nytc_" + digest(["phantomforce.native-youtube-inbox-ref.v1", key]) };
}
function projectItem(actor: OperationsInboxRequestActor, record: z.infer<typeof activityRecord>, value: z.infer<typeof comment>): OperationsInboxItem {
  if (value.channelId !== record.channelId) fail("INBOX_NATIVE_UNAVAILABLE");
  // Separate optimistic version from public identity. A stale connection/cache
  // or item revision cannot borrow today's native mutation versions.
  const version = Number.parseInt(digest(["phantomforce.native-youtube-inbox-version.v1", record.connectionVersion, record.cacheRevision, value.version]).slice(0, 13), 16) + 1;
  const url = new URL(value.videoId ? "https://www.youtube.com/watch" : `https://www.youtube.com/channel/${record.channelId}`);
  if (value.videoId) { url.searchParams.set("v", value.videoId); url.searchParams.set("lc", value.id); }
  return { ...itemIdentity(actor, record, value), tenantId: actor.tenantId, source: sourceId, sourceLabel: "YouTube comments", kind: value.kind,
    title: value.kind === "reply" ? "YouTube reply" : "YouTube comment", body: value.body, author: value.author, occurredAt: value.publishedAt, url: url.href,
    ...value.triage, version, createdAt: value.publishedAt, updatedAt: [value.updatedAt, value.observedAt].sort().at(-1)!, origin: "source", readOnlySource: true,
    lastObservedAt: value.observedAt, expiresAt: value.expiresAt };
}
export function createNativeYouTubeWorkspaceProjections(options: NativeYouTubeWorkspaceProjectionOptions) {
  const runtime = options.runtime, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, now = options.now || Date.now;
  const maxSyncRecords = z.number().int().min(1).max(3).parse(options.maxSyncRecords ?? 1), startBudget = z.number().int().min(1).max(20_000).parse(options.syncStartBudgetMs ?? 5000);
  const cursors = new Map<string, string>();
  function captured(raw: OperationsInboxRequestActor) { return Object.freeze(actorSchema.parse(raw)); }
  async function current(actor: OperationsInboxRequestActor) {
    let fresh; try { fresh = await loadSession(actor.authSessionId); } catch { return fail("INBOX_NATIVE_AUTHORITY", 403); }
    const rows = fresh?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
    if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId
      || rows.length !== 1 || !["owner", "admin"].includes(rows[0].role)) fail("INBOX_NATIVE_AUTHORITY", 403);
  }
  function validScope(tenant: string, actor: OperationsInboxRequestActor) { if (tenant !== actor.tenantId) fail("INBOX_NATIVE_AUTHORITY", 403); }
  async function activity(actor: OperationsInboxRequestActor) {
    await current(actor); const selected = runtime(), original = await selected.cachedActivity(actor), data = activityBatch.parse(original); validScope(data.tenant_id, actor);
    if (new Set(data.records.map(row => row.recordId)).size !== data.records.length) fail("INBOX_NATIVE_UNAVAILABLE");
    for (const row of data.records) if (new Set(row.items.map(value => value.id)).size !== row.items.length) fail("INBOX_NATIVE_UNAVAILABLE");
    await current(actor); return { data, selected, original };
  }
  function snapshot(actor: OperationsInboxRequestActor, data: z.infer<typeof activityBatch>): OperationsInboxEphemeralSnapshot {
    const at = now(), items = data.records.flatMap(record => record.items.filter(value => Date.parse(value.expiresAt) > at).map(value => projectItem(actor, record, value))),
      partial = data.truncated || data.unavailable > 0 || data.records.some(row => row.stagePending || row.truncated || !row.coverage?.topLevelWindowExhausted || !row.coverage.repliesExhausted),
      synced = data.records.flatMap(row => row.coverage ? [row.coverage.observedAt] : []).sort().at(-1) || null;
    return { items, sources: [source(data.records.length > 0, data.records.length ? partial ? "partial" : "ready" : data.unavailable ? "error" : "not_configured",
      (data.records.length ? "Published video comments in the cached window only; at most 50 recent items per channel. Older thread refresh, moderation, community posts and direct messages are not included."
        : data.unavailable ? "Some private channel caches could not be verified." : "Connect a YouTube channel in Settings to load its private cached comments.")
      + (data.unavailable ? ` ${data.unavailable} channel cache(s) unavailable.` : "") + (data.records.some(row => row.stagePending) ? " A partial sync remains staged; sync again to continue." : ""), synced)] };
  }
  function inboxFactory(raw: OperationsInboxRequestActor): OperationsInboxEphemeralAdapter {
    const actor = captured(raw), views = new WeakMap<OperationsInboxEphemeralSnapshot, Awaited<ReturnType<typeof activity>>>(), itemViews = new WeakMap<OperationsInboxItem, { selected: Runtime; original: object }>();
    const read = async () => { try { const issued = await activity(actor), view = snapshot(actor, issued.data); views.set(view, issued); return view; } catch { return unavailable(); } };
    return { read, requiresManagement: true, async prepareView(view) { const issued = views.get(view); if (!issued) { if (view.items.length || view.sources.some(source => source.available)) fail("INBOX_NATIVE_UNAVAILABLE"); return { assertCurrent() {} }; } return issued.selected.prepareViewFence(actor, issued.original); },
      async prepareItemView(item) { const issued = itemViews.get(item); if (!issued) fail("INBOX_NATIVE_UNAVAILABLE"); return issued.selected.prepareViewFence(actor, issued.original); }, async sync() {
      try {
        await current(actor); const listed = await runtime().list(actor); validScope(listed.tenant_id, actor);
        const list = z.array(z.object({ recordId, version: integer, syncReady: z.boolean() }).passthrough()).max(20).parse(listed.records).filter(row => row.syncReady).sort((a, b) => a.recordId.localeCompare(b.recordId));
        if (new Set(list.map(row => row.recordId)).size !== list.length) fail("INBOX_NATIVE_UNAVAILABLE");
        const key = digest([actor.tenantId, actor.userId, actor.authSessionId]), after = cursors.get(key), position = after ? list.findIndex(row => row.recordId.localeCompare(after) > 0) : 0,
          offset = position < 0 ? 0 : position, ordered = [...list.slice(offset), ...list.slice(0, offset)], started = performance.now();
        let attempted = 0, failed = 0;
        for (const row of ordered) {
          if (attempted >= maxSyncRecords || performance.now() - started >= startBudget) break;
          await current(actor); attempted++; if (cursors.size >= 256 && !cursors.has(key)) cursors.delete(cursors.keys().next().value!); cursors.set(key, row.recordId);
          try { const receipt = await runtime().sync(actor, row.recordId, { expectedConnectionVersion: row.version });
            if (receipt.ok !== true || receipt.tenant_id !== actor.tenantId || receipt.recordId !== row.recordId || receipt.connectionVersion !== row.version) fail("INBOX_NATIVE_UNAVAILABLE");
          } catch { failed++; }
        }
        const result = await read();
        if (failed || attempted < ordered.length) result.sources[0] = { ...result.sources[0], inboxState: result.sources[0]!.available ? "partial" : "error",
          detail: result.sources[0]!.detail + ` This action attempted ${attempted} of ${ordered.length} ready channel(s); ${failed} attempt(s) could not finish. Sync again to continue.` };
        return result;
      } catch { return unavailable(); }
    }, async triage(id, input) {
      const parsed = OperationsInboxTriageInput.safeParse(input); if (!parsed.success || !/^inb_[a-f0-9]{40}$/u.test(id)) fail("INBOX_INPUT_INVALID", 400);
      const issued = await activity(actor), { data, selected } = issued;
      for (const record of data.records) for (const value of record.items) {
        if (Date.parse(value.expiresAt) <= now() || itemIdentity(actor, record, value).id !== id) continue;
        const projected = projectItem(actor, record, value); if (projected.version !== parsed.data.expectedVersion) fail("INBOX_CONFLICT", 409);
        const { expectedVersion: _version, ...patch } = parsed.data;
        let result; try { result = await selected.triage(actor, record.recordId, value.id, { expectedConnectionVersion: record.connectionVersion,
          expectedCacheRevision: record.cacheRevision, expectedItemVersion: value.version, patch }); }
        catch (error) { const status = (error as { statusCode?: number }).statusCode;
          if (status === 409) fail("INBOX_CONFLICT", 409); if (status === 400) fail("INBOX_INPUT_INVALID", 400);
          if (status === 401 || status === 403) fail("INBOX_NATIVE_AUTHORITY", 403); return fail("INBOX_NATIVE_UNAVAILABLE"); }
        if (result.ok !== true || result.tenant_id !== actor.tenantId || result.recordId !== record.recordId || result.connectionVersion !== record.connectionVersion
          || result.cacheRevision !== record.cacheRevision + 1) fail("INBOX_CONFLICT", 409);
        const updated = comment.parse(result.item); if (updated.id !== value.id || updated.version !== value.version + 1 || Date.parse(updated.expiresAt) <= now()) fail("INBOX_CONFLICT", 409);
        await current(actor); const item = projectItem(actor, { ...record, cacheRevision: result.cacheRevision }, updated); itemViews.set(item, { selected, original: result }); return item;
      }
      return null;
    } };
  }
  function analyticsAdaptersFactory(raw: OperationsInboxRequestActor): AnalyticsSourceAdapter[] {
    const actor = captured(raw); let inFlight: Promise<z.infer<typeof analyticsBatch>> | null = null, issued: { selected: Runtime; original: object } | null = null;
    const batch = async () => {
      await current(actor);
      if (!inFlight) {
        const pending = (async () => { const selected = runtime(), original = await selected.cachedAnalytics(actor), data = analyticsBatch.parse(original); issued = { selected, original }; validScope(data.tenant_id, actor);
          if (new Set(data.records.map(row => row.recordId)).size !== data.records.length) fail("INBOX_NATIVE_UNAVAILABLE"); await current(actor); return data; })();
        inFlight = pending;
      }
      return inFlight;
    };
    const definition = (record: string, metric: Metric) => ({ kind: "linked" as const, adapterId, reference: record, metric, bindingVersion, semantics: "daily_total" as const });
    return [{ id: adapterId, requiresManagement: true, async prepareView() { if (!issued) fail("INBOX_NATIVE_UNAVAILABLE"); return issued.selected.prepareViewFence(actor, issued.original); }, async candidates(tenant) {
      validScope(tenant, actor); let data; try { data = await batch(); } catch { return []; }
      // Generic text prevents channel profiles being automatically copied into
      // the separately stored custom chart's label or description.
      return data.records.flatMap(record => fixedMetrics.map(metric => { const selected = definition(record.recordId, metric);
        return { id: analyticsCandidateId(actor.tenantId, selected), label: `YouTube ${metricLabels[metric]} · ${record.recordId.slice(0, 8)}`,
          description: "Cached daily activity for this connected channel. Pacific calendar dates; missing days remain unavailable.", unit: "count" as const, definition: selected } satisfies AnalyticsLinkedCandidate;
      }));
    }, async read(tenant, selected) {
      validScope(tenant, actor);
      if (selected.adapterId !== adapterId || selected.bindingVersion !== bindingVersion || selected.semantics !== "daily_total" || !recordId.safeParse(selected.reference).success || !fixedMetrics.includes(selected.metric as Metric)) fail("INBOX_NATIVE_UNAVAILABLE");
      const data = await batch(), record = data.records.find(row => row.recordId === selected.reference); if (!record) fail("INBOX_NATIVE_UNAVAILABLE");
      const observed = record.observations.filter(row => Date.parse(row.expiresAt) > now()).sort((a, b) => a.date.localeCompare(b.date));
      if (observed.length === 0 || new Set(observed.map(row => row.date)).size !== observed.length) fail("INBOX_NATIVE_UNAVAILABLE");
      const points = observed.map(row => { const value = row.metrics[selected.metric as Metric]; if (!Number.isFinite(value) || value < 0 || value > 1e15) fail("INBOX_NATIVE_UNAVAILABLE"); return { date: row.date, value, provenance: "linked" as const, recordedAt: row.observedAt }; });
      await current(actor);
      return { points, observedAt: observed.map(row => row.observedAt).sort().at(-1)!, partial: data.unavailable > 0 || record.coverage === null || observed.length < 90,
        detail: "Read from the current encrypted native YouTube cache. Daily activity uses America/Los_Angeles dates; missing days are unavailable, never zero-filled. Cached data may include provider processing lag." };
    } }];
  }
  return { inboxFactory, analyticsAdaptersFactory };
}
