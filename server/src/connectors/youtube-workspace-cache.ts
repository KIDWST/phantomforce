/** Private YouTube API-data cache. A live project capability establishes lock
 * ownership; the injected fresh workspace authorizer separately admits actors.
 * No provider requests or public HTTP DTOs are implemented here. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { assertGoogleGrantCapability, type GoogleGrantGateCapability } from "./google-grant-lifecycle-gate.js";
import { assertNativeGooglePrivateDirectory } from "./native-gmail-encryption.js";

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), digest = z.string().regex(/^[a-f0-9]{64}$/u);
const reference = (max = 180) => z.string().min(1).max(max).regex(/^[\x21-\x7e]+$/u);
const opaque = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u), stamp = z.string().datetime({ offset: true });
const channelId = z.string().regex(/^UC[A-Za-z0-9_-]{22}$/u), commentId = z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/u);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u).refine(value => value !== "occasionally-odd");
export const YouTubeWorkspaceResourceSchema = z.object({ tenantId: tenant, connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), principalId: reference(255), channelId }).strict();
export const YouTubeWorkspaceBindingSchema = YouTubeWorkspaceResourceSchema.extend({ revision: reference() }).strict();
export type YouTubeWorkspaceResource = z.infer<typeof YouTubeWorkspaceResourceSchema>;
export type YouTubeWorkspaceBinding = z.infer<typeof YouTubeWorkspaceBindingSchema>;
const operation = z.enum(["activate", "read", "sync", "triage", "recover", "expire", "purge"]);
const request = z.object({ actorId: reference(), resource: YouTubeWorkspaceResourceSchema, bindingRevision: reference(), operation, epoch: opaque }).strict();
export type YouTubeWorkspaceCacheRequest = z.infer<typeof request>;
const permit = request.extend({ authorityRevision: reference() }).strict();
export type YouTubeWorkspaceCachePermit = z.infer<typeof permit>;
export type YouTubeWorkspaceCacheOptions = { root: string; projectId: string; groupId: string; groupEpoch: number; gateRoot: string;
  actorId: string; capability: GoogleGrantGateCapability; env?: Record<string, string | undefined>; now?: () => number;
  authorize: (request: YouTubeWorkspaceCacheRequest) => YouTubeWorkspaceCachePermit | Promise<YouTubeWorkspaceCachePermit> };
export const YouTubeWorkspaceCommentSchema = z.object({ id: commentId, sourceId: z.string().max(500), channelId, threadId: commentId,
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/u).nullable(), parentId: commentId.nullable(), kind: z.enum(["comment", "reply"]), body: z.string().max(12000), bodyTruncated: z.boolean(),
  author: z.string().max(200), authorChannelId: channelId.nullable(), publishedAt: stamp, updatedAt: stamp, likeCount: integer, sourceUrl: z.string().url().max(2048) }).strict();
export type YouTubeWorkspaceComment = z.infer<typeof YouTubeWorkspaceCommentSchema>;
const triage = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: reference(120), assignee: z.string().max(180), notes: z.string().max(6000) }).strict();
export type YouTubeWorkspaceTriage = z.infer<typeof triage>;
const item = z.object({ comment: YouTubeWorkspaceCommentSchema, threadPublishedAt: stamp, version: integer.refine(value => value > 0), triage, observedAt: stamp, expiresAt: stamp }).strict();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value);
const metrics = z.object({ views: integer, estimatedMinutesWatched: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER), likes: integer, comments: integer, shares: integer, subscribersGained: integer, subscribersLost: integer }).strict();
export type YouTubeWorkspaceDailyMetrics = z.infer<typeof metrics>;
const daily = z.object({ date, metrics, observedAt: stamp, expiresAt: stamp }).strict();
const profile = z.object({ channelId, title: z.string().max(200), description: z.string().max(1000), verifiedAt: stamp, expiresAt: stamp }).strict();
const coverage = z.object({ windowStart: stamp, observedAt: stamp, topLevelWindowExhausted: z.boolean(), repliesExhausted: z.boolean(),
  communityPostsIncluded: z.literal(false), moderationIncluded: z.literal(false), directMessagesIncluded: z.literal(false), olderThreadsRefreshed: z.literal(false) }).strict();
const stage = z.object({ syncId: opaque, windowStart: stamp, startedAt: stamp, expiresAt: stamp, batches: integer,
  items: z.array(z.object({ comment: YouTubeWorkspaceCommentSchema, observedAt: stamp, expiresAt: stamp }).strict()).max(1000),
  serializedContinuation: z.string().max(1024 * 1024).nullable(), complete: z.boolean(), lastBatchId: opaque, lastBatchDigest: digest, observedAt: stamp }).strict();
const payload = z.object({ version: z.literal(1), familyId: digest, state: z.enum(["active", "purged"]), binding: YouTubeWorkspaceBindingSchema.nullable(), retiredBindingDigest: digest.nullable(), epoch: opaque,
  profile: profile.nullable(), comments: z.array(item).max(1000), commentsCoverage: coverage.nullable(), analytics: z.array(daily).max(4096),
  analyticsCoverage: z.object({ startDate: date, endDate: date, observedAt: stamp, timeZone: z.literal("America/Los_Angeles"), missingDays: z.literal("unavailable_not_zero"), providerProcessingLagPossible: z.literal(true) }).strict().nullable(),
  stage: stage.nullable(), updatedAt: stamp }).strict();
type Payload = z.infer<typeof payload>;
const base64 = z.string().max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const envelope = z.object({ version: z.literal(1), familyId: digest, revision: integer.refine(value => value > 0), keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u), iv: base64, tag: base64, ciphertext: base64 }).strict();
type Stored = { revision: number; value: Payload; sha256: string; byteLength: number };
const retentionMs = 29 * 86400_000, stagingMs = 24 * 3600_000, maximumBytes = 12 * 1024 * 1024, maximumPlainBytes = 8 * 1024 * 1024;
const queues = new Map<string, Promise<unknown>>();
export class YouTubeWorkspaceCacheError extends Error {
  constructor(readonly code: "YOUTUBE_CACHE_INPUT" | "YOUTUBE_CACHE_AUTHORITY" | "YOUTUBE_CACHE_CONFLICT" | "YOUTUBE_CACHE_UNAVAILABLE" | "YOUTUBE_CACHE_CAPACITY" | "YOUTUBE_CACHE_BUSY", readonly statusCode = 409) {
    super({ YOUTUBE_CACHE_INPUT: "Check the YouTube cache operation fields.", YOUTUBE_CACHE_AUTHORITY: "Current workspace access and a live YouTube resource are required.",
      YOUTUBE_CACHE_CONFLICT: "YouTube data changed. Refresh before retrying.", YOUTUBE_CACHE_UNAVAILABLE: "Private YouTube data needs administrator review.",
      YOUTUBE_CACHE_CAPACITY: "YouTube synchronization reached its explicit storage limit. Committed data was preserved.", YOUTUBE_CACHE_BUSY: "YouTube data is busy. Retry shortly." }[code]);
  }
}
function fail(code: YouTubeWorkspaceCacheError["code"], status = 409): never { throw new YouTubeWorkspaceCacheError(code, status); }
function check<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const parsed = schema.safeParse(value); if (!parsed.success) fail("YOUTUBE_CACHE_INPUT", 400); return parsed.data; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const resourceOf = ({ revision: _revision, ...binding }: YouTubeWorkspaceBinding): YouTubeWorkspaceResource => binding;
export function youtubeWorkspaceFamilyId(resource: YouTubeWorkspaceResource | YouTubeWorkspaceBinding) { const parsed = check(z.union([YouTubeWorkspaceResourceSchema, YouTubeWorkspaceBindingSchema]), resource); return hash(["youtube-workspace-family-v1", "revision" in parsed ? resourceOf(parsed) : parsed]); }
export function youtubeWorkspaceCachePath(resource: YouTubeWorkspaceResource | YouTubeWorkspaceBinding, root: string) { return join(resolve(root), "youtube_" + youtubeWorkspaceFamilyId(resource) + ".json"); }
function context(bindingInput: YouTubeWorkspaceBinding, epochInput: string, options: YouTubeWorkspaceCacheOptions) {
  const binding = check(YouTubeWorkspaceBindingSchema, bindingInput), epoch = check(opaque, epochInput), root = resolve(options.root), familyId = youtubeWorkspaceFamilyId(resourceOf(binding));
  const env = { ...(options.env || process.env) }, secret = env.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1";
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret) || !envelope.shape.keyId.safeParse(keyId).success || typeof options.authorize !== "function") fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
  const projectId = check(reference(160), options.projectId), groupId = check(reference(), options.groupId), groupEpoch = check(integer, options.groupEpoch), actorId = check(reference(), options.actorId), gateRoot = resolve(options.gateRoot), capability = options.capability, authorize = options.authorize, clock = options.now || Date.now;
  const key = createHash("sha256").update("phantomforce:youtube-workspace-cache:v1\0").update(secret).digest(), path = youtubeWorkspaceCachePath(resourceOf(binding), root);
  const assert = (op: z.infer<typeof operation>) => { try { assertGoogleGrantCapability(capability, { projectId, gateRoot, groupId, epoch: groupEpoch, operation: op === "purge" ? "purge" : "cache", resourceId: familyId, storageRoot: root }); } catch { fail("YOUTUBE_CACHE_AUTHORITY", 403); } };
  const now = () => check(integer, clock());
  async function admit(op: z.infer<typeof operation>) {
    assert(op); const expected = { actorId, resource: resourceOf(binding), bindingRevision: binding.revision, operation: op, epoch };
    let result: unknown; try { result = await authorize(structuredClone(expected)); } catch { return fail("YOUTUBE_CACHE_AUTHORITY", 403); }
    assert(op); const parsed = permit.safeParse(result);
    if (!parsed.success) fail("YOUTUBE_CACHE_AUTHORITY", 403);
    const { authorityRevision: _authority, ...actual } = parsed.data; if (hash(actual) !== hash(expected)) fail("YOUTUBE_CACHE_AUTHORITY", 403);
  }
  const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.youtube-workspace-cache", 1, projectId, groupId, familyId, revision, keyId]));
  return { binding, epoch, root, familyId, path, now, key, keyId, aad, assert, admit, projectId, groupId, groupEpoch, gateRoot, actorId };
}
type Context = ReturnType<typeof context>;
type StorageContext = Pick<Context, "root" | "path" | "familyId" | "keyId" | "key" | "aad" | "now">;
async function safeRoot(ctx: StorageContext, create = false) {
  await assertNativeGooglePrivateDirectory(ctx.root); if (create) await mkdir(ctx.root, { recursive: true, mode: 0o700 });
  try { const info = await lstat(ctx.root), actual = resolve(await realpath(ctx.root)); if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === "win32" ? actual.toLowerCase() !== ctx.root.toLowerCase() : actual !== ctx.root)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); }
  catch (error) { if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
}
async function read(ctx: StorageContext, path = ctx.path): Promise<Stored | null> {
  let handle;
  try {
    if (path !== ctx.path && path !== ctx.path + ".pending") fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    await safeRoot(ctx); const before = await lstat(path); if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > maximumBytes) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    handle = await open(path, "r"); const opened = await handle.stat(); if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    const buffers: Buffer[] = []; let bytes = 0; while (true) { const buffer = Buffer.alloc(65536), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break; bytes += part.bytesRead; if (bytes > maximumBytes) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); buffers.push(buffer.subarray(0, part.bytesRead)); }
    const encoded = Buffer.concat(buffers), sealed = envelope.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(encoded)));
    if (sealed.familyId !== ctx.familyId || sealed.keyId !== ctx.keyId || Buffer.from(sealed.iv, "base64").length !== 12 || Buffer.from(sealed.tag, "base64").length !== 16) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    const decipher = createDecipheriv("aes-256-gcm", ctx.key, Buffer.from(sealed.iv, "base64")); decipher.setAAD(ctx.aad(sealed.revision)); decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
    const bytesPlain = Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]); if (bytesPlain.length > maximumPlainBytes) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    const value = payload.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytesPlain)));
    if (value.familyId !== ctx.familyId || value.state === "active" && (!value.binding || youtubeWorkspaceFamilyId(resourceOf(value.binding)) !== ctx.familyId)
      || value.state === "active" && value.retiredBindingDigest !== null
      || value.state === "purged" && (!value.retiredBindingDigest || value.binding || value.profile || value.comments.length || value.analytics.length || value.stage || value.commentsCoverage || value.analyticsCoverage)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
    validateContent(value, ctx.now()); return { revision: sealed.revision, value, sha256: createHash("sha256").update(encoded).digest("hex"), byteLength: encoded.byteLength };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; return fail("YOUTUBE_CACHE_UNAVAILABLE", 503); }
  finally { await handle?.close(); }
}
function commentValid(value: YouTubeWorkspaceComment, binding: YouTubeWorkspaceBinding) {
  if (value.channelId !== binding.channelId || value.sourceId !== `youtube:${binding.channelId}:${value.id}` || Boolean(value.parentId) !== (value.kind === "reply")) fail("YOUTUBE_CACHE_INPUT", 400);
  const url = new URL(value.videoId ? "https://www.youtube.com/watch" : `https://www.youtube.com/channel/${binding.channelId}`); if (value.videoId) url.searchParams.set("v", value.videoId); url.searchParams.set("lc", value.id);
  if (value.sourceUrl !== url.href) fail("YOUTUBE_CACHE_INPUT", 400);
}
function validateContent(value: Payload, at: number) {
  const seen = new Set<string>(), days = new Set<string>();
  for (const row of value.comments) { if (!value.binding || seen.has(row.comment.id)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); seen.add(row.comment.id); commentValid(row.comment, value.binding); validateLifetime(row.observedAt, row.expiresAt, at); }
  if (value.stage) { const seenStage = new Set<string>(); for (const row of value.stage.items) { if (!value.binding || seenStage.has(row.comment.id)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); seenStage.add(row.comment.id); commentValid(row.comment, value.binding); validateLifetime(row.observedAt, row.expiresAt, at); } }
  for (const row of value.analytics) { if (days.has(row.date)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); days.add(row.date); validateLifetime(row.observedAt, row.expiresAt, at); }
  if (value.profile) { if (value.profile.channelId !== value.binding?.channelId) fail("YOUTUBE_CACHE_UNAVAILABLE", 503); validateLifetime(value.profile.verifiedAt, value.profile.expiresAt, at); }
}
function validateLifetime(observedAt: string, expiresAt: string, at: number) { const observed = Date.parse(observedAt), expires = Date.parse(expiresAt); if (observed > at + 30_000 || expires <= observed || expires - observed > retentionMs) fail("YOUTUBE_CACHE_INPUT", 400); }
function active(ctx: Context, stored: Stored | null) { if (!stored || stored.value.state !== "active" || stored.value.epoch !== ctx.epoch || hash(stored.value.binding) !== hash(ctx.binding)) fail("YOUTUBE_CACHE_CONFLICT"); return stored; }
function visible(value: Payload, at: number) { const result = structuredClone(value); result.comments = result.comments.filter(row => Date.parse(row.expiresAt) > at); result.analytics = result.analytics.filter(row => Date.parse(row.expiresAt) > at); if (result.profile && Date.parse(result.profile.expiresAt) <= at) result.profile = null; if (result.stage && Date.parse(result.stage.expiresAt) <= at) result.stage = null;
  if (result.commentsCoverage && Date.parse(result.commentsCoverage.observedAt) + retentionMs <= at) result.commentsCoverage = null;
  if (result.analyticsCoverage && Date.parse(result.analyticsCoverage.observedAt) + retentionMs <= at) result.analyticsCoverage = null;
  return result; }
function pendingScope(ctx: Context, pending: Stored, revision: number) {
  const value = pending.value;
  if ((pending.revision !== revision && pending.revision !== revision + 1) || value.epoch !== ctx.epoch
    || (value.state === "active" ? hash(value.binding) !== hash(ctx.binding) : value.retiredBindingDigest !== hash(ctx.binding))) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
}
/** Called only while holding the exact family leaf lock. Uncommitted encrypted
 * data is discarded, never promoted. A malformed/partial/wrong-scope file is
 * preserved for explicit repair; no unknown file is silently reset or deleted. */
async function discardPending(ctx: Context, stored: Stored | null, op: z.infer<typeof operation>) {
  const pending = await read(ctx, ctx.path + ".pending"); if (!pending) return;
  pendingScope(ctx, pending, stored?.revision || 0); await ctx.admit(op); ctx.assert(op);
  // Trusted writers share the exclusive family lock. Check again after the
  // asynchronous authorizer so replaced or hard-linked artifacts fail closed.
  const current = await read(ctx, ctx.path + ".pending");
  if (!current || current.sha256 !== pending.sha256 || current.byteLength !== pending.byteLength) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
  ctx.assert(op); await unlink(ctx.path + ".pending");
}
/** Offline startup metadata only. Caller proves process-wide writer quiescence;
 * this function neither acquires a project gate nor changes any file. The
 * authenticated journal must supply exact binding/epoch/indexed revision. PS
 * later deletes only the same exclusive-handle SHA/length receipt under its
 * startup lease. Never expose this helper or its receipts through HTTP. */
export async function inspectYouTubeWorkspacePending(binding: YouTubeWorkspaceBinding, epoch: string,
  options: Pick<YouTubeWorkspaceCacheOptions, "root" | "projectId" | "groupId" | "groupEpoch" | "gateRoot" | "env" | "now"> & { quiescent: true; expectedRevision: number }) {
  if (options.quiescent !== true) fail("YOUTUBE_CACHE_AUTHORITY", 403); const expected = check(integer, options.expectedRevision);
  const ctx = context(binding, epoch, { ...options, actorId: "startup-youtube-authentication", capability: undefined as unknown as GoogleGrantGateCapability,
    authorize: async () => { throw new Error("Startup pending discovery cannot authorize online cache operations."); } });
  const pending = await read(ctx, ctx.path + ".pending"); if (!pending) return null;
  pendingScope(ctx, pending, expected);
  const committed = await read(ctx);
  if ((!committed && expected !== 0) || committed && (committed.revision !== expected && committed.revision !== expected + 1)
    || committed?.value.state === "active" && (hash(committed.value.binding) !== hash(ctx.binding) || committed.value.epoch !== ctx.epoch)) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
  return { path: ctx.path + ".pending", sha256: pending.sha256, byteLength: pending.byteLength };
}
async function write(ctx: Context, revision: number, value: Payload, op: z.infer<typeof operation>) {
  check(payload, value); validateContent(value, ctx.now()); const text = JSON.stringify(value); if (Buffer.byteLength(text) > maximumPlainBytes) fail("YOUTUBE_CACHE_CAPACITY", 503);
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", ctx.key, iv); cipher.setAAD(ctx.aad(revision));
  const ciphertext = Buffer.concat([cipher.update(text), cipher.final()]); const sealed = JSON.stringify(envelope.parse({ version: 1, familyId: ctx.familyId, revision, keyId: ctx.keyId, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
  if (Buffer.byteLength(sealed) > maximumBytes) fail("YOUTUBE_CACHE_CAPACITY", 503);
  const pending = ctx.path + ".pending"; let ownsPending = false;
  try { const handle = await open(pending, "wx", 0o600); ownsPending = true; try { await handle.writeFile(sealed); await handle.sync(); } finally { await handle.close(); } await safeRoot(ctx); await ctx.admit(op); ctx.assert(op); await rename(pending, ctx.path); }
  finally { if (ownsPending) await unlink(pending).catch(() => undefined); }
}
async function mutate<T extends object>(ctx: Context, op: z.infer<typeof operation>, expected: number, work: (stored: Stored | null, at: number) => { value: Payload; result: T }, retryReceipt?: (stored: Stored) => T | undefined) {
  check(integer, expected); await ctx.admit(op); const prior = queues.get(ctx.path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(async () => {
    await safeRoot(ctx, true); const path = ctx.path + ".lock", deadline = performance.now() + 5000; let lock;
    while (!lock) { try { lock = await open(path, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("YOUTUBE_CACHE_BUSY", 503); await wait(20); } }
    try { await lock.writeFile(JSON.stringify({ pid: process.pid })); const stored = await read(ctx); await discardPending(ctx, stored, op);
      if (stored && stored.revision === expected + 1 && retryReceipt) { const receipt = retryReceipt(stored); if (receipt) { await ctx.admit(op); return { revision: stored.revision, ...receipt }; } }
      if ((stored?.revision || 0) !== expected || expected >= Number.MAX_SAFE_INTEGER) fail("YOUTUBE_CACHE_CONFLICT");
      const changed = work(stored, ctx.now()); await ctx.admit(op); const revision = expected + 1; await write(ctx, revision, changed.value, op); return { revision, ...changed.result };
    } finally { await lock.close(); await unlink(path); }
  }); queues.set(ctx.path, task); try { return await task; } finally { if (queues.get(ctx.path) === task) queues.delete(ctx.path); }
}
function empty(ctx: Context, at: number): Payload { return { version: 1, familyId: ctx.familyId, state: "active", binding: ctx.binding, retiredBindingDigest: null, epoch: ctx.epoch, profile: null, comments: [], commentsCoverage: null, analytics: [], analyticsCoverage: null, stage: null, updatedAt: new Date(at).toISOString() }; }
const defaultTriage = (): YouTubeWorkspaceTriage => ({ status: "new", priority: "normal", categoryId: "general", assignee: "", notes: "" });
export async function activateYouTubeWorkspaceCache(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "activate", fields.expectedRevision, (stored, at) => {
    if (stored && (stored.value.state === "active" || stored.value.epoch === ctx.epoch || stored.value.retiredBindingDigest === hash(ctx.binding))) fail("YOUTUBE_CACHE_CONFLICT");
    return { value: empty(ctx, at), result: {} };
  });
}
export async function readYouTubeWorkspaceCache(binding: YouTubeWorkspaceBinding, epoch: string, options: YouTubeWorkspaceCacheOptions) {
  const ctx = context(binding, epoch, options); await ctx.admit("read"); const stored = active(ctx, await read(ctx)); await ctx.admit("read"); const current = visible(stored.value, ctx.now());
  return { revision: stored.revision, binding: structuredClone(ctx.binding), profile: current.profile, comments: current.comments, commentsCoverage: current.commentsCoverage,
    analytics: current.analytics, analyticsCoverage: current.analyticsCoverage, stagePending: Boolean(current.stage), stagedItems: current.stage?.items.length || 0 };
}
export type YouTubeWorkspaceTransferEndpoint = { binding: YouTubeWorkspaceBinding; epoch: string; expectedRevision: number };
export type YouTubeWorkspaceTransferOptions = { source: YouTubeWorkspaceCacheOptions; destination: YouTubeWorkspaceCacheOptions; includeAnalytics?: boolean };
function transferContexts(sourceInput: YouTubeWorkspaceTransferEndpoint, destinationInput: YouTubeWorkspaceTransferEndpoint, options: YouTubeWorkspaceTransferOptions) {
  const endpoint = z.object({ binding: YouTubeWorkspaceBindingSchema, epoch: opaque, expectedRevision: integer }).strict(),
    sourceFields = check(endpoint, sourceInput), destinationFields = check(endpoint, destinationInput), source = context(sourceFields.binding, sourceFields.epoch, options.source),
    destinationAuthorize = options.destination.authorize;
  const destination = context(destinationFields.binding, destinationFields.epoch, { ...options.destination, authorize: async request => {
    const permission = await destinationAuthorize(request);
    // Recheck source after destination's asynchronous permission check, including
    // the final admission after fsync and immediately before rename.
    await source.admit("read"); return permission;
  } });
  const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (source.projectId !== destination.projectId || source.groupId !== destination.groupId || source.groupEpoch !== destination.groupEpoch
    || !samePath(source.root, destination.root) || !samePath(source.gateRoot, destination.gateRoot) || source.actorId !== destination.actorId
    || source.keyId !== destination.keyId || !source.key.equals(destination.key) || source.binding.tenantId !== destination.binding.tenantId
    || source.binding.principalId !== destination.binding.principalId || source.binding.channelId !== destination.binding.channelId
    || source.familyId === destination.familyId || source.binding.connectionId === destination.binding.connectionId) fail("YOUTUBE_CACHE_INPUT", 400);
  return { source, destination, sourceFields, destinationFields, includeAnalytics: check(z.boolean().default(true), options.includeAnalytics) };
}
type TransferContexts = ReturnType<typeof transferContexts>;
function transferContent(value: Payload, includeAnalytics = true) {
  // Provider timestamps/expiry and human triage stay intact. A transport cursor
  // or partial stage cannot migrate to a new authorization context.
  return structuredClone({ profile: value.profile, comments: value.comments, commentsCoverage: value.commentsCoverage,
    analytics: includeAnalytics ? value.analytics : [], analyticsCoverage: includeAnalytics ? value.analyticsCoverage : null });
}
function transferDigest(contexts: TransferContexts, content: ReturnType<typeof transferContent>) {
  return hash(["youtube-workspace-transfer-v1", contexts.source.projectId, contexts.source.groupId, contexts.source.groupEpoch,
    contexts.sourceFields, contexts.destinationFields, contexts.includeAnalytics, content]);
}
function emptyTransferTarget(value: Payload) {
  return value.profile === null && value.comments.length === 0 && value.commentsCoverage === null
    && value.analytics.length === 0 && value.analyticsCoverage === null && value.stage === null;
}
async function transferSource(contexts: TransferContexts) {
  const { source, sourceFields } = contexts; await source.admit("read"); const stored = active(source, await read(source));
  if (stored.revision !== sourceFields.expectedRevision) fail("YOUTUBE_CACHE_CONFLICT");
  await source.admit("read"); return transferContent(visible(stored.value, source.now()), contexts.includeAnalytics);
}
/** Read-only transfer plan for the coordinator's durable digest intent. It never
 * returns comment bodies or writes/initializes storage. Both resources require
 * their own exact capability and current workspace actor permission. */
export async function inspectYouTubeWorkspaceTransfer(sourceInput: YouTubeWorkspaceTransferEndpoint, destinationInput: YouTubeWorkspaceTransferEndpoint, options: YouTubeWorkspaceTransferOptions) {
  const contexts = transferContexts(sourceInput, destinationInput, options), content = await transferSource(contexts), { destination, destinationFields } = contexts;
  await destination.admit("sync"); const stored = active(destination, await read(destination));
  if (stored.revision !== destinationFields.expectedRevision || !emptyTransferTarget(stored.value)) fail("YOUTUBE_CACHE_CONFLICT");
  await destination.admit("sync"); await contexts.source.admit("read");
  return { sourceRevision: contexts.sourceFields.expectedRevision, destinationRevision: stored.revision, transferDigest: transferDigest(contexts, content),
    comments: content.comments.length, dailyRows: content.analytics.length };
}
/** Copy only an accepted plan into a newly installed empty cache. The caller
 * journals the digest before invoking this helper and freezes source mutations
 * until publication/compensation. Exact +1 destination bytes acknowledge a lost
 * write response without repeating or extending observed-data retention. */
export async function transferYouTubeWorkspaceCache(sourceInput: YouTubeWorkspaceTransferEndpoint, destinationInput: YouTubeWorkspaceTransferEndpoint,
  input: { expectedTransferDigest: string }, options: YouTubeWorkspaceTransferOptions) {
  const fields = check(z.object({ expectedTransferDigest: digest }).strict(), input), contexts = transferContexts(sourceInput, destinationInput, options), { source, destination, destinationFields } = contexts;
  await source.admit("read"); await destination.admit("sync");
  const receipt = (stored: Stored) => {
    if (!contexts.includeAnalytics && (stored.value.analytics.length || stored.value.analyticsCoverage !== null)) return undefined;
    const content = transferContent(active(destination, stored).value);
    if (transferDigest(contexts, content) !== fields.expectedTransferDigest) return undefined;
    return { sourceRevision: contexts.sourceFields.expectedRevision, transferDigest: fields.expectedTransferDigest, comments: content.comments.length, dailyRows: content.analytics.length };
  };
  const current = await read(destination);
  if (current?.revision === destinationFields.expectedRevision + 1) {
    const accepted = receipt(current); if (!accepted) fail("YOUTUBE_CACHE_CONFLICT");
    await source.admit("read"); await destination.admit("sync"); return { revision: current.revision, ...accepted };
  }
  const content = await transferSource(contexts);
  if (transferDigest(contexts, content) !== fields.expectedTransferDigest) fail("YOUTUBE_CACHE_CONFLICT");
  const result = await mutate(destination, "sync", destinationFields.expectedRevision, (stored, at) => {
    if (!emptyTransferTarget(active(destination, stored).value)) fail("YOUTUBE_CACHE_CONFLICT");
    return { value: { ...empty(destination, at), ...content }, result: { sourceRevision: contexts.sourceFields.expectedRevision,
      transferDigest: fields.expectedTransferDigest, comments: content.comments.length, dailyRows: content.analytics.length } };
  }, receipt);
  await source.admit("read"); return result;
}
/** Status projection for workspace readers. No comment body, triage, daily row
 * or provider checkpoint is copied into the returned object. */
export async function readYouTubeWorkspaceMetadata(binding: YouTubeWorkspaceBinding, epoch: string, options: YouTubeWorkspaceCacheOptions) {
  const ctx = context(binding, epoch, options); await ctx.admit("read"); const stored = active(ctx, await read(ctx)); await ctx.admit("read");
  const at = ctx.now(), value = stored.value, freshStage = value.stage && Date.parse(value.stage.expiresAt) > at ? value.stage : null;
  return { revision: stored.revision, binding: structuredClone(ctx.binding), profile: value.profile && Date.parse(value.profile.expiresAt) > at ? structuredClone(value.profile) : null,
    commentsCoverage: value.commentsCoverage && Date.parse(value.commentsCoverage.observedAt) + retentionMs > at ? structuredClone(value.commentsCoverage) : null,
    analyticsCoverage: value.analyticsCoverage && Date.parse(value.analyticsCoverage.observedAt) + retentionMs > at ? structuredClone(value.analyticsCoverage) : null,
    commentCount: value.comments.filter(row => Date.parse(row.expiresAt) > at).length, stagePending: Boolean(freshStage), stagedItems: freshStage?.items.length || 0 };
}
export async function readYouTubeWorkspaceStage(binding: YouTubeWorkspaceBinding, epoch: string, options: YouTubeWorkspaceCacheOptions) {
  const ctx = context(binding, epoch, options); await ctx.admit("sync"); const stored = active(ctx, await read(ctx)); await ctx.admit("sync"); const current = visible(stored.value, ctx.now());
  return { revision: stored.revision, stage: current.stage ? { ...current.stage, continuation: current.stage.serializedContinuation === null ? null : JSON.parse(current.stage.serializedContinuation), serializedContinuation: undefined } : null };
}
export async function stageYouTubeWorkspaceComments(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number; syncId: string; batchId: string; windowStart: string; observedAt: string; items: YouTubeWorkspaceComment[]; continuation: unknown | null; complete: boolean }, options: YouTubeWorkspaceCacheOptions) {
  const raw = structuredClone(input), fields = check(z.object({ epoch: opaque, expectedRevision: integer, syncId: opaque, batchId: opaque, windowStart: stamp, observedAt: stamp, items: z.array(YouTubeWorkspaceCommentSchema).max(1000), continuation: z.unknown().nullable(), complete: z.boolean() }).strict(), raw), ctx = context(binding, fields.epoch, options);
  let serialized: string | null = null; try { serialized = fields.continuation === null ? null : JSON.stringify(fields.continuation); } catch { fail("YOUTUBE_CACHE_INPUT", 400); }
  if (serialized !== null && (typeof serialized !== "string" || Buffer.byteLength(serialized) > 1024 * 1024)) fail("YOUTUBE_CACHE_CAPACITY", 503);
  if (fields.complete !== (serialized === null)) fail("YOUTUBE_CACHE_INPUT", 400);
  return mutate(ctx, "sync", fields.expectedRevision, (record, at) => {
    const stored = active(ctx, record), value = visible(stored.value, at), previous = value.stage;
    if (Date.parse(fields.observedAt) > at + 30_000 || Date.parse(fields.observedAt) < at - stagingMs || Date.parse(fields.windowStart) > Date.parse(fields.observedAt)) fail("YOUTUBE_CACHE_INPUT", 400);
    if (previous && (previous.syncId !== fields.syncId || previous.windowStart !== fields.windowStart || previous.complete || previous.lastBatchId === fields.batchId)) fail("YOUTUBE_CACHE_CONFLICT");
    const ids = new Set(previous?.items.map(row => row.comment.id) || []), additions = fields.items.map(comment => { commentValid(comment, ctx.binding); if (ids.has(comment.id)) fail("YOUTUBE_CACHE_INPUT", 400); ids.add(comment.id); return { comment, observedAt: fields.observedAt, expiresAt: new Date(Date.parse(fields.observedAt) + retentionMs).toISOString() }; });
    if (ids.size > 1000 || (previous?.batches || 0) >= 4096) fail("YOUTUBE_CACHE_CAPACITY", 503);
    value.stage = { syncId: fields.syncId, windowStart: fields.windowStart, startedAt: previous?.startedAt || new Date(at).toISOString(), expiresAt: previous?.expiresAt || new Date(at + stagingMs).toISOString(), batches: (previous?.batches || 0) + 1,
      items: [...(previous?.items || []), ...additions], serializedContinuation: serialized, complete: fields.complete, lastBatchId: fields.batchId, lastBatchDigest: hash(fields), observedAt: fields.observedAt };
    value.updatedAt = new Date(at).toISOString(); return { value, result: { complete: fields.complete, stagedItems: ids.size } };
  });
}
export async function commitYouTubeWorkspaceComments(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number; syncId: string }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer, syncId: opaque }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "sync", fields.expectedRevision, (record, at) => { const stored = active(ctx, record), value = visible(stored.value, at), current = value.stage;
    if (!current || current.syncId !== fields.syncId || !current.complete || current.serializedContinuation !== null || Date.parse(current.expiresAt) <= at) fail("YOUTUBE_CACHE_CONFLICT");
    const prior = new Map(value.comments.map(row => [row.comment.id, row])), roots = new Map(current.items.filter(row => row.comment.kind === "comment").map(row => [row.comment.threadId, row]));
    if (roots.size !== current.items.filter(row => row.comment.kind === "comment").length) fail("YOUTUBE_CACHE_INPUT", 400);
    const fresh = current.items.map(row => { const top = roots.get(row.comment.threadId); if (!top || Date.parse(top.comment.publishedAt) < Date.parse(current.windowStart) || row.comment.kind === "reply" && row.comment.parentId !== top.comment.id) fail("YOUTUBE_CACHE_INPUT", 400);
      const previous = prior.get(row.comment.id); if (previous && previous.version >= Number.MAX_SAFE_INTEGER) fail("YOUTUBE_CACHE_CAPACITY", 503);
      return { ...row, expiresAt: Date.parse(top.expiresAt) < Date.parse(row.expiresAt) ? top.expiresAt : row.expiresAt,
        threadPublishedAt: top.comment.publishedAt, version: (previous?.version || 0) + 1, triage: previous?.triage || defaultTriage() }; });
    const kept = value.comments.filter(row => Date.parse(row.threadPublishedAt) < Date.parse(current.windowStart) && !fresh.some(next => next.comment.id === row.comment.id));
    if (kept.length + fresh.length > 1000) fail("YOUTUBE_CACHE_CAPACITY", 503); value.comments = [...kept, ...fresh];
    value.commentsCoverage = { windowStart: current.windowStart, observedAt: current.observedAt, topLevelWindowExhausted: true, repliesExhausted: true, communityPostsIncluded: false, moderationIncluded: false, directMessagesIncluded: false, olderThreadsRefreshed: false };
    value.stage = null; value.updatedAt = new Date(at).toISOString(); return { value, result: { comments: value.comments.length } };
  });
}
export async function abandonYouTubeWorkspaceStage(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "sync", fields.expectedRevision, (record, at) => { const value = visible(active(ctx, record).value, at); value.stage = null; value.updatedAt = new Date(at).toISOString(); return { value, result: {} }; });
}
export async function writeYouTubeWorkspaceAnalytics(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number; channelId: string; observedAt: string; period: { startDate: string; endDate: string; timeZone: "America/Los_Angeles" }; observations: Array<{ date: string; metrics: YouTubeWorkspaceDailyMetrics }> }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer, channelId, observedAt: stamp, period: z.object({ startDate: date, endDate: date, timeZone: z.literal("America/Los_Angeles") }).strict(), observations: z.array(z.object({ date, metrics }).strict()).max(366) }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "sync", fields.expectedRevision, (record, at) => {
    const value = visible(active(ctx, record).value, at), { startDate, endDate } = fields.period, observed = Date.parse(fields.observedAt), ids = new Set<string>();
    if (fields.channelId !== ctx.binding.channelId || startDate > endDate || (Date.parse(endDate) - Date.parse(startDate)) / 86400_000 > 365 || observed > at + 30_000 || observed < at - stagingMs) fail("YOUTUBE_CACHE_INPUT", 400);
    for (const row of fields.observations) { if (row.date < startDate || row.date > endDate || ids.has(row.date)) fail("YOUTUBE_CACHE_INPUT", 400); ids.add(row.date); }
    const kept = value.analytics.filter(row => row.date < startDate || row.date > endDate), added = fields.observations.map(row => ({ ...row, observedAt: fields.observedAt, expiresAt: new Date(observed + retentionMs).toISOString() }));
    if (kept.length + added.length > 4096) fail("YOUTUBE_CACHE_CAPACITY", 503);
    value.analytics = [...kept, ...added].sort((a, b) => a.date.localeCompare(b.date)); value.analyticsCoverage = { ...fields.period, observedAt: fields.observedAt, missingDays: "unavailable_not_zero", providerProcessingLagPossible: true };
    value.updatedAt = new Date(at).toISOString(); return { value, result: { observations: added.length } };
  });
}
export async function updateYouTubeWorkspaceProfile(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number; profile: { channelId: string; title: string; description: string; verifiedAt: string } }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer, profile: profile.omit({ expiresAt: true }) }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "sync", fields.expectedRevision, (record, at) => { const value = visible(active(ctx, record).value, at); if (fields.profile.channelId !== ctx.binding.channelId || Date.parse(fields.profile.verifiedAt) < at - stagingMs) fail("YOUTUBE_CACHE_INPUT", 400); value.profile = { ...fields.profile, expiresAt: new Date(Date.parse(fields.profile.verifiedAt) + retentionMs).toISOString() }; value.updatedAt = new Date(at).toISOString(); return { value, result: {} }; });
}
export async function patchYouTubeWorkspaceTriage(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number; itemId: string; expectedItemVersion: number; patch: Partial<YouTubeWorkspaceTriage> }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer, itemId: commentId, expectedItemVersion: integer.refine(value => value > 0), patch: triage.partial().strict().refine(value => Object.keys(value).length > 0) }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "triage", fields.expectedRevision, (record, at) => { const value = visible(active(ctx, record).value, at), row = value.comments.find(row => row.comment.id === fields.itemId); if (!row || row.version !== fields.expectedItemVersion || row.version >= Number.MAX_SAFE_INTEGER) fail("YOUTUBE_CACHE_CONFLICT"); row.triage = { ...row.triage, ...fields.patch }; row.version++; value.updatedAt = new Date(at).toISOString(); return { value, result: { itemVersion: row.version } }; });
}
export async function expireYouTubeWorkspaceData(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "expire", fields.expectedRevision, (record, at) => { const before = active(ctx, record).value, value = visible(before, at), removed = before.comments.length + before.analytics.length + (before.profile ? 1 : 0) + (before.stage ? before.stage.items.length + 1 : 0)
      - value.comments.length - value.analytics.length - (value.profile ? 1 : 0) - (value.stage ? value.stage.items.length + 1 : 0);
    if (!value.comments.length) value.commentsCoverage = null; if (!value.analytics.length) value.analyticsCoverage = null; value.updatedAt = new Date(at).toISOString(); return { value, result: { removed } }; });
}
export async function purgeYouTubeWorkspaceCache(binding: YouTubeWorkspaceBinding, input: { epoch: string; expectedRevision: number }, options: YouTubeWorkspaceCacheOptions) {
  const fields = check(z.object({ epoch: opaque, expectedRevision: integer }).strict(), input), ctx = context(binding, fields.epoch, options);
  return mutate(ctx, "purge", fields.expectedRevision, (record, at) => { if (record?.value.state === "active") active(ctx, record); if (record && record.value.epoch !== ctx.epoch) fail("YOUTUBE_CACHE_CONFLICT"); const value = empty(ctx, at); value.state = "purged"; value.retiredBindingDigest = hash(ctx.binding); value.binding = null; return { value, result: { purged: true as const } }; }, stored => stored.value.state === "purged" && stored.value.epoch === ctx.epoch && stored.value.retiredBindingDigest === hash(ctx.binding) ? { purged: true as const } : undefined);
}
/** Manager/lifecycle-only metadata used to recover an indexed one-revision leaf
 * write. The returned DTO deliberately contains no profile, body or cursor. */
export async function inspectYouTubeWorkspaceCache(binding: YouTubeWorkspaceBinding, epoch: string, options: YouTubeWorkspaceCacheOptions) {
  const ctx = context(binding, epoch, options); await ctx.admit("recover"); const stored = await read(ctx); await ctx.admit("recover");
  return { revision: stored?.revision || 0, state: stored?.value.state || "missing", binding: stored?.value.binding || null, epoch: stored?.value.epoch || null };
}
const retiredRefSchema = z.object({ familyId: digest, epoch: opaque, revision: integer.refine(value => value > 0), retiredBindingDigest: digest }).strict();
export type RetiredYouTubeFamilyRef = z.infer<typeof retiredRefSchema>;
export type RetiredYouTubeFamilyOptions = Pick<YouTubeWorkspaceCacheOptions, "root" | "projectId" | "groupId" | "groupEpoch" | "gateRoot" | "capability" | "env" | "now">;
function retiredContext(input: RetiredYouTubeFamilyRef, options: Omit<RetiredYouTubeFamilyOptions, "capability"> & { capability?: GoogleGrantGateCapability }, startupQuiescent = false) {
  const ref = check(retiredRefSchema, input), root = resolve(options.root), gateRoot = resolve(options.gateRoot), projectId = check(reference(160), options.projectId), groupId = check(reference(), options.groupId), groupEpoch = check(integer, options.groupEpoch);
  const source = options.env || process.env, secret = source.PHANTOMFORCE_OAUTH_VAULT_SECRET, keyId = source.PHANTOMFORCE_OAUTH_VAULT_KEY_ID || "oauth-v1", capability = options.capability, clock = options.now || Date.now;
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 4096 || secret !== secret.trim() || /[\u0000-\u001f\u007f]/u.test(secret) || !envelope.shape.keyId.safeParse(keyId).success) fail("YOUTUBE_CACHE_UNAVAILABLE", 503);
  const assert = () => { if (startupQuiescent) return; try { assertGoogleGrantCapability(capability, { projectId, gateRoot, groupId, epoch: groupEpoch, operation: "purge", resourceId: ref.familyId, storageRoot: root }); } catch { fail("YOUTUBE_CACHE_AUTHORITY", 403); } };
  assert(); const key = createHash("sha256").update("phantomforce:youtube-workspace-cache:v1\0").update(secret).digest();
  return { ref, root, familyId: ref.familyId, path: join(root, "youtube_" + ref.familyId + ".json"), key, keyId, now: () => check(integer, clock()), assert,
    aad: (revision: number) => Buffer.from(JSON.stringify(["phantomforce.youtube-workspace-cache", 1, projectId, groupId, ref.familyId, revision, keyId])) };
}
type RetiredContext = ReturnType<typeof retiredContext>;
async function retiredState(ctx: RetiredContext) {
  ctx.assert(); const stored = await read(ctx); ctx.assert();
  if (stored && (stored.revision !== ctx.ref.revision || stored.value.state !== "purged" || stored.value.epoch !== ctx.ref.epoch || stored.value.retiredBindingDigest !== ctx.ref.retiredBindingDigest)) fail("YOUTUBE_CACHE_CONFLICT");
  const pending = await read(ctx, ctx.path + ".pending"); ctx.assert();
  if (pending && (!stored || pending.revision !== ctx.ref.revision && pending.revision !== ctx.ref.revision + 1 || pending.value.epoch !== ctx.ref.epoch
    || (pending.value.state === "purged" ? pending.value.retiredBindingDigest : hash(pending.value.binding)) !== ctx.ref.retiredBindingDigest)) fail("YOUTUBE_CACHE_CONFLICT");
  return { stored, pending };
}
/** Metadata only, using an opaque reference from the authenticated retirement
 * journal. No channel, principal, comment, note, profile or cursor is returned. */
export async function inspectRetiredYouTubeFamily(ref: RetiredYouTubeFamilyRef, options: RetiredYouTubeFamilyOptions) {
  const ctx = retiredContext(ref, options), state = await retiredState(ctx);
  return { state: state.stored ? "purged" as const : "missing" as const, revision: state.stored?.revision || 0, pending: Boolean(state.pending) };
}
export async function inspectRetiredYouTubePending(ref: RetiredYouTubeFamilyRef, options: Omit<RetiredYouTubeFamilyOptions, "capability"> & { quiescent: true }) {
  if (options.quiescent !== true) fail("YOUTUBE_CACHE_AUTHORITY", 403); const ctx = retiredContext(ref, options, true), { pending } = await retiredState(ctx);
  return pending ? { path: ctx.path + ".pending", sha256: pending.sha256, byteLength: pending.byteLength } : null;
}
/** Typed deletion of a previously purged family only. allowMissing is admitted
 * solely after the coordinator persists its deleting phase. Active or changed
 * payloads are never deleted, even with a valid project gate. */
export async function deleteRetiredYouTubeFamily(ref: RetiredYouTubeFamilyRef, input: { allowMissing: boolean }, options: RetiredYouTubeFamilyOptions) {
  const fields = check(z.object({ allowMissing: z.boolean() }).strict(), input), ctx = retiredContext(ref, options), prior = queues.get(ctx.path) || Promise.resolve();
  const task = prior.catch(() => undefined).then(async () => {
    ctx.assert(); await safeRoot(ctx, true); const lockPath = ctx.path + ".lock", deadline = performance.now() + 5000; let lock;
    while (!lock) { try { ctx.assert(); lock = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) fail("YOUTUBE_CACHE_BUSY", 503); await wait(20); } }
    try { await lock.writeFile(JSON.stringify({ pid: process.pid })); const state = await retiredState(ctx);
      if (!state.stored && !fields.allowMissing) fail("YOUTUBE_CACHE_CONFLICT");
      if (state.pending) { ctx.assert(); await unlink(ctx.path + ".pending"); }
      if (state.stored) { ctx.assert(); await unlink(ctx.path); }
      ctx.assert(); return { deleted: true as const };
    } finally { await lock.close(); await unlink(lockPath); }
  }); queues.set(ctx.path, task); try { return await task; } finally { if (queues.get(ctx.path) === task) queues.delete(ctx.path); }
}
