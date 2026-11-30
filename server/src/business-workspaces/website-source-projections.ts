/** Request-local links to accepted first-party browser signals. Generic chart
 * storage retains only immutable installation references and fixed semantics. */
import { z } from "zod";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { analyticsCandidateId, type AnalyticsLinkedCandidate, type AnalyticsSourceAdapter } from "./analytics-source-projections.js";
import { businessError, RETIRED_OCCASIONALLY_ODD_TENANT_ID, validBusinessTenant } from "./business-scope.js";
import type { OperationsInboxRequestActor } from "./operations-inbox.js";
import { prepareWebsiteSourceViewFence, readWebsiteSourceAggregates } from "./website-source-store.js";

export type WorkspaceWebsiteAnalyticsOptions = {
  root?: string; gateRoot?: string; intakeRoot?: string; now?: () => number;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  /** Explicit trusted fixture configuration only; production stays HTTPS. */
  allowLoopbackOrigins?: boolean;
};
const adapterId = "workspace-website-signals", bindingVersion = "workspace-website-signals-v1";
const metrics = ["page_view", "contact_open"] as const;
type Metric = typeof metrics[number];
const labels: Record<Metric, string> = { page_view: "Page-view signals", contact_open: "Contact-open signals" };
const actorSchema = z.object({
  tenantId: z.string().refine(value => validBusinessTenant(value) && value !== RETIRED_OCCASIONALLY_ODD_TENANT_ID),
  userId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u),
}).strict();
const definitionSchema = z.object({
  kind: z.literal("linked"), adapterId: z.literal(adapterId), reference: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  metric: z.enum(metrics), bindingVersion: z.literal(bindingVersion), semantics: z.literal("daily_total"),
}).strict();
function unavailable(): never {
  throw businessError("ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE", "This website installation is unavailable. No values were substituted.", 503);
}
export function createWorkspaceWebsiteAnalytics(options: WorkspaceWebsiteAnalyticsOptions = {}) {
  const root = options.root, gateRoot = options.gateRoot, intakeRoot = options.intakeRoot, now = options.now || Date.now;
  const allowLoopbackOrigins = options.allowLoopbackOrigins === true;
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  function analyticsAdaptersFactory(raw: OperationsInboxRequestActor): AnalyticsSourceAdapter[] {
    const parsed = actorSchema.safeParse(raw); if (!parsed.success) unavailable();
    const actor = Object.freeze(parsed.data);
    async function current(action: "read" | "manage" = "read"): Promise<true> {
      let session; try { session = await load(actor.authSessionId); } catch { unavailable(); }
      const rows = session?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
      if (!session || session.id !== "db:" + actor.authSessionId || session.authSessionId !== actor.authSessionId || session.userId !== actor.userId
        || rows.length !== 1 || !["owner", "admin", "member", "client"].includes(rows[0].role)
        || action === "manage" && !["owner", "admin"].includes(rows[0].role)) {
        throw businessError("ANALYTICS_SOURCE_AUTHORITY", "Current workspace membership is required for website signals.", 403);
      }
      return true;
    }
    let pending: ReturnType<typeof readWebsiteSourceAggregates> | null = null;
    const snapshot = () => pending ||= (async () => {
      await current();
      const value = await readWebsiteSourceAggregates(actor.tenantId, { root, gateRoot, intakeRoot, now, actorId: actor.userId, authorize: current, allowLoopbackOrigins });
      await current();
      return value;
    })();
    const definition = (reference: string, metric: Metric) => ({ kind: "linked" as const, adapterId, reference, metric, bindingVersion, semantics: "daily_total" as const });
    async function candidatesFor(tenant: string): Promise<AnalyticsLinkedCandidate[]> {
      if (tenant !== actor.tenantId) return [];
      const value = await snapshot();
      return value.installations.flatMap(installation => metrics.map(metric => {
        const selected = definition(installation.installationId, metric);
        return { id: analyticsCandidateId(tenant, selected), label: "Website · " + installation.label + " · " + labels[metric], unit: "count",
          description: "Accepted browser-reported signals by UTC date. Partial measurement; missing dates are unavailable. Not unique visitors, verified inquiries, bookings or conversions.",
          definition: selected } satisfies AnalyticsLinkedCandidate;
      }));
    }
    return [{
      id: adapterId, requiresManagement: false,
      async candidates(tenant) { try { return await candidatesFor(tenant); } catch { return []; } },
      async resolveCandidate(tenant, candidateId) {
        if (tenant !== actor.tenantId || !/^acand_[a-f0-9]{40}$/u.test(candidateId)) return null;
        try { return (await candidatesFor(tenant)).find(row => row.id === candidateId) || null; } catch { return null; }
      },
      async read(tenant, rawDefinition) {
        const selected = definitionSchema.safeParse(rawDefinition);
        if (tenant !== actor.tenantId || !selected.success) unavailable();
        const captured = selected.data, value = await snapshot();
        const installation = value.installations.find(row => row.installationId === captured.reference);
        if (!installation) unavailable();
        const points = installation.days.map(day => ({ date: day.date, value: day[captured.metric], provenance: "linked" as const, recordedAt: day.lastReceivedAt }));
        await current();
        return { points, observedAt: value.observedAt, partial: true,
          detail: "Accepted browser-reported " + labels[captured.metric].toLowerCase() + " for this exact installation from " + value.window.startDate + " through " + value.window.endDate
            + " (UTC; today is partial). " + (installation.enabled ? "Collection is enabled. " : "Collection is paused; saved signals remain available for this installation. ")
            + "Missing dates are unavailable, never zero-filled. " + (installation.coverage.atCapacity ? "A bounded collection limit was reached; some signals may be absent. " : "")
            + "These are not unique visitors, verified inquiries, bookings, revenue or conversions." };
      },
      async prepareView() {
        const actual = await snapshot();
        const fence = await prepareWebsiteSourceViewFence(actual);
        await current();
        return fence;
      },
    }];
  }
  return { analyticsAdaptersFactory };
}
