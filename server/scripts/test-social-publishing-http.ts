import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "phantomforce-social-http-"));
const secret = "social-http-secret-at-least-24-characters";
process.env.NODE_ENV = "development";
process.env.PHANTOMFORCE_AUTH_PROVIDER = "demo";
process.env.PHANTOMFORCE_ENABLE_DEMO_AUTH = "true";
process.env.PHANTOMFORCE_SKIP_SERVER_DOTENV = "true";
process.env.PHANTOMFORCE_SERVER_LISTEN = "false";
process.env.PHANTOMFORCE_SERVER_LOGGER = "false";
process.env.PHANTOMFORCE_CONTENT_PUBLICATION_DIR = root;
process.env.PHANTOMFORCE_CONTENT_ASSET_DIR = join(root, "assets");
process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = join(root, "connections");
process.env.PHANTOMFORCE_SOCIAL_EXECUTOR_URL = "http://127.0.0.1:8787";
process.env.PHANTOMFORCE_SOCIAL_EXECUTOR_SECRET = secret;
process.env.PHANTOMFORCE_SOCIAL_WEBHOOK_SECRET = secret;

const originalFetch = globalThis.fetch;
let executorCalls = 0;
let externalRequestAttempts = 0;
globalThis.fetch = async (input, init) => {
  externalRequestAttempts += 1;
  assert.equal(String(input), "http://127.0.0.1:8787/v1/social/publish");
  assert.equal(new Headers(init?.headers).get("x-idempotency-key"), "social-http-draft-1");
  executorCalls += 1;
  return new Response(JSON.stringify({
    accepted: true,
    results: [
      { channel: "instagram", accepted: true, provider: "meta", submission_id: "submit-ig-http-1", submitted_at: "2026-09-15T13:00:00.000Z" },
      { channel: "linkedin", accepted: true, provider: "linkedin", submission_id: "submit-li-http-1", submitted_at: "2026-09-15T13:00:00.000Z" },
    ],
  }), { status: 202, headers: { "content-type": "application/json" } });
};

const { app } = await import("../src/index.js");
const { closeSocialConnectionStore } = await import("../src/connectors/social-connection-store.js");
const { getNativeSocialPublishingStatus, prepareNativeSocialPublication, SocialDeliveryError } = await import("../src/connectors/social-native-publisher.js");
const { createContentPublication, approveContentPublication } = await import("../src/content/content-publication-store.js");
const { dispatchApprovedContentPublication } = await import("../src/content/social-publication-dispatcher.js");
closeSocialConnectionStore(); // Explicitly exercise paused custody, never absent credentials.
const { listAccessSessions, setAccessSessions } = await import("../src/access/session.js");
const priorSessions = listAccessSessions({ includeHidden: true });
setAccessSessions([...priorSessions, {
  id: "social-owner-a-member-b", label: "Owner A, member B", role: "client", canManageAccess: false,
  userId: "social-owner-a-member-b", orgId: "business-a", clientId: "business-a", orgRole: "owner", subscriptionActive: true,
  memberships: [{ orgId: "business-a", orgName: "A", role: "owner" }, { orgId: "business-b", orgName: "B", role: "member" }],
}]);
const { signSocialProviderEventForTest } = await import("../src/connectors/social-publishing-connector.js");
const readJson = <T>(response: { body: string }) => JSON.parse(response.body) as T;
const tenantId = "social-http-owner";

try {
  const login = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId: "admin-jordan" } });
  const token = readJson<{ token: string }>(login).token;
  const headers = { authorization: `Bearer ${token}` };

  const statusResponse = await app.inject({ method: "GET", url: `/api/connections/status?tenant_id=${tenantId}`, headers });
  assert.equal(statusResponse.statusCode, 200);
  const connection = readJson<{ social_publishing: { state: string; supportedChannels: string[]; secretsExposed: boolean; native: { state: string; publishReady: boolean; storedAuthorizationReady: boolean; accountName: string | null; reason: string } } }>(statusResponse).social_publishing;
  assert.equal(connection.state, "ready");
  assert.equal(connection.supportedChannels.includes("instagram"), true);
  assert.equal(connection.secretsExposed, false);
  assert.equal(connection.native.state, "unavailable");
  assert.equal(connection.native.publishReady, false);
  assert.equal(connection.native.storedAuthorizationReady, false);
  assert.equal(connection.native.accountName, null);
  assert.match(connection.native.reason, /custody.*review/u);
  const unknownFailure = new Error("synthetic unknown private failure");
  assert.throws(() => getNativeSocialPublishingStatus(tenantId, { get connection(): never { throw unknownFailure; } }), error => error === unknownFailure, "Unknown failures are not disguised as paused or absent custody");

  const createResponse = await app.inject({
    method: "POST",
    url: "/api/content-publications",
    headers,
    payload: {
      tenant_id: tenantId,
      idempotency_key: "social-http-draft-1",
      status: "approval_required",
      channels: ["instagram", "linkedin"],
      caption: "One campaign, adapted and verified everywhere.",
      post_type: "text",
      timezone: "America/Chicago",
    },
  });
  assert.equal(createResponse.statusCode, 201);
  const created = readJson<{ publication: { id: string } }>(createResponse).publication;

  const approveResponse = await app.inject({
    method: "POST",
    url: `/api/content-publications/${created.id}/approve`,
    headers,
    payload: { tenant_id: tenantId, approval_id: "approval-social-http-1" },
  });
  assert.equal(approveResponse.statusCode, 200);
  const approved = readJson<{
    publication: { status: string; externalSent: boolean; channelResults: Array<{ status: string; submissionReceiptId: string }> };
    provider_called: boolean;
    public_exposure_changed: boolean;
  }>(approveResponse);
  assert.equal(executorCalls, 1);
  assert.equal(approved.provider_called, true);
  assert.equal(approved.public_exposure_changed, false);
  assert.equal(approved.publication.status, "publishing");
  assert.equal(approved.publication.externalSent, false);
  assert.equal(approved.publication.channelResults.every((row) => row.status === "submitted" && row.submissionReceiptId), true);

  const duplicateApproval = await app.inject({ method: "POST", url: `/api/content-publications/${created.id}/approve`, headers, payload: { tenant_id: tenantId, approval_id: "duplicate-approval" } });
  assert.equal(duplicateApproval.statusCode, 409);
  assert.equal(executorCalls, 1, "repeated approval cannot dispatch again");
  const cancellation = await app.inject({ method: "DELETE", url: `/api/content-publications/${created.id}?tenant_id=${tenantId}`, headers });
  assert.equal(cancellation.statusCode, 409, "submitted delivery cannot be cancelled only locally");

  const otherCreate = await app.inject({ method: "POST", url: "/api/content-publications", headers, payload: { tenant_id: "business-b", idempotency_key: "other-business-post", channels: ["facebook"], caption: "B post", post_type: "text" } });
  assert.equal(otherCreate.statusCode, 201);
  const otherLogin = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId: "social-owner-a-member-b" } });
  assert.equal(otherLogin.statusCode, 200);
  const memberApproval = await app.inject({ method: "POST", url: `/api/content-publications/${otherCreate.json().publication.id}/approve`, headers: { authorization: `Bearer ${otherLogin.json().token}` }, payload: { tenant_id: "business-b", approval_id: "wrong-org-owner" } });
  assert.equal(memberApproval.statusCode, 403, memberApproval.body);
  const memberCancellation = await app.inject({ method: "DELETE", url: `/api/content-publications/${otherCreate.json().publication.id}?tenant_id=business-b`, headers: { authorization: `Bearer ${otherLogin.json().token}` } });
  assert.equal(memberCancellation.statusCode, 403, memberCancellation.body);
  assert.equal(executorCalls, 1, "ownership of A cannot authorize a post for B");

  const event = {
    eventId: "social-http-event-1",
    tenantId,
    publicationId: created.id,
    channel: "instagram" as const,
    eventType: "published" as const,
    occurredAt: "2026-09-15T13:01:00.000Z",
    sequence: 1,
    provider: "meta",
    submissionId: "submit-ig-http-1",
    platformPostId: "ig-platform-post-http-1",
    publicUrl: "https://instagram.example.test/p/http-1",
    errorCode: null,
    errorMessage: null,
  };
  const signature = signSocialProviderEventForTest(event, secret);
  const webhookResponse = await app.inject({
    method: "POST",
    url: "/api/social/provider/events",
    headers: { "x-phantomforce-social-signature": signature },
    payload: {
      event_id: event.eventId,
      tenant_id: event.tenantId,
      publication_id: event.publicationId,
      channel: event.channel,
      event_type: event.eventType,
      occurred_at: event.occurredAt,
      sequence: event.sequence,
      provider: event.provider,
      submission_id: event.submissionId,
      platform_post_id: event.platformPostId,
      public_url: event.publicUrl,
    },
  });
  assert.equal(webhookResponse.statusCode, 200);
  const applied = readJson<{ applied: boolean; public_exposure_changed: boolean }>(webhookResponse);
  assert.equal(applied.applied, true);
  assert.equal(applied.public_exposure_changed, true);

  const replay = await app.inject({
    method: "POST",
    url: "/api/social/provider/events",
    headers: { "x-phantomforce-social-signature": signature },
    payload: {
      event_id: event.eventId,
      tenant_id: event.tenantId,
      publication_id: event.publicationId,
      channel: event.channel,
      event_type: event.eventType,
      occurred_at: event.occurredAt,
      sequence: event.sequence,
      provider: event.provider,
      submission_id: event.submissionId,
      platform_post_id: event.platformPostId,
      public_url: event.publicUrl,
    },
  });
  assert.equal(readJson<{ applied: boolean; replayed: boolean }>(replay).applied, false);
  assert.equal(readJson<{ replayed: boolean }>(replay).replayed, true);

  const native = (await createContentPublication({ tenantId, actor: "fixture-manager", idempotencyKey: "paused-native-target", input: { status: "approval_required", channels: ["facebook"], caption: "Keep this exact approved native destination", postType: "text" } })).publication;
  await approveContentPublication({ tenantId, publicationId: native.id, actor: "fixture-manager", approvalId: "native-only-approval", approvedTargets: { facebook: "facebook_page:12345" } });
  await assert.rejects(prepareNativeSocialPublication(native), error => error instanceof SocialDeliveryError && error.code === "facebook_publishing_connection_required", "Native preparation remains blocked while its custody is unavailable");
  const attemptsBeforeNative = externalRequestAttempts;
  const nativeBlocked = await dispatchApprovedContentPublication({ tenantId, publicationId: native.id, actor: "fixture-manager" });
  assert.equal(nativeBlocked.ok, false);
  assert.equal(nativeBlocked.provider_called, false);
  assert.equal(nativeBlocked.publication.status, "blocked");
  assert.equal(nativeBlocked.publication.blockedReason, "publication_destination_changed");
  assert.equal(externalRequestAttempts, attemptsBeforeNative, "A paused approved native target never falls back to the unrelated executor");
  assert.equal(executorCalls, 1, "The independent previously approved executor delivery remains exactly once");

  console.log(JSON.stringify({
    ok: true,
    suite: "social-publishing-http",
    approvalBound: true,
    executorCalledOnce: true,
    platformReceiptRecorded: true,
    webhookReplaySafe: true,
    pausedNativeCustodyIsolated: true,
    nativeTargetNeverFallsBack: true,
  }, null, 2));
} finally {
  globalThis.fetch = originalFetch;
  setAccessSessions(priorSessions);
  await app.close();
  await rm(root, { recursive: true, force: true });
}
