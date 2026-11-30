/** Owner-only native Meta app setup. Secrets enter one bounded JSON POST and
 * never appear in status, errors, URLs or request logs. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { bindBusinessRequest, selectedBusinessTenant } from "../business-workspaces/business-scope.js";
import { NativeMetaActorSchema, type NativeMetaActor } from "./native-meta-foundation.js";
import { NATIVE_META_GRAPH_VERSION, type NativeMetaConfigurationInput, type NativeMetaConfigurationView } from "./native-meta-contracts.js";

export type NativeMetaOperatorView = NativeMetaConfigurationView & { ok: true; encryptionReady: boolean; canEdit: boolean; repairRequired: boolean };
export type NativeMetaOperatorController = { configuration(actor: NativeMetaActor): Promise<NativeMetaOperatorView>; configure(actor: NativeMetaActor, input: NativeMetaConfigurationInput): Promise<NativeMetaOperatorView> };
export function registerNativeMetaOperatorRoutes(app: FastifyInstance, options: { controller: NativeMetaOperatorController; authorizePlatformOwner: (actor: NativeMetaActor) => boolean | Promise<boolean>; authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; allowedOrigins?: string[] }) {
  const origins = Object.freeze([...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])]), path = "/api/native-meta/configuration";
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) { reply.code(403).send({ ok: false, code: "META_CONFIGURATION_ORIGIN", error: "Use the signed-in platform setup form." }); return null; }
    const original = (options.authorize || requireAccessSession)(request, reply); if (!original) return null;
    const session = bindBusinessRequest(request, original);
    // The shared business binder pins tenant_id for older routes. Application
    // configuration has a strict global body/query rather than a tenant field.
    for (const carrier of [request.query, request.body]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    if (!session.userId || !session.authSessionId || session.id !== "db:" + session.authSessionId) { reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "A current platform-owner login is required." }); return null; }
    const actor = Object.freeze(NativeMetaActorSchema.parse({ actorId: session.userId, sessionId: session.authSessionId, tenantId: selectedBusinessTenant(session) }));
    if (!await options.authorizePlatformOwner(actor)) { reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "A current platform-owner login is required." }); return null; }
    return actor;
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "META_INPUT", error: "Check the Meta app configuration fields." });
    const value = error as { code?: unknown; statusCode?: unknown }, status = typeof value?.statusCode === "number" && [400, 401, 403, 409, 429, 503].includes(value.statusCode) ? value.statusCode : 503;
    const messages: Record<number, string> = { 400: "Check the Meta app configuration fields.", 401: "A current platform-owner login is required.", 403: "A current platform-owner login is required.", 409: "Meta app configuration changed or has active connections. Refresh before retrying.", 429: "Meta configuration is busy. Retry shortly.", 503: "Private Meta configuration needs administrator review. Saved data was preserved." };
    return reply.code(status).send({ ok: false, code: typeof value?.code === "string" && /^META_[A-Z_]{1,64}$/u.test(value.code) ? value.code : "META_CONFIGURATION", error: messages[status] });
  }
  const body = z.object({ expectedConfigRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), application: z.object({ appId: z.string().regex(/^[1-9][0-9]{0,79}$/u), appSecret: z.string().min(16).max(4096).regex(/^[\x21-\x7e]+$/u).optional(), webhookVerifyToken: z.string().min(32).max(256).regex(/^[A-Za-z0-9_-]+$/u).optional(), graphVersion: z.literal(NATIVE_META_GRAPH_VERSION), enabled: z.boolean(), features: z.object({ comments: z.boolean(), analytics: z.boolean(), liveUpdates: z.boolean() }).strict(), instagramFeatures: z.object({ comments: z.boolean(), media: z.boolean(), analytics: z.boolean(), liveUpdates: z.boolean() }).strict().optional() }).strict() }).strict();
  app.get(path, { logLevel: "silent" }, async (request, reply) => { try { const actor = await context(request, reply, false); if (!actor) return reply; z.object({}).strict().parse(request.query); const result = await options.controller.configuration(actor); if (!await options.authorizePlatformOwner(actor)) return reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "A current platform-owner login is required." }); return result; } catch (error) { return failure(error, reply); } });
  app.post(path, { logLevel: "silent", bodyLimit: 16384 }, async (request, reply) => { try { const actor = await context(request, reply, true); if (!actor) return reply; z.object({}).strict().parse(request.query); const input = body.parse(request.body), result = await options.controller.configure(actor, structuredClone(input)); if (!await options.authorizePlatformOwner(actor)) return reply.code(403).send({ ok: false, code: "META_AUTHORITY", error: "A current platform-owner login is required." }); return result; } catch (error) { return failure(error, reply); } });
}
