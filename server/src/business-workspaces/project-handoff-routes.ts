/** Explicit native request-to-production draft handoff. No external actions. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { ProjectHandoffCommand,ProjectHandoffError,createProjectHandoffService,type ProjectHandoffService } from "./project-handoff-service.js";
import { ProjectOpaque } from "./project-booking-schema.js";
import type { ProjectBookingActor as ProjectHandoffActor } from "./project-booking-schema.js";
import type { ProjectBookingStoreOptions } from "./project-booking-storage.js";
import type { SavedProjectClientLookup } from "./business-records.js";
function fail(code="PROJECT_HANDOFF_UNAVAILABLE",status=503):never{throw new ProjectHandoffError(code,status);}
export const PROJECT_HANDOFF_PATH = "/api/business-workspaces/project-handoff";
export type ProjectHandoffRouteOptions = {
 recordRoot?: string; projectRoot?: string; encryption?: ProjectBookingStoreOptions["encryption"]; now?: () => number;
 authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
 canWrite?: (actor: ProjectHandoffActor) => Promise<boolean>; allowedOrigins?: string[]; lookupClient?: SavedProjectClientLookup;
};
export function registerProjectHandoffRoutes(app: FastifyInstance, options: ProjectHandoffRouteOptions = {}) {
 const load = options.loadCurrentSession || loadCurrentGmailMailboxSession, authorize = options.authorize || requireAccessSession, now = options.now || Date.now,
  canWrite = options.canWrite, origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])];
 const empty = z.object({}).strict(), responses = new WeakMap<FastifyRequest, {service: ProjectHandoffService; value: object; json: string; authority: () => Promise<void>}>();
 const headers = (reply: FastifyReply) => reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
 async function writable(userId: string) {
  const operation = (async () => { const {prisma} = await import("../access/prisma-runtime.js"); if (!prisma) fail();
   const user = await prisma.user.findUnique({where:{id:userId}, select:{isSuperAdmin:true}}); if (!user) fail("PROJECT_HANDOFF_AUTHORITY",403);
   const subscribed = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements("client-chicagoshots")).canWrite === true;
   return getPaywallDecision({id:"db:project-handoff-entitlement",canManageAccess:user.isSuperAdmin,subscriptionActive:subscribed}).canWrite;
  })(); let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([operation,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ProjectHandoffError("PROJECT_HANDOFF_AUTHORITY_UNAVAILABLE")),3000);})]); } finally {clearTimeout(timer);}
 }
 function failure(error: unknown, reply: FastifyReply) {
  headers(reply); const code = String((error as {code?:unknown})?.code || ""), status = (error as {statusCode?:number})?.statusCode;
  if (error instanceof z.ZodError) error = new ProjectHandoffError("PROJECT_HANDOFF_INPUT",400);
  else if (code === "PROJECT_HANDOFF_CLIENT_UNAVAILABLE") error = new ProjectHandoffError(code,409,"Choose an active saved ChicagoShots client.");
  else if (code === "PROJECT_HANDOFF_CONFLICT") error = new ProjectHandoffError(code,409);
  else if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE|PROJECT_BOOKING_)/u.test(code)) error = new ProjectHandoffError(status===403?"PROJECT_HANDOFF_AUTHORITY":status===409?"PROJECT_HANDOFF_CONFLICT":"PROJECT_HANDOFF_UNAVAILABLE",status===403?403:status===409?409:503);
  if (error instanceof ProjectHandoffError) return reply.code(error.statusCode).send({ok:false,code:error.code,error:error.message});
  return reply.code(503).send({ok:false,code:"PROJECT_HANDOFF_UNAVAILABLE",error:"The production plan could not be verified. Your saved brief was preserved."});
 }
 async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
  headers(reply);
  if(mutation && (typeof request.headers.origin!=="string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"]==="cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"]||"").toLowerCase()))) fail("PROJECT_HANDOFF_AUTHORITY",403);
  const original=authorize(request,reply); if(!original)return null; const trusted=structuredClone(original),scope=bindBusinessRequest(request,trusted),tenantId=selectedBusinessTenant(scope);
  if(tenantId!=="client-chicagoshots" || request.headers["x-phantomforce-business"]!==tenantId || !trusted.userId || !trusted.authSessionId || trusted.id!=="db:"+trusted.authSessionId)fail("PROJECT_HANDOFF_AUTHORITY",403);
  for(const carrier of [request.query,request.body,request.params])if(carrier&&typeof carrier==="object"&&!Array.isArray(carrier))delete(carrier as Record<string,unknown>).tenant_id;
  const actor:ProjectHandoffActor=Object.freeze({tenantId,userId:trusted.userId,authSessionId:trusted.authSessionId});
  const fresh=async()=>{const current=await load(actor.authSessionId),roles=current?.memberships?.filter(m=>m.orgId===actor.tenantId)||[];
   if(!current||current.id!=="db:"+actor.authSessionId||current.userId!==actor.userId||current.authSessionId!==actor.authSessionId||roles.length!==1||!["owner","admin"].includes(roles[0]!.role))fail("PROJECT_HANDOFF_AUTHORITY",403);};
  const manage=async()=>{await fresh();const allowed=canWrite?await canWrite(actor):await writable(actor.userId);await fresh();return allowed;};
  const canManage=await manage();if(mutation&&!canManage)fail("PROJECT_HANDOFF_AUTHORITY",403);
  const authority=async()=>{await fresh();if(await manage()!==canManage||mutation&&!canManage)fail("PROJECT_HANDOFF_AUTHORITY",403);};
  return {actor,canManage,authority,service:createProjectHandoffService({root:options.projectRoot,recordRoot:options.recordRoot,encryption:options.encryption,now,loadCurrentSession:load,lookupClient:options.lookupClient,authorize:async target=>{if(target.tenantId!==actor.tenantId||target.userId!==actor.userId||target.authSessionId!==actor.authSessionId)return false;await fresh();return true;},admitWrite:async()=>{await fresh();if(!await manage())fail("PROJECT_HANDOFF_AUTHORITY",403);}})};
 }
 const onSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{const saved=responses.get(request);if(!saved)return payload;responses.delete(request);
  try{const fence=await saved.service.prepareViewFence(saved.value);await saved.authority();fence.assertCurrent();return saved.json;}catch(error){const status=(error as {statusCode?:number})?.statusCode===403?403:409;reply.code(status).header("content-type","application/json; charset=utf-8");reply.removeHeader("content-length");return JSON.stringify({ok:false,code:status===403?"PROJECT_HANDOFF_AUTHORITY":"PROJECT_HANDOFF_VIEW_CHANGED",error:status===403?"Current access is required.":"This saved plan view changed. Check the same original request again."});}};
 const route=(mutation:boolean)=>async(request:FastifyRequest,reply:FastifyReply)=>{try{const ctx=await context(request,reply,mutation);if(!ctx)return reply;empty.parse(request.query);const id=z.object({id:ProjectOpaque}).strict().parse(request.params).id;
  const value=mutation?await ctx.service.create(ctx.actor,id,ProjectHandoffCommand.parse(request.body)):await ctx.service.get(ctx.actor,id),body={ok:true,tenant_id:ctx.actor.tenantId,canManage:ctx.canManage,...value};
  responses.set(request,{service:ctx.service,value,json:JSON.stringify(body),authority:ctx.authority});return body;
 }catch(error){return failure(error,reply);}};
 app.get(PROJECT_HANDOFF_PATH+"/submissions/:id",{logLevel:"silent",onSend},route(false));
 app.post(PROJECT_HANDOFF_PATH+"/submissions/:id/plan",{logLevel:"silent",onSend,bodyLimit:4096},route(true));
}
