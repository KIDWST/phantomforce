import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createProjectCalendarClient, NATIVE_CALENDAR_REDIRECT } from "../src/connectors/project-calendar-client.js";
import { NATIVE_CALENDAR_SCOPES, type NativeCalendarClientConfiguration } from "../src/connectors/native-calendar-client.js";
import { GOOGLE_TASKS_READ_SCOPE, googleTaskWindow } from "../src/connectors/google-due-tasks.js";
import { createDailyProjectTaskRefresh, PROJECT_CALENDAR_PATH, registerProjectCalendarRoutes } from "../src/business-workspaces/project-calendar-routes.js";
import { createProjectCalendarStore } from "../src/business-workspaces/project-calendar-storage.js";
import { ProjectCalendarError } from "../src/business-workspaces/project-calendar-schema.js";

const clockStart = Date.parse("2026-12-13T05:59:59Z"); // Still Saturday in Chicago.
const at = new Date(clockStart);
const window = googleTaskWindow(at);
assert.deepEqual(window, { today: "2026-12-12", through: "2026-12-17" });
const configuration = {
  clientId: "synthetic.apps.googleusercontent.com",
  clientSecret: "synthetic-secret",
  redirectUri: NATIVE_CALENDAR_REDIRECT,
};
const response = (value: object, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "content-type": "application/json" },
});
const task = (id: string, title: string, due?: string, extra: object = {}) =>
  ({ id, title, due: due ? due + "T00:00:00.000Z" : undefined, status: "needsAction", ...extra });
const calls: string[] = [];
let role = "owner";
let canWrite = true;
let clock = clockStart;
let subject = "synthetic-google-account";
let failExchange = false;
let exchangeAttempts = 0;
let lateStandingRevocation = false;
let standing = true;
let timeoutPage = false;
const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  calls.push(url.href);
  assert.equal(init?.redirect, "error");
  assert.equal(init?.cache, "no-store");
  assert.equal(init?.headers && (init.headers as Record<string, string>).authorization, "Bearer synthetic-private-access");
  assert.equal(init?.method, "GET");
  if (url.origin === "https://www.googleapis.com") {
    assert(url.pathname.endsWith("/calendarList"));
    return response({ items: [{ id: "calendar", summary: "Synthetic calendar", timeZone: "America/Chicago", accessRole: "owner" }] });
  }
  assert.equal(url.origin, "https://tasks.googleapis.com");
  const cursor = url.searchParams.get("pageToken");
  if (url.pathname.endsWith("/users/@me/lists")) {
    return response(cursor ? { items: [{ id: "work" }] } : { items: [{ id: "personal" }], nextPageToken: "second-list-page" });
  }
  if (timeoutPage) return new Promise<Response>(() => {});
  for (const [name, expected] of Object.entries({ dueMin: "2026-12-12T00:00:00Z", dueMax: "2026-12-17T23:59:59Z",
    showCompleted: "false", showDeleted: "false", showHidden: "false", showAssigned: "true" })) {
    assert.equal(url.searchParams.get(name), expected);
  }
  if (lateStandingRevocation) standing = false;
  if (url.pathname.endsWith("/work/tasks")) return response({ items: [
    task("past", "Overdue", "2026-12-11"),
    task("far", "Six Days Away", "2026-12-18"),
    task("close", "Complete", "2026-12-13", { status: "completed" }),
    task("deleted", "Deleted", "2026-12-13", { deleted: true }),
    task("hidden", "Hidden", "2026-12-13", { hidden: true }),
    task("no-date", "Unscheduled"),
    task("convention", "Convention Video 2SF 1LF", "2026-12-17", { notes: "private notes 9 LF" }),
  ] });
  assert(url.pathname.endsWith("/personal/tasks"));
  return response(cursor ? { items: [task("today", "Other task", "2026-12-12")] } : {
    items: [task("second", "Second task", "2026-12-13", { notes: "private notes 2 short-form, 1 LF" })],
    nextPageToken: "second-task-page",
  });
};
const fakeProvider = (getConfiguration: () => NativeCalendarClientConfiguration | null) => ({
    ...createProjectCalendarClient({ configuration: getConfiguration, fetcher, now: () => clock, timeoutMs: 50 }),
    exchange: async () => {
      exchangeAttempts += 1;
      if (failExchange) throw new ProjectCalendarError("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
      return {
        subject, email: "synthetic@example.test", tokens: {
          accessToken: "synthetic-private-access", refreshToken: "synthetic-refresh",
          expiresAt: clock + 3600000, scopes: [...NATIVE_CALENDAR_SCOPES, GOOGLE_TASKS_READ_SCOPE],
        },
      };
    },
  });

const transport = fakeProvider(() => configuration);
const before = transport.authorizationUrl({ state: "state", nonce: "nonce", challenge: "challenge" });
assert.equal(new URL(before).searchParams.get("scope"), NATIVE_CALENDAR_SCOPES.join(" "));
const optional = transport.authorizationUrl({ state: "state", nonce: "nonce", challenge: "challenge", includeTasks: true });
assert(new URL(optional).searchParams.get("scope")?.endsWith(GOOGLE_TASKS_READ_SCOPE));
const direct = await transport.dueTasks("synthetic-private-access", window, async () => {});
assert.deepEqual(direct.tasks.map(({ title, daysLeft, shortForm, longForm }) => ({ title, daysLeft, shortForm, longForm })), [
  { title: "Other task", daysLeft: 0, shortForm: null, longForm: null },
  { title: "Second task", daysLeft: 1, shortForm: 2, longForm: 1 },
  { title: "Convention Video 2SF 1LF", daysLeft: 5, shortForm: 2, longForm: 1 },
]);
assert.equal(calls.length, 5);
assert(!JSON.stringify(direct).includes("private notes"));
assert.equal(direct.truncated, false);
timeoutPage = true;
await assert.rejects(transport.dueTasks("synthetic-private-access", window, async () => {}));
timeoutPage = false;

const base = await mkdtemp(join(tmpdir(), "pf-task-fixtures-"));
const root = join(base, "calendar");
const encryption = async () => ({ secret: "synthetic-" + "s".repeat(64), keyId: "synthetic" });
const actor = { tenantId: "client-chicagoshots" as const, userId: "synthetic-owner", authSessionId: "synthetic-session" };
const store = createProjectCalendarStore({ root, encryption, now: () => clock, authorize: () => true });
const calendar = { id: "calendar", name: "Synthetic calendar", timezone: "America/Chicago", accessRole: "owner" as const };
const auth = (userId = actor.userId): AccessSession => ({
  id: "db:" + actor.authSessionId, userId, authSessionId: actor.authSessionId,
  orgId: actor.tenantId, businessTenantId: actor.tenantId,
  memberships: [{ orgId: actor.tenantId, orgName: "Synthetic", role: role as "owner" }],
});
const app = Fastify({ logger: false });
const runtime = registerProjectCalendarRoutes(app, {
  root, projectRoot: join(base, "projects"), encryption, now: () => clock, canWrite: async () => canWrite,
  authorizeStanding: async userId => standing && userId === actor.userId,
  clientFactory: fakeProvider, environmentConfiguration: () => null,
  loadCurrentSession: async () => auth(),
  authorize: (request, reply) => {
    if (request.headers.authorization === "Bearer synthetic") return auth();
    reply.code(401).send({ ok: false });
    return undefined;
  },
});
const headers = {
  origin: "https://app.phantomforce.online", authorization: "Bearer synthetic", "content-type": "application/json",
  "x-phantomforce-business": actor.tenantId, "x-phantomforce-session": actor.authSessionId,
};
const get = (query = "") => app.inject({ method: "GET", url: PROJECT_CALENDAR_PATH + "/due-tasks" + query, headers });
const post = (suffix: string, payload: object) => app.inject({ method: "POST", url: PROJECT_CALENDAR_PATH + suffix, headers, payload });
const document = () => store.transaction(actor, "read", tx => tx.doc);
try {
  calls.length = 0;
  assert.equal((await get()).json().state, "connection_required");
  assert.equal((await app.inject({ method: "GET", url: PROJECT_CALENDAR_PATH + "/due-tasks", headers: {} })).statusCode, 401);

  await store.transaction(actor, "application", async tx => {
    await tx.save({
      ...tx.doc, application: { clientId: configuration.clientId, clientSecret: configuration.clientSecret },
      settings: { calendarId: calendar.id },
      connection: {
        ownerUserId: actor.userId, clientId: configuration.clientId, subject, email: "synthetic@example.test",
        tokens: { accessToken: "synthetic-private-access", refreshToken: "synthetic-refresh", expiresAt: clock + 3600000,
          scopes: [...NATIVE_CALENDAR_SCOPES] },
        calendars: [calendar], connectedAt: at.toISOString(),
      },
    });
  });
  assert.equal((await get()).json().state, "tasks_permission_required");
  assert.equal(calls.length, 0);
  const opened = await post("/start", { expectedVersion: (await document()).version, includeTasks: true });
  assert.equal(opened.statusCode, 200, opened.body);
  const { attemptId, state, authorizationUrl } = opened.json();
  assert(new URL(authorizationUrl).searchParams.get("scope")?.endsWith(GOOGLE_TASKS_READ_SCOPE));
  const approved = await post("/complete", { attemptId, state, code: "synthetic-code" });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(approved.json().settings.calendarId, calendar.id);

  const startReads = calls.length;
  const actual = await get();
  assert.equal(actual.statusCode, 200, actual.body);
  assert.equal(actual.headers["cache-control"], "private, no-store");
  assert.equal(actual.headers["referrer-policy"], "no-referrer");
  assert.deepEqual(actual.json().tasks, direct.tasks);
  assert.equal(actual.json().observedAt, at.toISOString());
  assert(!actual.body.includes("synthetic-private-access") && !actual.body.includes("private notes"));
  assert.equal(calls.length, startReads + 5);
  assert.deepEqual((await runtime.readDueTasks(actor.userId, at)).tasks, direct.tasks);
  assert.equal(calls.length, startReads + 5, "HTTP, scheduler and push reader share an observed snapshot.");
  assert.equal((await get("?refresh=1")).json().state, "ready");
  assert.equal(calls.length, startReads + 10);
  assert.equal((await get("?refresh=0")).statusCode, 400);

  await assert.rejects(runtime.readDueTasks("different-owner", at), { code: "PROJECT_CALENDAR_AUTHORITY" });
  canWrite = false;
  assert.equal((await get()).statusCode, 403);
  canWrite = true;
  role = "member";
  assert.equal((await get()).statusCode, 403);
  role = "owner";
  lateStandingRevocation = true;
  const denied = await get("?refresh=1");
  assert.equal(denied.statusCode, 403);
  assert(!denied.body.includes("Convention Video"));
  lateStandingRevocation = false;
  standing = true;

  const beforeWrong = await document();
  const wrongConsent = (await post("/start", { expectedVersion: beforeWrong.version, includeTasks: true })).json();
  subject = "different-google-account";
  const wrong = await post("/complete", { attemptId: wrongConsent.attemptId, state: wrongConsent.state, code: "wrong-account-code" });
  assert.equal(wrong.statusCode, 409);
  assert.equal(wrong.json().code, "PROJECT_CALENDAR_TASKS_ACCOUNT_MISMATCH");
  const afterWrong = await document();
  assert.equal(afterWrong.connection?.subject, beforeWrong.connection?.subject);
  assert.equal(afterWrong.pending, null);
  assert.equal(afterWrong.settings.calendarId, calendar.id);

  subject = "synthetic-google-account";
  const starting = await post("/start", { expectedVersion: afterWrong.version, includeTasks: true });
  assert.equal(starting.statusCode, 200, starting.body);
  const interrupted = starting.json();
  const oldCallback = { attemptId: interrupted.attemptId, state: interrupted.state, code: "interrupted-synthetic-code" };
  const tooSoon = await post("/start", {
    expectedVersion: interrupted.version, includeTasks: true, replaceAttemptId: oldCallback.attemptId,
  });
  assert.equal(tooSoon.statusCode, 409, "A live sign-in must finish or expire before it can be replaced.");
  const priorExchanges = exchangeAttempts;
  failExchange = true;
  const failure = await post("/complete", oldCallback);
  assert.equal(failure.statusCode, 503, failure.body);
  failExchange = false;
  const interruptedDocument = await document();
  assert.equal(interruptedDocument.pending?.phase, "exchanging");
  assert.equal(interruptedDocument.pending?.attemptId, oldCallback.attemptId);
  assert.equal(exchangeAttempts, priorExchanges + 1);
  assert.deepEqual(interruptedDocument.connection, afterWrong.connection);

  const expectedVersion = interruptedDocument.version;
  assert.equal((await post("/start", { expectedVersion, includeTasks: true })).statusCode, 409);
  assert.equal((await post("/complete", oldCallback)).statusCode, 409);
  assert.equal((await post("/start", {
    expectedVersion: interrupted.version, includeTasks: true, replaceAttemptId: oldCallback.attemptId,
  })).statusCode, 409);
  assert.equal((await post("/start", { expectedVersion, includeTasks: true, replaceAttemptId: "x".repeat(43) })).statusCode, 409);
  assert.equal(exchangeAttempts, priorExchanges + 1, "Obsolete callbacks cannot consume the interrupted authorization again.");

  const replacement = await post("/start", { expectedVersion, includeTasks: true, replaceAttemptId: oldCallback.attemptId });
  assert.equal(replacement.statusCode, 200, replacement.body);
  const current = replacement.json();
  assert.notEqual(current.attemptId, interrupted.attemptId);
  assert.notEqual(current.state, interrupted.state);
  const differentAuthorization = new URL(current.authorizationUrl);
  const originalAuthorization = new URL(interrupted.authorizationUrl);
  for (const field of ["nonce", "code_challenge"]) {
    assert(differentAuthorization.searchParams.get(field));
    assert.notEqual(differentAuthorization.searchParams.get(field), originalAuthorization.searchParams.get(field));
  }
  const replaced = await document();
  assert.equal(replaced.pending?.phase, "pending");
  assert.equal(replaced.pending?.attemptId, current.attemptId);
  assert.deepEqual(replaced.application, afterWrong.application);
  assert.deepEqual(replaced.connection, afterWrong.connection);
  assert.deepEqual(replaced.settings, afterWrong.settings);
  assert.equal((await post("/complete", oldCallback)).statusCode, 409);
  assert.equal(exchangeAttempts, priorExchanges + 1);

  const freshCompletion = await post("/complete", { attemptId: current.attemptId, state: current.state, code: "replacement-synthetic-code" });
  assert.equal(freshCompletion.statusCode, 200, freshCompletion.body);
  assert.equal(freshCompletion.json().settings.calendarId, calendar.id);
  assert.equal(exchangeAttempts, priorExchanges + 2);
} finally {
  await app.close();
  await rm(base, { recursive: true, force: true });
}

let wall = Date.parse("2026-03-08T12:59:59Z"); // 07:59 Chicago after the spring clock change.
let refreshAttempts = 0;
const refresh = createDailyProjectTaskRefresh({
  now: () => wall,
  owner: async () => actor.userId,
  readDueTasks: async (_owner, date = new Date(wall)) => {
    if (++refreshAttempts === 1) throw Error("synthetic provider unavailable");
    return { ...googleTaskWindow(date), state: "ready", observedAt: date.toISOString(), tasks: [], truncated: false };
  },
});
await refresh();
assert.equal(refreshAttempts, 0);
wall = Date.parse("2026-03-08T13:00:00Z");
await refresh();
assert.equal(refreshAttempts, 1);
wall += 10 * 60000;
await refresh();
assert.equal(refreshAttempts, 1);
wall += 5 * 60000;
await Promise.all([refresh(), refresh()]);
assert.equal(refreshAttempts, 2);
wall += 60000;
await refresh();
assert.equal(refreshAttempts, 2);
wall = Date.parse("2026-03-09T13:00:00Z");
await refresh();
assert.equal(refreshAttempts, 3);

console.log("PASS Google Tasks fence, calendar-day filtering, durable OAuth opt-in, shared reader, and daily refresh fixtures.");
