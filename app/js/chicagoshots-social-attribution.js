const HOSTS = Object.freeze({
  instagram: ["instagram.com"],
  facebook: ["facebook.com"],
  youtube: ["youtube.com", "youtu.be"],
  tiktok: ["tiktok.com"],
});

function safeUrlIdentity(network, value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
      || !HOSTS[network]?.some(domain => host === domain || host.endsWith(`.${domain}`))) return null;
    if (network === "instagram") {
      const path = url.pathname.replace(/\/+$/u, "");
      const mediaId = path.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)$/u)?.[1];
      return mediaId ? `instagram:${mediaId}` : null;
    }
    if (network === "facebook" && url.pathname === "/permalink.php") {
      const ids = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
      if (ids.length !== 2 || ids[0]?.[0] !== "id" || ids[1]?.[0] !== "story_fbid"
        || !/^[1-9][0-9]{0,79}$/u.test(ids[0][1]) || !/^[1-9][0-9]{0,79}$/u.test(ids[1][1])) return null;
      return `facebook:${ids[0][1]}:${ids[1][1]}`;
    }
    if (network === "youtube") {
      const videoId = host === "youtu.be" ? url.pathname.split("/").filter(Boolean)[0]
        : url.pathname === "/watch" ? url.searchParams.get("v")
          : url.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]+)(?:\/|$)/u)?.[1];
      return videoId && /^[A-Za-z0-9_-]{1,128}$/u.test(videoId) ? `youtube:${videoId}` : null;
    }
    if (network === "tiktok") {
      const videoId = url.pathname.match(/^\/@[A-Za-z0-9._-]{1,80}\/video\/([0-9]{1,40})(?:\/|$)/u)?.[1];
      return videoId ? `tiktok:${videoId}` : null;
    }
    if (network === "facebook") {
      const pagePost = url.pathname.match(/^\/(.+)\/(?:posts|videos|reels|photos)\/([1-9][0-9]{0,79})(?:\/|$)/u);
      if (pagePost) return `facebook:${pagePost[1].toLowerCase()}:${pagePost[2]}`;
      if (url.pathname === "/watch" && /^[1-9][0-9]{0,79}$/u.test(url.searchParams.get("v") || "")) return `facebook:watch:${url.searchParams.get("v")}`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Link a current Metricool content row only to the same published post URL.
 * Missing, stale, unsupported, and ambiguous rows stay unmeasured. */
export function chicagoShotsMetricoolPostSnapshot(target, reports, now = Date.now()) {
  if (!target || !["instagram", "facebook", "youtube", "tiktok"].includes(target.network)
    || target.publication?.status !== "PUBLISHED" || !Array.isArray(reports) || !Number.isFinite(now)) return null;
  const identity = safeUrlIdentity(target.network, target.publication.publicUrl);
  if (!identity) return null;
  const matches = reports.filter(report => report?.network === target.network
    && Number.isFinite(Date.parse(report.observedAt)) && Date.parse(report.observedAt) <= now
    && now - Date.parse(report.observedAt) < 24 * 60 * 60 * 1000
    && Array.isArray(report.rows)).flatMap(report => report.rows
      .filter(row => row?.network === target.network && safeUrlIdentity(target.network, row.url) === identity)
      .map(row => ({ report, row })));
  if (matches.length !== 1) return null;
  const { report, row } = matches[0];
  const metrics = Array.isArray(row.metrics) ? row.metrics.filter(metric => metric && typeof metric.label === "string"
    && metric.label.length <= 300 && ["count", "minutes", "seconds", "percent", "per_1000_reached", "unknown"].includes(metric.unit)
    && (metric.value === null || typeof metric.value === "number" && Number.isFinite(metric.value)
      || metric.unit === "unknown" && typeof metric.value === "string" && metric.value.length <= 300))
    .filter(metric => metric.value !== null).map(metric => ({ ...metric, observedAt: report.observedAt })) : [];
  return metrics.length ? { identity, contentId: row.contentId, observedAt: report.observedAt, metrics } : null;
}

function currentCount(row, now) {
  return row?.state === "ready" && Number.isSafeInteger(row.value) && row.value >= 0
    && Number.isFinite(Date.parse(row.observedAt)) && Number.isFinite(Date.parse(row.expiresAt))
    && Date.parse(row.observedAt) <= now && Date.parse(row.expiresAt) > now
    ? { value: row.value, observedAt: row.observedAt }
    : null;
}

/** Match a confirmed Metricool result to one fresh native post snapshot by
 * canonical platform permalink. Never substitutes account totals. */
export function chicagoShotsPostSnapshot(target, snapshots, now = Date.now()) {
  if (!target || !["instagram", "facebook"].includes(target.network)
    || target.publication?.status !== "PUBLISHED") return null;
  const identity = safeUrlIdentity(target.network, target.publication.publicUrl);
  if (!identity || !Array.isArray(snapshots)) return null;
  const field = target.network === "instagram" ? "media" : "posts";
  const matches = snapshots.filter(row => safeUrlIdentity(target.network, row?.sourceUrl) === identity);
  if (matches.length !== 1) return null;
  const source = matches[0];
  if (!Number.isFinite(Date.parse(source.observedAt)) || Date.parse(source.observedAt) > now
    || !Number.isFinite(Date.parse(source.expiresAt)) || Date.parse(source.expiresAt) <= now) return null;
  const counts = target.network === "instagram"
    ? [{ label: "Likes", count: currentCount(source.likeCount, now) }]
    : [
      { label: "Reactions", count: currentCount(source.totalReactions, now) },
      { label: "Likes incl. Care", count: currentCount(source.likesIncludingCare, now) },
    ];
  const metrics = counts.filter(row => row.count).map(row => ({
    label: row.label,
    value: row.count.value,
    observedAt: row.count.observedAt,
  }));
  return metrics.length ? { network: target.network, identity, metrics, sourceUrl: source.sourceUrl, sourceKind: field } : null;
}
