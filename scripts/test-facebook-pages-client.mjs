import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFacebookPagesClient, createFacebookPopupFlow, FACEBOOK_CALLBACK_PROTOCOL } from '../app/js/facebook-pages-client.js';
let checks=0; const check=(v,m)=>{assert.ok(v,m);checks++;}, equal=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;}, rejects=async(p,m)=>{await assert.rejects(p,m);checks++;};
const recordId='R'.repeat(43),attemptId='A'.repeat(43),selectionKey='S'.repeat(43),state='T'.repeat(43),at='2026-11-29T20:00:00.000Z',tenant='chicagoshots';
const coverage={comments:{state:'partial',committedAt:at,windowStart:at,windowEnd:at,posts:1,comments:1,replies:0,bounded:true,detail:'Cached comments only.'},reviews:{state:'events_not_subscribed',historicalBackfill:false,eventsSince:null,detail:'No historical reviews.'},analytics:{state:'not_synced',committedAt:null,detail:'No saved metric.'},liveUpdates:{state:'not_requested',confirmedAt:null,detail:'Not subscribed.'}};
const row={recordId,version:3,state:'connected',displayName:'Private Page',sourceUrl:'https://www.facebook.com/example',appKey:'main',cacheRevision:2,verifiedAt:at,verificationDeadlineAt:at,dataExpiresAt:at,access:{read:true,manage:true,sync:true,triage:true},autoSync:{enabled:false,paused:false,reason:null},shareWithWorkspace:false,features:{comments:true,analytics:true,liveUpdates:false},coverage,sendReady:false,publishReady:false};
const attempt=(phase='selecting')=>({attemptId,attemptVersion:4,intent:'connect',recordId:null,phase,expiresAt:Date.now()+60000,needsRecovery:false,requiresFreshAuthorization:false,message:'Choose one Page.',options:phase==='selecting'?[{selectionKey,displayName:'Page A',commentsAvailable:true,analyticsAvailable:true,liveUpdatesAvailable:false,reviews:'unavailable'}]:[]});
const envelope=extra=>({ok:true,tenant_id:tenant,...extra}), index=envelope({canManage:true,readiness:{state:'ready',canConnect:true,message:'Ready.'},apps:[{appKey:'main',label:'Managed app',features:{comments:true,analytics:true,liveUpdates:false}}],records:[row],pendingAuthorizations:[]});
const response=(data,status=200)=>({ok:status<400,status,json:async()=>structuredClone(data)});
function fixture(handler=async()=>response(index)) {let current=tenant,token='LOGIN',sid='fixture-session-123456789',calls=[],invalidations=0;const events=new EventTarget();const client=createFacebookPagesClient({tenantId:tenant,getTenant:()=>current,getToken:()=>token,getSessionId:()=>sid,eventTarget:events,fetcher:async(url,opts)=>{calls.push({url,opts});return handler(url,opts);},onInvalidate:()=>invalidations++});return{client,calls,events,get invalidations(){return invalidations;},switch:()=>{current='gridiron-queens';events.dispatchEvent(new Event('pf:business-switch-start'));},login:()=>{token='OTHER';}};}
{
 const f=fixture();equal(await f.client.load(),index);const req=f.calls[0];equal(req.opts.headers,{'x-phantomforce-business':tenant,Authorization:'Bearer LOGIN','x-phantomforce-session':'fixture-session-123456789'});equal(req.opts.cache,'no-store');f.client.destroy();
}
for(const patch of [{tenant_id:'hot-flash-docs'},{records:[{...row,publishReady:true}]},{records:[row,row]},{apps:[{appKey:'main',label:'App',features:{comments:'true',analytics:true,liveUpdates:false}}]},{pendingAuthorizations:[{...attempt(),options:[{...attempt().options[0],selectionKey:'provider-page-id'}]}]}]){const f=fixture(async()=>response({...index,...patch}));await rejects(f.client.load());f.client.destroy();}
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
 const f=fixture(async(url,opts)=>{const body=JSON.parse(opts.body);equal(body,{expectedConnectionVersion:3});return response(envelope({recordId,connectionVersion:4,record:null}));});await f.client.disconnect(row);equal(f.calls[0].url,`/api/business-workspaces/facebook-pages/${recordId}/disconnect`);f.client.destroy();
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
 const flow=createFacebookPopupFlow({client,windowObject,wait:async()=>{}});const emit=(patch={})=>{for(const fn of listeners)void fn({source:popup,origin:'https://app.phantomforce.online',data:{protocol:FACEBOOK_CALLBACK_PROTOCOL,type:'authorization_response',state,code:'actual-synthetic-code'},...patch});};return{flow,client,receipt,calls,popup,listeners,emit,deactivate:()=>{active=false;}};}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
{
 const f=popupFixture(),pending=f.flow.connect({expectedConnectionVersion:0});await tick();for(const value of [{origin:'https://evil.test'},{source:{}},{data:{protocol:'phantomforce.gmail-oauth.v1',type:'authorization_response',state,code:'code'}},{data:{protocol:FACEBOOK_CALLBACK_PROTOCOL,type:'authorization_response',state:'X'.repeat(43),code:'code'}}])f.emit(value);await tick();equal(f.calls.complete.length,0,'Cross-feature/origin/source/state callback cannot exchange');f.emit();equal(await pending,f.receipt,'Selecting receipt is not mistaken for installed connection');f.emit();equal(f.calls.complete.length,1,'Duplicate code cannot replay');equal(f.calls.complete[0],{attemptId,attemptVersion:4,state,code:'actual-synthetic-code'});check(f.popup.closed&&f.listeners.size===0,'Popup and listener released');
}
{
 const f=popupFixture(),pending=f.flow.connect({expectedConnectionVersion:0});await tick();f.emit({data:{protocol:FACEBOOK_CALLBACK_PROTOCOL,type:'authorization_response',state,error:'access_denied'}});await rejects(pending);equal(f.calls.cancel,[[attemptId,4]]);equal(f.calls.complete.length,0);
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
const source=readFileSync(new URL('../app/js/facebook-pages-client.js',import.meta.url),'utf8');check(!/localStorage\.|sessionStorage\.|indexedDB\.|\bconsole\./u.test(source),'No persistence or logs');
console.log(JSON.stringify({ok:true,suite:'facebook-pages-client',checks,syntheticOnly:true}));
