import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerMetricoolAnalyticsRoutes } from "../src/business-workspaces/metricool-routes.js";
import { METRICOOL_MCP_CALLBACK_URI, createMetricoolMcpClient, MetricoolMcpError, type MetricoolReadTool } from "../src/connectors/metricool-mcp-client.js";
import { parseMetricoolAnalytics } from "../../app/js/metricool-analytics.js";

const root = await mkdtemp(join(tmpdir(), "phantomforce-metricool-http-")), at = Date.parse("2026-12-03T18:00:00Z");
let role: "owner" | "member" = "owner", live = true, sessionId = "synthetic-metricool-session-one", legacy = false, entitlement = true, revokeAfterData = false;
let calls = 0, challenge = "", savedArguments: Record<string, unknown> = {}, closes = 0, failBrandsOnce = false, failYoutube = false;
const owner = (): AccessSession => ({ id: legacy ? "admin-jordan" : "db:" + sessionId, userId: "synthetic-metricool-owner", authSessionId: sessionId, label: "Synthetic owner", role: "client", canManageAccess: false, memberships: [{ orgId: "client-chicagoshots", orgName: "ChicagoShots", role }] });
const tools: MetricoolReadTool[] = [
  { name: "get_brands", semantic: "brands", inputSchema: { type: "object", properties: {}, required: [] } },
  { name: "get_available_metrics", semantic: "available_metrics", inputSchema: { type: "object", properties: { network: { type: "string" }, connector: { type: "string" } }, required: ["network"] } },
  { name: "get_analytics_data", semantic: "analytics", inputSchema: { type: "object", properties: { brandId: { type: "string" }, from: { type: "string", format: "date-time" }, to: { type: "string", format: "date-time" }, metrics: { type: "array" } }, required: ["brandId", "from", "to", "metrics"] } },
];
const client = {
  async register(input: { redirectUri: string; beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); calls++; assert.equal(input.redirectUri, METRICOOL_MCP_CALLBACK_URI); return { clientId: "synthetic-public-client", redirectUri: input.redirectUri, clientName: "Synthetic" }; },
  authorization(input: { state: string; codeChallenge: string }) { challenge = input.codeChallenge; return { authorizationUrl: "https://app.metricool.com/oauth/authorize?state=" + input.state }; },
  async exchange(input: { codeVerifier: string; beforeRequest?: () => Promise<void> }) { await input.beforeRequest?.(); calls++; assert.equal(createHash("sha256").update(input.codeVerifier).digest("base64url"), challenge); return { accessToken: "fixture-access-private", refreshToken: "fixture-refresh-private", expiresAt: at + 3600000, tokenType: "Bearer", scopes: ["mcp:read"] }; },
  async refresh() { throw Error("Unused refresh must not run"); },
  async connect(input: { beforeRequest?: () => Promise<void> }) {
    await input.beforeRequest?.(); calls++;
    return {
      async listReadTools() { await input.beforeRequest?.(); return tools; },
      async callReadTool(request: { name: string; arguments: Record<string, unknown> }) {
        await input.beforeRequest?.(); calls++;
        if (request.name === "get_brands") { if (failBrandsOnce) { failBrandsOnce = false; throw new MetricoolMcpError("METRICOOL_UNAVAILABLE"); } return { content: [], structuredContent: { data: [{ id: 42, label: "ChicagoShots", timezone: "America/Chicago", networksData: { instagramData: "synthetic-ig", facebookData: "synthetic-fb", youtubeData: "synthetic-yt" } }] } }; }
        if (request.name === "get_available_metrics") { const network = String(request.arguments.network), prefix = ({ instagram: "IG", facebook: "FB", youtube: "YT" } as Record<string, string>)[network]; assert(prefix); return { content: [], structuredContent: [
          { fieldId: prefix + "EV01", metricLabel: "Followers", metricName: "followers", network, dataAggregation: "LAST" },
          { fieldId: prefix + "EV05", metricLabel: "Views", metricName: "views", network, dataAggregation: "SUM" },
          { fieldId: prefix + "EV07", metricLabel: "Deprecated: Profile Views", metricName: "profileViews", network, dataAggregation: "SUM" },
        ] }; }
        assert.equal(request.name, "get_analytics_data"); savedArguments = request.arguments;
        if (failYoutube && (request.arguments.metrics as string[])[0]!.startsWith("YT")) throw new MetricoolMcpError("METRICOOL_UNAVAILABLE");
        if (revokeAfterData) live = false;
        return { content: [{ type: "text", text: '{"rows":[["0.0","2.0","20261202"],[null,null,"20261201"]]}' }] };
      }, close() { closes++; },
    };
  },
} as unknown as ReturnType<typeof createMetricoolMcpClient>;
const app = Fastify({ logger: false });
registerMetricoolAnalyticsRoutes(app, { root, now: () => at, encryption: async () => ({ secret: "synthetic-key-material-".repeat(4), keyId: "synthetic-key" }), client,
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
assert.equal((await post("/select", { expectedVersion: body.connection.version, brandId: "99" })).statusCode, 400);
response = await post("/select", { expectedVersion: body.connection.version, brandId: "42" }); assert.equal(response.statusCode, 200); body = response.json();
assert.deepEqual(body.connection.networks, ["instagram", "facebook", "youtube"]);
const staleVersion = body.connection.version;
response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" }); assert.equal(response.statusCode, 200, response.body); body = response.json();
assert.equal(body.connection.state, "ready"); assert.equal(body.report.from, "2026-11-19"); assert.equal(body.report.to, "2026-12-02");
assert.equal(parseMetricoolAnalytics(body).report.timezone, "America/Chicago", "Actual HTTP DTO satisfies the real browser parser");
assert.deepEqual(body.report.rows, [["2026-12-01", null, null], ["2026-12-02", 0, 2]]); assert.equal(body.report.timezone, "America/Chicago");
assert.equal(savedArguments.brandId, "42"); assert.deepEqual(savedArguments.metrics, ["IGEV01", "IGEV05"]);
assert.equal(savedArguments.from, "2026-11-19T00:00:00-06:00"); assert.equal(savedArguments.to, "2026-12-02T23:59:59-06:00");
assert(!/fixture-access-private|fixture-refresh-private|codeVerifier|synthetic-one-use-code/u.test(response.body));
assert.equal(response.headers["cache-control"], "private, no-store");
entitlement = false; const readOnly = await get(); assert.equal(readOnly.statusCode, 200); assert.equal(parseMetricoolAnalytics(readOnly.json()).canManage, false); assert(readOnly.json().report);
assert.equal((await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" })).statusCode, 403); entitlement = true;
const afterRefresh = calls; assert.equal((await post("/refresh", { expectedVersion: staleVersion, network: "instagram" })).statusCode, 409); assert.equal(calls, afterRefresh);
response = await post("/refresh", { expectedVersion: body.connection.version, network: "facebook" }); assert.equal(response.statusCode, 200, response.body); body = response.json();
assert.deepEqual(body.reports.map((report: { network: string }) => report.network), ["instagram", "facebook"]);
assert.equal(body.report.network, "facebook"); assert.equal(parseMetricoolAnalytics(body).reports.length, 2);
response = await post("/refresh", { expectedVersion: body.connection.version, network: "tiktok" }); assert.equal(response.statusCode, 400);
body = (await get()).json(); assert.equal(body.reports.length, 2, "Unconnected network cannot overwrite saved siblings");
failYoutube = true; response = await post("/refresh", { expectedVersion: body.connection.version, network: "youtube" }); assert.equal(response.statusCode, 503); failYoutube = false;
body = (await get()).json(); assert.deepEqual(body.reports.map((report: { network: string }) => report.network), ["instagram", "facebook"], "Failed network preserves other stored reports after an actual HTTP reload");
revokeAfterData = true; response = await post("/refresh", { expectedVersion: body.connection.version, network: "instagram" }); assert.equal(response.statusCode, 403); assert(!response.body.includes('"rows"'));
live = true; revokeAfterData = false; response = await get(); assert.equal(response.statusCode, 200); body = response.json(); assert.deepEqual(body.report.rows, [["2026-12-01", null, null], ["2026-12-02", 0, 2]]);
response = await post("/disconnect", { expectedVersion: body.connection.version }); assert.equal(response.statusCode, 200); body = response.json(); assert.equal(body.connection.state, "disconnected"); assert.equal(body.report, null); assert.deepEqual(body.reports, []); assert.deepEqual(body.connection.brands, []);
response = await post("/start", { expectedVersion: body.connection.version }); const retry = response.json();
failBrandsOnce = true;
response = await post("/complete", { attemptId: retry.attemptId, state: retry.state, code: "synthetic-second-code" }); assert.equal(response.statusCode, 503);
response = await get(); body = response.json(); assert.equal(body.connection.state, "authorized"); assert.deepEqual(body.connection.brands, []);
response = await post("/accounts", { expectedVersion: body.connection.version }); assert.equal(response.statusCode, 200, response.body); assert.deepEqual(response.json().connection.brands, [{ id: "42", name: "ChicagoShots" }]);
assert.equal(closes, 8, "Every connected request closes its MCP session, including unavailable network and inventory retry");
await app.close();
console.log("PASS Metricool real HTTP route composition with isolated store: native DB/owner/scope/origin/paywall fences, no credential upload, PKCE session/replay, explicit brand, exact analytics request, private report, late revocation, CAS and disconnect; zero real provider calls");
