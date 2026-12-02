/** Synthetic crash fixture and actual dedicated recovery-child adapter. The
 * production CLI never accepts this fixture's injected authority or roots. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile,mkdir,writeFile,readdir } from "node:fs/promises";
import { dirname,join,resolve,relative,isAbsolute,basename } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath,pathToFileURL } from "node:url";
import { createWorkforceAuthority } from "../src/workforce/workforce-authority.js";
import { createHostedIntakeWorkflowService } from "../src/workforce/hosted-intake-workflows-service.js";
import { hostedIntakeRecipeDefinition,hostedIntakeDefinitionDigest,readHostedIntakeWorkflowDocument } from "../src/workforce/hosted-intake-workflows-store.js";
import { createWorkspaceIntake,patchWorkspaceIntake,submitWorkspaceIntake,withHostedIntakeSource } from "../src/business-workspaces/workspace-intake-store.js";
import { withWorkspaceDefinitionGate } from "../src/customization/definition-gate.js";
import { commitHostedIntakeFollowup,getWorkGraphDocument } from "../src/workforce/work-graph.js";
import { readWorkforceStartupPlan,runWorkforceStartupRecovery,workforceStartupPlanDigest,type WorkforceStartupPlan } from "../src/workforce/workforce-startup.js";
import { acquireWorkforceRecoveryLease,closeWorkforceRecoveryLease,assertWorkforceRecoveryLease } from "../src/workforce/workforce-recovery-lease.js";
import { parse } from "dotenv";
const args=process.argv.slice(2),sourceRoot=resolve(dirname(fileURLToPath(import.meta.url)),"../.."),tenantId="client-chicagoshots",userId="fixture-workforce-owner",sessionId="fixture-workforce-login-123456";
const authority=createWorkforceAuthority({loadLogin:async()=>({id:"db:"+sessionId,authSessionId:sessionId,userId,label:"Fixture",role:"client",canManageAccess:false,memberships:[{orgId:tenantId,orgName:"Fixture",role:"owner"}]}),loadEnablingUser:async(id,tenant)=>({userId:id,tenantId:tenant,role:"owner",canWrite:true})});
function safeRoot(root:string){const tail=relative(resolve(tmpdir()),resolve(root));assert.ok(tail&&!tail.startsWith("..")&&!isAbsolute(tail)&&/^(pf-|phantomforce-)/u.test(basename(root)));return resolve(root);}
if(args[0]==="--seed"){
  const root=safeRoot(args[1]),phase=args[2],intakeRoot=join(root,"intake"),graphRoot=join(root,"graph"),definitionRoot=join(root,"definitions"),access={root:intakeRoot,authorize:async()=>true};await mkdir(root,{recursive:true});
  const {form}=await createWorkspaceIntake(tenantId,{expectedVersion:0,idempotencyKey:"fixture-workforce-create"},access);await patchWorkspaceIntake(tenantId,{expectedVersion:1,enabled:true},access);
  const service=createHostedIntakeWorkflowService({authority,root:definitionRoot,intakeRoot,graphRoot,maintenanceReady:()=>true}),recipe=hostedIntakeRecipeDefinition();
  await service.enable({tenantId,userId,authSessionId:sessionId},{workflowId:recipe.id,expectedDefinitionVersion:0,expectedDefinitionDigest:hostedIntakeDefinitionDigest(recipe),formId:form.formId,requestId:randomBytes(32).toString("base64url"),expectedRevision:0});
  const activation=(await readHostedIntakeWorkflowDocument(tenantId,definitionRoot))!.activations[0],row=await submitWorkspaceIntake(tenantId,form.formId,{idempotencyKey:"fixture-workforce-message",kind:"question",name:"",email:"",message:"Synthetic source never exposed to recovery IPC",startedAt:Date.now()-3000,website:""},access);
  const envFile=join(root,"fixture.env");await writeFile(envFile,[['PHANTOMFORCE_CUSTOMIZATION_DIR',definitionRoot],['PHANTOMFORCE_WORKSPACE_INTAKE_DIR',intakeRoot],['PHANTOMFORCE_WORK_GRAPH_DIR',graphRoot]].map(([key,value])=>key+"='"+value+"'").join("\n"));
  const shadow=join(root,"shadow"),script=join(shadow,"server/scripts/workforce-startup.ts"),helper=join(shadow,"ops/admin-live/Recover-WorkforcePrivateFiles.ps1"),loader=join(shadow,"node_modules/tsx/dist/loader.mjs");
  await mkdir(dirname(script),{recursive:true});await mkdir(dirname(helper),{recursive:true});await mkdir(dirname(loader),{recursive:true});
  await writeFile(join(shadow,"package.json"),JSON.stringify({private:true,type:"module"}));
  await writeFile(script,`import {fixtureChild} from ${JSON.stringify(pathToFileURL(fileURLToPath(import.meta.url)).href)};await fixtureChild(${JSON.stringify(shadow)});`);
  await writeFile(helper,await readFile(join(sourceRoot,"ops/admin-live/Recover-WorkforcePrivateFiles.ps1")));
  await writeFile(loader,`export * from ${JSON.stringify(pathToFileURL(join(sourceRoot,"node_modules/tsx/dist/loader.mjs")).href)};`);
  await writeFile(join(root,"fixture.json"),JSON.stringify({tenantId,activation,formId:form.formId,submissionId:row.receiptId,definitionRoot,intakeRoot,graphRoot,shadow,envFile}));
  await withWorkspaceDefinitionGate({tenantId,root:definitionRoot},async()=>withHostedIntakeSource({tenantId,...access},async snapshot=>{
    const proof=snapshot.source(row.receiptId),stop=phase==="before"?2:phase==="pending"?3:4;let admissions=0;
    await commitHostedIntakeFollowup({tenantId,actorId:userId,activationId:activation.activationId,workflowId:activation.workflowId,definitionDigest:activation.definitionDigest,formId:form.formId,submissionId:row.receiptId,sourceDigest:proof.contentHash,sourceProof:proof,root:graphRoot,admit:async()=>{if(++admissions===stop)process.exit(77);}});throw Error("Crash did not happen");
  }));
}
export async function fixtureChild(repoRoot:string){
  const args=process.argv.slice(2),env={...process.env,...parse(await readFile(args[1],"utf8"))},selectedAuthority=env.FIXTURE_WORKFORCE_REVOKED==="true"?createWorkforceAuthority({loadEnablingUser:async()=>undefined}):authority;
  if(!args[3]){console.log(JSON.stringify(await readWorkforceStartupPlan(env,{authority:selectedAuthority})));return;}
  let text="";for await(const part of process.stdin){text+=part;if(text.length>262144)throw Error("fixture input bound");}const raw=JSON.parse(text),plan=raw.plan as WorkforceStartupPlan,lease=await acquireWorkforceRecoveryLease(raw.authority,{repoRoot,planDigest:workforceStartupPlanDigest(plan)});
  try{
    assert.throws(()=>assertWorkforceRecoveryLease({...lease},{repoRoot,planDigest:workforceStartupPlanDigest(plan)}));
    assert.throws(()=>assertWorkforceRecoveryLease(lease,{repoRoot,planDigest:undefined as any}));
    assert.throws(()=>assertWorkforceRecoveryLease(lease,{repoRoot:dirname(repoRoot),planDigest:workforceStartupPlanDigest(plan)}));
    const mutable={env:{...env},repoRoot,lease,plan:structuredClone(plan),authority:selectedAuthority},pending=runWorkforceStartupRecovery(mutable);
    mutable.env.PHANTOMFORCE_WORK_GRAPH_DIR=join(dirname(repoRoot),"never-selected-graph");mutable.repoRoot=dirname(repoRoot);mutable.plan.candidates=[];
    const result=await pending;assert.equal(result.complete,true,"Inputs are captured before filesystem/authority awaits");console.log(JSON.stringify(result));
  }finally{closeWorkforceRecoveryLease(lease);assert.throws(()=>assertWorkforceRecoveryLease(lease,{repoRoot,planDigest:workforceStartupPlanDigest(plan)}));}
}
if(args[0]==="--verify"){
  const root=safeRoot(args[1]),fixture=JSON.parse(await readFile(join(root,"fixture.json"),"utf8")),document=await getWorkGraphDocument(tenantId,"fixture",fixture.graphRoot);
  assert.equal(document.tasks.length,1);assert.equal(document.actions.filter(row=>row.type==="intake.review"&&row.status==="awaiting_approval").length,1);assert.equal(document.notes.length,0);assert.ok(document.actions.every(row=>row.policy.surface==="internal"));assert.equal((await readdir(fixture.graphRoot)).filter(name=>name!==tenantId+".json").length,0);
  console.log(JSON.stringify({ok:true,taskCount:1,reviewCount:1,noOutbound:true}));
}
if(args[0]==="--invalid-roots"){
  const root=safeRoot(args[1]),base={PHANTOMFORCE_CUSTOMIZATION_DIR:join(root,"definitions"),PHANTOMFORCE_WORKSPACE_INTAKE_DIR:join(root,"intake"),PHANTOMFORCE_WORK_GRAPH_DIR:join(root,"graph")};
  for(const key of ["PHANTOMFORCE_WORKSPACE_INTAKE_DIR","PHANTOMFORCE_WORK_GRAPH_DIR"]){const plan=await readWorkforceStartupPlan({...base,[key]:join(sourceRoot,"app","never-created-workforce-root")},{authority});assert.equal(plan.complete,false);assert.ok(plan.attention>0);}
  console.log(JSON.stringify({ok:true,emptyForbiddenNamespacesDenied:2}));
}
