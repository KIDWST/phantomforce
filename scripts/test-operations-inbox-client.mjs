import assert from 'node:assert/strict';
import { createOperationsInboxClient, filterOperationsInbox, operationsSourceReadiness, operationsSourceUrl, renderOperationsInbox } from '../app/js/operations-inbox.js';

let checks = 0;
const check = (assertion) => { assertion(); checks++; };
check(() => assert.equal(operationsSourceUrl({ source: 'website-feedback', url: 'https://chicagoshots.com/reviews/' }), 'https://chicagoshots.com/reviews/'));
check(() => assert.equal(operationsSourceUrl({ source: 'website-feedback', url: 'https://other-business.example/reviews/' }), ''));
check(() => assert.equal(operationsSourceUrl({ source: 'website-feedback', url: 'javascript:alert(1)' }), ''));
const item = (id, extra = {}) => ({ id, tenantId: 'brand-a', source: 'manual', sourceLabel: 'Manual', kind: 'note', title: `Saved ${id}`, body: 'A real saved note', status: 'new', priority: 'normal', categoryId: 'general', version: 1, occurredAt: '2026-11-29T18:00:00Z', ...extra });
const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });
const payload = extra => ({ ok: true, tenant_id: 'brand-a', canManage: true, items: [], categories: [{ id: 'general', name: 'General', version: 1 }], sources: [], ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(extra = {}) {
  const current = { tenant: 'brand-a', token: 'fixture-token', sessionId: 'fixture-session' }, requests = [];
  const client = createOperationsInboxClient({ tenantId: current.tenant, getTenant: () => current.tenant, getToken: () => current.token, getSessionId: () => current.sessionId,
    fetcher: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })), ...extra });
  return { current, requests, client, resolve: (index, body, status) => requests[index].resolve(response(body, status)) };
}

{
  const f = fixture(), loading = f.client.load();
  check(() => assert.equal(f.requests[0].url, '/api/business-workspaces/inbox'));
  check(() => assert.equal(f.requests[0].options.method, 'GET'));
  check(() => assert.equal(f.requests[0].options.cache, 'no-store'));
  check(() => assert.equal(f.requests[0].options.headers['x-phantomforce-business'], 'brand-a'));
  check(() => assert.equal(f.requests[0].options.headers.Authorization, 'Bearer fixture-token'));
  f.resolve(0, payload({ items: [item('one')] }));
  const loaded = await loading;
  check(() => assert.equal(loaded.items[0].id, 'one'));
  f.client.destroy();
}

{
  const f = fixture(), loading = f.client.load();
  f.current.tenant = 'brand-b'; f.resolve(0, payload({ items: [item('old')] }));
  await assert.rejects(loading, error => error.name === 'AbortError'); checks++;
  await assert.rejects(f.client.createItem({ title: 'Late write' }), error => error.name === 'AbortError'); checks++;
  check(() => assert.equal(f.requests.length, 1, 'A stale form must not make a request for the newly selected brand.'));
  f.client.destroy();
}

{
  const f = fixture(), loading = f.client.load(); f.current.token = 'replacement-fixture-token';
  f.resolve(0, payload()); await assert.rejects(loading, error => error.name === 'AbortError'); checks++;
  f.client.destroy();
}

for (const foreign of [payload({ tenant_id: 'brand-b' }), payload({ items: [item('foreign', { tenantId: 'brand-b' })] }), payload({ item: item('foreign', { tenantId: 'brand-b' }) }), { ok: true, items: [] }]) {
  const f = fixture(), loading = f.client.load(); f.resolve(0, foreign);
  await assert.rejects(loading, /another workspace/); checks++; f.client.destroy();
}

{
  const f = fixture();
  const creating = f.client.createItem({ title: 'A question', categoryId: 'questions', kind: 'question', idempotencyKey: 'fixture-retry-identity' });
  check(() => assert.equal(f.requests[0].options.method, 'POST'));
  check(() => assert.equal(JSON.parse(f.requests[0].options.body).idempotencyKey, 'fixture-retry-identity'));
  f.resolve(0, payload({ item: item('created') })); await creating;
  const updating = f.client.updateItem('created/unsafe', { status: 'waiting', notes: 'Check actual customer request' }, 3);
  check(() => assert.equal(f.requests[1].url, '/api/business-workspaces/inbox/items/created%2Funsafe'));
  check(() => assert.deepEqual(JSON.parse(f.requests[1].options.body), { status: 'waiting', notes: 'Check actual customer request', expectedVersion: 3 }));
  f.resolve(1, payload({ item: item('created', { version: 4, status: 'waiting' }) })); await updating;
  check(() => assert.throws(() => f.client.updateItem('created', { status: 'resolved' }, 0), /Refresh this record/));
  const category = f.client.updateCategory('category-1', 'Client questions', 2);
  check(() => assert.equal(f.requests[2].url, '/api/business-workspaces/inbox/categories/category-1'));
  check(() => assert.deepEqual(JSON.parse(f.requests[2].options.body), { name: 'Client questions', expectedVersion: 2 }));
  f.resolve(2, payload({ category: { id: 'category-1', name: 'Client questions', version: 3 } })); await category;
  const syncing = f.client.sync();
  check(() => assert.equal(f.requests[3].url, '/api/business-workspaces/inbox/sync'));
  check(() => assert.equal(f.requests[3].options.method, 'POST'));
  f.resolve(3, payload()); await syncing; f.client.destroy();
}

for (const [status, expected] of [[409, /changed elsewhere/], [403, /Current workspace access/], [401, /Current workspace access/], [500, /could not be updated/]]) {
  const f = fixture(), loading = f.client.load(); f.resolve(0, { ok: false, error: 'Never expose private provider diagnostics' }, status);
  await assert.rejects(loading, expected); checks++; f.client.destroy();
}

{
  const f = fixture(), loading = f.client.load(); f.client.destroy();
  check(() => assert.equal(f.requests[0].options.signal.aborted, true));
  f.resolve(0, payload()); await assert.rejects(loading, error => error.name === 'AbortError'); checks++;
}

{
  const rows = [item('normal-newer', { occurredAt: '2026-11-29T20:00:00Z' }), item('urgent', { priority: 'high', source: 'website', categoryId: 'questions', status: 'waiting', author: 'Coach', notes: 'Venue concern' }), item('older', { body: 'Accessible parking question', categoryId: 'questions', status: 'resolved', occurredAt: '2026-11-28T18:00:00Z' })];
  check(() => assert.deepEqual(filterOperationsInbox(rows).map(row => row.id), ['urgent', 'normal-newer', 'older']));
  check(() => assert.deepEqual(filterOperationsInbox(rows, { priority: 'high', status: 'waiting', source: 'website', categoryId: 'questions', query: 'COACH' }).map(row => row.id), ['urgent']));
  check(() => assert.equal(filterOperationsInbox(rows, { query: 'venue concern' }).length, 1));
  check(() => assert.equal(filterOperationsInbox(rows, { query: 'parking' }).length, 1));
  check(() => assert.equal(filterOperationsInbox(rows, { status: 'new' }).length, 1));
  check(() => assert.equal(rows[0].id, 'normal-newer', 'Filtering must not mutate the source ordering.'));
}

{
  check(() => assert.equal(operationsSourceReadiness({ id: 'facebook', available: false, analyticsState: 'connected', connectionState: 'connected', inboxState: 'adapter_required' }).label, 'Inbox sync not available'));
  check(() => assert.equal(operationsSourceReadiness({ id: 'email', available: true, connectionState: 'connected', inboxState: 'partial' }).label, 'Partial inbox coverage'));
  check(() => assert.equal(operationsSourceReadiness({ id: 'instagram', connectionState: 'authorization_required', inboxState: 'not_configured' }).label, 'Connection needed'));
  check(() => assert.equal(operationsSourceReadiness({ id: 'website', available: true, inboxState: 'ready' }).state, 'ready'));
  for (const url of ['javascript:alert(1)', 'http://facebook.com/post/1', 'https://facebook.com.evil.example/post/1', 'https://user:pass@facebook.com/post/1', 'https://127.0.0.1/post/1', 'https://10.1.2.3/post/1', 'https://private.local/post/1']) {
    check(() => assert.equal(operationsSourceUrl({ source: 'facebook', url }), ''));
  }
  check(() => assert.equal(operationsSourceUrl({ source: 'manual', url: 'https://facebook.com/post/1' }), ''));
  check(() => assert.equal(operationsSourceUrl({ source: 'facebook', url: 'https://www.facebook.com/post/1' }), 'https://www.facebook.com/post/1'));
  check(() => assert.equal(operationsSourceUrl({ source: 'website', url: 'https://chicagoshots.com/#contact' }), 'https://chicagoshots.com/#contact'));
  check(() => assert.equal(operationsSourceUrl({ source: 'youtube-comments', url: 'https://www.youtube.com/watch?v=fixture&lc=comment-one' }), 'https://www.youtube.com/watch?v=fixture&lc=comment-one'));
}

// Exercise the actual mounted lifecycle without a browser or a production API.
{
  const root = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [], replaceChildren() { this.innerHTML = ''; } }, events = new EventTarget();
  let current = 'brand-a', requests = [];
  const controller = renderOperationsInbox(root, { getTenant: () => current, getToken: () => 'fixture', workspaceName: '<img src=x onerror=alert(1)>', eventTarget: events, renderDrafts() {}, fetcher: (url, options) => url === '/api/business-workspaces/mailboxes' ? Promise.resolve(response(payload({ mailboxes: [] }))) : new Promise(resolve => requests.push({ url, options, resolve })) });
  check(() => assert.match(root.innerHTML, /Loading this workspace/));
  requests[0].resolve(response(payload({ canManage: false, items: [item('one', { title: '<script>bad()</script>', body: '<img src=x onerror=alert(1)>' })], sources: [{ id: 'facebook', label: 'Facebook', available: false, analyticsState: 'connected', connectionState: 'connected', inboxState: 'adapter_required', detail: 'Analytics only; no comment sync.' }] })));
  await tick();
  check(() => assert.match(root.innerHTML, /&lt;script&gt;bad/));
  check(() => assert.doesNotMatch(root.innerHTML, /<script>|<img src=x/));
  check(() => assert.match(root.innerHTML, /Inbox sync not available/));
  check(() => assert.match(root.innerHTML, /Email drafts and approved sending/));
  check(() => assert.doesNotMatch(root.innerHTML, /data-oi-add|data-oi-triage|data-oi-new-category/, 'A read-only member cannot see mutation controls.'));
  const late = controller.refresh(); current = 'brand-b'; events.dispatchEvent(new Event('pf:business-switch-start'));
  check(() => assert.equal(root.innerHTML, '', 'Switching clears the previous workspace message surface immediately.'));
  requests[1].resolve(response(payload({ items: [item('late')] }))); await late;
  check(() => assert.equal(root.innerHTML, '', 'Late inbox data cannot repaint after a business switch.'));
}

// A source sync's real partial/error result must survive its completion. A fresh
// GET only knows saved authorization metadata and cannot replace that receipt.
{
  let clickSync;
  const syncButton = { addEventListener(name, callback) { if (name === 'click') clickSync = callback; } };
  const root = { isConnected: true, innerHTML: '', querySelector(selector) { return selector === '[data-oi-sync]' ? syncButton : null; }, querySelectorAll: () => [], replaceChildren() { this.innerHTML = ''; } };
  const requests = [];
  const controller = renderOperationsInbox(root, { getTenant: () => 'brand-a', getToken: () => 'fixture', eventTarget: new EventTarget(), fetcher: (url, options) => url === '/api/business-workspaces/mailboxes' ? Promise.resolve(response(payload({ mailboxes: [] }))) : new Promise(resolve => requests.push({ url, options, resolve })) });
  requests[0].resolve(response(payload({ canManage: true }))); await tick();
  clickSync();
  check(() => assert.equal(requests[1].options.method, 'POST'));
  requests[1].resolve(response(payload({ canManage: true, sources: [{ id: 'youtube-comments', label: 'YouTube comments', available: true, inboxState: 'partial', detail: 'Reply pagination reached its bounded limit.' }] })));
  await tick(); await tick();
  check(() => assert.equal(requests.length, 2, 'Completing sync must consume its snapshot, not replace it with metadata-only GET.'));
  check(() => assert.match(root.innerHTML, /Reply pagination reached its bounded limit/));
  check(() => assert.match(root.innerHTML, /Partial inbox coverage/));
  controller.destroy();
}

console.log(JSON.stringify({ ok: true, suite: 'operations-inbox-client', checks, tenantBoundRequests: true, staleResponsesRejected: true, optimisticVersioning: true, sourceCoverageHonest: true, syncDiagnosticsRetained: true, safeLinks: true, noInboxFallback: true }));
