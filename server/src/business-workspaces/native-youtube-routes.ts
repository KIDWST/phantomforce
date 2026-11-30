/** Authenticated workspace YouTube routes. OAuth callback GET remains the
 * shared static relay; no code exchange, provider read or mutation occurs here
 * without the signed-in opener and exact workspace authority. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { createNativeYouTubeRuntime, NativeYouTubeRuntimeError, type NativeYouTubeRuntime, type NativeYouTubeRequestContext } from "../connectors/native-youtube-runtime.js";

export type NativeYouTubeRouteOptions = { runtime?: NativeYouTubeRuntime | (() => NativeYouTubeRuntime); authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; allowedOrigins?: string[] };
export function registerNativeYouTubeRoutes(app: FastifyInstance, options: NativeYouTubeRouteOptions = {}) {
  const fallback = options.runtime ? null : createNativeYouTubeRuntime(), runtime = () => typeof options.runtime === "function" ? options.runtime() : options.runtime || fallback!;
  const origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], prefix = "/api/business-workspaces/youtube";
  function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean): NativeYouTubeRequestContext | null {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()) || request.headers["sec-fetch-site"] === "cross-site")) {
      reply.code(403).send({ ok: false, code: "NATIVE_YOUTUBE_ORIGIN", error: "Use the authenticated application to change YouTube connections." }); return null;
    }
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = bindBusinessRequest(request, original), tenantId = selectedBusinessTenant(session);
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    if (!session.userId || !session.authSessionId || session.id !== "db:" + session.authSessionId) { reply.code(403).send({ ok: false, code: "NATIVE_YOUTUBE_LOGIN", error: "A current signed-in workspace account is required." }); return null; }
    return { tenantId, userId: session.userId, authSessionId: session.authSessionId };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "NATIVE_YOUTUBE_INPUT", error: "Check the YouTube request fields." });
    const value = error as { code?: unknown; statusCode?: unknown }, status = typeof value.statusCode === "number" && [400, 401, 403, 404, 409, 429, 503].includes(value.statusCode) ? value.statusCode : 503;
    const code = typeof value.code === "string" && /^(?:NATIVE_YOUTUBE_|YOUTUBE_|GOOGLE_)[A-Za-z0-9_:-]{1,90}$/u.test(value.code) ? value.code : "NATIVE_YOUTUBE_UNAVAILABLE";
    const message = error instanceof NativeYouTubeRuntimeError ? error.message : status === 401 || status === 403 || status === 404 ? "Current workspace YouTube access is required." : status === 400 ? "Check the YouTube request fields." : status === 409 ? "YouTube changed. Refresh before retrying." : "YouTube is unavailable. Its committed data was preserved.";
    return reply.code(status).send({ ok: false, code, error: message });
  }
  const route = (mutation: boolean, handler: (runtime: NativeYouTubeRuntime, ctx: NativeYouTubeRequestContext, request: FastifyRequest) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const ctx = context(request, reply, mutation); if (!ctx) return reply; const result = await handler(runtime(), ctx, request);
      if (request.method === "POST" && request.url === prefix + "/complete" && (result as { pending?: unknown }).pending === true) reply.code(202); return result;
    } catch (error) { return failure(error, reply); }
  };
  const params = (request: FastifyRequest) => z.object({ recordId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), attemptId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u).optional(), itemId: z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/u).optional() }).strict().parse(request.params);
  app.get(prefix, { logLevel: "silent" }, route(false, (service, ctx, request) => { z.object({}).strict().parse(request.query); return service.list(ctx); }));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => service.start(ctx, request.body)));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => service.complete(ctx, request.body)));
  app.get(prefix + "/:recordId/attempts/:attemptId", { logLevel: "silent" }, route(false, (service, ctx, request) => { const query = z.object({ attemptVersion: z.coerce.number().int().positive() }).strict().parse(request.query), path = params(request); return service.attemptStatus(ctx, path.recordId, path.attemptId!, query.attemptVersion); }));
  for (const action of ["cancel", "recover"] as const) app.post(prefix + "/:recordId/attempts/:attemptId/" + action, { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => {
    const body = z.object({ attemptVersion: z.number().int().positive() }).strict().parse(request.body), path = params(request);
    return action === "cancel" ? service.cancelAttempt(ctx, path.recordId, path.attemptId!, body.attemptVersion) : service.recoverAttempt(ctx, path.recordId, path.attemptId!, body.attemptVersion);
  }));
  app.get(prefix + "/:recordId/comments", { logLevel: "silent" }, route(false, (service, ctx, request) => service.comments(ctx, params(request).recordId, request.query)));
  app.get(prefix + "/:recordId/analytics", { logLevel: "silent" }, route(false, (service, ctx, request) => service.analytics(ctx, params(request).recordId, request.query)));
  app.post(prefix + "/:recordId/sync", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.sync(ctx, params(request).recordId, request.body)));
  app.patch(prefix + "/:recordId/comments/:itemId/triage", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => { const path = params(request); return service.triage(ctx, path.recordId, path.itemId!, request.body); }));
  app.post(prefix + "/:recordId/disconnect", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.disconnect(ctx, params(request).recordId, request.body)));
}
