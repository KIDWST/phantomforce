import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, writeFile, mkdir, rm, rename, unlink, link, symlink, lstat, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { CHICAGOSHOTS_WEBSITE_LIMITS, readChicagoShotsWebsiteSeries, recordWebsiteEvent, websiteMetrics, type ChicagoShotsWebsiteSeries } from "../src/phantom-ai/chicagoshots-website-metrics.js";
import { createChicagoShotsWebsiteAnalytics } from "../src/business-workspaces/chicagoshots-website-analytics.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { analyticsSourceDocumentPath } from "../src/business-workspaces/analytics-source-store.js";
import { analyticsCandidateId, type AnalyticsSourceAdapter } from "../src/business-workspaces/analytics-source-projections.js";

// Actual private event files and generic analytics routes/stores. Synthetic
// sessions only; network is forbidden, and no production configuration is read.
const root = await mkdtemp(join(tmpdir(), "pf-cs-website-analytics-")), file = join(root, "events.json"), analyticsRoot = join(root, "analytics"),
  A = "client-chicagoshots", B = "hot-flash-docs", NOW = Date.parse("2026-11-29T20:00:00.000Z"), now = () => NOW,
  userId = "fixture-owner", sessionId = "fixture-current-session-123456789", visitor = randomUUID(), marker = "PRIVATE_FIXTURE_CAMPAIGN";
let checks = 0, providerReads = 0, role = "owner", expired = false, duplicateMembership = false, wrongIdentity = false, sourceReads = 0;
const equal = (actual: unknown, expected: unknown, message?: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code && !String((error as Error).message).includes(marker)); checks++; }
const loadCurrentSession = async (id: string) => expired || id !== sessionId ? undefined : { id: "db:" + (wrongIdentity ? "different-session" : sessionId), authSessionId: sessionId, userId,
  label: "Fixture", role: "client", canManageAccess: false, memberships: [{ orgId: A, orgName: "Fixture ChicagoShots", role }, { orgId: B, orgName: "Fixture HFD", role }, ...(duplicateMembership ? [{ orgId: A, orgName: A, role }] : [])] } as AccessSession;
const actor = () => ({ tenantId: A, userId, authSessionId: sessionId });
function event(at: string, signal: "page_view" | "cta_click" | "inquiry_start" | "inquiry_submit" | "sports_opening_click" = "page_view", index?: number) {
  return { id: index === undefined ? randomUUID() : "00000000-0000-4000-8000-" + index.toString(16).padStart(12, "0"), session: visitor, event: signal, page: "/", source: "direct", campaign: marker, at };
}
const rows = [
  event("2026-10-01T00:00:00.000Z"),
  event("2026-10-30T23:00:00.000Z"),
  { ...event("2026-10-31T00:00:00.000Z"), sports_opening_available: true },
  event("2026-11-27T08:00:00.000Z", "cta_click"),
  event("2026-11-28T08:00:00.000Z", "sports_opening_click"),
  event("2026-11-29T10:00:00.000Z", "inquiry_start"),
  event("2026-11-29T11:00:00.000Z", "inquiry_submit"),
  event("2026-11-29T19:59:59.000Z", "sports_opening_click"),
];
const document = (events: ReturnType<typeof event>[]) => JSON.stringify({ version: 1, events });
const seed = async () => writeFile(file, document(rows));
const originalFetch = globalThis.fetch, originalOpen = fs.open;
globalThis.fetch = (async () => { providerReads++; throw new Error("Network is forbidden in this fixture."); }) as typeof fetch;
let openHook: ((handle: Awaited<ReturnType<typeof fs.open>>) => Promise<void>) | null = null;
fs.open = (async (...args: Parameters<typeof fs.open>) => { const handle = await originalOpen(...args); if (String(args[0]) === file && openHook) { const hook = openHook; openHook = null; await hook(handle); } return handle; }) as typeof fs.open;
syncBuiltinESMExports();
const app = Fastify();
try {
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  await assert.rejects(lstat(file), { code: "ENOENT" }); checks++;
  await seed(); const actual = await readChicagoShotsWebsiteSeries(file, new Date(NOW));
  equal(actual.window, { startDate: "2026-10-31", endDate: "2026-11-29", timeZone: "UTC" });
  equal(actual.days.map(row => row.date), ["2026-10-31", "2026-11-27", "2026-11-29"], "A date with only opening clicks is not observed by the four linked metrics");
  equal(actual.days.map(row => row.counts), [
    { page_view: 1, cta_click: 0, inquiry_start: 0, inquiry_submit: 0 }, { page_view: 0, cta_click: 1, inquiry_start: 0, inquiry_submit: 0 }, { page_view: 0, cta_click: 0, inquiry_start: 1, inquiry_submit: 1 }]);
  equal(actual.days.at(-1)!.recordedAt, "2026-11-29T11:00:00.000Z", "An opening click does not move the latest linked metric timestamp");
  equal(actual.coverage, { partial: true, eventLimit: 50000, atCapacity: false, lastEventAt: "2026-11-29T11:00:00.000Z", missingDays: "unavailable" });
  ok(!JSON.stringify(actual).includes(visitor) && !JSON.stringify(actual).includes(marker) && rows.every(row => !JSON.stringify(actual).includes(row.id)), "Only aggregate counts/timestamps leave the reader");
  equal((await websiteMetrics(file, new Date(NOW))).page_views, 2, "Existing Studio rolling-30-day reporting retains its original semantics");
  const frozenTime = new Date(NOW); openHook = async () => { frozenTime.setUTCFullYear(2030); };
  equal((await readChicagoShotsWebsiteSeries(file, frozenTime)).observedAt, new Date(NOW).toISOString(), "Date arguments are captured before storage awaits");
  openHook = async () => { await writeFile(file, document([...rows, event("2026-11-29T20:00:01.000Z")])); };
  const concurrent = await readChicagoShotsWebsiteSeries(file, new Date(NOW)); equal(concurrent.days, actual.days, "A concurrent append after request start cannot poison previously recorded counts");
  equal(concurrent.coverage.lastEventAt, actual.coverage.lastEventAt, "Later timestamps are excluded from the captured as-of view");
  await writeFile(file, document([event("2026-11-29T20:00:01.000Z")])); const laterOnly = await readChicagoShotsWebsiteSeries(file, new Date(NOW)); equal(laterOnly.days, []); equal(laterOnly.coverage.lastEventAt, null);
  await seed();

  const replacement = [event("2026-11-28T00:00:00.000Z", "page_view")], old = join(root, "replaced-original.json");
  openHook = async () => { await rename(file, old); await writeFile(file, document(replacement)); };
  equal((await readChicagoShotsWebsiteSeries(file, new Date(NOW))).days.map(row => row.date), ["2026-11-28"], "Atomic event replacement retries one complete authenticated snapshot");
  equal(await readFile(old, "utf8"), document(rows), "Concurrent original bytes remain untouched");
  openHook = async () => { await unlink(file); };
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  await assert.rejects(lstat(file), { code: "ENOENT" }); checks++;
  await seed(); openHook = async () => { await unlink(file); };
  const { at: _at, ...newEvent } = event(new Date(NOW).toISOString());
  await rejects(recordWebsiteEvent(newEvent, file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  await assert.rejects(lstat(file), { code: "ENOENT" }); checks++;
  for (const bad of ["corrupt-" + marker, document([rows[0]!, rows[0]!]), JSON.stringify({ version: 1, events: [{ ...rows[0], email: marker }] })]) {
    await writeFile(file, bad); await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE"); equal(await readFile(file, "utf8"), bad, "Malformed measurements are preserved");
  }
  await writeFile(file, Buffer.from([0xff, 0xfe, 0x7b])); await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  equal(await readFile(file), Buffer.from([0xff, 0xfe, 0x7b]));
  await writeFile(file, Buffer.alloc(CHICAGOSHOTS_WEBSITE_LIMITS.bytes + 1, 0x20));
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE"); equal((await lstat(file)).size, CHICAGOSHOTS_WEBSITE_LIMITS.bytes + 1);
  await seed(); const initialSize = (await lstat(file)).size;
  openHook = async handle => { const stat = handle.stat.bind(handle); let first = true; handle.stat = (async (...args: Parameters<typeof handle.stat>) => {
    const result = await stat(...args); if (first) { first = false; await fs.appendFile(file, Buffer.alloc(CHICAGOSHOTS_WEBSITE_LIMITS.bytes, 0x20)); } return result;
  }) as typeof handle.stat; };
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  equal((await lstat(file)).size, initialSize + CHICAGOSHOTS_WEBSITE_LIMITS.bytes, "A file growing after opened fstat is stream-bounded and preserved");
  await writeFile(file, document(Array.from({ length: 50000 }, (_, index) => event("2026-11-28T00:00:00.000Z", "page_view", index))));
  const capped = await readChicagoShotsWebsiteSeries(file, new Date(NOW)); equal(capped.days[0]!.counts.page_view, 50000); equal(capped.coverage.atCapacity, true);
  await writeFile(file, document(Array.from({ length: 50001 }, (_, index) => event("2026-11-28T00:00:00.000Z", "page_view", index))));
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  await writeFile(file, document([])); const empty = await readChicagoShotsWebsiteSeries(file, new Date(NOW)); equal(empty.days, []); equal([empty.coverage.partial, empty.coverage.lastEventAt], [true, null]);
  await writeFile(file, document([rows[0]!])); const stale = await readChicagoShotsWebsiteSeries(file, new Date(NOW)); equal(stale.days, []); equal(stale.coverage.lastEventAt, rows[0]!.at);
  await writeFile(file, document([event("2026-11-29T11:00:00Z"), event("2026-11-29T11:00:00.999Z")])); const fractional = await readChicagoShotsWebsiteSeries(file, new Date(NOW));
  equal([fractional.days[0]!.recordedAt, fractional.coverage.lastEventAt], ["2026-11-29T11:00:00.999Z", "2026-11-29T11:00:00.999Z"], "Timestamps are ordered by time across valid fractional precision");

  await seed(); const hardlink = join(root, "hardlink.json"); await link(file, hardlink);
  await rejects(readChicagoShotsWebsiteSeries(file, new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE"); await unlink(hardlink);
  const aliasRoot = join(root, "alias"), targetRoot = join(root, "canonical-private"); await mkdir(targetRoot); await writeFile(join(targetRoot, "events.json"), document(rows));
  await symlink(targetRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
  await rejects(readChicagoShotsWebsiteSeries(join(aliasRoot, "events.json"), new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  for (const area of ["app", "assets", "downloads", "support", "phantomstore"]) await rejects(readChicagoShotsWebsiteSeries(join(repo, area, "fixture-cs-events-must-not-exist.json"), new Date(NOW)), "CHICAGOSHOTS_WEBSITE_UNAVAILABLE");

  const readSeries = async (selected?: string, at?: Date) => { sourceReads++; return readChicagoShotsWebsiteSeries(selected, at); }, options = { file, now, loadCurrentSession, readSeries }, factory = createChicagoShotsWebsiteAnalytics(options);
  equal(factory.analyticsAdaptersFactory({ ...actor(), tenantId: B }), []); equal(sourceReads, 0, "Other workspaces never load ChicagoShots storage");
  const adapter = factory.analyticsAdaptersFactory(actor())[0]!, candidates = await adapter.candidates(A);
  equal(candidates.length, 4); equal(sourceReads, 0, "Candidates require membership but do not read visitor data");
  equal(candidates.map(row => row.definition.metric), ["page_view", "cta_click", "inquiry_start", "inquiry_submit"]);
  ok(candidates.every(row => row.unit === "count" && row.definition.semantics === "daily_total" && row.description.includes("not confirmed bookings")), "Fixed typed definitions describe browser signals honestly");
  const definition = candidates[0]!.definition;
  for (const allowed of ["owner", "admin", "member", "client"]) { role = allowed; equal((await adapter.read(A, definition)).points.map(point => point.value), [1, 0, 0]); } role = "owner";
  for (const denied of ["viewer", "retired"]) { role = denied; await rejects(adapter.read(A, definition), "ANALYTICS_SOURCE_AUTHORITY"); equal(await adapter.candidates(A), []); } role = "owner";
  expired = true; await rejects(adapter.read(A, definition), "ANALYTICS_SOURCE_AUTHORITY"); expired = false;
  duplicateMembership = true; await rejects(adapter.read(A, definition), "ANALYTICS_SOURCE_AUTHORITY"); duplicateMembership = false;
  wrongIdentity = true; await rejects(adapter.read(A, definition), "ANALYTICS_SOURCE_AUTHORITY"); wrongIdentity = false;
  await rejects(adapter.read(B, definition), "ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE");
  for (const patch of [{ metric: "buyers" }, { metric: "sports_opening_click" }, { reference: "https://example.test/" }, { bindingVersion: "wrong" }, { semantics: "snapshot" }]) await rejects(adapter.read(A, { ...definition, ...patch } as typeof definition), "ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE");
  const mutableActor = actor(), mutableDefinition = structuredClone(definition), snapshotAdapter = factory.analyticsAdaptersFactory(mutableActor)[0]!;
  const capturedRead = snapshotAdapter.read(A, mutableDefinition); mutableActor.tenantId = B; mutableActor.userId = "different-user"; mutableDefinition.metric = "inquiry_submit";
  equal((await capturedRead).points.map(point => point.value), [1, 0, 0], "Caller-owned actor and metric cannot relabel an in-flight read");
  const lateRevoke = createChicagoShotsWebsiteAnalytics({ ...options, readSeries: async (...args) => { const result = await readSeries(...args); role = "viewer"; return result; } }).analyticsAdaptersFactory(actor())[0]!;
  await rejects(lateRevoke.read(A, definition), "ANALYTICS_SOURCE_AUTHORITY"); role = "owner";
  const mutableOptions = { ...options }, capturedFactory = createChicagoShotsWebsiteAnalytics(mutableOptions); mutableOptions.readSeries = async () => { throw new Error(marker); }; mutableOptions.file = "https://example.test/";
  equal((await capturedFactory.analyticsAdaptersFactory(actor())[0]!.read(A, definition)).points[0]!.value, 1, "Runtime adapter configuration is captured");
  for (const corrupt of [(value: ChicagoShotsWebsiteSeries) => ({ ...value, tenantId: B }), (value: ChicagoShotsWebsiteSeries) => ({ ...value, privateVisitor: visitor }),
    (value: ChicagoShotsWebsiteSeries) => ({ ...value, window: { ...value.window, startDate: "2026-10-30", endDate: "2026-11-28" } }),
    (value: ChicagoShotsWebsiteSeries) => ({ ...value, days: [...value.days, value.days[0]!] }),
    (value: ChicagoShotsWebsiteSeries) => ({ ...value, coverage: { ...value.coverage, lastEventAt: null } })]) {
    const invalid = createChicagoShotsWebsiteAnalytics({ ...options, readSeries: async () => corrupt(actual) as ChicagoShotsWebsiteSeries }).analyticsAdaptersFactory(actor())[0]!;
    await rejects(invalid.read(A, definition), "ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE");
  }
  const rejectedClock = createChicagoShotsWebsiteAnalytics({ ...options, now: () => Number.MAX_SAFE_INTEGER }).analyticsAdaptersFactory(actor())[0]!;
  await rejects(rejectedClock.read(A, definition), "ANALYTICS_SOURCE_WEBSITE_UNAVAILABLE");

  const peerDefinition = { kind: "linked" as const, adapterId: "fixture-peer", reference: "recorded-fact", metric: "count", bindingVersion: "fixture-v1", semantics: "daily_total" as const },
    peer: AnalyticsSourceAdapter = { id: "fixture-peer", candidates: async tenant => [{ id: analyticsCandidateId(tenant, peerDefinition), label: "Independent recorded source", description: "Synthetic cached source", unit: "count", definition: peerDefinition }],
      read: async () => ({ points: [{ date: "2026-11-28", value: 9, recordedAt: new Date(NOW).toISOString(), provenance: "linked" }], observedAt: new Date(NOW).toISOString(), partial: false, detail: "Independent cached source" }) };
  const manager = (): AccessSession => ({ id: "db:" + sessionId, label: "Fixture manager", userId, authSessionId: sessionId, role: "client", canManageAccess: false, orgId: A,
    memberships: [{ orgId: A, orgName: A, role: "owner" }, { orgId: B, orgName: B, role: "owner" }] });
  registerAnalyticsSourceRoutes(app, { root: analyticsRoot, now, canWrite: () => true, loadCurrentSession, businessRecords: async () => [],
    authorize: request => request.headers["x-fixture-auth"] === "legacy" ? { ...manager(), id: "legacy-api-key" } : manager(),
    additionalAdaptersFactory: selected => [...factory.analyticsAdaptersFactory(selected), peer] });
  const url = "/api/business-workspaces/analytics/sources", inject = (method: "GET" | "POST" | "PATCH" | "PUT", path = "", payload?: object, tenantId = A, legacy = false) => app.inject({ method, url: url + path,
    headers: { "x-phantomforce-business": tenantId, origin: "https://app.phantomforce.online", ...(legacy ? { "x-fixture-auth": "legacy" } : {}) }, ...(payload === undefined ? {} : { payload }) });
  let response = await inject("GET"); equal(response.statusCode, 200); const choices = response.json().candidates;
  ok(choices.some((row: { label: string }) => row.label === "Projects · saved records") && choices.some((row: { label: string }) => row.label === "Independent recorded source"), "Default and peer adapters survive registration");
  const choice = choices.find((row: { id: string }) => row.id === candidates[0]!.id)!;
  response = await inject("POST", "", { label: "My measured browser signals", kind: "linked", candidateId: choice.id, idempotencyKey: "fixture-link-once" }); equal(response.statusCode, 201);
  const linkedId = response.json().source.id; equal(response.json().source.points, []);
  response = await inject("POST", "", { label: "Independent cached count", kind: "linked", candidateId: analyticsCandidateId(A, peerDefinition) }); equal(response.statusCode, 201); const peerId = response.json().source.id;
  response = await inject("POST", "", { label: "My reviewed manual facts", kind: "manual", semantics: "daily_total" }); equal(response.statusCode, 201); const manualId = response.json().source.id;
  response = await inject("PUT", `/${manualId}/points/2026-11-28`, { expectedVersion: 1, value: 7, note: "Reviewed local value" }); equal(response.statusCode, 200);
  response = await inject("GET"); equal(response.statusCode, 200); const projected = response.json().sources.find((row: { id: string }) => row.id === linkedId);
  equal(projected.points.map((point: { value: number }) => point.value), [1, 0, 0]); equal(projected.coverage.partial, true); equal(projected.coverage.state, "linked");
  ok(projected.coverage.detail.includes("today is partial") && projected.coverage.detail.includes("Missing dates are unavailable"), "Coverage is explicit in the actual HTTP projection");
  const saved = JSON.parse(await readFile(analyticsSourceDocumentPath(A, analyticsRoot), "utf8"));
  equal(saved.sources.find((row: { id: string }) => row.id === linkedId).points, [], "Linked daily rows never enter generic persisted documents");
  ok(!JSON.stringify(saved).includes(visitor) && !JSON.stringify(saved).includes(marker) && rows.every(row => !JSON.stringify(saved).includes(row.id)), "No visitor/event/campaign identifier is copied to analytics storage");
  response = await inject("PUT", `/${linkedId}/points/2026-11-28`, { expectedVersion: 1, value: 99 }); equal(response.statusCode, 409);
  response = await inject("POST", "", { label: "Forbidden cross-workspace source", kind: "linked", candidateId: choice.id }, B); equal(response.statusCode, 400);
  const readsBeforeOther = sourceReads; response = await inject("GET", "", undefined, B); equal(response.statusCode, 200); equal(sourceReads, readsBeforeOther);
  ok(!response.body.includes("ChicagoShots website") && !response.body.includes(marker), "Other workspaces receive no ChicagoShots candidates or private metadata");
  response = await inject("GET", "", undefined, A, true); equal(response.statusCode, 403);
  await writeFile(file, "malformed-" + marker); response = await inject("GET"); equal(response.statusCode, 200); const degraded = response.json().sources;
  equal(degraded.find((row: { id: string }) => row.id === linkedId).coverage.state, "unavailable"); equal(degraded.find((row: { id: string }) => row.id === linkedId).points, []);
  equal(degraded.find((row: { id: string }) => row.id === manualId).points[0].value, 7); equal(degraded.find((row: { id: string }) => row.id === peerId).points[0].value, 9);
  ok(!response.body.includes(marker), "Source failure preserves unrelated rows without exposing storage errors");
  await seed(); await writeFile(file, document([...rows, event("2026-11-29T12:00:00.000Z")])); response = await inject("GET");
  equal(response.json().sources.find((row: { id: string }) => row.id === linkedId).points.at(-1).value, 1, "A later request reads current data without a cross-request aggregate cache");
  role = "member"; response = await inject("GET"); equal(response.statusCode, 200); equal(response.json().canManage, false);
  response = await inject("POST", "", { label: "Not allowed", kind: "manual" }); equal(response.statusCode, 403); role = "owner";
  expired = true; response = await inject("GET"); equal(response.statusCode, 403); expired = false;
  for (const name of await readdir(analyticsRoot)) { const contents = await readFile(join(analyticsRoot, name), "utf8"); ok(!contents.includes(visitor) && !contents.includes(marker) && rows.every(row => !contents.includes(row.id)), "Every generic analytics artifact is free of raw browser identifiers"); }
  equal(providerReads, 0, "Reader, candidates, GET and linked-source mutations make zero provider/network calls");
  console.log(`ChicagoShots website analytics: ${checks} bounded reader, actor, sparse coverage and actual HTTP/persistence checks passed.`);
} finally {
  fs.open = originalOpen; syncBuiltinESMExports(); globalThis.fetch = originalFetch; await app.close();
  if (!resolve(root).startsWith(resolve(tmpdir()))) throw new Error("Unsafe fixture cleanup target"); await rm(root, { recursive: true, force: true });
}
