import {renderWorkspaceCalendarTasks, workspaceCalendarTaskLabel} from './workspace-calendar-tasks.js?v=phantom-live-20261212-301';
import {renderDueTaskNotifications} from './due-task-notifications.js?v=phantom-live-20261212-301';
import {createProjectCalendarClient, renderProjectCalendarConnection, projectCalendarTimeChoices} from './project-calendar.js?v=phantom-live-20261212-301';
import {projectOwnerEscape as esc} from './project-owner-client.js?v=phantom-live-20261212-301';

const mounted = new WeakMap();
const scopeEvents = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const syncInterval = 5 * 60 * 1000;
const chicago = 'America/Chicago';
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const validDay = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
const utcDay = day => new Date(day + 'T12:00:00Z');
const offsetDay = (day, amount) => new Date(utcDay(day).getTime() + amount * 86400000).toISOString().slice(0, 10);
const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function zonedDay(instant, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function workspaceCalendarMonth(month, zone = chicago) {
  const first = month + '-01';
  if (!validDay(first)) throw new Error('Choose a valid month.');
  const next = utcDay(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = next.toISOString().slice(0, 10);
  const start = offsetDay(first, -utcDay(first).getUTCDay());
  const days = Array.from({ length: 42 }, (_, index) => offsetDay(start, index));
  const [from, to] = [first, last].map(day => projectCalendarTimeChoices(day + 'T00:00', zone));
  if (from.length !== 1 || to.length !== 1) throw new Error('This calendar month has an unsupported midnight transition.');
  return { month, first, last, days, from: new Date(from[0].instant).toISOString(),
    to: new Date(to[0].instant).toISOString(), label: monthLabel.format(utcDay(first)) };
}

export function workspaceCalendarItems(feed, tasks, month, zone = chicago) {
  const events = (feed?.events ?? []).map(event => ({
    ...event, source: 'google',
    day: event.allDay ? event.start : zonedDay(event.start, zone),
    endDay: event.allDay ? event.end : offsetDay(zonedDay(Date.parse(event.end) - 1, zone), 1),
  }));
  const due = (tasks ?? []).map(task => ({
    ...task, source: 'task', day: task.dueDate, endDay: offsetDay(task.dueDate, 1),
  }));
  return [...events, ...due].filter(row => row.day < month.last && row.endDay > month.first)
    .sort((a, b) => a.day.localeCompare(b.day) || (a.start || '').localeCompare(b.start || '') ||
      a.title.localeCompare(b.title));
}

function loadStyles(root) {
  const doc = root.ownerDocument;
  if (!doc.head) return;
  for (const name of ['workspace-calendar', 'project-calendar', 'project-review']) {
    const href = new URL(`../${name}.css?v=phantom-live-20261212-301`, import.meta.url).href;
    if ([...doc.head.querySelectorAll('link[rel=stylesheet]')].some(link => link.href === href)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    doc.head.append(link);
  }
}

export function renderWorkspaceCalendar(root, options) {
  mounted.get(root)?.destroy();
  loadStyles(root);
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const target = options.eventTarget ?? win;
  const scope = () => JSON.stringify([options.getTenant(), options.getToken?.(),
    options.getSessionId?.(), options.getIdentity?.()]);
  const captured = scope();
  const wallClock = () => options.now?.() ?? Date.now();
  let disposed = false, client, connection, tasks, notifications;
  let native = null, verified = false, connectionFailed = false;
  let snapshot = null, eventAttempt = null, tasksAttempt = null, failure = null, syncing = false;
  let month, selected, shownRange, view = 'month';
  const active = () => !disposed && mounted.get(root) === controller && (options.isActive?.() ?? true) && scope() === captured;

  const controller = {
    active,
    update: () => paint(),
    refresh: syncNow,
    destroy() {
      if (disposed) return;
      disposed = true;
      win?.clearInterval(timer);
      target?.removeEventListener('focus', resume);
      doc.removeEventListener('visibilitychange', resume);
      doc.removeEventListener('pointerdown', outsideSettings);
      root.removeEventListener('keydown', settingsKey);
      scopeEvents.forEach(event => target?.removeEventListener(event, controller.destroy));
      client?.destroy();
      connection?.destroy();
      notifications?.destroy();
      tasks?.destroy();
      snapshot = native = null;
      if (mounted.get(root) === controller) {
        mounted.delete(root);
        root.replaceChildren();
      }
    },
  };
  mounted.set(root, controller);
  root.innerHTML = `
    <section class="workspace-calendar" data-workspace-calendar aria-label="Google Calendar">
      <header class="wcal-heading">
        <div class="wcal-navigation">
          <h1 data-wcal-month></h1>
          <div class="wcal-month-controls">
            <button type="button" class="wcal-icon-button" data-wcal-prev aria-label="Previous month">‹</button>
            <button type="button" class="wcal-icon-button" data-wcal-next aria-label="Next month">›</button>
            <button type="button" class="wcal-label-button" data-wcal-today>Today</button>
          </div>
        </div>
        <div class="wcal-header-actions">
          <div class="wcal-view-choice" role="group" aria-label="Calendar view">
            <button type="button" class="wcal-label-button" data-wcal-view="month" aria-pressed="true">Month</button>
            <button type="button" class="wcal-label-button" data-wcal-view="agenda" aria-pressed="false">Agenda</button>
          </div>
          <div class="wcal-sync-control">
            <button type="button" class="wcal-icon-button wcal-status" data-wcal-status data-state="yellow"
                aria-label="Google Calendar settings" aria-describedby="wcal-sync-tooltip"
                aria-controls="wcal-settings" aria-expanded="false"><span aria-hidden="true"></span></button>
            <span id="wcal-sync-tooltip" class="wcal-tooltip" data-wcal-tooltip role="tooltip"></span>
          </div>
        </div>
        <div class="wcal-settings" data-wcal-settings id="wcal-settings" aria-label="Google Calendar settings" hidden>
          <div class="wcal-settings-header">
            <h2>Google sync</h2>
            <button type="button" class="wcal-label-button" data-wcal-sync-now hidden>Sync now</button>
          </div>
          <p class="wcal-settings-status" data-wcal-settings-status></p>
          <div data-wcal-connection-mount></div>
          <div data-wcal-task-mount></div>
        </div>
      </header>
      <div data-wcal-body></div>
    </section>`;
  const find = selector => root.querySelector(selector);
  const body = find('[data-wcal-body]');
  const status = find('[data-wcal-status]');
  const settings = find('[data-wcal-settings]');
  const syncNowButton = find('[data-wcal-sync-now]');
  const currentZone = () => native?.calendars.find(row => row.id === native.settings.calendarId)?.timezone || chicago;
  const today = () => zonedDay(wallClock(), currentZone());
  const connectionKey = value => value?.canManage && value.connection
    ? JSON.stringify([value.connection.email, value.settings.calendarId,
        value.calendars.find(row => row.id === value.settings.calendarId)?.timezone])
    : null;
  const taskKey = value => JSON.stringify([value?.canManage, value?.setup.configured,
    value?.connection?.email, value?.pending?.attemptId]);
  function bounds() {
    const zone = currentZone();
    if (shownRange?.month === month && shownRange.zone === zone) return shownRange.range;
    let range = null;
    try { range = workspaceCalendarMonth(month, zone); } catch { /* The status dot explains an unsupported range. */ }
    shownRange = { month, zone, range };
    return range;
  }
  const calendarKey = (range = bounds()) => range && JSON.stringify([connectionKey(native), range.from, range.to]);
  const selectedFeed = key => snapshot?.key === key ? snapshot.feed : null;
  const canRead = () => verified && native?.canManage && !native.pending;
  const canReadEvents = () => canRead() && native.state === 'ready';
  const expired = (attempt, key, now) => attempt?.key !== key || now - attempt.at >= syncInterval;

  function invalidate(reason) {
    if (disposed || mounted.get(root) !== controller) return;
    const current = active();
    controller.destroy();
    if (!current) return;
    if (reason?.kind === 'authority') options.onDenied?.(reason);
    else options.onInvalidate?.(reason);
  }
  const shared = { ...options, isActive: active,
    onDenied: reason => invalidate({ ...reason, kind: 'authority' }), onInvalidate: invalidate };

  function showSettings(open) {
    settings.hidden = !open;
    status.setAttribute('aria-expanded', String(open));
  }
  function outsideSettings(event) {
    if (!settings.hidden && !settings.contains(event.target) && !status.contains(event.target)) showSettings(false);
  }
  function settingsKey(event) {
    if (event.key !== 'Escape' || settings.hidden) return;
    event.preventDefault();
    showSettings(false);
    status.focus();
  }
  function openTaskConnection() {
    showSettings(true);
    if (connection.canConnectTasks()) void connection.connectTasks();
  }

  function syncStatus(key, visibleFeed) {
    if (connectionFailed) return [visibleFeed ? 'yellow' : 'red', 'Google Calendar connection could not be checked.'];
    if (!verified || native.pending) return ['yellow', 'Checking Google Calendar connection.'];
    if (!native.canManage) return ['red', 'Workspace manager access is required.'];
    if (!native.connection) return ['red', 'Google Calendar is disconnected. Open settings to connect.'];
    if (!native.settings.calendarId) return ['yellow', 'Choose a Google calendar in settings.'];
    if (failure?.key === key) return [visibleFeed ? 'yellow' : 'red', failure.message];
    if (visibleFeed?.truncated) return ['yellow', 'Showing part of this month’s Google events.'];
    if (!visibleFeed) return ['yellow', 'Syncing this month with Google Calendar.'];
    if (tasks?.getFailed()) return ['yellow', 'Calendar synced. Google Tasks could not be refreshed.'];
    const dueState = tasks?.getDueState();
    if (dueState === 'loading') return ['yellow', 'Calendar synced. Checking Google Tasks.'];
    if (dueState === 'connection_required') return ['yellow', 'Calendar synced. Connect Google Tasks in settings.'];
    if (dueState === 'tasks_permission_required') return ['yellow', 'Calendar synced. Approve Google Tasks in settings.'];
    if (tasks?.getFeed()?.truncated) return ['yellow', 'Calendar synced. Showing part of your Google Tasks.'];
    const checkedAt = new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: currentZone(),
    }).format(new Date(visibleFeed.observedAt));
    return ['green', `Synced with Google Calendar · ${checkedAt}`];
  }

  function eventRow(row, clock) {
    const text = row.source === 'task' ? workspaceCalendarTaskLabel(row) : row.title;
    const rowTime = row.source === 'task' ? 'Task' : row.allDay ? 'All day' :
      clock.format(new Date(row.start)) + ' – ' + clock.format(new Date(row.end));
    const name = row.htmlLink
      ? `<a href="${esc(row.htmlLink)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`
      : esc(text);
    return `<li class="wcal-item wcal-${row.source}"><span class="wcal-item-kind">${esc(rowTime)}</span>
      <div><strong>${name}</strong>${row.location ? `<span>${esc(row.location)}</span>` : ''}</div></li>`;
  }

  function paint() {
    if (!active()) return;
    const todayStamp = today();
    month ??= todayStamp.slice(0, 7);
    selected ??= todayStamp;
    const focusedDay = body.contains(doc.activeElement) ? doc.activeElement.dataset.wcalDay : null;
    const range = bounds();
    const key = calendarKey(range);
    const visibleFeed = selectedFeed(key);
    const dueFeed = tasks?.getFeed();
    const [signal, details] = range ? syncStatus(key, visibleFeed) :
      ['red', 'This month could not load in the selected calendar’s time zone.'];
    status.dataset.state = signal;
    find('[data-wcal-tooltip]').textContent = details;
    find('[data-wcal-settings-status]').textContent = details;
    syncNowButton.hidden = !native?.canManage || (!native.connection && !connectionFailed);
    syncNowButton.disabled = syncing;
    find('[data-wcal-month]').textContent = range?.label ?? monthLabel.format(utcDay(month + '-01'));
    if (!range) {
      body.replaceChildren();
      return;
    }
    root.querySelectorAll('[data-wcal-view]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.wcalView === view));
    });
    const items = workspaceCalendarItems(visibleFeed, dueFeed?.tasks, range, currentZone());
    const itemsOn = day => items.filter(row => row.day <= day && row.endDay > day);
    const clock = new Intl.DateTimeFormat(undefined, { timeZone: currentZone(), hour: 'numeric', minute: '2-digit' });
    const selectedItems = itemsOn(selected);
    const list = rows => `<ul>${rows.map(row => eventRow(row, clock)).join('')}</ul>`;
    const agenda = day => `<section class="wcal-agenda"${view === 'month' ? ' tabindex="0"' : ''} aria-label="${esc(dateLabel.format(utcDay(day)))}">
      <h2>${esc(dateLabel.format(utcDay(day)))}</h2>${list(itemsOn(day))}</section>`;
    const cell = day => {
      const rows = itemsOn(day);
      const label = dateLabel.format(utcDay(day)) + (rows.length ? `, ${rows.length} items` : '');
      const outside = day.slice(0, 7) !== month;
      return `<button type="button" class="wcal-day${outside ? ' is-outside' : ''}${day === todayStamp ? ' is-today' : ''}"
        data-wcal-day="${day}" aria-label="${esc(label)}" aria-pressed="${day === selected}" ${day === todayStamp ? 'aria-current="date"' : ''}>
        <b>${Number(day.slice(-2))}</b>
        <span class="wcal-day-items" aria-hidden="true">${rows.slice(0, 2).map(row =>
          `<span class="wcal-day-item wcal-${row.source}">${esc(row.source === 'task' ? workspaceCalendarTaskLabel(row, false) : row.title)}</span>`
        ).join('')}${rows.length > 2 ? `<span class="wcal-overflow">+${rows.length - 2} more</span>` : ''}</span>
        ${rows.length ? `<span class="wcal-day-count" aria-hidden="true">${rows.length}</span>` : ''}
      </button>`;
    };
    body.innerHTML = view === 'month'
      ? `<div class="wcal-weekdays" aria-hidden="true">${weekdays.map(label => `<span>${label}</span>`).join('')}</div>
         <div class="wcal-days" role="group" aria-label="${esc(range.label)} dates">${range.days.map(cell).join('')}</div>
         ${selectedItems.length ? agenda(selected) : ''}`
      : `<div class="wcal-agenda-list" role="region" aria-label="Monthly agenda" tabindex="0">${range.days.filter(day => day >= range.first && day < range.last && itemsOn(day).length).map(agenda).join('') ||
          (visibleFeed && !visibleFeed.truncated ? '<p class="wcal-empty">Nothing scheduled this month.</p>' : '')}</div>`;
    if (focusedDay) find(`[data-wcal-day="${focusedDay}"]`)?.focus({ preventScroll: true });
  }

  function selectDay(day) {
    if (day.slice(0, 7) !== month) {
      navigate(day);
    } else {
      selected = day;
      paint();
    }
    find(`[data-wcal-day="${day}"]`)?.focus({ preventScroll: true });
  }
  function navigate(day) {
    selected = day;
    month = day.slice(0, 7);
    paint();
    void sync();
  }
  function moveMonth(amount) {
    const first = utcDay(month + '-01');
    first.setUTCMonth(first.getUTCMonth() + amount);
    navigate(first.toISOString().slice(0, 10));
  }

  async function fetchEvents(range, key, version) {
    const result = await client.events(range.from, range.to, version);
    if (!active() || !canReadEvents() || calendarKey() !== key ||
        connectionKey(result) !== connectionKey(native)) return;
    snapshot = { key, feed: result.eventFeed };
    failure = null;
    if (result.version !== version) await connection.refresh();
  }

  async function sync(forceTasks = false) {
    if (!active() || doc.hidden || syncing || !canRead()) return;
    const now = wallClock(), binding = taskKey(native), range = bounds(), key = calendarKey(range);
    const fetchMonth = range && canReadEvents() && expired(eventAttempt, key, now);
    const fetchTasks = expired(tasksAttempt, binding, now);
    if (!fetchMonth && !fetchTasks) return;
    syncing = true;
    try {
      if (fetchMonth) {
        eventAttempt = { key, at: now };
        const version = native.version;
        try {
          try {
            await fetchEvents(range, key, version);
          } catch (error) {
            if (error.status !== 409 || !active() || calendarKey() !== key) throw error;
            await connection.refresh();
            if (!active() || !canReadEvents() || calendarKey() !== key) return;
            if (native.version === version) throw error;
            await fetchEvents(range, key, native.version);
          }
        } catch {
          if (active() && canReadEvents() && calendarKey() === key) {
            failure = { key, message: selectedFeed(key)
              ? 'Google Calendar refresh failed. Showing your last sync.'
              : 'Google Calendar could not sync this month. Open settings to retry.' };
          }
        }
      }
      if (fetchTasks && active() && !doc.hidden && canRead() && taskKey(native) === binding &&
          (!fetchMonth || calendarKey() === key)) {
        tasksAttempt = { key: binding, at: now };
        await tasks.refresh(forceTasks);
      }
    } finally {
      syncing = false;
      if (active()) {
        paint();
        if (canRead() && (calendarKey() !== key || taskKey(native) !== binding || (!eventAttempt && fetchMonth))) void sync();
      }
    }
  }

  async function syncNow() {
    if (syncing || !active()) return;
    eventAttempt = tasksAttempt = null;
    if (!verified) await connection.refresh();
    await sync(true);
  }

  const resume = () => { if (!doc.hidden) void sync(); };
  status.addEventListener('click', () => showSettings(settings.hidden));
  syncNowButton.addEventListener('click', syncNow);
  root.addEventListener('keydown', settingsKey);
  doc.addEventListener('pointerdown', outsideSettings);
  doc.addEventListener('visibilitychange', resume);
  target?.addEventListener('focus', resume);
  scopeEvents.forEach(event => target?.addEventListener(event, controller.destroy));
  find('[data-wcal-prev]').addEventListener('click', () => moveMonth(-1));
  find('[data-wcal-next]').addEventListener('click', () => moveMonth(1));
  find('[data-wcal-today]').addEventListener('click', () => navigate(today()));
  root.querySelectorAll('[data-wcal-view]').forEach(button => button.addEventListener('click', () => {
    view = button.dataset.wcalView;
    paint();
  }));
  body.addEventListener('click', event => {
    const day = event.target.closest('[data-wcal-day]')?.dataset.wcalDay;
    if (day) selectDay(day);
  });
  body.addEventListener('keydown', event => {
    const day = event.target.closest('[data-wcal-day]')?.dataset.wcalDay;
    const amount = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!day || !amount) return;
    event.preventDefault();
    selectDay(offsetDay(day, amount));
  });
  const timer = win?.setInterval(resume, 30000);

  client = createProjectCalendarClient(shared);
  tasks = renderWorkspaceCalendarTasks(find('[data-wcal-task-mount]'), {
    isActive: active, loadTasks: client.dueTasks, onConnect: openTaskConnection, onRefresh: syncNow,
    onStateChanged() { notifications?.update(); paint(); },
  });
  connection = renderProjectCalendarConnection(find('[data-wcal-connection-mount]'), {
    ...shared,
    onReadError() {
      if (!active()) return;
      connectionFailed = true;
      tasksAttempt = null;
      tasks.setCalendarStatus(null, true);
      paint();
    },
    onStatusChanged(value) {
      if (!active()) return;
      verified = Boolean(value);
      if (value) {
        const changed = connectionKey(native) !== connectionKey(value);
        if (changed || !value.canManage) snapshot = failure = eventAttempt = null;
        if (taskKey(native) !== taskKey(value)) tasksAttempt = null;
        native = value;
        connectionFailed = false;
      }
      tasks.setCalendarStatus(value, connectionFailed);
      if (value?.canManage && !notifications) {
        notifications = renderDueTaskNotifications(tasks.notificationMount, {
          ...shared, getDueState: tasks.getDueState,
        });
      } else if (value && !value.canManage) {
        notifications?.destroy();
        notifications = null;
      }
      paint();
      if (value) void sync();
    },
  });
  paint();
  return controller;
}
