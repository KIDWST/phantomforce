/* Actual internal desk, owned hidden profile and synthetic loopback APIs only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectFixture,projectDetailFixture,submissionId,tenant } from './test-project-booking-client.mjs';
import { intelligenceFixture,quoteFixture,quoteListFixture } from './test-project-review-client.mjs';
import { calendarFixture,reservationFixture } from './test-project-calendar-client.mjs';
import { bookingFixture } from './test-quick-booking-client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(root,'tmp/project-request-desk',new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(artifacts,{recursive:true});
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert.ok(chrome);
const build=readFileSync(path.join(root,'app/js/orgs.js'),'utf8').match(/store\.js\?v=([^"]+)/u)[1];
const crmPath='/orgs/'+tenant+'/crm';
const planId='00000000-0000-4000-8000-000000000001';
const activeClient={id:'00000000-0000-4000-8000-000000000501',ws:tenant,name:'Synthetic client',
 organization:'Synthetic Athletics LLC',email:'synthetic@example.invalid',type:'client',status:'won',crmStage:'Active Client'};
const otherClient={...activeClient,id:'00000000-0000-4000-8000-000000000502',organization:'Synthetic Films Co.',email:'other@example.invalid'};
const prospect={...activeClient,id:'00000000-0000-4000-8000-000000000503',name:'Unconverted synthetic prospect',organization:'',
 email:'prospect@example.invalid',type:'prospect',status:'new',crmStage:'Prospect'};
const foreignContact={...activeClient,id:'00000000-0000-4000-8000-000000000504',ws:'foreign-fixture',
 name:'Wrong-workspace synthetic contact'};
const firstClientId='00000000-0000-4000-8000-000000000505';
const pilotSource={campaign:'winter-league-test',source:'email',medium:'outreach',content:'gq-media-reel-1',landingPath:'/sports'};
let dto,original,plans,analysis,stageReceipts,planReceipts,mode='ready',failStage=false,failPlan=false,denial=null,browser,cdp,origin,checks=0;
let crmMode='ready', requestClients, interruptedClientSaves=[];
let originalReplyEmail = null;
const calls=[],blocked=[],errors=[],pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),check=(value,label)=>{assert.ok(value,label);checks++;};
const page=offset=>({...dto,submissions:dto.submissions.slice(offset,offset+2),counts:{totalSubmissions:dto.submissions.length,returnedSubmissions:dto.submissions.slice(offset,offset+2).length,offset,nextOffset:offset+2<dto.submissions.length?offset+2:null}});
function reset(){dto=projectFixture();original=projectDetailFixture();original.submission.formSnapshot.fields.find(field=>field.role==='projectType').options=['Sports or athlete','Wedding'];dto.submissions=Array.from({length:3},(_,index)=>({...structuredClone(dto.submissions[0]),id:index===0?submissionId:String.fromCharCode(84+index).repeat(43),stage:index===1?'reviewing':'new',summary:{...dto.submissions[0].summary,name:'Synthetic request '+index,projectType:index===1?'Wedding':'Sports or athlete',dateStart:index===2?'2026-12-18':'',dateEnd:''},...(index===0?{sourceEvidence:pilotSource,sportsCoverage:'multi-date'}:index===2?{sportsCoverage:'single-game'}:{})}));plans=new Map();analysis=new Map();stageReceipts=new Map();planReceipts=new Map();requestClients=new Map();mode=crmMode='ready';failStage=failPlan=false;interruptedClientSaves=[];originalReplyEmail=null;denial=null;}
reset();
const handoff=id=>({ok:true,tenant_id:tenant,canManage:dto.canManage,source:{submissionId:id,revision:dto.submissions.find(row=>row.id===id)?.revision||1,formId:dto.published.formId,formVersion:1,formDigest:'a'.repeat(64),contentHash:'b'.repeat(64)},plan:plans.get(id)||null,created:false,externalActions:false});
function planFromRequest(id,client){
 const {revision,...projectRequestSource}=handoff(id).source;
 return {id:planId,tenantId:tenant,businessId:tenant,ws:tenant,kind:'project',title:'Exact source-linked synthetic plan',
  version:1,status:'draft',customer:client?.organization||'Synthetic customer',...(client?{clientContactId:client.id}:{}),
  due:'',notes:'Original working brief',metadata:{checklist:[]},createdAt:'2026-12-08T10:00:00Z',
  updatedAt:'2026-12-08T10:00:00Z',projectRequestSource};
}
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost'),json=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(url.pathname==='/qa'){res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><style>body{margin:0;background:#0b1218}main{max-width:1280px;margin:auto;padding:14px;box-sizing:border-box}</style><main id="mount"></main><script type="module">import{renderProjectRequestDesk}from'/app/js/project-request-desk.js';import{ctx,session}from'/app/js/store.js?v=${build}';window.qa={identity:'A',session:'synthetic',tenant:'${tenant}',denials:0,opened:null,openedProject:null,saved:null,analyses:0,mount(){ctx.session={database:true,orgId:qa.tenant,orgRole:'owner',userId:'synthetic-'+qa.identity,sessionId:qa.session};session.set({...ctx.session,token:'synthetic'});qa.controller=renderProjectRequestDesk(document.querySelector('#mount'),{getTenant:()=>qa.tenant,getToken:()=>'synthetic',getSessionId:()=>qa.session,getIdentity:()=>qa.identity,onDenied:()=>qa.denials++,onOpenPlan:row=>qa.opened=row,...(new URL(location.href).searchParams.has('project-link')?{onOpenProject:row=>qa.openedProject=row}:{}),onPlanSaved:row=>qa.saved=row,onAnalysisChanged:()=>qa.analyses++});}};qa.mount();</script>`);return;}
 if(url.pathname.startsWith('/app/')){const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(path.resolve(root,'app')+path.sep)||!existsSync(file)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(readFileSync(file));return;}
 if(url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 const body=req.method==='POST'?JSON.parse(await new Promise(resolve=>{let text='';req.on('data',part=>text+=part);req.on('end',()=>resolve(text||'{}'));})):null;
 calls.push({path:url.pathname,query:url.search,method:req.method,body,tenant:req.headers['x-phantomforce-business'],
  session:req.headers['x-phantomforce-session'],authorized:req.headers.authorization==='Bearer synthetic'});
 if(denial&&url.pathname.startsWith(denial.path)){const denied=denial;denial=null;res.writeHead(denied.status,{'content-type':'text/html'});res.flushHeaders();if(!denied.held)res.end('<html>PRIVATE_DENIED</html>');return;}
 if(req.headers['x-phantomforce-business']!==tenant||req.headers['x-phantomforce-session']!=='synthetic')return json(403,{ok:false});
 if(url.pathname===crmPath){
  if(req.method!=='GET'||req.headers.authorization!=='Bearer synthetic'||!dto.canManage)return json(403,{ok:false});
  const contacts=crmMode==='foreign'?[activeClient,foreignContact]:crmMode==='inactive'
   ? [{...activeClient,status:'lost',crmStage:'Lost'},otherClient,prospect]
   : [activeClient,otherClient,prospect,...requestClients.values()];
  return json(200,{ok:true,tenant_id:tenant,contacts});
 }
 const id=url.pathname.match(/\/submissions\/([A-Za-z0-9_-]{43})/u)?.[1]||submissionId;
 if(url.pathname.startsWith('/api/business-workspaces/project-handoff')){
  if(req.method==='POST'){
   if(!dto.canManage)return json(403,{ok:false});
   const prior=planReceipts.get(body.requestId);
   if(prior)assert.deepEqual(prior,body);
   else{
    const source=handoff(id).source,currentPlan=plans.get(id);
    if((!currentPlan&&body.expectedRevision!==source.revision)||(currentPlan&&body.clientContactId&&currentPlan.clientContactId!==body.clientContactId)){
     return json(409,{ok:false,code:'PROJECT_HANDOFF_CONFLICT'});
    }
    const client=[activeClient,otherClient,...requestClients.values()].find(row=>row.id===body.clientContactId&&(crmMode!=='inactive'||row.id!==activeClient.id));
    if(body.clientContactId&&!client)return json(409,{ok:false,code:'PROJECT_HANDOFF_CLIENT_UNAVAILABLE',error:'PRIVATE_STALE_LINK'});
    planReceipts.set(body.requestId,body);
    if(!currentPlan)plans.set(id,planFromRequest(id,client));
   }
   if(failPlan){failPlan=false;return json(503,{ok:false});}
  }return json(200,handoff(id));
 }
 if(url.pathname.startsWith('/api/business-workspaces/project-intelligence')){let result=analysis.get(id)||intelligenceFixture();result=structuredClone(result);result.canManage=dto.canManage;result.source.submissionId=id;result.source.revision=dto.submissions.find(row=>row.id===id)?.revision||1;if(req.method==='POST'){result=intelligenceFixture(true);result.source.submissionId=id;result.analysis.requestId=body.requestId;analysis.set(id,result);}return json(200,result);}
 if(url.pathname.startsWith('/api/business-workspaces/project-pricing')){assert.equal(req.method,'GET');const quote=quoteFixture();quote.source.submissionId=id;const result=quoteListFixture([quote]);result.source=quote.source;result.canManage=dto.canManage;return json(200,result);}
 if(url.pathname.startsWith('/api/business-workspaces/project-calendar')){assert.equal(req.method,'GET');const result=calendarFixture('ready',[reservationFixture()]);result.canManage=dto.canManage;return json(200,result);}
 if(url.pathname.startsWith('/api/business-workspaces/quick-booking')){assert.equal(req.method,'GET');const result=bookingFixture('confirmed');result.canManage=dto.canManage;return json(200,result);}
 if(url.pathname.startsWith('/api/business-workspaces/project-booking')){
  if(mode==='error')return json(503,{ok:false,error:'RAW_PRIVATE_SOURCE_FAILURE'});
  const row=dto.submissions.find(item=>item.id===id);
  if(req.method==='POST'&&url.pathname.endsWith('/client')){
   if(!dto.canManage)return json(403,{ok:false});
   const {formId,...source}=handoff(id).source;
   const {expectedRevision,formDigest,contentHash,company}=body;
   if(!row||expectedRevision!==source.revision||formDigest!==source.formDigest||contentHash!==source.contentHash){
    return json(409,{ok:false,code:'PROJECT_BOOKING_CONFLICT'});
   }
   const matched=requestClients.get(id)||[activeClient,otherClient,prospect].find(contact=>contact.email.toLowerCase()===row.summary.email.toLowerCase());
   if(matched&&matched.type!=='client')return json(409,{ok:false,code:'PROJECT_BOOKING_CLIENT_CONFLICT'});
   const contact=matched||{...activeClient,id:firstClientId,name:row.summary.name,email:row.summary.email,organization:company};
   if(!matched)requestClients.set(id,contact);
   const interrupted=interruptedClientSaves.shift();
   if(interrupted)return json(interrupted,{ok:false,...(interrupted===409?{code:'PROJECT_BOOKING_VIEW_CHANGED'}:{})});
   return json(200,{ok:true,tenant_id:tenant,canManage:true,contactId:contact.id,result:matched?'matched':'created',source});
  }
  if(req.method==='POST'){
   assert.ok(url.pathname.endsWith('/status'),'Internal desk cannot mutate a public form');assert.notEqual(body.stage,'booked');
   if(!dto.canManage)return json(403,{ok:false});const prior=stageReceipts.get(body.requestId);
   if(prior)assert.deepEqual(prior,body);else{if(body.expectedVersion!==row.revision)return json(409,{ok:false});row.stage=body.stage;row.revision++;dto.version++;stageReceipts.set(body.requestId,body);}
   if(failStage){failStage=false;return json(503,{ok:false});}return json(200,page(0));
  }
  if(/\/submissions\/[A-Za-z0-9_-]{43}$/u.test(url.pathname)){if(!row)return json(404,{ok:false});return json(200,{...original,canManage:dto.canManage,version:dto.version,submission:{...original.submission,id,rowUnused:undefined,stage:row.stage,revision:row.revision,sourceEvidence:row.sourceEvidence,sportsCoverage:row.sportsCoverage,attribution:{landingUrl:'https://chicagoshots.com/sports/?private=NOT_FOR_DISPLAY',referrerUrl:'https://not-for-display.example'},answers:{...original.submission.answers,project:row.summary.projectType,date:row.summary.dateStart,last_date:row.summary.dateEnd,name:row.summary.name,email:(id===submissionId?originalReplyEmail:null)??row.summary.email}}});}
  return json(200,page(Number(url.searchParams.get('offset')||0)));
 }return json(404,{ok:false});
});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
function connect(url){const socket=new WebSocket(url),pending=new Map();let sequence=0;const opened=new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));socket.addEventListener('message',event=>{const message=JSON.parse(String(event.data));if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);if(message.method==='Fetch.requestPaused'){const e=message.params,allow=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank'||e.request.url.startsWith('data:');if(!allow)blocked.push(e.request.url);void send(allow?'Fetch.continueRequest':'Fetch.failRequest',allow?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(error=>{if(error.message!=='Invalid InterceptionId.')errors.push(error.message);});}const request=pending.get(message.id);if(request){pending.delete(message.id);clearTimeout(request.timer);message.error?request.reject(Error(message.error.message)):request.resolve(message.result);}});async function send(method,params={}){await opened;return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(Error('Owned request desk timeout')),20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}return{send,close:()=>socket.close()};}
async function evaluate(expression){const result=await cdp.send('Runtime.evaluate',{expression:'{'+expression+'}',returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value;}
async function until(expression){for(let i=0;i<150;i++){if(await evaluate(expression).catch(()=>false))return;await pause(40);}throw Error('Desk did not settle: '+expression);}
const settled=()=>until("document.querySelector('[data-project-request-desk]')?.getAttribute('aria-busy')==='false'");
async function visit(width=390,query=''){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1100,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/qa'+query});await settled();}
async function open(id=submissionId){await evaluate('qa.controller.openRequest('+JSON.stringify(id)+')');await until("!!document.querySelector('[data-project-intelligence]')&&!!document.querySelector('[data-prd-plan-create],[data-prd-plan-open]')");await settled();}
async function screenshot(name){check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),name+' fits width');const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(shot.data,'base64'));}
try{
 const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+profile,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});const port=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(port);i++)await pause(80);assert.ok(existsSync(port));const debug='http://127.0.0.1:'+readFileSync(port,'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(response=>response.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
 for(const width of[320,390,1440]){
  reset();const before=calls.length;await visit(width);
  await until("document.querySelectorAll('link[data-project-request-style]').length===3&&[...document.querySelectorAll('link[data-project-request-style]')].every(link=>!!link.sheet)");check(await evaluate("new Set([...document.querySelectorAll('link[data-project-request-style]')].map(link=>link.href)).size===3"),'Actual desk lazily loads deduplicated desk/review/calendar styles');
  check(calls.slice(before).every(call=>call.method==='GET')&&!calls.slice(before).some(call=>call.path.includes('quick-booking')),'initial desk reads current request page only');
  check(await evaluate("!document.querySelector('form')&&!document.body.textContent.includes('Customize booking form')&&!document.body.textContent.includes('Publish saved')&&!document.querySelector('[data-price-form],[data-pc-form]')"),'No client/form/rate/Calendar authoring surface');
  check(await evaluate("document.querySelector('[data-prd-stats]').textContent.includes('Saved requests3')&&document.querySelector('[data-prd-stats]').textContent.includes('Loaded page2')"),'Total and page coverage remain separate');
  await evaluate("const q=document.querySelector('[data-prd-search]');q.value='wedding';q.dispatchEvent(new Event('input',{bubbles:true}))");check(await evaluate("document.querySelectorAll('[data-prd-open]').length===1&&document.querySelector('[data-prd-list]').textContent.includes('Synthetic request 1')"),'Search filters saved loaded page without generating work');
  await evaluate("document.querySelector('[data-prd-filter]').value='new';document.querySelector('[data-prd-filter]').dispatchEvent(new Event('change',{bubbles:true}))");check(await evaluate("document.querySelector('[data-prd-list]').textContent.includes('No matches on this page')"),'Stage/search combined empty is not empty-all');
  const beforeCampaignSearch=calls.length;
  await evaluate("const q=document.querySelector('[data-prd-search]');q.value='league or tournament';q.dispatchEvent(new Event('input',{bubbles:true}))");
  check(await evaluate("document.querySelectorAll('[data-prd-open]').length===1&&document.querySelector('[data-prd-list] [data-prd-booking-path]').textContent==='Booking path · League or tournament'&&document.querySelector('[data-prd-list]').textContent.includes('Dates flexible / not supplied')")&&
    calls.length===beforeCampaignSearch,'The saved League or tournament path is searchable without inferring a date or issuing a request.');
  await evaluate("const q=document.querySelector('[data-prd-search]');q.value='winter-league-test';q.dispatchEvent(new Event('input',{bubbles:true}))");
  check(await evaluate("document.querySelectorAll('[data-prd-open]').length===1&&document.querySelector('[data-prd-list]').textContent.includes('Synthetic request 0')")&&
    calls.length===beforeCampaignSearch,'A saved campaign can be found within the loaded page without new requests or writes.');
  await evaluate("const q=document.querySelector('[data-prd-search]');q.value='gq-media-reel-1';q.dispatchEvent(new Event('input',{bubbles:true}))");
  check(await evaluate("document.querySelectorAll('[data-prd-open]').length===1&&document.querySelector('[data-prd-list]').textContent.includes('Synthetic request 0')")&&
    calls.length===beforeCampaignSearch,'A post-level UTM content label can find its saved inquiry within the loaded page.');
  await evaluate("document.querySelector('[data-prd-search]').value='';document.querySelector('[data-prd-search]').dispatchEvent(new Event('input',{bubbles:true}))");
  await evaluate("document.querySelector('[data-prd-search]').value='';document.querySelector('[data-prd-search]').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-prd-filter]').value='all';document.querySelector('[data-prd-filter]').dispatchEvent(new Event('change',{bubbles:true}))");await open(dto.submissions[1].id);
  check(await evaluate("!document.querySelector('[data-prd-detail] [data-prd-source],[data-prd-detail] [data-prd-booking-path]')"),'An older untagged request keeps the brief without a source or booking path claim.');
  await open();
  check(await evaluate("document.querySelector('[data-prd-detail] [data-prd-booking-path]').textContent==='Booking path · League or tournament'&&document.querySelector('[data-prd-detail]').textContent.includes('Dates flexible / not supplied')"),'Private details show the exact captured path even while dates are missing.');
  check(await evaluate(`(()=>{const row=document.querySelector('[data-prd-source]');return row&&['winter-league-test','email','outreach','Content gq-media-reel-1','Sports'].every(value=>row.textContent.includes(value))&&!document.querySelector('[data-prd-detail]').textContent.includes('NOT_FOR_DISPLAY')&&!document.querySelector('[data-prd-detail]').textContent.includes('not-for-display.example')})()`),
    'The opened request shows the captured campaign, source, medium, post label and readable landing page without private URL data.');
  check(await evaluate("document.querySelector('.prd-original').textContent.includes('Full original brief')&&!document.querySelector('.prd-original img')&&!document.querySelector('.prd-original input')"),'Original snapshot is complete escaped read-only evidence');
  const reads=calls.length;await evaluate("document.querySelector('[data-ai-analyze]').click()");await until("document.querySelector('[data-ai-content]').textContent.includes('venue access')");
  check(calls.slice(reads).filter(call=>call.method==='POST').length===1&&await evaluate('qa.analyses>=2'),'Manual Analyze uses actual native source only on click and reports its saved result');
  await evaluate("document.querySelector('[data-prd-evidence]').open=true");await until("!!document.querySelector('[data-project-pricing-evidence]')&&!!document.querySelector('[data-project-calendar-evidence]')");
  await until("document.querySelector('[data-prd-quote-evidence]').textContent.includes('123.45')");
  check(await evaluate("!document.querySelector('[data-price-form],[data-price-quote-form],[data-pc-form],[data-pc-application],[data-pc-connect]')&&document.querySelector('[data-prd-evidence]').textContent.includes('No payment')"),'Evidence-only native modules contain no commercial or reservation authorship');
  await screenshot('internal-review-'+width);
 }
 const replyControl = name => `document.querySelector('[data-prd-reply-${name}]')`;
 const prepareReply = replyControl('prepare'), replyPanel = replyControl('panel'), replyBody = replyControl('body');
 const visible = selector => `Boolean(${selector}?.getClientRects().length)`;
 const replyDetailPath = '/api/business-workspaces/project-booking/submissions/' + submissionId;
 const recipient = 'project+reply@example.invalid', subject = 'Your ChicagoShots project request';
 const edited = 'Revised locally: can we cover photos & video?\nPlease share the details. % + #';
 const setReplyBody = text => evaluate(`${replyBody}.value=${JSON.stringify(text)};${replyBody}.dispatchEvent(new Event('input',{bubbles:true}))`);
 for (const width of [390, 1440]) {
  reset();
  originalReplyEmail = recipient;
  dto.submissions[0].summary.email = 'list-only@example.invalid';
  if (width === 390) {
   original.submission.formSnapshot.fields.push({id:'venue',type:'text',label:'Venue',role:'location',
    placeholder:'',help:'',required:false,visible:true,options:[]});
   original.submission.answers.venue = 'Synthetic fieldhouse';
  } else {
   dto.submissions[0].summary.dateStart = '2026-12-18';
  }
  await visit(width); await open();
  await until(`${prepareReply}&&!${prepareReply}.disabled`);
  check(await evaluate(`!${visible(replyPanel)}`),'The reply starts closed until explicitly prepared');
  const replyStart = calls.length;
  await evaluate(`${prepareReply}.click()`);
  await until(visible(replyPanel));
  const reads = calls.slice(replyStart).filter(call => call.path === replyDetailPath);
  check(reads.length === 1 && reads[0].method === 'GET' && reads[0].query === '' &&
   reads[0].tenant === tenant && reads[0].session === 'synthetic' && reads[0].authorized,
   'Prepare reply freshly reads the exact selected request under the existing private workspace session');
  const preview = await evaluate(`(()=>({to:${replyControl('to')}.value,subject:${replyControl('subject')}.value,
   toReadonly:${replyControl('to')}.readOnly, subjectReadonly:${replyControl('subject')}.readOnly,
   body:${replyBody}.value, bodyEditable:!${replyBody}.readOnly&&!${replyBody}.disabled}))()`);
  check(preview.to === recipient && preview.subject === subject && preview.toReadonly && preview.subjectReadonly && preview.bodyEditable,
   'The original address is readonly, even when the list shows a different address, and the message remains editable');
  check(!preview.body.includes('Full original brief') && !preview.body.includes('NOT_FOR_DISPLAY') &&
   !preview.body.includes('list-only@example.invalid') && !/what would you like photographed or filmed/iu.test(preview.body),
   'The default reply uses relevant saved fields without copying the internal brief, private URLs, or list address');
  check(width === 390 ? /share your preferred date/iu.test(preview.body) && !/what venue or city/iu.test(preview.body) :
   /what venue or city/iu.test(preview.body) && !/share your preferred date/iu.test(preview.body) && /requested date/iu.test(preview.body),
   'The draft asks only for the missing date or the missing venue');
  await evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async value=>{qa.copiedReply=value;}}})`);
  await setReplyBody(edited);
  const href = await evaluate(`${replyControl('open')}.getAttribute('href')`);
  const draftUrl = new URL(href);
  check(draftUrl.protocol === 'mailto:' && decodeURIComponent(draftUrl.pathname) === recipient &&
   draftUrl.searchParams.get('subject') === subject && draftUrl.searchParams.get('body')?.replace(/\r\n/gu,'\n') === edited &&
   draftUrl.searchParams.size === 2,
   'Edited text and special characters remain confined to the original recipient, subject and body of the compose link');
  await evaluate(`${replyControl('copy')}.click()`);
  await until(`qa.copiedReply===${JSON.stringify(edited)}`);
  await screenshot('prepare-request-reply-'+width);
  await setReplyBody('Long private draft '.repeat(170));
  check(await evaluate(`!${visible(replyControl('open'))} && ${visible(replyControl('open-note'))} &&
    ${visible(replyControl('copy'))}&&!${replyControl('copy')}.disabled`),
   'A long editable message retains the copy action when the mailto link is unavailable');
  await evaluate(`${replyControl('close')}.click()`);
  check(await evaluate(`!${visible(replyPanel)}&&!!${prepareReply}`)&&
   calls.slice(replyStart).every(call => call.method === 'GET'),
   'Preparing, editing, copying, and closing the draft make only reads without changing the request or sending mail');
 }
 for (const email of ['', 'invalid@example.invalid?cc=other@example.invalid']) {
  reset();originalReplyEmail=email;await visit();await open();
  check(await evaluate(`!${visible(prepareReply)}`),'An absent or unusable saved email leaves the request readable without a reply action');
 }
 for (const [label, change] of [
  ['source revision', () => {dto.submissions[0].revision++;}],
  ['original form identity', () => {original.submission.formSnapshot.version++;original.submission.formVersion++;
   original.submission.formSnapshot.digest='c'.repeat(64);original.submission.formDigest='c'.repeat(64);}],
  ['original address', () => {originalReplyEmail='new-original@example.invalid';}],
 ]) {
  reset();await visit();await open();change();const replyStart=calls.length;
  await evaluate(`${prepareReply}.click()`);
  await until(`/reopen|refresh|open the current request/i.test(${replyControl('status')}?.textContent||'')`);
  check(await evaluate(`!${visible(replyPanel)}&&!${visible(replyControl('open'))}`)&&
   calls.slice(replyStart).filter(call=>call.path===replyDetailPath).length===1&&
   calls.slice(replyStart).every(call=>call.method==='GET'),
   `Changed ${label} requires reopening the verified original before a draft is offered`);
 }
 async function holdReplyRead() {
  await evaluate(`qa.retainNextReply=true;qa.releaseReply=null;
   const realFetch=window.fetch.bind(window);
   window.fetch=async(url,init)=>{
    if(qa.retainNextReply&&String(url)===${JSON.stringify(replyDetailPath)}&&init.method==='GET'){
     qa.retainNextReply=false;qa.heldReplySignal=init.signal;
     const response=await realFetch(url,init);
     return new Promise(resolve=>{qa.releaseReply=()=>resolve(response);});
    }
    return realFetch(url,init);
   };${prepareReply}.click();`);
  await until("typeof qa.releaseReply==='function'");
 }
 reset();originalReplyEmail=recipient;await visit(390);await open();await holdReplyRead();
 await open(dto.submissions[1].id);
 await evaluate('qa.releaseReply()');await pause(60);
 check(await evaluate(`!${visible(replyPanel)}&&document.querySelector('[data-prd-detail] h3')?.textContent==='Synthetic request 1'&&
  !document.querySelector('[data-prd-detail]').textContent.includes(${JSON.stringify(recipient)})`),
  'The late response from the first selected request cannot populate the replacement request');
 for (const transition of ['pf:business-switch-start','pf:session-change']) {
  reset();originalReplyEmail=recipient;await visit(1440);await open();await holdReplyRead();
  await evaluate(`window.dispatchEvent(new Event(${JSON.stringify(transition)}));qa.releaseReply()`);
  await pause(60);
  check(await evaluate(`qa.heldReplySignal.aborted&&!document.querySelector('[data-project-request-desk]')&&
    !document.body.textContent.includes(${JSON.stringify(recipient)})`),
   `A reply read canceled by ${transition} cannot restore private content`);
 }

 const clientPicker="document.querySelector('[data-prd-plan-client]')";
 const createLinkedPlan="document.querySelector('[data-prd-plan-create]')";
 const planClientLabel="document.querySelector('[data-prd-plan-client-name]')";
 const clickSavedRequest=()=>evaluate(`document.querySelector('[data-prd-open="${submissionId}"]').click()`);
 const planWrites=begin=>calls.slice(begin).filter(call=>call.method==='POST'&&call.path.endsWith('/plan'));
 for(const width of[390,1440]){
  reset();const before=calls.length;await visit(width,'?project-link=1');
  await clickSavedRequest();
  await until(`${clientPicker}?.querySelector('option[value="${activeClient.id}"]')&&${createLinkedPlan}&&!${createLinkedPlan}.disabled`);
  check(await evaluate(`${clientPicker}.value===''&&
    ${clientPicker}.querySelector('option[value="${otherClient.id}"]').textContent.includes(${JSON.stringify(otherClient.organization)})&&
    !${clientPicker}.querySelector('option[value="${prospect.id}"]')`)&&planWrites(before).length===0,
    'Matching original email does not preselect or write a client. Only saved active client identities are selectable.');
  const selected=width===390?activeClient:otherClient;
  await evaluate(`${clientPicker}.value=${JSON.stringify(selected.id)};${clientPicker}.dispatchEvent(new Event('change',{bubbles:true}))`);
  await screenshot('link-request-client-'+width);
  if(width===390)failPlan=true;
  await evaluate(`${createLinkedPlan}.click()`);
  if(width===390){
    await until(`${createLinkedPlan}?.textContent.includes('Retry')&&!${createLinkedPlan}.disabled`);
    check(await evaluate(`${clientPicker}.disabled&&${clientPicker}.value===${JSON.stringify(selected.id)}`),
      'An unknown plan acknowledgement freezes the original selected client for exact retry.');
    await evaluate(`${createLinkedPlan}.click()`);
  }
  await until(`!!document.querySelector('[data-prd-plan-open]')&&${planClientLabel}?.textContent.includes(${JSON.stringify(selected.organization)})`);
  const acknowledged=plans.get(submissionId),writes=planWrites(before),first=writes[0]?.body;
  check(writes.length===(width===390?2:1)&&writes.every(call=>call.authorized&&call.tenant===tenant&&call.session==='synthetic'&&
    JSON.stringify(call.body)===JSON.stringify(first))&&first.clientContactId===selected.id&&first.expectedRevision===1&&
    first.formDigest==='a'.repeat(64)&&first.contentHash==='b'.repeat(64)&&plans.size===1&&planReceipts.size===1&&
    acknowledged?.clientContactId===selected.id&&acknowledged.customer===selected.organization&&acknowledged.due===''&&
    acknowledged.projectRequestSource.submissionId===submissionId&&dto.submissions[0].stage==='new'&&
    calls.slice(before).every(call=>call.method==='GET'||writes.includes(call)),
    'The selected exact ChicagoShots contact is written once on the original draft. The request stage and dates are preserved and no other action runs.');
  const clientReads=calls.slice(before).filter(call=>call.path===crmPath);
  check(clientReads.length===1&&clientReads[0].method==='GET'&&clientReads[0].session==='synthetic'&&clientReads[0].tenant===tenant&&clientReads[0].authorized,
    'The client picker reads the existing authorized organization CRM source.');
  await evaluate("document.querySelector('[data-prd-plan-check]').click()");
  await until(`document.querySelector('[data-prd-plan-open]:not(:disabled)')&&
    ${planClientLabel}?.textContent.includes(${JSON.stringify(selected.organization)})`);
  check(planWrites(before).length===writes.length&&await evaluate(`!${createLinkedPlan}`),
    'Authoritative reread preserves the client link and offers no duplicate plan creation.');
  await evaluate("document.querySelector('[data-prd-plan-open]').click()");
  check(await evaluate(`qa.openedProject?.id===${JSON.stringify(planId)}&&qa.openedProject?.clientContactId===${JSON.stringify(selected.id)}&&
    qa.openedProject?.projectRequestSource.submissionId===${JSON.stringify(submissionId)}&&!qa.opened`),
    'Open in Projects hands off the exact saved plan, with its client and original request identity.');
 }
 const clientReview="document.querySelector('[data-prd-client-review]')";
 const clientCompany="document.querySelector('[data-prd-client-company]')";
 const clientSave="document.querySelector('[data-prd-client-save]')";
 const clientWrites=begin=>calls.slice(begin).filter(call=>call.method==='POST'&&call.path.endsWith('/client'));
 for(const width of [390,1440]){
  reset();
  const before=calls.length, company='Synthetic first client company';
  dto.submissions[0].summary.email='first-client@example.invalid';
  await visit(width,'?project-link=1');await clickSavedRequest();
  await until(`${clientReview}&&!${clientReview}.disabled`);
  await evaluate(`${clientReview}.click()`);
  await until(`${clientSave}&&${clientCompany}`);
  check(await evaluate("document.body.textContent.includes('first-client@example.invalid')")&&
    !clientWrites(before).length&&!planWrites(before).length,
    'Opening the client review keeps the submitted contact visible and makes no writes.');
  check(await evaluate(`${createLinkedPlan}.disabled`),'The unlinked project action is disabled while the new client is under review.');
  await evaluate(`${clientCompany}.value=${JSON.stringify(company)};${clientCompany}.dispatchEvent(new Event('input',{bubbles:true}))`);
  await screenshot('review-request-client-'+width);
  if(width===390)interruptedClientSaves=[503,409];
  await evaluate(`${clientSave}.click()`);
  if(width===390)for (const attempt of [1,2]){
   await until(`${clientSave}?.textContent.includes('Retry')&&!${clientSave}.disabled`);
   check(clientWrites(before).length===attempt&&requestClients.size===1&&
    await evaluate(`(${clientCompany}.disabled||${clientCompany}.readOnly)&&${createLinkedPlan}.disabled`),
    'Lost acknowledgments and conflicts after commit preserve the exact client save for retry.');
   await evaluate(`${clientSave}.click()`);
  }
  await until(`${clientPicker}?.value===${JSON.stringify(firstClientId)}&&!${clientPicker}.disabled`);
  const writes=clientWrites(before);
  assert.deepEqual(writes[0]?.body,{expectedRevision:1,formDigest:'a'.repeat(64),contentHash:'b'.repeat(64),company});
  check(writes.length===(width===390?3:1)&&writes.every(call=>call.authorized&&call.tenant===tenant&&call.session==='synthetic'&&
    JSON.stringify(call.body)===JSON.stringify(writes[0].body))&&requestClients.size===1&&
    requestClients.get(submissionId)?.email==='first-client@example.invalid'&&!planWrites(before).length,
    'One verified client is saved and selected. No project is written before the separate project action.');
  await evaluate(`${createLinkedPlan}.click()`);
  await until("!!document.querySelector('[data-prd-plan-open]')");
  check(planWrites(before).length===1&&plans.get(submissionId)?.clientContactId===firstClientId&&
    dto.submissions[0].stage==='new'&&calls.slice(before).every(call=>call.method==='GET'||writes.includes(call)||planWrites(before).includes(call)),
    'The explicit project action links the exact saved client and leaves the original request stage intact.');
 }

 reset();const matchedBefore=calls.length;await visit(390);await clickSavedRequest();
 await until(`${clientReview}&&!${clientReview}.disabled`);
 await evaluate(`${clientReview}.click()`);
 await until(`${clientSave}&&!${clientSave}.disabled`);
 await evaluate(`${clientSave}.click()`);
 await until(`${clientPicker}?.value===${JSON.stringify(activeClient.id)}`);
 check(requestClients.size===0&&clientWrites(matchedBefore).length===1&&!planWrites(matchedBefore).length,
  'An exact active CRM match is selected without making a duplicate client or starting a project.');

 reset();const beforeInactive=calls.length;await visit(390);
 await clickSavedRequest();
 await until(`${clientPicker}?.querySelector('option[value="${activeClient.id}"]')`);
 await evaluate(`${clientPicker}.value=${JSON.stringify(activeClient.id)};${clientPicker}.dispatchEvent(new Event('change',{bubbles:true}))`);
 crmMode='inactive';
 await evaluate(`${createLinkedPlan}.click()`);
 await until("document.querySelector('[data-prd-plan] [role=alert]')?.textContent.length>0");
 const expired=planWrites(beforeInactive)[0]?.body;
 check(plans.size===0&&planReceipts.size===0&&expired?.clientContactId===activeClient.id&&
   await evaluate("!document.body.textContent.includes('PRIVATE_STALE_LINK')"),
   'A client that became inactive creates no link and shows no private rejection diagnostic.');
 await evaluate("document.querySelector('[data-prd-plan-check]').click()");
 await until("document.querySelector('[data-prd-plan-reset]')?.textContent==='Choose another client'");
 await evaluate("document.querySelector('[data-prd-plan-reset]').click()");
 check(planWrites(beforeInactive).length===1&&await evaluate(`${clientPicker}.value===''&&
   !${clientPicker}.querySelector('option[value="${activeClient.id}"]')`),
   'Checking the exact source and choosing another client clears the inactive choice without resubmitting.');
 await evaluate(`${clientPicker}.value=${JSON.stringify(otherClient.id)};${clientPicker}.dispatchEvent(new Event('change',{bubbles:true}));${createLinkedPlan}.click()`);
 await until("!!document.querySelector('[data-prd-plan-open]')");
 const replacement=planWrites(beforeInactive).at(-1)?.body;
 check(replacement?.clientContactId===otherClient.id&&replacement.requestId!==expired.requestId&&
   replacement.expectedRevision===expired.expectedRevision&&replacement.formDigest===expired.formDigest&&replacement.contentHash===expired.contentHash&&
   plans.size===1&&planReceipts.size===1&&plans.get(submissionId).clientContactId===otherClient.id,
   'A deliberate new client choice links the same original request in one saved plan under a new attempt.');

 reset();crmMode='foreign';const beforeForeign=calls.length;await visit(390);await clickSavedRequest();
 await until(`!!${createLinkedPlan}&&/unavailable|could not be checked|could not be verified/i.test(document.querySelector('[data-prd-plan]')?.textContent||'')`);
 check(await evaluate(`!${clientPicker}?.querySelector('option[value="${foreignContact.id}"]')&&
   !document.querySelector('[data-prd-plan]').textContent.includes(${JSON.stringify(foreignContact.name)})`)&&
   !planWrites(beforeForeign).length,'Wrong-workspace contact evidence clears choices and cannot generate a linked plan.');

 reset();const beforeScopeChange=calls.length;await visit(1440);
 await evaluate(`qa.realFetch=window.fetch.bind(window);
   window.fetch=(url,init)=>String(url)===${JSON.stringify(crmPath)}?new Promise(resolve=>{
     qa.heldClientSignal=init.signal;
     qa.releaseClient=()=>resolve(Response.json({ok:true,tenant_id:${JSON.stringify(tenant)},contacts:[${JSON.stringify(activeClient)}]}));
   }):qa.realFetch(url,init);`);
 await clickSavedRequest();
 await until("typeof qa.releaseClient==='function'");
 await evaluate("window.dispatchEvent(new Event('pf:business-switch-start'));qa.releaseClient()");
 await pause(60);
 check(await evaluate(`qa.heldClientSignal.aborted&&!document.querySelector('[data-project-request-desk]')&&
   !document.body.textContent.includes(${JSON.stringify(activeClient.organization)})`)&&!planWrites(beforeScopeChange).length,
   'A held CRM response is aborted and cannot repaint private client choices after a workspace switch.');

 reset();await visit();await evaluate("document.querySelector('[data-prd-older]').click()");await settled();const older=dto.submissions[2].id;await open(older);
 check(await evaluate("document.querySelector('[data-prd-list] [data-prd-booking-path]').textContent==='Booking path · One game'&&document.querySelector('[data-prd-detail] [data-prd-booking-path]').textContent==='Booking path · One game'"),'The single game path is rendered consistently on paginated list and detail.');
 failStage=true;
 await evaluate("document.querySelector('[data-prd-stage-select]').value='qualified';document.querySelector('[data-prd-stage-save]').click()");await settled();const firstStage=calls.filter(call=>call.path.endsWith('/status')).at(-1).body;
 check(await evaluate("!!document.querySelector('[data-prd-stage-check]')&&!!document.querySelector('[data-prd-stage-save]')"),'Unknown stage outcome retains original command and explicit saved-source check');
 await evaluate("document.querySelector('[data-prd-stage-check]').click()");await settled();await until("!!document.querySelector('[data-prd-stage-current]')");await evaluate("document.querySelector('[data-prd-stage-save]').click()");await settled();
 check(JSON.stringify(calls.filter(call=>call.path.endsWith('/status')).at(-1).body)===JSON.stringify(firstStage),'Status retry sends exact original nonce/revision/body');
 check(await evaluate("document.querySelector('[data-prd-list]').textContent.includes('Synthetic request 2')&&document.querySelector('[data-prd-detail]').textContent.includes('Qualified')&&!document.querySelector('[data-prd-newer]').disabled"),'Stage acknowledgement retains older page and exact selected original');
 failPlan=true;await until("!!document.querySelector('[data-prd-plan-create]')&&!document.querySelector('[data-prd-plan-create]').disabled");await evaluate("document.querySelector('[data-prd-plan-create]').click()");await until("document.querySelector('[data-prd-plan-create]')?.textContent.includes('Retry')&&!document.querySelector('[data-prd-plan-create]').disabled");const firstPlan=calls.filter(call=>call.path.endsWith('/plan')).at(-1).body;
 await evaluate("document.querySelector('[data-prd-plan-create]').click()");await until("!!document.querySelector('[data-prd-plan-open]')");check(JSON.stringify(calls.filter(call=>call.path.endsWith('/plan')).at(-1).body)===JSON.stringify(firstPlan)&&plans.size===1,'Unknown plan creation exact retry resolves one canonical linked draft');
 await evaluate("document.querySelector('[data-prd-plan-open]').click()");check(await evaluate("qa.opened.id==='00000000-0000-4000-8000-000000000001'&&qa.saved.id===qa.opened.id"),'Open linked plan uses exact acknowledged current record');
 reset();await visit();await open();const conflictStart=calls.filter(call=>call.path.endsWith('/plan')).length;dto.submissions[0].revision++;dto.submissions[0].stage='reviewing';dto.version++;
 await evaluate("document.querySelector('[data-prd-plan-create]').click()");await until("document.querySelector('[data-prd-plan] [role=alert]')?.textContent.length>0");const conflictBody=calls.filter(call=>call.path.endsWith('/plan')).at(-1).body;
 check(plans.size===0&&planReceipts.size===0&&conflictBody.expectedRevision===1,'Changed source revision is a real preclaim conflict and creates no plan or receipt');
 await evaluate("document.querySelector('[data-prd-plan-check]').click()");await until("!!document.querySelector('[data-prd-plan-reset]')");
 check(await evaluate("document.querySelector('[data-prd-stage] strong').textContent==='Reviewing'&&document.querySelector('[data-prd-plan]').textContent.includes('revision 2')"),'Conflict recovery refreshes the actual original stage and displays the newly reviewed source revision');
 check(calls.filter(call=>call.path.endsWith('/plan')).length===conflictStart+1,'Checking the current source cannot automatically replace or resubmit the original command');
 await evaluate("document.querySelector('[data-prd-plan-reset]').click()");check(calls.filter(call=>call.path.endsWith('/plan')).length===conflictStart+1,'Explicit current-source reset makes no write');
 await evaluate("document.querySelector('[data-prd-plan-create]').click()");await until("!!document.querySelector('[data-prd-plan-open]')");const recoveredBody=calls.filter(call=>call.path.endsWith('/plan')).at(-1).body;
 check(recoveredBody.expectedRevision===2&&recoveredBody.requestId!==conflictBody.requestId&&recoveredBody.formDigest===conflictBody.formDigest&&recoveredBody.contentHash===conflictBody.contentHash&&plans.size===1,'Only a new explicit Create uses the reviewed revision and new nonce, preserving the original immutable brief');
 reset();dto.canManage=false;await visit();await evaluate('qa.controller.openRequest('+JSON.stringify(submissionId)+')');await until("!!document.querySelector('[data-project-intelligence]')");check(await evaluate("!document.querySelector('[data-prd-stage-select],[data-prd-plan-create],[data-prd-client-review],[data-ai-analyze],[data-prd-reply-prepare]')"),'Reader retains source review without manager actions');
 reset();dto.submissions[0].stage='booked';await visit();await open();check(await evaluate("document.querySelector('[data-prd-stage-select] option[value=booked]').disabled&&document.querySelector('[data-prd-stage-save]').disabled"),'Booked is readable but cannot be created from saved historical evidence');
 reset();await visit();await evaluate("document.querySelector('[data-prd-history]').open=true");await until("document.querySelector('[data-prd-history-content]').textContent.includes('Synthetic client')");check(await evaluate("document.querySelector('[data-prd-history-content]').textContent.includes('not a current event check')&&!document.querySelector('[data-prd-history-content] form')&&!document.querySelector('[data-prd-history-content] img')"),'Historical consultation receipt/context stays read-only and separate');
 for(const prefix of['project-booking','project-handoff','project-intelligence','project-pricing','project-calendar','quick-booking']){
  reset();await visit();if(!['project-booking','quick-booking'].includes(prefix))await open();denial={path:'/api/business-workspaces/'+prefix,status:403,held:true};
  if(prefix==='project-booking')await evaluate("document.querySelector('[data-prd-refresh]').click()");
  else if(prefix==='quick-booking')await evaluate("document.querySelector('[data-prd-history]').open=true");
  else if(prefix==='project-handoff')await evaluate("document.querySelector('[data-prd-plan-check]').click()");
  else if(prefix==='project-intelligence')await evaluate("document.querySelector('[data-ai-refresh]').click()");
  else await evaluate("document.querySelector('[data-prd-evidence]').open=true");
  await until("!document.querySelector('[data-project-request-desk]')");check(await evaluate("!document.body.textContent.includes('Full original brief')&&qa.denials===1"),prefix+' held denial purges whole original/AI/evidence mount immediately');
 }
 for(const prefix of['project-booking','project-intelligence','quick-booking']){reset();await visit();if(prefix==='project-intelligence')await open();denial={path:'/api/business-workspaces/'+prefix,status:401,held:prefix==='quick-booking'};await evaluate(prefix==='project-booking'?"document.querySelector('[data-prd-refresh]').click()":prefix==='project-intelligence'?"document.querySelector('[data-ai-refresh]').click()":"document.querySelector('[data-prd-history]').open=true");await until("!document.querySelector('[data-project-request-desk]')");check(await evaluate('qa.denials===1'),prefix+' current401 purges parent before malformed or held body');}
 reset();await visit();await evaluate("qa.realFetch=window.fetch.bind(window);qa.once=true;window.fetch=(url,init)=>{if(qa.once&&String(url).includes('project-booking')){qa.once=false;qa.signal=init.signal;return new Promise(resolve=>qa.release=()=>resolve(new Response('<html>PRIVATE</html>',{status:403})));}return qa.realFetch(url,init)};document.querySelector('[data-prd-refresh]').click()");await until("typeof qa.release==='function'");await evaluate("qa.identity='B';qa.mount()");await settled();await evaluate("qa.release()");await pause(60);check(await evaluate("qa.signal.aborted&&!!document.querySelector('[data-project-request-desk]')&&qa.denials===0"),'Late A denial cannot purge replacement B');
 await evaluate("window.dispatchEvent(new Event('pf:business-switch-start'))");check(await evaluate("!document.querySelector('[data-project-request-desk]')"),'Switch start clears private root immediately');
 reset();mode='error';await visit();check(await evaluate("document.querySelector('[data-prd-stats]').textContent.includes('Unknown')&&!document.body.textContent.includes('No saved requests')&&!document.body.textContent.includes('RAW_PRIVATE_SOURCE_FAILURE')"),'Unavailable source remains unknown, not an empty source');await screenshot('unavailable-390');
 reset();dto.submissions=[];await visit();check(await evaluate("document.body.textContent.includes('No saved requests')&&!document.querySelector('form')&&!document.body.textContent.includes('published form')"),'Verified empty source is useful internal empty state without customer forms');await screenshot('empty-390');
 check(calls.filter(call=>call.method==='POST').every(call=>/\/status$|\/analyze$|\/plan$|\/client$/u.test(call.path)),'Only explicit stage, analysis, client save, and linked-plan commands can write');
 check(blocked.length===0&&errors.length===0,'No external requests or execution exceptions');
 console.log(JSON.stringify({ok:true,checks,fixtureOnly:true,artifacts,realProviderRequests:0,realWrites:0}));
}catch(error){if(cdp)try{await screenshot('failure');}catch{}writeFileSync(path.join(artifacts,'failure.json'),JSON.stringify({error:error.stack,calls,blocked,errors},null,2));throw error;}finally{cdp?.close();browser?.kill();server.close();}
