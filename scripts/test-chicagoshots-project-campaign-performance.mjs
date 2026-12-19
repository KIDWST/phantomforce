import assert from "node:assert/strict";
import { readChicagoShotsMetricoolPerformance } from "../app/js/chicagoshots-metricool-performance.js";

const tenant = "client-chicagoshots";
const now = Date.now();
const stamp = value => new Date(value).toISOString();
const day = value => new Date(value).toISOString().slice(0, 10);
const selectedBrand = { id: "brand-chicagoshots", name: "ChicagoShots" };
const calendarReport = {
  network: "instagram", from: day(now - 14 * 86400000), to: day(now - 86400000),
  observedAt: stamp(now), columns: [{ id: "views", label: "Views" }], rows: [[0]], partial: true,
};
function readyStatus(networks = ["instagram"]) {
  return {
    ok: true, tenant_id: tenant, canManage: true,
    connection: { state: "ready", version: 7, brands: [selectedBrand], selectedBrand,
      lastRefreshedAt: stamp(now), pending: false, networks },
    report: calendarReport, reports: [calendarReport],
  };
}
function videosReport({ observedAt = stamp(now), brandId = selectedBrand.id, url = "https://www.instagram.com/reel/post-123/" } = {}) {
  const to = day(now), from = day(now - 364 * 86400000);
  return {
    ok: true, tenant_id: tenant, canManage: true, connection: { version: 8 },
    videoReport: {
      brandId, network: "instagram", from, to, days: 365, observedAt, truncated: false,
      rows: [{ id: "row-1", network: "instagram", contentId: "content-1", publishedAt: stamp(now - 3 * 86400000),
        publishedDate: day(now - 3 * 86400000), title: "Game recap", caption: null, thumbnailUrl: null, url,
        metrics: [
          { id: "views", label: "Views", name: "Views", aggregation: "SUM", unit: "count", value: 513 },
          { id: "likes", label: "Likes", name: "Likes", aggregation: "SUM", unit: "count", value: 42 },
        ] }],
      coverage: { connector: "Published posts", requestedDays: 365, returnedRows: 1, retainedRows: 1,
        completeness: "bounded_provider_response", missingValues: "unavailable_not_zero", detail: "Bounded report." },
    },
  };
}
function setup({ status = readyStatus(), videos = videosReport() } = {}) {
  const calls = [], clients = new Set();
  const result = readChicagoShotsMetricoolPerformance({
    tenant, submissions: [], getTenant: () => tenant, getToken: () => "synthetic-session-token",
    getSessionId: () => "synthetic-session-id", getIdentity: () => "synthetic-owner",
    isActive: () => true, registerClient: client => clients.add(client), unregisterClient: client => clients.delete(client),
    fetcher: async (url, options) => {
      calls.push({ url, options });
      const body = options.body ? JSON.parse(options.body) : null;
      const payload = url.endsWith("/videos")
        ? (body.network === "instagram" ? videos : { ...videos, videoReport: { ...videos.videoReport, network: body.network, rows: [] } })
        : status;
      return Response.json(payload);
    },
  });
  return { result, calls, clients };
}
const target = (url = "https://instagram.com/p/post-123/") => ({
  network: "instagram", publication: { status: "PUBLISHED", publicUrl: url },
});
let checks = 0;
function check(value, message) { assert.ok(value, message); checks++; }

{
  const f = setup();
  const running = f.result;
  await running;
  check(f.calls.length === 0, "An empty project does not request Metricool reports.");
  check(f.clients.size === 0, "An empty project creates no retained analytics client.");
}

{
  const calls = [], clients = new Set();
  const posts = [target(), target("https://www.instagram.com/p/a-different-post/")];
  const running = readChicagoShotsMetricoolPerformance({
    submissions: [{ projectId: "00000000-0000-4000-8000-000000000001", targets: posts }],
    getTenant: () => tenant, getToken: () => "synthetic-session-token", getSessionId: () => "synthetic-session-id",
    getIdentity: () => "synthetic-owner", isActive: () => true,
    registerClient: client => clients.add(client), unregisterClient: client => clients.delete(client),
    fetcher: async (url, options) => {
      calls.push({ url, options });
      return Response.json(url.endsWith("/videos") ? videosReport() : readyStatus());
    },
  });
  const result = await running;
  check(result.matchedPosts === 1, "Only the single exact published permalink receives performance evidence.");
  check(result.reports[0].rows[0].metrics[0].value === 513, "The exact matched post carries its provider-reported view count.");
  check(calls.length === 2 && calls[0].options.method === "GET" && calls[1].options.method === "POST", "Only read status and the bounded video report are requested.");
  check(JSON.parse(calls[1].options.body).days === 365 && JSON.parse(calls[1].options.body).network === "instagram", "The report is bounded to the needed network and year window.");
  check(calls.every(call => call.options.headers["x-phantomforce-business"] === tenant && call.options.headers.Authorization === "Bearer synthetic-session-token"), "Provider reads remain scoped to ChicagoShots owner access.");
  check(clients.size === 0, "The analytics client is destroyed after the read completes.");
}

{
  const calls = [];
  const status = readyStatus();
  const running = readChicagoShotsMetricoolPerformance({
    submissions: [{ targets: [target()] }], getTenant: () => tenant, getIdentity: () => "synthetic-owner", isActive: () => true,
    fetcher: async (url, options) => { calls.push(url); return Response.json(url.endsWith("/videos") ? videosReport({ observedAt: stamp(now - 25 * 3600000) }) : status); },
  });
  const result = await running;
  check(result.matchedPosts === 0, "Stale report rows are not presented as current post performance.");
  check(result.note.includes("Missing rows remain unmeasured"), "A stale report remains explicitly unmeasured.");
}

{
  let videoRequests = 0;
  const running = readChicagoShotsMetricoolPerformance({
    submissions: [{ targets: [target()] }], getTenant: () => tenant, getIdentity: () => "synthetic-owner", isActive: () => true,
    fetcher: async url => { if (url.endsWith("/videos")) videoRequests++; return Response.json(url.endsWith("/videos") ? videosReport({ brandId: "wrong-brand" }) : readyStatus()); },
  });
  const result = await running;
  check(videoRequests === 1 && result.matchedPosts === 0, "A report for the wrong selected brand cannot attach to a project post.");
  check(!result.note.includes("wrong-brand"), "Provider details are not exposed in the project note.");
}

{
  let reads = 0;
  const running = readChicagoShotsMetricoolPerformance({
    submissions: [{ targets: [{ network: "tiktok", publication: { status: "PUBLISHED", publicUrl: "https://www.tiktok.com/@owner/video/123" } }] }],
    getTenant: () => tenant, getIdentity: () => "synthetic-owner", isActive: () => true,
    fetcher: async () => { reads++; return Response.json(readyStatus()); },
  });
  const result = await running;
  check(reads === 0 && result.matchedPosts === 0, "Unsupported report paths do not trigger unnecessary analytics requests.");
}

console.log(JSON.stringify({ ok: true, suite: "chicagoshots-project-campaign-performance", checks,
  exactPermalink: true, freshnessBound: true, brandBound: true, ownerScoped: true, noProviderWrites: true }));
