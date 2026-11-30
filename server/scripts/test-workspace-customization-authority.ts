import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { getOrganizationConfiguration, publishConfigurationChange } from "../src/customization/customization-service.js";
import { configurationDocumentPath } from "../src/customization/definition-gate.js";
import { registerWorkspaceCustomizationRoutes } from "../src/customization/workspace-customization-routes.js";
const root = await mkdtemp(join(tmpdir(), "pf-definition-route-authority-")), A = "hot-flash-docs", B = "gridiron-queens", sid = "fixture-current-session-123456", user = "fixture-user";
const plan = { coBranded: false, whiteLabel: false, internalPhantomForce: false }, app = Fastify();
let checks = 0, role = "owner", globalOperator = false, valid = true, differentUser = false, loads = 0, denyAt = Infinity;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const actor: AccessSession = { id: "db:" + sid, label: "Fixture actor", role: "client", canManageAccess: false, userId: user, authSessionId: sid, orgId: A,
  memberships: [{ orgId: A, orgName: "Fixture brand", role: "owner" }] };
const privateObject = { id: "private_notes", singularLabel: "PRIVATE_SCHEMA_LABEL", pluralLabel: "PRIVATE_SCHEMA_LABELS", icon: "db", fields: [{ id: "memo", label: "Memo", type: "short_text", required: false, readOnly: false, options: [] }], rolePermissions: { owner: ["view", "create", "edit", "delete"], admin: ["view", "create", "edit", "delete"] } };
const publicObject = { ...privateObject, id: "team_notes", singularLabel: "PUBLIC_SCHEMA_LABEL", pluralLabel: "PUBLIC_SCHEMA_LABELS", rolePermissions: { ...privateObject.rolePermissions, manager: ["view"], member: ["view"], client: ["view"] } };
try {
  await getOrganizationConfiguration(A, "fixture-bootstrap", root); await getOrganizationConfiguration(B, "fixture-bootstrap", root);
  await publishConfigurationChange({ tenantId: A, actor: "fixture-bootstrap", root, entitlements: plan, expectedVersion: 1, summary: "Prepared fixture types", patch: {
    customObjects: [privateObject, publicObject], forms: [{ id: "private_form", name: "PRIVATE_FORM_LABEL", objectId: "private_notes", fieldIds: ["memo"], public: false }, { id: "team_form", name: "PUBLIC_FORM_LABEL", objectId: "team_notes", fieldIds: ["memo"], public: false }],
    dashboards: [{ id: "owner_board", name: "PRIVATE_DASHBOARD_LABEL", scope: "owner", widgets: [] }], workflows: [{ id: "owner_flow", name: "PRIVATE_WORKFLOW_LABEL", enabled: false, trigger: "manual", actions: [] }],
  } });
  registerWorkspaceCustomizationRoutes(app, { root, entitlements: () => plan,
    authorize(request, reply) { const kind = request.headers["x-fixture-actor"];
      if (kind === "none") { reply.code(401).send({ ok: false }); return undefined; }
      if (kind === "legacy") return { id: "fixture-local-operator", label: "Operator", role: "admin", canManageAccess: true };
      if (kind === "local") return { id: "local:" + sid, label: "Local fixture", role: "client", canManageAccess: false, userId: user, authSessionId: sid, clientId: A };
      return structuredClone(actor); },
    tenantForSession: (_session, requested) => requested || A,
    async loadCurrentSession(id) { loads++; if (!valid || id !== sid) return undefined; return { id: "db:" + sid, userId: differentUser ? "other-user" : user, authSessionId: sid, isSuperAdmin: globalOperator,
      memberships: role === "absent" ? [] : [{ orgId: A, role: loads >= denyAt ? "member" : role }] }; },
  });
  const request = (method: "GET" | "POST", action = "config", payload?: unknown, mode = "db", origin = "https://app.phantomforce.online") => app.inject({ method,
    url: "/phantom-ai/customization/" + action + (method === "GET" ? "?tenant_id=" + A : ""), headers: { "x-fixture-actor": mode, ...(method === "POST" ? { origin, "content-type": "application/json" } : {}) }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
  let response = await request("GET"), body = response.json();
  check(response.statusCode === 200 && body.can_manage_definitions && body.can_manage_configuration && body.configuration.customObjects.length === 2, "Actual workspace owner can recover definitions without a platform flag.");
  role = "member"; actor.canManageAccess = true; actor.isSuperAdmin = true;
  response = await request("GET"); body = response.json();
  check(response.statusCode === 200 && !body.can_manage_configuration && !body.can_manage_definitions, "Stale platform flags do not replace fresh database truth.");
  check(body.configuration.customObjects.length === 1 && body.configuration.customObjects[0].id === "team_notes" && body.configuration.forms.length === 1, "Configuration GET honors exact published view permissions and form references.");
  check(!response.body.includes("PRIVATE_SCHEMA_LABEL") && !response.body.includes("PRIVATE_FORM_LABEL") && !response.body.includes("PRIVATE_DASHBOARD_LABEL") && !response.body.includes("PRIVATE_WORKFLOW_LABEL") && body.version_count === 0, "Hidden definitions cannot leak through config metadata, references or history counts.");
  check((await request("GET", "versions")).statusCode === 403, "Member cannot inspect definition audit history.");
  role = "manager"; response = await request("GET"); body = response.json();
  check(response.statusCode === 200 && body.configuration.customObjects.length === 1 && !body.can_manage_definitions && !body.can_manage_configuration, "An exact manager view permission never grants owner/admin definition management."); role = "member";
  check((await request("POST", "preview", { tenant_id: A, patch: { theme: { primary: "#112233" } } })).statusCode === 403, "Member cannot publish configuration through old owner-shaped flags.");
  globalOperator = true;
  response = await request("GET"); body = response.json(); check(body.can_manage_configuration && !body.can_manage_definitions, "A verified platform operator retains cosmetics, separately from workspace schema authority.");
  response = await request("POST", "preview", { tenant_id: A, patch: { theme: { primary: "#112233" } } });
  check(response.statusCode === 200 && !response.body.includes("PRIVATE_SCHEMA_LABEL") && response.json().can_manage_definitions === false, "Cosmetic preview does not disclose hidden definitions through candidate configuration.");
  const before = await readFile(configurationDocumentPath(A, root));
  for (const patch of [{ customObjects: [] }, { forms: [] }, { workflows: [] }, { dashboards: [] }]) check((await request("POST", "publish", { tenant_id: A, patch, expected_version: 2 })).statusCode === 403, "A global flag cannot edit private definition-bearing fields.");
  assert.deepEqual(await readFile(configurationDocumentPath(A, root)), before); checks++;
  check((await request("POST", "reset", { tenant_id: A })).statusCode === 403 && (await request("POST", "rollback", { tenant_id: A, version: 1 })).statusCode === 403, "Reset and rollback cannot bypass definition authority.");
  role = "absent"; response = await request("GET"); check(response.statusCode === 200 && response.json().configuration.customObjects.length === 0, "A current platform operator with no workspace membership gets no private schema metadata.");
  globalOperator = false; check((await request("GET")).statusCode === 403, "Absent actual membership denies the request.");
  role = "owner"; valid = false; check((await request("GET")).statusCode === 403, "Revoked session cannot read configuration."); valid = true;
  differentUser = true; check((await request("GET")).statusCode === 403, "Session identity replacement cannot load prior workspace settings."); differentUser = false;
  check((await request("POST", "publish", { tenant_id: A, patch: { theme: { primary: "#112233" } } }, "db", "https://untrusted.example")).statusCode === 403, "Database mutations require the trusted application origin.");
  response = await request("GET", "config", undefined, "legacy"); check(response.statusCode === 200 && response.json().can_manage_configuration && !response.body.includes("PRIVATE_SCHEMA_LABEL"), "Legacy operator metadata retains cosmetic use without private definition disclosure.");
  response = await request("POST", "publish", { tenant_id: A, expected_version: 2, patch: { theme: { primary: "#334455" } } }, "legacy");
  check(response.statusCode === 200 && !response.body.includes("PRIVATE_SCHEMA_LABEL") && response.json().result.configuration.theme.primary === "#334455", "Legacy cosmetic publish persists and filters its complete result.");
  check((await request("POST", "publish", { tenant_id: A, patch: { customObjects: [] } }, "legacy")).statusCode === 403, "Legacy operator cannot modify actual private type permissions.");
  response = await request("GET", "config", undefined, "local"); check(response.statusCode === 200 && !response.json().can_manage_configuration && !response.body.includes("PRIVATE_SCHEMA_LABEL"), "Existing local customer branding remains readable with no private record capability.");
  check((await request("GET", "config", undefined, "none")).statusCode === 401, "Unauthenticated requests remain unauthenticated.");
  actor.canManageAccess = false; actor.isSuperAdmin = false; denyAt = loads + 3; const beforeLoss = await readFile(configurationDocumentPath(A, root));
  response = await request("POST", "publish", { tenant_id: A, expected_version: 3, patch: { customObjects: [privateObject, publicObject] } });
  check(response.statusCode === 403 && !response.body.includes("PRIVATE_SCHEMA_LABEL"), "Actual callback rechecks a role lost during preview before private publication.");
  assert.deepEqual(await readFile(configurationDocumentPath(A, root)), beforeLoss); checks++;
  denyAt = Infinity;
  response = await request("POST", "publish", { tenant_id: A, expected_version: 3, patch: { customObjects: [privateObject, publicObject] } });
  check(response.statusCode === 200 && response.json().can_manage_definitions, "Current ordinary workspace owner can publish definitions after fresh authority succeeds.");
  check(response.headers["cache-control"] === "private, no-store", "Private settings responses cannot be cached.");
  console.log(JSON.stringify({ ok: true, suite: "workspace-customization-authority", checks, actualServiceStores: true, noProviderCalls: true }));
} finally { await app.close(); await rm(root, { recursive: true, force: true }); }
