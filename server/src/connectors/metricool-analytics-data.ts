/** Provider JSON stays data. No prose extraction, zero filling, sums, inferred
 * dates or units, or browser-import provenance are used for Metricool reports. */
import { parseStrictSocialJson } from "./legacy-social-json.js";
import type { MetricoolReadResult, MetricoolReadTool } from "./metricool-mcp-client.js";
import type { MetricoolArtifact, MetricoolBrand } from "./metricool-store.js";

export class MetricoolDataError extends Error {
  readonly code = "METRICOOL_DATA_FORMAT";
  readonly statusCode = 503;
  constructor() { super("Metricool's returned data could not be read safely. Saved analytics were preserved."); }
}
const fail = (): never => { throw new MetricoolDataError(); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, maximum = 180) => typeof value === "string" && value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : null;
export function metricoolData(result: MetricoolReadResult): unknown {
  let data: unknown;
  if (result.structuredContent !== undefined && result.structuredContent !== null) data = result.structuredContent;
  else {
    const parts = result.content.filter(part => part.type === "text");
    if (parts.length !== 1 || parts[0]!.text.length > 2 * 1024 * 1024) return fail();
    try { data = parseStrictSocialJson(parts[0]!.text); } catch { return fail(); }
  }
  if (object(data) && (data.ok === false || data.success === false || data.error)) return fail();
  return data;
}
function arrayIn(value: unknown, keys: string[], depth = 0): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!object(value) || depth > 4) return null;
  for (const key of keys) if (Object.hasOwn(value, key)) { const rows = arrayIn(value[key], keys, depth + 1); if (rows) return rows; }
  return null;
}
export function metricoolBrands(value: unknown): MetricoolBrand[] {
  const rows = arrayIn(value, ["brands", "data", "result", "results", "items"]);
  if (!rows || rows.length > 100) return fail();
  const brands = rows.map(row => {
    if (!object(row)) return fail();
    const rawId = row.brandId ?? row.blogId ?? row.brand_id ?? row.blog_id ?? row.id;
    const id = typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : text(rawId);
    const name = text(row.label ?? row.name ?? row.title ?? row.blogName ?? row.brandName ?? row.blog_name, 300);
    if (!id || !name) return fail();
    const timezone = typeof row.timezone === "string" && row.timezone.length <= 100 ? row.timezone : undefined;
    if (timezone) { try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(); } catch { return fail(); } }
    // A brand contains multiple linked networks. Missing inventory is unknown,
    // not proof of a disconnected account; never expose provider account IDs.
    const networkKeys = { instagram: "instagramData", facebook: "facebookData", youtube: "youtubeData", tiktok: "tiktokData" } as const;
    const networks = object(row.networksData) ? (Object.entries(networkKeys) as Array<[MetricoolNetwork, string]>).filter(([, key]) => {
      const value = (row.networksData as Record<string, unknown>)[key];
      return typeof value === "string" && !!text(value, 1024) || typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    }).map(([network]) => network) : undefined;
    return { id, name, ...(timezone ? { timezone } : {}), ...(networks ? { networks } : {}) };
  });
  if (new Set(brands.map(brand => brand.id)).size !== brands.length) return fail();
  return brands;
}
export const METRICOOL_NETWORKS = ["instagram", "facebook", "youtube", "tiktok"] as const;
export type MetricoolNetwork = typeof METRICOOL_NETWORKS[number];
const prefixes: Record<MetricoolNetwork, string> = { instagram: "IG", facebook: "FB", youtube: "YT", tiktok: "TT" };
export type MetricoolField = { id: string; label: string; name: string; aggregation: "SUM" | "LAST" | "AVG" | "SINGLE" };
export function metricoolFields(value: unknown, network: MetricoolNetwork): MetricoolField[] {
  const rows = arrayIn(value, ["fields", "metrics", "data", "result"]), pattern = new RegExp("^" + prefixes[network] + "[A-Z0-9]{2,18}$", "u");
  if (!rows || rows.length > 1000) return fail();
  const fields: MetricoolField[] = [];
  for (const row of rows) {
    if (!object(row) || row.network !== network) return fail();
    const id = text(row.fieldId), label = text(row.metricLabel, 300), name = text(row.metricName, 300), description = typeof row.description === "string" ? row.description : "";
    if (!id || !pattern.test(id) || !label || !name || !["SUM", "LAST", "AVG", "SINGLE"].includes(String(row.dataAggregation))) return fail();
    if (/^Deprecated:/iu.test(label) || /\b(?:Do not use|Discontinued)\b/iu.test(description)) continue;
    fields.push({ id, label, name, aggregation: row.dataAggregation as MetricoolField["aggregation"] });
  }
  if (!fields.length || new Set(fields.map(field => field.id)).size !== fields.length) return fail();
  return fields.slice(0, 50);
}
export const metricoolMetricIds = (value: unknown, network: MetricoolNetwork) => metricoolFields(value, network).map(field => field.id);
export function metricoolPeriod(now = Date.now(), timezone = "UTC") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const part = (name: string) => parts.find(value => value.type === name)!.value;
  const midnight = Date.parse(`${part("year")}-${part("month")}-${part("day")}T00:00:00Z`);
  const from = new Date(midnight - 14 * 86400000).toISOString().slice(0, 10), to = new Date(midnight - 86400000).toISOString().slice(0, 10);
  function instant(day: string, end: boolean) {
    const time = end ? "23:59:59" : "00:00:00", local = Date.parse(`${day}T${time}Z`);
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" });
    let candidate = local;
    for (let step = 0; step < 4; step++) {
      const raw = formatter.formatToParts(new Date(candidate)).find(value => value.type === "timeZoneName")?.value;
      const offset = raw === "GMT" ? "+00:00" : raw?.replace(/^GMT/u, "");
      if (!offset || !/^[+-]\d{2}:\d{2}$/u.test(offset)) return fail();
      const minutes = (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4))) * (offset[0] === "-" ? -1 : 1), next = local - minutes * 60000;
      if (next === candidate) return `${day}T${time}${offset}`;
      candidate = next;
    }
    return fail();
  }
  return { from, to, fromInstant: instant(from, false), toInstant: instant(to, true), timezone };
}
type Values = { brandId?: string; network?: MetricoolNetwork; connector?: string; metrics?: string[]; from?: string; to?: string; fromInstant?: string; toInstant?: string; timezone?: string };
/** Arguments come only from a verified selected brand, observed field IDs, and
 * a fixed date window. Unknown required inputs fail instead of widening scope. */
export function metricoolArguments(tool: MetricoolReadTool, fields: Values): Record<string, unknown> {
  const schema = tool.inputSchema, properties = object(schema.properties) ? schema.properties : {}, required = Array.isArray(schema.required) ? schema.required : [];
  const args: Record<string, unknown> = {};
  let boundBrand = false;
  for (const [name, property] of Object.entries(properties)) {
    if (!object(property)) return fail();
    const key = name.replaceAll("_", "").toLowerCase();
    let value: unknown;
    if (["brandid", "blogid"].includes(key)) { value = fields.brandId; boundBrand = value !== undefined; }
    else if (["network", "socialnetwork", "provider"].includes(key)) value = fields.network;
    else if (key === "connector") value = fields.connector;
    else if (["metrics", "metricids", "fields"].includes(key)) value = fields.metrics;
    else if (["from", "fromdate", "startdate", "datefrom", "start"].includes(key)) value = fields.from;
    else if (["to", "todate", "enddate", "dateto", "end"].includes(key)) value = fields.to;
    else if (key === "timezone") value = fields.timezone || "UTC";
    if (value === undefined) { if (required.includes(name)) return fail(); continue; }
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)) {
      const dateOnly = property.format === "date" || typeof property.description === "string" && /YYYY-MM-DD(?!T)/u.test(property.description) && !/ISO 8601/u.test(property.description);
      if (!dateOnly) value = ["to", "todate", "enddate", "dateto", "end"].includes(key) ? fields.toInstant || value + "T23:59:59+00:00" : fields.fromInstant || value + "T00:00:00+00:00";
    }
    if ((property.type === "number" || property.type === "integer") && typeof value === "string") {
      if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) return fail();
      value = Number(value);
    }
    if (Array.isArray(property.enum) && !property.enum.includes(value)) return fail();
    args[name] = value;
  }
  if (required.some(name => typeof name !== "string" || !Object.hasOwn(args, name))) return fail();
  if (tool.semantic === "analytics" && !boundBrand) return fail();
  return args;
}
export type MetricoolReport = { network: string; from: string; to: string; observedAt: string; timezone?: string; columns: Array<{ id: string; label: string }>; rows: Array<Array<string | number | null>>; partial: boolean };
/** Four reports plus the legacy last-report alias stay inside the browser's
 * private response budget. Bound rows linearly; retain the full encrypted data. */
export function boundedMetricoolReport(artifact: MetricoolArtifact): MetricoolReport {
  const report = metricoolReport(artifact), rows: MetricoolReport["rows"] = [];
  let bytes = Buffer.byteLength(JSON.stringify({ ...report, rows: [], partial: true }));
  for (const row of report.rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
    if (bytes + size > 128 * 1024) break;
    bytes += size; rows.push(row);
  }
  return { ...report, rows, partial: report.partial || rows.length !== report.rows.length };
}
function table(value: unknown, depth = 0): { rows: unknown[]; schema?: unknown[] } | null {
  if (Array.isArray(value)) return { rows: value };
  if (!object(value) || depth > 4) return null;
  if (Array.isArray(value.rows)) return { rows: value.rows, ...(Array.isArray(value.schema) ? { schema: value.schema } : {}) };
  for (const key of ["data", "result", "results", "items"]) { const result = table(value[key], depth + 1); if (result) return result; }
  return null;
}
/** An exact provider table, capped for display. Numeric strings remain strings;
 * no totals or chart semantics are invented from content-level observations. */
export function metricoolReport(artifact: MetricoolArtifact): MetricoolReport {
  if (object(artifact.result) && artifact.result.format === "metricool-bound-report-v1") {
    const fields = artifact.result.fields, data = artifact.result.data;
    if (!Array.isArray(fields) || !fields.length || fields.length !== artifact.metricIds.length || fields.length > 50 || !object(data) || !Array.isArray(data.rows) || data.rows.length > 1000) return fail();
    const columns = fields.map((field, index) => {
      if (!object(field) || field.id !== artifact.metricIds[index] || !text(field.label, 300) || !text(field.name, 300) || !["SUM", "LAST", "AVG", "SINGLE"].includes(String(field.aggregation))) return fail();
      return { id: field.id as string, label: (field.label as string).slice(0, 180) };
    });
    const dates = new Set<string>();
    let partial = false;
    const rows = data.rows.map(row => {
      if (!Array.isArray(row) || row.length !== fields.length + 1) return fail();
      const stamp = row.at(-1);
      if (typeof stamp !== "string" || !/^\d{8}$/u.test(stamp)) return fail();
      const date = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6)}`;
      const instant = new Date(date + "T00:00:00Z");
      if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date || date < artifact.from || date > artifact.to || dates.has(date)) return fail();
      dates.add(date);
      const values = row.slice(0, -1).map(value => {
        if (value === null) { partial = true; return null; }
        if (typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) value = Number(value);
        if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e15) return fail();
        return value;
      });
      return [date, ...values];
    }).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const expectedDays = (Date.parse(artifact.to) - Date.parse(artifact.from)) / 86400000 + 1;
    if (rows.length < expectedDays || columns.length > 31) partial = true;
    const timezone = typeof artifact.result.timezone === "string" ? artifact.result.timezone : undefined;
    if (timezone) { try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(); } catch { return fail(); } }
    return { network: artifact.network, from: artifact.from, to: artifact.to, observedAt: artifact.observedAt, ...(timezone ? { timezone } : {}),
      columns: [{ id: "date", label: "Date" }, ...columns.slice(0, 31)], rows: rows.map(row => row.slice(0, 32)), partial };
  }
  const source = table(artifact.result);
  if (!source || source.rows.length > 10000) return fail();
  let partial = source.rows.length > 50;
  const rows = source.rows.slice(0, 50);
  let columns: Array<{ id: string; label: string }>;
  let cells: unknown[][];
  if (source.schema) {
    if (source.schema.length > 1000) return fail();
    columns = source.schema.map(item => {
      if (!object(item)) return fail();
      const id = text(item.name ?? item.id), label = text(item.label ?? item.name ?? item.id);
      if (!id || !label) return fail();
      return { id, label };
    });
    cells = rows.map(row => { if (!object(row) || !Array.isArray(row.values) || row.values.length !== columns.length) return fail(); return row.values; });
  } else {
    const keys = new Set<string>();
    for (const row of rows) { if (!object(row)) return fail(); for (const key of Object.keys(row)) { if (!text(key)) return fail(); keys.add(key); } }
    columns = [...keys].map(id => ({ id, label: id }));
    cells = rows.map(row => columns.map(column => (row as Record<string, unknown>)[column.id] ?? null));
  }
  if (new Set(columns.map(column => column.id)).size !== columns.length) return fail();
  if (columns.length > 16) partial = true;
  columns = columns.slice(0, 16);
  const shown = cells.map(row => row.slice(0, 16).map(value => {
    if (value === null || value === undefined) return null;
    if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e15) return value;
    if (typeof value === "string") { if (value.length > 512) partial = true; return value.slice(0, 512); }
    partial = true; return null;
  }));
  return { network: artifact.network, from: artifact.from, to: artifact.to, observedAt: artifact.observedAt, columns, rows: shown, partial };
}
