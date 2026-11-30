/** Current-actor links to first-party browser signal counts only. This adapter
 * cannot fetch a URL, accept a visitor identifier or turn events into bookings. */
import { z } from "zod";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { CHICAGOSHOTS_WEBSITE_SIGNALS, readChicagoShotsWebsiteSeries, type ChicagoShotsWebsiteSeries, type ChicagoShotsWebsiteSignal } from "../phantom-ai/chicagoshots-website-metrics.js";
import { analyticsCandidateId, type AnalyticsLinkedCandidate, type AnalyticsSourceAdapter } from "./analytics-source-projections.js";
import type { OperationsInboxRequestActor } from "./operations-inbox.js";
import { businessError } from "./business-scope.js";

export type ChicagoShotsWebsiteAnalyticsOptions = { file?: string; now?: () => number; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  readSeries?: typeof readChicagoShotsWebsiteSeries };
const tenantId = "client-chicagoshots", adapterId = "chicagoshots-website", reference = "first-party-browser-events", bindingVersion = "chicagoshots-browser-events-v1";
const labels: Record<ChicagoShotsWebsiteSignal, string> = { page_view: "Page-view signals", cta_click: "CTA-click signals", inquiry_start: "Inquiry-start signals", inquiry_submit: "Browser submission signals" };
const actorSchema = z.object({ tenantId: z.string(), userId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), authSessionId: z.string().regex(/^[\x21-\x7e]{16,180}$/u) }).strict(),
  count = z.number().int().nonnegative().max(50_000), stamp = z.string().datetime(), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value);
const seriesSchema = z.object({ tenantId: z.literal(tenantId), observedAt: stamp, window: z.object({ startDate: day, endDate: day, timeZone: z.literal("UTC") }).strict(),
  coverage: z.object({ partial: z.literal(true), eventLimit: z.literal(50_000), atCapacity: z.boolean(), lastEventAt: stamp.nullable(), missingDays: z.literal("unavailable") }).strict(),
  days: z.array(z.object({ date: day, counts: z.object({ page_view: count, cta_click: count, inquiry_start: count, inquiry_submit: count }).strict(), recordedAt: stamp }).strict()).max(30) }).strict();
function unavailable(): never { throw businessError("ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE", "Recorded ChicagoShots website signals could not be verified. Missing data remains unavailable.", 503); }
export function createChicagoShotsWebsiteAnalytics(options: ChicagoShotsWebsiteAnalyticsOptions = {}) {
  const file = options.file, now = options.now || Date.now, load = options.loadCurrentSession || loadCurrentGmailMailboxSession, read = options.readSeries || readChicagoShotsWebsiteSeries;
  function analyticsAdaptersFactory(raw: OperationsInboxRequestActor): AnalyticsSourceAdapter[] {
    const checked = actorSchema.safeParse(raw); if (!checked.success) unavailable(); const actor = Object.freeze(checked.data); if (actor.tenantId !== tenantId) return [];
    async function current() {
      let session; try { session = await load(actor.authSessionId); } catch { return unavailable(); }
      const members = session?.memberships?.filter(row => row.orgId === tenantId) || [];
      if (!session || session.id !== "db:" + actor.authSessionId || session.authSessionId !== actor.authSessionId || session.userId !== actor.userId || members.length !== 1
        || !["owner", "admin", "member", "client"].includes(members[0].role)) throw businessError("ANALYTICS_SOURCE_AUTHORITY", "Current ChicagoShots workspace membership is required.", 403);
    }
    let inFlight: Promise<ChicagoShotsWebsiteSeries> | null = null;
    async function series() {
      await current();
      if (!inFlight) {
        const capturedAt = now(); if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0 || !Number.isFinite(new Date(capturedAt).getTime())) unavailable();
        const pending = (async () => { let value; try { value = seriesSchema.parse(await read(file, new Date(capturedAt))); } catch { return unavailable(); }
          const start = Date.parse(value.window.startDate + "T00:00:00Z"), end = Date.parse(value.window.endDate + "T00:00:00Z");
          if (end < start || end - start !== 29 * 86400_000 || value.window.endDate !== new Date(capturedAt).toISOString().slice(0, 10) || value.observedAt !== new Date(capturedAt).toISOString()
            || value.days.some((row, index) => row.date < value.window.startDate || row.date > value.window.endDate || row.recordedAt.slice(0, 10) !== row.date || Date.parse(row.recordedAt) > capturedAt || index > 0 && row.date <= value.days[index - 1]!.date)
            || value.days.reduce((total, row) => total + Object.values(row.counts).reduce((sum, count) => sum + count, 0), 0) > 50_000
            || value.coverage.lastEventAt !== null && Date.parse(value.coverage.lastEventAt) > capturedAt
            || value.days.some(row => value.coverage.lastEventAt === null || Date.parse(row.recordedAt) > Date.parse(value.coverage.lastEventAt))) unavailable();
          await current(); return value; })();
        inFlight = pending; void pending.finally(() => { if (inFlight === pending) inFlight = null; }).catch(() => undefined);
      }
      return inFlight;
    }
    const definition = (metric: ChicagoShotsWebsiteSignal) => ({ kind: "linked" as const, adapterId, reference, metric, bindingVersion, semantics: "daily_total" as const });
    return [{ id: adapterId, async candidates(selectedTenant) {
      if (selectedTenant !== tenantId) return []; try { await current(); } catch { return []; }
      return CHICAGOSHOTS_WEBSITE_SIGNALS.map(metric => { const selected = definition(metric); return { id: analyticsCandidateId(tenantId, selected), label: "ChicagoShots website · " + labels[metric],
        description: "Recorded first-party browser signals by UTC date. Partial measurement; missing dates remain unavailable. Submission signals are not confirmed bookings or saved inquiries.", unit: "count", definition: selected } satisfies AnalyticsLinkedCandidate; });
    }, async read(selectedTenant, input) {
      // Capture the definition before any authority/storage await. A saved link
      // cannot be relabeled in flight or select a file/URL/other workspace.
      const parsed = z.object({ kind: z.literal("linked"), adapterId: z.literal(adapterId), reference: z.literal(reference), metric: z.enum(CHICAGOSHOTS_WEBSITE_SIGNALS), bindingVersion: z.literal(bindingVersion), semantics: z.literal("daily_total") }).strict().safeParse(input);
      if (selectedTenant !== tenantId || !parsed.success) unavailable(); const metric = parsed.data.metric, value = await series();
      const points = value.days.map(row => ({ date: row.date, value: row.counts[metric], provenance: "linked" as const, recordedAt: row.recordedAt })); await current();
      return { points, observedAt: value.observedAt, partial: true, detail: `Recorded browser-reported ${labels[metric].toLowerCase()} from ${value.window.startDate} through ${value.window.endDate} (UTC; today is partial). Missing dates are unavailable, never zero-filled. ${value.coverage.atCapacity ? "The 50,000-event storage cap is reached; earlier signals may be absent. " : "Instrumentation start and complete coverage are not established. "}Last recorded signal: ${value.coverage.lastEventAt || "none"}. These signals do not verify buyers, revenue, bookings, durable inquiries or cross-device unique people.` };
    } }];
  }
  return { analyticsAdaptersFactory };
}
