import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { socialConnectorsFromResponse, socialAccountConnectorsFromResponse, socialPreflightFromResponse } from '../app/js/social-connection-state.js';
import { audienceContentGroups, renderAudienceContentEvidence } from '../app/js/social-audience-insights.js';

const source = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8');
const actual = source.slice(source.indexOf('const LIVE_ANALYTICS_PLATFORMS')).replace('export function renderAnalytics', 'function renderAnalytics');
const platforms = ['youtube', 'instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'pinterest'].map(id => ({ id, name: id === 'x' ? 'X' : id, color: '#8899aa', connectMode: 'manual', handle: `public-${id}`, enabled: false }));
const ids = ['A'.repeat(43), 'B'.repeat(43)], updatedAt = '2026-12-02T10:00:00.000Z';
let tenant = 'fixture-business-a', token = 'fixture-session-a', statusCalls = 0, mode = 'ok', malformed = false, release;
const writes = [], requests = [], profiles = structuredClone(platforms), window = new EventTarget(), document = new EventTarget();
window.location = { hash: '' }; document.hidden = false;
function metadata() {
  return { ok: true, tenant_id: tenant, can_manage_accounts: true, social_connections: { schemaVersion: 3, providers: ['tiktok', 'x', 'linkedin', 'pinterest'].map(provider => {
    const accounts = provider === 'x' ? ids.map((connectionId, index) => ({ provider, connectionId, revision: 1, canReconnect: true, connectionStatus: mode === 'reauth-b' && index === 1 ? 'REAUTH_REQUIRED' : 'CONNECTED', capabilityStatus: 'ANALYTICS_READY',
      displayName: `Private account ${index ? 'Beta' : 'Alpha'}`, username: `private-${index}`, accountId: String(101 + index), connectionUpdatedAt: updatedAt, customerMessage: 'Ready', grantedCapabilities: ['account_metrics'] })) : [];
    return { provider, name: provider, globallyAvailable: true, accounts, pendingAttempts: [], setup: { state: 'app_available', maxAccounts: 16, reservedCount: accounts.length, remainingSlots: 16 - accounts.length, canConnect: true } };
  }) } };
}
function snapshot(index, revision = 1) {
  return { ok: true, tenant_id: tenant, connectionId: malformed ? ids[1 - index] : ids[index], revision, analytics: { schemaVersion: 2, platform: 'x', accountId: String(101 + index), connectionIncarnation: ids[index], connectionRevision: revision, connectionUpdatedAt: updatedAt,
    syncedAt: new Date().toISOString(), followers: index ? 200 : 0, likes: index ? 2 : 1, source: 'Synthetic account read', metricDefinitions: {}, seriesKind: 'none' } };
}
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const fetcher = async (path, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null; requests.push({ path, init, body });
  if (path.includes('/status')) { statusCalls++; if (mode === 'status-401') return json({ ok: false, error: 'PRIVATE RAW DIAGNOSTICS' }, 401); return json(metadata()); }
  if (path.includes('/insights')) return json({ ok: true, tenant_id: tenant, insights: { tenantId: tenant, accounts: [] } });
  if (path.includes('/sync')) {
    if (mode === 'held') await new Promise(resolve => { release = resolve; });
    if (mode === 'forbidden') return json({ ok: false, error: 'PRIVATE RAW DIAGNOSTICS' }, 403);
    if (mode === 'failed-b' && body.connectionId === ids[1]) { mode = 'reauth-b'; return json({ ok: false, error: 'PRIVATE RAW DIAGNOSTICS' }, 503); }
    return json(snapshot(ids.indexOf(body.connectionId), mode === 'newer' ? 2 : 1));
  }
  throw Error('Unexpected isolated request');
};
const api = runInNewContext(actual + '\n({ state: analyticsConnectorState, evidence: audienceInsightsState, analyticsAccountKey, acceptAnalyticsStatus, syncAccountsFromConnectors, syncAnalyticsTenant, syncLiveAnalyticsAccount, refreshLiveAnalytics, liveAnalyticsIsFresh, clearPrivateAnalytics, visibleAudienceInsights, analyticsAudienceEvidence, renderAnalytics, ensureSocialOAuthListener, accountAnalyticsRow });', {
  PLATFORMS: platforms, loadSocialAccounts: () => structuredClone(profiles), saveSocialAccounts: value => writes.push(structuredClone(value)),
  currentTenantId: () => tenant, currentWs: () => tenant, session: { token: () => token, get: () => ({ sessionId: token }) }, ctx: { session: {} },
  socialConnectorsFromResponse, socialAccountConnectorsFromResponse, socialPreflightFromResponse, renderAudienceContentEvidence,
  fetch: fetcher, AbortController, setTimeout, clearTimeout, Event, EventTarget, window, document, GENERIC_SOCIAL_CHANGED_EVENT: 'fixture-social-changed',
  K: String, kpi: (label, value) => `<b>${label}:${value}</b>`, ago: () => 'now', svgIc: () => '', socialStatus: () => 'linked',
});
let checks = 0;
const equal = (actual, expected, label) => { assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, label); checks++; };
const check = (value, label) => { assert.ok(value, label); checks++; };
api.syncAnalyticsTenant(); let accounts = api.acceptAnalyticsStatus(metadata());
equal(accounts.filter(row => row.connectionId).map(row => row.id), ids.map(id => `x:${id}`), 'Actual normalization and Analytics use distinct explicit source keys for two accounts of one provider');
equal(profiles, platforms, 'Server account projections never replace publishing/profile targets');
await api.syncLiveAnalyticsAccount(accounts.find(row => row.connectionId === ids[0]), accounts);
equal(requests.at(-1).body, { tenant_id: tenant, platform: 'x', connectionId: ids[0], expectedRevision: 1 }, 'Selected account sync sends exact record and revision');
check(api.liveAnalyticsIsFresh(accounts.find(row => row.connectionId === ids[0])), 'Verified zero-valued A snapshot remains current live data');
check(!accounts.find(row => row.connectionId === ids[1]).analytics, 'A response never populates B cache');
equal(writes, [], 'Live snapshots and private account metadata never enter browser persistence');
malformed = true;
await assert.rejects(api.syncLiveAnalyticsAccount(accounts.find(row => row.connectionId === ids[1]), accounts), error => error.code === 'response_scope_mismatch'); checks++;
check(!accounts.find(row => row.connectionId === ids[1]).analytics, 'Wrong-record receipt is rejected before caching'); malformed = false;
mode = 'newer'; await assert.rejects(api.syncLiveAnalyticsAccount(accounts.find(row => row.connectionId === ids[1]), accounts), error => error.code === 'response_scope_mismatch'); checks++;
check(!accounts.find(row => row.connectionId === ids[1]).analytics, 'A held result cannot bind a newer same-account revision'); mode = 'ok';
const quiet = { isConnected: false };
await api.refreshLiveAnalytics(quiet, accounts, {}, { force: true, accountKey: `x:${ids[1]}` });
equal(requests.filter(row => row.body?.connectionId).map(row => row.body.connectionId), [ids[0], ids[1], ids[1], ids[1]], 'Per-row refresh targets only the explicitly selected B account');
accounts = api.state.accountRows;
check(accounts.find(row => row.connectionId === ids[0]).analytics && accounts.find(row => row.connectionId === ids[1]).analytics, 'A and B retain independent memory snapshots');
mode = 'failed-b'; const beforeStatus = statusCalls;
await api.refreshLiveAnalytics(quiet, accounts, {}, { force: true, accountKey: `x:${ids[1]}` });
equal(statusCalls - beforeStatus, 2, 'Source failure requires fresh metadata before retaining siblings');
accounts = api.state.accountRows;
check(accounts.find(row => row.connectionId === ids[0]).analytics && !accounts.find(row => row.connectionId === ids[1]).analytics, 'B reauthorization clears only B while freshly authorized A remains');
check(!JSON.stringify(api.state.sync).includes('PRIVATE RAW DIAGNOSTICS'), 'Raw server/provider diagnostics never reach account status');
await api.refreshLiveAnalytics(quiet, accounts, {}, { force: true, accountKey: `x:${ids[1]}` });
check(api.state.accountRows.find(row => row.connectionId === ids[0]).analytics, 'A survives a targeted refresh of unavailable B');
mode = 'ok'; api.acceptAnalyticsStatus(metadata()); accounts = api.state.accountRows;
const root = { isConnected: true, innerHTML: '', querySelectorAll: () => [], querySelector: () => null, replaceChildren() { this.innerHTML = ''; } };
api.evidence.loaded = true;
api.renderAnalytics(root, { esc: String }, { skipAutoRefresh: true });
check(root.innerHTML.includes('Private account Alpha') && root.innerHTML.includes('Private account Beta') && root.innerHTML.includes(`data-an-sync="x:${ids[0]}"`) && root.innerHTML.includes(`data-an-sync="x:${ids[1]}"`), 'Actual Analytics renderer distinguishes both names and exact account buttons');
const observation = index => ({ platform: 'x', accountId: String(101 + index), connectionId: ids[index], revision: 1, fresh: true, rankingMetric: 'views', latestObservationId: `observation-${index}`, observedAt: updatedAt, period: 'Recent posts', accountLabel: 'Untrusted historical label',
  topContent: [{ contentId: `post-${index}`, title: `Fixture post ${index}`, metrics: { views: index + 1 }, observationId: `observation-${index}` }] });
const evidence = { accounts: [observation(0), observation(1)] }, visible = api.visibleAudienceInsights(evidence);
equal(visible.accounts.map(row => row.accountLabel), ['Private account Alpha', 'Private account Beta'], 'Actual source assigns each comparison the exact current account label');
const compared = api.analyticsAudienceEvidence(evidence);
check(compared.includes('<h4>X · Private account Alpha · recent posts</h4>') && compared.includes('<h4>X · Private account Beta · recent posts</h4>'), 'Actual comparison renderer visibly identifies two accounts of one platform');
equal(api.visibleAudienceInsights({ accounts: [{ ...observation(0), revision: 2 }, { ...observation(1), connectionId: 'C'.repeat(43) }, { ...observation(0), accountId: 'foreign-identity' }] }).accounts, [], 'Newer revisions, unknown records and mismatched identities cannot receive or display current account labels');
const legacy = { ...observation(0), platform: 'youtube', connectionId: undefined, revision: undefined };
check(api.analyticsAudienceEvidence({ accounts: [legacy] }).includes('<h4>YouTube · recent videos</h4>') && !api.analyticsAudienceEvidence({ accounts: [legacy] }).includes('Untrusted historical label'), 'Unproven legacy records retain a plain platform label');
const currentAlpha = api.state.connectors.find(row => row.connectionId === ids[0]);
currentAlpha.savedConnection.accountName = '<img src=x onerror=alert(1)> & "Alpha"' + 'Q'.repeat(200);
const escaped = api.analyticsAudienceEvidence({ accounts: [observation(0)] });
check(escaped.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Alpha&quot;') && !escaped.includes('<img') && !escaped.includes('Q'.repeat(161)), 'Current comparison labels are bounded and HTML escaped by the real renderer');
check(audienceContentGroups({ accounts: [{ ...observation(0), accountLabel: 'Z'.repeat(200) }] })[0].accountLabel.length === 160, 'The renderer caps account labels independently of source normalization');
currentAlpha.savedConnection.accountName = 'Private account Alpha';
mode = 'forbidden';
await api.refreshLiveAnalytics(quiet, accounts, {}, { force: true, accountKey: `x:${ids[0]}` });
equal([api.state.connectors.length, api.state.accountRows.length, api.evidence.data], [0, 0, null], '401/403 source authority loss clears every private live account/evidence projection');
check(!root.innerHTML.includes('Private account'), 'Authority loss immediately removes old private identities from the mounted DOM');
mode = 'ok'; accounts = api.acceptAnalyticsStatus(metadata()); api.evidence.loaded = true; api.renderAnalytics(root, { esc: String }, { skipAutoRefresh: true });
window.dispatchEvent(new Event('pf:session-change'));
check(!root.innerHTML && !api.state.accountRows.length && !api.state.connectors.length, 'Global sign-in invalidation synchronously clears private DOM and memory');
api.syncAnalyticsTenant(); accounts = api.acceptAnalyticsStatus(metadata());
mode = 'held'; const held = api.refreshLiveAnalytics(quiet, accounts, {}, { force: true, accountKey: `x:${ids[0]}` });
for (let count = 0; !release && count < 100; count++) await new Promise(resolve => setTimeout(resolve, 1));
check(typeof release === 'function', 'Selected source read reached the controlled async boundary');
tenant = 'fixture-business-b'; token = 'fixture-session-b'; api.syncAnalyticsTenant(); mode = 'ok'; release(); await held;
check(!api.state.accountRows.length && !api.state.connectors.length, 'Held previous-workspace response cannot restore old accounts after a scope switch');
equal(writes, [], 'Every real Analytics source operation remained memory-only and left publishing profiles untouched');
check(requests.every(row => row.init.cache === 'no-store' && row.init.redirect === 'error' && !row.path.includes('publish')), 'Analytics only uses private bounded reads/sync, never publication');
console.log(`Social multi-account Analytics: ${checks} actual-source integration checks passed; synthetic HTTP only.`);
