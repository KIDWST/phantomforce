/** Native, current-manager-only advisory analysis. No public or automatic inference route. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { bindBusinessRequest, selectedBusinessTenant } from "./business-scope.js";
import { ProjectIntelligenceError, intelligenceFail as fail, ProjectIntelligenceAnalyzeSchema, type ProjectIntelligenceActor } from "./project-intelligence-schema.js";
import { ProjectOpaque } from "./project-booking-schema.js";
import { createProjectIntelligenceStore, type ProjectIntelligenceStoreOptions } from "./project-intelligence-storage.js";
import { createProjectIntelligenceProvider, type ProjectIntelligenceProvider } from "./project-intelligence-provider.js";
import { createProjectIntelligenceService, type ProjectIntelligenceService } from "./project-intelligence-service.js";
import { createProjectIntelligenceSource } from "./project-intelligence-source.js";
export const PROJECT_INTELLIGENCE_PATH = "/api/business-workspaces/project-intelligence";
export type ProjectIntelligenceRouteOptions = {
 root?: string; projectRoot?: string; encryption?: ProjectIntelligenceStoreOptions["encryption"]; now?: () => number;
 authorize?: (request: FastifyRequest, reply: FastifyReply) => AccessSession | undefined; loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
 canWrite?: (actor: ProjectIntelligenceActor) => Promise<boolean>; allowedOrigins?: string[]; provider?: ProjectIntelligenceProvider;
};
export function registerProjectIntelligenceRoutes(app: FastifyInstance, options: ProjectIntelligenceRouteOptions = {}) {
 const load = options.loadCurrentSession || loadCurrentGmailMailboxSession, authorize = options.authorize || requireAccessSession, now = options.now || Date.now,
  canWrite = options.canWrite, origins = [...(options.allowedOrigins || ["https://app.phantomforce.online", "https://admin.phantomforce.online"])], provider = options.provider || createProjectIntelligenceProvider({ now });
 const empty = z.object({}).strict(), responses = new WeakMap<FastifyRequest, {service: ProjectIntelligenceService; value: object; json: string; authority: () => Promise<void>}>();
 const headers = (reply: FastifyReply) => reply.header("cache-control", "private, no-store").header("pragma", "no-cache").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
 async function writable(userId: string) {
  const operation = (async () => { const {prisma} = await import("../access/prisma-runtime.js"); if (!prisma) fail();
   const user = await prisma.user.findUnique({where:{id:userId}, select:{isSuperAdmin:true}}); if (!user) fail("PROJECT_INTELLIGENCE_AUTHORITY",403);
   const subscribed = user.isSuperAdmin ? false : (await (await import("../access/entitlements.js")).getOrgEntitlements("client-chicagoshots")).canWrite === true;
   return getPaywallDecision({id:"db:project-intelligence-entitlement",canManageAccess:user.isSuperAdmin,subscriptionActive:subscribed}).canWrite;
  })(); let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([operation,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ProjectIntelligenceError("PROJECT_INTELLIGENCE_AUTHORITY_UNAVAILABLE")),3000);})]); } finally {clearTimeout(timer);}
 }
 function failure(error: unknown, reply: FastifyReply) {
  headers(reply); const code = String((error as {code?:unknown})?.code || ""), status = (error as {statusCode?:number})?.statusCode;
  if (error instanceof z.ZodError) error = new ProjectIntelligenceError("PROJECT_INTELLIGENCE_INPUT",400);
  else if (/^(?:BUSINESS_|INVALID_BUSINESS_SCOPE|PROJECT_BOOKING_)/u.test(code)) error = new ProjectIntelligenceError(status===403?"PROJECT_INTELLIGENCE_AUTHORITY":status===409?"PROJECT_INTELLIGENCE_CONFLICT":"PROJECT_INTELLIGENCE_UNAVAILABLE",status===403?403:status===409?409:503);
  if (error instanceof ProjectIntelligenceError) return reply.code(error.statusCode).send({ok:false,code:error.code,error:error.message});
  return reply.code(503).send({ok:false,code:"PROJECT_INTELLIGENCE_UNAVAILABLE",error:"Project analysis could not be verified. Your saved brief was preserved."});
 }
 async function context(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
  headers(reply);
  if(mutation && (typeof request.headers.origin!=="string" || !origins.includes(request.headers.origin) || request.headers["sec-fetch-site"]==="cross-site" || !/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"]||"").toLowerCase()))) fail("PROJECT_INTELLIGENCE_AUTHORITY",403);
  const original=authorize(request,reply); if(!original)return null; const trusted=structuredClone(original),scope=bindBusinessRequest(request,trusted),tenantId=selectedBusinessTenant(scope);
  if(tenantId!=="client-chicagoshots" || request.headers["x-phantomforce-business"]!==tenantId || !trusted.userId || !trusted.authSessionId || trusted.id!=="db:"+trusted.authSessionId)fail("PROJECT_INTELLIGENCE_AUTHORITY",403);
  for(const carrier of [request.query,request.body,request.params])if(carrier&&typeof carrier==="object"&&!Array.isArray(carrier))delete(carrier as Record<string,unknown>).tenant_id;
  const actor:ProjectIntelligenceActor=Object.freeze({tenantId,userId:trusted.userId,authSessionId:trusted.authSessionId});
  const fresh=async()=>{const current=await load(actor.authSessionId),roles=current?.memberships?.filter(m=>m.orgId===actor.tenantId)||[];
   if(!current||current.id!=="db:"+actor.authSessionId||current.userId!==actor.userId||current.authSessionId!==actor.authSessionId||roles.length!==1||!["owner","admin"].includes(roles[0]!.role))fail("PROJECT_INTELLIGENCE_AUTHORITY",403);};
  const manage=async()=>{await fresh();const allowed=canWrite?await canWrite(actor):await writable(actor.userId);await fresh();return allowed;};
  const canManage=await manage();if(mutation&&!canManage)fail("PROJECT_INTELLIGENCE_AUTHORITY",403);
  const authority=async()=>{await fresh();if(await manage()!==canManage||mutation&&!canManage)fail("PROJECT_INTELLIGENCE_AUTHORITY",403);};
  const store=createProjectIntelligenceStore({root:options.root,encryption:options.encryption,now,authorize:async(target,operation)=>{if(!target||target.tenantId!==actor.tenantId||target.userId!==actor.userId||target.authSessionId!==actor.authSessionId)return false;await fresh();return operation==="read"||await manage();}});
  const source=createProjectIntelligenceSource({root:options.projectRoot,encryption:options.encryption,now,loadCurrentSession:load,authorize:async target=>{if(target.tenantId!==actor.tenantId||target.userId!==actor.userId||target.authSessionId!==actor.authSessionId)return false;await fresh();return true;}});
  return {actor,canManage,authority,service:createProjectIntelligenceService({store,source,provider,now})};
 }
 const onSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{const saved=responses.get(request);if(!saved)return payload;responses.delete(request);
  try{const fence=await saved.service.prepareViewFence(saved.value);await saved.authority();fence.assertCurrent();return saved.json;}catch(error){const status=(error as {statusCode?:number})?.statusCode===403?403:409;reply.code(status).header("content-type","application/json; charset=utf-8");reply.removeHeader("content-length");return JSON.stringify({ok:false,code:status===403?"PROJECT_INTELLIGENCE_AUTHORITY":"PROJECT_INTELLIGENCE_VIEW_CHANGED",error:status===403?"Current access is required.":"This analysis view changed. Check the same original request again."});}};
 const route=(mutation:boolean)=>async(request:FastifyRequest,reply:FastifyReply)=>{try{const ctx=await context(request,reply,mutation);if(!ctx)return reply;empty.parse(request.query);const id=z.object({id:ProjectOpaque}).strict().parse(request.params).id;
  const value=mutation?await ctx.service.analyze(ctx.actor,id,ProjectIntelligenceAnalyzeSchema.parse(request.body)):await ctx.service.get(ctx.actor,id),body={ok:true,tenant_id:ctx.actor.tenantId,canManage:ctx.canManage,...value};
  responses.set(request,{service:ctx.service,value,json:JSON.stringify(body),authority:ctx.authority});return body;
 }catch(error){return failure(error,reply);}};
 app.get(PROJECT_INTELLIGENCE_PATH+"/submissions/:id",{logLevel:"silent",onSend},route(false));
 app.post(PROJECT_INTELLIGENCE_PATH+"/submissions/:id/analyze",{logLevel:"silent",onSend,bodyLimit:4096},route(true));
}
