import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { audienceContentGroups, contentEvidenceUrl, renderAudienceContentEvidence } from '../app/js/social-audience-insights.js';

const observedAt = '2026-11-24T16:00:00.000Z';
const item = (id, views, extra = {}) => ({ contentId: id, title: `Content ${id}`, publishedAt: '2026-11-20T12:00:00.000Z', url: `https://www.youtube.com/watch?v=${id}`, metrics: { views }, observationId: 'observation-1', observedAt, period: 'Latest 20 videos · lifetime counts', ...extra });
const account = (extra = {}) => ({ platform: 'youtube', accountId: 'channel-1', fresh: true, rankingMetric: 'views', latestObservationId: 'observation-1', observedAt, period: 'Latest 20 videos · lifetime counts', metricDefinitions: { views: { label: 'Video views' } }, topContent: [item('zero', 0), item('winner', 70), item('missing', null)], ...extra });
assert.deepEqual(audienceContentGroups(), []);
assert.deepEqual(audienceContentGroups({ accounts: [{ ...account(), topContent: [], metrics: { views: 999999 } }] }), [], 'Account totals must never fabricate per-content evidence.');
const groups = audienceContentGroups({ accounts: [account()] });
assert.equal(groups.length, 1);
assert.equal(groups[0].metric, 'views');
assert.equal(groups[0].reportedItems, 2);
assert.equal(groups[0].retainedItems, 3);
assert.deepEqual(groups[0].items.map(row => [row.contentId, row.value]), [['winner', 70], ['zero', 0]], 'Missing metrics are excluded and a measured zero stays visible.');
assert.equal(audienceContentGroups({ accounts: [account({ topContent: [item('foreign', 5000, { observationId: 'another-observation' }), item('wrong-window', 9000, { period: 'Another window' }), item('current', 4)] })] })[0].items.length, 1, 'Rankings cannot mix observation windows.');
assert.equal(audienceContentGroups({ accounts: [account(), account({ accountId: 'channel-2', topContent: [item('other-account', 900)] })] }).length, 2, 'Separate accounts must never merge into a cross-account leaderboard.');
assert.equal(audienceContentGroups({ accounts: [account({ topContent: Array.from({ length: 20 }, (_, i) => item(String(i), i)) })] })[0].items.length, 6);
assert.equal(audienceContentGroups({ accounts: [account({ observedAt: 'invalid' }), account({ platform: 'unknown' })] }).length, 0);
assert.equal(audienceContentGroups({ accounts: [account({ fresh: false })] }).length, 0, 'Stale or disconnected accounts must never rank an old topContent array.');
assert.equal(contentEvidenceUrl('youtube', 'javascript:alert(1)'), '');
assert.equal(contentEvidenceUrl('youtube', 'https://youtube.com.evil.example/watch?v=1'), '');
assert.equal(contentEvidenceUrl('youtube', 'https://name:password@youtube.com/watch?v=1'), '');
assert.equal(contentEvidenceUrl('youtube', 'http://youtube.com/watch?v=1'), '');
assert.equal(contentEvidenceUrl('youtube', 'https://youtu.be/real-id'), 'https://youtu.be/real-id');
const html = renderAudienceContentEvidence({ accounts: [account({ topContent: [item('unsafe', 0, { title: '<img src=x onerror=alert(1)>', url: 'https://evil.example/' })] })] });
assert.match(html, /&lt;img/);
assert.doesNotMatch(html, /<img|href="https:\/\/evil/);
assert.doesNotMatch(html, /observation-1|retained observation/);
assert.match(html, /Synced /);
assert.match(html, /lifetime counts/);
assert.match(html, /recent sample only/);
assert.match(html, /<b>0<\/b>/);
assert.match(html, /public source URL unavailable/);

// Exercise the real browser request lifecycle without a browser or network.
const source = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8');
const loader = source.slice(source.indexOf('async function refreshAudienceInsights'), source.indexOf('function analyticsConnectionRevision'));
let tenant = 'business-a', resolveRequest;
const state = { loaded: false, loading: false, requestId: 0, data: null, error: '' };
const connectorState = { generation: 1 };
let renders = 0;
const api = runInNewContext(loader + '\nrefreshAudienceInsights;', {
  audienceInsightsState: state, analyticsConnectorState: connectorState, analyticsTenantId: () => tenant,
  withAnalyticsTenant: path => `${path}?tenant_id=${tenant}`,
  analyticsApi: () => new Promise(resolve => { resolveRequest = resolve; }),
  renderAnalytics: () => { renders++; },
});
const old = api({ isConnected: true }, {});
tenant = 'business-b'; connectorState.generation++;
resolveRequest({ insights: { tenantId: 'business-a', accounts: [account()] } });
await old;
assert.equal(state.data, null);
assert.equal(renders, 0, 'A late business response must not repaint content evidence.');
state.loading = false;
const wrongInnerTenant = api({ isConnected: true }, {});
resolveRequest({ insights: { tenantId: 'business-a', accounts: [account()] } });
await wrongInnerTenant;
assert.match(state.error, /another business/);
assert.equal(state.data, null);
state.loaded = false;
const current = api({ isConnected: true }, {});
resolveRequest({ insights: { tenantId: 'business-b', accounts: [] } });
await current;
assert.equal(state.data.tenantId, 'business-b');
assert.equal(state.data.accounts.length, 0);
console.log(JSON.stringify({ ok: true, suite: 'social-audience-insights', sourceBoundRankings: true, sampleLimits: true, unavailableVsZero: true, safeSourceLinks: true, staleResponseDefense: true }));
