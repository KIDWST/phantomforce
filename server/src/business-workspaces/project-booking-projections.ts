/** Request-local Inbox preview; the encrypted project journal remains the only body owner. */
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { createProjectBookingStore, type ProjectBookingStoreOptions } from "./project-booking-storage.js";
import { createProjectBookingService } from "./project-booking-service.js";
import { ProjectActorSchema, projectHash, projectFail as fail } from "./project-booking-schema.js";
import type { OperationsInboxRequestActor, OperationsInboxEphemeralAdapter, OperationsInboxEphemeralSnapshot } from "./operations-inbox.js";
export function createProjectBookingProjections(options: { root?: string; encryption?: ProjectBookingStoreOptions["encryption"]; now?: () => number; loadCurrentSession?: typeof loadCurrentGmailMailboxSession } = {}) {
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession, root = options.root, encryption = options.encryption, now = options.now;
  const labels: Record<string, string> = { name: "Contact", email: "Email", phone: "Phone", projectType: "Project", dateStart: "First date", dateEnd: "Last date", timeStart: "Start time", timeEnd: "End time", location: "Location", budget: "Budget", brief: "Brief", deliverables: "Deliverables", reference: "References" };
  function inboxFactory(raw: OperationsInboxRequestActor): OperationsInboxEphemeralAdapter {
    const actor = Object.freeze(ProjectActorSchema.parse({ tenantId: raw?.tenantId, userId: raw?.userId, authSessionId: raw?.authSessionId })), current = async () => { const s = await load(actor.authSessionId), roles = s?.memberships?.filter(m => m.orgId === actor.tenantId) || [];
      if (!s || s.userId !== actor.userId || s.authSessionId !== actor.authSessionId || s.id !== "db:" + actor.authSessionId || roles.length !== 1 || !["owner", "admin"].includes(roles[0]!.role)) fail("PROJECT_BOOKING_AUTHORITY", 403); return true; };
    const service = createProjectBookingService({ store: createProjectBookingStore({ root, encryption, now, authorize: async target => !!target && JSON.stringify(target) === JSON.stringify(actor) && await current() }), now });
    const views = new WeakMap<object, object>();
    const read = async (): Promise<OperationsInboxEphemeralSnapshot> => { try { const data = await service.status(actor), value: OperationsInboxEphemeralSnapshot = { items: data.submissions.map(row => ({
      id: "inb_" + projectHash(["project-inbox-v1", actor.tenantId, row.id]).slice(0, 40), tenantId: actor.tenantId, source: "native-project-booking", sourceId: "project_" + projectHash([row.id, row.formDigest]), sourceLabel: "Project booking requests", kind: "inquiry",
      title: (row.summary.projectType || "Project request").slice(0, 300), author: (row.summary.name || "Visitor").slice(0, 300),
      body: ["Project booking request. Open Bookings to review the full brief and original questions.", "", ...Object.entries(row.summary).filter(([, v]) => !!v).map(([k, v]) => `${labels[k] || k}: ${v.slice(0, 700)}`)].join("\n"),
      url: null, status: ({ new: "new", reviewing: "open", qualified: "waiting", booked: "open", closed: "resolved" } as const)[row.stage], priority: "normal", categoryId: "inquiries", assignee: "", notes: "", version: row.revision,
      occurredAt: row.createdAt, createdAt: row.createdAt, updatedAt: row.updatedAt, origin: "source", readOnlySource: true, lastObservedAt: null, expiresAt: null,
    })), sources: [{ id: "native-project-booking", label: "Project booking requests", available: true, connectionState: data.published.enabled ? "connected" : "paused", analyticsState: "not_applicable", inboxState: data.counts.nextOffset === null ? "ready" : "partial",
      detail: `Showing ${data.counts.returnedSubmissions} newest of ${data.counts.totalSubmissions} project requests. Full briefs and manual project stages remain in Bookings.`, lastSyncedAt: data.submissions[0]?.createdAt || null }] };
      views.set(value, data); return value;
    } catch { return { items: [], sources: [{ id: "native-project-booking", label: "Project booking requests", available: false, connectionState: "unavailable", analyticsState: "not_applicable", inboxState: "error", detail: "Project briefs could not be verified. Other Inbox sources remain available.", lastSyncedAt: null }] }; } };
    return { requiresManagement: true, read, sync: read, triage: async () => null, async prepareView(value) { const original = views.get(value);
      if (!original) { if (value.items.length || value.sources.some(s => s.available)) fail("PROJECT_BOOKING_AUTHORITY", 403); return { assertCurrent() {} }; }
      const fence = await service.prepareViewFence(original); await current(); return { assertCurrent(access) { if (access && !access.canManage) fail("PROJECT_BOOKING_AUTHORITY", 403); fence.assertCurrent(); } };
    } };
  }
  return { inboxFactory };
}
