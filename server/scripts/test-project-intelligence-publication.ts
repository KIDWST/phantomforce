/** Real encrypted journals + canonical source changes at post-fsync admission. */
import assert from 'node:assert/strict';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createProjectBookingStore } from '../src/business-workspaces/project-booking-storage.js';
import { createProjectBookingService } from '../src/business-workspaces/project-booking-service.js';
import { projectContentHash } from '../src/business-workspaces/project-booking-schema.js';
import { createProjectIntelligenceSource } from '../src/business-workspaces/project-intelligence-source.js';
import { createProjectIntelligenceStore } from '../src/business-workspaces/project-intelligence-storage.js';
import { createProjectIntelligenceService } from '../src/business-workspaces/project-intelligence-service.js';
import { ProjectInferenceError, type ProjectIntelligenceProvider } from '../src/business-workspaces/project-intelligence-provider.js';
import type { ProjectIntelligenceDocument } from '../src/business-workspaces/project-intelligence-schema.js';

let checks=0;
const check=(condition:unknown,label:string)=>{assert.ok(condition,label);checks++;},nonce=()=>randomBytes(32).toString('base64url');
const base=await mkdtemp(join(tmpdir(),'pf-ai-publication-')),projectRoot=join(base,'projects'),root=join(base,'analysis'),secret=randomBytes(64).toString('base64url');
const now=Date.parse('2026-12-07T18:00Z'),encryption=()=>({secret,keyId:'synthetic'}),actor={tenantId:'client-chicagoshots' as const,userId:'synthetic-owner',authSessionId:'synthetic-session'};
const projectStore=createProjectBookingStore({root:projectRoot,encryption,authorize:()=>true}),projects=createProjectBookingService({store:projectStore,now:()=>now});
const source=createProjectIntelligenceSource({root:projectRoot,encryption,authorize:()=>true,loadCurrentSession:async()=>({id:'db:'+actor.authSessionId,userId:actor.userId,authSessionId:actor.authSessionId,memberships:[{orgId:actor.tenantId,orgName:'Synthetic',role:'owner'}]}) as any});
const owner=createHash('sha256').update('project-intelligence:client-chicagoshots').digest('hex'),file=join(root,'project-intelligence_'+owner+'.json'),pending=file+'.pending';
let race:{state:string;id:string}|null=null,mutations=0,inferenceCalls=0,mode:'good'|'failure'='good',mainAtRace:Buffer|null=null;
async function optionalRead(path:string){try{return await readFile(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}}
function decoded(bytes:Buffer):ProjectIntelligenceDocument {
  const envelope=JSON.parse(bytes.toString('utf8')),key=createHash('sha256').update('phantomforce.project-intelligence.custody.key.v1\0').update(secret).digest(),cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.iv,'hex'));
  cipher.setAAD(Buffer.from(JSON.stringify(['phantomforce.project-intelligence.custody.v1',owner,envelope.revision,envelope.keyId])));cipher.setAuthTag(Buffer.from(envelope.tag,'hex'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.ciphertext,'base64')),cipher.final()]).toString('utf8'));
}
const store=createProjectIntelligenceStore({root,encryption,authorize:async(_actor,operation)=>{
  if(operation==='analyze'&&race){
    const staged=await optionalRead(pending);
    if(staged&&decoded(staged).analyses.at(-1)?.state===race.state){
      const {id}=race;race=null;mainAtRace=await optionalRead(file);mutations++;
      await projectStore.transaction(null,'submit',async tx=>{
        const submissions=structuredClone(tx.doc.submissions),row=submissions.find(item=>item.id===id)!;
        row.answers.project_brief='Changed canonical content during final journal admission '+mutations;
        row.contentHash=projectContentHash(row.formSnapshot,row.answers,row.attribution);
        await tx.save({...tx.doc,submissions});
      });
    }
  }
  return true;
}});
const result={summary:'A synthetic project needs review.',scope:'One film.',deliverables:['Film'],missingDetails:[],risks:[],followUpQuestions:[],pricingFactors:[]};
const selection={provider:'deepseek_api' as const,model:'synthetic-model',routeVersion:1,fingerprint:'a'.repeat(64)};
const provider={inspect:async()=>({readiness:{configured:true,routeSaved:true,providerSupported:true,credentialConfigured:true,modelConfigured:true,reason:null,provider:'deepseek_api',model:selection.model,routeVersion:1},selection}),assertSelection:async()=>{},generate:async()=>{
  inferenceCalls++;if(mode==='failure')throw new ProjectInferenceError('provider_failed',true);
  return{result,provenance:{provider:'deepseek_api',model:selection.model,routeVersion:1,generatedAt:new Date(now).toISOString(),providerCalled:true,usage:{inputTokens:null,outputTokens:null,totalTokens:null}}};
}} as ProjectIntelligenceProvider;
const service=createProjectIntelligenceService({store,source,provider,now:()=>now});
try{
  const form=(await projects.publicForm()).form;
  async function seed(label:string){const receipt=await projects.submit({idempotencyKey:'publication-'+label,formId:form.formId,formVersion:form.version,formDigest:form.digest,answers:{project_type:'Sports or athlete',name:'Synthetic client',email:'synthetic@example.test',project_brief:'A synthetic team film.'},website:'',startedAt:now-10000});assert.ok('submission'in receipt);return receipt.submission.id;}
  async function command(id:string){const view=await source.read(actor,id);return{expectedRevision:view.source.revision,formDigest:view.source.formDigest,contentHash:view.source.contentHash,requestId:nonce()};}
  async function clean(){check(!(await readdir(root)).some(name=>name.endsWith('.pending')||name.endsWith('.lock')),'only owned failed staging is cleared; no gate or stale ready residue');}

  const first=await seed('first-claim');race={id:first,state:'in_progress'};const beforeCalls=inferenceCalls;
  await assert.rejects(service.analyze(actor,first,await command(first)),(error:any)=>error.code==='PROJECT_INTELLIGENCE_CONFLICT');checks++;
  check(mutations===1&&mainAtRace===null&&await optionalRead(file)===null,'source changed after claim fsync cannot publish the first analysis journal');
  check(inferenceCalls===beforeCalls,'failed claim publication never dispatches inference');await clean();

  const baseline=await seed('saved-baseline'),saved=await service.analyze(actor,baseline,await command(baseline));
  check(saved.analysis?.state==='ready','unchanged canonical source can still publish a validated result');const original=await readFile(file);
  const second=await seed('next-claim');race={id:second,state:'in_progress'};const previousCalls=inferenceCalls;
  await assert.rejects(service.analyze(actor,second,await command(second)),(error:any)=>error.code==='PROJECT_INTELLIGENCE_CONFLICT');checks++;
  check((await readFile(file)).equals(original)&&mainAtRace?.equals(original),'late failed claim preserves all earlier encrypted journal bytes');
  check(inferenceCalls===previousCalls,'late failed next claim incurs no inference');await clean();

  for(const state of ['ready','attention'] as const){
    const id=await seed('outcome-'+state);mode=state==='ready'?'good':'failure';race={id,state};const body=await command(id),calls=inferenceCalls;
    await assert.rejects(service.analyze(actor,id,body),(error:any)=>error.code==='PROJECT_INTELLIGENCE_CONFLICT');checks++;
    const bytes=await readFile(file),doc=decoded(bytes),claim=doc.analyses.find(row=>row.requestId===body.requestId)!;
    check(inferenceCalls===calls+1&&claim.state==='in_progress'&&claim.result===null&&claim.provenance===null,'late source change prevents '+state+' outcome publication after exactly one inference');
    check(mainAtRace?.equals(bytes)&&doc.analyses.some(row=>row.id===saved.analysis!.id&&row.state==='ready'),'original encrypted claim and earlier result survive rejected '+state+' outcome unchanged');
    check((await service.get(actor,id)).analysis===null,'changed canonical source does not expose older outcome as current');
    await assert.rejects(service.analyze(actor,id,body));check(inferenceCalls===calls+1,'rejected old-source retry never dispatches a second inference');await clean();
  }
  check(mutations===4,'all races changed real canonical source only at existing post-fsync native admission');
  console.log(JSON.stringify({ok:true,suite:'project-intelligence-publication',checks,syntheticOnly:true,providerRequests:0,publicationRaces:mutations}));
}finally{
  const owned=resolve(base);assert.ok(owned.startsWith(resolve(tmpdir()))&&basename(owned).startsWith('pf-ai-publication-'));await rm(owned,{recursive:true,force:true});
}
