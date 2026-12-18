/** Read-only source projections. Originals remain in their owning stores. */
import {createHash} from 'node:crypto';
import {constants,closeSync,existsSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {chicagoShotsNexProspexSourcePaths} from '../phantom-ai/chicagoshots-nexprospex-crm.js';
import {chicagoShotsCampaignSourcePath,listChicagoShotsCampaigns} from '../phantom-ai/chicagoshots-campaign-store.js';

export class ChicagoShotsSourceError extends Error {
 constructor(public code='STUDIO_SOURCE_UNAVAILABLE',public statusCode=503){super(code==='STUDIO_SOURCE_CHANGED'?'This source changed. Refresh its current page.':'The saved Studio source could not be verified.');}
}
const fail=(code?:string,status?:number):never=>{throw new ChicagoShotsSourceError(code,status);};
const string=(value:unknown,max=300)=>String(value??'').trim().slice(0,max);
const number=(value:unknown)=>{const n=Number(value??0);if(!Number.isFinite(n)||Math.abs(n)>1e13)fail();return n;};
function head(file:string,max=64*1024*1024):string {
 let parent=path.dirname(file);while(!existsSync(parent)){const next=path.dirname(parent);if(next===parent)fail();parent=next;}
 const parentIdentity=realpathSync(parent);
 if(!existsSync(file))return 'absent:'+parentIdentity;
 const original=lstatSync(file);if(!original.isFile()||original.isSymbolicLink()||original.nlink!==1||original.size>max)fail();
 const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
 try{const before=fstatSync(fd);if(before.dev!==original.dev||before.ino!==original.ino||before.size!==original.size)fail();
  const hash=createHash('sha256'),buffer=Buffer.alloc(65536);let total=0,count=0;
  while((count=readSync(fd,buffer,0,Math.min(buffer.length,max-total+1),null))>0){total+=count;if(total>max)fail();hash.update(buffer.subarray(0,count));}
  const after=fstatSync(fd),current=lstatSync(file);
  if(total!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||current.dev!==before.dev||current.ino!==before.ino||realpathSync(parent)!==parentIdentity)fail();
  return JSON.stringify([realpathSync(file),before.dev,before.ino,before.size,before.mtimeMs,before.ctimeMs,hash.digest('hex')]);
 }finally{closeSync(fd);}
}
function witness(files:string[]){const values=files.map(file=>head(file));const snapshotId=createHash('sha256').update(JSON.stringify(values)).digest('hex');return{snapshotId,assertCurrent(){if(files.some((file,i)=>head(file)!==values[i]))fail('STUDIO_SOURCE_CHANGED',409);}};}
function identifier(value:unknown){const s=String(value??'');if(!s||s.length>180||/[\x00-\x1f]/u.test(s))fail();return s;}
function contact(raw:Record<string,unknown>){return{id:identifier(raw.id??raw.lead_id),name:string(raw.name,200)||'Unnamed source contact',organization:string(raw.organization_name??raw.organization,300),role:string(raw.role,200),city:string(raw.city,120),state:string(raw.state,80),sport:string(raw.sport,160),email:string(raw.email,320),instagram:string(raw.instagram,300),website:string(raw.website,1000),stage:string(raw.outreach_stage??raw.altv_stage,160),readiness:string(raw.contact_status??raw.outreach_readiness,200),source:string(raw.lead_source,300)||'NexProspex',estimatedValue:number(raw.pipeline_value),confidenceQualified:number(raw.confidence_score)>=75,lastUpdated:string(raw.updated_at??raw.last_updated??raw.created_at,100)};}
export type ChicagoShotsSourcesOptions={crmRoot?:string;campaignFile?:string;now?:()=>number};
export function createChicagoShotsSources(options:ChicagoShotsSourcesOptions={}){
 const now=options.now||Date.now;
 async function contacts(input:{offset:number;limit:number;q?:string;snapshot?:string}){
  const {offset,limit}=input,q=String(input.q||'').trim().slice(0,180),configured=chicagoShotsNexProspexSourcePaths(),root=options.crmRoot||configured.root,
   sqlite=path.join(root,'storage/nexprospex.sqlite'),leads=path.join(root,'src/data/leads.json'),organizations=path.join(root,'src/data/organizations.json'),kind=existsSync(sqlite)?'sqlite' as const:'json_export' as const;
  const evidence=witness(kind==='sqlite'?[sqlite,sqlite+'-wal']:[leads,organizations]);
  if(input.snapshot&&input.snapshot!==evidence.snapshotId)fail('STUDIO_SOURCE_CHANGED',409);
  let rows:ReturnType<typeof contact>[]=[],total=0,matched=0,orgs=0,confidence=0,estimated=0;
  if(kind==='sqlite'){
   const db=new DatabaseSync(sqlite,{readOnly:true});
   try{db.exec('BEGIN');const aggregate=db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN confidence_score>=75 THEN 1 ELSE 0 END),0) AS confidence,COALESCE(SUM(pipeline_value),0) AS estimated FROM contacts WHERE archived_at IS NULL').get()!;
    total=number(aggregate.total);confidence=number(aggregate.confidence);estimated=number(aggregate.estimated);orgs=number(db.prepare('SELECT COUNT(*) AS total FROM organizations WHERE archived_at IS NULL').get()!.total);
    const search=q?' AND (name LIKE ? ESCAPE \'\\\' OR organization_name LIKE ? ESCAPE \'\\\' OR email LIKE ? ESCAPE \'\\\' OR city LIKE ? ESCAPE \'\\\' OR sport LIKE ? ESCAPE \'\\\')':'',term='%'+q.replace(/[\\%_]/gu,'\\$&')+'%',params=q?[term,term,term,term,term]:[];
    matched=number(db.prepare('SELECT COUNT(*) AS total FROM contacts WHERE archived_at IS NULL'+search).get(...params)!.total);
    if(limit)rows=(db.prepare('SELECT id,name,organization_name,role,city,state,sport,email,instagram,website,outreach_stage,contact_status,pipeline_value,lead_source,confidence_score,updated_at FROM contacts WHERE archived_at IS NULL'+search+' ORDER BY pipeline_value DESC,priority_score DESC,organization_name ASC,id ASC LIMIT ? OFFSET ?').all(...params,limit,offset) as Record<string,unknown>[]).map(contact);
    db.exec('COMMIT');
   }finally{db.close();}
  }else{
   if(!existsSync(leads)||!existsSync(organizations))fail();
   const all=JSON.parse(await readFile(leads,'utf8')) as unknown,org=JSON.parse(await readFile(organizations,'utf8')) as unknown;
   if(!Array.isArray(all)||all.length>20000||!Array.isArray(org)||org.length>20000)fail();
   const contacts=(all as unknown[]).map(value=>{if(!value||typeof value!=='object'||Array.isArray(value))fail();return contact(value as Record<string,unknown>);});
   const ids=new Set(contacts.map(row=>row.id));if(ids.size!==contacts.length)fail();
   total=contacts.length;orgs=(org as unknown[]).length;confidence=contacts.filter(row=>row.confidenceQualified).length;estimated=contacts.reduce((sum,row)=>sum+row.estimatedValue,0);
   const filtered=contacts.filter(row=>!q||[row.name,row.organization,row.email,row.city,row.sport].some(value=>value.toLocaleLowerCase().includes(q.toLocaleLowerCase()))).sort((a,b)=>b.estimatedValue-a.estimatedValue||a.organization.localeCompare(b.organization)||a.id.localeCompare(b.id));
   matched=filtered.length;if(limit)rows=filtered.slice(offset,offset+limit);
  }
  evidence.assertCurrent();const value={source:{id:'nexprospex',kind,readOnly:true,observedAt:new Date(now()).toISOString(),valueBasis:'legacy_estimate',snapshotId:evidence.snapshotId},summary:{contactsTotal:total,organizationsTotal:orgs,sourceConfidenceCount:confidence,estimatedPipelineValue:estimated},contacts:rows,counts:{total,matched,returned:rows.length,offset,nextOffset:limit&&offset+rows.length<matched?offset+rows.length:null}};
  return{value,assertCurrent:evidence.assertCurrent};
 }
 async function deliverables(){
  const file=chicagoShotsCampaignSourcePath(options.campaignFile),evidence=witness([file]),persisted=existsSync(file);
  if(persisted){const raw=JSON.parse(await readFile(file,'utf8')) as {schemaVersion?:unknown;campaigns?:unknown};if(raw.schemaVersion!==1||!Array.isArray(raw.campaigns)||raw.campaigns.length>100)fail();}
  const campaigns=await listChicagoShotsCampaigns(file);
  if(campaigns.length>100)fail();
  const rows=campaigns.map(row=>{if(!Array.isArray(row.deliverables)||row.deliverables.length>100||!Array.isArray(row.channels)||row.channels.length>8||!Array.isArray(row.history)||row.history.length>500)fail();return{id:identifier(row.id),name:string(row.name,200),serviceLine:string(row.serviceLine,200),dateLabel:string(row.dateLabel,100),targetOutcome:string(row.targetOutcome,500),attributionTag:string(row.attributionTag,180),provenance:row.provenance,createdAt:string(row.createdAt,100),updatedAt:string(row.updatedAt,100),channels:row.channels.map(value=>string(value,80)),deliverables:row.deliverables.map(item=>{if(!['planned','in_progress','ready_for_review','approved','published'].includes(item.status))fail();return{id:identifier(item.id),name:string(item.name,300),status:item.status};}),historyCount:row.history.length};});
  evidence.assertCurrent();return{value:{source:{id:'studio_campaigns',kind:persisted?'saved_journal':'starter_fallback',readOnly:true,observedAt:new Date(now()).toISOString(),snapshotId:evidence.snapshotId},campaigns:rows,counts:{campaigns:rows.length,savedPlans:rows.filter(row=>row.provenance==='saved_plan').length,starterTemplates:rows.filter(row=>row.provenance==='starter_template').length,deliverables:rows.filter(row=>row.provenance==='saved_plan').reduce((n,row)=>n+row.deliverables.length,0)}},assertCurrent:evidence.assertCurrent};
 }
 return{contacts,deliverables};
}
