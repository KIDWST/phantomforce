/** Project-specific Calendar events. OAuth/free-busy reuse the dedicated Calendar transport only. */
import { createNativeCalendarClient, configuredNativeCalendarClient, NATIVE_CALENDAR_REDIRECT, type NativeCalendarClientConfiguration } from "./native-calendar-client.js";
import { calendarFail as fail, ProjectCalendarError, type ProjectCalendarReservation } from "../business-workspaces/project-calendar-schema.js";
export type ProjectCalendarClient=ReturnType<typeof createProjectCalendarClient>;
export function createProjectCalendarClient(options:{fetcher?:typeof fetch;now?:()=>number;timeoutMs?:number;configuration?:()=>NativeCalendarClientConfiguration|null}={}){
 const fetcher=options.fetcher||fetch,now=options.now||Date.now,timeout=options.timeoutMs??8000,native=createNativeCalendarClient({...options,fetcher,now});
 const map=(error:unknown):never=>{if(error instanceof ProjectCalendarError)throw error;const code=String((error as {code?:unknown})?.code||""),status=(error as {statusCode?:number})?.statusCode;
  if(code.startsWith("PROJECT_BOOKING_"))fail(status===403?"PROJECT_CALENDAR_AUTHORITY":status===409?"PROJECT_CALENDAR_CONFLICT":"PROJECT_CALENDAR_SOURCE_UNAVAILABLE",status===403?403:status===409?409:503);
  fail(code==="BOOKING_SETUP_REQUIRED"?"PROJECT_CALENDAR_SETUP_REQUIRED":code==="BOOKING_PROVIDER_AUTHORITY"?"PROJECT_CALENDAR_PROVIDER_AUTHORITY":"PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");};
 async function relay<T>(work:()=>Promise<T>){try{return await work();}catch(e){return map(e);}}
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
  create:(token:string,row:ProjectCalendarReservation,guard:()=>Promise<void>)=>request(row,token,guard,true),
  lookup:async(token:string,row:ProjectCalendarReservation,guard:()=>Promise<void>)=>{const result=await request(row,token,guard,false);if(result&&"created"in result)fail();return result;}
 };
}
export {configuredNativeCalendarClient,NATIVE_CALENDAR_REDIRECT};
export type {NativeCalendarClientConfiguration};
