import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  SocialAnalyticsPlatform, SocialAnalyticsSnapshot, SocialMetric, SocialMetricDefinition,
} from "../connectors/social-analytics-connector.js";
import { getStoredSocialConnection } from "../connectors/social-connection-store.js";

const platforms: SocialAnalyticsPlatform[] = ["youtube", "instagram", "facebook", "tiktok", "x", "linkedin", "pinterest"];
const metricKeys: SocialMetric[] = ["reach", "impressions", "views", "likes", "comments", "shares", "saves", "engagement", "followers", "posts"];
type Metrics = Record<SocialMetric, number | null>;
type Definitions = Partial<Record<SocialMetric, SocialMetricDefinition>>;
export type SocialContentObservation = {
  contentId: string; title: string; publishedAt: string | null; url: string | null; metrics: Metrics;
};
export type SocialAnalyticsObservation = {
  id: string; platform: SocialAnalyticsPlatform; accountId: string; connectionUpdatedAt: string;
  observedAt: string; period: string; source: string; provider: string;
  metrics: Metrics; metricDefinitions: Definitions; content: SocialContentObservation[];
};
type HistoryDocument = { schemaVersion: 1; tenantId: string; observations: SocialAnalyticsObservation[] };
export type SocialAudienceAccountInsight = {
  platform: SocialAnalyticsPlatform; accountId: string; connectionUpdatedAt: string;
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
function currentAccount(platform: SocialAnalyticsPlatform, tenantId: string) {
  const connection = getStoredSocialConnection(platform, tenantId);
  const accountId = clean(platform === "instagram" ? connection?.businessAccountId || connection?.accountId
    : platform === "facebook" ? connection?.pageId || connection?.accountId : connection?.accountId);
  return connection && accountId ? { accountId, revision: timestamp(connection.updatedAt) } : null;
}
async function readDocument(tenantId: string, root?: string): Promise<HistoryDocument> {
  try {
    const document = JSON.parse(await readFile(pathFor(tenantId, root), "utf8")) as HistoryDocument;
    if (document.schemaVersion !== 1 || document.tenantId !== tenantId || !Array.isArray(document.observations)) {
      throw new Error("invalid_social_analytics_history_document");
    }
    return { schemaVersion: 1, tenantId, observations: document.observations.map(normalizeObservation).slice(-1_000) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, tenantId, observations: [] };
    throw error;
  }
}
function processIsGone(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
// Match the publication store's dead-writer recovery. Never steal a live or
// unreadable lock; serialize reapers so one cannot remove the next writer's lock.
async function reapDeadWriter(lockPath: string) {
  let gate;
  try { gate = await open(`${lockPath}.reap`, "wx", 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return; throw error; }
  try {
    const owner = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: number };
    if (Number.isInteger(owner.pid) && owner.pid! > 0 && processIsGone(owner.pid!)) await unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  } finally {
    await gate.close();
    await unlink(`${lockPath}.reap`).catch(() => undefined);
  }
}
async function acquireDocumentLock(target: string) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(lockPath).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(lockPath); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await reapDeadWriter(lockPath);
      if (Date.now() >= deadline) throw new Error("social_analytics_history_busy");
      await delay(20);
    }
  }
}

export async function appendSocialAnalyticsObservation(input: { tenantId: string; snapshot: SocialAnalyticsSnapshot; root?: string }) {
  const tenantId = tenantKey(input.tenantId);
  const observation = fromSnapshot(input.snapshot);
  if (Date.parse(observation.observedAt) > Date.now() + 5 * 60_000) {
    throw new Error("future_social_analytics_observation: Check the server clock and sync again.");
  }
  const target = pathFor(tenantId, input.root);
  await mkdir(dirname(target), { recursive: true });
  // Serialize writes across API processes, without silently overwriting corrupt history.
  const releaseLock = await acquireDocumentLock(target);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const current = currentAccount(observation.platform, tenantId);
    if (!current || current.accountId !== observation.accountId || current.revision !== observation.connectionUpdatedAt) {
      throw new Error("stale_social_analytics_observation: Sync the current connected account again.");
    }
    const document = await readDocument(tenantId, input.root);
    const existing = document.observations.find((item) => item.id === observation.id);
    if (existing) return { observation: existing, created: false };
    document.observations.push(observation);
    document.observations.sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
    document.observations = document.observations.slice(-1_000);
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
    return { observation, created: true };
  } finally {
    await unlink(temporary).catch(() => {});
    await releaseLock();
  }
}

export async function listSocialAnalyticsObservations(tenantId: string, options: { root?: string } = {}) {
  return (await readDocument(tenantKey(tenantId), options.root)).observations;
}

export async function getSocialAudienceInsights(tenantId: string, options: { root?: string } = {}): Promise<SocialAudienceInsights> {
  const tenant = tenantKey(tenantId);
  const observations = await listSocialAnalyticsObservations(tenant, options);
  const accounts: SocialAudienceAccountInsight[] = [];
  for (const platform of platforms) {
    const current = currentAccount(platform, tenant);
    if (!current) continue;
    const history = observations.filter((item) => item.platform === platform && item.accountId === current.accountId
      && Date.parse(item.observedAt) <= Date.now() + 5 * 60_000)
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
    const latest = history.at(-1);
    if (!latest) continue;
    const fresh = latest.connectionUpdatedAt === current.revision;
    // Rank one snapshot/account/platform only. Lifetime counts are never daily growth.
    const candidates = fresh ? latest.content : [];
    const rankingMetric = latest.metricDefinitions.views && candidates.some((item) => item.metrics.views !== null) ? "views"
      : latest.metricDefinitions.engagement && candidates.some((item) => item.metrics.engagement !== null) ? "engagement" : null;
    const topContent = rankingMetric ? candidates.filter((item) => item.metrics[rankingMetric] !== null)
      .sort((a, b) => b.metrics[rankingMetric]! - a.metrics[rankingMetric]! || a.contentId.localeCompare(b.contentId)).slice(0, 5)
      .map((item) => ({ ...item, observationId: latest.id, observedAt: latest.observedAt, period: latest.period })) : [];
    accounts.push({
      platform, accountId: current.accountId, connectionUpdatedAt: current.revision || "",
      latestObservationId: latest.id, observedAt: latest.observedAt, period: latest.period,
      source: latest.source, provider: latest.provider, metrics: latest.metrics,
      metricDefinitions: latest.metricDefinitions, fresh, rankingMetric, topContent,
      history: history.map(({ id, observedAt, period, metrics: values, metricDefinitions }) => ({ id, observedAt, period, metrics: values, metricDefinitions })),
    });
  }
  return {
    schemaVersion: 1, tenantId: tenant, generatedAt: new Date().toISOString(), accounts,
    limitations: [
      "History contains observed official API snapshots, not a reconstructed daily time series.",
      "Top content compares only the latest authorized sample within one account, platform and reporting window; it is not an all-time ranking.",
      "Changing the sampled videos can change aggregate lifetime totals; those changes are not audience growth.",
      "Age, gender, location, retention and active-audience timing are unavailable unless explicitly returned by an authorized provider report.",
    ],
  };
}
