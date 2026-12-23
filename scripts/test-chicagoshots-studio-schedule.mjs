import assert from "node:assert/strict";
import { renderStudioSchedule, studioScheduleWindow } from "../app/js/chicagoshots-studio-schedule.js";

assert.deepEqual(studioScheduleWindow(Date.parse("2026-03-07T18:00:00Z")), {
  today: "2026-03-07", through: "2026-03-12", from: "2026-03-07T06:00:00.000Z", to: "2026-03-13T05:00:00.000Z",
});
assert.deepEqual(studioScheduleWindow(Date.parse("2026-11-01T03:00:00Z")), {
  today: "2026-10-31", through: "2026-11-05", from: "2026-10-31T05:00:00.000Z", to: "2026-11-06T06:00:00.000Z",
});
assert.equal(studioScheduleWindow(Date.parse("2026-12-31T22:00:00Z")).through, "2027-01-05");

const now = Date.parse("2026-12-12T18:00:00Z");
const window = studioScheduleWindow(now);
const timed = (id, start, end, extra = {}) => ({ id, title: id, start, end, allDay: false, ...extra });
const eventsFeed = {
  from: window.from, to: window.to, truncated: false,
  events: [
    timed("passed-event", "2026-12-12T15:00:00Z", "2026-12-12T18:00:00Z"),
    timed("ongoing-event", "2026-12-12T17:00:00Z", "2026-12-12T19:30:00Z"),
    timed("next-event", "2026-12-12T21:00:00Z", "2026-12-12T22:00:00Z", {
      title: "Shoot <notes>", location: "Studio & field", htmlLink: "https://calendar.google.com/calendar/event?eid=example",
    }),
    timed("business-overnight", "2026-12-11T21:00:00Z", "2026-12-14T06:00:00Z"),
    { id: "active-all-day", title: "Multi-day assignment", start: "2026-12-11", end: "2026-12-16", allDay: true },
    { id: "ended-all-day", title: "Ended", start: "2026-12-11", end: "2026-12-12", allDay: true },
    timed("recurring-one", "2026-12-13T20:00:00Z", "2026-12-13T21:00:00Z", { title: "Recurring" }),
    timed("recurring-two", "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z", { title: "Recurring" }),
    timed("fifth-day-event", "2026-12-17T15:00:00Z", "2026-12-17T16:00:00Z"),
    timed("exclusive-end", window.to, "2026-12-18T20:00:00Z"),
  ],
};
const tasksFeed = {
  state: "ready", today: window.today, through: "2026-12-17", truncated: false,
  tasks: [
    { id: "due-today", title: "Cut review 2SF", dueDate: "2026-12-12", shortForm: 2, longForm: null },
    { id: "due-last", title: "Deliver selects", dueDate: window.through },
    { id: "exclude-sixth", title: "Sixth day", dueDate: "2026-12-18" },
  ],
};
const events = { state: "ready", feed: eventsFeed };
const tasks = { state: "ready", feed: tasksFeed };
const render = (overrides = {}) => renderStudioSchedule({ window, events, tasks, ...overrides }, { now });
const markup = render();
assert.match(markup, /data-cs-schedule aria-label="Next 5 days"/);
assert.match(markup, /data-cs-schedule-calendar>Open Calendar/);
assert.match(markup, /data-cs-schedule-day="2026-12-12"/);
assert.match(markup, /data-cs-schedule-day="2026-12-17"/);
assert.doesNotMatch(markup, /passed-event|ended-all-day|exclusive-end|exclude-sixth/);
assert.match(markup, /data-cs-schedule-event="fifth-day-event"/);
assert.match(markup, /data-cs-schedule-event="ongoing-event" data-cs-schedule-ongoing/);
assert.match(markup, /In progress · until/);
for (const id of ["business-overnight", "active-all-day", "recurring-one", "recurring-two"]) {
  assert.equal(markup.split(`data-cs-schedule-event="${id}"`).length - 1, 1);
}
assert.match(markup, /All day · through/);
assert.match(markup, /data-cs-schedule-task="due-today"/);
assert.match(markup, /Cut review 2SF/);
assert.match(markup, /data-cs-schedule-task="due-last"/);
assert.match(markup, /Show 3 more/);
assert.match(markup, /Shoot &lt;notes&gt;/);
assert.match(markup, /Studio &amp; field/);
assert.doesNotMatch(markup, /calendar.google.com/);

const noEvents = { state: "ready", feed: { ...eventsFeed, events: [] } };
const noTasks = { state: "ready", feed: { ...tasksFeed, tasks: [] } };
assert.match(render({ events: noEvents, tasks: noTasks }), /No upcoming Google Calendar events/);
assert.match(render({ events: noEvents, tasks: noTasks }), /No Google Tasks due in this window/);
const stale = render({ events: { state: "unavailable", feed: eventsFeed }, tasks: { state: "tasks_permission_required", feed: tasksFeed } });
assert.match(stale, /Showing the last sync for this window/);
assert.match(stale, /data-cs-schedule-event="ongoing-event"/);
assert.match(stale, /Google Tasks access is required/);
assert.doesNotMatch(stale, /due-today|No Google Tasks due/);
const denied = render({ events: { state: "denied", feed: eventsFeed }, tasks: { state: "connection_required", feed: tasksFeed } });
assert.match(denied, /data-cs-schedule-status="events" data-state="denied"/);
assert.match(denied, /Connect Google Tasks in Calendar/);
assert.doesNotMatch(denied, /ongoing-event|due-today/);
const truncated = render({ tasks: { state: "ready", feed: { ...tasksFeed, tasks: [], truncated: true } } });
assert.match(truncated, /data-cs-schedule-partial="tasks"/);
assert.doesNotMatch(truncated, /No Google Tasks due in this window/);
const wrongWindow = render({ events: { state: "ready", feed: { ...eventsFeed, from: "2026-12-11T06:00:00.000Z" } } });
assert.match(wrongWindow, /Google Calendar is unavailable/);
assert.doesNotMatch(wrongWindow, /ongoing-event/);
assert.match(render({ busy: true }), /data-cs-schedule-refresh disabled>Refreshing/);

console.log("Studio schedule verifies Chicago DST windows, exact date overlaps, source states, and truncated coverage.");
