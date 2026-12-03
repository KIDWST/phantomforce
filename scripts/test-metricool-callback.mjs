import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const code = readFileSync(new URL('../app/js/metricool-callback.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../app/metricool-callback.html', import.meta.url), 'utf8');
function fixture(search, { opener = true, throws = false } = {}) {
  const order = [], messages = [], status = { textContent: '' }, origin = 'https://app.phantomforce.online';
  vm.runInNewContext(code, { URLSearchParams, location: { search, origin, pathname: '/app/metricool-callback.html' },
    history: { replaceState(_state, _title, path) { order.push('clear'); assert.equal(path, '/app/metricool-callback.html'); } },
    document: { querySelector: () => status }, window: { opener: opener ? { postMessage(message, target) { order.push('message'); if (throws) throw Error('Closed'); messages.push({ message, target }); } } : null } });
  return { order, messages, status };
}
const state = 's'.repeat(43), valid = '?state=' + state + '&code=synthetic-code';
let f = fixture(valid); assert.deepEqual(f.order, ['clear', 'message']); assert.equal(f.messages[0].target, 'https://app.phantomforce.online'); assert.equal(f.messages[0].message.code, 'synthetic-code'); assert.equal(f.messages[0].message.type, 'phantomforce:metricool:callback');
for (const search of ['', '?state=bad&code=synthetic', '?state=' + state, valid + '&code=second', valid + '&state=' + state, '?state=' + state + '&code=bad%0Acode']) { f = fixture(search); assert.equal(f.messages.length, 0); assert.equal(f.order[0], 'clear'); }
f = fixture(valid, { opener: false }); assert.equal(f.messages.length, 0);
f = fixture(valid, { throws: true }); assert.match(f.status.textContent, /Return to PhantomForce/);
f = fixture('?state=' + state + '&error=access_denied&error_description=private-text'); assert.equal(f.messages[0].message.error, 'authorization_declined'); assert.equal('code' in f.messages[0].message, false); assert(!JSON.stringify(f.messages).includes('private-text'));
assert(html.includes('name="referrer" content="no-referrer"')); assert(html.includes("default-src 'none'; script-src 'self'"));
assert(!/fetch\(|sessionStorage|localStorage|console\./u.test(code));
console.log('PASS Metricool callback strips query before handoff, exact target origin, bounded one-use inputs, duplicate rejection, no-opener/closed/cancel states, no storage/network/logging');
