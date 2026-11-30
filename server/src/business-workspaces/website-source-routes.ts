/** Workspace website setup and an exact-origin, credential-free browser signal
 * boundary. Public IDs authorize only receipt of explicitly unverified signals. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { bindBusinessRequest, selectedBusinessTenant, validBusinessTenant } from "./business-scope.js";
import { createWebsiteSourceAuthority, WebsiteSourceAccessError, WebsiteSourceActorSchema,
  type WebsiteSourceAuthority, type WebsiteSourceAccessLease } from "./website-source-authority.js";
import { createWebsiteSource, listWebsiteSources, patchWebsiteSource, removeWebsiteSource, rotateWebsiteSourcePublicId,
  getPublicWebsiteInstallation, receiveWebsiteSourceEvent, prepareWebsiteSourceViewFence, WEBSITE_SOURCE_LIMITS,
  type WebsiteSourceStoreOptions } from "./website-source-store.js";
import type { WebsiteSourceInstallation } from "./website-source-schema.js";

// The installed CORS plugin supports per-route disabling at runtime; its v10
// declarations omit the flag. Public installations own their narrower policy.
declare module "fastify" { interface FastifyContextConfig { cors?: boolean } }

const privatePath = "/api/business-workspaces/websites", publicPath = "/api/public/workspace-websites/:workspace/:publicId";
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), privateParams = z.object({ id: z.string().uuid() }).strict();
const publicParams = z.object({ workspace: z.string().refine(value => validBusinessTenant(value) && value !== "occasionally-odd"), publicId: opaque }).strict();
const canonicalAppOrigin = "https://app.phantomforce.online";
type Fence = Awaited<ReturnType<typeof prepareWebsiteSourceViewFence>>;
export type WebsiteSourceRouteOptions = Pick<WebsiteSourceStoreOptions, "root" | "gateRoot" | "intakeRoot" | "now" | "allowLoopbackOrigins"> & {
  authority?: WebsiteSourceAuthority;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  canWrite?: (session: AccessSession, tenantId: string) => boolean | Promise<boolean>;
  allowedOrigins?: string[];
  /** An explicit loopback fixture option; HTTP/browser input cannot set this. */
  publicOrigin?: string;
};
const messages: Record<string, string> = {
  WEBSITE_INPUT: "Check the website setup fields.",
  WEBSITE_AUTHORITY: "Current workspace permission is required for website setup.",
  WEBSITE_ORIGIN: "Use the configured website origin for this request.",
  WEBSITE_NOT_FOUND: "This website installation is unavailable.",
  WEBSITE_CONFLICT: "These website settings changed. Refresh before continuing.",
  WEBSITE_CAPACITY: "This workspace has reached its website source limit. Review saved installations or retry after the receipt window.",
  WEBSITE_CONTACT_UNAVAILABLE: "Create this workspace's hosted contact form before enabling the contact button.",
  WEBSITE_RATE_LIMIT: "Too many website signal requests. Please try again later.",
  WEBSITE_STORAGE: "Website setup is unavailable. Saved data was preserved.",
  WEBSITE_UNAVAILABLE: "Current website setup access could not be verified.",
};
function failure(error: unknown) {
  if (error instanceof z.ZodError) return { status: 400, body: { ok: false, code: "WEBSITE_INPUT", error: messages.WEBSITE_INPUT } };
  const raw = error as { code?: unknown; statusCode?: unknown; retryAfter?: unknown };
  if (["INVALID_BUSINESS_SCOPE", "BUSINESS_SCOPE_MISMATCH", "BUSINESS_MEMBERSHIP_REQUIRED"].includes(String(raw?.code))) {
    return { status: 403, body: { ok: false, code: "WEBSITE_AUTHORITY", error: messages.WEBSITE_AUTHORITY } };
  }
  let code = typeof raw?.code === "string" ? raw.code.replace(/^WEBSITE_SOURCE_/u, "WEBSITE_") : "WEBSITE_STORAGE";
  if (!Object.hasOwn(messages, code)) code = "WEBSITE_STORAGE";
  const status = typeof raw?.statusCode === "number" && [400, 401, 403, 404, 409, 429, 503].includes(raw.statusCode) ? raw.statusCode : 503;
  return { status, body: { ok: false, code, error: messages[code] } };
}
function fail(code: string, statusCode: number): never { throw Object.assign(new Error(messages[code]), { code, statusCode }); }
function checkedPublicOrigin(value: string, allowLoopback: boolean) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || url.origin !== value
    || value !== canonicalAppOrigin && !(allowLoopback && url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw Error("Website public origin is not configured correctly.");
  return value;
}
const attribute = (value: string) => value.replace(/[&<>"']/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const cleanScope = (input: unknown) => { const result = { ...((input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>) }; delete result.tenant_id; return result; };

export function registerWebsiteSourceRoutes(app: FastifyInstance, options: WebsiteSourceRouteOptions = {}) {
  const authority = options.authority || createWebsiteSourceAuthority(), authorize = options.authorize || requireAccessSession;
  const canWrite = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite);
  const managerOrigins = options.allowedOrigins || [canonicalAppOrigin, "https://admin.phantomforce.online"];
  const publicOrigin = checkedPublicOrigin(options.publicOrigin || canonicalAppOrigin, options.allowLoopbackOrigins === true), now = options.now || Date.now;
  const storeBase = { root: options.root, gateRoot: options.gateRoot, intakeRoot: options.intakeRoot, now, allowLoopbackOrigins: options.allowLoopbackOrigins };
  const frames = new WeakMap<FastifyRequest, { fence: Fence; refresh?: () => Promise<void>; assertAuthority?: () => void; canManage?: () => boolean }>();
  function headers(reply: FastifyReply, privateView = false) {
    reply.header("cache-control", privateView ? "private, no-store" : "no-store").header("pragma", "no-cache")
      .header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer");
  }
  function sendFailure(error: unknown, reply: FastifyReply) {
    const result = failure(error); return reply.code(result.status).send(result.body);
  }
  const finalSend = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const frame = frames.get(request); if (!frame) return payload;
    try {
      await frame.refresh?.(); frame.assertAuthority?.();
      frame.fence.assertCurrent(frame.canManage ? { canManage: frame.canManage() } : undefined);
      return payload;
    } catch (error) { const result = failure(error); reply.code(result.status).type("application/json; charset=utf-8"); return JSON.stringify(result.body); }
  };
  function contactUrl(raw: string | null, tenantId: string): string | null {
    if (raw === null) return null;
    const url = new URL(raw);
    if (url.origin !== canonicalAppOrigin || url.pathname !== "/app/intake.html" || url.hash || url.username || url.password
      || url.searchParams.get("workspace") !== tenantId || url.searchParams.getAll("workspace").length !== 1
      || !opaque.safeParse(url.searchParams.get("form")).success || url.searchParams.getAll("form").length !== 1
      || [...url.searchParams.keys()].some(key => !["workspace", "form"].includes(key))) fail("WEBSITE_STORAGE", 503);
    // Production always uses the canonical application. Isolated browser tests
    // may serve that same owned hosted form on their explicit loopback origin.
    return publicOrigin + url.pathname + url.search;
  }
  function installation(row: WebsiteSourceInstallation, tenantId: string, manages: boolean) {
    const safe = { id: row.id, version: row.version, label: row.label, origin: row.origin, enabled: row.enabled, state: row.state,
      currentPublicLastReceivedAt: row.currentPublicLastReceivedAt, lastReceivedAt: row.lastReceivedAt, createdAt: row.createdAt, updatedAt: row.updatedAt, coverage: row.coverage };
    if (!manages) return { ...safe, contact: { enabled: row.contact.enabled, available: row.contact.available, state: row.contact.state } };
    const url = row.contact.available ? contactUrl(row.contact.url, tenantId) : null;
    const scriptUrl = `${publicOrigin}/api/public/workspace-websites/${encodeURIComponent(tenantId)}/${row.publicId}/install.js`;
    return { ...safe, installationId: row.installationId, publicId: row.publicId, contact: { ...row.contact, url }, install: {
      scriptUrl,
      snippet: `<script src="${attribute(scriptUrl)}" crossorigin="anonymous" referrerpolicy="no-referrer" defer></script>`,
      contactSnippet: url ? `<a href="${attribute(url)}" data-phantomforce-contact="${row.publicId}" target="_blank" rel="noopener noreferrer">Contact this team</a>` : null,
    } };
  }
  async function context(request: FastifyRequest, reply: FastifyReply, action: "read" | "manage") {
    headers(reply, true);
    if (action === "manage" && (typeof request.headers.origin !== "string" || !managerOrigins.includes(request.headers.origin)
      || request.headers["sec-fetch-site"] === "cross-site" || !/^application\/json(?:\s*;|$)/iu.test(String(request.headers["content-type"] || "")))) fail("WEBSITE_AUTHORITY", 403);
    const original = authorize(request, reply); if (!original) return null;
    if (!validBusinessTenant(request.headers["x-phantomforce-business"])) fail("WEBSITE_INPUT", 400);
    const trusted = structuredClone(original), scoped = bindBusinessRequest(request, trusted), tenantId = selectedBusinessTenant(scoped);
    const parsedActor = WebsiteSourceActorSchema.safeParse({ tenantId, userId: trusted.userId, authSessionId: trusted.authSessionId });
    if (!parsedActor.success) throw new WebsiteSourceAccessError();
    const actor = parsedActor.data;
    if (trusted.id !== "db:" + actor.authSessionId) throw new WebsiteSourceAccessError();
    let manages = false, lease: WebsiteSourceAccessLease | null = null, latestAction: "read" | "manage" = action;
    async function permission(next: "read" | "manage"): Promise<true> {
      const paid = await canWrite({ ...trusted, businessTenantId: tenantId, orgId: tenantId }, tenantId);
      lease = await authority.requireCurrent(actor, next); latestAction = next;
      manages = lease.canManage && paid === true;
      if (next === "manage" && !manages) throw new WebsiteSourceAccessError();
      authority.assertCurrent(lease, actor, next); return true;
    }
    function assertCurrent() { if (!lease) throw new WebsiteSourceAccessError(); authority.assertCurrent(lease, actor, latestAction); }
    await permission(action);
    return { tenantId, permission, assertCurrent, manages: () => manages, store: { ...storeBase, actorId: actor.userId, authorize: permission } };
  }
  async function privateFrame(request: FastifyRequest, ctx: NonNullable<Awaited<ReturnType<typeof context>>>, value: object, action: "read" | "manage") {
    const fence = await prepareWebsiteSourceViewFence(value), captured = ctx.manages();
    frames.set(request, { fence, async refresh() { await ctx.permission(action); if (captured !== ctx.manages()) throw new WebsiteSourceAccessError(); }, assertAuthority: ctx.assertCurrent, canManage: ctx.manages });
  }
  const privateOptions = { logLevel: "silent" as const, onSend: finalSend, bodyLimit: 8192 };
  app.get(privatePath, privateOptions, async (request, reply) => {
    try {
      const ctx = await context(request, reply, "read"); if (!ctx) return reply;
      z.object({}).strict().parse(cleanScope(request.query));
      const value = await listWebsiteSources(ctx.tenantId, ctx.store); await privateFrame(request, ctx, value, "read");
      return { ok: true, tenant_id: ctx.tenantId, canManage: ctx.manages(), revision: value.revision,
        installations: value.installations.map(row => installation(row, ctx.tenantId, ctx.manages())), limits: WEBSITE_SOURCE_LIMITS, capacity: value.capacity };
    } catch (error) { return sendFailure(error, reply); }
  });
  app.post(privatePath, privateOptions, async (request, reply) => {
    try {
      const ctx = await context(request, reply, "manage"); if (!ctx) return reply;
      z.object({}).strict().parse(cleanScope(request.query));
      const value = await createWebsiteSource(ctx.tenantId, cleanScope(request.body), ctx.store); await privateFrame(request, ctx, value, "manage");
      return reply.code(value.created ? 201 : 200).send({ ok: true, tenant_id: ctx.tenantId, canManage: true, created: value.created, installation: installation(value.installation, ctx.tenantId, true) });
    } catch (error) { return sendFailure(error, reply); }
  });
  for (const action of ["patch", "rotate", "remove"] as const) {
    const handler = async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const ctx = await context(request, reply, "manage"); if (!ctx) return reply;
        const { id } = privateParams.parse(request.params); z.object({}).strict().parse(cleanScope(request.query));
        if (action === "remove") {
          const value = await removeWebsiteSource(ctx.tenantId, id, cleanScope(request.body), ctx.store); await privateFrame(request, ctx, value, "manage");
          return { ok: true, tenant_id: ctx.tenantId, canManage: true, ...value };
        }
        const value = action === "patch" ? await patchWebsiteSource(ctx.tenantId, id, cleanScope(request.body), ctx.store)
          : await rotateWebsiteSourcePublicId(ctx.tenantId, id, cleanScope(request.body), ctx.store);
        await privateFrame(request, ctx, value, "manage");
        return { ok: true, tenant_id: ctx.tenantId, canManage: true, installation: installation(value, ctx.tenantId, true) };
      } catch (error) { return sendFailure(error, reply); }
    };
    if (action === "patch") app.patch(privatePath + "/:id", privateOptions, handler);
    else if (action === "rotate") app.post(privatePath + "/:id/rotate", privateOptions, handler);
    else app.delete(privatePath + "/:id", privateOptions, handler);
  }

  const rates = new Map<string, { at: number; count: number }>(); let rateClock = 0, sweptAt = 0;
  function rate(key: string, maximum: number, window = 600_000) {
    const at = now(); if (!Number.isSafeInteger(at) || at <= 0 || at < rateClock) fail("WEBSITE_STORAGE", 503); rateClock = at;
    if (at - sweptAt >= 60_000 || rates.size >= 10_000) { for (const [id, value] of rates) if (value.at <= at - window) rates.delete(id); sweptAt = at; }
    const value = rates.get(key);
    if ((value?.count || 0) >= maximum || !value && rates.size >= 10_000) throw Object.assign(new Error(messages.WEBSITE_RATE_LIMIT), { code: "WEBSITE_RATE_LIMIT", statusCode: 429, retryAfter: Math.max(1, Math.ceil(((value?.at || at) + window - at) / 1000)) });
    rates.set(key, { at: value?.at || at, count: (value?.count || 0) + 1 });
  }
  function publicContext(request: FastifyRequest, reply: FastifyReply) {
    headers(reply); z.object({}).strict().parse(request.query);
    const fields = publicParams.parse(request.params), origin = request.headers.origin;
    if (typeof origin !== "string" || !origin || origin.length > 2048 || origin === "null") fail("WEBSITE_ORIGIN", 403);
    try { if (new URL(origin).origin !== origin) fail("WEBSITE_ORIGIN", 403); } catch { fail("WEBSITE_ORIGIN", 403); }
    const peer = createHash("sha256").update(String(request.ip || "unknown").slice(0, 120)).digest("hex");
    rate("peer:" + peer, 3000);
    return { ...fields, origin, store: { ...storeBase, origin } };
  }
  function corsHeaders(reply: FastifyReply, origin: string) {
    reply.header("access-control-allow-origin", origin).header("vary", "Origin");
    reply.removeHeader("access-control-allow-credentials");
  }
  const publicOptions = { logLevel: "silent" as const, config: { cors: false }, onSend: finalSend, bodyLimit: 1024 };
  for (const [suffix, method] of [["/install.js", "GET"], ["/events", "POST"]] as const) {
    app.options(publicPath + suffix, publicOptions, async (request, reply) => {
      try {
        const ctx = publicContext(request, reply);
        if (request.headers["access-control-request-method"] !== method) fail("WEBSITE_ORIGIN", 403);
        const allowedHeaders = String(request.headers["access-control-request-headers"] || "").toLowerCase().split(",").map(value => value.trim()).filter(Boolean);
        if (allowedHeaders.some(value => value !== "content-type")) fail("WEBSITE_ORIGIN", 403);
        const value = await getPublicWebsiteInstallation(ctx.workspace, ctx.publicId, ctx.store);
        frames.set(request, { fence: await prepareWebsiteSourceViewFence(value) }); corsHeaders(reply, ctx.origin);
        reply.header("access-control-allow-methods", method + ", OPTIONS").header("access-control-allow-headers", "Content-Type").header("access-control-max-age", "0");
        return reply.code(204).send();
      } catch (error) { return sendFailure(error, reply); }
    });
  }
  app.get(publicPath + "/install.js", publicOptions, async (request, reply) => {
    try {
      const ctx = publicContext(request, reply), value = await getPublicWebsiteInstallation(ctx.workspace, ctx.publicId, ctx.store);
      const loader = readFileSync(new URL("../../../app/js/website-source-public.js", import.meta.url), "utf8");
      if (loader.length > 32_768) fail("WEBSITE_STORAGE", 503);
      const configuration = { siteOrigin: value.origin, publicId: value.publicId,
        collectorUrl: `${publicOrigin}/api/public/workspace-websites/${encodeURIComponent(ctx.workspace)}/${ctx.publicId}/events`,
        contactUrl: value.contact.available ? contactUrl(value.contact.url, ctx.workspace) : null };
      const encoded = JSON.stringify(configuration).replace(/</gu, "\\u003c").replace(/\u2028/gu, "\\u2028").replace(/\u2029/gu, "\\u2029");
      frames.set(request, { fence: await prepareWebsiteSourceViewFence(value) }); corsHeaders(reply, ctx.origin);
      return reply.type("application/javascript; charset=utf-8").send(loader + "\n(" + encoded + ");\n");
    } catch (error) { return sendFailure(error, reply); }
  });
  app.post(publicPath + "/events", publicOptions, async (request, reply) => {
    try {
      const ctx = publicContext(request, reply);
      if (!/^application\/json(?:\s*;|$)/iu.test(String(request.headers["content-type"] || ""))) fail("WEBSITE_INPUT", 400);
      rate("source:" + ctx.workspace + ":" + ctx.publicId, 10_000);
      const value = await receiveWebsiteSourceEvent(ctx.workspace, ctx.publicId, request.body, ctx.store);
      frames.set(request, { fence: await prepareWebsiteSourceViewFence(value) }); corsHeaders(reply, ctx.origin);
      return reply.code(value.duplicate ? 200 : 201).send({ ok: true, ...value });
    } catch (error) {
      const retry = (error as { retryAfter?: unknown })?.retryAfter;
      if (typeof retry === "number" && Number.isSafeInteger(retry) && retry > 0) reply.header("retry-after", String(retry));
      return sendFailure(error, reply);
    }
  });
}
