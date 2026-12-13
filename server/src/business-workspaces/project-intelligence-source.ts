/** Canonical project evidence for analysis and quotes. HTTP answers and cloned
 * objects can never mint a source capability. No provider operation occurs. */
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { createProjectBookingStore, type ProjectBookingStoreOptions } from "./project-booking-storage.js";
import { createProjectBookingService } from "./project-booking-service.js";
import { ProjectActorSchema, ProjectOpaque, projectContentHash, projectFail, type ProjectBookingActor } from "./project-booking-schema.js";

export type ProjectIntelligenceSourceView = Readonly<{
  source: Readonly<{ submissionId: string; revision: number; formVersion: number; formDigest: string; contentHash: string }>;
  brief: Readonly<{ title: string; fields: readonly Readonly<{ id: string; label: string; type: string; value: string | number | boolean | string[] }>[] }>;
}>;
export type ProjectIntelligenceSourceOptions = {
  root?: string; encryption?: ProjectBookingStoreOptions["encryption"]; now?: () => number;
  authorize: (actor: ProjectBookingActor) => boolean | Promise<boolean>;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
};
type Service = ReturnType<typeof createProjectBookingService>;
type PrivateView = Awaited<ReturnType<Service["detail"]>>;
type SourceRecord = {
  actor: ProjectBookingActor; service: Service; value: PrivateView;
  authorize: () => Promise<void>; prepared: { assertCurrent(): void } | null;
};
const issued = new WeakMap<object, SourceRecord>();
function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function content(value: PrivateView) {
  const row = value.submission;
  return projectContentHash(row.formSnapshot, row.answers, row.attribution, row.sportsCoverage);
}
function owned(value: unknown): SourceRecord {
  const record = value && typeof value === "object" ? issued.get(value) : undefined;
  if (!record) projectFail("PROJECT_BOOKING_SOURCE_AUTHORITY", 403);
  return record;
}
export function createProjectIntelligenceSource(options: ProjectIntelligenceSourceOptions) {
  if (typeof options.authorize !== "function") projectFail("PROJECT_BOOKING_SOURCE_AUTHORITY", 403);
  const load = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  async function fresh(actor: ProjectBookingActor) {
    const current = await load(actor.authSessionId), roles = current?.memberships?.filter(m => m.orgId === actor.tenantId) || [];
    if (!current || current.id !== "db:" + actor.authSessionId || current.userId !== actor.userId || current.authSessionId !== actor.authSessionId
      || roles.length !== 1 || !["owner", "admin"].includes(roles[0]!.role) || await options.authorize(actor) !== true) projectFail("PROJECT_BOOKING_SOURCE_AUTHORITY", 403);
  }
  async function read(rawActor: ProjectBookingActor, rawId: string): Promise<ProjectIntelligenceSourceView> {
    const actor = Object.freeze(ProjectActorSchema.parse(structuredClone(rawActor))), id = ProjectOpaque.parse(rawId);
    const authorize = () => fresh(actor); await authorize();
    const service = createProjectBookingService({ now: options.now, store: createProjectBookingStore({ root: options.root, encryption: options.encryption, now: options.now,
      authorize: async target => { if (!target || target.tenantId !== actor.tenantId || target.userId !== actor.userId || target.authSessionId !== actor.authSessionId) return false; await authorize(); return true; } }) });
    const value = await service.detail(actor, id); await authorize();
    const row = value.submission;
    const view = freeze({ source: { submissionId: row.id, revision: row.revision, formVersion: row.formVersion, formDigest: row.formDigest, contentHash: content(value) },
      brief: { title: row.formSnapshot.title, fields: row.formSnapshot.fields.filter(field => field.visible).map(field => ({ id: field.id, label: field.label, type: field.type,
        value: Object.hasOwn(row.answers, field.id) ? structuredClone(row.answers[field.id]!) : "" })) } });
    issued.set(view, { actor, service, value, authorize, prepared: null }); return view;
  }
  async function assertCurrent(view: ProjectIntelligenceSourceView): Promise<void> {
    const record = owned(view); record.prepared = null; await record.authorize();
    const value = await record.service.detail(record.actor, view.source.submissionId);
    if (value.submission.formVersion !== view.source.formVersion || value.submission.formDigest !== view.source.formDigest || content(value) !== view.source.contentHash) projectFail("PROJECT_BOOKING_SOURCE_CHANGED", 409);
    await record.authorize(); record.value = value;
  }
  async function prepareViewFence(view: ProjectIntelligenceSourceView) {
    await assertCurrent(view); const record = owned(view), fence = await record.service.prepareViewFence(record.value);
    await record.authorize(); fence.assertCurrent(); record.prepared = fence;
    return { assertCurrent() { if (owned(view).prepared !== fence) projectFail("PROJECT_BOOKING_SOURCE_CHANGED", 409); fence.assertCurrent(); } };
  }
  return { read, assertCurrent, prepareViewFence };
}

/** Synchronous bridge used only after the actual source reader prepared its
 * fence. A caller-supplied digest or serialized view supplies no authority. */
export function assertPreparedProjectPricingSource(proof: unknown, expected: { tenantId: string; submissionId: string; formId: string; formVersion: number; formDigest: string; sourceDigest: string }) {
  const record = owned(proof), view = proof as ProjectIntelligenceSourceView, row = record.value.submission;
  if (record.actor.tenantId !== expected.tenantId || view.source.submissionId !== expected.submissionId || row.formSnapshot.formId !== expected.formId
    || view.source.formVersion !== expected.formVersion || view.source.formDigest !== expected.formDigest || view.source.contentHash !== expected.sourceDigest || !record.prepared) projectFail("PROJECT_BOOKING_SOURCE_AUTHORITY", 403);
  record.prepared.assertCurrent();
}
