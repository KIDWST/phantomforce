/** Read-only counts for current authorized published custom-object lineages.
 * No field values, provider calls, arbitrary formulas or source-row identities. */
import type { AnalyticsSourceAdapter, AnalyticsLinkedCandidate, AnalyticsViewAccess } from "./analytics-source-projections.js";
import { analyticsCandidateId } from "./analytics-source-projections.js";
import { readCustomRecordAnalyticsSnapshot, type CustomRecordAnalyticsSnapshot, type CustomRecordAnalyticsType,
  type CustomRecordStoreOptions } from "./custom-records-store.js";

type Actor = { tenantId: string; userId: string; authSessionId: string };
type Options = Pick<CustomRecordStoreOptions, "root" | "now" | "authorize">;
const adapterId = "custom-records", prefix = "custom-record-counts-v1:";
const metrics = ["active-record-count", "archived-record-count", "created-record-count"] as const;
type Metric = typeof metrics[number];
const labels: Record<Metric, string> = { "active-record-count": "Active saved records", "archived-record-count": "Archived saved records", "created-record-count": "Saved records created" };

export function createCustomRecordAnalyticsAdapter(input: Actor, options: Options): AnalyticsSourceAdapter {
  const actor = Object.freeze({ ...input }), root = options.root, now = options.now, authorize = options.authorize;
  if (!actor.tenantId || !actor.userId || !actor.authSessionId || typeof authorize !== "function") throw Error("Invalid custom record analytics authority");
  const authorization: Options["authorize"] = async (object, action) => {
    const result = await authorize(object, action);
    if (result.actorId !== actor.userId || result.sessionId !== actor.authSessionId) throw Error("Custom record analytics authority changed");
    return result;
  };
  let pending: Promise<CustomRecordAnalyticsSnapshot> | null = null;
  const snapshot = () => pending ||= readCustomRecordAnalyticsSnapshot(actor.tenantId, { root, now, authorize: authorization });
  const definition = (type: CustomRecordAnalyticsType, metric: Metric) => ({ kind: "linked" as const, adapterId, reference: type.reference,
    metric, bindingVersion: prefix + type.definitionDigest, semantics: metric === "created-record-count" ? "daily_total" as const : "snapshot" as const });
  const candidate = (type: CustomRecordAnalyticsType, metric: Metric): AnalyticsLinkedCandidate => {
    const selected = definition(type, metric);
    return { id: analyticsCandidateId(actor.tenantId, selected), label: `${type.label} · ${labels[metric]}`.slice(0, 180), unit: "count",
      description: metric === "created-record-count" ? "All retained saved records by their actual UTC creation date, including archived records. Missing dates remain gaps." : "Current saved-record count observed now, labeled by its UTC observation date. A snapshot is not historical activity and must not be summed across dates.", definition: selected };
  };
  function scope(tenant: string) { if (tenant !== actor.tenantId) throw Error("Wrong custom record analytics workspace"); }
  return { id: adapterId,
    async candidates(tenant) {
      scope(tenant); let view: CustomRecordAnalyticsSnapshot; try { view = await snapshot(); } catch { return []; }
      return view.types.flatMap(type => metrics.map(metric => candidate(type, metric)));
    },
    async resolveCandidate(tenant, id) {
      scope(tenant); if (!/^acand_[a-f0-9]{40}$/u.test(id)) return null;
      let view: CustomRecordAnalyticsSnapshot; try { view = await snapshot(); } catch { return null; }
      for (const type of view.types) for (const metric of metrics) { const value = candidate(type, metric); if (value.id === id) return value; }
      return null;
    },
    async read(tenant, selected) {
      scope(tenant);
      const view = await snapshot(), type = view.types.find(type => type.reference === selected.reference), metric = selected.metric as Metric;
      if (!type || !metrics.includes(metric)) throw Error("Custom record analytics link changed");
      const expected = definition(type, metric);
      if (Object.keys(selected).length !== Object.keys(expected).length || Object.entries(expected).some(([key, value]) => selected[key as keyof typeof expected] !== value)) throw Error("Custom record analytics link changed");
      if (metric === "created-record-count" && type.created.length > 1000) throw Error("Custom record analytics date capacity reached");
      const points = metric === "created-record-count" ? type.created.map(row => ({ ...row, provenance: "linked" as const, recordedAt: view.observedAt }))
        : [{ date: view.observedAt.slice(0, 10), value: metric === "active-record-count" ? type.active : type.archived, provenance: "linked" as const, recordedAt: view.observedAt }];
      return { points, observedAt: view.observedAt, partial: false,
        detail: metric === "created-record-count" ? "Calculated from all retained records, including archived records, by actual UTC creation date. Missing dates are unavailable; no dates are filled with zero. Counts do not establish delivery, payment or a provider feed."
          : "Current saved-record snapshot labeled by its UTC observation date, not a history of active or archived state. Snapshot values must not be summed across dates." };
    },
    async prepareView() {
      const view = await snapshot(); await view.refreshAuthority();
      return { assertCurrent(access?: AnalyticsViewAccess) { if (!access) throw Error("Current custom record analytics authority required"); view.assertCurrent(access); } };
    },
  };
}
