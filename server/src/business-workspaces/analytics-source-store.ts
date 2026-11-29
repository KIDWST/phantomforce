/** Workspace custom analytics. No provider secrets, URL fetching or transport.
 * All callers bind tenant/actor first; authorization is rechecked under the
 * writer gate before commit and before returning a durable receipt. */
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import type { Stats } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { businessError, validBusinessTenant } from "./business-scope.js";

const text = (max: number) => z.string().trim().max(max).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const label = text(120).refine(value => value.length > 0);
const reference = z.string().min(1).max(300).regex(/^[\x21-\x7e]+$/u);
const stamp = z.string().datetime({ offset: true });
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => {
  const instant = new Date(value + "T00:00:00.000Z"); return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
});
export const AnalyticsSourceUnit = z.enum(["count", "dollars", "percent"]);
export const AnalyticsSourceDefinition = z.discriminatedUnion("kind", [z.object({ kind: z.literal("manual"), semantics: z.enum(["snapshot", "daily_total"]).default("snapshot") }).strict(),
  z.object({ kind: z.literal("linked"), adapterId: reference, reference, metric: reference, bindingVersion: reference, semantics: z.enum(["snapshot", "daily_total"]) }).strict()]);
export const AnalyticsSourceCreate = z.object({ label, description: text(1000).default(""), unit: AnalyticsSourceUnit, definition: AnalyticsSourceDefinition, idempotencyKey: reference.optional() }).strict();
export const AnalyticsSourcePatch = z.object({ expectedVersion: version.refine(value => value > 0), label: label.optional(), description: text(1000).optional(), archived: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 1);
export const AnalyticsSourcePointInput = z.object({ expectedVersion: version.refine(value => value > 0), value: z.number().finite().min(-1e15).max(1e15), note: text(1000).default("") }).strict();
const pointSchema = z.object({ date, value: z.number().finite().min(-1e15).max(1e15), note: text(1000), provenance: z.enum(["manual", "browser_import"]), recordedAt: stamp, recordedBy: reference }).strict();
const sourceSchema = z.object({ id: z.string().regex(/^asrc_[a-f0-9]{40}$/u), tenantId: reference, version: version.refine(value => value > 0), label, description: text(1000), unit: AnalyticsSourceUnit,
  definition: AnalyticsSourceDefinition, archived: z.boolean(), createdAt: stamp, updatedAt: stamp, updatedBy: reference, points: z.array(pointSchema).max(1000), importRef: z.object({ legacyId: reference, digest: z.string().regex(/^[a-f0-9]{64}$/u) }).strict().nullable() }).strict();
const receiptSchema = z.object({ key: reference, digest: z.string().regex(/^[a-f0-9]{64}$/u), sourceIds: z.array(sourceSchema.shape.id).max(64) }).strict();
const docSchema = z.object({ schemaVersion: z.literal(1), tenantId: reference, revision: version, updatedAt: stamp, sources: z.array(sourceSchema).max(64), receipts: z.array(receiptSchema).max(512) }).strict();
export type AnalyticsCustomSource = z.infer<typeof sourceSchema>;
export type AnalyticsManualPoint = z.infer<typeof pointSchema>;
type Document = z.infer<typeof docSchema>;
export type AnalyticsSourceStoreOptions = { root?: string; now?: () => number; authorize: () => true | Promise<true> };
export const ANALYTICS_SOURCE_LIMITS = Object.freeze({ sources: 64, pointsPerSource: 1000, totalPoints: 8192, receipts: 512 });
const maxBytes = 16 * 1024 * 1024;
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/analytics-sources");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const codeRoots = [repoRoot, resolve(repoRoot, "../phantomforce-current"), resolve(repoRoot, "../../deployments/phantomforce-live")];
const publicRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(name => resolve(root, name)));
const canonical = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
function assertPrivateLocation(root: string) {
  const target = canonical(root);
  if (codeRoots.some(code => target === canonical(code)) || publicRoots.some(base => target === canonical(base) || target.startsWith(canonical(base) + sep))) fail("ANALYTICS_SOURCE_PRIVATE_ROOT", "Analytics storage must use a server-private directory.", 503);
}
async function privateRoot(root: string) {
  assertPrivateLocation(root); let target = resolve(root);
  while (true) {
    try { const actual = await realpath(target), info = await lstat(actual); if (!info.isDirectory() || info.isSymbolicLink()) fail("ANALYTICS_SOURCE_PRIVATE_ROOT", "Analytics storage must use a regular private directory.", 503);
      const resolvedRoot = resolve(actual, relative(target, root)); assertPrivateLocation(resolvedRoot);
      // Served directories may themselves be durable junctions. Compare their
      // current real locations too; an outside spelling does not make them private.
      for (const base of [...codeRoots, ...publicRoots]) {
        let served: string; try { served = canonical(await realpath(base)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
        if (canonical(resolvedRoot) === served || publicRoots.includes(base) && canonical(resolvedRoot).startsWith(served + sep)) fail("ANALYTICS_SOURCE_PRIVATE_ROOT", "Analytics storage must use a server-private directory.", 503);
      }
      return resolvedRoot; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(target); if (parent === target) fail("ANALYTICS_SOURCE_PRIVATE_ROOT", "Analytics storage must use a regular private directory.", 503); target = parent;
  }
}
const regular = (info: Stats) => info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size <= maxBytes;
const sameLeaf = (left: Stats, right: Stats) => regular(right) && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
const queues = new Map<string, Promise<unknown>>();
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fail(code: string, message: string, status = 409): never { throw businessError(code, message, status); }
function checked<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.output<T> { const parsed = schema.safeParse(raw); if (!parsed.success) fail("ANALYTICS_SOURCE_INPUT", "Check the analytics source fields.", 400); return parsed.data; }
export function analyticsSourceDocumentPath(tenantId: string, root?: string) {
  if (!validBusinessTenant(tenantId) || tenantId === "occasionally-odd") fail("INVALID_BUSINESS_SCOPE", "Choose a valid business workspace.", 400);
  const base = resolve(root || process.env.PHANTOMFORCE_ANALYTICS_SOURCES_DIR || defaultRoot); assertPrivateLocation(base);
  return resolve(base, digest(["analytics-sources-v1", tenantId]) + ".json");
}
function context(tenantId: string, options: AnalyticsSourceStoreOptions) {
  const path = analyticsSourceDocumentPath(tenantId, options.root), authorize = options.authorize, now = options.now || Date.now;
  if (typeof authorize !== "function") fail("ANALYTICS_SOURCE_AUTHORITY", "Current business access is required.", 403);
  const at = () => { const time = now(); if (!Number.isSafeInteger(time) || time < 1 || !Number.isFinite(new Date(time).getTime())) fail("ANALYTICS_SOURCE_CLOCK", "Analytics storage is unavailable.", 503); return new Date(time).toISOString(); };
  const authorizeCurrent = async () => { if (await authorize() !== true) fail("ANALYTICS_SOURCE_AUTHORITY", "Current business access is required.", 403); };
  return { path, tenantId, authorize: authorizeCurrent, at, observed: null as Stats | null, resolvedRoot: "" };
}
type Context = ReturnType<typeof context>;
async function assertRoot(ctx: Context) {
  const chosen = await privateRoot(dirname(ctx.path));
  if (ctx.resolvedRoot && canonical(chosen) !== canonical(ctx.resolvedRoot)) fail("ANALYTICS_SOURCE_PRIVATE_ROOT", "Analytics storage location changed. Administrator review is required.", 503);
  ctx.resolvedRoot = chosen;
}
function validate(value: unknown, ctx: Context): Document {
  const parsed = docSchema.safeParse(value); if (!parsed.success) fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage needs administrator review. Saved sources were preserved.", 503);
  const doc = parsed.data, ids = new Set<string>(), receipts = new Set<string>();
  if (doc.tenantId !== ctx.tenantId || doc.sources.some(source => source.tenantId !== ctx.tenantId || ids.has(source.id) || !ids.add(source.id)
    || (source.definition.kind === "linked" && source.points.length > 0) || new Set(source.points.map(point => point.date)).size !== source.points.length
    || (source.unit === "percent" && source.definition.semantics !== "snapshot")
    || source.points.some((point, index) => index > 0 && point.date <= source.points[index - 1].date))
    || doc.receipts.some(receipt => receipts.has(receipt.key) || !receipts.add(receipt.key) || receipt.sourceIds.some(id => !ids.has(id)))) fail("ANALYTICS_SOURCE_SCOPE", "Analytics scope needs administrator review. Saved sources were preserved.", 503);
  if (doc.sources.reduce((sum, source) => sum + source.points.length, 0) > ANALYTICS_SOURCE_LIMITS.totalPoints) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics capacity was reached. No values were removed.");
  return doc;
}
async function read(ctx: Context): Promise<Document> {
  let handle, existed = false;
  try {
    await assertRoot(ctx); const file = resolve(ctx.resolvedRoot, basename(ctx.path)), info = await lstat(file); existed = true;
    if (!regular(info)) fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage must be a bounded regular private file.", 503);
    handle = await open(file, "r"); if (!sameLeaf(info, await handle.stat())) fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage changed during reading.", 503);
    const chunks: Buffer[] = []; let size = 0;
    while (true) { const bytes = Buffer.alloc(65536), result = await handle.read(bytes, 0, bytes.length, null); if (!result.bytesRead) break; size += result.bytesRead; if (size > maxBytes) fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage exceeded its bounded format.", 503); chunks.push(bytes.subarray(0, result.bytesRead)); }
    if (!sameLeaf(info, await handle.stat()) || !sameLeaf(info, await lstat(file))) fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage changed during reading.", 503); await assertRoot(ctx);
    ctx.observed = info; return validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))), ctx);
  } catch (error) { if (!existed && (error as NodeJS.ErrnoException).code === "ENOENT") { ctx.observed = null; return { schemaVersion: 1, tenantId: ctx.tenantId, revision: 0, updatedAt: ctx.at(), sources: [], receipts: [] }; }
    if (String((error as { code?: string }).code).startsWith("ANALYTICS_SOURCE_")) throw error;
    return fail("ANALYTICS_SOURCE_STORAGE", "Analytics storage needs administrator review. Saved sources were preserved.", 503);
  } finally { await handle?.close(); }
}
async function lock(path: string) {
  const deadline = performance.now() + 5000;
  while (true) { try { const handle = await open(path + ".lock", "wx", 0o600); try { await handle.writeFile(JSON.stringify({ pid: process.pid })); } catch (error) { await handle.close(); await unlink(path + ".lock").catch(() => {}); throw error; } return async () => { await handle.close(); await unlink(path + ".lock"); }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("ANALYTICS_SOURCE_BUSY", "Analytics sources are busy. Retry shortly.", 503); await delay(20); } }
}
async function mutate<T>(ctx: Context, action: (doc: Document) => T): Promise<T> {
  await ctx.authorize(); const prior = queues.get(ctx.path) || Promise.resolve();
  const current = prior.catch(() => {}).then(async () => { await assertRoot(ctx); await mkdir(ctx.resolvedRoot, { recursive: true, mode: 0o700 }); await assertRoot(ctx); const file = resolve(ctx.resolvedRoot, basename(ctx.path)), release = await lock(file), pending = file + ".pending";
    try {
      await ctx.authorize(); const doc = await read(ctx), before = JSON.stringify(doc), result = action(doc);
      if (JSON.stringify(doc) !== before) {
        if (doc.revision >= Number.MAX_SAFE_INTEGER) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics revision capacity was reached."); doc.revision++; doc.updatedAt = ctx.at(); validate(doc, ctx);
        const serialized = JSON.stringify(doc); if (Buffer.byteLength(serialized) > maxBytes) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics capacity was reached. No values were removed.");
        await unlink(pending).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
        const handle = await open(pending, "wx", 0o600); try { await handle.writeFile(serialized); await handle.sync(); } finally { await handle.close(); }
        await ctx.authorize(); await assertRoot(ctx);
        let currentLeaf: Stats | null = null; try { currentLeaf = await lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        if (ctx.observed ? !currentLeaf || !sameLeaf(ctx.observed, currentLeaf) : currentLeaf !== null) fail("ANALYTICS_SOURCE_CONFLICT", "Analytics storage changed before saving. Refresh and review the saved source.");
        await rename(pending, file);
      }
      await ctx.authorize(); return structuredClone(result);
    } finally { await unlink(pending).catch(() => {}); await release(); }
  }); queues.set(ctx.path, current);
  try { return await current; } finally { if (queues.get(ctx.path) === current) queues.delete(ctx.path); }
}
const sourceById = (doc: Document, id: string) => { const source = doc.sources.find(row => row.id === id); if (!source) fail("ANALYTICS_SOURCE_NOT_FOUND", "This source is not in this workspace.", 404); return source; };
function expectVersion(source: AnalyticsCustomSource, expected: number) { if (source.version !== expected) fail("ANALYTICS_SOURCE_CONFLICT", "This source changed. Refresh before saving."); }
function bump(source: AnalyticsCustomSource, actor: string, ctx: Context) { if (source.version >= Number.MAX_SAFE_INTEGER) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics revision capacity was reached."); source.version++; source.updatedAt = ctx.at(); source.updatedBy = actor; }
export async function listAnalyticsSources(tenantId: string, options: AnalyticsSourceStoreOptions) { const ctx = context(tenantId, options); await ctx.authorize(); const doc = await read(ctx); await ctx.authorize(); return { revision: doc.revision, updatedAt: doc.updatedAt, sources: doc.sources }; }
export async function createAnalyticsSource(tenantId: string, raw: unknown, actorInput: string, options: AnalyticsSourceStoreOptions) {
  const fields = checked(AnalyticsSourceCreate, raw), actor = checked(reference, actorInput), ctx = context(tenantId, options), fingerprint = digest({ ...fields, idempotencyKey: undefined });
  if (fields.unit === "percent" && fields.definition.semantics !== "snapshot") fail("ANALYTICS_SOURCE_INPUT", "Percent values use snapshot semantics and are never summed.", 400);
  return mutate(ctx, doc => {
    const receipt = fields.idempotencyKey && doc.receipts.find(row => row.key === fields.idempotencyKey);
    if (receipt) { if (receipt.digest !== fingerprint) fail("ANALYTICS_SOURCE_CONFLICT", "This retry key was already used for different source data."); return { source: sourceById(doc, receipt.sourceIds[0]), created: false }; }
    if (doc.sources.length >= 64 || fields.idempotencyKey && doc.receipts.length >= 512) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics source capacity was reached. Existing sources were preserved.");
    const at = ctx.at(), source: AnalyticsCustomSource = { id: "asrc_" + digest([tenantId, randomUUID()]).slice(0, 40), tenantId, version: 1, label: fields.label, description: fields.description, unit: fields.unit, definition: fields.definition, archived: false, createdAt: at, updatedAt: at, updatedBy: actor, points: [], importRef: null };
    doc.sources.push(source); if (fields.idempotencyKey) doc.receipts.push({ key: fields.idempotencyKey, digest: fingerprint, sourceIds: [source.id] }); return { source, created: true };
  });
}
export async function patchAnalyticsSource(tenantId: string, id: string, raw: unknown, actorInput: string, options: AnalyticsSourceStoreOptions) {
  const fields = checked(AnalyticsSourcePatch, raw), actor = checked(reference, actorInput), ctx = context(tenantId, options);
  return mutate(ctx, doc => { const source = sourceById(doc, id); expectVersion(source, fields.expectedVersion); const { expectedVersion: _version, ...changes } = fields; Object.assign(source, changes); bump(source, actor, ctx); return source; });
}
export async function putAnalyticsSourcePoint(tenantId: string, id: string, dateInput: string, raw: unknown, actorInput: string, options: AnalyticsSourceStoreOptions) {
  const fields = checked(AnalyticsSourcePointInput, raw), day = checked(date, dateInput), actor = checked(reference, actorInput), ctx = context(tenantId, options);
  if (day > ctx.at().slice(0, 10)) fail("ANALYTICS_SOURCE_INPUT", "Recorded values cannot have a future date.", 400);
  return mutate(ctx, doc => { const source = sourceById(doc, id); expectVersion(source, fields.expectedVersion); if (source.archived || source.definition.kind !== "manual") fail("ANALYTICS_SOURCE_READ_ONLY", "Only active manual sources accept recorded values.");
    const index = source.points.findIndex(point => point.date === day); if (index < 0 && source.points.length >= 1000) fail("ANALYTICS_SOURCE_CAPACITY", "This source reached its dated value capacity. Existing values were preserved.");
    const point: AnalyticsManualPoint = { date: day, value: fields.value, note: fields.note, provenance: "manual", recordedAt: ctx.at(), recordedBy: actor };
    if (index < 0) source.points.push(point); else source.points[index] = point; source.points.sort((left, right) => left.date.localeCompare(right.date)); bump(source, actor, ctx); return { source, point };
  });
}
export const AnalyticsSourceImport = z.object({ reviewed: z.literal(true), idempotencyKey: reference, sources: z.array(z.object({ legacyId: reference, label, unit: AnalyticsSourceUnit,
  points: z.array(z.object({ date, value: z.number().finite().min(-1e15).max(1e15) }).strict()).max(1000) }).strict()).min(1).max(64) }).strict();
export async function importAnalyticsSources(tenantId: string, raw: unknown, actorInput: string, options: AnalyticsSourceStoreOptions) {
  const fields = checked(AnalyticsSourceImport, raw), actor = checked(reference, actorInput), ctx = context(tenantId, options), fingerprint = digest(fields.sources);
  if (new Set(fields.sources.map(source => source.legacyId)).size !== fields.sources.length || fields.sources.some(source => new Set(source.points.map(point => point.date)).size !== source.points.length || source.points.some(point => point.date > ctx.at().slice(0, 10)))) fail("ANALYTICS_SOURCE_INPUT", "Review unique browser sources and valid dated values before importing.", 400);
  return mutate(ctx, doc => {
    const receipt = doc.receipts.find(row => row.key === fields.idempotencyKey);
    if (receipt) { if (receipt.digest !== fingerprint) fail("ANALYTICS_SOURCE_CONFLICT", "This import retry contains different browser records."); return { sources: receipt.sourceIds.map(id => sourceById(doc, id)), created: 0 }; }
    if (doc.receipts.length >= 512) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics import receipt capacity was reached.");
    const imported: AnalyticsCustomSource[] = []; let created = 0;
    for (const input of fields.sources) {
      const inputDigest = digest({ label: input.label, unit: input.unit, points: input.points }), previous = doc.sources.find(source => source.importRef?.legacyId === input.legacyId);
      if (previous) { if (previous.importRef?.digest !== inputDigest) fail("ANALYTICS_SOURCE_CONFLICT", "This browser source was already imported with different values. Review its shared copy."); imported.push(previous); continue; }
      if (doc.sources.length >= 64) fail("ANALYTICS_SOURCE_CAPACITY", "Analytics source capacity was reached. Browser originals are unchanged.");
      const at = ctx.at(), source: AnalyticsCustomSource = { id: "asrc_" + digest([tenantId, "browser-import", input.legacyId]).slice(0, 40), tenantId, version: 1, label: input.label, description: "Reviewed browser import. Values were recorded manually.", unit: input.unit, definition: { kind: "manual", semantics: "snapshot" }, archived: false,
        createdAt: at, updatedAt: at, updatedBy: actor, points: input.points.map(point => ({ ...point, note: "", provenance: "browser_import" as const, recordedAt: at, recordedBy: actor })).sort((left, right) => left.date.localeCompare(right.date)), importRef: { legacyId: input.legacyId, digest: inputDigest } };
      doc.sources.push(source); imported.push(source); created++;
    }
    doc.receipts.push({ key: fields.idempotencyKey, digest: fingerprint, sourceIds: imported.map(source => source.id) }); return { sources: imported, created };
  });
}
