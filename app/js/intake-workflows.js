import { createIntakeWorkflowClient, newWorkflowRequestId } from './intake-workflow-client.js?v=phantom-live-20261213-388';
const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const labels = { off: 'Off', enabled: 'Enabled', paused: 'Paused', attention: 'Needs attention', preparing: 'Finish enabling' };
const number = value => value === null || value === undefined ? '—' : value.toLocaleString();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const when = value => value ? new Date(value).toLocaleString() : '';
export function renderIntakeWorkflows(root, options) {
  mounted.get(root)?.destroy();
  const tenantId = options.getTenant();
  // Hosted intake excludes the retired commerce tenant on the server as well.
  if (tenantId === 'occasionally-odd') { root.innerHTML = ''; return { active: () => false, refresh: async () => {}, focus: () => false, destroy() {} }; }
  const state = { metadata: null, error: '', notice: '', busy: '', preview: null, review: null, pause: '', pendingEnable: null, taskConfirm: null, pinnedRun: null }; let disposed = false, client, refreshing = null, observer, timer, epoch = 0, pendingFocus = null;
  const active = () => !disposed && root.isConnected && mounted.get(root) === controller && client?.active();
  const controller = { active, refresh, focus, reviewState, destroy() { if (disposed) return; disposed = true; clearInterval(timer); observer?.disconnect(); client?.destroy(); state.metadata = state.preview = state.review = state.pendingEnable = state.taskConfirm = state.pinnedRun = pendingFocus = null; root.innerHTML = ''; options.onReviewState?.(); } };
  mounted.set(root, controller);
  client = createIntakeWorkflowClient({ ...options, tenantId, isActive: () => !disposed && root.isConnected && (options.isActive?.() ?? true),
    onInvalidate: () => controller.destroy(), onAuthorizationError: status => { state.preview = state.review = state.metadata = null; if (root.isConnected) root.innerHTML = `<section class="business-panel intake-workflows"><h2>Workflow access changed</h2><p role="alert">${status === 401 ? 'Sign in again and reopen workflows.' : 'Reopen this workspace with current manager access.'}</p></section>`; } });
  timer = setInterval(() => { if (!active()) { controller.destroy(); return; } if (!state.busy) void refresh(); }, 30_000);
  if (typeof MutationObserver !== 'undefined') { observer = new MutationObserver(() => { if (!root.isConnected) controller.destroy(); }); observer.observe(root.ownerDocument.documentElement, { childList: true, subtree: true }); }
  function reviewState(formId) {
    const metadata = state.metadata;
    if (!active() || state.error || !metadata?.canManage || !metadata.forms.some(form => form.formId === formId && form.enabled)) return 'unknown';
    return metadata.workflows.some(workflow => workflow.state === 'enabled') ? 'ready' : 'inactive';
  }
  function accept(metadata) {
    const before = state.metadata, signature = value => JSON.stringify([value?.counters, value?.workflows.map(row => [row.workflowId, row.state, row.revision]), value?.runs.map(row => [row.reviewActionId, row.state, row.taskRevision, row.taskStatus])]);
    state.metadata = metadata; if (!metadata.canManage) { state.preview = state.review = state.pendingEnable = state.taskConfirm = state.pinnedRun = null; state.pause = ''; }
    if (state.review) { const current = metadata.runs.find(run => run.reviewActionId === state.review.reviewActionId); if (!current) state.preview = state.review = null; else state.review = current; }
    if (state.taskConfirm && !metadata.runs.some(run => run.taskId === state.taskConfirm.taskId && run.taskRevision === state.taskConfirm.expectedRevision)) { state.taskConfirm = null; state.notice = 'This follow-up changed. Review its current status before updating it.'; }
    if (before && signature(before) !== signature(metadata)) { try { options.onChanged?.(); } catch {} }
  }
  function focus(ref, { isCurrent = () => true } = {}) {
    if (!active() || !isCurrent()) return false;
    if (ref !== undefined && (!ref || ref.kind === 'review' && (!uuid.test(ref.reviewActionId || '') || Object.keys(ref).some(key => !['kind', 'reviewActionId'].includes(key))) || ref.kind === 'task' && (!uuid.test(ref.taskId || '') || !Number.isSafeInteger(ref.expectedRevision) || ref.expectedRevision < 1 || Object.keys(ref).some(key => !['kind', 'taskId', 'expectedRevision'].includes(key))) || !['review', 'task'].includes(ref.kind))) return false;
    pendingFocus = { ref: ref ? { ...ref } : null, isCurrent }; paint(); return true;
  }
  function applyFocus() {
    if (!pendingFocus) return;
    if (!pendingFocus.isCurrent() || !active()) { pendingFocus = null; return; }
    if (!state.metadata || state.busy || refreshing) return;
    const { ref } = pendingFocus; pendingFocus = null;
    const run = ref && state.metadata.runs.find(row => ref.kind === 'review' ? row.reviewActionId === ref.reviewActionId : row.taskId === ref.taskId);
    if (ref && !run) { state.notice = 'That item is unavailable in the current workflow view.'; paint(); }
    if (run) {
      state.pinnedRun = run.reviewActionId;
      if (ref.kind === 'task' && run.taskRevision !== ref.expectedRevision) state.notice = 'The follow-up changed. Its current status is shown.';
      paint();
    }
    const target = run ? [...root.querySelectorAll('[data-workflow-source]')].find(button => button.dataset.workflowSource === run.reviewActionId) : root.querySelector('[data-intake-workflows]');
    if (target && target.tagName !== 'BUTTON') target.setAttribute('tabindex', '-1'); target?.focus({ preventScroll: true }); target?.scrollIntoView?.({ block: 'center', behavior: 'auto' });
  }
  async function refresh({ afterCurrent = false } = {}) {
    if (!active()) return;
    if (refreshing) return afterCurrent ? refreshing.then(() => refresh()) : refreshing;
    const started = epoch;
    refreshing = (async () => { try { let metadata; for (let tries = 0; ; tries++) { try { metadata = await client.status(); break; } catch (error) { if (tries || error.status !== 409 || !active()) throw error; } } if (active() && started === epoch) { accept(metadata); state.error = ''; } }
      catch (error) { if (active() && started === epoch) { state.metadata = state.preview = state.review = null; state.error = error.message; } }
      finally { refreshing = null; if (active()) paint(); } })(); return refreshing;
  }
  async function act(key, operation, notice) {
    if (!active() || state.busy) return; epoch++; state.busy = key; state.error = ''; state.notice = ''; paint();
    try { const result = await operation(); if (!active()) return; if (result?.workflows) accept(result); state.notice = typeof notice === 'function' ? notice(result) : notice; state.pendingEnable = null; state.pause = ''; }
    catch (error) { if (active()) { await refreshing; await refresh(); if (active()) { state.error = error.message; if (state.review && !state.preview) state.review = null; } } }
    finally { if (active()) { state.busy = ''; paint(); } }
  }
  const workflow = id => state.metadata?.workflows.find(row => row.workflowId === id);
  function enable(row) { if (!row || !state.metadata.canManage) return; const form = state.metadata.forms.find(form => form.enabled); if (!form) return;
    const body = row.recovery?.enable || { workflowId: row.workflowId, expectedDefinitionVersion: row.definitionVersion, expectedDefinitionDigest: row.definitionDigest, formId: form.formId, requestId: newWorkflowRequestId(), expectedRevision: row.revision };
    state.pendingEnable = body; void act(row.workflowId, () => client.enable(body), result => result?.workflows.find(saved => saved.workflowId === row.workflowId)?.state === 'enabled' ? 'Workflow enabled for new submissions.' : 'The enable request was saved. Check the current workflow status before continuing.'); }
  function pause(row) { if (!row?.activationId || !state.metadata.canManage) return; const body = { activationId: row.activationId, expectedRevision: row.revision, requestId: newWorkflowRequestId() }; void act(row.workflowId, () => client.pause(body), result => result?.workflows.find(saved => saved.workflowId === row.workflowId)?.state === 'paused' ? 'New workflow processing is paused. Saved tasks and reviews remain available.' : 'The pause request was checked. The current workflow status is shown.'); }
  function view(run) { if (!run || !state.metadata?.canManage || state.busy) return; state.review = run; state.preview = null; state.taskConfirm = null;
    void act(run.reviewActionId, async () => { const preview = await client.source({ actionId: run.reviewActionId }); if (active() && state.review?.reviewActionId === run.reviewActionId) state.preview = preview; }, ''); }
  async function decision(run, selected) { if (!run || !state.preview || !state.metadata?.canManage || state.preview.actionId !== run.reviewActionId) return;
    void act(run.reviewActionId, async () => { const result = await client.decide({ actionId: run.reviewActionId, decision: selected }); if (!active()) return;
      state.preview = state.review = state.taskConfirm = null; const fresh = await client.status(); if (active()) { accept(fresh); pendingFocus = { ref: { kind: 'review', reviewActionId: run.reviewActionId }, isCurrent: active }; } return result;
    }, result => result?.action?.approval?.status !== (selected === 'approve' ? 'approved' : 'rejected') ? 'This review already has a saved decision. Its current status is shown.' : selected === 'approve' ? 'Internal review recorded.' : 'The review was left unapproved.'); }
  function changeTask(selected) {
    const run = state.review, confirmation = state.taskConfirm;
    if (!active() || state.busy || !state.preview || !state.metadata?.canManage || state.metadata.taskLifecycleVersion !== 1 || !run || state.preview.actionId !== run.reviewActionId || !confirmation || confirmation.decision !== selected || confirmation.taskId !== run.taskId || confirmation.expectedRevision !== run.taskRevision) return;
    const body = { taskId: run.taskId, decision: selected, expectedRevision: confirmation.expectedRevision, requestId: newWorkflowRequestId() };
    void act(run.taskId, async () => {
      try { const result = await client.taskDecision(body); if (!active()) return; const fresh = await client.status(); if (active()) { accept(fresh); state.taskConfirm = null; } return result; }
      catch (error) { state.preview = state.review = state.taskConfirm = null; throw error; }
    }, () => {
      const current = state.metadata?.runs.find(row => row.taskId === body.taskId);
      return current?.taskStatus !== (selected === 'handle' ? 'done' : 'open') ? 'This follow-up has a newer saved status. Its current status is shown.' : selected === 'handle' ? 'Follow-up marked handled by a manager.' : 'Follow-up reopened. Earlier receipts stay saved.';
    });
  }
  function taskControls(run) {
    if (state.metadata?.taskLifecycleVersion !== 1 || !run.taskStatus) return '<p class="iw-detail">Follow-up status controls are unavailable in this saved response. Refresh to check current support.</p>';
    const decision = run.taskStatus === 'done' ? 'reopen' : 'handle', disabled = state.busy ? 'disabled' : '';
    return `<section class="iw-task-control"><h4>Follow-up</h4><p data-workflow-current-task>${run.taskStatus === 'done' ? 'A manager marked this follow-up handled.' : 'This follow-up is open.'}</p>${run.lastTaskDecisionAt ? `<p class="iw-detail">${run.taskStatus === 'done' ? 'Marked handled' : 'Reopened'} ${esc(when(run.lastTaskDecisionAt))}</p>` : ''}<p class="iw-detail">This records your internal work status. A reply is handled separately.</p>${state.taskConfirm?.taskId === run.taskId ? `<div class="iw-confirm"><p>${decision === 'handle' ? 'Record that you handled this follow-up?' : 'Reopen this follow-up for more work?'}</p><button class="business-button business-button-primary" data-workflow-task-confirm="${decision}" data-workflow-control="task-action:${esc(run.taskId)}" ${disabled}>${decision === 'handle' ? 'Record handled' : 'Reopen follow-up'}</button><button class="business-text-button" data-workflow-task-cancel ${disabled}>Cancel</button></div>` : `<button class="business-button" data-workflow-task-decision="${decision}" data-workflow-control="task-action:${esc(run.taskId)}" ${disabled}>${decision === 'handle' ? 'Mark follow-up handled' : 'Reopen follow-up'}</button>`}</section>`;
  }
  function runRows(metadata) {
    let rows = metadata.runs.slice(0, 20); const pinned = metadata.runs.find(run => run.reviewActionId === state.pinnedRun);
    if (pinned && !rows.includes(pinned)) rows = [pinned, ...rows.slice(0, 19)];
    return rows.map(run => `<article class="iw-run ${run.reviewActionId === state.pinnedRun ? 'is-selected' : ''}" data-workflow-run="${esc(run.reviewActionId)}" data-workflow-task="${esc(run.taskId)}"><div><strong>${run.state === 'pending_review' ? 'Submission needs review' : run.state === 'approved' ? 'Internal review recorded' : 'Review not approved'}</strong><p>${esc(when(run.createdAt))} · Follow-up task created</p><p class="iw-task-state">${run.taskStatus === 'done' ? 'Follow-up marked handled' : run.taskStatus === 'open' ? 'Follow-up open' : 'Follow-up status unavailable'}</p>${run.reviewedAt ? `<p>Review decision ${esc(when(run.reviewedAt))}</p>` : ''}${run.lastTaskDecisionAt ? `<p>${run.taskStatus === 'done' ? 'Marked handled' : 'Reopened'} ${esc(when(run.lastTaskDecisionAt))}</p>` : ''}</div><button class="business-button" data-workflow-source="${esc(run.reviewActionId)}" data-workflow-control="source:${esc(run.reviewActionId)}" ${state.busy ? 'disabled' : ''}>${run.state === 'pending_review' ? 'Review original' : 'View original'}</button></article>`).join('');
  }
  function card(row) { const disabled = Boolean(state.busy), enabled = row.state === 'enabled';
    return `<article class="iw-workflow" data-workflow="${esc(row.workflowId)}"><div class="iw-heading"><div><h3>${esc(row.name)}</h3><span class="iw-status is-${row.state}">${labels[row.state]}</span></div></div>${row.reason ? `<p>${esc(row.reason)}</p>` : ''}
      <div class="iw-actions">${row.canEnable || row.recovery ? `<button type="button" class="business-button business-button-primary" data-workflow-enable="${esc(row.workflowId)}" ${disabled ? 'disabled' : ''}>${row.recovery ? 'Finish enabling' : 'Enable for new submissions'}</button>` : ''}${row.activationId && row.state !== 'paused' ? `<button type="button" class="business-button" data-workflow-pause="${esc(row.workflowId)}" ${disabled ? 'disabled' : ''}>Pause workflow</button>` : ''}${enabled ? `<button type="button" class="business-text-button" data-workflow-run="${esc(row.workflowId)}" ${disabled ? 'disabled' : ''}>Process waiting submissions</button>` : ''}</div>
      ${state.pause === row.workflowId ? `<div class="iw-confirm"><p>Pause new processing? Existing tasks and reviews stay saved.</p><button class="business-button" data-workflow-confirm-pause="${esc(row.workflowId)}" ${disabled ? 'disabled' : ''}>Pause new processing</button><button class="business-text-button" data-workflow-cancel-pause>Keep enabled</button></div>` : ''}
      ${row.canEnable ? '<p class="iw-detail">Only submissions arriving after enablement are included. Existing entries stay unchanged.</p>' : ''}${row.lastRunAt ? `<p class="iw-detail">Latest task created ${esc(new Date(row.lastRunAt).toLocaleString())}</p>` : ''}</article>`;
  }
  function preview() { if (!state.review) return ''; const row = state.preview?.submission;
    return `<section class="iw-preview" aria-label="Private submission review"><div class="iw-heading"><h3>Review original submission</h3><button class="business-text-button" type="button" data-workflow-close-source>Close</button></div>${row ? `<p class="iw-detail">Visitor supplied · identity unverified · private submission</p><dl><dt>Name</dt><dd>${esc(row.name || 'Not supplied')}</dd><dt>Contact supplied</dt><dd>${esc(row.email || 'Not supplied')}</dd></dl><p class="iw-message">${esc(row.message)}</p><p class="iw-detail">Review records an internal decision. Manage the follow-up status separately.</p>${state.review.state === 'pending_review' ? `<div class="iw-actions"><button class="business-button business-button-primary" data-workflow-decide="approve" ${state.busy ? 'disabled' : ''}>Record review</button><button class="business-button" data-workflow-decide="reject" ${state.busy ? 'disabled' : ''}>Leave unapproved</button></div>` : `<p class="iw-notice">${state.review.state === 'approved' ? 'Internal review recorded' : 'Review not approved'}</p>`}${taskControls(state.review)}` : '<p>Loading the protected original submission…</p>'}</section>`;
  }
  function paint() {
    if (!active()) return;
    options.onReviewState?.();
    const focused = root.ownerDocument?.activeElement?.getAttribute?.('data-workflow-control'), metadata = state.metadata, c = metadata?.counters;
    root.innerHTML = `<section class="business-panel intake-workflows" data-intake-workflows aria-busy="${Boolean(refreshing || state.busy)}"><header class="iw-heading"><div><p class="business-eyebrow">Incoming work</p><h2>Every submission gets a next step.</h2><p>Create a follow-up task, review the original, and keep a saved internal decision.</p></div><button class="business-button" type="button" data-workflow-refresh data-workflow-control="refresh" ${state.busy ? 'disabled' : ''}>Refresh</button></header>
      ${state.error ? `<p class="iw-alert" role="alert">${esc(state.error)}</p>` : ''}${state.notice ? `<p class="iw-notice" role="status">${esc(state.notice)}</p>` : ''}
      <ol class="iw-steps" aria-label="Workflow steps"><li><span>01</span>Intake arrives</li><li><span>02</span>Review original</li><li><span>03</span>Handle follow-up</li></ol><div class="iw-counts">${[['New submissions', c?.received], ['Open follow-ups', c?.openTasks], ['Pending reviews', c?.pendingReviews], ['Marked handled', c?.handledTasks]].map(([label, value]) => `<div><strong>${number(value)}</strong><span>${label}</span></div>`).join('')}</div>${metadata ? `<p class="iw-detail">${number(c.tasksCreated)} follow-up tasks created · ${number(c.outcomes)} internal review outcomes. Review and follow-up status are recorded separately.</p>` : ''}
      ${!metadata ? `<p class="iw-detail">${state.error ? 'Saved workflow state is unavailable.' : 'Checking saved workflow state…'}</p>` : !metadata.canManage ? '<p class="iw-detail">A workspace owner or administrator manages workflow setup and private reviews.</p>' : `${!metadata.forms.some(form => form.enabled) ? '<div class="iw-setup"><p>Enable your hosted intake form before this workflow can process new submissions.</p><button class="business-button" type="button" data-workflow-open-intake>Open intake settings</button></div>' : ''}${metadata.workflows.map(card).join('')}${options.showFormLink && metadata.forms.some(form => form.enabled) ? '<button class="business-text-button" type="button" data-workflow-open-intake>Back to form settings</button>' : ''}`}
      ${metadata?.runs.length ? `<section class="iw-runs" aria-label="Workflow receipts"><h3>Tasks and reviews</h3>${runRows(metadata)}${metadata.runs.length > 20 ? `<p class="iw-detail">Showing ${state.pinnedRun ? 'the selected item and recent receipts' : 'recent receipts'} · 20 of ${metadata.runs.length} saved items.</p>` : ''}</section>` : ''}${preview()}<p class="iw-detail">Internal work, review receipts and manager-recorded follow-up status. This workflow sends and publishes nothing.</p></section>`;
    root.querySelector('[data-workflow-refresh]')?.addEventListener('click', () => void refresh());
    root.querySelector('[data-workflow-open-intake]')?.addEventListener('click', () => { if (active()) options.onOpenIntake?.(); });
    root.querySelectorAll('[data-workflow-enable]').forEach(button => button.onclick = () => enable(workflow(button.dataset.workflowEnable)));
    root.querySelectorAll('[data-workflow-pause]').forEach(button => button.onclick = () => { state.pause = button.dataset.workflowPause; paint(); });
    root.querySelectorAll('[data-workflow-confirm-pause]').forEach(button => button.onclick = () => pause(workflow(button.dataset.workflowConfirmPause)));
    root.querySelector('[data-workflow-cancel-pause]')?.addEventListener('click', () => { state.pause = ''; paint(); });
    root.querySelectorAll('[data-workflow-run]').forEach(button => button.onclick = () => { const row = workflow(button.dataset.workflowRun); if (row?.activationId) void act(row.workflowId, () => client.run({ activationId: row.activationId, expectedRevision: row.revision }), 'Waiting submissions checked. Saved tasks and reviews are shown below.'); });
    root.querySelectorAll('[data-workflow-source]').forEach(button => button.onclick = () => view(state.metadata.runs.find(run => run.reviewActionId === button.dataset.workflowSource)));
    root.querySelector('[data-workflow-close-source]')?.addEventListener('click', () => { state.preview = state.review = state.taskConfirm = null; paint(); });
    root.querySelectorAll('[data-workflow-decide]').forEach(button => button.onclick = () => void decision(state.review, button.dataset.workflowDecide));
    root.querySelectorAll('[data-workflow-task-decision]').forEach(button => button.onclick = () => { if (!active() || state.busy || !state.review) return; state.taskConfirm = { taskId: state.review.taskId, decision: button.dataset.workflowTaskDecision, expectedRevision: state.review.taskRevision }; paint(); });
    root.querySelectorAll('[data-workflow-task-confirm]').forEach(button => button.onclick = () => changeTask(button.dataset.workflowTaskConfirm));
    root.querySelector('[data-workflow-task-cancel]')?.addEventListener('click', () => { state.taskConfirm = null; paint(); });
    if (focused) [...root.querySelectorAll('[data-workflow-control]')].find(button => button.getAttribute('data-workflow-control') === focused)?.focus({ preventScroll: true });
    applyFocus();
  }
  paint(); void refresh(); if (options.initialWorkflowFocus !== undefined) focus(options.initialWorkflowFocus, { isCurrent: options.isWorkflowFocusCurrent || active }); return controller;
}
