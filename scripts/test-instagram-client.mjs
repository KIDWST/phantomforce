import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInstagramClient, createInstagramPopupFlow, INSTAGRAM_CALLBACK_PROTOCOL } from '../app/js/instagram-client.js';
let checks=0; const check=(v,m)=>{assert.ok(v,m);checks++;}, equal=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;}, rejects=async(p,m)=>{await assert.rejects(p,m);checks++;};
const recordId='R'.repeat(43),attemptId='A'.repeat(43),selectionKey='S'.repeat(43),state='T'.repeat(43),at='2026-11-29T20:00:00.000Z',tenant='chicagoshots';
const coverage={comments:{state:'partial',committedAt:at,windowStart:at,windowEnd:at,media:1,comments:1,replies:0,scanComplete:false,bounded:true,detail:'Bounded comments only.'},media:{state:'not_synced',observedAt:null,windowStart:null,windowEnd:null,media:0,scanComplete:false,bounded:true,detail:'No saved media.'},analytics:{state:'not_synced',observedAt:null,rangeStart:null,rangeEnd:null,detail:'No saved Insights.'},liveUpdates:{state:'not_requested',confirmedAt:null,detail:'Not subscribed.'}};
const row={recordId,version:3,state:'connected',displayName:'Private account',sourceUrl:'https://www.instagram.com/example',appKey:'main',cacheRevision:2,verifiedAt:at,verificationDeadlineAt:at,dataExpiresAt:at,access:{read:true,manage:true,sync:true,triage:true},autoSync:{enabled:false,paused:false,reason:null},shareWithWorkspace:false,features:{comments:true,media:true,analytics:true,liveUpdates:false},coverage,sendReady:false,publishReady:false};
const attempt=(phase='selecting')=>({attemptId,attemptVersion:4,intent:'connect',recordId:null,phase,expiresAt:Date.now()+60000,needsRecovery:false,requiresFreshAuthorization:false,message:'Choose one account.',options:phase==='selecting'?[{selectionKey,displayName:'Account A',commentsAvailable:true,mediaAvailable:true,analyticsAvailable:true,liveUpdatesAvailable:false}]:[]});
const envelope=extra=>({ok:true,tenant_id:tenant,...extra}), index=envelope({canManage:true,readiness:{state:'ready',canConnect:true,message:'Ready.'},apps:[{appKey:'main',label:'Managed app',features:{comments:true,media:true,analytics:true,liveUpdates:false}}],records:[row],pendingAuthorizations:[]});
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
function fixture(handler=async()=>response(index)) {let current=tenant,token='LOGIN',sid='fixture-session-123456789',calls=[],invalidations=0;const events=new EventTarget();const client=createInstagramClient({tenantId:tenant,getTenant:()=>current,getToken:()=>token,getSessionId:()=>sid,eventTarget:events,fetcher:async(url,opts)=>{calls.push({url,opts});return handler(url,opts);},onInvalidate:()=>invalidations++});return{client,calls,events,get invalidations(){return invalidations;},switch:()=>{current='gridiron-queens';events.dispatchEvent(new Event('pf:business-switch-start'));},login:()=>{token='OTHER';}};}
{
 const f=fixture();equal(await f.client.load(),index);const req=f.calls[0];equal(req.opts.headers,{'x-phantomforce-business':tenant,Authorization:'Bearer LOGIN','x-phantomforce-session':'fixture-session-123456789'});equal(req.opts.cache,'no-store');f.client.destroy();
}
for(const patch of [{tenant_id:'hot-flash-docs'},{records:[{...row,publishReady:true}]},{records:[row,row]},{apps:[{appKey:'main',label:'App',features:{comments:'true',media:true,analytics:true,liveUpdates:false}}]},{pendingAuthorizations:[{...attempt(),options:[{...attempt().options[0],selectionKey:'provider-page-id'}]}]}]){const f=fixture(async()=>response({...index,...patch}));await rejects(f.client.load());f.client.destroy();}
{
 let release;const f=fixture(()=>new Promise(resolve=>{release=resolve;}));const pending=f.client.load();await Promise.resolve();f.switch();check(f.calls[0].opts.signal.aborted,'Switch aborts old request');release(response(index));await rejects(pending,e=>e.name==='AbortError');equal(f.invalidations,1);await rejects(f.client.load(),e=>e.name==='AbortError');
}
{
 const f=fixture(async()=>response(index));f.login();await rejects(f.client.load(),e=>e.name==='AbortError');equal(f.calls.length,0,'Changed login cannot send a request');
}
{
 const f=fixture(async()=>response({ok:false,code:'META_CONFLICT',error:'PRIVATE_PROVIDER_SECRET'},409));await rejects(f.client.load(),error=>error.status===409&&!error.message.includes('PRIVATE'));f.client.destroy();
}
{
 const f=fixture(async(url,opts)=>{const body=JSON.parse(opts.body);equal(body,{expectedConnectionVersion:3});return response(envelope({recordId,connectionVersion:4,record:null}));});await f.client.disconnect(row);equal(f.calls[0].url,`/api/business-workspaces/instagram/${recordId}/disconnect`);f.client.destroy();
}
{
 const f=fixture(async()=>response(envelope({recordId,connectionVersion:3,record:null})));await rejects(f.client.disconnect(row));f.client.destroy();
}
{
 const f=fixture(async()=>response(envelope({attempt:attempt(),recordId:null,connectionVersion:0,record:row,pending:true})));await rejects(f.client.complete({attemptId,attemptVersion:4,state,code:'fixture-code'}));f.client.destroy();
}
function popupFixture(extra={}){const listeners=new Set(),calls={complete:[],cancel:[],status:[]};let active=true;const popup={closed:false,location:{replace(value){popup.href=value;}},close(){popup.closed=true;}};
 const windowObject={location:{origin:'https://app.phantomforce.online',hostname:'app.phantomforce.online'},open:()=>popup,addEventListener:(name,fn)=>{if(name==='message')listeners.add(fn);},removeEventListener:(name,fn)=>listeners.delete(fn)};
 const receipt=envelope({attempt:attempt(),recordId:null,connectionVersion:0,record:null,pending:true});
 const client={active:()=>active,start:async()=>envelope({recordId:null,connectionVersion:0,attemptId,attemptVersion:4,state,authorizationUrl:`https://www.facebook.com/v27.0/dialog/oauth?state=${state}`,callbackOrigin:'https://app.phantomforce.online',expiresAt:Date.now()+60000}),complete:async value=>{calls.complete.push(value);return receipt;},cancel:async(...args)=>calls.cancel.push(args),attemptStatus:async(...args)=>{calls.status.push(args);return receipt;},...extra};
 const flow=createInstagramPopupFlow({client,windowObject,wait:async()=>{}});const emit=(patch={})=>{for(const fn of listeners)void fn({source:popup,origin:'https://app.phantomforce.online',data:{protocol:INSTAGRAM_CALLBACK_PROTOCOL,type:'authorization_response',state,code:'actual-synthetic-code'},...patch});};return{flow,client,receipt,calls,popup,listeners,emit,deactivate:()=>{active=false;}};}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
{
 const f=popupFixture(),pending=f.flow.connect({expectedConnectionVersion:0});await tick();for(const value of [{origin:'https://evil.test'},{source:{}},{data:{protocol:'phantomforce.facebook-oauth.v1',type:'authorization_response',state,code:'code'}},{data:{protocol:INSTAGRAM_CALLBACK_PROTOCOL,type:'authorization_response',state:'X'.repeat(43),code:'code'}}])f.emit(value);await tick();equal(f.calls.complete.length,0,'Cross-feature/origin/source/state callback cannot exchange');f.emit();equal(await pending,f.receipt,'Selecting receipt is not mistaken for installed connection');f.emit();equal(f.calls.complete.length,1,'Duplicate code cannot replay');equal(f.calls.complete[0],{attemptId,attemptVersion:4,state,code:'actual-synthetic-code'});check(f.popup.closed&&f.listeners.size===0,'Popup and listener released');
}
{
 const f=popupFixture(),pending=f.flow.connect({expectedConnectionVersion:0});await tick();f.emit({data:{protocol:INSTAGRAM_CALLBACK_PROTOCOL,type:'authorization_response',state,error:'access_denied'}});await rejects(pending);equal(f.calls.cancel,[[attemptId,4]]);equal(f.calls.complete.length,0);
}
{
 let f;f=popupFixture({complete:async value=>{f.calls.complete.push(value);f.popup.closed=true;return envelope({attempt:attempt('installing'),recordId:null,connectionVersion:0,record:null,pending:true});}});const pending=f.flow.connect({expectedConnectionVersion:0});await tick();f.emit();await pending;equal(f.calls.status,[[attemptId,4]],'Accepted exchange polls authenticated saved status');equal(f.calls.cancel.length,0,'Accepted popup closure never cancels/replays');equal(f.calls.complete.length,1);
}
{
 let release;const f=popupFixture({complete:()=>new Promise(resolve=>{release=resolve;})}),pending=f.flow.connect({expectedConnectionVersion:0});await tick();f.emit();await tick();f.deactivate();release(f.receipt);await rejects(pending,e=>e.name==='AbortError');equal(f.listeners.size,0);
}
{
 const f=popupFixture({start:async()=>envelope({recordId:null,connectionVersion:0,attemptId,attemptVersion:4,state,authorizationUrl:`https://www.facebook.com/v25.0/dialog/oauth?state=${state}`,callbackOrigin:'https://app.phantomforce.online',expiresAt:Date.now()+60000})});await rejects(f.flow.connect({expectedConnectionVersion:0}));check(f.popup.closed&&!f.popup.href,'Wrong Graph version never opens');
}
{
 const count={state:'ready',value:0,observedAt:at,expiresAt:'2026-12-20T00:00:00Z',reason:null},media={mediaRef:'M'.repeat(43),version:1,mediaType:'IMAGE',publishedAt:'2026-11-28T12:00:00Z',sourceUrl:'https://www.instagram.com/p/example/',observedAt:at,expiresAt:count.expiresAt,likeCount:count},sync={committedRevision:2,committedAt:at,comments:{pending:false,canContinue:false,paused:false,reason:null,processedMedia:1},media:{pending:true,canContinue:true,paused:false,reason:null,processedMedia:1}};
 const payload=envelope({recordId,connectionVersion:3,cacheRevision:2,media:[media],page:{nextCursor:null,truncated:false},coverage,sync});
 const f=fixture(async()=>response(payload));equal((await f.client.media(row)).media[0].likeCount.value,0,'Measured media zero survives strict DTO');equal(f.calls[0].url,`/api/business-workspaces/instagram/${recordId}/media?expectedConnectionVersion=3&limit=50`);f.client.destroy();
 for(const patch of [{likeCount:{...count,value:null}},{likeCount:{...count,value:-1}},{likeCount:{...count,value:1.5}},{likeCount:{...count,state:'not_synced'}},{mediaRef:'provider-id'},{expiresAt:at},{publishedAt:'2026-02-30T00:00:00Z'}]){const f=fixture(async()=>response({...payload,media:[{...media,...patch}]}));await rejects(f.client.media(row));f.client.destroy();}
 const metric={metricRef:'I'.repeat(43),id:'account_views',label:'Views',unit:'count',period:'day',reportingMode:'total_value',state:'ready',reason:null,rangeStart:'2026-11-22T00:00:00Z',rangeEnd:'2026-11-29T00:00:00Z',observations:[{value:0,periodEndAt:null,observedAt:at,expiresAt:count.expiresAt}]};
 const insight=envelope({recordId,connectionVersion:3,cacheRevision:2,metrics:[metric],coverage});const a=fixture(async()=>response(insight));equal((await a.client.analytics(row)).metrics[0].observations[0].value,0);equal((await a.client.analytics(row)).metrics[0].reportingMode,'total_value','Period day cannot manufacture daily observations');a.client.destroy();
 for(const patch of [{reportingMode:'time_series'},{observations:[{...metric.observations[0],periodEndAt:at}]},{rangeEnd:metric.rangeStart},{metricRef:'provider-metric'},{observations:[...metric.observations,...metric.observations]}]){const f=fixture(async()=>response({...insight,metrics:[{...metric,...patch}]}));await rejects(f.client.analytics(row));f.client.destroy();}
 const op=fixture(async(_url,opts)=>{equal(JSON.parse(opts.body),{expectedConnectionVersion:3,operation:'media'});return response(envelope({recordId,connectionVersion:3,cacheRevision:2,coverage,sync}));});await op.client.sync(row,'media');await rejects(op.client.sync(row,'publishing'));op.client.destroy();
}
{
 let canceled=false;const f=fixture(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(4*1024*1024+1));},cancel(){canceled=true;}})));await rejects(f.client.load());check(canceled,'Over-byte response is canceled without unbounded parsing');f.client.destroy();
}
{
 let f,stage=0;const encoded=new TextEncoder().encode(JSON.stringify(index)),half=Math.floor(encoded.length/2);f=fixture(async()=>new Response(new ReadableStream({pull(controller){if(stage++===0)controller.enqueue(encoded.slice(0,half));else{f.login();controller.enqueue(encoded.slice(half));controller.close();}}})));await rejects(f.client.load(),error=>error.name==='AbortError');equal(f.invalidations,1,'Changed login while reading the body invalidates private in-memory scope');check(f.calls[0].opts.signal.aborted,'Streaming scope change aborts the captured transport');
}
const source=readFileSync(new URL('../app/js/instagram-client.js',import.meta.url),'utf8');check(!/localStorage\.|sessionStorage\.|indexedDB\.|\bconsole\./u.test(source),'No persistence or logs');
console.log(JSON.stringify({ok:true,suite:'instagram-client',checks,syntheticOnly:true}));
