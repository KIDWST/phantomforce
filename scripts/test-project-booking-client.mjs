import assert from 'node:assert/strict';
import { createProjectBookingClient, projectBookingSettingsView, projectBookingDefinition, projectBookingPreview, PROJECT_BOOKING_LANDING_LABELS } from '../app/js/project-booking-settings.js';
export const tenant = 'client-chicagoshots', submissionId = 'S'.repeat(43);
export function projectFixture() {
  const field = (id,type,label,role,options=[]) => ({id,type,label,help:'',placeholder:'',required:false,visible:true,options,...(role?{role}:{})});
  const form = { title:'Describe your project',intro:'Tell us about the production. Dates are flexible.',submitLabel:'Send project request',successMessage:'Your project request was received for review.',fields:[field('project','select','Project type','projectType',['Sports','Wedding']),field('brief','textarea','Your detailed brief','brief'),field('date','date','First project date','dateStart'),field('last_date','date','Last project date','dateEnd'),field('name','text','Your name','name'),field('email','email','Your email','email'),field('deliverables','multiselect','Deliverables','deliverables',['Film','Photos']),field('permission','checkbox','Location permission discussed')] };
  const published = { ...form,formId:'F'.repeat(43),version:1,digest:'a'.repeat(64),enabled:true };
  const summary = {name:'Synthetic client',email:'synthetic@example.invalid',phone:'',projectType:'Sports',dateStart:'2020-01-03',dateEnd:'2020-01-05',timeStart:'',timeEnd:'',location:'Chicago',budget:'Flexible',brief:'A detailed project brief',deliverables:'Film',reference:''};
  return {ok:true,tenant_id:tenant,canManage:true,version:3,published,draft:null,submissions:[{id:submissionId,status:'requested',stage:'new',revision:1,createdAt:'2026-12-07T16:00:00.000Z',formVersion:1,formDigest:published.digest,summary,answerCount:7}],counts:{totalSubmissions:1,returnedSubmissions:1,offset:0,nextOffset:null}};
}
export function projectDetailFixture() { const source = projectFixture(); return {ok:true,tenant_id:tenant,canManage:true,version:source.version,submission:{...source.submissions[0],formSnapshot:structuredClone(source.published),answers:{project:'Sports',brief:'Full original brief\n<img src=x onerror=alert(1)>',date:'2020-01-03',last_date:'2020-01-05',name:'Synthetic client',email:'synthetic@example.invalid',deliverables:['Film'],permission:false}}}; }
export async function runProjectBookingClientChecks() {
  let checks=0; const check=(condition,name)=>{assert.ok(condition,name);checks++;}, reject=async(work)=>{await assert.rejects(work);checks++;};
  let raw=projectFixture(), result=projectBookingSettingsView(raw,tenant);
  check(result.submissions[0].summary.dateStart==='2020-01-03','project dates are retained literally, including past dates');
  check(result.submissions[0].status==='requested'&&result.submissions[0].stage==='new','request receipt and internal stage stay separate');
  check(!JSON.stringify(result.submissions).includes('formSnapshot')&&Object.isFrozen(result),'bounded summaries do not duplicate full briefs');
  const sportsPage = projectFixture(), sportsRow = sportsPage.submissions[0];
  sportsRow.summary.projectType = 'Sports or athlete';
  sportsRow.sportsCoverage = 'multi-date';
  check(projectBookingSettingsView(sportsPage,tenant).submissions[0].sportsCoverage === 'multi-date','The reviewed sports booking path is retained in the private list.');
  sportsRow.sportsCoverage = 'constructor';
  check(!Object.hasOwn(projectBookingSettingsView(sportsPage,tenant).submissions[0],'sportsCoverage'),'An unknown coverage value is omitted without losing the saved request.');
  sportsRow.summary.projectType = 'Wedding';
  sportsRow.sportsCoverage = 'single-game';
  check(!Object.hasOwn(projectBookingSettingsView(sportsPage,tenant).submissions[0],'sportsCoverage'),'A non-Sports request cannot show a Sports booking path.');
  check(JSON.stringify(raw)===JSON.stringify(projectFixture()),'input not mutated');
  const recordedSource={campaign:'winter-league-test',source:'email',medium:'outreach',content:'opening-reel-1',landingPath:'/sports'};
  raw.submissions[0].sourceEvidence=recordedSource;
  assert.deepEqual(projectBookingSettingsView(raw,tenant).submissions[0].sourceEvidence,recordedSource);
  check(Object.isFrozen(projectBookingSettingsView(raw,tenant).submissions[0].sourceEvidence),'The safe website source is copied and frozen.');
  raw.submissions[0].sourceEvidence={...recordedSource,landingPath:'/sports/football-coverage'};
  const footballLanding=projectBookingSettingsView(raw,tenant).submissions[0].sourceEvidence.landingPath;
  check(PROJECT_BOOKING_LANDING_LABELS[footballLanding]==='Football coverage','The canonical football landing has a public-facing source label in Requests.');
  raw.submissions[0].sourceEvidence={...recordedSource,landingPath:'/sports/basketball-coverage'};
  const basketballLanding=projectBookingSettingsView(raw,tenant).submissions[0].sourceEvidence.landingPath;
  check(PROJECT_BOOKING_LANDING_LABELS[basketballLanding]==='Basketball coverage','The canonical basketball landing has a source label in Requests.');
  raw.submissions[0].sourceEvidence={campaign:'<script>',source:'email',medium:'',content:'<script>',landingPath:'/sports?private=1'};
  const projected=projectBookingSettingsView(raw,tenant).submissions[0].sourceEvidence;
  check(projected?.source==='email'&&!projected.campaign&&!projected.landingPath,'Unsafe optional labels and noncanonical URLs cannot enter the saved request view.');
  check(projectBookingDefinition({...raw.published,fields:[]}).fields.length===0,'owner can remove every question without forced contact/call fields');
  const preview=projectBookingPreview(raw.published); check(preview.includes('type="date"')&&!preview.includes(' min=')&&!preview.includes('fetch('),'preview uses native flexible date fields and no transport');
  raw.published.fields[0].label='<img src=x onerror=alert(1)>'; check(projectBookingPreview(raw.published).includes('&lt;img')&&!projectBookingPreview(raw.published).includes('<img'),'preview escapes user-edited labels');
  for(const change of [r=>r.tenant_id='foreign',r=>r.published.fields[0].type='script',r=>r.published.fields[0].options=[],r=>r.published.fields[0].options=['Same','Same'],r=>r.published.fields[0].role='email',r=>r.published.fields[0].id='constructor',r=>{r.published.fields[0].visible=false;r.published.fields[0].required=true},r=>r.counts.returnedSubmissions=2,r=>r.submissions[0].stage='calendar-confirmed',r=>r.submissions[0].revision=0]) {
    raw=projectFixture();change(raw);assert.throws(()=>projectBookingSettingsView(raw,tenant));checks++;
  }
  function fixture(fetcher){const scope={tenant,token:'synthetic-token',session:'synthetic-login',identity:'owner'},events=new EventTarget();let clears=0;const client=createProjectBookingClient({getTenant:()=>scope.tenant,getToken:()=>scope.token,getSessionId:()=>scope.session,getIdentity:()=>scope.identity,eventTarget:events,fetcher,onInvalidate:()=>clears++});return{client,scope,events,clears:()=>clears};}
  const calls=[];let f=fixture(async(url,init)=>{calls.push({url,init});return Response.json(url.endsWith('/'+submissionId)?projectDetailFixture():projectFixture());});
  await f.client.load();check(calls.length===1&&calls[0].init.method==='GET','loading never publishes or creates anything');
  check(calls[0].init.headers['x-phantomforce-business']===tenant&&calls[0].init.headers.Authorization==='Bearer synthetic-token'&&calls[0].init.headers['x-phantomforce-session']==='synthetic-login','native scope headers');
  check(calls[0].init.cache==='no-store'&&calls[0].init.redirect==='error'&&calls[0].init.referrerPolicy==='no-referrer','private bounded transport');
  const detail=await f.client.detail(submissionId);check(detail.submission.answers.brief.includes('Full original')&&detail.submission.formSnapshot.version===1,'explicit detail returns immutable original questions and full answers');
  const evidenceFixture=fixture(async()=>{const data=projectDetailFixture();return Response.json({...data,submission:{...data.submission,sourceEvidence:recordedSource,attribution:{referrerUrl:'https://private.example'}}});});
  const evidenceDetail=await evidenceFixture.client.detail(submissionId);
  assert.deepEqual(evidenceDetail.submission.sourceEvidence,recordedSource);
  check(!Object.hasOwn(evidenceDetail.submission,'attribution')&&!detail.submission.sourceEvidence,'Only projected source fields are retained and older requests keep working.');
  evidenceFixture.client.destroy();
  const coverageDetail = projectDetailFixture(), sportsDetail = coverageDetail.submission;
  const projectField = sportsDetail.formSnapshot.fields.find(field => field.role === 'projectType');
  projectField.id = 'request_category';
  projectField.options = ['Sports or athlete', 'Wedding'];
  delete sportsDetail.answers.project;
  sportsDetail.answers.request_category = 'Sports or athlete';
  sportsDetail.sportsCoverage = 'single-game';
  const coverageFixture = fixture(async()=>Response.json(coverageDetail));
  check((await coverageFixture.client.detail(submissionId)).submission.sportsCoverage === 'single-game','Details verify the booking path using the saved project-type role, including a renamed question.');
  projectField.visible = false;
  check(!Object.hasOwn((await coverageFixture.client.detail(submissionId)).submission,'sportsCoverage'),'Hidden project questions cannot establish a booking path.');
  projectField.visible = true;
  sportsDetail.sportsCoverage = ['single-game'];
  check(!Object.hasOwn((await coverageFixture.client.detail(submissionId)).submission,'sportsCoverage'),'Details omit malformed coverage without discarding the original brief.');
  coverageFixture.client.destroy();
  await f.client.saveDraft(projectBookingDefinition(projectFixture().published),3);check(JSON.parse(calls.at(-1).init.body).expectedVersion===3&&calls.at(-1).url.endsWith('/draft'),'draft uses reviewed CAS and explicit save');
  await f.client.publish('b'.repeat(64),4);check(JSON.parse(calls.at(-1).init.body).draftDigest==='b'.repeat(64),'publish pins acknowledged draft digest');
  await f.client.pause(false,5);check(JSON.parse(calls.at(-1).init.body).enabled===false,'pause is explicit and independent of submissions');
  await f.client.stage(submissionId,{expectedVersion:1,requestId:'R'.repeat(43),stage:'reviewing'});check(calls.at(-1).url.endsWith('/status')&&JSON.parse(calls.at(-1).init.body).expectedVersion===1,'internal status pins row revision and original request identity');
  await f.client.more(100);check(calls.at(-1).url.endsWith('?offset=100'),'bounded pagination');f.client.destroy();
  const clientFields={expectedRevision:1,formDigest:'a'.repeat(64),contentHash:'b'.repeat(64),company:'Synthetic Media LLC'};
  const clientReceipt={ok:true,tenant_id:tenant,canManage:true,contactId:'00000000-0000-4000-8000-000000000451',
    result:'created',source:{submissionId,formVersion:1,revision:1,formDigest:clientFields.formDigest,contentHash:clientFields.contentHash}};
  const clientCalls=[];
  f=fixture(async(url,init)=>{clientCalls.push({url,init});return Response.json(clientReceipt);});
  assert.deepEqual(await f.client.saveClient(submissionId,clientFields,1),{contactId:clientReceipt.contactId,result:'created'});
  check(clientCalls.length===1&&clientCalls[0].url.endsWith('/submissions/'+submissionId+'/client')&&
    clientCalls[0].init.method==='POST'&&clientCalls[0].init.headers['x-phantomforce-business']===tenant&&
    JSON.stringify(JSON.parse(clientCalls[0].init.body))===JSON.stringify(clientFields),
    'Client save sends only the reviewed company and exact source revision and digests.');
  f.client.destroy();
  for(const altered of [
    {...clientReceipt,tenant_id:'foreign'},
    {...clientReceipt,canManage:false},
    {...clientReceipt,contactId:'missing'},
    {...clientReceipt,source:{...clientReceipt.source,submissionId:'X'.repeat(43)}},
    {...clientReceipt,source:{...clientReceipt.source,revision:2}},
    {...clientReceipt,source:{...clientReceipt.source,contentHash:'d'.repeat(64)}},
  ]){
    f=fixture(async()=>Response.json(altered));
    await reject(f.client.saveClient(submissionId,clientFields,1));
    f.client.destroy();
  }
  for(const mutate of [s=>s.tenant='foreign',s=>s.token='changed',s=>s.session='new',s=>s.identity='revoked-role']){f=fixture(async()=>Response.json(projectFixture()));mutate(f.scope);await reject(f.client.load());check(!f.client.active()&&f.clears()===1,'scope mutation clears client');}
  for(const type of ['pf:business-switch-start','pf:session-change','pagehide']){let finish,signal;f=fixture((url,init)=>{signal=init.signal;return new Promise(resolve=>finish=resolve)});const pending=f.client.load();f.events.dispatchEvent(new Event(type));finish(Response.json(projectFixture()));await reject(pending);check(signal.aborted,'held response aborted on '+type);}
  for(const status of [400,401,403,409,500]){f=fixture(async()=>Response.json({ok:false,error:'SECRET_DIAGNOSTIC'}, {status}));try{await f.client.load();assert.fail()}catch(error){check(error.status===status&&!error.message.includes('SECRET_DIAGNOSTIC'),'safe fixed error '+status)}f.client.destroy();}
  for(const status of [401,403]){
    let read=false,canceled=false;
    f=fixture(async()=>({status,ok:false,body:{cancel(){canceled=true;return new Promise(()=>{})},getReader(){read=true;throw Error('denial body must not be read')}},text(){read=true;return new Promise(()=>{})}}));
    const outcome=await Promise.race([f.client.load().then(()=>false,error=>error.status===status),new Promise(resolve=>setTimeout(()=>resolve(false),100))]);
    check(outcome&&canceled&&!read&&!f.client.active()&&f.clears()===1,'held '+status+' purges without body or cancellation wait');
    f=fixture(async()=>new Response('<html>PRIVATE_DENIED</html>',{status,headers:{'content-type':'text/html'}}));await reject(f.client.load());check(!f.client.active()&&f.clears()===1,'HTML '+status+' is authority denial, never a contract fallback');
  }
  f=fixture(async()=>Response.json({...projectFixture(),tenant_id:'foreign'}));await reject(f.client.load());f.client.destroy();
  f=fixture(async()=>Response.json({...projectDetailFixture(),submission:{...projectDetailFixture().submission,id:'Z'.repeat(43)}}));await reject(f.client.detail(submissionId));f.client.destroy();
  f=fixture(async()=>new Response('x'.repeat(2*1024*1024+1)));await reject(f.client.load());f.client.destroy();
  return{ok:true,checks,syntheticOnly:true,providerRequests:0,realSubmissions:0};
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/test-project-booking-client.mjs'))console.log(JSON.stringify(await runProjectBookingClientChecks()));
