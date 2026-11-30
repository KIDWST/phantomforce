import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { legacySocialFixture } from "./legacy-social-fixture.js";
import { createLegacySocialAuthority } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialService } from "../src/connectors/legacy-social-service.js";
import { registerLegacySocialRoutes } from "../src/connectors/legacy-social-routes.js";

const root = await mkdtemp(join(tmpdir(), "pf-social-audience-http-")), historyRoot = join(root, "history"), oldHistoryRoot = process.env.PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR;
process.env.PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR = historyRoot;
const fixture = await legacySocialFixture({ root }), app = Fastify({ logger: false }), tenantId = "audience-business-a", owner = fixture.actor(tenantId), readerSession = "fixture-audience-reader-login", readerId = "fixture-audience-reader";
let providerReads = 0, ownerRole: "owner" | "member" = "owner";
const authority = createLegacySocialAuthority({ loadLogin: async id => [owner.sessionId, readerSession].includes(id) ? { id, userId: id === readerSession ? readerId : owner.actorId, expiresAt: new Date(Date.now() + 60000), revokedAt: null, isPlatformOwner: false, memberships: [{ orgId: tenantId, role: id === readerSession ? "member" : ownerRole }] } : null });
const providerFetch: typeof fetch = async (input, init) => {
  providerReads++;
  const url = new URL(String(input));
  assert.equal(url.origin, "https://www.googleapis.com");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-private-token");
  if (url.pathname.endsWith("/channels")) return Response.json({ items: [{ id: "channel-a", statistics: { subscriberCount: "25", videoCount: "2" }, contentDetails: { relatedPlaylists: { uploads: "uploads-a" } } }] });
  if (url.pathname.endsWith("/playlistItems")) return Response.json({ items: [{ contentDetails: { videoId: "video-a" } }] });
  if (url.pathname.endsWith("/videos")) return Response.json({ items: [{ id: "video-a", snippet: { title: "Actual content identity fixture", publishedAt: new Date(Date.now() - 86400000).toISOString() }, statistics: { viewCount: "100", likeCount: "0", commentCount: "4" } }] });
  throw new Error("Unexpected synthetic provider request");
};
const service = createLegacySocialService({ authority, fetcher: providerFetch });
registerLegacySocialRoutes(app, { service, authorize(request, reply) {
  const id = String(request.headers.authorization || "").replace(/^Bearer /u, "");
  if (![owner.sessionId, readerSession].includes(id)) { reply.code(401).send({ ok: false }); return; }
  // This request snapshot intentionally remains owner-shaped after DB demotion;
  // the real service must reload the current exact role independently.
  const role = id === readerSession ? "member" : "owner";
  return { id: "db:" + id, authSessionId: id, userId: id === readerSession ? readerId : owner.actorId, label: "Synthetic current DB login", role: "client", canManageAccess: false, clientId: tenantId, orgId: tenantId, orgRole: role, memberships: [{ orgId: tenantId, orgName: "A", role }], subscriptionActive: true } satisfies AccessSession;
} });
const headers = (login = readerSession, scope = tenantId) => ({ authorization: "Bearer " + login, "x-phantomforce-business": scope, origin: "https://app.phantomforce.online", "content-type": "application/json" });
try {
  // Authenticated pre-M16 installed legacy grant; this fixture does not create
  // a new native YouTube authorization through the four-provider generic route.
  await fixture.importLegacy("youtube", { provider: "google", accountId: "channel-a", accountName: "Fixture installed legacy channel", accessToken: "fixture-private-token", scopes: ["https://www.googleapis.com/auth/youtube.readonly"] }, tenantId);
  const anonymous = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights" }); assert.equal(anonymous.statusCode, 401);
  const memberSync = await app.inject({ method: "POST", url: "/phantom-ai/ops/social-analytics/sync", headers: headers(), payload: { platform: "youtube" } }); assert.equal(memberSync.statusCode, 403); assert.equal(providerReads, 0, "Current members may read retained evidence but cannot start provider work");
  const sync = await app.inject({ method: "POST", url: "/phantom-ai/ops/social-analytics/sync", headers: headers(owner.sessionId), payload: { platform: "youtube" } });
  assert.equal(sync.statusCode, 200, sync.body); assert.equal(sync.json().history_saved, true, sync.body); assert.equal(sync.json().history_dropped, 0);
  const insight = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights", headers: headers() }); assert.equal(insight.statusCode, 200, insight.body);
  const account = insight.json().insights.accounts[0];
  assert.equal(account.accountId, "channel-a"); assert.equal(account.topContent[0].contentId, "video-a"); assert.equal(account.topContent[0].title, "Actual content identity fixture");
  assert.equal(account.topContent[0].metrics.likes, 0); assert.equal(account.topContent[0].metrics.views, 100); assert.equal(account.metrics.impressions, null);
  assert.equal(account.topContent[0].url, "https://www.youtube.com/watch?v=video-a"); assert.equal(account.topContent[0].observationId, account.latestObservationId);
  assert.equal(account.history[0].metricDefinitions.views.comparisonKey, "views:video:latest_20_lifetime");
  assert.doesNotMatch(insight.body, /fixture-private-token|accessToken|refreshToken/);
  assert.equal(providerReads, 3, "Insights read retained source evidence without extra provider calls");
  const forbidden = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights?tenant_id=audience-business-b", headers: headers() }); assert.equal(forbidden.statusCode, 403, forbidden.body);
  const forbiddenHeader = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights", headers: headers(readerSession, "audience-business-b") }); assert.equal(forbiddenHeader.statusCode, 403, forbiddenHeader.body);
  assert.ok(!forbidden.body.includes("channel-a") && !forbiddenHeader.body.includes("video-a"), "Neither conflicting carrier nor forged selector can reveal another tenant's evidence");
  ownerRole = "member"; const demotedSync = await app.inject({ method: "POST", url: "/phantom-ai/ops/social-analytics/sync", headers: headers(owner.sessionId), payload: { platform: "youtube" } }); assert.equal(demotedSync.statusCode, 403); assert.equal(providerReads, 3, "Stale owner-shaped request claims do not bypass fresh current DB authority"); ownerRole = "owner";
  const file = join(historyRoot, (await readdir(historyRoot)).find(name => name.endsWith(".json"))!), retained = await readFile(file);
  const disconnect = await app.inject({ method: "POST", url: "/phantom-ai/ops/social-oauth/disconnect", headers: headers(owner.sessionId), payload: { platform: "youtube" } }); assert.equal(disconnect.statusCode, 200, disconnect.body); assert.equal(disconnect.json().providerRevoked, false);
  const disconnected = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights", headers: headers() }); assert.equal(disconnected.statusCode, 200, disconnected.body); assert.deepEqual(disconnected.json().insights.accounts, []);
  assert.equal(providerReads, 3); assert.ok((await readFile(file)).equals(retained), "Local disconnect hides private audience evidence without silently erasing retained historical bytes");
  console.log(JSON.stringify({ ok: true, suite: "social-audience-http", officialSyncRetained: true, sourceContentJoined: true, currentDatabaseAuthority: true, memberProviderWorkDenied: true, authTenantBoundary: true, disconnectHidesOldAccount: true, noSecretsReturned: true, syntheticOnly: true }));
} finally {
  fixture.close(); await app.close(); if (oldHistoryRoot === undefined) delete process.env.PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR; else process.env.PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR = oldHistoryRoot;
  await rm(root, { recursive: true, force: true });
}
