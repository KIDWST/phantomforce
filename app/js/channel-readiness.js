/* Workspace channel status uses saved metadata only. Every request is scoped
 * to one current workspace/login; this module never syncs provider activity. */
import { createGmailMailboxClient } from './gmail-mailbox-client.js?v=phantom-live-20261209-294';
import { createYouTubeWorkspaceClient } from './youtube-workspace-client.js?v=phantom-live-20261209-294';
import { createFacebookPagesClient } from './facebook-pages-client.js?v=phantom-live-20261209-294';
import { createInstagramClient } from './instagram-client.js?v=phantom-live-20261209-294';
import { summarizeGmail, summarizeYouTube, summarizeFacebook, summarizeInstagram, summarizeGeneric } from './channel-readiness-state.js?v=phantom-live-20261209-294';

const PROVIDERS = Object.freeze(['gmail', 'youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest']);
const GENERIC = new Set(['tiktok', 'x', 'linkedin', 'pinterest']);
const ROUTES = new Set(['/api/business-workspaces/mailboxes', '/api/business-workspaces/youtube', '/api/business-workspaces/facebook-pages', '/api/business-workspaces/instagram', '/phantom-ai/ops/social-analytics/status']);
const SUMMARIZERS = Object.freeze({ gmail: summarizeGmail, youtube: summarizeYouTube, facebook: summarizeFacebook, instagram: summarizeInstagram, generic: summarizeGeneric });
const SCOPED_EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const GENERIC_CHANGED_EVENT = 'pf:social-connection-change';
const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const changed = () => Object.assign(new Error('The workspace or sign-in changed. Reopen Channels.'), { name: 'AbortError', code: 'channel_scope_changed' });
const invalid = () => Object.assign(new Error('Channel status could not be verified.'), { code: 'channel_metadata_invalid' });
const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
const clone = value => JSON.parse(JSON.stringify(value));
function failure(error) { return error?.status === 401 ? 'sign_in_required' : error?.status === 403 || error?.status === 404 ? 'access_denied' : error?.code === 'channel_metadata_invalid' || error?.code === 'response_scope_mismatch' ? 'invalid_response' : error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'timeout' : 'temporarily_unavailable'; }

export function createChannelReadinessClient(options) {
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity, isActive = () => true, eventTarget = globalThis.window,
    fetcher = (...args) => fetch(...args), now = Date.now, onUpdate = () => {}, onInvalidate = () => {} } = options;
  if (typeof getTenant !== 'function') throw invalid();
  const tenantId = options.tenantId ?? getTenant(), token = getToken(), sessionId = getSessionId();
  if (typeof tenantId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(tenantId) || typeof token !== 'string' || typeof sessionId !== 'string') throw invalid();
  const identity = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity ? getIdentity() : null]);
  const capturedIdentity = identity(), requests = new Set(), clients = {}, summaries = new Map(), states = new Map(), revisions = new Map(PROVIDERS.map(id => [id, 0]));
  let disposed = false, inFlight = null, checkedAt = null;
  const active = () => { try { return !disposed && isActive() && identity() === capturedIdentity && getTenant() === tenantId; } catch { return false; } };
  function invalidate() {
    if (disposed) return; disposed = true;
    for (const controller of requests) controller.abort(); requests.clear();
    for (const client of Object.values(clients)) client.destroy();
    for (const event of SCOPED_EVENTS) eventTarget?.removeEventListener(event, invalidate);
    eventTarget?.removeEventListener('storage', checkScope);
    eventTarget?.removeEventListener(GENERIC_CHANGED_EVENT, genericChanged);
    summaries.clear(); states.clear(); checkedAt = null; onInvalidate();
  }
  function checkScope() { if (!active()) invalidate(); }
  function requireActive() { if (!active()) { invalidate(); throw changed(); } }
  const context = () => ({ tenantId, now: Math.trunc(now()) });
  function unknown(group) { const result = SUMMARIZERS[group](undefined, context()); return Array.isArray(result) ? result : [result]; }
  for (const group of Object.keys(SUMMARIZERS)) for (const summary of unknown(group)) { summaries.set(summary.id, summary); states.set(summary.id, { state: 'unchecked', failure: null }); }
  function snapshot() {
    if (!active()) { invalidate(); return null; }
    return freeze({ tenantId, loading: [...states.values()].some(value => value.state === 'loading'), checkedAt,
      providers: PROVIDERS.map(id => ({ ...clone(summaries.get(id)), load: { ...states.get(id) } })) });
  }
  function emit() { const value = snapshot(); if (value) onUpdate(value); }
  function genericChanged(event) {
    if (!active()) { invalidate(); return; }
    const detail = event?.detail;
    if (!detail || detail.tenant_id !== tenantId || !GENERIC.has(detail.platform)) return;
    const id = detail.platform;
    revisions.set(id, revisions.get(id) + 1);
    summaries.set(id, unknown('generic').find(summary => summary.id === id));
    states.set(id, { state: 'unchecked', failure: null }); checkedAt = null; emit();
  }
  async function scopedFetch(path, init = {}) {
    requireActive();
    if (!ROUTES.has(path) || (init.method || 'GET') !== 'GET' || init.body !== undefined) throw invalid();
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000); requests.add(controller);
    const headers = new Headers(init.headers); headers.set('x-phantomforce-business', tenantId);
    if (token) headers.set('authorization', 'Bearer ' + token); else headers.delete('authorization');
    if (sessionId) headers.set('x-phantomforce-session', sessionId); else headers.delete('x-phantomforce-session');
    const signal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal;
    let reader, response;
    try {
      response = await fetcher(path, { ...init, method: 'GET', headers, signal, cache: 'no-store', redirect: 'error', credentials: 'same-origin' });
      requireActive(); if (signal.aborted) throw Object.assign(new Error('Status check timed out.'), { name: 'AbortError' });
      reader = response.body?.getReader?.(); if (!reader) throw invalid();
      let size = 0; const chunks = [];
      for (;;) {
        const part = await reader.read(); requireActive(); if (signal.aborted) throw Object.assign(new Error('Status check timed out.'), { name: 'AbortError' });
        if (part.done) break; size += part.value.byteLength;
        if (size > 512 * 1024) throw invalid(); chunks.push(part.value);
      }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      requireActive();
      return new Response(bytes, { status: response.status, headers: { 'content-type': 'application/json' } });
    } catch (error) { controller.abort(); if (reader) await reader.cancel().catch(() => {}); else await response?.body?.cancel?.().catch(() => {}); throw error; }
    finally { reader?.releaseLock(); clearTimeout(timer); requests.delete(controller); }
  }
  const clientOptions = { tenantId, getTenant, getToken: () => token, getSessionId: () => sessionId, getIdentity: identity, isActive: active,
    fetcher: scopedFetch, eventTarget, onInvalidate: invalidate };
  clients.gmail = createGmailMailboxClient(clientOptions); clients.youtube = createYouTubeWorkspaceClient(clientOptions);
  clients.facebook = createFacebookPagesClient(clientOptions); clients.instagram = createInstagramClient(clientOptions);
  for (const event of SCOPED_EVENTS) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener('storage', checkScope);
  eventTarget?.addEventListener(GENERIC_CHANGED_EVENT, genericChanged);
  async function loadGeneric() {
    const response = await scopedFetch('/phantom-ai/ops/social-analytics/status'), value = await response.json().catch(() => { throw invalid(); });
    requireActive();
    if (!response.ok || value?.ok !== true) throw Object.assign(new Error('Saved social status is unavailable.'), { status: response.status });
    if (value.tenant_id !== tenantId) throw invalid();
    // Native providers in the generic catalog are never a fallback for native metadata.
    return { ok: true, tenant_id: tenantId, can_manage_accounts: value.can_manage_accounts,
      social_connections: { schemaVersion: value.social_connections?.schemaVersion,
        providers: Array.isArray(value.social_connections?.providers) ? value.social_connections.providers.filter(row => GENERIC.has(row?.provider)) : null } };
  }
  function refresh() {
    try { requireActive(); } catch (error) { return Promise.reject(error); }
    if (inFlight) return inFlight;
    checkedAt = null;
    const startedRevisions = new Map(revisions);
    for (const group of Object.keys(SUMMARIZERS)) for (const summary of unknown(group)) { summaries.set(summary.id, summary); states.set(summary.id, { state: 'loading', failure: null }); }
    const work = Promise.all(Object.keys(SUMMARIZERS).map(async group => {
      let results, reason = null;
      try { const raw = group === 'generic' ? await loadGeneric() : await clients[group].load(); requireActive();
        const value = SUMMARIZERS[group](raw, context()); results = Array.isArray(value) ? value : [value];
      } catch (error) { if (!active()) { invalidate(); throw changed(); } reason = failure(error); results = unknown(group); }
      requireActive();
      for (const summary of results) {
        if (startedRevisions.get(summary.id) !== revisions.get(summary.id)) continue;
        summaries.set(summary.id, summary); states.set(summary.id, { state: reason || summary.metadata !== 'available' ? 'error' : 'ready', failure: reason || (summary.metadata === 'available' ? null : 'invalid_response') });
      }
      emit();
    })).then(() => { requireActive(); checkedAt = [...states.values()].some(value => value.state === 'unchecked') ? null : new Date(now()).toISOString(); emit(); return snapshot(); });
    inFlight = work.finally(() => { inFlight = null; }); emit(); return inFlight;
  }
  return { active, snapshot, refresh, destroy: invalidate };
}

const FEATURES = Object.freeze({ email: 'Mail', sending: 'Sending', comments: 'Comments and replies', analytics: 'Analytics', reviews: 'Reviews', liveUpdates: 'Forward updates', reactionSnapshots: 'Post reaction counts', media: 'Media', mediaLikeSnapshots: 'Media like counts' });
const COVERAGE = Object.freeze({ unknown: 'Unknown', not_reported: 'Not reported by status', not_supported: 'Not supported by this connection', limited_access: 'Limited access', not_requested: 'Not requested', not_synced: 'Not synced', cached: 'Mailbox cache accessible', ready: 'Saved coverage available', partial: 'Bounded saved coverage', unavailable: 'Unavailable', attention: 'Needs attention', historical_unavailable: 'Historical backfill unavailable', events_not_subscribed: 'Forward events not enabled', events_ready: 'Forward events enabled', not_subscribed: 'Not enabled' });
const ERRORS = Object.freeze({ sign_in_required: 'Sign in again to check access.', access_denied: 'Status is unavailable to your current account.', invalid_response: 'The saved status response could not be verified.', timeout: 'The status check timed out. Try again.', temporarily_unavailable: 'Saved status is temporarily unavailable.' });
const dateLabel = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'No successful sync reported';
function setupLabel(provider) { return ({ ready: 'Connection setup ready', app_available: 'App credentials saved', configuration_required: 'Setup required', review_pending: 'Provider review pending', attention: 'Setup needs attention', unknown: 'Setup status unknown' })[provider.setup.state] || 'Setup status unknown'; }
function accessLabel(provider) {
  const count = provider.counts;
  if (provider.load.state === 'unchecked') return 'Not checked';
  if (provider.load.state === 'loading') return 'Checking saved status';
  if (provider.load.state === 'error') return 'Access not verified';
  if (provider.connectionState === 'REAUTH_REQUIRED') return 'Reconnect required';
  if (provider.connectionState === 'DEGRADED') return 'Connection needs attention';
  if (provider.connectionState === 'LIMITED_PERMISSIONS') return 'Limited permissions';
  if (count.readableVisible > 0) {
    const readable = `${count.readableVisible} readable ${count.readableVisible === 1 ? 'connection' : 'connections'}`;
    return count.attentionVisible > 0 ? `${readable}; ${count.attentionVisible} ${count.attentionVisible === 1 ? 'needs' : 'need'} attention` : readable;
  }
  if (count.attentionVisible > 0) return 'Connection needs attention';
  if (count.savedVisible > 0) return 'Saved authorization';
  if (count.pendingVisible > 0) return count.waitingVisible === count.pendingVisible ? 'Sign-in waiting' : 'Unfinished authorization';
  if (count.savedVisible === 0) {
    if (provider.connectionState) return 'No saved authorization reported';
    if (provider.setup.state === 'ready') return provider.access.canManage === true ? 'No saved connections reported' : 'No accessible connections reported';
    return 'Connection inventory not verified';
  }
  return 'Saved access status unknown';
}
function authorizationNote(counts) {
  if (!(counts.pendingVisible > 0)) return '';
  const parts = [];
  if (counts.waitingVisible > 0) parts.push(`${counts.waitingVisible} ${counts.waitingVisible === 1 ? 'sign-in is' : 'sign-ins are'} waiting for completion.`);
  if (counts.freshAuthorizationRequiredVisible > 0) parts.push(`${counts.freshAuthorizationRequiredVisible} unfinished ${counts.freshAuthorizationRequiredVisible === 1 ? 'authorization requires' : 'authorizations require'} a fresh sign-in.`);
  if (counts.recoveryRequiredVisible > 0) parts.push(`${counts.recoveryRequiredVisible} interrupted ${counts.recoveryRequiredVisible === 1 ? 'authorization needs' : 'authorizations need'} review in connection settings.`);
  const classified = (counts.waitingVisible || 0) + (counts.freshAuthorizationRequiredVisible || 0) + (counts.recoveryRequiredVisible || 0);
  if (classified < counts.pendingVisible) parts.push('An unfinished authorization needs review in connection settings.');
  return parts.join(' ') + ' Existing accepted connections are separate. Actions depend on your current access.';
}
function orderedProviders(view, intentChannels = []) {
  const ids = [], intents = new Map();
  for (const intent of Array.isArray(intentChannels) ? intentChannels.slice(0, 40) : []) {
    const id = intent?.id === 'email' ? 'gmail' : intent?.id;
    if (!PROVIDERS.includes(id) || ids.includes(id)) continue;
    ids.push(id); intents.set(id, { name: String(intent.name || '').slice(0, 120), detail: String(intent.detail || '').slice(0, 500) });
  }
  return [...ids, ...PROVIDERS.filter(id => !ids.includes(id))].map(id => ({ provider: view.providers.find(provider => provider.id === id), intent: intents.get(id) })).filter(value => value.provider);
}
export function channelReadinessCards(view, { intentChannels = [], expanded = [] } = {}) {
  const open = new Set(expanded);
  return orderedProviders(view, intentChannels).map(({ provider, intent }) => {
    const ready = provider.load.state === 'ready', attention = ready && provider.counts.attentionVisible > 0;
    const detail = Object.entries(provider.operations).filter(([key]) => Object.hasOwn(FEATURES, key)).map(([key, operation]) => `<li><strong>${esc(FEATURES[key])}</strong><span>${Object.entries(operation.coverage).map(([state, count]) => `${esc(COVERAGE[state] || 'Unknown')}${operation.visibleRecords > 1 ? ' (' + count + ')' : ''}`).join('; ')}</span>${operation.lastSuccessfulSyncAt ? `<small>Saved ${esc(dateLabel(operation.lastSuccessfulSyncAt))}</small>` : ''}</li>`).join('');
    return `<article class="channel-readiness-card" data-channel-provider="${provider.id}"><header><h3>${esc(provider.label)}</h3><span class="channel-readiness-badge${attention ? ' is-attention' : ''}">${esc(accessLabel(provider))}</span></header>${intent ? `<p class="channel-readiness-intent">Workspace focus: ${esc(intent.name)}${intent.detail ? ' - ' + esc(intent.detail) : ''}</p>` : ''}<dl><div><dt>Setup</dt><dd>${ready ? esc(setupLabel(provider)) : 'Not verified'}</dd></div><div><dt>Access</dt><dd>${ready ? provider.access.canManage ? 'Workspace administrator view' : 'Only sources accessible to you' : 'Not verified'}</dd></div><div><dt>Saved activity</dt><dd>${ready ? esc(dateLabel(provider.lastSuccessfulSyncAt)) : 'Not verified'}</dd></div></dl>${provider.load.state === 'error' ? `<p class="channel-readiness-error">${esc(ERRORS[provider.load.failure] || ERRORS.temporarily_unavailable)}</p>` : ''}${ready && provider.counts.pendingVisible > 0 ? `<p class="channel-readiness-note">${esc(authorizationNote(provider.counts))}</p>` : ''}${ready && provider.stagedVisible > 0 ? '<p class="channel-readiness-note">A bounded sync has unfinished work. Saved activity above is already committed.</p>' : ''}${ready && !provider.counts.workspaceTotalsKnown ? '<p class="channel-readiness-note">Counts reflect visible connections.</p>' : ''}${ready && detail ? `<details data-channel-detail="${provider.id}"${open.has(provider.id) ? ' open' : ''}><summary>Feature coverage</summary><ul>${detail}</ul>${GENERIC.has(provider.id) ? '<p class="channel-readiness-note">A saved authorization does not establish a comment inbox or fresh analytics.</p>' : ''}</details>` : ''}<button type="button" class="business-button business-button-small" data-channel-open="${provider.id}">${ready && provider.access.canStartConnection ? 'Manage connections' : 'View connections'}</button></article>`;
  }).join('');
}
export function renderChannelReadiness(root, options) {
  mounted.get(root)?.destroy();
  let disposed = false, client;
  const controller = { refresh: () => client.refresh(), destroy() { if (disposed) return; disposed = true; client?.destroy(); if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); } } };
  mounted.set(root, controller);
  const metricool = options.getTenant() === 'client-chicagoshots';
  root.innerHTML = `<section class="business-panel channel-readiness" data-channel-readiness aria-labelledby="channel-readiness-title"><div class="business-panel-heading"><div><p class="business-eyebrow">Workspace channels</p><h2 id="channel-readiness-title">${metricool ? 'Direct connection status' : 'Connection status'}</h2></div><button type="button" class="business-button business-button-small" data-channel-refresh>Refresh status</button></div><p class="business-muted">${metricool ? 'Direct connections support native features such as Inbox comments. <a href="#page/business-social">View Metricool accounts</a>.' : 'Saved connection metadata for this workspace. A status check does not sync provider activity.'}</p><p class="channel-readiness-progress" role="status" data-channel-progress></p><div class="channel-readiness-grid" data-channel-grid></div>${options.onOpenInbox || options.onOpenAnalytics ? `<footer class="channel-readiness-links">${options.onOpenInbox ? '<button type="button" class="business-text-button" data-channel-inbox>Open Inbox</button>' : ''}${options.onOpenAnalytics ? '<button type="button" class="business-text-button" data-channel-analytics>Open Analytics</button>' : ''}</footer>` : ''}</section>`;
  const panel = root.querySelector('[data-channel-readiness]'), button = root.querySelector('[data-channel-refresh]'), progress = root.querySelector('[data-channel-progress]'), grid = root.querySelector('[data-channel-grid]');
  const current = () => !disposed && mounted.get(root) === controller;
  const paint = view => {
    if (!current() || !view) return;
    const expanded = [...grid.querySelectorAll('details[open]')].map(detail => detail.dataset.channelDetail);
    panel.setAttribute('aria-busy', String(view.loading)); button.disabled = view.loading;
    progress.textContent = view.loading ? 'Checking saved connection status...' : view.checkedAt ? 'Status checked ' + dateLabel(view.checkedAt) + '. Each source can have different coverage.' : 'Status has not been checked.';
    grid.innerHTML = channelReadinessCards(view, { intentChannels: options.intentChannels, expanded });
    grid.querySelectorAll('[data-channel-open]').forEach(open => open.addEventListener('click', () => { if (current() && client.active()) options.onOpenConnection?.(open.dataset.channelOpen); }));
  };
  client = createChannelReadinessClient({ ...options, isActive: () => current() && (options.isActive?.() ?? true), onUpdate: paint,
    onInvalidate() { if (current()) { disposed = true; root.replaceChildren(); mounted.delete(root); } options.onInvalidate?.(); } });
  button.addEventListener('click', () => { if (current()) void client.refresh().catch(() => {}); });
  root.querySelector('[data-channel-inbox]')?.addEventListener('click', () => { if (current() && client.active()) options.onOpenInbox?.(); });
  root.querySelector('[data-channel-analytics]')?.addEventListener('click', () => { if (current() && client.active()) options.onOpenAnalytics?.(); });
  paint(client.snapshot()); void client.refresh().catch(() => {});
  return controller;
}
