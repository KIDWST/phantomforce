import { legacySocialFixture } from "./legacy-social-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "phantom-social-native-"));
process.env.PHANTOMFORCE_CONTENT_PUBLICATION_DIR = join(root, "publications");
process.env.PHANTOMFORCE_CONTENT_ASSET_DIR = join(root, "assets");
process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = join(root, "connections");
delete process.env.PHANTOMFORCE_SOCIAL_EXECUTOR_URL;
delete process.env.PHANTOMFORCE_SOCIAL_EXECUTOR_SECRET;
delete process.env.PHANTOMFORCE_SOCIAL_WEBHOOK_SECRET;

const fixture = await legacySocialFixture({ root });
const saveStoredSocialConnection = fixture.importLegacy;
const { getContentAssetStorageProvider } = await import("../src/phantom-ai/content-asset-storage.js");
const { createContentPublication, listContentPublications, cancelContentPublication } = await import("../src/content/content-publication-store.js");
const { approveAndDispatchContentPublication, dispatchDueSocialPublications, reconcileContentPublication } = await import("../src/content/social-publication-dispatcher.js");
const { getNativeSocialPublishingStatus } = await import("../src/connectors/social-native-publisher.js");
const originalFetch = globalThis.fetch;
const tenantId = "native-owner";
const token = "fixture-token-never-return-this";
let posts = 0;
let verify = true;
let disconnect = false;
let seenOriginal = false;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=", "base64");
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, "https://graph.facebook.com");
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
  assert.equal(url.searchParams.has("access_token"), false);
  if (init?.method === "POST") {
    posts++;
    if (disconnect) throw new Error("simulated disconnect after remote creation");
    if (url.pathname.endsWith("/photos")) {
      assert.ok(init.body instanceof FormData);
      const image = init.body.get("source") as Blob;
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
      assert.equal(init.body.get("message"), "First line\nSecond line");
      seenOriginal = true;
      return Response.json({ id: "333", post_id: "111_222" });
    }
    assert.ok(url.pathname.endsWith("/111/feed"));
    return Response.json({ id: "111_222" });
  }
  return verify ? Response.json({ id: "111_222", is_published: true, permalink_url: "https://www.facebook.com/111/posts/222" }) : Response.json({ error: { code: 190 } }, { status: 403 });
};

async function draft(key: string, extra: Record<string, unknown> = {}) {
  return (await createContentPublication({ tenantId, actor: "owner", idempotencyKey: key, input: { status: "approval_required", channels: ["facebook"], caption: "First line\nSecond line", postType: "text", ...extra } })).publication;
}
const approve = (id: string) => approveAndDispatchContentPublication({ tenantId, publicationId: id, approvalId: `approve:${id}`, actor: "manager" });
try {
  assert.equal(getNativeSocialPublishingStatus(tenantId).publishReady, false);
  const noConnection = await draft("not-connected");
  const blocked = await approve(noConnection.id);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.publication.status, "blocked");
  assert.equal(posts, 0);

  await saveStoredSocialConnection("facebook", { provider: "meta", pageId: "111", accountId: "111", pageName: "Authorized Page", accessToken: token, scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, tenantId);
  assert.equal(getNativeSocialPublishingStatus(tenantId).publishReady, true);
  assert.doesNotMatch(JSON.stringify(getNativeSocialPublishingStatus(tenantId)), new RegExp(token));

  const stored = await getContentAssetStorageProvider().putAsset({ ownerScope: tenantId, dataUrl: `data:image/png;base64,${png.toString("base64")}`, originalName: "original.png" });
  assert.ok(stored.ok);
  const image = await draft("native-image", { postType: "image", sourceAssetId: stored.asset.id });
  const imageResult = await approve(image.id);
  assert.equal(imageResult.publication.status, "published");
  assert.equal(imageResult.publication.channelResults[0].providerReceiptId, "111_222");
  assert.equal(imageResult.publication.channelResults[0].publicUrl, "https://www.facebook.com/111/posts/222");
  assert.equal(seenOriginal, true);
  assert.equal(posts, 1);
  await assert.rejects(approve(image.id));
  await assert.rejects(cancelContentPublication(tenantId, image.id));
  assert.equal(posts, 1);

  const stolen = (await createContentPublication({ tenantId: "other-business", actor: "owner", idempotencyKey: "cross-tenant-media", input: { channels: ["facebook"], caption: "Wrong owner", sourceAssetId: stored.asset.id } })).publication;
  const denied = await approveAndDispatchContentPublication({ tenantId: "other-business", publicationId: stolen.id, approvalId: "not-allowed-media", actor: "manager" });
  assert.equal(denied.ok, false);
  assert.equal(posts, 1);

  verify = false;
  const pending = await draft("readback-pending");
  const pendingResult = await approve(pending.id);
  assert.equal(pendingResult.publication.status, "publishing");
  assert.equal(pendingResult.publication.channelResults[0].status, "submitted");
  assert.equal(posts, 2);
  verify = true;
  assert.equal((await reconcileContentPublication(tenantId, pending.id)).status, "published");
  assert.equal(posts, 2, "reconciliation only reads; it cannot republish");

  disconnect = true;
  const uncertain = await draft("unknown-outcome");
  const uncertainResult = await approve(uncertain.id);
  assert.equal(uncertainResult.ok, false);
  assert.equal(uncertainResult.publication.blockedReason, "external_outcome_unknown");
  await assert.rejects(approve(uncertain.id));
  await dispatchDueSocialPublications();
  assert.equal(posts, 3, "an uncertain create must not be retried");
  disconnect = false;

  const future = await draft("future-schedule", { status: "scheduled", scheduledFor: new Date(Date.now() + 3_600_000).toISOString() });
  const scheduled = await approve(future.id);
  assert.equal(scheduled.publication.status, "scheduled");
  await dispatchDueSocialPublications();
  assert.equal(posts, 3, "future approval must never post early");
  await cancelContentPublication(tenantId, future.id);

  await saveStoredSocialConnection("facebook", { provider: "meta", pageId: "111", accountId: "111", accessToken: token, scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"], expiresAt: new Date(Date.now() + 300_000).toISOString() }, tenantId);
  const expiresEarly = await draft("authorization-expires-early", { status: "scheduled", scheduledFor: new Date(Date.now() + 3_600_000).toISOString() });
  const expiryResult = await approve(expiresEarly.id);
  assert.equal(expiryResult.ok, false);
  assert.equal(expiryResult.publication.blockedReason, "facebook_authorization_expires_before_schedule");
  assert.equal(posts, 3);
  await saveStoredSocialConnection("facebook", { provider: "meta", pageId: "111", accountId: "111", accessToken: token, scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, tenantId);

  const due = await draft("due-after-restart", { status: "scheduled", scheduledFor: new Date(Date.now() - 1_000).toISOString() });
  // Approve at an earlier clock value to model a durable scheduled approval.
  const { approveContentPublication } = await import("../src/content/content-publication-store.js");
  await approveContentPublication({ tenantId, publicationId: due.id, actor: "manager", approvalId: "scheduled-earlier", approvedTargets: { facebook: "facebook_page:111" }, now: new Date(Date.now() - 3_600_000).toISOString() });
  await draft("unapproved-due", { status: "scheduled", scheduledFor: new Date(Date.now() - 1_000).toISOString() });
  await Promise.all([dispatchDueSocialPublications(), dispatchDueSocialPublications()]);
  assert.equal(posts, 4, "concurrent due workers send exactly one approved post");
  await dispatchDueSocialPublications();
  assert.equal(posts, 4);
  assert.equal((await listContentPublications(tenantId)).find((row) => row.id === due.id)?.status, "published");
  const changed = await draft("destination-changed", { status: "scheduled", scheduledFor: new Date(Date.now() - 1_000).toISOString() });
  await approveContentPublication({ tenantId, publicationId: changed.id, actor: "manager", approvalId: "approved-page-a", approvedTargets: { facebook: "facebook_page:111" }, now: new Date(Date.now() - 3_600_000).toISOString() });
  await saveStoredSocialConnection("facebook", { provider: "meta", pageId: "444", accountId: "444", pageName: "Different Page", accessToken: token, scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"] }, tenantId);
  await dispatchDueSocialPublications();
  assert.equal(posts, 4, "a scheduled approval cannot silently move to another Page");
  assert.equal((await listContentPublications(tenantId)).find((row) => row.id === changed.id)?.blockedReason, "publication_destination_changed");
  console.log(JSON.stringify({ ok: true, suite: "social-native-publishing", originalBytes: true, tenantBoundary: true, readBackReceipt: true, unknownOutcomeNoRetry: true, scheduledDispatchOnce: true, unapprovedNeverPosted: true }));
} finally {
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
