/** Actual global CORS/paywall -> website/intake routes -> private stores.
 * Every login, domain, event and message is an isolated synthetic fixture. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import type { AccessSession } from "../src/access/session.js";
import { makePaywallPreHandler } from "../src/access/paywall-guard.js";
import { createWebsiteSourceAuthority } from "../src/business-workspaces/website-source-authority.js";
import { registerWebsiteSourceRoutes } from "../src/business-workspaces/website-source-routes.js";
import { listWebsiteSources, patchWebsiteSource, readWebsiteSourceAggregates, websiteSourceDocumentPath } from "../src/business-workspaces/website-source-store.js";
import { createWorkspaceIntake, patchWorkspaceIntake } from "../src/business-workspaces/workspace-intake-store.js";
import { registerWorkspaceIntakeRoutes } from "../src/business-workspaces/workspace-intake-routes.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-website-http-")), root = join(temporary, "sources"), gateRoot = join(temporary, "gates"), intakeRoot = join(temporary, "intake");
const tenants = ["hot-flash-docs", "gridiron-queens", "client-chicagoshots"], tenant = tenants[0], prefix = "/api/business-workspaces/websites", applicationOrigin = "https://app.phantomforce.online", websiteOrigin = "https://hotflash.example:8443";
const userId = "fixture-website-user", authSessionId = "fixture-original-website-login";
let at = Date.now(), role: "owner" | "member" = "owner", revoked = false, currentUserId = userId, paid = true, checks = 0;
let lateAction: null | (() => Promise<void> | void) = null;
const now = () => at, opaque = () => randomBytes(32).toString("base64url");
const check = (condition: unknown, label: string) => { assert.ok(condition, label); checks++; };
const equal = (actual: unknown, expected: unknown, label = "") => { assert.deepEqual(actual, expected, label); checks++; };
const session: AccessSession = { id: "db:" + authSessionId, authSessionId, userId, label: "Synthetic original login", role: "client", orgId: tenant, canManageAccess: false,
  subscriptionActive: true, memberships: tenants.map(orgId => ({ orgId, orgName: orgId, role: "owner" })) };
const resolveSession = (request: { headers: Record<string, unknown> }) => request.headers.authorization === "Bearer fixture-website-owner" ? structuredClone(session) : undefined;
const authority = createWebsiteSourceAuthority({ now, loadLogin: async id => id === authSessionId ? { id, userId: currentUserId, expiresAt: new Date(at + 120_000), revokedAt: revoked ? new Date(at) : null, memberships: tenants.map(orgId => ({ orgId, role })) } : null });
const storeOptions = { root, gateRoot, intakeRoot, now, actorId: userId, authorize: async () => true as const };
const app = Fastify({ logger: false });
await app.register(cors, { origin: [applicationOrigin], credentials: true, allowedHeaders: ["Content-Type", "Authorization", "x-phantomforce-business"] });
app.addHook("preHandler", makePaywallPreHandler(request => resolveSession(request)));
app.addHook("onSend", async (_request, _reply, payload) => { const action = lateAction; lateAction = null; await action?.(); return payload; });
registerWebsiteSourceRoutes(app, { ...storeOptions, authority, canWrite: () => paid, authorize(request, reply) { const result = resolveSession(request); if (!result) { reply.code(401).send({ ok: false }); return; } return result; } });
registerWorkspaceIntakeRoutes(app, { root: intakeRoot, now });
const headers = (selected = tenant) => ({ authorization: "Bearer fixture-website-owner", "x-phantomforce-business": selected, origin: applicationOrigin, "sec-fetch-site": "same-origin", "content-type": "application/json" });
const publicHeaders = (origin = websiteOrigin) => ({ origin, "content-type": "application/json", "sec-fetch-site": "cross-site" });
const privateRequest = (method: "GET" | "POST" | "PATCH" | "DELETE", path = "", payload?: object, selected = tenant) => app.inject({ method, url: prefix + path, headers: headers(selected), ...(payload ? { payload } : {}) });
async function privateList() { const result = await privateRequest("GET"); equal(result.statusCode, 200, result.body); return result.json(); }
try {
  const anonymous = await app.inject({ method: "GET", url: prefix }); equal(anonymous.statusCode, 401); check(String(anonymous.headers["cache-control"]).includes("no-store"), "Unauthorized private views stay uncacheable");
  const created = await privateRequest("POST", "", { expectedVersion: 0, idempotencyKey: "fixture-create-website-http", label: "Hot Flash Docs", origin: websiteOrigin }); equal(created.statusCode, 201, created.body);
  let row = created.json().installation; equal(row.state, "paused"); equal(row.lastReceivedAt, null); equal(row.contact.available, false);
  const installationId = row.installationId, publicId = row.publicId, publicPath = `/api/public/workspace-websites/${tenant}/${publicId}`;
  const pausedScript = await app.inject({ method: "GET", url: publicPath + "/install.js", headers: { origin: websiteOrigin } }); equal(pausedScript.statusCode, 404, pausedScript.body);
  const missingScope = await app.inject({ method: "GET", url: prefix, headers: { authorization: headers().authorization } }); equal(missingScope.statusCode, 400);
  const forged = await app.inject({ method: "POST", url: prefix, headers: { ...headers(), origin: "https://foreign.example" }, payload: { expectedVersion: 0, idempotencyKey: "fixture-foreign", label: "Wrong", origin: websiteOrigin } }); equal(forged.statusCode, 403);
  const query = await app.inject({ method: "POST", url: prefix + "?other=ignored", headers: headers(), payload: { expectedVersion: 0, idempotencyKey: "fixture-query", label: "Wrong", origin: websiteOrigin } }); equal(query.statusCode, 400);
  role = "member"; const member = await privateList(); equal(member.canManage, false); check(!JSON.stringify(member).includes(publicId) && !JSON.stringify(member).includes(installationId), "Current members get no installation capabilities");
  equal((await privateRequest("PATCH", "/" + row.id, { expectedVersion: row.version, enabled: true })).statusCode, 403); role = "owner";
  const enabled = await privateRequest("PATCH", "/" + row.id, { expectedVersion: row.version, enabled: true }); equal(enabled.statusCode, 200, enabled.body); row = enabled.json().installation; equal(row.state, "waiting");
  const preflight = await app.inject({ method: "OPTIONS", url: publicPath + "/events", headers: { origin: websiteOrigin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  equal(preflight.statusCode, 204, preflight.body); equal(preflight.headers["access-control-allow-origin"], websiteOrigin); equal(preflight.headers["access-control-allow-credentials"], undefined);
  const unsafePreflight = await app.inject({ method: "OPTIONS", url: publicPath + "/events", headers: { origin: websiteOrigin, "access-control-request-method": "POST", "access-control-request-headers": "authorization" } }); equal(unsafePreflight.statusCode, 403);
  const script = await app.inject({ method: "GET", url: publicPath + "/install.js", headers: { origin: websiteOrigin } }); equal(script.statusCode, 200, script.body); equal(script.headers["access-control-allow-origin"], websiteOrigin); equal(script.headers["access-control-allow-credentials"], undefined);
  check(String(script.headers["content-type"]).startsWith("application/javascript") && String(script.headers["cache-control"]).includes("no-store"), "Actual script has executable content type and no-store");
  check(script.body.includes("startPhantomForceWebsiteSignals") && script.body.includes(publicId) && !script.body.includes(installationId) && !script.body.includes(userId), "Public code contains no private record or actor references");
  const firstEvent = { eventId: opaque(), event: "page_view" };
  const accepted = await app.inject({ method: "POST", url: publicPath + "/events", headers: publicHeaders(), payload: firstEvent }); equal(accepted.statusCode, 201, accepted.body); equal(accepted.json().received, true); equal(accepted.headers["access-control-allow-credentials"], undefined);
  const duplicate = await app.inject({ method: "POST", url: publicPath + "/events", headers: publicHeaders(), payload: firstEvent }); equal(duplicate.statusCode, 200); equal(duplicate.json().duplicate, true);
  const bytesBefore = await readFile(websiteSourceDocumentPath(tenant, root));
  for (const [body, origin, status] of [[{ ...firstEvent, event: "contact_open" }, websiteOrigin, 404], [{ ...firstEvent, path: "/PRIVATE_QUERY" }, websiteOrigin, 400], [{ eventId: opaque(), event: "page_view" }, "https://foreign.example", 403]] as const) {
    const result = await app.inject({ method: "POST", url: publicPath + "/events", headers: publicHeaders(origin), payload: body }); equal(result.statusCode, status, result.body);
  }
  equal(await readFile(websiteSourceDocumentPath(tenant, root)), bytesBefore, "Rejected/extra-field/foreign-origin events leave the durable source unchanged");
  const absentOrigin = await app.inject({ method: "POST", url: publicPath + "/events", payload: { eventId: opaque(), event: "page_view" } }); equal(absentOrigin.statusCode, 403);
  const aliasOrigin = await app.inject({ method: "GET", url: publicPath + "/install.js", headers: { origin: websiteOrigin + "/" } }); equal(aliasOrigin.statusCode, 403);
  const crossTenant = await app.inject({ method: "POST", url: publicPath.replace(tenant, tenants[1]) + "/events", headers: publicHeaders(), payload: { eventId: opaque(), event: "page_view" } }); equal(crossTenant.statusCode, 404);
  equal((await readWebsiteSourceAggregates(tenant, storeOptions)).installations[0].days[0].page_view, 1, "One accepted ID records exactly one count");
  lateAction = () => { role = "member"; };
  const lateMember = await privateRequest("GET"); equal(lateMember.statusCode, 403, lateMember.body); check(!lateMember.body.includes(publicId), "Demotion during final send cannot release the built private code"); role = "owner";
  row = (await privateList()).installations[0];
  lateAction = async () => { await patchWebsiteSource(tenant, row.id, { expectedVersion: row.version, enabled: false }, storeOptions); };
  const latePaused = await app.inject({ method: "GET", url: publicPath + "/install.js", headers: { origin: websiteOrigin } }); equal(latePaused.statusCode, 409, latePaused.body); check(!latePaused.body.includes("startPhantomForceWebsiteSignals"), "A late pause removes held executable installation code");
  revoked = true; equal((await privateRequest("GET")).statusCode, 403); revoked = false; currentUserId = "wrong-user"; equal((await privateRequest("GET")).statusCode, 403); currentUserId = userId;
  paid = false; equal((await privateList()).canManage, false); equal((await privateRequest("PATCH", "/" + row.id, { expectedVersion: row.version + 1, enabled: true })).statusCode, 403); paid = true;
  const intakeOptions = { root: intakeRoot, now, authorize: async () => true };
  const form = await createWorkspaceIntake(tenant, { expectedVersion: 0, idempotencyKey: "fixture-intake-paywall" }, intakeOptions);
  const enabledForm = await patchWorkspaceIntake(tenant, { expectedVersion: form.form!.version, enabled: true }, intakeOptions);
  const message = { idempotencyKey: "fixture-anonymous-intake", kind: "question", name: "Fixture Visitor", email: "", message: "A synthetic website question", startedAt: at - 5000, website: "" };
  const missingForm = await app.inject({ method: "POST", url: `/api/public/workspace-intake/${tenant}/${"A".repeat(43)}/submissions`, headers: { origin: applicationOrigin, "content-type": "application/json" }, payload: message }); equal(missingForm.statusCode, 404, "An anonymous hosted submission crosses the exact global paywall boundary into its actual form validation");
  const messagePath = `/api/public/workspace-intake/${tenant}/${enabledForm.formId}/submissions`;
  const delivered = await app.inject({ method: "POST", url: messagePath, headers: { origin: applicationOrigin, "content-type": "application/json" }, payload: message }); equal(delivered.statusCode, 201, delivered.body); equal(delivered.json().received, true);
  const directForeign = await app.inject({ method: "POST", url: messagePath, headers: publicHeaders(), payload: { ...message, idempotencyKey: "fixture-foreign-intake" } }); equal(directForeign.statusCode, 403, "Website installation never broadens the hosted intake submission origin policy");
  console.log(`PASS website source HTTP: ${checks} real CORS/paywall/authority/store/public-script/event/hosted-intake boundaries; synthetic data only.`);
} finally {
  await app.close();
  const leaf = relative(resolve(tmpdir()), resolve(temporary)); if (!leaf || leaf.startsWith("..") || resolve(temporary) === resolve(tmpdir())) throw Error("Unsafe fixture cleanup");
  await rm(temporary, { recursive: true, force: true });
}
