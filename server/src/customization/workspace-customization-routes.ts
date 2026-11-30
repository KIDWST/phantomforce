/** Workspace definitions control private record visibility. Platform cosmetics
 * and exact workspace definition authority are separate capabilities. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getOrganizationConfiguration, planAssistantCustomization, previewConfigurationChange, publicConfiguration, publishConfigurationChange,
  resetOrganizationConfiguration, rollbackOrganizationConfiguration, type CustomizationEntitlements } from "./customization-service.js";
import type { OrganizationConfiguration } from "./schemas.js";

type Rights = { role: string | null; canManageConfiguration: boolean; canManageDefinitions: boolean };
type CurrentCustomizationSession = Pick<AccessSession, "id" | "userId" | "authSessionId" | "isSuperAdmin"> & { memberships?: Array<{ orgId: string; role: string }> };
type Loader = (id: string) => Promise<CurrentCustomizationSession | undefined>;
const roles = ["owner", "admin", "manager", "member", "client"], managers = ["owner", "admin"], definitionKeys = ["customObjects", "forms", "workflows", "dashboards"];
const denied = () => Object.assign(new Error("Current workspace owner or administrator access is required for these definitions."), { code: "CUSTOMIZATION_AUTHORITY", statusCode: 403 });
async function loadCurrentCustomizationSession(id: string): Promise<CurrentCustomizationSession | undefined> {
  if (!/^[\x21-\x7e]{16,180}$/u.test(id)) return undefined; let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async () => {
      const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) return undefined;
      const row = await prisma.authSession.findUnique({ where: { id }, select: { id: true, userId: true, expiresAt: true, revokedAt: true,
        user: { select: { isSuperAdmin: true, memberships: { select: { orgId: true, role: true } } } } } });
      if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return undefined;
      return { id: "db:" + id, isSuperAdmin: row.user.isSuperAdmin, userId: row.userId, authSessionId: id,
        memberships: row.user.memberships.map(value => ({ orgId: value.orgId, role: value.role })) };
    })();
    return await Promise.race([work, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 3000); })]);
  } catch { return undefined; } finally { if (timer) clearTimeout(timer); }
}
export function createWorkspaceCustomizationAuthority(original: AccessSession, tenantId: string, load: Loader = loadCurrentCustomizationSession) {
  const actor = structuredClone(original), db = Boolean(actor.userId && actor.authSessionId && actor.id === "db:" + actor.authSessionId);
  async function current(): Promise<Rights> {
    if (!db) {
      if (actor.id.startsWith("db:") || actor.authSessionId && actor.id !== "local:" + actor.authSessionId) throw denied();
      const own = actor.orgId === tenantId || actor.clientId === tenantId || actor.memberships?.some(row => row.orgId === tenantId);
      if (!actor.canManageAccess && !own) throw denied();
      return { role: null, canManageConfiguration: actor.canManageAccess === true, canManageDefinitions: false };
    }
    const fresh = await load(actor.authSessionId!); if (!fresh || fresh.id !== actor.id || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId) throw denied();
    const members = fresh.memberships?.filter(row => row.orgId === tenantId) || [];
    if (members.length > 1 || members.length === 1 && !roles.includes(members[0].role) || members.length === 0 && fresh.isSuperAdmin !== true) throw denied();
    const role = members[0]?.role || null, manager = role !== null && managers.includes(role);
    return { role, canManageConfiguration: manager || fresh.isSuperAdmin === true, canManageDefinitions: manager };
  }
  async function require(mode: "read" | "configuration" | "definitions") { const value = await current(); if (mode === "configuration" && !value.canManageConfiguration || mode === "definitions" && !value.canManageDefinitions) throw denied(); return value; }
  return { current, require, authorize: (mode: "configuration" | "definitions") => async () => { try { await require(mode); return true; } catch { return false; } } };
}
export function workspaceConfigurationView(configuration: OrganizationConfiguration, rights: Rights) {
  const value = publicConfiguration(structuredClone(configuration));
  if (!rights.canManageDefinitions) {
    value.customObjects = value.customObjects.filter(object => rights.role !== null && object.rolePermissions[rights.role]?.includes("view"));
    const ids = new Set(value.customObjects.map(object => object.id)); value.forms = value.forms.filter(form => ids.has(form.objectId));
    // These are currently Studio definitions, with no role-aware runtime. Do not
    // expose hidden object references through their labels or source strings.
    value.workflows = []; value.dashboards = [];
  }
  return value;
}
export function workspaceCustomizationResultView(value: unknown, rights: Rights, tenant: string): unknown {
  if (Array.isArray(value)) return value.map(row => workspaceCustomizationResultView(row, rights, tenant));
  if (!value || typeof value !== "object") return value;
  const raw = value as Record<string, unknown>;
  if (raw.tenantId === tenant && Array.isArray(raw.customObjects) && Array.isArray(raw.modules) && Array.isArray(raw.forms)) return workspaceConfigurationView(raw as OrganizationConfiguration, rights);
  return Object.fromEntries(Object.entries(raw).map(([key, row]) => [key, workspaceCustomizationResultView(row, rights, tenant)]));
}
export type WorkspaceCustomizationRouteOptions = {
  root?: string; authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: Loader;
  tenantForSession: (session: AccessSession, requested?: string) => string;
  entitlements: (session: AccessSession, tenant: string) => CustomizationEntitlements;
  allowedOrigins?: string[];
};
export function registerWorkspaceCustomizationRoutes(app: FastifyInstance, options: WorkspaceCustomizationRouteOptions) {
  const origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], root = options.root;
  const selector = z.object({ tenant_id: z.string().trim().max(80).optional() }).strict(), patchBody = selector.extend({ patch: z.unknown() }),
    publishBody = patchBody.extend({ summary: z.string().trim().max(240).optional(), expected_version: z.number().int().positive().optional() }),
    rollbackBody = selector.extend({ version: z.number().int().positive() }), assistantBody = selector.extend({ message: z.string().trim().min(1).max(1200) });
  function context(request: FastifyRequest, reply: FastifyReply, tenant?: string, write = false) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = structuredClone(original), tenantId = options.tenantForSession(session, tenant), db = Boolean(session.userId || session.authSessionId);
    if (write && (db || request.headers.origin !== undefined) && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin)
      || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) throw Object.assign(denied(), { code: "CUSTOMIZATION_ORIGIN" });
    return { session, tenantId, authority: createWorkspaceCustomizationAuthority(session, tenantId, options.loadCurrentSession), entitlements: options.entitlements(session, tenantId) };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "CUSTOMIZATION_INPUT", error: "Check the workspace settings and try again." });
    const value = error as { statusCode?: number; code?: string };
    const status = value.statusCode && [400, 401, 403, 404, 409, 503].includes(value.statusCode) ? value.statusCode : 409;
    return reply.code(status).send({ ok: false, code: typeof value.code === "string" && /^(?:CUSTOMIZATION_|CUSTOM_RECORDS_)/u.test(value.code) ? value.code : "CUSTOMIZATION_CONFLICT",
      error: status === 403 ? "Current workspace authority is required. Definition changes require a signed-in workspace owner or administrator."
        : status === 503 ? "Workspace settings are unavailable. Saved data was preserved." : "Workspace settings or saved records changed. Review a new preview before publishing." });
  }
  const capabilities = (rights: Rights) => ({ can_manage_configuration: rights.canManageConfiguration, can_manage_definitions: rights.canManageDefinitions });
  const sensitive = (patch: unknown) => Boolean(patch && typeof patch === "object" && definitionKeys.some(key => Object.hasOwn(patch, key)));
  app.get("/phantom-ai/customization/config", { logLevel: "silent" }, async (request, reply) => { try {
    const body = selector.parse(request.query || {}), ctx = context(request, reply, body.tenant_id); if (!ctx) return reply; await ctx.authority.require("read");
    const state = await getOrganizationConfiguration(ctx.tenantId, ctx.session.id, root), rights = await ctx.authority.require("read");
    return { ok: true, tenant_id: ctx.tenantId, configuration: workspaceConfigurationView(state.configuration, rights), entitlements: ctx.entitlements,
      version_count: rights.canManageDefinitions ? state.versions.length : 0, ...capabilities(rights), platform_core_editable: false, provider_called: false };
  } catch (error) { return failure(error, reply); } });
  app.get("/phantom-ai/customization/versions", { logLevel: "silent" }, async (request, reply) => { try {
    const body = selector.parse(request.query || {}), ctx = context(request, reply, body.tenant_id); if (!ctx) return reply; await ctx.authority.require("definitions");
    const state = await getOrganizationConfiguration(ctx.tenantId, ctx.session.id, root), rights = await ctx.authority.require("definitions");
    return { ok: true, tenant_id: ctx.tenantId, versions: state.versions.map(({ configuration: _configuration, ...version }) => version).reverse(), audit: state.audit.slice().reverse(), ...capabilities(rights), provider_called: false };
  } catch (error) { return failure(error, reply); } });
  for (const action of ["preview", "publish"] as const) app.post("/phantom-ai/customization/" + action, { logLevel: "silent", bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => { try {
    const publishing = action === "publish" ? publishBody.parse(request.body || {}) : undefined, body = publishing || patchBody.parse(request.body || {}), ctx = context(request, reply, body.tenant_id, true); if (!ctx) return reply;
    const mode = sensitive(body.patch) ? "definitions" : "configuration"; await ctx.authority.require(mode);
    const args = { tenantId: ctx.tenantId, actor: ctx.session.id, patch: body.patch, entitlements: ctx.entitlements, root, authorize: ctx.authority.authorize(mode) };
    const result = action === "preview" ? await previewConfigurationChange(args) : await publishConfigurationChange({ ...args, summary: publishing?.summary || "Published workspace customization", expectedVersion: publishing?.expected_version });
    const rights = await ctx.authority.require(mode), visible = workspaceCustomizationResultView(result, rights, ctx.tenantId);
    return action === "preview" ? { ok: true, tenant_id: ctx.tenantId, preview: visible, ...capabilities(rights), provider_called: false, source_code_edited: false }
      : { ok: true, tenant_id: ctx.tenantId, result: visible, ...capabilities(rights), outbound_action_executed: false, protected_core_modified: false };
  } catch (error) { return failure(error, reply); } });
  app.post("/phantom-ai/customization/rollback", { logLevel: "silent" }, async (request, reply) => { try {
    const body = rollbackBody.parse(request.body || {}), ctx = context(request, reply, body.tenant_id, true); if (!ctx) return reply; await ctx.authority.require("definitions");
    const result = await rollbackOrganizationConfiguration({ tenantId: ctx.tenantId, actor: ctx.session.id, version: body.version, entitlements: ctx.entitlements, root, authorize: ctx.authority.authorize("definitions") });
    const rights = await ctx.authority.require("definitions"); return { ok: true, tenant_id: ctx.tenantId, result, ...capabilities(rights), protected_core_modified: false };
  } catch (error) { return failure(error, reply); } });
  app.post("/phantom-ai/customization/reset", { logLevel: "silent" }, async (request, reply) => { try {
    const body = selector.parse(request.body || {}), ctx = context(request, reply, body.tenant_id, true); if (!ctx) return reply; await ctx.authority.require("definitions");
    const result = await resetOrganizationConfiguration({ tenantId: ctx.tenantId, actor: ctx.session.id, root, authorize: ctx.authority.authorize("definitions") });
    const rights = await ctx.authority.require("definitions"); return { ok: true, tenant_id: ctx.tenantId, result, ...capabilities(rights), organization_data_deleted: false, protected_core_modified: false };
  } catch (error) { return failure(error, reply); } });
  app.post("/phantom-ai/customization/assistant-plan", { logLevel: "silent" }, async (request, reply) => { try {
    const body = assistantBody.parse(request.body || {}), ctx = context(request, reply, body.tenant_id, true); if (!ctx) return reply; await ctx.authority.require("configuration");
    const state = await getOrganizationConfiguration(ctx.tenantId, ctx.session.id, root), plan = planAssistantCustomization(body.message, state.configuration);
    if (!plan.understood) return reply.code(422).send({ ok: false, error: "Describe a supported workspace setting to preview." });
    const mode = sensitive(plan.patch) ? "definitions" : "configuration"; await ctx.authority.require(mode);
    const preview = await previewConfigurationChange({ tenantId: ctx.tenantId, actor: ctx.session.id, patch: plan.patch, entitlements: ctx.entitlements, root, authorize: ctx.authority.authorize(mode) });
    const rights = await ctx.authority.require(mode); return { ok: true, tenant_id: ctx.tenantId, plan, preview: workspaceCustomizationResultView(preview, rights, ctx.tenantId), ...capabilities(rights), provider_called: false, source_code_edited: false, requires_approval: true };
  } catch (error) { return failure(error, reply); } });
}
