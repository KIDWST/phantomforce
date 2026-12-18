import { createHash } from "node:crypto";
import { z } from "zod";
import { CustomObjectSchema } from "../customization/schemas.js";
import { definitionFailure as fail } from "../customization/definition-gate.js";

export const CUSTOM_RECORD_LIMITS = Object.freeze({ records: 5000, bytes: 16 * 1024 * 1024, valuesBytes: 64 * 1024, page: 50, recent: 20 });
export const CustomObjectId = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u).refine(value => !["constructor", "prototype"].includes(value));
export const CustomRecordId = z.string().uuid();
export const CustomRecordDigest = z.string().regex(/^[a-f0-9]{64}$/u);
export const CustomRecordCategory = z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u);
const line = (max: number, min = 0) => z.string().min(min).max(max).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const prose = z.string().max(6000).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const scalar = z.union([prose, z.number().finite().min(-1e15).max(1e15), z.boolean(), z.null(), z.array(line(6000, 1)).max(50).refine(value => new Set(value).size === value.length)]);
export const CustomRecordValues = z.record(z.string(), scalar).superRefine((value, ctx) => {
  if (Object.keys(value).length > 80 || Object.keys(value).some(key => !CustomObjectId.safeParse(key).success) || Buffer.byteLength(JSON.stringify(value)) > CUSTOM_RECORD_LIMITS.valuesBytes) ctx.addIssue({ code: "custom", message: "Invalid record values." });
});
export function safeRecordValues(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))
    || Object.keys(raw).some(key => ["__proto__", "constructor", "prototype"].includes(key))) fail("CUSTOM_RECORDS_INPUT", 400);
  const parsed = CustomRecordValues.safeParse(raw); if (!parsed.success) fail("CUSTOM_RECORDS_INPUT", 400); return parsed.data;
}
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER), stamp = z.string().datetime();
export const StoredCustomRecordSchema = z.object({ id: CustomRecordId, tenantId: z.string(), objectId: CustomObjectId, lineageId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  version: positive, title: line(180, 1).refine(value => !!value.trim()), values: CustomRecordValues, categoryId: CustomRecordCategory, archived: z.boolean(), createdAt: stamp, updatedAt: stamp,
  updatedBy: line(180, 1), creationDefinitionDigest: CustomRecordDigest, lastWriteDefinitionDigest: CustomRecordDigest, keyHash: CustomRecordDigest, contentHash: CustomRecordDigest }).strict();
export const CustomRecordsDocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.string(), revision: positive, updatedAt: stamp, records: z.array(StoredCustomRecordSchema).max(CUSTOM_RECORD_LIMITS.records) }).strict();
export type StoredCustomRecord = z.infer<typeof StoredCustomRecordSchema>;
export type CustomRecordsDocument = z.infer<typeof CustomRecordsDocumentSchema>;
export type CustomObjectDefinition = z.infer<typeof CustomObjectSchema>;
export const CustomRecordCreateInput = z.object({ expectedDefinitionDigest: CustomRecordDigest, idempotencyKey: line(180, 8), title: line(180, 1).refine(value => !!value.trim()), values: z.unknown(), categoryId: CustomRecordCategory.optional() }).strict();
export const CustomRecordPatchInput = z.object({ expectedDefinitionDigest: CustomRecordDigest, expectedVersion: positive, title: line(180, 1).refine(value => !!value.trim()).optional(), values: z.unknown().optional(), categoryId: CustomRecordCategory.optional(), archived: z.boolean().optional() }).strict()
  .refine(value => ["title", "values", "categoryId", "archived"].some(key => Object.hasOwn(value, key)));
const supported = new Set(["short_text", "long_text", "number", "currency", "percentage", "date", "datetime", "checkbox", "select", "multi_select", "email", "phone", "url", "status"]);
export function canonicalRecordHash(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical) : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : item;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export function compileCustomObject(object: CustomObjectDefinition) {
  const fields = object.fields, unsupportedFieldIds = fields.filter(field => !supported.has(field.type) || field.required && field.readOnly).map(field => field.id);
  const invalid = !CustomObjectId.safeParse(object.id).success || new Set(fields.map(field => field.id)).size !== fields.length || fields.some(field => !CustomObjectId.safeParse(field.id).success || new Set(field.options).size !== field.options.length)
    || Object.keys(object.rolePermissions).some(role => !["owner", "admin", "manager", "member", "client"].includes(role));
  if (invalid) fail();
  return { object, digest: canonicalRecordHash(["workspace-custom-object-v1", object]), unsupportedFieldIds,
    state: (!object.lineageId || unsupportedFieldIds.length ? "read_only" : "ready") as "read_only" | "ready" };
}
type Value = z.infer<typeof scalar>;
function fieldValue(field: CustomObjectDefinition["fields"][number], value: Value): Value {
  const empty = value === null || value === "" || Array.isArray(value) && !value.length;
  if (empty) { if (field.required) fail("CUSTOM_RECORDS_INPUT", 400); return value; }
  switch (field.type) {
    case "short_text": if (typeof value !== "string" || value.length > 240 || /[\r\n]/u.test(value)) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "long_text": if (typeof value !== "string") fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "number": case "currency": case "percentage": if (typeof value !== "number") fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "checkbox": if (typeof value !== "boolean") fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "date": if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || !Number.isFinite(Date.parse(value + "T00:00:00Z")) || new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "datetime": if (typeof value !== "string" || !z.string().datetime({ offset: true }).safeParse(value).success || !Number.isFinite(Date.parse(value))) fail("CUSTOM_RECORDS_INPUT", 400); return new Date(value).toISOString();
    case "select": case "status": if (typeof value !== "string" || !field.options.includes(value)) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "multi_select": if (!Array.isArray(value) || value.some(entry => !field.options.includes(entry))) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "email": if (typeof value !== "string" || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "phone": if (typeof value !== "string" || value.length > 80 || /[\r\n]/u.test(value)) fail("CUSTOM_RECORDS_INPUT", 400); break;
    case "url": { if (typeof value !== "string" || value.length > 2048) fail("CUSTOM_RECORDS_INPUT", 400); try { const url = new URL(value); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) fail("CUSTOM_RECORDS_INPUT", 400); } catch { fail("CUSTOM_RECORDS_INPUT", 400); } break; }
    default: fail("CUSTOM_RECORDS_INPUT", 400);
  }
  return value;
}
export function validateCustomRecordValues(definition: CustomObjectDefinition, raw: unknown, previous?: Record<string, Value>, stored = false) {
  const values = safeRecordValues(raw), output: Record<string, Value> = Object.create(null), fields = new Map(definition.fields.map(field => [field.id, field]));
  for (const [id, value] of Object.entries(values)) { const field = fields.get(id); if (!field || !stored && field.readOnly) fail("CUSTOM_RECORDS_INPUT", 400); output[id] = fieldValue(field, value); }
  if (!stored && previous) for (const field of definition.fields) if (field.readOnly && Object.hasOwn(previous, field.id)) output[field.id] = previous[field.id];
  for (const field of definition.fields) { const value = output[field.id]; if (field.required && (!Object.hasOwn(output, field.id) || value === null || value === "" || Array.isArray(value) && !value.length)) fail("CUSTOM_RECORDS_INPUT", 400); }
  return safeRecordValues(output);
}
