/* Daily orientation from existing scoped metadata. This surface never starts
 * consent, syncs a provider, changes setup, or fetches message content. */
import { createChannelReadinessClient } from './channel-readiness.js?v=phantom-live-20261211-296';
import { createWebsiteSourceClient } from './website-source-client.js?v=phantom-live-20261211-296';
import { createIntakeWorkflowClient } from './intake-workflow-client.js?v=phantom-live-20261211-296';
import { summarizeWorkspacePulse } from './workspace-pulse-state.js?v=phantom-live-20261211-296';

const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const date = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function renderWorkspacePulse(root, options) {
  mounted.get(root)?.destroy();
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity, isActive = () => true } = options;
  const tenantId = getTenant();
  // Match hosted intake's explicit retired-commerce exclusion before creating
  // its client. Other source families keep their existing scoped behavior.
  const workflowsSupported = tenantId !== 'occasionally-odd';
  const identity = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity?.() ?? null]);
  const captured = identity();
  let disposed = false, channelClient, websiteClient, workflowClient, websitePending = null, workflowPending = null, workflowRefreshQueued = null, workflowGeneration = 0, refreshPending = null;
  let channels = null, website = { state: 'unchecked', value: null }, workflows = { state: workflowsSupported ? 'unchecked' : 'unsupported', value: null };
  const active = () => {
    try { return !disposed && mounted.get(root) === controller && isActive() && identity() === captured; }
    catch { return false; }
  };
  const controller = {
    active,
    refresh,
    refreshWorkflows,
    destroy() {
      if (disposed) return;
      disposed = true; workflowGeneration++; channelClient?.destroy(); websiteClient?.destroy(); workflowClient?.destroy();
      channels = null; website = { state: 'unchecked', value: null }; workflows = { state: 'unchecked', value: null };
      if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); }
    },
  };
  mounted.set(root, controller);
  root.innerHTML = `<section class="business-panel workspace-pulse" data-workspace-pulse aria-labelledby="workspace-pulse-title" aria-busy="true">
    <header class="workspace-pulse-heading"><div><p class="business-eyebrow">Workspace queue</p><h2 id="workspace-pulse-title">${workflowsSupported ? 'Needs your decision' : 'Workspace status'}</h2></div><button type="button" class="business-button business-button-small" data-pulse-refresh aria-label="Refresh workspace status" title="Refresh status">↻</button></header>
    ${workflowsSupported ? '<div class="workspace-pulse-counts" aria-label="Separate internal work counts"><button type="button" data-pulse-review-count><strong>—</strong><span>Pending reviews</span></button><button type="button" data-pulse-task-count><strong>—</strong><span>Open follow-ups</span></button></div>' : ''}
    <div class="workspace-pulse-next" data-pulse-next></div>
    <details class="workspace-pulse-health"><summary>Connections & source health</summary><div class="workspace-pulse-sources" data-pulse-sources></div><p data-pulse-receipt role="status" aria-live="polite"></p></details>
    <footer class="workspace-pulse-footer"><nav aria-label="Workspace activity"><button type="button" class="business-text-button" data-pulse-inbox>Inbox <span aria-hidden="true">↗</span></button><button type="button" class="business-text-button" data-pulse-analytics>Analytics <span aria-hidden="true">↗</span></button><button type="button" class="business-text-button" data-pulse-channels>All setup <span aria-hidden="true">↗</span></button></nav></footer>
  </section>`;
  const panel = root.querySelector('[data-workspace-pulse]');
  const refreshButton = root.querySelector('[data-pulse-refresh]');
  const sources = root.querySelector('[data-pulse-sources]');
  const nextRoot = root.querySelector('[data-pulse-next]');
  const receipt = root.querySelector('[data-pulse-receipt]');

  function navigate(action) {
    if (!active()) { controller.destroy(); return; }
    if (action?.kind === 'provider') options.onOpenConnection?.(action.providerId);
    else if (action?.kind === 'website') options.onOpenWebsite?.();
    else if (action?.kind === 'channels') options.onOpenChannels?.();
    else if (action?.kind === 'inbox') options.onOpenInbox?.();
    else if (action?.kind === 'analytics') options.onOpenAnalytics?.();
    else if (action?.kind === 'workflow' && workflowsSupported) options.onOpenWorkflow?.(action.focus);
  }
  function paint() {
    if (!active()) { controller.destroy(); return; }
    const view = summarizeWorkspacePulse({ channels, website, workflows, intentChannels: options.intentChannels, now: Date.now() });
    const busy = Boolean(channels?.loading || website.state === 'loading' || workflows.state === 'loading');
    panel.setAttribute('aria-busy', String(busy)); refreshButton.disabled = busy;
    const reviews = root.querySelector('[data-pulse-review-count] strong'), tasks = root.querySelector('[data-pulse-task-count] strong');
    if (reviews) reviews.textContent = view.workflows.pendingReviewCount === null ? '—' : String(view.workflows.pendingReviewCount);
    if (tasks) tasks.textContent = view.workflows.openTaskCount === null ? '—' : String(view.workflows.openTaskCount);
    const channelDetail = view.channels.lastSavedActivityAt
      ? 'Latest saved provider activity ' + date(view.channels.lastSavedActivityAt) + '. Coverage varies by source.'
      : ['error', 'partial', 'unchecked', 'loading'].includes(view.channels.state) ? 'Some source status is still unverified. Review channel details before choosing a setup action.'
      : 'Connection setup and saved activity are separate. No successful activity sync is reported here yet.';
    const channelLabel = view.channels.readableCount > 0 ? `${view.channels.readableCount} visible readable ${view.channels.readableCount === 1 ? 'connection' : 'connections'}` : view.channels.label;
    const websiteDetail = view.website.state !== 'ready'
      ? 'Saved website setup and browser receipts have not been verified.'
      : view.website.enabledCount === 0 && view.website.installationCount > 0
      ? 'Collection is paused. Review saved settings before expecting more browser signals.'
      : view.website.lastCurrentReceiptAt
      ? 'Current install code last received a browser signal ' + date(view.website.lastCurrentReceiptAt) + '.'
      : view.website.canManage ? 'Add your site, install its current code, then check for its first browser signal.' : 'A workspace manager controls installation and collection settings.';
    const workflowDetail = view.workflows.state !== 'ready' ? 'Saved internal work is unverified. Other available sources remain independent.'
      : view.workflows.pendingReviewCount > 0 ? 'Original submissions stay private. Opening a review does not approve it or finish its follow-up.'
      : view.workflows.openTaskCount > 0 ? 'Follow-up tasks remain open until an authorized person records the work handled.'
      : view.workflows.lastHandledAt ? 'Latest recorded handled task ' + date(view.workflows.lastHandledAt) + '.'
      : 'Only saved tasks and decisions count. No contact or delivery is inferred.';
    const focusedSource = sources.contains(root.ownerDocument?.activeElement) ? root.ownerDocument.activeElement.dataset.pulseSource : null;
    sources.innerHTML = `${workflowsSupported ? `<button type="button" class="workspace-pulse-source" data-pulse-source="workflow"><span class="workspace-pulse-source-label"><span class="workspace-pulse-symbol" aria-hidden="true">◈</span> Internal work</span><strong>${esc(view.workflows.label)}</strong><small>${esc(workflowDetail)}</small><span class="workspace-pulse-source-link">View tasks and reviews <span aria-hidden="true">→</span></span></button>` : ''}
      <button type="button" class="workspace-pulse-source" data-pulse-source="channels"><span class="workspace-pulse-source-label"><span class="workspace-pulse-symbol" aria-hidden="true">◉</span> Channels</span><strong>${esc(channelLabel)}</strong><small>${esc(channelDetail)}</small><span class="workspace-pulse-source-link">Review connections <span aria-hidden="true">→</span></span></button>
      <button type="button" class="workspace-pulse-source" data-pulse-source="website"><span class="workspace-pulse-source-label"><span class="workspace-pulse-symbol" aria-hidden="true">↗</span> Website</span><strong>${esc(view.website.label)}</strong><small>${esc(websiteDetail)}</small><span class="workspace-pulse-source-link">Website setup <span aria-hidden="true">→</span></span></button>`;
    sources.querySelector('[data-pulse-source="channels"]').addEventListener('click', () => navigate({ kind: 'channels' }));
    sources.querySelector('[data-pulse-source="website"]').addEventListener('click', () => navigate({ kind: 'website' }));
    sources.querySelector('[data-pulse-source="workflow"]')?.addEventListener('click', () => navigate({ kind: 'workflow' }));
    if (['workflow', 'channels', 'website'].includes(focusedSource)) sources.querySelector(`[data-pulse-source="${focusedSource}"]`)?.focus({ preventScroll: true });
    const focused = nextRoot.contains(root.ownerDocument?.activeElement);
    nextRoot.innerHTML = `<div><p class="business-eyebrow">${busy ? 'Checking status' : view.next.action.kind === 'workflow' ? 'Next decision' : 'Next available action'}</p><h3>${esc(view.next.title)}</h3></div><button type="button" class="business-button business-button-primary" data-pulse-action title="${esc(view.next.detail)}">${esc(view.next.label)} <span aria-hidden="true">→</span></button>`;
    const nextButton = nextRoot.querySelector('[data-pulse-action]');
    nextButton.addEventListener('click', () => navigate(view.next.action));
    if (focused) nextButton.focus({ preventScroll: true });
    receipt.textContent = busy ? 'Checking saved workspace status…' : view.website.state === 'error' || view.workflows.state === 'error' || ['error', 'partial'].includes(view.channels.state)
      ? 'Some status could not be verified. Open setup to review access.' : view.channels.checkedAt
      ? 'Status checked ' + date(view.channels.checkedAt) + '. This check does not sync activity.'
      : 'Some status could not be verified. Open setup to review access.';
  }
  async function loadWebsite() {
    if (websitePending) return websitePending;
    website = { state: 'loading', value: null }; paint();
    websitePending = (async () => {
      try {
        const value = await websiteClient.load();
        if (!active()) return;
        // Discard identity, origins and public installation code immediately.
        website = { state: 'ready', value: { canManage: value.canManage, installations: value.installations.map(row => ({ enabled: row.enabled, state: row.state, currentPublicLastReceivedAt: row.currentPublicLastReceivedAt })) } };
      } catch {
        if (active()) website = { state: 'error', value: null };
      } finally { websitePending = null; if (active()) paint(); }
    })();
    return websitePending;
  }
  async function loadWorkflows(force = false) {
    if (!workflowsSupported) return;
    if (workflowPending && !force) return workflowPending;
    const generation = ++workflowGeneration;
    workflows = { state: 'loading', value: null }; paint();
    workflowPending = (async () => {
      try {
        const value = await workflowClient.status(); if (!active() || generation !== workflowGeneration) return;
        // Retain only safe aggregate fields, dates and current task/review
        // locators. Definition names, forms and prepared recovery stay elsewhere.
        workflows = { state: 'ready', value: { canManage: value.canManage, taskLifecycleVersion: value.taskLifecycleVersion,
          counters: { pendingReviews: value.counters.pendingReviews, openTasks: value.counters.openTasks, handledTasks: value.counters.handledTasks },
          runs: value.runs.map(row => ({ reviewActionId: row.reviewActionId, taskId: row.taskId, state: row.state, createdAt: row.createdAt, taskStatus: row.taskStatus,
            taskRevision: row.taskRevision, reviewedAt: row.reviewedAt, outcomeAt: row.outcomeAt, taskHandledAt: row.taskHandledAt })) } };
      } catch { if (active() && generation === workflowGeneration) workflows = { state: 'error', value: null }; }
      finally { if (generation === workflowGeneration) workflowPending = null; if (active()) paint(); }
    })(); return workflowPending;
  }
  function refreshWorkflows() {
    if (!active()) { controller.destroy(); return Promise.resolve(); }
    if (!workflowsSupported) return Promise.resolve();
    // A completed task/review invalidates older reads immediately. A fresh
    // metadata successor may finish before a held prior body; only the current
    // generation can paint. Same-turn notifications share that successor.
    workflowGeneration++;
    if (workflowRefreshQueued) return workflowRefreshQueued;
    workflowRefreshQueued = Promise.resolve().then(() => { workflowRefreshQueued = null; if (!active()) { controller.destroy(); return; } return loadWorkflows(true); });
    return workflowRefreshQueued;
  }
  function refresh() {
    if (!active()) { controller.destroy(); return Promise.resolve(); }
    if (refreshPending) return refreshPending;
    refreshPending = Promise.allSettled([channelClient.refresh(), loadWebsite(), loadWorkflows()]).finally(() => { refreshPending = null; });
    return refreshPending;
  }
  const clientOptions = { ...options, getTenant, getToken, getSessionId, getIdentity: identity, isActive: active,
    onInvalidate: () => { controller.destroy(); options.onInvalidate?.(); } };
  channelClient = createChannelReadinessClient({ ...clientOptions, onUpdate: value => { if (active()) { channels = value; paint(); } } });
  websiteClient = createWebsiteSourceClient(clientOptions);
  if (workflowsSupported) workflowClient = createIntakeWorkflowClient({ ...clientOptions, tenantId });
  refreshButton.addEventListener('click', () => { void refresh(); });
  root.querySelector('[data-pulse-inbox]').addEventListener('click', () => navigate({ kind: 'inbox' }));
  root.querySelector('[data-pulse-analytics]').addEventListener('click', () => navigate({ kind: 'analytics' }));
  root.querySelector('[data-pulse-channels]').addEventListener('click', () => navigate({ kind: 'channels' }));
  function queueFocus(kind) {
    if (!active() || !workflowsSupported) return;
    const value = workflows.state === 'ready' ? workflows.value : null;
    const rows = value?.canManage ? value.runs.slice().sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.reviewActionId.localeCompare(b.reviewActionId)) : [];
    const run = rows.find(row => kind === 'review' ? row.state === 'pending_review' : row.taskStatus === 'open' && value.taskLifecycleVersion === 1 && Number.isSafeInteger(row.taskRevision) && row.taskRevision > 0);
    navigate({kind:'workflow',...(run ? {focus:kind === 'review' ? {kind:'review',reviewActionId:run.reviewActionId} : {kind:'task',taskId:run.taskId,expectedRevision:run.taskRevision}} : {})});
  }
  root.querySelector('[data-pulse-review-count]')?.addEventListener('click', () => queueFocus('review'));
  root.querySelector('[data-pulse-task-count]')?.addEventListener('click', () => queueFocus('task'));
  paint(); void refresh();
  return controller;
}
