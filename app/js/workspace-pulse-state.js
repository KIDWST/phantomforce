/** Read-only daily navigation from already scoped, sanitized clients. This is
 * not an authority, activation score, connection inventory, or activity feed.
 * Output never contains provider identities, content, origins or install codes.
 * Exact internal action locators carry navigation intent only. */
const LABELS = Object.freeze({ gmail: 'Gmail', youtube: 'YouTube', facebook: 'Facebook Pages', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest' });
const IDS = Object.keys(LABELS);
const COUNT_KEYS = ['savedVisible', 'readableVisible', 'attentionVisible', 'pendingVisible', 'waitingVisible', 'freshAuthorizationRequiredVisible', 'recoveryRequiredVisible'];
const SETUP = ['unknown', 'ready', 'app_available', 'configuration_required', 'review_pending', 'attention'];
const count = value => value === null || Number.isSafeInteger(value) && value >= 0;
const latest = values => values.filter(Boolean).sort().at(-1) || null;
function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function stamp(value, now) {
  if (typeof value !== 'string' || value.length > 100 || !/T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed <= now ? new Date(parsed).toISOString() : null;
}
function provider(raw, id, now) {
  const empty = { id, label: LABELS[id], state: 'unchecked', counts: {}, setup: 'unknown', canManage: false, canStart: false, lastSavedAt: null, operationActivity: {} };
  if (!raw) return empty;
  if (raw.load?.state === 'unchecked' || raw.load?.state === 'loading') return { ...empty, state: raw.load.state };
  if (raw.load?.state !== 'ready' || raw.metadata !== 'available' || !SETUP.includes(raw.setup?.state) || !COUNT_KEYS.every(key => count(raw.counts?.[key])) || ![true, false, null].includes(raw.access?.canManage) || ![true, false, null].includes(raw.access?.canStartConnection)) return { ...empty, state: 'error' };
  const operations = {};
  for (const key of ['email', 'comments', 'analytics']) {
    const operation = raw.operations?.[key];
    // A saved coverage observation is activity evidence; authorization alone is not.
    if (Number.isSafeInteger(operation?.readReadyVisible) && operation.readReadyVisible > 0) operations[key] = stamp(operation.lastSuccessfulSyncAt, now);
  }
  return { ...empty, state: 'ready', counts: Object.fromEntries(COUNT_KEYS.map(key => [key, raw.counts[key]])), setup: raw.setup.state,
    canManage: raw.access.canManage === true, canStart: raw.access.canManage === true && raw.access.canStartConnection === true,
    lastSavedAt: stamp(raw.lastSuccessfulSyncAt, now), operationActivity: operations };
}
const needsAttention = row => row.state === 'ready' && (row.setup === 'attention' || row.counts.attentionVisible > 0 || row.counts.freshAuthorizationRequiredVisible > 0 || row.counts.recoveryRequiredVisible > 0);
function channelSummary(input, intents, now) {
  const intended = [...new Set((Array.isArray(intents) ? intents.slice(0, 40) : []).map(value => value?.id === 'email' ? 'gmail' : value?.id).filter(id => IDS.includes(id)))];
  const selected = intended.length ? intended : IDS;
  const rawRows = Array.isArray(input?.providers) && input.providers.length <= IDS.length ? input.providers : [];
  const rows = selected.map(id => {
    const matches = rawRows.filter(row => row?.id === id);
    return matches.length > 1 ? { ...provider(null, id, now), state: 'error' } : provider(matches[0], id, now);
  });
  const ready = rows.filter(row => row.state === 'ready'), errors = rows.filter(row => row.state === 'error');
  const state = rows.some(row => row.state === 'loading') ? 'loading' : errors.length ? ready.length ? 'partial' : 'error' : ready.length === rows.length ? 'ready' : ready.length ? 'partial' : 'unchecked';
  const sum = key => { const known = ready.filter(row => row.counts[key] !== null); return known.length ? known.reduce((total, row) => total + row.counts[key], 0) : null; };
  const summary = { state, label: ({ unchecked: 'Channel status not checked', loading: 'Checking saved channel status', ready: 'Saved channel status checked', partial: 'Some channel status is unverified', error: 'Channel status unavailable' })[state],
    checkedAt: stamp(input?.checkedAt, now), intendedCount: intended.length, selectedCount: rows.length, checkedCount: ready.length, attentionCount: ready.filter(needsAttention).length,
    readableCount: sum('readableVisible'), savedAuthorizationCount: sum('savedVisible'), pendingCount: sum('pendingVisible'),
    savedActivityCount: ready.filter(row => row.lastSavedAt).length, lastSavedActivityAt: latest(ready.map(row => row.lastSavedAt)), countsArePartial: true };
  return { summary, rows, intended };
}
function websiteSummary(input, now) {
  const base = { state: ['unchecked', 'loading', 'ready', 'error'].includes(input?.state) ? input.state : 'unchecked', label: '', canManage: false, installationCount: null,
    enabledCount: null, pausedCount: null, waitingCount: null, currentReceiptCount: null, pausedReceiptCount: null, lastCurrentReceiptAt: null };
  if (base.state === 'ready') {
    const value = input.value;
    if (!value || typeof value.canManage !== 'boolean' || !Array.isArray(value.installations) || value.installations.length > 20 || value.installations.some(row => typeof row?.enabled !== 'boolean')) base.state = 'error';
    else {
      const rows = value.installations, received = rows.map(row => stamp(row.currentPublicLastReceivedAt, now));
      Object.assign(base, { canManage: value.canManage, installationCount: rows.length, enabledCount: rows.filter(row => row.enabled).length, pausedCount: rows.filter(row => !row.enabled).length,
        waitingCount: rows.filter((row, i) => row.enabled && !received[i]).length,
        currentReceiptCount: rows.filter((row, i) => row.enabled && received[i]).length,
        pausedReceiptCount: rows.filter((row, i) => !row.enabled && received[i]).length,
        lastCurrentReceiptAt: latest(received.filter((value, i) => rows[i].enabled)) });
    }
  }
  base.label = base.state !== 'ready' ? ({ unchecked: 'Website setup not checked', loading: 'Checking website setup', error: 'Website setup unavailable' })[base.state]
    : base.installationCount === 0 ? 'No website added' : base.enabledCount === 0 ? 'Website collection paused' : base.waitingCount === base.enabledCount ? 'Waiting for current-code signals' : base.waitingCount > 0 ? 'Some websites are waiting for signals' : 'Current-code signals received';
  return base;
}
function workflowSummary(input, now) {
  const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
  const base = { state: ['unchecked', 'loading', 'ready', 'error', 'unsupported'].includes(input?.state) ? input.state : 'unchecked', label: '', canManage: false,
    pendingReviewCount: null, openTaskCount: null, handledTaskCount: null, lastReviewAt: null, lastHandledAt: null };
  let review = null, task = null;
  if (base.state === 'ready') {
    const value = input.value, rows = value?.runs;
    if (!value || typeof value.canManage !== 'boolean' || !count(value.counters?.pendingReviews) || !Array.isArray(rows) || rows.length > 500
      || rows.some(row => !row || !UUID.test(row.reviewActionId) || !UUID.test(row.taskId) || !['pending_review', 'approved', 'rejected'].includes(row.state))
      || new Set(rows.map(row => row.reviewActionId)).size !== rows.length
      || new Set(rows.map(row => row.taskId)).size !== rows.length
      || ['openTasks', 'handledTasks'].some(key => value.counters[key] !== undefined && !count(value.counters[key]))) base.state = 'error';
    else {
      const time = row => { const value = Date.parse(stamp(row.createdAt, now) || ''); return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER; };
      const sorted = rows.slice().sort((a, b) => time(a) - time(b) || a.reviewActionId.localeCompare(b.reviewActionId));
      Object.assign(base, { canManage: value.canManage, pendingReviewCount: value.counters.pendingReviews, openTaskCount: value.counters.openTasks ?? null, handledTaskCount: value.counters.handledTasks ?? null,
        lastReviewAt: latest(rows.map(row => stamp(row.reviewedAt || row.outcomeAt, now))), lastHandledAt: latest(rows.filter(row => row.taskStatus === 'done').map(row => stamp(row.taskHandledAt, now))) });
      if (value.canManage) {
        const pending = sorted.find(row => row.state === 'pending_review');
        if (pending) review = { kind: 'review', reviewActionId: pending.reviewActionId };
        const open = value.taskLifecycleVersion === 1 && sorted.find(row => row.taskStatus === 'open' && Number.isSafeInteger(row.taskRevision) && row.taskRevision > 0);
        if (open) task = { kind: 'task', taskId: open.taskId, expectedRevision: open.taskRevision };
      }
    }
  }
  base.label = base.state !== 'ready' ? ({ unchecked: 'Internal work not checked', loading: 'Checking internal work', error: 'Internal work unavailable', unsupported: 'Internal workflows are unavailable for this workspace' })[base.state]
    : base.pendingReviewCount > 0 ? `${base.pendingReviewCount} pending ${base.pendingReviewCount === 1 ? 'review' : 'reviews'}` : review ? 'An internal review is waiting'
    : base.openTaskCount > 0 ? `${base.openTaskCount} open ${base.openTaskCount === 1 ? 'follow-up' : 'follow-ups'}` : task ? 'A follow-up task is open'
    : base.pendingReviewCount === 0 && base.openTaskCount === 0 ? 'No pending internal work' : 'Some internal work status is unavailable';
  return { summary: base, review, task };
}
function next(id, title, detail, label, action) { return { id, title, detail, label, action }; }
function recommendation(rows, intended, website, workflow) {
  if (workflow.summary.pendingReviewCount > 0 || workflow.review) return next('intake-review', 'Review incoming work',
    workflow.summary.canManage ? 'An intake review is waiting for an internal decision. Reviewing it does not finish the follow-up task.' : 'An owner or administrator handles the pending internal reviews.',
    workflow.review ? 'Review submission' : 'View internal work', { kind: 'workflow', ...(workflow.review ? { focus: workflow.review } : {}) });
  if (workflow.summary.openTaskCount > 0 || workflow.task) return next('intake-followup', 'Continue an open follow-up',
    'A follow-up task is still open. Record it handled only after the actual work is finished.', workflow.task ? 'Open follow-up task' : 'View internal work',
    { kind: 'workflow', ...(workflow.task ? { focus: workflow.task } : {}) });
  const rowAction = row => ({ kind: 'provider', providerId: row.id });
  let row = rows.find(needsAttention);
  if (row) return row.counts.freshAuthorizationRequiredVisible > 0
    ? next('authorization', `${row.label} authorization needs review`, 'An unfinished authorization requires a fresh sign-in. Accepted connections are separate.', row.canManage ? 'Review authorization' : 'View connection details', rowAction(row))
    : row.counts.recoveryRequiredVisible > 0
      ? next('recovery', `${row.label} setup was interrupted`, 'Review the interrupted setup in connection settings. Saved access may still be available.', row.canManage ? 'Review interrupted setup' : 'View connection details', rowAction(row))
      : next('attention', `${row.label} needs attention`, 'Review the saved connection status and available actions for your current access.', 'View connection details', rowAction(row));
  row = rows.find(item => item.state === 'error' || item.state === 'unchecked');
  if (row) return next('check-channels', 'Check this workspace’s channels', 'Some saved status is unverified. Check it before choosing a connection action.', 'Check channel status', { kind: 'channels' });
  if (rows.some(item => item.state === 'loading')) return next('checking', 'Checking this workspace’s setup', 'Saved status is loading. Inbox and Analytics remain available from this workspace.', 'View channels', { kind: 'channels' });
  row = rows.find(item => intended.includes(item.id) && item.state === 'ready' && item.setup === 'ready' && item.canStart && item.counts.savedVisible === 0 && item.counts.pendingVisible === 0);
  if (row) return next('connect', `Set up ${row.label}`, 'No saved connections are reported in your visible workspace status. Setup is available to your current account.', 'Open connection setup', rowAction(row));
  row = rows.find(item => item.state === 'ready' && item.counts.pendingVisible > 0);
  if (row) return next('pending', `${row.label} sign-in is unfinished`, 'Review the saved authorization attempt in connection settings. It is separate from any accepted connection.', 'Review sign-in status', rowAction(row));
  row = rows.find(item => intended.includes(item.id) && item.state === 'ready' && item.counts.savedVisible === 0 && ['configuration_required', 'review_pending', 'app_available'].includes(item.setup));
  if (row) return row.setup === 'configuration_required'
    ? next('setup-required', `${row.label} provider setup is required`, 'A workspace manager or platform owner must review provider prerequisites before account sign-in is available.', 'View provider setup', rowAction(row))
    : row.setup === 'review_pending'
      ? next('provider-review', `${row.label} provider review is pending`, 'The saved setup reports provider review is pending. A workspace manager or platform owner can review the prerequisite.', 'View provider setup', rowAction(row))
      : next('app-setup', `Review ${row.label} provider setup`, 'App credentials are saved. They do not establish an accepted account authorization or available source coverage.', 'View provider setup', rowAction(row));
  row = rows.find(item => item.state === 'ready' && item.counts.readableVisible > 0 && !item.lastSavedAt);
  if (row) return next('coverage', `Review ${row.label} source coverage`, 'Readable access is saved. Review coverage and available sync actions in connection settings.', 'View connection details', rowAction(row));
  if (website.state === 'error' || website.state === 'unchecked') return next('check-website', 'Check website setup', 'Website installation and receipt status are unverified for this workspace.', 'View website setup', { kind: 'website' });
  if (website.state === 'ready' && (!website.installationCount || !website.enabledCount || website.waitingCount > 0)) return next('website', !website.installationCount ? 'Review website setup' : !website.enabledCount ? 'Website collection is paused' : 'Check the current website install code',
    !website.installationCount ? 'No website installation is saved here. Website setup is managed in Channels.' : !website.enabledCount ? 'Review collection settings in Channels. An earlier receipt does not mean collection is enabled.' : 'At least one enabled website has no receipt for its current install code. Review installation before expecting signals.',
    website.canManage ? 'Open website setup' : 'View website setup', { kind: 'website' });
  row = rows.find(item => item.operationActivity.email || item.operationActivity.comments);
  if (row) return next('inbox', 'Review saved incoming activity', 'A supported source has saved coverage. Open Inbox to see the actual saved items and dates.', 'Open Inbox', { kind: 'inbox' });
  row = rows.find(item => item.operationActivity.analytics);
  if (row || website.currentReceiptCount > 0) return next('analytics', 'Review measurement coverage', 'Open Analytics to check available coverage and dates. An earlier receipt does not establish current retained measurements.', 'Open Analytics', { kind: 'analytics' });
  return next('browse', 'Open your workspace inbox', 'Review saved items or record work manually. Connection readiness does not establish incoming activity.', 'Open Inbox', { kind: 'inbox' });
}
export function summarizeWorkspacePulse({ channels = null, website = null, workflows = null, intentChannels = [], now = Date.now() } = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('A valid current time is required.');
  const channel = channelSummary(channels, intentChannels, now), site = websiteSummary(website, now), workflow = workflowSummary(workflows, now);
  return freeze({ channels: channel.summary, website: site, workflows: workflow.summary, next: recommendation(channel.rows, channel.intended, site, workflow),
    links: [{ kind: 'inbox', label: 'Open Inbox' }, { kind: 'analytics', label: 'Open Analytics' }] });
}
