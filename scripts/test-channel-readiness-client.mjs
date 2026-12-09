/* Synthetic metadata through the actual scoped channel and native clients.
 * No provider calls, browser storage or automatic activity sync. */
import assert from 'node:assert/strict';
import { createChannelReadinessClient, channelReadinessCards } from '../app/js/channel-readiness.js';
import { createChannelMetadataFixtures, createChannelMetadataGetFetcher, CHANNEL_METADATA_DEFAULTS } from './fixtures/channel-readiness-metadata.mjs';
import { genericSocialAccountsFixture } from './fixtures/generic-social-accounts.mjs';

let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const ctx = CHANNEL_METADATA_DEFAULTS;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
function fixture(scenario = 'healthy_attention', override) {
  const data = createChannelMetadataFixtures(scenario), events = new EventTarget(), calls = [], updates = [];
  let tenant = ctx.tenantId, token = '', login = ctx.sessionId, invalidated = 0;
  const fixed = createChannelMetadataGetFetcher(data, { onRequest: value => calls.push(value) });
  const fetcher = override ? (url, init) => override(url, init, fixed, data) : fixed;
  const client = createChannelReadinessClient({ getTenant: () => tenant, getToken: () => token, getSessionId: () => login,
    // A caller-supplied identity does not replace independent token/session checks.
    getIdentity: () => 'fixed-test-identity', eventTarget: events, fetcher, now: () => ctx.now,
    onUpdate: value => updates.push(value), onInvalidate: () => invalidated++ });
  return { client, data, events, calls, updates, get invalidated() { return invalidated; },
    tenant(value) { tenant = value; }, token(value) { token = value; }, login(value) { login = value; } };
}

{
  const f = fixture();
  equal(f.calls.length, 0, 'Constructing the client does not poll metadata');
  const pending = f.client.refresh();
  equal(f.client.refresh(), pending, 'Concurrent status refreshes share one bounded batch');
  const view = await pending;
  equal(f.calls.length, 5, 'Eight provider summaries require exactly five metadata GETs');
  equal(view.providers.map(value => value.id), ['gmail', 'youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest']);
  check(view.providers.every(value => value.load.state === 'ready'), 'Every valid source can finish independently');
  check(!view.loading && view.checkedAt === new Date(ctx.now).toISOString(), 'Status check time is separate from saved observation times');
  const encoded = JSON.stringify(view);
  for (const secret of ['synthetic-mailbox@example.invalid', 'm18-synthetic-google', 'Synthetic Page A', 'Synthetic YouTube channel A', f.data.facebook.records[0].recordId]) {
    check(!encoded.includes(secret), 'Provider identity and opaque record references are discarded before snapshot');
  }
  const cards = channelReadinessCards(view, { intentChannels: [{ id: 'instagram', name: '<img src=x>', detail: 'Priority <script>bad()</script>' }] });
  check(cards.indexOf('data-channel-provider="instagram"') < cards.indexOf('data-channel-provider="gmail"'), 'Brand intent can order fixed provider cards');
  check(!cards.includes('<img') && !cards.includes('<script>') && cards.includes('&lt;img'), 'Intent text is escaped and is not authorization');
  check(cards.includes('Bounded saved coverage') && cards.includes('Historical backfill unavailable'), 'Partial comments and unavailable review history remain explicit');
  check(cards.includes('1 readable connection; 1 needs attention'), 'Mixed healthy and attention connections are explicit in text, independent of badge color');
  check(!cards.includes('Receiving activity') && !cards.includes('Publishing permission granted'), 'The panel does not infer activity or sending from access');
  await f.client.refresh(); equal(f.calls.length, 10, 'Only another explicit refresh starts another metadata batch');
  f.client.destroy(); equal(f.client.snapshot(), null, 'Destroy discards all in-memory summaries'); equal(f.invalidated, 1);
}

{
  const f = fixture('manager_empty'), view = await f.client.refresh(), cards = channelReadinessCards(view);
  check(cards.includes('Connection setup ready') && cards.includes('No saved connections reported'), 'Ready setup and an empty returned connection list remain distinct');
  check(!cards.includes('readable connection') && !cards.includes('Bounded saved coverage'), 'An empty configured workspace claims no read activity');
  check(view.providers.every(value => !value.counts.workspaceTotalsKnown)&&cards.includes('Counts reflect visible connections.')&&!cards.includes('does not report every connection'), 'Returned counts do not claim a complete workspace inventory or imply known omission');
  f.client.destroy();
}

{
  const f = fixture('manager_empty', (url, init, next) => url === '/phantom-ai/ops/social-analytics/status'
    ? json(genericSocialAccountsFixture({ tenantId: ctx.tenantId, now: ctx.now }))
    : next(url, init));
  const view = await f.client.refresh();
  const generic = view.providers.slice(4);
  check(generic.every(provider => provider.load.state === 'ready'), 'Version 3 account envelopes are verified rather than parsed as legacy rows');
  check(generic.every(provider => provider.counts.savedVisible === 2 && provider.counts.attentionVisible === 1 && provider.counts.pendingVisible === 1), 'The scoped client retains distinct saved accounts, reconnect needs and pending sign-ins');
  check(!JSON.stringify(view).includes('synthetic-private-'), 'Version 3 summaries exclude individual account identities');
  f.client.destroy();
}

{
  const f = fixture('member_empty'), view = await f.client.refresh();
  const meta = view.providers.filter(value => ['facebook', 'instagram'].includes(value.id));
  check(meta.every(value => value.setup.reportedCanConnect && !value.access.canStartConnection), 'Platform app readiness does not give members connect authority');
  const cards = channelReadinessCards(view);
  check(cards.includes('No accessible connections reported') && !cards.includes('Manage connections'), 'Filtered empty member views do not claim a workspace total or offer management');
  f.client.destroy();
}

{
  const f = fixture('comments_denied_metrics_available'), view = await f.client.refresh();
  const fb = view.providers.find(value => value.id === 'facebook');
  equal(fb.operations.comments.coverage, { unavailable: 1 });
  equal(fb.operations.analytics.coverage, { ready: 1 });
  check(fb.counts.readableVisible === 1 && fb.load.state === 'ready', 'A comments-specific failure preserves independently authorized metrics');
  f.client.destroy();
}

{
  const f = fixture('manager_empty', (url, init, next, data) => {
    if (url !== '/api/business-workspaces/mailboxes') return next(url, init);
    return json({ ...data.gmail, readiness: { state: 'configuration_required', canConnect: false, message: 'Synthetic configuration fallback without inventory access.' } });
  });
  const view = await f.client.refresh(), gmail = view.providers.find(value => value.id === 'gmail');
  check(!gmail.counts.workspaceTotalsKnown, 'An unconfigured fallback does not establish a complete manager inventory');
  const card = channelReadinessCards({ ...view, providers: [gmail] });
  check(card.includes('Connection inventory not verified') && !card.includes('No saved connections'), 'Missing configuration cannot be mistaken for an authenticated empty account inventory');
  f.client.destroy();
}

{
  const f = fixture('pending_reconnect'), view = await f.client.refresh();
  for (const id of ['gmail', 'youtube', 'facebook', 'instagram', 'tiktok']) {
    const source = view.providers.find(value => value.id === id);
    check(source.counts.pendingVisible === 1 && source.counts.savedVisible > 0, 'Pending reconnect remains separate from the installed accepted connection');
  }
  f.client.destroy();
}

for (const scenario of ['expired_pending_reconnect', 'fresh_authorization_required_reconnect', 'recovery_required_reconnect', 'retiring_recovery_after_expiry']) {
  const f = fixture(scenario), view = await f.client.refresh();
  check(view.providers.every(value => value.load.state === 'ready'), 'Current DTO shapes remain usable for unfinished authorization states');
  const youtube = view.providers.find(value => value.id === 'youtube'), facebook = view.providers.find(value => value.id === 'facebook');
  const selected = scenario === 'fresh_authorization_required_reconnect' ? facebook : youtube;
  const card = channelReadinessCards({ ...view, providers: [selected] });
  check(!card.includes('sign-in is waiting'), 'Expired or interrupted work is never ordinary sign-in waiting');
  check(card.includes(scenario.includes('recovery') ? 'interrupted authorization needs review' : 'authorization requires a fresh sign-in'), 'The authorization attention reason is visible in text');
  check(selected.counts.savedVisible > 0 && selected.counts.readableVisible > 0, 'Unfinished authorization does not erase the existing accepted connection');
  if (scenario === 'retiring_recovery_after_expiry') equal(selected.counts.freshAuthorizationRequiredVisible, 0, 'Already accepted retirement work is not a request for fresh consent');
  f.client.destroy();
}

{
  const f = fixture(), view = await f.client.refresh(), before = JSON.stringify(view), count = f.calls.length;
  const event = (tenantId, platform) => f.events.dispatchEvent(Object.assign(new Event('pf:social-connection-change'), { detail: { tenant_id: tenantId, platform } }));
  event('another-workspace', 'tiktok'); event(ctx.tenantId, 'facebook');
  equal(JSON.stringify(f.client.snapshot()), before, 'Foreign workspace and native-provider events cannot alter generic status');
  event(ctx.tenantId, 'tiktok');
  const changed = f.client.snapshot();
  check(changed.providers.find(value => value.id === 'tiktok').load.state === 'unchecked', 'A known local generic change clears the old saved-authorization badge');
  check(changed.providers.filter(value => value.id !== 'tiktok').every(value => value.load.state === 'ready'), 'Known local change preserves independent provider metadata');
  equal(f.calls.length, count, 'A local connection event does not automatically poll or sync a provider');
  f.client.destroy();
}

{
  let release;
  const f = fixture('healthy_attention', (url, init, next, data) => url === '/phantom-ai/ops/social-analytics/status' ? new Promise(resolve => { release = () => resolve(json(data.generic)); }) : next(url, init));
  const pending = f.client.refresh();
  f.events.dispatchEvent(Object.assign(new Event('pf:social-connection-change'), { detail: { tenant_id: ctx.tenantId, platform: 'tiktok' } }));
  release(); const view = await pending;
  check(view.providers.find(value => value.id === 'tiktok').load.state === 'unchecked' && view.checkedAt === null, 'A metadata response begun before a known local change cannot resurrect its old authorization badge');
  check(view.providers.find(value => value.id === 'x').load.state === 'ready', 'The same held generic response can still update unrelated current providers');
  f.client.destroy();
}

for (const status of [401, 403, 503]) {
  const f = fixture('healthy_attention', (url, init, next) => url === '/api/business-workspaces/facebook-pages' ? json({ ok: false, code: 'META_PRIVATE', error: 'PRIVATE_DIAGNOSTIC' }, status) : next(url, init));
  const view = await f.client.refresh(), fb = view.providers.find(value => value.id === 'facebook');
  equal(fb.load.state, 'error'); equal(fb.counts.savedVisible, null, 'A denied or failed source has unknown counts');
  check(view.providers.filter(value => value.id !== 'facebook').every(value => value.load.state === 'ready'), 'A failed source preserves all independent provider summaries');
  const cards = channelReadinessCards(view);
  check(!cards.includes('PRIVATE_DIAGNOSTIC') && !cards.includes('META_PRIVATE'), 'Raw server errors never enter the panel');
  check(!cards.slice(cards.indexOf('data-channel-provider="facebook"'), cards.indexOf('data-channel-provider="instagram"')).includes('No saved connections'), 'Unavailable is distinct from empty');
  f.client.destroy();
}

{
  let canceled = false;
  const f = fixture('healthy_attention', (url, init, next) => url === '/api/business-workspaces/facebook-pages' ? new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)); }, cancel() { canceled = true; } })) : next(url, init));
  const view = await f.client.refresh();
  check(canceled && view.providers.find(value => value.id === 'facebook').load.failure === 'invalid_response', 'Oversized metadata is canceled and isolated');
  f.client.destroy();
}

{
  const f = fixture('healthy_attention', (url, init, next, data) => url === '/api/business-workspaces/youtube' ? json({ ...data.youtube, tenant_id: 'another-workspace' }) : next(url, init));
  const view = await f.client.refresh();
  check(view.providers.find(value => value.id === 'youtube').load.state === 'error', 'Wrong-tenant native data cannot become a summary');
  check(view.providers.find(value => value.id === 'facebook').load.state === 'ready', 'Scope rejection for one response preserves another current source');
  f.client.destroy();
}

for (const scope of ['tenant', 'token', 'login']) {
  let release, signal;
  const f = fixture('healthy_attention', (url, init, next, data) => {
    if (url !== '/api/business-workspaces/mailboxes') return next(url, init);
    signal = init.signal;
    return new Promise(resolve => { release = () => resolve(json(data.gmail)); });
  });
  const pending = f.client.refresh();
  await Promise.resolve();
  if (scope === 'tenant') { f.tenant('another-workspace'); f.events.dispatchEvent(new Event('pf:business-switch-start')); }
  if (scope === 'token') { f.token('changed-test-token'); f.events.dispatchEvent(new Event('storage')); }
  if (scope === 'login') { f.login('changed-test-login'); f.events.dispatchEvent(new Event('pf:session-change')); }
  check(signal.aborted && f.client.snapshot() === null, 'Captured scope changes abort requests and clear all summaries');
  release(); await assert.rejects(pending, error => error.name === 'AbortError'); checks++;
  equal(f.invalidated, 1, 'Invalidation is idempotent even when all native children observe the same event');
}

{
  let release, canceled = false;
  const f = fixture('healthy_attention', (url, init, next, data) => {
    if (url !== '/api/business-workspaces/mailboxes') return next(url, init);
    return new Promise(resolve => { release = () => resolve(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(data.gmail))); },
      cancel() { canceled = true; },
    }))); });
  });
  const pending = f.client.refresh();
  f.tenant('another-workspace'); f.events.dispatchEvent(new Event('pf:business-switch-start'));
  release(); await assert.rejects(pending, error => error.name === 'AbortError'); checks++;
  check(canceled, 'A response arriving after scope loss is canceled before any private body reader is created');
}

{
  let held, responseSignal;
  const f = fixture('healthy_attention', (url, init, next, data) => {
    if (url !== '/api/business-workspaces/mailboxes') return next(url, init);
    responseSignal = init.signal;
    return new Response(new ReadableStream({ start(controller) { held = controller; controller.enqueue(new TextEncoder().encode(JSON.stringify(data.gmail).slice(0, 20))); } }));
  });
  const pending = f.client.refresh();
  await Promise.resolve(); await Promise.resolve();
  f.login('replacement-test-login'); f.events.dispatchEvent(new Event('pf:session-change'));
  const count = f.updates.length; held.close();
  await assert.rejects(pending, error => error.name === 'AbortError'); checks++;
  check(responseSignal.aborted && f.client.snapshot() === null && f.updates.length === count, 'Scope loss while a metadata body is streaming clears and prevents any later paint');
}

{
  let f;
  f = fixture('healthy_attention', async (url, init, next) => {
    check(init.cache === 'no-store' && init.redirect === 'error' && init.method === 'GET' && init.body === undefined, 'Transport is private GET-only with no redirect or mutation');
    return next(url, init);
  });
  await f.client.refresh(); f.client.destroy();
}

console.log(JSON.stringify({ ok: true, suite: 'channel-readiness-client', checks, syntheticOnly: true, actualNativeClients: true, providerCalls: 0 }));
