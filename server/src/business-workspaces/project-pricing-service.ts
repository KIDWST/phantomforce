/** Owner-approved quotes from explicit scope selections. This module cannot charge. */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PricingDefinitionSchema,PricingDigest,PricingSourceSchema,PricingSelectionSchema,PricingQuoteSchema,PricingPublishedSchema,calculateProjectPricing,pricingHash,pricingFail as fail,type PricingActor,type PricingSource,type ProjectPricingDocument } from './project-pricing-schema.js';
import type { ProjectPricingStore,ProjectPricingViewFence } from './project-pricing-storage.js';
type ExpectedSource=PricingSource&{tenantId:'client-chicagoshots'};
type SourceAssert=(proof:unknown,expected:ExpectedSource)=>void;
export type ProjectPricingServiceOptions={store:ProjectPricingStore;now?:()=>number;assertSource?:SourceAssert;merchantReadiness?:()=>{state:'not_configured'|'unverified'|'ready'}};
export function createProjectPricingService(options:ProjectPricingServiceOptions){
  const store=options.store,now=options.now||Date.now,assertSource=options.assertSource,merchantReadiness=options.merchantReadiness||(()=>({state:'not_configured' as const}));
  type Tx=Parameters<Parameters<ProjectPricingStore['transaction']>[2]>[0];
  const views=new WeakMap<object,{actor:PricingActor|null;version:number;fence:ProjectPricingViewFence}>();
  const freeze=<T>(value:T):T=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
  const issue=<T extends object>(tx:Tx,doc:ProjectPricingDocument,value:T):T=>{const output=freeze(structuredClone(value));views.set(output,{actor:tx.actor,version:doc.version,fence:tx.viewFence()});return output;};
  const publicRate=(published:ProjectPricingDocument['published'])=>{if(!published)return null;const{approvedBy:_actor,...rest}=published;return rest;};
  function metadata(doc:ProjectPricingDocument){
    let merchantState:'not_configured'|'unverified'|'ready'='unverified';try{merchantState=z.enum(['not_configured','unverified','ready']).parse(merchantReadiness().state);}catch{/* Unavailable readiness never enables payment. */}
    return{version:doc.version,published:publicRate(doc.published),draft:doc.draft,quoteCount:doc.quotes.length,readiness:{quotesAvailable:!!doc.published,checkoutAvailable:false as const,merchantState,reason:doc.published?'Approved prices can produce project quotes. Deposit collection is not active.':'Proposed rates are a draft. Review and approve them before creating quotes.'},limits:{packages:20,addons:20,quotes:500,quotePage:50,storageBytes:8388608}};
  }
  const expect=(doc:ProjectPricingDocument,expected:number)=>{if(!Number.isSafeInteger(expected)||expected!==doc.version)fail('PROJECT_PRICING_CONFLICT',409);};
  function sourceFence(proof:unknown,source:PricingSource){
    if(typeof assertSource!=='function')fail('PROJECT_PRICING_SOURCE_UNAVAILABLE');
    const expected=freeze({tenantId:'client-chicagoshots' as const,...structuredClone(source)});
    return()=>{const result:unknown=assertSource(proof,expected);if(result!==undefined){if(result&&typeof(result as Promise<unknown>).catch==='function')void(result as Promise<unknown>).catch(()=>{});fail('PROJECT_PRICING_SOURCE_UNAVAILABLE');}};
  }
  return{
    status:(actor:PricingActor)=>store.transaction(actor,'read',tx=>issue(tx,tx.doc,metadata(tx.doc))),
    saveDraft:(actor:PricingActor,raw:unknown)=>{const input=z.object({expectedVersion:z.number().int().nonnegative().safe(),definition:PricingDefinitionSchema}).strict().parse(structuredClone(raw));return store.transaction(actor,'draft',async tx=>{expect(tx.doc,input.expectedVersion);const doc=await tx.save({...tx.doc,draft:{digest:pricingHash(input.definition),definition:input.definition}});return issue(tx,doc,metadata(doc));});},
    publish:(actor:PricingActor,raw:unknown)=>{const input=z.object({expectedVersion:z.number().int().nonnegative().safe(),draftDigest:PricingDigest,approved:z.literal(true)}).strict().parse(structuredClone(raw));return store.transaction(actor,'publish',async tx=>{expect(tx.doc,input.expectedVersion);if(input.draftDigest!==tx.doc.draft.digest)fail('PROJECT_PRICING_CONFLICT',409);const published=PricingPublishedSchema.parse({rateVersion:(tx.doc.published?.rateVersion||0)+1,digest:tx.doc.draft.digest,definition:tx.doc.draft.definition,approvedAt:new Date(now()).toISOString(),approvedBy:tx.actor!.userId}),doc=await tx.save({...tx.doc,published});return issue(tx,doc,metadata(doc));});},
    quote:(actor:PricingActor,raw:unknown,proof:unknown)=>{
      const input=z.object({expectedRateVersion:z.number().int().positive().safe(),source:PricingSourceSchema,selection:PricingSelectionSchema}).strict().parse(structuredClone(raw));input.selection.extras.sort((a,b)=>a.addonId.localeCompare(b.addonId));
      const check=sourceFence(proof,input.source);
      return store.transaction(actor,'quote',async tx=>{
        const published=tx.doc.published;if(!published)fail('PROJECT_PRICING_RATECARD_UNAPPROVED',409);if(published.rateVersion!==input.expectedRateVersion)fail('PROJECT_PRICING_CONFLICT',409);
        const prior=tx.doc.quotes.find(row=>row.quote.rateVersion===published.rateVersion&&row.quote.rateDigest===published.digest&&pricingHash(row.quote.source)===pricingHash(input.source)&&pricingHash(row.quote.selection)===pricingHash(input.selection));
        if(prior)return issue(tx,tx.doc,{version:tx.doc.version,quote:prior.quote,replayed:true});
        if(tx.doc.quotes.length>=500)fail('PROJECT_PRICING_CAPACITY',409);
        const base={id:randomBytes(32).toString('base64url'),createdAt:new Date(now()).toISOString(),rateVersion:published.rateVersion,rateDigest:published.digest,source:input.source,selection:input.selection,...calculateProjectPricing(published.definition,input.selection),checkoutAvailable:false as const};
        const quote=PricingQuoteSchema.parse({...base,digest:pricingHash(base)}),doc=await tx.save({...tx.doc,quotes:[...tx.doc.quotes,{quote,rateSnapshot:structuredClone(published)}]});
        return issue(tx,doc,{version:doc.version,quote,replayed:false});
      },check);
    },
    quotesFor:(actor:PricingActor,rawSource:unknown,proof:unknown,rawOffset=0)=>{const source=PricingSourceSchema.parse(structuredClone(rawSource)),offset=z.number().int().min(0).max(500).parse(rawOffset),check=sourceFence(proof,source);return store.transaction(actor,'read',tx=>{const all=tx.doc.quotes.filter(row=>pricingHash(row.quote.source)===pricingHash(source)).map(row=>row.quote).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id)),quotes=all.slice(offset,offset+50);return issue(tx,tx.doc,{version:tx.doc.version,source,quotes,counts:{totalQuotes:all.length,returnedQuotes:quotes.length,offset,nextOffset:offset+quotes.length<all.length?offset+quotes.length:null}});},check);},
    async prepareViewFence(value:object){const saved=views.get(value);if(!saved)fail('PROJECT_PRICING_CONFLICT',409);const current=await store.prepareViewFence(saved.actor,saved.version);saved.fence.assertCurrent();return Object.freeze({assertCurrent(){saved.fence.assertCurrent();current.assertCurrent();}});},
  };
}
export type ProjectPricingService=ReturnType<typeof createProjectPricingService>;
