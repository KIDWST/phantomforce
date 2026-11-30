/** Actual website settings client -> Fastify -> canonical website/intake stores.
 * Synthetic DB, domains and browser events only. No external transport. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createWebsiteSourceAuthority } from "../src/business-workspaces/website-source-authority.js";
import { registerWebsiteSourceRoutes } from "../src/business-workspaces/website-source-routes.js";
import { createWorkspaceIntake, patchWorkspaceIntake } from "../src/business-workspaces/workspace-intake-store.js";
const clientModule = new URL("../../app/js/website-source-client.js", import.meta.url).href;
const { createWebsiteSourceClient } = await import(clientModule);
const temporary = await mkdtemp(join(tmpdir(), "pf-website-client-http-")), sourceRoot = join(temporary, "websites"), gateRoot = join(temporary, "definition-gates"), intakeRoot = join(temporary, "intake");
const app = Fastify({ logger: false }), tenants = ["hot-flash-docs", "gridiron-queens", "client-chicagoshots"], prefix = "/api/business-workspaces/websites", origin = "https://app.phantomforce.online", userId = "fixture-website-manager", sessionId = "fixture-website-current-session";
let at = Date.now(), role: "owner" | "member" = "owner", paid = true, checks = 0;
const now = () => at, check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (a: unknown, b: unknown, label = "") => { assert.deepEqual(a, b, label); checks++; };
const authority = createWebsiteSourceAuthority({ now, loadLogin: async id => id === sessionId ? { id, userId, expiresAt: new Date(at + 60000), revokedAt: null, memberships: tenants.map(orgId => ({ orgId, role })) } : null });
registerWebsiteSourceRoutes(app, { root: sourceRoot, gateRoot, intakeRoot, now, authority, canWrite: () => paid, authorize(request, reply) {
  if (request.headers.authorization !== "Bearer fixture-website-token" || request.headers["x-phantomforce-session"] !== sessionId) { reply.code(401).send({ ok: false }); return; }
  return { id: "db:" + sessionId, userId, authSessionId: sessionId, label: "Fixture DB login", role: "client", canManageAccess: false, memberships: tenants.map(orgId => ({ orgId, orgName: orgId, role: "owner" as const })) } satisfies AccessSession;
} });
function client(tenantId: string) { return createWebsiteSourceClient({ getTenant: () => tenantId, getToken: () => "fixture-website-token", getSessionId: () => sessionId, eventTarget: new EventTarget(), fetcher: async (url: string, options: RequestInit) => {
  const result = await app.inject({ method: options.method as "GET" | "POST" | "PATCH" | "DELETE", url, headers: { ...(options.headers as Record<string, string>), origin, "sec-fetch-site": "same-origin" }, ...(options.body ? { payload: String(options.body) } : {}) });
  return new Response(result.body, { status: result.statusCode, headers: result.headers as Record<string, string> });
} }); }
const privateHeaders = (tenant: string) => ({ authorization: "Bearer fixture-website-token", "x-phantomforce-session": sessionId, "x-phantomforce-business": tenant });
async function rawList(tenant: string) { const result = await app.inject({ method: "GET", url: prefix, headers: privateHeaders(tenant) }); assert.equal(result.statusCode, 200, result.body); return result.json(); }
try {
  const clients = tenants.map(client), ids: string[] = [];
  for (const [index, tenant] of tenants.entries()) {
    const c = clients[index], empty = await c.load(); equal(empty.installations, [], "Each brand starts with its own empty registry");
    const created = await c.create({ label: tenant + " website", origin: `https://${tenant}.example:8443/`, idempotencyKey: "fixture-create-" + tenant });
    check(created.installation.state === "paused" && !created.installation.enabled && created.installation.currentPublicLastReceivedAt === null, "Actual created DTO is paused with unknown receipts");
    equal(created.installation.origin, `https://${tenant}.example:8443`, "A nondefault HTTPS port is part of the exact canonical origin");
    check(created.installation.install.snippet.includes('crossorigin="anonymous"') && created.installation.install.snippet.includes('referrerpolicy="no-referrer"'), "The client accepts the server-issued private install materials");
    ids.push(created.installation.id);
    equal((await c.load()).installations.length, 1, "A brand sees only its own website installation");
  }
  equal(new Set(ids).size, 3, "Independent workspaces receive distinct row identities");
  const A = tenants[0], c = clients[0]; let row = (await c.load()).installations[0];
  await assert.rejects(c.patch(row, { contactEnabled: true }), (error: any) => error.code === "WEBSITE_CONTACT_UNAVAILABLE" && error.message.includes("hosted contact form")); checks++;
  equal((await c.load()).installations[0].version, row.version, "Missing form refusal does not claim or publish a changed website setup");
  const intakeOptions = { root: intakeRoot, now, authorize: async () => true }, form = await createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: "fixture-hosted-form" }, intakeOptions);
  await patchWorkspaceIntake(A, { expectedVersion: form.form!.version, enabled: true }, intakeOptions);
  row = (await c.patch(row, { enabled: true, contactEnabled: true })).installation;
  check(row.state === "waiting" && row.contact.available && row.contact.state === "available", "Explicit contact opt-in composes with the real existing hosted form");
  check(row.install.contactSnippet.includes("&amp;form=") && row.install.contactSnippet.includes('data-phantomforce-contact='), "The actual HTML-escaped contact snippet passes the client contract without being executed");
  const raw = (await rawList(A)).installations[0], publicId = raw.publicId, installationId = raw.installationId, eventPath = `/api/public/workspace-websites/${A}/${publicId}/events`;
  const event = { eventId: randomBytes(32).toString("base64url"), event: "page_view" };
  const received = await app.inject({ method: "POST", url: eventPath, headers: { origin: row.origin, "content-type": "application/json" }, payload: event }); equal(received.statusCode, 201, received.body);
  const duplicate = await app.inject({ method: "POST", url: eventPath, headers: { origin: row.origin, "content-type": "application/json" }, payload: event }); equal(duplicate.statusCode, 200); equal(duplicate.json().duplicate, true);
  row = (await c.load()).installations[0]; check(row.state === "receiving" && row.currentPublicLastReceivedAt === new Date(at).toISOString(), "Only the canonical accepted receipt changes the client-visible status");
  const beforeRotate = row;
  row = (await c.rotate(row)).installation;
  const afterRotate = (await rawList(A)).installations[0];
  check(row.state === "waiting" && row.currentPublicLastReceivedAt === null && row.lastReceivedAt === beforeRotate.lastReceivedAt, "Rotation distinguishes new-code receipt state from retained historical receipts"); equal(afterRotate.installationId, installationId, "Code rotation preserves the Analytics incarnation"); check(afterRotate.publicId !== publicId && row.install.scriptUrl.includes(afterRotate.publicId), "Actual new public install code replaces its old locator");
  const oldSignal = await app.inject({ method: "POST", url: eventPath, headers: { origin: row.origin, "content-type": "application/json" }, payload: { ...event, eventId: randomBytes(32).toString("base64url") } }); equal(oldSignal.statusCode, 404, "A rotated old code cannot receive another signal");
  await assert.rejects(c.patch(beforeRotate, { label: "Stale edit" }), (error: any) => error.status === 409 && error.code === "WEBSITE_CONFLICT"); checks++;
  role = "member"; const member = await c.load(); check(member.canManage === false && member.installations[0].install === null, "Current member view composes without private installation materials"); const memberRaw = (await rawList(A)).installations[0]; check(!JSON.stringify(memberRaw).includes(afterRotate.publicId) && !Object.hasOwn(memberRaw, "installationId") && !Object.hasOwn(memberRaw.contact, "formId"), "Actual HTTP safe view omits public/install/form identifiers");
  await assert.rejects(c.patch(row, { enabled: false }), (error: any) => error.status === 403); checks++;
  role = "owner"; paid = false; check((await c.load()).canManage === false, "A current manager without write entitlement receives a safe read model"); paid = true;
  const removed = await c.remove(row); check(removed.removed && removed.id === row.id, "Actual DELETE JSON CAS receipt removes its exact row"); equal((await c.load()).installations, []); equal((await clients[1].load()).installations.length, 1, "Removing one workspace website preserves the other brand");
  const replacement = await c.create({ label: "New website", origin: row.origin, idempotencyKey: "fixture-replacement-site" }); check(replacement.installation.id !== row.id, "A removed record ID is never reused even for the same origin"); check((await rawList(A)).installations[0].installationId !== installationId, "Saved chart references cannot silently retarget a recreated website");
  for (const active of clients) active.destroy();
  console.log(`PASS website source client HTTP: ${checks} actual client/routes/website/intake/CAS/role/event interoperability checks; no external calls.`);
} finally { await app.close(); const tail = relative(resolve(tmpdir()), resolve(temporary)); if (!tail || tail === ".." || tail.startsWith("..\\") || tail.startsWith("../")) throw Error("Unsafe fixture cleanup"); await rm(temporary, { recursive: true, force: true }); }
