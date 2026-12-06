/** Execute the actual release-base reader AND writer against new task journals.
 * Public git blobs only; no checkout, private-state restore or native service. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as contracts from "@phantomforce/contracts";
import * as email from "../src/connectors/email-delivery-connector.js";
import * as intake from "../src/business-workspaces/workspace-intake-store.js";
import * as recovery from "../src/workforce/workforce-recovery-lease.js";
import { proposeWorkAction, decideOrdinaryWorkGraphTask, getWorkGraphDocument, getWorkGraphTask } from "../src/workforce/work-graph.js";
import { graphChecksum } from "../src/workforce/work-graph-schema.js";

const base="aa4894cb200bf774612796982aa029b8e314f3c1",repo=resolve(dirname(fileURLToPath(import.meta.url)),"../.."),require=createRequire(import.meta.url),nonce=()=>randomBytes(32).toString("base64url"),root=await mkdtemp(join(tmpdir(),"pf-ordinary-compat-")),tenantId="client-chicagoshots",actor="synthetic-manager",file=join(root,tenantId+".json"),access={admit:async()=>{},assertCurrent:()=>{}};
let checks=0,providerCalls=0;const equal=(a:unknown,b:unknown,name="")=>{assert.deepEqual(a,b,name);checks++;},ok=(a:unknown,name="")=>{assert.ok(a,name);checks++;};
const oldModules=new Map<string,any>();
function old(path:string):any{
 if(oldModules.has(path))return oldModules.get(path);
 const text=execFileSync("git",["show",base+":"+path],{cwd:repo,encoding:"utf8",maxBuffer:1024*1024}),filename=resolve(repo,path),source=text.replaceAll("import.meta.url",JSON.stringify(pathToFileURL(filename).href));
 const module={exports:{}};oldModules.set(path,module.exports);
 const js=ts.transpileModule(source,{fileName:filename,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 const localRequire=(name:string):any=>{
  if(name==="@phantomforce/contracts")return contracts;
  if(name==="./work-graph-schema.js")return old("server/src/workforce/work-graph-schema.ts");
  if(name==="./work-graph-storage.js")return old("server/src/workforce/work-graph-storage.ts");
  if(name==="./workforce-recovery-lease.js")return recovery;
  if(name==="../connectors/email-delivery-connector.js")return email;
  if(name==="../business-workspaces/workspace-intake-store.js")return intake;
  if(name.startsWith("node:")||name==="zod")return require(name);
  throw Error("Unexpected release-base dependency: "+name);
 };
 new Function("exports","require","module","__filename","__dirname",js)(module.exports,localRequire,module,filename,dirname(filename));return module.exports;
}
const realFetch=globalThis.fetch;globalThis.fetch=(async()=>{providerCalls++;throw Error("No provider calls allowed");}) as typeof fetch;
try{
 const actual=await proposeWorkAction({tenantId,actor,root,...access,idempotencyKey:nonce(),action:{type:"task.create",proposedBy:"user",rationale:"Synthetic continuity fixture",policy:{surface:"internal",reversible:true,requiresApproval:false},payload:{title:"Retained ordinary task",priority:"medium"}}}),taskId=actual.result.action.receipt!.artifactId!;
 const handleRequest=nonce();await decideOrdinaryWorkGraphTask({tenantId,actorId:actor,root,taskId,decision:"handle",expectedRevision:1,requestId:handleRequest,...access});
 const doc=await getWorkGraphDocument(tenantId,actor,root,access);(doc as any).futureHarmlessExtension={kept:true};(doc.tasks[0] as any).futureTaskLabel="Retain exact extension";await writeFile(file,JSON.stringify({...doc,checksum:graphChecksum(doc)})+"\n");
 const before=await readFile(file),snapshot=JSON.parse(before.toString()),oldSchema=old("server/src/workforce/work-graph-schema.ts"),oldCore=old("server/src/workforce/work-graph.ts");
 equal(oldSchema.validateWorkGraph(snapshot,tenantId),snapshot,"Actual aa strict reader preserves unknown journal fields without normalization");equal(await readFile(file),before);
 const read=await oldCore.getWorkGraphDocument(tenantId,actor,root,access);equal(read.tasks[0],snapshot.tasks[0]);equal(await readFile(file),before,"Actual base read is byte preserving");
 const note=await oldCore.proposeWorkAction({tenantId,actor,root,...access,idempotencyKey:nonce(),action:{type:"note.create",proposedBy:"user",rationale:"Actual old writer performs an unrelated supported operation",policy:{surface:"internal",reversible:true,requiresApproval:false},payload:{title:"Old writer continuity",body:"Synthetic internal note",tags:["continuity"]}}});
 equal(note.result.action.status,"verified_complete");const afterOld=await getWorkGraphDocument(tenantId,actor,root,access);equal(afterOld.tasks[0],snapshot.tasks[0],"Actual old mutation keeps complete status/nonce/audit journal");equal((afterOld as any).futureHarmlessExtension,{kept:true});equal(afterOld.notes.length,1);equal(afterOld.schemaVersion,1);ok(afterOld.version>snapshot.version);equal(afterOld.audit.slice(0,snapshot.audit.length),snapshot.audit,"Old writer does not age out chain evidence");
 const replay=await decideOrdinaryWorkGraphTask({tenantId,actorId:actor,root,taskId,decision:"handle",expectedRevision:1,requestId:handleRequest,...access});equal(replay.replayed,true);equal([replay.task.status,replay.task.revision],["done",2]);
 await decideOrdinaryWorkGraphTask({tenantId,actorId:actor,root,taskId,decision:"reopen",expectedRevision:2,requestId:nonce(),...access});const reopened=await getWorkGraphTask({tenantId,actorId:actor,root,taskId,canManage:true,...access});equal(reopened.task.decisionHistory.map(row=>row.decision),["handle","reopen"]);const oldAgain=await oldCore.getWorkGraphDocument(tenantId,actor,root,access);equal(oldAgain.tasks[0].status,"open");equal(oldAgain.tasks[0].manualStatus.decisions.length,2);equal(oldAgain.tasks[0].version,3);equal(oldAgain.notes.length,1);
 // Actual old capacity handling rejects atomically, rather than trimming either
 // global audit or the new linked decision evidence during later mutations.
 const full=await getWorkGraphDocument(tenantId,actor,root,access);while(full.audit.length<2000){const last=full.audit.at(-1)!,body={tenantId,actor,actionId:actual.result.action.id,correlationId:actual.result.action.correlationId,eventType:"verified_complete" as const,summary:"Synthetic retained audit",prevHash:last.hash,createdAt:new Date().toISOString()};full.audit.push({id:randomUUID(),...body,hash:oldSchema.graphDigest(body)});}
 await writeFile(file,JSON.stringify({...full,checksum:graphChecksum(full)})+"\n");const capped=await readFile(file);
 await assert.rejects(oldCore.proposeWorkAction({tenantId,actor,root,...access,idempotencyKey:nonce(),action:{type:"note.create",proposedBy:"user",rationale:"Capacity proof",policy:{surface:"internal",reversible:true,requiresApproval:false},payload:{title:"Must not evict evidence",body:"Synthetic"}}}),error=>(error as any).code==="WORK_GRAPH_CAPACITY");checks++;
 equal(await readFile(file),capped);equal((await getWorkGraphTask({tenantId,actorId:actor,root,taskId,canManage:true,...access})).task.decisionHistory.length,2);equal(providerCalls,0);
 console.log(JSON.stringify({ok:true,suite:"ordinary-task-compatibility",checks,base,actualOldReader:true,actualOldWriter:true,providerCalls,formatMigration:false,limit:"Arbitrary older writers that prune or replace task/audit evidence remain unsupported"}));
}finally{globalThis.fetch=realFetch;}
