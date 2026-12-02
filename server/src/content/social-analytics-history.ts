import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, realpathSync, renameSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  SocialAnalyticsPlatform, SocialAnalyticsSnapshot, SocialMetric, SocialMetricDefinition,
} from "../connectors/social-analytics-connector.js";
import { getStoredSocialConnection, listStoredSocialAccounts, prepareSocialConnectionReadFence, socialConnectionRef, withSocialConnectionReadGate } from "../connectors/social-connection-store.js";

const platforms: SocialAnalyticsPlatform[] = ["youtube", "instagram", "facebook", "tiktok", "x", "linkedin", "pinterest"];
const metricKeys: SocialMetric[] = ["reach", "impressions", "views", "likes", "comments", "shares", "saves", "engagement", "followers", "posts"];
type Metrics = Record<SocialMetric, number | null>;
type Definitions = Partial<Record<SocialMetric, SocialMetricDefinition>>;
export type SocialContentObservation = {
  contentId: string; title: string; publishedAt: string | null; url: string | null; metrics: Metrics;
};
export type SocialAnalyticsObservation = {
  id: string; platform: SocialAnalyticsPlatform; accountId: string; connectionUpdatedAt: string;
  connectionIncarnation?: string; connectionRevision?: number;
  observedAt: string; period: string; source: string; provider: string;
  metrics: Metrics; metricDefinitions: Definitions; content: SocialContentObservation[];
};
type HistoryDocument = { schemaVersion: 1; tenantId: string; observations: SocialAnalyticsObservation[] };
export type SocialAnalyticsHistoryAuthority = { admit: () => Promise<void> };
export type SocialAudienceAccountInsight = {
  platform: SocialAnalyticsPlatform; accountId: string; connectionId: string; revision: number; connectionUpdatedAt: string;
  latestObservationId: string; observedAt: string; period: string; source: string; provider: string;
  metrics: Metrics; metricDefinitions: Definitions; fresh: boolean;
  history: Array<Pick<SocialAnalyticsObservation, "id" | "observedAt" | "period" | "metrics" | "metricDefinitions">>;
  rankingMetric: "views" | "engagement" | null;
  topContent: Array<SocialContentObservation & { observationId: string; observedAt: string; period: string }>;
};
export type SocialAudienceInsights = {
  schemaVersion: 1; tenantId: string; generatedAt: string;
  accounts: SocialAudienceAccountInsight[]; limitations: string[];
};

function clean(value: unknown, max = 300) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, max) : "";
}
function tenantKey(value: string) {
  const tenant = clean(value, 200);
  if (!tenant || tenant !== value) throw new Error("invalid_social_analytics_tenant");
  return tenant;
}
function pathFor(tenantId: string, root?: string) {
  const base = resolve(root || process.env.PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR
    || resolve(process.env.PHANTOMFORCE_SOCIAL_DATA_DIR || process.env.PHANTOMFORCE_DATA_DIR || ".phantom", "social-analytics-history"));
  return resolve(base, `${createHash("sha256").update(tenantKey(tenantId)).digest("hex")}.json`);
}
function timestamp(value: unknown) {
  const candidate = clean(value, 80);
  return /T.*(?:Z|[+-]\d{2}:?\d{2})$/iu.test(candidate) && Number.isFinite(Date.parse(candidate))
    ? new Date(candidate).toISOString() : null;
}
function metrics(raw: unknown): Metrics {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return Object.fromEntries(metricKeys.map((key) => [key,
    typeof value[key] === "number" && Number.isFinite(value[key]) && value[key] >= 0 ? value[key] : null,
  ])) as Metrics;
}
function definitions(raw: unknown): Definitions {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return Object.fromEntries(metricKeys.flatMap((key) => {
    const value = source[key] as Partial<SocialMetricDefinition> | undefined;
    if (!value || typeof value !== "object") return [];
    const definition: SocialMetricDefinition = {
      label: clean(value.label, 160), sourceMetric: clean(value.sourceMetric, 200),
      comparisonKey: clean(value.comparisonKey, 200), period: clean(value.period, 200),
    };
    if (!definition.sourceMetric || !definition.comparisonKey || !definition.period) return [];
    if (value.aggregatePeriod) definition.aggregatePeriod = clean(value.aggregatePeriod, 200);
    if (value.itemLabel) definition.itemLabel = clean(value.itemLabel, 40);
    if (Number.isSafeInteger(value.reportedItems) && value.reportedItems! >= 0) definition.reportedItems = value.reportedItems;
    if (Number.isSafeInteger(value.totalItems) && value.totalItems! >= 0) definition.totalItems = value.totalItems;
    return [[key, definition]];
  }));
}
function contentUrl(platform: SocialAnalyticsPlatform, raw: unknown, contentId: string) {
  // Retain public content references only, stripping share/tracking parameters.
  try {
    const url = new URL(clean(raw, 2_000));
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (platform === "youtube" && ["www.youtube.com", "youtube.com"].includes(url.hostname)
      && url.pathname === "/watch" && url.searchParams.get("v") === contentId) {
      return `https://www.youtube.com/watch?v=${encodeURIComponent(contentId)}`;
    }
    if (platform === "tiktok" && ["www.tiktok.com", "tiktok.com"].includes(url.hostname)
      && /^\/@[^/]+\/video\/[^/]+\/?$/u.test(url.pathname)
      && url.pathname.split("/")[3] === contentId) return `https://www.tiktok.com${url.pathname.replace(/\/$/u, "")}`;
  } catch { /* Unavailable is safer than retaining an arbitrary/token-bearing URL. */ }
  return null;
}
function normalizeObservation(raw: SocialAnalyticsObservation): SocialAnalyticsObservation {
  if (!raw || typeof raw !== "object" || !platforms.includes(raw.platform)) throw new Error("invalid_social_analytics_observation");
  const accountId = clean(raw.accountId, 300);
  const connectionUpdatedAt = timestamp(raw.connectionUpdatedAt);
  const observedAt = timestamp(raw.observedAt);
  if (!accountId || !connectionUpdatedAt || !observedAt || !clean(raw.period)) throw new Error("unbound_social_analytics_observation: Reconnect and sync the account to retain history.");
  return {
    id: clean(raw.id, 80), platform: raw.platform, accountId, connectionUpdatedAt, observedAt,
    ...(raw.connectionIncarnation !== undefined ? { connectionIncarnation: incarnation(raw.connectionIncarnation), connectionRevision: revision(raw.connectionRevision) } : raw.connectionRevision !== undefined ? invalid() : {}),
    period: clean(raw.period), source: clean(raw.source), provider: clean(raw.provider, 160),
    metrics: metrics(raw.metrics), metricDefinitions: definitions(raw.metricDefinitions),
    content: Array.isArray(raw.content) ? raw.content.slice(0, 20).flatMap((item) => {
      const contentId = clean(item?.contentId, 200);
      if (!contentId) return [];
      return [{ contentId, title: clean(item.title, 500), publishedAt: timestamp(item.publishedAt),
        url: contentUrl(raw.platform, item.url, contentId), metrics: metrics(item.metrics) }];
    }) : [],
  };
}
function fromSnapshot(snapshot: SocialAnalyticsSnapshot) {
  const observation = normalizeObservation({
    id: "", platform: snapshot.platform, accountId: snapshot.accountId || "",
    connectionUpdatedAt: snapshot.connectionUpdatedAt || "", observedAt: snapshot.syncedAt,
    connectionIncarnation: snapshot.connectionIncarnation, connectionRevision: snapshot.connectionRevision,
    period: snapshot.period, source: snapshot.source, provider: snapshot.provider,
    metrics: metrics(snapshot), metricDefinitions: snapshot.metricDefinitions,
    content: snapshot.seriesKind === "content" ? snapshot.series.map((point) => ({
      contentId: point.contentId || "", title: point.title || "", publishedAt: point.publishedAt || null,
      url: point.url || null, metrics: metrics(point),
    })) : [],
  });
  observation.id = createHash("sha256").update(JSON.stringify(observation)).digest("hex");
  return observation;
}
const maxBytes = 16 * 1024 * 1024;
const maxObservations = 1000;
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function invalid(): never { throw new Error("invalid_social_analytics_history_document"); }
function incarnation(value: unknown) { if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(value)) return invalid(); return value; }
function revision(value: unknown) { if (!Number.isSafeInteger(value) || (value as number) < 1) return invalid(); return value as number; }
const canonicalPath = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")];
const publicRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(part => resolve(root, part)));
function inside(parent: string, child: string) { const tail = relative(canonicalPath(parent), canonicalPath(child)); return tail === "" || tail !== ".." && !tail.startsWith(".." + sep) && !isAbsolute(tail); }
function privateLocation(root: string) {
  if (codeRoots.some(base => canonicalPath(base) === canonicalPath(root)) || publicRoots.some(base => inside(base, root))) throw new Error("social_analytics_history_private_root");
  for (const base of publicRoots) { try { if (inside(realpathSync(base), root)) throw new Error("social_analytics_history_private_root"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
}
function resolvedPrivateRoot(root: string) {
  privateLocation(root); let anchor = root;
  for (;;) { try { const actual = realpathSync(anchor), info = lstatSync(actual); if (!info.isDirectory() || info.isSymbolicLink()) invalid(); const selected = resolve(actual, relative(anchor, root)); privateLocation(selected); return selected; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const parent = dirname(anchor); if (parent === anchor) throw error; anchor = parent; } }
}
type Context = { tenantId: string; lexicalRoot: string; root: string; path: string; admit: () => Promise<void>; directory: Stats | null };
function directoryIdentity(root: string) { try { const info = lstatSync(root); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("social_analytics_history_root_changed"); return info; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; } }
function context(tenantId: string, options: { root?: string } & SocialAnalyticsHistoryAuthority): Context {
  const scope = tenantKey(tenantId), path = pathFor(scope, options.root), lexicalRoot = dirname(path), root = resolvedPrivateRoot(lexicalRoot), admit = options.admit;
  if (typeof admit !== "function") throw new Error("social_analytics_history_authority");
  return { tenantId: scope, lexicalRoot, root, path: resolve(root, basename(path)), admit, directory: directoryIdentity(root) };
}
function assertRoot(ctx: Context) { if (canonicalPath(resolvedPrivateRoot(ctx.lexicalRoot)) !== canonicalPath(ctx.root)) throw new Error("social_analytics_history_root_changed"); const current = directoryIdentity(ctx.root); if (ctx.directory && (!current || current.dev !== ctx.directory.dev || current.ino !== ctx.directory.ino)) throw new Error("social_analytics_history_root_changed"); if (!ctx.directory) ctx.directory = current; }
function regular(info: Stats) { return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && Number.isSafeInteger(info.size) && info.size >= 0 && info.size <= maxBytes; }
function sameFile(left: Stats, right: Stats) { return regular(left) && regular(right) && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs; }
type Head = { bytes: Buffer; info: Stats; hash: string } | null;
function readPinned(path: string): Head {
  let fd: number | undefined, existed = false;
  try { const named = lstatSync(path); existed = true; if (!regular(named)) throw new Error("social_analytics_history_storage"); fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const before = fstatSync(fd); if (!sameFile(named, before)) throw new Error("social_analytics_history_storage");
    const bytes = Buffer.alloc(before.size); let offset = 0; while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("social_analytics_history_storage"); offset += count; }
    if (!sameFile(before, fstatSync(fd)) || !sameFile(before, lstatSync(path))) throw new Error("social_analytics_history_storage"); return { bytes, info: before, hash: digest(bytes) };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && !existed) return null; throw error; } finally { if (fd !== undefined) closeSync(fd); }
}
function assertHead(ctx: Context, head: Head) { assertRoot(ctx); const now = readPinned(ctx.path); if (head === null ? now !== null : !now || !sameFile(head.info, now.info) || head.hash !== now.hash) throw new Error("social_analytics_history_changed"); }
function readDocument(ctx: Context) {
  assertRoot(ctx); const head = readPinned(ctx.path); if (!head) return { head, document: { schemaVersion: 1 as const, tenantId: ctx.tenantId, observations: [] as SocialAnalyticsObservation[] } };
  let document: HistoryDocument; try { document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(head.bytes)); } catch { return invalid(); }
  if (document?.schemaVersion !== 1 || document.tenantId !== ctx.tenantId || !Array.isArray(document.observations) || document.observations.length > maxObservations) return invalid();
  // Validate views while retaining original existing JSON properties on append.
  document.observations.forEach(normalizeObservation); return { head, document };
}
function currentAccount(platform: SocialAnalyticsPlatform, tenantId: string, connectionId?: string) {
  const connection = getStoredSocialConnection(platform, tenantId, connectionId);
  const accountId = clean(platform === "instagram" ? connection?.businessAccountId || connection?.accountId : platform === "facebook" ? connection?.pageId || connection?.accountId : connection?.accountId);
  return connection && accountId ? { accountId, revision: timestamp(connection.updatedAt), incarnation: connection.incarnation, connectionRevision: connection.revision, issuerState: connection.issuerState, ref: socialConnectionRef(connection, tenantId) } : null;
}
function matches(current: ReturnType<typeof currentAccount>, observation: SocialAnalyticsObservation) { return current && current.accountId === observation.accountId && current.revision === observation.connectionUpdatedAt && current.incarnation === observation.connectionIncarnation && current.connectionRevision === observation.connectionRevision; }
const readFrames = new WeakMap<object, { assertCurrent(): void }>();
export function prepareSocialAnalyticsHistoryReadFence(actualIssuedView: object) {
  const frame = readFrames.get(actualIssuedView); if (!frame) throw new Error("social_analytics_history_unissued_view"); frame.assertCurrent(); return frame;
}
function readFrame(ctx: Context, head: Head, sourceFence: { assertCurrent(): void }) { return Object.freeze({ assertCurrent() { sourceFence.assertCurrent(); assertHead(ctx, head); } }); }
function artifactNames(ctx: Context) { let directory; try { directory = opendirSync(ctx.root, { bufferSize: 16 }); const names: string[] = []; let visited = 0; for (;;) { const entry = directory.readSync(); if (!entry) break; if (++visited > 100000) throw new Error("social_analytics_history_capacity"); if (entry.name.startsWith(basename(ctx.path) + ".")) names.push(entry.name); } return names; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; } finally { directory?.closeSync(); } }
function ownNamed(path: string, fd: number, info: Stats, hash: string) { const now = readPinned(path); return now !== null && now.info.dev === info.dev && now.info.ino === info.ino && now.hash === hash && sameFile(now.info, fstatSync(fd)); }
function documentLock(ctx: Context) {
  assertRoot(ctx); if (artifactNames(ctx).length) throw new Error("social_analytics_history_busy"); const path = ctx.path + ".lock", bytes = Buffer.from(JSON.stringify({ version: 2, id: randomUUID() })); let fd: number | undefined;
  try { fd = openSync(path, "wx+", 0o600); writeSync(fd, bytes); fsyncSync(fd); const info = fstatSync(fd), hash = digest(bytes), owned = () => fd !== undefined && ownNamed(path, fd, info, hash);
    return { assertCurrent() { assertRoot(ctx); if (!owned()) throw new Error("social_analytics_history_busy"); }, release() { try { if (owned()) { closeSync(fd!); fd = undefined; unlinkSync(path); } } finally { if (fd !== undefined) { closeSync(fd); fd = undefined; } } } };
  } catch (error) { if (fd !== undefined) closeSync(fd); throw error; }
}
export async function appendSocialAnalyticsObservation(input: { tenantId: string; snapshot: SocialAnalyticsSnapshot; root?: string; overflowPolicy?: "reject" | "drop_oldest" } & SocialAnalyticsHistoryAuthority) {
  const ctx = context(input.tenantId, input), observation = fromSnapshot(structuredClone(input.snapshot)), policy = input.overflowPolicy || "reject";
  if (!["reject", "drop_oldest"].includes(policy)) throw new Error("social_analytics_history_input");
  if (!observation.connectionIncarnation || !observation.connectionRevision) throw new Error("unbound_social_analytics_observation");
  if (Date.parse(observation.observedAt) > Date.now() + 5 * 60_000) throw new Error("future_social_analytics_observation: Check the server clock and sync again.");
  await ctx.admit(); const current = currentAccount(observation.platform, ctx.tenantId, observation.connectionIncarnation); if (!matches(current, observation)) throw new Error("stale_social_analytics_observation: Sync the current connected account again.");
  return withSocialConnectionReadGate(current!.ref, async sourceFence => {
    assertRoot(ctx); mkdirSync(ctx.root, { recursive: true }); assertRoot(ctx); const lock = documentLock(ctx); let pending: FileHandle | undefined, pendingInfo: Stats | undefined, pendingHash = "";
    try {
      const { document, head } = readDocument(ctx), existing = document.observations.find(item => item.id === observation.id);
      if (existing) { await ctx.admit(); sourceFence.assertCurrent(); lock.assertCurrent(); assertHead(ctx, head); const result = { observation: normalizeObservation(existing), created: false, dropped: 0 }; readFrames.set(result, readFrame(ctx, head, prepareSocialConnectionReadFence(current!.ref, { requireUnexpired: true }))); return result; }
      if (document.observations.length >= maxObservations && policy !== "drop_oldest") throw new Error("social_analytics_history_capacity");
      document.observations.push(observation); document.observations.sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
      const dropped = Math.max(0, document.observations.length - maxObservations);
      if (dropped) document.observations = document.observations.slice(-maxObservations);
      if (!document.observations.some(item => item.id === observation.id)) throw new Error("social_analytics_history_capacity");
      const bytes = Buffer.from(JSON.stringify(document, null, 2) + "\n"); if (bytes.length > maxBytes) throw new Error("social_analytics_history_capacity");
      await ctx.admit(); sourceFence.assertCurrent(); lock.assertCurrent(); assertHead(ctx, head);
      pending = await open(ctx.path + ".pending", "wx+", 0o600); pendingInfo = await pending.stat(); await pending.writeFile(bytes); await pending.sync(); pendingHash = digest(bytes);
      await ctx.admit(); sourceFence.assertCurrent(); lock.assertCurrent(); assertHead(ctx, head);
      if (!ownNamed(ctx.path + ".pending", pending.fd, pendingInfo, pendingHash) || artifactNames(ctx).some(name => name !== basename(ctx.path) + ".lock" && name !== basename(ctx.path) + ".pending")) throw new Error("social_analytics_history_changed");
      // The final source/authority checks and publication have no intervening await.
      renameSync(ctx.path + ".pending", ctx.path); pendingInfo = undefined;
      const receiptHead = readPinned(ctx.path), result = { observation, created: true, dropped };
      const responseFence = prepareSocialConnectionReadFence(current!.ref, { requireUnexpired: true }); responseFence.assertCurrent(); readFrames.set(result, readFrame(ctx, receiptHead, responseFence)); return result;
    } finally { if (pending && pendingInfo) { try { if (pendingHash && ownNamed(ctx.path + ".pending", pending.fd, pendingInfo, pendingHash)) unlinkSync(ctx.path + ".pending"); } catch { /* Unknown or changed bytes require controlled repair. */ } } await pending?.close(); lock.release(); }
  });
}
export async function listSocialAnalyticsObservations(tenantId: string, options: { root?: string } & SocialAnalyticsHistoryAuthority) {
  const ctx = context(tenantId, options), connections = listStoredSocialAccounts(ctx.tenantId), inventoryFence = prepareSocialConnectionReadFence(connections);
  await ctx.admit(); const { document, head } = readDocument(ctx), at = Date.now(), included = new Map<string,{assertCurrent():void}>();
  const sources = connections.filter(connection=>!connection.expiresAt||Date.parse(connection.expiresAt)>at).map(connection=>({connection,
    accountId:clean(connection.platform==="instagram"?connection.businessAccountId||connection.accountId:connection.platform==="facebook"?connection.pageId||connection.accountId:connection.accountId)}));
  // Retention and disclosure have different lifetimes. Expired/disconnected
  // sources remain byte-for-byte on disk, but cannot supply a private response.
  // Capture expiry guards only for accounts whose observations are included so
  // an already expired sibling cannot erase another account's current history.
  const observations = document.observations.map(normalizeObservation).filter(observation=>sources.some(({connection,accountId})=>{
    if(!accountId||connection.platform!==observation.platform||accountId!==observation.accountId)return false;
    const legacy = observation.connectionIncarnation===undefined&&connection.issuerState==="legacy_unverified"&&connection.accountIdentity===undefined
      &&sources.filter(source=>source.connection.platform===connection.platform&&source.accountId===accountId&&source.connection.issuerState==="legacy_unverified"&&source.connection.accountIdentity===undefined).length===1;
    if(observation.connectionIncarnation!==connection.incarnation&&!legacy)return false;
    if(!included.has(connection.incarnation))included.set(connection.incarnation,prepareSocialConnectionReadFence(socialConnectionRef(connection,ctx.tenantId),{requireUnexpired:true}));
    return true;
  }));
  const sourceFence=Object.freeze({assertCurrent(){inventoryFence.assertCurrent();for(const fence of included.values())fence.assertCurrent();}});
  await ctx.admit(); const frame = readFrame(ctx, head, sourceFence); frame.assertCurrent(); readFrames.set(observations, frame); return observations;
}

export async function getSocialAudienceInsights(tenantId: string, options: { root?: string } & SocialAnalyticsHistoryAuthority): Promise<SocialAudienceInsights> {
  const tenant = tenantKey(tenantId), capturedOptions = { root: options.root, admit: options.admit };
  const observations = await listSocialAnalyticsObservations(tenant, capturedOptions);
  const accounts: SocialAudienceAccountInsight[] = [];
  const connections = listStoredSocialAccounts(tenant);
  for (const connection of connections) {
    const platform = connection.platform, current = currentAccount(platform, tenant, connection.incarnation);
    if (!current) continue;
    const legacyFallback = current.issuerState === "legacy_unverified" && connection.accountIdentity === undefined
      && connections.filter(row=>row.platform===platform&&row.accountId===current.accountId&&row.issuerState==="legacy_unverified"&&row.accountIdentity===undefined).length===1;
    const history = observations.filter((item) => item.platform === platform && item.accountId === current.accountId
      && (item.connectionIncarnation === current.incarnation || item.connectionIncarnation === undefined && legacyFallback)
      && Date.parse(item.observedAt) <= Date.now() + 5 * 60_000)
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
    const latest = history.at(-1);
    if (!latest) continue;
    const fresh = latest.connectionUpdatedAt === current.revision && (latest.connectionIncarnation === undefined ? current.issuerState === "legacy_unverified" : latest.connectionRevision === current.connectionRevision);
    // Rank one snapshot/account/platform only. Lifetime counts are never daily growth.
    const candidates = fresh ? latest.content : [];
    const rankingMetric = latest.metricDefinitions.views && candidates.some((item) => item.metrics.views !== null) ? "views"
      : latest.metricDefinitions.engagement && candidates.some((item) => item.metrics.engagement !== null) ? "engagement" : null;
    const topContent = rankingMetric ? candidates.filter((item) => item.metrics[rankingMetric] !== null)
      .sort((a, b) => b.metrics[rankingMetric]! - a.metrics[rankingMetric]! || a.contentId.localeCompare(b.contentId)).slice(0, 5)
      .map((item) => ({ ...item, observationId: latest.id, observedAt: latest.observedAt, period: latest.period })) : [];
    accounts.push({
      platform, accountId: current.accountId, connectionId: current.incarnation, revision: current.connectionRevision, connectionUpdatedAt: current.revision || "",
      latestObservationId: latest.id, observedAt: latest.observedAt, period: latest.period,
      source: latest.source, provider: latest.provider, metrics: latest.metrics,
      metricDefinitions: latest.metricDefinitions, fresh, rankingMetric, topContent,
      history: history.map(({ id, observedAt, period, metrics: values, metricDefinitions }) => ({ id, observedAt, period, metrics: values, metricDefinitions })),
    });
  }
  const result: SocialAudienceInsights = {
    schemaVersion: 1, tenantId: tenant, generatedAt: new Date().toISOString(), accounts,
    limitations: [
      "History contains observed official API snapshots, not a reconstructed daily time series.",
      "This workspace retains at most 1,000 observed snapshots; an explicitly enabled retention policy replaces the oldest observations when full.",
      "Top content compares only the latest authorized sample within one account, platform and reporting window; it is not an all-time ranking.",
      "Changing the sampled videos can change aggregate lifetime totals; those changes are not audience growth.",
      "Age, gender, location, retention and active-audience timing are unavailable unless explicitly returned by an authorized provider report.",
    ],
  };
  await capturedOptions.admit(); const frame = prepareSocialAnalyticsHistoryReadFence(observations); frame.assertCurrent(); readFrames.set(result, frame); return result;
}
