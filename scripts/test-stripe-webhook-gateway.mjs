/** Probe the actual gateway with a disposable loopback Stripe-receipt fixture. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { createServer, request as sendRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const route = '/billing/stripe/webhook';
const canonicalHost = 'app.phantomforce.online';
const fixtureSigningMaterial = 'disposable-loopback-stripe-signing-fixture';
const originalBody = Buffer.from('{ "type" : "invoice.paid",\r\n "note":"café 東京" }\n', 'utf8');
const redirectBody = Buffer.from('{"type":"fixture.redirect"}');
const seen = [];
function signatureFor(bytes) {
  const timestamp = '1797120000';
  const mac = createHmac('sha256', fixtureSigningMaterial).update(timestamp + '.').update(bytes).digest('hex');
  return 't=' + timestamp + ',v1=' + mac;
}

const api = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  seen.push({ path: req.url, method: req.method, headers: req.headers, bytes });
  if (bytes.equals(redirectBody)) {
    res.writeHead(307, { location: '/must-not-follow' });
    res.end();
    return;
  }
  const verified = req.url === route && req.method === 'POST'
    && req.headers['stripe-signature'] === signatureFor(bytes);
  res.writeHead(verified ? 200 : 400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ synthetic: true, verified }));
});
api.listen(0, '127.0.0.1');
await once(api, 'listening');
const reserve = createServer();
reserve.listen(0, '127.0.0.1');
await once(reserve, 'listening');
const port = reserve.address().port;
await new Promise(done => reserve.close(done));

const root = await mkdtemp(path.join(tmpdir(), 'pf-stripe-webhook-gateway-'));
const gateway = spawn(process.execPath, ['ops/admin-live/admin-static-server.mjs', '--root', root, '--host', '127.0.0.1', '--port', String(port), '--api', 'http://127.0.0.1:' + api.address().port], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const exited = once(gateway, 'exit');
let output = '';
function viaGateway({ method = 'POST', url = route, host = canonicalHost, body, chunked = false, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = sendRequest({
      hostname: '127.0.0.1', port, method, path: url, signal: AbortSignal.timeout(6000),
      headers: {
        host, ...(chunked ? { 'transfer-encoding': 'chunked' } : body ? { 'content-length': body.length } : {}), ...headers,
      },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: response.headers });
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    if (chunked) {
      request.write(body.subarray(0, 7));
      request.end(body.subarray(7));
    } else request.end(body);
  });
}
try {
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Fixture gateway startup timed out')), 10000);
    gateway.once('error', error => { clearTimeout(deadline); reject(error); });
    gateway.stdout.on('data', data => {
      output += data;
      if (output.includes('phantomforce-admin-static serving')) { clearTimeout(deadline); resolve(); }
    });
    gateway.stderr.on('data', data => { output += data; });
  });
  const signedHeaders = { 'content-type': 'application/json', 'stripe-signature': signatureFor(originalBody) };
  const valid = await viaGateway({ body: originalBody, headers: { ...signedHeaders, authorization: 'Bearer synthetic-browser', cookie: 'session=synthetic' } });
  assert.equal(valid.status, 200);
  assert.deepEqual(JSON.parse(valid.text), { synthetic: true, verified: true });
  assert.equal(valid.headers['cache-control'], 'no-store');
  assert.equal(seen.length, 1, 'One webhook delivery forwards once');
  assert.deepEqual(seen[0].bytes, originalBody, 'Request body preserves whitespace, CRLF, UTF-8, and raw bytes');
  assert.equal(seen[0].headers['stripe-signature'], signedHeaders['stripe-signature'], 'Stripe signature is forwarded unchanged');
  assert.equal(seen[0].headers['x-forwarded-host'], canonicalHost);
  assert.equal(seen[0].headers.authorization, undefined, 'Caller credentials are not forwarded');
  assert.equal(seen[0].headers.cookie, undefined, 'Caller cookies are not forwarded');
  const chunked = await viaGateway({ body: originalBody, chunked: true, headers: signedHeaders });
  assert.equal(chunked.status, 200);
  assert.deepEqual(seen[1].bytes, originalBody, 'Changing transport framing preserves signed bytes');
  assert.equal(seen[1].headers['transfer-encoding'], undefined, 'Hop-by-hop chunk framing is not forwarded');

  const noSignature = await viaGateway({ body: originalBody, headers: { 'content-type': 'application/json' } });
  assert.equal(noSignature.status, 400);
  assert.deepEqual(JSON.parse(noSignature.text), { synthetic: true, verified: false });
  assert.equal(seen.length, 3, 'Missing signature reaches the native verifier and is rejected there');
  const tampered = await viaGateway({ body: Buffer.from('{}'), headers: signedHeaders });
  assert.equal(tampered.status, 400);
  assert.equal(seen.length, 4);

  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']) {
    assert.equal((await viaGateway({ method })).status, 403, method + ' is not relayed');
  }
  for (const url of [route + '/', route + '?test=true', '/billing/stripe/Webhook', '/billing/stripe/%77ebhook', '/billing/webhook']) {
    assert.equal((await viaGateway({ url, body: originalBody, headers: signedHeaders })).status, 403, url + ' is not relayed');
  }
  for (const host of ['admin.phantomforce.online', 'example.invalid', canonicalHost + '.example.invalid', canonicalHost + ':8443']) {
    const alternate = await viaGateway({ host, body: originalBody, headers: { ...signedHeaders, 'x-forwarded-host': canonicalHost } });
    assert.equal(alternate.status, 403, host + ' cannot opt in with a forwarded host header');
  }
  assert.equal(seen.length, 4, 'Denied routes and methods never reach the native API');

  const oversized = await viaGateway({ body: Buffer.alloc(1024 * 1024 + 1), headers: { 'content-type': 'application/json' } });
  assert.equal(oversized.status, 413);
  const oversizedChunked = await viaGateway({ body: Buffer.alloc(1024 * 1024 + 1), chunked: true, headers: { 'content-type': 'application/json' } });
  assert.equal(oversizedChunked.status, 413);
  assert.equal(seen.length, 4, 'The 1 MiB callback limit applies before any native forwarding');

  const redirect = await viaGateway({ body: redirectBody, headers: { ...signedHeaders, 'stripe-signature': signatureFor(redirectBody) } });
  assert.equal(redirect.status, 502);
  assert.equal(seen.length, 5, 'A callback cannot forward its body again via an upstream redirect or retry');
  assert.equal(seen.at(-1).path, route);
  assert(!output.includes(signedHeaders['stripe-signature']) && !output.includes('café 東京'), 'Gateway logs exclude signature and body');
  console.log('Stripe webhook gateway passed (actual gateway HTTP, exact route and host, signed raw bytes, body limit, no redirect or retry).');
} finally {
  gateway.kill();
  await exited;
  api.closeAllConnections();
  await new Promise(done => api.close(done));
  await rmdir(root).catch(() => {});
}
