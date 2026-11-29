import type { FastifyInstance } from "fastify";
import { businessError } from "./business-scope.js";
import { ChicagoShotsFeedbackInput, createChicagoShotsFeedback } from "./chicagoshots-feedback-store.js";

export const CHICAGOSHOTS_FEEDBACK_PATH = "/api/public/chicagoshots/feedback";
type Options = { file?: string; now?: () => number; capacity?: number; maxNewPerHour?: number; maxAttemptsPerTenMinutes?: number; maxPeers?: number };
type Rate = { at: number; count: number };
export function registerChicagoShotsFeedbackRoutes(app: FastifyInstance, options: Options = {}) {
  const attempts = new Map<string, Rate>(), submissions = new Map<string, Rate>(), now = options.now || Date.now;
  const bounded = (value: unknown, fallback: number, maximum: number) => {
    const parsed = Number(value); return Number.isFinite(parsed) && parsed > 0 ? Math.max(1, Math.min(maximum, Math.floor(parsed))) : fallback;
  };
  const maxNew = bounded(options.maxNewPerHour ?? process.env.PHANTOMFORCE_FEEDBACK_MAX_NEW_PER_HOUR, 30, 1000);
  const maxAttempts = bounded(options.maxAttemptsPerTenMinutes ?? process.env.PHANTOMFORCE_FEEDBACK_MAX_ATTEMPTS_PER_TEN_MINUTES, 120, 10000);
  const maxPeers = bounded(options.maxPeers, 10000, 10000);
  function limit(rates: Map<string, Rate>, key: string, maximum: number, window: number) {
    const timestamp = now();
    for (const [ip, rate] of rates) if (rate.at <= timestamp - window) rates.delete(ip);
    const rate = rates.get(key);
    if ((rate?.count || 0) >= maximum || (!rate && rates.size >= maxPeers)) {
      throw Object.assign(businessError("FEEDBACK_RATE_LIMIT", "Too many feedback attempts. Please try later or use the email option.", 429),
        { retryAfter: Math.max(1, Math.ceil(((rate?.at || timestamp) + window - timestamp) / 1000)) });
    }
    rates.set(key, { at: rate?.at || timestamp, count: (rate?.count || 0) + 1 });
  }
  app.post(CHICAGOSHOTS_FEEDBACK_PATH, { bodyLimit: 16384 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!["https://chicagoshots.com", "https://www.chicagoshots.com"].includes(String(request.headers.origin || ""))) {
      return reply.code(403).send({ ok: false, error: "Please submit feedback from ChicagoShots' website." });
    }
    try {
      // This is an observed-peer budget. The current gateway may aggregate
      // visitors behind one peer; untrusted client forwarding headers are never used.
      const key = String(request.ip || "unknown").slice(0, 120); limit(attempts, key, maxAttempts, 600000);
      const parsed = ChicagoShotsFeedbackInput.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ ok: false, error: "Please check your name, feedback, and quote preference." });
      if (parsed.data.website) return reply.code(202).send({ ok: true, received: true, quotePublished: false });
      const elapsed = now() - parsed.data.startedAt;
      if (elapsed < 1500 || elapsed > 86400000) return reply.code(400).send({ ok: false, error: "Please reopen the feedback form and try again." });
      const result = await createChicagoShotsFeedback(parsed.data, { ...options, now, beforeCreate: () => limit(submissions, key, maxNew, 3600000) });
      return reply.code(result.created ? 201 : 200).send({ ok: true, received: true, feedbackId: result.feedback.id, quotePublished: false });
    } catch (error) {
      const detail = error as { statusCode?: number; code?: string; message?: string; retryAfter?: number };
      if (detail.retryAfter) reply.header("retry-after", String(detail.retryAfter));
      const status = detail.statusCode && detail.statusCode >= 400 && detail.statusCode <= 599 ? detail.statusCode : 503;
      return reply.code(status).send({ ok: false, error: status === 409 || status === 429 ? detail.message : "Your feedback could not be saved. Your details are still here; try again or use the email option.", code: detail.code || "FEEDBACK_UNAVAILABLE" });
    }
  });
}
