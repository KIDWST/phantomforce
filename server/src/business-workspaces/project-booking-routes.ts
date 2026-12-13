/** One customizable ChicagoShots project form and current-manager brief controls. */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { ProjectBookingError, projectFail as fail, ProjectOpaque, ProjectDigest, ProjectFormDefinitionSchema, type ProjectBookingActor } from "./project-booking-schema.js";
import { createProjectBookingStore, type ProjectBookingStoreOptions } from "./project-booking-storage.js";
import { createProjectBookingService, type ProjectBookingService } from "./project-booking-service.js";
import { createNativeProjectCalendarConfirmation } from "./project-calendar-routes.js";
import { linkProjectBookingClient } from "./project-booking-client-link.js";
export type ProjectBookingRouteOptions = { root?: string; encryption?: ProjectBookingStoreOptions["encryption"]; now?: () => number;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (actor: ProjectBookingActor) => Promise<boolean>; allowedOrigins?: string[]; publicOrigins?: string[];
  calendar?: Omit<Parameters<typeof createNativeProjectCalendarConfirmation>[1], "authorize">;
};
export const PROJECT_BOOKING_PRIVATE_PATH = "/api/business-workspaces/project-booking", PROJECT_BOOKING_PUBLIC_PATH = "/api/public/chicagoshots/booking-form";
export function registerProjectBookingRoutes(app: FastifyInstance, options: ProjectBookingRouteOptions = {}) {
  const loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession, authorize = options.authorize || requireAccessSession, now = options.now || Date.now,
    privateOrigins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], publicOrigins = [...(options.publicOrigins || ["https://chicagoshots.com", "https://www.chicagoshots.com", "https://app.phantomforce.online"])];
  const empty = z.object({}).strict(), version = z.number().int().nonnegative().safe(), responses = new WeakMap<FastifyRequest, { service: ProjectBookingService; value: object; json: string; authority: () => Promise<void> }>();
  async function writable(userId: string) {
    const work = (async () => { const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) fail();
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }); if (!user) fail("PROJECT_BOOKING_AUTHORITY", 403);
      const subscribed = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements("client-chicagoshots")).canWrite === true;
      return getPaywallDecision({ id: "db:project-booking-entitlement", canManageAccess: user.isSuperAdmin, subscriptionActive: subscribed }).canWrite; })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ProjectBookingError("PROJECT_BOOKING_AUTHORITY_UNAVAILABLE")), 3000); })]); } finally { clearTimeout(timer); }
  }
  const headers = (reply: FastifyReply, privateView = false) => reply.header("cache-control", privateView ? "private, no-store" : "no-store").header("pragma", "no-cache").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
  function failure(error: unknown, reply: FastifyReply) { headers(reply);
    if (error instanceof z.ZodError) error = new ProjectBookingError("PROJECT_BOOKING_INPUT", 400);
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String((error as { code?: unknown })?.code || ""))) error = new ProjectBookingError("PROJECT_BOOKING_AUTHORITY", 403);
    if (String((error as { code?: unknown })?.code || "").startsWith("PROJECT_CALENDAR_")) error = new ProjectBookingError((error as { statusCode?: number }).statusCode === 403 ? "PROJECT_BOOKING_AUTHORITY" : "PROJECT_BOOKING_CALENDAR_REQUIRED", (error as { statusCode?: number }).statusCode === 403 ? 403 : 409);
    if (error instanceof ProjectBookingError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    return reply.code(503).send({ ok: false, code: "PROJECT_BOOKING_UNAVAILABLE", error: "Project requests could not be verified. Your saved briefs were preserved." });
  }
  function publicOrigin(request: FastifyRequest, reply: FastifyReply, mutation = false) {
    const origin = request.headers.origin;
    if (origin && publicOrigins.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "Origin");
    if (mutation && (typeof origin !== "string" || !publicOrigins.includes(origin) || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) fail("PROJECT_BOOKING_AUTHORITY", 403);
  }
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    headers(reply, true);
    if (mutation && (typeof request.headers.origin !== "string" || !privateOrigins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) fail("PROJECT_BOOKING_AUTHORITY", 403);
    const original = authorize(request, reply); if (!original) return null;
    const trusted = structuredClone(original), scope = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scope);
    if (tenantId !== "client-chicagoshots" || request.headers["x-phantomforce-business"] !== tenantId || !trusted.userId || !trusted.authSessionId || trusted.id !== "db:" + trusted.authSessionId) fail("PROJECT_BOOKING_AUTHORITY", 403);
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    const actor: ProjectBookingActor = Object.freeze({ tenantId, userId: trusted.userId, authSessionId: trusted.authSessionId });
    const fresh = async () => { const s = await loadSession(actor.authSessionId), members = s?.memberships?.filter(m => m.orgId === actor.tenantId) || [];
      if (!s || s.userId !== actor.userId || s.authSessionId !== actor.authSessionId || s.id !== "db:" + actor.authSessionId || members.length !== 1 || !["owner", "admin"].includes(members[0]!.role)) fail("PROJECT_BOOKING_AUTHORITY", 403); return s; };
    const canManage = async () => { await fresh(); const allowed = options.canWrite ? await options.canWrite(actor) : await writable(actor.userId); await fresh(); return allowed; };
    const initialManage = await canManage(); if (mutation && !initialManage) fail("PROJECT_BOOKING_AUTHORITY", 403);
    const authority = async () => { await fresh(); if (await canManage() !== initialManage || mutation && !initialManage) fail("PROJECT_BOOKING_AUTHORITY", 403); };
    const store = createProjectBookingStore({ root: options.root, encryption: options.encryption, now, authorize: async (target, operation) => { if (!target || JSON.stringify(target) !== JSON.stringify(actor)) return false; await fresh(); if (operation !== "read" && !await canManage()) return false; return true; } });
    const confirmBooking = createNativeProjectCalendarConfirmation(actor, { ...options.calendar, now, authorize: async target => { if (JSON.stringify(target) !== JSON.stringify(actor)) return false; await fresh(); return await canManage(); } });
    return { actor, canManage: initialManage, authority, service: createProjectBookingService({ store, now, confirmBooking: async (_actor, source) => {
      try { return await confirmBooking(source); }
      catch (error) { const status = (error as { statusCode?: number }).statusCode; return fail(status === 403 ? "PROJECT_BOOKING_AUTHORITY" : "PROJECT_BOOKING_CALENDAR_REQUIRED", status === 403 ? 403 : 409); }
    } }) };
  }
  function publicService() { return createProjectBookingService({ store: createProjectBookingStore({ root: options.root, encryption: options.encryption, now, authorize: actor => actor === null }), now }); }
  function capture(request: FastifyRequest, service: ProjectBookingService, value: object, envelope: object, authority: () => Promise<void>) { const body = { ok: true, ...envelope, ...value }; responses.set(request, { service, value, json: JSON.stringify(body), authority }); return body; }
  const onSend = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => { const saved = responses.get(request); if (!saved) return payload; responses.delete(request);
    try { const fence = await saved.service.prepareViewFence(saved.value); await saved.authority(); fence.assertCurrent(); return saved.json; }
    catch (error) { const status = error instanceof ProjectBookingError && error.statusCode === 403 ? 403 : 409; reply.code(status).header("content-type", "application/json; charset=utf-8"); reply.removeHeader("content-length"); return JSON.stringify({ ok: false, code: status === 403 ? "PROJECT_BOOKING_AUTHORITY" : "PROJECT_BOOKING_VIEW_CHANGED", error: status === 403 ? "Current access is required." : "This project view changed. Check the same original request again." }); }
  };
  const privateRoute = (mutation: boolean, work: (ctx: NonNullable<Awaited<ReturnType<typeof context>>>, request: FastifyRequest) => Promise<object>) => async (request: FastifyRequest, reply: FastifyReply) => { try { const ctx = await context(request, reply, mutation); if (!ctx) return reply; const value = await work(ctx, request); return capture(request, ctx.service, value, { tenant_id: ctx.actor.tenantId, canManage: ctx.canManage }, ctx.authority); } catch (error) { return failure(error, reply); } };
  app.get(PROJECT_BOOKING_PRIVATE_PATH, {logLevel:"silent",onSend},privateRoute(false,({service,actor},r)=>{empty.parse(r.query);return service.status(actor);}));
  app.get(PROJECT_BOOKING_PRIVATE_PATH + "/summary", { logLevel: "silent", onSend }, privateRoute(false, ({ service, actor }, request) => {
    empty.parse(request.query);
    return service.summary(actor);
  }));
  app.get(PROJECT_BOOKING_PRIVATE_PATH+"/submissions",{logLevel:"silent",onSend},privateRoute(false,({service,actor},r)=>{const q=z.object({offset:z.coerce.number().int().min(0).max(1000).default(0)}).strict().parse(r.query);return service.status(actor,q.offset);}));
  app.get(PROJECT_BOOKING_PRIVATE_PATH+"/submissions/:id",{logLevel:"silent",onSend},privateRoute(false,({service,actor},r)=>{empty.parse(r.query);return service.detail(actor,z.object({id:ProjectOpaque}).strict().parse(r.params).id);}));
  app.post(PROJECT_BOOKING_PRIVATE_PATH+"/draft",{logLevel:"silent",bodyLimit:327680,onSend},privateRoute(true,({service,actor},r)=>{empty.parse(r.query);const b=z.object({expectedVersion:version,form:ProjectFormDefinitionSchema}).strict().parse(r.body);return service.draft(actor,b.expectedVersion,b.form);}));
  app.post(PROJECT_BOOKING_PRIVATE_PATH+"/publish",{logLevel:"silent",bodyLimit:4096,onSend},privateRoute(true,({service,actor},r)=>{empty.parse(r.query);const b=z.object({expectedVersion:version,draftDigest:ProjectDigest}).strict().parse(r.body);return service.publish(actor,b.expectedVersion,b.draftDigest);}));
  app.post(PROJECT_BOOKING_PRIVATE_PATH+"/pause",{logLevel:"silent",bodyLimit:4096,onSend},privateRoute(true,({service,actor},r)=>{empty.parse(r.query);const b=z.object({expectedVersion:version,enabled:z.boolean()}).strict().parse(r.body);return service.pause(actor,b.expectedVersion,b.enabled);}));
  app.post(PROJECT_BOOKING_PRIVATE_PATH+"/submissions/:id/status",{logLevel:"silent",bodyLimit:4096,onSend},privateRoute(true,({service,actor},r)=>{empty.parse(r.query);return service.stage(actor,z.object({id:ProjectOpaque}).strict().parse(r.params).id,r.body);}));
  app.post(PROJECT_BOOKING_PRIVATE_PATH + "/submissions/:id/client", { logLevel: "silent", bodyLimit: 4096, onSend }, privateRoute(true, ({ service, actor }, request) => {
    empty.parse(request.query);
    const { id } = z.object({ id: ProjectOpaque }).strict().parse(request.params);
    return service.linkClient(actor, id, request.body, async (manager, source, company, admit) => {
      const { prisma: db } = await import("../access/prisma-runtime.js");
      if (!db) fail();
      return linkProjectBookingClient(db, manager, source, company, admit);
    });
  }));
  const bookingRates = new Map<string, { start: number; count: number }>();
  const receiptRates = new Map<string, { start: number; count: number }>();
  function limit(request: FastifyRequest, lane: "form" | "submit" | "receipt") {
    const rates = lane === "receipt" ? receiptRates : bookingRates;
    const at = now(), window = lane === "submit" ? 3600000 : 600000, max = lane === "form" ? 300 : 30;
    const retention = lane === "receipt" ? window : 3600000;
    for (const [k, row] of rates) if (row.start + retention <= at) rates.delete(k);
    const key = createHash("sha256").update(JSON.stringify([String(request.ip || "unknown").slice(0, 120), lane])).digest("hex"), row = rates.get(key);
    if (row && row.start + window > at) { if (row.count >= max) fail("PROJECT_BOOKING_RATE_LIMIT", 429); row.count++; } else { if (rates.size >= 10000) fail("PROJECT_BOOKING_RATE_LIMIT", 429); rates.set(key, { start: at, count: 1 }); }
  }
  for(const suffix of ["","/submissions","/receipt"])app.options(PROJECT_BOOKING_PUBLIC_PATH+suffix,{logLevel:"silent"},async(request,reply)=>{headers(reply);try{publicOrigin(request,reply);if(!publicOrigins.includes(String(request.headers.origin)))fail("PROJECT_BOOKING_AUTHORITY",403);return reply.header("access-control-allow-methods","GET, POST, OPTIONS").header("access-control-allow-headers","content-type").code(204).send();}catch(e){return failure(e,reply);}});
  const publicRoute=(mutation:boolean,work:(service:ProjectBookingService,request:FastifyRequest)=>Promise<object>)=>async(request:FastifyRequest,reply:FastifyReply)=>{headers(reply);try{publicOrigin(request,reply,mutation);limit(request,mutation?"submit":"form");const service=publicService(),value=await work(service,request);if("received"in value&&value.received===false)return reply.code(202).send({ok:true,received:false});if("submission"in value)reply.code("replayed"in value&&value.replayed?200:201);return capture(request,service,value,{},async()=>{});}catch(e){return failure(e,reply);}};
  app.get(PROJECT_BOOKING_PUBLIC_PATH,{logLevel:"silent",onSend},publicRoute(false,(s,r)=>{empty.parse(r.query);return s.publicForm();}));
  app.post(PROJECT_BOOKING_PUBLIC_PATH+"/submissions",{logLevel:"silent",bodyLimit:131072,onSend},publicRoute(true,(s,r)=>{empty.parse(r.query);return s.submit(r.body);}));
  app.post(PROJECT_BOOKING_PUBLIC_PATH + "/receipt", {
    logLevel: "silent",
    bodyLimit: 512,
    onRequest: async (request, reply) => {
      headers(reply);
      try { publicOrigin(request, reply, true); }
      catch (error) { return failure(error, reply); }
    },
    errorHandler: (error, _request, reply) => {
      const status = error.statusCode ?? 500;
      const safeError = status >= 400 && status < 500
        ? new ProjectBookingError("PROJECT_BOOKING_INPUT", status) : error;
      return failure(safeError, reply);
    },
    onSend,
  }, async (request, reply) => {
    try {
      limit(request, "receipt");
      empty.parse(request.query);
      const service = publicService(), value = await service.lookupReceipt(request.body);
      return capture(request, service, value, {}, async () => {});
    } catch (error) { return failure(error, reply); }
  });
}
