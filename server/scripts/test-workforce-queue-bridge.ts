/* Actual HTTP/work-graph DTO -> browser client. Synthetic DB authority only;
 * production stores live exclusively in this test's new OS-temp directory. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { AccessSession } from '../src/access/session.js';
import { createWorkforceAuthority } from '../src/workforce/workforce-authority.js';
import { registerWorkforceRoutes } from '../src/workforce/workforce-routes.js';

const clientUrl = new URL('../../app/js/workforce-client.js', import.meta.url).href;
const { createWorkforceClient, parseWorkforceHeartbeat } = await import(clientUrl);
const root = await mkdtemp(join(tmpdir(), 'phantomforce-queue-bridge-'));
const tenant = 'queue-real-http', sessionId = 'synthetic-queue-session', token = 'synthetic-queue-token';
let role = 'owner', calls = 0, checks = 0;
const check = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
function login(): AccessSession { return { id: 'db:' + sessionId, userId: 'queue-owner', authSessionId: sessionId, label: 'Synthetic owner', role: 'client', canManageAccess: false, memberships: [{ orgId: tenant, orgName: 'Synthetic', role }] } as AccessSession; }
const authority = createWorkforceAuthority({ loadLogin: async () => login(), loadEnablingUser: async () => ({ userId: 'queue-owner', tenantId: tenant, role, canWrite: true }) });
const app = Fastify({ logger: false });
registerWorkforceRoutes(app, { graphRoot: root, authority, authorize(request, reply) { if (request.headers.authorization === 'Bearer ' + token) return login(); reply.code(401).send({ ok: false }); return undefined; } });
const headers = { authorization: 'Bearer ' + token, 'x-phantomforce-business': tenant, origin: 'https://app.phantomforce.online', 'content-type': 'application/json' };
const identity = {}, client = createWorkforceClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => token, getSessionId: () => sessionId, getIdentity: () => identity, eventTarget: new EventTarget(), fetcher: async (path: string, init: RequestInit) => {
  calls++; const outgoing = new Headers(init.headers); check(outgoing.get('x-phantomforce-business'), tenant); check(outgoing.get('x-phantomforce-session'), sessionId);
  const response = await app.inject({ method: init.method as 'GET' | 'POST', url: path, headers: { ...Object.fromEntries(outgoing), ...(init.method === 'POST' ? { origin: headers.origin } : {}) }, ...(init.body ? { payload: String(init.body) } : {}) });
  return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
} });
async function propose(key: string, action: unknown) { const response = await app.inject({ method: 'POST', url: '/api/workforce/actions', headers, payload: { action, idempotency_key: key } }); check(response.statusCode, 200); return response.json().action; }
try {
  const empty = await client.heartbeat(); check(empty.needsYou.length, 0); check(empty.inMotion.length, 0); check(empty.verified.length, 0); check(empty.openTaskCount, 0);
  const task = await propose('queue:task', { type: 'task.create', proposedBy: 'user', rationale: 'Create an internal follow-up.', policy: { surface: 'internal', reversible: true, requiresApproval: false }, payload: { title: 'Actual test follow-up', priority: 'high' } });
  check(task.status, 'verified_complete');
  const draft = await propose('queue:draft', { type: 'email.draft', proposedBy: 'ai', rationale: 'Review this internal draft.', policy: { surface: 'internal', reversible: true, requiresApproval: true }, payload: { to: ['synthetic@example.test'], subject: 'Synthetic reviewed proposal', body: 'Synthetic content only' } });
  const pending = await client.heartbeat(); check(pending.needsYou[0].id, draft.id); check(pending.safeBulkCount, 1); check(pending.openTaskCount, 1); check(pending.verified[0].receipt.id, task.receipt.id);
  const reviewed = await client.action(draft.id); check(reviewed.payload.subject, 'Synthetic reviewed proposal');
  const result = await client.decide(reviewed, 'approve'); check(result.status, 'verified_complete'); check(result.receipt.artifactType, 'email_draft'); check(result.receipt.actionId, draft.id);
  const complete = await client.heartbeat(); check(complete.needsYou.length, 0); check(complete.inMotion.length, 0); check(complete.verified.length, 2); check(complete.openTaskCount, 1);
  const external = await propose('queue:external', { type: 'email.send', proposedBy: 'ai', rationale: 'External proposal remains unexecuted.', policy: { surface: 'external', reversible: false, requiresApproval: true }, payload: { to: ['synthetic@example.test'], subject: 'Never sent', body: 'No provider called' } });
  const externalView = await client.heartbeat(); check(externalView.safeBulkCount, 0); check(externalView.canApproveAllSafe, false); check(externalView.needsYou[0].id, external.id);
  const externalReview = await client.action(external.id), before = calls; await assert.rejects(client.decide(externalReview, 'approve')); checks++; check(calls, before);
  const raw = await app.inject({ method: 'GET', url: '/api/workforce/heartbeat', headers }); check(raw.statusCode, 200); check(parseWorkforceHeartbeat(raw.json(), tenant).needsYou[0].id, external.id);
  const wrong = await app.inject({ method: 'GET', url: '/api/workforce/heartbeat', headers: { ...headers, 'x-phantomforce-business': 'other-workspace' } }); check(wrong.statusCode, 403);
  role = 'member'; const read = await client.heartbeat(); check(read.openTaskCount, 1);
  const denied = await app.inject({ method: 'POST', url: '/api/workforce/actions/' + external.id + '/decision', headers, payload: { decision: 'reject' } }); check(denied.statusCode, 403);
  console.log(JSON.stringify({ ok: true, suite: 'workforce-queue-real-http-bridge', checks, providerCalls: 0 }));
} finally { client.destroy(); await app.close(); await rm(root, { recursive: true, force: true }); }
