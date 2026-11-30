import assert from 'node:assert/strict';
import { createCustomRecordsClient, customRecordTypesView, customRecordPageView, customRecordSummaryView } from '../app/js/custom-records-client.js';
// Synthetic manual records only. No DOM, actual account, server or provider.
const tenant = 'hot-flash-docs', objectId = 'guests', id = '12345678-1234-4123-8123-123456789012', digest = 'a'.repeat(64), at = '2026-11-29T20:00:00.000Z';
let checks = 0;
let storageReads = 0, unexpectedNetwork = 0; const allRequests = [];
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { configurable: true, get() { storageReads++; throw Error('Forbidden browser persistence'); } });
globalThis.fetch = async () => { unexpectedNetwork++; throw Error('Forbidden real network'); };
const check = (value, label) => { assert.ok(value, label); checks++; }, equal = (left, right, label) => { assert.deepEqual(left, right, label); checks++; };
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const base = { ok: true, tenant_id: tenant }, copy = value => JSON.parse(JSON.stringify(value));
const type = () => ({ objectId, singularLabel: 'Guest', pluralLabel: 'Guests', definitionDigest: digest, definitionState: 'ready', unsupportedFieldIds: [], fields: [
  { id: 'guest_name', label: 'Name', type: 'short_text', required: true, options: [], readOnly: false },
  { id: 'notes', label: 'Notes', type: 'long_text', required: false, options: [], readOnly: false },
], access: { view: true, create: true, edit: true, archive: true } });
const record = (fields = {}) => ({ id, objectId, tenantId: tenant, version: 1, definitionDigest: digest, title: 'Manual guest record', values: { guest_name: 'Fixture <img src=x>', notes: 'Manually recorded\nprivate notes' }, categoryId: 'general', archived: false, createdAt: at, updatedAt: at, updatedBy: 'fixture-owner', ...fields });
const types = () => ({ ...base, configurationVersion: 4, types: [type()] });
const page = () => ({ ...base, objectId, definitionDigest: digest, records: [record()], page: { nextCursor: null } });
const summary = () => ({ ...base, types: [{ objectId, singularLabel: 'Guest', pluralLabel: 'Guests', total: 1, archived: 0 }], recent: [record()], updatedAt: at });
class Events extends EventTarget { count = 0; addEventListener(...args) { this.count++; return super.addEventListener(...args); } removeEventListener(...args) { this.count--; return super.removeEventListener(...args); } }
function fixture() {
  const scope = { tenant, token: 'fixture-token', session: 'fixture-session', actor: 'fixture-owner', mounted: true }, events = new Events(), requests = []; let invalidated = 0;
  const client = createCustomRecordsClient({ getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, getIdentity: () => scope.actor, isActive: () => scope.mounted,
    eventTarget: events, onInvalidate: () => invalidated++, fetcher: (url, options) => new Promise((resolve, reject) => { const request = { url, options, resolve, reject }; requests.push(request); allRequests.push(request); }) });
  return { scope, events, requests, client, invalidated: () => invalidated };
}
{
  const f = fixture(), loading = f.client.types(); equal(f.requests[0].url, '/api/business-workspaces/custom-records/types', 'Types use only the fixed relative workspace API');
  equal(f.requests[0].options.headers, { 'x-phantomforce-business': tenant, Authorization: 'Bearer fixture-token', 'x-phantomforce-session': 'fixture-session' }, 'Every request captures exact business/login headers');
  check(f.requests[0].options.cache === 'no-store' && f.requests[0].options.redirect === 'error' && f.requests[0].options.signal instanceof AbortSignal, 'Requests reject redirects and never cache');
  const original = types(); f.requests[0].resolve(response(original)); const result = await loading; original.types[0].fields[0].label = 'MUTATED'; check(result.types[0].fields[0].label === 'Name', 'Parsed view owns a copy of its bounded DTO');
  const listing = f.client.list(objectId, { cursor: 'opaque.cursor/with?characters', categoryId: 'questions', archived: false });
  const url = new URL(f.requests[1].url, 'https://example.test'); equal(url.pathname, '/api/business-workspaces/custom-records/types/guests/records'); equal(Object.fromEntries(url.searchParams), { limit: '50', cursor: 'opaque.cursor/with?characters', categoryId: 'questions', archived: 'false' }, 'Opaque cursor remains an encoded query value, never a URL authority');
  f.requests[1].resolve(response(page())); check((await listing).records[0].values.guest_name === 'Fixture <img src=x>', 'Manual content remains literal data');
  const fetchingSummary = f.client.summary(); f.requests[2].resolve(response(summary())); check((await fetchingSummary).types[0].total === 1, 'Summary validates authorized counts and linked record types');
  f.client.destroy(); equal(f.events.count, 0, 'Destroy unregisters every lifecycle listener');
}
{
  const f = fixture(), input = { expectedDefinitionDigest: digest, idempotencyKey: 'fixture-stable-create', title: 'Original title', values: { guest_name: 'Original guest', tags: ['one', 'two'] }, categoryId: 'questions' }, creating = f.client.create(objectId, input), body = f.requests[0].options.body;
  input.title = 'Changed caller title'; input.values.guest_name = 'Changed caller guest'; input.values.tags.push('late'); input.expectedDefinitionDigest = 'b'.repeat(64);
  equal(JSON.parse(body), { expectedDefinitionDigest: digest, idempotencyKey: 'fixture-stable-create', title: 'Original title', values: { guest_name: 'Original guest', tags: ['one', 'two'] }, categoryId: 'questions' }, 'Input/version/arrays are captured before the first asynchronous boundary');
  f.requests[0].resolve(response({ ...base, objectId, record: record({ title: 'Original title', values: { guest_name: 'Original guest', tags: ['one', 'two'] }, categoryId: 'questions' }), created: true })); check((await creating).created, 'Only a scoped version-one create receipt confirms creation');
  const patch = { expectedDefinitionDigest: digest, expectedVersion: 1, values: { notes: 'Saved note' }, archived: true }, updating = f.client.update(objectId, id, patch);
  equal(f.requests[1].options.method, 'PATCH'); equal(JSON.parse(f.requests[1].options.body), patch, 'Patch carries exact definition and record CAS');
  f.requests[1].resolve(response({ ...base, objectId, record: record({ version: 2, archived: true }) })); check((await updating).record.version === 2, 'Update requires the exact target and next record revision'); f.client.destroy();
}
for (const field of ['tenant', 'token', 'session', 'actor', 'mounted']) {
  const f = fixture(), reading = f.client.types(); f.scope[field] = field === 'mounted' ? false : 'changed'; f.requests[0].resolve(response(types()));
  await assert.rejects(reading, error => error.name === 'AbortError' && error.code === 'scope_changed'); checks++;
  check(f.invalidated() === 1 && f.requests[0].options.signal.aborted && f.events.count === 0, 'Late ' + field + ' drift invalidates, aborts and unregisters');
  await assert.rejects(f.client.summary(), error => error.code === 'scope_changed'); checks++; equal(f.requests.length, 1, 'Invalidated client cannot restart under a different identity');
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(), reading = f.client.types(); f.events.dispatchEvent(new Event(event)); f.events.dispatchEvent(new Event(event));
  check(f.requests[0].options.signal.aborted && f.invalidated() === 1 && f.events.count === 0, event + ' aborts exactly once');
  f.requests[0].resolve(response(types())); await assert.rejects(reading, error => error.code === 'scope_changed'); checks++;
}
{
  const f = fixture(); f.scope.actor = 'different-actor'; f.events.dispatchEvent(new Event('storage')); check(!f.client.active() && f.invalidated() === 1, 'Cross-tab identity drift also disposes private scope');
}
{
  // Header fetch completed, JSON body still pending. Body-read scope checks are
  // necessary even when an outer request boundary checked only fetch headers.
  const f = fixture(), reading = f.client.types(); let stream;
  f.requests[0].resolve(new Response(new ReadableStream({ start(controller) { stream = controller; } }), { headers: { 'content-type': 'application/json' } }));
  await new Promise(resolve => setTimeout(resolve, 0)); f.scope.tenant = 'gridiron-queens'; stream.enqueue(new TextEncoder().encode(JSON.stringify(types()))); stream.close();
  await assert.rejects(reading, error => error.code === 'scope_changed'); checks++; check(f.invalidated() === 1, 'Scope is rechecked after the entire private response body');
}
for (const status of [400, 401, 403, 404, 409, 413, 429, 503]) {
  const f = fixture(), reading = f.client.types(); f.requests[0].resolve(response({ ok: false, error: 'PRIVATE_INTERNAL_SECRET', code: 'PRIVATE_INTERNAL_SECRET' }, status));
  await assert.rejects(reading, error => error.status === status && !error.message.includes('PRIVATE_INTERNAL') && error.code === 'custom_records_request'); checks++;
  check(f.client.active(), 'Server rejection does not invent an empty success or switch scope'); f.client.destroy();
}
{
  const f = fixture(), reading = f.client.types(); f.requests[0].reject(new TypeError('PRIVATE_NETWORK_DETAIL'));
  await assert.rejects(reading, error => error.code === 'custom_records_interrupted' && !error.message.includes('PRIVATE_NETWORK')); checks++; f.client.destroy();
}
{
  const f = fixture(), fields = { expectedDefinitionDigest: digest, idempotencyKey: 'stable-ambiguous-retry', title: 'Retry', values: {} }, first = f.client.create(objectId, fields);
  f.requests[0].resolve(response({ ok: false }, 503)); await assert.rejects(first); checks++;
  const retry = f.client.create(objectId, fields); equal(f.requests[1].options.body, f.requests[0].options.body, 'Ambiguous retry preserves the exact caller-owned content and idempotency key');
  f.requests[1].resolve(response({ ...base, objectId, record: record(), created: false })); check(!(await retry).created, 'Duplicate receipt is accepted without fabricating another record'); f.client.destroy();
}
for (const mutate of [
  row => { row.tenant_id = 'gridiron-queens'; }, row => { row.types[0].objectId = '../guests'; }, row => { row.types.push(copy(row.types[0])); }, row => { row.types[0].fields.push(copy(row.types[0].fields[0])); },
  row => { row.types[0].fields[0].type = 'executable_javascript'; }, row => { row.types[0].access.view = false; }, row => { row.types[0].definitionState = 'read_only'; },
  row => { row.types[0].unsupportedFieldIds = ['unknown_field']; }, row => { row.types[0].access.platformOwner = true; }, row => { row.configurationVersion = 0; }, row => { row.types[0].fields[0].formula = 'fetch()'; },
]) { const dto = types(); mutate(dto); assert.throws(() => customRecordTypesView(dto, tenant)); checks++; }
for (const mutate of [
  row => { row.records[0].tenantId = 'gridiron-queens'; }, row => { row.objectId = 'sponsors'; }, row => { row.records[0].objectId = 'sponsors'; }, row => { row.records[0].definitionDigest = 'b'.repeat(64); },
  row => { row.records.push(copy(row.records[0])); }, row => { row.records[0].values.notes = { nested: 'untrusted object' }; }, row => { row.records[0].values.score = NaN; },
  row => { row.records[0].createdAt = '2026-02-30T20:00:00.000Z'; }, row => { row.records[0].updatedAt = '2026-01-01T20:00:00.000Z'; }, row => { row.page.nextCursor = 'bad\ncursor'; },
  row => { row.records[0].providerGrant = 'UNEXPECTED'; }, row => { row.records[0].values.constructor = 'unsafe key'; }, row => { row.records = Array.from({ length: 51 }, () => record()); },
]) { const dto = page(); mutate(dto); assert.throws(() => customRecordPageView(dto, tenant, objectId)); checks++; }
for (const mutate of [row => { row.types[0].archived = 2; }, row => { row.types[0].total = -1; }, row => { row.types = []; }, row => { row.recent[0].tenantId = 'gridiron-queens'; }]) { const dto = summary(); mutate(dto); assert.throws(() => customRecordSummaryView(dto, tenant)); checks++; }
for (const shape of [{ record: record({ id: '87654321-4321-4321-8321-210987654321', version: 2 }) }, { record: record({ version: 1 }) }, { record: record({ version: 3 }) }, { tenant_id: 'gridiron-queens' }, { objectId: 'sponsors' }]) {
  const f = fixture(), writing = f.client.update(objectId, id, { expectedDefinitionDigest: digest, expectedVersion: 1, title: 'Saved title' }); f.requests[0].resolve(response({ ...base, objectId, record: record({ version: 2 }), ...shape }));
  await assert.rejects(writing); checks++; f.client.destroy();
}
{
  const f = fixture(); const valid = { expectedDefinitionDigest: digest, idempotencyKey: 'fixture-key-123', title: 'Title', values: {} };
  for (const fields of [{ ...valid, tenantId: 'gridiron-queens' }, { ...valid, values: { nested: {} } }, { ...valid, values: { too_long: 'x'.repeat(6001) } }, { ...valid, values: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['field_' + i, 'x'.repeat(6000)])) }, { ...valid, idempotencyKey: '' }, { ...valid, title: '  ' }]) { assert.throws(() => f.client.create(objectId, fields)); checks++; }
  assert.throws(() => f.client.update(objectId, id, { expectedDefinitionDigest: digest, expectedVersion: 1 })); checks++;
  for (const value of ['../guests', 'https://example.test', 'bad?route']) { assert.throws(() => f.client.list(value)); checks++; }
  equal(f.requests.length, 0, 'Malformed scope/values/paths never reach fetch'); f.client.destroy();
}
{
  const f = fixture(), reading = f.client.types(); f.requests[0].resolve(new Response('PRIVATE_NOT_JSON', { headers: { 'content-type': 'application/json' } })); await assert.rejects(reading, error => !error.message.includes('PRIVATE')); checks++; f.client.destroy();
}
{
  const f = fixture(), reading = f.client.types(); let pulls = 0;
  f.requests[0].resolve(new Response(new ReadableStream({ pull(controller) { pulls++; if (pulls > 100) controller.close(); else controller.enqueue(new Uint8Array(256 * 1024)); } })));
  await assert.rejects(reading, error => error.code === 'custom_records_response'); checks++;
  check(f.requests[0].options.signal.aborted && pulls < 100, 'Response streaming stops at its explicit byte limit'); f.client.destroy();
}
equal(customRecordTypesView({ ...base, configurationVersion: 0, types: [] }, tenant), { configurationVersion: 0, types: [] }, 'A verified empty published catalog is distinct from unavailable data');
equal(customRecordPageView({ ...page(), records: [] }, tenant, objectId).records, [], 'A verified empty record page stays empty without generated samples');
check(storageReads === 0, 'No operation accessed localStorage or sessionStorage');
check(unexpectedNetwork === 0 && allRequests.every(row => row.url.startsWith('/api/business-workspaces/custom-records/')), 'No provider/field URL or arbitrary endpoint was requested');
console.log(JSON.stringify({ ok: true, suite: 'custom-records-client', checks, agreedContract: true, noProviderCalls: true, noStorage: true, boundedResponse: true }));
