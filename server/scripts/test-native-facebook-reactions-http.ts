/** Browser clients -> real HTTP routes -> encrypted Meta custody -> synthetic
 * fixed provider. No actual account, credential, or provider request is used. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";
import { registerNativeFacebookPagesRoutes } from "../src/business-workspaces/native-facebook-pages-routes.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { createNativeFacebookWorkspaceProjections } from "../src/business-workspaces/native-facebook-workspace-projections.js";
const moduleFrom = async (name: string) => import("data:text/javascript;base64," + Buffer.from(await readFile(new URL("../../app/js/" + name, import.meta.url), "utf8")).toString("base64"));
const { createFacebookPagesClient, facebookPostReactionCandidateId } = await moduleFrom("facebook-pages-client.js");
const { createAnalyticsSourceClient } = await moduleFrom("analytics-source-client.js");
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (a: unknown, b: unknown, message = "") => { assert.deepEqual(a, b, message); checks++; };
const root = await mkdtemp(join(tmpdir(), "pf-facebook-reactions-http-")), privateRoot = join(root, "private"), genericRoot = join(root, "analytics"), f = nativeFacebookPagesFixture(privateRoot);
let role: "owner" | "member" = "owner", currentTenant = f.actor.tenantId, hold = false, prepared = false, release: (() => void) | undefined;
const fresh = (): AccessSession => ({ id: "db:" + f.actor.sessionId, authSessionId: f.actor.sessionId, userId: f.actor.actorId, label: "Fixture", role: "client", canManageAccess: false,
  memberships: [{ orgId: f.actor.tenantId, orgName: "Fixture", role }] });
const projections = createNativeFacebookWorkspaceProjections({ service: () => f.service, loadCurrentSession: async () => fresh(), now: () => f.now });
const app = Fastify();
registerNativeFacebookPagesRoutes(app, { service: f.service, authorize: () => fresh() });
registerAnalyticsSourceRoutes(app, { root: genericRoot, authorize: () => fresh(), canWrite: () => true, now: () => f.now,
  loadCurrentSession: async () => { if (hold && prepared && !release) await new Promise<void>(resolve => { release = resolve; }); return fresh(); },
  additionalAdaptersFactory: actor => projections.analyticsAdaptersFactory(actor).map(adapter => ({ ...adapter, async prepareView() {
    const fence = await adapter.prepareView!(); if (adapter.id === "native-facebook-post-cache") prepared = true; return fence;
  } })) });
await app.ready();
const fetcher = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const response = await app.inject({ method: init.method as "GET" | "POST" | "PATCH", url, headers: { ...init.headers, origin: "https://app.phantomforce.online" }, ...(init.body ? { payload: init.body } : {}) });
  return new Response(response.body, { status: response.statusCode, headers: response.headers as Record<string, string> });
};
const options = { tenantId: f.actor.tenantId, getTenant: () => currentTenant, getToken: () => "synthetic-login", getSessionId: () => f.actor.sessionId, fetcher, eventTarget: new EventTarget() };
const client = createFacebookPagesClient(options), analytics = createAnalyticsSourceClient(options);
const endpoint = "/api/business-workspaces/analytics/sources", headers = { "x-phantomforce-business": f.actor.tenantId };
const heldRead = async () => { prepared = false; release = undefined; hold = true; const pending = app.inject({ method: "GET", url: endpoint, headers });
  for (let index = 0; index < 100 && !release; index++) await new Promise(resolve => setTimeout(resolve, 5)); check(Boolean(release), "Actual encrypted reaction batch is fenced before the held final DB role check"); return { pending }; };
const releaseRead = () => { hold = false; release?.(); };
try {
  await f.configure(); let record = (await f.connect()).record;
  f.reactionPostCount = 3; f.reactionTotal = 0; f.reactionLikes = 5;
  let before = f.calls, saved = await client.postReactions(record);
  equal(saved.posts, []); equal(saved.coverage.state, "not_synced"); equal(f.calls, before, "Initial saved GET never fetches a provider");
  const result = await client.syncPostReactions(record);
  check(result.coverage.bounded && !result.coverage.completePageHistory && result.coverage.state === "partial", "Explicit fixed transport returns only bounded per-post coverage");
  saved = await client.postReactions(record); equal(saved.posts.length, 3); const first = saved.posts[0];
  equal(first.totalReactions.value, 0, "Measured zero survives encrypted service, HTTP, and browser DTO"); equal(first.likesIncludingCare.value, 5, "LIKE can exceed an independently observed total without invented reconciliation");
  check(/^[A-Za-z0-9_-]{43}$/u.test(first.postRef) && !Object.keys(first).some(key => /provider|reactor|body/iu.test(key)), "Public identity is opaque and includes neither provider IDs nor content/reactor rows");
  const originalObserved = first.totalReactions.observedAt;
  f.now += 60_000; f.mode = "reactions-total-failure"; f.reactionLikes = 2;
  await client.syncPostReactions(record); saved = await client.postReactions(record);
  const failed = saved.posts.find((post: { postRef: string }) => post.postRef === first.postRef);
  equal(failed.totalReactions.state, "unavailable"); equal(failed.totalReactions.value, 0); equal(failed.totalReactions.observedAt, originalObserved, "A failed check retains the older measured zero with its original time");
  equal(failed.likesIncludingCare.value, 2); check(Date.parse(failed.likesIncludingCare.observedAt) > Date.parse(originalObserved), "Independent successful LIKE count receives only its actual observation time");
  before = f.calls; await client.postReactions(record); const batch = await f.service.cachedPostReactions(f.actor); equal(f.calls, before, "Dedicated and request-local cached reads perform zero provider calls");
  const fence = await f.service.prepareViewFence(f.actor, batch); fence.assertCurrent({ canManage: true }); checks++;
  const candidateId = await facebookPostReactionCandidateId(f.actor.tenantId, first.postRef, "total_reactions");
  const created = await analytics.create({ label: "Owned post snapshot", kind: "linked", candidateId, idempotencyKey: "fixture-reaction-source" });
  equal(created.source.definition.reference, first.postRef); equal(created.source.definition.semantics, "snapshot");
  let response = await app.inject({ method: "GET", url: endpoint, headers }), source = response.json().sources.find((value: { id: string }) => value.id === created.source.id);
  equal(source.points.length, 1); equal(source.points[0].value, 0); equal(source.points[0].recordedAt, originalObserved); check(source.coverage.detail.includes("older saved observation"), "Real projection labels the saved unavailable count rather than a fresh or daily observation");
  f.mode = "normal"; f.now += 60_000; f.reactionTotal = 1; await client.syncPostReactions(record); f.now += 60_000; f.reactionTotal = 0; await client.syncPostReactions(record);
  response = await app.inject({ method: "GET", url: endpoint, headers }); source = response.json().sources.find((value: { id: string }) => value.id === created.source.id);
  equal(source.points.length, 1); equal(source.points[0].value, 0, "Decreasing measurements replace one latest snapshot rather than fabricate trend or flow");
  f.reactionPostCount = 65; let pageSync = await client.syncPostReactions(record), ticks = 1;
  check(pageSync.sync.pending && pageSync.sync.canContinue && !pageSync.coverage.scanComplete, "A bounded first batch remains explicitly incomplete and resumable");
  while (pageSync.sync.canContinue && ticks < 30) { const priorCalls = f.calls; pageSync = await client.syncPostReactions(record); ticks++; check(f.calls - priorCalls <= 12, "Each explicit continuation obeys the provider-request cap"); }
  check(ticks < 30 && !pageSync.sync.pending && pageSync.coverage.scanComplete && !pageSync.coverage.completePageHistory, "Completing the accessible bounded sample never claims complete Page history");
  const pageOne = await client.postReactions(record); equal(pageOne.posts.length, 50); check(Boolean(pageOne.page.nextCursor), "Dedicated GET paginates saved snapshots without exposing provider cursors");
  before = f.calls; const pageTwo = await client.postReactions(record, pageOne.page.nextCursor); equal(pageTwo.posts.length, 15); equal(f.calls, before, "Saved second-page GET is provider-free");
  equal(new Set([...pageOne.posts, ...pageTwo.posts].map((post: { postRef: string }) => post.postRef)).size, 65, "Saved pages preserve each independent opaque post reference");
  equal((await f.service.cachedPostReactions(f.actor)).records[0].posts.length, 65, "Private adapter batch retains authorized posts beyond the dedicated50-row page");
  for (const filename of await readdir(genericRoot)) { const bytes = await readFile(join(genericRoot, filename), "utf8");
    check(!bytes.includes("facebook.com") && !bytes.includes('"observedAt"') && !bytes.includes('"totalReactions"') && !bytes.includes('"value":'), "Generic Analytics registry stores no provider URL, count snapshot, or observation times"); }
  const demoted = await heldRead(); role = "member"; f.manages = false; releaseRead(); response = await demoted.pending;
  equal(response.statusCode, 200); equal(response.json().sources.find((value: { id: string }) => value.id === created.source.id).points, [], "Final owner-to-member change suppresses an already-read unshared private reaction batch");
  role = "owner"; f.manages = true; record = (await client.settings(record, { shareWithWorkspace: true })).record;
  role = "member"; f.manages = false; saved = await client.postReactions(record); check(saved.posts.length === 50, "Explicitly shared current members can read saved post snapshots");
  await assert.rejects(client.syncPostReactions(record), { status: 403 }); checks++;
  const unshared = await heldRead(); role = "owner"; f.manages = true; record = (await client.settings(record, { shareWithWorkspace: false })).record; role = "member"; f.manages = false; releaseRead(); response = await unshared.pending;
  equal(response.json().sources.find((value: { id: string }) => value.id === created.source.id).points, [], "Actual unshare during the final outer await invalidates the issued shared batch");
  role = "owner"; f.manages = true; f.reactionPostCount = 100; const stagedBeforeDisconnect = await client.syncPostReactions(record);
  check(stagedBeforeDisconnect.sync.pending, "Disconnect regression begins with an actual private partially saved scan");
  before = f.calls; await client.disconnect(record); equal(f.calls, before, "Local scoped disconnect does not invoke broad provider revocation");
  record = (await f.connect()).record; await client.syncPostReactions(record); saved = await client.postReactions(record);
  check(saved.posts.every((post: { postRef: string }) => post.postRef !== first.postRef), "Purge and reauthorization mint new references even for the same provider post");
  response = await app.inject({ method: "GET", url: endpoint, headers }); equal(response.json().sources.find((value: { id: string }) => value.id === created.source.id).points, [], "An old saved Analytics reference cannot silently retarget after purge");
  const expiringAdapter = projections.analyticsAdaptersFactory({ tenantId: f.actor.tenantId, userId: f.actor.actorId, authSessionId: f.actor.sessionId }).find(adapter => adapter.id === "native-facebook-post-cache")!, expiringIds = new Set((await expiringAdapter.candidates(f.actor.tenantId)).map(value => value.id));
  check(expiringIds.size > 0, "Expiry regression begins with actual authorized current post candidates"); const expiry = await heldRead(); f.now += 30 * 86400_000; releaseRead(); response = await expiry.pending;
  check(!response.json().candidates.some((value: { id: string }) => expiringIds.has(value.id)), "Actual expiry while the final response waits suppresses private post candidates");
  for (const filename of (await readdir(privateRoot)).filter(value => value.endsWith(".json"))) { const encrypted = await readFile(join(privateRoot, filename), "utf8");
    check(!encrypted.includes(f.appSecret) && !encrypted.includes("fixture-page-") && !encrypted.includes("totalReactions") && !encrypted.includes("555_100"), "Actual private app document contains only encrypted provider data"); }
  currentTenant = "gridiron-queens"; await assert.rejects(client.postReactions(record), { name: "AbortError" }); checks++;
  console.log(JSON.stringify({ ok: true, suite: "native-facebook-reactions-http", checks, actualClient: true, actualHttp: true, actualEncryptedService: true, syntheticProviderOnly: true }));
} finally { releaseRead(); client.destroy(); analytics.destroy(); await app.close(); await f.service.close(); await rm(root, { recursive: true, force: true }); }
