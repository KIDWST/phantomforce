/** ChicagoShots' owner-operated read-only MCP client. Provider consent and the
 * current PhantomForce DB session are independent, mandatory authorities. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant, validBusinessTenant } from "./business-scope.js";
import { createMetricoolStore, MetricoolStoreError, type MetricoolActor, type MetricoolStoreOptions } from "../connectors/metricool-store.js";
import { createMetricoolMcpClient, MetricoolMcpError } from "../connectors/metricool-mcp-client.js";
import { createMetricoolAnalyticsService } from "../connectors/metricool-analytics-service.js";
import { METRICOOL_NETWORKS, MetricoolDataError } from "../connectors/metricool-analytics-data.js";

export type MetricoolRouteOptions = {
  root?: string; encryption?: MetricoolStoreOptions["encryption"]; now?: () => number;
  client?: ReturnType<typeof createMetricoolMcpClient>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession) => boolean | Promise<boolean>;
  allowedOrigins?: string[];
};
const prefix = "/api/business-workspaces/metricool", empty = z.object({}).strict(), version = z.number().int().nonnegative().safe();
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), code = z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u);
export function registerMetricoolAnalyticsRoutes(app: FastifyInstance, options: MetricoolRouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  const writeAccess = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite), client = options.client || createMetricoolMcpClient();
  const origins = options.allowedOrigins || ["https://app.phantomforce.online"];
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
    const original = authorize(request, reply); if (!original) return null;
    if (!validBusinessTenant(request.headers["x-phantomforce-business"])) throw new MetricoolStoreError("METRICOOL_INPUT", 400);
    const trusted = structuredClone(original), scoped = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scoped);
    if (tenantId !== "client-chicagoshots" || !trusted.userId || !trusted.authSessionId || trusted.id !== "db:" + trusted.authSessionId) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
    // The shared binder pins this legacy selector after validating every carrier.
    // It is transport context, never part of a provider request or stored input.
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    const actor: MetricoolActor = Object.freeze({ tenantId, userId: trusted.userId, authSessionId: trusted.authSessionId });
    const admit: MetricoolStoreOptions["authorize"] = async (current, operation) => {
      if (current.tenantId !== actor.tenantId || current.userId !== actor.userId || current.authSessionId !== actor.authSessionId) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
      const entitled = operation === "read" || await writeAccess(trusted);
      const fresh = await loadSession(actor.authSessionId), members = fresh?.memberships?.filter(member => member.orgId === actor.tenantId) || [];
      if (!entitled || !fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || members.length !== 1 || !["owner", "admin"].includes(members[0]!.role)) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
      return true;
    };
    await admit(actor, mutation ? "provider" : "read");
    const store = createMetricoolStore({ root: options.root, encryption: options.encryption, now: options.now, authorize: admit });
    return { actor, service: createMetricoolAnalyticsService({ store, client, now: options.now }), canManage: await writeAccess(trusted) };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "METRICOOL_INPUT", error: "Check the connection request and try again." });
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String((error as { code?: unknown })?.code || ""))) return reply.code(403).send({ ok: false, code: "METRICOOL_AUTHORITY", error: "Current ChicagoShots owner authorization is required." });
    if (error instanceof MetricoolStoreError || error instanceof MetricoolMcpError || error instanceof MetricoolDataError) {
      const status = error instanceof MetricoolStoreError ? error.statusCode : error.code === "METRICOOL_RATE_LIMITED" ? 429 : 503;
      return reply.code(status).send({ ok: false, code: error.code, error: error.message });
    }
    return reply.code(503).send({ ok: false, code: "METRICOOL_UNAVAILABLE", error: "Metricool analytics could not be verified. Saved data was preserved." });
  }
  const route = (mutation: boolean, handler: (current: NonNullable<Awaited<ReturnType<typeof context>>>, request: FastifyRequest) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const current = await context(request, reply, mutation); if (!current) return reply; empty.parse(request.query);
      const data = await handler(current, request);
      return { ok: true, tenant_id: current.actor.tenantId, canManage: current.canManage, ...data as object };
    } catch (error) { return failure(error, reply); }
  };
  app.get(prefix, { logLevel: "silent" }, route(false, ({ service, actor }) => service.status(actor)));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 4096 }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.start(actor, body.expectedVersion); }));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 16384 }, route(true, ({ service, actor }, request) => service.complete(actor, z.object({ attemptId: opaque, state: opaque, code }).strict().parse(request.body))));
  app.post(prefix + "/select", { logLevel: "silent", bodyLimit: 4096 }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, brandId: z.string().min(1).max(180) }).strict().parse(request.body); return service.select(actor, body.expectedVersion, body.brandId); }));
  app.post(prefix + "/accounts", { logLevel: "silent", bodyLimit: 4096 }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.accounts(actor, body.expectedVersion); }));
  app.post(prefix + "/refresh", { logLevel: "silent", bodyLimit: 4096 }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, network: z.enum(METRICOOL_NETWORKS) }).strict().parse(request.body); return service.refresh(actor, body.expectedVersion, body.network); }));
  app.post(prefix + "/disconnect", { logLevel: "silent", bodyLimit: 4096 }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.disconnect(actor, body.expectedVersion); }));
}
