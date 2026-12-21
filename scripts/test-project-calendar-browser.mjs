import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {calendarFixture,reservationFixture,calendarAuthorization,tenant,id,now} from './test-project-calendar-client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(root,'tmp/project-calendar-browser',new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(artifacts,{recursive:true});
const interruptedAttempt='I'.repeat(43), interruptedState='L'.repeat(43);
const replacementAttempt='N'.repeat(43), replacementState='F'.repeat(43);
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert.ok(chrome);
let dto=calendarFixture(),failure='',ambiguousCompletion=false,outcome='confirmed',reconcileOutcome='confirmed',deny=null,finish=null,browser,cdp,origin,checks=0;const calls=[],blocked=[],pause=ms=>new Promise(r=>setTimeout(r,ms)),check=(v,n)=>{assert.ok(v,n);checks++;};
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost'),json=(code,value)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(url.pathname==='/qa'){res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app/phantom.css"><link rel="stylesheet" href="/app/business-workspaces.css"><link rel="stylesheet" href="/app/project-calendar.css"><style>body{margin:0;background:#090f15}main{max-width:1100px;margin:auto;padding:14px;box-sizing:border-box}</style><main class="business-hub" id="mount"></main><script type="module">import{renderProjectCalendar,renderProjectCalendarConnection}from'/app/js/project-calendar.js';window.qa={identity:'owner',tenant:'${tenant}',session:'synthetic',opens:0,denials:0,events:[],statuses:[]};qa.win={addEventListener:(...args)=>window.addEventListener(...args),removeEventListener:(...args)=>window.removeEventListener(...args),open:()=>{qa.opens++;return qa.popup={location:{href:''},closed:false,close(){this.closed=true}}}};const render=new URL(location.href).searchParams.has('connection')?renderProjectCalendarConnection:renderProjectCalendar;qa.mount=()=>qa.controller=render(document.querySelector('#mount'),{submissionId:'${id}',getTenant:()=>qa.tenant,getToken:()=>'',getSessionId:()=>qa.session,getIdentity:()=>qa.identity,window:qa.win,now:()=>${now},onDenied:()=>qa.denials++,onStatusChanged:value=>qa.statuses.push(value),onReservationChanged:r=>qa.events.push(r)});qa.message=(origin,state,source=qa.popup)=>{const event=new Event('message');Object.defineProperties(event,{origin:{value:origin},source:{value:source},data:{value:{protocol:'phantomforce.gmail-oauth.v1',type:'authorization_response',state,code:'synthetic-code'}}});window.dispatchEvent(event)};qa.mount();</script>`);return;}
 if(url.pathname.startsWith('/app/')&&/\.(?:js|css|woff2?|png|webp|svg)$/u.test(url.pathname)){const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(path.resolve(root,'app')+path.sep)||!existsSync(file)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});res.end(readFileSync(file));return;}
 if(url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 if(!url.pathname.startsWith('/api/business-workspaces/project-calendar'))return json(404,{ok:false});
 const body=req.method==='POST'?JSON.parse(await new Promise(resolve=>{let text='';req.on('data',c=>text+=c);req.on('end',()=>resolve(text));})):null;calls.push({path:url.pathname,method:req.method,body});if(req.headers['x-phantomforce-business']!==tenant||req.headers['x-phantomforce-session']!=='synthetic')return json(403,{ok:false});
 if(deny){const d=deny;deny=null;res.writeHead(d.status,{'content-type':'text/html'});res.flushHeaders();if(d.held)finish=()=>{if(!res.destroyed)res.end('<html>PRIVATE</html>');};else res.end('<html>PRIVATE</html>');return;}
 if(failure){const code=failure;failure='';return json(code==='PROJECT_CALENDAR_BUSY'?409:503,{ok:false,code,error:'DO_NOT_SHOW_PRIVATE'});}
 if(req.method==='GET')return json(200,dto);
 if(url.pathname.endsWith('/application')){assert.equal(body.application.clientId,'synthetic.apps.googleusercontent.com');assert.equal(body.application.clientSecret,'synthetic-private-secret');dto=calendarFixture('disconnected');dto.setup.configurationSource='tenant';dto.version++;return json(200,dto);}
 if(url.pathname.endsWith('/start')){
  const authorization=calendarAuthorization();
  if(body.replaceAttemptId===interruptedAttempt){
   const url=new URL(authorization.authorizationUrl);
   url.searchParams.set('state',replacementState);
   return json(200,{...authorization,version:8,attemptId:replacementAttempt,state:replacementState,authorizationUrl:url.href});
  }
  return json(200,authorization);
 }
 if(url.pathname.endsWith('/complete')){
  const loseFirstResponse=ambiguousCompletion;ambiguousCompletion=false;
  if(body.attemptId===replacementAttempt){
   assert.deepEqual(body,{attemptId:replacementAttempt,state:replacementState,code:'synthetic-code'});
   dto=calendarFixture('ready');dto.version=9;
  }else{
   assert.deepEqual(body,{attemptId:'O'.repeat(43),state:'A'.repeat(43),code:'synthetic-code'});
   dto=calendarFixture('connected');dto.version=5;
  }
  if(loseFirstResponse)return json(503,{ok:false,code:'PROJECT_CALENDAR_UNAVAILABLE',error:'DO_NOT_SHOW_PRIVATE'});
  return json(200,dto);
 }
 if(url.pathname.endsWith('/settings')){dto.settings.calendarId=body.calendarId;dto.state='ready';dto.version++;return json(200,dto);}
 if(url.pathname.endsWith('/reserve')){const row=reservationFixture(outcome);row.requestId=body.requestId;row.start=new Date(body.start).toISOString();row.end=new Date(body.end).toISOString();row.bufferMinutes=body.bufferMinutes;dto=calendarFixture('ready',[row]);dto.version++;return json(200,{...dto,reservation:row,replayed:false});}
 if(url.pathname.endsWith('/reconcile')){const row={...dto.reservations[0],...reservationFixture(reconcileOutcome)};dto=calendarFixture('ready',[row]);dto.version++;return json(200,{...dto,reservation:row});}
 return json(200,dto);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));origin=`http://127.0.0.1:${server.address().port}`;
function connect(url){const socket=new WebSocket(url),pending=new Map(),listeners=new Map(),errors=[];let sequence=0;const opened=new Promise(r=>socket.addEventListener('open',r,{once:true}));socket.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.method)listeners.get(m.method)?.(m.params);const call=pending.get(m.id);if(call){pending.delete(m.id);clearTimeout(call.timer);m.error?call.reject(Error(m.error.message)):call.resolve(m.result);}});return{errors,on:(n,fn)=>listeners.set(n,fn),close:()=>socket.close(),async send(method,params={}){await opened;return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(Error('Owned fixture timeout')),20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}};}
async function evaluate(expression){const r=await cdp.send('Runtime.evaluate',{expression:`{${expression}}`,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function until(expression){for(let i=0;i<150;i++){if(await evaluate(expression).catch(()=>false))return;await pause(40);}throw Error('Did not settle: '+expression);}
const settled=()=>until(`document.querySelector('[data-project-calendar]')?.getAttribute('aria-busy')==='false'`);
async function visit(width,connectionOnly=false){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1100,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/qa'+(connectionOnly?'?connection=1':'')});await settled();}
async function capture(name){check(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),name+' fits width');const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});writeFileSync(path.join(artifacts,name+'.png'),Buffer.from(shot.data,'base64'));}
async function fillInterval(){await evaluate(`for(const[name,value]of Object.entries({start:'2026-12-18T09:00',end:'2026-12-18T17:00',timezone:'America/Chicago',bufferMinutes:'30'})){const input=document.querySelector('[name='+name+']');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}document.querySelector('[name=confirm]').checked=true;document.querySelector('[data-pc-form]').requestSubmit();`);await settled();}
try{
 const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await pause(100);check(existsSync(portFile),'Owned hidden fixture launched');const debug='http://127.0.0.1:'+readFileSync(portFile,'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});cdp.on('Fetch.requestPaused',e=>{const allow=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank'||e.request.url.startsWith('data:');if(!allow)blocked.push(e.request.url);void cdp.send(allow?'Fetch.continueRequest':'Fetch.failRequest',allow?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(error=>{if(error.message!=='Invalid InterceptionId.')cdp.errors.push(error.message);});});
 for(const width of[390,1440]){dto=calendarFixture('ready',[reservationFixture()]);const before=calls.length;await visit(width);check(calls.slice(before).every(c=>c.method==='GET')&&await evaluate('qa.opens===0'),'Opening reads receipt without provider or popup action');check(await evaluate(`document.body.textContent.includes('Saved verified Google reservation')&&document.body.textContent.includes('America/Chicago')&&document.body.textContent.includes('30 minutes protected')`),'Full project interval and verified receipt remain explicit');await capture('verified-project-'+width);}
 reconcileOutcome='attention';await evaluate(`document.querySelector('[data-pc-reconcile]').click()`);await settled();check(await evaluate(`document.body.textContent.includes('Reservation needs attention')&&!document.body.textContent.includes('Saved verified Google reservation')&&qa.events.at(-1).status==='attention'&&qa.events.at(-1).verifiedAt===null`),'Deleted or unverified formerly confirmed event loses its confirmation on explicit receipt check');reconcileOutcome='confirmed';
 dto=calendarFixture('configuration_required');await visit(390);
 await evaluate(`document.querySelector('[data-pc-settings]').open=true;document.querySelector('[data-pc-application]').closest('details').open=true`);
 check(await evaluate(`!document.querySelector('[data-pc-connect]')&&document.querySelector('[data-pc-form] fieldset').disabled&&qa.opens===0`),'Missing application blocks reservation and consent');
 await capture('application-required-390');
 await visit(390,true);
 const syntheticClientId='synthetic.apps.googleusercontent.com', syntheticSecret='synthetic-private-secret';
 const fillApplication=(clientId,clientSecret)=>evaluate(`
   const form=document.querySelector('[data-pc-application]');
   form.closest('details').open=true;
   form.elements.clientId.value=${JSON.stringify(clientId)};
   form.elements.clientSecret.value=${JSON.stringify(clientSecret)};
   form.requestSubmit();
 `);
 const settingsResult=()=>evaluate(`
   const panel=document.querySelector('[data-project-calendar]'),form=panel.querySelector('[data-pc-application]'),
     alert=panel.querySelector('[data-pc-application-error]'),notice=panel.querySelector('[data-pc-notice]'),
     cta=[...panel.querySelectorAll('button')].find(button=>/^Connect Google Tasks$/i.test(button.textContent.trim()));
   ({editorOpen:form?.closest('details').open,clientId:form?.elements.clientId.value,
     secretCleared:!form?.elements.clientSecret.value,rawSecretLeaked:document.body.innerHTML.includes('${syntheticSecret}'),
     showError:!!alert?.getClientRects().length&&!!alert.textContent.trim(),error:alert?.textContent,
     showNotice:!!notice?.getClientRects().length&&!!notice.textContent.trim(),notice:notice?.textContent,
     canConnect:!!cta?.getClientRects().length&&!cta.disabled,opens:qa.opens})
 `);
 const applicationCalls=()=>calls.filter(call=>call.path.endsWith('/application'));
 const beforeApplication=applicationCalls().length;
 failure='PROJECT_CALENDAR_UNAVAILABLE';
 await fillApplication(' '+syntheticClientId+' ',' '+syntheticSecret+' ');
 await settled();
 const rejected=await settingsResult();
 check(applicationCalls().length===beforeApplication+1&&applicationCalls().at(-1).body.application.clientId===syntheticClientId&&
   applicationCalls().at(-1).body.application.clientSecret===syntheticSecret,'Application save trims both pasted inputs before dispatch.');
 check(rejected.editorOpen&&rejected.showError&&/could not confirm the save/i.test(rejected.error)&&!rejected.error.includes('DO_NOT_SHOW_PRIVATE')&&
   rejected.clientId===syntheticClientId&&rejected.secretCleared&&!rejected.rawSecretLeaked&&rejected.opens===0,
   'Rejected application save stays open with visible guidance, retained public ID and cleared secret.');
 await evaluate(`document.querySelector('[data-pc-refresh]').click()`);
 await settled();
 await fillApplication(syntheticClientId,syntheticSecret);
 await settled();
 const saved=await settingsResult();
 check(saved.secretCleared&&!saved.rawSecretLeaked&&saved.opens===0,'Application secret clears and is never echoed or retained in DOM.');
 check(saved.showNotice&&/application saved/i.test(saved.notice)&&saved.canConnect,
   'Saved application keeps a visible confirmation and Connect Google Tasks action in the setup panel.');
 await evaluate(`[...document.querySelector('[data-project-calendar]').querySelectorAll('button')]
   .find(button=>/^Connect Google Tasks$/i.test(button.textContent.trim())).click()`);
 await settled();
 check(await evaluate(`qa.opens===1&&qa.popup.location.href.startsWith('https://accounts.google.com/o/oauth2/v2/auth')`),
   'Only explicit Connect opens pinned Google sign-in.');
 check(calls.at(-1).path.endsWith('/start')&&calls.at(-1).body.includeTasks===true,
   'The setup CTA explicitly requests Google Tasks access.');
 const beforeComplete=calls.length;
 await evaluate(`qa.message('https://evil.invalid','${'A'.repeat(43)}');qa.message('https://app.phantomforce.online','wrong');qa.message('https://app.phantomforce.online','${'A'.repeat(43)}',{})`);
 await pause(30);
 check(calls.length===beforeComplete,'Wrong callback origin/state/source cannot complete OAuth.');
 ambiguousCompletion=true;
 await evaluate(`qa.message('https://app.phantomforce.online','${'A'.repeat(43)}')`);
 await settled();
 const completionRecovery=calls.slice(beforeComplete);
 check(completionRecovery.map(call=>call.path.split('/').at(-1)).join(',')==='complete,project-calendar,complete'&&
   JSON.stringify(completionRecovery[0].body)===JSON.stringify(completionRecovery[2].body),
   'Ambiguous OAuth completion reads saved state and replays only the exact original completion once.');
 check(await evaluate("qa.popup.closed&&!document.querySelector('[data-pc-error]').textContent&&document.querySelector('[data-pc-calendar-form] select option[value=synthetic-owned-calendar]')"),
   'Saved Google connection clears the stale failure and exposes the owned calendar after recovery.');
 await evaluate(`document.querySelector('[name=calendarId]').value='synthetic-owned-calendar';document.querySelector('[data-pc-calendar-form]').requestSubmit()`);await settled();check(dto.state==='ready'&&dto.reservations.length===0,'Selecting calendar does not create booking');
 dto={...calendarFixture('ready'),state:'attention',version:7,
   pending:{attemptId:interruptedAttempt,phase:'exchanging',expiresAt:now+600000,includeTasks:true}};
 const beforeRestart=calls.length;
 await visit(390,true);
 check(calls.slice(beforeRestart).every(call=>call.method==='GET')&&await evaluate(
   "qa.opens===0&&document.querySelector('[data-pc-settings]').open&&!!document.querySelector('[data-pc-restart]')&&!document.querySelector('[data-pc-complete]')&&!document.querySelector('[data-pc-form]')"),
   'The Calendar connection offers an explicit restart for interrupted Tasks consent and opens no popup on read.');
 await evaluate("document.querySelector('[data-pc-restart]').click()");
 await settled();
 const restart=calls.slice(beforeRestart).filter(call=>call.method==='POST');
 assert.deepEqual(restart,[{path:'/api/business-workspaces/project-calendar/start',method:'POST',
   body:{expectedVersion:7,includeTasks:true,replaceAttemptId:interruptedAttempt}}]);
 check(await evaluate("qa.opens===1&&new URL(qa.popup.location.href).origin==='https://accounts.google.com'&&"+
   "new URL(qa.popup.location.href).searchParams.get('state')==="+JSON.stringify(replacementState)),
   'Restart sends the exact abandoned attempt and opens a fresh Google authorization.');
 const beforeRecoveredComplete=calls.length;
 await evaluate("qa.message('https://app.phantomforce.online',"+JSON.stringify(interruptedState)+")");
 await pause(30);
 check(calls.length===beforeRecoveredComplete,'A late callback from the abandoned authorization cannot complete the replacement.');
 await evaluate("qa.message('https://app.phantomforce.online',"+JSON.stringify(replacementState)+")");
 await settled();
 const recovered=calls.slice(beforeRecoveredComplete);
 assert.deepEqual(recovered,[{path:'/api/business-workspaces/project-calendar/complete',method:'POST',
   body:{attemptId:replacementAttempt,state:replacementState,code:'synthetic-code'}}]);
 check(await evaluate("qa.popup.closed&&qa.statuses.at(-1)?.state==='ready'&&qa.statuses.at(-1)?.pending===null&&qa.statuses.at(-1)?.settings.calendarId==='synthetic-owned-calendar'&&!document.querySelector('[data-pc-restart]')"),
   'Replacement completion reports verified ready status and preserves the selected calendar.');
 await visit(390);
 failure='PROJECT_CALENDAR_BUSY';await fillInterval();check(await evaluate(`document.querySelector('[data-pc-error]').textContent.includes('conflicts')&&!document.body.textContent.includes('DO_NOT_SHOW_PRIVATE')&&document.querySelector('[name=start]').value==='2026-12-18T09:00'`),'Actual busy conflict stays unbooked and interval edits survive');await evaluate(`document.querySelector('[data-pc-refresh]').click()`);await settled();outcome='attention';await fillInterval();check(await evaluate(`document.body.textContent.includes('Reservation needs attention')&&!document.body.textContent.includes('Saved verified Google reservation')&&document.querySelector('[data-pc-reconcile]')`),'Uncertain provider outcome requires original receipt check');await capture('reservation-attention-390');await evaluate(`document.querySelector('[data-pc-reconcile]').click()`);await settled();check(await evaluate(`document.body.textContent.includes('Saved verified Google reservation')&&qa.events.at(-1).status==='confirmed'&&!!qa.events.at(-1).start&&!!qa.events.at(-1).end`),'Explicit reconciliation promotes only actual confirmed receipt callback');
 dto=calendarFixture();await visit(390);failure='PROJECT_CALENDAR_UNAVAILABLE';await fillInterval();const original=calls.filter(c=>c.path.endsWith('/reserve')).at(-1).body;check(await evaluate(`document.querySelector('[data-pc-retry]').disabled`),'Unknown request cannot retry until a read checks its outcome');await evaluate(`document.querySelector('[data-pc-refresh]').click()`);await settled();outcome='confirmed';await evaluate(`document.querySelector('[data-pc-retry]').click()`);await settled();check(JSON.stringify(calls.filter(c=>c.path.endsWith('/reserve')).at(-1).body)===JSON.stringify(original),'Explicit retry keeps original source version, interval and nonce exactly');
 dto=calendarFixture();dto.canManage=false;await visit(390);await evaluate(`document.querySelector('[data-pc-settings]').open=true`);check(await evaluate(`!document.querySelector('[data-pc-form]')&&!document.querySelector('[data-pc-connect]')&&!document.querySelector('[data-pc-application]')`),'View-only exposes no calendar or application writes');
 for(const status of[401,403]){dto=calendarFixture('ready',[reservationFixture()]);await visit(390);deny={status,held:status===403};await evaluate(`document.querySelector('[data-pc-refresh]').click()`);await until(`!document.querySelector('[data-project-calendar]')`);check(await evaluate('qa.denials===1'),'Current '+status+' purges calendar before held body parses');if(finish){finish();finish=null;}}
 dto=calendarFixture();await visit(390);await evaluate(`qa.realFetch=window.fetch.bind(window);qa.once=true;window.fetch=(url,init)=>{if(qa.once&&String(url).includes('project-calendar')){qa.once=false;qa.signal=init.signal;return new Promise(resolve=>qa.release=()=>resolve(new Response('<html>denied</html>',{status:403})));}return qa.realFetch(url,init)};document.querySelector('[data-pc-refresh]').click()`);await until(`typeof qa.release==='function'`);await evaluate(`qa.identity='replacement-B';qa.mount()`);await settled();await evaluate(`qa.release()`);await pause(50);check(await evaluate(`qa.signal.aborted&&!!document.querySelector('[data-project-calendar]')&&qa.denials===0`),'Late A denial cannot purge B calendar');
 check(blocked.length===0&&cdp.errors.length===0,'No external requests or execution errors');console.log(JSON.stringify({ok:true,checks,artifacts,syntheticOnly:true,providerRequests:0,calendarEvents:0}));
}catch(error){if(cdp)try{const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});writeFileSync(path.join(artifacts,'failure.png'),Buffer.from(shot.data,'base64'));}catch{}throw error;}finally{cdp?.close();browser?.kill();server.close();}
