import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";
import { closeOperationsInboxRetentionSweep, createOperationsInboxItem, getOperationsInbox, operationsInboxDocumentPath, purgeOperationsInboxSource, sweepOperationsInboxRetention,
  syncOperationsInbox, YOUTUBE_INBOX_CACHE_MAX_AGE_MS, type OperationsInboxProjector } from "../src/business-workspaces/operations-inbox.js";
import { defaultOperationsInboxSources, projectVerifiedOperationsEmailReplies } from "../src/business-workspaces/operations-inbox-sources.js";
import { legacySocialFixture } from "./legacy-social-fixture.js";

const root = await mkdtemp(join(tmpdir(), "pf-operations-inbox-"));
const socialFixture = await legacySocialFixture({ root: join(root, "encrypted-social-fixture") });
const tenantA = "client-chicagoshots", tenantB = "hot-flash-docs";
const member = (tenantId: string, role: string) => ({ orgId: tenantId, orgName: tenantId, role });
const owner: AccessSession = { id: "paid-owner", userId: "inbox-owner", role: "client", canManageAccess: false, subscriptionActive: true,
  orgId: tenantA, orgRole: "owner", memberships: [member(tenantA, "owner"), member(tenantB, "owner")] };
const viewer: AccessSession = { id: "paid-viewer", role: "client", canManageAccess: false, subscriptionActive: true,
  orgId: tenantA, orgRole: "member", memberships: [member(tenantA, "member")] };
const freeOwner: AccessSession = { ...owner, id: "free-owner", subscriptionActive: false };
let sourceDown = false, sourceVersion = 1, loads = 0;
const source = { id: "website", label: "Website inquiries", available: true, connectionState: "connected", analyticsState: "not_applicable" as const,
  inboxState: "ready" as const, detail: "Fixture website source" };
const projector: OperationsInboxProjector = { source, load: async tenantId => {
  loads += 1; if (sourceDown) throw new Error("provider payload and secret must never appear in a response");
  return tenantId === tenantA ? [{ sourceId: "inquiry-123", kind: "inquiry", title: "Saved website inquiry", body: `Source body ${sourceVersion}`,
    author: "Fixture visitor", occurredAt: "2026-11-20T12:00:00.000Z", url: "https://chicagoshots.com/?token=must-not-persist" }] : [];
} };
const app = Fastify();
registerOperationsInboxRoutes(app, { root, projectors: [projector], sources: [
  { id: "facebook", label: "Facebook", available: false, connectionState: "connected", analyticsState: "connected", inboxState: "adapter_required", detail: "Analytics authorization does not authorize inbox ingestion." },
], authorize(request, reply) {
  const role = request.headers["x-test-role"];
  if (role === "owner") return owner;
  if (role === "viewer") return viewer;
  if (role === "free-owner") return freeOwner;
  reply.code(401).send({ ok: false, error: "Fixture authentication required" }); return undefined;
} });
await app.ready();
const url = "/api/business-workspaces/inbox";
function inject(method: "GET" | "POST" | "PATCH", suffix = "", payload?: unknown, tenant = tenantA, role = "owner") {
  return app.inject({ method, url: url + suffix, headers: { "x-test-role": role, "x-phantomforce-business": tenant }, ...(payload === undefined ? {} : { payload }) });
}
try {
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 401);
  const initial = await inject("GET"); assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().items.length, 1); assert.equal(initial.json().items[0].origin, "source");
  assert.equal(initial.json().items[0].url, "https://chicagoshots.com/");
  assert.equal(initial.json().sources.find((row: { id: string }) => row.id === "facebook").inboxState, "adapter_required");
  await assert.rejects(() => stat(operationsInboxDocumentPath(tenantA, root)), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  assert.equal((await inject("GET", "", undefined, tenantB)).json().items.length, 0);
  assert.equal((await inject("GET", "", undefined, tenantB, "viewer")).statusCode, 403);
  assert.equal((await inject("GET", "?tenant_id=" + tenantB)).statusCode, 403);
  assert.equal((await inject("POST", "/items", { title: "Forbidden", tenant_id: tenantB })).statusCode, 403);
  assert.equal((await inject("POST", "/items", { title: "Forbidden" }, tenantA, "viewer")).statusCode, 403);
  assert.equal((await inject("POST", "/items", { title: "Forbidden" }, tenantA, "free-owner")).statusCode, 403);
  assert.equal((await inject("GET", "", undefined, tenantA, "viewer")).json().canManage, false);

  const manual = { title: "Owner concern", body: "Recorded manually", kind: "concern", idempotencyKey: "same-retry-key" };
  const created = await inject("POST", "/items", manual); assert.equal(created.statusCode, 201);
  const manualItem = created.json().item; assert.equal(manualItem.origin, "manual"); assert.equal(manualItem.source, "manual");
  assert.equal(manualItem.readOnlySource, false); assert.equal(manualItem.tenantId, tenantA);
  const retry = await inject("POST", "/items", manual); assert.equal(retry.statusCode, 200); assert.equal(retry.json().item.id, manualItem.id);
  assert.equal((await inject("POST", "/items", { ...manual, title: "Different entry with reused retry key" })).statusCode, 409);
  const otherTenant = await inject("POST", "/items", manual, tenantB); assert.equal(otherTenant.statusCode, 201);
  assert.notEqual(otherTenant.json().item.id, manualItem.id);
  assert.equal((await inject("POST", "/items", { title: "Fake Facebook comment", source: "facebook" })).statusCode, 400);
  assert.equal((await inject("POST", "/items", { title: "Cannot extend provider retention", expiresAt: "2099-01-01T00:00:00.000Z" })).statusCode, 400);
  assert.equal((await inject("POST", "/items", { title: "Invalid category", categoryId: "missing" })).statusCode, 400);
  assert.equal((await inject("PATCH", "/items/" + manualItem.id, { expectedVersion: 1, status: "resolved" }, tenantB)).statusCode, 404);

  const categoryResponse = await inject("POST", "/categories", { name: "Sponsor questions" }); assert.equal(categoryResponse.statusCode, 201);
  const category = categoryResponse.json().category;
  assert.equal((await inject("POST", "/categories", { name: "SPONSOR QUESTIONS" })).statusCode, 409);
  assert.equal((await inject("PATCH", "/categories/" + category.id, { name: "Sponsor interest", expectedVersion: 1 }, tenantB)).statusCode, 404);
  assert.equal((await inject("PATCH", "/categories/" + category.id, { name: "Sponsor interest", expectedVersion: 1 })).statusCode, 200);
  assert.equal((await inject("PATCH", "/categories/" + category.id, { name: "Lost update", expectedVersion: 1 })).statusCode, 409);
  assert.equal((await inject("POST", "/categories", { name: "<script>" })).statusCode, 400);

  const projected = initial.json().items[0];
  const triage = await inject("PATCH", "/items/" + projected.id, { expectedVersion: projected.version, status: "open", priority: "high", categoryId: category.id, notes: "Follow up" });
  assert.equal(triage.statusCode, 200); assert.equal(triage.json().item.body, "Source body 1"); assert.equal(triage.json().item.version, 2);
  assert.equal((await inject("PATCH", "/items/" + projected.id, { expectedVersion: 1, status: "resolved" })).statusCode, 409);
  assert.equal((await inject("PATCH", "/items/" + projected.id, { expectedVersion: 2, body: "Rewrite the original" })).statusCode, 400);
  assert.equal((await inject("PATCH", "/items/" + projected.id, { expectedVersion: 2, expiresAt: "2099-01-01T00:00:00.000Z" })).statusCode, 400);
  assert.equal((await inject("PATCH", "/items/" + projected.id, { status: "resolved" })).statusCode, 400);
  sourceVersion = 2;
  const newSource = (await inject("GET")).json().items.find((row: { id: string }) => row.id === projected.id);
  assert.equal(newSource.body, "Source body 2"); assert.equal(newSource.notes, "Follow up"); assert.equal(newSource.categoryId, category.id);
  assert.equal(newSource.version, 3);
  assert.equal((await inject("PATCH", "/items/" + projected.id, { expectedVersion: 2, status: "resolved" })).statusCode, 409);
  assert.equal((await inject("POST", "/sync", {})).statusCode, 200);
  sourceDown = true;
  const failed = (await inject("GET")).json();
  assert.equal(failed.items.find((row: { id: string }) => row.id === projected.id).body, "Source body 2");
  assert.equal(failed.sources.find((row: { id: string }) => row.id === "website").inboxState, "error");
  assert.ok(!JSON.stringify(failed).includes("secret must never"));
  assert.equal((await inject("POST", "/sync", {})).statusCode, 200);
  const restored = await getOperationsInbox(tenantA, { root }); assert.equal(restored.items.find(row => row.id === projected.id)?.status, "open");
  assert.ok(restored.items.some(row => row.id === manualItem.id));
  const concurrency = await Promise.all(Array.from({ length: 16 }, (_, index) => inject("POST", "/items", { title: "Concurrent " + index, idempotencyKey: "concurrent-key-" + index })));
  assert.ok(concurrency.every(response => response.statusCode === 201));
  const after = (await inject("GET")).json(); assert.equal(after.items.length, 18); assert.equal(after.summary.highPriority, 1);
  assert.equal(after.categories.filter((row: { id: string }) => row.id === category.id).length, 1);
  assert.equal((await inject("GET", "", undefined, tenantB)).json().items.length, 1);

  const fixtureReceipt = { tenantId: tenantA, actions: [{ tenantId: tenantA, type: "email.send", payload: { subject: "Fixture follow-up" }, receipt: {
    outcome: "verified_complete", providerReceipt: { provider: "gmail", messageId: "sent-123", events: [
      { eventId: "delivery", eventType: "delivered", occurredAt: "2026-11-20T11:00:00.000Z", replyPreview: null },
      { eventId: "reply-123", eventType: "replied", occurredAt: "2026-11-20T12:00:00.000Z", replyPreview: "Verified reply preview" },
    ] },
  } }] };
  const receipts = projectVerifiedOperationsEmailReplies(tenantA, fixtureReceipt as any);
  assert.equal(receipts.length, 1); assert.equal(receipts[0].sourceId, "gmail:sent-123:reply-123");
  assert.equal(receipts[0].body, "Verified reply preview");
  assert.throws(() => projectVerifiedOperationsEmailReplies(tenantB, fixtureReceipt as any), /scope/);

  const guardRoot = join(root, "connection-revision-guard"), youtubeSource = { ...source, id: "youtube-comments", label: "YouTube comments" };
  const youtubeItem = { sourceId: "youtube:channel-1:comment-1", kind: "comment" as const, title: "Fixture YouTube comment", body: "Selected account's comment", author: "Fixture author",
    occurredAt: "2026-11-20T12:00:00.000Z", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=Ugx_valid.Comment-123&token=never-retain" };
  let bindingChecks = 0, externalCalls = 0;
  const guarded = { root: guardRoot, sources: [youtubeSource], syncSources: async () => {
    externalCalls += 1;
    return [{ source: youtubeSource, items: [youtubeItem], failed: false, isCurrent: () => ++bindingChecks < 2 }];
  } };
  assert.equal((await getOperationsInbox(tenantA, guarded)).items.length, 0); assert.equal(externalCalls, 0);
  await assert.rejects(() => syncOperationsInbox(tenantA, guarded), /account changed/);
  await assert.rejects(() => stat(operationsInboxDocumentPath(tenantA, guardRoot)), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  const savedYoutube = await syncOperationsInbox(tenantA, { ...guarded, syncSources: async () => [{ source: youtubeSource, items: [youtubeItem], failed: false, isCurrent: () => true }] });
  assert.equal(savedYoutube.items.length, 1);
  assert.equal(savedYoutube.items[0].url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=Ugx_valid.Comment-123");
  const failedYoutube = await syncOperationsInbox(tenantA, { ...guarded, syncSources: async () => [{ source: { ...youtubeSource, inboxState: "error" as const }, items: [], failed: true }] });
  assert.equal(failedYoutube.items.length, 1);
  const invalidProjection = await getOperationsInbox(tenantA, { root: guardRoot, projectors: [{ source: youtubeSource, load: async () => [{ ...youtubeItem, occurredAt: "not a timestamp" }] }] });
  assert.equal(invalidProjection.items.length, 1); assert.equal(invalidProjection.sources[0].inboxState, "error");

  const retentionRoot = join(root, "retention"), day = 86400000;
  const started = Date.parse("2026-11-01T00:00:00.000Z"); let retentionTime = started;
  const retained = { root: retentionRoot, now: () => retentionTime, syncSources: async () => [{ source: youtubeSource,
    items: [{ ...youtubeItem, occurredAt: "2026-01-01T00:00:00.000Z" }], failed: false, isCurrent: () => true }] };
  const firstObserved = await syncOperationsInbox(tenantA, retained);
  assert.equal(firstObserved.items[0].lastObservedAt, new Date(started).toISOString());
  assert.equal(firstObserved.items[0].expiresAt, new Date(started + YOUTUBE_INBOX_CACHE_MAX_AGE_MS).toISOString());
  await syncOperationsInbox(tenantB, retained);
  await createOperationsInboxItem(tenantA, { title: "Keep the owner's own note", body: "Manual notes are not provider cache" }, { root: retentionRoot });
  retentionTime = started + 29 * day;
  await syncOperationsInbox(tenantA, retained);
  retentionTime = started + 31 * day;
  assert.equal((await getOperationsInbox(tenantA, { root: retentionRoot, now: () => retentionTime })).items.length, 2);
  const expiredPath = operationsInboxDocumentPath(tenantB, retentionRoot), beforeExpiredGet = await readFile(expiredPath, "utf8");
  assert.equal((await getOperationsInbox(tenantB, { root: retentionRoot, now: () => retentionTime })).items.length, 0);
  assert.equal(await readFile(expiredPath, "utf8"), beforeExpiredGet); // GET hides expired content but never mutates it.
  const corruptRetentionPath = operationsInboxDocumentPath("gridiron-queens", retentionRoot);
  await writeFile(corruptRetentionPath, "{preserve this corrupt evidence");
  const foreignPath = join(retentionRoot, "foreign-data.json"); await writeFile(foreignPath, "unrelated file");
  const wrongHashPath = join(retentionRoot, "0".repeat(64) + ".json"), wrongHashDocument = await readFile(operationsInboxDocumentPath(tenantA, retentionRoot), "utf8");
  await writeFile(wrongHashPath, wrongHashDocument);
  const boundedSweep = await sweepOperationsInboxRetention({ root: retentionRoot, now: () => retentionTime, limit: 1 });
  assert.equal(boundedSweep.scanned, 1); assert.equal(boundedSweep.truncated, true);
  const fullSweep = await sweepOperationsInboxRetention({ root: retentionRoot, now: () => retentionTime, limit: 100 });
  assert.equal(boundedSweep.purged + fullSweep.purged, 1);
  assert.equal(JSON.parse(await readFile(expiredPath, "utf8")).items.length, 0);
  assert.equal(await readFile(corruptRetentionPath, "utf8"), "{preserve this corrupt evidence");
  assert.equal(await readFile(foreignPath, "utf8"), "unrelated file");
  assert.equal(await readFile(wrongHashPath, "utf8"), wrongHashDocument);
  assert.equal((await getOperationsInbox(tenantA, { root: retentionRoot, now: () => retentionTime, suppressSources: ["youtube-comments"] })).items.length, 1);
  retentionTime = started + 62 * day;
  const expirySync = await syncOperationsInbox(tenantA, { ...retained, syncSources: async () => [{ source: youtubeSource, items: [], failed: true }] });
  assert.equal(expirySync.items.length, 1); assert.equal(expirySync.items[0].source, "manual");
  await syncOperationsInbox(tenantA, retained);
  await syncOperationsInbox(tenantB, retained);
  assert.equal((await purgeOperationsInboxSource(tenantA, "youtube-comments", { root: retentionRoot, now: () => retentionTime })).removed, 1);
  const postDisconnect = await getOperationsInbox(tenantA, { root: retentionRoot, now: () => retentionTime });
  assert.equal(postDisconnect.items.length, 1); assert.equal(postDisconnect.items[0].source, "manual");
  assert.equal((await getOperationsInbox(tenantB, { root: retentionRoot, now: () => retentionTime })).items.length, 1);
  await assert.rejects(() => purgeOperationsInboxSource(tenantA, "manual", { root: retentionRoot }), /fields/);

  // A small sweep budget must eventually visit later documents, not repeatedly restart at the first batch.
  const fairRoot = join(root, "fair-retention-sweep"), fairTenants = Array.from({ length: 7 }, (_, index) => "fair-workspace-" + index);
  for (const tenant of fairTenants) await syncOperationsInbox(tenant, { ...retained, root: fairRoot, now: () => started });
  const fairCorruptPath = operationsInboxDocumentPath("fair-corrupt", fairRoot); await writeFile(fairCorruptPath, "{preserve corrupt later document");
  await writeFile(join(fairRoot, "unrelated.txt"), "preserve unrelated entry");
  const fairOptions = { root: fairRoot, now: () => started + 31 * day, limit: 2 };
  let batch = await sweepOperationsInboxRetention(fairOptions), totalPurged = batch.purged, batches = 1, totalSkipped = batch.skipped;
  assert.ok(batch.nextCursor); assert.ok(batch.visited <= 2);
  await assert.rejects(() => sweepOperationsInboxRetention({ ...fairOptions, root: join(root, "different-inbox-root"), cursor: batch.nextCursor }), /cursor/);
  await assert.rejects(() => sweepOperationsInboxRetention({ ...fairOptions, cursor: "../../outside" }), /cursor/);
  const firstCursor = batch.nextCursor;
  while (batch.nextCursor && batches < 20) {
    batch = await sweepOperationsInboxRetention({ ...fairOptions, cursor: batch.nextCursor });
    assert.ok(batch.visited <= 2); totalPurged += batch.purged; totalSkipped += batch.skipped; batches += 1;
  }
  assert.ok(batches >= 4); assert.equal(batch.nextCursor, null); assert.equal(totalPurged, fairTenants.length); assert.equal(totalSkipped, 1);
  for (const tenant of fairTenants) assert.equal(JSON.parse(await readFile(operationsInboxDocumentPath(tenant, fairRoot), "utf8")).items.length, 0);
  assert.equal(await readFile(fairCorruptPath, "utf8"), "{preserve corrupt later document");
  await assert.rejects(() => sweepOperationsInboxRetention({ ...fairOptions, cursor: firstCursor }), /cursor/);
  await syncOperationsInbox("fair-new-workspace", { ...retained, root: fairRoot, now: () => started });
  let freshCyclePurged = 0;
  // Omitting the explicit token also resumes the root's active stream, as the existing hourly worker did.
  for (let index = 0; index < 20; index += 1) {
    const next = await sweepOperationsInboxRetention(fairOptions); freshCyclePurged += next.purged;
    if (!next.nextCursor) break;
  }
  assert.equal(freshCyclePurged, 1);
  const partialCycle = await sweepOperationsInboxRetention({ ...fairOptions, limit: 1 }); assert.ok(partialCycle.nextCursor);
  await closeOperationsInboxRetentionSweep(fairRoot);
  await assert.rejects(() => sweepOperationsInboxRetention({ ...fairOptions, cursor: partialCycle.nextCursor }), /cursor/);

  const socialDirBefore = process.env.PHANTOMFORCE_SOCIAL_DATA_DIR, flagBefore = process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED, fetchBefore = globalThis.fetch;
  try {
    process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = join(root, "isolated-social-grants"); delete process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED;
    const channelId = "UC" + "A".repeat(22);
    await socialFixture.importLegacy("youtube", { provider: "google", accountId: channelId, accessToken: "isolated-inbox-test-grant-no-live-service",
      expiresAt: "2099-01-01T00:00:00.000Z", scopes: ["https://www.googleapis.com/auth/youtube.readonly"] }, tenantA);
    let providerCalls = 0; globalThis.fetch = (async () => { providerCalls += 1; throw new Error("Unexpected external call"); }) as typeof fetch;
    const gated = defaultOperationsInboxSources(tenantA), gate = gated.sources!.find(row => row.id === "youtube-comments")!;
    assert.equal(gate.available, false); assert.equal(gate.inboxState, "not_configured"); assert.ok(gate.detail.includes("activation"));
    assert.equal((await gated.syncSources!(tenantA))[0].failed, true); assert.equal(providerCalls, 0);
    assert.equal(gated.sources!.filter(row => row.id === "youtube" || row.id === "youtube-comments").length, 1);
    process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED = "true";
    const enabled = defaultOperationsInboxSources(tenantA);
    assert.equal(enabled.sourceItemVisible!({ ...savedYoutube.items[0], sourceId: `youtube:${channelId}:comment-123` }), true);
    assert.equal(enabled.sourceItemVisible!({ ...savedYoutube.items[0], sourceId: "youtube:a-previous-account:comment-123" }), false);
    assert.ok(!JSON.stringify(enabled.sources).includes("isolated-inbox-test-grant"));
  } finally {
    globalThis.fetch = fetchBefore;
    if (socialDirBefore === undefined) delete process.env.PHANTOMFORCE_SOCIAL_DATA_DIR; else process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = socialDirBefore;
    if (flagBefore === undefined) delete process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED; else process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED = flagBefore;
  }

  const path = operationsInboxDocumentPath(tenantA, root), original = await readFile(path, "utf8");
  const corrupt = JSON.parse(original); corrupt.items[0].tenantId = tenantB; await writeFile(path, JSON.stringify(corrupt));
  assert.equal((await inject("GET")).statusCode, 503); assert.equal((await inject("POST", "/items", { title: "Must preserve corrupt evidence" })).statusCode, 503);
  assert.equal(await readFile(path, "utf8"), JSON.stringify(corrupt));
  await writeFile(path, "{broken json"); assert.equal((await inject("GET")).statusCode, 503);
  assert.equal(await readFile(path, "utf8"), "{broken json");
  assert.ok(loads > 0);
  console.log("Operations inbox: tenant/role isolation, truthful sources, read-only GET, retries, categories, triage, source failures, concurrent writes, verified replies, explicit sync, reconnect-race guard, safe links, observed-data retention/renewal/purge, bounded fair cursor sweeps, disconnect cleanup, and corrupt storage passed.");
} finally { await app.close(); socialFixture.close(); }
