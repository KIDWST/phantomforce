import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerCustomRecordRoutes } from "../src/business-workspaces/custom-records-routes.js";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";
const clientModule: string = new URL("../../app/js/custom-records-client.js", import.meta.url).href;
const { createCustomRecordsClient } = await import(clientModule);
const temporary = await mkdtemp(join(tmpdir(), "pf-record-client-http-")), root = join(temporary, "config"), inboxRoot = join(temporary, "inbox"), app = Fastify();
const A = "hot-flash-docs", B = "gridiron-queens", C = "client-chicagoshots", sessionId = "actual-client-http-session-123456", userId = "fixture-record-owner", token = "fixture-only-login", origin = "https://app.phantomforce.online";
let role = "owner", live = true, providerCalls = 0, checks = 0, requests = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (left: unknown, right: unknown, label = "") => { assert.deepEqual(left, right, label); checks++; };
const session = (): AccessSession => ({ id: "db:" + sessionId, authSessionId: sessionId, userId, label: "Fixture owner", role: "client", canManageAccess: false, orgId: A, memberships: [A, B, C].map(orgId => ({ orgId, orgName: orgId, role })) } as AccessSession);
registerCustomRecordRoutes(app, { root, inboxRoot, authorize: (request, reply) => { if (request.headers.authorization === "Bearer " + token) return session(); reply.code(401).send({ ok: false }); return undefined; }, canWrite: () => true, loadCurrentSession: async id => id === sessionId && live ? session() : undefined });
const entitlements = { coBranded: false, whiteLabel: false, internalPhantomForce: false };
function client(tenant: string) {
  return createCustomRecordsClient({ getTenant: () => tenant, getToken: () => token, getSessionId: () => sessionId, eventTarget: new EventTarget(), fetcher: async (url: string, options: { method: "GET" | "POST" | "PATCH"; headers: Record<string, string>; body?: string }) => {
    requests++; check(url.startsWith("/api/business-workspaces/custom-records/"), "Client uses only its fixed relative endpoint");
    const result = await app.inject({ method: options.method, url, headers: { ...options.headers, ...(options.method === "GET" ? {} : { origin, "sec-fetch-site": "same-origin" }) }, ...(options.body ? { payload: options.body } : {}) });
    return new Response(result.body, { status: result.statusCode, headers: { "content-type": "application/json" } });
  } });
}
const previousFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw Error("No provider or live calls permitted"); }) as typeof fetch;
const clients = [client(A), client(B), client(C)];
try {
  await app.ready();
  for (const c of clients) equal(await c.types(), { configurationVersion: 0, types: [] }, "Empty unconfigured workspaces parse as a verified empty catalog");
  const config = (await getOrganizationConfiguration(A, userId, root)).configuration;
  const publication = await publishConfigurationChange({ tenantId: A, actor: userId, root, expectedVersion: config.version, entitlements, summary: "Actual fixture definitions", patch: { customObjects: [
    { id: "guests", singularLabel: "Guest", pluralLabel: "Guests", fields: [{ id: "guest_name", label: "Name", type: "short_text", required: true }, { id: "manual_check", label: "Manually checked", type: "checkbox", required: true }, { id: "notes", label: "Notes", type: "long_text" }], rolePermissions: { owner: ["view", "create", "edit", "delete"], member: ["view", "create", "edit"] } },
    { id: "private_cases", singularLabel: "Case", pluralLabel: "Cases", fields: [], rolePermissions: { owner: ["view", "create", "edit", "delete"] } },
    { id: "derived", singularLabel: "Derived record", pluralLabel: "Derived records", fields: [{ id: "formula", label: "Formula", type: "formula", readOnly: true }], rolePermissions: { owner: ["view", "create", "edit", "delete"] } },
  ] } });
  const [a, b, c] = clients, catalog = await a.types(), type = catalog.types.find((row: { objectId: string }) => row.objectId === "guests"), digest = type.definitionDigest;
  equal(type.access, { view: true, create: true, edit: true, archive: true });
  check(catalog.types.find((row: { objectId: string }) => row.objectId === "derived").definitionState === "read_only", "Unsupported definitions expose an explicit read-only state");
  check((await a.categories()).categories.some((row: { id: string }) => row.id === "general"), "Actual category metadata passes strict client validation");
  const fields = { expectedDefinitionDigest: digest, idempotencyKey: "actual-client-create-key", title: "PRIVATE_MANUAL_CLIENT_RECORD", values: { guest_name: "Fixture guest", manual_check: false, notes: "Literal <img src=x>\nManual notes" }, categoryId: "questions" };
  const created = await a.create("guests", fields), id = created.record.id; check(created.created && created.record.values.manual_check === false, "Actual create receipt accepts false required checkbox and manual values");
  const duplicate = await a.create("guests", fields); check(!duplicate.created && duplicate.record.id === id, "Actual durable retry confirms the original record");
  equal((await a.list("guests", { categoryId: "questions", archived: false })).records.map((row: { id: string }) => row.id), [id]);
  equal((await a.get("guests", id)).record.title, fields.title, "Single-record GET matches current tenant/object/id");
  await assert.rejects(b.get("guests", id), (error: { status: number }) => error.status === 404); checks++;
  equal((await c.summary()).recent, [], "ChicagoShots summary receives no Hot Flash Docs record");
  const changed = await a.update("guests", id, { expectedDefinitionDigest: digest, expectedVersion: 1, values: { guest_name: "Updated guest", manual_check: false, notes: "Edited private note" } }); equal(changed.record.version, 2);
  await assert.rejects(a.update("guests", id, { expectedDefinitionDigest: digest, expectedVersion: 1, title: "Stale replacement" }), (error: { status: number }) => error.status === 409); checks++;
  equal((await a.get("guests", id)).record.values.notes, "Edited private note", "A stale edit cannot overwrite actual saved values");
  const customTheme = await publishConfigurationChange({ tenantId: A, actor: userId, root, expectedVersion: publication.configuration.version, entitlements,
    summary: "Preserve unrelated theme fields", patch: { theme: { secondary: "#123456", font: "Inter" } } });
  const themed = await publishConfigurationChange({ tenantId: A, actor: userId, root, expectedVersion: customTheme.configuration.version, entitlements,
    summary: "Theme only", patch: { theme: { primary: "#713ce1" } } });
  equal(themed.configuration.theme.secondary, "#123456", "A primary-color edit preserves the current secondary color");
  equal(themed.configuration.theme.font, "Inter", "A primary-color edit preserves the current font");
  equal((await a.types()).types.find((row: { objectId: string }) => row.objectId === "guests").definitionDigest, digest, "Unrelated theme publication preserves the definition digest");
  const objects = themed.configuration.customObjects.map(object => object.id === "guests" ? { ...object, pluralLabel: "Guest records", fields: [...object.fields, { id: "topic", label: "Topic", type: "short_text" as const, required: false, options: [], readOnly: false }] } : object);
  await publishConfigurationChange({ tenantId: A, actor: userId, root, expectedVersion: themed.configuration.version, entitlements, summary: "Compatible field", patch: { customObjects: objects } });
  const current = (await a.types()).types.find((row: { objectId: string }) => row.objectId === "guests"); check(current.definitionDigest !== digest, "A compatible schema change produces a new current view contract");
  const page = await a.list("guests"); check(page.definitionDigest === current.definitionDigest && page.records[0].definitionDigest === current.definitionDigest && page.records[0].values.notes === "Edited private note", "Old records parse against the current compatible definition without losing values");
  const archived = await a.update("guests", id, { expectedDefinitionDigest: current.definitionDigest, expectedVersion: 2, archived: true }); equal(archived.record.version, 3);
  equal((await a.list("guests")).records, []); equal((await a.list("guests", { archived: true })).records[0].id, id);
  equal((await a.summary()).types.find((row: { objectId: string }) => row.objectId === "guests").archived, 1);
  const restored = await a.update("guests", id, { expectedDefinitionDigest: current.definitionDigest, expectedVersion: 3, archived: false }); equal(restored.record.version, 4);
  role = "member"; const member = await a.types(); equal(member.types.map((row: { objectId: string }) => row.objectId), ["guests"]); equal(member.types[0].access, { view: true, create: false, edit: false, archive: false });
  equal((await a.get("guests", id)).record.id, id); await assert.rejects(a.update("guests", id, { expectedDefinitionDigest: current.definitionDigest, expectedVersion: 4, title: "Member write" }), (error: { status: number }) => error.status === 403); checks++;
  role = "owner"; live = false; await assert.rejects(a.summary(), (error: { status: number }) => error.status === 403); checks++;
  equal(providerCalls, 0, "No provider or live fetch occurred"); check(requests > 20, "Actual client traversed the full typed HTTP surface");
  console.log(JSON.stringify({ ok: true, suite: "custom-records-client-http", checks, actualJsClient: true, actualFastify: true, actualPrivateStores: true, noProviderCalls: true }));
} finally { clients.forEach(c => c.destroy()); globalThis.fetch = previousFetch; await app.close(); await rm(temporary, { recursive: true, force: true }); }
