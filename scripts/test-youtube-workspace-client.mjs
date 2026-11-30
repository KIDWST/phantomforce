import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createYouTubeWorkspaceClient, createYouTubePopupFlow, YOUTUBE_CALLBACK_PROTOCOL } from '../app/js/youtube-workspace-client.js';
const recordId = 'A'.repeat(43), attemptId = 'B'.repeat(43), state = 'C'.repeat(43), tenant = 'hot-flash-docs';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const equal = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture() {
  const scope = { tenant, token: 'fixture-token', session: 'fixture-session' }, requests = [], events = new EventTarget(); let invalidated = 0;
  const client = createYouTubeWorkspaceClient({ tenantId: tenant, getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, eventTarget: events,
    onInvalidate: () => invalidated++, fetcher: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })) });
  return { scope, requests, events, client, invalidated: () => invalidated };
}
{
  const f = fixture(), loading = f.client.load();
  equal(f.requests[0].url, '/api/business-workspaces/youtube', 'Native YouTube uses its workspace endpoint');
  check(f.requests[0].options.cache === 'no-store' && f.requests[0].options.headers['x-phantomforce-business'] === tenant && f.requests[0].options.headers.Authorization === 'Bearer fixture-token', 'Requests capture private workspace/login and never cache');
  f.requests[0].resolve(response({ ok: true, tenant_id: tenant, records: [] })); await loading;
  const syncing = f.client.sync({ recordId, version: 4 }); equal(JSON.parse(f.requests[1].options.body), { expectedConnectionVersion: 4 }, 'Manual sync sends only the exact record version');
  f.requests[1].resolve(response({ ok: true, tenant_id: tenant, recordId, connectionVersion: 4 })); await syncing; f.client.destroy();
}
for (const shape of [{ tenant_id: 'gridiron-queens' }, { recordId: 'D'.repeat(43) }, { connectionVersion: 7 }]) {
  const f = fixture(), reading = f.client.comments({ recordId, version: 4 });
  f.requests[0].resolve(response({ ok: true, tenant_id: tenant, recordId, connectionVersion: 4, ...shape })); await assert.rejects(reading); checks++; f.client.destroy();
}
for (const field of ['tenant', 'token', 'session']) {
  const f = fixture(), reading = f.client.load(); f.scope[field] = 'changed'; f.requests[0].resolve(response({ ok: true, tenant_id: tenant, records: [] }));
  await assert.rejects(reading, error => error.name === 'AbortError'); checks++; check(f.invalidated() === 1, 'Stale workspace/login destroys private client state'); f.client.destroy();
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(), reading = f.client.load(); f.events.dispatchEvent(new Event(event)); check(f.requests[0].options.signal.aborted, 'Scope events abort native YouTube requests');
  f.requests[0].resolve(response({ ok: true, tenant_id: tenant })); await assert.rejects(reading); checks++; f.client.destroy();
}
for (const status of [400, 401, 403, 404, 409, 429, 503]) {
  const f = fixture(), reading = f.client.load(); f.requests[0].resolve(response({ ok: false, code: 'fixture_error', error: 'private-provider-token' }, status));
  await assert.rejects(reading, error => error.status === status && !error.message.includes('private-provider')); checks++; f.client.destroy();
}
{
  const f = fixture(), request = f.client.disconnect({ recordId, version: 4 });
  f.requests[0].resolve(response({ ok: true, tenant_id: tenant, recordId, connectionVersion: 5, disconnected: true, providerRevoked: false, connection: null })); await request; checks++; f.client.destroy();
}
function popupFixture(extra = {}) {
  const listeners = new Set(), calls = { complete: [], cancel: [], status: [] }; let active = true;
  const popup = { closed: false, location: { replace(url) { popup.url = url; } }, close() { popup.closed = true; } };
  const windowObject = { location: { origin: 'https://app.example.test' }, open: () => popup, addEventListener: (_name, listener) => listeners.add(listener), removeEventListener: (_name, listener) => listeners.delete(listener) };
  const start = { ok: true, tenant_id: tenant, recordId, attemptId, attemptVersion: 9, connectionVersion: 4, authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`,
    callbackOrigin: windowObject.location.origin, expiresAt: Date.now() + 30000, completionMode: 'authenticated_opener' };
  const receipt = { ok: true, tenant_id: tenant, recordId, attemptId, attemptVersion: 9, connectionVersion: 5, received: true, connection: { recordId, version: 5, sendReady: false } };
  const client = { active: () => active, start: async () => start, complete: async value => { calls.complete.push(value); return receipt; },
    cancel: async (...args) => { calls.cancel.push(args); }, attemptStatus: async (...args) => { calls.status.push(args); return receipt; }, ...extra };
  const flow = createYouTubePopupFlow({ client, windowObject, wait: async () => {} });
  const emit = overrides => { const event = { source: popup, origin: windowObject.location.origin, data: { protocol: YOUTUBE_CALLBACK_PROTOCOL, type: 'authorization_response', state, code: 'fixture-code' }, ...overrides }; for (const listener of [...listeners]) void listener(event); };
  return { listeners, calls, popup, windowObject, client, flow, start, receipt, emit, deactivate: () => { active = false; } };
}
{
  const f = popupFixture(), connecting = f.flow.connect({ recordId, expectedConnectionVersion: 4 }); await tick();
  check(f.popup.url.includes('accounts.google.com'), 'Popup navigates only after verified start scope');
  f.emit({ origin: 'https://other.example.test' }); f.emit({ source: {} }); f.emit({ data: { protocol: YOUTUBE_CALLBACK_PROTOCOL, type: 'authorization_response', state: 'D'.repeat(43), code: 'fixture-code' } });
  f.emit({ data: { protocol: 'foreign-callback', type: 'authorization_response', state, code: 'fixture-code' } }); await tick(); equal(f.calls.complete.length, 0, 'Wrong origin/source/state/protocol cannot complete YouTube');
  f.emit(); const receipt = await connecting; equal(receipt, f.receipt, 'Exact authenticated installed receipt completes the popup');
  equal(f.calls.complete[0], { recordId, attemptId, attemptVersion: 9, expectedConnectionVersion: 4, code: 'fixture-code', state }, 'Code exchange is bound to exact record and attempt');
  f.emit(); equal(f.calls.complete.length, 1, 'Duplicate callback cannot exchange a code twice'); check(f.listeners.size === 0 && f.popup.closed, 'Completed popup releases its window listener');
}
{
  const f = popupFixture(), connecting = f.flow.connect({ recordId, expectedConnectionVersion: 4 }); await tick();
  f.emit({ data: { protocol: YOUTUBE_CALLBACK_PROTOCOL, type: 'authorization_response', state, error: 'access_denied' } }); await assert.rejects(connecting); checks++;
  equal(f.calls.cancel, [[recordId, attemptId, 9]], 'Denied Google consent cancels only its unaccepted scoped attempt'); equal(f.calls.complete.length, 0, 'Consent denial never invokes code exchange');
}
{
  const f = popupFixture(), connecting = f.flow.connect({ recordId, expectedConnectionVersion: 4 }); await tick(); f.flow.destroy();
  await assert.rejects(connecting); checks++; equal(f.calls.cancel, [[recordId, attemptId, 9]], 'Destroy before acceptance cancels exact pending authorization');
}
{
  let f; f = popupFixture({ complete: async value => { f.calls.complete.push(value); f.popup.closed = true; return { pending: true }; } });
  const connecting = f.flow.connect({ recordId, expectedConnectionVersion: 4 }); await tick(); f.emit(); await connecting;
  equal(f.calls.status, [[recordId, attemptId, 9]], 'Accepted processing polls authenticated exact attempt status'); equal(f.calls.complete.length, 1, 'Pending install never repeats code exchange'); equal(f.calls.cancel.length, 0, 'Accepted popup close cannot cancel an in-progress exchange');
}
{
  let finish, f; f = popupFixture({ complete: value => { f.calls.complete.push(value); return new Promise(resolve => { finish = resolve; }); } });
  const connecting = f.flow.connect({ recordId, expectedConnectionVersion: 4 }); await tick(); f.emit(); await tick(); f.deactivate(); finish(f.receipt);
  await assert.rejects(connecting, error => error.name === 'AbortError'); checks++; check(f.listeners.size === 0, 'Workspace change rejects delayed installed receipt and releases listener');
}
const source = readFileSync(new URL('../app/js/youtube-workspace-client.js', import.meta.url), 'utf8');
check(!/localStorage\.|sessionStorage\.|indexedDB\.|\bconsole\./u.test(source), 'YouTube client contains no browser persistence or logging');
console.log(JSON.stringify({ ok: true, suite: 'youtube-workspace-client', checks, syntheticTransportOnly: true, scopeBound: true }));
