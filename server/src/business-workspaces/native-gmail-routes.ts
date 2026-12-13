/** Authenticated native Gmail API. The public OAuth callback is a static relay;
 * it never calls this module without the authenticated opener's request. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { createNativeGmailRuntime, NativeGmailRuntimeError, type NativeGmailRuntime, type NativeGmailRequestContext } from "../connectors/native-gmail-runtime.js";
import { z } from "zod";

export type NativeGmailRouteOptions = {
  runtime?: NativeGmailRuntime | (() => NativeGmailRuntime);
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  allowedOrigins?: string[];
};
export function registerNativeGmailRoutes(app: FastifyInstance, options: NativeGmailRouteOptions = {}) {
  const fallback = options.runtime ? null : createNativeGmailRuntime();
  const runtime = () => typeof options.runtime === "function" ? options.runtime() : options.runtime || fallback!;
  const origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])];
  const prefix = "/api/business-workspaces/mailboxes";
  const views = new WeakMap<FastifyRequest, { service: NativeGmailRuntime; ctx: NativeGmailRequestContext; value: object }>();
  app.addHook("onSend", async (request, reply, payload) => {
    const view = views.get(request); if (!view || reply.statusCode >= 400) return payload;
    views.delete(request);
    try { const fence = await view.service.prepareViewFence(view.ctx, view.value); fence.assertCurrent(); return payload; }
    catch (error) {
      reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("content-type", "application/json; charset=utf-8");
      const value = error as { statusCode?: number }, status = value.statusCode === 403 ? 403 : 409;
      reply.code(status); return JSON.stringify({ ok: false, code: status === 403 ? "NATIVE_GMAIL_ACCESS" : "NATIVE_GMAIL_CONFLICT", error: status === 403 ? "Current mailbox access is required." : "The mailbox changed. Refresh before retrying." });
    }
  });
  function context(request: FastifyRequest, reply: FastifyReply, mutation = false): NativeGmailRequestContext | null {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation) {
      const origin = request.headers.origin;
      if (typeof origin !== "string" || !origins.includes(origin) || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()) || request.headers["sec-fetch-site"] === "cross-site") {
        reply.code(403).send({ ok: false, code: "NATIVE_GMAIL_ORIGIN", error: "Use the authenticated application to change mailbox connections." }); return null;
      }
    }
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = bindBusinessRequest(request, original), tenantId = selectedBusinessTenant(session);
    // Legacy business middleware pins tenant_id into every carrier. Its mismatch
    // check already ran; keep that server field out of the strict native DTOs.
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    if (!session.userId || !session.authSessionId || session.id !== "db:" + session.authSessionId) { reply.code(403).send({ ok: false, code: "NATIVE_GMAIL_LOGIN", error: "A current signed-in workspace account is required." }); return null; }
    return { tenantId, userId: session.userId, authSessionId: session.authSessionId };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "NATIVE_GMAIL_INPUT", error: "Check the mailbox request fields." });
    const value = error as { statusCode?: number; code?: string };
    const status = value.statusCode && [400, 401, 403, 404, 409, 429, 503].includes(value.statusCode) ? value.statusCode : 503;
    const message = error instanceof NativeGmailRuntimeError ? error.message : status === 403 || status === 401 ? "Current mailbox access is required." : status === 400 ? "Check the mailbox request fields." : status === 409 ? "The mailbox changed. Refresh before retrying." : "The mailbox operation is unavailable. Saved data was preserved.";
    const code = typeof value.code === "string" && /^(?:NATIVE_GMAIL_|MAILBOX_|GMAIL_|GOOGLE_)[A-Za-z0-9_:-]{1,90}$/u.test(value.code) ? value.code : "NATIVE_GMAIL_UNAVAILABLE";
    return reply.code(status).send({ ok: false, code, error: message });
  }
  const route = (mutation: boolean, handler: (runtime: NativeGmailRuntime, ctx: NativeGmailRequestContext, request: FastifyRequest) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const ctx = context(request, reply, mutation); if (!ctx) return reply;
      const service = runtime(), result = await handler(service, ctx, request);
      if (result && typeof result === "object") views.set(request, { service, ctx, value: result });
      if ((result as { pending?: unknown }).pending === true && request.method === "POST" && request.url.startsWith(prefix + "/complete")) reply.code(202);
      return result;
    } catch (error) { return failure(error, reply); }
  };
  const params = (request: FastifyRequest) => request.params as { id?: string; itemId?: string; attemptId?: string };
  app.get(prefix, { logLevel: "silent" }, route(false, (service, ctx, request) => { z.object({}).strict().parse(request.query); return service.list(ctx); }));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => service.start(ctx, request.body)));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => service.complete(ctx, request.body)));
  app.get(prefix + "/attempts/:attemptId", { logLevel: "silent" }, route(false, (service, ctx, request) => {
    const query = z.object({ attemptVersion: z.coerce.number().int().nonnegative() }).strict().parse(request.query);
    return service.attemptStatus(ctx, params(request).attemptId!, query.attemptVersion);
  }));
  app.post(prefix + "/attempts/:attemptId/cancel", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => {
    const body = z.object({ attemptVersion: z.number().int().nonnegative() }).strict().parse(request.body);
    return service.cancelAttempt(ctx, params(request).attemptId!, body.attemptVersion);
  }));
  app.post(prefix + "/attempts/:attemptId/recover", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => {
    const body = z.object({ attemptVersion: z.number().int().nonnegative() }).strict().parse(request.body);
    return service.recoverAttempt(ctx, params(request).attemptId!, body.attemptVersion);
  }));
  app.get(prefix + "/:id/messages", { logLevel: "silent" }, route(false, (service, ctx, request) => service.messages(ctx, params(request).id!, request.query)));
  app.get(prefix + "/:id/items/:itemId/job-draft", { logLevel: "silent" }, route(false, (service, ctx, request) =>
    service.jobDraftSource(ctx, params(request).id!, params(request).itemId!, request.query)));
  app.post(prefix + "/:id/sync", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.sync(ctx, params(request).id!, request.body)));
  app.patch(prefix + "/:id/items/:itemId/triage", { logLevel: "silent", bodyLimit: 8192 }, route(true, (service, ctx, request) => service.triage(ctx, params(request).id!, params(request).itemId!, request.body)));
  app.patch(prefix + "/:id/settings", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.settings(ctx, params(request).id!, request.body)));
  app.post(prefix + "/:id/settings", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.settings(ctx, params(request).id!, request.body)));
  app.post(prefix + "/:id/disconnect", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.disconnect(ctx, params(request).id!, request.body)));
  app.post(prefix + "/:id/revocations/preview", { logLevel: "silent", bodyLimit: 2048 }, route(true, (service, ctx, request) => service.previewRevocation(ctx, params(request).id!, request.body)));
}
