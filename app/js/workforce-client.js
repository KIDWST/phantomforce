/* The work graph is the execution authority. Local agent tiles are not proof
 * that anything is running or complete. Private projections stay in memory. */
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const TENANT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const STATES = ['awaiting_approval', 'executing', 'verified_complete', 'blocked', 'failed', 'rejected'];
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
const listeners = new Set();
let signal = null;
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
const same = (a, b) => Boolean(a && b && a.tenantId === b.tenantId && a.token === b.token && a.sessionId === b.sessionId && a.identity === b.identity);
function notify() { for (const listener of listeners) { try { listener(); } catch {} } }
export function subscribeWorkforceQueueSignal(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function getWorkforceQueueSignal(scope) { return same(signal?.scope, scope) ? signal.summary : null; }
export function createWorkforceClient({ tenantId, getTenant, getToken, getSessionId = () => '', getIdentity = () => null, isActive = () => true, eventTarget = globalThis.window, fetcher = globalThis.fetch, onInvalidate = () => {} }) {
  if (!TENANT.test(tenantId)) invalid();
  const captured = { tenantId, token: getToken(), sessionId: getSessionId(), identity: getIdentity() };
  let disposed = false, heartbeatRequest = null; const requests = new Set(), issued = new WeakSet();
  const active = () => { try { return !disposed && isActive() && tenantId === getTenant() && same(captured, { tenantId, token: getToken(), sessionId: getSessionId(), identity: getIdentity() }); } catch { return false; } };
  function clearSignal() { if (same(signal?.scope, captured)) { signal = null; notify(); } }
  function destroy() { if (disposed) return; disposed = true; for (const c of requests) c.abort(); clearSignal(); for (const e of EVENTS) eventTarget?.removeEventListener(e, invalidate); }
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
  return Object.freeze({ active, destroy, heartbeat, action,
    async decide(reviewed, decision) {
      if (!issued.has(reviewed) || reviewed.tenantId !== tenantId || reviewed.policy.surface !== 'internal' || reviewed.type === 'intake.review' || reviewed.status !== 'awaiting_approval' || !['approve', 'reject'].includes(decision)) invalid();
      const raw = await request('/api/workforce/actions/' + id(reviewed.id) + '/decision', { decision }), result = parseWorkforceAction(raw.action, tenantId);
      if (result.id !== reviewed.id || result.type !== reviewed.type || result.policy.surface !== 'internal') invalid(); clearSignal(); return result;
    },
    async decideAllSafe() { const raw = await request('/api/workforce/actions/decide-all-safe', {}); if (!Array.isArray(raw.completed) || raw.completed.length > 2000) invalid(); const actions = raw.completed.map(a => parseWorkforceAction(a, tenantId)); if (actions.some(a => a.policy.surface !== 'internal' || a.type === 'intake.review')) invalid(); clearSignal(); return freeze(actions); },
  });
}
