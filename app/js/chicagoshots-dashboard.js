import { createMetricoolAnalyticsClient } from './metricool-analytics.js?v=phantom-live-20261212-297';
import { projectMetricoolChart } from './metricool-chart-data.js?v=phantom-live-20261212-297';
import { createStudioSourceClient } from './studio-source-library.js?v=phantom-live-20261212-297';

const tenant = 'client-chicagoshots';
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const metrics = {
  instagram: { name: 'Instagram', traffic: 'IGEV05', audience: 'IGEV01' },
  facebook: { name: 'Facebook', traffic: 'FBEV49', audience: 'FBEV17' },
  youtube: { name: 'YouTube', traffic: 'YTEV02', audience: 'YTEV01' },
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const dayText = value => day.format(new Date(value + 'T00:00:00Z'));

function compare(current, previous) {
  if (current === null || previous === null) return { current, previous, change: null, ratio: null };
  return { current, previous, change: current - previous, ratio: previous > 0 ? (current - previous) / previous : null };
}

export function dashboardMetricoolGrowth(report) {
  const metric = metrics[report?.network];
  if (!metric) return null;
  const traffic = projectMetricoolChart(report, { metricId: metric.traffic });
  const audience = projectMetricoolChart(report, { metricId: metric.audience });
  const chart = traffic || audience;
  if (!chart) return null;
  const nonnegative = value => Number.isFinite(value) && value >= 0;
  const sum = points => points.every(point => nonnegative(point.value)) ? points.reduce((total, point) => total + point.value, 0) : null;
  const values = traffic?.points || [];
  const previousWeek = values.slice(0, 7);
  const currentWeek = values.slice(7);
  const previousAudience = audience?.points[6].value;
  const currentAudience = audience?.points[13].value;
  return {
    name: metric.name, trafficLabel: traffic?.metricLabel, audienceLabel: audience?.metricLabel,
    dates: [0, 6, 7, 13].map(index => chart.points[index].date), values,
    traffic: traffic ? compare(sum(currentWeek), sum(previousWeek)) : null,
    audience: audience ? compare(nonnegative(currentAudience) ? currentAudience : null, nonnegative(previousAudience) ? previousAudience : null) : null,
    coverage: values.filter(point => nonnegative(point.value)).length,
  };
}

function delta(result) {
  if (result.change === null) return 'Comparison unavailable';
  if (result.ratio !== null) return percent.format(result.ratio);
  return result.current === 0 ? 'No change' : '+' + number.format(result.change) + ' from zero';
}

function metricMarkup(label, result) {
  if (!result) return '';
  const tone = result.change > 0 ? 'up' : result.change < 0 ? 'down' : 'flat';
  return '<div class="cs-growth-measure"><span>' + escape(label) + '</span><strong>' +
    (result.current === null ? '—' : number.format(result.current)) + '</strong><small data-trend="' + tone + '">' +
    escape(delta(result)) + '</small>' + (result.previous === null ? '' : '<small>Previous ' + number.format(result.previous) + '</small>') + '</div>';
}

function card(row) {
  const max = Math.max(1, ...row.values.map(point => point.value ?? 0));
  const bars = row.values.map((point, index) => {
    const missing = point.value === null || point.value < 0;
    const label = dayText(point.date) + ' · ' + (missing ? 'Unavailable' : number.format(point.value));
    return '<span title="' + escape(label) + '" class="' + (missing ? 'is-missing' : index >= 7 ? 'is-current' : '') +
      '" style="--bar-height:' + (missing ? 4 : Math.max(4, (point.value / max) * 100)) + '%"></span>';
  }).join('');
  const dates = row.dates.map(dayText);
  return '<article class="cs-growth-card"><h3>' + row.name + '</h3><div class="cs-growth-measures">' +
    metricMarkup(row.trafficLabel, row.traffic) + metricMarkup(row.audienceLabel, row.audience) +
    '</div>' + (bars ? '<div class="cs-growth-chart" aria-hidden="true">' + bars + '</div><p>' +
      row.coverage + ' of 14 days reporting ' + escape(row.trafficLabel.toLowerCase()) + '</p>' : '') +
    '<p>' + dates[2] + '–' + dates[3] + ' vs ' + dates[0] + '–' + dates[1] + '</p></article>';
}

function growthStatus(connection, loading) {
  if (loading) return 'Loading saved channel reports…';
  if (!connection) return 'Saved channel reports are unavailable. Try refreshing the summary.';
  if (connection.pending) return 'Metricool sign-in is in progress. View it in Analytics.';
  if (connection.state === 'disconnected') return 'Metricool setup is available in Analytics.';
  if (!connection.selectedBrand) return 'Choose your Metricool brand in Analytics.';
  if (connection.state === 'attention') return 'Check Metricool status in Analytics.';
  return 'Refresh channel reports in Analytics to load comparable daily data.';
}

export function mountChicagoShotsDashboard(root, options) {
  const { getTenant, getToken, getSessionId, getIdentity, isActive, fetcher = fetch } = options;
  const token = getToken(), sessionId = getSessionId(), identity = getIdentity();
  let disposed = false, loading = false;
  let social = null, studio = null;
  const current = () => !disposed && root.isConnected && isActive() && getTenant() === tenant &&
    getToken() === token && getSessionId() === sessionId && getIdentity() === identity;
  const clientOptions = { getTenant, getToken, getSessionId, getIdentity, isActive: current, fetcher };
  const client = createMetricoolAnalyticsClient(clientOptions);
  const studioClient = createStudioSourceClient(clientOptions);
  const invalidate = () => { dispose(); root.replaceChildren(); };
  const events = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
  for (const event of events) window.addEventListener(event, invalidate);
  function dispose() {
    disposed = true;
    client.destroy();
    studioClient.destroy();
    for (const event of events) window.removeEventListener(event, invalidate);
  }
  function paint() {
    if (!current()) return;
    const rows = (social?.reports || []).map(dashboardMetricoolGrowth).filter(Boolean);
    const socialDetail = social?.connection.selectedBrand?.name || 'Metricool';
    const sourceStatus = growthStatus(social?.connection, loading);
    root.innerHTML = '<div class="cs-growth-head"><div><h2>Audience growth</h2><p>' + escape(socialDetail) +
      ' · Latest 7 days versus the preceding 7 days</p></div><div><button class="btn btn-quiet" type="button" data-cs-growth-refresh' +
      (loading ? ' disabled' : '') + '>Refresh summary</button> <a class="btn" href="?analytics=metricool#page/analytics">Open Metricool analytics</a></div></div>' +
      (rows.length ? '<div class="cs-growth-grid">' + rows.map(card).join('') + '</div>' : '<p class="cs-growth-empty" role="status">' + escape(sourceStatus) + '</p>') +
      '<div class="cs-desk-links"><button type="button" data-open-ws="leads"><span>Studio contacts</span><strong>' +
      (studio ? number.format(studio.contactsTotal) : 'Open CRM') + '</strong><small>' +
      (studio ? usd.format(studio.estimatedPipelineValue) + ' estimated pipeline · NexProspex' : loading ? 'Checking NexProspex' : 'Check the NexProspex source in CRM') +
      '</small></button><button type="button" data-open-ws="business-bookings"><span>Client requests</span><strong>Review briefs</strong><small>Original website submissions</small></button>' +
      '<button type="button" data-open-ws="business-deliverables"><span>Production</span><strong>Review deliverables</strong><small>Saved edits and campaign work</small></button></div>';
    root.querySelector('[data-cs-growth-refresh]').onclick = () => void load();
  }
  async function load() {
    if (loading || !current()) return;
    loading = true;
    paint();
    const [reports, contacts] = await Promise.allSettled([
      client.load(), studioClient.contacts({ limit: 0 }),
    ]);
    if (!current()) return;
    social = reports.status === 'fulfilled' ? reports.value : null;
    studio = contacts.status === 'fulfilled' ? contacts.value.summary : null;
    loading = false;
    paint();
  }
  void load();
  return { root, active: current, dispose };
}
