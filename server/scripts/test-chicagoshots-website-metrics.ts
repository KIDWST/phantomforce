import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import {
  CHICAGOSHOTS_WEBSITE_LIMITS, readChicagoShotsWebsiteSeries, recordWebsiteEvent, websiteMetrics,
  registerChicagoShotsWebsiteRoutes, type ChicagoShotsWebsiteSignal,
} from '../src/phantom-ai/chicagoshots-website-metrics.js';
import { createChicagoShotsCampaign } from '../src/phantom-ai/chicagoshots-campaign-store.js';

const base = resolve(tmpdir());
const dir = await mkdtemp(join(base, 'cs-metrics-'));
const file = join(dir, 'events.json'), trendsFile = join(dir, 'trends.json'), openingFile = join(dir, 'opening.json');
const sourceFile = join(dir, 'source-activity.json'), sportsBusinessFile = join(dir, 'sports-business.json');
const elginFile = join(dir, 'elgin.json'), elginPage = '/sports/elgin-steelers-playoffs';
const footballPage = '/sports/football-coverage';
const basketballPage = '/sports/basketball-coverage';
const requestPage = '/request';
const priorFile = process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE;
process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE = file;
const now = new Date('2026-11-06T12:00:00Z');
type TestWebsiteEvent = ChicagoShotsWebsiteSignal | 'sports_opening_click';
const event = (signal: TestWebsiteEvent = 'page_view') => ({
  id: randomUUID(), session: randomUUID(), event: signal, page: '/', source: 'direct', campaign: '',
});
const saved = (at: string, signal?: TestWebsiteEvent) => ({ ...event(signal), at });
type StoredTestEvent = ReturnType<typeof saved> & { sports_opening_available?: true; intent?: 'sports_business' | 'brand_business' };
const document = (events: StoredTestEvent[]) => JSON.stringify({ version: 1, events });
const app = Fastify();
const originalOpen = fs.open;

try {
  const missing = await websiteMetrics(file, now);
  assert.equal(missing.measurement_state, 'uninitialized');
  assert.equal(missing.activity, null);
  assert.equal(missing.source_activity, null);
  assert.equal(missing.sports_page, null, 'No file means Sports page totals were not measured.');
  assert.equal(missing.sports_business, null, 'No file means the sports-business route was not measured.');
  assert.equal(missing.brand_business, null, 'No file means the business-page route was not measured.');
  assert.equal(missing.sports_opening, null, 'Missing storage does not establish zero opening clicks.');
  assert.equal(missing.elgin_film, null, 'Missing storage does not establish zero Elgin activity.');
  assert.equal(missing.football_coverage, null, 'Missing storage does not establish zero football coverage activity.');
  assert.equal(missing.basketball_coverage, null, 'Missing storage does not establish basketball coverage activity.');
  assert.equal(missing.page_views, 0, 'Legacy aggregate remains compatible on missing storage.');

  const first = event();
  await Promise.all(Array.from({ length: 12 }, () => recordWebsiteEvent(first, file, now)));
  assert.equal((await websiteMetrics(file, now)).page_views, 1, 'Retries are deduplicated.');
  await Promise.all(Array.from({ length: 20 }, () => recordWebsiteEvent(event(), file, now)));
  assert.equal((await websiteMetrics(file, now)).page_views, 21, 'Concurrent writes survive.');
  assert.deepEqual((await websiteMetrics(file, new Date('2026-11-07T00:00:00Z'))).activity?.days, [{
    date: '2026-11-06', counts: { page_view: 21, cta_click: 0, inquiry_start: 0, inquiry_submit: 0 },
  }], 'Retries are also deduplicated in the retained completed day.');
  await assert.rejects(recordWebsiteEvent({ ...event(), email: 'private@example.invalid' }, file, now));
  await assert.rejects(recordWebsiteEvent({ ...event(), campaign: 'email@example.invalid' }, file, now));
  await recordWebsiteEvent(event(), file, new Date('2026-12-10T12:00:00Z'));
  assert.equal((await websiteMetrics(file, new Date('2026-12-10T12:00:00Z'))).page_views, 1, 'Expired events were removed.');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).events.length, 1);

  const anchor = '2027-01-02T00:00:00.000Z';
  const at = new Date(anchor);
  await writeFile(trendsFile, document([]));
  const empty = await websiteMetrics(trendsFile, at);
  assert.equal(empty.measurement_state, 'ready');
  assert.deepEqual(empty.source_activity, {});
  assert.deepEqual(empty.sports_page, { page_views: 0, cta_clicks: 0, at_capacity: false });
  assert.equal(empty.sports_business, null, 'An empty journal does not imply a pre-launch route zero.');
  assert.equal(empty.brand_business, null, 'An empty journal does not imply a pre-launch business-page zero.');
  assert.equal(empty.sports_opening, null, 'An empty journal does not establish opening measurement.');
  assert.equal(empty.elgin_film, null, 'An empty journal does not establish Elgin film activity.');
  assert.equal(empty.football_coverage, null, 'An empty journal does not establish football coverage activity.');
  assert.deepEqual(empty.activity, {
    observedAt: anchor, from: '2026-12-19', through: '2027-01-01', timeZone: 'UTC', atCapacity: false, days: [],
  }, 'An initialized empty file confirms no observed dates.');

  const sportsBusinessEvents: StoredTestEvent[] = [
    { ...saved('2026-12-20T10:00:00.000Z', 'cta_click'), page: '/sports', intent: 'sports_business' },
    { ...saved('2026-12-20T10:01:00.000Z'), page: requestPage, intent: 'sports_business' },
    { ...saved('2026-12-20T10:02:00.000Z', 'inquiry_start'), page: requestPage, intent: 'sports_business' },
    { ...saved('2026-12-20T10:03:00.000Z', 'inquiry_submit'), page: requestPage, intent: 'sports_business' },
  ];
  await writeFile(sportsBusinessFile, document(sportsBusinessEvents));
  const sportsBusinessMetrics = await websiteMetrics(sportsBusinessFile, at);
  assert.deepEqual(sportsBusinessMetrics.sports_business, {
    page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1, at_capacity: false,
  }, 'The tagged sports-business path measures its CTA, destination view, and later form activity as one funnel.');
  await assert.rejects(recordWebsiteEvent({ ...event(), page: '/brands', intent: 'sports_business' }, sportsBusinessFile, at),
    'Route intent cannot be attached to unrelated page events.');
  await assert.rejects(recordWebsiteEvent({ ...event(), page: '/sports', event: 'page_view', intent: 'sports_business' }, sportsBusinessFile, at),
    'The sports landing is tagged only for the business CTA click, not every sports page view.');

  const brandBusinessFile = join(dir, 'brand-business.json');
  const brandBusinessSession = randomUUID();
  const brandBusinessEvents: StoredTestEvent[] = [
    { ...saved('2026-12-20T11:00:00.000Z'), page: '/brands', session: brandBusinessSession, intent: 'brand_business' },
    { ...saved('2026-12-20T11:01:00.000Z', 'cta_click'), page: '/brands', session: brandBusinessSession, intent: 'brand_business' },
    { ...saved('2026-12-20T11:02:00.000Z'), page: requestPage, session: brandBusinessSession, intent: 'brand_business' },
    { ...saved('2026-12-20T11:03:00.000Z', 'inquiry_start'), page: requestPage, session: brandBusinessSession, intent: 'brand_business' },
    { ...saved('2026-12-20T11:04:00.000Z', 'inquiry_submit'), page: requestPage, session: brandBusinessSession, intent: 'brand_business' },
  ];
  await writeFile(brandBusinessFile, document(brandBusinessEvents));
  const brandBusinessMetrics = await websiteMetrics(brandBusinessFile, at);
  assert.deepEqual(brandBusinessMetrics.brand_business, {
    page_views: 2, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1, at_capacity: false,
  }, 'The business-page path measures brand page, inquiry route, CTA, and browser form activity separately from sports leads.');
  await assert.rejects(recordWebsiteEvent({ ...event(), page: '/sports', intent: 'brand_business' }, brandBusinessFile, at),
    'Brand-business intent cannot be attached to an unrelated route.');
  await assert.rejects(recordWebsiteEvent({ ...event('inquiry_submit'), page: '/brands', intent: 'brand_business' }, brandBusinessFile, at),
    'Brand-page-only intent is limited to observed page views and CTA clicks.');

  const firstView = { ...saved('2026-12-19T00:00:00.000Z'), page: '/sports', campaign: 'private_fixture_campaign' };
  const sportsClick = { ...saved('2026-12-03T00:00:00.000Z', 'cta_click'), page: '/sports' };
  const events = [
    { ...saved('2026-12-01T20:00:00.000Z'), page: '/sports' },
    { ...saved('2026-12-02T23:59:59.999Z', 'cta_click'), page: '/sports' },
    sportsClick,
    saved('2026-12-18T23:59:59.999Z'),
    firstView,
    { ...saved('2026-12-19T03:15:00.000Z'), session: firstView.session },
    saved('2026-12-19T12:30:00.000Z', 'cta_click'),
    { ...saved('2026-12-24T17:00:00.000Z', 'inquiry_start'), page: '/sports' },
    saved('2027-01-01T23:59:59.999Z', 'inquiry_submit'),
    { ...saved(anchor), source: 'google' },
    { ...saved('2027-01-02T00:00:00.001Z'), page: '/sports' },
    { ...saved('2027-01-02T00:00:00.001Z', 'cta_click'), page: '/sports' },
    saved('2027-01-02T00:00:00.001Z', 'inquiry_submit'),
  ];
  const serialized = document(events);
  await writeFile(trendsFile, serialized);
  let openings = 0;
  const mutableDate = new Date(anchor);
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]) === trendsFile) {
      openings++;
      mutableDate.setUTCDate(10);
    }
    return originalOpen(...args);
  }) as typeof fs.open;
  syncBuiltinESMExports();
  const measured = await websiteMetrics(trendsFile, mutableDate);
  fs.open = originalOpen;
  syncBuiltinESMExports();
  assert.equal(openings, 1, 'Totals and activity share one verified event snapshot.');
  assert.equal(measured.measurement_state, 'ready');
  assert.deepEqual(measured.activity, {
    observedAt: anchor, from: '2026-12-19', through: '2027-01-01', timeZone: 'UTC', atCapacity: false,
    days: [
      { date: '2026-12-19', counts: { page_view: 2, cta_click: 1, inquiry_start: 0, inquiry_submit: 0 } },
      { date: '2026-12-24', counts: { page_view: 0, cta_click: 0, inquiry_start: 1, inquiry_submit: 0 } },
      { date: '2027-01-01', counts: { page_view: 0, cta_click: 0, inquiry_start: 0, inquiry_submit: 1 } },
    ],
  }, 'Only observed completed dates in the exact UTC window contribute.');
  assert.deepEqual([measured.page_views, measured.visit_sessions, measured.cta_clicks, measured.inquiry_starts,
    measured.inquiry_submissions, measured.last_event_at, measured.sources], [4, 3, 2, 1, 1, anchor, { direct: 3, google: 1 }]);
  assert.deepEqual(measured.sports_page, { page_views: 1, cta_clicks: 1, at_capacity: false },
    'Sports totals include only that path within the same rolling window, including the exact cutoff.');
  assert.equal(measured.sports_opening, null, 'Legacy records alone leave the opening measurement unavailable.');
  assert.equal(await readFile(trendsFile, 'utf8'), serialized, 'Metrics are strictly read-only.');
  const series = await readChicagoShotsWebsiteSeries(trendsFile, at);
  assert.deepEqual(series.days.filter(row => row.date >= '2026-12-19' && row.date <= '2027-01-01')
    .map(({ date, counts }) => ({ date, counts })), measured.activity?.days);
  assert.equal(series.days.at(-1)?.date, '2027-01-02', 'Existing generic analytics still includes the partial current day.');
  const payload = JSON.stringify(measured);
  assert.ok(!payload.includes(firstView.campaign) && events.every(row => !payload.includes(row.id) && !payload.includes(row.session)));
  assert.deepEqual(measured.source_activity, {
    direct: { page_views: 3, cta_clicks: 2, inquiry_starts: 1, inquiry_submissions: 1 },
    google: { page_views: 1, cta_clicks: 0, inquiry_starts: 0, inquiry_submissions: 0 },
  }, 'Existing records contribute to source activity without changing the source view totals.');

  const bingSession = randomUUID();
  const bingEvents = [
    { ...saved('2026-12-03T00:00:00.000Z'), page: '/sports' },
    { ...saved('2026-12-18T00:00:00.000Z', 'cta_click'), page: '/sports' },
    { ...saved('2026-12-18T00:00:01.000Z', 'inquiry_start'), page: requestPage },
    { ...saved('2026-12-18T00:00:02.000Z', 'inquiry_submit'), page: requestPage },
    saved('2026-12-18T00:00:03.000Z', 'sports_opening_click'),
    saved('2026-12-02T23:59:59.999Z', 'inquiry_start'),
    saved('2027-01-02T00:00:00.001Z', 'inquiry_submit'),
  ].map(row => ({ ...row, source: 'bing', session: bingSession, campaign: 'private_bing_fixture' }));
  const referralClick = { ...saved('2026-12-18T00:00:00.000Z', 'cta_click'), source: 'referral' };
  await writeFile(sourceFile, document([...events, ...bingEvents, referralClick]));
  const withBing = await websiteMetrics(sourceFile, at);
  assert.deepEqual(withBing.source_activity, {
    ...measured.source_activity,
    bing: { page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1 },
    referral: { page_views: 0, cta_clicks: 1, inquiry_starts: 0, inquiry_submissions: 0 },
  }, 'The same reporting window and signal types determine source counts, including sources without a retained view.');
  assert.deepEqual(withBing.sources, { ...measured.sources, bing: 1 });

  const campaignEvents = (['page_view', 'cta_click', 'inquiry_start', 'inquiry_submit'] as const).map((signal, index) => ({
    ...saved(`2026-12-${String(20 + index).padStart(2, '0')}T10:00:00.000Z`, signal),
    page: signal === 'inquiry_start' || signal === 'inquiry_submit' ? requestPage : '/',
    source: 'instagram', campaign: 'exact-campaign-tag',
  }));
  const ambiguousCampaignEvent = { ...saved('2026-12-25T10:00:00.000Z'), campaign: 'ambiguous-campaign-tag' };
  const unmatchedCampaignEvents = [
    { ...saved('2026-12-26T10:00:00.000Z', 'cta_click'), campaign: 'unmatched-campaign-tag' },
    { ...saved('2026-12-26T10:00:01.000Z', 'inquiry_submit'), page: requestPage, campaign: 'unmatched-campaign-tag' },
    { ...saved('2026-12-26T10:00:02.000Z', 'sports_opening_click'), campaign: 'unmatched-campaign-tag' },
  ];
  await writeFile(sourceFile, document([...campaignEvents, ambiguousCampaignEvent, ...unmatchedCampaignEvents]));
  const campaignMeasured = await websiteMetrics(sourceFile, at, [
    { campaignId: 'saved-campaign-1', attributionTag: 'exact-campaign-tag' },
    { campaignId: 'saved-campaign-2', attributionTag: 'ambiguous-campaign-tag' },
    { campaignId: 'saved-campaign-3', attributionTag: 'ambiguous-campaign-tag' },
  ]);
  assert.deepEqual(campaignMeasured.campaign_activity, [{
    campaignId: 'saved-campaign-1', page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1,
  }], 'Only exact tags with one saved campaign match produce aggregate campaign counts.');
  assert.deepEqual((await websiteMetrics(sourceFile, at)).campaign_activity, null,
    'Campaign counts remain unavailable when no saved campaign registry is provided.');
  assert.deepEqual(campaignMeasured.unlinked_campaign_activity, {
    items: [
      { campaignTag: 'unmatched-campaign-tag', reason: 'unlinked', page_views: 0, cta_clicks: 1,
        inquiry_starts: 0, inquiry_submissions: 1, sports_opening_clicks: 1 },
      { campaignTag: 'ambiguous-campaign-tag', reason: 'ambiguous', page_views: 1, cta_clicks: 0,
        inquiry_starts: 0, inquiry_submissions: 0, sports_opening_clicks: 0 },
    ], total: 2, truncated: false,
  }, 'Unmatched and ambiguous tags remain visible as aggregate diagnostics without becoming attributed campaign results.');
  assert.equal((await websiteMetrics(sourceFile, at)).unlinked_campaign_activity, null,
    'Unlinked diagnostics remain unavailable when the saved campaign registry is unavailable.');
  const campaignPayload = JSON.stringify(campaignMeasured.campaign_activity);
  assert.ok(!campaignPayload.includes('exact-campaign-tag') && !campaignPayload.includes('ambiguous-campaign-tag'));
  assert.ok(campaignEvents.every(row => !campaignPayload.includes(row.id) && !campaignPayload.includes(row.session)));
  const cappedTagEvents = Array.from({ length: 102 }, (_, index) => ({
    ...saved('2026-12-27T10:00:00.000Z'), campaign: `orphan-${String(index).padStart(3, '0')}`,
  }));
  await writeFile(sourceFile, document(cappedTagEvents));
  const cappedDiagnostics = await websiteMetrics(sourceFile, at, []);
  assert.equal(cappedDiagnostics.unlinked_campaign_activity?.items.length, 100);
  assert.equal(cappedDiagnostics.unlinked_campaign_activity?.total, 102);
  assert.equal(cappedDiagnostics.unlinked_campaign_activity?.truncated, true,
    'The diagnostic response bounds tag details while preserving the total count.');

  const openingView: StoredTestEvent = { ...saved('2026-12-03T00:00:00.000Z'), sports_opening_available: true };
  const openingClick = { ...saved('2026-12-20T12:00:00.000Z', 'sports_opening_click'), campaign: 'private_opening_campaign' };
  const outsideOpeningWindow: StoredTestEvent[] = [
    { ...saved('2026-12-02T23:59:59.999Z'), sports_opening_available: true },
    saved('2026-12-02T23:59:59.999Z', 'sports_opening_click'),
    { ...saved('2027-01-02T00:00:00.001Z'), sports_opening_available: true },
    saved('2027-01-02T00:00:00.001Z', 'sports_opening_click'),
  ];
  await writeFile(openingFile, document([...events, ...outsideOpeningWindow]));
  assert.equal((await websiteMetrics(openingFile, at)).sports_opening, null,
    'Availability and clicks outside the observed rolling window do not establish measurement.');

  await writeFile(openingFile, document([...events, ...outsideOpeningWindow, openingView]));
  const measuredZero = await websiteMetrics(openingFile, at);
  assert.deepEqual(measuredZero.sports_opening, { home_views: 1, clicks: 0, at_capacity: false },
    'An availability view at the inclusive cutoff establishes a measured zero clicks.');
  assert.equal(measuredZero.page_views, measured.page_views + 1, 'Flagged Home views remain ordinary views too.');

  const serializedOpening = document([...events, ...outsideOpeningWindow, openingView, openingClick]);
  await writeFile(openingFile, serializedOpening);
  const measuredOpening = await websiteMetrics(openingFile, at);
  assert.deepEqual(measuredOpening.sports_opening, { home_views: 1, clicks: 1, at_capacity: false });
  assert.deepEqual(measuredOpening.sports_page, measured.sports_page, 'Opening clicks are separate from Sports booking clicks.');
  assert.equal(measuredOpening.cta_clicks, measured.cta_clicks, 'Opening clicks are separate from all booking clicks.');
  assert.equal(measuredOpening.visit_sessions, measuredZero.visit_sessions, 'A click-only session is not a site visit.');
  assert.deepEqual(measuredOpening.activity, measuredZero.activity, 'Opening clicks do not add a legacy activity day.');
  const openingPayload = JSON.stringify(measuredOpening);
  assert.ok(!openingPayload.includes(openingClick.id) && !openingPayload.includes(openingClick.session) &&
    !openingPayload.includes(openingClick.campaign), 'Only aggregate opening measurements are returned.');
  assert.equal(await readFile(openingFile, 'utf8'), serializedOpening);

  await writeFile(openingFile, document([openingClick]));
  const clickOnly = await websiteMetrics(openingFile, at);
  assert.deepEqual(clickOnly.sports_opening, { home_views: null, clicks: 1, at_capacity: false },
    'A recorded click survives even when no availability view was observed.');
  assert.equal(clickOnly.last_event_at, openingClick.at, 'Opening clicks still count as a website event.');
  assert.deepEqual(clickOnly.activity?.days, []);

  const invalidStored = JSON.stringify({ version: 1, events: [{ ...openingView, page: '/sports' }] });
  await writeFile(openingFile, invalidStored);
  await assert.rejects(websiteMetrics(openingFile, at), { code: 'CHICAGOSHOTS_WEBSITE_UNAVAILABLE' });
  assert.equal(await readFile(openingFile, 'utf8'), invalidStored, 'A misplaced stored flag fails closed without rewriting.');

  const elginView = { ...saved('2026-12-03T00:00:00.000Z'), page: elginPage };
  const elginClick = { ...saved('2026-12-20T12:00:00.000Z', 'cta_click'), page: elginPage };
  const elginBackground = [
    ...events,
    { ...saved('2026-12-02T23:59:59.999Z'), page: elginPage },
    { ...saved('2027-01-02T00:00:00.001Z', 'cta_click'), page: elginPage },
    { ...saved('2026-12-21T12:00:00.000Z', 'inquiry_start'), page: elginPage },
  ];
  await writeFile(elginFile, document(elginBackground));
  const elginUnobserved = await websiteMetrics(elginFile, at);
  assert.equal(elginUnobserved.elgin_film, null, 'Only retained in-window views and CTA clicks establish the Elgin metric.');
  assert.equal(elginUnobserved.inquiry_starts, measured.inquiry_starts + 1, 'Other Elgin events still count in the website totals.');
  await writeFile(elginFile, document([...elginBackground, elginView, elginClick]));
  const elginMeasured = await websiteMetrics(elginFile, at);
  assert.deepEqual(elginMeasured.elgin_film, { page_views: 1, cta_clicks: 1, at_capacity: false },
    'The Elgin page is measured independently, including a view at the exact cutoff.');
  assert.deepEqual(elginMeasured.sports_page, measured.sports_page);
  assert.equal(elginMeasured.page_views, measured.page_views + 1);
  assert.equal(elginMeasured.cta_clicks, measured.cta_clicks + 1);
  const elginDaily = (await readChicagoShotsWebsiteSeries(elginFile, at)).days.find(row => row.date === '2026-12-20');
  assert.deepEqual(elginDaily?.counts, { page_view: 0, cta_click: 1, inquiry_start: 0, inquiry_submit: 0 },
    'An Elgin CTA contributes to the existing linked daily signals.');
  await writeFile(elginFile, document([elginClick]));
  assert.deepEqual((await websiteMetrics(elginFile, at)).elgin_film, { page_views: 0, cta_clicks: 1, at_capacity: false },
    'A retained booking click remains measurable when no Elgin page view was recorded.');

  const footballView = { ...saved('2026-12-03T00:00:00.000Z'), page: footballPage };
  const footballClick = { ...saved('2026-12-20T12:00:00.000Z', 'cta_click'), page: footballPage };
  const footballBackground = [
    ...elginBackground, elginView, elginClick,
    { ...saved('2026-12-02T23:59:59.999Z'), page: footballPage },
    { ...saved('2027-01-02T00:00:00.001Z', 'cta_click'), page: footballPage },
    { ...saved('2026-12-21T12:00:00.000Z', 'inquiry_start'), page: footballPage },
  ];
  await writeFile(elginFile, document(footballBackground));
  assert.equal((await websiteMetrics(elginFile, at)).football_coverage, null, 'Old or future events and other signals do not establish football activity.');
  await writeFile(elginFile, document([...footballBackground, footballView, footballClick]));
  const footballMeasured = await websiteMetrics(elginFile, at);
  assert.deepEqual(footballMeasured.football_coverage, { page_views: 1, cta_clicks: 1, at_capacity: false });
  assert.deepEqual(footballMeasured.sports_page, elginMeasured.sports_page);
  assert.deepEqual(footballMeasured.elgin_film, elginMeasured.elgin_film);
  assert.equal(footballMeasured.page_views, elginMeasured.page_views + 1);
  assert.equal(footballMeasured.cta_clicks, elginMeasured.cta_clicks + 1);
  const footballDaily = (await readChicagoShotsWebsiteSeries(elginFile, at)).days.find(row => row.date === '2026-12-20');
  assert.equal(footballDaily?.counts.cta_click, 2, 'Football clicks enter the existing daily series with Elgin.');
  await writeFile(elginFile, document([footballClick]));
  assert.deepEqual((await websiteMetrics(elginFile, at)).football_coverage, { page_views: 0, cta_clicks: 1, at_capacity: false });

  const basketballView = { ...saved('2026-12-03T00:00:00.000Z'), page: basketballPage };
  const basketballClick = { ...saved('2026-12-20T12:00:00.000Z', 'cta_click'), page: basketballPage };
  const basketballBackground = [
    ...footballBackground, footballView, footballClick,
    { ...saved('2026-12-02T23:59:59.999Z'), page: basketballPage },
    { ...saved('2027-01-02T00:00:00.001Z', 'cta_click'), page: basketballPage },
    { ...saved('2026-12-21T12:00:00.000Z', 'inquiry_start'), page: basketballPage },
  ];
  await writeFile(elginFile, document(basketballBackground));
  assert.equal((await websiteMetrics(elginFile, at)).basketball_coverage, null,
    'Old or future events and other signals do not establish basketball activity.');
  await writeFile(elginFile, document([...basketballBackground, basketballView, basketballClick]));
  const measuredBasketball = await websiteMetrics(elginFile, at);
  assert.deepEqual(measuredBasketball.basketball_coverage, { page_views: 1, cta_clicks: 1, at_capacity: false });
  assert.deepEqual(measuredBasketball.football_coverage, footballMeasured.football_coverage);
  assert.deepEqual(measuredBasketball.sports_page, footballMeasured.sports_page);
  assert.deepEqual(measuredBasketball.elgin_film, footballMeasured.elgin_film);
  assert.equal(measuredBasketball.page_views, footballMeasured.page_views + 1);
  assert.equal(measuredBasketball.cta_clicks, footballMeasured.cta_clicks + 1);
  const basketballDaily = (await readChicagoShotsWebsiteSeries(elginFile, at)).days.find(row => row.date === '2026-12-20');
  assert.equal(basketballDaily?.counts.cta_click, 3, 'All three dedicated landing clicks enter the established daily series.');
  await writeFile(elginFile, document([basketballClick]));
  assert.deepEqual((await websiteMetrics(elginFile, at)).basketball_coverage, { page_views: 0, cta_clicks: 1, at_capacity: false });

  const requestSession = randomUUID();
  const requestSignals = ['page_view', 'inquiry_start', 'inquiry_submit'] as const;
  const requestEvents = requestSignals.map(signal => ({
    ...event(signal), page: requestPage, session: requestSession, source: 'instagram', campaign: 'private_quote_http',
  }));
  await writeFile(elginFile, document([...basketballBackground, basketballView, basketballClick]));
  const requestEventTime = new Date('2026-12-26T17:00:00.000Z');
  for (const payload of requestEvents) {
    assert.equal((await recordWebsiteEvent(payload, elginFile, requestEventTime)).recorded, true);
  }
  const measuredRequest = await websiteMetrics(elginFile, at);
  assert.deepEqual(
    [measuredRequest.page_views, measuredRequest.visit_sessions, measuredRequest.cta_clicks,
      measuredRequest.inquiry_starts, measuredRequest.inquiry_submissions],
    [measuredBasketball.page_views + 1, measuredBasketball.visit_sessions + 1, measuredBasketball.cta_clicks,
      measuredBasketball.inquiry_starts + 1, measuredBasketball.inquiry_submissions + 1],
    'The quote page enters the existing website totals and counts a single session.',
  );
  assert.deepEqual(measuredRequest.activity?.days.find(day => day.date === '2026-12-26')?.counts,
    { page_view: 1, cta_click: 0, inquiry_start: 1, inquiry_submit: 1 });
  assert.deepEqual(measuredRequest.sports_page, measuredBasketball.sports_page);
  assert.deepEqual(measuredRequest.elgin_film, measuredBasketball.elgin_film);
  assert.deepEqual(measuredRequest.football_coverage, measuredBasketball.football_coverage);
  assert.deepEqual(measuredRequest.basketball_coverage, measuredBasketball.basketball_coverage);

  const brandsSession = randomUUID();
  for (const signal of ['page_view', 'cta_click'] as const) {
    const payload = { ...event(signal), page: '/brands', session: brandsSession, source: 'email', campaign: 'brand_intro' };
    assert.equal((await recordWebsiteEvent(payload, elginFile, requestEventTime)).recorded, true);
  }
  const measuredBrands = await websiteMetrics(elginFile, at);
  assert.deepEqual(measuredBrands.source_activity?.email,
    { page_views: 1, cta_clicks: 1, inquiry_starts: 0, inquiry_submissions: 0 });
  assert.equal(measuredBrands.visit_sessions, measuredRequest.visit_sessions + 1);
  assert.deepEqual(measuredBrands.sports_page, measuredRequest.sports_page);

  const limited = Array.from({ length: CHICAGOSHOTS_WEBSITE_LIMITS.events }, (_, index) => ({
    ...sportsClick, id: '00000000-0000-4000-8000-' + index.toString(16).padStart(12, '0'),
  }));
  await writeFile(trendsFile, document([...limited.slice(0, -3),
    { ...footballClick, id: limited.at(-3)!.id, at: sportsClick.at },
    { ...openingClick, id: limited.at(-2)!.id },
    { ...elginClick, id: limited.at(-1)!.id, at: sportsClick.at },
  ]));
  const atCapacity = await websiteMetrics(trendsFile, at);
  assert.equal(atCapacity.activity?.atCapacity, true, 'Capacity concerns the whole retained file, even outside activity dates.');
  assert.deepEqual(atCapacity.activity?.days, []);
  assert.deepEqual(atCapacity.sports_page, { page_views: 0, cta_clicks: CHICAGOSHOTS_WEBSITE_LIMITS.events - 3, at_capacity: true });
  assert.deepEqual(atCapacity.sports_opening, { home_views: null, clicks: 1, at_capacity: true });
  assert.deepEqual(atCapacity.elgin_film, { page_views: 0, cta_clicks: 1, at_capacity: true });
  assert.deepEqual(atCapacity.football_coverage, { page_views: 0, cta_clicks: 1, at_capacity: true });
  await writeFile(trendsFile, document([...limited, firstView]));
  await assert.rejects(websiteMetrics(trendsFile, at), { code: 'CHICAGOSHOTS_WEBSITE_UNAVAILABLE' });
  await writeFile(trendsFile, document([firstView, firstView]));
  await assert.rejects(websiteMetrics(trendsFile, at), { code: 'CHICAGOSHOTS_WEBSITE_UNAVAILABLE' });

  const campaignFile = join(dir, 'campaigns.json');
  const routeCampaign = await createChicagoShotsCampaign({
    name: 'Website Attribution Fixture', template: 'sports', targetOutcome: 'Verify exact campaign activity.',
    attributionTag: 'fixture-campaign-tag', actor: 'fixture-owner', root: campaignFile,
  });
  registerChicagoShotsWebsiteRoutes(app, (req, reply) => {
    if (req.headers.authorization === 'fixture-owner' || req.headers.authorization === 'fixture-member') return true;
    reply.code(403).send({ ok: false });
    return false;
  }, { campaignFile });
  const publicRoute = '/api/public/chicagoshots/website-events';
  const privateRoute = '/phantom-ai/ops/chicagoshots/website-metrics';
  const headers = { origin: 'https://chicagoshots.com', 'user-agent': 'Chrome' };
  assert.equal((await app.inject({ method: 'POST', url: publicRoute, payload: event() })).statusCode, 403);
  for (const authorization of [undefined, 'fixture-other-workspace']) {
    const denied = await app.inject({ method: 'GET', url: privateRoute, headers: authorization ? { authorization } : {} });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.headers['cache-control'], 'no-store');
    assert.equal(denied.json().activity, undefined);
    assert.equal(denied.json().source_activity, undefined);
    assert.equal(denied.json().sports_page, undefined);
    assert.equal(denied.json().sports_opening, undefined);
    assert.equal(denied.json().elgin_film, undefined);
    assert.equal(denied.json().football_coverage, undefined);
  }
  const optedOut = await app.inject({ method: 'POST', url: publicRoute, headers: { ...headers, dnt: '1' }, payload: event() });
  assert.equal(optedOut.json().recorded, false);
  const invalid = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...event(), secret: 'no' } });
  assert.equal(invalid.statusCode, 400);
  const httpOpeningView = { ...event(), sports_opening_available: true, campaign: 'private_opening_http' };
  const httpOpeningClick = event('sports_opening_click');
  for (const invalidOpening of [
    { ...httpOpeningView, sports_opening_available: false },
    { ...httpOpeningView, page: '/sports' },
    { ...httpOpeningView, event: 'cta_click' },
    { ...httpOpeningClick, page: '/sports' },
    { ...httpOpeningClick, sports_opening_available: true },
    { ...httpOpeningClick, destination: '/sports/' },
  ]) {
    const rejected = await app.inject({ method: 'POST', url: publicRoute, headers, payload: invalidOpening });
    assert.equal(rejected.statusCode, 400);
    assert.equal(rejected.json().error, 'invalid_website_event');
  }
  const openingRemoteAddress = '192.0.2.10';
  const privateOpening = await app.inject({
    method: 'POST', url: publicRoute, headers: { ...headers, dnt: '1' }, remoteAddress: openingRemoteAddress,
    payload: event('sports_opening_click'),
  });
  assert.equal(privateOpening.statusCode, 202);
  assert.equal(privateOpening.json().recorded, false);
  for (const [payload, recorded] of [[httpOpeningView, true], [httpOpeningClick, true], [httpOpeningClick, false]] as const) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: openingRemoteAddress, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, recorded);
  }
  const httpElginView = { ...event(), page: elginPage, campaign: 'private_elgin_http' };
  const httpElginClick = { ...event('cta_click'), page: elginPage };
  for (const page of [elginPage + '/', elginPage + '?campaign=other', elginPage + '-unknown']) {
    const badPath = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...httpElginView, page } });
    assert.equal(badPath.statusCode, 400, 'The approved analytics path is exact and carries no query or arbitrary variant.');
  }
  for (const payload of [httpElginView, httpElginClick]) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: openingRemoteAddress, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, true);
  }
  const httpFootballView = { ...event(), page: footballPage, campaign: 'private_football_http' };
  const httpFootballClick = { ...event('cta_click'), page: footballPage };
  for (const page of [footballPage + '/', footballPage + '/index.html', footballPage + '/private-child',
    footballPage + '-other', footballPage + '?secret=hidden']) {
    const rejected = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...httpFootballView, page } });
    assert.equal(rejected.statusCode, 400);
  }
  const foreignFootball = await app.inject({ method: 'POST', url: publicRoute,
    headers: { ...headers, origin: 'https://chicagoshots.com.example.invalid' }, payload: httpFootballView });
  assert.equal(foreignFootball.statusCode, 403);
  const privateFootball = await app.inject({ method: 'POST', url: publicRoute,
    headers, payload: { ...httpFootballView, customerEmail: 'not-recorded@example.invalid' } });
  assert.equal(privateFootball.statusCode, 400);
  for (const [payload, recorded] of [[httpFootballView, true], [httpFootballClick, true], [httpFootballClick, false]] as const) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: openingRemoteAddress, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, recorded);
    assert.equal(accepted.json().football_coverage, undefined);
  }
  const httpBasketballView = { ...event(), page: basketballPage, campaign: 'private_basketball_http' };
  const httpBasketballClick = { ...event('cta_click'), page: basketballPage };
  for (const page of [basketballPage + '/', basketballPage + '/index.html', basketballPage + '/private-child',
    basketballPage + '-other', basketballPage + '?secret=hidden']) {
    const rejected = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...httpBasketballView, page } });
    assert.equal(rejected.statusCode, 400, 'Only the exact normalized basketball event page is accepted.');
  }
  const foreignBasketball = await app.inject({ method: 'POST', url: publicRoute,
    headers: { ...headers, origin: 'https://chicagoshots.com.example.invalid' }, payload: httpBasketballView });
  assert.equal(foreignBasketball.statusCode, 403);
  const privateBasketball = await app.inject({ method: 'POST', url: publicRoute,
    headers, payload: { ...httpBasketballView, customerEmail: 'not-recorded@example.invalid' } });
  assert.equal(privateBasketball.statusCode, 400);
  const optOutBasketball = await app.inject({ method: 'POST', url: publicRoute,
    headers: { ...headers, dnt: '1' }, payload: httpBasketballView });
  assert.equal(optOutBasketball.statusCode, 202);
  assert.equal(optOutBasketball.json().recorded, false);
  for (const [payload, recorded] of [[httpBasketballView, true], [httpBasketballClick, true], [httpBasketballClick, false]] as const) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: openingRemoteAddress, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, recorded);
    assert.equal(accepted.json().basketball_coverage, undefined);
  }
  const httpBingEvents = (['page_view', 'cta_click', 'inquiry_start', 'inquiry_submit'] as const).map(signal => ({
    ...event(signal), page: requestPage, source: 'bing', campaign: 'private_bing_http',
  }));
  const rejectedReferrer = await app.inject({
    method: 'POST', url: publicRoute, headers, payload: { ...httpBingEvents[0], referrer_url: 'https://www.bing.com/search?q=private' },
  });
  assert.equal(rejectedReferrer.statusCode, 400, 'The analytics endpoint accepts only a source label, not a referrer URL.');
  for (const payload of httpBingEvents) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.headers['cache-control'], 'no-store');
    assert.deepEqual(accepted.json(), { ok: true, recorded: true, duplicate: false });
  }
  const httpCampaignEvents = (['page_view', 'cta_click', 'inquiry_start', 'inquiry_submit'] as const).map(signal => ({
    ...event(signal), page: signal === 'inquiry_start' || signal === 'inquiry_submit' ? requestPage : '/',
    source: 'instagram', campaign: routeCampaign.attributionTag,
  }));
  for (const payload of httpCampaignEvents) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, payload });
    assert.equal(accepted.statusCode, 202);
    assert.deepEqual(accepted.json(), { ok: true, recorded: true, duplicate: false });
  }
  const beforeRequestHttp = await websiteMetrics(file);
  for (const page of ['/request/', '/request/index.html', '/request/child', '/request-more',
    '/Request', '/request?private=hidden', 'https://chicagoshots.com/request']) {
    const rejected = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...requestEvents[0], page } });
    assert.equal(rejected.statusCode, 400, 'Only the exact normalized quote event page is accepted.');
  }
  const privateRequest = await app.inject({ method: 'POST', url: publicRoute, headers,
    payload: { ...requestEvents[0], customerEmail: 'not-recorded@example.invalid' } });
  assert.equal(privateRequest.statusCode, 400);
  for (const payload of requestEvents) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: openingRemoteAddress, payload });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.headers['cache-control'], 'no-store');
    assert.deepEqual(accepted.json(), { ok: true, recorded: true, duplicate: false });
  }
  const duplicate = { ...event(), page: '/sports' };
  for (let count = 0; count < 300; count++) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: '192.0.2.11', payload: duplicate });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, count === 0);
  }
  const limitedPost = await app.inject({ method: 'POST', url: publicRoute, headers, remoteAddress: '192.0.2.11', payload: duplicate });
  assert.equal(limitedPost.statusCode, 429);
  for (const authorization of ['fixture-owner', 'fixture-member']) {
    const readable = await app.inject({ method: 'GET', url: privateRoute, headers: { authorization } });
    assert.equal(readable.statusCode, 200);
    assert.equal(readable.headers['cache-control'], 'no-store');
    assert.equal(readable.json().measurement_state, 'ready');
    assert.deepEqual(readable.json().source_activity.bing,
      { page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1 });
    assert.equal(readable.json().activity?.timeZone, 'UTC');
    assert.deepEqual(readable.json().sports_page, { page_views: 1, cta_clicks: 0, at_capacity: false });
    assert.deepEqual(readable.json().sports_opening, { home_views: 1, clicks: 1, at_capacity: false });
    assert.deepEqual(readable.json().elgin_film, { page_views: 1, cta_clicks: 1, at_capacity: false });
    assert.deepEqual(readable.json().football_coverage, { page_views: 1, cta_clicks: 1, at_capacity: false });
    assert.deepEqual(readable.json().basketball_coverage, { page_views: 1, cta_clicks: 1, at_capacity: false });
    assert.deepEqual([readable.json().page_views, readable.json().inquiry_starts, readable.json().inquiry_submissions],
      [beforeRequestHttp.page_views + 2, beforeRequestHttp.inquiry_starts + 1, beforeRequestHttp.inquiry_submissions + 1]);
    assert.deepEqual(readable.json().campaign_activity, [{
      campaignId: routeCampaign.id, page_views: 1, cta_clicks: 1, inquiry_starts: 1, inquiry_submissions: 1,
    }], 'The owner metrics route joins events to the exact current saved campaign tag.');
    assert.ok(readable.json().unlinked_campaign_activity.items.some(row => row.campaignTag === 'private_bing_http'
      && row.reason === 'unlinked' && row.page_views === 1 && row.cta_clicks === 1
      && row.inquiry_starts === 1 && row.inquiry_submissions === 1),
      'The authorized metrics route exposes only sanitized aggregate diagnostics for tags without a saved plan.');
    assert.ok(!readable.body.includes(routeCampaign.attributionTag), 'A uniquely linked saved tag stays inside campaign attribution results.');
    for (const rawEvent of [duplicate, httpOpeningView, httpOpeningClick, httpElginView, httpElginClick,
      httpFootballView, httpFootballClick, httpBasketballView, httpBasketballClick, ...requestEvents, ...httpBingEvents, ...httpCampaignEvents]) {
      assert.ok(!readable.body.includes(rawEvent.id) && !readable.body.includes(rawEvent.session));
    }
    assert.ok(!readable.body.includes('not-recorded@example.invalid') && !readable.body.includes('https://www.bing.com'));
    assert.equal('events' in readable.json(), false);
  }
  await writeFile(file, 'corrupt fixture');
  const unavailable = await app.inject({ method: 'GET', url: privateRoute, headers: { authorization: 'fixture-owner' } });
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().activity, undefined);
  assert.equal(unavailable.json().source_activity, undefined);
  assert.equal(unavailable.json().sports_page, undefined);
  assert.equal(unavailable.json().sports_opening, undefined);
  assert.equal(unavailable.json().elgin_film, undefined);
  assert.equal(unavailable.json().football_coverage, undefined);
  assert.equal(await readFile(file, 'utf8'), 'corrupt fixture');

  console.log('PASS website metrics verified snapshot, completed UTC activity, legacy totals, privacy, limits, and access.');
} finally {
  fs.open = originalOpen;
  syncBuiltinESMExports();
  await app.close();
  if (priorFile === undefined) delete process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE;
  else process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE = priorFile;
  if (dirname(resolve(dir)) === base) await rm(dir, { recursive: true, force: true });
}
