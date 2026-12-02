/** Actual intake gates/proofs and current authority; private synthetic state. */
import assert from "node:assert/strict";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve,sep} from "node:path";
import {createWorkspaceIntake,patchWorkspaceIntake,submitWorkspaceIntake,workspaceIntakeDocumentPath,withHostedIntakeSource,assertHostedIntakeSourceProof,readHostedIntakeWorkflowSubmission,prepareHostedIntakeSubmissionViewFence} from "../src/business-workspaces/workspace-intake-store.js";
import {createWorkforceAuthority,type WorkforceActor} from "../src/workforce/workforce-authority.js";
import type {AccessSession} from "../src/access/session.js";

const root=await mkdtemp(join(tmpdir(),"pf-workforce-intake-authority-")),tenant="hot-flash-docs",peer="gridiron-queens",now=Date.now(),options={root,now:()=>now,authorize:async()=>true};let checks=0;
const check=(value:unknown,message:string)=>{assert.ok(value,message);checks++;},equal=(value:unknown,wanted:unknown,message:string)=>{assert.deepEqual(value,wanted,message);checks++;};
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex"),opaque=()=>randomBytes(32).toString("base64url");
const denied=(work:()=>unknown,code?:string)=>{assert.throws(work,code?{code}:undefined);checks++;};
async function rejected(work:Promise<unknown>,code:string){await assert.rejects(work,{code});checks++;}
function hold(){let resume!:()=>void,entered!:()=>void;const wait=new Promise<void>(resolve=>resume=resolve),reached=new Promise<void>(resolve=>entered=resolve);return {resume,entered,wait,reached};}
try{
  const created=await createWorkspaceIntake(tenant,{expectedVersion:0,idempotencyKey:"synthetic-create-intake"},options),formId=created.form.formId;
  await patchWorkspaceIntake(tenant,{expectedVersion:1,enabled:true},options);
  await submitWorkspaceIntake(tenant,formId,{idempotencyKey:"synthetic-first-message",kind:"question",name:"Synthetic visitor",email:"synthetic@example.test",message:"Private synthetic source body",startedAt:now-2000,website:""},options);
  const path=workspaceIntakeDocumentPath(tenant,root),original=JSON.parse(await readFile(path,"utf8")),template=original.submissions[0];
  original.submissions=Array.from({length:1000},(_,index)=>({...structuredClone(template),id:randomUUID(),keyHash:hash(["synthetic-key",index])}));
  await writeFile(path,JSON.stringify(original));const id=original.submissions[0].id,expected={tenantId:tenant,formId,submissionId:id,contentHash:template.contentHash};let heldProof:unknown;
  await withHostedIntakeSource({...options,tenantId:tenant,formId},async snapshot=>{
    equal(snapshot.submissions.length,1000,"Source boundary covers every durable row, not the Inbox200 projection");check(Object.isFrozen(snapshot)&&Object.isFrozen(snapshot.submissions)&&Object.isFrozen(snapshot.submissions[0]),"Workflow source inventory is immutable");
    check(!JSON.stringify(snapshot).includes("Private synthetic")&&!JSON.stringify(snapshot).includes("example.test"),"Source inventory carries no visitor body or contact identity");
    const proof=snapshot.source(id);heldProof=proof;equal(assertHostedIntakeSourceProof(proof,expected).submissionId,id,"Actual gate-issued proof binds the exact source");
    denied(()=>assertHostedIntakeSourceProof({...proof},expected),"INTAKE_AUTHORITY");denied(()=>assertHostedIntakeSourceProof(proof,{...expected,tenantId:peer}),"INTAKE_AUTHORITY");denied(()=>assertHostedIntakeSourceProof(proof,{...expected,formId:opaque()}),"INTAKE_AUTHORITY");denied(()=>assertHostedIntakeSourceProof(proof,{...expected,contentHash:"f".repeat(64)}),"INTAKE_AUTHORITY");
    const triaged=structuredClone(original);triaged.revision++;triaged.submissions[0].version++;triaged.submissions[0].triage.status="open";await writeFile(path,JSON.stringify(triaged));
    equal(assertHostedIntakeSourceProof(proof,expected).contentHash,template.contentHash,"Triage/version edits cannot falsely invalidate immutable source content");
    const changed=structuredClone(triaged);changed.submissions[0].message="Different immutable content";changed.submissions[0].contentHash=hash(["hosted-intake-content-v1",changed.submissions[0].kind,changed.submissions[0].name,changed.submissions[0].email,changed.submissions[0].message,changed.submissions[0].privacyVersion]);await writeFile(path,JSON.stringify(changed));
    denied(()=>assertHostedIntakeSourceProof(proof,expected),"INTAKE_CONFLICT");await writeFile(path,JSON.stringify(triaged));
    const paused=structuredClone(triaged);paused.form.enabled=false;await writeFile(path,JSON.stringify(paused));denied(()=>assertHostedIntakeSourceProof(proof,expected),"INTAKE_CONFLICT");await writeFile(path,JSON.stringify(triaged));
    return true;
  });
  denied(()=>assertHostedIntakeSourceProof(heldProof,expected),"INTAKE_AUTHORITY");
  await rejected(withHostedIntakeSource({...options,tenantId:tenant,authorize:async()=>false},async()=>true),"INTAKE_AUTHORITY");
  const beforeQueue=JSON.parse(await readFile(path,"utf8"));beforeQueue.submissions=beforeQueue.submissions.slice(0,999);await writeFile(path,JSON.stringify(beforeQueue));
  const queued=hold(),locked=withHostedIntakeSource({...options,tenantId:tenant},async snapshot=>{queued.entered();await queued.wait;assertHostedIntakeSourceProof(snapshot.source(id),expected);return true;});await queued.reached;
  let submitted=false;const pending=submitWorkspaceIntake(tenant,formId,{idempotencyKey:"synthetic-after-boundary",kind:"concern",message:"A later visitor message",startedAt:now-2000,website:""},options).then(value=>{submitted=true;return value;});
  await new Promise(resolve=>setTimeout(resolve,30));check(!submitted,"New submissions wait behind the held intake proof gate");queued.resume();await locked;await pending;
  await withHostedIntakeSource({...options,tenantId:tenant},async snapshot=>{equal(snapshot.submissions.length,1000,"A later durable source remains visible on the next bounded rescan");equal(snapshot.source(id).contentHash,expected.contentHash,"New unrelated rows do not retarget the original source");return true;});
  await patchWorkspaceIntake(tenant,{expectedVersion:2,enabled:false},options);
  const inspected=await readHostedIntakeWorkflowSubmission(expected,options),inspectGuard=await prepareHostedIntakeSubmissionViewFence(inspected);equal(inspected.submission.message,"Private synthetic source body","Managers can inspect the original source while its form is paused");
  check(Object.isFrozen(inspected)&&Object.isFrozen(inspected.submission),"The actual issued inspection body cannot be changed under a valid source fence");
  denied(()=>assertHostedIntakeSourceProof(inspected,expected),"INTAKE_AUTHORITY");await rejected(prepareHostedIntakeSubmissionViewFence(structuredClone(inspected)),"INTAKE_AUTHORITY");
  const unrelated=JSON.parse(await readFile(path,"utf8"));unrelated.revision++;unrelated.submissions.at(-1).triage.priority="high";await writeFile(path,JSON.stringify(unrelated));inspectGuard.assertCurrent();checks++;
  unrelated.form.id=opaque();await writeFile(path,JSON.stringify(unrelated));denied(()=>inspectGuard.assertCurrent(),"INTAKE_CONFLICT");await writeFile(path,JSON.stringify(original));

  const userId="synthetic-manager",sessionId="synthetic-session-123456",actor:WorkforceActor={tenantId:tenant,userId,authSessionId:sessionId};let role="owner",writable=true,loginValid=true,userValid=true,unavailable=false,loginHold:ReturnType<typeof hold>|undefined;
  const authority=createWorkforceAuthority({loadLogin:async id=>{if(loginHold){const held=loginHold;loginHold=undefined;held.entered();await held.wait;}if(unavailable)throw Error("synthetic DB unavailable");return loginValid?{id:"db:"+id,userId,authSessionId:id,label:"Synthetic",role:"client",canManageAccess:false,memberships:[{orgId:tenant,orgName:"Synthetic",role}]} as AccessSession:undefined;},loadEnablingUser:async()=>userValid?{userId,tenantId:tenant,role,canWrite:writable}:undefined});
  const manager=await authority.interactive(actor,"manage");check(manager.canManage&&await manager.authorize(),"Current exact DB manager and writable account admit interactive work");
  loginValid=false;check(await authority.standing({tenantId:tenant,actorId:userId}),"Standing internal authority never borrows a human login session");await rejected(manager.authorize(),"WORKFORCE_AUTHORITY");loginValid=true;
  role="member";check(!await authority.standing({tenantId:tenant,actorId:userId}),"Enabling-user role removal immediately denies standing work");const member=await authority.interactive(actor,"read");check(!member.canManage,"Current members may read without receiving manager authority");await rejected(authority.interactive(actor,"manage"),"WORKFORCE_AUTHORITY");
  role="owner";writable=false;check(!await authority.standing({tenantId:tenant,actorId:userId}),"View-only account state cannot authorize a worker");await rejected(authority.interactive(actor,"manage"),"WORKFORCE_AUTHORITY");writable=true;
  userValid=false;check(!await authority.standing({tenantId:tenant,actorId:userId}),"Missing enabling account cannot preserve standing authority");userValid=true;
  unavailable=true;await rejected(authority.interactive(actor,"read"),"WORKFORCE_UNAVAILABLE");unavailable=false;
  const originalActor={...actor},held=hold();loginHold=held;const admitted=authority.interactive(originalActor,"manage");await held.reached;originalActor.tenantId=peer;originalActor.userId="different-user";held.resume();check((await admitted).actorId===userId,"Awaited authority captures the original immutable actor intent");
  console.log(`Workforce intake/authority: ${checks} real source/gate/current-authority checks passed; synthetic state only.`);
}finally{const absolute=resolve(root);assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&absolute.includes("pf-workforce-intake-authority-"));await rm(root,{recursive:true,force:true});}
