import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createCustomRecordAuthority } from "../src/business-workspaces/custom-records-access.js";
import { createCustomRecordAnalyticsAdapter } from "../src/business-workspaces/custom-records-analytics.js";
import { registerCustomRecordRoutes } from "../src/business-workspaces/custom-records-routes.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import type { AnalyticsSourceAdapter } from "../src/business-workspaces/analytics-source-projections.js";
import { analyticsSourceDocumentPath } from "../src/business-workspaces/analytics-source-store.js";
import { customRecordsDocumentPath } from "../src/customization/definition-gate.js";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-record-analytics-http-")), definitions = join(temporary, "definitions"), analytics = join(temporary, "analytics"), app = Fastify({ logger: false });
const A = "hot-flash-docs", B = "gridiron-queens", sessionId = "fixture-record-chart-session", userId = "fixture-record-chart-owner", at = Date.now() + 60000,
  prefix = "/api/business-workspaces/analytics/sources", records = "/api/business-workspaces/custom-records", origin = "https://app.phantomforce.online";
let role: "owner" | "admin" | "member" | "client" = "owner", membership = true, legacy = false, paid = true, checks = 0, providerCalls = 0, late: (() => Promise<void>) | null = null;
const session = (): AccessSession => ({ id: "db:" + sessionId, authSessionId: sessionId, userId, role: "client", label: "Synthetic", canManageAccess: false,
  orgId: A, subscriptionActive: true, memberships: membership ? [A, B].map(orgId => ({ orgId, orgName: "Synthetic", role })) : [] });
const load = async (id: string) => id === sessionId ? session() : undefined, canWrite = () => paid;
const authorize = () => legacy ? { ...session(), id: "legacy-api-key", authSessionId: undefined, userId: undefined } : session();
registerCustomRecordRoutes(app, { root: definitions, now: () => at, authorize, loadCurrentSession: load, canWrite });
const interference: AnalyticsSourceAdapter = { id: "fixture-held-source", async candidates() { return []; }, async read() { throw Error("Unused fixture source"); },
  async prepareView() { const work = late; late = null; if (work) await work(); return { assertCurrent() {} }; } };
registerAnalyticsSourceRoutes(app, { root: analytics, now: () => at, authorize, loadCurrentSession: load, canWrite, businessRecords: async () => [],
  additionalAdaptersFactory: actor => [createCustomRecordAnalyticsAdapter(actor, { root: definitions, now: () => at, authorize: createCustomRecordAuthority(actor, { loadCurrentSession: load, canWrite }) }), interference] });
const request = (method: "GET" | "POST", url = prefix, payload?: object, tenant = A, requestOrigin = origin) => app.inject({ method, url,
  headers: { "x-phantomforce-business": tenant, ...(method === "GET" ? {} : { origin: requestOrigin }) }, ...(payload ? { payload } : {}) });
const equal = (actual: unknown, expected: unknown, reason = "") => { assert.deepEqual(actual, expected, reason); checks++; };
const check = (value: unknown, reason: string) => { assert.ok(value, reason); checks++; };
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw Error("No network permitted"); }) as typeof fetch;
try {
  for (const tenantId of [A, B]) {
    const before = (await getOrganizationConfiguration(tenantId, userId, definitions)).configuration;
    await publishConfigurationChange({ tenantId, actor: userId, root: definitions, expectedVersion: before.version, summary: "Synthetic chart schema", entitlements: { coBranded: false, whiteLabel: false, internalPhantomForce: false },
      patch: { customObjects: [{ id: "episodes", singularLabel: "Episode", pluralLabel: "RESTRICTED_EPISODE_LABEL", fields: [{ id: "notes", label: "Secret field", type: "long_text", required: false }],
        rolePermissions: { owner: ["view", "create", "edit", "delete"], admin: [], member: ["view"], client: [] } }] } });
  }
  await app.ready();
  const catalog = (await request("GET", records + "/types")).json(), digest = catalog.types[0].definitionDigest;
  let response = await request("POST", records + "/types/episodes/records", { title: "PRIVATE_RECORD_TITLE", values: { notes: "PRIVATE_RECORD_BODY" }, expectedDefinitionDigest: digest, idempotencyKey: "actual-chart-record-001" });
  equal(response.statusCode, 201, response.body); const recordId = response.json().record.id;
  response = await request("GET"); let view = response.json(); equal(response.statusCode, 200, response.body); equal(response.headers["cache-control"], "private, no-store");
  const candidates = view.candidates.filter((row: { label: string }) => row.label.startsWith("RESTRICTED_EPISODE_LABEL")); equal(candidates.length, 3);
  const active = candidates.find((row: { label: string }) => row.label.includes("Active")), created = candidates.find((row: { label: string }) => row.label.includes("created"));
  equal(active.semantics, "snapshot"); equal(created.semantics, "daily_total"); check(!("definition" in active), "Public candidates omit raw definitions");
  check(!response.body.includes("PRIVATE_RECORD_BODY") && !response.body.includes("PRIVATE_RECORD_TITLE") && !response.body.includes(recordId), "Only aggregates enter the Analytics response");
  response = await request("POST", prefix, { kind: "linked", label: "Team measure", candidateId: active.id, semantics: "daily_total", unit: "dollars", idempotencyKey: "actual-chart-link-001" });
  equal(response.statusCode, 201, response.body); const source = response.json().source;
  equal(source.definition.semantics, "snapshot", "Browser-supplied meaning cannot retarget the server candidate"); equal(source.unit, "count"); equal(source.points, []); equal(source.description, "");
  check(!JSON.stringify(source).includes("RESTRICTED_EPISODE_LABEL") && !JSON.stringify(source).includes("episodes"), "Private picker labels and object IDs are not automatically persisted into shared metadata");
  response = await request("GET"); view = response.json(); equal(view.sources.find((row: { id: string }) => row.id === source.id).points[0].value, 1);
  response = await request("POST", prefix, { kind: "linked", label: "Wrong tenant", candidateId: active.id }, B); equal(response.statusCode, 400);
  equal((await request("POST", prefix, { kind: "linked", label: "Wrong origin", candidateId: active.id }, A, "https://attacker.invalid")).statusCode, 403);
  equal((await request("POST", prefix, { kind: "linked", label: "Raw definition", candidateId: active.id, definition: source.definition })).statusCode, 400);
  const diskPath = analyticsSourceDocumentPath(A, analytics), disk = await readFile(diskPath);
  role = "member"; view = (await request("GET")).json(); equal(view.canManage, false); equal(view.sources.find((row: { id: string }) => row.id === source.id).points[0].value, 1);
  equal((await request("POST", prefix, { kind: "linked", label: "Member create", candidateId: active.id })).statusCode, 403);
  late = async () => { role = "client"; }; response = await request("GET"); view = response.json(); equal(response.statusCode, 200);
  equal(view.sources.find((row: { id: string }) => row.id === source.id).points, [], "A late member-to-client change cannot retain counts merely because both have canManage false");
  check(!response.body.includes("RESTRICTED_EPISODE_LABEL"), "Late role loss removes restricted picker labels");
  role = "owner"; late = async () => { role = "admin"; }; response = await request("GET"); view = response.json(); equal(response.statusCode, 200);
  equal(view.sources.find((row: { id: string }) => row.id === source.id).coverage.state, "unavailable", "An owner-to-admin change respects differing published view permissions");
  check(!response.body.includes("RESTRICTED_EPISODE_LABEL"), "Both manager roles do not imply equal custom-object access");
  role = "owner"; const dataPath = customRecordsDocumentPath(A, definitions), data = await readFile(dataPath);
  late = async () => { await writeFile(dataPath, data); }; response = await request("POST", prefix, { kind: "linked", label: "Changed after prepare", candidateId: active.id });
  equal(response.statusCode, 409, response.body); equal(await readFile(diskPath), disk, "Late record replacement denies linked publication and preserves saved metadata");
  legacy = true; equal((await request("GET")).statusCode, 403); legacy = false;
  membership = false; equal((await request("GET")).statusCode, 403); membership = true;
  paid = false; response = await request("GET"); equal(response.statusCode, 200); equal(response.json().canManage, false); equal(response.json().sources[0].points[0].value, 1, "Unpaid view retains authorized count without granting writes");
  equal((await request("POST", prefix, { kind: "linked", label: "Unpaid create", candidateId: active.id })).statusCode, 403);
  equal(providerCalls, 0);
  console.log(`Custom record Analytics actual HTTP: ${checks} passed; scoped store/access/adapter/final-fence composition, no provider calls.`);
} finally {
  globalThis.fetch = originalFetch; await app.close();
  const target = resolve(temporary); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.split(sep).at(-1)!.startsWith("pf-record-analytics-http-")); await rm(target, { recursive: true, force: true });
}
