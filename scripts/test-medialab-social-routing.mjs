import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/medialab.js',import.meta.url),'utf8');
const events=new Map(),opened=[],requests=[];let tenant='hot-flash-docs',token='fixture-token',release;
const env=createContext({console,Map,Set,Date,URL,JSON,Math,Promise,Error,Number,String,Array,Object,Boolean,Uint8Array,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,
 currentTenantId:()=>tenant,accessSession:{token:()=>token,get:()=>({sessionId:'fixture-login'})},GENERIC_SOCIAL_CHANGED_EVENT:'pf:social-connection-change',
 freshEditState:()=>({}),freshComposition:()=>({}),window:{addEventListener:(name,fn)=>events.set(name,fn)},document:{hidden:false,addEventListener:(name,fn)=>events.set(name,fn)},
 fetch:async(url,options)=>{requests.push({url,options});return new Promise(resolve=>release=payload=>resolve({ok:true,json:async()=>payload}));},opened});
const run=code=>runInContext(code,env);
run(source.replace(/^import[\s\S]*?from\s+"[^"\r\n]+";\s*/gm,'').replace(/^export\s+/gm,''));
run('mediaSettingsOpts={openWorkspace:route=>opened.push(route)};mediaSettingsMount={isConnected:true};mediaSettingsScope=currentSocialScope();');
for(const id of ['tiktok','x','linkedin','pinterest','facebook','instagram','youtube'])await run(`beginSocialAccountConnection({id:${JSON.stringify(id)}})`);
assert.deepEqual(opened,Array(7).fill('business-social'));assert.equal(requests.length,0,'Media settings connects through the single scoped Social accounts controller without its own popup/token request');
run('ensureSocialOAuthCompletionListener()');
assert.ok(!events.has('message')&&!events.has('storage'),'Untrusted legacy broadcast/storage messages cannot mark an account connected');
events.get('pf:social-connection-change')({detail:{tenant_id:'gridiron-queens',platform:'tiktok'}});assert.equal(requests.length,0);
events.get('pf:social-connection-change')({detail:{tenant_id:tenant,platform:'instagram'}});assert.equal(requests.length,0,'Native provider events remain separate');
events.get('pf:social-connection-change')({detail:{tenant_id:tenant,platform:'tiktok'}});assert.equal(requests.length,1);assert.equal(requests[0].options.headers['x-phantomforce-business'],tenant);assert.equal(requests[0].options.headers.Authorization,'Bearer fixture-token');
tenant='gridiron-queens';release({ok:true,tenant_id:'hot-flash-docs',social_analytics:{connectors:[{id:'tiktok',handle:'PRIVATE_OLD_WORKSPACE',configured:true}]}});await new Promise(resolve=>setImmediate(resolve));assert.equal(run('socialOAuthState.connectors.length'),0,'Delayed prior-workspace status cannot paint a new workspace');
assert.ok(!source.includes('/phantom-ai/ops/social-oauth/start')&&!source.includes('pf.social.oauth.last')&&!source.includes('popup.opener = null'));
assert.match(source,/opts\.openWorkspace\?\.\("business-social"\)/u);
assert.match(source,/const IMAGE_MEDIA_LANE = "chatgpt_bridge"/u);assert.match(source,/const PRIMARY_MEDIA_LANE = "higgsfield"/u);assert.match(source,/mountVideoEditor/u);
console.log(JSON.stringify({ok:true,suite:'medialab-social-routing',checks:15,actualModule:true,noProviderCalls:true}));
