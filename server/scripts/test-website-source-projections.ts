/** Actual Analytics HTTP/store plus canonical first-party installation store.
 * Synthetic workspaces/sessions/events only; no domains or accounts are queried. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { analyticsCandidateId, type AnalyticsSourceAdapter } from "../src/business-workspaces/analytics-source-projections.js";
import { analyticsSourceDocumentPath } from "../src/business-workspaces/analytics-source-store.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { createWorkspaceWebsiteAnalytics } from "../src/business-workspaces/website-source-projections.js";
import * as websites from "../src/business-workspaces/website-source-store.js";
import { createWorkspaceIntake, patchWorkspaceIntake } from "../src/business-workspaces/workspace-intake-store.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-website-projections-")), root = join(temporary, "websites"), analyticsRoot = join(temporary, "analytics"), intakeRoot = join(temporary, "intake");
const A = "hot-flash-docs", B = "gridiron-queens", userId = "synthetic-site-manager", sessionId = "synthetic-website-current-session", prefix = "/api/business-workspaces/analytics/sources";
let at = Date.parse("2026-11-27T11:00:00.000Z"), role = "owner", member = true, wrongIdentity = false, duplicateMembership = false, providerCalls = 0, checks = 0;
const now = () => at, equal = (a: unknown, b: unknown, message = "") => { assert.deepEqual(a, b, message); checks++; }, check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const session = (): AccessSession => ({
  id: "db:" + sessionId, authSessionId: sessionId, userId, label: "Synthetic manager", role: "client", canManageAccess: false,
  memberships: [{ orgId: A, orgName: "Synthetic one", role: "owner" }, { orgId: B, orgName: "Synthetic two", role: "owner" }],
});
let onCurrentRead: (() => Promise<void> | void) | null = null;
const loadCurrentSession = async (id: string): Promise<AccessSession | undefined> => {
  const action = onCurrentRead; if (action) { onCurrentRead = null; await action(); }
  if (!member || id !== sessionId) return undefined;
  return { ...session(), ...(wrongIdentity ? { userId: "different-current-user" } : {}), memberships: [
    { orgId: A, orgName: "Synthetic one", role: role as "owner" },
    { orgId: B, orgName: "Synthetic two", role: role as "owner" },
    ...(duplicateMembership ? [{ orgId: A, orgName: "Duplicate", role: "member" as const }] : []),
  ] };
};
const actor = () => ({ tenantId: A, userId, authSessionId: sessionId });
const options = { root, intakeRoot, now, loadCurrentSession }, factory = createWorkspaceWebsiteAnalytics(options);
const peerDefinition = { kind: "linked" as const, adapterId: "independent-fixture", reference: "saved-record", metric: "count", bindingVersion: "fixture-v1", semantics: "daily_total" as const };
const peer: AnalyticsSourceAdapter = {
  id: "independent-fixture",
  async candidates(tenant) { return [{ id: analyticsCandidateId(tenant, peerDefinition), label: "Independent records", description: "Saved local records", unit: "count", definition: peerDefinition }]; },
  async read() { return { points: [{ date: "2026-11-29", value: 7, provenance: "linked", recordedAt: new Date(at).toISOString() }], observedAt: new Date(at).toISOString(), partial: false, detail: "Independent fixture records" }; },
};
const app = Fastify({ logger: false });
let afterPrepared: (() => Promise<void> | void) | null = null, legacyLogin = false;
registerAnalyticsSourceRoutes(app, {
  root: analyticsRoot, now, canWrite: () => true, businessRecords: async () => [],
  authorize: () => legacyLogin ? { ...session(), id: "legacy-api-key", userId: undefined, authSessionId: undefined } : session(),
  loadCurrentSession,
  additionalAdaptersFactory: selected => [...factory.analyticsAdaptersFactory(selected).map(adapter => ({
    ...adapter, async prepareView() {
      const fence = await adapter.prepareView!();
      if (afterPrepared) { const action = afterPrepared; afterPrepared = null; onCurrentRead = action; }
      return fence;
    },
  })), peer],
});
async function request(method: "GET" | "POST" | "PATCH" | "PUT", payload?: object, suffix = "", tenant = A) {
  return app.inject({ method, url: prefix + suffix, headers: { "x-phantomforce-business": tenant, origin: "https://app.phantomforce.online" }, ...(payload === undefined ? {} : { payload }) });
}
const originalFetch = globalThis.fetch;
const originalOpen = fs.open;
let aggregateReads = 0;
fs.open = (async (...args: Parameters<typeof fs.open>) => {
  if (String(args[0]) === websites.websiteSourceDocumentPath(A, root) && typeof args[1] === "number") aggregateReads++;
  return originalOpen(...args);
}) as typeof fs.open;
syncBuiltinESMExports();
globalThis.fetch = (async () => { providerCalls++; throw Error("Network forbidden in website fixture"); }) as typeof fetch;
const stored = () => readFile(analyticsSourceDocumentPath(A, analyticsRoot), "utf8");
async function run() {
  await app.ready();
  const sourceOptions = { root, intakeRoot, now, actorId: userId, authorize: async (_action: "read" | "manage") => true as const, allowLoopbackOrigins: false as const };
  const intakeOptions = { root: intakeRoot, now, authorize: async () => true };
  const createdForm = await createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: randomUUID() }, intakeOptions);
  await patchWorkspaceIntake(A, { expectedVersion: createdForm.form.version, enabled: true }, intakeOptions);
  const create = async (tenant = A, origin = "https://synthetic-site.example", label = "Synthetic site") =>
    (await websites.createWebsiteSource(tenant, { expectedVersion: 0, idempotencyKey: randomUUID(), label, origin, contactEnabled: tenant === A }, sourceOptions)).installation;
  let installation = await create();
  const stableId = installation.installationId, firstPublicId = installation.publicId;
  installation = await websites.patchWebsiteSource(A, installation.id, { expectedVersion: installation.version, enabled: true }, sourceOptions);
  const event = (kind: "page_view" | "contact_open", tenant = A, selected = installation) =>
    websites.receiveWebsiteSourceEvent(tenant, selected.publicId, { eventId: randomBytes(32).toString("base64url"), event: kind }, { root, intakeRoot, origin: selected.origin, now, allowLoopbackOrigins: false });
  at = Date.parse("2026-11-27T12:00:00.000Z");
  await event("page_view"); await event("page_view"); await event("contact_open");
  at = Date.parse("2026-11-29T12:00:00.000Z"); await event("contact_open");
  at = Date.parse("2026-11-30T15:00:00.000Z"); await event("page_view");
  let other = await create(B, "https://other-synthetic.example", "Other workspace site");
  other = await websites.patchWebsiteSource(B, other.id, { expectedVersion: other.version, enabled: true }, sourceOptions);
  await event("page_view", B, other);

  const adapter = factory.analyticsAdaptersFactory(actor())[0]!;
  const candidates = await adapter.candidates(A);
  equal(candidates.length, 2); equal(adapter.requiresManagement, false);
  check(candidates.every(row => row.definition.reference === stableId && row.unit === "count" && row.definition.semantics === "daily_total"), "Every fixed metric uses the immutable installation identity");
  check(!JSON.stringify(candidates).includes(firstPublicId) && !JSON.stringify(candidates).includes(installation.origin), "Candidate metadata excludes the public capability and origin");
  const pageCandidate = candidates.find(row => row.definition.metric === "page_view")!, contactCandidate = candidates.find(row => row.definition.metric === "contact_open")!;
  equal(await adapter.resolveCandidate!(B, pageCandidate.id), null, "Another workspace cannot resolve this opaque ID");
  equal((await adapter.resolveCandidate!(A, pageCandidate.id))?.definition, pageCandidate.definition);
  equal((await adapter.read(A, pageCandidate.definition)).points.map(point => [point.date, point.value]), [["2026-11-27", 2], ["2026-11-29", 0], ["2026-11-30", 1]], "Sparse dates preserve actual zero on an observed day without inventing missing days");
  equal((await adapter.read(A, contactCandidate.definition)).points.map(point => point.value), [1, 1, 0]);
  for (const allowed of ["owner", "admin", "member", "client"]) {
    role = allowed; const own = factory.analyticsAdaptersFactory(actor())[0]!;
    equal((await own.candidates(A)).length, 2, "Current workspace read role: " + allowed);
  }
  role = "owner";
  for (const invalid of ["viewer", "former-member"]) {
    role = invalid; equal(await factory.analyticsAdaptersFactory(actor())[0]!.candidates(A), []);
  }
  role = "owner"; duplicateMembership = true; equal(await factory.analyticsAdaptersFactory(actor())[0]!.candidates(A), []); duplicateMembership = false;
  wrongIdentity = true; equal(await factory.analyticsAdaptersFactory(actor())[0]!.candidates(A), []); wrongIdentity = false;
  member = false; equal(await factory.analyticsAdaptersFactory(actor())[0]!.candidates(A), []); member = true;
  const raw = actor(), capture = factory.analyticsAdaptersFactory(raw)[0]!; raw.tenantId = B; raw.userId = "different-user";
  equal((await capture.candidates(A))[0]!.definition.reference, stableId, "Caller-owned actor cannot relabel an issued adapter");
  for (const patch of [{ metric: "unique_people" }, { reference: firstPublicId }, { reference: "https://untrusted.example" }, { bindingVersion: "new-version" }, { semantics: "snapshot" }]) {
    await assert.rejects(adapter.read(A, { ...pageCandidate.definition, ...patch } as typeof pageCandidate.definition)); checks++;
  }

  let response = await request("GET"); equal(response.statusCode, 200);
  const choiceIds = response.json().candidates.map((row: { id: string }) => row.id);
  check(choiceIds.includes(pageCandidate.id) && choiceIds.includes(analyticsCandidateId(A, peerDefinition)), "Default and independent adapters remain available");
  response = await request("POST", { kind: "linked", label: "My page signals", candidateId: pageCandidate.id, idempotencyKey: "synthetic-page-chart" });
  equal(response.statusCode, 201); const pageId = response.json().source.id;
  equal(response.json().source.definition.reference, stableId); equal(response.json().source.points, []);
  response = await request("POST", { kind: "linked", label: "My contact signals", candidateId: contactCandidate.id }); equal(response.statusCode, 201); const contactId = response.json().source.id;
  response = await request("POST", { kind: "linked", label: "Independent count", candidateId: analyticsCandidateId(A, peerDefinition) }); equal(response.statusCode, 201); const peerId = response.json().source.id;
  response = await request("POST", { label: "Reviewed manual value", unit: "count" }); equal(response.statusCode, 201); const manualId = response.json().source.id;
  equal((await request("PUT", { expectedVersion: 1, value: 11 }, "/" + manualId + "/points/2026-11-29")).statusCode, 200);
  const source = (payload: any, id = pageId) => payload.sources.find((row: { id: string }) => row.id === id);
  const read = async () => { const result = await request("GET"); equal(result.statusCode, 200); return result.json(); };
  const independent = (payload: any) => { equal(source(payload, peerId).points[0].value, 7); equal(source(payload, manualId).points[0].value, 11); };
  const beforeAggregateReads = aggregateReads;
  let payload = await read();
  equal(aggregateReads - beforeAggregateReads, 1, "Both saved metrics, exact resolution, picker and final fence share one canonical aggregate read");
  equal(source(payload).points.map((point: { value: number }) => point.value), [2, 0, 1]);
  equal(source(payload, contactId).points.map((point: { value: number }) => point.value), [1, 1, 0]);
  check(source(payload).coverage.partial && source(payload).coverage.detail.includes("never zero-filled") && source(payload).coverage.detail.includes("not unique visitors"), "HTTP coverage describes browser signals honestly");
  let disk = JSON.parse(await stored());
  check(disk.sources.filter((row: { definition: { kind: string } }) => row.definition.kind === "linked").every((row: { points: unknown[] }) => row.points.length === 0), "Generic chart files never retain linked daily values");
  check(!JSON.stringify(disk).includes(firstPublicId) && !JSON.stringify(disk).includes(installation.origin), "Chart persistence excludes public collection capabilities and origin");
  const baseline = source(payload).points;
  afterPrepared = async () => { await event("page_view"); };
  payload = await read(); equal(source(payload).points, baseline, "A real concurrent event append preserves the exact issued as-of response");
  payload = await read(); equal(source(payload).points.at(-1).value, 2, "A later request observes the accepted appended signal");

  afterPrepared = async () => { installation = await websites.patchWebsiteSource(A, installation.id, { expectedVersion: installation.version, enabled: false }, sourceOptions); };
  payload = await read(); equal(source(payload).coverage.state, "unavailable"); equal(source(payload).points, []); independent(payload);
  payload = await read(); equal(source(payload).points.at(-1).value, 2); check(source(payload).coverage.detail.includes("paused"), "Paused installations retain only their exact saved history");
  const beforeRotate = installation;
  installation = await websites.rotateWebsiteSourcePublicId(A, installation.id, { expectedVersion: installation.version }, sourceOptions);
  equal(installation.installationId, stableId); check(installation.publicId !== beforeRotate.publicId, "Public collection key rotates independently of chart identity");
  payload = await read(); equal(source(payload).definition.reference, stableId); equal(source(payload).points.at(-1).value, 2);
  check(payload.candidates.some((row: { id: string }) => row.id === pageCandidate.id), "Public-ID rotation preserves the exact candidate hash");
  afterPrepared = () => { role = "member"; };
  payload = await read(); equal(payload.canManage, false); equal(source(payload).points.at(-1).value, 2, "Late demotion to current member keeps member-readable aggregates"); independent(payload);
  equal((await request("POST", { kind: "linked", label: "Cannot write", candidateId: pageCandidate.id })).statusCode, 403); role = "owner";
  afterPrepared = () => { member = false; }; response = await request("GET"); equal(response.statusCode, 403); check(!response.body.includes(stableId), "Lost current membership denies the complete private response"); member = true;
  legacyLogin = true; equal((await request("GET")).statusCode, 403); legacyLogin = false;
  const beforeWrong = await stored(); equal((await request("POST", { kind: "linked", label: "Wrong workspace", candidateId: pageCandidate.id }, "", B)).statusCode, 400); equal(await stored(), beforeWrong);
  afterPrepared = async () => { await websites.removeWebsiteSource(A, installation.id, { expectedVersion: installation.version }, sourceOptions); };
  payload = await read(); equal(source(payload).points, []); equal(source(payload).coverage.state, "unavailable"); independent(payload);
  const replacement = await create(A, installation.origin, "Replacement at the same origin");
  check(replacement.installationId !== stableId && replacement.publicId !== installation.publicId, "A recreated website receives a new immutable installation identity");
  payload = await read(); equal(source(payload).points, []); equal(source(payload).coverage.state, "unavailable");
  check(!payload.candidates.some((row: { id: string }) => row.id === pageCandidate.id), "A replacement never revives or retargets the removed chart");
  equal((await request("POST", { kind: "linked", label: "Cannot revive", candidateId: pageCandidate.id })).statusCode, 400);
  const replacementCandidate = payload.candidates.find((row: { label: string }) => row.label.includes("Replacement") && row.label.includes("Page-view"));
  check(Boolean(replacementCandidate) && replacementCandidate.id !== pageCandidate.id, "Replacement is offered as an explicit independent source");
  const cross = (await request("GET", undefined, "", B)).json();
  check(!JSON.stringify(cross).includes(stableId) && !cross.candidates.some((row: { id: string }) => row.id === replacementCandidate.id), "Other workspaces never inherit these installation references");
  disk = JSON.parse(await stored());
  check(disk.sources.filter((row: { definition: { kind: string } }) => row.definition.kind === "linked").every((row: { points: unknown[] }) => row.points.length === 0), "GET/lifecycle changes never copy private signal values into generic chart storage");
  const loopbackRoot = join(temporary, "explicit-loopback-fixture");
  await websites.createWebsiteSource(A, { expectedVersion: 0, idempotencyKey: "synthetic-explicit-loopback", label: "Loopback fixture only", origin: "http://127.0.0.1:32123", contactEnabled: false },
    { ...sourceOptions, root: loopbackRoot, allowLoopbackOrigins: true });
  equal(await createWorkspaceWebsiteAnalytics({ ...options, root: loopbackRoot }).analyticsAdaptersFactory(actor())[0]!.candidates(A), [], "Production-default projection rejects HTTP loopback configuration");
  equal((await createWorkspaceWebsiteAnalytics({ ...options, root: loopbackRoot, allowLoopbackOrigins: true }).analyticsAdaptersFactory(actor())[0]!.candidates(A)).length, 2, "Only an explicit trusted fixture option accepts loopback configuration");
  equal(providerCalls, 0);
  console.log(JSON.stringify({ ok: true, suite: "website-source-projections", checks, actualFastify: true, actualStores: true, syntheticEventsOnly: true, providerReads: 0 }));
}
try {
  await run();
} finally {
  globalThis.fetch = originalFetch; fs.open = originalOpen; syncBuiltinESMExports(); await app.close();
  const target = resolve(temporary); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.split(sep).at(-1)!.startsWith("pf-website-projections-"));
  await rm(target, { recursive: true, force: true });
}
