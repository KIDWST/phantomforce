/* Daily orientation from existing scoped metadata. This surface never starts
 * consent, syncs a provider, changes setup, or fetches message content. */
import { createChannelReadinessClient } from './channel-readiness.js?v=phantom-live-20261202-274';
import { createWebsiteSourceClient } from './website-source-client.js?v=phantom-live-20261202-274';
import { summarizeWorkspacePulse } from './workspace-pulse-state.js?v=phantom-live-20261202-274';

const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const date = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function renderWorkspacePulse(root, options) {
  mounted.get(root)?.destroy();
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity, isActive = () => true } = options;
  const tenantId = getTenant();
  const identity = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity?.() ?? null]);
  const captured = identity();
  let disposed = false, channelClient, websiteClient, websitePending = null, refreshPending = null;
  let channels = null, website = { state: 'unchecked', value: null };
  const active = () => {
    try { return !disposed && mounted.get(root) === controller && isActive() && identity() === captured; }
    catch { return false; }
  };
  const controller = {
    active,
    refresh,
    destroy() {
      if (disposed) return;
      disposed = true; channelClient?.destroy(); websiteClient?.destroy();
      channels = null; website = { state: 'unchecked', value: null };
      if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); }
    },
  };
  mounted.set(root, controller);
  root.innerHTML = `<section class="business-panel workspace-pulse" data-workspace-pulse aria-labelledby="workspace-pulse-title" aria-busy="true">
    <header class="workspace-pulse-heading"><div><p class="business-eyebrow">${esc(options.workspaceName || 'Your workspace')} / Daily view</p><h2 id="workspace-pulse-title">Bring everything into focus.</h2></div><button type="button" class="business-button business-button-small" data-pulse-refresh>Refresh status</button></header>
    <p class="workspace-pulse-caption">Your channels, your website, your next move.</p>
    <div class="workspace-pulse-next" data-pulse-next></div>
    <div class="workspace-pulse-sources" data-pulse-sources></div>
    <footer class="workspace-pulse-footer"><p data-pulse-receipt role="status" aria-live="polite"></p><nav aria-label="Workspace activity"><button type="button" class="business-text-button" data-pulse-inbox>Open Inbox <span aria-hidden="true">↗</span></button><button type="button" class="business-text-button" data-pulse-analytics>Open Analytics <span aria-hidden="true">↗</span></button><button type="button" class="business-text-button" data-pulse-channels>All setup <span aria-hidden="true">↗</span></button></nav></footer>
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
  }
  function paint() {
    if (!active()) { controller.destroy(); return; }
    const view = summarizeWorkspacePulse({ channels, website, intentChannels: options.intentChannels, now: Date.now() });
    const busy = Boolean(channels?.loading || website.state === 'loading');
    panel.setAttribute('aria-busy', String(busy)); refreshButton.disabled = busy;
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
    const focusedSource = sources.contains(root.ownerDocument?.activeElement) ? root.ownerDocument.activeElement.dataset.pulseSource : null;
    sources.innerHTML = `<button type="button" class="workspace-pulse-source" data-pulse-source="channels"><span class="workspace-pulse-source-label"><span class="workspace-pulse-symbol" aria-hidden="true">◉</span> Channels</span><strong>${esc(channelLabel)}</strong><small>${esc(channelDetail)}</small><span class="workspace-pulse-source-link">Review connections <span aria-hidden="true">→</span></span></button>
      <button type="button" class="workspace-pulse-source" data-pulse-source="website"><span class="workspace-pulse-source-label"><span class="workspace-pulse-symbol" aria-hidden="true">↗</span> Website</span><strong>${esc(view.website.label)}</strong><small>${esc(websiteDetail)}</small><span class="workspace-pulse-source-link">Website setup <span aria-hidden="true">→</span></span></button>`;
    sources.querySelector('[data-pulse-source="channels"]').addEventListener('click', () => navigate({ kind: 'channels' }));
    sources.querySelector('[data-pulse-source="website"]').addEventListener('click', () => navigate({ kind: 'website' }));
    if (focusedSource === 'channels' || focusedSource === 'website') sources.querySelector(`[data-pulse-source="${focusedSource}"]`).focus({ preventScroll: true });
    const focused = nextRoot.contains(root.ownerDocument?.activeElement);
    nextRoot.innerHTML = `<div><p class="business-eyebrow">${busy ? 'Checking your next step' : 'Next move'}</p><h3>${esc(view.next.title)}</h3><p>${esc(view.next.detail)}</p></div><button type="button" class="business-button business-button-primary" data-pulse-action>${esc(view.next.label)} <span aria-hidden="true">→</span></button>`;
    const nextButton = nextRoot.querySelector('[data-pulse-action]');
    nextButton.addEventListener('click', () => navigate(view.next.action));
    if (focused) nextButton.focus({ preventScroll: true });
    receipt.textContent = busy ? 'Checking saved workspace status…' : view.website.state === 'error' || ['error', 'partial'].includes(view.channels.state)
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
  function refresh() {
    if (!active()) { controller.destroy(); return Promise.resolve(); }
    if (refreshPending) return refreshPending;
    refreshPending = Promise.allSettled([channelClient.refresh(), loadWebsite()]).finally(() => { refreshPending = null; });
    return refreshPending;
  }
  const clientOptions = { ...options, getTenant, getToken, getSessionId, getIdentity: identity, isActive: active,
    onInvalidate: () => { controller.destroy(); options.onInvalidate?.(); } };
  channelClient = createChannelReadinessClient({ ...clientOptions, onUpdate: value => { if (active()) { channels = value; paint(); } } });
  websiteClient = createWebsiteSourceClient(clientOptions);
  refreshButton.addEventListener('click', () => { void refresh(); });
  root.querySelector('[data-pulse-inbox]').addEventListener('click', () => navigate({ kind: 'inbox' }));
  root.querySelector('[data-pulse-analytics]').addEventListener('click', () => navigate({ kind: 'analytics' }));
  root.querySelector('[data-pulse-channels]').addEventListener('click', () => navigate({ kind: 'channels' }));
  paint(); void refresh();
  return controller;
}
