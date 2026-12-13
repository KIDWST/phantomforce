import nodeAssert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyRequest } from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { authorizedBusinessWorkspaces, bindBusinessRequest, businessAssistantContext, businessCanManage, businessHermesEnvironment, businessProfile } from "../src/business-workspaces/business-scope.js";
import { createBusinessRecord, listBusinessRecords, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { getAiProviderCredential, getAiProviderCredentialStatus, saveAiProviderCredential } from "../src/phantom-ai/ai-provider-credentials.js";
import { callOpenRouterGlm52 } from "../src/phantom-ai/providers/openrouter-live-transport.js";

let checks = 0;
const assert = new Proxy(nodeAssert, { get(target, key) {
  const value = Reflect.get(target, key);
  return typeof value === "function" ? (...args: unknown[]) => { checks += 1; return value(...args); } : value;
} });

const root = await mkdtemp(join(tmpdir(), "pf-business-isolation-"));
const member: AccessSession = { id: "db:member", userId: "member", role: "client", canManageAccess: false,
  orgId: "client-chicagoshots", orgRole: "member",
  memberships: [{ orgId: "client-chicagoshots", orgName: "A name grants no authority", role: "member" }] };
function request(tenantId: string, body: unknown = {}, url = "/api/business-workspaces/records") {
  return { headers: { "x-phantomforce-business": tenantId }, body, query: {}, params: {}, url } as FastifyRequest;
}
assert.throws(() => bindBusinessRequest(request("occasionally-odd"), member), /access/);
assert.throws(() => bindBusinessRequest(request("../occasionally-odd"), member), /valid/);
assert.throws(() => bindBusinessRequest(request("client-chicagoshots", { tenant_id: "phantomforce" }), member), /differs/);
assert.equal(businessCanManage(member, "client-chicagoshots"), false);
assert.deepEqual(authorizedBusinessWorkspaces(member).map((item) => item.tenantId), ["client-chicagoshots"]);
assert.equal(bindBusinessRequest(request("client-chicagoshots"), member).businessTenantId, "client-chicagoshots");
assert.equal(bindBusinessRequest(request("client-chicagoshots"), member).orgId, "client-chicagoshots");
assert.ok(businessAssistantContext("occasionally-odd").includes("occasionallyoddsupport@gmail.com"));
assert.throws(() => businessHermesEnvironment("occasionally-odd", {}), /private AI/);
assert.equal(businessHermesEnvironment("occasionally-odd", {
  PHANTOMFORCE_HERMES_OCCASIONALLY_ODD_URL: "http://127.0.0.1:8650",
  PHANTOMFORCE_HERMES_OCCASIONALLY_ODD_KEY: "test-isolated-runtime-key",
}).PHANTOMBOT_HERMES_API_URL, "http://127.0.0.1:8650");

const scopes = ["phantomforce", "client-chicagoshots", "occasionally-odd"];
for (const scope of scopes) await createBusinessRecord(scope, { kind: scope === "phantomforce" ? "project" : scope === "client-chicagoshots" ? "shoot" : "order", title: scope + " private order" }, "owner", root);
for (const scope of scopes) {
  const rows = await listBusinessRecords(scope, root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tenantId, scope);
  assert.equal(rows[0].title, scope + " private order");
}
const otherRecord = (await listBusinessRecords("phantomforce", root))[0];
await assert.rejects(() => updateBusinessRecord("occasionally-odd", otherRecord.id, { title: "steal" }, "owner", root), /not found/);
await assert.rejects(() => createBusinessRecord("occasionally-odd", { kind: "order", title: "Unlicensed character", status: "production", metadata: { rightsStatus: "pending" } }, "owner", root), /license/);
await assert.rejects(() => createBusinessRecord("occasionally-odd", { kind: "campaign", title: "Freebie", status: "active", metadata: { isFreebie: true } }, "owner", root), /configured|approval/);
await assert.rejects(() => createBusinessRecord("client-chicagoshots", { kind: "order", title: "Wrong business workflow" }, "owner", root), /configured/);
for (const status of ["quality-check", "ready", "complete"]) {
  await assert.rejects(() => createBusinessRecord("occasionally-odd", { kind: "order", title: "Skipped license check", status, metadata: { rightsStatus: "pending" } }, "owner", root), /license/);
}
process.env.PHANTOMFORCE_BUSINESS_WORKSPACES = JSON.stringify([{ id: "occasionallyodd", tenantId: "uuid-bound-odd", name: "Explicitly mapped", assistantContext: "Decor" }]);
await assert.rejects(() => createBusinessRecord("uuid-bound-odd", { kind: "order", title: "Mapped license boundary", status: "complete" }, "owner", root), /license/);
delete process.env.PHANTOMFORCE_BUSINESS_WORKSPACES;
await createBusinessRecord("occasionally-odd", { kind: "product", title: "Original autumn decor", status: "production", metadata: { rightsStatus: "original" } }, "owner", root);
await Promise.all(Array.from({ length: 12 }, (_, index) => createBusinessRecord("phantomforce", { kind: "project", title: "Concurrent " + index }, "owner", root)));
assert.equal((await listBusinessRecords("phantomforce", root)).length, 13);
const first = (await listBusinessRecords("client-chicagoshots", root))[0];
await updateBusinessRecord("client-chicagoshots", first.id, { expectedVersion: 1, title: "Updated shoot" }, "owner", root);
await assert.rejects(() => updateBusinessRecord("client-chicagoshots", first.id, { expectedVersion: 1, title: "Stale edit" }, "owner", root), /Refresh/);
const documentPath = join(root, createHash("sha256").update("client-chicagoshots").digest("hex") + ".json");
const corrupted = JSON.parse(await readFile(documentPath, "utf8"));
corrupted.records[0].tenantId = "occasionally-odd";
await writeFile(documentPath, JSON.stringify(corrupted));
await assert.rejects(() => listBusinessRecords("client-chicagoshots", root), /review/);
await createBusinessRecord("CaseScope", { kind: "project", title: "Upper case business" }, "owner", root);
await createBusinessRecord("casescope", { kind: "project", title: "Lower case business" }, "owner", root);
assert.equal((await listBusinessRecords("CaseScope", root))[0].title, "Upper case business");
assert.equal((await listBusinessRecords("casescope", root))[0].title, "Lower case business");

const projectsRoot = join(root, "project-clients");
const projectTenant = "client-chicagoshots";
const projectFinanceRoots = { ledgerRoot: join(root, "test-project-ledger"), invoicesRoot: join(root, "test-project-invoices") };
const clientContactId = randomUUID();
const otherTenantContactId = randomUUID();
const lookupCalls: string[][] = [];
const lookupContact = async (tenantId: string, contactId: string) => {
  lookupCalls.push([tenantId, contactId]);
  if (tenantId === projectTenant) return contactId === clientContactId;
  return tenantId === "gridiron-queens" && contactId === otherTenantContactId;
};
const legacyProject = await createBusinessRecord(projectTenant, { kind: "project", title: "Legacy project", customer: "Existing name" }, "owner", projectsRoot, lookupContact);
assert.equal(Object.hasOwn(legacyProject, "clientContactId"), false);
assert.equal(Object.hasOwn(legacyProject, "completedOn"), false);
assert.deepEqual(lookupCalls, []);

const completedProject = { kind: "project", title: "Finished portrait project", status: "complete", customer: "Chicago Studio Fixture", due: "2024-02-27", completedOn: "2024-02-29" };
const project = await createBusinessRecord(projectTenant, { ...completedProject, clientContactId }, "owner", projectsRoot, lookupContact);
assert.deepEqual(lookupCalls, [[projectTenant, clientContactId]]);
assert.deepEqual((await listBusinessRecords(projectTenant, projectsRoot)).find(row => row.id === project.id), project);
assert.deepEqual([project.status, project.customer, project.clientContactId, project.due, project.completedOn],
  ["complete", "Chicago Studio Fixture", clientContactId, "2024-02-27", "2024-02-29"]);

await assert.rejects(() => createBusinessRecord(projectTenant, { ...completedProject, clientContactId: otherTenantContactId }, "owner", projectsRoot, lookupContact), /saved CRM contact/);
await assert.rejects(() => createBusinessRecord(projectTenant, { ...completedProject, clientContactId: randomUUID() }, "owner", projectsRoot, lookupContact), /saved CRM contact/);
await assert.rejects(() => createBusinessRecord(projectTenant, { ...completedProject, completedOn: "2025-02-29" }, "owner", projectsRoot, lookupContact), /Check the record/);
await assert.rejects(() => createBusinessRecord(projectTenant, { kind: "shoot", title: "Wrong kind", clientContactId }, "owner", projectsRoot, lookupContact), /project record/);
await assert.rejects(() => updateBusinessRecord(projectTenant, project.id, { expectedVersion: 1, clientContactId: otherTenantContactId }, "owner", projectsRoot, lookupContact), /saved CRM contact/);
const lookupsBeforeConflict = lookupCalls.length;
await assert.rejects(() => updateBusinessRecord(projectTenant, project.id, { expectedVersion: 2, clientContactId }, "owner", projectsRoot, lookupContact), /Refresh/);
assert.equal(lookupCalls.length, lookupsBeforeConflict, "A stale version does not query or change the client link.");
assert.deepEqual(await listBusinessRecords(projectTenant, projectsRoot), [legacyProject, project]);

const reopened = await updateBusinessRecord(projectTenant, project.id, { expectedVersion: 1, status: "production" }, "owner", projectsRoot, lookupContact);
assert.deepEqual([reopened.version, reopened.status, reopened.clientContactId, reopened.completedOn], [2, "production", clientContactId, "2024-02-29"]);
assert.equal(lookupCalls.length, lookupsBeforeConflict, "An unrelated update preserves a link without consulting CRM.");
const edited = await updateBusinessRecord(projectTenant, project.id, { expectedVersion: 2, completedOn: "2024-03-01" }, "owner", projectsRoot, lookupContact);
assert.equal(edited.completedOn, "2024-03-01");
const cleared = await updateBusinessRecord(projectTenant, project.id, { expectedVersion: 3, clientContactId: null, completedOn: null },
  "owner", projectsRoot, lookupContact, projectFinanceRoots);
assert.deepEqual([cleared.clientContactId, cleared.completedOn, cleared.customer], [null, null, project.customer]);

const credentials = { root: join(root, "credentials"), env: { PHANTOMFORCE_SESSION_SECRET: "isolated-test-encryption-secret-over-32-characters", OPENROUTER_API_KEY: "owner-only-test-key-123456789" } };
assert.equal(businessProfile("phantomforce-internal")?.id, "phantomforce");
assert.equal(businessProfile("phantomforce-internal")?.tenantId, "phantomforce-internal");
assert.equal(businessHermesEnvironment("phantomforce-internal", credentials.env), credentials.env);
assert.equal(await getAiProviderCredential("phantomforce-internal", "openrouter_glm", credentials), credentials.env.OPENROUTER_API_KEY);
assert.equal(await getAiProviderCredential("occasionally-odd", "openrouter_glm", credentials), null);
assert.equal((await getAiProviderCredentialStatus("occasionally-odd", credentials)).openrouter_glm.configured, false);
assert.equal(await getAiProviderCredential("phantomforce", "openrouter_glm", credentials), credentials.env.OPENROUTER_API_KEY);
await saveAiProviderCredential({ ...credentials, tenantId: "occasionally-odd", providerId: "openrouter_glm", credential: "odd-only-test-key-123456789", actor: "owner" });
assert.equal(await getAiProviderCredential("occasionally-odd", "openrouter_glm", credentials), "odd-only-test-key-123456789");
assert.equal(await getAiProviderCredential("client-chicagoshots", "openrouter_glm", credentials), null);
await saveAiProviderCredential({ ...credentials, tenantId: "phantomforce-owner", providerId: "openrouter_glm", credential: "legacy-private-key-123456789", actor: "owner" });
assert.equal(await getAiProviderCredential("phantomforce-owner", "openrouter_glm", credentials), "legacy-private-key-123456789");
assert.equal(await getAiProviderCredential("phantomforce", "openrouter_glm", credentials), credentials.env.OPENROUTER_API_KEY);
let calls = 0;
const transport = await callOpenRouterGlm52({ requestId: "boundary", businessName: "Occasionally Odd", taskType: "summary", userMessage: "test", compactContext: "", sensitivityLevel: "public", approvalRequired: false, executionMode: "approval" } as any, {
  credential: null, env: { OPENROUTER_API_KEY: "owner-key", PHANTOM_LIVE_PROVIDERS_ENABLED: "true", PHANTOM_OPENROUTER_TRANSPORT_ENABLED: "true" },
  fetchImpl: (async () => { calls += 1; throw new Error("Must not call owner provider"); }) as any,
});
assert.equal(calls, 0);
assert.equal(transport.provider_called, false);

Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", DATABASE_URL: "",
  PHANTOMFORCE_BUSINESS_RECORDS_DIR: join(root, "http-records"),
  PHANTOMFORCE_OPERATIONS_INBOX_DIR: join(root, "http-inbox"),
  PHANTOMFORCE_WORK_GRAPH_DIR: join(root, "http-work-graph"),
  PHANTOMFORCE_CHICAGOSHOTS_INQUIRY_FILE: join(root, "http-inquiries.json"),
  PHANTOMFORCE_AI_CREDENTIALS_DIR: join(root, "http-credentials"),
  PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "social"), PHANTOMFORCE_DATA_DIR: join(root, "data"),
  PHANTOMFORCE_CRM_PIPELINE_DIR: join(root, "crm"), PHANTOMFORCE_WORKSPACE_APPROVAL_DIR: join(root, "approvals"),
  PHANTOMFORCE_CONTENT_ASSET_DIR: join(root, "assets"), PHANTOMFORCE_FINANCE_LEDGER_DIR: join(root, "finance"),
  INSTAGRAM_ACCESS_TOKEN: "owner-instagram-token", INSTAGRAM_BUSINESS_ACCOUNT_ID: "owner-private-account",
  INSTAGRAM_HANDLE: "owner-private-handle",
});
const { app } = await import("../src/index.js");
try {
  const login = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId: "admin-jordan" } });
  assert.equal(login.statusCode, 200, login.body);
  const token = login.json().token;
  const headers = (scope: string) => ({ authorization: "Bearer " + token, "x-phantomforce-business": scope });
  const preflight = await app.inject({ method: "OPTIONS", url: "/api/business-workspaces/records", headers: {
    origin: "http://127.0.0.1:5180", "access-control-request-method": "POST",
    "access-control-request-headers": "authorization,content-type,x-phantomforce-business" } });
  assert.equal(preflight.statusCode, 204);
  assert.ok(String(preflight.headers["access-control-allow-headers"]).includes("x-phantomforce-business"));
  const catalog = await app.inject({ method: "GET", url: "/api/business-workspaces", headers: headers("phantomforce") });
  assert.equal(catalog.statusCode, 200, catalog.body);
  assert.deepEqual(catalog.json().workspaces.map((item: any) => item.tenantId), ["phantomforce", "client-chicagoshots", "hot-flash-docs", "gridiron-queens", "phantomforce-owner"]);
  assert.equal(catalog.json().workspaces.some((item: any) => item.tenantId === "occasionally-odd"), false, "Retired records stay preserved without restoring the retired workspace to selection.");
  assert.equal(catalog.json().workspaces.at(-1).legacy, true);
  assert.equal(catalog.json().workspaces.at(-1).businessId, "phantomforce");
  const inboxEntry = await app.inject({ method: "POST", url: "/api/business-workspaces/inbox/items", headers: headers("hot-flash-docs"), payload: { title: "HFD_ONLY_LISTENER_QUESTION", kind: "question", idempotencyKey: "hfd-http-question-001" } });
  assert.equal(inboxEntry.statusCode, 201, inboxEntry.body);
  const hfdInbox = await app.inject({ method: "GET", url: "/api/business-workspaces/inbox", headers: headers("hot-flash-docs") });
  assert.equal(hfdInbox.statusCode, 200, hfdInbox.body);
  assert.equal(hfdInbox.json().tenant_id, "hot-flash-docs");
  assert.ok(hfdInbox.body.includes("HFD_ONLY_LISTENER_QUESTION"));
  const queensInbox = await app.inject({ method: "GET", url: "/api/business-workspaces/inbox", headers: headers("gridiron-queens") });
  assert.equal(queensInbox.statusCode, 200, queensInbox.body);
  assert.ok(!queensInbox.body.includes("HFD_ONLY_LISTENER_QUESTION"));
  const forgedInbox = await app.inject({ method: "POST", url: "/api/business-workspaces/inbox/items", headers: headers("gridiron-queens"), payload: { tenant_id: "hot-flash-docs", title: "Forbidden scope" } });
  assert.equal(forgedInbox.statusCode, 403, forgedInbox.body);
  const foreignTriage = await app.inject({ method: "PATCH", url: "/api/business-workspaces/inbox/items/" + inboxEntry.json().item.id, headers: headers("gridiron-queens"), payload: { expectedVersion: 1, status: "resolved" } });
  assert.equal(foreignTriage.statusCode, 404, foreignTriage.body);
  const created = await app.inject({ method: "POST", url: "/api/business-workspaces/records", headers: headers("occasionally-odd"), payload: { kind: "order", title: "Private custom wreath" } });
  assert.equal(created.statusCode, 200, created.body);
  const id = created.json().record.id;
  for (const scope of scopes) {
    const result = await app.inject({ method: "GET", url: "/api/business-workspaces/records", headers: headers(scope) });
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().records.length, scope === "occasionally-odd" ? 1 : 0);
  }
  const crossPatch = await app.inject({ method: "PATCH", url: "/api/business-workspaces/records/" + id, headers: headers("phantomforce"), payload: { title: "Leak" } });
  assert.equal(crossPatch.statusCode, 404);
  const mismatch = await app.inject({ method: "GET", url: "/api/business-workspaces/records?tenant_id=phantomforce", headers: headers("occasionally-odd") });
  assert.equal(mismatch.statusCode, 403);
  const csrfSelector = await app.inject({ method: "GET", url: "/api/business-workspaces/records", headers: { "x-phantomforce-business": "occasionally-odd" } });
  assert.equal(csrfSelector.statusCode, 401);
  const chicagoLeak = await app.inject({ method: "GET", url: "/phantom-ai/ops/chicagoshots/studio", headers: headers("occasionally-odd") });
  assert.equal(chicagoLeak.statusCode, 403);
  const localAssetLeak = await app.inject({ method: "GET", url: "/phantom-ai/local-assets", headers: headers("occasionally-odd") });
  assert.equal(localAssetLeak.statusCode, 403);
  const orgLeak = await app.inject({ method: "GET", url: "/orgs/client-chicagoshots/assets", headers: headers("occasionally-odd") });
  assert.equal(orgLeak.statusCode, 403);
  // Demo workspace CRUD remains covered above. Its legacy admin flag is not a
  // current DB login and cannot authorize the private M16 social namespace.
  // Positive DB-backed scope/metrics paths live in the actual social HTTP suites.
  for (const scope of ["occasionally-odd", "hot-flash-docs", "gridiron-queens"]) {
    const social = await app.inject({ method: "GET", url: "/phantom-ai/ops/social-analytics/status", headers: headers(scope) });
    assert.equal(social.statusCode, 403, social.body);
    assert.equal(social.json().code, "SOCIAL_AUTHORITY");
    assert.equal(social.json().social_analytics, undefined);
    assert.equal(social.json().social_connections, undefined);
    assert.ok(!social.body.includes("owner-private-account"));
    assert.ok(!social.body.includes("owner-private-handle"));
  }
  const clientLogin = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId: "client-chicagoshots" } });
  const unauthorized = await app.inject({ method: "GET", url: "/api/business-workspaces/records", headers: { authorization: "Bearer " + clientLogin.json().token, "x-phantomforce-business": "occasionally-odd" } });
  assert.equal(unauthorized.statusCode, 403);
  const gearImportUrl = "/api/business-workspaces/records/gear-import";
  const tagged = { kind: "gear", title: "Synthetic editing PC", metadata: { gearCategory: "pc", assetTag: "FIXTURE-PC", gearQuantity: 1 } };
  const gearImport = (payload: object[], scope = "client-chicagoshots") => app.inject({ method: "POST", url: gearImportUrl, headers: headers(scope), payload });
  const invalidBatch = await gearImport([tagged, { ...tagged, metadata: { gearCategory: "invented" } }]);
  assert.equal(invalidBatch.statusCode, 400, invalidBatch.body);
  const forgedGearLink = await gearImport([{ ...tagged, clientContactId, completedOn: "2024-02-29" }]);
  assert.equal(forgedGearLink.statusCode, 400, forgedGearLink.body);
  assert.equal((await listBusinessRecords("client-chicagoshots")).length, 0, "Invalid rows cannot partially import.");
  const wrongScope = await gearImport([tagged], "gridiron-queens");
  assert.equal(wrongScope.statusCode, 403, wrongScope.body);
  const nonManager = await app.inject({ method: "POST", url: gearImportUrl, headers: { authorization: "Bearer " + clientLogin.json().token, "x-phantomforce-business": "client-chicagoshots" }, payload: [tagged] });
  assert.equal(nonManager.statusCode, 403, nonManager.body);
  const batch = [tagged, { ...tagged, title: "Another name for the same tagged item", metadata: { ...tagged.metadata, assetTag: "fixture-pc" } }];
  const [importedGear, retriedGear] = await Promise.all([gearImport(batch), gearImport(batch)]);
  assert.equal(importedGear.statusCode, 200, importedGear.body);
  assert.equal(retriedGear.statusCode, 200, retriedGear.body);
  assert.deepEqual([importedGear.json().imported, retriedGear.json().imported].sort(), [0, 1]);
  assert.deepEqual([importedGear.json().skipped, retriedGear.json().skipped].sort(), [1, 2]);
  const [savedGear] = await listBusinessRecords("client-chicagoshots");
  await updateBusinessRecord("client-chicagoshots", savedGear.id, { expectedVersion: 1, title: "Renamed by owner", metadata: { assetTag: "OWNER-PC" } }, "owner");
  const afterEdit = await gearImport([tagged]);
  assert.deepEqual(afterEdit.json(), { ok: true, tenant_id: "client-chicagoshots", imported: 0, skipped: 1 });
  assert.deepEqual((await listBusinessRecords("client-chicagoshots")).map(row => row.title), ["Renamed by owner"]);
  const recordsUrl = "/api/business-workspaces/records";
  const chicagoHeaders = headers("client-chicagoshots");
  const seededProject = {
    kind: "project", title: "Synthetic Calendar draft", status: "draft", due: "2026-12-12",
    customer: "", notes: "", requestId: randomUUID(),
  };
  const postProject = (payload = seededProject, requestHeaders = chicagoHeaders) =>
    app.inject({ method: "POST", url: recordsUrl, headers: requestHeaders, payload });
  const [savedDraft, concurrentRetry] = await Promise.all([postProject(), postProject()]);
  assert.equal(savedDraft.statusCode, 200, savedDraft.body);
  assert.equal(concurrentRetry.statusCode, 200, concurrentRetry.body);
  assert.match(savedDraft.headers["cache-control"], /private, no-store/);
  assert.deepEqual(savedDraft.json(), concurrentRetry.json());
  const draftRecord = savedDraft.json().record;
  assert.equal(Object.hasOwn(draftRecord, "requestId"), false);
  assert.equal((await listBusinessRecords("client-chicagoshots")).filter(row => row.title === seededProject.title).length, 1);
  const updatedDraft = await app.inject({ method: "PATCH", url: recordsUrl + "/" + draftRecord.id, headers: chicagoHeaders, payload: {
    expectedVersion: draftRecord.version, title: "Edited Calendar project",
  } });
  assert.equal(updatedDraft.statusCode, 200, updatedDraft.body);
  const draftStore = join(root, "http-records", createHash("sha256").update("client-chicagoshots").digest("hex") + ".json");
  const beforeReplay = await readFile(draftStore);
  assert.deepEqual((await postProject()).json(), savedDraft.json(), "A retry acknowledges the original version.");
  assert.deepEqual(await readFile(draftStore), beforeReplay, "Retry performs no write and preserves current edits.");
  assert.deepEqual((await listBusinessRecords("client-chicagoshots")).find(row => row.id === draftRecord.id), updatedDraft.json().record);
  const modifiedRetry = await postProject({ ...seededProject, due: "2026-12-13" });
  assert.equal(modifiedRetry.statusCode, 409);
  assert.equal(modifiedRetry.json().code, "PROJECT_CREATE_RETRY_CONFLICT");
  assert.equal((await postProject(seededProject, headers("hot-flash-docs"))).statusCode, 403);
  assert.equal((await postProject(seededProject, { authorization: "Bearer " + token } as typeof chicagoHeaders)).statusCode, 403);
  assert.equal((await postProject(seededProject, {
    authorization: "Bearer " + clientLogin.json().token, "x-phantomforce-business": "client-chicagoshots",
  })).statusCode, 403);
  const job = await app.inject({ method: "POST", url: recordsUrl, headers: chicagoHeaders, payload: {
    kind: "project", title: "Synthetic delivery job", status: "production",
  } });
  assert.equal(job.statusCode, 200, job.body);
  const projectRecord = job.json().record;
  const delivery = { kind: "delivery", title: "Synthetic project gallery", projectId: projectRecord.id, requestId: randomUUID() };

  const readOnlyHeaders = { authorization: "Bearer " + clientLogin.json().token, "x-phantomforce-business": "client-chicagoshots" };
  const deniedDelivery = await app.inject({ method: "POST", url: recordsUrl, headers: readOnlyHeaders, payload: delivery });
  assert.equal(deniedDelivery.statusCode, 403);
  const deniedScope = await app.inject({ method: "POST", url: recordsUrl, headers: headers("hot-flash-docs"), payload: delivery });
  assert.equal(deniedScope.statusCode, 400);
  assert.equal(deniedScope.json().code, "DELIVERY_LINK_INVALID");

  const postDelivery = () => app.inject({ method: "POST", url: recordsUrl, headers: chicagoHeaders, payload: delivery });
  const [firstDelivery, retryDelivery] = await Promise.all([postDelivery(), postDelivery()]);
  assert.equal(firstDelivery.statusCode, 200, firstDelivery.body);
  assert.equal(retryDelivery.statusCode, 200, retryDelivery.body);
  assert.match(firstDelivery.headers["cache-control"], /no-store/);
  assert.deepEqual(firstDelivery.json(), retryDelivery.json());
  const deliveryRecord = firstDelivery.json().record;
  const deliveryUrl = recordsUrl + "/" + deliveryRecord.id;
  const incompleteEvidence = await app.inject({ method: "PATCH", url: deliveryUrl, headers: chicagoHeaders, payload: {
    expectedVersion: deliveryRecord.version, status: "complete",
  } });
  assert.equal(incompleteEvidence.statusCode, 400);
  assert.equal(incompleteEvidence.json().code, "DELIVERY_DATE_REQUIRED");
  const savedDelivery = await app.inject({ method: "PATCH", url: deliveryUrl, headers: chicagoHeaders, payload: {
    expectedVersion: deliveryRecord.version, status: "complete", deliveredOn: "2024-02-29",
  } });
  assert.equal(savedDelivery.statusCode, 200, savedDelivery.body);
  assert.equal(savedDelivery.json().record.deliveredOn, "2024-02-29");
  const readDeliveries = await app.inject({ method: "GET", url: recordsUrl, headers: readOnlyHeaders });
  assert.equal(readDeliveries.statusCode, 200, readDeliveries.body);
  const reread = readDeliveries.json().records;
  assert.deepEqual(reread.find((row: { id: string }) => row.id === projectRecord.id), projectRecord);
  assert.deepEqual(reread.filter((row: { projectId?: string }) => row.projectId === projectRecord.id), [savedDelivery.json().record]);
  console.log("PASS business workspaces: " + checks + " assertions including scoped HTTP delivery, linked retry and Gear import.");
} finally {
  await app.close();
}
