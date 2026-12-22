/* One editable project form, immutable answers, and scoped owner review tools. */
import { createQuickBookingClient } from './quick-booking.js?v=phantom-live-20261221-429';
import { renderProjectIntelligence } from './project-intelligence.js?v=phantom-live-20261221-429';
import { renderProjectPricing } from './project-pricing.js?v=phantom-live-20261221-429';
import { renderProjectCalendar } from './project-calendar.js?v=phantom-live-20261221-429';
import { isProjectHandoffClientId } from './project-handoff-client.js?v=phantom-live-20261221-429';
const PATH = '/api/business-workspaces/project-booking';
function loadProjectStyles(root) {
  const document=root.ownerDocument; if(!document?.head||!document.createElement)return;
  for(const name of ['project-review','project-calendar']) { const href=new URL(`../${name}.css?v=phantom-live-20261221-429`,import.meta.url).href; if([...document.head.querySelectorAll('link[rel="stylesheet"]')].some(link=>link.href===href))continue; const link=document.createElement('link'); link.rel='stylesheet'; link.href=href; link.dataset.projectOwnerStyle=name; document.head.append(link); }
}
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const TYPES = Object.freeze({ text: 'Short text', textarea: 'Long answer', email: 'Email', phone: 'Phone', url: 'Website link', number: 'Number', date: 'Date', time: 'Time', select: 'Choose one', multiselect: 'Choose several', checkbox: 'Yes / no' });
const ROLES = Object.freeze({ name: ['Name', ['text']], email: ['Email', ['email']], phone: ['Phone', ['phone', 'text']], projectType: ['Project type', ['text', 'select']], dateStart: ['Project start date', ['date']], dateEnd: ['Project end date', ['date']], timeStart: ['Preferred start time', ['time']], timeEnd: ['Preferred end time', ['time']], location: ['Location', ['text', 'textarea']], budget: ['Budget', ['text', 'number', 'select']], brief: ['Project brief', ['text', 'textarea']], deliverables: ['Deliverables', ['text', 'textarea', 'select', 'multiselect']], reference: ['Reference links', ['url', 'textarea']] });
const STAGES = Object.freeze({ new: 'New', reviewing: 'Reviewing', qualified: 'Qualified', booked: 'Booked', closed: 'Closed' });
const CLIENT_SAVE_ERRORS = Object.freeze({
  PROJECT_BOOKING_CLIENT_IDENTITY_REQUIRED: 'This request needs a name and email before it can become a client.',
  PROJECT_BOOKING_CLIENT_MATCH_AMBIGUOUS: 'More than one ChicagoShots contact has this email. Review those records in CRM.',
  PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE: 'This email belongs to a prospect or inactive contact. Review that contact in ChicagoShots CRM.',
  PROJECT_BOOKING_CLIENT_LINK_CHANGED: 'The client previously saved from this request could not be verified. Check ChicagoShots CRM.',
  PROJECT_BOOKING_CLIENT_SOURCE_CHANGED: 'The saved request changed. Refresh requests and review its contact details.',
  PROJECT_BOOKING_CONFLICT: 'The saved request changed. Refresh requests and review its contact details.',
});
export const PROJECT_BOOKING_LANDING_LABELS = Object.freeze({
  '/': 'Homepage',
  '/sports': 'Sports page',
  '/sports/elgin-steelers-playoffs': 'Elgin Steelers film',
  '/sports/football-coverage': 'Football coverage',
  '/sports/basketball-coverage': 'Basketball coverage',
  '/request': 'Quote request',
  '/events': 'Events page',
  '/podcasts': 'Podcasts page',
  '/weddings': 'Weddings page',
  '/brands': 'Brands page',
  '/portfolio': 'Portfolio',
  '/reviews': 'Reviews page',
});
export const PROJECT_BOOKING_SPORTS_COVERAGE_LABELS = Object.freeze({
  'single-game': 'One game',
  'multi-date': 'League or tournament',
});
const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
const stamp = value => text(value, 80) && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value) && Number.isFinite(Date.parse(value));
const copy = value => structuredClone(value);
const invalid = () => Object.assign(new Error('The saved project form could not be verified. Refresh before making changes.'), { code: 'project_booking_contract' });
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export function projectBookingDefinition(raw) {
  if (!object(raw) || !text(raw.title, 160) || !raw.title.trim() || !text(raw.intro, 4000) || !text(raw.submitLabel, 80) || !raw.submitLabel.trim() || !text(raw.successMessage, 1000) || !raw.successMessage.trim() || !Array.isArray(raw.fields) || raw.fields.length > 40) throw invalid();
  const ids = new Set(), roles = new Set();
  const fields = raw.fields.map(field => {
    if (!object(field) || !/^[a-z][a-z0-9_]{0,59}$/u.test(field.id) || ['constructor','prototype'].includes(field.id) || ids.has(field.id) || !Object.hasOwn(TYPES, field.type) || !text(field.label, 180) || !field.label.trim() || !text(field.help, 1000) || !text(field.placeholder, 300) || typeof field.required !== 'boolean' || typeof field.visible !== 'boolean' || !field.visible && field.required || !Array.isArray(field.options) || field.options.length > 60 || field.options.some(option => !text(option, 180) || !option.trim()) || new Set(field.options).size !== field.options.length || ['select','multiselect'].includes(field.type) !== Boolean(field.options.length)) throw invalid();
    ids.add(field.id);
    const role = field.role || undefined;
    if (role && (!Object.hasOwn(ROLES, role) || !ROLES[role][1].includes(field.type) || roles.has(role))) throw invalid();
    if (role) roles.add(role);
    return { id: field.id, type: field.type, label: field.label, help: field.help, placeholder: field.placeholder, required: field.required, visible: field.visible, options: [...field.options], ...(role ? { role } : {}) };
  });
  return { title: raw.title, intro: raw.intro, submitLabel: raw.submitLabel, successMessage: raw.successMessage, fields };
}
function publishedForm(raw) {
  if (!object(raw) || !opaque(raw.formId) || !integer(raw.version) || raw.version < 1 || !digest(raw.digest) || typeof raw.enabled !== 'boolean') throw invalid();
  return { formId: raw.formId, version: raw.version, digest: raw.digest, enabled: raw.enabled, ...projectBookingDefinition(raw) };
}
function projectBookingSourceFields(raw) {
  if (!object(raw)) return {};
  const label = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(value) ? value : '';
  const landingPath = typeof raw.landingPath === 'string' && Object.hasOwn(PROJECT_BOOKING_LANDING_LABELS, raw.landingPath) ? raw.landingPath : '';
  const content = label(raw.content);
  const sourceEvidence = { campaign: label(raw.campaign), source: label(raw.source), medium: label(raw.medium), ...(content ? { content } : {}), landingPath };
  return Object.values(sourceEvidence).some(Boolean) ? { sourceEvidence } : {};
}
function projectBookingSportsCoverageFields(sportsCoverage, projectType) {
  return projectType === 'Sports or athlete' && typeof sportsCoverage === 'string' && Object.hasOwn(PROJECT_BOOKING_SPORTS_COVERAGE_LABELS, sportsCoverage)
    ? { sportsCoverage } : {};
}
function submissionDetails(row) {
  if (!object(row) || !opaque(row.id) || row.status !== 'requested' || !Object.hasOwn(STAGES,row.stage) || !integer(row.revision) || row.revision < 1 || !stamp(row.createdAt) || !integer(row.formVersion) || row.formVersion < 1 || !digest(row.formDigest) || !object(row.answers)) throw invalid();
  const snapshot = publishedForm(row.formSnapshot);
  if (snapshot.version !== row.formVersion || snapshot.digest !== row.formDigest) throw invalid();
  const keys = new Set(snapshot.fields.map(field => field.id));
  const answers = Object.fromEntries(Object.entries(row.answers).map(([id, value]) => {
    if (!keys.has(id) || !(text(value, 6000) || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) || Array.isArray(value) && value.length <= 60 && value.every(item => text(item, 180)))) throw invalid();
    return [id, Array.isArray(value) ? [...value] : value];
  }));
  const projectField = snapshot.fields.find(field => field.visible && field.role === 'projectType');
  return { id: row.id, createdAt: row.createdAt, status: 'requested', stage: row.stage, revision: row.revision, formVersion: row.formVersion, formDigest: row.formDigest, formSnapshot: snapshot, answers,
    ...projectBookingSourceFields(row.sourceEvidence), ...projectBookingSportsCoverageFields(row.sportsCoverage, projectField ? answers[projectField.id] : undefined) };
}
export function projectBookingSettingsView(raw, tenant) {
  if (!object(raw) || raw.ok !== true || tenant !== 'client-chicagoshots' || raw.tenant_id !== tenant || !integer(raw.version) || typeof raw.canManage !== 'boolean' || !Array.isArray(raw.submissions) || raw.submissions.length > 100) throw invalid();
  const published = publishedForm(raw.published);
  const draft = raw.draft === null ? null : digest(raw.draft?.digest) ? { digest: raw.draft.digest, ...projectBookingDefinition(raw.draft) } : (() => { throw invalid(); })();
  const submissions = raw.submissions.map(row => {
    if (!object(row) || !opaque(row.id) || row.status !== 'requested' || !Object.hasOwn(STAGES,row.stage) || !integer(row.revision) || row.revision < 1 || !stamp(row.createdAt) || !integer(row.formVersion) || row.formVersion < 1 || !digest(row.formDigest) || !object(row.summary) || !integer(row.answerCount, 40)) throw invalid();
    const summary = Object.fromEntries(Object.keys(ROLES).map(key => { const value = row.summary[key] ?? ''; if (!(text(value, 1000) || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean')) throw invalid(); return [key, value]; }));
    return { id: row.id, createdAt: row.createdAt, status: 'requested', stage: row.stage, revision: row.revision, formVersion: row.formVersion, formDigest: row.formDigest, answerCount: row.answerCount, summary,
      ...projectBookingSourceFields(row.sourceEvidence), ...projectBookingSportsCoverageFields(row.sportsCoverage, summary.projectType) };
  });
  const counts = raw.counts;
  if (new Set(submissions.map(row => row.id)).size !== submissions.length || !object(counts) || !integer(counts.totalSubmissions, 1000) || counts.returnedSubmissions !== submissions.length || !integer(counts.offset, counts.totalSubmissions) || counts.offset + submissions.length > counts.totalSubmissions || !(counts.nextOffset === null || integer(counts.nextOffset, counts.totalSubmissions) && counts.nextOffset === counts.offset + submissions.length && counts.nextOffset > counts.offset)) throw invalid();
  return freeze({ canManage: raw.canManage, version: raw.version, published, draft, submissions, counts: { totalSubmissions: counts.totalSubmissions, returnedSubmissions: submissions.length, offset: counts.offset, nextOffset: counts.nextOffset } });
}
export function createProjectBookingClient(options) {
  const { getTenant, getToken = () => '', getSessionId = () => '', getIdentity = () => '', isActive = () => true, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {} } = options;
  const tenant = getTenant(), identity = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity()]), captured = identity();
  if (tenant !== 'client-chicagoshots') throw invalid();
  const requests = new Set(); let disposed = false;
  const active = () => { try { return !disposed && isActive() && identity() === captured; } catch { return false; } };
  function destroy(reason) { if (disposed) return; disposed = true; requests.forEach(controller => controller.abort()); requests.clear(); EVENTS.forEach(event => eventTarget?.removeEventListener(event, destroy)); eventTarget?.removeEventListener('storage', check); onInvalidate(reason?.kind === 'authority' ? reason : { kind: 'scope' }); }
  function check() { if (!active()) destroy(); }
  EVENTS.forEach(event => eventTarget?.addEventListener(event, destroy)); eventTarget?.addEventListener('storage', check);
  async function request(path = '', body, clientSave = false) {
    if (!active()) { destroy(); throw invalid(); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000); requests.add(controller);
    try {
      const response = await fetcher(PATH + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
        headers: { 'x-phantomforce-business': tenant, ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...(getSessionId() ? { 'x-phantomforce-session': getSessionId() } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!active()) { destroy(); throw invalid(); }
      if (response.status === 401 || response.status === 403) {
        // A denial is authoritative from headers. Never wait for its body or
        // preserve private drafts while a malformed/held error stream loads.
        try { const canceled = response.body?.cancel?.(); void canceled?.catch?.(() => {}); } catch {}
        const error = Object.assign(new Error(response.status === 401 ? 'Sign in again to manage this form.' : 'Current workspace manager access is required.'), { status: response.status });
        destroy({ kind: 'authority', status: response.status }); throw error;
      }
      let size = 0; const chunks = [], reader = response.body?.getReader?.();
      if (reader) { try { for (;;) { const part = await reader.read(); if (!active()) { destroy(); throw invalid(); } if (part.done) break; size += part.value.byteLength; if (size > 2 * 1024 * 1024) { await reader.cancel(); throw invalid(); } chunks.push(part.value); } } finally { reader.releaseLock(); } }
      else { const bytes = new TextEncoder().encode(await response.text()); if (bytes.length > 2 * 1024 * 1024) throw invalid(); chunks.push(bytes); size = bytes.length; }
      if (!active()) { destroy(); throw invalid(); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      let raw; try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalid(); }
      if (!response.ok || raw?.ok !== true) {
        const code = clientSave && Object.hasOwn(CLIENT_SAVE_ERRORS, raw?.code) ? raw.code : '';
        const fallback = ({
          400: clientSave ? 'Check the company name before saving the client.' : 'Check the title, fields and choices before saving.',
          409: clientSave ? 'The client save could not be confirmed.' : 'The saved form changed. Refresh and review it; your edits are kept.',
          429: 'Please wait before trying again.',
        })[response.status] || 'The result could not be verified. Refresh to check saved settings before retrying.';
        throw Object.assign(new Error(CLIENT_SAVE_ERRORS[code] || fallback), { status: response.status, ...(code ? {code} : {}) });
      }
      if (clientSave) return raw;
      if (body === undefined && path.startsWith('/submissions/')) {
        if (raw.tenant_id !== tenant || !integer(raw.version) || typeof raw.canManage !== 'boolean') throw invalid();
        const submission = submissionDetails(raw.submission); if (submission.id !== path.slice('/submissions/'.length)) throw invalid();
        return freeze({ canManage: raw.canManage, version: raw.version, submission });
      }
      return projectBookingSettingsView(raw, tenant);
    } catch (error) { if (!active()) { destroy(); if ([401,403].includes(error.status)) throw error; throw invalid(); } if (error.status || error.code) throw error; throw new Error('The result could not be confirmed. Refresh before retrying. Your edits are kept.'); }
    finally { clearTimeout(timer); requests.delete(controller); }
  }
  return { active, destroy, load: () => request(), more: offset => { if (!integer(offset, 1000)) throw invalid(); return request('/submissions?offset=' + offset); }, detail: id => { if (!opaque(id)) throw invalid(); return request('/submissions/' + id); },
    stage: (id, fields) => { if (!opaque(id) || !opaque(fields.requestId) || !Object.hasOwn(STAGES,fields.stage) || !integer(fields.expectedVersion) || fields.expectedVersion < 1) throw invalid(); return request('/submissions/' + id + '/status', fields); },
    async saveClient(submissionId, fields, expectedFormVersion) {
      if (!opaque(submissionId) || !integer(fields?.expectedRevision) || fields.expectedRevision < 1 ||
          !digest(fields.formDigest) || !digest(fields.contentHash) || !integer(expectedFormVersion) ||
          expectedFormVersion < 1 || (fields.company !== undefined && !text(fields.company, 160))) throw invalid();
      const { expectedRevision, formDigest, contentHash, company } = fields;
      const raw = await request('/submissions/' + submissionId + '/client', {
        expectedRevision, formDigest, contentHash, ...(company ? { company } : {}),
      }, true);
      const source = raw.source;
      if (!active() || raw.tenant_id !== tenant || raw.canManage !== true ||
          !isProjectHandoffClientId(raw.contactId) ||
          !['created', 'matched'].includes(raw.result) || source?.submissionId !== submissionId ||
          source.formVersion !== expectedFormVersion || source.revision !== expectedRevision ||
          source.formDigest !== formDigest || source.contentHash !== contentHash) throw invalid();
      return freeze({ contactId: raw.contactId, result: raw.result });
    },
    saveDraft: (form, expectedVersion) => request('/draft', { expectedVersion, form }), publish: (draftDigest, expectedVersion) => request('/publish', { expectedVersion, draftDigest }), pause: (enabled, expectedVersion) => request('/pause', { expectedVersion, enabled }) };
}

export function projectBookingPreview(form, prefix = 'pb-preview') {
  const fields = form.fields.filter(field => field.visible).map(field => {
    const id = prefix + '-' + field.id, common = `id="${esc(id)}" name="${esc(field.id)}"${field.required ? ' required' : ''}${field.help ? ` aria-describedby="${esc(id)}-help"` : ''}`;
    const options = field.options.map(option => `<option>${esc(option)}</option>`).join('');
    const control = field.type === 'textarea' ? `<textarea ${common} rows="3" placeholder="${esc(field.placeholder)}"></textarea>` : field.type === 'select' || field.type === 'multiselect' ? `<select ${common}${field.type === 'multiselect' ? ' multiple' : ''}>${field.type === 'select' ? '<option value="">Choose…</option>' : ''}${options}</select>` : field.type === 'checkbox' ? `<input ${common} type="checkbox">` : `<input ${common} type="${({ phone: 'tel', text: 'text', email: 'email', url: 'url', number: 'number', date: 'date', time: 'time' })[field.type] || 'text'}" placeholder="${esc(field.placeholder)}">`;
    return `<label class="pb-preview-field${field.type === 'checkbox' ? ' is-checkbox' : ''}" for="${esc(id)}"><span>${esc(field.label)}${field.required ? ' <span aria-hidden="true">*</span>' : ''}</span>${control}${field.help ? `<small id="${esc(id)}-help">${esc(field.help)}</small>` : ''}</label>`;
  }).join('');
  return `<div class="pb-preview"><p class="business-eyebrow">Form preview · nothing is submitted</p><h3>${esc(form.title)}</h3><p class="pb-copy">${esc(form.intro)}</p>${fields}<button type="button" class="business-button business-button-primary" disabled>${esc(form.submitLabel)}</button><details><summary>After submission</summary><p class="pb-copy">${esc(form.successMessage)}</p><p class="business-muted">A submitted project request is received for review. It does not reserve a date.</p></details></div>`;
}
const answerText = value => Array.isArray(value) ? value.join(', ') : value === true ? 'Yes' : value === false ? 'No' : value === undefined || value === '' ? 'Not provided' : String(value);
function summary(row, role) { return row.summary[role] ?? ''; }
function requestedDates(row) { const start = summary(row, 'dateStart'), end = summary(row, 'dateEnd'), time = summary(row, 'timeStart'), endTime = summary(row, 'timeEnd'); return [start ? 'Requested date: ' + start + (end && end !== start ? ' – ' + end : '') : 'Dates flexible / not provided', time ? 'Preferred time: ' + time + (endTime ? ' – ' + endTime : '') : ''].filter(Boolean).join(' · '); }

export function renderProjectBookingSettings(root, options) {
  loadProjectStyles(root);
  mounted.get(root)?.destroy();
  let disposed = false, client, legacyClient, value = null, working = null, reviewedVersion = null, dirty = false, busy = false, needsRead = false, conflict = false, failure = '', notice = '', sequence = 0, legacy = null;
  const detailViews = new Map(), openSubmissions = new Set(), stageRequests = new Map();
  let pageOffsets = [0], selectedReviewId = null, reviewEntry = null, ratesPanel = null, calendarPanel = null, calendarVersion = -1;
  const calendarReceipts = new Map();
  const active = () => !disposed && mounted.get(root) === controller && (options.isActive?.() ?? true);
  const controller = { active: () => active() && client.active(), refresh, destroy() { if (disposed) return; disposed = true; sequence++; disposeReview(); disposeSetup(); client?.destroy(); legacyClient?.destroy(); value = null; working = null; legacy = null; detailViews.clear(); stageRequests.clear(); openSubmissions.clear(); if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); } } };
  mounted.set(root, controller);
  root.innerHTML = '<section class="business-panel project-booking" data-project-booking aria-labelledby="project-booking-title"><header class="business-panel-heading"><div><p class="business-eyebrow">ChicagoShots / Project requests</p><h2 id="project-booking-title">Project bookings</h2></div><button type="button" class="business-button" data-pb-refresh>Refresh</button></header><p data-pb-status role="status"></p><p class="business-alert" data-pb-error role="alert" hidden></p><p data-pb-notice role="status"></p><div data-pb-submissions></div><details class="pb-customize" data-pb-customize><summary>Customize booking form</summary><div data-pb-editor></div></details><details class="pb-customize" data-pb-rates><summary>Rates &amp; deposit proposal</summary><div data-pb-rates-mount></div></details><details class="pb-customize" data-pb-calendar><summary>Calendar connection &amp; application setup</summary><div data-pb-calendar-mount></div></details><div data-pb-legacy hidden></div></section>';
  const panel = root.querySelector('[data-project-booking]'), status = root.querySelector('[data-pb-status]'), error = root.querySelector('[data-pb-error]'), notification = root.querySelector('[data-pb-notice]'), submissions = root.querySelector('[data-pb-submissions]'), editor = root.querySelector('[data-pb-editor]'), legacyRoot = root.querySelector('[data-pb-legacy]'), refreshButton = root.querySelector('[data-pb-refresh]');
  function clearPrivate() { disposeReview(); disposeSetup(); value = null; working = null; dirty = false; legacy = null; detailViews.clear(); stageRequests.clear(); openSubmissions.clear(); legacyClient?.destroy(); legacyRoot.replaceChildren(); legacyRoot.hidden = true; }
  function disposeSetup() { ratesPanel?.destroy(); calendarPanel?.destroy(); ratesPanel = calendarPanel = null; calendarReceipts.clear(); calendarVersion = -1; }
  function disposeReview() { const previous = reviewEntry; reviewEntry = null; previous?.intelligence?.destroy(); previous?.pricing?.destroy(); previous?.calendar?.destroy(); calendarReceipts.clear(); syncStageControls(); }
  const hasCalendarReceipt = row => { const receipt=calendarReceipts.get(row.id); return Boolean(receipt&&receipt.formDigest===row.formDigest); };
  function calendarStatus(next) { if (!active() || !client.active()) return; calendarReceipts.clear(); if (next && next.version >= calendarVersion) { calendarVersion=next.version; if (next.state==='ready'&&next.canManage&&!next.pending) for (const receipt of next.reservations) if (receipt.status==='confirmed'&&receipt.verifiedAt&&receipt.providerEventId&&receipt.reconciliation==='available') calendarReceipts.set(receipt.submissionId,receipt); } syncStageControls(); }
  function syncStageControls() { for (const row of value?.submissions || []) { const allowed=hasCalendarReceipt(row), option=submissions.querySelector(`[data-pb-stage="${row.id}"] option[value="booked"]`), help=submissions.querySelector(`[data-pb-calendar-help="${row.id}"]`); if(option)option.disabled=!allowed; if(help)help.textContent=allowed?'Verified calendar receipt available. Saving Booked rechecks the reservation.':'Review stages are internal records. Confirming a booking requires verified calendar availability.'; } }
  const denyPrivate = reason => { if (!active() || !client.active()) return; controller.destroy(); options.onDenied?.(reason); };
  function mountSetup(kind) { if (!active() || !client.active() || !value) return; const scope={...options,isActive:()=>active()&&client.active(),onDenied:denyPrivate}; if(kind==='rates'&&!ratesPanel) ratesPanel=renderProjectPricing(root.querySelector('[data-pb-rates-mount]'),{...scope,submissionId:undefined,onRateCardChanged:result=>{if(active()&&client.active())options.onRateCardChanged?.(result);}}); if(kind==='calendar'&&!calendarPanel) calendarPanel=renderProjectCalendar(root.querySelector('[data-pb-calendar-mount]'),{...scope,submissionId:undefined,onStatusChanged:calendarStatus,onReservationChanged:undefined}); }
  function mountReview(id) {
    if (!active() || !client.active() || selectedReviewId !== id || !openSubmissions.has(id)) return;
    const row = value?.submissions.find(item => item.id === id), slot = submissions.querySelector(`[data-pb-review-mount="${id}"]`);
    if (!row || !slot || !detailViews.get(id)?.value) return;
    const sourceKey = [id,row.revision,row.formVersion,row.formDigest,value.canManage].join('|');
    if (reviewEntry?.sourceKey === sourceKey) { if (slot !== reviewEntry.root) slot.replaceWith(reviewEntry.root); return; }
    disposeReview();
    const entry = { id, sourceKey, root: slot, intelligence: null, pricing: null, calendar: null }; reviewEntry = entry;
    const current = () => active() && client.active() && reviewEntry === entry && selectedReviewId === id && openSubmissions.has(id) && Boolean(value?.submissions.some(item => item.id === id));
    const denied = reason => { if (!current()) return; controller.destroy(); options.onDenied?.(reason); };
    const scopedOptions = { ...options, submissionId: id, isActive: current, onDenied: denied };
    entry.intelligence = renderProjectIntelligence(slot.querySelector('[data-pb-intelligence]'), { ...scopedOptions, onUseFollowUps: undefined,
      onAnalysisChanged: result => { if (current() && result.submissionId === id) options.onAnalysisChanged?.(result); },
      onOpenSetup: options.onOpenAiSettings ? () => { if (current()) options.onOpenAiSettings(); } : undefined });
    entry.pricing = renderProjectPricing(slot.querySelector('[data-pb-pricing]'), { ...scopedOptions,
      onRateCardChanged: result => { if (current()) options.onRateCardChanged?.(result); },
      onQuoteChanged: result => { if (current() && result.submissionId === id) options.onQuoteChanged?.(result); } });
    entry.calendar = renderProjectCalendar(slot.querySelector('[data-pb-calendar-detail]'), { ...scopedOptions,
      onStatusChanged: next => { if(current())calendarStatus(next); },
      onReservationChanged: result => { if(current()&&result.submissionId===id)options.onReservationChanged?.(result); } });
  }
  function sync() {
    panel.setAttribute('aria-busy', String(busy)); refreshButton.disabled = busy; error.hidden = !failure; error.textContent = failure; notification.textContent = notice;
    const fieldset = editor.querySelector('fieldset'); if (fieldset) fieldset.disabled = busy || needsRead;
    status.textContent = needsRead ? 'Saved project settings are unverified. Refresh before making changes; your draft is kept.' : !value ? busy ? 'Loading the project form and saved submissions…' : 'Project booking status is unavailable.' : `${value.published.enabled ? 'Accepting project requests' : 'Project form paused'} · Published version ${value.published.version}${dirty ? ' · Unsaved edits' : value.draft ? ' · Draft saved, not published' : ''}`;
    editor.querySelectorAll('[data-pb-action]').forEach(button => { const kind = button.dataset.pbAction; button.disabled = busy || needsRead || conflict || !value?.canManage || kind === 'publish' && (dirty || !value?.draft); });
  }
  function paintSubmissions() {
    if (!value || !openSubmissions.has(selectedReviewId) || !value.submissions.some(row => row.id === selectedReviewId)) { disposeReview(); selectedReviewId = null; }
    if (!value) { submissions.innerHTML = '<p class="business-muted">Refresh to verify the current project requests.</p>'; return; }
    submissions.innerHTML = value.submissions.length ? `<p class="business-muted">Showing ${value.counts.offset + 1}–${value.counts.offset + value.submissions.length} of ${value.counts.totalSubmissions} saved project requests. Dates are client preferences until you confirm the project.</p><div class="pb-requests">${value.submissions.map(row => `<article><div><h3>${esc(summary(row, 'name') || summary(row, 'projectType') || 'Project request')}</h3><p>${esc(requestedDates(row))}</p><small>Received ${esc(new Date(row.createdAt).toLocaleString())} · Form version ${row.formVersion} · ${row.answerCount} answers</small><p>Internal stage: <strong>${esc(STAGES[row.stage])}</strong></p>${value.canManage ? stageMarkup(row) : ''}</div><details data-pb-submission="${row.id}"${openSubmissions.has(row.id) ? ' open' : ''}><summary>Full project details</summary><div data-pb-detail="${row.id}">${detailMarkup(row.id)}</div></details></article>`).join('')}</div><div class="pb-actions">${value.counts.offset > 0 ? `<button type="button" class="business-button" data-pb-previous ${busy ? 'disabled' : ''}>Newer project requests</button>` : ''}${value.counts.nextOffset !== null ? `<button type="button" class="business-button" data-pb-more ${busy ? 'disabled' : ''}>Older project requests</button>` : ''}</div>` : '<p class="business-muted">No saved project requests yet. The published form collects project details, dates, locations and your own questions.</p>';
    submissions.querySelector('[data-pb-more]')?.addEventListener('click', () => void more(value.counts.nextOffset));
    submissions.querySelector('[data-pb-previous]')?.addEventListener('click', () => { const index = pageOffsets.indexOf(value.counts.offset); void more(pageOffsets[Math.max(0,index - 1)] || 0); });
    submissions.querySelectorAll('[data-pb-save-stage]').forEach(button => button.addEventListener('click', () => void saveStage(button.dataset.pbSaveStage)));
    submissions.querySelectorAll('[data-pb-stage-current]').forEach(button => button.addEventListener('click', () => { const entry = stageRequests.get(button.dataset.pbStageCurrent); if (entry?.reviewed && !busy) { stageRequests.delete(button.dataset.pbStageCurrent); paintSubmissions(); } }));
    submissions.querySelectorAll('[data-pb-submission]').forEach(node => node.addEventListener('toggle', () => { if (!active()) return; const id = node.dataset.pbSubmission; if (node.open) { openSubmissions.add(id); if (selectedReviewId !== id) { disposeReview(); selectedReviewId = id; } if (!detailViews.has(id)) void loadDetail(id); else mountReview(id); } else { openSubmissions.delete(id); if (selectedReviewId === id) { disposeReview(); selectedReviewId = null; } } }));
    submissions.querySelectorAll('[data-pb-retry-detail]').forEach(button => button.addEventListener('click', () => void loadDetail(button.dataset.pbRetryDetail)));
    if (selectedReviewId) mountReview(selectedReviewId);
  }
  function detailMarkup(id) { const detail = detailViews.get(id); return detail?.value ? `<dl>${detail.value.formSnapshot.fields.filter(field => field.visible || Object.hasOwn(detail.value.answers, field.id)).map(field => `<div><dt>${esc(field.label)}</dt><dd class="pb-copy">${esc(answerText(detail.value.answers[field.id]))}</dd></div>`).join('')}</dl><div class="project-review-panels" data-pb-review-mount="${id}"><div data-pb-intelligence></div><div data-pb-pricing></div><div class="project-review-calendar" data-pb-calendar-detail></div></div>` : detail?.error ? `<p role="alert">${esc(detail.error)}</p><button type="button" class="business-button" data-pb-retry-detail="${id}">Try again</button>` : '<p class="business-muted">Open to retrieve the original submitted questions and full answers.</p>'; }
  function stageMarkup(row) { const pending = stageRequests.get(row.id); return `<div class="pb-actions"><label>Update internal stage<select data-pb-stage="${row.id}" ${busy || pending ? 'disabled' : ''}>${Object.entries(STAGES).map(([stage,label]) => `<option value="${stage}"${stage === 'booked' && !hasCalendarReceipt(row) ? ' disabled' : ''}${(pending?.fields.stage || row.stage) === stage ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label><button type="button" class="business-button" data-pb-save-stage="${row.id}" ${busy ? 'disabled' : ''}>${pending ? 'Retry original status update' : 'Save status'}</button>${pending?.reviewed ? `<button type="button" class="business-button" data-pb-stage-current="${row.id}">Use current saved stage</button>` : ''}</div><small data-pb-calendar-help="${row.id}">${hasCalendarReceipt(row)?'Verified calendar receipt available. Saving Booked rechecks the reservation.':'Review stages are internal records. Confirming a booking requires verified calendar availability.'}</small>`; }
  async function saveStage(id) {
    if (!active() || busy || needsRead || !value?.canManage) return; const row = value.submissions.find(item => item.id === id); if (!row) return;
    let entry = stageRequests.get(id);
    if (!entry) { const stage = submissions.querySelector(`[data-pb-stage="${id}"]`)?.value; if (!Object.hasOwn(STAGES,stage)) return; if (stage === 'booked' && !hasCalendarReceipt(row)) { failure = 'Confirming a booking requires verified calendar availability.'; sync(); return; } const bytes = crypto.getRandomValues(new Uint8Array(32)); entry = { fields: { expectedVersion: row.revision, requestId: btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=',''), stage }, reviewed: false }; stageRequests.set(id,entry); }
    const generation = ++sequence, before = JSON.stringify([value.published,value.draft]), offset = value.counts.offset; busy = true; failure = ''; notice = ''; sync();
    try { let result = await client.stage(id,entry.fields); if (!active() || generation !== sequence) return; if (offset > 0) { result = await client.more(offset); if (!active() || generation !== sequence) return; if (result.counts.offset !== offset) throw invalid(); } value = result; stageRequests.delete(id); detailViews.delete(id); notice = 'Internal status update checked. The current saved stage is shown.'; if (!dirty || before === JSON.stringify([result.published,result.draft])) reviewedVersion = result.version; else conflict = true; }
    catch (error) { if (active() && generation === sequence) { failure = error.message; if ([401,403].includes(error.status)) { clearPrivate(); } } }
    finally { if (active() && generation === sequence) { busy = false; paint(); } }
  }
  async function loadDetail(id) {
    if (!active() || detailViews.get(id)?.loading) return; const row = value?.submissions.find(item => item.id === id); if (!row) return;
    const entry = { loading: true, value: null, error: '' }; detailViews.set(id, entry); const slot = submissions.querySelector(`[data-pb-detail="${id}"]`); if (slot) slot.textContent = 'Loading original project details…';
    try { const result = await client.detail(id); if (!active() || detailViews.get(id) !== entry) return; if (result.submission.formVersion !== row.formVersion || result.submission.formDigest !== row.formDigest || result.submission.formSnapshot.formId !== value.published.formId) throw invalid(); entry.value = result.submission; }
    catch (error) { if (active() && detailViews.get(id) === entry) { entry.error = error.message; if ([401,403].includes(error.status)) { clearPrivate(); failure = error.message; paint(); } } }
    finally { if (active() && detailViews.get(id) === entry) { entry.loading = false; paintSubmissions(); } }
  }
  function keepWorking() { if (!working && value) { working = copy(projectBookingDefinition(value.draft || value.published)); reviewedVersion = value.version; } }
  function readEditor() {
    const form = editor.querySelector('[data-pb-form]'); if (!form || !working) return;
    const data = new FormData(form);
    working = { title: String(data.get('title') || ''), intro: String(data.get('intro') || ''), submitLabel: String(data.get('submitLabel') || ''), successMessage: String(data.get('successMessage') || ''), fields: working.fields.map(field => {
      const type = String(data.get('type-' + field.id) || field.type), visible = data.has('visible-' + field.id), role = String(data.get('role-' + field.id) || '');
      return { id: field.id, type, label: String(data.get('label-' + field.id) || ''), help: String(data.get('help-' + field.id) || ''), placeholder: String(data.get('placeholder-' + field.id) || ''), required: visible && data.has('required-' + field.id), visible,
        options: ['select','multiselect'].includes(type) ? String(data.get('options-' + field.id) || '').split(/\r?\n/u).map(item => item.trim()).filter(Boolean) : [], ...(role && ROLES[role]?.[1].includes(type) ? { role } : {}) };
    }) };
  }
  function preview() { const target = editor.querySelector('[data-pb-preview]'); if (target && working) target.innerHTML = projectBookingPreview(working); sync(); }
  function paintEditor() {
    if (!value) { if (!working) editor.replaceChildren(); return; }
    if (!value.canManage) { editor.innerHTML = '<p class="business-muted">Current workspace owner or administrator access is required to edit or publish this form.</p>'; return; }
    keepWorking();
    const opened = new Set([...editor.querySelectorAll('[data-pb-field][open]')].map(node => node.dataset.pbField));
    const focused = editor.contains(root.ownerDocument?.activeElement) ? root.ownerDocument.activeElement.name : null;
    const caret = focused ? [root.ownerDocument.activeElement.selectionStart, root.ownerDocument.activeElement.selectionEnd] : null;
    const fields = working.fields.map((field, index) => `<details class="pb-field" data-pb-field="${field.id}"${opened.has(field.id) ? ' open' : ''}><summary>${esc(field.label || 'Untitled field')} <small>${esc(TYPES[field.type])}${field.visible ? field.required ? ' · required' : '' : ' · hidden'}</small></summary><div class="pb-field-actions"><button type="button" data-pb-move="${field.id}" data-direction="-1" ${index === 0 ? 'disabled' : ''} aria-label="Move ${esc(field.label)} up">Move up</button><button type="button" data-pb-move="${field.id}" data-direction="1" ${index === working.fields.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(field.label)} down">Move down</button><button type="button" data-pb-remove="${field.id}" >Remove field</button></div><div class="pb-grid"><label>Label<input name="label-${field.id}" maxlength="180" value="${esc(field.label)}" required></label><label>Answer type<select name="type-${field.id}" data-pb-type>${Object.entries(TYPES).map(([type,label]) => `<option value="${type}"${field.type === type ? ' selected' : ''}>${label}</option>`).join('')}</select></label><label>Help text<textarea name="help-${field.id}" maxlength="1000" rows="2">${esc(field.help)}</textarea></label><label>Placeholder<input name="placeholder-${field.id}" maxlength="300" value="${esc(field.placeholder)}"></label></div><div class="pb-checks"><label><input type="checkbox" name="visible-${field.id}" data-pb-visible ${field.visible ? 'checked' : ''}>Show on the booking form</label><label><input type="checkbox" name="required-${field.id}" ${field.required ? 'checked' : ''}${field.visible ? '' : ' disabled'}>Required answer</label></div>${['select','multiselect'].includes(field.type) ? `<label>Choices · one per line<textarea name="options-${field.id}" rows="4">${esc(field.options.join('\n'))}</textarea></label>` : ''}<label>Use this answer in the project summary<select name="role-${field.id}"><option value="">Custom question</option>${Object.entries(ROLES).filter(([,entry]) => entry[1].includes(field.type)).map(([role,entry]) => `<option value="${role}"${field.role === role ? ' selected' : ''}>${esc(entry[0])}</option>`).join('')}</select></label></details>`).join('');
    editor.innerHTML = `${conflict ? `<div class="business-alert"><p>Your edits are kept. Review the current saved form before applying them to its latest revision.</p><details><summary>Latest saved form</summary>${projectBookingPreview(value.draft || value.published, 'pb-latest')}</details><div class="pb-actions"><button type="button" data-pb-saved ${busy || needsRead ? 'disabled' : ''}>Use saved form</button><button type="button" data-pb-keep ${busy || needsRead ? 'disabled' : ''}>Keep my edits after review</button></div></div>` : ''}<div class="pb-builder"><form data-pb-form><fieldset ${busy || needsRead ? 'disabled' : ''}><legend>Form content & questions</legend><div class="pb-grid"><label>Form title<input name="title" maxlength="160" value="${esc(working.title)}" required></label><label>Button label<input name="submitLabel" maxlength="80" value="${esc(working.submitLabel)}" required></label></div><label>Introduction / project brief<textarea name="intro" maxlength="4000" rows="4">${esc(working.intro)}</textarea></label><label>Message after a saved submission<textarea name="successMessage" maxlength="1000" rows="3">${esc(working.successMessage)}</textarea></label><div class="pb-fields">${fields}</div><button type="button" class="business-button" data-pb-add ${working.fields.length >= 40 ? 'disabled' : ''}>Add a question</button></fieldset></form><aside data-pb-preview aria-label="Project form preview">${projectBookingPreview(working)}</aside></div><div class="pb-actions"><button type="button" class="business-button" data-pb-action="save">Save draft</button><button type="button" class="business-button business-button-primary" data-pb-action="publish">Publish saved draft</button><button type="button" class="business-button" data-pb-action="pause">${value.published.enabled ? 'Pause project form' : 'Resume project form'}</button></div><p class="business-muted">Saving keeps a private draft. Publish applies that saved draft to the website. Earlier submissions keep the exact questions and answers originally submitted.</p>`;
    const form = editor.querySelector('[data-pb-form]');
    form?.addEventListener('submit', event => event.preventDefault());
    form?.addEventListener('input', () => { readEditor(); dirty = true; preview(); });
    form?.addEventListener('change', event => { readEditor(); dirty = true; if (event.target.matches('[data-pb-type],[data-pb-visible]')) paintEditor(); else preview(); });
    editor.querySelector('[data-pb-add]')?.addEventListener('click', () => { readEditor(); if (working.fields.length >= 40) return; working.fields.push({ id: 'field_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16), type: 'text', label: 'New question', help: '', placeholder: '', required: false, visible: true, options: [] }); dirty = true; paintEditor(); });
    editor.querySelectorAll('[data-pb-move]').forEach(button => button.addEventListener('click', () => { readEditor(); const from = working.fields.findIndex(field => field.id === button.dataset.pbMove), to = from + Number(button.dataset.direction); if (from < 0 || to < 0 || to >= working.fields.length) return; [working.fields[from],working.fields[to]] = [working.fields[to],working.fields[from]]; dirty = true; paintEditor(); }));
    editor.querySelectorAll('[data-pb-remove]').forEach(button => button.addEventListener('click', () => { readEditor(); working.fields = working.fields.filter(field => field.id !== button.dataset.pbRemove); dirty = true; paintEditor(); }));
    editor.querySelector('[data-pb-saved]')?.addEventListener('click', () => { if (busy || needsRead) return; working = null; dirty = false; conflict = false; keepWorking(); paintEditor(); sync(); });
    editor.querySelector('[data-pb-keep]')?.addEventListener('click', () => { if (busy || needsRead) return; reviewedVersion = value.version; conflict = false; dirty = true; paintEditor(); sync(); });
    editor.querySelector('[data-pb-action="save"]')?.addEventListener('click', () => { readEditor(); let form; try { form = projectBookingDefinition(working); } catch { failure = 'Check each label, field type and choice. Summary uses must be unique; hidden fields cannot be required.'; sync(); return; } void action(() => client.saveDraft(form, reviewedVersion), 'Draft saved. Publish it when the preview is ready.', 'save'); });
    editor.querySelector('[data-pb-action="publish"]')?.addEventListener('click', () => { if (dirty || !value.draft) return; void action(() => client.publish(value.draft.digest, value.version), 'Project form published.', 'publish'); });
    editor.querySelector('[data-pb-action="pause"]')?.addEventListener('click', () => void action(() => client.pause(!value.published.enabled, value.version), value.published.enabled ? 'Project form paused. Saved submissions are retained.' : 'Project form is accepting requests.', 'pause'));
    sync();
    if (focused && !busy) { const field = [...editor.querySelectorAll('[name]')].find(node => node.name === focused); field?.focus({ preventScroll: true }); try { if (caret?.[0] !== null) field?.setSelectionRange(...caret); } catch {} }
  }
  function paint() { if (!active() || !client.active()) { controller.destroy(); return; } sync(); paintSubmissions(); paintEditor(); }
  async function refresh() {
    if (!active() || busy) return; const generation = ++sequence; busy = true; failure = ''; sync();
    try { const result = await client.load(); if (!active() || generation !== sequence) return; value = result; pageOffsets = [0]; needsRead = false; stageRequests.forEach(entry => entry.reviewed = true); if (!result.canManage) { working = null; dirty = false; conflict = false; } else if (dirty) conflict = result.version !== reviewedVersion; else { working = null; keepWorking(); } }
    catch (error) { if (active() && generation === sequence) { failure = error.message; needsRead = true; if ([401,403].includes(error.status)) { clearPrivate(); } } }
    finally { if (active() && generation === sequence) { busy = false; paint(); } }
  }
  async function action(run, message, kind) {
    if (!active() || !value?.canManage || busy || needsRead || conflict) return; const generation = ++sequence; busy = true; failure = ''; notice = ''; sync();
    try { const result = await run(); if (!active() || generation !== sequence) return; value = result; notice = message; reviewedVersion = result.version; if (kind === 'save' || kind === 'publish') { working = null; dirty = false; } keepWorking(); }
    catch (error) { if (active() && generation === sequence) { failure = error.message; if (error.status !== 400) { needsRead = true; conflict = true; } if ([401,403].includes(error.status)) { clearPrivate(); } } }
    finally { if (active() && generation === sequence) { busy = false; paint(); } }
  }
  async function more(offset) {
    if (!active() || busy || !integer(offset,1000)) return; disposeReview(); selectedReviewId = null; openSubmissions.clear(); const generation = ++sequence; busy = true; sync();
    try { const result = await client.more(offset); if (!active() || generation !== sequence) return; if (result.counts.offset !== offset) throw invalid(); value = result; if (!pageOffsets.includes(offset)) pageOffsets.push(offset); if (dirty) conflict = result.version !== reviewedVersion; else { working = null; keepWorking(); } }
    catch (error) { if (active() && generation === sequence) { failure = error.message; if ([401,403].includes(error.status)) { clearPrivate(); } } }
    finally { if (active() && generation === sequence) { busy = false; paint(); } }
  }
  function paintLegacy() {
    if (!active() || !legacy?.bookings.length) return;
    const open = legacyRoot.querySelector('details')?.open;
    legacyRoot.hidden = false;
    legacyRoot.innerHTML = `<details class="pb-legacy"${open ? ' open' : ''}><summary>Earlier consultation requests · ${legacy.bookings.length} loaded of ${legacy.counts.totalBookings}</summary><p class="business-muted">Historical requests are retained separately. The current project form does not create consultation slots.</p>${legacy.bookings.map(row => `<article><strong>${esc(row.name)}</strong><p>${esc(new Date(row.start).toLocaleString(undefined, { timeZone: row.timezone }))} · ${esc(row.timezone)}</p><p>${row.status === 'confirmed' && row.providerEventId ? 'Calendar receipt recorded.' : 'Historical request · confirmation not established.'}</p><details><summary>Original details</summary><p class="pb-copy">${esc(row.projectType)}${row.message ? '\n' + esc(row.message) : ''}</p><p>${esc(row.email)}${row.phone ? ' · ' + esc(row.phone) : ''}</p></details></article>`).join('')}${legacy.counts.nextOffset !== null ? '<button type="button" class="business-button" data-pb-legacy-more>Load older history</button>' : ''}</details>`;
    legacyRoot.querySelector('[data-pb-legacy-more]')?.addEventListener('click', async event => { const button = event.currentTarget; button.disabled = true; try { const result = await legacyClient.more(legacy.counts.nextOffset); if (!active() || !legacyClient.active()) return; if (result.version !== legacy.version) throw invalid(); const ids = new Set(legacy.bookings.map(row => row.id)); legacy = { ...result, bookings: [...legacy.bookings, ...result.bookings.filter(row => !ids.has(row.id))] }; paintLegacy(); } catch { if (active()) { button.disabled = false; button.textContent = 'History changed or unavailable. Reopen this workspace to check.'; } } });
  }
  client = createProjectBookingClient({ ...options, isActive: active, onInvalidate: () => { controller.destroy(); options.onInvalidate?.(); } });
  legacyClient = createQuickBookingClient({ ...options, isActive: active, onInvalidate: () => controller.destroy() });
  void legacyClient.load().then(result => { if (active() && legacyClient.active()) { legacy = result; paintLegacy(); } }).catch(() => {});
  root.querySelector('[data-pb-rates]').addEventListener('toggle',event=>{if(event.currentTarget.open)mountSetup('rates');});
  root.querySelector('[data-pb-calendar]').addEventListener('toggle',event=>{if(event.currentTarget.open)mountSetup('calendar');});
  refreshButton.addEventListener('click', () => void refresh()); void refresh(); return controller;
}
