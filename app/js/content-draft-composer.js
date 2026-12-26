import { createContentDraft, normalizeContentDraft, updateContentDraft, resolveContentDraft, draftQuotaPreview } from './content-draft-variants.js?v=phantom-live-20261226-447';
import { createMetricoolPublisherClient, parseMetricoolPublisherStatus } from './metricool-publisher-client.js?v=phantom-live-20261226-447';
import { buildChicagoShotsCampaignLink, CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS, isTrackableChicagoShotsCampaignTag, isUniqueChicagoShotsCampaignTag } from './chicagoshots-campaign-link.js?v=phantom-live-20261226-447';

const NETWORKS = ['instagram', 'facebook', 'youtube', 'tiktok'];
const names = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok' };
const formats = { instagram: ['reel', 'post', 'story'], facebook: ['reel', 'post', 'story'], youtube: ['short', 'video'], tiktok: ['video'] };
const scheduled = submission => Array.isArray(submission?.targets) && submission.targets.length > 0 && submission.targets.every(target => target.state === 'scheduled');
const copyDraft = original => createContentDraft({ campaignId: original.campaignId || '', shared: { ...original.shared, scheduledFor: '' }, networks: Object.fromEntries(NETWORKS.map(network => [network, { ...original.networks[network], scheduledFor: undefined }])) });
const plannerUrl = value => { try { const url = new URL(value); return url.origin === 'https://app.metricool.com' && !url.username && !url.password ? url.href : ''; } catch { return ''; } };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nonce = () => { const bytes = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); };
const zoneValid = zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return true; } catch { return false; } };
export function remapDraftMedia(input, mapping, requireAll = false) {
  const draft = normalizeContentDraft(input), map = new Map(mapping), convert = id => { if (!id) return ''; if (map.has(id)) return map.get(id); if (requireAll) throw new Error('An exact original media reference could not be backed up.'); return id; };
  const shared = { ...draft.shared, mediaIds: draft.shared.mediaIds.map(convert), thumbnailId: convert(draft.shared.thumbnailId) };
  const networks = Object.fromEntries(NETWORKS.map(network => { const value = draft.networks[network]; return [network, { ...value, ...(Object.hasOwn(value, 'mediaIds') ? { mediaIds: value.mediaIds.map(convert) } : {}), ...(Object.hasOwn(value, 'thumbnailId') ? { thumbnailId: convert(value.thumbnailId) } : {}) }]; }));
  return JSON.stringify([shared, networks]) === JSON.stringify([draft.shared, draft.networks]) ? draft : updateContentDraft(draft, { shared, networks });
}
export function draftTimeInZone(iso, zone) {
  if (!iso || !Number.isFinite(Date.parse(iso)) || !zoneValid(zone)) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function draftTimeToIso(value, zone) {
  if (!value) return '';
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) || !zoneValid(zone)) throw new Error('Choose a valid date and publishing timezone.');
  const guess = Date.parse(value + ':00Z'), matches = [];
  if (!Number.isFinite(guess)) throw new Error('Choose a valid date.');
  for (let offset = -14 * 60; offset <= 14 * 60; offset += 15) {
    const iso = new Date(guess + offset * 60000).toISOString();
    if (draftTimeInZone(iso, zone) === value) matches.push(iso);
  }
  if (matches.length !== 1) throw new Error(matches.length ? 'This time occurs twice when clocks change. Choose another time.' : 'This time does not exist in that timezone. Choose another time.');
  return matches[0];
}

export function mountContentDraftWorkspace(container, options) {
  const { getScope, getTenant, getToken, getSessionId, getIdentity, loadDrafts, saveDraft, loadWorking, saveWorking, getAssets, importFiles, prepareMedia, openDraftId = '', windowObject = globalThis.window, fetcher = globalThis.fetch } = options;
  const originalScope = getScope();
  const publisherEnabled = options.publisherEnabled !== false;
  let trackingSource = CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS.includes(options.campaignSource) ? options.campaignSource : 'Email';
  let dead = false, busy = false, metadata = null, review = null, message = '', error = '', search = '', tab = 'shared', popup = null, authorization = null, queuedCallback = null, attempted = false;
  const active = () => !dead && container.isConnected && getScope() === originalScope;
  let draft = normalizeContentDraft((openDraftId && loadDrafts().find(row => row.id === openDraftId)) || loadWorking() || createContentDraft());
  if (options.canonicalizeDraft) draft = options.canonicalizeDraft(draft);
  if (draft.status && !['draft', 'blocked'].includes(draft.status)) draft = copyDraft(draft);
  let trackingContent = '';
  const restoreTrackingContent = () => {
    const value = options.getCampaignContent?.(draft.id) || '';
    trackingContent = isTrackableChicagoShotsCampaignTag(value) ? value : '';
  };
  restoreTrackingContent();
  const client = createMetricoolPublisherClient({ getTenant, getToken, getSessionId, getIdentity, isActive: active, fetcher, eventTarget: windowObject, windowObject, onInvalidate() {
    if (dead) return; dead = true; popup?.close?.(); popup = null; authorization = null; queuedCallback = null; review = null; metadata = null; draft = createContentDraft(); container.replaceChildren();
    const p = container.ownerDocument.createElement('p'); p.textContent = 'Workspace access changed. Reopen Drafts for your current account.'; container.append(p);
  } });
  const assert = () => { if (!active()) throw Object.assign(new Error('Workspace access changed.'), { name: 'AbortError' }); };
  const currentZone = () => metadata?.connection.selectedBrand?.timezone || draft.shared.timezone || 'UTC';
  const persistWorking = () => { assert(); try { saveWorking(draft); } catch (failure) { error = failure.message || 'Working edits are in memory; their browser backup could not be saved.'; const alert = container.querySelector('.draft-error'); if (alert) alert.textContent = error; } };
  function change(patch, repaint = true) {
    assert(); draft = updateContentDraft(draft, patch); review = null; attempted = false; error = ''; message = ''; persistWorking(); if (repaint) render(); else container.querySelector('.draft-confirm')?.remove();
  }
  const selected = () => NETWORKS.filter(network => draft.networks[network]?.enabled);
  const own = (obj, field) => Object.hasOwn(obj, field);
  const effective = field => tab === 'shared' || !own(draft.networks[tab], field) ? draft.shared[field] : draft.networks[tab][field];
  function updateField(field, value, repaint = true) { change(tab === 'shared' ? { shared: { [field]: value } } : { networks: { [tab]: { [field]: value } } }, repaint); }
  function localSave() {
    if (busy || publisherEnabled && !canWrite()) return;
    const snapshot = structuredClone(draft); assert(); try { saveDraft(snapshot); } catch (failure) { error = failure.message; render(); return; }
    if (!publisherEnabled) { message = 'Draft saved in this browser for this account and workspace. Nothing was uploaded, sent or scheduled.'; render(); return; }
    void run(async () => {
      let originalsReady = false;
      try {
        const prepared = options.prepareDraft ? await options.prepareDraft(snapshot, assert) : snapshot; assert();
        draft = normalizeContentDraft(prepared); saveDraft(draft); persistWorking(); originalsReady = true;
        const result = await client.saveDraft(prepared.id, prepared.serverDraftRevision || 0, prepared); assert();
        if (!result.savedDraft || result.savedDraft.draftId !== prepared.id || !Number.isSafeInteger(result.savedDraft.revision)) throw new Error('Workspace draft save could not be verified.');
        if (metadata && Number.isSafeInteger(result.connection?.version)) metadata = { ...metadata, connection: { ...metadata.connection, version: result.connection.version } };
        draft = normalizeContentDraft({ ...prepared, serverDraftRevision: result.savedDraft.revision }); saveDraft(draft); persistWorking();
        message = 'Draft saved to this workspace. Nothing was scheduled.';
      } catch (failure) {
        assert(); message = originalsReady ? 'Draft kept in this browser. Its originals were checked, but the workspace draft save did not finish.' : 'Draft preserved in this browser, but its originals are not fully backed up to the workspace. Check the error before retrying.'; throw failure;
      }
    }, { refresh: false });
  }
  async function run(work, { refresh = true } = {}) {
    if (!active() || busy) return; busy = true; error = ''; message = ''; render();
    try { await work(); assert(); if (refresh) await loadStatus(); }
    catch (failure) { if (!active()) return; error = failure.name === 'AbortError' ? 'This request was cancelled. Check status before retrying.' : failure.message || 'This request could not finish.'; }
    finally { if (active()) { busy = false; render(); if (queuedCallback) { const event = queuedCallback; queuedCallback = null; callback(event); } } }
  }
  async function loadStatus() {
    if (!publisherEnabled) return;
    const result = await client.status(); assert(); metadata = result; options.mergeRemoteDrafts?.(result.savedDrafts || []);
    if (options.loadAssets) { await options.loadAssets(assert); assert(); }
    if (options.canonicalizeDraft) { draft = options.canonicalizeDraft(draft); persistWorking(); }
    const zone = result.connection.selectedBrand?.timezone;
    if (zone && zoneValid(zone) && draft.shared.timezone !== zone) { draft = updateContentDraft(draft, { shared: { timezone: zone } }); persistWorking(); }
  }
  const canWrite = () => windowObject.location.origin === 'https://app.phantomforce.online' && metadata?.canManage !== false;
  function mediaMarkup() {
    const all = getAssets(), ids = effective('mediaIds') || [], inherited = tab !== 'shared' && !own(draft.networks[tab], 'mediaIds');
    const filtered = all.filter(asset => !search || String(asset.title || '').toLowerCase().includes(search.toLowerCase()));
    return `<section class="draft-media"><div class="draft-section-head"><h4>Media</h4><button class="btn" data-draft-upload type="button" ${busy || inherited ? 'disabled' : ''}>Add files</button><input hidden data-draft-files type="file" accept="image/*,video/*" multiple></div>
      ${tab !== 'shared' ? `<label class="draft-inherit"><input type="checkbox" data-draft-inherit="mediaIds" ${inherited ? 'checked' : ''}>Use shared media</label>` : ''}
      <ol class="draft-media-order">${ids.map((id, i) => { const asset = all.find(a => a.id === id); return `<li><span>${esc(asset?.title || 'Unavailable media — reselect or remove')}</span><button type="button" data-draft-move="${i}:-1" aria-label="Move media ${i + 1} earlier" ${i === 0 || inherited || busy ? 'disabled' : ''}>↑</button><button type="button" data-draft-move="${i}:1" aria-label="Move media ${i + 1} later" ${i === ids.length - 1 || inherited || busy ? 'disabled' : ''}>↓</button><button type="button" data-draft-remove="${esc(id)}" ${inherited || busy ? 'disabled' : ''}>Remove</button></li>`; }).join('')}</ol>
      <label>Find workspace media<input data-draft-search type="search" value="${esc(search)}" placeholder="Search photos and videos"></label>
      <div class="draft-media-choices">${filtered.slice(0, 60).map(asset => `<label><input type="checkbox" data-draft-media="${esc(asset.id)}" ${ids.includes(asset.id) ? 'checked' : ''} ${busy || inherited || !ids.includes(asset.id) && ids.length >= 10 ? 'disabled' : ''}><span>${esc(asset.title || 'Untitled media')}<small>${esc(asset.type)}</small></span></label>`).join('') || '<p>No matching media.</p>'}</div>
      <p class="draft-note">${ids.length} selected · ordered as above${filtered.length > 60 ? ` · showing 60 of ${filtered.length} matches; search to find more` : ''}.${publisherEnabled ? ' Up to 12 MiB per saved original for Metricool transfer. Use a smaller original or upload larger media manually in Metricool. Files stay private until the approved temporary transfer.' : ' Files remain in this workspace’s existing media library.'}</p></section>`;
  }
  function setupMarkup() {
    if (!publisherEnabled) return options.metricoolFirst
      ? '<p class="draft-note">A ChicagoShots owner or admin manages the Metricool publishing connection.</p><a class="btn" href="https://app.metricool.com/" target="_blank" rel="noopener noreferrer">Open Metricool</a>'
      : '<p class="draft-note">This account uses local draft preparation. Native publishing remains in Publish with its existing approval checks. No Metricool publishing connection is requested here.</p><button class="btn" data-draft-native type="button">Open native Publish</button>';
    const c = metadata?.connection;
    if (!c) return '<p class="draft-note">Checking publishing connection…</p>';
    const writable = canWrite();
    const state = { disconnected: 'Consent required', authorizing: 'Sign-in in progress', authorized: 'Choose a brand', ready: 'Brand selected', attention: 'Needs attention' }[c.state];
    return `<details class="draft-publisher-setup" ${options.metricoolFirst && (c.state !== 'ready' || c.capabilities?.supported !== true) ? 'open' : ''}><summary>Metricool publishing · ${esc(c.state === 'ready' && c.selectedBrand ? c.selectedBrand.name : state)}</summary>
      <p>Authorize publishing once in Metricool, then choose the brand with your social profiles. Analytics keeps its existing access.</p>
      ${!writable ? '<p>Publishing changes are available in the <a href="https://app.phantomforce.online/app/">app workspace</a> with manager access.</p>' : ''}
      <div class="draft-connection-actions">
        ${writable && ['disconnected', 'attention'].includes(c.state) ? '<button class="btn" data-publisher-connect type="button">Connect Metricool publishing</button>' : ''}
        ${writable && c.pending ? '<button class="btn" data-publisher-cancel type="button">Cancel publishing consent</button>' : ''}
        ${writable && !['disconnected', 'authorizing'].includes(c.state) ? '<button class="btn" data-publisher-accounts type="button">Refresh publishing accounts</button>' : ''}
        ${writable && c.state !== 'disconnected' ? '<button class="btn" data-publisher-disconnect type="button">Disconnect publishing</button>' : ''}</div>
      ${c.brands.length && writable ? `<label>Choose the publishing brand<select data-publisher-brand><option value="">Choose a brand</option>${c.brands.map(b => `<option value="${esc(b.id)}" ${c.selectedBrand?.id === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>` : ''}
      ${c.capabilities?.reason ? `<p>${esc(c.capabilities.reason)}</p>` : ''}</details>`;
  }
  function campaignMarkup() {
    if (!options.showCampaignPicker) return '';
    const rows = Array.isArray(options.campaignOptions) ? options.campaignOptions : [];
    const state = options.campaignOptionsState || 'idle';
    const selected = rows.find(row => row.id === draft.campaignId);
    const selectedTagTrackable = isTrackableChicagoShotsCampaignTag(selected?.attributionTag);
    const contentValid = !trackingContent || isTrackableChicagoShotsCampaignTag(trackingContent);
    const trackedLink = selected && contentValid && isUniqueChicagoShotsCampaignTag(rows, selected.id, selected.attributionTag)
      ? buildChicagoShotsCampaignLink(selected.attributionTag, trackingSource, trackingContent) : '';
    const trackingNote = selected && !trackedLink
      ? !contentValid ? 'Use 1–80 letters, numbers, underscores, or hyphens for the post tracking label.'
        : selectedTagTrackable ? 'This tag is shared by multiple saved plans; tracked links are disabled until it is unique.'
        : 'This plan needs a unique tag of 1–80 letters, numbers, underscores, or hyphens for website tracking.'
      : '';
    const pending = draft.campaignId && !selected && state !== 'ready' ? `<option value="${esc(draft.campaignId)}" selected disabled>Checking selected saved plan…</option>` : '';
    const unavailable = draft.campaignId && state === 'ready' && !selected ? `<option value="${esc(draft.campaignId)}" selected disabled>Saved plan unavailable — choose another</option>` : '';
    const message = state === 'ready' ? (selected ? `Linked to ${selected.name}. This stays inside PhantomForce and is never added to your post text.` : 'Optional. Link this draft to a saved ChicagoShots plan.')
      : state === 'error' ? (options.campaignOptionsReason || 'Saved ChicagoShots plans could not be checked.')
      : 'Checking saved ChicagoShots plans…';
    return `<section class="draft-campaign-link"><label>ChicagoShots campaign<select data-draft-campaign ${state === 'ready' ? '' : 'disabled'}><option value="">No campaign linked</option>${pending}${unavailable}${rows.map(row => `<option value="${esc(row.id)}" ${row.id === draft.campaignId ? 'selected' : ''}>${esc(row.name)}</option>`).join('')}</select></label><p class="draft-note">${esc(message)}</p>${selected ? `<div class="draft-tracked-link"><label>Post tracking label · UTM content<input data-draft-content maxlength="80" pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,79}" value="${esc(trackingContent)}" placeholder="e.g. gq-media-reel-1"><small>Optional. Give this post a short label so its inquiries can be traced back here.</small></label>${trackedLink ? `<label>Tracked website link · source<select data-draft-source>${CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS.map(channel => `<option value="${esc(channel)}" ${channel === trackingSource ? 'selected' : ''}>${esc(channel)}</option>`).join('')}</select></label><div class="draft-tracked-link-row"><input aria-label="Tracked ChicagoShots website link" data-draft-tracked-link type="url" readonly value="${esc(trackedLink)}"><button class="btn" type="button" data-draft-copy-tracked-link>Copy link</button></div><p class="draft-note">Add this link to the post when you publish it. PhantomForce does not change your caption.</p>` : `<p class="draft-note">${esc(trackingNote || 'This plan has no valid website tracking tag yet.')}</p>`}</div>` : ''}${state === 'error' ? '<button class="btn" type="button" data-draft-campaign-retry>Retry saved plans</button>' : ''}</section>`;
  }
  function render() {
    if (!active()) return;
    if (publisherEnabled && !metadata) {
      container.innerHTML = `<section class="draft-editor"><p role="status">Checking this account’s draft access…</p>${error ? `<p role="alert">${esc(error)}</p><button class="btn" type="button" data-draft-access-retry>Retry workspace access</button>` : ''}<p class="draft-note">Existing browser backups are preserved.</p></section>`;
      container.querySelector('[data-draft-access-retry]')?.addEventListener('click', () => void run(async () => { await loadStatus(); }, { refresh: false })); return;
    }
    const previous = container.ownerDocument.activeElement, focusAttr = ['data-draft-field', 'data-draft-network', 'data-draft-tab', 'data-draft-search', 'data-draft-save', 'data-publisher-status'].find(a => previous?.hasAttribute?.(a)), focusValue = focusAttr ? previous.getAttribute(focusAttr) : null, start = previous?.selectionStart, end = previous?.selectionEnd;
    const authorized = !publisherEnabled || metadata !== null;
    const rows = authorized ? loadDrafts() : [], legacy = authorized ? options.legacyDrafts?.() || [] : [], current = tab === 'shared' ? draft.shared : draft.networks[tab], inheritedCaption = tab !== 'shared' && !own(current, 'caption'), zone = currentZone(), quota = draftQuotaPreview(draft);
    const connection = metadata?.connection, readied = connection?.state === 'ready' && connection.capabilities?.supported === true;
    const currentSaved = rows.find(row => row.id === draft.id);
    const priorSubmission = metadata?.submissions.find(s => s.draft?.draftId === draft.id || draft.publisherAttempt?.reviewId === s.reviewId);
    const attempt = draft.publisherAttempt, canRecover = publisherEnabled && attempt && Number.isSafeInteger(attempt.expectedVersion) && /^[A-Za-z0-9_-]{43}$/.test(attempt.requestId || '') && /^[A-Za-z0-9_-]{43}$/.test(attempt.reviewId || '') && /^[a-f0-9]{64}$/.test(attempt.digest || '') && attempt.tenantId === getTenant() && attempt.userId === getIdentity()?.userId && attempt.sessionId === getSessionId();
    container.innerHTML = `<div class="draft-workspace"><aside class="draft-library"><div class="draft-section-head"><h3>Saved drafts</h3><button class="btn" data-draft-new type="button">New draft</button></div><p class="draft-note">One draft. A version for every selected network.</p>
      <div class="draft-saved-list">${rows.map(row => `<button type="button" data-draft-resume="${esc(row.id)}" ${busy ? 'disabled' : ''} class="${row.id === draft.id ? 'is-active' : ''}"><b>${esc((row.shared?.caption || row.caption || row.brief || 'Untitled draft').slice(0, 80))}</b><small>${esc(row.status || 'draft')} · ${esc(new Date(row.updatedAt || row.createdAt || Date.now()).toLocaleDateString())}</small><span>${row.status && !['draft', 'blocked'].includes(row.status) ? 'Duplicate as draft' : 'Resume draft'}</span></button>`).join('') || `<p>${authorized ? 'No saved drafts yet.' : 'Checking account access…'}</p>`}</div>${legacy.length ? `<details class="draft-native-backups"><summary>Native publishing backups</summary><p class="draft-note">Existing workspace backups stay in the native publishing lane.</p>${legacy.map(row => `<button class="btn" data-draft-native="${esc(row.id)}" type="button">Resume native draft · ${esc((row.caption || row.sourceTitle || 'Untitled').slice(0, 50))}</button>`).join('')}</details>` : ''}</aside>
      <section class="draft-editor"><header class="draft-editor-heading"><div><p class="draft-kicker">COMPOSE ONCE · REFINE BY NETWORK</p><h3>Your next post</h3></div><div class="draft-heading-actions"><button class="btn" data-draft-copy type="button" ${busy ? 'disabled' : ''}>Copy draft</button><button class="btn btn-primary" data-draft-save type="button" ${busy || publisherEnabled && !canWrite() ? 'disabled' : ''}>Save draft</button></div></header>
      <fieldset class="draft-fields" ${busy ? 'disabled' : ''}>${campaignMarkup()}<div class="draft-networks" role="group" aria-label="Networks for this draft">${NETWORKS.map(n => `<button type="button" data-draft-network="${n}" aria-pressed="${draft.networks[n]?.enabled === true}" class="${draft.networks[n]?.enabled ? 'is-selected' : ''}">${names[n]}</button>`).join('')}</div>
      <div class="draft-version-tabs" role="tablist" aria-label="Draft versions">${['shared', ...selected()].map(n => `<button type="button" role="tab" aria-selected="${tab === n}" data-draft-tab="${n}" tabindex="${tab === n ? '0' : '-1'}">${n === 'shared' ? 'Shared draft' : names[n]}</button>`).join('')}</div>
      <div role="tabpanel" aria-label="${tab === 'shared' ? 'Shared draft' : names[tab] + ' version'}">
      ${tab !== 'shared' ? `<label class="draft-inherit"><input type="checkbox" data-draft-inherit="caption" ${inheritedCaption ? 'checked' : ''}>Use shared caption</label>` : ''}
      <label>Caption<textarea data-draft-field="caption" rows="6" maxlength="8000" ${inheritedCaption ? 'readonly' : ''}>${esc(effective('caption'))}</textarea></label>
      ${tab !== 'shared' ? `<label>Format<select data-draft-format>${!(connection?.capabilities?.formats?.[tab] || formats[tab]).includes(current.format) ? '<option value="auto" selected>Choose a format</option>' : ''}${(connection?.capabilities?.formats?.[tab] || formats[tab]).map(f => `<option value="${esc(f)}" ${current.format === f ? 'selected' : ''}>${esc(f[0].toUpperCase() + f.slice(1))}</option>`).join('')}</select></label>${tab === 'youtube' ? `<div class="draft-field-row"><label>YouTube title<input data-draft-field="title" maxlength="100" value="${esc(current.title || '')}" required></label><label>Audience<select data-draft-audience><option value="">Choose explicitly</option><option value="false" ${current.madeForKids === false ? 'selected' : ''}>Not made for kids</option><option value="true" ${current.madeForKids === true ? 'selected' : ''}>Made for kids</option></select></label></div>` : ''}` : '<p class="draft-note">Shared caption and media are inherited until you customize a network version. Removing a network keeps its edits.</p>'}
      ${mediaMarkup()}
      <div class="draft-field-row"><label>${tab === 'shared' ? 'Common publishing time' : names[tab] + ' publishing time'}<input type="datetime-local" data-draft-time value="${esc(draftTimeInZone(effective('scheduledFor'), zone))}"></label><label>Publishing timezone<input value="${esc(zone)}" readonly></label></div>
      ${tab !== 'shared' ? `<label class="draft-inherit"><input type="checkbox" data-draft-inherit="scheduledFor" ${!own(current, 'scheduledFor') ? 'checked' : ''}>Use common time</label><button class="btn" type="button" data-draft-reset>Reset this version to shared</button>` : ''}
      <div class="draft-discard"><button type="button" class="btn" data-draft-delete ${busy || publisherEnabled && Boolean(currentSaved?.serverDraftRevision || draft.serverDraftRevision) && !canWrite() ? 'disabled' : ''}>${currentSaved ? !publisherEnabled ? 'Delete local draft' : (currentSaved.serverDraftRevision || draft.serverDraftRevision) ? 'Delete saved draft' : 'Discard browser backup' : 'Discard working draft'}</button><p class="draft-note">Scheduled posts and publishing receipts stay unchanged.</p></div>
      </div></fieldset></section><aside class="draft-review"><h3>${publisherEnabled ? 'Ready for review' : 'Draft checklist'}</h3>${publisherEnabled ? `<p class="draft-brand">${esc(connection?.selectedBrand?.name || 'Choose a publishing brand')}</p>` : ''}<ul>${selected().map(n => `<li>${names[n]}<span>${publisherEnabled ? '1 publication' : 'Saved version'}</span></li>`).join('')}</ul>
      ${publisherEnabled ? `
      <p><b>${quota.selectedTargets} of 20</b> monthly publication slots if all selected networks publish. The allowance is shared across networks.</p><p class="draft-note">Current usage is unknown. Saving drafts uses no slots. Metricool counts a post when it publishes.</p><p class="draft-note">Confirming sends the selected original files to Metricool through temporary private transfers. Schedule media within 7 days.</p>
      <button class="btn btn-primary" data-draft-review type="button" ${busy || !readied || !canWrite() || priorSubmission || draft.publisherAttempt ? 'disabled' : ''}>Review Metricool schedule</button>
      ${priorSubmission || draft.publisherAttempt ? '<p class="draft-note">This draft already has a scheduling attempt. Check its receipts or <a href="https://app.metricool.com/" target="_blank" rel="noopener noreferrer">Metricool Planning</a> before doing anything else. To plan a new campaign, copy this draft and choose a new time.</p>' : ''}
      ${canRecover && !scheduled(priorSubmission) ? `<p class="draft-note">This reuses the original approved request. It may finish that same schedule if it was not received. It does not create a new request.</p><button class="btn" data-draft-recover type="button" ${busy || !canWrite() ? 'disabled' : ''}>Check or finish this request</button>` : attempt && !scheduled(priorSubmission) ? '<p class="draft-note">Attention: this request belongs to an earlier sign-in context. Check Metricool Planning; it cannot be resubmitted from this view.</p>' : ''}
      ${!readied ? `<p class="draft-note">${connection?.state === 'ready' ? 'Scheduling is unavailable for this publishing connection. Check its status or use Metricool Planning.' : 'Grant publishing permission in Metricool and choose the brand before reviewing a schedule.'}</p>` : ''}` : '<p class="draft-note">Versions stay in this account’s browser backup. No provider grant, upload or schedule is created.</p>'}
      ${setupMarkup()}<p role="status" class="draft-status">${esc(message)}</p><p role="alert" class="draft-error">${esc(error)}</p>
      ${review ? `<section class="draft-confirm"><h4>Confirm this exact schedule</h4><p>Nothing has been scheduled yet.</p>${draft.campaignId ? `<p class="draft-note">Internal campaign link: ${esc(options.campaignOptions?.find(row => row.id === draft.campaignId)?.name || 'saved ChicagoShots plan')}. This label is not sent with the post.</p>` : ''}${review.review.draft.targets.map(t => `<article><b>${esc(names[t.network])} · ${esc(t.format)}</b><p>${esc(t.caption)}</p><p>${esc(draftTimeInZone(t.scheduledFor, review.review.draft.timezone))} · ${esc(review.review.draft.timezone)}</p><p>${t.mediaIds.length} original file${t.mediaIds.length === 1 ? '' : 's'}</p><ol>${t.mediaIds.map(id => `<li>${esc(review.review.assets?.find(asset => asset.assetId === id)?.title || 'Verified original')}</li>`).join('')}</ol>${t.network === 'youtube' ? `<p>${esc(t.title)} · ${t.madeForKids ? 'Made for kids' : 'Not made for kids'}</p>` : ''}</article>`).join('')}<button class="btn btn-primary" data-draft-confirm ${busy || attempted || !canWrite() ? 'disabled' : ''}>Confirm and schedule</button><button class="btn" data-draft-review-close type="button">Keep editing</button></section>` : ''}
      ${metadata?.submissions.length ? `<details class="draft-submissions"><summary>Recent publishing receipts</summary>${metadata.submissions.slice(0, 20).map(s => `<p><b>${esc(scheduled(s) ? 'Scheduled in Metricool' : 'Attention — check before retrying')}</b> · ${esc(new Date(s.createdAt).toLocaleString())}${s.campaignId ? `<br><span class="draft-note">Campaign · ${esc(options.campaignOptions?.find(row => row.id === s.campaignId)?.name || 'saved ChicagoShots plan')}</span>` : ''}<br>${(s.targets || []).map(t => `${esc(names[t.network])}: ${esc(t.state)}${plannerUrl(t.plannerUrl) ? ` · <a href="${esc(plannerUrl(t.plannerUrl))}" target="_blank" rel="noopener noreferrer">Open scheduled post</a>` : ''}`).join('<br>')}</p>`).join('')}</details>` : ''}
      ${publisherEnabled ? `<button class="btn" data-publisher-status type="button" ${busy ? 'disabled' : ''}>Check publishing status</button>` : ''}</aside></div>`;
    wire();
    if (focusAttr) { const next = [...container.querySelectorAll(`[${focusAttr}]`)].find(el => el.getAttribute(focusAttr) === focusValue); next?.focus({ preventScroll: true }); if (typeof start === 'number' && ['text', 'search', 'textarea'].includes(next?.type)) next?.setSelectionRange?.(start, end); }
  }
  function wire() {
    const on = (selector, type, fn) => container.querySelector(selector)?.addEventListener(type, event => { if (active()) return fn(event); });
    const each = (selector, type, fn) => container.querySelectorAll(selector).forEach(el => el.addEventListener(type, () => { if (active()) return fn(el); }));
    on('[data-draft-save]', 'click', localSave);
    on('[data-draft-delete]', 'click', () => {
      if (busy || !active()) return;
      const id = draft.id, saved = loadDrafts().find(row => row.id === id), expectedRevision = saved?.serverDraftRevision || draft.serverDraftRevision || 0;
      const remote = publisherEnabled && expectedRevision > 0;
      if (remote && !canWrite()) return;
      if (!windowObject.confirm(`${remote ? 'Delete this workspace draft?' : saved ? 'Delete this browser backup?' : 'Discard this working draft?'} Scheduled posts, publishing requests and receipts stay unchanged.`)) return;
      assert();
      void run(async () => {
        if (remote) {
          const result = await client.deleteDraft(id, expectedRevision); assert();
          if (result.deleted !== true || result.draftId !== id) throw new Error('The draft deletion could not be verified.');
        }
        assert(); options.deleteDraft?.(id); if (loadDrafts().some(row => row.id === id)) throw new Error('The local backup could not be removed. Its working copy was kept.');
        draft = createContentDraft(); review = null; attempted = false; tab = 'shared'; persistWorking();
        message = remote ? 'Workspace draft deleted. Scheduled posts and receipts were kept.' : saved ? 'Browser draft backup deleted. No workspace schedule or receipt changed.' : 'Working draft discarded. No schedule changed.';
      }, { refresh: remote });
    });
    each('[data-draft-native]', 'click', el => options.onNative?.(el.dataset.draftNative || ''));
    on('[data-draft-new]', 'click', () => { if (busy) return; draft = createContentDraft(); restoreTrackingContent(); tab = 'shared'; review = null; attempted = false; persistWorking(); render(); });
    on('[data-draft-copy]', 'click', () => { if (busy) return; draft = copyDraft(draft); restoreTrackingContent(); tab = 'shared'; review = null; attempted = false; message = 'New draft copy created. Choose a new time before scheduling.'; persistWorking(); render(); });
    each('[data-draft-resume]', 'click', el => { const found = loadDrafts().find(row => row.id === el.dataset.draftResume); if (!found) return; draft = normalizeContentDraft(found); if (options.canonicalizeDraft) draft = options.canonicalizeDraft(draft); if (draft.status && !['draft', 'blocked'].includes(draft.status)) draft = copyDraft(draft); restoreTrackingContent(); tab = 'shared'; review = null; attempted = false; persistWorking(); render(); });
    each('[data-draft-network]', 'click', el => { const network = el.dataset.draftNetwork; if (tab === network && draft.networks[network].enabled) tab = 'shared'; change({ networks: { [network]: { enabled: !draft.networks[network].enabled, ...(draft.networks[network].format === 'auto' ? { format: metadata?.connection.capabilities?.formats?.[network]?.[0] || formats[network][0] } : {}) } } }); });
    on('[data-draft-campaign]', 'change', event => change({ campaignId: event.target.value || '' }));
    on('[data-draft-content]', 'change', event => {
      const value = event.target.value.trim();
      if (value && !isTrackableChicagoShotsCampaignTag(value)) { error = 'Use 1–80 letters, numbers, underscores, or hyphens.'; render(); return; }
      trackingContent = value;
      options.onCampaignContentChange?.(draft.id, trackingContent);
      error = ''; render();
    });
    on('[data-draft-source]', 'change', event => { trackingSource = CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS.includes(event.target.value) ? event.target.value : 'Email'; options.onCampaignSourceChange?.(trackingSource); render(); });
    on('[data-draft-copy-tracked-link]', 'click', async () => {
      const link = container.querySelector('[data-draft-tracked-link]')?.value || '';
      try {
        const clipboard = windowObject.navigator?.clipboard;
        if (typeof clipboard?.writeText !== 'function') throw new Error('clipboard_unavailable');
        await clipboard.writeText(link);
        message = 'Tracked link copied. It was not added to your caption.'; error = '';
      }
      catch { error = 'Clipboard access is unavailable. Select the tracked link above and copy it.'; message = ''; }
      render();
    });
    on('[data-draft-campaign-retry]', 'click', () => options.onRetryCampaignOptions?.());
    each('[data-draft-tab]', 'click', el => { tab = el.dataset.draftTab; render(); });
    container.querySelector('[role="tablist"]')?.addEventListener('keydown', event => { if (!active()) return; const tabs = [...container.querySelectorAll('[data-draft-tab]')], index = tabs.indexOf(event.target); if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; tab = tabs[next].dataset.draftTab; render(); container.querySelector(`[data-draft-tab="${tab}"]`)?.focus(); });
    each('[data-draft-field]', 'input', el => updateField(el.dataset.draftField, el.value, false));
    each('[data-draft-inherit]', 'change', el => { const field = el.dataset.draftInherit; updateField(field, el.checked ? undefined : structuredClone(draft.shared[field])); });
    on('[data-draft-format]', 'change', event => updateField('format', event.target.value));
    on('[data-draft-audience]', 'change', event => updateField('madeForKids', event.target.value === '' ? null : event.target.value === 'true'));
    on('[data-draft-time]', 'change', event => { try { updateField('scheduledFor', draftTimeToIso(event.target.value, currentZone())); } catch (failure) { error = failure.message; render(); } });
    on('[data-draft-reset]', 'click', () => change({ networks: { [tab]: { caption: undefined, mediaIds: undefined, thumbnailId: undefined, scheduledFor: undefined } } }));
    on('[data-draft-search]', 'input', event => { search = event.target.value; render(); const el = container.querySelector('[data-draft-search]'); el?.focus(); el?.setSelectionRange(search.length, search.length); });
    each('[data-draft-media]', 'change', el => { const ids = [...(effective('mediaIds') || [])], id = el.dataset.draftMedia; updateField('mediaIds', el.checked ? [...ids.filter(value => value !== id), id] : ids.filter(value => value !== id)); });
    each('[data-draft-remove]', 'click', el => updateField('mediaIds', effective('mediaIds').filter(id => id !== el.dataset.draftRemove)));
    each('[data-draft-move]', 'click', el => { const [index, step] = el.dataset.draftMove.split(':').map(Number), ids = [...effective('mediaIds')]; [ids[index], ids[index + step]] = [ids[index + step], ids[index]]; updateField('mediaIds', ids); });
    on('[data-draft-upload]', 'click', () => container.querySelector('[data-draft-files]').click());
    on('[data-draft-files]', 'change', event => { const files = [...event.target.files]; if (files.length + effective('mediaIds').length > 10) { error = 'Select at most 10 files for this version. No files were added.'; render(); return; } if (publisherEnabled && files.some(file => file.size > 12 * 1024 * 1024)) { error = 'Metricool private transfer supports originals up to 12 MiB. Choose a smaller file or upload it manually in Metricool. No file was read or uploaded.'; render(); return; } void run(async () => { const added = await importFiles(files, assert); assert(); updateField('mediaIds', [...effective('mediaIds'), ...added.map(a => a.id)], false); }, { refresh: false }); });
    on('[data-publisher-status]', 'click', () => void run(async () => { await loadStatus(); message = 'Publishing status checked. No new submission was made.'; }, { refresh: false }));
    on('[data-publisher-accounts]', 'click', () => void run(async () => { await client.accounts(metadata.connection.version); }));
    on('[data-publisher-cancel]', 'click', () => void run(async () => { await client.cancel(metadata.connection.version); popup?.close?.(); authorization = null; }));
    on('[data-publisher-disconnect]', 'click', () => { if (windowObject.confirm('Disconnect publishing permission? Analytics stays connected.')) void run(async () => { await client.disconnect(metadata.connection.version); review = null; }); });
    on('[data-publisher-brand]', 'change', event => { const brandId = event.target.value; if (brandId) void run(async () => { await client.select(metadata.connection.version, brandId); }); });
    on('[data-publisher-connect]', 'click', () => {
      if (busy || !canWrite()) return; popup = windowObject.open('about:blank', 'phantomforce-metricool-publisher', 'popup,width=600,height=760');
      if (!popup) { error = 'Allow this site’s sign-in popup, then try again.'; render(); return; }
      void run(async () => { const result = await client.start(metadata.connection.version); assert(); authorization = { attemptId: result.attemptId, state: result.state }; popup.location.href = client.assertAuthorization(result); });
    });
    on('[data-draft-review]', 'click', () => void run(async () => {
      if (draft.publisherAttempt || metadata.submissions.some(s => s.draft?.draftId === draft.id || s.reviewId === draft.publisherAttempt?.reviewId)) throw new Error('This draft already has a scheduling attempt. Check its receipt before planning another campaign.');
      const snapshot = structuredClone(draft);
      const frozen = options.prepareDraft ? await options.prepareDraft(snapshot, assert) : snapshot; assert();
      draft = normalizeContentDraft(frozen); saveDraft(draft); persistWorking();
      const resolved = resolveContentDraft(frozen), c = metadata.connection;
      if (resolved.issues.length) throw new Error(resolved.issues.map(i => i.message).join(' '));
      if (!resolved.targets.length) throw new Error('Select at least one network.');
      const targets = resolved.targets.map(t => { const accounts = c.accounts.filter(a => a.network === t.network); if (accounts.length !== 1) throw new Error('Choose a publishing brand with one verified ' + names[t.network] + ' account.');
        if (t.thumbnailId) throw new Error('This draft has a separate thumbnail. Keep it as a draft until that thumbnail option is supported.');
        if (!t.scheduledFor || Date.parse(t.scheduledFor) <= Date.now()) throw new Error('Choose a future publishing time for every selected network.');
        if (t.mediaIds.length && Date.parse(t.scheduledFor) > Date.now() + 7 * 86400000) throw new Error('Schedule private media within 7 days, or keep this as a draft until closer to publication.');
        if (!(c.capabilities.formats[t.network] || []).includes(t.format)) throw new Error('Choose a supported format for ' + names[t.network] + '.');
        const format = t.format;
        return { network: t.network, accountId: accounts[0].accountId, format, caption: t.caption, mediaIds: t.mediaIds, scheduledFor: t.scheduledFor, ...(t.network === 'youtube' ? { title: t.title, madeForKids: t.madeForKids } : {}) }; });
      const mediaIds = [...new Set(targets.flatMap(t => t.mediaIds))];
      for (const id of mediaIds) if (!getAssets().some(asset => asset.id === id)) throw new Error('A selected original is unavailable. Reselect or remove it; another file will not be substituted.');
      const saved = await client.saveDraft(frozen.id, frozen.serverDraftRevision || 0, frozen); assert();
      if (!saved.savedDraft || saved.savedDraft.draftId !== frozen.id || !Number.isSafeInteger(saved.savedDraft.revision)) throw new Error('The draft could not be saved before review.');
      draft = normalizeContentDraft({ ...frozen, serverDraftRevision: saved.savedDraft.revision }); saveDraft(draft); persistWorking();
      metadata = { ...metadata, connection: { ...metadata.connection, version: saved.connection.version } };
      const prepared = await prepareMedia(mediaIds, assert); assert();
      const mapping = new Map(prepared.map(p => [p.localId, p]));
      const payload = { draftId: frozen.id, caption: frozen.shared.caption, scheduledFor: targets[0].scheduledFor, timezone: currentZone(), assets: prepared.map(p => ({ assetId: p.assetId, assetVersion: p.assetVersion })), targets: targets.map(t => ({ ...t, mediaIds: t.mediaIds.map(id => { const p = mapping.get(id); if (!p) throw new Error('Original media could not be verified.'); return p.assetId; }) })) };
      const result = await client.review(saved.connection.version, payload, frozen.campaignId || ''); assert();
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.review?.reviewId || '') || !/^[a-f0-9]{64}$/.test(result.review?.digest || '') || !Array.isArray(result.review?.draft?.targets) || !Number.isSafeInteger(result.review.expiresAt) || result.review.expiresAt <= Date.now()) throw new Error('The schedule review could not be verified.');
      review = result; attempted = false; message = 'Review the exact network versions below. Nothing has been scheduled.';
    }, { refresh: false }));
    on('[data-draft-review-close]', 'click', () => { review = null; render(); });
    on('[data-draft-recover]', 'click', () => {
      if (busy || !canWrite()) return;
      const attempt = draft.publisherAttempt;
      if (!attempt || attempt.tenantId !== getTenant() || attempt.userId !== getIdentity()?.userId || attempt.sessionId !== getSessionId()) return;
      void run(async () => { const result = await client.schedule(attempt.expectedVersion, attempt.reviewId, attempt.digest, attempt.requestId); assert(); message = scheduled(result.submission) ? 'Original request checked: scheduled in Metricool. This is not a publication receipt.' : 'The original request needs attention. Check its network receipts before planning another campaign.'; });
    });
    on('[data-draft-confirm]', 'click', () => { if (attempted || busy || !review || !canWrite()) return; if (review.review.expiresAt <= Date.now()) { review = null; error = 'This review expired. Review the current draft again before scheduling.'; render(); return; } const exact = review; attempted = true;
      const requestId = nonce(), publisherAttempt = { expectedVersion: exact.connection.version, requestId, reviewId: exact.review.reviewId, digest: exact.review.digest, tenantId: getTenant(), userId: getIdentity()?.userId || '', sessionId: getSessionId() };
      try { saveDraft({ ...draft, publisherAttempt }); } catch (failure) { attempted = false; error = failure.message; render(); return; }
      draft = normalizeContentDraft({ ...draft, publisherAttempt }); persistWorking();
      void run(async () => { const result = await client.schedule(exact.connection.version, exact.review.reviewId, exact.review.digest, requestId); assert();
        message = scheduled(result.submission) ? 'Scheduled in Metricool. This is not a publication receipt.' : 'Attention: check this submission in Metricool before attempting another schedule.'; review = null;
      }); });
  }
  const callback = event => {
    if (!active() || !authorization || event.origin !== windowObject.location.origin || event.source !== popup || event.data?.type !== 'phantomforce:metricool-publisher:callback' || event.data.state !== authorization.state) return;
    if (busy) { queuedCallback = event; return; }
    const original = authorization; authorization = null;
    if (event.data.error || typeof event.data.code !== 'string' || !event.data.code || event.data.code.length > 8192 || !/^[\x21-\x7e]+$/.test(event.data.code)) { popup?.close?.(); error = 'Publishing consent was not completed. Analytics remains connected.'; render(); return; }
    void run(async () => { await client.complete(original.attemptId, original.state, event.data.code); popup?.close?.(); popup = null; });
  };
  windowObject.addEventListener('message', callback);
  render();
  void loadStatus().catch(failure => { if (active()) error = failure.message; }).finally(() => { if (active()) render(); });
  return { destroy() { if (dead) { client.destroy(); windowObject.removeEventListener('message', callback); return; } dead = true; popup?.close?.(); popup = null; authorization = null; queuedCallback = null; review = null; client.destroy(); windowObject.removeEventListener('message', callback); } };
}
