import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Actual module and handlers, synthetic native identity/fetches, bounded DOM
// fixture. No server, provider, real address, native session or email is used.
const source = readFileSync(new URL('../app/js/organization.js', import.meta.url), 'utf8').replace(/^import[^;]+;\s*/gmu, '').replace(/^export\s+(?=(?:async\s+)?function)/gmu, '');
let checks = 0;
const equal = (actual, expected, message) => { assert.equal(actual, expected, message); checks++; };
const match = (actual, pattern, message) => { assert.match(actual, pattern, message); checks++; };
const absent = (actual, pattern, message) => { assert.doesNotMatch(actual, pattern, message); checks++; };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const response = (http, value) => ({ status: http, ok: http >= 200 && http < 300, json: async () => structuredClone(value) });
class Element {
  constructor(tag = 'div', attributes = {}, parent = null) { this.tag = tag; this.attributes = attributes; this.dataset = {}; for (const [key, value] of Object.entries(attributes)) if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/gu, (_, c) => c.toUpperCase())] = value; this.parent = parent; this.children = []; this.listeners = new Map(); this.isConnected = true; this.value = attributes.value || ''; this.disabled = Object.hasOwn(attributes, 'disabled'); this.checked = Object.hasOwn(attributes, 'checked'); }
  set innerHTML(html) { for (const node of this.querySelectorAll('*')) node.isConnected = false; this.html = html; this.children = []; const stack = [this];
    for (const token of html.matchAll(/<\/?[A-Za-z][^>]*>/gu)) { const text = token[0]; if (text.startsWith('</')) { const name = /^<\/([^ >]+)/u.exec(text)?.[1]; while (stack.length > 1) if (stack.pop().tag === name) break; continue; }
      const tag = /^<([^ >]+)/u.exec(text)[1], attributes = {}; for (const attribute of text.matchAll(/\s([\w-]+)(?:="([^"]*)")?/gu)) attributes[attribute[1]] = attribute[2] || '';
      const parent = stack.at(-1), node = new Element(tag, attributes, parent); parent.children.push(node);
      if (tag === 'option' && parent.tag === 'select' && (!parent.value || Object.hasOwn(attributes, 'selected'))) parent.value = node.value;
      if (!['input', 'br', 'hr', 'img', 'meta', 'link'].includes(tag) && !text.endsWith('/>')) stack.push(node);
    }
  }
  get innerHTML() { return this.html || ''; }
  querySelectorAll(selector) { const nodes = []; const visit = parent => { for (const node of parent.children) { const attribute = /^\[([^=\]]+)(?:="([^"]*)")?\]$/u.exec(selector); if (selector === '*' || attribute && Object.hasOwn(node.attributes, attribute[1]) && (attribute[2] === undefined || node.attributes[attribute[1]] === attribute[2])) nodes.push(node); visit(node); } }; visit(this); return nodes; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, handler) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(handler); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.isConnected = false; for (const node of this.querySelectorAll('*')) node.isConnected = false; }
  fire(type) { const event = { preventDefault() {} }; this['on' + type]?.(event); for (const handler of this.listeners.get(type) || []) handler(event); }
}
function fixture(tenant = 'B', database = true) {
  const state = { tenant, token: 'synthetic-token-a', identity: { database, sessionId: 'synthetic-session-a', userId: 'synthetic-user-a', role: 'admin', orgRole: 'owner', orgId: tenant }, version: 1, configManage: true, organizations: [{ id: 'A', name: 'Private A organization', role: 'owner' }, { id: 'B', name: 'Private B organization', role: 'owner' }], members: [{ userId: 'synthetic-member', name: 'Private B teammate', email: 'b@example.test', role: 'member', joinedAt: '2026-01-01' }], invitations: [{ id: 'synthetic-invite', email: 'invite-b@example.test', role: 'member', status: 'pending', expiresAt: '2026-12-20' }] };
  const calls = [], copies = [], events = new EventTarget(), timers = new Map(); let sequence = 0, invitationSequence = 0, override = null, copy = null, confirms = () => true;
  const defaultFetch = (url, options) => {
    if (url === '/orgs') return response(200, { ok: true, organizations: state.organizations });
    if (url.endsWith('/members') && !options.method) return response(200, { ok: true, members: state.members });
    if (url.endsWith('/invitations') && !options.method) return response(200, { ok: true, invitations: state.invitations });
    if (url.endsWith('/invitations') && options.method === 'POST') {
      const body = JSON.parse(options.body), invitation = { id: 'synthetic-created-' + ++invitationSequence, email: body.email.toLowerCase(), role: body.role, expiresAt: new Date(Date.now() + 86400000).toISOString() };
      state.invitations.unshift({ ...invitation, status: 'pending' });
      return response(200, { ok: true, invitation, token: 'I'.repeat(43), accept_endpoint: '/auth/invitations/accept' });
    }
    if (url.startsWith('/phantom-ai/customization/config')) return response(200, { ok: true, tenant_id: state.tenant, can_manage_configuration: state.configManage, configuration: { tenantId: state.tenant, version: state.version, orgType: 'business', modules: [{ id: 'dashboard', label: 'Dashboard', enabled: true, roles: ['owner', 'admin'] }, { id: 'crm', label: 'Relationships', enabled: true, roles: ['owner', 'admin'] }] } });
    if (url.endsWith('/preview')) return response(200, { ok: true, preview: { valid: true } });
    return response(200, { ok: true });
  };
  const context = vm.createContext({ structuredClone, AbortController,
    navigator: { clipboard: { writeText: value => { copies.push(value); return copy ? copy(value) : Promise.resolve(); } } },
    currentTenantId: () => state.tenant, ctx: { get session() { return state.identity; } },
    session: { token: () => state.token, get: () => structuredClone(state.identity) }, isAdmin: () => state.identity.role === 'admin', isOwnerOperator: () => false, canManageActiveOrg: () => state.identity.database && ['owner', 'admin'].includes(state.identity.orgRole),
    window: { addEventListener: (...args) => events.addEventListener(...args), confirm: (...args) => confirms(...args) },
    setTimeout: fn => { const id = ++sequence; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id),
    fetch: (url, options) => { calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null }); return Promise.resolve().then(() => override?.(url, options, defaultFetch) ?? defaultFetch(url, options)); },
  });
  vm.runInContext(source, context, { filename: 'organization.js' });
  const api = vm.runInContext('({renderOrganizationPanel,__resetOrganizationPanel,loadOrganization,inspect:()=>structuredClone(orgState)})', context), el = new Element();
  const render = () => api.renderOrganizationPanel(el), change = (next, event = 'pf:business-switch-start') => { if (event) events.dispatchEvent(new Event(event)); Object.assign(state, next); };
  return { api, el, state, calls, copies, events, timers, render, change, handler: fn => { override = fn; }, clipboard: fn => { copy = fn; }, confirm: fn => { confirms = fn; }, defaultFetch, expire: () => { for (const fn of [...timers.values()]) fn(); } };
}
async function createInvite(f, email = 'synthetic@example.test', role = 'member') {
  const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = email; form.querySelector('[data-org-invite-role]').value = role; form.fire('submit'); await flush();
}
{
  const f = fixture(); f.render(); await flush();
  match(f.el.innerHTML, /Private B organization/u); match(f.el.innerHTML, /b@example.test/u);
  absent(f.el.innerHTML, /Private A organization/u, 'First owned A is not the selected B.');
  equal(f.calls.filter(c => c.url.startsWith('/orgs/A/')).length, 0);
  equal(f.calls.filter(c => c.url.startsWith('/orgs/B/')).length, 2);
  equal(f.calls.every(c => c.options.headers['x-phantomforce-business'] === 'B' && c.options.headers['x-phantomforce-session'] === 'synthetic-session-a' && c.options.cache === 'no-store'), true);
  equal(f.el.querySelector('[data-org-invite-form]') !== null, true, 'Selected current owner keeps invitations.');
  equal(f.el.querySelectorAll('[data-org-type]').length, 3, 'Profiles remain available with current configuration capability.');
  const locked = f.el.querySelector('[data-org-matrix="dashboard:owner"]'); equal(locked.disabled, true); locked.checked = false; locked.fire('change'); equal(f.api.inspect().matrixDirty, false, 'Required owner recovery modules remain protected even under synthetic events.');
}
for (const organizations of [[{ id: 'A', name: 'Private A organization', role: 'owner' }], [{ id: 'B', role: 'owner' }, { id: 'B', role: 'owner' }]]) {
  const f = fixture(); f.state.organizations = organizations; f.render(); await flush();
  match(f.el.innerHTML, /no unique organization membership/u); absent(f.el.innerHTML, /Private A organization/u);
  equal(f.el.querySelector('[data-org-invite-form]'), null); equal(f.el.querySelectorAll('[data-org-type]').length, 0);
  equal(f.calls.length, 1, 'Missing/ambiguous selected membership cannot choose another org or mutate configuration.');
}
{
  const f = fixture('__unselected__'); f.render(); await flush();
  equal(f.calls.length, 0); match(f.el.innerHTML, /Choose an authorized organization/u); equal(f.el.querySelector('[data-org-invite-form]'), null);
}
{
  const f = fixture('B', false); f.render(); await flush();
  equal(f.calls.some(c => c.url.startsWith('/orgs')), false, 'Legacy preview never implies database membership.');
  match(f.el.innerHTML, /needs the database connection/u); equal(f.el.querySelector('[data-org-invite-form]'), null);
  equal(f.el.querySelectorAll('[data-org-type]').length, 3, 'Fresh same-tenant config capability preserves legacy owner profile controls.');
  f.el.querySelector('[data-org-type="full_force"]').fire('click'); await flush();
  const publish = f.calls.find(c => c.url.endsWith('/publish'));
  equal(publish.body.tenant_id, 'B'); equal(publish.body.expected_version, 1); equal(publish.body.patch.orgType, 'full_force');
  equal(f.calls.some(c => c.options.method && c.url.startsWith('/orgs')), false);
}
{
  const f = fixture('B', false); f.state.configManage = false; f.render(); await flush();
  equal(f.el.querySelectorAll('[data-org-type]').length, 0, 'A legacy local admin flag without current server capability cannot publish configuration.');
  equal(f.el.querySelectorAll('[data-org-matrix]').every(e => e.disabled), true);
}
{
  const f = fixture(); f.handler(url => url.startsWith('/phantom-ai/customization/config') ? response(200, { ok: true, tenant_id: 'A', can_manage_configuration: true, configuration: { tenantId: 'A', version: 3, modules: [] } }) : undefined); f.render(); await flush();
  equal(f.api.inspect().org, null, 'Mismatched configuration cannot publish a partial private people snapshot.'); absent(f.el.innerHTML, /Private B teammate/u);
  equal(f.el.querySelectorAll('[data-org-type]').length, 0);
}
{
  const f = fixture(); f.state.identity.isSuperAdmin = true; f.state.organizations[1].role = null; f.render(); await flush();
  equal(f.el.querySelector('[data-org-invite-form]') !== null, true, 'Explicit current database superadmin authority matches the native manager boundary.');
}
{
  const f = fixture(); f.state.organizations[1].role = 'member'; f.render(); await flush();
  equal(f.el.querySelector('[data-org-invite-form]'), null, 'A broad local admin flag is not selected-org management.');
  equal(f.el.querySelectorAll('[data-org-type]').length, 0);
  equal(f.el.querySelectorAll('[data-org-role]').every(e => e.disabled), true);
  equal(f.el.querySelectorAll('[data-org-matrix]').every(e => e.disabled), true);
  equal(f.calls.some(c => c.url.endsWith('/invitations')), false);
  match(f.el.innerHTML, /Not available/u, 'Unviewable invitations are not falsely counted as zero.');
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(); f.render(); await flush(); const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = 'synthetic@example.test';
  const before = f.calls.length; f.events.dispatchEvent(new Event(event));
  absent(f.el.innerHTML, /b@example.test|Private B teammate|invite-b/u, 'Private people DOM clears immediately.');
  form.fire('submit'); await flush(); equal(f.calls.length, before, 'A stale form cannot send after ' + event);
  equal(f.api.inspect().org, null);
}
for (const change of [f => { f.state.token = 'synthetic-token-b'; }, f => { f.state.identity.userId = 'synthetic-user-b'; }, f => { f.state.identity.sessionId = 'synthetic-session-b'; }, f => { f.state.identity.role = 'employee'; f.state.identity.orgRole = 'member'; }]) {
  const f = fixture(); f.render(); await flush(); const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = 'synthetic@example.test'; const before = f.calls.length;
  change(f); form.fire('submit'); await flush(); equal(f.calls.length, before, 'Silent native identity/role changes invalidate captured forms.'); absent(f.el.innerHTML, /Private B teammate/u);
}
{
  const f = fixture(), held = deferred(); f.handler((url) => url === '/orgs' ? held.promise : undefined); f.render(); await flush();
  f.change({ tenant: 'A' }); f.api.inspect(); f.change({ tenant: 'B' });
  f.handler(() => undefined); f.render(); await flush();
  held.resolve(response(200, { ok: true, organizations: [{ id: 'B', name: 'STALE PRIVATE ORGANIZATION', role: 'owner' }] })); await flush();
  absent(f.el.innerHTML, /STALE PRIVATE/u, 'A→B→A cannot revive an older loaded snapshot.'); match(f.el.innerHTML, /Private B organization/u);
  equal(f.calls[0].options.signal.aborted, true);
}
{
  const f = fixture(), body = deferred(); f.handler(url => url.endsWith('/members') ? { status: 200, ok: true, json: () => body.promise } : undefined); f.render(); await flush();
  f.change({ tenant: 'A' }); f.state.members = [{ userId: 'synthetic-A', name: 'Current A member', email: 'a@example.test', role: 'member' }]; f.handler(() => undefined); f.render(); await flush();
  body.resolve({ ok: true, members: [{ userId: 'stale', name: 'STALE B MEMBER', email: 'old@example.test' }] }); await flush();
  match(f.el.innerHTML, /Current A member/u); absent(f.el.innerHTML, /STALE B MEMBER/u);
}
for (const http of [401, 403]) {
  const f = fixture(); f.render(); await flush(); f.handler(() => response(http, { error: 'denied' }));
  await f.api.loadOrganization(); await flush(); absent(f.el.innerHTML, /Private B teammate|b@example.test/u); equal(f.api.inspect().members.length, 0); equal(f.api.inspect().modules.length, 0);
  equal(f.api.inspect().needsDatabase, true); equal(f.el.querySelector('[data-org-invite-form]'), null);
}
for (const code of ['organization_manager_required', 'cannot_remove_last_owner', 'already_a_member']) {
  const f = fixture(); f.render(); await flush();
  f.handler((_url, options) => options.method ? response(400, { ok: false, error: code }) : undefined);
  const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = 'synthetic@example.test'; form.fire('submit'); await flush();
  if (code === 'organization_manager_required') {
    absent(f.el.innerHTML, /Private B organization|Private B teammate|b@example.test/u, 'A current DB manager denial purges cached private organization details even on HTTP400.');
    equal(f.api.inspect().org, null); equal(f.api.inspect().members.length, 0); equal(f.api.inspect().modules.length, 0);
    equal(f.api.inspect().invitations.length, 0); equal(f.api.inspect().invitationReceipt, null);
    equal(f.el.querySelector('[data-org-invite-form]'), null);
  } else {
    match(f.el.innerHTML, /Private B teammate/u, 'Ordinary HTTP400 validation and last-owner refusals preserve the authorized view.');
    equal(f.api.inspect().org.id, 'B'); equal(f.api.inspect().members.length, 1); equal(f.api.inspect().modules.length, 2);
    equal(Boolean(f.el.querySelector('[data-org-invite-form]')), true); match(f.el.innerHTML, new RegExp(code, 'u'));
  }
}
{
  const f = fixture(), body = deferred(); f.render(); await flush();
  f.handler((_url, options) => options.method ? { status: 400, ok: false, json: () => body.promise } : undefined);
  const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = 'synthetic@example.test'; form.fire('submit'); await flush();
  f.change({ tenant: 'A' }); f.handler(() => undefined); f.render(); await flush();
  body.resolve({ ok: false, error: 'organization_manager_required' }); await flush();
  equal(f.api.inspect().org.id, 'A', 'A stale body-level manager denial cannot purge a different current organization.');
  match(f.el.innerHTML, /Private A organization/u);
}
{
  const f = fixture(); f.render(); await flush(); const form = f.el.querySelector('[data-org-invite-form]'); form.querySelector('[data-org-invite-email]').value = 'synthetic@example.test'; form.fire('submit'); await flush();
  const invite = f.calls.find(c => c.url.endsWith('/invitations') && c.options.method === 'POST'); equal(invite.url, '/orgs/B/invitations'); equal(invite.body.email, 'synthetic@example.test'); match(f.el.innerHTML, /Invitation created for/u); absent(f.el.innerHTML, /Invitation sent/u);
}
{
  const f = fixture(); f.render(); await flush(); await createInvite(f, 'Synthetic@Example.test');
  const field = f.el.querySelector('[data-org-invite-link]'), link = 'https://app.phantomforce.online/app/#invite_token=' + 'I'.repeat(43);
  equal(field.value, link, 'Only the exact canonical fragment link is exposed after a fresh current-org confirmation.');
  equal(f.calls.find(call => call.options.method === 'POST').body.email, 'synthetic@example.test');
  match(f.el.innerHTML, /No email has been sent/u); equal(f.copies.length, 0, 'Creating a link does not write to the clipboard automatically.');
  f.el.querySelector('[data-org-invite-copy]').fire('click'); await flush(); equal(f.copies[0], link); match(f.el.innerHTML, /Invitation link copied/u);
  equal(field.value, '', 'Repainting replaces and scrubs the previous secret input.');
  const latest = f.el.querySelector('[data-org-invite-link]'); f.el.querySelector('[data-org-invite-dismiss]').fire('click'); await flush();
  equal(latest.value, ''); equal(f.el.querySelector('[data-org-invite-link]'), null); equal(f.api.inspect().invitationReceipt, null);
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(); f.render(); await flush(); await createInvite(f); const field = f.el.querySelector('[data-org-invite-link]'), copy = f.el.querySelector('[data-org-invite-copy]');
  f.events.dispatchEvent(new Event(event)); copy.fire('click'); await flush();
  equal(field.value, '', event + ' scrubs even a captured old input.'); equal(f.copies.length, 0); equal(f.api.inspect().invitationReceipt, null); absent(f.el.innerHTML, /invite_token=/u);
}
for (const mutate of [f => f.change({ tenant: 'A' }), f => { f.state.token = 'changed'; }, f => { f.state.identity.userId = 'different'; }, f => { f.state.identity.orgRole = 'member'; f.state.identity.role = 'employee'; }]) {
  const f = fixture(); f.render(); await flush(); await createInvite(f); const field = f.el.querySelector('[data-org-invite-link]'), copy = f.el.querySelector('[data-org-invite-copy]');
  mutate(f); copy.fire('click'); await flush(); equal(field.value, ''); equal(f.copies.length, 0, 'A captured Copy button cannot copy under a different native scope or role.'); absent(f.el.innerHTML, /invite_token=/u);
}
for (const mutate of [value => value.token = 'not-a-real-token', value => value.token += '/', value => value.invitation.id = 1, value => value.invitation.email = 'other@example.test', value => value.invitation.role = 'admin', value => value.invitation.expiresAt = '2020-01-01T00:00:00.000Z', value => value.accept_endpoint = 'https://evil.invalid/accept']) {
  const f = fixture(); f.render(); await flush(); f.handler(async (url, options, next) => {
    if (!url.endsWith('/invitations') || options.method !== 'POST') return undefined;
    const value = await next(url, options).json(); mutate(value); return response(200, value);
  }); await createInvite(f); equal(f.el.querySelector('[data-org-invite-link]'), null); equal(f.api.inspect().invitationReceipt, null); equal(f.copies.length, 0);
}
for (const status of [401, 403, 503]) {
  const f = fixture(); f.render(); await flush(); let created = false;
  f.handler((url, options, next) => { if (url.endsWith('/invitations') && options.method === 'POST') { created = true; return next(url, options); } if (created && url === '/orgs') return response(status, { ok: false, error: 'denied' }); });
  await createInvite(f); equal(f.el.querySelector('[data-org-invite-link]'), null); equal(f.api.inspect().invitationReceipt, null, 'A failed post-create authority reload cannot retain the one-time secret.');
}
for (const status of ['accepted', 'revoked']) {
  const f = fixture(); f.render(); await flush(); f.handler((url, options, next) => {
    if (!url.endsWith('/invitations') || options.method !== 'POST') return undefined;
    const result = next(url, options); f.state.invitations[0].status = status; return result;
  });
  await createInvite(f); equal(f.el.querySelector('[data-org-invite-link]'), null, 'A concurrently ' + status + ' invitation is not offered for sharing.');
  equal(f.api.inspect().invitationReceipt, null);
}
{
  const f = fixture(); f.render(); await flush(); f.handler((url, options, next) => { if (url.endsWith('/invitations') && options.method === 'POST') { const result = next(url, options); f.state.organizations[1].role = 'member'; return result; } });
  await createInvite(f); equal(f.el.querySelector('[data-org-invite-link]'), null); equal(f.el.querySelector('[data-org-invite-form]'), null, 'Current role loss during the reload removes all invitation authority.');
}
{
  const f = fixture(), pending = deferred(); f.render(); await flush(); await createInvite(f); f.clipboard(() => pending.promise);
  f.el.querySelector('[data-org-invite-copy]').fire('click'); await flush(); const field = f.el.querySelector('[data-org-invite-link]'); f.change({ tenant: 'A' }); pending.resolve(); await flush();
  equal(field.value, ''); absent(f.el.innerHTML, /Invitation link copied|invite_token=/u, 'A late clipboard completion cannot repopulate an invalidated view.');
}
for (const mutate of [f => f.change({ tenant: 'A' }), f => { f.state.token = 'synthetic-token-b'; }, f => { f.state.identity.role = 'employee'; f.state.identity.orgRole = 'member'; }]) {
  const f = fixture(), held = deferred(); f.render(); await flush(); f.handler(url => url.endsWith('/preview') ? held.promise : undefined);
  const input = f.el.querySelector('[data-org-matrix="crm:member"]'); input.checked = true; input.fire('change'); f.el.querySelector('[data-org-matrix-save]').fire('click'); await flush();
  equal(f.calls.some(c => c.url.endsWith('/preview')), true);
  equal(f.el.querySelectorAll('[data-org-matrix]').every(e => e.disabled), true, 'Matrix editing is visibly disabled while its snapshot is pending.');
  equal(f.el.querySelectorAll('[data-org-role]').every(e => e.disabled), true);
  equal(f.el.querySelector('[data-org-invite-form]'), null); equal(f.el.querySelectorAll('[data-org-type]').length, 0);
  mutate(f); held.resolve(response(200, { ok: true, preview: { valid: true } })); await flush();
  equal(f.calls.some(c => c.url.endsWith('/publish')), false, 'A stale preview cannot publish after a scope or role change.');
}
{
  const f = fixture(), held = deferred(); f.render(); await flush(); f.handler(url => url.endsWith('/preview') ? held.promise : undefined);
  const input = f.el.querySelector('[data-org-matrix="crm:member"]'); input.checked = true; input.fire('change'); f.el.querySelector('[data-org-matrix-save]').fire('click'); await flush();
  f.state.version = 2; await f.api.loadOrganization();
  held.resolve(response(200, { ok: true, preview: { valid: true } })); await flush();
  equal(f.calls.some(c => c.url.endsWith('/publish')), false, 'A same-scope reload cannot retarget the old patch to a newer configuration version.');
}
{
  const f = fixture(), held = deferred(); f.render(); await flush(); f.handler(url => url.endsWith('/preview') ? held.promise : undefined);
  const input = f.el.querySelector('[data-org-matrix="crm:member"]'); input.checked = true; input.fire('change'); f.el.querySelector('[data-org-matrix-save]').fire('click'); await flush();
  f.state.version = 2; held.resolve(response(200, { ok: true, preview: { valid: true } })); await flush();
  const publish = f.calls.find(c => c.url.endsWith('/publish')); equal(publish.body.expected_version, 1, 'Expected CAS version is the original pre-preview version.'); equal(publish.body.tenant_id, 'B'); equal(publish.body.patch.modules.find(m => m.id === 'crm').roles.includes('member'), true);
}
{
  const f = fixture(); f.render(); await flush(); const remove = f.el.querySelector('[data-org-remove]'); f.confirm(() => { f.change({ tenant: 'A' }); return true; }); const before = f.calls.length; remove.fire('click'); await flush(); equal(f.calls.length, before, 'A scope change inside confirmation cannot retarget removal.');
}
{
  const f = fixture(); f.handler((url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))); f.render(); await flush(); f.expire(); await flush(); match(f.el.innerHTML, /timed out/u); equal(f.api.inspect().loading, false); equal(f.timers.size, 0);
}
console.log(`Organization scope: ${checks} checks passed. Actual module/handlers; synthetic native identity and invitation addresses; no HTTP server or emails.`);
