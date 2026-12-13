/** Canonical project proof integration. No HTTP-supplied brief can mint this capability. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { createProjectBookingStore } from "../src/business-workspaces/project-booking-storage.js";
import { createProjectBookingService } from "../src/business-workspaces/project-booking-service.js";
import { projectContentHash, projectDefinition } from "../src/business-workspaces/project-booking-schema.js";
import { createProjectIntelligenceSource, assertPreparedProjectPricingSource } from "../src/business-workspaces/project-intelligence-source.js";
let checks=0;const check=(value:unknown,label:string)=>{assert(value,label);checks++;},reject=async(work:()=>unknown,code?:string)=>{await assert.rejects(async()=>work(),code?(error:any)=>error.code===code:undefined);checks++;},throws=(work:()=>unknown,code?:string)=>{assert.throws(work,code?(error:any)=>error.code===code:undefined);checks++;},nonce=()=>randomBytes(32).toString("base64url");
const root=await mkdtemp(join(tmpdir(),"pf-project-source-")),secret=randomBytes(64).toString("base64url"),encryption=async()=>({secret,keyId:"synthetic"}),at=Date.parse("2026-12-07T12:00Z"),actor={tenantId:"client-chicagoshots" as const,userId:"synthetic-source-owner",authSessionId:"synthetic-source-session"};
let role="owner",permission=true,sessionUser=actor.userId,sessionId=actor.authSessionId,duplicates=false,decryptions=0;
const load=async()=>({id:"db:"+sessionId,userId:sessionUser,authSessionId:sessionId,orgId:actor.tenantId,memberships:[{orgId:actor.tenantId,orgName:"Synthetic",role},...(duplicates?[{orgId:actor.tenantId,orgName:"Duplicate",role:"owner"}]:[])]}) as any;
const sourceOptions={root,now:()=>at,encryption:async()=>{decryptions++;return encryption();},authorize:async()=>permission,loadCurrentSession:load};
const store=createProjectBookingStore({root,encryption,now:()=>at,authorize:()=>true}),projects=createProjectBookingService({store,now:()=>at}),form=(await projects.publicForm()).form;
const request={idempotencyKey:"synthetic-source-original",formId:form.formId,formVersion:form.version,formDigest:form.digest,answers:{project_type:"Sports or athlete",project_brief:"A synthetic championship film and interviews.",name:"Synthetic private owner",email:"synthetic-private@example.test",deliverables:["Highlight film","Social clips"]},website:"",startedAt:at-10000,attribution:{campaignTag:"winter_sports"},sportsCoverage:"multi-date"};
const receipt:any=await projects.submit(request),id=receipt.submission.id,path=join(root,(await readdir(root)).find(n=>n.endsWith(".json"))!),original=await readFile(path),source=createProjectIntelligenceSource(sourceOptions);
let view=await source.read(actor,id);
await store.transaction(actor,"read",({doc})=>{
  const row=doc.submissions.find(candidate=>candidate.id===id);
  check(row?.sportsCoverage==="multi-date"&&view.source.contentHash===row.contentHash,"native source retains the exact coverage-aware submission digest");
});
check(view.source.submissionId===id&&view.source.revision===1&&view.source.formVersion===form.version&&view.source.formDigest===form.digest,"actual source reads exact original saved project identity");
check(view.brief.title===form.title&&view.brief.fields.find(f=>f.id==="project_brief")?.value===request.answers.project_brief,"brief comes from actual encrypted canonical answers and questions");
check(view.brief.fields.find(f=>f.id==="date_start")?.value==="","unanswered original field remains explicitly unanswered, never an inferred date");
check(Object.isFrozen(view)&&Object.isFrozen(view.source)&&Object.isFrozen(view.brief.fields)&&Object.isFrozen(view.brief.fields.find(f=>f.id==="deliverables")!.value),"issued source and nested answers deeply frozen");
throws(()=>{(view.brief.fields.find(f=>f.id==="deliverables")!.value as string[]).push("Forged work");});
check((await readFile(path)).equals(original),"source GET does not rewrite encrypted project document");
const expected={tenantId:actor.tenantId,submissionId:id,formId:form.formId,formVersion:form.version,formDigest:form.digest,sourceDigest:view.source.contentHash};
throws(()=>assertPreparedProjectPricingSource(view,expected),"PROJECT_BOOKING_SOURCE_AUTHORITY");
const clone=structuredClone(view);await reject(()=>source.assertCurrent(clone),"PROJECT_BOOKING_SOURCE_AUTHORITY");await reject(()=>source.prepareViewFence(clone),"PROJECT_BOOKING_SOURCE_AUTHORITY");throws(()=>assertPreparedProjectPricingSource(clone,expected),"PROJECT_BOOKING_SOURCE_AUTHORITY");
await reject(()=>source.assertCurrent({source:view.source,brief:view.brief}),"PROJECT_BOOKING_SOURCE_AUTHORITY");
await reject(()=>source.read({...actor,tenantId:"another-business"} as any,id));
await reject(()=>source.read({...actor,userId:"different-user"},id),"PROJECT_BOOKING_SOURCE_AUTHORITY");await reject(()=>source.read({...actor,authSessionId:"different-session"},id),"PROJECT_BOOKING_SOURCE_AUTHORITY");
const beforeDenied=decryptions;role="member";await reject(()=>source.read(actor,id),"PROJECT_BOOKING_SOURCE_AUTHORITY");check(decryptions===beforeDenied,"current native membership denied before decrypting project document");role="owner";
permission=false;await reject(()=>source.read(actor,id),"PROJECT_BOOKING_SOURCE_AUTHORITY");permission=true;duplicates=true;await reject(()=>source.read(actor,id),"PROJECT_BOOKING_SOURCE_AUTHORITY");duplicates=false;
sessionUser="different-user";await reject(()=>source.read(actor,id),"PROJECT_BOOKING_SOURCE_AUTHORITY");sessionUser=actor.userId;sessionId="new-native-login";await reject(()=>source.read(actor,id),"PROJECT_BOOKING_SOURCE_AUTHORITY");sessionId=actor.authSessionId;
let fence=await source.prepareViewFence(view);fence.assertCurrent();checks++;assertPreparedProjectPricingSource(view,expected);checks++;
for(const patch of [{tenantId:"other"},{submissionId:nonce()},{formId:nonce()},{formVersion:form.version+1},{formDigest:"1".repeat(64)},{sourceDigest:"1".repeat(64)}])throws(()=>assertPreparedProjectPricingSource(view,{...expected,...patch}),"PROJECT_BOOKING_SOURCE_AUTHORITY");
// A second independent request changes the file head, not the selected immutable project.
await projects.submit({...request,idempotencyKey:"synthetic-source-unrelated",answers:{...request.answers,project_brief:"An unrelated synthetic production request."}});
throws(()=>fence.assertCurrent());throws(()=>assertPreparedProjectPricingSource(view,expected));
await source.assertCurrent(view);throws(()=>assertPreparedProjectPricingSource(view,expected),"PROJECT_BOOKING_SOURCE_AUTHORITY");fence=await source.prepareViewFence(view);fence.assertCurrent();checks++;assertPreparedProjectPricingSource(view,expected);checks++;
check(view.brief.fields.find(f=>f.id==="project_brief")?.value===request.answers.project_brief,"unrelated new request never retargets selected original source");
await projects.stage(actor,id,{expectedVersion:1,requestId:nonce(),stage:"reviewing"});throws(()=>fence.assertCurrent());await source.assertCurrent(view);fence=await source.prepareViewFence(view);assertPreparedProjectPricingSource(view,expected);checks++;
check(view.source.revision===1&&(await source.read(actor,id)).source.revision===2,"stage refresh retains original source identity while fresh reader reports actual current revision");
const current:any=await projects.status(actor),definition=projectDefinition(current.published);definition.fields.find(f=>f.id==="project_brief")!.label="A different question for FUTURE clients";definition.title="A different published project form";
const draft:any=await projects.draft(actor,current.version,definition);await projects.publish(actor,draft.version,draft.draft.digest);await source.assertCurrent(view);fence=await source.prepareViewFence(view);assertPreparedProjectPricingSource(view,expected);checks++;
check(view.brief.title===form.title&&view.brief.fields.find(f=>f.id==="project_brief")!.label==="Describe exactly what you are doing","later owner form edits do not rewrite original question labels or form lineage");
// An old async capability is invalidated before fresh authority is checked.
role="member";await reject(()=>source.assertCurrent(view),"PROJECT_BOOKING_SOURCE_AUTHORITY");throws(()=>fence.assertCurrent(),"PROJECT_BOOKING_SOURCE_CHANGED");throws(()=>assertPreparedProjectPricingSource(view,expected),"PROJECT_BOOKING_SOURCE_AUTHORITY");role="owner";fence=await source.prepareViewFence(view);
// Pause inside a real encryption read, then change current native identity.
let release!:()=>void,entered!:()=>void;const held=new Promise<void>(r=>{release=r;}),started=new Promise<void>(r=>{entered=r;});
const heldSource=createProjectIntelligenceSource({...sourceOptions,encryption:async()=>{entered();await held;return encryption();}}),waiting=heldSource.read(actor,id);await started;sessionId="replacement-session";release();await reject(()=>waiting);sessionId=actor.authSessionId;
check((await readFile(path)).length>0,"late native identity change preserves original encrypted source");
// Authenticated fixture mutation proves the reader checks immutable bytes, not just row id.
await store.transaction(null,"submit",async tx=>{const rows=structuredClone(tx.doc.submissions),row=rows.find(r=>r.id===id)!;row.answers.project_brief="A changed authenticated synthetic brief.";row.contentHash=projectContentHash(row.formSnapshot,row.answers,row.attribution,row.sportsCoverage);await tx.save({...tx.doc,submissions:rows});});
await reject(()=>source.assertCurrent(view),"PROJECT_BOOKING_SOURCE_CHANGED");throws(()=>fence.assertCurrent());throws(()=>assertPreparedProjectPricingSource(view,expected),"PROJECT_BOOKING_SOURCE_AUTHORITY");
view=await source.read(actor,id);check(view.source.contentHash!==expected.sourceDigest&&view.brief.fields.find(f=>f.id==="project_brief")?.value==="A changed authenticated synthetic brief.","fresh source reflects exact changed hash while old proof fails closed");
fence=await source.prepareViewFence(view);const authentic=await readFile(path),corrupt=Buffer.from(authentic);corrupt[Math.floor(corrupt.length/2)]^=1;await writeFile(path,corrupt);await reject(()=>source.read(actor,id));throws(()=>fence.assertCurrent());check((await readFile(path)).equals(corrupt),"corrupt private source is preserved, never normalized or repaired by reader");
console.log(`PASS ${checks} canonical project intelligence source/pricing-proof checks; synthetic encrypted fixtures only.`);
