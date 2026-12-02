// Isolated real clients/feed plus a tiny DOM adapter: no browser or network.
import assert from 'node:assert/strict';
import { createGmailMailboxFeed, renderMailboxCoverage, renderMailboxDetail } from '../app/js/gmail-mailbox-inbox.js';
import { renderOperationsInbox } from '../app/js/operations-inbox.js';
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (actual, message) => { assert.ok(actual, message); checks++; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const mailbox = name => ({ id: 'mailbox-' + name, recordId: name.repeat(43), version: 2, address: name + '@example.test', displayName: 'Mailbox ' + name,
  status: 'connected', syncReady: true, access: { read: true, sync: true, triage: true } });
const A = mailbox('a'), B = mailbox('b'), C = mailbox('c'), at = '2026-12-02T18:00:00Z';
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => structuredClone(body) });
const bad = status => response({ ok: false, code: 'PRIVATE_PROVIDER_DIAGNOSTIC', error: 'PRIVATE_BODY_NEVER_DISPLAY' }, status);
function page(row, { cursor = null, cacheRevision = 4, itemId = 'same-provider-message', body = 'Private body ' + row.id } = {}) {
  return { ok: true, tenant_id: 'brand-a', connectionId: row.id, recordId: row.recordId, connectionVersion: row.version, cacheRevision,
    categories: [{ id: row.id, name: 'Category ' + row.id }], page: { nextCursor: cursor }, sync: { committedAt: at }, items: [{ id: itemId, version: 3,
      subject: 'Subject ' + row.id, body, bodyState: 'plain', headers: { from: row.address }, labels: [], occurredAt: at,
      triage: { status: 'new', priority: 'normal', categoryId: row.id, notes: 'Private triage ' + row.id, assignee: '' } }] };
}
function fixture(initial = [A, B]) {
  const model = { rows: structuredClone(initial), list: null, read: null, sync: null, triage: null, lists: 0 }, calls = [], events = new EventTarget(),
    scope = { tenant: 'brand-a', token: 'fixture-login', session: 'fixture-session' };
  const options = { tenantId: 'brand-a', getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, eventTarget: events,
    fetcher: async (url, init) => {
      const parsed = new URL(url, 'https://fixture.invalid'), method = init.method || 'GET', call = { path: parsed.pathname, cursor: parsed.searchParams.get('cursor'), method,
        body: init.body ? JSON.parse(init.body) : null, signal: init.signal }; calls.push(call);
      if (parsed.pathname === '/api/business-workspaces/inbox') return response({ ok: true, tenant_id: 'brand-a', canManage: true, items: [], categories: [], sources: [] });
      if (parsed.pathname === '/api/business-workspaces/mailboxes') {
        const index = ++model.lists;
        return model.list ? model.list(index) : response({ ok: true, tenant_id: 'brand-a', mailboxes: model.rows, readiness: { state: 'ready' } });
      }
      const id = decodeURIComponent(parsed.pathname.split('/')[4]), row = model.rows.find(value => value.id === id) || initial.find(value => value.id === id);
      if (parsed.pathname.endsWith('/messages')) return model.read ? model.read(row, call) : response(page(row));
      if (parsed.pathname.endsWith('/sync')) return model.sync ? model.sync(row, call) : response({ ok: true, tenant_id: 'brand-a', connectionId: row.id, recordId: row.recordId, connectionVersion: row.version });
      if (parsed.pathname.endsWith('/triage')) return model.triage ? model.triage(row, call) : response({ ok: true, tenant_id: 'brand-a', connectionId: row.id, recordId: row.recordId, connectionVersion: row.version });
      throw new Error('Unexpected isolated request: ' + parsed.pathname);
    } };
  const feed = createGmailMailboxFeed(options);
  return { model, calls, events, scope, options, feed, close: () => feed.destroy() };
}
const ids = feed => feed.state.descriptors.map(item => item.mailboxRef.connectionId).sort();
const privateEmpty = feed => {
  equal(feed.state.descriptors, [], 'No private descriptors survive'); equal(feed.state.mailboxes, [], 'No mailbox identity survives');
  equal(feed.state.pages.size, 0, 'No private bodies/cursors survive'); equal(feed.state.categories, [], 'No categories survive');
  equal(feed.state.drafts.size, 0, 'No private conflict edits survive');
};

for (const status of [403, 404, 409, 500]) {
  const f = fixture();
  f.model.read = row => row.id === B.id ? bad(status) : response(page(row));
  await f.feed.load();
  equal(f.model.lists, 2, 'An account read failure requires a final scoped metadata fence');
  equal(ids(f.feed), [A.id], 'A remains readable after an independent B read failure');
  equal(f.feed.state.status, 'partial', 'Account failure reports partial coverage');
  equal(f.feed.state.pages.has(B.id), false, 'B has no body, cursor or triage snapshot');
  equal(f.feed.state.categories.map(row => row.id), [A.id], 'Failed B categories are not retained');
  ok(renderMailboxCoverage(f.feed).includes('Some mailbox requests did not complete'), 'Partial coverage is visible');
  ok(!renderMailboxCoverage(f.feed).includes('PRIVATE_'), 'Provider diagnostics never enter coverage'); f.close();
}
for (const replacement of [[], [B], [{ ...A, version: 3 }, B], [{ ...A, recordId: 'z'.repeat(43) }, B], [{ ...A, access: { read: false } }, B]]) {
  const f = fixture();
  f.model.read = row => { if (row.id === B.id) { f.model.rows = structuredClone(replacement); return bad(403); } return response(page(row)); };
  await f.feed.load();
  equal(f.feed.state.descriptors.length, 0, 'A response is discarded if fresh metadata removes or changes its authority');
  equal(f.feed.state.pages.size, 0, 'No old-version A snapshot remains in private state'); f.close();
}
{
  const f = fixture();
  f.model.read = row => { if (row.id === B.id) { f.model.rows = [A]; return bad(403); } return response(page(row)); };
  await f.feed.load();
  equal(ids(f.feed), [A.id], 'Fresh metadata can retain A while hiding denied B');
  equal(f.feed.state.mailboxes.map(row => row.id), [A.id], 'Denied B has no address-bearing row');
  ok(!renderMailboxCoverage(f.feed).includes(B.address), 'Denied B address is absent from the coverage DOM'); f.close();
}
for (const status of [401, 403, 500]) {
  const f = fixture(); f.model.read = row => row.id === B.id ? bad(403) : response(page(row));
  f.model.list = index => index === 1 ? response({ ok: true, tenant_id: 'brand-a', mailboxes: [A, B] }) : bad(status);
  await f.feed.load(); privateEmpty(f.feed); equal(f.feed.state.status, 'error', 'Failed authority metadata clears all private state'); f.close();
}
{
  const f = fixture(), waiting = deferred(); f.model.read = row => row.id === B.id ? waiting.promise : response(page(row));
  const loading = f.feed.load(); await tick(); waiting.resolve(bad(401)); await loading;
  privateEmpty(f.feed); equal(f.feed.state.error, 'Sign in again to open Mail.', '401 is a global authentication failure'); f.close();
}
{
  const f = fixture([A, B, C]), waiting = deferred(); f.model.read = row => row.id === B.id ? bad(401) : row.id === C.id ? waiting.promise : response(page(row));
  const loading = f.feed.load(); await tick(); privateEmpty(f.feed);
  ok(f.calls.find(call => call.path.includes(C.id)).signal.aborted, 'Global401 aborts outstanding sibling requests immediately');
  waiting.resolve(response(page(C))); await loading; privateEmpty(f.feed); f.close();
}
{
  const f = fixture(); await f.feed.load();
  equal(new Set(f.feed.state.descriptors.map(item => item.id)).size, 2, 'Same provider message ID remains distinct across mailboxes');
  const refs = f.feed.state.descriptors.map(item => item.mailboxRef);
  ok(refs.every(ref => ref.itemId === 'same-provider-message') && refs[0].connectionId !== refs[1].connectionId, 'Triage references retain exact account identity'); f.close();
}
for (const status of [403, 500]) {
  const f = fixture(); f.model.read = (row, call) => call.cursor ? bad(status) : response(page(row, { cursor: 'private-cursor-' + row.id }));
  await f.feed.load(); await f.feed.more(f.feed.state.mailboxes.find(row => row.id === B.id));
  equal(ids(f.feed), [A.id], 'Pagination failure preserves current A and purges B');
  equal(f.feed.state.pages.has(B.id), false, 'B pagination cursor/body/triage are removed');
  equal(f.feed.state.failures.get(B.id).operation, 'pagination', 'Pagination failure stays distinguishable');
  equal(f.model.lists, 2, 'Pagination failure rechecks current metadata'); f.close();
}
{
  const f = fixture(); f.model.read = (row, call) => response(page(row, { cursor: call.cursor ? null : 'cursor', itemId: call.cursor ? 'next-message' : 'same-provider-message' }));
  await f.feed.load(); await f.feed.more(f.feed.state.mailboxes[0]);
  equal(ids(f.feed), [A.id, A.id, B.id], 'Successful pagination appends only the exact mailbox');
  equal(f.feed.state.pages.get(A.id).nextCursor, null, 'Completed account pagination consumes its cursor'); f.close();
}
{
  const f = fixture([A, B, C]); await f.feed.load(); f.model.sync = row => row.id === B.id ? bad(500) : response({ ok: true, tenant_id: 'brand-a', connectionId: row.id, recordId: row.recordId, connectionVersion: row.version });
  await f.feed.syncAll();
  equal(f.calls.filter(call => call.path.endsWith('/sync')).map(call => call.path.split('/')[4]), [A.id, B.id, C.id], 'Sync all reaches C after B fails');
  equal(ids(f.feed), [A.id, B.id, C.id], 'A fresh authorized GET can show saved B mail after its sync fails');
  equal(f.feed.state.failures.get(B.id).operation, 'sync', 'A successful saved-mail GET does not erase the sync failure');
  ok(renderMailboxCoverage(f.feed).includes('Sync did not complete.') && renderMailboxCoverage(f.feed).includes('Showing saved mail'), 'Cached B display never claims the sync completed'); f.close();
}
{
  const f = fixture([A, B, C]); await f.feed.load(); f.model.sync = row => row.id === B.id ? bad(403) : response({ ok: true, tenant_id: 'brand-a', connectionId: row.id, recordId: row.recordId, connectionVersion: row.version });
  f.model.read = row => row.id === B.id ? bad(403) : response(page(row)); await f.feed.syncAll();
  equal(ids(f.feed), [A.id, C.id], 'Failed B sync plus read never removes A/C'); equal(f.feed.state.pages.has(B.id), false, 'Unreadable B is purged after sync'); f.close();
}
{
  const f = fixture(); await f.feed.load(); const b = f.feed.state.descriptors.find(item => item.mailboxRef.connectionId === B.id);
  f.model.triage = () => bad(403); await f.feed.triage(b.mailboxRef, { notes: 'Attempted B edit' });
  equal(ids(f.feed), [A.id], 'Failed B triage purges B while preserving authorized A');
  equal(f.feed.state.failures.get(B.id).operation, 'triage', 'Triage failure remains explicit');
  equal(f.calls.filter(call => call.method === 'PATCH').map(call => call.path.split('/')[4]), [B.id], 'Triage targets B despite identical provider message IDs'); f.close();
}
{
  const f = fixture(); await f.feed.load(); const b = f.feed.state.descriptors.find(item => item.mailboxRef.connectionId === B.id);
  f.model.triage = () => bad(409); await f.feed.triage(b.mailboxRef, { notes: 'My unsaved B edit', priority: 'high' });
  const current = f.feed.state.descriptors.find(item => item.mailboxRef.connectionId === B.id), draft = f.feed.state.drafts.get(current.id);
  equal(ids(f.feed), [A.id, B.id], '409 can display newly authorized saved B mail alongside A');
  equal(draft.changes.notes, 'My unsaved B edit', 'CAS conflict preserves only the targeted attempted patch');
  const html = renderMailboxDetail(current, f.feed.state.categories, false, draft);
  ok(html.includes('This mailbox changed') && html.includes('Latest saved triage') && html.includes('Private triage ' + B.id), 'Conflict review shows the freshly saved values');
  ok(html.includes('My unsaved B edit') && html.includes('data-gm-review-conflict') && /disabled>Save mail triage/u.test(html), 'Draft stays visible behind an explicit review gate');
  const patches = f.calls.filter(call => call.method === 'PATCH').length;
  await assert.rejects(f.feed.triage(current.mailboxRef, { notes: 'Retry without review' }), /Review the latest/); checks++;
  equal(f.calls.filter(call => call.method === 'PATCH').length, patches, 'Unreviewed conflict cannot issue another write');
  f.feed.reviewConflict(current.mailboxRef); f.feed.updateConflict(current.mailboxRef, { notes: 'Reviewed B edit' });
  equal(f.feed.state.drafts.get(current.id).changes.notes, 'Reviewed B edit', 'Further editing updates the memory-only conflict draft');
  f.model.read = row => response(page(row, { cacheRevision: 5 })); await f.feed.load();
  equal(f.feed.state.drafts.get(current.id).reviewed, false, 'A newer saved snapshot requires conflict review again');
  f.feed.reviewConflict(current.mailboxRef); equal(f.feed.state.drafts.get(current.id).reviewed, false, 'A stale UI reference cannot review a newer snapshot');
  const newer = f.feed.state.descriptors.find(item => item.id === current.id); f.feed.reviewConflict(newer.mailboxRef);
  f.model.triage = null; await f.feed.triage(newer.mailboxRef, { notes: 'Reviewed B edit' });
  equal(f.feed.state.drafts.size, 0, 'Verified successful retry removes the conflict draft'); f.close();
}
{
  const f = fixture(); await f.feed.load(); const b = f.feed.state.descriptors.find(item => item.mailboxRef.connectionId === B.id);
  f.model.triage = () => { f.model.rows = [A, { ...B, access: { read: true, triage: false } }]; return bad(409); };
  await f.feed.triage(b.mailboxRef, { notes: 'Must not retain after lost triage access' });
  equal(f.feed.state.drafts.size, 0, 'Fresh triage permission loss purges the attempted conflict patch');
  ok(!renderMailboxCoverage(f.feed).includes('edits are kept'), 'Permission loss does not claim that a private draft remains available'); f.close();
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(); await f.feed.load(); f.events.dispatchEvent(new Event(event)); privateEmpty(f.feed); equal(f.feed.active(), false, 'Scope invalidation disables the feed'); f.close();
}
for (const property of ['tenant', 'token', 'session']) {
  const f = fixture(), wait = deferred(); f.model.read = row => row.id === B.id ? wait.promise : response(page(row));
  const loading = f.feed.load(); await tick(); f.scope[property] = 'replacement'; wait.resolve(response(page(B))); await loading;
  privateEmpty(f.feed); equal(f.feed.active(), false, 'Changed scope cannot publish a late mailbox'); f.close();
}
{
  const f = fixture(), wait = deferred(); let delayed = true;
  f.model.read = row => row.id === B.id && delayed ? wait.promise : response(page(row));
  const old = f.feed.load(); await tick(); delayed = false; f.model.rows = [A]; await f.feed.load(); wait.resolve(response(page(B))); await old;
  equal(ids(f.feed), [A.id], 'Older load completion cannot restore removed B'); equal(f.feed.state.mailboxes.map(row => row.id), [A.id], 'Generation fence preserves the newer account inventory'); f.close();
}
{
  const f = fixture(); f.model.read = (row, call) => response(page(row, { cursor: 'cursor-' + row.id })); await f.feed.load();
  const wait = deferred(); f.model.read = (row, call) => call.cursor ? wait.promise : response(page(row));
  const old = f.feed.more(f.feed.state.mailboxes.find(row => row.id === B.id)); await tick(); f.model.rows = [A]; await f.feed.load();
  wait.resolve(response(page(B, { itemId: 'late-private-message' }))); await old;
  equal(ids(f.feed), [A.id], 'Older pagination cannot restore B after refresh'); equal(f.feed.state.busy, false, 'Superseded operation leaves no stuck busy state'); f.close();
}

// Render the real Operations Inbox against only an in-memory DOM/event adapter.
// This exercises cached detail selection without driving any browser surface.
class Root {
  isConnected = true; html = ''; buttons = [];
  set innerHTML(value) {
    this.html = value; this.buttons = [...value.matchAll(/<button\b[^>]*data-oi-item="([^"]+)"[^>]*>/gu)].map(match => ({ dataset: { oiItem: match[1] } }));
  }
  get innerHTML() { return this.html; }
  querySelectorAll(selector) { return selector === '[data-oi-item]' ? this.buttons : []; }
  querySelector(selector) { return selector === '#oi-detail-title' && this.html.includes('id="oi-detail-title"') ? { focus() {} } : null; }
  replaceChildren() { this.innerHTML = ''; }
}
{
  const f = fixture(), root = new Root(), controller = renderOperationsInbox(root, f.options);
  for (let tries = 0; tries < 10 && !root.buttons.length; tries++) await tick();
  root.buttons.find(button => button.dataset.oiItem.startsWith('mail:' + B.id)).onclick();
  ok(root.html.includes('gm-detail') && root.html.includes('Private triage ' + B.id), 'Real Operations Inbox opens the selected B detail');
  f.model.read = row => { if (row.id === B.id) { f.model.rows = [A]; return bad(403); } return response(page(row)); };
  await controller.refresh(); for (let tries = 0; tries < 10 && !root.html.includes('Some mailbox requests did not complete'); tries++) await tick();
  ok(root.html.includes('Subject ' + A.id), 'Operations Inbox still renders authorized A in All activity');
  ok(!root.html.includes('gm-detail') && !root.html.includes('Private body ' + B.id) && !root.html.includes(B.address), 'Denied B detail/body/address disappear from the actual render');
  f.model.rows = [A, B]; f.model.read = null; await controller.refresh();
  for (let tries = 0; tries < 10 && !root.html.includes('Subject ' + B.id); tries++) await tick();
  ok(!root.html.includes('gm-detail'), 'Restored B does not silently reopen a previously revoked selection');
  f.events.dispatchEvent(new Event('pf:session-change')); equal(root.html, '', 'Global session invalidation removes the private Inbox DOM'); controller.destroy(); f.close();
}
console.log(`Gmail multi-feed: ${checks} synthetic authorization/isolation/detail checks passed; no browser, network or storage.`);
