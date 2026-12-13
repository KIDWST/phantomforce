/** Explicit source-to-plan command. Never changes the original request, CRM, Calendar or provider. */
import {z} from 'zod';
import {createProjectProductionPlan,readProjectProductionPlan,projectProductionPlanViewFence,type BusinessRecord,type SavedProjectClientLookup} from './business-records.js';
import {createProjectIntelligenceSource,type ProjectIntelligenceSourceOptions} from './project-intelligence-source.js';
import {createProjectBookingStore} from './project-booking-storage.js';
import {createProjectBookingService} from './project-booking-service.js';
import {ProjectActorSchema,ProjectOpaque,ProjectDigest,projectContentHash,projectHash,type ProjectBookingActor} from './project-booking-schema.js';
export const ProjectHandoffCommand = z.object({
 expectedRevision: z.number().int().positive().safe(),
 formDigest: ProjectDigest,
 contentHash: ProjectDigest,
 requestId: ProjectOpaque,
 clientContactId: z.string().uuid().optional(),
}).strict();
export class ProjectHandoffError extends Error{constructor(public readonly code:string,public readonly statusCode=503,message?:string){super(message??(statusCode===403?'Current ChicagoShots manager access is required.':statusCode===409?'The original request or saved plan changed. Refresh before continuing.':'The production plan could not be verified. Your original brief was preserved.'));}}
function fail(code='PROJECT_HANDOFF_UNAVAILABLE',status=503):never{throw new ProjectHandoffError(code,status);}
export function createProjectHandoffService(options:ProjectIntelligenceSourceOptions&{recordRoot?:string;lookupClient?:SavedProjectClientLookup;admitWrite:(actor:ProjectBookingActor)=>Promise<void>}){
 const source=createProjectIntelligenceSource(options),recordRoot=options.recordRoot,admitWrite=options.admitWrite,views=new WeakMap<object,{actor:ProjectBookingActor;view:Awaited<ReturnType<typeof source.read>>;record:BusinessRecord|null;fence:{assertCurrent():void}}>();
 const actorOf=(value:ProjectBookingActor)=>Object.freeze(ProjectActorSchema.parse(structuredClone(value)));
 async function canonical(actor:ProjectBookingActor,id:string){ProjectOpaque.parse(id);const view=await source.read(actor,id),service=createProjectBookingService({store:createProjectBookingStore({root:options.root,encryption:options.encryption,now:options.now,authorize:async target=>!!target&&target.tenantId===actor.tenantId&&target.userId===actor.userId&&target.authSessionId===actor.authSessionId&&await options.authorize(actor)===true}),now:options.now}),detail=await service.detail(actor,id),row=detail.submission;
  if(row.formDigest!==view.source.formDigest||row.formVersion!==view.source.formVersion||projectContentHash(row.formSnapshot,row.answers,row.attribution,row.sportsCoverage)!==view.source.contentHash)fail('PROJECT_HANDOFF_CONFLICT',409);
  const fence=await source.prepareViewFence(view),binding={submissionId:id,formId:row.formSnapshot.formId,formVersion:row.formVersion,formDigest:row.formDigest,contentHash:view.source.contentHash};return{view,row,fence,binding};
 }
 function issued(actor:ProjectBookingActor,original:Awaited<ReturnType<typeof canonical>>,record:BusinessRecord|null,created=false){const value={source:{...original.view.source,formId:original.binding.formId},plan:record?structuredClone(record):null,created,externalActions:false};views.set(value,{actor,view:original.view,record:record?structuredClone(record):null,fence:original.fence});return value;}
 return{
  async get(rawActor:ProjectBookingActor,id:string){const actor=actorOf(rawActor),original=await canonical(actor,id),record=await readProjectProductionPlan(actor.tenantId,original.binding,recordRoot);await source.assertCurrent(original.view);original.fence=await source.prepareViewFence(original.view);return issued(actor,original,record);},
  async create(rawActor:ProjectBookingActor,id:string,raw:unknown){const actor=actorOf(rawActor),body=ProjectHandoffCommand.parse(structuredClone(raw));await admitWrite(actor);const original=await canonical(actor,id);
   if(body.formDigest!==original.binding.formDigest||body.contentHash!==original.binding.contentHash)fail('PROJECT_HANDOFF_CONFLICT',409);
   const role = (name:string) => {
    const field = original.row.formSnapshot.fields.find(field => field.visible && field.role === name);
    return field ? original.row.answers[field.id] : undefined;
   };
   const line = (value: unknown, max: number) => String(value??'').replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,max);
   const brief = String(role('brief') || '');
   const title = line(['Project', role('projectType'), role('name')].filter(Boolean).join(' — '),180);
   const commandFields = [actor.tenantId, actor.userId, id, body.expectedRevision, body.formDigest, body.contentHash, body.requestId];
   const commandHash = projectHash(body.clientContactId
    ? ['project-handoff-command-v2', ...commandFields, body.clientContactId]
    : ['project-handoff-command-v1', ...commandFields]);
   const linked=await readProjectProductionPlan(actor.tenantId,original.binding,recordRoot);if(!linked&&body.expectedRevision!==original.row.revision)fail('PROJECT_HANDOFF_CONFLICT',409);
   const result = await createProjectProductionPlan({
    tenantId: actor.tenantId, source: original.binding, actorId: actor.userId, requestId: body.requestId, commandHash, root: recordRoot,
    clientContactId: body.clientContactId, lookup: options.lookupClient,
    plan: {
     kind: 'project', title, status: 'draft', customer: line(role('name'),180), due: '',
     notes: [
      'Draft production plan from the original client project request.',
      'Original form '+original.binding.formVersion+'; open the linked request for all original questions and answers.',
      brief.length>4500 ? 'Brief excerpt:\n'+brief.slice(0,4500) : 'Original brief:\n'+brief,
     ].join('\n\n'),
     metadata: { checklist: ['Review original request','Confirm scope and deliverables','Review dates before scheduling'] },
    },
    admit: () => admitWrite(actor), assertCurrent: original.fence.assertCurrent,
   });
   return issued(actor,original,result.record,result.created);
  },
  async prepareViewFence(value:object){const saved=views.get(value);if(!saved)fail('PROJECT_HANDOFF_AUTHORITY',403);const sourceFence=await source.prepareViewFence(saved.view),planFence=projectProductionPlanViewFence(saved.actor.tenantId,saved.view.source.submissionId,saved.record,recordRoot);sourceFence.assertCurrent();planFence.assertCurrent();return{assertCurrent(){sourceFence.assertCurrent();planFence.assertCurrent();}};}
 };
}
export type ProjectHandoffService=ReturnType<typeof createProjectHandoffService>;
