/** Actual evidence wrappers, validators and native transport. Synthetic responses only. */
import assert from 'node:assert/strict';
import {renderProjectPricingEvidence} from '../app/js/project-pricing.js';
import {renderProjectCalendarEvidence} from '../app/js/project-calendar.js';
import {calendarFixture,reservationFixture,id,tenant} from './test-project-calendar-client.mjs';
let checks=0;
const check=(value,label)=>{assert(value,label);checks++;};
const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
class Node {
 constructor(){this.html='';this.textContent='';this.hidden=false;this.disabled=false;this.listeners=new Map();this.attributes=new Map();}
 set innerHTML(value){this.html=value;}
 get innerHTML(){return this.html;}
 setAttribute(key,value){this.attributes.set(key,value);}
 addEventListener(event,listener){this.listeners.set(event,listener);}
 click(){if(!this.disabled)this.listeners.get('click')?.();}
}
class Root extends Node {
 constructor(){super();this.nodes=new Map();}
 set innerHTML(value){this.html=value;this.nodes.clear();for(const match of value.matchAll(/\b(data-[a-z-]+)(?=[\s=>])/gu))this.nodes.set(match[1],new Node());}
 get innerHTML(){return this.html;}
 querySelector(selector){return this.nodes.get(selector.replace(/^\[|\]$/gu,''))||null;}
 replaceChildren(){this.html='';this.nodes.clear();}
 text(){return this.html+[...this.nodes.values()].map(node=>node.textContent+node.innerHTML).join('');}
}
const source={submissionId:id,formId:'F'.repeat(43),formVersion:2,formDigest:'a'.repeat(64),sourceDigest:'b'.repeat(64)};
function quote(n='Q',status='quoted'){return{id:n.repeat(43),digest:'c'.repeat(64),status,createdAt:'2026-12-07T17:00:00Z',rateVersion:1,rateDigest:'d'.repeat(64),source:{...source},selection:{packageId:'athlete',coverageMinutes:60,extras:[],locationCount:1,operatorCount:1,customScope:status!=='quoted'},lines:status==='quoted'?[{id:'athlete',label:'Authored athlete package',quantity:1,unitPriceMinor:12500,amountMinor:12500}]:[],totalMinor:status==='quoted'?12500:null,depositMinor:status==='quoted'?3750:null,remainingMinor:status==='quoted'?8750:null,currency:'USD',terms:{version:'v1',text:'Saved proposal terms <not HTML>'},reasons:status==='quoted'?[]:['Custom location scope requires review'],checkoutAvailable:false};}
function quotePage(rows=[quote()],offset=0,total=rows.length){return{ok:true,tenant_id:tenant,canManage:true,version:3,source:{...source},quotes:rows,counts:{totalQuotes:total,returnedQuotes:rows.length,offset,nextOffset:offset+rows.length<total?offset+rows.length:null}};}
const expectedSource={formVersion:2,formDigest:source.formDigest,sourceDigest:source.sourceDigest};
function fixture(render,initial,extra={}){
 const root=new Root(),events=new EventTarget(),calls=[],scope={identity:'synthetic-owner',live:true};let reply=initial,denied=0,invalidated=0;
 const options={submissionId:id,getTenant:()=>tenant,getToken:()=> 'synthetic-token',getSessionId:()=> 'synthetic-session',getIdentity:()=>scope.identity,isActive:()=>scope.live,eventTarget:events,fetcher:async(url,init)=>{calls.push({url,init});return typeof reply==='function'?reply(url,init):Response.json(reply);},onDenied:()=>denied++,onInvalidate:()=>invalidated++,...extra};
 const controller=render(root,options);
 return{root,events,calls,scope,controller,options,reply(value){reply=value;},get denied(){return denied;},get invalidated(){return invalidated;}};
}
{
 const f=fixture(renderProjectPricingEvidence,quotePage(),{expectedSource});await settle();
 check(f.calls.length===1&&f.calls[0].url.endsWith('/submissions/'+id+'/quotes'),'pricing evidence reads only selected-request saved receipts, never draft rates');
 check(f.root.text().includes('$125.00')&&f.root.text().includes('$37.50')&&f.root.text().includes('No payment or deposit has been collected'),'exact receipt cents and non-payment meaning are retained');
 check(f.root.text().includes('&lt;not HTML&gt;')&&!f.root.text().includes('<not HTML>'),'saved proposal text renders safely');
 check(f.root.text().includes('Original request fingerprint matched.')&&!/<form|<input|<select|Approve saved|Save draft|Create proposed quote/u.test(f.root.text()),'manager evidence mode has no editable rate or scope controls');
 check(Object.keys(f.controller).sort().join(',')==='active,destroy,refresh','evidence controller exposes no write action');
 f.reply(quotePage([quote('Q')],0,2));await f.controller.refresh();
 f.reply(quotePage([quote('R','manual_review')],1,2));f.root.querySelector('[data-price-evidence-more]').click();await settle();
 check(f.calls.at(-1).url.endsWith('?offset=1')&&f.root.text().includes('Custom location scope requires review')&&f.root.text().includes('2 of 2'),'saved quote pagination retains independent receipts and manual-review status');
 f.reply(()=>Response.json({ok:false},{status:503}));await f.controller.refresh();
 check(f.root.text().includes('previously loaded evidence')&&f.root.text().includes('$125.00'),'transient read failure preserves prior evidence with a stale notice');
 check(f.calls.every(call=>call.init.method==='GET'&&!call.init.body),'all pricing evidence interactions are GET-only');f.controller.destroy();
}
{
 const page=calendarFixture('ready',[{...reservationFixture(),id:'U'.repeat(43),requestId:'M'.repeat(43),submissionId:'U'.repeat(43)}]);page.counts={totalReservations:2,returnedReservations:1,offset:0,nextOffset:1};
 const f=fixture(renderProjectCalendarEvidence,page,{expectedSource});await settle();
 check(f.root.text().includes('No linked receipt appears in the loaded pages')&&!f.root.text().includes('No saved reservation receipt is recorded'),'one unrelated page cannot claim the selected request has no reservation');
 check(!f.root.text().includes('Original request fingerprint matched.'),'no matching receipt cannot falsely claim source comparison');
 const older=calendarFixture('ready',[reservationFixture()]);older.counts={totalReservations:2,returnedReservations:1,offset:1,nextOffset:null};f.reply(older);f.root.querySelector('[data-pc-evidence-more]').click();await settle();
 check(f.calls.at(-1).url.endsWith('?offset=1')&&f.root.text().includes('Last verified')&&f.root.text().includes('2 of 2'),'calendar evidence pages reach the exact selected saved receipt');
 check(!f.root.text().includes('synthetic@example.invalid')&&!f.root.text().includes('synthetic-owned-calendar'),'connection account and calendar setup are not displayed in evidence mode');
 check(!/<form|<input|<select|Connect Google|Reserve project|Check calendar receipt/u.test(f.root.text()),'even a manager gets no setup, reserve or reconcile action');
 check(f.root.text().includes('does not check Google again')&&f.root.text().includes('noopener noreferrer'),'saved receipt provenance and safe provider link remain visible');
 check(f.calls.every(call=>call.init.method==='GET'&&!call.init.body),'calendar evidence pagination is GET-only');f.controller.destroy();
}
for(const [render,page,rowsSelector,refreshSelector]of[[renderProjectPricingEvidence,()=>quotePage(),'[data-price-evidence-rows]','[data-price-evidence-refresh]'],[renderProjectCalendarEvidence,()=>calendarFixture('ready',[reservationFixture()]),'[data-pc-evidence-rows]','[data-pc-evidence-refresh]']]){
 for(const status of[401,403]){const f=fixture(render,page());await settle();let reads=0,cancels=0;f.reply(()=>({status,body:{cancel(){cancels++;return new Promise(()=>{});},getReader(){reads++;throw Error('denied body read');}}}));await f.controller.refresh();check(f.denied===1&&cancels===1&&reads===0&&!f.root.text()&&!f.controller.active(),`current ${status} clears private evidence before body handling`);}
 {const f=fixture(render,page());await settle();let finish,signal;f.reply((url,init)=>{signal=init.signal;return new Promise(resolve=>finish=resolve);});const pending=f.controller.refresh();await settle();f.scope.identity='replacement';f.scope.live=false;f.events.dispatchEvent(new Event('pf:session-change'));check(signal.aborted&&!f.root.text(),'scope replacement aborts and clears evidence even after parent lifetime turns false');finish(new Response('<html>old denial</html>',{status:403}));await pending;check(f.denied===0&&!f.root.text(),'stale denial never invokes replacement-parent denial or restores private rows');}
 {const f=fixture(render,page(),{expectedSource:{...expectedSource,sourceDigest:'e'.repeat(64)}});await settle();check(!f.root.querySelector(rowsSelector).innerHTML&&f.root.text().includes('unavailable'),'mismatched canonical source fingerprint never becomes rendered evidence');f.controller.destroy();}
 {const raw=page();raw.canManage=false;const f=fixture(render,raw);await settle();check(f.root.querySelector(rowsSelector).innerHTML&&!f.root.text().includes('Original request fingerprint matched.'),'authorized read-only metadata retains actual evidence without pretending comparison');f.controller.destroy();check(!f.root.text(),'destroy drops private evidence');}
 assert.throws(()=>render(new Root(),{submissionId:'invalid'}));checks++;
}
console.log(JSON.stringify({ok:true,suite:'project-evidence',checks,syntheticOnly:true,providerCalls:0,mutations:0}));
