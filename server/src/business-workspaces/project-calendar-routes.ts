/** Native Calendar manager routes. No public activation or background reservation. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession,loadCurrentGmailMailboxApprover } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { ProjectCalendarActorSchema,ProjectCalendarApplicationSchema,ProjectCalendarIntervalSchema,ProjectCalendarError,calendarFail as fail,type ProjectCalendarActor,type CanonicalProjectSubmission } from "./project-calendar-schema.js";
import { ProjectOpaque } from "./project-booking-schema.js";
import { createProjectCalendarStore,type ProjectCalendarStoreOptions } from "./project-calendar-storage.js";
import { createProjectCalendarService,type ProjectCalendarService,type ProjectCalendarClientFactory,type ProjectCalendarDueTaskMemo } from "./project-calendar-service.js";
import { createProjectIntelligenceSource } from "./project-intelligence-source.js";
import { ProjectCalendarEventsWindowSchema,type NativeCalendarClientConfiguration } from "../connectors/project-calendar-client.js";
import { chicagoTaskDay } from "../connectors/google-due-tasks.js";
export const PROJECT_CALENDAR_PATH="/api/business-workspaces/project-calendar";
export type ProjectCalendarRouteOptions={root?:string;projectRoot?:string;encryption?:ProjectCalendarStoreOptions["encryption"];now?:()=>number;authorize?:(request:FastifyRequest,reply:FastifyReply)=>AccessSession|undefined;loadCurrentSession?:typeof loadCurrentGmailMailboxSession;canWrite?:(actor:ProjectCalendarActor)=>Promise<boolean>;authorizeStanding?:(userId:string)=>Promise<boolean>;allowedOrigins?:string[];clientFactory?:ProjectCalendarClientFactory;environmentConfiguration?:()=>NativeCalendarClientConfiguration|null;};
async function nativeWritable(userId:string){const operation=(async()=>{const{prisma}=await import("../access/prisma-runtime.js");if(!prisma)fail();const user=await prisma.user.findUnique({where:{id:userId},select:{isSuperAdmin:true}});if(!user)fail("PROJECT_CALENDAR_AUTHORITY",403);const subscribed=user.isSuperAdmin?false:(await(await import("../access/entitlements.js")).getOrgEntitlements("client-chicagoshots")).canWrite===true;return getPaywallDecision({id:"db:project-calendar-entitlement",canManageAccess:user.isSuperAdmin,subscriptionActive:subscribed}).canWrite;})();let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([operation,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ProjectCalendarError("PROJECT_CALENDAR_AUTHORITY_UNAVAILABLE")),3000);})]);}finally{clearTimeout(timer);}}
async function nativeStanding(userId:string){const member=await loadCurrentGmailMailboxApprover(userId,"client-chicagoshots");if(!member||!await nativeWritable(userId))return false;return !!await loadCurrentGmailMailboxApprover(userId,"client-chicagoshots");}
type DueTaskReaderOptions = Pick<ProjectCalendarRouteOptions, "root" | "encryption" | "now" | "clientFactory" | "environmentConfiguration" | "authorizeStanding"> & {
 dueTaskMemo?: ProjectCalendarDueTaskMemo;
};

export function createNativeProjectCalendarDueTaskReader(options: DueTaskReaderOptions = {}) {
 const standing = options.authorizeStanding ?? nativeStanding;
 return (userId: string, at?: Date) => {
  const store = createProjectCalendarStore({ root: options.root, encryption: options.encryption, now: options.now,
   authorize: (actor, operation) => actor === null && operation === "due-tasks" && standing(userId) });
  return createProjectCalendarService({ store, now: options.now, authorizeStanding: standing,
   clientFactory: options.clientFactory, environmentConfiguration: options.environmentConfiguration,
   dueTaskMemo: options.dueTaskMemo }).standingDueTasks(userId, at);
 };
}

export function createDailyProjectTaskRefresh(options: {
 now: () => number;
 owner: () => Promise<string | undefined>;
 readDueTasks: ReturnType<typeof createNativeProjectCalendarDueTaskReader>;
}) {
 let day = "", attempts = 0, retryAt = 0, refreshed = false, running = false;
 return async () => {
  const timestamp = options.now();
  const at = new Date(timestamp);
  const { today, hour } = chicagoTaskDay(at);
  if (running || hour < 8) return;
  if (day !== today) {
   day = today;
   attempts = 0;
   retryAt = 0;
   refreshed = false;
  }
  if (refreshed || attempts >= 3 || timestamp < retryAt) return;
  attempts++;
  running = true;
  try {
   const userId = await options.owner();
   const feed = userId ? await options.readDueTasks(userId, at) : undefined;
   refreshed = !feed?.truncated;
  } catch {
   // The authenticated Calendar view can report the same source error without logging private details.
  } finally {
   running = false;
   retryAt = timestamp + 15 * 60000;
  }
 };
}

/** Caller holds its original project gate; only the separate Calendar gate is acquired. */
export function createNativeProjectCalendarConfirmation(rawActor:ProjectCalendarActor,options:{root?:string;encryption?:ProjectCalendarStoreOptions["encryption"];now?:()=>number;authorize:(actor:ProjectCalendarActor)=>boolean|Promise<boolean>;authorizeStanding?:(userId:string)=>Promise<boolean>;clientFactory?:ProjectCalendarClientFactory;environmentConfiguration?:()=>NativeCalendarClientConfiguration|null}){
 const actor=Object.freeze(ProjectCalendarActorSchema.parse(structuredClone(rawActor))),authorize=options.authorize,store=createProjectCalendarStore({root:options.root,encryption:options.encryption,now:options.now,authorize:async target=>!!target&&target.tenantId===actor.tenantId&&target.userId===actor.userId&&target.authSessionId===actor.authSessionId&&await authorize(actor)===true}),service=createProjectCalendarService({store,now:options.now,authorizeStanding:options.authorizeStanding||nativeStanding,clientFactory:options.clientFactory,environmentConfiguration:options.environmentConfiguration});
 return(submission:CanonicalProjectSubmission)=>service.assertBookingConfirmed(actor,submission);
}
export function registerProjectCalendarRoutes(app:FastifyInstance,options:ProjectCalendarRouteOptions={}){
 const load=options.loadCurrentSession||loadCurrentGmailMailboxSession,authorize=options.authorize||requireAccessSession,now=options.now||Date.now,canWrite=options.canWrite,standing=options.authorizeStanding||nativeStanding,origins=[...(options.allowedOrigins||["https://app.phantomforce.online","https://admin.phantomforce.online"])],empty=z.object({}).strict(),version=z.number().int().nonnegative().safe(),responses=new WeakMap<FastifyRequest,{service:ProjectCalendarService;value:object;json:string;authority:()=>Promise<void>}>();
 const dueTaskMemo: ProjectCalendarDueTaskMemo = {};
 const readDueTasks = createNativeProjectCalendarDueTaskReader({ ...options, dueTaskMemo });
 function startDailyRefresh() {
  const lookup = createProjectCalendarStore({ root: options.root, encryption: options.encryption, now,
   authorize: (actor, operation) => actor === null && operation === "read" });
  const owner = () => lookup.transaction(null, "read", ({ doc }) => doc.connection?.ownerUserId);
  const refresh = createDailyProjectTaskRefresh({ now, owner, readDueTasks });
  let timer: ReturnType<typeof setInterval> | undefined;
  app.addHook("onReady", async () => {
   void refresh();
   timer = setInterval(() => void refresh(), 60000);
   timer.unref();
  });
  app.addHook("onClose", async () => { clearInterval(timer); });
 }
 const headers=(reply:FastifyReply)=>reply.header("cache-control","private, no-store").header("pragma","no-cache").header("referrer-policy","no-referrer").header("x-content-type-options","nosniff");
 function failure(error:unknown,reply:FastifyReply){headers(reply);const code=String((error as{code?:unknown})?.code||""),status=(error as{statusCode?:number})?.statusCode;if(error instanceof z.ZodError)error=new ProjectCalendarError("PROJECT_CALENDAR_INPUT",400);else if(/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE|PROJECT_BOOKING_)/u.test(code))error=new ProjectCalendarError(status===403?"PROJECT_CALENDAR_AUTHORITY":status===409?"PROJECT_CALENDAR_CONFLICT":"PROJECT_CALENDAR_UNAVAILABLE",status===403?403:status===409?409:503);if(error instanceof ProjectCalendarError)return reply.code(error.statusCode).send({ok:false,code:error.code,error:error.message});return reply.code(503).send({ok:false,code:"PROJECT_CALENDAR_UNAVAILABLE",error:"The project calendar could not be verified. Existing reservations were preserved."});}
 async function context(request:FastifyRequest,reply:FastifyReply,mutation:boolean){headers(reply);if(mutation&&(typeof request.headers.origin!=="string"||!origins.includes(request.headers.origin)||request.headers["sec-fetch-site"]==="cross-site"||!/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"]||"").toLowerCase())))fail("PROJECT_CALENDAR_AUTHORITY",403);
  const original=authorize(request,reply);if(!original)return null;const trusted=structuredClone(original),scope=bindBusinessRequest(request,trusted),tenantId=selectedBusinessTenant(scope);if(tenantId!=="client-chicagoshots"||request.headers["x-phantomforce-business"]!==tenantId||!trusted.userId||!trusted.authSessionId||trusted.id!=="db:"+trusted.authSessionId)fail("PROJECT_CALENDAR_AUTHORITY",403);
  for(const carrier of[request.query,request.body,request.params])if(carrier&&typeof carrier==="object"&&!Array.isArray(carrier))delete(carrier as Record<string,unknown>).tenant_id;
  const actor:ProjectCalendarActor=Object.freeze({tenantId,userId:trusted.userId,authSessionId:trusted.authSessionId});
  const fresh=async()=>{const current=await load(actor.authSessionId),roles=current?.memberships?.filter(m=>m.orgId===actor.tenantId)||[];if(!current||current.id!=="db:"+actor.authSessionId||current.userId!==actor.userId||current.authSessionId!==actor.authSessionId||roles.length!==1||!["owner","admin"].includes(roles[0]!.role))fail("PROJECT_CALENDAR_AUTHORITY",403);};
  const manage=async()=>{await fresh();const allowed=canWrite?await canWrite(actor):await nativeWritable(actor.userId);await fresh();return allowed;},canManage=await manage();if(mutation&&!canManage)fail("PROJECT_CALENDAR_AUTHORITY",403);
  const authority=async()=>{await fresh();if(await manage()!==canManage||mutation&&!canManage)fail("PROJECT_CALENDAR_AUTHORITY",403);};
  const store=createProjectCalendarStore({root:options.root,encryption:options.encryption,now,authorize:async(target,operation)=>{if(!target||target.tenantId!==actor.tenantId||target.userId!==actor.userId||target.authSessionId!==actor.authSessionId)return false;await fresh();return operation==="read"||await manage();}}),source=createProjectIntelligenceSource({root:options.projectRoot,encryption:options.encryption,now,loadCurrentSession:load,authorize:async target=>{if(target.tenantId!==actor.tenantId||target.userId!==actor.userId||target.authSessionId!==actor.authSessionId)return false;await fresh();return true;}});
  return{actor,canManage,authority,service:createProjectCalendarService({store,source,now,authorizeStanding:standing,clientFactory:options.clientFactory,environmentConfiguration:options.environmentConfiguration,dueTaskMemo})};
 }
 const onSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{const saved=responses.get(request);if(!saved)return payload;responses.delete(request);try{const fence=await saved.service.prepareViewFence(saved.value);await saved.authority();fence.assertCurrent();return saved.json;}catch(error){const status=(error as{statusCode?:number})?.statusCode===403?403:409;reply.code(status).header("content-type","application/json; charset=utf-8");reply.removeHeader("content-length");return JSON.stringify({ok:false,code:status===403?"PROJECT_CALENDAR_AUTHORITY":"PROJECT_CALENDAR_VIEW_CHANGED",error:status===403?"Current access is required.":"The calendar view changed. Check the same original request again."});}};
 const route=(mutation:boolean,work:(ctx:NonNullable<Awaited<ReturnType<typeof context>>>,request:FastifyRequest)=>Promise<object>)=>async(request:FastifyRequest,reply:FastifyReply)=>{try{const ctx=await context(request,reply,mutation);if(!ctx)return reply;const value=await work(ctx,request),body={ok:true,tenant_id:ctx.actor.tenantId,canManage:ctx.canManage,...value};responses.set(request,{service:ctx.service,value,json:JSON.stringify(body),authority:ctx.authority});return body;}catch(e){return failure(e,reply);}};
 const post=(suffix:string,work:Parameters<typeof route>[1],bodyLimit=16384)=>app.post(PROJECT_CALENDAR_PATH+suffix,{logLevel:"silent",onSend,bodyLimit},route(true,(ctx,r)=>{empty.parse(r.query);return work(ctx,r);}));
 app.get(PROJECT_CALENDAR_PATH,{logLevel:"silent",onSend},route(false,({service,actor},r)=>{const q=z.object({offset:z.coerce.number().int().min(0).max(1000).default(0)}).strict().parse(r.query);return service.status(actor,q.offset);}));
 app.get(PROJECT_CALENDAR_PATH + "/due-tasks", { logLevel: "silent", onSend }, route(false, ({ service, actor, canManage }, r) => {
  if (!canManage) fail("PROJECT_CALENDAR_AUTHORITY", 403);
  const { refresh } = z.object({ refresh: z.literal("1").optional() }).strict().parse(r.query);
  return service.dueTasks(actor, refresh === "1");
 }));
 post("/application",({service,actor},r)=>{const{expectedVersion,application}=z.object({expectedVersion:version,application:ProjectCalendarApplicationSchema}).strict().parse(r.body);return service.application(actor,expectedVersion,application);});
 post("/start", ({ service, actor }, r) => {
  const body = z.object({ expectedVersion: version, includeTasks: z.boolean().optional(), replaceAttemptId: ProjectOpaque.optional() }).strict().parse(r.body);
  return service.start(actor, body.expectedVersion, body.includeTasks, body.replaceAttemptId);
 });
 for(const action of["calendars","disconnect"] as const)post("/"+action,({service,actor},r)=>{const b=z.object({expectedVersion:version}).strict().parse(r.body);return service[action](actor,b.expectedVersion);});
 post("/complete",({service,actor},r)=>service.complete(actor,z.object({attemptId:ProjectOpaque,state:ProjectOpaque,code:z.string().min(1).max(8192).regex(/^[\x21-\x7e]+$/u)}).strict().parse(r.body)));
 post("/settings",({service,actor},r)=>{const b=z.object({expectedVersion:version,calendarId:z.string().trim().max(1024).regex(/^[^\u0000-\u001f\u007f]*$/u)}).strict().parse(r.body);return service.settings(actor,b.expectedVersion,b.calendarId);});
 post("/events",({service,actor},r)=>{const b=z.object({expectedVersion:version,from:z.string(),to:z.string()}).strict().parse(r.body),window=ProjectCalendarEventsWindowSchema.parse({from:b.from,to:b.to});return service.events(actor,b.expectedVersion,window.from,window.to);});
 post("/events/create", ({ service, actor }, r) => service.createEvent(actor, r.body));
 post("/events/update", ({ service, actor }, r) => service.updateEvent(actor, r.body));
 post("/submissions/:id/reserve",({service,actor},r)=>service.reserve(actor,z.object({id:ProjectOpaque}).strict().parse(r.params).id,ProjectCalendarIntervalSchema.parse(r.body)));
 post("/submissions/:id/reconcile",({service,actor},r)=>{const b=z.object({expectedVersion:version,reservationId:ProjectOpaque}).strict().parse(r.body);return service.reconcile(actor,z.object({id:ProjectOpaque}).strict().parse(r.params).id,b.expectedVersion,b.reservationId);});
 return { readDueTasks, startDailyRefresh };
}
