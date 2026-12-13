/* Internal review of saved requests. No public form or commercial authoring UI. */
import { createProjectBookingClient } from './project-booking-settings.js?v=phantom-live-20261213-353';
import { createQuickBookingClient } from './quick-booking.js?v=phantom-live-20261213-353';
import { renderProjectIntelligence } from './project-intelligence.js?v=phantom-live-20261213-353';
import { createProjectHandoffClient, isProjectHandoffClientId } from './project-handoff-client.js?v=phantom-live-20261213-353';
import { renderProjectPricingEvidence } from './project-pricing.js?v=phantom-live-20261213-353';
import { renderProjectCalendarEvidence } from './project-calendar.js?v=phantom-live-20261213-353';
import { projectOwnerEscape as esc, projectOwnerNonce as nonce, projectOwnerOpaque as opaque } from './project-owner-client.js?v=phantom-live-20261213-353';
import { captureOrgCrmScope, fetchOrgCrm } from './orgs.js?v=phantom-live-20261213-353';

const mounted = new WeakMap();
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const STAGES = Object.freeze({ new: 'New', reviewing: 'Reviewing', qualified: 'Qualified', booked: 'Booked', closed: 'Closed' });
const EDITABLE_STAGES = ['new', 'reviewing', 'qualified', 'closed'];
const TENANT = 'client-chicagoshots';
const CLIENT_TYPES = ['client', 'active-client'];
const INACTIVE_CLIENT_VALUES = ['lost', 'archived', 'inactive'];
const samePlanSource = (left, right) => ['formId', 'formVersion', 'formDigest', 'contentHash'].every(key => left[key] === right[key]);
const answer = value => Array.isArray(value) ? value.join(', ') : value === true ? 'Yes' : value === false ? 'No' : value === undefined || value === '' ? 'Not supplied' : String(value);
const dateOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const received = value => new Date(value).toLocaleString();
function dates(summary) {
  const start = dateOnly(summary.dateStart) ? summary.dateStart : '';
  const end = dateOnly(summary.dateEnd) ? summary.dateEnd : '';
  return start ? start + (end && end < start ? ' · end date needs review' : end && end !== start ? ' – ' + end : '') : 'Dates flexible / not supplied';
}
function detailSummary(detail) {
  return Object.fromEntries(detail.formSnapshot.fields.filter(field => field.role).map(field => [field.role, answer(detail.answers[field.id]) === 'Not supplied' ? '' : answer(detail.answers[field.id])]));
}
function activeClientChoice(contact) {
  const status = String(contact.status || '').trim().toLowerCase();
  const type = String(contact.type || '').trim().toLowerCase();
  const stage = String(contact.crmStage || '').trim().toLowerCase();
  return ![status, type, stage].some(value => INACTIVE_CLIENT_VALUES.includes(value)) &&
    (status === 'won' || CLIENT_TYPES.includes(status) || CLIENT_TYPES.includes(type) || /^(active )?(client|customer)$/u.test(stage));
}
function clientChoices(payload) {
  if (payload?.ok !== true || !Array.isArray(payload.contacts) || payload.contacts.some(contact => contact?.ws !== TENANT)) {
    throw new Error('Saved clients could not be verified.');
  }
  const labels = payload.contacts.filter(contact => activeClientChoice(contact) && isProjectHandoffClientId(contact.id) &&
    typeof contact.name === 'string' && contact.name.trim()).map(contact => {
    const name = contact.name.trim();
    const companyValue = contact.organization || contact.company;
    const company = typeof companyValue === 'string' ? companyValue.trim() : '';
    return [contact.id, company && company !== name ? `${name} · ${company}` : name];
  }).sort(([, a], [, b]) => a.localeCompare(b));
  if (new Set(labels.map(([id]) => id)).size !== labels.length) throw new Error('Saved clients could not be verified.');
  return new Map(labels);
}
export function projectRequestDeskSummary(value, { query = '', stage = 'all' } = {}) {
  const rows = value?.submissions || [], needle = String(query).trim().toLocaleLowerCase().slice(0, 180);
  const counts = Object.fromEntries(Object.keys(STAGES).map(key => [key, rows.filter(row => row.stage === key).length]));
  return {
    totalSaved: value?.counts.totalSubmissions ?? null, loaded: rows.length, dated: rows.filter(row => dateOnly(row.summary.dateStart)).length, stages: counts,
    rows: rows.filter(row => (stage === 'all' || row.stage === stage) && (!needle || ['name','email','projectType','location','brief','deliverables'].some(key => String(row.summary[key] || '').toLocaleLowerCase().includes(needle)))),
  };
}
function loadStyles(root) {
  const document = root.ownerDocument;
  if (!document?.head) return;
  for (const name of ['project-request-desk', 'project-review', 'project-calendar']) {
    const href = new URL(`../${name}.css?v=phantom-live-20261213-353`, import.meta.url).href;
    if ([...document.head.querySelectorAll('link[rel="stylesheet"]')].some(link => link.href === href)) continue;
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href; link.dataset.projectRequestStyle = name; document.head.append(link);
  }
}

export function renderProjectRequestDesk(root, options) {
  mounted.get(root)?.destroy(); loadStyles(root);
  const identity = () => JSON.stringify([options.getTenant(), options.getToken?.() || '', options.getSessionId?.() || '', options.getIdentity?.() || '']);
  const captured = identity(), eventTarget = options.eventTarget ?? globalThis.window;
  let disposed = false, client, legacyClient, history = null, historyBusy = false, historyError = '', value = null, busy = false, stale = false, failure = '', notice = '', sequence = 0, checkedAt = '', query = '', stage = 'all', selected = null, entry = null;
  const offsets = [0], stageRetries = new Map(), planRetries = new Map();
  const planClients = { choices: new Map(), status: 'idle', read: null, request: null };
  const active = () => !disposed && mounted.get(root) === controller && identity() === captured && (options.isActive?.() ?? true);
  const controller = {
    active: () => active() && Boolean(client?.active()),
    refresh: () => load(value?.counts.offset || 0),
    openRequest,
    destroy() {
      if (disposed) return;
      disposed = true; sequence++; disposeDetail(); client?.destroy(); legacyClient?.destroy(); stageRetries.clear(); planRetries.clear(); value = history = null;
      planClients.request?.abort(); planClients.choices.clear();
      EVENTS.forEach(event => eventTarget?.removeEventListener(event, controller.destroy)); eventTarget?.removeEventListener('storage', checkScope);
      if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); }
    },
  };
  mounted.set(root, controller);
  root.innerHTML = `<section class="project-request-desk" data-project-request-desk aria-labelledby="prd-title"><header class="prd-heading"><div><p class="business-eyebrow">ChicagoShots / Internal workspace</p><h2 id="prd-title">Request review</h2><p>Review saved briefs, analyze scope and continue linked production work.</p></div><button type="button" class="business-button" data-prd-refresh>Refresh requests</button></header><p data-prd-status role="status"></p><p class="business-alert" data-prd-error role="alert" hidden></p><p data-prd-notice role="status"></p><div class="prd-stats" data-prd-stats></div><div class="prd-tools"><label>Search loaded requests<input type="search" data-prd-search maxlength="180" placeholder="Name, project, brief or location"></label><label>Internal stage<select data-prd-filter><option value="all">All stages</option>${Object.entries(STAGES).map(([id,label]) => `<option value="${id}">${label}</option>`).join('')}</select></label></div><div class="prd-layout"><div><div data-prd-list></div><div class="pb-actions" data-prd-pages></div></div><section class="prd-detail" data-prd-detail aria-live="polite"><h3>Select a saved request</h3><p>Its original brief and internal analysis appear here.</p></section></div><details data-prd-history><summary>Earlier consultation history</summary><div data-prd-history-content></div></details></section>`;
  const panel = root.querySelector('[data-project-request-desk]'), status = root.querySelector('[data-prd-status]'), error = root.querySelector('[data-prd-error]'), notification = root.querySelector('[data-prd-notice]'), stats = root.querySelector('[data-prd-stats]'), list = root.querySelector('[data-prd-list]'), pages = root.querySelector('[data-prd-pages]'), detailRoot = root.querySelector('[data-prd-detail]'), refreshButton = root.querySelector('[data-prd-refresh]');
  function checkScope() { if (!active()) controller.destroy(); }
  function denied(reason) {
    if (!active()) { controller.destroy(); return; }
    controller.destroy(); options.onDenied?.(reason);
  }
  function invalidated(reason) {
    if (!active()) { controller.destroy(); return; }
    if (reason?.kind === 'scope') { controller.destroy(); options.onInvalidate?.(reason); } else denied(reason);
  }
  function sync() {
    if (!active()) { controller.destroy(); return; }
    panel.setAttribute('aria-busy', String(busy)); refreshButton.disabled = busy; error.hidden = !failure; error.textContent = failure; notification.hidden = !notice; notification.textContent = notice;
    status.textContent = busy ? 'Checking saved requests…' : stale ? 'The current request page is unverified. Refresh before changing its stage.' : value ? `Last checked ${received(checkedAt)}. Counts and filters below describe the loaded page.` : 'Saved requests are unavailable.';
  }
  function paintList() {
    sync();
    detailRoot.hidden = !selected && (!value || value.counts.totalSubmissions === 0);
    const summary = projectRequestDeskSummary(value, { query, stage });
    stats.innerHTML = `<article><span>Saved requests</span><strong>${value ? summary.totalSaved : 'Unknown'}</strong></article><article><span>Loaded page</span><strong>${value ? summary.loaded : 'Unknown'}</strong></article><article><span>Requested dates · loaded page</span><strong>${value ? summary.dated : 'Unknown'}</strong></article>`;
    list.innerHTML = !value ? '<p class="business-muted">Refresh to check the saved source.</p>' : summary.rows.length ? `<p class="business-muted">${summary.rows.length} shown from ${value.counts.returnedSubmissions} loaded requests.</p><div class="prd-request-list">${summary.rows.map(row => `<button type="button" class="prd-request${selected === row.id ? ' is-selected' : ''}" data-prd-open="${row.id}" aria-pressed="${selected === row.id}"><span class="prd-request-top"><strong>${esc(row.summary.name || row.summary.projectType || 'Saved request')}</strong><span>${STAGES[row.stage]}</span></span><span>${esc(row.summary.projectType || 'Project type not supplied')}</span><span>Requested: ${esc(dates(row.summary))}</span><small>Received ${esc(received(row.createdAt))}</small></button>`).join('')}</div>` : `<div class="business-empty"><h3>${value.counts.totalSubmissions ? 'No matches on this page' : 'No saved requests'}</h3><p>${value.counts.totalSubmissions ? 'Adjust the search or stage filter, or open another source page.' : 'Original requests appear here when the source has saved them. Existing production work remains in Projects.'}</p></div>`;
    list.querySelectorAll('[data-prd-open]').forEach(button => button.addEventListener('click', () => void openRequest(button.dataset.prdOpen)));
    const offset = value?.counts.offset || 0, index = offsets.indexOf(offset);
    pages.innerHTML = value ? `${offset ? '<button type="button" class="business-button" data-prd-newer>Newer requests</button>' : ''}${value.counts.nextOffset !== null ? '<button type="button" class="business-button" data-prd-older>Older requests</button>' : ''}` : '';
    pages.querySelector('[data-prd-newer]')?.addEventListener('click', () => void load(offsets[Math.max(0, index - 1)] || 0));
    pages.querySelector('[data-prd-older]')?.addEventListener('click', () => void load(value.counts.nextOffset));
    pages.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  }
  function disposeDetail() {
    const previous = entry; entry = null; previous?.ai?.destroy(); previous?.handoffClient?.destroy(); previous?.quotes?.destroy(); previous?.calendar?.destroy();
  }
  function entryCurrent(own) { return active() && client.active() && entry === own && selected === own.id; }
  function childOptions(own) {
    return { ...options, submissionId: own.id, isActive: () => entryCurrent(own), onDenied: reason => { if (entryCurrent(own)) denied(reason); }, onInvalidate: reason => { if (entryCurrent(own)) invalidated(reason); } };
  }
  async function load(offset = 0) {
    if (!active() || busy) return;
    const own = ++sequence; busy = true; failure = ''; notice = ''; stale = false; disposeDetail(); selected = null;
    detailRoot.innerHTML = '<h3>Select a saved request</h3><p>Its original brief and internal analysis appear here.</p>'; paintList();
    try {
      const next = await client.more(offset);
      if (!active() || own !== sequence) return;
      if (next.counts.offset !== offset) throw Error('The saved page changed. Refresh requests.');
      value = next; checkedAt = new Date().toISOString(); if (!offsets.includes(offset)) offsets.push(offset);
    } catch (reason) { if (active() && own === sequence) { value = null; failure = reason.message; stale = true; } }
    finally { if (active() && own === sequence) { busy = false; paintList(); } }
  }
  async function openRequest(id) {
    if (!opaque(id) || !active() || busy || !value || stale) return;
    const own = ++sequence, row = value.submissions.find(item => item.id === id);
    busy = true; failure = ''; notice = ''; disposeDetail(); selected = id; detailRoot.innerHTML = '<p role="status">Loading the original saved brief…</p>'; paintList();
    try {
      const result = await client.detail(id);
      if (!active() || own !== sequence || selected !== id) return;
      const detail = result.submission;
      if (detail.id !== id || row && (detail.formVersion !== row.formVersion || detail.formDigest !== row.formDigest)) throw Error('The source changed. Refresh before reviewing this request.');
      entry = { id, detail, canManage: result.canManage && value.canManage, ai: null, handoffClient: null, handoff: null, handoffError: '', handoffBusy: false, planContactId: '', quotes: null, calendar: null };
      paintDetail(entry);
      const heading = detailRoot.querySelector('h3');
      if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
      if(root.ownerDocument.defaultView?.matchMedia('(max-width:900px)').matches)detailRoot.scrollIntoView({block:'start',behavior:'auto'});
    } catch (reason) { if (active() && own === sequence) detailRoot.innerHTML = `<p role="alert">${esc(reason.message)}</p><button type="button" class="business-button" data-prd-detail-retry>Retry original brief</button>`; }
    finally {
      if (active() && own === sequence) {
        busy = false; paintList();
        detailRoot.querySelector('[data-prd-detail-retry]')?.addEventListener('click', () => void openRequest(id));
      }
    }
  }
  function paintDetail(own) {
    if (!entryCurrent(own)) return;
    const detail = own.detail, summary = detailSummary(detail), retry = stageRetries.get(own.id);
    detailRoot.innerHTML = `<header class="prd-detail-heading"><p class="business-eyebrow">Saved request / Internal review</p><h3>${esc(summary.name || summary.projectType || 'Saved request')}</h3><p>${esc(summary.projectType || 'Project type not supplied')} · Requested: ${esc(dates(summary))}</p><small>Received ${esc(received(detail.createdAt))} · Original version ${detail.formVersion}</small></header><section data-prd-stage><p>Internal stage: <strong>${STAGES[detail.stage]}</strong></p>${own.canManage ? `<div class="pb-actions"><label>Review stage<select data-prd-stage-select ${retry ? 'disabled' : ''}>${Object.entries(STAGES).filter(([id]) => EDITABLE_STAGES.includes(id) || id === detail.stage).map(([id,label]) => `<option value="${id}"${(retry?.fields.stage || detail.stage) === id ? ' selected' : ''}${id === 'booked' ? ' disabled' : ''}>${label}</option>`).join('')}</select></label><button type="button" class="business-button" data-prd-stage-save>${retry ? 'Retry original stage update' : 'Save review stage'}</button>${retry ? '<button type="button" class="business-button" data-prd-stage-check>Check saved stage</button>' : ''}${retry?.checked ? '<button type="button" class="business-button" data-prd-stage-current>Use current saved stage</button>' : ''}</div>` : ''}<p class="business-muted">Review stages are internal records. A requested date or saved plan does not confirm a reservation. Booking confirmation is not changed here.</p><p data-prd-stage-note role="status"></p></section><section class="prd-linked-plan" data-prd-plan></section><div data-prd-ai></div><details class="prd-original"><summary>Original questions &amp; answers · ${Object.keys(detail.answers).length} supplied</summary><p class="business-muted">Read-only original snapshot. Later question edits do not change this saved brief.</p><dl>${detail.formSnapshot.fields.filter(field => field.visible || Object.hasOwn(detail.answers, field.id)).map(field => `<dt>${esc(field.label)}</dt><dd>${esc(answer(detail.answers[field.id]))}</dd>`).join('')}</dl></details><details data-prd-evidence><summary>Saved quote &amp; calendar evidence</summary><p class="business-muted">Saved receipts retain their source and timestamps. They do not prove payment or a freshly rechecked provider event.</p><div data-prd-quote-evidence></div><div data-prd-calendar-evidence></div></details>`;
    detailRoot.querySelector('[data-prd-stage-save]')?.addEventListener('click', () => void saveStage(own));
    const stageSelect = detailRoot.querySelector('[data-prd-stage-select]'), stageSave = detailRoot.querySelector('[data-prd-stage-save]');
    if(stageSelect && stageSave) { const state=()=>{stageSave.disabled=!EDITABLE_STAGES.includes(stageSelect.value);};state();stageSelect.addEventListener('change',state); }
    detailRoot.querySelector('[data-prd-stage-check]')?.addEventListener('click', () => void checkStage(own));
    detailRoot.querySelector('[data-prd-stage-current]')?.addEventListener('click', () => { if (entryCurrent(own) && !busy && retry?.checked) { stageRetries.delete(own.id); remountDetail(own); } });
    const scope = childOptions(own);
    own.ai = renderProjectIntelligence(detailRoot.querySelector('[data-prd-ai]'), {
      ...scope, onUseFollowUps: undefined, onOpenSetup: options.onOpenAiSettings ? () => { if (entryCurrent(own)) options.onOpenAiSettings(); } : undefined,
      onAnalysisChanged: result => { if (entryCurrent(own) && result.submissionId === own.id) options.onAnalysisChanged?.(result); },
    });
    own.handoffClient = createProjectHandoffClient({ ...scope, onInvalidate: reason => { if (entryCurrent(own)) invalidated(reason); } });
    detailRoot.querySelector('[data-prd-evidence]').addEventListener('toggle', event => {
      if (!event.currentTarget.open || !entryCurrent(own)) return;
      const expectedSource = own.handoff?.source ? { formVersion: detail.formVersion, formDigest: detail.formDigest, sourceDigest: own.handoff.source.contentHash } : undefined;
      own.quotes ??= renderProjectPricingEvidence(detailRoot.querySelector('[data-prd-quote-evidence]'), { ...scope, expectedSource });
      own.calendar ??= renderProjectCalendarEvidence(detailRoot.querySelector('[data-prd-calendar-evidence]'), { ...scope, expectedSource });
    });
    void checkPlan(own);
  }
  function remountDetail(own) {
    const replacement = { ...own, ai: null, handoffClient: null, quotes: null, calendar: null };
    disposeDetail(); entry = replacement; paintDetail(replacement);
  }
  async function checkStage(own) {
    if (!entryCurrent(own) || busy) return;
    busy = true; sync();
    try {
      const result = await client.detail(own.id);
      if (!entryCurrent(own)) return;
      if (result.submission.formVersion !== own.detail.formVersion || result.submission.formDigest !== own.detail.formDigest) throw Error('The original source changed. Refresh requests.');
      own.detail = result.submission; own.canManage = result.canManage && value.canManage;
      const retry = stageRetries.get(own.id); if (retry) retry.checked = true;
      remountDetail(own); notice = 'Current saved stage checked. Retry keeps the exact original command, or explicitly use the current stage.';
    } catch (reason) { if (entryCurrent(own)) failure = reason.message; }
    finally { if (active()) { busy = false; paintList(); } }
  }
  async function saveStage(own) {
    if (!entryCurrent(own) || busy || stale || !own.canManage) return;
    let retry = stageRetries.get(own.id);
    if (retry && !retry.checked) { detailRoot.querySelector('[data-prd-stage-note]').textContent = 'Check the saved stage before retrying the original update.'; return; }
    if (!retry) {
      const next = detailRoot.querySelector('[data-prd-stage-select]')?.value;
      if (!EDITABLE_STAGES.includes(next)) return;
      retry = { fields: { expectedVersion: own.detail.revision, requestId: nonce(), stage: next }, checked: false }; stageRetries.set(own.id, retry);
    }
    const offset = value.counts.offset; busy = true; failure = ''; notice = ''; sync();
    try {
      await client.stage(own.id, retry.fields);
      if (!entryCurrent(own)) return;
      const [current, page] = await Promise.all([client.detail(own.id), client.more(offset)]);
      if (!entryCurrent(own)) return;
      if (page.counts.offset !== offset || current.submission.formDigest !== own.detail.formDigest) throw Error('The current source changed. Refresh requests.');
      value = page; own.detail = current.submission; own.canManage = current.canManage && page.canManage; stageRetries.delete(own.id);
      checkedAt = new Date().toISOString(); notice = 'The current saved review stage is shown.'; remountDetail(own);
    } catch (reason) { if (entryCurrent(own)) { retry.checked = false; failure = reason.message; remountDetail(own); } }
    finally { if (active()) { busy = false; paintList(); } }
  }
  function loadPlanClients() {
    if (planClients.read) return planClients.read;
    const request = new AbortController();
    planClients.request = request;
    planClients.status = 'loading';
    planClients.read = Promise.resolve().then(async () => {
      if (!active()) return;
      const view = await fetchOrgCrm({ scope: captureOrgCrmScope(TENANT), signal: request.signal, redirect: 'error' });
      if (!active()) return;
      planClients.choices = clientChoices(view);
      planClients.status = 'ready';
    }).catch(() => {
      if (!active()) return;
      planClients.choices.clear();
      planClients.status = 'error';
    }).finally(() => {
      planClients.request = planClients.read = null;
      if (entry && entryCurrent(entry)) paintPlan(entry);
    });
    return planClients.read;
  }
  function planClientMarkup(own, attempt) {
    const selectedId = attempt?.fields.clientContactId ?? (attempt ? '' : own.planContactId);
    const locked = Boolean(attempt);
    const choices = planClients.status === 'ready' ? planClients.choices : new Map();
    const clientOptions = locked
      ? (selectedId ? [[selectedId, attempt.clientLabel]] : [])
      : [...choices, ...(selectedId && !choices.has(selectedId) ? [[selectedId, 'Previously selected client']] : [])];
    return `<label>Saved client<select data-prd-plan-client ${locked || own.handoffBusy || planClients.status !== 'ready' ? 'disabled' : ''}>
      <option value="">Draft without client</option>
      ${clientOptions.map(([id, label]) => `<option value="${esc(id)}"${id === selectedId ? ' selected' : ''}>${esc(label)}</option>`).join('')}
    </select></label>
    ${locked ? '' : planClients.status === 'error' ? '<p role="status">Saved clients are unavailable. <button type="button" class="business-button" data-prd-plan-clients-retry>Retry saved clients</button></p>'
      : planClients.status === 'ready' ? (choices.size ? '' : '<p class="business-muted">No active clients are saved in ChicagoShots CRM.</p>')
      : '<p class="business-muted" role="status">Checking saved clients…</p>'}`;
  }
  function paintPlan(own) {
    if (!entryCurrent(own)) return;
    const slot = detailRoot.querySelector('[data-prd-plan]');
    const saved = own.handoff?.plan;
    const attempt = planRetries.get(own.id);
    const canCreate = own.handoff?.canManage && own.canManage;
    const cannotUseChoice = () => !attempt && own.planContactId &&
      (planClients.status !== 'ready' || !planClients.choices.has(own.planContactId));
    const openProject = options.onOpenProject || options.onOpenPlan;
    slot.innerHTML = `<h4>Linked production work</h4>
      ${own.handoffError ? `<p role="alert">${esc(own.handoffError)}</p>` : ''}
      ${saved ? `<p>${esc(saved.title)} · ${esc(saved.status[0].toUpperCase() + saved.status.slice(1))}</p>
        <p class="business-muted" data-prd-plan-client-name>${saved.clientContactId ? `Linked client · ${esc(saved.customer || 'See project')}` : 'No linked client'}</p>`
      : own.handoff ? (canCreate ? planClientMarkup(own, attempt) : '<p>No production draft is linked to this request.</p>')
      : '<p class="business-muted">Checking the exact saved source link…</p>'}
      <div class="pb-actions">
        ${saved ? `<button type="button" class="business-button business-button-primary" data-prd-plan-open ${own.handoffBusy || !openProject ? 'disabled' : ''}>${options.onOpenProject ? 'Open in Projects' : 'Open linked plan'}</button>`
        : canCreate ? `<button type="button" class="business-button business-button-primary" data-prd-plan-create ${own.handoffBusy || own.planReset || cannotUseChoice() ? 'disabled' : ''}>${attempt ? 'Retry original plan creation' : 'Create production plan'}</button>` : ''}
        <button type="button" class="business-button" data-prd-plan-check ${own.handoffBusy ? 'disabled' : ''}>Check linked plan</button>
      </div>`;
    slot.querySelector('[data-prd-plan-client]')?.addEventListener('change', event => {
      if (!entryCurrent(own) || own.handoffBusy || planRetries.has(own.id)) return;
      own.planContactId = event.currentTarget.value;
      slot.querySelector('[data-prd-plan-create]').disabled = Boolean(cannotUseChoice());
    });
    slot.querySelector('[data-prd-plan-clients-retry]')?.addEventListener('click', () => {
      void loadPlanClients();
      paintPlan(own);
    });
    slot.querySelector('[data-prd-plan-check]')?.addEventListener('click', () => void checkPlan(own));
    if (own.planReset && own.handoff?.plan === null && own.detail.revision === own.planReset.revision && !own.handoffBusy) {
      const note = root.ownerDocument.createElement('p');
      note.className = 'business-muted';
      note.textContent = own.planReset.needsClient
        ? 'The selected client is no longer active. The original request still has no saved draft.'
        : `The saved source is now revision ${own.planReset.revision}, with stage ${STAGES[own.detail.stage]}. The current brief was checked and no linked plan was found. The original command is retained until you explicitly use this source.`;
      slot.append(note);
      const reset = root.ownerDocument.createElement('button');
      reset.type = 'button'; reset.className = 'business-button'; reset.dataset.prdPlanReset = '';
      reset.textContent = own.planReset.needsClient ? 'Choose another client' : 'Use current reviewed source';
      reset.disabled = !own.canManage || !own.handoff.canManage;
      reset.addEventListener('click', () => {
        if (!entryCurrent(own) || busy || own.handoffBusy || !own.canManage || !own.handoff?.canManage ||
            own.handoff.plan !== null || !own.planReset || own.detail.revision !== own.planReset.revision) return;
        if (own.planReset.needsClient) own.planContactId = '';
        planRetries.delete(own.id); own.planReset = null; own.handoffError = '';
        paintPlan(own);
        slot.querySelector('[data-prd-plan-client]:enabled,[data-prd-plan-create]:enabled')?.focus({ preventScroll: true });
      });
      slot.append(reset);
    }
    slot.querySelector('[data-prd-plan-create]')?.addEventListener('click', () => void createPlan(own));
    slot.querySelector('[data-prd-plan-open]')?.addEventListener('click', () => {
      if (entryCurrent(own) && !own.handoffBusy && own.handoff?.plan && own.handoffClient.active()) openProject?.(own.handoff.plan);
    });
  }
  async function checkPlan(own) {
    if (!entryCurrent(own) || own.handoffBusy) return;
    own.handoffBusy = true; own.handoffError = ''; paintPlan(own);
    try {
      const next = await own.handoffClient.load(own.id);
      if (!entryCurrent(own)) return;
      if (next.source.formVersion !== own.detail.formVersion || next.source.formDigest !== own.detail.formDigest) throw Error('The original source link could not be verified.');
      own.handoff = next; own.planReset = null;
      const attempt = planRetries.get(own.id), sameSource = attempt && samePlanSource(attempt.source, next.source);
      if (next.plan) planRetries.delete(own.id);
      else if (next.canManage && own.canManage) {
        const selectedClient = attempt?.fields.clientContactId;
        if (selectedClient) await loadPlanClients();
        else if (planClients.status === 'idle') void loadPlanClients();
        if (!entryCurrent(own)) return;
        const needsClient = Boolean(selectedClient && planClients.status === 'ready' && !planClients.choices.has(selectedClient));
        if (sameSource && (needsClient || next.source.revision !== attempt.fields.expectedRevision)) {
          const current = await client.detail(own.id);
          if (!entryCurrent(own)) return;
          if (current.submission.revision !== next.source.revision || current.submission.formVersion !== next.source.formVersion || current.submission.formDigest !== next.source.formDigest) throw Error('The saved source changed during review. Check its linked plan again.');
          const changed = own.detail.revision !== current.submission.revision || own.detail.stage !== current.submission.stage;
          own.detail = current.submission; own.canManage = current.canManage && value.canManage;
          own.planReset = { revision: next.source.revision, needsClient };
          if (changed) { own.handoffBusy = false; remountDetail(own); return; }
        }
      }
    } catch (reason) { if (entryCurrent(own)) { own.handoff = null; own.planReset = null; own.handoffError = reason.message; } }
    finally { if (entryCurrent(own)) { own.handoffBusy = false; paintPlan(own); } }
  }
  async function createPlan(own) {
    if (!entryCurrent(own) || own.handoffBusy || own.planReset || !own.canManage || !own.handoff?.canManage || own.handoff.plan) return;
    const source = own.handoff.source;
    let attempt = planRetries.get(own.id);
    if (attempt && !samePlanSource(attempt.source, source)) { own.handoffError = 'The reviewed source changed. Check its linked plan before continuing.'; paintPlan(own); return; }
    if (!attempt) {
      const clientContactId = detailRoot.querySelector('[data-prd-plan-client]')?.value || '';
      const clientLabel = clientContactId ? planClients.choices.get(clientContactId) : '';
      if (clientContactId && (planClients.status !== 'ready' || !clientLabel)) return;
      own.planContactId = clientContactId;
      attempt = { fields: Object.freeze({
        expectedRevision: source.revision, formDigest: source.formDigest, contentHash: source.contentHash, requestId: nonce(),
        ...(clientContactId ? { clientContactId } : {}),
      }), source, clientLabel };
      planRetries.set(own.id, attempt);
    }
    const keepFocus = detailRoot.querySelector('[data-prd-plan-create]') === root.ownerDocument.activeElement;
    own.handoffBusy = true; own.handoffError = ''; paintPlan(own);
    try {
      const next = await own.handoffClient.create(own.id, attempt.fields);
      if (!entryCurrent(own)) return;
      if (!samePlanSource(next.source, attempt.source)) throw Error('The original source link could not be verified. Check the linked plan before continuing.');
      own.handoff = next;
      if (next.plan) { planRetries.delete(own.id); options.onPlanSaved?.(next.plan); }
    } catch (reason) { if (entryCurrent(own)) own.handoffError = reason.message; }
    finally {
      if (entryCurrent(own)) {
        own.handoffBusy = false; paintPlan(own);
        if (keepFocus) detailRoot.querySelector('[data-prd-plan-open]:enabled,[data-prd-plan-create]:enabled')?.focus({ preventScroll: true });
      }
    }
  }
  function paintHistory() {
    if(!active())return;
    const slot=root.querySelector('[data-prd-history-content]');
    slot.innerHTML=`<p class="business-muted">Historical consultation requests are separate from project briefs and production plans. No slots or new appointments are created here.</p>${historyError?`<p role="alert">${esc(historyError)}</p>`:''}${!history?`<p role="status">${historyBusy?'Checking saved history…':'History has not been verified.'}</p>`:history.bookings.length?`<p>${history.bookings.length} loaded of ${history.counts.totalBookings} historical requests.</p>${history.bookings.map(row=>`<article class="prd-history-row"><h4>${esc(row.name||'Historical request')}</h4><p>${esc(new Date(row.start).toLocaleString(undefined,{timeZone:row.timezone}))} – ${esc(new Date(row.end).toLocaleString(undefined,{timeZone:row.timezone}))} · ${esc(row.timezone)}</p><p>${row.status==='confirmed'&&row.providerEventId?'Provider receipt recorded in history; not a current event check.':'Historical request; confirmation not established.'}</p><details><summary>Original details</summary><p class="pb-copy">${esc(row.projectType)}${row.message?'\\n'+esc(row.message):''}</p><p>${esc(row.email)}${row.phone?' · '+esc(row.phone):''}</p>${row.providerEventId?`<p class="pc-copy">Saved provider ID: ${esc(row.providerEventId)}</p>`:''}</details></article>`).join('')}`:'<p>No earlier consultation requests are saved in this source.</p>'}<div class="pb-actions"><button type="button" class="business-button" data-prd-history-refresh ${historyBusy?'disabled':''}>${historyError?'Retry history':'Refresh history'}</button>${history?.counts.nextOffset!==null&&history?.counts.nextOffset!==undefined?`<button type="button" class="business-button" data-prd-history-more ${historyBusy?'disabled':''}>Load older history</button>`:''}</div>`;
    slot.querySelector('[data-prd-history-refresh]').addEventListener('click',()=>void loadHistory());
    slot.querySelector('[data-prd-history-more]')?.addEventListener('click',()=>void loadHistory(history.counts.nextOffset));
  }
  async function loadHistory(offset=0) {
    if(!active()||historyBusy)return;
    legacyClient??=createQuickBookingClient({...options,isActive:active,onInvalidate:()=>invalidated()});
    historyBusy=true;historyError='';paintHistory();
    try {
      const next=await(offset?legacyClient.more(offset):legacyClient.load());
      if(!active()||!legacyClient.active())return;
      if(offset&&(next.version!==history.version||next.counts.offset!==offset))throw Error('History changed. Refresh its saved source before loading more.');
      if(offset){const ids=new Set(history.bookings.map(row=>row.id));history={...next,bookings:[...history.bookings,...next.bookings.filter(row=>!ids.has(row.id))]};}else history=next;
    }catch(reason){if(active()){history=null;historyError=reason.message;}}
    finally{if(active()){historyBusy=false;paintHistory();}}
  }
  EVENTS.forEach(event => eventTarget?.addEventListener(event, controller.destroy)); eventTarget?.addEventListener('storage', checkScope);
  client = createProjectBookingClient({ ...options, isActive: active, onInvalidate: () => invalidated() });
  refreshButton.addEventListener('click', () => void controller.refresh());
  root.querySelector('[data-prd-search]').addEventListener('input', event => { query = event.target.value; paintList(); });
  root.querySelector('[data-prd-filter]').addEventListener('change', event => { stage = event.target.value; paintList(); });
  root.querySelector('[data-prd-history]').addEventListener('toggle',event=>{if(event.currentTarget.open&&!history&&!historyBusy)void loadHistory();});
  paintList();
  void load().then(() => { if (active() && opaque(options.initialSubmissionId)) void openRequest(options.initialSubmissionId); });
  return controller;
}
