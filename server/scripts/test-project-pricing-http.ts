import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AccessSession } from '../src/access/session.js';
import { registerProjectPricingRoutes, PROJECT_PRICING_PATH as path } from '../src/business-workspaces/project-pricing-routes.js';
import { createProjectBookingStore } from '../src/business-workspaces/project-booking-storage.js';
import { createProjectBookingService } from '../src/business-workspaces/project-booking-service.js';
import { createProjectPricingStore } from '../src/business-workspaces/project-pricing-storage.js';
import { projectPricingView, projectQuoteView, createProjectPricingClient } from '../../app/js/project-pricing.js';

let checks = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const base = await mkdtemp(join(tmpdir(), 'pf-pricing-http-'));
const root = join(base, 'pricing'), projectRoot = join(base, 'projects'), secret = randomBytes(64).toString('base64url'), now = Date.parse('2026-12-07T12:00:00Z');
let role: 'owner'|'admin'|'member'|'client' = 'owner', entitled = true, loggedIn = true, pricingReads = 0, projectReads = 0, providerCalls = 0;
let revokeAtSend = false, loseWriteAtSend = false, changePricesAtSend = false, removeSourceAtSend: string | null = null, updateSourceAtSend: string | null = null, holdKey = false;
let held!: () => void, release!: () => void;
const encryption = async () => { pricingReads++; if (holdKey) { holdKey = false; held(); await new Promise<void>(resolve => { release = resolve; }); } return { secret, keyId: 'synthetic-key' }; };
const projectEncryption = async () => { projectReads++; return { secret, keyId: 'synthetic-key' }; };
const session: AccessSession = { id: 'db:synthetic-pricing-session', userId: 'synthetic-pricing-owner', authSessionId: 'synthetic-pricing-session', orgId: 'client-chicagoshots', businessTenantId: 'client-chicagoshots', label: 'Synthetic account', role: 'client', canManageAccess: false, memberships: [{ orgId: 'client-chicagoshots', orgName: 'Synthetic ChicagoShots', role: 'owner' }] };
const actor = { tenantId: 'client-chicagoshots' as const, userId: session.userId!, authSessionId: session.authSessionId! };
const load = async () => loggedIn ? { ...structuredClone(session), memberships: [{ orgId: actor.tenantId, orgName: 'Synthetic ChicagoShots', role }] } : undefined;
const bookingStore = createProjectBookingStore({ root: projectRoot, encryption: projectEncryption, now: () => now, authorize: () => true });
const projects = createProjectBookingService({ store: bookingStore, now: () => now });
const pricingStore = createProjectPricingStore({ root, encryption, now: () => now, authorize: () => true });
const app = Fastify({ logger: false });
app.addHook('onSend', async request => {
  if (!request.url.startsWith(path)) return;
  if (revokeAtSend) { revokeAtSend = false; role = 'member'; }
  if (loseWriteAtSend) { loseWriteAtSend = false; entitled = false; }
  if (updateSourceAtSend) { const id = updateSourceAtSend; updateSourceAtSend = null; await projects.stage(actor, id, { expectedVersion: 1, requestId: randomBytes(32).toString('base64url'), stage: 'reviewing' }); }
  if (changePricesAtSend) { changePricesAtSend = false; await pricingStore.transaction(actor, 'draft', async tx => { await tx.save({ ...tx.doc, draft: { ...tx.doc.draft, definition: { ...tx.doc.draft.definition } } }); }); }
  if (removeSourceAtSend) { const id = removeSourceAtSend; removeSourceAtSend = null; await bookingStore.transaction(actor, 'stage', async tx => { await tx.save({ ...tx.doc, submissions: tx.doc.submissions.filter(row => row.id !== id) }); }); }
});
registerProjectPricingRoutes(app, { root, projectRoot, encryption, projectEncryption, now: () => now, authorize(request, reply) { if (request.headers.authorization !== 'Bearer synthetic-auth') { reply.code(401).send({ ok: false, error: 'Sign in required.' }); return undefined; } return structuredClone(session); }, loadCurrentSession: load, canWrite: async () => entitled });
const headers = { origin: 'https://app.phantomforce.online', authorization: 'Bearer synthetic-auth', 'content-type': 'application/json', 'x-phantomforce-business': actor.tenantId, 'x-phantomforce-session': actor.authSessionId };
const selection = { packageId: 'athlete_film', coverageMinutes: 150, extras: [{ addonId: 'extra_filming_hour', quantity: 1 }, { addonId: 'extra_social_cut', quantity: 2 }], locationCount: 1, operatorCount: 1, customScope: false };
const savedFetch = globalThis.fetch;
globalThis.fetch = async () => { providerCalls++; throw new Error('No external requests permitted in pricing fixtures.'); };
const json = (response: Awaited<ReturnType<typeof app.inject>>) => response.json() as any;
try {
  const form = (await projects.publicForm()).form;
  async function seed(key: string) {
    const result = await projects.submit({ idempotencyKey: key, formId: form.formId, formVersion: form.version, formDigest: form.digest, answers: { project_type: 'Sports or athlete', project_brief: 'Private synthetic shoot with a 90-second film and interviews.', name: 'Private fixture client', email: 'private-fixture@example.test' }, website: '', startedAt: now - 10000 });
    assert.ok('submission' in result); return result.submission.id;
  }
  const id = await seed('synthetic-pricing-source-1'), second = await seed('synthetic-pricing-source-2');
  let response = await app.inject({ url: path }); check(response.statusCode === 401, 'anonymous native pricing denied'); check(response.headers['cache-control'] === 'private, no-store', 'anonymous response is private no-store');
  response = await app.inject({ url: path, headers }); let status = projectPricingView(json(response));
  check(response.statusCode === 200 && status.published === null && status.draft.definition.packages.length === 7, 'actual owner parser accepts draft-only default rates');
  check(status.draft.definition.depositPercent === 30 && status.readiness.checkoutAvailable === false, 'proposed deposit is not enabled payment');
  check(response.headers['referrer-policy'] === 'no-referrer' && response.headers.pragma === 'no-cache', 'native privacy headers');
  check(!(await readdir(root)).some(name => name.endsWith('.json')), 'GET status does not publish or initialize custody');
  for (const bad of [{ ...headers, 'x-phantomforce-business': 'client-other' }, { ...headers, 'x-phantomforce-business': '' }]) { response = await app.inject({ url: path, headers: bad }); check(response.statusCode === 403 && !response.body.includes('Athlete photos'), 'foreign or missing workspace denied'); }
  role = 'member'; const reads = pricingReads; response = await app.inject({ url: path, headers }); check(response.statusCode === 403 && pricingReads === reads, 'current member downgrade denied before pricing custody'); role = 'owner';
  entitled = false; response = await app.inject({ url: path, headers }); check(response.statusCode === 200 && json(response).canManage === false, 'current manager read-only access remains readable');
  response = await app.inject({ method: 'POST', url: path + '/publish', headers, payload: { expectedVersion: 0, draftDigest: status.draft.digest, approved: true } }); check(response.statusCode === 403, 'read-only manager cannot approve rates'); entitled = true;
  response = await app.inject({ method: 'POST', url: path + '/draft', headers: { ...headers, origin: 'https://evil.example' }, payload: { expectedVersion: 0, definition: status.draft.definition } }); check(response.statusCode === 403, 'unknown mutation origin denied');
  response = await app.inject({ method: 'POST', url: path + '/draft', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, payload: { expectedVersion: 0, definition: status.draft.definition } }); check(response.statusCode === 403, 'cross-site mutation denied');
  response = await app.inject({ method: 'POST', url: path + '/publish', headers, payload: { expectedVersion: 0, draftDigest: status.draft.digest, approved: false } }); check(response.statusCode === 400, 'explicit owner approval required');
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection } }); check(response.statusCode === 409 && json(response).code === 'PROJECT_PRICING_RATECARD_UNAPPROVED', 'unapproved proposal cannot quote');
  response = await app.inject({ method: 'POST', url: path + '/draft', headers, payload: { expectedVersion: 0, definition: status.draft.definition } }); status = projectPricingView(json(response)); check(response.statusCode === 200 && status.version === 1 && status.published === null, 'actual draft save does not approve');
  response = await app.inject({ method: 'POST', url: path + '/draft', headers, payload: { expectedVersion: 0, definition: status.draft.definition } }); check(response.statusCode === 409, 'stale owner draft CAS rejected');
  response = await app.inject({ method: 'POST', url: path + '/publish', headers, payload: { expectedVersion: status.version, draftDigest: status.draft.digest, approved: true } }); status = projectPricingView(json(response)); check(response.statusCode === 200 && status.published?.rateVersion === 1 && !status.readiness.checkoutAvailable, 'explicit publish approves quotes without activating payment');
  const sourceReads = projectReads;
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection, source: { submissionId: second } } }); check(response.statusCode === 400 && projectReads === sourceReads, 'browser-supplied source/proof carrier rejected before source read');
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection, amountMinor: 1 } }); check(response.statusCode === 400, 'browser cannot choose charged amount');
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + 'x'.repeat(43) + '/quote', headers, payload: { expectedRateVersion: 1, selection } }); check(response.statusCode === 404 && !response.body.includes('private-fixture'), 'unknown source produces no invented quote');
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection } }); const quote = projectQuoteView(json(response).quote, id);
  check(response.statusCode === 200 && quote.totalMinor === 105000 && quote.depositMinor === 31500 && quote.remainingMinor === 73500, 'actual HTTP quote computes exact selected cents');
  check(quote.source.formId === form.formId && quote.source.formVersion === form.version && quote.source.formDigest === form.digest && /^[a-f0-9]{64}$/.test(quote.source.sourceDigest), 'quote identity derived from actual canonical encrypted project source');
  check(!response.body.includes('private-fixture@example.test') && !response.body.includes('Private synthetic shoot') && quote.checkoutAvailable === false, 'quote contains no private brief or payment claim');
  const pricingFile = join(root, (await readdir(root)).find(name => /^project-pricing_.*\.json$/u.test(name))!), bytes = await readFile(pricingFile);
  check(!bytes.toString().includes('Athlete film') && !bytes.toString().includes(quote.id), 'real quote custody is encrypted');
  const replay = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection: { ...selection, extras: [...selection.extras].reverse() } } });
  check(replay.statusCode === 200 && json(replay).quote.id === quote.id && json(replay).replayed && (await readFile(pricingFile)).equals(bytes), 'actual HTTP exact/reordered retry reuses immutable receipt without new write');
  response = await app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection: { ...selection, operatorCount: 2 } } }); check(response.statusCode === 200 && json(response).quote.status === 'manual_review' && json(response).quote.totalMinor === null, 'custom scope does not produce a fake total');
  response = await app.inject({ url: path + '/submissions/' + second + '/quotes', headers }); check(response.statusCode === 200 && json(response).quotes.length === 0 && json(response).source.submissionId === second, 'source-specific history cannot rebind sibling quotes');
  const nativeClient = createProjectPricingClient({ submissionId: id, getTenant: () => actor.tenantId, getToken: () => 'synthetic-auth', getSessionId: () => actor.authSessionId, getIdentity: () => actor.userId, eventTarget: new EventTarget(), fetcher: async (url: string, init: RequestInit = {}) => {
    const result = await app.inject({ method: init.method as 'GET'|'POST' || 'GET', url, headers: { ...headers, ...(init.headers as Record<string, string>) }, ...(init.body ? { payload: String(init.body) } : {}) }); return new Response(result.body, { status: result.statusCode, headers: result.headers as Record<string, string> });
  } });
  const clientStatus = await nativeClient.load(), clientHistory = await nativeClient.quotes();
  check(clientStatus.published?.rateVersion === 1 && clientHistory.quotes.some(row => row.id === quote.id), 'actual owner client accepts real rate and history HTTP DTOs');
  const clientQuote = await nativeClient.quote(selection, 1); check(clientQuote.quote.id === quote.id && clientQuote.quote.depositMinor === 31500, 'actual owner client accepts source-bound quote receipt'); nativeClient.destroy();
  role = 'admin'; response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 200 && json(response).quotes.some((row: { id: string }) => row.id === quote.id), 'current native admin has exact source history access'); role = 'owner';
  entitled = false; response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 200 && json(response).canManage === false && json(response).quotes.some((row: { id: string }) => row.id === quote.id), 'authorized read-only manager keeps source-bound quote history'); entitled = true;
  updateSourceAtSend = id; response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 200 && json(response).quotes.some((row: { id: string }) => row.id === quote.id), 'unrelated owner triage does not rebind or false-fence immutable source history');
  const projectStatus = await projects.status(actor); await projects.pause(actor, projectStatus.version, false);
  response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 200 && json(response).quotes.some((row: { id: string }) => row.id === quote.id), 'pausing new project intake preserves authorized original quote history');
  loseWriteAtSend = true; response = await app.inject({ url: path, headers }); check(response.statusCode === 403 && !response.body.includes('Athlete photos'), 'changed write entitlement at final send withholds mismatched capability view'); entitled = true;
  revokeAtSend = true; response = await app.inject({ url: path, headers }); check(response.statusCode === 403 && !response.body.includes('Athlete photos'), 'role loss at final send withholds owner pricing'); role = 'owner';
  changePricesAtSend = true; response = await app.inject({ url: path, headers }); check(response.statusCode === 409 && json(response).code === 'PROJECT_PRICING_VIEW_CHANGED' && !response.body.includes('Athlete photos'), 'changed final pricing view is not returned as current');
  const sourceSnapshot = await bookingStore.transaction(actor, 'read', tx => structuredClone(tx.doc));
  removeSourceAtSend = id; response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 409 && json(response).code === 'PROJECT_PRICING_VIEW_CHANGED' && !response.body.includes(quote.id), 'source removal at final send withholds saved source quotes');
  await bookingStore.transaction(actor, 'stage', async tx => { await tx.save({ ...tx.doc, submissions: sourceSnapshot.submissions }); });
  let heldSignal!: () => void; const reached = new Promise<void>(resolve => { heldSignal = resolve; }); held = heldSignal; holdKey = true;
  const pending = app.inject({ method: 'POST', url: path + '/submissions/' + id + '/quote', headers, payload: { expectedRateVersion: 1, selection: { ...selection, coverageMinutes: 90, extras: [] } } }); await reached; role = 'member'; release(); response = await pending;
  check(response.statusCode === 403 && !response.body.includes('Private synthetic'), 'held custody admission rechecks source/native role'); role = 'owner';
  loggedIn = false; response = await app.inject({ url: path + '/submissions/' + id + '/quotes', headers }); check(response.statusCode === 403 && !response.body.includes(quote.id), 'revoked native login cannot retrieve quote history');
  check(providerCalls === 0, 'all actual HTTP/client checks make zero provider calls');
  console.log(JSON.stringify({ ok: true, suite: 'project-pricing-http', checks, providerCalls, payments: 0, sourceProof: 'actual canonical reader', ownerBridge: 'actual client and parsers' }));
} finally {
  globalThis.fetch = savedFetch; await app.close();
  const actual = resolve(base); assert.ok(actual.startsWith(resolve(tmpdir())) && basename(actual).startsWith('pf-pricing-http-')); await rm(actual, { recursive: true, force: true });
}
