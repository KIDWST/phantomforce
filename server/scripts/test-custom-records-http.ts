import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerCustomRecordRoutes } from "../src/business-workspaces/custom-records-routes.js";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";
import { configurationDocumentPath, customRecordsDocumentPath } from "../src/customization/definition-gate.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-custom-records-http-")), root = join(temporary, "config"), inboxRoot = join(temporary, "inbox"), app = Fastify(), A = "hot-flash-docs", B = "gridiron-queens", sessionId = "record-http-login-123456789", origin = "https://app.phantomforce.online";
let checks = 0, role = "owner", memberships = true, paid = true, live = true, reads = 0, revokeAt = Infinity, providerCalls = 0;
const equal = (actual: unknown, expected: unknown, message = "") => { assert.deepEqual(actual, expected, message); checks++; }, check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const session = (): AccessSession => ({ id: "db:" + sessionId, authSessionId: sessionId, userId: "owner-http", label: "Fixture", role: "client", canManageAccess: false, orgId: A, memberships: memberships ? [A, B].map(orgId => ({ orgId, orgName: orgId, role })) : [] } as AccessSession);
const authorize = (request: { headers: Record<string, unknown> }, reply: { code: (code: number) => { send: (value: unknown) => unknown } }) => { if (request.headers["x-test-auth"] === "db") return session(); if (request.headers["x-test-auth"] === "platform") return { ...session(), canManageAccess: true, memberships: [] }; if (request.headers["x-test-auth"] === "legacy") return { ...session(), id: "legacy-api-key", canManageAccess: true }; reply.code(401).send({ ok: false }); return undefined; };
registerCustomRecordRoutes(app, { root, inboxRoot, authorize, canWrite: () => paid, loadCurrentSession: async id => { reads++; if (reads >= revokeAt) live = false; return id === sessionId && live ? session() : undefined; } });
const prefix = "/api/business-workspaces/custom-records", path = prefix + "/types/guests/records";
const request = (method: "GET" | "POST" | "PATCH", url: string, payload?: object, tenant = A, auth = "db", requestOrigin = origin, extra: Record<string, string> = {}) => app.inject({ method, url, headers: { "x-phantomforce-business": tenant, "x-test-auth": auth, ...(method === "GET" ? {} : { origin: requestOrigin }), ...extra }, ...(payload ? { payload } : {}) });
const previousFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw new Error("Provider calls forbidden"); }) as typeof fetch;
const entitlements = { coBranded: false, whiteLabel: false, internalPhantomForce: false };
try {
  await app.ready(); equal((await request("GET", prefix + "/types", undefined, A, "none")).statusCode, 401); equal((await request("GET", prefix + "/types", undefined, A, "legacy")).statusCode, 403);
  equal((await request("GET", prefix + "/types", undefined, A, "platform")).statusCode, 403, "A platform flag without membership cannot access record data");
  const fresh = await request("GET", prefix + "/types"); equal(fresh.statusCode, 200); equal(fresh.json(), { ok: true, tenant_id: A, configurationVersion: 0, types: [] });
  check(!existsSync(configurationDocumentPath(A, root)) && !existsSync(customRecordsDocumentPath(A, root)), "Read-only fresh request publishes no defaults/data");
  equal(fresh.headers["cache-control"], "private, no-store");
  const config = (await getOrganizationConfiguration(A, "owner", root)).configuration;
  await publishConfigurationChange({ tenantId: A, actor: "owner", root, expectedVersion: config.version, entitlements, summary: "Fixture schema", patch: { customObjects: [
    { id: "guests", singularLabel: "Guest", pluralLabel: "Guests", fields: [{ id: "name_text", label: "Name", type: "short_text", required: true }], rolePermissions: { owner: ["view", "create", "edit", "delete"], admin: ["view", "create", "edit"], member: ["view", "create", "edit"] } },
    { id: "private_cases", singularLabel: "Private case", pluralLabel: "Private cases", fields: [], rolePermissions: { owner: ["view", "create", "edit", "delete"] } }
  ] } });
  let response = await request("GET", prefix + "/types"); equal(response.statusCode, 200); const digest = response.json().types.find((row: { objectId: string }) => row.objectId === "guests").definitionDigest;
  const body = { expectedDefinitionDigest: digest, idempotencyKey: "http-create-key-001", title: "PRIVATE_MANUAL_RECORD", values: { name_text: "Fixture guest" } };
  equal((await request("POST", path, body, A, "db", "https://attacker.test")).statusCode, 403);
  equal((await request("POST", path, body, A, "db", origin, { "sec-fetch-site": "cross-site" })).statusCode, 403);
  equal((await request("POST", path, { ...body, tenant_id: B })).statusCode, 403);
  equal((await request("POST", path, { ...body, tenantId: B })).statusCode, 403);
  equal((await request("POST", path, { ...body, source: "native-gmail" })).statusCode, 400);
  equal((await request("POST", path, { ...body, values: { name_text: "Fine", computed: "Unsupported" } })).statusCode, 400);
  response = await request("POST", path, body); equal(response.statusCode, 201, response.body); const record = response.json().record, id = record.id;
  equal(response.json().tenant_id, A); equal(record.version, 1); check(!JSON.stringify(record).includes("lineageId") && !JSON.stringify(record).includes("keyHash"), "Private storage bookkeeping never enters record DTO");
  response = await request("POST", path, body); equal(response.statusCode, 200); equal(response.json().record.id, id); equal(response.json().created, false);
  equal((await request("POST", path, { ...body, title: "Changed retry" })).statusCode, 409);
  equal((await request("GET", path)).json().records.length, 1); equal((await request("GET", path + "/" + id)).json().record.id, id);
  equal((await request("GET", path, undefined, B)).statusCode, 404); equal((await request("GET", prefix + "/summary", undefined, B)).json().recent.length, 0);
  const category = await request("GET", prefix + "/categories"); equal(category.statusCode, 200); check(category.json().categories.some((row: { id: string }) => row.id === "general") && Object.keys(category.json()).length === 3, "Category GET exposes only bounded IDs and names");
  equal((await request("GET", path + "?limit=51")).statusCode, 400); equal((await request("GET", path + "?archived=yes")).statusCode, 400); equal((await request("GET", path + "?tenant_id=" + B)).statusCode, 403);
  role = "member"; response = await request("GET", prefix + "/types"); equal(response.statusCode, 200); equal(response.json().types.map((row: { objectId: string }) => row.objectId), ["guests"]); equal(response.json().types[0].access, { view: true, create: false, edit: false, archive: false });
  equal((await request("GET", prefix + "/summary")).json().types.map((row: { objectId: string }) => row.objectId), ["guests"]);
  equal((await request("GET", prefix + "/types/private_cases/records")).statusCode, 404);
  equal((await request("POST", path, { ...body, idempotencyKey: "member-http-001" })).statusCode, 403); equal((await request("PATCH", path + "/" + id, { expectedDefinitionDigest: digest, expectedVersion: 1, title: "Member write" })).statusCode, 403);
  role = "owner"; paid = false; response = await request("GET", prefix + "/types"); equal(response.json().types[0].access.create, false); equal((await request("POST", path, { ...body, idempotencyKey: "unpaid-http-001" })).statusCode, 403); paid = true;
  role = "admin"; equal((await request("PATCH", path + "/" + id, { expectedDefinitionDigest: digest, expectedVersion: 1, archived: true })).statusCode, 403); role = "owner";
  response = await request("PATCH", path + "/" + id, { expectedDefinitionDigest: digest, expectedVersion: 1, categoryId: "concerns", archived: true }); equal(response.statusCode, 200, response.body); equal(response.json().record.version, 2);
  equal((await request("GET", path)).json().records.length, 0); equal((await request("GET", path + "?archived=true")).json().records[0].id, id);
  equal((await request("PATCH", path + "/" + id, { expectedDefinitionDigest: digest, expectedVersion: 1, title: "Stale" })).statusCode, 409);
  response = await request("GET", prefix + "/summary"); equal(response.json().types.find((row: { objectId: string }) => row.objectId === "guests").archived, 1);
  const stored = await readFile(customRecordsDocumentPath(A, root)); revokeAt = reads + 6;
  response = await request("GET", path + "/" + id); equal(response.statusCode, 403, "Revocation during the last fresh authority read suppresses held private data"); check(!response.body.includes("PRIVATE_MANUAL_RECORD"), "Denied private response contains no held record body"); revokeAt = Infinity; live = true;
  check((await readFile(customRecordsDocumentPath(A, root))).equals(stored), "Read authority loss never rewrites saved records");
  memberships = false; equal((await request("GET", prefix + "/types")).statusCode, 403); memberships = true;
  equal(providerCalls, 0, "Manual records/category routes never call a provider");
  console.log(JSON.stringify({ ok: true, checks, actualFastify: true, sourceActivation: false }));
} finally { globalThis.fetch = previousFetch; await app.close(); await rm(temporary, { recursive: true, force: true }); }
