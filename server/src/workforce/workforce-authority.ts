/** Current authority for interactive work and explicitly enabled internal rules.
 * A standing rule uses its enabling user's current membership, never a borrowed
 * human login or a browser-supplied role. Missing DB authority fails closed. */
import { z } from "zod";
import type { AccessSession } from "../access/session.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { validWorkspaceIntakeTenant } from "../business-workspaces/workspace-intake-store.js";

const reference=z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u),tenant=z.string().refine(validWorkspaceIntakeTenant);
export const WorkforceActorSchema=z.object({tenantId:tenant,userId:reference,authSessionId:reference.min(16)}).strict();
export type WorkforceActor=z.infer<typeof WorkforceActorSchema>;
export type WorkforceEnablingUser={userId:string;tenantId:string;role:string;canWrite:boolean};
export type WorkforceAuthorityOptions={loadLogin?:(authSessionId:string)=>Promise<AccessSession|undefined>;loadEnablingUser?:(userId:string,tenantId:string)=>Promise<WorkforceEnablingUser|undefined>;now?:()=>number};
export type WorkforceInteractiveLease=Readonly<{actorId:string;canManage:boolean;authorize():Promise<boolean>;assertCurrent():void}>;
export class WorkforceAuthorityError extends Error {
  constructor(public readonly code:"WORKFORCE_AUTHORITY"|"WORKFORCE_UNAVAILABLE"="WORKFORCE_AUTHORITY",public readonly statusCode=code==="WORKFORCE_AUTHORITY"?403:503){super(code==="WORKFORCE_AUTHORITY"?"Current workspace permission is required for this work.":"Current workforce authority could not be verified.");this.name="WorkforceAuthorityError";}
}
const fail=(unavailable=false):never=>{throw new WorkforceAuthorityError(unavailable?"WORKFORCE_UNAVAILABLE":"WORKFORCE_AUTHORITY");};
async function loadEnablingUser(userId:string,tenantId:string):Promise<WorkforceEnablingUser|undefined>{
  const {prisma}=await import("../access/prisma-runtime.js");if(!prisma)return fail(true);
  const user=await prisma.user.findUnique({where:{id:userId},select:{id:true,memberships:{where:{orgId:tenantId},select:{orgId:true,role:true,org:{select:{clientAccess:{select:{accessStatus:true}}}}}}}});
  if(!user||user.memberships.length!==1)return undefined;
  const membership=user.memberships[0];if(!["owner","admin"].includes(membership.role))return undefined;
  const {getOrgEntitlements}=await import("../access/entitlements.js"),entitlements=await getOrgEntitlements(tenantId);
  return {userId:user.id,tenantId:membership.orgId,role:membership.role,canWrite:entitlements.canWrite===true&&(!membership.org.clientAccess||membership.org.clientAccess.accessStatus==="active")};
}
export function workforceActorFromSession(session:AccessSession,tenantId:string):WorkforceActor{
  const parsed=WorkforceActorSchema.safeParse({tenantId,userId:session.userId,authSessionId:session.authSessionId});
  if(!parsed.success||session.id!=="db:"+parsed.data.authSessionId)return fail();return Object.freeze(parsed.data);
}
export function createWorkforceAuthority(options:WorkforceAuthorityOptions={}){
  const loginReader=options.loadLogin||loadCurrentGmailMailboxSession,userReader=options.loadEnablingUser||loadEnablingUser,clock=options.now||Date.now;
  function at(){const value=clock();if(!Number.isSafeInteger(value)||value<=0)fail(true);return value;}
  async function bounded<T>(work:()=>Promise<T>):Promise<T>{let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([Promise.resolve().then(work),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new WorkforceAuthorityError("WORKFORCE_UNAVAILABLE")),3000);})]);}
    catch(error){if(error instanceof WorkforceAuthorityError)throw error;return fail(true);}finally{clearTimeout(timer);}
  }
  async function currentUser(userId:string,tenantId:string){const value=await bounded(()=>userReader(userId,tenantId));return value?structuredClone(value):undefined;}
  async function checkInteractive(actor:WorkforceActor,mode:"read"|"manage"){
    const raw=await bounded(()=>loginReader(actor.authSessionId)),session=raw?structuredClone(raw):undefined;
    if(!session||session.id!=="db:"+actor.authSessionId||session.authSessionId!==actor.authSessionId||session.userId!==actor.userId)return fail();
    if(!Array.isArray(session.memberships))return fail();
    const rows=session.memberships.filter(row=>row.orgId===actor.tenantId),role=rows.length===1?rows[0].role:"";
    if(!["owner","admin","member","client"].includes(role))fail();let canManage=role==="owner"||role==="admin";
    if(canManage){const user=await currentUser(actor.userId,actor.tenantId);canManage=Boolean(user&&user.userId===actor.userId&&user.tenantId===actor.tenantId&&["owner","admin"].includes(user.role)&&user.canWrite===true);}
    if(mode==="manage"&&!canManage)fail();return canManage;
  }
  async function interactive(input:WorkforceActor,mode:"read"|"manage"):Promise<WorkforceInteractiveLease>{
    const checked=WorkforceActorSchema.safeParse(structuredClone(input));if(!checked.success||!["read","manage"].includes(mode))return fail();const actor=Object.freeze(checked.data),action=mode;
    const canManage=await checkInteractive(actor,action);let refreshedAt=at(),highWater=refreshedAt,deadline=performance.now()+30000;
    const lease=Object.freeze({actorId:actor.userId,canManage,async authorize(){const next=await checkInteractive(actor,action);if(next!==canManage)fail();const current=at();if(current<highWater)fail();refreshedAt=current;highWater=current;deadline=performance.now()+30000;return true;},assertCurrent(){const current=at();if(current<highWater||current>=refreshedAt+30000||performance.now()>=deadline)fail();highWater=current;}});
    lease.assertCurrent();return lease;
  }
  async function standing(input:{tenantId:string;actorId:string}):Promise<boolean>{
    const checked=z.object({tenantId:tenant,actorId:reference}).strict().safeParse(structuredClone(input));if(!checked.success)return fail();const target=Object.freeze(checked.data),user=await currentUser(target.actorId,target.tenantId);
    return Boolean(user&&user.userId===target.actorId&&user.tenantId===target.tenantId&&["owner","admin"].includes(user.role)&&user.canWrite===true);
  }
  return Object.freeze({interactive,standing});
}
export type WorkforceAuthority=ReturnType<typeof createWorkforceAuthority>;
