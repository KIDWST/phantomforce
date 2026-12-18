import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, opendir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Dir } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { businessError, validBusinessTenant } from "./business-scope.js";

const timestamp = z.string().datetime({ offset: true });
const label = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f<>]/u.test(value));
const kind = z.enum(["note", "inquiry", "email", "comment", "reply", "review", "question", "concern", "mention"]);
const status = z.enum(["new", "open", "waiting", "resolved"]);
const priority = z.enum(["normal", "high"]);
const sourceKey = z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u);
const categorySchema = z.object({ id: sourceKey, name: label, version: z.number().int().positive(), createdAt: timestamp, updatedAt: timestamp }).strict();
const itemSchema = z.object({
  id: z.string().regex(/^inb_[a-f0-9]{40}$/u), tenantId: z.string(), source: sourceKey, sourceId: z.string().min(1).max(500),
  sourceLabel: label, kind, title: z.string().trim().min(1).max(300), body: z.string().max(12000), author: z.string().max(300),
  occurredAt: timestamp, url: z.string().max(2000).nullable(), status, priority, categoryId: sourceKey,
  assignee: z.string().max(180), notes: z.string().max(6000), version: z.number().int().positive(),
  createdAt: timestamp, updatedAt: timestamp, origin: z.enum(["manual", "source"]), readOnlySource: z.boolean(),
  lastObservedAt: timestamp.nullable().default(null), expiresAt: timestamp.nullable().default(null),
}).strict();
const documentSchema = z.object({
  schemaVersion: z.literal(1), tenantId: z.string(), updatedAt: timestamp,
  items: z.array(itemSchema).max(10000), categories: z.array(categorySchema).min(1).max(100),
  sourceSync: z.record(z.string(), timestamp),
}).strict();
export type OperationsInboxItem = z.infer<typeof itemSchema>;
export type OperationsInboxCategory = z.infer<typeof categorySchema>;
type InboxDocument = z.infer<typeof documentSchema>;
export type OperationsInboxSource = {
  id: string; label: string; available: boolean; connectionState: string;
  analyticsState: "connected" | "not_connected" | "not_applicable";
  inboxState: "ready" | "partial" | "adapter_required" | "not_configured" | "error";
  detail: string; lastSyncedAt: string | null;
};
export type OperationsInboxProjection = Pick<OperationsInboxItem, "sourceId" | "kind" | "title" | "body" | "author" | "occurredAt"> & { url?: string | null };
export type OperationsInboxProjector = { source: Omit<OperationsInboxSource, "lastSyncedAt">; load: (tenantId: string) => Promise<OperationsInboxProjection[]> };
export type OperationsInboxSourceResult = { source: Omit<OperationsInboxSource, "lastSyncedAt">; items: OperationsInboxProjection[]; failed: boolean; isCurrent?: () => boolean };
export type OperationsInboxOptions = { root?: string; projectors?: OperationsInboxProjector[]; sources?: Omit<OperationsInboxSource, "lastSyncedAt">[];
  /** External official reads are permitted only during the explicit manager sync. */
  syncSources?: (tenantId: string) => Promise<OperationsInboxSourceResult[]>;
  now?: () => number;
  suppressSources?: string[];
  sourceItemVisible?: (item: OperationsInboxItem) => boolean;
};
export const OperationsInboxManualInput = z.object({
  title: z.string().trim().min(1).max(300), body: z.string().trim().max(12000).default(""), kind: kind.default("note"),
  author: z.string().trim().max(300).default(""), categoryId: sourceKey.default("general"), priority: priority.default("normal"),
  idempotencyKey: z.string().trim().min(8).max(180).optional(),
}).strict();
export const OperationsInboxTriageInput = z.object({
  expectedVersion: z.number().int().positive(), status: status.optional(), priority: priority.optional(),
  categoryId: sourceKey.optional(), assignee: z.string().trim().max(180).optional(), notes: z.string().trim().max(6000).optional(),
}).strict().refine(value => Object.keys(value).length > 1);
export const OperationsInboxCategoryInput = z.object({ name: label }).strict();
export const OperationsInboxCategoryPatch = OperationsInboxCategoryInput.extend({ expectedVersion: z.number().int().positive() }).strict();
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/operations-inbox");
const localLocks = new Map<string, Promise<unknown>>();
type RetentionCursor = { root: string; handle: Dir; token: string; busy: boolean };
const retentionCursors = new Map<string, RetentionCursor>();
const retentionRootCursors = new Map<string, string>();
const defaults = [["general", "General"], ["inquiries", "Inquiries"], ["email", "Email"], ["questions", "Questions"], ["reviews", "Reviews"], ["concerns", "Concerns"]] as const;
const epoch = "1970-01-01T00:00:00.000Z";
// A one-day maintenance buffer keeps an hourly sweep ahead of the provider's 30-day maximum.
export const YOUTUBE_INBOX_CACHE_MAX_AGE_MS = 29 * 24 * 60 * 60 * 1000;

export function operationsInboxDocumentPath(tenantId: string, root?: string) {
  if (!validBusinessTenant(tenantId)) throw businessError("INVALID_BUSINESS_SCOPE", "Choose a valid business workspace.", 400);
  return resolve(root || process.env.PHANTOMFORCE_OPERATIONS_INBOX_DIR || defaultRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
}
function emptyDocument(tenantId: string): InboxDocument {
  return { schemaVersion: 1, tenantId, updatedAt: epoch, items: [], sourceSync: {},
    categories: defaults.map(([id, name]) => ({ id, name, version: 1, createdAt: epoch, updatedAt: epoch })) };
}
function identity(tenantId: string, source: string, sourceId: string) {
  return "inb_" + createHash("sha256").update(JSON.stringify([tenantId, source, sourceId])).digest("hex").slice(0, 40);
}
function safeUrl(value: unknown) {
  if (!value) return null;
  try {
    const url = new URL(String(value)); if (url.protocol !== "https:" || url.username || url.password) return null;
    // Only provider-owned public identifiers survive query sanitization. Never retain arbitrary tracking or token parameters.
    if (["youtube.com", "www.youtube.com"].includes(url.hostname) && url.pathname === "/watch") {
      const video = url.searchParams.get("v"), comment = url.searchParams.get("lc");
      if (video && /^[a-zA-Z0-9_-]{11}$/u.test(video)) return "https://www.youtube.com/watch?v=" + video
        + (comment && /^[a-zA-Z0-9_.-]{1,200}$/u.test(comment) ? "&lc=" + encodeURIComponent(comment) : "");
    }
    return url.origin + url.pathname;
  }
  catch { return null; }
}
function validateDocument(value: unknown, tenantId: string): InboxDocument {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) throw businessError("INBOX_DOCUMENT_INVALID", "Inbox storage needs administrator review; saved data was preserved.", 503);
  const doc = parsed.data, categoryIds = new Set(doc.categories.map(row => row.id)), ids = new Set<string>();
  if (doc.tenantId !== tenantId || categoryIds.size !== doc.categories.length || !categoryIds.has("general")
    || new Set(doc.categories.map(row => row.name.toLowerCase())).size !== doc.categories.length
    || doc.items.some(row => row.tenantId !== tenantId || row.id !== identity(tenantId, row.source, row.sourceId)
      || row.source.startsWith("native-") || row.source === "hosted-intake"
      || ids.has(row.id) || !ids.add(row.id) || !categoryIds.has(row.categoryId)
      || row.readOnlySource !== (row.origin === "source") || (row.origin === "manual") !== (row.source === "manual")
      || ((row.lastObservedAt === null) !== (row.expiresAt === null))
      || (row.lastObservedAt !== null && (row.source !== "youtube-comments"
        || Date.parse(row.expiresAt!) - Date.parse(row.lastObservedAt) !== YOUTUBE_INBOX_CACHE_MAX_AGE_MS))
      || (row.url !== null && row.url !== safeUrl(row.url)))) {
    throw businessError("INBOX_SCOPE_INVALID", "Inbox scope validation failed; saved data was preserved.", 503);
  }
  return doc;
}
async function readDocument(tenantId: string, root?: string) {
  const path = operationsInboxDocumentPath(tenantId, root);
  try { return validateDocument(JSON.parse(await readFile(path, "utf8")), tenantId); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDocument(tenantId);
    if (error instanceof SyntaxError) throw businessError("INBOX_DOCUMENT_INVALID", "Inbox storage needs administrator review; saved data was preserved.", 503);
    throw error;
  }
}
async function fileLock(path: string) {
  const lockPath = path + ".lock", deadline = Date.now() + 5000;
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(lockPath).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(lockPath); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // Never steal a live/ambiguous writer lock. An operator may recover an abandoned lock.
      if (Date.now() >= deadline) throw businessError("INBOX_BUSY", "The inbox is busy. Retry shortly.", 503);
      await delay(20);
    }
  }
}
async function mutate<T>(tenantId: string, root: string | undefined, action: (doc: InboxDocument) => T, beforeCommit?: () => void, now: () => number = Date.now) {
  const path = operationsInboxDocumentPath(tenantId, root), prior = localLocks.get(path) || Promise.resolve();
  const current = prior.catch(() => undefined).then(async () => {
    await mkdir(dirname(path), { recursive: true });
    const release = await fileLock(path), temporary = path + "." + randomUUID() + ".tmp";
    try {
      const doc = await readDocument(tenantId, root); doc.updatedAt = new Date(now()).toISOString(); const result = action(doc);
      validateDocument(doc, tenantId);
      await writeFile(temporary, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      beforeCommit?.();
      await rename(temporary, path); return result;
    } finally { await unlink(temporary).catch(() => undefined); await release(); }
  });
  localLocks.set(path, current);
  try { return await current; } finally { if (localLocks.get(path) === current) localLocks.delete(path); }
}
function invalidInput() { return businessError("INBOX_INPUT_INVALID", "Check the inbox fields and try again.", 400); }
function assertCategory(doc: InboxDocument, id: string) { if (!doc.categories.some(row => row.id === id)) throw businessError("INBOX_CATEGORY_NOT_FOUND", "Choose a category from this workspace.", 400); }

export async function collectOperationsInboxSources(tenantId: string, projectors: OperationsInboxProjector[] = []): Promise<OperationsInboxSourceResult[]> {
  operationsInboxDocumentPath(tenantId);
  if (projectors.some(row => row.source.id.startsWith("native-") || row.source.id === "hosted-intake")) throw invalidInput();
  return Promise.all(projectors.map(async projector => {
    try {
      const items = await projector.load(tenantId);
      if (!Array.isArray(items) || items.length > 10000 || sourceKey.parse(projector.source.id) === "manual") throw new Error("invalid_projection");
      label.parse(projector.source.label);
      for (const item of items) z.object({ sourceId: z.string().min(1).max(500), kind, title: z.string().trim().min(1).max(300),
        body: z.string().max(12000), author: z.string().max(300), occurredAt: timestamp, url: z.string().max(2000).nullable().optional() }).strict().parse(item);
      return { source: projector.source, items, failed: false };
    } catch {
      return { source: { ...projector.source, inboxState: "error" as const, detail: "This source could not be refreshed. Previously saved items are retained." }, items: [], failed: true };
    }
  }));
}
function removeExpiredSourceItems(doc: InboxDocument, now: number) {
  const before = doc.items.length;
  // Older cached YouTube rows without retention metadata are expired conservatively.
  doc.items = doc.items.filter(row => row.source !== "youtube-comments" || (row.expiresAt !== null && Date.parse(row.expiresAt) > now));
  return before - doc.items.length;
}
function mergeSources(doc: InboxDocument, results: OperationsInboxSourceResult[], observedAt = Date.now()) {
  for (const result of results) {
    if (result.failed) continue;
    const source = sourceKey.parse(result.source.id);
    if (source === "manual" || source.startsWith("native-") || source === "hosted-intake") throw invalidInput();
    const seen = new Set<string>();
    for (const raw of result.items) {
      const sourceId = z.string().min(1).max(500).parse(raw.sourceId), id = identity(doc.tenantId, source, sourceId);
      if (seen.has(id)) continue; seen.add(id);
      const existing = doc.items.find(item => item.id === id);
      const occurredAt = timestamp.parse(raw.occurredAt);
      const sourceFields = {
        sourceLabel: label.parse(result.source.label), kind: kind.parse(raw.kind), title: z.string().trim().min(1).max(300).parse(raw.title),
        body: z.string().max(12000).parse(raw.body), author: z.string().max(300).parse(raw.author), occurredAt, url: safeUrl(raw.url),
      };
      const changed = existing && Object.entries(sourceFields).some(([key, value]) => existing[key as keyof OperationsInboxItem] !== value);
      const item: OperationsInboxItem = {
        ...sourceFields, id, tenantId: doc.tenantId, source, sourceId, origin: "source", readOnlySource: true,
        status: existing?.status || "new", priority: existing?.priority || "normal", categoryId: existing?.categoryId || (raw.kind === "inquiry" ? "inquiries" : raw.kind === "review" ? "reviews" : raw.kind === "question" ? "questions" : raw.kind === "concern" ? "concerns" : source === "email" ? "email" : "general"),
        assignee: existing?.assignee || "", notes: existing?.notes || "", version: existing ? existing.version + (changed ? 1 : 0) : 1,
        createdAt: existing?.createdAt || occurredAt, updatedAt: changed ? new Date().toISOString() : existing?.updatedAt || occurredAt,
        lastObservedAt: source === "youtube-comments" ? new Date(observedAt).toISOString() : null,
        expiresAt: source === "youtube-comments" ? new Date(observedAt + YOUTUBE_INBOX_CACHE_MAX_AGE_MS).toISOString() : null,
      };
      if (existing) doc.items[doc.items.findIndex(row => row.id === id)] = item;
      else if (doc.items.length < 10000) doc.items.push(item);
      else throw businessError("INBOX_CAPACITY", "The inbox reached its saved item limit.", 409);
    }
  }
  return doc;
}
function itemIsVisible(item: OperationsInboxItem, options: OperationsInboxOptions) {
  return !options.suppressSources?.includes(item.source) && (!options.sourceItemVisible || options.sourceItemVisible(item));
}
function result(doc: InboxDocument, results: OperationsInboxSourceResult[], options: OperationsInboxOptions = {}) {
  const items = doc.items.filter(item => itemIsVisible(item, options)).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  const sourceRows = new Map((options.sources || []).map(source => [source.id, source]));
  for (const row of results) sourceRows.set(row.source.id, row.source);
  return {
    items, categories: doc.categories,
    sources: [...sourceRows.values()].map(source => ({ ...source, lastSyncedAt: doc.sourceSync[source.id] || null })),
    summary: { total: items.length, new: items.filter(row => row.status === "new").length, open: items.filter(row => row.status === "open").length,
      waiting: items.filter(row => row.status === "waiting").length, resolved: items.filter(row => row.status === "resolved").length,
      highPriority: items.filter(row => row.priority === "high" && row.status !== "resolved").length },
    updatedAt: [doc.updatedAt, ...items.map(row => row.updatedAt)].sort().at(-1) || epoch,
  };
}
/** Local source projections are read in memory. GET never creates or changes files. */
export async function getOperationsInbox(tenantId: string, options: OperationsInboxOptions = {}) {
  const doc = await readDocument(tenantId, options.root), results = await collectOperationsInboxSources(tenantId, options.projectors);
  removeExpiredSourceItems(doc, (options.now || Date.now)());
  return result(mergeSources(doc, results, (options.now || Date.now)()), results, options);
}
/** Request-local private source data is never passed to the persistent inbox
 * mutators. Its source cache owns retention, triage and account removal. */
export type OperationsInboxEphemeralSnapshot = { items: OperationsInboxItem[]; sources: OperationsInboxSource[] };
export type OperationsInboxRequestActor = { tenantId: string; userId: string; authSessionId: string };
export type OperationsInboxViewAccess = { canManage: boolean };
export type OperationsInboxEphemeralAdapter = { read: () => Promise<OperationsInboxEphemeralSnapshot>; sync: () => Promise<OperationsInboxEphemeralSnapshot>;
  triage: (id: string, input: unknown) => Promise<OperationsInboxItem | null>;
  requiresManagement?: boolean;
  /** Trusted server-only preparation; assert synchronously after final actor
   * authority. No serialized snapshot or request body supplies a capability. */
  prepareView?: (snapshot: OperationsInboxEphemeralSnapshot) => Promise<{ assertCurrent: (access?: OperationsInboxViewAccess) => void }>;
  /** Fence the exact actual mutation receipt before an outer permission await.
   * This grants no generic write authority and is never serialized. */
  prepareItemView?: (item: OperationsInboxItem) => Promise<{ assertCurrent: (access?: OperationsInboxViewAccess) => void }> };
export function mergeOperationsInboxEphemeral(tenantId: string, base: Awaited<ReturnType<typeof getOperationsInbox>>, privateSnapshot: OperationsInboxEphemeralSnapshot) {
  operationsInboxDocumentPath(tenantId);
  // Gmail is a separate authorized browser feed and never enters this store or
  // snapshot. Native YouTube 1000 + Facebook 1000 + Instagram 1000 + hosted
  // intake 200 + project booking requests 100 coexist without dropping peers.
  if (!Array.isArray(privateSnapshot.items) || !Array.isArray(privateSnapshot.sources) || base.items.length > 10000 || privateSnapshot.items.length > 3300 || privateSnapshot.sources.length > 20) throw businessError("INBOX_CAPACITY", "The private source view reached its explicit limit.", 409);
  const checkedSource = z.object({ id: sourceKey, label, available: z.boolean(), connectionState: z.string().max(100),
    analyticsState: z.enum(["connected", "not_connected", "not_applicable"]), inboxState: z.enum(["ready", "partial", "adapter_required", "not_configured", "error"]),
    detail: z.string().max(2000), lastSyncedAt: timestamp.nullable() }).strict();
  const sourceIds = new Set<string>(), privateSources: OperationsInboxSource[] = [], ids = new Set(base.items.map(item => item.id));
  for (const raw of privateSnapshot.sources) {
    const source = checkedSource.parse(raw);
    if (!sourceKey.safeParse(source.id).success || !(source.id.startsWith("native-") || source.id === "hosted-intake") || sourceIds.has(source.id)
      || base.sources.some(row => row.id === source.id)) throw invalidInput();
    sourceIds.add(source.id); label.parse(source.label);
    if (source.lastSyncedAt !== null) timestamp.parse(source.lastSyncedAt);
    privateSources.push(source);
  }
  const sourceCounts = new Map<string, number>();
  const extra = privateSnapshot.items.map(raw => {
    const item = itemSchema.parse(raw);
    if (item.tenantId !== tenantId || !sourceIds.has(item.source) || ids.has(item.id) || item.origin !== "source" || !item.readOnlySource) throw invalidInput();
    const count = (sourceCounts.get(item.source) || 0) + 1; sourceCounts.set(item.source, count);
    if (count > (item.source === "hosted-intake" ? 200 : item.source === "native-project-booking" ? 100 : 1000)) throw businessError("INBOX_CAPACITY", "The private source view reached its explicit limit.", 409);
    ids.add(item.id); return { ...item, url: safeUrl(item.url) };
  });
  // The disabled legacy reader is superseded only in this response. Saved
  // legacy items and their triage remain owned by the original inbox store.
  const baseSources = sourceIds.has("native-youtube") ? base.sources.filter(row => row.id !== "youtube-comments" || row.available)
    .map(row => row.id === "youtube-comments" ? { ...row, label: "YouTube comments (legacy connection)",
      detail: row.detail + " This separate legacy connection is not imported into the native YouTube cache." } : row) : base.sources;
  const sources = [...baseSources, ...privateSources], items = [...base.items, ...extra];
  return result({ schemaVersion: 1, tenantId, items, categories: structuredClone(base.categories), sourceSync: Object.fromEntries(sources.filter(row => row.lastSyncedAt).map(row => [row.id, row.lastSyncedAt!])),
    updatedAt: base.updatedAt }, [], { sources });
}
/** Categories are workspace metadata; loading them never projects private data
 * or calls a provider. Native adapters use these same IDs for encrypted triage. */
export async function listOperationsInboxCategories(tenantId: string, options: { root?: string } = {}) { return structuredClone((await readDocument(tenantId, options.root)).categories); }
/** Explicit manager action retains source snapshots, so a later source outage cannot erase them. */
export async function syncOperationsInbox(tenantId: string, options: OperationsInboxOptions = {}) {
  const results = [...await collectOperationsInboxSources(tenantId, options.projectors), ...await options.syncSources?.(tenantId) || []];
  const current = (row: OperationsInboxSourceResult) => { try { return !row.isCurrent || row.isCurrent(); } catch { return false; } };
  for (const row of results) if (!row.failed && !current(row)) {
    row.failed = true; row.items = [];
    row.source = { ...row.source, inboxState: "error", detail: "The source account changed during sync. Reconnect and refresh this workspace before retrying." };
  }
  return mutate(tenantId, options.root, doc => {
    const now = (options.now || Date.now)(); removeExpiredSourceItems(doc, now); mergeSources(doc, results, now);
    for (const row of results) if (!row.failed) doc.sourceSync[row.source.id] = new Date(now).toISOString();
    return result(doc, results, options);
  }, () => {
    if (results.some(row => !row.failed && !current(row))) throw businessError("INBOX_SOURCE_CHANGED", "The source account changed during sync. Refresh and retry.", 409);
  }, options.now);
}
export async function createOperationsInboxItem(tenantId: string, input: unknown, options: OperationsInboxOptions = {}) {
  const parsed = OperationsInboxManualInput.safeParse(input); if (!parsed.success) throw invalidInput();
  return mutate(tenantId, options.root, doc => {
    const sourceId = parsed.data.idempotencyKey || randomUUID(), id = identity(tenantId, "manual", sourceId);
    const existing = doc.items.find(row => row.id === id);
    if (existing) {
      if (["title", "body", "kind", "author", "categoryId", "priority"].some(key => existing[key as keyof OperationsInboxItem] !== parsed.data[key as keyof typeof parsed.data])) {
        throw businessError("INBOX_IDEMPOTENCY_MISMATCH", "This retry key belongs to a different entry. Refresh before adding a new item.", 409);
      }
      return { item: existing, created: false };
    }
    assertCategory(doc, parsed.data.categoryId); if (doc.items.length >= 10000) throw businessError("INBOX_CAPACITY", "The inbox reached its saved item limit.", 409);
    const now = new Date().toISOString(), { idempotencyKey: _key, ...fields } = parsed.data;
    const item: OperationsInboxItem = { ...fields, id, tenantId, source: "manual", sourceId, sourceLabel: "Manual entry", origin: "manual", readOnlySource: false,
      occurredAt: now, url: null, status: "new", assignee: "", notes: "", version: 1, createdAt: now, updatedAt: now, lastObservedAt: null, expiresAt: null };
    doc.items.push(item); return { item, created: true };
  });
}
export async function updateOperationsInboxItem(tenantId: string, id: string, input: unknown, options: OperationsInboxOptions = {}) {
  const parsed = OperationsInboxTriageInput.safeParse(input); if (!parsed.success) throw invalidInput();
  const results = await collectOperationsInboxSources(tenantId, options.projectors);
  return mutate(tenantId, options.root, doc => {
    removeExpiredSourceItems(doc, (options.now || Date.now)()); mergeSources(doc, results, (options.now || Date.now)());
    const item = doc.items.find(row => row.id === id && itemIsVisible(row, options)); if (!item) throw businessError("INBOX_ITEM_NOT_FOUND", "This item was not found in this workspace.", 404);
    if (item.version !== parsed.data.expectedVersion) throw businessError("INBOX_CONFLICT", "This item changed. Refresh before saving.", 409);
    if (parsed.data.categoryId) assertCategory(doc, parsed.data.categoryId);
    const { expectedVersion: _version, ...patch } = parsed.data; Object.assign(item, patch, { version: item.version + 1, updatedAt: new Date().toISOString() });
    return item;
  });
}

/** No provider calls. Erases expired cached YouTube content while preserving all other source rows. */
export async function purgeExpiredOperationsInboxSources(tenantId: string, options: Pick<OperationsInboxOptions, "root" | "now"> = {}) {
  return mutate(tenantId, options.root, doc => ({ removed: removeExpiredSourceItems(doc, (options.now || Date.now)()) }), undefined, options.now);
}

/** Disconnect cleanup is source-specific and never removes manual notes or another provider's records. */
export async function purgeOperationsInboxSource(tenantId: string, sourceId: string, options: Pick<OperationsInboxOptions, "root" | "now"> = {}) {
  if (!sourceKey.safeParse(sourceId).success || sourceId === "manual") throw invalidInput();
  return mutate(tenantId, options.root, doc => {
    const before = doc.items.length; doc.items = doc.items.filter(item => item.source !== sourceId); delete doc.sourceSync[sourceId];
    return { removed: before - doc.items.length };
  }, undefined, options.now);
}

function retentionRoot(root?: string) { return resolve(root || process.env.PHANTOMFORCE_OPERATIONS_INBOX_DIR || defaultRoot); }
async function closeRetentionCursor(cursor: RetentionCursor) {
  retentionCursors.delete(cursor.token);
  if (retentionRootCursors.get(cursor.root) === cursor.token) retentionRootCursors.delete(cursor.root);
  await cursor.handle.close().catch(() => undefined);
}
/** Release a partly drained directory stream during normal worker shutdown. */
export async function closeOperationsInboxRetentionSweep(root?: string) {
  const token = retentionRootCursors.get(retentionRoot(root)), cursor = token ? retentionCursors.get(token) : undefined;
  if (cursor) await closeRetentionCursor(cursor);
}

/**
 * Bounded maintenance over verified tenant/hash documents only. A root-bound
 * directory-stream cursor continues the next batch without enumerating/sorting
 * the entire directory or starving documents after the first batch. Tokens are
 * process-local and opaque; a restart starts a fresh cycle. Foreign/corrupt
 * files remain untouched. The worker may drain nextCursor within a time budget,
 * or simply call again later: an omitted cursor resumes this root's active cycle.
 */
export async function sweepOperationsInboxRetention(options: { root?: string; now?: () => number; limit?: number; cursor?: string | null } = {}) {
  const root = retentionRoot(options.root);
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit || 100)));
  const output: { scanned: number; visited: number; purged: number; skipped: number; truncated: boolean; nextCursor: string | null } = {
    scanned: 0, visited: 0, purged: 0, skipped: 0, truncated: false, nextCursor: null,
  };
  if (options.cursor !== undefined && options.cursor !== null && !/^isweep_[a-f0-9]{32}$/u.test(options.cursor)) {
    throw businessError("INBOX_RETENTION_CURSOR_INVALID", "The retention cursor is invalid for this inbox root.", 400);
  }
  if (options.cursor === null) await closeOperationsInboxRetentionSweep(root);
  const token = options.cursor || retentionRootCursors.get(root);
  let cursor = token ? retentionCursors.get(token) : undefined;
  if (options.cursor && (!cursor || cursor.root !== root)) throw businessError("INBOX_RETENTION_CURSOR_INVALID", "The retention cursor is invalid for this inbox root.", 400);
  if (!cursor) {
    // Production has one inbox root. Bound abandoned test/operator streams too.
    if (retentionCursors.size >= 32) {
      const abandoned = [...retentionCursors.values()].find(value => !value.busy);
      if (!abandoned) throw businessError("INBOX_RETENTION_BUSY", "Retention workers are busy. Retry shortly.", 503);
      await closeRetentionCursor(abandoned);
    }
    let handle;
    try { handle = await opendir(root, { bufferSize: 32 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return output; throw error; }
    cursor = { root, handle, token: "isweep_" + randomUUID().replaceAll("-", ""), busy: false };
    retentionCursors.set(cursor.token, cursor); retentionRootCursors.set(root, cursor.token);
  }
  if (cursor.busy) throw businessError("INBOX_RETENTION_BUSY", "A retention batch is already running for this inbox root.", 503);
  cursor.busy = true;
  try {
    for (let index = 0; index < limit; index += 1) {
      const entry = await cursor.handle.read();
      if (!entry) { await closeRetentionCursor(cursor); return output; }
      output.visited += 1;
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/u.test(entry.name)) continue;
      output.scanned += 1;
      try {
        const parsed = JSON.parse(await readFile(resolve(root, entry.name), "utf8")) as { tenantId?: unknown };
        if (typeof parsed.tenantId !== "string" || operationsInboxDocumentPath(parsed.tenantId, root) !== resolve(root, entry.name)) { output.skipped += 1; continue; }
        const doc = validateDocument(parsed, parsed.tenantId);
        if (removeExpiredSourceItems(doc, (options.now || Date.now)()) > 0) output.purged += (await purgeExpiredOperationsInboxSources(parsed.tenantId, options)).removed;
      } catch { output.skipped += 1; }
    }
    output.truncated = true; output.nextCursor = cursor.token;
  } catch (error) { await closeRetentionCursor(cursor); throw error; }
  finally { cursor.busy = false; }
  return output;
}
export async function createOperationsInboxCategory(tenantId: string, input: unknown, root?: string) {
  const parsed = OperationsInboxCategoryInput.safeParse(input); if (!parsed.success) throw invalidInput();
  return mutate(tenantId, root, doc => {
    if (doc.categories.some(row => row.name.toLowerCase() === parsed.data.name.toLowerCase())) throw businessError("INBOX_CATEGORY_EXISTS", "That category already exists in this workspace.", 409);
    if (doc.categories.length >= 100) throw businessError("INBOX_CATEGORY_CAPACITY", "This workspace reached its category limit.", 409);
    const now = new Date().toISOString(), category = { id: "category_" + randomUUID().replaceAll("-", ""), name: parsed.data.name, version: 1, createdAt: now, updatedAt: now };
    doc.categories.push(category); return category;
  });
}
export async function updateOperationsInboxCategory(tenantId: string, id: string, input: unknown, root?: string) {
  const parsed = OperationsInboxCategoryPatch.safeParse(input); if (!parsed.success) throw invalidInput();
  return mutate(tenantId, root, doc => {
    const category = doc.categories.find(row => row.id === id); if (!category) throw businessError("INBOX_CATEGORY_NOT_FOUND", "This category was not found in this workspace.", 404);
    if (category.version !== parsed.data.expectedVersion) throw businessError("INBOX_CONFLICT", "This category changed. Refresh before saving.", 409);
    if (doc.categories.some(row => row.id !== id && row.name.toLowerCase() === parsed.data.name.toLowerCase())) throw businessError("INBOX_CATEGORY_EXISTS", "That category already exists in this workspace.", 409);
    Object.assign(category, { name: parsed.data.name, version: category.version + 1, updatedAt: new Date().toISOString() }); return category;
  });
}
