import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { bindBusinessRequest, businessCanManage, selectedBusinessTenant } from "./business-scope.js";
import { createOperationsInboxCategory, createOperationsInboxItem, getOperationsInbox, syncOperationsInbox,
  updateOperationsInboxCategory, updateOperationsInboxItem, mergeOperationsInboxEphemeral,
  type OperationsInboxEphemeralAdapter, type OperationsInboxEphemeralSnapshot, type OperationsInboxRequestActor, type OperationsInboxOptions } from "./operations-inbox.js";
import { defaultOperationsInboxSources } from "./operations-inbox-sources.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { businessError } from "./business-scope.js";

export type OperationsInboxRouteOptions = OperationsInboxOptions & {
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  canWrite?: (session: AccessSession, tenantId: string) => boolean;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  ephemeralFactory?: (actor: OperationsInboxRequestActor) => OperationsInboxEphemeralAdapter | Promise<OperationsInboxEphemeralAdapter>;
  allowedOrigins?: string[];
};
export function registerOperationsInboxRoutes(app: FastifyInstance, options: OperationsInboxRouteOptions = {}) {
  const loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, factory = options.ephemeralFactory,
    origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])];
  function context(request: FastifyRequest, reply: FastifyReply, write = false) {
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = bindBusinessRequest(request, structuredClone(original));
    const tenantId = selectedBusinessTenant(session, write ? (request.body as { tenant_id?: unknown })?.tenant_id : (request.query as { tenant_id?: unknown })?.tenant_id);
    const canManage = businessCanManage(session, tenantId) && (options.canWrite ? options.canWrite(session, tenantId) : getPaywallDecision(session).canWrite);
    if (write && !canManage) { reply.code(403).send({ ok: false, error: "Business owner or administrator write access is required." }); return null; }
    const configured = options.projectors || options.sources || options.syncSources ? options : { ...defaultOperationsInboxSources(tenantId), root: options.root };
    const actor = session.userId && session.authSessionId && session.id === "db:" + session.authSessionId
      ? Object.freeze({ tenantId, userId: session.userId, authSessionId: session.authSessionId }) : null;
    return { tenantId, canManage, configured, actor };
  }
  type Context = NonNullable<ReturnType<typeof context>>;
  async function privateAdapter(ctx: Context, mutation = false) {
    if (!factory || !ctx.actor) return null; const actor = ctx.actor;
    const permission = async () => {
      try { const fresh = await loadSession(actor.authSessionId), members = fresh?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
        if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId
          || members.length !== 1 || !["owner", "admin", "manager", "member", "client"].includes(members[0].role)) return null;
        const access = { canManage: ["owner", "admin"].includes(members[0].role) }; return mutation && !access.canManage ? null : access;
      } catch { return null; }
    };
    const denied: OperationsInboxEphemeralAdapter = { read: async () => unavailable(), sync: async () => unavailable(), triage: async () => { throw businessError("INBOX_PRIVATE_AUTHORITY", "Current signed-in workspace manager access is required.", 403); } };
    if (!await permission()) { if (mutation) throw businessError("INBOX_PRIVATE_AUTHORITY", "Current workspace manager access is required.", 403); return { adapter: denied, permission }; }
    try { const adapter = await factory(actor); return { adapter: await permission() ? adapter : denied, permission }; }
    catch { return { adapter: { ...denied, triage: async () => { throw businessError("INBOX_PRIVATE_UNAVAILABLE", "Private source data could not be verified.", 503); } }, permission }; }
  }
  function privateOrigin(request: FastifyRequest) {
    if (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site"
      || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase())) throw businessError("INBOX_PRIVATE_ORIGIN", "Use the signed-in workspace inbox to update private sources.", 403);
  }
  const unavailable = (): OperationsInboxEphemeralSnapshot => ({ items: [], sources: [{ id: "native-youtube", label: "YouTube comments", available: false,
    connectionState: "unavailable", analyticsState: "not_connected", inboxState: "error", detail: "Private YouTube comments could not be verified. Other inbox sources remain available.", lastSyncedAt: null }] });
  async function privateView(ctx: Context, selected: Awaited<ReturnType<typeof privateAdapter>>, sync = false) {
    if (!selected) return null;
    try { const value = await (sync ? selected.adapter.sync() : selected.adapter.read()), guard = await selected.adapter.prepareView?.(value);
      const access = await selected.permission(); if (!access) throw businessError("INBOX_PRIVATE_AUTHORITY", "Current workspace access is required.", 403);
      ctx.canManage = ctx.canManage && access.canManage;
      if (selected.adapter.requiresManagement && !access.canManage) return { items: [], sources: value.sources.map(source => ({ ...source, available: false, connectionState: "unavailable", inboxState: "error" as const, detail: "Current workspace manager access is required.", lastSyncedAt: null })) };
      if (guard) { const result: unknown = guard.assertCurrent(access); if (result !== undefined) { if (result && typeof (result as { catch?: unknown }).catch === "function") void (result as Promise<unknown>).catch(() => undefined); throw businessError("INBOX_PRIVATE_UNAVAILABLE", "Private source permission could not be verified.", 503); } }
      return value;
    } catch (error) { if ((error as { code?: string }).code === "INBOX_PRIVATE_AUTHORITY") throw error; return unavailable(); }
  }
  function merged(ctx: Context, base: Awaited<ReturnType<typeof getOperationsInbox>>, extra: OperationsInboxEphemeralSnapshot | null) {
    if (!extra) return base;
    try { return mergeOperationsInboxEphemeral(ctx.tenantId, base, extra); }
    catch { return mergeOperationsInboxEphemeral(ctx.tenantId, base, unavailable()); }
  }
  function failure(error: unknown, reply: FastifyReply) {
    const value = error as { statusCode?: number; code?: string; message?: string };
    const status = value.statusCode && value.statusCode >= 400 && value.statusCode <= 599 ? value.statusCode : 503;
    return reply.code(status).send({ ok: false, code: value.code || "INBOX_UNAVAILABLE", error: value.statusCode ? value.message : "The inbox could not be loaded. Saved data was preserved." });
  }
  const prefix = "/api/business-workspaces/inbox";
  app.get(prefix, async (request, reply) => {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    try { const ctx = context(request, reply); if (!ctx) return reply;
      const base = await getOperationsInbox(ctx.tenantId, ctx.configured), selected = await privateAdapter(ctx), extra = await privateView(ctx, selected);
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.canManage, ...merged(ctx, base, extra) };
    } catch (error) { return failure(error, reply); }
  });
  app.post(prefix + "/sync", async (request, reply) => {
    try { const ctx = context(request, reply, true); if (!ctx) return reply;
      const body = { ...((request.body || {}) as Record<string, unknown>) }; delete body.tenant_id;
      if (Object.keys(body).length) return reply.code(400).send({ ok: false, error: "Source sync takes no editable provider fields." });
      const selected = await privateAdapter(ctx, true); if (selected) privateOrigin(request);
      const base = await syncOperationsInbox(ctx.tenantId, ctx.configured), extra = await privateView(ctx, selected, true);
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.canManage, ...merged(ctx, base, extra) };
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
      const id = (request.params as { id: string }).id, base = await getOperationsInbox(ctx.tenantId, ctx.configured);
      if (!base.items.some(item => item.id === id)) {
        const selected = await privateAdapter(ctx, true);
        if (selected) {
          privateOrigin(request); const item = await selected.adapter.triage(id, input);
          let guard: { assertCurrent: (access?: { canManage: boolean }) => void } | undefined;
          if (item && selected.adapter.prepareItemView) try { guard = await selected.adapter.prepareItemView(item); }
          catch { throw businessError("INBOX_CONFLICT", "This private item changed. Refresh to check its saved status before retrying.", 409); }
          const access = await selected.permission(); if (!access) throw businessError("INBOX_PRIVATE_AUTHORITY", "Current workspace access is required.", 403);
          if (item) {
            if (guard) try { const result: unknown = guard.assertCurrent(access); if (result !== undefined) { if (result && typeof (result as { catch?: unknown }).catch === "function") void (result as Promise<unknown>).catch(() => undefined); throw Error("invalid_async_private_item_assertion"); } }
            catch { throw businessError("INBOX_CONFLICT", "This private item changed. Refresh to check its saved status before retrying.", 409); }
            return { ok: true, tenant_id: ctx.tenantId, item };
          }
        }
      }
      return { ok: true, tenant_id: ctx.tenantId, item: await updateOperationsInboxItem(ctx.tenantId, id, input, ctx.configured) };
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
