/** Optional-source pricing: real clients and an isolated, hidden synthetic DOM. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProjectPricingClient } from '../app/js/project-pricing.js';
import { pricingFixture, quoteFixture, quoteListFixture, tenant, id } from './test-project-review-client.mjs';

let checks=0;
const check=(condition,label)=>{assert.ok(condition,label);checks++;};
const scope={tenant,session:'synthetic-pricing-session',identity:'synthetic-owner'};
const clientCalls=[];
const options={getTenant:()=>scope.tenant,getToken:()=>'',getSessionId:()=>scope.session,getIdentity:()=>scope.identity,eventTarget:new EventTarget(),fetcher:async(url,init)=>{
  clientCalls.push({url,init});
  if(url.endsWith('/quote'))return Response.json({ok:true,tenant_id:tenant,canManage:true,version:2,quote:quoteFixture()});
  if(url.endsWith('/quotes'))return Response.json(quoteListFixture());
  return Response.json(pricingFixture(url.endsWith('/publish')));
}};
for(const submissionId of [undefined,null]){
  const client=createProjectPricingClient({...options,submissionId});
  check((await client.load()).draft.definition.packages.length===7,'rate proposal loads without a client submission');
  await client.saveDraft(pricingFixture().draft.definition,0);check(clientCalls.at(-1).url.endsWith('/draft')&&JSON.parse(clientCalls.at(-1).init.body).expectedVersion===0,'rate-only save carries reviewed version');
  check((await client.publish('c'.repeat(64),0)).published?.rateVersion===1,'rate-only explicit approval accepts server receipt');
  const before=clientCalls.length;
  await assert.rejects(client.quotes());await assert.rejects(client.quote(quoteFixture().selection,1));
  check(clientCalls.length===before,'missing original source rejects quote/history before HTTP');
  client.destroy();
}
for(const submissionId of ['',true,'not-a-source']){assert.throws(()=>createProjectPricingClient({...options,submissionId}));checks++;}
const sourceClient=createProjectPricingClient({...options,submissionId:id});await sourceClient.quotes();await sourceClient.quote(quoteFixture().selection,1);check(clientCalls.at(-1).url.endsWith('/submissions/'+id+'/quote'),'real original-source request remains exact');sourceClient.destroy();
let resolveHeld,heldSignal;const heldClient=createProjectPricingClient({...options,fetcher:(_url,init)=>{heldSignal=init.signal;return new Promise(resolve=>resolveHeld=resolve);}}),waiting=heldClient.load();scope.session='replacement';resolveHeld(Response.json(pricingFixture()));await assert.rejects(waiting);check(heldSignal.aborted&&!heldClient.active(),'rate-only held response cannot outlive native session');scope.session='synthetic-pricing-session';

const root=fileURLToPath(new URL('../',import.meta.url)),artifacts=path.join(root,'tmp/project-pricing-optional',new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(artifacts,{recursive:true});
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert.ok(chrome,'isolated Chrome binary');
let pricing=pricingFixture(),browser,cdp,origin,heldReply=null;
const requests=[],blocked=[],protocolErrors=[];
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost'),json=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
  if(url.pathname==='/qa'){
    res.writeHead(200,{'content-type':'text/html'});
    res.end(`<!doctype html><meta charset="utf-8"><main id="pricing"></main><script type="module">import{renderProjectPricing}from'/app/js/project-pricing.js';window.qa={session:'synthetic-pricing-session',identity:'synthetic-owner',denials:0};qa.mount=()=>qa.controller=renderProjectPricing(document.querySelector('#pricing'),{getTenant:()=>${JSON.stringify(tenant)},getToken:()=>'',getSessionId:()=>qa.session,getIdentity:()=>qa.identity,onDenied:()=>qa.denials++});qa.mount();</script>`);return;
  }
  if(url.pathname.startsWith('/app/js/')&&url.pathname.endsWith('.js')){
    const file=path.resolve(root,'.'+url.pathname);
    if(file.startsWith(path.resolve(root,'app/js')+path.sep)&&existsSync(file)){res.writeHead(200,{'content-type':'text/javascript'});res.end(readFileSync(file));return;}
  }
  if(url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(!url.pathname.startsWith('/api/'))return json(404,{ok:false});
  const body=req.method==='POST'?JSON.parse(await new Promise(resolve=>{let text='';req.on('data',chunk=>text+=chunk);req.on('end',()=>resolve(text));})):null;
  requests.push({path:url.pathname,method:req.method,body});
  if(heldReply){const run=heldReply;heldReply=null;await run();return json(200,pricing);}
  if(url.pathname==='/api/business-workspaces/project-pricing'&&req.method==='GET')return json(200,pricing);
  if(url.pathname==='/api/business-workspaces/project-pricing/draft'&&req.method==='POST'){assert.equal(body.expectedVersion,pricing.version);pricing.version++;pricing.draft={definition:body.definition,digest:'d'.repeat(64)};return json(200,pricing);}
  if(url.pathname==='/api/business-workspaces/project-pricing/publish'&&req.method==='POST'){assert.equal(body.expectedVersion,pricing.version);assert.equal(body.approved,true);assert.equal(body.draftDigest,pricing.draft.digest);pricing.version++;pricing.published={rateVersion:1,digest:pricing.draft.digest,definition:structuredClone(pricing.draft.definition),approvedAt:new Date().toISOString()};pricing.readiness.quotesAvailable=true;return json(200,pricing);}
  return json(404,{ok:false});
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function connect(url){
  const socket=new WebSocket(url),calls=new Map(),listeners=new Map(),errors=[];let sequence=0;
  const opened=new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));
  socket.addEventListener('message',event=>{const message=JSON.parse(String(event.data));if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);if(message.method)listeners.get(message.method)?.(message.params);const call=calls.get(message.id);if(call){calls.delete(message.id);clearTimeout(call.timer);message.error?call.reject(Error(message.error.message)):call.resolve(message.result);}});
  return{errors,on:(name,fn)=>listeners.set(name,fn),close:()=>socket.close(),async send(method,params={}){await opened;return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(Error('Owned browser fixture timeout')),15000);calls.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}};
}
async function evaluate(expression){const result=await cdp.send('Runtime.evaluate',{expression:`{${expression}}`,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value;}
async function until(expression){for(let i=0;i<150;i++){if(await evaluate(expression))return;await pause(30);}throw Error('Fixture did not settle: '+expression);}
const settled=()=>until(`document.querySelector('[data-project-pricing]')?.getAttribute('aria-busy')==='false'`);
try{
  const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});
  const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await pause(50);assert.ok(existsSync(portFile));
  const debug=`http://127.0.0.1:${readFileSync(portFile,'utf8').split('\n')[0]}`,target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(response=>response.json());cdp=connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  cdp.on('Fetch.requestPaused',event=>{const allowed=event.request.url.startsWith(origin+'/')||event.request.url==='about:blank';if(!allowed)blocked.push(event.request.url);void cdp.send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:event.requestId}:{requestId:event.requestId,errorReason:'BlockedByClient'}).catch(error=>protocolErrors.push(error.message));});
  await cdp.send('Page.navigate',{url:origin+'/qa'});await settled();
  check(requests.length===1&&requests[0].path==='/api/business-workspaces/project-pricing','empty-inbox renderer makes status-only GET');
  check(await evaluate(`document.querySelector('h3').textContent==='Rates & deposit proposal'&&document.querySelector('[data-price-settings]').open&&!!document.querySelector('[data-price-form]')`),'rate-only editor is immediately available without a project');
  check(await evaluate(`document.querySelector('[data-price-quotes]').hidden&&document.querySelector('[data-price-quotes]').textContent===''&&document.querySelector('[data-price-selection]').hidden&&!document.querySelector('[data-price-quote-form]')`),'no empty quote history or project scope is displayed without a source');
  check(await evaluate(`!document.querySelector('[data-price-approve]').checked&&document.querySelector('[data-price-action=publish]').disabled`),'initial rate approval remains explicit');
  await evaluate(`const field=document.querySelector('[name=depositPercent]');field.value='25';field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-price-action=save]').click()`);await settled();
  check(pricing.draft.definition.depositPercent===25&&pricing.published===null,'empty-inbox rates save without becoming approved');
  await evaluate(`document.querySelector('[data-price-approve]').checked=true;document.querySelector('[data-price-approve]').dispatchEvent(new Event('change'));document.querySelector('[data-price-action=publish]').click()`);await settled();
  check(pricing.published?.definition.depositPercent===25&&!pricing.readiness.checkoutAvailable,'rate-only owner approval does not activate payments');
  check(requests.every(row=>!row.path.includes('/submissions/')),'all rate-only DOM interactions avoid source endpoints');
  pricing.canManage=false;await evaluate(`qa.mount()`);await settled();
  check(await evaluate(`!document.querySelector('[data-price-form]')&&!document.querySelector('[data-price-action]')&&document.querySelector('[data-price-status]').textContent.includes('Approved rate version')`),'read-only rate view has no owner mutation controls');
  let release;heldReply=()=>new Promise(resolve=>release=resolve);await evaluate(`document.querySelector('[data-price-refresh]').click()`);for(let i=0;i<100&&!release;i++)await pause(20);assert.ok(release);await evaluate(`qa.session='replacement';qa.controller.destroy()`);release();await pause(40);
  check(await evaluate(`!document.querySelector('[data-project-pricing]')&&!document.body.textContent.includes('Proposed studio rates')`),'held rate-only refresh cannot restore private DOM after session disposal');
  check(blocked.length===0&&protocolErrors.length===0&&cdp.errors.length===0,'owned DOM fixture has no external calls or execution errors');
  console.log(JSON.stringify({ok:true,suite:'project-pricing-optional',checks,syntheticOnly:true,providerCalls:0,payments:0,userBrowser:false}));
}finally{
  cdp?.close();if(browser&&browser.exitCode===null){browser.kill();await new Promise(resolve=>browser.once('exit',resolve));}server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
