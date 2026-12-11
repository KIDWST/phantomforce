import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {socialConnectorsFromResponse,socialPreflightFromResponse} from '../app/js/social-connection-state.js';
import {BUSINESS_PROFILES,businessNavigation} from '../app/js/business-profiles.js';
import {createGenericSocialOAuthClient,createGenericSocialPopupFlow,GENERIC_SOCIAL_CHANGED_EVENT,GENERIC_SOCIAL_CALLBACK_PROTOCOL} from '../app/js/social-oauth-client.js';
import {createMetricoolAnalyticsClient} from '../app/js/metricool-analytics.js';
const source=readFileSync(new URL('../app/js/social-settings.js',import.meta.url),'utf8'),settle=async()=>{for(let n=0;n<6;n++)await new Promise(resolve=>setImmediate(resolve));},response=(payload,ok=true)=>new Response(JSON.stringify(payload),{status:ok?200:503});
const provider=(extra={})=>({provider:'tiktok',name:'TikTok',globallyAvailable:true,connectionStatus:'AVAILABLE_TO_CONNECT',capabilityStatus:'NOT_CONNECTED',...extra}),status=(tenant,row=provider(),extra={})=>({ok:true,tenant_id:tenant,can_manage_accounts:true,social_connections:{providers:[row]},...extra});
const attemptId='A'.repeat(43),state='S'.repeat(43),origin='https://app.phantomforce.online',redirectUri=origin+'/app/social-callback.html';
const studioBrand={id:'fixture-brand',name:'Fixture Brand'};
const studioReport={network:'instagram',from:'2026-11-24',to:'2026-12-07',observedAt:'2026-12-08T17:00:00Z',columns:[],rows:[],partial:false};
const studioMetricool=(connection={},report=studioReport)=>response({ok:true,tenant_id:'client-chicagoshots',canManage:true,connection:{state:'ready',version:1,brands:[studioBrand],selectedBrand:studioBrand,networks:['instagram','facebook','youtube'],lastRefreshedAt:'2026-12-08T17:00:00Z',pending:false,...connection},report});
class Root{isConnected=true;nodes=[];set innerHTML(value){this.html=value;const root=this;this.nodes=[...value.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)].map(([,tag,attrs])=>{const attributes=Object.fromEntries([...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([,key,value])=>[key,value||'']));return{tag,attributes,isConnected:true,dataset:Object.fromEntries(Object.entries(attributes).filter(([key])=>key.startsWith('data-')).map(([key,value])=>[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase()),value])),disabled:'disabled'in attributes,fields:{},addEventListener(name,fn){this['on'+name]=fn;},replaceWith(previous){root.nodes[root.nodes.indexOf(this)]=previous;},querySelector(){return{};},reset(){}};});}get innerHTML(){return this.html;}querySelectorAll(selector){const[,attr,value]=selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)||[];return this.nodes.filter(node=>attr in node.attributes&&(value===undefined||node.attributes[attr]===value));}querySelector(selector){return this.querySelectorAll(selector)[0]||null;}async click(selector){const node=this.querySelector(selector);assert.ok(node,selector);assert.equal(node.disabled,false);await node.onclick?.();await settle();}}
function harness(owner=false,tenant='business-a'){
 const h={tenant,token:'fixture-auth-a',requests:[],listeners:new Map(),accounts:[{id:'tiktok',name:'TikTok',color:'#000',enabled:false},{id:'instagram',name:'Instagram',color:'#e1306c',enabled:false}],saves:0,blocked:true,native:{mounts:0,refreshed:0,destroyed:0},phase:'pending'};
 h.fetcher=async url=>url.startsWith('/api/business-workspaces/metricool') ? studioMetricool() : response(status(h.tenant));
 const windowObject={location:{origin,hostname:'app.phantomforce.online'},open(){if(h.blocked)return null;return h.popup={closed:false,location:{replace(url){h.popup.url=url;}},close(){h.popup.closed=true;}};},addEventListener(name,fn){if(!h.listeners.has(name))h.listeners.set(name,new Set());h.listeners.get(name).add(fn);},removeEventListener(name,fn){h.listeners.get(name)?.delete(fn);if(!h.listeners.get(name)?.size)h.listeners.delete(name);},dispatchEvent(event){for(const fn of [...h.listeners.get(event.type)||[]])void fn(event);return true;}};
 const context={currentTenantId:()=>h.tenant,accessSession:{token:()=>h.token,get:()=>({canManageAccess:owner,sessionId:'fixture-current-login',userId:'fixture-current-owner'})},loadSocialAccounts:()=>h.accounts.map(row=>({...row})),saveSocialAccounts:rows=>{h.accounts=rows;h.saves++;},socialConnectorsFromResponse,GENERIC_SOCIAL_CHANGED_EVENT,
 renderInstagramSettings:(_el,options)=>{h.native.mounts++;h.native.options=options;return{refresh(){h.native.refreshed++;},destroy(){h.native.destroyed++;}};},renderFacebookPagesSettings:()=>({refresh(){},destroy(){}}),renderYouTubeWorkspaceSettings:()=>({refresh(){},destroy(){}}),openMetaProviderSetup:options=>h.native.setupOptions=options,openGmailProviderSetup(){},
 AbortController,URL,Date,setTimeout,clearTimeout,CustomEvent:class{constructor(type,{detail}={}){this.type=type;this.detail=detail;}},FormData:class{constructor(form){this.fields=form.fields;}get(key){return this.fields[key];}*[Symbol.iterator](){yield*Object.entries(this.fields);}},window:windowObject,
 fetch:async(url,options)=>{h.requests.push({url,...options});return h.fetcher(url,options);}};
 context.createGenericSocialOAuthClient=options=>createGenericSocialOAuthClient({...options,fetcher:context.fetch,eventTarget:windowObject});context.createGenericSocialPopupFlow=options=>createGenericSocialPopupFlow({...options,windowObject,wait:async()=>{}});
 context.createMetricoolAnalyticsClient=options=>createMetricoolAnalyticsClient({...options,fetcher:context.fetch,eventTarget:windowObject});
 h.render=runInNewContext(source.replace(/^import .*;\r?$/gm,'').replace(/^export /gm,'')+'\nrenderSocialSettings;',context);h.root=new Root();h.controller=h.render(h.root,{standalone:true});
 h.emit=async(name,event)=>{for(const fn of [...h.listeners.get(name)||[]])await fn(event);await settle();};
 h.receipt=phase=>({ok:true,tenant_id:'business-a',attempt:{attemptId,attemptVersion:1,platform:'tiktok',phase,expiresAt:Date.now()+60000,freshAuthRequired:phase==='failed',message:'Fixed public status.'}});
 h.start=()=>({ok:true,tenant_id:'business-a',oauth:{platform:'tiktok',attemptId,attemptVersion:1,state,callbackOrigin:origin,redirectUri,expiresAt:Date.now()+60000,authorizationUrl:'https://www.tiktok.com/v2/auth/authorize/?state='+state+'&redirect_uri='+encodeURIComponent(redirectUri)}});
 h.callback=patch=>h.emit('message',{origin,source:h.popup,data:{protocol:GENERIC_SOCIAL_CALLBACK_PROTOCOL,type:'authorization_response',state,code:'synthetic-private-code'},...patch});return h;}
for(const profile of Object.values(BUSINESS_PROFILES))assert.equal(businessNavigation(profile).filter(row=>row.id==='business-social').length,1);
const expired=socialConnectorsFromResponse({...status('business-a',provider({connectionStatus:'REAUTH_REQUIRED'})),social_analytics:{connectors:[{id:'tiktok',configured:true}]}});assert.equal(expired[0].configured,false,'Expired customer authorization overrides legacy configured flags.');assert.equal(socialPreflightFromResponse(status('business-a',provider({globallyAvailable:false}))).platforms[0].canStartOAuth,false);
const h=harness();await settle();assert.match(h.root.innerHTML,/Ready to connect/);assert.doesNotMatch(h.root.innerHTML,/data-social-provider-form|Set up provider/);assert.equal(h.requests[0].headers['x-phantomforce-business'],'business-a');assert.equal(h.requests[0].headers.Authorization,'Bearer fixture-auth-a');assert.equal(h.native.mounts,1);assert.equal(h.root.querySelector('[data-social-open="instagram"]'),null);const native=h.root.querySelector('[data-native-instagram-settings]');await h.root.click('[data-social-refresh]');assert.equal(h.native.refreshed,1);assert.equal(h.root.querySelector('[data-native-instagram-settings]'),native);
h.fetcher=async(url)=>url.endsWith('/start')?response(h.start()):url.endsWith('/complete')?response(h.receipt('completed')):response(status('business-a'));
await h.root.click('[data-social-open="tiktok"]');assert.match(h.root.innerHTML,/browser blocked/);assert.ok(h.root.querySelector('[data-social-continue]'));assert.doesNotMatch(h.root.innerHTML,/social-continue[^>]*href/);const startRequest=h.requests.find(row=>row.url.endsWith('/start'));assert.deepEqual(JSON.parse(startRequest.body),{platform:'tiktok'});assert.equal(startRequest.headers['x-phantomforce-business'],'business-a');
h.blocked=false;await h.root.click('[data-social-continue]');assert.ok(h.popup.url.startsWith('https://www.tiktok.com/'));const beforeForeign=h.requests.length;await h.callback({origin:'https://attacker.example'});await h.callback({source:{}});await h.callback({data:{protocol:GENERIC_SOCIAL_CALLBACK_PROTOCOL,type:'authorization_response',state:'X'.repeat(43),code:'foreign-code'}});await h.emit('message',{origin,data:{protocol:'phantomforce.social-oauth.v1',tenant_id:'business-b',type:'connected'}});assert.equal(h.requests.length,beforeForeign,'Foreign origin/source/state/tenant signals cannot complete or refresh the active account.');
await h.callback();assert.equal(h.requests.filter(row=>row.url.endsWith('/complete')).length,1);assert.deepEqual(JSON.parse(h.requests.find(row=>row.url.endsWith('/complete')).body),{attemptId,attemptVersion:1,state,code:'synthetic-private-code'});assert.match(h.root.innerHTML,/Social account connected/);assert.doesNotMatch(h.root.innerHTML,/Waiting for sign-in|Continue sign-in/);
h.fetcher=async()=>response(status('business-a',provider({connectionStatus:'CONNECTED',username:'@studio',capabilityStatus:'ANALYTICS_READY'})));await h.controller.refresh();assert.match(h.root.innerHTML,/@studio/);assert.match(h.root.innerHTML,/Analytics authorized/);assert.match(h.root.innerHTML,/Publishing permission needed/);await h.root.click('[data-social-disconnect="tiktok"]');h.fetcher=async()=>response({error:'Connection service unavailable'},false);await h.root.click('[data-confirm-disconnect="tiktok"]');assert.equal(h.saves,0);assert.match(h.root.innerHTML,/Connection service unavailable/);h.fetcher=async url=>url.endsWith('/disconnect')?response({ok:true,tenant_id:'business-a'}):response(status('business-a'));await h.root.click('[data-confirm-disconnect="tiktok"]');assert.equal(h.saves,1);assert.match(h.root.innerHTML,/Connection removed from this business/);assert.equal(JSON.parse(h.requests.filter(row=>row.url.endsWith('/disconnect')).at(-1).body).tenant_id,'business-a');
h.fetcher=async()=>response(status('business-b',provider({connectionStatus:'CONNECTED',username:'Private B identity'})));await h.controller.refresh();assert.match(h.root.innerHTML,/another business/);assert.doesNotMatch(h.root.innerHTML,/Private B identity|is-connected/);let resolveOld;h.fetcher=()=>new Promise(resolve=>resolveOld=resolve);const stale=h.controller.refresh(),oldRequest=h.requests.at(-1);h.tenant='business-b';h.token='fixture-auth-b';await h.emit('pf:business-switch-start');assert.equal(oldRequest.signal.aborted,true);const before=h.root.innerHTML;resolveOld(response(status('business-a',provider({connectionStatus:'CONNECTED',username:'Private A identity'}))));await stale;assert.equal(h.root.innerHTML,before);assert.equal(before,'','Scope switch clears private parent content');assert.equal(h.listeners.size,0);assert.equal(h.native.destroyed,1);h.controller.destroy();assert.equal(h.native.destroyed,1);
const owner=harness(true);owner.fetcher=async url=>url.endsWith('/setup')?response({ok:true,setup:{providers:[{id:'tiktok',name:'TikTok',consoleUrl:'https://developers.tiktok.com/',idLabel:'Client key',secretLabel:'Secret',callbackUrl:redirectUri}]}}):response(status('business-a',provider({globallyAvailable:false,connectionStatus:'PLATFORM_UNCONFIGURED'})));await settle();await owner.controller.refresh();await owner.root.click('[data-social-setup="tiktok"]');assert.match(owner.root.innerHTML,/data-social-provider-form method="dialog"/);assert.match(owner.root.innerHTML,/type="password" autocomplete="new-password"/);assert.ok(owner.root.innerHTML.includes('readonly value="'+redirectUri+'"'));owner.native.options.onOpenPlatformSetup({isConnected:true});assert.equal(owner.native.setupOptions.getTenant(),'business-a');assert.equal(owner.native.setupOptions.getToken(),'fixture-auth-a');owner.controller.destroy();
const reconnect=harness();await settle();reconnect.fetcher=async url=>url.endsWith('/start')?response(reconnect.start()):url.endsWith('/complete')?response(reconnect.receipt('completed')):response(status('business-a',provider({connectionStatus:'CONNECTED',connectionUpdatedAt:'old-revision'})));await reconnect.controller.refresh();await reconnect.root.click('[data-social-open="tiktok"]');reconnect.fetcher=async()=>response(status('business-a',provider({connectionStatus:'CONNECTED',connectionUpdatedAt:'changed-but-unproved'})));await reconnect.controller.refresh();assert.match(reconnect.root.innerHTML,/Waiting for sign-in/,'Old or unrelated connection timestamps cannot finish a new attempt');reconnect.blocked=false;await reconnect.root.click('[data-social-continue]');reconnect.fetcher=async url=>url.endsWith('/complete')?response(reconnect.receipt('completed')):response(status('business-a',provider({connectionStatus:'CONNECTED',connectionUpdatedAt:'accepted-revision'})));await reconnect.callback();assert.doesNotMatch(reconnect.root.innerHTML,/Waiting for sign-in|Continue sign-in/);reconnect.controller.destroy();
const reader=harness();await settle();reader.fetcher=async()=>response(status('business-a',provider(),{can_manage_accounts:false}));await reader.controller.refresh();assert.equal(reader.root.querySelector('[data-social-open="tiktok"]').disabled,true);assert.match(reader.root.innerHTML,/business administrator must manage/);assert.doesNotMatch(reader.root.innerHTML,/data-social-disconnect|data-social-selection/);reader.controller.destroy();
const studio=harness(false,'client-chicagoshots');
await settle();
const metricoolRead=studio.requests.find(request=>request.url==='/api/business-workspaces/metricool');
assert.equal(metricoolRead.method,'GET');
assert.equal(metricoolRead.headers['x-phantomforce-business'],'client-chicagoshots');
assert.equal(studio.root.querySelector('[data-social-metricool-status]').textContent,'Metricool connected');
assert.equal(studio.root.querySelector('[data-social-metricool-brand]').textContent,'Fixture Brand');
assert.equal(studio.root.querySelector('[data-social-metricool-network-count]').textContent,'3');
assert.equal(studio.root.querySelector('[data-social-metricool-reports]').textContent,'1');
assert.match(studio.root.querySelector('[data-social-metricool-networks]').innerHTML,/Instagram[\s\S]*Facebook[\s\S]*YouTube/);
assert.match(studio.root.innerHTML,/<details class="social-direct-settings" data-social-direct><summary>Optional direct connections/);
assert.equal(studio.root.querySelector('[data-social-setup-needed]'),null);
assert.equal(studio.native.mounts,0);
assert.deepEqual(studio.requests.map(row=>row.url),['/api/business-workspaces/metricool'],'Opening Social accounts only checks Metricool');
await studio.root.click('[data-social-metricool-refresh]');
assert.equal(studio.native.refreshed,0);
assert.ok(studio.requests.every(row=>row.url.startsWith('/api/business-workspaces/metricool')),'Refreshing Metricool leaves the optional providers idle');
const direct=studio.root.querySelector('[data-social-direct]');
direct.open=true;
direct.ontoggle();
await settle();
assert.equal(studio.native.mounts,1);
assert.ok(studio.root.innerHTML.indexOf('data-social-metricool-network-count') < studio.root.innerHTML.indexOf('data-social-setup-needed'));
assert.doesNotMatch(studio.root.innerHTML,/click connect/i);
assert.equal(studio.root.querySelector('[data-social-authorized]').textContent,'0','Metricool reports do not count as a direct social authorization');
studio.native.options.onConnectionStatus({authorized:2,setupRequired:false});
assert.equal(studio.root.querySelector('[data-social-authorized]').textContent,'2');
assert.equal(studio.root.querySelector('[data-social-providers-checked]').textContent,'2');
studio.native.options.onConnectionStatus(null);
assert.equal(studio.root.querySelector('[data-social-providers-checked]').textContent,'1','A failed native status check cannot count as verified');
async function checkStudioMetricool(fixture) {
 studio.fetcher=async url=>url.startsWith('/api/business-workspaces/metricool') ? fixture() : response(status(studio.tenant));
 await studio.root.click('[data-social-metricool-refresh]');
 return ['status','network-count','reports'].map(key=>studio.root.querySelector(`[data-social-metricool-${key}]`).textContent);
}
assert.deepEqual(await checkStudioMetricool(()=>studioMetricool({state:'authorized'},null)),['Metricool connected','3','0'],'Brand networks remain visible before any report exists');
assert.deepEqual(await checkStudioMetricool(()=>studioMetricool({state:'attention'})),['Metricool needs attention. Refresh accounts to verify the saved coverage.','3','1']);
const inventoryRefresh=studio.requests.find(request=>request.url==='/api/business-workspaces/metricool/accounts');
assert.equal(inventoryRefresh.method,'POST');assert.deepEqual(JSON.parse(inventoryRefresh.body),{expectedVersion:1});
assert.deepEqual(await checkStudioMetricool(()=>studioMetricool({networks:undefined})),['Metricool connected','—','1'],'Older report evidence does not prove the current inventory');
assert.match(studio.root.querySelector('[data-social-metricool-networks]').innerHTML,/Instagram[\s\S]*Saved report/);
assert.deepEqual(await checkStudioMetricool(()=>studioMetricool({networks:[],state:'authorized'},null)),['Metricool connected','0','0']);
assert.deepEqual(await checkStudioMetricool(()=>new Response('{}',{status:403})),['Workspace owner or admin access required','—','—']);
studio.fetcher=async()=>response({error:'Direct account status unavailable'},false);
await studio.root.click('[data-social-refresh]');
assert.match(studio.root.innerHTML,/Direct account status unavailable/);
assert.doesNotMatch(studio.root.innerHTML,/Provider setup required|data-social-open=/,'Unverified direct accounts never suggest new authorization or app setup');
studio.controller.destroy();
const hub = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8');
assert.doesNotMatch(hub, /markAnalyticsOAuthConnected|startAnalyticsOAuthPolling/, 'Analytics must use the same verified connection flow, never a second popup authority.');
assert.match(hub, /GENERIC_SOCIAL_CHANGED_EVENT/); assert.doesNotMatch(hub, /pf\.social\.oauth\.last/);
const completion = hub.slice(hub.indexOf('async function handleSocialOAuthComplete'), hub.indexOf('function ensureSocialOAuthListener'));
let refreshes = 0;
const callback = runInNewContext(completion + '\nhandleSocialOAuthComplete;', { analyticsTenantId: () => 'business-a', analyticsMount: { isConnected: true }, analyticsConnectorState: {}, loadSocialAccounts: () => [], analyticsOpts: {}, refreshLiveAnalytics: async () => { refreshes++; } });
await callback({ tenant_id: 'business-b', platform: 'tiktok' }); assert.equal(refreshes, 0);
await callback({ tenant_id: 'business-a', platform: 'instagram' }); assert.equal(refreshes, 0, 'Native Instagram cannot be treated as a generic grant.');
await callback({ tenant_id: 'business-a', platform: 'tiktok' }); assert.equal(refreshes, 1);
const defaults = hub.slice(hub.indexOf('function defaultSocialAccounts()'), hub.indexOf('export function loadSocialAccounts'));
for (const tenant of ['occasionally-odd', 'phantomforce-internal', 'future-business']) {
  const rows = runInNewContext(defaults + '\ndefaultSocialAccounts();', { currentTenantId: () => tenant, store: { state: { workspaces: [] } }, PLATFORMS: [{ id: 'instagram', handle: 'officialchicagoshots' }] });
  assert.equal(rows[0].handle, '', 'Other businesses never inherit ChicagoShots public handles.');
}
console.log('Social accounts flow passed: native Instagram mount/lifecycle plus unrelated generic provider scoped authorization, controlled popup recovery, authenticated completion, disconnect failures, permissions, stale response rejection, and business defaults.');
