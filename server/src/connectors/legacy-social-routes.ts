/** Generic OAuth callbacks relay only. Code exchange requires the original
 * authenticated application login, workspace and one-use server attempt. */
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAccessSession, type AccessSession } from "../access/session.js";
import { bindBusinessRequest, selectedBusinessTenant, validBusinessTenant } from "../business-workspaces/business-scope.js";
import { legacySocialActorFromSession, type LegacySocialActor } from "./legacy-social-authority.js";
import type { LegacySocialService } from "./legacy-social-service.js";

const prefix="/phantom-ai/ops/social-oauth", analytics="/phantom-ai/ops/social-analytics";
const opaque=z.string().regex(/^[A-Za-z0-9_-]{43}$/u),version=z.literal(1),platform=z.enum(["youtube","facebook","instagram","tiktok","x","linkedin","pinterest"]);
const complete=z.object({attemptId:opaque,attemptVersion:version,state:opaque,code:z.string().regex(/^[\x21-\x7e]{1,8192}$/u)}).strict();
const genericPlatform=z.enum(["tiktok","x","linkedin","pinterest"]),revision=z.number().int().positive().safe();
const start=z.object({platform:genericPlatform,intent:z.enum(["add","reconnect"]),connectionId:opaque.optional(),expectedRevision:revision.optional(),requestId:opaque}).strict()
  .refine(value=>value.intent==="reconnect"?Boolean(value.connectionId&&value.expectedRevision):value.connectionId===undefined&&value.expectedRevision===undefined);
const target=z.object({platform:genericPlatform,connectionId:opaque,expectedRevision:revision}).strict();
const setup=z.object({platform,clientId:z.string().trim().max(2000).optional().default(""),clientSecret:z.string().trim().max(4000).optional().default(""),redirectUri:z.string().trim().max(2000).optional().default("")}).strict();
type Options={service:LegacySocialService;authorize?:(request:FastifyRequest,reply:FastifyReply)=>AccessSession|undefined;allowedOrigins?:string[]};
export type LegacySocialResponseFence=ReturnType<LegacySocialService["prepareViewFence"]>;
const messages:Record<string,string>={SOCIAL_INPUT:"Check the social connection request fields.",SOCIAL_AUTHORITY:"Current workspace administrator access is required for this operation.",SOCIAL_NOT_FOUND:"This social authorization is unavailable to your current login.",SOCIAL_CONFIGURATION:"Secure provider application setup is required before sign-in.",SOCIAL_NATIVE_CONNECTION_REQUIRED:"Use this workspace's native account connection.",SOCIAL_PROVIDER_REJECTED:"The provider could not verify this request. Check saved status before starting again.",SOCIAL_TIMEOUT:"The provider request timed out. Check saved status before starting again.",SOCIAL_UNAVAILABLE:"The social connection could not be verified. Refresh its saved status.",SOCIAL_STORAGE:"Private social storage needs controlled review.",SOCIAL_CONNECTION_CHANGED:"This social connection changed. Refresh before continuing.",SOCIAL_FRESH_AUTHORIZATION_REQUIRED:"Start a fresh sign-in. An accepted authorization code is never replayed."};
Object.assign(messages, {
  SOCIAL_ACCOUNT_CAPACITY:"This platform has 16 saved or pending accounts. Finish or cancel an unused sign-in first.",
  SOCIAL_ACCOUNT_ALREADY_CONNECTED:"This account is already saved in the workspace. Use its Reconnect control.",
  SOCIAL_ACCOUNT_BUSY:"This account already has an unfinished sign-in. Check its saved status first.",
  SOCIAL_ACCOUNT_SELECTION_REQUIRED:"Choose an explicit saved account before continuing.",
  SOCIAL_ACCOUNT_CONTEXT_REVIEW_REQUIRED:"The original provider app could not be verified. The workspace owner needs to review this saved connection.",
  SOCIAL_ACCOUNT_CONTEXT_CHANGED:"The original provider app changed. Review this saved connection before signing in again.",
  SOCIAL_ACCOUNT_MISMATCH:"Sign in to the account shown for this reconnect. The saved account was preserved.",
  SOCIAL_ACCOUNT_MIGRATION_REQUIRED:"Private social storage requires the controlled account migration before changes can continue.",
  SOCIAL_IDENTITY_UNVERIFIED:"The provider did not return a verified account ID. Existing accounts were preserved.",
  SOCIAL_ORGANIZATION_UNAVAILABLE:"LinkedIn could not verify current administrator access to this organization.",
  SOCIAL_ORGANIZATION_LIMIT:"LinkedIn returned more organizations than this sign-in can verify. Review organization access before trying again.",
  SOCIAL_TOKEN_EXPIRED:"The saved authorization expired. Start a fresh sign-in.",
  SOCIAL_ANALYTICS_PERMISSION_REQUIRED:"This saved account has not granted the analytics permission required for this request."
});
function errorView(error:unknown) {
  if(error instanceof z.ZodError)return {status:400,body:{ok:false,code:"SOCIAL_INPUT",error:messages.SOCIAL_INPUT}};
  if(["INVALID_BUSINESS_SCOPE","BUSINESS_MEMBERSHIP_REQUIRED","BUSINESS_SCOPE_MISMATCH"].includes(String((error as {code?:unknown})?.code)))return {status:403,body:{ok:false,code:"SOCIAL_AUTHORITY",error:messages.SOCIAL_AUTHORITY}};
  const raw=error as {code?:unknown;statusCode?:unknown},known=typeof raw?.code==="string"&&/^SOCIAL_[A-Z_]{1,80}$/u.test(raw.code);
  let code=known?raw.code as string:"SOCIAL_UNAVAILABLE";
  if(code==="SOCIAL_ATTEMPT_UNAVAILABLE")code="SOCIAL_NOT_FOUND";
  else if(["SOCIAL_CONFLICT","SOCIAL_APP_CHANGED"].includes(code))code="SOCIAL_CONNECTION_CHANGED";
  else if(!Object.hasOwn(messages,code))code="SOCIAL_STORAGE";
  const status=known&&typeof raw.statusCode==="number"&&[400,401,403,404,409,429,502,503].includes(raw.statusCode)?raw.statusCode:503;
  return {status,body:{ok:false,code,error:messages[code]}};
}
export async function finalizeLegacySocialResponse(frame:LegacySocialResponseFence|undefined,reply:FastifyReply,payload:unknown) {
  if(!frame)return payload;
  try {await frame.authorize();frame.assertCurrent();return payload;}
  catch(error){const failure=errorView(error);reply.code(failure.status).type("application/json; charset=utf-8");return JSON.stringify(failure.body);}
}
export function registerLegacySocialRoutes(app:FastifyInstance,options:Options) {
  const origins=options.allowedOrigins||["https://app.phantomforce.online","https://admin.phantomforce.online"],frames=new WeakMap<FastifyRequest,LegacySocialResponseFence>();
  function context(request:FastifyRequest,reply:FastifyReply,mutation:boolean):LegacySocialActor|null {
    reply.header("cache-control","private, no-store").header("pragma","no-cache").header("x-content-type-options","nosniff");
    if(mutation&&(typeof request.headers.origin!=="string"||!origins.includes(request.headers.origin)||request.headers["sec-fetch-site"]==="cross-site"||!/^application\/json(?:\s*;|$)/u.test(String(request.headers["content-type"]||"").toLowerCase()))) {reply.code(403).send({ok:false,code:"SOCIAL_AUTHORITY",error:"Use the signed-in application to change social connections."});return null;}
    const session=(options.authorize||requireAccessSession)(request,reply);if(!session)return null;
    if(!validBusinessTenant(request.headers["x-phantomforce-business"])) {reply.code(400).send({ok:false,code:"SOCIAL_INPUT",error:"Choose an explicit business workspace."});return null;}
    const scoped=bindBusinessRequest(request,structuredClone(session)),tenantId=selectedBusinessTenant(scoped);
    // The authenticated request selector owns scope; legacy browser carriers
    // cannot select a second business after binding.
    for(const carrier of [request.query,request.body])if(carrier&&typeof carrier==="object"&&!Array.isArray(carrier))delete(carrier as Record<string,unknown>).tenant_id;
    return legacySocialActorFromSession(scoped,tenantId);
  }
  const finalSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{
    return finalizeLegacySocialResponse(frames.get(request),reply,payload);
  };
  const route=(mutation:boolean,handler:(actor:LegacySocialActor,request:FastifyRequest)=>Promise<object>)=>async(request:FastifyRequest,reply:FastifyReply)=>{
    try {const actor=context(request,reply,mutation);if(!actor)return reply;const result=await handler(actor,request);frames.set(request,options.service.prepareViewFence(actor,result));
      if((result as {attempt?:{phase?:string}}).attempt?.phase==="exchanging")reply.code(202);return result;
    }catch(error){const failure=errorView(error);return reply.code(failure.status).send(failure.body);}
  };
  const readOptions={logLevel:"silent" as const,onSend:finalSend},postOptions={...readOptions,bodyLimit:16384};
  const noQuery=(request:FastifyRequest)=>z.object({}).strict().parse(request.query);
  app.get(analytics+"/status",readOptions,route(false,async(actor,request)=>{noQuery(request);return options.service.status(actor);}));
  app.get(prefix+"/setup",readOptions,route(false,async(actor,request)=>{noQuery(request);return options.service.setup(actor);}));
  app.post(prefix+"/setup",postOptions,route(true,(actor,request)=>options.service.saveSetup(actor,setup.parse(request.body))));
  app.get(prefix+"/diagnostics",readOptions,route(false,async(actor,request)=>{noQuery(request);return options.service.diagnostics(actor);}));
  app.post(prefix+"/start",postOptions,route(true,(actor,request)=>options.service.start(actor,start.parse(request.body))));
  app.post(prefix+"/complete",postOptions,route(true,(actor,request)=>options.service.complete(actor,complete.parse(request.body))));
  const attemptPath=(request:FastifyRequest)=>z.object({attemptId:opaque}).strict().parse(request.params).attemptId;
  app.get(prefix+"/attempts/:attemptId",readOptions,route(false,(actor,request)=>{z.object({attemptVersion:z.coerce.number().refine(value=>value===1)}).strict().parse(request.query);return options.service.attempt(actor,attemptPath(request));}));
  app.post(prefix+"/attempts/:attemptId/cancel",postOptions,route(true,(actor,request)=>{z.object({attemptVersion:version}).strict().parse(request.body);return options.service.cancel(actor,attemptPath(request));}));
  app.post(prefix+"/attempts/:attemptId/organization",postOptions,route(true,(actor,request)=>options.service.organization(actor,{attemptId:attemptPath(request),...z.object({attemptVersion:version,selectionId:opaque,organizationId:z.string().regex(/^[0-9]{1,30}$/u)}).strict().parse(request.body)})));
  app.post(prefix+"/disconnect",postOptions,route(true,(actor,request)=>options.service.disconnect(actor,target.parse(request.body))));
  app.post(prefix+"/select-asset",postOptions,route(true,async actor=>options.service.rejectAssetSelection(actor)));
  app.post(analytics+"/sync",postOptions,route(true,(actor,request)=>options.service.sync(actor,target.parse(request.body))));
  app.get(analytics+"/insights",readOptions,route(false,async(actor,request)=>{noQuery(request);return options.service.insights(actor);}));
  app.get(prefix+"/callback",{logLevel:"silent"},async(_request,reply)=>{
    reply.header("cache-control","private, no-store").header("pragma","no-cache").header("referrer-policy","no-referrer").header("x-frame-options","DENY")
      .header("x-content-type-options","nosniff").header("cross-origin-opener-policy","unsafe-none")
      .header("content-security-policy","default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    try {const relay=readFileSync(new URL("../../../app/social-callback.html",import.meta.url),"utf8");if(relay.length>65536)throw Error();return reply.type("text/html; charset=utf-8").send(relay);}
    catch{return reply.code(503).type("text/plain; charset=utf-8").send("Secure sign-in relay is temporarily unavailable. Return to PhantomForce and start again.");}
  });
}
