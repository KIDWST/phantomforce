import assert from 'node:assert/strict';
import { createMetaProviderConfigurationClient, metaConfigurationView } from '../app/js/meta-provider-setup.js';
let checks=0;const check=(value,label)=>{assert.ok(value,label);checks++;};
const origin='https://app.phantomforce.online',secret='synthetic-secret-only-in-POST';
const configuration=()=>({ok:true,configured:true,configRevision:1,appId:'123456',authModel:'facebook_page_linked',graphVersion:'v27.0',enabled:false,features:{comments:true,analytics:true,liveUpdates:false,secret},secretConfigured:true,webhookVerifyTokenConfigured:true,encryptionReady:true,canEdit:true,repairRequired:false,maintenanceReady:true,privacyRepairRequired:false,oauthRedirectUri:origin+'/app/meta-callback.html',webhookUrl:origin+'/api/native-meta/callbacks/123456/webhook',deauthorizationUrl:origin+'/api/native-meta/callbacks/123456/deauthorization',deletionUrl:origin+'/api/native-meta/callbacks/123456/data-deletion',appSecret:secret});
function fixture(fetcher){const state={tenant:'brand-a',token:'synthetic-token',session:'synthetic-session',identity:'actor-a'},events=new EventTarget(),calls=[];let invalidated=0;const client=createMetaProviderConfigurationClient({getTenant:()=>state.tenant,getToken:()=>state.token,getSessionId:()=>state.session,getIdentity:()=>state.identity,eventTarget:events,onInvalidate:()=>invalidated++,fetcher:async(url,options)=>{calls.push({url,options});return fetcher?fetcher(url,options):new Response(JSON.stringify(configuration()));}});return{state,events,calls,client,invalidated:()=>invalidated};}
const projected=metaConfigurationView(configuration());check(!JSON.stringify(projected).includes(secret),'Only known configuration fields survive the public view parser');
check(Object.values(projected.instagramFeatures).every(value=>value===false),'An older response never silently enables Instagram');
check(projected.instagramOauthRedirectUri===origin+'/app/instagram-callback.html','Instagram uses its own fixed private relay');
const igView=metaConfigurationView({...configuration(),instagramFeatures:{comments:true,media:true,analytics:false,liveUpdates:false,appSecret:secret},instagramOauthRedirectUri:origin+'/app/instagram-callback.html'});
check(igView.instagramFeatures.comments&&igView.instagramFeatures.media&&!igView.instagramFeatures.analytics&&!JSON.stringify(igView).includes(secret),'Only actual declared Instagram booleans survive, independently of Facebook and secrets');
for(const bad of[{instagramFeatures:{comments:true,media:'true',analytics:false,liveUpdates:false}},{instagramFeatures:null},{instagramOauthRedirectUri:'https://attacker.invalid/instagram-callback.html'}]){assert.throws(()=>metaConfigurationView({...configuration(),...bad}));checks++;}
for(const extra of[{appId:123456},{configured:false},{graphVersion:'v99.0'},{oauthRedirectUri:'https://attacker.invalid/callback'},{webhookUrl:'https://attacker.invalid/webhook'},{configRevision:-1}]){assert.throws(()=>metaConfigurationView({...configuration(),...extra}));checks++;}
{
 const f=fixture();const view=await f.client.load();check(view.appId==='123456','Actual streamed JSON config parses');check(f.calls[0].url==='/api/native-meta/configuration'&&f.calls[0].options.cache==='no-store','Only the fixed private operator endpoint is used');
 check(f.calls[0].options.headers.Authorization==='Bearer synthetic-token'&&f.calls[0].options.headers['x-phantomforce-business']==='brand-a'&&f.calls[0].options.headers['x-phantomforce-session']==='synthetic-session','Actor, session and workspace snapshots bind the private request');
 await f.client.save({expectedConfigRevision:1,application:{appSecret:secret}});check(f.calls[1].options.method==='POST'&&JSON.parse(f.calls[1].options.body).application.appSecret===secret&&!f.calls[1].url.includes(secret),'Only an explicit JSON POST carries supplied secrets');f.client.destroy();check(!f.client.active()&&f.invalidated()===1,'Destroy invalidates once');
}
for(const key of['tenant','token','session','identity']){
 let release;const f=fixture(()=>new Promise(done=>{release=done;})),pending=f.client.load();f.state[key]+='-replaced';release(new Response(JSON.stringify(configuration())));await assert.rejects(pending,/changed/);checks++;check(!f.client.active(),'Replacement '+key+' invalidates even when fetch ignores abort');f.client.destroy();
}
{
 let release;const f=fixture(()=>new Promise(done=>{release=done;})),pending=f.client.load();f.events.dispatchEvent(new Event('pf:business-switch-start'));check(f.calls[0].options.signal.aborted&&f.invalidated()===1,'A switch immediately aborts request and private modal lifecycle');release(new Response(JSON.stringify(configuration())));await assert.rejects(pending,/changed/);checks++;f.client.destroy();
}
{
 const f=fixture(()=>new Response(new ReadableStream({pull(controller){f.state.tenant='brand-b';controller.enqueue(new TextEncoder().encode(JSON.stringify(configuration())));controller.close();}})));await assert.rejects(f.client.load(),/changed/);checks++;check(!f.client.active(),'A workspace change during streamed body parsing cannot return a stale view');f.client.destroy();
}
{
 const f=fixture(()=>new Response('X'.repeat(32769)));await assert.rejects(f.client.load(),/too much/);checks++;f.client.destroy();
}
for(const status of[400,401,403,409,503]){
 const f=fixture(()=>new Response(JSON.stringify({ok:false,error:secret}),{status}));await assert.rejects(f.client.load(),error=>!error.message.includes(secret));checks++;f.client.destroy();
}
for(const raw of[secret,'null','[]']){
 const f=fixture(()=>new Response(raw));await assert.rejects(f.client.load(),error=>!error.message.includes(secret)&&/could not be verified/.test(error.message));checks++;f.client.destroy();
}
{
 const original=globalThis.setTimeout;let signal;globalThis.setTimeout=(callback,delay,...args)=>original(callback,delay===20000?1:delay,...args);
 const f=fixture((_url,options)=>{signal=options.signal;return new Promise(()=>{});});
 try{await assert.rejects(f.client.load(),/timed out/);checks++;check(signal.aborted,'Hard deadline settles and aborts even a fetch that ignores cancellation');}finally{f.client.destroy();globalThis.setTimeout=original;}
}
console.log(`PASS Meta provider setup client: ${checks} checks; bounded streamed responses, strict configuration and stale-scope rejection.`);
