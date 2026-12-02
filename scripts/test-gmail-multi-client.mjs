import assert from 'node:assert/strict';
import { gmailMailboxSetupState } from '../app/js/gmail-mailbox-setup-state.js';
import { createGmailMailboxClient, createGmailPopupFlow, GMAIL_CALLBACK_PROTOCOL } from '../app/js/gmail-mailbox-client.js';
import { summarizeGmail } from '../app/js/channel-readiness-state.js';
import { createChannelMetadataFixtures } from './fixtures/channel-readiness-metadata.mjs';

let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const rejects = async (value, pattern) => { await assert.rejects(value, pattern); checks++; };
const throws = value => { assert.throws(value); checks++; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const A = 'A'.repeat(43), B = 'B'.repeat(43), C = 'C'.repeat(43), D = 'D'.repeat(43);
const now = Date.now(), future = new Date(now + 600000).toISOString();
const mailbox = (recordId, id, version = 1) => ({ recordId, id, version, address: `${id}@example.invalid`, sendReady: false, access: { read: true, manage: true, sync: true } });
const pending = (recordId, attemptId, extra = {}) => ({ recordId, attemptId, attemptVersion: 1, connectionId: null, connectionVersion: 0, phase: 'pending', needsRecovery: false, expiresAt: future, ...extra });
const dto = extra => ({ schemaVersion: 2, mailboxes: [mailbox(A, 'mail-a'), mailbox(B, 'mail-b', 4)], canManage: true,
  readiness: { canConnect: true }, pendingAuthorizations: [pending(C, 'attempt-c'), pending(D, 'attempt-d', { needsRecovery: true, phase: 'installing' })], capacity: { limit: 16, used: 4, remaining: 12 }, ...extra });

{
  const view = gmailMailboxSetupState(dto());
  equal([view.rows.length, view.pending.length, view.capacity.remaining, view.expectedNewVersion, view.canAdd], [2, 2, 12, 0, true], 'Two accounts and independent pending sign-ins remain actionable');
  equal(gmailMailboxSetupState(dto({ canManage: false })).pending, [], 'Reader does not receive pending actions');
  check(!gmailMailboxSetupState(dto({ canManage: false })).canAdd, 'Reader never gets a connect claim');
  check(!gmailMailboxSetupState(dto({ capacity: undefined })).canAdd, 'Unknown capacity cannot become available slots');
  check(!gmailMailboxSetupState(dto({ capacity: { limit: 16, used: 16, remaining: 0 } })).canAdd, 'Full capacity disables another start');
  check(!gmailMailboxSetupState(dto({ readiness: { canConnect: false } })).canAdd, 'Capacity is separate from application readiness');
  for (const invalid of [
    dto({ capacity: { limit: 16, used: 1, remaining: 15 } }), dto({ capacity: { limit: 16, used: 4, remaining: 13 } }),
    dto({ mailboxes: [mailbox(A, 'mail-a'), mailbox(A, 'mail-b')] }), dto({ mailboxes: [mailbox(A, 'mail-a'), mailbox(B, 'mail-a')] }),
    dto({ pendingAuthorizations: [pending(C, 'same'), pending(D, 'same')] }), dto({ pendingAuthorizations: [pending(C, 'first'), pending(C, 'second')] }),
    dto({ pendingAuthorizations: [pending(A, 'wrong-account', { connectionId: 'mail-b', connectionVersion: 1 })] }),
    dto({ pendingAuthorizations: [pending(C, 'bad-time', { expiresAt: 'tomorrow' })] }), dto({ schemaVersion: 3 }),
  ]) throws(() => gmailMailboxSetupState(invalid));
  equal(gmailMailboxSetupState({ mailboxes: [], canManage: true, readiness: { canConnect: true }, connectionVersion: 7 }).expectedNewVersion, 7, 'Exact legacy version remains compatible');
  throws(() => gmailMailboxSetupState({ mailboxes: [mailbox(A, 'a'), mailbox(B, 'b')] }));
}
{
  const fixture = createChannelMetadataFixtures('healthy_attention', { tenantId: 'brand-a', now });
  const raw = structuredClone(fixture.gmail), row = raw.mailboxes[0];
  raw.schemaVersion = 2; raw.mailboxes = [{ ...row, recordId: A, id: 'mail-a' }, { ...structuredClone(row), recordId: B, id: 'mail-b' }];
  raw.pendingAuthorizations = [pending(C, 'attempt-c', { phase: 'preparing' }), pending(D, 'attempt-d', { phase: 'exchanging', needsRecovery: true, expiresAt: new Date(now - 1000).toISOString() })];
  let summary = summarizeGmail(raw, { tenantId: 'brand-a', now });
  equal([summary.counts.savedVisible, summary.counts.pendingVisible, summary.counts.waitingVisible, summary.counts.freshAuthorizationRequiredVisible, summary.counts.recoveryRequiredVisible], [2, 2, 1, 1, 1], 'Readiness reports independent accounts, expiry and recovery');
  check(!JSON.stringify(summary).includes('example.invalid') && !JSON.stringify(summary).includes(A), 'Readiness never copies account identities or record IDs');
  raw.pendingAuthorizations.push(pending(C, 'duplicate-record'));
  check(summarizeGmail(raw, { tenantId: 'brand-a', now }).metadata === 'invalid', 'Duplicate pending record cannot inflate status counts');
  raw.pendingAuthorizations = []; raw.mailboxes[1].recordId = A;
  check(summarizeGmail(raw, { tenantId: 'brand-a', now }).metadata === 'invalid', 'Duplicate installed record is invalid metadata');
}

function fakeWindow() {
  const listeners = new Set(), popup = { closed: false, location: { replace(url) { popup.url = url; } }, close() { popup.closed = true; } };
  return { popup, location: { origin: 'https://app.phantomforce.online' }, open: () => popup, addEventListener(_name, fn) { listeners.add(fn); }, removeEventListener(_name, fn) { listeners.delete(fn); },
    emit(data) { for (const fn of [...listeners]) fn({ origin: 'https://app.phantomforce.online', source: popup, data }); }, listenerCount: () => listeners.size };
}
const startReceipt = (recordId = A, connectionVersion = 0) => ({ recordId, attemptId: 'exact-attempt', attemptVersion: 1, connectionVersion,
  authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=exact-state', callbackOrigin: 'https://app.phantomforce.online', completionMode: 'authenticated_opener', expiresAt: future });
const finishReceipt = (recordId = A, version = 1) => ({ recordId, attemptId: 'exact-attempt', attemptVersion: 1, received: true,
  connectionId: 'mail-a', connectionVersion: version, mailbox: mailbox(recordId, 'mail-a', version) });
const callback = { protocol: GMAIL_CALLBACK_PROTOCOL, type: 'authorization_response', state: 'exact-state', code: 'synthetic-code-never-live' };

{
  const win = fakeWindow(), starts = [], completions = [], statuses = []; let attempt = 0;
  const client = { active: () => true, async start(fields) { starts.push(structuredClone(fields)); if (!attempt++) throw new TypeError('Synthetic lost start response'); return startReceipt(A, 7); },
    async complete(fields) { completions.push(fields); return { recordId: A, attemptId: 'exact-attempt', attemptVersion: 1, pending: true }; },
    async attemptStatus(...args) { statuses.push(args); return finishReceipt(A, 8); }, cancel: async () => ({}) };
  const flow = createGmailPopupFlow({ client, windowObject: win, wait: tick });
  const result = flow.connect({ intent: 'connect', expectedConnectionVersion: 0 }); await tick(); await tick(); await tick();
  check(starts.length === 2 && /^[A-Za-z0-9_-]{43}$/u.test(starts[0].startRequestId), 'New start receives a bounded cryptographic request ID');
  equal(starts[0].startRequestId, starts[1].startRequestId, 'Lost start retry retains the same key');
  win.emit(callback); await result;
  equal([completions[0].recordId, completions[0].expectedConnectionVersion], [A, 7], 'Completion binds server-reserved record and actual legacy generation');
  equal(statuses[0], ['exact-attempt', 1, A], 'Pending poll binds the exact record');
  check(win.popup.closed && win.listenerCount() === 0, 'Completed flow closes and removes its listeners'); flow.destroy();
}
for (const mode of ['wrong-start', 'wrong-complete', 'wrong-mailbox', 'wrong-pending']) {
  const win = fakeWindow(); let polls = 0;
  const client = { active: () => true, async start() { return startReceipt(mode === 'wrong-start' ? B : A); }, async complete() {
    if (mode === 'wrong-pending') return { recordId: B, attemptId: 'exact-attempt', attemptVersion: 1, pending: true };
    const receipt = finishReceipt(mode === 'wrong-complete' ? B : A); if (mode === 'wrong-mailbox') receipt.mailbox.recordId = B; return receipt;
  }, async attemptStatus() { polls++; return finishReceipt(); }, cancel: async () => ({}) };
  const flow = createGmailPopupFlow({ client, windowObject: win, wait: tick });
  const promise = flow.connect({ intent: 'reconnect', recordId: A, expectedConnectionVersion: 0 }); promise.catch(() => {}); await tick();
  if (mode !== 'wrong-start') win.emit(callback);
  await rejects(promise, /verified|match|sign-in/);
  check(polls === 0 && win.popup.closed, 'Mismatched record never polls a sibling or stays open'); flow.destroy();
}
{
  let calls = 0;
  const client = createGmailMailboxClient({ tenantId: 'brand-a', getTenant: () => 'brand-a', eventTarget: new EventTarget(), fetcher: async () => {
    calls++; return { ok: true, json: async () => ({ ok: true, tenant_id: 'brand-a', recordId: B, attemptId: 'exact-attempt', attemptVersion: 1 }) };
  } });
  await rejects(client.attemptStatus('exact-attempt', 1, A), /changed/);
  await rejects(client.cancel('exact-attempt', 1, A), /changed/);
  await rejects(client.recover('exact-attempt', 1, A), /changed/);
  check(calls === 3, 'Each explicit attempt operation verifies the expected record receipt'); client.destroy();
}
console.log(JSON.stringify({ ok: true, checks, suite: 'gmail-multi-client', syntheticOnly: true, providerCalls: 0, browserStorageWrites: 0 }));
