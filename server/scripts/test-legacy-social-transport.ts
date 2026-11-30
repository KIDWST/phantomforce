import assert from "node:assert/strict";
import { requestLegacySocialJson } from "../src/connectors/legacy-social-transport.js";
import { LegacySocialAuthorityError } from "../src/connectors/legacy-social-authority.js";
import { LegacySocialStorageError } from "../src/connectors/legacy-social-storage.js";
let checks=0,calls=0;const endpoint="https://open.tiktokapis.com/v2/user/info/?fields=open_id";
const response=(body:unknown)=>Response.json(body);
const fetcher:typeof fetch=async(input,init)=>{calls++;assert.equal(String(input),endpoint);assert.equal(init?.redirect,"error");assert.equal(init?.cache,"no-store");assert.equal(init?.referrerPolicy,"no-referrer");checks+=4;return response({data:{user:{open_id:"fixture-app-subject"}}});};
assert.equal((await requestLegacySocialJson(fetcher,endpoint)).data.user.open_id,"fixture-app-subject");checks++;
for(const url of ["http://open.tiktokapis.com/v2/user/info/","https://open.tiktokapis.com.evil.invalid/","https://owner:private@open.tiktokapis.com/","https://open.tiktokapis.com:8443/","https://business-api.tiktok.com/open_api/v1.3/business/get/","https://open.tiktokapis.com/#private","not a URL"]) {await assert.rejects(requestLegacySocialJson(fetcher,url),{code:"SOCIAL_UNAVAILABLE"});checks++;}assert.equal(calls,1);checks++;
for(const status of [301,401,403,429,500]) {const result=async()=>new Response("PRIVATE_PROVIDER_DETAIL_AND_TOKEN",{status,headers:{"content-type":"text/html"}});await assert.rejects(requestLegacySocialJson(result,endpoint),error=>{assert.ok(!String(error).includes("PRIVATE_PROVIDER"));return (error as {code?:string}).code==="SOCIAL_PROVIDER_REJECTED";});checks++;}
for(const value of [new Response("{}",{headers:{"content-type":"text/html"}}),new Response("{",{headers:{"content-type":"application/json"}}),new Response("[]",{headers:{"content-type":"application/json"}}),new Response("{}",{headers:{"content-type":"application/json","content-length":"99999999"}}),new Response("{}",{headers:{"content-type":"application/json","content-length":"3"}})]) {await assert.rejects(requestLegacySocialJson(async()=>value,endpoint),{code:"SOCIAL_UNAVAILABLE"});checks++;}
const redirected=response({ok:true});Object.defineProperty(redirected,"redirected",{value:true});await assert.rejects(requestLegacySocialJson(async()=>redirected,endpoint),{code:"SOCIAL_UNAVAILABLE"});checks++;
const foreign=response({ok:true});Object.defineProperty(foreign,"url",{value:"https://open.tiktokapis.com/another"});await assert.rejects(requestLegacySocialJson(async()=>foreign,endpoint),{code:"SOCIAL_UNAVAILABLE"});checks++;
const huge=new Response(new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array(2*1024*1024+1));controller.close();}}),{headers:{"content-type":"application/json"}});await assert.rejects(requestLegacySocialJson(async()=>huge,endpoint),{code:"SOCIAL_UNAVAILABLE"});checks++;
await assert.rejects(requestLegacySocialJson(async()=>new Promise<Response>(()=>undefined),endpoint,{},15),{code:"SOCIAL_TIMEOUT"});checks++;
const stalled=new Response(new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('{"held":'));}}),{headers:{"content-type":"application/json"}});await assert.rejects(requestLegacySocialJson(async()=>stalled,endpoint,{},15),{code:"SOCIAL_TIMEOUT"});checks++;
const controller=new AbortController();controller.abort();const before=calls;await assert.rejects(requestLegacySocialJson(fetcher,endpoint,{signal:controller.signal}),{code:"SOCIAL_TIMEOUT"});checks++;assert.equal(calls,before);checks++;
// Rejected headers/status must dispose the body before a reader is claimed.
for(const kind of ["http-error","redirected","foreign-url","content-type","oversized-length","invalid-length"]) {
  let cancelled=0;
  const body=new ReadableStream<Uint8Array>({start(part){part.enqueue(new TextEncoder().encode('{"private":"PRIVATE_PROVIDER_TOKEN"}'));},cancel(){cancelled++;}});
  const headers:Record<string,string>={"content-type":kind==="content-type"?"text/plain":"application/json"};
  if(kind==="oversized-length")headers["content-length"]="2097153";
  if(kind==="invalid-length")headers["content-length"]="invalid";
  const held=new Response(body,{status:kind==="http-error"?401:200,headers});
  if(kind==="redirected")Object.defineProperty(held,"redirected",{value:true});
  if(kind==="foreign-url")Object.defineProperty(held,"url",{value:"https://open.tiktokapis.com/another-resource"});
  await assert.rejects(requestLegacySocialJson(async()=>held,endpoint),error=>{
    assert.ok(!String(error).includes("PRIVATE_PROVIDER"));return (error as {code?:string}).code===(kind==="http-error"?"SOCIAL_PROVIDER_REJECTED":"SOCIAL_UNAVAILABLE");
  });checks++;
  await Promise.resolve();assert.equal(cancelled,1,"Pre-reader failure cancels the actual held body: "+kind);checks++;
}
// An abnormal fetcher that ignores abort must still have its late body closed.
let finishLate!:(value:Response)=>void,lateCancelled=0;
const ignoredAbort=requestLegacySocialJson(async()=>new Promise<Response>(resolve=>{finishLate=resolve;}),endpoint,{},15);
await assert.rejects(ignoredAbort,{code:"SOCIAL_TIMEOUT"});checks++;
finishLate(new Response(new ReadableStream<Uint8Array>({start(part){part.enqueue(new Uint8Array([123]));},cancel(){lateCancelled++;}}),{headers:{"content-type":"application/json"}}));
for(let i=0;i<20&&!lateCancelled;i++)await new Promise(resolve=>setTimeout(resolve,1));
assert.equal(lateCancelled,1,"A late response after timeout is cancelled even after the caller returned");checks++;
for(const trusted of [new LegacySocialAuthorityError(),new LegacySocialStorageError("SOCIAL_CONFLICT",409)]) {
  await assert.rejects(requestLegacySocialJson(async()=>{throw trusted;},endpoint),error=>error===trusted);checks++;
}
for(const spoofed of [{code:"SOCIAL_AUTHORITY",statusCode:403,message:"PRIVATE_PROVIDER_TOKEN"},Object.assign(new Error("PRIVATE_PROVIDER_TOKEN"),{code:"SOCIAL_CONFLICT",statusCode:409})]) {
  await assert.rejects(requestLegacySocialJson(async()=>{throw spoofed;},endpoint),error=>(error as {code?:string}).code==="SOCIAL_UNAVAILABLE"&&!String(error).includes("PRIVATE_PROVIDER"));checks++;
}
console.log(`PASS legacy social transport: ${checks} fixed-origin/redirect/error/stream/timeout checks; synthetic provider only.`);
