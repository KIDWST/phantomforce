/** Fixed ChicagoShots public consultation intake and current-manager Calendar controls. */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession, loadCurrentGmailMailboxApprover } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { createNativeCalendarClient, type NativeCalendarClient } from "../connectors/native-calendar-client.js";
import { QuickBookingError, bookingFail as fail, bookingOpaque, QuickBookingSettingsSchema, type QuickBookingActor } from "./quick-booking-schema.js";
import { createQuickBookingStore, type QuickBookingStoreOptions } from "./quick-booking-storage.js";
import { createQuickBookingService, type QuickBookingService } from "./quick-booking-service.js";
export type QuickBookingRouteOptions = { root?: string; encryption?: QuickBookingStoreOptions["encryption"]; now?: () => number; client?: NativeCalendarClient;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (actor: QuickBookingActor) => Promise<boolean>; authorizeStanding?: (userId: string) => Promise<boolean>; allowedOrigins?: string[]; publicOrigins?: string[];
};
export const QUICK_BOOKING_PRIVATE_PATH = "/api/business-workspaces/quick-booking", QUICK_BOOKING_PUBLIC_PATH = "/api/public/chicagoshots/quick-booking";
export function registerQuickBookingRoutes(app: FastifyInstance, options: QuickBookingRouteOptions = {}) {
  const loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, authorize = options.authorize || requireAccessSession, now = options.now || Date.now,
    client = options.client || createNativeCalendarClient(), privateOrigins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], publicOrigins = [...(options.publicOrigins || ["https://chicagoshots.com", "https://www.chicagoshots.com", "https://app.phantomforce.online"])];
  const empty = z.object({}).strict(), version = z.number().int().nonnegative().safe(), responses = new WeakMap<FastifyRequest, { service: QuickBookingService; value: object; json: string; authority: () => Promise<void> }>();
  async function writable(userId: string) {
    const work = (async () => { const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) fail();
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }); if (!user) fail("BOOKING_AUTHORITY", 403);
      const subscribed = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements("client-chicagoshots")).canWrite === true;
      return getPaywallDecision({ id: "db:quick-booking-entitlement", canManageAccess: user.isSuperAdmin, subscriptionActive: subscribed }).canWrite; })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new QuickBookingError("BOOKING_AUTHORITY_UNAVAILABLE")), 3000); })]); } finally { clearTimeout(timer); }
  }
  const standing = options.authorizeStanding || (async (userId: string) => { const member = await loadCurrentGmailMailboxApprover(userId, "client-chicagoshots"); if (!member || !await writable(userId)) return false; return !!await loadCurrentGmailMailboxApprover(userId, "client-chicagoshots"); });
  const headers = (reply: FastifyReply, privateView = false) => reply.header("cache-control", privateView ? "private, no-store" : "no-store").header("pragma", "no-cache").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
  function failure(error: unknown, reply: FastifyReply) { headers(reply);
    if (error instanceof z.ZodError) error = new QuickBookingError("BOOKING_INPUT", 400);
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String((error as { code?: unknown })?.code || ""))) error = new QuickBookingError("BOOKING_AUTHORITY", 403);
    if (error instanceof QuickBookingError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    return reply.code(503).send({ ok: false, code: "BOOKING_UNAVAILABLE", error: "Calendar booking could not be verified. Your saved requests were preserved." });
  }
  function publicOrigin(request: FastifyRequest, reply: FastifyReply, mutation = false) {
    const origin = request.headers.origin;
    if (origin && publicOrigins.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "Origin");
    if (mutation && (typeof origin !== "string" || !publicOrigins.includes(origin) || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) fail("BOOKING_AUTHORITY", 403);
  }
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    headers(reply, true);
    if (mutation && (typeof request.headers.origin !== "string" || !privateOrigins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) fail("BOOKING_AUTHORITY", 403);
    const original = authorize(request, reply); if (!original) return null;
    const trusted = structuredClone(original), scope = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scope);
    if (tenantId !== "client-chicagoshots" || request.headers["x-phantomforce-business"] !== tenantId || !trusted.userId || !trusted.authSessionId || trusted.id !== "db:" + trusted.authSessionId) fail("BOOKING_AUTHORITY", 403);
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    const actor: QuickBookingActor = Object.freeze({ tenantId, userId: trusted.userId, authSessionId: trusted.authSessionId });
    const fresh = async () => { const s = await loadSession(actor.authSessionId), members = s?.memberships?.filter(m => m.orgId === actor.tenantId) || [];
      if (!s || s.userId !== actor.userId || s.authSessionId !== actor.authSessionId || s.id !== "db:" + actor.authSessionId || members.length !== 1 || !["owner", "admin"].includes(members[0]!.role)) fail("BOOKING_AUTHORITY", 403); return s; };
    const canManage = async () => { await fresh(); const allowed = options.canWrite ? await options.canWrite(actor) : await writable(actor.userId); await fresh(); return allowed; };
    const initialManage = await canManage(); if (mutation && !initialManage) fail("BOOKING_AUTHORITY", 403);
    const authority = async () => { await fresh(); if (await canManage() !== initialManage || mutation && !initialManage) fail("BOOKING_AUTHORITY", 403); };
    const store = createQuickBookingStore({ root: options.root, encryption: options.encryption, now, authorize: async (target, operation) => { if (!target || JSON.stringify(target) !== JSON.stringify(actor)) return false; await fresh(); if (operation !== "read" && !await canManage()) return false; return true; } });
    return { actor, canManage: initialManage, authority, service: createQuickBookingService({ store, client, now, authorizeStanding: standing }) };
  }
  function publicService() { return createQuickBookingService({ store: createQuickBookingStore({ root: options.root, encryption: options.encryption, now, authorize: actor => actor === null }), client, now, authorizeStanding: standing }); }
  function capture(request: FastifyRequest, service: QuickBookingService, value: object, envelope: object, authority: () => Promise<void>) { const body = { ok: true, ...envelope, ...value }; responses.set(request, { service, value, json: JSON.stringify(body), authority }); return body; }
  const onSend = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => { const saved = responses.get(request); if (!saved) return payload; responses.delete(request);
    try { const fence = await saved.service.prepareViewFence(saved.value); await saved.authority(); fence.assertCurrent(); return saved.json; }
    catch (error) { const status = error instanceof QuickBookingError && error.statusCode === 403 ? 403 : 409; reply.code(status).header("content-type", "application/json; charset=utf-8"); reply.removeHeader("content-length"); return JSON.stringify({ ok: false, code: status === 403 ? "BOOKING_AUTHORITY" : "BOOKING_CONFLICT", error: status === 403 ? "Current access is required." : "This booking view changed. Check the same request again." }); }
  };
  const privateRoute = (mutation: boolean, work: (ctx: NonNullable<Awaited<ReturnType<typeof context>>>, request: FastifyRequest) => Promise<object>) => async (request: FastifyRequest, reply: FastifyReply) => { try { const ctx = await context(request, reply, mutation); if (!ctx) return reply; const value = await work(ctx, request); return capture(request, ctx.service, value, { tenant_id: ctx.actor.tenantId, canManage: ctx.canManage }, ctx.authority); } catch (error) { return failure(error, reply); } };
  app.get(QUICK_BOOKING_PRIVATE_PATH, { logLevel: "silent", onSend }, privateRoute(false, ({ service, actor }, r) => { empty.parse(r.query); return service.status(actor); }));
  app.get(QUICK_BOOKING_PRIVATE_PATH + "/bookings", { logLevel: "silent", onSend }, privateRoute(false, ({ service, actor }, r) => { const q = z.object({ offset: z.coerce.number().int().min(0).max(2000).default(0) }).strict().parse(r.query); return service.status(actor, q.offset); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/start", { logLevel: "silent", bodyLimit: 4096, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); const b = z.object({ expectedVersion: version }).strict().parse(r.body); return service.start(actor, b.expectedVersion); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/complete", { logLevel: "silent", bodyLimit: 16384, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); return service.complete(actor, z.object({ attemptId: bookingOpaque, state: bookingOpaque, code: z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u) }).strict().parse(r.body)); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/calendars", { logLevel: "silent", bodyLimit: 4096, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); const b = z.object({ expectedVersion: version }).strict().parse(r.body); return service.calendars(actor, b.expectedVersion); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/settings", { logLevel: "silent", bodyLimit: 8192, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); const { expectedVersion, ...settings } = z.object({ expectedVersion: version }).passthrough().parse(r.body); return service.settings(actor, expectedVersion, QuickBookingSettingsSchema.parse(settings)); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/disconnect", { logLevel: "silent", bodyLimit: 4096, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); const b = z.object({ expectedVersion: version }).strict().parse(r.body); return service.disconnect(actor, b.expectedVersion); }));
  app.post(QUICK_BOOKING_PRIVATE_PATH + "/reconcile", { logLevel: "silent", bodyLimit: 4096, onSend }, privateRoute(true, ({ service, actor }, r) => { empty.parse(r.query); const b = z.object({ expectedVersion: version, bookingId: bookingOpaque }).strict().parse(r.body); return service.reconcile(actor, b.expectedVersion, b.bookingId); }));
  const rates = new Map<string, { start: number; count: number }>();
  function limit(request: FastifyRequest, mutation: boolean) { const at = now(), window = mutation ? 3600000 : 600000, max = mutation ? 30 : 300;
    for (const [k, row] of rates) if (row.start + 3600000 <= at) rates.delete(k);
    const key = createHash("sha256").update(JSON.stringify([String(request.ip || "unknown").slice(0, 120), mutation])).digest("hex"), row = rates.get(key);
    if (row && row.start + window > at) { if (row.count >= max) fail("BOOKING_RATE_LIMIT", 429); row.count++; } else { if (rates.size >= 10000) fail("BOOKING_RATE_LIMIT", 429); rates.set(key, { start: at, count: 1 }); }
  }
  for (const suffix of ["", "/slots", "/requests", "/bookings"]) app.options(QUICK_BOOKING_PUBLIC_PATH + suffix, { logLevel: "silent" }, async (request, reply) => { headers(reply); try { publicOrigin(request, reply); if (!publicOrigins.includes(String(request.headers.origin))) fail("BOOKING_AUTHORITY", 403); return reply.header("access-control-allow-methods", "GET, POST, OPTIONS").header("access-control-allow-headers", "content-type").code(204).send(); } catch (error) { return failure(error, reply); } });
  const publicRoute = (mutation: boolean, work: (service: QuickBookingService, request: FastifyRequest) => Promise<object>) => async (request: FastifyRequest, reply: FastifyReply) => { headers(reply); try { publicOrigin(request, reply, mutation); limit(request, mutation); const service = publicService(), value = await work(service, request);
      if ("received" in value && value.received === false) return reply.code(202).send({ ok: true, received: false });
      if ("booking" in value) { const b = value.booking as { status: string }; reply.code(b.status === "attention" || b.status === "pending" ? 202 : "replayed" in value && value.replayed ? 200 : 201); }
      return capture(request, service, value, {}, async () => {});
    } catch (error) { return failure(error, reply); } };
  app.get(QUICK_BOOKING_PUBLIC_PATH, { logLevel: "silent", onSend }, publicRoute(false, (s, r) => { empty.parse(r.query); return s.publicConfig(); }));
  app.get(QUICK_BOOKING_PUBLIC_PATH + "/slots", { logLevel: "silent", onSend }, publicRoute(false, (s, r) => { const q = z.object({ from: z.string(), to: z.string() }).strict().parse(r.query); return s.slots(q.from, q.to); }));
  app.post(QUICK_BOOKING_PUBLIC_PATH + "/requests", { logLevel: "silent", bodyLimit: 8192, onSend }, publicRoute(true, (s, r) => { empty.parse(r.query); return s.request(r.body); }));
  app.post(QUICK_BOOKING_PUBLIC_PATH + "/bookings", { logLevel: "silent", bodyLimit: 8192, onSend }, publicRoute(true, (s, r) => { empty.parse(r.query); return s.book(r.body); }));
}
