import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGmailMailboxClient, createGmailPopupFlow, GMAIL_CALLBACK_PROTOCOL } from '../app/js/gmail-mailbox-client.js';
import { createGmailMailboxFeed, mailboxActivityDescriptor, renderMailboxDetail } from '../app/js/gmail-mailbox-inbox.js';
let checks = 0;
const check = (value, message) => { assert.ok(value, message); checks++; };
const equals = (left, right) => { assert.deepEqual(left, right); checks++; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const row = { id: 'opaque-mailbox', version: 2, address: 'fixture@example.test', access: { read: true, sync: true, triage: true, manage: true } };
const message = { id: 'opaque-message', version: 3, subject: '<img src=x onerror=bad()>', body: '<script>private fixture</script>', bodyState: 'snippet', headers: { from: 'Fixture sender' }, labels: [], triage: { status: 'new', priority: 'normal', categoryId: 'email', notes: '', assignee: '' } };
const payload = extra => ({ ok: true, tenant_id: 'brand-a', ...extra });
const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
function fixture(tenantId = 'brand-a') {
  const scope = { tenant: tenantId, token: 'fixture-human-login', session: 'fixture-session' }, requests = [], events = new EventTarget(); let invalidations = 0;
  const options = { tenantId, getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, eventTarget: events,
    onInvalidate: () => invalidations++, fetcher: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })) };
  return { scope, requests, events, options, client: createGmailMailboxClient(options), invalidations: () => invalidations };
}
{
  const f = fixture(), loaded = f.client.load();
  equals(f.requests[0].options.headers['x-phantomforce-business'], 'brand-a'); equals(f.requests[0].options.cache, 'no-store');
  f.requests[0].resolve(response(payload({ mailboxes: [] }))); await loaded;
  const read = f.client.messages(row); equals(f.requests[1].url, '/api/business-workspaces/mailboxes/opaque-mailbox/messages?limit=50');
  f.requests[1].resolve(response(payload({ connectionId: row.id, connectionVersion: row.version, cacheRevision: 4, items: [message] }))); await read;
  const save = f.client.triage(row, message, 4, { notes: 'Private fixture notes' });
  equals(JSON.parse(f.requests[2].options.body), { expectedConnectionVersion: 2, expectedCacheRevision: 4, expectedItemVersion: 3, patch: { notes: 'Private fixture notes' } });
  check(f.requests[2].url.includes('/mailboxes/') && !f.requests[2].url.includes('/inbox/items/'), 'Mail triage uses only the dedicated endpoint.');
  f.requests[2].resolve(response(payload({ connectionId: row.id, connectionVersion: row.version }))); await save; f.client.destroy();
}
for (const failure of [payload({ tenant_id: 'other-brand' }), payload({ connectionId: 'other-mailbox', connectionVersion: 2 }), payload({ connectionId: row.id, connectionVersion: 1 })]) {
  const f = fixture(), read = f.client.messages(row); f.requests[0].resolve(response(failure)); await assert.rejects(read); checks++; f.client.destroy();
}
{
  const mailbox = { ...row, recordId: 'a'.repeat(43) };
  const ref = mailboxActivityDescriptor(mailbox, message, 4).mailboxRef;
  const tenant = 'client-chicagoshots';
  const source = {
    ok: true, tenant_id: tenant, recordId: mailbox.recordId, connectionId: mailbox.id,
    connectionVersion: mailbox.version, cacheRevision: 4, itemId: message.id,
    itemVersion: message.version, subject: '', occurredAt: '2026-12-12T20:00:00.000Z',
  };
  const f = fixture(tenant);
  const read = f.client.jobDraftSource(mailbox, ref);
  equals(f.requests[0].url, '/api/business-workspaces/mailboxes/opaque-mailbox/items/opaque-message/job-draft?expectedConnectionVersion=2&expectedCacheRevision=4&expectedItemVersion=3');
  equals(f.requests[0].options.method, 'GET');
  equals(f.requests[0].options.cache, 'no-store');
  check(!Object.hasOwn(f.requests[0].options, 'body'), 'Only the saved source identity is sent for verification.');
  f.requests[0].resolve(response({ ...source, sender: 'fixture@example.test', body: 'private fixture' }));
  equals(await read, { subject: '', occurredAt: source.occurredAt });
  for (const changed of [
    { tenant_id: 'other-brand' }, { recordId: undefined }, { cacheRevision: 5 },
    { itemId: 'other-item' }, { itemVersion: 4 }, { occurredAt: '' },
  ]) {
    const mismatch = f.client.jobDraftSource(mailbox, ref);
    f.requests.at(-1).resolve(response({ ...source, ...changed }));
    await assert.rejects(mismatch); checks++;
  }
  const stale = f.client.jobDraftSource(mailbox, ref);
  f.events.dispatchEvent(new Event('pf:business-switch-start'));
  check(f.requests.at(-1).options.signal.aborted, 'Leaving the business aborts the source check.');
  f.requests.at(-1).resolve(response(source));
  await assert.rejects(stale, error => error.code === 'scope_changed'); checks++;
  f.client.destroy();
  const other = fixture();
  await assert.rejects(other.client.jobDraftSource(mailbox, ref)); checks++;
  equals(other.requests.length, 0);
  other.client.destroy();
}
for (const change of ['tenant', 'token', 'session']) {
  const f = fixture(), read = f.client.load(); f.scope[change] = 'replacement'; f.requests[0].resolve(response(payload({ mailboxes: [row] })));
  await assert.rejects(read, error => error.code === 'scope_changed'); checks++; equals(f.invalidations(), 1); await assert.rejects(f.client.sync(row)); checks++; f.client.destroy();
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(), read = f.client.load(); f.events.dispatchEvent(new Event(event)); check(f.requests[0].options.signal.aborted, 'Scope invalidation aborts in-flight reads.'); f.requests[0].resolve(response(payload({ mailboxes: [row] }))); await assert.rejects(read); checks++; f.client.destroy();
}
{
  const f = fixture(), read = f.client.load(); f.requests[0].resolve(response({ ok: false, error: 'PRIVATE_PROVIDER_TOKEN', code: 'raw' }, 503)); await assert.rejects(read, error => !error.message.includes('PRIVATE_')); checks++; f.client.destroy();
}
{
  const descriptor = mailboxActivityDescriptor(row, message, 4), html = renderMailboxDetail(descriptor, [{ id: 'email', name: 'Email' }], false);
  equals(descriptor.mailboxRef, { connectionId: row.id, connectionVersion: 2, cacheRevision: 4, itemId: message.id, itemVersion: 3, canTriage: true });
  check(html.includes('&lt;script&gt;') && !html.includes('<script>') && !html.includes('<img src='), 'Mail is rendered as escaped plain text.');
  check(html.includes('Message preview') && html.includes('data-gm-triage') && !html.includes('data-oi-triage'), 'Preview and mailbox-specific triage stay explicit.');
  check(!renderMailboxDetail({ ...descriptor, mailboxRef: { ...descriptor.mailboxRef, canTriage: false } }, [], false).includes('<form'), 'Read-only delegates have no mutation form.');
  check(!html.includes('data-oi-draft-mail-project'), 'Rendering a mail message alone does not offer a job draft.');
  const jobHtml = renderMailboxDetail(descriptor, [], false, null, { error: '<b>Fixture error</b>' });
  check(jobHtml.includes('data-oi-draft-mail-project') && jobHtml.includes('data-gm-original-body') &&
    jobHtml.includes('&lt;b&gt;Fixture error&lt;/b&gt;'), 'An allowed job action exposes only escaped original text and feedback.');
}
function fakeWindow() {
  const listeners = new Map(), popup = { closed: false, location: { replace(url) { popup.url = url; } }, close() { popup.closed = true; } };
  return { popup, location: { origin: 'https://app.phantomforce.online' }, open: () => popup,
    addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); },
    emit(event) { listeners.get('message')?.(event); }, listenerCount: () => listeners.size };
}
{
  const f = fixture(), win = fakeWindow(), flow = createGmailPopupFlow({ client: f.client, windowObject: win });
  const fields = { clientKey: 'safe-client-key', intent: 'connect', expectedConnectionVersion: 0, routing: { mode: 'dedicated' }, autoSync: { enabled: false } };
  const pending = flow.connect(fields);
  f.requests[0].resolve(response(payload({ attemptId: 'opaque-attempt', attemptVersion: 1, authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture-state', callbackOrigin: win.location.origin, completionMode: 'authenticated_opener', expiresAt: Date.now() + 60000, connectionVersion: 0 })));
  await tick(); check(win.popup.url.includes('accounts.google.com'), 'Only the verified provider URL is opened.');
  const data = { protocol: GMAIL_CALLBACK_PROTOCOL, type: 'authorization_response', state: 'fixture-state', code: 'fixture-code-never-live' };
  for (const event of [{ origin: 'https://evil.example', source: win.popup, data }, { origin: win.location.origin, source: {}, data }, { origin: win.location.origin, source: win.popup, data: { ...data, state: 'wrong-state' } }]) win.emit(event);
  equals(f.requests.length, 1);
  const event = { origin: win.location.origin, source: win.popup, data }; win.emit(event); win.emit(event);
  equals(f.requests.length, 2); equals(JSON.parse(f.requests[1].options.body), { attemptId: 'opaque-attempt', attemptVersion: 1, code: data.code, state: data.state, expectedConnectionVersion: 0 });
  f.requests[1].resolve(response(payload({ attemptId: 'opaque-attempt', attemptVersion: 1, received: true, mailbox: { ...row, version: 1, sendReady: false }, connectionId: row.id, connectionVersion: 1 }))); await pending;
  check(win.popup.closed && win.listenerCount() === 0, 'Verified completion closes and disposes the popup.'); flow.destroy(); f.client.destroy();
}
{
  const f = fixture(), win = fakeWindow(); win.open = () => null;
  const flow = createGmailPopupFlow({ client: f.client, windowObject: win }); await assert.rejects(flow.connect({}), /Allow the sign-in window/); checks++; equals(f.requests.length, 0); flow.destroy(); f.client.destroy();
}
for (const terminal of ['installed', 'failed', 'malformed']) {
  const f = fixture(), win = fakeWindow(), flow = createGmailPopupFlow({ client: f.client, windowObject: win, wait: tick });
  let installed = false;
  const pending = flow.connect({ expectedConnectionVersion: 0 }).then(value => { installed = true; return value; }); pending.catch(() => {});
  f.requests[0].resolve(response(payload({ attemptId: 'pending-attempt', attemptVersion: 4, authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=pending-state', callbackOrigin: win.location.origin, completionMode: 'authenticated_opener', expiresAt: new Date(Date.now() + 60000).toISOString(), connectionVersion: 0 })));
  await tick();
  win.emit({ origin: win.location.origin, source: win.popup, data: { protocol: GMAIL_CALLBACK_PROTOCOL, type: 'authorization_response', state: 'pending-state', code: 'fixture-code' } });
  if (terminal === 'malformed') {
    f.requests[1].resolve(response(payload({ received: true, mailbox: row }))); await assert.rejects(pending); checks++;
  } else {
    f.requests[1].resolve(response(payload({ pending: true, phase: 'installing', attemptId: 'pending-attempt', attemptVersion: 4, connectionVersion: 0 }), 202));
    await tick(); await tick(); check(!installed, 'A 202 pending response must never display a connected mailbox.');
    check(f.requests[2].url.includes('/attempts/pending-attempt?attemptVersion=4'), 'Pending completion polls only its authenticated exact attempt.');
    f.requests[2].resolve(response(terminal === 'installed' ? payload({ received: true, attemptId: 'pending-attempt', attemptVersion: 4, connectionId: row.id, connectionVersion: 1, mailbox: { ...row, version: 1, sendReady: false } }) : payload({ pending: false, phase: 'failed', attemptId: 'pending-attempt', attemptVersion: 4, connectionVersion: 0 })));
    if (terminal === 'installed') { await pending; check(installed, 'Only the full installed receipt can complete connection.'); } else { await assert.rejects(pending); checks++; }
    equals(f.requests.filter(request => request.url.endsWith('/complete')).length, 1);
  }
  flow.destroy(); f.client.destroy();
}
for (const operation of ['autoSync', 'disconnect']) {
  const f = fixture(), saving = f.client[operation](row, true);
  f.requests[0].resolve(response(payload({ connectionId: row.id, connectionVersion: 2, mailbox: row })));
  await assert.rejects(saving, /receipt/); checks++; f.client.destroy();
}
{
  const f = fixture(), win = fakeWindow(), flow = createGmailPopupFlow({ client: f.client, windowObject: win });
  const pending = flow.connect({ expectedConnectionVersion: 0 }); flow.destroy(); f.requests[0].resolve(response(payload({}))); await assert.rejects(pending); checks++; check(win.popup.closed, 'Abandoned sign-in cannot survive controller cleanup.'); f.client.destroy();
}
{
  const f = fixture(), feed = createGmailMailboxFeed(f.options); let notified = 0; feed.subscribe(() => notified++);
  const loaded = feed.load(); f.requests[0].resolve(response(payload({ mailboxes: [row] }))); await tick();
  f.requests[1].resolve(response(payload({ connectionId: row.id, connectionVersion: row.version, cacheRevision: 4, items: [message], page: {}, sync: { committedRevision: 4, committedAt: '2026-11-29T20:00:00Z', stage: { pending: true, canContinue: true } } })));
  await loaded; equals(feed.state.descriptors.length, 1); check(notified > 0, 'Authorized mail publishes only in-memory descriptors.');
  f.events.dispatchEvent(new Event('pf:session-change')); equals(feed.state.descriptors.length, 0); equals(feed.state.mailboxes.length, 0); feed.destroy(); f.client.destroy();
}
const relay = readFileSync(new URL('../app/google-mailbox-callback.html', import.meta.url), 'utf8');
check(relay.includes('history.replaceState') && !/localStorage|sessionStorage|fetch\(|console\.|<script[^>]+src=/u.test(relay), 'Static callback scrubs its URL and contains no persistence, logging or external assets.');
for (const file of ['gmail-mailbox-client.js', 'gmail-mailbox-inbox.js', 'gmail-mailbox-settings.js']) check(!/localStorage\.|sessionStorage\.|indexedDB\.|console\./u.test(readFileSync(new URL('../app/js/' + file, import.meta.url), 'utf8')), 'Mailbox modules have no private persistent fallback or logging.');
console.log(JSON.stringify({ ok: true, suite: 'gmail-mailbox-client', checks, dedicatedTriage: true, exactPopupBinding: true, memoryOnly: true, staleScopesRejected: true }));
