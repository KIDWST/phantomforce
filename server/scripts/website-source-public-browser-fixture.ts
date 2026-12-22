/** Test-only local servers/store custody. No production config or provider IO. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { join } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import type { AccessSession } from "../src/access/session.js";
import { makePaywallPreHandler } from "../src/access/paywall-guard.js";
import { createWebsiteSourceAuthority } from "../src/business-workspaces/website-source-authority.js";
import { registerWebsiteSourceRoutes } from "../src/business-workspaces/website-source-routes.js";
import { createWorkspaceIntake, patchWorkspaceIntake } from "../src/business-workspaces/workspace-intake-store.js";
import { registerWorkspaceIntakeRoutes } from "../src/business-workspaces/workspace-intake-routes.js";
import { createWorkspaceIntakeProjections } from "../src/business-workspaces/workspace-intake-projections.js";
import { registerOperationsInboxRoutes } from "../src/business-workspaces/operations-inbox-routes.js";
import { listOperationsInboxCategories } from "../src/business-workspaces/operations-inbox.js";
import { registerAnalyticsSourceRoutes } from "../src/business-workspaces/analytics-source-routes.js";
import { createWorkspaceWebsiteAnalytics } from "../src/business-workspaces/website-source-projections.js";
import { readWebsiteSourceAggregates, WebsiteSourceError } from "../src/business-workspaces/website-source-store.js";

const root = process.argv[2]!, origins = JSON.parse(process.argv[3] || "[]") as string[];
assert.ok(root && origins.length === 2);
for (const origin of origins) { const url = new URL(origin); assert.equal(url.origin, origin); assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.protocol, "http:"); }
const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, "127.0.0.1", resolve));
const address = reservation.address(); assert.ok(address && typeof address !== "string"); const port = address.port;
await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
const publicOrigin = "http://127.0.0.1:" + port, websiteRoot = join(root, "websites"), intakeRoot = join(root, "intake"), inboxRoot = join(root, "inbox"), analyticsRoot = join(root, "analytics");
const tenants = ["client-chicagoshots", "hot-flash-docs", "gridiron-queens"], userId = "synthetic-browser-manager", sessionId = "synthetic-browser-current-session";
const session = (): AccessSession => ({ id: "db:" + sessionId, userId, authSessionId: sessionId, label: "Synthetic current manager", role: "client", canManageAccess: false, subscriptionActive: true,
  memberships: tenants.map(orgId => ({ orgId, orgName: orgId, role: "owner" as const })) });
const loadCurrentSession = async () => session();
const authorize = (request: any, reply: any) => request.headers["x-fixture-user"] === userId ? session() : (reply.code(401).send({ ok: false, error: "Synthetic login required" }), undefined);
const authority = createWebsiteSourceAuthority({ loadLogin: async id => id === sessionId ? { id, userId, expiresAt: new Date(Date.now() + 3600_000), revokedAt: null, memberships: tenants.map(orgId => ({ orgId, role: "owner" })) } : null });
const app = Fastify({ logger: false }), requests: Array<Record<string, unknown>> = [];
let activeSignalWrites = 0, signalWriteSequence = 0;
const signalWriteWaiters = new Set<() => void>();
const isPublicSignalWrite = (request: { method: string; url: string }) => request.method === "POST"
  && request.url.split("?", 1)[0]!.startsWith("/api/public/workspace-websites/")
  && request.url.split("?", 1)[0]!.endsWith("/events");
app.addHook("onRequest", async request => {
  if (isPublicSignalWrite(request)) { activeSignalWrites++; signalWriteSequence++; }
});
// Deliberately mirror the real global guards; public route config must override
// credentials:true and anonymous POST must pass only the exact paywall exception.
await app.register(cors, { origin: true, credentials: true });
app.addHook("preHandler", makePaywallPreHandler(request => request.headers["x-fixture-user"] === userId ? session() : undefined));
app.addHook("onResponse", async (request, reply) => {
  if (isPublicSignalWrite(request)) {
    activeSignalWrites--;
    if (activeSignalWrites === 0) for (const resolve of signalWriteWaiters) { signalWriteWaiters.delete(resolve); resolve(); }
  }
  if (!request.url.startsWith("/api/public/")) return;
  assert.ok(requests.length < 500);
  requests.push({ path: request.url.split("?")[0], method: request.method, status: reply.statusCode, origin: request.headers.origin || null,
    cookie: Boolean(request.headers.cookie), authorization: Boolean(request.headers.authorization), session: Boolean(request.headers["x-phantomforce-session"]), referrer: Boolean(request.headers.referer),
    body: request.body || null, allowOrigin: reply.getHeader("access-control-allow-origin") || null, allowCredentials: reply.getHeader("access-control-allow-credentials") || null });
});
registerWebsiteSourceRoutes(app, { root: websiteRoot, intakeRoot, authority, authorize, publicOrigin, allowLoopbackOrigins: true, allowedOrigins: [publicOrigin], canWrite: () => true });
registerWorkspaceIntakeRoutes(app, { root: intakeRoot, authorize, loadCurrentSession, allowedOrigins: [publicOrigin], canWrite: () => true });
const intake = createWorkspaceIntakeProjections({ root: intakeRoot, loadCurrentSession, categories: tenant => listOperationsInboxCategories(tenant, { root: inboxRoot }) });
registerOperationsInboxRoutes(app, { root: inboxRoot, projectors: [], sources: [], authorize, loadCurrentSession, canWrite: () => true, allowedOrigins: [publicOrigin], ephemeralFactory: actor => intake.inboxFactory(actor) });
const analytics = createWorkspaceWebsiteAnalytics({ root: websiteRoot, intakeRoot, loadCurrentSession, allowLoopbackOrigins: true });
registerAnalyticsSourceRoutes(app, { root: analyticsRoot, authorize, loadCurrentSession, canWrite: () => true, allowedOrigins: [publicOrigin], businessRecords: async () => [], additionalAdaptersFactory: actor => analytics.analyticsAdaptersFactory(actor) });
for (const [url, type, source] of [
  ["/app/intake.html", "text/html; charset=utf-8", "../../app/intake.html"],
  ["/app/intake.css", "text/css; charset=utf-8", "../../app/intake.css"],
  ["/app/js/workspace-intake-public.js", "text/javascript; charset=utf-8", "../../app/js/workspace-intake-public.js"],
] as const) app.get(url, async (_request, reply) => reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("x-frame-options", "DENY")
  .header("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'").type(type).send(await readFile(new URL(source, import.meta.url))));
const api = async (tenant: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, payload?: object) => {
  const result = await app.inject({ method, url: path, headers: { "x-fixture-user": userId, "x-phantomforce-business": tenant, origin: publicOrigin }, ...(payload ? { payload } : {}) });
  if (result.statusCode >= 400) throw Error("Synthetic protected API failed: " + result.statusCode + " " + result.json().code);
  return result.json();
};
const waitForSignalWrites = async () => {
  while (activeSignalWrites > 0) await new Promise<void>(resolve => signalWriteWaiters.add(resolve));
};
const readSettledAggregates = async () => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const startingSequence = signalWriteSequence;
    await waitForSignalWrites();
    try {
      return await Promise.all(tenants.map(async tenantId => ({ tenantId, ...(await readWebsiteSourceAggregates(tenantId, {
        root: websiteRoot, intakeRoot, actorId: userId, authorize: async () => true as const, allowLoopbackOrigins: true,
      })) })));
    } catch (error) {
      const inFlightSignalAppend = error instanceof WebsiteSourceError && error.code === "WEBSITE_SOURCE_RECOVERY_REQUIRED"
        && (activeSignalWrites > 0 || signalWriteSequence !== startingSequence);
      if (!inFlightSignalAppend) throw error;
    }
  }
  throw Error("Synthetic public signal did not settle before its aggregate read");
};
const brands: Array<any> = [];
await app.ready();
for (const [index, tenantId] of tenants.entries()) {
  const form = await createWorkspaceIntake(tenantId, { expectedVersion: 0, idempotencyKey: "synthetic-intake-" + index }, { root: intakeRoot, authorize: async () => true });
  await patchWorkspaceIntake(tenantId, { expectedVersion: form.form.version, enabled: true, title: "Contact " + tenantId }, { root: intakeRoot, authorize: async () => true });
  const created = await api(tenantId, "POST", "/api/business-workspaces/websites", { expectedVersion: 0, idempotencyKey: "synthetic-browser-install-" + index, label: "Synthetic " + tenantId, origin: origins[index === 0 ? 0 : 1], contactEnabled: true });
  const enabled = await api(tenantId, "PATCH", "/api/business-workspaces/websites/" + created.installation.id, { expectedVersion: created.installation.version, enabled: true });
  brands.push({ tenantId, formId: form.form.formId, ...enabled.installation });
}
await app.listen({ port, host: "127.0.0.1" });
console.log(JSON.stringify({ ready: true, publicOrigin, brands }));
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
try {
  for await (const line of lines) {
    try {
      assert.ok(line.length < 16000); const input = JSON.parse(line), brand = brands.find(row => row.tenantId === input.tenantId);
      let value: unknown;
      if (input.command === "snapshot") value = { requests, aggregates: await readSettledAggregates() };
      else if (input.command === "pause" || input.command === "enable" || input.command === "rotate") {
        assert.ok(brand);
        const path = "/api/business-workspaces/websites/" + brand.id;
        const result = await api(brand.tenantId, input.command === "rotate" ? "POST" : "PATCH", path + (input.command === "rotate" ? "/rotate" : ""),
          { expectedVersion: brand.version, ...(input.command === "rotate" ? {} : { enabled: input.command === "enable" }) });
        Object.assign(brand, result.installation); value = brand;
      } else if (input.command === "inbox") {
        assert.ok(brand); value = await api(brand.tenantId, "GET", "/api/business-workspaces/inbox");
      } else if (input.command === "triage") {
        assert.ok(brand); const inbox = await api(brand.tenantId, "GET", "/api/business-workspaces/inbox"), item = inbox.items.find((row: any) => row.body.includes(input.message));
        assert.ok(item);
        const category = await api(brand.tenantId, "POST", "/api/business-workspaces/inbox/categories", { name: "Website visitors" });
        await api(brand.tenantId, "PATCH", "/api/business-workspaces/inbox/items/" + item.id, { expectedVersion: item.version, categoryId: category.category.id, notes: "Synthetic retained website note" });
        const current = await api(brand.tenantId, "GET", "/api/business-workspaces/inbox"); value = { categoryId: category.category.id, item: current.items.find((row: any) => row.id === item.id) };
      } else if (input.command === "analytics") {
        assert.ok(brand); const before = await api(brand.tenantId, "GET", "/api/business-workspaces/analytics/sources");
        for (const candidate of before.candidates.filter((row: any) => row.label.startsWith("Website ·"))) await api(brand.tenantId, "POST", "/api/business-workspaces/analytics/sources", { label: candidate.label, kind: "linked", candidateId: candidate.id, idempotencyKey: "browser-chart-" + candidate.id });
        value = await api(brand.tenantId, "GET", "/api/business-workspaces/analytics/sources");
      } else if (input.command === "close") { console.log(JSON.stringify({ id: input.id, ok: true })); break; }
      else throw Error("Unknown synthetic command");
      console.log(JSON.stringify({ id: input.id, ok: true, value }));
    } catch {
      console.log(JSON.stringify({ id: (() => { try { return JSON.parse(line).id; } catch { return null; } })(), ok: false, error: "synthetic_fixture_failed" }));
    }
  }
} finally { await app.close(); lines.close(); }
