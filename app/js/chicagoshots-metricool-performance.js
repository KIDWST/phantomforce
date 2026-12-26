import { createMetricoolAnalyticsClient } from "./metricool-analytics.js?v=phantom-live-20261226-447";
import { chicagoShotsMetricoolPostSnapshot } from "./chicagoshots-social-attribution.js?v=phantom-live-20261226-447";

const NETWORKS = new Set(["instagram", "facebook", "youtube"]);
const HOSTS = Object.freeze({
  instagram: ["instagram.com", "instagr.am"],
  facebook: ["facebook.com", "fb.watch"],
  youtube: ["youtube.com", "youtu.be"],
});

function safePublishedUrl(value, network) {
  if (typeof value !== "string" || value.length > 2048 || !HOSTS[network]) return false;
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
      HOSTS[network].some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch { return false; }
}

/** Read fresh, exact-post Metricool evidence for ChicagoShots published work. */
export async function readChicagoShotsMetricoolPerformance(options) {
  const {
    submissions, getTenant, getToken, getSessionId, getIdentity, isActive,
    registerClient = () => {}, unregisterClient = () => {}, fetcher,
  } = options;
  const active = () => { try { return isActive(); } catch { return false; } };
  const targets = (Array.isArray(submissions) ? submissions : []).flatMap(submission => submission?.targets || [])
    .filter(target => target?.publication?.status === "PUBLISHED" && NETWORKS.has(target.network) &&
      safePublishedUrl(target.publication.publicUrl, target.network));
  const networks = [...new Set(targets.map(target => target.network))];
  if (!networks.length) return { reports: [], checkedAt: new Date().toISOString(), matchedPosts: 0,
    note: "No supported published posts were available to match." };

  const client = createMetricoolAnalyticsClient({
    getTenant, getToken, getSessionId, getIdentity, isActive: active, fetcher, onInvalidate: () => {},
  });
  let registered = false;
  try {
    registerClient(client); registered = true;
    let status = await client.load();
    if (!active() || !client.active()) return null;
    if (status.connection.networks === undefined && status.canManage && !status.connection.pending) {
      status = await client.accounts(status.connection.version);
      if (!active() || !client.active()) return null;
    }
    const connection = status.connection;
    if (!status.canManage || connection.state !== "ready" || !connection.selectedBrand || connection.pending) {
      return { reports: [], checkedAt: new Date().toISOString(), matchedPosts: 0,
        note: "Metricool post analytics are not connected for this account." };
    }

    const reports = [], unavailable = [];
    let expectedVersion = connection.version;
    for (const network of networks) {
      if (!active() || !client.active()) return null;
      if (connection.networks && !connection.networks.includes(network)) {
        unavailable.push(network);
        continue;
      }
      try {
        const result = await client.videos(expectedVersion, network, 365);
        if (!active() || !client.active()) return null;
        if (!result.canManage || result.videoReport.brandId !== connection.selectedBrand.id ||
            result.videoReport.network !== network || result.videoReport.days !== 365) throw new Error("unverified_report");
        expectedVersion = result.connection.version;
        reports.push(result.videoReport);
      } catch {
        if (!active() || !client.active()) return null;
        unavailable.push(network);
      }
    }
    const matchedPosts = targets.filter(target => chicagoShotsMetricoolPostSnapshot(target, reports, Date.now())).length;
    const note = matchedPosts
      ? `${matchedPosts} published post${matchedPosts === 1 ? "" : "s"} matched to fresh Metricool content data. Missing rows remain unmeasured.`
      : reports.length
        ? "Metricool returned no exact content matches for these published posts. Missing rows remain unmeasured."
        : "Metricool video reports were unavailable. Published post status and links remain available.";
    return { reports, checkedAt: new Date().toISOString(), matchedPosts, unavailableNetworks: unavailable, note };
  } catch {
    return { reports: [], checkedAt: new Date().toISOString(), matchedPosts: 0,
      note: "Metricool post analytics could not be verified. Published post status and links remain available." };
  } finally {
    client.destroy();
    if (registered) unregisterClient(client);
  }
}
