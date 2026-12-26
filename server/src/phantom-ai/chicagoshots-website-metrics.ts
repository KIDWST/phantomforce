import {mkdir,writeFile,rename,lstat,open,realpath} from 'node:fs/promises';
import {constants,type Stats} from 'node:fs';
import {dirname,resolve,relative,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {createChicagoShotsSources} from '../business-workspaces/chicagoshots-sources.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const defaultFile=resolve(root,'server/.local/chicagoshots-website/events.json');
export const CHICAGOSHOTS_WEBSITE_SIGNALS=['page_view','cta_click','inquiry_start','inquiry_submit'] as const;
export type ChicagoShotsWebsiteSignal=typeof CHICAGOSHOTS_WEBSITE_SIGNALS[number];
export const CHICAGOSHOTS_WEBSITE_LIMITS=Object.freeze({events:50000,bytes:32*1024*1024,calendarDays:30});
const dayMs = 86_400_000;
const activityDays = 14;
const sportsOpeningClick = 'sports_opening_click';
const elginFilmPage = '/sports/elgin-steelers-playoffs';
const footballCoveragePage = '/sports/football-coverage';
const basketballCoveragePage = '/sports/basketball-coverage';
const websiteEventShape=z.object({
  id:z.string().uuid(),session:z.string().uuid(),
  event:z.enum([...CHICAGOSHOTS_WEBSITE_SIGNALS, sportsOpeningClick]),
  page:z.enum(['/','/sports',elginFilmPage,footballCoveragePage,basketballCoveragePage,'/events','/podcasts','/weddings','/brands','/request']),
  source:z.enum(['direct','instagram','facebook','tiktok','youtube','linkedin','google','bing','email','referral','other']),
  campaign:z.string().max(80).regex(/^[a-zA-Z0-9_-]*$/).default(''),
  intent:z.enum(['sports_business','brand_business']).optional(),
  sports_opening_available: z.literal(true).optional(),
}).strict();

function validSportsOpeningScope(event: z.output<typeof websiteEventShape>) {
  if (event.event === sportsOpeningClick) return event.page === '/' && event.sports_opening_available === undefined;
  return event.sports_opening_available === undefined || (event.page === '/' && event.event === 'page_view');
}

function validBusinessIntent(event: z.output<typeof websiteEventShape>) {
  if (event.intent === undefined) return true;
  if (event.intent === 'sports_business') {
    return (event.page === '/request' && CHICAGOSHOTS_WEBSITE_SIGNALS.includes(event.event as ChicagoShotsWebsiteSignal)) ||
      (event.page === '/sports' && event.event === 'cta_click');
  }
  return (event.page === '/request' && CHICAGOSHOTS_WEBSITE_SIGNALS.includes(event.event as ChicagoShotsWebsiteSignal)) ||
    (event.page === '/brands' && (event.event === 'page_view' || event.event === 'cta_click'));
}

const eventSchema = websiteEventShape.refine(validSportsOpeningScope).refine(validBusinessIntent);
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
const storedEventSchema = websiteEventShape.extend({ at: z.string().datetime() }).refine(validSportsOpeningScope).refine(validBusinessIntent);
const storedSchema=z.object({version:z.literal(1),events:z.array(storedEventSchema).max(CHICAGOSHOTS_WEBSITE_LIMITS.events)}).strict();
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
type WebsiteCounts = Record<ChicagoShotsWebsiteSignal, number>;
type ObservedWebsiteEvent = { event: WebsiteEvent; at: number };
type WebsiteDailyBucket = { date: string; counts: WebsiteCounts; recordedAt: string };

function websiteCounts(): WebsiteCounts {
  return { page_view: 0, cta_click: 0, inquiry_start: 0, inquiry_submit: 0 };
}

async function observeWebsiteSnapshot(file: string | undefined, at: Date) {
  const captured = new Date(at.getTime());
  const checkedAt = captured.getTime();
  if (!Number.isSafeInteger(checkedAt) || checkedAt <= 0) unavailable();
  const observedAt = captured.toISOString();
  const midnightUTC = Math.floor(checkedAt / dayMs) * dayMs;
  const dateOffset = (days: number) => new Date(midnightUTC + days * dayMs).toISOString().slice(0, 10);
  const source = await snapshot(file);
  const observed: ObservedWebsiteEvent[] = [];
  for (const event of source.events) {
    const time = Date.parse(event.at);
    if (time <= checkedAt) observed.push({ event, at: time });
  }
  return {
    present: source.present, atCapacity: source.events.length === CHICAGOSHOTS_WEBSITE_LIMITS.events,
    checkedAt, observedAt, dateOffset, observed,
  };
}

function dailyWebsiteBuckets(observed: ObservedWebsiteEvent[], from: string, through: string): WebsiteDailyBucket[] {
  const days = new Map<string, WebsiteDailyBucket & { lastAt: number }>();
  for (const { event, at } of observed) {
    const date = event.at.slice(0, 10);
    if (event.event === sportsOpeningClick || date < from || date > through) continue;
    const bucket = days.get(date) || { date, counts: websiteCounts(), recordedAt: event.at, lastAt: at };
    bucket.counts[event.event]++;
    if (at > bucket.lastAt) {
      bucket.recordedAt = event.at;
      bucket.lastAt = at;
    }
    days.set(date, bucket);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
    .map(({ date, counts, recordedAt }) => ({ date, counts, recordedAt }));
}

export type ChicagoShotsWebsiteSeries={tenantId:'client-chicagoshots';observedAt:string;window:{startDate:string;endDate:string;timeZone:'UTC'};
  coverage:{partial:true;eventLimit:50000;atCapacity:boolean;lastEventAt:string|null;missingDays:'unavailable'};
  days:WebsiteDailyBucket[]};
/** Aggregate-only reader. Raw visitor/session IDs and campaign/source fields
 * remain inside this module. Sparse dates never imply unobserved zero traffic. */
export async function readChicagoShotsWebsiteSeries(file?: string, at = new Date()): Promise<ChicagoShotsWebsiteSeries> {
  const source = await observeWebsiteSnapshot(file, at);
  if (!source.present) unavailable();
  const startDate = source.dateOffset(1 - CHICAGOSHOTS_WEBSITE_LIMITS.calendarDays), endDate = source.dateOffset(0);
  const last = source.observed.reduce<ObservedWebsiteEvent | null>((latest, row) =>
    row.event.event !== sportsOpeningClick && (latest === null || row.at > latest.at) ? row : latest, null);
  return {
    tenantId: 'client-chicagoshots', observedAt: source.observedAt, window: { startDate, endDate, timeZone: 'UTC' },
    coverage: { partial: true, eventLimit: CHICAGOSHOTS_WEBSITE_LIMITS.events, atCapacity: source.atCapacity,
      lastEventAt: last?.event.at ?? null, missingDays: 'unavailable' },
    days: dailyWebsiteBuckets(source.observed, startDate, endDate),
  };
}
export async function recordWebsiteEvent(value:unknown,file?:string,now=new Date()){
  const event=eventSchema.parse(value),prior=lock;
  let release=()=>{};lock=new Promise<void>(r=>{release=r;});await prior.catch(()=>{});
  try{
    const cutoff=now.getTime()-CHICAGOSHOTS_WEBSITE_LIMITS.calendarDays*dayMs;
    const events=(await load(file)).filter(row=>Date.parse(row.at)>=cutoff);
    if(events.some(row=>row.id===event.id))return {recorded:false,duplicate:true};
    events.push({...event,at:now.toISOString()});
    const target=filePath(file),temporary=target+'.'+randomUUID()+'.tmp';await mkdir(dirname(target),{recursive:true});
    await writeFile(temporary,JSON.stringify({version:1,events:events.slice(-CHICAGOSHOTS_WEBSITE_LIMITS.events)})+'\n','utf8');await rename(temporary,target);
    return {recorded:true,duplicate:false};
  }finally{release();}
}
export async function websiteMetrics(file?: string, now = new Date(), savedCampaigns?: readonly { campaignId: string; attributionTag: string }[]) {
  const source = await observeWebsiteSnapshot(file, now);
  const cutoff = source.checkedAt - CHICAGOSHOTS_WEBSITE_LIMITS.calendarDays * dayMs;
  const counts = websiteCounts();
  const sportsBusiness = websiteCounts();
  const brandBusiness = websiteCounts();
  let sportsBusinessObserved = false;
  let brandBusinessObserved = false;
  const sportsPage = { page_views: 0, cta_clicks: 0, at_capacity: source.atCapacity };
  const elginFilm = { ...sportsPage };
  const footballCoverage = { ...sportsPage };
  const basketballCoverage = { ...sportsPage };
  const pageTotals: Partial<Record<WebsiteEvent['page'], typeof sportsPage>> = {
    '/sports': sportsPage, [elginFilmPage]: elginFilm,
    [footballCoveragePage]: footballCoverage, [basketballCoveragePage]: basketballCoverage,
  };
  let homeViewsWithSportsLink = 0;
  let sportsOpeningClicks = 0;
  const visits = new Set<string>();
  const sources = new Map<WebsiteEvent['source'], number>();
  const activityBySource = new Map<WebsiteEvent['source'], WebsiteCounts>();
  const idsByCampaignTag = new Map<string, string[]>();
  for (const campaign of savedCampaigns ?? []) {
    if (!/^[A-Za-z0-9_-]{1,180}$/u.test(campaign.campaignId) ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(campaign.attributionTag)) continue;
    const ids = idsByCampaignTag.get(campaign.attributionTag) ?? [];
    ids.push(campaign.campaignId);
    idsByCampaignTag.set(campaign.attributionTag, ids);
  }
  const campaignCounts = new Map<string, WebsiteCounts>();
  const unlinkedCampaignCounts = new Map<string, {
    reason: 'unlinked' | 'ambiguous';
    counts: WebsiteCounts & { sports_opening_clicks: number };
  }>();
  let lastEventAt: string | null = null;
  for (const { event, at } of source.observed) {
    if (at < cutoff) continue;
    if (lastEventAt === null || event.at > lastEventAt) lastEventAt = event.at;
    const campaignIds = event.campaign ? idsByCampaignTag.get(event.campaign) : undefined;
    if (event.campaign && savedCampaigns !== undefined && campaignIds?.length !== 1) {
      const entry = unlinkedCampaignCounts.get(event.campaign) ?? {
        reason: campaignIds && campaignIds.length > 1 ? 'ambiguous' as const : 'unlinked' as const,
        counts: { ...websiteCounts(), sports_opening_clicks: 0 },
      };
      if (event.event === sportsOpeningClick) entry.counts.sports_opening_clicks++;
      else entry.counts[event.event]++;
      unlinkedCampaignCounts.set(event.campaign, entry);
    }
    if (event.event === sportsOpeningClick) {
      sportsOpeningClicks++;
      continue;
    }
    if (event.sports_opening_available) homeViewsWithSportsLink++;
    counts[event.event]++;
    if (event.intent === 'sports_business') {
      sportsBusinessObserved = true;
      sportsBusiness[event.event]++;
    } else if (event.intent === 'brand_business') {
      brandBusinessObserved = true;
      brandBusiness[event.event]++;
    }
    if (campaignIds?.length === 1) {
      const campaignCountsForTag = campaignCounts.get(campaignIds[0]!) ?? websiteCounts();
      campaignCountsForTag[event.event]++;
      campaignCounts.set(campaignIds[0]!, campaignCountsForTag);
    }
    const sourceCounts = activityBySource.get(event.source) ?? websiteCounts();
    sourceCounts[event.event]++;
    activityBySource.set(event.source, sourceCounts);
    const page = pageTotals[event.page];
    if (page) {
      if (event.event === 'page_view') page.page_views++;
      if (event.event === 'cta_click') page.cta_clicks++;
    }
    if (event.event === 'page_view') {
      visits.add(event.session);
      sources.set(event.source, (sources.get(event.source) ?? 0) + 1);
    }
  }
  const sportsOpening = homeViewsWithSportsLink > 0 || sportsOpeningClicks > 0
    ? { home_views: homeViewsWithSportsLink || null, clicks: sportsOpeningClicks, at_capacity: source.atCapacity }
    : null;
  const from = source.dateOffset(-activityDays), through = source.dateOffset(-1);
  const activity = source.present ? {
    observedAt: source.observedAt, from, through, timeZone: 'UTC' as const, atCapacity: source.atCapacity,
    days: dailyWebsiteBuckets(source.observed, from, through).map(({ date, counts }) => ({ date, counts })),
  } : null;
  const sourceActivity = source.present ? Object.fromEntries([...activityBySource].map(([label, counts]) => [label, {
    page_views: counts.page_view,
    cta_clicks: counts.cta_click,
    inquiry_starts: counts.inquiry_start,
    inquiry_submissions: counts.inquiry_submit,
  }])) : null;
  const campaignActivity = source.present && savedCampaigns !== undefined
    ? [...campaignCounts].map(([campaignId, totals]) => ({
      campaignId, page_views: totals.page_view, cta_clicks: totals.cta_click,
      inquiry_starts: totals.inquiry_start, inquiry_submissions: totals.inquiry_submit,
    })).sort((left, right) => left.campaignId.localeCompare(right.campaignId))
    : null;
  const unlinkedCampaignRows = [...unlinkedCampaignCounts].map(([campaignTag, entry]) => ({
    campaignTag,
    reason: entry.reason,
    page_views: entry.counts.page_view,
    cta_clicks: entry.counts.cta_click,
    inquiry_starts: entry.counts.inquiry_start,
    inquiry_submissions: entry.counts.inquiry_submit,
    sports_opening_clicks: entry.counts.sports_opening_clicks,
  })).sort((left, right) => {
    const leftTotal = left.page_views + left.cta_clicks + left.inquiry_starts + left.inquiry_submissions + left.sports_opening_clicks;
    const rightTotal = right.page_views + right.cta_clicks + right.inquiry_starts + right.inquiry_submissions + right.sports_opening_clicks;
    return rightTotal - leftTotal || left.campaignTag.localeCompare(right.campaignTag);
  });
  const unlinkedCampaignActivity = source.present && savedCampaigns !== undefined ? {
    items: unlinkedCampaignRows.slice(0, 100), total: unlinkedCampaignRows.length, truncated: unlinkedCampaignRows.length > 100,
  } : null;
  return {
    tenant_id: 'client-chicagoshots', period: 'Last 30 days', page_views: counts.page_view, visit_sessions: visits.size,
    cta_clicks: counts.cta_click, inquiry_starts: counts.inquiry_start, inquiry_submissions: counts.inquiry_submit,
    last_event_at: lastEventAt, sources: Object.fromEntries(sources),
    source_activity: sourceActivity,
    campaign_activity: campaignActivity,
    unlinked_campaign_activity: unlinkedCampaignActivity,
    source: 'First-party browser events',
    limitations: 'Up to 50,000 events; browser-reported, not verified buyers, revenue, or cross-device unique people.',
    measurement_state: source.present ? 'ready' as const : 'uninitialized' as const,
    sports_page: source.present ? sportsPage : null,
    sports_business: source.present && sportsBusinessObserved ? {
      page_views: sportsBusiness.page_view, cta_clicks: sportsBusiness.cta_click,
      inquiry_starts: sportsBusiness.inquiry_start, inquiry_submissions: sportsBusiness.inquiry_submit,
      at_capacity: source.atCapacity,
    } : null,
    brand_business: source.present && brandBusinessObserved ? {
      page_views: brandBusiness.page_view, cta_clicks: brandBusiness.cta_click,
      inquiry_starts: brandBusiness.inquiry_start, inquiry_submissions: brandBusiness.inquiry_submit,
      at_capacity: source.atCapacity,
    } : null,
    elgin_film: elginFilm.page_views > 0 || elginFilm.cta_clicks > 0 ? elginFilm : null,
    football_coverage: footballCoverage.page_views > 0 || footballCoverage.cta_clicks > 0 ? footballCoverage : null,
    basketball_coverage: basketballCoverage.page_views > 0 || basketballCoverage.cta_clicks > 0 ? basketballCoverage : null,
    sports_opening: sportsOpening,
    activity,
  };
}
export function registerChicagoShotsWebsiteRoutes(app:FastifyInstance,authorize:(request:FastifyRequest,reply:FastifyReply)=>unknown, options: { campaignFile?: string } = {}){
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
    try{
      const campaignSource=await createChicagoShotsSources({campaignFile:options.campaignFile}).deliverables().catch(()=>null);
      const savedCampaigns=campaignSource?.value.campaigns.filter(row=>row.provenance==='saved_plan')
        .map(row=>({campaignId:row.id,attributionTag:row.attributionTag}));
      const metrics=await websiteMetrics(undefined,new Date(),savedCampaigns);
      campaignSource?.assertCurrent();
      return {ok:true,...metrics};
    }catch{return reply.code(503).send({ok:false,error:'website_metrics_unavailable'});}
  });
}
