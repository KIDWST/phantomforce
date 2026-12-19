/** ChicagoShots' owner-operated read-only MCP client. Provider consent and the
 * current PhantomForce DB session are independent, mandatory authorities. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession, loadCurrentGmailMailboxApprover } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant, validBusinessTenant } from "./business-scope.js";
import { createMetricoolPublisherStore, MetricoolPublisherStoreError, type MetricoolPublisherActor, type MetricoolPublisherStoreOptions } from "../connectors/metricool-publisher-store.js";
import { createMetricoolPublisherMcpClient, MetricoolPublisherMcpError } from "../connectors/metricool-publisher-client.js";
import { createMetricoolPublisherService } from "../connectors/metricool-publisher-service.js";
import { PublisherDataError, publisherDraftSchema } from "../connectors/metricool-publisher-data.js";
import { createMetricoolPublisherMedia } from "../connectors/metricool-publisher-media.js";
import { registerMetricoolPublisherMediaRoutes } from "./metricool-publisher-media-routes.js";
import type { PublisherMedia } from "../connectors/metricool-publisher-service.js";

export type MetricoolPublisherRouteOptions = {
  root?: string; encryption?: MetricoolPublisherStoreOptions["encryption"]; now?: () => number;
  client?: ReturnType<typeof createMetricoolPublisherMcpClient>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession) => boolean | Promise<boolean>;
  /** Server-side test seam for the uncached production entitlement facts. */
  loadWriteAccess?: (actor: Readonly<MetricoolPublisherActor>) => Promise<{ isSuperAdmin: boolean; orgCanWrite: boolean }>;
  allowedOrigins?: string[];
  media?: PublisherMedia; mediaRoot?: string; loadCurrentStanding?: typeof loadCurrentGmailMailboxApprover;
  validateSavedCampaign?: (campaignId: string) => boolean | Promise<boolean>;
  resolveCampaignProject?: (campaignId: string) => Promise<{ projectId: string | null; clientContactId: string | null } | null> | { projectId: string | null; clientContactId: string | null } | null;
};
const prefix = "/api/business-workspaces/metricool-publisher", empty = z.object({}).strict(), version = z.number().int().nonnegative().safe();
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), code = z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u);
export function registerMetricoolPublisherRoutes(app: FastifyInstance, options: MetricoolPublisherRouteOptions = {}) {
  const authorize = options.authorize || requireAccessSession, loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  const client = options.client || createMetricoolPublisherMcpClient(), injectedWrite = options.canWrite, injectedFacts = options.loadWriteAccess;
  async function writable(session: AccessSession, actor: MetricoolPublisherActor): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([Promise.resolve().then(async () => {
        if (injectedWrite) return await injectedWrite(session) === true;
        const facts = injectedFacts ? await injectedFacts(actor) : await (async () => {
          const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) throw new Error("Unavailable authority");
          const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: { isSuperAdmin: true } });
          if (!user) throw new Error("Unavailable authority");
          const orgCanWrite = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements(actor.tenantId)).canWrite === true;
          return { isSuperAdmin: user.isSuperAdmin, orgCanWrite };
        })();
        if (!facts || typeof facts.isSuperAdmin !== "boolean" || typeof facts.orgCanWrite !== "boolean") throw new Error("Unavailable authority");
        return getPaywallDecision({ id: "db:" + actor.authSessionId, canManageAccess: facts.isSuperAdmin, subscriptionActive: facts.orgCanWrite }).canWrite;
      }), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new MetricoolPublisherStoreError("METRICOOL_AUTHORITY_UNAVAILABLE", 503)), 3000); })]);
    } catch { throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY_UNAVAILABLE", 503); }
    finally { clearTimeout(timer); }
  }
  const origins = options.allowedOrigins || ["https://app.phantomforce.online"];
  const standing = options.loadCurrentStanding || loadCurrentGmailMailboxApprover;
  const media = options.media || createMetricoolPublisherMedia({ root: options.mediaRoot, encryption: options.encryption, now: options.now, authorize: async (binding, phase) => {
    const actor = binding.actor;
    const admit = async () => {
      if (phase === "issue") { const session = await loadSession(actor.authSessionId), memberships = session?.memberships?.filter(member => member.orgId === actor.tenantId) || []; if (!session || session.userId !== actor.userId || session.authSessionId !== actor.authSessionId || memberships.length !== 1 || !["owner", "admin"].includes(memberships[0]!.role) || !await writable(session, actor)) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); }
      else { const current = await standing(actor.userId, actor.tenantId); if (!current || current.userId !== actor.userId || current.tenantId !== actor.tenantId) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); const facts: AccessSession = { id: "db:" + actor.authSessionId, userId: actor.userId, authSessionId: actor.authSessionId, role: "client", label: "Approved media delivery", canManageAccess: false }; if (!await writable(facts, actor) || !await standing(actor.userId, actor.tenantId)) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); }
      return true;
    };
    const store = createMetricoolPublisherStore({ root: options.root, encryption: options.encryption, now: options.now, authorize: async (_current, operation) => { if (operation !== "media") throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); return admit(); } });
    return store.assertMediaSubmission(actor, binding.authorizationId, binding.network, binding.authorizationDigest);
  } });
  if ("delivery" in media && "prepareViewFence" in media) registerMetricoolPublisherMediaRoutes(app, { media: media as ReturnType<typeof createMetricoolPublisherMedia> });
  const responses = new WeakMap<FastifyRequest, { actor: MetricoolPublisherActor; expectedVersion: number; json: string; mutation: boolean; current: NonNullable<Awaited<ReturnType<typeof context>>> }>();
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean, csrfRequired = mutation) {
    reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff");
    if (csrfRequired && (typeof request.headers.origin !== "string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"] || "").toLowerCase()))) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403);
    const original = authorize(request, reply); if (!original) return null;
    if (!validBusinessTenant(request.headers["x-phantomforce-business"])) throw new MetricoolPublisherStoreError("METRICOOL_INPUT", 400);
    const trusted = structuredClone(original), scoped = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scoped);
    if (tenantId !== "client-chicagoshots" || !trusted.userId || !trusted.authSessionId || trusted.id !== "db:" + trusted.authSessionId) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403);
    // The shared binder pins this legacy selector after validating every carrier.
    // It is transport context, never part of a provider request or stored input.
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    const actor: MetricoolPublisherActor = Object.freeze({ tenantId, userId: trusted.userId, authSessionId: trusted.authSessionId });
    const freshSession = async () => {
      const fresh = await loadSession(actor.authSessionId), members = fresh?.memberships?.filter(member => member.orgId === actor.tenantId) || [];
      if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || members.length !== 1 || !["owner", "admin"].includes(members[0]!.role)) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403);
      return fresh;
    };
    const admit: MetricoolPublisherStoreOptions["authorize"] = async (current, operation) => {
      if (current.tenantId !== actor.tenantId || current.userId !== actor.userId || current.authSessionId !== actor.authSessionId) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403);
      const fresh = await freshSession();
      if (operation !== "read" && operation !== "providerRead") { if (!await writable(fresh, actor)) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); await freshSession(); }
      return true;
    };
    await admit(actor, mutation ? "provider" : "read");
    const store = createMetricoolPublisherStore({ root: options.root, encryption: options.encryption, now: options.now, authorize: admit });
    const canManage = await writable(await freshSession(), actor);
    return { actor, store, assertAuthority: async () => {
      await admit(actor, mutation ? "provider" : "read");
      if (!mutation) { if (await writable(await freshSession(), actor) !== canManage) throw new MetricoolPublisherStoreError("METRICOOL_AUTHORITY", 403); await freshSession(); }
    }, service: createMetricoolPublisherService({ store, client, now: options.now, media }), canManage };
  }
  function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof z.ZodError) return reply.code(400).send({ ok: false, code: "METRICOOL_INPUT", error: "Check the connection request and try again." });
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String((error as { code?: unknown })?.code || ""))) return reply.code(403).send({ ok: false, code: "METRICOOL_AUTHORITY", error: "Current ChicagoShots owner authorization is required." });
    if (error instanceof MetricoolPublisherStoreError || error instanceof MetricoolPublisherMcpError || error instanceof PublisherDataError) {
      const status = error instanceof MetricoolPublisherStoreError || error instanceof PublisherDataError ? error.statusCode : error.code === "METRICOOL_RATE_LIMITED" ? 429 : 503;
      return reply.code(status).send({ ok: false, code: error.code, error: error.message });
    }
    return reply.code(503).send({ ok: false, code: "METRICOOL_UNAVAILABLE", error: "Metricool analytics could not be verified. Saved data was preserved." });
  }
  // Route-level onSend runs after parent/global hooks. Bind the exact issued
  // version and original response, never a newer status observed during send.
  const finalResponse = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const saved = responses.get(request); if (!saved) return payload;
    responses.delete(request);
    try {
      const fence = await saved.current.store.prepareViewFence(saved.actor, saved.expectedVersion);
      await saved.current.assertAuthority();
      fence.assertCurrent();
      return saved.json;
    } catch (error) {
      const denied = error instanceof MetricoolPublisherStoreError && error.code === "METRICOOL_AUTHORITY";
      const conflict = error instanceof MetricoolPublisherStoreError && error.code === "METRICOOL_CONFLICT";
      reply.code(denied ? 403 : conflict ? 409 : 503).header("content-type", "application/json; charset=utf-8");
      reply.removeHeader("content-length");
      return JSON.stringify({ ok: false, code: denied ? "METRICOOL_AUTHORITY" : conflict ? "METRICOOL_CONFLICT" : "METRICOOL_UNAVAILABLE",
        error: denied ? "Current ChicagoShots owner authorization is required." : conflict ? "The Metricool connection changed. Refresh before continuing." : "Current Metricool access could not be verified." });
    }
  };
  const route = (mutation: boolean, handler: (current: NonNullable<Awaited<ReturnType<typeof context>>>, request: FastifyRequest) => Promise<unknown>, start = false, csrfRequired = mutation) => async (request: FastifyRequest, reply: FastifyReply) => {
    try { const current = await context(request, reply, mutation, csrfRequired); if (!current) return reply; empty.parse(request.query);
      const startVersion = start ? version.parse((request.body as { expectedVersion?: unknown })?.expectedVersion) + 1 : undefined;
      const data = await handler(current, request);
      const expectedVersion = startVersion ?? (data as { connection?: { version?: unknown } })?.connection?.version;
      if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new MetricoolPublisherStoreError("METRICOOL_CONFLICT", 409);
      const body = { ok: true, tenant_id: current.actor.tenantId, canManage: current.canManage, ...data as object };
      responses.set(request, { actor: current.actor, expectedVersion, json: JSON.stringify(body), mutation, current });
      return body;
    } catch (error) { return failure(error, reply); }
  };
  app.get(prefix, { logLevel: "silent", onSend: finalResponse }, route(false, ({ service, actor }) => service.status(actor)));
  app.post(prefix + "/start", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.start(actor, body.expectedVersion); }, true));
  app.post(prefix + "/complete", { logLevel: "silent", bodyLimit: 16384, onSend: finalResponse }, route(true, ({ service, actor }, request) => service.complete(actor, z.object({ attemptId: opaque, state: opaque, code }).strict().parse(request.body))));
  for (const action of ["cancel", "disconnect", "accounts"] as const) app.post(prefix + "/" + action, { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service[action](actor, body.expectedVersion); }));
  app.post(prefix + "/select", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version, brandId: z.string().min(1).max(180) }).strict().parse(request.body); return service.select(actor, body.expectedVersion, body.brandId); }));
  app.post(prefix + "/review", { logLevel: "silent", bodyLimit: 131072, onSend: finalResponse }, route(true, async ({ service, actor }, request) => {
    const body = z.object({ expectedVersion: version, draft: publisherDraftSchema, campaign_id: z.string().max(180).refine(value => !value || /^[A-Za-z0-9_.:-]+$/u.test(value)).default("") }).strict().parse(request.body);
    if (body.campaign_id && (!options.validateSavedCampaign || !await options.validateSavedCampaign(body.campaign_id))) throw new PublisherDataError("Choose a current saved ChicagoShots campaign.");
    let projectLink: { projectId: string | null; clientContactId: string | null } = { projectId: null, clientContactId: null };
    if (body.campaign_id && options.resolveCampaignProject) {
      const resolved = await options.resolveCampaignProject(body.campaign_id);
      if (!resolved) throw new PublisherDataError("The saved campaign's project link could not be verified. Refresh Studio before reviewing this post.");
      projectLink = resolved;
    }
    return service.review(actor, body.expectedVersion, body.draft, body.campaign_id, projectLink);
  }));
  app.post(prefix + "/schedule", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => service.schedule(actor, z.object({ expectedVersion: version, reviewId: opaque, digest: z.string().regex(/^[a-f0-9]{64}$/u), requestId: opaque }).strict().parse(request.body))));
  app.post(prefix + "/readback", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(false, ({ service, actor }, request) => { const body = z.object({ expectedVersion: version }).strict().parse(request.body); return service.refreshPublications(actor, body.expectedVersion); }, false, true));
  app.post(prefix + "/drafts/delete", { logLevel: "silent", bodyLimit: 4096, onSend: finalResponse }, route(true, ({ service, actor }, request) => service.deleteDraft(actor, z.object({ draftId: z.string().min(1).max(180), expectedRevision: z.number().int().positive().safe() }).strict().parse(request.body))));
  app.post(prefix + "/drafts", { logLevel: "silent", bodyLimit: 131072, onSend: finalResponse }, route(true, ({ service, actor }, request) => service.saveDraft(actor, z.object({ draftId: z.string().min(1).max(180), expectedRevision: version, draft: z.unknown() }).strict().parse(request.body) as { draftId: string; expectedRevision: number; draft: unknown })));
}
