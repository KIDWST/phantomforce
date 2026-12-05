/** Anonymous possession-based delivery, not a session/tenant-selector bypass.
 * The publisher supplies URLs only to Metricool after an explicit confirmation. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { METRICOOL_PUBLISHER_MEDIA_PREFIX, type MetricoolPublisherMedia, type MetricoolPublisherMediaDelivery } from "../connectors/metricool-publisher-media.js";

export function registerMetricoolPublisherMediaRoutes(app: FastifyInstance, options: { media: MetricoolPublisherMedia }) {
  const pending = new WeakMap<FastifyRequest, { view: MetricoolPublisherMediaDelivery; body: Buffer | null }>();
  const unavailable = JSON.stringify({ ok: false, error: "Media unavailable." });
  const privacy = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "private, no-store, max-age=0").header("pragma", "no-cache").header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox");
  };
  app.route({
    method: ["GET", "HEAD"], url: METRICOOL_PUBLISHER_MEDIA_PREFIX + "/:capabilityId/:token/:filename", logLevel: "silent", onRequest: privacy,
    async onSend(request, reply, payload) {
      const captured = pending.get(request); if (!captured) return payload;
      pending.delete(request);
      try { const fence = await options.media.prepareViewFence(captured.view); fence.assertCurrent(); return captured.body; }
      catch {
        for (const name of ["content-length", "content-range", "content-disposition", "etag", "accept-ranges"]) reply.removeHeader(name);
        reply.code(404).header("content-type", "application/json; charset=utf-8");
        return request.method === "HEAD" ? null : unavailable;
      }
    },
    async handler(request, reply) {
      try {
        if (Object.keys(request.query as object).length) throw new Error("Query parameters are not media authority.");
        const { capabilityId, token, filename } = request.params as { capabilityId: string; token: string; filename: string };
        const view = await options.media.delivery(capabilityId, token, filename), etag = '"' + view.sha256 + '"';
        let first = 0, last = view.sizeBytes - 1, partial = false;
        const range = request.headers.range;
        if (range !== undefined && (request.headers["if-range"] === undefined || request.headers["if-range"] === etag)) {
          const match = typeof range === "string" && range.length <= 128 ? /^bytes=(\d{0,12})-(\d{0,12})$/u.exec(range) : null;
          let valid = Boolean(match && (match[1] || match[2]));
          if (match && valid) {
            if (!match[1]) { const suffix = Number(match[2]); valid = suffix > 0; first = Math.max(0, view.sizeBytes - suffix); }
            else { first = Number(match[1]); if (match[2]) last = Math.min(last, Number(match[2])); }
            valid = valid && Number.isSafeInteger(first) && Number.isSafeInteger(last) && first <= last && first < view.sizeBytes;
          }
          if (!valid) {
            pending.set(request, { view, body: null });
            return reply.code(416).header("content-range", "bytes */" + view.sizeBytes).header("content-length", 0).send();
          }
          partial = true;
        }
        const body = request.method === "HEAD" ? null : view.body.subarray(first, last + 1);
        pending.set(request, { view, body });
        reply.header("content-type", view.mimeType).header("content-length", last - first + 1).header("accept-ranges", "bytes")
          .header("content-disposition", `inline; filename="${view.filename}"`).header("etag", etag);
        if (partial) reply.code(206).header("content-range", `bytes ${first}-${last}/${view.sizeBytes}`);
        return reply.send(body);
      } catch {
        reply.code(404).header("content-type", "application/json; charset=utf-8");
        return request.method === "HEAD" ? reply.send() : reply.send(unavailable);
      }
    },
  });
  // Fastify's default routeNotFound logger interpolates raw.url into its msg,
  // bypassing request serializers. Malformed delivery paths/methods must match
  // a silent route too. Global onRequest/preHandler/paywall hooks still run.
  const missing = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.code(404).header("content-type", "application/json; charset=utf-8");
    return request.method === "HEAD" ? reply.send() : reply.send(unavailable);
  };
  app.all(METRICOOL_PUBLISHER_MEDIA_PREFIX, { logLevel: "silent", onRequest: privacy }, missing);
  app.all(METRICOOL_PUBLISHER_MEDIA_PREFIX + "/*", { logLevel: "silent", onRequest: privacy }, missing);
}
