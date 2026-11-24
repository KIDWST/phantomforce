import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = await mkdtemp(join(tmpdir(), "pf-social-audience-http-"));
Object.assign(process.env, { NODE_ENV: "development", PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true", PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false", PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "connections"), PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR: join(root, "history") });
const { saveStoredSocialConnection, disconnectStoredSocialConnection } = await import("../src/connectors/social-connection-store.js");
const { app } = await import("../src/index.js");
const { listAccessSessions, setAccessSessions } = await import("../src/access/session.js");
const prior = listAccessSessions({ includeHidden: true });
const tenantId = "audience-business-a";
setAccessSessions([...prior, { id: "audience-reader", label: "Reader A", role: "client", canManageAccess: false, userId: "audience-reader", orgId: tenantId, clientId: tenantId, orgRole: "member", subscriptionActive: true, memberships: [{ orgId: tenantId, orgName: "A", role: "member" }] }]);
saveStoredSocialConnection("youtube", { provider: "google", accountId: "channel-a", accountName: "Fixture authorized channel", accessToken: "fixture-private-token", scopes: ["https://www.googleapis.com/auth/youtube.readonly"] }, tenantId);
const originalFetch = globalThis.fetch;
let providerReads = 0;
globalThis.fetch = async (input, init) => {
  providerReads++;
  const url = new URL(String(input));
  assert.equal(url.origin, "https://www.googleapis.com");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-private-token");
  if (url.pathname.endsWith("/channels")) return Response.json({ items: [{ id: "channel-a", statistics: { subscriberCount: "25", videoCount: "2" }, contentDetails: { relatedPlaylists: { uploads: "uploads-a" } } }] });
  if (url.pathname.endsWith("/playlistItems")) return Response.json({ items: [{ contentDetails: { videoId: "video-a" } }] });
  if (url.pathname.endsWith("/videos")) return Response.json({ items: [{ id: "video-a", snippet: { title: "Actual content identity fixture", publishedAt: new Date(Date.now() - 86_400_000).toISOString() }, statistics: { viewCount: "100", likeCount: "0", commentCount: "4" } }] });
  throw new Error("Unexpected provider request");
};
try {
  const anonymous = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights" });
  assert.equal(anonymous.statusCode, 401);
  const login = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId: "audience-reader" } });
  assert.equal(login.statusCode, 200, login.body);
  const headers = { authorization: `Bearer ${login.json().token}` };
  const sync = await app.inject({ method: "POST", url: "/phantom-ai/ops/social-analytics/sync", headers, payload: { platform: "youtube", tenant_id: tenantId } });
  assert.equal(sync.statusCode, 200, sync.body);
  assert.equal(sync.json().history_saved, true, sync.body);
  const insight = await app.inject({ method: "GET", url: `/phantom-ai/ops/social-analytics/insights?tenant_id=${tenantId}`, headers });
  assert.equal(insight.statusCode, 200, insight.body);
  const account = insight.json().insights.accounts[0];
  assert.equal(account.accountId, "channel-a");
  assert.equal(account.topContent[0].contentId, "video-a");
  assert.equal(account.topContent[0].metrics.likes, 0);
  assert.equal(account.topContent[0].url, "https://www.youtube.com/watch?v=video-a");
  assert.doesNotMatch(insight.body, /fixture-private-token|accessToken|refreshToken/);
  assert.equal(providerReads, 3, "insights read retained evidence without extra provider calls");
  const forbidden = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/insights?tenant_id=audience-business-b", headers });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
  disconnectStoredSocialConnection("youtube", tenantId);
  const disconnected = await app.inject({ method: "GET", url: `/phantom-ai/ops/social-analytics/insights?tenant_id=${tenantId}`, headers });
  assert.equal(disconnected.statusCode, 200);
  assert.deepEqual(disconnected.json().insights.accounts, []);
  assert.equal(providerReads, 3);
  console.log(JSON.stringify({ ok: true, suite: "social-audience-http", officialSyncRetained: true, sourceContentJoined: true, authTenantBoundary: true, disconnectHidesOldAccount: true, noSecretsReturned: true }));
} finally {
  globalThis.fetch = originalFetch;
  setAccessSessions(prior);
  await app.close();
  await rm(root, { recursive: true, force: true });
}
