import assert from 'node:assert/strict';
import { projectMetricoolChart } from '../app/js/metricool-chart-data.js';

let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value, message) => { assert.ok(value, message); checks++; };
const column = (id, label = id) => ({ id, label });
const report = (network = 'instagram', columns = [column('date', 'Date'), column('IGEV05', 'Instagram Evolution > Views')], rows = []) => ({
  network, from: '2026-11-19', to: '2026-12-02', observedAt: '2026-12-03T18:00:00Z', timezone: 'America/Chicago', partial: false, columns, rows,
});
{
  const original = report('instagram', undefined, [['2026-12-02', null], ['2026-11-30', 188], ['2026-12-01', 0]]), before = JSON.stringify(original);
  const chart = projectMetricoolChart(original);
  equal(chart.points.length, 14, 'Projection retains the exact fourteen-calendar-day reporting frame');
  equal(chart.points[0], { date: '2026-11-19', value: null, reported: false }, 'A missing calendar day is a gap, never zero');
  equal(chart.points.slice(-3), [{ date: '2026-11-30', value: 188, reported: true }, { date: '2026-12-01', value: 0, reported: true }, { date: '2026-12-02', value: null, reported: true }], 'Unsorted real rows are ordered by date while null and exact zero remain distinct');
  equal(chart.latest, { date: '2026-12-02', value: null }, 'Existing latest field retains the latest returned date including its null');
  equal(chart.latestReturned, chart.latest, 'Explicit latest-returned alias preserves the old returned-row semantics');
  equal(chart.latestAvailable, { date: '2026-12-01', value: 0 }, 'Latest available is a separate dated actual observation, including a real zero');
  equal(chart.segments.map(segment => segment.map(point => point.date)), [['2026-11-30', '2026-12-01']], 'Nulls terminate line segments');
  equal([chart.finiteCount, chart.reportedCount, chart.singlePoint, chart.hasLine], [2, 3, false, true], 'Numeric observations, returned dates and drawable lines have separate meanings');
  equal(JSON.stringify(original), before, 'Projection does not mutate the authorized report');
  check(Object.isFrozen(chart) && Object.isFrozen(chart.metrics) && Object.isFrozen(chart.points[0]) && Object.isFrozen(chart.segments[0]) && Object.isFrozen(chart.latestAvailable), 'Renderer receives immutable data and cannot retarget an issued series');
  original.rows[1][1] = 900; original.columns[1].label = 'Changed outside the chart';
  equal(chart.points.at(-3).value, 188, 'Later caller mutation cannot replace the captured metric value');
  equal(chart.metrics[0].sourceLabel, 'Instagram Evolution > Views', 'The original provider label is retained separately from a friendly label');
}
{
  const chart = projectMetricoolChart(report('instagram', undefined, [['2026-11-30', 0], ['2026-12-02', 5]]));
  equal(chart.segments.map(segment => segment.length), [1, 1], 'Separated observations are separate dots rather than an interpolated line');
  check(!chart.hasLine && !chart.singlePoint, 'Multiple isolated points do not establish a continuous line');
  equal(chart.points.at(-2), { date: '2026-12-01', value: null, reported: false }, 'The unreported day between two observations remains a gap');
  const single = projectMetricoolChart(report('instagram', undefined, [['2026-11-30', 0]]));
  equal([single.finiteCount, single.singlePoint, single.hasLine, single.segments[0].length], [1, true, false, 1], 'One actual observation is rendered as a dot with no inferred trend');
  equal(single.latest, { date: '2026-11-30', value: 0 }, 'KPI carries the latest actual reported date rather than inventing a later observation');
  check(!Object.keys(single).some(key => /change|percent|growth|total|sum|trend/i.test(key)), 'Projection creates no percentage change, summed follower count or trend claim');
  const none = projectMetricoolChart(report('instagram', undefined, [['2026-12-01', null], ['2026-12-02', null]]));
  equal([none.finiteCount, none.hasLine, none.singlePoint, none.segments.length], [0, false, false, 0], 'An all-null reviewed metric has no numeric plot');
  equal(none.latest, { date: '2026-12-02', value: null }, 'An all-null current observation stays unavailable');
  equal(none.latestAvailable, null, 'An all-null metric has no invented available observation');
  equal(projectMetricoolChart(report()).latest, null, 'No returned dates produce no KPI date or value');
  equal(projectMetricoolChart(report()).latestAvailable, null, 'No returned dates produce no available observation');
  equal(projectMetricoolChart(report('instagram', [column('date'), column('unknown')], [['2026-12-02', null]])), null, 'All-null unknown schema does not prove a numeric metric');
}
{
  const value = report('instagram', [column('date'), column('IGEV05', 'Views'), column('IGEV01', 'Followers'), column('IGEV06', 'Reach')],
    [['2026-12-03', null, null, 0], ['2026-12-02', 40, 414, null]]);
  value.from = '2026-11-20'; value.to = '2026-12-03'; value.observedAt = '2026-12-04T12:00:00Z';
  const views = projectMetricoolChart(value), followers = projectMetricoolChart(value, { metricId: 'IGEV01' }), reach = projectMetricoolChart(value, { metricId: 'IGEV06' });
  equal(views.latest, { date: '2026-12-03', value: null }, 'Latest returned Dec3 null remains unchanged');
  equal(views.latestAvailable, { date: '2026-12-02', value: 40 }, 'Headline may use the actual Dec2 views observation with its date');
  equal(followers.latestAvailable, { date: '2026-12-02', value: 414 }, 'Changing metric derives its own actual latest available value');
  equal(reach.latestAvailable, { date: '2026-12-03', value: 0 }, 'A later measured zero outranks older values and nulls');
  equal(views.points.at(-1), { date: '2026-12-03', value: null, reported: true }, 'Headline availability never fills the Dec3 chart gap');
  equal(views.points.length, 14, 'The availability fix does not expand the account report period');
}
{
  for (const [network, ids, expected, label] of [
    ['instagram', ['IGEV01', 'IGEV06', 'IGEV05'], 'IGEV05', 'Views'],
    ['facebook', ['FBEV22', 'FBEV17', 'FBEV49'], 'FBEV49', 'Content views'],
    ['youtube', ['YTEV06', 'YTEV05', 'YTEV01', 'YTEV02'], 'YTEV02', 'Video views'],
  ]) {
    const chart = projectMetricoolChart(report(network, [column('date'), ...ids.map(id => column(id, 'Value'))], [['2026-12-02', ...ids.map((_, index) => index)]]));
    equal(chart.metricId, expected, 'Default metric follows reviewed network priorities rather than provider column order');
    equal(chart.metricLabel, label, 'Reviewed core IDs get useful labels when the supplied label is generic');
    equal(chart.metrics.map(metric => metric.id), ids, 'All verified numeric metric candidates retain exact source IDs and source order');
    const selected = projectMetricoolChart(report(network, [column('date'), ...ids.map(id => column(id))], [['2026-12-02', ...ids.map((_, index) => index)]]), { metricId: ids[0] });
    equal([selected.metricId, selected.metricLabel], [ids[0], ({ instagram: 'Followers', facebook: 'Reel video views', youtube: 'Subscribers lost' })[network]], 'Explicit selection retains its actual metric and an unambiguous fallback meaning');
  }
  const generic = projectMetricoolChart(report('instagram', [column('date'), column('actual-rate', 'InstagramEvolution> Completion rate')], [['2026-12-02', 37.5]]));
  equal([generic.metricId, generic.metricLabel, generic.latest.value], ['actual-rate', 'Completion rate', 37.5], 'A verified generic numeric measure retains its real value and label without converting its units');
  const opaque = projectMetricoolChart(report('tiktok', [column('date'), column('ACTUAL_SOURCE_ID', 'Value')], [['2026-12-02', -2]]));
  equal([opaque.metricLabel, opaque.latest.value], ['ACTUAL_SOURCE_ID', -2], 'Unknown generic labels fall back to the source ID, with no invented semantics or clamping');
  const cross = projectMetricoolChart(report('facebook', [column('date'), column('IGEV05', 'Metric')], [['2026-12-02', 1]]));
  equal(cross.metricLabel, 'IGEV05', 'A field ID from another network does not acquire an inferred friendly meaning');
  const actualLabels = ['Facebook Evolution > Page Media View', 'Facebook Evolution > PageFollowers', 'Facebook Evolution > ReelsVideoViews'];
  const core = projectMetricoolChart(report('facebook', [column('date'), ...['FBEV49', 'FBEV17', 'FBEV22'].map((id, index) => column(id, actualLabels[index]))], [['2026-12-02', 7, 8, 9]]));
  equal(core.metrics.map(metric => [metric.label, metric.sourceLabel]), [['Content views', actualLabels[0]], ['Followers', actualLabels[1]], ['Reel video views', actualLabels[2]]], 'Verified core metrics always use plain meanings while preserving exact provider labels for tooltips');
  const other = projectMetricoolChart(report('instagram', [column('date'), column('IGEV99', 'Facebook Evolution > Followers')], [['2026-12-02', 7]]));
  equal(other.metricLabel, 'Facebook Evolution > Followers', 'A mismatched prefix is preserved rather than rewritten as verified meaning');
  equal(projectMetricoolChart(report('instagram', undefined, [['2026-12-02', 7]]), { metricId: 'removed-source' }), null, 'An unavailable selected metric falls back to the raw table rather than another numeric series');
}
{
  const chart = projectMetricoolChart(report('instagram', [column('IGEV01', 'Followers'), column('date'), column('rate', 'Rate')], [[101, '2026-12-02', 0.25], [100, '2026-11-30', 0.2], [102, '2026-12-01', 0.3]]));
  equal(chart.points.slice(-3).map(point => point.value), [100, 102, 101], 'Follower snapshots remain individual observations, not a sum');
  equal(chart.latest.value, 101, 'KPI is the current returned snapshot rather than a total or maximum');
  const rate = projectMetricoolChart(report('instagram', [column('date'), column('rate', 'Rate')], [['2026-12-01', 0.25], ['2026-12-02', 0.3]]));
  equal(rate.points.slice(-2).map(point => point.value), [0.25, 0.3], 'Rates are neither summed, averaged nor multiplied into guessed percentages');
  const mixed = projectMetricoolChart(report('instagram', [column('date'), column('text'), column('number')], [['2026-12-02', '0', 0]]));
  equal(mixed.metrics.map(metric => metric.id), ['number'], 'Numeric-looking strings remain non-chartable text');
  const leap = report('youtube', [column('date'), column('YTEV01')], [['2024-02-29', 3]]); leap.from = '2024-02-20'; leap.to = '2024-03-04';
  equal(projectMetricoolChart(leap).points.find(point => point.date === '2024-02-29').value, 3, 'Calendar generation preserves a genuine leap day');
}
{
  const base = () => report('instagram', undefined, [['2026-12-02', 0]]);
  const invalid = [
    value => { value.rows.push(['2026-12-02', 1]); },
    value => { value.rows = [['2026-11-18', 1]]; },
    value => { value.rows = [['2026-12-03', 1]]; },
    value => { value.rows = [['2026-11-31', 1]]; },
    value => { value.rows = [['2026-12-02T00:00:00Z', 1]]; },
    value => { value.rows = [[null, 1]]; },
    value => { value.rows = [['2026-12-02']]; },
    value => { value.rows = [['2026-12-02', 0, 4]]; },
    value => { value.rows = Array.from({ length: 1001 }, () => ['2026-12-02', 1]); },
    value => { value.columns.push(column('IGEV05')); },
    value => { value.columns = [column('day'), column('IGEV05')]; },
    value => { value.columns[0].id = 'date\n'; },
    value => { value.columns[1].label = ''; },
    value => { value.columns[1].label = 'x'.repeat(181); },
    value => { value.columns = Array.from({ length: 33 }, (_, index) => column(String(index))); },
    value => { value.from = '2026-11-20'; },
    value => { value.from = '2026-02-30'; },
    value => { value.to = '2026-01-01'; },
    value => { value.network = 'unverified'; },
  ];
  for (const mutate of invalid) { const value = base(); mutate(value); equal(projectMetricoolChart(value), null, 'Ambiguous or invalid time schema stays a table without an invented chart'); }
  for (const cell of ['0', undefined, NaN, Infinity, -Infinity, Number.MAX_VALUE, {}, []]) equal(projectMetricoolChart(report('instagram', undefined, [['2026-12-02', cell]])), null, 'Only bounded typed finite numbers or explicit null can form a chart metric');
  for (const input of [null, undefined, [], {}, 42, 'report']) equal(projectMetricoolChart(input), null, 'Unverified report containers safely fall back to raw content');
  equal(projectMetricoolChart(base(), null), null, 'Malformed selector options do not throw or retarget');
  equal(projectMetricoolChart(base(), { metricId: null }), null, 'An invalid explicit metric selector does not choose a default');
}
console.log(JSON.stringify({ ok: true, checks, pureProjection: true, networkRequests: 0, inventedAggregates: false }));
