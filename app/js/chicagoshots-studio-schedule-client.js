import { createProjectCalendarClient, projectCalendarTimeChoices } from "./project-calendar.js?v=phantom-live-20261221-425";
import { studioScheduleWindow } from "./chicagoshots-studio-schedule.js?v=phantom-live-20261221-425";

const REFRESH_MS = 5 * 60 * 1000;
const SCOPE_EVENTS = ["pf:business-switch-start", "pf:session-change", "pagehide"];
const nextDate = day => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
const lane = (state, feed = null) => Object.freeze({ state, feed });

function selectedCalendar(status) {
  if (status.state !== "ready" || status.pending || !status.connection) return null;
  const calendar = status.calendars.find(row => row.id === status.settings.calendarId);
  return calendar ? JSON.stringify([status.connection.email, calendar.id]) : null;
}

function connectionState(status) {
  return status.state === "connected" && status.connection && !status.pending
    ? "calendar_required" : "connection_required";
}

/** A visible Studio mount owns one read attempt for its current workspace and Chicago date window. */
export function createStudioScheduleClient({
  getTenant, getToken = () => "", getSessionId = () => "", getIdentity = () => "",
  isActive = () => true, document: doc = globalThis.document,
  eventTarget = doc?.defaultView ?? globalThis.window, fetcher, onChange = () => {}, now = Date.now,
}) {
  const identity = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity()]);
  const captured = identity();
  const visible = () => !doc?.hidden;
  let stopped = false;
  let denied = false;
  let wasVisible = visible();
  let lastStarted = null;
  let timer = null;
  let flight = null;
  let binding = null;
  let taskBinding = null;
  let midnight;
  let state = newWindow(now());

  function newWindow(at) {
    const window = Object.freeze(studioScheduleWindow(at));
    midnight = projectCalendarTimeChoices(nextDate(window.today) + "T00:00", "America/Chicago")[0].instant;
    return Object.freeze({ window, events: lane("loading"), tasks: lane("loading"), busy: false });
  }

  function inWindow(at) {
    return at >= Date.parse(state.window.from) && at < midnight;
  }

  function publish(changes) {
    state = Object.freeze({ ...state, ...changes });
    onChange(state);
  }

  function scopeCurrent() {
    try {
      return getTenant() === "client-chicagoshots" && isActive() && identity() === captured;
    } catch {
      return false;
    }
  }

  function stopFlight() {
    const previous = flight;
    flight = null;
    previous?.client.destroy();
  }

  function stopTimer() {
    clearTimeout(timer);
    timer = null;
  }

  function stop(notify) {
    if (stopped) return;
    stopped = true;
    doc?.removeEventListener("visibilitychange", onVisibility);
    for (const event of SCOPE_EVENTS) eventTarget?.removeEventListener(event, invalidate);
    eventTarget?.removeEventListener("storage", checkScope);
    clearAuthority(notify);
  }

  function clearAuthority(notify = true) {
    denied = true;
    stopTimer();
    stopFlight();
    binding = null;
    taskBinding = null;
    state = Object.freeze({ ...state, events: lane("denied"), tasks: lane("denied"), busy: false });
    if (notify) onChange(state);
  }

  function invalidate() {
    stop(true);
  }

  function checkScope() {
    if (!stopped && !scopeCurrent()) invalidate();
    return !stopped;
  }

  function scheduleNext() {
    stopTimer();
    if (stopped || denied || !visible() || lastStarted === null) return;
    const next = flight ? midnight : Math.min(midnight, lastStarted + REFRESH_MS);
    timer = setTimeout(() => { void refresh(); }, Math.max(1, next - now()));
    timer?.unref?.();
  }

  function canApply(attempt) {
    if (flight !== attempt || !checkScope() || !visible()) return false;
    if (inWindow(now())) return true;
    void refresh();
    return false;
  }

  function acceptStatus(attempt, status) {
    if (!canApply(attempt)) return false;
    if (!status.canManage) {
      clearAuthority();
      return false;
    }
    attempt.account = status.pending ? null : status.connection?.email ?? null;
    if (!attempt.account || taskBinding !== attempt.account) {
      taskBinding = null;
      if (state.tasks.feed) publish({ tasks: lane("unavailable") });
    }
    return true;
  }

  async function readStatus(attempt) {
    const status = await attempt.client.load();
    return acceptStatus(attempt, status) ? status : null;
  }

  async function readEvents(attempt, initialStatus) {
    const { client, window } = attempt;
    for (let retry = 0; retry <= 1; retry++) {
      try {
        const status = await (retry === 0 ? initialStatus : readStatus(attempt));
        if (!status || !canApply(attempt)) return;
        const selected = selectedCalendar(status);
        if (!selected) {
          binding = null;
          publish({ events: lane(connectionState(status)) });
          return;
        }
        if (binding !== selected) {
          binding = selected;
          if (state.events.feed) publish({ events: lane("loading") });
        }
        const result = await client.events(window.from, window.to, status.version);
        if (!acceptStatus(attempt, result)) return;
        const confirmed = selectedCalendar(result);
        if (confirmed !== selected || result.version < status.version) {
          binding = null;
          publish({ events: lane(confirmed ? "unavailable" : connectionState(result)) });
          return;
        }
        publish({ events: lane("ready", result.eventFeed) });
        return;
      } catch (error) {
        if (!canApply(attempt)) return;
        if (["PROJECT_CALENDAR_CONNECTION_REQUIRED", "PROJECT_CALENDAR_SETUP_REQUIRED",
          "PROJECT_CALENDAR_PROVIDER_AUTHORITY"].includes(error.code)) {
          binding = null;
          publish({ events: lane("connection_required") });
          return;
        }
        // The independent Tasks read can refresh the grant and advance the saved Calendar version.
        if (retry === 0 && error.status === 409) continue;
        publish({ events: lane("unavailable", state.events.feed) });
        return;
      }
    }
  }

  async function readTasks(attempt, force, initialStatus) {
    try {
      await initialStatus;
    } catch {
      // When Calendar status can't be verified, a fresh Tasks response can still stand on its own.
      // Cached results cannot be attributed to the current Google account in that case.
      if (!canApply(attempt)) return;
      taskBinding = null;
      if (state.tasks.feed) publish({ tasks: lane("loading") });
    }
    if (!canApply(attempt)) return;
    const account = attempt.account;
    try {
      const feed = await attempt.client.dueTasks(force);
      if (!canApply(attempt)) return;
      // The native Tasks window includes an extra date. The Studio renderer uses its shorter window.
      if (account === attempt.account && feed.today === attempt.window.today &&
          feed.through === nextDate(attempt.window.through)) {
        taskBinding = feed.state === "ready" ? account : null;
        publish({ tasks: lane(feed.state, feed.state === "ready" ? feed : null) });
      } else {
        publish({ tasks: lane("unavailable", attempt.account && taskBinding === attempt.account ? state.tasks.feed : null) });
      }
    } catch (error) {
      if (!canApply(attempt)) return;
      if (["PROJECT_CALENDAR_CONNECTION_REQUIRED", "PROJECT_CALENDAR_SETUP_REQUIRED",
        "PROJECT_CALENDAR_PROVIDER_AUTHORITY"].includes(error.code)) {
        taskBinding = null;
        publish({ tasks: lane("connection_required") });
      } else {
        publish({ tasks: lane("unavailable", attempt.account && taskBinding === attempt.account ? state.tasks.feed : null) });
      }
    }
  }

  function refresh({ force = false } = {}) {
    if (!checkScope() || !visible() || (denied && !force)) return Promise.resolve(state);
    denied = false;
    if (!getToken()) {
      stopTimer();
      stopFlight();
      publish({ events: lane("sign_in_required"), tasks: lane("sign_in_required"), busy: false });
      return Promise.resolve(state);
    }
    const at = now();
    if (!inWindow(at)) {
      stopFlight();
      lastStarted = null;
      binding = null;
      taskBinding = null;
      state = newWindow(at);
    }
    if (flight) return flight.promise;
    if (!force && lastStarted !== null && at >= lastStarted && at - lastStarted < REFRESH_MS) {
      scheduleNext();
      return Promise.resolve(state);
    }

    lastStarted = at;
    const attempt = { window: state.window };
    attempt.client = createProjectCalendarClient({
      getTenant, getToken, getSessionId, getIdentity, fetcher, eventTarget,
      isActive: () => flight === attempt && visible() && scopeCurrent(),
      onInvalidate: reason => {
        if (flight !== attempt) return;
        if (!scopeCurrent()) invalidate();
        else if (reason.kind === "authority") clearAuthority();
        else if (!visible()) onVisibility();
        else invalidate();
      },
    });
    flight = attempt;
    const initialStatus = readStatus(attempt);
    attempt.promise = Promise.allSettled([readEvents(attempt, initialStatus), readTasks(attempt, force, initialStatus)]).then(() => {
      if (flight === attempt) {
        stopFlight();
        publish({ busy: false });
        scheduleNext();
      }
      return state;
    });
    publish({ busy: true });
    scheduleNext();
    return attempt.promise;
  }

  function onVisibility() {
    const next = visible();
    if (next === wasVisible || !checkScope()) return;
    wasVisible = next;
    if (next) {
      lastStarted = null;
      void refresh();
    } else {
      stopTimer();
      stopFlight();
      if (state.busy) publish({ busy: false });
    }
  }

  doc?.addEventListener("visibilitychange", onVisibility);
  for (const event of SCOPE_EVENTS) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", checkScope);
  return {
    refresh,
    destroy: () => stop(false),
    getState: () => { checkScope(); return state; },
  };
}
