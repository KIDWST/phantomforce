/* Real org client pipeline; synthetic fetches, no remote publish/build. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/orgs.js',import.meta.url),'utf8').replace(/^import [^\r\n]+\r?\n/gm,'').replace(/^export /gm,'');
let checks=0;
function fixture(){
 let token='synthetic-A';const ctx={session:{database:true,orgId:'synthetic-org',sessionId:'A',userId:'owner-A',orgRole:'owner',role:'admin'}},pending=[],requests=[];
 const vm=createContext({ctx,session:{token:()=>token},JSON,encodeURIComponent,fetch:(url,init)=>{requests.push({url,init});return new Promise(resolve=>pending.push(resolve));}});
 const run=code=>runInContext(code,vm);run(source);
 return{ctx,pending,requests,run,setToken:next=>{token=next;},respond(json){pending.shift()({ok:true,status:200,json:async()=>json});}};
}
const build={validated:true,site:{id:'actual-synthetic-site'},build:{id:'actual-synthetic-build',version:1}};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const check=(condition,label)=>{assert(condition,label);checks++;};
{
 const f=fixture(),job=f.run('requestServerPublish({title:"Authored synthetic site",sections:["Hero"]})');
 check(f.requests[0].init.headers['x-phantomforce-business']==='synthetic-org'&&f.requests[0].init.headers['x-phantomforce-session']==='A','build captures native tenant/session');
 f.respond(build);await settle();check(f.requests.length===2&&f.requests[1].url.includes('/actual-synthetic-site/publish-request'),'same-scope build reaches only its acknowledged native site');
 f.respond({run:{id:'synthetic-run',status:'awaiting_approval'}});const result=await job;
 check(result.ok&&result.run.status==='awaiting_approval','returned run remains approval state rather than invented live publication');
}
for(const change of['identity','token','role','lease']){
 const f=fixture();f.run('globalThis.live=true');const job=f.run('requestServerPublish({title:"Authored site"},{isCurrent:()=>live})');
 if(change==='identity')f.ctx.session={...f.ctx.session,sessionId:'B',userId:'owner-B'};
 if(change==='token')f.setToken('synthetic-B');
 if(change==='role')f.ctx.session.orgRole='member';
 if(change==='lease')f.run('live=false');
 f.respond(build);const result=await job;
 check(!result.ok&&f.requests.length===1,'late build cannot trigger a second write after '+change+' change');
}
{
 const f=fixture(),job=f.run('requestServerPublish({title:"Authored site"})');f.respond(build);await settle();f.setToken('synthetic-B');f.respond({run:{id:'synthetic-run'}});
 check(!(await job).ok,'late publish ACK cannot be applied to a replacement login');
}
console.log(JSON.stringify({ok:true,suite:'site-publish-scope',checks,syntheticOnly:true,remotePublishes:0}));
