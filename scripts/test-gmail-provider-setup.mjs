import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGmailProviderConfigurationClient, providerConfigurationView } from '../app/js/gmail-provider-setup.js';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const view = extra => ({ ok: true, revision: 2, enabled: false, legacyCoverage: 'unknown', managedByEnvironment: false, encryptionReady: true, canEdit: true, callbackUri: 'https://app.phantomforce.online/app/google-mailbox-callback.html', clients: [{ key: 'google-main', projectId: 'fixture-project', clientId: 'fixture.apps.googleusercontent.com', redirectUri: 'https://app.phantomforce.online/app/google-mailbox-callback.html', features: ['gmail-inbox', 'youtube-inbox'], secretConfigured: true }], ...extra });
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
function fixture() { const scope = { tenant: 'fixture-brand', token: 'fixture-token', session: 'fixture-session' }, requests = [], events = new EventTarget(); let disposed = 0;
  const client = createGmailProviderConfigurationClient({ getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, eventTarget: events, onInvalidate: () => disposed++, fetcher: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })) });
  return { scope, requests, events, client, disposed: () => disposed }; }
{
  const value = view(); value.clients[0].clientSecret = 'fixture-secret-should-never-render';
  const safe = providerConfigurationView(value); check(!JSON.stringify(safe).includes('fixture-secret'), 'Even an invalid secret-bearing GET cannot enter the UI view.'); assert.deepEqual(safe.clients[0].features, ['gmail-inbox', 'youtube-inbox']); checks++;
  check(providerConfigurationView(view({ repairRequired: true, canEdit: false })).repairRequired, 'Saved configuration recovery remains distinct from an owner permission failure.');
  const analytics = view(); analytics.clients[0].features.push('youtube-analytics');
  assert.deepEqual(providerConfigurationView(analytics).clients[0].features, ['gmail-inbox', 'youtube-inbox', 'youtube-analytics']); checks++;
  const youtube = providerConfigurationView(view({ youtubeEnabled: true })); check(youtube.youtubeEnabled && !youtube.enabled, 'Independent YouTube enablement preserves the Gmail switch.');
}
for (const invalid of [{}, view({ clients: Array.from({ length: 21 }, () => view().clients[0]) }), view({ revision: -1 }), view({ legacyCoverage: 'assumed' })]) { assert.throws(() => providerConfigurationView(invalid)); checks++; }
{
  const f = fixture(), loading = f.client.load(); check(f.requests[0].url === '/api/native-google/configuration' && f.requests[0].options.method === 'GET', 'Owner configuration uses its separate platform endpoint.');
  check(f.requests[0].options.cache === 'no-store' && f.requests[0].options.headers.Authorization === 'Bearer fixture-token', 'Configuration requests are authenticated and uncached.'); f.requests[0].resolve(response(view())); await loading;
  const body = { expectedRevision: 2, enabled: true, legacyCoverage: 'complete-managed', clients: [{ ...view().clients[0], clientSecret: 'fixture-private-client-secret' }] }; delete body.clients[0].secretConfigured;
  const saving = f.client.save(body); assert.deepEqual(JSON.parse(f.requests[1].options.body), body); checks++; f.requests[1].resolve(response(view({ revision: 3, enabled: true, legacyCoverage: 'complete-managed' }))); const saved = await saving;
  check(!JSON.stringify(saved).includes('fixture-private-client-secret'), 'Save response contains no returned secret.'); f.client.destroy();
}
for (const status of [400, 401, 403, 409, 503]) { const f = fixture(), loading = f.client.load(); f.requests[0].resolve(response({ error: 'fixture-private-client-secret', clientSecret: 'fixture-private-client-secret' }, status)); await assert.rejects(loading, error => error.status === status && !error.message.includes('fixture-private')); checks++; f.client.destroy(); }
{ const f = fixture(), saving = f.client.save({ expectedRevision: 2, enabled: false, legacyCoverage: 'unknown', clients: [] }); f.requests[0].resolve(response({ ok: false, code: 'GOOGLE_CONFIGURATION_AUTHORITY', error: 'fixture-private-client-secret' }, 403)); await assert.rejects(saving, error => error.message === 'Current platform-owner access and verified connection coverage are required. Existing connections may need a managed migration.' && !error.message.includes('fixture-private')); checks++; f.client.destroy(); }
for (const changed of ['tenant', 'token', 'session']) { const f = fixture(), loading = f.client.load(); f.scope[changed] = 'replaced'; f.requests[0].resolve(response(view())); await assert.rejects(loading); checks++; check(f.disposed() === 1, 'Identity changes invalidate the owner modal.'); f.client.destroy(); }
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) { const f = fixture(), saving = f.client.save({ expectedRevision: 2, clients: [] }); f.events.dispatchEvent(new Event(event)); check(f.requests[0].options.signal.aborted, 'Scope events abort outstanding owner writes.'); f.requests[0].resolve(response(view())); await assert.rejects(saving); checks++; f.client.destroy(); }
const source = readFileSync(new URL('../app/js/gmail-provider-setup.js', import.meta.url), 'utf8');
check(!/localStorage\.|sessionStorage\.|indexedDB\.|\bconsole\.(?:log|error|warn|info|debug)\s*\(/u.test(source), 'Owner setup has no persistent browser storage or logs.'); check(source.includes('type="password"') && source.includes('clearSecrets(); busy = true'), 'Passwords are cleared before awaiting a POST.');
check(source.includes('<form data-gp-form method="dialog"'), 'Native fallback closes the modal without serializing passwords into a GET URL.');
console.log(JSON.stringify({ ok: true, suite: 'gmail-provider-setup', checks, redactedGET: true, privatePasswordInputs: true, scopeBound: true, noProviderCalls: true }));
