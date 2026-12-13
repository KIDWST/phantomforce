/** Actual gateway with a synthetic API: no production service or provider calls. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

let checks = 0;
const check = (condition, label) => { assert.ok(condition, label); checks++; };
const seen = [];
const api = createServer(async (req, res) => {
  let bytes = '';
  for await (const chunk of req) bytes += chunk;
  seen.push({ path: req.url, method: req.method, bytes });
  res.writeHead(req.url.includes('denied') ? 403 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: !req.url.includes('denied'), synthetic: true }));
});
api.listen(0, '127.0.0.1'); await once(api, 'listening');
const reserve = createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
const port = reserve.address().port; await new Promise(done => reserve.close(done));
const root = await mkdtemp(path.join(tmpdir(), 'pf-quick-booking-gateway-'));
await mkdir(path.join(root, 'app')); await writeFile(path.join(root, 'app/index.html'), 'SYNTHETIC_APP');
const child = spawn(process.execPath, ['ops/admin-live/admin-static-server.mjs', '--root', root, '--host', '127.0.0.1', '--port', String(port), '--api', `http://127.0.0.1:${api.address().port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const exited = once(child, 'exit'); let output = '';
try {
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(Error('Fixture gateway startup timed out')), 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('phantomforce-admin-static serving')) { clearTimeout(timer); done(); } });
    child.stderr.on('data', chunk => { output += chunk; });
  });
  const origin = `http://127.0.0.1:${port}`;
  const privacy = response => {
    check(/no-store/.test(response.headers.get('cache-control')), 'Booking responses cannot be cached');
    check(response.headers.get('referrer-policy') === 'no-referrer', 'No booking referrer is forwarded');
    check(response.headers.get('x-content-type-options') === 'nosniff', 'Booking JSON stays JSON');
    check(response.headers.get('x-frame-options') === 'DENY', 'Booking responses cannot be framed');
  };
  for (const route of ['/api/public/chicagoshots/quick-booking', '/api/public/chicagoshots/quick-booking/slots?from=2027-01-02&to=2027-01-03', '/api/business-workspaces/quick-booking', '/api/business-workspaces/quick-booking/denied']) {
    const response = await fetch(origin + route); privacy(response);
    check((await response.json()).synthetic === true, 'Allowed booking routes reach the API rather than a static SPA');
  }
  const syntheticBody = JSON.stringify({ idempotencyKey: 'fixture-only-123', name: 'SYNTHETIC_NAME_ONLY', message: 'SYNTHETIC_PRIVATE_DETAIL' });
  for (const endpoint of ['bookings', 'requests']) {
    const before = seen.length;
    const response = await fetch(origin + '/api/public/chicagoshots/quick-booking/' + endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: syntheticBody });
    privacy(response); await response.arrayBuffer();
    check(seen.length === before + 1 && seen.at(-1).method === 'POST' && seen.at(-1).bytes === syntheticBody, 'Each public write is relayed once with exact original bytes');
  }
  for (const suffix of ['/settings', '/start', '/requests/private', '-other']) {
    const before = seen.length;
    const response = await fetch(origin + '/api/public/chicagoshots/quick-booking' + suffix); await response.arrayBuffer();
    check(seen.length === before, 'Unlisted public paths cannot reach the upstream API');
  }
  for (const route of ['/api/public/chicagoshots/booking-form', '/api/business-workspaces/project-booking', '/api/business-workspaces/project-booking/denied', '/api/business-workspaces/project-intelligence/submissions/fixture', '/api/business-workspaces/project-pricing/denied', '/api/business-workspaces/project-calendar/denied', '/api/business-workspaces/project-handoff/submissions/fixture']) {
    const response = await fetch(origin + route); privacy(response);
    check((await response.json()).synthetic === true, 'Project form paths reach their native API rather than a static SPA');
  }
  for (const route of ['/api/business-workspaces/chicagoshots-sources/contacts?limit=0', '/api/business-workspaces/chicagoshots-sources/deliverables/denied']) {
    const response = await fetch(origin + route);
    privacy(response);
    check((await response.json()).synthetic === true, 'Studio sources reach the native API with the private response headers');
  }
  {
    const before = seen.length;
    const response = await fetch(origin + '/api/public/chicagoshots/booking-form/submissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: syntheticBody });
    privacy(response); await response.arrayBuffer();
    check(seen.length === before + 1 && seen.at(-1).method === 'POST' && seen.at(-1).bytes === syntheticBody, 'The project submission is relayed once with exact original bytes');
  }
  {
    const before = seen.length;
    const route = '/api/public/chicagoshots/booking-form/receipt';
    const lookup = JSON.stringify({ idempotencyKey: '55555555-5555-4555-8555-555555555555' });
    const response = await fetch(origin + route, { method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://chicagoshots.com' }, body: lookup });
    privacy(response); await response.arrayBuffer();
    check(seen.length === before + 1 && seen.at(-1).path === route && seen.at(-1).method === 'POST' &&
      seen.at(-1).bytes === lookup, 'The receipt lookup reaches only the exact API path with its original JSON body');
    check(!output.includes(JSON.parse(lookup).idempotencyKey), 'The gateway does not log the receipt key');
    const oversized = await fetch(origin + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(513) });
    privacy(oversized); await oversized.arrayBuffer();
    check(oversized.status === 413 && seen.length === before + 1, 'The gateway rejects oversized receipt bodies without relaying them');
  }
  for (const suffix of ['/draft', '/publish', '/submissions/private', '/receipt/private', '/receipt-other', '-other']) {
    const before = seen.length;
    const response = await fetch(origin + '/api/public/chicagoshots/booking-form' + suffix); await response.arrayBuffer();
    check(seen.length === before, 'Public project form paths do not expose management or private submissions');
  }
  check(!output.includes('SYNTHETIC_NAME_ONLY') && !output.includes('SYNTHETIC_PRIVATE_DETAIL'), 'The gateway does not log customer booking fields');
  console.log(`PASS quick-booking gateway: ${checks} checks; real isolated HTTP, exact routes, single write relay, private response headers.`);
} finally {
  child.kill(); await exited;
  api.closeAllConnections(); await new Promise(done => api.close(done));
}
