import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createMetricoolPublisherClient, parseMetricoolPublisherStatus, canonicalPublisherDraft } from '../app/js/metricool-publisher-client.js';
import { createContentDraft } from '../app/js/content-draft-variants.js';
import { draftTimeInZone, draftTimeToIso } from '../app/js/content-draft-composer.js';
let checks = 0;
const equal = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };
const rejects = async (promise, pattern) => { await assert.rejects(promise, pattern); checks++; };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture() {
  const events = new EventTarget(), state = { tenant: 'client-chicagoshots', token: 'synthetic-token', session: 'synthetic-session', identity: { userId: 'synthetic-owner', role: 'owner' }, origin: 'https://app.phantomforce.online', active: true };
  const status = { ok: true, tenant_id: state.tenant, canManage: true, connection: { version: 0, state: 'disconnected', pending: false, brands: [], selectedBrand: null, accounts: [], capabilities: { supported: false, networks: [], formats: {} }, quota: { used: null, limit: null } }, submissions: [], savedDrafts: [] };
  let handler = async () => new Response(JSON.stringify(status)), invalidations = 0; const calls = [];
  const client = createMetricoolPublisherClient({ getTenant: () => state.tenant, getToken: () => state.token, getSessionId: () => state.session, getIdentity: () => state.identity,
    isActive: () => state.active, eventTarget: events, windowObject: { location: { get origin() { return state.origin; } } }, onInvalidate: () => { invalidations++; }, fetcher: async (url, options) => { calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined }); return handler(url, options); } });
  return { state, status, calls, client, events, setHandler: next => { handler = next; }, get invalidations() { return invalidations; } };
}
{
  const f = fixture(); equal((await f.client.status()).connection.state, 'disconnected');
  equal(f.calls[0].options.headers['x-phantomforce-business'], f.state.tenant); equal(f.calls[0].options.headers.Authorization, 'Bearer synthetic-token'); equal(f.calls[0].options.headers['x-phantomforce-session'], 'synthetic-session');
  equal(f.calls[0].options.cache, 'no-store');
  await f.client.start(7); equal(f.calls.at(-1).body, { expectedVersion: 7 });
  await f.client.complete('a'.repeat(43), 'b'.repeat(43), 'synthetic-code'); equal(Object.keys(f.calls.at(-1).body).sort(), ['attemptId', 'code', 'state']);
  await f.client.cancel(8); equal(f.calls.at(-1).url.endsWith('/cancel'), true);
  await f.client.disconnect(9); equal(f.calls.at(-1).url.endsWith('/disconnect'), true);
  equal(f.calls.some(c => c.url.includes('/metricool/') && !c.url.includes('publisher')), false, 'No analytics grant is mutated.');
  f.client.destroy();
}
{
  const f = fixture(), draft = createContentDraft({ campaignId: 'saved-plan:synthetic-1', thumbnailUrl: 'data:image/png;base64,PRIVATE_FIXTURE', authorization: 'NEVER_FORWARD', shared: { caption: 'Actual draft' } });
  const wire = canonicalPublisherDraft(draft); equal(Object.keys(wire).sort(), ['campaignId', 'createdAt', 'id', 'networks', 'revision', 'schemaVersion', 'shared', 'updatedAt']); equal(wire.campaignId, 'saved-plan:synthetic-1');
  await f.client.saveDraft(draft.id, 3, draft); equal(f.calls[0].body.expectedRevision, 3); equal(JSON.stringify(f.calls[0].body).includes('PRIVATE_FIXTURE'), false); equal(JSON.stringify(f.calls[0].body).includes('NEVER_FORWARD'), false);
  equal(f.calls.some(c => c.url.endsWith('/schedule')), false, 'Saving never schedules.'); f.client.destroy();
}
{
  const f = fixture(), draft = createContentDraft({ campaignId: 'saved-plan:synthetic-2', shared: { caption: 'Reviewed post' } });
  await f.client.review(5, { draftId: draft.id, targets: [] }, draft.campaignId);
  equal(f.calls[0].body.campaign_id, 'saved-plan:synthetic-2');
  equal(JSON.stringify(f.calls[0].body.draft).includes(draft.campaignId), false, 'Campaign attribution stays out of the post payload.');
  equal(f.calls.some(c => c.url.endsWith('/schedule')), false, 'Review does not schedule.'); f.client.destroy();
}
{
  const f = fixture(); await f.client.deleteDraft('synthetic-saved-draft', 4);
  equal(f.calls[0].url, '/api/business-workspaces/metricool-publisher/drafts/delete');
  equal(f.calls[0].body, { draftId: 'synthetic-saved-draft', expectedRevision: 4 });
  equal(f.calls.some(call => /schedule|disconnect/.test(call.url)), false, 'Removing a working draft does not cancel remote posts or disconnect a grant.');
  f.client.destroy();
}
for (const mutate of [f => { f.state.tenant = 'another'; }, f => { f.state.token = 'different'; }, f => { f.state.session = 'different'; }, f => { f.state.identity.role = 'member'; }, f => { f.state.active = false; }]) {
  const f = fixture(), held = deferred(); f.setHandler(() => held.promise); const pending = f.client.status(); mutate(f); held.resolve(new Response(JSON.stringify(f.status))); await rejects(pending, /changed/); f.client.destroy();
}
{
  const f = fixture(), body = deferred(); f.setHandler(() => ({ ok: true, status: 200, text: () => body.promise })); const pending = f.client.status(); await Promise.resolve(); await Promise.resolve(); f.state.identity.userId = 'different-user'; body.resolve(JSON.stringify(f.status)); await rejects(pending, /changed/); f.client.destroy();
}
for (const code of [401, 403]) {
  const f = fixture(); f.setHandler(() => new Response('{"ok":false}', { status: code })); await rejects(f.client.status(), /cannot manage/); equal(f.invalidations, 1); f.client.destroy();
}
for (const code of [401, 403]) {
  const f = fixture();
  f.setHandler(() => new Response('<html>Proxy denied access</html>', { status: code, headers: { 'content-type': 'text/html' } }));
  await rejects(f.client.status(), /cannot manage/); equal(f.invalidations, 1, 'HTML denial clears private state.'); f.client.destroy();
}
for (const code of [401, 403]) {
  const f = fixture(); let cancelled = 0, bodyReads = 0;
  f.setHandler(() => ({ status: code, ok: false, body: { cancel: async () => { cancelled++; }, getReader: () => { bodyReads++; throw new Error('Denied body must not be read.'); } } }));
  await rejects(f.client.status(), /cannot manage/); equal(f.invalidations, 1); equal(cancelled, 1); equal(bodyReads, 0, 'Denial never waits for an unavailable body.'); f.client.destroy();
}
for (const code of [401, 403]) {
  const f = fixture(), held = deferred();
  f.setHandler(() => held.promise); const pending = f.client.status(); f.state.tenant = 'another';
  held.resolve(new Response('<html>Old workspace denial</html>', { status: code }));
  await rejects(pending, /changed/); equal(f.invalidations, 0, 'An old scope denial cannot purge the new workspace.'); f.client.destroy();
}
{
  const f = fixture(); f.state.origin = 'https://admin.phantomforce.online'; await rejects(f.client.start(0), /app workspace/); await rejects(f.client.saveDraft('x', 0, createContentDraft()), /app workspace/); equal(f.calls.length, 0); f.client.destroy();
}
{
  const f = fixture(); f.status.canManage = false; equal((await f.client.status()).canManage, false); f.client.destroy();
}
{
  const f = fixture(); f.setHandler(() => new Response(JSON.stringify({ ...f.status, tenant_id: 'another' }))); await rejects(f.client.status(), /verified/); f.client.destroy();
}
{
  const f = fixture(); f.setHandler(() => new Response('x'.repeat(1024 * 1024 + 1))); await rejects(f.client.status(), /verified/); f.client.destroy();
}
{
  const f = fixture(); const valid = { authorizationUrl: 'https://app.metricool.com/oauth/authorize?state=' + 's'.repeat(43), state: 's'.repeat(43), attemptId: 'a'.repeat(43) };
  equal(f.client.assertAuthorization(valid), valid.authorizationUrl);
  for (const url of ['https://evil.invalid/oauth/authorize', 'http://app.metricool.com/oauth/authorize', 'https://app.metricool.com/elsewhere', 'https://app.metricool.com/oauth/authorize#token']) { assert.throws(() => f.client.assertAuthorization({ ...valid, authorizationUrl: url })); checks++; } f.client.destroy();
}
equal(draftTimeInZone('2026-12-06T00:30:00.000Z', 'America/Chicago'), '2026-12-05T18:30');
equal(draftTimeToIso('2026-12-05T18:30', 'America/Chicago'), '2026-12-06T00:30:00.000Z');
for (const value of ['2027-03-14T02:30', '2027-11-07T01:30']) { assert.throws(() => draftTimeToIso(value, 'America/Chicago'), /clocks|exist/); checks++; }
{
  const source = readFileSync(new URL('../app/js/metricool-publisher-callback.js', import.meta.url), 'utf8'), html = readFileSync(new URL('../app/metricool-publisher-callback.html', import.meta.url), 'utf8');
  const messages = [], order = [], status = {};
  vm.runInNewContext(source, { URLSearchParams, location: { search: '?state=' + 's'.repeat(43) + '&code=synthetic-code', pathname: '/app/metricool-publisher-callback.html', origin: 'https://app.phantomforce.online' }, history: { replaceState(_a, _b, url) { order.push('clear'); equal(url, '/app/metricool-publisher-callback.html'); } }, document: { querySelector: () => status }, window: { opener: { postMessage(data, origin) { order.push('send'); messages.push({ data, origin }); } } } });
  equal(order, ['clear', 'send']); equal(messages[0].data.type, 'phantomforce:metricool-publisher:callback'); equal(messages[0].origin, 'https://app.phantomforce.online'); equal(html.includes('name="referrer" content="no-referrer"'), true); equal(/fetch\(|localStorage|sessionStorage|console\./.test(source), false);
}
console.log(`Metricool publisher client: ${checks} checks passed (synthetic native responses; no provider or real account).`);
