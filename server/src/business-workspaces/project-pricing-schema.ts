/** Proposed commercial pricing only. No payment, reservation, or AI-invented charge. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
export const pricingLine = (max: number, min = 0) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u001f\u007f]*$/u);
const prose = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
export const PricingOpaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), PricingDigest = z.string().regex(/^[a-f0-9]{64}$/u);
const slug = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/u).refine(value => !['constructor','prototype'].includes(value));
const cents = z.number().int().min(0).max(100_000_000).safe();
export const PricingActorSchema = z.object({ tenantId: z.literal('client-chicagoshots'), userId: pricingLine(180, 1), authSessionId: pricingLine(180, 1) }).strict();
export type PricingActor = z.infer<typeof PricingActorSchema>;
export const PricingTermsSchema = z.object({ version: pricingLine(80, 1), text: prose(4000) }).strict();
export const PricingDefinitionSchema = z.object({ title: pricingLine(160, 1), currency: z.literal('USD'), depositPercent: z.number().int().min(0).max(100), terms: PricingTermsSchema,
  packages: z.array(z.object({ id: slug, label: pricingLine(120, 1), description: prose(1000), priceMinor: cents, includedCoverageMinutes: z.number().int().min(1).max(1440), deliverables: z.array(pricingLine(300, 1)).min(1).max(20), allowedAddonIds: z.array(slug).max(20), coverageAddonId: slug.nullable() }).strict()).min(1).max(20),
  addons: z.array(z.object({ id: slug, label: pricingLine(120, 1), priceMinor: cents, unit: z.enum(['hour','item']), maxQuantity: z.number().int().min(1).max(100) }).strict()).max(20),
}).strict().superRefine((definition, context) => {
  const addons = new Map(definition.addons.map(addon => [addon.id, addon]));
  if (new Set(definition.packages.map(item => item.id)).size !== definition.packages.length || addons.size !== definition.addons.length || Buffer.byteLength(JSON.stringify(definition)) > 262144) context.addIssue({code:'custom',message:'Check unique rate IDs and the rate-card size.'});
  for (const item of definition.packages) if (new Set(item.allowedAddonIds).size !== item.allowedAddonIds.length || item.allowedAddonIds.some(id => !addons.has(id)) || item.coverageAddonId !== null && (!item.allowedAddonIds.includes(item.coverageAddonId) || addons.get(item.coverageAddonId)?.unit !== 'hour')) context.addIssue({code:'custom',message:'Check package add-ons and additional coverage.'});
});
export type PricingDefinition = z.infer<typeof PricingDefinitionSchema>;
export const PricingSourceSchema = z.object({ formId: PricingOpaque, formVersion: z.number().int().positive().safe(), formDigest: PricingDigest, submissionId: PricingOpaque, sourceDigest: PricingDigest }).strict();
export type PricingSource = z.infer<typeof PricingSourceSchema>;
export const PricingSelectionSchema = z.object({ packageId: slug, coverageMinutes: z.number().int().min(1).max(1440), extras: z.array(z.object({addonId:slug,quantity:z.number().int().min(1).max(100)}).strict()).max(20), locationCount:z.number().int().min(1).max(100), operatorCount:z.number().int().min(1).max(100), customScope:z.boolean() }).strict().superRefine((value, context) => {if(new Set(value.extras.map(item=>item.addonId)).size!==value.extras.length)context.addIssue({code:'custom',message:'Choose each add-on once.'});});
export type PricingSelection = z.infer<typeof PricingSelectionSchema>;
export function pricingHash(value:unknown):string {const canonical=(item:unknown):unknown=>Array.isArray(item)?item.map(canonical):item&&typeof item==='object'?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b)).map(([key,next])=>[key,canonical(next)])):item;return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');}
export const PricingPublishedSchema = z.object({rateVersion:z.number().int().positive().safe(),digest:PricingDigest,approvedAt:z.string().datetime(),approvedBy:pricingLine(180,1),definition:PricingDefinitionSchema}).strict();
export type PricingPublished = z.infer<typeof PricingPublishedSchema>;
export const PricingLineItemSchema = z.object({id:slug,label:pricingLine(120,1),quantity:z.number().int().positive().max(100),unitPriceMinor:cents,amountMinor:cents}).strict();
export const PricingQuoteSchema = z.object({id:PricingOpaque,digest:PricingDigest,status:z.enum(['quoted','manual_review']),createdAt:z.string().datetime(),rateVersion:z.number().int().positive().safe(),rateDigest:PricingDigest,source:PricingSourceSchema,selection:PricingSelectionSchema,lines:z.array(PricingLineItemSchema).max(21),totalMinor:cents.nullable(),depositMinor:cents.nullable(),remainingMinor:cents.nullable(),currency:z.literal('USD'),terms:PricingTermsSchema,reasons:z.array(pricingLine(300,1)).max(20),checkoutAvailable:z.literal(false)}).strict();
export type PricingQuote = z.infer<typeof PricingQuoteSchema>;
export const ProjectPricingDocumentSchema=z.object({schemaVersion:z.literal(1),tenantId:z.literal('client-chicagoshots'),version:z.number().int().nonnegative().safe(),draft:z.object({digest:PricingDigest,definition:PricingDefinitionSchema}).strict(),published:PricingPublishedSchema.nullable(),quotes:z.array(z.object({quote:PricingQuoteSchema,rateSnapshot:PricingPublishedSchema}).strict()).max(500)}).strict();
export type ProjectPricingDocument=z.infer<typeof ProjectPricingDocumentSchema>;
export function defaultPricingDefinition():PricingDefinition {
  const photo=['extra_photo_hour','extra_edit_hour'],video=['extra_filming_hour','extra_social_cut','extra_edit_hour'];
  const item=(id:string,label:string,priceMinor:number,minutes:number,description:string,deliverables:string[],allowedAddonIds:string[],coverageAddonId:string|null)=>({id,label,priceMinor,includedCoverageMinutes:minutes,description,deliverables,allowedAddonIds,coverageAddonId});
  return PricingDefinitionSchema.parse({title:'ChicagoShots proposed rate card',currency:'USD',depositPercent:30,terms:{version:'proposal-20261207',text:'DRAFT FOR OWNER APPROVAL. One operator and agreed local locations. A 30% deposit is credited toward the total; the remaining balance is due before final delivery. Scope, date availability, cancellation and rescheduling terms must be approved before any payment. A quote is not a date reservation.'},packages:[
    item('athlete_photos','Athlete photos',30000,60,'One athlete, one location, up to 60 minutes.',['15 edited photos'],photo,'extra_photo_hour'),
    item('game_event_photos','Game / event photos',50000,120,'One photographer, up to two hours. Full simultaneous video coverage is not included.',['40 edited photos'],photo,'extra_photo_hour'),
    item('athlete_film','Athlete film',65000,90,'One athlete, one location, up to 90 minutes of filming.',['One 30–60-second film','A vertical version of the same film','One consolidated revision round'],video,'extra_filming_hour'),
    item('event_film','Event film',100000,180,'One filmmaker, up to three hours. Full-length event recording is a separate scope.',['One two-minute highlight','One 30-second social cut','One consolidated revision round'],video,'extra_filming_hour'),
    item('wedding_film','Wedding film',250000,480,'One filmmaker, up to eight hours. Locations and coverage plan need approval.',['One 3–5-minute highlight','One 30-second teaser','One consolidated revision round'],video,'extra_filming_hour'),
    item('podcast_episode','Podcast episode',65000,60,'Up to 60 minutes recording, two speakers. Venue or studio rental is excluded.',['One edited episode, up to 60 minutes','Two short clips','One consolidated revision round'],['extra_social_cut','extra_edit_hour'],null),
    item('brand_film','Brand film',150000,240,'One filmmaker, one location, up to four hours. Complex scripts, actors or rentals need review.',['One 60–90-second main film','Three social cutdowns','One consolidated revision round'],video,'extra_filming_hour'),
  ],addons:[{id:'extra_photo_hour',label:'Additional photography hour',priceMinor:25000,unit:'hour',maxQuantity:12},{id:'extra_filming_hour',label:'Additional filming hour',priceMinor:20000,unit:'hour',maxQuantity:12},{id:'extra_social_cut',label:'Additional social cut from existing footage',priceMinor:10000,unit:'item',maxQuantity:20},{id:'extra_edit_hour',label:'Additional editing / revision hour',priceMinor:10000,unit:'hour',maxQuantity:40}]});
}
export function emptyPricingDocument():ProjectPricingDocument {const definition=defaultPricingDefinition();return{schemaVersion:1,tenantId:'client-chicagoshots',version:0,draft:{digest:pricingHash(definition),definition},published:null,quotes:[]};}
export function calculateProjectPricing(definition:PricingDefinition,selection:PricingSelection){
  const reasons:string[]=[],item=definition.packages.find(candidate=>candidate.id===selection.packageId),addons=new Map(definition.addons.map(addon=>[addon.id,addon]));
  if(!item)reasons.push('Choose an approved package before pricing this project.');
  if(selection.locationCount!==1)reasons.push('Multiple locations need a reviewed quote.');
  if(selection.operatorCount!==1)reasons.push('Additional operators need a reviewed quote.');
  if(selection.customScope)reasons.push('Custom deliverables or production requirements need a reviewed quote.');
  if(item){
    for(const extra of selection.extras){const addon=addons.get(extra.addonId);if(!addon||!item.allowedAddonIds.includes(extra.addonId)||extra.quantity>addon.maxQuantity)reasons.push('One or more selected add-ons are outside this package.');}
    const needed=Math.ceil(Math.max(0,selection.coverageMinutes-item.includedCoverageMinutes)/60),selected=item.coverageAddonId?selection.extras.find(extra=>extra.addonId===item.coverageAddonId)?.quantity||0:0;
    if(needed&&(!item.coverageAddonId||selected!==needed)||!needed&&selected)reasons.push('Additional coverage hours must match the requested production time.');
  }
  const manual=()=>({status:'manual_review' as const,lines:[] as z.infer<typeof PricingLineItemSchema>[],totalMinor:null,depositMinor:null,remainingMinor:null,currency:definition.currency,terms:structuredClone(definition.terms),reasons:[...new Set(reasons)]});
  if(reasons.length)return manual();
  const lines=[{id:item!.id,label:item!.label,quantity:1,unitPriceMinor:item!.priceMinor,amountMinor:item!.priceMinor},...selection.extras.map(extra=>{const addon=addons.get(extra.addonId)!;return{id:addon.id,label:addon.label,quantity:extra.quantity,unitPriceMinor:addon.priceMinor,amountMinor:addon.priceMinor*extra.quantity};})];
  const total=lines.reduce((sum,line)=>sum+BigInt(line.amountMinor),0n);
  if(total>100_000_000n||lines.some(line=>line.amountMinor>100_000_000)){reasons.push('This project exceeds the instant-quote amount limit.');return manual();}
  const deposit=(total*BigInt(definition.depositPercent)+50n)/100n;
  return{status:'quoted' as const,lines,totalMinor:Number(total),depositMinor:Number(deposit),remainingMinor:Number(total-deposit),currency:definition.currency,terms:structuredClone(definition.terms),reasons:[]as string[]};
}
export function validatePricingDocument(doc:ProjectPricingDocument){
  try{
    if(doc.draft.digest!==pricingHash(doc.draft.definition)||doc.published&&doc.published.digest!==pricingHash(doc.published.definition)||new Set(doc.quotes.map(row=>row.quote.id)).size!==doc.quotes.length)pricingFail();
    for(const {quote,rateSnapshot}of doc.quotes){const {digest,...body}=quote;const calculation=calculateProjectPricing(rateSnapshot.definition,quote.selection),actual={status:quote.status,lines:quote.lines,totalMinor:quote.totalMinor,depositMinor:quote.depositMinor,remainingMinor:quote.remainingMinor,currency:quote.currency,terms:quote.terms,reasons:quote.reasons};if(digest!==pricingHash(body)||rateSnapshot.digest!==pricingHash(rateSnapshot.definition)||quote.rateVersion!==rateSnapshot.rateVersion||quote.rateDigest!==rateSnapshot.digest||pricingHash(calculation)!==pricingHash(actual))pricingFail();}
  }catch{pricingFail();}
}
export class ProjectPricingError extends Error{constructor(public readonly code:string,public readonly statusCode=503){super(({PROJECT_PRICING_INPUT:'Check the package, scope and rate fields.',PROJECT_PRICING_CONFLICT:'Pricing changed. Refresh and review the current rate card.',PROJECT_PRICING_AUTHORITY:'Current ChicagoShots manager access is required.',PROJECT_PRICING_RATECARD_UNAPPROVED:'Approve and publish the rate card before creating quotes.',PROJECT_PRICING_CAPACITY:'The saved quote capacity needs review.'}as Record<string,string>)[code]||'Pricing could not be verified. No payment was created.');this.name='ProjectPricingError';}}
export function pricingFail(code='PROJECT_PRICING_UNAVAILABLE',status=503):never{throw new ProjectPricingError(code,status);}
