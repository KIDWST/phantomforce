import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createAnalyticsSource } from "../src/business-workspaces/analytics-source-store.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { analyticsCandidateId, createAnalyticsSourceProjectors, type AnalyticsSourceAdapter } from "../src/business-workspaces/analytics-source-projections.js";

let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const tenantId = "synthetic-meta-brand", at = Date.parse("2026-11-29T18:00:00Z"), root = await mkdtemp(join(tmpdir(), "pf-analytics-view-")), store = { root, now: () => at, authorize: () => true as const };
const definition = (id: string) => ({ kind: "linked" as const, adapterId: id, reference: "opaque-synthetic-record", metric: "count", bindingVersion: "fixture-v1", semantics: "snapshot" as const });
for (const id of ["private-fixture", "independent-fixture"]) await createAnalyticsSource(tenantId, { label: id, unit: "count", definition: definition(id) }, "synthetic-owner", store);
await createAnalyticsSource(tenantId, { label: "manual-safe", unit: "count", definition: { kind: "manual", semantics: "snapshot" } }, "synthetic-owner", store);
const user: AccessSession = { id: "db:synthetic-analytics-current-session", userId: "synthetic-owner", authSessionId: "synthetic-analytics-current-session", label: "Synthetic", role: "client", canManageAccess: false, subscriptionActive: true, orgId: tenantId, memberships: [{ orgId: tenantId, orgName: "Synthetic brand", role: "owner" }] };
let revokeAtFinal = false, revoked = false, prepareFails = false, asyncFence = false, prepared = false, sessionExpired = false, paid = true, demoteAtFinal = false; let freshRole: "owner" | "member" = "owner";
function adapter(id: string): AnalyticsSourceAdapter { return { id, requiresManagement: id === "private-fixture", async candidates() { const selected = definition(id); return [{ id: analyticsCandidateId(tenantId, selected), label: id, description: "Synthetic fixture", unit: "count", definition: selected }]; }, async read() { return { points: [{ date: "2026-11-29", value: id === "private-fixture" ? 123 : 7, provenance: "linked", recordedAt: new Date(at).toISOString() }], observedAt: new Date(at).toISOString(), detail: "Synthetic fixture", partial: true }; }, ...(id === "private-fixture" ? { async prepareView() { if (prepareFails) throw Error("private unavailable"); prepared = true; return { assertCurrent() { if (revoked) throw Error("share revoked"); if (asyncFence) return Promise.resolve() as unknown as void; } }; } } : {}) }; }
const app = Fastify();
registerAnalyticsSourceRoutes(app, { root, now: () => at, authorize: () => structuredClone(user), canWrite: () => paid, adapters: [adapter("private-fixture"), adapter("independent-fixture")], loadCurrentSession: async () => { if (prepared && revokeAtFinal) revoked = true; if (prepared && demoteAtFinal) freshRole = "member"; return sessionExpired ? undefined : { ...structuredClone(user), memberships: user.memberships!.map(row => ({ ...row, role: freshRole })) }; } });
await app.ready();
async function read() { prepared = false; return app.inject({ method: "GET", url: "/api/business-workspaces/analytics/sources", headers: { "x-phantomforce-business": tenantId } }); }
try {
  let result = await read(), payload = result.json(); check(result.statusCode === 200, "Actual Analytics route returns an authorized composite");
  check(payload.sources.find((row: { label: string }) => row.label === "private-fixture").points[0].value === 123, "Current private source points survive an exact final fence");
  check(payload.candidates.length === 2, "Current candidate metadata remains available");
  paid = false; payload = (await read()).json(); check(payload.canManage === false && payload.sources.find((row: { label: string }) => row.label === "private-fixture").points[0].value === 123, "Read authority uses current management membership independently of paid write entitlement"); paid = true;
  demoteAtFinal = true; payload = (await read()).json(); check(payload.sources.find((row: { label: string }) => row.label === "private-fixture").points.length === 0 && payload.candidates.length === 1, "A manager demoted during the last database await loses manager-only points and candidates"); check(payload.sources.find((row: { label: string }) => row.label === "independent-fixture").points[0].value === 7, "Late demotion preserves independently member-readable values"); demoteAtFinal = false; freshRole = "owner";
  revokeAtFinal = true; result = await read(); payload = result.json();
  check(result.statusCode === 200, "Late private source revocation does not discard independent Analytics");
  check(payload.sources.find((row: { label: string }) => row.label === "private-fixture").points.length === 0, "Sharing revoked during the last awaited authority read removes private points");
  check(payload.sources.find((row: { label: string }) => row.label === "private-fixture").coverage.state === "unavailable", "Revoked source is unavailable, never a fabricated zero");
  check(payload.candidates.every((row: { label: string }) => row.label !== "private-fixture"), "Private candidate metadata is removed with its points");
  check(payload.sources.find((row: { label: string }) => row.label === "independent-fixture").points[0].value === 7, "Unrelated source values remain available");
  check(payload.sources.some((row: { label: string }) => row.label === "manual-safe"), "Manual source is preserved");
  revokeAtFinal = false; revoked = false; prepareFails = true; payload = (await read()).json();
  check(payload.candidates.length === 1 && payload.sources.find((row: { label: string }) => row.label === "private-fixture").points.length === 0, "Unavailable preparation isolates only its owning adapter");
  prepareFails = false; asyncFence = true; payload = (await read()).json();
  check(payload.candidates.length === 1, "An accidental asynchronous final fence is rejected");
  asyncFence = false; sessionExpired = true; result = await read(); check(result.statusCode === 403 && !result.body.includes("123"), "Final account expiry never leaks private points");
  const many = (id: string, count: number): AnalyticsSourceAdapter => ({ id, async candidates() { return Array.from({ length: count }, (_, index) => { const selected = { ...definition(id), reference: "record-" + index }; return { id: analyticsCandidateId(tenantId, selected), label: id, description: "Synthetic", unit: "count", definition: selected }; }); }, async read() { throw Error("unused"); } });
  check((await createAnalyticsSourceProjectors(tenantId, { adapters: [many("youtube-fixture", 140), many("facebook-fixture", 60), many("other-fixture", 20)] }).listCandidates()).length === 220, "Full mixed-provider candidate counts no longer discard the entire source picker");
  await assert.rejects(createAnalyticsSourceProjectors(tenantId, { adapters: [many("oversized", 201)] }).listCandidates()); checks++;
  console.log(`PASS Analytics final private view: ${checks} checks; actual HTTP, late revocation, source isolation and bounded composition.`);
} finally { await app.close(); }
