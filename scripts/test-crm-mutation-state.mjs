import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the production CRM mutation functions with held synthetic ACKs.
// No storage, browser, account, provider or running service is accessed.
const source = readFileSync(new URL('../app/js/workspaces.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = section('let crmUiEpoch =', 'function syncRelationshipUiScope')
  + section('function applyContactView(', 'function csvCell(')
  + section('function crmPayload(', 'let crmLoadRequest =')
  + section('let clientBusinessHistory =', 'function mountClientBusinessHistory(');
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let checks = 0;
const test = async (name, run) => { try { await run(); checks++; } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };
function fixture() {
  const state = { ws: 'org-A', token: 'synthetic-A', user: 'synthetic-user-A', role: 'owner', database: true };
  const lead = { id: 'contact-A', ws: 'org-A', name: 'Before', company: 'Company', status: 'new', due: '2026-12-05T00:00:00Z', notes: 'Unrelated note', updatedAt: '2026-12-01T00:00:00Z' };
  const store = { state: { leads: [lead] }, save() { saves++; } }, calls = [], activity = [], events = new EventTarget();
  let saves = 0, paints = 0, implementation = async () => ({ ok: true, contact: { ...lead, name: 'Server name', status: 'follow-up', updatedAt: '2026-12-05T00:00:00Z' } });
  const snapshot = () => JSON.stringify(state);
  const context = vm.createContext({ structuredClone, store, crmLoadRequest: null, leadsUi: {}, relationshipsUi: {}, operatorUi: {}, document: { activeElement: null },
    session: { get: snapshot, token: () => state.token }, leadWorkspaceId: () => state.ws, currentTenantId: () => state.ws, currentWs: () => state.ws,
    isDatabaseSession: () => state.database, canEditRelationships: () => state.role === 'owner',
    captureOrgCrmScope: ws => ({ ws, signature: snapshot() }), isOrgCrmScopeCurrent: scope => scope.ws === state.ws && scope.signature === snapshot(),
    updateOrgCrmContact: async (...args) => { calls.push(structuredClone(args)); return implementation(...args); },
    pushActivity: (...args) => activity.push(args), window: { addEventListener: (...args) => events.addEventListener(...args) },
  });
  vm.runInContext(code, context, { filename: 'workspaces.js:production-CRM-helpers' });
  const api = vm.runInContext('({crmUiScope,crmUiCurrent,runCrmMutation,patchCrmLead,crmPending,crmFailures,leadsUi})', context);
  const scope = api.crmUiScope(), rerender = () => { paints++; };
  return { ...api, state, lead, store, calls, activity, events, scope, rerender, setResponse(fn) { implementation = fn; }, get saves() { return saves; }, get paints() { return paints; } };
}

await test('nothing mutates or reports success before native ACK', async () => {
  const f = fixture(), held = defer(); f.setResponse(() => held.promise);
  const request = f.patchCrmLead(f.lead, { status: 'follow-up' }, { scope: f.scope, rerender: f.rerender, activity: 'Saved touch' });
  assert.equal(f.lead.status, 'new'); assert.equal(f.activity.length, 0); assert.equal(f.saves, 0); assert.equal(f.crmPending.size, 1);
  held.resolve({ ok: true, contact: { ...f.lead, status: 'follow-up', name: 'Authoritative server name' } });
  assert.equal((await request).ok, true); assert.equal(f.lead.name, 'Authoritative server name'); assert.equal(f.lead.status, 'follow-up'); assert.equal(f.activity.length, 1); assert.equal(f.saves, 1); assert.equal(f.crmPending.size, 0);
});
await test('PATCH contains only captured intended fields', async () => {
  const f = fixture(), changes = { dueAt: '2026-12-08T00:00:00Z' }, held = defer(); f.setResponse(() => held.promise);
  const request = f.patchCrmLead(f.lead, changes, { scope: f.scope, rerender: f.rerender }); changes.dueAt = 'changed';
  assert.deepEqual(f.calls[0][1], { dueAt: '2026-12-08T00:00:00Z' }); assert.equal(f.calls[0][0], 'contact-A'); assert.equal(f.calls[0][2].scope.ws, 'org-A');
  held.resolve({ ok: true, contact: { ...f.lead, dueAt: '2026-12-08T00:00:00Z', due: undefined } }); await request; assert.equal(f.lead.due, '2026-12-08T00:00:00Z'); assert.equal(f.lead.notes, 'Unrelated note');
});
await test('double action shares busy target, never sends duplicate PATCH', async () => {
  const f = fixture(), held = defer(); f.setResponse(() => held.promise);
  const first = f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender });
  assert.equal((await f.patchCrmLead(f.lead, { status: 'lost' }, { scope: f.scope, rerender: f.rerender })).busy, true); assert.equal(f.calls.length, 1);
  held.resolve({ ok: true, contact: { ...f.lead, status: 'won' } }); await first;
});
for (const status of [400, 401, 403, 409, 503]) await test(`HTTP ${status} preserves state and honest retry policy`, async () => {
  const f = fixture(); f.setResponse(async () => ({ ok: false, status, error: 'synthetic refusal' }));
  assert.equal((await f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender, activity: 'Must not appear' })).ok, false);
  assert.equal(f.lead.status, 'new'); assert.equal(f.activity.length, 0); assert.equal(f.saves, 0);
  assert.equal([...f.crmFailures.values()][0].retryable, ![401, 403].includes(status)); assert.equal(f.crmPending.size, 0);
});
await test('retained retry uses exact original timestamp and partial body', async () => {
  const f = fixture(); f.setResponse(async () => ({ ok: false, status: 503, error: 'temporary' }));
  const dueAt = '2026-12-08T00:00:00Z'; await f.patchCrmLead(f.lead, { dueAt }, { scope: f.scope, rerender: f.rerender });
  const operation = [...f.crmFailures.values()][0].operation;
  f.setResponse(async () => ({ ok: true, contact: { ...f.lead, due: dueAt } })); await f.runCrmMutation(operation);
  assert.deepEqual(f.calls[0][1], f.calls[1][1]); assert.equal(f.lead.due, dueAt); assert.equal(f.crmFailures.size, 0);
});
for (const field of ['ws', 'token', 'user', 'role', 'database']) await test(`held ACK cannot commit after ${field} changes`, async () => {
  const f = fixture(), held = defer(); f.setResponse(() => held.promise);
  const request = f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender, activity: 'Must not leak' });
  f.state[field] = field === 'database' ? false : `different-${field}`; const paints = f.paints;
  held.resolve({ ok: true, contact: { ...f.lead, status: 'won' } }); assert.equal((await request).stale, true);
  assert.equal(f.lead.status, 'new'); assert.equal(f.activity.length, 0); assert.equal(f.saves, 0); assert.equal(f.paints, paints);
});
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) await test(`${event} invalidates held work even if identity restored`, async () => {
  const f = fixture(), held = defer(); f.setResponse(() => held.promise);
  const request = f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender });
  f.events.dispatchEvent(new Event(event)); held.resolve({ ok: true, contact: { ...f.lead, status: 'won' } });
  assert.equal((await request).stale, true); assert.equal(f.lead.status, 'new'); assert.equal(f.saves, 0);
});
await test('foreign All-workspace lead never PATCHes active org', async () => {
  const f = fixture(); f.lead.ws = 'org-B'; assert.equal((await f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender })).stale, true); assert.equal(f.calls.length, 0);
});
await test('known changed local version refuses retained operation', async () => {
  const f = fixture(); f.setResponse(async () => ({ ok: false, status: 503, error: 'temporary' }));
  await f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender }); const operation = [...f.crmFailures.values()][0].operation;
  f.lead.updatedAt = '2026-12-05T09:00:00Z'; assert.equal((await f.runCrmMutation(operation)).ok, false); assert.equal(f.calls.length, 1); assert.equal(f.lead.status, 'new');
});
await test('older acknowledged view cannot overwrite newer local observation', async () => {
  const f = fixture(), held = defer(); f.setResponse(() => held.promise);
  const request = f.patchCrmLead(f.lead, { status: 'won' }, { scope: f.scope, rerender: f.rerender });
  f.lead.updatedAt = '2026-12-05T09:00:00Z'; held.resolve({ ok: true, contact: { ...f.lead, status: 'won', updatedAt: '2026-12-05T08:00:00Z' } });
  assert.equal((await request).ok, false); assert.equal(f.lead.status, 'new'); assert.equal([...f.crmFailures.values()][0].retryable, false);
});
await test('local mode performs no native write and identifies browser-only save', async () => {
  const f = fixture(); f.state.database = false; const scope = f.crmUiScope();
  assert.equal((await f.patchCrmLead(f.lead, { status: 'won' }, { scope, rerender: f.rerender })).ok, true); assert.equal(f.calls.length, 0); assert.equal(f.lead.status, 'won'); assert.match(f.leadsUi.notice, /locally in this browser/);
});
await test('uncertain create is Attention, cannot blindly repeat same form', async () => {
  const f = fixture(); let requests = 0;
  const operation = { key: 'org-A:contact:new', scope: f.scope, create: true, request: async () => { requests++; return { ok: false, status: 0, uncertain: true }; }, commit() { throw new Error('Never'); }, rerender: f.rerender };
  await f.runCrmMutation(operation); assert.equal(f.crmFailures.get(operation.key).retryable, false); assert.match(f.leadsUi.notice, /Attention/);
  await f.runCrmMutation(operation); assert.equal(requests, 1);
});
await test('definitive create validation failure remains correctable', async () => {
  const f = fixture(); let requests = 0;
  const operation = { key: 'org-A:contact:new', scope: f.scope, create: true, request: async () => { requests++; return { ok: false, status: 400, uncertain: false, error: 'name required' }; }, commit() {}, rerender: f.rerender };
  await f.runCrmMutation(operation); assert.equal(f.crmFailures.get(operation.key).retryable, true); await f.runCrmMutation(operation); assert.equal(requests, 2);
});
await test('acknowledged response followed by local commit failure must not retry remotely', async () => {
  const f = fixture(), operation = { key: 'org-A:settings', scope: f.scope, request: async () => ({ ok: true }), commit() { throw new Error('local view failure'); }, rerender: f.rerender };
  await f.runCrmMutation(operation); assert.equal(f.crmFailures.get(operation.key).retryable, false); assert.match(f.leadsUi.notice, /server acknowledged/);
});
console.log(JSON.stringify({ ok: true, suite: 'crm-mutation-state', checks, actualProductionFunctions: true, syntheticOnly: true, noServerCasClaim: true }));
