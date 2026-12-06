/** Current-session workforce HTTP boundary. Fixed workflow wakes cannot invoke
 * arbitrary automation jobs, provider sync, or an external action executor. */
import type { FastifyInstance,FastifyReply,FastifyRequest } from "fastify";
import { z } from "zod";
import { ActionSchema } from "@phantomforce/contracts";
import { requireAccessSession,type AccessSession } from "../access/session.js";
import { bindBusinessRequest,selectedBusinessTenant } from "../business-workspaces/business-scope.js";
import { readHostedIntakeWorkflowSubmission,prepareHostedIntakeSubmissionViewFence,validWorkspaceIntakeTenant } from "../business-workspaces/workspace-intake-store.js";
import { createWorkforceAuthority,workforceActorFromSession,type WorkforceActor,type WorkforceAuthority } from "./workforce-authority.js";
import { decideAllSafeWorkActions,decideWorkAction,decideHostedIntakeFollowupTask,listWorkGraphTasks,getWorkGraphTask,decideOrdinaryWorkGraphTask,listHostedIntakeFollowups,getWorkGraphDocument,getWorkGraphHeartbeat,proposeWorkAction,publicWorkGraphAction,prepareWorkGraphViewFence,type WorkGraphAction } from "./work-graph.js";
import { HostedIntakeEnableInput,HostedIntakePauseInput,HostedIntakeRunInput } from "./hosted-intake-workflows-store.js";
import { projectHostedIntakeWorkflowRun } from "./hosted-intake-workflows-service.js";

type Guard={assertCurrent():void};
export type WorkforceWorkflowService={status(actor:WorkforceActor):Promise<object>;enable(actor:WorkforceActor,input:z.infer<typeof HostedIntakeEnableInput>):Promise<object>;pause(actor:WorkforceActor,input:z.infer<typeof HostedIntakePauseInput>):Promise<object>;run(actor:WorkforceActor,input:z.infer<typeof HostedIntakeRunInput>):Promise<object>;activity(actor:WorkforceActor,input:{days:number}):Promise<object>;receipts(actor:WorkforceActor):Promise<object>;prepareViewFence(view:object):Guard|Promise<Guard>};
export type WorkforceRouteOptions={authority?:WorkforceAuthority;workflowService?:WorkforceWorkflowService;authorize?:(request:FastifyRequest,reply:FastifyReply)=>AccessSession|undefined;graphRoot?:string;intakeRoot?:string;allowedOrigins?:string[];maintenanceReady?:()=>boolean};
const truth=(actions:WorkGraphAction[])=>{const called=actions.some(action=>action.receipt?.artifactType==="provider_email_message"&&Boolean(action.receipt.providerReceipt?.messageId));return {provider_called:called,outbound_action_executed:called,public_exposure_changed:false};};
const positive=z.number().int().positive().safe(),scope=z.string().max(120).optional(),empty=z.object({}).strict(),actionId=z.object({actionId:z.string().uuid()}).strict();
const create=z.object({action:ActionSchema,idempotency_key:z.string().trim().min(1).max(180),correlation_id:z.string().trim().min(1).max(180).optional()}).strict();
const decision=z.object({decision:z.enum(["approve","reject"]),note:z.string().trim().max(1200).optional()}).strict();
const taskDecision=z.object({decision:z.enum(["handle","reopen"]),expectedRevision:positive,requestId:z.string().regex(/^[A-Za-z0-9_-]{43}$/u)}).strict(),taskId=z.object({taskId:z.string().uuid()}).strict();
const activityQuery=z.object({days:z.coerce.number().int().min(1).max(90).default(30)}).strict();
const list=z.object({type:z.string().trim().max(80).optional(),status:z.enum(["awaiting_approval","executing","verified_complete","blocked","failed","rejected"]).optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict();
const messages:Record<string,string>={WORKFORCE_INPUT:"Check the workforce request fields.",WORKFORCE_AUTHORITY:"Current workspace permission is required for this work.",WORKFORCE_UNAVAILABLE:"Current workforce access could not be verified.",WORKFORCE_NOT_FOUND:"This work or its original source is unavailable.",WORKFORCE_STORAGE:"Saved work could not be verified. Existing data was preserved.",WORKFORCE_CHANGED:"This work changed. Refresh before continuing."};
function errorView(error:unknown){
  if(error instanceof z.ZodError)return {status:400,body:{ok:false,code:"WORKFORCE_INPUT",error:messages.WORKFORCE_INPUT}};
  const raw=error as {code?:unknown;statusCode?:unknown},code=typeof raw?.code==="string"?raw.code:"";
  const mapped=/AUTHORITY|MEMBERSHIP|SCOPE|BUSINESS_SCOPE/u.test(code)?"WORKFORCE_AUTHORITY":/NOT_FOUND/u.test(code)?"WORKFORCE_NOT_FOUND":/INPUT/u.test(code)?"WORKFORCE_INPUT":/CONFLICT|CHANGED|DEFINITION|SOURCE/u.test(code)?"WORKFORCE_CHANGED":/UNAVAILABLE/u.test(code)?"WORKFORCE_UNAVAILABLE":"WORKFORCE_STORAGE";
  const status=typeof raw?.statusCode==="number"&&[400,401,403,404,409,429,503].includes(raw.statusCode)?raw.statusCode:mapped==="WORKFORCE_AUTHORITY"?403:503;
  return {status,body:{ok:false,code:mapped,error:messages[mapped]}};
}
export function registerWorkforceRoutes(app:FastifyInstance,options:WorkforceRouteOptions={}){
  const authority=options.authority||createWorkforceAuthority(),authenticate=options.authorize||requireAccessSession,graphRoot=options.graphRoot,intakeRoot=options.intakeRoot,service=options.workflowService,maintenanceReady=options.maintenanceReady||(()=>true),origins=Object.freeze([...(options.allowedOrigins||["https://app.phantomforce.online","https://admin.phantomforce.online"])]);
  type Context={actor:WorkforceActor;canManage:boolean;admit():Promise<void>;assertCurrent():void};
  const frames=new WeakMap<FastifyRequest,{ctx:Context;guards:Guard[]}>();
  async function context(request:FastifyRequest,reply:FastifyReply,mode:"read"|"manage"){
    reply.header("cache-control","private, no-store").header("pragma","no-cache").header("x-content-type-options","nosniff");
    if(request.method!=="GET"&&(typeof request.headers.origin!=="string"||!origins.includes(request.headers.origin)||request.headers["sec-fetch-site"]==="cross-site"||!/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"]||"").toLowerCase())))throw Object.assign(new Error(),{code:"WORKFORCE_AUTHORITY",statusCode:403});
    const original=authenticate(request,reply);if(!original)return null;
    if(!validWorkspaceIntakeTenant(request.headers["x-phantomforce-business"]))throw Object.assign(new Error(),{code:"WORKFORCE_INPUT",statusCode:400});
    const scoped=bindBusinessRequest(request,structuredClone(original)),tenantId=selectedBusinessTenant(scoped),actor=workforceActorFromSession(scoped,tenantId),lease=await authority.interactive(actor,mode),requiresMaintenance=request.method!=="GET"&&!request.url.split("?")[0].endsWith("/workflows/intake-review/pause");
    const ready=()=>{if(requiresMaintenance&&!maintenanceReady())throw Object.assign(new Error(),{code:"WORKFORCE_UNAVAILABLE",statusCode:503});};ready();
    return {actor,canManage:lease.canManage,async admit(){ready();await lease.authorize();ready();lease.assertCurrent();},assertCurrent(){ready();lease.assertCurrent();}} satisfies Context;
  }
  function fields(request:FastifyRequest,ctx:Context,value:unknown){const result={...((value&&typeof value==="object"&&!Array.isArray(value)?value:{}) as Record<string,unknown>)};
    if(result.tenant_id!==undefined&&result.tenant_id!==ctx.actor.tenantId)throw Object.assign(new Error(),{code:"WORKFORCE_AUTHORITY",statusCode:403});delete result.tenant_id;return result;}
  const onSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{const frame=frames.get(request);if(!frame)return payload;
    try{await frame.ctx.admit();frame.ctx.assertCurrent();for(const guard of frame.guards)guard.assertCurrent();return payload;}
    catch(error){const failure=errorView(error);reply.code(failure.status).type("application/json; charset=utf-8");return JSON.stringify(failure.body);}};
  const readOptions={logLevel:"silent" as const,onSend},postOptions={...readOptions,bodyLimit:16384};
  type Outcome={body:object;guards:Guard[]};
  const route=(mode:"read"|"manage",handler:(ctx:Context,request:FastifyRequest)=>Promise<Outcome>)=>async(request:FastifyRequest,reply:FastifyReply)=>{
    try{const ctx=await context(request,reply,mode);if(!ctx)return reply;const outcome=await handler(ctx,request);await ctx.admit();for(const guard of outcome.guards)guard.assertCurrent();frames.set(request,{ctx,guards:outcome.guards});return outcome.body;}
    catch(error){const failure=errorView(error);return reply.code(failure.status).send(failure.body);}};
  const graphAccess=(ctx:Context)=>({admit:ctx.admit,assertCurrent:ctx.assertCurrent});
  app.get("/api/workforce/heartbeat",readOptions,route("read",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.query));const heartbeat=await getWorkGraphHeartbeat(ctx.actor.tenantId,ctx.actor.userId,graphRoot,graphAccess(ctx));
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,heartbeat,execution:{internal_actions:"enabled",verification:"read_back_required",external_actions:"connector_gated"},...truth([...heartbeat.needsYou,...heartbeat.inMotion,...heartbeat.verified,...heartbeat.blocked])},guards:[await prepareWorkGraphViewFence(heartbeat)]};}));
  app.get("/api/workforce/actions",readOptions,route("read",async(ctx,request)=>{
    const query=list.parse(fields(request,ctx,request.query)),document=await getWorkGraphDocument(ctx.actor.tenantId,ctx.actor.userId,graphRoot,graphAccess(ctx)),matching=document.actions.filter(action=>!query.type||action.type===query.type).filter(action=>!query.status||action.status===query.status).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,actions:matching.slice(0,query.limit).map(publicWorkGraphAction),total:matching.length,document_version:document.version,checksum:document.checksum,generated_at:new Date().toISOString(),...truth(matching)},guards:[await prepareWorkGraphViewFence(document)]};}));
  app.get("/api/workforce/actions/:actionId",readOptions,route("read",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.query));const id=actionId.parse(request.params).actionId,document=await getWorkGraphDocument(ctx.actor.tenantId,ctx.actor.userId,graphRoot,graphAccess(ctx)),action=document.actions.find(row=>row.id===id);
    if(!action)throw Object.assign(new Error(),{code:"WORKFORCE_NOT_FOUND",statusCode:404});
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,action:publicWorkGraphAction(action),audit:document.audit.filter(row=>row.actionId===id),...truth([action])},guards:[await prepareWorkGraphViewFence(document)]};}));
  app.post("/api/workforce/actions",postOptions,route("manage",async(ctx,request)=>{
    const body=create.parse(fields(request,ctx,request.body)),result=await proposeWorkAction({tenantId:ctx.actor.tenantId,actor:ctx.actor.userId,action:body.action,idempotencyKey:body.idempotency_key,correlationId:body.correlation_id,root:graphRoot,...graphAccess(ctx)});
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,action:publicWorkGraphAction(result.result.action),replayed:result.result.replayed,execution_implemented:true,...truth([result.result.action])},guards:[await prepareWorkGraphViewFence(result)]};}));
  app.post("/api/workforce/actions/:actionId/decision",postOptions,route("manage",async(ctx,request)=>{
    const body=decision.parse(fields(request,ctx,request.body)),id=actionId.parse(request.params).actionId,before=await getWorkGraphDocument(ctx.actor.tenantId,ctx.actor.userId,graphRoot,graphAccess(ctx)),target=before.actions.find(row=>row.id===id);
    let sourceGuard:Guard|undefined;
    const meta=target?.type==="intake.review"?target.metadata?.hostedIntakeFollowup:undefined;
    if(meta){const source=await readHostedIntakeWorkflowSubmission({tenantId:ctx.actor.tenantId,formId:meta.formId,submissionId:meta.submissionId,contentHash:meta.sourceDigest},{root:intakeRoot,authorize:async()=>{await ctx.admit();return true;}});sourceGuard=await prepareHostedIntakeSubmissionViewFence(source);}
    const result=await decideWorkAction({tenantId:ctx.actor.tenantId,actor:ctx.actor.userId,actionId:id,decision:body.decision,note:body.note,root:graphRoot,admit:ctx.admit,assertCurrent(){ctx.assertCurrent();sourceGuard?.assertCurrent();},...(meta?{expectedHostedSource:{formId:meta.formId,submissionId:meta.submissionId,sourceDigest:meta.sourceDigest}}:{})});
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,action:publicWorkGraphAction(result.result.action),replayed:result.result.replayed,execution_implemented:true,...truth([result.result.action])},guards:[await prepareWorkGraphViewFence(result),...(sourceGuard?[sourceGuard]:[])]};}));
  app.post("/api/workforce/actions/decide-all-safe",postOptions,route("manage",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.body));const result=await decideAllSafeWorkActions({tenantId:ctx.actor.tenantId,actor:ctx.actor.userId,root:graphRoot,...graphAccess(ctx)});
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,completed:result.result.completed.map(publicWorkGraphAction),skipped_external:result.result.skippedExternal,execution_implemented:true,...truth(result.result.completed)},guards:[await prepareWorkGraphViewFence(result)]};}));
  app.get("/api/workforce/tasks",readOptions,route("read",async(ctx,request)=>{
    const query=z.object({status:z.enum(["all","open","done"]).default("all")}).strict().parse(fields(request,ctx,request.query)),result=await listWorkGraphTasks({tenantId:ctx.actor.tenantId,actorId:ctx.actor.userId,canManage:ctx.canManage,status:query.status,root:graphRoot,...graphAccess(ctx)});
    const {tenantId,...body}=result;return {body:{ok:true,tenant_id:tenantId,...body},guards:[await prepareWorkGraphViewFence(result)]};}));
  app.get("/api/workforce/tasks/:taskId",readOptions,route("read",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.query));const id=taskId.parse(request.params).taskId,result=await getWorkGraphTask({tenantId:ctx.actor.tenantId,actorId:ctx.actor.userId,taskId:id,canManage:ctx.canManage,root:graphRoot,...graphAccess(ctx)});
    const {tenantId,...body}=result;return {body:{ok:true,tenant_id:tenantId,...body},guards:[await prepareWorkGraphViewFence(result)]};}));
  app.post("/api/workforce/tasks/:taskId/status",postOptions,route("manage",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.query));const body=taskDecision.parse(fields(request,ctx,request.body)),id=taskId.parse(request.params).taskId,result=await decideOrdinaryWorkGraphTask({tenantId:ctx.actor.tenantId,actorId:ctx.actor.userId,taskId:id,...body,root:graphRoot,...graphAccess(ctx)});
    const {tenantId,...view}=result;return {body:{ok:true,tenant_id:tenantId,...view},guards:[await prepareWorkGraphViewFence(result)]};}));
  app.post("/api/workforce/tasks/:taskId/decision",postOptions,route("manage",async(ctx,request)=>{
    const body=taskDecision.parse(fields(request,ctx,request.body)),id=taskId.parse(request.params).taskId,
      runs=await listHostedIntakeFollowups({tenantId:ctx.actor.tenantId,root:graphRoot,...graphAccess(ctx)}),target=runs.find(row=>row.taskId===id);
    if(!target)throw Object.assign(new Error(),{code:"WORKFORCE_NOT_FOUND",statusCode:404});
    const expectedHostedSource={formId:target.formId,submissionId:target.submissionId,sourceDigest:target.sourceDigest},
      source=await readHostedIntakeWorkflowSubmission({tenantId:ctx.actor.tenantId,formId:target.formId,submissionId:target.submissionId,contentHash:target.sourceDigest},{root:intakeRoot,authorize:async()=>{await ctx.admit();return true;}}),
      sourceGuard=await prepareHostedIntakeSubmissionViewFence(source),result=await decideHostedIntakeFollowupTask({tenantId:ctx.actor.tenantId,actorId:ctx.actor.userId,taskId:id,...body,expectedHostedSource,root:graphRoot,admit:ctx.admit,assertCurrent(){ctx.assertCurrent();sourceGuard.assertCurrent();}}),
      receipt=result.decision;
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,taskLifecycleVersion:1,run:projectHostedIntakeWorkflowRun(result.run),
      decision:{requestId:receipt.requestId,decision:receipt.decision,receiptId:receipt.receiptId,taskRevision:receipt.taskRevision,recordedAt:receipt.recordedAt},replayed:result.replayed,externalSend:false},
      guards:[await prepareWorkGraphViewFence(result),sourceGuard]};}));
  app.get("/api/workforce/actions/:actionId/source",readOptions,route("manage",async(ctx,request)=>{
    empty.parse(fields(request,ctx,request.query));const id=actionId.parse(request.params).actionId,document=await getWorkGraphDocument(ctx.actor.tenantId,ctx.actor.userId,graphRoot,graphAccess(ctx)),action=document.actions.find(row=>row.id===id),meta=action?.metadata?.hostedIntakeFollowup;
    if(!meta)throw Object.assign(new Error(),{code:"WORKFORCE_NOT_FOUND",statusCode:404});
    const source=await readHostedIntakeWorkflowSubmission({tenantId:ctx.actor.tenantId,formId:meta.formId,submissionId:meta.submissionId,contentHash:meta.sourceDigest},{root:intakeRoot,authorize:async()=>{await ctx.admit();return true;}});
    return {body:{ok:true,tenant_id:ctx.actor.tenantId,actionId:id,source,externalSend:false},guards:[await prepareWorkGraphViewFence(document),await prepareHostedIntakeSubmissionViewFence(source)]};}));
  const workflow="/api/workforce/workflows/intake-review";
  if(service){
    app.get(workflow,readOptions,route("read",async(ctx,request)=>{empty.parse(fields(request,ctx,request.query));const body=await service.status(ctx.actor);return {body,guards:[await service.prepareViewFence(body)]};}));
    app.get(workflow+"/receipts",readOptions,route("read",async(ctx,request)=>{empty.parse(fields(request,ctx,request.query));const body=await service.receipts(ctx.actor);return {body,guards:[await service.prepareViewFence(body)]};}));
    app.get(workflow+"/activity",readOptions,route("read",async(ctx,request)=>{const input=activityQuery.parse(fields(request,ctx,request.query)),body=await service.activity(ctx.actor,input);return {body,guards:[await service.prepareViewFence(body)]};}));
    for(const [path,schema,method] of [["enable",HostedIntakeEnableInput,service.enable],["pause",HostedIntakePauseInput,service.pause],["run",HostedIntakeRunInput,service.run]] as const){
      app.post(workflow+"/"+path,postOptions,route("manage",async(ctx,request)=>{const input=schema.parse(fields(request,ctx,request.body)),body=await(method as (actor:WorkforceActor,fields:unknown)=>Promise<object>)(ctx.actor,input);return {body,guards:[await service.prepareViewFence(body)]};}));
    }
  }
}
