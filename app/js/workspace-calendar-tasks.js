const checkedAt = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZone: 'America/Chicago',
});

function displayTitle(task) {
  const safeSuffix = /(?:\s+\d{1,4}\s*(?:SF|LF))+\s*$/iu.exec(task.title);
  if (!safeSuffix) return task.title;
  const suffixAgrees = [...safeSuffix[0].matchAll(/(\d{1,4})\s*(SF|LF)/giu)].every(([, count, format]) =>
    Number(count) === (format.toUpperCase() === 'SF' ? task.shortForm : task.longForm));
  return suffixAgrees ? task.title.slice(0, safeSuffix.index) : task.title;
}

export function workspaceCalendarTaskLabel(task, includeDays = true) {
  const parts = [displayTitle(task)];
  if (task.shortForm !== null) parts.push(task.shortForm + 'SF');
  if (task.longForm !== null) parts.push(task.longForm + 'LF');
  if (includeDays) {
    const left = task.daysLeft;
    parts.push(left === 0 ? '(Today)' : left === 1 ? '(1 day)' : '(' + left + ' days)');
  }
  return parts.join(' ');
}

function authorityKey(calendar) {
  if (!calendar) return '';
  return JSON.stringify([
    calendar.canManage,
    calendar.setup.configured,
    calendar.connection?.email ?? null,
    calendar.pending?.attemptId ?? null,
  ]);
}

export function renderWorkspaceCalendarTasks(root, options) {
  root.innerHTML = [
    '<section class="wcal-task-settings" data-wcal-tasks aria-label="Google Tasks">',
    '<h3>Google Tasks</h3>',
    '<p class="wcal-task-status business-muted" data-wcal-task-status role="status"></p>',
    '<div class="pb-actions">',
    '<button type="button" class="business-button business-button-primary" data-wcal-connect-tasks hidden>Connect Google Tasks</button>',
    '<button type="button" class="business-button" data-wcal-refresh-tasks hidden>Refresh tasks</button>',
    '</div>',
    '<div data-wcal-notifications-mount></div>',
    '</section>',
  ].join('');

  const status = root.querySelector('[data-wcal-task-status]');
  const refreshButton = root.querySelector('[data-wcal-refresh-tasks]');
  const connect = root.querySelector('[data-wcal-connect-tasks]');
  const notificationMount = root.querySelector('[data-wcal-notifications-mount]');
  let calendar = null;
  let result = null;
  let pending = null;
  let failed = false;
  let checkedCalendarFailed = false;
  let disposed = false;
  let generation = 0;
  let lastPublished = '';
  const active = () => !disposed && options.isActive();

  function getDueState() {
    if (!active() || checkedCalendarFailed) return 'unavailable';
    if (!calendar) return 'loading';
    if (!calendar.canManage) return 'no_authority';
    if (calendar.pending) return 'loading';
    if (!calendar.setup.configured || !calendar.connection) return 'connection_required';
    if (failed && !result) return 'unavailable';
    return result?.state ?? 'loading';
  }

  const getFeed = () => getDueState() === 'ready' ? result : null;
  const getFailed = () => active() && (failed || checkedCalendarFailed);
  const canRefresh = () => active() && !checkedCalendarFailed && calendar?.canManage &&
    calendar.setup.configured && calendar.connection && !calendar.pending;

  function paint() {
    if (!active()) return;
    const state = getDueState();
    refreshButton.hidden = !canRefresh();
    refreshButton.disabled = Boolean(pending);
    refreshButton.textContent = pending ? 'Refreshing…' : 'Refresh tasks';
    connect.hidden = !['connection_required', 'tasks_permission_required'].includes(state);
    connect.textContent = state === 'tasks_permission_required' ? 'Allow Google Tasks access' :
      calendar?.setup.configured ? 'Connect Google Tasks' : 'Set up Google connection';
    notificationMount.hidden = state === 'no_authority' || !calendar;

    if (state === 'ready') {
      if (failed) status.textContent = 'Refresh failed. The calendar shows the last successful check.';
      else if (result.truncated) status.textContent = 'Only part of the task list could be checked.';
      else status.textContent = 'Last checked ' + checkedAt.format(new Date(result.observedAt)) + ' Chicago time.';
      return;
    }

    status.textContent = {
      loading: calendar?.pending ? 'Finish Google sign-in to check your tasks.' : 'Checking your Google Tasks…',
      unavailable: calendar ? 'Google Tasks could not be checked. Refresh to retry.' : 'Google connection could not be verified.',
      no_authority: 'Workspace manager access is required.',
      connection_required: 'Connect the Google account where you keep your tasks.',
      tasks_permission_required: 'Allow read-only Google Tasks access to show your to-do list.',
    }[state];
  }

  function publish() {
    paint();
    const snapshot = JSON.stringify([getDueState(), getFailed(), result]);
    if (snapshot === lastPublished) return;
    lastPublished = snapshot;
    options.onStateChanged?.();
  }

  function refresh(force = false) {
    if (!canRefresh()) return Promise.resolve(null);
    if (pending) return pending;

    const request = generation;
    pending = Promise.resolve().then(async () => {
      try {
        if (!active() || request !== generation) return null;
        const next = await options.loadTasks(force);
        if (!active() || request !== generation) return null;
        result = next;
        failed = false;
        return getFeed();
      } catch {
        if (!active() || request !== generation) return null;
        failed = true;
        return getFeed();
      } finally {
        if (active() && request === generation) {
          pending = null;
          publish();
        }
      }
    });
    paint();
    return pending;
  }

  function setCalendarStatus(value, readFailed = false) {
    if (!active()) return;
    // The connection panel reports null while its own verification is in progress.
    if (!value && !readFailed) return;
    const authorityChanged = authorityKey(value) !== authorityKey(calendar) ||
      Boolean(readFailed) !== checkedCalendarFailed;
    calendar = value;
    checkedCalendarFailed = Boolean(readFailed);
    if (authorityChanged) {
      generation++;
      result = null;
      pending = null;
      failed = false;
    }
    publish();
  }

  const refreshTasks = () => {
    if (options.onRefresh) options.onRefresh();
    else void refresh(true);
  };
  const openConnection = () => options.onConnect?.();
  refreshButton.addEventListener('click', refreshTasks);
  connect.addEventListener('click', openConnection);
  lastPublished = JSON.stringify([getDueState(), getFailed(), result]);
  paint();
  return {
    notificationMount,
    getFeed,
    getDueState,
    getFailed,
    setCalendarStatus,
    refresh,
    destroy() {
      disposed = true;
      generation++;
      result = pending = calendar = null;
      refreshButton.removeEventListener('click', refreshTasks);
      connect.removeEventListener('click', openConnection);
      root.replaceChildren();
    },
  };
}
