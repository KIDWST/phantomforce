/** Platform application credentials are distinct from each workspace grant.
 * Only a fresh database platform-owner session may read metadata or save them. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { NativeGoogleConfigurationError, type createNativeGoogleConfigurationStore, type NativeGoogleClientInput } from "./native-gmail-configuration.js";

export const NATIVE_GOOGLE_CALLBACK_URI = "https://app.phantomforce.online/app/google-mailbox-callback.html";
export type NativeGoogleConfigurationStore = ReturnType<typeof createNativeGoogleConfigurationStore>;
export type NativeGoogleConfigurationUpdate = { expectedRevision: number; enabled: boolean; youtubeEnabled?: boolean; legacyCoverage: "unknown" | "complete-managed"; clients: NativeGoogleClientInput[] };
export async function isCurrentNativeGoogleOperator(session: AccessSession): Promise<boolean> {
  if (!session.userId || !session.authSessionId || session.id !== "db:" + session.authSessionId) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = (async () => {
      const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) return false;
      const current = await prisma.authSession.findUnique({ where: { id: session.authSessionId! }, select: { userId: true, expiresAt: true, revokedAt: true, user: { select: { isSuperAdmin: true } } } });
      return Boolean(current && current.userId === session.userId && !current.revokedAt && current.expiresAt.getTime() > Date.now() && current.user.isSuperAdmin === true);
    })();
    return await Promise.race([query, new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 3000); })]);
  } catch { return false; } finally { if (timer) clearTimeout(timer); }
}
export function registerNativeGoogleOperatorRoutes(app: FastifyInstance, options: {
  store: () => NativeGoogleConfigurationStore | null;
  canEdit?: () => boolean;
  repairRequired?: () => boolean;
  maintenanceReady?: () => boolean;
  update: (input: NativeGoogleConfigurationUpdate, authorize: () => Promise<boolean>) => Promise<void>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  isCurrentOperator?: (session: AccessSession) => Promise<boolean>;
  allowedOrigins?: string[];
}) {
  const path = "/api/native-google/configuration", origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])];
  const currentOperator = options.isCurrentOperator || isCurrentNativeGoogleOperator;
  async function authority(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (mutation && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin)
      || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) {
      reply.code(403).send({ ok: false, code: "GOOGLE_CONFIGURATION_ORIGIN", error: "Use the signed-in platform setup form." }); return null;
    }
    const session = (options.authorize || requireAccessSession)(request, reply); if (!session) return null;
    if (!await currentOperator(session)) { reply.code(403).send({ ok: false, code: "GOOGLE_CONFIGURATION_AUTHORITY", error: "A current platform-owner login is required." }); return null; }
    // Capture identity before any later awaits. Request objects are not authority.
    return Object.freeze({ ...session });
  }
  async function status() {
    const store = options.store();
    const view = store ? await store.operatorStatus() : { revision: 0, enabled: false, youtubeEnabled: false, legacyCoverage: "unknown", managedByEnvironment: false, clients: [] };
    return { ok: true, ...view, encryptionReady: Boolean(store), callbackUri: NATIVE_GOOGLE_CALLBACK_URI, canEdit: Boolean(store) && !view.managedByEnvironment && (options.canEdit?.() ?? true), repairRequired: options.repairRequired?.() === true, maintenanceReady: options.maintenanceReady?.() === true };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "GOOGLE_CONFIGURATION_INPUT", error: "Check the Google application configuration fields." });
    if (error instanceof NativeGoogleConfigurationError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    return reply.code(503).send({ ok: false, code: "GOOGLE_CONFIGURATION_UNAVAILABLE", error: "Google setup needs administrator review. Saved data was preserved." });
  }
  app.get(path, { logLevel: "silent" }, async (request, reply) => {
    try { const actor = await authority(request, reply, false); if (!actor) return reply; z.object({}).strict().parse(request.query); const result = await status();
      if (!await currentOperator(actor)) return reply.code(403).send({ ok: false, code: "GOOGLE_CONFIGURATION_AUTHORITY", error: "A current platform-owner login is required." }); return result; }
    catch (error) { return failure(error, reply); }
  });
  app.post(path, { logLevel: "silent", bodyLimit: 128 * 1024 }, async (request, reply) => {
    try {
      const session = await authority(request, reply, true); if (!session) return reply;
      z.object({}).strict().parse(request.query);
      const body = z.object({ expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), enabled: z.boolean(), youtubeEnabled: z.boolean().optional(), legacyCoverage: z.enum(["unknown", "complete-managed"]), clients: z.array(z.unknown()).max(20) }).strict().parse(request.body);
      const snapshot = structuredClone(body) as NativeGoogleConfigurationUpdate;
      // This slice only supports its static relay and Gmail. Existing additional
      // features remain server validated; no redirect supplied by a browser wins.
      if (snapshot.clients.some(client => !client || client.redirectUri !== NATIVE_GOOGLE_CALLBACK_URI)) return reply.code(400).send({ ok: false, code: "GOOGLE_CONFIGURATION_CALLBACK", error: "Use the displayed application callback address." });
      if (!options.store()) return reply.code(503).send({ ok: false, code: "GOOGLE_CONFIGURATION_ENCRYPTION", error: "Private encryption needs administrator setup." });
      await options.update(snapshot, () => currentOperator(session));
      const result = await status(); if (!await currentOperator(session)) return reply.code(403).send({ ok: false, code: "GOOGLE_CONFIGURATION_AUTHORITY", error: "A current platform-owner login is required." }); return result;
    } catch (error) { return failure(error, reply); }
  });
}
