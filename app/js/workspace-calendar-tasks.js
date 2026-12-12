import {projectOwnerEscape as esc} from './project-owner-client.js?v=phantom-live-20261212-297';

const shortDueDate = new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', timeZone: 'UTC',
});
const checkedAt = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZone: 'America/Chicago',
});

function countMarkup(count, abbreviation, label) {
  if (count === null) return '';
  return '<span class="wcal-task-count"><span aria-hidden="true">' + count + abbreviation +
    '</span><span class="business-sr-only">' + count + ' ' + label + '</span></span>';
}

function displayTitle(task) {
  const safeSuffix = /(?:\s+\d{1,4}\s*(?:SF|LF))+\s*$/iu.exec(task.title);
  if (!safeSuffix) return task.title;
  const suffixAgrees = [...safeSuffix[0].matchAll(/(\d{1,4})\s*(SF|LF)/giu)].every(([, count, format]) =>
    Number(count) === (format.toUpperCase() === 'SF' ? task.shortForm : task.longForm));
  return suffixAgrees ? task.title.slice(0, safeSuffix.index) : task.title;
}

function taskMarkup(task) {
  const left = task.daysLeft;
  const days = left === 0 ? 'Today' : left === 1 ? '1 day' : left + ' days';
  return '<li class="wcal-task-row"><span class="wcal-task-title">' + esc(displayTitle(task)) + '</span>' +
    countMarkup(task.shortForm, 'SF', 'short form') + countMarkup(task.longForm, 'LF', 'long form') +
    '<time class="wcal-task-due" datetime="' + task.dueDate + '" title="' +
    esc(shortDueDate.format(new Date(task.dueDate + 'T00:00Z'))) + '">(' + days + ')</time></li>';
}

export function renderWorkspaceCalendarTasks(root, options) {
  root.innerHTML = `
    <section class="wcal-tasks" data-wcal-tasks aria-labelledby="wcal-tasks-heading">
      <header class="wcal-tasks-heading">
        <div><h2 id="wcal-tasks-heading">To-do</h2><p class="business-muted">Google Tasks due today through the next 5 days</p></div>
        <button type="button" class="business-button" data-wcal-refresh-tasks hidden>Refresh tasks</button>
      </header>
      <div data-wcal-task-list-region>
        <p class="wcal-task-status business-muted" data-wcal-task-status role="status"></p>
        <ul class="wcal-task-list" data-wcal-task-list hidden></ul>
        <button type="button" class="business-button business-button-primary" data-wcal-connect-tasks hidden>Connect Google Tasks</button>
      </div>
      <div data-wcal-notifications-mount></div>
    </section>`;

  const listRegion = root.querySelector('[data-wcal-task-list-region]');
  const status = root.querySelector('[data-wcal-task-status]');
  const list = root.querySelector('[data-wcal-task-list]');
  const refresh = root.querySelector('[data-wcal-refresh-tasks]');
  const connect = root.querySelector('[data-wcal-connect-tasks]');
  const notifications = root.querySelector('[data-wcal-notifications-mount]');
  let calendar = null;
  let result = null;
  let pending = false;
  let failed = false;
  let checkedCalendarFailed = false;
  let disposed = false;
  let generation = 0;
  let lastState;
  const active = () => !disposed && options.isActive();

  function getDueState() {
    if (!calendar) return checkedCalendarFailed ? 'unavailable' : 'loading';
    if (!calendar.canManage) return 'no_authority';
    if (failed && !result) return 'unavailable';
    return result?.state ?? 'loading';
  }

  function paint() {
    if (!active()) return;
    const state = getDueState();
    refresh.hidden = state !== 'ready' && !(calendar?.canManage && state === 'unavailable');
    refresh.setAttribute('aria-disabled', String(pending));
    refresh.textContent = pending ? 'Refreshing…' : 'Refresh tasks';
    listRegion.setAttribute('aria-busy', String(pending));
    connect.hidden = !['connection_required', 'tasks_permission_required'].includes(state);
    connect.disabled = Boolean(calendar?.pending);
    connect.textContent = state === 'tasks_permission_required' ? 'Allow Google Tasks access' :
      calendar && !calendar.setup.configured ? 'Set up Google connection' : 'Connect Google Tasks';
    notifications.hidden = state === 'no_authority' || !calendar;
    list.hidden = !result?.tasks.length;
    list.innerHTML = (result?.tasks ?? []).map(taskMarkup).join('');
    if (state === 'ready') {
      if (failed) status.textContent = 'Refresh failed. Showing tasks from the last successful check.';
      else if (result.truncated) status.textContent = 'Only part of the task list could be checked.';
      else if (result.tasks.length) status.textContent = 'Checked ' + checkedAt.format(new Date(result.observedAt)) + ' Chicago time';
      else status.textContent = 'No open tasks are due in this window.';
    } else {
      status.textContent = {
        loading: 'Checking your Google Tasks…',
        unavailable: calendar ? 'Google Tasks could not be checked. Refresh to try again.' : 'Google connection could not be checked.',
        no_authority: 'Workspace manager access is required to view this list.',
        connection_required: 'Connect the Google account where you keep your tasks.',
        tasks_permission_required: 'Allow read-only Google Tasks access to show your to-do list.',
      }[state];
    }
    if (lastState !== state) {
      lastState = state;
      options.onStateChanged?.();
    }
  }

  async function load(manual = false) {
    if (!active() || !calendar?.canManage || calendar.pending || pending) return;
    const request = ++generation;
    pending = true;
    failed = false;
    paint();
    try {
      const next = await options.loadTasks(manual);
      if (active() && request === generation) result = next;
    } catch {
      if (active() && request === generation) failed = true;
    } finally {
      if (active() && request === generation) {
        pending = false;
        paint();
      }
    }
  }

  function setCalendarStatus(value, readFailed = false) {
    if (!active()) return;
    if (value && calendar && value.version === calendar.version &&
      value.canManage === calendar.canManage && value.state === calendar.state &&
      value.connection?.email === calendar.connection?.email) return;
    calendar = value;
    checkedCalendarFailed = readFailed;
    generation++;
    result = null;
    pending = false;
    failed = false;
    if (calendar?.canManage && !calendar.pending) void load();
    else paint();
  }

  const refreshTasks = () => void load(true);
  const openConnection = () => options.onConnect?.();
  const resume = () => { if (!root.ownerDocument.hidden) void load(); };
  refresh.addEventListener('click', refreshTasks);
  connect.addEventListener('click', openConnection);
  root.ownerDocument.addEventListener('visibilitychange', resume);
  paint();
  return {
    notificationMount: notifications,
    getDueState,
    setCalendarStatus,
    destroy() {
      disposed = true;
      generation++;
      result = null;
      refresh.removeEventListener('click', refreshTasks);
      connect.removeEventListener('click', openConnection);
      root.ownerDocument.removeEventListener('visibilitychange', resume);
      root.replaceChildren();
    },
  };
}
