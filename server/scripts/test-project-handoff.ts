import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {mkdtemp,readFile,readdir,writeFile,mkdir,rename} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import {z} from 'zod';
import {createProjectBookingStore} from '../src/business-workspaces/project-booking-storage.js';
import {createProjectBookingService} from '../src/business-workspaces/project-booking-service.js';
import {projectHash} from '../src/business-workspaces/project-booking-schema.js';
import {chicagoDate,recordedDate} from '../src/finance/recorded-business-date.js';
import {createProjectHandoffService} from '../src/business-workspaces/project-handoff-service.js';
import {registerProjectHandoffRoutes,PROJECT_HANDOFF_PATH as path} from '../src/business-workspaces/project-handoff-routes.js';
import {listBusinessRecords,updateBusinessRecord,BusinessRecordInput,BusinessRecordPatch,type SavedProjectClientLookup} from '../src/business-workspaces/business-records.js';
import {CHICAGOSHOTS_TENANT_ID,businessError,businessProfile,validBusinessTenant} from '../src/business-workspaces/business-scope.js';
let checks=0;const check=(v:unknown,n:string)=>{assert(v,n);checks++;},reject=async(fn:()=>unknown)=>{await assert.rejects(async()=>fn());checks++;},nonce=()=>randomBytes(32).toString('base64url'),base=await mkdtemp(join(tmpdir(),'pf-project-handoff-')),projectRoot=join(base,'projects'),recordRoot=join(base,'records'),secret=randomBytes(64).toString('base64url'),encryption=async()=>({secret,keyId:'synthetic'}),actor={tenantId:'client-chicagoshots' as const,userId:'synthetic-owner',authSessionId:'synthetic-session'},now=Date.parse('2026-12-07T16:00Z');
let role='owner',allowed=true,write=true,sourceChecks=0,writeChecks=0;
const load=async()=>({id:'db:'+actor.authSessionId,userId:actor.userId,authSessionId:actor.authSessionId,orgId:actor.tenantId,memberships:[{orgId:actor.tenantId,orgName:'Synthetic',role}]}) as any;
const store=createProjectBookingStore({root:projectRoot,encryption,now:()=>now,authorize:()=>true}),projects=createProjectBookingService({store,now:()=>now}),form=(await projects.publicForm()).form;
const submit=async(key:string,sportsCoverage?:'multi-date')=>{const r:any=await projects.submit({idempotencyKey:'synthetic-'+key,formId:form.formId,formVersion:form.version,formDigest:form.digest,answers:{project_type:'Sports or athlete',project_brief:'Original exact brief '+key,name:'Synthetic client',email:'synthetic@example.test',date_start:'2027-01-03'},website:'',startedAt:now-10000,attribution:{},sportsCoverage});return r.submission.id as string;},id=await submit('first','multi-date'),other=await submit('other');
const options={root:projectRoot,recordRoot,encryption,now:()=>now,loadCurrentSession:load,authorize:async()=>{sourceChecks++;return allowed&&role==='owner';},admitWrite:async()=>{writeChecks++;if(!allowed||role!=='owner'||!write)throw Object.assign(Error('synthetic denial'),{statusCode:403});}},service=createProjectHandoffService(options);
let view=await service.get(actor,id);check(view.plan===null&&view.externalActions===false,'GET shows no link before explicit owner command');check(!(await readdir(base)).includes('records'),'GET creates no production store or plan');
await store.transaction(actor,"read",({doc})=>{
  const current=doc.submissions.find(row=>row.id===id);
  check(current?.sportsCoverage==='multi-date'&&current.contentHash===view.source.contentHash,'production handoff uses the full content identity of a coverage request');
});
const body={expectedRevision:view.source.revision,formDigest:view.source.formDigest,contentHash:view.source.contentHash,requestId:nonce()};
let result=await service.create(actor,id,body),plan=result.plan!;check(result.created&&plan.status==='draft'&&plan.kind==='project'&&plan.due==='','explicit handoff creates only unbooked undated production draft');check(plan.projectRequestSource?.submissionId===id&&plan.projectRequestSource.contentHash===view.source.contentHash&&plan.projectRequestSource.formDigest===form.digest,'native record carries original immutable form/source identity');check(plan.notes.includes('Original exact brief')&&plan.customer==='Synthetic client','draft derives canonical original semantic brief/contact, no HTTP answer override');
const originalProjectBytes=await readFile(join(projectRoot,(await readdir(projectRoot)).find(n=>n.endsWith('.json'))!));check((await listBusinessRecords(actor.tenantId,recordRoot)).length===1,'one actual native production plan created');
const replay=await service.create(actor,id,body);check(!replay.created&&replay.plan?.id===plan.id,'exact command retry resolves same durable native plan');
const recordPath = join(recordRoot, createHash('sha256').update(actor.tenantId).digest('hex') + '.json');
const originalReceipts = JSON.parse(await readFile(recordPath, 'utf8')).projectHandoffs;
check(originalReceipts[0].commandHash === projectHash([
 'project-handoff-command-v1', actor.tenantId, actor.userId, id, body.expectedRevision, body.formDigest, body.contentHash, body.requestId,
]), 'commands without a client retain the release-base receipt hash');
const concurrent=await Promise.all(Array.from({length:6},()=>service.create(actor,id,{...body,requestId:nonce()})));check(concurrent.every(r=>r.plan?.id===plan.id)&&(await listBusinessRecords(actor.tenantId,recordRoot)).length===1,'same-process concurrent nonce/double-click requests create one source-linked plan');
await reject(()=>service.create(actor,id,{...body,expectedRevision:body.expectedRevision+1}));await reject(()=>service.create(actor,other,body));check((await listBusinessRecords(actor.tenantId,recordRoot)).length===1,'changed-body/cross-source original nonce cannot create or retarget another plan');
await updateBusinessRecord(actor.tenantId,plan.id,{title:'Owner edited working title',notes:'Owner working notes',expectedVersion:plan.version},actor.userId,recordRoot);result=await createProjectHandoffService(options).create(actor,id,body);check(result.plan?.title==='Owner edited working title'&&result.plan.version===2&&result.plan.notes==='Owner working notes','fresh service/restart retry returns current plan without overwriting owner edits');
check(!BusinessRecordInput.safeParse({kind:'project',title:'Forged',projectRequestSource:plan.projectRequestSource}).success&&!BusinessRecordPatch.safeParse({projectRequestSource:plan.projectRequestSource}).success,'generic HTTP create/update cannot forge server-owned source links');
check((await readFile(join(projectRoot,(await readdir(projectRoot)).find(n=>n.endsWith('.json'))!))).equals(originalProjectBytes),'handoff never mutates original request, stage or external Calendar');
const baseline=execFileSync('git',['show','8355e6e9:server/src/business-workspaces/business-records.ts'],{encoding:'utf8'}),ast=ts.createSourceFile('baseline.ts',baseline,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),code=ast.statements.filter(n=>!ts.isImportDeclaration(n)).map(n=>n.getFullText(ast)).join('\n').replace(/export /gu,'').replace(/import\.meta\.url/gu,JSON.stringify(new URL('../src/business-workspaces/business-records.ts',import.meta.url).href)),context=vm.createContext({createHash,randomUUID,mkdir,readFile,rename,writeFile,dirname,resolve,fileURLToPath,z,CHICAGOSHOTS_TENANT_ID,businessError,businessProfile,validBusinessTenant,chicagoDate,recordedDate,process});vm.runInContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText+';globalThis.old={listBusinessRecords,updateBusinessRecord};',context);
const oldRows=await context.old.listBusinessRecords(actor.tenantId,recordRoot);check(oldRows[0].projectRequestSource.submissionId===id,'exact release-base reader admits new optional source link');await context.old.updateBusinessRecord(actor.tenantId,plan.id,{notes:'Old compatible writer notes',expectedVersion:2},actor.userId,recordRoot);result=await service.create(actor,id,body);check(result.plan?.notes==='Old compatible writer notes'&&result.plan.projectRequestSource?.submissionId===id,'exact old native writer preserves source link/receipts and current plan edits');
const fence=await service.prepareViewFence(result);await updateBusinessRecord(actor.tenantId,plan.id,{notes:'Later edit',expectedVersion:3},actor.userId,recordRoot);assert.throws(()=>fence.assertCurrent());checks++;await reject(()=>service.prepareViewFence(structuredClone(result)));
allowed=false;await reject(()=>service.get(actor,id));allowed=true;role='member';await reject(()=>service.create(actor,id,{...body,requestId:nonce()}));role='owner';write=false;await reject(()=>service.create(actor,id,{...body,requestId:nonce()}));write=true;

const third=await submit('publication-source'),sourceBefore=await service.get(actor,third),commandBefore={expectedRevision:sourceBefore.source.revision,formDigest:sourceBefore.source.formDigest,contentHash:sourceBefore.source.contentHash,requestId:nonce()};let mutateAtPublication=true;
const raceService=createProjectHandoffService({...options,admitWrite:async()=>{if(mutateAtPublication){const names=await readdir(recordRoot).catch(()=>[]);if(names.some(n=>n.endsWith('.tmp'))){mutateAtPublication=false;await projects.stage(actor,third,{expectedVersion:1,requestId:nonce(),stage:'reviewing'});}}}});const beforeRace=(await listBusinessRecords(actor.tenantId,recordRoot)).length;await reject(()=>raceService.create(actor,third,commandBefore));check((await listBusinessRecords(actor.tenantId,recordRoot)).length===beforeRace,'source publication race cannot create an acknowledged plan under stale source head');
const clientId = randomUUID(), alternateClientId = randomUUID(), foreignClientId = randomUUID(), inactiveClientId = randomUUID();
const clientRows = [
 { id: clientId, orgId: actor.tenantId, name: 'Saved client name', organization: ' Saved client company ', status: 'won', type: 'client', crmStage: 'Active Client' },
 { id: alternateClientId, orgId: actor.tenantId, name: ' Another saved client ', organization: null, status: 'won', type: 'client', crmStage: 'Active Client' },
 { id: foreignClientId, orgId: 'occasionally-odd', name: 'Private other tenant name', organization: 'Private other tenant company', status: 'won', type: 'client', crmStage: 'Active Client' },
 { id: inactiveClientId, orgId: actor.tenantId, name: 'Inactive private name', organization: null, status: 'inactive', type: 'client', crmStage: 'Active Client' },
];
let clientReads = 0, clientSourceUnavailable = false;
const lookupClient: SavedProjectClientLookup = async (tenantId, contactId) => {
 assert.equal(tenantId, actor.tenantId);
 clientReads++;
 if (clientSourceUnavailable) throw businessError('BUSINESS_CLIENT_SOURCE_UNAVAILABLE', 'Synthetic provider failure.', 503);
 return clientRows.find(client => client.id === contactId) ?? null;
};
const handoffCommand = async (submissionId: string) => {
 const { source } = await service.get(actor, submissionId);
 return { expectedRevision: source.revision, formDigest: source.formDigest, contentHash: source.contentHash, requestId: nonce() };
};
const app=Fastify({logger:false}),session={id:'db:'+actor.authSessionId,userId:actor.userId,authSessionId:actor.authSessionId,orgId:actor.tenantId,businessTenantId:actor.tenantId,memberships:[{orgId:actor.tenantId,orgName:'Synthetic',role:'owner'}]};let denyAtSend=false,editAtSend=false;
app.addHook('onSend',async request=>{if(request.url.startsWith(path)){if(denyAtSend){denyAtSend=false;role='member';}if(editAtSend){editAtSend=false;const current=(await listBusinessRecords(actor.tenantId,recordRoot)).find(r=>r.id===plan.id)!;await updateBusinessRecord(actor.tenantId,plan.id,{notes:'After handler edit',expectedVersion:current.version},actor.userId,recordRoot);}}});registerProjectHandoffRoutes(app,{projectRoot,recordRoot,encryption,now:()=>now,loadCurrentSession:load,canWrite:async()=>write,lookupClient,authorize:(req,reply)=>{if(req.headers.authorization==='Bearer synthetic')return structuredClone(session) as any;reply.code(401).send({ok:false});return undefined;}});
const headers={origin:'https://app.phantomforce.online',authorization:'Bearer synthetic','content-type':'application/json','x-phantomforce-business':actor.tenantId,'x-phantomforce-session':actor.authSessionId},url=path+'/submissions/'+id;
try{let r=await app.inject({url});check(r.statusCode===401,'anonymous native handoff read denied');r=await app.inject({url,headers:{...headers,'x-phantomforce-business':'other'}});check(r.statusCode===403,'cross-tenant read denied');r=await app.inject({url,headers});check(r.statusCode===200&&r.json().plan.id===plan.id&&r.headers['cache-control']==='private, no-store','native GET returns linked current saved plan behind private scope');
 r=await app.inject({method:'POST',url:url+'/plan',headers:{...headers,origin:'https://evil.example'},payload:body});check(r.statusCode===403,'cross-origin command cannot create native plan');r=await app.inject({method:'POST',url:url+'/plan',headers,payload:{...body,answers:{name:'forged'}}});check(r.statusCode===400,'browser cannot override canonical brief/contact');r=await app.inject({method:'POST',url:url+'/plan',headers,payload:body});check(r.statusCode===200&&r.json().plan.id===plan.id&&!r.json().created&&r.json().externalActions===false,'native POST exact retry resolves same current ACK without external action');
 denyAtSend=true;r=await app.inject({url,headers});check(r.statusCode===403&&!r.body.includes('Owner edited'),'late manager demotion strips already-read saved plan');role='owner';editAtSend=true;r=await app.inject({url,headers});check(r.statusCode===409&&!r.body.includes('Later edit'),'late native plan edit blocks stale response');write=false;r=await app.inject({method:'POST',url:url+'/plan',headers,payload:{...body,requestId:nonce()}});check(r.statusCode===403,'fresh entitlement required on every write');write=true;
 const linked=(await listBusinessRecords(actor.tenantId,recordRoot))[0]!;check(linked.projectRequestSource?.submissionId===id&&sourceChecks>0&&writeChecks>0,'original source link retained through current native authority and later edits');
 const postPlan = (submissionId: string, payload: Record<string, unknown>) => app.inject({method:'POST',url:path+'/submissions/'+submissionId+'/plan',headers,payload});
 const selected = { ...await handoffCommand(other), clientContactId: clientId };
 const beforeClientSelection = await readFile(recordPath);
 for (const clientContactId of [foreignClientId, inactiveClientId, randomUUID()]) {
  const unavailable = await postPlan(other, { ...selected, clientContactId });
  check(unavailable.statusCode===409 && unavailable.json().code==='PROJECT_HANDOFF_CLIENT_UNAVAILABLE' && !unavailable.body.includes('Private'), 'missing, inactive and cross-tenant contacts share a private failure response');
 }
 r = await postPlan(other, { ...selected, clientContactId: null });
 check(r.statusCode===400 && clientReads===3, 'non-UUID client fails before contact lookup');
 clientSourceUnavailable = true;
 r = await postPlan(other, selected);
 check(r.statusCode===503 && !r.body.includes('Synthetic provider failure'), 'unavailable CRM defers saving without leaking source details');
 clientSourceUnavailable = false;
 check((await readFile(recordPath)).equals(beforeClientSelection), 'rejected choices leave projects and receipts untouched');
 const attachedResponses = await Promise.all([postPlan(other, selected), postPlan(other, selected)]);
 check(attachedResponses.every(response => response.statusCode===200) && attachedResponses.filter(response => response.json().created).length===1 && clientReads===5, 'simultaneous identical selections resolve one project and perform one client lookup');
 const attached = attachedResponses[0].json().plan;
 check(attached.clientContactId===clientId && attached.customer==='Saved client company' && attached.status==='draft' && attached.due==='' && attached.projectRequestSource.submissionId===other, 'native draft attaches exact saved company/client and retains original source and blank due date');
 r = await postPlan(other, { ...selected, clientContactId: alternateClientId });
 check(r.statusCode===409 && r.json().code==='PROJECT_HANDOFF_CONFLICT', 'one request ID cannot be replayed with a different client');
 r = await postPlan(other, { ...selected, clientContactId: alternateClientId, requestId: nonce() });
 check(r.statusCode===409 && r.json().code==='PROJECT_HANDOFF_CONFLICT', 'new intent cannot replace a saved project association');
 r = await postPlan(id, { ...await handoffCommand(id), clientContactId: alternateClientId });
 check(r.statusCode===409 && r.json().code==='PROJECT_HANDOFF_CONFLICT', 'a new intent cannot apply a client retroactively to an existing unlinked draft');
 clientSourceUnavailable = true;
 r = await postPlan(other, selected);
 check(r.statusCode===200 && !r.json().created && r.json().plan.id===attached.id && r.json().plan.clientContactId===clientId && clientReads===5, 'acknowledging the saved draft stays available during CRM outage');
 clientSourceUnavailable = false;
 const fallbackId = await submit('client-name-fallback');
 r = await postPlan(fallbackId, { ...await handoffCommand(fallbackId), clientContactId: alternateClientId });
 check(r.statusCode===200 && r.json().plan.customer==='Another saved client', 'a saved client without a company uses the saved name');
 const attachedCurrent = await app.inject({url:path+'/submissions/'+other,headers});
 check(attachedCurrent.json().plan.clientContactId===clientId && (await listBusinessRecords(actor.tenantId,recordRoot)).filter(row=>row.projectRequestSource?.submissionId===other).length===1, 'native read and durable project index agree on exact client and submission');
 console.log(`PASS ${checks} real-store/native HTTP project handoff/compatibility checks; synthetic only.`);
}finally{await app.close();}
