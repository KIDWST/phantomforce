/* Actual Hub Calendar, owned hidden Chrome, synthetic loopback APIs only. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {calendarFixture,calendarAuthorization,tenant} from './test-project-calendar-client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(root,'tmp/workspace-calendar',new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(artifacts,{recursive:true});
const build=readFileSync(path.join(root,'app/index.html'),'utf8').match(/window\.PHANTOM_BUILD = "([^"]+)"/u)?.[1];assert(build);
const storeVersion=readFileSync(path.join(root,'app/js/business-hub.js'),'utf8').match(/from "\.\/store\.js\?v=([^"]+)"/u)?.[1];assert(storeVersion);
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert(chrome);
let dto,taskState,feedError=false,statusError=false,deny=false,denseEvents=false,browser,cdp,origin,checks=0;
let createUnconfirmed=false,editConflict=false;
const storedEvents=new Map();
const calls=[],blocked=[],errors=[],heldEvents=new Map();
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=(value,label)=>{assert(value,label);checks++;};
const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'})
  .formatToParts(new Date()).map(part=>[part.type,part.value]));
const today=[parts.year,parts.month,parts.day].join('-'),month=today.slice(0,7);
const namedMonth=value=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',year:'numeric',month:'long'}).format(new Date(value+'-01T12:00:00Z'));
function offsetMonth(value,amount){
  const instant=new Date(value+'-01T12:00:00Z');
  instant.setUTCMonth(instant.getUTCMonth()+amount);
  return instant.toISOString().slice(0,7);
}
const following=offsetMonth(month,1),eventDay=month+'-15',allDay=month+'-16';
const record={id:'00000000-0000-4000-8000-000000000123',tenantId:tenant,businessId:tenant,ws:tenant,kind:'shoot',title:'Synthetic internal target',customer:'Synthetic client',status:'briefing',due:eventDay,notes:'Actual scoped record fixture',metadata:{},version:1,createdAt:'2026-12-01T12:00:00Z',updatedAt:'2026-12-01T12:00:00Z',updatedBy:'synthetic'};
const taskDay=delta=>new Date(Date.parse(today+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
const dueTaskFixture=()=>({ok:true,tenant_id:tenant,canManage:true,state:taskState,today,through:taskDay(5),
  observedAt:taskState==='ready'?new Date().toISOString():null,truncated:false,tasks:taskState==='ready'?[
    {id:'minor-edit',title:'Send today’s final cut',dueDate:today,daysLeft:0,shortForm:null,longForm:null},
    {id:'convention',title:'Convention Video 2SF 1LF',dueDate:taskDay(5),daysLeft:5,shortForm:2,longForm:1},
  ]:[]});
const reset=()=>{dto=calendarFixture();taskState='ready';feedError=statusError=deny=denseEvents=createUnconfirmed=editConflict=false;heldEvents.clear();storedEvents.clear();};reset();
const eventCalls=()=>calls.filter(call=>call.url.endsWith('/events'));
const delayEvents=value=>{
  const gate={started:false,release:null};
  heldEvents.set(value,gate);
  const wait=new Promise(resolve=>gate.release=resolve);
  gate.wait=wait;
  return gate;
};
async function waitForRequest(predicate){
  for(let i=0;i<160;i++){if(predicate())return;await pause(25);}
  assert.fail('Calendar fixture did not receive the expected request');
}
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/qa'){res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><html data-command-os="2040" data-business="client-chicagoshots">
 <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/command-os.css">
 <link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/enterprise-workspace.css">
 <div class="phantom command-os-enabled" data-phantom>
  <header class="os-command-rail"><span>ChicagoShots</span></header><aside class="sidebar"></aside>
  <div class="app-main"><main class="console console-workspace console-workspace-wide" data-page-ws="business-calendar">
   <section class="workspace-page workspace-page-wide workspace-page-first" data-workspace-page="business-calendar">
    <div id="mount" class="workspace-page-body"></div>
   </section>
  </main></div>
  <footer class="os-system-line"></footer><nav class="mobile-bottom-nav"><button type="button">More</button></nav>
 </div><script type="module">import{renderBusinessHub}from'/app/js/business-hub.js';import{ctx,session}from'/app/js/store.js?v=${storeVersion}';ctx.session={database:true,orgId:'${tenant}',orgRole:'owner',role:'admin',userId:'synthetic',sessionId:'synthetic'};session.set({...ctx.session,token:'synthetic'});window.qa={ctx,session,opened:0,projectDrafts:[],projectLinks:[],mount(){const projectDraft=new URL(location.href).searchParams.has('projectDraft')?{projectId:'00000000-0000-4000-8000-000000000123',expectedVersion:3,title:'Linked project event',day:'${today}',isCurrent:()=>true}:null;qa.hub=renderBusinessHub(document.querySelector('#mount'),{businessId:'${tenant}',section:'calendar',initialCalendarDraft:projectDraft,navigate:route=>qa.opened=route,onDraftCalendarProject:detail=>{qa.projectDrafts.push(detail);return true},onProjectCalendarEventSaved:async detail=>{qa.projectLinks.push(detail);return true}});}};qa.mount();</script>`);return;}
 if(url.pathname.startsWith('/app/')){const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(path.resolve(root,'app')+path.sep)||!existsSync(file)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(readFileSync(file));return;}
 if(url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 const body=req.method==='POST'?JSON.parse(await new Promise(resolve=>{let text='';req.on('data',part=>text+=part);req.on('end',()=>resolve(text||'{}'));})):null;calls.push({url:url.pathname,query:url.search,method:req.method,body});
 if(url.pathname.startsWith('/api/business-workspaces/project-calendar')){
  if(deny&&url.pathname.endsWith('/events')){deny=false;res.writeHead(403,{'content-type':'text/html'});res.flushHeaders();return;}
  if(url.pathname.endsWith('/due-tasks/notifications'))return json(res,200,{ok:true,tenant_id:tenant,canManage:true,available:false,deviceFingerprints:[]});
  if(url.pathname.endsWith('/due-tasks'))return json(res,200,dueTaskFixture());
  if(req.method==='GET')return json(res,statusError?503:200,statusError?{ok:false}:dto);
  if(url.pathname.endsWith('/events/create')){
   const id='synthetic-created-'+body.requestId;
   const event={...body.event,id,etag:'"created-v1"'};
   storedEvents.set(id,event);
   if(createUnconfirmed){createUnconfirmed=false;return json(res,503,{ok:false,code:'PROJECT_CALENDAR_EVENT_UNCONFIRMED'});}
   return json(res,200,{...dto,event});
  }
  if(url.pathname.endsWith('/events/update')){
   const before=storedEvents.get(body.eventId);
   if(!before||before.etag!==body.etag||editConflict){
    if(before&&editConflict)storedEvents.set(before.id,{...before,title:'Google’s newer title',etag:'"changed-remotely"'});
    editConflict=false;
    return json(res,409,{ok:false,code:'PROJECT_CALENDAR_EVENT_CONFLICT'});
   }
   const event={...body.event,id:before.id,etag:'"updated-v2"'};
   storedEvents.set(event.id,event);
   return json(res,200,{...dto,event});
  }
  if(url.pathname.endsWith('/events')){
   if(feedError)return json(res,503,{ok:false});
   const requestedMonth=body.from.slice(0,7),gate=heldEvents.get(requestedMonth);
   if(gate){gate.started=true;await gate.wait;}
   if(res.destroyed)return;
   const events=[
    {id:'synthetic-google-timed-'+requestedMonth,title:requestedMonth===month?'Synthetic Google shoot':'Synthetic next-month shoot',start:requestedMonth+'-15T15:00:00Z',end:requestedMonth+'-15T18:00:00Z',allDay:false,location:'Synthetic studio',htmlLink:'https://calendar.google.com/calendar/event?eid=synthetic'},
    {id:'synthetic-all-day-'+requestedMonth,title:'Synthetic all-day edit',start:requestedMonth+'-16',end:requestedMonth+'-17',allDay:true},
   ];
   events.push(...[...storedEvents.values()].filter(event=>event.start.startsWith(requestedMonth)));
   if(denseEvents&&requestedMonth===month){
    for(let i=0;i<15;i++)events.push({id:'crowded-'+i,title:'Synthetic crowded item '+i,start:eventDay,end:allDay,allDay:true});
   }
   if(gate&&requestedMonth===month){
    const previousEnd=new Date(Date.parse(following+'-01T12:00:00Z')-86400000).toISOString().slice(0,10);
    events.push({id:'stale-cross-month',title:'Stale cross-month event',start:previousEnd,end:following+'-03',allDay:true});
   }
   return json(res,200,{...dto,eventFeed:{calendarId:dto.settings.calendarId,calendarName:dto.calendars[0].name,timezone:dto.calendars[0].timezone,
    from:new Date(body.from).toISOString(),to:new Date(body.to).toISOString(),observedAt:new Date().toISOString(),events,truncated:false,limit:500}});
  }
  if(url.pathname.endsWith('/start'))return json(res,200,calendarAuthorization());
  if(url.pathname.endsWith('/complete')){dto=calendarFixture('connected');return json(res,200,dto);}
  if(url.pathname.endsWith('/settings')){dto=calendarFixture('ready');return json(res,200,dto);}
  return json(res,400,{ok:false});
 }
 if(url.pathname==='/api/business-workspaces/records')return json(res,200,{ok:true,tenant_id:tenant,canManage:true,records:[record]});
 return json(res,503,{ok:false});
});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
function connect(url){const socket=new WebSocket(url),pending=new Map();let id=0;const opened=new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));socket.addEventListener('message',event=>{const message=JSON.parse(String(event.data));if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);if(message.method==='Fetch.requestPaused'){const e=message.params,allow=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank'||e.request.url.startsWith('data:');if(!allow)blocked.push(e.request.url);void send(allow?'Fetch.continueRequest':'Fetch.failRequest',allow?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(error=>{if(error.code!==-32602||error.message!=='Invalid InterceptionId.')errors.push(error.message);});}const call=pending.get(message.id);if(call){pending.delete(message.id);clearTimeout(call.timer);message.error?call.reject(Object.assign(Error(message.error.message),{code:message.error.code})):call.resolve(message.result);}});async function send(method,params={}){await opened;return new Promise((resolve,reject)=>{const own=++id,timer=setTimeout(()=>reject(Error('Owned Calendar fixture timeout')),20000);pending.set(own,{resolve,reject,timer});socket.send(JSON.stringify({id:own,method,params}));});}return{send,close:()=>socket.close()};}
async function evaluate(expression){const result=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
async function until(expression){for(let i=0;i<160;i++){if(await evaluate(expression))return;await pause(25);}throw Error('Calendar did not settle: '+expression);}
const ready=()=>until("!!document.querySelector('[data-wcal-status]')&&!!document.querySelector('[data-wcal-day]')");
let visitId=0;
async function visit(width,height=1000,query=''){
 await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await cdp.send('Page.navigate',{url:origin+'/qa?case='+ ++visitId+query});
 await until("new URL(location.href).searchParams.get('case')==="+JSON.stringify(String(visitId)));
 await ready();
 await until("['workspace-calendar.css','project-calendar.css','project-review.css','workspace-calendar-editor.css'].every(name=>[...document.querySelectorAll('link[rel=stylesheet]')].some(link=>link.href.includes('/'+name+'?')&&link.sheet))");
}
const cell=day=>"[data-wcal-day='"+day+"']";
const node=selector=>"document.querySelector("+JSON.stringify(selector)+")";
const hasText=(selector,needle)=>node(selector)+"?.textContent.includes("+JSON.stringify(needle)+")";
const visible=selector=>"(()=>{const el="+node(selector)+";if(!el?.getClientRects().length)return false;const css=getComputedStyle(el);return css.display!=='none'&&css.visibility!=='hidden'&&Number(css.opacity)>0;})()";
const click=selector=>evaluate(node(selector)+".click()");
const toggleSettings=()=>click('[data-wcal-status]');
const selectAgenda=()=>click('[data-wcal-view="agenda"]');
const selectMonth=()=>click('[data-wcal-view="month"]');
const initialEvents=()=>until(hasText(cell(eventDay),'Synthetic Google shoot'));
async function screenshot(name){const result=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(result.data,'base64'));}
try{
 const profile=path.join(artifacts,'owned-profile');mkdirSync(profile);browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<120&&!existsSync(portFile);i++)await pause(50);assert(existsSync(portFile));const debug='http://127.0.0.1:'+readFileSync(portFile,'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(response=>response.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
 for(const [width,height] of[[320,568],[390,700],[640,635],[1440,900]]){
  reset();
  const before=calls.length;
  await visit(width,height);
  await initialEvents();
  await until(hasText(cell(today)+' .wcal-task','Send today’s final cut'));
  check(await evaluate('innerWidth')===width,'Actual viewport '+width);
  check(await evaluate("document.querySelectorAll('[data-wcal-day]').length===42&&!document.querySelector('[data-pc-form]')"),'Lean calendar month grid '+width);
  const visitCalls=calls.slice(before);
  const ownEvents=visitCalls.filter(call=>call.url.endsWith('/events'));
  const statusRequest=visitCalls.findIndex(call=>call.url.endsWith('/project-calendar')&&call.method==='GET');
  check(ownEvents.length===1&&ownEvents[0].method==='POST'&&ownEvents[0].body.from.startsWith(month)&&
    ownEvents[0].body.to.startsWith(following)&&ownEvents[0].body.expectedVersion===dto.version&&
    statusRequest>=0&&statusRequest<visitCalls.indexOf(ownEvents[0]),
   'Verified Calendar entry automatically reads the exact visible month once '+width);
  check(await evaluate("!document.querySelector('[data-wcal-pull],.wcal-legend')&&document.querySelector('[data-wcal-settings]').hidden&&document.querySelector('[data-wcal-tasks]').closest('[data-wcal-settings]')"),
    'Manual event pull and legend are absent, and task settings stay out of the normal view '+width);
  check(await evaluate("!document.body.textContent.includes('Synthetic internal target')"),'Internal work stays out of the Google Calendar view '+width);
  await click(cell(eventDay));
  check(await evaluate(hasText('.wcal-agenda','Synthetic Google shoot')),'A day click shows its Google event '+width);
  await evaluate(node(cell(eventDay))+".focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
  check(await evaluate("document.activeElement.dataset.wcalDay==="+JSON.stringify(allDay)+"&&"+hasText('.wcal-agenda','Synthetic all-day edit')),
    'Keyboard day navigation lands on the all-day event '+width);
  await click(cell(today));
  check(await evaluate(hasText('.wcal-agenda','Send today’s final cut')),'A day click also reveals a dated Google task '+width);
  const due=taskDay(5),dueMonth=due.slice(0,7);
  if(dueMonth!==month){await click('[data-wcal-next]');await until(hasText(cell(due)+' .wcal-task','Convention Video'));}
  await click(cell(due));
  check(await evaluate(hasText('.wcal-agenda','Convention Video 2SF 1LF')+"&&"+hasText('.wcal-agenda','(5 days)')),
    'The selected-date task keeps its original short/long counts and due offset '+width);

  if(width===1440){
   const point=await evaluate('(()=>{const dot='+node('[data-wcal-status]')+';dot.scrollIntoView({block:"center"});const box=dot.getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2};})()');
   await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
   await until(visible('[data-wcal-tooltip][role=tooltip]'));
   check(await evaluate("document.querySelector('[data-wcal-status]').dataset.state==='green'&&/google/i.test(document.querySelector('[data-wcal-tooltip]').textContent)"),
    'Mouse hover reveals the connected Google status without opening settings');
   await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
   await until('!'+visible('[data-wcal-tooltip]'));
   checks++;
  }
  await selectAgenda();
  check(await evaluate(hasText('.wcal-agenda-list','Convention Video 2SF 1LF')),'Dated agenda also includes the Google task '+width);
  await selectMonth();
  await click('[data-wcal-today]');
  await initialEvents();
  await toggleSettings();
  check(await evaluate("!document.querySelector('[data-wcal-settings]').hidden&&!!document.querySelector('[data-pc-refresh]')"),
   'Connection controls live inside the status settings panel '+width);
  await evaluate(node('[data-pc-refresh]')+'.focus()');
  await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until("document.querySelector('[data-wcal-settings]').hidden");
  check(await evaluate('document.activeElement==='+node('[data-wcal-status]')),'Escape closes settings and restores dot focus '+width);
  check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'No horizontal overflow '+width);
  const geometry=await evaluate("(()=>{const main=document.querySelector('.console'), grid=document.querySelector('.wcal-days'), dock=innerWidth<=900?document.querySelector('.mobile-bottom-nav'):document.querySelector('.os-system-line');const shell=main.getBoundingClientRect(),days=grid.getBoundingClientRect();return {viewport:innerHeight,scrollHeight:main.scrollHeight,clientHeight:main.clientHeight,scrollY:window.scrollY,overflow:getComputedStyle(main).overflowY,daysHeight:days.height,shellTop:shell.top,shellBottom:shell.bottom,lastDayBottom:grid.lastElementChild.getBoundingClientRect().bottom,dockTop:dock.getBoundingClientRect().top}})()");
  check(geometry.scrollHeight<=geometry.clientHeight+1 && geometry.scrollY===0 && geometry.overflow==='clip' &&
    geometry.daysHeight>200 && geometry.shellBottom<=height+1 && geometry.lastDayBottom<=geometry.dockTop+1,
    'All six weeks fit above the bottom bar without a page scrollbar '+width+'x'+height+' '+JSON.stringify(geometry));
  if(width===640){
   const point=await evaluate("(()=>{const r=document.querySelector('.wcal-days').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
   await cdp.send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:900});
   await pause(100);
   check(await evaluate("window.scrollY===0 && document.querySelector('.console').scrollTop===0"),
     'Wheel input on the split-screen month does not move the page');
  }
  await evaluate('document.activeElement.blur();window.scrollTo({top:0,behavior:"instant"})');
  await until('!'+visible('[data-wcal-tooltip]'));
  await screenshot('calendar-'+width);
 }

 reset();
 await visit(320,568);
 await initialEvents();
 await until("document.querySelector('[data-wcal-status]').dataset.state==='green'");
 const newEvent='[data-wcal-new-event]', modal='[data-wcal-event-editor][open]', save='[data-wcal-event-save]';
 const editorInput=name=>modal+' [name="'+name+'"]';
 const enter=(name,value)=>evaluate("(()=>{const input="+node(editorInput(name))+";input.value="+JSON.stringify(value)+";input.dispatchEvent(new Event('input',{bubbles:true}));})()");
 const narrowToolbar=await evaluate("(()=>{const b="+node(newEvent)+";const r=b.getBoundingClientRect(),t=b.querySelector('.wcal-event-button-label');return {width:r.width,height:r.height,labelDisplay:getComputedStyle(t).display,scrollWidth:document.documentElement.scrollWidth,innerWidth}})()");
 check(narrowToolbar.width>=42&&narrowToolbar.height>=42&&narrowToolbar.labelDisplay==='none'&&narrowToolbar.scrollWidth<=narrowToolbar.innerWidth,
  'Narrow toolbar uses an accessible 42px icon button without horizontal overflow '+JSON.stringify(narrowToolbar));
 await click(newEvent);
 await until(visible(modal));
 check(await evaluate("document.activeElement==="+node(editorInput('title'))+"&&"+hasText('[data-wcal-event-destination]',dto.calendars[0].name)),
  'Editor focuses the title and identifies the selected Google calendar');
 await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await until("!document.querySelector("+JSON.stringify(modal)+")");
 check(await evaluate('document.activeElement==='+node(newEvent)),'Escape closes the editor and restores toolbar focus');
 const day=month+'-22',lastDay=month+'-23';
 await click(cell(day));
 await click('[data-wcal-add-event="'+day+'"]');
 await until(visible(modal));
 check(await evaluate(node(editorInput('start'))+'.value==='+JSON.stringify(day)),
  'Adding from an empty day prefills the selected date');
 await enter('title','  New Google calendar shoot  ');
 await enter('location','Studio 2');
 await click(editorInput('allDay'));
 await enter('end',lastDay);
 await screenshot('calendar-event-editor-320');
 createUnconfirmed=true;
 await click(save);
 await until(hasText('[data-wcal-event-error]','did not confirm'));
 const lastCreate=()=>calls.filter(call=>call.url.endsWith('/events/create')).at(-1).body;
 const firstCreate=lastCreate();
 check(firstCreate.expectedVersion===dto.version&&/^[0-9a-f-]{36}$/u.test(firstCreate.requestId)&&
  firstCreate.event.start===day&&firstCreate.event.end===month+'-24'&&firstCreate.event.allDay===true,
  'Create sends a stable UUID, real calendar version and exclusive Google all-day end');
 check(await evaluate(node(editorInput('title'))+'.value==="  New Google calendar shoot  "'),
  'Unconfirmed create leaves the original draft open');
 const createRefresh=delayEvents(month);
 await click(save);
 await waitForRequest(()=>createRefresh.started);
 await until("!document.querySelector("+JSON.stringify(modal)+")");
 check(JSON.stringify(lastCreate())===JSON.stringify(firstCreate)&&storedEvents.size===1,
  'An uncertain save retries the same UUID and payload without duplicating the event');
 check(await evaluate(hasText('.wcal-agenda','New Google calendar shoot')+"&&"+hasText('[data-wcal-event-announcement]','Event saved to Google Calendar')),
  'Confirmed creation appears before the next Google month fetch returns');
 createRefresh.release();
 heldEvents.delete(month);
 await until("document.querySelector('[data-wcal-status]').dataset.state==='green'");
 await selectAgenda();
 const eventId='synthetic-created-'+firstCreate.requestId;
 const edit='[data-wcal-edit-event="'+eventId+'"]';
 await click(edit);
 await until(visible(modal));
 check(await evaluate(node(editorInput('end'))+'.value==='+JSON.stringify(lastDay)),
  'Editing shows the human-inclusive last day');
 await enter('title','Updated Google calendar shoot');
 await click(editorInput('allDay'));
 await enter('startTime','14:00');
 await enter('endTime','15:30');
 await enter('end',day);
 await click(save);
 await until("!document.querySelector("+JSON.stringify(modal)+")");
 await until(hasText('.wcal-agenda-list','Updated Google calendar shoot'));
 const lastUpdate=()=>calls.filter(call=>call.url.endsWith('/events/update')).at(-1).body;
 check(lastUpdate().expectedVersion===dto.version&&lastUpdate().eventId===eventId&&lastUpdate().etag==='"created-v1"'&&
  lastUpdate().event.allDay===false&&/^.+T14:00:00[+-]\d{2}:\d{2}$/u.test(lastUpdate().event.start),
  'Edit uses the ETag and sends timed values in the selected Google calendar time zone');
 check(await evaluate("!document.querySelector('[data-wcal-edit-event^=synthetic-google-timed]')"),
  'Feed rows without an ETag have no edit control');
 await click(edit);
 await enter('title','My pending draft');
 editConflict=true;
 await click(save);
 await until(hasText('[data-wcal-event-error]','changed in Google Calendar'));
 check(lastUpdate().etag==='"updated-v2"'&&await evaluate(node(editorInput('title'))+'.value==="My pending draft"'),
  'An ETag conflict preserves the pending draft and identifies the concurrent change');
 await click('[data-wcal-editor-cancel]');
 await until(hasText('.wcal-agenda-list','Google’s newer title'));
 check(await evaluate('document.activeElement==='+node(edit)),'Closing after a refresh restores focus to the replacement edit control');

 reset();
 await visit(390);
 await initialEvents();
 await click(cell(eventDay));
 const sourceEvent='[data-wcal-view-event="synthetic-google-timed-'+month+'"]';
 await click(sourceEvent);
 await until(visible(modal));
 await until(visible('[data-wcal-draft-project]'));
 await click('[data-wcal-draft-project]');
 await until('qa.projectDrafts.length===1');
 check(await evaluate("qa.projectDrafts[0].title==='Synthetic Google shoot'&&qa.projectDrafts[0].googleCalendarEvent.calendarId==="+JSON.stringify(dto.settings.calendarId)+"&&qa.projectDrafts[0].googleCalendarEvent.eventId==="+JSON.stringify('synthetic-google-timed-'+month)+"&&qa.projectDrafts[0].googleCalendarEvent.htmlLink==='https://calendar.google.com/calendar/event?eid=synthetic'"),
   'Drafting a project from a verified Google event preserves its calendar ID, event ID, title and safe link');

 reset();
 await visit(390,700,'&projectDraft=1');
 await initialEvents();
 await until(visible(modal));
 check(await evaluate(node(editorInput('title'))+'.value==="Linked project event"'),'A project opens its linked Google event draft in Calendar');
 await click(editorInput('allDay'));
 await click(save);
 await until('!document.querySelector("'+modal+'")');
 const linkedCreate=calls.filter(call=>call.url.endsWith('/events/create')).at(-1).body;
 check(await evaluate("qa.projectLinks.length===1&&qa.projectLinks[0].projectId==='00000000-0000-4000-8000-000000000123'&&qa.projectLinks[0].googleCalendarEvent.calendarId==="+JSON.stringify(dto.settings.calendarId)+"&&qa.projectLinks[0].googleCalendarEvent.eventId==="+JSON.stringify('synthetic-created-'+linkedCreate.requestId)+"&&qa.projectLinks[0].googleCalendarEvent.title==='Linked project event'&&typeof qa.projectLinks[0].isCurrent==='function'"),
   'Only after Google confirms a new event does Calendar hand its exact event reference back to the originating project');

 reset();denseEvents=true;
 await visit(640,490);
 await until(hasText(cell(eventDay),'Synthetic crowded item'));
 await click(cell(eventDay));
 const busyDetail=await evaluate("(()=>{const a=document.querySelector('.wcal-days + .wcal-agenda');const main=document.querySelector('.console');return {tabIndex:a?.tabIndex,scrollHeight:a?.scrollHeight,clientHeight:a?.clientHeight,agendaBottom:a?.getBoundingClientRect().bottom,mainBottom:main?.getBoundingClientRect().bottom,overflow:getComputedStyle(a).overflowY}})()");
 check(busyDetail.tabIndex===0&&busyDetail.scrollHeight>busyDetail.clientHeight&&busyDetail.agendaBottom<=busyDetail.mainBottom,
   'A busy day uses its own keyboard-accessible detail area inside the fixed Calendar '+JSON.stringify(busyDetail));
 await selectAgenda();
 check(await evaluate("(()=>{const agenda=document.querySelector('.wcal-agenda-list');agenda.scrollTop=agenda.scrollHeight;return agenda.tabIndex===0&&agenda.scrollTop>0&&document.querySelector('.console').scrollTop===0})()"),
   'A long month agenda can reach its last entries without moving the page');
 await evaluate("qa.hub.dispose();const box=document.createElement('div');box.style.height='1500px';document.querySelector('#mount').append(box);document.querySelector('.workspace-page').dataset.workspacePage='business-projects';document.querySelector('.console').dataset.pageWs='business-projects'");
 check(await evaluate("(()=>{const main=document.querySelector('.console');return getComputedStyle(main).overflowY==='auto'&&main.scrollHeight>main.clientHeight})()"),
   'Leaving Calendar restores the normal overflow behavior for other workspace pages');

 reset();
 await visit(390);
 await initialEvents();
 await until("document.querySelector('[data-wcal-status]').dataset.state==='green'");
 const resumeBaseline=eventCalls().length;
 await evaluate("window.dispatchEvent(new Event('focus'))");
 await pause(100);
 check(eventCalls().length===resumeBaseline,'Returning immediately to a current month avoids a duplicate read');
 await evaluate("window.qaRealNow=Date.now; const stale=Date.now()+300001; Date.now=()=>stale; Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'))");
 await pause(100);
 check(eventCalls().length===resumeBaseline,'A hidden stale calendar does not contact Google');
 await evaluate("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))");
 await waitForRequest(()=>eventCalls().length===resumeBaseline+1);
 check(eventCalls().at(-1).body.from.startsWith(month),'A visible stale month automatically refreshes on return');
 await evaluate("Date.now=window.qaRealNow;delete window.qaRealNow");

 reset();
 const firstGate=delayEvents(month),nextGate=delayEvents(following);
 const beforeRace=eventCalls().length;
 await visit(390);
 await waitForRequest(()=>firstGate.started);
 await click('[data-wcal-next]');
 await until(hasText('[data-wcal-month]',namedMonth(following)));
 check(eventCalls().length===beforeRace+1,'Rapid navigation waits for the single in-flight month read');
 firstGate.release();
 await waitForRequest(()=>nextGate.started);
 await selectAgenda();
 check(await evaluate("!document.body.textContent.includes('Stale cross-month event')&&!document.body.textContent.includes('Synthetic Google shoot')"),
   'Late response for A does not populate B while B is still loading');
 nextGate.release();
 await until(hasText('.wcal-agenda-list','Synthetic next-month shoot'));
 check(eventCalls().length===beforeRace+2&&eventCalls().at(-1).body.from.startsWith(following),
   'Navigation coalesces to B and automatically loads its exact month once');
 check(await evaluate(hasText('[data-wcal-month]',namedMonth(following))+"&&!document.body.textContent.includes('Stale cross-month event')"),
   'Only the requested month is shown after the newer result arrives');

 reset();taskState='tasks_permission_required';await visit(390);await initialEvents();
 check(await evaluate("!document.querySelector('.wcal-task')&&document.querySelector('[data-wcal-settings]').hidden"),
   'Calendar-only access leaves the main view focused on events');
 await toggleSettings();
 await until("!!document.querySelector('[data-pc-refresh]')");
 check(await evaluate("document.querySelector('[data-wcal-settings]').textContent.includes('Google Tasks')"),
   'Missing Tasks permission is recoverable from settings');

 reset();await visit(390);await initialEvents();feedError=true;
 await click('[data-wcal-next]');
 await until(hasText('[data-wcal-tooltip]','could not sync this month'));
 check(await evaluate("!document.body.textContent.includes('Synthetic Google shoot')"),'Failed next-month read never reuses the previous month');
 reset();await visit(390);await initialEvents();deny=true;
 await click('[data-wcal-next]');
 await until("!document.querySelector('[data-workspace-calendar]')");
 check(await evaluate("!document.body.textContent.includes('Synthetic Google shoot')"),'Held current 403 clears private whole parent before body');

 reset();statusError=true;
 const beforeUnverified=eventCalls().length;
 await visit(390);
 await until(hasText('[data-wcal-tooltip]','connection could not be checked'));
 check(eventCalls().length===beforeUnverified,'Failed Google status verification never requests the event feed');
 reset();await visit(390);await initialEvents();dto=calendarFixture('disconnected');await evaluate(`(async()=>{qa.hub.dispose();const native=await import('/app/js/project-calendar.js?v=${build}');qa.fakeWindow={open(){qa.popup={location:{href:'about:blank'},close(){this.closed=true}};return qa.popup},addEventListener(type,fn){if(type==='message')qa.receive=fn},removeEventListener(){}};qa.native=native.renderProjectCalendarConnection(document.querySelector('#mount'),{getTenant:()=>qa.ctx.session.orgId,getToken:()=>'synthetic',getSessionId:()=>qa.ctx.session.sessionId,getIdentity:()=>qa.ctx.session.userId,window:qa.fakeWindow});})()`);await until("!!document.querySelector('[data-pc-connect]')");
 check(await evaluate("document.querySelector('[data-pc-settings]').open&&!document.querySelector('[data-pc-form]')"),'explicit connection-only mode exposes Google linking without a client reservation form');
 await evaluate("document.querySelector('[data-pc-connect]').click()");await until("qa.popup?.location.href.startsWith('https://accounts.google.com/')");check(calls.at(-1).url.endsWith('/start')&&!Object.hasOwn(calls.at(-1).body,'includeTasks'),'Calendar connect retains the existing native flow without requesting Tasks');
 await evaluate("qa.receive({source:qa.popup,origin:'https://app.phantomforce.online',data:{protocol:'phantomforce.gmail-oauth.v1',type:'authorization_response',state:new URL(qa.popup.location.href).searchParams.get('state'),code:'synthetic-user-approved-code'}})");await until("!!document.querySelector('[data-pc-calendar-form]')");await evaluate("document.querySelector('[name=calendarId]').value='synthetic-owned-calendar';document.querySelector('[data-pc-calendar-form]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");await until("document.querySelector('[data-pc-status]').textContent.includes('Owned calendar selected')");check(calls.some(call=>call.url.endsWith('/complete'))&&calls.some(call=>call.url.endsWith('/settings'))&&!calls.some(call=>call.url.endsWith('/reserve')),'owned fake-popup callback and explicit calendar selection never create an appointment');
 await evaluate("qa.native.connectTasks()");
 check(calls.at(-1).url.endsWith('/start')&&calls.at(-1).body.includeTasks===true,'existing Calendar can explicitly add Tasks permission');
 reset();await visit(390);await evaluate("qa.ctx.session={...qa.ctx.session,userId:'replacement',sessionId:'replacement'};window.dispatchEvent(new Event('pf:session-change'))");check(await evaluate("!document.querySelector('[data-workspace-calendar]')"),'native login replacement clears Calendar lifetime');
 check(calls.filter(call=>call.method==='POST').every(call=>['events','events/create','events/update','start','complete','settings'].some(action=>call.url.endsWith('/'+action))),'fixture calls only approved Calendar routes on the isolated loopback');check(errors.length===0&&blocked.length===0,'no execution errors or external requests');
 const report={ok:true,suite:'workspace-calendar-browser',checks,artifacts,syntheticOnly:true,providerCalls:0,calendarWrites:0,userBrowser:false};writeFileSync(path.join(artifacts,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{cdp?.close();if(browser&&browser.exitCode===null){browser.kill();await new Promise(resolve=>browser.once('exit',resolve));}server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
