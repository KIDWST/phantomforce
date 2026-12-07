import assert from 'node:assert/strict';
import { createQuickBookingClient, quickBookingEnvelope } from '../app/js/quick-booking.js';
export const tenant = 'client-chicagoshots';
export function bookingFixture(status = 'requested') {
  return { ok: true, tenant_id: tenant, canManage: true, version: 3, state: 'configuration_required', setup: { configured: false }, requestEnabled: true, connection: null, pending: null,
    settings: { enabled: false, calendarId: '', timezone: 'America/Chicago', durationMinutes: 15, bufferMinutes: 15, minNoticeHours: 24, horizonDays: 30, weekly: [{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 1, start: '13:00', end: '17:00' }] },
    calendars: [], bookings: [{ id: 'synthetic-request-1', start: '2026-12-10T16:00:00.000Z', end: '2026-12-10T16:15:00.000Z', timezone: 'America/Chicago', name: 'Synthetic client', email: 'synthetic@example.invalid', phone: '555-0100', projectType: 'Sports or athlete', message: '<img src=x onerror=alert(1)> Actual request context', status, createdAt: '2026-12-06T15:00:00.000Z', providerEventId: status === 'confirmed' ? 'abcde12345' : null, htmlLink: status === 'confirmed' ? 'https://www.google.com/calendar/event?eid=synthetic' : null }],
    counts: { totalBookings: 1, returnedBookings: 1, offset: 0, nextOffset: null } };
}
export async function runQuickBookingClientChecks() {
  let checks = 0;
  const check = (condition, name) => { assert.ok(condition, name); checks++; };
  const rejected = async (work, name) => { await assert.rejects(work); checks++; };
  const clone = value => JSON.parse(JSON.stringify(value));
  let dto = bookingFixture(), view = quickBookingEnvelope(dto, tenant);
  check(view.requestEnabled && view.bookings[0].status === 'requested' && !view.bookings[0].providerEventId, 'request is preserved without pretending calendar confirmation');
  check(view.settings.weekly.length === 2 && view.settings.weekly.every(row => row.weekday === 1), 'split daily availability remains intact');
  check(Object.isFrozen(view) && Object.isFrozen(view.bookings[0]), 'output deeply frozen');
  check(JSON.stringify(dto) === JSON.stringify(bookingFixture()), 'input untouched');
  dto = bookingFixture('confirmed'); delete dto.bookings[0].providerEventId;
  check(quickBookingEnvelope(dto, tenant).bookings[0].status === 'attention', 'unverified confirmed row cannot display booked');
  for (const link of ['javascript:alert(1)', 'https://calendar.google.com.evil.invalid/calendar/event?x=1', 'https://example.invalid/calendar/event', 'https://calendar.google.com@evil.invalid/calendar/event']) {
    dto = bookingFixture('confirmed'); dto.bookings[0].htmlLink = link;
    check(quickBookingEnvelope(dto, tenant).bookings[0].htmlLink === null, 'unsafe provider receipt URL removed');
  }
  dto = bookingFixture('confirmed'); check(quickBookingEnvelope(dto, tenant).bookings[0].htmlLink.startsWith('https://www.google.com/calendar/event'), 'real Google receipt path retained');
  dto = bookingFixture('pending'); dto.bookings[0].providerEventId = 'abcde12345';
  check(quickBookingEnvelope(dto, tenant).bookings[0].providerEventId === null, 'pending record never exposes an internal planned event identity as a receipt');
  for (const mutate of [d => { d.tenant_id = 'foreign'; }, d => { d.settings.timezone = 'not/a/timezone'; }, d => { d.settings.durationMinutes = 5; }, d => { d.settings.bufferMinutes = 61; }, d => { d.settings.minNoticeHours = 0; }, d => { d.settings.horizonDays = 61; }, d => { d.settings.weekly = Array(15).fill(d.settings.weekly[0]); }, d => { d.counts.returnedBookings = 2; }, d => { d.counts.nextOffset = 0; }, d => { d.bookings[0].end = d.bookings[0].start; }, d => { d.bookings[0].status = 'paid'; }]) {
    dto = bookingFixture(); mutate(dto); assert.throws(() => quickBookingEnvelope(dto, tenant)); checks++;
  }
  dto = bookingFixture(); dto.calendars = [{ id: 'x'.repeat(1024), name: 'n'.repeat(300), timezone: 'America/Chicago', accessRole: 'owner' }];
  check(quickBookingEnvelope(dto, tenant).calendars[0].id.length === 1024, 'actual backend calendar field bounds accepted');
  dto.pending = { attemptId: 'attempt', expiresAt: Date.now() + 600000 };
  check(quickBookingEnvelope(dto, tenant).pending.expiresAt.endsWith('Z'), 'native epoch expiry normalized');
  dto.connection = { email: 'synthetic@example.invalid', tokens: { refreshToken: 'NEVER_COPY_SECRET' } }; dto.pending.state = 'NEVER_COPY_STATE'; dto.slotSecret = 'NEVER_COPY_SECRET';
  check(!JSON.stringify(quickBookingEnvelope(dto, tenant)).includes('NEVER_COPY'), 'only contract fields survive normalization');
  function fixture(fetcher) {
    const scope = { tenant, token: 'synthetic-token', session: 'synthetic-session', identity: 'synthetic-owner' }, events = new EventTarget(); let invalidated = 0;
    const client = createQuickBookingClient({ getTenant: () => scope.tenant, getToken: () => scope.token, getSessionId: () => scope.session, getIdentity: () => scope.identity, eventTarget: events, fetcher, onInvalidate: () => invalidated++ });
    return { client, scope, events, invalidated: () => invalidated };
  }
  const calls = [];
  let f = fixture(async (url, init) => { calls.push({ url, init }); return Response.json(bookingFixture()); });
  await f.client.load();
  check(calls.length === 1 && calls[0].init.method === 'GET', 'opening the view makes one metadata GET only');
  check(calls[0].init.headers['x-phantomforce-business'] === tenant && calls[0].init.headers.Authorization === 'Bearer synthetic-token' && calls[0].init.headers['x-phantomforce-session'] === 'synthetic-session', 'native scope headers sent');
  check(calls[0].init.cache === 'no-store' && calls[0].init.redirect === 'error' && calls[0].init.referrerPolicy === 'no-referrer', 'private response transport bounded');
  await f.client.save(clone(bookingFixture().settings), 3);
  check(calls.at(-1).url.endsWith('/settings') && JSON.parse(calls.at(-1).init.body).expectedVersion === 3 && JSON.parse(calls.at(-1).init.body).weekly.length === 2, 'settings require original reviewed revision and preserve split windows');
  await f.client.more(200); check(calls.at(-1).url.endsWith('/bookings?offset=200') && calls.at(-1).init.method === 'GET', 'pagination reads bounded private history');
  await f.client.reconcile(3, 'synthetic-request-1'); check(calls.at(-1).url.endsWith('/reconcile') && JSON.parse(calls.at(-1).init.body).bookingId === 'synthetic-request-1' && JSON.parse(calls.at(-1).init.body).expectedVersion === 3, 'receipt reconciliation identifies original booking and revision');
  assert.throws(() => f.client.more(-1)); checks++; f.client.destroy();
  for (const mutate of [s => s.tenant = 'foreign', s => s.token = 'new-token', s => s.session = 'new-login', s => s.identity = 'revoked-role']) {
    f = fixture(async () => Response.json(bookingFixture())); mutate(f.scope); await rejected(f.client.load(), 'scope change rejects'); check(!f.client.active() && f.invalidated() === 1, 'scope change clears client once');
  }
  for (const type of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
    let finish, signal; f = fixture((url, init) => { signal = init.signal; return new Promise(resolve => finish = resolve); });
    const pending = f.client.load(); f.events.dispatchEvent(new Event(type)); finish(Response.json(bookingFixture())); await rejected(pending); check(signal.aborted, type + ' aborts held response');
  }
  f = fixture(async () => Response.json({ ...bookingFixture(), tenant_id: 'foreign' })); await rejected(f.client.load()); f.client.destroy();
  for (const status of [400, 401, 403, 409, 500]) {
    f = fixture(async () => Response.json({ ok: false, error: 'PRIVATE_TOKEN_SHOULD_NOT_SURFACE' }, { status }));
    try { await f.client.save(bookingFixture().settings, 3); assert.fail(); } catch (error) { check(error.status === status && !error.message.includes('PRIVATE_TOKEN'), 'fixed safe error for ' + status); } f.client.destroy();
  }
  for (const status of [401,403]) {
    let read = false, canceled = false;
    f = fixture(async () => ({ status, ok: false, body: { cancel() { canceled = true; return new Promise(() => {}); }, getReader() { read = true; throw Error('Denial must not read body'); } }, text() { read = true; return new Promise(() => {}); } }));
    const outcome = await Promise.race([f.client.load().then(() => false, error => error.status === status), new Promise(resolve => setTimeout(() => resolve(false),100))]);
    check(outcome && canceled && !read && !f.client.active() && f.invalidated() === 1, 'held legacy denial clears before body or cancellation settles');
    f = fixture(async () => new Response('<html>PRIVATE</html>', { status })); await rejected(f.client.load()); check(!f.client.active() && f.invalidated() === 1, 'HTML legacy denial is authoritative');
  }
  f = fixture(async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))); await rejected(f.client.load()); f.client.destroy();
  f = fixture(async () => Response.json({ ok: true, tenant_id: tenant, version: 4, attemptId: 'attempt', state: 'state', expiresAt: Date.now() + 600000, authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=state&redirect_uri=https%3A%2F%2Fapp.phantomforce.online%2Fapp%2Fgoogle-mailbox-callback.html' }));
  f.events.location = { origin: 'https://admin.phantomforce.online' };
  const started = await f.client.start(3);
  check(started.authorizationUrl.startsWith('https://accounts.google.com/') && started.callbackOrigin === 'https://app.phantomforce.online', 'admin opener accepts the exact registered app callback origin'); f.client.destroy();
  f = fixture(async () => Response.json({ ok: true, tenant_id: tenant, version: 4, attemptId: 'attempt', state: 'state', expiresAt: Date.now() + 600000, authorizationUrl: 'https://evil.invalid/oauth' })); await rejected(f.client.start(3)); f.client.destroy();
  return { ok: true, checks, syntheticOnly: true, providerRequests: 0, realEvents: 0 };
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('/test-quick-booking-client.mjs')) console.log(JSON.stringify(await runQuickBookingClientChecks()));
