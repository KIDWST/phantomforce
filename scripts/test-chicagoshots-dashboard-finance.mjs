import assert from 'node:assert/strict';
import { dashboardMetricoolGrowth, mountChicagoShotsDashboard } from '../app/js/chicagoshots-dashboard.js';
import { cashFlowMarkup, financePrompt, projectFinanceOverview } from '../app/js/finance-overview.js';

const report = {
  network: 'instagram', from: '2026-11-25', to: '2026-12-08',
  columns: [{ id: 'date', label: 'Date' }, { id: 'IGEV05', label: 'Views' }, { id: 'IGEV01', label: 'Followers' }],
  rows: Array.from({ length: 14 }, (_, index) => [
    new Date(Date.UTC(2026, 10, index + 25)).toISOString().slice(0, 10),
    index < 7 ? 10 : 12, index < 7 ? 100 : 120,
  ]),
};
const growth = dashboardMetricoolGrowth(report);
assert.deepEqual(growth.traffic, { current: 84, previous: 70, change: 14, ratio: .2 });
assert.deepEqual(growth.audience, { current: 120, previous: 100, change: 20, ratio: .2 });
assert.deepEqual(growth.dates, ['2026-11-25', '2026-12-01', '2026-12-02', '2026-12-08']);
report.rows[2][1] = null;
const sixMatched = dashboardMetricoolGrowth(report);
assert.deepEqual(sixMatched.traffic, { current: 72, previous: 60, change: 12, ratio: .2 });
assert.deepEqual(sixMatched.trends.views.matchedDates,
  ['2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
assert.equal(sixMatched.coverage, 13);
assert.equal(sixMatched.values[2].value, null);
const fiveMatchedReport = structuredClone(report);
fiveMatchedReport.rows[7][1] = null;
fiveMatchedReport.rows[1][1] = 0;
const fiveMatched = dashboardMetricoolGrowth(fiveMatchedReport);
assert.deepEqual(fiveMatched.traffic, { current: 60, previous: 40, change: 20, ratio: .5 });
assert.deepEqual(fiveMatched.trends.views.matchedDates,
  ['2026-12-03', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
fiveMatchedReport.rows[11][1] = null;
const fourMatched = dashboardMetricoolGrowth(fiveMatchedReport);
assert.deepEqual(fourMatched.trends.views.matchedDates, []);
assert.equal(fourMatched.traffic.change, null);
for (const row of fiveMatchedReport.rows.slice(0, 7)) {
  if (row[1] !== null) row[1] = 0;
}
fiveMatchedReport.rows[11][1] = 12;
assert.deepEqual(dashboardMetricoolGrowth(fiveMatchedReport).traffic,
  { current: 60, previous: 0, change: 60, ratio: null });
for (const row of report.rows.slice(0, 7)) row[1] = 0;
assert.deepEqual(dashboardMetricoolGrowth(report).traffic, { current: 84, previous: 0, change: 84, ratio: null });
report.rows[13][2] = null;
assert.equal(dashboardMetricoolGrowth(report).audience.current, null);
const reachReport = {
  ...report, observedAt: '2026-12-09T18:00:00Z', partial: false,
  columns: [...report.columns, { id: 'IGEV06', label: 'Reach' }],
  rows: report.rows.map((row, index) => [...row, index < 7 ? 14 : index === 13 ? 0 : 21]),
};
const reach = dashboardMetricoolGrowth(reachReport).trends.reach;
assert.equal(reach.label, 'Avg. daily reach');
assert.deepEqual(reach.comparison, { current: 18, previous: 14, change: 4, ratio: 2 / 7 });
assert.deepEqual(reach.latest, { date: '2026-12-08', value: 0 });
assert.equal(reach.coverage, 14);
assert.deepEqual(dashboardMetricoolGrowth(reachReport).trends.audience.latest, { date: '2026-12-07', value: 120 });
const gaps = structuredClone(reachReport);
gaps.rows[12][3] = -1;
assert.equal(dashboardMetricoolGrowth(gaps).trends.reach.comparison.current, null);
assert.equal(dashboardMetricoolGrowth(gaps).trends.reach.coverage, 13);
assert.equal(dashboardMetricoolGrowth({ ...reachReport, network: 'tiktok' }), null);

const facebook = {
  network: 'facebook', from: '2026-11-29', to: '2026-12-12',
  columns: [{ id: 'date', label: 'Date' }, { id: 'FBEV49', label: 'Content views' },
    { id: 'FBEV22', label: 'Reel video views' }],
  rows: [['2026-12-12', null, 0], ['2026-12-03', 5, null]],
};
const facebookSeries = dashboardMetricoolGrowth(facebook).trends;
assert.deepEqual(facebookSeries.views.latest, { date: '2026-12-03', value: 5 });
assert.deepEqual(facebookSeries.reels.latest, { date: '2026-12-12', value: 0 });
assert.equal(facebookSeries.views.points.at(-1).value, null);
assert.equal(facebookSeries.reels.points[4].value, null);
assert.equal(facebookSeries.reels.coverage, 1);
assert.deepEqual(facebookSeries.reels.comparison, { current: null, previous: null, change: null, ratio: null });

const access = { token: 'test-token', identity: 'test-user' };
const calls = [];
const controls = {};
const brand = { id: 'saved-brand', name: 'ChicagoShots & Co' };
const eventTarget = new EventTarget();
const createMount = () => ({
  isConnected: true, ownerDocument: { activeElement: null }, classList: { add() {} },
  querySelector: selector => selector.includes('refresh') ? (controls.refresh ??= {}) : null,
  querySelectorAll: selector => selector === '[data-cs-growth-metric]' ? Object.keys({ views: 0, reach: 0, audience: 0 }).map(key =>
    controls[key] ??= { dataset: { csGrowthMetric: key } }) : [],
  replaceChildren() { this.innerHTML = ''; },
});
const mount = createMount();
const controller = mountChicagoShotsDashboard(mount, {
  getTenant: () => 'client-chicagoshots', getToken: () => access.token,
  getSessionId: () => 'test-session', getIdentity: () => access.identity,
  isActive: () => true, eventTarget,
  fetcher: async (url, options) => {
    calls.push([url, options]);
    return new Response(JSON.stringify({
      ok: true, tenant_id: 'client-chicagoshots', canManage: true,
      connection: { state: 'ready', version: 1, brands: [brand], selectedBrand: brand,
        lastRefreshedAt: reachReport.observedAt, pending: false, networks: ['instagram', 'tiktok'] },
      report: reachReport, reports: [reachReport],
    }));
  },
});
await new Promise(resolve => setImmediate(resolve));
assert.match(mount.innerHTML, /ChicagoShots &amp; Co/);
assert.match(mount.innerHTML, /TikTok[\s\S]*No saved channel report yet/);
assert.match(mount.innerHTML, /Saved Dec 9/);
assert.doesNotMatch(mount.innerHTML, /Studio contacts/);
controls.reach.onclick();
assert.match(mount.innerHTML, /Avg. daily reach[\s\S]*14 of 14 days reported · Latest Dec 8 · 0/);
controls.audience.onclick();
assert.match(mount.innerHTML, /Followers<\/span><strong>120<\/strong>[\s\S]*?Comparison unavailable[\s\S]*?Latest reported · Dec 7[\s\S]*?13 of 14 days reported/);
assert.equal(calls.length, 1, 'Metric changes only use the saved local report.');
await controller.refresh();
assert.equal(calls.length, 2);
assert(calls.every(([url, options]) => url === '/api/business-workspaces/metricool' && options.method === 'GET' &&
  options.headers.Authorization === 'Bearer test-token'), 'A preview host only reads saved reports.');
eventTarget.dispatchEvent(new Event('pf:business-switch-start'));
assert.equal(controller.active(), false);
assert.equal(mount.innerHTML, '');

const connected = ['instagram', 'facebook', 'youtube'];
const staleInstagram = { ...reachReport, partial: true, rows: [reachReport.rows.at(-1)] };
const freshAt = '2026-12-12T19:00:00Z';
const freshReport = network => {
  const id = { instagram: 'IGEV05', facebook: 'FBEV49', youtube: 'YTEV02' }[network];
  return { network, from: '2026-11-28', to: '2026-12-11', observedAt: freshAt, partial: false,
    columns: [{ id: 'date', label: 'Date' }, { id, label: 'Views' }],
    rows: Array.from({ length: 14 }, (_, index) => [new Date(Date.UTC(2026, 10, 28 + index)).toISOString().slice(0, 10), 40 + index]) };
};
const endpoint = '/api/business-workspaces/metricool';
const providerCalls = [];
const savedReports = new Map([['instagram', staleInstagram]]);
const liveMount = createMount();
let version = 2, limited = false;
const liveOptions = {
  getTenant: () => 'client-chicagoshots', getToken: () => access.token,
  getSessionId: () => 'live-test-session', getIdentity: () => access.identity,
  isActive: () => true, eventTarget, now: () => Date.parse(freshAt),
  windowObject: { location: { origin: 'https://app.phantomforce.online' } },
  fetcher: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    providerCalls.push({ url, method: options.method, body });
    if (url !== endpoint) {
      assert.equal(options.method, 'POST');
      assert.equal(body.expectedVersion, version, 'Use the last authorized revision for every write.');
      version++;
    }
    if (url === endpoint + '/refresh') {
      if (limited && body.network === 'facebook') return new Response('{}', { status: 429 });
      savedReports.set(body.network, freshReport(body.network));
    }
    return Response.json({ ok: true, tenant_id: 'client-chicagoshots', canManage: true,
      connection: { state: 'ready', version, brands: [brand], selectedBrand: brand, pending: false,
        lastRefreshedAt: freshAt, networks: connected }, report: savedReports.get('instagram'),
      reports: [...savedReports.values()] });
  },
};
const live = mountChicagoShotsDashboard(liveMount, liveOptions);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(providerCalls.map(({ url, body }) => [url.slice(endpoint.length), body?.network]), [
  ['', undefined], ['/accounts', undefined], ['/refresh', 'instagram'], ['/refresh', 'facebook'], ['/refresh', 'youtube'],
]);
assert.match(liveMount.innerHTML, /3 reports refreshed/);
assert.match(liveMount.innerHTML, /Facebook[\s\S]*14 of 14 days reported/);
assert.doesNotMatch(liveMount.innerHTML, /No saved channel report yet/);
assert.match(liveMount.innerHTML, /Refresh from Metricool/);
limited = true;
providerCalls.length = 0;
await live.refresh();
assert.deepEqual(providerCalls.map(({ url, body }) => [url.slice(endpoint.length), body?.network]), [
  ['', undefined], ['/accounts', undefined], ['/refresh', 'instagram'], ['/refresh', 'facebook'], ['', undefined],
]);
assert.match(liveMount.innerHTML, /Refresh stopped/);
assert.match(liveMount.innerHTML, /Metricool is limiting requests/);
assert.match(liveMount.innerHTML, /YouTube[\s\S]*14 of 14 days reported/, 'A valid saved sibling survives the rate limit.');
live.dispose();
providerCalls.length = 0;
const revisit = mountChicagoShotsDashboard(createMount(), liveOptions);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(providerCalls.map(({ method }) => method), ['GET']);
revisit.dispose();

function createInteractiveMount() {
  const document = { activeElement: null, body: {} }, cards = new Map();
  let markup = '', refreshButton = null;
  const makeCard = (network, flipped) => {
    const face = () => {
      const attributes = new Set();
      return { toggleAttribute(name, enabled) { if (enabled) attributes.add(name); else attributes.delete(name); },
        setAttribute(name) { attributes.add(name); }, removeAttribute(name) { attributes.delete(name); } };
    };
    const front = face(), back = face(), heading = { textContent: '' }, status = {
      textContent: '', focus() { document.activeElement = this; },
    };
    const generate = { dataset: { csGrowthGenerate: network }, hidden: false, textContent: '', attributes: {},
      setAttribute(name, value) { this.attributes[name] = String(value); }, focus() { document.activeElement = this; } };
    const card = { dataset: { network, flipped }, front, back, heading, status, generate,
      querySelector(selector) {
        return selector === '.cs-growth-front' ? front : selector === '.cs-growth-back' ? back
          : selector === '[data-cs-growth-insight-heading]' ? heading
            : selector === '[data-cs-growth-summary]' ? status
              : selector === '[data-cs-growth-generate]' ? generate : null;
      } };
    const flip = { dataset: { csGrowthFlip: network }, attributes: {}, textContent: '',
      closest(selector) { return selector === '.cs-growth-card' ? card : null; },
      setAttribute(name, value) { this.attributes[name] = String(value); }, focus() { document.activeElement = this; } };
    card.flip = flip;
    return card;
  };
  const root = {
    isConnected: true, ownerDocument: document, classList: { add() {} },
    get innerHTML() { return markup; },
    set innerHTML(value) {
      markup = String(value); cards.clear(); refreshButton = null;
      for (const match of markup.matchAll(/<article class="cs-growth-card" data-network="([^"]+)" data-flipped="(true|false)">([\s\S]*?)<\/article>/gu)) {
        cards.set(match[1], makeCard(match[1], match[2] === 'true'));
      }
      if (markup.includes('data-cs-growth-refresh')) refreshButton = { dataset: {}, attributes: {}, textContent: '',
        setAttribute(name, value) { this.attributes[name] = String(value); } };
    },
    querySelector(selector) {
      if (selector === '[data-cs-growth-refresh]') return refreshButton;
      const network = selector.match(/data-network="([^"]+)"/u)?.[1];
      if (selector.startsWith('.cs-growth-card') && network) return cards.get(network) ?? null;
      const metric = selector.match(/data-cs-growth-metric="([^"]+)"/u)?.[1];
      if (metric) return null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-cs-growth-flip]') return [...cards.values()].map(card => card.flip);
      if (selector === '[data-cs-growth-generate]') return [...cards.values()].map(card => card.generate);
      return [];
    },
    replaceChildren() { this.innerHTML = ''; },
  };
  return root;
}

const emptyReport = { ...freshReport('instagram'), partial: true, rows: [] };
const summarySnapshot = (report, currentVersion) => ({ ok: true, tenant_id: 'client-chicagoshots', canManage: true,
  connection: { state: 'ready', version: currentVersion, brands: [brand], selectedBrand: brand,
    pending: false, lastRefreshedAt: report.observedAt, networks: ['instagram'] }, report, reports: [report] });
const summaryCalls = [], summaryRoot = createInteractiveMount();
const summaryController = mountChicagoShotsDashboard(summaryRoot, {
  getTenant: () => 'client-chicagoshots', getToken: () => access.token,
  getSessionId: () => 'summary-test-session', getIdentity: () => access.identity,
  isActive: () => true, eventTarget, now: () => Date.parse(freshAt),
  windowObject: { location: { origin: 'https://app.phantomforce.online' } },
  fetcher: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    summaryCalls.push({ url, method: options.method, body });
    if (url === endpoint) return Response.json(summarySnapshot(emptyReport, 1));
    if (url === endpoint + '/refresh') {
      assert.equal(body.network, 'instagram');
      assert.equal(body.expectedVersion, 1);
      return Response.json(summarySnapshot(freshReport('instagram'), 2));
    }
    if (url === endpoint + '/summary') {
      assert.equal(body.expectedVersion, 2);
      return Response.json({ ok: true, tenant_id: 'client-chicagoshots', canManage: true,
        connection: { version: 2 }, summary: { network: 'instagram', source: 'channel-report',
          method: 'ai', observedAt: freshAt, metric: 'views',
          text: 'AI summary generated from the refreshed report.' } });
    }
    throw new Error('Unexpected Metricool request: ' + url);
  },
});
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(summaryCalls.map(({ url }) => url), [endpoint], 'An empty but fresh report does not refresh before the user opens its card.');
const summaryFlip = summaryRoot.querySelectorAll('[data-cs-growth-flip]')[0];
assert.ok(summaryFlip, 'The saved Instagram report exposes a card to open.');
summaryFlip.onclick();
for (let attempt = 0; attempt < 20 && summaryCalls.length < 3; attempt++) await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(summaryCalls.map(({ url }) => url), [endpoint, endpoint + '/refresh', endpoint + '/summary'],
  'Flipping an empty report refreshes Metricool and then requests its AI summary automatically.');
assert.match(summaryRoot.querySelector('.cs-growth-card[data-network="instagram"]').status.textContent,
  /AI summary generated from the refreshed report/u, 'The generated summary appears on the card without a second click.');
summaryController.dispose();

const tx = (date, amount, currency = 'USD', reconciliationStatus = 'reconciled') => ({ date, amount, currency, reconciliationStatus });
const t = new Date('2026-12-10T02:00:00Z');
const transactions = [
  tx('2026-06-20', 500), tx('2026-11-08', 300), tx('2026-12-09', -80, 'USD', 'unreconciled'),
  tx('2026-12-10', 900), tx('2026-12-08', 250, 'EUR'),
];
const invoices = [
  { id: 'one', status: 'sent', currency: 'USD', totalMinor: 23000, dueDate: '2026-12-08' },
  { id: 'two', status: 'sent', currency: 'USD', totalMinor: 2000, dueDate: '2026-12-09' },
  { id: 'old-paid', status: 'paid', currency: 'USD', totalMinor: 99000, dueDate: '2026-12-03' },
  { id: 'eur', status: 'sent', currency: 'EUR', totalMinor: 45000, dueDate: '2026-12-08' },
];
const overview = projectFinanceOverview(transactions, invoices, 'USD', t);
assert.equal(overview.today, '2026-12-09');
assert.equal(overview.net, 72000);
assert.equal(overview.unreconciled, 1);
assert.equal(overview.receivable, 25000);
assert.equal(overview.overdueCount, 1);
assert.equal(overview.months[0].key, '2026-07');
assert.equal(overview.months[5].outgoing, 8000);
assert.match(cashFlowMarkup(overview, 'USD'), /\$80\.00 out/);
assert.match(financePrompt('Review cash flow', overview, 'USD', true, true), /\$720\.00 net flow/);
assert.equal(projectFinanceOverview(transactions, null, 'EUR', t).receivable, null);
assert.equal(projectFinanceOverview(transactions, invoices, 'EUR', t).net, 25000);
assert.match(financePrompt('Review cash flow', overview, 'USD', false, false), /ledger is currently unavailable/);
assert.equal(overview.paymentsKnown, false);
assert.match(financePrompt('Review cash flow', overview, 'USD', true, true), /Matched payment evidence is unavailable/);
const paymentViews = new Map([
  ['one', { transactions: [{ date: '2026-12-08', amountMinor: 23000 }] }],
  ['two', { transactions: [{ date: '2026-12-09', amountMinor: 500 }, { date: '2026-12-10', amountMinor: 1500 }] }],
  ['old-paid', { transactions: [{ date: '2026-12-09', amountMinor: 3000 }] }],
]);
const matchedOverview = projectFinanceOverview(transactions, invoices, 'USD', t, paymentViews);
assert.equal(matchedOverview.paymentsKnown, true);
assert.equal(matchedOverview.receivable, 1500);
assert.equal(matchedOverview.overdueCount, 0);
assert.equal(matchedOverview.net, overview.net);
assert.match(financePrompt('Review cash flow', matchedOverview, 'USD', true, true), /\$15\.00 after matched ledger payments/);
assert.equal(projectFinanceOverview(transactions, invoices, 'EUR', t, paymentViews).paymentsKnown, false);
console.log('ChicagoShots growth windows, source gaps, currency totals, and finance prompt verified.');
