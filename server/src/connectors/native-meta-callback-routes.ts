/** Anonymous provider callbacks have cryptographic app authority, never browser
 * tenant selectors. Core accepts durably before HTTP acknowledgment. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { NATIVE_META_LIMITS, type NativeFacebookPagesService } from "./native-meta-contracts.js";
import { NATIVE_META_SIGNED_REQUEST_MAX_BYTES } from "./native-meta-callback-proof.js";

export const NATIVE_META_CALLBACK_PREFIX = "/api/native-meta/callbacks";
export const NATIVE_META_DELETION_STATUS_PREFIX = "/api/native-meta/deletion-status";
export type NativeMetaCallbackRouteOptions = { service: () => NativeFacebookPagesService | null | Promise<NativeFacebookPagesService | null>;
  publicOrigin: "https://app.phantomforce.online" | "https://admin.phantomforce.online" };
const appIdSchema = z.string().regex(/^[1-9][0-9]{0,79}$/u), codeSchema = z.string().regex(/^[A-Za-z0-9]{43}$/u), noQuery = z.object({}).strict();
const webhookReceipt = z.object({ accepted: z.literal(true), duplicate: z.boolean(), acceptedUpdates: z.number().int().min(0).max(NATIVE_META_LIMITS.webhookUpdates),
  ignoredUpdates: z.number().int().min(0).max(NATIVE_META_LIMITS.webhookUpdates), coverageGap: z.boolean() }).strict();
const deletionState = z.enum(["processing", "complete", "repair_required"]), deletionReceipt = z.object({ accepted: z.literal(true), confirmationCode: codeSchema,
  statusUrl: z.string().max(2048), state: deletionState, privacyComplete: z.boolean() }).strict(), statusSchema = z.object({ state: deletionState,
  message: z.string().min(1).max(2000).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)), updatedAt: z.string().datetime() }).strict();
const escapeHtml = (value: string) => value.replace(/[&<>"']/gu, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
function unavailable(statusCode = 503, code = "META_UNAVAILABLE"): never { throw Object.assign(new Error("The Meta callback could not be completed. Retry later."), { statusCode, code }); }
function verifiedReceipt<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.output<T> { const checked = schema.safeParse(raw); if (!checked.success) unavailable(); return checked.data; }
export function registerNativeMetaCallbackRoutes(app: FastifyInstance, options: NativeMetaCallbackRouteOptions) {
  const service = options.service, origin = options.publicOrigin;
  if (typeof service !== "function" || !["https://app.phantomforce.online", "https://admin.phantomforce.online"].includes(origin)) throw new Error("Invalid native Meta callback configuration.");
  // A plugin-local parser retains original bytes without changing normal API,
  // OAuth or Google JSON parsing. Limits apply before signature verification.
  app.register(async callbacks => {
    callbacks.removeContentTypeParser("application/json");
    callbacks.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    if (callbacks.hasContentTypeParser("application/x-www-form-urlencoded")) callbacks.removeContentTypeParser("application/x-www-form-urlencoded");
    callbacks.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    let active = 0; const held = new WeakSet<FastifyRequest>(), processing = new WeakSet<FastifyRequest>(), aborted = new WeakSet<FastifyRequest>();
    const release = (request: FastifyRequest) => { if (held.delete(request)) active--; };
    callbacks.addHook("onRequest", async (request, reply) => {
      reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer");
      if (active >= 8) return reply.code(503).send({ ok: false, code: "META_BUSY", error: "Meta callbacks are busy. Retry later." });
      active++; held.add(request);
    });
    callbacks.addHook("onResponse", async request => { release(request); });
    callbacks.addHook("onRequestAbort", async request => { aborted.add(request); if (!processing.has(request)) release(request); });
    const handler = (work: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
      processing.add(request); try { if (aborted.has(request) || request.raw.aborted) return reply.code(503).send({ ok: false, code: "META_CANCELLED" }); return await work(request, reply); }
      finally { processing.delete(request); release(request); }
    };
    function failure(error: unknown, reply: FastifyReply) {
      const value = error as { code?: string; statusCode?: number }, badInput = error instanceof z.ZodError,
        code = badInput ? "META_INPUT" : typeof value?.code === "string" && /^META_[A-Z_]+$/u.test(value.code) ? value.code : "META_UNAVAILABLE",
        status = badInput ? 400 : [400, 401, 403, 404, 409, 413, 429, 503].includes(value?.statusCode || 0) ? value.statusCode! : 503;
      return reply.code(status).send({ ok: false, code, error: status === 404 ? "This Meta callback or request is unavailable." : status === 400 || status === 401 || status === 403 ? "The Meta callback could not be verified." : "The Meta callback was not acknowledged. Retry later." });
    }
    async function selected(request: FastifyRequest) {
      const params = z.object({ appId: appIdSchema }).strict().parse(request.params), current = await service();
      if (!current) unavailable(); const appId = current.applicationId(); if (!appIdSchema.safeParse(appId).success || appId !== params.appId) unavailable(404, "META_NOT_FOUND"); return current;
    }
    const contentType = (request: FastifyRequest) => String(request.headers["content-type"] || "").split(";", 1)[0]!.trim().toLowerCase();
    function signedRequest(request: FastifyRequest) {
      noQuery.parse(request.query || {});
      if (contentType(request) !== "application/x-www-form-urlencoded" || !Buffer.isBuffer(request.body)) unavailable(400, "META_INPUT");
      let text: string; try { text = new TextDecoder("utf-8", { fatal: true }).decode(request.body); } catch { return unavailable(400, "META_INPUT"); }
      const params = new URLSearchParams(text), values = params.getAll("signed_request");
      if (values.length !== 1 || !values[0] || Buffer.byteLength(values[0]) > NATIVE_META_SIGNED_REQUEST_MAX_BYTES || [...params].length > 16) unavailable(400, "META_INPUT");
      return { signedRequest: values[0] };
    }
    callbacks.get(NATIVE_META_CALLBACK_PREFIX + "/:appId/webhook", { logLevel: "silent" }, handler(async (request, reply) => {
      try { const query = z.object({ "hub.mode": z.literal("subscribe"), "hub.challenge": z.string().regex(/^[0-9]{1,80}$/u), "hub.verify_token": z.string().min(1).max(4096) }).strict().parse(request.query), current = await selected(request),
        input = { mode: query["hub.mode"], challenge: query["hub.challenge"], verifyToken: query["hub.verify_token"] }, challenge = await current.verifyWebhookChallenge(input);
        if (challenge !== input.challenge) unavailable(); return reply.type("text/plain; charset=utf-8").code(200).send(challenge);
      } catch (error) { return failure(error, reply); }
    }));
    callbacks.post(NATIVE_META_CALLBACK_PREFIX + "/:appId/webhook", { logLevel: "silent", bodyLimit: NATIVE_META_LIMITS.rawWebhookBytes }, handler(async (request, reply) => {
      try { noQuery.parse(request.query || {}); if (contentType(request) !== "application/json" || !Buffer.isBuffer(request.body) || typeof request.headers["x-hub-signature-256"] !== "string") unavailable(400, "META_INPUT");
        const current = await selected(request), result = verifiedReceipt(webhookReceipt, await current.acceptWebhook({ rawBody: Buffer.from(request.body), signature: request.headers["x-hub-signature-256"] }));
        if (result.acceptedUpdates + result.ignoredUpdates > NATIVE_META_LIMITS.webhookUpdates) unavailable(); return reply.code(200).type("text/plain; charset=utf-8").send("EVENT_RECEIVED");
      } catch (error) { return failure(error, reply); }
    }));
    callbacks.post(NATIVE_META_CALLBACK_PREFIX + "/:appId/deauthorization", { logLevel: "silent", bodyLimit: NATIVE_META_SIGNED_REQUEST_MAX_BYTES * 3 + 1024 }, handler(async (request, reply) => {
      try { const input = signedRequest(request), current = await selected(request); verifiedReceipt(z.object({ accepted: z.literal(true), privacyComplete: z.boolean() }).strict(), await current.acceptDeauthorization(input));
        return reply.code(200).send({ accepted: true });
      } catch (error) { return failure(error, reply); }
    }));
    callbacks.post(NATIVE_META_CALLBACK_PREFIX + "/:appId/data-deletion", { logLevel: "silent", bodyLimit: NATIVE_META_SIGNED_REQUEST_MAX_BYTES * 3 + 1024 }, handler(async (request, reply) => {
      try { const input = signedRequest(request), current = await selected(request), result = verifiedReceipt(deletionReceipt, await current.acceptDataDeletion(input));
        if (result.statusUrl !== origin + NATIVE_META_DELETION_STATUS_PREFIX + "/" + result.confirmationCode || result.state === "complete" !== result.privacyComplete) unavailable();
        return reply.code(200).send({ url: result.statusUrl, confirmation_code: result.confirmationCode });
      } catch (error) { return failure(error, reply); }
    }));
    callbacks.get(NATIVE_META_DELETION_STATUS_PREFIX + "/:confirmationCode", { logLevel: "silent" }, handler(async (request, reply) => {
      try { noQuery.parse(request.query || {}); const { confirmationCode } = z.object({ confirmationCode: codeSchema }).strict().parse(request.params), current = await service(); if (!current) unavailable();
        const status = verifiedReceipt(statusSchema, await current.deletionStatus(confirmationCode));
        if (String(request.headers.accept || "").split(",").some(value => value.split(";", 1)[0]!.trim().toLowerCase() === "application/json")) return reply.send(status);
        reply.header("content-security-policy", "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        const label = status.state === "complete" ? "Completed" : status.state === "processing" ? "Processing" : "Review required";
        return reply.type("text/html; charset=utf-8").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Data deletion request</title><body><main><h1>Data deletion request</h1><h2>${label}</h2><p>${escapeHtml(status.message)}</p><p>Last updated: ${escapeHtml(status.updatedAt)}</p></main></body></html>`);
      } catch (error) { return failure(error, reply); }
    }));
  });
}
