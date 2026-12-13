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

const base = resolve(tmpdir());
const dir = await mkdtemp(join(base, 'cs-metrics-'));
const file = join(dir, 'events.json'), trendsFile = join(dir, 'trends.json');
const priorFile = process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE;
process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE = file;
const now = new Date('2026-11-06T12:00:00Z');
const event = (signal: ChicagoShotsWebsiteSignal = 'page_view') => ({
  id: randomUUID(), session: randomUUID(), event: signal, page: '/', source: 'direct', campaign: '',
});
const saved = (at: string, signal?: ChicagoShotsWebsiteSignal) => ({ ...event(signal), at });
const document = (events: ReturnType<typeof saved>[]) => JSON.stringify({ version: 1, events });
const app = Fastify();
const originalOpen = fs.open;

try {
  const missing = await websiteMetrics(file, now);
  assert.equal(missing.measurement_state, 'uninitialized');
  assert.equal(missing.activity, null);
  assert.equal(missing.sports_page, null, 'No file means Sports page totals were not measured.');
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
  assert.deepEqual(empty.sports_page, { page_views: 0, cta_clicks: 0, at_capacity: false });
  assert.deepEqual(empty.activity, {
    observedAt: anchor, from: '2026-12-19', through: '2027-01-01', timeZone: 'UTC', atCapacity: false, days: [],
  }, 'An initialized empty file confirms no observed dates.');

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
  assert.equal(await readFile(trendsFile, 'utf8'), serialized, 'Metrics are strictly read-only.');
  const series = await readChicagoShotsWebsiteSeries(trendsFile, at);
  assert.deepEqual(series.days.filter(row => row.date >= '2026-12-19' && row.date <= '2027-01-01')
    .map(({ date, counts }) => ({ date, counts })), measured.activity?.days);
  assert.equal(series.days.at(-1)?.date, '2027-01-02', 'Existing generic analytics still includes the partial current day.');
  const payload = JSON.stringify(measured);
  assert.ok(!payload.includes(firstView.campaign) && events.every(row => !payload.includes(row.id) && !payload.includes(row.session)));

  const limited = Array.from({ length: CHICAGOSHOTS_WEBSITE_LIMITS.events }, (_, index) => ({
    ...sportsClick, id: '00000000-0000-4000-8000-' + index.toString(16).padStart(12, '0'),
  }));
  await writeFile(trendsFile, document(limited));
  const atCapacity = await websiteMetrics(trendsFile, at);
  assert.equal(atCapacity.activity?.atCapacity, true, 'Capacity concerns the whole retained file, even outside activity dates.');
  assert.deepEqual(atCapacity.activity?.days, []);
  assert.deepEqual(atCapacity.sports_page, { page_views: 0, cta_clicks: CHICAGOSHOTS_WEBSITE_LIMITS.events, at_capacity: true });
  await writeFile(trendsFile, document([...limited, firstView]));
  await assert.rejects(websiteMetrics(trendsFile, at), { code: 'CHICAGOSHOTS_WEBSITE_UNAVAILABLE' });
  await writeFile(trendsFile, document([firstView, firstView]));
  await assert.rejects(websiteMetrics(trendsFile, at), { code: 'CHICAGOSHOTS_WEBSITE_UNAVAILABLE' });

  registerChicagoShotsWebsiteRoutes(app, (req, reply) => {
    if (req.headers.authorization === 'fixture-owner' || req.headers.authorization === 'fixture-member') return true;
    reply.code(403).send({ ok: false });
    return false;
  });
  const publicRoute = '/api/public/chicagoshots/website-events';
  const privateRoute = '/phantom-ai/ops/chicagoshots/website-metrics';
  const headers = { origin: 'https://chicagoshots.com', 'user-agent': 'Chrome' };
  assert.equal((await app.inject({ method: 'POST', url: publicRoute, payload: event() })).statusCode, 403);
  for (const authorization of [undefined, 'fixture-other-workspace']) {
    const denied = await app.inject({ method: 'GET', url: privateRoute, headers: authorization ? { authorization } : {} });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.headers['cache-control'], 'no-store');
    assert.equal(denied.json().activity, undefined);
    assert.equal(denied.json().sports_page, undefined);
  }
  const optedOut = await app.inject({ method: 'POST', url: publicRoute, headers: { ...headers, dnt: '1' }, payload: event() });
  assert.equal(optedOut.json().recorded, false);
  const invalid = await app.inject({ method: 'POST', url: publicRoute, headers, payload: { ...event(), secret: 'no' } });
  assert.equal(invalid.statusCode, 400);
  const duplicate = { ...event(), page: '/sports' };
  for (let count = 0; count < 300; count++) {
    const accepted = await app.inject({ method: 'POST', url: publicRoute, headers, payload: duplicate });
    assert.equal(accepted.statusCode, 202);
    assert.equal(accepted.json().recorded, count === 0);
  }
  const limitedPost = await app.inject({ method: 'POST', url: publicRoute, headers, payload: duplicate });
  assert.equal(limitedPost.statusCode, 429);
  for (const authorization of ['fixture-owner', 'fixture-member']) {
    const readable = await app.inject({ method: 'GET', url: privateRoute, headers: { authorization } });
    assert.equal(readable.statusCode, 200);
    assert.equal(readable.headers['cache-control'], 'no-store');
    assert.equal(readable.json().measurement_state, 'ready');
    assert.equal(readable.json().activity?.timeZone, 'UTC');
    assert.deepEqual(readable.json().sports_page, { page_views: 1, cta_clicks: 0, at_capacity: false });
    assert.ok(!readable.body.includes(duplicate.id) && !readable.body.includes(duplicate.session));
    assert.equal('events' in readable.json(), false);
  }
  await writeFile(file, 'corrupt fixture');
  const unavailable = await app.inject({ method: 'GET', url: privateRoute, headers: { authorization: 'fixture-owner' } });
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().activity, undefined);
  assert.equal(unavailable.json().sports_page, undefined);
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
