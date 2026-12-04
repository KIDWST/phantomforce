import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Actual access gate with synthetic account endpoints and a small DOM fixture.
// No real link, account, browser storage, email or provider is used.
const source = readFileSync(new URL('../app/js/account-access-gate.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\s*/gmu, '').replace(/^export /gmu, '');
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const flush = async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); };
const token = 'S'.repeat(43);
function fixture(address) {
  let url = new URL(address), auth = { databaseAuthEnabled: true, databaseReachable: true, customerAuthEnabled: true };
  const calls = [], timers = [], replacements = [];
  const node = extra => ({ disabled: false, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {}, focus() {}, ...extra });
  const card = {
    html: '', controls: [], form: null,
    set innerHTML(value) {
      this.html = value;
      const mode = /data-auth-form="([^"]+)"/u.exec(value)?.[1];
      this.form = mode ? node({ mode, fields: { name: 'Synthetic teammate', password: 'synthetic-password', token } }) : null;
      this.error = node({ hidden: true, textContent: '' });
      this.modes = [...value.matchAll(/data-auth-mode="([^"]+)"/gu)].map(match => node({ dataset: { authMode: match[1] } }));
      this.access = [...value.matchAll(/data-auth-access="([^"]+)"/gu)].map(match => node({ dataset: { authAccess: match[1] } }));
    },
    get innerHTML() { return this.html; },
    querySelectorAll(selector) { return selector === '[data-auth-mode]' ? this.modes : selector === '[data-auth-access]' ? this.access : []; },
    querySelector(selector) { return selector === '[data-auth-form]' ? this.form : selector === '[data-db-error]' ? this.error : null; },
  };
  const gate = { hidden: false };
  const history = { replaceState(_state, _title, next) { replacements.push(next); url = new URL(next, url); } };
  const location = { get href() { return url.href; }, get search() { return url.search; }, get hash() { return url.hash; } };
  const context = vm.createContext({ URL, URLSearchParams, WeakMap, location, history,
    window: { location, history, setTimeout: fn => { timers.push(fn); } },
    FormData: class { constructor(form) { this.fields = form.fields; } get(key) { return this.fields[key] || ''; } },
    ctx: {}, session: { clear() { calls.push({ kind: 'clear-session' }); } },
    fetchAuthConfig: async () => { calls.push({ kind: 'config', url: url.href }); if (auth instanceof Error) throw auth; return auth; },
    databaseAcceptInvitation: async (received, body) => { calls.push({ kind: 'accept', token: received, body }); return { ok: true }; },
    databaseResetPassword: async (received, password) => { calls.push({ kind: 'reset', token: received, password }); return { ok: true }; },
  });
  vm.runInContext(source, context, { filename: 'account-access-gate.js' });
  const mount = () => context.mountAccountAccessGate({ card, gate, required: true, onEnter() {}, workspaceProfileChoices: () => '', normalizeWorkspaceProfile: value => value, saveWorkspaceProfile() {} });
  return { card, calls, timers, replacements, context, mount, setAuth: value => { auth = value; }, get url() { return url; },
    submit: async () => { await card.form.onsubmit({ preventDefault() {} }); await flush(); } };
}

{
  const f = fixture(`https://app.phantomforce.online/app/?keep=yes#invite_token=${token}`);
  f.mount();
  equal(f.url.href, 'https://app.phantomforce.online/app/?keep=yes', 'Fragment token is scrubbed synchronously before the first auth request');
  equal(f.calls[0].url, f.url.href, 'Auth request sees only the scrubbed document URL');
  await flush();
  equal(f.card.form.mode, 'invite', 'Generated fragment links enter the actual invitation form');
  equal(f.card.innerHTML.includes(token), false, 'Invitation token is never rendered into the DOM');
  await f.submit();
  equal(f.calls.filter(row => row.kind === 'accept').map(row => row.token), [token], 'Only the explicit acceptance POST receives the token');
  equal(f.card.form.mode, 'signin', 'Acceptance returns to sign-in, without creating a session');
  f.mount(); await flush();
  equal(f.card.form.mode, 'signin', 'Consumed invitation is not retained by a later gate mount');
}
{
  const f = fixture(`https://app.phantomforce.online/app/#invite_token=${token}`);
  f.setAuth(new Error('synthetic offline'));
  f.mount(); await flush();
  equal(f.url.hash, '', 'A failed auth configuration fetch still leaves no token in the URL');
  equal(f.timers.length, 1, 'Unavailable auth schedules the existing bounded retry');
  f.setAuth({ databaseAuthEnabled: true, customerAuthEnabled: true });
  f.timers.shift()(); await flush();
  equal(f.card.form.mode, 'invite', 'Card-scoped memory retains the invitation across an auth-fetch retry');
  f.card.modes.find(item => item.dataset.authMode === 'signin').onclick();
  f.mount(); await flush();
  equal(f.card.form.mode, 'signin', 'Explicit cancellation forgets the invitation');
}
{
  const f = fixture(`https://app.phantomforce.online/app/?invitation_token=${token}&keep=yes#page/dashboard`);
  f.mount(); await flush();
  equal(f.url.href, 'https://app.phantomforce.online/app/?keep=yes#page/dashboard', 'Legacy invitation queries scrub their token and preserve the destination');
  equal(f.card.form.mode, 'invite', 'Previously shared query links retain their behavior');
}
{
  const f = fixture(`https://app.phantomforce.online/app/#invite_token=${token}`);
  const existing = { sessionId: 'synthetic-existing-session', userId: 'synthetic-existing-user' };
  f.context.ctx.session = existing;
  f.context.captureGateLinkTokens(f.card); // Actual boot captures before session resolution.
  f.mount(); await flush();
  equal(f.card.form.mode, 'invite', 'Boot-captured credentials transfer into the same actual gate');
  f.context.databaseAcceptInvitation = async () => { throw new Error('synthetic revoked invitation'); };
  await f.submit();
  equal(f.context.ctx.session, existing, 'A declined invitation never signs an existing verified account out');
  equal(f.calls.filter(row => row.kind === 'clear-session').length, 0, 'No session-clear side effect is hidden in failed invite handling');
  equal(f.card.error.textContent, 'synthetic revoked invitation', 'A declined link remains an actionable form error');
}
{
  const f = fixture(`https://app.phantomforce.online/app/?reset_token=${token}`);
  f.mount(); await flush();
  equal(f.url.search, '', 'Reset tokens also leave the URL before auth fetch');
  equal(f.card.form.mode, 'reset-pass', 'Existing reset links retain their form');
  await f.submit();
  equal(f.calls.filter(row => row.kind === 'reset').map(row => row.token), [token], 'Reset submission retains its exact token');
  f.mount(); await flush(); equal(f.card.form.mode, 'signin', 'Consumed reset token is forgotten');
}
{
  const f = fixture('https://app.phantomforce.online/app/?access=admin#page/relationships');
  f.mount(); await flush();
  equal(f.url.hash, '#page/relationships', 'Ordinary application route fragments remain untouched');
  equal(f.replacements.length, 0, 'Ordinary visits do not rewrite browser history');
}
{
  const f = fixture('https://app.phantomforce.online/app/#invite_token=' + 'x'.repeat(201));
  f.mount(); await flush();
  equal(f.card.form.mode, 'signin', 'Oversized link input never becomes an invitation credential');
  equal(f.url.hash, '', 'Oversized token-shaped input is removed from the URL');
}
console.log(`Invitation access gate: ${checks} PASS`);
