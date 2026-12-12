import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { DUE_TASK_NOTIFICATION_PATH, registerDueTaskNotificationRoutes } from "../src/business-workspaces/due-task-notifications.js";
import { dueTaskPushEndpoint, dueTaskPushFingerprint } from "../src/business-workspaces/due-task-push-storage.js";

const scratch = await mkdtemp(join(tmpdir(), "phantomforce-due-push-test-"));
const workspace = "client-chicagoshots";
const origin = "https://app.phantomforce.online";
const endpoints = {
  primary: "https://fcm.googleapis.com/fcm/send/example-primary:placeholder",
  expired: "https://updates.push.services.mozilla.com/wpush/v2/example-expired",
  retried: "https://web.push.apple.com/example-retry",
  timedOut: "https://web.push.apple.com/example-network-error",
};
const localDay = "2026-12-12";
const inMorning = (minutes: string) => new Date(localDay + "T14:" + minutes + ":00Z");
const curve = createECDH("prime256v1");
curve.generateKeys();
const keys = { p256dh: curve.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 90).toString("base64url") };
const rightRole = (name: string, role: "owner" | "admin" | "member" = "owner"): AccessSession => ({
  id: "db:test-session-identifier-" + name, authSessionId: "test-session-identifier-" + name, userId: "user-" + name,
  label: "Fixture", role: "client", canManageAccess: false,
  memberships: [{ orgId: workspace, orgName: "Fixture tenant", role }],
});
const actor = rightRole("owner");
const another = rightRole("alternate", "admin");
const member = rightRole("member", "member");
const users = new Map([actor, another, member].map(value => [value.authSessionId!, value]));
let nowRole = "owner";
const sent: Array<{ endpoint: string; body: string; url: string; topic: string; tag: string }> = [];
const attempted = new Map<string, number>();
let calendarReads = 0;
const server = Fastify();
const settings = {
  root: scratch,
  encryption: () => ({ secret: "fixture-secret-for-encryption-testing-only", keyId: "fixture" }),
  readDueCount: async () => { calendarReads += 1; return 2; },
  authorize: (request: FastifyRequest, reply: FastifyReply) => {
    const selected = request.headers["x-test-user"];
    if (typeof selected === "string" && users.has(selected)) return users.get(selected);
    reply.code(401).send({ ok: false });
    return undefined;
  },
  loadCurrentSession: async (sessionId: string) => users.get(sessionId),
  authorizeStanding: async () => nowRole === "owner",
  startScheduler: false,
} as const;
const { runDailyNotifications } = registerDueTaskNotificationRoutes(server, {
  ...settings,
  sendPush: async (subscription, payload, _vapid, topic) => {
    const endpoint = subscription.endpoint;
    attempted.set(endpoint, (attempted.get(endpoint) ?? 0) + 1);
    assert.equal(payload.url, "/app/index.html#page/business-calendar");
    if (endpoint === endpoints.expired) throw Object.assign(new Error("provider response"), { statusCode: 410 });
    if (endpoint === endpoints.retried && attempted.get(endpoint)! < 3) throw Object.assign(new Error("provider response"), { statusCode: 429 });
    if (endpoint === endpoints.timedOut) throw new Error("request timeout");
    sent.push({ endpoint, body: payload.body, url: payload.url, topic, tag: payload.tag });
  },
});

const headers = (user: AccessSession) => ({ "x-test-user": user.authSessionId!, "x-phantomforce-business": workspace });
const form = (user: AccessSession) => ({ ...headers(user), origin, "content-type": "application/json", "sec-fetch-site": "same-origin" });
const status = (user = actor) => server.inject({ url: DUE_TASK_NOTIFICATION_PATH, headers: headers(user) });
function post(action: "subscribe" | "unsubscribe", payload: object, user = actor) {
  return server.inject({ method: "POST", url: DUE_TASK_NOTIFICATION_PATH + "/" + action, headers: form(user), payload });
}

try {
  await server.ready();
  assert.equal((await server.inject({ url: DUE_TASK_NOTIFICATION_PATH, headers: { "x-phantomforce-business": workspace } })).statusCode, 401);
  assert.equal((await status(member)).statusCode, 403);
  assert.equal((await server.inject({ url: DUE_TASK_NOTIFICATION_PATH, headers: { ...headers(actor), "x-phantomforce-business": "phantomforce" } })).statusCode, 403);
  assert.equal((await server.inject({
    method: "POST", url: DUE_TASK_NOTIFICATION_PATH + "/subscribe", headers: { ...form(actor), origin: "https://invalid.example" },
    payload: { endpoint: endpoints.primary, keys },
  })).statusCode, 403);
  for (const endpoint of [
    "https://fcm.googleapis.com.evil.example/fcm/send/test", "https://google.com/fcm/send/test", "https://127.0.0.1/fcm/send/test",
    "https://fcm.googleapis.com:9000/fcm/send/test", "https://user:password@web.push.apple.com/opaque",
    "https://web.push.apple.com/opaque?target=bad", "https://fcm.googleapis.com/fcm/send/%2fetc", "https://fcm.googleapis.com/other",
  ]) {
    assert.equal(dueTaskPushEndpoint.safeParse(endpoint).success, false);
    assert.equal((await post("subscribe", { endpoint, keys })).statusCode, 400);
  }
  const initial = (await status()).json();
  assert.equal(initial.available, true);
  assert.equal(initial.scheduleTime, "08:00");
  assert.equal(initial.timezone, "America/Chicago");
  assert.deepEqual(initial.deviceFingerprints, []);
  assert.match(initial.vapidPublicKey, /^[A-Za-z0-9_-]{87}$/u);
  for (const endpoint of Object.values(endpoints)) {
    const response = await post("subscribe", { endpoint, keys, expirationTime: null });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { ok: true, tenant_id: workspace, canManage: true });
  }

  assert.equal((await post("subscribe", { endpoint: endpoints.primary, keys })).statusCode, 200);
  assert.equal((await post("subscribe", { endpoint: endpoints.primary, keys }, another)).statusCode, 409);
  assert.equal((await post("unsubscribe", { endpoint: endpoints.primary }, another)).statusCode, 200);
  assert.deepEqual((await status(another)).json().deviceFingerprints, []);
  assert.deepEqual((await status()).json().deviceFingerprints.sort(), Object.values(endpoints).map(dueTaskPushFingerprint).sort());

  const persisted = await readFile(join(scratch, "subscriptions.v1.json"), "utf8");
  for (const privateValue of [...Object.values(endpoints), actor.userId, keys.auth, keys.p256dh]) {
    assert.ok(privateValue && !persisted.includes(privateValue));
  }
  const restarted = Fastify();
  registerDueTaskNotificationRoutes(restarted, settings);
  try {
    const afterRestart = (await restarted.inject({ url: DUE_TASK_NOTIFICATION_PATH, headers: headers(actor) })).json();
    assert.equal(afterRestart.vapidPublicKey, initial.vapidPublicKey);
    assert.equal(afterRestart.deviceFingerprints.length, 4);
  } finally { await restarted.close(); }

  await runDailyNotifications(new Date(localDay + "T13:59:00Z"));
  assert.equal(calendarReads, 0);
  nowRole = "member";
  await runDailyNotifications(inMorning("00"));
  assert.equal(calendarReads, 0);
  assert.equal(attempted.size, 0);
  nowRole = "owner";
  await Promise.all([runDailyNotifications(inMorning("00")), runDailyNotifications(inMorning("00"))]);
  assert.equal(calendarReads, 1);
  assert.equal(attempted.size, 4);
  assert.deepEqual(sent.map(value => value.body), ["2 tasks need your attention."]);
  assert.equal((await status()).json().deviceFingerprints.includes(dueTaskPushFingerprint(endpoints.expired)), false);
  await runDailyNotifications(inMorning("09"));
  assert.equal(attempted.get(endpoints.retried), 1);
  await runDailyNotifications(inMorning("10"));
  await runDailyNotifications(inMorning("20"));
  await runDailyNotifications(inMorning("30"));
  assert.equal(attempted.get(endpoints.primary), 1);
  assert.equal(attempted.get(endpoints.retried), 3);
  assert.equal(attempted.get(endpoints.timedOut), 1);
  assert.equal(attempted.get(endpoints.expired), 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].tag, "phantomforce-due-2026-12-12");
  assert.equal(sent[1].tag, sent[0].tag);
  assert.equal(sent[1].topic, sent[0].topic);

  assert.equal((await post("unsubscribe", { endpoint: endpoints.primary })).statusCode, 200);
  assert.equal((await post("unsubscribe", { endpoint: endpoints.primary })).statusCode, 200);
  await runDailyNotifications(new Date("2026-12-13T14:00:00Z"));
  assert.equal(attempted.get(endpoints.primary), 1);
  assert.equal(attempted.get(endpoints.retried), 4);

  users.set(actor.authSessionId!, { ...actor, memberships: member.memberships });
  assert.equal((await status()).statusCode, 403);

  const disabled = Fastify();
  registerDueTaskNotificationRoutes(disabled, { ...settings, root: join(scratch, "disabled"), encryption: () => null });
  users.set(actor.authSessionId!, actor);
  try {
    const response = await disabled.inject({ url: DUE_TASK_NOTIFICATION_PATH, headers: headers(actor) });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().available, false);
    assert.equal(response.json().vapidPublicKey, null);
    assert.equal((await disabled.inject({
      method: "POST", url: DUE_TASK_NOTIFICATION_PATH + "/subscribe", headers: form(actor), payload: { endpoint: endpoints.primary, keys },
    })).statusCode, 503);
  } finally { await disabled.close(); }
  console.log("PASS ChicagoShots due-task push auth, encrypted enrollment, provider safety, restart identity, timing and delivery fences");
} finally {
  await server.close();
  await rm(scratch, { recursive: true, force: true });
}
