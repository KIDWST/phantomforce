/** Dedicated, proven-quiescent fixed-recipe recovery. This planner never enables
 * a workflow or publishes definitions. Unknown locks/pending bytes are retained. */
import { createHash } from "node:crypto";
import { constants,closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname,join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertDefinitionDirectory,configurationDocumentPath,definitionRoot,hostedIntakeWorkflowsDocumentPath,withWorkspaceDefinitionGate } from "../customization/definition-gate.js";
import { getWorkspaceIntake,readHostedIntakeWorkflowSubmission,withHostedIntakeSource,workspaceIntakeDocumentPath } from "../business-workspaces/workspace-intake-store.js";
import { createWorkforceAuthority,type WorkforceAuthority } from "./workforce-authority.js";
import { readHostedIntakeWorkflowDefinition,readHostedIntakeWorkflowDocument } from "./hosted-intake-workflows-store.js";
import { inspectHostedIntakeGraphRecovery,type HostedIntakeGraphRecoveryPlan } from "./work-graph-storage.js";
import { recoverHostedIntakeFollowup } from "./work-graph.js";
import { assertWorkforceRecoveryLease,type WorkforceRecoveryLease } from "./workforce-recovery-lease.js";

type Receipt={sha256:string;byteLength:number};
type ParentLock={root:string;lockPath:string;kind:"workforce-definition"|"workforce-intake";receipt:Receipt};
type Candidate={tenantId:string;graph:HostedIntakeGraphRecoveryPlan;definition:Receipt;activation:Receipt;intake:Receipt;parentLocks:ParentLock[]};
export type WorkforceStartupPlan={version:1;complete:boolean;reason:"WORKFORCE_STARTUP_READY"|"WORKFORCE_RECOVERY_REQUIRED"|"WORKFORCE_RECOVERY_REVIEW";roots:{definition:string;intake:string;graph:string};candidates:Candidate[];parentLocks:ParentLock[];attention:number;fingerprint:string};
const repo=resolve(dirname(fileURLToPath(import.meta.url)),"../../.."),hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex"),canonical=(path:string)=>process.platform==="win32"?resolve(path).toLowerCase():resolve(path);
export const workforceStartupPlanDigest=(plan:WorkforceStartupPlan)=>hash(plan);
function roots(env:Record<string,string|undefined>){return {definition:definitionRoot(env.PHANTOMFORCE_CUSTOMIZATION_DIR||join(repo,"server/.local/customization")),intake:resolve(env.PHANTOMFORCE_WORKSPACE_INTAKE_DIR||join(repo,"server/.local/workspace-intake")),graph:resolve(env.PHANTOMFORCE_WORK_GRAPH_DIR||join(repo,"server/.local/work-graph"))};}
function fail():never{throw Error("WORKFORCE_RECOVERY_REVIEW");}
function regularBytes(path:string,maximum:number):Buffer|null{
  let fd:number|undefined;
  try{
    let parent=dirname(path);for(;;){try{const info=lstatSync(parent);if(!info.isDirectory()||info.isSymbolicLink()||canonical(realpathSync(parent))!==canonical(parent))fail();}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}const next=dirname(parent);if(next===parent)break;parent=next;}
    const before=lstatSync(path);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>maximum)fail();fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
    const bytes=Buffer.alloc(before.size);let offset=0;while(offset<bytes.length){const count=readSync(fd,bytes,offset,Math.min(65536,bytes.length-offset),offset);if(!count)fail();offset+=count;}
    if(readSync(fd,Buffer.alloc(1),0,1,offset)!==0)fail();const opened=fstatSync(fd),after=lstatSync(path);
    for(const row of [opened,after])if(!row.isFile()||row.nlink!==1||row.dev!==before.dev||row.ino!==before.ino||row.size!==before.size||row.mtimeMs!==before.mtimeMs||row.ctimeMs!==before.ctimeMs)fail();if(bytes.length>maximum)fail();return bytes;
  }catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT"&&fd===undefined)return null;throw error;}finally{if(fd!==undefined)closeSync(fd);}
}
const receipt=(bytes:Buffer|null):Receipt|null=>bytes===null?null:{sha256:createHash("sha256").update(bytes).digest("hex"),byteLength:bytes.length};
function required(path:string,maximum:number){const value=receipt(regularBytes(path,maximum));if(!value)fail();return value;}
async function names(path:string){try{const result=await readdir(path);if(result.length>10000)fail();return result.sort();}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return [];throw error;}}
function unavailable(env:Record<string,string|undefined>):WorkforceStartupPlan{let scope:WorkforceStartupPlan["roots"];try{scope=roots(env);}catch{scope={definition:"",intake:"",graph:""};}return {version:1,complete:false,reason:"WORKFORCE_RECOVERY_REVIEW",roots:scope,candidates:[],parentLocks:[],attention:1,fingerprint:"0".repeat(64)};}
async function validateCandidate(graph:HostedIntakeGraphRecoveryPlan,scope:WorkforceStartupPlan["roots"],authority:WorkforceAuthority):Promise<Candidate>{
  if(graph.status!=="recoverable"||!graph.recipe)fail();const recipe=graph.recipe,tenantId=recipe.tenantId;
  const authorize=async()=>await authority.standing({tenantId,actorId:recipe.actorId})===true;
  if(!await authorize())fail();const document=await readHostedIntakeWorkflowDocument(tenantId,scope.definition),activation=document?.activations.find(row=>row.activationId===recipe.activationId),definition=await readHostedIntakeWorkflowDefinition(tenantId,recipe.workflowId,scope.definition);
  if(!activation||activation.state!=="enabled"||activation.enabledByUserId!==recipe.actorId||activation.workflowId!==recipe.workflowId||activation.formId!==recipe.formId||activation.definitionDigest!==recipe.definitionDigest||definition.digest!==recipe.definitionDigest||definition.version!==activation.definitionVersion||activation.boundary.includes(recipe.submissionId))fail();
  const form=await getWorkspaceIntake(tenantId,{root:scope.intake,authorize});if(!form?.enabled||form.formId!==recipe.formId)fail();
  await readHostedIntakeWorkflowSubmission({tenantId,formId:recipe.formId,submissionId:recipe.submissionId,contentHash:recipe.sourceDigest},{root:scope.intake,authorize});
  if(!await authorize())fail();
  const definitionPath=configurationDocumentPath(tenantId,scope.definition),activationPath=hostedIntakeWorkflowsDocumentPath(tenantId,scope.definition),intakePath=workspaceIntakeDocumentPath(tenantId,scope.intake),parentLocks:ParentLock[]=[];
  for(const [path,kind] of [[definitionPath,"workforce-definition"],[intakePath,"workforce-intake"]] as const){const bytes=regularBytes(path+".lock",0);if(bytes!==null)parentLocks.push({root:dirname(path),lockPath:path+".lock",kind,receipt:receipt(bytes)!});}
  return {tenantId,graph,definition:required(definitionPath,16*1024*1024),activation:required(activationPath,8*1024*1024),intake:required(intakePath,12*1024*1024),parentLocks};
}
async function inspect(input:Record<string,string|undefined>,authority:WorkforceAuthority):Promise<WorkforceStartupPlan>{
  const env=Object.freeze({...input}),scope=roots(env);
  // Validate even empty namespaces; an empty public/reparse root is unavailable,
  // rather than ready merely because there was no tenant head to inspect.
  await assertDefinitionDirectory(scope.definition);await assertDefinitionDirectory(scope.intake);workspaceIntakeDocumentPath("workforce-startup-validation",scope.intake);
  if(inspectHostedIntakeGraphRecovery({tenantId:"workforce-startup-validation",root:scope.graph}).status==="attention")fail();
  const files=await names(scope.graph),tenants=new Set<string>();let attention=0;
  for(const name of files){const match=/^([A-Za-z0-9][A-Za-z0-9_.-]{0,79})\.json(?:\.lock|\.[a-f0-9-]{36}\.pending)?$/u.exec(name);if(!match){attention++;continue;}tenants.add(match[1]);}
  if(tenants.size>128)fail();const candidates:Candidate[]=[];
  for(const tenantId of [...tenants].sort()){
    const graph=inspectHostedIntakeGraphRecovery({tenantId,root:scope.graph});if(graph.status==="none")continue;if(graph.status!=="recoverable"){attention++;continue;}
    try{candidates.push(await validateCandidate(graph,scope,authority));}catch{attention++;}
  }
  const parentLocks=candidates.flatMap(row=>row.parentLocks),owned=new Set(parentLocks.map(row=>canonical(row.lockPath)));
  for(const name of await names(scope.definition))if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\.json$/u.test(name)&&!["custom-records","hosted-intake-workflows"].includes(name)&&!owned.has(canonical(join(scope.definition,name))))attention++;
  for(const name of await names(scope.intake))if(!/^intake_[a-f0-9]{64}\.json$/u.test(name)&&!owned.has(canonical(join(scope.intake,name))))attention++;
  for(const name of await names(join(scope.definition,"custom-records")))if(!/^records_[a-f0-9]{64}\.json$/u.test(name))attention++;
  for(const name of await names(join(scope.definition,"hosted-intake-workflows")))if(!/^workflows_[a-f0-9]{64}\.json$/u.test(name))attention++;
  const fingerprint=hash({scope,files,candidates,parentLocks,attention}),complete=attention===0&&candidates.length===0;
  return {version:1,complete,reason:complete?"WORKFORCE_STARTUP_READY":attention?"WORKFORCE_RECOVERY_REVIEW":"WORKFORCE_RECOVERY_REQUIRED",roots:scope,candidates,parentLocks,attention,fingerprint};
}
export async function readWorkforceStartupPlan(env:Record<string,string|undefined>,options:{authority?:WorkforceAuthority}={}):Promise<WorkforceStartupPlan>{const source=Object.freeze({...env}),authority=options.authority||createWorkforceAuthority();try{return await inspect(source,authority);}catch{return unavailable(source);}}
export async function runWorkforceStartupRecovery(input:{env:Record<string,string|undefined>;repoRoot:string;lease:WorkforceRecoveryLease;plan:WorkforceStartupPlan;authority?:WorkforceAuthority}):Promise<WorkforceStartupPlan>{
  const env=Object.freeze({...input.env}),repoRoot=resolve(input.repoRoot),lease=input.lease,plan=structuredClone(input.plan),authority=input.authority||createWorkforceAuthority(),planDigest=workforceStartupPlanDigest(plan),expected=Object.freeze({repoRoot,planDigest});
  const check=()=>assertWorkforceRecoveryLease(lease,expected);
  try{
    check();if(plan.version!==1||plan.attention!==0||plan.reason!=="WORKFORCE_RECOVERY_REQUIRED"||!plan.candidates.length)fail();const current=await inspect(env,authority);check();
    // The launcher may retire only the exact planned zero-byte parent locks.
    // All credential-free heads and the graph marker/pending bytes stay exact.
    const body=(row:Candidate)=>({...row,parentLocks:[]});
    if(current.attention!==0||current.parentLocks.length!==0||hash(current.roots)!==hash(plan.roots)||hash(current.candidates.map(body))!==hash(plan.candidates.map(body)))fail();
    if(plan.fingerprint!==hash({scope:current.roots,files:await names(current.roots.graph),candidates:plan.candidates,parentLocks:plan.parentLocks,attention:0}))fail();check();
    for(const candidate of plan.candidates){
      const recipe=candidate.graph.recipe!;check();await withWorkspaceDefinitionGate({tenantId:recipe.tenantId,root:plan.roots.definition},async()=>{
        check();const fresh=await validateCandidate(candidate.graph,plan.roots,authority);check();if(hash(body(fresh))!==hash(body(candidate)))fail();
        const admit=async()=>{check();if(!await authority.standing({tenantId:recipe.tenantId,actorId:recipe.actorId}))fail();check();};
        await withHostedIntakeSource({tenantId:recipe.tenantId,formId:recipe.formId,root:plan.roots.intake,authorize:async()=>{await admit();return true;}},async snapshot=>{
          const proof=snapshot.source(recipe.submissionId);await admit();snapshot.assertCurrent();
          await recoverHostedIntakeFollowup({...recipe,root:plan.roots.graph,repoRoot,lease,planDigest,expectedGraphPlan:candidate.graph,sourceProof:proof,admit,assertCurrent:()=>{check();snapshot.assertCurrent();}});check();
        });
      });
    }
    const result=await readWorkforceStartupPlan(env,{authority});check();return result;
  }catch{return unavailable(env);}
}
