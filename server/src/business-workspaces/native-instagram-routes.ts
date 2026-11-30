/** Authenticated workspace Instagram routes. The static OAuth relay never exchanges
 * a code; provider work and final fresh authority belong to the native service. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { bindBusinessRequest, selectedBusinessTenant, validBusinessTenant } from "./business-scope.js";
import { NATIVE_INSTAGRAM_HTTP_PREFIX, type NativeInstagramService, type NativeInstagramIndex, type NativeMetaActor } from "../connectors/native-instagram-contracts.js";
import type { NativeMetaErrorCode } from "../connectors/native-meta-contracts.js";

export type NativeInstagramRouteOptions = { service?: NativeInstagramService | (() => NativeInstagramService | null);
  unconfiguredList?: (actor: NativeMetaActor) => Promise<NativeInstagramIndex>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; allowedOrigins?: string[] };
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = version.positive();
const features = z.object({ comments: z.boolean(), media: z.boolean(), analytics: z.boolean(), liveUpdates: z.boolean() }).strict();
const expected = z.object({ expectedConnectionVersion: positive }).strict();
const start = z.object({ appKey: z.string().min(1).max(180), intent: z.enum(["connect", "reconnect"]), recordId: opaque.optional(), expectedConnectionVersion: version,
  features, autoSync: z.object({ enabled: z.boolean() }).strict(), shareWithWorkspace: z.boolean() }).strict();
const complete = z.object({ attemptId: opaque, attemptVersion: positive, state: opaque, code: z.string().regex(/^[\x21-\x7e]{1,8192}$/u) }).strict();
const attemptVersion = z.object({ attemptVersion: positive }).strict();
const selection = attemptVersion.extend({ selectionKey: opaque, expectedConnectionVersion: version }).strict();
const triage = z.object({ expectedConnectionVersion: positive, expectedCacheRevision: version, expectedItemVersion: positive, patch: z.object({
  status: z.enum(["new", "open", "waiting", "resolved"]).optional(), priority: z.enum(["normal", "high"]).optional(), categoryId: z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u).optional(),
  assignee: z.string().max(180).optional(), notes: z.string().max(6000).optional(),
}).strict().refine(value => Object.keys(value).length > 0) }).strict();
const settings = expected.extend({ autoSync: z.object({ enabled: z.boolean() }).strict().optional(), shareWithWorkspace: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 1);
const errors: Record<NativeMetaErrorCode, string> = {
  META_INPUT: "Check the Instagram professional account request fields.", META_AUTHORITY: "Current workspace permission is required for this Instagram operation.", META_NOT_FOUND: "This Instagram connection is unavailable to your account.",
  META_CONFLICT: "The Instagram connection changed. Refresh its saved status before retrying.", META_CONFIGURATION: "Instagram app configuration is required before connecting a professional account.", META_STORAGE: "Private Instagram data could not be verified. Platform review is required.",
  META_BUSY: "An Instagram operation is already in progress. Refresh its saved status.", META_CAPACITY: "The saved Instagram data limit has been reached.", META_UNAVAILABLE: "Instagram saved status could not be verified. Refresh before retrying.",
  META_TIMEOUT: "The Instagram operation was interrupted. Refresh its saved status before retrying.", META_CANCELLED: "The Instagram operation was cancelled.", META_RESPONSE: "The Instagram response could not be verified.",
  META_AUTH_REQUIRED: "Reconnect this account to verify current Meta access.", META_SCOPE_REQUIRED: "This Instagram operation needs an approved permission.", META_PROOF_REQUIRED: "Current verified Instagram authorization is required.",
  META_PRIVACY_REPAIR: "Private Instagram data requires platform review.", META_FRESH_AUTHORIZATION_REQUIRED: "Start a fresh Instagram sign-in. The earlier authorization cannot be replayed.", META_CLOSED: "Instagram is temporarily unavailable. Refresh its saved status later.",
};
export function registerNativeInstagramRoutes(app: FastifyInstance, options: NativeInstagramRouteOptions = {}) {
  const prefix = NATIVE_INSTAGRAM_HTTP_PREFIX, origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])];
  const service = () => typeof options.service === "function" ? options.service() : options.service;
  function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean): NativeMetaActor | null {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site"
      || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) { reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "Use the signed-in application to change Instagram connections." }); return null; }
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    if (!validBusinessTenant(request.headers["x-phantomforce-business"])) { reply.code(400).send({ ok: false, code: "META_INPUT", error: "Choose an explicit business workspace." }); return null; }
    const scoped = bindBusinessRequest(request, structuredClone(original)), tenantId = selectedBusinessTenant(scoped);
    if (!scoped.userId || !scoped.authSessionId || scoped.id !== "db:" + scoped.authSessionId) { reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "A current signed-in workspace account is required." }); return null; }
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    return Object.freeze({ tenantId, actorId: scoped.userId, sessionId: scoped.authSessionId });
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "META_INPUT", error: errors.META_INPUT });
    const raw = error as { code?: unknown; statusCode?: unknown }, known = typeof raw.code === "string" && Object.hasOwn(errors, raw.code), business = /^BUSINESS_|^INVALID_BUSINESS_SCOPE/u.test(String(raw.code || "")), code = known ? raw.code as NativeMetaErrorCode : business ? "META_AUTHORITY" : "META_UNAVAILABLE";
    const status = known && typeof raw.statusCode === "number" && [400, 401, 403, 404, 409, 429, 503].includes(raw.statusCode) ? raw.statusCode : business ? 403 : 503;
    return reply.code(status).send({ ok: false, code, error: errors[code] });
  }
  const route = (mutation: boolean, handler: (current: NativeInstagramService, actor: NativeMetaActor, request: FastifyRequest) => Promise<unknown>, allowUnconfigured = false) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const actor = context(request, reply, mutation); if (!actor) return reply; const current = service();
      if (!current) { if (allowUnconfigured && options.unconfiguredList) { z.object({}).strict().parse(request.query); return await options.unconfiguredList(actor); } throw Object.assign(new Error("Native Meta not configured"), { code: "META_CONFIGURATION", statusCode: 503 }); }
      const result = await handler(current, actor, request);
      if (request.method === "POST" && (result as { pending?: unknown }).pending === true) reply.code(202); return result;
    } catch (error) { return failure(error, reply); }
  };
  const recordPath = (request: FastifyRequest) => z.object({ recordId: opaque }).strict().parse(request.params).recordId;
  const attemptPath = (request: FastifyRequest) => z.object({ attemptId: opaque }).strict().parse(request.params).attemptId;
  app.get(prefix, { logLevel: "silent" }, route(false, (current, actor, request) => { z.object({}).strict().parse(request.query); return current.list(actor); }, true));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 8192 }, route(true, (current, actor, request) => current.start(actor, start.parse(request.body))));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 16384 }, route(true, (current, actor, request) => current.complete(actor, complete.parse(request.body))));
  app.get(prefix + "/attempts/:attemptId", { logLevel: "silent" }, route(false, (current, actor, request) => { const query = z.object({ attemptVersion: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict().parse(request.query); return current.attempt(actor, attemptPath(request), query.attemptVersion); }));
  app.post(prefix + "/attempts/:attemptId/select", { logLevel: "silent", bodyLimit: 4096 }, route(true, (current, actor, request) => current.select(actor, attemptPath(request), selection.parse(request.body))));
  for (const action of ["cancel", "recover"] as const) app.post(prefix + "/attempts/:attemptId/" + action, { logLevel: "silent", bodyLimit: 2048 }, route(true, (current, actor, request) => current[action](actor, attemptPath(request), attemptVersion.parse(request.body))));
  app.get(prefix + "/:recordId/items", { logLevel: "silent" }, route(false, (current, actor, request) => { const query = z.object({ expectedConnectionVersion: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER), limit: z.coerce.number().int().min(1).max(50).optional(), cursor: z.string().regex(/^[\x21-\x7e]{1,4096}$/u).optional() }).strict().parse(request.query); return current.items(actor, recordPath(request), query); }));
  app.get(prefix + "/:recordId/media", { logLevel: "silent" }, route(false, (current, actor, request) => { const query = z.object({ expectedConnectionVersion: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER), limit: z.coerce.number().int().min(1).max(50).optional(), cursor: z.string().regex(/^[A-Za-z0-9_-]{1,4096}$/u).optional() }).strict().parse(request.query); return current.media(actor, recordPath(request), query); }));
  app.get(prefix + "/:recordId/analytics", { logLevel: "silent" }, route(false, (current, actor, request) => { const query = z.object({ expectedConnectionVersion: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict().parse(request.query); return current.analytics(actor, recordPath(request), query); }));
  app.post(prefix + "/:recordId/sync", { logLevel: "silent", bodyLimit: 2048 }, route(true, (current, actor, request) => current.sync(actor, recordPath(request), expected.extend({ operation: z.enum(["all", "comments", "media", "analytics"]).optional() }).strict().parse(request.body))));
  app.patch(prefix + "/:recordId/items/:itemId/triage", { logLevel: "silent", bodyLimit: 8192 }, route(true, (current, actor, request) => { const path = z.object({ recordId: opaque, itemId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/u) }).strict().parse(request.params); return current.triage(actor, path.recordId, path.itemId, triage.parse(request.body)); }));
  app.patch(prefix + "/:recordId/settings", { logLevel: "silent", bodyLimit: 2048 }, route(true, (current, actor, request) => current.settings(actor, recordPath(request), settings.parse(request.body))));
  app.post(prefix + "/:recordId/disconnect", { logLevel: "silent", bodyLimit: 2048 }, route(true, (current, actor, request) => current.disconnect(actor, recordPath(request), expected.parse(request.body))));
}
