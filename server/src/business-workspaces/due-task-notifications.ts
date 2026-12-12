/** ChicagoShots manager opt-in and server-side daily notification delivery. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { loadCurrentGmailMailboxApprover, loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest } from "./business-scope.js";
import {
  createDueTaskPushStorage, DueTaskPushError, dueTaskPushEndpoint, dueTaskPushFingerprint, dueTaskPushSubscription,
  dueTaskPushUnavailable, type DueTaskPushStorageOptions, type DueTaskPushSubscription,
} from "./due-task-push-storage.js";

const tenantId = "client-chicagoshots";
const timezone = "America/Chicago";
const scheduleTime = "08:00";
const notificationRoute = "/app/index.html#page/business-calendar";
const baseUrl = "https://app.phantomforce.online";
const origins = [baseUrl, "https://admin.phantomforce.online"];
const retryDelay = 10 * 60_000;
const pollInterval = 2 * 60_000;
const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const DUE_TASK_NOTIFICATION_PATH = "/api/business-workspaces/project-calendar/due-tasks/notifications";

type VapidKeys = { publicKey: string; privateKey: string };
type PushPayload = { title: string; body: string; url: string; tag: string };
type SendPush = (subscription: DueTaskPushSubscription, payload: PushPayload, keys: VapidKeys, topic: string) => Promise<void>;

export type DueTaskNotificationOptions = DueTaskPushStorageOptions & {
  readDueCount: (userId: string, at: Date) => Promise<number | null>;
  authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined;
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  authorizeStanding?: (userId: string) => Promise<boolean>;
  allowedOrigins?: string[];
  sendPush?: SendPush;
  startScheduler?: boolean;
};

const missingAuthority = () => new DueTaskPushError(403, "DUE_TASK_PUSH_AUTHORITY", "A current ChicagoShots manager session is required.");
const good = { ok: true, tenant_id: tenantId, canManage: true } as const;

function localTime(at: Date) {
  const fields = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]));
  return {
    day: fields.year + "-" + fields.month + "-" + fields.day,
    minutes: Number(fields.hour) * 60 + Number(fields.minute),
  };
}

function hasManagerMembership(session: AccessSession | undefined, userId: string, sessionId: string) {
  const matching = session?.memberships?.filter(membership => membership.orgId === tenantId);
  return session?.id === "db:" + sessionId && session.userId === userId && session.authSessionId === sessionId
    && matching?.length === 1 && (matching[0].role === "owner" || matching[0].role === "admin");
}

const deliverPush: SendPush = async (subscription, payload, keys, topic) => {
  // The library performs a direct HTTPS POST and doesn't follow redirects.
  const endpoint = dueTaskPushEndpoint.parse(subscription.endpoint);
  const { sendNotification } = await import("web-push");
  await sendNotification({ endpoint, keys: subscription.keys }, JSON.stringify(payload), {
    vapidDetails: { subject: baseUrl + "/", ...keys }, TTL: 2 * 60 * 60, timeout: 8000, urgency: "normal", topic,
  });
};

export function registerDueTaskNotificationRoutes(app: FastifyInstance, options: DueTaskNotificationOptions) {
  const storage = createDueTaskPushStorage(options);
  const authorize = options.authorize ?? requireAccessSession;
  const load = options.loadCurrentSession ?? loadCurrentGmailMailboxSession;
  const standing = options.authorizeStanding ?? (async (userId: string) => Boolean(await loadCurrentGmailMailboxApprover(userId, tenantId)));
  const permittedOrigins = new Set(options.allowedOrigins ?? origins);
  const sendPush = options.sendPush ?? deliverPush;
  const pushReady = () => options.sendPush ? Promise.resolve(true) : import("web-push").then(() => true, () => false);
  const responseGuards = new WeakMap<FastifyRequest, () => Promise<void>>();
  let ticking = false;
  let closing = false;
  let interval: ReturnType<typeof setInterval> | undefined;

  function respondError(reply: FastifyReply, error: unknown) {
    const publicError = projectError(error);
    return reply.code(publicError.statusCode).send(errorBody(publicError));
  }

  async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
    reply.header("cache-control", "private, no-store").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
    if (request.headers["x-phantomforce-business"] !== tenantId || request.headers["sec-fetch-site"] === "cross-site") throw missingAuthority();
    if (mutation && (!permittedOrigins.has(String(request.headers.origin || ""))
      || !/^application\/json(?:\s*;|$)/iu.test(String(request.headers["content-type"] || "")))) throw missingAuthority();
    const initial = authorize(request, reply);
    if (!initial) return null;
    const actor = bindBusinessRequest(request, initial);
    const { userId, authSessionId } = actor;
    if (actor.businessTenantId !== tenantId || typeof userId !== "string" || typeof authSessionId !== "string"
      || !hasManagerMembership(actor, userId, authSessionId)) throw missingAuthority();
    const revalidate = async () => {
      if (!hasManagerMembership(await load(authSessionId), userId, authSessionId)) throw missingAuthority();
    };
    await revalidate();
    for (const carrier of [request.body, request.query]) {
      if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) delete (carrier as Record<string, unknown>).tenant_id;
    }
    z.object({}).strict().parse(request.query);
    return { userId, revalidate };
  }

  const onSend = async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    const revalidate = responseGuards.get(request);
    if (!revalidate) return payload;
    responseGuards.delete(request);
    try { await revalidate(); return payload; }
    catch (error) {
      const publicError = projectError(error);
      reply.code(publicError.statusCode).header("content-type", "application/json; charset=utf-8").removeHeader("content-length");
      return JSON.stringify(errorBody(publicError));
    }
  };
  type Context = NonNullable<Awaited<ReturnType<typeof context>>>;
  const handle = (mutation: boolean, run: (current: Context, request: FastifyRequest) => Promise<object>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const current = await context(request, reply, mutation);
        if (!current) return reply;
        const body = await run(current, request);
        responseGuards.set(request, current.revalidate);
        return { ...good, ...body };
      } catch (error) { return respondError(reply, error); }
    };

  app.get(DUE_TASK_NOTIFICATION_PATH, { logLevel: "silent", onSend }, handle(false, async ({ userId }) => {
    const keys = await pushReady() ? await storage.vapidKeys() : null;
    const deviceFingerprints = keys ? await storage.transact(state => ({
      result: state.devices.filter(device => device.userId === userId &&
        (!device.subscription.expirationTime || device.subscription.expirationTime > Date.now())).map(device => device.fingerprint),
    })) : [];
    return { available: Boolean(keys), vapidPublicKey: keys?.publicKey ?? null, deviceFingerprints, scheduleTime, timezone };
  }));

  app.post(DUE_TASK_NOTIFICATION_PATH + "/subscribe", { logLevel: "silent", onSend, bodyLimit: 4096 }, handle(true, async ({ userId, revalidate }, request) => {
    if (!await pushReady()) throw dueTaskPushUnavailable();
    const subscription = dueTaskPushSubscription.parse(request.body);
    if (subscription.expirationTime && subscription.expirationTime <= Date.now()) {
      throw new DueTaskPushError(400, "DUE_TASK_PUSH_INPUT", "This notification subscription has expired. Enable it again on this device.");
    }
    const fingerprint = dueTaskPushFingerprint(subscription.endpoint);
    await storage.transact(state => {
      const match = state.devices.find(device => device.fingerprint === fingerprint);
      if (match && match.userId !== userId) throw new DueTaskPushError(409, "DUE_TASK_PUSH_CONFLICT", "This device already has an enrollment. Reset its notification subscription before trying again.");
      state.devices = state.devices.filter(device => device === match || !device.subscription.expirationTime || device.subscription.expirationTime > Date.now());
      if (!match && (state.devices.length >= 64 || state.devices.filter(device => device.userId === userId).length >= 12)) {
        throw new DueTaskPushError(409, "DUE_TASK_PUSH_CAPACITY", "Remove an older notification device before enabling another one.");
      }
      if (match && JSON.stringify(match.subscription) === JSON.stringify(subscription)) return { result: undefined, changed: false };
      state.devices = state.devices.filter(device => device !== match);
      state.devices.push({ userId, fingerprint, enrollmentId: randomUUID(), subscription });
      return { result: undefined, changed: true };
    }, revalidate);
    return {};
  }));

  app.post(DUE_TASK_NOTIFICATION_PATH + "/unsubscribe", { logLevel: "silent", onSend, bodyLimit: 4096 }, handle(true, async ({ userId, revalidate }, request) => {
    const { endpoint } = z.object({ endpoint: dueTaskPushEndpoint }).strict().parse(request.body);
    const fingerprint = dueTaskPushFingerprint(endpoint);
    await storage.transact(state => {
      const before = state.devices.length;
      state.devices = state.devices.filter(device => device.userId !== userId || device.fingerprint !== fingerprint);
      return { result: undefined, changed: state.devices.length !== before };
    }, revalidate);
    return {};
  }));

  async function runDailyNotifications(at = new Date()) {
    const { day, minutes } = localTime(at);
    if (closing || ticking || minutes < 8 * 60 || minutes >= 9 * 60 + 30) return;
    ticking = true;
    try {
      const keys = await pushReady() ? await storage.vapidKeys() : null;
      if (!keys) return;
      const pruneBefore = localTime(new Date(at.getTime() - 7 * 24 * 60 * 60_000)).day;
      const now = at.getTime();
      const recipients = await storage.transact(state => {
        const beforeDevices = state.devices.length;
        const beforeReceipts = state.receipts.length;
        state.devices = state.devices.filter(device => !device.subscription.expirationTime || device.subscription.expirationTime > now);
        state.receipts = state.receipts.filter(receipt => receipt.day >= pruneBefore);
        const eligible = state.devices.filter(device => {
          const receipt = state.receipts.find(item => item.fingerprint === device.fingerprint && item.day === day);
          return !receipt || (receipt.state === "retry" && receipt.attempts < 3 && receipt.attemptedAt + retryDelay <= now);
        });
        return { result: eligible, changed: state.devices.length !== beforeDevices || state.receipts.length !== beforeReceipts };
      });
      const counts = new Map<string, number | null>();
      for (const device of recipients) {
        if (closing) return;
        try {
          if (!counts.has(device.userId)) {
            const count = await standing(device.userId) ? await options.readDueCount(device.userId, at).catch(() => null) : null;
            counts.set(device.userId, count);
          }
          const count = counts.get(device.userId);
          if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) continue;
          if (!await standing(device.userId) || closing) continue;
          const claim = await storage.transact(state => {
            if (!state.devices.some(item => item.enrollmentId === device.enrollmentId)) return { result: 0 };
            const old = state.receipts.find(receipt => receipt.fingerprint === device.fingerprint && receipt.day === day);
            if (old && (old.state !== "retry" || old.attempts >= 3 || old.attemptedAt + retryDelay > now)) return { result: 0 };
            const attempts = (old?.attempts ?? 0) + 1;
            state.receipts = state.receipts.filter(receipt => receipt !== old);
            state.receipts.push({ fingerprint: device.fingerprint, day, attempts, attemptedAt: now, state: "claimed" });
            return { result: attempts, changed: true };
          }, async () => { if (closing || !await standing(device.userId)) throw missingAuthority(); });
          if (!claim || closing) continue;
          const enrolled = await storage.transact(state => ({
            result: state.devices.some(item => item.enrollmentId === device.enrollmentId),
          }));
          if (!enrolled || closing) continue;

          const payload = {
            title: "PhantomForce to-do",
            body: count + (count === 1 ? " task needs your attention." : " tasks need your attention."),
            url: notificationRoute,
            tag: "phantomforce-due-" + day,
          };
          const topic = createHash("sha256").update(payload.tag).digest("base64url").slice(0, 32);
          let disposition: "remove" | "retry" | "finished" = "finished";
          try { await sendPush(device.subscription, payload, keys, topic); }
          catch (error) {
            const status = (error as { statusCode?: number } | null)?.statusCode;
            if (status === 404 || status === 410) disposition = "remove";
            // Retry definite provider refusals only. A network timeout may already have delivered.
            else if ((status === 429 || (typeof status === "number" && status >= 500 && status <= 599)) && claim < 3) disposition = "retry";
          }
          await storage.transact(state => {
            const current = state.receipts.find(receipt => receipt.fingerprint === device.fingerprint && receipt.day === day);
            if (!current || current.state !== "claimed" || current.attempts !== claim) return { result: undefined };
            current.state = disposition === "retry" ? "retry" : "finished";
            if (disposition === "remove") state.devices = state.devices.filter(item => item.enrollmentId !== device.enrollmentId);
            return { result: undefined, changed: true };
          });
        } catch { app.log.warn("A PhantomForce due-task device notification could not be processed."); }
      }
    } finally { ticking = false; }
  }

  const poll = () => { void runDailyNotifications().catch(() => app.log.warn("PhantomForce daily to-do notification delivery is unavailable.")); };
  if (options.startScheduler !== false) {
    app.addHook("onReady", async () => { poll(); interval = setInterval(poll, pollInterval); interval.unref(); });
    app.addHook("onClose", async () => { closing = true; if (interval) clearInterval(interval); });
  }
  return { runDailyNotifications };
}

function projectError(error: unknown): DueTaskPushError {
  if (error instanceof DueTaskPushError) return error;
  if (error instanceof z.ZodError) {
    return new DueTaskPushError(400, "DUE_TASK_PUSH_INPUT", "Check this device's notification subscription and retry.");
  }
  const status = (error as { statusCode?: number } | null)?.statusCode;
  if (status === 400 || status === 403) return missingAuthority();
  return dueTaskPushUnavailable();
}

function errorBody(error: DueTaskPushError) { return { ok: false, code: error.code, error: error.message }; }
