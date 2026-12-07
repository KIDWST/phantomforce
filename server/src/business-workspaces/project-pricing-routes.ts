/** Current-manager price approvals and source-bound quotes. No checkout route exists. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAccessSession, type AccessSession } from '../access/session.js';
import { getPaywallDecision } from '../access/paywall.js';
import { loadCurrentGmailMailboxSession } from '../connectors/gmail-mailbox-access.js';
import { bindBusinessRequest, selectedBusinessTenant } from './business-scope.js';
import { PROJECT_FORM_ID } from './project-booking-schema.js';
import { createProjectIntelligenceSource, assertPreparedProjectPricingSource, type ProjectIntelligenceSourceView } from './project-intelligence-source.js';
import { createProjectPricingStore, type ProjectPricingStoreOptions } from './project-pricing-storage.js';
import { createProjectPricingService, type ProjectPricingService, type ProjectPricingServiceOptions } from './project-pricing-service.js';
import { PricingDefinitionSchema, PricingDigest, PricingOpaque, PricingSelectionSchema, ProjectPricingError, pricingFail as fail, type PricingActor } from './project-pricing-schema.js';

export const PROJECT_PRICING_PATH = '/api/business-workspaces/project-pricing';
export type ProjectPricingRouteOptions = {
  root?: string;
  projectRoot?: string;
  encryption?: ProjectPricingStoreOptions['encryption'];
  projectEncryption?: ProjectPricingStoreOptions['encryption'];
  now?: () => number;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (actor: PricingActor) => Promise<boolean>;
  allowedOrigins?: string[];
  merchantReadiness?: ProjectPricingServiceOptions['merchantReadiness'];
};

export function registerProjectPricingRoutes(app: FastifyInstance, options: ProjectPricingRouteOptions = {}) {
  const loadSession = options.loadCurrentSession || loadCurrentGmailMailboxSession;
  const authorize = options.authorize || requireAccessSession;
  const now = options.now || Date.now;
  const origins = [...(options.allowedOrigins || ['https://app.phantomforce.online', 'https://admin.phantomforce.online'])];
  const empty = z.object({}).strict();
  const version = z.number().int().nonnegative().safe();
  type Reader = ReturnType<typeof createProjectIntelligenceSource>;
  type Source = { reader: Reader; view: ProjectIntelligenceSourceView };
  type SavedResponse = { service: ProjectPricingService; value: object; json: string; authority: () => Promise<void>; source?: Source };
  const responses = new WeakMap<FastifyRequest, SavedResponse>();

  function headers(reply: FastifyReply) {
    reply.header('cache-control', 'private, no-store').header('pragma', 'no-cache').header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');
  }
  function failure(error: unknown, reply: FastifyReply) {
    headers(reply);
    if (error instanceof z.ZodError) error = new ProjectPricingError('PROJECT_PRICING_INPUT', 400);
    if (error instanceof ProjectPricingError) return reply.code(error.statusCode).send({ ok: false, code: error.code, error: error.message });
    const candidate = error as { code?: unknown; statusCode?: unknown };
    if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE)/u.test(String(candidate?.code || '')) || candidate?.statusCode === 403 || candidate?.statusCode === 401) {
      return reply.code(403).send({ ok: false, code: 'PROJECT_PRICING_AUTHORITY', error: 'Current ChicagoShots manager access is required.' });
    }
    if (candidate?.statusCode === 404) return reply.code(404).send({ ok: false, code: 'PROJECT_PRICING_SOURCE_NOT_FOUND', error: 'This project request is not available.' });
    if (candidate?.statusCode === 409) return reply.code(409).send({ ok: false, code: 'PROJECT_PRICING_SOURCE_CHANGED', error: 'The project source changed. Refresh and review it before quoting.' });
    return reply.code(503).send({ ok: false, code: 'PROJECT_PRICING_UNAVAILABLE', error: 'Pricing could not be verified. No payment was created.' });
  }
  async function writable(userId: string) {
    const work = (async () => {
      const { prisma } = await import('../access/prisma-runtime.js');
      if (!prisma) fail('PROJECT_PRICING_AUTHORITY_UNAVAILABLE');
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } });
      if (!user) fail('PROJECT_PRICING_AUTHORITY', 403);
      const subscription = user.isSuperAdmin ? false : (await (await import('../access/entitlements.js')).getOrgEntitlements('client-chicagoshots')).canWrite === true;
      return getPaywallDecision({ id: 'db:project-pricing-entitlement', canManageAccess: user.isSuperAdmin, subscriptionActive: subscription }).canWrite;
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ProjectPricingError('PROJECT_PRICING_AUTHORITY_UNAVAILABLE')), 3000); })]); }
    finally { clearTimeout(timer); }
  }
  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    headers(reply);
    if (mutation && (typeof request.headers.origin !== 'string' || !origins.includes(request.headers.origin) || request.headers['sec-fetch-site'] === 'cross-site' || !/^application\/json(?:\s*;|$)/u.test(String(request.headers['content-type'] || '').toLowerCase()))) fail('PROJECT_PRICING_AUTHORITY', 403);
    const authorized = authorize(request, reply);
    if (!authorized) return null;
    const session = structuredClone(authorized), scope = bindBusinessRequest(request, session), tenantId = selectedBusinessTenant(scope);
    if (tenantId !== 'client-chicagoshots' || request.headers['x-phantomforce-business'] !== tenantId || !session.userId || !session.authSessionId || session.id !== 'db:' + session.authSessionId) fail('PROJECT_PRICING_AUTHORITY', 403);
    for (const carrier of [request.query, request.body, request.params]) if (carrier && typeof carrier === 'object' && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    const actor: PricingActor = Object.freeze({ tenantId, userId: session.userId, authSessionId: session.authSessionId });
    const fresh = async () => {
      const current = await loadSession(actor.authSessionId), roles = current?.memberships?.filter(member => member.orgId === actor.tenantId) || [];
      if (!current || current.userId !== actor.userId || current.authSessionId !== actor.authSessionId || current.id !== 'db:' + actor.authSessionId || roles.length !== 1 || !['owner', 'admin'].includes(roles[0]!.role)) fail('PROJECT_PRICING_AUTHORITY', 403);
    };
    const canManage = async () => { await fresh(); const allowed = options.canWrite ? await options.canWrite(actor) : await writable(actor.userId); await fresh(); return allowed; };
    const initialManage = await canManage();
    if (mutation && !initialManage) fail('PROJECT_PRICING_AUTHORITY', 403);
    const authority = async () => { await fresh(); if (await canManage() !== initialManage || mutation && !initialManage) fail('PROJECT_PRICING_AUTHORITY', 403); };
    const store = createProjectPricingStore({ root: options.root, encryption: options.encryption, now, authorize: async (target, operation) => {
      if (!target || target.tenantId !== actor.tenantId || target.userId !== actor.userId || target.authSessionId !== actor.authSessionId) return false;
      await fresh(); return operation === 'read' || await canManage();
    } });
    const service = createProjectPricingService({ store, now, assertSource: assertPreparedProjectPricingSource, merchantReadiness: options.merchantReadiness });
    async function source(id: string) {
      const reader = createProjectIntelligenceSource({ root: options.projectRoot, encryption: options.projectEncryption || options.encryption, now, loadCurrentSession: loadSession, authorize: async target => {
        if (target.tenantId !== actor.tenantId || target.userId !== actor.userId || target.authSessionId !== actor.authSessionId) return false;
        await authority(); return true;
      } });
      const view = await reader.read(actor, id);
      await reader.prepareViewFence(view);
      const identity = { formId: PROJECT_FORM_ID, formVersion: view.source.formVersion, formDigest: view.source.formDigest, submissionId: view.source.submissionId, sourceDigest: view.source.contentHash };
      return { reader, view, identity };
    }
    return { actor, canManage: initialManage, authority, service, source };
  }
  const onSend = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const saved = responses.get(request);
    if (!saved) return payload;
    responses.delete(request);
    try {
      const sourceFence = saved.source ? await saved.source.reader.prepareViewFence(saved.source.view) : null;
      const pricingFence = await saved.service.prepareViewFence(saved.value);
      await saved.authority();
      sourceFence?.assertCurrent(); pricingFence.assertCurrent();
      return saved.json;
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode === 403 ? 403 : 409;
      reply.code(status).header('content-type', 'application/json; charset=utf-8').removeHeader('content-length');
      return JSON.stringify({ ok: false, code: status === 403 ? 'PROJECT_PRICING_AUTHORITY' : 'PROJECT_PRICING_VIEW_CHANGED', error: status === 403 ? 'Current ChicagoShots manager access is required.' : 'This pricing view changed. Refresh to check the original saved result.' });
    }
  };
  type Context = NonNullable<Awaited<ReturnType<typeof context>>>;
  const route = (mutation: boolean, work: (context: Context, request: FastifyRequest) => Promise<{ value: object; source?: Source }>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const ctx = await context(request, reply, mutation);
      if (!ctx) return reply;
      const { value, source } = await work(ctx, request), body = { ok: true, tenant_id: ctx.actor.tenantId, canManage: ctx.canManage, ...value };
      responses.set(request, { service: ctx.service, value, json: JSON.stringify(body), authority: ctx.authority, source });
      return body;
    } catch (error) { return failure(error, reply); }
  };
  app.get(PROJECT_PRICING_PATH, { logLevel: 'silent', onSend }, route(false, async (ctx, request) => { empty.parse(request.query); return { value: await ctx.service.status(ctx.actor) }; }));
  app.post(PROJECT_PRICING_PATH + '/draft', { logLevel: 'silent', bodyLimit: 327680, onSend }, route(true, async (ctx, request) => {
    empty.parse(request.query); const input = z.object({ expectedVersion: version, definition: PricingDefinitionSchema }).strict().parse(request.body);
    return { value: await ctx.service.saveDraft(ctx.actor, input) };
  }));
  app.post(PROJECT_PRICING_PATH + '/publish', { logLevel: 'silent', bodyLimit: 4096, onSend }, route(true, async (ctx, request) => {
    empty.parse(request.query); const input = z.object({ expectedVersion: version, draftDigest: PricingDigest, approved: z.literal(true) }).strict().parse(request.body);
    return { value: await ctx.service.publish(ctx.actor, input) };
  }));
  app.post(PROJECT_PRICING_PATH + '/submissions/:id/quote', { logLevel: 'silent', bodyLimit: 16384, onSend }, route(true, async (ctx, request) => {
    empty.parse(request.query); const { id } = z.object({ id: PricingOpaque }).strict().parse(request.params);
    const input = z.object({ expectedRateVersion: z.number().int().positive().safe(), selection: PricingSelectionSchema }).strict().parse(request.body);
    const source = await ctx.source(id);
    return { value: await ctx.service.quote(ctx.actor, { ...input, source: source.identity }, source.view), source };
  }));
  app.get(PROJECT_PRICING_PATH + '/submissions/:id/quotes', { logLevel: 'silent', onSend }, route(false, async (ctx, request) => {
    const { id } = z.object({ id: PricingOpaque }).strict().parse(request.params), query = z.object({ offset: z.coerce.number().int().min(0).max(500).default(0) }).strict().parse(request.query);
    const source = await ctx.source(id);
    return { value: await ctx.service.quotesFor(ctx.actor, source.identity, source.view, query.offset), source };
  }));
}
