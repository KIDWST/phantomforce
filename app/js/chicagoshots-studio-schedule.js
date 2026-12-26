import { projectCalendarTimeChoices } from "./project-calendar.js?v=phantom-live-20261226-447";
import { projectOwnerEscape as esc } from "./project-owner-client.js?v=phantom-live-20261226-447";
import { workspaceCalendarTaskLabel } from "./workspace-calendar-tasks.js?v=phantom-live-20261226-447";

const CHICAGO = "America/Chicago";
const LOOKAHEAD_DAYS = 5;
const DAYS = LOOKAHEAD_DAYS + 1;
const PREVIEW_LIMIT = 2;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const chicagoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: CHICAGO, year: "numeric", month: "2-digit", day: "2-digit",
});
const dateRange = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const clock = new Intl.DateTimeFormat(undefined, { timeZone: CHICAGO, hour: "numeric", minute: "2-digit" });

const utcDay = day => new Date(day + "T12:00:00Z");
const validDay = day => typeof day === "string" && DATE.test(day) && Number.isFinite(Date.parse(day)) &&
  utcDay(day).toISOString().slice(0, 10) === day;

function localDay(instant) {
  const parts = Object.fromEntries(chicagoDate.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shiftDay(day, amount) {
  const shifted = utcDay(day);
  shifted.setUTCDate(shifted.getUTCDate() + amount);
  return shifted.toISOString().slice(0, 10);
}

function midnight(day) {
  const choices = projectCalendarTimeChoices(day + "T00:00", CHICAGO);
  if (choices.length !== 1) throw new Error("This Chicago calendar day has an unsupported midnight transition.");
  return new Date(choices[0].instant).toISOString();
}

export function studioScheduleWindow(now = Date.now()) {
  const today = localDay(now);
  return {
    today,
    through: shiftDay(today, LOOKAHEAD_DAYS),
    from: midnight(today),
    to: midnight(shiftDay(today, LOOKAHEAD_DAYS + 1)),
  };
}

function eventSource(source, window) {
  const feed = source?.feed;
  return ["ready", "unavailable"].includes(source?.state) && Array.isArray(feed?.events) &&
    feed.from === window.from && feed.to === window.to ? feed : null;
}

function taskSource(source, window) {
  const feed = source?.feed;
  return ["ready", "unavailable"].includes(source?.state) && Array.isArray(feed?.tasks) &&
    feed.state === "ready" && feed.today === window.today &&
    validDay(feed.through) && feed.through >= window.through ? feed : null;
}

function eventSpan(event, now) {
  if (event.allDay) {
    if (!validDay(event.start) || !validDay(event.end) || event.end <= event.start) return null;
    return { first: event.start, last: shiftDay(event.end, -1), ongoing: false };
  }
  const start = Date.parse(event.start), end = Date.parse(event.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= now) return null;
  return { first: localDay(start), last: localDay(end - 1), start, end, ongoing: start <= now };
}

function groupedSchedule(window, events, tasks, now) {
  const groups = new Map(Array.from({ length: DAYS }, (_, index) => [shiftDay(window.today, index), []]));
  let eventCount = 0;
  for (const event of events?.events ?? []) {
    const span = eventSpan(event, now);
    if (!span) continue;
    const day = span.first < window.today ? window.today : span.first;
    const rows = groups.get(day);
    if (rows && day <= span.last) {
      rows.push({ type: "event", event, ...span });
      eventCount++;
    }
  }
  let taskCount = 0;
  for (const task of tasks?.tasks ?? []) {
    const rows = groups.get(task.dueDate);
    if (rows) {
      rows.push({ type: "task", task });
      taskCount++;
    }
  }
  for (const rows of groups.values()) {
    rows.sort((a, b) => {
      if (a.type !== b.type) return a.type === "event" ? -1 : 1;
      if (a.type === "task") return a.task.title.localeCompare(b.task.title);
      return (a.start ?? -Infinity) - (b.start ?? -Infinity) || a.event.title.localeCompare(b.event.title);
    });
  }
  return { groups, eventCount, taskCount };
}

function eventTime(row, day, today) {
  const spansDays = row.first !== row.last;
  const lastLabel = dateRange.format(utcDay(row.last));
  if (row.event.allDay) return spansDays ? "All day · through " + lastLabel : "All day";
  const inProgress = row.ongoing && day === today;
  const start = clock.format(new Date(row.start));
  const endAtMidnight = localDay(row.end) !== row.last;
  const end = endAtMidnight ? "midnight" : clock.format(new Date(row.end));
  if (spansDays) {
    const until = endAtMidnight ? "through " + lastLabel : "until " + lastLabel + ", " + end;
    return (inProgress ? "In progress" : "Starts " + start) + " · " + until;
  }
  return inProgress ? "In progress · until " + end : start + " – " + end;
}

function scheduleRow(row, day, today) {
  if (row.type === "task") {
    const task = row.task;
    const title = workspaceCalendarTaskLabel({ ...task, shortForm: task.shortForm ?? null, longForm: task.longForm ?? null }, false);
    return `<li data-cs-schedule-task="${esc(task.id)}"><span class="cs-schedule-row-meta">To-do</span><strong>${esc(title)}</strong></li>`;
  }
  const { event } = row;
  return `<li data-cs-schedule-event="${esc(event.id)}"${row.ongoing && day === today ? " data-cs-schedule-ongoing" : ""}>
    <span class="cs-schedule-row-meta">${esc(eventTime(row, day, today))}</span>
    <strong>${esc(event.title.trim() || "Untitled event")}</strong>
    ${event.location ? `<span class="cs-schedule-location">${esc(event.location)}</span>` : ""}
  </li>`;
}

function coverage(kind, source, feed, count) {
  const events = kind === "events";
  const name = events ? "Google Calendar" : "Google Tasks";
  const state = source?.state ?? "loading";
  const notices = {
    loading: `Checking ${name}…`,
    sign_in_required: `Sign in again to see your ${events ? "Google Calendar" : "Google Tasks"}.`,
    connection_required: `Connect ${name} in Calendar.`,
    calendar_required: "Choose a Google calendar in Calendar.",
    tasks_permission_required: "Google Tasks access is required. Open Calendar to approve access.",
    unavailable: feed ? `${name} couldn’t refresh. Showing the last sync for this window.` : `${name} ${events ? "is" : "are"} unavailable.`,
    denied: `${name} access is restricted for this workspace.`,
  };
  const empty = events ? "No upcoming Google Calendar events in this window." : "No Google Tasks due in this window.";
  const fromFeed = state === "ready" && feed;
  const displayState = state === "ready" && !fromFeed ? "unavailable" : state;
  const text = fromFeed ? ((!count && !feed.truncated) ? empty : "") : (notices[displayState] || notices.unavailable);
  if (!text && !feed?.truncated) return "";
  return `<div data-cs-schedule-status="${kind}" data-state="${esc(displayState)}">
    ${text ? `<p>${esc(text)}</p>` : ""}
    ${feed?.truncated ? `<p data-cs-schedule-partial="${kind}">Showing part of ${events ? "your Google Calendar events" : "your Google Tasks"}.</p>` : ""}
  </div>`;
}

export function renderStudioSchedule({ window, events, tasks, busy = false } = {}, { now = Date.now() } = {}) {
  const range = window ?? studioScheduleWindow(now);
  const calendar = eventSource(events, range);
  const todo = taskSource(tasks, range);
  const { groups, eventCount, taskCount } = groupedSchedule(range, calendar, todo, Number(new Date(now)));
  const populated = [...groups].filter(([, rows]) => rows.length);
  const sourceNotices = coverage("events", events, calendar, eventCount) + coverage("tasks", tasks, todo, taskCount);
  return `<section class="cs-schedule" data-cs-schedule aria-label="Next 5 days">
    <div class="cs-schedule-heading">
      <div><h2>Next 5 days</h2><p>${esc(dateRange.formatRange(utcDay(range.today), utcDay(range.through)))} · Chicago time</p></div>
      <div class="cs-schedule-actions">
        <button type="button" class="cs-button" data-cs-schedule-refresh ${busy ? "disabled" : ""}>${busy ? "Refreshing…" : "Refresh"}</button>
        <button type="button" class="cs-button" data-cs-schedule-calendar>Open Calendar</button>
      </div>
    </div>
    ${sourceNotices ? `<div class="cs-schedule-coverage" role="status">${sourceNotices}</div>` : ""}
    ${populated.length ? `<div class="cs-schedule-days">${populated.map(([day, rows]) => {
      const shown = rows.slice(0, PREVIEW_LIMIT), overflow = rows.slice(PREVIEW_LIMIT);
      return `<div class="cs-schedule-day" data-cs-schedule-day="${esc(day)}">
        <h3><time datetime="${esc(day)}">${esc(day === range.today ? "Today, " + dateRange.format(utcDay(day)) : weekday.format(utcDay(day)))}</time></h3>
        <ul>${shown.map(row => scheduleRow(row, day, range.today)).join("")}</ul>
        ${overflow.length ? `<details><summary>Show ${overflow.length} more</summary><ul>${overflow.map(row => scheduleRow(row, day, range.today)).join("")}</ul></details>` : ""}
      </div>`;
    }).join("")}</div>` : ""}
  </section>`;
}
