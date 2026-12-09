import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { projectBookingSettingsView } from '../app/js/project-booking-settings.js';
import { createOperationsInboxClient, inboxMailboxReadiness, projectRequestInboxItems, renderOperationsInbox } from '../app/js/operations-inbox.js';
import { mailboxActivityDescriptor, renderMailboxDetail } from '../app/js/gmail-mailbox-inbox.js';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; }, tenant = 'client-chicagoshots', id = 'S'.repeat(43), now = '2026-12-09T15:45:00.000Z';
function fixture() { return { ok: true, tenant_id: tenant, version: 1, canManage: true, published: { formId: 'F'.repeat(43), version: 1, digest: 'a'.repeat(64), enabled: true, title: 'Synthetic project request', intro: '', submitLabel: 'Send request', successMessage: 'Request received', fields: [] }, draft: null, submissions: [{ id, status: 'requested', stage: 'new', revision: 1, createdAt: now, formVersion: 1, formDigest: 'a'.repeat(64), answerCount: 3, summary: { name: 'SYNTHETIC_PRIVATE_NAME', email: 'client@example.test', projectType: 'Sports', brief: '<img src=x onerror="window.injected=true">', dateStart: '2026-12-11' } }], counts: { totalSubmissions: 1, returnedSubmissions: 1, offset: 0, nextOffset: null } }; }
const value = projectBookingSettingsView(fixture(), tenant), before = JSON.stringify(value), rows = projectRequestInboxItems(value);
check(rows[0].id === 'project:' + id && rows[0].projectRequestRef.submissionId === id, 'Request points to the exact canonical saved source');
check(rows[0].projectRequestRef.requestedStart === '2026-12-11' && rows[0].status === 'new', 'Requested date remains separate from booked status');
check(rows[0].origin === 'project_request' && !rows[0].mailboxRef && !rows[0].version, 'Projection cannot masquerade as generic mutable Inbox or Gmail state');
check(JSON.stringify(value) === before, 'Read projection never changes the canonical source');
check(inboxMailboxReadiness({ status: 'ready', mailboxes: [], readiness: { state: 'configuration_required', canConnect: false } }).title === 'Gmail setup required', 'Zero mailboxes show the actual platform blocker');
check(inboxMailboxReadiness({ status: 'ready', mailboxes: [], readiness: { state: 'ready', canConnect: true } }).title === 'No mailbox connected', 'Ready application and absent consent are distinct');
check(inboxMailboxReadiness({ status: 'error', mailboxes: [], readiness: null }).title === 'Mail unavailable', 'Failed mailbox read is not disconnected or zero');
check(inboxMailboxReadiness({ status: 'ready', mailboxes: [], readiness: null }).title === 'No accessible mailbox', 'Hidden access does not imply that no mailbox exists');
const mail = mailboxActivityDescriptor({ id: 'mailbox-one', address: 'team@example.test', displayName: 'Team', version: 2, access: { triage: false } }, { id: 'message-one', version: 1, subject: 'Synthetic mail', headers: { from: 'Sender <sender@example.test>', to: 'team@example.test' }, body: 'PRIVATE_MAIL_BODY', occurredAt: now }, 3), html = renderMailboxDetail(mail, [], false);
check(mail.mailboxAddress === 'team@example.test' && html.includes('Mailbox: team@example.test'), 'Mail detail identifies the exact mailbox alongside sender and headers');
check(!html.includes('Â') && html.includes('read only'), 'Mailbox presentation is readable and retains no-send boundary');
for (const status of [401, 403]) {
  let bodyReads = 0, invalidated = 0;
  const client = createOperationsInboxClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => 'synthetic-token', fetcher: async () => ({ status, get json() { bodyReads++; throw Error('Must not inspect private error'); } }), onInvalidate: () => invalidated++ });
  await assert.rejects(client.load(), e => e.status === status); check(bodyReads === 0 && invalidated === 1 && !client.active(), 'Authorization denial clears before body for status ' + status);
}
{
  let token = 'original', release;
  const identity = {}, client = createOperationsInboxClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => token, getIdentity: () => identity, fetcher: () => new Promise(r => { release = r; }) });
  const pending = client.load(); token = 'replacement'; release({ status: 200, ok: true, json: () => { throw Error('Old response body must not be read'); } }); await assert.rejects(pending, e => e.name === 'AbortError'); check(!client.active(), 'Custom identity getter cannot hide a changed token'); client.destroy();
}
{
  const events = new EventTarget(), root = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [], replaceChildren() { this.innerHTML = ''; } }, calls = []; let release, scope = tenant;
  const controller = renderOperationsInbox(root, { getTenant: () => scope, getToken: () => 'synthetic-token', eventTarget: events, fetcher: async (path, init) => { calls.push({ path, init }); if (path.includes('/project-booking/')) return new Promise(r => { release = r; }); if (path.endsWith('/mailboxes')) return { status: 200, ok: true, json: async () => ({ ok: true, tenant_id: tenant, mailboxes: [], readiness: { state: 'configuration_required', canConnect: false } }) }; return { status: 200, ok: true, json: async () => ({ ok: true, tenant_id: tenant, canManage: true, items: [], sources: [], categories: [] }) }; } });
  await new Promise(r => setImmediate(r)); check(root.innerHTML.includes('Gmail setup required') && root.innerHTML.includes('Checking requests'), 'Actual mounted view exposes platform blocker while request count stays unknown');
  check(calls.every(call => call.init.method === 'GET'), 'Initial load reads canonical sources without sync, save, submission or provider mutations');
  scope = 'other'; events.dispatchEvent(new Event('pf:business-switch-start')); release(Response.json(fixture())); await new Promise(r => setImmediate(r)); check(root.innerHTML === '', 'Held source cannot restore old workspace identities after switch'); controller.destroy();
}
const main = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8'), open = main.match(/function openInboxProjectRequest\(ref\) \{[\s\S]*?\n\}/u)[0];
{
  let tenant = 'other', current = true; const destinations = [], api = runInNewContext('let pendingProjectRequestFocus = null; ' + open + '\n({openInboxProjectRequest,take:()=>pendingProjectRequestFocus})', { ctx: { session: {} }, businessSwitchPending: false, currentTenantId: () => tenant, captureCommandScope: () => () => current, routeWorkspace: route => destinations.push(route) });
  check(api.openInboxProjectRequest({ submissionId: id }) === false, 'Foreign business cannot mint ChicagoShots request focus'); tenant = 'client-chicagoshots'; check(api.openInboxProjectRequest({ submissionId: '../bad' }) === false, 'Malformed request target is refused');
  check(api.openInboxProjectRequest({ submissionId: id }) && destinations[0] === 'business-bookings' && api.take().submissionId === id, 'Main opens exact saved source in the existing request desk'); current = false; check(!api.take().isCurrent(), 'One-shot receipt retains original actor scope through navigation');
}
console.log(JSON.stringify({ ok: true, suite: 'inbox-incoming-sources', checks, syntheticOnly: true, noProviderActions: true }));
