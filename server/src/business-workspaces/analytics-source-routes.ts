import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, businessError, selectedBusinessTenant, validBusinessTenant } from "./business-scope.js";
import { ANALYTICS_SOURCE_LIMITS, AnalyticsSourceUnit, createAnalyticsSource, importAnalyticsSources, listAnalyticsSources, patchAnalyticsSource, putAnalyticsSourcePoint, type AnalyticsSourceStoreOptions } from "./analytics-source-store.js";
import { createAnalyticsSourceProjectors, type AnalyticsProjectionOptions, type AnalyticsSourceAdapter } from "./analytics-source-projections.js";

export type AnalyticsSourceRouteOptions = AnalyticsProjectionOptions & {
  root?: string;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession, tenantId: string) => boolean | Promise<boolean>;
  allowedOrigins?: string[];
  additionalAdaptersFactory?: (actor: { tenantId: string; userId: string; authSessionId: string }) => Promise<AnalyticsSourceAdapter[]> | AnalyticsSourceAdapter[];
};
const prefix = "/api/business-workspaces/analytics/sources";
const cleanScope = (value: unknown) => { const result = { ...((value && typeof value === "object" ? value : {}) as Record<string, unknown>) }; delete result.tenant_id; return result; };
export function registerAnalyticsSourceRoutes(app: FastifyInstance, options: AnalyticsSourceRouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession,
    canWrite = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite), origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], root = options.root, now = options.now, additionalFactory = options.additionalAdaptersFactory;
  async function context(request: FastifyRequest, reply: FastifyReply, write: boolean) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (write && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) throw businessError("ANALYTICS_SOURCE_ORIGIN", "Use the signed-in workspace analytics form.", 403);
    const original = authorize(request, reply); if (!original) return null;
    if (!validBusinessTenant(request.headers["x-phantomforce-business"])) throw businessError("INVALID_BUSINESS_SCOPE", "Choose an explicit business workspace.", 400);
    // The selector and login are captured before any private data or DB awaits.
    const trusted = structuredClone(original), scoped = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scoped), userId = trusted.userId, authSessionId = trusted.authSessionId;
    if (!userId || !authSessionId || trusted.id !== "db:" + authSessionId) throw businessError("ANALYTICS_SOURCE_LOGIN", "A current signed-in business account is required.", 403);
    let manages = false, membershipManager = false, membershipRole: "owner" | "admin" | "member" | "client" | undefined;
    async function permission(mutation = write): Promise<true> {
      const paid = await canWrite({ ...trusted, businessTenantId: tenantId, orgId: tenantId }, tenantId);
      const fresh = await loadSession(authSessionId!);
      if (!fresh || fresh.id !== "db:" + authSessionId || fresh.authSessionId !== authSessionId || fresh.userId !== userId) throw businessError("ANALYTICS_SOURCE_AUTHORITY", "Current workspace membership is required.", 403);
      const members = fresh.memberships?.filter(row => row.orgId === tenantId) || [];
      if (members.length !== 1 || !["owner", "admin", "member", "client"].includes(members[0].role)) throw businessError("ANALYTICS_SOURCE_AUTHORITY", "Current workspace membership is required.", 403);
      const manager = ["owner", "admin"].includes(members[0].role);
      membershipManager = manager;
      membershipRole = members[0].role as typeof membershipRole;
      manages = manager && paid === true;
      if (mutation && !manages) throw businessError("ANALYTICS_SOURCE_WRITE", "Current business owner or administrator write access is required.", 403);
      return true;
    }
    await permission();
    const additional = additionalFactory ? await additionalFactory(Object.freeze({ tenantId, userId, authSessionId })) : [];
    const store: AnalyticsSourceStoreOptions = { root, now, authorize: permission }, projectors = createAnalyticsSourceProjectors(tenantId, { adapters: options.adapters, additionalAdapters: [...(options.additionalAdapters || []), ...additional], businessRecords: options.businessRecords, now });
    return { tenantId, actor: userId, permission, store, projectors, canManage: () => manages, viewAccess: () => ({ canManage: membershipManager, role: membershipRole, actorId: userId, sessionId: authSessionId }) };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "ANALYTICS_SOURCE_INPUT", error: "Check the analytics source fields." });
    const value = error as { code?: string; statusCode?: number; message?: string }, known = typeof value.code === "string" && /^(?:ANALYTICS_SOURCE_|BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(value.code);
    return reply.code(known && value.statusCode && [400, 401, 403, 404, 409, 503].includes(value.statusCode) ? value.statusCode : 503).send({ ok: false, code: known ? value.code : "ANALYTICS_SOURCE_UNAVAILABLE", error: known ? value.message : "Analytics sources could not be verified. Saved records were preserved." });
  }
  app.get(prefix, { logLevel: "silent" }, async (request, reply) => {
    try { const ctx = await context(request, reply, false); if (!ctx) return reply; z.object({}).strict().parse(cleanScope(request.query));
      const saved = await listAnalyticsSources(ctx.tenantId, ctx.store), sources = await ctx.projectors.project(saved.sources), candidates = await ctx.projectors.listCandidates();
      const fence = await ctx.projectors.prepareView(); await ctx.permission(false);
      const current = fence.applyCurrent(sources, candidates, ctx.viewAccess());
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.canManage(), ...saved, sources: current.sources, candidates: current.candidates.map(({ definition, ...candidate }) => ({ ...candidate, semantics: definition.semantics })), candidateCoverage: current.candidateCoverage, limits: ANALYTICS_SOURCE_LIMITS };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix, { logLevel: "silent", bodyLimit: 8192 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply;
      const fields = z.object({ label: z.string(), description: z.string().optional(), unit: AnalyticsSourceUnit.optional(), kind: z.enum(["manual", "linked"]).default("manual"), semantics: z.enum(["snapshot", "daily_total"]).default("snapshot"), candidateId: z.string().optional(), idempotencyKey: z.string().optional() }).strict().parse(cleanScope(request.body));
      let definition: Parameters<typeof createAnalyticsSource>[1], unit = fields.unit || "count", store = ctx.store, assertLinkedCurrent: (() => void) | undefined;
      if (fields.kind === "linked") {
        const candidate = await ctx.projectors.resolveCandidate(fields.candidateId || ""); if (!candidate) throw businessError("ANALYTICS_SOURCE_LINK", "Choose a linked source available to this workspace.", 400);
        definition = candidate.definition; unit = candidate.unit;
        const fence = await ctx.projectors.prepareView();
        assertLinkedCurrent = () => { if (!fence.applyCurrent([], [candidate], ctx.viewAccess()).candidates.some(row => row.id === candidate.id)) throw businessError("ANALYTICS_SOURCE_LINK", "This linked source changed or is unavailable. Refresh before linking it.", 409); };
        // Keep the actual selected source current at every durable writer
        // admission, after its fresh DB authority await, and before the receipt.
        store = { ...ctx.store, authorize: async () => { await ctx.permission(true); assertLinkedCurrent!(); return true as const; } };
      }
      else { if (fields.candidateId) throw businessError("ANALYTICS_SOURCE_INPUT", "Manual sources do not take a data connection.", 400); definition = { kind: "manual", semantics: fields.semantics }; }
      const result = await createAnalyticsSource(ctx.tenantId, { label: fields.label, description: fields.description, unit, definition, idempotencyKey: fields.idempotencyKey }, ctx.actor, store); await ctx.permission(true); assertLinkedCurrent?.();
      return reply.code(result.created ? 201 : 200).send({ ok: true, tenant_id: ctx.tenantId, ...result });
    } catch (error) { if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "ANALYTICS_SOURCE_INPUT", error: "Check the analytics source fields." }); return failure(error, reply); }
  });
  app.patch(prefix + "/:id", { logLevel: "silent", bodyLimit: 4096 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply;
      const source = await patchAnalyticsSource(ctx.tenantId, (request.params as { id: string }).id, cleanScope(request.body), ctx.actor, ctx.store); await ctx.permission(true); return { ok: true, tenant_id: ctx.tenantId, source };
    } catch (error) { return failure(error, reply); }
  });
  app.put(prefix + "/:id/points/:date", { logLevel: "silent", bodyLimit: 4096 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply; const params = request.params as { id: string; date: string };
      const result = await putAnalyticsSourcePoint(ctx.tenantId, params.id, params.date, cleanScope(request.body), ctx.actor, ctx.store); await ctx.permission(true); return { ok: true, tenant_id: ctx.tenantId, ...result };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix + "/import", { logLevel: "silent", bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply; const result = await importAnalyticsSources(ctx.tenantId, cleanScope(request.body), ctx.actor, ctx.store); await ctx.permission(true); return { ok: true, tenant_id: ctx.tenantId, ...result };
    } catch (error) { return failure(error, reply); }
  });
}
