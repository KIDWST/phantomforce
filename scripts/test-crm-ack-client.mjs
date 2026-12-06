import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Actual org client, isolated native identity and synthetic fetch only. No
// browser storage, service, provider, credential file or real account is read.
const source = readFileSync(new URL('../app/js/orgs.js', import.meta.url), 'utf8')
  .replace(/^import[^;]+;\s*/gmu, '').replace(/^export\s+/gmu, '');
const org = 'synthetic-org-A', otherOrg = 'synthetic-org-B', contactId = 'synthetic-contact-1';
const clone = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const response = (status, value) => ({ status, ok: status >= 200 && status < 300, json: async () => clone(value) });
const contact = (patch = {}) => ({ id: contactId, ws: org, name: 'Synthetic contact', organization: 'Synthetic company', status: 'new', tags: ['lane:synthetic', 'consent:unknown'], ...patch });
let checks = 0;
async function test(name, run) { try { await run(); checks++; } catch (error) { error.message = name + ': ' + error.message; throw error; } }
function fixture() {
  const state = { token: 'synthetic-token-A', identity: { database: true, orgId: org, orgRole: 'owner', role: 'admin', userId: 'synthetic-user', sessionId: 'synthetic-session-A' }, native: { orgId: org, userId: 'synthetic-user', sessionId: 'synthetic-session-A', role: 'admin' } };
  const events = new EventTarget(), calls = [], timers = new Map(); let sequence = 0, override;
  const defaultFetch = (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (url === `/orgs/${org}/crm`) return response(200, { ok: true, contacts: [contact()], settings: { dailyPullTarget: 5 } });
    if (url.endsWith('/settings')) return response(200, { ok: true, settings: body });
    if (url.endsWith('/pull')) return response(200, { ok: true, contacts: [contact()], created: 1, settings: {} });
    if (init.method === 'DELETE') return response(200, { ok: true });
    return response(200, { ok: true, contact: contact(body) });
  };
  const context = vm.createContext({
    ctx: { get session() { return state.identity; } }, session: { token: () => state.token, get: () => state.native },
    window: { addEventListener: (...args) => events.addEventListener(...args) }, structuredClone, AbortController, URLSearchParams,
    setTimeout(fn) { const id = ++sequence; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    fetch(url, init) { calls.push({ url, init, body: init.body === undefined ? undefined : JSON.parse(init.body) }); return Promise.resolve(override ? override(url, init, defaultFetch) : defaultFetch(url, init)); },
  });
  vm.runInContext(source, context, { filename: 'orgs.js' });
  const api = vm.runInContext('({captureOrgCrmScope,isOrgCrmScopeCurrent,assertOrgCrmScope,fetchOrgCrm,saveOrgCrmSettings,createOrgCrmContact,pullOrgCrmContacts,updateOrgCrmContact,deleteOrgCrmContact,fetchWorkGraphAction})', context);
  return { api, state, events, calls, timers, defaultFetch, handler(fn) { override = fn; }, expire() { for (const fn of [...timers.values()]) fn(); } };
}
const operations = [
  ['read', 'GET', '', f => f.api.fetchOrgCrm()],
  ['create', 'POST', '/contacts', f => f.api.createOrgCrmContact({ name: 'Synthetic contact' })],
  ['update', 'PATCH', '/contacts/' + contactId, f => f.api.updateOrgCrmContact(contactId, { status: 'follow-up' })],
  ['delete', 'DELETE', '/contacts/' + contactId, f => f.api.deleteOrgCrmContact(contactId)],
  ['settings', 'POST', '/settings', f => f.api.saveOrgCrmSettings({ dailyPullTarget: 5 })],
  ['research', 'POST', '/pull', f => f.api.pullOrgCrmContacts({ count: 1, query: 'synthetic organizations' })],
];
const scopeError = error => error?.name === 'AbortError' && error?.code === 'CRM_SCOPE_CHANGED';

await test('Captured native scope is current and immutable', () => {
  const f = fixture(), scope = f.api.captureOrgCrmScope(); assert.equal(scope.orgId, org); assert.equal(Object.isFrozen(scope), true); assert.equal(f.api.isOrgCrmScopeCurrent(scope), true); assert.doesNotThrow(() => f.api.assertOrgCrmScope(scope)); assert.equal(f.calls.length, 0);
});
for (const [name, method, suffix, operation] of operations) await test(name + ' accepts the actual legacy native CRM envelope and binds business/session headers', async () => {
  const f = fixture(), result = await operation(f); assert.equal(result.ok, true); assert.equal(result.status, 200); assert.equal(f.calls.length, 1);
  const call = f.calls[0]; assert.equal(call.url, `/orgs/${org}/crm` + suffix); assert.equal(call.init.method, method); assert.equal(call.init.headers['x-phantomforce-business'], org); assert.equal(call.init.headers['x-phantomforce-session'], 'synthetic-session-A'); assert.equal(call.init.headers.Authorization, 'Bearer synthetic-token-A'); assert.ok(call.init.signal); assert.equal(f.timers.size, 0);
});
await test('Explicit original scope remains the endpoint authority', async () => {
  const f = fixture(), scope = f.api.captureOrgCrmScope(); const result = await f.api.updateOrgCrmContact(contactId, { status: 'lost' }, { scope }); assert.equal(result.ok, true); assert.equal(f.calls[0].url, `/orgs/${org}/crm/contacts/${contactId}`);
});
await test('A minimal PATCH retains exact fields rather than replacing the contact', async () => {
  const f = fixture(), patch = { dueAt: '2026-12-10T18:00:00.000Z', nextStep: 'Synthetic next touch' }; const result = await f.api.updateOrgCrmContact(contactId, patch);
  assert.equal(result.ok, true); assert.deepEqual(f.calls[0].body, patch); assert.equal(Object.hasOwn(f.calls[0].body, 'name'), false); assert.equal(Object.hasOwn(f.calls[0].body, 'tags'), false); assert.equal(Object.hasOwn(f.calls[0].body, 'status'), false);
});
for (const kind of ['update', 'create', 'settings', 'research']) await test(kind + ' snapshots the original nested request before an await', async () => {
  const f = fixture(), gate = deferred(), input = { name: 'Original synthetic name', tags: ['lane:original'], socials: { instagram: 'original' } }, expected = clone(input);
  f.handler(() => gate.promise);
  const pending = kind === 'update' ? f.api.updateOrgCrmContact(contactId, input) : kind === 'create' ? f.api.createOrgCrmContact(input) : kind === 'settings' ? f.api.saveOrgCrmSettings(input) : f.api.pullOrgCrmContacts(input);
  input.name = 'Mutated after dispatch'; input.tags.push('consent:opt-in'); input.socials.instagram = 'mutated';
  assert.deepEqual(f.calls[0].body, expected); gate.resolve(kind === 'research' ? response(200, { ok: true, contacts: [contact()] }) : kind === 'settings' ? response(200, { ok: true, settings: expected }) : response(200, { ok: true, contact: contact() }));
  assert.equal((await pending).ok, true); assert.deepEqual(f.calls[0].body, expected); assert.equal(f.timers.size, 0);
});
for (const status of [400, 401, 403, 503]) for (const [name, , , operation] of operations.filter(([name]) => ['read', 'update', 'delete'].includes(name))) await test(name + ' preserves HTTP ' + status + ' without claiming ACK', async () => {
  const f = fixture(); f.handler(() => response(status, { ok: false, error: [401, 403].includes(status) ? 'PRIVATE_SYNTHETIC_AUTH_DETAIL' : 'synthetic_crm_unavailable' })); const result = await operation(f);
  assert.equal(result.ok, false); assert.equal(result.status, status); assert.equal(Boolean(result.uncertain), name !== 'read' && status >= 500); assert.equal(f.calls.length, 1); assert.equal(f.timers.size, 0);
  if ([401, 403].includes(status)) assert.doesNotMatch(result.error, /PRIVATE_SYNTHETIC_AUTH_DETAIL/u);
});
for (const [name, , , operation] of operations) await test(name + ' refuses a foreign explicit envelope even when contacts are otherwise correct', async () => {
  const f = fixture(); f.handler((_url, init) => response(200, { ok: true, tenant_id: otherOrg, contact: contact(), contacts: [contact()], settings: JSON.parse(init.body || '{}') })); const result = await operation(f); assert.equal(result.ok, false); assert.equal(result.status, 502);
});
for (const raw of [null, {}, { ok: false }, { ok: true }, { ok: true, contact: null }, { ok: true, contact: true }]) await test('Malformed success is not a verified contact update', async () => {
  const f = fixture(); f.handler(() => response(200, raw)); const result = await f.api.updateOrgCrmContact(contactId, { status: 'won' }); assert.equal(result.ok, false); assert.equal(result.uncertain, true); assert.equal(f.calls.length, 1);
});
await test('Malformed JSON is an uncertain write, not an automatic retry', async () => {
  const f = fixture(); f.handler(() => ({ status: 200, ok: true, json: async () => { throw SyntaxError('Synthetic malformed JSON'); } })); const result = await f.api.updateOrgCrmContact(contactId, { status: 'won' }); assert.equal(result.ok, false); assert.equal(result.uncertain, true); assert.equal(f.calls.length, 1);
});
await test('Lost write response is uncertain and attempted once', async () => {
  const f = fixture(); f.handler(() => { throw TypeError('Synthetic transport failure'); }); const result = await f.api.updateOrgCrmContact(contactId, { status: 'won' }); assert.equal(result.ok, false); assert.equal(result.status, 0); assert.equal(result.uncertain, true); assert.equal(f.calls.length, 1); assert.equal(f.timers.size, 0);
});
for (const operation of ['create', 'update']) for (const change of operation === 'create' ? ['foreign-org', 'missing-id'] : ['foreign-org', 'missing-id', 'sibling-id']) await test(operation + ' rejects ' + change + ' contact ACK', async () => {
  const f = fixture(), item = contact(change === 'foreign-org' ? { ws: otherOrg } : change === 'missing-id' ? { id: '' } : { id: 'synthetic-sibling-contact' }); f.handler(() => response(200, { ok: true, contact: item }));
  const result = operation === 'create' ? await f.api.createOrgCrmContact({ name: 'Synthetic contact' }) : await f.api.updateOrgCrmContact(contactId, { status: 'won' }); assert.equal(result.ok, false); assert.equal(result.status, 502); assert.equal(result.uncertain, true);
});
for (const operation of ['read', 'research']) for (const contacts of [undefined, {}, [contact({ ws: otherOrg })], [contact(), contact({ ws: otherOrg, id: 'synthetic-sibling' })]]) await test(operation + ' rejects missing or foreign-owned contact lists', async () => {
  const f = fixture(); f.handler(() => response(200, { ok: true, contacts })); const result = operation === 'read' ? await f.api.fetchOrgCrm() : await f.api.pullOrgCrmContacts({ count: 2 }); assert.equal(result.ok, false); assert.equal(result.status, 502);
});
const changes = [
  ['organization', f => { f.state.identity.orgId = otherOrg; }],
  ['native identity object', f => { f.state.identity = { ...f.state.identity }; }],
  ['same-user bearer token', f => { f.state.token = 'synthetic-token-B'; }],
  ['native session ID', f => { f.state.identity.sessionId = 'synthetic-session-B'; }],
  ['in-place role', f => { f.state.identity.orgRole = 'member'; }],
  ['persisted native session', f => { f.state.native.sessionId = 'synthetic-session-B'; }],
  ['organization A-to-B-to-A epoch', f => { f.state.identity.orgId = otherOrg; f.events.dispatchEvent(new Event('pf:business-switch-start')); f.state.identity.orgId = org; }],
];
for (const phase of ['headers', 'body']) for (const [name, change] of changes) await test('Held ' + phase + ' cannot survive changed ' + name, async () => {
  const f = fixture(), gate = deferred(); let reading = false;
  f.handler(() => phase === 'headers' ? gate.promise : { ok: true, status: 200, json: async () => { reading = true; return gate.promise; } });
  const original = f.api.captureOrgCrmScope(), pending = f.api.updateOrgCrmContact(contactId, { status: 'won' }, { scope: original }); await flush(); if (phase === 'body') assert.equal(reading, true);
  change(f); assert.equal(f.api.isOrgCrmScopeCurrent(original), false); assert.throws(() => f.api.assertOrgCrmScope(original), scopeError); gate.resolve(phase === 'headers' ? response(200, { ok: true, contact: contact() }) : { ok: true, contact: contact() });
  await assert.rejects(pending, scopeError); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].url, `/orgs/${org}/crm/contacts/${contactId}`); assert.equal(f.calls[0].init.headers['x-phantomforce-session'], 'synthetic-session-A'); assert.equal(f.timers.size, 0);
});
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) await test(event + ' aborts an in-flight request and permanently invalidates its original scope', async () => {
  const f = fixture(), scope = f.api.captureOrgCrmScope();
  f.handler((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Synthetic request aborted', 'AbortError')), { once: true })));
  const pending = f.api.updateOrgCrmContact(contactId, { status: 'lost' }, { scope }); f.events.dispatchEvent(new Event(event)); assert.equal(f.calls[0].init.signal.aborted, true); assert.equal(f.api.isOrgCrmScopeCurrent(scope), false); await assert.rejects(pending, scopeError); assert.equal(f.timers.size, 0);
});
await test('An expired or wrong-organization explicit scope cannot dispatch any request', async () => {
  const f = fixture(), scope = f.api.captureOrgCrmScope(); assert.throws(() => f.api.captureOrgCrmScope(otherOrg), scopeError); await assert.rejects(f.api.updateOrgCrmContact(contactId, { status: 'won' }, { scope: { ...scope, orgId: otherOrg } }), scopeError);
  f.events.dispatchEvent(new Event('pf:session-change')); await assert.rejects(f.api.deleteOrgCrmContact(contactId, { scope }), scopeError); assert.equal(f.calls.length, 0);
});
for (const type of ['signed-out', 'legacy-local', 'missing-org']) await test(type + ' cannot capture native CRM write authority', async () => {
  const f = fixture(); if (type === 'signed-out') f.state.identity = null; if (type === 'legacy-local') f.state.identity = { ...f.state.identity, database: false, localCustomer: true }; if (type === 'missing-org') f.state.identity.orgId = '';
  assert.throws(() => f.api.captureOrgCrmScope(), scopeError); await assert.rejects(f.api.createOrgCrmContact({ name: 'Synthetic contact' }), scopeError); assert.equal(f.calls.length, 0);
});
await test('A timeout aborts its own request and leaves an honest uncertain result without retry', async () => {
  const f = fixture(); f.handler((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Synthetic timeout', 'AbortError')), { once: true })));
  const pending = f.api.updateOrgCrmContact(contactId, { status: 'won' }); f.expire(); const result = await pending; assert.equal(result.ok, false); assert.equal(result.status, 0); assert.equal(result.uncertain, true); assert.equal(f.calls[0].init.signal.aborted, true); assert.equal(f.calls.length, 1); assert.equal(f.timers.size, 0);
});
await test('Legacy CRM envelope compatibility does not weaken workforce tenant verification', async () => {
  const f = fixture(); f.handler(() => response(200, { ok: true, action: { id: 'synthetic-action' } })); const result = await f.api.fetchWorkGraphAction('synthetic-action'); assert.equal(result.ok, false); assert.equal(result.status, 502);
});
console.log(JSON.stringify({ ok: true, suite: 'crm-ack-client', checks, actualOrgModule: true, syntheticFetchOnly: true, noProviderCalls: true }));
