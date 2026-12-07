/** Actual Studio transport and file-read callbacks; synthetic scope only. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
const source=readFileSync(new URL('../app/js/chicagoshots-studio.js',import.meta.url),'utf8').replace(/^import [^\r\n]+\r?\n/gm,'').replace(/^export function /gm,'function ');
let checks=0;
const check=(value,label)=>{assert(value,label);checks++;};
function fixture(){
 const requests=[],pending=[],readers=[],listeners=new Map();let identity={tenant:'client-chicagoshots',token:'synthetic-A',sessionId:'session-A',userId:'owner-A'};
 const root=()=>({isConnected:true,innerHTML:'',replaceChildren(){this.innerHTML='';},querySelector(){return null;},querySelectorAll(){return[];}}),A=root(),B=root();
 const context=createContext({AbortController,AbortSignal,URL,console,currentWs:()=>identity.tenant,session:{token:()=>identity.token,get:()=>({...identity,role:'admin'})},invalidateOrgCrmCache(){},FileReader:class{constructor(){readers.push(this);}readAsDataURL(){}},window:{addEventListener:(event,fn)=>listeners.set(event,fn)},fetch:(url,init)=>{requests.push({url,init});return new Promise(resolve=>pending.push(resolve));},A,B});
 const run=script=>runInContext(script,context);run(source);run('beginStudioLease(A);');
 return{run,requests,pending,readers,listeners,A,B,set(value){identity={...identity,...value};}};
}
{
 const f=fixture(),job=f.run('api("/synthetic-read")');
 check(f.requests[0].init.headers['x-phantomforce-business']==='client-chicagoshots'&&f.requests[0].init.headers.Authorization==='Bearer synthetic-A'&&f.requests[0].init.headers['x-phantomforce-session']==='session-A','actual transport pins selected business, original token and session');
 f.pending.shift()({ok:true,status:200,json:async()=>({ok:true,tenant_id:'client-chicagoshots'})});await job;checks++;
}
for(const status of[401,403]){
 const f=fixture();let bodyReads=0,cancels=0;const job=f.run('api("/synthetic-read")');
 f.pending.shift()({ok:false,status,body:{cancel:async()=>{cancels++;}},json:()=>{bodyReads++;return new Promise(()=>{});}});
 await assert.rejects(job);checks++;
 check(bodyReads===0&&cancels===1&&f.A.innerHTML.includes('Studio access changed'),'current '+status+' purges private content before a held denial body');
 check(f.run('studioState.data===null&&studioLease===null'),'denial also drops cached private state and lifetime');
}
{
 const f=fixture(),job=f.run('api("/synthetic-A")');
 f.set({token:'synthetic-B',sessionId:'session-B',userId:'owner-B'});f.run('beginStudioLease(B); studioState={status:"ready",data:{marker:"B"}}; B.innerHTML="CURRENT-B";');
 check(f.requests[0].init.signal.aborted,'replacing the native login aborts old request scope');
 f.pending.shift()({ok:false,status:403,body:{cancel:async()=>{}},json:async()=>({})});await assert.rejects(job);checks++;
 check(f.B.innerHTML==='CURRENT-B'&&f.run('studioState.data.marker')==='B','late A denial cannot purge or repaint replacement B');
}
{
 const f=fixture(),job=f.run('api("/synthetic-A")');let release,entered;const reading=new Promise(resolve=>{entered=resolve;});f.pending.shift()({ok:true,status:200,json:()=>new Promise(resolve=>{release=resolve;entered();})});await reading;
 f.set({tenant:'hot-flash-docs'});f.run('beginStudioLease(B);');f.set({tenant:'client-chicagoshots'});f.run('beginStudioLease(A); studioState={status:"ready",data:{marker:"new-A"}};');
 release({ok:true,tenant_id:'client-chicagoshots',private:'old-A'});await assert.rejects(job);checks++;
 check(f.run('studioState.data.marker')==='new-A','A to B to A cannot recover an obsolete request epoch');
}
{
 const f=fixture(),job=f.run('uploadOne({name:"synthetic.jpg"},"",studioLease)');
 check(f.readers.length===1&&f.requests.length===0,'file read begins before authenticated upload dispatch');
 f.set({sessionId:'session-B',token:'synthetic-B'});f.run('beginStudioLease(B);');f.readers[0].result='data:image/jpeg;base64,c3ludGhldGlj';f.readers[0].onload();await job;
 check(f.requests.length===0,'late file read never uploads original owner file under replacement login');
}
{
 const f=fixture();f.run('studioState={status:"ready",workspace:currentWs(),data:{private:"saved"}};');f.listeners.get('pf:session-change')();
 check(f.run('studioState.data===null&&studioLease===null'),'explicit sign-in lifecycle purges private Studio cache');
}
{
 const f=fixture(),job=f.run('loadStudio(true)');check(f.requests.length===3,'Studio sources load independently in one captured lifetime');
 f.pending.shift()({ok:false,status:503,json:async()=>({ok:false,error:'RAW_BACKEND_DETAIL'})});
 f.pending.shift()({ok:false,status:503,json:async()=>({ok:false})});
 f.pending.shift()({ok:true,status:200,json:async()=>({ok:true,tenant_id:'client-chicagoshots',records:[{ws:'client-chicagoshots',id:'synthetic-shoot',kind:'shoot',title:'Synthetic production survives',status:'scheduled',due:'2099-12-01'}]})});
 await job;
 check(f.run('studioState.status')==='partial'&&f.A.innerHTML.includes('Synthetic production survives'),'a failed Studio aggregate cannot discard successful native production records');
 check(!f.A.innerHTML.includes('RAW_BACKEND_DETAIL')&&f.A.innerHTML.includes('Open deliverables library'),'partial view gives working source actions without raw errors or invented totals');
}
console.log(JSON.stringify({ok:true,suite:'studio-native-scope',checks,syntheticOnly:true,providerCalls:0,uploads:0}));
