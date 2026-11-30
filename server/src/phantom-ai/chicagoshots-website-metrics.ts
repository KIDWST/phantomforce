import {mkdir,writeFile,rename,lstat,open,realpath} from 'node:fs/promises';
import {constants,type Stats} from 'node:fs';
import {dirname,resolve,relative,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const defaultFile=resolve(root,'server/.local/chicagoshots-website/events.json');
export const CHICAGOSHOTS_WEBSITE_SIGNALS=['page_view','cta_click','inquiry_start','inquiry_submit'] as const;
export type ChicagoShotsWebsiteSignal=typeof CHICAGOSHOTS_WEBSITE_SIGNALS[number];
export const CHICAGOSHOTS_WEBSITE_LIMITS=Object.freeze({events:50000,bytes:32*1024*1024,calendarDays:30});
const eventSchema=z.object({
  id:z.string().uuid(),session:z.string().uuid(),
  event:z.enum(CHICAGOSHOTS_WEBSITE_SIGNALS),
  page:z.enum(['/','/sports','/events','/podcasts','/weddings']),
  source:z.enum(['direct','instagram','facebook','tiktok','youtube','linkedin','google','email','referral','other']),
  campaign:z.string().max(80).regex(/^[a-zA-Z0-9_-]*$/).default(''),
}).strict();
type WebsiteEvent=z.infer<typeof eventSchema>&{at:string};
let lock:Promise<unknown>=Promise.resolve();
const filePath=(override?:string)=>resolve(override||process.env.PHANTOMFORCE_CHICAGOSHOTS_WEBSITE_FILE||defaultFile);
const codeRoots=[root,resolve(root,'../phantomforce-current'),resolve(root,'../../deployments/phantomforce-live')],
  publicRoots=codeRoots.flatMap(code=>['app','assets','downloads','support','phantomstore'].map(name=>resolve(code,name)));
const canonical=(value:string)=>process.platform==='win32'?resolve(value).toLowerCase():resolve(value);
export class ChicagoShotsWebsiteMetricsError extends Error{readonly code='CHICAGOSHOTS_WEBSITE_UNAVAILABLE';constructor(){super('ChicagoShots website measurements could not be verified. Saved events were preserved.');this.name='ChicagoShotsWebsiteMetricsError';}}
class ChangedWebsiteSnapshot extends Error{}
function unavailable():never{throw new ChicagoShotsWebsiteMetricsError();}
function assertLocation(directory:string){const selected=canonical(directory);if(codeRoots.some(code=>canonical(code)===selected)||publicRoots.some(base=>selected===canonical(base)||selected.startsWith(canonical(base)+sep)))unavailable();}
async function privateDirectory(directory:string){
  assertLocation(directory);let ancestor=resolve(directory);
  while(true){try{const info=await lstat(ancestor),actual=await realpath(ancestor);if(!info.isDirectory()||info.isSymbolicLink()||canonical(actual)!==canonical(ancestor))unavailable();
    const selected=canonical(resolve(actual,relative(ancestor,directory)));assertLocation(selected);
    for(const base of [...codeRoots,...publicRoots]){let served:string;try{served=canonical(await realpath(base));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
      if(selected===served||publicRoots.includes(base)&&selected.startsWith(served+sep))unavailable();}return;
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const parent=dirname(ancestor);if(parent===ancestor)unavailable();ancestor=parent;
  }
}
const regular=(info:Stats)=>info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size<=CHICAGOSHOTS_WEBSITE_LIMITS.bytes;
const stable=(before:Stats,after:Stats)=>regular(after)&&before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs;
const storedSchema=z.object({version:z.literal(1),events:z.array(eventSchema.extend({at:z.string().datetime()})).max(CHICAGOSHOTS_WEBSITE_LIMITS.events)}).strict();
async function readSnapshot(target:string):Promise<{present:boolean;events:WebsiteEvent[]}>{
  let handle,existed=false;
  try{await privateDirectory(dirname(target));const before=await lstat(target);existed=true;if(!regular(before))unavailable();
    const actual=await realpath(target);if(canonical(actual)!==canonical(target))unavailable();
    handle=await open(target,constants.O_RDONLY|(constants.O_NOFOLLOW||0));const opened=await handle.stat();if(!stable(before,opened))throw new ChangedWebsiteSnapshot();
    const chunks:Buffer[]=[];let size=0;
    while(true){const bytes=Buffer.alloc(65536),read=await handle.read(bytes,0,bytes.length,null);if(!read.bytesRead)break;size+=read.bytesRead;if(size>CHICAGOSHOTS_WEBSITE_LIMITS.bytes)unavailable();chunks.push(bytes.subarray(0,read.bytesRead));}
    if(!stable(opened,await handle.stat())||!stable(opened,await lstat(target)))throw new ChangedWebsiteSnapshot();await privateDirectory(dirname(target));
    const value=storedSchema.parse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)))),ids=new Set<string>();
    if(value.events.some(event=>ids.has(event.id)||!ids.add(event.id)))unavailable();return {present:true,events:value.events};
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){if(!existed)return {present:false,events:[]};throw new ChangedWebsiteSnapshot();}throw error;}
  finally{await handle?.close();}
}
async function snapshot(file?:string){const target=filePath(file);let changed=false;for(let attempt=0;attempt<2;attempt++){try{const value=await readSnapshot(target);if(changed&&!value.present)unavailable();return value;}catch(error){if(error instanceof ChangedWebsiteSnapshot&&attempt===0){changed=true;continue;}return unavailable();}}return unavailable();}
async function load(file?:string):Promise<WebsiteEvent[]>{return (await snapshot(file)).events;}
export type ChicagoShotsWebsiteSeries={tenantId:'client-chicagoshots';observedAt:string;window:{startDate:string;endDate:string;timeZone:'UTC'};
  coverage:{partial:true;eventLimit:50000;atCapacity:boolean;lastEventAt:string|null;missingDays:'unavailable'};
  days:Array<{date:string;counts:Record<ChicagoShotsWebsiteSignal,number>;recordedAt:string}>};
/** Aggregate-only reader. Raw visitor/session IDs and campaign/source fields
 * remain inside this module. Sparse dates never imply unobserved zero traffic. */
export async function readChicagoShotsWebsiteSeries(file?:string,at:Date=new Date()):Promise<ChicagoShotsWebsiteSeries>{
  const checkedAt=at.getTime();if(!Number.isSafeInteger(checkedAt)||checkedAt<=0)unavailable();const captured=new Date(checkedAt),endDate=captured.toISOString().slice(0,10),startDate=new Date(Date.UTC(captured.getUTCFullYear(),captured.getUTCMonth(),captured.getUTCDate()-29)).toISOString().slice(0,10),start=Date.parse(startDate+'T00:00:00.000Z'),source=await snapshot(file);
  if(!source.present)unavailable();const observed=source.events.filter(event=>Date.parse(event.at)<=checkedAt);
  const days=new Map<string,{date:string;counts:Record<ChicagoShotsWebsiteSignal,number>;recordedAt:string}>();let lastEventAt:string|null=null;
  for(const event of observed){if(lastEventAt===null||Date.parse(event.at)>Date.parse(lastEventAt))lastEventAt=event.at;if(Date.parse(event.at)<start)continue;const date=event.at.slice(0,10),bucket=days.get(date)||{date,counts:{page_view:0,cta_click:0,inquiry_start:0,inquiry_submit:0},recordedAt:event.at};bucket.counts[event.event]++;if(Date.parse(event.at)>Date.parse(bucket.recordedAt))bucket.recordedAt=event.at;days.set(date,bucket);}
  return {tenantId:'client-chicagoshots',observedAt:captured.toISOString(),window:{startDate,endDate,timeZone:'UTC'},coverage:{partial:true,eventLimit:50000,atCapacity:source.events.length===50000,lastEventAt,missingDays:'unavailable'},days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date))};
}
export async function recordWebsiteEvent(value:unknown,file?:string,now=new Date()){
  const event=eventSchema.parse(value),prior=lock;
  let release=()=>{};lock=new Promise<void>(r=>{release=r;});await prior.catch(()=>{});
  try{
    const cutoff=now.getTime()-30*86400000;
    const events=(await load(file)).filter(row=>Date.parse(row.at)>=cutoff);
    if(events.some(row=>row.id===event.id))return {recorded:false,duplicate:true};
    events.push({...event,at:now.toISOString()});
    const target=filePath(file),temporary=target+'.'+randomUUID()+'.tmp';await mkdir(dirname(target),{recursive:true});
    await writeFile(temporary,JSON.stringify({version:1,events:events.slice(-50000)})+'\n','utf8');await rename(temporary,target);
    return {recorded:true,duplicate:false};
  }finally{release();}
}
export async function websiteMetrics(file?:string,now=new Date()){
  const events=(await load(file)).filter(row=>Date.parse(row.at)>=now.getTime()-30*86400000&&Date.parse(row.at)<=now.getTime());
  const count=(name:string)=>events.filter(row=>row.event===name).length;
  const visits=events.filter(row=>row.event==='page_view');
  return {tenant_id:'client-chicagoshots',period:'Last 30 days',page_views:count('page_view'),visit_sessions:new Set(visits.map(row=>row.session)).size,
    cta_clicks:count('cta_click'),inquiry_starts:count('inquiry_start'),inquiry_submissions:count('inquiry_submit'),
    last_event_at:events.map(row=>row.at).sort().at(-1)||null,
    sources:Object.fromEntries([...new Set(visits.map(row=>row.source))].map(source=>[source,visits.filter(row=>row.source===source).length])),
    source:'First-party browser events',limitations:'Up to 50,000 events; browser-reported, not verified buyers, revenue, or cross-device unique people.'};
}
export function registerChicagoShotsWebsiteRoutes(app:FastifyInstance,authorize:(request:FastifyRequest,reply:FastifyReply)=>unknown){
  const rates=new Map<string,{at:number,n:number}>();
  app.post('/api/public/chicagoshots/website-events',async(request,reply)=>{
    reply.header('cache-control','no-store');
    if(!['https://chicagoshots.com','https://www.chicagoshots.com'].includes(String(request.headers.origin||'')))return reply.code(403).send({ok:false,error:'origin_not_allowed'});
    if(request.headers.dnt==='1'||/bot|crawler|spider|headless/i.test(String(request.headers['user-agent']||'')))return reply.code(202).send({ok:true,recorded:false});
    const parsed=eventSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({ok:false,error:'invalid_website_event'});
    const now=Date.now(),key=request.ip,rate=rates.get(key);
    if(rates.size>=10000)for(const [id,value] of rates)if(value.at<now-600000)rates.delete(id);
    if(rate&&rate.at>=now-600000){if(rate.n>=300)return reply.code(429).send({ok:false,error:'rate_limited'});rate.n++;}
    else {if(rates.size>=10000)return reply.code(429).send({ok:false,error:'rate_limited'});rates.set(key,{at:now,n:1});}
    try{return reply.code(202).send({ok:true,...await recordWebsiteEvent(parsed.data)});}
    catch{return reply.code(503).send({ok:false,error:'website_metrics_unavailable'});}
  });
  app.get('/phantom-ai/ops/chicagoshots/website-metrics',async(request,reply)=>{
    reply.header('cache-control','no-store');if(!authorize(request,reply))return reply;
    try{return {ok:true,...await websiteMetrics()};}catch{return reply.code(503).send({ok:false,error:'website_metrics_unavailable'});}
  });
}
