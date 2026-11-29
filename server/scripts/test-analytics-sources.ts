import assert from "node:assert/strict";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { analyticsSourceDocumentPath, createAnalyticsSource, importAnalyticsSources, listAnalyticsSources, patchAnalyticsSource, putAnalyticsSourcePoint, type AnalyticsSourceStoreOptions } from "../src/business-workspaces/analytics-source-store.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { analyticsCandidateId, createAnalyticsSourceProjectors } from "../src/business-workspaces/analytics-source-projections.js";
import { createBusinessRecord, listBusinessRecords } from "../src/business-workspaces/business-records.js";

const tenantA = "hot-flash-docs", tenantB = "gridiron-queens", at = Date.parse("2026-11-29T18:00:00Z");
const options = (root: string): AnalyticsSourceStoreOptions => ({ root, now: () => at, authorize: () => true });
const input = (extra = {}) => ({ label: "Manual audience snapshot", unit: "count", definition: { kind: "manual" }, ...extra });
if (process.argv[2] === "--cas-child") {
  try { await putAnalyticsSourcePoint(tenantA, process.argv[4], "2026-11-28", { expectedVersion: Number(process.argv[5]), value: 7 }, "fixture-owner", options(process.argv[3])); process.stdout.write("saved"); }
  catch (error) { if ((error as { code?: string }).code === "ANALYTICS_SOURCE_CONFLICT") process.stdout.write("conflict"); else throw error; }
} else {
  let checks = 0;
  const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
  const equals = (left: unknown, right: unknown) => { assert.deepEqual(left, right); checks++; };
  async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code); checks++; }
  const root = await mkdtemp(join(tmpdir(), "pf-analytics-sources-")), storeRoot = join(root, "sources"), recordsRoot = join(root, "records"), opts = options(storeRoot);
  const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("Real network forbidden in analytics fixtures."); }) as typeof fetch;
  const sessionId = "fixture-analytics-login-session", owner: AccessSession = { id: "db:" + sessionId, label: "Fixture", userId: "fixture-owner", authSessionId: sessionId, role: "client", canManageAccess: false, subscriptionActive: true, orgId: tenantA, memberships: [{ orgId: tenantA, orgName: "Fixture HFD", role: "owner" }, { orgId: tenantB, orgName: "Fixture GQ", role: "owner" }] };
  let role: "owner" | "member" = "owner", expired = false, paid = true, revokeDuringProjection = false;
  const adapterActors: Array<{ tenantId: string; userId: string; authSessionId: string }> = [], app = Fastify();
  registerAnalyticsSourceRoutes(app, { root: storeRoot, now: () => at, allowedOrigins: ["https://fixture.example"], authorize: (_request, _reply) => ({ ...owner }), canWrite: () => paid,
    loadCurrentSession: async id => expired || id !== sessionId ? undefined : { ...owner, memberships: owner.memberships!.map(row => ({ ...row, role })) },
    businessRecords: async tenant => { if (revokeDuringProjection) { expired = true; } return listBusinessRecords(tenant, recordsRoot); },
    additionalAdaptersFactory: actor => { adapterActors.push({ ...actor }); return []; },
  });
  await app.ready();
  const prefix = "/api/business-workspaces/analytics/sources";
  const inject = (method: "GET" | "POST" | "PATCH" | "PUT", path = "", payload?: unknown, tenant = tenantA) => app.inject({ method, url: prefix + path, headers: { "x-phantomforce-business": tenant, origin: "https://fixture.example" }, ...(payload === undefined ? {} : { payload }) });
  async function child(id: string, version: number) { return new Promise<string>((resolveChild, reject) => { const job = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--cas-child", storeRoot, id, String(version)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let stdout = "", stderr = ""; job.stdout.on("data", value => stdout += value); job.stderr.on("data", value => stderr += value); job.on("error", reject); job.on("close", code => code === 0 ? resolveChild(stdout.trim()) : reject(new Error("Fixture child failed: " + stderr.slice(0, 200)))); }); }
  try {
    const repo = fileURLToPath(new URL("../../", import.meta.url));
    for (const area of ["app", "assets", "downloads", "support", "phantomstore"]) {
      const publicTarget = join(repo, area, "fixture-private-analytics-must-not-create");
      await rejects(createAnalyticsSource(tenantA, input(), "fixture-owner", options(publicTarget)), "ANALYTICS_SOURCE_PRIVATE_ROOT");
      await assert.rejects(lstat(publicTarget), { code: "ENOENT" }); checks++;
    }
    const savedEnvironment = process.env.PHANTOMFORCE_ANALYTICS_SOURCES_DIR;
    try { process.env.PHANTOMFORCE_ANALYTICS_SOURCES_DIR = join(repo, "app", "fixture-env-denied"); await rejects(listAnalyticsSources(tenantA, { now: () => at, authorize: () => true }), "ANALYTICS_SOURCE_PRIVATE_ROOT"); }
    finally { if (savedEnvironment === undefined) delete process.env.PHANTOMFORCE_ANALYTICS_SOURCES_DIR; else process.env.PHANTOMFORCE_ANALYTICS_SOURCES_DIR = savedEnvironment; }
    const publicAlias = join(root, "public-alias"); await symlink(join(repo, "app"), publicAlias, process.platform === "win32" ? "junction" : "dir");
    await rejects(listAnalyticsSources(tenantA, options(publicAlias)), "ANALYTICS_SOURCE_PRIVATE_ROOT"); await rejects(createAnalyticsSource(tenantA, input(), "fixture-owner", options(join(publicAlias, "fixture-alias-denied"))), "ANALYTICS_SOURCE_PRIVATE_ROOT");
    await assert.rejects(lstat(join(repo, "app", "fixture-alias-denied")), { code: "ENOENT" }); checks++;
    const canonicalPrivate = join(root, "durable-private"), privateAlias = join(root, "durable-private-link"); await mkdir(canonicalPrivate); await symlink(canonicalPrivate, privateAlias, process.platform === "win32" ? "junction" : "dir");
    const throughPrivateLink = await createAnalyticsSource(tenantB, input(), "fixture-owner", options(privateAlias)); equals((await listAnalyticsSources(tenantB, options(canonicalPrivate))).sources[0].id, throughPrivateLink.source.id);
    const secondPrivate = join(root, "second-private"), beforeRelink = await readFile(analyticsSourceDocumentPath(tenantB, canonicalPrivate), "utf8"); await mkdir(secondPrivate); let relinkChecks = 0;
    await rejects(patchAnalyticsSource(tenantB, throughPrivateLink.source.id, { expectedVersion: 1, label: "Must not follow a changed junction" }, "fixture-owner", { ...options(privateAlias), authorize: async () => { if (++relinkChecks === 3) { await rename(privateAlias, join(root, "original-private-link")); await symlink(secondPrivate, privateAlias, process.platform === "win32" ? "junction" : "dir"); } return true; } }), "ANALYTICS_SOURCE_PRIVATE_ROOT");
    equals(await readFile(analyticsSourceDocumentPath(tenantB, canonicalPrivate), "utf8"), beforeRelink); equals(await readdir(secondPrivate), []); check(!(await readdir(canonicalPrivate)).some(name => name.endsWith(".pending") || name.endsWith(".lock")), "Changed directory aliases leave no orphan payloads or locks.");
    const empty = await listAnalyticsSources(tenantA, opts); equals(empty.sources, []); await assert.rejects(stat(analyticsSourceDocumentPath(tenantA, storeRoot)), { code: "ENOENT" }); checks++;
    const malformedLink = { kind: "linked" as const, adapterId: "fixture-observations", reference: "fixture-resource", metric: "views", bindingVersion: "fixture-binding-1", semantics: "daily_total" as const };
    const linkedCalendar = (await createAnalyticsSource(tenantB, input({ definition: malformedLink }), "fixture-owner", options(join(root, "calendar")))).source;
    const malformedProjector = createAnalyticsSourceProjectors(tenantB, { additionalAdapters: [{ id: "fixture-observations", candidates: async tenant => [{ id: analyticsCandidateId(tenant, malformedLink), label: "Fixture observations", description: "Fixture", unit: "count", definition: malformedLink }], read: async () => ({ observedAt: new Date(at).toISOString(), detail: "Invalid fixture day", partial: false, points: [{ date: "2026-02-30", value: 1, provenance: "linked", recordedAt: new Date(at).toISOString() }] }) }] });
    const invalidCalendar = (await malformedProjector.project([linkedCalendar]))[0]; equals(invalidCalendar.coverage.state, "unavailable"); equals(invalidCalendar.points, []); check((await malformedProjector.listCandidates()).some(row => row.definition.adapterId === "business-records"), "Additional adapters preserve default stored-record links.");
    const created = await createAnalyticsSource(tenantA, input({ idempotencyKey: "fixture-create-key" }), "fixture-owner", opts); equals(created.source.definition, { kind: "manual", semantics: "snapshot" });
    equals((await createAnalyticsSource(tenantA, input({ idempotencyKey: "fixture-create-key" }), "fixture-owner", opts)).source.id, created.source.id);
    await rejects(createAnalyticsSource(tenantA, input({ idempotencyKey: "fixture-create-key", label: "Changed retry" }), "fixture-owner", opts), "ANALYTICS_SOURCE_CONFLICT");
    const zero = await putAnalyticsSourcePoint(tenantA, created.source.id, "2026-11-27", { expectedVersion: 1, value: 0 }, "fixture-owner", opts); equals(zero.point.value, 0);
    const negative = await putAnalyticsSourcePoint(tenantA, created.source.id, "2026-11-29", { expectedVersion: 2, value: -3, note: "Net change, recorded manually" }, "fixture-owner", opts); equals(negative.source.points.map(point => point.date), ["2026-11-27", "2026-11-29"]);
    await rejects(putAnalyticsSourcePoint(tenantA, created.source.id, "2026-11-28", { expectedVersion: 1, value: 9 }, "fixture-owner", opts), "ANALYTICS_SOURCE_CONFLICT");
    await rejects(putAnalyticsSourcePoint(tenantA, created.source.id, "2026-02-31", { expectedVersion: 3, value: 9 }, "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    await rejects(putAnalyticsSourcePoint(tenantA, created.source.id, "2026-11-30", { expectedVersion: 3, value: 9 }, "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    await rejects(patchAnalyticsSource(tenantA, created.source.id, { expectedVersion: 3, unit: "dollars" }, "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    await rejects(createAnalyticsSource(tenantA, input({ unit: "percent", definition: { kind: "manual", semantics: "daily_total" } }), "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    const correction = await putAnalyticsSourcePoint(tenantA, created.source.id, "2026-11-27", { expectedVersion: 3, value: 2 }, "fixture-owner", opts); equals(correction.source.points.length, 2); equals(correction.point.value, 2);
    const races = await Promise.all([child(created.source.id, 4), child(created.source.id, 4), child(created.source.id, 4)]); equals(races.filter(result => result === "saved").length, 1); equals(races.filter(result => result === "conflict").length, 2);
    const current = (await listAnalyticsSources(tenantA, opts)).sources[0]; equals(current.version, 5);
    const file = analyticsSourceDocumentPath(tenantA, storeRoot), originalFile = await readFile(file, "utf8"), hardlink = join(root, "hardlink-copy"); await link(file, hardlink);
    await rejects(listAnalyticsSources(tenantA, opts), "ANALYTICS_SOURCE_STORAGE"); equals(await readFile(file, "utf8"), originalFile); await unlink(hardlink);
    const leafAliasRoot = join(root, "leaf-alias"); await mkdir(leafAliasRoot); const leafAlias = join(leafAliasRoot, basename(file));
    // Directory/junction leaves are rejected before any body is opened, even if
    // the directory contains valid-looking documents belonging to this tenant.
    await symlink(storeRoot, leafAlias, process.platform === "win32" ? "junction" : "dir"); await rejects(listAnalyticsSources(tenantA, options(leafAliasRoot)), "ANALYTICS_SOURCE_STORAGE");
    let changeChecks = 0; const changedFile = JSON.parse(originalFile); changedFile.sources[0].label = "Externally changed fixture source"; const changedBytes = JSON.stringify(changedFile);
    await rejects(patchAnalyticsSource(tenantA, current.id, { expectedVersion: 5, label: "Must not replace filesystem change" }, "fixture-owner", { ...opts, authorize: async () => { if (++changeChecks === 3) await writeFile(file, changedBytes); return true; } }), "ANALYTICS_SOURCE_CONFLICT"); equals(await readFile(file, "utf8"), changedBytes); await writeFile(file, originalFile);
    const beforeDenied = await readFile(analyticsSourceDocumentPath(tenantA, storeRoot), "utf8"); let permits = 0;
    await rejects(patchAnalyticsSource(tenantA, current.id, { expectedVersion: 5, label: "Must not save" }, "fixture-owner", { ...opts, authorize: () => { if (++permits >= 3) throw Object.assign(new Error("Denied"), { code: "fixture-denied" }); return true; } }), "fixture-denied");
    equals(await readFile(analyticsSourceDocumentPath(tenantA, storeRoot), "utf8"), beforeDenied);
    const archived = await patchAnalyticsSource(tenantA, current.id, { expectedVersion: 5, archived: true }, "fixture-owner", opts); equals(archived.points.length, 3);
    await rejects(putAnalyticsSourcePoint(tenantA, current.id, "2026-11-29", { expectedVersion: 6, value: 2 }, "fixture-owner", opts), "ANALYTICS_SOURCE_READ_ONLY");
    await patchAnalyticsSource(tenantA, current.id, { expectedVersion: 6, archived: false }, "fixture-owner", opts);
    const migration = { reviewed: true, idempotencyKey: "fixture-import-1", sources: [{ legacyId: "workspace:browser-one", label: "Browser source", unit: "dollars", points: [{ date: "2026-11-28", value: 0 }] }] };
    const imported = await importAnalyticsSources(tenantA, migration, "fixture-owner", opts); equals(imported.created, 1); equals(imported.sources[0].points[0].provenance, "browser_import");
    equals((await importAnalyticsSources(tenantA, migration, "fixture-owner", opts)).created, 0);
    await rejects(importAnalyticsSources(tenantA, { ...migration, sources: [{ ...migration.sources[0], points: [{ date: "2026-11-28", value: 3 }] }] }, "fixture-owner", opts), "ANALYTICS_SOURCE_CONFLICT");
    await rejects(importAnalyticsSources(tenantA, { ...migration, reviewed: false }, "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    const beforeBadBatch = await readFile(analyticsSourceDocumentPath(tenantA, storeRoot), "utf8");
    await rejects(importAnalyticsSources(tenantA, { reviewed: true, idempotencyKey: "bad-batch", sources: [{ legacyId: "good", label: "Good", unit: "count", points: [] }, { legacyId: "bad", label: "Bad", unit: "count", points: [{ date: "2026-11-28", value: 2 }, { date: "2026-11-28", value: 3 }] }] }, "fixture-owner", opts), "ANALYTICS_SOURCE_INPUT");
    equals(await readFile(analyticsSourceDocumentPath(tenantA, storeRoot), "utf8"), beforeBadBatch);
    equals((await listAnalyticsSources(tenantB, opts)).sources.length, 0);
    await writeFile(analyticsSourceDocumentPath(tenantB, storeRoot), beforeBadBatch); await rejects(listAnalyticsSources(tenantB, opts), "ANALYTICS_SOURCE_SCOPE");
    await writeFile(analyticsSourceDocumentPath(tenantB, storeRoot), "{broken"); await rejects(listAnalyticsSources(tenantB, opts), "ANALYTICS_SOURCE_STORAGE"); equals(await readFile(analyticsSourceDocumentPath(tenantB, storeRoot), "utf8"), "{broken");
    await rm(analyticsSourceDocumentPath(tenantB, storeRoot));

    let result = await inject("GET"); equals(result.statusCode, 200); equals(result.headers["cache-control"], "private, no-store"); check(result.json().candidates.some((candidate: { label: string }) => candidate.label.includes("Projects")), "Typed business-record links are available without a provider grant.");
    equals((await app.inject({ method: "GET", url: prefix })).statusCode, 400);
    equals((await inject("GET", "?unexpected=1")).statusCode, 400);
    equals((await inject("POST", "", { label: "Wrong scope", kind: "manual", tenant_id: tenantB })).statusCode, 403);
    equals((await app.inject({ method: "POST", url: prefix, headers: { "x-phantomforce-business": tenantA, origin: "https://evil.example" }, payload: { label: "Denied", kind: "manual" } })).statusCode, 403);
    role = "member"; equals((await inject("GET")).json().canManage, false); equals((await inject("POST", "", { label: "Denied", kind: "manual" })).statusCode, 403); role = "owner";
    paid = false; equals((await inject("POST", "", { label: "Denied", kind: "manual" })).statusCode, 403); paid = true;
    expired = true; const beforeExpiredFactory = adapterActors.length; equals((await inject("GET")).statusCode, 403); equals(adapterActors.length, beforeExpiredFactory); expired = false;
    const candidate = (await inject("GET")).json().candidates.find((candidate: { label: string }) => candidate.label.startsWith("Projects"));
    result = await inject("POST", "", { label: "Project records", kind: "linked", candidateId: candidate.id, unit: "dollars" }); equals(result.statusCode, 201); const linked = result.json().source; equals(linked.unit, "count");
    await createBusinessRecord(tenantA, { kind: "project", title: "Fixture project", status: "draft" }, "fixture-owner", recordsRoot);
    result = await inject("GET"); const linkedView = result.json().sources.find((source: { id: string }) => source.id === linked.id); equals(linkedView.coverage.state, "linked"); equals(linkedView.points.length, 1); equals(linkedView.points[0].value, 1); check(!JSON.stringify(linkedView).includes("Fixture project"), "Linked counts never copy customer/project text into analytics.");
    check(adapterActors.length > 0 && adapterActors.every(actor => actor.tenantId === tenantA && actor.userId === owner.userId && actor.authSessionId === sessionId), "Additional adapter factories receive the actual request actor after current membership was verified.");
    equals((await inject("PUT", `/${linked.id}/points/2026-11-29`, { expectedVersion: 1, value: 500 })).statusCode, 409);
    revokeDuringProjection = true; equals((await inject("GET")).statusCode, 403); revokeDuringProjection = false; expired = false;
    const capacityRoot = join(root, "capacity");
    for (let index = 0; index < 64; index++) await createAnalyticsSource(tenantA, input({ label: `Source ${index}` }), "fixture-owner", options(capacityRoot));
    const beforeFull = await readFile(analyticsSourceDocumentPath(tenantA, capacityRoot), "utf8"); await rejects(createAnalyticsSource(tenantA, input(), "fixture-owner", options(capacityRoot)), "ANALYTICS_SOURCE_CAPACITY"); equals(await readFile(analyticsSourceDocumentPath(tenantA, capacityRoot), "utf8"), beforeFull);
    check(!(await readdir(storeRoot)).some(name => name.endsWith(".pending") || name.endsWith(".lock")), "Writes leave no pending files or locks.");
    console.log(JSON.stringify({ ok: true, suite: "analytics-sources", checks, durableSharedSources: true, crossProcessCAS: true, reviewedAtomicImport: true, freshTenantRoles: true, recordedZero: true, typedStoredLinks: true, noProviderCalls: true }));
  } finally { globalThis.fetch = originalFetch; await app.close(); const target = resolve(root); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("pf-analytics-sources-")); await rm(target, { recursive: true, force: true }); }
}
