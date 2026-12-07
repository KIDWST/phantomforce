/** Confirmation cannot outlive the exact provider receipt through async journal publication. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectBookingStore } from "../src/business-workspaces/project-booking-storage.js";
import { createProjectBookingService } from "../src/business-workspaces/project-booking-service.js";
import { projectFail } from "../src/business-workspaces/project-booking-schema.js";
const root=await mkdtemp(join(tmpdir(),"pf-project-confirmation-")),secret=randomBytes(64).toString("base64url"),now=Date.parse("2026-12-07T12:00Z"),actor={tenantId:"client-chicagoshots" as const,userId:"synthetic-owner",authSessionId:"synthetic-session"};
let checks=0,live=true,armed=false,revokeAt=0,admissions=0,providerChecks=0;
const check=(v:unknown,label:string)=>{assert(v,label);checks++;},nonce=()=>randomBytes(32).toString("base64url");
const store=createProjectBookingStore({root,now:()=>now,encryption:()=>({secret,keyId:"synthetic"}),authorize:()=>{if(armed&&++admissions===revokeAt)live=false;return true;}});
const plain=createProjectBookingService({store,now:()=>now}),form=(await plain.publicForm()).form;
const accepted:any=await plain.submit({idempotencyKey:"synthetic-confirmation-original",formId:form.formId,formVersion:form.version,formDigest:form.digest,answers:{project_type:"Sports or athlete",project_brief:"Synthetic private championship film.",name:"Synthetic",email:"synthetic@example.test"},website:"",startedAt:now-10000}),id=accepted.submission.id,path=join(root,(await readdir(root)).find(n=>n.endsWith(".json"))!);
await assert.rejects(()=>plain.stage(actor,id,{expectedVersion:1,requestId:nonce(),stage:"booked"}),(e:any)=>e.code==="PROJECT_BOOKING_CALENDAR_REQUIRED");checks++;
check((await plain.detail(actor,id)).submission.stage==="new","a date request alone cannot become booked");
const confirmed=createProjectBookingService({store,now:()=>now,confirmBooking:async(_actor,row)=>{providerChecks++;check(row.id===id&&Object.isFrozen(row),"confirmation uses the canonical current source");armed=true;return{assertCurrent(){if(!live)projectFail("PROJECT_BOOKING_CALENDAR_REQUIRED",409);}};}});
// Revoke between the pre-write calendar check and the final authority/fsync boundary.
revokeAt=3;admissions=0;const before=await readFile(path);
await assert.rejects(()=>confirmed.stage(actor,id,{expectedVersion:1,requestId:nonce(),stage:"booked"}),(e:any)=>e.code==="PROJECT_BOOKING_CALENDAR_REQUIRED");checks++;armed=false;
check((await readFile(path)).equals(before),"calendar receipt revoked during async write preserves original journal bytes");
check(!(await readdir(root)).some(n=>n.endsWith(".pending")),"owned failed publication is cleaned without recovery fiction");
live=true;revokeAt=999;admissions=0;const requestId=nonce(),value=await confirmed.stage(actor,id,{expectedVersion:1,requestId,stage:"booked"});armed=false;
check(value.submissions.find(s=>s.id===id)?.stage==="booked"&&providerChecks===2,"verified current receipt permits a durable booked decision");
const fence=await confirmed.prepareViewFence(value);live=false;assert.throws(()=>fence.assertCurrent());checks++;
await assert.rejects(()=>confirmed.prepareViewFence(value));checks++;
// An original acknowledged command stays an internal historical receipt; no new event is created.
const priorChecks=providerChecks,replay=await confirmed.stage(actor,id,{expectedVersion:1,requestId,stage:"booked"});
check(replay.replayed&&providerChecks===priorChecks,"exact original command retry returns history without a second provider mutation");
console.log(`PASS ${checks} calendar-bound project confirmation publication checks; synthetic only.`);
