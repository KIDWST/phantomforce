import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { definitionFailure as fail, exactDefinitionTenant, WorkspaceDefinitionError } from "../customization/definition-gate.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { listOperationsInboxCategories } from "./operations-inbox.js";
import { CustomObjectId, CustomRecordId } from "./custom-records-schema.js";
import { listCustomRecordTypes, listCustomRecordCategories, listCustomRecords, getCustomRecord, createCustomRecord, patchCustomRecord, customRecordSummary, type CustomRecordStoreOptions } from "./custom-records-store.js";

export type CustomRecordRouteOptions = { root?: string; inboxRoot?: string; now?: () => number; allowedOrigins?: string[];
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession, tenantId: string) => boolean | Promise<boolean>;
  categories?: (tenantId: string) => Promise<Array<{ id: string; name: string }>> };
export function registerCustomRecordRoutes(app: FastifyInstance, options: CustomRecordRouteOptions = {}) {
  const root = options.root, inboxRoot = options.inboxRoot, now = options.now, authorize = options.authorize || requireAccessSession,
    loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, canWrite = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite),
    categoryLoader = options.categories || (async (tenantId: string) => (await listOperationsInboxCategories(tenantId, { root: inboxRoot })).map(({ id, name }) => ({ id, name }))),
    origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], prefix = "/api/business-workspaces/custom-records";
  const scopeFree = (value: unknown) => { if (value === undefined) return {}; if (!value || typeof value !== "object" || Array.isArray(value)) fail("CUSTOM_RECORDS_INPUT", 400); const copy = { ...value } as Record<string, unknown>; delete copy.tenant_id; return copy; };
  const headers = (reply: FastifyReply) => reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "CUSTOM_RECORDS_INPUT", error: "Check the record fields." });
    if (error instanceof WorkspaceDefinitionError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    const business = error as { code?: string; statusCode?: number }; if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(business.code || "")) return reply.code([400, 403].includes(business.statusCode || 0) ? business.statusCode! : 403).send({ ok: false, code: "CUSTOM_RECORDS_AUTHORITY", error: "Choose a workspace you currently belong to." });
    return reply.code(503).send({ ok: false, code: "CUSTOM_RECORDS_STORAGE", error: "Saved records could not be verified. Their data was preserved." });
  }
  async function context(request: FastifyRequest, reply: FastifyReply, writing = false) {
    headers(reply);
    if (writing && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site"
      || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    const login = authorize(request, reply); if (!login) return null;
    if (!exactDefinitionTenant(request.headers["x-phantomforce-business"]) || request.headers["x-phantomforce-business"] === "occasionally-odd") fail("CUSTOM_RECORDS_INPUT", 400);
    const captured = structuredClone(login), scoped = bindBusinessRequest(request, captured), tenantId = selectedBusinessTenant(scoped), actorId = captured.userId, sessionId = captured.authSessionId;
    if (!actorId || !sessionId || captured.id !== "db:" + sessionId) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    const permission: CustomRecordStoreOptions["authorize"] = async (_objectId, action) => {
      const initial = await loadSession(sessionId); if (!initial || initial.userId !== actorId || initial.authSessionId !== sessionId) fail("CUSTOM_RECORDS_AUTHORITY", 403);
      const writable = await canWrite({ ...initial, businessTenantId: tenantId, orgId: tenantId, clientId: tenantId }, tenantId);
      const fresh = await loadSession(sessionId), memberships = fresh?.memberships?.filter(row => row.orgId === tenantId) || [];
      if (!fresh || fresh.id !== "db:" + sessionId || fresh.authSessionId !== sessionId || fresh.userId !== actorId || memberships.length !== 1 || !["owner", "admin", "manager", "member", "client"].includes(memberships[0].role)) fail("CUSTOM_RECORDS_AUTHORITY", 403);
      if (action !== "view" && (!['owner', 'admin'].includes(memberships[0].role) || writable !== true)) fail("CUSTOM_RECORDS_AUTHORITY", 403);
      return { actorId, sessionId, role: memberships[0].role as "owner" | "admin" | "manager" | "member" | "client", canWrite: writable === true };
    };
    await permission(null, writing ? "edit" : "view");
    return { tenantId, store: { root, now, authorize: permission, categories: () => categoryLoader(tenantId) } satisfies CustomRecordStoreOptions };
  }
  const read = (path: string, handler: (request: FastifyRequest, tenantId: string, store: CustomRecordStoreOptions) => Promise<object>) => app.get(prefix + path, { logLevel: "silent" }, async (request, reply) => {
    try { const ctx = await context(request, reply); if (!ctx) return reply; return { ok: true, tenant_id: ctx.tenantId, ...await handler(request, ctx.tenantId, ctx.store) }; } catch (error) { return failure(error, reply); }
  });
  read("/types", async (request, tenant, store) => { z.object({}).strict().parse(scopeFree(request.query)); return listCustomRecordTypes(tenant, store); });
  read("/categories", async (request, tenant, store) => { z.object({}).strict().parse(scopeFree(request.query)); return { categories: await listCustomRecordCategories(tenant, store) }; });
  read("/summary", async (request, tenant, store) => { z.object({}).strict().parse(scopeFree(request.query)); return customRecordSummary(tenant, store); });
  read("/types/:objectId/records", async (request, tenant, store) => {
    const { objectId } = z.object({ objectId: CustomObjectId }).strict().parse(request.params), fields = z.object({ limit: z.string().regex(/^(?:[1-9]|[1-4][0-9]|50)$/u).optional(), cursor: z.string().max(4096).optional(), categoryId: z.string().optional(), archived: z.enum(["true", "false"]).optional() }).strict().parse(scopeFree(request.query));
    return listCustomRecords(tenant, objectId, { ...fields, ...(fields.limit ? { limit: Number(fields.limit) } : {}), ...(fields.archived ? { archived: fields.archived === "true" } : {}) }, store);
  });
  read("/types/:objectId/records/:id", async (request, tenant, store) => { z.object({}).strict().parse(scopeFree(request.query)); const { objectId, id } = z.object({ objectId: CustomObjectId, id: CustomRecordId }).strict().parse(request.params); return { objectId, record: await getCustomRecord(tenant, objectId, id, store) }; });
  app.post(prefix + "/types/:objectId/records", { logLevel: "silent", bodyLimit: 80 * 1024 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply; const { objectId } = z.object({ objectId: CustomObjectId }).strict().parse(request.params);
      const result = await createCustomRecord(ctx.tenantId, objectId, scopeFree(request.body), ctx.store); return reply.code(result.created ? 201 : 200).send({ ok: true, tenant_id: ctx.tenantId, objectId, ...result }); } catch (error) { return failure(error, reply); }
  });
  app.patch(prefix + "/types/:objectId/records/:id", { logLevel: "silent", bodyLimit: 80 * 1024 }, async (request, reply) => {
    try { const ctx = await context(request, reply, true); if (!ctx) return reply; const { objectId, id } = z.object({ objectId: CustomObjectId, id: CustomRecordId }).strict().parse(request.params);
      const record = await patchCustomRecord(ctx.tenantId, objectId, id, scopeFree(request.body), ctx.store); return { ok: true, tenant_id: ctx.tenantId, objectId, record }; } catch (error) { return failure(error, reply); }
  });
}
