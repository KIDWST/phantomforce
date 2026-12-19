/** Fixed server-reviewed publishing data. Never execute opaque tool info, descriptions or provider instructions. */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { MetricoolPublisherTool } from "./metricool-publisher-client.js";
import { metricoolPublisherMatches } from "./metricool-publisher-client.js";
export const PUBLISHER_NETWORKS = ["instagram", "facebook", "youtube", "tiktok"] as const;
export type PublisherNetwork = typeof PUBLISHER_NETWORKS[number];
const text = (max: number) => z.string().min(1).max(max).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const campaignReference = z.string().max(180).refine(value => !value || /^[A-Za-z0-9_.:-]+$/u.test(value)).default("");
const timezone = text(100).refine(value => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return !/^[+-]/u.test(value); } catch { return false; } });
const instant = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString());
export const publisherAssetInputSchema = z.object({ assetId: text(140), assetVersion: z.number().int().positive().safe() }).strict();
export const publisherAssetSchema = publisherAssetInputSchema.extend({ sha256: digest, mimeType: z.enum(["image/jpeg", "image/png", "image/gif", "video/mp4"]), sizeBytes: z.number().int().positive().max(12 * 1024 * 1024), title: text(300) }).strict();
export const publisherTargetSchema = z.object({ network: z.enum(PUBLISHER_NETWORKS), accountId: text(180), format: z.enum(["post", "reel", "story", "video", "short"]), caption: z.string().max(8000), mediaIds: z.array(text(140)).max(10), scheduledFor: instant, title: text(100).optional(), madeForKids: z.boolean().optional() }).strict();
export const publisherDraftSchema = z.object({ draftId: text(180), caption: z.string().max(8000), scheduledFor: instant, timezone, assets: z.array(publisherAssetInputSchema).max(10), targets: z.array(publisherTargetSchema).min(1).max(4) }).strict();
export const publisherResolvedDraftSchema = publisherDraftSchema.extend({ brandId: text(180), toolDigest: digest, assets: z.array(publisherAssetSchema).max(10) }).strict();
export type PublisherResolvedDraft = z.infer<typeof publisherResolvedDraftSchema>;
export type PublisherDraft = z.infer<typeof publisherDraftSchema>;
export type PublisherTarget = z.infer<typeof publisherTargetSchema>;
export type PublisherAsset = z.infer<typeof publisherAssetSchema>;
const businessRecordLink = z.string().uuid().nullable().default(null);
export const publisherReviewSchema = z.object({ reviewId: opaque, digest, expiresAt: z.number().int().positive().safe(), sessionId: text(180), epoch: opaque, campaignId: campaignReference, projectId: businessRecordLink, clientContactId: businessRecordLink, draft: publisherResolvedDraftSchema }).strict();
const plannerUrl = text(2048).refine(value => { try { const url = new URL(value); return url.protocol === "https:" && url.hostname === "app.metricool.com" && !url.username && !url.password && !url.port; } catch { return false; } });
export const publisherReceiptSchema = z.object({ id: text(180), uuid: text(180), plannerUrl }).strict();
export type PublisherReceipt = z.infer<typeof publisherReceiptSchema>;
const publicationStatus = z.enum(["PUBLISHED", "PUBLISHING", "PENDING", "AWAITING_CONFIRMATION", "ERROR", "DRAFT"]);
export const publisherPublicationSnapshotSchema = z.object({ status: publicationStatus, publicUrl: z.string().url().max(2048).optional(), observedAt: z.string().datetime() }).strict();
export type PublisherPublicationSnapshot = z.infer<typeof publisherPublicationSnapshotSchema>;
const targetResult = z.object({ network: z.enum(PUBLISHER_NETWORKS), accountId: text(180), state: z.enum(["pending", "claimed", "scheduled", "attention"]), id: text(180).optional(), uuid: text(180).optional(), plannerUrl: plannerUrl.optional(), publication: publisherPublicationSnapshotSchema.optional() }).strict();
export const publisherSubmissionSchema = z.object({ id: opaque, requestId: opaque, expectedVersion: z.number().int().nonnegative().safe(), reviewId: opaque, digest, sessionId: text(180), epoch: opaque, createdAt: z.string().datetime(), campaignId: campaignReference, projectId: businessRecordLink, clientContactId: businessRecordLink, draft: publisherResolvedDraftSchema, targets: z.array(targetResult).min(1).max(4) }).strict();
export type PublisherReadbackSubmission = Pick<z.infer<typeof publisherSubmissionSchema>, "id" | "campaignId" | "projectId" | "clientContactId" | "draft" | "targets">;
export const publisherDigest = (draft: PublisherResolvedDraft) => createHash("sha256").update(JSON.stringify(publisherResolvedDraftSchema.parse(draft))).digest("hex");
export class PublisherDataError extends Error { readonly code = "METRICOOL_PUBLISHER_INPUT"; readonly statusCode = 400; constructor(message = "Review the exact destination, original media and required network options before scheduling.") { super(message); } }
const fail = (message?: string): never => { throw new PublisherDataError(message); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const property = (tool: MetricoolPublisherTool, names: string[]) => { const props = tool.inputSchema.properties; if (!object(props)) return undefined; return names.find(name => Object.hasOwn(props, name)); };
const aliases = { brand: ["blog_id", "blogId"], date: ["date"], timezone: ["timezone"], networks: ["networks"], text: ["text"], media: ["media"] };
const optionNames = (network: PublisherNetwork) => [`${network}_type`, `${network}Type`, `${network}_post_type`, `${network}PostType`];
function enumValue(tool: MetricoolPublisherTool, name: string, value: string) { const props = tool.inputSchema.properties as Record<string, unknown>, schema = props[name]; if (!object(schema) || !Array.isArray(schema.enum)) return undefined; return schema.enum.find(candidate => typeof candidate === "string" && candidate.toLowerCase() === value); }
export function publisherCapabilities(tool?: MetricoolPublisherTool) {
  const formats: Record<PublisherNetwork, string[]> = { instagram: [], facebook: [], youtube: [], tiktok: [] };
  if (!tool || tool.semantic !== "schedule" || Object.values(aliases).some(names => !property(tool, names)) || property(tool, ["info"])) return { supported: false, networks: [], formats, reason: "Metricool did not advertise the reviewed structured scheduling tool. Manual handoff remains available." };
  for (const network of PUBLISHER_NETWORKS) {
    const key = property(tool, optionNames(network));
    if (key) for (const format of ["post", "reel", "story", "video", "short"]) { if (enumValue(tool, key, format) !== undefined) formats[network].push(format); }
    else if (network === "instagram" || network === "facebook") formats[network].push("post");
    else if (network === "tiktok") formats[network].push("video");
    else formats[network].push("video");
    if (network === "youtube" && (!property(tool, ["youtube_title", "youtubeTitle"]) || !property(tool, ["youtube_made_for_kids", "youtubeMadeForKids", "youtube_is_made_for_kids"]))) formats[network] = [];
  }
  return { supported: true, networks: PUBLISHER_NETWORKS.filter(network => formats[network].length), formats };
}
export function publisherArguments(tool: MetricoolPublisherTool, draft: PublisherResolvedDraft, target: PublisherTarget, urls: string[]) {
  const capabilities = publisherCapabilities(tool); if (!capabilities.formats[target.network].includes(target.format)) return fail("This network format is not advertised by Metricool's structured scheduling tool.");
  const args: Record<string, unknown> = {}, values = { brand: draft.brandId, date: target.scheduledFor, timezone: draft.timezone, networks: [target.network], text: target.caption, media: urls };
  for (const [kind, names] of Object.entries(aliases)) { const name = property(tool, names); if (!name) return fail(); args[name] = values[kind as keyof typeof values]; }
  const formatKey = property(tool, optionNames(target.network)); if (formatKey) args[formatKey] = enumValue(tool, formatKey, target.format) ?? fail();
  if (target.network === "youtube") { if (!target.title || typeof target.madeForKids !== "boolean") return fail("YouTube requires a reviewed title and explicit audience choice."); args[property(tool, ["youtube_title", "youtubeTitle"])!] = target.title; args[property(tool, ["youtube_made_for_kids", "youtubeMadeForKids", "youtube_is_made_for_kids"])!] = target.madeForKids; }
  if (!metricoolPublisherMatches(args, tool.inputSchema)) return fail("Metricool's advertised scheduling schema requires unsupported options. No post was sent."); return args;
}
export function validatePublisherDraft(draft: PublisherResolvedDraft, now: number) {
  if (new Set(draft.assets.map(asset => asset.assetId)).size !== draft.assets.length || new Set(draft.targets.map(target => target.network)).size !== draft.targets.length) return fail();
  for (const target of draft.targets) {
    const time = Date.parse(target.scheduledFor); if (time <= now + 30000 || time > now + 366 * 86400000) return fail("Choose a future publication time.");
    if (new Set(target.mediaIds).size !== target.mediaIds.length || target.mediaIds.some(id => !draft.assets.some(asset => asset.assetId === id))) return fail();
    const assets = target.mediaIds.map(id => draft.assets.find(asset => asset.assetId === id)!);
    // Private transfer is deliberately short-lived; no perpetual public media URL.
    if (assets.length && time > now + 7 * 86400000) return fail("Private media can be scheduled within the next seven days. Choose a nearer time or use the manual handoff.");
    if (!target.caption.trim() && !assets.length) return fail("Add reviewed text or original media.");
    if (["youtube", "tiktok"].includes(target.network) || ["reel", "video", "short"].includes(target.format)) { if (assets.length !== 1 || assets[0]!.mimeType !== "video/mp4") return fail("This format requires one verified MP4 original."); }
    if (target.network === "instagram" && (!assets.length || target.format === "post" && (assets.some(asset => !asset.mimeType.startsWith("image/"))))) return fail("Instagram posts require 1–10 image originals; select Reel for an MP4.");
    if (target.format === "story" && assets.length !== 1 || target.network === "facebook" && target.format === "post" && assets.some(asset => !asset.mimeType.startsWith("image/"))) return fail();
    if (target.network === "youtube" && (!target.title || typeof target.madeForKids !== "boolean")) return fail("YouTube requires a reviewed title and explicit audience choice.");
  }
}
export function publisherBrands(value: unknown) {
  let rows = value; for (let depth = 0; !Array.isArray(rows) && object(rows) && depth < 4; depth++) { const next = ["brands", "data", "result", "items"].find(key => Object.hasOwn(rows as object, key)); if (!next) break; rows = (rows as Record<string, unknown>)[next]; }
  if (!Array.isArray(rows) || rows.length > 100) return fail("Metricool account inventory could not be verified.");
  return rows.map(raw => { if (!object(raw) || !object(raw.networksData)) return fail("Metricool did not return exact account identities."); const id = String(raw.id ?? raw.blogId ?? raw.brandId ?? ""), name = raw.label ?? raw.name ?? raw.title; if (!id || typeof name !== "string") return fail(); const accounts = PUBLISHER_NETWORKS.flatMap(network => { const actual = (raw.networksData as Record<string, unknown>)[network + "Data"]; if (actual === null || actual === undefined || actual === false || actual === "") return []; if (typeof actual !== "string" && !(typeof actual === "number" && Number.isSafeInteger(actual) && actual > 0)) return fail(); return [{ network, accountId: String(actual), name: network[0]!.toUpperCase() + network.slice(1) }]; }); return { id, name, ...(typeof raw.timezone === "string" ? { timezone: raw.timezone } : {}), accounts }; });
}
export function publisherReceipt(value: unknown): PublisherReceipt {
  let row = value; if (object(row) && Array.isArray(row.posts)) row = row.posts; if (object(row) && object(row.post)) row = row.post; if (Array.isArray(row)) { if (row.length !== 1) return fail("Metricool's scheduling receipt could not be verified. Check the planner before any retry."); row = row[0]; }
  if (!object(row)) return fail(); return publisherReceiptSchema.parse({ id: typeof row.id === "number" ? String(row.id) : row.id, uuid: row.uuid, plannerUrl: row.plannerUrl });
}

const publicationHosts: Record<PublisherNetwork, string[]> = {
  instagram: ["instagram.com", "instagr.am"], facebook: ["facebook.com", "fb.watch"],
  youtube: ["youtube.com", "youtu.be"], tiktok: ["tiktok.com"],
};
function verifiedPublicUrl(value: unknown, network: PublisherNetwork): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
      || !publicationHosts[network].some(domain => host === domain || host.endsWith("." + domain))) return undefined;
    return url.href;
  } catch { return undefined; }
}

/** Build a read-only Metricool Planner query from its advertised schema and a
 * fixed bounded window. Unknown required fields fail closed. */
export function publisherScheduledArguments(tool: MetricoolPublisherTool, brandId: string, submissions: PublisherReadbackSubmission[], timezone = "UTC", now = Date.now()) {
  if (tool.semantic !== "scheduled" || !brandId || !Number.isSafeInteger(now)) return fail();
  const properties = tool.inputSchema.properties;
  if (!object(properties)) return fail();
  const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
  const times = submissions.flatMap(row => row.draft.targets.map(target => Date.parse(target.scheduledFor))).filter(Number.isFinite);
  const fromMs = Math.max(now - 366 * 86400000, Math.min(...times, now));
  const toMs = Math.min(now + 366 * 86400000, Math.max(...times, now));
  const from = new Date(fromMs).toISOString().replace(/\.\d{3}Z$/u, "");
  const to = new Date(toMs).toISOString().replace(/\.\d{3}Z$/u, "");
  const brand = (value: unknown, property: Record<string, unknown>) => {
    if (property.type === "integer" || property.type === "number") {
      if (!/^[1-9]\d*$/u.test(brandId) || !Number.isSafeInteger(Number(brandId))) return fail();
      return Number(brandId);
    }
    return value;
  };
  const args: Record<string, unknown> = {};
  for (const [name, rawProperty] of Object.entries(properties)) {
    if (!object(rawProperty)) return fail();
    const key = name.replaceAll("_", "").toLowerCase();
    let value: unknown;
    if (["brandid", "blogid", "targetbrandid"].includes(key)) value = brand(brandId, rawProperty);
    else if (["start", "from", "fromdate", "startdate", "datefrom"].includes(key)) value = from;
    else if (["end", "to", "todate", "enddate", "dateto"].includes(key)) value = to;
    else if (key === "timezone") value = timezone;
    else if (["limit", "size", "pagesize", "count"].includes(key)) value = 100;
    else if (["offset", "page"].includes(key)) value = 0;
    if (value === undefined) { if (required.includes(name)) return fail(); continue; }
    if (typeof value === "string" && rawProperty.format === "date") value = value.slice(0, 10);
    args[name] = value;
  }
  if (required.some(name => typeof name !== "string" || !Object.hasOwn(args, name)) || !metricoolPublisherMatches(args, tool.inputSchema)) return fail();
  return args;
}

function scheduledRows(value: unknown, depth = 0): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!object(value) || depth > 5) return null;
  for (const key of ["posts", "scheduledPosts", "data", "result", "results", "items"]) {
    if (Object.hasOwn(value, key)) { const found = scheduledRows(value[key], depth + 1); if (found) return found; }
  }
  return null;
}
function providerId(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && value.length > 0 && value.length <= 180 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : undefined;
}
export function publisherPublicationReadbacks(value: unknown, submissions: PublisherReadbackSubmission[], observedAt: string) {
  const rows = scheduledRows(value);
  if (!rows || rows.length > 1000 || !Number.isFinite(Date.parse(observedAt))) return fail();
  const expected = new Map<string, Array<{ submissionId: string; network: PublisherNetwork; id: string; uuid: string }>>();
  for (const submission of submissions) for (const target of submission.targets) {
    if (target.state !== "scheduled" || !target.id || !target.uuid) continue;
    const key = `${target.id}\0${target.uuid}`;
    const found = expected.get(key) || [];
    found.push({ submissionId: submission.id, network: target.network, id: target.id, uuid: target.uuid });
    expected.set(key, found);
  }
  const seen = new Set<string>(), updates: Array<{ submissionId: string; network: PublisherNetwork; id: string; uuid: string; publication: PublisherPublicationSnapshot }> = [];
  for (const raw of rows) {
    if (!object(raw)) continue;
    const id = providerId(raw.id), uuid = providerId(raw.uuid);
    if (!id || !uuid) continue;
    const matches = expected.get(`${id}\0${uuid}`);
    if (!matches) continue;
    if (matches.length !== 1) return fail("A Metricool publication matched more than one saved post. No status was changed.");
    if (!Array.isArray(raw.providers) || raw.providers.length > 16) return fail();
    for (const match of matches) {
      const provider = raw.providers.find(row => object(row) && String(row.network || "").toLowerCase() === match.network);
      if (!object(provider) || typeof provider.status !== "string" || !publicationStatus.options.includes(provider.status as z.infer<typeof publicationStatus>)) continue;
      const key = `${match.submissionId}\0${match.network}`;
      if (seen.has(key)) return fail();
      seen.add(key);
      const publicUrl = verifiedPublicUrl(provider.publicUrl, match.network);
      updates.push({ ...match, publication: { status: provider.status as z.infer<typeof publicationStatus>, ...(publicUrl ? { publicUrl } : {}), observedAt } });
    }
  }
  return updates;
}

const localMedia = z.array(text(512)).max(10).refine(values => new Set(values).size === values.length && values.every(value => !/^(?:https?|data|blob|file|javascript):/iu.test(value) && !/[\\/<>"'?#]/u.test(value)));
const localCaption = z.string().max(10000).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const localTime = z.string().max(80).refine(value => !value || Number.isFinite(Date.parse(value)));
const localVariant = z.object({ enabled: z.boolean(), format: z.enum(["auto", "image", "carousel", "text", "reel", "post", "video", "short", "story"]), title: z.string().max(300), madeForKids: z.boolean().nullable(), caption: localCaption.optional(), mediaIds: localMedia.optional(), thumbnailId: z.string().max(512).optional(), scheduledFor: localTime.optional() }).strict();
export const publisherLocalDraftSchema = z.object({ schemaVersion: z.literal(1), id: text(180), revision: z.number().int().positive().safe(), createdAt: z.number().int().nonnegative().safe(), updatedAt: z.number().int().nonnegative().safe(), campaignId: campaignReference, shared: z.object({ caption: localCaption, mediaIds: localMedia, thumbnailId: z.string().max(512), scheduledFor: localTime, timezone }).strict(), networks: z.object({ instagram: localVariant, facebook: localVariant, youtube: localVariant, tiktok: localVariant }).strict() }).strip().refine(value => value.updatedAt >= value.createdAt);
export const publisherSavedDraftSchema = z.object({ draftId: text(180), revision: z.number().int().positive().safe(), draft: publisherLocalDraftSchema, updatedAt: z.string().datetime() }).strict();

export const publisherContentDigest = (draft: PublisherResolvedDraft) => createHash("sha256").update(JSON.stringify({ brandId: draft.brandId, timezone: draft.timezone, targets: [...draft.targets].sort((a,b) => a.network.localeCompare(b.network)).map(target => ({ ...target, media: target.mediaIds.map(id => { const asset = draft.assets.find(asset => asset.assetId === id)!; return { assetId: asset.assetId, assetVersion: asset.assetVersion, sha256: asset.sha256 }; }) })) })).digest("hex");

export function assertPublisherReceiptPrivacy(receipt: PublisherReceipt, privateValues: string[]) {
  const values = [JSON.stringify(receipt)]; for (let index = 0; index < 3; index++) { try { values.push(decodeURIComponent(values[values.length - 1]!)); } catch { break; } }
  const secrets = privateValues.flatMap(value => { if (!value) return []; try { const url = new URL(value); return [value, ...url.pathname.split("/").filter(part => /^[A-Za-z0-9_-]{43}$/u.test(part))]; } catch { return [value]; } });
  if (values.some(value => secrets.some(secret => secret.length >= 16 && value.includes(secret)))) return fail("Metricool's receipt could not be safely retained. Check its planner before any retry.");
}
