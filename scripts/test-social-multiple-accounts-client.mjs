import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { socialConnectorsFromResponse, socialAccountConnectorsFromResponse, socialPreflightFromResponse } from '../app/js/social-connection-state.js';
import { summarizeGeneric } from '../app/js/channel-readiness-state.js';
import { createGenericSocialOAuthClient, createGenericSocialAccountFlows, GENERIC_SOCIAL_CALLBACK_PROTOCOL } from '../app/js/social-oauth-client.js';
import { genericSocialAccountsFixture, socialOpaque } from './fixtures/generic-social-accounts.mjs';
let checks = 0;
const check = (v, m) => { assert.ok(v, m); checks++; }, equal = (a, b, m) => { assert.deepEqual(a, b, m); checks++; }, rejects = async (value, matcher) => { await assert.rejects(value, matcher); checks++; };
const tenant = 'synthetic-business-a', now = Date.now(), origin = 'https://app.phantomforce.online', redirect = origin + '/app/social-callback.html';
const fixture = genericSocialAccountsFixture({ now }), ctx = { tenantId: tenant, now };
const providers = socialConnectorsFromResponse(fixture), flat = socialAccountConnectorsFromResponse(fixture);
equal(providers.length, 4); equal(flat.length, 8); check(providers.every(p => !p.configured && !p.savedConnection), 'Provider envelope cannot become an implicit target');
equal(new Set(flat.map(row => row.connectionId)).size, 8); equal(socialPreflightFromResponse(fixture).authorizedCount, 4); equal(socialPreflightFromResponse(fixture, flat).authorizedCount, 4);
const summaries = summarizeGeneric(fixture, ctx); equal(summaries.map(p => p.counts.savedVisible), [2, 2, 2, 2]); equal(summaries.map(p => p.counts.pendingVisible), [1, 1, 1, 1]);
check(summaries.every(p => p.counts.attentionVisible === 1 && p.counts.waitingVisible === 1 && p.lastSuccessfulSyncAt === null && p.operations.comments.coverage.not_supported === 1), 'Saved grants neither establish fresh activity nor Inbox adapters');
check(!/synthetic-private|connectionId|resource-|attemptId|displayName|username/.test(JSON.stringify(summaries)), 'Readiness summaries omit private account identifiers');
const expiredStage = structuredClone(fixture); Object.assign(expiredStage.social_connections.providers[2].pendingAttempts[0], { phase: 'failed', freshAuthRequired: true });
const expiredSummary = summarizeGeneric(expiredStage, ctx)[2]; equal(expiredSummary.counts.pendingVisible, 1); equal(expiredSummary.counts.freshAuthorizationRequiredVisible, 1); equal(expiredSummary.counts.waitingVisible, 0, 'An early expired organization stage remains unfinished until cancellation releases it');
{
  const source = readFileSync(new URL('../app/js/social-settings.js', import.meta.url), 'utf8'), start = source.indexOf('  function modernAttempts('), end = source.indexOf('  function modernPending(', start);
  const saved = { ...fixture.social_connections.providers[2].pendingAttempts[0], phase: 'selecting', organizationSelection: { selectionId: socialOpaque('fresh-selection'), expiresAt: now + 60000, organizations: [{ id: '1001', name: 'Current organization' }] } }, handoff = { ...saved, phase: 'exchanging', expiresAt: now - 1, freshAuthRequired: true, organizationSelection: null, canContinue: true, canCheck: true };
  const state = { handoffs: [handoff] }, merge = runInNewContext(source.slice(start, end) + '\nmodernAttempts;', { state, Map });
  const result = merge({ id: 'linkedin', pendingAttempts: [saved] })[0]; equal(result.phase, 'selecting'); equal(result.expiresAt, saved.expiresAt); equal(result.organizationSelection.selectionId, saved.organizationSelection.selectionId); equal(result.canContinue, false, 'Stale popup state cannot hide the current organization picker or extend its deadline');
  state.handoffs = [{ ...handoff, connectionId: socialOpaque('foreign-connection') }]; const rejected = merge({ id: 'linkedin', pendingAttempts: [saved] })[0]; equal(rejected.connectionId, saved.connectionId); check(!rejected.hasLocalHandoff, 'Mismatched local target cannot overwrite authenticated metadata');
}
const full = genericSocialAccountsFixture({ count: 16, now }); equal(socialAccountConnectorsFromResponse(full).length, 64); check(summarizeGeneric(full, ctx).every(p => p.counts.savedVisible === 16 && p.access.canStartConnection === false), 'Capacity is per provider');
for (const mutate of [v => v.social_connections.providers[0].accounts.push({ ...v.social_connections.providers[0].accounts[0] }), v => v.social_connections.providers[1].accounts[0].connectionId = v.social_connections.providers[0].accounts[0].connectionId, v => v.social_connections.providers[0].pendingAttempts[0].platform = 'x', v => v.social_connections.providers[0].setup.remainingSlots++, v => v.social_connections.schemaVersion = 4]) {
  const value = structuredClone(fixture); mutate(value); assert.throws(() => socialConnectorsFromResponse(value)); checks++; check(summarizeGeneric(value, ctx).every(p => p.metadata === 'invalid'), 'Malformed collections fail closed');
}
check(summarizeGeneric(fixture, { ...ctx, tenantId: 'other-business' }).every(p => p.metadata === 'invalid'), 'Cross-business metadata is rejected');
const ids = { connectionId: socialOpaque('connection-a'), attemptId: socialOpaque('attempt-a'), state: socialOpaque('state-a'), requestId: socialOpaque('request-a') };
const envelope = extra => ({ ok: true, tenant_id: tenant, ...extra }), response = (value, status = 200) => new Response(JSON.stringify(value), { status });
const attempt = (phase = 'completed', extra = {}) => ({ attemptId: ids.attemptId, attemptVersion: 1, platform: 'tiktok', connectionId: ids.connectionId, intent: 'reconnect', phase, expiresAt: now + 300000, freshAuthRequired: false, message: 'Synthetic saved status.', ...extra });
const start = extra => envelope({ oauth: { ...ids, intent: 'reconnect', platform: 'tiktok', attemptVersion: 1, expiresAt: now + 300000, authorizationUrl: `https://www.tiktok.com/v2/auth/authorize/?state=${ids.state}&redirect_uri=${encodeURIComponent(redirect)}`, redirectUri: redirect, callbackOrigin: origin, ...extra } });
function clientFixture(handler) {
  const calls = [], events = new EventTarget(); let current = tenant;
  const client = createGenericSocialOAuthClient({ tenantId: tenant, getTenant: () => current, getToken: () => 'synthetic-session', getSessionId: () => 'synthetic-session-id', eventTarget: events, fetcher: async (url, options) => { calls.push({ url, options }); return handler(url, options, calls.length); } });
  return { client, calls, switch() { current = 'other-business'; events.dispatchEvent(new Event('pf:business-switch-start')); } };
}
const raw = { platform: 'tiktok', intent: 'reconnect', connectionId: ids.connectionId, expectedRevision: 7, requestId: ids.requestId };
{
  const f = clientFixture(async (_u, _o, n) => { if (n === 1) throw new TypeError('Synthetic interrupted response'); return response(start()); });
  await f.client.start(raw); equal(f.calls.length, 2); equal(f.calls[0].options.body, f.calls[1].options.body, 'One bounded retry retains exact target and nonce'); equal(JSON.parse(f.calls[0].options.body), raw); check(f.calls.every(c => c.options.cache === 'no-store'), 'OAuth requests are never cached'); f.client.destroy();
}
{
  const f = clientFixture(async () => response(start())); await rejects(f.client.start({ ...raw, intent: 'add' })); equal(f.calls.length, 0, 'Add cannot inherit a reconnect target'); f.client.destroy();
}
{
  const f = clientFixture(async () => response(start({ connectionId: socialOpaque('other-target') }))); await rejects(f.client.start(raw)); f.client.destroy();
}
{
  const f = clientFixture(async () => response(envelope({ recovered: true, attempt: attempt() }))); equal((await f.client.start(raw)).attempt.connectionId, ids.connectionId, 'Terminal idempotent retry reports prior result without another popup URL'); f.client.destroy();
}
{
  const f = clientFixture(async () => response(envelope({ attempt: attempt('completed', { connectionId: socialOpaque('wrong-target') }) }))); await rejects(f.client.complete({ ...ids, platform: 'tiktok', attemptVersion: 1, code: 'synthetic-code' })); f.client.destroy();
}
{
  const f = clientFixture(async () => response(envelope({ attempt: attempt('completed', { platform: 'linkedin' }) }))), selected = { ...ids, platform: 'linkedin', attemptVersion: 1, selectionId: socialOpaque('selection'), organizationId: '9999999999999999999' };
  await f.client.selectOrganization(selected); equal(JSON.parse(f.calls[0].options.body), { attemptVersion: 1, selectionId: selected.selectionId, organizationId: selected.organizationId }); check(!f.calls[0].options.body.includes('synthetic-code'), 'Organization selection never replays an OAuth code'); await rejects(f.client.selectOrganization({ ...selected, platform: 'x' })); equal(f.calls.length, 1); f.client.destroy();
}
{
  let release; const f = clientFixture(() => new Promise(resolve => release = resolve)), pending = f.client.start(raw); await Promise.resolve(); f.switch(); check(f.calls[0].options.signal.aborted, 'Business changes abort held requests'); release(response(start())); await rejects(pending, e => e.name === 'AbortError');
}
{
  const listeners = new Set(), popups = [], receipts = [], descriptors = [], completed = [], cancelled = [];
  const windowObject = { location: { origin, hostname: 'app.phantomforce.online' }, open() { const popup = { closed: false, location: { replace(url) { popup.url = url; } }, close() { popup.closed = true; } }; popups.push(popup); return popup; }, addEventListener(name, fn) { if (name === 'message') listeners.add(fn); }, removeEventListener(_name, fn) { listeners.delete(fn); } };
  const started = [];
  const client = { active: () => true, async start(input) { const i = started.length, value = { ...start().oauth, attemptId: socialOpaque('parallel-attempt-' + i), connectionId: socialOpaque('parallel-target-' + i), state: socialOpaque('parallel-state-' + i), intent: input.intent }; value.authorizationUrl = `https://www.tiktok.com/v2/auth/authorize/?state=${value.state}&redirect_uri=${encodeURIComponent(redirect)}`; started.push(value); return envelope({ oauth: value }); }, async complete(input) { completed.push(input); return envelope({ attempt: attempt('completed', { ...input, intent: 'add' }) }); }, async status(input) { return envelope({ attempt: attempt('pending', input) }); }, async cancel(input) { cancelled.push(input); return envelope({ attempt: attempt('cancelled', { ...input, intent: 'add' }) }); } };
  const flows = createGenericSocialAccountFlows({ client, windowObject, wait: async () => {}, onState: values => descriptors.push(values), onReceipt: value => receipts.push(value) });
  try {
    await flows.connect({ platform: 'tiktok', intent: 'add' }); await flows.connect({ platform: 'tiktok', intent: 'add' }); equal(popups.length, 2); equal(listeners.size, 2);
    const emit = async (source, value) => { for (const listener of [...listeners]) await listener({ origin, source, data: { protocol: GENERIC_SOCIAL_CALLBACK_PROTOCOL, type: 'authorization_response', state: value.state, code: 'synthetic-code' } }); };
    await emit(popups[1], started[0]); equal(completed.length, 0, 'A sibling window cannot complete the other state');
    await emit(popups[0], started[0]); equal(completed.length, 1); equal(completed[0].connectionId, started[0].connectionId); check(popups[0].closed && !popups[1].closed && listeners.size === 1, 'Finishing A preserves B window and relay');
    await flows.cancel(started[1].attemptId); equal(cancelled.length, 1); equal(cancelled[0].connectionId, started[1].connectionId); equal(receipts.length, 2);
    check(descriptors.flat().every(d => !('state' in d) && !('url' in d) && !('code' in d)), 'Only safe account-bound handoff descriptors reach the UI');
  } finally { flows.destroy(); }
  equal(listeners.size, 0); check(popups.every(p => p.closed), 'Disposal closes only owned popups');
}
console.log(JSON.stringify({ ok: true, suite: 'multiple-social-account-client', checks, syntheticOnly: true, providerRequests: 0 }));
