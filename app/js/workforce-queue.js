import { createWorkforceClient, workforceRequestId } from './workforce-client.js?v=phantom-live-20261206-288';

const esc = v => String(v ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPE_LABELS = { 'email.draft': 'Email draft', 'email.send': 'Send email', 'intake.review': 'Intake review', 'intake.task.status': 'Follow-up status', 'task.create': 'Task created', 'note.create': 'Create note', 'contact.upsert': 'Update contact', 'calendar.event.propose': 'Calendar proposal', 'calendar.event.commit': 'Calendar event', 'client.access.update': 'Client access', 'client.module.set': 'Client module', 'client.provision': 'Client setup' };
const typeLabel = type => TYPE_LABELS[type] || type.replace(/[._-]+/gu, ' ');
const title = a => String(a.payload.title || a.payload.subject || typeLabel(a.type)).slice(0, 250);
const statusLabel = { awaiting_approval: 'Needs your review', executing: 'Running', verified_complete: 'Verified complete', blocked: 'Blocked', failed: 'Failed', rejected: 'Rejected' };
const time = value => new Date(value).toLocaleString();

export function mountWorkforceQueue(host, options) {
  let snapshot = null, selected = null, busy = false, disposed = false, generation = 0, notice = '', error = '', bulk = false;
  let taskSnapshot = null, taskError = '', taskWriteError = '', taskLoading = false, taskBusy = '', taskNotice = '', taskFilter = 'open', taskExpanded = '', taskEpoch = 0, taskLimit = 20, focusTicket = null, pendingCreate = null;
  const taskErrors = new Map(), draft = { title: '', priority: 'medium', due: '', project: '' };
  const viewActive = () => !disposed && host.isConnected !== false && (options.isActive?.() ?? true);
  const client = createWorkforceClient({ ...options, isActive: viewActive, onInvalidate() { snapshot = selected = taskSnapshot = null; taskErrors.clear(); Object.assign(draft, { title: '', priority: 'medium', due: '', project: '' }); focusTicket = pendingCreate = null; taskBusy = taskWriteError = taskNotice = notice = ''; taskEpoch++; error = taskError = 'Workspace access changed. Reopen this page to view work.'; generation++; render(); options.onSnapshot?.(null); options.onTasksSnapshot?.(null); options.onInvalidate?.(); } });
  const active = () => !disposed && host.isConnected !== false && client.active();
  const manage = () => { try { return active() && options.canManage?.() === true; } catch { return false; } };
  function navigate(route) { if (active()) options.onNavigate?.(route); }
  function openWorkflow(action) { if (active()) options.onOpenWorkflow?.({ kind: 'review', reviewActionId: action.id }); }
  const validDue = task => task.dueAt && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(task.dueAt) && Number.isFinite(Date.parse(task.dueAt));
  const taskOrder = (a, b) => (validDue(a) ? Date.parse(a.dueAt) : Infinity) - (validDue(b) ? Date.parse(b.dueAt) : Infinity) || ['high', 'medium', 'low'].indexOf(a.priority) - ['high', 'medium', 'low'].indexOf(b.priority) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  function taskRow(task) {
    const writable = task.origin === 'ordinary' && task.canManage && taskSnapshot.canManage && manage(), pending = client.pendingTaskDecision(task.id), expanded = taskExpanded === task.id;
    const due = task.dueAt === null ? 'No due date' : validDue(task) ? `Due ${time(task.dueAt)}` : 'Due date not verified';
    return `<article class="wfq-task is-${task.status}${expanded ? ' is-focused' : ''}" data-wfq-task-row="${esc(task.id)}"><div class="wfq-task-main"><div><span class="wfq-task-status">${task.status === 'done' ? 'Done' : 'Open'}</span><span class="wfq-task-priority">${esc(task.priority === 'medium' ? 'Normal' : task.priority)} priority</span><h4><button type="button" data-wfq-task-open="${esc(task.id)}" aria-expanded="${expanded}">${esc(task.title)}</button></h4><p>${esc(due)}${task.project ? ` · Context: ${esc(task.project)}` : ''}</p></div><div class="wfq-task-actions">${task.origin === 'hosted_intake' ? `<button type="button" data-wfq-task-intake="${esc(task.id)}">Open intake follow-up</button>` : writable ? `<button type="button" data-wfq-task-decision="${esc(task.id)}" ${taskBusy || busy || pending ? 'disabled' : ''}>${taskBusy === task.id ? 'Saving…' : task.status === 'open' ? 'Mark done' : 'Reopen'}</button>` : `<span>${task.origin === 'unavailable' ? 'History unavailable · read only' : 'View only'}</span>`}${pending && manage() ? `<button type="button" data-wfq-task-retry="${esc(task.id)}" ${taskBusy || busy ? 'disabled' : ''}>Check saved response</button>` : ''}</div></div>${taskErrors.has(task.id) ? `<p class="wfq-error" role="alert">${esc(taskErrors.get(task.id))}</p>` : ''}${expanded ? `<div class="wfq-task-evidence"><p>${task.origin === 'ordinary' ? 'Mark done or reopen to update this task’s status.' : task.origin === 'hosted_intake' ? 'Intake review and follow-up status stay in the protected intake workflow.' : 'The original creation history is unavailable. This task cannot be changed here.'}</p><details><summary>Task evidence</summary><dl><div><dt>Task</dt><dd>${esc(task.id)}</dd></div><div><dt>Revision</dt><dd>${task.revision}</dd></div><div><dt>Creation receipt</dt><dd>${esc(task.creationReceiptId || 'Unavailable')}</dd></div><div><dt>Updated</dt><dd>${esc(time(task.updatedAt))}</dd></div>${task.lastDecision ? `<div><dt>Last status receipt</dt><dd>${esc(task.lastDecision.receiptId)} · ${esc(time(task.lastDecision.recordedAt))}</dd></div>` : ''}</dl></details></div>` : ''}</article>`;
  }
  function taskSection() {
    const rows = taskSnapshot?.tasks || [], ordinary = rows.filter(task => task.origin === 'ordinary'), open = ordinary.filter(task => task.status === 'open'), protectedRows = rows.filter(task => task.origin !== 'ordinary');
    const shown = ordinary.filter(task => taskFilter === 'all' || task.status === taskFilter).sort(taskOrder), next = [...open].sort(taskOrder)[0];
    return `<section class="wfq-taskdesk" aria-label="Saved workspace tasks" data-wfq-taskdesk><header><div><p class="wfq-type">DAILY TASK DESK</p><h3>Saved workspace tasks</h3><p>These tasks live in this workspace. Creating a task does not finish it.</p></div><button type="button" data-wfq-task-refresh ${taskLoading || taskBusy ? 'disabled' : ''}>${taskLoading ? 'Checking tasks…' : 'Refresh tasks'}</button></header>${taskError || taskWriteError ? `<p class="wfq-error" role="alert">${esc(taskError || taskWriteError)}</p>` : ''}${taskNotice ? `<p class="wfq-notice" role="status">${esc(taskNotice)}</p>` : ''}${taskSnapshot ? `<div class="wfq-task-summary"><button type="button" data-wfq-task-filter="open" aria-pressed="${taskFilter === 'open'}"><b>${open.length}</b> open tasks</button><button type="button" data-wfq-task-filter="done" aria-pressed="${taskFilter === 'done'}"><b>${ordinary.length - open.length}</b> done</button><button type="button" data-wfq-task-filter="all" aria-pressed="${taskFilter === 'all'}">All tasks</button></div>${next ? `<button type="button" class="wfq-next-task" data-wfq-next-task="${esc(next.id)}">Next task: ${esc(next.title)}</button>` : '<p class="wfq-empty">No open tasks in this verified list.</p>'}${taskSnapshot.canManage && manage() ? `<details class="wfq-task-create" ${pendingCreate ? 'open' : ''}><summary>Add a saved task</summary><form data-wfq-task-form><label>Task title<input name="title" data-wfq-task-field="title" maxlength="300" required value="${esc(draft.title)}"></label><label>Priority<select name="priority" data-wfq-task-field="priority">${['low', 'medium', 'high'].map(value => `<option value="${value}" ${draft.priority === value ? 'selected' : ''}>${value === 'medium' ? 'Normal' : value}</option>`).join('')}</select></label><label>Due (optional)<input type="datetime-local" name="due" data-wfq-task-field="due" value="${esc(draft.due)}"></label><label>Project context (optional)<input name="project" data-wfq-task-field="project" maxlength="180" value="${esc(draft.project)}"></label><button type="submit" ${taskBusy || busy ? 'disabled' : ''}>${taskBusy === 'create' ? 'Saving…' : pendingCreate ? 'Check original save' : 'Save task'}</button>${pendingCreate ? '<p>The earlier save response was unavailable. This checks the same request; it does not create a fresh task.</p>' : ''}</form></details>` : '<p class="wfq-empty">An owner or admin with current write access can update tasks.</p>'}<div class="wfq-task-list">${shown.length ? shown.slice(0, taskLimit).map(taskRow).join('') : `<p class="wfq-empty">No ${taskFilter === 'all' ? '' : taskFilter + ' '}tasks in this list.</p>`}${shown.length > taskLimit ? `<button type="button" data-wfq-task-more>Show more (${shown.length - taskLimit})</button>` : ''}</div>${protectedRows.length ? `<details class="wfq-protected-tasks"><summary>Intake and read-only tasks (${protectedRows.length})</summary>${protectedRows.map(taskRow).join('')}</details>` : ''}<small>Checked ${esc(time(taskSnapshot.generatedAt))}.</small>` : `<p class="wfq-empty">${taskLoading ? 'Reading saved tasks. Counts are unknown until verified.' : 'Saved tasks are unavailable. Refresh to verify the current list.'}</p>`}</section>`;
  }
  function row(action) {
    return `<article class="wfq-item is-${esc(action.status)}" data-wfq-row="${esc(action.id)}"><div><span class="wfq-type">${esc(typeLabel(action.type))}</span><h4>${esc(title(action))}</h4><p>${esc(action.receipt?.blockedReason || action.rationale)}</p>${action.receipt ? `<small>${action.receipt.verifiedAt ? 'Verified ' + esc(time(action.receipt.verifiedAt)) : 'Result recorded ' + esc(time(action.receipt.createdAt))}</small>` : ''}</div><button type="button" data-wfq-open="${esc(action.id)}">${action.type === 'intake.review' && action.status === 'awaiting_approval' ? 'Review intake' : action.status === 'awaiting_approval' ? 'Review action' : 'View evidence'}</button></article>`;
  }
  function detail() {
    if (!selected) return '';
    const actionable = manage() && selected.status === 'awaiting_approval' && selected.policy.surface === 'internal' && selected.type !== 'intake.review';
    return `<section class="wfq-detail" aria-label="Selected work item"><div class="wfq-detail-head"><div><span>${esc(statusLabel[selected.status])}</span><h3>${esc(title(selected))}</h3></div><button type="button" data-wfq-close>Close details</button></div><p>${esc(selected.rationale)}</p><dl><div><dt>Action</dt><dd>${esc(selected.id)}</dd></div><div><dt>Execution boundary</dt><dd>${selected.policy.surface === 'internal' ? 'Internal workspace record' : 'External action — review in Automations'}</dd></div><div><dt>Last recorded</dt><dd>${esc(time(selected.updatedAt))}</dd></div>${selected.receipt ? `<div><dt>Receipt</dt><dd>${esc(selected.receipt.id)}</dd></div><div><dt>Result</dt><dd>${esc(selected.receipt.summary)}</dd></div>${selected.receipt.remediation ? `<div><dt>Next step</dt><dd>${esc(selected.receipt.remediation)}</dd></div>` : ''}` : ''}</dl><details><summary>Review proposed fields</summary><pre>${esc(JSON.stringify(selected.payload, null, 2))}</pre></details>${selected.type === 'task.create' && selected.receipt?.outcome === 'verified_complete' && selected.receipt.artifactType === 'task' ? '<button type="button" data-wfq-created-task>Open saved task</button><p>Task creation was verified. The task itself can still be open.</p>' : ''}${selected.type === 'intake.review' ? '<button type="button" data-wfq-intake>Open protected intake review</button>' : actionable ? `<div class="wfq-confirm"><p>Confirm this exact action after reviewing its fields. Approval runs the internal operation; completion requires a server receipt.</p><button type="button" data-wfq-decision="approve" ${busy ? 'disabled' : ''}>Approve &amp; run</button><button type="button" data-wfq-decision="reject" ${busy ? 'disabled' : ''}>Reject</button></div>` : selected.policy.surface === 'external' ? '<button type="button" data-wfq-automation>Open Automations</button>' : ''}</section>`;
  }
  function render() {
    if (disposed) return;
    host.classList.add('workforce-queue');
    if (!active()) { snapshot = selected = null; host.innerHTML = '<div class="wfq-unavailable"><h2>Work queue unavailable</h2><p>Workspace or sign-in changed. Reopen this page to read current work.</p></div>'; return; }
    host.innerHTML = `<header class="wfq-head"><div><p>YOUR PHANTOM WORKFORCE</p><h2>${snapshot ? 'What needs you' : taskSnapshot ? 'Your saved tasks' : error ? 'Work queue unavailable' : 'Checking current work'}</h2><span>${snapshot || taskSnapshot ? 'Saved tasks, current execution and recorded results' : error || 'Reading current work — counts are unknown until verified'}</span></div><div class="wfq-tools"><button type="button" data-wfq-refresh ${busy ? 'disabled' : ''}>${busy ? 'Checking…' : 'Refresh work'}</button><button type="button" data-wfq-automation>Open Automations</button></div></header>${taskSection()}${snapshot && error ? `<p class="wfq-error" role="alert">${esc(error)}</p>` : ''}${notice ? `<p class="wfq-notice" role="status">${esc(notice)}</p>` : ''}${snapshot ? `<div class="wfq-stats" aria-label="Work queue states"><div><b>${snapshot.needsYou.length}</b><span>Needs you</span></div><div><b>${snapshot.inMotion.length}</b><span>Running</span></div><div><b>${snapshot.verified.length}</b><span>Recent verified</span></div><div><b>${snapshot.blocked.length}</b><span>Recent blocked</span></div></div><p class="wfq-proof">${snapshot.openTaskCount} total open workspace task${snapshot.openTaskCount === 1 ? '' : 's'}. A clear queue does not confirm app connections.</p><details class="wfq-evidence"><summary>Snapshot evidence</summary><p class="wfq-proof">Checked ${esc(time(snapshot.generatedAt))} · Work graph ${snapshot.version} · ${esc(snapshot.checksum.slice(0, 12))}</p></details>${detail()}<div class="wfq-lanes">${[['needsYou', 'Needs your review', 'No approval requests are waiting.'], ['inMotion', 'Running now', 'No actions are currently executing. Ready agents are not running actions.'], ['blocked', 'Blocked or failed', 'No blockers appear in this recent snapshot.'], ['verified', 'Recent verified receipts', 'No verified execution receipts yet.']].map(([key, label, empty]) => `<section class="wfq-lane"><h3>${label}<span>${snapshot[key].length}</span></h3>${snapshot[key].length ? snapshot[key].slice(0, 20).map(row).join('') : `<p class="wfq-empty">${empty}</p>`}${snapshot[key].length > 20 ? `<p>${snapshot[key].length - 20} more items. Open Automations to review the full queue.</p>` : ''}</section>`).join('')}</div>${manage() && snapshot.canApproveAllSafe ? `<details class="wfq-bulk"><summary>Internal batch operations (${snapshot.safeBulkCount})</summary><p>Approve all currently pending internal actions, excluding protected intake reviews. The server checks current authority. New internal actions may have arrived since this snapshot.</p>${bulk ? `<p>Confirm approval of all current safe internal work?</p><button type="button" data-wfq-bulk-confirm ${busy ? 'disabled' : ''}>Confirm approve all safe</button><button type="button" data-wfq-bulk-cancel>Cancel</button>` : '<button type="button" data-wfq-bulk>Review batch approval</button>'}</details>` : ''}` : ''}`;
    for (const field of host.querySelectorAll('[data-wfq-task-field]')) field.disabled = Boolean(pendingCreate || taskBusy === 'create');
  }
  async function refreshActions() {
    if (disposed || !active()) return; const epoch = ++generation; busy = true; selected = null; bulk = false; error = ''; render();
    try { const result = await client.heartbeat(); if (active() && epoch === generation) { snapshot = result; options.onSnapshot?.(result); } }
    catch (failure) { if (active() && epoch === generation) { snapshot = selected = null; error = failure.status === 401 || failure.status === 403 ? 'Current workspace access is required. Sign in again.' : 'Refresh to check saved work. Nothing was sent or marked complete.'; options.onSnapshot?.(null); } }
    finally { if (epoch === generation) { busy = false; render(); } }
  }
  async function refreshTasks() {
    if (!active()) return; const epoch = ++taskEpoch; taskLoading = true; taskError = ''; render();
    try { const result = await client.tasks(); if (active() && epoch === taskEpoch) { taskSnapshot = result; options.onTasksSnapshot?.(result); } }
    catch (failure) { if (active() && epoch === taskEpoch) { taskSnapshot = null; taskError = failure.status === 409 ? 'Tasks changed while loading. Refresh the current list.' : 'Saved tasks could not be verified. Refresh before updating a task.'; options.onTasksSnapshot?.(null); } }
    finally { if (epoch === taskEpoch) { taskLoading = false; render(); applyFocus(); } }
  }
  async function refresh() { return Promise.allSettled([...(options.tasksOnly ? [] : [refreshActions()]), refreshTasks()]); }
  function applyFocus() {
    const ticket = focusTicket; if (!ticket || !active() || !taskSnapshot) return;
    if (ticket.isCurrent && ticket.isCurrent() !== true) { focusTicket = null; return; }
    const task = taskSnapshot.tasks.find(row => row.id === ticket.taskId); focusTicket = null;
    if (!task) { taskNotice = 'That task is not available in the current verified list.'; render(); return; }
    if (task.origin === 'hosted_intake') { options.onOpenWorkflow?.(task.intakeFocus); return; }
    taskFilter = task.status; taskExpanded = task.id;
    taskLimit = Math.max(taskLimit, taskSnapshot.tasks.filter(row => row.origin === 'ordinary' && row.status === task.status).sort(taskOrder).findIndex(row => row.id === task.id) + 1);
    if (ticket.expectedRevision && ticket.expectedRevision !== task.revision) taskNotice = 'Showing the current task status; it changed since this link was created.';
    render(); const row = host.querySelector(`[data-wfq-task-row="${task.id}"]`); row?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); row?.querySelector('button')?.focus?.();
  }
  function focusTask(ref, { isCurrent } = {}) {
    if (!active() || !ref || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(ref.taskId) || ref.expectedRevision !== undefined && (!Number.isSafeInteger(ref.expectedRevision) || ref.expectedRevision < 1) || isCurrent && isCurrent() !== true) return false;
    focusTicket = { taskId: ref.taskId, expectedRevision: ref.expectedRevision, isCurrent };
    if (taskSnapshot?.tasks.some(row => row.id === ref.taskId)) applyFocus(); else void refreshTasks(); return true;
  }
  function openTask(taskId) {
    const task = taskSnapshot?.tasks.find(row => row.id === taskId); if (!active() || !task) return;
    if (options.onOpenTask && !options.tasksOnly) options.onOpenTask({ taskId: task.id, expectedRevision: task.revision });
    else focusTask({ taskId: task.id, expectedRevision: task.revision });
  }
  async function openCreatedTask() {
    const action = selected; if (busy || !active() || action?.type !== 'task.create' || action.receipt?.artifactType !== 'task') return;
    const epoch = ++generation; busy = true; error = ''; render();
    try {
      const task = await client.task(action.receipt.artifactId); if (!active() || epoch !== generation) return;
      if (task.actionId !== action.id || task.creationReceiptId !== action.receipt.id) throw new Error('Task creation does not match.');
      const ref = { taskId: task.id, expectedRevision: task.revision };
      if (options.onOpenTask && !options.tasksOnly) options.onOpenTask(ref); else focusTask(ref);
    } catch { if (active() && epoch === generation) error = 'That saved task could not be verified against its creation receipt. Refresh before opening it.'; }
    finally { if (active() && epoch === generation) { busy = false; render(); } }
  }
  async function decideTask(taskId, retry = false) {
    const task = taskSnapshot?.tasks.find(row => row.id === taskId);
    if (!active() || !manage() || busy || taskBusy || !task || task.origin !== 'ordinary' || !task.canManage) return;
    taskBusy = taskId; taskErrors.delete(taskId); taskNotice = ''; render();
    try {
      const result = retry ? await client.retryTaskDecision(taskId) : await client.decideTask(task, task.status === 'open' ? 'handle' : 'reopen');
      if (!active()) return;
      taskNotice = `Task status recorded. Current status: ${result.task.status === 'done' ? 'Done' : 'Open'}.${result.replayed && result.task.revision !== result.decision.revision ? ' The original response was recovered; a later status change is shown.' : ''} No external action was sent.`;
    } catch (failure) { if (active()) taskErrors.set(taskId, client.pendingTaskDecision(taskId) ? 'The response is unknown. Check the saved response using the same request before trying another status change.' : failure.status === 409 ? 'This task changed. Review its current status before deciding again.' : 'The status could not be verified. Refresh before trying again.'); }
    finally { if (active()) { taskBusy = ''; focusTicket = { taskId }; await refresh(); } }
  }
  async function createTask() {
    if (!active() || !manage() || !taskSnapshot?.canManage || busy || taskBusy) return;
    if (!pendingCreate) {
      if (!draft.title.trim()) return;
      if (draft.title.trim().length > 300 || draft.project.trim().length > 180) { taskError = 'Use at most 300 characters for the title and 180 for project context.'; render(); return; }
      const due = draft.due ? new Date(draft.due) : null; if (due && !Number.isFinite(due.getTime())) { taskError = 'Choose a valid due date.'; render(); return; }
      pendingCreate = { payload: { title: draft.title.trim(), priority: draft.priority, ...(due ? { due: due.toISOString() } : {}), ...(draft.project.trim() ? { project: draft.project.trim() } : {}) }, requestId: workforceRequestId() };
    }
    const attempt = pendingCreate; taskBusy = 'create'; taskError = taskWriteError = ''; taskNotice = ''; render();
    try {
      const result = await client.createTask(attempt.payload, attempt.requestId); if (!active()) return; pendingCreate = null;
      if (result.task) { taskNotice = 'Task created. Its current status is ' + (result.task.status === 'done' ? 'Done.' : 'Open.'); focusTicket = { taskId: result.task.id, expectedRevision: result.task.revision }; Object.assign(draft, { title: '', priority: 'medium', due: '', project: '' }); }
      else taskNotice = result.action.status === 'awaiting_approval' ? 'Task proposed. Review its approval request; no task completion was inferred.' : 'No task creation was verified. Review the action result in the work queue.';
    } catch (failure) { if (active()) { if ([400, 404, 409].includes(failure.status)) pendingCreate = null; taskWriteError = pendingCreate ? 'The save response is unknown. Check the original save or refresh the durable task list before creating another task.' : 'The task could not be saved. Check the current list before trying again.'; } }
    finally { if (active()) { taskBusy = ''; await refreshTasks(); } }
  }
  async function open(actionId) {
    if (busy || !active() || !snapshot) return;
    const known = [...snapshot.needsYou, ...snapshot.inMotion, ...snapshot.verified, ...snapshot.blocked].find(a => a.id === actionId); if (!known) return;
    if (known.type === 'intake.review' && known.status === 'awaiting_approval') { openWorkflow(known); return; }
    const epoch = ++generation; busy = true; error = ''; render();
    try { const action = await client.action(actionId); if (active() && epoch === generation) { selected = action; render(); host.querySelector('.wfq-detail')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } }
    catch { if (active() && epoch === generation) { selected = null; error = 'This action could not be verified. Refresh before reviewing it.'; } }
    finally { if (epoch === generation) { busy = false; render(); } }
  }
  async function decide(decision) {
    if (busy || !manage() || !selected) return; const action = selected, epoch = ++generation; busy = true; error = ''; notice = ''; render();
    try { const result = await client.decide(action, decision); if (!active() || epoch !== generation) return; notice = result.receipt ? result.receipt.summary : `Decision recorded: ${statusLabel[result.status]}.`; }
    catch { if (active() && epoch === generation) notice = 'Decision response unavailable. Refresh the saved work before trying again. Nothing was marked complete locally.'; }
    finally { if (active() && epoch === generation) { busy = false; await refresh(); } }
  }
  async function approveAll() {
    if (busy || !manage() || !bulk) return; busy = true; bulk = false; const epoch = ++generation; render();
    try { const actions = await client.decideAllSafe(); if (active() && epoch === generation) notice = `${actions.length} internal action result${actions.length === 1 ? '' : 's'} recorded. Review individual receipts below.`; }
    catch { if (active() && epoch === generation) notice = 'Batch response unavailable. Refresh the saved work before retrying; no completion was inferred.'; }
    finally { if (active() && epoch === generation) { busy = false; await refresh(); } }
  }
  function click(event) {
    const button = event.target.closest?.('button'); if (!button || !host.contains(button) || button.disabled || !active()) return;
    if (button.hasAttribute('data-wfq-task-refresh')) { taskError = ''; void refreshTasks(); }
    else if (button.hasAttribute('data-wfq-task-filter')) { const value = button.dataset.wfqTaskFilter; if (['all', 'open', 'done'].includes(value)) { taskFilter = value; taskLimit = 20; render(); } }
    else if (button.hasAttribute('data-wfq-task-more')) { taskLimit += 20; render(); }
    else if (button.hasAttribute('data-wfq-task-open')) { taskExpanded = taskExpanded === button.dataset.wfqTaskOpen ? '' : button.dataset.wfqTaskOpen; render(); }
    else if (button.hasAttribute('data-wfq-next-task')) openTask(button.dataset.wfqNextTask);
    else if (button.hasAttribute('data-wfq-task-decision')) void decideTask(button.dataset.wfqTaskDecision);
    else if (button.hasAttribute('data-wfq-task-retry')) void decideTask(button.dataset.wfqTaskRetry, true);
    else if (button.hasAttribute('data-wfq-task-intake')) { const task = taskSnapshot?.tasks.find(row => row.id === button.dataset.wfqTaskIntake); if (task?.origin === 'hosted_intake') options.onOpenWorkflow?.(task.intakeFocus); }
    else if (button.hasAttribute('data-wfq-created-task')) void openCreatedTask();
    else if (button.hasAttribute('data-wfq-refresh')) void refresh();
    else if (button.hasAttribute('data-wfq-open')) void open(button.dataset.wfqOpen);
    else if (button.hasAttribute('data-wfq-close')) { selected = null; render(); }
    else if (button.hasAttribute('data-wfq-intake') && selected) openWorkflow(selected);
    else if (button.hasAttribute('data-wfq-automation')) navigate('automation');
    else if (button.hasAttribute('data-wfq-decision')) void decide(button.dataset.wfqDecision);
    else if (button.hasAttribute('data-wfq-bulk')) { bulk = true; render(); }
    else if (button.hasAttribute('data-wfq-bulk-cancel')) { bulk = false; render(); }
    else if (button.hasAttribute('data-wfq-bulk-confirm')) void approveAll();
  }
  function input(event) { const name = event.target?.dataset?.wfqTaskField; if (!pendingCreate && taskBusy !== 'create' && Object.hasOwn(draft, name)) draft[name] = String(event.target.value || ''); }
  function submit(event) { if (event.target?.matches?.('[data-wfq-task-form]')) { event.preventDefault(); void createTask(); } }
  let unmountObserver;
  function destroy() { if (disposed) return; disposed = true; generation++; taskEpoch++; snapshot = selected = taskSnapshot = null; focusTicket = pendingCreate = null; taskError = taskWriteError = taskNotice = notice = error = ''; taskErrors.clear(); Object.assign(draft, { title: '', priority: 'medium', due: '', project: '' }); client.destroy(); unmountObserver?.disconnect(); host.removeEventListener('click', click); host.removeEventListener('input', input); host.removeEventListener('submit', submit); host.replaceChildren(); options.onSnapshot?.(null); options.onTasksSnapshot?.(null); }
  host.addEventListener('click', click); host.addEventListener('input', input); host.addEventListener('submit', submit); render(); void refresh();
  if (typeof MutationObserver !== 'undefined' && host.ownerDocument?.documentElement) { unmountObserver = new MutationObserver(() => { if (!host.isConnected) destroy(); }); unmountObserver.observe(host.ownerDocument.documentElement, { childList: true, subtree: true }); }
  return Object.freeze({ refresh, refreshTasks, focusTask, destroy });
}
