/** Content observations have their own grain. Never interpret these rows as
 * channel daily activity, infer units, or merge uploads by title/date. */
import { createHash } from "node:crypto";
import { MetricoolDataError, type MetricoolNetwork } from "./metricool-analytics-data.js";

const fail = (): never => { throw new MetricoolDataError(); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export const METRICOOL_VIDEO_DAYS = [14, 30, 90, 365] as const;
export type MetricoolVideoDays = typeof METRICOOL_VIDEO_DAYS[number];
export type MetricoolVideoUnit = "count" | "minutes" | "percent" | "per_1000_reached" | "unknown";
type Kind = "date" | "datetime" | "id" | "url" | "thumbnail" | "title" | "caption" | "type" | "metric";
type Spec = { id: string; kind: Kind; unit?: MetricoolVideoUnit; rawTime?: true };
export type MetricoolVideoProfile = Readonly<{ network: MetricoolNetwork; connector: string; prefix: string; specs: readonly Spec[]; filterVideoType?: true }>;
export type MetricoolVideoField = Spec & { label: string; name: string; aggregation: "SUM" | "LAST" | "AVG" | "SINGLE" };
const specs = (prefix: string, rows: Array<[number, Kind, MetricoolVideoUnit?, true?]>) => rows.map(([index, kind, unit, rawTime]) => ({ id: prefix + String(index).padStart(2, "0"), kind, ...(unit ? { unit } : {}), ...(rawTime ? { rawTime } : {}) }));
const profiles: Readonly<Partial<Record<MetricoolNetwork, readonly MetricoolVideoProfile[]>>> = Object.freeze({
  youtube: [{ network: "youtube", connector: "all videos", prefix: "YTVV", specs: specs("YTVV", [[1,"date"],[2,"datetime"],[3,"thumbnail"],[4,"id"],[5,"url"],[6,"metric","count"],[7,"metric","minutes"],[8,"metric","unknown",true],[9,"metric","count"],[10,"metric","count"],[11,"metric","count"],[12,"metric","count"],[17,"title"]]) }],
  instagram: [{ network: "instagram", connector: "reels", prefix: "IGRE", specs: specs("IGRE", [[1,"date"],[2,"datetime"],[3,"caption"],[4,"id"],[5,"thumbnail"],[6,"url"],[7,"metric","count"],[8,"metric","per_1000_reached"],[9,"metric","count"],[10,"metric","count"],[11,"metric","count"],[12,"metric","count"],[21,"metric","count"],[23,"metric","count"],[24,"metric","unknown",true],[25,"metric","unknown",true],[27,"metric","percent"],[28,"metric","percent"],[29,"metric","count"],[30,"metric","percent"]]) }],
  facebook: [
    { network: "facebook", connector: "reels", prefix: "FBRE", specs: specs("FBRE", [[1,"date"],[2,"datetime"],[3,"id"],[4,"thumbnail"],[5,"caption"],[6,"url"],[7,"metric","count"],[8,"metric","count"],[9,"metric","per_1000_reached"],[10,"metric","count"],[11,"metric","count"],[12,"metric","unknown",true],[13,"metric","unknown",true]]) },
    { network: "facebook", connector: "posts", prefix: "FBPO", filterVideoType: true, specs: specs("FBPO", [[1,"date"],[2,"datetime"],[3,"caption"],[4,"id"],[5,"thumbnail"],[6,"url"],[7,"type"],[15,"metric","unknown",true],[16,"metric","count"],[22,"metric","count"]]) },
  ],
});
export function metricoolVideoProfiles(network: MetricoolNetwork): readonly MetricoolVideoProfile[] { return profiles[network] || []; }
function plain(value: unknown, maximum: number, multiline = false): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > maximum || (multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) return fail();
  return value.trim() || null;
}
function arrayIn(value: unknown, depth = 0): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!object(value) || depth > 4) return null;
  for (const key of ["fields", "metrics", "data", "result"]) if (Object.hasOwn(value, key)) { const result = arrayIn(value[key], depth + 1); if (result) return result; }
  return null;
}
export function metricoolVideoFields(value: unknown, profile: MetricoolVideoProfile): MetricoolVideoField[] {
  const rows = arrayIn(value); if (!rows || rows.length > 1000) return fail();
  const selected = new Map<string, MetricoolVideoField>(), seen = new Set<string>();
  for (const raw of rows) {
    if (!object(raw)) return fail();
    const spec = profile.specs.find(field => field.id === raw.fieldId); if (!spec) continue;
    if (seen.has(spec.id) || raw.network !== profile.network || raw.connector !== undefined && raw.connector !== profile.connector) return fail();
    seen.add(spec.id);
    const label = plain(raw.metricLabel, 300), name = plain(raw.metricName, 300), description = typeof raw.description === "string" ? raw.description : "";
    if (!label || !name) return fail();
    if (/^Deprecated:/iu.test(label) || /\b(?:Do not use|Discontinued)\b/iu.test(description)) continue;
    const aggregation = raw.dataAggregation;
    if (!["SUM","LAST","AVG","SINGLE"].includes(String(aggregation)) && spec.kind === "metric") return fail();
    selected.set(spec.id, { ...spec, label: label.slice(0, 180), name: name.slice(0, 180), aggregation: (["SUM","LAST","AVG","SINGLE"].includes(String(aggregation)) ? aggregation : "SINGLE") as MetricoolVideoField["aggregation"] });
  }
  const fields = profile.specs.flatMap(field => selected.has(field.id) ? [selected.get(field.id)!] : []);
  if (!fields.some(field => field.kind === "id") || profile.filterVideoType && !fields.some(field => field.kind === "type")) return fail();
  return fields;
}
function date(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return fail();
  const normalized = /^\d{8}$/u.test(value) ? `${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6)}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(normalized)) return fail();
  const instant = new Date(normalized + "T00:00:00Z");
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0,10) !== normalized) return fail();
  return normalized;
}
function publication(value: unknown): { at: string | null; localDate: string | null } {
  if (value === null || value === undefined || value === "") return { at: null, localDate: null };
  if (typeof value !== "string" || value.length > 80) return fail();
  const clock = value.match(/[ T](\d{2}):(\d{2}):(\d{2})/u);
  if (!clock || Number(clock[1])>23 || Number(clock[2])>59 || Number(clock[3])>59) return fail();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value)) return { at: null, localDate: date(value.slice(0,10)) };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || !Number.isFinite(Date.parse(value))) return fail();
  date(value.slice(0,10));
  return { at: new Date(value).toISOString(), localDate: value.slice(0,10) };
}
function safeUrl(value: unknown, network: MetricoolNetwork, thumbnail: boolean): string | null {
  const raw = plain(value, 4096); if (!raw) return null;
  try {
    const url = new URL(raw), host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443" || raw.length > 2048) return null;
    const suffix = (domain: string) => host === domain || host.endsWith("." + domain);
    if (thumbnail) {
      if (!(network === "youtube" ? ["i.ytimg.com","img.youtube.com"].includes(host) : suffix("fbcdn.net") || suffix("cdninstagram.com") || suffix("fbsbx.com"))) return null;
    } else {
      if (!(network === "youtube" ? ["youtube.com","www.youtube.com","m.youtube.com","youtu.be"].includes(host)
        : network === "instagram" ? ["instagram.com","www.instagram.com"].includes(host) : ["facebook.com","www.facebook.com","m.facebook.com","fb.watch"].includes(host))) return null;
      // These are links only, never request targets or mutation authority.
      for (const key of [...url.searchParams.keys()]) if (!["v","id","story_fbid"].includes(key)) url.searchParams.delete(key);
    }
    if ([...url.searchParams.keys()].some(key => /^(?:access_token|token|authorization|code|state)$/iu.test(key))) return null;
    url.hash = ""; return url.href;
  } catch { return null; }
}
export type MetricoolVideoMetric = { id: string; label: string; name: string; aggregation: MetricoolVideoField["aggregation"]; value: number | string | null; rawValue?: number | string | null; unit: MetricoolVideoUnit };
export type MetricoolVideoRow = { id: string; network: MetricoolNetwork; contentId: string; publishedAt: string | null; publishedDate: string | null; title: string | null; caption: string | null; thumbnailUrl: string | null; url: string | null; sourceConnectors: string[]; metrics: MetricoolVideoMetric[] };
type Input = { profile: MetricoolVideoProfile; fields: readonly MetricoolVideoField[]; data: unknown };
export type MetricoolVideoReport = { brandId: string; network: MetricoolNetwork; from: string; to: string; observedAt: string; timezone?: string; days: MetricoolVideoDays;
  coverage: { connector: string; connectors: string[]; unavailableConnectors: Array<{ connector: string; code: string }>; requestedDays: number; returnedRows: number; retainedRows: number; excludedRows: number; completeness: "bounded_provider_response"; missingValues: "unavailable_not_zero"; detail: string };
  rows: MetricoolVideoRow[]; truncated: boolean };
function metricValue(raw: unknown, field: MetricoolVideoField): number | string | null {
  if (raw === null) return null;
  if (field.rawTime && typeof raw === "string" && /^(?:\d{1,8}:)?\d{1,2}:\d{2}(?:\.\d+)?$/u.test(raw)) return raw;
  let value = raw;
  if (typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) value = Number(value);
  // YouTube may subtract invalid views; preserve its signed adjustment rather
  // than failing an otherwise valid content report. Other metrics stay bounded
  // and nonnegative. This exception belongs only to the verified views field.
  const minimum = field.id === "YTVV06" ? -1e15 : 0;
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > 1e15 || field.unit === "count" && !Number.isSafeInteger(value)) return fail();
  return value;
}
function rawRows(value: unknown, depth = 0): { rows: unknown[]; schema?: unknown[] } {
  if (Array.isArray(value)) return { rows: value };
  if (!object(value) || depth > 4) return fail();
  if (Array.isArray(value.rows)) return { rows: value.rows, ...(Array.isArray(value.schema) ? { schema: value.schema } : {}) };
  for (const key of ["data","result"]) if (object(value[key])) return rawRows(value[key], depth + 1);
  return fail();
}
export function metricoolVideoReport(input: { brandId: string; network: MetricoolNetwork; period: ReturnType<typeof metricoolVideoPeriod>; observedAt: string; reports: readonly Input[]; unavailableConnectors?: Array<{ connector: string; code: string }> }): MetricoolVideoReport {
  if (!plain(input.brandId, 180) || !Number.isFinite(Date.parse(input.observedAt)) || !input.reports.length || input.reports.length > 2) return fail();
  const brandToday = new Date(Date.parse(input.period.to + "T00:00:00Z") + 86400000).toISOString().slice(0,10);
  const upload = new Map<string, MetricoolVideoRow>(); let returnedRows = 0, excludedRows = 0, textTruncated = false;
  for (const report of input.reports) {
    if (!metricoolVideoProfiles(input.network).some(profile => profile.connector === report.profile.connector && profile.prefix === report.profile.prefix) || report.profile.network !== input.network || !report.fields.length || report.fields.length > 40 || new Set(report.fields.map(field=>field.id)).size !== report.fields.length) return fail();
    const source = rawRows(report.data); if (source.rows.length > 1000) return fail(); returnedRows += source.rows.length;
    if (source.schema) {
      if (source.schema.length!==report.fields.length || source.schema.some((item,index)=>!object(item)||![report.fields[index]!.id,report.fields[index]!.name].includes(String(item.fieldId??item.id??item.name)))) return fail();
    }
    for (const raw of source.rows) {
      const values = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw.values) ? raw.values : fail();
      if (values.length !== report.fields.length && (source.schema || values.length !== report.fields.length + 1 || date(values.at(-1)) === null)) return fail();
      const get = (kind: Kind) => { const index = report.fields.findIndex(field=>field.kind===kind); return index < 0 ? null : values[index]; };
      if (report.profile.filterVideoType) { const kind=plain(get("type"),80); if (!kind || !["video","reel"].includes(kind.toLowerCase())) { excludedRows++; continue; } }
      const rawId=get("id"), contentId=typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId>0 ? String(rawId) : plain(rawId,300);
      if (!contentId || /\s/u.test(contentId)) return fail();
      const published=publication(get("datetime")), publishedDate=date(get("date")) || published.localDate;
      if (published.at && Date.parse(published.at)>Date.parse(input.observedAt) || publishedDate && publishedDate>brandToday) return fail();
      const rawTitle=plain(get("title"),32768,true), rawCaption=plain(get("caption"),32768,true);
      if ((rawTitle?.length||0)>512 || (rawCaption?.length||0)>2048) textTruncated=true;
      const row: MetricoolVideoRow={id:createHash("sha256").update(JSON.stringify([input.brandId,input.network,contentId])).digest("base64url"),network:input.network,contentId,publishedAt:published.at,publishedDate,title:rawTitle?.slice(0,512)||null,caption:rawCaption?.slice(0,2048)||null,thumbnailUrl:safeUrl(get("thumbnail"),input.network,true),url:safeUrl(get("url"),input.network,false),sourceConnectors:[report.profile.connector],metrics:report.fields.flatMap((field,index)=>field.kind==="metric"?[{id:field.id,label:field.label,name:field.name,aggregation:field.aggregation,value:metricValue(values[index],field),...(field.rawTime?{rawValue:values[index] as number|string|null}:{}),unit:field.unit||"unknown"}]:[])};
      const previous=upload.get(contentId);
      if (previous) {
        if (previous.publishedAt && row.publishedAt && previous.publishedAt!==row.publishedAt || previous.publishedDate && row.publishedDate && previous.publishedDate!==row.publishedDate) return fail();
        for(const metric of row.metrics){const existing=previous.metrics.find(value=>value.id===metric.id);if(existing&&JSON.stringify(existing)!==JSON.stringify(metric))return fail();if(!existing)previous.metrics.push(metric);}
        if(previous.metrics.length>32)return fail();
        previous.sourceConnectors=[...new Set([...previous.sourceConnectors,...row.sourceConnectors])];
        previous.title ||= row.title;previous.caption ||= row.caption;previous.thumbnailUrl ||= row.thumbnailUrl;previous.url ||= row.url;previous.publishedAt ||= row.publishedAt;previous.publishedDate ||= row.publishedDate;
      } else upload.set(contentId,row);
    }
  }
  const sorted=[...upload.values()].sort((a,b)=>(b.publishedAt||b.publishedDate||"").localeCompare(a.publishedAt||a.publishedDate||"")||a.id.localeCompare(b.id));
  const connectors=input.reports.map(report=>report.profile.connector);
  const result:MetricoolVideoReport={brandId:input.brandId,network:input.network,from:input.period.from,to:input.period.to,observedAt:input.observedAt,timezone:input.period.timezone,days:input.period.days,
    coverage:{connector:connectors.join(" + "),connectors,unavailableConnectors:input.unavailableConnectors||[],requestedDays:input.period.days,returnedRows,retainedRows:0,excludedRows,completeness:"bounded_provider_response",missingValues:"unavailable_not_zero",detail:(input.network==="instagram"?"The date range selects published Reels. Instagram metrics accumulate from publication through yesterday, rather than being totals limited to that range. ":"Only rows returned for the requested provider query window are shown; per-content metrics retain their provider-defined periods. ")+"Empty results do not establish an empty account. No pagination or complete account inventory is claimed. Unknown watch-time units remain raw."+(input.unavailableConnectors?.length?" Some content connectors were unavailable; successful connector rows are retained.":"")},rows:[],truncated:textTruncated||sorted.length>200};
  for(const row of sorted.slice(0,200)){result.rows.push(row);result.coverage.retainedRows=result.rows.length;if(Buffer.byteLength(JSON.stringify(result))>250*1024){result.rows.pop();result.coverage.retainedRows=result.rows.length;result.truncated=true;break;}}
  return result;
}
export function metricoolVideoPeriod(days: MetricoolVideoDays=30, now=Date.now(), timezone="UTC") {
  if (!(METRICOOL_VIDEO_DAYS as readonly number[]).includes(days) || !Number.isSafeInteger(now) || now<=0) return fail();
  let parts:Intl.DateTimeFormatPart[];try{parts=new Intl.DateTimeFormat("en-US",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);}catch{return fail();}
  const part=(name:string)=>parts.find(value=>value.type===name)!.value, midnight=Date.parse(`${part("year")}-${part("month")}-${part("day")}T00:00:00Z`);
  const from=new Date(midnight-days*86400000).toISOString().slice(0,10),to=new Date(midnight-86400000).toISOString().slice(0,10);
  const instant=(day:string,end:boolean)=>{const time=end?"23:59:59":"00:00:00",local=Date.parse(`${day}T${time}Z`),formatter=new Intl.DateTimeFormat("en-US",{timeZone:timezone,timeZoneName:"longOffset"});let candidate=local;
    for(let step=0;step<4;step++){const raw=formatter.formatToParts(candidate).find(value=>value.type==="timeZoneName")?.value,offset=raw==="GMT"?"+00:00":raw?.replace(/^GMT/u,"");if(!offset||! /^[+-]\d{2}:\d{2}$/u.test(offset))return fail();const minutes=(Number(offset.slice(1,3))*60+Number(offset.slice(4)))*(offset[0]==="-"?-1:1),next=local-minutes*60000;if(next===candidate)return `${day}T${time}${offset}`;candidate=next;}return fail();};
  return {from,to,fromInstant:instant(from,false),toInstant:instant(to,true),timezone,days};
}
