/* Isolated audit: current shell, synthetic empty scopes, no live services/writes. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { Script } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { businessNavigation } from '../app/js/business-profiles.js';
import { createChannelMetadataFixtures } from './fixtures/channel-readiness-metadata.mjs';
import { projectFixture,projectDetailFixture,submissionId as requestFixtureId } from './test-project-booking-client.mjs';
import { pricingFixture } from './test-project-review-client.mjs';
import { calendarFixture } from './test-project-calendar-client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)), stamp=new Date().toISOString().replace(/[:.]/g,'-'), artifacts=path.join(root,'tmp/workspace-completeness',stamp);
mkdirSync(artifacts,{recursive:true});
const ref=process.argv.find(v=>v.startsWith('--ref='))?.slice(6), sourceRoot=ref?path.join(artifacts,'source'):root;
if(ref){mkdirSync(sourceRoot);const archive=path.join(artifacts,'source.tar');execFileSync('git',['archive','--format=tar','--output='+archive,ref,'app'],{cwd:root,windowsHide:true});execFileSync('tar',['-xf',archive,'-C',sourceRoot],{windowsHide:true});}
const mainSource=readFileSync(path.join(sourceRoot,'app/js/main.js'),'utf8'),navMatch=mainSource.match(/const BASE_NAV = (\[[\s\S]*?\n\]);/u);assert.ok(navMatch);
function appSourceDigest(){const hash=createHash('sha256');function visit(folder){for(const item of readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(folder,item.name);if(item.isDirectory())visit(file);else if(/\.(?:html|css|m?js|wasm|bcmap|pfb|ttf)$/u.test(item.name)){hash.update(path.relative(sourceRoot,file));hash.update(readFileSync(file));}}}visit(path.join(sourceRoot,'app'));return hash.digest('hex');}
const sourceDigest=appSourceDigest();
const baseNav=new Script('('+navMatch[1]+')').runInNewContext(), scopes=[{key:'chicagoshots-owner',tenant:'client-chicagoshots',profile:'client-chicagoshots',operator:false},{key:'phantomforce-internal-owner',tenant:'phantomforce-internal',profile:'phantomforce',operator:true}];
const inventory=scopes.map(scope=>({...scope,sourceNavigation:businessNavigation(scope.profile,baseNav,{operator:scope.operator}).map(({id,label,ws,view,adminOnly,ownerOnly,dashboardWidget})=>({id,label,ws,view,adminOnly,ownerOnly,dashboardWidget}))}));
const sourceCommit=execFileSync('git',['rev-parse',ref||'HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
writeFileSync(path.join(artifacts,'source-inventory.json'),JSON.stringify({sourceCommit,baseNav,scopes:inventory,fixtureOnly:true},null,2));
const chromePath=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].filter(Boolean).find(existsSync);assert.ok(chromePath);
const calls=[],blocked=[],results=[],protocolErrors=[],pageErrors=[],pause=ms=>new Promise(r=>setTimeout(r,ms));let origin,browser,cdp;
const actions=process.argv.includes('--actions');
const routeFilter=process.argv.find(value=>value.startsWith('--routes='))?.slice(9).split(',').filter(Boolean);
const faultMode=process.argv.includes('--render-fault');let faultReady=false,holdRender=false,releaseRender=null;
const directMode=process.argv.includes('--direct-records');let recordKind='project';
const legacyBookingsMode=process.argv.includes('--legacy-bookings');
const studioPartial=process.argv.includes('--studio-partial');
const openReceivables=process.argv.includes('--open-receivables');
const verifiedPaidInvoices=process.argv.includes('--verified-paid-invoices');
const billingActivity=process.argv.includes('--billing-activity');
const projectOutcomes=process.argv.includes('--project-outcomes');
const jobAccountingExport=process.argv.includes('--job-accounting-export');
const operatingOverview=process.argv.includes('--operating-overview')||openReceivables||billingActivity||projectOutcomes||jobAccountingExport;
const jobDeliveryMode=process.argv.includes('--job-deliveries');
const projectCalendarHandoff=process.argv.includes('--project-calendar-handoff');
const calendarProjectDraft=process.argv.includes('--calendar-project-draft');
const firstProjectStarts=process.argv.includes('--first-project-starts');
const projectAccountingRoundTrip=process.argv.includes('--project-accounting-roundtrip');
const unbilledWorkQueue=process.argv.includes('--unbilled-work-queue');
const documentInvoiceReview=process.argv.includes('--document-invoice-review');
const invoiceOriginalMode=process.argv.includes('--invoice-original');
const nativeInvoiceImport=process.argv.includes('--native-invoice-import');
const invoiceCompletedWork=process.argv.includes('--invoice-completed-work');
const historicalInvoiceClient=process.argv.includes('--chicagoshots-historical-client');
const chicagoInvoiceEmail=process.argv.includes('--chicagoshots-invoice-email');
const chicagoInvoiceReminder=process.argv.includes('--chicagoshots-invoice-reminder');
const chicagoQuoteFollowups=process.argv.includes('--chicagoshots-quote-followups');
const studioQuoteFollowups=process.argv.includes('--chicagoshots-studio-quote-followups');
const chicagoProjectQuote=process.argv.includes('--chicagoshots-project-quote');
const chicagoQuoteInvoicing=process.argv.includes('--chicagoshots-quote-invoicing');
const chicagoQuotes=process.argv.includes('--chicagoshots-quotes')||chicagoQuoteInvoicing;
const firstProjectMember={...scopes[0],key:'chicagoshots-member',orgRole:'member'};
const firstProjectAdmin={...scopes[0],key:'chicagoshots-admin',orgRole:'admin'};
const auditScopes=firstProjectStarts||unbilledWorkQueue||documentInvoiceReview||invoiceOriginalMode||nativeInvoiceImport||invoiceCompletedWork||historicalInvoiceClient||verifiedPaidInvoices||chicagoInvoiceEmail||chicagoInvoiceReminder||chicagoQuotes||chicagoProjectQuote||chicagoQuoteFollowups||studioQuoteFollowups?[...scopes,firstProjectMember,firstProjectAdmin]:scopes;
const releaseFirstProjectRecords=new Set();
let firstProjectSource='ready';

const websiteMetricsPath='/phantom-ai/ops/chicagoshots/website-metrics';
const websiteActivityFrom='2026-11-29',websiteActivityThrough='2026-12-12';
const websiteMissingDate='2026-12-07',websiteZeroDate='2026-12-08';
const websiteActivityDays=Array.from({length:14},(_,index)=>({
 date:new Date(Date.UTC(2026,10,29+index)).toISOString().slice(0,10),
 counts:{page_view:index<7?10:20,cta_click:index<7?2:3,inquiry_start:index>=7?1:0,inquiry_submit:index===13?2:0},
}));
let websiteMetricsMode='full';
const websiteRequestSummaryPath='/api/business-workspaces/project-booking/summary';
const websiteRequestListPath='/api/business-workspaces/project-booking/submissions';
let websiteRequestSummaryMode='new';
const projectOutcomesPath='/api/business-workspaces/chicagoshots/project-outcomes';
const projectOutcomesPrivate={
  name:'Synthetic private outcome customer',
  id:'synthetic-private-outcome-contact-id',
  amount:'$9,876,543.21',
};
const projectOutcomesThirty={
  projectsStarted:9,projectCreationDays:6,projectsCompleted:5,projectsDelivered:4,
  projectsInvoiced:3,projectsCollected:1,projectsMissingIssueDate:2,
  paidWork:{jobs:3,repeatClients:1},
};
const paidRequestSourcesFixture=[
  {source:'/sports/football-coverage',jobs:1},
  {source:'landing-unavailable',jobs:1},
  {source:'no-linked-request',jobs:1},
];
const projectOutcomesNinety={
  projectsStarted:17,projectCreationDays:11,projectsCompleted:8,projectsDelivered:0,
  projectsInvoiced:null,projectsCollected:null,projectsMissingIssueDate:null,
  paidWork:null,
};
let projectOutcomesMode='current',releaseProjectOutcomes=null;
const jobFinanceProjectId='00000000-0000-4000-8000-000000000105';
const jobFinanceInvoiceId='synthetic-invoice-105';
const jobFinanceReportPath='/api/business-workspaces/chicagoshots/job-finances';
const jobFinanceEurProjectId='00000000-0000-4000-8000-000000000160';
const jobFinanceEurProjectName='Synthetic European tournament';
const jobFinanceReportRows={
 USD:[
   {id:jobFinanceProjectId,title:'Synthetic tournament project',clientLabel:'Synthetic team',
    invoiced_minor:9700,received_minor:5000,outstanding_minor:4700,expenses_minor:3500,
    owner_labor_minor:2000,net_cash_minor:1500,contribution_after_owner_labor_minor:1300},
   ...Array.from({length:20},(_,index)=>({
     id:'00000000-0000-4000-8000-000000000'+String(index+200),
     title:'Synthetic additional report project '+String(index+1).padStart(2,'0'),clientLabel:null,
     invoiced_minor:4700,received_minor:2100,outstanding_minor:2600,expenses_minor:900,
     owner_labor_minor:null,net_cash_minor:1200,contribution_after_owner_labor_minor:null,
   })),
 ],
 EUR:[
   {id:jobFinanceEurProjectId,title:jobFinanceEurProjectName,clientLabel:'Synthetic European team',
    invoiced_minor:0,received_minor:0,outstanding_minor:0,expenses_minor:2375,
    owner_labor_minor:5000,net_cash_minor:-2375,contribution_after_owner_labor_minor:-7375},
 ],
};
let jobFinanceLedgerMissing=false,jobFinanceReportStatus=0;
const jobFinanceIssueDate='2026-12-05', jobFinanceDueDate='2026-12-19';
const billingActivityPath='/api/business-workspaces/chicagoshots/billing-activity';
const billingToday='2026-12-12', billingPriorInvoiceId='synthetic-billing-invoice-prior';
const billingEuroInvoiceId='synthetic-billing-invoice-eur';
const billingEuroExpenseId='synthetic-billing-expense-eur';
const billingEuroExpenseDescription='Synthetic lighting rental';
const billingExpenseReceiptReference='SYNTHETIC-LIGHTING-456';
const billingSpendRows=[
  {id:'synthetic-billing-expense-gbp',description:'Synthetic editing hours',category:'Contractors',
    date:'2026-12-11',currency:'GBP',amountMinor:4499},
  {id:'synthetic-billing-expense-usd',description:'Synthetic recording fee',category:'Fees',
    date:'2026-12-09',currency:'USD',amountMinor:780},
  {id:billingEuroExpenseId,description:billingEuroExpenseDescription,category:'Equipment',
    date:'2026-12-01',currency:'EUR',amountMinor:3012},
];
const billingRows={
  issued:[
    {id:billingPriorInvoiceId,invoiceId:billingPriorInvoiceId,invoiceNumber:'INV-PRIOR',clientLabel:'Synthetic prior period client',
      date:'2026-11-22',currency:'USD',amountMinor:7200},
    {id:jobFinanceInvoiceId,invoiceId:jobFinanceInvoiceId,invoiceNumber:'INV-JOB-105',clientLabel:'Synthetic camera client',
      date:jobFinanceIssueDate,currency:'USD',amountMinor:9700},
    {id:billingEuroInvoiceId,invoiceId:billingEuroInvoiceId,invoiceNumber:'INV-BILLING-EUR',clientLabel:'Synthetic European client',
      date:'2026-12-06',currency:'EUR',amountMinor:2355},
    ...Array.from({length:19},(_,index)=>{
      const id='synthetic-billing-invoice-'+String(index+1).padStart(2,'0');
      return {id,invoiceId:id,invoiceNumber:'INV-EXTRA-'+(index+1),clientLabel:null,
        date:'2026-12-02',currency:'USD',amountMinor:1000};
    }),
  ],
  received:[
    {id:'synthetic-billing-prior-payment',invoiceId:billingPriorInvoiceId,invoiceNumber:'INV-PRIOR',clientLabel:'Synthetic prior period client',
      date:'2026-12-07',currency:'USD',amountMinor:5000},
    {id:'synthetic-billing-eur-payment',invoiceId:billingEuroInvoiceId,invoiceNumber:'INV-BILLING-EUR',clientLabel:'Synthetic European client',
      date:'2026-12-08',currency:'EUR',amountMinor:1250},
  ],
};
let billingActivityFixture=false,billingPaymentsUnavailable=false,billingActivityDenied=false;
let billingInvoicesUnavailable=false,billingExpensesUnavailable=false,billingMalformedNet=false,billingChangedExpense=false;
let interruptHistoricalBillingSave=false;
const historicalBillingWrites=new Map();

function billingActivityResponse(tenant,{from,to,kind,page}) {
  const periodRows=rows=>rows.filter(row=>row.date>=from&&row.date<=to);
  const historicalRows=[...historicalBillingWrites.values()].map(({invoice})=>({
    id:invoice.id,invoiceId:invoice.id,invoiceNumber:invoice.number,clientLabel:invoice.clientName,
    date:invoice.issuedOn,currency:invoice.currency,amountMinor:invoice.totalMinor,
  }));
  const issued=billingInvoicesUnavailable?null:periodRows([...billingRows.issued,...historicalRows]);
  const received=billingInvoicesUnavailable||billingPaymentsUnavailable?null:periodRows(billingRows.received);
  const spent=billingExpensesUnavailable?null:periodRows(billingSpendRows);
  const rollup=(rows,currency)=>{
    const matching=rows?.filter(row=>row.currency===currency);
    return {
      amount:matching?.reduce((total,row)=>total+row.amountMinor,0)??null,
      count:matching?.length??null,
    };
  };
  const active=[...(issued??[]),...(received??[]),...(spent??[])];
  const currencies=[...new Set(active.map(row=>row.currency))].sort().map(currency=>{
    const invoice=rollup(issued,currency),payment=rollup(received,currency),expense=rollup(spent,currency);
    const netMinor=payment.amount===null||expense.amount===null?null:payment.amount-expense.amount;
    return {currency,issuedMinor:invoice.amount,issuedCount:invoice.count,receivedMinor:payment.amount,receivedCount:payment.count,
      spentMinor:expense.amount,spentCount:expense.count,
      netMinor:billingMalformedNet&&currency==='EUR'&&netMinor!==null?netMinor+1:netMinor};
  });
  const entries=({issued,received,spent})[kind]?.slice().sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  const pageSize=20, actualPage=Math.min(page,Math.max(1,Math.ceil((entries?.length??0)/pageSize)));
  return {ok:true,tenant_id:tenant,today:billingToday,from,to,kind,
    sources:{invoices:issued!==null,payments:received!==null,expenses:spent!==null},
    unrecordedIssuanceCount:issued===null?null:historicalBillingDates.size-historicalBillingWrites.size,
    currencies,page:actualPage,pageSize,total:entries?.length??null,
    items:entries?.slice((actualPage-1)*pageSize,actualPage*pageSize)??[]};
}

function billingInvoiceRecords(tenant) {
  if(!billingActivityFixture)return [];
  return billingRows.issued.filter(row=>row.invoiceId!==jobFinanceInvoiceId).map(row=>({
    id:row.invoiceId,number:row.invoiceNumber,tenantId:tenant,status:'sent',
    clientName:row.clientLabel||'Synthetic billed client',clientEmail:'billing@example.invalid',clientAddress:'Synthetic location',
    issueDate:row.date,issuedOn:row.date,dueDate:'2026-12-22',currency:row.currency,
    lineItems:[{description:'Synthetic billing activity work',quantity:1,unitPriceMinor:row.amountMinor,amountMinor:row.amountMinor}],
    subtotalMinor:row.amountMinor,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor:row.amountMinor,
    notes:'',source:'manual',updatedAt:row.date+'T17:00:00Z',
  }));
}
const jobArchivePath='/api/business-workspaces/chicagoshots/projects/'+jobFinanceProjectId+'/accounting-export';
const jobArchiveProjectTitle='Synthetic tournament project';
const jobArchiveToday='2026-12-12',jobArchiveAsOf='2026-12-13T05:30:00.000Z',jobArchivePaymentDate='2026-12-07';
const jobArchiveExpense='synthetic-job-expense',jobArchivePayment='synthetic-job-payment';
const jobArchiveReceiptId='00000000-0000-4000-8000-000000000180';
const jobArchiveReceiptPath='/api/finance/transactions/'+jobArchiveExpense+'/receipt/file';
const jobArchiveReceiptBytes=Buffer.from('%PDF-1.7\nExact synthetic job receipt.\n%%EOF\n','utf8');
const jobArchiveReceipt={
  id:jobArchiveReceiptId,reference:'Synthetic rental receipt',
  attachment:{fileName:'Field rental receipt.pdf',mediaType:'application/pdf',byteLength:jobArchiveReceiptBytes.length,
    sha256:createHash('sha256').update(jobArchiveReceiptBytes).digest('hex')},
};
const jobArchiveReceiptMember='receipts/0001-'+jobArchiveReceiptId+'.pdf';
const jobArchiveOriginalPath='/api/invoices/'+jobFinanceInvoiceId+'/original';
const jobArchiveOriginalMember='original-invoices/0001.pdf';
const jobArchiveOriginals=['Signed invoice.pdf','Corrected original.pdf'].map(fileName=>{
  const bytes=Buffer.from('%PDF-1.7\nSynthetic evidence: '+fileName+'\n%%EOF\n','utf8');
  return {bytes,attachment:{fileName,mediaType:'application/pdf',byteLength:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')}};
});
let jobArchiveFault=0,jobArchiveCorruptReceipt=false,jobArchiveChangeOnReceipt=false,jobArchiveRevision=1;
let jobArchiveOriginalIndex=0,jobArchiveChangeOnOriginal=false;
const jobArchiveAmount=()=>jobArchiveRevision===1?3500:3600;

const jobDraftInvoiceId='synthetic-draft-106', jobDraftInvoiceNumber='INV-DRAFT-106';
const jobDraftIssueDate='2026-12-06', jobDraftDueDate='2026-12-20', jobDraftTotalMinor=23500;
const jobDraftClient='Synthetic camera company';
const secondJobDraftInvoiceId='synthetic-draft-107';
const studioDrafts=[
  [jobDraftInvoiceId,jobDraftInvoiceNumber,jobDraftClient,jobDraftIssueDate,jobDraftTotalMinor],
  [secondJobDraftInvoiceId,'INV-DRAFT-107','Synthetic event company','2026-12-07',7200],
  ['synthetic-draft-108','INV-DRAFT-108','Synthetic team company','2026-12-08',8750],
  ['synthetic-draft-109','INV-DRAFT-109','Synthetic school company','2026-12-09',32000],
].map(([id,number,clientLabel,issueDate,totalMinor])=>({id,number,clientLabel,issueDate,totalMinor,currency:'USD'}));
const studioOverdue=[
  ['synthetic-invoice-103','INV-SYNTHETIC','2026-12-08',12345,4500,'USD'],
  ['synthetic-invoice-110','INV-OVERDUE-110','2026-12-09',2500,0,'EUR'],
  ['synthetic-invoice-111','INV-OVERDUE-111','2026-12-09',5400,0,'USD'],
  ['synthetic-invoice-112','INV-OVERDUE-112','2026-12-10',3700,0,'USD'],
].map(([id,number,dueDate,totalMinor,matchedMinor,currency])=>({
 id,number,dueDate,totalMinor,matchedMinor,balanceMinor:totalMinor-matchedMinor,currency,
}));
let overdueLedgerFault=false;
const historicalSentId=studioOverdue[0].id;
const historicalPaidId='synthetic-billing-paid';
const historicalVoidId='synthetic-billing-void';
const historicalBillingDates=new Map([[historicalSentId,'2026-11-18'],[historicalPaidId,'2026-11-16']]);

function operatingInvoiceDocument(tenant) {
 const extraBillingRecords=billingActivityFixture?[
   {id:historicalPaidId,number:'INV-LEGACY-PAID',dueDate:'2026-12-09',totalMinor:4560,currency:'USD',status:'paid'},
   {id:historicalVoidId,number:'INV-LEGACY-VOID',dueDate:'2026-12-09',totalMinor:1230,currency:'USD',status:'void'},
 ]:[];
 return {tenantId:tenant,version:1+historicalBillingWrites.size,invoices:[...billingInvoiceRecords(tenant),{
   id:jobFinanceInvoiceId,number:'INV-JOB-105',projectId:jobFinanceProjectId,tenantId:tenant,status:'sent',
   clientName:'Synthetic camera client',clientEmail:'job@example.invalid',clientAddress:'Synthetic location',
   issueDate:jobFinanceIssueDate,issuedOn:jobFinanceIssueDate,dueDate:jobFinanceDueDate,currency:'USD',
   lineItems:[{description:'Synthetic job work',quantity:1,unitPriceMinor:9700,amountMinor:9700}],
   subtotalMinor:9700,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor:9700,notes:'',source:'manual',
   updatedAt:'2026-12-05T17:00:00Z',
 },...studioDrafts.map(({id,number,clientLabel,issueDate,totalMinor,currency})=>({
   id,number,projectId:forFinanceProject(id)?jobFinanceProjectId:undefined,tenantId:tenant,status:'draft',
   clientName:'Synthetic invoice contact',clientCompany:clientLabel,clientEmail:'job@example.invalid',clientAddress:'Synthetic location',
   issueDate,dueDate:jobDraftDueDate,currency,
   lineItems:[{description:'Synthetic camera package',quantity:1,unitPriceMinor:totalMinor,amountMinor:totalMinor}],
   subtotalMinor:totalMinor,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor,notes:'',source:'manual',
   updatedAt:issueDate+'T17:00:00Z',
 })),...[...studioOverdue.slice().reverse(),...extraBillingRecords].map(({id,number,dueDate,totalMinor,currency,status='sent'})=>(
   historicalBillingWrites.get(id)?.invoice??{
     id,number,dueDate,currency,tenantId:tenant,status,issueDate:'2026-12-01',
     issuedOn:id===historicalSentId||status!=='sent'?undefined:'2026-12-01',
     clientName:'Synthetic collections client',clientEmail:'job@example.invalid',clientAddress:'Synthetic location',
     lineItems:[{description:'Synthetic photo coverage',quantity:1,unitPriceMinor:totalMinor,amountMinor:totalMinor}],
     subtotalMinor:totalMinor,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor,notes:'',
     source:'manual',updatedAt:'2026-12-01T17:00:00Z',
   }
 ))]};
}

const receivablesRows=[
  {id:'receivable-legacy',number:'AR-LEGACY',dueDate:'2026-09-12',currency:'USD',totalMinor:10000,clientCompany:'Synthetic Legacy Sports Club',age:'late-91',balanceMinor:5500},
  {id:'receivable-90',number:'AR-90',dueDate:'2026-09-13',currency:'USD',totalMinor:2200,age:'late-61-90',balanceMinor:2200},
  {id:'receivable-31',number:'AR-31',dueDate:'2026-11-11',currency:'EUR',totalMinor:2345,age:'late-31-60',balanceMinor:2345},
  {id:'receivable-30-eur',number:'AR-30-EUR',dueDate:'2026-11-12',currency:'EUR',totalMinor:9100,age:'late-1-30',balanceMinor:9100},
  {id:'receivable-30-usd',number:'AR-30-USD',dueDate:'2026-11-12',currency:'USD',totalMinor:777,age:'late-1-30',balanceMinor:777},
  {id:'receivable-today',number:'AR-TODAY',dueDate:'2026-12-12',currency:'USD',totalMinor:1200,age:'current',balanceMinor:1200},
  {id:'receivable-future',number:'AR-FUTURE',dueDate:'2026-12-19',currency:'EUR',totalMinor:1820,age:'current',balanceMinor:1820},
];
const receivablesExcluded=[
  {id:'receivable-covered',number:'AR-COVERED',dueDate:'2026-12-11',currency:'USD',totalMinor:1975,status:'sent'},
  {id:'receivable-paid',number:'AR-PAID',dueDate:'2026-11-12',currency:'USD',totalMinor:3380,status:'paid'},
  {id:'receivable-void',number:'AR-VOID',dueDate:'2026-12-10',currency:'EUR',totalMinor:2580,status:'void'},
  {id:'receivable-draft',number:'AR-DRAFT',dueDate:'2026-12-20',currency:'USD',totalMinor:4960,status:'draft'},
];
let receivablesFixture=null;
function receivableInvoice(row,tenant){
  const { id,number,dueDate,currency,totalMinor,clientCompany,status='sent' }=row;
  const issuedOn=id==='receivable-legacy'||status==='draft'?undefined:'2026-09-01';
  return { id,number,dueDate,currency,totalMinor,tenantId:tenant,status,clientCompany,issuedOn,
    clientName:'Synthetic receivables client',clientEmail:'collections@example.invalid',clientAddress:'Synthetic location',
    issueDate:'2026-09-01',lineItems:[{description:'Synthetic coverage',quantity:1,unitPriceMinor:totalMinor,amountMinor:totalMinor}],
    subtotalMinor:totalMinor,taxRatePct:0,taxMinor:0,discountMinor:0,notes:'',source:'manual',updatedAt:'2026-12-01T17:00:00Z' };
}
function receivablePayment(id,amountMinor,tenant){
  return { id:id+'-payment',tenantId:tenant,currency:'USD',amountMinor,testMode:false,
    description:'Synthetic received payment',date:'2026-12-10',category:'Service income',source:'manual',
    reconciliationStatus:'unreconciled',invoiceMatch:{id:id+'-match',invoiceId:id,matchedAt:'2026-12-10T19:00:00Z',matchedBy:'synthetic'} };
}
const paidMatchFullId='paid-match-full', paidMatchPartialId='paid-match-partial';
const paidMatchLegacyId='paid-match-legacy', paidMatchDraftId='paid-match-draft';
const paidMatchVoidId='paid-match-void', paidMatchFutureId='paid-match-future';
const paidMatchOverId='paid-match-over', paidMatchRecordId='paid-match-record';
const paidMatchFixtureRows=[
 {id:paidMatchFullId,number:'PM-FULL',totalMinor:60000},
 {id:paidMatchPartialId,number:'PM-PARTIAL',totalMinor:30000},
 {id:paidMatchLegacyId,number:'PM-LEGACY',totalMinor:48500,status:'paid'},
 {id:paidMatchDraftId,number:'PM-DRAFT-DEPOSIT',totalMinor:2500,status:'draft'},
 {id:paidMatchVoidId,number:'PM-VOID',totalMinor:4500,status:'void'},
 {id:paidMatchFutureId,number:'PM-FUTURE-MATCH',totalMinor:1000},
 {id:paidMatchOverId,number:'PM-OVERMATCH',totalMinor:1000},
 {id:paidMatchRecordId,number:'PM-RECORD',totalMinor:4000},
].map(row=>({dueDate:'2026-12-19',currency:'USD',...row}));
const paidMatchPaymentPath='/api/invoices/'+paidMatchRecordId+'/payments';
let paidMatchEvidenceMode='ready',paidMatchLedgerVersion=1,paidMatchLedgerRows=[],releasePaidMatchReads=[];
function initialPaidMatchLedger(tenant){
 const paid=receivablePayment(paidMatchFullId,60000,tenant);
 const future=receivablePayment(paidMatchFutureId,1000,tenant);
 future.invoiceMatch.matchedAt='2026-12-13T05:31:00.000Z';
 return [
  paid,receivablePayment(paidMatchPartialId,12500,tenant),
  receivablePayment(paidMatchDraftId,2500,tenant),receivablePayment(paidMatchVoidId,4500,tenant),
  future,receivablePayment(paidMatchOverId,1001,tenant),receivablePayment(paidMatchRecordId,1500,tenant),
 ];
}
const forFinanceProject=id=>id===jobDraftInvoiceId||(multipleProjectDrafts&&id===secondJobDraftInvoiceId);
const workflowTenant='client-chicagoshots', workflowClientId='00000000-0000-4000-8000-000000000130';
const businessRecordsPath='/api/business-workspaces/records';
const invoiceEmailTarget={
  ...receivableInvoice({id:jobDraftInvoiceId,number:jobDraftInvoiceNumber,dueDate:jobDraftDueDate,
    currency:'CAD',totalMinor:125037,status:'draft'},workflowTenant),
  clientName:'Synthetic same-name billing client',clientEmail:'Billing+league@example.invalid',
  issueDate:jobDraftIssueDate,notes:'Synthetic internal billing memo',clientAddress:'120 Synthetic Avenue',purchaseOrderNumber:'DIST-2026-42',
};
const invoiceEmailSibling={
  ...invoiceEmailTarget,id:secondJobDraftInvoiceId,number:studioDrafts[1].number,
  clientEmail:'invoices-other@example.invalid',updatedAt:'2026-12-01T18:00:00Z',
};
const invoiceEmailMissing={
  ...invoiceEmailTarget,id:studioDrafts[2].id,number:studioDrafts[2].number,clientEmail:'',
};
const invoiceEmailVoided={...receivableInvoice(paidMatchFixtureRows.find(row=>row.id===paidMatchVoidId),workflowTenant),
  clientName:invoiceEmailTarget.clientName,clientEmail:invoiceEmailTarget.clientEmail};
let staleInvoiceEmailRead=false,holdInvoiceEmailRead=false,releaseInvoiceEmailRead=null;
const reminderOriginalNumber='CUSTOMER/<Final-901>';
const reminderTarget={
  ...receivableInvoice({id:'reminder-cad',number:'AR-REMINDER-CAD',dueDate:'2026-12-10',
    currency:'CAD',totalMinor:125037},workflowTenant),
  clientName:invoiceEmailTarget.clientName,clientEmail:invoiceEmailTarget.clientEmail,notes:invoiceEmailTarget.notes,
  originalInvoiceNumber:reminderOriginalNumber,source:'document_analysis',
};
const reminderInvalidEmail={...reminderTarget,id:'reminder-invalid-email',number:'AR-REMINDER-BAD-EMAIL',
  originalInvoiceNumber:undefined,clientEmail:'one@example.invalid, two@example.invalid'};
const reminderLegacy={...reminderTarget,id:'reminder-legacy',number:'AR-REMINDER-LEGACY',
  originalInvoiceNumber:undefined,issuedOn:undefined};
const reminderFuture={...reminderTarget,id:'reminder-future',number:'AR-REMINDER-FUTURE',
  originalInvoiceNumber:undefined,dueDate:'2026-12-19'};
const reminderPaid={...reminderTarget,id:'reminder-paid',number:'AR-REMINDER-PAID',
  originalInvoiceNumber:undefined,clientEmail:'other-billing@example.invalid'};
const reminderInvoices=[reminderPaid,reminderInvalidEmail,reminderLegacy,reminderFuture,invoiceEmailVoided,reminderTarget];
const reminderPaidMatch=receivablePayment(reminderPaid.id,reminderPaid.totalMinor,workflowTenant);
const reminderPartialMatch=receivablePayment(reminderTarget.id,25000,workflowTenant);
const reminderInitialTransactions=[reminderPaidMatch,reminderPartialMatch].map(row=>({...row,currency:'CAD'}));
let reminderTransactions=reminderInitialTransactions,reminderLedgerVersion=1;
let reminderScenarioActive=false,staleReminderInvoice=false,holdReminderPayments=false,releaseReminderPayments=null;
let holdReminderInvoices=false,releaseReminderInvoices=null;
const documentInvoice={
  name:'synthetic-media-invoice.txt', reference:'INV-DOC-7820', client:'Synthetic media client',
  issueDate:'2026-10-21',dueDate:'2026-11-18',currency:'EUR',purchaseOrderNumber:'DIST-2026-104',
  lineItems:[
    {description:'Photography coverage',quantity:1,unitPriceMinor:12550,amountMinor:12550},
    {description:'Image retouching',quantity:1,unitPriceMinor:2450,amountMinor:2450},
  ],
};
const namedDocumentInvoiceText=[
  'Invoice No: '+documentInvoice.reference,'Bill to: '+documentInvoice.client,
  'Invoice Date: '+documentInvoice.issueDate,'Due Date: '+documentInvoice.dueDate,
  'Purchase Order: '+documentInvoice.purchaseOrderNumber,'Currency: '+documentInvoice.currency,
  ...documentInvoice.lineItems.map(row=>row.description+' EUR '+(row.unitPriceMinor/100).toFixed(2)),
  'Total EUR 150.00',
].join('\n');
const incompleteDocumentInvoice={
  name:'synthetic-incomplete-invoice.txt',
  text:'Invoice\nInvoice No: INV-DOC-UNKNOWN\nBill to: Synthetic other client\nProduction editing 65.00\nTotal 65.00',
};
const printedInvoice={
  name:'synthetic-printed-invoice.pdf',reference:'TEST-872',client:'Example league',
  issueDate:'2026-10-21',dueDate:'2026-11-18',currency:'EUR',
  lineItems:[
    {description:'Media coverage',quantity:2,unitPriceMinor:5325,amountMinor:10650},
    {description:'Editing',quantity:1,unitPriceMinor:4350,amountMinor:4350},
  ],
};
const printedInvoiceTotal=printedInvoice.lineItems.reduce((sum,row)=>sum+row.amountMinor,0);
const printedInvoiceMoney=minor=>printedInvoice.currency+' '+(minor/100).toFixed(2);
const printedInvoiceMarkup=`<!doctype html>
<meta charset="utf-8">
<title>Example invoice</title>
<style>
body { margin: 42px; color: #222; font: 14px Arial, sans-serif }
h1 { font-size: 26px; margin: 0 0 22px }
header { display: flex; justify-content: space-between; margin: 0 0 24px }
h2 { font-size: 15px; margin: 0 0 5px }
p { margin: 3px 0 }
table { width: 100%; border-collapse: collapse; margin: 0 0 16px }
td, th { border-bottom: 1px solid #ccc; padding: 9px; text-align: right }
td:first-child, th:first-child { text-align: left; padding-left: 0 }
.summary { margin-left: auto; width: 260px; text-align: right }
</style>
<h1>Invoice</h1>
<header>
  <section><h2>Bill to</h2><p>${printedInvoice.client}</p></section>
  <section>
    <p>Invoice No: ${printedInvoice.reference}</p>
    <p>Invoice Date: ${printedInvoice.issueDate}</p>
    <p>Due Date: ${printedInvoice.dueDate}</p>
    <p>Currency: ${printedInvoice.currency}</p>
  </section>
</header>
<table>
  <thead><tr><th>Description</th><th>Qty</th><th>Unit Price</th><th>Amount</th></tr></thead>
  <tbody>${printedInvoice.lineItems.map(row=>`<tr><td>${row.description}</td><td>${row.quantity}</td>
    <td>${printedInvoiceMoney(row.unitPriceMinor)}</td><td>${printedInvoiceMoney(row.amountMinor)}</td></tr>`).join('')}</tbody>
</table>
<section class="summary"><p>Subtotal: ${printedInvoiceMoney(printedInvoiceTotal)}</p>
  <p><b>Total: ${printedInvoiceMoney(printedInvoiceTotal)}</b></p></section>`;
const documentInvoiceSavedId='synthetic-saved-document-invoice';
let expectedDocumentInvoice=documentInvoice,savedDocumentInvoice=null;
const nativeInvoiceImportPath='/api/invoices/import';
const nativeImportedInvoiceId='00000000-0000-4000-8000-000000000851';
const nativeScannedInvoiceId='00000000-0000-4000-8000-000000000852';
const nativeLegacyInvoiceId='00000000-0000-4000-8000-000000000853';
const nativeLegacyInvoiceReference='INV-HISTORIC/781';
const nativeLegacyInvoice={...receivableInvoice({
  id:nativeLegacyInvoiceId,number:'INV-NATIVE-LEGACY-01',dueDate:'2026-12-15',
  currency:'USD',totalMinor:12500,status:'sent',
},workflowTenant),source:'document_analysis',notes:'Original invoice number: '+nativeLegacyInvoiceReference};
const nativeScannedInvoice={
  name:'synthetic-scanned-invoice.png',client:'Synthetic scanned invoice customer',issueDate:'2026-11-03',
  dueDate:'2026-12-03',currency:'USD',reference:'SCAN/2026-701',
  lineItems:[{description:'Scan review service',quantity:1,unitPriceMinor:7250,amountMinor:7250}],
};
const nativeRenamedInvoice='synthetic-printed-invoice-copy.pdf';
const nativeDuplicateReference='INV-DUPLICATE-EDIT';
const nativeActualIssueDate='2026-10-29';
const nativeDuplicateIssueDate='2026-11-06';
const nativeInvoiceImports=new Map();
let nativeInvoiceRecords=[], nativeImportRev=1, nativeImportLoseAck=false, nativePdfBytes, nativeScanBytes;
const invoiceOriginalTargetId='00000000-0000-4000-8000-000000000845';
const invoiceOriginalOtherId='00000000-0000-4000-8000-000000000846';
const invoiceOriginalTarget={...receivableInvoice({
  id:invoiceOriginalTargetId,number:'INV-NATIVE-ORIGINAL-A',dueDate:'2026-12-22',
  currency:'USD',totalMinor:11000,status:'sent',
},workflowTenant),clientName:'Synthetic same-name client',notes:'Original reference INV-113'};
const invoiceOriginalOther={...invoiceOriginalTarget,id:invoiceOriginalOtherId,number:'INV-NATIVE-ORIGINAL-B'};
const invoiceOriginalPath='/api/invoices/'+invoiceOriginalTargetId+'/original';
const invoiceOriginalNames=['synthetic-invoice-original.pdf','synthetic-invoice-replacement.pdf'];
let invoiceOriginalRecord=invoiceOriginalTarget,invoiceOriginalVersion=1,invoiceOriginalPayloads=[];
let invoiceOriginalLostAck=false,invoiceOriginalConflict=false;
const deliveryJobId='00000000-0000-4000-8000-000000000190';
const otherDeliveryJobId='00000000-0000-4000-8000-000000000191';
const newDeliveryId='00000000-0000-4000-8000-000000000192';
const legacyDeliveryId='00000000-0000-4000-8000-000000000193';
const otherDeliveryId='00000000-0000-4000-8000-000000000194';
const completedDeliveryJobId='00000000-0000-4000-8000-000000000195';
const pastDeliveryId='00000000-0000-4000-8000-000000000196';
const completedDeliveryJobDate='2026-12-05', pastDeliveryDate='2026-11-20', pastDeliveryTitle='Synthetic previously delivered gallery';
const deliveryTitle='Synthetic match gallery';
const deliveryDue='2026-12-17', deliveredOn='2026-12-10';
const deliveryRecord=(id,kind,title,fields={})=>({
  id,kind,title,tenantId:workflowTenant,businessId:workflowTenant,ws:workflowTenant,version:1,
  status:'draft',customer:'',due:'',notes:'',metadata:{},createdAt:'2026-12-10T16:00:00Z',
  updatedAt:'2026-12-10T16:00:00Z',...fields,
});
const invoiceWorkProjectId='00000000-0000-4000-8000-000000000854';
const invoiceWorkTitle='Synthetic completed ChicagoShots job';
const invoiceWorkDate='2026-12-10';
const invoiceWorkClientName='Current synthetic CRM contact';
const invoiceWorkLinkPath='/api/invoices/'+nativeImportedInvoiceId+'/project-link';
const invoiceWorkOriginal={
  ...receivableInvoice({
    id:nativeImportedInvoiceId,number:'INV-COMPLETED-WORK-01',dueDate:'2026-12-21',
    currency:'USD',totalMinor:12000,clientCompany:'Historic synthetic billing company',
  },workflowTenant),
  source:'document_analysis',clientName:'Historic synthetic billed name',originalInvoiceNumber:'PRINT-CW-87',
  originalAttachment:{fileName:'synthetic-completed-work-invoice.pdf',mediaType:'application/pdf',
    byteLength:500,sha256:'4'.repeat(64)},
};
let invoiceWorkRecord,invoiceWorkSavedProject,invoiceWorkProjectCommand,invoiceWorkLoseSaveAck,invoiceWorkStaleAfterJob;
const invoiceWorkClientPath='/orgs/'+workflowTenant+'/crm/contacts/job-client';
const historicalClientReview={name:'Reviewed synthetic billing contact',organization:'Reviewed synthetic team',
  email:'billing+reviewed@example.invalid'};
const historicalClientRecord={...historicalClientReview,id:workflowClientId,ws:workflowTenant,
  type:'client',status:'won',crmStage:'Active Client'};
let invoiceWorkHistoricalActive=false,historicalClientSaved,historicalClientCommand,historicalClientLoseAck;
let historicalInvoiceLinkChanged=false;
let releaseHistoricalClientAck;
const deliveryJob=deliveryRecord(deliveryJobId,'project','Synthetic duplicate-name job',{status:'production'});
const deliveryRecords=[
  deliveryJob, {...deliveryJob,id:otherDeliveryJobId},
  deliveryRecord(completedDeliveryJobId,'project','Synthetic completed job without deliveries',{
    status:'complete',completedOn:completedDeliveryJobDate,
  }),
  deliveryRecord(legacyDeliveryId,'delivery','Synthetic standalone gallery',{status:'complete'}),
  deliveryRecord(otherDeliveryId,'delivery','Synthetic unrelated gallery',{projectId:otherDeliveryJobId}),
];
let savedJobDelivery=null, savedPastDelivery=null, originalDeliveryRequest=null, deliveryWrongProject=false;
const projectExpensePath='/api/finance/expenses';
const projectAccountingTitle='Synthetic same-title production';
const projectAccountingProject=deliveryRecord(jobFinanceProjectId,'project',projectAccountingTitle,{
  status:'production',customer:'Synthetic target client',due:'2026-12-18',clientContactId:workflowClientId,
});
const projectAccountingOther={...projectAccountingProject,id:otherDeliveryJobId,customer:'Synthetic different client',
  clientContactId:'00000000-0000-4000-8000-000000000402',due:'2026-12-13'};
const projectAccountingExpenseDetails={
  id:'00000000-0000-4000-8000-000000000403',description:'Synthetic project lighting rental',
  date:'2026-12-12',amountMinor:4250,category:'Equipment',currency:'USD',
};
const projectAccountingReceipt={
  id:'00000000-0000-4000-8000-000000000404',reference:'Synthetic receipt LR-42',url:null,
};
let projectAccountingExpense=null, projectAccountingInvoiceMoved=false, projectAccountingProjectMissing=false;
let projectAccountingInvoiceUnavailable=false;
const projectAccountingLedger=()=>({
  tenantId:workflowTenant,version:projectAccountingExpense?2:1,
  transactions:projectAccountingExpense?[projectAccountingExpense]:[],
});
const studioPrioritiesPath='/api/business-workspaces/chicagoshots/studio-priorities';
const unbilledQueuePath='/api/business-workspaces/chicagoshots/unbilled-projects';
const unbilledJobs=Array.from({length:23},(_,index)=>{
  const completedOn=new Date(Date.UTC(2026,11,12-index)).toISOString().slice(0,10);
  const title=index===0||index===3?'Synthetic same-title shoot':'Synthetic unbilled job '+(index+1);
  const id='00000000-0000-4000-8000-000000000'+String(600+index);
  return deliveryRecord(id,'project',title,{status:'complete',version:2,due:completedOn,completedOn,
    customer:'Synthetic client '+(index+1),clientContactId:workflowClientId});
});
const recentlyBilledWork={...unbilledJobs[0],id:'00000000-0000-4000-8000-000000000699',
  title:'Synthetic job with an invoice'};
const unbilledTarget=unbilledJobs[3];
const unbilledDraftId='synthetic-invoice-from-queue';
let unbilledDraft=null, unbilledQueueState='current';
const remainingUnbilled=()=>unbilledJobs.filter(row=>row.id!==
  (unbilledQueueState==='target-removed'?unbilledTarget.id:unbilledDraft?.projectId));
const deliveryQueueToday='2026-12-12', deliveryQueueThrough='2026-12-19';
const deliveryQueueJob={...deliveryJob,customer:'Synthetic private project company'};
const deliveryQueueParent={...deliveryQueueJob,id:otherDeliveryJobId};
const deliveryQueueId=index=>'00000000-0000-4000-8000-000000000'+String(index+300);
const deliveryQueueItems=[
  ['Synthetic overdue team gallery','2026-12-09','review'],
  ['Synthetic gallery due today','2026-12-12','ready'],
  ['Synthetic upcoming delivery','2026-12-15','preparing'],
  ['Synthetic boundary delivery','2026-12-19','draft'],
].map(([title,due,status],index)=>deliveryRecord(deliveryQueueId(index),'delivery',title,{
  due,status,projectId:index===0?deliveryQueueJob.id:deliveryQueueParent.id,
}));
const deliveryQueueExcluded=[
  deliveryRecord(deliveryQueueId(4),'delivery','Synthetic already delivered gallery',{
    due:'2026-12-10',status:'complete',deliveredOn,projectId:deliveryQueueJob.id,
  }),
  deliveryRecord(deliveryQueueId(5),'delivery','Synthetic later gallery',{
    due:'2026-12-20',projectId:deliveryQueueJob.id,
  }),
  deliveryRecord(deliveryQueueId(6),'delivery','Synthetic legacy standalone gallery',{due:'2026-12-11'}),
];
const deliveryQueueFeed={
  count:deliveryQueueItems.length,
  items:deliveryQueueItems.slice(0,3).map(({id,title,due,projectId})=>({
    id,title,due,projectId,projectTitle:deliveryQueueJob.title,
  })),
};
let dueDeliveryFeed='ready', dueDeliveryWrongParent=false, deliveryQueueActive=false;
const workflowClientHistoryPath=`/orgs/${workflowTenant}/crm/contacts/${workflowClientId}/business-history`;
const clientDelivery=deliveryRecord(deliveryQueueId(10),'delivery','Synthetic recorded client gallery',{
  status:'complete',projectId:jobFinanceProjectId,due:deliveryDue,deliveredOn,
});
const clientDeliveryOtherClientId=deliveryQueueId(11);
const clientDeliveryAlternateProject=deliveryRecord(deliveryQueueId(12),'project',jobArchiveProjectTitle,{
  status:'complete',completedOn:jobFinanceIssueDate,clientContactId:workflowClientId,
});
let clientDeliverySource='ready', nativeClientDeliveryDrift=null;
const workflowProjectId='00000000-0000-4000-8000-000000000131', workflowProjectName='Synthetic client kickoff';
const workflowProjectDue='2027-01-05';
let workflowProject=null;
const requestProjectLink=process.argv.includes('--request-project-link');
const requestLinkedProjectId='00000000-0000-4000-8000-000000000185';
const requestLinkSource={submissionId:requestFixtureId,formId:'F'.repeat(43),formVersion:1,formDigest:'a'.repeat(64),contentHash:'b'.repeat(64)};
const requestLinkedRecord={
 id:requestLinkedProjectId,tenantId:workflowTenant,businessId:workflowTenant,ws:workflowTenant,kind:'project',
 status:'draft',version:1,title:'Synthetic request-linked production',customer:'Synthetic client company',due:'',
 notes:'Synthetic request handoff.',clientContactId:workflowClientId,metadata:{},
 createdAt:'2026-12-12T10:00:00.000Z',updatedAt:'2026-12-12T10:00:00.000Z',projectRequestSource:requestLinkSource,
};
let requestProjectWrongSource=false;
const studioSchedule=process.argv.includes('--studio-schedule');
const calendarPath='/api/business-workspaces/project-calendar';
const handoffClock='2026-12-13T06:30:00.000Z';
const handoffProjectTitle='Synthetic tournament shoot';
const handoffProjectDay='2026-12-13';
const handoffProject=deliveryRecord('00000000-0000-4000-8000-000000000370','project',handoffProjectTitle,{
  status:'production',due:handoffProjectDay,customer:'Private synthetic customer',notes:'Private synthetic production notes',
});
const handoffProjects=[
  {...handoffProject,id:'00000000-0000-4000-8000-000000000369',due:'2026-12-22'},
  handoffProject,
  {...handoffProject,id:'00000000-0000-4000-8000-000000000371',title:'Synthetic project with a past date',due:'2026-12-12'},
  {...handoffProject,id:'00000000-0000-4000-8000-000000000372',title:'Synthetic completed project',status:'complete',completedOn:'2026-12-11',due:'2026-12-11'},
];
let handoffProjectChanged=false, holdHandoffProjectRead=false, releaseHandoffProjectRead;
let handoffCalendarState='ready', handoffEvent;
const eventProjectTitle='Synthetic duplicate-title shoot';
const eventProjectDay='2026-12-13';
const eventProjectRecordId='00000000-0000-4000-8000-000000000380';
const eventProjectTimed={id:'synthetic-project-timed',title:eventProjectTitle,location:'Synthetic private venue',
  description:'Synthetic Calendar-only notes',attendees:[{email:'private-synthetic-guest@example.invalid'}],
  start:'2026-12-13T06:30:00.000Z',end:'2026-12-13T07:30:00.000Z',allDay:false,etag:'"synthetic-timed-v1"'};
const eventProjectDuplicate={id:'synthetic-project-duplicate',title:eventProjectTitle,location:'Different synthetic private venue',
  start:'2026-12-17T17:00:00.000Z',end:'2026-12-17T19:00:00.000Z',allDay:false,etag:'"synthetic-duplicate-v1"'};
const eventProjectAllDay={id:'synthetic-project-allday',title:'Synthetic all-day project source',
  start:'2026-12-19',end:'2026-12-20',allDay:true};
let eventProjectChanged=false,eventProjectConnectionChanged=false,holdEventProjectRead=false,releaseEventProjectRead;
let eventProjectFirstSaveLost=false,eventProjectCommand,eventProjectSaved;
const scheduleClock='2026-11-01T00:30:00.000Z',scheduleToday='2026-10-31';
const scheduleRange={expectedVersion:3,from:'2026-10-31T05:00:00.000Z',to:'2026-11-05T06:00:00.000Z'};
const populatedScheduleDays=['2026-10-31','2026-11-01','2026-11-04'];
const scheduleEvents=[
 {id:'ongoing',title:'Ongoing shoot at window start',start:'2026-10-31T03:00:00.000Z',end:'2026-11-01T01:15:00.000Z',allDay:false},
 {id:'timed',title:'Timed Sunday edit',start:'2026-11-01T16:30:00.000Z',end:'2026-11-01T17:00:00.000Z',allDay:false},
 {id:'fifth-day',title:'All-day fifth day shoot',start:'2026-11-04',end:'2026-11-05',allDay:true},
 {id:'last-minute',title:'Fifth day late review',start:'2026-11-05T05:30:00.000Z',end:'2026-11-05T05:55:00.000Z',allDay:false},
 {id:'end-before',title:'Outside at first midnight',start:'2026-10-31T03:00:00.000Z',end:scheduleRange.from,allDay:false},
 {id:'beyond',title:'Outside at next midnight',start:scheduleRange.to,end:'2026-11-05T07:00:00.000Z',allDay:false},
 {id:'beyond-allday',title:'Outside sixth calendar date',start:'2026-11-05',end:'2026-11-06',allDay:true},
];
let scheduleEventsFault=0,scheduleTasksFault=0,scheduleTaskConsentRequired=false,holdScheduleEvents=false,releaseScheduleEvents=null,nativeCalendarOpened=false;
let holdScheduleRecovery=false,releaseScheduleTasks=null;
let priorityFault=0,invoiceReadFault=0,multipleProjectDrafts=false;
const actionSelectors={dashboard:['[data-new-business-work]','[data-business-desk-entry]'],comms:['[data-gm-view="mail"]'],chicagoshots:['[data-open-ws="business-bookings"]'],leads:['[data-crm-add]'],'business-bookings':['[data-new-business-work]'],'business-calendar':['[data-new-business-work]'],'business-projects':['[data-new-business-work]'],'business-deliverables':['[data-new-business-work]'],'business-gear':['[data-new-business-work]'],'business-templates':['[data-business-template]'],'business-assets':['[data-files-upload]','[data-business-route="content"]'],'business-channels':['[data-channel-open="gmail"]','[data-business-route="settings"]'],'business-records':['[data-cr-refresh]'],media:['[data-ml-tab="assets"]','[data-ml-tab="pending"]','[data-ml-tab="library"]','[data-ml-tab="edit"]'],content:['[data-ch-tab="ideas"]','[data-ch-tab="drafts"]','[data-ch-tab="library"]','[data-ch-tab="calendar"]'],money:['[data-accounting-tab="offers"]','[data-accounting-tab="review"]','[data-accounting-tab="overview"]'],'business-social':['[data-ig-inbox]'],analytics:['[data-an-shared-refresh]','[data-metricool-action="check"]'],sites:['[data-ss-panel="store"]','[data-ss-panel="website"]'],phantomai:['[data-phantomai-tab="memory"]','[data-phantomai-tab="automations"]','[data-phantomai-tab="media"]'],automation:['[data-au-tab="configured"]','[data-au-tab="recipes"]','[data-au-tab="logs"]'],phantomhunter:['[data-hunter-retry]'],memory:['[data-memory-cat="preference"]'],settings:['[data-set-tab="chat"]','[data-set-tab="loop"]'],promptlibrary:['[data-pl-add-open]'],intelligence:['[data-ci-retry]'],runtime:['[data-act="refresh-runtime"]'],adminos:['[data-admin-jump="settings"]'],developer:['[data-open-ws="workforce"]'],planner:['[data-pl-refresh]'],vacation:['[data-retry]'],phantomstore:['[data-ps-tab="library"]','[data-ps-tab="submit"]'],bookings:['[data-act="add"]']};
const channelPaths=new Map([['/api/business-workspaces/mailboxes','gmail'],['/api/business-workspaces/youtube','youtube'],['/api/business-workspaces/facebook-pages','facebook'],['/api/business-workspaces/instagram','instagram'],['/phantom-ai/ops/social-analytics/status','generic']]);
function identity(scope){
 const orgRole=scope.orgRole||'owner';
 return{id:'synthetic-'+scope.key,label:'Isolated audit user',orgId:scope.tenant,orgRole,workspaceProfile:'business',businessProfile:scope.profile,isSuperAdmin:scope.operator,canManageAccess:scope.operator,memberships:[{orgId:scope.tenant,orgName:scope.operator?'PhantomForce':'ChicagoShots',role:orgRole}]};
}
function fixtureContent(target,pathname){
 let content=readFileSync(target);
 if(pathname==='/app/js/main.js'&&(directMode||faultMode)){
  let source=content.toString('utf8');
  if(directMode){const pattern=/(activeNav = (?:workspaceHomeId\(\)|"dashboard");)\s*\n\s*(?:if \(activeNav === "dashboard"\) )?renderConsole\(\);/u;assert.ok(pattern.test(source));source=source.replace(pattern,'$1 /* Fixture skips only initial Home paint to test independent direct-route styles. */');}
  if(faultMode){const needle='render: (body) => renderSiteStudio(body, mediaOpts())';assert.ok(source.includes(needle));source=source.replace(needle,'render: async (body) => { const module = await import("/app/js/audit-render-source.js?attempt="+Date.now()); if(body.isConnected)body.innerHTML=module.markup; }');}
  content=source;
 }
 return content;
}
const quoteAuditBuyer='Synthetic Fieldhouse League';
const quoteAuditContact='Synthetic scheduling contact';
const quoteAuditReference='Synthetic reply Q-14';
const quoteAuditScope=['One game-day film','Two short cutdowns'];
const quoteAuditRevision=['One game-day film','Three short cutdowns'];
const quoteAuditTimeline='First review three business days after filming';
const quoteAuditAcceptedOn='2026-12-11';
const quoteAuditAt='2026-12-13T05:30:00.000Z';
const quoteAuditEditor='synthetic-chicagoshots-owner';
let quoteAuditRecord=null,quoteAuditRevisionNumber=0,quoteAuditAcceptanceRequest=null,quoteAuditLoseAcceptance=false;
const quoteInvoiceId='00000000-0000-4000-8000-000000000090';
const quoteInvoiceNumber='INV-QUOTE-90';
const quoteInvoiceProject={id:'00000000-0000-4000-8000-000000000092',title:'Synthetic Fieldhouse Final',
  customer:quoteAuditBuyer,clientContactId:workflowClientId,updatedAt:'2026-12-12T19:00:00.000Z',hasInvoices:false};
const quoteInvoiceProjects=[{...quoteInvoiceProject,id:'00000000-0000-4000-8000-000000000091',
  title:'Synthetic Fieldhouse Semifinal',updatedAt:'2026-12-12T18:30:00.000Z',hasInvoices:true},quoteInvoiceProject];
let quoteInvoice=null,quoteInvoiceRequest=null;
const quoteProjectDraftPath='/api/proposals/project-draft';
const quoteDraftProject=deliveryRecord(quoteInvoiceProject.id,'project',quoteInvoiceProject.title,{
  status:'production',customer:'Older project display name',due:'2026-12-18',
  clientContactId:workflowClientId,updatedAt:quoteInvoiceProject.updatedAt,projectRequestSource:requestLinkSource,
});
const quoteDraftSibling={...quoteDraftProject,id:'00000000-0000-4000-8000-000000000093',
  customer:'Different saved client',clientContactId:'00000000-0000-4000-8000-000000000094',due:'2026-12-15',
  projectRequestSource:undefined};
const quoteDraftUnlinked={...quoteDraftProject,id:'00000000-0000-4000-8000-000000000095',
  title:'Synthetic job with no linked client',customer:'',clientContactId:null,due:'2026-12-17',projectRequestSource:undefined};
const quoteRequestReferenceLines=[
  'Synthetic league schedule, revised after registration',
  'https://schedule.example.test/fieldhouse/'+'first-round-'.repeat(60),
  'http://schedule.example.test/backup',
  '<b data-quote-fixture-reference>Schedule note stays literal.</b>',
];
const quoteOriginalRequest={status:'available',sportsCoverage:'multi-date',
  dateStart:'2027-01-10',dateEnd:'2027-03-14',timeStart:'10:00',location:'Synthetic venue B, Court 4',
  deliverables:['One team recap','Sponsor interviews'],
  reference:quoteRequestReferenceLines.join('\n'),
  brief:'Visitor wants both opening games. <b data-quote-fixture-markup>Keep this inline note literal.</b>'};
let quoteDraftVersionChanged=false,quoteOriginalRequestUnavailable=false,quoteEmailDraftStale=false;
const quoteEmailRecipient='synthetic-quote-buyer@example.test';
const quoteEmailStaleMessage='The quote changed. Refresh and review the current version before preparing its email.';
const quoteDraftSelection={projectId:quoteDraftProject.id,clientContactId:quoteDraftProject.clientContactId,
  projectUpdatedAt:quoteDraftProject.updatedAt};
const quoteDraftSource={...quoteDraftSelection,title:quoteDraftProject.title};

function syntheticQuoteVersion(proposal,versionNumber) {
 const {client,contact,priceMinor,currency,scope,timeline}=proposal;
 const content={client,contact,priceMinor,currency,scope,timeline,
   ...(proposal.projectSource?{projectSource:proposal.projectSource}:{})};
 return {...content,id:'00000000-0000-4000-8000-0000000000'+(80+versionNumber),
   versionNumber,payloadHash:createHash('sha256').update(JSON.stringify(content)).digest('hex'),
   createdAt:quoteAuditAt,createdBy:quoteAuditEditor,pkg:'custom',retainer:'',pain:'',leadId:null,expiresAt:''};
}

const followupMainId='00000000-0000-4000-8000-000000000901';
const followupOlderId='00000000-0000-4000-8000-000000000902';
const followupLegacyId='00000000-0000-4000-8000-000000000903';
const followupReadyId='00000000-0000-4000-8000-000000000904';
const followupSentOn='2026-12-11';
const followupReference='Synthetic sent message Q-901';
const followupRevisedReference='Synthetic sent message Q-901 revision';
let followupRows=[],followupRevision=0,followupLoseAck=false,followupListUnavailable=false;
let studioFollowupItems=[],holdStudioFollowupList=false,releaseStudioFollowupList=null;

function followupQuote(id,client,status) {
 const terms={client,contact:'',priceMinor:125037,currency:'USD',scope:quoteAuditScope,timeline:quoteAuditTimeline};
 const version={...syntheticQuoteVersion(terms,1),id:id+'-v1'};
 return {...terms,id,status,tenantId:workflowTenant,ws:workflowTenant,serverBacked:true,price:terms.priceMinor/100,
   acceptanceReceipt:null,activeVersionId:version.id,versions:[version],pkg:'custom',updated:quoteAuditAt};
}

function followupSentReceipt(quote,version,sentOn,evidenceReference) {
 return {id:quote.id+'-sent-'+version.versionNumber,tenantId:workflowTenant,proposalId:quote.id,versionId:version.id,
   payloadHash:version.payloadHash,sentOn,evidenceReference,recordedAt:quoteAuditAt,recordedBy:quoteAuditEditor};
}

const server=createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost'),json=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
 if(u.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 if((documentInvoiceReview||invoiceOriginalMode||nativeInvoiceImport)&&u.pathname==='/audit/printed-invoice.html'){
   res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
   res.end(printedInvoiceMarkup);
   return;
 }
 if(faultMode&&u.pathname==='/app/js/audit-render-source.js'){if(holdRender){holdRender=false;releaseRender=()=>{res.writeHead(200,{'content-type':'text/javascript'});res.end('export const markup="<section data-audit-recovered><h2>Recovered workspace fixture</h2><p>The actual shell awaited this native module.</p></section>";');};return;}res.writeHead(faultReady?200:404,{'content-type':'text/javascript'});res.end(faultReady?'export const markup="<section data-audit-recovered><h2>Recovered workspace fixture</h2><p>The actual shell awaited this native module.</p></section>";':'/* Deliberately unavailable native module. */');return;}
 if(u.pathname.startsWith('/app/')){const target=path.resolve(sourceRoot,'.'+decodeURIComponent(u.pathname));if(!target.startsWith(path.resolve(sourceRoot,'app')+path.sep))return json(403,{});try{if(!statSync(target).isFile())throw Error();const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2','.glb':'model/gltf-binary','.mp4':'video/mp4'}[path.extname(target)]||'application/octet-stream';res.writeHead(200,{'content-type':mime,'cache-control':'no-store'});res.end(fixtureContent(target,u.pathname));}catch{json(404,{ok:false});}return;}
 const authorization=String(req.headers.authorization||'');
 const scope=auditScopes.find(candidate=>authorization==='Bearer synthetic-'+candidate.key)||scopes[1];
 const tenant=String(req.headers['x-phantomforce-business']||u.searchParams.get('tenant_id')||scope.tenant),entry={path:u.pathname,method:req.method,tenant,at:Date.now(),fixture:'unavailable'};calls.push(entry);
 if(reminderScenarioActive&&req.method==='GET'&&['/api/invoices','/api/finance/ledger'].includes(u.pathname)){
   const strict=u.searchParams.get('verify_payments')==='1';
   const scoped=req.headers['x-phantomforce-business']===tenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(authorization!=='Bearer synthetic-'+scope.key||tenant!==scope.tenant||u.searchParams.get('tenant_id')!==tenant||
      ((strict||u.pathname==='/api/invoices')&&!scoped)||(strict&&(tenant!==workflowTenant||scope.orgRole==='member'))){
     return json(403,{ok:false,error:'synthetic_reminder_read_denied'});
   }
   if(u.pathname==='/api/invoices'){
     const changed=staleReminderInvoice;
     staleReminderInvoice=false;
     const invoices=reminderInvoices.map(row=>changed&&row.id===reminderTarget.id
       ?{...row,updatedAt:'2026-12-02T17:00:00Z'}:row);
     entry.fixture=changed?'chicagoshots-reminder-stale-invoice':'chicagoshots-reminder-invoices';
     const respond=()=>{if(!res.destroyed)json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:changed?2:1,
       invoices:invoices.map(row=>({...row,tenantId:tenant}))});};
     if(holdReminderInvoices){holdReminderInvoices=false;releaseReminderInvoices=respond;return;}
     return respond();
   }
   const respond=()=>{
     if(!res.destroyed)json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,
       version:reminderLedgerVersion,transactions:tenant===workflowTenant?reminderTransactions:[]},
       ...(strict?{payment_evidence_verified:true}:{})});
   };
   if(strict&&holdReminderPayments){
     holdReminderPayments=false;
     releaseReminderPayments=respond;
     entry.fixture='chicagoshots-reminder-held-payments';
     return;
   }
   entry.fixture=strict?'chicagoshots-reminder-verified-payments':'chicagoshots-reminder-ledger';
   return respond();
 }
 if(chicagoInvoiceEmail&&u.pathname==='/api/finance/ledger'&&req.method==='GET'){
   entry.fixture='chicagoshots-invoice-email-ledger';
   return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
 }
 if(chicagoInvoiceEmail&&u.pathname==='/api/invoices'&&req.method==='GET'){
   if(authorization!=='Bearer synthetic-'+scope.key||tenant!==scope.tenant||u.searchParams.get('tenant_id')!==tenant||
      (req.headers['x-phantomforce-session']&&req.headers['x-phantomforce-session']!=='synthetic-'+scope.key)){
     return json(403,{ok:false,error:'synthetic_invoice_email_scope_denied'});
   }
   const changed=staleInvoiceEmailRead;
   staleInvoiceEmailRead=false;
   const target=changed?{...invoiceEmailTarget,clientEmail:'changed-billing@example.invalid',
     updatedAt:'2026-12-02T17:00:00Z'}:invoiceEmailTarget;
   const invoices=tenant===workflowTenant?[invoiceEmailSibling,invoiceEmailMissing,target,invoiceEmailVoided]:
     [{...invoiceEmailTarget,tenantId:tenant,clientEmail:'other-business@example.invalid'}];
   const respond=()=>{if(!res.destroyed)json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:changed?2:1,invoices});};
   if(holdInvoiceEmailRead&&tenant===workflowTenant&&scope.orgRole!=='member'){
     holdInvoiceEmailRead=false;releaseInvoiceEmailRead=respond;
     entry.fixture='chicagoshots-invoice-email-held';
     return;
   }
   entry.fixture=changed?'chicagoshots-invoice-email-changed':'chicagoshots-invoice-email-list';
   return respond();
 }
 if(chicagoProjectQuote&&u.pathname===businessRecordsPath&&req.method==='GET'&&tenant===workflowTenant){
   const scoped=authorization==='Bearer synthetic-'+scope.key&&scope.tenant===workflowTenant&&
     req.headers['x-phantomforce-business']===workflowTenant&&req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(!scoped)return json(403,{ok:false,error:'synthetic_project_scope_denied'});
   entry.fixture=quoteDraftVersionChanged?'chicagoshots-project-quote-stale-records':'chicagoshots-project-quote-records';
   const target=quoteDraftVersionChanged?{...quoteDraftProject,version:2,updatedAt:'2026-12-12T20:00:00.000Z'}:quoteDraftProject;
   return json(200,{ok:true,tenant_id:tenant,canManage:scope.orgRole!=='member',records:[quoteDraftSibling,quoteDraftUnlinked,target]});
 }
 if((chicagoQuoteFollowups||studioQuoteFollowups)&&/^\/api\/proposals(?:\/|$)/u.test(u.pathname)){
   const scoped=authorization==='Bearer synthetic-'+scope.key&&scope.tenant===workflowTenant&&
     tenant===workflowTenant&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(!scoped||scope.orgRole==='member'){
     entry.fixture='chicagoshots-followup-denied';
     return json(403,{ok:false,error:'synthetic_quote_scope_denied'});
   }
   const document=()=>({schemaVersion:2,tenantId:tenant,version:followupRevision,
     proposals:followupRows,audit:[],updatedAt:quoteAuditAt,updatedBy:quoteAuditEditor,checksum:'0'.repeat(64)});
   if(u.pathname==='/api/proposals'&&req.method==='GET'){
     assert.equal(u.searchParams.get('tenant_id'),tenant);
     if(studioQuoteFollowups&&holdStudioFollowupList){
       holdStudioFollowupList=false;
       entry.fixture='chicagoshots-followup-list-held';
       const saved=structuredClone(document());
       releaseStudioFollowupList=()=>{if(!res.destroyed)json(200,{ok:true,tenant_id:tenant,document:saved});};
       return;
     }
     entry.fixture=followupListUnavailable?'chicagoshots-followup-list-unavailable':'chicagoshots-followup-list';
     return followupListUnavailable?json(503,{ok:false,error:'synthetic_followup_source_unavailable'})
       :json(200,{ok:true,tenant_id:tenant,document:document()});
   }
   if(req.method==='POST'){
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try {
         const quote=followupRows.find(item=>item.id===followupMainId);
         const version=quote.versions.at(-1);
         const quotePath='/api/proposals/'+quote.id;
         const body=JSON.parse(raw);
         assert.equal(body.tenant_id,tenant);
         if(u.pathname===quotePath+'/record-sent'){
           assert.deepEqual(body,{tenant_id:tenant,version_id:version.id,payload_hash:version.payloadHash,
             sent_on:followupSentOn,evidence_reference:version.versionNumber===1?followupReference:followupRevisedReference});
           quote.sentReceipts??=[];
           const replay=quote.sentReceipts.find(item=>item.versionId===version.id);
           const receipt=replay??followupSentReceipt(quote,version,body.sent_on,body.evidence_reference);
           if(!replay){
             quote.sentReceipts.push(receipt);
             quote.status='sent';
             followupRevision++;
           }
           if(followupLoseAck){
             followupLoseAck=false;
             entry.fixture='chicagoshots-followup-sent-unconfirmed';
             return json(503,{ok:false,error:'synthetic_send_receipt_ack_lost'});
           }
           entry.fixture=replay?'chicagoshots-followup-sent-replay':'chicagoshots-followup-sent-recorded';
           return json(200,{ok:true,tenant_id:tenant,sent_receipt:receipt,proposal:quote,document:document()});
         }

         assert.equal(u.pathname,quotePath);
         assert.equal(body.expected_version_id,version.id);
         assert.equal(body.expected_payload_hash,version.payloadHash);
         assert.equal(quote.status,'sent');
         const changes=body.patch;
         if(changes.status==='lost'){
           assert.deepEqual(changes,{status:'lost'});
           assert.equal(quote.sentReceipts.length,2);
           quote.status='lost';
           followupRevision++;
           entry.fixture='chicagoshots-followup-closed';
         }else{
           const noop=changes.priceMinor===version.priceMinor;
           assert.deepEqual(changes,{client:version.client,contact:version.contact,currency:version.currency,
             priceMinor:noop?version.priceMinor:129995,scope:version.scope,timeline:version.timeline});
           assert.equal(version.versionNumber,1);
           if(!noop){
             Object.assign(quote,changes,{price:changes.priceMinor/100,status:'draft'});
             const next={...syntheticQuoteVersion(quote,2),id:quote.id+'-v2'};
             quote.versions.push(next);
             quote.activeVersionId=next.id;
             followupRevision++;
           }
           entry.fixture=noop?'chicagoshots-followup-unchanged':'chicagoshots-followup-revised';
         }
         return json(200,{ok:true,tenant_id:tenant,proposal:quote,document:document()});
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'synthetic_followup_invalid'});
       }
     });
     return;
   }
   return json(404,{ok:false,error:'synthetic_followup_route_missing'});
 }
 if((chicagoQuotes||chicagoProjectQuote)&&/^\/api\/proposals(?:\/|$)/u.test(u.pathname)){
   const scoped=authorization==='Bearer synthetic-'+scope.key&&scope.tenant===workflowTenant&&
     tenant===workflowTenant&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(!scoped||scope.orgRole==='member'){
     entry.fixture='chicagoshots-quote-denied';
     return json(403,{ok:false,error:'synthetic_quote_scope_denied'});
   }
   const document=()=>({schemaVersion:1,tenantId:tenant,version:quoteAuditRevisionNumber,
     proposals:quoteAuditRecord?[quoteAuditRecord]:[],audit:[],updatedAt:quoteAuditAt,updatedBy:quoteAuditEditor,checksum:'0'.repeat(64)});
   if(u.pathname==='/api/proposals'&&req.method==='GET'){
     entry.fixture='chicagoshots-quote-list';
     return json(200,{ok:true,tenant_id:tenant,document:document()});
   }
   if(chicagoProjectQuote&&u.pathname===quoteProjectDraftPath&&req.method==='GET'){
     const project=[quoteDraftProject,quoteDraftSibling].find(row=>row.id===u.searchParams.get('project_id'));
     if(u.searchParams.get('tenant_id')!==tenant||!project){
       protocolErrors.push('The quote composer must request the exact saved project and tenant.');
       return json(404,{ok:false,error:'synthetic_quote_project_invalid'});
     }
     const manual=project.id===quoteDraftSibling.id;
     entry.fixture=manual?'chicagoshots-project-quote-manual':quoteOriginalRequestUnavailable
       ?'chicagoshots-project-quote-request-unavailable':'chicagoshots-project-quote-context';
     return json(200,{ok:true,tenant_id:tenant,project:{id:project.id,title:project.title,
       clientContactId:project.clientContactId,updatedAt:project.updatedAt,
       buyer:manual?project.customer:quoteAuditBuyer,contact:manual?'Different contact':quoteAuditContact,
       ...(manual?{}:{originalRequest:quoteOriginalRequestUnavailable?{status:'unavailable'}:quoteOriginalRequest})}});
   }
   if(chicagoProjectQuote&&req.method==='GET'&&/^\/api\/proposals\/[^/]+\/email-draft$/u.test(u.pathname)){
     const version=quoteAuditRecord?.versions.find(candidate=>candidate.id===quoteAuditRecord.activeVersionId);
     if(!version||u.pathname!=='/api/proposals/'+quoteAuditRecord.id+'/email-draft'||
       u.searchParams.size!==3||u.searchParams.get('tenant_id')!==tenant||
       u.searchParams.get('version_id')!==version.id||u.searchParams.get('payload_hash')!==version.payloadHash||
       version.projectSource?.projectId!==quoteDraftProject.id||
       version.projectSource?.clientContactId!==quoteDraftProject.clientContactId){
       protocolErrors.push('Email preparation must request the exact saved job, tenant and quote version.');
       return json(400,{ok:false,error:'synthetic_quote_email_binding_invalid'});
     }
     if(quoteEmailDraftStale){
       entry.fixture='chicagoshots-project-quote-email-stale';
       return json(409,{ok:false,code:'proposal_version_changed',error:quoteEmailStaleMessage});
     }
     entry.fixture='chicagoshots-project-quote-email-draft';
     return json(200,{ok:true,tenant_id:tenant,draft:{proposalId:quoteAuditRecord.id,
       versionId:version.id,payloadHash:version.payloadHash,recipient:quoteEmailRecipient}});
   }
   const invoicePath=quoteAuditRecord&&u.pathname==='/api/proposals/'+quoteAuditRecord.id+'/invoice-draft';
   const invoiceSummary=()=>quoteInvoice&&{id:quoteInvoice.id,number:quoteInvoice.number,
     projectId:quoteInvoice.projectId,status:quoteInvoice.status};
   if(chicagoQuoteInvoicing&&invoicePath&&req.method==='GET'){
     if(u.searchParams.get('tenant_id')!==tenant)return json(403,{ok:false,error:'synthetic_quote_scope_denied'});
     if(!quoteAuditRecord.acceptanceReceipt)return json(409,{ok:false,error:'synthetic_quote_acceptance_required'});
     entry.fixture=quoteInvoice?'chicagoshots-quote-existing-invoice':'chicagoshots-quote-invoice-projects';
     return json(200,{ok:true,tenant_id:tenant,invoice:invoiceSummary(),projects:quoteInvoice?[]:quoteInvoiceProjects});
   }
   if(req.method==='POST'){
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw);
         assert.equal(body.tenant_id,tenant);
         if(u.pathname==='/api/proposals'){
           const input=body.proposal;
           assert.ok(!quoteAuditRecord,'Fixture creates only one quote per owner visit');
           assert.match(input.id,/^[a-f0-9-]{36}$/u);
           const bound=chicagoProjectQuote&&Boolean(input.projectSource);
           assert.deepEqual(input,{id:input.id,client:quoteAuditBuyer,contact:bound?quoteAuditContact:'',
             priceMinor:125037,currency:'CAD',scope:quoteAuditScope,timeline:quoteAuditTimeline,
             pkg:'custom',status:'draft',pain:'',retainer:'',...(bound?{projectSource:quoteDraftSelection}:{})});
           if(bound)assert.deepEqual(body,{tenant_id:tenant,proposal:input},
             'The quote save envelope carries quote terms and job binding only');
           const saved={...input,...(bound?{projectSource:quoteDraftSource}:{})};
           const version=syntheticQuoteVersion(saved,1);
           quoteAuditRecord={...saved,tenantId:tenant,ws:tenant,serverBacked:true,price:input.priceMinor/100,
             leadId:null,expiresAt:'',setupSlotId:'',createdAt:quoteAuditAt,updated:quoteAuditAt,updatedBy:quoteAuditEditor,
             acceptanceReceipt:null,conversion:null,activeVersionId:version.id,versions:[version]};
           quoteAuditRevisionNumber++;
           entry.fixture=bound?'chicagoshots-project-quote-created':'chicagoshots-quote-created';
           return json(200,{ok:true,tenant_id:tenant,proposal:quoteAuditRecord,document:document()});
         }
         assert.ok(quoteAuditRecord,'An exact saved quote is required before an edit or acceptance');
         const version=quoteAuditRecord.versions.at(-1);
         const proposalPath='/api/proposals/'+quoteAuditRecord.id;
         if(chicagoQuoteInvoicing&&invoicePath){
           const receipt=quoteAuditRecord.acceptanceReceipt;
           assert.ok(receipt,'Invoice conversion requires a recorded buyer agreement');
           assert.deepEqual(body,{tenant_id:tenant,version_id:receipt.versionId,payload_hash:receipt.payloadHash,
             acceptance_receipt_id:receipt.id,project_id:quoteInvoiceProject.id,
             project_updated_at:quoteInvoiceProject.updatedAt,client_contact_id:quoteInvoiceProject.clientContactId});
           if(quoteInvoiceRequest){
             assert.deepEqual(body,quoteInvoiceRequest,'Conversion retry preserves the exact accepted quote and project');
             entry.fixture='chicagoshots-quote-invoice-replay';
             return json(200,{ok:true,tenant_id:tenant,invoice:invoiceSummary(),created:false});
           }
           quoteInvoiceRequest=body;
           assert.equal(version.versionNumber,2);
           quoteInvoice={id:quoteInvoiceId,number:quoteInvoiceNumber,projectId:quoteInvoiceProject.id,
             clientContactId:quoteInvoiceProject.clientContactId,tenantId:tenant,status:'draft',clientName:version.client,
             clientCompany:'',clientEmail:'',clientAddress:'',issueDate:'2026-12-12',dueDate:'2026-12-26',currency:version.currency,
             lineItems:[{description:'Accepted quote services',quantity:1,unitPriceMinor:receipt.totalMinor,amountMinor:receipt.totalMinor}],
             subtotalMinor:receipt.totalMinor,taxRatePct:0,taxMinor:0,discountMinor:0,totalMinor:receipt.totalMinor,
             notes:'',source:'manual',updatedAt:quoteAuditAt};
           if(quoteAuditLoseAcceptance){
             entry.fixture='chicagoshots-quote-invoice-unconfirmed';
             return json(503,{ok:false,error:'synthetic_quote_invoice_ack_lost'});
           }
           entry.fixture='chicagoshots-quote-invoice-created';
           return json(200,{ok:true,tenant_id:tenant,invoice:invoiceSummary(),created:true});
         }
         if(u.pathname===proposalPath){
           assert.equal(body.expected_version_id,version.id);
           assert.equal(body.expected_payload_hash,version.payloadHash);
           assert.equal(body.patch.contact,quoteAuditContact);
           assert.equal(body.patch.priceMinor,129995);
           assert.deepEqual(body.patch.scope,quoteAuditRevision);
           const next={...quoteAuditRecord,contact:body.patch.contact,priceMinor:body.patch.priceMinor,
             price:body.patch.priceMinor/100,scope:body.patch.scope};
           const nextVersion=syntheticQuoteVersion(next,2);
           quoteAuditRecord={...next,activeVersionId:nextVersion.id,versions:[version,nextVersion]};
           quoteAuditRevisionNumber++;
           entry.fixture='chicagoshots-quote-edited';
           return json(200,{ok:true,tenant_id:tenant,proposal:quoteAuditRecord,document:document()});
         }
         assert.equal(u.pathname,proposalPath+'/accept');
         assert.deepEqual(body,{tenant_id:tenant,version_id:version.id,payload_hash:version.payloadHash,
           accepted_on:quoteAuditAcceptedOn,evidence_reference:quoteAuditReference});
         assert.equal(version.versionNumber,2);
         if(quoteAuditAcceptanceRequest){
           assert.deepEqual(body,quoteAuditAcceptanceRequest,'Acceptance retries preserve the reviewed evidence and version');
           entry.fixture='chicagoshots-quote-acceptance-replay';
         } else {
           quoteAuditAcceptanceRequest=body;
           quoteAuditRecord={...quoteAuditRecord,status:'won',acceptanceReceipt:{
             id:'00000000-0000-4000-8000-000000000089',tenantId:tenant,proposalId:quoteAuditRecord.id,
             versionId:version.id,versionNumber:version.versionNumber,payloadHash:version.payloadHash,totalMinor:version.priceMinor,
             currency:version.currency,acceptedAt:quoteAuditAt,acceptedBy:quoteAuditEditor,
             acceptedOn:body.accepted_on,evidenceReference:body.evidence_reference,
           }};
           quoteAuditRevisionNumber++;
           if(quoteAuditLoseAcceptance){
             entry.fixture='chicagoshots-quote-acceptance-unconfirmed';
             return json(503,{ok:false,error:'synthetic_quote_acceptance_ack_lost'});
           }
           entry.fixture='chicagoshots-quote-accepted';
         }
         return json(200,{ok:true,tenant_id:tenant,proposal:quoteAuditRecord,
           acceptance_receipt:quoteAuditRecord.acceptanceReceipt,document:document()});
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'synthetic_quote_invalid'});
       }
     });
     return;
   }
   return json(404,{ok:false,error:'synthetic_quote_route_missing'});
 }
 if(chicagoQuoteInvoicing&&req.method==='GET'&&['/api/invoices','/api/finance/ledger'].includes(u.pathname)){
   const needsScopeHeaders=u.pathname==='/api/invoices'||u.searchParams.has('verify_payments')||u.searchParams.has('verify_expenses');
   if(authorization!=='Bearer synthetic-'+scope.key||scope.tenant!==workflowTenant||scope.orgRole==='member'||
     u.searchParams.get('tenant_id')!==workflowTenant||(needsScopeHeaders&&
       (req.headers['x-phantomforce-business']!==workflowTenant||req.headers['x-phantomforce-session']!=='synthetic-'+scope.key)))
     return json(403,{ok:false,error:'synthetic_quote_invoice_scope_denied'});
   if(u.pathname==='/api/finance/ledger'){
     entry.fixture='chicagoshots-quote-empty-payment-ledger';
     return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
   }
   entry.fixture=quoteInvoice?'chicagoshots-quote-invoice-ledger':'chicagoshots-quote-invoice-ledger-empty';
   return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:quoteInvoice?2:1,invoices:quoteInvoice?[quoteInvoice]:[]});
 }
 if(verifiedPaidInvoices&&tenant===workflowTenant&&scope.tenant===workflowTenant){
   const scoped=req.headers['x-phantomforce-business']===tenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   const strict=u.searchParams.get('verify_payments')==='1';
   const ledger=()=>({tenantId:tenant,version:paidMatchLedgerVersion,transactions:paidMatchLedgerRows});
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!scoped||u.searchParams.get('tenant_id')!==tenant)return json(403,{ok:false});
     entry.fixture='paid-match-invoice-list';
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:1,
       invoices:paidMatchFixtureRows.map(row=>receivableInvoice(row,tenant))});
   }
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     entry.fixture=strict?'paid-match-strict-ledger':'paid-match-ordinary-ledger';
     if(u.searchParams.get('tenant_id')!==tenant||(strict&&(!scoped||scope.orgRole==='member')))return json(403,{ok:false});
     const respond=()=>{
       if(res.destroyed)return;
       if(strict&&paidMatchEvidenceMode==='unavailable')return json(503,{ok:false,error:'synthetic_payment_evidence_unavailable'});
       return json(200,{ok:true,tenant_id:tenant,document:ledger(),...(strict?{payment_evidence_verified:true}:{})});
     };
     if(strict&&paidMatchEvidenceMode==='hold'){releasePaidMatchReads.push(respond);return;}
     return respond();
   }
   if(u.pathname===paidMatchPaymentPath&&req.method==='POST'){
     if(!scoped||scope.orgRole==='member')return json(403,{ok:false});
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw);
         const invoice=receivableInvoice(paidMatchFixtureRows.at(-1),tenant);
         assert.equal(body.tenant_id,tenant);
         assert.equal(body.expected_updated_at,invoice.updatedAt);
         assert.match(body.request_id,/^[0-9a-f-]{36}$/u);
         assert.equal(body.amount_minor,2500);
         assert.equal(body.received_on,'2026-12-12');
         assert.equal(invoice.status,'sent');
         assert.equal(paidMatchLedgerVersion,1,'Recording cannot duplicate the same fixture payment');
         const transaction=receivablePayment(paidMatchRecordId,body.amount_minor,tenant);
         transaction.id='paid-match-new-payment';
         transaction.date=body.received_on;
         transaction.invoiceMatch.id='paid-match-new-match';
         transaction.invoiceMatch.matchedAt='2026-12-13T05:29:00.000Z';
         paidMatchLedgerRows.push(transaction);
         paidMatchLedgerVersion++;
         entry.fixture='paid-match-payment-recorded';
         entry.body=body;
         return json(200,{ok:true,tenant_id:tenant,transaction,document:ledger(),replayed:false,
           recorded:{transactionId:transaction.id,invoiceId:invoice.id,matchId:transaction.invoiceMatch.id}});
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'invalid synthetic paid-match recording'});
       }
     });
     return;
   }
 }
 if(invoiceWorkHistoricalActive&&scope.tenant!==workflowTenant&&tenant===scope.tenant&&req.method==='GET'){
   if(u.pathname==='/api/finance/ledger'){
     return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
   }
   if(u.pathname==='/api/invoices'){
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:1,
       invoices:[{...invoiceWorkRecord,tenantId:tenant}]});
   }
 }
 if((invoiceCompletedWork||invoiceWorkHistoricalActive)&&tenant===workflowTenant&&scope.tenant===workflowTenant){
   const scoped=req.headers['x-phantomforce-business']===tenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(u.pathname==='/orgs/'+workflowTenant+'/crm'&&req.method==='GET'){
     if(!scoped||scope.orgRole==='member')return json(403,{ok:false});
     const contacts=invoiceWorkHistoricalActive?(historicalClientSaved?[historicalClientSaved]:[]):
       [{id:workflowClientId,ws:tenant,name:invoiceWorkClientName,
         organization:'Current synthetic CRM company',status:'won',type:'client',crmStage:'Active Client'}];
     entry.fixture=contacts.length?'invoice-completed-work-client-read':'invoice-completed-work-empty-clients';
     return json(200,{ok:true,tenant_id:tenant,contacts});
   }
   if(invoiceWorkHistoricalActive&&u.pathname===invoiceWorkClientPath&&req.method==='POST'){
     if(!scoped||scope.orgRole==='member')return json(403,{ok:false});
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw);
         assert.match(body.requestId,/^[0-9a-f-]{36}$/u);
         assert.deepEqual(body,{requestId:body.requestId,...historicalClientReview});
         entry.body=body;
         if(historicalClientCommand){
           assert.deepEqual(body,historicalClientCommand,'Client retry preserves the original request and reviewed fields');
           entry.fixture='invoice-completed-work-client-replayed';
           return json(200,{ok:true,contact:historicalClientSaved,replayed:true});
         }
         historicalClientCommand=body;
         historicalClientSaved=historicalClientRecord;
         if(historicalClientLoseAck){
           entry.fixture='invoice-completed-work-client-ack-lost';
           releaseHistoricalClientAck=()=>{
             if(!res.destroyed)json(503,{ok:false,error:'Synthetic client acknowledgement was lost.'});
           };
           return;
         }
         entry.fixture='invoice-completed-work-client-saved';
         return json(200,{ok:true,contact:historicalClientSaved,replayed:false});
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'Synthetic job client request rejected.'});
       }
     });
     return;
   }
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     return json(200,{ok:true,tenant_id:tenant,payment_evidence_verified:true,
       document:{tenantId:tenant,version:1,transactions:[]}});
   }
   const invoiceDocument=()=>({tenantId:tenant,version:invoiceWorkRecord?.updatedAt===invoiceWorkOriginal.updatedAt?1:2,
     invoices:invoiceWorkRecord?[invoiceWorkRecord]:[]});
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!scoped)return json(403,{ok:false});
     if(invoiceWorkHistoricalActive&&historicalInvoiceLinkChanged){
       historicalInvoiceLinkChanged=false;
       entry.fixture='invoice-completed-work-moved-link';
       return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:3,
         invoices:[{...invoiceWorkRecord,projectId:'00000000-0000-4000-8000-000000000856',updatedAt:'2026-12-12T16:30:00.000Z'}]});
     }
     entry.fixture='invoice-completed-work-invoice-read';
     return json(200,{ok:true,tenant_id:tenant,...invoiceDocument()});
   }
   if(u.pathname===businessRecordsPath&&req.method==='GET'){
     if(!scoped)return json(403,{ok:false});
     entry.fixture=invoiceWorkSavedProject||!invoiceWorkHistoricalActive?'invoice-completed-work-projects-read':'invoice-completed-work-empty-projects';
     return json(200,{ok:true,tenant_id:tenant,canManage:scope.orgRole!=='member',
       records:invoiceWorkSavedProject?[invoiceWorkSavedProject]:[]});
   }
   if((u.pathname===businessRecordsPath&&req.method==='POST')||
      (u.pathname===invoiceWorkLinkPath&&req.method==='PATCH')){
     if(!scoped||scope.orgRole==='member')return json(403,{ok:false});
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw);
         if(req.method==='POST'){
           assert.equal(body.kind,'project');
           assert.equal(body.status,'complete');
           assert.equal(body.title,invoiceWorkTitle);
           assert.equal(body.completedOn,invoiceWorkDate);
           assert.equal(body.clientContactId,workflowClientId);
           assert.match(body.requestId,/^[0-9a-f-]{36}$/u);
           if(invoiceWorkHistoricalActive){
             assert.equal(historicalClientSaved?.id,body.clientContactId,
               'Saving the job uses the exact independently confirmed CRM client');
             assert.ok(!raw.includes(historicalClientReview.email),'The verified CRM email stays out of the job command');
           }
           assert.ok(!raw.includes(invoiceWorkOriginal.clientEmail)&&!raw.includes(invoiceWorkOriginal.clientAddress),
             'Historical invoice contact data does not enter the project command');
           if(invoiceWorkProjectCommand){
             assert.deepEqual(body,invoiceWorkProjectCommand,'Retry reuses the exact completed-work command');
             entry.fixture='invoice-completed-work-project-replayed';
             return json(200,{ok:true,tenant_id:tenant,record:invoiceWorkSavedProject,created:false,replayed:true});
           }
           invoiceWorkProjectCommand=body;
           invoiceWorkSavedProject=deliveryRecord(invoiceWorkProjectId,'project',body.title,{
             customer:body.customer,notes:body.notes,status:body.status,completedOn:body.completedOn,clientContactId:body.clientContactId,
           });
           if(invoiceWorkStaleAfterJob)invoiceWorkRecord={...invoiceWorkRecord,updatedAt:'2026-12-12T15:30:00.000Z'};
           if(invoiceWorkLoseSaveAck){
             entry.fixture='invoice-completed-work-project-ack-lost';
             return json(503,{ok:false,error:'Synthetic project acknowledgement was lost.'});
           }
           entry.fixture='invoice-completed-work-project-saved';
           return json(201,{ok:true,tenant_id:tenant,record:invoiceWorkSavedProject,created:true,replayed:false});
         }
         assert.ok(invoiceWorkSavedProject,'The explicit link points to an independently saved project');
         assert.equal(invoiceWorkRecord.projectId,undefined,'The original invoice is unlinked before a deliberate write');
         assert.equal(body.expected_updated_at,invoiceWorkRecord.updatedAt);
         assert.equal(body.project_id,invoiceWorkSavedProject.id);
         assert.equal(body.tenant_id,tenant);
         assert.match(body.request_id,/^[0-9a-f-]{36}$/u);
         invoiceWorkRecord={...invoiceWorkRecord,projectId:body.project_id,updatedAt:'2026-12-12T16:00:00.000Z'};
         entry.fixture='invoice-completed-work-link-saved';
         return json(200,{ok:true,tenant_id:tenant,invoice:invoiceWorkRecord,document:invoiceDocument(),replayed:false,
           changed:true,appliedProjectId:body.project_id,appliedUpdatedAt:invoiceWorkRecord.updatedAt});
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'Synthetic completed-work response rejected the request.'});
       }
     });
     return;
   }
 }
 if(nativeInvoiceImport){
   const canManage=scope.orgRole!=='member';
   const scoped=req.headers['x-phantomforce-business']===scope.tenant&&tenant===scope.tenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   const canImport=canManage&&scoped&&tenant===workflowTenant;
   const invoiceDocument=()=>({tenantId:tenant,version:nativeImportRev,
     invoices:tenant!==workflowTenant?[]:canManage?nativeInvoiceRecords:nativeInvoiceRecords.map(({originalAttachment,...row})=>row)});
   if(u.pathname==='/orgs/'+workflowTenant+'/crm'&&req.method==='GET'){
     if(!canImport)return json(403,{ok:false,error:'synthetic_native_import_access_required'});
     return json(200,{ok:true,tenant_id:tenant,contacts:[{id:workflowClientId,ws:tenant,
       name:'Current CRM name',organization:'Current CRM company',email:'client@example.invalid'}]});
   }
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     const verified=u.searchParams.get('verify_payments')==='1';
     return json(200,{ok:true,tenant_id:tenant,...(verified?{payment_evidence_verified:true}:{}),
       document:{tenantId:tenant,version:1,transactions:[]}});
   }
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!scoped)return json(403,{ok:false,error:'synthetic_native_import_access_required'});
     entry.fixture='native-invoice-list-read';
     return json(200,{ok:true,tenant_id:tenant,...invoiceDocument()});
   }
   if(u.pathname===nativeInvoiceImportPath&&req.method==='POST'){
     if(!canImport)return json(403,{ok:false,error:'synthetic_native_import_access_required'});
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw), {invoice,originalAttachment,originalInvoiceNumber,issuedOn}=body;
         const scan=originalAttachment.media_type==='image/png';
         const renamed=originalAttachment.file_name===nativeRenamedInvoice;
         const fields=['idempotencyKey','invoice','originalAttachment','originalInvoiceNumber','tenant_id'];
         if(!scan)fields.push('issuedOn');
         assert.deepEqual(Object.keys(body).sort(),fields.sort());
         assert.equal(issuedOn,scan?undefined:renamed?nativeDuplicateIssueDate:nativeActualIssueDate,
           'The import sends the expressly reviewed actual issue date separately from the document date');
         assert.equal(body.tenant_id,tenant);
         assert.match(body.idempotencyKey,/^[0-9a-f-]{36}$/u);
         assert.equal(invoice.status,'draft');
         assert.equal(invoice.source,'document_analysis');
         assert.equal(invoice.projectId,undefined);
         assert.equal(invoice.clientContactId,scan||renamed?undefined:workflowClientId);
         const selected=scan?nativeScannedInvoice:printedInvoice;
         assert.equal(originalInvoiceNumber,renamed?nativeDuplicateReference:selected.reference,
           'The reviewed original invoice number travels separately from the generated accounting number');
         assert.equal(invoice.originalInvoiceNumber,undefined);
         const bytes=scan?nativeScanBytes:nativePdfBytes;
         const sha256=createHash('sha256').update(bytes).digest('hex');
         assert.equal(originalAttachment.file_name,renamed?nativeRenamedInvoice:selected.name);
         assert.equal(originalAttachment.media_type,scan?'image/png':'application/pdf');
         assert.equal(originalAttachment.content_base64,bytes.toString('base64'),
           'The save must send the originally selected bytes without text conversion');
         assert.equal(invoice.clientName,renamed?'Synthetic edited duplicate client':selected.client);
         assert.equal(invoice.issueDate,selected.issueDate);
         assert.equal(invoice.dueDate,selected.dueDate);
         assert.equal(invoice.currency,selected.currency);
         assert.ok(!invoice.notes.includes(selected.reference),'The structured original number does not need a duplicate note');
         assert.ok(!invoice.notes.includes(originalAttachment.file_name),
           'The protected original filename must not leak into viewer-visible invoice notes');
         const reviewedLines=selected.lineItems.map(({amountMinor,...line},index)=>
           !scan&&!renamed&&index===0?{...line,unitPriceMinor:5425}:line);
         assert.deepEqual(invoice.lineItems,reviewedLines,'Import must save the invoice fields actually reviewed');
         entry.requestId=body.idempotencyKey;
         const finish=(saved,created,duplicateOriginal=false)=>json(200,{ok:true,tenant_id:tenant,invoice:saved,
           created,document:invoiceDocument(),duplicateOriginal,originalSha256:sha256});
         const replay=nativeInvoiceImports.get(body.idempotencyKey);
         if(replay){
           assert.deepEqual(body,replay.body,'An exact retry reuses the complete atomic save intent');
           entry.fixture='native-invoice-import-replayed';
           return finish(replay.invoice,false);
         }
         const duplicate=nativeInvoiceRecords.find(row=>row.originalAttachment?.sha256===sha256);
         if(duplicate){
           assert.equal(renamed,true,'Only the separately renamed copy should match saved bytes');
           entry.fixture='native-invoice-import-duplicate';
           return finish(duplicate,false,true);
         }
         const lineItems=invoice.lineItems.map(line=>({...line,amountMinor:Math.round(line.quantity*line.unitPriceMinor)}));
         const subtotalMinor=lineItems.reduce((sum,line)=>sum+line.amountMinor,0);
         const invoiceRow={...invoice,id:scan?nativeScannedInvoiceId:nativeImportedInvoiceId,
           number:scan?'INV-NATIVE-SCAN-01':'INV-NATIVE-IMPORT-01',tenantId:tenant,originalInvoiceNumber,
           ...(issuedOn?{status:'sent',issuedOn}:{}),
           lineItems,subtotalMinor,taxMinor:0,totalMinor:subtotalMinor,updatedAt:'2026-12-12T15:00:00.000Z',
           originalAttachment:{fileName:originalAttachment.file_name,mediaType:originalAttachment.media_type,
             byteLength:bytes.length,sha256}};
         nativeImportRev++;
         nativeInvoiceRecords.unshift(invoiceRow);
         nativeInvoiceImports.set(body.idempotencyKey,{body,invoice:invoiceRow});
         if(nativeImportLoseAck){
           nativeImportLoseAck=false;
           entry.fixture='native-invoice-import-ack-lost';
           return json(503,{ok:false,error:'synthetic_invoice_import_ack_lost'});
         }
         entry.fixture='native-invoice-import-saved';
         return finish(invoiceRow,true);
       }catch(error){
         protocolErrors.push(error.message);
         return json(400,{ok:false,error:'synthetic_native_invoice_import_invalid'});
       }
     });
     return;
   }
 }
 if(invoiceOriginalMode&&scope.tenant===workflowTenant&&tenant===workflowTenant){
   const canManage=scope.orgRole!=='member';
   const forbidden=()=>json(403,{ok:false,error:'synthetic_invoice_original_role_required'});
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     if(u.searchParams.get('tenant_id')!==tenant)return forbidden();
     entry.fixture='invoice-original-ledger-read';
     return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
   }
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(u.searchParams.get('tenant_id')!==tenant)return forbidden();
     entry.fixture='invoice-original-list-read';
     const invoices=[invoiceOriginalOther,invoiceOriginalRecord];
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:invoiceOriginalVersion,
       invoices:canManage?invoices:invoices.map(({originalAttachment,...row})=>row)});
   }
   if(/^\/api\/invoices\/[^/]+\/original$/u.test(u.pathname)){
     if(!canManage)return forbidden();
     if(u.pathname!==invoiceOriginalPath){
       protocolErrors.push('Original request targeted a competing invoice');
       return json(404,{ok:false,error:'synthetic_invoice_not_found'});
     }
     if(req.method==='GET'){
       if(u.searchParams.get('tenant_id')!==tenant)return forbidden();
       const metadata=invoiceOriginalRecord.originalAttachment;
       if(!metadata)return json(404,{ok:false,error:'synthetic_original_not_found'});
       const original=invoiceOriginalPayloads.find(file=>file.metadata.sha256===metadata.sha256);
       entry.fixture='invoice-original-download';
       res.writeHead(200,{'content-type':metadata.mediaType,'cache-control':'private, no-store',
         'content-disposition':'attachment; filename="'+metadata.fileName+'"','x-content-type-options':'nosniff'});
       return res.end(original.bytes);
     }
     if(req.method==='PUT'){
       if(req.headers['x-phantomforce-business']!==tenant||
          req.headers['x-phantomforce-session']!=='synthetic-'+scope.key){
         protocolErrors.push('Original attachment write lost its active business or session scope');
         return forbidden();
       }
       let raw='';
       req.on('data',chunk=>{raw+=chunk;});
       req.on('end',()=>{
         try{
           const body=JSON.parse(raw);
           assert.deepEqual(Object.keys(body).sort(),['attachment','expected_updated_at','tenant_id']);
           assert.equal(body.tenant_id,tenant);
           assert.equal(typeof body.expected_updated_at,'string');
           const desired=body.attachment===null?null:invoiceOriginalPayloads.find(file=>file.metadata.fileName===body.attachment?.file_name);
           assert.notEqual(desired,undefined,'Only an explicitly selected fixture file may be written');
           if(desired){
             assert.deepEqual(body.attachment,{file_name:desired.metadata.fileName,media_type:'application/pdf',
               content_base64:desired.bytes.toString('base64')},'The native form must send exact original bytes');
           }
           const current=invoiceOriginalRecord.originalAttachment;
           const metadata=desired?.metadata;
           const changed=current?.fileName!==metadata?.fileName||current?.sha256!==metadata?.sha256;
           if(invoiceOriginalConflict){
             invoiceOriginalConflict=false;
             invoiceOriginalVersion++;
             invoiceOriginalRecord={...invoiceOriginalRecord,updatedAt:new Date(Date.UTC(2026,11,13,8,0,invoiceOriginalVersion)).toISOString()};
           }
           if(changed&&body.expected_updated_at!==invoiceOriginalRecord.updatedAt){
             entry.fixture='invoice-original-stale';
             return json(409,{ok:false,code:'INVOICE_ORIGINAL_STALE',error:'The saved invoice changed.'});
           }
           if(changed){
             invoiceOriginalVersion++;
             invoiceOriginalRecord={...invoiceOriginalRecord,updatedAt:new Date(Date.UTC(2026,11,13,8,0,invoiceOriginalVersion)).toISOString()};
             if(metadata)invoiceOriginalRecord.originalAttachment=metadata;
             else delete invoiceOriginalRecord.originalAttachment;
           }
           entry.expectedUpdatedAt=body.expected_updated_at;
           if(invoiceOriginalLostAck){
             invoiceOriginalLostAck=false;
             entry.fixture='invoice-original-ack-lost';
             return json(503,{ok:false,error:'The document service did not confirm the save.'});
           }
           entry.fixture=changed?'invoice-original-changed':'invoice-original-replayed';
           json(200,{ok:true,invoice:invoiceOriginalRecord,changed,version:invoiceOriginalVersion});
         }catch(error){
           protocolErrors.push(error.message);
           json(400,{ok:false,error:'synthetic_original_fixture_error'});
         }
       });
       return;
     }
   }
 }
 if(documentInvoiceReview&&scope.tenant===workflowTenant&&tenant===workflowTenant){
   const scoped=req.headers['x-phantomforce-business']===tenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   const canManage=scope.orgRole!=='member';
   const forbidden=()=>json(403,{ok:false,error:'synthetic_invoice_review_role_required'});
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     if(!canManage||u.searchParams.get('tenant_id')!==tenant)return forbidden();
     return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
   }
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!canManage||!scoped||u.searchParams.get('tenant_id')!==tenant)return forbidden();
     entry.fixture='document-review-invoices-read';
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:savedDocumentInvoice?2:1,
       invoices:savedDocumentInvoice?[savedDocumentInvoice]:[]});
   }
   if(u.pathname==='/api/invoices'&&req.method==='POST'){
     if(!canManage||!scoped)return forbidden();
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw),invoice=body.invoice;
         assert.equal(body.tenant_id,tenant);
         assert.match(body.idempotencyKey,/^[0-9a-f-]{36}$/u);
         assert.equal(savedDocumentInvoice,null,'Only one explicit document draft is saved');
         assert.equal(invoice.status,'draft');
         assert.equal(invoice.source,'document_analysis');
         assert.equal(invoice.clientName,expectedDocumentInvoice.client);
         assert.equal(invoice.issueDate,expectedDocumentInvoice.issueDate);
         assert.equal(invoice.dueDate,expectedDocumentInvoice.dueDate);
         assert.equal(invoice.currency,expectedDocumentInvoice.currency);
         assert.equal(invoice.purchaseOrderNumber,expectedDocumentInvoice.purchaseOrderNumber);
         assert.ok(invoice.notes.includes(expectedDocumentInvoice.name));
         assert.ok(invoice.notes.includes(expectedDocumentInvoice.reference));
         assert.equal(invoice.clientContactId,undefined);
         assert.equal(invoice.projectId,undefined);
         assert.deepEqual(invoice.lineItems,expectedDocumentInvoice.lineItems.map(({amountMinor,...line})=>line));
         const lineItems=invoice.lineItems.map(line=>({...line,amountMinor:Math.round(line.quantity*line.unitPriceMinor)}));
         const subtotalMinor=lineItems.reduce((sum,line)=>sum+line.amountMinor,0);
         const taxMinor=Math.round(subtotalMinor*invoice.taxRatePct/100);
         const totalMinor=subtotalMinor+taxMinor-invoice.discountMinor;
         assert.equal(totalMinor,15000);
         savedDocumentInvoice={...invoice,id:documentInvoiceSavedId,number:'INV-NATIVE-DOC-01',tenantId:tenant,
           lineItems,subtotalMinor,taxMinor,totalMinor,updatedAt:'2026-12-12T15:00:00.000Z'};
         entry.fixture='document-review-explicit-invoice-saved';
         json(200,{ok:true,tenant_id:tenant,invoice:savedDocumentInvoice,created:true,
           document:{tenantId:tenant,version:2,invoices:[savedDocumentInvoice]}});
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_document_invoice_invalid'});
       }
     });
     return;
   }
 }
 if(unbilledWorkQueue&&scope.tenant===workflowTenant&&tenant===workflowTenant){
   const scoped=req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   const canManage=scope.orgRole!=='member';
   const unavailable=()=>json(503,{ok:false,error:'synthetic_unbilled_source_unavailable'});
   const forbidden=()=>json(403,{ok:false,error:'synthetic_unbilled_scope_required'});
   if(u.pathname===studioPrioritiesPath&&req.method==='GET'){
     if(!scoped)return forbidden();
     entry.fixture='unbilled-priorities-read';
     const all=remainingUnbilled(),empty={count:0,items:[]};
     const preview=all.slice(0,3).map(({id,title,completedOn,customer})=>({id,title,completedOn,clientLabel:customer}));
     return json(200,{ok:true,tenant_id:tenant,today:'2026-12-12',through:'2026-12-19',canManageBilling:canManage,
       dueProjects:empty,dueDeliveries:empty,unbilledWork:canManage?{count:all.length,items:preview}:null,
       invoiceDrafts:canManage?empty:null,overdueInvoices:canManage?empty:null});
   }
   if(u.pathname===unbilledQueuePath&&req.method==='GET'){
     if(!canManage||!scoped)return forbidden();
     entry.fixture='unbilled-queue-read';
     entry.queueState=unbilledQueueState;
     if(unbilledQueueState==='unavailable')return unavailable();
     const projects=remainingUnbilled().map(({id,version})=>({id,version}));
     if(unbilledQueueState==='stale')projects[3].version++;
     const listed=unbilledQueueState==='empty'?[]:projects;
     return json(200,{ok:true,tenant_id:tenant,projects:listed});
   }
   if(u.pathname===businessRecordsPath&&req.method==='GET'){
     if(!scoped)return forbidden();
     entry.fixture='unbilled-work-records-read';
     return json(200,{ok:true,tenant_id:tenant,canManage,records:[recentlyBilledWork,...unbilledJobs]});
   }
   if(u.pathname==='/phantom-ai/ops/chicagoshots/studio'&&req.method==='GET'){
     return json(200,{ok:true,tenant_id:tenant,crm:{summary:{contacts_total:1}},
       inquiries:{new:0,total:0,recent:[]},approvals:{pending_total:0}});
   }
   if(u.pathname.startsWith('/api/business-workspaces/chicagoshots/projects/')&&u.pathname.endsWith('/finances')&&req.method==='GET'){
     if(!canManage||!scoped)return forbidden();
     const id=u.pathname.split('/').at(-2);
     return json(200,{ok:true,tenant_id:tenant,project_id:id,today:'2026-12-12',
       currency_totals:[],invoices:{count:0,items:[]},expenses:{count:0,items:[]}});
   }
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     if(!canManage||u.searchParams.get('tenant_id')!==tenant)return forbidden();
     return json(200,{ok:true,tenant_id:tenant,document:{tenantId:tenant,version:1,transactions:[]}});
   }
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!canManage||!scoped||u.searchParams.get('tenant_id')!==tenant)return forbidden();
     entry.fixture='unbilled-invoices-read';
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:unbilledDraft?2:1,invoices:unbilledDraft?[unbilledDraft]:[]});
   }
   if(u.pathname==='/api/invoices'&&req.method==='POST'){
     if(!canManage||!scoped)return forbidden();
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw),draft=body.invoice;
         assert.equal(body.tenant_id,tenant);
         assert.match(body.idempotencyKey,/^[0-9a-f-]{36}$/u);
         assert.equal(unbilledDraft,null,'A single explicit save reaches the fixture');
         assert.equal(draft.projectId,unbilledTarget.id);
         assert.equal(draft.clientContactId,workflowClientId);
         assert.equal(draft.status,'draft');
         assert.equal(draft.lineItems[0].description,'Synthetic unbilled work invoice');
         assert.equal(draft.lineItems[0].unitPriceMinor,12500);
         const lineItems=draft.lineItems.map(line=>({...line,amountMinor:line.unitPriceMinor*line.quantity}));
         const subtotalMinor=lineItems.reduce((sum,line)=>sum+line.amountMinor,0);
         const taxMinor=Math.round(subtotalMinor*draft.taxRatePct/100);
         unbilledDraft={...draft,id:unbilledDraftId,number:'INV-UNBILLED',tenantId:tenant,lineItems,
           subtotalMinor,taxMinor,totalMinor:subtotalMinor+taxMinor-draft.discountMinor,
           source:'manual',updatedAt:'2026-12-12T14:00:00.000Z'};
         entry.fixture='unbilled-explicit-draft-saved';
         json(200,{ok:true,tenant_id:tenant,invoice:unbilledDraft,created:true,
           document:{tenantId:tenant,version:2,invoices:[unbilledDraft]}});
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_unbilled_invoice_fixture_error'});
       }
     });
     return;
   }
 }
 if(projectAccountingRoundTrip&&scope===scopes[0]&&tenant===workflowTenant){
   const scoped=req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   const jobPrefix='/api/business-workspaces/chicagoshots/projects/';
   if(u.pathname===businessRecordsPath&&req.method==='GET'){
     if(!scoped)return json(403,{ok:false});
     entry.fixture='project-accounting-records-read';
     return json(200,{ok:true,tenant_id:tenant,canManage:true,records:[
       projectAccountingOther,...(projectAccountingProjectMissing?[]:[projectAccountingProject]),
     ]});
   }
   if(u.pathname.startsWith(jobPrefix)&&u.pathname.endsWith('/finances')&&req.method==='GET'){
     if(!scoped)return json(403,{ok:false});
     const id=u.pathname.slice(jobPrefix.length,-'/finances'.length);
     entry.fixture='project-accounting-finances-read';
     if(![projectAccountingProject.id,projectAccountingOther.id].includes(id))return json(404,{ok:false});
     const expenses=id===projectAccountingProject.id&&projectAccountingExpense
       ?[{...projectAccountingExpenseDetails,receipt:projectAccountingReceipt}]:[];
     const invoices=id===(projectAccountingInvoiceMoved?projectAccountingOther.id:projectAccountingProject.id)
       ?[{id:jobFinanceInvoiceId,number:'INV-JOB-105',status:'sent',
         issueDate:jobFinanceIssueDate,issuedOn:jobFinanceIssueDate,dueDate:jobFinanceDueDate,
         currency:'USD',totalMinor:9700,matchedMinor:0,balanceMinor:9700}]:[];
     return json(200,{ok:true,tenant_id:tenant,project_id:id,today:'2026-12-12',
       invoices:{count:invoices.length,items:invoices},expenses:{count:expenses.length,items:expenses},
       currency_totals:[{currency:'USD',invoiced_minor:invoices.length?9700:0,received_minor:0,
         outstanding_minor:invoices.length?9700:0,expenses_minor:expenses.length?projectAccountingExpenseDetails.amountMinor:0}]});
   }
   if(u.pathname==='/api/invoices'&&req.method==='GET'){
     if(!scoped||u.searchParams.get('tenant_id')!==tenant)return json(403,{ok:false});
     if(projectAccountingInvoiceUnavailable){
       projectAccountingInvoiceUnavailable=false;
       entry.fixture='project-accounting-invoices-unavailable';
       return json(503,{ok:false});
     }
     entry.fixture='project-accounting-invoices-read';
     const invoice=operatingInvoiceDocument(tenant).invoices.find(row=>row.id===jobFinanceInvoiceId);
     return json(200,{ok:true,tenant_id:tenant,tenantId:tenant,version:projectAccountingInvoiceMoved?2:1,
       invoices:[projectAccountingInvoiceMoved?{...invoice,projectId:projectAccountingOther.id,
         updatedAt:'2026-12-12T20:00:00Z'}:invoice]});
   }
   if(u.pathname==='/api/finance/ledger'&&req.method==='GET'){
     if(u.searchParams.get('tenant_id')!==tenant)return json(403,{ok:false});
     return json(200,{ok:true,tenant_id:tenant,document:projectAccountingLedger()});
   }
   if(u.pathname===projectExpensePath&&req.method==='POST'){
     if(!scoped)return json(403,{ok:false});
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const {request_id,...body}=JSON.parse(raw);
         const {date,description,amountMinor,currency,category}=projectAccountingExpenseDetails;
         assert.match(request_id,/^[0-9a-f-]{36}$/u);
         assert.deepEqual(body,{tenant_id:tenant,project_id:projectAccountingProject.id,description,
           spent_on:date,amount_minor:amountMinor,currency,category,
           receipt_reference:projectAccountingReceipt.reference});
         assert.equal(projectAccountingExpense,null,'Only one expense is saved');
         assert.equal(projectAccountingProjectMissing,false,'The saved project still exists');
         projectAccountingExpense={
           ...projectAccountingExpenseDetails,tenantId:tenant,amountMinor:-amountMinor,source:'manual',
           voidedAt:null,testMode:false,reconciliationStatus:'unreconciled',account:'Manual ledger',
           receipt:projectAccountingReceipt,projectId:body.project_id,projectTitle:projectAccountingProject.title,
           clientContactId:projectAccountingProject.clientContactId,
         };
         entry.fixture='project-accounting-expense-saved';
         json(200,{ok:true,tenant_id:tenant,transaction_id:projectAccountingExpense.id,
           replayed:false,document:projectAccountingLedger()});
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_invalid_project_expense'});
       }
     });
     return;
   }
 }
 if(calendarProjectDraft && scope===scopes[0] && tenant===workflowTenant &&
    (u.pathname===businessRecordsPath || u.pathname.startsWith(calendarPath))){
   const scoped=req.headers['x-phantomforce-business']===workflowTenant &&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(req.method==='GET' && u.pathname===businessRecordsPath){
     entry.fixture='synthetic-calendar-project-records-read';
     entry.scopedProjectRead=scoped;
     return json(200,{ok:true,tenant_id:tenant,canManage:true,records:eventProjectSaved?[eventProjectSaved]:[]});
   }
   const status=calendarFixture();
   const calendar={...status.calendars[0],timezone:'America/Los_Angeles'};
   status.calendars=[calendar];
   if(req.method==='GET' && u.pathname===calendarPath) return json(200,status);
   if(req.method==='GET' && u.pathname===calendarPath+'/due-tasks'){
     return json(200,{ok:true,tenant_id:tenant,canManage:true,state:'ready',today:eventProjectDay,through:'2026-12-18',
       observedAt:handoffClock,truncated:false,tasks:[]});
   }
   if(req.method==='GET' && u.pathname===calendarPath+'/due-tasks/notifications'){
     return json(200,{ok:true,tenant_id:tenant,canManage:true,available:false,deviceFingerprints:[]});
   }
   if(req.method==='POST' && [calendarPath+'/events',businessRecordsPath].includes(u.pathname)){
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         assert.equal(scoped,true);
         const body=JSON.parse(raw);
         if(u.pathname===calendarPath+'/events'){
           assert.deepEqual(Object.keys(body).sort(),['expectedVersion','from','to']);
           assert.equal(body.expectedVersion,status.version);
           entry.fixture='synthetic-calendar-project-events-read';
           entry.scopedCalendarRead=true;
           const events=[
             eventProjectChanged ? {...eventProjectTimed,title:'Renamed elsewhere',etag:'"synthetic-timed-v2"'}:eventProjectTimed,
             eventProjectDuplicate,eventProjectAllDay,
           ];
           const selectedCalendar=eventProjectConnectionChanged ? {...calendar,id:'synthetic-replacement-calendar'} : calendar;
           const finish=()=>{if(!res.destroyed)json(200,{...status,calendars:[selectedCalendar],settings:{calendarId:selectedCalendar.id},eventFeed:{
             calendarId:selectedCalendar.id,calendarName:selectedCalendar.name,timezone:selectedCalendar.timezone,from:body.from,to:body.to,
             observedAt:handoffClock,events,truncated:false,limit:500,
           }});};
           if(holdEventProjectRead){holdEventProjectRead=false;releaseEventProjectRead=finish;return;}
           return finish();
         }
         assert.equal(body.kind,'project');
         assert.equal(body.status,'draft');
         assert.equal(body.title,eventProjectTitle);
         assert.equal(body.due,eventProjectDay);
         assert.equal(body.customer,'Synthetic client');
         assert.equal(body.clientContactId,workflowClientId);
         assert.equal(body.notes,'');
         assert.match(body.requestId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
         assert.ok(!raw.includes(eventProjectTimed.location)&&!raw.includes(eventProjectTimed.id)&&!raw.includes('synthetic-timed-v1')&&
           !raw.includes(eventProjectTimed.description)&&!raw.includes(eventProjectTimed.attendees[0].email),
           'Provider location and identifiers do not enter the project write');
         if(eventProjectCommand) assert.deepEqual(body,eventProjectCommand,'Retry must send the exact original command');
         else eventProjectCommand=body;
         if(!eventProjectSaved){
           eventProjectSaved=deliveryRecord(eventProjectRecordId,'project',body.title,{
             due:body.due,customer:body.customer,clientContactId:body.clientContactId,metadata:body.metadata,
           });
           if(eventProjectFirstSaveLost){
             entry.fixture='synthetic-calendar-project-saved-unconfirmed';
             return json(503,{ok:false,error:'Synthetic acknowledgement was lost.'});
           }
           entry.fixture='synthetic-calendar-project-created';
           return json(201,{ok:true,tenant_id:tenant,record:eventProjectSaved,created:true,replayed:false});
         }
         entry.fixture='synthetic-calendar-project-replayed';
         return json(200,{ok:true,tenant_id:tenant,record:eventProjectSaved,created:false,replayed:true});
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_invalid_calendar_project_draft'});
       }
     });
     return;
   }
   return json(503,{ok:false,error:'synthetic_unexpected_calendar_project_draft'});
 }
 if(projectCalendarHandoff && scope===scopes[0] && tenant===workflowTenant &&
    (u.pathname===businessRecordsPath || u.pathname.startsWith(calendarPath))){
   const scoped=req.headers['x-phantomforce-business']===workflowTenant &&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(req.method==='GET' && u.pathname===businessRecordsPath){
     entry.fixture='synthetic-handoff-projects';
     entry.scopedProjectRead=scoped;
     const records=handoffProjectChanged?handoffProjects.map(item=>item.id===handoffProject.id
       ? {...item,version:item.version+1,title:'Project renamed in another tab'} : item):handoffProjects;
     const finish=()=>{if(!res.destroyed)json(200,{ok:true,tenant_id:tenant,canManage:true,records});};
     if(holdHandoffProjectRead){holdHandoffProjectRead=false;releaseHandoffProjectRead=finish;return;}
     return finish();
   }
   if(req.method==='GET' && u.pathname===calendarPath) return json(200,calendarFixture(handoffCalendarState));
   if(req.method==='GET' && u.pathname===calendarPath+'/due-tasks'){
     return json(200,{ok:true,tenant_id:tenant,canManage:true,state:'ready',today:handoffProjectDay,through:'2026-12-18',
       observedAt:handoffClock,truncated:false,tasks:[]});
   }
   if(req.method==='GET' && u.pathname===calendarPath+'/due-tasks/notifications'){
     return json(200,{ok:true,tenant_id:tenant,canManage:true,available:false,deviceFingerprints:[]});
   }
   if(req.method==='POST' && [calendarPath+'/events',calendarPath+'/events/create',calendarPath+'/settings'].includes(u.pathname)){
     let raw='';
     req.on('data',chunk=>{raw+=chunk;});
     req.on('end',()=>{
       try{
         const body=JSON.parse(raw),status=calendarFixture(handoffCalendarState);
         assert.equal(scoped,true);
         assert.equal(body.expectedVersion,status.version);
         if(u.pathname===calendarPath+'/settings'){
           assert.equal(handoffCalendarState,'connected');
           assert.equal(body.calendarId,status.calendars[0].id);
           handoffCalendarState='ready';
           entry.fixture='synthetic-handoff-select-calendar';
           return json(200,calendarFixture(handoffCalendarState));
         }
         assert.equal(handoffCalendarState,'ready');
         if(u.pathname===calendarPath+'/events/create'){
           assert.deepEqual(Object.keys(body).sort(),['event','expectedVersion','requestId']);
           assert.match(body.requestId,/^[0-9a-f-]{36}$/u);
           assert.deepEqual(body.event,{title:handoffProjectTitle,location:'',start:handoffProjectDay+'T10:15:00-06:00',
             end:handoffProjectDay+'T11:45:00-06:00',allDay:false});
           assert.equal(handoffEvent,undefined,'Only one synthetic event per viewport');
           handoffEvent={...body.event,id:'synthetic-created-'+body.requestId,etag:'"synthetic-creation-v1"'};
           entry.fixture='synthetic-handoff-calendar-create';
           return json(200,{...status,event:handoffEvent});
         }
         assert.deepEqual(Object.keys(body).sort(),['expectedVersion','from','to']);
         const calendar=status.calendars[0];
         entry.fixture='synthetic-handoff-calendar-read';
         return json(200,{...status,eventFeed:{calendarId:calendar.id,calendarName:calendar.name,timezone:calendar.timezone,
           from:body.from,to:body.to,observedAt:handoffClock,
           events:handoffEvent&&handoffEvent.start>=body.from&&handoffEvent.start<body.to?[handoffEvent]:[],
           truncated:false,limit:500}});
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_invalid_project_calendar_handoff'});
       }
     });
     return;
   }
   return json(503,{ok:false,error:'synthetic_unexpected_project_calendar_handoff'});
 }
 if(studioSchedule&&u.pathname.startsWith(calendarPath)&&tenant==='client-chicagoshots'&&scope===scopes[0]){
   const rotated=String(req.headers.authorization||'').endsWith('-rotated');
   entry.scopedManagerRead=req.headers['x-phantomforce-business']===tenant&&
     req.headers['x-phantomforce-session']===(rotated?'synthetic-rotated-session':'synthetic-chicagoshots-owner');
   if(req.method==='GET'&&u.pathname===calendarPath)return json(200,calendarFixture());
   if(req.method==='GET'&&u.pathname===calendarPath+'/due-tasks'){
     entry.refresh=u.searchParams.get('refresh');
     if(scheduleTasksFault)return json(scheduleTasksFault,{ok:false,error:'synthetic_private_tasks_diagnostic'});
     if(scheduleTaskConsentRequired)return json(200,{ok:true,tenant_id:tenant,canManage:true,state:'tasks_permission_required',
       today:scheduleToday,through:'2026-11-05',observedAt:null,truncated:false,tasks:[]});
     const taskFeed={ok:true,tenant_id:tenant,canManage:true,state:'ready',today:scheduleToday,through:'2026-11-05',
       observedAt:scheduleClock,truncated:false,tasks:rotated?[]:[
         {id:'today',title:scheduleEventsFault?'Task survives event outage':'Task due today',dueDate:scheduleToday,daysLeft:0,shortForm:null,longForm:null},
         {id:'fifth',title:'Task due on fifth day',dueDate:'2026-11-04',daysLeft:4,shortForm:null,longForm:null},
         {id:'sixth',title:'Task beyond five dates',dueDate:'2026-11-05',daysLeft:5,shortForm:null,longForm:null},
       ]};
     if(holdScheduleRecovery){releaseScheduleTasks=()=>{if(!res.destroyed)json(200,taskFeed);};return;}
     return json(200,taskFeed);
   }
   if(req.method==='POST'&&u.pathname===calendarPath+'/events'){
     let body='';
     req.on('data',chunk=>{body+=chunk;});
     req.on('end',()=>{
       try{
         const range=JSON.parse(body);
         entry.range=range;
         assert.deepEqual(Object.keys(range).sort(),['expectedVersion','from','to']);
         assert.equal(range.expectedVersion,scheduleRange.expectedVersion);
         if(!nativeCalendarOpened)assert.deepEqual(range,scheduleRange);
         entry.fixture='synthetic-calendar-read';
         if(scheduleEventsFault)return json(scheduleEventsFault,{ok:false,error:'synthetic_private_events_diagnostic'});
         const status=calendarFixture(),calendar=status.calendars[0],held=holdScheduleEvents;
         const events=held?[{...scheduleEvents[0],title:'Late private schedule response'}]:rotated?[]:scheduleEvents;
         const feed={calendarId:calendar.id,calendarName:calendar.name,timezone:calendar.timezone,from:range.from,to:range.to,
           observedAt:scheduleClock,events,truncated:false,limit:500};
         const finish=()=>{if(!res.destroyed)json(200,{...status,eventFeed:feed});};
         if(held||holdScheduleRecovery){holdScheduleEvents=false;releaseScheduleEvents=finish;return;}
         finish();
       }catch(error){
         protocolErrors.push(error.message);
         json(400,{ok:false,error:'synthetic_invalid_calendar_read'});
       }
     });
     return;
   }
 }
 if(operatingOverview&&scope===scopes[0]&&tenant===workflowTenant
    &&req.method==='POST'&&u.pathname==='/api/business-workspaces/projects/start'){
   let raw='';
   req.on('data',chunk=>{raw+=chunk;});
   req.on('end',()=>{
     try{
       const body=JSON.parse(raw);
       assert.equal(req.headers['x-phantomforce-business'],workflowTenant);
       assert.equal(body.tenant_id,workflowTenant);
       assert.equal(body.client_contact_id,workflowClientId);
       assert.equal(body.title,workflowProjectName);
       assert.equal(body.due_on,workflowProjectDue);
       assert.equal(body.notes,'Synthetic delivery brief.');
       assert.match(body.request_id,/^[0-9a-f-]{36}$/u);
       assert.equal(workflowProject,null);
       const instant='2026-12-12T18:00:00.000Z';
       workflowProject={id:workflowProjectId,kind:'project',status:'briefing',version:1,clientContactId:workflowClientId,
         title:body.title,due:body.due_on,notes:body.notes,customer:'Synthetic client company',
         tenantId:tenant,businessId:tenant,ws:tenant,metadata:{},createdAt:instant,updatedAt:instant,updatedBy:'audit'};
       entry.fixture='synthetic-project-start';
       json(200,{ok:true,tenant_id:tenant,record:workflowProject,created:true});
     }catch(error){
       protocolErrors.push(error.message);
       json(400,{ok:false,error:'synthetic_project_start_invalid'});
     }
   });
   return;
 }
 const isDeliveryCreate=req.method==='POST'&&u.pathname===businessRecordsPath;
 const isDeliveryUpdate=req.method==='PATCH'&&u.pathname===businessRecordsPath+'/'+newDeliveryId;
 if(jobDeliveryMode&&(isDeliveryCreate||isDeliveryUpdate)){
   let raw='';
   req.on('data',chunk=>{raw+=chunk;});
   req.on('end',()=>{
     try{
       assert.equal(scope,scopes[0]);
       assert.equal(req.headers['x-phantomforce-business'],workflowTenant);
       assert.equal(req.headers['x-phantomforce-session'],'synthetic-chicagoshots-owner');
       const body=JSON.parse(raw);
       entry.body=body;
       assert.equal(body.tenant_id??tenant,workflowTenant);
       if(isDeliveryCreate&&body.projectId===completedDeliveryJobId){
         assert.equal(savedPastDelivery,null,'The past delivery must be created exactly once');
         assert.equal(body.kind,'delivery');
         assert.equal(body.title,pastDeliveryTitle);
         assert.equal(body.status,'complete');
         assert.equal(body.due,'','The historical delivery has no invented target date');
         assert.equal(body.deliveredOn,pastDeliveryDate);
         assert.match(body.requestId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
         savedPastDelivery=deliveryRecord(pastDeliveryId,'delivery',body.title,{
           projectId:body.projectId,status:body.status,deliveredOn:body.deliveredOn,
         });
         entry.fixture='synthetic-past-delivery-recorded';
         return json(200,{ok:true,tenant_id:tenant,record:savedPastDelivery});
       }
       assert.equal(body.title,deliveryTitle);
       assert.equal(body.due,deliveryDue);
       if(isDeliveryCreate){
         assert.equal(body.kind,'delivery');
         assert.equal(body.status,'draft');
         assert.equal(body.projectId,deliveryJobId);
         assert.match(body.requestId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
         assert.ok(!body.deliveredOn,'A target date does not prove delivery');
         if(!savedJobDelivery){
           originalDeliveryRequest=body;
           savedJobDelivery=deliveryRecord(newDeliveryId,'delivery',deliveryTitle,{
             projectId:deliveryJobId,due:body.due,notes:body.notes,metadata:body.metadata,
           });
           entry.fixture='synthetic-delivery-committed-unconfirmed';
           return json(503,{ok:false,code:'DELIVERY_WRITE_UNCONFIRMED'});
         }
         assert.deepEqual(body,originalDeliveryRequest,'Retry uses the exact original delivery request');
         entry.fixture='synthetic-delivery-replay';
       }else{
         assert.ok(savedJobDelivery);
         assert.ok(!Object.hasOwn(body,'kind'),'PATCH cannot change workflow kind');
         assert.equal(body.expectedVersion,savedJobDelivery.version);
         assert.equal(body.status,'complete');
         assert.ok(!body.projectId||body.projectId===deliveryJobId,'PATCH cannot change the parent job');
         assert.equal(body.deliveredOn,deliveredOn);
         savedJobDelivery={...savedJobDelivery,status:body.status,version:savedJobDelivery.version+1,
           ...(body.deliveredOn?{deliveredOn:body.deliveredOn}:{})};
         entry.fixture='synthetic-delivery-transition';
       }
       return json(200,{ok:true,tenant_id:tenant,record:savedJobDelivery});
     }catch(error){
       protocolErrors.push(error.message);
       json(400,{ok:false,error:'synthetic_delivery_request_invalid'});
     }
   });
   return;
 }
 const historicalIssueRoute=billingActivityFixture&&u.pathname.match(/^\/api\/invoices\/([^/]+)\/issue$/u);
 if(historicalIssueRoute){
   let raw='';
   req.on('data',chunk=>{raw+=chunk;});
   req.on('end',()=>{
     try{
       assert.equal(req.method,'POST');
       assert.equal(scope,scopes[0]);
       assert.equal(req.headers['x-phantomforce-business'],workflowTenant);
       assert.equal(req.headers['x-phantomforce-session'],'synthetic-chicagoshots-owner');
       const id=historicalIssueRoute[1],body=JSON.parse(raw);
       entry.historicalIssueBody=body;
       const issuedOn=historicalBillingDates.get(id);
       assert.ok(issuedOn,'Only eligible historical fixtures may have an issue date recorded');
       const prior=historicalBillingWrites.get(id);
       if(prior){
         assert.deepEqual(body,prior.body,'Retry repeats the exact original issue date and request ID');
         entry.fixture='synthetic-historical-date-replay';
         return json(200,{ok:true,tenant_id:tenant,invoice:prior.invoice,document:operatingInvoiceDocument(tenant),replayed:true});
       }
       const before=operatingInvoiceDocument(tenant).invoices.find(invoice=>invoice.id===id);
       assert.ok(before&&!before.issuedOn&&['sent','paid'].includes(before.status));
       assert.match(body.request_id,/^[0-9a-f-]{36}$/u);
       assert.deepEqual(body,{tenant_id:workflowTenant,issued_on:issuedOn,expected_updated_at:before.updatedAt,
         request_id:body.request_id,mode:'historical'});
       const invoice={...before,issuedOn,updatedAt:'2026-12-13T05:30:00.000Z'};
       historicalBillingWrites.set(id,{body,invoice});
       if(interruptHistoricalBillingSave){
         interruptHistoricalBillingSave=false;
         entry.fixture='synthetic-historical-date-unconfirmed';
         return json(503,{ok:false,error:'Synthetic interrupted issue date acknowledgement'});
       }
       entry.fixture='synthetic-historical-date-saved';
       return json(200,{ok:true,tenant_id:tenant,invoice,document:operatingInvoiceDocument(tenant),replayed:false});
     }catch(error){
       protocolErrors.push(error.message);
       return json(400,{ok:false,error:'synthetic_historical_issue_invalid'});
     }
   });
   return;
 }
 if(!['GET','HEAD'].includes(req.method))return json(503,{ok:false,error:'isolated_audit_mutation_disabled'});
 const ok=value=>{entry.fixture='synthetic-empty';json(200,value);};
 if(u.pathname==='/session')return ok({ok:true,session:identity(scope)});
 if(u.pathname==='/sessions')return ok({auth:{databaseAuthEnabled:true,customerAuthEnabled:true},sessions:[]});
 if(u.pathname==='/api/business-workspaces')return ok({workspaces:[{tenantId:scope.tenant,businessId:scope.profile,name:scope.operator?'PhantomForce':'ChicagoShots',role:identity(scope).orgRole}]});
 if(u.pathname==='/auth/me')return ok({user:{id:'synthetic-owner',email:'audit@example.invalid'},session:identity(scope),memberships:identity(scope).memberships});
 if(operatingOverview&&u.pathname==='/api/business-workspaces/metricool'){
   const brand={id:'synthetic-brand',name:'Synthetic channel data'};
   const report={network:'instagram',from:'2026-11-25',to:'2026-12-08',observedAt:'2026-12-09T15:00:00Z',partial:false,
     columns:[{id:'date',label:'Date'},{id:'IGEV05',label:'Views'},{id:'IGEV01',label:'Followers'}],
     rows:Array.from({length:14},(_,index)=>[new Date(Date.UTC(2026,10,25+index)).toISOString().slice(0,10),index<7?10:12,index<7?100:120])};
   return ok({ok:true,tenant_id:tenant,canManage:true,connection:{state:'ready',version:1,selectedBrand:brand,brands:[brand],networks:['instagram'],lastRefreshedAt:report.observedAt,pending:false},report,reports:[report]});
 }
 if((operatingOverview||studioQuoteFollowups)&&u.pathname==='/phantom-ai/ops/chicagoshots/studio')return ok({
   ok:true,tenant_id:tenant,crm:{summary:{contacts_total:31,organizations_total:24,open_pipeline_value:12100,
     follow_ups_due_or_ready:5,follow_ups_overdue:2}},inquiries:{new:3,total:8,recent:[]},approvals:{pending_total:2},
 });
 if(operatingOverview&&u.pathname===websiteRequestSummaryPath){
   entry.scopedWebsiteRequestRead=scope===scopes[0]&&req.method==='GET'&&
     req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedWebsiteRequestRead||websiteRequestSummaryMode==='denied'){
     return json(403,{ok:false,error:'synthetic_request_scope_required'});
   }
   if(websiteRequestSummaryMode==='unavailable'){
     return json(503,{ok:false,error:'synthetic_request_source_unavailable'});
   }
   return ok({
     ok:true,tenant_id:tenant,canManage:true,
     counts:{newSubmissions:websiteRequestSummaryMode==='reviewing'?0:1,totalSubmissions:1,
       sportsLandingSubmissions:['non-sports','home-sports-date-range','home-sports-multi-date','football-landing','basketball-landing'].includes(websiteRequestSummaryMode)?0:1,
       sportsDateRangeSubmissions:websiteRequestSummaryMode==='home-sports-date-range'?1:0,
       sportsMultiDateSubmissions:websiteRequestSummaryMode==='home-sports-multi-date'?1:0,
       footballCoverageLandingSubmissions:websiteRequestSummaryMode==='football-landing'?1:0,
       basketballCoverageLandingSubmissions:websiteRequestSummaryMode==='basketball-landing'?1:0},
   });
 }
 if(operatingOverview&&u.pathname===websiteRequestListPath&&scope===scopes[0]&&tenant===workflowTenant){
   return ok(projectFixture());
 }
 if(operatingOverview&&u.pathname===websiteMetricsPath){
   entry.scopedWebsiteRead=scope===scopes[0]&&req.method==='GET'&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedWebsiteRead)return json(403,{ok:false,error:'synthetic_website_scope_required'});
   if(websiteMetricsMode==='error')return json(503,{ok:false,error:'synthetic_website_source_unavailable'});
   if(websiteMetricsMode==='uninitialized')return ok({
     ok:true,tenant_id:tenant,measurement_state:'uninitialized',activity:null,page_views:0,visit_sessions:0,
     cta_clicks:0,inquiry_starts:0,inquiry_submissions:0,last_event_at:null,sources:{},
   });
   const days=websiteMetricsMode==='sparse'
     ? websiteActivityDays.filter(row=>row.date!==websiteMissingDate).map(row=>row.date===websiteZeroDate
       ? {...row,counts:{...row.counts,cta_click:0}} : row)
     : websiteActivityDays;
   return ok({
     ok:true,tenant_id:tenant,measurement_state:'ready',page_views:280,visit_sessions:123,cta_clicks:42,inquiry_starts:12,inquiry_submissions:7,
     last_event_at:'2026-12-12T15:00:00Z',sources:{direct:140,google:110},
     sports_page:{page_views:websiteMetricsMode==='sports-zero'?0:7,
       cta_clicks:websiteMetricsMode==='sports-zero'?0:2,at_capacity:websiteMetricsMode==='capped'},
     ...(websiteMetricsMode==='legacy-opening'?{}:{sports_opening:websiteMetricsMode==='awaiting-opening'?null:{home_views:12,
       clicks:websiteMetricsMode==='sports-zero'?0:5,at_capacity:websiteMetricsMode==='capped'}}),
     elgin_film:['elgin-observed','football-observed','basketball-observed'].includes(websiteMetricsMode)?{page_views:4,cta_clicks:1,at_capacity:false}:null,
     football_coverage:['football-observed','basketball-observed'].includes(websiteMetricsMode)?{page_views:5,cta_clicks:0,at_capacity:false}:null,
     basketball_coverage:websiteMetricsMode==='basketball-observed'?{page_views:6,cta_clicks:2,at_capacity:false}:null,
     activity:{observedAt:'2026-12-13T05:20:00.000Z',from:websiteActivityFrom,through:websiteActivityThrough,timeZone:'UTC',
       atCapacity:websiteMetricsMode==='capped',days},
   });
 }
 if(studioQuoteFollowups&&u.pathname===studioPrioritiesPath){
   const scoped=authorization==='Bearer synthetic-'+scope.key&&scope.tenant===workflowTenant&&
     req.method==='GET'&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-'+scope.key;
   if(!scoped)return json(403,{ok:false,error:'synthetic_priority_role_required'});
   const canManageBilling=scope.orgRole!=='member';
   const empty={count:0,items:[]};
   entry.fixture=canManageBilling?'studio-quote-priorities-manager':'studio-quote-priorities-staff';
   return json(200,{ok:true,tenant_id:tenant,today:deliveryQueueToday,through:deliveryQueueThrough,canManageBilling,
     dueProjects:empty,dueDeliveries:empty,unbilledWork:canManageBilling?empty:null,
     invoiceDrafts:canManageBilling?empty:null,overdueInvoices:canManageBilling?empty:null,
     awaitingQuotes:canManageBilling?{count:studioFollowupItems.length,items:studioFollowupItems.slice(0,3)}:null});
 }
 if(operatingOverview&&u.pathname===studioPrioritiesPath){
   entry.scopedStudioPriorityRead=scope===scopes[0]&&req.method==='GET'&&
     req.headers['x-phantomforce-business']===workflowTenant&&req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedStudioPriorityRead)return json(403,{ok:false,error:'synthetic_priority_role_required'});
   if(priorityFault)return json(priorityFault,{ok:false,error:'synthetic_private_delivery_diagnostic',dueDeliveries:deliveryQueueFeed});
   return ok({ok:true,tenant_id:tenant,today:deliveryQueueToday,through:deliveryQueueThrough,canManageBilling:true,
     dueProjects:{count:1,items:[{id:'00000000-0000-4000-8000-000000000101',title:'Youth athletics edits',due:'2026-12-11'}]},
     unbilledWork:{count:1,items:[{id:'00000000-0000-4000-8000-000000000102',title:'Tournament coverage',completedOn:'2026-12-08',clientLabel:'Synthetic athletics'}]},
     invoiceDrafts:{count:studioDrafts.length,items:studioDrafts.slice(0,3)},
     overdueInvoices:{count:studioOverdue.length,items:studioOverdue.slice(0,3).map(({id,number,dueDate,balanceMinor,currency})=>({id,number,dueDate,balanceMinor,currency}))},
     ...(dueDeliveryFeed==='legacy'?{}:{dueDeliveries:dueDeliveryFeed==='unavailable'?null:deliveryQueueFeed}),
   });
 }
 if(projectOutcomes&&u.pathname===projectOutcomesPath){
   entry.scopedProjectOutcomesRead=scope===scopes[0]&&req.method==='GET'&&
     req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedProjectOutcomesRead||projectOutcomesMode==='denied'){
     return json(403,{ok:false,error:projectOutcomesPrivate.name});
   }
   const days=Number(u.searchParams.get('days'));
   if([...u.searchParams.keys()].join(',')!=='days'||![30,90].includes(days)){
     protocolErrors.push('Project outcomes requested an invalid period');
     return json(400,{ok:false,error:'synthetic_invalid_outcomes_period'});
   }
   entry.projectOutcomesDays=days;
   const metrics=days===30?projectOutcomesThirty:projectOutcomesNinety;
   const report={ok:true,tenant_id:tenant,days,from:days===30?'2026-11-13':'2026-09-14',to:'2026-12-12',...metrics,
     paidRequestSources:days===30?paidRequestSourcesFixture:null};
   if(projectOutcomesMode==='empty'||projectOutcomesMode==='historical-paid'){
     for(const key of Object.keys(metrics))if(key!=='paidWork')report[key]=0;
     report.paidWork=projectOutcomesMode==='empty'?{jobs:0,repeatClients:0}:projectOutcomesThirty.paidWork;
     report.paidRequestSources=projectOutcomesMode==='empty'?[]:paidRequestSourcesFixture;
   }
   if(projectOutcomesMode==='missing-sources')delete report.paidRequestSources;
   if(projectOutcomesMode==='unavailable-sources')report.paidRequestSources=null;
   if(projectOutcomesMode==='unrecognized-source')report.paidRequestSources=[{source:projectOutcomesPrivate.name,jobs:3}];
   if(projectOutcomesMode==='duplicate-source')report.paidRequestSources=[{source:'/',jobs:2},{source:'/',jobs:1}];
   if(projectOutcomesMode==='incorrect-source-total')report.paidRequestSources=[{source:'/',jobs:2}];
   if(projectOutcomesMode==='non-positive-source')report.paidRequestSources=[{source:'/',jobs:3},{source:'/sports',jobs:0}];
   if(projectOutcomesMode==='older-server')delete report.paidWork;
   if(projectOutcomesMode==='malformed-paid')report.paidWork={jobs:projectOutcomesPrivate.name,repeatClients:1};
   if(projectOutcomesMode==='malformed'){
     return ok({...report,projectsCompleted:projectOutcomesPrivate.name,projectId:projectOutcomesPrivate.id,
       amount:projectOutcomesPrivate.amount});
   }
   if(projectOutcomesMode==='hold'){
     releaseProjectOutcomes=()=>{if(!res.destroyed)ok(report);};
     return;
   }
   return ok(report);
 }
 if(operatingOverview&&u.pathname===jobFinanceReportPath){
   entry.scopedJobFinanceRead=scope===scopes[0]&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedJobFinanceRead)return json(403,{ok:false,error:'synthetic_report_role_required'});
   if(jobFinanceReportStatus)return json(jobFinanceReportStatus,{ok:false,error:'synthetic_report_access_changed'});
   entry.reportCurrency=u.searchParams.get('currency');
   entry.reportPage=Number(u.searchParams.get('page')||1);
   const currencies=jobFinanceLedgerMissing?['USD']:['EUR','USD'];
   const currency=currencies.includes(entry.reportCurrency)?entry.reportCurrency:'USD';
   const page=entry.reportPage,page_size=20,rows=jobFinanceReportRows[currency];
   const items=rows.slice((page-1)*page_size,page*page_size).map(row=>jobFinanceLedgerMissing?
     {...row,received_minor:null,outstanding_minor:null,expenses_minor:null,net_cash_minor:null,contribution_after_owner_labor_minor:null}:row);
   return ok({ok:true,tenant_id:tenant,today:'2026-12-12',sources:{invoices:true,ledger:!jobFinanceLedgerMissing},
     currencies,currency,page,page_size,total:rows.length,items});
 }
 if(operatingOverview&&u.pathname===billingActivityPath){
   const keys=[...u.searchParams.keys()].sort();
   const from=u.searchParams.get('from'),to=u.searchParams.get('to'),kind=u.searchParams.get('kind');
   const page=Number(u.searchParams.get('page'));
   entry.billingQuery={from,to,kind,page};
   entry.scopedBillingRead=scope===scopes[0]&&req.method==='GET'&&
     req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedBillingRead||billingActivityDenied)return json(403,{ok:false,error:'synthetic_private_billing_diagnostic'});
   const date=/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
   if(!billingActivityFixture||JSON.stringify(keys)!==JSON.stringify(['from','kind','page','to'])||
      !date.test(from||'')||!date.test(to||'')||
      from>to||to>billingToday||!['issued','received','spent'].includes(kind)||!Number.isSafeInteger(page)||page<1){
     protocolErrors.push('Invalid synthetic billing report query');
     return json(400,{ok:false});
   }
   return ok(billingActivityResponse(tenant,{from,to,kind,page}));
 }
 if(operatingOverview&&u.pathname==='/api/finance/ledger'){
   const verified=u.searchParams.get('verify_payments')==='1', verifyExpenses=u.searchParams.get('verify_expenses')==='1';
   entry.scopedOverdueRead=verified&&u.searchParams.get('tenant_id')===workflowTenant&&
     req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner'&&scope===scopes[0];
   if(verified&&!entry.scopedOverdueRead)return json(403,{ok:false});
   if(verified&&overdueLedgerFault)return json(503,{ok:false,error:'synthetic_ledger_unavailable'});
   if(receivablesFixture){
     const { version,empty }=receivablesFixture;
     const transactions=[receivablePayment('receivable-covered',1975,tenant)];
     if(!empty){
       transactions.push(receivablePayment('receivable-legacy',version>=3?7500:4500,tenant));
       const futureMatch=receivablePayment('receivable-later',1100,tenant);
       Object.assign(futureMatch.invoiceMatch,{invoiceId:'receivable-legacy',matchedAt:'2026-12-13T06:01:00Z'});
       transactions.push({...futureMatch,description:'Synthetic later match'});
       if(version>=3)transactions.push(receivablePayment('receivable-today',1200,tenant));
     }
     return ok({ok:true,tenant_id:tenant,...(verified?{payment_evidence_verified:true}:{}),
       document:{tenantId:tenant,version,transactions}});
   }
   const partial=studioOverdue[0];
   const spendingLedgerRows=billingActivityFixture?[
     ...billingSpendRows.map(row=>({...row,tenantId:tenant,
       amountMinor:-(row.amountMinor+(row.id===billingEuroExpenseId&&billingChangedExpense?100:0)),
       testMode:false,voidedAt:null,source:'manual',reconciliationStatus:'unreconciled',
       ...(row.id===billingEuroExpenseId?{receipt:{id:'00000000-0000-4000-8000-000000000903',
         reference:billingExpenseReceiptReference,url:null}}:{})})),
     ...Array.from({length:19},(_,index)=>({id:'synthetic-eur-ledger-'+index,tenantId:tenant,
       amountMinor:4500,currency:'EUR',date:'2026-12-02',testMode:false,voidedAt:null,
       description:index===0?billingEuroExpenseDescription:'Synthetic EUR deposit '+index,
       category:'Service income',source:'manual',reconciliationStatus:'unreconciled'})),
   ]:[];
   entry.scopedBillingLedgerRead=verifyExpenses&&billingActivityFixture&&scope===scopes[0]&&req.method==='GET'&&
     u.searchParams.get('tenant_id')===workflowTenant&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(verifyExpenses&&!entry.scopedBillingLedgerRead)return json(403,{ok:false});
   return ok({ok:true,tenant_id:tenant,...(verified?{payment_evidence_verified:true}:{}),
     ...(verifyExpenses?{expense_evidence_verified:true}:{}),
     document:{tenantId:tenant,version:billingChangedExpense?2:1,transactions:[...spendingLedgerRows,
       {id:'synthetic-ledger-entry',tenantId:tenant,amountMinor:14500,currency:'USD',testMode:false,description:'Synthetic cash entry',date:'2026-12-01',reconciliationStatus:'unreconciled'},
       {id:'synthetic-euro-entry',tenantId:tenant,amountMinor:25000,currency:'EUR',testMode:false,description:'Synthetic euro entry',date:'2026-12-02',reconciliationStatus:'reconciled'},
       {id:'synthetic-partial-payment',tenantId:tenant,amountMinor:partial.matchedMinor,currency:partial.currency,
         testMode:false,description:'Synthetic partial payment',date:'2026-12-10',category:'Service income',source:'manual',
         reconciliationStatus:'unreconciled',invoiceMatch:{id:'synthetic-partial-match',invoiceId:partial.id,
           matchedAt:'2026-12-10T19:00:00Z',matchedBy:'synthetic'}},
     ]}});
 }
 if((operatingOverview||calendarProjectDraft||unbilledWorkQueue)&&tenant===workflowTenant&&u.pathname==='/orgs/'+workflowTenant+'/crm'){
   return ok({ok:true,tenant_id:tenant,contacts:[{id:workflowClientId,ws:tenant,name:'Synthetic client',
     company:'Synthetic client company',organization:'Synthetic client company',status:'won',type:'client',
     crmStage:'Active Client',tags:[],value:0,updatedAt:'2026-12-12T18:00:00.000Z'}],settings:{}});
 }
 if(operatingOverview&&u.pathname===workflowClientHistoryPath){
   entry.scopedClientHistoryRead=scope===scopes[0]&&req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedClientHistoryRead)return json(403,{ok:false,error:'synthetic_client_history_scope_required'});
   const projects=[{id:jobFinanceProjectId,title:'Synthetic tournament project',status:'complete',
     due:jobFinanceIssueDate,completedOn:jobFinanceIssueDate}];
   if(workflowProject)projects.push({id:workflowProject.id,title:workflowProject.title,status:workflowProject.status,
     due:workflowProject.due,completedOn:null});
   if(clientDeliverySource==='reassigned')projects.push({id:clientDeliveryAlternateProject.id,title:clientDeliveryAlternateProject.title,
     status:clientDeliveryAlternateProject.status,due:null,completedOn:clientDeliveryAlternateProject.completedOn});
   const deliveries=clientDeliverySource==='unavailable'?null:{count:1,items:[{
     id:clientDelivery.id,title:clientDelivery.title,deliveredOn:clientDelivery.deliveredOn,
     projectId:clientDeliverySource==='reassigned'?clientDeliveryAlternateProject.id:clientDelivery.projectId,
   }]};
   entry.clientDeliverySource=clientDeliverySource;
   return ok({ok:true,tenant_id:tenant,contactId:workflowClientId,projects,
     invoices:[{id:jobFinanceInvoiceId,number:'INV-JOB-105',status:'sent',issueDate:jobFinanceIssueDate,
       issuedOn:jobFinanceIssueDate,dueDate:jobFinanceDueDate,currency:'USD',totalMinor:9700,matchedMinor:5000,balanceMinor:4700,
       payments:[{id:'synthetic-job-payment',date:jobFinanceIssueDate,amountMinor:5000,receipt:null}],
       linkedViaProject:true,linkedProjectId:jobFinanceProjectId}],
     ...(clientDeliverySource==='legacy'?{}:{deliveries}),
     finance:{through:'2026-12-12',coverage:{invoices:true,payments:true,costs:true},
       totals:[{currency:'USD',billedMinor:9700,collectedMinor:5000,outstandingMinor:4700,costMinor:3500,netCashMinor:1500}]}});
 }
 if(operatingOverview&&u.pathname==='/api/business-workspaces/chicagoshots/projects/'+workflowProjectId+'/finances'){
   return ok({ok:true,tenant_id:tenant,project_id:workflowProjectId,today:'2026-12-12',
     currency_totals:[],invoices:{count:0,items:[]},expenses:{count:0,items:[]}});
 }
 if(operatingOverview&&u.pathname==='/api/business-workspaces/chicagoshots/projects/'+jobFinanceProjectId+'/finances'){
   return ok({ok:true,tenant_id:tenant,project_id:jobFinanceProjectId,today:'2026-12-12',
     currency_totals:[{currency:'USD',invoiced_minor:9700,received_minor:5000,outstanding_minor:4700,expenses_minor:3500}],
     invoices:{count:multipleProjectDrafts?3:2,items:[
       ...studioDrafts.filter(row=>forFinanceProject(row.id)).map(({id,number,issueDate,currency,totalMinor})=>({
         id,number,status:'draft',issueDate,dueDate:jobDraftDueDate,currency,totalMinor,matchedMinor:0,balanceMinor:null,
       })),
       {id:jobFinanceInvoiceId,number:'INV-JOB-105',status:'sent',issueDate:jobFinanceIssueDate,
         issuedOn:jobFinanceIssueDate,dueDate:jobFinanceDueDate,currency:'USD',totalMinor:9700,matchedMinor:5000,balanceMinor:4700},
     ]},
     expenses:{count:1,items:[{id:'synthetic-job-expense',date:'2026-12-05',description:'Field rental',category:'Equipment',
       currency:'USD',amountMinor:3500}]},
   });
 }

 if(operatingOverview&&u.pathname===jobArchivePath){
   entry.scopedJobArchiveRead=scope===scopes[0]&&tenant===workflowTenant&&
     req.headers['x-phantomforce-business']===workflowTenant&&req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   entry.jobArchiveRevision=jobArchiveRevision;
   if(!entry.scopedJobArchiveRead||jobArchiveFault)return json(jobArchiveFault||403,{ok:false,error:'synthetic_job_archive_unavailable'});
   const row={tenantId:tenant,account:'Production account',currency:'USD',source:'manual',
     reconciliationStatus:'unreconciled',testMode:false,voidedAt:null};
   return ok({ok:true,tenant_id:tenant,project:{id:jobFinanceProjectId,title:jobArchiveProjectTitle},
     export_revision:createHash('sha256').update(String(jobArchiveRevision)).digest('hex'),as_of:jobArchiveAsOf,today:jobArchiveToday,
     document:{schemaVersion:1,tenantId:tenant,transactions:[
       {...row,id:jobArchiveExpense,date:jobFinanceIssueDate,description:'Field rental',category:'Equipment',
         amountMinor:-jobArchiveAmount(),projectId:jobFinanceProjectId,projectTitle:jobArchiveProjectTitle,
         clientContactId:workflowClientId,receipt:jobArchiveReceipt},
       {...row,id:jobArchivePayment,date:jobArchivePaymentDate,description:'Client payment',category:'Service income',
         amountMinor:5000,invoiceMatch:{id:'synthetic-job-match',invoiceId:jobFinanceInvoiceId,
           matchedAt:'2026-12-07T17:00:00.000Z',matchedBy:'synthetic'}},
     ]},
     invoices:[{id:jobFinanceInvoiceId,tenantId:tenant,projectId:jobFinanceProjectId,number:'INV-JOB-105',status:'sent',
       clientName:'Synthetic camera client',issueDate:jobFinanceIssueDate,issuedOn:jobFinanceIssueDate,dueDate:jobFinanceDueDate,
       currency:'USD',totalMinor:9700,originalInvoiceNumber:'JOB-SOURCE-2026-01',
       originalAttachment:jobArchiveOriginals[jobArchiveOriginalIndex].attachment}]});
 }
 if(operatingOverview&&u.pathname===jobArchiveOriginalPath){
   entry.scopedJobArchiveOriginal=scope===scopes[0]&&tenant===workflowTenant&&u.searchParams.get('tenant_id')===workflowTenant&&
     req.headers['x-phantomforce-business']===workflowTenant&&req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   if(!entry.scopedJobArchiveOriginal)return json(403,{ok:false,error:'synthetic_original_scope_required'});
   entry.fixture='synthetic-job-archive-original';
   const {bytes}=jobArchiveOriginals[jobArchiveOriginalIndex];
   if(jobArchiveChangeOnOriginal){
     jobArchiveChangeOnOriginal=false;
     jobArchiveOriginalIndex=1;
     jobArchiveRevision++;
   }
   res.writeHead(200,{'content-type':'application/pdf','content-length':bytes.length,'cache-control':'private, no-store'});
   return res.end(bytes);
 }
 if(operatingOverview&&u.pathname===jobArchiveReceiptPath){
   entry.scopedJobArchiveReceipt=scope===scopes[0]&&u.searchParams.get('tenant_id')===workflowTenant&&
     u.searchParams.get('receipt_id')===jobArchiveReceiptId;
   if(!entry.scopedJobArchiveReceipt)return json(403,{ok:false,error:'synthetic_receipt_scope_required'});
   entry.fixture='synthetic-job-archive-receipt';
   const bytes=Buffer.from(jobArchiveReceiptBytes);
   if(jobArchiveCorruptReceipt)bytes[bytes.length-1]^=1;
   if(jobArchiveChangeOnReceipt){jobArchiveChangeOnReceipt=false;jobArchiveRevision++;}
   res.writeHead(200,{'content-type':'application/pdf','content-length':bytes.length,'cache-control':'private, no-store'});
   return res.end(bytes);
 }
 if(operatingOverview&&u.pathname==='/api/business-workspaces/chicagoshots/projects/'+jobFinanceEurProjectId+'/finances'){
   return ok({ok:true,tenant_id:tenant,project_id:jobFinanceEurProjectId,today:'2026-12-12',
     currency_totals:[{currency:'EUR',invoiced_minor:0,received_minor:0,outstanding_minor:0,expenses_minor:2375}],
     invoices:{count:0,items:[]},expenses:{count:1,items:[{id:'synthetic-european-job-expense',date:'2026-12-08',
       description:'Synthetic transport',category:'Travel',currency:'EUR',amountMinor:2375}]}});
 }
 if(operatingOverview&&u.pathname==='/api/invoices'){
   entry.scopedInvoiceRead=req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner'&&scope===scopes[0];
   if(invoiceReadFault)return json(invoiceReadFault,{ok:false,error:'synthetic_invoice_source_unavailable'});
   if(receivablesFixture){
     const { version,empty }=receivablesFixture;
     const invoices=(empty?receivablesExcluded:[...receivablesExcluded,...receivablesRows.slice().reverse()])
       .map(row=>receivableInvoice(row,tenant));
     return ok({ok:true,tenant_id:tenant,tenantId:tenant,version,invoices});
   }
   return ok({ok:true,tenant_id:tenant,...operatingInvoiceDocument(tenant)});
 }
 if(firstProjectStarts&&tenant===workflowTenant&&scope.tenant===tenant){
   if(u.pathname==='/api/business-workspaces/project-booking/submissions')return ok(projectFixture());
   if(u.pathname===businessRecordsPath){
     const unavailable=()=>json(503,{ok:false,error:'synthetic_project_records_unavailable'});
     if(firstProjectSource==='loading'){
       const release=()=>{if(!res.destroyed)unavailable();};
       releaseFirstProjectRecords.add(release);
       res.once('close',()=>releaseFirstProjectRecords.delete(release));
       return;
     }
     if(firstProjectSource==='unavailable')return unavailable();
     if(firstProjectSource==='malformed')return ok({ok:true,tenant_id:tenant,canManage:true});
     const records=[deliveryRecord(deliveryQueueId(50),'gear','Synthetic gear inventory')];
     if(firstProjectSource==='draft')records.push(requestLinkedRecord);
     return ok({ok:true,tenant_id:tenant,canManage:scope.orgRole!=='member',records});
   }
 }
 if(requestProjectLink&&scope===scopes[0]&&tenant===workflowTenant){
   if(u.pathname==='/api/business-workspaces/project-booking/submissions')return ok(projectFixture());
   if(u.pathname==='/api/business-workspaces/project-booking/submissions/'+requestFixtureId)return ok(projectDetailFixture());
   if(u.pathname==='/api/business-workspaces/project-handoff/submissions/'+requestFixtureId){
     return ok({ok:true,tenant_id:tenant,canManage:true,created:false,externalActions:false,
       source:{...requestLinkSource,revision:1},plan:requestLinkedRecord});
   }
   if(u.pathname==='/api/business-workspaces/records'){
     const visibleRecord=requestProjectWrongSource
       ? {...requestLinkedRecord,projectRequestSource:{...requestLinkSource,submissionId:'X'.repeat(43)}}
       : requestLinkedRecord;
     return ok({ok:true,tenant_id:tenant,canManage:true,records:[visibleRecord,
       {...requestLinkedRecord,id:jobFinanceProjectId,title:'Unrelated synthetic job',projectRequestSource:undefined}]});
   }
 }
 if(channelPaths.has(u.pathname))return ok(createChannelMetadataFixtures('manager_empty',{tenantId:tenant,now:Date.now()})[channelPaths.get(u.pathname)]);
 if(jobDeliveryMode&&u.pathname==='/api/business-workspaces/project-booking/submissions'&&scope===scopes[0]&&tenant===workflowTenant){
   const dto=projectFixture();
   dto.submissions=[];
   dto.counts={totalSubmissions:0,returnedSubmissions:0,offset:0,nextOffset:null};
   return ok(dto);
 }
 if(jobDeliveryMode&&u.pathname===businessRecordsPath&&scope===scopes[0]&&tenant===workflowTenant){
   const visibleDelivery=deliveryWrongProject?{...savedJobDelivery,projectId:otherDeliveryJobId}:savedJobDelivery;
   return ok({ok:true,tenant_id:tenant,canManage:true,records:[...deliveryRecords,
     ...[visibleDelivery,savedPastDelivery].filter(Boolean)]});
 }
 if(operatingOverview&&u.pathname===businessRecordsPath&&scope===scopes[0]&&tenant===workflowTenant){
   entry.scopedDeliveryRecordRead=req.headers['x-phantomforce-business']===workflowTenant&&
     req.headers['x-phantomforce-session']==='synthetic-chicagoshots-owner';
   entry.clientDeliveryDrift=nativeClientDeliveryDrift;
   return ok({ok:true,tenant_id:tenant,canManage:true,records:[{id:jobFinanceProjectId,tenantId:tenant,businessId:tenant,ws:tenant,
     kind:'project',status:'complete',version:1,title:'Synthetic tournament project',completedOn:'2026-12-05',
     clientContactId:nativeClientDeliveryDrift==='other-client'?clientDeliveryOtherClientId:workflowClientId,
     due:'2026-12-05',customer:'Synthetic team',notes:'Synthetic saved job.',
   },...[...jobFinanceReportRows.EUR,...jobFinanceReportRows.USD.slice(1)].map(({id,title,clientLabel})=>({
     id,title,customer:clientLabel||'',tenantId:tenant,businessId:tenant,ws:tenant,kind:'project',status:'complete',
     version:1,completedOn:'2026-12-08',due:'2026-12-08',
   })),...(workflowProject?[workflowProject]:[]),
     nativeClientDeliveryDrift==='reopened'?{...clientDelivery,status:'review',version:2}:clientDelivery,
     ...(deliveryQueueActive?[
     deliveryQueueJob,deliveryQueueParent,
     ...deliveryQueueItems.map((item,index)=>dueDeliveryWrongParent&&index===0?{...item,projectId:deliveryQueueParent.id}:item),
     ...deliveryQueueExcluded,
   ]:[])]});
 }
 if(u.pathname==='/api/business-workspaces/records')return ok({ok:true,tenant_id:tenant,canManage:true,records:directMode?[{id:'synthetic-direct-record',businessId:tenant,version:1,title:'Synthetic direct-route production plan',kind:recordKind,status:'draft',due:'2026-12-15',customer:'Synthetic direct-route client',metadata:{notes:'Synthetic source only. No live customer or provider read.'}}]:studioPartial?[{id:'synthetic-surviving-shoot',businessId:tenant,ws:tenant,version:1,title:'Synthetic saved shoot survives source failure',kind:'shoot',status:'scheduled',due:'2099-12-15',customer:'Synthetic fixture only',metadata:{notes:'Synthetic saved source. No live customer or provider read.'}}]:[]});
 if(u.pathname==='/api/business-workspaces/custom-records/summary')return ok({ok:true,tenant_id:tenant,types:[],recent:[],updatedAt:new Date().toISOString()});
 if(u.pathname==='/api/business-workspaces/websites')return ok({ok:true,tenant_id:tenant,canManage:true,revision:0,installations:[],limits:{installations:20,lifetimeInstallations:100,days:30,dedupReceipts:20000},capacity:{nonremoved:0,lifetime:0,remainingCreations:100}});
 if(u.pathname==='/api/business-workspaces/project-booking'){const dto=projectFixture();dto.submissions=[];dto.counts={totalSubmissions:0,returnedSubmissions:0,offset:0,nextOffset:null};return ok(dto);}
 if(u.pathname==='/api/business-workspaces/project-pricing')return ok(pricingFixture());
 if(u.pathname==='/api/business-workspaces/project-calendar')return ok(calendarFixture('configuration_required'));
 return json(503,{ok:false,error:'isolated_audit_service_unavailable'});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
function connect(url){
 const socket=new WebSocket(url),pending=new Map();let seq=0;const opened=new Promise(r=>socket.addEventListener('open',r,{once:true}));
 socket.addEventListener('message',e=>{const m=JSON.parse(String(e.data));
  if(m.method==='Runtime.exceptionThrown')pageErrors.push({at:Date.now(),message:m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text});
  if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')pageErrors.push({at:Date.now(),console:true,message:m.params.args.map(a=>a.value||a.description||'').join(' ').slice(0,1000)});
  if(m.method==='Fetch.requestPaused'){const e=m.params,allowed=e.request.url.startsWith(origin+'/')||e.request.url==='about:blank'||e.request.url.startsWith('data:')||e.request.url.startsWith('blob:');if(!allowed)blocked.push(e.request.url);void send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:e.requestId}:{requestId:e.requestId,errorReason:'BlockedByClient'}).catch(error=>{if(!(error.code===-32602&&error.message==='Invalid InterceptionId.'))protocolErrors.push(error.message);});}
  const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Object.assign(Error(m.error.message),{code:m.error.code})):p.resolve(m.result);}
 });
 async function send(method,params={}){await opened;return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Owned audit timeout: '+method)),20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}return{send,close:()=>socket.close()};
}
async function evaluate(expression){const r=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function stubInvoiceEmailEffects(){
 await evaluate('(()=>{const effects={copied:[],openedMail:[],printed:[],windows:0};window.__invoiceEmailEffects=effects;'+
   'Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>effects.copied.push(text)});'+
   'document.addEventListener("click",event=>{const link=event.target.closest("[data-invoice-email-open]");'+
   'if(link){event.preventDefault();effects.openedMail.push(link.href);}},true);'+
   'window.open=()=>{effects.windows++;return {document:{open(){},write(html){effects.printed.push(html);},close(){}},focus(){}};};})()');
}
async function until(expression,label){for(let i=0;i<100;i++){if(await evaluate(expression).catch(()=>false))return true;await pause(60);}throw Error(label||expression);}
const visibleCode="const visible=e=>{if(!e)return false;const closed=e.closest('details:not([open])');if(closed&&!closed.querySelector(':scope>summary')?.contains(e))return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return !e.closest('[hidden],[inert]')&&r.width>1&&r.height>1&&s.display!=='none'&&s.visibility!=='hidden'};";
async function capture(name){const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const file=path.join(artifacts,name+'.png');writeFileSync(file,Buffer.from(shot.data,'base64'));return file;}

function jobArchiveMembers(archive) {
 const bytes=Buffer.from(archive.content,'base64'),members=new Map();
 let offset=0;
 while(bytes.readUInt32LE(offset)===0x04034b50){
  const size=bytes.readUInt32LE(offset+18),nameLength=bytes.readUInt16LE(offset+26);
  const nameOffset=offset+30,start=nameOffset+nameLength+bytes.readUInt16LE(offset+28);
  const name=bytes.toString('utf8',nameOffset,nameOffset+nameLength);
  assert.equal(bytes.readUInt16LE(offset+8),0,'Job archive members use the stored ZIP format');
  assert.ok(!members.has(name)&&start+size<=bytes.length,'The archive has unique, complete members');
  members.set(name,bytes.subarray(start,start+size));
  offset=start+size;
 }
 assert.equal(bytes.readUInt32LE(offset),0x02014b50,'Job archive includes the ZIP directory');
 return members;
}

function auditCsvRecords(member) {
 const [header,...lines]=member.toString('utf8').replace(/^\uFEFF/u,'').trimEnd().split('\r\n');
 const columns=header.split(',');
 return lines.map(line=>{
  assert.ok(line.startsWith('"')&&line.endsWith('"'),'Fixture row is quoted');
  const values=line.slice(1,-1).split('","');
  assert.equal(values.length,columns.length,'Fixture fields match the CSV header');
  return Object.fromEntries(columns.map((column,index)=>[column,values[index]]));
 });
}

async function auditProjectArchive(scope,width,click) {
 const exportButton='[data-project-finance-export]',dialog='[data-accounting-export-dialog]';
 const submit=()=>evaluate("document.querySelector('[data-accounting-export-form]').requestSubmit()");
 const close=()=>click('[data-accounting-export-cancel]');
 const noArchiveCreated=()=>evaluate("auditJobArchive.downloads.length===0&&auditJobArchive.created===0");
 const assertReads=(start,sequence)=>{
  const requests=calls.slice(start);
  assert.ok(requests.every(call=>call.path!=='/api/invoices'&&call.path!=='/api/finance/ledger'),
    'Job export does not read whole-workspace accounting sources');
  assert.ok(requests.every(call=>!/^\/api\/(?:business-workspaces|invoices|finance)(?:\/|$)/u.test(call.path)||
    call.method==='GET'||call.method==='HEAD'),'Job export does not mutate saved records');
  const exact=requests.filter(call=>call.path===jobArchivePath||/^\/api\/invoices\/[^/]+\/original$/u.test(call.path)||/\/receipt\/file$/u.test(call.path));
  assert.deepEqual(exact.map(call=>call.path),sequence,'Job export reads only the exact job snapshot, receipt and original invoice paths');
  assert.ok(exact.every(call=>call.method==='GET'&&
    (call.scopedJobArchiveRead||call.scopedJobArchiveReceipt||call.scopedJobArchiveOriginal)),
    'Every evidence, receipt or original read uses the scoped manager identity and exact record');
  return exact;
 };
 const checkArchive=(archive,expectedFrom,expectedThrough,hasReceipt)=>{
  const suffix=expectedFrom===null?'through-'+expectedThrough:expectedFrom+'-to-'+expectedThrough;
  assert.equal(archive.type,'application/zip');
  assert.equal(archive.name,workflowTenant+'-job-'+jobFinanceProjectId+'-accounting-'+suffix+'.zip');
  const files=jobArchiveMembers(archive);
  assert.deepEqual([...files.keys()],['transactions.csv','invoices.csv','export-manifest.json',
    ...(hasReceipt?[jobArchiveReceiptMember]:[]),jobArchiveOriginalMember]);
  if(hasReceipt)assert.deepEqual(files.get(jobArchiveReceiptMember),jobArchiveReceiptBytes,'ZIP contains byte-exact saved receipt');
  const latestOriginal=jobArchiveOriginals[jobArchiveOriginalIndex];
  assert.deepEqual(files.get(jobArchiveOriginalMember),latestOriginal.bytes,'ZIP contains the exact current original invoice bytes');
  const {selection,...manifest}=JSON.parse(files.get('export-manifest.json').toString('utf8'));
  assert.deepEqual(manifest,{version:1,workspace_id:workflowTenant,project:{id:jobFinanceProjectId,title:jobArchiveProjectTitle},
    from:expectedFrom,through:expectedThrough,checked_at:jobArchiveAsOf},'ZIP manifest identifies the exact job and selected dates');
  assert.match(selection.date_range,/Chicago time/u);
  assert.match(selection.invoice_originals,/Original attached files for included invoices/u);
  const ledger=auditCsvRecords(files.get('transactions.csv'));
  assert.deepEqual(ledger.map(row=>[
    row.transaction_id,row.date,row.currency,row.amount_minor,row.amount,row.workspace_id,
    row.project_id,row.invoice_id,row.invoice_project_id,row.receipt_id,row.receipt_file,
  ]),[
    ...(hasReceipt?[[jobArchiveExpense,jobFinanceIssueDate,'USD',String(-jobArchiveAmount()),(-jobArchiveAmount()/100).toFixed(2),
      workflowTenant,jobFinanceProjectId,'','',jobArchiveReceiptId,jobArchiveReceiptMember]]:[]),
    [jobArchivePayment,jobArchivePaymentDate,'USD','5000','50.00',workflowTenant,'',jobFinanceInvoiceId,jobFinanceProjectId,'',''],
  ],'Ledger CSV is limited to exact job costs and matched payment evidence in range');
  assert.deepEqual(auditCsvRecords(files.get('invoices.csv')),[{
    invoice_id:jobFinanceInvoiceId,invoice_number:'INV-JOB-105',client_name:'Synthetic camera client',client_company:'',
    status:'sent',issue_date:jobFinanceIssueDate,issued_on:jobFinanceIssueDate,due_date:jobFinanceDueDate,
    currency:'USD',total_minor:'9700',total:'97.00',workspace_id:workflowTenant,project_id:jobFinanceProjectId,client_contact_id:'',
    original_file:jobArchiveOriginalMember,original_filename:latestOriginal.attachment.fileName,original_invoice_number:'JOB-SOURCE-2026-01',
  }],'Invoice CSV includes the exact job invoice and original number, including context for a matched payment outside its issuance range');
 };
 await evaluate(`(() => {
   const originalClick=HTMLAnchorElement.prototype.click,originalCreate=URL.createObjectURL;
   const blobs=new Map();
   const audit=window.auditJobArchive={created:0,downloads:[],restore(){
     HTMLAnchorElement.prototype.click=originalClick;
     URL.createObjectURL=originalCreate;
   }};
   URL.createObjectURL=function(blob){
     const url=originalCreate.call(this,blob);
     if(blob.type==='application/zip'){audit.created++;blobs.set(url,blob);}
     return url;
   };
   HTMLAnchorElement.prototype.click=function(){
     const blob=blobs.get(this.href);
     if(!blob)return originalClick.call(this);
     const name=this.download;
     blobs.delete(this.href);
     void blob.arrayBuffer().then(bytes=>audit.downloads.push({
       name,type:blob.type,content:btoa(String.fromCharCode(...new Uint8Array(bytes))),
     }));
   };
 })()`);
 jobArchiveRevision=1;
 jobArchiveOriginalIndex=0;
 await click(exportButton);
 await until(`document.querySelector('${dialog}')?.open`,'Job finances did not open its native export dialog');
 assert.ok(await evaluate(`(() => {
   const dialog=document.querySelector('${dialog}'),select=dialog.querySelector('[name="date-mode"]');
   const bounds=dialog.getBoundingClientRect();
   return location.hash==='#page/business-projects'&&dialog.querySelector('[data-accounting-export-job]').textContent===${JSON.stringify(jobArchiveProjectTitle)}&&
     select.value==='all'&&document.activeElement===select&&dialog.querySelector('.accounting-export-dates').hidden&&
     dialog.querySelector('[name=from]').disabled&&bounds.left>=0&&bounds.right<=innerWidth;
 })()`),'Exact job opens with the accessible all-dates default and fits the current viewport');
 const screenshot=await capture('job-accounting-export-'+width);
 if(width===390){
  for(const fault of [403,503]){
   jobArchiveFault=fault;
   const start=calls.length;
   await submit();
   await until("document.querySelector('[data-accounting-export-error]')?.textContent.includes('could not be verified')",
     'Permission denial or outage must leave a retryable export error');
   assert.ok(await noArchiveCreated(),'Unavailable evidence never creates a Blob or download');
   assertReads(start,[jobArchivePath]);
  }
  jobArchiveFault=0;
  jobArchiveCorruptReceipt=true;
  const start=calls.length;
  await submit();
  await until("document.querySelector('[data-accounting-export-error]')?.textContent.includes('receipt file could not be verified')",
    'Same-length altered receipt bytes must fail the original receipt hash check');
  assert.ok(await noArchiveCreated(),'A receipt with an incorrect hash never creates an archive');
  assertReads(start,[jobArchivePath,jobArchiveReceiptPath]);
  jobArchiveCorruptReceipt=false;
 }else{
  jobArchiveChangeOnReceipt=true;
  const start=calls.length;
  await submit();
  await until("document.querySelector('[data-accounting-export-error]')?.textContent.includes('changed during export')",
    'A changed revision must stop the download and keep the modal open for a retry');
  assert.ok(await noArchiveCreated(),'Stale accounting evidence does not create a Blob or download');
  assert.deepEqual(assertReads(start,[jobArchivePath,jobArchiveReceiptPath,jobArchiveOriginalPath,jobArchivePath])
    .filter(call=>call.path===jobArchivePath).map(call=>call.jobArchiveRevision),[1,2]);

  jobArchiveChangeOnOriginal=true;
  const beforeOriginalReplacement=calls.length;
  await submit();
  await until("document.querySelector('[data-accounting-export-error]')?.textContent.includes('changed during export')",
    'Replacing an original while the archive builds must require a fresh snapshot');
  assert.ok(await noArchiveCreated(),'A replaced invoice original cannot be published in a stale ZIP');
  assert.deepEqual(assertReads(beforeOriginalReplacement,[jobArchivePath,jobArchiveReceiptPath,jobArchiveOriginalPath,jobArchivePath])
    .filter(call=>call.path===jobArchivePath).map(call=>call.jobArchiveRevision),[2,3]);
 }
 const begin=calls.length;
 await submit();
 await until('auditJobArchive.downloads.length===1','Job export did not begin the exact project ZIP download');
 const reads=assertReads(begin,[jobArchivePath,jobArchiveReceiptPath,jobArchiveOriginalPath,jobArchivePath]);
 assert.ok(reads.filter(call=>call.path===jobArchivePath).every(call=>call.jobArchiveRevision===jobArchiveRevision),
   'The successful retry verifies the current project snapshot after fetching its receipt and original invoice');
 checkArchive(await evaluate('auditJobArchive.downloads[0]'),null,jobArchiveToday,true);
 await close();
 assert.ok(await evaluate(`!document.querySelector('${dialog}')&&document.activeElement===document.querySelector('${exportButton}')`),
   'Closing the archive restores focus to the original native job action');
 if(width===1440){
  await click(exportButton);
  await evaluate(`(() => {
    const form=document.querySelector('[data-accounting-export-form]');
    const mode=form.elements.namedItem('date-mode');
    mode.value='range';
    mode.dispatchEvent(new Event('change',{bubbles:true}));
    form.elements.from.value=${JSON.stringify(jobArchivePaymentDate)};
    form.elements.through.value=${JSON.stringify(jobArchivePaymentDate)};
  })()`);
  const start=calls.length;
  await submit();
  await until('auditJobArchive.downloads.length===2','Narrowed date range did not start the scoped ZIP download');
  assertReads(start,[jobArchivePath,jobArchiveOriginalPath,jobArchivePath]);
  checkArchive(await evaluate('auditJobArchive.downloads[1]'),jobArchivePaymentDate,jobArchivePaymentDate,false);
  await close();
 }
 await evaluate('auditJobArchive.restore()');
 results.push({scope,width,route:'business-projects',scenario:'job-accounting-export',health:'passed',screenshot});
}

async function auditProjectOutcomes(scope,width){
 const before=calls.length,beforeErrors=pageErrors.length;
 const panelSelector='[data-cs-project-outcomes]';
 const periodSelector='[data-cs-outcomes-period]';
 const refreshSelector='[data-cs-outcomes-refresh]';
 const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
 const panel=node(panelSelector),status=node('[data-cs-outcomes-status]');
 const metric=key=>node('[data-cs-outcomes-metric="'+key+'"]');
 const read=()=>calls.slice(before).filter(call=>call.path===projectOutcomesPath);
 const click=selector=>evaluate(node(selector)+'.click()');
 const period=days=>evaluate(node(periodSelector)+'.value='+JSON.stringify(String(days))+';'+
   node(periodSelector)+'.dispatchEvent(new Event("change",{bubbles:true}))');
 const privateDiagnosticHidden=()=>evaluate('!'+JSON.stringify(Object.values(projectOutcomesPrivate))+
   '.some(value=>document.body.textContent.includes(value))');
 const containsStatus=message=>status+'?.textContent.includes('+JSON.stringify(message)+')';
 const hasMetric=(key,value)=>metric(key)+'?.textContent.trim()==='+JSON.stringify(String(value));
 const missing=node('[data-cs-outcomes-missing-date]');
 const rangeDate=value=>node('[data-cs-outcomes-range] time[datetime="'+value+'"]');
 const resultText=node('[data-cs-outcomes-results]')+'?.textContent';
 const sourceSection=node('[data-cs-paid-request-sources]');
 const sourceRows=sourceSection+"?.querySelectorAll('[data-cs-paid-request-source]')";
 projectOutcomesMode='current';
 try{
   await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
   await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/chicagoshots'});
   await until('location.hash==="#page/chicagoshots"&&'+panel,'Studio rendered the private Project outcomes card');
   assert.ok(await evaluate(panel+'&&!'+panel+'.open'),'Project outcomes starts collapsed');
   assert.equal(read().length,0,'A collapsed report does not load private outcome metrics');

   await click(panelSelector+' > summary');
   await until(hasMetric('projectsStarted',9)+'&&'+hasMetric('projectCreationDays',6),
     'The thirty-day report shows saved project creation and distinct days');
   for(const [key,value] of Object.entries(projectOutcomesThirty)){
     if(!['projectsMissingIssueDate','paidWork'].includes(key)){
       assert.ok(await evaluate(hasMetric(key,value)),'Current period shows '+key);
     }
   }
   assert.ok(await evaluate(hasMetric('paidDeliveredJobs',3)+'&&'+hasMetric('repeatPaidClients',1)),
     'The thirty-day report shows delivered and paid jobs and repeat paying clients');
   assert.equal(await evaluate(sourceSection+"?.querySelector('h3')?.textContent"),'Paid jobs by website entry page');
   assert.deepEqual(await evaluate('Array.from('+sourceRows+',row=>[row.querySelector("dt").textContent,row.querySelector("dd").textContent])'),[
     ['Football coverage','1'],['Website landing unavailable','1'],['No linked website request','1'],
   ]);
   assert.ok(await evaluate('!'+sourceSection+".querySelector('a')&&!"+sourceSection+".textContent.includes('/sports/')"),
     'The source view shows fixed page labels without rendering raw URLs');
   for(const [key,label] of [
     ['projectsStarted','Projects recorded'],['projectCreationDays','Days with project records'],
     ['paidDeliveredJobs','Delivered and paid jobs'],['repeatPaidClients','Repeat paying clients'],
   ]){
     assert.equal(await evaluate(metric(key)+'?.previousElementSibling?.textContent.trim()'),label);
   }
   assert.ok(await evaluate(missing+'?.textContent.includes("2")'),'The dated cohort discloses projects with a missing invoice issue date');
   assert.deepEqual(read().map(call=>call.projectOutcomesDays),[30]);
   assert.ok(await evaluate(rangeDate('2026-11-13')+'&&'+rangeDate('2026-12-12')),
     'The thirty-day window shows Chicago dates even when the browser has reached Dec 13');
   await evaluate(panel+'.scrollIntoView({block:"start",behavior:"instant"})');
   assert.equal((await auditState()).overflow,0,'Project outcomes fits the current viewport');
   results.push({scope,width,route:'project-outcomes',health:'passed',screenshot:await capture('project-outcomes-'+width)});

   for(const mode of ['missing-sources','unavailable-sources','unrecognized-source','duplicate-source','incorrect-source-total','non-positive-source']){
     projectOutcomesMode=mode;
     await click(refreshSelector);
     await until(hasMetric('projectsStarted',9)+'&&'+hasMetric('paidDeliveredJobs',3)+'&&'+hasMetric('repeatPaidClients',1)+
       '&&'+sourceSection+"?.textContent.includes('Saved request sources are unavailable.')&&"+sourceRows+'.length===0',
       'An absent, partial, or invalid source breakdown must not change confirmed outcomes ('+mode+')');
     assert.ok(await privateDiagnosticHidden(),'Unknown source values cannot enter the report');
   }
   for(const mode of ['older-server','malformed-paid']){
     projectOutcomesMode=mode;
     await click(refreshSelector);
     await until(hasMetric('projectsStarted',9)+'&&'+hasMetric('paidDeliveredJobs','Unavailable')+
       '&&'+hasMetric('repeatPaidClients','Unavailable'),
       'Unavailable paid evidence preserves results from '+mode+' responses');
     assert.ok(await privateDiagnosticHidden(),'Unexpected paid evidence does not enter the report');
     assert.ok(await evaluate('!'+sourceSection),'No source breakdown is visible without verified paid work');
   }
   projectOutcomesMode='current';
   await period(90);
   await until(hasMetric('projectsStarted',17)+'&&'+containsStatus('Some project outcomes are unavailable.'),
     'The ninety-day refresh keeps the verified outcomes while a source is unavailable');
   assert.ok(await evaluate(hasMetric('projectsDelivered',0)+'&&'+hasMetric('projectsInvoiced','Unavailable')+
     '&&'+hasMetric('projectsCollected','Unavailable')+'&&!'+missing),
     'A verified zero is distinct from unavailable invoices and payment evidence');
   assert.ok(await evaluate(hasMetric('paidDeliveredJobs','Unavailable')+'&&'+hasMetric('repeatPaidClients','Unavailable')),
     'Missing paid work evidence does not become zero or suppress the verified cohort');
   assert.equal(read().at(-1)?.projectOutcomesDays,90);
   assert.ok(await evaluate(rangeDate('2026-09-14')+'&&'+rangeDate('2026-12-12')),
     'The ninety-day window covers the full selected Chicago period');

   projectOutcomesMode='empty';
   const beforeEmpty=read().length;
   await click(refreshSelector);
   await until(resultText+'?.includes("No projects were recorded in this period.")','An empty cohort has its own verified state');
   assert.ok(await evaluate('!'+metric('projectsStarted')+'&&'+hasMetric('paidDeliveredJobs',0)+'&&'+hasMetric('repeatPaidClients',0)),
     'A verified empty cohort keeps the explicit zero paid work counts');
   assert.ok(await evaluate('!'+sourceSection),'A verified zero paid jobs does not add a source subsection');
   assert.equal(read().length,beforeEmpty+1,'Refresh fetches the selected period again');
   assert.equal(read().at(-1)?.projectOutcomesDays,90);

   projectOutcomesMode='historical-paid';
   await click(refreshSelector);
   await until(hasMetric('paidDeliveredJobs',3)+'&&'+hasMetric('repeatPaidClients',1),
     'Jobs recorded before the selected period can contribute paid work');
   assert.ok(await evaluate(resultText+'?.includes("No projects were recorded in this period.")'),
     'Paid work does not count as new project records');
   assert.equal(await evaluate(sourceRows+'.length'),3,'Historical paid work uses the same verified source breakdown');

   projectOutcomesMode='malformed';
   await click(refreshSelector);
   await until(containsStatus('Saved project outcomes are unavailable.'),'Malformed evidence is refused');
   assert.ok(await evaluate('!'+node('[data-cs-outcomes-metric]')),'Malformed evidence cannot leave previous metrics in the report');
   assert.ok(await privateDiagnosticHidden(),'Unexpected names, IDs, and amounts do not enter the Studio page');

   projectOutcomesMode='hold';
   await click(refreshSelector);
   for(let attempt=0;attempt<100&&!releaseProjectOutcomes;attempt++)await pause(30);
   assert.ok(releaseProjectOutcomes,'A ninety-day response can be delayed in flight');
   projectOutcomesMode='current';
   await period(30);
   await until(hasMetric('projectsStarted',9),'The new thirty-day period can complete before the earlier request');
   releaseProjectOutcomes();
   releaseProjectOutcomes=null;
   await pause(180);
   assert.ok(await evaluate(hasMetric('projectsStarted',9)+'&&'+hasMetric('paidDeliveredJobs',3)+'&&'+hasMetric('repeatPaidClients',1)),
     'A stale ninety-day response cannot overwrite the active cohort or paid work');

   projectOutcomesMode='denied';
   await click(refreshSelector);
   await until('!'+panel+'&&!'+node('[data-cs-outcomes-metric]')+'&&!'+sourceSection,
     'Loss of access removes the report and stale private outcomes');
   assert.ok(await privateDiagnosticHidden(),'A rejected response does not disclose its private diagnostic');
   assert.ok(read().length>=7&&read().every(call=>call.scopedProjectOutcomesRead&&call.method==='GET'),
     'Every outcomes request is an authorized selected-workspace read');

   const beforeSwitch=read().length;
   await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=phantomforce-internal-owner#page/business-projects'});
   await until('document.documentElement.dataset.activeNav==="business-projects"&&'+node('[data-console]')+
     '?.dataset.workspaceTenant==="phantomforce-internal"','The other workspace opened its own Projects');
   assert.ok(await evaluate('!'+panel+'&&!'+node('[data-cs-outcomes-metric]')),'Another workspace cannot see ChicagoShots outcomes');
   assert.equal(read().length,beforeSwitch,'The other workspace does not request ChicagoShots outcomes');
   assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }finally{
   releaseProjectOutcomes?.();
   releaseProjectOutcomes=null;
   projectOutcomesMode='current';
 }
}

async function auditBillingActivity(scope,width){
 const node=selector=>`document.querySelector(${JSON.stringify(selector)})`;
 const panel=node('[data-cs-billing-activity]');
 const currency=(code,key)=>`${node('[data-cs-billing-currency="'+code+'"] [data-cs-billing-'+key+']')}?.textContent`;
 const row=id=>node('[data-cs-billing-row="'+id+'"]');
 const click=selector=>evaluate(node(selector)+'.click()');
 const change=(selector,value,events)=>evaluate(`(() => {
   const field=${node(selector)};
   field.value=${JSON.stringify(value)};
   for(const type of ${JSON.stringify(events)})field.dispatchEvent(new Event(type,{bubbles:true}));
 })()`);
 const selectPeriod=value=>change('[data-cs-billing-period]',value,['change']);
 const enterDate=(name,date)=>change('[data-cs-billing-dates] [name="'+name+'"]',date,['input','change']);
 const query=(from,to,kind,page=1)=>({from,to,kind,page});
 const activityCalls=()=>calls.slice(before).filter(call=>call.path===billingActivityPath);
 const latestQuery=(expected,label)=>assert.deepEqual(activityCalls().at(-1)?.billingQuery,expected,label);
 const before=calls.length,beforeErrors=pageErrors.length;
 const billingRowsSelector='[data-cs-billing-row]';
 const reviewSelector='[data-cs-billing-missing-issue-review]';
 const nativeStatus=node('[data-invoice-status]');
 const nativeInvoice=id=>'[data-saved-invoice="'+id+'"]';
 const nativeRows="Array.from(document.querySelectorAll('[data-saved-invoice]'),row=>row.dataset.savedInvoice).sort()";
 const exactNativeRows=ids=>`JSON.stringify(${nativeRows})===${JSON.stringify(JSON.stringify(ids.slice().sort()))}`;
 billingActivityFixture=true;
 try{
   await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
   await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope});
   await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Studio did not render Billing activity');
   assert.ok(await evaluate(`new Date().getDate()===13&&!${panel}.open`),
     'The simulated browser is on Dec 13 and Billing activity begins collapsed');
   assert.equal(activityCalls().length,0,'Collapsed Billing activity does not preload a private financial report');

   if(!await evaluate("document.querySelector('.cs-studio-more')?.open"))await click('.cs-studio-more > summary');
   await until("document.querySelector('.cs-studio-more')?.open",'Studio did not open its finance tools');
   await click('[data-cs-billing-activity] > summary');
   const issuedUsd=currency('USD','issued'),receivedUsd=currency('USD','received');
   const issuedEur=currency('EUR','issued'),receivedEur=currency('EUR','received');
   await until(`${panel}.open&&${row(jobFinanceInvoiceId)}&&${issuedUsd}?.includes('287.00')&&
     ${issuedEur}?.includes('23.55')&&${receivedUsd}?.includes('50.00')&&${receivedEur}?.includes('12.50')&&
     ${currency('USD','spent')}?.includes('7.80')&&${currency('USD','net')}?.includes('42.20')&&
     ${currency('EUR','spent')}?.includes('30.12')&&${currency('EUR','net')}?.includes('17.62')&&
     ${currency('EUR','net')}?.trim().startsWith('-')&&${currency('GBP','issued')}?.includes('0.00')&&
     ${currency('GBP','received')}?.includes('0.00')&&${currency('GBP','spent')}?.includes('44.99')&&
     ${currency('GBP','net')}?.trim().startsWith('-')`,
     'ChicagoShots keeps billing, collections, spending, and positive or negative cash separate by currency, including currencies with spending only');
   latestQuery(query('2026-12-01','2026-12-12','issued'),'This month ends on the current Chicago date');
   if(width===1440){
     await click('[data-cs-billing-next]');
     await until(`${row('synthetic-billing-invoice-19')}&&!${row(jobFinanceInvoiceId)}`,
       'Page 2 must contain the remaining saved issuance row only');
     latestQuery(query('2026-12-01','2026-12-12','issued',2),'Pagination retains the selected date range and entry type');
     await click('[data-cs-billing-previous]');
     await until(row(jobFinanceInvoiceId),'Previous must restore page 1');
   }

   await selectPeriod('last-month');
   await until(`${row(billingPriorInvoiceId)}&&${issuedUsd}?.includes('72.00')&&${receivedUsd}?.includes('0.00')&&
     ${currency('USD','spent')}?.includes('0.00')&&${currency('USD','net')}?.includes('0.00')&&
     !${node('[data-cs-billing-currency=EUR]')}`,'Last month shows verified zero payments, spending, and cash alongside the saved November invoice');
   latestQuery(query('2026-11-01','2026-11-30','issued'),'Last month covers the full preceding Chicago month');
   await selectPeriod('this-month');
   await until(row(jobFinanceInvoiceId),'This month restores the December issued invoices');
   await click('[data-cs-billing-kind=received]');
   await until(`${row('synthetic-billing-prior-payment')}&&${row('synthetic-billing-eur-payment')}&&!${row(billingPriorInvoiceId)}`,
     'Payments received must include a December receipt for a November invoice without treating it as December issuance');
   latestQuery(query('2026-12-01','2026-12-12','received'),'The received view keeps the same verified period');

   billingPaymentsUnavailable=true;
   const requestsBeforeCustom=activityCalls().length;
   await selectPeriod('custom');
   await until(node('[data-cs-billing-dates] [name=from]'),'Selecting Custom exposes the native date inputs');
   await enterDate('from','2026-12-06');
   await enterDate('to','2026-12-09');
   assert.equal(activityCalls().length,requestsBeforeCustom,'Changing custom date fields does not request unsettled bounds');
   await click('[data-cs-billing-apply]');
   await until(`${issuedEur}?.includes('23.55')&&${receivedEur}?.includes('Unavailable')&&!${node(billingRowsSelector)}`,
     'When payment evidence cannot be verified, the report preserves the issued amount and does not display a zero or stale payment rows');
   latestQuery(query('2026-12-06','2026-12-09','received'),'Applying a custom range reads its exact inclusive dates');
   await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>{
     ${panel}.scrollIntoView({block:'start',behavior:'instant'});
     requestAnimationFrame(()=>requestAnimationFrame(resolve));
   }))`);
   await until(`(() => {
     const bounds=${panel}?.getBoundingClientRect();
     return bounds&&bounds.top>=0&&bounds.top<innerHeight/3&&bounds.bottom>bounds.top+200;
   })()`,'Billing activity must be visible in the viewport for its audit capture');
   assert.equal(await evaluate('document.documentElement.scrollWidth-innerWidth'),0,'Billing activity fits the viewport');
   results.push({scope,width,route:'chicagoshots',scenario:'billing-activity-partial',health:'passed',
     screenshot:await capture('billing-activity-partial-'+width)});

   billingPaymentsUnavailable=false;
   await click('[data-cs-billing-refresh]');
   await until(`${row('synthetic-billing-prior-payment')}&&${issuedUsd}?.includes('0.00')&&${receivedUsd}?.includes('50.00')`,
     'Refreshing the same dates replaces unavailable evidence and preserves verified zero issuance in USD');
   latestQuery(query('2026-12-06','2026-12-09','received'),'Refresh preserves the custom report period and view');
   const invoiceLink='[data-cs-billing-row=synthetic-billing-prior-payment] [data-cs-billing-invoice="'+billingPriorInvoiceId+'"]';
   const savedInvoice=node('[data-saved-invoice="'+billingPriorInvoiceId+'"]');
   const beforeInvoice=calls.length;
   await click(invoiceLink);
   await until(`location.hash==='#page/money'&&${savedInvoice}?.open&&${savedInvoice}.textContent.includes('INV-PRIOR')`,
     'The December payment opens the exact saved November invoice in Accounting');
   const scopedInvoiceReads=calls.slice(beforeInvoice).filter(call=>call.path==='/api/invoices');
   assert.ok(scopedInvoiceReads.some(call=>call.scopedInvoiceRead&&call.method==='GET'),
     'Opening a report invoice checks current workspace authority by reading the saved invoice');
   assert.ok(scopedInvoiceReads.every(call=>call.method==='GET'),'Inspecting a saved invoice does not modify it');
   await evaluate('history.back()');
   await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Back restores the Studio report entry');

   if(!await evaluate(`${panel}.open`))await click('[data-cs-billing-activity] > summary');
   await until(`${node(reviewSelector)}?.textContent.trim()==='Review invoices missing a date'`,
     'Billing activity offers a review for previously issued invoices with no known date');
   const beforeReview=calls.length;
   await click(reviewSelector);
   await until(`location.hash==='#page/money'&&${nativeStatus}?.value==='missing-issue-date'&&
     ${exactNativeRows([historicalSentId,historicalPaidId])}&&document.activeElement===${nativeStatus}`,
     'Review opens and focuses the native filter with only the two eligible Sent and Paid invoices');
   assert.ok(calls.slice(beforeReview).some(call=>call.path==='/api/invoices'&&call.scopedInvoiceRead&&call.method==='GET'),
     'Opening the review reads the saved invoices under the current workspace authority');
   await change('[data-invoice-search]','INV-LEGACY-PAID',['input']);
   await until(exactNativeRows([historicalPaidId]),'Search combines with the missing issue date filter');
   await change('[data-invoice-search]','',['input']);
   await until(exactNativeRows([historicalSentId,historicalPaidId]),'Clearing search keeps the filter selected');

   const beforeDates=calls.length;
   const expectedRequests=[];
   for(const [id,number,originalStatus] of [
     [historicalSentId,'INV-SYNTHETIC','Sent'],
     [historicalPaidId,'INV-LEGACY-PAID','Paid'],
   ]){
     const invoiceSelector=nativeInvoice(id);
     const openSelector=invoiceSelector+' [data-act=invoice-issue-open]';
     const editorSelector=invoiceSelector+' [data-finance-invoice-issue-form][data-issuance-mode=historical]';
     const dateSelector=editorSelector+' [name=issuedOn]';
     const submitSelector=editorSelector+' button[type=submit]';
     await click(invoiceSelector+' > summary');
     await until(`${node(invoiceSelector)}.open&&${node(openSelector)}?.textContent.trim()==='Record issue date'&&
       ${node(invoiceSelector+' > summary')}.textContent.includes(${JSON.stringify(originalStatus)})`,
       'Only the exact saved invoice opens with its original status and a historical action');
     await click(openSelector);
     await until(node(dateSelector),'The historical issue date action opens a native date field');
     assert.deepEqual(await evaluate(`(() => {
       const field=${node(dateSelector)};
       return {value:field.value,required:field.required,max:field.max,focused:document.activeElement===field};
     })()`),{value:'',required:true,max:billingToday,focused:true},
       'The historical issue date starts blank and focused, and permits dates through today in Chicago');
     const countWrites=()=>calls.slice(beforeDates).filter(call=>call.method==='POST'&&call.path.endsWith('/issue')).length;
     assert.equal(countWrites(),expectedRequests.length,'Inspecting the invoice and opening the date field do not submit a write');
     await change(dateSelector,'2026-12-13',['input','change']);
     assert.ok(await evaluate(`${node(dateSelector)}.validity.rangeOverflow`),'The next Chicago business date is rejected');
     await click(submitSelector);
     assert.equal(countWrites(),expectedRequests.length,'Submitting a future date does not issue a request');
     const issuedOn=historicalBillingDates.get(id);
     await change(dateSelector,issuedOn,['input','change']);
     if(id===historicalSentId){
       await evaluate(`${node(editorSelector)}.scrollIntoView({block:'center',behavior:'instant'})`);
       assert.equal(await evaluate('document.documentElement.scrollWidth-innerWidth'),0,'Historical issue date form fits the viewport');
       results.push({scope,width,route:'money',scenario:'record-historical-issue-date',health:'passed',
         screenshot:await capture('record-historical-issue-date-'+width)});
     }
     const interrupted=id===historicalSentId&&width===390;
     interruptHistoricalBillingSave=interrupted;
     await click(submitSelector);
     if(interrupted){
       await until(`${node(dateSelector)}?.disabled&&${node(dateSelector)}.value===${JSON.stringify(issuedOn)}&&
         !${node(submitSelector)}?.disabled&&${node(editorSelector+' [role=alert]')}`,
         'An interrupted save keeps the original date and offers a deliberate retry');
       assert.equal(countWrites(),expectedRequests.length+1,'An interrupted acknowledgement does not automatically resend');
       await click(submitSelector);
       expectedRequests.push([id,'synthetic-historical-date-unconfirmed'],[id,'synthetic-historical-date-replay']);
     }else{
       expectedRequests.push([id,'synthetic-historical-date-saved']);
     }
     const expectedNotice='Issue date recorded for '+number+' · '+issuedOn;
     await until(`!${node(invoiceSelector)}&&document.activeElement===${nativeStatus}&&
       ${node('[data-saved-invoices] [role=status]')}?.textContent.includes(${JSON.stringify(expectedNotice)})`,
       'Verified historical saves remove the invoice from the missing-date filter and announce the saved date');
   }
   await until(exactNativeRows([]),'The missing date worklist empties after both dates are verified');
   assert.deepEqual(calls.slice(beforeDates).filter(call=>call.path.startsWith('/api/invoices')&&call.method!=='GET')
     .map(call=>[call.path.split('/')[3],call.fixture]),expectedRequests,
     'Only the two explicit historical issues and the exact interrupted retry write to the synthetic invoice API');
   await evaluate('history.back()');
   await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Back returns to Studio after recording both dates');
   if(!await evaluate(`${panel}.open`))await click('[data-cs-billing-activity] > summary');
   await until(`${node('[data-cs-billing-refresh]')}&&!${node('[data-cs-billing-refresh]')}.disabled&&${node('[data-cs-billing-currency]')}`,
     'Studio reads the updated billing activity');
   await selectPeriod('last-month');
   const historicalDate=id=>`${row(id)}?.querySelector('.cs-billing-record-date time')?.dateTime===${JSON.stringify(historicalBillingDates.get(id))}`;
   await until(`${historicalDate(historicalSentId)}&&${historicalDate(historicalPaidId)}&&
     ${issuedUsd}?.includes('241.05')&&${receivedUsd}?.includes('0.00')&&!${node(reviewSelector)}`,
     'November now includes both actual issue dates, original amounts, and unchanged collections, with no missing-date shortcut');
   latestQuery(query('2026-11-01','2026-11-30','issued'),'Historical dates appear in the Chicago month of issuance');
   await click('[data-cs-billing-row="'+historicalPaidId+'"] [data-cs-billing-invoice]');
   await until(`location.hash==='#page/money'&&${node(nativeInvoice(historicalPaidId))}?.open&&
     ${node(nativeInvoice(historicalPaidId)+' > summary')}?.textContent.includes('Paid')&&
     ${node(nativeInvoice(historicalPaidId)+' [data-invoice-issued-on]')}?.dateTime==='2026-11-16'&&
     ${node(nativeInvoice(historicalPaidId))}.textContent.includes('Invoice date 2026-12-01 · Due 2026-12-09')`,
     'Opening the reported invoice verifies that it is still Paid with its original document and due dates');
   await evaluate('history.back()');
   await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Back restores the Studio report after checking the saved invoice');

   const spentTab='[data-cs-billing-kind=spent]';
   const expenseLink='[data-cs-billing-expense="'+billingEuroExpenseId+'"]';
   const nativeExpense=node('[data-finance-transaction="'+billingEuroExpenseId+'"]');
   const currencySelect=node('[data-finance-currency]');
   const refresh=()=>click('[data-cs-billing-refresh]');
   const openSpending=async()=>{
     if(!await evaluate("document.querySelector('.cs-studio-more')?.open"))await click('.cs-studio-more > summary');
     if(!await evaluate(`${panel}.open`))await click('[data-cs-billing-activity] > summary');
     if(await evaluate(`${node('[data-cs-billing-period]')}.value!=='this-month'`))await selectPeriod('this-month');
     await click(spentTab);
     await until(`${node(spentTab)}.getAttribute('aria-pressed')==='true'&&${node(expenseLink)}`,
       'Recorded spending shows the exact saved EUR transaction');
   };
   await openSpending();
   latestQuery(query('2026-12-01','2026-12-12','spent'),'The spending tab reads the same Chicago date range');
   await until(`${row(billingEuroExpenseId)}?.textContent.includes(${JSON.stringify(billingEuroExpenseDescription)})&&
     ${row(billingEuroExpenseId)}.textContent.includes('Equipment')&&
     ${row(billingEuroExpenseId)}.querySelector('time')?.dateTime==='2026-12-01'&&
     ${row(billingEuroExpenseId)}.textContent.includes('30.12')&&
     !${row(billingEuroInvoiceId)}&&!${row('synthetic-billing-prior-payment')}`,
     'Spending lists saved expenses with their original date and category');
   await evaluate(`${panel}.scrollIntoView({block:'start',behavior:'instant'})`);
   await until(`${panel}.getBoundingClientRect().top<innerHeight/3&&
     ${node(spentTab)}.getBoundingClientRect().bottom>0`,'The spending report is visible for its audit capture');
   assert.equal(await evaluate('document.documentElement.scrollWidth-innerWidth'),0,'Spending fits the viewport');
   results.push({scope,width,route:'chicagoshots',scenario:'billing-spending',health:'passed',
     screenshot:await capture('billing-spending-'+width)});

   billingInvoicesUnavailable=true;
   await refresh();
   await until(`${row(billingEuroExpenseId)}&&${issuedEur}?.includes('Unavailable')&&${receivedEur}?.includes('Unavailable')&&
     ${currency('EUR','spent')}?.includes('30.12')&&${currency('EUR','net')}?.includes('Unavailable')&&!${node(reviewSelector)}`,
     'Verified spending remains available when the invoices source fails');
   billingInvoicesUnavailable=false;
   billingExpensesUnavailable=true;
   await refresh();
   await until(`${issuedEur}?.includes('23.55')&&${receivedEur}?.includes('12.50')&&
     ${currency('EUR','spent')}?.includes('Unavailable')&&${currency('EUR','net')}?.includes('Unavailable')&&
     !${node(billingRowsSelector)}`,'Missing spending makes net unavailable and clears any previous expense rows');
   billingExpensesUnavailable=false;
   billingMalformedNet=true;
   await refresh();
   await until(`${node('[data-cs-billing-status]')}?.textContent.includes('could not be verified')&&
     !${node(billingRowsSelector)}&&!${node('[data-cs-billing-currency]')}`,
     'A malformed net is rejected without retaining previous report amounts or rows');
   billingMalformedNet=false;
   await refresh();
   await until(node(expenseLink),'Refreshing restores verified spending');

   const beforeExpense=calls.length;
   await click(expenseLink);
   const nativeReceipt=node('[data-finance-transaction="'+billingEuroExpenseId+'"] [data-finance-receipt-reference]');
   await until(`location.hash==='#page/money'&&${nativeExpense}&&document.activeElement===${nativeExpense}&&
     ${currencySelect}?.value==='EUR'&&${nativeReceipt}?.textContent.includes(${JSON.stringify(billingExpenseReceiptReference)})&&
     ${nativeExpense}.textContent.includes('30.12')&&${node('[data-act=tx-prev]')}?.disabled===false`,
     'Opening spending focuses the exact EUR expense and receipt, even though the native record is on page two');
   let ledgerRequests=calls.slice(beforeExpense).filter(call=>call.path==='/api/finance/ledger');
   assert.ok(ledgerRequests.some(call=>call.scopedBillingLedgerRead),'Opening a spending row verifies a fresh scoped ledger');
   assert.ok(ledgerRequests.every(call=>call.method==='GET'),'Opening spending makes read-only ledger requests');
   await evaluate('history.back()');
   await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Back returns to Studio after opening the native expense');

   if(width===1440){
     await openSpending();
     const beforeChanged=calls.length;
     billingChangedExpense=true;
     await click(expenseLink);
     const expenseNotice=node('[data-finance-expense-review-notice]');
     await until(`location.hash==='#page/money'&&${expenseNotice}?.textContent.includes('expense changed')&&
       !document.activeElement?.matches('[data-finance-transaction]')`,
       'A changed expense is refused after a fresh read without focusing any other transaction');
     ledgerRequests=calls.slice(beforeChanged).filter(call=>call.path==='/api/finance/ledger');
     assert.ok(ledgerRequests.some(call=>call.scopedBillingLedgerRead),'Changed spending is rejected from current evidence');
     assert.ok(ledgerRequests.every(call=>call.method==='GET'),'Rejecting changed spending never writes');
     billingChangedExpense=false;
     await evaluate('history.back()');
     await until(`location.hash==='#page/chicagoshots'&&${panel}`,'Back restores Studio after rejecting changed spending');
   }

   if(width===1440){
     if(!await evaluate(`${panel}.open`))await click('[data-cs-billing-activity] > summary');
     await until(node('[data-cs-billing-currency]'),'Saved totals appear before testing access loss');
     billingActivityDenied=true;
     await click('[data-cs-billing-refresh]');
     await until(`!${panel}&&!${node('[data-cs-billing-currency]')}&&!${node(billingRowsSelector)}`,
       'A denied read must remove the report and every previous row and subtotal');
     assert.ok(await evaluate(`!document.body.textContent.includes('synthetic_private_billing_diagnostic')`),
       'The private failed-read diagnostic stays out of Studio');
   }
   assert.ok(activityCalls().length>0&&activityCalls().every(call=>call.scopedBillingRead&&call.method==='GET'),
     'The report only makes signed workspace-scoped reads');
   assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }finally{
   billingActivityFixture=false;
   billingPaymentsUnavailable=false;
   billingActivityDenied=false;
   billingInvoicesUnavailable=false;
   billingExpensesUnavailable=false;
   billingMalformedNet=false;
   billingChangedExpense=false;
   interruptHistoricalBillingSave=false;
   historicalBillingWrites.clear();
 }
}

async function auditOpenReceivables(scope,width){
 const node=selector=>`document.querySelector(${JSON.stringify(selector)})`;
 const aging=node('[data-invoice-aging]');
 const status=node('[data-invoice-status]');
 const age=node('[data-invoice-age]');
 const search=node('[data-invoice-search]');
 const row=id=>node('[data-saved-invoice="'+id+'"]');
 const balance=id=>`${row(id)}?.querySelector('[data-invoice-open-balance]')?.textContent`;
 const rows="Array.from(document.querySelectorAll('[data-saved-invoice]'),row=>row.dataset.savedInvoice)";
 const listIs=ids=>`JSON.stringify(${rows})===${JSON.stringify(JSON.stringify(ids))}`;
 const click=selector=>evaluate(node(selector)+'.click()');
 const change=(control,value,type='change')=>evaluate(`(() => {
   const field=${control};
   field.value=${JSON.stringify(value)};
   field.dispatchEvent(new Event(${JSON.stringify(type)},{bubbles:true}));
 })()`);
 const studioShortcut='[data-cs-open-invoice-balances]';
 const studio=`location.hash==='#page/chicagoshots'&&${node(studioShortcut)}`;
 const openRoute=`location.hash==='#page/money'&&${status}?.value==='open-balance'`;
 const refresh=()=>click('[data-act=invoice-overdue-refresh]');
 const initialIds=receivablesRows.map(row=>row.id);
 const matchesAmount=(value,currency,amount)=>new RegExp(currency+'\\s*'+amount.replace('.','\\.'),'u').test(value||'');
 const hasTotals=(usd,eur)=>`(() => {
   const text=${aging}?.querySelector('.finance-panel-head strong')?.textContent.replace(/\\s+/g,' ');
   return text?.includes('USD ${usd}')&&text.includes('EUR ${eur}');
 })()`;
 const originalTotals=hasTotals('96.77','132.65');

 receivablesFixture={version:2,empty:false};
 overdueLedgerFault=width===390;
 try{
   await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/New_York'});
   await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope});
   await until(studio,'Studio did not render its Open balances shortcut');
   const before=calls.length,beforeErrors=pageErrors.length;
   await click(studioShortcut);
   await until(openRoute,'Studio did not open Accounting with the Open balance filter selected');
   if(overdueLedgerFault){
     const unavailable=node('[data-invoice-open-status][role=alert]');
     await until(`${unavailable}?.textContent.includes('could not be verified')`,
       'Failed payment evidence must leave open balances unavailable');
     assert.ok(await evaluate(`!${aging}&&${rows}.length===0`),
       'Unverified records show neither aging totals nor invoice rows');
     await until(`document.activeElement===${status}`,'An unavailable worklist still focuses the native invoice filter');
     overdueLedgerFault=false;
     await refresh();
   }
   await until(`${openRoute}&&${originalTotals}&&${listIs(initialIds)}`,
     'Open balances should include future and due-today invoices, ordered by due date and excluding covered, paid, draft and void invoices');
   await until(`document.activeElement===${status}`,'Open balances focuses the native invoice filter');
   const bandText=await evaluate(`Object.fromEntries(Array.from(${aging}.querySelectorAll('[data-invoice-age-band]'),
     band=>[band.dataset.invoiceAgeBand,band.textContent]))`);
   for(const [band,amounts] of [
     ['current',[['USD','12.00'],['EUR','18.20']]],
     ['late-1-30',[['USD','7.77'],['EUR','91.00']]],
     ['late-31-60',[['EUR','23.45']]],
     ['late-61-90',[['USD','22.00']]],
     ['late-91',[['USD','55.00']]],
   ]){
     for(const [currency,amount] of amounts)assert.ok(matchesAmount(bandText[band],currency,amount),
       band+' contains its exact '+currency+' amount');
   }
   assert.ok(await evaluate(`${row('receivable-today')}?.querySelector('summary')?.textContent.includes('Due today')&&
      ${row('receivable-future')}?.querySelector('summary')?.textContent.includes('Due 2026-12-19')`),
     'Due today differs from a future due date using the Chicago reporting date');
   assert.ok(matchesAmount(await evaluate(balance('receivable-legacy')),'USD','55.00'),
     'A legacy sent invoice uses its recorded due date and deducts its matched amount');
   await evaluate(`${aging}.scrollIntoView({block:'start',behavior:'instant'})`);
   assert.equal(await evaluate('document.documentElement.scrollWidth-innerWidth'),0,'Open balances fits the viewport');
   results.push({scope,width,route:'accounting-open-balances',health:'passed',
     screenshot:await capture('accounting-open-balances-'+width)});

   await change(age,'late-1-30');
   await until(listIs(['receivable-30-eur','receivable-30-usd']),'Aging filter includes only the selected age band');
   await change(search,'AR-30-EUR','input');
   await until(`${listIs(['receivable-30-eur'])}&&${originalTotals}`,
     'Search narrows the age-filtered worklist while the labeled all-open totals stay fixed');
   await change(age,'current');
   await until(`${rows}.length===0&&${originalTotals}`,'An empty filtered worklist is distinct from zero open balances');
   await change(search,'','input');
   await until(listIs(['receivable-today','receivable-future']),'The current age band includes due today and future rows');
   await change(age,'all');
   await change(search,'Synthetic Legacy Sports Club','input');
   await until(listIs(['receivable-legacy']),'The open balances list can search the saved client company');
   await evaluate(`${row('receivable-legacy')}.querySelector('summary').click()`);
   await until(`${row('receivable-legacy')}?.open&&${row('receivable-legacy')}?.querySelector('[data-act=invoice-record-payment]')`,
     'The matching saved invoice has its existing Record payment action');
   await click('[data-saved-invoice=receivable-legacy] [data-act=invoice-record-payment]');
   await until(`${row('receivable-legacy')}?.querySelector('[data-invoice-record-payment-form]')?.dataset.id==='receivable-legacy'`,
     'Record payment opens the form on the exact saved invoice');
   assert.ok(await evaluate(`${row('receivable-legacy')}.querySelector('[data-invoice-matched-amount]')?.textContent.includes('45.00')&&
     ${row('receivable-legacy')}.querySelector('#invoice-record-payment-balance')?.textContent.includes('55.00')&&
     !${row('receivable-legacy')}.textContent.includes('Synthetic later match')`),
     'The expanded payment evidence and correction limit use the same Chicago cutoff as the open balance');
   await click('[data-saved-invoice=receivable-legacy] [data-act=invoice-record-payment-cancel]');
   await change(search,'','input');

   receivablesFixture={version:3,empty:false};
   await refresh();
   await until(`${hasTotals('54.77','132.65')}&&${listIs(initialIds.filter(id=>id!=='receivable-today'))}`,
     'An authoritative ledger refresh removes a fully covered invoice and updates mixed currency totals');
   assert.ok(matchesAmount(await evaluate(balance('receivable-legacy')),'USD','25.00'),
     'An updated payment changes the exact original saved invoice balance');
   receivablesFixture={version:4,empty:true};
   await refresh();
   await until(`${aging}?.textContent.includes('No open balances')&&${rows}.length===0&&!${node('[data-invoice-open-status]')}`,
     'A verified empty receivables list reports no open balances');
   await evaluate('history.back()');
   await until(studio,'Back from Open balances did not restore Studio');
   const relevant=calls.slice(before).filter(call=>/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path));
   assert.ok(relevant.some(call=>call.scopedInvoiceRead)&&relevant.some(call=>call.scopedOverdueRead)&&
     relevant.every(call=>['GET','HEAD'].includes(call.method)),
     'Open balances uses verified scoped reads and Cancel never writes an Accounting record');
   assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0,'Open balances has no browser exceptions');
 }finally{
   receivablesFixture=null;
   overdueLedgerFault=false;
 }
}

async function exercise(route,name) {
 const output=[];
 for(const [index,selector]of(actionSelectors[route]||[]).entries()){
  const control=await evaluate('(()=>{'+visibleCode+'const e=document.querySelector('+JSON.stringify(selector)+');return e&&visible(e)?{disabled:e.disabled||e.getAttribute("aria-disabled")==="true",text:e.textContent.trim()}:null})()');
  if(!control){output.push({selector,result:'not-available-in-current-state'});continue;}
  if(control.disabled){output.push({selector,result:'disabled-by-current-state',label:control.text});continue;}
  const before=await auditState(),beforeCalls=calls.length,beforeErrors=pageErrors.length;await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');await pause(450);await until("!document.querySelector('.app-main[aria-busy=true]')&&!!document.querySelector('[data-console]')?.textContent.trim()",'Action did not finish its route transition');const after=await auditState(),requests=calls.slice(beforeCalls),exceptions=pageErrors.slice(beforeErrors),changed=before.text!==after.text||before.active!==after.active;
  const forms=await evaluate('(()=>{'+visibleCode+'return [...document.querySelectorAll("[data-console] form")].filter(visible).map(f=>({fields:[...f.elements].filter(visible).map(e=>e.name||e.placeholder||e.getAttribute("aria-label")||e.tagName)}));})()');
  output.push({selector,label:control.text,result:exceptions.some(e=>!e.console)?'exception':after.bodyLength<60?'blank-after-action':changed?forms.length?'form-or-workspace-opened':'content-changed':requests.length?'source-read-result-unchanged':'no-visible-change',forms,requests,exceptions,screenshot:await capture(name+'-action-'+(index+1)),after:{active:after.active,page:after.page,heading:after.heading,text:after.text,overflow:after.overflow}});
 }
 return output;
}
async function auditState(){return evaluate('(()=>{'+visibleCode+"const root=document.querySelector('[data-console]'),page=root?.querySelector('[data-workspace-page-body]')||root;return{active:document.documentElement.dataset.activeNav,page:root?.dataset.pageWs||root?.dataset.consoleView||'',bodyLength:page?.textContent.trim().length||0,heading:[...(page?.querySelectorAll('h1,h2,h3')||[])].filter(visible).map(e=>e.textContent.trim()).slice(0,16),text:page?.textContent.trim().replace(/\\s+/g,' ').slice(0,10000)||'',alerts:[...(page?.querySelectorAll('[role=alert]')||[])].filter(visible).map(e=>e.textContent.trim()),busy:[...(page?.querySelectorAll('[aria-busy=true]')||[])].filter(visible).map(e=>e.tagName+':'+e.className),overflow:document.documentElement.scrollWidth-innerWidth,transitionError:document.querySelector('[data-workspace-transition]')?.textContent||'',controls:[...(page?.querySelectorAll('button,a[href],input,select,textarea')||[])].filter(visible).map(e=>({tag:e.tagName,text:(e.textContent.trim()||e.getAttribute('aria-label')||e.placeholder||e.name||'').slice(0,100),type:e.type,disabled:e.disabled===true,href:e.getAttribute('href'),data:{...e.dataset}})).slice(0,180)};})()");}
try{
 const profile=path.join(artifacts,'browser-profile');mkdirSync(profile);browser=spawn(chromePath,['--headless=new','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+profile,'--disable-gpu','--disable-extensions','--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','about:blank'],{windowsHide:true,stdio:'ignore'});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await pause(80);assert.ok(existsSync(portFile));const debug='http://127.0.0.1:'+readFileSync(portFile,'utf8').split('\n')[0],target=await fetch(debug+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());cdp=connect(target.webSocketDebuggerUrl);await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 const seed="(()=>{if(location.pathname!=='/app/index.html')return;const key=new URLSearchParams(location.search).get('auditScope'),scope="+JSON.stringify(auditScopes)+".find(s=>s.key===key);if(!scope)return;localStorage.clear();sessionStorage.clear();localStorage.setItem('pf.session.v3',JSON.stringify({role:'admin',name:'Isolated audit owner',label:'Synthetic workspace audit',ws:scope.tenant,sessionId:'synthetic-'+key,database:true,orgId:scope.tenant,orgRole:scope.orgRole||'owner',workspaceProfile:'business',businessProfile:scope.profile,isSuperAdmin:scope.operator,canManageAccess:scope.operator,memberships:[{orgId:scope.tenant,orgName:scope.operator?'PhantomForce':'ChicagoShots',role:scope.orgRole||'owner'}]}));sessionStorage.setItem('pf.live.sessionToken.v1','synthetic-'+key);window.__auditPrompts=[];window.prompt=message=>{__auditPrompts.push(String(message));return null};window.confirm=()=>false;window.open=()=>null;const realFetch=window.fetch.bind(window);window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);if(url.origin!==location.origin)return Promise.resolve(new Response('{\"ok\":false}',{status:503,headers:{'content-type':'application/json'}}));return realFetch(input,init)};})();";
 await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:seed+((studioSchedule||operatingOverview||projectCalendarHandoff||calendarProjectDraft||projectAccountingRoundTrip||unbilledWorkQueue||documentInvoiceReview||invoiceCompletedWork||historicalInvoiceClient||verifiedPaidInvoices||chicagoInvoiceReminder||chicagoQuotes||chicagoQuoteFollowups||studioQuoteFollowups)?`;(()=>{
   const RealDate=window.Date, instant=RealDate.parse(${JSON.stringify(studioSchedule?scheduleClock:(projectCalendarHandoff||calendarProjectDraft)?handoffClock:'2026-12-13T05:30:00.000Z')});
   window.Date=new Proxy(RealDate,{
     apply:()=>new RealDate(instant).toString(),
     construct:(DateClass,argumentsList,target)=>Reflect.construct(DateClass,argumentsList.length?argumentsList:[instant],target),
     get:(DateClass,key)=>key==='now'?()=>instant:Reflect.get(DateClass,key),
   });
 })()`:"")});
 if(studioSchedule)for(const width of[390,1440]){
  const beforeCalls=calls.length,beforeErrors=pageErrors.length;
  const panel="document.querySelector('[data-cs-schedule]')";
  const day=date=>`document.querySelector('[data-cs-schedule-day="${date}"]')`;
  const source=name=>`document.querySelector('[data-cs-schedule-status="${name}"]')`;
  const settled="document.querySelector('[data-cs-schedule-refresh]:not(:disabled)')";
  const ready=`${settled}&&${panel}?.textContent.includes('Fifth day late review')&&${panel}?.textContent.includes('Task due on fifth day')`;
  const refresh=()=>evaluate("document.querySelector('[data-cs-schedule-refresh]').click()");
  nativeCalendarOpened=false;
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=chicagoshots-owner'});
  await until(ready,'Studio did not load its native Google events and Tasks summary');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-cs-schedule-day]')].map(day=>day.dataset.csScheduleDay)"),populatedScheduleDays);
  assert.ok(await evaluate(`${day(scheduleToday)}.textContent.includes('Ongoing shoot at window start')&&
    ${day(scheduleToday)}.textContent.includes('Task due today')&&
    ${day('2026-11-01')}.textContent.includes('Timed Sunday edit')&&
    ${day('2026-11-01')}.textContent.includes('10:30')&&
    ${day('2026-11-04')}.textContent.includes('All-day fifth day shoot')&&
    ${day('2026-11-04')}.textContent.includes('Fifth day late review')&&
    ${panel}.querySelector('[data-cs-schedule-event=ongoing]').hasAttribute('data-cs-schedule-ongoing')&&
    ${panel}.querySelector('[data-cs-schedule-event=fifth-day]').textContent.includes('All day')&&
    !${panel}.textContent.includes('Outside')&&!${panel}.textContent.includes('Task beyond five dates')`),
  'Chicago day grouping includes ongoing and fifth-day events and Tasks, excluding either outside midnight');
  assert.equal(await evaluate("document.documentElement.scrollWidth-innerWidth"),0,'Studio schedule fits the viewport');
  const screenshot=await capture('studio-schedule-'+width);
  if(width===390){
    scheduleEventsFault=503;
    await refresh();
    await until(`${settled}&&${source('events')}?.dataset.state==='unavailable'&&${panel}?.textContent.includes('Task survives event outage')`,
      'An events outage must leave the independent, current Google Tasks visible');
    assert.ok(await evaluate(`!${panel}.textContent.includes('synthetic_private_events_diagnostic')`));
    assert.ok(calls.slice(beforeCalls).some(call=>call.path===calendarPath+'/due-tasks'&&call.method==='GET'&&call.refresh==='1'),
      'Explicit Studio refresh checks Google Tasks through the existing refresh read');
    scheduleEventsFault=0;
    await refresh();await until(ready,'Refresh did not recover the events source after its outage');
    scheduleTaskConsentRequired=true;
    await refresh();
    await until(`${settled}&&${source('tasks')}?.dataset.state==='tasks_permission_required'&&
      ${panel}.querySelector('[data-cs-schedule-event]')&&!${panel}.querySelector('[data-cs-schedule-task]')`,
      'A Google Tasks consent requirement belongs to Tasks and preserves the authorized events');
    scheduleTaskConsentRequired=false;
    scheduleTasksFault=403;
    await refresh();
    await until(`${settled}&&${source('tasks')}?.dataset.state==='denied'&&!${panel}.querySelector('[data-cs-schedule-event],[data-cs-schedule-task]')`,
      'A source permissions denial must clear both private schedules immediately');
    assert.ok(await evaluate(`document.querySelector('.cs-operations')&&!${panel}.textContent.includes('synthetic_private_tasks_diagnostic')`));
    scheduleTasksFault=0;
    holdScheduleRecovery=true;
    await refresh();
    for(let i=0;i<120&&!releaseScheduleEvents&&!releaseScheduleTasks;i++)await pause(20);
    assert.ok(releaseScheduleEvents||releaseScheduleTasks,'An explicit retry rechecks the sources after an access denial');
    assert.ok(await evaluate(`!${panel}.querySelector('[data-cs-schedule-event],[data-cs-schedule-task]')`),
      'Access recovery does not render previous manager data while current reads are held');
    holdScheduleRecovery=false;
    releaseScheduleEvents?.();releaseScheduleEvents=null;
    releaseScheduleTasks?.();releaseScheduleTasks=null;
    await until(ready,'An authorized retry did not restore the schedule after a denial');
    nativeCalendarOpened=true;
    await evaluate("document.querySelector('[data-cs-schedule-calendar]').click()");
    await until("location.hash==='#page/business-calendar'&&document.querySelector('[data-business-hub]')",
      'Studio Calendar action did not open the native Calendar');
    await evaluate("history.back()");
    await until(`location.hash==='#page/chicagoshots'&&${ready}`,'Back from Calendar did not restore the Studio schedule');
    nativeCalendarOpened=false;
  }
  holdScheduleEvents=true;
  await refresh();
  for(let i=0;i<120&&!releaseScheduleEvents;i++)await pause(20);
  assert.equal(typeof releaseScheduleEvents,'function','The synthetic Calendar read must be in flight before changing scope');
  await evaluate(`(async()=>{
    const {ctx,session}=await import('/app/js/store.js?v='+window.PHANTOM_BUILD);
    const next={...ctx.session,sessionId:'synthetic-rotated-session',userId:'synthetic-rotated-user'};
    if(${width}!==390){
      window.dispatchEvent(new Event('pf:business-switch-start'));
      next.orgId=next.ws='phantomforce-internal';
    }
    ctx.session=next;
    session.set({...next,token:${JSON.stringify(width===390?'synthetic-chicagoshots-owner-rotated':'synthetic-phantomforce-internal-owner')}});
  })()`);
  const noPriorSchedule=`!${panel}?.textContent.includes('Late private schedule response')&&
    !${panel}?.textContent.includes('Task due on fifth day')`;
  assert.ok(await evaluate(noPriorSchedule),'Scope change clears prior manager data before the delayed response');
  releaseScheduleEvents();releaseScheduleEvents=null;
  await pause(120);
  assert.ok(await evaluate(noPriorSchedule),'A prior account or business cannot repopulate Studio after scope changes');
  const requests=calls.slice(beforeCalls);
  assert.ok(requests.filter(call=>!['GET','HEAD'].includes(call.method)).every(call=>call.path===calendarPath+'/events'&&
    call.method==='POST'&&call.fixture==='synthetic-calendar-read'),'Schedule uses only native reads and never calls event, OAuth or task mutations');
  assert.ok(requests.filter(call=>call.path.startsWith(calendarPath)).every(call=>call.scopedManagerRead),
    'Calendar and Tasks requests carry the exact scoped manager identity');
  assert.ok(requests.some(call=>call.path===calendarPath+'/events'&&JSON.stringify(call.range)===JSON.stringify(scheduleRange)),
    'Studio reads the exact five-day native Calendar range across the Chicago clock change');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:'chicagoshots-owner',width,route:'studio-schedule',health:'passed',screenshot});
 }
 if(jobAccountingExport)for(const width of [390,1440]){
  const scope='chicagoshots-owner',beforeErrors=pageErrors.length;
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  const projectButton='[data-select-business-record="'+jobFinanceProjectId+'"]';
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/business-projects'});
  await until("location.hash==='#page/business-projects'&&document.querySelector("+JSON.stringify(projectButton)+")",
    'Projects must show the exact saved job before testing its Accounting archive');
  await click(projectButton);
  await until("document.querySelector('[data-project-finance]')?.textContent.includes('INV-JOB-105')&&" +
    "document.querySelector('[data-project-finance-export]:not(:disabled)')",
    'The exact job must load native financial evidence and its private export action');
  await auditProjectArchive(scope,width,click);
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(operatingOverview&&!openReceivables&&!billingActivity&&!projectOutcomes&&!jobAccountingExport)for(const width of[390,1440]){
  const scope='chicagoshots-owner',beforeErrors=pageErrors.length,beforeJobReport=calls.length;
  multipleProjectDrafts=width===1440;
  websiteMetricsMode='full';
  websiteRequestSummaryMode='new';
  dueDeliveryFeed='ready';
  dueDeliveryWrongParent=false;
  clientDeliverySource='ready';
  nativeClientDeliveryDrift=null;
  const projectDraftChooser='[data-project-invoice-handoff]';
  const invoiceComposer='[data-invoice-composer]';
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  const boundComposer=(projectId,title)=>`(() => {
    const project = document.querySelector('${invoiceComposer} [name="projectId"]');
    return location.hash==='#page/money' && project?.value===${JSON.stringify(projectId)} &&
      project.disabled && project.options.length===1 && project.options[0].textContent===${JSON.stringify(title)} &&
      !document.querySelector('${projectDraftChooser}');
  })()`;
  const noInvoiceWrite=before=>calls.slice(before).every(call=>!/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path) ||
    ['GET','HEAD'].includes(call.method));
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope});
  await until("location.hash==='#page/chicagoshots'&&document.querySelector('.cs-growth-card')?.innerText.includes('+20%')&&document.querySelector('.cs-site-panel')?.innerText.includes('123')&&document.querySelector('.cs-metrics')?.innerText.includes('Completed work')&&document.querySelector('.cs-metrics')?.innerText.includes('22')",'Studio Home did not load its scoped source summaries');
  await evaluate("document.querySelector('.cs-site-details').open=true");
  const websiteSourceText = await evaluate("document.querySelector('.cs-site-sources')?.innerText||'missing source panel'");
  assert.ok(websiteSourceText.includes('Google'), 'Studio source summary should show its verified Google traffic; actual: ' +
    await evaluate("document.querySelector('.cs-site-panel')?.innerText.slice(0,900)||'missing website panel'"));
  const requestsTile='.cs-metrics [data-open-ws="business-bookings"]';
  const requestsTileNode=`document.querySelector(${JSON.stringify(requestsTile)})`;
  const requestsTileCount=`${requestsTileNode}?.querySelector('strong')?.textContent`;
  const sportsActivity="document.querySelector('[data-cs-sports-activity]')";
  const sportsValues=(pageViews,bookingClicks,savedRequests,openingClicks='5',dateRangeRequests='0',multiDateRequests='0')=>`(() => {
    const block=${sportsActivity};
    const terms=block?.querySelectorAll('dt')||[];
    const values=new Map(Array.from(terms,term=>[term.textContent.trim(),term.nextElementSibling?.textContent.trim()]));
    return values.get('Homepage Sports link clicks')===${JSON.stringify(openingClicks)}&&
      values.get('Page views')===${JSON.stringify(pageViews)}&&
      values.get('Booking link clicks')===${JSON.stringify(bookingClicks)}&&
      values.get('Saved requests from Sports landing')===${JSON.stringify(savedRequests)}&&
      values.get('Sports requests with a date range')===${JSON.stringify(dateRangeRequests)}&&
      values.get('League or tournament requests')===${JSON.stringify(multiDateRequests)};
  })()`;
  await until(`${requestsTileNode}?.textContent.includes('New website requests')&&${requestsTileCount}==='1'`,
    'Studio counts the one new saved request instead of the three legacy inquiries');
  await until(sportsValues('7','2','1'),
    'Sports activity separates homepage link clicks, Sports page views, booking clicks and saved requests');
  assert.ok(await evaluate(`${sportsActivity}?.closest('.cs-site-panel')?.querySelector('header')?.textContent.includes('Last 30 days')`),
    'Sports activity is shown in the 30-day Website performance panel');
  const requestsButton=(width<500?'[data-mobile-nav="business-bookings"]':'[data-nav-id="business-bookings"]');
  const navBadge='document.querySelector('+JSON.stringify(requestsButton+' [data-cs-request-badge]')+')';
  const noticeButton='[data-notif-menu] [data-open-ws="business-bookings"]';
  await until(navBadge+"?.textContent==='1'&&!"+navBadge+"?.hidden",
    'The saved request appears on the actual desktop or mobile Requests navigation');
  assert.match(await evaluate(navBadge+"?.parentElement.getAttribute('aria-label')"), /1 new website request/u);
  if(width>=500){
    await click('[data-notif-btn]');
    await until("document.querySelector("+JSON.stringify(noticeButton)+")?.textContent.includes('1 new website request')",
      'The desktop bell opens the saved Requests route');
    await click('[data-notif-btn]');
  }
  await evaluate('document.querySelector('+JSON.stringify(requestsButton)+').focus()');
  websiteRequestSummaryMode='reviewing';
  await evaluate("document.dispatchEvent(new CustomEvent('pf:chicagoshots-request-stage-saved'))");
  await until(navBadge+"?.hidden&&"+navBadge+"?.parentElement===document.activeElement",
    'Refreshing a saved stage clears the old count without replacing the focused navigation button');
  websiteRequestSummaryMode='new';
  await evaluate("document.dispatchEvent(new CustomEvent('pf:chicagoshots-request-stage-saved'))");
  await until(navBadge+"?.textContent==='1'&&!"+navBadge+"?.hidden",'The current new request restores the badge');
  const requestReads=()=>calls.slice(beforeJobReport).filter(call=>call.path===websiteRequestSummaryPath);
  const refreshRequests=async (state,count,label)=>{
    const before=requestReads().length;
    websiteRequestSummaryMode=state;
    await click('[data-cs-refresh]');
    await until(`${requestsTileCount}===${JSON.stringify(count)}&&document.querySelector('[data-cs-refresh]:not(:disabled)')`,label);
    assert.equal(requestReads().length,before+1,'Each Studio refresh reads the current request summary once');
  };
  await refreshRequests('reviewing','0','A saved request in review leaves a verified zero new request count');
  assert.ok(await evaluate(sportsValues('7','2','1')),'Reviewing an existing request preserves the count from the Sports landing');
  await refreshRequests('home-sports-date-range','1','A saved Sports request can arrive from a different landing page');
  assert.ok(await evaluate(sportsValues('7','2','0','5','1')),'A saved Sports date range does not depend on Sports landing attribution');
  await refreshRequests('home-sports-multi-date','1','A League or tournament request with dates TBD is saved');
  assert.ok(await evaluate(sportsValues('7','2','0','5','0','1')),
    'Studio keeps League or tournament requests independent of supplied date ranges and landing pages');
  await refreshRequests('unavailable','—','A failed native read clears the old count without substituting legacy inquiries');
  assert.ok(await evaluate(sportsValues('7','2','Unavailable','5','Unavailable','Unavailable')),
    'A failed native read clears the saved requests value and keeps measured Sports activity');
  assert.ok(await evaluate("!!document.querySelector('.cs-growth-card')&&document.querySelector('.cs-metrics')?.textContent.includes('Completed work')&&document.querySelector('.cs-metrics')?.textContent.includes('22')"),
    'Request source failure preserves independent social and client work content');
  await refreshRequests('denied','—','Restricted request access leaves a dash without closing Studio');
  assert.ok(await evaluate(sportsValues('7','2','Unavailable','5','Unavailable','Unavailable')),
    'Restricted native access leaves browser activity visible and saved Sports requests unavailable');
  await refreshRequests('new','1','A later authorized refresh restores the new website request count');
  assert.ok(await evaluate(sportsValues('7','2','1')),'Authorized refresh restores the saved Sports request count');
  assert.ok(requestReads().every(call=>call.scopedWebsiteRequestRead),'The summary uses only scoped, authenticated GETs');
  const beforeOpenRequests=calls.length;
  await click(requestsTile);
  const firstSavedRequest=`document.querySelector('[data-prd-open="${requestFixtureId}"]')`;
  await until(`location.hash==='#page/business-bookings'&&${firstSavedRequest}?.textContent.includes('Synthetic client')`,
    'The Studio total leads straight to the original saved request desk');
  assert.ok(calls.slice(beforeOpenRequests).some(call=>call.path===websiteRequestListPath&&call.method==='GET'&&call.tenant===workflowTenant),
    'Opening Requests loads the scoped native list');
  assert.ok(calls.slice(beforeOpenRequests).every(call=>!call.path.startsWith('/api/business-workspaces/project-booking')||call.method==='GET'),
    'Opening Requests does not change any saved requests');
  results.push({scope,width,route:'business-bookings',scenario:'studio-website-requests',health:'passed',
    screenshot:await capture('studio-website-requests-'+width)});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/chicagoshots'});
  await until(`location.hash==='#page/chicagoshots'&&${requestsTileCount}==='1'&&document.querySelector('[data-cs-refresh]:not(:disabled)')`,
    'Reopening Studio reloads the scoped summary');
  await evaluate("document.querySelector('.cs-site-details').open=true");
  const websitePanel="document.querySelector('.cs-site-panel')";
  const websiteActivity="document.querySelector('[data-cs-website-activity]')";
  const websiteDaily="document.querySelector('[data-cs-website-daily]')";
  const websiteDelta="document.querySelector('[data-cs-website-activity-delta]')";
  const websiteMetric=signal=>`document.querySelector('[data-cs-website-activity-metric="${signal}"]')`;
  const websiteValue=date=>`document.querySelector('[data-cs-website-day="${date}"] [data-cs-website-day-value]')?.textContent.trim()`;
  const websiteReads=()=>calls.filter(call=>call.path===websiteMetricsPath);
  const chooseWebsiteMetric=signal=>evaluate(`${websiteMetric(signal)}.focus();${websiteMetric(signal)}.click()`);
  const refreshWebsite=async (state,condition,label)=>{
    const before=websiteReads().length;
    websiteMetricsMode=state;
    await click('[data-cs-refresh]');
    await until(`${condition}&&document.querySelector('[data-cs-refresh]:not(:disabled)')`,label);
    assert.equal(websiteReads().length,before+1,'Dashboard refresh uses exactly one existing website source read');
  };
  await until(`${websiteActivity}&&${websiteDelta}?.textContent.includes('100%')`,
    'Studio did not show the website comparison from fourteen complete recorded days');
  assert.ok(await evaluate(`${websiteMetric('page_view')}?.getAttribute('aria-pressed')==='true'&&
    /UTC/u.test(${websiteActivity}.textContent)`),'The website card defaults to Page views and identifies the complete UTC window');
  const beforeWebsiteInteraction=websiteReads().length;
  await click('[data-cs-website-daily] > summary');
  await until(`${websiteDaily}?.open`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-cs-website-day]')].map(row=>row.dataset.csWebsiteDay)"),
    websiteActivityDays.map(row=>row.date),'Daily values cover exactly the fourteen complete UTC days through yesterday');
  assert.ok(await evaluate("document.querySelector('.cs-site-details')?.open"),
    'The expanded website performance section remains open during its metric controls');
  await chooseWebsiteMetric('inquiry_submit');
  await until(`${websiteMetric('inquiry_submit')}?.getAttribute('aria-pressed')==='true'`);
  assert.ok(await evaluate(`${websiteValue(websiteActivityThrough)}==='2'&&
    !/Infinity|NaN|\\d\\s*%/u.test(${websiteDelta}?.textContent||'')`),
    'Forms submitted retains the measured count and avoids a percentage against a zero previous week');
  await chooseWebsiteMetric('cta_click');
  await until(`${websiteMetric('cta_click')}?.getAttribute('aria-pressed')==='true'&&${websiteDelta}?.textContent.includes('50%')`,
    'Switching to Inquiry clicks did not recalculate the selected comparison');
  assert.ok(await evaluate(`${websiteDaily}.open`),
    'Changing a metric retains the open date disclosure');
  await until(`document.activeElement===${websiteMetric('cta_click')}`,
    'Changing a metric did not restore keyboard focus after the click completed');
  const selectedMetricHasFocus = await evaluate(`document.activeElement===${websiteMetric('cta_click')}`);
  assert.ok(selectedMetricHasFocus,
    'Changing a metric retains keyboard focus on the selected control; active element: ' +
      await evaluate('document.activeElement?.tagName+"."+(document.activeElement?.className||"")||"none"'));
  assert.equal(websiteReads().length,beforeWebsiteInteraction,'Switching activity metrics and dates uses only the already saved source');
  await evaluate(`${websiteActivity}.scrollIntoView({block:'start'})`);
  assert.equal((await auditState()).overflow,0,'The expanded website activity fits the viewport');
  results.push({scope,width,route:'chicagoshots',scenario:'website-activity',health:'passed',
    screenshot:await capture('website-activity-'+width)});

  await refreshWebsite('sparse',`${websiteValue(websiteMissingDate)}==='Unavailable'`,
    'An omitted date was not shown as unavailable after dashboard refresh');
  assert.ok(await evaluate(`${websiteValue(websiteZeroDate)}==='0'&&${websiteDaily}.open&&
    ${websiteMetric('cta_click')}?.getAttribute('aria-pressed')==='true'&&document.activeElement===${websiteMetric('cta_click')}&&
    !/\\d\\s*%/u.test(${websiteDelta}?.textContent||'')&&/13 (?:of|\\/) 14/u.test(${websiteActivity}.textContent)`),
    'A sparse refreshed range keeps the selected metric and focus, distinguishes unavailable days from actual zero, and suppresses comparison');
  await refreshWebsite('legacy-opening',sportsValues('7','2','1','Unavailable'),
    'An older browser measurement response leaves only the homepage link count unavailable');
  await refreshWebsite('awaiting-opening',sportsValues('7','2','1','Awaiting website activity'),
    'An explicit ready source awaiting the first observed homepage visit explains the missing link count');
  if(width===390){
    await refreshWebsite('capped',`${websiteValue(websiteMissingDate)}==='3'&&/capacity|limit/iu.test(${websiteActivity}?.textContent||'')`,
      'Website activity did not report that its otherwise complete days are capped');
    assert.ok(await evaluate(`!/\\d\\s*%/u.test(${websiteDelta}?.textContent||'')`),
      'A capacity-limited source does not support a percentage comparison');
    assert.ok(await evaluate(`${sportsValues('7','2','1')}&&${sportsActivity}?.textContent.includes('Browser counts may be incomplete')`),
      'Capped browser activity is identified while the saved Sports request count remains verified');
  }
  websiteRequestSummaryMode='non-sports';
  await refreshWebsite('sports-zero',sportsValues('0','0','0','0'),
    'Instrumented homepage views with no link clicks show zero independently of the Sports browser and request counts');
  websiteRequestSummaryMode='new';
  await refreshWebsite('uninitialized',`${websitePanel}?.textContent.includes('No saved website measurements yet.')&&!${websiteActivity}`,
    'An uninitialized source was not explained without an activity chart');
  await refreshWebsite('error',`${websitePanel}?.textContent.includes('Website measurements are unavailable.')&&!${websiteActivity}`,
    'A failed website read did not clear the old activity independently of the rest of Studio');
  assert.ok(await evaluate("!!document.querySelector('.cs-operations')&&!!document.querySelector('.cs-growth-card')"),
    'Website measurement failure preserves independent Studio sources');
  assert.ok(await evaluate(sportsValues('Unavailable','Unavailable','1','Unavailable')),
    'Website-only failure clears the three browser counts while retaining verified saved Sports requests');
  await refreshWebsite('full',`${websiteActivity}&&/50%|100%/u.test(${websiteDelta}?.textContent||'')&&${sportsValues('7','2','1')}`,
    'A later authorized refresh did not restore saved website activity');
  const filmActivity=`${sportsActivity}?.querySelector('[aria-label="Elgin Steelers film activity"]')`;
  assert.ok(await evaluate(`!${filmActivity}`),'The film row stays hidden while measurement is absent');
  await refreshWebsite('elgin-observed',`${filmActivity}?.querySelectorAll('dd')[0]?.textContent==='4'&&
    ${filmActivity}?.querySelectorAll('dd')[1]?.textContent==='1'&&${sportsValues('7','2','1')}`,
    'Film activity reports the recorded views and booking clicks separately from Sports landing traffic');
  await evaluate(`${sportsActivity}.scrollIntoView({block:'center',behavior:'instant'})`);
  assert.equal((await auditState()).overflow,0,'Sports activity fits the viewport at the audited widths');
  assert.ok(await evaluate(`(() => {
    const block = ${sportsActivity};
    return [['[aria-label="Sports website activity"]', 3], ['[aria-label="Saved sports requests"]', 3],
      ['[aria-label="Elgin Steelers film activity"]', 2]].every(([selector, count]) => {
      const grid = block?.querySelector(selector);
      if (!grid || grid.querySelectorAll('dt').length !== count) return false;
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
      return grid.scrollWidth <= grid.clientWidth + 1 && columns === count;
    });
  })()`),'Sports browser activity and saved requests each fit their own row');
  results.push({scope,width,route:'chicagoshots',scenario:'sports-page-activity',health:'passed',
    screenshot:await capture('sports-page-activity-'+width)});
  const footballActivity=`${sportsActivity}?.querySelector('[data-cs-football-activity]')`;
  const footballValues=(...values)=>`JSON.stringify([...(${footballActivity}?.querySelectorAll('dd')||[])].map(term=>term.textContent.trim()))===${JSON.stringify(JSON.stringify(values))}`;
  assert.ok(await evaluate(`!${footballActivity}`),'The football row stays hidden before the first observed visit, click or saved request');
  await refreshRequests('football-landing','1','A verified Football coverage landing request loads in Studio');
  assert.ok(await evaluate(`${footballValues('Unavailable','Unavailable','1')}&&${sportsValues('7','2','0')}&&${filmActivity}`),
    'Football landing requests are independent of browser measurement and other Sports landing sources');
  await refreshWebsite('football-observed',`${footballValues('5','0','1')}&&${filmActivity}?.querySelectorAll('dd')[0]?.textContent==='4'`,
    'Football browser views and a measured zero booking-click count coexist with the saved request and Elgin film');
  await evaluate(`${footballActivity}.scrollIntoView({block:'center',behavior:'instant'})`);
  assert.equal((await auditState()).overflow,0,'The dedicated football metrics fit the audited viewport');
  results.push({scope,width,route:'chicagoshots',scenario:'football-coverage-activity',health:'passed',
    screenshot:await capture('football-coverage-activity-'+width)});
  const basketballActivity=`${sportsActivity}?.querySelector('[data-cs-basketball-activity]')`;
  const basketballValues=(...values)=>`JSON.stringify([...(${basketballActivity}?.querySelectorAll('dd')||[])].map(term=>term.textContent.trim()))===${JSON.stringify(JSON.stringify(values))}`;
  assert.ok(await evaluate(`!${basketballActivity}`),'The basketball row stays hidden before any observed traffic or saved request.');
  await refreshRequests('basketball-landing','1','A verified Basketball coverage landing request loads in Studio');
  assert.ok(await evaluate(`${basketballValues('Unavailable','Unavailable','1')}&&${footballValues('5','0','0')}&&${sportsValues('7','2','0')}`),
    'Basketball first-touch bookings remain independent of football and portfolio traffic.');
  await refreshWebsite('basketball-observed',`${basketballValues('6','2','1')}&&${footballValues('5','0','0')}&&${filmActivity}`,
    'Measured basketball page views and clicks coexist with the independently verified saved booking.');
  await evaluate(`${basketballActivity}.scrollIntoView({block:'center',behavior:'instant'})`);
  assert.equal((await auditState()).overflow,0,'The dedicated basketball metrics fit the audited viewport.');
  results.push({scope,width,route:'chicagoshots',scenario:'basketball-coverage-activity',health:'passed',
    screenshot:await capture('basketball-coverage-activity-'+width)});
  await refreshRequests('unavailable','—','A failed native summary does not show a stale attributed booking');
  assert.ok(await evaluate(footballValues('5','0','Unavailable')),'Measured football traffic stays visible when saved requests are unavailable');
  assert.ok(await evaluate(basketballValues('6','2','Unavailable')),'Measured basketball traffic stays visible when saved requests are unavailable');
  await refreshRequests('new','1','The authoritative request summary resumes');
  assert.ok(await evaluate(footballValues('5','0','0')),'A verified zero remains visible when the dedicated page has measured traffic');
  const currentWebsiteReads=calls.slice(beforeJobReport).filter(call=>call.path===websiteMetricsPath);
  assert.ok(currentWebsiteReads.length>0&&currentWebsiteReads.every(call=>call.method==='GET'&&call.scopedWebsiteRead),
    'Studio activity reads use only the existing exact workspace and session route');

  await until("document.querySelector('[data-cs-priorities]')?.textContent.includes('Youth athletics edits') && document.querySelector('[data-cs-priorities]')?.textContent.includes('INV-SYNTHETIC')",'Studio priorities did not render source-backed records');
  const draftLink='[data-cs-priority-lane="invoice-drafts"] [data-cs-priority-invoice="'+jobDraftInvoiceId+'"]';
  const savedDraft='[data-saved-invoice="'+jobDraftInvoiceId+'"]';
  const draftStudioCheck=`(() => {
    const link = document.querySelector(${JSON.stringify(draftLink)});
    const lane = link?.closest('[data-cs-priority-lane]');
    return location.hash==='#page/chicagoshots' && lane?.getAttribute('aria-label')==='Invoice drafts to issue' &&
      lane.querySelectorAll('[data-cs-priority-invoice]').length===3 &&
      lane.querySelector('[data-cs-priority-count]')?.textContent==='4' &&
      link.textContent.includes(${JSON.stringify(jobDraftInvoiceNumber)}) &&
      link.textContent.includes(${JSON.stringify(jobDraftClient)});
  })()`;
  await until(draftStudioCheck,'Studio did not show three verified drafts, their total, and the saved company');
  const priorityText=await evaluate("document.querySelector('[data-cs-priorities]').textContent");
  assert.ok(priorityText.includes('Tournament coverage')&&priorityText.includes('78.45'),'Studio priorities show the source-backed work and balance');
  deliveryQueueActive=true;
  const beforeDeliveryQueue=calls.length;
  const deliveryLane="document.querySelector('[data-cs-priority-lane=\"due-deliveries\"]')";
  const firstDueDelivery=deliveryQueueItems[0];
  const dueDeliveryLink='[data-cs-priority-delivery="'+firstDueDelivery.id+'"]';
  const deliveryTray='[data-cs-open-due-deliveries]';
  const exactJobRow='[data-business-record-detail="'+deliveryQueueJob.id+'"] [data-job-deliverable="'+firstDueDelivery.id+'"]';
  const deliveryQueueReady=`location.hash==='#page/chicagoshots'&&${deliveryLane}?.getAttribute('aria-label')==='Deliverables due'&&
    ${deliveryLane}.querySelector('[data-cs-priority-count]')?.textContent==='4'&&document.querySelector(${JSON.stringify(dueDeliveryLink)})`;
  await until(deliveryQueueReady,'Studio did not show the saved due-delivery count and preview');
  assert.deepEqual(await evaluate(`Array.from(${deliveryLane}.querySelectorAll('[data-cs-priority-delivery]'),node=>node.dataset.csPriorityDelivery)`),
    deliveryQueueItems.slice(0,3).map(item=>item.id),'Studio shows only the first three saved open deliverables');
  assert.ok(await evaluate(`(() => {
    const link=document.querySelector(${JSON.stringify(dueDeliveryLink)});
    return link.textContent.includes(${JSON.stringify(firstDueDelivery.title)})&&
      link.textContent.includes(${JSON.stringify(deliveryQueueJob.title)})&&
      link.querySelector('time')?.getAttribute('datetime')===${JSON.stringify(firstDueDelivery.due)}&&
      !${deliveryLane}.textContent.includes(${JSON.stringify(deliveryQueueJob.customer)})&&
      !${deliveryLane}.textContent.includes(${JSON.stringify(deliveryQueueExcluded[0].title)});
  })()`),'The preview shows exact title, job, and date without private company or completed delivery details');
  await evaluate(deliveryLane+".scrollIntoView({block:'start'})");
  assert.equal((await auditState()).overflow,0,'The due-deliverables priority lane fits the viewport');
  results.push({scope,width,route:'chicagoshots',scenario:'due-deliverables',health:'passed',
    screenshot:await capture('studio-due-deliverables-'+width)});

  const beforeDeliveryOpen=calls.length;
  const deliveryHandoff=await evaluate(`(() => {
    let detail;
    window.addEventListener('pf:open-studio-priority-record',event=>{detail=event.detail;},{once:true});
    document.querySelector(${JSON.stringify(dueDeliveryLink)}).click();
    return detail;
  })()`);
  assert.deepEqual(deliveryHandoff,{kind:'project',recordId:deliveryQueueJob.id,deliveryId:firstDueDelivery.id,tenantId:workflowTenant});
  await until(`(() => {
    const row=document.querySelector(${JSON.stringify(exactJobRow)});
    return location.hash==='#page/business-projects'&&row?.textContent.includes(${JSON.stringify(firstDueDelivery.title)})&&document.activeElement===row;
  })()`,'Opening a Studio deliverable did not focus the exact saved row in its job');
  assert.ok(calls.slice(beforeDeliveryOpen).some(call=>call.path===businessRecordsPath&&call.scopedDeliveryRecordRead),
    'Opening a saved delivery rechecks its exact current relationship with a scoped workspace read');
  await evaluate('history.back()');
  await until(deliveryQueueReady,'Back from the exact delivery did not restore Studio');
  dueDeliveryWrongParent=true;
  await click(dueDeliveryLink);
  await until(`location.hash==='#page/business-projects'&&document.querySelector('.business-notice')?.textContent.includes('could not be verified')&&
    !document.querySelector('[data-business-record-detail]')`,'A saved delivery that changed parents cannot open either same-name job');
  dueDeliveryWrongParent=false;
  await evaluate('history.back()');
  await until(deliveryQueueReady,'Back from an unavailable delivery did not restore Studio');

  await click(deliveryTray);
  const queueFilter="document.querySelector('[data-business-filter]')";
  const queueKeys="Array.from(document.querySelectorAll('[data-select-business-record]'),row=>row.dataset.selectBusinessRecord)";
  await until(`location.hash==='#page/business-deliverables'&&${queueFilter}?.value==='due-deliveries'&&
    document.querySelector('[data-business-type]')?.value==='delivery'&&
    JSON.stringify(${queueKeys})===${JSON.stringify(JSON.stringify(deliveryQueueItems.map(item=>item.id)))}`,
    'View all did not show the four open linked deliveries within the Studio date window in the native Deliverables worklist');
  assert.ok(await evaluate('document.activeElement==='+queueFilter),'The Deliverables queue focuses its active filter');
  await evaluate('history.back()');
  await until(deliveryQueueReady,'Back from the due Deliverables worklist did not restore Studio');
  const unavailableDeliveryLane=`${deliveryLane}?.textContent.includes('Saved delivery deadlines are unavailable.')&&
    !${deliveryLane}.querySelector('[data-cs-priority-delivery]')&&!document.querySelector(${JSON.stringify(deliveryTray)})`;
  const retainedPriorityLanes=`document.querySelector('[data-cs-priority-lane="due-projects"]')?.textContent.includes('Youth athletics edits')&&
    document.querySelector('[data-cs-priority-invoice="synthetic-invoice-103"]')?.textContent.includes('INV-SYNTHETIC')`;
  dueDeliveryFeed='unavailable';
  await click('[data-cs-refresh]');
  await until(`${unavailableDeliveryLane}&&${retainedPriorityLanes}&&document.querySelector('[data-cs-priorities-retry]')`,
    'Unavailable delivery deadlines must clear their own rows and preserve the existing project and invoice lanes');
  dueDeliveryFeed='legacy';
  await click('[data-cs-priorities-retry]');
  await until(`${unavailableDeliveryLane}&&${retainedPriorityLanes}&&!document.querySelector('[data-cs-priorities-retry]')`,
    'The older response without a delivery lane must keep existing priorities usable without asking for a retry');
  priorityFault=403;
  await click('[data-cs-refresh]');
  await until(`document.querySelector('[data-cs-priorities]')?.textContent.includes('unavailable for this account')&&
    !document.querySelector('[data-cs-priority-delivery]')&&!document.body.textContent.includes('synthetic_private_delivery_diagnostic')&&
    document.querySelector('.cs-operations')`,
    'A denied feed must mask both previous delivery records and private response diagnostics');
  priorityFault=0;
  dueDeliveryFeed='ready';
  await click('[data-cs-refresh]');
  await until(deliveryQueueReady,'An authorized read did not restore the delivery lane');
  const deliveryQueueCalls=calls.slice(beforeDeliveryQueue);
  assert.ok(deliveryQueueCalls.every(call=>['GET','HEAD'].includes(call.method))&&
    deliveryQueueCalls.filter(call=>call.path===studioPrioritiesPath).every(call=>call.scopedStudioPriorityRead),
    'Viewing Studio delivery priorities and opening the native worklist uses current scoped reads only');
  deliveryQueueActive=false;
  if(width===390){
    priorityFault=503;
    await evaluate("document.querySelector('[data-cs-refresh]').click()");
    await until("document.querySelector('[data-cs-priorities-retry]') && !document.querySelector('[data-cs-priority-invoice]')",'A failed priority read clears old rows and offers retry');
    assert.ok(await evaluate("Boolean(document.querySelector('.cs-operations')) && Boolean(document.querySelector('.cs-dashboard-performance'))"),'A priority outage leaves the Studio dashboard usable');
    priorityFault=0;
    await evaluate("document.querySelector('[data-cs-priorities-retry]').click()");
    await until("document.querySelector('[data-cs-priority-invoice=synthetic-invoice-103]')?.textContent.includes('INV-SYNTHETIC')",'Priority retry did not recover verified data');
    priorityFault=403;
    await evaluate("document.querySelector('[data-cs-refresh]').click()");
    await until("document.querySelector('[data-cs-priorities]')?.textContent.includes('unavailable for this account') && document.querySelector('.cs-operations')",'A permissions denial on the priority feed must preserve the rest of Studio');
    priorityFault=0;
    await evaluate("document.querySelector('[data-cs-refresh]').click()");
    await until("document.querySelector('[data-cs-priority-invoice=synthetic-invoice-103]')?.textContent.includes('INV-SYNTHETIC')",'An authorized refresh did not restore priorities');
  }
  const beforeDraftOpen=calls.length;
  await evaluate("document.querySelector('[data-cs-open-invoice-drafts]').click()");
  const allDraftIds=studioDrafts.map(row=>row.id);
  await until(`(() => {
    const ids = Array.from(document.querySelectorAll('[data-saved-invoice]'), row => row.dataset.savedInvoice);
    return location.hash==='#page/money' && document.querySelector('[data-invoice-status]')?.value==='draft' &&
      ids.length===${allDraftIds.length} && ${JSON.stringify(allDraftIds)}.every(id => ids.includes(id));
  })()`, 'View all drafts did not include the fourth draft or filter out other invoices');
  await evaluate(`(() => {
    const status = document.querySelector('[data-invoice-status]');
    status.value = 'sent';
    status.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  await until(`location.hash==='#page/money' && document.querySelector('[data-invoice-status]')?.value==='sent' &&
    document.querySelector('[data-saved-invoice="${jobFinanceInvoiceId}"]') && !document.querySelector(${JSON.stringify(savedDraft)})`,
    'Changing the invoice status filter did not show the saved sent invoice');
  await evaluate('history.back()');
  await until(draftStudioCheck,'Back from all drafts did not restore Studio');
  const draftHandoff=await evaluate(`(() => {
    let detail;
    window.addEventListener('pf:open-studio-priority-record', event => { detail = event.detail; }, { once: true });
    document.querySelector(${JSON.stringify(draftLink)}).click();
    return detail;
  })()`);
  assert.deepEqual(draftHandoff, {kind:'invoice',recordId:jobDraftInvoiceId,tenantId:workflowTenant});
  await until(`(() => {
    const draft = document.querySelector(${JSON.stringify(savedDraft)});
    return location.hash==='#page/money' && draft?.open && document.activeElement===draft.querySelector('summary') &&
      draft.querySelector('[data-act=invoice-issue-open]')?.textContent.includes('Record issued') &&
      !document.querySelector('[data-invoice-composer]');
  })()`, 'The Studio draft opened neither the existing invoice nor its issuance control');
  await evaluate('history.back()');
  await until(draftStudioCheck,'Back from the exact saved invoice did not restore Studio');
  assert.ok(calls.slice(beforeDraftOpen).every(call => !/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path) ||
    ['GET','HEAD'].includes(call.method)), 'Opening the saved Studio draft must not submit any Accounting write');
  const beforeOverdueOpen=calls.length;
  const overdueShortcut='[data-cs-open-overdue-invoices]';
  const overdueFilter="document.querySelector('[data-invoice-status]')";
  const overdueListing=`location.hash==='#page/money'&&${overdueFilter}?.value==='overdue'`;
  overdueLedgerFault=width===390;
  assert.match(await evaluate("document.querySelector('[data-cs-open-overdue-invoices]')?.textContent"),/View overdue invoices/u);
  await click(overdueShortcut);
  await until(overdueListing,'Studio did not open Accounting with the Overdue filter selected');
  if(overdueLedgerFault){
    const unavailable="document.querySelector('[data-invoice-overdue-status]')?.textContent";
    await until(`/unavailable|could not|couldn't|unable/i.test(${unavailable}||'')`,'Overdue did not report that saved payment evidence is unavailable');
    assert.ok(await evaluate(`${overdueListing}&&!document.querySelector('[data-saved-invoice]')&&
      !document.querySelector('[data-invoice-overdue-totals]')`),'Unverified payment evidence cannot expose an overdue list or totals');
    overdueLedgerFault=false;
    await click('[data-act=invoice-overdue-refresh]');
  }
  await until(`${overdueListing}&&
    JSON.stringify(Array.from(document.querySelectorAll('[data-saved-invoice]'),row=>row.dataset.savedInvoice))===
      ${JSON.stringify(JSON.stringify(studioOverdue.map(row=>row.id)))}`,
    'The complete overdue list must include the fourth saved invoice, sort by due date and ID, and exclude other invoices');
  const partialRow=`document.querySelector('[data-saved-invoice="${studioOverdue[0].id}"]')`;
  assert.ok(await evaluate(`${partialRow}.querySelector('[data-invoice-overdue-balance]')?.textContent.includes('78.45')`),
    'The oldest saved invoice shows its remaining balance after the matched payment');
  assert.ok(await evaluate(`document.activeElement===${overdueFilter}`),'Overdue opens with keyboard focus on the invoice filter');
  results.push({scope,width,route:'accounting-overdue',health:'passed',screenshot:await capture('accounting-overdue-'+width)});
  await evaluate(`${partialRow}.querySelector('summary').click()`);
  await until(`${partialRow}?.open&&!!${partialRow}.querySelector('[data-act=invoice-record-payment]')`,
    'The overdue row must open the native Record payment action');
  await evaluate('history.back()');
  await until(draftStudioCheck,'Back from overdue invoices did not restore Studio');
  assert.ok(calls.slice(beforeOverdueOpen).some(call=>call.scopedOverdueRead)&&noInvoiceWrite(beforeOverdueOpen),
    'The Studio handoff reads scoped verified payments and never changes Accounting');
  const dash=await auditState();assert.equal(dash.overflow,0);
  assert.ok(await evaluate("Boolean(document.querySelector('.cs-operations')?.compareDocumentPosition(document.querySelector('.cs-dashboard-performance')) & Node.DOCUMENT_POSITION_FOLLOWING)"),'Operations belongs above Social performance');
  results.push({scope,width,route:'chicagoshots',health:'passed',screenshot:await capture('growth-'+width),state:dash});

  if(!await evaluate("document.querySelector('.cs-studio-more')?.open"))await click('.cs-studio-more > summary');
  await until("document.querySelector('.cs-studio-more')?.open",'Studio did not open its additional work and finance tools');
  const report='[data-cs-job-finance-report]';
  const reportPanel="document.querySelector("+JSON.stringify(report)+")";
  const reportRow=id=>"document.querySelector("+JSON.stringify('[data-cs-job-finance-row="'+id+'"]')+")";
  const reportAmount=(id,key)=>reportRow(id)+"?.querySelector("+JSON.stringify('[data-cs-job-finance-metric="'+key+'"]')+")?.textContent";
  const reportRefresh=()=>click('[data-cs-job-finance-refresh]');
  const reportCurrency=currency=>evaluate(`(() => {
    const select=document.querySelector('[data-cs-job-finance-currency]');
    select.value=${JSON.stringify(currency)};
    select.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const usdReportReady=`${reportAmount(jobFinanceProjectId,'invoiced_minor')}?.includes('97.00')&&
    ${reportAmount(jobFinanceProjectId,'received_minor')}?.includes('50.00')&&
    ${reportAmount(jobFinanceProjectId,'outstanding_minor')}?.includes('47.00')&&
    ${reportAmount(jobFinanceProjectId,'expenses_minor')}?.includes('35.00')&&
    ${reportAmount(jobFinanceProjectId,'net_cash_minor')}?.includes('15.00')&&
    ${reportAmount(jobFinanceProjectId,'owner_labor_minor')}?.includes('20.00')&&
    ${reportAmount(jobFinanceProjectId,'contribution_after_owner_labor_minor')}?.includes('13.00')`;
  const lastUsdJob=jobFinanceReportRows.USD.at(-1).id;
  assert.ok(await evaluate(`Boolean(${reportPanel})&&!${reportPanel}.open`),'Job finances starts collapsed');
  assert.equal(calls.slice(beforeJobReport).filter(call=>call.path===jobFinanceReportPath).length,0,
    'The closed report does not read invoices or ledger evidence');
  await click(report+' > summary');
  await until(usdReportReady,'Studio job finances did not show the exact USD sums');
  if(width===1440){
    await click('[data-cs-job-finance-next]');
    await until(`${reportRow(lastUsdJob)}&&!${reportRow(jobFinanceProjectId)}`,'The second report page did not show its distinct saved job');
    await click('[data-cs-job-finance-previous]');
    await until(usdReportReady,'The previous report page did not restore the original saved numbers');
  }else{
    jobFinanceLedgerMissing=true;
    await reportRefresh();
    await until(`${reportAmount(jobFinanceProjectId,'invoiced_minor')}?.includes('97.00')&&
      ${JSON.stringify(['received_minor','outstanding_minor','expenses_minor','net_cash_minor','contribution_after_owner_labor_minor'])}.every(key=>{
        const cell=${reportRow(jobFinanceProjectId)}?.querySelector('[data-cs-job-finance-metric="'+key+'"]');
        return cell && (/unavailable/i.test(cell.textContent)||/^\\s*[—–]\\s*$/u.test(cell.textContent));
      })`,'With the ledger unavailable, the issued amount should remain and ledger-dependent values should be unknown');
    assert.ok(await evaluate(`document.querySelector('[data-cs-job-finance-status]')?.textContent.trim().length>0&&
      document.querySelector('.cs-operations')&&${reportPanel}.open`),'A partial source outage keeps the rest of Studio and the open report usable');
    jobFinanceLedgerMissing=false;
    await reportRefresh();
    await until(usdReportReady,'Refreshing after the ledger recovered did not restore the exact original sums');
  }
  await reportCurrency('EUR');
  await until(`${reportPanel}.open&&document.querySelector('[data-cs-job-finance-currency]')?.value==='EUR'&&
    !${reportRow(jobFinanceProjectId)}&&${reportAmount(jobFinanceEurProjectId,'expenses_minor')}?.includes('23.75')&&
    /[-−]/u.test(${reportAmount(jobFinanceEurProjectId,'net_cash_minor')})&&
    ${reportAmount(jobFinanceEurProjectId,'owner_labor_minor')}?.includes('50.00')&&
    /[-−]/u.test(${reportAmount(jobFinanceEurProjectId,'contribution_after_owner_labor_minor')})`,'Switching currencies did not show the EUR job and separate owner-time estimate');
  await evaluate(reportPanel+".scrollIntoView({block:'center',behavior:'instant'})");
  await until("(()=>{const rect="+reportPanel+".getBoundingClientRect();return rect.top>=56&&rect.bottom<=innerHeight-55;})()",
    'The financial comparison must be in view before capture');
  const jobReportLayout=await auditState();
  assert.equal(jobReportLayout.overflow,0,'The job finance report fits the viewport');
  results.push({scope,width,route:'chicagoshots',scenario:'job-finances',health:'passed',
    screenshot:await capture('job-finances-'+width),state:jobReportLayout});
  await click('[data-cs-job-finance-project="'+jobFinanceEurProjectId+'"]');
  await until(`(() => {
    const detail=document.querySelector('[data-business-record-detail="${jobFinanceEurProjectId}"] h2');
    return location.hash==='#page/business-projects'&&detail?.textContent===${JSON.stringify(jobFinanceEurProjectName)}&&
      document.activeElement===detail;
  })()`,'The report did not select and focus the exact EUR job in native Projects');
  await evaluate('history.back()');
  await until(`location.hash==='#page/chicagoshots'&&${reportPanel}&&document.querySelector('.cs-operations')`,
    'Back from the exact job did not restore Studio');
  if(width===390){
    if(!await evaluate(reportPanel+'.open'))await click(report+' > summary');
    await until("document.querySelector('[data-cs-job-finance-refresh]:not(:disabled)')");
    jobFinanceReportStatus=403;
    await reportRefresh();
    await until(`(!${reportPanel}||${reportPanel}.getBoundingClientRect().height===0)&&document.querySelector('.cs-operations')`,
      'A report permission denial must clear job finances without hiding the rest of Studio');
    jobFinanceReportStatus=0;
  }
  const jobReportReads=calls.slice(beforeJobReport).filter(call=>call.path===jobFinanceReportPath);
  assert.ok(jobReportReads.some(call=>call.reportCurrency==='EUR'&&call.reportPage===1)&&
    jobReportReads.every(call=>call.method==='GET'&&call.scopedJobFinanceRead),
    'The report must read only the current workspace with the exact requested currency and page');
  if(width===1440)assert.ok(jobReportReads.some(call=>call.reportCurrency==='USD'&&call.reportPage===2),
    'A report page change requests the next saved page in the current currency');
  assert.ok(noInvoiceWrite(beforeJobReport),'Reading the report and opening its project must never mutate Accounting');
  for (const operation of [
    { id:'clients', route:'clients', ready:"document.querySelector('[data-relationship-tab=clients][aria-selected=true]')" },
    { id:'projects', route:'business-projects', ready:"document.querySelector('[data-business-hub=client-chicagoshots]')" },
    { id:'receipts', route:'money', ready:"document.activeElement?.hasAttribute('data-finance-receipts')" },
    { id:'invoices', route:'money', ready:"document.activeElement?.hasAttribute('data-saved-invoices')" },
  ]) {
    await evaluate(`document.querySelector('[data-cs-operation=${operation.id}]').click()`);
    await until(`location.hash === '#page/${operation.route}' && (${operation.ready})`, `Studio ${operation.id} did not reach its native destination`);
    if (operation.id === 'clients') {
      await until("document.querySelector('[data-client-history-start-project]')",
        'The actual CRM Clients tab did not offer to start the selected client project');
      assert.equal(workflowProject,null,'Opening the client record does not create a project');
      const legacyInvoiceLink=`[data-client-history-open-invoice="${jobFinanceInvoiceId}"]`;
      assert.ok(await evaluate(`document.querySelector('[data-client-history-finances] [data-client-history-finance-currency="USD"]')
        ?.querySelector('[data-client-history-finance-metric="outstandingMinor"]')?.textContent.includes('47.00') &&
        document.querySelector('[data-client-history-invoice="${jobFinanceInvoiceId}"]')?.textContent.includes('Via linked project')`),
        'The actual Clients route shows the verified remaining balance and project attribution for the legacy invoice');
      const beforeClientInvoice=calls.length;
      await click(legacyInvoiceLink);
      await until(`(() => {
        const invoice=document.querySelector('[data-saved-invoice="${jobFinanceInvoiceId}"]');
        return location.hash==='#page/money'&&invoice?.open&&document.activeElement===invoice.querySelector('summary');
      })()`,'Client history did not open and focus the exact saved legacy invoice in Accounting');
      const clientInvoiceReads=calls.slice(beforeClientInvoice);
      const historyRead=clientInvoiceReads.find(call=>call.path===workflowClientHistoryPath&&call.method==='GET'&&call.scopedClientHistoryRead);
      const invoiceRead=clientInvoiceReads.find(call=>call.path==='/api/invoices'&&call.method==='GET'&&call.scopedInvoiceRead);
      assert.ok(historyRead&&invoiceRead&&clientInvoiceReads.indexOf(historyRead)<clientInvoiceReads.indexOf(invoiceRead)&&noInvoiceWrite(beforeClientInvoice),
        'Legacy invoice navigation rechecks the scoped client history before using the protected saved invoice source without writing');
      await evaluate('history.back()');
      await until(`location.hash==='#page/clients'&&document.querySelector('[data-client-history-start-project]')&&
        document.querySelector(${JSON.stringify(legacyInvoiceLink)})`,'Back from the legacy invoice did not restore the original client history');
      const beforeClientDeliveries=calls.length;
      const deliveryHistory="document.querySelector('[data-client-history-deliveries]')";
      const openDelivery='[data-client-history-open-delivery="'+clientDelivery.id+'"]';
      const selectDelivery=`document.querySelector(${JSON.stringify(openDelivery)})`;
      const clientDeliveryReady=`location.hash==='#page/clients'&&${selectDelivery}&&
        ${deliveryHistory}.querySelector('time[datetime="${clientDelivery.deliveredOn}"]')`;
      const reloadClientDeliveryHistory=async message=>{
        await evaluate('window.__priorDeliveryHistoryPage=true');
        await cdp.send('Page.reload',{ignoreCache:true});
        await until(`!window.__priorDeliveryHistoryPage&&(${clientDeliveryReady})`,message);
      };
      const deliveryInJob='[data-business-record-detail="'+jobFinanceProjectId+'"] [data-job-deliverable="'+clientDelivery.id+'"]';
      const projectLinkInHistory='[data-client-history-open-project="'+jobFinanceProjectId+'"]';
      const knownClientRecords=`document.querySelector(${JSON.stringify(projectLinkInHistory)})&&
        document.querySelector(${JSON.stringify(legacyInvoiceLink)})&&document.querySelector('[data-client-history-finances]')`;
      await until(clientDeliveryReady,'Clients did not show the recorded delivery and its actual date');
      assert.ok(await evaluate(`${deliveryHistory}.textContent.includes(${JSON.stringify(jobArchiveProjectTitle)})&&
        ${deliveryHistory}.textContent.includes(${JSON.stringify(clientDelivery.title)})&&
        !${deliveryHistory}.querySelector('time[datetime="${deliveryDue}"]')`),
        'Client delivery history shows the saved job, title, and actual delivery date instead of the target date');
      await evaluate(deliveryHistory + ".scrollIntoView({block:'center',behavior:'instant'})");
      const clientDeliveryLayout = await auditState();
      assert.equal(clientDeliveryLayout.overflow, 0);
      results.push({scope,width,route:'clients',scenario:'client-delivery-history',health:'passed',
        screenshot:await capture('client-delivery-history-'+width),state:clientDeliveryLayout});
      await click(openDelivery);
      await until(`(() => {
        const row=document.querySelector(${JSON.stringify(deliveryInJob)});
        return location.hash==='#page/business-projects'&&document.activeElement===row&&
          row?.querySelector('time[datetime="${clientDelivery.deliveredOn}"]');
      })()`,'Clients did not open and focus the exact saved delivery inside the linked job');
      const readDeliveryNavigation=calls.slice(beforeClientDeliveries);
      const checkedHistoryAt=readDeliveryNavigation.findIndex(call=>call.path===workflowClientHistoryPath&&call.scopedClientHistoryRead);
      const checkedJobAt=readDeliveryNavigation.findIndex(call=>call.path===businessRecordsPath&&call.scopedDeliveryRecordRead);
      assert.ok(checkedHistoryAt>=0&&checkedJobAt>checkedHistoryAt,
        'Delivery navigation rechecks the exact client history before reading the linked job and delivery');
      assert.equal((await auditState()).overflow,0);
      results.push({scope,width,route:'business-projects',scenario:'client-recorded-delivery',health:'passed',
        screenshot:await capture('client-recorded-delivery-'+width)});
      await evaluate('history.back()');
      await until(clientDeliveryReady,'Back from the exact delivery did not restore the Clients history');

      const beforeMovedDelivery=calls.length;
      clientDeliverySource='reassigned';
      await click(openDelivery);
      await until(`location.hash==='#page/clients'&&document.querySelector('[data-client-history-delivery-open-status]')
        ?.textContent.includes('This delivery changed.')&&
        document.querySelector('[data-client-history-open-project="${clientDeliveryAlternateProject.id}"]')`,
        'The latest changed delivery relationship must remain on Clients for review');
      const movedDeliveryChecks=calls.slice(beforeMovedDelivery);
      assert.ok(movedDeliveryChecks.some(call=>call.path===workflowClientHistoryPath&&call.scopedClientHistoryRead&&call.clientDeliverySource==='reassigned')&&
        !movedDeliveryChecks.some(call=>call.path===businessRecordsPath),'A changed client history relationship is blocked before native record navigation');
      clientDeliverySource='ready';
      await reloadClientDeliveryHistory('Clients history did not reload after the stale delivery check');

      nativeClientDeliveryDrift=width===390?'reopened':'other-client';
      const beforeNativeDrift=calls.length;
      await click(openDelivery);
      await until(`location.hash==='#page/business-projects'&&document.querySelector('.business-notice')?.textContent.includes('could not be verified')&&
        !document.querySelector('[data-business-record-detail]')`,
        'Native Projects must reject a reopened delivery or a job moved to another client');
      assert.ok(calls.slice(beforeNativeDrift).some(call=>call.path===businessRecordsPath&&call.scopedDeliveryRecordRead&&
        call.clientDeliveryDrift===nativeClientDeliveryDrift),'Projects rejected the relationship using current scoped records');
      nativeClientDeliveryDrift=null;
      clientDeliverySource='unavailable';
      await evaluate('history.back()');
      await until(`location.hash==='#page/clients'&&${knownClientRecords}&&!${selectDelivery}&&
        ${deliveryHistory}?.textContent.includes('Recorded deliveries are unavailable.')`,
        'Unavailable delivery evidence must preserve projects, invoices, and client finances');
      clientDeliverySource='legacy';
      await click('[data-client-history-retry]');
      await until(`${knownClientRecords}&&!${deliveryHistory}`,
        'An older client history without delivery data must preserve existing projects, invoices, and finances');
      clientDeliverySource='ready';
      await reloadClientDeliveryHistory('A fresh workspace read did not restore recorded delivery history');
      const clientDeliveryCalls=calls.slice(beforeClientDeliveries);
      assert.ok(clientDeliveryCalls.every(call=>['GET','HEAD'].includes(call.method))&&
        clientDeliveryCalls.filter(call=>call.path===workflowClientHistoryPath).every(call=>call.scopedClientHistoryRead),
        'Viewing recorded client deliveries and navigating to the exact job are scoped reads only');
      await evaluate("document.querySelector('[data-client-history-start-project]').click()");
      await until("document.querySelector('[data-client-start-project-form]')",'The scoped project form did not open');
      await evaluate(`(() => {
        const form = document.querySelector('[data-client-start-project-form]');
        form.elements.title.value=${JSON.stringify(workflowProjectName)};
        form.elements.dueOn.value=${JSON.stringify(workflowProjectDue)};
        form.elements.notes.value='Synthetic delivery brief.';
        form.requestSubmit();
      })()`);
      const projectLink = '.client-history-actions [data-client-history-open-project="'+workflowProjectId+'"]';
      await until(`document.querySelector(${JSON.stringify(projectLink)})&&document.querySelector('[data-client-start-project-notice]')`,
        'The project start did not acknowledge the saved project and exact native link');
      assert.equal(workflowProject?.clientContactId,workflowClientId);
      const handoff = await evaluate(`(() => {
        let detail;
        window.addEventListener('pf:open-client-history-record', event => { detail = event.detail; }, { once: true });
        document.querySelector(${JSON.stringify(projectLink)}).click();
        return detail;
      })()`);
      assert.deepEqual(handoff, {kind:'project',recordId:workflowProjectId,contactId:workflowClientId,tenantId:workflowTenant},
        'CRM must hand off the acknowledged project with its exact client and business');
      await until(`(() => {
        const detail = document.querySelector('[data-business-record-detail="${workflowProjectId}"] h2');
        return location.hash==='#page/business-projects'&&detail?.textContent===${JSON.stringify(workflowProjectName)}&&document.activeElement===detail;
      })()`,
        'Open project did not select the same saved job in the actual workspace');
      const beforeFirstInvoice=calls.length;
      await click('[data-draft-project-invoice="'+workflowProjectId+'"]');
      await until(boundComposer(workflowProjectId,workflowProjectName),
        'A verified job without a saved draft did not open a new composer bound to that job');
      assert.equal(await evaluate(`document.querySelector('${invoiceComposer} [name="clientContactId"]').value`),workflowClientId,
        'The first invoice begins with the saved client linked to the exact job');
      const firstInvoiceReads=calls.slice(beforeFirstInvoice).filter(call=>call.path==='/api/invoices');
      assert.ok(firstInvoiceReads.some(call=>call.method==='GET'&&call.scopedInvoiceRead)&&noInvoiceWrite(beforeFirstInvoice),
        'The empty draft check used the saved invoice source and created no financial record');
      await evaluate('history.back()');
      await until("location.hash==='#page/business-projects'&&document.querySelector('[data-business-hub=client-chicagoshots]')",
        'Back from the first invoice did not restore Projects');
      await evaluate('history.back()');
      await until(`location.hash==='#page/clients'&&document.querySelector('[data-client-history-start-project]')&&
        document.querySelector('[data-client-history-open-project="${workflowProjectId}"]')?.textContent===${JSON.stringify(workflowProjectName)}`,
        'Back did not return to the client and the saved Work & invoices view');
      workflowProject=null;
    }
    if (operation.id === 'projects') {
      await until("document.querySelector('[data-project-finance]')?.textContent.includes('INV-JOB-105')&&document.querySelector('[data-project-finance]')?.textContent.includes('Field rental')",
        'Projects did not load the saved job and its financial evidence in the shell');
      await evaluate("document.querySelector('[data-project-finance]').scrollIntoView({block:'start'})");
      const projectLayout=await auditState();assert.equal(projectLayout.overflow,0);
      results.push({scope,width,route:'business-projects',health:'passed',screenshot:await capture('project-finances-'+width),state:projectLayout});
      await auditProjectArchive(scope,width,click);
      await evaluate(`document.querySelector('[data-project-finance-open-invoice="${jobFinanceInvoiceId}"]').click()`);
      await until("location.hash==='#page/money'&&document.querySelector('[data-saved-invoice=synthetic-invoice-105]')?.open&&document.activeElement?.closest('[data-saved-invoice=synthetic-invoice-105]')",
        'The job invoice link did not open and focus the matching saved Accounting invoice');
      await evaluate('history.back()');
      await until("location.hash==='#page/business-projects'&&document.querySelector('[data-project-finance]')?.textContent.includes('INV-JOB-105')",
        'Back did not restore the Projects view and finances');
      const draftControl='[data-draft-project-invoice="'+jobFinanceProjectId+'"]';
      const expectedDraftIds=studioDrafts.filter(row=>forFinanceProject(row.id)).map(row=>row.id).sort();
      const draftToOpen=multipleProjectDrafts?secondJobDraftInvoiceId:jobDraftInvoiceId;
      const handoffReady=`location.hash==='#page/money'&&document.querySelector('${projectDraftChooser}')&&
        !document.querySelector('${invoiceComposer}')`;
      const beforeHandoff=calls.length;
      if(width===390)invoiceReadFault=503;
      await click(draftControl);
      if(width===390){
        await until(`location.hash==='#page/money'&&document.querySelector('[data-saved-invoices] [role="alert"]')?.textContent.includes('Saved invoices are unavailable')&&
          document.querySelector('[data-act="invoice-compose"]')?.disabled&&
          !document.querySelector('${projectDraftChooser}')&&!document.querySelector('${invoiceComposer}')`,
          'An unavailable fresh invoice source must not be treated as an empty draft list');
        invoiceReadFault=0;
        await click('[data-act="invoice-refresh"]');
      }
      await until(handoffReady,'The project invoice handoff did not wait for saved drafts');
      assert.deepEqual(await evaluate("Array.from(document.querySelector('[data-project-invoice-select]').options,option=>option.value).filter(Boolean).sort()"),
        expectedDraftIds,'Only current drafts attached to the exact project are offered');
      assert.ok(await evaluate("!document.querySelector('[data-act=invoice-compose]')"),
        'The handoff presents one explicit way to start another project invoice');
      if(width<700) assert.ok(await evaluate("document.querySelector('[data-project-invoice-summary]').getBoundingClientRect().height>0&&document.querySelector('[data-project-invoice-summary]').textContent.includes('USD')"),
        'The mobile chooser shows the amount and currency even when the select label is clipped');
      await evaluate(`document.querySelector('${projectDraftChooser}').scrollIntoView({block:'start'})`);
      const handoffLayout=await auditState();
      assert.equal(handoffLayout.overflow,0,'The project invoice handoff fits the viewport');
      results.push({scope,width,route:'money',scenario:'project-invoice-handoff',health:'passed',
        screenshot:await capture('project-invoice-handoff-'+width),state:handoffLayout});
      if(!multipleProjectDrafts){
        assert.equal(await evaluate("document.querySelector('[data-project-invoice-select]').value"),jobDraftInvoiceId,
          'The sole existing draft is selected immediately');
      }else{
        assert.ok(await evaluate("document.querySelector('[data-project-invoice-open-draft]').disabled"),
          'With several drafts, opening one requires an explicit selection');
        await evaluate(`(() => {
          const selected=document.querySelector('[data-project-invoice-select]');
          selected.value=${JSON.stringify(draftToOpen)};
          selected.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
      }
      await click('[data-project-invoice-open-draft]');
      await until(`(() => {
        const saved=document.querySelector('[data-saved-invoice="${draftToOpen}"]');
        return location.hash==='#page/money'&&saved?.open&&document.activeElement===saved.querySelector('summary')&&
          !document.querySelector('${projectDraftChooser}')&&!document.querySelector('${invoiceComposer}');
      })()`,'Continuing from the project did not focus the exact existing Accounting draft');
      await evaluate('history.back()');
      await until(`location.hash==='#page/business-projects'&&document.querySelector('${draftControl}')`,
        'Back from the existing invoice did not restore the Projects route');
      await click(draftControl);
      await until(handoffReady,'The existing drafts were unavailable on returning to the project');
      await click('[data-project-invoice-cancel]');
      await until(`location.hash==='#page/money'&&!document.querySelector('${projectDraftChooser}')&&!document.querySelector('${invoiceComposer}')`,
        'Cancel closes the handoff without opening a composer');
      await evaluate('history.back()');
      await until(`location.hash==='#page/business-projects'&&document.querySelector('${draftControl}')`,
        'Back after cancel did not restore the Projects route');
      await click(draftControl);
      await until(handoffReady,'The existing drafts were unavailable after canceling the previous handoff');
      await click('[data-project-invoice-new]');
      await until(boundComposer(jobFinanceProjectId,'Synthetic tournament project'),
        'An explicit separate invoice did not open a composer bound to the saved job');
      await evaluate('history.back()');
      await until(`location.hash==='#page/business-projects'&&document.querySelector('${draftControl}')`,
        'Back from the separate invoice did not restore the Projects route');
      const projectInvoiceReads=calls.slice(beforeHandoff).filter(call=>call.path==='/api/invoices');
      assert.ok(projectInvoiceReads.length>=(width===390?4:3)&&projectInvoiceReads.every(call=>call.method==='GET'&&call.scopedInvoiceRead),
        'Each project handoff verified the current invoices in the signed-in workspace');
      assert.ok(noInvoiceWrite(beforeHandoff),'Opening or composing an invoice never submits a financial record');
    }
    if (operation.id !== 'invoices') {
      await evaluate('history.back()');
      await until("location.hash==='#page/chicagoshots' && document.querySelector('[data-cs-operation=invoices]')",'Back did not restore the Studio shortcuts');
    }
  }
  await until("document.querySelector('.finance-stats')?.innerText.includes('$190.00')&&document.querySelector('[data-finance-filter]')",'Finance did not load the source ledger');
  await evaluate("(()=>{const currency=document.querySelector('[data-finance-currency]');currency.value='EUR';currency.dispatchEvent(new Event('change'));})()");
  await until("document.querySelector('.finance-stats').innerText.includes('€250.00')&&document.querySelector('.finance-table').innerText.includes('Synthetic euro entry')");
  const money=await auditState();assert.equal(money.overflow,0);
  results.push({scope,width,route:'money',health:'passed',screenshot:await capture('finance-'+width),state:money});
  await evaluate("(()=>{const form=document.querySelector('[data-finance-question]');form.elements.question.value='Review the recorded cash flow';form.requestSubmit();})()");
  await until("document.querySelector('[data-phantomai-chat-input]')?.value.includes('€250.00 net flow')",'Finance did not prefill scoped source context in PhantomBot');
  await auditOpenReceivables(scope,width);
  await auditBillingActivity(scope,width);
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(verifiedPaidInvoices)for(const width of [390,1440]){
  const auditScope=width===390?scopes[0]:firstProjectAdmin;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const status=node('[data-invoice-status]');
  const evidence=node('[data-invoice-paid-evidence-status]');
  const row=id=>node('[data-saved-invoice="'+id+'"]');
  const summary=id=>row(id)+'?.querySelector("summary")?.textContent';
  const shown="[...document.querySelectorAll('[data-saved-invoice]')].map(row=>row.dataset.savedInvoice)";
  const includes=id=>shown+'.includes('+JSON.stringify(id)+')';
  const omitted=id=>'!('+includes(id)+')';
  const listIs=ids=>'JSON.stringify('+shown+'.sort())==='+JSON.stringify(JSON.stringify(ids.slice().sort()));
  const choose=value=>evaluate('(()=>{const field='+status+
    ';field.value='+JSON.stringify(value)+';field.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const click=selector=>evaluate(node(selector)+'.click()');
  const refresh=()=>click('[data-act="invoice-refresh"]');
  const paidLabel=id=>summary(id)+'?.includes("Paid · matched")';
  const legacyLabel=summary(paidMatchLegacyId)+'?.includes("Paid · recorded")';
  const ready='location.hash==="#page/money"&&'+status;
  const captureView=async name=>{
    assert.equal((await auditState()).overflow,0,name+' fits the viewport');
    results.push({scope:auditScope.key,width,route:name,health:'passed',screenshot:await capture(name+'-'+width)});
  };
  paidMatchEvidenceMode='ready';
  paidMatchLedgerVersion=1;
  paidMatchLedgerRows=initialPaidMatchLedger(auditScope.tenant);
  releasePaidMatchReads=[];
  const before=calls.length,beforeErrors=pageErrors.length;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+auditScope.key+'&paidMatch='+width+'#page/money'});
  await until(ready+'&&'+paidLabel(paidMatchFullId)+'&&'+legacyLabel,
    'Saved invoices show verified payment separately from the prior recorded paid status');
  await choose('paid');
  await until(status+'?.value==="paid"&&'+listIs([paidMatchFullId,paidMatchLegacyId])+'&&'+paidLabel(paidMatchFullId),
    'Paid includes the raw sent invoice with a full exact match and the legacy record only');
  await captureView('accounting-paid-matches');
  await choose('sent');
  await until(status+'?.value==="sent"&&'+listIs([paidMatchPartialId,paidMatchFutureId,paidMatchOverId,paidMatchRecordId])+
    '&&'+summary(paidMatchPartialId)+'?.includes("Issued · recorded")',
    'Sent excludes exactly covered current payments and keeps partial, future and excess matches');
  await choose('open-balance');
  await until(status+'?.value==="open-balance"&&'+node('[data-invoice-aging]')+'&&'+omitted(paidMatchFullId)+'&&'+includes(paidMatchPartialId),
    'The fully covered invoice remains absent from Open balances');
  const paymentFilter=width<500?'all':'open-balance';
  if(paymentFilter==='all')await choose(paymentFilter);
  await until(status+'?.value==='+JSON.stringify(paymentFilter)+'&&'+row(paidMatchRecordId)+'?.querySelector("[data-act=invoice-record-payment]")',
    'The remaining balance is payable from the native saved invoice');
  await evaluate(row(paidMatchRecordId)+'.querySelector("summary").click()');
  await click('[data-saved-invoice="'+paidMatchRecordId+'"] [data-act="invoice-record-payment"]');
  const form=node('[data-invoice-record-payment-form][data-id="'+paidMatchRecordId+'"]');
  await until(form+'?.elements.amount','The native received payment form opens on the exact invoice');
  await evaluate('(()=>{const form='+form+
    ';form.elements.amount.value="25.00";form.elements.receivedOn.value="2026-12-12";form.requestSubmit();})()');
  if(paymentFilter==='open-balance'){
    const viewPaid='[data-act="invoice-view-paid"][data-id="'+paidMatchRecordId+'"]';
    await until(status+'?.value==="open-balance"&&'+omitted(paidMatchRecordId)+'&&'+node(viewPaid),
      'Recording a full payment preserves the collection filter and offers the same paid invoice');
    await click(viewPaid);
  }
  await until(status+'?.value==="all"&&'+paidLabel(paidMatchRecordId)+'&&'+row(paidMatchRecordId)+'?.open',
    'The verified ledger receipt changes the same saved invoice to Paid in the list immediately');
  await choose('paid');
  await until(status+'?.value==="paid"&&'+listIs([paidMatchFullId,paidMatchLegacyId,paidMatchRecordId]),
    'The invoice balanced by the newly recorded payment appears in Paid');

  paidMatchEvidenceMode='hold';
  await refresh();
  await until(evidence+'?.textContent.includes("Checking matched payments")',
    'Paid shows the in-flight matched payment check');
  assert.ok(await evaluate(omitted(paidMatchFullId)+'&&'+omitted(paidMatchRecordId)),
    'A pending authoritative refresh cannot keep previously inferred paid records visible');
  paidMatchEvidenceMode='unavailable';
  for(const respond of releasePaidMatchReads.splice(0))respond();
  await until(evidence+'?.textContent.includes("could not be verified")&&'+legacyLabel,
    'Paid preserves legacy records and reports unavailable matched evidence without claiming a verified empty status');
  assert.ok(await evaluate(listIs([paidMatchLegacyId])),
    'An unavailable strict source does not fall back to unverified matches');
  await captureView('accounting-paid-unavailable');

  paidMatchEvidenceMode='ready';
  paidMatchLedgerVersion++;
  paidMatchLedgerRows=paidMatchLedgerRows.map(ledgerRow=>{
    if(ledgerRow.invoiceMatch?.invoiceId!==paidMatchFullId)return ledgerRow;
    const detached={...ledgerRow};
    delete detached.invoiceMatch;
    return detached;
  });
  await refresh();
  await until(listIs([paidMatchLegacyId,paidMatchRecordId])+'&&'+paidLabel(paidMatchRecordId)+'&&!'+evidence,
    'Refreshing after unmatching removes the original invoice from Paid without removing the saved payment from the ledger');
  await choose('sent');
  await until(status+'?.value==="sent"&&'+summary(paidMatchFullId)+'?.includes("Issued · recorded")&&'+omitted(paidMatchRecordId),
    'The original invoice returns to Sent when its current match is removed');
  await choose('open-balance');
  await until(status+'?.value==="open-balance"&&'+includes(paidMatchFullId)+'&&'+omitted(paidMatchRecordId),
    'The refreshed Open balances worklist includes the original invoice with its restored balance');
  const requests=calls.slice(before).filter(call=>/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path));
  assert.equal(requests.filter(call=>call.fixture==='paid-match-payment-recorded').length,1);
  assert.deepEqual(requests.filter(call=>!['GET','HEAD'].includes(call.method)).map(call=>call.path),[paidMatchPaymentPath],
    'Selecting, refreshing, and revisiting invoice filters never write or change persisted invoice status');
  assert.ok(requests.some(call=>call.fixture==='paid-match-strict-ledger'));
  if(width===390){
    const beforeMember=calls.length;
    await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+firstProjectMember.key+'#page/money'});
    await until(ready+'&&'+summary(paidMatchFullId)+'?.includes("Issued · recorded")&&'+legacyLabel,
      'A ChicagoShots member sees recorded statuses without manager-only matched evidence');
    await choose('paid');
    await until(status+'?.value==="paid"&&'+listIs([paidMatchLegacyId]),
      'Read-only Paid filtering retains the existing recorded-paid view');
    assert.ok(calls.slice(beforeMember).every(call=>call.fixture!=='paid-match-strict-ledger'&&
      (call.path!==paidMatchPaymentPath||call.method!=='POST')),
      'A read-only user never requests manager payment evidence or records a payment');
  }
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  paidMatchEvidenceMode='ready';
  releasePaidMatchReads=[];
 }
 if(openReceivables)for(const width of[390,1440]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await auditOpenReceivables('chicagoshots-owner',width);
 }
 if(billingActivity)for(const width of[390,1440]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await auditBillingActivity('chicagoshots-owner',width);
 }
 if(projectOutcomes)for(const width of[390,1440]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await auditProjectOutcomes('chicagoshots-owner',width);
 }
 if(requestProjectLink)for(const width of [390,1440]){
  const scope='chicagoshots-owner', before=calls.length;
  requestProjectWrongSource=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/business-bookings'});
  const requestButton='[data-prd-open="'+requestFixtureId+'"]', linkedButton='[data-prd-plan-open]';
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  await until("location.hash==='#page/business-bookings'&&document.querySelector("+JSON.stringify(requestButton)+")", 'Original client requests did not load');
  await click(requestButton);
  await until("document.querySelector('[data-prd-plan-open]')?.textContent.trim()==='Open in Projects'", 'The saved request did not offer its native Projects link');
  await click(linkedButton);
  await until(`(() => {
    const detail=document.querySelector('[data-business-record-detail="${requestLinkedProjectId}"] h2');
    return location.hash==='#page/business-projects'&&detail?.textContent===${JSON.stringify(requestLinkedRecord.title)}&&document.activeElement===detail;
  })()`,'Projects did not select and focus the exact request-linked record');
  const projectLayout=await auditState();assert.equal(projectLayout.overflow,0);
  results.push({scope,width,route:'request-linked-project',health:'passed',screenshot:await capture('request-linked-project-'+width),state:projectLayout});
  await click('[data-open-original-project-request]');
  await until("location.hash==='#page/business-bookings'&&document.querySelector("+JSON.stringify(requestButton)+")?.getAttribute('aria-pressed')==='true'&&document.querySelector('[data-prd-detail]')?.textContent.includes('Full original brief')&&document.querySelector('[data-prd-plan-open]')",
    'The linked project did not open the exact original brief and saved plan');
  requestProjectWrongSource=true;
  await click(linkedButton);
  await until("location.hash==='#page/business-projects'&&document.querySelector('.business-notice')?.textContent.includes('linked to this request could not be verified')",
    'An incorrect request relationship was not rejected on the Projects read');
  assert.ok(await evaluate("!document.querySelector('[data-business-record-detail]')&&!document.querySelector('[data-draft-project-invoice]')"),
    'A mismatched source cannot focus another job or expose its invoice action');
  assert.ok(calls.slice(before).filter(call=>call.path.includes('/project-booking')||call.path.includes('/project-handoff')||call.path==='/api/business-workspaces/records')
    .every(call=>call.method==='GET'),'Opening a saved request and its linked project only reads workspace records');
 }
 let printedInvoiceData;
 if(documentInvoiceReview||invoiceOriginalMode||nativeInvoiceImport){
  await cdp.send('Page.navigate',{url:origin+'/audit/printed-invoice.html'});
  await until("document.readyState==='complete'&&document.querySelector('tbody')?.rows.length===2",
    'The browser invoice print fixture must be laid out before print');
  const printed=await cdp.send('Page.printToPDF',{displayHeaderFooter:false,printBackground:true});
  printedInvoiceData=printed.data;
  const printedBytes=Buffer.from(printedInvoiceData,'base64');
  assert.match(printedBytes.subarray(0,8).toString(),/^%PDF-/u);
  assert.match(printedBytes.toString('latin1'),/\/FlateDecode/u,'The printed file uses compressed PDF streams');
  writeFileSync(path.join(artifacts,printedInvoice.name),printedBytes);
  if(nativeInvoiceImport){
   nativePdfBytes=printedBytes;
   const image=await cdp.send('Page.captureScreenshot',{format:'png'});
   nativeScanBytes=Buffer.from(image.data,'base64');
   assert.equal(nativeScanBytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a',
     'Manual fallback uses a real browser-generated image with no selectable text');
  }
  if(invoiceOriginalMode){
   // The alternate fixture differs in its final PDF comment, preserving a valid but independently identifiable file.
   invoiceOriginalPayloads=invoiceOriginalNames.map((fileName,index)=>{
     const bytes=index?Buffer.concat([printedBytes,Buffer.from('\n% Synthetic replacement invoice\n')]):printedBytes;
     return {bytes,metadata:{fileName,mediaType:'application/pdf',byteLength:bytes.length,
       sha256:createHash('sha256').update(bytes).digest('hex')}};
   });
  }
 }
 if(documentInvoiceReview)for(const width of [390,1440]){
  const owner=scopes[0].key,member=firstProjectMember.key;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const open=(identity,scenario,page='phantomai')=>cdp.send('Page.navigate',{
    url:origin+'/app/index.html?auditScope='+identity+'&invoiceReview='+scenario+'-'+width+'#page/'+page,
  });
  const chat="location.hash==='#page/phantomai'";
  const accounting="location.hash==='#page/money'";
  const chatForm='[data-phantomai-chat-form]';
  const picker=chatForm+' input[type=file]';
  const review='[data-invoice-create]';
  const composer='[data-invoice-document-review]';
  const field=name=>node(composer+' [name="'+name+'"]');
  const saved='[data-saved-invoice="'+documentInvoiceSavedId+'"]';
  const before=calls.length,beforeErrors=pageErrors.length;
  const financeWrites=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    (call.path.startsWith('/api/invoices')||call.path.startsWith('/api/finance/')));
  const upload=async(name,source,expectedMessage='I found invoice details.',prompt='',mime='text/plain')=>{
    await until(chat+'&&'+node(picker),'PhantomBot opens with the native attachment picker');
    const content=mime==='application/pdf'
      ? 'Uint8Array.from(atob('+JSON.stringify(source)+'),character=>character.charCodeAt(0))'
      : JSON.stringify(source);
    await evaluate('(()=>{const files=new DataTransfer();files.items.add(new File(['+content+'],'+
      JSON.stringify(name)+',{type:'+JSON.stringify(mime)+'}));const input='+node(picker)+
      ';input.files=files.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await until(node('[data-att-id]')+'?.textContent.includes('+JSON.stringify(name)+')&&!'+node('[data-att-id] i'),
      'The native attachment parser reads '+name);
    if(prompt)await evaluate(node(chatForm+' textarea')+'.value='+JSON.stringify(prompt));
    await evaluate(node(chatForm)+'.requestSubmit()');
    await until(node('[data-phantomai-chat-log]')+'?.textContent.includes('+JSON.stringify(expectedMessage)+')&&'+
      node(chatForm+' button[type=submit]:not([data-phantombot-stop])'),
      'PhantomBot renders the upload analysis without an invoice write');
  };
  savedDocumentInvoice=null;
  expectedDocumentInvoice=documentInvoice;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(owner,'standard','money');
  const ordinaryComposer='[data-invoice-composer]';
  const newInvoice='[data-act=invoice-compose]:not(:disabled)';
  await until(accounting+'&&'+node(newInvoice),'The standard native invoice action remains available');
  await click(newInvoice);
  await until(node(ordinaryComposer+' form'));
  assert.equal(await evaluate(node(ordinaryComposer+' [name=currency]')+'.value'),'USD',
    'The standard invoice draft retains its usual default currency');
  assert.ok(await evaluate(node(ordinaryComposer+' [name=issueDate]')+'.value&&!'+node(composer)),
    'Ordinary drafts retain their date default and never become a document review');
  assert.deepEqual(financeWrites(),[]);
  await open(owner,'known');
  await upload(documentInvoice.name,namedDocumentInvoiceText,'I found invoice details.',
    'Use the Accounting API to review this invoice');
  await until(node(review)+'?.textContent.trim()==="Review invoice draft"','A readable invoice offers explicit review in Accounting');
  assert.deepEqual(financeWrites(),[]);
  await click(review);
  await until(accounting+'&&'+field('issueDate')+
    '?.value==='+JSON.stringify(documentInvoice.issueDate),'The native Accounting editor opens with the historical invoice date');
  assert.equal(await evaluate(field('dueDate')+'.value'),documentInvoice.dueDate);
  assert.equal(await evaluate(field('currency')+'.value'),documentInvoice.currency);
  assert.equal(await evaluate(field('purchaseOrderNumber')+'.value'),documentInvoice.purchaseOrderNumber);
  assert.ok(await evaluate(field('notes')+'.value.includes('+JSON.stringify(documentInvoice.reference)+')&&'+
    field('notes')+'.value.includes('+JSON.stringify(documentInvoice.name)+')'));
  const itemRows='[data-invoice-document-review] [data-invoice-line]';
  assert.deepEqual(await evaluate('[...document.querySelectorAll('+JSON.stringify(itemRows)+')].map(row=>[row.querySelector("[name=description]").value,'+
    'Number(row.querySelector("[name=quantity]").value),Number(row.querySelector("[name=unitPrice]").value)])'),
    documentInvoice.lineItems.map(row=>[row.description,row.quantity,row.unitPriceMinor/100]));
  assert.deepEqual(financeWrites(),[],'The upload, inspection and Accounting handoff write no invoice');
  assert.equal((await auditState()).overflow,0);
  results.push({scope:owner,width,route:'document-invoice-review',health:'passed',screenshot:await capture('document-invoice-review-'+width)});
  await evaluate(node(composer+' [data-invoice-draft]')+'.requestSubmit()');
  await until(accounting+'&&'+node(saved)+'?.open','Explicit Save records and opens the saved native invoice');
  assert.deepEqual(financeWrites().map(call=>call.fixture),['document-review-explicit-invoice-saved']);
  assert.ok(await evaluate(node(saved)+'.textContent.includes("Saved source: Document analysis")'));
  await evaluate('history.back()');
  await until(chat+'&&'+node(review+':not(:disabled)'), 'Back restores the same scoped PhantomBot invoice review');
  await click(review);
  await until(accounting+'&&'+node(saved)+'?.open&&!'+node(composer),
    'Reopening the same analysis uses the saved invoice instead of composing another draft');
  assert.deepEqual(financeWrites().map(call=>call.fixture),['document-review-explicit-invoice-saved']);

  await open(owner,'unknown');
  await upload(incompleteDocumentInvoice.name,incompleteDocumentInvoice.text);
  await until(node(review)+'?.textContent.trim()==="Review invoice draft"');
  await click(review);
  await until(accounting+'&&'+field('issueDate'),'Incomplete source still opens a review for the owner');
  for(const name of ['issueDate','dueDate','currency']){
    assert.equal(await evaluate(field(name)+'.value'),'','Unknown '+name+' stays blank for explicit review');
  }
  assert.equal(await evaluate(node(composer+' [data-invoice-draft]')+'.checkValidity()'),false);
  assert.deepEqual(financeWrites().map(call=>call.fixture),['document-review-explicit-invoice-saved']);
  results.push({scope:owner,width,route:'document-invoice-incomplete-review',health:'passed',
    screenshot:await capture('document-invoice-incomplete-review-'+width)});

  const beforeMember=calls.length;
  await open(member,'member');
  await upload(documentInvoice.name,namedDocumentInvoiceText,'Owner or admin access is required to review an invoice draft');
  assert.ok(await evaluate('!'+node(review)+'||'+node(review)+'?.disabled||'+node(review)+'?.getAttribute("aria-disabled")==="true"'),
    'The member receives no usable invoice review action');
  assert.ok(await evaluate(chat+'&&!'+node(composer)));
  assert.ok(calls.slice(beforeMember).every(call=>!call.path.startsWith('/api/invoices')),
    'Member document analysis never enters the invoice API');
  assert.ok(!calls.slice(before).some(call=>call.method==='POST'&&
    /^\/phantom-ai\/(?:hermes\/chat|hermes-acp\/sessions|chat)/u.test(call.path)),
    'Invoice attachments are reviewed locally without a model prompt');
  assert.deepEqual(financeWrites().map(call=>call.fixture),['document-review-explicit-invoice-saved']);

  savedDocumentInvoice=null;
  expectedDocumentInvoice=printedInvoice;
  const beforePdf=calls.length;
  await open(owner,'printed');
  await until(chat+'&&'+node(picker),'The browser printed PDF has a fresh owner attachment session');
  const externalBeforePdf=blocked.length;
  await upload(printedInvoice.name,printedInvoiceData,'I found invoice details.',
    'Use the Accounting API to review this invoice','application/pdf');
  await until(node(review)+'?.textContent.trim()==="Review invoice draft"',
    'The compressed Chromium PDF offers explicit Accounting review');
  await click(review);
  await until(accounting+'&&'+field('issueDate')+'?.value==='+JSON.stringify(printedInvoice.issueDate),
    'The printed PDF preserves its issue date on native Accounting handoff');
  assert.equal(await evaluate(field('clientName')+'.value'),printedInvoice.client);
  assert.equal(await evaluate(field('dueDate')+'.value'),printedInvoice.dueDate);
  assert.equal(await evaluate(field('currency')+'.value'),printedInvoice.currency);
  assert.ok(await evaluate(field('notes')+'.value.includes('+JSON.stringify(printedInvoice.reference)+')&&'+
    field('notes')+'.value.includes('+JSON.stringify(printedInvoice.name)+')'));
  assert.deepEqual(await evaluate('[...document.querySelectorAll('+JSON.stringify(itemRows)+')].map(row=>[row.querySelector("[name=description]").value,'+
    'Number(row.querySelector("[name=quantity]").value),Number(row.querySelector("[name=unitPrice]").value)])'),
    printedInvoice.lineItems.map(row=>[row.description,row.quantity,row.unitPriceMinor/100]),
    'Printed table columns recover their exact descriptions, quantities and rates');
  assert.deepEqual(financeWrites().map(call=>call.fixture),['document-review-explicit-invoice-saved'],
    'Picking and reviewing a printed PDF performs no financial write');
  assert.equal(blocked.length,externalBeforePdf,'PDF extraction and review do not contact another host');
  assert.ok(!calls.slice(beforePdf).some(call=>call.method==='POST'&&
    /^\/phantom-ai\/(?:hermes\/chat|hermes-acp\/sessions|chat)/u.test(call.path)),
    'Printed PDF review sends no model request');
  assert.equal((await auditState()).overflow,0);
  results.push({scope:owner,width,route:'document-invoice-printed-pdf-review',health:'passed',
    screenshot:await capture('document-invoice-printed-pdf-review-'+width)});
  await evaluate(node(composer+' [data-invoice-draft]')+'.requestSubmit()');
  await until(accounting+'&&'+node(saved)+'?.open','Explicit Save persists the printed PDF invoice draft');
  assert.deepEqual(financeWrites().map(call=>call.fixture),[
    'document-review-explicit-invoice-saved','document-review-explicit-invoice-saved',
  ]);
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }

 if(nativeInvoiceImport)for(const width of [390,1440]){
  const manager=width===390?scopes[0].key:firstProjectAdmin.key;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const open=(key,scenario)=>cdp.send('Page.navigate',{
    url:origin+'/app/index.html?auditScope='+key+'&invoiceImport='+scenario+'-'+width+'#page/money',
  });
  const accounting="location.hash==='#page/money'";
  const invoices='[data-saved-invoices]';
  const start='[data-act="invoice-import"]:not(:disabled)';
  const picker='[data-invoice-import-file]';
  const composer='[data-invoice-import-review]';
  const save=composer+' [data-invoice-save]:not(:disabled)';
  const form=composer+' [data-invoice-draft]';
  const field=name=>node(composer+' [name="'+name+'"]');
  const rows=composer+' [data-invoice-line]';
  const saved='[data-saved-invoice="'+nativeImportedInvoiceId+'"]';
  const scanned='[data-saved-invoice="'+nativeScannedInvoiceId+'"]';
  const legacy='[data-saved-invoice="'+nativeLegacyInvoiceId+'"]';
  const search='[data-invoice-search]';
  const setSearch=async value=>evaluate('(()=>{const input='+node(search)+';input.value='+JSON.stringify(value)+
    ';input.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const before=calls.length,beforeErrors=pageErrors.length;
  const writes=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    /^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path));
  const record=(route,suffix)=>{results.push({scope:manager,width,route,health:'passed',screenshot:suffix});};
  const stage=async(name,bytes,mime)=>{
    await until(accounting+'&&'+node(start), 'ChicagoShots Accounting exposes Import customer invoice to managers');
    assert.equal(await evaluate(node(start)+'.textContent.trim()'),'Import customer invoice');
    await click(start);
    await until(node(picker),'The native import action has an Accounting file picker');
    const externalBefore=blocked.length,writeCount=writes().length;
    await evaluate('(()=>{const bytes=Uint8Array.from(atob('+JSON.stringify(bytes.toString('base64'))+'),character=>character.charCodeAt(0));'+
      'const files=new DataTransfer();files.items.add(new File([bytes],'+JSON.stringify(name)+',{type:'+JSON.stringify(mime)+'}));'+
      'const input='+node(picker)+';input.files=files.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await until(node(form)+'&&'+node(composer)+'?.textContent.includes('+JSON.stringify(name)+')',
      'The local file opens the Accounting review and identifies the selected original');
    assert.equal(writes().length,writeCount,'Selecting and reviewing an original must not persist any records');
    assert.equal(blocked.length,externalBefore,'Review of an original must not contact an external domain');
  };
  const setField=async(name,value)=>evaluate('(()=>{const input='+field(name)+';input.value='+JSON.stringify(value)+
    ';input.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const reviewedItems=()=>evaluate('[...document.querySelectorAll('+JSON.stringify(rows)+')].map(row=>['+
    'row.querySelector("[name=description]").value,Number(row.querySelector("[name=quantity]").value),'+
    'Number(row.querySelector("[name=unitPrice]").value)])');
  const markIssued=()=>click(composer+' [name="alreadyIssued"]');
  const actualDate=field('issuedOn');

  nativeInvoiceRecords=[nativeLegacyInvoice];
  nativeInvoiceImports.clear();
  nativeImportRev=1;
  nativeImportLoseAck=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(manager,'pdf');
  await stage(printedInvoice.name,nativePdfBytes,'application/pdf');
  assert.equal(await evaluate(field('clientName')+'.value'),printedInvoice.client);
  assert.equal(await evaluate(field('issueDate')+'.value'),printedInvoice.issueDate);
  assert.equal(await evaluate(field('dueDate')+'.value'),printedInvoice.dueDate);
  assert.equal(await evaluate(field('currency')+'.value'),printedInvoice.currency);
  assert.equal(await evaluate(field('originalInvoiceNumber')+'?.value'),printedInvoice.reference,
    'PDF review prefills the number read from the original');
  assert.deepEqual(await reviewedItems(),printedInvoice.lineItems.map(row=>[row.description,row.quantity,row.unitPriceMinor/100]));
  await until(field('clientContactId')+'?.querySelector(\'option[value="'+workflowClientId+'"]\')',
    'The owner can choose a current saved CRM contact in the import review');
  await evaluate('(()=>{const select='+field('clientContactId')+';select.value='+JSON.stringify(workflowClientId)+
    ';select.dispatchEvent(new Event("change",{bubbles:true}));})()');
  assert.equal(await evaluate(field('clientName')+'.value'),printedInvoice.client,
    'Linking a current CRM contact preserves the billed name printed on the original');
  assert.equal(await evaluate(node(save)+'.textContent.trim()'),'Save draft and original');
  assert.ok(await evaluate('Boolean('+field('alreadyIssued')+')'),'Accounting offers an explicit already-issued choice');
  assert.equal(await evaluate(field('alreadyIssued')+'.checked'),false,'Import offers a draft by default');
  await markIssued();
  await until(actualDate+'&&!'+actualDate+'.disabled','Choosing already issued exposes the actual issue date');
  assert.equal(await evaluate(actualDate+'.value'),'','The original invoice date must never seed actual issuance');
  assert.equal(await evaluate(node(form)+'.checkValidity()'),false,'Issued import requires an explicit actual date');
  await evaluate(node(form)+'.requestSubmit()');
  assert.equal(writes().length,0,'Toggling the option or attempting to save it blank must make no writes');
  assert.equal(await evaluate(field('issueDate')+'.value'),printedInvoice.issueDate,'The document date remains independent');
  await setField('issuedOn','2099-12-31');
  assert.equal(await evaluate(node(form)+'.checkValidity()'),false,'Actual issuance cannot be dated in the future');
  await evaluate(node(form)+'.requestSubmit()');
  assert.equal(writes().length,0,'A future actual date must not write');
  await setField('issuedOn',nativeActualIssueDate);
  assert.equal(await evaluate(node(save)+'.textContent.trim()'),'Save issued invoice and original');
  assert.equal((await auditState()).overflow,0);
  record('native-invoice-import-review',await capture('native-invoice-import-review-'+width));

  await setField('unitPrice','54.25');
  nativeImportLoseAck=true;
  await click(save);
  await until(node(save)+'?.textContent.trim()==="Retry original import"',
    'A lost acknowledgement keeps the original issued import ready for exact retry');
  assert.deepEqual(writes().map(call=>call.fixture),['native-invoice-import-ack-lost']);
  assert.equal(nativeInvoiceRecords.length,2,'The first write committed exactly one invoice despite the lost response');
  await click(save);
  await until(node(saved)+'?.open&&!'+node(composer)+'&&'+node(saved+' [data-invoice-issued-on]')+
    '?.dateTime==='+JSON.stringify(nativeActualIssueDate),
    'Exact retry must reopen the existing issued invoice and preserve the actual issue date');
  assert.equal(nativeImportRev,2,'Retry must not create a second invoice revision');
  assert.deepEqual(writes().map(call=>call.fixture),['native-invoice-import-ack-lost','native-invoice-import-replayed']);
  assert.equal(writes()[0].requestId,writes()[1].requestId);
  assert.ok(await evaluate(node(saved)+'.textContent.includes('+JSON.stringify(printedInvoice.name)+')'));
  assert.ok(await evaluate(node(saved+' [data-invoice-original-number]')+'?.textContent.includes('+JSON.stringify(printedInvoice.reference)+')'),
    'The saved card displays the original invoice number');
  assert.ok(await evaluate(node(saved+' > summary')+'?.textContent.includes("INV-NATIVE-IMPORT-01")'),
    'The saved card retains its independent canonical accounting number');
  assert.equal(nativeInvoiceRecords[0].totalMinor,15200,'Saved total uses the explicitly reviewed rate');
  assert.equal(nativeInvoiceRecords[0].status,'sent');
  assert.equal(nativeInvoiceRecords[0].issueDate,printedInvoice.issueDate);
  assert.equal(nativeInvoiceRecords[0].issuedOn,nativeActualIssueDate);
  assert.ok(await evaluate(node(saved)+'.textContent.includes('+JSON.stringify('Invoice date '+printedInvoice.issueDate)+')'),
    'The saved invoice displays the original document date independently of actual issuance');

  await open(manager,'renamed-original');
  await stage(nativeRenamedInvoice,nativePdfBytes,'application/pdf');
  await setField('clientName','Synthetic edited duplicate client');
  await setField('originalInvoiceNumber',nativeDuplicateReference);
  await markIssued();
  await until(actualDate+'&&!'+actualDate+'.disabled');
  assert.equal(await evaluate(actualDate+'.value'),'','Reimport never guesses an actual issue date');
  await setField('issuedOn',nativeDuplicateIssueDate);
  await click(save);
  await until(node(saved)+'?.open&&!'+node(composer)+'&&document.body.textContent.includes("Original already saved with")',
    'A new import with the same bytes opens the existing invoice even after a filename change');
  assert.deepEqual(writes().map(call=>call.fixture),['native-invoice-import-ack-lost','native-invoice-import-replayed',
    'native-invoice-import-duplicate']);
  assert.notEqual(writes()[1].requestId,writes()[2].requestId,'A second upload must use a fresh key');
  assert.equal(nativeImportRev,2,'A new duplicate import does not update the invoice');
  assert.equal(nativeInvoiceRecords[0].clientName,printedInvoice.client,'Duplicate review changes must not update the saved invoice');
  assert.equal(nativeInvoiceRecords[0].originalAttachment.fileName,printedInvoice.name);
  assert.equal(nativeInvoiceRecords[0].originalInvoiceNumber,printedInvoice.reference,'An identical original cannot rewrite its saved reference');
  assert.equal(nativeInvoiceRecords[0].issuedOn,nativeActualIssueDate,'A duplicate cannot rewrite confirmed issuance');
  assert.equal(await evaluate(node(saved+' [data-invoice-issued-on]')+'.dateTime'),nativeActualIssueDate);
  record('native-invoice-import-deduplicated',await capture('native-invoice-import-deduplicated-'+width));

  await open(manager,'scan');
  await stage(nativeScannedInvoice.name,nativeScanBytes,'image/png');
  assert.ok(await evaluate(node(composer)+'?.textContent.includes("Enter the invoice details from the original file.")'));
  for(const name of ['clientName','issueDate','dueDate','currency','description','unitPrice','originalInvoiceNumber']){
    assert.equal(await evaluate(field(name)+'.value'),'','Manual image review must leave '+name+' blank');
  }
  assert.equal(await evaluate(node(form)+'.checkValidity()'),false,'A scan cannot save without reviewed fields');
  record('native-invoice-import-scan',await capture('native-invoice-import-scan-'+width));
  for(const [name,value] of Object.entries({
    clientName:nativeScannedInvoice.client,issueDate:nativeScannedInvoice.issueDate,dueDate:nativeScannedInvoice.dueDate,
    currency:nativeScannedInvoice.currency,description:nativeScannedInvoice.lineItems[0].description,quantity:'1',unitPrice:'72.50',
    originalInvoiceNumber:nativeScannedInvoice.reference,
  }))await setField(name,value);
  await click(save);
  await until(node(scanned)+'?.open&&!'+node(composer)+'&&document.body.textContent.includes("Draft and original saved")',
    'Reviewed scan details and the unchanged image must save together');
  assert.deepEqual(writes().map(call=>call.fixture),['native-invoice-import-ack-lost','native-invoice-import-replayed',
    'native-invoice-import-duplicate','native-invoice-import-saved']);
  assert.equal(nativeImportRev,3);
  assert.equal(nativeInvoiceRecords.length,3);
  assert.equal(nativeInvoiceRecords.find(row=>row.id===nativeScannedInvoiceId)?.status,'draft');
  assert.equal(nativeInvoiceRecords.find(row=>row.id===nativeScannedInvoiceId)?.issuedOn,undefined);
  assert.ok(await evaluate(node(scanned+' [data-invoice-original-number]')+'?.textContent.includes('+JSON.stringify(nativeScannedInvoice.reference)+')'),
    'The saved scan shows the manually reviewed original number');
  await click(scanned+' [data-act="invoice-issue-open"]');
  const savedDraftIssueDate=scanned+' [data-finance-invoice-issue-form] [name="issuedOn"]';
  await until(node(savedDraftIssueDate),'A saved document-derived draft has an explicit issue date form');
  assert.equal(await evaluate(node(savedDraftIssueDate)+'.value'),'',
    'Opening Record issued for an existing imported draft leaves actual issuance blank');
  await click(scanned+' [data-act="invoice-issue-cancel"]');
  assert.equal(writes().length,4,'Opening and canceling the saved draft issuer leaves both invoice and ledger untouched');

  await setSearch(printedInvoice.reference.toLowerCase());
  await until(node(saved)+'&&!'+node(scanned)+'&&!'+node(legacy),'Accounting can find the exact saved invoice using its printed number');
  await setSearch(nativeScannedInvoice.reference);
  await until(node(scanned)+'&&!'+node(saved)+'&&!'+node(legacy),'Accounting can find the saved scan using its reviewed number');
  await setSearch(nativeLegacyInvoiceReference);
  await until(node(legacy)+'&&!'+node(scanned)+'&&!'+node(saved),'Earlier imports remain searchable by their original-number note');
  await setSearch('');
  await until(node(saved)+'&&'+node(scanned)+'&&'+node(legacy),'Clearing the search returns all invoices');

  await open(firstProjectMember.key,'member');
  await until(accounting+'&&'+node(saved)+'&&'+node(scanned),
    'The read-only ChicagoShots role can still view the saved invoice records');
  assert.ok(await evaluate('!'+node('[data-act="invoice-import"]')+'&&!'+node(picker)+'&&!'+node(composer)),
    'A read-only member cannot start a native invoice import');
  assert.ok(await evaluate('!'+node(saved)+'.textContent.includes('+JSON.stringify(printedInvoice.name)+')'),
    'A read-only invoice list must not disclose the protected original filename');
  await open(scopes[1].key,'other-tenant');
  await until(accounting+'&&'+node(invoices)+'&&'+node('[data-act="invoice-compose"]:not(:disabled)'),
    'Another tenant keeps its ordinary Accounting invoice controls');
  assert.ok(await evaluate('!'+node('[data-act="invoice-import"]')+'&&!'+node(picker)+'&&!'+node(composer)),
    'Another tenant cannot import a ChicagoShots original');
  assert.equal(writes().length,4,'Only explicit import saves can write financial records in this scenario');
  assert.ok(writes().every(call=>call.method==='POST'&&call.path===nativeInvoiceImportPath));
  assert.ok(!calls.slice(before).some(call=>call.method==='POST'&&
    /^\/phantom-ai\/(?:hermes\/chat|hermes-acp\/sessions|chat)/u.test(call.path)),
    'No native invoice import path may invoke a model');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }

 if(chicagoInvoiceEmail)for(const [width,identity] of [[390,scopes[0]],[1440,firstProjectAdmin]]){
  const before=calls.length,beforeErrors=pageErrors.length,beforeBlocked=blocked.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const row=invoice=>'[data-saved-invoice="'+invoice.id+'"]';
  const action=invoice=>row(invoice)+' [data-act="invoice-email-prepare"]';
  const panel='[data-invoice-email-draft]';
  const field=name=>node(panel+' [name="'+name+'"]');
  const mail=panel+' [data-invoice-email-open]';
  const print=panel+' [data-invoice-email-print]';
  const close=panel+' [data-invoice-email-close]';
  const invoiceReads=()=>calls.slice(before).filter(call=>call.path==='/api/invoices'&&call.method==='GET');
  const effects=()=>evaluate('window.__invoiceEmailEffects');
  const open=scope=>cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key+'&invoiceEmail='+width+'#page/money'});
  async function prepare(invoice){
    if(!await evaluate(node(row(invoice))+'?.open'))await click(row(invoice)+' > summary');
    await until(node(action(invoice)+':enabled'),'The exact saved draft offers invoice email preparation');
    const reads=invoiceReads().length;
    await click(action(invoice));
    await until(node(panel),'The invoice email opens on an explicit action');
    return reads;
  }
  staleInvoiceEmailRead=false;holdInvoiceEmailRead=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(identity);
  await until(node(row(invoiceEmailTarget))+'&&'+node(row(invoiceEmailSibling))+'&&'+node(row(invoiceEmailMissing)),
    'Accounting loads the current synthetic saved invoice rows');
  assert.ok(!await evaluate(node(action(invoiceEmailVoided))),'Voided invoices do not offer to prepare a billing email');
  await stubInvoiceEmailEffects();
  const reads=await prepare(invoiceEmailTarget);
  await until(field('recipient')+'?.value==='+JSON.stringify(invoiceEmailTarget.clientEmail)+'&&'+node(mail+'[href^="mailto:"]'),
    'A fresh scoped read resolves the selected invoice, even when another draft has the same client name');
  assert.equal(invoiceReads().length,reads+1,'Preparing a saved invoice makes one fresh invoice GET');
  assert.equal(invoiceReads().at(-1).tenant,workflowTenant);
  const preview=Object.fromEntries(await Promise.all(['recipient','subject','message'].map(async name=>[name,await evaluate(field(name)+'.value')])));
  assert.ok(await evaluate('['+['recipient','subject','message'].map(field).join(',')+'].every(input=>input.readOnly)'));
  assert.ok(preview.subject.includes(invoiceEmailTarget.number)&&!preview.subject.includes(invoiceEmailSibling.number),
    'The subject identifies the selected invoice number only');
  assert.ok(preview.message.includes(invoiceEmailTarget.number),'The email identifies the exact saved invoice');
  assert.ok(preview.message.includes(invoiceEmailTarget.purchaseOrderNumber),'The email carries the saved purchase order reference');
  assert.match(preview.message,/\bCAD\b[^\r\n]*1,250\.37|1,250\.37[^\r\n]*\bCAD\b/u,
    'The client email names the current total and exact invoice currency');
  for(const excluded of [invoiceEmailTarget.notes,invoiceEmailSibling.clientEmail,invoiceEmailSibling.number]){
    assert.ok(!Object.values(preview).some(value=>value.includes(excluded)),'The preview excludes internal notes and competing invoice data');
  }
  assert.deepEqual(await effects(),{copied:[],openedMail:[],printed:[],windows:0},
    'Reading the draft does not touch clipboard, open a mail app, or print');
  assert.equal((await auditState()).overflow,0,'The review panel fits the viewport');
  const screenshot=await capture('chicagoshots-invoice-email-'+width);
  await click(panel+' [data-invoice-email-copy]');
  await until('window.__invoiceEmailEffects.copied.length===1','Copy explicitly writes the preview');
  assert.equal((await effects()).copied[0].replace(/\r\n/g,'\n'),preview.message.replace(/\r\n/g,'\n'));
  assert.deepEqual((await effects()).openedMail,[]);
  await click(mail);
  const mailto=new URL((await effects()).openedMail[0]);
  assert.equal(mailto.protocol,'mailto:');
  assert.equal(decodeURIComponent(mailto.pathname),invoiceEmailTarget.clientEmail);
  assert.equal(mailto.searchParams.get('subject'),preview.subject);
  assert.equal(mailto.searchParams.get('body')?.replace(/\r\n/g,'\n'),preview.message.replace(/\r\n/g,'\n'));
  assert.equal((await effects()).windows,0,'Email and copy controls do not open a printing window');
  await click(print);
  await until('window.__invoiceEmailEffects.printed.length===1','Printing explicitly prepares a local client copy');
  const printView=await evaluate('(()=>{const doc=new DOMParser().parseFromString(window.__invoiceEmailEffects.printed[0],"text/html");'+
    'return {text:doc.body.textContent,hasStatus:Boolean(doc.querySelector(".status"))};})()');
  const printed=printView.text;
  for(const value of ['ChicagoShots',invoiceEmailTarget.number,invoiceEmailTarget.clientEmail,invoiceEmailTarget.purchaseOrderNumber,'1,250.37']){
    assert.ok(printed.includes(value),'The exact saved invoice is used for the client copy');
  }
  assert.ok(!printed.includes(invoiceEmailTarget.notes)&&!printed.includes(invoiceEmailSibling.number),
    'The client copy excludes internal notes and competing invoice data');
  assert.ok(printed.includes('Invoice date')&&printed.includes(invoiceEmailTarget.issueDate)&&!printView.hasStatus&&
    !/\b(?:Issued|Powered by PhantomForce)\b/iu.test(printed)&&/\bCAD\b/u.test(printed),
    'A printable client copy identifies the invoice date and currency without presenting an issuance or internal state');
  await click(close);
  await until('!'+node(panel),'Closing removes the reviewed preview');

  const beforeMissing=await prepare(invoiceEmailMissing);
  await until(node(panel+' [role="alert"]')+'?.textContent.includes("valid billing email")',
    'A missing billing email is actionable while reviewing its own draft');
  assert.equal(invoiceReads().length,beforeMissing+1);
  assert.ok(!await evaluate(node(mail)));
  assert.equal(await evaluate(field('recipient')+'?.value ?? ""'),'');
  assert.ok(await evaluate(node(print+':enabled')),'Missing email does not prevent preparing the client PDF');
  await click(close);
  await until('!'+node(panel));

  staleInvoiceEmailRead=true;
  const beforeStale=await prepare(invoiceEmailTarget);
  await until('/changed|refresh/i.test('+node(panel+' [role="alert"]')+'?.textContent ?? "")',
    'A newer saved invoice requires review before preparing its email');
  assert.equal(invoiceReads().length,beforeStale+1);
  assert.equal(invoiceReads().at(-1).fixture,'chicagoshots-invoice-email-changed');
  assert.ok(!await evaluate(node(mail)+'||'+node(print)+'||'+field('recipient')),
    'The stale read cannot expose the old or new recipient, mail link, or client copy');

  await open(identity);
  await until(node(row(invoiceEmailTarget)),'The current list reloads before the delayed-read check');
  await stubInvoiceEmailEffects();
  holdInvoiceEmailRead=true;
  const beforeDelay=await prepare(invoiceEmailTarget);
  for(let i=0;i<120&&!releaseInvoiceEmailRead;i++)await pause(20);
  assert.equal(typeof releaseInvoiceEmailRead,'function','The exact invoice GET is in flight before leaving ChicagoShots');
  assert.equal(invoiceReads().length,beforeDelay+1);
  await evaluate('(async()=>{const {ctx,session}=await import("/app/js/store.js?v="+window.PHANTOM_BUILD);'+
    'window.dispatchEvent(new Event("pf:business-switch-start"));'+
    'const next={...ctx.session,orgId:"phantomforce-internal",ws:"phantomforce-internal",sessionId:"synthetic-phantomforce-internal-owner"};'+
    'ctx.session=next;session.set({...next,token:"synthetic-phantomforce-internal-owner"});})()');
  await until('!'+node(panel),'Switching away clears the pending invoice email immediately');
  releaseInvoiceEmailRead();releaseInvoiceEmailRead=null;
  await pause(120);
  assert.ok(!await evaluate(node(panel)+'||'+node(mail)));
  assert.deepEqual(await effects(),{copied:[],openedMail:[],printed:[],windows:0},
    'A late response after a tenant change cannot expose or use the earlier draft');

  for(const scope of [firstProjectMember,scopes[1]]){
    await open(scope);
    await until(node(row(invoiceEmailTarget)),'The same fixture invoice is available through ordinary Accounting reads');
    await click(row(invoiceEmailTarget)+' > summary');
    assert.ok(!await evaluate(node(action(invoiceEmailTarget))+'||'+node(panel)),
      'The invoice email action stays in the manager’s ChicagoShots workspace');
  }
  assert.deepEqual(calls.slice(before).filter(call=>!['GET','HEAD','OPTIONS'].includes(call.method)&&
     /^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path)),[],
    'Preview, copy, email handoff and printable copy perform no accounting writes');
  assert.deepEqual(blocked.slice(beforeBlocked).filter(url=>/^mailto:/iu.test(url)),[],
    'The hidden audit never launches the email client or sends mail');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-invoice-email',health:'passed',screenshot});
 }

 if(chicagoInvoiceReminder)for(const [width,identity,status] of
     [[390,scopes[0],'open-balance'],[1440,firstProjectAdmin,'overdue']]){
  reminderScenarioActive=true;
  reminderTransactions=reminderInitialTransactions;
  reminderLedgerVersion=1;
  staleReminderInvoice=false;holdReminderPayments=false;holdReminderInvoices=false;
  const before=calls.length,beforeErrors=pageErrors.length,beforeBlocked=blocked.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const row=invoice=>'[data-saved-invoice="'+invoice.id+'"]';
  const action=invoice=>row(invoice)+' button[data-act="invoice-payment-reminder"]';
  const panel='[data-invoice-email-draft][data-invoice-email-mode="reminder"]';
  const field=name=>node(panel+' [name="'+name+'"]');
  const mail=panel+' [data-invoice-email-open]';
  const copy=panel+' [data-invoice-email-copy]';
  const close=panel+' [data-invoice-email-close]';
  const select=node('[data-invoice-status]');
  const choose=value=>evaluate('(()=>{const select='+select+';select.value='+JSON.stringify(value)+
    ';select.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const reads=()=>calls.slice(before).filter(call=>call.method==='GET'&&
    /^chicagoshots-reminder-(?:invoices|stale-invoice|verified-payments|held-payments)$/u.test(call.fixture));
  const open=scope=>cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key+'&invoiceReminder='+width+'#page/money'});
  const effects=()=>evaluate('window.__invoiceEmailEffects');
  async function begin(invoice){
    if(!await evaluate(node(row(invoice))+'?.open'))await click(row(invoice)+' > summary');
    await until(node(action(invoice)+':enabled'),'Only the current eligible invoice offers a reminder');
    const start=reads().length;
    await click(action(invoice));
    await until(node(panel),'The selected row opens its reminder review');
    assert.ok(await evaluate(node(row(invoice)+' '+panel)),'Preview stays mounted within the selected invoice');
    return start;
  }
  async function stale(){
    await until(node(panel+' [role="alert"]')+'?.textContent.trim()&&!'+node(panel)+'?.matches("[aria-busy=true]")',
      'A changed invoice or balance must be reviewed before opening a reminder');
    assert.ok(!await evaluate(node(mail)+'||'+node(copy)+'||'+field('recipient')+'||'+field('message')),
      'An unverified or changed balance offers no email content or controls');
  }
  const shut=async()=>{await click(close);await until('!'+node(panel),'Closing a reminder clears its preview');};
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(identity);
  await until(node(row(reminderTarget))+'&&'+node(row(reminderPaid))+'&&'+node(row(invoiceEmailVoided)),
    'Accounting loads its normal saved invoices for this account');
  assert.ok(!await evaluate(node(action(reminderTarget))),'Ordinary invoice browsing has no payment reminder action');
  await choose(status);
  await until(node(action(reminderTarget))+'&&'+select+'?.value==='+JSON.stringify(status),
    'The overdue CAD invoice offers a reminder in the selected collections worklist');
  assert.ok(!await evaluate(node(action(reminderPaid))+'||'+node(action(invoiceEmailVoided))+'||'+
    node(action(reminderLegacy))+'||'+node(action(reminderFuture))),
    'Fully paid, void, unissued legacy and future-due rows have no reminder action');
  if(status==='open-balance')assert.ok(await evaluate(node(row(reminderFuture))),'The future open balance itself remains visible');
  await stubInvoiceEmailEffects();

  let start=await begin(reminderTarget);
  await until(field('recipient')+'?.value==='+JSON.stringify(reminderTarget.clientEmail)+'&&'+node(mail+'[href^="mailto:"]'),
    'The exact current billing recipient appears after the invoice and verified ledger are read');
  assert.deepEqual(reads().slice(start).map(call=>call.fixture).sort(),
    ['chicagoshots-reminder-invoices','chicagoshots-reminder-verified-payments']);
  assert.ok(reads().slice(start).every(call=>call.tenant===workflowTenant));
  const preview=Object.fromEntries(await Promise.all(['recipient','subject','message'].map(async name=>[name,await evaluate(field(name)+'.value')])));
  assert.ok(preview.subject.includes(reminderOriginalNumber)&&preview.message.includes(reminderOriginalNumber),
    'The email uses the exact original invoice number known by this customer');
  assert.ok(!await evaluate(node(panel+' final-901')),'Original reference markup remains inert in the preview');
  assert.match(preview.message,/\bCAD\s+1,000\.37\b/u,'The 250.00 CAD payment is deducted from the saved invoice total');
  assert.match(preview.message,/\bDec 10, 2026\b/u,'The email preserves the original invoice due date');
  for(const excluded of [reminderTarget.number,reminderTarget.notes,reminderPaid.number,reminderPaid.clientEmail,'1,250.37']){
    assert.ok(!Object.values(preview).some(value=>value.includes(excluded)),'The reminder excludes internal references, other invoices and the original total');
  }
  assert.ok(!await evaluate(node(panel+' [data-invoice-email-print]')),'The reminder does not print a new invoice or suggest recording issuance');
  assert.deepEqual(await effects(),{copied:[],openedMail:[],printed:[],windows:0},'Preview has no external effects');
  assert.equal((await auditState()).overflow,0,'Payment reminder fits the viewport');
  const screenshot=await capture('chicagoshots-invoice-reminder-'+width);
  await click(copy);
  await until('window.__invoiceEmailEffects.copied.length===1');
  assert.equal((await effects()).copied[0].replace(/\r\n/g,'\n'),preview.message.replace(/\r\n/g,'\n'));
  assert.deepEqual((await effects()).openedMail,[]);
  await click(mail);
  const mailto=new URL((await effects()).openedMail[0]);
  assert.equal(mailto.protocol,'mailto:');
  assert.equal(decodeURIComponent(mailto.pathname),preview.recipient);
  assert.equal(mailto.searchParams.get('subject'),preview.subject);
  assert.equal(mailto.searchParams.get('body')?.replace(/\r\n/g,'\n'),preview.message.replace(/\r\n/g,'\n'));
  await shut();

  await begin(reminderInvalidEmail);
  await until(node(panel+' [role="alert"]')+'?.textContent.includes("no valid saved billing email")&&'+node(copy),
    'An address list leaves text available to copy without opening a mail app');
  assert.ok(!await evaluate(node(mail)));
  assert.equal(await evaluate(field('recipient')+'?.value ?? ""'),'');
  await shut();

  staleReminderInvoice=true;
  start=await begin(reminderTarget);
  await stale();
  assert.ok(reads().slice(start).some(call=>call.fixture==='chicagoshots-reminder-stale-invoice'));
  await shut();

  holdReminderPayments=true;
  start=await begin(reminderTarget);
  for(let i=0;i<120&&!releaseReminderPayments;i++)await pause(20);
  assert.equal(typeof releaseReminderPayments,'function','Hold the new verified ledger read before a posted payment is visible');
  const next=receivablePayment(reminderTarget.id,width===390?5000:100037,workflowTenant);
  reminderLedgerVersion=2;
  reminderTransactions=[...reminderInitialTransactions,{...next,id:'reminder-payment-added',currency:'CAD',
    invoiceMatch:{...next.invoiceMatch,id:'reminder-match-added'}}];
  releaseReminderPayments();releaseReminderPayments=null;
  await stale();
  assert.deepEqual(reads().slice(start).map(call=>call.fixture).sort(),
    ['chicagoshots-reminder-held-payments','chicagoshots-reminder-invoices']);
  await shut();
  holdReminderInvoices=true;
  await click('[data-act="invoice-overdue-refresh"]');
  for(let i=0;i<120&&!releaseReminderInvoices;i++)await pause(20);
  assert.equal(typeof releaseReminderInvoices,'function','The refreshed invoice GET can be delayed independently');
  await until('(async()=>{const {store}=await import("/app/js/store.js?v="+window.PHANTOM_BUILD);'+
    'return store.state.finance.transactions.some(row=>row.id==="reminder-payment-added");})()',
    'The newer ledger has already repainted accounting while invoices are still in flight');
  releaseReminderInvoices();releaseReminderInvoices=null;
  if(width===390){
    await until(node(row(reminderTarget)+' > summary')+'?.textContent.includes("950.37")&&'+node(action(reminderTarget)),
      'Refreshing the collections list shows the independently revised balance').catch(async error=>{
      const summary=await evaluate(node(row(reminderTarget)+' > summary')+'?.textContent');
      const balanceStatus=await evaluate(node('[data-invoice-open-status]')+'?.textContent');
      const {active,page,alerts}=await auditState();
      const invoicePanel=await evaluate(node('[data-saved-invoices]')+'?.innerText.slice(0,900)');
      throw new Error(error.message+': '+JSON.stringify({summary,balanceStatus,active,page,alerts,invoicePanel}));
    });
    await begin(reminderTarget);
    await until('/\\bCAD\\s+950\\.37\\b/u.test('+field('message')+'?.value ?? "")',
      'After reviewing the refreshed row, the owner can prepare the new supported amount');
  }else{
    await until(node(row(reminderInvalidEmail))+'&&!'+node(row(reminderTarget)),
      'Refreshing Overdue removes the invoice that is now fully covered');
    for(const scope of [firstProjectMember,scopes[1]]){
      await open(scope);
      await until(node(row(reminderTarget)),'Normal saved invoice reads remain available under this scope');
      await click(row(reminderTarget)+' > summary');
      assert.ok(!await evaluate(node(action(reminderTarget))+'||'+node(panel)),
        'Members and other businesses cannot prepare a ChicagoShots payment reminder');
    }
  }
  assert.deepEqual(calls.slice(before).filter(call=>!['GET','HEAD','OPTIONS'].includes(call.method)&&
    /^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path)),[],'Reminder preparation does not write the ledger or invoice store');
  assert.deepEqual(blocked.slice(beforeBlocked).filter(url=>/^mailto:/iu.test(url)),[],'No actual mail application was opened');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-invoice-reminder',health:'passed',screenshot});
  reminderScenarioActive=false;
 }

 if(chicagoProjectQuote)for(const [width,identity] of [[390,scopes[0]],[1440,firstProjectAdmin]]){
  const before=calls.length,beforeErrors=pageErrors.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const detail=project=>'[data-business-record-detail="'+project.id+'"]';
  const select=project=>'[data-select-business-record="'+project.id+'"]';
  const target=detail(quoteDraftProject);
  const action=target+' [data-draft-project-quote]';
  const status=target+' [data-project-quote-status]';
  const form='[data-cs-quote-project-form]';
  const field=name=>node(form+' [name="'+name+'"]');
  const originalRequest=form+' [data-cs-quote-original-request]';
  const requestSummary=originalRequest+' > summary';
  const requestReference='[...'+node(originalRequest)+'.querySelectorAll("dt")].find(item=>item.textContent.trim()==="Schedule or references")?.nextElementSibling';
  const onProjects="location.hash==='#page/business-projects'";
  const onMoney="location.hash==='#page/money'";
  const writes=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    (call.path===businessRecordsPath||/^\/api\/(?:proposals|invoices|finance)(?:\/|$)/u.test(call.path)));
  const contextReads=()=>calls.slice(before).filter(call=>call.fixture==='chicagoshots-project-quote-context');
  quoteAuditRecord=null;quoteAuditRevisionNumber=0;quoteDraftVersionChanged=false;
  quoteOriginalRequestUnavailable=false;quoteEmailDraftStale=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+identity.key+'&projectQuote='+width+'#page/business-projects'});
  await until(onProjects+'&&'+node(select(quoteDraftProject))+'&&'+node(select(quoteDraftSibling)),
    'Projects loads two different jobs with the same title');
  await click(select(quoteDraftUnlinked));
  await until(node(detail(quoteDraftUnlinked)),'The job with no CRM client opens');
  assert.ok(!await evaluate(node(detail(quoteDraftUnlinked)+' [data-draft-project-quote]')),
    'Projects offers quote drafting when the saved job has a linked CRM client');
  await click(select(quoteDraftProject));
  await until(node(action+':enabled'),'The exact saved job offers Draft quote');

  quoteDraftVersionChanged=true;
  await click(action);
  await until(onProjects+'&&'+node(status)+'?.textContent.includes("saved project or its client changed")',
    'A changed saved job blocks the handoff');
  assert.ok(calls.slice(before).some(call=>call.fixture==='chicagoshots-project-quote-stale-records'));
  assert.equal(contextReads().length,0);
  assert.deepEqual(writes(),[]);

  quoteDraftVersionChanged=false;
  const retry=calls.length;
  await click(action);
  await until(onMoney+'&&'+node(form),'Accounting opens the verified saved-job quote composer');
  assert.ok(calls.slice(retry).some(call=>call.fixture==='chicagoshots-project-quote-records'),
    'The handoff checks the exact job again before opening Accounting');
  assert.equal(contextReads().length,1);
  assert.equal(await evaluate(node(form+' [data-cs-quote-project]')+'.textContent.trim()'),'Job · '+quoteDraftProject.title);
  for(const [name,value] of Object.entries({client:quoteAuditBuyer,contact:quoteAuditContact})){
   assert.equal(await evaluate(field(name)+'.value'),value);
   assert.equal(await evaluate(field(name)+'.readOnly'),true);
  }
  for(const name of ['amount','scope','timeline'])assert.equal(await evaluate(field(name)+'.value'),'');
  assert.equal(await evaluate('document.activeElement==='+field('amount')),true);
  assert.equal(await evaluate(node(requestSummary)+'.textContent.trim()'),'Original request');
  assert.equal(await evaluate(node(originalRequest)+'.open'),false,'Original request starts collapsed');
  await click(requestSummary);
  await until(node(originalRequest)+'?.open','Opening Original request reveals the saved details');
  const contextText=await evaluate(node(originalRequest)+'.innerText');
  for(const text of ['League or tournament',quoteOriginalRequest.location,...quoteOriginalRequest.deliverables,quoteOriginalRequest.brief]){
   assert.ok(contextText.includes(text),'Original request shows '+text);
  }
  assert.deepEqual(await evaluate('Array.from('+node(originalRequest)+'.querySelectorAll("time"), time=>time.dateTime)'),
    [quoteOriginalRequest.dateStart,quoteOriginalRequest.dateEnd,quoteOriginalRequest.timeStart],
    'The requested date range and start time are visible with their original machine-readable values');
  assert.ok(!await evaluate(node(originalRequest+' [data-quote-fixture-markup]')),
    'The original brief is shown as escaped text');
  const schedule=await evaluate('(()=>{const value='+requestReference+';if(!value)return null;'+
    'const range=document.createRange();range.selectNodeContents(value);const selection=getSelection();'+
    'selection.removeAllRanges();selection.addRange(range);const selected=selection.toString();selection.removeAllRanges();'+
    'const bounds=value.getBoundingClientRect(),rects=[...range.getClientRects()];return {text:value.textContent,'+
    'visibleText:value.innerText,selected,userSelect:getComputedStyle(value).userSelect,children:value.childElementCount,'+
    'lines:new Set(rects.map(rect=>rect.top)).size,fits:rects.every(rect=>rect.left>=bounds.left-1&&rect.right<=bounds.right+1)};})()');
  assert.ok(schedule,'Original request shows a Schedule or references row');
  assert.equal(schedule.text,quoteOriginalRequest.reference,'The schedule reference keeps each original line as text');
  assert.equal(schedule.visibleText,quoteOriginalRequest.reference,'The displayed schedule keeps line breaks');
  assert.equal(schedule.children,0,'Schedule markup and web URLs remain inert');
  assert.notEqual(schedule.userSelect,'none');
  assert.equal(schedule.selected,quoteOriginalRequest.reference,'The owner can select and copy the exact reference text');
  assert.ok(schedule.lines>quoteRequestReferenceLines.length&&schedule.fits,'A long schedule URL wraps inside its row');
  for(const name of ['amount','scope','timeline'])assert.equal(await evaluate(field(name)+'.value'),'');
  const originalRequestCapture=await capture('chicagoshots-project-quote-request-'+width);
  await click(requestSummary);
  await until('!'+node(originalRequest)+'.open','The owner can fold Original request while typing');
  assert.deepEqual(writes(),[],'Opening the bound quote composer is read-only');
  const composerCapture=await capture('chicagoshots-project-quote-form-'+width);
  const terms={amount:'1250.37',currency:'CAD',scope:quoteAuditScope.join('\n'),timeline:quoteAuditTimeline};
  await evaluate('(()=>{for(const [name,value] of Object.entries('+JSON.stringify(terms)+')){const field='+
    node(form)+'.elements.namedItem(name);field.value=value;field.dispatchEvent(new Event("input",{bubbles:true}));}})()');
  await click(requestSummary);
  await until(node(originalRequest)+'?.open','The owner can refer to the request while entering terms');
  for(const [name,value] of Object.entries(terms))assert.equal(await evaluate(field(name)+'.value'),value);
  assert.equal(contextReads().length,1,'Opening the panel again uses the checked request already in the composer');
  assert.deepEqual(writes(),[],'Reviewing the request and entering quote terms are read-only before Save');
  await click(form+' [type="submit"]');
  await until(node('[data-cs-quote-id] [data-cs-quote-project]')+
    '?.textContent.includes('+JSON.stringify(quoteDraftProject.title)+')&&!'+node(form),
    'Save shows the saved quote with the verified project');
  assert.deepEqual(quoteAuditRecord.projectSource,quoteDraftSource);
  assert.deepEqual(quoteAuditRecord.versions[0].projectSource,quoteDraftSource);
  assert.deepEqual(writes().map(call=>call.fixture),['chicagoshots-project-quote-created']);

  const draftCard='[data-cs-quote-id="'+quoteAuditRecord.id+'"]';
  const prepare=draftCard+' [data-cs-quote-prepare]';
  const emailPane='[data-cs-quote-email-draft]';
  const emailFields=['recipient','subject','message'];
  const emailField=name=>node(emailPane+' [name="'+name+'"]');
  const emailLink=emailPane+' [data-cs-quote-email-open]';
  const beforeEmail=calls.length;
  const beforeEmailBlocked=blocked.length;
  await until(node(prepare+':enabled'),'A saved project quote can prepare an email');
  await click(prepare);
  await until(node(emailLink+'[href^="mailto:"]')+'&&'+emailField('recipient')+'?.value==='+JSON.stringify(quoteEmailRecipient),
    'The scoped recipient and email link appear only after the verified lookup');
  const fields=Object.fromEntries(await Promise.all(emailFields.map(async name=>[name,await evaluate(emailField(name)+'.value')])));
  assert.equal(fields.recipient,quoteEmailRecipient);
  assert.ok(fields.subject.includes(quoteDraftProject.title),'The subject names the exact saved job');
  assert.match(fields.subject,/\b(?:v|version\s*)1\b/iu,'The subject identifies the saved quote version');
  assert.match(fields.message,/1,250\.37/u);
  assert.match(fields.message,/(?:CAD|CA\$)/u);
  assert.ok(await evaluate('['+emailFields.map(emailField).join(',')+'].every(field=>field.readOnly)'),
    'The draft previews the verified terms without editing the saved quote');
  for(const term of [...quoteAuditScope,quoteAuditTimeline]){
    assert.ok(fields.message.includes(term),'The email contains the exact saved quote terms');
  }
  for(const requestTerm of [quoteOriginalRequest.location,...quoteOriginalRequest.deliverables,
    quoteOriginalRequest.brief,...quoteRequestReferenceLines]){
    assert.ok(!Object.values(fields).some(value=>value.includes(requestTerm)),'The email excludes unquoted request details');
  }
  const mailto=new URL(await evaluate(node(emailLink)+'.getAttribute("href")'));
  assert.equal(mailto.protocol,'mailto:');
  assert.equal(decodeURIComponent(mailto.pathname),fields.recipient);
  assert.equal(mailto.searchParams.get('subject'),fields.subject);
  assert.equal(mailto.searchParams.get('body')?.replace(/\r\n/g,'\n'),fields.message.replace(/\r\n/g,'\n'));
  await click(emailPane+' [data-cs-quote-cancel]');
  await until('!'+node(emailPane)+'&&'+node(prepare+':enabled'),'Cancel clears the private email preview');

  quoteEmailDraftStale=true;
  await click(prepare);
  const emailReload='[data-cs-quote-email-reload]';
  const emailAlert=node(emailPane+' [role="alert"]');
  await until('/\\bchanged\\b[\\s\\S]*\\brefresh\\b/i.test('+emailAlert+'?.textContent ?? "")&&'+
    node(emailReload+':enabled')+'&&!'+node(emailLink)+'&&'+node(draftCard),
    'A stale quote keeps the saved card and refresh action without exposing an email link');
  assert.ok(!await evaluate(emailField('recipient')),'A stale lookup never restores the previously prepared recipient');
  const beforeEmailRefresh=calls.length;
  quoteEmailDraftStale=false;
  await click(emailReload);
  await until('!'+node(emailPane)+'&&'+node(prepare+':enabled'),
    'Refreshing after a stale lookup clears the preview and reloads the saved quote');
  assert.ok(calls.slice(beforeEmailRefresh).some(call=>call.method==='GET'&&call.fixture==='chicagoshots-quote-list'),
    'The stale preview refreshes saved quotes without retrying an out-of-date email lookup');
  const draftRequests=calls.slice(beforeEmail).filter(call=>call.path.endsWith('/email-draft'));
  assert.deepEqual(draftRequests.map(call=>[call.method,call.fixture]),[
    ['GET','chicagoshots-project-quote-email-draft'],
    ['GET','chicagoshots-project-quote-email-stale'],
  ]);
  assert.deepEqual(calls.slice(beforeEmail).filter(call=>!['GET','HEAD','OPTIONS'].includes(call.method)),[],
    'Preparing or cancelling an email must not save, record sent, or send anything');
  assert.deepEqual(blocked.slice(beforeEmailBlocked).filter(url=>/^mailto:/iu.test(url)),[],
    'Preparing and cancelling a draft must not launch the email client');

  await evaluate('history.back()');
  await until(onProjects+'&&'+node(action+':enabled'),'Back restores the same saved job in Projects');
  assert.ok(!await evaluate(node(detail(quoteDraftSibling))),'The other same-title job is never substituted');
  assert.equal(await evaluate('document.activeElement==='+node(target+' h2')),true);
  const restoredProjectCapture=await capture('chicagoshots-project-quote-back-'+width);

  if(width===1440){
   quoteOriginalRequestUnavailable=true;
   await click(action);
   await until(onMoney+'&&'+node(form),'The quote composer works after the linked request becomes unavailable');
   assert.equal(await evaluate(node(originalRequest)+'.open'),false);
   await click(requestSummary);
   await until(node(originalRequest)+'?.open&&'+node(originalRequest)+'.innerText.includes("Original request details are unavailable.")',
     'An unavailable request shows a clear read-only message');
   assert.ok(!await evaluate(node(originalRequest)+'.innerText.includes('+JSON.stringify(quoteOriginalRequest.location)+')'),
     'An unavailable request cannot reuse the previous linked context');
   assert.ok(!await evaluate(requestReference),'An unavailable request cannot reuse the previous schedule');
   for(const name of ['amount','scope','timeline'])assert.equal(await evaluate(field(name)+'.value'),'');
   await evaluate('history.back()');
   await until(onProjects+'&&'+node(action+':enabled'),'Back still restores the original saved job when its request is unavailable');
   await click(select(quoteDraftSibling));
   const manualAction=detail(quoteDraftSibling)+' [data-draft-project-quote]';
   await until(node(manualAction+':enabled'),'The same-title manual job offers Draft quote');
   await click(manualAction);
   await until(onMoney+'&&'+node(form),'The manual job opens its own quote composer');
   assert.equal(await evaluate(field('client')+'.value'),quoteDraftSibling.customer);
   assert.ok(!await evaluate(node(originalRequest)),'A manual job without a linked request keeps the ordinary composer');
   assert.ok(calls.slice(before).some(call=>call.fixture==='chicagoshots-project-quote-request-unavailable'));
   assert.ok(calls.slice(before).some(call=>call.fixture==='chicagoshots-project-quote-manual'));
  }
  assert.deepEqual(writes().map(call=>call.fixture),['chicagoshots-project-quote-created']);
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-project-quote',health:'passed',
    screenshot:composerCapture,originalRequest:originalRequestCapture,restoredProject:restoredProjectCapture});
 }

 if(studioQuoteFollowups)for(const [width,identity] of [[390,scopes[0]],[1440,firstProjectAdmin]]){
  const before=calls.length,beforeErrors=pageErrors.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const priorities='[data-cs-priorities]';
  const row=id=>`[data-cs-priority-quote="${id}"]`;
  const card=id=>`[data-cs-quote-id="${id}"]`;
  const queueAction='[data-cs-open-awaiting-quotes]';
  const pressed=filter=>`[data-cs-quote-filter="${filter}"][aria-pressed="true"]`;
  const onStudio="location.hash==='#page/chicagoshots'",onMoney="location.hash==='#page/money'";
  const staleNotice=node('[data-cs-quotes] [role="status"]')+'?.textContent.includes("That quote version is no longer awaiting reply.")';
  const writes=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    /^\/(?:api\/(?:proposals|invoices|finance)|phantom-ai\/ops.*send)/u.test(call.path));
  const quoteReads=()=>calls.slice(before).filter(call=>call.method==='GET'&&call.path==='/api/proposals');
  const shown=()=>evaluate('[...document.querySelectorAll("[data-cs-quote-id]")].map(node=>node.dataset.csQuoteId)');
  const openStudio=key=>cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+key+'&studioQuotes='+width+'#page/chicagoshots'});
  const backToStudio=async()=>{
   await evaluate('history.back()');
   await until(onStudio+'&&'+node(queueAction)+'&&'+node(row(followupOlderId)),
     'Back to Studio restores the live priorities list');
  };
  const older=followupQuote(followupOlderId,'Synthetic oldest sent quote','sent');
  const other=followupQuote(followupMainId,'Synthetic second sent quote','sent');
  older.sentReceipts=[followupSentReceipt(older,older.versions[0],'2026-12-09','Synthetic private message E-10')];
  other.sentReceipts=[followupSentReceipt(other,other.versions[0],'2026-12-11','Synthetic private message E-11')];
  followupRows=[other,older,followupQuote(followupLegacyId,'Synthetic unverified send','sent'),
    followupQuote(followupReadyId,'Synthetic ready quote','sent-ready')];
  followupRevision=1;followupListUnavailable=false;holdStudioFollowupList=false;releaseStudioFollowupList=null;
  studioFollowupItems=[older,other].map(quote=>({id:quote.id,versionId:quote.activeVersionId,
    buyer:quote.client,title:null,sentOn:quote.sentReceipts[0].sentOn}));

  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await openStudio(identity.key);
  await until(onStudio+'&&'+node(queueAction)+'&&'+node(row(older.id))+'&&'+node(row(other.id)),
    'Studio loads the two verified quote priorities with a native queue action');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("'+priorities+' [data-cs-priority-quote]")].map(node=>node.dataset.csPriorityQuote)'),
    [older.id,other.id],'Studio displays the server-ordered oldest quote first');
  assert.ok(await evaluate(node(row(older.id))+'.textContent.includes('+JSON.stringify(older.client)+')'));
  assert.equal(await evaluate(node(row(older.id)+' time')+'.dateTime'),older.sentReceipts[0].sentOn);
  assert.ok(!await evaluate(node(priorities)+'.textContent.includes("Synthetic private message")'));
  assert.deepEqual(quoteReads(),[],'Studio uses the minimal priorities feed');
  await evaluate(node(row(other.id))+'.scrollIntoView({block:"center"})');
  const studioCapture=await capture('studio-awaiting-quotes-'+width);
  await click(row(other.id));
  await until(onMoney+'&&'+node(pressed('awaiting'))+'&&document.activeElement==='+node(card(other.id)),
    'Selecting a Studio quote focuses that exact current version in the filtered Accounting queue');
  assert.deepEqual(await shown(),[older.id,other.id]);
  assert.equal(quoteReads().length,1,'The exact handoff uses one freshly scoped proposal GET');
  assert.ok(await evaluate('(()=>{const top='+node(card(other.id)+' h4')+'.getBoundingClientRect().top;return top>=0&&top<innerHeight;})()'),
    'The saved quote heading is in view when its card receives focus');
  assert.equal(await evaluate('getComputedStyle('+node(card(other.id))+').outlineStyle'), 'solid',
    'The selected quote is visibly distinguished even when other cards are in view');
  const accountingCapture=await capture('studio-exact-awaiting-quote-'+width);
  await backToStudio();

  const revisedTerms={...older,scope:['Synthetic revised commercial terms']};
  const revised={...syntheticQuoteVersion(revisedTerms,2),id:older.id+'-v2'};
  older.scope=revisedTerms.scope;
  older.activeVersionId=revised.id;
  older.versions.push(revised);
  older.sentReceipts.push(followupSentReceipt(older,revised,'2026-12-09','Synthetic newer private send evidence'));
  followupRevision++;
  await click(row(older.id));
  await until(onMoney+'&&'+node(pressed('awaiting'))+'&&'+staleNotice+'&&document.activeElement==='+node(pressed('awaiting')),
    'A Studio preview cannot focus a newer version of the same saved quote');
  assert.ok(await evaluate(node(card(older.id))+'.textContent.includes("Version 2")'),
    'The fresh queue may show the current verified version for manual review');
  await backToStudio();

  other.status='lost';followupRevision++;
  await click(row(other.id));
  await until(onMoney+'&&'+node(pressed('awaiting'))+'&&'+staleNotice+'&&document.activeElement==='+node(pressed('awaiting')),
    'A quote closed since Studio loaded is no longer in the Awaiting reply queue');
  assert.deepEqual(await shown(),[older.id]);
  await backToStudio();

  followupListUnavailable=true;
  await click(row(older.id));
  await until(onMoney+'&&'+node('[data-cs-quotes] [role="alert"]')+'&&!'+node('[data-cs-quote-filter="awaiting"]'),
    'An unavailable read exposes neither older quote details nor an authoritative queue count');
  assert.deepEqual(await shown(),[]);
  followupListUnavailable=false;
  await click('[data-cs-quote-refresh]');
  await until(onMoney+'&&'+node(pressed('awaiting'))+'&&'+staleNotice+'&&document.activeElement==='+node(pressed('awaiting')),
    'Retry rechecks the handoff against the current version and filters the fresh list');
  await backToStudio();

  const beforeQueue=quoteReads().length;
  await click(queueAction);
  await until(onMoney+'&&'+node(pressed('awaiting'))+'&&document.activeElement==='+node(pressed('awaiting')),
    'The Studio queue action starts in Awaiting reply and focuses its filter');
  assert.equal(quoteReads().length,beforeQueue+1);
  assert.deepEqual(await shown(),[older.id]);
  assert.ok(!await evaluate(staleNotice));
  await backToStudio();
  await evaluate('history.forward()');
  await until(onMoney+'&&'+node(pressed('all'))+'&&'+node(card(other.id)),
    'Normal Accounting navigation does not replay the previous Studio filter or quote focus');
  await backToStudio();

  holdStudioFollowupList=true;
  await click(queueAction);
  for(let i=0;i<120&&!releaseStudioFollowupList;i++)await pause(20);
  assert.equal(typeof releaseStudioFollowupList,'function','A pending proposal GET is held before authorization changes');
  assert.deepEqual(await shown(),[],'The previous Accounting results stay cleared while the fresh read is pending');
  await evaluate(`(async()=>{
    const {ctx,session}=await import('/app/js/store.js?v='+window.PHANTOM_BUILD);
    const next={...ctx.session,sessionId:'synthetic-quote-session-rotated',userId:'synthetic-quote-user-rotated'};
    if(${width}!==390){
      window.dispatchEvent(new Event('pf:business-switch-start'));
      next.orgId=next.ws='phantomforce-internal';
    }
    ctx.session=next;
    session.set({...next,token:'synthetic-quote-session-rotated'});
  })()`);
  releaseStudioFollowupList();releaseStudioFollowupList=null;
  await pause(120);
  assert.deepEqual(await shown(),[],'A prior sign-in or workspace cannot populate a delayed Studio handoff');
  assert.ok(!await evaluate(node(pressed('awaiting'))));

  await openStudio(firstProjectMember.key);
  await until(onStudio+'&&'+node(priorities+'[aria-busy="false"]'),
    'ChicagoShots staff can load Studio priorities without private quote access');
  assert.ok(!await evaluate(node(row(older.id))+'||'+node(queueAction)));
  assert.ok(calls.slice(before).some(call=>call.fixture==='studio-quote-priorities-staff'));
  assert.deepEqual(writes(),[],'Opening the quote and filtered queue never writes or sends');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-studio-quote-followups',health:'passed',
    screenshot:studioCapture,focusedQuote:accountingCapture});
 }

 if(chicagoQuoteFollowups)for(const [width,identity] of [[390,scopes[0]],[1440,firstProjectAdmin]]){
  const before=calls.length,beforeErrors=pageErrors.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const tab='[data-accounting-tab="offers"]';
  const card=id=>'[data-cs-quote-id="'+id+'"]';
  const main=card(followupMainId);
  const awaiting='[data-cs-quote-filter="awaiting"]',all='[data-cs-quote-filter="all"]';
  const count=number=>node(awaiting)+'?.textContent.trim()==="Awaiting reply ('+number+')"';
  const send='[data-cs-quote-send-form]',close='[data-cs-quote-close-form]',edit='[data-cs-quote-form]';
  const field=(form,name)=>node(form+' [name="'+name+'"]');
  const enter=(form,name,value)=>evaluate(field(form,name)+'.value='+JSON.stringify(value));
  const submit=form=>click(form+' [type=submit]');
  const writes=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    /^\/(?:api\/(?:proposals|invoices|finance)|phantom-ai\/ops.*send)/u.test(call.path));
  const queued=()=>evaluate('[...document.querySelectorAll("[data-cs-quote-id]")].map(node=>node.dataset.csQuoteId)');
  const primary=followupQuote(followupMainId,'Synthetic follow-up buyer','draft');
  const older=followupQuote(followupOlderId,'Synthetic oldest sent quote','sent');
  older.sentReceipts=[followupSentReceipt(older,older.versions[0],'2026-12-09','Synthetic older send evidence')];
  followupRows=[primary,older,followupQuote(followupLegacyId,'Synthetic unverified send','sent'),
    followupQuote(followupReadyId,'Synthetic ready quote','sent-ready')];
  followupRevision=1;followupLoseAck=width===390;followupListUnavailable=false;

  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'Asia/Tokyo'});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+identity.key+'&followup='+width+'#page/money'});
  await until(node(tab),'Accounting offers the Quotes tab');
  await click(tab);
  await until(count(1)+'&&'+node(main),'The verified older quote is the only saved quote awaiting reply');
  assert.ok(await evaluate(node(card(followupLegacyId))+'.textContent.includes("Send unverified")'));
  assert.ok(!await evaluate(node(card(followupLegacyId)+' [data-cs-quote-sent]')));
  await evaluate('Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.auditCopiedQuote=text;}}})');
  await click(main+' [data-cs-quote-copy]');
  await until('window.auditCopiedQuote?.includes("Synthetic follow-up buyer")','Copy uses the actual quote text');
  assert.ok(await evaluate(count(1)));
  assert.deepEqual(writes(),[],'Copy does not claim a send or call a write route');

  await click(main+' [data-cs-quote-send]');
  await until(node(send),'An explicit Record sent action opens the evidence form');
  assert.equal(await evaluate(field(send,'sentOn')+'.value'),'');
  assert.equal(await evaluate(field(send,'evidenceReference')+'.value'),'');
  assert.equal(await evaluate(field(send,'sentOn')+'.max'),'2026-12-12','The maximum is Chicago today even on a Tokyo browser');
  await submit(send);
  await enter(send,'sentOn','2026-12-13');
  await enter(send,'evidenceReference',followupReference);
  await submit(send);
  assert.deepEqual(writes(),[],'An empty or future date cannot create a sent record');
  await enter(send,'sentOn',followupSentOn);
  await submit(send);
  if(width===390){
   await until(node(send+' [role=alert]')+'?.textContent.includes("Retry the exact save")',
     'An interrupted save offers exact retry');
   assert.ok(await evaluate(count(1)+'&&!'+node(main+' [data-cs-quote-sent]')),'An interrupted reply cannot move the card into the queue');
   assert.equal(await evaluate(field(send,'sentOn')+'.value'),followupSentOn);
   assert.equal(await evaluate(field(send,'evidenceReference')+'.value'),followupReference);
   await submit(send);
  }
  await until(count(2)+'&&'+node(main+' [data-cs-quote-sent]')+'?.textContent.includes("1 day ago")',
    'The verified quote enters the queue at its actual Chicago sent date');
  assert.equal(await evaluate(node(main+' [data-cs-quote-sent] time')+'.dateTime'),followupSentOn);
  assert.equal(primary.sentReceipts.length,1);
  await click(awaiting);
  assert.deepEqual(await queued(),[followupOlderId,followupMainId],'The queue is oldest first and excludes draft, ready and unverified rows');
  const state=await auditState();
  assert.ok(state.overflow<=2);
  const queueCapture=await capture('chicagoshots-quote-followups-'+width);

  const revise=main+' [data-cs-quote-edit]';
  assert.equal(await evaluate(node(revise)+'.textContent.trim()'),'Revise quote');
  await click(revise);
  await until(node(edit),'A verified sent quote can be revised');
  await submit(edit);
  await until(count(2)+'&&!'+node(edit),'Saving unchanged terms preserves the sent version and queue');
  assert.equal(primary.versions.length,1);
  await click(revise);
  await until(node(edit));
  await enter(edit,'amount','1299.95');
  await submit(edit);
  await until(count(1)+'&&!'+node(main),'A revised unsent version is removed from Awaiting reply');
  assert.equal(primary.status,'draft');
  assert.equal(primary.versions.length,2);
  assert.equal(primary.sentReceipts.length,1);
  await click(all);
  assert.ok(await evaluate(node(main+' [data-cs-quote-send-history]')+'?.textContent.includes('+JSON.stringify(followupReference)+')'));
  assert.ok(!await evaluate(node(main+' [data-cs-quote-sent]')),'The earlier sent receipt cannot appear as a send of version two');

  await click(main+' [data-cs-quote-send]');
  await until(node(send));
  await enter(send,'sentOn',followupSentOn);
  await enter(send,'evidenceReference',followupRevisedReference);
  await submit(send);
  await until(count(2)+'&&!'+node(send),'A separately recorded send returns the revised version to the queue');
  assert.equal(primary.sentReceipts.length,2);
  await click(awaiting);
  await click(main+' [data-cs-quote-close]');
  await until(node(close),'Close asks for explicit confirmation');
  assert.equal(primary.status,'sent');
  await click(close+' [data-cs-quote-cancel]');
  assert.equal(primary.status,'sent');
  await click(main+' [data-cs-quote-close]');
  await until(node(close));
  await submit(close);
  await until(count(1)+'&&!'+node(close)+'&&!'+node(main),'A deliberate close removes only the exact quote from Awaiting reply');
  assert.equal(primary.status,'lost');
  assert.equal(primary.sentReceipts.length,2);
  await click(all);
  assert.ok(await evaluate(node(main)+'?.textContent.includes("Closed")&&'+
    node(main+' [data-cs-quote-send-history]')+'?.textContent.includes('+JSON.stringify(followupRevisedReference)+')'));

  followupListUnavailable=true;
  await click('[data-cs-quote-refresh]');
  await until(node('[data-cs-quotes] [role=alert]')+'&&!'+node(awaiting),'An unavailable source cannot show an authoritative zero or cached queue count');
  followupListUnavailable=false;
  await click('[data-cs-quote-refresh]');
  await until(count(1),'A confirmed refresh restores the queue');
  const sendWrites=width===390?['chicagoshots-followup-sent-unconfirmed','chicagoshots-followup-sent-replay']
    :['chicagoshots-followup-sent-recorded'];
  assert.deepEqual(writes().map(call=>call.fixture),[...sendWrites,'chicagoshots-followup-unchanged',
    'chicagoshots-followup-revised','chicagoshots-followup-sent-recorded','chicagoshots-followup-closed']);
  for(const other of [firstProjectMember,scopes[1]]){
   await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+other.key+'&followup='+width+'#page/money'});
   await until(node(tab),'Other scopes open their accounting shell');
   if(await evaluate(node(tab+':enabled')))await click(tab);
   await until(node(tab)+'?.getAttribute("aria-pressed")==="true"','Other scope resolves Quotes tab');
   assert.ok(!await evaluate(node(awaiting)+'||'+node('[data-cs-quote-send],[data-cs-quote-close]')),
     'The ChicagoShots quote queue and its actions stay private to ChicagoShots managers');
  }
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-quote-followups',health:'passed',screenshot:queueCapture,state});
 }

 if(chicagoQuotes)for(const [width,identity,loseAcceptance] of [[390,scopes[0],true],[1440,firstProjectAdmin,false]]){
  const beforeCalls=calls.length,beforeErrors=pageErrors.length;
  const rootSelector='[data-cs-quotes]',form='[data-cs-quote-form]',acceptForm='[data-cs-quote-accept-form]';
  const input=(formSelector,name)=>formSelector+' [name="'+name+'"]';
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const fieldValue=selector=>evaluate(node(selector)+'.value');
  const enter=(selector,value)=>evaluate('(()=>{const field='+node(selector)+';field.value='+JSON.stringify(value)+
   ';field.dispatchEvent(new Event("input",{bubbles:true}));field.dispatchEvent(new Event("change",{bubbles:true}));return field.value;})()');
  const quoteWrites=()=>calls.slice(beforeCalls).filter(call=>call.path.startsWith('/api/proposals')&&call.method==='POST');
  quoteAuditRecord=null;quoteAuditRevisionNumber=0;quoteAuditAcceptanceRequest=null;quoteAuditLoseAcceptance=loseAcceptance;
  quoteInvoice=null;quoteInvoiceRequest=null;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'Asia/Tokyo'});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+identity.key+'&quotesWidth='+width+'#page/money'});
  await until(node('[data-accounting-tab="offers"]'),'Accounting Quotes tab is available');
  await click('[data-accounting-tab="offers"]');
  const newQuote=rootSelector+' [data-cs-quote-new]';
  await until(node(newQuote+':enabled'),'ChicagoShots owner has a custom quote composer');
  assert.ok(calls.slice(beforeCalls).some(call=>call.fixture==='chicagoshots-quote-list'),'Quote UI reads scoped saved proposals');
  assert.doesNotMatch(await evaluate(node(rootSelector)+'.textContent'),/\bCore\b|\bretainer\b|\$1,500/u);
  await click(newQuote);
  await until(node(form),'An explicit new-quote action opens the blank form');
  for(const name of ['client','contact','amount','scope'])assert.equal(await fieldValue(input(form,name)),'','New quotes leave '+name+' blank');
  assert.equal(quoteWrites().length,0,'Opening a quote form cannot write anything');
  const initial={client:quoteAuditBuyer,amount:'1250.37',currency:'CAD',scope:quoteAuditScope.join('\n'),timeline:quoteAuditTimeline};
  for(const [name,value] of Object.entries(initial))assert.equal(await enter(input(form,name),value),value);
  await click(form+' [type="submit"]');
  await until(node('[data-cs-quote-id]')+'?.textContent.includes('+JSON.stringify(quoteAuditBuyer)+')','The exact saved quote is displayed');
  assert.equal(quoteWrites().length,1);
  const card='[data-cs-quote-id="'+quoteAuditRecord.id+'"]';
  const invoiceAction=card+' [data-cs-quote-invoice]';
  if(chicagoQuoteInvoicing)assert.ok(!await evaluate(node(invoiceAction+':enabled')),
   'A draft quote cannot start invoice conversion');
  await click(card+' [data-cs-quote-edit]');
  await until(node(input(form,'amount')),'The saved quote can be edited');
  assert.equal(await fieldValue(input(form,'amount')),'1250.37');
  assert.equal(await fieldValue(input(form,'contact')),'','A saved blank contact remains blank on revision');
  await enter(input(form,'contact'),quoteAuditContact);
  await enter(input(form,'amount'),'1299.95');
  await enter(input(form,'scope'),quoteAuditRevision.join('\n'));
  await click(form+' [type="submit"]');
  await until(node(card)+'?.textContent.includes('+JSON.stringify(quoteAuditRevision[1])+')','The newer scope is displayed after the edit');
  assert.ok((await evaluate(node(card)+'.textContent')).includes(quoteAuditContact),'A separately entered contact appears on the revised quote');
  assert.equal(quoteWrites().length,2);
  await click(card+' [data-cs-quote-accept]');
  await until(node(acceptForm),'An explicit acceptance action opens the version review');
  assert.equal(await fieldValue(input(acceptForm,'acceptedOn')),'','The actual buyer acceptance date is never prefilled');
  assert.equal(await fieldValue(input(acceptForm,'evidenceReference')),'','Acceptance reference is never manufactured');
  assert.equal(await evaluate(node(input(acceptForm,'acceptedOn'))+'.max'),'2026-12-12','Latest acceptance day follows Chicago business time');
  assert.ok(await evaluate(node(acceptForm)+'.textContent.includes("1,299.95")'),'Acceptance shows the reviewed amount for the latest version');
  await click(acceptForm+' [type="submit"]');
  assert.equal(quoteWrites().length,2,'Empty acceptance cannot record a buyer agreement');
  await enter(input(acceptForm,'acceptedOn'),quoteAuditAcceptedOn);
  await click(acceptForm+' [type="submit"]');
  assert.equal(quoteWrites().length,2,'Acceptance cannot be saved without its evidence reference');
  await enter(input(acceptForm,'evidenceReference'),quoteAuditReference);
  await enter(input(acceptForm,'acceptedOn'),'2026-12-13');
  await click(acceptForm+' [type="submit"]');
  assert.equal(quoteWrites().length,2,'A future Chicago business date cannot be recorded');
  await enter(input(acceptForm,'acceptedOn'),quoteAuditAcceptedOn);
  await click(acceptForm+' [type="submit"]');
  if(loseAcceptance){
   await until(node(acceptForm+' [type="submit"]:enabled'),'A lost response preserves the same acceptance attempt for recovery');
   assert.ok(!await evaluate(node(card+' [data-cs-quote-receipt]')),'A lost acknowledgement cannot display optimistic acceptance');
   assert.equal(await fieldValue(input(acceptForm,'acceptedOn')),quoteAuditAcceptedOn);
   assert.equal(await fieldValue(input(acceptForm,'evidenceReference')),quoteAuditReference);
   await click(acceptForm+' [type="submit"]');
  }
  const receipt=card+' [data-cs-quote-receipt]';
  await until(node(receipt)+'?.textContent.includes('+JSON.stringify(quoteAuditReference)+')','The saved acceptance receipt displays its reference');
  assert.equal(await evaluate(node(receipt+' time[datetime]')+'.getAttribute("datetime")'),quoteAuditAcceptedOn);
  assert.ok(!await evaluate(node(card+' [data-cs-quote-edit]:enabled')),'Accepted quote remains locked');
  assert.deepEqual(quoteWrites().map(call=>call.fixture),[
   'chicagoshots-quote-created','chicagoshots-quote-edited',...(loseAcceptance?
    ['chicagoshots-quote-acceptance-unconfirmed','chicagoshots-quote-acceptance-replay']:['chicagoshots-quote-accepted']),
  ]);
  assert.equal(calls.slice(beforeCalls).filter(call=>call.method==='POST'&&/^\/(?:api\/(?:invoices|finance)|phantom-ai\/ops.*send)/u.test(call.path)).length,0,
   'Recording a buyer acceptance does not create an invoice, charge, or send anything');
  const state=await auditState();
  assert.ok(state.overflow<=2,'Quotes remain within the viewport');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0,'Quote interaction has no browser exception');
  results.push({scope:identity.key,width,route:'chicagoshots-quotes',health:'passed',
   screenshot:await capture('chicagoshots-quotes-'+width),state});
  if(!loseAcceptance){
   await cdp.send('Page.reload',{ignoreCache:true});
   await until(node('[data-accounting-tab="offers"]'),'Accounting Quotes returns after reload');
   await click('[data-accounting-tab="offers"]');
   await until(node(receipt)+'?.textContent.includes('+JSON.stringify(quoteAuditReference)+')',
    'The recorded receipt is restored from the API after reload');
   assert.equal(quoteWrites().length,3,'Reloading a recorded quote does not save or accept it again');
  }
  if(chicagoQuoteInvoicing){
   const invoiceForm='[data-cs-quote-invoice-form]',projectSelect=input(invoiceForm,'projectId');
   const submitInvoice=invoiceForm+' [type="submit"]';
   const openInvoice='[data-cs-quote-invoice-open]:enabled';
   const savedInvoice='[data-saved-invoice="'+quoteInvoiceId+'"]';
   const invoiceWrites=()=>quoteWrites().filter(call=>call.path.endsWith('/invoice-draft'));
   assert.equal(quoteInvoice,null,'Acceptance alone leaves Accounting unchanged');
   await until(node(invoiceAction+':enabled'),'An accepted quote offers native invoice drafting');
   await click(invoiceAction);
   await until(node(projectSelect)+'?.options.length>=3','The draft picker reads eligible saved projects');
   assert.equal(await fieldValue(projectSelect),'','The project picker requires an explicit selection');
   assert.deepEqual(await evaluate('Array.from('+node(projectSelect)+'.options).map(option=>option.value).filter(Boolean)'),
    quoteInvoiceProjects.map(project=>project.id),'The two saved projects have distinct choices');
   assert.equal(invoiceWrites().length,0,'Opening the project picker cannot create an invoice');
   await click(submitInvoice);
   assert.equal(invoiceWrites().length,0,'Saving without an explicitly chosen project cannot create an invoice');
   assert.equal(await enter(projectSelect,quoteInvoiceProject.id),quoteInvoiceProject.id);
   await until(node(submitInvoice+':enabled'),'Selecting a project enables saving the invoice draft');
   await click(submitInvoice);
   if(loseAcceptance){
    await until(node(submitInvoice+':enabled')+'?.textContent.includes("Retry exact save")',
     'A lost invoice acknowledgement offers a retry of the same operation');
    assert.deepEqual(invoiceWrites().map(call=>call.fixture),['chicagoshots-quote-invoice-unconfirmed']);
    assert.equal(await fieldValue(projectSelect),quoteInvoiceProject.id,'An interrupted save retains the exact selected project');
    assert.ok(!await evaluate(node(openInvoice)),'The interrupted save is not presented as confirmed');
    await click(submitInvoice);
   }
   await until(node(openInvoice),'A verified native draft offers its own open action');
   assert.ok(await evaluate(node(invoiceForm)+'?.textContent.includes('+JSON.stringify(quoteInvoiceNumber)+')'),
    'The handoff displays the exact saved invoice number');
   const expectedWrites=loseAcceptance?
    ['chicagoshots-quote-invoice-unconfirmed','chicagoshots-quote-invoice-replay']:['chicagoshots-quote-invoice-created'];
   assert.deepEqual(invoiceWrites().map(call=>call.fixture),expectedWrites);
   assert.ok(!await evaluate(node(savedInvoice)+'?.open'),'Saving and opening the native draft are separate actions');
   await click(openInvoice);
   await until(node(savedInvoice)+'?.open','Accounting opens the exact saved native invoice');
   const savedContent=await evaluate(node(savedInvoice)+'.textContent');
   for(const value of [quoteInvoiceNumber,quoteAuditBuyer,'1,299.95','CAD'])assert.ok(savedContent.includes(value),value+' appears in Accounting');
   assert.match(await evaluate(node(savedInvoice+' > summary')+'.textContent'),/\bDraft\s*$/iu);
   assert.ok(calls.slice(beforeCalls).some(call=>call.fixture==='chicagoshots-quote-invoice-ledger'),
    'The native record comes from the Accounting invoice API');
   assert.equal(await evaluate('document.querySelectorAll("[data-saved-invoice]").length'),1);
   if(!loseAcceptance){
    await cdp.send('Page.reload',{ignoreCache:true});
    await until(node('[data-accounting-tab="offers"]'),'Accounting Quotes is available after reopening the workspace');
    await click('[data-accounting-tab="offers"]');
    await until(node(invoiceAction+':enabled'),'The saved acceptance retains an invoice handoff');
    await click(invoiceAction);
    await until(node(openInvoice),'The existing native invoice can be reopened from the quote');
    assert.ok(calls.slice(beforeCalls).some(call=>call.fixture==='chicagoshots-quote-existing-invoice'));
    await click(openInvoice);
    await until(node(savedInvoice)+'?.open','Reopening the quote opens the same native record');
   }
   assert.deepEqual(invoiceWrites().map(call=>call.fixture),expectedWrites,'Opening the saved invoice does not create a second draft');
   assert.equal(calls.slice(beforeCalls).filter(call=>call.method!=='GET'&&
    /^\/(?:api\/(?:invoices|finance)|phantom-ai\/ops.*send)/u.test(call.path)).length,0,
   'Quote conversion does not separately create, send, charge or record payment in Accounting');
   const invoiceState=await auditState();
   assert.ok(invoiceState.overflow<=2,'The saved invoice remains within the viewport');
   assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0,'Invoice interaction has no browser exception');
   results.push({scope:identity.key,width,route:'chicagoshots-quote-invoicing',health:'passed',
    screenshot:await capture('chicagoshots-quote-invoicing-'+width),state:invoiceState});
  }
 }
 if(chicagoQuotes){
  const beforeCalls=calls.length;
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+firstProjectMember.key+'#page/money'});
  await until("!!document.querySelector('[data-workspace-page-body]')?.textContent.trim()", 'Member Accounting route settles');
  if(await evaluate("!!document.querySelector('[data-accounting-tab=offers]:enabled')")){
   await evaluate("document.querySelector('[data-accounting-tab=offers]').click()");
   await until("document.querySelector('[data-accounting-tab=offers]')?.getAttribute('aria-pressed')==='true'"+
     "&&!document.querySelector('[data-cs-quotes][aria-busy=true]')",'Member Quotes route settles');
  }
  assert.ok(!await evaluate("!!document.querySelector('[data-cs-quote-new]:enabled,[data-cs-quote-accept]:enabled,[data-cs-quote-invoice]:enabled')"),
   'Workspace members cannot create, accept or invoice owner quotes');
  assert.ok(!await evaluate('document.querySelector("[data-workspace-page-body]").textContent.includes('+JSON.stringify(quoteAuditReference)+')'),
   'Buyer acceptance evidence cannot leak through the member view');
  assert.equal(calls.slice(beforeCalls).filter(call=>call.method==='POST'&&call.path.startsWith('/api/proposals')).length,0);
 }
 if(invoiceCompletedWork)for(const [width,staleAfterJob] of [[390,false],[1440,false],[390,true]]){
  const linkedClient=width===390;
  const scope=linkedClient?scopes[0].key:firstProjectAdmin.key;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const card='[data-saved-invoice="'+nativeImportedInvoiceId+'"]';
  const linkAction=card+' [data-act="invoice-project-link"]';
  const picker='[data-finance-invoice-project-editor]';
  const logWork=picker+' [data-act="invoice-project-link-completed-work"]:enabled';
  const editor='[data-business-editor]';
  const field=name=>node(editor+' [name="'+name+'"]');
  const save=editor+' button[type="submit"]:enabled';
  const selectedProject=node(picker+' select[name="projectId"]');
  const before=calls.length,beforeErrors=pageErrors.length;
  const writes=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    (call.path===businessRecordsPath||/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path)));
  const projectWrites=()=>writes().filter(call=>call.path===businessRecordsPath&&call.method==='POST');
  const linkWrites=()=>writes().filter(call=>call.path===invoiceWorkLinkPath&&call.method==='PATCH');

  const original={...invoiceWorkOriginal,...(linkedClient?{clientContactId:workflowClientId}:{})};
  invoiceWorkRecord=original;
  invoiceWorkSavedProject=undefined;
  invoiceWorkProjectCommand=undefined;
  invoiceWorkLoseSaveAck=linkedClient&&!staleAfterJob;
  invoiceWorkStaleAfterJob=staleAfterJob;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/money'});

  await until(node(card),'The exact saved imported invoice loaded in Accounting');
  await click(card+' summary');
  await click(linkAction);
  await until(node(logWork),'An unlinked invoice offers to log completed work');
  assert.equal(writes().length,0,'Opening the link picker makes no changes');
  await click(logWork);

  await until("location.hash==='#page/business-projects'&&"+field('completedOn'),
    'The invoice opens the native completed-work editor');
  await until(field('clientContactId')+'?.textContent.includes('+JSON.stringify(invoiceWorkClientName)+')&&'+node(save),
    'Saved CRM choices are available before completing the job');
  assert.equal(await evaluate(field('clientContactId')+'.value'),linkedClient?workflowClientId:'',
    'Only the exact saved invoice client is preselected');
  assert.ok(await evaluate(field('completedOn')+'.required&&'+field('completedOn')+'.value===""'),
    'An invoice date never substitutes for the actual completion date');
  assert.equal(writes().length,0,'Opening the completed-work editor makes no changes');
  assert.equal((await auditState()).overflow,0,'The native completed-work editor fits the viewport');
  if(!staleAfterJob){
    results.push({scope,width,route:'invoice-completed-work-editor',health:'passed',screenshot:await capture('invoice-completed-work-editor-'+width)});
  }

  if(!linkedClient)await evaluate(field('clientContactId')+'.value='+JSON.stringify(workflowClientId)+';'+
    field('clientContactId')+'.dispatchEvent(new Event("change",{bubbles:true}))');
  await evaluate(field('title')+'.value='+JSON.stringify(invoiceWorkTitle));
  await click(save);
  assert.ok(await evaluate(field('completedOn')+'.validity.valueMissing'));
  assert.equal(writes().length,0,'Submitting without an actual completion date cannot create a record');
  await evaluate(field('completedOn')+'.value='+JSON.stringify(invoiceWorkDate));
  await click(save);
  if(invoiceWorkLoseSaveAck){
    await until(node(save)+'?.textContent.includes("Retry original save")',
      'The interrupted project save offers a deliberate exact retry');
    assert.equal(projectWrites().length,1,'The project save did not retry silently');
    assert.equal(linkWrites().length,0,'An unconfirmed project save cannot alter the invoice');
    await click(save);
  }

  if(staleAfterJob){
    await until("location.hash==='#page/money'&&"+node(card+'[open]')+'&&'+
      node('[data-saved-invoices] [role="status"]')+'?.textContent.includes("Review the current invoice")',
      'A revised invoice is reopened with a prompt to review its current record');
    assert.ok(await evaluate('!'+node(picker)),'A revised invoice cannot receive the preselected project');
    assert.equal(invoiceWorkRecord.projectId,undefined);
    assert.deepEqual(writes().map(call=>call.fixture),['invoice-completed-work-project-saved'],
      'A changed source invoice leaves the explicitly saved job intact and does not write a link');
    assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
    results.push({scope,width,route:'invoice-completed-work-stale-invoice',health:'passed',screenshot:await capture('invoice-completed-work-stale-invoice-'+width)});
    continue;
  }
  await until("location.hash==='#page/money'&&"+node(card+'[open]')+'&&'+
    selectedProject+'?.value==='+JSON.stringify(invoiceWorkProjectId),
    'The exact invoice reopened with the newly saved project preselected');
  assert.deepEqual(projectWrites().map(call=>call.fixture),invoiceWorkLoseSaveAck
    ?['invoice-completed-work-project-ack-lost','invoice-completed-work-project-replayed']
    :['invoice-completed-work-project-saved']);
  assert.equal(linkWrites().length,0,'Returning to Accounting does not silently write the invoice relationship');
  assert.equal(invoiceWorkRecord.projectId,undefined);
  assert.equal((await auditState()).overflow,0,'The returned invoice picker fits the viewport');
  results.push({scope,width,route:'invoice-completed-work-link',health:'passed',screenshot:await capture('invoice-completed-work-link-'+width)});

  await click(picker+' button[type="submit"]:enabled');
  await until('!'+node(picker)+'&&'+node(card+'[open]')+'&&'+node(linkAction)+'?.textContent.trim()==="Change project"',
    'Saving the project link confirms the exact invoice');
  assert.deepEqual(linkWrites().map(call=>call.fixture),['invoice-completed-work-link-saved']);
  const {projectId,updatedAt,...unchanged}=invoiceWorkRecord;
  assert.equal(projectId,invoiceWorkProjectId);
  const {updatedAt:oldUpdatedAt,...oldInvoice}=original;
  assert.notEqual(updatedAt,oldUpdatedAt);
  assert.deepEqual(unchanged,oldInvoice,'Linking preserves issued billing fields, printed number and original file');
  assert.equal(writes().length,projectWrites().length+linkWrites().length,
    'The completed-work handoff makes no extra financial writes');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }

 if(historicalInvoiceClient)for(const [width,identity] of [[390,scopes[0]],[1440,firstProjectAdmin]]){
  invoiceWorkHistoricalActive=true;
  invoiceWorkRecord={...invoiceWorkOriginal};
  invoiceWorkSavedProject=undefined;invoiceWorkProjectCommand=undefined;
  invoiceWorkLoseSaveAck=false;invoiceWorkStaleAfterJob=false;
  historicalClientSaved=undefined;historicalClientCommand=undefined;
  historicalClientLoseAck=width===390;
  historicalInvoiceLinkChanged=false;
  const before=calls.length,beforeErrors=pageErrors.length;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const card='[data-saved-invoice="'+nativeImportedInvoiceId+'"]';
  const linkAction=card+' [data-act="invoice-project-link"]';
  const openProject=card+' [data-act="invoice-open-linked-project"][data-id="'+nativeImportedInvoiceId+'"]';
  const picker='[data-finance-invoice-project-editor]';
  const editor='[data-business-editor][data-invoice-project-draft]';
  const review='[data-job-client-editor]';
  const add=editor+' [data-job-client-add]';
  const saveClient=review+' [data-job-client-save]';
  const saveJob=editor+' button[type="submit"]:enabled';
  const field=name=>node(editor+' [name="'+name+'"]');
  const reviewField=name=>node(review+' [name="'+name+'"]');
  const input=(target,value)=>evaluate('(()=>{const input='+target+';input.value='+JSON.stringify(value)+
    ';input.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const writes=()=>calls.slice(before).filter(call=>!['GET','HEAD','OPTIONS'].includes(call.method)&&
    (call.path===businessRecordsPath||call.path.startsWith('/orgs/'+workflowTenant+'/crm')||/^\/api\/(?:invoices|finance)(?:\/|$)/u.test(call.path)));
  const clientWrites=()=>writes().filter(call=>call.path===invoiceWorkClientPath);
  const open=scope=>cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key+'&historicalClient='+width+'#page/money'});
  const notes='Synthetic job notes entered before choosing the billing contact';

  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(identity);
  await until(node(card),'The historical invoice is available without a saved project or CRM client');
  await click(card+' > summary');
  assert.ok(!await evaluate(node(openProject)),'An unlinked invoice has no project to open');
  await click(linkAction);
  await until(node(picker+' [data-act="invoice-project-link-completed-work"]:enabled'),
    'The historical invoice can start a completed job when the saved project directory is empty');
  await click(picker+' [data-act="invoice-project-link-completed-work"]');
  await until("location.hash==='#page/business-projects'&&"+node(add+':enabled')+'&&'+field('clientContactId')+
    '?.textContent.includes("No saved CRM contacts")','The first completed job opens with an empty live CRM directory');
  assert.ok(calls.slice(before).some(call=>call.fixture==='invoice-completed-work-empty-clients'));
  assert.ok(calls.slice(before).some(call=>call.fixture==='invoice-completed-work-empty-projects'));
  assert.equal(await evaluate(field('completedOn')+'.value'),'','The source invoice does not manufacture the job completion date');
  await input(field('title'),invoiceWorkTitle);
  await input(field('completedOn'),invoiceWorkDate);
  await input(field('notes'),notes);
  await click(add);
  await until(node(review)+'&&'+reviewField('jobClientName'),'Add client opens the editable billing review');
  for(const [name,value] of Object.entries({jobClientName:invoiceWorkOriginal.clientName,
    jobClientCompany:invoiceWorkOriginal.clientCompany,jobClientEmail:invoiceWorkOriginal.clientEmail})){
    assert.equal(await evaluate(reviewField(name)+'.value'),value,'The exact saved billing value is available for review');
    assert.ok(await evaluate('!'+reviewField(name)+'.readOnly&&!'+reviewField(name)+'.disabled'),
      'The billing value is editable before saving');
  }
  assert.deepEqual(writes(),[],'Opening the invoice, job draft and client review performs no writes');
  const screenshot=await capture('chicagoshots-historical-client-review-'+width);
  assert.equal((await auditState()).overflow,0);
  await click(review+' [data-job-client-cancel]');
  await until('!'+node(review)+'&&'+node(add+':enabled'),'The client review can be cancelled without losing the job');
  assert.deepEqual(writes(),[]);
  assert.equal(await evaluate(field('clientContactId')+'.value'),'');
  await click(add);
  await until(node(review)+'&&'+node(saveClient+':enabled'));
  for(const [name,value] of Object.entries({jobClientName:historicalClientReview.name,
    jobClientCompany:historicalClientReview.organization,jobClientEmail:historicalClientReview.email})){
    await input(reviewField(name),value);
  }
  assert.deepEqual(writes(),[],'Editing the billing review does not save a client');
  if(historicalClientLoseAck){
    await evaluate('(()=>{const fetcher=window.fetch;window.__historicalClientAbort=false;'+
      'window.fetch=async(input,options)=>{try{return await fetcher(input,options);}catch(error){'+
      'if(String(input).includes("/crm/contacts/job-client")&&options?.signal?.aborted){'+
      'setTimeout(()=>{window.__historicalClientAbort=true;},0);}throw error;}};})()');
  }
  await click(saveClient);
  if(historicalClientLoseAck){
    for(let i=0;i<120&&!releaseHistoricalClientAck;i++)await pause(20);
    assert.equal(typeof releaseHistoricalClientAck,'function','The first request reaches CRM before its acknowledgement is held');
    assert.ok(await evaluate(node(saveClient+'[disabled]')+'?.textContent.includes("Saving client")'));
    await evaluate('window.dispatchEvent(new CustomEvent("pf:business-switch-start"))');
    releaseHistoricalClientAck();releaseHistoricalClientAck=undefined;
    await until('window.__historicalClientAbort===true','The first save settles as aborted while the workspace switch is pending');
    assert.ok(!await evaluate(field('clientContactId')+'?.value'),'Cancellation cannot adopt the held client response');
    await evaluate('window.dispatchEvent(new CustomEvent("pf:business-switch-failed"))');
    await until(node(saveClient+':enabled')+'?.textContent.includes("Retry original client save")',
      'A failed workspace switch restores the explicit retry for the unconfirmed original client save');
    assert.deepEqual(writes().map(call=>call.fixture),['invoice-completed-work-client-ack-lost']);
    assert.ok(await evaluate(reviewField('jobClientName')+'.disabled&&'+reviewField('jobClientEmail')+'.disabled'),
      'The captured request stays locked until its exact retry is confirmed');
    assert.ok(!invoiceWorkSavedProject&&!invoiceWorkRecord.projectId,'Unconfirmed client save cannot set a job or invoice project');
    await click(saveClient);
  }
  await until('!'+node(review)+'&&'+field('clientContactId')+'?.value==='+JSON.stringify(workflowClientId),
    'The same job editor selects the exact saved CRM client returned by the explicit client save');
  assert.deepEqual(writes().map(call=>call.fixture),historicalClientLoseAck
    ?['invoice-completed-work-client-ack-lost','invoice-completed-work-client-replayed']
    :['invoice-completed-work-client-saved']);
  assert.ok(clientWrites().every(call=>call.tenant===workflowTenant));
  for(const [name,value] of Object.entries({title:invoiceWorkTitle,completedOn:invoiceWorkDate,notes})){
    assert.equal(await evaluate(field(name)+'.value'),value,'Creating the client preserves the existing '+name);
  }
  assert.deepEqual(invoiceWorkRecord,invoiceWorkOriginal,'Saving the client leaves the source invoice untouched');
  assert.ok(!invoiceWorkSavedProject,'Saving a client does not implicitly save a job');

  await click(saveJob);
  await until("location.hash==='#page/money'&&"+node(card+'[open]')+'&&'+
    node(picker+' select[name="projectId"]')+'?.value==='+JSON.stringify(invoiceWorkProjectId),
    'The explicit job save returns to the exact source invoice with the new job ready to link');
  assert.equal(invoiceWorkSavedProject?.clientContactId,workflowClientId);
  assert.equal(invoiceWorkSavedProject?.completedOn,invoiceWorkDate);
  assert.equal(invoiceWorkSavedProject?.status,'complete');
  assert.deepEqual(invoiceWorkRecord,invoiceWorkOriginal,'Saving the job does not implicitly update the invoice');
  const beforeLink=writes().length;
  await click(picker+' button[type="submit"]:enabled');
  await until('!'+node(picker)+'&&'+node(openProject+':enabled'),
    'An explicit link save reveals Open linked project on the same invoice');
  assert.deepEqual(writes().slice(beforeLink).map(call=>call.fixture),['invoice-completed-work-link-saved']);
  const {projectId,updatedAt,...savedInvoice}=invoiceWorkRecord;
  const {updatedAt:originalRevision,...initialInvoice}=invoiceWorkOriginal;
  assert.equal(projectId,invoiceWorkProjectId);
  assert.notEqual(updatedAt,originalRevision);
  assert.deepEqual(savedInvoice,initialInvoice,'Linking preserves the old billing name, email, issue date, amount, number and original file');

  if(width===1440){
    const afterSave=calls.length;
    historicalInvoiceLinkChanged=true;
    await click(openProject);
    await until("location.hash==='#page/money'&&"+node('[data-saved-invoices] [role="status"]')+
      '?.textContent.includes("project link changed")&&'+node(openProject+':enabled'),
      'A newer project link cannot navigate to either project from the old saved invoice card');
    assert.ok(calls.slice(afterSave).some(call=>call.fixture==='invoice-completed-work-moved-link'));
    assert.ok(!calls.slice(afterSave).some(call=>call.path===businessRecordsPath));
  }
  const beforeOpen=calls.length,numberOfWrites=writes().length;
  await click(openProject);
  const target='[data-business-record-detail="'+invoiceWorkProjectId+'"]';
  await until("location.hash==='#page/business-projects'&&"+node(target+' h2')+'?.textContent.includes('+JSON.stringify(invoiceWorkTitle)+')',
    'Open linked project checks the saved invoice then opens its exact completed job');
  const navigationReads=calls.slice(beforeOpen);
  const exactInvoiceRead=navigationReads.findIndex(call=>call.method==='GET'&&call.fixture==='invoice-completed-work-invoice-read');
  const exactProjectRead=navigationReads.findIndex(call=>call.method==='GET'&&call.fixture==='invoice-completed-work-projects-read');
  assert.ok(exactInvoiceRead>=0&&exactProjectRead>exactInvoiceRead,'The exact saved invoice is checked before reading Projects');
  assert.equal(await evaluate('document.activeElement==='+node(target+' h2')),true);
  const beforeBack=calls.length;
  await evaluate('history.back()');
  await until("location.hash==='#page/money'&&"+node(card+'[open]')+'&&'+node(openProject+':enabled'),
    'Back restores the original saved invoice with its exact linked project action');
  assert.ok(calls.slice(beforeBack).some(call=>call.method==='GET'&&call.fixture==='invoice-completed-work-invoice-read'));
  assert.equal(writes().length,numberOfWrites,'Opening the saved project and returning is read-only');

  if(width===1440)for(const scope of [firstProjectMember,scopes[1]]){
    await open(scope);
    await until(node(card),'An ordinary invoice can still be read in the capability check');
    await click(card+' > summary');
    assert.ok(!await evaluate(node(openProject)+'||'+node(linkAction)+'||'+node(add)),
      'Member access and other businesses do not expose ChicagoShots client or project actions');
  }
  assert.deepEqual(writes().slice(-2).map(call=>call.fixture),
    ['invoice-completed-work-project-saved','invoice-completed-work-link-saved']);
  assert.equal(writes().length,clientWrites().length+2,'Only deliberate client, job and invoice link saves have effects');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
  results.push({scope:identity.key,width,route:'chicagoshots-historical-client',health:'passed',screenshot});
  invoiceWorkHistoricalActive=false;
 }

 if(invoiceOriginalMode)for(const width of [390,1440]){
  const manager=width===390?scopes[0].key:firstProjectAdmin.key,member=firstProjectMember.key;
  const downloadDirectory=path.join(artifacts,'original-download-'+width);
  mkdirSync(downloadDirectory,{recursive:true});
  await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloadDirectory});
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const open=(identity,scenario)=>cdp.send('Page.navigate',{
    url:origin+'/app/index.html?auditScope='+identity+'&originalInvoice='+scenario+'-'+width+'#page/money',
  });
  const accounting="location.hash==='#page/money'";
  const target='[data-saved-invoice="'+invoiceOriginalTargetId+'"]';
  const competing='[data-saved-invoice="'+invoiceOriginalOtherId+'"]';
  const originalAction=(row,action)=>row+' [data-act="invoice-original-'+action+'"]';
  const action=actionName=>originalAction(target,actionName);
  const editor='[data-invoice-original-editor]';
  const picker=editor+' [data-invoice-original-file]';
  const save=editor+' [data-act="invoice-original-save"]:not(:disabled)';
  const beforeCalls=calls.length,beforeErrors=pageErrors.length;
  const writes=()=>calls.slice(beforeCalls).filter(call=>call.method!=='GET'&&
    (call.path.startsWith('/api/invoices')||call.path.startsWith('/api/finance/')));
  const history=()=>writes().map(call=>call.fixture);
  const chooseInvoice=async()=>{
    await until(accounting+'&&'+node(target+' > summary')+'&&'+node(competing+' > summary'),
      'Accounting must display both exact invoice rows for the same saved client');
    if(!await evaluate(node(target)+'?.open'))await click(target+' > summary');
  };
  const prepareFile=async fixture=>{
    await until(node(action('select')+':not(:disabled)'),'An authorized invoice must offer Attach original or Replace original');
    await click(action('select'));
    await until(node(picker),'The invoice original editor must have its private local file picker');
    const base64=fixture.bytes.toString('base64');
    await evaluate('(()=>{const file=new Uint8Array(Array.from(atob('+JSON.stringify(base64)+'),c=>c.charCodeAt(0)));'+
      'const data=new DataTransfer();data.items.add(new File([file],'+JSON.stringify(fixture.metadata.fileName)+
      ',{type:"application/pdf"}));const input='+node(picker)+
      ';input.files=data.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await until(node(save),'Choosing a valid local invoice original must enable explicit Save');
  };

  invoiceOriginalRecord=invoiceOriginalTarget;
  invoiceOriginalVersion=1;
  invoiceOriginalLostAck=false;
  invoiceOriginalConflict=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  const [first,replacement]=invoiceOriginalPayloads;
  await open(manager,'select');
  await chooseInvoice();
  await prepareFile(first);
  assert.deepEqual(writes(),[],'Opening the editor and staging the original may not write any business data');
  assert.ok(await evaluate('!'+node(originalAction(competing,'download'))),'The invoice with the same client stays independent');
  assert.equal((await auditState()).overflow,0);
  await evaluate(node(editor)+'.scrollIntoView({block:"center"})');
  results.push({scope:manager,width,route:'invoice-original-ready',health:'passed',
    screenshot:await capture('invoice-original-ready-'+width)});

  invoiceOriginalLostAck=true;
  await click(save);
  await until(node(save)+'?.textContent.includes("Retry original change")',
    'An unconfirmed write keeps the exact original choice available for retry');
  assert.deepEqual(history(),['invoice-original-ack-lost']);
  await click(save);
  await until(node(target)+'?.open&&'+node(action('download'))+'&&!'+node(editor),
    'Retry must confirm the already-saved original and reopen the exact invoice');
  assert.deepEqual(history(),['invoice-original-ack-lost','invoice-original-replayed']);
  assert.equal(writes()[0].expectedUpdatedAt,writes()[1].expectedUpdatedAt,'Retry must preserve the original invoice revision');
  assert.equal(invoiceOriginalVersion,2,'Retry must not commit a second invoice revision');
  assert.deepEqual(invoiceOriginalRecord.originalAttachment,first.metadata);
  assert.ok(await evaluate(node(target)+'.textContent.includes('+JSON.stringify(first.metadata.fileName)+')'));

  await open(manager,'after-reload');
  await chooseInvoice();
  await until(node(action('download')),'A fresh Accounting page restores the verified original metadata from the server');
  await click(action('download'));
  const downloaded=path.join(downloadDirectory,first.metadata.fileName);
  for(let wait=0;wait<80&&!existsSync(downloaded);wait++)await pause(100);
  assert.ok(existsSync(downloaded),'The browser must finish downloading the exact saved original');
  assert.deepEqual(readFileSync(downloaded),first.bytes);
  const downloadReads=calls.slice(beforeCalls).filter(call=>call.fixture==='invoice-original-download');
  assert.equal(downloadReads.length,1);
  assert.equal(downloadReads[0].path,invoiceOriginalPath);
  assert.deepEqual(history(),['invoice-original-ack-lost','invoice-original-replayed'],'Download must not write financial records');
  results.push({scope:manager,width,route:'invoice-original-reloaded',health:'passed',
    screenshot:await capture('invoice-original-reloaded-'+width)});

  await prepareFile(replacement);
  invoiceOriginalConflict=true;
  await click(save);
  await until(node(action('download'))+'&&!'+node(editor)+'&&document.body.textContent.includes("Review its current original")',
    'A stale revision must reopen the current invoice for explicit review');
  assert.equal(history().at(-1),'invoice-original-stale');
  assert.deepEqual(invoiceOriginalRecord.originalAttachment,first.metadata,'Stale replacement must keep the current file');
  await prepareFile(replacement);
  await click(save);
  await until(node(target)+'?.open&&!'+node(editor)+'&&'+node(target)+'.textContent.includes('+JSON.stringify(replacement.metadata.fileName)+')',
    'A fresh explicit replacement must appear only on the exact saved invoice');
  assert.deepEqual(invoiceOriginalRecord.originalAttachment,replacement.metadata);

  await click(action('remove'));
  await until(node(save),'Removing an original must present an explicit confirmation');
  assert.equal(history().length,4,'Opening removal must not affect the saved invoice');
  await click(save);
  await until(node(target)+'?.open&&'+node(action('select'))+'&&!'+node(action('download'))+'&&!'+node(editor),
    'Explicit removal must restore the Attach original action without changing the invoice amount');
  const {updatedAt:revision,...unchanged}=invoiceOriginalRecord;
  const {updatedAt:fixtureRevision,...expected}=invoiceOriginalTarget;
  assert.notEqual(revision,fixtureRevision);
  assert.deepEqual(unchanged,expected,'Attachment changes cannot update the amount, client, issue date, or status');
  assert.deepEqual(history(),['invoice-original-ack-lost','invoice-original-replayed','invoice-original-stale',
    'invoice-original-changed','invoice-original-changed']);
  assert.ok(writes().every(call=>call.method==='PUT'&&call.path===invoiceOriginalPath),'Only the original attachment endpoint may receive writes');

  const beforeMember=calls.length;
  await open(member,'member');
  await until(accounting+'&&'+node(target+' > summary')+'&&'+node(competing+' > summary'),
    'Read-only Accounting keeps invoices visible while hiding original file controls');
  assert.ok(await evaluate('!document.querySelector(\'[data-act^="invoice-original-"], [data-invoice-original-editor]\')'),
    'Members cannot stage, change or download private invoice originals');
  assert.ok(calls.slice(beforeMember).every(call=>!call.path.endsWith('/original')));
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }

 if(unbilledWorkQueue)for(const width of [390,1440]){
  const scope=scopes[0].key,member=firstProjectMember.key;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const open=(identity,section)=>cdp.send('Page.navigate',{
    url:origin+'/app/index.html?auditScope='+identity+'&unbilledWidth='+width+'#page/'+section,
  });
  const studio="location.hash==='#page/chicagoshots'";
  const projects="location.hash==='#page/business-projects'";
  const account="location.hash==='#page/money'";
  const queueButton='[data-cs-open-unbilled-work]';
  const preview='[data-cs-priority-lane=unbilled-work]';
  const filter='[data-business-filter]';
  const refresh='[data-business-reload]';
  const worklist='[data-business-unbilled-work]';
  const rows='[data-business-record]';
  const queueActive=projects+'&&'+node(worklist)+'&&'+node(filter)+'?.value==="unbilled"';
  const selected='[data-business-record-detail="'+unbilledTarget.id+'"]';
  const editor='[data-invoice-composer] [data-invoice-draft]';
  const targetRow='[data-select-business-record="'+unbilledTarget.id+'"]';
  const before=calls.length,beforeErrors=pageErrors.length;
  const financeWrites=()=>calls.slice(before).filter(call=>call.method!=='GET'&&
    (call.path.startsWith('/api/invoices')||call.path.startsWith('/api/finance/')));
  const currentRows=()=>evaluate('[...document.querySelectorAll('+JSON.stringify(rows)+')].map(row=>row.dataset.businessRecord)');
  unbilledDraft=null;unbilledQueueState='current';
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await open(scope,'chicagoshots');
  await until(studio+'&&'+node(queueButton),'Studio exposes the unbilled-work entry');
  assert.equal(await evaluate(node(preview+' [data-cs-priority-count]')+'.textContent.trim()'),String(unbilledJobs.length));
  assert.ok(await evaluate('!'+node(preview+' [data-cs-priority-project="'+unbilledTarget.id+'"]')),
    'The fourth job is not in Studio’s compact preview');
  await click(queueButton);
  await until(queueActive+'&&'+node(targetRow),'The native Projects filter opens with the fourth job');
  assert.deepEqual(await currentRows(),unbilledJobs.slice(0,20).map(row=>row.id));
  assert.ok(await evaluate(node(worklist+' th:last-child')+'?.textContent.trim()==="Completed on"'));
  assert.equal((await auditState()).overflow,0);
  assert.ok(calls.slice(before).some(call=>call.fixture==='unbilled-queue-read'));
  assert.ok(await evaluate(`(()=>{const table=document.querySelector('[data-business-unbilled-work] .business-record-table-wrap');
    return table.scrollWidth<=table.clientWidth+1;})()`),'The project, client and completion columns fit together');
  results.push({scope,width,route:'unbilled-worklist',health:'passed',screenshot:await capture('unbilled-worklist-'+width)});
  await click('[data-business-page=next]');
  await until(queueActive+'&&'+node('[data-business-record="'+unbilledJobs[22].id+'"]'),
    'Pagination makes every verified job reachable');
  assert.deepEqual(await currentRows(),unbilledJobs.slice(20).map(row=>row.id));
  await click('[data-business-page=prev]');
  await until(queueActive+'&&'+node(targetRow));

  const worklistAlert=queueActive+'&&'+node(worklist+' [data-business-retry]')+'&&!'+node(rows);
  for(const state of ['unavailable','stale']){
    unbilledQueueState=state;
    const beforeRefresh=calls.length;
    await click(refresh);
    await until(worklistAlert,'Unavailable or stale source evidence cannot look like empty or permit an invoice action');
    assert.ok(calls.slice(beforeRefresh).some(call=>call.fixture==='unbilled-queue-read'&&call.queueState===state));
    assert.ok(await evaluate('!'+node('[data-draft-project-invoice]')));
    unbilledQueueState='current';
    await click(worklist+' [data-business-retry]');
    await until(queueActive+'&&'+node(targetRow),'Refreshing restores the verified queue');
  }
  unbilledQueueState='empty';
  await click(refresh);
  await until(queueActive+'&&'+node(worklist+' .business-empty')+
    '?.textContent.includes("No completed projects without a linked invoice")&&!'+node(rows),
    'A successfully checked empty queue has an empty state');
  unbilledQueueState='current';
  await click(refresh);
  await until(queueActive+'&&'+node(targetRow));

  await click(targetRow);
  await until(queueActive+'&&'+node(selected));
  unbilledQueueState='target-removed';
  const beforeRemovedDraft=calls.length;
  await click(selected+' [data-draft-project-invoice]');
  await until(queueActive+'&&!'+node(targetRow)+'&&'+node('[data-business-hub]')+
    '?.textContent.includes("This project is no longer in unbilled work")',
    'When the project leaves the queue, Draft invoice refreshes the list without opening Accounting');
  assert.ok(calls.slice(beforeRemovedDraft).some(call=>call.fixture==='unbilled-queue-read'));
  assert.deepEqual(financeWrites(),[]);
  unbilledQueueState='current';
  await click(refresh);
  await until(queueActive+'&&'+node(targetRow));
  await click(targetRow);
  await until(queueActive+'&&'+node(selected));
  const beforeDraft=calls.length;
  await click(selected+' [data-draft-project-invoice]');
  const bound=node(editor+' [name=projectId]');
  await until(account+'&&'+bound+'?.disabled&&'+bound+'?.value==='+JSON.stringify(unbilledTarget.id)+
    '&&'+bound+'?.options[0]?.textContent==='+JSON.stringify(unbilledTarget.title),
    'Draft invoice opens the native composer for the selected same-title fourth job');
  assert.ok(calls.slice(beforeDraft).some(call=>call.fixture==='unbilled-invoices-read'));
  assert.deepEqual(financeWrites(),[],'Opening the native composer is read-only');
  await evaluate('(()=>{const form='+node(editor)+';form.querySelector("[name=description]").value="Synthetic unbilled work invoice";'+
    'form.querySelector("[name=unitPrice]").value="125.00";for(const input of form.querySelectorAll("input"))'+
    'input.dispatchEvent(new Event("input",{bubbles:true}));form.requestSubmit();})()');
  await until(account+'&&'+node('[data-saved-invoice="'+unbilledDraftId+'"]')+'?.open',
    'The explicit save records and displays the exact draft');
  assert.deepEqual(financeWrites().map(call=>call.fixture),['unbilled-explicit-draft-saved']);
  const beforeBack=calls.length;
  await evaluate('history.back()');
  await until(queueActive+'&&'+node('[data-business-record="'+unbilledJobs[20].id+'"]')+'&&!'+node(targetRow),
    'Back keeps the unbilled filter, drops the now-invoiced job and pulls in the next row');
  assert.ok(calls.slice(beforeBack).some(call=>call.fixture==='unbilled-queue-read'));
  assert.deepEqual(await currentRows(),remainingUnbilled().slice(0,20).map(row=>row.id));
  results.push({scope,width,route:'unbilled-after-draft',health:'passed',screenshot:await capture('unbilled-after-draft-'+width)});

  const beforeMember=calls.length;
  await open(member,'chicagoshots');
  await until(studio+'&&'+node(preview)+'?.textContent.includes("Available to workspace owners and admins")',
    'A member can see Studio without billing actions or counts');
  assert.ok(await evaluate('!'+node(queueButton)));
  await open(member,'business-projects');
  await until(projects+'&&'+node('[data-business-hub][aria-busy=false]'));
  assert.ok(await evaluate('!'+node(filter+' option[value=unbilled]')));
  assert.ok(!calls.slice(beforeMember).some(call=>call.path===unbilledQueuePath));
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(projectAccountingRoundTrip)for(const width of [390,1440]){
  const scope=scopes[0].key;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const back=()=>evaluate('history.back()');
  const detail=project=>'[data-business-record-detail="'+project.id+'"]';
  const selected=detail(projectAccountingProject);
  const action=selected+' [data-project-finance-record-expense]';
  const pinned='[data-finance-expense-pinned-project]';
  const form='[data-finance-expense-form]';
  const save=form+' [data-finance-expense-save]';
  const invoice=selected+' [data-project-finance-open-invoice="'+jobFinanceInvoiceId+'"]';
  const savedInvoice='[data-saved-invoice="'+jobFinanceInvoiceId+'"]';
  const savedExpense='[data-project-finance-expense="'+projectAccountingExpenseDetails.id+'"]';
  const onProjects="location.hash==='#page/business-projects'";
  const onMoney="location.hash==='#page/money'";
  const before=calls.length,beforeErrors=pageErrors.length;
  const writes=()=>calls.slice(before).filter(call=>call.path===projectExpensePath||
    call.method!=='GET'&&(call.path.startsWith('/api/finance/')||call.path.startsWith('/api/invoices')));
  const loadedProject=onProjects+'&&'+node(invoice)+'&&'+node(action);
  const verifyFreshRecords=since=>assert.ok(calls.slice(since).some(call=>call.fixture==='project-accounting-records-read'),
    'Accounting checks the selected project using a fresh scoped records read');
  const browserLedger=body=>evaluate(`(async()=>{
    const url=new URL(document.querySelector('script[src*="/app/js/main.js"]').src);
    url.pathname='/app/js/store.js';
    const {store}=await import(url.href);
    ${body}
  })()`);
  projectAccountingExpense=null;projectAccountingInvoiceMoved=false;projectAccountingProjectMissing=false;
  projectAccountingInvoiceUnavailable=false;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'&accountingWidth='+width+'#page/business-projects'});
  await until(onProjects+'&&'+node(detail(projectAccountingOther)),
    'The same-title project with higher work priority initially opens');
  await click('[data-select-business-record="'+projectAccountingProject.id+'"]');
  await until(loadedProject,'The exact second project opens with its expense action and linked invoice');
  const beforeOpeningExpense=calls.length;
  projectAccountingProjectMissing=true;
  await browserLedger(`store.state.finance.transactions.push({id:'legacy-job-test',ws:${JSON.stringify(workflowTenant)},
    amount:-10,date:'2026-12-05',description:'Existing browser expense'});`);
  await click(action);
  await until(onMoney+'&&document.body.textContent.includes("sync this browser’s existing transactions")',
    'Opening the project form defers migration of legacy browser transactions');
  assert.ok(await browserLedger("return store.state.finance.transactions.some(row=>row.id==='legacy-job-test');"),
    'Opening Accounting preserves the existing browser transaction');
  assert.deepEqual(writes(),[],'Opening a job expense never auto-imports browser transactions');
  await browserLedger("store.state.finance.transactions=store.state.finance.transactions.filter(row=>row.id!=='legacy-job-test');");
  await click('[data-act=finance-refresh]');
  await until(onMoney+'&&'+node(save+':disabled')+'&&'+node('[data-act=finance-expense-retry-project]'),
    'A missing pinned project blocks saving even when another same-title project is available');
  verifyFreshRecords(beforeOpeningExpense);
  assert.ok(await evaluate('!'+node(pinned)),'An unresolved project cannot display a verified project pin');
  assert.deepEqual(writes(),[],'Opening the form and failing verification do not write');
  projectAccountingProjectMissing=false;
  const beforeRetry=calls.length;
  await click('[data-act=finance-expense-retry-project]');
  await until(onMoney+'&&'+node('[data-finance-expense-pinned-project="'+projectAccountingProject.id+'"]'), 'Retry pins the exact project');
  verifyFreshRecords(beforeRetry);
  assert.ok(await evaluate(node(pinned)+'.textContent.includes('+JSON.stringify(projectAccountingTitle)+')&&!'+
    node(form+' select[name=project_id]')),'The native expense form displays its verified project and cannot switch jobs');
  assert.equal((await auditState()).overflow,0);
  results.push({scope,width,route:'project-expense-form',health:'passed',screenshot:await capture('project-expense-form-'+width)});
  const fieldValues={description:projectAccountingExpenseDetails.description,amount:'42.50',currency:'USD',
    spent_on:projectAccountingExpenseDetails.date,category:projectAccountingExpenseDetails.category,
    receipt_reference:projectAccountingReceipt.reference};
  await evaluate('(()=>{for(const [name,value] of Object.entries('+JSON.stringify(fieldValues)+')){const field='+node(form)+
    '.elements.namedItem(name);field.value=value;field.dispatchEvent(new Event("input",{bubbles:true}));}})()');
  assert.deepEqual(writes(),[],'Editing expense fields remains read-only until Save');
  await click(save);
  await until(onMoney+'&&'+node('[data-finance-transaction="'+projectAccountingExpenseDetails.id+'"]')+
    '&&!'+node(form),'Saving the expense focuses a current ledger row');
  assert.equal(projectAccountingExpense.projectId,projectAccountingProject.id);
  assert.equal(projectAccountingExpense.receipt.reference,projectAccountingReceipt.reference);
  assert.deepEqual(writes().map(call=>call.fixture),['project-accounting-expense-saved']);
  await back();
  await until(loadedProject+'&&'+node(selected+' '+savedExpense)+'?.textContent.includes('+
    JSON.stringify(projectAccountingReceipt.reference)+')','Back opens the original project and refreshes the saved expense and receipt');
  assert.ok(await evaluate(node(selected+' [data-project-finance-total="expenses_minor"]')+'.textContent.includes("42.50")'));
  results.push({scope,width,route:'project-expense-roundtrip',health:'passed',screenshot:await capture('project-expense-roundtrip-'+width)});
  const beforeOpeningInvoice=calls.length;
  projectAccountingInvoiceUnavailable=true;
  await click(invoice);
  await until(onMoney+'&&'+node('[data-act=invoice-refresh]')+'?.textContent.includes("Retry invoices")',
    'A failed read offers an invoice retry without opening a cached invoice');
  assert.ok(await evaluate('!'+node(savedInvoice)+'?.open'));
  await click('[data-act=invoice-refresh]');
  await until(onMoney+'&&'+node(savedInvoice)+'?.open','The current linked invoice opens in Accounting');
  assert.ok(calls.slice(beforeOpeningInvoice).some(call=>call.fixture==='project-accounting-invoices-read'),
    'Opening a linked invoice refreshes the Accounting invoice source');
  await back();
  await until(loadedProject,'Back from the invoice restores the same selected project');
  projectAccountingInvoiceMoved=true;
  const beforeMovedInvoice=calls.length;
  await click(invoice);
  await until(onMoney+'&&'+node('[data-saved-invoices] [role=status]')+
    '?.textContent.includes("no longer available for the selected project")',
    'An invoice reassigned while Accounting is cached cannot open for its former project');
  assert.ok(calls.slice(beforeMovedInvoice).some(call=>call.fixture==='project-accounting-invoices-read'));
  assert.ok(await evaluate('!'+node(savedInvoice)+'?.open'),'The reassigned invoice remains closed');
  assert.deepEqual(writes().map(call=>call.fixture),['project-accounting-expense-saved'],
    'Reviewing either invoice state adds no financial writes');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(firstProjectStarts)for(const width of [390,1440]){
  const owner='chicagoshots-owner';
  const projects='business-projects';
  const starter='[data-project-start-sources]';
  const hub='[data-business-hub]';
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const route=id=>'location.hash==='+JSON.stringify('#page/'+id);
  const open=scope=>cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope+'#page/'+projects});
  const ready=route(projects)+'&&'+node(hub+"[aria-busy='false']");
  const beforeCalls=calls.length,beforeErrors=pageErrors.length;
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});

  firstProjectSource='loading';
  await open(owner);
  await until(route(projects)+'&&'+node(hub+"[aria-busy='true']"),'Projects did not wait for saved records');
  assert.ok(await evaluate('!'+node(starter)),'The starter must stay hidden until the records read verifies emptiness');

  firstProjectSource='unavailable';
  for(const release of releaseFirstProjectRecords)release();
  await until(ready+'&&'+node('[data-business-retry]'),'Projects did not report its failed records read');
  assert.ok(await evaluate('!'+node(starter)),'A failed read must not be presented as an empty workspace');

  firstProjectSource='malformed';
  await click('[data-business-retry]');
  await until(ready+'&&'+node('[data-business-retry]'),'Projects did not reject a successful response without a records array');
  assert.ok(await evaluate('!'+node(starter)),'Missing records must not be presented as an empty workspace');

  firstProjectSource='ready';
  await click('[data-business-retry]');
  await until(ready+'&&'+node(starter),'ChicagoShots did not offer the verified first-project actions');
  const starterLayout=await auditState();
  assert.equal(starterLayout.overflow,0);
  const screenshot=await capture('first-project-starts-'+width);
  const actions=['[data-new-business-work]','[data-log-completed-project]','[data-business-route="business-bookings"]','[data-business-route="business-calendar"]'];
  for(const action of actions){
    assert.ok(await evaluate('!!'+node(starter+' '+action+':enabled')),'Missing usable first-project action '+action);
  }
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll('+JSON.stringify(starter+' [data-business-route]')+'),button=>button.textContent.trim())'),
    ['Client requests','Google Calendar'],'The source actions use their native workspace labels');

  for(const action of actions.slice(0,2)){
    await click(starter+' '+action);
    await until(node('[data-business-editor]'),'The first-project action did not open its native editor');
    if(action===actions[1]){
      assert.ok(await evaluate('!!'+node('[data-business-editor] [name="completedOn"]')),
        'Log completed work includes the actual completion date');
    }
    await click('[data-business-cancel]');
    await until(node(starter),'Closing the unsaved draft did not return to Projects');
  }

  await click(starter+' '+actions[2]);
  await until(route('business-bookings')+'&&'+node('[data-prd-open="'+requestFixtureId+'"]'),
    'Client requests did not open the existing saved-request desk');
  await evaluate('history.back()');
  await until(ready+'&&'+node(starter),'Back from Client requests did not return to Projects');
  await click(starter+' '+actions[3]);
  await until(route('business-calendar')+'&&'+node('[data-workspace-calendar] [data-wcal-day]'),
    'Google Calendar did not open the native calendar');
  await until('!'+node('[data-wcal-settings-status]')+'?.textContent.includes("Checking")',
    'The native Google Calendar status did not settle');

  firstProjectSource='draft';
  await open(owner);
  await until(ready+'&&'+node('[data-business-record="'+requestLinkedProjectId+'"]'),'The existing saved draft did not load');
  assert.ok(await evaluate('!'+node(starter)),'An existing project draft suppresses first-project onboarding');
  await evaluate('(()=>{const field='+node('[data-business-search]')+
    ';field.value="no matching fixture project";field.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await until(node('.business-empty')+'?.textContent.includes("No matching work")',
    'The filtered-empty project view did not explain how to recover');
  assert.ok(await evaluate('!'+node(starter)),'Filtering existing projects must not appear as a first-project state');

  firstProjectSource='ready';
  await open(firstProjectAdmin.key);
  await until(ready+'&&'+node(starter),'A ChicagoShots admin could not use the first-project entry points');
  await open(firstProjectMember.key);
  await until(ready,'The member Projects workspace did not settle');
  assert.ok(await evaluate('!'+node(starter)),'A ChicagoShots member must not see management onboarding');
  await open(scopes[1].key);
  await until(ready,'The isolation-check workspace Projects view did not load');
  assert.ok(await evaluate('!'+node(starter)),'The ChicagoShots onboarding must stay out of other businesses');

  assert.ok(calls.slice(beforeCalls).filter(call=>call.path===businessRecordsPath||
    call.path.startsWith('/api/business-workspaces/project-booking')||call.path.startsWith(calendarPath))
    .every(call=>call.method==='GET'),'Opening first-project entry points must not write a project or Google event');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0,
    'The first-project workflow should not throw in the app shell');
  results.push({scope:owner,width,route:'business-projects',scenario:'first-project-starts',health:'passed',screenshot,state:starterLayout});
 }
 if(projectCalendarHandoff)for(const width of [390,1440]){
  const scope='chicagoshots-owner', before=calls.length, beforeErrors=pageErrors.length;
  const projectRoute='#page/business-projects',calendarRoute='#page/business-calendar';
  const baseUrl=origin+'/app/index.html?auditScope='+scope;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const select=id=>'[data-select-business-record="'+id+'"]';
  const detail=id=>'[data-business-record-detail="'+id+'"]';
  const draft=id=>'[data-draft-project-calendar="'+id+'"]';
  const click=selector=>evaluate(node(selector)+'.click()');
  const modal='[data-wcal-event-editor][open]';
  const field=name=>node(modal+' [name="'+name+'"]');
  const writes=()=>calls.slice(before).filter(call=>call.path===calendarPath+'/events/create');
  async function openJob(record){
    await until(node(select(record.id)),'The saved project did not appear in Projects');
    await click(select(record.id));
    await until(node(detail(record.id)),'Projects did not select the exact saved job');
  }
  async function openDraft(record){
    await until(node(draft(record.id))+'&&!'+node(draft(record.id))+'.disabled','The selected project did not offer a Calendar draft');
    await click(draft(record.id));
  }
  async function expectedDraft(record,date){
    await until('location.hash==='+JSON.stringify(calendarRoute)+'&&'+node(modal+' [data-wcal-project-draft]'),
      'Calendar did not open the project draft in its native event editor');
    const inputs=await evaluate('({title:'+field('title')+'.value,start:'+field('start')+'.value,end:'+field('end')+
      '.value,startTime:'+field('startTime')+'.value,endTime:'+field('endTime')+'.value,location:'+field('location')+
      '.value,allDay:'+field('allDay')+'.checked,zone:'+node('[data-wcal-event-timezone]')+'.textContent,target:'+
      node('[data-wcal-event-destination]')+'.textContent})');
    assert.deepEqual(inputs,{title:record.title,start:date,end:date,startTime:'',endTime:'',location:'',allDay:false,
      zone:'Times use America/Chicago.',target:'Google Calendar · ChicagoShots projects'});
    const formText=await evaluate(node(modal)+'.textContent');
    assert.ok(!formText.includes(handoffProject.customer)&&!formText.includes(handoffProject.notes));
  }
  async function backTo(record){
    await evaluate('history.back()');
    await until('location.hash==='+JSON.stringify(projectRoute)+'&&'+node(detail(record.id)),
      'Back did not return to the exact selected native project');
  }
  handoffProjectChanged=false;holdHandoffProjectRead=false;handoffCalendarState='ready';handoffEvent=undefined;
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:baseUrl+projectRoute});

  await openJob(handoffProjects[3]);
  assert.ok(await evaluate('!'+node(draft(handoffProjects[3].id))),'A completed job does not offer a new scheduling draft');
  await openJob(handoffProject);
  const beforeDraft=calls.length;
  await openDraft(handoffProject);
  await expectedDraft(handoffProject,handoffProjectDay);
  assert.ok(calls.slice(beforeDraft).some(call=>call.path===businessRecordsPath&&call.method==='GET'&&call.scopedProjectRead),
    'Drafting rereads the saved project under the current ChicagoShots session');
  assert.equal(writes().length,0,'Opening the editor makes no Google event write');
  await click('[data-wcal-event-save]');
  assert.equal(writes().length,0,'A timed project draft needs actual times before a write');
  assert.equal((await auditState()).overflow,0,'Draft Calendar event fits the current viewport');
  results.push({scope,width,route:'project-calendar-handoff',health:'passed',screenshot:await capture('project-calendar-handoff-'+width)});
  await click('[data-wcal-editor-cancel]');
  await until('!'+node(modal),'Cancel closes the project Calendar editor');
  assert.equal(writes().length,0,'Cancel makes no Google event write');
  await backTo(handoffProject);

  await openJob(handoffProjects[2]);
  await openDraft(handoffProjects[2]);
  await expectedDraft(handoffProjects[2],'');
  await click('[data-wcal-editor-cancel]');
  await backTo(handoffProjects[2]);

  await openJob(handoffProject);
  handoffProjectChanged=true;
  await openDraft(handoffProject);
  await until(node('[data-project-calendar-status]')+'?.textContent.toLowerCase().includes("refresh")',
    'When the selected saved project changes, the draft is blocked with a refresh notice');
  assert.ok(await evaluate('location.hash==='+JSON.stringify(projectRoute)+'&&!'+node(modal)),
    'Changed project evidence cannot open a draft for a same-name job');
  handoffProjectChanged=false;
  await cdp.send('Page.navigate',{url:baseUrl+projectRoute});
  await openJob(handoffProject);
  if(width===390){
    handoffCalendarState='connected';
    await openDraft(handoffProject);
    await until('location.hash==='+JSON.stringify(calendarRoute)+'&&'+node('[data-wcal-settings]:not([hidden])')+'&&'+
      node('[data-wcal-settings-status]')+'?.textContent.includes("finish the project event")',
      'An incomplete Calendar connection offers actionable setup for the pending project draft');
    assert.ok(await evaluate('!'+node(modal)),'An unready Google connection cannot open the native editor');
    assert.equal(writes().length,0,'An incomplete Google connection makes no event write');
    await until(node('[data-pc-calendar-form] button[type=submit]:not(:disabled)'),'The configured account can select its owned Calendar');
    await evaluate(node('[data-pc-calendar-form] [name=calendarId]')+".value='synthetic-owned-calendar'");
    await click('[data-pc-calendar-form] button[type=submit]');
  }else{
    await openDraft(handoffProject);
  }
  await expectedDraft(handoffProject,handoffProjectDay);
  for(const [name,value] of [['startTime','10:15'],['endTime','11:45']]){
    await evaluate(field(name)+'.value='+JSON.stringify(value)+';'+field(name)+'.dispatchEvent(new Event("input",{bubbles:true}))');
  }
  await click('[data-wcal-event-save]');
  await until('!'+node(modal)+'&&'+node('[data-wcal-event-announcement]')+'?.textContent.includes("Event saved to Google Calendar")',
    'Deliberate save confirms the exact timed Google event in native Calendar');
  assert.equal(writes().length,1,'Only the explicit reviewed date/time produces a single create request');
  assert.equal(writes()[0].fixture,'synthetic-handoff-calendar-create');
  await backTo(handoffProject);
  assert.ok(calls.slice(before).filter(call=>call.path===businessRecordsPath).every(call=>call.method==='GET'),
    'Calendar scheduling never changes Projects, status, or target dates');

  if(width===1440){
    holdHandoffProjectRead=true;
    await openDraft(handoffProject);
    for(let attempt=0;attempt<100&&!releaseHandoffProjectRead;attempt++)await pause(30);
    assert.ok(releaseHandoffProjectRead,'A fresh project read can outlive its original view');
    await click('.sidebar [data-nav-id="business-calendar"]');
    await until('location.hash==='+JSON.stringify(calendarRoute)+'&&'+node('[data-wcal-new-event]:not([hidden])'),
      'The operator can navigate directly to Calendar while the project refresh is unresolved');
    releaseHandoffProjectRead();
    releaseHandoffProjectRead=undefined;
    await pause(200);
    assert.ok(await evaluate('!'+node(modal)),'A late project read cannot open an editor after leaving Projects');
    await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=phantomforce-internal-owner'+projectRoute});
    await until('document.documentElement.dataset.activeNav==="business-projects"&&'+node('[data-business-hub]')+
      '?.getAttribute("aria-busy")==="false"','The other business loaded its own Projects');
    assert.ok(await evaluate('!'+node('[data-draft-project-calendar]')+'&&!'+node(modal)),
      'Another workspace cannot inherit the private ChicagoShots Calendar draft');
  }
  assert.equal(writes().length,1);
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(calendarProjectDraft)for(const width of [390,1440]){
  const scope='chicagoshots-owner', before=calls.length, beforeErrors=pageErrors.length;
  const calendarRoute='#page/business-calendar',projectRoute='#page/business-projects';
  const baseUrl=origin+'/app/index.html?auditScope='+scope;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>evaluate(node(selector)+'.click()');
  const modal='[data-wcal-event-editor][open]';
  const draft=modal+' [data-wcal-draft-project]';
  const editor='[data-business-editor][data-event-project-draft]';
  const field=name=>node(editor+' [name="'+name+'"]');
  const save=editor+' button[type="submit"]';
  const projectWrites=()=>calls.slice(before).filter(call=>call.path===businessRecordsPath&&call.method==='POST');
  const providerWrites=()=>calls.slice(before).filter(call=>call.path.startsWith(calendarPath)&&call.method!=='GET'&&
    call.path!==calendarPath+'/events');
  const verifiedRead=(since)=>calls.slice(since).some(call=>call.fixture==='synthetic-calendar-project-events-read'&&call.scopedCalendarRead);
  async function openEvent(id,calendarDay,{readOnly=false}={}){
    const day='[data-wcal-day="'+calendarDay+'"]';
    const event='[data-wcal-'+(readOnly?'view':'edit')+'-event="'+id+'"]';
    await until(node(day),'The selected owned Calendar grid loaded');
    await click(day);
    await until(node(event),'The exact saved Google event was listed on its Calendar day');
    await click(event);
    await until(node(modal)+'&&'+node(draft),'The saved event offered a project draft from native details');
  }
  async function expectDraft(title,day){
    await until('location.hash==='+JSON.stringify(projectRoute)+'&&'+node(editor),'The native Projects editor opened its seeded draft');
    assert.deepEqual(await evaluate('({title:'+field('title')+'.value,due:'+field('due')+'.value,kind:'+field('kind')+
      '.value,notes:'+field('notes')+'.value,customer:'+field('customer')+'.value,channel:'+field('channel')+'.value})'),
      {title,due:day,kind:'project',notes:'',customer:'',channel:''},
      'Only the verified title and Chicago business date seed the native draft');
    const rendered=await evaluate(node(editor)+'.textContent');
    assert.ok(!rendered.includes(eventProjectTimed.location)&&!rendered.includes(eventProjectDuplicate.location));
  }
  async function returnToCalendar(){
    await evaluate('history.back()');
    await until('location.hash==='+JSON.stringify(calendarRoute)+'&&'+node('[data-wcal-new-event]:not([hidden])'),
      'Back returned to the connected Calendar');
  }
  eventProjectChanged=false;eventProjectConnectionChanged=false;holdEventProjectRead=false;releaseEventProjectRead=undefined;
  eventProjectFirstSaveLost=width===390;eventProjectCommand=undefined;eventProjectSaved=undefined;
  await cdp.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:baseUrl+calendarRoute});

  await until(node('[data-wcal-new-event]:not([hidden])'),'The connected Calendar offers its native event editor');
  await click('[data-wcal-new-event]');
  await until(node(modal),'The native new-event editor opened');
  assert.ok(await evaluate('!'+node(draft)+'||'+node(draft)+'.hidden||'+node(draft)+'.disabled'),
    'An unsaved Calendar event cannot start a project');
  await click('[data-wcal-editor-cancel]');
  await until('!'+node(modal),'The unsaved Calendar event was dismissed');

  await openEvent(eventProjectDuplicate.id,'2026-12-17');
  const duplicateRead=calls.length;
  await click(draft);
  await expectDraft(eventProjectTitle,'2026-12-17');
  assert.ok(verifiedRead(duplicateRead),'Each handoff rereads the selected Calendar under the ChicagoShots session');
  assert.equal(projectWrites().length,0,'Prefilling the form makes no project write');
  await click('[data-business-cancel]');
  await until('!'+node(editor),'Close discarded the native project draft');
  assert.equal(projectWrites().length,0,'Closing the native draft makes no project write');
  await returnToCalendar();

  await openEvent(eventProjectAllDay.id,'2026-12-19',{readOnly:true});
  await click(draft);
  await expectDraft(eventProjectAllDay.title,eventProjectAllDay.start);
  await click('[data-business-cancel]');
  await returnToCalendar();
  assert.equal(projectWrites().length,0,'Reading a calendar event does not create a project');

  await openEvent(eventProjectTimed.id,'2026-12-12');
  const dirtyTitle=node(modal+' [name="title"]');
  await evaluate(dirtyTitle+".value='Unsaved Calendar edit';"+dirtyTitle+'.dispatchEvent(new Event("input",{bubbles:true}))');
  assert.ok(await evaluate('!'+node(draft)+'||'+node(draft)+'.hidden||'+node(draft)+'.disabled'),
    'A pending Google event edit cannot become evidence for a new project');
  await click('[data-wcal-editor-cancel]');
  await until('!'+node(modal),'Calendar editor cancelled');
  await openEvent(eventProjectTimed.id,'2026-12-12');
  const staleRead=calls.length;
  eventProjectChanged=true;
  await click(draft);
  await until(node(modal+' [data-wcal-event-error]:not([hidden])')+'?.textContent.includes("changed")',
    'A changed Google event is rejected with a visible instruction');
  assert.ok(verifiedRead(staleRead),'Stale refusal uses the exact fresh connection read');
  assert.ok(await evaluate('location.hash==='+JSON.stringify(calendarRoute)+'&&!'+node(editor)),
    'A stale or changed event cannot open a project editor');
  assert.equal(projectWrites().length,0);
  eventProjectChanged=false;
  if(width===1440){
    eventProjectConnectionChanged=true;
    await click(draft);
    await until(node(modal+' [data-wcal-event-error]:not([hidden])')+'?.textContent.includes("changed")',
      'A confirming response from a different selected calendar cannot seed a project');
    assert.equal(projectWrites().length,0);
    eventProjectConnectionChanged=false;
  }
  await cdp.send('Page.navigate',{url:baseUrl+calendarRoute});

  await openEvent(eventProjectTimed.id,'2026-12-12');
  await click(draft);
  await expectDraft(eventProjectTitle,eventProjectDay);
  const client=field('clientContactId');
  await until(client+'&&!'+client+'.disabled&&'+client+'.options.length>1','Saved clients loaded on the project draft');
  assert.equal(await evaluate(client+'.value'),'','The Google event does not choose a CRM contact');
  await evaluate(client+'.value='+JSON.stringify(workflowClientId)+';'+client+'.dispatchEvent(new Event("change",{bubbles:true}))');
  assert.equal(await evaluate(field('customer')+'.value'),'Synthetic client','The editor uses the explicitly selected saved client');
  assert.equal((await auditState()).overflow,0,'The project form fits the current viewport');
  results.push({scope,width,route:'calendar-project-draft',health:'passed',screenshot:await capture('calendar-project-draft-'+width)});
  await click(save);
  if(eventProjectFirstSaveLost){
    await until(node(editor+' [data-business-form-error]')+'?.textContent.toLowerCase().includes("retry")',
      'An interrupted save exposes a deliberate retry');
    assert.equal(projectWrites().length,1,'A lost acknowledgement never resubmits automatically');
    await click(save);
  }
  await until('!'+node(editor)+'&&'+node('[data-business-record-detail="'+eventProjectRecordId+'"]'),
    'Saving opens the exact new native project');
  assert.equal(projectWrites().length,eventProjectFirstSaveLost?2:1);
  assert.deepEqual(projectWrites().map(call=>call.fixture),eventProjectFirstSaveLost
    ? ['synthetic-calendar-project-saved-unconfirmed','synthetic-calendar-project-replayed']
    : ['synthetic-calendar-project-created']);
  assert.equal(providerWrites().length,0,'A project handoff does not write Google events or settings');

  if(width===1440){
    await returnToCalendar();
    await openEvent(eventProjectTimed.id,'2026-12-12');
    holdEventProjectRead=true;
    await click(draft);
    for(let attempt=0;attempt<100&&!releaseEventProjectRead;attempt++)await pause(30);
    assert.ok(releaseEventProjectRead,'A confirming read can outlive the initiating Calendar view');
    await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=phantomforce-internal-owner'+projectRoute});
    await until('document.documentElement.dataset.activeNav==="business-projects"&&'+
      node('[data-business-hub]')+'?.getAttribute("aria-busy")==="false"','The other business loaded its own Projects');
    releaseEventProjectRead();
    releaseEventProjectRead=undefined;
    await pause(200);
    assert.ok(await evaluate('!'+node(editor)+'&&'+node('[data-console]')+'?.dataset.workspaceTenant==="phantomforce-internal"'),
      'A late original Calendar result cannot prepare a project in a different business');
  }
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(jobDeliveryMode)for(const width of [390,1440]){
  const scope='chicagoshots-owner', before=calls.length, beforeErrors=pageErrors.length;
  savedJobDelivery=null; savedPastDelivery=null; originalDeliveryRequest=null; deliveryWrongProject=false;
  const projects='#page/business-projects', deliverables='#page/business-deliverables';
  const baseUrl=origin+'/app/index.html?auditScope='+scope;
  const node=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const record=id=>'[data-select-business-record="'+id+'"]';
  const detail=id=>'[data-business-record-detail="'+id+'"]';
  const click=selector=>evaluate(node(selector)+'.click()');
  const openJob=async id=>{
    await until(node(record(id)),'The exact job did not load');
    await click(record(id));
    await until(node(detail(id)+' [data-job-deliverables]'),'The selected job did not show its deliverables');
  };
  const editor='[data-business-editor]', submit=editor+' button[type="submit"]';
  const row='[data-job-deliverable-open="'+newDeliveryId+'"]';
  const linkedRow='[data-job-deliverable="'+newDeliveryId+'"]';
  const attachDate='[data-job-deliverable-record-date="'+newDeliveryId+'"]';
  const dated=detail(deliveryJobId)+' [data-job-deliverables] time[datetime="'+deliveredOn+'"]';
  const actualInput=editor+' [name="deliveredOn"]';
  const reverse='[data-open-delivery-project]';
  const localWrites=()=>calls.slice(before).filter(call=>!['GET','HEAD'].includes(call.method));

  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:baseUrl+projects});
  await openJob(deliveryJobId);
  const panel=detail(deliveryJobId)+' [data-job-deliverables]';
  assert.ok(!await evaluate(node(panel+' [data-job-deliverable-record-past]')),
    'An active job keeps Add deliverable without a past-delivery shortcut');
  assert.ok(await evaluate('!'+node(panel)+".textContent.includes('Synthetic unrelated gallery')&&!"+
    node(panel)+".textContent.includes('Synthetic standalone gallery')"),
    'Same-name jobs and standalone deliveries cannot leak into the selected job');
  await click(panel+' [data-job-deliverable-add]');
  await until(node(editor),'Add deliverable did not open the native editor');
  await evaluate('(()=>{const form='+node(editor)+';form.elements.title.value='+JSON.stringify(deliveryTitle)+
    ';form.elements.due.value='+JSON.stringify(deliveryDue)+
    ';form.elements.notes.value="Synthetic delivered-file reference.";form.requestSubmit();})()');
  await until(node(submit)+"?.textContent.includes('Retry original save')",'Unknown save did not offer an exact retry');
  assert.equal(localWrites().length,1,'The browser did not silently retry or create another record');
  assert.equal(savedJobDelivery?.id,newDeliveryId,'The fixture committed the original delivery before losing confirmation');
  await click(submit);
  await until(node(panel+' '+row)+'&&!'+node(editor),'The exact replay did not show the confirmed draft on its job');
  assert.equal(localWrites().length,2);
  assert.ok(await evaluate('!'+node(dated)),'A saved draft does not show an actual delivery date');
  assert.ok(await evaluate(node(linkedRow+' time[datetime="'+deliveryDue+'"]')),
    'The saved target date remains visible independently of actual delivery');

  await click(attachDate);
  await until(node(actualInput),'The record delivery action did not open an actual date input');
  assert.ok(await evaluate(node(actualInput)+'.required&&'+node(actualInput)+'.value===""'));
  await click(submit);
  assert.equal(localWrites().length,2,'A blank actual date must not send a completion write');
  await evaluate('(()=>{const form='+node(editor)+';form.elements.deliveredOn.value="2099-01-01";form.requestSubmit();})()');
  assert.ok(await evaluate(node(actualInput)+'.validity.rangeOverflow'));
  assert.equal(localWrites().length,2,'A future actual date must not send a completion write');
  await evaluate('(()=>{const form='+node(editor)+';form.elements.deliveredOn.value='+JSON.stringify(deliveredOn)+
    ';form.requestSubmit();})()');
  await until(node(dated)+'&&!'+node(editor),'The saved delivery did not display its actual date');
  assert.ok(await evaluate(node(linkedRow+" .business-stage")+"?.textContent.trim()==='Delivered'"));
  assert.ok(await evaluate(node(detail(deliveryJobId)+" li[aria-current='step']")+
    "?.textContent.trim()==='Production'"),'Completing the delivery must not advance the parent job');
  assert.equal(localWrites().length,3);
  assert.equal(savedJobDelivery.version,2);

  await cdp.send('Page.reload',{ignoreCache:true});
  await openJob(deliveryJobId);
  await until(node(dated),'Actual delivery date did not survive a fresh workspace read');
  await evaluate(node(panel)+".scrollIntoView({block:'center',behavior:'instant'})");
  const layout=await auditState();
  assert.equal(layout.overflow,0);
  results.push({scope,width,route:'chicagoshots-job-deliveries',health:'passed',
    screenshot:await capture('chicagoshots-job-deliveries-'+width),state:layout});

  await openJob(completedDeliveryJobId);
  const pastPanel=detail(completedDeliveryJobId)+' [data-job-deliverables]';
  const recordPast=pastPanel+' [data-job-deliverable-record-past="'+completedDeliveryJobId+'"]';
  const pastRow=pastPanel+' [data-job-deliverable="'+pastDeliveryId+'"]';
  const pastDate=pastRow+' time[datetime="'+pastDeliveryDate+'"]';
  const writesBeforePast=localWrites().length;
  assert.ok(await evaluate(node(recordPast)+"?.textContent.trim()==='Record past delivery'&&!"+node(pastPanel+' [data-job-deliverable]')),
    'Only the completed job with no saved deliveries offers Record past delivery');
  await click(recordPast);
  await until(node(editor),'Record past delivery did not open the native editor');
  assert.ok(await evaluate(node('#business-editor-heading')+"?.textContent.trim()==='Record past delivery'&&"+
    node(submit)+"?.textContent.trim()==='Save delivery'"));
  assert.ok(await evaluate('(()=>{const form='+node(editor)+';const {projectId,deliveryStatus,deliveredOn}=form.elements;'+
    'return projectId.type==="hidden"&&projectId.value==='+JSON.stringify(completedDeliveryJobId)+
    '&&deliveryStatus.value==="complete"&&deliveredOn.required&&deliveredOn.value==="";})()'),
    'The native editor pins the exact job, selects Delivered, and leaves the actual date empty');
  assert.equal(localWrites().length,writesBeforePast,'Opening the past-delivery editor does not write');
  await click('[data-business-cancel]');
  await until('!'+node(editor)+'&&document.activeElement==='+node(recordPast),
    'Closing the unsaved editor did not return focus to the exact past-delivery action');
  assert.equal(localWrites().length,writesBeforePast,'Closing the past-delivery editor does not write');

  await click(recordPast);
  await until(node(actualInput),'The reopened editor did not show the actual date');
  await evaluate(node(editor)+'.elements.title.value='+JSON.stringify(pastDeliveryTitle));
  await click(submit);
  assert.equal(localWrites().length,writesBeforePast,'The past-delivery action requires an actual date before any write');
  await evaluate(node(actualInput)+'.value='+JSON.stringify(pastDeliveryDate));
  assert.equal(localWrites().length,writesBeforePast,'Entering the date does not write before confirmation');
  const pastEditorLayout=await auditState();
  assert.equal(pastEditorLayout.overflow,0,'The past-delivery editor fits the viewport');
  const pastEditorScreenshot=await capture('chicagoshots-past-delivery-editor-'+width);
  await click(submit);
  await until(node(pastDate)+'&&!'+node(editor),'The confirmed past delivery did not appear on its job');
  assert.equal(localWrites().length,writesBeforePast+1,'Only a deliberate Save delivery writes the completed delivery');
  assert.equal(savedPastDelivery?.projectId,completedDeliveryJobId);
  assert.equal(savedPastDelivery?.deliveredOn,pastDeliveryDate);
  assert.ok(await evaluate(node(pastRow+' .business-stage')+"?.textContent.trim()==='Delivered'&&"+
    node(pastPanel+' [data-job-deliverable-add]')+'&&!'+node(recordPast)),
    'The ordinary delivered row stays editable and the existing Add action remains after recording it');
  await cdp.send('Page.reload',{ignoreCache:true});
  await openJob(completedDeliveryJobId);
  await until(node(pastDate),'The past delivery did not survive a fresh workspace read');
  await evaluate(node(pastPanel)+".scrollIntoView({block:'center',behavior:'instant'})");
  const pastLayout=await auditState();
  assert.equal(pastLayout.overflow,0);
  results.push({scope,width,route:'chicagoshots-past-delivery',health:'passed',
    screenshot:await capture('chicagoshots-past-delivery-'+width),editorScreenshot:pastEditorScreenshot,state:pastLayout});

  await openJob(otherDeliveryJobId);
  assert.ok(await evaluate(node(detail(otherDeliveryJobId)+' [data-job-deliverable-open="'+otherDeliveryId+'"]')+'&&!'+node(row)),
    'A same-name job must show only its exact linked deliverable');
  await click('.sidebar [data-nav-id="business-deliverables"]');
  await until('location.hash==='+JSON.stringify(deliverables)+'&&'+node(record(newDeliveryId)),'Deliverables did not load the exact linked record');
  await click(record(legacyDeliveryId));
  assert.ok(await evaluate(node(detail(legacyDeliveryId))+'&&!'+node(reverse)),'Legacy completed delivery stays readable without inventing a parent job');
  await click(record(newDeliveryId));
  await until(node(reverse),'Linked delivery did not offer its Open project action');
  const beforeReverse=calls.length;
  await click(reverse);
  await until('location.hash==='+JSON.stringify(projects)+'&&'+node(dated)+'&&document.activeElement==='+node(detail(deliveryJobId)+' h2'),
    'Open project did not load and focus the exact verified job');
  assert.ok(calls.slice(beforeReverse).some(call=>call.path===businessRecordsPath&&call.method==='GET'&&call.tenant===workflowTenant));

  await click('.sidebar [data-nav-id="business-deliverables"]');
  await until('location.hash==='+JSON.stringify(deliverables)+'&&'+node(record(newDeliveryId)),'Linked delivery did not reload for the stale-link case');
  await click(record(newDeliveryId));
  await until(node(reverse),'Reverse relationship could not be exercised');
  deliveryWrongProject=true;
  await click(reverse);
  await until('location.hash==='+JSON.stringify(projects)+'&&'+node('.business-notice')+
    "?.textContent.toLowerCase().includes('could not be verified')",'The changed delivery-to-job relationship should be rejected on the project read');
  assert.ok(await evaluate('!'+node('[data-business-record-detail]')),'A changed relationship must not focus either job');
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=phantomforce-internal-owner'+projects});
  await until("document.documentElement.dataset.activeNav==='business-projects'&&document.querySelector('[data-business-hub]')?.getAttribute('aria-busy')==='false'",
    'The alternate workspace did not settle in Projects');
  assert.ok(await evaluate('!'+node(record(deliveryJobId))+'&&!'+node('[data-job-deliverables]')),
    'Switching workspace must discard ChicagoShots job delivery details');
  assert.deepEqual(localWrites().map(call=>[call.method,call.path,call.fixture]),[
    ['POST',businessRecordsPath,'synthetic-delivery-committed-unconfirmed'],
    ['POST',businessRecordsPath,'synthetic-delivery-replay'],
    ['PATCH',businessRecordsPath+'/'+newDeliveryId,'synthetic-delivery-transition'],
    ['POST',businessRecordsPath,'synthetic-past-delivery-recorded'],
  ],'Only the explicit delivery writes reach the synthetic API');
  assert.equal(pageErrors.slice(beforeErrors).filter(error=>!error.console).length,0);
 }
 if(legacyBookingsMode)for(const scope of inventory)for(const width of[1440,390]){
  const expected=scope.profile==='client-chicagoshots'?'business-bookings':'comms';
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});
  await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key+'#page/bookings'});
  await until('document.documentElement.dataset.activeNav==='+JSON.stringify(expected),'Legacy booking route did not reach its internal destination');await pause(900);
  assert.ok(await evaluate('!document.querySelector(".sidebar [data-nav-id=bookings]")&&!document.querySelector("[data-pb-form],[data-pb-preview],[data-qb-booking],[data-pc-application],[data-pb-action]")'),'Retired booking controls cannot reappear through a legacy deep link');
  await evaluate('window.__legacyRouteBody=document.querySelector("[data-workspace-page-body]")');await pause(700);
  assert.ok(await evaluate('window.__legacyRouteBody===document.querySelector("[data-workspace-page-body]")'),'Legacy route normalization must not cause repeated remounts');
  const state=await auditState();assert.ok(state.bodyLength>60&&state.overflow===0);results.push({scope:scope.key,width,route:'legacy-bookings',destination:expected,health:'rendered',...state,screenshot:await capture(scope.key+'-'+width+'-legacy-bookings')});
 }
 if(!faultMode&&!directMode&&!legacyBookingsMode&&!operatingOverview&&!studioSchedule&&!requestProjectLink&&!jobDeliveryMode&&!projectCalendarHandoff&&!calendarProjectDraft&&!firstProjectStarts&&!projectAccountingRoundTrip&&!unbilledWorkQueue&&!documentInvoiceReview&&!invoiceOriginalMode&&!nativeInvoiceImport&&!invoiceCompletedWork&&!historicalInvoiceClient&&!verifiedPaidInvoices&&!chicagoInvoiceEmail&&!chicagoInvoiceReminder&&!chicagoQuotes&&!chicagoProjectQuote&&!chicagoQuoteFollowups&&!studioQuoteFollowups)for(const scope of inventory)for(const width of[1440,390]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key});await until("!document.querySelector('[data-phantom]')?.hidden&&document.querySelectorAll('[data-nav-id]').length>0",'Shell did not open: '+scope.key);await pause(850);
  const nav=await evaluate("(()=>{const seen=new Set();return [...document.querySelectorAll('.sidebar [data-nav-id]')].filter(e=>!e.disabled&&!e.hasAttribute('aria-disabled')&&!seen.has(e.dataset.navId)&&seen.add(e.dataset.navId)).map(e=>({id:e.dataset.navId,label:e.textContent.trim()}));})()");writeFileSync(path.join(artifacts,scope.key+'-'+width+'-nav.json'),JSON.stringify(nav,null,2));console.log(JSON.stringify({progress:'inventory',scope:scope.key,width,routes:nav.map(n=>n.id),fixtureOnly:true}));
  for(const [index,item]of nav.entries()){
   if(routeFilter&&!routeFilter.includes(item.id))continue;
   if(item.id==='phantomplay'){results.push({scope:scope.key,width,route:item.id,health:'policy-skipped',reason:'Game remains off; no game surface opened.'});continue;}
   const beforeCalls=calls.length,beforeErrors=pageErrors.length;let navigationError='';try{await evaluate("(()=>{const entry=document.querySelector('[data-nav-id=\""+item.id+"\"]');if(!entry)throw Error('Missing actual nav control');entry.click();return true;})()");await pause(450);await until("document.documentElement.dataset.activeNav==="+JSON.stringify(item.id)+"||!!document.querySelector('[data-workspace-transition-error]')",'Route did not activate '+item.id);await pause(200);}catch(e){navigationError=e.message;}
   const state=await auditState(),name=scope.key+'-'+width+'-'+String(index+1).padStart(2,'0')+'-'+item.id,screenshot=await capture(name),requestSlice=calls.slice(beforeCalls),exceptions=pageErrors.slice(beforeErrors),health=navigationError?'navigation-failed':state.bodyLength<60?'blank':state.busy.length?'loading-or-busy':state.overflow>2?'overflow':exceptions.some(e=>!e.console)?'exception':'rendered';
   if(studioPartial&&item.id==='chicagoshots'){assert.ok(state.text.includes('Synthetic saved shoot survives source failure'));assert.ok(state.text.includes('Some Studio sources are unavailable.'));assert.ok(!state.text.includes('isolated_audit_service_unavailable'));assert.equal(state.overflow,0);const layout=await evaluate('(()=>{const notice=document.querySelector(".cs-dashboard-note"),work=document.querySelector(".cs-runway-shoots article");return{noticeHeight:notice?.getBoundingClientRect().height,workTop:work?.getBoundingClientRect().top,viewport:innerHeight};})()');assert.ok(layout.noticeHeight>0&&layout.noticeHeight<120,'Partial notice must stay compact');assert.ok(layout.workTop>0&&layout.workTop<layout.viewport-30,'Saved production must be visible in the initial viewport');}
   const row={scope:scope.key,width,route:item.id,label:item.label,health,navigationError,screenshot,...state,requests:requestSlice,exceptions,actions:actions&&!navigationError?await exercise(item.id,name):[]};results.push(row);writeFileSync(path.join(artifacts,name+'.json'),JSON.stringify(row,null,2));console.log(JSON.stringify({progress:'route',scope:scope.key,width,route:item.id,health,bodyLength:state.bodyLength,overflow:state.overflow,exceptions:exceptions.length,actions:row.actions.map(a=>a.result)}));writeFileSync(path.join(artifacts,'progress.json'),JSON.stringify({fixtureOnly:true,results,blocked,protocolErrors},null,2));
  }
 }
 if(faultMode)for(const width of[390,1440]){
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});faultReady=false;await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope=chicagoshots-owner#page/sites'});await until("document.documentElement.dataset.activeNav==='sites'");await pause(400);
  const failed=await auditState(),before=await capture('native-import-failure-'+width),legacy=Boolean(ref),hasRecovery=await evaluate("!!document.querySelector('[data-workspace-render-retry]')");
  if(legacy){assert.ok(!hasRecovery&&failed.bodyLength===0);results.push({width,case:'native-import-failure',expectedBaselineDefect:true,screenshot:before,state:failed,exceptions:[...pageErrors]});continue;}
  assert.ok(hasRecovery&&failed.bodyLength>50,'Native import rejection must show a real retry body');assert.equal(pageErrors.filter(e=>!e.console).length,0,'Native rejection must not become unhandled');
  faultReady=true;await evaluate("document.querySelector('[data-workspace-render-retry]').click()");await until("!!document.querySelector('[data-audit-recovered]')");const recovered=await capture('native-import-recovered-'+width);
  await cdp.send('Page.reload',{ignoreCache:true});await until("!!document.querySelector('[data-audit-recovered]')");await evaluate("document.querySelector('.sidebar [data-nav-id=leads]').click()");await until("document.documentElement.dataset.activeNav==='leads'");await evaluate("history.back()");await until("document.documentElement.dataset.activeNav==='sites'&&!!document.querySelector('[data-audit-recovered]')");await evaluate("history.forward()");await until("document.documentElement.dataset.activeNav==='leads'");
  await evaluate("document.querySelector('.sidebar [data-nav-id=leads]').click()");await until("document.documentElement.dataset.activeNav==='leads'");holdRender=true;await evaluate("document.querySelector('.sidebar [data-nav-id=sites]').click()");for(let i=0;i<100&&!releaseRender;i++)await pause(30);assert.ok(releaseRender);
  await evaluate("(async()=>{const c=await import('/app/js/store.js?v='+window.PHANTOM_BUILD);c.store.save();})()");releaseRender();releaseRender=null;await until("!!document.querySelector('[data-audit-recovered]')&&document.documentElement.dataset.activeNav==='sites'");
  await evaluate("document.querySelector('.sidebar [data-nav-id=leads]').click()");await until("document.documentElement.dataset.activeNav==='leads'");holdRender=true;await evaluate("document.querySelector('.sidebar [data-nav-id=sites]').click()");for(let i=0;i<100&&!releaseRender;i++)await pause(30);assert.ok(releaseRender);await evaluate("document.querySelector('.sidebar [data-nav-id=comms]').click()");await until("document.documentElement.dataset.activeNav==='comms'");releaseRender();releaseRender=null;await pause(100);assert.ok(await evaluate("document.documentElement.dataset.activeNav==='comms'&&!document.querySelector('[data-audit-recovered]')"));
  results.push({width,case:'native-import-failure-retry-and-stale-navigation',health:'passed',screenshot:before,recovered,backgroundStoreCompletion:'passed',oldRenderCannotReplaceCurrent:'passed',unhandledRejections:pageErrors.filter(e=>!e.console).length});
 }
 if(directMode)for(const scope of scopes)for(const width of[390,1440])for(const [route,kind]of(scope.operator?[['business-projects','project']]:[['business-projects','project'],['business-deliverables','edit'],['business-gear','gear']])){
  recordKind=kind;await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:width<500?844:1000,deviceScaleFactor:1,mobile:width<500});await cdp.send('Page.navigate',{url:origin+'/app/index.html?auditScope='+scope.key+'#page/'+route});await until("document.documentElement.dataset.activeNav==="+JSON.stringify(route)+"&&document.querySelector('[data-business-hub]')?.getAttribute('aria-busy')==='false'");await until("[...document.querySelectorAll('link[data-workspace-style]')].some(l=>l.href.includes('/workspace-pulse.css?')&&!!l.sheet)");const state=await auditState();assert.ok(state.text.includes('Synthetic direct-route production plan'));assert.equal(state.overflow,0);await evaluate("document.querySelector('[data-new-business-work]').click()");await until("!!document.querySelector('[data-business-editor]')");results.push({scope:scope.key,width,route,health:'passed',directHash:true,pulseStylesExplicit:true,formOpened:true,screenshot:await capture(scope.key+'-'+width+'-direct-'+route),state});
 }
 const finalSourceDigest=appSourceDigest();assert.equal(finalSourceDigest,sourceDigest,'Application sources changed during this audit; rerun after the source freeze.');
 const flagged=results.flatMap(row=>{const base={scope:row.scope,width:row.width,route:row.route};return[...(!row.expectedBaselineDefect&&!['rendered','passed','policy-skipped'].includes(row.health)?[{...base,health:row.health}]:[]),...(row.actions||[]).filter(action=>['exception','blank-after-action'].includes(action.result)||action.after?.overflow>2).map(action=>({...base,action:action.selector,health:action.result,overflow:action.after?.overflow}))];});
 const report={ok:protocolErrors.length===0&&flagged.length===0,fixtureOnly:true,liveAudit:false,operationalReadiness:'Not established by rendered UI. See source/action matrix and provider prerequisites.',nativeServicesUsed:0,providerRequests:0,mutationsApplied:0,sourceCommit,sourceState:ref?'committed-baseline':'working-tree',sourceDigest,finalSourceDigest,artifacts,inventory,results,flagged,protocolErrors,blocked,calls};writeFileSync(path.join(artifacts,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({complete:true,artifacts,captures:results.filter(r=>r.screenshot).length,flagged,blocked:blocked.length,protocolErrors}));if(!report.ok)process.exitCode=1;
}catch(error){writeFileSync(path.join(artifacts,'fatal.json'),JSON.stringify({error:error.stack,results,calls,blocked,pageErrors},null,2));throw error;}finally{for(const release of releaseFirstProjectRecords)release();releaseEventProjectRead?.();releaseHandoffProjectRead?.();releaseScheduleTasks?.();releaseScheduleEvents?.();releaseInvoiceEmailRead?.();releaseReminderPayments?.();releaseReminderInvoices?.();releaseHistoricalClientAck?.();cdp?.close();browser?.kill();server.close();}
