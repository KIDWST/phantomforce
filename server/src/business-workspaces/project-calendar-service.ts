/** Native Calendar custody and full-project reservation state machine. No public/provider automation. */
import { createHash, randomBytes } from "node:crypto";
import { GOOGLE_TASKS_READ_SCOPE, googleTaskWindow, type ProjectCalendarDueTaskFeed } from "../connectors/google-due-tasks.js";
import { createProjectCalendarClient, configuredNativeCalendarClient, NATIVE_CALENDAR_REDIRECT, ProjectCalendarEventsWindowSchema, type ProjectCalendarClient, type NativeCalendarClientConfiguration } from "../connectors/project-calendar-client.js";
import { ProjectCalendarActorSchema,ProjectCalendarApplicationSchema,ProjectCalendarIntervalSchema,ProjectCalendarEventCreateSchema,ProjectCalendarEventUpdateSchema,ProjectCalendarError,calendarFail as fail,calendarHash,reservationCommand,reservationEventDigest,type ProjectCalendarActor,type ProjectCalendarDocument,type ProjectCalendarReservation,type CanonicalProjectSubmission } from "./project-calendar-schema.js";
import type { ProjectCalendarStore } from "./project-calendar-storage.js";
import type { ProjectIntelligenceSourceReader, IntelligenceSourceView } from "./project-intelligence-schema.js";
import { projectContentHash, ProjectOpaque } from "./project-booking-schema.js";
export type ProjectCalendarClientFactory=(configuration:()=>NativeCalendarClientConfiguration|null)=>ProjectCalendarClient;
export type ProjectCalendarDueTaskMemo = { value?: { epoch: string; loadedAt: number; feed: ProjectCalendarDueTaskFeed } };
export function createProjectCalendarService(options:{store:ProjectCalendarStore;source?:ProjectIntelligenceSourceReader;now?:()=>number;clientFactory?:ProjectCalendarClientFactory;environmentConfiguration?:()=>NativeCalendarClientConfiguration|null;authorizeStanding:(userId:string)=>Promise<boolean>;dueTaskMemo?:ProjectCalendarDueTaskMemo}){
 const store=options.store,source=options.source,now=options.now||Date.now,environment=options.environmentConfiguration||configuredNativeCalendarClient,factory=options.clientFactory||((configuration)=>createProjectCalendarClient({configuration,now})),standing=options.authorizeStanding;
 const dueTaskMemo = options.dueTaskMemo ?? {};
 const random=()=>randomBytes(32).toString("base64url"),views=new WeakMap<object,{actor:ProjectCalendarActor;version:number;fence:{assertCurrent():void};sourceFence?:{assertCurrent():void};standingUserId?:string}>();
 type Tx=Parameters<Parameters<ProjectCalendarStore["transaction"]>[2]>[0];
 const client=(doc:ProjectCalendarDocument)=>factory(()=>doc.application?{...doc.application,redirectUri:NATIVE_CALENDAR_REDIRECT}:environment());
 const actorOf=(actor:ProjectCalendarActor)=>Object.freeze(ProjectCalendarActorSchema.parse(structuredClone(actor)));
 function expect(doc:ProjectCalendarDocument,version:number){if(!Number.isSafeInteger(version)||version!==doc.version)fail("PROJECT_CALENDAR_CONFLICT",409);}
 function same(a:ProjectCalendarActor,b:ProjectCalendarActor){return a.tenantId===b.tenantId&&a.userId===b.userId&&a.authSessionId===b.authSessionId;}
 function metadata(doc:ProjectCalendarDocument,offset=0){const setup=client(doc).setup(),all=[...doc.reservations].reverse(),rows=all.slice(offset,offset+100).map(row=>safe(doc,row));
  return{version:doc.version,state:doc.pending?(doc.pending.phase==="exchanging"||doc.pending.expiresAt<=now()?"attention":"authorizing"):!setup.configured?"configuration_required":!doc.connection?"disconnected":doc.settings.calendarId?"ready":"connected",
   setup:{...setup,configurationSource:doc.application?"tenant":setup.configured?"environment":"none",redirectUri:NATIVE_CALENDAR_REDIRECT},connection:doc.connection?{email:doc.connection.email}:null,pending:doc.pending?{attemptId:doc.pending.attemptId,phase:doc.pending.phase,expiresAt:doc.pending.expiresAt,...(doc.pending.includeTasks?{includeTasks:true as const}:{})}:null,calendars:doc.connection?.calendars||[],settings:doc.settings,reservations:rows,counts:{totalReservations:all.length,returnedReservations:rows.length,offset,nextOffset:offset+rows.length<all.length?offset+rows.length:null},limit:100};
 }
 function bound(doc:ProjectCalendarDocument,row:ProjectCalendarReservation){return !!doc.connection&&doc.connection.subject===row.googleSubject&&doc.connection.clientId===row.clientId&&doc.settings.calendarId===row.calendarId&&doc.connection.calendars.some(c=>c.id===row.calendarId);}
 function safe(doc:ProjectCalendarDocument,row:ProjectCalendarReservation){return{id:row.id,requestId:row.requestId,submissionId:row.source.submissionId,sourceDigest:row.source.contentHash,formDigest:row.source.formDigest,start:row.start,end:row.end,timezone:row.timezone,bufferMinutes:row.bufferMinutes,status:row.status,createdAt:row.createdAt,updatedAt:row.updatedAt,verifiedAt:row.verifiedAt,providerEventId:row.status==="confirmed"?row.providerEventId:null,htmlLink:row.status==="confirmed"?row.htmlLink:null,reconciliation:bound(doc,row)?"available":"requires_original_calendar"};}
 function issued<T extends object>(tx:Tx,doc:ProjectCalendarDocument,value:T,sourceFence?:{assertCurrent():void},standingUserId?:string){views.set(value,{actor:tx.actor!,version:doc.version,fence:tx.viewFence(),sourceFence,standingUserId});return value;}
 async function access(tx:Tx,initial:ProjectCalendarDocument,sourceFence?:{assertCurrent():void},budgetGuard?:()=>void){
  let doc=initial;const provider=client(doc),guard=async()=>{budgetGuard?.();await tx.admit();if(!doc.connection||await standing(doc.connection.ownerUserId)!==true)fail("PROJECT_CALENDAR_AUTHORITY",403);await tx.admit();budgetGuard?.();tx.head();if(provider.configuration().clientId!==doc.connection.clientId)fail("PROJECT_CALENDAR_CONNECTION_REQUIRED",409);sourceFence?.assertCurrent();};
  await guard();if(doc.connection!.tokens.expiresAt<=now()+60000){if(!doc.connection!.tokens.refreshToken)fail("PROJECT_CALENDAR_PROVIDER_AUTHORITY");const tokens=await provider.refresh(doc.connection!.clientId,doc.connection!.tokens.refreshToken!,doc.connection!.tokens.scopes,guard);await guard();doc=await tx.save({...doc,connection:{...doc.connection!,tokens}},budgetGuard?()=>{budgetGuard();sourceFence?.assertCurrent();}:sourceFence?.assertCurrent);}
  return{doc,provider,token:doc.connection!.tokens.accessToken,guard};
 }
 async function withSelectedCalendar<T extends object>(tx: Tx, expectedVersion: number, writing: boolean, work: (
   credentials: Awaited<ReturnType<typeof access>>,
   calendar: Parameters<ProjectCalendarClient["events"]>[1],
   remaining: () => number,
 ) => Promise<T>) {
  const initial = tx.doc;
  expect(initial, expectedVersion);
  const selectedId = initial.settings.calendarId;
  if (!initial.connection || !selectedId || (writing && initial.pending) ||
      !initial.connection.calendars.some(calendar => calendar.id === selectedId && calendar.accessRole === "owner")) {
   fail("PROJECT_CALENDAR_CONNECTION_REQUIRED", 409);
  }
  const hasScope = (doc: ProjectCalendarDocument) => doc.connection?.tokens.scopes.includes("https://www.googleapis.com/auth/calendar.events.owned");
  if (!hasScope(initial)) fail("PROJECT_CALENDAR_PROVIDER_AUTHORITY");
  const deadline = performance.now() + 10000;
  const remaining = () => deadline - performance.now();
  const budgetCode = writing ? "PROJECT_CALENDAR_EVENT_UNCONFIRMED" : "PROJECT_CALENDAR_PROVIDER_UNAVAILABLE";
  const guardBudget = () => { if (remaining() <= 0) fail(budgetCode); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const perform = (async () => {
   const credentials = await access(tx, initial, undefined, guardBudget);
   if (!hasScope(credentials.doc)) fail("PROJECT_CALENDAR_PROVIDER_AUTHORITY");
   const calendars = await credentials.provider.calendars(credentials.token, credentials.guard);
   await credentials.guard();
   const matches = calendars.filter(calendar => calendar.id === selectedId && calendar.accessRole === "owner");
   if (matches.length !== 1) fail("PROJECT_CALENDAR_CONNECTION_REQUIRED", 409);
   const result = await work(credentials, matches[0]!, remaining);
   await credentials.guard();
   const doc = credentials.doc;
   return issued(tx, doc, { ...metadata({ ...doc, connection: { ...doc.connection!, calendars } }), ...result }, undefined, doc.connection!.ownerUserId);
  })();
  try {
   return await Promise.race([perform, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProjectCalendarError(budgetCode)), Math.max(1, remaining()));
   })]);
  } finally { clearTimeout(timer); }
 }
 async function readDueTasks(tx: Tx, userId: string, at: Date, refresh: boolean) {
  const window = googleTaskWindow(at);
  const empty = (state: "connection_required" | "tasks_permission_required"): ProjectCalendarDueTaskFeed =>
    ({ ...window, state, tasks: [], observedAt: null, truncated: false });
  const initial = tx.doc;
  const connection = initial.connection;
  if (!connection || connection.ownerUserId !== userId) return { doc: initial, feed: empty("connection_required") };
  if (!connection.tokens.refreshToken || !connection.tokens.scopes.includes(GOOGLE_TASKS_READ_SCOPE)) {
   return { doc: initial, feed: empty("tasks_permission_required") };
  }

  const deadline = performance.now() + 15000;
  const guardBudget = () => {
   if (performance.now() >= deadline) fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
   const { doc, provider, token, guard } = await access(tx, initial, undefined, guardBudget);
   const grant = doc.connection!;
   if (!grant.tokens.refreshToken || !grant.tokens.scopes.includes(GOOGLE_TASKS_READ_SCOPE)) {
    return { doc, feed: empty("tasks_permission_required") };
   }
   const cached = dueTaskMemo.value;
   const clock = now();
   if (!refresh && cached?.epoch === doc.epoch && cached.feed.today === window.today &&
       clock >= cached.loadedAt && clock - cached.loadedAt < 300000) {
    return { doc, feed: structuredClone(cached.feed) };
   }
   if (refresh && cached?.epoch === doc.epoch) delete dueTaskMemo.value;
   const result = await provider.dueTasks(token, window, guard);
   await guard();
   const loadedAt = now();
   const feed: ProjectCalendarDueTaskFeed = { ...window, state: "ready", observedAt: new Date(loadedAt).toISOString(), ...result };
   if (!feed.truncated) dueTaskMemo.value = { epoch: doc.epoch, loadedAt, feed: structuredClone(feed) };
   return { doc, feed };
  })();
  try {
   return await Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProjectCalendarError("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE")), Math.max(1, deadline - performance.now()));
   })]);
  } finally { clearTimeout(timer); }
 }

 async function checkReceipt(tx:Tx,initial:ProjectCalendarDocument,row:ProjectCalendarReservation,sourceFence?:{assertCurrent():void}){
  if(!bound(initial,row))return{doc:initial,row};const credentials=await access(tx,initial,sourceFence);let doc=credentials.doc;
  try{const receipt=await credentials.provider.lookup(credentials.token,row,credentials.guard);await credentials.guard();if(receipt){const next={...row,...receipt,status:"confirmed" as const,lastVerifiedReceipt:receipt,lastError:null,updatedAt:new Date(now()).toISOString()};if(row.status!=="confirmed"||row.verifiedAt!==receipt.verifiedAt)doc=await tx.save({...doc,reservations:doc.reservations.map(r=>r.id===row.id?next:r)},sourceFence?.assertCurrent);return{doc,row:next};}}
  catch(error){if((error as {code?:string})?.code?.match(/^(?:PROJECT_CALENDAR_(?:AUTHORITY|CONFLICT|CONNECTION_REQUIRED)|PROJECT_BOOKING_)/u))throw error;}
  const attention:ProjectCalendarReservation={...row,status:"attention",verifiedAt:null,htmlLink:null,lastError:"receipt_unverified",updatedAt:new Date(now()).toISOString()};
  await tx.admit();sourceFence?.assertCurrent();tx.head();doc=await tx.save({...doc,reservations:doc.reservations.map(r=>r.id===row.id?attention:r)},sourceFence?.assertCurrent);return{doc,row:attention};
 }
 async function prepared(actor:ProjectCalendarActor,id:string){if(!source)fail("PROJECT_CALENDAR_SOURCE_REQUIRED");try{const view=await source.read(actor,id),fence=await source.prepareViewFence(view);return{view,fence};}catch(error){const status=(error as {statusCode?:number})?.statusCode;fail(status===403?"PROJECT_CALENDAR_AUTHORITY":status===409?"PROJECT_CALENDAR_CONFLICT":"PROJECT_CALENDAR_SOURCE_UNAVAILABLE",status===403?403:status===409?409:503);}}
 function reserveCommand(actor:ProjectCalendarActor,view:IntelligenceSourceView,input:ReturnType<typeof ProjectCalendarIntervalSchema.parse>){return{actorId:actor.userId,requestVersion:input.expectedVersion,source:{submissionId:view.source.submissionId,formVersion:view.source.formVersion,formDigest:view.source.formDigest,contentHash:view.source.contentHash},requestId:input.requestId,start:new Date(input.start).toISOString(),end:new Date(input.end).toISOString(),timezone:input.timezone,bufferMinutes:input.bufferMinutes};}
 const overlaps=(a:{start:string;end:string;bufferMinutes:number},b:{start:string;end:string;bufferMinutes?:number})=>Date.parse(a.start)-a.bufferMinutes*60000<Date.parse(b.end)+(b.bufferMinutes||0)*60000&&Date.parse(a.end)+a.bufferMinutes*60000>Date.parse(b.start)-(b.bufferMinutes||0)*60000;
 return{
  status:(raw:ProjectCalendarActor,offset=0)=>{const actor=actorOf(raw);if(!Number.isInteger(offset)||offset<0||offset>1000)fail("PROJECT_CALENDAR_INPUT",400);return store.transaction(actor,"read",tx=>issued(tx,tx.doc,metadata(tx.doc,offset)));},
  events:(raw:ProjectCalendarActor,expectedVersion:number,from:string,to:string)=>{const actor=actorOf(raw),input=ProjectCalendarEventsWindowSchema.parse({from,to});return store.transaction(actor,"calendars",async tx=>{
   return withSelectedCalendar(tx, expectedVersion, false, async ({ provider, token, guard }, calendar, remaining) =>
    ({ eventFeed: await provider.events(token, calendar, input, guard, remaining()) }));
  });},
  createEvent(raw: ProjectCalendarActor, body: unknown) {
   const actor = actorOf(raw), input = ProjectCalendarEventCreateSchema.parse(body);
   return store.transaction(actor, "event-write", tx => withSelectedCalendar(tx, input.expectedVersion, true,
    async ({ doc, provider, token, guard }, calendar, remaining) => {
     const id = "pfmanual" + calendarHash(["calendar-manual-id-v1", actor.tenantId, doc.connection!.subject, calendar.id, input.requestId]);
     return { event: await provider.mutateEvent(token, calendar, { kind: "create", id, event: input.event }, guard, remaining()) };
    }));
  },
  updateEvent(raw: ProjectCalendarActor, body: unknown) {
   const actor = actorOf(raw), input = ProjectCalendarEventUpdateSchema.parse(body);
   return store.transaction(actor, "event-write", tx => withSelectedCalendar(tx, input.expectedVersion, true,
    async ({ provider, token, guard }, calendar, remaining) =>
     ({ event: await provider.mutateEvent(token, calendar, { kind: "update", id: input.eventId, etag: input.etag, event: input.event }, guard, remaining()) })));
  },
  dueTasks: (raw: ProjectCalendarActor, refresh = false) => {
   const actor = actorOf(raw);
   return store.transaction(actor, "due-tasks", async tx => {
    const { doc, feed } = await readDueTasks(tx, actor.userId, new Date(now()), refresh);
    return issued(tx, doc, feed, undefined, doc.connection?.ownerUserId === actor.userId ? actor.userId : undefined);
   });
  },
  standingDueTasks: (userId: string, at = new Date(now())) =>
   store.transaction(null, "due-tasks", async tx => {
    const { feed } = await readDueTasks(tx, userId, at, false);
    return feed;
   }),
  application:(raw:ProjectCalendarActor,expectedVersion:number,input:unknown)=>{const actor=actorOf(raw),app=ProjectCalendarApplicationSchema.parse(structuredClone(input));return store.transaction(actor,"application",async tx=>{expect(tx.doc,expectedVersion);if(tx.doc.connection||tx.doc.pending)fail("PROJECT_CALENDAR_CONFLICT",409);const doc=await tx.save({...tx.doc,application:app,completed:null});return issued(tx,doc,metadata(doc));});},
  start: (raw: ProjectCalendarActor, expectedVersion: number, includeTasks = false, replaceAttemptId?: string) => {
   const actor = actorOf(raw);
   return store.transaction(actor, "start", async tx => {
    const provider = client(tx.doc), configuration = provider.configuration(), existing = tx.doc.pending;
    if (includeTasks && tx.doc.connection && tx.doc.connection.ownerUserId !== actor.userId) fail("PROJECT_CALENDAR_AUTHORITY", 403);
    const authorization = (pending: NonNullable<ProjectCalendarDocument["pending"]>) =>
      provider.authorizationUrl({ state: pending.authorizationState, nonce: pending.nonce,
       challenge: createHash("sha256").update(pending.verifier).digest("base64url"), includeTasks: pending.includeTasks });
    if (!replaceAttemptId && existing && existing.phase === "pending" && existing.requestVersion === expectedVersion && same(existing.actor, actor) &&
        existing.expiresAt > now() && existing.configurationDigest === calendarHash(configuration) && Boolean(existing.includeTasks) === includeTasks) {
     return issued(tx, tx.doc, { version: tx.doc.version, attemptId: existing.attemptId, state: existing.authorizationState,
      expiresAt: existing.expiresAt, authorizationUrl: authorization(existing) });
    }
    expect(tx.doc, expectedVersion);
    if (replaceAttemptId) {
     if (!existing || existing.attemptId !== replaceAttemptId || existing.actor.userId !== actor.userId ||
         (existing.phase === "pending" && existing.expiresAt > now()) ||
         Boolean(existing.includeTasks) !== includeTasks) fail("PROJECT_CALENDAR_CONFLICT", 409);
    } else if (existing?.phase === "exchanging") fail("PROJECT_CALENDAR_CONFLICT", 409);
    const state = random(), nonce = random(), verifier = randomBytes(48).toString("base64url"), attemptId = random(), expiresAt = now() + 600000;
    const pending = { attemptId, actor, clientId: configuration.clientId, configurationDigest: calendarHash(configuration),
     requestVersion: expectedVersion, authorizationState: state, stateDigest: calendarHash(state), nonce, verifier, phase: "pending" as const, expiresAt,
     ...(includeTasks ? { includeTasks: true as const } : {}) };
    const doc = await tx.save({ ...tx.doc, pending });
    return issued(tx, doc, { version: doc.version, attemptId, state, expiresAt, authorizationUrl: authorization(pending) });
   });
  },
  complete:(raw:ProjectCalendarActor,input:{attemptId:string;state:string;code:string})=>{const actor=actorOf(raw),body=structuredClone(input);return store.transaction(actor,"complete",async tx=>{const old=tx.doc.completed;if(!tx.doc.pending&&old&&same(old.actor,actor)&&old.attemptId===body.attemptId&&old.stateDigest===calendarHash(body.state)&&old.codeDigest===calendarHash(body.code)&&tx.doc.connection?.clientId===old.clientId)return issued(tx,tx.doc,metadata(tx.doc));
   const pending=tx.doc.pending,provider=client(tx.doc);if(!pending||pending.attemptId!==body.attemptId||pending.stateDigest!==calendarHash(body.state)||!same(pending.actor,actor)||pending.phase!=="pending"||pending.expiresAt<=now()||pending.configurationDigest!==calendarHash(provider.configuration()))fail("PROJECT_CALENDAR_CONFLICT",409);
   let doc=await tx.save({...tx.doc,pending:{...pending,phase:"exchanging"}});const guard=async()=>{await tx.admit();tx.head();if(pending.expiresAt<=now()||pending.configurationDigest!==calendarHash(provider.configuration()))fail("PROJECT_CALENDAR_CONFLICT",409);};
   const exchanged = await provider.exchange({clientId:pending.clientId,nonce:pending.nonce,verifier:pending.verifier,code:body.code},guard);
   const existing = pending.includeTasks ? doc.connection : null;
   const completed = { attemptId: pending.attemptId, actor, stateDigest: pending.stateDigest, codeDigest: calendarHash(body.code), clientId: pending.clientId };
   if (existing) {
    await guard();
    if (existing.ownerUserId !== actor.userId || existing.clientId !== pending.clientId || existing.subject !== exchanged.subject) {
     await tx.save({ ...doc, pending: null });
     fail("PROJECT_CALENDAR_TASKS_ACCOUNT_MISMATCH", 409);
    }
    if (!exchanged.tokens.scopes.includes(GOOGLE_TASKS_READ_SCOPE) || !exchanged.tokens.refreshToken) {
     doc = await tx.save({ ...doc, pending: null, completed });
     return issued(tx, doc, metadata(doc));
    }
   }
   const calendars = await provider.calendars(exchanged.tokens.accessToken, guard);
   await guard();
   const calendarId = existing && calendars.some(calendar => calendar.id === doc.settings.calendarId) ? doc.settings.calendarId : "";
   doc = await tx.save({ ...doc, epoch: random(), pending: null, completed, settings: { calendarId }, connection: {
    ...exchanged, ownerUserId: actor.userId, clientId: pending.clientId, calendars, connectedAt: new Date(now()).toISOString(),
   } });
   delete dueTaskMemo.value;
   return issued(tx, doc, metadata(doc));
  });},
  calendars:(raw:ProjectCalendarActor,expectedVersion:number)=>{const actor=actorOf(raw);return store.transaction(actor,"calendars",async tx=>{expect(tx.doc,expectedVersion);const credentials=await access(tx,tx.doc),calendars=await credentials.provider.calendars(credentials.token,credentials.guard);await credentials.guard();const doc=await tx.save({...credentials.doc,connection:{...credentials.doc.connection!,calendars},settings:{calendarId:calendars.some(c=>c.id===credentials.doc.settings.calendarId)?credentials.doc.settings.calendarId:""}});return issued(tx,doc,metadata(doc));});},
  settings:(raw:ProjectCalendarActor,expectedVersion:number,calendarId:string)=>{const actor=actorOf(raw);return store.transaction(actor,"settings",async tx=>{expect(tx.doc,expectedVersion);let doc=tx.doc;if(calendarId){const credentials=await access(tx,doc),calendars=await credentials.provider.calendars(credentials.token,credentials.guard);await credentials.guard();if(!calendars.some(c=>c.id===calendarId))fail("PROJECT_CALENDAR_INPUT",400);doc={...credentials.doc,connection:{...credentials.doc.connection!,calendars}};}doc=await tx.save({...doc,settings:{calendarId}});return issued(tx,doc,metadata(doc));});},
  disconnect:(raw:ProjectCalendarActor,expectedVersion:number)=>{const actor=actorOf(raw);return store.transaction(actor,"disconnect",async tx=>{expect(tx.doc,expectedVersion);const doc=await tx.save({...tx.doc,epoch:random(),pending:null,completed:null,connection:null,settings:{calendarId:""}});delete dueTaskMemo.value;return issued(tx,doc,metadata(doc));});},
  reserve:async(raw:ProjectCalendarActor,id:string,body:unknown)=>{const actor=actorOf(raw),input=ProjectCalendarIntervalSchema.parse(structuredClone(body));ProjectOpaque.parse(id);const{view,fence}=await prepared(actor,id),command=reserveCommand(actor,view,input),commandHash=reservationCommand(command);
   return store.transaction(actor,"reserve",async tx=>{fence.assertCurrent();const prior=tx.doc.reservations.find(r=>r.requestId===input.requestId);if(prior){if(prior.commandHash!==commandHash)fail("PROJECT_CALENDAR_CONFLICT",409);const checked=await checkReceipt(tx,tx.doc,prior,fence);return issued(tx,checked.doc,{...metadata(checked.doc),reservation:safe(checked.doc,checked.row),replayed:true},fence);}
    expect(tx.doc,input.expectedVersion);if(tx.doc.reservations.some(r=>r.source.submissionId===id))fail("PROJECT_CALENDAR_CONFLICT",409);if(tx.doc.reservations.length>=1000)fail("PROJECT_CALENDAR_CAPACITY",409);if(Date.parse(input.start)<=now()||Date.parse(input.start)>now()+730*86400000)fail("PROJECT_CALENDAR_INPUT",400);
    if(!tx.doc.connection||!tx.doc.settings.calendarId)fail("PROJECT_CALENDAR_CONNECTION_REQUIRED",409);if(tx.doc.reservations.some(r=>r.calendarId===tx.doc.settings.calendarId&&overlaps(command,r)))fail("PROJECT_CALENDAR_BUSY",409);
    const credentials=await access(tx,tx.doc,fence);let doc=credentials.doc;const busy=await credentials.provider.busy(credentials.token,doc.settings.calendarId,new Date(Date.parse(command.start)-command.bufferMinutes*60000).toISOString(),new Date(Date.parse(command.end)+command.bufferMinutes*60000).toISOString(),credentials.guard);await credentials.guard();if(busy.some(b=>overlaps(command,b)))fail("PROJECT_CALENDAR_BUSY",409);
    const reservationId=random(),timestamp=new Date(now()).toISOString(),value=(fieldId:string)=>view.brief.fields.find(f=>f.id===fieldId)?.value;
    const row:ProjectCalendarReservation={...command,id:reservationId,commandHash,eventDigest:reservationEventDigest({...command,id:reservationId,calendarId:doc.settings.calendarId,googleSubject:doc.connection!.subject,clientId:doc.connection!.clientId,epoch:doc.epoch}),calendarId:doc.settings.calendarId,googleSubject:doc.connection!.subject,clientId:doc.connection!.clientId,epoch:doc.epoch,title:"ChicagoShots project — "+String(value("project_type")||view.brief.title).replace(/[\u0000-\u001f\u007f]/gu," ").slice(0,250),contactName:typeof value("name")==="string"?String(value("name")).replace(/[\u0000-\u001f\u007f]/gu," ").slice(0,180):"",contactEmail:view.brief.fields.find(f=>f.id==="email"&&f.type==="email")?.value?String(value("email")):null,providerEventId:"pf"+calendarHash(["project-calendar-event-v1",reservationId]),status:"pending",createdAt:timestamp,updatedAt:timestamp,verifiedAt:null,htmlLink:null,lastVerifiedReceipt:null,lastError:null};
    doc=await tx.save({...doc,reservations:[...doc.reservations,row]},fence.assertCurrent);let outcome:ProjectCalendarReservation;
    try{await credentials.provider.create(credentials.token,row,credentials.guard);const receipt=await credentials.provider.lookup(credentials.token,row,credentials.guard);await credentials.guard();if(!receipt)fail("PROJECT_CALENDAR_RECEIPT_MISMATCH");outcome={...row,...receipt,lastVerifiedReceipt:receipt,status:"confirmed",updatedAt:new Date(now()).toISOString(),lastError:null};}
    catch(error){if((error as {code?:string})?.code?.match(/^(?:PROJECT_CALENDAR_(?:AUTHORITY|CONFLICT|CONNECTION_REQUIRED)|PROJECT_BOOKING_)/u))throw error;await tx.admit();fence.assertCurrent();tx.head();outcome={...row,status:"attention",updatedAt:new Date(now()).toISOString(),lastError:"unknown_provider_outcome"};}
    doc=await tx.save({...doc,reservations:doc.reservations.map(r=>r.id===row.id?outcome:r)},fence.assertCurrent);return issued(tx,doc,{...metadata(doc),reservation:safe(doc,outcome),replayed:false},fence);
   });},
  reconcile:async(raw:ProjectCalendarActor,id:string,expectedVersion:number,reservationId:string)=>{const actor=actorOf(raw);ProjectOpaque.parse(id);ProjectOpaque.parse(reservationId);const{view,fence}=await prepared(actor,id);return store.transaction(actor,"reconcile",async tx=>{expect(tx.doc,expectedVersion);const row=tx.doc.reservations.find(r=>r.id===reservationId&&r.source.submissionId===id);if(!row||row.source.contentHash!==view.source.contentHash||row.source.formDigest!==view.source.formDigest)fail("PROJECT_CALENDAR_CONFLICT",409);const checked=await checkReceipt(tx,tx.doc,row,fence);return issued(tx,checked.doc,{...metadata(checked.doc),reservation:safe(checked.doc,checked.row),replayed:true},fence);});},
  assertBookingConfirmed:async(raw:ProjectCalendarActor,rawSubmission:CanonicalProjectSubmission)=>{const actor=actorOf(raw),submission=structuredClone(rawSubmission),sourceDigest=projectContentHash(submission.formSnapshot,submission.answers,submission.attribution,submission.sportsCoverage);
   return store.transaction(actor,"confirm",async tx=>{const rows=tx.doc.reservations.filter(r=>r.source.submissionId===submission.id&&r.source.formDigest===submission.formDigest&&r.source.formVersion===submission.formVersion&&r.source.contentHash===sourceDigest&&r.status==="confirmed");if(rows.length!==1||!bound(tx.doc,rows[0]!))fail("PROJECT_CALENDAR_CONNECTION_REQUIRED",409);const credentials=await access(tx,tx.doc),receipt=await credentials.provider.lookup(credentials.token,rows[0]!,credentials.guard);await credentials.guard();if(!receipt)fail("PROJECT_CALENDAR_RECEIPT_MISMATCH");return tx.viewFence();});},
  prepareViewFence:async(value:object)=>{const saved=views.get(value);if(!saved)fail("PROJECT_CALENDAR_AUTHORITY",403);if(saved.standingUserId&&await standing(saved.standingUserId)!==true)fail("PROJECT_CALENDAR_AUTHORITY",403);const fence=await store.prepareViewFence(saved.actor,saved.version);saved.fence.assertCurrent();saved.sourceFence?.assertCurrent();return{assertCurrent(){saved.fence.assertCurrent();saved.sourceFence?.assertCurrent();fence.assertCurrent();}};}
 };
}
export type ProjectCalendarService=ReturnType<typeof createProjectCalendarService>;
