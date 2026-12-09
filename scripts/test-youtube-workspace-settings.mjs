import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { socialConnectorsFromResponse } from '../app/js/social-connection-state.js';
// Exercises the real parent renderer. The child controller is a mount spy;
// its real requests/DOM/scope/controls are covered by client+browser fixtures.
let checks = 0, mounts = 0, destroyed = 0, refreshed = 0, tenant = 'fixture-youtube-workspace';
const check = (value, label) => { assert.ok(value, label); checks++; };
const listeners = new Map(), calls = [];
class Root {
  isConnected = true; nodes = [];
  set innerHTML(value) { this.html = value; this.nodes = [...value.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)].map(([, tag, attributes]) => {
    const attrs = Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, value || ''])), root = this;
    return { tag, attrs, isConnected: true, dataset: Object.fromEntries(Object.entries(attrs).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase()), value])),
      addEventListener(name, fn) { this['on' + name] = fn; }, replaceWith(previous) { const index = root.nodes.indexOf(this); root.nodes[index] = previous; }, querySelector() { return null; } };
  }); }
  get innerHTML() { return this.html; }
  querySelectorAll(selector) { const [, attr, value] = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector) || []; return this.nodes.filter(node => attr in node.attrs && (value === undefined || node.attrs[attr] === value)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const source = readFileSync(new URL('../app/js/social-settings.js', import.meta.url), 'utf8'), context = {
  GENERIC_SOCIAL_CHANGED_EVENT: 'pf:social-connection-change', createGenericSocialOAuthClient: () => ({ destroy() {} }), createGenericSocialPopupFlow: () => ({ destroy() {}, check() {}, cancel() {}, continue() {}, connect() {} }),
  currentTenantId: () => tenant, accessSession: { token: () => 'fixture-login', get: () => ({ sessionId: 'fixture-session' }) },
  loadSocialAccounts: () => [{ id: 'youtube', name: 'YouTube', color: 'red' }, { id: 'instagram', name: 'Instagram', color: 'pink' }, { id: 'tiktok', name: 'TikTok', color: 'black' }], saveSocialAccounts() { throw new Error('Native YouTube must not write legacy catalog'); }, socialConnectorsFromResponse,
  renderInstagramSettings: () => ({ refresh() {}, destroy() {} }), openMetaProviderSetup() {},
  renderYouTubeWorkspaceSettings: () => { mounts++; return { refresh() { refreshed++; }, destroy() { destroyed++; } }; }, openGmailProviderSetup() {},
  AbortController, URL, Date, setTimeout, clearTimeout,
  window: { location: { origin: 'https://fixture.example.test' }, open() { throw new Error('No provider call permitted'); }, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
  fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ ok: true, tenant_id: tenant, can_manage_accounts: true, social_connections: { providers: [
    { provider: 'youtube', name: 'YouTube', globallyAvailable: true, connectionStatus: 'CONNECTED', capabilityStatus: 'FULL', username: 'UNTRUSTED_LEGACY_YOUTUBE_IDENTITY' },
    { provider: 'instagram', name: 'Instagram', globallyAvailable: true, connectionStatus: 'AVAILABLE_TO_CONNECT', capabilityStatus: 'NOT_CONNECTED' },
    { provider: 'tiktok', name: 'TikTok', globallyAvailable: true, connectionStatus: 'AVAILABLE_TO_CONNECT', capabilityStatus: 'NOT_CONNECTED' },
  ] } }) }; },
};
const render = runInNewContext(source.replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '') + '\nrenderSocialSettings;', context), root = new Root(), controller = render(root, { standalone: true });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); }; await settle();
check(mounts === 1, 'Existing YouTube card mounts one native controller');
check(root.querySelectorAll('[data-social-card="youtube"]').length === 1, 'No duplicate YouTube provider card');
check(!root.querySelector('[data-social-open="youtube"]') && !root.querySelector('[data-social-disconnect="youtube"]'), 'Native YouTube does not retain generic OAuth or disconnect actions');
check(!root.innerHTML.includes('UNTRUSTED_LEGACY_YOUTUBE_IDENTITY'), 'Legacy catalog cannot claim native channel identity');
check(root.innerHTML.includes('Visible authorized accounts') && root.innerHTML.includes('Provider statuses verified') && !root.innerHTML.includes('other social accounts connected'), 'Native YouTube is included in the direct-connection summary');
check(Boolean(root.querySelector('[data-social-open="tiktok"]')), 'Unrelated social provider controls remain');
check(Boolean(root.querySelector('[data-native-instagram-settings]')) && !root.querySelector('[data-social-open="instagram"]'), 'Native Instagram uses its own adapter alongside the unchanged YouTube controller');
await controller.refresh(); await controller.refresh(); check(mounts === 1 && destroyed === 0, 'Status repaint preserves live native controller and in-memory scope');
root.querySelector('[data-social-refresh]').onclick(); await settle(); check(refreshed === 1, 'Global manual refresh includes native saved status');
check(calls.every(row => row.url.includes('/social-analytics/status')), 'Parent issues no legacy YouTube provider mutations');
tenant = 'another-workspace'; listeners.get('pf:business-switch-start')?.(); check(destroyed === 1, 'Workspace switch destroys native controller');
check(!listeners.size, 'Parent removes callback listeners on scope invalidation');
console.log(JSON.stringify({ ok: true, checks, nativeMounts: mounts, syntheticOnly: true }));
