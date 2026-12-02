/* Scoped workflow metadata and explicit internal actions. Never stores grants,
 * visitor details, recovery bodies or local enable flags in browser storage. */
const BASE = '/api/workforce/workflows/intake-review';
const OPAQUE = /^[A-Za-z0-9_-]{43}$/u, ID = /^[a-z][a-z0-9_]{1,39}$/u, HASH = /^[a-f0-9]{64}$/u;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const invalid = () => { throw Object.assign(new Error('Workflow data could not be verified. Refresh before continuing.'), { code: 'workflow_invalid' }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : invalid();
const string = (value, limit = 500) => typeof value === 'string' && value.length <= limit ? value : invalid();
const match = (value, pattern) => pattern.test(string(value, 200)) ? value : invalid();
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min ? value : invalid();
const bool = value => typeof value === 'boolean' ? value : invalid();
const array = (value, max) => Array.isArray(value) && value.length <= max ? value : invalid();
const stamp = value => value === null ? null : typeof value === 'string' && value.length <= 100 && Number.isFinite(Date.parse(value)) ? value : invalid();
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
function counts(raw) { object(raw); return { received: raw.received === null ? null : integer(raw.received), tasksCreated: integer(raw.tasksCreated), pendingReviews: integer(raw.pendingReviews), outcomes: integer(raw.outcomes) }; }
function enableFields(raw) { object(raw); return { workflowId: match(raw.workflowId, ID), expectedDefinitionVersion: integer(raw.expectedDefinitionVersion), expectedDefinitionDigest: match(raw.expectedDefinitionDigest, HASH), formId: match(raw.formId, OPAQUE), requestId: match(raw.requestId, OPAQUE), expectedRevision: integer(raw.expectedRevision) }; }
export function newWorkflowRequestId() { const bytes = new Uint8Array(32); globalThis.crypto.getRandomValues(bytes); return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, ''); }
export function parseIntakeWorkflowMetadata(raw, tenantId) {
  object(raw); if (raw.ok !== true || raw.tenant_id !== tenantId || raw.schemaVersion !== 1 || raw.externalSend !== false) invalid();
  const canManage = bool(raw.canManage), forms = array(raw.forms, 1).map(form => ({ formId: match(object(form).formId, OPAQUE), enabled: bool(form.enabled) })), seen = new Set();
  const workflows = array(raw.workflows, 256).map(row => {
    object(row); const workflowId = match(row.workflowId, ID); if (seen.has(workflowId) || row.recipe !== 'hosted_intake_followup_v1' || !['off', 'enabled', 'paused', 'attention', 'preparing'].includes(row.state)) invalid(); seen.add(workflowId);
    const value = { workflowId, name: string(row.name, 240), recipe: row.recipe, definitionVersion: integer(row.definitionVersion), definitionDigest: match(row.definitionDigest, HASH), supported: bool(row.supported), state: row.state, revision: integer(row.revision), activationId: row.activationId === null ? null : match(row.activationId, OPAQUE), canEnable: bool(row.canEnable), counters: counts(row.counters), lastRunAt: stamp(row.lastRunAt), reason: row.reason === undefined ? '' : string(row.reason, 1000) };
    if ((value.activationId === null) !== (value.revision === 0) || value.state === 'off' && value.activationId !== null || ['enabled', 'paused', 'preparing'].includes(value.state) && value.activationId === null) invalid();
    if (value.state === 'enabled' && (!value.supported || !value.definitionVersion || value.canEnable) || value.state === 'preparing' && (!value.supported || value.canEnable)) invalid();
    if (value.canEnable && (!canManage || !value.supported || !['off', 'paused'].includes(value.state) || !forms.some(form => form.enabled))) invalid();
    if (row.recovery !== undefined) { if (row.state !== 'preparing' || object(row.recovery).type !== 'finish_enabling') invalid(); const enable = enableFields(row.recovery.enable); if (enable.workflowId !== workflowId || !forms.some(form => form.formId === enable.formId) || enable.expectedDefinitionDigest !== value.definitionDigest) invalid(); value.recovery = { type: 'finish_enabling', enable }; }
    return value;
  });
  const runIds = new Set(), runs = array(raw.runs, 500).map(row => {
    object(row); if (!['pending_review', 'approved', 'rejected'].includes(row.state)) invalid();
    const value = { activationId: match(row.activationId, OPAQUE), workflowId: match(row.workflowId, ID), taskId: match(row.taskId, UUID), taskActionId: match(row.taskActionId, UUID), reviewActionId: match(row.reviewActionId, UUID), receiptId: match(row.receiptId, UUID), state: row.state, createdAt: stamp(row.createdAt), outcomeReceiptId: row.outcomeReceiptId === undefined || row.outcomeReceiptId === null ? null : match(row.outcomeReceiptId, UUID) };
    if (!value.createdAt || runIds.has(value.reviewActionId)) invalid(); runIds.add(value.reviewActionId); return value;
  });
  if (!canManage && (forms.length || workflows.length || runs.length || raw.recipeDefinition !== undefined)) invalid();
  return freeze({ canManage, forms, workflows, runs, counters: counts(raw.counters) });
}
export function createIntakeWorkflowClient({ tenantId, getTenant, getToken = () => '', getSessionId = () => '', getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, isActive = () => true, onInvalidate = () => {}, onAuthorizationError = () => {} }) {
  if (typeof tenantId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(tenantId)) invalid();
  const identity = getIdentity || (() => JSON.stringify([getToken(), getSessionId()])), captured = identity(), requests = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  const changed = () => Object.assign(new Error('The workspace or sign-in changed. Reopen workflows.'), { name: 'AbortError', code: 'workflow_scope_changed' });
  const check = () => { if (!active()) destroy(); };
  function destroy() { if (disposed) return; disposed = true; requests.forEach(controller => controller.abort()); requests.clear(); for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.removeEventListener(name, destroy); eventTarget?.removeEventListener('storage', check); onInvalidate(); }
  for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.addEventListener(name, destroy); eventTarget?.addEventListener('storage', check);
  async function request(path, method = 'GET', body) {
    if (!active()) { destroy(); throw changed(); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000), token = getToken(), session = getSessionId(), encoded = body === undefined ? undefined : JSON.stringify(body); requests.add(controller);
    let response, reader;
    try {
      response = await fetcher(path, { method, signal: controller.signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { 'x-phantomforce-business': tenantId, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { 'x-phantomforce-session': session } : {}), ...(encoded !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(encoded !== undefined ? { body: encoded } : {}) });
      if (!active()) { destroy(); throw changed(); }
      if ([401, 403].includes(response.status)) {
        destroy(); onAuthorizationError(response.status);
        throw Object.assign(new Error(response.status === 401 ? 'Sign in to view this workspace’s workflows.' : 'Current workspace manager access is required.'), { status: response.status });
      }
      let size = 0; const chunks = []; reader = response.body?.getReader?.();
      if (reader) { for (;;) { const part = await reader.read(); if (!active()) { destroy(); throw changed(); } if (part.done) break; size += part.value.byteLength; if (size > 1024 * 1024) { await reader.cancel(); invalid(); } chunks.push(part.value); } }
      else { const bytes = new TextEncoder().encode(await response.text()); if (bytes.length > 1024 * 1024) invalid(); chunks.push(bytes); size = bytes.length; }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { invalid(); }
      if (!active()) { destroy(); throw changed(); }
      if (!response.ok || value?.ok !== true) {
        const message = response.status === 401 ? 'Sign in to view this workspace’s workflows.' : response.status === 403 ? 'Current workspace manager access is required.' : response.status === 409 ? 'This workflow changed. Refresh its saved status before continuing.' : 'Workflow activity could not be verified. Refresh to try again.';
        throw Object.assign(new Error(message), { status: response.status });
      }
      if (value.tenant_id !== tenantId) invalid(); return value;
    } finally { reader?.releaseLock(); clearTimeout(timer); requests.delete(controller); }
  }
  async function metadata(path = BASE, body) { return parseIntakeWorkflowMetadata(await request(path, body === undefined ? 'GET' : 'POST', body), tenantId); }
  async function idempotent(path, body) { for (let tries = 0; ; tries++) { try { return await metadata(path, body); } catch (error) { if (tries || !active() || error.name !== 'TypeError' && ![502, 503].includes(error.status)) throw error; } } }
  return { active, destroy, status: () => metadata(),
    enable: raw => idempotent(BASE + '/enable', enableFields(raw)),
    pause: raw => idempotent(BASE + '/pause', { activationId: match(raw.activationId, OPAQUE), expectedRevision: integer(raw.expectedRevision, 1), requestId: match(raw.requestId, OPAQUE) }),
    run: raw => metadata(BASE + '/run', { activationId: match(raw.activationId, OPAQUE), expectedRevision: integer(raw.expectedRevision, 1) }),
    async source(raw) { const actionId = match(raw.actionId, UUID), result = await request('/api/workforce/actions/' + actionId + '/source'), source = object(result.source), row = object(source.submission);
      if (result.actionId !== actionId || result.externalSend !== false || !['question', 'review', 'concern'].includes(row.kind) || row.verification !== 'visitor_submitted' || row.publicationStatus !== 'private' || row.quoteConsent !== false) invalid();
      return freeze({ actionId, formId: match(source.formId, OPAQUE), submission: { id: match(row.id, UUID), kind: row.kind, name: string(row.name, 120), email: row.email === null ? '' : string(row.email, 254), message: string(row.message, 2000), createdAt: stamp(row.createdAt) } }); },
    async decide(raw) { if (!['approve', 'reject'].includes(raw.decision)) invalid(); const actionId = match(raw.actionId, UUID), result = await request('/api/workforce/actions/' + actionId + '/decision', 'POST', { decision: raw.decision }); if (result.action?.id !== actionId || result.action.type !== 'intake.review') invalid(); return result; },
  };
}
