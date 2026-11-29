import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureRoot = mkdtempSync(join(tmpdir(), "pf-youtube-revoke-"));
process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = fixtureRoot;
const store = await import("../src/connectors/social-connection-store.js");
const { revokeYouTubeAuthorization: requestRevocation, isYouTubeRevocationBindingCurrent } = await import("../src/connectors/youtube-authorization-revocation.js");
const revokeYouTubeAuthorization = (tenantId: string, options: Parameters<typeof requestRevocation>[1] = {}) => requestRevocation(tenantId, { revokeGoogleGrant: true, ...options });
const tenant = "client-chicagoshots", other = "hot-flash-docs", channel = "UC" + "A".repeat(22);
const access = "synthetic-revocation-access-NEVER-RETURN", refresh = "synthetic-revocation-refresh-NEVER-RETURN";
let checks = 0, calls = 0;
const check = (condition: unknown, description: string) => { assert.ok(condition, description); checks += 1; };
const connect = (extra: Record<string, any> = {}, workspace = tenant) => store.saveStoredSocialConnection("youtube", {
  provider: "YouTube Data API", accountId: channel, accessToken: access, refreshToken: refresh,
  expiresAt: new Date(Date.now() - 1000).toISOString(), scopes: ["https://www.googleapis.com/auth/youtube.readonly"], ...extra,
}, workspace);
const never = (async () => { throw new Error("Unmocked network forbidden."); }) as typeof fetch;
const originalFetch = globalThis.fetch; globalThis.fetch = never;
const success = (async (input, init) => {
  calls += 1; assert.equal(String(input), "https://oauth2.googleapis.com/revoke");
  assert.equal(init?.method, "POST"); assert.equal(init?.redirect, "error"); assert.ok(init?.signal);
  assert.equal(new Headers(init?.headers).get("Content-Type"), "application/x-www-form-urlencoded");
  assert.equal(new Headers(init?.headers).get("Authorization"), null);
  assert.equal(new URLSearchParams(String(init?.body)).get("token"), refresh);
  return new Response("", { status: 200 });
}) as typeof fetch;
function noSecrets(result: unknown) { const encoded = JSON.stringify(result); check(!encoded.includes(access) && !encoded.includes(refresh) && !encoded.includes("private-provider-message"), "No token or provider error text is returned."); }
try {
  const missing = await revokeYouTubeAuthorization(tenant, { fetcher: never });
  check(missing.state === "not_connected" && !missing.providerRevoked && !missing.binding, "Missing authorization makes no provider call.");
  connect({}, "phantomforce-owner");
  check((await revokeYouTubeAuthorization("", { fetcher: never })).state === "not_connected", "An empty workspace cannot revoke a legacy default account.");
  check((await revokeYouTubeAuthorization(other, { fetcher: never })).state === "not_connected", "A different tenant's credential is never reused.");
  connect();
  const unconfirmed = await requestRevocation(tenant, { fetcher: never });
  check(unconfirmed.state === "confirmation_required" && !unconfirmed.providerRevoked && calls === 0, "Generic disconnect requests cannot revoke a broader Google project grant without explicit confirmation.");
  const before = readFileSync(join(fixtureRoot, "social-connections.json"), "utf8");
  const done = await revokeYouTubeAuthorization(tenant, { fetcher: success });
  check(done.providerRevoked && done.state === "revoked" && done.connectionCurrent && done.revokesProjectAuthorization, "200 confirms the broader project-grant revocation, including expired stored access tokens.");
  check(done.binding && isYouTubeRevocationBindingCurrent(done.binding), "The result retains a credential-free revision guard for the disconnect route.");
  check(readFileSync(join(fixtureRoot, "social-connections.json"), "utf8") === before, "Helper neither disconnects nor rewrites any local grant.");
  noSecrets(done);
  const stale = await revokeYouTubeAuthorization(tenant, { expectedRevision: "old", fetcher: never });
  check(stale.state === "connection_changed", "Stale expected revision blocks revocation before network I/O.");
  for (const code of [400, 401, 500]) {
    const error = await revokeYouTubeAuthorization(tenant, { fetcher: (async () => new Response(`${refresh} private-provider-message`, { status: code })) as typeof fetch });
    check(!error.providerRevoked && error.state === "revoke_unconfirmed", `HTTP${code} never claims successful revocation.`); noSecrets(error);
  }
  const exception = await revokeYouTubeAuthorization(tenant, { fetcher: (async () => { throw new Error(`${access} private-provider-message`); }) as typeof fetch });
  check(exception.state === "revoke_unconfirmed", "Provider exceptions are sanitized."); noSecrets(exception);
  const start = Date.now();
  const timeout = await revokeYouTubeAuthorization(tenant, { timeoutMs: 15, fetcher: (() => new Promise(() => {})) as typeof fetch });
  check(timeout.state === "revoke_unconfirmed" && Date.now() - start < 500, "An unresponsive provider cannot hang an explicit disconnect.");
  noSecrets(timeout);
  connect({ refreshToken: undefined });
  const accessFallback = await revokeYouTubeAuthorization(tenant, { fetcher: (async (_input, init) => {
    assert.equal(new URLSearchParams(String(init?.body)).get("token"), access); return new Response("", { status: 200 });
  }) as typeof fetch });
  check(accessFallback.providerRevoked, "An access token can be revoked when no refresh token is stored.");
  for (const action of ["replace", "pending", "other-tenant"] as const) {
    connect();
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const revoking = revokeYouTubeAuthorization(tenant, { fetcher: (async () => { entered(); await held; return new Response("", { status: 200 }); }) as typeof fetch });
    await waiting;
    if (action === "replace") connect();
    else if (action === "pending") store.savePendingSocialOAuthState("fixture-revoke-pending", "youtube", { workspaceKey: tenant });
    else connect({}, other);
    release(); const result = await revoking;
    check(result.providerRevoked && (action === "other-tenant" ? result.connectionCurrent : result.state === "connection_changed" && !result.connectionCurrent), `${action} never authorizes removing a different current local revision.`);
    noSecrets(result);
  }
  connect();
  const pendingRevision = store.getStoredSocialConnection("youtube", tenant)!.updatedAt;
  store.savePendingSocialOAuthState("fixture-revoke-blocked", "youtube", { workspaceKey: tenant });
  const pending = await revokeYouTubeAuthorization(tenant, { fetcher: never });
  check(pending.state === "connection_changed" && !pending.binding, "A pending reconnect is rejected before provider revocation.");
  check(store.getStoredSocialConnection("youtube", tenant)?.updatedAt === pendingRevision, "Rejected revocation preserves the current grant.");
  check(calls === 1, "Only the explicitly provided successful fixture used the shared request counter.");
  console.log(`YouTube authorization revocation: ${checks} assertions passed; isolated storage and fake HTTPS responses only.`);
} finally { globalThis.fetch = originalFetch; }
