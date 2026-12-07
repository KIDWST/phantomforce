/** Actual Runtime loader/renderer, synthetic native identity and status only. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/workspaces.js',import.meta.url),'utf8');
const stateSource=source.slice(source.indexOf('const workerRuntime ='),source.indexOf('const LOCAL_CORE_WORKERS'));
const loaderSource=source.slice(source.indexOf('async function loadWorkerRuntime()'),source.indexOf('\nfunction bindActions('));
const renderSource=source.slice(source.indexOf('function renderRuntime('),source.indexOf('/* =============================== MONEY'));
assert.ok(stateSource&&loaderSource&&renderSource);
let checks=0;const check=(value,label)=>{assert.ok(value,label);checks++;};
const fixture=()=>{
 let account={tenant:'phantomforce-internal',token:'synthetic-A',sessionId:'session-A',userId:'owner-A',orgId:'phantomforce-internal',orgRole:'owner',role:'admin'};
 const requests=[],pending=[],host=new EventTarget(),root={isConnected:true,innerHTML:''},handlers={};
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const context=createContext({AbortController,AbortSignal,Date,window:host,currentTenantId:()=>account.tenant,session:{get:()=>({...account}),token:()=>account.token},store:{state:{toolSpine:[{name:'Static gateway',mode:'active',role:'A product definition',path:'Protected system'},{name:'Static workflow',mode:'setup-ready',role:'A workflow definition'}],activity:[{toolId:'test',who:'BROWSER_ACTIVITY_IS_NOT_RUNTIME_PROOF',at:new Date().toISOString()}]}},navigator:{userAgent:'Synthetic browser',platform:'Synthetic platform',onLine:true},esc,ago:()=> 'just now',kv:(label,value)=>'<div>'+esc(label)+':'+value+'</div>',bindActions:(_el,value)=>Object.assign(handlers,value),fetch:(url,init)=>{requests.push({url,init});return new Promise(resolve=>pending.push(resolve));},root});
 const run=script=>runInContext(script,context);run(stateSource+loaderSource+renderSource);
 const response=(workers=[],extra={})=>({ok:true,status:200,json:async()=>({ok:true,workforce:{workers,summary:{total:999999}},...extra})});
 return{run,requests,pending,host,root,handlers,response,set(value){account={...account,...value};}};
};
{
 const f=fixture(),job=f.run('loadWorkerRuntime()');
 check(f.requests[0].init.headers['x-phantomforce-business']==='phantomforce-internal'&&f.requests[0].init.headers['x-phantomforce-session']==='session-A'&&f.requests[0].init.headers.Authorization==='Bearer synthetic-A','read pins native business, original session and bearer');
 check(f.requests[0].init.cache==='no-store'&&f.requests[0].init.referrerPolicy==='no-referrer'&&f.requests[0].init.signal instanceof AbortSignal,'private read has no-store/no-referrer and cancellation');
 f.run('renderRuntime(root,()=>{})');
 check(f.root.innerHTML.includes('Checking')&&f.root.innerHTML.includes('Unknown')&&!f.root.innerHTML.includes('BROWSER_ACTIVITY_IS_NOT_RUNTIME_PROOF'),'loading cannot use browser activity or stale counts as runtime evidence');
 f.pending.shift()({ok:false,status:503,json:async()=>({ok:false,error:'RAW_INTERNAL_FAILURE'})});await job;f.run('renderRuntime(root,()=>{})');
 check(f.root.innerHTML.includes('Unavailable')&&f.root.innerHTML.includes('Unknown')&&f.root.innerHTML.includes('Not verified')&&!f.root.innerHTML.includes('RAW_INTERNAL_FAILURE'),'failure is friendly unavailable/unknown, never verified zero');
 check(f.root.innerHTML.includes('Workspace capabilities')&&f.root.innerHTML.includes('product capability definitions')&&f.root.innerHTML.includes('Defined')&&!f.root.innerHTML.includes('chip-active')&&!f.root.innerHTML.includes('chip-setup-ready'),'static capability definitions cannot show green active/setup badges');
 check(!f.root.innerHTML.includes('Last evidence')&&!f.root.innerHTML.includes('Gateway</span>'),'worker response cannot claim gateway health or use arbitrary activity as evidence');
 f.handlers['refresh-runtime']();check(f.requests.length===2,'explicit Retry reads the source once');
 f.pending.shift()(f.response());await new Promise(resolve=>setTimeout(resolve,0));f.run('renderRuntime(root,()=>{})');
 check(f.root.innerHTML.includes('Available')&&f.root.innerHTML.includes('<b>0</b>')&&!f.root.innerHTML.includes('999999'),'verified empty uses zero actual worker entries, not unrelated summary totals');
 check(f.root.innerHTML.includes('current source returned no worker entries')&&f.root.innerHTML.includes('status response, not an execution receipt'),'successful empty response does not imply execution');
 const before=f.requests.length;f.root.isConnected=false;f.handlers['refresh-runtime']();check(f.requests.length===before,'detached old Runtime control cannot start a request');
}
{
 const f=fixture(),job=f.run('loadWorkerRuntime()');f.pending.shift()(f.response([{id:'synthetic',name:'Saved <img src=x>',state:'active',role:'Synthetic worker',metric_source:'Definition only; no recent ledger record'}]));await job;f.run('renderRuntime(root,()=>{})');
 check(f.root.innerHTML.includes('Server worker snapshot')&&f.root.innerHTML.includes('Reported: active')&&f.root.innerHTML.includes('Definition only; no recent ledger record'),'successful native snapshot retains reported state and provenance without calling it running');
 check(f.root.innerHTML.includes('&lt;img src=x&gt;')&&!f.root.innerHTML.includes('<img src=x>'),'server worker labels are escaped');
 const refresh=f.run('loadWorkerRuntime()');check(f.run('workerRuntime.workforce===null&&workerRuntime.checkedAt===""'),'refresh removes cached readiness immediately');
 f.pending.shift()(f.response([null]));await refresh;
 check(f.run('workerRuntime.state==="error"&&workerRuntime.workforce===null'),'malformed worker list is unavailable rather than a render exception');
}
for(const status of[401,403]){
 const f=fixture();let reads=0,cancels=0;const job=f.run('loadWorkerRuntime()');f.pending.shift()({ok:false,status,body:{cancel:async()=>{cancels++;}},json:()=>{reads++;return new Promise(()=>{});}});await job;f.run('renderRuntime(root,()=>{})');
 check(reads===0&&cancels===1&&f.run('workerRuntime.workforce===null&&workerRuntime.state==="error"'),'current '+status+' clears runtime source before held/malformed private body');
 check(f.root.innerHTML.includes('Current access could not be verified')&&!f.root.innerHTML.includes('Server worker snapshot'),'denied source never retains private worker output');
}
{
 const f=fixture(),old=f.run('loadWorkerRuntime()'),releaseA=f.pending.shift();f.set({tenant:'other-synthetic-business',orgId:'other-synthetic-business',token:'synthetic-B',sessionId:'session-B',userId:'owner-B'});const next=f.run('loadWorkerRuntime()');
 check(f.requests[0].init.signal.aborted&&f.requests[1].init.headers['x-phantomforce-business']==='other-synthetic-business','scope change aborts A and pins B');
 f.pending.shift()(f.response([{name:'Current B',state:'standby'}]));await next;let reads=0;releaseA({ok:false,status:403,json:()=>{reads++;return new Promise(()=>{});},body:{cancel:async()=>{}}});await old;
 check(reads===0&&f.run('workerRuntime.state==="ready"&&workerRuntime.workforce.workers[0].name==="Current B"'),'stale A denial cannot parse or purge B source');
 f.run('renderRuntime(root,()=>{})');check(f.root.innerHTML.includes('Current B'),'current B snapshot stays visible after old denial');
}
{
 const f=fixture(),job=f.run('loadWorkerRuntime()');f.host.dispatchEvent(new Event('pf:business-switch-start'));
 check(f.requests[0].init.signal.aborted&&f.run('workerRuntime.workforce===null&&workerRuntime.state==="idle"'),'switch start immediately invalidates pending private source');
 f.pending.shift()(f.response([{name:'Old A',state:'active'}]));await job;
 check(f.run('workerRuntime.workforce===null'),'late response after switch-start cannot restore old source');
}
console.log(JSON.stringify({ok:true,checks,fixtureOnly:true,providerRequests:0,realServiceActions:0}));
