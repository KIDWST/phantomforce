/* The work graph is the execution authority. Local agent tiles are not proof
 * that anything is running or complete. Private projections stay in memory. */
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const TENANT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const STATES = ['awaiting_approval', 'executing', 'verified_complete', 'blocked', 'failed', 'rejected'];
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const listeners = new Set();
let signal = null;
let taskSignal = null;
const invalid = () => { throw Object.assign(new Error('Work queue data could not be verified. Refresh before continuing.'), { code: 'workforce_invalid' }); };
const object = v => v && typeof v === 'object' && !Array.isArray(v) ? v : invalid();
const text = (v, max = 1200) => typeof v === 'string' && v.length <= max ? v : invalid();
const id = v => UUID.test(text(v, 100)) ? v : invalid();
const bool = v => typeof v === 'boolean' ? v : invalid();
const integer = v => Number.isSafeInteger(v) && v >= 0 ? v : invalid();
const date = v => typeof v === 'string' && v.length <= 60 && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(v) && Number.isFinite(Date.parse(v)) ? v : invalid();
const nullable = (v, parser) => v === null ? null : parser(v);
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
function json(value, depth = 0) {
  if (depth > 12) invalid();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : invalid();
  if (typeof value === 'string') return text(value, 32000);
  if (Array.isArray(value)) { if (value.length > 500) invalid(); return value.map(v => json(v, depth + 1)); }
  object(value); const entries = Object.entries(value); if (entries.length > 100) invalid();
  return Object.fromEntries(entries.map(([k, v]) => [text(k, 120), json(v, depth + 1)]));
}
function parseReceipt(raw, actionId) {
  object(raw); if (raw.actionId !== actionId || !['verified_complete', 'blocked', 'failed'].includes(raw.outcome)) invalid();
  const receipt = { id: id(raw.id), actionId, outcome: raw.outcome, summary: text(raw.summary, 8000), artifactType: nullable(raw.artifactType, v => text(v, 100)), artifactId: nullable(raw.artifactId, v => text(v, 200)), verifiedAt: nullable(raw.verifiedAt, date), blockedReason: nullable(raw.blockedReason, v => text(v, 8000)), remediation: nullable(raw.remediation, v => text(v, 8000)), createdAt: date(raw.createdAt) };
  if (receipt.outcome === 'verified_complete' && !receipt.verifiedAt) invalid();
  return receipt;
}
export function parseWorkforceAction(raw, tenantId) {
  object(raw); if (raw.tenantId !== tenantId || !STATES.includes(raw.status)) invalid();
  const actionId = id(raw.id), policy = object(raw.policy), approval = object(raw.approval);
  if (!['internal', 'external'].includes(policy.surface) || !['not_required', 'pending', 'approved', 'rejected'].includes(approval.status)) invalid();
  const receipt = raw.receipt === null ? null : parseReceipt(raw.receipt, actionId);
  if (raw.status === 'verified_complete' && receipt?.outcome !== 'verified_complete') invalid();
  if (raw.status === 'awaiting_approval' && (approval.status !== 'pending' || approval.required !== true || policy.requiresApproval !== true)) invalid();
  return freeze({ id: actionId, tenantId, type: text(raw.type, 100), status: raw.status, payload: json(object(raw.payload)), rationale: text(raw.rationale, 8000), policy: { surface: policy.surface, reversible: bool(policy.reversible), requiresApproval: bool(policy.requiresApproval) }, approval: { required: bool(approval.required), status: approval.status }, receipt, createdAt: date(raw.createdAt), updatedAt: date(raw.updatedAt) });
}
export function parseWorkforceHeartbeat(raw, tenantId) {
  object(raw); if (raw.ok !== true || raw.tenant_id !== tenantId) invalid();
  const h = object(raw.heartbeat); if (h.tenantId !== tenantId || h.storage !== 'tenant_work_graph' || !HASH.test(h.checksum)) invalid();
  const seen = new Set(), parsed = {};
  for (const [key, allowed] of [['needsYou', ['awaiting_approval']], ['inMotion', ['executing']], ['verified', ['verified_complete']], ['blocked', ['blocked', 'failed']]]) {
    if (!Array.isArray(h[key]) || h[key].length > 2000 || ['verified', 'blocked'].includes(key) && h[key].length > 10) invalid();
    parsed[key] = h[key].map(row => { const action = parseWorkforceAction(row, tenantId); if (seen.has(action.id) || !allowed.includes(action.status)) invalid(); seen.add(action.id); return action; });
  }
  const safeBulkCount = integer(h.safeBulkCount);
  if (safeBulkCount !== parsed.needsYou.filter(a => a.policy.surface === 'internal' && a.type !== 'intake.review').length || bool(h.canApproveAllSafe) !== (safeBulkCount > 0)) invalid();
  const result = freeze({ tenantId, generatedAt: date(h.generatedAt), version: integer(h.version), checksum: h.checksum, ...parsed, openTaskCount: integer(object(h.nothingSlips).openTaskCount), safeBulkCount, canApproveAllSafe: h.canApproveAllSafe });
  return result;
}
const positive = value => { integer(value); if (value < 1) invalid(); return value; };
const NONCE = /^[A-Za-z0-9_-]{43}$/u;
export function workforceRequestId() {
  const bytes = new Uint8Array(32); globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
function taskReceipt(raw) {
  object(raw); if (!NONCE.test(raw.requestId) || !['handle', 'reopen'].includes(raw.decision) || raw.externalSend !== false || raw.status !== (raw.decision === 'handle' ? 'done' : 'open')) invalid();
  return { requestId: raw.requestId, decision: raw.decision, receiptId: id(raw.receiptId), recordedAt: date(raw.recordedAt), revision: positive(raw.revision), status: raw.status, externalSend: false };
}
export function parseWorkforceTask(raw, tenantId, detail = false) {
  object(raw); if (raw.tenantId !== undefined && raw.tenantId !== tenantId || !['open', 'done'].includes(raw.status) || !['low', 'medium', 'high'].includes(raw.priority) || !['ordinary', 'hosted_intake', 'unavailable'].includes(raw.origin)) invalid();
  const result = { id: id(raw.id), tenantId, actionId: id(raw.actionId), title: text(raw.title, 32000), status: raw.status, revision: positive(raw.revision), priority: raw.priority,
    dueAt: nullable(raw.dueAt, value => text(value, 120)), project: nullable(raw.project, value => text(value, 4000)), createdAt: date(raw.createdAt), updatedAt: date(raw.updatedAt),
    origin: raw.origin, canManage: bool(raw.canManage), creationReceiptId: nullable(raw.creationReceiptId, id), lastDecision: nullable(raw.lastDecision, taskReceipt) };
  if (result.canManage && result.origin !== 'ordinary' || result.lastDecision && (result.lastDecision.revision !== result.revision || result.lastDecision.status !== result.status)) invalid();
  if (raw.intakeFocus !== undefined) { const focus = object(raw.intakeFocus); if (result.origin !== 'hosted_intake' || focus.kind !== 'task' || focus.taskId !== result.id || focus.expectedRevision !== result.revision) invalid(); result.intakeFocus = { kind: 'task', taskId: result.id, expectedRevision: result.revision }; }
  if (result.origin === 'hosted_intake' && !result.intakeFocus) invalid();
  if (detail) {
    if (!Array.isArray(raw.decisionHistory) || raw.decisionHistory.length > 2000) invalid();
    const seen = new Set(); let previous = 0;
    result.decisionHistory = raw.decisionHistory.map(item => { const receipt = taskReceipt(item); if (seen.has(receipt.requestId) || receipt.revision <= previous || receipt.revision > result.revision) invalid(); seen.add(receipt.requestId); previous = receipt.revision; return receipt; });
    const last = result.decisionHistory.at(-1) || null;
    if (JSON.stringify(last) !== JSON.stringify(result.lastDecision)) invalid();
  }
  return freeze(result);
}
function taskEnvelope(raw, tenantId) {
  object(raw); if (raw.ok !== true || raw.tenant_id !== tenantId || raw.taskLifecycleVersion !== 1 || !HASH.test(raw.checksum)) invalid();
  return { tenantId, canManage: bool(raw.canManage), version: positive(raw.document_version), checksum: raw.checksum, generatedAt: date(raw.generated_at), taskLifecycleVersion: 1 };
}
export function parseWorkforceTasks(raw, tenantId) {
  const base = taskEnvelope(raw, tenantId), coverage = object(raw.coverage);
  if (!Array.isArray(raw.tasks) || raw.tasks.length > 1000 || coverage.kind !== 'complete' || coverage.limit !== 1000 || coverage.returned !== raw.tasks.length || coverage.total !== raw.total || raw.total !== raw.tasks.length) invalid();
  const seen = new Set(), tasks = raw.tasks.map(row => { const task = parseWorkforceTask(row, tenantId); if (seen.has(task.id) || !base.canManage && task.canManage) invalid(); seen.add(task.id); return task; });
  return freeze({ ...base, tasks, total: integer(raw.total), coverage: { kind: 'complete', limit: 1000, returned: tasks.length, total: raw.total } });
}
const same = (a, b) => Boolean(a && b && a.tenantId === b.tenantId && a.token === b.token && a.sessionId === b.sessionId && a.identity === b.identity);
function notify() { for (const listener of listeners) { try { listener(); } catch {} } }
export function subscribeWorkforceQueueSignal(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function getWorkforceQueueSignal(scope) { return same(signal?.scope, scope) ? signal.summary : null; }
export function getWorkforceTaskSignal(scope) { return same(taskSignal?.scope, scope) ? taskSignal.summary : null; }
export function createWorkforceClient({ tenantId, getTenant, getToken, getSessionId = () => '', getIdentity = () => null, isActive = () => true, eventTarget = globalThis.window, fetcher = globalThis.fetch, onInvalidate = () => {} }) {
  if (!TENANT.test(tenantId)) invalid();
  const captured = { tenantId, token: getToken(), sessionId: getSessionId(), identity: getIdentity() };
  let disposed = false, heartbeatRequest = null, taskRequest = null; const requests = new Set(), issued = new WeakSet(), issuedTasks = new WeakSet(), pendingTasks = new Map();
  const active = () => { try { return !disposed && isActive() && tenantId === getTenant() && same(captured, { tenantId, token: getToken(), sessionId: getSessionId(), identity: getIdentity() }); } catch { return false; } };
  function clearSignal() { if (same(signal?.scope, captured)) { signal = null; notify(); } }
  function clearTasks() { if (same(taskSignal?.scope, captured)) { taskSignal = null; notify(); } }
  function destroy() { if (disposed) return; disposed = true; for (const c of requests) c.abort(); pendingTasks.clear(); clearSignal(); clearTasks(); for (const e of EVENTS) eventTarget?.removeEventListener(e, invalidate); }
  function invalidate() { destroy(); onInvalidate(); }
  for (const e of EVENTS) eventTarget?.addEventListener(e, invalidate);
  const changed = () => Object.assign(new Error('Workspace or sign-in changed. Reopen the work queue.'), { code: 'workforce_scope_changed' });
  async function request(path, body) {
    if (!active()) { invalidate(); throw changed(); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000); requests.add(controller);
    let reader;
    try {
      const response = await fetcher(path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal, headers: { 'x-phantomforce-business': tenantId, ...(captured.token ? { Authorization: 'Bearer ' + captured.token } : {}), ...(captured.sessionId ? { 'x-phantomforce-session': captured.sessionId } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!active()) { invalidate(); throw changed(); }
      if ([401, 403].includes(response.status)) { invalidate(); throw Object.assign(new Error('Current workspace access is required. Sign in again before reviewing work.'), { status: response.status }); }
      const chunks = []; let size = 0; reader = response.body?.getReader?.();
      if (reader) { for (;;) { const part = await reader.read(); if (!active()) { invalidate(); throw changed(); } if (part.done) break; size += part.value.byteLength; if (size > 4 * 1024 * 1024) { await reader.cancel(); invalid(); } chunks.push(part.value); } }
      else { const bytes = new TextEncoder().encode(await response.text()); size = bytes.length; if (size > 4 * 1024 * 1024) invalid(); chunks.push(bytes); }
      const bytes = new Uint8Array(size); let offset = 0; for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength; }
      if (!active()) { invalidate(); throw changed(); }
      let result; try { result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { invalid(); }
      if (!response.ok || result?.ok !== true) throw Object.assign(new Error(response.status === 409 ? 'Work changed. Refresh before deciding.' : 'Work queue unavailable. Refresh to check the saved result.'), { status: response.status });
      if (result.tenant_id !== tenantId) invalid(); return result;
    } finally { reader?.releaseLock(); clearTimeout(timer); requests.delete(controller); }
  }
  async function heartbeat() {
    if (heartbeatRequest) return heartbeatRequest;
    heartbeatRequest = (async () => { try {
      const result = parseWorkforceHeartbeat(await request('/api/workforce/heartbeat'), tenantId);
      if (!active()) throw changed();
      signal = { scope: captured, summary: freeze({ tenantId, version: result.version, generatedAt: result.generatedAt, pending: result.needsYou.length, running: result.inMotion.length, verifiedRecent: result.verified.length, blockedRecent: result.blocked.length, openTasks: result.openTaskCount }) }; notify(); return result;
    } catch (error) { clearSignal(); throw error; } finally { heartbeatRequest = null; } })(); return heartbeatRequest;
  }
  async function action(actionId) { id(actionId); const raw = await request('/api/workforce/actions/' + actionId), result = parseWorkforceAction(raw.action, tenantId); if (result.id !== actionId) invalid(); issued.add(result); return result; }
  async function task(taskId) {
    id(taskId); const raw = await request('/api/workforce/tasks/' + taskId), base = taskEnvelope(raw, tenantId), result = parseWorkforceTask(raw.task, tenantId, true);
    if (result.id !== taskId || !base.canManage && result.canManage) invalid(); issuedTasks.add(result); return result;
  }
  async function tasks() {
    if (taskRequest) return taskRequest;
    taskRequest = (async () => { try {
      const result = parseWorkforceTasks(await request('/api/workforce/tasks?status=all'), tenantId); if (!active()) throw changed();
      result.tasks.forEach(row => issuedTasks.add(row));
      const ordinary = result.tasks.filter(row => row.origin === 'ordinary'), open = ordinary.filter(row => row.status === 'open');
      const due = value => value.dueAt && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value.dueAt) && Number.isFinite(Date.parse(value.dueAt)) ? Date.parse(value.dueAt) : Infinity;
      const next = [...open].sort((a, b) => due(a) - due(b) || ['high', 'medium', 'low'].indexOf(a.priority) - ['high', 'medium', 'low'].indexOf(b.priority) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0] || null;
      taskSignal = { scope: captured, summary: freeze({ tenantId, version: result.version, generatedAt: result.generatedAt, ordinaryOpen: open.length, ordinaryDone: ordinary.length - open.length, nextTask: next ? { taskId: next.id, expectedRevision: next.revision, title: next.title, dueAt: next.dueAt, priority: next.priority } : null }) }; notify(); return result;
    } catch (error) { clearTasks(); throw error; } finally { taskRequest = null; } })(); return taskRequest;
  }
  async function sendTaskDecision(attempt) {
    clearTasks(); clearSignal();
    try {
      const raw = await request('/api/workforce/tasks/' + attempt.taskId + '/status', attempt.body);
      if (raw.taskLifecycleVersion !== 1 || raw.externalSend !== false || typeof raw.replayed !== 'boolean') invalid();
      const current = parseWorkforceTask(raw.task, tenantId, true), receipt = taskReceipt(raw.decision);
      if (current.id !== attempt.taskId || current.origin !== 'ordinary' || receipt.requestId !== attempt.body.requestId || receipt.decision !== attempt.body.decision || receipt.revision !== attempt.body.expectedRevision + 1 || current.revision < receipt.revision || !current.decisionHistory.some(row => JSON.stringify(row) === JSON.stringify(receipt))) invalid();
      pendingTasks.delete(attempt.taskId); issuedTasks.add(current); return freeze({ task: current, decision: receipt, replayed: raw.replayed, externalSend: false });
    } catch (error) { if (error.status === 409 || error.status === 400 || error.status === 404) pendingTasks.delete(attempt.taskId); throw error; }
  }
  return Object.freeze({ active, destroy, heartbeat, action, tasks, task,
    pendingTaskDecision(taskId) { return pendingTasks.has(taskId); },
    async decideTask(reviewed, decision) {
      if (!issuedTasks.has(reviewed) || reviewed.tenantId !== tenantId || reviewed.origin !== 'ordinary' || !reviewed.canManage || !['handle', 'reopen'].includes(decision) || reviewed.status !== (decision === 'handle' ? 'open' : 'done') || pendingTasks.has(reviewed.id)) invalid();
      const attempt = { taskId: reviewed.id, body: { decision, expectedRevision: reviewed.revision, requestId: workforceRequestId() } }; pendingTasks.set(reviewed.id, attempt); return sendTaskDecision(attempt);
    },
    async retryTaskDecision(taskId) { id(taskId); const attempt = pendingTasks.get(taskId); if (!attempt) invalid(); return sendTaskDecision(attempt); },
    async createTask(payload, requestId = workforceRequestId()) {
      object(payload); if (!NONCE.test(requestId) || !text(payload.title, 300).trim() || !['low', 'medium', 'high'].includes(payload.priority)) invalid();
      const fields = { title: payload.title, priority: payload.priority, ...(payload.due ? { due: date(payload.due) } : {}), ...(payload.project ? { project: text(payload.project, 180) } : {}) };
      clearTasks(); clearSignal(); const raw = await request('/api/workforce/actions', { action: { type: 'task.create', proposedBy: 'user', rationale: 'Create the internal task explicitly requested by the user.', policy: { surface: 'internal', reversible: true, requiresApproval: false }, payload: fields }, idempotency_key: 'ordinary-task:' + requestId });
      const created = parseWorkforceAction(raw.action, tenantId); if (created.type !== 'task.create' || created.payload.title !== fields.title || created.policy.surface !== 'internal') invalid();
      if (created.status !== 'verified_complete') return freeze({ action: created, task: null });
      if (created.receipt?.artifactType !== 'task' || !UUID.test(created.receipt.artifactId)) invalid();
      const current = await task(created.receipt.artifactId); if (current.actionId !== created.id || current.creationReceiptId !== created.receipt.id) invalid();
      return freeze({ action: created, task: current });
    },
    async decide(reviewed, decision) {
      if (!issued.has(reviewed) || reviewed.tenantId !== tenantId || reviewed.policy.surface !== 'internal' || reviewed.type === 'intake.review' || reviewed.status !== 'awaiting_approval' || !['approve', 'reject'].includes(decision)) invalid();
      const raw = await request('/api/workforce/actions/' + id(reviewed.id) + '/decision', { decision }), result = parseWorkforceAction(raw.action, tenantId);
      if (result.id !== reviewed.id || result.type !== reviewed.type || result.policy.surface !== 'internal') invalid(); clearSignal(); return result;
    },
    async decideAllSafe() { const raw = await request('/api/workforce/actions/decide-all-safe', {}); if (!Array.isArray(raw.completed) || raw.completed.length > 2000) invalid(); const actions = raw.completed.map(a => parseWorkforceAction(a, tenantId)); if (actions.some(a => a.policy.surface !== 'internal' || a.type === 'intake.review')) invalid(); clearSignal(); return freeze(actions); },
  });
}
