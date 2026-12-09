import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { socialConnectorsFromResponse } from '../app/js/social-connection-state.js';
import { createBusinessConnectionFocus } from '../app/js/business-connection-focus.js';
import { createBusinessWorkflowFocus } from '../app/js/business-workflow-focus.js';
// Exercises the real parent renderer. The child controller is a mount spy;
// its real requests/DOM/scope/controls are covered by client+browser fixtures.
let checks = 0, mounts = 0, destroyed = 0, refreshed = 0, tenant = 'fixture-instagram-workspace';
const check = (value, label) => { assert.ok(value, label); checks++; };
let childOptions,inboxOpened=0; const listeners = new Map(), calls = [];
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
  loadSocialAccounts: () => [{ id: 'facebook', name: 'Facebook', color: 'red' }, { id: 'instagram', name: 'Instagram', color: 'pink' }, { id: 'tiktok', name: 'TikTok', color: 'black' }], saveSocialAccounts() { throw new Error('Native Instagram must not write legacy catalog'); }, socialConnectorsFromResponse,
  renderFacebookPagesSettings: () => ({refresh(){},destroy(){}}),
  renderInstagramSettings: (_el,options) => { childOptions=options; mounts++; return { refresh() { refreshed++; }, destroy() { destroyed++; } }; }, openMetaProviderSetup() {},
  AbortController, URL, Date, setTimeout, clearTimeout,
  window: { location: { origin: 'https://fixture.example.test' }, open() { throw new Error('No provider call permitted'); }, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
  fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ ok: true, tenant_id: tenant, can_manage_accounts: true, social_connections: { providers: [
    { provider: 'instagram', name: 'Instagram', globallyAvailable: true, connectionStatus: 'CONNECTED', capabilityStatus: 'FULL', username: 'UNTRUSTED_LEGACY_INSTAGRAM_IDENTITY' },
    { provider: 'facebook', name: 'Facebook', globallyAvailable: true, connectionStatus: 'AVAILABLE_TO_CONNECT', capabilityStatus: 'NOT_CONNECTED' },
    { provider: 'tiktok', name: 'TikTok', globallyAvailable: true, connectionStatus: 'AVAILABLE_TO_CONNECT', capabilityStatus: 'NOT_CONNECTED' },
  ] } }) }; },
};
const render = runInNewContext(source.replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '') + '\nrenderSocialSettings;', context), root = new Root(), controller = render(root, { standalone: true, onOpenInbox:()=>inboxOpened++ });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); }; await settle();
check(mounts === 1, 'Existing Instagram card mounts one native controller');
check(root.querySelectorAll('[data-social-card="instagram"]').length === 1, 'No duplicate Instagram provider card');
check(!root.querySelector('[data-social-open="instagram"]') && !root.querySelector('[data-social-disconnect="instagram"]'), 'Native Instagram does not retain generic OAuth or disconnect actions');
check(!root.innerHTML.includes('UNTRUSTED_LEGACY_INSTAGRAM_IDENTITY'), 'Legacy catalog cannot claim native account identity');
check(root.innerHTML.includes('Visible authorized accounts') && root.innerHTML.includes('Provider statuses verified') && !root.innerHTML.includes('other social accounts connected'), 'Native Instagram is included in the direct-connection summary');
check(Boolean(root.querySelector('[data-social-open="tiktok"]')), 'Unrelated social provider controls remain');
await controller.refresh(); await controller.refresh(); check(mounts === 1 && destroyed === 0, 'Status repaint preserves live native controller and in-memory scope');
root.querySelector('[data-social-refresh]').onclick(); await settle(); check(refreshed === 1, 'Global manual refresh includes native saved status');
check(calls.every(row => row.url.includes('/social-analytics/status')), 'Parent issues no legacy Instagram provider mutations');childOptions.onOpenInbox();check(inboxOpened===1,'Native Instagram opens the existing workspace Inbox callback');check(!childOptions.onOpenPlatformSetup,'Workspace membership alone does not expose platform app configuration');
tenant = 'another-workspace'; listeners.get('pf:business-switch-start')?.(); check(destroyed === 1, 'Workspace switch destroys native controller');
check(!listeners.size, 'Parent removes callback listeners on scope invalidation');
// Exercise the actual business-route hook, including its delayed stylesheet and
// stale rejection branch. Replace only the module transport in this VM fixture.
const main=readFileSync(new URL('../app/js/main.js',import.meta.url),'utf8'),start=main.indexOf('function renderActiveBusinessWorkspace('),end=main.indexOf('\nconst CUSTOM =',start),stylesStart=main.indexOf('const WORKSPACE_STYLE_BUNDLES ='),stylesEnd=main.indexOf('const workspaceStylePromises',stylesStart);
const styles=runInNewContext(main.slice(stylesStart,stylesEnd)+'\nWORKSPACE_STYLE_BUNDLES;',{});check(styles.settings.some(href=>href.startsWith('/app/instagram.css?')),'Actual lazy bundle includes native Instagram styles');
let routeTenant='brand-a',styleResolve,styleReject,imports=0,routeRenders=0,routeOptions;const navigated=[],styleCalls=[];
const routeIdentity={sessionId:'fixture-route-session'},routeWorkspace=id=>{navigated.push(id);return true;};
const businessConnectionFocus=createBusinessConnectionFocus({getScope:()=>({tenantId:routeTenant,sessionId:routeIdentity.sessionId,identity:routeIdentity}),navigate:routeWorkspace,eventTarget:new EventTarget()});
const businessWorkflowFocus=createBusinessWorkflowFocus({getScope:()=>({tenantId:routeTenant,sessionId:routeIdentity.sessionId,identity:routeIdentity}),navigate:routeWorkspace,eventTarget:new EventTarget()});
const workflowStart=main.indexOf('function navigateBusinessWorkflow('),workflowEnd=main.indexOf("\nwindow.addEventListener('pf:open-workspace-workflow'",workflowStart);
check(workflowStart>0&&workflowEnd>workflowStart,'Actual workflow navigation wrapper is available to the isolated main fixture');
let overviewOptions;
const hookContext={businessConnectionFocus,businessWorkflowFocus,ctx:{session:routeIdentity},businessSwitchPending:false,navigateBusinessConnection:provider=>businessConnectionFocus.open(provider),currentTenantId:()=>routeTenant,activeBusinessProfile:()=>({id:'fixture'}),routeWorkspace,COMMERCE_SECTIONS:new Set(),renderBusinessHub:(_body,options)=>{overviewOptions=options;return{};},ensureWorkspaceStyles:key=>{styleCalls.push(key);return key==='business-overview'?Promise.resolve():new Promise((resolve,reject)=>{styleResolve=resolve;styleReject=reject;});},__importSocial:async()=>{imports++;return{renderSocialSettings:(_body,options)=>{routeRenders++;routeOptions=options;}};}};
const route=runInNewContext(main.slice(workflowStart,workflowEnd)+main.slice(start,end).replace(/import\("\.\/social-settings\.js[^"\n]*"\)/g,'__importSocial()')+'\nrenderActiveBusinessWorkspace;',hookContext),body={isConnected:true,textContent:'Current workspace'};
check(hookContext.navigateBusinessConnection('instagram')&&navigated.at(-1)==='business-social','Explicit provider handoff uses only existing social navigation');
const loading=route(body,'social');check(styleCalls[0]==='settings'&&imports===0,'Business social route waits for the actual native stylesheet bundle');styleResolve();await loading;check(imports===1&&routeRenders===1,'Native social renderer starts after styles finish');check(routeOptions.selectedProvider==='instagram'&&routeOptions.isConnectionFocusCurrent(),'Main forwards the current scoped Instagram selection after styles finish');const currentFocus=routeOptions.isConnectionFocusCurrent;routeOptions.onOpenInbox();check(navigated.at(-1)==='comms','Main passes the existing Inbox navigation callback');
const stale=route(body,'social');routeTenant='brand-b';body.textContent='Brand B editor';styleReject(Error('old request failed'));await stale;check(body.textContent==='Brand B editor'&&routeRenders===1,'Late stylesheet failure cannot overwrite a newly selected workspace');
check(!currentFocus(),'Provider focus becomes stale after changing workspace');
const current=route(body,'social');styleReject(Error('current failure'));await current;check(body.textContent.includes('Social accounts could not load'),'Current scope receives an honest stylesheet load failure');
const review={kind:'review',reviewActionId:'11111111-1111-4111-8111-111111111111'};
check(hookContext.navigateBusinessWorkflow(review)&&navigated.at(-1)==='business-overview','The real workflow helper and actual main wrapper perform scoped navigation instead of a no-op fixture dependency');
route(body,'overview');check(overviewOptions.initialWorkflowFocus?.reviewActionId===review.reviewActionId&&overviewOptions.isWorkflowFocusCurrent(),'The same main handoff forwards the exact current workflow target');
const workflowTicket=overviewOptions.isWorkflowFocusCurrent;routeTenant='brand-c';check(!workflowTicket(),'Workflow focus in the parent fixture cannot survive a tenant change');
hookContext.navigateBusinessWorkflow(review);hookContext.navigateBusinessWorkflow();route(body,'overview');check(overviewOptions.initialWorkflowFocus===undefined,'Actual generic navigation clears the previous exact workflow target');
businessConnectionFocus.destroy();businessWorkflowFocus.destroy();
console.log(JSON.stringify({ ok: true, checks, suite:'instagram-settings',nativeMounts: mounts, syntheticOnly: true }));
