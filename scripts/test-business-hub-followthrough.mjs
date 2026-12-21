// Actual Hub and native record/project stores over owned synthetic loopback HTTP.
import assert from'node:assert/strict';import{spawn}from'node:child_process';import{existsSync,mkdirSync,readFileSync,writeFileSync,mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{createHash,randomUUID}from'node:crypto';import{createServer}from'node:http';import path from'node:path';import{fileURLToPath}from'node:url';import{register}from'tsx/esm/api';import Fastify from 'fastify';
const unregister=register(),{createBusinessRecord,listBusinessRecords,updateBusinessRecord}=await import('../server/src/business-workspaces/business-records.ts'),{createProjectBookingStore}=await import('../server/src/business-workspaces/project-booking-storage.ts'),{createProjectBookingService}=await import('../server/src/business-workspaces/project-booking-service.ts');
const repo=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(repo,'tmp/business-followthrough',new Date().toISOString().replace(/[:.]/gu,'-')),privateRoot=mkdtempSync(path.join(tmpdir(),'pf-followthrough-')),tenant='client-chicagoshots',actor={tenantId:tenant,userId:'synthetic-owner',authSessionId:'synthetic-session'},now=Date.parse('2026-12-07T16:00Z'),encryption=async()=>({secret:'synthetic-'.repeat(12),keyId:'synthetic'});mkdirSync(artifacts,{recursive:true});
const projectService=createProjectBookingService({store:createProjectBookingStore({root:path.join(privateRoot,'projects'),encryption,authorize:()=>true}),now:()=>now}),form=(await projectService.publicForm()).form;const request=await projectService.submit({idempotencyKey:'synthetic-followthrough-project',formId:form.formId,formVersion:form.version,formDigest:form.digest,answers:{project_type:'Sports or athlete',project_brief:'FULL ORIGINAL PRIVATE BRIEF <img src=x onerror=alert(1)>',name:'Synthetic client',email:'synthetic@example.test',date_start:'2027-01-03',date_end:'2027-01-05'},website:'',startedAt:now-10000,attribution:{}});
const {registerProjectHandoffRoutes}=await import('../server/src/business-workspaces/project-handoff-routes.ts'),native=Fastify({logger:false}),nativeSession={id:'db:synthetic-session',userId:'synthetic-owner',authSessionId:'synthetic-session',orgId:tenant,businessTenantId:tenant,memberships:[{orgId:tenant,orgName:'Synthetic',role:'owner'}]};registerProjectHandoffRoutes(native,{projectRoot:path.join(privateRoot,'projects'),recordRoot:path.join(privateRoot,'records'),encryption,now:()=>now,loadCurrentSession:async()=>structuredClone(nativeSession),canWrite:async()=>true,authorize:(req,reply)=>{if(req.headers.authorization==='Bearer synthetic')return structuredClone(nativeSession);reply.code(401).send({ok:false});return undefined;}});
const chrome=['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync);assert(chrome);let origin,browser,cdp,checks=0,mode='good',held=null;const requests=[],blocked=[],notices=[],pause=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,n)=>{assert(v,n);checks++;};
const stub=`export const ctx={session:{database:true,sessionId:'synthetic-session',userId:'synthetic-owner',get orgRole(){return qa.role;}}};export const currentWs=()=>qa.tenant;export const currentTenantId=currentWs;export const session={token:()=>qa.token,get:()=>ctx.session};export const friendlyBackendError=()=> 'Fixture accounting unavailable';export const store={state:{media:[],businessWorkItems:[]}};export const uid=()=> 'synthetic';export const pushActivity=()=>{};`;
const financePrefix = '/api/business-workspaces/chicagoshots/projects/';
const invoiceId = 'fixture-project-invoice';
const expenseId = '6228293d-cde9-49e1-b81f-0aa799acebd1';
const receiptId = 'ca331f15-00a8-4469-a32f-0acf61397e85';
const receiptFileName = 'Synthetic fixture receipt.pdf';
const receiptBytes = Buffer.from('%PDF-1.7\nSynthetic project expense receipt\n%%EOF\n');
const receiptDigest = createHash('sha256').update(receiptBytes).digest('hex');
const financeRequests = [];
let financeMode = 'ready', canManageRecords = true, holdReceipt = false;
let releaseFinance, releaseReceipt, financedProject, emptyProject;
const receiptPath = '/api/finance/transactions/' + expenseId + '/receipt/file';
const recordsRoot = path.join(privateRoot,'records');
const correctionLedgerRoot = path.join(privateRoot,'correction-ledger');
const unavailableLedgerRoot = path.join(privateRoot,'unavailable-ledger');
const correctionInvoicesRoot = path.join(privateRoot,'correction-invoices');
const originalClientId = '7a0bd521-b5cf-43ba-8359-7cb04f3a8e2e';
const correctedClientId = '6ecece07-6a08-4654-ae63-409c4dc64a0e';
const contacts = [
 {id:originalClientId,ws:tenant,name:'Saved billing client',organization:'Fixture field operations'},
 {id:correctedClientId,ws:tenant,name:'New project client',organization:'Fixture production'},
];
const lookupContact = async (businessId,id) => businessId === tenant && contacts.some(row=>row.id===id);
const {recordFinanceExpense} = await import('../server/src/finance/finance-ledger-store.ts');
const {chicagoDate} = await import('../server/src/finance/recorded-business-date.ts');


function projectFinances(projectId, state = 'ready') {
 const envelope = {ok:true,tenant_id:tenant,project_id:projectId,today:'2026-12-12'};
 if(projectId !== financedProject?.id) return {...envelope,project_version:projectId===emptyProject?.id?emptyProject.version:null,owner_labor:null,invoices:{count:0,items:[]},expenses:{count:0,items:[]},currency_totals:[]};
 if(state === 'client-link-conflict') return {...envelope,invoices:null,expenses:null,currency_totals:[],client_link_conflicts:{invoices:true,expenses:true}};
 const ledgerUnavailable = state === 'ledger-unavailable';
 const invoiceUnavailable = state === 'invoice-unavailable';
 const invoice = {id:invoiceId,number:state === 'held'?'LATE FIXTURE INVOICE':'CS-FIXTURE-121',status:'sent',issueDate:'2026-12-08',
   issuedOn:'2026-12-09',dueDate:'2026-12-19',currency:'USD',totalMinor:120000,
   matchedMinor:ledgerUnavailable?null:50000,balanceMinor:ledgerUnavailable?null:70000};
 const usdExpense = {id:expenseId,date:'2026-12-10',description:'Synthetic location expense <img src=x onerror=alert(1)>',category:'Equipment',currency:'USD',amountMinor:4250,
   receipt:{id:receiptId,reference:'Original synthetic receipt',attachment:{fileName:receiptFileName,mediaType:'application/pdf',byteLength:receiptBytes.length,sha256:receiptDigest}}};
 const eurExpense = {id:'d1d76e45-f3a1-4fb3-954c-2687212710f1',date:'2026-12-03',description:'Synthetic travel cost',category:'Travel',currency:'EUR',amountMinor:2075};
 const ownerLabor = financedProject.metadata?.ownerLabor;
 const ownerLaborMinor = ownerLabor?.currency === 'USD' ? Math.round(ownerLabor.totalMinutes * ownerLabor.rateMinorPerHour / 60) : null;
 return {...envelope,project_version:financedProject.version,owner_labor:ownerLabor?{total_minutes:ownerLabor.totalMinutes,rate_minor_per_hour:ownerLabor.rateMinorPerHour,currency:ownerLabor.currency}:null,
   invoices:invoiceUnavailable?null:{count:1,items:[invoice]},
   expenses:ledgerUnavailable?null:{count:2,items:[usdExpense,eurExpense]},
   currency_totals:[
     {currency:'USD',invoiced_minor:invoiceUnavailable?null:120000,received_minor:invoiceUnavailable||ledgerUnavailable?null:50000,
      outstanding_minor:invoiceUnavailable||ledgerUnavailable?null:70000,expenses_minor:ledgerUnavailable?null:4250,
      net_cash_minor:invoiceUnavailable||ledgerUnavailable?null:45750,owner_labor_minor:ownerLaborMinor,
      contribution_after_owner_labor_minor:invoiceUnavailable||ledgerUnavailable||ownerLaborMinor===null?null:45750-ownerLaborMinor},
     ...ledgerUnavailable?[]:[{currency:'EUR',invoiced_minor:invoiceUnavailable?null:0,received_minor:invoiceUnavailable?null:0,
      outstanding_minor:invoiceUnavailable?null:0,expenses_minor:2075,net_cash_minor:invoiceUnavailable?null:-2075,owner_labor_minor:null,contribution_after_owner_labor_minor:null}],
   ],
 };
}

const server=createServer(async(req,res)=>{try{const u=new URL(req.url,origin),json=(status,value)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json','cache-control':'private, no-store'});res.end(JSON.stringify(value));}};
 if(u.pathname==='/qa'){res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/workspace-pulse.css"><link rel="stylesheet" href="/app/incoming-project-requests.css"><style>body{display:block!important;background:#101722;height:auto!important;overflow:auto!important}main{max-width:1400px;margin:auto;padding:12px;box-sizing:border-box;min-width:0}</style><main id="mount"></main><script type="module">import{renderBusinessHub}from'/app/js/business-hub.js';window.qa={tenant:'${tenant}',token:'synthetic',role:${JSON.stringify(canManageRecords?'owner':'member')},section:${JSON.stringify(u.searchParams.get('section')||'templates')},routes:[],notices:[],openedInvoices:[],openedClients:[],openedAccounting:[],downloads:[],mount(){qa.controller=renderBusinessHub(document.querySelector('#mount'),{section:qa.section,
 navigate:r=>qa.routes.push(r),notify:(_t,m)=>qa.notices.push(m),onOpenProjectInvoice:(id,projectId)=>qa.openedInvoices.push({id,projectId}),onOpenProjectClient:(id,record)=>qa.openedClients.push({id,projectId:record.id}),onOpenProjectAccounting:section=>qa.openedAccounting.push(section)})}};
const blobs=new Map(),createObjectURL=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
URL.createObjectURL=blob=>{const url=createObjectURL.call(URL,blob);blobs.set(url,blob);return url;};
HTMLAnchorElement.prototype.click=function(){const blob=blobs.get(this.href);if(!this.download||!blob)return click.call(this);blobs.delete(this.href);
 const name=this.download;void blob.arrayBuffer().then(bytes=>qa.downloads.push({name,type:blob.type,data:[...new Uint8Array(bytes)]}));};
qa.mount();</script>`);return;}
 if(u.pathname==='/app/js/store.js'){res.writeHead(200,{'content-type':'text/javascript'});res.end(stub);return;}if(u.pathname.startsWith('/app/')){const file=path.resolve(repo,'.'+decodeURIComponent(u.pathname));if(!file.startsWith(path.join(repo,'app')+path.sep)||!existsSync(file)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':'text/css'});res.end(readFileSync(file));return;}if(u.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}if(u.pathname==='/health')return json(200,{ok:true,service:'synthetic-fixture-only'});
 if(u.pathname === receiptPath) {
   const allowed = req.method === 'GET' && req.headers.authorization === 'Bearer synthetic' &&
     u.searchParams.get('tenant_id') === tenant && u.searchParams.get('receipt_id') === receiptId;
   financeRequests.push({path:u.pathname,method:req.method,receipt:true,allowed});
   if(!allowed) return json(403,{ok:false});
   res.writeHead(200,{'content-type':'application/pdf','cache-control':'private, no-store'});
   if(holdReceipt) {
     res.flushHeaders();
     releaseReceipt = () => { if(!res.destroyed) res.end(receiptBytes); };
   } else res.end(receiptBytes);
   return;
 }
 let body='';for await(const chunk of req)body+=chunk;const payload=body?JSON.parse(body):null;requests.push({path:u.pathname,method:req.method,body:payload});if(req.headers['x-phantomforce-business']!==tenant||req.headers['x-phantomforce-session']!=='synthetic-session')return json(403,{ok:false});
 if(u.pathname.startsWith(financePrefix) && u.pathname.endsWith('/finances')){
   const projectId = u.pathname.slice(financePrefix.length,-'/finances'.length);
   const authorized = req.headers.authorization === 'Bearer synthetic' && req.headers['x-phantomforce-business'] === tenant &&
     req.headers['x-phantomforce-session'] === 'synthetic-session' && canManageRecords;
   financeRequests.push({path:u.pathname,method:req.method,projectId,authorized});
   if(!authorized || financeMode === 'denied') return json(403,{ok:false});
   if(req.method !== 'GET') return json(405,{ok:false});
   if(financeMode === 'held' && projectId === financedProject?.id) {
     const late = projectFinances(projectId,'held');
     res.writeHead(200,{'content-type':'application/json','cache-control':'private, no-store'});
     res.flushHeaders();
     releaseFinance = () => { if(!res.destroyed) res.end(JSON.stringify(late)); };
     return;
   }
   return json(200,projectFinances(projectId,financeMode));
 }
 if(u.pathname==='/api/business-workspaces/records'){if(mode==='plans-fail'&&req.method==='GET')return json(503,{ok:false});if(req.method==='POST'){if(mode==='fail')return json(503,{ok:false});const record=await createBusinessRecord(tenant,payload,actor.userId,path.join(privateRoot,'records'));if(mode==='held'){res.writeHead(200,{'content-type':'application/json'});res.flushHeaders();held=()=>{if(!res.destroyed)res.end(JSON.stringify({ok:true,tenant_id:tenant,record}));};return;}return json(200,{ok:true,tenant_id:tenant,record});}return json(200,{ok:true,tenant_id:tenant,canManage:canManageRecords,records:await listBusinessRecords(tenant,path.join(privateRoot,'records'))});}
 if(u.pathname==='/orgs/'+tenant+'/crm')return json(200,{ok:true,tenant_id:tenant,contacts});
 if(u.pathname.startsWith('/api/business-workspaces/records/')&&req.method==='PATCH'){
   try{
     const record=await updateBusinessRecord(tenant,u.pathname.split('/').at(-1),payload,actor.userId,recordsRoot,lookupContact,{
       ledgerRoot:mode==='financial-outage'?unavailableLedgerRoot:correctionLedgerRoot,invoicesRoot:correctionInvoicesRoot,
     });
     if(record.id===financedProject?.id)financedProject=record;
     return json(200,{ok:true,tenant_id:tenant,record});
   }catch(error){
     if(Number.isInteger(error?.statusCode))return json(error.statusCode,{ok:false,error:error.message,code:error.code});
     throw error;
   }
 }
 if(u.pathname.startsWith('/api/business-workspaces/project-handoff')){const r=await native.inject({method:req.method,url:u.pathname+u.search,headers:{...req.headers,origin:'https://app.phantomforce.online'},...(payload?{payload}:{})});if(mode==='plan-lost'&&req.method==='POST'){writeFileSync(path.join(artifacts,'native-handoff-reply.json'),JSON.stringify({status:r.statusCode,body:r.body},null,2));if(r.statusCode===200)return json(503,{ok:false});}res.writeHead(r.statusCode,{'content-type':'application/json','cache-control':'private, no-store'});res.end(r.body);return;}
 if(u.pathname.startsWith('/api/business-workspaces/project-booking')){if(mode==='deny'){res.writeHead(403,{'content-type':'text/html'});res.flushHeaders();held=()=>{if(!res.destroyed)res.end('<html>PRIVATE</html>');};return;}const id=u.pathname.slice('/api/business-workspaces/project-booking/submissions/'.length);if(u.pathname.startsWith('/api/business-workspaces/project-booking/submissions/'))return json(200,{ok:true,tenant_id:tenant,canManage:true,...await projectService.detail(actor,id)});return json(200,{ok:true,tenant_id:tenant,canManage:true,...await projectService.status(actor,Number(u.searchParams.get('offset')||0))});}
 return json(503,{ok:false,error:'synthetic_fixture_unavailable'});
 }catch(error){writeFileSync(path.join(artifacts,'http-fixture-error.txt'),String(error?.stack||error));if(!res.headersSent)res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:'synthetic_failure'}));}});await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
function connect(url){const socket=new WebSocket(url),pending=new Map(),events=new Map(),errors=[];let seq=0;const ready=new Promise(r=>socket.addEventListener('open',r,{once:true}));socket.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method)events.get(m.method)?.(m.params);const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}});return{errors,on:(n,fn)=>events.set(n,fn),close:()=>socket.close(),async send(method,params={}){await ready;return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Owned browser timeout')),20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}};}
async function evaluate(expression){const r=await cdp.send('Runtime.evaluate',{expression:'{'+expression+'}',returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}async function until(expression){for(let i=0;i<150;i++){if(await evaluate(expression).catch(()=>false))return;await pause(40);}throw Error('Did not settle '+expression);}async function visit(section,width=1440){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/qa?section='+section});await until('document.querySelector("[data-business-hub]")?.getAttribute("aria-busy")==="false"');}async function shot(name, selector) {
 const clip = selector ? await evaluate(`(() => {
   const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
   return {x:rect.x+scrollX,y:rect.y+scrollY,width:rect.width,height:rect.height,scale:1};
 })()`) : null;
 const value = await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,...(clip ? {clip} : {})});
 writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(value.data,'base64'));
}
try{const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+profile,'--disable-gpu','--disable-extensions','--disable-background-networking','--no-first-run','about:blank'],{windowsHide:true,stdio:'ignore'});for(let i=0;i<100&&!existsSync(path.join(profile,'DevToolsActivePort'));i++)await pause(100);assert(existsSync(path.join(profile,'DevToolsActivePort')));const debug='http://127.0.0.1:'+readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});cdp.on('Fetch.requestPaused',e=>{const allow=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank';if(!allow)blocked.push(e.request.url);void cdp.send(allow?'Fetch.continueRequest':'Fetch.failRequest',allow?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(()=>{});});
 await visit('templates');await evaluate('document.querySelector("[data-business-template=media-day]").click();document.querySelector("[name=title]").value="Exact saved template plan";document.querySelector("[data-business-editor]").requestSubmit()');await until('document.querySelector("[data-open-saved-plan]")');const savedId=await evaluate('document.querySelector("[data-open-saved-plan]").dataset.openSavedPlan');const actual=await listBusinessRecords(tenant,path.join(privateRoot,'records'));check(actual.length===1&&actual[0].id===savedId&&actual[0].version===1,'actual template save ACK identifies exact native persisted record/id/version');check(await evaluate('qa.notices.length===1&&location.search.includes("templates")'),'success notified only after native ACK without changing route/hash');
 await evaluate('document.querySelector("[data-open-saved-plan]").click()');check(await evaluate('document.querySelector("[name=title]").value==="Exact saved template plan"'),'explicit Open saved plan opens exact acknowledged editor');await evaluate('document.querySelector("[name=title]").value="Exact saved template plan edited";document.querySelector("[data-business-editor]").requestSubmit()');await until('!document.querySelector("[data-business-editor]")&&document.querySelector("[data-open-saved-plan]")');check((await listBusinessRecords(tenant,path.join(privateRoot,'records')))[0].version===2&&requests.at(-1).method==='PATCH'&&requests.at(-1).body.expectedVersion===1,'followthrough editor uses original exact record CAS, never new duplicate');
 await visit('bookings');check((await listBusinessRecords(tenant,path.join(privateRoot,'records')))[0].title==='Exact saved template plan edited','actual native store reload retains edited saved template plan');
 await visit('templates');mode='fail';await evaluate('document.querySelector("[data-business-template=highlight-reel]").click();document.querySelector("[name=title]").value="FAILED native write";document.querySelector("[data-business-editor]").requestSubmit()');await until('document.querySelector("[data-business-form-error]")?.textContent.length>0');check(await evaluate('!document.querySelector("[data-open-saved-plan]")&&qa.notices.length===0&&document.querySelector("[name=title]").value==="FAILED native write"'),'failed native write retains editable form, no ACK action or false success toast');mode='good';
 mode='held';await evaluate('document.querySelector("[data-business-editor]").requestSubmit()');for(let i=0;i<100&&!held;i++)await pause(20);check(Boolean(held),'native saved response held after actual persistence');await evaluate('qa.token="replacement-login";window.dispatchEvent(new Event("pf:session-change"))');held();held=null;await pause(60);check(await evaluate('document.querySelector("#mount").childElementCount===0&&qa.notices.length===0'),'late persisted ACK from old native login cannot create new-session notice/action');mode='good';
 for(const width of[320,1440]){const n=requests.length;await visit('projects',width);await until('document.querySelector("[data-incoming-projects]")?.getAttribute("aria-busy")==="false"');check(await evaluate('document.body.textContent.includes("Incoming project requests")&&document.querySelectorAll("[data-incoming-project]").length===1&&!document.querySelector("[data-incoming-brief]")'),'Projects shows actual incoming source separately without private-original fetch at '+width);check(!requests.slice(n).some(r=>r.path.includes('/submissions/')),'list hydration never reads original full brief');check(await evaluate('document.querySelector("[data-incoming-project]").textContent.includes("Requested")&&!document.querySelector("[data-incoming-project]").textContent.includes("Confirmed")'),'received request never becomes production or calendar-confirmed record');await evaluate('document.querySelector("[data-incoming-open]").click()');await until('document.querySelector("[data-incoming-brief]")');check(await evaluate('document.querySelector("[data-incoming-brief]").textContent.includes("FULL ORIGINAL PRIVATE BRIEF")&&!document.querySelector("[data-incoming-brief] img")'),'explicit expansion uses actual immutable original questions and escaped answers');check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'incoming source and original fit viewport'+width);check(await evaluate('(()=>{const t=document.querySelector(".incoming-project-row time").getBoundingClientRect(),b=document.querySelector(".incoming-project-row strong").getBoundingClientRect();return t.right<=b.left||t.bottom<=b.top})()'),'Requested date and project identity do not overlap');await shot('incoming-'+width);}
 mode='plans-fail';await visit('projects');await until('document.querySelector("[data-incoming-projects]")?.getAttribute("aria-busy")==="false"');check(await evaluate('document.querySelectorAll("[data-incoming-project]").length===1&&document.body.textContent.includes("Records are unavailable")'),'Unavailable production plans never hide independently verified incoming project source');mode='good';
check((await listBusinessRecords(tenant,path.join(privateRoot,'records'))).length===2,'read-only request projection never copies or creates production records');
// The actual native write commits before the deliberately lost browser reply.
await visit('projects');await until('document.querySelector("[data-incoming-projects]")?.getAttribute("aria-busy")==="false"');await evaluate('document.querySelector("[data-incoming-open]").click()');await until('document.querySelector("[data-handoff-create]")&&!document.querySelector("[data-handoff-create]").disabled');const countBeforePlan=(await listBusinessRecords(tenant,path.join(privateRoot,'records'))).length;mode='plan-lost';await evaluate('document.querySelector("[data-handoff-create]").click()');await until('document.querySelector("[data-incoming-projects]")?.getAttribute("aria-busy")==="false"&&document.querySelector("[data-handoff-create]")?.textContent.includes("Retry original")');const originalCommand=requests.filter(r=>r.path.includes('/project-handoff/')&&r.method==='POST').at(-1);check((await listBusinessRecords(tenant,path.join(privateRoot,'records'))).length===countBeforePlan+1,'actual native handoff persisted before deliberately lost browser acknowledgement');mode='good';await evaluate('document.querySelector("[data-handoff-create]").click()');await until('document.querySelector("[data-handoff-open]")');const retryCommand=requests.filter(r=>r.path.includes('/project-handoff/')&&r.method==='POST').at(-1);check(JSON.stringify(originalCommand.body)===JSON.stringify(retryCommand.body),'unknown command retry retains exact canonical source and original cryptographic nonce');check((await listBusinessRecords(tenant,path.join(privateRoot,'records'))).length===countBeforePlan+1,'actual native retry resolves one plan without duplicate');
await evaluate('document.querySelector("[data-handoff-open]").click()');await until('document.querySelector("[data-business-editor]")');const linked=(await listBusinessRecords(tenant,path.join(privateRoot,'records'))).find(r=>r.projectRequestSource);check(await evaluate('document.querySelector("[name=title]").value=== '+JSON.stringify(linked.title)),'Open linked plan opens exact native acknowledged plan rather than first row/title guess');await evaluate('document.querySelector("[name=title]").value="Owner adjusted linked plan";document.querySelector("[data-business-editor]").requestSubmit()');await until('!document.querySelector("[data-business-editor]")');await visit('projects');await until('document.querySelector("[data-incoming-projects]")?.getAttribute("aria-busy")==="false"');await evaluate('document.querySelector("[data-incoming-open]").click()');await until('document.querySelector("[data-handoff-open]")');check(await evaluate('document.querySelector("[data-incoming-handoff]").textContent.includes("Owner adjusted linked plan")&&!document.querySelector("[data-handoff-create]")'),'fresh page resolves stable source link and current owner edits without another write');
mode='deny';await evaluate('document.querySelector("[data-incoming-refresh]").click()');await until('document.querySelector("#mount").childElementCount===0');check(await evaluate('!document.body.textContent.includes("FULL ORIGINAL")'),'incoming source403 purges all private parent before held HTML body');held?.();held=null;

 // The project detail renders a bounded, read-only view of verified finance evidence.
 mode = 'good';
 financedProject = await createBusinessRecord(tenant,{title:'Synthetic media project',kind:'project',status:'complete',clientContactId:originalClientId},actor.userId,path.join(privateRoot,'records'),lookupContact);
 emptyProject = await createBusinessRecord(tenant,{title:'Empty fixture project',kind:'project',status:'complete'},actor.userId,path.join(privateRoot,'records'));
 const panel = "document.querySelector('[data-project-finance]')";
 const status = "document.querySelector('[data-project-finance-status]')";
 const ownerLaborStatus = "document.querySelector('[data-project-owner-labor-status]')";
 const refreshFinances = "document.querySelector('[data-project-finance-refresh]').click()";
 const firstInvoice = `document.querySelector('[data-project-finance-invoice="${invoiceId}"]')`;
 const receiptButton = `document.querySelector('[data-project-finance-download="${expenseId}"]')`;
 const total = (currency, field) => `document.querySelector('[data-project-finance-currency="${currency}"] [data-project-finance-total="${field}"]')`;
 const selectProject = id => `document.querySelector('[data-select-business-record="${id}"]').click()`;
 const scrollCheck = "document.documentElement.scrollWidth<=innerWidth+1";
 for(const width of [390,1440]) {
   await visit('projects',width);
   await evaluate(selectProject(financedProject.id));
   await until(`!!${firstInvoice}&&!!${receiptButton}`);
   await until(`!!document.querySelector('[data-open-project-client="${originalClientId}"]')`);
   check(await evaluate(`document.querySelector('[data-open-project-client="${originalClientId}"]').textContent==='Open client history'`),
     'A project with an authoritative CRM contact exposes a link to that client history at '+width);
   check(await evaluate(`${panel}.textContent.includes('CS-FIXTURE-121')&&
     ${panel}.textContent.includes('Synthetic location expense <img src=x onerror=alert(1)>')&&!${panel}.querySelector('img')`),
     'Selected project escapes saved expense text alongside its exact invoice at '+width);
   check(await evaluate(`${total('USD','invoiced_minor')}.textContent.includes('1,200.00')&&
      ${total('USD','received_minor')}.textContent.includes('500.00')&&${total('USD','outstanding_minor')}.textContent.includes('700.00')&&
      ${total('USD','expenses_minor')}.textContent.includes('42.50')&&${total('USD','net_cash_minor')}.textContent.includes('457.50')&&
      ${total('EUR','expenses_minor')}.textContent.includes('20.75')&&${total('EUR','net_cash_minor')}.textContent.includes('20.75')&&
      /[-−]/u.test(${total('EUR','net_cash_minor')}.textContent)`),
     'Project amounts and signed cash after expenses remain separated by currency at '+width);
   check(await evaluate(scrollCheck),'Project finance detail fits viewport at '+width);
   await shot('project-finances-'+width,'[data-project-finance]');
 }
 await evaluate(`const f=document.querySelector('[data-project-owner-labor-form]');f.elements.hours.value='2.50';f.elements.rate.value='80.00';f.elements.currency.value='usd';f.requestSubmit()`);
 await until(`${ownerLaborStatus}?.textContent.includes('estimate saved and project totals refreshed')`);
 check(await evaluate(`${total('USD','owner_labor_minor')}.textContent.includes('200.00')&&
   ${total('USD','contribution_after_owner_labor_minor')}.textContent.includes('257.50')&&
   ${total('EUR','contribution_after_owner_labor_minor')}.textContent.includes('Unavailable')`),
   'Owner hours and internal rate save through the versioned project record and calculate only within the matching currency');
 const laborWrite = requests.filter(entry=>entry.method==='PATCH'&&entry.path==='/api/business-workspaces/records/'+financedProject.id).at(-1);
 check(laborWrite?.body?.expectedVersion===1&&financedProject.metadata.ownerLabor?.totalMinutes===150&&
   financedProject.metadata.ownerLabor?.rateMinorPerHour===8000&&financedProject.metadata.ownerLabor?.currency==='USD',
   'Owner-time save writes the exact checked values once against the current project version');
 await evaluate(`document.querySelector('[data-project-owner-labor-clear]').click()`);
 await until(`${ownerLaborStatus}?.textContent.includes('Owner-time estimate cleared.')`);
 check(await evaluate(`${total('USD','owner_labor_minor')}.textContent==='Unavailable'&&
   ${total('USD','contribution_after_owner_labor_minor')}.textContent==='Unavailable'`)&&!financedProject.metadata?.ownerLabor,
   'Clearing owner time removes only that internal estimate and restores unavailable totals');
 const openInvoice = `document.querySelector('[data-project-finance-open-invoice="${invoiceId}"]')`;
 await evaluate(`document.querySelector('[data-open-project-client="${originalClientId}"]').click()`);
 check(JSON.stringify(await evaluate('qa.openedClients'))===JSON.stringify([{id:originalClientId,projectId:financedProject.id}]),
   'Project client navigation carries the exact linked CRM contact ID');
 await evaluate(`${openInvoice}.click()`);
 check(JSON.stringify(await evaluate('qa.openedInvoices'))===JSON.stringify([{id:invoiceId,projectId:financedProject.id}]),
   'Project invoice action resolves the exact saved invoice ID');
 await evaluate(`${receiptButton}.click()`);
 await until('qa.downloads.length===1');
 check(JSON.stringify(await evaluate('qa.downloads[0]'))===JSON.stringify({name:receiptFileName,type:'application/pdf',data:[...receiptBytes]}),
   'Project expense downloads the original receipt filename and bytes with current authority');
 check(financeRequests.some(entry=>entry.projectId===financedProject.id&&entry.authorized===true&&entry.method==='GET')&&
   financeRequests.some(entry=>entry.receipt===true&&entry.allowed===true),
   'Project finance and original receipt requests honor current business and authorization');

 holdReceipt = true;
 await evaluate(`${receiptButton}.click()`);
 for(let index=0;index<100&&!releaseReceipt;index++)await pause(20);
 check(Boolean(releaseReceipt),'Original receipt response is held after its protected GET');
 await evaluate(selectProject(emptyProject.id));
 await until(`${panel}?.textContent.includes('No invoices linked to this project.')`);
 releaseReceipt();releaseReceipt = undefined;
 holdReceipt = false;
 await pause(100);
 check(await evaluate('qa.downloads.length===1'),'A receipt response from the former selection cannot download after switching projects');
 await evaluate(selectProject(financedProject.id));
 await until(`!!${firstInvoice}&&!!${receiptButton}`);

 financeMode = 'ledger-unavailable';
 await evaluate(refreshFinances);
 await until(`!!${firstInvoice} && !${receiptButton}`);
 check(await evaluate(`${total('USD','invoiced_minor')}.textContent.includes('1,200.00')&&
   ${total('USD','received_minor')}.textContent.includes('Unavailable')&&${total('USD','expenses_minor')}.textContent.includes('Unavailable')&&
   ${total('USD','net_cash_minor')}.textContent.includes('Unavailable')`),
   'A ledger outage preserves verified invoices and cannot substitute zeros for unavailable payment and expense evidence');

 financeMode = 'invoice-unavailable';
 await evaluate(refreshFinances);
 await until(`!${firstInvoice}&&!!${receiptButton}`);
 check(await evaluate(`${total('USD','expenses_minor')}.textContent.includes('42.50')&&
   ${total('USD','invoiced_minor')}.textContent.includes('Unavailable')&&${total('USD','net_cash_minor')}.textContent.includes('Unavailable')`),
   'An invoice outage preserves verified expenses and cannot substitute zero invoiced');

 financeMode = 'client-link-conflict';
 await evaluate(refreshFinances);
 await until(`${status}?.textContent.includes('different client')`);
 check(await evaluate(`${status}.getAttribute('role')==='alert'&&
   document.querySelector('[data-project-finance-accounting="invoices"]')?.textContent==='Review invoice link'&&
   document.querySelector('[data-project-finance-accounting="receipts"]')?.textContent==='Review expense link'`),
   'A cross-client finance link raises an actionable warning with source-specific repair actions');
 await evaluate(`document.querySelector('[data-project-finance-accounting="invoices"]').click()`);
 await evaluate(`document.querySelector('[data-project-finance-accounting="receipts"]').click()`);
 const accountingSections = await evaluate('qa.openedAccounting');
 check(JSON.stringify(accountingSections)===JSON.stringify(['invoices','receipts']),
   'The client-link warning opens the matching invoice or expense list in Accounting: '+JSON.stringify(accountingSections));

 financeMode = 'held';
 await evaluate(refreshFinances);
 for(let index=0;index<100&&!releaseFinance;index++)await pause(20);
 check(Boolean(releaseFinance),'First project response is held while selection changes');
 await evaluate(selectProject(emptyProject.id));
 await until(`!!${panel}&&${panel}.getAttribute('aria-busy')==='false'&&
   ${panel}.textContent.includes('No invoices linked to this project.')&&${panel}.textContent.includes('No expenses linked to this project.')&&
   document.querySelector('[data-business-record-detail]').dataset.businessRecordDetail==='${emptyProject.id}'`);
 releaseFinance();releaseFinance = undefined;
 await pause(100);
 check(await evaluate(`!!${panel}&&!${firstInvoice}&&!${receiptButton}&&!${panel}.textContent.includes('LATE FIXTURE INVOICE')`),
   'A late response from the former selection cannot reappear on an empty project');

 financeMode = 'ready';
 await evaluate(selectProject(financedProject.id));
 await until(`!!${firstInvoice}`);
 financeMode = 'denied';
 await evaluate(refreshFinances);
 await until(`${status}?.textContent.includes('Current workspace access is required')`);
 check(await evaluate(`!!document.querySelector('[data-business-record-detail]')&&!document.body.textContent.includes('Synthetic location expense')&&
   !document.body.textContent.includes('CS-FIXTURE-121')`),
   'Finance access denial clears preceding evidence while keeping the work record available');
 financeMode = 'ready';
 canManageRecords = false;
 const beforeReadOnly = financeRequests.length;
 await visit('projects',390);
 await evaluate(selectProject(financedProject.id));
 await pause(100);
 check(await evaluate(`!!document.querySelector('[data-business-record-detail]')&&!${panel}`)&&financeRequests.length===beforeReadOnly,
   'Member can inspect the project but sends no finance request and sees no finance view');
 check(financeRequests.every(entry=>entry.method==='GET'),'Project finances and receipt UI perform only reads');

 // Owner corrections use the actual isolated Projects and expense stores.
 canManageRecords = true;
 const priorCompletion = '2024-08-15', correctedCompletion = '2024-08-16';
 const editable = await createBusinessRecord(tenant,{
   kind:'project',status:'draft',title:'Fixture active project',clientContactId:originalClientId,
 },actor.userId,recordsRoot,lookupContact);
 const completed = await createBusinessRecord(tenant,{
   kind:'project',status:'complete',title:'Fixture reopen and finish',completedOn:priorCompletion,
 },actor.userId,recordsRoot,lookupContact);
 const guarded = await createBusinessRecord(tenant,{
   kind:'project',status:'complete',title:'Fixture legacy completed job',clientContactId:originalClientId,
 },actor.userId,recordsRoot,lookupContact);
 await recordFinanceExpense({tenantId:tenant,actor:actor.userId,root:correctionLedgerRoot,projectRoot:recordsRoot,input:{
   tenant_id:tenant,request_id:randomUUID(),description:'Fixture expense with saved client',amount_minor:6525,
   spent_on:priorCompletion,currency:'USD',category:'Travel',project_id:guarded.id,
 }});
 mkdirSync(unavailableLedgerRoot,{recursive:true});
 writeFileSync(path.join(unavailableLedgerRoot,tenant+'.json'),'{unavailable synthetic ledger');

 const editor = "document.querySelector('[data-business-editor]')";
 const field = name => `${editor}?.elements.namedItem(${JSON.stringify(name)})`;
 const formError = `${editor}?.querySelector('[data-business-form-error]')`;
 const reloadRecord = "document.querySelector('[data-business-reload-record-slot]:not([hidden]) [data-business-reload-record]')";
 const openEdit = id => `document.querySelector('[data-edit-record="${id}"]').click()`;
 const saveEditor = `${editor}.requestSubmit()`;
 const setField=(name,value)=>`{
   const input=${field(name)};
   input.value=${JSON.stringify(value)};
   input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));
 }`;
 const recordPatches = id => requests.filter(entry=>entry.method==='PATCH' && entry.path==='/api/business-workspaces/records/'+id);
 const readProject = async id => (await listBusinessRecords(tenant,recordsRoot)).find(row=>row.id===id);
 const exactToday = chicagoDate(new Date());

 await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'Pacific/Kiritimati'});
 await visit('projects',390);
 await evaluate(selectProject(editable.id));
 await evaluate(openEdit(editable.id));
 await until(`!${field('clientContactId')}?.disabled && ${field('clientContactId')}?.options.length>=3`);
 check(await evaluate(`!${field('completedOn')} || ${field('completedOn')}.disabled || !!${field('completedOn')}.closest('[hidden]')`),
   'An active job with no completion history does not offer an actual completion date');
 await evaluate(setField('clientContactId',correctedClientId));
 await evaluate(saveEditor);
 await until(`!${editor}`);
 check((await readProject(editable.id)).clientContactId===correctedClientId&&
   !Object.hasOwn(recordPatches(editable.id).at(-1).body,'completedOn'),
   'An unbilled active job can change its client without inventing a completion date');

 const statusFilter = "document.querySelector('[data-business-filter]')";
 const reopenAction = "document.querySelector('[data-reopen-project]')";
 await evaluate(`{${statusFilter}.value='complete';${statusFilter}.dispatchEvent(new Event('change',{bubbles:true}))}`);
 await evaluate(selectProject(completed.id));
 await until(`!!${reopenAction}`);
 await evaluate(`${reopenAction}.click()`);
 await until(`!!${field('completedOn')}`);
 check(await evaluate(`${field('completedOn')}.value==='${priorCompletion}' && !${field('completedOn')}.required &&
   /last completed/i.test(${field('completedOn')}.closest('label').textContent)&&
   ${editor}.closest('.business-editor').textContent.includes('Reopen for review')`),
   'Reopen for review shows the previous actual date as history before saving');
 await evaluate("document.querySelector('[data-business-cancel]').click()");
 check(recordPatches(completed.id).length===0&&await evaluate(`!${editor}&&!!${reopenAction}`),
   'Cancel closes the reopen editor and leaves the completed job untouched');
 await evaluate(`${reopenAction}.click()`);
 await evaluate(saveEditor);
 await until(`!${editor}&&${statusFilter}.value==='review'&&
   document.querySelector('[data-business-record-detail]')?.dataset.businessRecordDetail==='${completed.id}'`);
 const reopened = await readProject(completed.id);
 const reopenPatch = recordPatches(completed.id).at(-1).body;
 check(reopened.status==='review'&&reopened.completedOn===priorCompletion&&
   reopenPatch.status==='review'&&reopenPatch.expectedVersion===completed.version&&
   !Object.hasOwn(reopenPatch,'completedOn'),
   'Saving the native reopen editor preserves the last date and keeps the selected job visible outside the Completed filter');

 await evaluate(openEdit(reopened.id));
 check(await evaluate(`${field('completedOn')}.value==='${priorCompletion}' && !${field('completedOn')}.required &&
   /last completed/i.test(${field('completedOn')}.closest('label').textContent)`),
   'A reopened job preserves its earlier actual date and shows it as the last completion');
 const historicCorrection = '2024-08-14';
 await evaluate(setField('completedOn',historicCorrection));
 await evaluate(saveEditor);
 await until(`!${editor}`);
 const correctedHistory = await readProject(reopened.id);
 check(correctedHistory.status==='review'&&correctedHistory.completedOn===historicCorrection,
   'Editing a reopened job can correct the last completion without changing its active stage');
 const reopenedBefore = recordPatches(reopened.id).length;
 await evaluate(`document.querySelector('[data-advance-record="${reopened.id}"]').click()`);
 await until(`!!${field('completedOn')}`);
 check(await evaluate(`${field('completedOn')}.value==='' && ${field('completedOn')}.required &&
   ${field('completedOn')}.max==='${exactToday}'`)&&recordPatches(reopened.id).length===reopenedBefore,
   'Marking a reopened job Complete requires a fresh explicit date using the Chicago day cutoff');
 await evaluate(saveEditor);
 await evaluate(setField('completedOn','2999-01-01'));
 await evaluate(saveEditor);
 await pause(120);
 check(await evaluate(`!!${editor}`)&&recordPatches(reopened.id).length===reopenedBefore,
   'Blank and future completion dates send no PATCH from the editor');
 await evaluate(setField('completedOn',correctedCompletion));
 await evaluate(`${field('completedOn')}.blur()`);
 check(await evaluate(scrollCheck),'Mobile completion editor fits the work view');
 await shot('project-completion-390','[data-business-editor]');
 await evaluate(saveEditor);
 await until(`!${editor}`);
 const finished = await readProject(reopened.id);
 check(finished.status==='complete'&&finished.completedOn===correctedCompletion&&
   recordPatches(reopened.id).at(-1).body.completedOn===correctedCompletion,
   'Finishing the reopened job saves the chosen actual date on the original project');

 await visit('projects',1440);
 await evaluate(selectProject(guarded.id));
 await evaluate(openEdit(guarded.id));
 await until(`!${field('clientContactId')}?.disabled && ${field('clientContactId')}?.value==='${originalClientId}'`);
 check(await evaluate(`${field('completedOn')}.value==='' && !${field('completedOn')}.required`),
   'An existing completed job with a missing date still allows a notes correction');
 await evaluate(setField('notes','Fixture note entered before financial check'));
 await evaluate(setField('clientContactId',correctedClientId));
 await evaluate(saveEditor);
 await until(`!!${formError}?.textContent.trim()`);
 check(await evaluate(`/invoice|expense|financial/i.test(${formError}.textContent)&&
   ${field('notes')}.value.includes('before financial check')&&${field('clientContactId')}.value==='${correctedClientId}'&&!${reloadRecord}`)&&
   (await readProject(guarded.id)).clientContactId===originalClientId,
   'Conflicting financial client evidence keeps the existing client, explains the conflict and retains typed edits');
 check(await evaluate(scrollCheck),'Desktop client conflict editor fits the work view');
 await shot('project-client-conflict-1440','[data-business-editor]');
 mode = 'financial-outage';
 const guardedAfterConflict = recordPatches(guarded.id).length;
 await evaluate(saveEditor);
 await until(`!document.querySelector('[data-business-editor] button[type=submit]')?.disabled`);
 check(recordPatches(guarded.id).length===guardedAfterConflict+1 &&
   await evaluate(`/verify|unavailable|could not (be )?check/i.test(${formError}.textContent) && ${field('notes')}.value.includes('before financial check')`)&&
   (await readProject(guarded.id)).clientContactId===originalClientId,
   'Unavailable financial evidence retains the draft and rejects the proposed reassignment');
 mode = 'good';
 await evaluate(setField('clientContactId',originalClientId));
 await evaluate(saveEditor);
 await until(`!${editor}`);
 const notesOnly = await readProject(guarded.id);
 check(notesOnly.notes==='Fixture note entered before financial check'&&notesOnly.clientContactId===originalClientId&&
   notesOnly.completedOn==null&& !Object.hasOwn(recordPatches(guarded.id).at(-1).body,'completedOn')&&
   !Object.hasOwn(recordPatches(guarded.id).at(-1).body,'clientContactId'),
   'Restoring the saved client lets unrelated notes save on older completed work with no date');

 await evaluate(openEdit(guarded.id));
 await evaluate(setField('notes','Fixture stale editor draft'));
 const savedByOther = await updateBusinessRecord(tenant,guarded.id,{
   expectedVersion:notesOnly.version,notes:'Fixture latest saved by another editor',
 },actor.userId,recordsRoot,lookupContact);
 await evaluate(saveEditor);
 await until(`!!${reloadRecord}`);
 check(await evaluate(`${field('notes')}.value==='Fixture stale editor draft' &&
    document.querySelector('[data-business-editor] button[type=submit]').disabled`)&&
   (await readProject(guarded.id)).notes===savedByOther.notes,
   'A genuine stale record is distinguished from a client conflict and retains unsaved fields');
 await evaluate(`${reloadRecord}.click()`);
 await until(`${field('notes')}?.value==='Fixture latest saved by another editor'`);
 await evaluate(setField('notes','Fixture reviewed correction'));
 await evaluate(setField('completedOn',correctedCompletion));
 await evaluate(saveEditor);
 await until(`!${editor}`);
 const reviewed = await readProject(guarded.id);
 check(reviewed.notes==='Fixture reviewed correction'&&reviewed.completedOn===correctedCompletion&&
   recordPatches(guarded.id).at(-1).body.expectedVersion===savedByOther.version,
   'Explicit reload adopts the saved revision before applying a reviewed notes and completion-date correction');

 check(!blocked.length&&!cdp.errors.length&&requests.filter(r=>r.path.startsWith('/api/business-workspaces/project-booking')).every(r=>r.method==='GET'),'owned loopback only; read-only project projection and no browser/provider errors');console.log(JSON.stringify({ok:true,checks,artifacts,syntheticOnly:true,actualRecordAndProjectStores:true}));
}catch(error){if(cdp)try{await shot('failure');writeFileSync(path.join(artifacts,'failure.json'),JSON.stringify(await evaluate('({text:document.body.textContent})'),null,2));}catch{}throw error;}finally{held?.();releaseFinance?.();releaseReceipt?.();cdp?.close();browser?.kill();await new Promise(r=>server.close(r));await native.close();unregister();}
