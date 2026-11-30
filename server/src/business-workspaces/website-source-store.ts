/** Durable workspace website installations and browser-reported aggregates.
 * No network fetches, visitor identifiers, provider copies or ownership claims. */
import { randomBytes, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { mkdir, opendir } from "node:fs/promises";
import { z } from "zod";
import { assertDefinitionDirectory, definitionFileSignature } from "../customization/definition-gate.js";
import { getWorkspaceIntake, workspaceIntakeDocumentPath } from "./workspace-intake-store.js";
import { WEBSITE_SOURCE_LIMITS, WebsiteSourceCreateInput, WebsiteSourcePatchInput, WebsiteSourceVersionInput, WebsiteSourceEventInput,
  type WebsiteSourceAggregate, type WebsiteSourceContact, type WebsiteSourceCoverage, type WebsiteSourceDocument, type WebsiteSourceInstallation, type WebsiteSourceList, type WebsiteSourceRow, type PublicWebsiteInstallation, type WebsiteSourceEventReceipt } from "./website-source-schema.js";
import { assertWebsiteSourceArtifacts, assertWebsiteSourceDirectorySync, assertWebsiteSourceTransition, inspectWebsiteSourceStoredScope, readWebsiteSourceDocument, validateWebsiteSourceDocument, websiteConfiguration, websiteSourceDocumentPath,
  websiteSourceFailure as fail, websiteSourceHash as hash, withWorkspaceDefinitionGate, writeWebsiteSourceDocument, type WebsiteSourceHead } from "./website-source-storage.js";
export * from "./website-source-schema.js";
export { websiteSourceDocumentPath, WebsiteSourceError } from "./website-source-storage.js";

export type WebsiteSourceStoreOptions = { root?: string; gateRoot?: string; intakeRoot?: string; now?: () => number; actorId: string; authorize: (action: "read" | "manage") => true | Promise<true>; allowLoopbackOrigins?: boolean };
export type WebsiteSourcePublicOptions = Pick<WebsiteSourceStoreOptions, "root" | "gateRoot" | "intakeRoot" | "now" | "allowLoopbackOrigins"> & { origin: string; beforeCommit?: () => void | Promise<void> };
type Scope = { tenantId: string; root: string; gateRoot: string; path: string; intakeRoot?: string; now: () => number; allowLoopbackOrigins: boolean };
type PrivateScope = Scope & { actorId: string; authorize: (action: "read" | "manage") => Promise<void> };
type Intake = { formId: string; enabled: boolean } | null;
type IntakeWitness = { path: string; signature: string | null };
type Frame = { scope: Scope; head: WebsiteSourceHead; configuration: string; configurationRevision: number; authorize?: () => Promise<void>; requiresManagement: boolean; publicId?: string; origin?: string; intake?: IntakeWitness; issuedAt: number; expiresAt: number };
const issued = new WeakMap<object, Frame>();
const opaque = () => randomBytes(32).toString("base64url");
function checked<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const result = schema.safeParse(structuredClone(value)); if (!result.success) return fail("WEBSITE_SOURCE_INPUT", 400); return result.data; }
function clock(scope: Scope) { const at = scope.now(); if (!Number.isSafeInteger(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) return fail("WEBSITE_SOURCE_CLOCK"); return at; }
function scope(tenantId: string, options: Pick<WebsiteSourcePublicOptions, "root" | "gateRoot" | "intakeRoot" | "now" | "allowLoopbackOrigins">): Scope {
  const path = websiteSourceDocumentPath(tenantId, options.root), root = dirname(path); return { tenantId, path, root, gateRoot: resolve(options.gateRoot || root), intakeRoot: options.intakeRoot, now: options.now || Date.now, allowLoopbackOrigins: options.allowLoopbackOrigins === true };
}
function privateScope(tenantId: string, options: WebsiteSourceStoreOptions): PrivateScope {
  const who = options.actorId, authorize = options.authorize; if (typeof who !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(who) || typeof authorize !== "function") return fail("WEBSITE_SOURCE_AUTHORITY", 403);
  return { ...scope(tenantId, options), actorId: who, async authorize(action) { if (await authorize(action) !== true) return fail("WEBSITE_SOURCE_AUTHORITY", 403); } };
}
export function canonicalWebsiteSourceOrigin(value: unknown, allowLoopbackOrigins = false): string {
  if (typeof value !== "string" || value.length > 2048 || value !== value.trim() || !/^https?:\/\//iu.test(value) || /[\u0000-\u0020\u007f\\?#]/u.test(value)) return fail("WEBSITE_SOURCE_ORIGIN", 403);
  let url: URL; try { url = new URL(value); } catch { return fail("WEBSITE_SOURCE_ORIGIN", 403); }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.protocol !== "https:" && !(allowLoopbackOrigins && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return fail("WEBSITE_SOURCE_ORIGIN", 403);
  return url.origin;
}
function initial(ctx: Scope): WebsiteSourceDocument { return { schemaVersion: 1, tenantId: ctx.tenantId, revision: 0, configurationRevision: 0, updatedAt: null, installations: [], receipts: [], createReceipts: [] }; }
function dateWindow(at: number) { const endDate = new Date(at).toISOString().slice(0, 10), startDate = new Date(Date.parse(endDate + "T00:00:00.000Z") - (WEBSITE_SOURCE_LIMITS.days - 1) * 86400000).toISOString().slice(0, 10); return { startDate, endDate, timeZone: "UTC" as const }; }
function prune(doc: WebsiteSourceDocument, at: number) {
  const window = dateWindow(at), beforeDays = doc.installations.reduce((sum, row) => sum + row.days.length, 0), beforeReceipts = doc.receipts.length;
  for (const row of doc.installations) row.days = row.days.filter(day => day.date >= window.startDate);
  doc.receipts = doc.receipts.filter(row => Date.parse(row.expiresAt) > at);
  return { expiredDays: beforeDays - doc.installations.reduce((sum, row) => sum + row.days.length, 0), expiredReceipts: beforeReceipts - doc.receipts.length };
}
async function read(ctx: Scope) {
  assertWebsiteSourceArtifacts(ctx.path); const result = await readWebsiteSourceDocument(ctx.path, ctx.tenantId), document = result.document || initial(ctx);
  const at = clock(ctx);
  if (document.updatedAt !== null && Date.parse(document.updatedAt) > at || document.installations.some(row => [row.createdAt, row.updatedAt, row.lastReceivedAt, row.currentPublicLastReceivedAt, row.removedAt].some(value => value !== null && Date.parse(value) > at)) || document.receipts.some(row => Date.parse(row.receivedAt) > at)) return fail("WEBSITE_SOURCE_CLOCK");
  for (const row of document.installations) { let origin: string; try { origin = canonicalWebsiteSourceOrigin(row.origin, ctx.allowLoopbackOrigins); } catch { return fail(); } if (origin !== row.origin) return fail(); }
  assertWebsiteSourceArtifacts(ctx.path); return { document, head: result.head };
}
function rowById(doc: WebsiteSourceDocument, id: string) { const row = doc.installations.find(row => row.id === id && row.removedAt === null); if (!row) return fail("WEBSITE_SOURCE_NOT_FOUND", 404); return row; }
function publicRow(doc: WebsiteSourceDocument, publicId: string, origin: string) { const row = doc.installations.find(row => row.publicId === publicId && row.removedAt === null && row.enabled); if (!row) return fail("WEBSITE_SOURCE_NOT_FOUND", 404); if (row.origin !== origin) return fail("WEBSITE_SOURCE_ORIGIN", 403); return row; }
function expect(row: WebsiteSourceRow, version: number) { if (row.version !== version) return fail("WEBSITE_SOURCE_CONFLICT", 409); }
function increment(value: number) { if (value >= Number.MAX_SAFE_INTEGER) return fail("WEBSITE_SOURCE_CAPACITY", 429); return value + 1; }
function coverage(doc: WebsiteSourceDocument, row: WebsiteSourceRow, at: number): WebsiteSourceCoverage { return { partial: true, verification: "browser_reported", missingDays: "unavailable", dedupWindowMs: WEBSITE_SOURCE_LIMITS.dedupWindowMs, atCapacity: doc.receipts.filter(receipt => Date.parse(receipt.expiresAt) > at).length >= WEBSITE_SOURCE_LIMITS.dedupReceipts, lastReceivedAt: row.lastReceivedAt }; }
async function intake(ctx: Scope, authorize?: () => Promise<void>): Promise<{ value: Intake; witness: IntakeWitness }> {
  const path = workspaceIntakeDocumentPath(ctx.tenantId, ctx.intakeRoot), before = definitionFileSignature(path), form = await getWorkspaceIntake(ctx.tenantId, { root: ctx.intakeRoot, now: ctx.now, authorize: async () => { if (authorize) await authorize(); return true; } }), after = definitionFileSignature(path);
  if (before !== after) return fail("WEBSITE_SOURCE_CONFLICT", 409); return { value: form ? { formId: form.formId, enabled: form.enabled } : null, witness: { path, signature: after } };
}
function assertIntake(witness?: IntakeWitness) { if (witness && definitionFileSignature(witness.path) !== witness.signature) return fail("WEBSITE_SOURCE_CONFLICT", 409); }
function contact(row: WebsiteSourceRow, form: Intake): WebsiteSourceContact {
  if (!row.contact.enabled || row.contact.formId === null || form === null || row.contact.formId !== form.formId) return { enabled: row.contact.enabled, formId: row.contact.formId, url: null, available: false, state: "not_configured" };
  if (!form.enabled) return { enabled: true, formId: row.contact.formId, url: null, available: false, state: "paused" };
  return { enabled: true, formId: form.formId, url: null, available: true, state: "available" };
}
function actualContact(ctx: Scope, row: WebsiteSourceRow, form: Intake): WebsiteSourceContact { const value = contact(row, form); if (value.available) value.url = "https://app.phantomforce.online/app/intake.html?workspace=" + encodeURIComponent(ctx.tenantId) + "&form=" + encodeURIComponent(value.formId!); return value; }
function installation(ctx: Scope, doc: WebsiteSourceDocument, row: WebsiteSourceRow, form: Intake, at: number): WebsiteSourceInstallation { const { days: _, removedAt: _removed, contact: _contact, ...data } = structuredClone(row); return { ...data, state: !row.enabled ? "paused" : row.currentPublicLastReceivedAt === null ? "waiting" : "receiving", contact: actualContact(ctx, row, form), coverage: coverage(doc, row, at) }; }
function issue<T extends object>(value: T, ctx: Scope, doc: WebsiteSourceDocument, head: WebsiteSourceHead, input: Partial<Pick<Frame, "authorize" | "requiresManagement" | "publicId" | "origin" | "intake">> = {}) {
  const at = clock(ctx), nextMidnight = Date.parse(new Date(at).toISOString().slice(0, 10) + "T00:00:00.000Z") + 86400000;
  issued.set(value, { scope: ctx, head, configuration: websiteConfiguration(doc), configurationRevision: doc.configurationRevision, requiresManagement: false, ...input, issuedAt: at, expiresAt: Math.min(at + 60000, nextMidnight) }); return value;
}
/** Only actual issued DTOs can mint a fence. Event-only appends by this typed
 * store preserve the immutable as-of view; arbitrary foreign replacements do not. */
export async function prepareWebsiteSourceViewFence(value: object): Promise<{ assertCurrent(access?: { canManage: boolean }): void }> {
  const frame = issued.get(value); if (!frame) return fail("WEBSITE_SOURCE_AUTHORITY", 403); if (frame.authorize) await frame.authorize();
  assertWebsiteSourceTransition(frame.scope.path, frame.head, frame.configuration); assertIntake(frame.intake);
  const mono = performance.now(), remaining = frame.expiresAt - clock(frame.scope); let highwater = clock(frame.scope);
  const guard = Object.freeze({ assertCurrent(access?: { canManage: boolean }) { const at = clock(frame.scope); if (frame.requiresManagement && access && access.canManage !== true || at < highwater || at < frame.issuedAt || at >= frame.expiresAt || performance.now() - mono >= remaining) return fail("WEBSITE_SOURCE_CONFLICT", 409); highwater = at; assertWebsiteSourceTransition(frame.scope.path, frame.head, frame.configuration); assertIntake(frame.intake); } }); guard.assertCurrent(); return guard;
}
export const preparePublicWebsiteSourceViewFence = prepareWebsiteSourceViewFence;
async function final<T extends object>(value: T) { const guard = await prepareWebsiteSourceViewFence(value); guard.assertCurrent(); return value; }
async function mutate<T>(ctx: Scope, permission: () => Promise<void>, change: (doc: WebsiteSourceDocument, expired: { expiredDays: number; expiredReceipts: number }) => Promise<{ result: T; config: boolean; changed: boolean; check?: () => void }>, beforePublication?: () => Promise<void>) {
  await permission(); await assertDefinitionDirectory(ctx.root); await mkdir(ctx.root, { recursive: true, mode: 0o700 }); await assertDefinitionDirectory(ctx.root);
  return withWorkspaceDefinitionGate({ tenantId: ctx.tenantId, root: ctx.gateRoot }, async gate => {
    await permission(); const before = await read(ctx), next = structuredClone(before.document), expired = prune(next, clock(ctx)), result = await change(next, expired), changed = result.changed || expired.expiredDays > 0 || expired.expiredReceipts > 0;
    if (!changed) { if (beforePublication) await beforePublication(); await permission(); result.check?.(); return { result: result.result, document: before.document, head: before.head }; }
    next.revision = increment(next.revision); if (result.config) next.configurationRevision = increment(next.configurationRevision); next.updatedAt = new Date(clock(ctx)).toISOString(); validateWebsiteSourceDocument(next, ctx.tenantId);
    const head = await writeWebsiteSourceDocument(gate, ctx, before.head, next, async () => { if (beforePublication) await beforePublication(); await permission(); result.check?.(); }); return { result: result.result, document: next, head };
  });
}
export async function listWebsiteSources(tenantId: string, options: WebsiteSourceStoreOptions): Promise<WebsiteSourceList> {
  const ctx = privateScope(tenantId, options); await ctx.authorize("read"); const snapshot = await read(ctx), form = snapshot.document.installations.some(row => row.removedAt === null && row.contact.enabled) ? await intake(ctx, () => ctx.authorize("read")) : null, at = clock(ctx), active = snapshot.document.installations.filter(row => row.removedAt === null);
  const result: WebsiteSourceList = { revision: snapshot.document.revision, configurationRevision: snapshot.document.configurationRevision, installations: active.map(row => installation(ctx, snapshot.document, row, form?.value || null, at)), limits: WEBSITE_SOURCE_LIMITS, capacity: { nonremoved: active.length, lifetime: snapshot.document.installations.length, remainingCreations: Math.max(0, Math.min(WEBSITE_SOURCE_LIMITS.installations - active.length, WEBSITE_SOURCE_LIMITS.lifetimeInstallations - snapshot.document.installations.length)) } };
  return final(issue(result, ctx, snapshot.document, snapshot.head, { authorize: () => ctx.authorize("read"), intake: form?.witness }));
}
export async function createWebsiteSource(tenantId: string, raw: unknown, options: WebsiteSourceStoreOptions): Promise<{ created: boolean; installation: WebsiteSourceInstallation }> {
  const fields = checked(WebsiteSourceCreateInput, raw), ctx = privateScope(tenantId, options), origin = canonicalWebsiteSourceOrigin(fields.origin, ctx.allowLoopbackOrigins), key = hash(["website-source-create-v1", fields.idempotencyKey]), contentHash = hash([fields.label, origin, fields.contactEnabled]); let form: Awaited<ReturnType<typeof intake>> | undefined;
  const result = await mutate(ctx, () => ctx.authorize("manage"), async doc => {
    const prior = doc.createReceipts.find(row => row.keyHash === key); if (prior) { if (prior.contentHash !== contentHash) return fail("WEBSITE_SOURCE_CONFLICT", 409); const old = rowById(doc, prior.id); if (old.contact.enabled) form = await intake(ctx, () => ctx.authorize("manage")); return { result: { created: false, id: old.id }, config: false, changed: false, check: () => assertIntake(form?.witness) }; }
    if (fields.contactEnabled) form = await intake(ctx, () => ctx.authorize("manage"));
    if (doc.installations.filter(row => row.removedAt === null).length >= WEBSITE_SOURCE_LIMITS.installations || doc.installations.length >= WEBSITE_SOURCE_LIMITS.lifetimeInstallations) return fail("WEBSITE_SOURCE_CAPACITY", 429); if (fields.contactEnabled && !form?.value) return fail("WEBSITE_SOURCE_CONTACT_UNAVAILABLE", 409);
    const at = new Date(clock(ctx)).toISOString(), row: WebsiteSourceRow = { id: randomUUID(), installationId: opaque(), publicId: opaque(), version: 1, label: fields.label, origin, enabled: false, createdAt: at, updatedAt: at, removedAt: null, lastReceivedAt: null, currentPublicLastReceivedAt: null, contact: { enabled: fields.contactEnabled, formId: fields.contactEnabled ? form!.value!.formId : null }, days: [] }; doc.installations.push(row); doc.createReceipts.push({ keyHash: key, contentHash, id: row.id });
    return { result: { created: true, id: row.id }, config: true, changed: true, check: () => assertIntake(form?.witness) };
  });
  const view = { created: result.result.created, installation: installation(ctx, result.document, rowById(result.document, result.result.id), form?.value || null, clock(ctx)) }; return final(issue(view, ctx, result.document, result.head, { authorize: () => ctx.authorize("manage"), requiresManagement: true, intake: form?.witness }));
}
export async function patchWebsiteSource(tenantId: string, id: string, raw: unknown, options: WebsiteSourceStoreOptions): Promise<WebsiteSourceInstallation> {
  const fields = checked(WebsiteSourcePatchInput, raw), ctx = privateScope(tenantId, options); let form: Awaited<ReturnType<typeof intake>> | undefined;
  const result = await mutate(ctx, () => ctx.authorize("manage"), async doc => { const row = rowById(doc, id); expect(row, fields.expectedVersion); if (fields.contactEnabled === true || row.contact.enabled && fields.contactEnabled !== false) form = await intake(ctx, () => ctx.authorize("manage")); if (fields.contactEnabled === true && !form?.value) return fail("WEBSITE_SOURCE_CONTACT_UNAVAILABLE", 409);
    if (fields.label !== undefined) row.label = fields.label; if (fields.enabled !== undefined) row.enabled = fields.enabled; if (fields.contactEnabled !== undefined) { row.contact.enabled = fields.contactEnabled; if (fields.contactEnabled) row.contact.formId = form!.value!.formId; }
    row.version = increment(row.version); row.updatedAt = new Date(clock(ctx)).toISOString(); return { result: id, config: true, changed: true, check: () => assertIntake(form?.witness) };
  }); return final(issue(installation(ctx, result.document, rowById(result.document, id), form?.value || null, clock(ctx)), ctx, result.document, result.head, { authorize: () => ctx.authorize("manage"), requiresManagement: true, intake: form?.witness }));
}
export async function rotateWebsiteSourcePublicId(tenantId: string, id: string, raw: unknown, options: WebsiteSourceStoreOptions): Promise<WebsiteSourceInstallation> {
  const fields = checked(WebsiteSourceVersionInput, raw), ctx = privateScope(tenantId, options); let form: Awaited<ReturnType<typeof intake>> | undefined;
  const result = await mutate(ctx, () => ctx.authorize("manage"), async doc => { const row = rowById(doc, id); expect(row, fields.expectedVersion); if (row.contact.enabled) form = await intake(ctx, () => ctx.authorize("manage")); row.publicId = opaque(); row.currentPublicLastReceivedAt = null; row.version = increment(row.version); row.updatedAt = new Date(clock(ctx)).toISOString(); return { result: id, config: true, changed: true, check: () => assertIntake(form?.witness) }; });
  return final(issue(installation(ctx, result.document, rowById(result.document, id), form?.value || null, clock(ctx)), ctx, result.document, result.head, { authorize: () => ctx.authorize("manage"), requiresManagement: true, intake: form?.witness }));
}
export async function removeWebsiteSource(tenantId: string, id: string, raw: unknown, options: WebsiteSourceStoreOptions): Promise<{ removed: true; id: string; installationId: string; version: number; removedAt: string }> {
  const fields = checked(WebsiteSourceVersionInput, raw), ctx = privateScope(tenantId, options);
  const result = await mutate(ctx, () => ctx.authorize("manage"), async doc => { const row = rowById(doc, id); expect(row, fields.expectedVersion); row.enabled = false; row.removedAt = new Date(clock(ctx)).toISOString(); row.updatedAt = row.removedAt; row.version = increment(row.version); return { result: { removed: true as const, id: row.id, installationId: row.installationId, version: row.version, removedAt: row.removedAt }, config: true, changed: true }; });
  return final(issue(result.result, ctx, result.document, result.head, { authorize: () => ctx.authorize("manage"), requiresManagement: true }));
}
export async function readWebsiteSourceAggregates(tenantId: string, options: WebsiteSourceStoreOptions): Promise<WebsiteSourceAggregate> {
  const ctx = privateScope(tenantId, options); await ctx.authorize("read"); const snapshot = await read(ctx), at = clock(ctx), window = dateWindow(at);
  const result: WebsiteSourceAggregate = { revision: snapshot.document.revision, configurationRevision: snapshot.document.configurationRevision, observedAt: new Date(at).toISOString(), window, installations: snapshot.document.installations.filter(row => row.removedAt === null).map(row => ({ id: row.id, installationId: row.installationId, version: row.version, label: row.label, origin: row.origin, enabled: row.enabled, lastReceivedAt: row.lastReceivedAt, currentPublicLastReceivedAt: row.currentPublicLastReceivedAt, state: !row.enabled ? "paused" : row.currentPublicLastReceivedAt === null ? "waiting" : "receiving", days: structuredClone(row.days.filter(day => day.date >= window.startDate && day.date <= window.endDate)), coverage: coverage(snapshot.document, row, at) })) };
  if (result.installations.some(row => row.lastReceivedAt !== null && Date.parse(row.lastReceivedAt) > at)) return fail("WEBSITE_SOURCE_CLOCK");
  return final(issue(result, ctx, snapshot.document, snapshot.head, { authorize: () => ctx.authorize("read") }));
}
export async function getPublicWebsiteInstallation(tenantId: string, publicId: string, options: WebsiteSourcePublicOptions): Promise<PublicWebsiteInstallation> {
  const ctx = scope(tenantId, options), origin = canonicalWebsiteSourceOrigin(options.origin, ctx.allowLoopbackOrigins), snapshot = await read(ctx), row = publicRow(snapshot.document, publicId, origin), form = row.contact.enabled ? await intake(ctx) : undefined, selectedContact = actualContact(ctx, row, form?.value || null);
  const result: PublicWebsiteInstallation = { origin, publicId: row.publicId, enabled: true, contact: { available: selectedContact.available, url: selectedContact.url, state: selectedContact.state }, coverage: { partial: true, verification: "browser_reported" } };
  return final(issue(result, ctx, snapshot.document, snapshot.head, { publicId, origin, intake: form?.witness }));
}
export async function receiveWebsiteSourceEvent(tenantId: string, publicId: string, raw: unknown, options: WebsiteSourcePublicOptions): Promise<WebsiteSourceEventReceipt> {
  const fields = checked(WebsiteSourceEventInput, raw), ctx = scope(tenantId, options), origin = canonicalWebsiteSourceOrigin(options.origin, ctx.allowLoopbackOrigins), beforeCommit = options.beforeCommit, receivedAt = clock(ctx); let form: Awaited<ReturnType<typeof intake>> | undefined;
  const result = await mutate(ctx, async () => {}, async doc => { const row = publicRow(doc, publicId, origin); if (Date.parse(row.createdAt) > receivedAt || row.lastReceivedAt !== null && Date.parse(row.lastReceivedAt) > receivedAt) return fail("WEBSITE_SOURCE_CLOCK"); if (fields.event === "contact_open") { form = await intake(ctx); if (!actualContact(ctx, row, form.value).available) return fail("WEBSITE_SOURCE_NOT_FOUND", 404); }
    const keyHash = hash(["website-source-event-v1", row.installationId, fields.eventId]), previous = doc.receipts.find(receipt => receipt.keyHash === keyHash); if (previous) { if (previous.event !== fields.event || Date.parse(previous.receivedAt) > receivedAt) return fail("WEBSITE_SOURCE_CONFLICT", 409); return { result: { received: true as const, duplicate: true }, config: false, changed: false, check: () => { const at = clock(ctx); if (at < receivedAt || at >= receivedAt + 60000) return fail("WEBSITE_SOURCE_CONFLICT", 409); assertIntake(form?.witness); } }; }
    if (doc.receipts.length >= WEBSITE_SOURCE_LIMITS.dedupReceipts) return fail("WEBSITE_SOURCE_CAPACITY", 429); const stamp = new Date(receivedAt).toISOString(), date = stamp.slice(0, 10); let day = row.days.find(day => day.date === date); if (!day) { day = { date, page_view: 0, contact_open: 0, lastReceivedAt: stamp }; row.days.push(day); row.days.sort((a, b) => a.date.localeCompare(b.date)); }
    day[fields.event] = increment(day[fields.event]); day.lastReceivedAt = stamp; row.lastReceivedAt = stamp; row.currentPublicLastReceivedAt = stamp; doc.receipts.push({ keyHash, installationId: row.installationId, event: fields.event, receivedAt: stamp, expiresAt: new Date(receivedAt + WEBSITE_SOURCE_LIMITS.dedupWindowMs).toISOString() });
    return { result: { received: true as const, duplicate: false }, config: false, changed: true, check: () => { const at = clock(ctx); if (at < receivedAt || at >= receivedAt + 60000) return fail("WEBSITE_SOURCE_CONFLICT", 409); assertIntake(form?.witness); } };
  }, beforeCommit ? async () => { await beforeCommit(); } : undefined);
  return final(issue(result.result, ctx, result.document, result.head, { publicId, origin, intake: form?.witness }));
}
/** System-only expiry. It cannot create/configure sources or return private rows. */
export async function expireWebsiteSourceData(tenantId: string, options: Pick<WebsiteSourceStoreOptions, "root" | "gateRoot" | "now" | "allowLoopbackOrigins"> = {}): Promise<{ expiredDays: number; expiredReceipts: number }> {
  const ctx = scope(tenantId, options), result = await mutate(ctx, async () => {}, async (_doc, expired) => ({ result: expired, config: false, changed: false })); return result.result;
}
type MaintenanceOptions = Pick<WebsiteSourceStoreOptions, "root" | "gateRoot" | "now" | "allowLoopbackOrigins"> & { maxFiles?: number; budgetMs?: number; cursor?: string | null };
type MaintenanceCursor = { root: string; gateRoot: string; files: string[]; index: number; highwater: number; mono: number; expiresAt: number };
const maintenanceCursors = new Map<string, MaintenanceCursor>();
export async function maintainWebsiteSourceData(options: MaintenanceOptions = {}): Promise<{ visited: number; expiredDays: number; expiredReceipts: number; unavailable: number; nextCursor: string | null; complete: boolean }> {
  const example = scope("maintenance", options), now = clock(example), limit = Math.max(1, Math.min(100, options.maxFiles || 100)), deadline = performance.now() + Math.max(10, Math.min(5000, options.budgetMs || 5000)), report = { visited: 0, expiredDays: 0, expiredReceipts: 0, unavailable: 0, nextCursor: null as string | null, complete: false };
  for (const [id, row] of maintenanceCursors) if (now < row.highwater || now >= row.expiresAt || performance.now() - row.mono >= 600000) maintenanceCursors.delete(id);
  let id = options.cursor || opaque(), cursor = options.cursor ? maintenanceCursors.get(options.cursor) : undefined;
  if (options.cursor && (!cursor || cursor.root !== example.root || cursor.gateRoot !== example.gateRoot)) return { ...report, unavailable: 1 };
  if (!cursor) {
    const files: string[] = [], pendingFiles: string[] = []; let directory;
    try { await assertDefinitionDirectory(example.root); directory = await opendir(example.root, { bufferSize: 32 }); let seen = 0;
      for await (const entry of directory) { if (++seen > 5000) return { ...report, unavailable: 1 }; if (/^website_[a-f0-9]{64}\.json$/u.test(entry.name) && entry.isFile() && !entry.isSymbolicLink()) files.push(resolve(example.root, entry.name)); else if (/^website_[a-f0-9]{64}\.json\.pending$/u.test(entry.name)) pendingFiles.push(resolve(example.root, entry.name)); else if (entry.name.startsWith("website_")) report.unavailable++; }
      const mainFiles = new Set(files); for (const pending of pendingFiles) if (!mainFiles.has(pending.slice(0, -8))) report.unavailable++;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...report, complete: true }; return { ...report, unavailable: report.unavailable + 1 }; }
    finally { await directory?.close().catch(() => {}); }
    if (maintenanceCursors.size >= 16) return { ...report, unavailable: report.unavailable + 1 }; cursor = { root: example.root, gateRoot: example.gateRoot, files: files.sort(), index: 0, highwater: now, mono: performance.now(), expiresAt: now + 600000 }; maintenanceCursors.set(id, cursor);
  }
  while (cursor.index < cursor.files.length && report.visited < limit && performance.now() < deadline) { const path = cursor.files[cursor.index++]!; report.visited++;
    try { const inspected = await inspectWebsiteSourceStoredScope(path), expired = await expireWebsiteSourceData(inspected.tenantId, options); report.expiredDays += expired.expiredDays; report.expiredReceipts += expired.expiredReceipts; } catch { report.unavailable++; }
  }
  cursor.highwater = clock(example); cursor.expiresAt = cursor.highwater + 600000; cursor.mono = performance.now(); report.complete = cursor.index >= cursor.files.length;
  if (report.complete) maintenanceCursors.delete(id); else report.nextCursor = id; return report;
}
