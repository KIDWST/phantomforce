import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { bindBusinessRequest, businessCanManage, selectedBusinessTenant } from "./business-scope.js";
import { createOperationsInboxCategory, createOperationsInboxItem, getOperationsInbox, syncOperationsInbox,
  updateOperationsInboxCategory, updateOperationsInboxItem, type OperationsInboxOptions } from "./operations-inbox.js";
import { defaultOperationsInboxSources } from "./operations-inbox-sources.js";

export type OperationsInboxRouteOptions = OperationsInboxOptions & {
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  canWrite?: (session: AccessSession, tenantId: string) => boolean;
};
export function registerOperationsInboxRoutes(app: FastifyInstance, options: OperationsInboxRouteOptions = {}) {
  function context(request: FastifyRequest, reply: FastifyReply, write = false) {
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = bindBusinessRequest(request, original);
    const tenantId = selectedBusinessTenant(session, write ? (request.body as { tenant_id?: unknown })?.tenant_id : (request.query as { tenant_id?: unknown })?.tenant_id);
    const canManage = businessCanManage(session, tenantId) && (options.canWrite ? options.canWrite(session, tenantId) : getPaywallDecision(session).canWrite);
    if (write && !canManage) { reply.code(403).send({ ok: false, error: "Business owner or administrator write access is required." }); return null; }
    const configured = options.projectors || options.sources || options.syncSources ? options : { ...defaultOperationsInboxSources(tenantId), root: options.root };
    return { tenantId, canManage, configured };
  }
  function failure(error: unknown, reply: FastifyReply) {
    const value = error as { statusCode?: number; code?: string; message?: string };
    const status = value.statusCode && value.statusCode >= 400 && value.statusCode <= 599 ? value.statusCode : 503;
    return reply.code(status).send({ ok: false, code: value.code || "INBOX_UNAVAILABLE", error: value.statusCode ? value.message : "The inbox could not be loaded. Saved data was preserved." });
  }
  const prefix = "/api/business-workspaces/inbox";
  app.get(prefix, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try { const ctx = context(request, reply); if (!ctx) return reply;
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.canManage, ...await getOperationsInbox(ctx.tenantId, ctx.configured) };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix + "/sync", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const body = { ...((request.body || {}) as Record<string, unknown>) }; delete body.tenant_id;
      if (Object.keys(body).length) return reply.code(400).send({ ok: false, error: "Source sync takes no editable provider fields." });
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.canManage, ...await syncOperationsInbox(ctx.tenantId, ctx.configured) };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix + "/items", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const { tenant_id: _tenant, ...input } = (request.body || {}) as Record<string, unknown>;
      const result = await createOperationsInboxItem(ctx.tenantId, input, ctx.configured);
      return reply.code(result.created ? 201 : 200).send({ ok: true, tenant_id: ctx.tenantId, item: result.item });
    } catch (error) { return failure(error, reply); }
  });
  app.patch(prefix + "/items/:id", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const { tenant_id: _tenant, ...input } = (request.body || {}) as Record<string, unknown>;
      return { ok: true, tenant_id: ctx.tenantId, item: await updateOperationsInboxItem(ctx.tenantId, (request.params as { id: string }).id, input, ctx.configured) };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix + "/categories", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const { tenant_id: _tenant, ...input } = (request.body || {}) as Record<string, unknown>;
      return reply.code(201).send({ ok: true, tenant_id: ctx.tenantId, category: await createOperationsInboxCategory(ctx.tenantId, input, options.root) });
    } catch (error) { return failure(error, reply); }
  });
  app.patch(prefix + "/categories/:id", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const { tenant_id: _tenant, ...input } = (request.body || {}) as Record<string, unknown>;
      return { ok: true, tenant_id: ctx.tenantId, category: await updateOperationsInboxCategory(ctx.tenantId, (request.params as { id: string }).id, input, options.root) };
    } catch (error) { return failure(error, reply); }
  });
}
