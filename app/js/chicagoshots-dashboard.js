import { createMetricoolAnalyticsClient, METRICOOL_APP_ORIGIN, refreshMetricoolReports } from './metricool-analytics.js?v=phantom-live-20261212-304';
import { projectMetricoolChart } from './metricool-chart-data.js?v=phantom-live-20261212-304';

const tenant = 'client-chicagoshots';
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const savedAt = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago',
});
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const channels = {
  instagram: { name: 'Instagram', views: 'IGEV05', reach: 'IGEV06', audience: 'IGEV01' },
  facebook: { name: 'Facebook', views: 'FBEV49', audience: 'FBEV17' },
  youtube: { name: 'YouTube', views: 'YTEV02', audience: 'YTEV01' },
  tiktok: { name: 'TikTok' },
};
const metrics = { views: 'Views', reach: 'Reach', audience: 'Audience' };
const oneDay = 24 * 60 * 60 * 1000;
const automaticRetryDelay = 15 * 60 * 1000;
let lastAutomaticRefresh;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const dayText = value => day.format(new Date(value + 'T00:00:00Z'));
const nonnegative = value => Number.isFinite(value) && value >= 0;

function compare(current, previous) {
  if (current === null || previous === null) return { current, previous, change: null, ratio: null };
  return { current, previous, change: current - previous, ratio: previous > 0 ? (current - previous) / previous : null };
}

function trend(report, id, type) {
  const chart = id ? projectMetricoolChart(report, { metricId: id }) : null;
  if (!chart) return null;
  const points = chart.points.map(({ date, value }) => ({ date, value: nonnegative(value) ? value : null }));
  const week = values => {
    if (type === 'audience') return values.at(-1).value;
    if (values.some(point => point.value === null)) return null;
    const total = values.reduce((sum, point) => sum + point.value, 0);
    return type === 'reach' ? total / values.length : total;
  };
  return {
    label: type === 'reach' ? 'Avg. daily reach' : chart.metricLabel, points,
    comparison: compare(week(points.slice(7)), week(points.slice(0, 7))),
    coverage: points.filter(point => point.value !== null).length,
    latest: points.findLast(point => point.value !== null) ?? null,
  };
}

export function dashboardMetricoolGrowth(report) {
  const channel = channels[report?.network];
  if (!channel) return null;
  const views = trend(report, channel.views, 'views');
  const reach = trend(report, channel.reach, 'reach');
  const audience = trend(report, channel.audience, 'audience');
  const points = (views || reach || audience)?.points;
  if (!points) return null;
  return {
    name: channel.name, dates: [0, 6, 7, 13].map(index => points[index].date),
    trafficLabel: views?.label, audienceLabel: audience?.label, values: views?.points || [],
    traffic: views?.comparison ?? null, audience: audience?.comparison ?? null,
    coverage: views?.coverage ?? 0, trends: { views, reach, audience },
  };
}

function delta(result) {
  if (result.change === null) return 'Comparison unavailable';
  if (result.ratio !== null) return percent.format(result.ratio);
  return result.current === 0 ? 'No change' : '+' + number.format(result.change) + ' from zero';
}

function metricMarkup(label, result, context) {
  const tone = result.change > 0 ? 'up' : result.change < 0 ? 'down' : 'flat';
  return '<div class="cs-growth-measure"><span>' + escape(label) + '</span><strong>' +
    (result.current === null ? '—' : number.format(result.current)) + '</strong><small data-trend="' + tone + '">' +
    escape(delta(result)) + '</small><small>' + escape(context) +
    (result.previous === null ? '' : ' · Previous ' + number.format(result.previous)) + '</small></div>';
}

function chartMarkup(series, row) {
  const max = Math.max(1, ...series.points.map(point => point.value ?? 0));
  const value = point => point.value === null ? 'Unavailable' : number.format(point.value);
  const dates = row.dates.map(dayText);
  const label = dates[0] + '–' + dates[1] + ' and ' + dates[2] + '–' + dates[3];
  const bars = series.points.map((point, index) => '<span title="' + escape(dayText(point.date) + ' · ' + value(point)) +
    '" class="' + (point.value === null ? 'is-missing' : index >= 7 ? 'is-current' : '') +
    '" style="--bar-height:' + (point.value === null ? 3 : Math.max(4, (point.value / max) * 100)) + '%"></span>').join('');
  const daily = series.points.map(point => '<li><time datetime="' + point.date + '">' + dayText(point.date) +
    '</time><span>' + value(point) + '</span></li>').join('');
  return '<div class="cs-growth-chart" aria-hidden="true">' + bars + '</div>' +
    '<p class="cs-growth-periods"><span>' + dates[0] + '–' + dates[1] + '</span><span>' + dates[2] + '–' + dates[3] + '</span></p>' +
    '<details class="cs-growth-daily"><summary aria-label="Daily ' + escape(series.label + ' for ' + row.name + ', ' + label) +
    '">Daily values</summary><ul>' + daily + '</ul></details>';
}

function card(network, report, row, metric, failure) {
  const name = channels[network].name;
  const series = row?.trends[metric];
  const observed = report?.observedAt ? 'Saved ' + savedAt.format(new Date(report.observedAt)) + ' CT' +
    (report.partial ? ' · Partial report' : '') : '';
  const detail = series?.latest ? 'Latest ' + dayText(series.latest.date) + ' · ' + number.format(series.latest.value) : 'No daily values reported';
  const single = series?.coverage === 1;
  let summary;
  if (single) {
    summary = '<div class="cs-growth-measure"><span>' + escape(series.label) + '</span><strong>' +
      number.format(series.latest.value) + '</strong><small>Reported ' + dayText(series.latest.date) + '</small></div>';
  } else if (series?.coverage) {
    summary = '<div class="cs-growth-measures">' +
      metricMarkup(series.label, series.comparison, metric === 'audience' ? 'Week ending ' + dayText(row.dates[3]) : 'Latest 7 days') +
      '</div>' + chartMarkup(series, row);
  } else {
    summary = '<p class="cs-growth-no-measure">' + (series ? detail + ' · 0 of 14 days' :
      report ? 'No comparable ' + metrics[metric].toLowerCase() + ' in this saved report.' : 'No saved channel report yet.') + '</p>';
  }
  return '<article class="cs-growth-card"><header><h3>' + name + '</h3>' +
    (observed ? '<small>' + observed + '</small>' : '') + '</header>' + summary +
    (series?.coverage ? '<p class="cs-growth-coverage">' + series.coverage + ' of 14 days reported' +
      (single ? ' · Weekly comparison unavailable' : ' · ' + detail) + '</p>' : '') +
    (failure ? '<p class="cs-growth-feedback" data-level="error">' + escape(failure) + '</p>' : '') +
    '</article>';
}

function growthStatus(connection, loading, denied) {
  if (loading) return 'Loading saved channel reports…';
  if (denied) return 'ChicagoShots owner or administrator access is required to view saved reports.';
  if (!connection) return 'Saved channel reports are unavailable. Try reloading the summary.';
  if (connection.pending) return 'Metricool sign-in is in progress. View it in Analytics.';
  if (connection.state === 'disconnected') return 'Connect Metricool in Analytics to see channel performance.';
  if (!connection.selectedBrand) return 'Choose your Metricool brand in Analytics.';
  if (connection.state === 'attention') return 'Check Metricool status in Analytics.';
  if (connection.networks?.length === 0) return 'No supported accounts are connected to this brand.';
  return 'Refresh reports to load daily measurements from Metricool.';
}

export function mountChicagoShotsDashboard(root, options) {
  const { getTenant, getToken, getSessionId, getIdentity, isActive, fetcher = fetch,
    windowObject = root.ownerDocument.defaultView, now = Date.now } = options;
  const token = getToken(), sessionId = getSessionId(), identity = getIdentity();
  const eventTarget = options.eventTarget ?? windowObject;
  const canContactProvider = windowObject?.location?.origin === METRICOOL_APP_ORIGIN;
  let disposed = false, loading = false, denied = false, metric = 'views', progress = '', feedback = '', failedRefresh = false;
  let social = null;
  const failures = new Map();
  const current = () => !disposed && root.isConnected && isActive() && getTenant() === tenant &&
    getToken() === token && getSessionId() === sessionId && getIdentity() === identity;
  root.classList.add('cs-growth');
  const clientOptions = { getTenant, getToken, getSessionId, getIdentity, isActive: current, fetcher, eventTarget };
  const client = createMetricoolAnalyticsClient(clientOptions);
  const canRefresh = () => canContactProvider && social?.canManage &&
    Boolean(social.connection.selectedBrand) && !social.connection.pending;
  const reportNeedsRefresh = (network, snapshot) => {
    const report = snapshot.reports.find(item => item.network === network);
    return !report || now() - Date.parse(report.observedAt) >= oneDay;
  };
  const invalidate = () => { dispose(); root.replaceChildren(); };
  const events = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
  for (const event of events) eventTarget?.addEventListener(event, invalidate);

  function dispose() {
    if (disposed) return;
    disposed = true;
    social = null;
    failures.clear();
    client.destroy();
    for (const event of events) eventTarget?.removeEventListener(event, invalidate);
  }

  function paint() {
    if (!current()) return;
    const focusedMetric = root.ownerDocument.activeElement?.dataset.csGrowthMetric;
    const reports = new Map((social?.reports || []).map(report => [report.network, report]));
    const projections = new Map([...reports].map(([network, report]) => [network, dashboardMetricoolGrowth(report)]));
    const networks = [...new Set([...(social?.connection.networks ?? []), ...reports.keys()])];
    const available = Object.keys(metrics).filter(key => [...projections.values()].some(row => row?.trends[key]?.coverage));
    if (available.length && !available.includes(metric)) metric = available[0];
    const selector = available.length > 1
      ? '<div class="cs-growth-selector" role="group" aria-label="Chart metric">' + available.map(key =>
        '<button type="button" data-cs-growth-metric="' + key + '" aria-pressed="' + (metric === key) + '">' + metrics[key] + '</button>'
      ).join('') + '</div>' : '';
    const socialDetail = social?.connection.selectedBrand?.name || 'Metricool';
    const canShow = social?.connection.selectedBrand && networks.length;
    const status = progress === 'accounts' ? 'Checking connected accounts…' :
      progress ? 'Refreshing ' + channels[progress].name + '…' : feedback;
    root.innerHTML = '<div class="cs-growth-head"><div><h2>Social performance</h2><p>' + escape(socialDetail) +
      ' · Saved reports · 7-day comparisons</p></div><div class="cs-growth-actions">' +
      (denied ? '' : '<button class="cs-button" type="button" data-cs-growth-refresh' +
      (loading ? ' disabled' : '') + '>' + (canRefresh() ? 'Refresh from Metricool' : 'Check reports') + '</button>') +
      '<a class="cs-button" href="?analytics=metricool#page/analytics">Metricool analytics</a></div></div>' + selector +
      '<p class="cs-growth-feedback" role="status"' + (failedRefresh ? ' data-level="error"' : '') + '>' + escape(status) + '</p>' +
      (canShow ? '<div class="cs-growth-grid">' + networks.map(network => card(network, reports.get(network), projections.get(network), metric, failures.get(network))).join('') + '</div>'
        : '<p class="cs-growth-empty" role="status">' + escape(growthStatus(social?.connection, loading, denied)) + '</p>');
    const refresh = root.querySelector('[data-cs-growth-refresh]');
    if (refresh) refresh.onclick = async () => {
      const restore = root.ownerDocument.activeElement === refresh;
      await load({ refresh: true });
      if (restore && current() && root.ownerDocument.activeElement === root.ownerDocument.body)
        root.querySelector('[data-cs-growth-refresh]')?.focus({ preventScroll: true });
    };
    root.querySelectorAll('[data-cs-growth-metric]').forEach(button => button.onclick = () => {
      if (!current()) return;
      metric = button.dataset.csGrowthMetric;
      paint();
    });
    if (focusedMetric && available.includes(focusedMetric) && selector) {
      root.querySelector('[data-cs-growth-metric="' + focusedMetric + '"]')?.focus({ preventScroll: true });
    }
  }

  async function load({ refresh = false, hydrate = false } = {}) {
    if (loading || denied || !current()) return;
    loading = true;
    feedback = '';
    failedRefresh = false;
    failures.clear();
    paint();
    try {
      const next = await client.load();
      if (!current()) return;
      social = next;
      if (!canRefresh()) return;
      const { id: brandId } = social.connection.selectedBrand;
      const recentAttempt = lastAutomaticRefresh?.brandId === brandId && lastAutomaticRefresh?.sessionId === sessionId &&
        now() - lastAutomaticRefresh.at < automaticRetryDelay;
      const networks = social.connection.networks;
      const needsRefresh = !networks || networks.some(network => reportNeedsRefresh(network, social));
      if (!refresh && (!hydrate || !needsRefresh || recentAttempt)) return;
      lastAutomaticRefresh = { brandId, sessionId, at: now() };
      const result = await refreshMetricoolReports(client, social, {
        isActive: current,
        shouldRefresh: refresh ? undefined : reportNeedsRefresh,
        onUpdate(value) { social = value; paint(); },
        onProgress(network) { progress = network; paint(); },
        onNetworkFailure(network, message) { failures.set(network, message); },
      });
      if (!current() || !result) return;
      failedRefresh = Boolean(result.error);
      feedback = [result.notice, result.error].filter(Boolean).join(' ');
    } catch (error) {
      if (current()) {
        social = null;
        denied = [401, 403].includes(error?.status);
      }
    } finally {
      loading = false;
      progress = '';
      paint();
    }
  }

  void load({ hydrate: true });
  return { root, active: current, refresh: () => load({ refresh: true }), dispose };
}
