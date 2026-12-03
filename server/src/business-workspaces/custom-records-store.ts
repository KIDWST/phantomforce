/** First-party manual records. Provider caches/tokens and executable fields do
 * not enter this store. Definition publication shares this exact parent gate. */
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { OrganizationConfigurationSchema, type OrganizationConfiguration } from "../customization/schemas.js";
import { assertWorkspaceDefinitionGate, assertDefinitionDirectorySync, configurationDocumentPath, customRecordsDocumentPath, definitionFailure as fail, definitionFileSignature, definitionRoot,
  readDefinitionJson, withWorkspaceDefinitionGate, writeDefinitionJson, type WorkspaceDefinitionGate } from "../customization/definition-gate.js";
import { canonicalRecordHash as hash, compileCustomObject, CUSTOM_RECORD_LIMITS, CustomObjectId, CustomRecordCreateInput, CustomRecordPatchInput, CustomRecordId,
  CustomRecordsDocumentSchema, safeRecordValues, validateCustomRecordValues, type CustomObjectDefinition, type CustomRecordsDocument, type StoredCustomRecord } from "./custom-records-schema.js";

export type CustomRecordAction = "view" | "create" | "edit" | "archive";
export type CustomRecordAuthority = { actorId: string; sessionId: string; role: "owner" | "admin" | "manager" | "member" | "client"; canWrite?: boolean };
export type CustomRecordStoreOptions = { root?: string; now?: () => number; authorize: (objectId: string | null, action: CustomRecordAction) => Promise<CustomRecordAuthority>;
  categories?: () => Promise<Array<{ id: string; name: string }>> };
const authoritySchema = z.object({ actorId: z.string().min(1).max(180), sessionId: z.string().min(1).max(180), role: z.enum(["owner", "admin", "manager", "member", "client"]), canWrite: z.boolean().default(true) }).strict();
const categoriesSchema = z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u), name: z.string().min(1).max(80) }).strict()).max(100);
function context(tenantId: string, options: CustomRecordStoreOptions) {
  const root = definitionRoot(options.root), configPath = configurationDocumentPath(tenantId, root), path = customRecordsDocumentPath(tenantId, root), clock = options.now || Date.now, authorize = options.authorize, categories = options.categories;
  if (tenantId === "occasionally-odd" || typeof authorize !== "function") fail("CUSTOM_RECORDS_AUTHORITY", 403);
  return { tenantId, root, configPath, path, authorize, categories, now: () => { const at = clock(); if (!Number.isSafeInteger(at) || at < 1 || !Number.isFinite(new Date(at).getTime())) fail(); return at; } };
}
type Context = ReturnType<typeof context>;
async function permission(ctx: Context, objectId: string | null, action: CustomRecordAction) {
  const checked = authoritySchema.safeParse(await ctx.authorize(objectId, action)); if (!checked.success || action !== "view" && (!checked.data.canWrite || !["owner", "admin"].includes(checked.data.role))) fail("CUSTOM_RECORDS_AUTHORITY", 403); return checked.data;
}
function access(object: CustomObjectDefinition, actor: CustomRecordAuthority) {
  const permissions = object.rolePermissions[actor.role] || [], view = permissions.includes("view"), writable = actor.canWrite !== false && ["owner", "admin"].includes(actor.role) && compileCustomObject(object).state === "ready";
  return { view, create: view && writable && permissions.includes("create"), edit: view && writable && permissions.includes("edit"), archive: view && writable && permissions.includes("delete") };
}
function requireObject(configuration: OrganizationConfiguration | null, objectId: string, actor: CustomRecordAuthority, action: CustomRecordAction) {
  if (!CustomObjectId.safeParse(objectId).success) fail("CUSTOM_RECORDS_INPUT", 400);
  const object = configuration?.customObjects.find(value => value.id === objectId); if (!object || !access(object, actor).view) fail("CUSTOM_RECORDS_NOT_FOUND", 404);
  if (!access(object, actor)[action]) fail("CUSTOM_RECORDS_AUTHORITY", 403); return compileCustomObject(object);
}
async function configuration(ctx: Context) {
  const raw = await readDefinitionJson(ctx.configPath, 16 * 1024 * 1024); if (raw === null) return null;
  const parsed = OrganizationConfigurationSchema.safeParse((raw as { current?: unknown })?.current);
  if (!parsed.success || parsed.data.tenantId !== ctx.tenantId || new Set(parsed.data.customObjects.map(row => row.id)).size !== parsed.data.customObjects.length) fail();
  for (const object of parsed.data.customObjects) compileCustomObject(object); return parsed.data;
}
export async function readCustomRecordsDocument(tenantId: string, root?: string): Promise<CustomRecordsDocument | null> {
  const raw = await readDefinitionJson(customRecordsDocumentPath(tenantId, root), CUSTOM_RECORD_LIMITS.bytes); if (raw === null) return null;
  return validateStoredCustomRecords(raw, tenantId);
}
function validateStoredCustomRecords(raw: unknown, tenantId: string): CustomRecordsDocument {
  try { const rows = (raw as { records?: unknown })?.records; if (!Array.isArray(rows)) fail(); for (const row of rows) safeRecordValues(row?.values); } catch { fail(); }
  const parsed = CustomRecordsDocumentSchema.safeParse(raw); if (!parsed.success || parsed.data.tenantId !== tenantId || parsed.data.records.some(row => row.tenantId !== tenantId || Date.parse(row.updatedAt) < Date.parse(row.createdAt))
    || new Set(parsed.data.records.map(row => row.id)).size !== parsed.data.records.length || new Set(parsed.data.records.map(row => row.objectId + ":" + row.keyHash)).size !== parsed.data.records.length) fail();
  for (const row of parsed.data.records) safeRecordValues(row.values); return parsed.data;
}
export async function assertCustomRecordConfigurationChange(tenantId: string, before: OrganizationConfiguration | null, candidate: OrganizationConfiguration,
  options: { root?: string; gate: WorkspaceDefinitionGate }) {
  assertWorkspaceDefinitionGate(options.gate, tenantId, options.root);
  if (new Set(candidate.customObjects.map(row => row.id)).size !== candidate.customObjects.length) fail("CUSTOM_RECORDS_CONFLICT", 409);
  for (const object of candidate.customObjects) compileCustomObject(object);
  const data = await readCustomRecordsDocument(tenantId, options.root);
  for (const row of data?.records || []) {
    const previous = before?.customObjects.find(object => object.id === row.objectId), next = candidate.customObjects.find(object => object.id === row.objectId);
    if (!previous || !next || previous.lineageId !== row.lineageId || next.lineageId !== row.lineageId) fail("CUSTOM_RECORDS_CONFLICT", 409);
    // A field's stored meaning cannot change through a config edit or rollback.
    if (previous.fields.some(field => Object.hasOwn(row.values, field.id) && next.fields.find(value => value.id === field.id)?.type !== field.type)) fail("CUSTOM_RECORDS_CONFLICT", 409);
    try { validateCustomRecordValues(next, row.values, undefined, true); } catch { fail("CUSTOM_RECORDS_CONFLICT", 409); }
  }
}
function rowView(row: StoredCustomRecord, compiled: ReturnType<typeof compileCustomObject>) {
  if (row.lineageId !== compiled.object.lineageId) fail();
  try { validateCustomRecordValues(compiled.object, row.values, undefined, true); } catch { fail(); }
  const { lineageId: _lineage, creationDefinitionDigest: _creation, lastWriteDefinitionDigest: _last, keyHash: _key, contentHash: _content, ...view } = row;
  return { ...view, definitionDigest: compiled.digest };
}
async function categories(ctx: Context) {
  const checked = categoriesSchema.safeParse(ctx.categories ? await ctx.categories() : [{ id: "general", name: "General" }]);
  if (!checked.success || new Set(checked.data.map(row => row.id)).size !== checked.data.length || !checked.data.some(row => row.id === "general")) fail(); return checked.data;
}
async function operation<T>(ctx: Context, objectId: string | null, action: CustomRecordAction,
  work: (gate: WorkspaceDefinitionGate, actor: CustomRecordAuthority, configuration: OrganizationConfiguration | null) => Promise<T>) {
  const initial = await permission(ctx, objectId, action); let signature: string | null = null;
  const result = await withWorkspaceDefinitionGate({ tenantId: ctx.tenantId, root: ctx.root }, async gate => {
    const actor = await permission(ctx, objectId, action); if (actor.actorId !== initial.actorId || actor.sessionId !== initial.sessionId) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    const config = await configuration(ctx), value = await work(gate, actor, config);
    signature = definitionFileSignature(ctx.configPath); return value;
  });
  const final = await permission(ctx, objectId, action); if (final.actorId !== initial.actorId || final.sessionId !== initial.sessionId || final.role !== initial.role || final.canWrite !== initial.canWrite) fail("CUSTOM_RECORDS_AUTHORITY", 403);
  if (definitionFileSignature(ctx.configPath) !== signature) fail("CUSTOM_RECORDS_CONFLICT", 409); return result;
}
export async function listCustomRecordTypes(tenantId: string, options: CustomRecordStoreOptions) {
  const ctx = context(tenantId, options); return operation(ctx, null, "view", async (_gate, actor, config) => ({ configurationVersion: config?.version || 0,
    types: (config?.customObjects || []).filter(object => access(object, actor).view).map(object => { const compiled = compileCustomObject(object); return { objectId: object.id, singularLabel: object.singularLabel, pluralLabel: object.pluralLabel,
      definitionDigest: compiled.digest, definitionState: compiled.state, unsupportedFieldIds: compiled.unsupportedFieldIds, fields: object.fields.map(({ id, label, type, required, options, readOnly }) => ({ id, label, type, required, options, readOnly })), access: access(object, actor) }; }) }));
}
export async function listCustomRecordCategories(tenantId: string, options: CustomRecordStoreOptions) { const ctx = context(tenantId, options); return operation(ctx, null, "view", async () => categories(ctx)); }
type Cursor = { token: string; key: string; revision: number; offset: number; expires: number; monotonic: number };
const cursors = new Map<string, Cursor>();
function pruneCursors(at: number) { for (const [key, value] of cursors) if (value.expires <= at || value.monotonic <= performance.now()) cursors.delete(key); }
export async function listCustomRecords(tenantId: string, objectId: string, raw: unknown, options: CustomRecordStoreOptions) {
  const query = z.object({ limit: z.number().int().min(1).max(50).default(50), cursor: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u).optional(), archived: z.boolean().default(false) }).strict().safeParse(raw);
  if (!query.success) fail("CUSTOM_RECORDS_INPUT", 400); const fields = query.data, ctx = context(tenantId, options);
  return operation(ctx, objectId, "view", async (_gate, actor, config) => {
    const compiled = requireObject(config, objectId, actor, "view"), data = await readCustomRecordsDocument(tenantId, ctx.root), key = hash([ctx.root, tenantId, actor.actorId, actor.sessionId, objectId, compiled.digest, fields.categoryId || null, fields.archived, fields.limit]);
    pruneCursors(ctx.now()); const cursor = fields.cursor ? cursors.get(fields.cursor) : null;
    if (fields.cursor && (!cursor || cursor.key !== key || cursor.revision !== (data?.revision || 0))) fail("CUSTOM_RECORDS_CONFLICT", 409);
    const rows = (data?.records || []).filter(row => row.objectId === objectId && row.archived === fields.archived && (!fields.categoryId || row.categoryId === fields.categoryId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)), offset = cursor?.offset || 0;
    const selected = rows.slice(offset, offset + fields.limit); let nextCursor: string | null = null;
    if (cursor) cursors.delete(cursor.token);
    if (offset + selected.length < rows.length) { if (cursors.size >= 32) fail("CUSTOM_RECORDS_CAPACITY", 429); nextCursor = randomBytes(32).toString("base64url"); cursors.set(nextCursor, { token: nextCursor, key, revision: data?.revision || 0, offset: offset + selected.length, expires: ctx.now() + 60_000, monotonic: performance.now() + 60_000 }); }
    return { objectId, definitionDigest: compiled.digest, records: selected.map(row => rowView(row, compiled)), page: { nextCursor } };
  });
}
export async function getCustomRecord(tenantId: string, objectId: string, id: string, options: CustomRecordStoreOptions) {
  if (!CustomRecordId.safeParse(id).success) fail("CUSTOM_RECORDS_INPUT", 400); const ctx = context(tenantId, options);
  return operation(ctx, objectId, "view", async (_gate, actor, config) => { const compiled = requireObject(config, objectId, actor, "view"), row = (await readCustomRecordsDocument(tenantId, ctx.root))?.records.find(row => row.objectId === objectId && row.id === id);
    if (!row) fail("CUSTOM_RECORDS_NOT_FOUND", 404); return rowView(row, compiled); });
}
async function save(ctx: Context, gate: WorkspaceDefinitionGate, before: CustomRecordsDocument | null, records: StoredCustomRecord[], objectId: string, action: CustomRecordAction, expectedActor: CustomRecordAuthority, alsoEdit = false) {
  const value: CustomRecordsDocument = { schemaVersion: 1, tenantId: ctx.tenantId, revision: (before?.revision || 0) + 1, updatedAt: new Date(Math.max(ctx.now(), Date.parse(before?.updatedAt || "1970-01-01T00:00:00.000Z"), ...records.map(row => Date.parse(row.updatedAt)))).toISOString(), records };
  if (!Number.isSafeInteger(value.revision)) fail(); CustomRecordsDocumentSchema.parse(value);
  await writeDefinitionJson(gate, { tenantId: ctx.tenantId, root: ctx.root, path: ctx.path, value, limit: CUSTOM_RECORD_LIMITS.bytes,
    beforeCommit: async () => { const config = await configuration(ctx), actor = await permission(ctx, objectId, action); if (actor.actorId !== expectedActor.actorId || actor.sessionId !== expectedActor.sessionId || actor.role !== expectedActor.role) fail("CUSTOM_RECORDS_AUTHORITY", 403);
      const compiled = requireObject(config, objectId, actor, action); if (alsoEdit && !access(compiled.object, actor).edit) fail("CUSTOM_RECORDS_AUTHORITY", 403); },
    validatePending: raw => { const pending = validateStoredCustomRecords(raw, ctx.tenantId);
      if (![before?.revision || 0, (before?.revision || 0) + 1].includes(pending.revision) || before && pending.revision === before.revision && hash(pending) !== hash(before)) fail(); } });
}
export async function createCustomRecord(tenantId: string, objectId: string, raw: unknown, options: CustomRecordStoreOptions) {
  const parsed = CustomRecordCreateInput.safeParse(raw); if (!parsed.success) fail("CUSTOM_RECORDS_INPUT", 400); const fields = { ...parsed.data, values: safeRecordValues(parsed.data.values) }, ctx = context(tenantId, options);
  return operation(ctx, objectId, "create", async (gate, actor, config) => {
    const compiled = requireObject(config, objectId, actor, "create"); if (fields.expectedDefinitionDigest !== compiled.digest) fail("CUSTOM_RECORDS_CONFLICT", 409);
    const values = validateCustomRecordValues(compiled.object, fields.values), categoryId = fields.categoryId || "general";
    if (!(await categories(ctx)).some(row => row.id === categoryId)) fail("CUSTOM_RECORDS_INPUT", 400);
    const before = await readCustomRecordsDocument(tenantId, ctx.root), records = before?.records || [], keyHash = hash(["manual-custom-record-key-v1", tenantId, objectId, fields.idempotencyKey]), contentHash = hash([compiled.digest, fields.title, values, categoryId]), existing = records.find(row => row.objectId === objectId && row.keyHash === keyHash);
    if (existing) { if (existing.contentHash !== contentHash || existing.lineageId !== compiled.object.lineageId) fail("CUSTOM_RECORDS_CONFLICT", 409); return { record: rowView(existing, compiled), created: false }; }
    if (records.length >= CUSTOM_RECORD_LIMITS.records) fail("CUSTOM_RECORDS_CAPACITY", 409); const at = new Date(ctx.now()).toISOString();
    const row: StoredCustomRecord = { id: randomUUID(), tenantId, objectId, lineageId: compiled.object.lineageId!, version: 1, title: fields.title, values, categoryId, archived: false, createdAt: at, updatedAt: at, updatedBy: actor.actorId,
      creationDefinitionDigest: compiled.digest, lastWriteDefinitionDigest: compiled.digest, keyHash, contentHash };
    await save(ctx, gate, before, [...records, row], objectId, "create", actor); return { record: rowView(row, compiled), created: true };
  });
}
export async function patchCustomRecord(tenantId: string, objectId: string, id: string, raw: unknown, options: CustomRecordStoreOptions) {
  if (!CustomRecordId.safeParse(id).success) fail("CUSTOM_RECORDS_INPUT", 400); const parsed = CustomRecordPatchInput.safeParse(raw); if (!parsed.success) fail("CUSTOM_RECORDS_INPUT", 400);
  const fields = { ...parsed.data, ...(Object.hasOwn(parsed.data, "values") ? { values: safeRecordValues(parsed.data.values) } : {}) }, ctx = context(tenantId, options), action = Object.hasOwn(fields, "archived") ? "archive" : "edit";
  return operation(ctx, objectId, action, async (gate, actor, config) => {
    const compiled = requireObject(config, objectId, actor, action); if (Object.hasOwn(fields, "archived") && ["title", "values", "categoryId"].some(key => Object.hasOwn(fields, key)) && !access(compiled.object, actor).edit) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    if (fields.expectedDefinitionDigest !== compiled.digest) fail("CUSTOM_RECORDS_CONFLICT", 409);
    const before = await readCustomRecordsDocument(tenantId, ctx.root), row = before?.records.find(row => row.objectId === objectId && row.id === id);
    if (!before || !row) fail("CUSTOM_RECORDS_NOT_FOUND", 404); if (row.version !== fields.expectedVersion || row.lineageId !== compiled.object.lineageId || row.version === Number.MAX_SAFE_INTEGER) fail("CUSTOM_RECORDS_CONFLICT", 409);
    if (fields.categoryId && !(await categories(ctx)).some(category => category.id === fields.categoryId)) fail("CUSTOM_RECORDS_INPUT", 400);
    const values = Object.hasOwn(fields, "values") ? validateCustomRecordValues(compiled.object, fields.values, row.values) : row.values;
    const updated: StoredCustomRecord = { ...row, ...(fields.title !== undefined ? { title: fields.title } : {}), ...(fields.categoryId !== undefined ? { categoryId: fields.categoryId } : {}), ...(fields.archived !== undefined ? { archived: fields.archived } : {}), values,
      version: row.version + 1, updatedAt: new Date(Math.max(ctx.now(), Date.parse(row.updatedAt))).toISOString(), updatedBy: actor.actorId, lastWriteDefinitionDigest: compiled.digest };
    await save(ctx, gate, before, before.records.map(row => row.id === id ? updated : row), objectId, action, actor, action === "archive" && ["title", "values", "categoryId"].some(key => Object.hasOwn(fields, key))); return rowView(updated, compiled);
  });
}
export async function customRecordSummary(tenantId: string, options: CustomRecordStoreOptions) {
  const ctx = context(tenantId, options); return operation(ctx, null, "view", async (_gate, actor, config) => {
    const objects = (config?.customObjects || []).filter(object => access(object, actor).view), data = await readCustomRecordsDocument(tenantId, ctx.root), permitted = new Map(objects.map(object => [object.id, compileCustomObject(object)])), rows = (data?.records || []).filter(row => permitted.has(row.objectId));
    return { types: objects.map(object => { const records = rows.filter(row => row.objectId === object.id); return { objectId: object.id, singularLabel: object.singularLabel, pluralLabel: object.pluralLabel, total: records.length, archived: records.filter(row => row.archived).length }; }),
      recent: rows.filter(row => !row.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)).slice(0, 20).map(row => rowView(row, permitted.get(row.objectId)!)), updatedAt: data?.updatedAt || "1970-01-01T00:00:00.000Z" };
  });
}

export type CustomRecordAnalyticsAccess = { role?: string; actorId?: string; sessionId?: string };
export type CustomRecordAnalyticsType = Readonly<{ reference: string; definitionDigest: string; label: string;
  active: number; archived: number; created: readonly Readonly<{ date: string; value: number }>[] }>;
export type CustomRecordAnalyticsSnapshot = Readonly<{ tenantId: string; observedAt: string; types: readonly CustomRecordAnalyticsType[];
  refreshAuthority(): Promise<void>; assertCurrent(access: CustomRecordAnalyticsAccess): void }>;

/** Aggregate-only issued view. Record values, titles, row IDs and actors never
 * leave this reader. The definition gate gives one complete bounded dataset;
 * final synchronous fences keep that exact dataset/authority through other I/O. */
export async function readCustomRecordAnalyticsSnapshot(tenantId: string, options: CustomRecordStoreOptions): Promise<CustomRecordAnalyticsSnapshot> {
  const ctx = context(tenantId, options), canonical = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
  const directorySignature = (path: string): string | null => {
    try {
      const info = lstatSync(path); assertDefinitionDirectorySync(path);
      if (!info.isDirectory() || info.isSymbolicLink() || canonical(realpathSync(path)) !== canonical(path)) fail();
      return JSON.stringify([info.dev, info.ino]);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; assertDefinitionDirectorySync(ctx.root); return null; }
  };
  let issuedActor: CustomRecordAuthority | null = null, signatures: { config: string | null; data: string | null; root: string | null; dataRoot: string | null } | null = null;
  const initial = await permission(ctx, null, "view");
  const aggregate = await withWorkspaceDefinitionGate({ tenantId, root: ctx.root }, async () => {
    const actor = await permission(ctx, null, "view");
    if (actor.actorId !== initial.actorId || actor.sessionId !== initial.sessionId || actor.role !== initial.role || actor.canWrite !== initial.canWrite) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    const captured = { config: definitionFileSignature(ctx.configPath), data: definitionFileSignature(ctx.path),
      root: directorySignature(ctx.root), dataRoot: directorySignature(dirname(ctx.path)) };
    const config = await configuration(ctx);
    const at = ctx.now();
    if (config && Date.parse(config.updatedAt) > at) fail();
    const data = await readCustomRecordsDocument(tenantId, ctx.root);
    if (!config && data?.records.length) fail();
    if (data && Date.parse(data.updatedAt) > at) fail();
    const types: CustomRecordAnalyticsType[] = [];
    for (const object of config?.customObjects || []) {
      if (!access(object, actor).view || !object.lineageId) continue;
      const compiled = compileCustomObject(object), rows = (data?.records || []).filter(row => row.objectId === object.id);
      const byDate = new Map<string, number>(); let archived = 0;
      for (const row of rows) {
        rowView(row, compiled);
        if (Date.parse(row.createdAt) > at || Date.parse(row.updatedAt) > at) fail();
        const date = new Date(row.createdAt).toISOString().slice(0, 10);
        byDate.set(date, (byDate.get(date) || 0) + 1); archived += Number(row.archived);
      }
      types.push(Object.freeze({ reference: "crobj_" + hash(["custom-record-analytics-v1", tenantId, object.id, object.lineageId]),
        definitionDigest: compiled.digest, label: object.pluralLabel, active: rows.length - archived, archived,
        created: Object.freeze([...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => Object.freeze({ date, value }))) }));
    }
    issuedActor = Object.freeze({ ...actor });
    if (definitionFileSignature(ctx.configPath) !== captured.config || definitionFileSignature(ctx.path) !== captured.data
      || directorySignature(ctx.root) !== captured.root || directorySignature(dirname(ctx.path)) !== captured.dataRoot) fail("CUSTOM_RECORDS_CONFLICT", 409);
    signatures = captured;
    return { observedAt: new Date(at).toISOString(), types: Object.freeze(types) };
  });
  const actor = issuedActor as CustomRecordAuthority | null, before = signatures as { config: string | null; data: string | null; root: string | null; dataRoot: string | null } | null;
  if (!actor || !before) fail();
  const final = await permission(ctx, null, "view");
  if (final.actorId !== actor.actorId || final.sessionId !== actor.sessionId || final.role !== actor.role || final.canWrite !== actor.canWrite) fail("CUSTOM_RECORDS_AUTHORITY", 403);
  if (definitionFileSignature(ctx.configPath) !== before.config || definitionFileSignature(ctx.path) !== before.data
    || directorySignature(ctx.root) !== before.root || directorySignature(dirname(ctx.path)) !== before.dataRoot) fail("CUSTOM_RECORDS_CONFLICT", 409);
  let refreshed = false;
  const assertCurrent = (access: CustomRecordAnalyticsAccess) => {
    if (!refreshed || access.actorId !== actor.actorId || access.sessionId !== actor.sessionId || access.role !== actor.role
      || definitionFileSignature(ctx.configPath) !== before.config || definitionFileSignature(ctx.path) !== before.data
      || directorySignature(ctx.root) !== before.root || directorySignature(dirname(ctx.path)) !== before.dataRoot) fail("CUSTOM_RECORDS_CONFLICT", 409);
  };
  const snapshot: CustomRecordAnalyticsSnapshot = Object.freeze({ tenantId, ...aggregate,
    async refreshAuthority() {
      const current = await permission(ctx, null, "view");
      if (current.actorId !== actor.actorId || current.sessionId !== actor.sessionId || current.role !== actor.role || current.canWrite !== actor.canWrite) fail("CUSTOM_RECORDS_AUTHORITY", 403);
      refreshed = true; assertCurrent({ actorId: current.actorId, sessionId: current.sessionId, role: current.role });
    }, assertCurrent });
  return snapshot;
}
