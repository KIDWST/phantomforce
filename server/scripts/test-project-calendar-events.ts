import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdtemp,readdir,readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { createProjectCalendarClient,NATIVE_CALENDAR_REDIRECT,ProjectCalendarEventsWindowSchema } from "../src/connectors/project-calendar-client.js";
import { NATIVE_CALENDAR_SCOPES } from "../src/connectors/native-calendar-client.js";
import { createProjectCalendarStore } from "../src/business-workspaces/project-calendar-storage.js";
import { registerProjectCalendarRoutes,PROJECT_CALENDAR_PATH as path } from "../src/business-workspaces/project-calendar-routes.js";
import type { AccessSession } from "../src/access/session.js";

// Actual transport, custody, native Fastify routes and final response fences.
// Only generated synthetic custody and injected provider responses are used.
let checks=0;const check=(value:unknown,label:string)=>{assert(value,label);checks++;},reject=async(work:()=>unknown,code?:string)=>{await assert.rejects(async()=>work(),code?(e:any)=>e.code===code:undefined);checks++;};
const at=Date.parse("2026-12-09T12:00:00Z"),window={from:"2026-12-07T00:00:00-06:00",to:"2026-12-14T00:00:00-06:00"},calendar={id:"selected+owned@example.test",name:"Synthetic selected calendar",timezone:"America/Chicago",accessRole:"owner" as const};
const configuration={clientId:"synthetic.apps.googleusercontent.com",clientSecret:"synthetic-secret",redirectUri:NATIVE_CALENDAR_REDIRECT},response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
const row=(id="event1",patch:Record<string,unknown>={})=>({id,status:"confirmed",summary:"Synthetic private event",start:{dateTime:"2026-12-09T10:00:00-06:00"},end:{dateTime:"2026-12-09T11:00:00-06:00"},location:"Synthetic location",htmlLink:"https://calendar.google.com/calendar/event?eid=synthetic",description:"PRIVATE_DESCRIPTION_NOT_IN_DTO",attendees:[{email:"private-attendee@example.test"}],...patch});
const page=(items:unknown[]=[],patch:Record<string,unknown>={})=>({kind:"calendar#events",accessRole:"owner",timeZone:calendar.timezone,items,...patch});
const guard=async()=>{};
function transport(fetcher:typeof fetch,timeoutMs?:number){return createProjectCalendarClient({fetcher,configuration:()=>configuration,now:()=>at,...(timeoutMs?{timeoutMs}:{})});}
{
 const calls:{url:URL;init:RequestInit}[]=[],client=transport(async(input,init)=>{calls.push({url:new URL(String(input)),init:init!});return response(page([row(),row("all_day",{summary:"",start:{date:"2026-12-10"},end:{date:"2026-12-12"}}),row("cancelled",{status:"cancelled",start:undefined,end:undefined})]));});
 const feed=await client.events("synthetic-access",calendar,window,guard),call=calls[0]!;
 check(calls.length===1&&call.url.origin==="https://www.googleapis.com"&&call.url.pathname==="/calendar/v3/calendars/selected%2Bowned%40example.test/events","Events endpoint pins the exact selected calendar and provider origin.");
 check(call.init.method==="GET"&&!call.init.body&&call.init.credentials==="omit"&&call.init.redirect==="error"&&call.init.cache==="no-store","The provider request is read-only, no-cookie, no-redirect and no-store.");
 check((call.init.headers as any).authorization==="Bearer synthetic-access"&&call.url.searchParams.get("singleEvents")==="true"&&call.url.searchParams.get("orderBy")==="startTime"&&call.url.searchParams.get("showDeleted")==="false","Only the native bearer and fixed single-event query are used.");
 check(call.url.searchParams.get("timeMin")==="2026-12-07T06:00:00.000Z"&&call.url.searchParams.get("timeMax")==="2026-12-14T06:00:00.000Z"&&call.url.searchParams.get("timeZone")===calendar.timezone,"Explicit range canonicalizes to UTC while retaining the selected calendar timezone.");
 check(call.url.searchParams.get("fields")!.includes("attendees(self,responseStatus)")&&!call.url.searchParams.get("fields")!.includes("email")&&!JSON.stringify(feed).includes("PRIVATE_DESCRIPTION")&&!JSON.stringify(feed).includes("private-attendee"),"Read fields include guest eligibility signals without guest addresses; the feed omits descriptions and private objects.");
 check(feed.events.length===2&&feed.events[0]!.start==="2026-12-09T16:00:00.000Z"&&!feed.events[0]!.allDay&&feed.events[1]!.start==="2026-12-10"&&feed.events[1]!.end==="2026-12-12"&&feed.events[1]!.allDay,"Timed dates canonicalize; all-day dates preserve their exclusive end; canceled rows are omitted.");
 check(feed.events[1]!.title==="Untitled event"&&feed.limit===500&&!feed.truncated&&feed.observedAt===new Date(at).toISOString(),"Untitled and empty/complete coverage remain honest.");
}
const editable = (id: string, patch: Record<string, unknown> = {}) => row(id, {
 kind: "calendar#event", eventType: "default", etag: '"google-etag-1"', organizer: { self: true }, attendees: [{ self: true }], ...patch,
});
{
 const exceptions = [
  { locked: true }, { privateCopy: true }, { endTimeUnspecified: true }, { eventType: "birthday" }, { recurringEventId: "series" },
  { recurrence: ["RRULE:FREQ=WEEKLY"] }, { originalStartTime: { date: "2026-12-09" } }, { organizer: { self: false } },
  { attendeesOmitted: true }, { attendees: [{ self: true }, { self: false }] }, { etag: "*" },
  { extendedProperties: { private: { phantomforceProjectCalendar: "private-project-id" } } },
  { extendedProperties: { private: { phantomforceBooking: "private-consultation-id" } } },
 ];
 const feed = await transport(async () => response(page([
  editable("editable"), editable(`pf${"a".repeat(64)}`), ...exceptions.map((patch, i) => editable(`protected${i}`, patch)),
 ]))).events("synthetic-access", calendar, window, guard);
 check(feed.events.filter(row => row.etag).map(row => row.id).join() === "editable", "Only safe organizer-self standalone events expose a strong editing ETag.");
 check(!JSON.stringify(feed).includes("private-project-id") && !JSON.stringify(feed).includes("private-consultation-id"), "Project and consultation markers never reach Calendar feed clients.");
}
{
 let calls=0;const client=transport(async(input)=>{calls++;const token=new URL(String(input)).searchParams.get("pageToken");return response(token?page([row("event2")]):page([row(),row()],{nextPageToken:"synthetic-next"}));});
 const feed=await client.events("synthetic-access",calendar,window,guard);check(calls===2&&feed.events.map(e=>e.id).join(",")==="event1,event2"&&!feed.truncated,"Identical duplicates collapse while bounded pagination retains real order.");
}
{
 let calls=0;const feed=await transport(async()=>{calls++;return response(page([row("event"+calls)],{nextPageToken:"page"+calls}));}).events("synthetic-access",calendar,window,guard);
 check(calls===4&&feed.events.length===4&&feed.truncated,"Four-page cap reports partial coverage and never follows a fifth page.");
}
{
 let calls=0;const feed=await transport(async()=>{calls++;return response(page(Array.from({length:500},(_,i)=>row("event"+i)),{nextPageToken:"not-followed"}));}).events("synthetic-access",calendar,window,guard);
 check(calls===1&&feed.events.length===500&&feed.truncated,"A 500-row response stops the whole feed without following its next token.");
}
{
 const feed=await transport(async()=>response(page([row("safe",{summary:"<img src=x>\n"+"t".repeat(500),location:"\u0000"+"l".repeat(700),htmlLink:"javascript:alert(1)"})]))).events("synthetic-access",calendar,window,guard);
 check(feed.events[0]!.title.length===300&&!feed.events[0]!.title.includes("\n")&&feed.events[0]!.location!.length===500&&!feed.events[0]!.htmlLink,"Bounded inert labels strip controls; executable provider links are omitted.");
 for(const htmlLink of ["https://evil.example/calendar/event","https://calendar.google.com.evil.example/calendar/event","https://user:pass@calendar.google.com/calendar/event","https://calendar.google.com:444/calendar/event","http://calendar.google.com/calendar/event","https://www.google.com/search?q=private"]){const result=await transport(async()=>response(page([row("unsafe",{htmlLink})]))).events("synthetic-access",calendar,window,guard);check(!result.events[0]!.htmlLink,"Only exact HTTPS Google Calendar links are returned.");}
}
for(const [name,body] of [
 ["foreign reader",page([row()],{accessRole:"reader"})],["missing owner evidence",page([row()],{accessRole:undefined})],["wrong timezone",page([row()],{timeZone:"UTC"})],["non-event collection",page([row()],{kind:"calendar#calendarList"})],
 ["missing list",page(undefined as any,{items:undefined})],["reversed interval",page([row("bad",{end:{dateTime:"2026-12-09T08:00:00-06:00"}})])],["offset omitted",page([row("bad",{start:{dateTime:"2026-12-09T10:00:00"}})])],
 ["invalid all-day date",page([row("bad",{start:{date:"2026-02-30"},end:{date:"2026-03-03"}})])],["mixed interval types",page([row("bad",{start:{date:"2026-12-09"}})])],["nontext title",page([row("bad",{summary:{private:true}})])],["nontext location",page([row("bad",{location:4})])],["unknown state",page([row("bad",{status:"private"})])],["missing id",page([row("",{})])],["unsafe token",page([],{nextPageToken:"bad\nnext"})],["too many rows",page(Array.from({length:501},(_,i)=>row("event"+i)))],
 ] as [string,unknown][])await reject(()=>transport(async()=>response(body)).events("synthetic-access",calendar,window,guard));
for(const body of[page([row("outside",{start:{dateTime:"2026-12-15T10:00:00-06:00"},end:{dateTime:"2026-12-15T11:00:00-06:00"}})]),page([row("outside",{start:{date:"2026-12-14"},end:{date:"2026-12-15"}})]),page([row("outside",{start:{date:"2026-12-06"},end:{date:"2026-12-07"}})])])await reject(()=>transport(async()=>response(body)).events("synthetic-access",calendar,window,guard));
{
 const feed=await transport(async()=>response(page([row("overlap",{start:{date:"2026-12-06"},end:{date:"2026-12-08"}})]))).events("synthetic-access",calendar,window,guard);
 check(feed.events[0]!.start==="2026-12-06"&&feed.events[0]!.end==="2026-12-08","A valid multi-day event crossing the requested lower boundary remains visible with its original exclusive end.");
 const partial={from:"2026-12-07T12:00:00-06:00",to:"2026-12-14T12:00:00-06:00"};const upper=await transport(async()=>response(page([row("overlap",{start:{date:"2026-12-14"},end:{date:"2026-12-15"}})]))).events("synthetic-access",calendar,partial,guard);check(upper.events.length===1,"An all-day event overlaps a partial final local day rather than being excluded as a UTC date.");
}
await reject(()=>transport(async()=>response(page([row(),row("event1",{summary:"Changed same event"})]))).events("synthetic-access",calendar,window,guard));
{
 let calls=0;await reject(()=>transport(async()=>{calls++;return response(page([],{nextPageToken:"repeated"}));}).events("synthetic-access",calendar,window,guard));check(calls===2,"Repeated pagination token fails closed rather than cycling.");
}
for(const status of[401,403,429,500])await reject(()=>transport(async()=>response({private:"PROVIDER_ERROR_DETAIL"},status)).events("synthetic-access",calendar,window,guard),status===401||status===403?"PROJECT_CALENDAR_PROVIDER_AUTHORITY":"PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
await reject(()=>transport(async()=>new Response("{" )).events("synthetic-access",calendar,window,guard));
await reject(()=>transport(async()=>new Response(new Uint8Array([0xc3,0x28]))).events("synthetic-access",calendar,window,guard));
for(const field of["redirected","url"]){let canceled=false;await reject(()=>transport(async()=>({ok:true,status:200,[field]:field==="redirected"?true:"https://evil.example/events",body:new ReadableStream({cancel(){canceled=true;}})}) as Response).events("synthetic-access",calendar,window,guard));check(canceled,"Redirect or changed provider URL is rejected and its unread body canceled.");}
{
 let canceled=false;await reject(()=>transport(async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(1048577));},cancel(){canceled=true;}}))).events("synthetic-access",calendar,window,guard));check(canceled,"Oversized provider body is canceled at one MiB.");
}
{
 let aborted=false;const started=performance.now();await reject(()=>transport(async(_url,init)=>{init!.signal!.addEventListener("abort",()=>{aborted=true;});return new Response(new ReadableStream({start(){}}));},40).events("synthetic-access",calendar,window,guard));check(aborted&&performance.now()-started<600,"One deadline aborts a stalled event body without waiting indefinitely.");
}
{
 let calls=0;const started=performance.now();await reject(()=>transport(async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,30));return response(page([row("event"+calls)],{nextPageToken:"page"+calls}));},50).events("synthetic-access",calendar,window,guard));check(calls===2&&performance.now()-started<600,"Pagination shares one deadline rather than resetting it per page.");
}
for(const input of[{from:window.from,to:window.from},{from:window.to,to:window.from},{from:"2026-12-01T00:00:00",to:window.to},{from:"2026-01-01T00:00:00Z",to:"2026-02-13T00:00:00Z"}]){let calls=0;await reject(()=>transport(async()=>{calls++;return response(page());}).events("synthetic-access",calendar,input,guard),"PROJECT_CALENDAR_INPUT");check(calls===0,"Invalid window fails before provider dispatch.");}
check(ProjectCalendarEventsWindowSchema.safeParse({from:"2026-01-01T00:00:00Z",to:"2026-02-12T00:00:00Z"}).success,"The exact42-day window is accepted.");

const base=await mkdtemp(join(tmpdir(),"pf-project-calendar-events-")),root=join(base,"custody"),encryption=async()=>({secret:"synthetic-"+"s".repeat(64),keyId:"synthetic"}),actor={tenantId:"client-chicagoshots" as const,userId:"synthetic-owner",authSessionId:"synthetic-calendar-session"};
let clock=at,role="owner",write=true,standing=true,inventory=true,mode="good",eventReads=0,inventoryReads=0,refreshes=0,providerWrites=0,late="",during:(()=>void)|null=null;
const store=createProjectCalendarStore({root,encryption,now:()=>clock,authorize:()=>true});
await store.transaction(actor,"application",async tx=>{await tx.save({...tx.doc,application:{clientId:configuration.clientId,clientSecret:configuration.clientSecret},settings:{calendarId:calendar.id},connection:{ownerUserId:actor.userId,clientId:configuration.clientId,subject:"synthetic-google-subject",email:"synthetic@example.test",tokens:{accessToken:"synthetic-access",refreshToken:"synthetic-refresh",expiresAt:at+3600000,scopes:[...NATIVE_CALENDAR_SCOPES]},calendars:[calendar],connectedAt:new Date(at).toISOString()}});});
const native:AccessSession={id:"db:"+actor.authSessionId,userId:actor.userId,authSessionId:actor.authSessionId,orgId:actor.tenantId,businessTenantId:actor.tenantId,memberships:[{orgId:actor.tenantId,orgName:"Synthetic",role:"owner"}]};
const manualRows = new Map<string, ReturnType<typeof editable>>();
let staleDuringPatch = false, unreadableCreatedReceipt = false, collideOnCreate = false;
const collection = "/calendar/v3/calendars/selected%2Bowned%40example.test/events";
const fetcher:typeof fetch=async(input,init)=>{const url=new URL(String(input));if(url.origin==="https://oauth2.googleapis.com"){refreshes++;return response({token_type:"Bearer",access_token:"synthetic-refreshed-access",expires_in:3600});}
 const method = init!.method;
 if(url.pathname.endsWith("/calendarList")){assert.equal(method,"GET");inventoryReads++;return response({items:inventory?[{id:calendar.id,summary:calendar.name,timeZone:calendar.timezone,accessRole:"owner"},{id:"unrelated@example.test",summary:"Unrelated owned calendar",timeZone:"UTC",accessRole:"owner"}]:[{id:"unrelated@example.test",summary:"Unrelated owned calendar",timeZone:"UTC",accessRole:"owner"}]});}
 assert(url.pathname === collection || url.pathname.startsWith(collection + "/"));
 if (method === "GET" && url.pathname !== collection) {
  const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
  const event = manualRows.get(id);
  if (during) { const callback = during; during = null; callback(); }
  return event ? response(event) : response({}, 404);
 }
 if (method === "POST" || method === "PATCH") {
  providerWrites++;
  const body = JSON.parse(String(init!.body));
  const id = method === "POST" ? body.id : decodeURIComponent(url.pathname.split("/").at(-1)!);
  assert.equal(url.searchParams.get("sendUpdates"), "none");
  assert(!Object.hasOwn(body, "attendees"));
  if (method === "POST") {
   assert.match(id, /^pfmanual[0-9a-f]{64}$/u);
   assert.match(body.extendedProperties.private.phantomforceManualEvent, /^[0-9a-f]{64}$/u);
   if (manualRows.has(id)) return response({}, 409);
  } else {
   assert.equal(new Headers(init!.headers).get("if-match"), (manualRows.get(id) as any).etag);
   if (staleDuringPatch) return response({ private: "PROVIDER_CONFLICT" }, 412);
  }
  const written = editable(id, {
   ...manualRows.get(id), ...body, kind: "calendar#event", etag: method === "POST" ? '"saved-1"' : '"saved-2"',
   start: body.start.date ? { date: body.start.date } : { dateTime: body.start.dateTime },
   end: body.end.date ? { date: body.end.date } : { dateTime: body.end.dateTime },
   location: body.location ?? undefined,
  });
  manualRows.set(id, written);
  if (method === "POST" && collideOnCreate) return response({}, 409);
  if (method === "POST" && unreadableCreatedReceipt) return response({ private: "PROVIDER_CREATE_ERROR" }, 503);
  return response(written);
 }
 assert.equal(method,"GET");eventReads++;if(during){const callback=during;during=null;callback();}return response(page([row(), ...manualRows.values()],mode==="reader"?{accessRole:"reader"}:{}));};
const app=Fastify({logger:false});
app.addHook("onSend",async request=>{if(request.url!==path+"/events"||!late)return;const change=late;late="";if(change==="role")role="member";if(change==="standing")standing=false;if(change==="write")write=false;if(change==="head")await store.transaction(actor,"settings",async tx=>{await tx.save(tx.doc);});});
registerProjectCalendarRoutes(app,{root,encryption,now:()=>clock,clientFactory:configuration=>createProjectCalendarClient({configuration,fetcher,now:()=>clock}),environmentConfiguration:()=>null,authorizeStanding:async()=>standing,canWrite:async()=>write,loadCurrentSession:async()=>({...cloneNative(),memberships:[{orgId:actor.tenantId,orgName:"Synthetic",role:role as "owner"}]}),authorize:(request,reply)=>{if(request.headers.authorization==="Bearer synthetic-native")return cloneNative();reply.code(401).send({ok:false});return undefined;}});
function cloneNative(){return structuredClone(native);}
const headers={origin:"https://app.phantomforce.online",authorization:"Bearer synthetic-native","content-type":"application/json","x-phantomforce-business":actor.tenantId,"x-phantomforce-session":actor.authSessionId};
const version=async()=>store.transaction(actor,"read",tx=>tx.doc.version),post=async(body:unknown,extra:Record<string,string>={},suffix="")=>app.inject({method:"POST",url:path+"/events"+suffix,headers:{...headers,...extra},payload:body as any});
try{
 let r=await app.inject({method:"POST",url:path+"/events",payload:{expectedVersion:1,...window}});check(r.statusCode===403||r.statusCode===401,"Anonymous event reads fail before provider work.");
 for(const extra of[{origin:"https://evil.example"},{"x-phantomforce-business":"unrelated"},{"sec-fetch-site":"cross-site"}]){r=await post({expectedVersion:1,...window},extra);check(r.statusCode===403&&eventReads===0&&inventoryReads===0,"Origin/business/native-scope violations make no inventory or event request.");}
 for(const body of[{expectedVersion:1,...window,calendarId:"unrelated@example.test"},{expectedVersion:1,from:window.to,to:window.from},{expectedVersion:1,from:window.from,to:"2027-12-01T00:00:00Z"}]){r=await post(body);check(r.statusCode===400&&eventReads===0,"HTTP input cannot choose another calendar or exceed its explicit bounded window.");}
 r=await post({expectedVersion:0,...window});check(r.statusCode===409&&eventReads===0,"Stale native version is refused before provider details are read.");
 const file=join(root,(await readdir(root)).find(name=>name.endsWith(".json"))!),before=await readFile(file,"utf8");r=await post({expectedVersion:1,...window});assert.equal(r.statusCode,200,r.body);
 check(r.json().eventFeed.events[0].id==="event1"&&r.json().eventFeed.calendarId===calendar.id&&r.json().version===1&&r.json().canManage===true&&inventoryReads===1&&eventReads===1,"Actual native HTTP serves the selected owned calendar only after fresh inventory verification.");
 check(r.headers["cache-control"]==="private, no-store"&&r.headers["referrer-policy"]==="no-referrer","Private event HTTP responses retain no-store and no-referrer.");
 check(await readFile(file,"utf8")===before&&!r.body.includes("synthetic-access")&&!r.body.includes("synthetic-secret")&&!r.body.includes("PRIVATE_DESCRIPTION"),"Event details stay request-local; reading does not write a feed, reservation, token or journal change.");
 inventory=false;const count=eventReads;r=await post({expectedVersion:1,...window});check(r.statusCode===409&&eventReads===count,"Fresh inventory removal blocks details with no unrelated-calendar fallback.");inventory=true;
 mode="reader";r=await post({expectedVersion:1,...window});check(r.statusCode===503&&!r.body.includes("Synthetic private event"),"A provider reader-role downgrade cannot expose event details.");mode="good";
 for(const change of["role","standing","write","head"]){late=change;r=await post({expectedVersion:await version(),...window});check([403,409].includes(r.statusCode)&&!r.body.includes("Synthetic private event"),"Late "+change+" change blocks private event response at publication.");role="owner";standing=true;write=true;}
 during=()=>{standing=false;};r=await post({expectedVersion:await version(),...window});check(r.statusCode===403&&!r.body.includes("Synthetic private event"),"Revoked standing grant authority during the provider read fails closed.");standing=true;
 clock=at+3590000;const oldVersion=await version();r=await post({expectedVersion:oldVersion,...window});assert.equal(r.statusCode,200,r.body);check(refreshes===1&&r.json().version===oldVersion+1&&r.json().eventFeed.events.length===1,"Only native token refresh bumps the returned custody version during an event read.");
 const persisted=await store.transaction(actor,"read",tx=>structuredClone(tx.doc));check(!JSON.stringify(persisted).includes("Synthetic private event")&&persisted.reservations.length===0&&persisted.connection!.tokens.accessToken==="synthetic-refreshed-access"&&providerWrites===0,"Refresh custody is saved without event details, reservations, invitations or provider writes.");
 const event = { title: "Synthetic location scout", start: "2026-12-09T10:00:00-06:00", end: "2026-12-09T11:00:00-06:00", allDay: false, location: "Studio" };
 const request = { expectedVersion: await version(), requestId: "10000000-0000-4000-8000-000000000007", event };
 const create = (body: unknown = request, extra: Record<string,string> = {}) => post(body, extra, "/create");
 const update = (body: unknown) => post(body, {}, "/update");
 const originalHead = await readFile(file, "utf8");
 for (const body of [{ ...request, calendarId: "other" }, { ...request, requestId: "no-uuid" },
  { ...request, event: { ...event, end: event.start } }, { ...request, event: { ...event, start: "2026-12-09T10:00:00" } },
  { ...request, event: { ...event, title: "   " } }, { ...request, event: { ...event, allDay: true, start: "2026-02-30", end: "2026-03-08" } }]) {
  r = await create(body);
  check(r.statusCode === 400 && providerWrites === 0, "Invalid standalone create requests fail before the Google mutation.");
 }
 r = await create(request, { origin: "https://evil.example" });check(r.statusCode === 403 && providerWrites === 0, "Standalone create has the same native origin fence.");
 inventory = false;r = await create();check(r.statusCode === 409 && providerWrites === 0, "Ownership removal stops create before Google mutation.");inventory = true;
 during = () => { standing = false; };r = await create();check(r.statusCode === 403 && providerWrites === 0, "Revocation during the initial event lookup stops create before mutation.");standing = true;
 r = await create();assert.equal(r.statusCode, 200, r.body);
 const saved = r.json().event;
 check(saved.title === event.title && saved.location === "Studio" && saved.start === "2026-12-09T16:00:00.000Z" && saved.etag === '"saved-1"' && providerWrites === 1, "Native create returns only the provider-confirmed Calendar event with its fresh revision.");
 check(!r.body.includes("phantomforceManualEvent") && !r.body.includes("synthetic-refreshed-access") && await readFile(file,"utf8") === originalHead, "Standalone create keeps operation markers, tokens and details out of browser DTO extras and does not persist local records.");
 r = await create();check(r.statusCode === 200 && r.json().event.id === saved.id && providerWrites === 1, "Replay returns the marked original event without inserting again.");
 r = await create({ ...request, event: { ...event, title: "A different event" } });check(r.statusCode === 409 && r.json().code === "PROJECT_CALENDAR_EVENT_REQUEST_CONFLICT" && providerWrites === 1, "Changing an idempotent request cannot edit or duplicate its original event.");
 r = await post({expectedVersion:await version(),...window});check(r.statusCode === 200 && r.json().eventFeed.events.some((item: { id: string }) => item.id === saved.id), "A fresh Calendar feed reads back the actual inserted Google event.");
 const change = { expectedVersion: request.expectedVersion, eventId: saved.id, etag: saved.etag,
  event: { ...event, title: "Moved scout", start: "2026-12-10", end: "2026-12-12", allDay: true, location: "" } };
 r = await update({ ...change, etag: "*" });check(r.statusCode === 400 && providerWrites === 1, "Wildcard and unquoted If-Match values are rejected.");
 r = await update({ ...change, etag: '"stale-before-request"' });check(r.statusCode === 409 && r.json().code === "PROJECT_CALENDAR_EVENT_CONFLICT" && providerWrites === 1, "A stale Google revision fails before PATCH.");
 manualRows.set("protected", editable("protected", { extendedProperties: { private: { phantomforceBooking: "source" } } }));
 manualRows.set("invited", editable("invited", { attendees: [{ self: false }] }));
 for (const eventId of ["protected", "invited"]) {
  r = await update({ ...change, eventId, etag: '"google-etag-1"' });
  check(r.statusCode === 409 && r.json().code === "PROJECT_CALENDAR_EVENT_NOT_EDITABLE" && providerWrites === 1, "Source-managed and invited events cannot be edited even by callers attempting to use a known ETag.");
 }
 staleDuringPatch = true;r = await update(change);staleDuringPatch = false;
 check(r.statusCode === 409 && r.json().code === "PROJECT_CALENDAR_EVENT_CONFLICT" && !r.body.includes("PROVIDER_CONFLICT"), "Provider If-Match rejection maps to a safe conflict response.");
 r = await update(change);assert.equal(r.statusCode, 200, r.body);
 check(r.json().event.title === "Moved scout" && r.json().event.etag === '"saved-2"' && r.json().event.allDay && r.json().event.end === "2026-12-12" && !r.json().event.location, "Patch updates the event in place, sets the exclusive all-day interval and clears location.");
 r = await create();check(r.statusCode === 200 && r.json().event.id === saved.id && r.json().event.title === "Moved scout", "Create replay after an outside change still returns the original Google event without overwriting it.");
 unreadableCreatedReceipt = true;
 const ambiguous = { ...request, requestId: "10000000-0000-4000-8000-000000000008" };
 r = await create(ambiguous);check(r.statusCode === 503 && r.json().code === "PROJECT_CALENDAR_EVENT_UNCONFIRMED" && !r.body.includes("PROVIDER_CREATE_ERROR"), "Ambiguous provider writes return safe, actionable status.");
 const writesAfterAmbiguous = providerWrites;r = await create(ambiguous);
 check(r.statusCode === 200 && providerWrites === writesAfterAmbiguous && r.json().event.title === event.title, "The same request recovers a lost save receipt without making a duplicate Google event.");
 unreadableCreatedReceipt = false;collideOnCreate = true;
 r = await create({ ...request, requestId: "10000000-0000-4000-8000-000000000009" });
 check(r.statusCode === 200 && providerWrites === writesAfterAmbiguous + 1 && r.json().event.title === event.title, "A race that returns provider conflict resolves only through an original marker verified by GET.");
 await store.transaction(actor,"settings",async tx=>{await tx.save({...tx.doc,connection:{...tx.doc.connection!,tokens:{...tx.doc.connection!.tokens,scopes:["openid","email","https://www.googleapis.com/auth/calendar.freebusy"]}}});});const beforeNoScope=eventReads+inventoryReads;r=await post({expectedVersion:await version(),...window});check(r.statusCode===503&&eventReads+inventoryReads===beforeNoScope,"A native freebusy-only grant cannot be adopted or expanded into event-detail access.");
 write=false;r=await post({expectedVersion:await version(),...window});check(r.statusCode===403,"The explicit POST read preserves the existing native write-entitlement boundary.");
 console.log(`PASS ${checks} selected-owned Calendar event transport/native HTTP/request-local/final-fence checks; synthetic provider only.`);
}finally{await app.close();}
