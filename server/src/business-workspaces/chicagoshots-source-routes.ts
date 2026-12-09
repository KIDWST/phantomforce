import type{FastifyInstance,FastifyReply,FastifyRequest}from'fastify';
import{z}from'zod';
import{requireAccessSession,type AccessSession}from'../access/session.js';
import{bindBusinessRequest,selectedBusinessTenant}from'./business-scope.js';
import{createLegacySocialAuthority,legacySocialActorFromSession,type LegacySocialAuthority}from'../connectors/legacy-social-authority.js';
import{createChicagoShotsSources,ChicagoShotsSourceError,type ChicagoShotsSourcesOptions}from'./chicagoshots-sources.js';
export const CHICAGOSHOTS_SOURCES_PATH='/api/business-workspaces/chicagoshots-sources';
export function registerChicagoShotsSourceRoutes(app:FastifyInstance,options:ChicagoShotsSourcesOptions&{authorize?:(request:FastifyRequest,reply:FastifyReply)=>AccessSession|undefined;authority?:LegacySocialAuthority}={}){
 const sources=createChicagoShotsSources(options),authority=options.authority||createLegacySocialAuthority(),authorize=options.authorize||requireAccessSession,
  receipts=new WeakMap<FastifyRequest,{fresh:()=>Promise<void>;assertCurrent:()=>void;json:string}>();
 const query=z.object({offset:z.coerce.number().int().min(0).max(20000).default(0),limit:z.coerce.number().int().min(0).max(75).default(50),q:z.string().max(180).optional(),snapshot:z.string().regex(/^[a-f0-9]{64}$/u).optional()}).strict();
 const privacy=(reply:FastifyReply)=>reply.header('cache-control','private, no-store').header('pragma','no-cache').header('referrer-policy','no-referrer').header('x-content-type-options','nosniff');
 function failure(error:unknown,reply:FastifyReply){privacy(reply);const status=error instanceof z.ZodError?400:(error as{statusCode?:number})?.statusCode===403?403:error instanceof ChicagoShotsSourceError?error.statusCode:503;return reply.code(status).send({ok:false,code:status===400?'STUDIO_SOURCE_INPUT':status===403?'STUDIO_SOURCE_AUTHORITY':status===409?'STUDIO_SOURCE_CHANGED':'STUDIO_SOURCE_UNAVAILABLE',error:status===403?'Current workspace manager access is required.':'The saved Studio source could not be verified. Refresh to retry.'});}
 const onSend=async(request:FastifyRequest,reply:FastifyReply,payload:unknown)=>{const receipt=receipts.get(request);if(!receipt)return payload;receipts.delete(request);try{await receipt.fresh();receipt.assertCurrent();return receipt.json;}catch(error){const status=(error as{statusCode?:number})?.statusCode===403?403:409;reply.code(status).removeHeader('content-length');reply.header('content-type','application/json; charset=utf-8');return JSON.stringify({ok:false,code:status===403?'STUDIO_SOURCE_AUTHORITY':'STUDIO_SOURCE_CHANGED',error:'Current source and workspace access are required.'});}};
 for(const family of['contacts','deliverables'] as const)app.get(CHICAGOSHOTS_SOURCES_PATH+'/'+family,{logLevel:'silent',onSend},async(request,reply)=>{try{privacy(reply);const current=authorize(request,reply);if(!current)return reply;const captured=structuredClone(current),scope=bindBusinessRequest(request,captured),tenant=selectedBusinessTenant(scope);if(tenant!=='client-chicagoshots'||request.headers['x-phantomforce-business']!==tenant)throw new ChicagoShotsSourceError('STUDIO_SOURCE_AUTHORITY',403);
  for(const carrier of[request.query,request.params])if(carrier&&typeof carrier==='object')delete(carrier as Record<string,unknown>).tenant_id;
  const actor=legacySocialActorFromSession(captured,tenant);let lease=await authority.requireCurrent(actor,'manage');const fresh=async()=>{lease=await authority.requireCurrent(actor,'manage');authority.assertCurrent(lease,actor,'manage');};await fresh();
  const view=family==='contacts'?await sources.contacts(query.parse(request.query)):await sources.deliverables();if(family==='deliverables')z.object({}).strict().parse(request.query);await fresh();view.assertCurrent();const value={ok:true,tenant_id:tenant,canManage:true,...view.value};
  receipts.set(request,{fresh,assertCurrent:()=>{authority.assertCurrent(lease,actor,'manage');view.assertCurrent();},json:JSON.stringify(value)});return value;
 }catch(error){return failure(error,reply);}});
}
