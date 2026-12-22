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
import { createMetricoolSummaryProvider, metricoolSummarySupportsContent, metricoolVideoSummaryEvidence, MetricoolSummaryError, STUDIO_SUMMARY_METRICS } from "../connectors/metricool-summary.js";

export type MetricoolRouteOptions = {
  root?: string; encryption?: MetricoolStoreOptions["encryption"]; now?: () => number;
  client?: ReturnType<typeof createMetricoolMcpClient>;
  summaryFetcher?: typeof fetch;
  summaryStartGuard?: () => Promise<boolean>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession) => boolean | Promise<boolean>;
  /** Server-side test seam for the uncached production entitlement facts. */
  loadWriteAccess?: (actor: Readonly<MetricoolActor>) => Promise<{ isSuperAdmin: boolean; orgCanWrite: boolean }>;
  allowedOrigins?: string[];
};
const prefix = "/api/business-workspaces/metricool", empty = z.object({}).strict(), version = z.number().int().nonnegative().safe();
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), code = z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u);
export function registerMetricoolAnalyticsRoutes(app: FastifyInstance, options: MetricoolRouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  const client = options.client || createMetricoolMcpClient(), injectedWrite = options.canWrite, injectedFacts = options.loadWriteAccess;
  const summarize = createMetricoolSummaryProvider(options.summaryFetcher, options.summaryStartGuard);
  async function writable(session: AccessSession, actor: MetricoolActor): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(async () => {
        if (injectedWrite) return await injectedWrite(session) === true;
        const facts = injectedFacts ? await injectedFacts(actor) : await (async () => {
          const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) throw new Error("Unavailable authority");
          const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: { isSuperAdmin: true } });
          if (!user) throw new Error("Unavailable authority");
          const orgCanWrite = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements(actor.tenantId)).canWrite === true;
          return { isSuperAdmin: user.isSuperAdmin, orgCanWrite };
        })();
        if (!facts || typeof facts.isSuperAdmin !== "boolean" || typeof facts.orgCanWrite !== "boolean") throw new Error("Unavailable authority");
        return getPaywallDecision({ id: "db:" + actor.authSessionId, canManageAccess: facts.isSuperAdmin, subscriptionActive: facts.orgCanWrite }).canWrite;
      }), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new MetricoolStoreError("METRICOOL_AUTHORITY_UNAVAILABLE", 503)), 3000); })]);
    } catch { throw new MetricoolStoreError("METRICOOL_AUTHORITY_UNAVAILABLE", 503); }
    finally { clearTimeout(timer); }
  }
  const origins = options.allowedOrigins || ["https://app.phantomforce.online"];
  const responses = new WeakMap<FastifyRequest, { actor: MetricoolActor; expectedVersion: number; json: string; mutation: boolean; current: NonNullable<Awaited<ReturnType<typeof context>>> }>();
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
    const freshSession = async () => {
      const fresh = await loadSession(actor.authSessionId), members = fresh?.memberships?.filter(member => member.orgId === actor.tenantId) || [];
      if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || members.length !== 1 || !["owner", "admin"].includes(members[0]!.role)) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
      return fresh;
    };
    const admit: MetricoolStoreOptions["authorize"] = async (current, operation) => {
      if (current.tenantId !== actor.tenantId || current.userId !== actor.userId || current.authSessionId !== actor.authSessionId) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403);
      const fresh = await freshSession();
      if (operation !== "read") { if (!await writable(fresh, actor)) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403); await freshSession(); }
      return true;
    };
    await admit(actor, mutation ? "provider" : "read");
    const store = createMetricoolStore({ root: options.root, encryption: options.encryption, now: options.now, authorize: admit });
    const canManage = await writable(await freshSession(), actor);
    return { actor, store, assertAuthority: async () => {
      await admit(actor, mutation ? "provider" : "read");
      if (!mutation) { if (await writable(await freshSession(), actor) !== canManage) throw new MetricoolStoreError("METRICOOL_AUTHORITY", 403); await freshSession(); }
    }, service: createMetricoolAnalyticsService({ store, client, now: options.now }), canManage };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof MetricoolSummaryError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "METRICOOL_INPUT", error: "Check the connection request and try again." });
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String((error as { code?: unknown })?.code || ""))) return reply.code(403).send({ ok: false, code: "METRICOOL_AUTHORITY", error: "Current ChicagoShots owner authorization is required." });
    if (error instanceof MetricoolStoreError || error instanceof MetricoolMcpError || error instanceof MetricoolDataError) {
      const status = error instanceof MetricoolStoreError ? error.statusCode : error.code === "METRICOOL_RATE_LIMITED" ? 429 : 503;
      return reply.code(status).send({ ok: false, code: error.code, error: error.message });
    }
    return reply.code(503).send({ ok: false, code: "METRICOOL_UNAVAILABLE", error: "Metricool analytics could not be verified. Saved data was preserved." });
  }
  // Route-level onSend runs after parent/global hooks. Bind the exact issued
  // version and original response, never a newer status observed during send.
  const finalResponse = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const saved = responses.get(request); if (!saved) return payload;
    responses.delete(request);
    try {
      const fence = await saved.current.store.prepareViewFence(saved.actor, saved.expectedVersion);
      await saved.current.assertAuthority();
      fence.assertCurrent();
      return saved.json;
    } catch (error) {
      const denied = error instanceof MetricoolStoreError && error.code === "METRICOOL_AUTHORITY";
      const conflict = error instanceof MetricoolStoreError && error.code === "METRICOOL_CONFLICT";
      reply.code(denied ? 403 : conflict ? 409 : 503).header("content-type", "application/json; charset=utf-8");
      reply.removeHeader("content-length");
      return JSON.stringify({ ok: false, code: denied ? "METRICOOL_AUTHORITY" : conflict ? "METRICOOL_CONFLICT" : "METRICOOL_UNAVAILABLE",
        error: denied ? "Current ChicagoShots owner authorization is required." : conflict ? "The Metricool connection changed. Refresh before continuing." : "Current Metricool access could not be verified." });
    }
  };
  const route = (mutation: boolean, handler: (current: NonNullable<Awaited<ReturnType<typeof context>>>, request: FastifyRequest) => Promise<unknown>, start = false) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const current = await context(request, reply, mutation); if (!current) return reply; empty.parse(request.query);
      const startVersion = start ? version.parse((request.body as { expectedVersion?: unknown })?.expectedVersion) + 1 : undefined;
      const data = await handler(current, request);
      const expectedVersion = startVersion ?? (data as { connection?: { version?: unknown } })?.connection?.version;
      if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409);
      const body = { ok: true, tenant_id: current.actor.tenantId, canManage: current.canManage, ...data as object };
      responses.set(request, { actor: current.actor, expectedVersion, json: JSON.stringify(body), mutation, current });
      return body;
    } catch (error) { return failure(error, reply); }
  };
  app.get(prefix, { logLevel: "silent", onSend: finalResponse }, route(false, ({ service, actor }) => service.status(actor)));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.start(actor, body.expectedVersion); }, true));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 16384, onSend: finalResponse }, route(true, ({ service, actor }, request) => service.complete(actor, z.object({ attemptId: opaque, state: opaque, code }).strict().parse(request.body))));
  app.post(prefix + "/select", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, brandId: z.string().min(1).max(180) }).strict().parse(request.body); return service.select(actor, body.expectedVersion, body.brandId); }));
  app.post(prefix + "/accounts", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.accounts(actor, body.expectedVersion); }));
  app.post(prefix + "/refresh", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, network: z.enum(METRICOOL_NETWORKS) }).strict().parse(request.body); return service.refresh(actor, body.expectedVersion, body.network); }));
  app.post(prefix + "/summary", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, async (current, request) => {
    const body = z.object({
      expectedVersion: version, network: z.enum(METRICOOL_NETWORKS), observedAt: z.string().max(40).datetime().optional(),
      metric: z.enum(STUDIO_SUMMARY_METRICS).optional(),
    }).strict().parse(request.body);
    const snapshot = await current.service.status(current.actor);
    if (snapshot.connection.version !== body.expectedVersion || snapshot.connection.pending) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409);
    const report = snapshot.reports.find(value => value.network === body.network);
    if (!snapshot.connection.selectedBrand || snapshot.connection.networks && !snapshot.connection.networks.includes(body.network)) {
      throw new MetricoolSummaryError("METRICOOL_SUMMARY_NO_DATA");
    }
    if (report ? report.observedAt !== body.observedAt : body.observedAt !== undefined) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409);
    const assertCurrent = async () => {
      const fence = await current.store.prepareViewFence(current.actor, body.expectedVersion);
      await current.assertAuthority();
      fence.assertCurrent();
    };
    let contentEvidence: ReturnType<typeof metricoolVideoSummaryEvidence> = [];
    let contentObservedAt: string | undefined;
    if (metricoolSummarySupportsContent(body.network, body.metric)) {
      try {
        await assertCurrent();
        const content = await current.service.videos(current.actor, body.expectedVersion, body.network, 30);
        if (content.connection.version !== body.expectedVersion || content.videoReport.brandId !== snapshot.connection.selectedBrand.id
          || content.videoReport.network !== body.network) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409);
        await assertCurrent();
        contentObservedAt = content.videoReport.observedAt;
        contentEvidence = metricoolVideoSummaryEvidence(body.network, content.videoReport, body.metric);
      } catch (error) {
        const optionalContentFailure = error instanceof MetricoolDataError
          || error instanceof MetricoolStoreError && ["METRICOOL_VIDEO_UNAVAILABLE", "METRICOOL_NETWORK_NOT_CONNECTED"].includes(error.code)
          || error instanceof MetricoolMcpError && ["METRICOOL_UNAVAILABLE", "METRICOOL_RATE_LIMITED", "METRICOOL_TOOL_UNAVAILABLE", "METRICOOL_RESPONSE", "METRICOOL_CAPACITY", "METRICOOL_TIMEOUT"].includes(error.code);
        if (!optionalContentFailure) throw error;
      }
    }
    const summary = await summarize(body.network, report ?? null, assertCurrent, body.metric, contentEvidence);
    const summaryObservedAt = report?.observedAt ?? contentObservedAt;
    if (!summaryObservedAt) throw new MetricoolSummaryError("METRICOOL_SUMMARY_NO_DATA");
    return { connection: { version: body.expectedVersion }, summary: {
      network: body.network, observedAt: summaryObservedAt, source: report ? "channel-report" : "content-results",
      ...(body.metric ? { metric: body.metric } : {}), ...summary,
    } };
  }));
  app.post(prefix + "/videos", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, network: z.enum(METRICOOL_NETWORKS), days: z.union([z.literal(14), z.literal(30), z.literal(90), z.literal(365)]).default(30) }).strict().parse(request.body); return service.videos(actor, body.expectedVersion, body.network, body.days); }));
  app.post(prefix + "/disconnect", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.disconnect(actor, body.expectedVersion); }));
}
