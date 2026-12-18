import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { businessNavigation, getBusinessProfile } from '../app/js/business-profiles.js';
import { composeWorkspaceNavigation, moveWorkspaceModule, workspaceDisplayName, workspaceNavigationLabel } from '../app/js/workspace-experience.js';
let checks = 0;
const check = (value, label) => { assert.ok(value, label); checks++; };
const defs = [
  { id: 'dashboard', displayName: 'Dashboard', customerConfigurable: true },
  { id: 'crm', displayName: 'Clients', customerConfigurable: true },
  { id: 'money', displayName: 'Accounting', customerConfigurable: true },
  { id: 'analytics', displayName: 'Analytics', customerConfigurable: true },
  { id: 'settings', displayName: 'Settings', customerConfigurable: false },
  { id: 'developer', displayName: 'Developer', customerConfigurable: false },
];
const base = ['dashboard', 'leads', 'money', 'analytics', 'settings', 'developer', 'adminos'].map(id => ({ id, label: id, ownerOnly: id === 'developer', adminOnly: id === 'adminos', navZone: id === 'settings' ? 'bottom' : undefined }));
for (const tenantId of ['client-chicagoshots', 'hot-flash-docs', 'gridiron-queens']) {
  const profile = getBusinessProfile(tenantId), navigation = businessNavigation(profile, base, { operator: true });
  const configuration = { tenantId, modules: defs.map((d, order) => ({ id: d.id, label: d.displayName, order, enabled: true })), brand: { organizationName: 'My Business' } };
  assert.deepEqual(composeWorkspaceNavigation(navigation, configuration, defs, { tenantId, operator: true }), navigation); checks++;
  check(workspaceDisplayName(profile, configuration, tenantId) === profile.name, 'A default brand placeholder preserves ' + profile.name);
  configuration.modules = moveWorkspaceModule(configuration.modules, 'analytics', -1, defs);
  configuration.modules.find(m => m.id === 'crm').label = 'Our relationships';
  configuration.modules.find(m => m.id === 'dashboard').label = 'Unsafe home rename';
  configuration.modules.find(m => m.id === 'settings').label = 'Unsafe settings rename';
  configuration.brand.organizationName = profile.name + ' team';
  const customized = composeWorkspaceNavigation(navigation, configuration, defs, { tenantId, operator: true, canAccess: () => false });
  check(customized.find(item => item.id === 'leads').label === 'Our relationships', 'CRM configuration applies to the actual leads route');
  check(workspaceNavigationLabel(customized.find(item => item.id === 'leads'), { leads: 'CRM' }) === 'Our relationships', 'Mobile short-label defaults cannot overwrite an approved custom label');
  check(customized.findIndex(item => item.id === 'analytics') < customized.findIndex(item => item.id === 'money'), 'Published custom order beats the business default order');
  const home = customized.find(item => item.id === (profile.homeRoute ? 'command-center' : 'dashboard'));
  check(home?.label === 'Command center' && customized.find(item => item.id === 'settings').label === navigation.find(item => item.id === 'settings').label, 'Protected home and settings labels remain fixed');
  for (const id of ['settings', 'developer', 'adminos']) assert.deepEqual(customized.find(item => item.id === id), navigation.find(item => item.id === id)); checks++;
  check(workspaceDisplayName(profile, configuration, tenantId) === profile.name + ' team', 'Published workspace display name survives profile rendering');
  assert.deepEqual(composeWorkspaceNavigation(navigation, configuration, defs, { tenantId: 'another-workspace' }), navigation); checks++;
  check(workspaceDisplayName(getBusinessProfile('another-workspace'), configuration, 'another-workspace') !== configuration.brand.organizationName, 'Brand name cannot cross tenant');
  const customer = composeWorkspaceNavigation(navigation, configuration, defs, { tenantId, canAccess: id => id !== 'crm' });
  check(!customer.some(item => item.id === 'leads') && customer.some(item => item.id === 'settings'), 'Customer module visibility respects the existing configured role gate');
}

// Execute the actual production switch function, rather than a reimplementation.
const main = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8');
const source = main.slice(main.indexOf('async function switchWorkspace(id)'), main.indexOf('\nlet clockTimer', main.indexOf('async function switchWorkspace(id)')));
check(source.startsWith('async function switchWorkspace(id)'), 'Production switch fixture located');
const refreshSource = main.slice(main.indexOf('function refreshCustomizedNavigation()'), main.indexOf('\nasync function refreshNavEntitlements'));
check(refreshSource.indexOf('businessNavigation(') < refreshSource.indexOf('customizeNavigation('), 'Production composes business defaults before published cosmetics');
async function switchCase(mode) {
  let tenant = 'a', token = 'fixture-login', actor = { userId: 'owner', sessionId: 'login-a' }, rendered = 0, body = 'private A', boundaryOpen = true, replaced = 0, dirty = mode === 'dirty';
  const ctx = { session: { database: true } }, events = [], shell = { inert: false }, host = new EventTarget();
  host.addEventListener('pf:business-switch-start', () => { boundaryOpen = false; if (!dirty) body = ''; });
  host.addEventListener('pf:business-switch-failed', () => { boundaryOpen = true; });
  const sandbox = {
    businessSwitchPending: false, ctx, currentTenantId: () => tenant, session: { token: () => token, get: () => actor },
    availableWorkspaces: () => [{ id: 'a' }, { id: 'b' }], isAdmin: () => true,
    closeWorkspaceAccess() {}, setDatabaseOrganizationSwitching() {}, window: host,
    CustomEvent: class extends Event {}, $: () => shell,
    document: { createElement: () => ({ setAttribute() {}, remove() {} }), body: { appendChild() {} } },
    wsName: () => 'B', switchOrg: async () => {
      if (mode === 'logout') { ctx.session = null; actor = null; token = ''; }
      if (mode === 'login') { actor = { userId: 'new-user', sessionId: 'new-session' }; token = 'different-login'; }
      if (mode === 'tenant') tenant = 'c';
      if (mode === 'network') throw new Error('Fixture network interruption');
      if (mode === 'success') { tenant = 'b'; return { ok: true }; }
      return { ok: false };
    }, setWorkspace: () => false, chatHistory: ['old'], URL,
    location: { href: 'https://example.test/app/?safe=1&session=private#page/comms', replace: value => { replaced++; events.push(value); } },
    renderBusinessIdentity() {}, speak() {}, showWorkspaceAccess() {},
    renderConsole: force => { check(force === undefined && boundaryOpen, 'Restore uses continuity and reopened request boundary'); rendered++; if (!dirty) body = 'restored current route A'; },
  };
  const result = await vm.runInNewContext(source + ';switchWorkspace("b")', sandbox);
  return { result, rendered, body, replaced, shell, events };
}
for (const mode of ['denied', 'network', 'dirty']) {
  const result = await switchCase(mode);
  check(result.result === false && result.rendered === 1 && !result.shell.inert, 'Failed ' + mode + ' switch restores the existing route');
  check(result.body === (mode === 'dirty' ? 'private A' : 'restored current route A'), 'The current route or surviving dirty form stays available');
}
for (const mode of ['logout', 'login', 'tenant']) check((await switchCase(mode)).rendered === 0, 'No old private route restoration after ' + mode + ' drift');
const success = await switchCase('success');
check(success.result === true && success.rendered === 0 && success.replaced === 1 && !success.events[0].includes('session=') && !success.events[0].includes('#'), 'Successful switches clear old state and reload, never remount A');
console.log(JSON.stringify({ ok: true, suite: 'workspace-experience', checks }));
