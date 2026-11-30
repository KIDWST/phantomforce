import assert from 'node:assert/strict';
import { createPublicIntakeClient, intakePublicTarget } from '../app/js/workspace-intake-public.js';
import { createWorkspaceIntakeClient, intakeConfigurationView } from '../app/js/workspace-intake-settings.js';
let checks = 0;
const check = (value, message) => { assert.ok(value, message); checks++; };
const formId = 'F'.repeat(43), tenant = 'hot-flash-docs';
const config = extra => ({ ok: true, tenant_id: tenant, canManage: true, form: { formId, version: 1, enabled: false, title: 'Contact the team', intro: 'Send a private message.', shareUrl: `https://app.phantomforce.online/app/intake.html?workspace=${tenant}&form=${formId}`, submissionCount: 0, capacity: 1000, privacy: { text: 'Private to this team.' } }, ...extra });
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const search = `?workspace=${tenant}&form=${formId}`;
check(intakePublicTarget(search) === `/api/public/workspace-intake/${tenant}/${formId}`, 'Public endpoint has server-bound workspace/form tuple.');
for (const invalid of ['', '?workspace=../server&form=' + formId, search + '&form=' + formId, search + '&workspace=gridiron-queens']) { assert.throws(() => intakePublicTarget(invalid)); checks++; }
{
  const requests = [], client = createPublicIntakeClient({ search, fetcher: async (url, options) => { requests.push({ url, options }); return response({ ok: true, form: { title: '<img src=x>', intro: 'Private', allowedKinds: ['question', 'review', 'concern'], messageMaxLength: 2000, privacy: { text: 'Not published.' } } }); } });
  check((await client.load()).title === '<img src=x>', 'View data is text, never interpreted by client.');
  check(requests[0].options.credentials === 'omit' && requests[0].options.redirect === 'error' && requests[0].options.cache === 'no-store' && !requests[0].options.headers.Authorization, 'Anonymous form never carries a workspace login or follows an API redirect.');
}
for (const payload of [{ ok: true, received: false }, { ok: true, received: true, receiptId: 'fake', quotePublished: false }, { ok: true, received: true, receiptId: 'a'.repeat(43), quotePublished: true }]) {
  const client = createPublicIntakeClient({ search, fetcher: async () => response(payload) });
  await assert.rejects(client.submit({ message: 'Test' }), /not confirmed/u); checks++;
}
for (const status of [400, 403, 404, 409, 429, 503]) {
  const client = createPublicIntakeClient({ search, fetcher: async () => response({ error: 'PRIVATE_INTERNAL_DETAIL' }, status) });
  await assert.rejects(client.load(), error => !error.message.includes('PRIVATE_INTERNAL')); checks++;
}
{
  const view = intakeConfigurationView(config(), tenant); check(view.form.enabled === false, 'A newly created form stays paused.');
  for (const broken of [config({ tenant_id: 'gridiron-queens' }), config({ form: { ...config().form, shareUrl: 'https://example.com/steal' } }), config({ form: { ...config().form, shareUrl: config().form.shareUrl + '&token=private' } }), config({ form: { ...config().form, shareUrl: config().form.shareUrl.replace(tenant, 'gridiron-queens') } })]) { assert.throws(() => intakeConfigurationView(broken, tenant)); checks++; }
}
function fixture() {
  const scope = { tenant, token: 'fixture-token', session: 'fixture-session' }, requests = [], events = new EventTarget(); let invalidated = 0;
  const client = createWorkspaceIntakeClient({ getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, eventTarget: events, key: () => 'fixture-create-key', onInvalidate: () => invalidated++, fetcher: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })) });
  return { client, scope, requests, events, invalidated: () => invalidated };
}
{
  const f = fixture(), first = f.client.create();
  check(f.requests[0].options.headers['x-phantomforce-business'] === tenant && f.requests[0].options.headers.Authorization === 'Bearer fixture-token', 'Management sends exact captured workspace and login.');
  f.requests[0].resolve(response({ ok: false }, 503)); await assert.rejects(first); checks++;
  const retry = f.client.create(); check(f.requests[0].options.body === f.requests[1].options.body, 'Ambiguous create retry preserves its durable idempotency key.');
  f.requests[1].resolve(response(config())); await retry; f.client.destroy();
}
for (const changed of ['tenant', 'token', 'session']) {
  const f = fixture(), loading = f.client.load(); f.scope[changed] = 'changed'; f.requests[0].resolve(response(config())); await assert.rejects(loading, /changed/u); checks++;
  check(f.invalidated() === 1, 'Late response cannot enter a new workspace or login.'); f.client.destroy();
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(), saving = f.client.update({ expectedVersion: 1, enabled: true }); f.events.dispatchEvent(new Event(event)); check(f.requests[0].options.signal.aborted, 'Scope lifecycle aborts outstanding management request.');
  f.requests[0].resolve(response(config())); await assert.rejects(saving); checks++; f.client.destroy();
}
{
  const f = fixture(), loading = f.client.load(); f.requests[0].resolve(response(config({ tenant_id: 'gridiron-queens' }))); await assert.rejects(loading, /verified/u); checks++; f.client.destroy();
}
console.log(JSON.stringify({ ok: true, suite: 'workspace-intake-client', checks, privateReceipts: true, scopeBound: true, syntheticOnly: true }));
