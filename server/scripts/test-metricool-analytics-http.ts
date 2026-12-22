import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerMetricoolAnalyticsRoutes } from "../src/business-workspaces/metricool-routes.js";
import { METRICOOL_MCP_CALLBACK_URI, createMetricoolMcpClient, MetricoolMcpError, type MetricoolMcpCode, type MetricoolReadTool } from "../src/connectors/metricool-mcp-client.js";
import { parseMetricoolAnalytics } from "../../app/js/metricool-analytics.js";
import { createMetricoolSummaryProvider, metricoolSummaryEvidence } from "../src/connectors/metricool-summary.js";
import { metricoolVideoProfiles } from "../src/connectors/metricool-video-data.js";

const day = 86_400_000;
const start = Date.parse("2026-11-19T00:00:00Z");
const complete = {
  network: "instagram", from: "2026-11-19", to: "2026-12-02", observedAt: "2026-12-03T18:00:00.000Z", partial: false,
  columns: [{ id: "date", label: "Date" }, { id: "IGEV05", label: "Views" }, { id: "IGEV06", label: "Reach" }],
  rows: Array.from({ length: 14 }, (_, index) =>
    [new Date(start + index * day).toISOString().slice(0, 10), 444, index < 7 ? 10 : 20]),
};
assert.deepEqual(metricoolSummaryEvidence("instagram", complete, "reach").map(row => row.observation), [
  "Average daily reach went from 10 to 20 between the two complete weeks. Metricool reported this measure on 14 of 14 days.",
]);
assert.deepEqual(metricoolSummaryEvidence("instagram", complete, "audience"), []);
assert.deepEqual(metricoolSummaryEvidence("instagram", { ...complete, rows: [
  ["2026-11-19", 444, -1], ["2026-11-20", 445, null],
] }, "reach"), [], "Negative values and null do not establish a chart observation.");
assert.deepEqual(metricoolSummaryEvidence("instagram", { ...complete, rows: [
  ["2026-11-19", 444, "20"], ["2026-11-20", 445, 20],
] }, "reach"), [], "An unverified numeric string invalidates the selected chart.");
assert.deepEqual(metricoolSummaryEvidence("instagram", { ...complete, rows: [
  ["2026-11-19", 444, 20], ["2026-11-19", 445, 0],
] }, "reach"), [], "Duplicate reported days do not produce a summary.");
const facebookReelObservation = "The latest reported reel video views value was 0 on Dec 2. Metricool reported this measure on 1 of 14 days. A week-to-week comparison is unavailable.";
const facebookReelsOnly = {
  ...complete, network: "facebook",
  columns: [{ id: "date", label: "Date" }, { id: "FBEV22", label: "Reel views" }],
  rows: [["2026-12-01", null], ["2026-12-02", 0]],
};
assert.deepEqual(metricoolSummaryEvidence("facebook", facebookReelsOnly, "reels").map(row => row.observation),
  [facebookReelObservation], "A measured Reel zero is valid evidence.");
assert.deepEqual(metricoolSummaryEvidence("facebook", facebookReelsOnly, "views"), [],
  "Facebook Reels is not a substitute for the Views chart.");
assert.deepEqual(metricoolSummaryEvidence("instagram", complete, "reels"), [],
  "The reviewed Reel series only applies to Facebook.");

const facebookWithViews = {
  ...facebookReelsOnly, columns: [...facebookReelsOnly.columns, { id: "FBEV49", label: "Content views" }],
  rows: [["2026-12-01", null, null], ["2026-12-02", 0, 73]],
};
assert.deepEqual(metricoolSummaryEvidence("facebook", facebookWithViews, "reels").map(row => row.observation),
  [facebookReelObservation], "Selecting Reels cannot feed Content views to the summary.");
assert.deepEqual(metricoolSummaryEvidence("facebook", facebookWithViews, "views").map(row => row.observation), [
  "The latest reported content views value was 73 on Dec 2. Metricool reported this measure on 1 of 14 days. A week-to-week comparison is unavailable.",
], "Selecting Views cannot feed Reel video views to the summary.");
assert.deepEqual(metricoolSummaryEvidence("facebook", facebookWithViews).map(row => row.label),
  ["Content views", "Reel video views"], "Unselected reports retain separate reviewed observations.");

const matchedViewsStart = Date.parse("2026-11-29T00:00:00Z");
const matchedViews = {
  ...complete, from: "2026-11-29", to: "2026-12-12", observedAt: "2026-12-13T18:00:00.000Z",
  partial: true, columns: complete.columns.slice(0, 2),
  rows: [25, 35, 148, 40, 19, 10, 4, 8, 11, 9, 12, 12, 7, null].map((value, index) =>
    [new Date(matchedViewsStart + index * day).toISOString().slice(0, 10), value]),
};
const matchedViewsObservation = "Views went from 277 to 59 across the same 6 days of the week. Metricool reported this measure on 13 of 14 days.";
const matchedEvidence = metricoolSummaryEvidence("instagram", matchedViews, "views");
assert.deepEqual(matchedEvidence.map(row => row.observation), [matchedViewsObservation],
  "A missing value excludes its matching day and preserves both paired totals.");
assert.equal(matchedEvidence[0]?.points[13]?.value, null);
assert.deepEqual(metricoolSummaryEvidence("instagram", { ...matchedViews, rows: matchedViews.rows.slice(0, -1) }, "views"),
  matchedEvidence, "A missing date and an explicit null give the same matched observations.");
const fiveMatched = { ...matchedViews, rows: matchedViews.rows.map(([date, value], index) =>
  [date, index === 7 ? 0 : index === 8 ? null : value]) };
assert.deepEqual(metricoolSummaryEvidence("instagram", fiveMatched, "views").map(row => row.observation), [
  "Views went from 242 to 40 across the same 5 days of the week. Metricool reported this measure on 12 of 14 days.",
], "Exactly five pairs qualify and a genuine zero stays paired.");
const fourMatched = { ...fiveMatched, rows: fiveMatched.rows.map(([date, value], index) => [date, index === 9 ? null : value]) };
assert.deepEqual(metricoolSummaryEvidence("instagram", fourMatched, "views").map(row => row.observation), [
  "The latest reported views value was 7 on Dec 11. Metricool reported this measure on 11 of 14 days. A week-to-week comparison is unavailable.",
], "Four pairs cannot support a comparison even with eleven observations.");
assert.deepEqual(metricoolSummaryEvidence("facebook", {
  ...matchedViews, network: "facebook", columns: [{ id: "date", label: "Date" }, { id: "FBEV22", label: "Reel video views" }],
}, "reels").map(row => row.observation), [matchedViewsObservation.replace("Views", "Reel video views")]);

const root = await mkdtemp(join(tmpdir(), "phantomforce-metricool-http-")), at = Date.parse("2026-12-03T18:00:00Z");
let role: "owner" | "member" = "owner", live = true, sessionId = "synthetic-metricool-session-one", legacy = false, entitlement = true, revokeAfterData = false;
let calls = 0, challenge = "", savedArguments: Record<string, unknown> = {}, closes = 0, failYoutube = false, failContentAnalytics = false, noChannelData = false;
let brandFailure: MetricoolMcpCode | null = null, exchangeFailure: MetricoolMcpCode | null = null;
let issuedAccess = "fixture-access-private", inventoryAccess = "";
const defaultBrand = { id: 42, label: "ChicagoShots", timezone: "America/Chicago", networksData: { instagramData: "synthetic-ig", facebookData: "synthetic-fb", youtubeData: "synthetic-yt" } };
let brandInventory: Array<{ id: number; label: string; timezone: string; networksData?: Record<string, string> }> = [defaultBrand];
let inventoryEntered: (() => void) | undefined, waitForInventory: Promise<void> | undefined;
const owner = (): AccessSession => ({ id: legacy ? "admin-jordan" : "db:" + sessionId, userId: "synthetic-metricool-owner", authSessionId: sessionId, label: "Synthetic owner", role: "client", canManageAccess: false, memberships: [{ orgId: "client-chicagoshots", orgName: "ChicagoShots", role }] });
const tools: MetricoolReadTool[] = [
  { name: "get_brands", semantic: "brands", inputSchema: { type: "object", properties: {}, required: [] } },
  { name: "get_available_metrics", semantic: "available_metrics", inputSchema: { type: "object", properties: { network: { type: "string" }, connector: { type: "string" } }, required: ["network"] } },
  { name: "get_analytics_data", semantic: "analytics", inputSchema: { type: "object", properties: { brandId: { type: "string" }, network: { type: "string" }, connector: { type: "string" }, from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" }, metrics: { type: "array" } }, required: ["brandId", "network", "from", "to", "metrics"] } },
];
const client = {
  async register(input: { redirectUri: string; beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); calls++; assert.equal(input.redirectUri, METRICOOL_MCP_CALLBACK_URI); return { clientId: "synthetic-public-client", redirectUri: input.redirectUri, clientName: "Synthetic" }; },
  authorization(input: { state: string; codeChallenge: string }) { challenge = input.codeChallenge; return { authorizationUrl: "https://app.metricool.com/oauth/authorize?state=" + input.state }; },
  async exchange(input: { codeVerifier: string; beforeRequest?: () => Promise<void> }) {
    await input.beforeRequest?.(); calls++;
    assert.equal(createHash("sha256").update(input.codeVerifier).digest("base64url"), challenge);
    if (exchangeFailure) throw new MetricoolMcpError(exchangeFailure);
    return { accessToken: issuedAccess, refreshToken: "fixture-refresh-private", expiresAt: at + 3600000, tokenType: "Bearer", scopes: ["mcp:read"] };
  },
  async refresh() { throw Error("Unused refresh must not run"); },
  async connect(input: { accessToken: string; beforeRequest?: () => Promise<void> }) {
    await input.beforeRequest?.(); calls++;
    return {
      async listReadTools() { await input.beforeRequest?.(); return tools; },
      async callReadTool(request: { name: string; arguments: Record<string, unknown> }) {
        await input.beforeRequest?.(); calls++;
        if (request.name === "get_brands") {
          inventoryAccess = input.accessToken;
          inventoryEntered?.();
          await waitForInventory;
          if (brandFailure) throw new MetricoolMcpError(brandFailure);
          return { content: [], structuredContent: { data: brandInventory } };
        }
        if (request.name === "get_available_metrics") {
          const network = String(request.arguments.network), connector = String(request.arguments.connector || "evolution");
          const videoProfile = metricoolVideoProfiles(network as "instagram" | "facebook" | "youtube" | "tiktok").find(profile => profile.connector === connector);
          if (videoProfile) {
            let firstView = true;
            return { content: [], structuredContent: videoProfile.specs.map(spec => {
              const isViews = spec.kind === "metric" && spec.unit === "count" && firstView;
              if (isViews) firstView = false;
              return { fieldId: spec.id, metricLabel: isViews ? "Views" : spec.kind === "metric" ? "Other count" : spec.kind,
                metricName: isViews ? "views" : spec.kind, network, connector, dataAggregation: spec.kind === "metric" ? "SUM" : "SINGLE" };
            }) };
          }
          const prefix = ({ instagram: "IG", facebook: "FB", youtube: "YT" } as Record<string, string>)[network]; assert(prefix); return { content: [], structuredContent: [
            { fieldId: prefix + "EV01", metricLabel: "Followers", metricName: "followers", network, dataAggregation: "LAST" },
            { fieldId: prefix + "EV05", metricLabel: "Views", metricName: "views", network, dataAggregation: "SUM" },
            ...(network === "instagram" ? [{ fieldId: "IGEV06", metricLabel: "Reach", metricName: "reach", network, dataAggregation: "AVG" }] : []),
            ...(network === "facebook" ? [{ fieldId: "FBEV22", metricLabel: "Reel video views", metricName: "reelViews", network, dataAggregation: "SUM" }] : []),
            { fieldId: prefix + "EV07", metricLabel: "Deprecated: Profile Views", metricName: "profileViews", network, dataAggregation: "SUM" },
          ] };
        }
        assert.equal(request.name, "get_analytics_data"); savedArguments = request.arguments;
        const network = String(request.arguments.network), connector = String(request.arguments.connector || "evolution");
        const videoProfile = metricoolVideoProfiles(network as "instagram" | "facebook" | "youtube" | "tiktok").find(profile => profile.connector === connector);
        if (videoProfile) {
          if (failContentAnalytics) throw new MetricoolMcpError("METRICOOL_UNAVAILABLE");
          const selectedFields = videoProfile.specs.filter(spec => (request.arguments.metrics as string[]).includes(spec.id));
          let firstView = true;
          const values = selectedFields.map(spec => {
            if (spec.kind === "date") return "20261202";
            if (spec.kind === "datetime") return "2026-12-02T12:00:00Z";
            if (spec.kind === "id") return "synthetic-video-1";
            if (spec.kind === "title") return "Weekend game highlight";
            if (spec.kind === "caption") return "Weekend game highlight reel";
            if (spec.kind === "type") return "video";
            if (spec.kind === "url") return network === "youtube" ? "https://www.youtube.com/watch?v=abcdefghijk" : "https://www.facebook.com/watch/?v=123456";
            if (spec.kind === "thumbnail") return null;
            const isViews = spec.unit === "count" && firstView;
            if (isViews) firstView = false;
            return isViews ? 37 : 4;
          });
          return { content: [{ type: "text", text: JSON.stringify({ rows: [values] }) }] };
        }
        if (failYoutube && (request.arguments.metrics as string[])[0]!.startsWith("YT")) throw new MetricoolMcpError("METRICOOL_UNAVAILABLE");
        if (revokeAfterData) live = false;
        const metrics = request.arguments.metrics as string[];
        if (noChannelData) {
          const rows = ["20261202", "20261201"].map(date => [...metrics.map(() => null), date]);
          return { content: [{ type: "text", text: JSON.stringify({ rows }) }] };
        }
        const hasFourthColumn = metrics.includes("IGEV06") || metrics.includes("FBEV22");
        const rows = hasFourthColumn ? [["0.0", "2.0", "0.0", "20261202"], [null, null, null, "20261201"]]
          : [["0.0", "2.0", "20261202"], [null, null, "20261201"]];
        return { content: [{ type: "text", text: JSON.stringify({ rows }) }] };
      }, close() { closes++; },
    };
  },
} as unknown as ReturnType<typeof createMetricoolMcpClient>;
let localAvailable = true, invalidLocalAnswer = false, revokeAfterSummary = false;
let exactChartObservation: string | null = null;
let expectedSummaryNetwork = "instagram";
let expectedContentObservation: string | null = null, summaryObservationIndex = 0;
let summaryInferences = 0, modelChecks = 0, guardStarts = 0;
let guardState: "ready" | "missing" | "paused" = "ready";
let waitForModel: Promise<void> | null = null, modelEntered: (() => void) | null = null;
const summaryFetcher: typeof fetch = async (url, init) => {
  assert.equal(init?.credentials, "omit");
  assert.equal(init?.redirect, "error");
  assert(!new Headers(init?.headers).has("authorization"));
  if (String(url) === "http://127.0.0.1:11434/api/tags") {
    modelChecks++;
    if (guardState === "missing") {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }) });
    }
    if (guardState === "paused") return Response.json({ error: "local_ai_manually_stopped" }, { status: 503 });
    return Response.json({ models: localAvailable ? [
      { name: "synthetic-local:latest", size: 2500000000 },
      { name: "phantom:latest", size: 2500000000, remote_host: "https://example.invalid" },
      { name: "phantom-v1:latest", size: 1100 },
    ] : [] });
  }
  assert.equal(String(url), "http://127.0.0.1:11434/api/chat");
  summaryInferences++;
  const payload = JSON.parse(String(init?.body));
  assert.equal(payload.model, "synthetic-local:latest");
  assert.equal(payload.keep_alive, "5m", "Repeated Studio summaries keep the local model warm briefly.");
  assert(!Object.hasOwn(payload, "tools"));
  assert(!/fixture-access-private|fixture-refresh-private|synthetic-ig|synthetic-metricool-owner|ChicagoShots/u.test(String(init?.body)));
  const proof = JSON.parse(payload.messages[1].content);
  assert.equal(proof.network, expectedSummaryNetwork);
  if (expectedContentObservation) {
    assert(proof.observations.includes(expectedContentObservation), "Verified per-upload results reach the summary model.");
  } else if (exactChartObservation === null) {
    assert(proof.observations.includes("The latest reported views value was 2 on Dec 2. Metricool reported this measure on 1 of 14 days."));
  } else {
    assert(proof.observations.includes(exactChartObservation), "The selected verified chart reaches the model.");
  }
  assert(!Object.hasOwn(proof, "evidence"), "The picker only receives the verified, compact observations");
  modelEntered?.();
  await waitForModel;
  if (revokeAfterSummary) live = false;
  return Response.json({ model: payload.model, done: true, done_reason: "stop", message: {
    role: "assistant", content: JSON.stringify({ observation: invalidLocalAnswer ? 999 : summaryObservationIndex, experiment: "repeats" }),
  } });
};
const app = Fastify({ logger: false });
registerMetricoolAnalyticsRoutes(app, { root, now: () => at, encryption: async () => ({ secret: "synthetic-key-material-".repeat(4), keyId: "synthetic-key" }), client, summaryFetcher,
  async summaryStartGuard() { guardStarts++; guardState = "ready"; return true; },
  authorize(request, reply) { if (request.headers.authorization !== "Bearer synthetic-owner") { reply.code(401).send({ ok: false }); return undefined; } return owner(); },
  loadCurrentSession: async id => live && id === sessionId ? owner() : undefined, canWrite: () => entitlement });
const prefix = "/api/business-workspaces/metricool", headers = { authorization: "Bearer synthetic-owner", "x-phantomforce-business": "client-chicagoshots", origin: "https://app.phantomforce.online", "content-type": "application/json" };
async function get(extra = {}) { return app.inject({ method: "GET", url: prefix, headers: { ...headers, ...extra } }); }
async function post(path: string, payload: unknown, extra = {}) { return app.inject({ method: "POST", url: prefix + path, payload, headers: { ...headers, ...extra } }); }
let response = await get({ authorization: "" }); assert.equal(response.statusCode, 401); assert.equal(calls, 0);
legacy = true; assert.equal((await get()).statusCode, 403); legacy = false;
assert.equal((await get({ "x-phantomforce-business": "phantomforce-internal" })).statusCode, 403);
assert.equal((await post("/start", { expectedVersion: 0 }, { origin: "https://attacker.invalid" })).statusCode, 403);
assert.equal((await post("/start", { expectedVersion: 0 }, { "sec-fetch-site": "cross-site" })).statusCode, 403);
assert.equal((await post("/start", { expectedVersion: 0 }, { origin: "https://admin.phantomforce.online" })).statusCode, 403);
role = "member"; assert.equal((await get()).statusCode, 403); role = "owner";
entitlement = false; assert.equal((await post("/start", { expectedVersion: 0 })).statusCode, 403); entitlement = true;
assert.equal(calls, 0, "Denied requests never reach the provider");
response = await get(); assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().connection.state, "disconnected"); assert.equal(response.json().report, null);
response = await post("/start", { expectedVersion: 0, accessToken: "untrusted" }); assert.equal(response.statusCode, 400); assert.equal(calls, 0);
response = await post("/start", { expectedVersion: 0 }); assert.equal(response.statusCode, 200); const pending = response.json();
assert.equal(typeof pending.state, "string"); assert.equal("codeVerifier" in pending, false);
const oldSession = sessionId; sessionId = "synthetic-metricool-session-two";
assert.equal((await post("/complete", { attemptId: pending.attemptId, state: pending.state, code: "synthetic-one-use-code" })).statusCode, 409); sessionId = oldSession;
response = await post("/complete", { attemptId: pending.attemptId, state: pending.state, code: "synthetic-one-use-code" });
assert.equal(response.statusCode, 200, response.body); let body = response.json();
assert.equal(body.connection.state, "authorized"); assert.equal(body.connection.selectedBrand, null); assert.deepEqual(body.connection.brands, [{ id: "42", name: "ChicagoShots" }]);
const afterConnect = calls;
assert.equal((await post("/complete", { attemptId: pending.attemptId, state: pending.state, code: "synthetic-one-use-code" })).statusCode, 409); assert.equal(calls, afterConnect);
const chooseBrand = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" });
assert.equal(chooseBrand.statusCode, 409);
assert.equal(chooseBrand.json().code, "METRICOOL_BRAND_REQUIRED");
assert.equal(calls, afterConnect);
assert.equal((await post("/select", { expectedVersion: body.connection.version, brandId: "99" })).statusCode, 400);
response = await post("/select", { expectedVersion: body.connection.version, brandId: "42" }); assert.equal(response.statusCode, 200); body = response.json();
assert.deepEqual(body.connection.networks, ["instagram", "facebook", "youtube"]);
const staleVersion = body.connection.version;
response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" }); assert.equal(response.statusCode, 200, response.body); body = response.json();
assert.equal(body.connection.state, "ready"); assert.equal(body.report.from, "2026-11-19"); assert.equal(body.report.to, "2026-12-02");
assert.equal(parseMetricoolAnalytics(body).report.timezone, "America/Chicago", "Actual HTTP DTO satisfies the real browser parser");
assert.deepEqual(body.report.rows, [["2026-12-01", null, null, null], ["2026-12-02", 0, 2, 0]]); assert.equal(body.report.timezone, "America/Chicago");
assert.equal(savedArguments.brandId, "42"); assert.deepEqual(savedArguments.metrics, ["IGEV01", "IGEV05", "IGEV06"]);
assert.equal(savedArguments.from, "2026-11-19T00:00:00-06:00"); assert.equal(savedArguments.to, "2026-12-02T23:59:59-06:00");
assert(!/fixture-access-private|fixture-refresh-private|codeVerifier|synthetic-one-use-code/u.test(response.body));
assert.equal(response.headers["cache-control"], "private, no-store");
entitlement = false; const readOnly = await get(); assert.equal(readOnly.statusCode, 200); assert.equal(parseMetricoolAnalytics(readOnly.json()).canManage, false); assert(readOnly.json().report);
assert.equal((await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" })).statusCode, 403); entitlement = true;
const videoCheck = await post("/videos", { expectedVersion: body.connection.version, network: "instagram", days: 30 });
assert.equal(videoCheck.statusCode, 200, videoCheck.body);
assert.equal(videoCheck.json().videoReport.rows[0].metrics.find((value: { label: string }) => value.label === "Views").value, 37);
const summaryRequest = { expectedVersion: body.connection.version, network: "instagram", observedAt: body.report.observedAt };
let metricoolCallsBeforeSummary = calls;
assert.equal((await post("/summary", { ...summaryRequest, report: { rows: [[99]] } })).statusCode, 400);
assert.equal((await post("/summary", summaryRequest, { authorization: "" })).statusCode, 401);
assert.equal((await post("/summary", summaryRequest, { origin: "https://attacker.invalid" })).statusCode, 403);
assert.equal((await post("/summary", { ...summaryRequest, expectedVersion: staleVersion })).statusCode, 409);
assert.equal((await post("/summary", { ...summaryRequest, observedAt: "2026-12-03T17:00:00.000Z" })).statusCode, 409);
const emptySummary = await post("/summary", { expectedVersion: body.connection.version, network: "youtube" });
assert.equal(emptySummary.statusCode, 422);
assert.equal(emptySummary.json().code, "METRICOOL_SUMMARY_NO_DATA");
assert.equal(modelChecks, 0);
assert.equal(summaryInferences, 0);
assert.equal((await post("/summary", { ...summaryRequest, network: "youtube", metric: "views" })).statusCode, 409,
  "A channel that has no saved report rejects a stale report timestamp before reading content.");

const studioSummary = await post("/summary", summaryRequest);
assert.equal(studioSummary.statusCode, 200, studioSummary.body);
assert.equal(studioSummary.headers["cache-control"], "private, no-store");
assert.deepEqual(studioSummary.json().connection, { version: summaryRequest.expectedVersion });
assert.deepEqual(studioSummary.json().summary, {
  network: summaryRequest.network, observedAt: summaryRequest.observedAt, source: "channel-report", method: "ai",
  text: "The latest reported views value was 2 on Dec 2. Metricool reported this measure on 1 of 14 days. Track a few more comparable uploads and review their individual results before repeating a format.",
});

expectedSummaryNetwork = "youtube";
expectedContentObservation = 'Metricool returned 37 views for a YouTube video published Dec 2. Title/caption: "Weekend game highlight". This is an individual result; it does not establish why the content performed.';
const noReportContentSummary = await post("/summary", { expectedVersion: body.connection.version, network: "youtube", metric: "views" });
assert.equal(noReportContentSummary.statusCode, 200, noReportContentSummary.body);
assert.equal(noReportContentSummary.json().summary.network, "youtube");
assert.equal(noReportContentSummary.json().summary.observedAt, "2026-12-03T18:00:00.000Z");
assert.equal(noReportContentSummary.json().summary.source, "content-results");
assert.equal(noReportContentSummary.json().summary.metric, "views");
assert(noReportContentSummary.json().summary.text.startsWith(expectedContentObservation));
assert.equal(noReportContentSummary.json().summary.method, "ai");
expectedSummaryNetwork = "instagram";
expectedContentObservation = null;
metricoolCallsBeforeSummary = calls;

localAvailable = false;
const unavailableSummary = await post("/summary", summaryRequest);
assert.equal(unavailableSummary.statusCode, 200);
assert.equal(unavailableSummary.json().summary.method, "report");
assert.equal(unavailableSummary.json().summary.text, "The latest reported views value was 2 on Dec 2. Metricool reported this measure on 1 of 14 days.");
assert.equal(summaryInferences, 2, "Both aggregate and no-aggregate summaries use verified evidence with local AI available.");
localAvailable = true;
invalidLocalAnswer = true;
assert.equal((await post("/summary", summaryRequest)).json().summary.method, "report");
invalidLocalAnswer = false;

guardState = "missing";
assert.equal((await post("/summary", summaryRequest)).json().summary.method, "ai");
assert.equal(guardStarts, 1, "A refused loopback connection starts the managed guard once and retries");
guardState = "paused";
assert.equal((await post("/summary", summaryRequest)).json().summary.method, "report");
assert.equal(guardStarts, 1, "A manual pause is honored without invoking the control command");
guardState = "ready";

let releaseModel: () => void = () => {};
waitForModel = new Promise<void>(resolve => { releaseModel = resolve; });
const entered = new Promise<void>(resolve => { modelEntered = resolve; });
const busyModel = post("/summary", summaryRequest);
await entered;
const busySummary = await post("/summary", summaryRequest);
assert.equal(busySummary.statusCode, 429);
assert.equal(busySummary.json().code, "METRICOOL_SUMMARY_BUSY");
releaseModel();
assert.equal((await busyModel).statusCode, 200);
waitForModel = null;
modelEntered = null;

revokeAfterSummary = true;
const revokedSummary = await post("/summary", summaryRequest);
assert.equal(revokedSummary.statusCode, 403);
assert(!revokedSummary.body.includes("latest reported"));
live = true;
revokeAfterSummary = false;
assert.equal(calls, metricoolCallsBeforeSummary, "Report summaries only read saved Metricool data");
assert.equal((await get()).json().connection.version, summaryRequest.expectedVersion, "Report summaries preserve the exact custody version");

const contentViewsObservation = 'Metricool returned 37 views for an Instagram Reel published Dec 2. Title/caption: "Weekend game highlight reel". This is an individual result; it does not establish why the content performed.';
expectedContentObservation = contentViewsObservation;
summaryObservationIndex = 1;
const contentViewsSummary = await post("/summary", { ...summaryRequest, metric: "views" });
assert.equal(contentViewsSummary.statusCode, 200, contentViewsSummary.body);
assert.equal(contentViewsSummary.json().summary.text,
  contentViewsObservation + " Track a few more comparable uploads and review their individual results before repeating a format.");
assert.equal(contentViewsSummary.json().summary.method, "ai");
assert(calls > metricoolCallsBeforeSummary, "The views summary fetches verified individual content results on demand.");
expectedContentObservation = null;
summaryObservationIndex = 0;

failContentAnalytics = true;
exactChartObservation = "The latest reported views value was 2 on Dec 2. Metricool reported this measure on 1 of 14 days. A week-to-week comparison is unavailable.";
const aggregateFallback = await post("/summary", { ...summaryRequest, metric: "views" });
assert.equal(aggregateFallback.statusCode, 200, aggregateFallback.body);
assert.equal(aggregateFallback.json().summary.method, "ai");
assert(!aggregateFallback.json().summary.text.includes("Metricool returned 37 views"), "Unavailable content data falls back to channel evidence.");
exactChartObservation = null;
failContentAnalytics = false;

const reachRequest = { ...summaryRequest, metric: "reach" };
const reachObservation = "The latest reported reach value was 0 on Dec 2. Metricool reported this measure on 1 of 14 days. A week-to-week comparison is unavailable.";
exactChartObservation = reachObservation;
const reachSummary = await post("/summary", reachRequest);
assert.equal(reachSummary.statusCode, 200, reachSummary.body);
assert.deepEqual(reachSummary.json().summary, {
  network: "instagram", observedAt: body.report.observedAt, source: "channel-report", metric: "reach", method: "ai",
  text: reachObservation + " Track a few more comparable uploads and review their individual results before repeating a format.",
});
exactChartObservation = null;
localAvailable = false;
const selectedFallback = await post("/summary", { ...summaryRequest, metric: "audience" });
assert.equal(selectedFallback.statusCode, 200);
assert.deepEqual(selectedFallback.json().summary, {
  network: "instagram", observedAt: body.report.observedAt, source: "channel-report", metric: "audience", method: "report",
  text: "The latest reported followers value was 0 on Dec 2. Metricool reported this measure on 1 of 14 days. A week-to-week comparison is unavailable.",
});
localAvailable = true;
const aiBeforeRejections = { modelChecks, summaryInferences, guardStarts };
const callsBeforeRejections = calls;
assert.equal((await post("/summary", { ...reachRequest, metric: "IGEV06" })).statusCode, 400);
const unsupportedReels = await post("/summary", { ...reachRequest, metric: "reels" });
assert.equal(unsupportedReels.statusCode, 422);
assert.equal(unsupportedReels.json().code, "METRICOOL_SUMMARY_NO_DATA");
assert.equal((await post("/summary", { ...reachRequest, points: [{ date: "2026-12-02", value: 9000 }] })).statusCode, 400);
assert.equal((await post("/summary", { ...reachRequest, expectedVersion: staleVersion })).statusCode, 409);
assert.equal((await post("/summary", { ...reachRequest, observedAt: "2026-12-03T17:00:00.000Z" })).statusCode, 409);
assert.equal((await post("/summary", reachRequest, { authorization: "" })).statusCode, 401);
assert.deepEqual({ modelChecks, summaryInferences, guardStarts }, aiBeforeRejections);
assert.equal(calls, callsBeforeRejections, "Unsupported and rejected summaries do not call Metricool");

const afterRefresh = calls; assert.equal((await post("/refresh", { expectedVersion: staleVersion, network: "instagram" })).statusCode, 409); assert.equal(calls, afterRefresh);
response = await post("/refresh", { expectedVersion: body.connection.version, network: "facebook" }); assert.equal(response.statusCode, 200, response.body); body = response.json();
assert.deepEqual(body.reports.map((report: { network: string }) => report.network), ["instagram", "facebook"]);
assert.equal(body.report.network, "facebook"); assert.equal(parseMetricoolAnalytics(body).reports.length, 2);
const aiBeforeNoData = { modelChecks, summaryInferences, guardStarts };
guardState = "missing";
failContentAnalytics = true;
for (const metric of ["views", "reach"]) {
  const noData = await post("/summary", { expectedVersion: body.connection.version, network: "facebook", observedAt: body.report.observedAt, metric });
  assert.equal(noData.statusCode, 422);
  assert.equal(noData.json().code, "METRICOOL_SUMMARY_NO_DATA");
}
failContentAnalytics = false;
assert.deepEqual({ modelChecks, summaryInferences, guardStarts }, aiBeforeNoData, "Absent or unsupported selected charts never touch local AI.");
guardState = "ready";

const beforeReelsSummary = calls;
exactChartObservation = facebookReelObservation;
expectedSummaryNetwork = "facebook";
const contentReelsObservation = 'Metricool returned 37 views for a Facebook Reel published Dec 2. Title/caption: "Weekend game highlight reel". This is an individual result; it does not establish why the content performed.';
expectedContentObservation = contentReelsObservation;
summaryObservationIndex = 1;
const reelsSummary = await post("/summary", {
  expectedVersion: body.connection.version, network: "facebook", observedAt: body.report.observedAt, metric: "reels",
});
assert.equal(reelsSummary.statusCode, 200, reelsSummary.body);
assert.deepEqual(reelsSummary.json().summary, {
  network: "facebook", observedAt: body.report.observedAt, source: "channel-report", metric: "reels", method: "ai",
  text: contentReelsObservation + " Track a few more comparable uploads and review their individual results before repeating a format.",
});
assert(calls > beforeReelsSummary, "The Reel summary pulls current per-upload results from Metricool.");
expectedContentObservation = null;
summaryObservationIndex = 0;

noChannelData = true;
response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" });
assert.equal(response.statusCode, 200, response.body);
body = response.json();
assert.deepEqual(metricoolSummaryEvidence("instagram", body.report, "views"), [], "The selected graph has no numeric observations.");
expectedSummaryNetwork = "instagram";
expectedContentObservation = contentViewsObservation;
const beforeContentOnlySummary = calls;
const contentOnlySummary = await post("/summary", {
  expectedVersion: body.connection.version, network: "instagram", observedAt: body.report.observedAt, metric: "views",
});
assert.equal(contentOnlySummary.statusCode, 200, contentOnlySummary.body);
assert.equal(contentOnlySummary.json().summary.text,
  contentViewsObservation + " Track a few more comparable uploads and review their individual results before repeating a format.");
assert(calls > beforeContentOnlySummary, "An empty channel graph still checks verified individual content results on demand.");
expectedContentObservation = null;
summaryObservationIndex = 0;
noChannelData = false;
response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" });
assert.equal(response.statusCode, 200, response.body);
body = response.json();

response = await post("/refresh", { expectedVersion: body.connection.version, network: "tiktok" }); assert.equal(response.statusCode, 400);
body = (await get()).json(); assert.equal(body.reports.length, 2, "Unconnected network cannot overwrite saved siblings");
failYoutube = true; response = await post("/refresh", { expectedVersion: body.connection.version, network: "youtube" }); assert.equal(response.statusCode, 503); failYoutube = false;
body = (await get()).json(); assert.deepEqual(body.reports.map((report: { network: string }) => report.network), ["instagram", "facebook"], "Failed network preserves other stored reports after an actual HTTP reload");
revokeAfterData = true; response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" }); assert.equal(response.statusCode, 403); assert(!response.body.includes('"rows"'));
live = true; revokeAfterData = false; response = await get(); assert.equal(response.statusCode, 200); body = response.json();
assert.deepEqual(body.reports.find((report: { network: string }) => report.network === "instagram")?.rows,
  [["2026-12-01", null, null, null], ["2026-12-02", 0, 2, 0]], "Failed refresh preserves the saved Instagram report.");

const savedReports = structuredClone(body.reports);
async function beginReconnect() {
  const current = (await get()).json();
  const begin = await post("/start", { expectedVersion: current.connection.version });
  assert.equal(begin.statusCode, 200, begin.body);
  const { state, attemptId } = begin.json();
  return { state, attemptId, code: "synthetic-reconnect-code" };
}

brandFailure = "METRICOOL_AUTH_REQUIRED";
const needsReconnect = await post("/accounts", { expectedVersion: body.connection.version });
assert.equal(needsReconnect.statusCode, 503);
assert.equal(needsReconnect.json().code, "METRICOOL_AUTH_REQUIRED", "Provider denial is distinct from native access denial.");
brandFailure = null;

const missingScopeAttempt = await beginReconnect();
body = (await get()).json();
assert.equal(body.connection.pending, true);
assert.deepEqual(body.reports, savedReports, "Starting consent retains the previously authorized reports.");
exchangeFailure = "METRICOOL_SCOPE_REQUIRED";
const missingScope = await post("/complete", missingScopeAttempt);
exchangeFailure = null;
assert.equal(missingScope.statusCode, 503);
assert.equal(missingScope.json().code, "METRICOOL_SCOPE_REQUIRED");
body = (await get()).json();
assert.equal(body.connection.pending, false);
assert.deepEqual(body.reports, savedReports, "A failed OAuth exchange leaves the prior reports available.");
assert.equal((await post("/complete", missingScopeAttempt)).statusCode, 409, "A failed reconnect code cannot be replayed.");

const failedInventoryAttempt = await beginReconnect();
brandFailure = "METRICOOL_UNAVAILABLE";
const failedInventory = await post("/complete", failedInventoryAttempt);
brandFailure = null;
assert.equal(failedInventory.statusCode, 503);
body = (await get()).json();
assert.equal(body.connection.pending, false);
assert.equal(body.connection.selectedBrand.id, "42");
assert.deepEqual(body.reports, savedReports, "A new grant with unverified inventory cannot replace saved reports.");

const reconnect = await beginReconnect();
brandInventory = [{ ...defaultBrand, networksData: { instagramData: "synthetic-ig" } }];
issuedAccess = "synthetic-reconnected-access";
response = await post("/complete", reconnect);
assert.equal(response.statusCode, 200, response.body);
assert.equal(inventoryAccess, issuedAccess, "Brand membership is verified with the replacement token, not the old grant.");
assert(!response.body.includes(issuedAccess));
body = response.json();
assert.equal(body.connection.pending, false);
assert.equal(body.connection.selectedBrand.id, "42");
assert.deepEqual(body.connection.networks, ["instagram"]);
assert.deepEqual(body.reports, [savedReports[0]], "Exact-brand reconnection retains only reports still authorized by explicit network inventory.");
assert.deepEqual(body.report, savedReports[0], "The legacy last-report alias follows the newest retained report.");
assert.equal(parseMetricoolAnalytics(body).reports.length, 1);

const raceAttempt = await beginReconnect();
const reachedInventory = new Promise<void>(resolve => { inventoryEntered = resolve; });
let releaseInventory: (() => void) | undefined;
waitForInventory = new Promise<void>(resolve => { releaseInventory = resolve; });
const inFlight = post("/complete", raceAttempt);
try {
  await Promise.race([
    reachedInventory,
    inFlight.then(result => assert.fail("Reconnect finished before inventory could be held. Status " + result.statusCode)),
  ]);
  body = (await get()).json();
  assert.deepEqual(body.reports, [savedReports[0]]);
  response = await post("/disconnect", { expectedVersion: body.connection.version });
  assert.equal(response.statusCode, 200, response.body);
  body = response.json();
  assert.equal(body.connection.state, "disconnected");
  assert.equal(body.report, null);
  assert.deepEqual(body.reports, []);
  assert.deepEqual(body.connection.brands, []);
} finally {
  inventoryEntered = undefined;
  releaseInventory?.();
  waitForInventory = undefined;
}
assert.equal((await inFlight).statusCode, 409, "Late verified inventory cannot publish after a concurrent disconnect.");
assert.equal((await get()).json().connection.version, body.connection.version, "Rejected completion cannot mutate the disconnected revision.");

brandInventory = [defaultBrand];
response = await post("/start", { expectedVersion: body.connection.version }); const retry = response.json();
brandFailure = "METRICOOL_UNAVAILABLE";
response = await post("/complete", { attemptId: retry.attemptId, state: retry.state, code: "synthetic-second-code" }); assert.equal(response.statusCode, 503);
brandFailure = null;
response = await get(); body = response.json(); assert.equal(body.connection.state, "authorized"); assert.deepEqual(body.connection.brands, []);
response = await post("/accounts", { expectedVersion: body.connection.version }); assert.equal(response.statusCode, 200, response.body); body = response.json(); assert.deepEqual(body.connection.brands, [{ id: "42", name: "ChicagoShots" }]);
response = await post("/select", { expectedVersion: body.connection.version, brandId: "42" }); assert.equal(response.statusCode, 200, response.body);
brandInventory = [{ ...defaultBrand, id: 43 }];
const removedBrand = await post("/refresh", { expectedVersion: response.json().connection.version, network: "instagram" });
assert.equal(removedBrand.statusCode, 409);
assert.equal(removedBrand.json().code, "METRICOOL_BRAND_REQUIRED", "A selection removed by fresh inventory requires choosing a brand rather than OAuth.");
body = (await get()).json();
assert.equal(body.connection.selectedBrand, null);
assert.deepEqual(body.connection.brands, [{ id: "43", name: "ChicagoShots" }]);
assert.deepEqual(body.reports, []);
assert.equal(closes, 22, "Every connected request closes its MCP session, including saved-report and no-report content analysis, reconnect attempts, and inventory retry");
await app.close();

const summarizeMatchedViews = createMetricoolSummaryProvider(summaryFetcher);
exactChartObservation = matchedViewsObservation;
expectedSummaryNetwork = "instagram";
localAvailable = true;
assert.deepEqual(await summarizeMatchedViews("instagram", matchedViews, async () => {}, "views"), {
  method: "ai",
  text: matchedViewsObservation + " Track a few more comparable uploads and review their individual results before repeating a format.",
});
localAvailable = false;
assert.deepEqual(await summarizeMatchedViews("instagram", matchedViews, async () => {}, "views"), {
  method: "report", text: matchedViewsObservation,
});
console.log("PASS Metricool real HTTP route composition with isolated store: native DB/owner/scope/origin/paywall fences, no credential upload, PKCE session/replay, explicit brand, exact analytics request, private report, late revocation, CAS and disconnect; zero real provider calls");
