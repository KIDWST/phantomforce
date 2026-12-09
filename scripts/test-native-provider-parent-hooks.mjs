import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createMetaProviderConfigurationClient } from '../app/js/meta-provider-setup.js';
import { createGmailProviderConfigurationClient } from '../app/js/gmail-provider-setup.js';
import { socialConnectorsFromResponse } from '../app/js/social-connection-state.js';
// Exercises the real parent renderer. The child controller is a mount spy;
// its real requests/DOM/scope/controls are covered by client+browser fixtures.
let checks = 0, mounts = 0, destroyed = 0, refreshed = 0, tenant = 'fixture-native-provider-workspace';
let metaOptions, googleOptions, instagramOptions; const setupCalls=[],invalidated=[],clients=[];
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
  currentTenantId: () => tenant, accessSession: { token: () => 'fixture-login', get: () => ({ sessionId: 'fixture-session', userId: 'fixture-current-owner', canManageAccess: true }) },
  loadSocialAccounts: () => [{ id: 'youtube', name: 'YouTube', color: 'red' }, { id: 'instagram', name: 'Instagram', color: 'pink' }, { id: 'tiktok', name: 'TikTok', color: 'black' }, { id: 'facebook', name: 'Facebook', color: 'blue' }], saveSocialAccounts() { throw new Error('Native YouTube must not write legacy catalog'); }, socialConnectorsFromResponse,
  renderInstagramSettings: (_el,options) => {instagramOptions=options;return{refresh(){},destroy(){}};},
  renderYouTubeWorkspaceSettings: (_el,options) => { googleOptions=options; mounts++; return { refresh() { refreshed++; }, destroy() { destroyed++; } }; }, renderFacebookPagesSettings: (_el,options) => { metaOptions=options; return {refresh(){},destroy(){}}; }, openGmailProviderSetup: options => { googleOptions=options; }, openMetaProviderSetup: options => { metaOptions=options; },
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
check(root.querySelector('[data-social-authorized]').textContent === '0' && root.querySelector('[data-social-providers-checked]').textContent === '1', 'Only the reported generic status is counted before native providers respond');
googleOptions.onConnectionStatus({ authorized: 1, setupRequired: false });
check(root.querySelector('[data-social-authorized]').textContent === '1' && root.querySelector('[data-social-providers-checked]').textContent === '2', 'Native YouTube joins the summary on its own status receipt');
check(Boolean(root.querySelector('[data-social-open="tiktok"]')), 'Unrelated social provider controls remain');
await controller.refresh(); await controller.refresh(); check(mounts === 1 && destroyed === 0, 'Status repaint preserves live native controller and in-memory scope');
root.querySelector('[data-social-refresh]').onclick(); await settle(); check(refreshed === 1, 'Global manual refresh includes native saved status');
check(calls.every(row => row.options.method==='GET' && ['/social-analytics/status','/social-oauth/setup'].some(path=>row.url.includes(path))), 'Parent issues only saved status/configuration reads, no native provider mutations');
// Invoke the actual callbacks installed by the parent, then use the real pure
// configuration clients. Global Google setup intentionally has no tenant header.
check(Boolean(root.querySelector('[data-native-instagram-settings]'))&&!root.querySelector('[data-social-open="instagram"]'),'Instagram replaces its legacy card without adding a duplicate authority surface');
const googleHook=googleOptions.onOpenProviderSetup,metaHook=metaOptions.onOpenPlatformSetup;
googleHook({isConnected:true});metaHook({isConnected:true});const facebookSetupOptions=metaOptions,instagramHook=instagramOptions.onOpenPlatformSetup;check(typeof instagramHook==='function','Native Instagram receives the existing owner setup hook');instagramHook({isConnected:true});const instagramSetupOptions=metaOptions;
const metaView={ok:true,configured:false,configRevision:0,appId:null,authModel:'facebook_page_linked',graphVersion:'v27.0',enabled:false,features:{comments:true,analytics:true,liveUpdates:false},secretConfigured:false,webhookVerifyTokenConfigured:false,encryptionReady:true,canEdit:true,repairRequired:false,maintenanceReady:true,privacyRepairRequired:false,oauthRedirectUri:'https://app.phantomforce.online/app/meta-callback.html',webhookUrl:'',deauthorizationUrl:'',deletionUrl:''};
const googleView={ok:true,revision:0,clients:[],legacyCoverage:'unknown',callbackUri:'https://app.phantomforce.online/app/google-mailbox-callback.html'};
for(const [name,options,create,payload] of [['Meta',facebookSetupOptions,createMetaProviderConfigurationClient,metaView],['Google',googleOptions,createGmailProviderConfigurationClient,googleView],['Instagram',instagramSetupOptions,createMetaProviderConfigurationClient,metaView]]){
 const client=create({...options,eventTarget:context.window,onInvalidate:()=>invalidated.push(name),fetcher:async(url,request)=>{setupCalls.push({name,url,request});return{ok:true,status:200,json:async()=>payload};}});clients.push(client);await client.load();
 const call=setupCalls.at(-1);check(call.request.headers.Authorization==='Bearer fixture-login',name+' actual parent callback forwards current bearer');check(call.request.headers['x-phantomforce-session']==='fixture-session',name+' forwards current login session');check(options.getTenant()===tenant,name+' captures workspace for private modal invalidation');
 check(options.getIdentity().includes('fixture-current-owner'),name+' identity includes current user/session');
}
check(setupCalls[0].request.headers['x-phantomforce-business']===tenant,'Meta setup gets exact selected business header');check(!Object.hasOwn(setupCalls[1].request.headers,'x-phantomforce-business'),'Global Google setup avoids scoped binder injection');check(setupCalls[2].request.headers['x-phantomforce-business']===tenant,'Instagram actual parent setup callback forwards its exact workspace');
tenant='another-workspace';for(const client of clients){check(!client.active(),'Workspace switch makes actual setup client inactive');await assert.rejects(client.load());checks++;client.destroy();}check(invalidated.length===3,'All setup callers clear on captured workspace change');
controller.destroy();
console.log(JSON.stringify({ok:true,suite:'native-provider-parent-hooks',checks,actualConfigurationClients:true,syntheticOnly:true}));
