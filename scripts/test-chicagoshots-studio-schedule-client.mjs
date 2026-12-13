import assert from "node:assert/strict";
import { createStudioScheduleClient } from "../app/js/chicagoshots-studio-schedule-client.js";
import { calendarFixture, tenant } from "./test-project-calendar-client.mjs";

const base = "/api/business-workspaces/project-calendar";
const initial = Date.parse("2026-11-01T00:30:00Z");
const expected = {
  today: "2026-10-31", through: "2026-11-04",
  from: "2026-10-31T05:00:00.000Z", to: "2026-11-05T06:00:00.000Z",
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const fail = (status, code) => Response.json({ ok: false, code }, { status });

function taskFeed(today, through, state = "ready") {
  return {
    ok: true, tenant_id: tenant, canManage: true, state, today, through, truncated: false,
    observedAt: state === "ready" ? new Date(initial).toISOString() : null,
    tasks: state === "ready" ? [{ id: "due", title: "Client follow-up", dueDate: today,
      daysLeft: 0, shortForm: null, longForm: null }] : [],
  };
}

function fixture() {
  const document = new EventTarget();
  document.hidden = false;
  const eventTarget = new EventTarget();
  const requests = [];
  const changes = [];
  const values = {
    now: initial, tenant, token: "initial", status: calendarFixture(),
    tasks: taskFeed("2026-10-31", "2026-11-05"),
    statusResponse: null, eventResponse: null, taskResponse: null,
  };
  const client = createStudioScheduleClient({
    getTenant: () => values.tenant, getToken: () => values.token, getIdentity: () => "studio-owner",
    document, eventTarget, now: () => values.now, onChange: state => changes.push(state),
    fetcher: async (url, init) => {
      const route = url.slice(base.length);
      const body = init.body ? JSON.parse(init.body) : undefined;
      requests.push({ route, method: init.method, body, headers: init.headers, signal: init.signal });
      if (!route) return values.statusResponse ? values.statusResponse() : Response.json(values.status);
      if (route === "/events") {
        if (values.eventResponse) return values.eventResponse(body, init.signal);
        const calendar = values.status.calendars.find(row => row.id === values.status.settings.calendarId);
        return Response.json({ ...values.status, eventFeed: {
          calendarId: calendar.id, calendarName: calendar.name, timezone: calendar.timezone,
          from: body.from, to: body.to, observedAt: new Date(values.now).toISOString(), truncated: false, limit: 500,
          events: [{ id: "shoot", title: "Client production", allDay: true, start: "2026-11-01", end: "2026-11-02" }],
        } });
      }
      assert.match(route, /^\/due-tasks(?:\?refresh=1)?$/);
      return values.taskResponse ? values.taskResponse(init.signal) : Response.json(values.tasks);
    },
  });
  return { client, values, requests, changes, document, eventTarget,
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

const first = fixture();
try {
  const { client, requests, values } = first;
  const load = client.refresh();
  assert.strictEqual(client.refresh({ force: true }), load);
  assert.equal(client.getState().busy, true);
  const ready = await load;
  assert.deepEqual(ready.window, expected);
  assert.equal(Date.parse(ready.window.to) - Date.parse(ready.window.from), 121 * 60 * 60 * 1000);
  assert.deepEqual(requests.map(({ route, method }) => [route, method]), [
    ["", "GET"], ["/events", "POST"], ["/due-tasks", "GET"],
  ]);
  assert.deepEqual(requests[1].body, { expectedVersion: 3, from: expected.from, to: expected.to });
  assert.equal(requests[0].headers["x-phantomforce-business"], tenant);
  assert.equal(ready.events.feed.events[0].title, "Client production");
  assert.equal(ready.tasks.feed.through, "2026-11-05");
  assert.equal(ready.busy, false);
  await client.refresh();
  assert.equal(requests.length, 3);

  values.taskResponse = () => fail(503);
  const sameAccountUnavailable = await client.refresh({ force: true });
  assert.deepEqual(sameAccountUnavailable.tasks, { state: "unavailable", feed: ready.tasks.feed });
  values.status = { ...values.status, connection: { email: "other-owner@example.invalid" } };
  const otherAccountUnavailable = await client.refresh({ force: true });
  assert.deepEqual(otherAccountUnavailable.tasks, { state: "unavailable", feed: null });
  values.statusResponse = () => fail(503);
  values.taskResponse = null;
  const independentTasks = await client.refresh({ force: true });
  assert.equal(independentTasks.events.state, "unavailable");
  assert.equal(independentTasks.tasks.feed.tasks[0].title, "Client follow-up");
  values.statusResponse = null;

  values.eventResponse = () => fail(503);
  values.tasks = taskFeed("2026-10-31", "2026-11-05", "tasks_permission_required");
  const partial = await client.refresh({ force: true });
  assert.deepEqual(partial.events, { state: "unavailable", feed: ready.events.feed });
  assert.deepEqual(partial.tasks, { state: "tasks_permission_required", feed: null });
  assert.ok(requests.some(request => request.route === "/due-tasks?refresh=1"));

  values.status = { ...calendarFixture(), settings: { calendarId: "second-calendar" },
    calendars: [{ id: "second-calendar", name: "New calendar", timezone: "America/Chicago", accessRole: "owner" }] };
  values.now += 5 * 60 * 1000;
  const changed = await client.refresh();
  assert.deepEqual(changed.events, { state: "unavailable", feed: null });

  values.tasks = taskFeed("2026-11-01", "2026-11-06");
  values.status = calendarFixture("connected");
  const before = requests.length;
  const noSelection = await client.refresh({ force: true });
  assert.deepEqual(noSelection.events, { state: "calendar_required", feed: null });
  assert.deepEqual(noSelection.tasks, { state: "unavailable", feed: null });
  assert.deepEqual(requests.slice(before).map(request => request.route), ["", "/due-tasks?refresh=1"]);
} finally {
  first.client.destroy();
}

const staleVersion = fixture();
try {
  const { client, values, requests } = staleVersion;
  values.eventResponse = () => {
    values.status = { ...values.status, version: 4 };
    values.eventResponse = null;
    return fail(409, "PROJECT_CALENDAR_CONFLICT");
  };
  const updated = await client.refresh();
  assert.equal(updated.events.state, "ready");
  assert.deepEqual(requests.filter(request => request.route === "/events").map(request => request.body.expectedVersion), [3, 4]);
  assert.equal(requests.filter(request => request.route === "/due-tasks").length, 1);

  let complete;
  values.taskResponse = () => new Promise(resolve => { complete = resolve; });
  const held = client.refresh({ force: true });
  assert.equal(client.getState().events.state, "ready");
  await flush();
  const heldSignal = requests.findLast(request => request.route === "/due-tasks?refresh=1").signal;
  staleVersion.hide(true);
  assert.equal(heldSignal.aborted, true);
  assert.equal(client.getState().busy, false);
  values.taskResponse = null;
  values.now = Date.parse("2026-11-01T05:00:00Z");
  values.tasks = taskFeed("2026-11-01", "2026-11-06");
  staleVersion.hide(false);
  const returned = await client.refresh();
  assert.equal(returned.window.today, "2026-11-01");
  assert.equal(returned.tasks.feed.today, "2026-11-01");
  complete(Response.json(taskFeed("2026-10-31", "2026-11-05")));
  assert.equal(await held, returned);
  assert.equal(client.getState().tasks.feed.today, "2026-11-01");

  values.taskResponse = () => fail(403);
  const denied = await client.refresh({ force: true });
  assert.deepEqual(denied.events, { state: "denied", feed: null });
  assert.deepEqual(denied.tasks, { state: "denied", feed: null });
  assert.equal(denied.busy, false);
  const afterDenial = requests.length;
  await client.refresh();
  staleVersion.hide(true);
  staleVersion.hide(false);
  assert.equal(requests.length, afterDenial);
  values.taskResponse = null;
  const restored = await client.refresh({ force: true });
  assert.equal(restored.events.state, "ready");
  assert.equal(restored.tasks.state, "ready");
  assert.equal(requests.length, afterDenial + 3);
} finally {
  staleVersion.client.destroy();
}

const switched = fixture();
try {
  const { client, values, requests } = switched;
  await client.refresh();
  let complete;
  values.eventResponse = () => new Promise(resolve => { complete = resolve; });
  const held = client.refresh({ force: true });
  await flush();
  assert.equal(typeof complete, "function");
  const signal = requests.findLast(request => request.route === "/events").signal;
  values.token = "new-session";
  switched.eventTarget.dispatchEvent(new Event("pf:session-change"));
  assert.equal(signal.aborted, true);
  assert.deepEqual(client.getState().events, { state: "denied", feed: null });
  assert.deepEqual(client.getState().tasks, { state: "denied", feed: null });
  complete(fail(503));
  const before = switched.changes.length;
  await held;
  assert.equal(switched.changes.length, before);
  const afterSwitch = requests.length;
  await client.refresh({ force: true });
  assert.equal(requests.length, afterSwitch);
} finally {
  switched.client.destroy();
}

console.log(JSON.stringify({ ok: true, syntheticOnly: true, providerRequests: 0 }));
