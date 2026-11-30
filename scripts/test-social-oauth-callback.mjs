import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html = readFileSync(new URL('../app/social-callback.html', import.meta.url), 'utf8'), script = html.match(/<script>([\s\S]*?)<\/script>/u)?.[1];
assert.ok(script, 'Actual static relay script is present');
const state = 'S'.repeat(43), code = 'synthetic-generic-social-code-DO-NOT-PERSIST'; let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; }, equal = (left, right, label) => { assert.deepEqual(left, right, label); checks++; };
function run(search, { host = 'app.phantomforce.online', opener = true, hash = '#ignored' } = {}) {
  const posts = [], history = [], location = { hostname: host, origin: ['localhost','127.0.0.1'].includes(host) ? 'http://' + host + ':45123' : 'https://' + host, pathname: '/app/social-callback.html', search, hash }; let external = 0, persistence = 0;
  const context = { URLSearchParams, location, history: { replaceState(_value, _title, path) { history.push(path); location.search = ''; location.hash = ''; } }, window: { opener: opener ? { postMessage(data, target) { assert.equal(location.search, ''); assert.equal(location.hash, ''); posts.push({ data: JSON.parse(JSON.stringify(data)), target }); } } : null }, fetch() { external++; throw Error('Forbidden provider exchange'); } };
  for (const name of ['localStorage','sessionStorage']) Object.defineProperty(context, name, { get() { persistence++; throw Error('Forbidden persistence'); } });
  vm.runInNewContext(script, context);
  return { posts, history, location, external, persistence };
}
{
  const result = run(`?state=${state}&code=${code}`);
  equal(result.history, ['/app/social-callback.html'], 'Query and fragment are erased before any relay');
  equal(result.posts.map(row => row.target), ['https://app.phantomforce.online','https://admin.phantomforce.online'], 'Only fixed trusted opener origins are targeted');
  equal(result.posts[0].data, { protocol: 'phantomforce.generic-social-oauth.v1', type: 'authorization_response', state, code }, 'Generic social relay uses a distinct protocol and minimum callback fields');
  check(result.external === 0 && result.persistence === 0, 'Static callback performs no exchange, provider fetch or browser persistence');
}
for (const host of ['localhost','127.0.0.1']) { const result = run(`?state=${state}&code=${code}`, { host }); check(result.posts.length === 3 && result.posts[2].target === result.location.origin, 'Only explicit loopback fixture origin is additionally permitted'); }
for (const search of [
  '', `?state=${state}`, `?state=bad&code=${code}`, `?state=${state}&state=${state}&code=${code}`, `?state=${state}&code=${code}&code=another`,
  `?state=${state}&code=${code}&error=access_denied`, `?state=${state}&error=access_denied&error=another`, `?state=${state}&code=${'a'.repeat(8193)}`,
  `?state=${state}&code=has%20spaces`, `?state=${state}&error=%3Cscript%3E`, `?state=${'S'.repeat(44)}&code=${code}`,
]) { const result = run(search); check(result.posts.length === 0 && result.location.search === '' && result.location.hash === '', 'Malformed/ambiguous callback is erased without being forwarded'); }
{
  const result = run(`?state=${state}&error=access_denied&error_description=PRIVATE_PROVIDER_DETAIL`); equal(result.posts[0].data, { protocol: 'phantomforce.generic-social-oauth.v1', type: 'authorization_response', state, error: 'access_denied' }, 'Provider descriptions are never copied into a callback message');
}
{
  const result = run(`?state=${state}&code=${code}&opener_origin=https%3A%2F%2Fattacker.test`); check(result.posts.every(row => row.target !== 'https://attacker.test' && row.target !== '*'), 'Request parameters cannot choose an opener origin');
}
{
  const result = run(`?state=${state}&code=${code}`, { opener: false }); check(result.posts.length === 0 && result.location.search === '', 'A direct callback visit clears its code and requires the original opener');
}
{
  const result = run(`?state=${state}`, { hash: '#access_token=synthetic-token' }); check(result.posts.length === 0 && result.location.hash === '', 'Implicit token fragments are erased and never treated as authorization codes');
}
check(!/<(?:link|img|iframe)\b|<script\b[^>]*\bsrc=/iu.test(html), 'Callback has no third-party or external assets');
console.log(JSON.stringify({ ok: true, suite: 'social-callback', checks, actualRelay: true, noProviderCalls: true, noStorage: true, queryErasedBeforePost: true }));
