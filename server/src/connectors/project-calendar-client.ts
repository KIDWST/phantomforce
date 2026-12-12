/** Project-specific Calendar events. OAuth/free-busy reuse the dedicated Calendar transport only. */
import { createNativeCalendarClient, configuredNativeCalendarClient, NATIVE_CALENDAR_REDIRECT, type NativeCalendarClientConfiguration } from "./native-calendar-client.js";
import { calendarFail as fail, ProjectCalendarError, type ProjectCalendarReservation } from "../business-workspaces/project-calendar-schema.js";
import { z } from "zod";
const eventInstant=z.string().datetime({offset:true});
export const ProjectCalendarEventsWindowSchema=z.object({from:eventInstant,to:eventInstant}).strict().superRefine((value,ctx)=>{const from=Date.parse(value.from),to=Date.parse(value.to);if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>42*86400000)ctx.addIssue({code:"custom",message:"Choose a positive calendar window of at most 42 days."});});
export type ProjectCalendarEvent={id:string;title:string;start:string;end:string;allDay:boolean;location?:string;htmlLink?:string};
export type ProjectCalendarEventFeed={calendarId:string;calendarName:string;timezone:string;from:string;to:string;observedAt:string;events:ProjectCalendarEvent[];truncated:boolean;limit:500};
type OwnedCalendar={id:string;name:string;timezone:string;accessRole:"owner"};
export type ProjectCalendarClient=ReturnType<typeof createProjectCalendarClient>;
export function createProjectCalendarClient(options:{fetcher?:typeof fetch;now?:()=>number;timeoutMs?:number;configuration?:()=>NativeCalendarClientConfiguration|null}={}){
 const fetcher=options.fetcher||fetch,now=options.now||Date.now,timeout=options.timeoutMs??8000,native=createNativeCalendarClient({...options,fetcher,now});
 const map=(error:unknown):never=>{if(error instanceof ProjectCalendarError)throw error;const code=String((error as {code?:unknown})?.code||""),status=(error as {statusCode?:number})?.statusCode;
  if(code.startsWith("PROJECT_BOOKING_"))fail(status===403?"PROJECT_CALENDAR_AUTHORITY":status===409?"PROJECT_CALENDAR_CONFLICT":"PROJECT_CALENDAR_SOURCE_UNAVAILABLE",status===403?403:status===409?409:503);
  fail(code==="BOOKING_SETUP_REQUIRED"?"PROJECT_CALENDAR_SETUP_REQUIRED":code==="BOOKING_PROVIDER_AUTHORITY"?"PROJECT_CALENDAR_PROVIDER_AUTHORITY":"PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");};
 async function relay<T>(work:()=>Promise<T>){try{return await work();}catch(e){return map(e);}}
 const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
 const line=(value:unknown,maximum:number,fallback="")=>{if(value===undefined)return fallback;if(typeof value!=="string")fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");return value.replace(/[\u0000-\u001f\u007f]/gu," ").trim().slice(0,maximum)||fallback;};
 const day=(value:unknown)=>{if(typeof value!=="string"||!/^\d{4}-\d\d-\d\d$/u.test(value)||!Number.isFinite(Date.parse(value+"T00:00:00Z"))||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");return value;};
 function event(raw:unknown):ProjectCalendarEvent|null{
  if(!object(raw)||typeof raw.id!=="string"||!raw.id||raw.id.length>1024||!/^[A-Za-z0-9_-]+$/u.test(raw.id)||!["confirmed","tentative","cancelled"].includes(String(raw.status)))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  if(raw.status==="cancelled")return null;
  if(!object(raw.start)||!object(raw.end))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  const allDay=raw.start.date!==undefined||raw.end.date!==undefined;let start:string,end:string;
  if(allDay){if(raw.start.dateTime!==undefined||raw.end.dateTime!==undefined)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");start=day(raw.start.date);end=day(raw.end.date);}
  else{const a=eventInstant.safeParse(raw.start.dateTime),b=eventInstant.safeParse(raw.end.dateTime);if(!a.success||!b.success)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");start=new Date(a.data).toISOString();end=new Date(b.data).toISOString();}
  if(Date.parse(end)<=Date.parse(start))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  let htmlLink:string|undefined;if(raw.htmlLink!==undefined&&typeof raw.htmlLink!=="string")fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  if(typeof raw.htmlLink==="string"&&raw.htmlLink.length<=2048)try{const u=new URL(raw.htmlLink);if(u.protocol==="https:"&&["calendar.google.com","www.google.com"].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&u.pathname.startsWith("/calendar/"))htmlLink=u.href;}catch{}
  const location=line(raw.location,500);return{id:raw.id,title:line(raw.summary,300,"Untitled event"),start,end,allDay,...(location?{location}:{}),...(htmlLink?{htmlLink}:{})};
 }
 async function events(token:string,calendar:OwnedCalendar,window:{from:string;to:string},guard:()=>Promise<void>,budgetMs=10000):Promise<ProjectCalendarEventFeed>{
  const input=ProjectCalendarEventsWindowSchema.safeParse(window);if(!input.success)fail("PROJECT_CALENDAR_INPUT",400);
  if(calendar.accessRole!=="owner"||!calendar.id||!calendar.name||!calendar.timezone)fail("PROJECT_CALENDAR_CONNECTION_REQUIRED",409);
  try{new Intl.DateTimeFormat("en",{timeZone:calendar.timezone});}catch{fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");}
  if(!Number.isFinite(budgetMs)||budgetMs<=0)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  const from=new Date(input.data.from).toISOString(),to=new Date(input.data.to).toISOString(),controller=new AbortController(),deadline=performance.now()+Math.min(10000,options.timeoutMs??10000,budgetMs);let timer:ReturnType<typeof setTimeout>|undefined;
  const local=(instant:string)=>Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:calendar.timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(instant)).map(part=>[part.type,part.value]));
  const lower=local(from),upper=local(to),lowerDay=`${lower.year}-${lower.month}-${lower.day}`,upperDay=`${upper.year}-${upper.month}-${upper.day}`,upperMidnight=upper.hour==="00"&&upper.minute==="00"&&upper.second==="00"&&new Date(to).getUTCMilliseconds()===0;
  const current=async()=>{if(controller.signal.aborted||performance.now()>=deadline)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");await guard();if(controller.signal.aborted||performance.now()>=deadline)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");};
  const work=(async()=>{const retained=new Map<string,ProjectCalendarEvent>(),tokens=new Set<string>();let pageToken="",scanned=0,truncated=false;
   for(let page=0;page<4;page++){
    await current();const maximum=500-scanned,url=new URL("https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(calendar.id)+"/events");
    url.search=new URLSearchParams({timeMin:from,timeMax:to,singleEvents:"true",orderBy:"startTime",showDeleted:"false",maxResults:String(maximum),timeZone:calendar.timezone,fields:"kind,accessRole,timeZone,nextPageToken,items(id,status,summary,start,end,location,htmlLink)",...(pageToken?{pageToken}:{})}).toString();
    const response=await fetcher(url.href,{method:"GET",redirect:"error",credentials:"omit",cache:"no-store",signal:controller.signal,headers:{authorization:"Bearer "+token,accept:"application/json"}});
    if(response.redirected||response.url&&response.url!==url.href){void response.body?.cancel().catch(()=>{});fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");}
    if(!response.ok){void response.body?.cancel().catch(()=>{});fail(response.status===401||response.status===403?"PROJECT_CALENDAR_PROVIDER_AUTHORITY":"PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");}
    const reader=response.body?.getReader();if(!reader)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");const chunks:Uint8Array[]=[];let bytes=0;
    try{for(;;){const part=await reader.read();await current();if(part.done)break;bytes+=part.value.byteLength;if(bytes>1048576)fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");chunks.push(part.value);}}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
    let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");}
    if(!object(body)||body.kind!=="calendar#events"||body.accessRole!=="owner"||body.timeZone!==calendar.timezone||!Array.isArray(body.items)||body.items.length>maximum)fail("PROJECT_CALENDAR_PROVIDER_AUTHORITY");
    for(const raw of body.items){const row=event(raw);scanned++;if(!row)continue;
     if(row.allDay?row.end<=lowerDay||row.start>upperDay||upperMidnight&&row.start===upperDay:Date.parse(row.end)<=Date.parse(from)||Date.parse(row.start)>=Date.parse(to))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
     const prior=retained.get(row.id);if(prior&&JSON.stringify(prior)!==JSON.stringify(row))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");retained.set(row.id,row);}
    const next=body.nextPageToken;if(next!==undefined&&(typeof next!=="string"||!next||next.length>4096||/[\u0000-\u0020\u007f]/u.test(next)))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
    if(!next)break;if(tokens.has(next))fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");tokens.add(next);if(scanned===500||page===3){truncated=true;break;}pageToken=next;
   }
   await current();return{calendarId:calendar.id,calendarName:calendar.name,timezone:calendar.timezone,from,to,observedAt:new Date(now()).toISOString(),events:[...retained.values()],truncated,limit:500 as const};
  })();
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new ProjectCalendarError("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE"));},Math.max(1,deadline-performance.now()));})]);}catch(error){controller.abort();return map(error);}finally{clearTimeout(timer);}
 }
 function verified(body:any,row:ProjectCalendarReservation){
  if(!body||body.id!==row.providerEventId||body.status!=="confirmed"||Date.parse(String(body.start?.dateTime))!==Date.parse(row.start)||Date.parse(String(body.end?.dateTime))!==Date.parse(row.end)||body.transparency==="transparent"
   ||body.extendedProperties?.private?.phantomforceProjectCalendar!==row.id||body.extendedProperties.private.sourceDigest!==row.source.contentHash||body.extendedProperties.private.reservationDigest!==row.eventDigest)fail("PROJECT_CALENDAR_RECEIPT_MISMATCH");
  let htmlLink:string|null=null;try{const u=new URL(String(body.htmlLink));if(u.href.length<=2048&&u.protocol==="https:"&&["calendar.google.com","www.google.com"].includes(u.hostname)&&u.pathname.startsWith("/calendar/")&&!u.username&&!u.password)htmlLink=u.href;}catch{}
  return {providerEventId:row.providerEventId,verifiedAt:new Date(now()).toISOString(),htmlLink};
 }
 async function request(row:ProjectCalendarReservation,token:string,guard:()=>Promise<void>,create:boolean){
  const url="https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(row.calendarId)+"/events"+(create?"?sendUpdates=none":"/"+row.providerEventId),controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const work=(async()=>{await guard();if(controller.signal.aborted)fail();
   const event={id:row.providerEventId,summary:row.title,description:["ChicagoShots project reservation",row.contactName?"Contact: "+row.contactName:"",row.contactEmail?"Email: "+row.contactEmail:""].filter(Boolean).join("\n"),start:{dateTime:row.start,timeZone:row.timezone},end:{dateTime:row.end,timeZone:row.timezone},visibility:"private",transparency:"opaque",reminders:{useDefault:false},extendedProperties:{private:{phantomforceProjectCalendar:row.id,sourceDigest:row.source.contentHash,reservationDigest:row.eventDigest}}};
   const response=await fetcher(url,{method:create?"POST":"GET",redirect:"error",credentials:"omit",cache:"no-store",signal:controller.signal,headers:{authorization:"Bearer "+token,accept:"application/json",...(create?{"content-type":"application/json"}:{})},...(create?{body:JSON.stringify(event)}:{})});
   if(response.redirected||response.url&&response.url!==url){void response.body?.cancel().catch(()=>{});fail();}
   const reader=response.body?.getReader();if(!reader)fail();let bytes=0;const chunks:Uint8Array[]=[];
   try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>1048576||controller.signal.aborted)fail();chunks.push(part.value);}}finally{void reader.cancel().catch(()=>{});}
   await guard();if(controller.signal.aborted)fail();
   if(!create&&response.status===404)return null;
   if(create&&response.status===409)return {created:false};
   if(!response.ok)fail(response.status===401||response.status===403?"PROJECT_CALENDAR_PROVIDER_AUTHORITY":"PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
   let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail();}
   return create?{created:true}:verified(body,row);
  })();try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new ProjectCalendarError("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE"));},timeout);})]);}finally{clearTimeout(timer);}
 }
 return {
  setup:native.setup,configuration:()=>{try{return native.configuration();}catch(e){return map(e);}},authorizationUrl:(input:Parameters<typeof native.authorizationUrl>[0])=>{try{return native.authorizationUrl(input);}catch(e){return map(e);}},
  exchange:(...args:Parameters<typeof native.exchange>)=>relay(()=>native.exchange(...args)),refresh:(...args:Parameters<typeof native.refresh>)=>relay(()=>native.refresh(...args)),calendars:(...args:Parameters<typeof native.calendars>)=>relay(()=>native.calendars(...args)),busy:(...args:Parameters<typeof native.busy>)=>relay(()=>native.busy(...args)),
  events,
  dueTasks:(...args:Parameters<typeof native.dueTasks>)=>relay(()=>native.dueTasks(...args)),
  create:(token:string,row:ProjectCalendarReservation,guard:()=>Promise<void>)=>request(row,token,guard,true),
  lookup:async(token:string,row:ProjectCalendarReservation,guard:()=>Promise<void>)=>{const result=await request(row,token,guard,false);if(result&&"created"in result)fail();return result;}
 };
}
export {configuredNativeCalendarClient,NATIVE_CALENDAR_REDIRECT};
export type {NativeCalendarClientConfiguration};
