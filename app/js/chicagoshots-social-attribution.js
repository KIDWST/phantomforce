const HOSTS = Object.freeze({
  instagram: ["instagram.com"],
  facebook: ["facebook.com"],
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
      return /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+$/u.test(path) ? `instagram:${path}` : null;
    }
    if (network === "facebook" && url.pathname === "/permalink.php") {
      const ids = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
      if (ids.length !== 2 || ids[0]?.[0] !== "id" || ids[1]?.[0] !== "story_fbid"
        || !/^[1-9][0-9]{0,79}$/u.test(ids[0][1]) || !/^[1-9][0-9]{0,79}$/u.test(ids[1][1])) return null;
      return `facebook:${ids[0][1]}:${ids[1][1]}`;
    }
    return null;
  } catch {
    return null;
  }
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
