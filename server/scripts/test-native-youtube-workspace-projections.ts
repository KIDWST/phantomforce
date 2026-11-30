import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { withGoogleProjectGate, issueGoogleGrantCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { activateYouTubeWorkspaceCache, readYouTubeWorkspaceCache, stageYouTubeWorkspaceComments, commitYouTubeWorkspaceComments,
  patchYouTubeWorkspaceTriage, writeYouTubeWorkspaceAnalytics, updateYouTubeWorkspaceProfile, youtubeWorkspaceFamilyId, youtubeWorkspaceCachePath,
  type YouTubeWorkspaceBinding, type YouTubeWorkspaceCacheOptions, type YouTubeWorkspaceComment, type YouTubeWorkspaceTriage } from "../src/connectors/youtube-workspace-cache.js";
import { createNativeYouTubeWorkspaceProjections, type NativeYouTubeWorkspaceProjectionOptions } from "../src/business-workspaces/native-youtube-workspace-projections.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";
import { getOperationsInbox, operationsInboxDocumentPath, listOperationsInboxCategories, syncOperationsInbox, mergeOperationsInboxEphemeral, updateOperationsInboxItem } from "../src/business-workspaces/operations-inbox.js";
import { defaultOperationsInboxSources } from "../src/business-workspaces/operations-inbox-sources.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { analyticsSourceDocumentPath } from "../src/business-workspaces/analytics-source-store.js";
import type { NativeYouTubeRequestContext } from "../src/connectors/native-youtube-runtime.js";

// Actual encrypted native cache + actual generic stores/HTTP routes. Native
// account transport is replaced with a typed cache-only fixture runtime. No
// account, auth database, real provider, credential or production path is used.
const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-projections-")), inboxRoot = join(temporary, "inbox"), analyticsRoot = join(temporary, "analytics"),
  cacheRoot = join(temporary, "encrypted-native-cache"), gateRoot = join(temporary, "gate"), projectId = "fixture-project", groupId = "ggr_" + "a".repeat(64),
  A = "client-chicagoshots", B = "hot-flash-docs", sessionId = "fixture-db-session-123456789", userId = "fixture-owner", PRIVATE = "PRIVATE_NATIVE_";
let clock = Date.parse("2026-11-29T20:00:00Z"), checks = 0, role = "owner", hasMembership = true, duplicateMembership = false,
  sourceDown = false, factoryDown = false, wrongScope = false, providerReads = 0, cachedReads = 0, factoryCalls = 0, websiteDown = false, bumpBeforeTriage = false, unsafeLink = false;
const now = () => clock, iso = () => new Date(clock).toISOString(), random = () => randomBytes(32).toString("base64url"),
  env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-native-projection-master-not-real-at-least32", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-projection" };
const equal = (actual: unknown, expected: unknown, message?: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (actual: unknown, message: string) => { assert.ok(actual, message); checks++; };
const memberships = (selectedRole = role) => hasMembership ? [{ orgId: A, orgName: A, role: selectedRole }, { orgId: B, orgName: B, role: selectedRole }, ...(duplicateMembership ? [{ orgId: A, orgName: A, role: selectedRole }] : [])] : [];
const loadCurrentSession = async (id: string) => id === sessionId ? { id: "db:" + sessionId, authSessionId: sessionId, userId, role: "client", canManageAccess: false, memberships: memberships() } as AccessSession : undefined;
const manager = (tenantId: string): AccessSession => ({ id: "db:" + sessionId, label: "Fixture owner", userId, authSessionId: sessionId, role: "client", canManageAccess: false, subscriptionActive: true,
  orgId: tenantId, orgRole: "owner", memberships: [{ orgId: A, orgName: A, role: "owner" }, { orgId: B, orgName: B, role: "owner" }] });
type Record = { recordId: string; tenantId: string; version: number; active: boolean; binding: YouTubeWorkspaceBinding; epoch: string; unavailable: boolean };
const records: Record[] = [A, A, A, A, B].map((tenantId, index) => ({ recordId: random(), tenantId, version: 1, active: true, unavailable: false, epoch: random(),
  binding: { tenantId, connectionId: "ggb_" + String(index + 1).repeat(40), principalId: "fixture-private-principal-" + index, channelId: "UC" + String.fromCharCode(97 + index).repeat(22), revision: "1" } }));
const syncCalls: string[] = [], triageCalls: Array<{ recordId: string; itemId: string; input: unknown }> = [];
let afterActivity: (() => void) | null = null;
async function gate<T>(record: Record, work: (options: YouTubeWorkspaceCacheOptions) => Promise<T>) {
  return withGoogleProjectGate({ root: gateRoot, projectId }, gate => work({ root: cacheRoot, projectId, groupId, groupEpoch: 1, gateRoot, env, now, actorId: userId,
    capability: issueGoogleGrantCapability(gate, { groupId, epoch: 1, operation: "cache", resourceId: youtubeWorkspaceFamilyId(record.binding), storageRoot: cacheRoot }),
    authorize: request => { if (role !== "owner" || !hasMembership) throw new Error("fixture denied"); return { ...request, authorityRevision: "fixture-role" }; } }));
}
async function cached(record: Record) { if (record.unavailable) throw new Error(PRIVATE + "PROVIDER_ERROR"); return gate(record, options => readYouTubeWorkspaceCache(record.binding, record.epoch, options)); }
function comment(record: Record, suffix = "one"): YouTubeWorkspaceComment {
  const id = "fixture_" + suffix; return { id, sourceId: `youtube:${record.binding.channelId}:${id}`, channelId: record.binding.channelId, threadId: "fixture_thread",
    videoId: "abcdefghijk", parentId: null, kind: "comment", body: PRIVATE + "BODY_" + record.recordId, bodyTruncated: false,
    author: PRIVATE + "AUTHOR", authorChannelId: null, publishedAt: iso(), updatedAt: iso(), likeCount: 0, sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk&lc=" + id };
}
async function seed(record: Record, value = 0) {
  await gate(record, async options => {
    let revision = (await activateYouTubeWorkspaceCache(record.binding, { epoch: record.epoch, expectedRevision: 0 }, options)).revision;
    revision = (await updateYouTubeWorkspaceProfile(record.binding, { epoch: record.epoch, expectedRevision: revision, profile: { channelId: record.binding.channelId, title: PRIVATE + "CHANNEL_TITLE", description: PRIVATE + "DESCRIPTION", verifiedAt: iso() } }, options)).revision;
    const syncId = random(); revision = (await stageYouTubeWorkspaceComments(record.binding, { epoch: record.epoch, expectedRevision: revision, syncId, batchId: random(),
      windowStart: new Date(clock - 86400_000).toISOString(), observedAt: iso(), items: [comment(record)], continuation: null, complete: true }, options)).revision;
    revision = (await commitYouTubeWorkspaceComments(record.binding, { epoch: record.epoch, expectedRevision: revision, syncId }, options)).revision;
    await writeYouTubeWorkspaceAnalytics(record.binding, { epoch: record.epoch, expectedRevision: revision, channelId: record.binding.channelId, observedAt: iso(),
      period: { startDate: "2026-11-28", endDate: "2026-11-28", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-28", metrics: { views: value, estimatedMinutesWatched: value, likes: 0, comments: 0, shares: 0, subscribersGained: 0, subscribersLost: 0 } }] }, options);
  });
}
const dto = (row: Awaited<ReturnType<typeof cached>>["comments"][number]) => ({ ...row.comment, version: row.version, triage: row.triage, observedAt: row.observedAt, expiresAt: row.expiresAt });
function selected(ctx: NativeYouTubeRequestContext, id: string) { const row = records.find(row => row.recordId === id && row.tenantId === ctx.tenantId && row.active); if (!row) throw Object.assign(new Error("fixture changed"), { statusCode: 409 }); return row; }
type FixtureViewRow={recordId:string;connectionVersion:number;cacheRevision:number};
const issuedFixtureViews=new WeakMap<object,{ctx:NativeYouTubeRequestContext;rows:FixtureViewRow[]}>();
function issueFixtureView<T extends object>(value:T,ctx:NativeYouTubeRequestContext,rows:FixtureViewRow[]){issuedFixtureViews.set(value,{ctx:{...ctx},rows:structuredClone(rows)});return value;}
const runtime = {
  async prepareViewFence(ctx:NativeYouTubeRequestContext,view:object){const saved=issuedFixtureViews.get(view);if(!saved||JSON.stringify(saved.ctx)!==JSON.stringify(ctx))throw Error("unissued fixture view");const heads:Array<{record:Record;version:number;signature:()=>string;before:string}>=[];
    for(const row of saved.rows){const record=selected(ctx,row.recordId),data=await cached(record);if(record.version!==row.connectionVersion||data.revision!==row.cacheRevision)throw Error("changed fixture view");const path=youtubeWorkspaceCachePath(record.binding,cacheRoot),signature=()=>{const info=lstatSync(path);return JSON.stringify([info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs,info.nlink]);};heads.push({record,version:record.version,signature,before:signature()});}
    return{assertCurrent(access?:{canManage:boolean}){if(role!=="owner"||!hasMembership||access&&access.canManage!==true||heads.some(row=>!row.record.active||row.record.version!==row.version||row.signature()!==row.before))throw Error("fixture view no longer current");}};
  },
  async list(ctx: NativeYouTubeRequestContext) { return { ok: true, tenant_id: ctx.tenantId, records: records.filter(row => row.tenantId === ctx.tenantId && row.active).map(row => ({ recordId: row.recordId, version: row.version, syncReady: true })) }; },
  async cachedActivity(ctx: NativeYouTubeRequestContext) {
    cachedReads++; if (sourceDown) throw new Error(PRIVATE + "TRANSPORT_SECRET"); const output = []; let unavailable = 0;
    for (const record of records.filter(row => row.tenantId === ctx.tenantId && row.active)) { try { const data = await cached(record); output.push({ recordId: record.recordId,
      connectionVersion: record.version, cacheRevision: data.revision, title: PRIVATE + "CHANNEL_TITLE", channelId: record.binding.channelId,
      items: data.comments.map(row => ({ ...dto(row), ...(unsafeLink ? { sourceUrl: "https://attacker.test/?token=do-not-use", privateCursor: PRIVATE + "CURSOR" } : {}) })), coverage: data.commentsCoverage, stagePending: data.stagePending, truncated: false }); } catch { unavailable++; } }
    const action = afterActivity; afterActivity = null; action?.();
    return issueFixtureView({ ok: true, tenant_id: wrongScope ? B : ctx.tenantId, records: output, unavailable, truncated: false },ctx,output);
  },
  async cachedAnalytics(ctx: NativeYouTubeRequestContext) {
    if (sourceDown) throw new Error(PRIVATE + "ANALYTICS_SECRET"); const output = []; let unavailable = 0;
    for (const record of records.filter(row => row.tenantId === ctx.tenantId && row.active)) { try { const data = await cached(record); output.push({ recordId: record.recordId,
      connectionVersion: record.version, cacheRevision: data.revision, title: PRIVATE + "CHANNEL_TITLE", channelId: record.binding.channelId, observations: data.analytics, coverage: data.analyticsCoverage }); } catch { unavailable++; } }
    return issueFixtureView({ ok: true, tenant_id: ctx.tenantId, records: output, unavailable, metricSemantics: "daily_activity", timeZone: "America/Los_Angeles", missingDays: "unavailable_not_zero" },ctx,output);
  },
  async sync(ctx: NativeYouTubeRequestContext, id: string, input: { expectedConnectionVersion: number }) {
    const record = selected(ctx, id); if (record.version !== input.expectedConnectionVersion) throw Object.assign(new Error("stale"), { statusCode: 409 }); syncCalls.push(id);
    await gate(record, async options => { const data = await readYouTubeWorkspaceCache(record.binding, record.epoch, options), syncId = random(), staged = await stageYouTubeWorkspaceComments(record.binding,
      { epoch: record.epoch, expectedRevision: data.revision, syncId, batchId: random(), windowStart: new Date(clock - 86400_000).toISOString(), observedAt: iso(),
        items: [comment(record, "synced")], continuation: null, complete: true }, options); await commitYouTubeWorkspaceComments(record.binding, { epoch: record.epoch, expectedRevision: staged.revision, syncId }, options); });
    return { ok: true, tenant_id: ctx.tenantId, recordId: id, connectionVersion: record.version };
  },
  async triage(ctx: NativeYouTubeRequestContext, id: string, itemId: string, input: { expectedConnectionVersion: number; expectedCacheRevision: number; expectedItemVersion: number; patch: Partial<YouTubeWorkspaceTriage> }) {
    const record = selected(ctx, id); if (record.version !== input.expectedConnectionVersion) throw Object.assign(new Error("stale"), { statusCode: 409 });
    if (input.patch.categoryId && !(await listOperationsInboxCategories(ctx.tenantId, { root: inboxRoot })).some(row => row.id === input.patch.categoryId)) throw Object.assign(new Error("category"), { statusCode: 400 });
    triageCalls.push({ recordId: id, itemId, input });
    if (bumpBeforeTriage) { bumpBeforeTriage = false; await gate(record, async options => { const data = await readYouTubeWorkspaceCache(record.binding, record.epoch, options);
      await updateYouTubeWorkspaceProfile(record.binding, { epoch: record.epoch, expectedRevision: data.revision, profile: { channelId: record.binding.channelId, title: PRIVATE + "RACE_PROFILE", description: "", verifiedAt: iso() } }, options); }); }
    await gate(record, options => patchYouTubeWorkspaceTriage(record.binding, { epoch: record.epoch, expectedRevision: input.expectedCacheRevision, itemId, expectedItemVersion: input.expectedItemVersion, patch: input.patch }, options));
    const data = await cached(record); return issueFixtureView({ ok: true, tenant_id: ctx.tenantId, recordId: id, connectionVersion: record.version, cacheRevision: data.revision, item: dto(data.comments.find(row => row.comment.id === itemId)!) },ctx,[{recordId:id,connectionVersion:record.version,cacheRevision:data.revision}]);
  },
} as unknown as ReturnType<NativeYouTubeWorkspaceProjectionOptions["runtime"]>;
const projections = createNativeYouTubeWorkspaceProjections({ runtime: () => runtime, now, loadCurrentSession });
const app = Fastify(), source = { id: "website", label: "Website inquiries", available: true, connectionState: "connected", analyticsState: "not_applicable" as const, inboxState: "ready" as const, detail: "Saved fixture website events" };
function authorize(request: { headers: { [name: string]: unknown } }, reply: { code: (value: number) => { send: (value: unknown) => unknown } }) {
  const type = request.headers["x-fixture-auth"], tenantId = String(request.headers["x-phantomforce-business"] || A);
  if (type === "db") return manager(tenantId);
  if (type === "legacy") return { ...manager(tenantId), id: "legacy-api-key" };
  reply.code(401).send({ ok: false }); return undefined;
}
const emailSource = { ...source, id: "email", label: "Email replies" };
const previousSocialRoot = process.env.PHANTOMFORCE_SOCIAL_DATA_DIR, previousLegacyFlag = process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED;
let productionSources: ReturnType<typeof defaultOperationsInboxSources>["sources"];
try {
  process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = join(temporary, "isolated-legacy-social"); delete process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED;
  productionSources = defaultOperationsInboxSources(A).sources;
} finally {
  if (previousSocialRoot === undefined) delete process.env.PHANTOMFORCE_SOCIAL_DATA_DIR; else process.env.PHANTOMFORCE_SOCIAL_DATA_DIR = previousSocialRoot;
  if (previousLegacyFlag === undefined) delete process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED; else process.env.PHANTOMFORCE_YOUTUBE_INBOX_ENABLED = previousLegacyFlag;
}
registerOperationsInboxRoutes(app, { root: inboxRoot, now, authorize, canWrite: () => true, loadCurrentSession,
  sources: productionSources, projectors: [{ source, load: async tenantId => { if (websiteDown) throw new Error("fixture website unavailable"); return [{ sourceId: "fixture-inquiry", kind: "inquiry", title: "Website inquiry", body: "Local website body", author: "Website visitor", occurredAt: iso(), url: "https://example.test/" }]; } },
    { source: emailSource, load: async () => [{ sourceId: "fixture-verified-reply", kind: "reply", title: "Verified email reply", body: "Saved verified reply", author: "Email contact", occurredAt: iso(), url: null }] }],
  ephemeralFactory: actor => { factoryCalls++; if (factoryDown) throw new Error(PRIVATE + "FACTORY_SECRET"); return projections.inboxFactory(actor); } });
registerAnalyticsSourceRoutes(app, { root: analyticsRoot, now, authorize, canWrite: () => true, loadCurrentSession, businessRecords: async () => [], additionalAdaptersFactory: projections.analyticsAdaptersFactory });
const inbox = "/api/business-workspaces/inbox", analytics = "/api/business-workspaces/analytics/sources";
function inject(method: "GET" | "POST" | "PATCH", url = inbox, payload?: object, tenantId = A, auth = "db", origin = "https://app.phantomforce.online") {
  return app.inject({ method, url, headers: { "x-fixture-auth": auth, "x-phantomforce-business": tenantId, ...(method === "GET" ? {} : { origin }) }, ...(payload === undefined ? {} : { payload }) });
}
async function genericFilesPrivateFree() {
  for (const tenantId of [A, B]) for (const path of [operationsInboxDocumentPath(tenantId, inboxRoot), analyticsSourceDocumentPath(tenantId, analyticsRoot)]) {
    let text: string; try { text = await readFile(path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    ok(!text.includes(PRIVATE) && !text.includes("fixture-private-principal") && !text.includes("fixture_thread") && !text.includes("fixture_synced")
      && records.every(record => !text.includes(record.binding.channelId)), "Generic persisted files contain no native provider bodies, triage, profile, IDs or rows");
    if (path.endsWith(".json") && text.includes('"items"')) ok(!JSON.parse(text).items.some((row: { source: string }) => row.source.startsWith("native-")), "No native item is persisted as a generic inbox row");
    if (path.endsWith(".json") && text.includes('"sources"')) ok(JSON.parse(text).sources.every((row: { definition: { kind: string }; points: unknown[] }) => row.definition.kind !== "linked" || row.points.length === 0), "Linked sources persist definitions only, never native daily rows");
  }
  for (const root of [inboxRoot, analyticsRoot]) {
    const names = await readdir(root).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; });
    for (const name of names) ok(!(await readFile(join(root, name), "utf8")).includes(PRIVATE), "No generic temporary/pending/file artifact contains private native content");
  }
}
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { providerReads++; throw new Error("Provider access forbidden"); }) as typeof fetch;
try {
  for (const record of records) await seed(record);
  await app.ready();
  let response = await inject("GET"); equal(response.statusCode, 200); let view = response.json();
  ok(productionSources!.some(row => row.id === "youtube-comments" && !row.available), "Production defaults contain the disabled legacy YouTube reader");
  equal(view.sources.filter((row: { id: string }) => ["youtube-comments", "native-youtube"].includes(row.id)).map((row: { id: string }) => row.id), ["native-youtube"], "Native source supersedes only the obsolete disabled status row");
  const legacyBase = await getOperationsInbox(A, { root: inboxRoot, sources: productionSources, projectors: [] });
  const legacySnapshot = { ...legacyBase, sources: legacyBase.sources.map(row => row.id === "youtube-comments" ? { ...row, available: true, inboxState: "ready" as const } : row) };
  const migrationView = mergeOperationsInboxEphemeral(A, legacySnapshot, await projections.inboxFactory({ tenantId: A, userId, authSessionId: sessionId }).read());
  ok(migrationView.sources.some(row => row.id === "youtube-comments" && row.available && row.label.includes("legacy connection") && row.detail.includes("not imported")), "An available legacy connection stays explicitly separate without silent import");
  equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 4); equal(view.items.filter((row: { source: string }) => row.source === "website").length, 1);
  equal(providerReads, 0); await assert.rejects(access(operationsInboxDocumentPath(A, inboxRoot))); checks++;
  const legacyRoot = join(temporary, "legacy-inbox"), legacySource = productionSources!.find(row => row.id === "youtube-comments")!;
  const old = await syncOperationsInbox(A, { root: legacyRoot, now, projectors: [{ source: { ...legacySource, available: true }, load: async () => [{ sourceId: "fixture-legacy-comment", kind: "comment", title: "Legacy comment", body: "Original legacy body", author: "Fixture viewer", occurredAt: iso() }] }] });
  await updateOperationsInboxItem(A, old.items[0]!.id, { expectedVersion: old.items[0]!.version, status: "open", notes: "Legacy saved triage" }, { root: legacyRoot, now });
  const savedLegacyBytes = await readFile(operationsInboxDocumentPath(A, legacyRoot), "utf8"), savedLegacy = await getOperationsInbox(A, { root: legacyRoot, sources: productionSources, now });
  const preservedLegacy = mergeOperationsInboxEphemeral(A, savedLegacy, await projections.inboxFactory({ tenantId: A, userId, authSessionId: sessionId }).read());
  ok(preservedLegacy.items.some(row => row.source === "youtube-comments" && row.notes === "Legacy saved triage"), "Superseding the unavailable status never removes saved legacy rows or triage");
  equal(await readFile(operationsInboxDocumentPath(A, legacyRoot), "utf8"), savedLegacyBytes, "Response source supersession does not rewrite legacy storage");
  const native = view.items.find((row: { source: string }) => row.source === "native-youtube");
  ok(/^nytc_[a-f0-9]{64}$/u.test(native.sourceId) && !native.sourceId.includes("fixture_") && !native.id.includes(records[0]!.recordId), "Inbox public identities are domain-separated nonprincipal hashes");
  equal(native.url, "https://www.youtube.com/watch?v=abcdefghijk&lc=fixture_one");
  unsafeLink = true; const sanitized = (await inject("GET")).json();
  ok(!JSON.stringify(sanitized).includes("attacker.test") && !JSON.stringify(sanitized).includes(PRIVATE + "CURSOR"), "Provider URLs/cursors are never mutation authority or copied to the combined response"); unsafeLink = false;
  const other = (await inject("GET", inbox, undefined, B)).json(); equal(other.items.filter((row: { source: string }) => row.source === "native-youtube").length, 1);
  ok(!other.items.some((row: { id: string }) => row.id === native.id), "Workspace native IDs cannot cross into another tenant");
  const beforeLegacy = [cachedReads, factoryCalls]; response = await inject("GET", inbox, undefined, A, "legacy"); equal(response.statusCode, 200);
  equal(response.json().items.filter((row: { source: string }) => row.source === "native-youtube"), []); equal([cachedReads, factoryCalls], beforeLegacy);
  equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: native.version, status: "open" }, A, "legacy")).statusCode, 404);
  equal(triageCalls.length, 0);
  response = await inject("POST", inbox + "/items", { title: "Manual concern", body: "User-authored local note", idempotencyKey: "fixture-manual-retry" }); equal(response.statusCode, 201);
  const manual = response.json().item; await genericFilesPrivateFree();
  response = await inject("POST", inbox + "/categories", { name: "Sponsor questions" }); equal(response.statusCode, 201); const category = response.json().category;
  response = await inject("PATCH", inbox + "/categories/" + category.id, { expectedVersion: 1, name: "Sponsor interest" }); equal(response.statusCode, 200); await genericFilesPrivateFree();
  response = await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: native.version, status: "open", categoryId: category.id, notes: PRIVATE + "TRIAGE" }); equal(response.statusCode, 200);
  const changed = response.json().item; equal(changed.status, "open"); equal(changed.notes, PRIVATE + "TRIAGE"); ok(changed.version !== native.version, "Native triage returns new exact optimistic version");
  equal(triageCalls.length, 1); await genericFilesPrivateFree();
  equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: native.version, status: "resolved" })).statusCode, 409);
  equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: changed.version, body: "tamper original" })).statusCode, 400);
  equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: changed.version, status: "resolved" }, B)).statusCode, 404);
  equal((await inject("PATCH", inbox + "/items/fixture_one", { expectedVersion: changed.version, status: "resolved" })).statusCode, 400);
  equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: changed.version, status: "resolved", recordId: records[0]!.recordId })).statusCode, 400);
  bumpBeforeTriage = true; equal((await inject("PATCH", inbox + "/items/" + native.id, { expectedVersion: changed.version, status: "resolved" })).statusCode, 409, "Native CAS rejects a cache change after lookup");
  equal((await inject("POST", inbox + "/sync", {}, A, "db", "https://attacker.test")).statusCode, 403); equal(syncCalls.length, 0);
  for (let count = 0; count < 4; count++) { response = await inject("POST", inbox + "/sync", {}); equal(response.statusCode, 200); await genericFilesPrivateFree(); }
  equal(syncCalls.length, 4); equal(new Set(syncCalls).size, 4, "One-channel sync actions fairly reach all ready records"); equal(providerReads, 0);
  view = (await inject("GET")).json(); const latest = view.items.find((row: { source: string }) => row.source === "native-youtube");
  response = await inject("PATCH", inbox + "/items/" + manual.id, { expectedVersion: manual.version, status: "resolved" }); equal(response.statusCode, 200); await genericFilesPrivateFree();
  sourceDown = true; response = await inject("GET"); equal(response.statusCode, 200); view = response.json();
  ok(view.items.some((row: { id: string }) => row.id === manual.id) && view.items.some((row: { source: string }) => row.source === "website") && view.items.some((row: { source: string }) => row.source === "email"), "Native outage preserves website, email and manual items");
  equal(view.sources.find((row: { id: string }) => row.id === "native-youtube").inboxState, "error"); ok(!JSON.stringify(view).includes(PRIVATE + "TRANSPORT_SECRET"), "Source failures expose no transport detail");
  equal((await inject("PATCH", inbox + "/items/" + manual.id, { expectedVersion: response.json().items.find((row: { id: string }) => row.id === manual.id).version, status: "open" })).statusCode, 200);
  sourceDown = false; factoryDown = true; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 0); ok(view.items.some((row: { id: string }) => row.id === manual.id), "Factory failure preserves base availability"); factoryDown = false;
  websiteDown = true; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 4); equal(view.sources.find((row: { id: string }) => row.id === "website").inboxState, "error"); ok(view.items.some((row: { source: string }) => row.source === "website"), "Website outage preserves its saved rows alongside native data"); websiteDown = false;
  records[0]!.unavailable = true; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 3);
  equal(view.sources.find((row: { id: string }) => row.id === "native-youtube").inboxState, "partial"); records[0]!.unavailable = false;
  wrongScope = true; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 0); wrongScope = false;
  afterActivity = () => { hasMembership = false; }; response = await inject("GET"); equal(response.statusCode,403,"Lost final workspace membership denies the response");ok(!response.body.includes(PRIVATE),"No private source bytes escape after final membership loss"); hasMembership = true;
  role = "member"; const beforeRole = cachedReads; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 0); equal(cachedReads, beforeRole); role = "owner";
  duplicateMembership = true; response = await inject("GET"); equal(response.statusCode,403,"Ambiguous duplicate current membership fails closed");ok(!response.body.includes(PRIVATE),"Ambiguous membership returns no private bytes"); duplicateMembership = false;

  response = await inject("GET", analytics); equal(response.statusCode, 200); const candidates = response.json().candidates;
  ok(candidates.some((row: { id: string; label: string }) => row.label.includes("Projects")), "Default saved-record analytics adapter stays available");
  const candidate = candidates.find((row: { label: string }) => row.label.startsWith("YouTube Views")); ok(Boolean(candidate), "Native cached metrics supply typed candidates");
  ok(!JSON.stringify(candidates).includes(PRIVATE) && records.every(record => !JSON.stringify(candidates).includes(record.binding.channelId)), "Candidate text cannot autosave provider profiles or channel IDs");
  response = await inject("POST", analytics, { kind: "linked", candidateId: candidate.id, label: candidate.label, description: "Owner chart", idempotencyKey: "fixture-native-views-link" }); equal(response.statusCode, 201);
  const saved = response.json().source; equal(saved.points, []); equal(saved.definition.bindingVersion, "native-youtube-record-v1");
  ok(/^[A-Za-z0-9_-]{43}$/u.test(saved.definition.reference), "Saved link references only an opaque record ID"); await genericFilesPrivateFree();
  view = (await inject("GET", analytics)).json(); const projected = view.sources.find((row: { id: string }) => row.id === saved.id);
  equal(projected.points[0].value, 0, "An actually stored zero stays a measured zero"); equal(projected.points.length, 1, "Missing dates are not filled"); equal(projected.coverage.state, "linked");
  await genericFilesPrivateFree(); sourceDown = true; view = (await inject("GET", analytics)).json(); equal(view.sources.find((row: { id: string }) => row.id === saved.id).coverage.state, "unavailable"); sourceDown = false;
  const selectedRecord = records.find(record => record.recordId === saved.definition.reference)!;
  selectedRecord.version++; selectedRecord.binding = { ...selectedRecord.binding, connectionId: "ggb_" + "f".repeat(40) }; selectedRecord.epoch = random(); await seed(selectedRecord, 7);
  view = (await inject("GET", analytics)).json(); equal(view.sources.find((row: { id: string }) => row.id === saved.id).points[0].value, 7, "Saved record link follows the same-channel reconnect's current authorized cache");
  const beforeUnlink = (await inject("GET")).json().items.filter((row: { source: string; body: string }) => row.source === "native-youtube" && row.body === PRIVATE + "BODY_" + selectedRecord.recordId);
  equal(beforeUnlink.length, 1);
  selectedRecord.active = false; view = (await inject("GET", analytics)).json(); equal(view.sources.find((row: { id: string }) => row.id === saved.id).coverage.state, "unavailable");
  view = (await inject("GET")).json(); ok(!view.items.some((row: { id: string }) => beforeUnlink.some((old: { id: string }) => old.id === row.id)), "Unlinked context is not retained from an earlier response");
  await genericFilesPrivateFree();
  clock += 29 * 86400_000 + 1; view = (await inject("GET")).json(); equal(view.items.filter((row: { source: string }) => row.source === "native-youtube").length, 0, "Expired native content disappears without a generic purge copy");
  equal(providerReads, 0);
  // Even a mistaken embedding cannot use the generic persistence API for the
  // reserved private source namespace.
  await assert.rejects(syncOperationsInbox(A, { root: inboxRoot, projectors: [{ source: { ...source, id: "native-youtube" }, load: async () => [{ sourceId: "private", kind: "comment", title: "Bad embedding", body: PRIVATE + "MUST_NOT_SAVE", author: "", occurredAt: iso() }] }] })); checks++;
  await genericFilesPrivateFree();
  console.log(`Native YouTube workspace projections: ${checks} checks passed; native cache encrypted, generic inbox/analytics contain no native content, zero provider reads on GET.`);
} finally { globalThis.fetch = originalFetch; await app.close(); await rm(temporary, { recursive: true, force: true }); }
