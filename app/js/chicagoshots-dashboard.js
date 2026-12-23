import { createMetricoolAnalyticsClient, METRICOOL_APP_ORIGIN, metricoolRecoveryMessage, refreshMetricoolReports } from './metricool-analytics.js?v=phantom-live-20261223-438';
import { projectMetricoolChart } from './metricool-chart-data.js?v=phantom-live-20261223-438';

const tenant = 'client-chicagoshots';
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const savedAt = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago',
});
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const channels = {
  instagram: { name: 'Instagram', views: 'IGEV05', reach: 'IGEV06', audience: 'IGEV01' },
  facebook: { name: 'Facebook', views: 'FBEV49', audience: 'FBEV17', reels: 'FBEV22' },
  youtube: { name: 'YouTube', views: 'YTEV02', audience: 'YTEV01' },
  tiktok: { name: 'TikTok' },
};
const metrics = { views: 'Views', reach: 'Reach', audience: 'Audience', reels: 'Reel views' };
const oneDay = 24 * 60 * 60 * 1000;
const liveReportWindow = 15 * 60 * 1000;
const automaticRetryDelay = liveReportWindow;
let lastAutomaticRefresh;
function supportsContentSummary(network, selected) {
  return selected === 'views' && ['instagram', 'facebook', 'youtube'].includes(network) ||
    selected === 'reels' && network === 'facebook';
}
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
  const latestWeek = points.slice(7);
  const earlierWeek = points.slice(0, 7);
  let comparison = compare(week(latestWeek), week(earlierWeek));
  let matchedDates = [];
  if ((type === 'views' || type === 'reels') && comparison.change === null) {
    let current = 0;
    let previous = 0;
    for (const [index, point] of latestWeek.entries()) {
      const earlier = earlierWeek[index].value;
      if (point.value === null || earlier === null) continue;
      matchedDates.push(point.date);
      current += point.value;
      previous += earlier;
    }
    if (matchedDates.length >= 5) comparison = compare(current, previous);
    else matchedDates = [];
  }
  return {
    label: type === 'reach' ? 'Avg. daily reach' : chart.metricLabel, points,
    comparison, matchedDates,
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
  const reels = trend(report, channel.reels, 'reels');
  const points = (views || reach || audience || reels)?.points;
  if (!points) return null;
  return {
    name: channel.name, dates: [0, 6, 7, 13].map(index => points[index].date),
    trafficLabel: views?.label, audienceLabel: audience?.label, values: views?.points || [],
    traffic: views?.comparison ?? null, audience: audience?.comparison ?? null,
    coverage: views?.coverage ?? 0, trends: { views, reach, audience, reels },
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
    number.format(result.current) + '</strong><small data-trend="' + tone + '">' +
    escape(delta(result)) + '</small><small>' + escape(context) +
    (result.previous === null ? '' : ' · Previous ' + number.format(result.previous)) + '</small></div>';
}

function observationMarkup(series) {
  return '<div class="cs-growth-measure"><span>' + escape(series.label) + '</span><strong>' +
    number.format(series.latest.value) + '</strong><small data-trend="flat">Comparison unavailable</small>' +
    '<small>Latest reported · ' + dayText(series.latest.date) + '</small></div>';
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

function insightView(ability, result) {
  if (ability.allowed && ability.loading && !result) return { message: 'Checking the latest report…', action: '' };
  if (!ability.supportsMetric) return {
    message: ability.hasReport ? 'No saved ' + ability.metricLabel.toLowerCase() + ' measurements for this channel.'
      : 'No saved channel report yet.',
    action: '',
  };
  if (ability.queued) return { message: 'Waiting to analyze this chart…', action: '' };
  if (result?.pending) return {
    message: ability.hasData ? 'Preparing local AI and reading the report…' : 'Checking individual post results…',
    action: '',
  };
  if (result?.text && result.method === 'report') return {
    heading: 'Report analysis', message: result.text, action: 'Try AI again', busy: ability.loading,
  };
  if (result?.text) return { message: result.text, action: '' };
  if (!ability.hasData) return {
    message: result?.error || (ability.hasReport
      ? 'No saved ' + ability.metricLabel.toLowerCase() + ' measurements for this channel.'
      : 'No saved channel report yet.'),
    action: ability.allowed ? 'Refresh and summarize' : '',
    busy: false,
  };
  if (!ability.allowed) return { message: 'AI summaries are available to workspace owners and administrators in PhantomForce.', action: '' };
  return {
    message: result?.error || 'The latest report is ready to analyze.',
    action: result?.error ? 'Try again' : 'Analyze latest report',
    busy: ability.loading,
  };
}

function flipLabel(flipped) { return flipped ? 'Show chart' : 'AI summary'; }
function faceAttributes(inactive) { return inactive ? ' inert aria-hidden="true"' : ''; }

function matchedPeriod(dates) {
  const weekdays = dates.map(date => weekday.format(Date.parse(date)));
  const consecutive = Date.parse(dates.at(-1)) - Date.parse(dates[0]) === (dates.length - 1) * oneDay;
  const days = consecutive ? weekdays[0] + '–' + weekdays.at(-1) : weekdays.join(', ');
  return dates.length + ' matching days per week (' + days + ')';
}

function card(network, report, row, metric, { failure, flipped, freshness, ability, result }) {
  const name = channels[network].name;
  const series = row?.trends[metric];
  const observed = report?.observedAt ? 'Saved ' + savedAt.format(new Date(report.observedAt)) + ' CT' +
    (report.partial ? ' · Partial report' : '') : '';
  const periodAvailable = series && series.coverage > 1 && series.comparison.current !== null;
  let summary;
  if (series?.coverage) {
    const period = series.matchedDates.length ? matchedPeriod(series.matchedDates)
      : metric === 'audience' ? 'Week ending ' + dayText(row.dates[3]) : 'Latest 7 days';
    const measure = periodAvailable
      ? metricMarkup(series.label, series.comparison, period)
      : observationMarkup(series);
    summary = '<div class="cs-growth-measures">' + measure + '</div>' +
      (series.coverage > 1 ? chartMarkup(series, row) : '');
  } else {
    summary = '<p class="cs-growth-no-measure">' + (series ? 'No daily values reported · 0 of 14 days' :
      report ? 'No comparable ' + metrics[metric].toLowerCase() + ' in this saved report.' : 'No saved channel report yet.') + '</p>';
  }
  const backId = 'cs-growth-summary-' + network;
  const label = flipLabel(flipped);
  const insight = insightView(ability, result);
  const freshnessLabel = freshness === 'refreshing' ? 'Syncing' : 'LIVE';
  const freshnessTitle = freshness === 'fresh'
    ? 'Metricool sync checked ' + savedAt.format(new Date(report.observedAt)) + ' CT. Studio checks for updates every 15 minutes while visible.'
    : 'Refreshing this Metricool report.';
  const freshnessMarkup = freshness ? '<small class="cs-growth-live" data-state="' + freshness +
    '" title="' + escape(freshnessTitle) + '"><span class="cs-growth-live-dot" aria-hidden="true"></span>' + freshnessLabel + '</small>' : '';
  const evidence = escape(ability.metricLabel) + (report ? ' · ' + dayText(report.from) + '–' + dayText(report.to) : '');
  return '<article class="cs-growth-card" data-network="' + network + '" data-flipped="' + flipped + '"><header><div>' +
    '<h3>' + name + '</h3>' + (observed ? '<small>' + observed + '</small>' : '') +
    freshnessMarkup + '</div><button type="button" class="cs-growth-flip" data-cs-growth-flip="' + network +
    '" aria-expanded="' + flipped + '" aria-controls="' + backId + '" aria-label="' + label + ' for ' + name + '">' + label +
    '</button></header><div class="cs-growth-faces"><div class="cs-growth-face cs-growth-front"' + faceAttributes(flipped) + '>' +
    summary + (series?.coverage ? '<p class="cs-growth-coverage">' + series.coverage + ' of 14 days reported' +
      (periodAvailable ? ' · Latest ' + dayText(series.latest.date) + ' · ' + number.format(series.latest.value) : '') +
      '</p>' : '') + '</div>' +
    '<div class="cs-growth-face cs-growth-back" id="' + backId + '"' + faceAttributes(!flipped) +
    '><div class="cs-growth-insight"><h4 data-cs-growth-insight-heading>' + (insight.heading || 'AI summary') +
    '</h4><small>' + evidence + '</small>' +
    '<p role="status" tabindex="-1" data-cs-growth-summary>' + escape(insight.message) + '</p>' +
    '<button type="button" class="cs-button cs-growth-generate" data-cs-growth-generate="' + network + '"' +
    (insight.action ? '' : ' hidden') + ' aria-disabled="' + Boolean(insight.busy) + '">' + insight.action +
    '</button></div></div></div>' +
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

function summaryError(status) {
  if (status === 'metricool_timeout') return 'AI timed out. Try the summary again.';
  if (status === 409) return 'The report changed. Check the latest reports before trying again.';
  if (status === 422) return 'No measured chart or post results are available to summarize.';
  if (status === 429) return 'AI is busy. Try again in a moment.';
  return 'AI summaries are unavailable right now. Try again in a moment.';
}

export function mountChicagoShotsDashboard(root, options) {
  const { getTenant, getToken, getSessionId, getIdentity, isActive, fetcher = fetch,
    windowObject = root.ownerDocument.defaultView, now = Date.now } = options;
  const token = getToken(), sessionId = getSessionId(), identity = getIdentity();
  const eventTarget = options.eventTarget ?? windowObject;
  const documentObject = root.ownerDocument;
  const timerHost = options.timerHost ?? documentObject.defaultView ?? windowObject;
  const setTimer = timerHost?.setTimeout?.bind(timerHost);
  const clearTimer = timerHost?.clearTimeout?.bind(timerHost);
  const canContactProvider = windowObject?.location?.origin === METRICOOL_APP_ORIGIN;
  let disposed = false, loading = false, denied = false, metric = 'views', progress = '', feedback = '', failedRefresh = false;
  let social = null, recovery = null;
  const failures = new Map();
  const flipped = new Set(), queuedSummaries = new Map(), summaries = new Map(), lastReportRefreshAttempt = new Map();
  let reportRefreshSequence = 0;
  let reportLoad = null, summaryRunning = false, autoRefreshTimer = null;
  const current = () => !disposed && root.isConnected && isActive() && getTenant() === tenant &&
    getToken() === token && getSessionId() === sessionId && getIdentity() === identity;
  root.classList.add('cs-growth');
  const clientOptions = { getTenant, getToken, getSessionId, getIdentity, isActive: current, fetcher, eventTarget };
  const client = createMetricoolAnalyticsClient(clientOptions);
  const canRefresh = () => canContactProvider && social?.canManage &&
    Boolean(social.connection.selectedBrand) && !social.connection.pending;
  const reportFor = network => social?.reports.find(report => report.network === network);
  const reportKey = report => report && social?.connection.selectedBrand
    ? [social.connection.selectedBrand.id, report.observedAt, report.from, report.to, report.timezone].join('/') : '';
  const summaryKey = (network, selected) => network + '/' + selected;
  const summaryAbility = (network, report, row, selected = metric) => ({
    allowed: canRefresh(),
    supportsMetric: Boolean(channels[network]?.[selected]),
    contentSupported: supportsContentSummary(network, selected),
    hasReport: Boolean(report),
    hasData: row?.trends[selected]?.coverage > 0,
    metricLabel: row?.trends[selected]?.label || metrics[selected],
    queued: queuedSummaries.get(network)?.metric === selected,
    loading,
  });
  function summaryFor(network, report, selected = metric) {
    const result = summaries.get(summaryKey(network, selected));
    return result?.key === reportKey(report) ? result : undefined;
  }
  function setSocial(next) {
    if (social?.connection.selectedBrand?.id !== next?.connection.selectedBrand?.id) {
      flipped.clear();
      queuedSummaries.clear();
      summaries.clear();
      lastReportRefreshAttempt.clear();
      recovery = null;
    }
    if (!next?.canManage || next.connection.pending) recovery = null;
    social = next;
    for (const [key, request] of summaries) {
      if (!canRefresh() || request.key !== reportKey(reportFor(request.network))) summaries.delete(key);
    }
  }
  const reportNeedsRefresh = (network, snapshot) => {
    const report = snapshot.reports.find(item => item.network === network);
    const age = report ? now() - Date.parse(report.observedAt) : Infinity;
    return !Number.isFinite(age) || age < 0 || age >= liveReportWindow;
  };
  const invalidate = () => { dispose(); root.replaceChildren(); };
  const events = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
  for (const event of events) eventTarget?.addEventListener(event, invalidate);

  function scheduleAutoRefresh() {
    if (autoRefreshTimer !== null) clearTimer?.(autoRefreshTimer);
    autoRefreshTimer = null;
    if (!current() || !setTimer) return;
    autoRefreshTimer = setTimer(() => {
      autoRefreshTimer = null;
      if (!current()) return;
      if (documentObject.visibilityState === 'hidden') return;
      void load({ hydrate: true }).finally(scheduleAutoRefresh);
    }, automaticRetryDelay);
  }

  function onVisibilityChange() {
    if (!current()) return;
    if (documentObject.visibilityState === 'hidden') {
      if (autoRefreshTimer !== null) clearTimer?.(autoRefreshTimer);
      autoRefreshTimer = null;
      return;
    }
    void load({ hydrate: true }).finally(scheduleAutoRefresh);
  }
  documentObject.addEventListener?.('visibilitychange', onVisibilityChange);
  scheduleAutoRefresh();

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (autoRefreshTimer !== null) clearTimer?.(autoRefreshTimer);
    autoRefreshTimer = null;
    documentObject.removeEventListener?.('visibilitychange', onVisibilityChange);
    social = null;
    failures.clear();
    summaries.clear();
    queuedSummaries.clear();
    flipped.clear();
    client.destroy();
    for (const event of events) eventTarget?.removeEventListener(event, invalidate);
  }

  function paint() {
    if (!current()) return;
    const focused = root.ownerDocument.activeElement?.dataset;
    const reports = new Map((social?.reports || []).map(report => [report.network, report]));
    const projections = new Map([...reports].map(([network, report]) => [network, dashboardMetricoolGrowth(report)]));
    const networks = [...new Set([...(social?.connection.networks ?? []), ...reports.keys()])];
    const available = Object.keys(metrics).filter(key => [...projections.values()].some(row => row?.trends[key]?.coverage));
    if (available.length && !available.includes(metric)) metric = available[0];
    const shownNetworks = metric === 'reels' ? networks.filter(network => channels[network].reels) : networks;
    const selector = available.length > 1
      ? '<div class="cs-growth-selector" role="group" aria-label="Chart metric">' + available.map(key =>
        '<button type="button" data-cs-growth-metric="' + key + '" aria-pressed="' + (metric === key) + '">' + metrics[key] + '</button>'
      ).join('') + '</div>' : '';
    const socialDetail = social?.connection.selectedBrand?.name || 'Metricool';
    const canShow = social?.connection.selectedBrand && shownNetworks.length;
    const needsCheck = social?.connection.state === 'attention';
    const reviewConnection = canContactProvider && social?.canManage && !social.connection.pending && (recovery || needsCheck);
    const analyticsLink = reviewConnection
      ? '<a class="cs-button" data-cs-growth-recovery href="?analytics=metricool&amp;metricoolSettings=1#page/analytics">Review Metricool connection</a>'
      : '<a class="cs-button" href="?analytics=metricool#page/analytics">Metricool analytics</a>';
    const status = progress === 'accounts' ? 'Checking connected accounts…' :
      progress ? 'Refreshing ' + channels[progress].name + '…' :
        feedback || (reviewConnection ? metricoolRecoveryMessage(recovery) || 'Metricool connection needs a check.' : '');
    root.innerHTML = '<div class="cs-growth-head"><div><h2>Social performance</h2><p>' + escape(socialDetail) +
      ' · Saved reports · 7-day comparisons</p></div><div class="cs-growth-actions">' +
      (denied ? '' : '<button class="cs-button" type="button" data-cs-growth-refresh' +
      (loading ? ' disabled' : '') + '>' + (canRefresh() ? 'Refresh from Metricool' : 'Check reports') + '</button>') +
      analyticsLink + '</div></div>' + selector +
      '<p class="cs-growth-feedback" role="status"' + (failedRefresh || reviewConnection && !progress ? ' data-level="error"' : '') + '>' + escape(status) + '</p>' +
      (canShow ? '<div class="cs-growth-grid" data-metric="' + metric + '">' + shownNetworks.map(network => {
        const report = reports.get(network), projection = projections.get(network);
        const age = report ? now() - Date.parse(report.observedAt) : Infinity;
        const failure = failures.get(network);
        const freshness = progress === network && !failure ? 'refreshing'
          : age >= 0 && age < liveReportWindow && projection?.trends[metric]?.coverage && !failure && !failedRefresh && !reviewConnection ? 'fresh' : '';
        return card(network, report, projection, metric, {
          failure, freshness, flipped: flipped.has(network),
          ability: summaryAbility(network, report, projection), result: summaryFor(network, report),
        });
      }).join('') + '</div>'
        : '<p class="cs-growth-empty" role="status">' + escape(growthStatus(social?.connection, loading, denied)) + '</p>');
    const refresh = root.querySelector('[data-cs-growth-refresh]');
    if (refresh) refresh.onclick = async () => {
      const restore = root.ownerDocument.activeElement === refresh;
      await load({ refresh: true });
      if (restore && current() && root.ownerDocument.activeElement === root.ownerDocument.body)
        root.querySelector('[data-cs-growth-refresh]')?.focus({ preventScroll: true });
    };
    root.querySelectorAll('[data-cs-growth-metric]').forEach(button => button.onclick = () => {
      if (!current() || metric === button.dataset.csGrowthMetric) return;
      metric = button.dataset.csGrowthMetric;
      queuedSummaries.clear();
      paint();
      for (const network of flipped) generate(network);
    });
    root.querySelectorAll('[data-cs-growth-flip]').forEach(button => button.onclick = () => flip(button));
    root.querySelectorAll('[data-cs-growth-generate]').forEach(button => {
      button.onclick = () => void generate(button.dataset.csGrowthGenerate, { retry: true });
    });
    if (available.includes(focused?.csGrowthMetric)) {
      root.querySelector('[data-cs-growth-metric="' + focused.csGrowthMetric + '"]')?.focus({ preventScroll: true });
    }
    if (focused?.csGrowthRecovery !== undefined) {
      root.querySelector('.cs-growth-actions a')?.focus({ preventScroll: true });
    }
    const focusedCard = focused?.csGrowthFlip ?? focused?.csGrowthGenerate;
    if (Object.hasOwn(channels, focusedCard)) {
      const header = root.querySelector('[data-cs-growth-flip="' + focusedCard + '"]');
      const action = focused.csGrowthGenerate
        ? root.querySelector('[data-cs-growth-generate="' + focusedCard + '"]:not([hidden])') : null;
      (action || header)?.focus({ preventScroll: true });
    }
  }

  function flip(button) {
    const network = button.dataset.csGrowthFlip;
    if (!current() || !Object.hasOwn(channels, network)) return;
    const element = button.closest('.cs-growth-card');
    const open = !flipped.has(network);
    if (open) flipped.add(network);
    else {
      flipped.delete(network);
      queuedSummaries.delete(network);
    }
    element.dataset.flipped = String(open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = flipLabel(open);
    button.setAttribute('aria-label', flipLabel(open) + ' for ' + channels[network].name);
    for (const selector of ['.cs-growth-front', '.cs-growth-back']) {
      const face = element.querySelector(selector);
      const inactive = selector === '.cs-growth-front' ? open : !open;
      face.toggleAttribute('inert', inactive);
      if (inactive) face.setAttribute('aria-hidden', 'true');
      else face.removeAttribute('aria-hidden');
    }
    if (open) generate(network);
  }

  function updateInsight(network, view) {
    const card = root.querySelector('.cs-growth-card[data-network="' + network + '"]');
    if (!card) return;
    const status = card.querySelector('[data-cs-growth-summary]');
    const button = card.querySelector('[data-cs-growth-generate]');
    const moveFocus = !view.action && root.ownerDocument.activeElement === button && flipped.has(network);
    card.querySelector('[data-cs-growth-insight-heading]').textContent = view.heading || 'AI summary';
    status.textContent = view.message;
    button.hidden = !view.action;
    button.textContent = view.action;
    button.setAttribute('aria-disabled', String(Boolean(view.busy)));
    if (moveFocus) status.focus({ preventScroll: true });
  }

  function repaintInsight(network) {
    if (!current() || !flipped.has(network)) return;
    const report = reportFor(network);
    updateInsight(network, insightView(summaryAbility(network, report, dashboardMetricoolGrowth(report)), summaryFor(network, report)));
  }

  async function requestSummary(network, report, result, key) {
    const selected = result.metric;
    const brandId = social.connection.selectedBrand.id;
    const openIntent = () => current() && canRefresh() && flipped.has(network) && metric === selected &&
      social.connection.selectedBrand.id === brandId;
    try {
      return await client.summary(social.connection.version, network, report?.observedAt, selected);
    } catch (error) {
      if (error?.status !== 409) throw error;
      if (!openIntent()) return;
      await load();
      if (!openIntent()) return;
      const latest = reportFor(network);
      const latestAbility = summaryAbility(network, latest, dashboardMetricoolGrowth(latest), selected);
      if (!latestAbility.hasData && !latestAbility.contentSupported) return;
      result.key = reportKey(latest);
      summaries.set(key, result);
      repaintInsight(network);
      return client.summary(social.connection.version, network, latest?.observedAt, selected);
    }
  }

  function generate(network, { retry = false } = {}) {
    if (!current() || !flipped.has(network) || !canRefresh()) return;
    const report = reportFor(network), prior = summaryFor(network, report);
    if (!summaryAbility(network, report, dashboardMetricoolGrowth(report)).supportsMetric) return;
    if (prior?.pending || queuedSummaries.has(network) || prior?.method === 'ai' || (prior && !retry)) return;
    queuedSummaries.set(network, { metric, retry, refreshSequence: reportRefreshSequence, requestedDuringRefresh: progress === network });
    repaintInsight(network);
    void runSummaries();
  }

  async function runSummaries() {
    if (summaryRunning || loading || !current()) return;
    summaryRunning = true;
    try {
      for (const [network, intent] of queuedSummaries) {
        if (loading || !current()) break;
        queuedSummaries.delete(network);
        if (!flipped.has(network) || !canRefresh() || intent.metric !== metric) continue;
        let report = reportFor(network);
        let ability = summaryAbility(network, report, dashboardMetricoolGrowth(report));
        let prior = summaryFor(network, report);
        if (!ability.hasData) {
          const refreshedAfterClick = (lastReportRefreshAttempt.get(network) ?? 0) > (intent.refreshSequence ?? reportRefreshSequence);
          if (intent.refreshAttempted || intent.requestedDuringRefresh || refreshedAfterClick) {
            if (!ability.contentSupported) {
              const message = prior?.error || (report
                ? 'Metricool has not provided usable ' + ability.metricLabel.toLowerCase() + ' for this channel.'
                : 'Metricool did not return a report for this connected channel.');
              summaries.set(summaryKey(network, intent.metric), { network, metric: intent.metric, key: reportKey(report), error: message });
              repaintInsight(network);
              continue;
            }
          } else {
            const refreshIntent = { ...intent, refreshAttempted: true };
            queuedSummaries.set(network, refreshIntent);
            summaries.delete(summaryKey(network, intent.metric));
            loading = true;
            progress = network;
            feedback = '';
            failedRefresh = false;
            failures.delete(network);
            paint();
            let refreshed = { error: '', failed: 0, blocked: null, notice: '' };
            try {
              refreshed = await refreshMetricoolReports(client, social, {
                network,
                isActive: current,
                onUpdate(value) { setSocial(value); paint(); },
                onProgress(target) { progress = target; lastReportRefreshAttempt.set(target, ++reportRefreshSequence); paint(); },
                onNetworkFailure(target, message) { failures.set(target, message); },
              });
              if (!current()) break;
              if (metricoolRecoveryMessage(refreshed.blocked)) recovery = refreshed.blocked;
              else if (!refreshed.error && !refreshed.failed) recovery = null;
              denied = [401, 403].includes(refreshed.blocked);
              failedRefresh = Boolean(refreshed.error);
              feedback = [refreshed.notice, refreshed.error].filter(Boolean).join(' ');
            } catch (error) {
              if (!current()) break;
              if ([401, 403].includes(error?.status)) {
                setSocial(null);
                denied = true;
              } else if (error?.name !== 'AbortError') {
                refreshed.error = summaryError(error?.status ?? error?.code);
              }
              failedRefresh = Boolean(refreshed.error);
              feedback = refreshed.error;
            } finally {
              loading = false;
              progress = '';
              paint();
            }
            if (!current()) break;
            if (!flipped.has(network) || metric !== intent.metric || queuedSummaries.get(network) !== refreshIntent) {
              queuedSummaries.delete(network);
              continue;
            }
            report = reportFor(network);
            ability = summaryAbility(network, report, dashboardMetricoolGrowth(report));
            queuedSummaries.delete(network);
            if (!ability.hasData && !ability.contentSupported) {
              const message = refreshed.error || failures.get(network) || (report
                ? 'Metricool has not provided usable ' + ability.metricLabel.toLowerCase() + ' for this channel.'
                : 'Metricool did not return a report for this connected channel.');
              summaries.set(summaryKey(network, intent.metric), { network, metric: intent.metric, key: reportKey(report), error: message });
              repaintInsight(network);
              continue;
            }
          }
          prior = summaryFor(network, report);
        }
        if (prior?.method === 'ai' || (prior && !intent.retry)) {
          repaintInsight(network);
          continue;
        }
        const key = summaryKey(network, intent.metric);
        const result = { network, metric: intent.metric, key: reportKey(report), pending: true };
        summaries.set(key, result);
        repaintInsight(network);
        try {
          const summary = await requestSummary(network, report, result, key);
          if (summary) Object.assign(result, summary);
        } catch (error) {
          if (!current()) break;
          if (error?.status === 401 || error?.status === 403) {
            setSocial(null);
            denied = true;
            paint();
          } else if (error?.name !== 'AbortError') result.error = summaryError(error?.status ?? error?.code);
        } finally {
          result.pending = false;
          if (summaries.get(key) === result && !result.method && !result.error) summaries.delete(key);
          repaintInsight(network);
        }
      }
    } finally {
      summaryRunning = false;
    }
  }

  function load(options) {
    if (reportLoad) return reportLoad;
    if (!current() || denied) return Promise.resolve();
    reportLoad = readReports(options).finally(() => {
      reportLoad = null;
      void runSummaries();
    });
    return reportLoad;
  }

  async function readReports({ refresh = false, hydrate = false } = {}) {
    if (loading || denied || !current()) return;
    loading = true;
    feedback = '';
    failedRefresh = false;
    failures.clear();
    paint();
    try {
      const next = await client.load();
      if (!current()) return;
      setSocial(next);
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
        onUpdate(value) { setSocial(value); paint(); },
        onProgress(network) { progress = network; lastReportRefreshAttempt.set(network, ++reportRefreshSequence); paint(); },
        onNetworkFailure(network, message) { failures.set(network, message); },
      });
      if (!current() || !result) return;
      if (metricoolRecoveryMessage(result.blocked)) recovery = result.blocked;
      else if (!result.error && !result.failed) recovery = null;
      denied = [401, 403].includes(result.blocked);
      failedRefresh = Boolean(result.error);
      feedback = [result.notice, result.error].filter(Boolean).join(' ');
    } catch (error) {
      if (current()) {
        setSocial(null);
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
