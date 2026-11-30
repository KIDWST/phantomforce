import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, businessError, selectedBusinessTenant } from "./business-scope.js";
import { createWorkspaceIntake, getWorkspaceIntake, patchWorkspaceIntake, getPublicWorkspaceIntake, submitWorkspaceIntake,
  validWorkspaceIntakeTenant, WorkspaceIntakeSubmissionInput, type WorkspaceIntakeStoreOptions } from "./workspace-intake-store.js";

export type WorkspaceIntakeRouteOptions = Pick<WorkspaceIntakeStoreOptions, "root" | "now"> & {
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession, tenantId: string) => boolean | Promise<boolean>; allowedOrigins?: string[];
};
export function registerWorkspaceIntakeRoutes(app: FastifyInstance, options: WorkspaceIntakeRouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession,
    canWrite = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite), origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])],
    now = options.now || Date.now, root = options.root;
  const origin = (request: FastifyRequest) => { if (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin)
    || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase())) throw businessError("INTAKE_ORIGIN", "Submit this form from its PhantomForce page.", 403); };
  const headers = (reply: FastifyReply, privateView = false) => reply.header("cache-control", privateView ? "private, no-store" : "no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
  function failure(error: unknown, reply: FastifyReply) { if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "INTAKE_INPUT", error: "Check the intake form fields." });
    const value = error as { code?: string; statusCode?: number; message?: string; retryAfter?: number }, known = typeof value.code === "string" && /^(?:INTAKE_|BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(value.code);
    if (known && value.retryAfter) reply.header("retry-after", String(value.retryAfter));
    return reply.code(known && [400, 401, 403, 404, 409, 429, 503].includes(value.statusCode || 0) ? value.statusCode! : 503).send({ ok: false, code: known ? value.code : "INTAKE_STORAGE", error: known ? value.message : "The intake form could not be verified. Saved submissions were preserved." }); }
  async function context(request: FastifyRequest, reply: FastifyReply, write = false) {
    headers(reply, true); if (write) origin(request); const original = authorize(request, reply); if (!original) return null;
    if (!validWorkspaceIntakeTenant(request.headers["x-phantomforce-business"])) throw businessError("INVALID_BUSINESS_SCOPE", "Choose an explicit business workspace.", 400);
    const trusted = structuredClone(original), scoped = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scoped), actorId = trusted.userId, sessionId = trusted.authSessionId;
    if (!actorId || !sessionId || trusted.id !== "db:" + sessionId) throw businessError("INTAKE_AUTHORITY", "A current signed-in workspace manager is required.", 403);
    let writable = false;
    async function permission() { const paid = await canWrite({ ...trusted, businessTenantId: tenantId, orgId: tenantId }, tenantId), fresh = await loadSession(sessionId!);
      const membership = fresh?.memberships?.filter(row => row.orgId === tenantId) || [];
      if (!fresh || fresh.id !== "db:" + sessionId || fresh.authSessionId !== sessionId || fresh.userId !== actorId || membership.length !== 1 || !["owner", "admin"].includes(membership[0].role)
        || write && paid !== true) throw businessError("INTAKE_AUTHORITY", "Current workspace manager access is required.", 403);
      writable = paid === true; return true;
    }
    await permission(); return { tenantId, permission, store: { root, now, authorize: permission }, writable: () => writable };
  }
  const protectedPath = "/api/business-workspaces/intake", cleanScope = (value: unknown) => { const fields = { ...((value && typeof value === "object" ? value : {}) as Record<string, unknown>) }; delete fields.tenant_id; return fields; };
  app.get(protectedPath, { logLevel: "silent" }, async (request, reply) => { try { const ctx = await context(request, reply); if (!ctx) return reply; z.object({}).strict().parse(cleanScope(request.query));
    const form = await getWorkspaceIntake(ctx.tenantId, ctx.store); await ctx.permission(); return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.writable(), form };
  } catch (error) { return failure(error, reply); } });
  app.post(protectedPath, { logLevel: "silent", bodyLimit: 8192 }, async (request, reply) => { try { const ctx = await context(request, reply, true); if (!ctx) return reply;
    const result = await createWorkspaceIntake(ctx.tenantId, cleanScope(request.body), ctx.store); await ctx.permission(); return reply.code(result.created ? 201 : 200).send({ ok: true, tenant_id: ctx.tenantId, canManage: true, form: result.form });
  } catch (error) { return failure(error, reply); } });
  app.patch(protectedPath, { logLevel: "silent", bodyLimit: 8192 }, async (request, reply) => { try { const ctx = await context(request, reply, true); if (!ctx) return reply;
    const form = await patchWorkspaceIntake(ctx.tenantId, cleanScope(request.body), ctx.store); await ctx.permission(); return { ok: true, tenant_id: ctx.tenantId, canManage: true, form };
  } catch (error) { return failure(error, reply); } });
  type Rate = { at: number; count: number }; const attempts = new Map<string, Rate>(), views = new Map<string, Rate>(), created = new Map<string, Rate>();
  function limit(map: Map<string, Rate>, key: string, maximum: number, window: number) {
    const at = now(); if (!Number.isSafeInteger(at) || at <= 0) throw businessError("INTAKE_STORAGE", "The intake form is temporarily unavailable.", 503);
    for (const [id, row] of map) if (row.at <= at - window) map.delete(id);
    const row = map.get(key); if ((row?.count || 0) >= maximum || !row && map.size >= 10_000) throw Object.assign(businessError("INTAKE_RATE_LIMIT", "Too many submission attempts. Please try again later.", 429), { retryAfter: Math.max(1, Math.ceil(((row?.at || at) + window - at) / 1000)) });
    map.set(key, { at: row?.at || at, count: (row?.count || 0) + 1 });
  }
  const publicPath = "/api/public/workspace-intake/:workspace/:formId", params = z.object({ workspace: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u), formId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
  const publicFields = (request: FastifyRequest) => { const value = params.safeParse(request.params); if (!value.success || !validWorkspaceIntakeTenant(value.data.workspace)) throw businessError("INTAKE_NOT_FOUND", "This intake form is not available.", 404); return value.data; };
  const peerKey = (request: FastifyRequest) => createHash("sha256").update(String(request.ip || "unknown").slice(0, 120)).digest("hex");
  app.get(publicPath, { logLevel: "silent" }, async (request, reply) => { headers(reply); try { const fields = publicFields(request); limit(views, peerKey(request), 300, 600_000); return { ok: true, form: await getPublicWorkspaceIntake(fields.workspace, fields.formId, { root, now }) }; } catch (error) { return failure(error, reply); } });
  app.post(publicPath + "/submissions", { logLevel: "silent", bodyLimit: 8192 }, async (request, reply) => { headers(reply); try {
    origin(request); const fields = publicFields(request), key = createHash("sha256").update(JSON.stringify([fields.workspace, fields.formId, String(request.ip || "unknown").slice(0, 120)])).digest("hex");
    // Observed-peer/shared-gateway budget. Never trust forwarded client IPs.
    limit(attempts, peerKey(request), 120, 600_000); const body = WorkspaceIntakeSubmissionInput.safeParse(request.body); if (!body.success) throw businessError("INTAKE_INPUT", "Check the submission fields.", 400);
    if (body.data.website) return reply.code(202).send({ ok: true, received: false, quotePublished: false });
    const result = await submitWorkspaceIntake(fields.workspace, fields.formId, body.data, { root, now, beforeCreate: () => limit(created, key, 30, 3600_000) });
    return reply.code(result.duplicate ? 200 : 201).send({ ok: true, ...result });
  } catch (error) { return failure(error, reply); } });
}
