import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { registerMetricoolAnalyticsRoutes } from "../src/business-workspaces/metricool-routes.js";
import { createMetricoolStore } from "../src/connectors/metricool-store.js";
import { createMetricoolMcpClient, METRICOOL_MCP_CALLBACK_URI, MetricoolMcpError, type MetricoolReadTool } from "../src/connectors/metricool-mcp-client.js";
import { metricoolVideoFields, metricoolVideoPeriod, metricoolVideoProfiles, metricoolVideoReport, type MetricoolVideoField, type MetricoolVideoProfile } from "../src/connectors/metricool-video-data.js";
import { parseMetricoolVideos } from "../../app/js/metricool-video-library.js";

let checks=0;
const check=(value:unknown,label:string)=>{assert.ok(value,label);checks++;};
const equal=(value:unknown,expected:unknown,label:string)=>{assert.deepEqual(value,expected,label);checks++;};
const fails=(work:()=>unknown,label:string)=>{assert.throws(work);checks++;};
const at=Date.parse("2026-12-04T18:00:00Z"),observedAt=new Date(at).toISOString();
const catalog=(profile:MetricoolVideoProfile)=>profile.specs.map(spec=>({fieldId:spec.id,network:profile.network,connector:profile.connector,metricLabel:"Verified "+spec.id,metricName:"name_"+spec.id,dataAggregation:spec.kind==="metric"?"SUM":"SINGLE"}));
function values(fields:readonly MetricoolVideoField[],changes:Record<string,unknown>={}){
  return fields.map(field=>Object.hasOwn(changes,field.id)?changes[field.id]:({date:"20261202",datetime:"2026-12-02T12:00:00Z",id:"opaque-video-1",url:"https://www.youtube.com/watch?v=abcdefghijk",thumbnail:"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",title:"PRIVATE_VIDEO_CANARY",caption:"PRIVATE_VIDEO_CANARY caption",type:"video",metric:"0.0"} as Record<string,unknown>)[field.kind]);
}
const yt=metricoolVideoProfiles("youtube")[0]!,ig=metricoolVideoProfiles("instagram")[0]!,fb=metricoolVideoProfiles("facebook"),ytFields=metricoolVideoFields(catalog(yt),yt),period=metricoolVideoPeriod(30,at,"America/Chicago");
const report=(data:unknown,fields=ytFields)=>metricoolVideoReport({brandId:"42",network:"youtube",period,observedAt,reports:[{profile:yt,fields,data}]});
equal(period,{from:"2026-11-04",to:"2026-12-03",fromInstant:"2026-11-04T00:00:00-06:00",toInstant:"2026-12-03T23:59:59-06:00",timezone:"America/Chicago",days:30},"Requested history covers exact complete brand-calendar days");
equal(metricoolVideoPeriod(365,at).from,"2025-12-04","One-year history remains explicitly bounded");
check(metricoolVideoPeriod(30,Date.parse("2026-03-22T18:00:00Z"),"America/Chicago").fromInstant.endsWith("-06:00"),"Range start retains its own DST offset");
fails(()=>metricoolVideoPeriod(31 as 30,at),"Unknown history size denied");
fails(()=>metricoolVideoPeriod(30,at,"not-a-timezone"),"Unknown timezone denied");
equal(metricoolVideoProfiles("tiktok"),[],"Unsupported TikTok video profile is not fabricated");
equal(metricoolVideoFields(catalog(yt).reverse(),yt).map(field=>field.id),ytFields.map(field=>field.id),"Verified fields are requested in one exact stable order");
fails(()=>metricoolVideoFields([...catalog(yt),catalog(yt)[0]],yt),"Duplicate selected field metadata denied");
fails(()=>metricoolVideoFields(catalog(yt).map(field=>({...field,network:"facebook"})),yt),"Cross-network field metadata denied");
fails(()=>metricoolVideoFields(catalog(yt).filter(field=>field.fieldId!=="YTVV04"),yt),"A content ID field is mandatory");
equal(report({rows:[]}).rows,[],"Empty provider rows remain an honest empty response");
check(report({rows:[]}).coverage.detail.includes("do not establish an empty account"),"Empty response never claims no account uploads");
const two=report({rows:[values(ytFields),values(ytFields,{YTVV04:"other-upload",YTVV06:null})]});
equal(two.rows.length,2,"Repeated publication dates retain distinct upload IDs");
equal(two.rows.find(row=>row.contentId==="opaque-video-1")!.metrics.find(metric=>metric.id==="YTVV06")!.value,0,"Measured zero preserved");
equal(two.rows.find(row=>row.contentId==="other-upload")!.metrics.find(metric=>metric.id==="YTVV06")!.value,null,"Unavailable metric is not coerced to zero");
equal(two.rows[0]!.id.length,43,"Upload key is stable opaque scoped digest");
equal(report({rows:[values(ytFields),values(ytFields)]}).rows.length,1,"Exact duplicated upload row is deduplicated");
fails(()=>report({rows:[values(ytFields),values(ytFields,{YTVV06:99})]}),"Conflicting repeated upload observations are not silently merged");
fails(()=>report({rows:[values(ytFields,{YTVV04:null})]}),"Missing row identity denied");
fails(()=>report({rows:[values(ytFields,{YTVV06:"maybe seven"})]}),"Metric prose is never parsed as a number");
equal(report({rows:[values(ytFields,{YTVV06:-1})]}).rows[0]!.metrics.find(metric=>metric.id==="YTVV06")!.value,-1,"YouTube invalid-view subtraction remains a signed observation");
const adjusted=report({rows:[values(ytFields,{YTVV06:"-2.0"})]});
equal(adjusted.rows[0]!.metrics.find(metric=>metric.id==="YTVV06")!.value,-2,"Numeric provider view adjustments retain their sign");
equal(parseMetricoolVideos({ok:true,tenant_id:"client-chicagoshots",canManage:true,connection:{version:1},videoReport:adjusted}).videoReport.rows[0]!.metrics.find(metric=>metric.id==="YTVV06")!.value,-2,"Signed view observation survives the real frontend boundary");
fails(()=>report({rows:[values(ytFields,{YTVV07:-1})]}),"Negative watch minutes remain invalid");
fails(()=>report({rows:[values(ytFields,{YTVV09:-1})]}),"Other negative counts remain invalid");
fails(()=>report({rows:[values(ytFields,{YTVV06:-1e15-1})]}),"Signed view adjustments remain bounded");
fails(()=>report({rows:[values(ytFields,{YTVV06:1.5})]}),"Fractional count denied");
fails(()=>report({rows:[values(ytFields,{YTVV02:"2026-12-02 99:00:00"})]}),"Malformed local clock denied");
fails(()=>report({rows:[values(ytFields,{YTVV01:"20261231"})]}),"Future publication date denied");
const offsetNow=Date.parse("2026-12-04T11:30:00Z"),offsetPeriod=metricoolVideoPeriod(30,offsetNow,"Pacific/Kiritimati");
const offsetReport=(publicationDate:string)=>metricoolVideoReport({brandId:"42",network:"youtube",period:offsetPeriod,observedAt:new Date(offsetNow).toISOString(),reports:[{profile:yt,fields:ytFields,data:{rows:[values(ytFields,{YTVV01:publicationDate,YTVV02:"2026-12-05T00:30:00+14:00"})]}}]});
equal(offsetReport("20261205").rows[0]!.publishedDate,"2026-12-05","A valid next-UTC-day publication remains valid in the positive-offset brand calendar");
equal(offsetReport("20261205").rows[0]!.publishedAt,"2026-12-04T10:30:00.000Z","Verified publication instant remains earlier than observation");
fails(()=>offsetReport("20261206"),"An actually future brand-calendar date remains denied");
const rawTime=report({rows:[values(ytFields,{YTVV07:"2.5",YTVV08:"00:17.5"})]}).rows[0]!;
equal(rawTime.metrics.find(metric=>metric.id==="YTVV07")!.unit,"minutes","Only verified watch-minutes unit is asserted");
equal(rawTime.metrics.find(metric=>metric.id==="YTVV08")!.value,"00:17.5","Unknown watch duration is retained without conversion");
equal(rawTime.metrics.find(metric=>metric.id==="YTVV08")!.unit,"unknown","Unknown duration unit remains unknown");
const local=report({rows:[values(ytFields,{YTVV02:"2026-12-02 12:00:00"})]}).rows[0]!;
equal(local.publishedAt,null,"Offset-free publication timestamp does not invent an instant");
equal(local.publishedDate,"2026-12-02","Provider publication calendar date remains available");
equal(report({schema:ytFields.map(field=>({fieldId:field.id})),rows:[{values:values(ytFields)}]}).rows.length,1,"Explicit exact schema binds the values row");
fails(()=>report({schema:ytFields.map(field=>({fieldId:field.id})).reverse(),rows:[{values:values(ytFields)}]}),"Reordered explicit schema fails closed");
equal(report({rows:[[...values(ytFields),"20261202"]]}).rows.length,1,"Single strict provider date bucket accepted without replacing upload identity");
fails(()=>report({rows:[[...values(ytFields),"not-a-date"]]}),"Unknown extra dimension denied");
const unsafe=report({rows:[values(ytFields,{YTVV03:"https://i.ytimg.com.attacker.invalid/image.jpg",YTVV05:"javascript:alert(1)",YTVV17:"<script>text data</script>"})]}).rows[0]!;
equal([unsafe.thumbnailUrl,unsafe.url],[null,null],"Unsafe optional URLs are withheld without server fetching");
equal(unsafe.title,"<script>text data</script>","Content text is data, never executed by the backend");
const many=report({rows:Array.from({length:220},(_,i)=>values(ytFields,{YTVV04:"video-"+i}))});
check(many.rows.length<=200&&many.truncated,"Provider result is explicitly bounded rather than claiming complete inventory");
check(Buffer.byteLength(JSON.stringify(many))<=250*1024,"Public request-local report stays below256KiB with room for HTTP wrapper");
fails(()=>report({rows:Array.from({length:1001},()=>values(ytFields))}),"Oversized raw row collection denied");
const merged=metricoolVideoReport({brandId:"42",network:"facebook",period,observedAt,reports:fb.map(profile=>{const fields=metricoolVideoFields(catalog(profile),profile);return {profile,fields,data:{rows:[values(fields)]}};})});
equal(merged.rows.length,1,"Same explicit Facebook ID merges verified distinct connector metrics only");
equal(merged.rows[0]!.sourceConnectors,["reels","posts"],"Both exact source connectors remain visible");
const posts=fb[1]!,postFields=metricoolVideoFields(catalog(posts),posts);
const photo=metricoolVideoReport({brandId:"42",network:"facebook",period,observedAt,reports:[{profile:posts,fields:postFields,data:{rows:[values(postFields,{FBPO07:"photo"})]}}]});
equal([photo.rows.length,photo.coverage.excludedRows],[0,1],"Facebook photos are excluded by explicit type, never guessed from watch values");
const igFields=metricoolVideoFields(catalog(ig),ig),igReport=metricoolVideoReport({brandId:"42",network:"instagram",period,observedAt,reports:[{profile:ig,fields:igFields,data:{rows:[values(igFields,{IGRE08:12.5,IGRE27:0.5})]}}]});
equal(igReport.rows[0]!.metrics.find(metric=>metric.id==="IGRE08")!.unit,"per_1000_reached","Engagement per1000 reached is not mislabeled percent");
equal(igReport.rows[0]!.metrics.find(metric=>metric.id==="IGRE27")!.value,0.5,"Verified percentage is not multiplied by100");
check(igReport.coverage.detail.includes("accumulate from publication through yesterday"),"Instagram publication selection is not mislabeled as a period-limited total");

const actor={tenantId:"client-chicagoshots" as const,userId:"synthetic-video-owner",authSessionId:"synthetic-video-session"};
const headers={authorization:"Bearer synthetic",origin:"https://app.phantomforce.online","content-type":"application/json","x-phantomforce-business":actor.tenantId};
const prefix="/api/business-workspaces/metricool";
const encryption=async()=>({secret:"synthetic-video-encryption-key-".repeat(4),keyId:"synthetic-video-key"});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
async function fixture(expiring=false){
  const root=await mkdtemp(join(tmpdir(),"pf-metricool-videos-")),store=createMetricoolStore({root,encryption,now:()=>at,authorize:async()=>true});
  const pending=await store.start(actor,{expectedVersion:0,oauth:{clientId:"synthetic-client",redirectUri:METRICOOL_MCP_CALLBACK_URI}});
  let saved=await store.install(actor,(await store.consume(actor,{attemptId:pending.attemptId,state:pending.state})).lease,{accessToken:"SYNTHETIC_VIDEO_SECRET",refreshToken:"SYNTHETIC_REFRESH_SECRET",expiresAt:at+(expiring?30000:3600000),scopes:["mcp:read"],tokenType:"Bearer"});
  const inventory=await store.setBrands(actor,(await store.connection(actor,saved.version)).lease,[{id:"42",name:"Synthetic brand",timezone:"America/Chicago",networks:["youtube","instagram","facebook"]}]);
  saved=await store.selectBrand(actor,inventory.lease,"42");
  saved=await store.storeArtifact(actor,(await store.connection(actor,saved.version)).lease,{brandId:"42",network:"youtube",from:"2026-12-01",to:"2026-12-02",metricIds:["synthetic-daily"],observedAt,result:{rows:[{daily:"PRESERVED_DAILY_CANARY"}]}});
  const file=join(root,"metricool_"+createHash("sha256").update(JSON.stringify([actor.tenantId,actor.userId])).digest("hex")+".json");
  const state={role:"owner",live:true,identity:actor.userId,paid:true,providerCalls:0,dataCalls:0,closes:0,refreshes:0,revokeAfterMetadata:false,missingBrand:false,invalidData:false,failPosts:false,arguments:[] as Record<string,unknown>[]};
  const session=():AccessSession=>({id:"db:"+actor.authSessionId,userId:state.identity,authSessionId:actor.authSessionId,role:"client",label:"Synthetic",canManageAccess:false,memberships:[{orgId:actor.tenantId,orgName:"Synthetic",role:state.role as "owner"|"member"}]});
  const tools:MetricoolReadTool[]=[{name:"get_brands",semantic:"brands",inputSchema:{type:"object",properties:{}}},{name:"get_available_metrics",semantic:"available_metrics",inputSchema:{type:"object",properties:{network:{type:"string"},connector:{type:"string"}},required:["network","connector"]}},{name:"get_analytics_data",semantic:"analytics",inputSchema:{type:"object",properties:{brandId:{type:"string"},network:{type:"string"},connector:{type:"string"},from:{type:"string",format:"date-time"},to:{type:"string",format:"date-time"},metrics:{type:"array"}},required:["brandId","network","connector","metrics","from","to"]}}];
  const client={async refresh(input:{beforeRequest?:()=>Promise<void>}){check(typeof input.beforeRequest==="function","Refresh has current lease admission");await input.beforeRequest!();state.refreshes++;return {accessToken:"SYNTHETIC_NEW_SECRET",expiresAt:at+3600000,scopes:["mcp:read"],tokenType:"Bearer"};},async connect(input:{beforeRequest?:()=>Promise<void>}){
    check(typeof input.beforeRequest==="function","MCP connection receives current lease admission");const admit=async()=>{await input.beforeRequest!();state.providerCalls++;};await admit();
    return {async listReadTools(){await admit();return tools;},async callReadTool(request:{name:string;arguments:Record<string,unknown>}){await admit();
      if(request.name==="get_brands")return {content:[],structuredContent:{brands:state.missingBrand?[]:[{id:"42",label:"Synthetic brand",timezone:"America/Chicago",networksData:{youtubeData:"yt",instagramData:"ig",facebookData:"fb"}}]}};
      const network=request.arguments.network as "youtube"|"instagram"|"facebook",profile=metricoolVideoProfiles(network).find(value=>value.connector===request.arguments.connector)!;assert.ok(profile);
      if(request.name==="get_available_metrics"){if(state.revokeAfterMetadata)state.role="member";return {content:[],structuredContent:{fields:catalog(profile)}};}
      state.dataCalls++;if(state.failPosts&&profile.connector==="posts")throw new MetricoolMcpError("METRICOOL_UNAVAILABLE");state.arguments.push(structuredClone(request.arguments));const fields=metricoolVideoFields(catalog(profile),profile);equal(request.arguments.metrics,fields.map(value=>value.id),"Provider query binds exact verified field IDs in order");
      return {content:[],structuredContent:{rows:[values(fields,state.invalidData?{[fields.find(value=>value.kind==="metric")!.id]:"bad metric prose"}:{})]}};
    },close(){state.closes++;}};}} as unknown as ReturnType<typeof createMetricoolMcpClient>;
  let hold:ReturnType<typeof deferred>&{entered:ReturnType<typeof deferred>;captured:string}|undefined;
  const app=Fastify({logger:false});app.addHook("onSend",async(request,reply,payload)=>{if(hold&&request.url.endsWith("/videos")&&reply.statusCode<400){const current=hold;hold=undefined;current.captured=String(payload);current.entered.resolve();await current.promise;}return payload;});
  registerMetricoolAnalyticsRoutes(app,{root,encryption,client,now:()=>at,authorize:()=>session(),loadCurrentSession:async()=>state.live?session():undefined,canWrite:async()=>state.paid});
  return {app,store,state,file,version:saved.version,post:(body:unknown,extra={})=>app.inject({method:"POST",url:prefix+"/videos",headers:{...headers,...extra},payload:body}),hold(){const current={...deferred(),entered:deferred(),captured:""};hold=current;return current;}};
}
const originalFetch=globalThis.fetch;globalThis.fetch=(async()=>{throw Error("Real providers are forbidden");}) as typeof fetch;
try{
  {const f=await fixture();try{const before=await readFile(f.file);for(const network of ["youtube","instagram","facebook"]){const response=await f.post({expectedVersion:f.version,network,days:90});equal(response.statusCode,200,"Actual HTTP video route succeeds for "+network);const body=response.json();equal(body.connection.version,f.version,"Response preserves exact original connection version");equal(body.videoReport.network,network,"Report network remains exact");equal(body.videoReport.days,90,"Requested history preserved");equal(parseMetricoolVideos(body).videoReport.network,network,"Actual HTTP DTO satisfies the real frontend parser");check(response.headers["cache-control"]?.includes("no-store"),"Private report is no-store");check(!response.body.includes("SYNTHETIC_VIDEO_SECRET"),"No credential in content response");check(Buffer.byteLength(response.body)<256*1024,"Whole HTTP response is bounded");}
    check(before.equals(await readFile(f.file)),"All video reads preserve exact custody ciphertext and cached evolution reports");equal(f.state.closes,3,"Every video MCP session closes");equal(f.state.arguments[0]!.connector,"all videos","Exact verified YouTube connector selected");
    const beforeCalls=f.state.providerCalls;equal((await f.post({expectedVersion:f.version,network:"youtube",brandId:"attacker"})).statusCode,400,"Client-supplied provider target denied");equal((await f.post({expectedVersion:f.version,network:"youtube",days:999})).statusCode,400,"Unbounded history denied");equal((await f.post({expectedVersion:f.version,network:"youtube"},{origin:"https://attacker.invalid"})).statusCode,403,"Wrong mutation origin denied");equal((await f.post({expectedVersion:f.version,network:"youtube"},{"x-phantomforce-business":"other"})).statusCode,403,"Wrong tenant denied");equal(f.state.providerCalls,beforeCalls,"Invalid input/origin/scope causes zero provider requests");
    equal((await f.post({expectedVersion:f.version-1,network:"youtube"})).statusCode,409,"Stale connection revision denied");equal(f.state.providerCalls,beforeCalls,"Stale revision cannot send credentials");equal((await f.post({expectedVersion:f.version,network:"tiktok"})).statusCode,400,"Unsupported content network is not an empty success");
    f.state.invalidData=true;equal((await f.post({expectedVersion:f.version,network:"youtube"})).statusCode,503,"Malformed content data fails closed");check(before.equals(await readFile(f.file)),"Malformed content never replaces cached report or custody");
  }finally{await f.app.close();}}
  {const f=await fixture(true);try{const response=await f.post({expectedVersion:f.version,network:"youtube"});equal(response.statusCode,200,"Expiring token uses existing owned refresh flow");equal(response.json().connection.version,f.version+1,"Returned revision includes actual credential refresh");equal(f.state.refreshes,1,"Exactly one refresh, no new consent");}finally{await f.app.close();}}
  {const f=await fixture();try{f.state.failPosts=true;const response=await f.post({expectedVersion:f.version,network:"facebook"});equal(response.statusCode,200,"Failed longform connector preserves successful Facebook Reels");const data=response.json().videoReport;equal(data.rows.length,1,"Successful Reels remain visible");equal(data.coverage.unavailableConnectors,[{connector:"posts",code:"METRICOOL_UNAVAILABLE"}],"Partial source failure is explicit and sanitized");check(data.coverage.detail.includes("unavailable"),"Partial result never claims full inventory");}finally{await f.app.close();}}
  {const f=await fixture();try{f.state.revokeAfterMetadata=true;const response=await f.post({expectedVersion:f.version,network:"youtube"});equal(response.statusCode,403,"Revocation between catalog and data request denied");equal(f.state.dataCalls,0,"Fresh per-request admission prevents later analytics dispatch");equal(f.state.closes,1,"Session closes after per-send authority failure");}finally{await f.app.close();}}
  for(const change of ["role","session","identity","paid","disconnect"]){const f=await fixture();try{const held=f.hold(),pending=f.post({expectedVersion:f.version,network:"youtube"});await Promise.race([held.entered.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error("Missing held video response")),5000))]);check(held.captured.includes("PRIVATE_VIDEO_CANARY"),"Parent hook holds real serialized private video rows");if(change==="role")f.state.role="member";else if(change==="session")f.state.live=false;else if(change==="identity")f.state.identity="another-owner";else if(change==="paid")f.state.paid=false;else await f.store.disconnect(actor,{expectedVersion:f.version});held.resolve();const denied=await pending;equal(denied.statusCode,change==="disconnect"?409:403,"Final response fence denies late "+change);check(!/PRIVATE_VIDEO_CANARY|SYNTHETIC_VIDEO_SECRET|"videoReport"/u.test(denied.body),"No private rows escape final denial");}finally{await f.app.close();}}
}finally{globalThis.fetch=originalFetch;}
console.log(`PASS Metricool videos ${checks} checks: separate content grain, exact metadata/identity, nulls/units/dates/bounds, request-local cache preservation, real HTTP/native lease/per-send/final fences; zero real providers`);
