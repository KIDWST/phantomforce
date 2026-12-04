import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMetricoolVideos, metricoolVideoSourceUrl, metricoolVideoMetric, metricoolVideoValue, selectMetricoolVideos } from '../app/js/metricool-video-library.js';
import { createMetricoolAnalyticsClient } from '../app/js/metricool-analytics.js';
let checks = 0;
const equal = (a, b, message) => { assert.deepEqual(a, b, message); checks++; }, check = (value, message) => { assert.ok(value, message); checks++; };
const tenant = 'client-chicagoshots';
const metric = (id, value, unit = 'count', label = id) => ({ id, label, name: label, aggregation: 'SUM', value, unit });
function fixture(network = 'youtube') {
  return { ok: true, tenant_id: tenant, canManage: true, connection: { version: 9 }, ignoredSecret: 'not retained', videoReport: { brandId: 'brand-owned', network, days: 30, from: '2026-11-03', to: '2026-12-02', observedAt: '2026-12-03T12:00:00Z', timezone: 'America/Chicago', truncated: false,
    coverage: { connector: 'Published video source', connectors: ['all videos'], requestedDays: 30, returnedRows: 3, retainedRows: 3, excludedRows: 0, completeness: 'bounded_provider_response', missingValues: 'unavailable_not_zero', detail: 'Only returned provider rows; complete inventory is not claimed.' },
    rows: [
      { id: network + '-zero', network, contentId: 'same-content-id', title: '<script>Title remains text</script>', caption: null, publishedAt: '2026-11-05T12:00:00Z', publishedDate: '2026-11-05', thumbnailUrl: null, url: 'https://www.youtube.com/watch?v=same-content-id', metrics: [metric('views', 0), metric('watch', 0, 'minutes', 'Average watch time')] },
      { id: network + '-missing', network, contentId: 'missing', title: 'Missing values', caption: 'No substituted numbers', publishedAt: null, publishedDate: null, thumbnailUrl: null, url: null, metrics: [metric('views', null), metric('watch', '00:30', 'unknown', 'Watch time')] },
      { id: network + '-high', network, contentId: 'high', title: 'Highest video', caption: null, publishedAt: '2026-12-01T12:00:00Z', publishedDate: '2026-12-01', thumbnailUrl: null, url: 'https://youtu.be/high', metrics: [metric('views', 50), metric('rate', 2, 'per_1000_reached', 'Engagement')] },
    ] } };
}
const parsed = parseMetricoolVideos(fixture()), report = parsed.videoReport;
equal(parsed.connection.version, 9); check(Object.isFrozen(report.rows[0].metrics[0]) && Object.isFrozen(report.rows), 'Parsed private evidence is immutable'); check(!Object.hasOwn(parsed, 'ignoredSecret'), 'Unknown private fields are not retained');
equal(metricoolVideoValue(metricoolVideoMetric(report.rows[0], 'views')), '0', 'Measured zero remains zero');
equal(metricoolVideoValue(metricoolVideoMetric(report.rows[0], 'watch')), '0 min', 'Verified units remain explicit');
equal(metricoolVideoValue(metricoolVideoMetric(report.rows[1], 'views')), 'Unavailable', 'Missing is not zero');
equal(metricoolVideoValue(metricoolVideoMetric(report.rows[1], 'watch')), '00:30 · unit not reported', 'Unverified time text is not converted into seconds');
equal(metricoolVideoValue(report.rows[2].metrics[1]), '2 / 1,000 reached', 'Per1000 engagement is not mislabeled percent');
equal(metricoolVideoMetric({ metrics: [metric('duration', 5, 'minutes', 'Average view duration')] }, 'views'), null, 'Duration cannot masquerade as views');
equal(selectMetricoolVideos([report], { sort: 'views' }).map(row => row.id), ['youtube-high', 'youtube-zero', 'youtube-missing'], 'Null sorts after measured zero');
equal(selectMetricoolVideos([report], { search: 'substituted' }).map(row => row.id), ['youtube-missing'], 'Search includes returned captions');
equal(selectMetricoolVideos([report], { platform: 'instagram' }), [], 'Network filter retains exact identity');
const sibling = parseMetricoolVideos(fixture('instagram')).videoReport;
equal(selectMetricoolVideos([report, sibling]).length, 6, 'Equal content IDs on different platforms remain separate uploads');
for (const [network, url] of [['youtube', 'javascript:alert(1)'], ['youtube', 'https://youtube.com.evil.invalid/x'], ['instagram', 'https://www.youtube.com/watch?v=wrong'], ['facebook', 'https://user:secret@facebook.com/video']]) equal(metricoolVideoSourceUrl(network, url), '', 'Untrusted source link omitted');
equal(metricoolVideoSourceUrl('youtube', 'https://youtu.be/video'), 'https://youtu.be/video');
for (const mutate of [
  value => value.tenant_id = 'gridiron-queens', value => value.connection.version = -1, value => value.videoReport.network = 'unknown', value => value.videoReport.days = 7,
  value => value.videoReport.from = '2026-11-04', value => value.videoReport.to = '2026-02-30', value => value.videoReport.timezone = 'Unknown/Zone',
  value => value.videoReport.coverage.retainedRows = 4, value => value.videoReport.coverage.returnedRows = 2, value => value.videoReport.coverage.missingValues = 'zero',
  value => value.videoReport.rows[0].network = 'facebook', value => value.videoReport.rows[1].id = value.videoReport.rows[0].id,
  value => value.videoReport.rows[0].metrics.push({ ...value.videoReport.rows[0].metrics[0] }), value => value.videoReport.rows[0].metrics[0].value = '123',
  value => value.videoReport.rows[0].metrics[0].unit = 'guessed', value => value.videoReport.rows[0].metrics[0].value = Infinity,
  value => value.videoReport.rows = Array.from({length:201}, () => value.videoReport.rows[0]),
]) { const value = fixture(); mutate(value); assert.throws(() => parseMetricoolVideos(value)); checks++; }
const empty = fixture(); empty.videoReport.rows = []; empty.videoReport.coverage.retainedRows = 0; empty.videoReport.coverage.returnedRows = 0; equal(parseMetricoolVideos(empty).videoReport.rows, [], 'Empty response is preserved without synthetic rows');
{
  const scope = { tenant, token: 'synthetic-token', session: 'synthetic-session', identity: 'synthetic-owner' }, events = new EventTarget(), calls = []; let release;
  const client = createMetricoolAnalyticsClient({getTenant:()=>scope.tenant,getToken:()=>scope.token,getSessionId:()=>scope.session,getIdentity:()=>scope.identity,eventTarget:events,fetcher:(url,options)=>{calls.push({url,options});return new Promise(resolve=>release=resolve)}});
  const pending = client.videos(8, 'youtube', 30); equal(calls[0].url, '/api/business-workspaces/metricool/videos'); equal(JSON.parse(calls[0].options.body), {expectedVersion:8,network:'youtube',days:30}); equal(calls[0].options.headers['x-phantomforce-session'],scope.session); release(new Response(JSON.stringify(fixture()))); equal((await pending).connection.version,9,'Token refresh may return a newer exact version');
  const old = client.videos(9,'instagram',14); scope.session='different-session'; release(new Response(JSON.stringify(fixture('instagram')))); await assert.rejects(old,{name:'AbortError'}); checks++; check(!client.active(),'A late response after sign-in change cannot publish private video rows'); client.destroy();
}
for (const status of [401,403]) {
  let invalidated=0; const client=createMetricoolAnalyticsClient({getTenant:()=>tenant,eventTarget:new EventTarget(),onInvalidate:()=>invalidated++,fetcher:async()=>new Response('{}',{status})});
  await assert.rejects(client.videos(1,'youtube',30), error=>error.status===status); checks++; equal(invalidated,1); check(!client.active(),'Native denial closes private client');
}
const source = readFileSync(new URL('../app/js/metricool-video-library.js',import.meta.url),'utf8');
check(!/localStorage\.|sessionStorage\.|indexedDB\.|document\.cookie|\binnerHTML\b|setInterval\s*\(/u.test(source),'Video data stays memory-only, text-safe and without provider polling');
console.log(JSON.stringify({ok:true,suite:'metricool-video-library',checks,syntheticOnly:true,noProviderCalls:true}));
