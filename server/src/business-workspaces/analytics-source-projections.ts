/** Typed links to already stored workspace facts. Custom source configuration
 * can never become a URL, provider request, credential or authorization grant. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { listBusinessRecords, type BusinessRecord } from "./business-records.js";
import { AnalyticsSourceDefinition, AnalyticsSourceUnit, type AnalyticsCustomSource } from "./analytics-source-store.js";

type LinkedDefinition = Extract<z.infer<typeof AnalyticsSourceDefinition>, { kind: "linked" }>;
export type AnalyticsLinkedCandidate = { id: string; label: string; description: string; unit: z.infer<typeof AnalyticsSourceUnit>; definition: LinkedDefinition };
export type AnalyticsLinkedPoint = { date: string; value: number; provenance: "linked"; recordedAt: string };
export type AnalyticsLinkedProjection = { points: AnalyticsLinkedPoint[]; detail: string; observedAt: string; partial: boolean };
export type AnalyticsViewAccess = { canManage: boolean; role?: "owner" | "admin" | "manager" | "member" | "client"; actorId?: string; sessionId?: string };
export type AnalyticsSourceAdapter = { id: string; candidates: (tenantId: string) => Promise<AnalyticsLinkedCandidate[]>; read: (tenantId: string, definition: LinkedDefinition) => Promise<AnalyticsLinkedProjection>;
  /** Exact authorized lookup can reach beyond the bounded picker sample. It
   * must reuse request-local stored data and never fetch a provider or URL. */
  resolveCandidate?: (tenantId: string, candidateId: string) => Promise<AnalyticsLinkedCandidate | null>;
  requiresManagement?: boolean;
  /** Request-local private sources may fence their actual issued cache after
   * every other source finishes. Never serialize or accept this hook from HTTP. */
  prepareView?: () => Promise<{ assertCurrent: (access?: AnalyticsViewAccess) => void }> };
export type AnalyticsProjectionOptions = { adapters?: AnalyticsSourceAdapter[]; additionalAdapters?: AnalyticsSourceAdapter[]; now?: () => number; businessRecords?: (tenantId: string) => Promise<BusinessRecord[]> };
export const ANALYTICS_CANDIDATE_PICKER_LIMIT = 500;
const linkedDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => { const instant = new Date(value + "T00:00:00.000Z"); return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value; });
const linkedPoint = z.object({ date: linkedDay, value: z.number().finite().min(-1e15).max(1e15), provenance: z.literal("linked"), recordedAt: z.string().datetime({ offset: true }) }).strict();
const projection = z.object({ points: z.array(linkedPoint).max(1000), detail: z.string().max(2000), observedAt: z.string().datetime({ offset: true }), partial: z.boolean() }).strict();
const candidate = z.object({ id: z.string().regex(/^acand_[a-f0-9]{40}$/u), label: z.string().min(1).max(180), description: z.string().max(2000), unit: AnalyticsSourceUnit, definition: AnalyticsSourceDefinition }).strict();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const analyticsCandidateId = (tenantId: string, definition: LinkedDefinition) => "acand_" + hash([tenantId, AnalyticsSourceDefinition.parse(definition)]).slice(0, 40);
const kinds: Array<[BusinessRecord["kind"], string]> = [["project", "Projects"], ["automation", "Automation plans"], ["shoot", "Shoots"], ["edit", "Edits"], ["delivery", "Deliveries"], ["social", "Social tasks"], ["gear", "Gear records"], ["order", "Orders"], ["product", "Products"], ["campaign", "Campaigns"], ["licensing", "Licensing records"], ["template", "Templates"]];
function defaultAdapter(tenantId: string, options: AnalyticsProjectionOptions): AnalyticsSourceAdapter {
  const now = options.now || Date.now, readRecords = options.businessRecords || listBusinessRecords;
  let records: Promise<BusinessRecord[]> | null = null;
  const definition = (kind: string): LinkedDefinition => ({ kind: "linked", adapterId: "business-records", reference: kind, metric: "created-record-count", bindingVersion: "records-v1", semantics: "daily_total" });
  return { id: "business-records", async candidates(tenant) {
    if (tenant !== tenantId) throw new Error("wrong_workspace");
    return kinds.map(([kind, name]) => ({ id: analyticsCandidateId(tenantId, definition(kind)), label: `${name} · saved records`, description: `Saved ${name.toLowerCase()} grouped by their creation date. This counts records, not verified publication, delivery or payment.`, unit: "count", definition: definition(kind) }));
  }, async read(tenant, selected) {
    if (tenant !== tenantId || !kinds.some(([kind]) => kind === selected.reference) || selected.metric !== "created-record-count" || selected.bindingVersion !== "records-v1") throw new Error("unsupported_definition");
    const rows = await (records ||= readRecords(tenantId));
    if (!Array.isArray(rows) || rows.length > 50000 || rows.some(row => row.tenantId !== tenantId || row.businessId !== tenantId || row.ws !== tenantId)) throw new Error("unavailable_records");
    const byDate = new Map<string, number>(); let undated = 0;
    for (const row of rows.filter(row => row.kind === selected.reference)) {
      const instant = new Date(row.createdAt); if (!Number.isFinite(instant.getTime())) { undated++; continue; }
      const day = instant.toISOString().slice(0, 10); byDate.set(day, (byDate.get(day) || 0) + 1);
    }
    if (byDate.size > 1000) throw new Error("projection_capacity");
    const observedAt = new Date(now()).toISOString();
    return { points: [...byDate].sort(([left], [right]) => left.localeCompare(right)).map(([date, value]) => ({ date, value, provenance: "linked", recordedAt: observedAt })), observedAt, partial: undated > 0,
      detail: `Calculated from saved workspace records by creation date. No missing dates are filled with zero.${undated ? ` ${undated} record(s) have no usable creation date.` : ""}` };
  } };
}
export function createAnalyticsSourceProjectors(tenantId: string, options: AnalyticsProjectionOptions = {}) {
  // adapters is an explicit fixture/embedding replacement. Production additions
  // preserve stored-record sources and are created for the actual request actor.
  const adapters = [...(options.adapters || [defaultAdapter(tenantId, options)]), ...(options.additionalAdapters || [])].map(adapter => ({ id: adapter.id, candidates: adapter.candidates.bind(adapter), read: adapter.read.bind(adapter), requiresManagement: adapter.requiresManagement === true, ...(adapter.resolveCandidate ? { resolveCandidate: adapter.resolveCandidate.bind(adapter) } : {}), ...(adapter.prepareView ? { prepareView: adapter.prepareView.bind(adapter) } : {}) }));
  if (new Set(adapters.map(adapter => adapter.id)).size !== adapters.length || adapters.length > 20) throw new Error("invalid_analytics_adapters");
  let candidates: Promise<AnalyticsLinkedCandidate[]> | null = null;
  function checkedCandidate(adapterId: string, raw: unknown, expectedId?: string): AnalyticsLinkedCandidate {
    const parsed = candidate.parse(raw);
    if (parsed.definition.kind !== "linked" || parsed.definition.adapterId !== adapterId || parsed.id !== analyticsCandidateId(tenantId, parsed.definition) || expectedId !== undefined && parsed.id !== expectedId) throw new Error("invalid_analytics_binding");
    return parsed as AnalyticsLinkedCandidate;
  }
  const adapterCandidates = new Map<string, Promise<AnalyticsLinkedCandidate[]>>();
  function listAdapterCandidates(adapter: typeof adapters[number]) {
    const existing = adapterCandidates.get(adapter.id); if (existing) return existing;
    const pending = (async () => {
      const rows = await adapter.candidates(tenantId); if (!Array.isArray(rows) || rows.length > 200) throw new Error("invalid_analytics_candidates");
      const checked = rows.map(row => checkedCandidate(adapter.id, row));
      if (new Set(checked.map(row => row.id)).size !== checked.length) throw new Error("invalid_analytics_candidates");
      return checked;
    })(); adapterCandidates.set(adapter.id, pending); return pending;
  }
  async function listCandidates() {
    return candidates ||= (async () => {
      const result: AnalyticsLinkedCandidate[] = [];
      for (const adapter of adapters) result.push(...await listAdapterCandidates(adapter));
      // This is an internal bounded pool (at most twenty adapters of two
      // hundred candidates). Apply private final fences before sampling the
      // public picker so an unavailable source cannot crowd out another one.
      if (new Set(result.map(row => row.id)).size !== result.length || result.length > 4000) throw new Error("invalid_analytics_candidates"); return result;
    })();
  }
  const resolutions = new Map<string, Promise<AnalyticsLinkedCandidate | null>>();
  function resolveForAdapter(adapter: typeof adapters[number], candidateId: string): Promise<AnalyticsLinkedCandidate | null> {
    const key = JSON.stringify([adapter.id, candidateId]), existing = resolutions.get(key); if (existing) return existing;
    const result = (async () => {
      // A resolver's null is authoritative even if an older picker snapshot
      // contained the row. Sampled candidates cannot restore revoked access.
      const raw = adapter.resolveCandidate ? await adapter.resolveCandidate(tenantId, candidateId) : (await listAdapterCandidates(adapter)).find(row => row.id === candidateId) ?? null;
      return raw === null ? null : checkedCandidate(adapter.id, raw, candidateId);
    })(); resolutions.set(key, result); return result;
  }
  async function resolveCandidate(candidateId: string): Promise<AnalyticsLinkedCandidate | null> {
    if (!candidate.shape.id.safeParse(candidateId).success) return null;
    // HTTP carries only an opaque candidate ID. At most twenty configured
    // adapters can resolve it; no browser-supplied adapter/definition is used.
    for (const adapter of adapters) try { const selected = await resolveForAdapter(adapter, candidateId); if (selected) return selected; } catch { /* A failed adapter cannot authorize a link or hide another adapter. */ }
    return null;
  }
  return { listCandidates, resolveCandidate, async prepareView() {
    const failed = new Set<string>(), fences: Array<{ id: string; assertCurrent: (access?: AnalyticsViewAccess) => void }> = [];
    for (const adapter of adapters) if (adapter.prepareView) {
      try { const fence = await adapter.prepareView(); if (!fence || typeof fence.assertCurrent !== "function") throw new Error("invalid_view_fence"); fences.push({ id: adapter.id, assertCurrent: fence.assertCurrent.bind(fence) }); }
      catch { failed.add(adapter.id); }
    }
    return { applyCurrent<T extends { definition: z.infer<typeof AnalyticsSourceDefinition>; points: unknown[]; coverage: unknown }>(sources: T[], candidates: AnalyticsLinkedCandidate[], access: AnalyticsViewAccess) {
      // Call only after the route's final awaited authority check. No await may
      // separate these exact cache fences from response construction.
      for (const adapter of adapters) if (adapter.requiresManagement && access.canManage !== true) failed.add(adapter.id);
      for (const fence of fences) if (!failed.has(fence.id)) try { const result: unknown = fence.assertCurrent(access); if (result && typeof (result as { then?: unknown }).then === "function") { void Promise.resolve(result).catch(() => undefined); throw new Error("async_view_fence"); } } catch { failed.add(fence.id); }
      const eligible = candidates.filter(row => adapters.some(adapter => adapter.id === row.definition.adapterId) && !failed.has(row.definition.adapterId)), groups = adapters.map(adapter => eligible.filter(row => row.definition.adapterId === adapter.id)), sampled: AnalyticsLinkedCandidate[] = eligible.length <= ANALYTICS_CANDIDATE_PICKER_LIMIT ? [...eligible] : [];
      // Spread a crowded picker across available source families. Exact saved
      // link resolution remains independent of this presentation sample.
      for (let index = 0; sampled.length < Math.min(eligible.length, ANALYTICS_CANDIDATE_PICKER_LIMIT); index++) {
        for (const group of groups) if (group[index] && sampled.length < ANALYTICS_CANDIDATE_PICKER_LIMIT) sampled.push(group[index]!);
      }
      return { sources: sources.map(source => source.definition.kind === "linked" && failed.has(source.definition.adapterId) ? { ...source, points: [], coverage: { state: "unavailable", detail: "This private source changed or is unavailable. Refresh to check current access.", observedAt: null, partial: false } } : source), candidates: sampled,
        candidateCoverage: { limit: ANALYTICS_CANDIDATE_PICKER_LIMIT, shown: sampled.length, partial: eligible.length > sampled.length } };
    } };
  }, async project(sourcesInput: AnalyticsCustomSource[]) {
    const sources = structuredClone(sourcesInput);
    return Promise.all(sources.map(async source => {
      if (source.tenantId !== tenantId) throw new Error("wrong_workspace");
      if (source.definition.kind === "manual") return { ...source, coverage: { state: source.archived ? "archived" : "manual", detail: source.importRef ? "Reviewed browser records. Values are manually recorded, not a live provider feed." : "Manually recorded workspace values. No live provider feed.", observedAt: source.points.at(-1)?.recordedAt || null, partial: false } };
      if (source.archived) return { ...source, coverage: { state: "archived", detail: "This source is archived. Its link definition is retained.", observedAt: null, partial: false } };
      const definition = source.definition;
      const adapter = adapters.find(row => row.id === definition.adapterId);
      if (!adapter) return { ...source, points: [], coverage: { state: "unavailable", detail: "The saved link is unavailable or its connection changed. Review the source before relinking.", observedAt: null, partial: false } };
      try {
        const selected = await resolveForAdapter(adapter, analyticsCandidateId(tenantId, definition));
        if (!selected || selected.unit !== source.unit) return { ...source, points: [], coverage: { state: "unavailable", detail: "The saved link is unavailable or its connection changed. Review the source before relinking.", observedAt: null, partial: false } };
        const values = projection.parse(await adapter.read(tenantId, definition));
        if (new Set(values.points.map(point => point.date)).size !== values.points.length || values.points.some((point, index) => index > 0 && point.date <= values.points[index - 1].date)) throw new Error("invalid_analytics_points");
        return { ...source, points: values.points, coverage: { state: values.points.length ? "linked" : "empty", detail: values.detail, observedAt: values.observedAt, partial: values.partial } };
      } catch { return { ...source, points: [], coverage: { state: "unavailable", detail: "This stored data source could not be verified. No values were substituted.", observedAt: null, partial: false } }; }
    }));
  } };
}
